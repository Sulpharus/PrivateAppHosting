// Model aliases apps may request (see the manifest's `ai.models`) and what they cost.
// Prices are € per 1M tokens, which equals micro-€ per token. Provider list prices in USD are
// used as € on purpose: it slightly overestimates cost, so budgets never undershoot.
// The admin keeps ids and prices current in Verwaltung → KI-Proxy → Modelle (platform.ai_models,
// ADR 0031); these are the defaults when a row is missing. MODEL_CATALOG overrides both.

export type BuiltinAlias = 'gemini-flash' | 'gemini-pro' | 'claude-haiku' | 'claude-sonnet';
/** A built-in alias or one the admin added (ADR 0036). */
export type ModelAlias = string;

/** `anthropic` and `google` are built in; anything else is a row of `platform.ai_providers`. */
export type ProviderKind = 'anthropic' | 'google' | 'openai';

export type Tier = 'free' | 'cheap' | 'paid';

/** Where an OpenAI-compatible provider is, and the Worker secret that holds its key. */
export interface ProviderTarget {
  id: string;
  baseUrl: string;
  secretName: string;
}

export interface ModelEntry {
  provider: ProviderKind;
  /** Set for `openai` models: the provider row this alias points at. */
  target?: ProviderTarget;
  tier?: Tier;
  /** Tried when this model fails with a rate limit or a server error (ADR 0036). */
  fallback?: string;
  id: string;
  input: number;
  output: number;
  /**
   * Anthropic only: the effort level sent with every request. App calls are short (summaries,
   * extraction) and the output budget is small, so thinking stays low and leaves room for the
   * answer. Set it to null when MODEL_CATALOG points an alias at a model without effort.
   */
  effort?: 'low' | 'medium' | 'high' | null;
}

const DEFAULT_CATALOG: Record<BuiltinAlias, ModelEntry> = {
  'gemini-flash': { provider: 'google', id: 'gemini-3.7-flash', input: 0.75, output: 3.75 },
  'gemini-pro': { provider: 'google', id: 'gemini-3.1-pro', input: 2, output: 12 },
  // Claude Haiku 5.5 costs $0.10/$0.50 up to 100K input tokens and $0.50/$2.50 above; the higher
  // rate is used so a budget never undershoots.
  'claude-haiku': {
    provider: 'anthropic',
    id: 'claude-haiku-5-5',
    input: 0.5,
    output: 2.5,
    effort: 'low',
  },
  'claude-sonnet': {
    provider: 'anthropic',
    id: 'claude-sonnet-5-5',
    input: 2,
    output: 10,
    effort: 'low',
  },
};

/** Changes to some aliases: from Verwaltung → KI-Proxy (`platform.ai_models`) or `MODEL_CATALOG`. */
export type ModelPatch = Record<string, Partial<ModelEntry>>;

/**
 * The effective catalog: the defaults above, then what the admin set in Verwaltung → KI-Proxy
 * (`fromDb`), then the `MODEL_CATALOG` var (an emergency override without touching the database).
 */
export type Catalog = Record<BuiltinAlias, ModelEntry> & Record<string, ModelEntry | undefined>;

export function catalog(override: string | undefined, fromDb: ModelPatch = {}): Catalog {
  const env = override ? (JSON.parse(override) as ModelPatch) : {};
  const merged: Record<string, ModelEntry> = { ...DEFAULT_CATALOG };
  for (const alias of new Set([...Object.keys(DEFAULT_CATALOG), ...Object.keys(fromDb)])) {
    const entry = { ...DEFAULT_CATALOG[alias as BuiltinAlias], ...fromDb[alias], ...env[alias] };
    // An alias of the admin's own needs everything a row gives; a half entry is skipped.
    if (!entry.provider || !entry.id || entry.input === undefined || entry.output === undefined)
      continue;
    merged[alias] = entry as ModelEntry;
  }
  return merged as Catalog;
}

/** A row of `platform.ai_models` as the proxy reads it. */
export interface ModelRow {
  alias: string;
  model_id: string;
  input_eur_per_mtok: number | string;
  output_eur_per_mtok: number | string;
  effort: 'low' | 'medium' | 'high' | null;
  provider_id?: string | null;
  tier?: Tier | null;
  fallback_alias?: string | null;
  enabled?: boolean | null;
}

/** A row of `platform.ai_providers`. */
export interface ProviderRow {
  id: string;
  base_url: string;
  secret_name: string;
  enabled: boolean;
}

/** Same rules as the database checks: a plain https host and an `AI_KEY_` secret. */
const BASE_URL =
  /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(\/[A-Za-z0-9._~-]+)*$/;
const TLD_IS_NAME = /^https:\/\/[^/]*\.[a-z][a-z0-9-]*(\/|$)/;
const SECRET_NAME = /^AI_KEY_[A-Z0-9_]{1,40}$/;

/**
 * Rows of `platform.ai_models` as catalog changes. Unknown built-in fields, bad prices, disabled
 * rows, a provider that is missing, disabled or malformed, and a fallback that points nowhere are
 * skipped, so a bad row never reaches a request.
 */
export function patchFromRows(rows: ModelRow[], providers: ProviderRow[] = []): ModelPatch {
  const byId = new Map(providers.filter((p) => p.enabled).map((p) => [p.id, p]));
  const patch: ModelPatch = {};
  for (const row of rows) {
    if (row.enabled === false) continue;
    const input = Number(row.input_eur_per_mtok);
    const output = Number(row.output_eur_per_mtok);
    if (!row.model_id || !Number.isFinite(input) || !Number.isFinite(output)) continue;
    const alias = row.alias;
    const common = {
      id: row.model_id,
      input,
      output,
      ...(row.tier ? { tier: row.tier } : {}),
      ...(row.fallback_alias ? { fallback: row.fallback_alias } : {}),
    };
    if (alias in DEFAULT_CATALOG) {
      patch[alias] = {
        ...common,
        ...(DEFAULT_CATALOG[alias as BuiltinAlias].provider === 'anthropic'
          ? { effort: row.effort }
          : {}),
      };
      continue;
    }
    const provider = row.provider_id ? byId.get(row.provider_id) : undefined;
    if (
      !provider ||
      !BASE_URL.test(provider.base_url) ||
      !TLD_IS_NAME.test(provider.base_url) ||
      !SECRET_NAME.test(provider.secret_name)
    )
      continue;
    patch[alias] = {
      ...common,
      provider: 'openai',
      target: { id: provider.id, baseUrl: provider.base_url, secretName: provider.secret_name },
    };
  }
  return patch;
}

/**
 * Web search is billed per search on top of the tokens (Anthropic about $10 per 1,000 searches,
 * Gemini grounding per search query). One request may search several times, so a flat, generous
 * amount (micro-€) is added to the reservation and to the settled cost.
 */
export const SEARCH_SURCHARGE_MICRO = 50_000;
/** Tokens the found pages add to the prompt (up to five searches), reserved on top. */
export const SEARCH_INPUT_ALLOWANCE = 30_000;

/** Conservative token estimate for the reservation (~3 chars per token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3) + 16;
}

export function costMicro(model: ModelEntry, inputTokens: number, outputTokens: number): number {
  return Math.ceil(inputTokens * model.input + outputTokens * model.output);
}

/**
 * Caches the admin's model settings. A successful read lasts `ttlMs`; a failed read keeps the last
 * good settings (never silently back to the code defaults, which may name retired models or lower
 * prices) and is retried after `retryMs`.
 */
export function createModelCache(
  read: () => Promise<{
    data: ModelRow[] | null;
    providers?: ProviderRow[] | null;
    error: { message: string } | null;
  }>,
  options: { ttlMs?: number; retryMs?: number; now?: () => number } = {},
) {
  const { ttlMs = 60_000, retryMs = 10_000, now = Date.now } = options;
  let cached: { value: ModelPatch; expires: number } | undefined;
  return async (): Promise<ModelPatch> => {
    if (cached && cached.expires > now()) return cached.value;
    const { data, providers, error } = await read();
    if (error) {
      console.warn('ai_models could not be read, keeping the last settings', error.message);
      cached = { value: cached?.value ?? {}, expires: now() + retryMs };
    } else {
      cached = { value: patchFromRows(data ?? [], providers ?? []), expires: now() + ttlMs };
    }
    return cached.value;
  };
}
