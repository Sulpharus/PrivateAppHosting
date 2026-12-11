// OpenAI-compatible providers (ADR 0036): the adapter, rows that become aliases, and the fallback.

import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { createApp, fallbackChain, type ProxyEnv, retryable } from './index.ts';
import { catalog, type ModelEntry, type ModelRow, patchFromRows } from './models.ts';
import { openAiBody, openAiProvider, type Provider, ProviderError } from './providers.ts';
import { noKeys } from './testing.ts';

const target = {
  id: 'openrouter',
  baseUrl: 'https://openrouter.ai/api/v1',
  secretName: 'AI_KEY_OR',
};
const provider = {
  id: 'openrouter',
  base_url: target.baseUrl,
  secret_name: 'AI_KEY_OR',
  enabled: true,
};
const row = (over: Partial<ModelRow>): ModelRow => ({
  alias: 'free',
  model_id: 'meta-llama/llama-3.3-70b-instruct:free',
  input_eur_per_mtok: 0.01,
  output_eur_per_mtok: 0.01,
  effort: null,
  provider_id: 'openrouter',
  tier: 'free',
  fallback_alias: null,
  enabled: true,
  ...over,
});
const entry = (over: Partial<ModelEntry> = {}): ModelEntry => ({
  provider: 'openai',
  id: 'm',
  input: 0.01,
  output: 0.01,
  target,
  ...over,
});
const request = (over = {}) => ({
  model: entry(),
  messages: [{ role: 'user' as const, content: 'Hallo' }],
  maxOutputTokens: 100,
  ...over,
});

describe('rows to aliases', () => {
  it('turns a provider row and an alias row into a catalog entry', () => {
    const cat = catalog(
      undefined,
      patchFromRows([row({ fallback_alias: 'gemini-flash' })], [provider]),
    );
    expect(cat.free).toMatchObject({
      provider: 'openai',
      tier: 'free',
      fallback: 'gemini-flash',
      target,
    });
    expect(cat['gemini-flash']?.provider).toBe('google');
  });

  it('skips rows that cannot be called safely', () => {
    const bad = [
      row({ alias: 'a', provider_id: 'missing' }),
      row({ alias: 'b', enabled: false }),
      row({ alias: 'c', input_eur_per_mtok: 'x' }),
    ];
    const keys = (providers: (typeof provider)[]) =>
      Object.keys(catalog(undefined, patchFromRows(bad, providers)));
    expect(keys([provider])).not.toEqual(expect.arrayContaining(['a', 'b', 'c']));
    expect(keys([{ ...provider, enabled: false }])).not.toContain('a');
    expect(keys([{ ...provider, secret_name: 'SUPABASE_SECRET_KEY' }])).not.toContain('free');
    expect(keys([{ ...provider, base_url: 'http://openrouter.ai/v1' }])).not.toContain('free');
    expect(keys([{ ...provider, base_url: 'https://10.0.0.1/v1' }])).not.toContain('free');
    expect(keys([{ ...provider, base_url: 'https://0x7f.0.0.1/v1' }])).not.toContain('free');
  });

  it('keeps the price and model of a built-in alias editable but its provider fixed', () => {
    const cat = catalog(
      undefined,
      patchFromRows(
        [row({ alias: 'claude-haiku', provider_id: 'openrouter', effort: 'low' })],
        [provider],
      ),
    );
    expect(cat['claude-haiku']?.provider).toBe('anthropic');
  });
});

describe('openai adapter', () => {
  it('sends the system text and schema, and reads text and usage', async () => {
    let seen:
      | { url: string; headers: Record<string, string>; body: Record<string, unknown> }
      | undefined;
    const fetcher = (async (url: string, init: RequestInit) => {
      seen = {
        url,
        headers: init.headers as Record<string, string>,
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
      };
      return Response.json({
        choices: [{ message: { content: '{"a":1}' } }],
        usage: { prompt_tokens: 12, completion_tokens: 3 },
      });
    }) as unknown as typeof fetch;
    const p = openAiProvider({ gatewayBase: '', secret: () => 'k' }, fetcher);
    const result = await p.complete(request({ system: 'Sei kurz.', schema: { type: 'object' } }));
    expect(result).toEqual({ text: '{"a":1}', usage: { input: 12, output: 3 } });
    expect(seen?.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(seen?.headers.Authorization).toBe('Bearer k');
    expect(seen?.body.response_format).toEqual({ type: 'json_object' });
    expect(JSON.stringify(seen?.body.messages)).toContain('JSON Schema');
  });

  it('estimates the usage when the provider omits it, never 0', async () => {
    const fetcher = (async () =>
      Response.json({
        choices: [{ message: { content: 'x'.repeat(300) } }],
      })) as unknown as typeof fetch;
    const result = await openAiProvider({ gatewayBase: '', secret: () => 'k' }, fetcher).complete(
      request(),
    );
    expect(result.usage.input).toBeGreaterThan(0);
    expect(result.usage.output).toBeGreaterThanOrEqual(100);
  });

  it('streams text and reports usage from the last chunk', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"Hal"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    const fetcher = (async () => new Response(sse)) as unknown as typeof fetch;
    const result = await openAiProvider({ gatewayBase: '', secret: () => 'k' }, fetcher).stream(
      request(),
    );
    expect(await new Response(result.body).text()).toBe('Hallo');
    expect(await result.usage).toEqual({ input: 5, output: 2 });
  });

  it('fails clearly without a key, on an error status, and when unreachable', async () => {
    const ok = (async () => new Response('slow down', { status: 429 })) as unknown as typeof fetch;
    const down = (async () => {
      throw new TypeError('network');
    }) as unknown as typeof fetch;
    await expect(openAiProvider({ gatewayBase: '' }).complete(request())).rejects.toMatchObject({
      status: 503,
    });
    await expect(
      openAiProvider({ gatewayBase: '', secret: () => 'k' }, ok).complete(request()),
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      openAiProvider({ gatewayBase: '', secret: () => 'k' }, down).complete(request()),
    ).rejects.toMatchObject({ status: 502 });
  });

  it('puts the system message first and omits the schema fields when there is none', () => {
    const body = openAiBody(request({ system: 'S' }), false);
    expect(body.messages[0]).toEqual({ role: 'system', content: 'S' });
    expect(body).not.toHaveProperty('response_format');
    expect(openAiBody(request(), true)).toMatchObject({ stream: true });
  });
});

describe('fallback chain', () => {
  const models: Record<string, ModelEntry> = {
    a: entry({ fallback: 'b' }),
    b: entry({ fallback: 'c' }),
    c: entry({ fallback: 'a' }),
    d: entry({ fallback: 'zzz' }),
  };
  const all = () => true;

  it('follows fallbacks, stops at a loop and at three models', () => {
    expect(fallbackChain('a', models, ['a', 'b', 'c'], all).map((s) => s.alias)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(fallbackChain('d', models, ['d'], all).map((s) => s.alias)).toEqual(['d']);
  });

  it('only uses fallbacks the app may use and that cost no more than the reservation', () => {
    expect(fallbackChain('a', models, ['a'], all).map((s) => s.alias)).toEqual(['a']);
    expect(
      fallbackChain('a', models, ['a', 'b', 'c'], (m) => m !== models.b).map((s) => s.alias),
    ).toEqual(['a', 'c']);
  });

  it('retries rate limits and server errors, not refusals', () => {
    expect(retryable(new ProviderError('x', 429))).toBe(true);
    expect(retryable(new ProviderError('x', 503))).toBe(true);
    expect(retryable(new ProviderError('x', 422))).toBe(false);
    expect(retryable(new ProviderError('x', 400))).toBe(false);
  });
});

describe('proxy with a fallback', () => {
  function run(first: () => Promise<never>, reserveLimit = Number.POSITIVE_INFINITY) {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const db = {
      schema: () => ({
        rpc: async (fn: string, args: Record<string, unknown>) => {
          calls.push({ fn, args });
          if (fn === 'ai_reserve' && Number(args.p_max_micro) > reserveLimit)
            return { data: null, error: { message: 'budget_exceeded:user' } };
          return { data: fn === 'ai_reserve' ? 'u1' : null, error: null };
        },
      }),
    } as unknown as SupabaseClient;
    const used: string[] = [];
    const answer: Provider = {
      async complete(r) {
        used.push(r.model.id);
        if (r.model.id === 'free-model') return first();
        return { text: 'ok', usage: { input: 10, output: 5 } };
      },
      async stream() {
        throw new Error('unused');
      },
    };
    const app = createApp(() => ({
      verifier: {
        async verify() {
          return { status: 'valid' as const, claims: { sub: 'u', mn_role: 'user' as const } };
        },
      },
      db,
      checkGrant: async () => true,
      isAdmin: async () => false,
      sync: async () => [],
      userKeys: noKeys,
      logOwn: async () => {},
      appAi: async () => ({ models: ['free', 'gemini-flash'], maxOutputTokens: 500 }),
      models: async () =>
        patchFromRows(
          [row({ alias: 'free', model_id: 'free-model', fallback_alias: 'gemini-flash' })],
          [provider],
        ),
      provider: () => answer,
    }));
    const env = { PORTAL_URL: 'https://example.org', MODEL_CATALOG: '' } as ProxyEnv;
    const ctx = {
      waitUntil() {},
      passThroughOnException() {},
      props: {},
    } as unknown as ExecutionContext;
    const post = () =>
      app.fetch(
        new Request('https://ai.example.org/v1/chat', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer t',
            Origin: 'https://rezepte.example.org',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            app: 'rezepte',
            model: 'free',
            messages: [{ role: 'user', content: 'Hi' }],
          }),
        }),
        env,
        ctx,
      );
    return { post, calls, used };
  }

  it('answers from the fallback when the free model is rate limited, and charges its price', async () => {
    const { post, calls, used } = run(async () => {
      throw new ProviderError('limit', 429);
    });
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ text: 'ok', model: 'gemini-flash' });
    expect(used).toEqual(['free-model', 'gemini-3.7-flash']);
    const flash = catalog(undefined)['gemini-flash'];
    expect(calls[1]?.args.p_cost_micro).toBe(Math.ceil(10 * flash.input + 5 * flash.output));
  });

  it('does not try another model after a refusal', async () => {
    const { post, used, calls } = run(async () => {
      throw new ProviderError('no', 422);
    });
    expect((await post()).status).toBe(422);
    expect(used).toEqual(['free-model']);
    expect(calls.at(-1)?.args.p_cost_micro).toBeNull();
  });

  it('reserves for the requested model alone when the budget cannot cover the dearer fallback', async () => {
    const { post, calls, used } = run(async () => {
      throw new ProviderError('limit', 429);
    }, 100);
    const res = await post();
    // The free model fails and its dearer fallback was dropped: nothing answers, nothing is charged.
    expect(res.status).toBe(502);
    expect(used).toEqual(['free-model']);
    const reserves = calls
      .filter((c) => c.fn === 'ai_reserve')
      .map((c) => Number(c.args.p_max_micro));
    expect(reserves).toHaveLength(2);
    expect(reserves[1]).toBeLessThan(reserves[0] ?? 0);
    expect(calls.at(-1)?.args.p_cost_micro).toBeNull();
  });

  it('records the model that answered when settling', async () => {
    const { post, calls } = run(async () => {
      throw new ProviderError('limit', 429);
    });
    await post();
    expect(calls.find((c) => c.fn === 'ai_settle')?.args.p_model).toBe('gemini-flash');
  });
});
