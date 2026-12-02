// Apple (iCloud) Calendar sync for the Kalender app over CalDAV (ADR 0033), the same model as
// the Google sync (ADR 0010):
//   GET    /apple                  Apple account state for "Dein Konto"
//   POST   /apple                  connect: Apple ID + app-specific password (portal only)
//   DELETE /apple                  disconnect: forget the password, switch the sync off
//   GET    /apple/calendar         state for the switch in the Kalender header
//   PUT    /apple/calendar         switch on/off, choose sources and iCloud calendars
//   POST   /apple/calendar/sync    sync now (the Kalender calls it when opened)
// iCloud keeps a series and its changed occurrences in one resource: the series is linked as
// `href`, a changed occurrence as `href#<local key>` (lib/ical.ts). Writes fetch the resource
// first and replace only what the record owns, so nothing else in iCloud is lost.

import { Hono } from 'hono';
import { z } from 'zod';
import type { ApiEnv } from '../env.ts';
import { type AppContext, problem, requireUser } from '../lib/auth.ts';
import { CalDav, CalDavError, sameEtag } from '../lib/caldav.ts';
import {
  type Budget,
  type Db,
  kalenderOnly,
  log,
  rpc,
  runSync,
  SOURCE_ID,
  SyncError,
  splitError,
} from '../lib/calsync.ts';
import { type ApplyItem, DEFAULT_TZ, type PlanRecord, paletteColor } from '../lib/gcal.ts';
import { seal, unseal } from '../lib/google.ts';
import { applyItems, cancelOccurrence, recordIcs } from '../lib/ical.ts';
import { adminClient } from '../lib/supabase.ts';

const PROVIDER = { p_provider: 'apple' } as const;
/** The iCloud calendar that MiniNode's own sources go to. */
const TARGET_NAME = 'MiniNode';
/** Resources per calendar-multiget request. */
const BATCH = 40;

/**
 * The key that seals Apple passwords: the vault key of the host-level API keys (ADR 0006), set
 * on every installation, so Apple needs no secret of its own.
 */
export function caldavKey(env: ApiEnv): string | null {
  return env.VAULT_KEY || null;
}

export interface Account {
  dav: CalDav;
  home: string;
}

async function account(env: ApiEnv, db: Db, userId: string, budget: Budget): Promise<Account> {
  const key = caldavKey(env);
  if (!key) throw new SyncError('apple_not_configured');
  budget.take();
  const { data } = await db
    .schema('platform')
    .from('caldav_accounts')
    .select('email, password_enc, home_url')
    .eq('user_id', userId)
    .maybeSingle<{ email: string; password_enc: string; home_url: string | null }>();
  if (!data) throw new SyncError('apple_not_connected');
  const password = await unseal(key, data.password_enc, `apple:${userId}`).catch(() => null);
  if (!password) throw new SyncError('apple_auth_invalid');
  const dav = new CalDav(data.email, password, () => budget.take());
  let home = data.home_url;
  if (!home) {
    home = (await dav.discover()).home;
    await db
      .schema('platform')
      .from('caldav_accounts')
      .update({ home_url: home })
      .eq('user_id', userId);
  }
  return { dav, home };
}

/**
 * The calendar "MiniNode" in iCloud: the stored one, else a writable calendar of that name (one
 * made by hand on the iPhone counts), else a new one. If iCloud refuses to create it, the person
 * is asked to make it themselves.
 */
export async function ensureTarget(a: Account, path: string | null): Promise<string> {
  if (path && (await a.dav.exists(new URL(path, a.home).toString()))) return path;
  const named = (await a.dav.calendars(a.home)).find(
    (c) => c.writable && c.name.trim().toLowerCase() === TARGET_NAME.toLowerCase(),
  );
  if (named) return named.href;
  try {
    return await a.dav.mkcalendar(
      a.home,
      TARGET_NAME,
      `mininode-${crypto.randomUUID().slice(0, 8)}`,
    );
  } catch (err) {
    if (err instanceof CalDavError && [400, 403, 405, 409, 415, 424, 501].includes(err.status))
      throw new SyncError('apple_no_target', err.message);
    throw err;
  }
}

async function calendarList(a: Account, target: string) {
  return (await a.dav.calendars(a.home))
    .filter((c) => c.href !== target)
    .map((c) => ({
      google_id: c.href,
      name: c.name,
      color: paletteColor(c.color?.slice(0, 7)),
      writable: c.writable,
    }));
}

interface PageState {
  /** The sync token to store once the remaining resources are in. */
  next: string | null;
  hrefs: string[];
}

/**
 * Brings iCloud's changes of one calendar in: sync-collection lists what changed, then the
 * resources come in batches. Where the budget ends, the rest waits in `page_token`.
 */
async function pull(
  budget: Budget,
  db: Db,
  a: Account,
  userId: string,
  calendar: string,
  kind: 'pull' | 'push',
  syncToken: string | null,
  pageToken: string | null,
): Promise<void> {
  const url = new URL(calendar, a.home).toString();
  let page: PageState | null = null;
  try {
    page = pageToken ? (JSON.parse(pageToken) as PageState) : null;
  } catch {
    page = null;
  }
  const apply = async (
    items: ApplyItem[],
    seen: string[] | null,
    done: boolean,
    rest: PageState | null,
  ) => {
    items.sort((x, y) => Number(Boolean(x.master_event_id)) - Number(Boolean(y.master_event_id)));
    const result = await rpc<{ failed?: { event_id: string; error: string }[] }>(
      budget,
      db,
      'gcal_apply',
      {
        p_user: userId,
        p_calendar: calendar,
        p_kind: kind,
        p_items: items,
        p_sync_token: done ? (rest?.next ?? null) : null,
        p_page_token: done ? null : JSON.stringify(rest),
        p_seen: seen,
        ...PROVIDER,
      },
    );
    if (result?.failed?.length)
      log('acal_apply_failed', { user: userId, calendar, failed: result.failed.slice(0, 20) });
  };

  if (!page) {
    let listing = await a.dav.syncCollection(url, syncToken);
    const fresh = !syncToken || Boolean(listing.invalid);
    if (listing.invalid) listing = await a.dav.syncCollection(url, null);
    const removed: ApplyItem[] = listing.removed.map((href) => ({ event_id: href, deleted: true }));
    page = { next: listing.token, hrefs: listing.changed.map((c) => c.href) };
    // a fresh listing names every resource: what is not in it is gone (kind pull only)
    const seen = fresh && kind === 'pull' ? page.hrefs : null;
    if (removed.length || seen || !page.hrefs.length)
      await apply(removed, seen, page.hrefs.length === 0, page);
    if (!page.hrefs.length) return;
  }
  while (page.hrefs.length) {
    const batch = page.hrefs.slice(0, BATCH);
    const got = await a.dav.multiget(url, batch);
    const items: ApplyItem[] = [];
    for (const r of got) {
      if (r.status === 404 || r.status === 410) items.push({ event_id: r.href, deleted: true });
      else if (r.data !== null) items.push(...applyItems(r.href, r.etag, r.data, DEFAULT_TZ));
      // anything else (a passing 403/5xx, data missing) is no deletion: stop, the rest waits
      else throw new CalDavError('apple_error', `resource unreadable (${r.status})`, r.status);
    }
    page = { next: page.next, hrefs: page.hrefs.slice(BATCH) };
    await apply(items, null, page.hrefs.length === 0, page);
  }
}

interface PlanOp {
  kind: 'push' | 'pull';
  record: PlanRecord;
  event_id: string | null;
  calendar_id: string | null;
  etag: string | null;
}
interface Plan {
  target: string | null;
  prefs: { sources?: Record<string, { color?: string }> } | null;
  deletes: {
    record_id: string;
    calendar_id: string;
    event_id: string;
    kind: string;
    etag: string | null;
  }[];
  upserts: PlanOp[];
}

const splitId = (id: string): { href: string; key: string | null } => {
  const at = id.indexOf('#');
  return at < 0 ? { href: id, key: null } : { href: id.slice(0, at), key: id.slice(at + 1) };
};

/** Sends MiniNode's changes to iCloud and stores the links. */
async function push(budget: Budget, db: Db, a: Account, userId: string, target: string) {
  const plan = await rpc<Plan>(budget, db, 'gcal_push_plan', {
    p_user: userId,
    p_limit: Math.max(0, Math.floor((budget.remaining - 1) / 3)),
    ...PROVIDER,
  });
  const links: Record<string, unknown>[] = [];
  const removed: string[] = [];
  const at = (href: string) => new URL(href, a.home).toString();
  const link = (
    r: PlanRecord,
    calendar: string,
    eventId: string,
    etag: string | null,
    version: number,
    kind: string,
  ) =>
    links.push({ record_id: r.id, calendar_id: calendar, event_id: eventId, etag, version, kind });
  try {
    for (const d of plan.deletes) {
      if (budget.remaining < 3) break;
      const { href, key } = splitId(d.event_id);
      if (key) {
        // a changed occurrence deleted here: the series skips that date in iCloud too
        const existing = await a.dav.get(at(href));
        const next = existing ? cancelOccurrence(existing.data, key, DEFAULT_TZ) : null;
        if (existing && next) await a.dav.put(at(href), next, existing.etag || '');
      } else await a.dav.remove(at(href));
      removed.push(d.record_id);
    }
    for (const op of plan.upserts) {
      if (budget.remaining < 4) break;
      const r = op.record;
      const calendar = op.kind === 'push' ? target : op.calendar_id;
      if (!calendar) continue;
      const own = op.kind === 'pull' || (r.created_by_app ?? 'kalender') === 'kalender';
      const options = { own, mirrored: op.kind === 'push', tz: DEFAULT_TZ };
      const known = op.event_id && op.calendar_id === calendar ? splitId(op.event_id) : null;
      if (known) {
        const existing = await a.dav.get(at(known.href));
        if (existing) {
          const ics = recordIcs(r, { ...options, existing: existing.data, key: known.key });
          // only over the version we fetched; iCloud changed since our last pull: it decides first
          if (op.etag && existing.etag && !sameEtag(existing.etag, op.etag)) {
            link(r, calendar, op.event_id ?? known.href, null, -1, op.kind);
            continue;
          }
          const result = await a.dav.put(at(known.href), ics, existing.etag || '');
          if (result === 'conflict') {
            link(r, calendar, op.event_id ?? known.href, null, -1, op.kind);
            continue;
          }
          if (result === 'refused') {
            log('acal_push_refused', { user: userId, record: r.id });
            link(r, calendar, op.event_id ?? known.href, existing.etag, r.version, op.kind);
            continue;
          }
          const etag = result.etag || (await a.dav.get(at(known.href)))?.etag || null;
          link(r, calendar, op.event_id ?? known.href, etag, r.version, op.kind);
          continue;
        }
        if (known.key) {
          // the series is gone: the occurrence goes with it on the next pull
          continue;
        }
      }
      const href = `${calendar.endsWith('/') ? calendar : `${calendar}/`}${r.id}.ics`;
      let result = await a.dav.put(at(href), recordIcs(r, options), null);
      if (result === 'conflict') {
        // already there (a lost link): write over it
        const existing = await a.dav.get(at(href));
        result = await a.dav.put(
          at(href),
          recordIcs(r, { ...options, existing: existing?.data ?? null }),
          existing?.etag ?? '',
        );
      }
      if (result === 'conflict' || result === 'refused') {
        log('acal_push_refused', { user: userId, record: r.id });
        link(r, calendar, href, null, r.version, op.kind);
        continue;
      }
      const etag = result.etag || (await a.dav.get(at(href)))?.etag || null;
      link(r, calendar, href, etag, r.version, op.kind);
    }
  } finally {
    if (links.length || removed.length) {
      const { error } = await db.schema('platform').rpc('gcal_save_links', {
        p_user: userId,
        p_links: links,
        p_removed: removed,
        ...PROVIDER,
      });
      if (error) log('acal_save_failed', { user: userId, error: error.message });
    }
  }
}

interface CalendarRow {
  google_id: string;
  enabled: boolean;
  collection_id: string | null;
  sync_token: string | null;
  page_token: string | null;
  pulled_at: string | null;
}

/** One Apple sync run: changes made in "MiniNode", MiniNode's changes, then iCloud calendars. */
export async function syncApple(
  env: ApiEnv,
  userId: string,
  size = 44,
  minGap: string | null = null,
): Promise<{ ran: boolean; error?: string; paused?: boolean }> {
  if (!caldavKey(env)) return { ran: false, error: 'apple_not_configured' };
  return runSync(env, 'apple', userId, size, minGap, async (budget, db, state) => {
    const a = await account(env, db, userId, budget);
    const target = await ensureTarget(a, state.target_calendar_id);
    const list = await calendarList(a, target);
    const calendars = await rpc<CalendarRow[]>(budget, db, 'gcal_calendars_sync', {
      p_user: userId,
      p_target: target,
      p_list: list,
      ...PROVIDER,
    });
    const same = state.target_calendar_id === target;
    await pull(
      budget,
      db,
      a,
      userId,
      target,
      'push',
      same ? state.target_sync_token : null,
      same ? state.target_page_token : null,
    );
    await push(budget, db, a, userId, target);
    const due = calendars
      .filter((cal) => cal.enabled && cal.collection_id)
      .sort((x, y) => (x.pulled_at ?? '').localeCompare(y.pulled_at ?? ''));
    for (const cal of due)
      await pull(budget, db, a, userId, cal.google_id, 'pull', cal.sync_token, cal.page_token);
  });
}

/** Cron: the Apple user whose sync is most overdue; false when nobody was due. */
export async function syncAppleDue(env: ApiEnv): Promise<boolean> {
  if (!caldavKey(env)) return false;
  const { data, error } = await adminClient(env)
    .schema('platform')
    .rpc('gcal_due', { p_limit: 1, ...PROVIDER });
  if (error) throw new Error(error.message);
  const users = (data ?? []) as string[];
  for (const userId of users) await syncApple(env, userId, 48);
  return users.length > 0;
}

// ---------- routes ----------
export const acal = new Hono<AppContext>();

const notConfigured = () =>
  problem(503, 'apple_not_configured', 'Apple Kalender ist auf MiniNode nicht eingerichtet.');

/** Only the portal ("Dein Konto") may hand over the password. */
const fromPortal = (env: ApiEnv, origin: string | undefined) => {
  try {
    return Boolean(origin) && new URL(env.PORTAL_URL).origin === origin;
  } catch {
    return false;
  }
};

acal.get('/', requireUser(), async (c) => {
  if (!caldavKey(c.env)) return c.json({ available: false, connected: false, email: null });
  const { data } = await adminClient(c.env)
    .schema('platform')
    .from('caldav_accounts')
    .select('email, updated_at')
    .eq('user_id', c.get('claims').sub)
    .maybeSingle<{ email: string; updated_at: string }>();
  return c.json({
    available: true,
    connected: Boolean(data),
    email: data?.email ?? null,
    updatedAt: data?.updated_at ?? null,
  });
});

const connectSchema = z.object({
  email: z
    .string()
    .trim()
    .min(3)
    .max(320)
    .regex(/^[^\s@]+@[^\s@]+$/),
  // app-specific passwords look like abcd-efgh-ijkl-mnop
  password: z.string().trim().min(8).max(64),
});

acal.post('/', requireUser(), async (c) => {
  const key = caldavKey(c.env);
  if (!key) return notConfigured();
  if (!fromPortal(c.env, c.req.header('Origin')))
    return problem(403, 'forbidden', 'Nur aus dem Portal.');
  const parsed = connectSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return problem(400, 'invalid_request', 'Apple-ID oder Passwort fehlt.');
  const userId = c.get('claims').sub;
  let found: { principal: string; home: string };
  try {
    found = await new CalDav(parsed.data.email, parsed.data.password, () => undefined).discover();
  } catch (err) {
    const code = err instanceof CalDavError ? err.code : 'apple_error';
    log('acal_connect_failed', { user: userId, code });
    return code === 'apple_auth_invalid'
      ? problem(
          400,
          'apple_auth_invalid',
          'Apple hat die Anmeldung abgelehnt. Prüfe Apple-ID und App-Passwort.',
        )
      : problem(
          502,
          'apple_error',
          'iCloud ist gerade nicht erreichbar. Versuche es später noch einmal.',
        );
  }
  const { error } = await adminClient(c.env)
    .schema('platform')
    .from('caldav_accounts')
    .upsert({
      user_id: userId,
      email: parsed.data.email,
      password_enc: await seal(key, parsed.data.password, `apple:${userId}`),
      principal_url: found.principal,
      home_url: found.home,
    });
  if (error) return problem(500, 'db_error', 'Speichern fehlgeschlagen.');
  log('acal_connected', { user: userId });
  return c.json({ connected: true, email: parsed.data.email });
});

acal.delete('/', requireUser(), async (c) => {
  const userId = c.get('claims').sub;
  const db = adminClient(c.env).schema('platform');
  const { error } = await db.from('caldav_accounts').delete().eq('user_id', userId);
  if (error) return problem(500, 'db_error', 'Trennen fehlgeschlagen.');
  // without the account there is nothing to sync
  await db.rpc('gcal_disable', { p_user: userId, ...PROVIDER });
  log('acal_disconnected', { user: userId });
  return c.body(null, 204);
});

acal.get('/calendar', requireUser(), async (c) => {
  const refused = await kalenderOnly(c);
  if (refused) return refused;
  const userId = c.get('claims').sub;
  const db = adminClient(c.env).schema('platform');
  const [acc, state, calendars] = await Promise.all([
    db
      .from('caldav_accounts')
      .select('email')
      .eq('user_id', userId)
      .maybeSingle<{ email: string }>(),
    db
      .from('gcal_sync')
      .select('enabled, push_sources, status, error, last_sync_at')
      .eq('user_id', userId)
      .eq('provider', 'apple')
      .maybeSingle<{
        enabled: boolean;
        push_sources: string[];
        status: string;
        error: string | null;
        last_sync_at: string | null;
      }>(),
    db
      .from('gcal_calendars')
      .select('google_id, name, color, enabled, writable, collection_id')
      .eq('user_id', userId)
      .eq('provider', 'apple')
      .order('name'),
  ]);
  return c.json({
    available: Boolean(caldavKey(c.env)),
    connected: Boolean(acc.data),
    email: acc.data?.email ?? null,
    scopeOk: true,
    connectUrl: new URL('/account#apple', c.env.PORTAL_URL).toString(),
    enabled: state.data?.enabled ?? false,
    pushSources: state.data?.push_sources ?? [],
    status: state.data?.status ?? 'idle',
    ...splitError(state.data?.error),
    lastSyncAt: state.data?.last_sync_at ?? null,
    calendars: (calendars.data ?? []).map((cal) => ({
      id: cal.google_id,
      name: cal.name,
      color: cal.color,
      enabled: cal.enabled,
      writable: cal.writable,
      collectionId: cal.collection_id,
    })),
  });
});

const settingsSchema = z.object({
  enabled: z.boolean(),
  pushSources: z.array(z.string().regex(SOURCE_ID)).max(100),
  calendars: z
    .record(z.string().min(1).max(500), z.boolean())
    .refine((o) => Object.keys(o).length <= 250, 'too many calendars')
    .optional(),
});

acal.put('/calendar', requireUser(), async (c) => {
  const refused = await kalenderOnly(c);
  if (refused) return refused;
  if (!caldavKey(c.env)) return notConfigured();
  const parsed = settingsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return problem(400, 'invalid_request', 'Ungültige Einstellungen.');
  const userId = c.get('claims').sub;
  const db = adminClient(c.env).schema('platform');
  const { error } = await db.from('gcal_sync').upsert({
    user_id: userId,
    provider: 'apple',
    enabled: parsed.data.enabled,
    push_sources: [...new Set(parsed.data.pushSources)],
    requested_at: new Date().toISOString(),
  });
  if (error) return problem(500, 'db_error', 'Speichern fehlgeschlagen.');
  if (!parsed.data.enabled) {
    const { error: offError } = await db.rpc('gcal_disable', { p_user: userId, ...PROVIDER });
    if (offError) return problem(500, 'db_error', 'Abschalten fehlgeschlagen.');
    log('acal_disabled', { user: userId });
    return c.json({ ok: true });
  }
  if (parsed.data.calendars) {
    const { error: calError } = await db.rpc('gcal_set_calendars', {
      p_user: userId,
      p_switches: parsed.data.calendars,
      ...PROVIDER,
    });
    if (calError) return problem(500, 'db_error', 'Kalender konnten nicht umgestellt werden.');
  }
  c.executionCtx.waitUntil(syncApple(c.env, userId, 38).then(() => undefined));
  return c.json({ ok: true });
});

acal.post('/calendar/sync', requireUser(), async (c) => {
  const refused = await kalenderOnly(c);
  if (refused) return refused;
  return c.json(await syncApple(c.env, c.get('claims').sub, 42, '30 seconds'));
});
