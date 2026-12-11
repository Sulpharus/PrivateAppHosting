// Pulls the model list of every OpenAI-compatible provider (GET <base_url>/models) into
// `platform.ai_model_catalog` (ADR 0036). It only suggests: a model is usable once the admin makes
// an alias of it. Runs nightly (cron) and on demand from Verwaltung → KI-Proxy.

import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

export interface CatalogRow {
  model_id: string;
  name: string | null;
  /** US dollars per million tokens, as the provider lists them (null: no price given). */
  input_per_mtok: number | null;
  output_per_mtok: number | null;
  free: boolean;
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,99}$/;
const MAX_MODELS = 1000;
const MAX_BYTES = 4_000_000;
const COOLDOWN_MS = 60_000;

const listSchema = z.object({
  data: z.array(z.unknown()),
});

const itemSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  pricing: z
    .object({
      prompt: z.union([z.string(), z.number()]),
      completion: z.union([z.string(), z.number()]),
    })
    .partial()
    .optional(),
});

/** OpenRouter lists USD per token as strings; a negative value means "varies" (auto routers). */
function perMillion(value: string | number | undefined): number | null {
  if (value === undefined) return null;
  const perToken = Number(value);
  if (!Number.isFinite(perToken) || perToken < 0) return null;
  const perMtok = Math.round(perToken * 1e6 * 1e6) / 1e6;
  return perMtok <= 100_000 ? perMtok : null;
}

/** The models in a provider's answer; entries that do not fit are skipped, never fatal. */
export function parseModelList(body: unknown): CatalogRow[] {
  const list = listSchema.safeParse(body);
  if (!list.success) return [];
  const seen = new Set<string>();
  const rows: CatalogRow[] = [];
  for (const entry of list.data.data) {
    const item = itemSchema.safeParse(entry);
    if (!item.success || !MODEL_ID.test(item.data.id) || seen.has(item.data.id)) continue;
    seen.add(item.data.id);
    const input = perMillion(item.data.pricing?.prompt);
    const output = perMillion(item.data.pricing?.completion);
    rows.push({
      model_id: item.data.id,
      name: item.data.name ? item.data.name.slice(0, 120) : null,
      input_per_mtok: input,
      output_per_mtok: output,
      free: item.data.id.endsWith(':free') || (input === 0 && output === 0),
    });
    if (rows.length >= MAX_MODELS) break;
  }
  return rows;
}

async function readCapped(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error('answer too large');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

export interface SyncProvider {
  id: string;
  base_url: string;
  secret_name: string;
  last_sync_at: string | null;
}

export interface SyncResult {
  provider: string;
  ok: boolean;
  models?: number;
  error?: string;
  skipped?: 'cooldown';
}

/** Fetch one provider's list. The key goes only to the provider's own address, never anywhere else. */
export async function fetchCatalog(
  provider: SyncProvider,
  key: string,
  fetcher: typeof fetch = fetch,
): Promise<CatalogRow[]> {
  const response = await fetcher(`${provider.base_url}/models`, {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  let body: unknown;
  try {
    body = JSON.parse(await readCapped(response));
  } catch (caught) {
    // Never keep a fragment of the answer in the message.
    throw new Error(
      caught instanceof Error && caught.message === 'answer too large'
        ? 'answer too large'
        : 'Antwort ist kein JSON',
    );
  }
  const rows = parseModelList(body);
  if (rows.length === 0) throw new Error('keine Modelle in der Antwort');
  return rows;
}

/**
 * Sync the enabled providers (or one). Each provider records its own outcome, so one broken
 * provider neither stops the others nor leaves a stale "ok". Within a minute of the last pull a
 * provider is left alone.
 */
export async function syncCatalog(
  db: SupabaseClient,
  secret: (name: string) => string | undefined,
  options: { only?: string; fetcher?: typeof fetch; now?: () => number } = {},
): Promise<SyncResult[]> {
  const now = options.now ?? Date.now;
  let query = db
    .schema('platform')
    .from('ai_providers')
    .select('id, base_url, secret_name, last_sync_at')
    .eq('enabled', true);
  if (options.only) query = query.eq('id', options.only);
  const { data, error } = await query;
  if (error || !data)
    return [{ provider: options.only ?? '*', ok: false, error: 'Anbieter nicht lesbar' }];

  const results: SyncResult[] = [];
  for (const provider of data as SyncProvider[]) {
    if (provider.last_sync_at && now() - Date.parse(provider.last_sync_at) < COOLDOWN_MS) {
      results.push({ provider: provider.id, ok: true, skipped: 'cooldown' });
      continue;
    }
    const startedAt = new Date(now()).toISOString();
    const record = (message: string | null) =>
      db
        .schema('platform')
        .from('ai_providers')
        .update({ last_sync_at: startedAt, last_sync_error: message })
        .eq('id', provider.id);
    const key = provider.secret_name.startsWith('AI_KEY_')
      ? secret(provider.secret_name)
      : undefined;
    if (!key) {
      await record(
        `Schlüssel ${provider.secret_name} fehlt (GitHub-Geheimnis eintragen, Deploy starten).`,
      );
      results.push({ provider: provider.id, ok: false, error: 'key missing' });
      continue;
    }
    try {
      const rows = await fetchCatalog(provider, key, options.fetcher);
      for (let at = 0; at < rows.length; at += 200) {
        const { error: failed } = await db
          .schema('platform')
          .from('ai_model_catalog')
          .upsert(
            rows.slice(at, at + 200).map((row) => ({
              provider_id: provider.id,
              ...row,
              seen_at: startedAt,
            })),
            { onConflict: 'provider_id,model_id' },
          );
        if (failed) throw new Error('Katalog nicht gespeichert');
      }
      // Models the provider no longer lists drop out; only after a complete, successful pull.
      const { error: dropped } = await db
        .schema('platform')
        .from('ai_model_catalog')
        .delete()
        .eq('provider_id', provider.id)
        .lt('seen_at', startedAt);
      if (dropped) throw new Error('Veraltete Modelle nicht entfernt');
      await record(null);
      results.push({ provider: provider.id, ok: true, models: rows.length });
    } catch (caught) {
      const reason = caught instanceof Error ? caught.message : 'Fehler';
      await record(`Abruf fehlgeschlagen: ${reason}`.slice(0, 200));
      results.push({ provider: provider.id, ok: false, error: reason });
    }
  }
  return results;
}
