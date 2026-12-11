// ai.<domain> — lets hosted apps use AI models without ever holding a provider key.
// Per request: session → origin ↔ app → grant → model allow-list → budget reservation →
// provider call through AI Gateway → settle the real cost.

import { createVerifier, type Verifier } from '@mininode/gate';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { type Context, Hono } from 'hono';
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
import {
  AUTH_CODE_PATTERN,
  checkOpenAiKey,
  decryptKey,
  encryptKey,
  exchangeOpenRouterCode,
  KEY_PATTERN,
  supportsOAuth,
  VERIFIER_PATTERN,
} from './userkeys.ts';

export interface ProxyEnv extends Env {
  SUPABASE_SECRET_KEY: string;
  ANTHROPIC_API_KEY?: string;
  GEMINI_API_KEY?: string;
  AI_GATEWAY_TOKEN?: string;
  /** Keys of OpenAI-compatible providers the admin added (ADR 0036): one secret each. */
  [secret: `AI_KEY_${string}`]: string | undefined;
  /**
   * 32 random bytes, base64, the same VAULT_KEY the API Worker uses: it encrypts people's own
   * provider keys (ADR 0037). Not an AI_KEY_* name on purpose, so no provider row can ever point at
   * it. Without it the feature is off.
   */
  VAULT_KEY?: string;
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
  provider(model: ModelEntry, ownKey?: string): Provider;
  /** People's own provider keys (ADR 0037); `enabled` is false until VAULT_KEY is set. */
  userKeys: UserKeys;
  /** A call made with the person's own key: logged at 0 cost, outside the budgets. */
  logOwn(userId: string, app: string, model: string, usage: Usage | null): Promise<void>;
  /** For calls to the sign-in provider; tests pass their own. */
  fetcher?: typeof fetch;
}

export interface UserKeys {
  enabled: boolean;
  /** Providers a person may add a key for, with whether they have one. */
  list(
    userId: string,
  ): Promise<{ id: string; name: string; baseUrl?: string; last4?: string; createdAt?: string }[]>;
  put(userId: string, providerId: string, key: string): Promise<void>;
  remove(userId: string, providerId: string): Promise<void>;
  /** The decrypted key, or null. */
  get(userId: string, providerId: string): Promise<string | null>;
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
    provider: (model, ownKey) => {
      // A person's own key replaces the pool's for this call only.
      const k = ownKey
        ? { ...keys, anthropicKey: ownKey, geminiKey: ownKey, secret: () => ownKey }
        : keys;
      return model.provider === 'anthropic'
        ? anthropicProvider(k)
        : model.provider === 'openai'
          ? openAiProvider(k)
          : geminiProvider(k);
    },
    userKeys: userKeysFor(db, env.VAULT_KEY),
    async logOwn(userId, app, model, usage) {
      await db.schema('platform').rpc('ai_log_own', {
        p_user_id: userId,
        p_app_slug: app,
        p_model: model,
        p_input_tokens: usage?.input ?? null,
        p_output_tokens: usage?.output ?? null,
      });
    },
  };
}

/** Built-in providers a person may bring a key for; the admin's own providers are added to these. */
const BUILTIN_KEY_PROVIDERS = [
  { id: 'google', name: 'Google Gemini (Schlüssel aus Google AI Studio)' },
  { id: 'anthropic', name: 'Anthropic Claude (Schlüssel aus der Anthropic Console)' },
];

export function userKeysFor(db: SupabaseClient, secret: string | undefined): UserKeys {
  const table = () => db.schema('platform').from('user_ai_keys');
  return {
    enabled: Boolean(secret),
    async list(userId) {
      const [providers, mine] = await Promise.all([
        db
          .schema('platform')
          .from('ai_providers')
          .select('id, name, base_url')
          .eq('enabled', true)
          .order('id'),
        table().select('provider_id, last4, created_at').eq('user_id', userId),
      ]);
      const rows = new Map(
        ((mine.data ?? []) as { provider_id: string; last4: string; created_at: string }[]).map(
          (r) => [r.provider_id, r],
        ),
      );
      const all = [
        ...BUILTIN_KEY_PROVIDERS,
        ...((providers.data ?? []) as { id: string; name: string; base_url: string }[]).map(
          (p) => ({
            id: p.id,
            name: p.name,
            baseUrl: p.base_url,
          }),
        ),
      ];
      return all.map((p) => {
        const row = rows.get(p.id);
        return row ? { ...p, last4: row.last4, createdAt: row.created_at } : p;
      });
    },
    async put(userId, providerId, key) {
      if (!secret) throw new Error('keys unavailable');
      const { error } = await table().upsert({
        user_id: userId,
        provider_id: providerId,
        ciphertext: await encryptKey(secret, key, userId, providerId),
        last4: key.slice(-4),
        created_at: new Date().toISOString(),
      });
      if (error) throw new Error('not saved');
    },
    async remove(userId, providerId) {
      await table().delete().eq('user_id', userId).eq('provider_id', providerId);
    },
    async get(userId, providerId) {
      if (!secret) return null;
      const { data, error } = await table()
        .select('ciphertext')
        .eq('user_id', userId)
        .eq('provider_id', providerId)
        .maybeSingle();
      // A read that failed is not "no key": the call must not quietly go to the pool instead.
      if (error) throw new Error('own key unreadable');
      if (!data) return null;
      return decryptKey(secret, data.ciphertext as string, userId, providerId);
    },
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
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE',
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

  // Account → Eigene KI-Schlüssel (ADR 0037): a person's own provider keys. The browser never gets
  // a key back, only the last four characters.
  const session = async (c: Context<{ Bindings: ProxyEnv }>) => {
    const deps = depsFor(c.env);
    const origin = c.req.header('Origin') ?? null;
    const cors =
      origin && isPlatformOrigin(origin, c.env.PORTAL_URL)
        ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
        : undefined;
    const token = (c.req.header('Authorization') ?? '').replace(/^Bearer /, '');
    if (!token) return { error: problem(401, 'unauthenticated', 'Anmeldung erforderlich.', cors) };
    const verified = await deps.verifier.verify(token);
    if (verified.status !== 'valid')
      return { error: problem(401, 'unauthenticated', 'Sitzung abgelaufen.', cors) };
    if (!deps.userKeys.enabled)
      return {
        error: problem(
          503,
          'keys_unavailable',
          'Eigene Schlüssel sind noch nicht eingerichtet.',
          cors,
        ),
      };
    return { deps, cors, userId: verified.claims.sub };
  };

  app.get('/v1/keys', async (c) => {
    const s = await session(c);
    if (s.error) return s.error;
    return c.json({ providers: await s.deps.userKeys.list(s.userId) }, 200, s.cors);
  });

  app.put('/v1/keys/:provider', async (c) => {
    const s = await session(c);
    if (s.error) return s.error;
    const body = z
      .object({ key: z.string().regex(KEY_PATTERN) })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success)
      return problem(400, 'invalid_request', 'Das ist kein gültiger Schlüssel.', s.cors);
    const provider = (await s.deps.userKeys.list(s.userId)).find(
      (p) => p.id === c.req.param('provider'),
    );
    if (!provider)
      return problem(404, 'unknown_provider', 'Diesen Anbieter gibt es nicht.', s.cors);
    if (provider.baseUrl && (await checkOpenAiKey(provider.baseUrl, body.data.key)) === 'rejected')
      return problem(400, 'key_rejected', 'Der Anbieter hat den Schlüssel abgelehnt.', s.cors);
    try {
      await s.deps.userKeys.put(s.userId, provider.id, body.data.key);
    } catch {
      return problem(500, 'db_error', 'Der Schlüssel konnte nicht gespeichert werden.', s.cors);
    }
    return c.json({ ok: true, last4: body.data.key.slice(-4) }, 200, s.cors);
  });

  // "Mit OpenRouter anmelden": the portal sends the one-time code and the PKCE verifier; the key is
  // fetched here and stored like a pasted one, so it never passes through the browser.
  app.post('/v1/keys/:provider/exchange', async (c) => {
    const s = await session(c);
    if (s.error) return s.error;
    const body = z
      .object({
        code: z.string().regex(AUTH_CODE_PATTERN),
        verifier: z.string().regex(VERIFIER_PATTERN),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return problem(400, 'invalid_request', 'Ungültige Anfrage.', s.cors);
    const provider = (await s.deps.userKeys.list(s.userId)).find(
      (p) => p.id === c.req.param('provider'),
    );
    if (!provider || !supportsOAuth(provider.baseUrl))
      return problem(404, 'unknown_provider', 'Dieser Anbieter bietet keine Anmeldung an.', s.cors);
    const result = await exchangeOpenRouterCode(body.data.code, body.data.verifier, s.deps.fetcher);
    if (result.status === 'rejected')
      return problem(
        400,
        'code_rejected',
        'Die Anmeldung ist abgelaufen oder ungültig. Starte sie neu.',
        s.cors,
      );
    if (result.status === 'unavailable')
      return problem(502, 'provider_unavailable', 'Der Anbieter antwortet gerade nicht.', s.cors);
    try {
      await s.deps.userKeys.put(s.userId, provider.id, result.key);
    } catch {
      return problem(500, 'db_error', 'Der Schlüssel konnte nicht gespeichert werden.', s.cors);
    }
    return c.json({ ok: true, last4: result.key.slice(-4) }, 200, s.cors);
  });

  app.delete('/v1/keys/:provider', async (c) => {
    const s = await session(c);
    if (s.error) return s.error;
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(c.req.param('provider')))
      return problem(400, 'invalid_request', 'Ungültiger Anbieter.', s.cors);
    await s.deps.userKeys.remove(s.userId, c.req.param('provider'));
    return c.json({ ok: true }, 200, s.cors);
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
      // A person's own key for the requested model's provider (ADR 0037): the call is theirs to
      // pay, so nothing is reserved against the pool and the fallbacks are the ones they also have a key for.
      const providerOf = (m: ModelEntry) => (m.provider === 'openai' ? m.target?.id : m.provider);
      const ownKeyOf = async (m: ModelEntry) => {
        const id = providerOf(m);
        return id ? deps.userKeys.get(verified.claims.sub, id) : null;
      };
      let ownChain: { alias: ModelAlias; model: ModelEntry; key: string }[];
      try {
        ownChain = (
          await Promise.all(
            candidates.map(async (step) => ({ ...step, key: await ownKeyOf(step.model) })),
          )
        ).filter((step): step is typeof step & { key: string } => step.key !== null);
      } catch {
        return problem(503, 'keys_unavailable', 'Eigene Schlüssel sind gerade nicht lesbar.', cors);
      }
      const own = ownChain[0]?.alias === alias;
      const reserveFor = async (amount: number) =>
        deps.db.schema('platform').rpc('ai_reserve', {
          p_user_id: verified.claims.sub,
          p_app_slug: input.app,
          p_model: alias,
          p_max_micro: amount,
        });
      let reserve = Math.max(...candidates.map((step) => costOf(step.model)), costOf(model));
      // Only set on the pool path; an own-key call reserves nothing and settles by logging.
      let usageId = '';
      if (!own) {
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
        usageId = reservation.data as string;
      }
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
      const chain: { alias: ModelAlias; model: ModelEntry; key?: string }[] = own
        ? ownChain
        : candidates.filter((step, i) => i === 0 || costOf(step.model) <= reserve);
      let answered = chain[0] ?? { alias, model };
      let failure: unknown;
      let outcome:
        | { kind: 'stream'; value: StreamResult }
        | { kind: 'text'; value: ChatResult }
        | undefined;
      for (const step of chain) {
        answered = step;
        const provider = deps.provider(step.model, 'key' in step ? step.key : undefined);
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
      const settleWith = async (usage: Usage | null): Promise<void> => {
        if (own) {
          if (usage) await deps.logOwn(verified.claims.sub, input.app, answered.alias, usage);
          return;
        }
        await deps.db.schema('platform').rpc('ai_settle', {
          p_usage_id: usageId,
          p_cost_micro: usage
            ? costMicro(answered.model, usage.input, usage.output) + surcharge
            : null,
          p_input_tokens: usage?.input ?? null,
          p_output_tokens: usage?.output ?? null,
          p_model: answered.alias,
        });
      };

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
              ...(own ? { 'X-MiniNode-Key': 'own' } : {}),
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
        // The provider turned the person's own key down: say so, never fall back to the pool.
        if (own && (status === 401 || status === 403))
          return problem(
            403,
            'own_key_rejected',
            'Dein eigener Schlüssel wurde vom Anbieter abgelehnt. Prüfe ihn unter Konto → Eigene KI-Schlüssel.',
            cors,
          );
        console.error(
          JSON.stringify({
            event: 'provider_error',
            app: input.app,
            model: alias,
            status,
            // An own-key call is made with the person's key: keep the provider's text out of the log.
            error: own
              ? error instanceof ProviderError
                ? `HTTP ${error.status}`
                : 'error'
              : String(error),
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
