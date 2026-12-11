// ai.<domain> — lets hosted apps use AI models without ever holding a provider key.
// Per request: session → origin ↔ app → grant → model allow-list → budget reservation →
// provider call through AI Gateway → settle the real cost.

import { createVerifier, type Verifier } from '@mininode/gate';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  catalog,
  costMicro,
  createModelCache,
  estimateTokens,
  type ModelAlias,
  type ModelEntry,
  type ModelPatch,
  type ModelRow,
  type ProviderRow,
  SEARCH_INPUT_ALLOWANCE,
  SEARCH_SURCHARGE_MICRO,
} from './models.ts';
import {
  anthropicProvider,
  type ChatRequest,
  type ChatResult,
  geminiProvider,
  openAiProvider,
  type Provider,
  ProviderError,
  type StreamResult,
  type Usage,
} from './providers.ts';
import { type SyncResult, syncCatalog } from './sync.ts';

export interface ProxyEnv extends Env {
  SUPABASE_SECRET_KEY: string;
  ANTHROPIC_API_KEY?: string;
  GEMINI_API_KEY?: string;
  AI_GATEWAY_TOKEN?: string;
  /** Keys of OpenAI-compatible providers the admin added (ADR 0036): one secret each. */
  [secret: `AI_KEY_${string}`]: string | undefined;
}

const requestSchema = z.object({
  app: z.string().regex(/^[a-z][a-z0-9-]{0,30}[a-z0-9]$/),
  model: z
    .string()
    .regex(/^[a-z][a-z0-9-]{1,30}$/)
    .optional(),
  system: z.string().max(20_000).optional(),
  messages: z
    .array(
      z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(200_000) }),
    )
    .min(1)
    .max(100),
  maxOutputTokens: z.number().int().positive().max(16_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  stream: z.boolean().optional(),
  schema: z.record(z.string(), z.unknown()).optional(),
  search: z.boolean().optional(),
});

type AppAi = { models: ModelAlias[]; maxOutputTokens: number; search?: boolean };

interface Deps {
  verifier: Verifier;
  db: SupabaseClient;
  checkGrant(token: string, slug: string): Promise<boolean>;
  isAdmin(token: string): Promise<boolean>;
  /** Pull the providers' model lists into the catalog (all enabled providers, or one). */
  sync(only?: string): Promise<SyncResult[]>;
  appAi(slug: string): Promise<AppAi | null>;
  /** The admin's model settings (Verwaltung → KI-Proxy); empty when none can be read. */
  models(): Promise<ModelPatch>;
  provider(model: ModelEntry): Provider;
}

const problem = (status: number, error: string, message: string, headers?: HeadersInit) =>
  Response.json({ error, message }, { status, ...(headers ? { headers } : {}) });

/** The calling app is identified by its origin, which must match the requested slug. */
export function originMatchesApp(origin: string | null, slug: string, portalUrl: string): boolean {
  if (!origin) return false;
  try {
    const url = new URL(origin);
    const portal = new URL(portalUrl);
    if (portal.hostname === 'localhost') return url.hostname === 'localhost';
    return url.protocol === portal.protocol && url.hostname === `${slug}.${portal.hostname}`;
  } catch {
    return false;
  }
}

/** The portal or one of its apps: the only origins a browser may be told it can call from. */
export function isPlatformOrigin(origin: string | null, portalUrl: string): boolean {
  if (!origin) return false;
  try {
    const url = new URL(origin);
    const portal = new URL(portalUrl);
    if (portal.hostname === 'localhost') return url.hostname === 'localhost';
    return (
      url.protocol === portal.protocol &&
      (url.hostname === portal.hostname || url.hostname.endsWith(`.${portal.hostname}`))
    );
  } catch {
    return false;
  }
}

const appCache = new Map<string, { value: AppAi | null; expires: number }>();
let cachedDeps: { url: string; deps: Deps } | undefined;

function defaultDeps(env: ProxyEnv): Deps {
  if (cachedDeps?.url === env.SUPABASE_URL) return cachedDeps.deps;
  const deps = buildDeps(env);
  cachedDeps = { url: env.SUPABASE_URL, deps };
  return deps;
}

function buildDeps(env: ProxyEnv): Deps {
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const keys = {
    gatewayBase: env.AI_GATEWAY_BASE,
    gatewayToken: env.AI_GATEWAY_TOKEN,
    anthropicKey: env.ANTHROPIC_API_KEY,
    geminiKey: env.GEMINI_API_KEY,
    // Only AI_KEY_* secrets can be named by a provider row (the database checks it as well).
    secret: (name: string) =>
      name.startsWith('AI_KEY_')
        ? (env as unknown as Record<string, string | undefined>)[name]
        : undefined,
  };
  return {
    verifier: createVerifier(env.SUPABASE_URL),
    db,
    async checkGrant(token, slug) {
      const asUser = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data } = await asUser.schema('platform').rpc('has_grant', { p_slug: slug });
      return data === true;
    },
    async isAdmin(token) {
      const asUser = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data } = await asUser.schema('platform').rpc('is_admin');
      return data === true;
    },
    sync: (only) => syncCatalog(db, keys.secret, only ? { only } : {}),
    async appAi(slug) {
      const hit = appCache.get(slug);
      if (hit && hit.expires > Date.now()) return hit.value;
      const { data } = await db
        .schema('platform')
        .from('apps')
        .select('manifest')
        .eq('slug', slug)
        .maybeSingle();
      const ai = (
        data?.manifest as
          | { ai?: { models?: ModelAlias[]; maxOutputTokens?: number; search?: boolean } }
          | undefined
      )?.ai;
      const value = ai?.models?.length
        ? {
            models: ai.models,
            maxOutputTokens: ai.maxOutputTokens ?? 2000,
            search: ai.search === true,
          }
        : null;
      appCache.set(slug, { value, expires: Date.now() + 60_000 });
      return value;
    },
    models: createModelCache(async () => {
      const { data, error } = await db
        .schema('platform')
        .from('ai_models')
        .select(
          'alias, model_id, input_eur_per_mtok, output_eur_per_mtok, effort, provider_id, tier, fallback_alias, enabled',
        );
      const providers = await db
        .schema('platform')
        .from('ai_providers')
        .select('id, base_url, secret_name, enabled');
      return {
        data: data as ModelRow[] | null,
        providers: providers.data as ProviderRow[] | null,
        error: error ?? providers.error,
      };
    }),
    provider: (model) =>
      model.provider === 'anthropic'
        ? anthropicProvider(keys)
        : model.provider === 'openai'
          ? openAiProvider(keys)
          : geminiProvider(keys),
  };
}

/** Rate limits, timeouts and server errors are worth another model; a refusal or a bad request is not. */
export const retryable = (error: unknown): boolean =>
  !(error instanceof ProviderError) ||
  error.status === 408 ||
  error.status === 429 ||
  error.status >= 500;

/**
 * The aliases to try, in order: the requested one, then its fallbacks. At most three, no
 * repeats, only aliases the app may use, and only while `affordable` holds, so a fallback can
 * never cost more than the amount that was reserved.
 */
export function fallbackChain(
  alias: ModelAlias,
  models: Record<string, ModelEntry | undefined>,
  allowed: string[],
  affordable: (model: ModelEntry) => boolean,
): { alias: ModelAlias; model: ModelEntry }[] {
  const chain: { alias: ModelAlias; model: ModelEntry }[] = [];
  const seen = new Set<string>();
  let next: string | undefined = alias;
  while (next && !seen.has(next) && chain.length < 3) {
    seen.add(next);
    const model: ModelEntry | undefined = models[next];
    if (!model) break;
    if (chain.length === 0 || (allowed.includes(next) && affordable(model)))
      chain.push({ alias: next, model });
    next = model.fallback;
  }
  return chain;
}

export function createApp(depsFor: (env: ProxyEnv) => Deps = defaultDeps) {
  const app = new Hono<{ Bindings: ProxyEnv }>();

  app.options('*', (c) => {
    const origin = c.req.header('Origin') ?? null;
    // An origin outside the platform gets no CORS headers, so its browser blocks the call.
    if (!isPlatformOrigin(origin, c.env.PORTAL_URL)) return c.body(null, 204);
    return c.body(null, 204, {
      'Access-Control-Allow-Origin': origin as string,
      'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    });
  });

  app.get('/health', (c) => c.json({ ok: true }));

  // Verwaltung → KI-Proxy: "Modelle abrufen". Admin only; the nightly cron does the same.
  app.post('/v1/sync', async (c) => {
    const deps = depsFor(c.env);
    const origin = c.req.header('Origin') ?? null;
    const cors =
      origin && isPlatformOrigin(origin, c.env.PORTAL_URL)
        ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
        : undefined;
    const token = (c.req.header('Authorization') ?? '').replace(/^Bearer /, '');
    if (!token) return problem(401, 'unauthenticated', 'Anmeldung erforderlich.', cors);
    const verified = await deps.verifier.verify(token);
    if (verified.status !== 'valid')
      return problem(401, 'unauthenticated', 'Sitzung abgelaufen.', cors);
    if (!(await deps.isAdmin(token))) return problem(403, 'forbidden', 'Nur für Admins.', cors);
    const body = z
      .object({
        provider: z
          .string()
          .regex(/^[a-z][a-z0-9-]{1,30}$/)
          .optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return problem(400, 'invalid_request', 'Ungültige Anfrage.', cors);
    const results = await deps.sync(body.data.provider);
    return c.json({ results }, 200, cors);
  });

  const handle = (mode: 'chat' | 'json') =>
    app.post(`/v1/${mode}`, async (c) => {
      const deps = depsFor(c.env);
      const origin = c.req.header('Origin') ?? null;
      const cors =
        origin && isPlatformOrigin(origin, c.env.PORTAL_URL)
          ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
          : undefined;

      const token = (c.req.header('Authorization') ?? '').replace(/^Bearer /, '');
      if (!token) return problem(401, 'unauthenticated', 'Anmeldung erforderlich.', cors);
      const verified = await deps.verifier.verify(token);
      if (verified.status !== 'valid')
        return problem(401, 'unauthenticated', 'Sitzung abgelaufen.', cors);

      const parsed = requestSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success)
        return problem(
          400,
          'invalid_request',
          parsed.error.issues[0]?.message ?? 'Ungültige Anfrage.',
          cors,
        );
      const input = parsed.data;
      if (mode === 'json' && !input.schema)
        return problem(400, 'invalid_request', 'schema fehlt.', cors);

      if (!originMatchesApp(origin, input.app, c.env.PORTAL_URL)) {
        return problem(403, 'origin_mismatch', 'Die Anfrage kommt nicht von dieser App.', cors);
      }
      const [allowed, ai] = await Promise.all([
        deps.checkGrant(token, input.app),
        deps.appAi(input.app),
      ]);
      if (!allowed) return problem(403, 'forbidden', 'App nicht freigegeben.', cors);
      if (!ai) return problem(403, 'ai_disabled', 'KI ist für diese App nicht aktiviert.', cors);

      if (input.search && mode === 'json') {
        return problem(
          400,
          'invalid_request',
          'Websuche geht nur im Chat: erst suchen (chat), dann das Ergebnis mit json ordnen.',
          cors,
        );
      }
      if (input.search && !ai.search) {
        return problem(
          403,
          'search_not_allowed',
          'Die Websuche ist für diese App nicht aktiviert (mininode.json: ai.search).',
          cors,
        );
      }
      const alias = input.model ?? ai.models[0];
      if (!alias || !ai.models.includes(alias)) {
        return problem(
          403,
          'model_not_allowed',
          `Modell ${alias ?? '?'} ist für diese App nicht freigegeben.`,
          cors,
        );
      }
      const models = catalog(c.env.MODEL_CATALOG || undefined, await deps.models());
      const model = models[alias];
      if (!model)
        return problem(
          503,
          'model_unavailable',
          `Modell ${alias} ist gerade nicht eingerichtet.`,
          cors,
        );
      if (input.search && model.provider === 'openai')
        return problem(
          400,
          'invalid_request',
          'Dieses Modell kann nicht im Web suchen. Nimm ein Gemini- oder Claude-Modell.',
          cors,
        );
      const maxOutputTokens = Math.min(
        input.maxOutputTokens ?? ai.maxOutputTokens,
        ai.maxOutputTokens,
      );
      const promptText = [
        input.system ?? '',
        ...input.messages.map((m) => m.content),
        JSON.stringify(input.schema ?? ''),
      ].join('\n');
      const surcharge = input.search ? SEARCH_SURCHARGE_MICRO : 0;
      // Search results are added to the prompt by the provider: reserve room for them as well.
      const searchTokens = input.search ? SEARCH_INPUT_ALLOWANCE : 0;
      const costOf = (m: ModelEntry) =>
        costMicro(m, estimateTokens(promptText) + searchTokens, maxOutputTokens) + surcharge;
      // Fallbacks (ADR 0036) can only answer if their worst case was reserved too. So reserve for
      // the dearest model of the chain; when the budget cannot cover that, reserve for the
      // requested model alone and drop the fallbacks that would cost more.
      const candidates = fallbackChain(
        alias,
        models,
        ai.models,
        (m) => !(input.search && m.provider === 'openai'),
      );
      const reserveFor = async (amount: number) =>
        deps.db.schema('platform').rpc('ai_reserve', {
          p_user_id: verified.claims.sub,
          p_app_slug: input.app,
          p_model: alias,
          p_max_micro: amount,
        });
      let reserve = Math.max(...candidates.map((step) => costOf(step.model)), costOf(model));
      let reservation = await reserveFor(reserve);
      if (
        reservation.error &&
        candidates.length > 1 &&
        /budget_exceeded/.test(reservation.error.message)
      ) {
        reserve = costOf(model);
        reservation = await reserveFor(reserve);
      }
      if (reservation.error) {
        const scope = /budget_exceeded:(\w+)/.exec(reservation.error.message)?.[1];
        if (scope)
          return problem(
            402,
            'budget_exceeded',
            `Das KI-Budget (${scope}) ist für diesen Monat aufgebraucht.`,
            cors,
          );
        return problem(500, 'db_error', reservation.error.message, cors);
      }
      const usageId = reservation.data as string;
      const request: ChatRequest = {
        model,
        system: input.system,
        messages: input.messages,
        maxOutputTokens,
        temperature: input.temperature,
        schema: mode === 'json' ? input.schema : undefined,
        search: input.search,
      };
      // The model that answers: the requested one, or a fallback when it is rate limited or down.
      const chain = candidates.filter((step, i) => i === 0 || costOf(step.model) <= reserve);
      let answered = chain[0] ?? { alias, model };
      let failure: unknown;
      let outcome:
        | { kind: 'stream'; value: StreamResult }
        | { kind: 'text'; value: ChatResult }
        | undefined;
      for (const step of chain) {
        answered = step;
        const provider = deps.provider(step.model);
        const call: ChatRequest = { ...request, model: step.model };
        try {
          outcome =
            mode === 'chat' && input.stream
              ? { kind: 'stream', value: await provider.stream(call) }
              : { kind: 'text', value: await provider.complete(call) };
          break;
        } catch (error) {
          failure = error;
          if (!retryable(error)) break;
        }
      }
      const settleWith = (usage: Usage | null) =>
        deps.db.schema('platform').rpc('ai_settle', {
          p_usage_id: usageId,
          p_cost_micro: usage
            ? costMicro(answered.model, usage.input, usage.output) + surcharge
            : null,
          p_input_tokens: usage?.input ?? null,
          p_output_tokens: usage?.output ?? null,
          p_model: answered.alias,
        });

      try {
        if (!outcome) throw failure;
        if (outcome.kind === 'stream') {
          const result = outcome.value;
          c.executionCtx.waitUntil(
            result.usage.then(
              (usage) => settleWith(usage),
              () => settleWith(null),
            ),
          );
          return new Response(result.body, {
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store',
              'X-MiniNode-Model': answered.alias,
              ...cors,
            },
          });
        }

        const result = outcome.value;
        await settleWith(result.usage);
        const usage = { inputTokens: result.usage.input, outputTokens: result.usage.output };
        if (mode === 'json') {
          try {
            return c.json(
              { json: JSON.parse(result.text) as unknown, usage, model: answered.alias },
              200,
              cors,
            );
          } catch {
            return problem(
              502,
              'invalid_json',
              'Das Modell hat kein gültiges JSON geliefert.',
              cors,
            );
          }
        }
        return c.json(
          {
            text: result.text,
            usage,
            model: answered.alias,
            ...(result.sources ? { sources: result.sources } : {}),
          },
          200,
          cors,
        );
      } catch (error) {
        await settleWith(null);
        const status = error instanceof ProviderError ? error.status : 502;
        console.error(
          JSON.stringify({
            event: 'provider_error',
            app: input.app,
            model: alias,
            status,
            error: String(error),
          }),
        );
        return problem(
          status === 422 ? 422 : 502,
          'provider_error',
          'Der KI-Anbieter hat die Anfrage nicht beantwortet.',
          cors,
        );
      }
    });

  handle('chat');
  handle('json');
  return app;
}

const app = createApp();

export default {
  fetch: app.fetch,
  // Nightly: refresh the models every provider offers (wrangler.jsonc: triggers.crons).
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      defaultDeps(env)
        .sync()
        .then((results) => {
          for (const r of results)
            if (!r.ok) console.warn('model sync failed', r.provider, r.error);
        }),
    );
  },
} satisfies ExportedHandler<ProxyEnv>;
