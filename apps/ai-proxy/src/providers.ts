// Provider adapters. Both go through Cloudflare AI Gateway (logs, caching, rate limits).

import Anthropic from '@anthropic-ai/sdk';
import { estimateTokens, type ModelEntry } from './models.ts';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  model: ModelEntry;
  system?: string | undefined;
  messages: ChatMessage[];
  maxOutputTokens: number;
  temperature?: number | undefined;
  /** JSON Schema: when set, the model must answer with matching JSON. */
  schema?: Record<string, unknown> | undefined;
  /** Let the model search the web (chat only; ADR 0024). */
  search?: boolean | undefined;
}

interface Source {
  title: string;
  url: string;
}

export interface Usage {
  input: number;
  output: number;
}

export interface ChatResult {
  text: string;
  usage: Usage;
  /** Pages the answer relies on, when the model searched. */
  sources?: Source[];
}

export interface StreamResult {
  body: ReadableStream<Uint8Array>;
  usage: Promise<Usage>;
}

export interface Provider {
  complete(request: ChatRequest): Promise<ChatResult>;
  stream(request: ChatRequest): Promise<StreamResult>;
}

interface ProviderKeys {
  gatewayBase: string;
  gatewayToken?: string | undefined;
  anthropicKey?: string | undefined;
  geminiKey?: string | undefined;
  /** Key of an OpenAI-compatible provider by the name of its Worker secret (`AI_KEY_*`). */
  secret?: ((name: string) => string | undefined) | undefined;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

function gatewayHeaders(keys: ProviderKeys): Record<string, string> {
  return keys.gatewayToken ? { 'cf-aig-authorization': `Bearer ${keys.gatewayToken}` } : {};
}

// ---------------------------------------------------------------------------
// Anthropic (official SDK, base URL pointed at the gateway)
// ---------------------------------------------------------------------------

/**
 * The Messages API body for a chat request: the effort of the model entry (low for short app calls,
 * none when MODEL_CATALOG sets it to null) and, with a schema, the JSON output format.
 */
export const anthropicParams = (request: ChatRequest) => ({
  model: request.model.id,
  max_tokens: request.maxOutputTokens,
  messages: request.messages,
  ...(request.system ? { system: request.system } : {}),
  ...(request.schema || request.model.effort
    ? {
        output_config: {
          ...(request.model.effort ? { effort: request.model.effort } : {}),
          ...(request.schema
            ? { format: { type: 'json_schema' as const, schema: request.schema } }
            : {}),
        },
      }
    : {}),
  ...(request.search
    ? {
        tools: [{ type: 'web_search_20250305' as const, name: 'web_search' as const, max_uses: 5 }],
      }
    : {}),
});

export function anthropicProvider(keys: ProviderKeys): Provider {
  const client = new Anthropic({
    apiKey: keys.anthropicKey ?? 'gateway-byok',
    baseURL: `${keys.gatewayBase}/anthropic`,
    defaultHeaders: gatewayHeaders(keys),
    maxRetries: 1,
  });

  const textOf = (message: Anthropic.Message) =>
    message.content
      .filter((block): block is Anthropic.TextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('');

  const sourcesOf = (message: Anthropic.Message): Source[] => {
    const found = new Map<string, Source>();
    for (const block of message.content) {
      if (block.type === 'web_search_tool_result' && Array.isArray(block.content))
        for (const hit of block.content)
          if (hit.type === 'web_search_result')
            found.set(hit.url, { title: hit.title, url: hit.url });
    }
    return [...found.values()];
  };

  const guard = (message: Anthropic.Message) => {
    if (message.stop_reason === 'refusal')
      throw new ProviderError('model declined the request', 422);
    // A search that did not finish would return a cut-off answer that looks complete.
    if (message.stop_reason === 'pause_turn')
      throw new ProviderError('the search did not finish', 502);
  };

  return {
    async complete(request) {
      try {
        const message = await client.messages.create(anthropicParams(request));
        guard(message);
        const sources = sourcesOf(message);
        return {
          text: textOf(message),
          usage: { input: message.usage.input_tokens, output: message.usage.output_tokens },
          ...(sources.length ? { sources } : {}),
        };
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        if (error instanceof Anthropic.APIError)
          throw new ProviderError(error.message, error.status ?? 502);
        throw error;
      }
    },

    async stream(request) {
      const stream = client.messages.stream(anthropicParams(request));
      const encoder = new TextEncoder();
      let resolveUsage: (usage: Usage) => void = () => {};
      let rejectUsage: (error: unknown) => void = () => {};
      const usage = new Promise<Usage>((resolve, reject) => {
        resolveUsage = resolve;
        rejectUsage = reject;
      });

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          stream.on('text', (delta) => controller.enqueue(encoder.encode(delta)));
          stream
            .finalMessage()
            .then((message) => {
              resolveUsage({
                input: message.usage.input_tokens,
                output: message.usage.output_tokens,
              });
              controller.close();
            })
            .catch((error: unknown) => {
              rejectUsage(error);
              controller.error(error);
            });
        },
        cancel() {
          stream.abort();
        },
      });
      return { body, usage };
    },
  };
}

// ---------------------------------------------------------------------------
// Google Gemini (REST through the gateway's google-ai-studio route)
// ---------------------------------------------------------------------------

interface GeminiResponse {
  candidates?: {
    content?: { parts?: { text?: string }[] };
    finishReason?: string;
    groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[] };
  }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

export function geminiProvider(keys: ProviderKeys, fetcher: typeof fetch = fetch): Provider {
  const url = (model: string, method: string) =>
    `${keys.gatewayBase}/google-ai-studio/v1beta/models/${encodeURIComponent(model)}:${method}`;

  const headers = {
    'Content-Type': 'application/json',
    ...(keys.geminiKey ? { 'x-goog-api-key': keys.geminiKey } : {}),
    ...gatewayHeaders(keys),
  };

  const body = (request: ChatRequest) =>
    JSON.stringify({
      contents: request.messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      ...(request.system ? { systemInstruction: { parts: [{ text: request.system }] } } : {}),
      ...(request.search ? { tools: [{ google_search: {} }] } : {}),
      generationConfig: {
        maxOutputTokens: request.maxOutputTokens,
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.schema
          ? { responseMimeType: 'application/json', responseJsonSchema: request.schema }
          : {}),
      },
    });

  const textOf = (data: GeminiResponse) =>
    (data.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? '').join('');
  const usageOf = (data: GeminiResponse): Usage => ({
    input: data.usageMetadata?.promptTokenCount ?? 0,
    // Thinking tokens are billed as output.
    output:
      (data.usageMetadata?.candidatesTokenCount ?? 0) +
      (data.usageMetadata?.thoughtsTokenCount ?? 0),
  });

  return {
    async complete(request) {
      const response = await fetcher(url(request.model.id, 'generateContent'), {
        method: 'POST',
        headers,
        body: body(request),
      });
      if (!response.ok) throw new ProviderError(await response.text(), response.status);
      const data = (await response.json()) as GeminiResponse;
      const sources = new Map<string, Source>();
      for (const chunk of data.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [])
        if (chunk.web?.uri)
          sources.set(chunk.web.uri, {
            title: chunk.web.title ?? chunk.web.uri,
            url: chunk.web.uri,
          });
      return {
        text: textOf(data),
        usage: usageOf(data),
        ...(sources.size ? { sources: [...sources.values()] } : {}),
      };
    },

    async stream(request) {
      const response = await fetcher(`${url(request.model.id, 'streamGenerateContent')}?alt=sse`, {
        method: 'POST',
        headers,
        body: body(request),
      });
      if (!response.ok || !response.body) {
        throw new ProviderError(await response.text(), response.status);
      }

      let last: Usage = { input: 0, output: 0 };
      let resolveUsage: (usage: Usage) => void = () => {};
      const usage = new Promise<Usage>((resolve) => {
        resolveUsage = resolve;
      });
      const encoder = new TextEncoder();
      let buffer = '';

      const transform = new TransformStream<string, Uint8Array>({
        transform(chunk, controller) {
          buffer += chunk;
          const events = buffer.split('\n\n');
          buffer = events.pop() ?? '';
          for (const event of events) {
            const line = event.split('\n').find((l) => l.startsWith('data:'));
            if (!line) continue;
            const data = JSON.parse(line.slice(5)) as GeminiResponse;
            const text = textOf(data);
            if (text) controller.enqueue(encoder.encode(text));
            if (data.usageMetadata) last = usageOf(data);
          }
        },
        flush() {
          resolveUsage(last);
        },
      });

      return {
        body: response.body.pipeThrough(new TextDecoderStream()).pipeThrough(transform),
        usage,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// OpenAI-compatible chat completions (OpenRouter, Groq, Cerebras, DeepSeek, Mistral, Together, ...)
// ---------------------------------------------------------------------------

interface OpenAiResponse {
  choices?: { message?: { content?: string | null }; delta?: { content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { message?: string };
}

/**
 * The chat-completions body. A schema is sent as `json_object` plus the schema in the system
 * message: `json_schema` is not supported by every model behind these providers, and the proxy
 * validates nothing either way (the app does, as with the other providers).
 */
export const openAiBody = (request: ChatRequest, stream: boolean) => {
  const system = [
    request.system ?? '',
    request.schema
      ? `Answer only with one JSON value that matches this JSON Schema, with no other text:\n${JSON.stringify(request.schema)}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    model: request.model.id,
    messages: [...(system ? [{ role: 'system', content: system }] : []), ...request.messages],
    max_tokens: request.maxOutputTokens,
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.schema ? { response_format: { type: 'json_object' } } : {}),
    ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
  };
};

export function openAiProvider(keys: ProviderKeys, fetcher: typeof fetch = fetch): Provider {
  const call = async (request: ChatRequest, stream: boolean) => {
    const target = request.model.target;
    if (!target) throw new ProviderError('model has no provider', 500);
    const key = keys.secret?.(target.secretName);
    if (!key) throw new ProviderError(`${target.secretName} is not set`, 503);
    let response: Response;
    try {
      response = await fetcher(`${target.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(openAiBody(request, stream)),
      });
    } catch (error) {
      throw new ProviderError(`provider unreachable: ${String(error)}`, 502);
    }
    if (!response.ok) throw new ProviderError(await response.text(), response.status);
    return response;
  };

  // Some providers leave usage out; the cost is then estimated from the text, never 0.
  const promptOf = (request: ChatRequest) =>
    [request.system ?? '', ...request.messages.map((m) => m.content)].join('\n');
  const usageOf = (data: OpenAiResponse | undefined, request: ChatRequest, text: string): Usage =>
    data?.usage?.prompt_tokens !== undefined && data.usage.completion_tokens !== undefined
      ? { input: data.usage.prompt_tokens, output: data.usage.completion_tokens }
      : { input: estimateTokens(promptOf(request)), output: estimateTokens(text) };

  return {
    async complete(request) {
      const response = await call(request, false);
      const data = (await response.json()) as OpenAiResponse;
      if (data.error) throw new ProviderError(data.error.message ?? 'provider error', 502);
      const text = data.choices?.[0]?.message?.content ?? '';
      return { text, usage: usageOf(data, request, text) };
    },

    async stream(request) {
      const response = await call(request, true);
      if (!response.body) throw new ProviderError('empty response', 502);
      const encoder = new TextEncoder();
      let buffer = '';
      let text = '';
      let last: OpenAiResponse | undefined;
      let resolveUsage: (usage: Usage) => void = () => {};
      const usage = new Promise<Usage>((resolve) => {
        resolveUsage = resolve;
      });
      const transform = new TransformStream<string, Uint8Array>({
        transform(chunk, controller) {
          buffer += chunk;
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            let data: OpenAiResponse;
            try {
              data = JSON.parse(payload) as OpenAiResponse;
            } catch {
              continue;
            }
            const delta = data.choices?.[0]?.delta?.content;
            if (delta) {
              text += delta;
              controller.enqueue(encoder.encode(delta));
            }
            if (data.usage) last = data;
          }
        },
        flush() {
          resolveUsage(usageOf(last, request, text));
        },
      });
      return {
        body: response.body.pipeThrough(new TextDecoderStream()).pipeThrough(transform),
        usage,
      };
    },
  };
}
