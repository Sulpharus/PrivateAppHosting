// What the Google (ADR 0010) and Apple (ADR 0033) calendar syncs share: the subrequest budget,
// errors the Kalender shows, the per-run lock (gcal_begin/finish) and the Kalender-only check.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Context } from 'hono';
import type { ApiEnv } from '../env.ts';
import { type AppContext, problem } from './auth.ts';
import { adminClient } from './supabase.ts';

export type Provider = 'google' | 'apple';
export type Db = SupabaseClient;

export const log = (event: string, detail: Record<string, unknown>) =>
  console.log(JSON.stringify({ event, ...detail }));

export class OutOfBudget extends Error {}
/** Counts subrequests; a run stops cleanly when its share is used up. */
export class Budget {
  constructor(private left: number) {}
  take(): void {
    if (this.left <= 0) throw new OutOfBudget('subrequest budget used up');
    this.left--;
  }
  get remaining(): number {
    return this.left;
  }
}

/** A failure the user should see in the Kalender ("Zugang erneuern" and so on). */
export class SyncError extends Error {
  constructor(
    readonly code: string,
    message = code,
  ) {
    super(message);
  }
}

/**
 * The stored sync error is `code` or `code|detail`: the detail (the provider's or database's own
 * message, never a credential) shows in the Kalender, so a failure can be told apart without logs.
 */
export function errorText(code: string, err: unknown): string {
  // only an Error's own message: a thrown object would read "[object Object]"
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  // by code point, so a cut never splits a character
  const detail =
    message === code ? '' : [...message.replace(/\s+/g, ' ').trim()].slice(0, 240).join('');
  return detail ? `${code}|${detail}` : code;
}

/** Splits a stored sync error into its code and detail. */
export function splitError(text: string | null | undefined): {
  error: string | null;
  errorDetail: string | null;
} {
  if (!text) return { error: null, errorDetail: null };
  const at = text.indexOf('|');
  return at < 0
    ? { error: text, errorDetail: null }
    : { error: text.slice(0, at), errorDetail: text.slice(at + 1) || null };
}

export async function rpc<T>(
  budget: Budget,
  db: Db,
  fn: string,
  args: Record<string, unknown>,
): Promise<T> {
  budget.take();
  const { data, error } = await db.schema('platform').rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

export interface SyncState {
  target_calendar_id: string | null;
  target_sync_token: string | null;
  target_page_token: string | null;
}

/**
 * One locked sync run of a provider for a user: begin (null: not due, running or not allowed),
 * the provider's work, finish with its status. `size` is the run's share of the invocation's
 * subrequests (two are kept to finish).
 */
export async function runSync(
  env: ApiEnv,
  provider: Provider,
  userId: string,
  size: number,
  minGap: string | null,
  work: (budget: Budget, db: Db, state: SyncState) => Promise<void>,
): Promise<{ ran: boolean; error?: string; paused?: boolean }> {
  const db = adminClient(env);
  const budget = new Budget(size - 2);
  const state = await rpc<SyncState | null>(budget, db, 'gcal_begin', {
    p_user: userId,
    p_min_gap: minGap,
    p_provider: provider,
  }).catch(() => null);
  if (!state) return { ran: false };
  let error: string | null = null;
  let detail: unknown = null;
  let paused = false;
  try {
    await work(budget, db, state);
  } catch (err) {
    if (err instanceof OutOfBudget) {
      paused = true;
      log(`${provider === 'google' ? 'gcal' : 'acal'}_sync_paused`, { user: userId });
    } else {
      error =
        err instanceof SyncError
          ? err.code
          : err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
            ? err.code
            : 'sync_failed';
      detail = err;
      log(`${provider === 'google' ? 'gcal' : 'acal'}_sync_failed`, {
        user: userId,
        error: String(err),
      });
    }
  }
  const { error: finishError } = await db.schema('platform').rpc('gcal_finish', {
    p_user: userId,
    p_error: error && detail !== null ? errorText(error, detail) : error,
    p_paused: paused,
    p_provider: provider,
  });
  if (finishError)
    log('gcal_finish_failed', { user: userId, provider, error: finishError.message });
  return { ran: true, ...(error ? { error } : {}), ...(paused ? { paused } : {}) };
}

/**
 * Only the Kalender's own pages (browsers set Origin), for people who may use the Kalender and
 * have passed the second factor: the same checks as /google/token (ADR 0004).
 */
export async function kalenderOnly(c: Context<AppContext>): Promise<Response | null> {
  const { data } = await adminClient(c.env)
    .schema('platform')
    .from('app_origins')
    .select('app_slug')
    .eq('origin', (c.req.header('Origin') ?? '').toLowerCase())
    .maybeSingle<{ app_slug: string }>();
  if (data?.app_slug !== 'kalender') return problem(403, 'forbidden', 'Nur aus dem Kalender.');
  const asUser = createClient(c.env.SUPABASE_URL, c.env.SUPABASE_PUBLISHABLE_KEY, {
    global: { headers: { Authorization: `Bearer ${c.get('token')}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: allowed } = await asUser
    .schema('platform')
    .rpc('has_grant', { p_slug: 'kalender' });
  if (allowed !== true)
    return problem(403, 'forbidden', 'Der Kalender ist für dich nicht freigegeben.');
  return null;
}

/** Kalender source ids: own calendars `col:<id>`, other apps' types `app:<slug>:<type>`. */
export const SOURCE_ID = /^(col:[0-9a-f-]{36}|app:[a-z][a-z0-9-]{0,30}[a-z0-9]:[a-z_]{1,40})$/;
