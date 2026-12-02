// @mininode/sdk — the one import a hosted app needs for login, data, files, realtime, AI and
// notifications. Configuration comes from the host (`/_mininode/config.json`), never from the app.

import { createBrowserClient } from '@supabase/ssr';
import type { RealtimeChannel, SupabaseClient, User } from '@supabase/supabase-js';
import { type AiChatOptions, type AiMessage, createAi } from './ai.ts';
import { createApi } from './api.ts';
import { createApple } from './apple.ts';
import { createCalendarGroups } from './calendar-groups.ts';
import { appSchema, loadConfig, type MininodeConfig } from './config.ts';
import { createGame } from './game.ts';
import { createGoogle } from './google.ts';
import { createImage } from './image.ts';
import { createKv, type KvScope } from './kv.ts';
import { leavePage } from './leave.ts';
import {
  createOfflineKv,
  indexedDbStore,
  isNetworkError,
  type LocalStore,
  memoryStore,
} from './offline.ts';
import { createPush } from './push.ts';
import { cookieSessionUserId } from './session-cookie.ts';
import { createSuite } from './suite.ts';
import {
  type ConflictTargets,
  createTableRemote,
  createTables,
  type TableFactory,
} from './tables.ts';
import { createTeams } from './team.ts';

export { ExternalApiError } from './api.ts';
export { AppleError } from './apple.ts';
export { CalendarGroupError } from './calendar-groups.ts';
export { installLocalStorageSync, installMiniNodeCompat } from './compat.ts';
export { appSchema, assertConfig } from './config.ts';
export type { GameOutcome, GameStats, LeaderboardRow } from './game.ts';
export { GoogleError } from './google.ts';
export type { PushOptions, PushStatus, ScheduledPush } from './push.ts';
export type {
  RangeQuery,
  SuiteCollection,
  SuiteFields,
  SuiteRecord,
  SuiteType,
  SuiteWrite,
} from './suite.ts';
export type { TableFactory, TableHandle, TableOptions, TableRow } from './tables.ts';
export type { Team, TeamMember, TeamRole } from './team.ts';
export type { AiChatOptions, AiMessage, KvScope, MininodeConfig };

export type Role = 'admin' | 'trusted' | 'user';

export interface Mininode {
  readonly config: MininodeConfig;
  /** The raw supabase-js client (platform schema helpers, auth events). */
  readonly supabase: SupabaseClient;
  readonly auth: {
    user(): Promise<User | null>;
    role(): Promise<Role | null>;
    /** Resolves with the user, or redirects to the central login and never resolves. */
    requireLogin(): Promise<User>;
    signOut(): Promise<void>;
    /** Link to the portal's account page (passkeys, password, profile). */
    accountUrl(): string;
  };
  /** supabase-js query builder scoped to this app's schema: `mn.db.from('recipes').select()`. */
  readonly db: ReturnType<SupabaseClient['schema']>;
  /** Works offline: local copy per user, changes queued and sent when online (ADR 0005). */
  readonly kv: ReturnType<typeof createOfflineKv>['kv'];
  /** Connection state and the queue of offline changes. */
  readonly offline: ReturnType<typeof createOfflineKv>['offline'];
  /**
   * Rows of the app's own tables, offline like kv (ADR 0022): `mn.table('recipes').list()`,
   * `.upsert(row)`, `.remove(id)`. For queries, joins and sums on the server use `mn.db`.
   */
  readonly table: TableFactory;
  /**
   * Teams for apps with data mode `team` (ADR 0023): create a team, add people from `people()`,
   * set roles. Rows of the app's tables carry the `team_id`; files go under `{ team: id }`.
   */
  readonly team: ReturnType<typeof createTeams>;
  readonly files: {
    upload(
      path: string,
      body: Blob | File | ArrayBuffer,
      options?: { shared?: boolean; team?: string; contentType?: string },
    ): Promise<string>;
    url(
      path: string,
      options?: { shared?: boolean; team?: string; expiresIn?: number },
    ): Promise<string>;
    list(prefix?: string, options?: { shared?: boolean; team?: string }): Promise<string[]>;
    remove(path: string, options?: { shared?: boolean; team?: string }): Promise<void>;
  };
  realtime(channel: string): RealtimeChannel;
  readonly ai: ReturnType<typeof createAi>;
  /** Gmail and Calendar of the signed-in user, for apps with a `google` block (ADR 0004). */
  readonly google: ReturnType<typeof createGoogle>;
  /** Apple (iCloud) Calendar sync of the Kalender app (ADR 0033). */
  readonly apple: ReturnType<typeof createApple>;
  /** Group calendars of the Kalender app (ADR 0034). */
  readonly calendarGroups: ReturnType<typeof createCalendarGroups>;
  /** External APIs declared in mininode.json (`apis`); the key is added on the server (ADR 0006). */
  readonly api: ReturnType<typeof createApi>;
  /**
   * A picture from a public https address as a Blob, fetched by api.<domain> (the page's CSP and
   * most shops' missing CORS headers keep the browser from reading it), e.g. to embed it in a PDF.
   * JPEG, PNG, GIF, WebP or AVIF, at most 8 MB. Throws when the address is not public or not a picture.
   */
  image(url: string): Promise<Blob>;
  /**
   * The other people who may use this app (display names), e.g. to share something with them.
   * Only answers from the app's own page.
   */
  people(): Promise<{ id: string; name: string }[]>;
  /**
   * Birthdays the other people of this app entered in "Dein Konto" and allowed to share (ADR 0025):
   * `{ id, name, month, day, year }`, `year` is null when the person left it out. Only from the app's
   * own page. Your own birthday is not included.
   */
  birthdays(): Promise<
    { id: string; name: string; month: number; day: number; year: number | null }[]
  >;
  /** Bell notification now; also pushed to the user's devices with notifications on. */
  notify(title: string, body?: string, url?: string): Promise<void>;
  /** Reminders delivered later, also with the app closed (ADR 0005). */
  readonly push: ReturnType<typeof createPush>;
  /** Playtime, results, username and leaderboards for apps with a `game` block (ADR 0009). */
  readonly game: ReturnType<typeof createGame>;
  /** Shared records (events, tasks, …) other apps can read too, in shareable collections (ADR 0002). */
  readonly suite: ReturnType<typeof createSuite>;
}

const FILE_BUCKET = 'app-files';

function decodeRole(accessToken: string | undefined): Role | null {
  if (!accessToken) return null;
  const payload = accessToken.split('.')[1];
  if (!payload) return null;
  try {
    const json = JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/'))) as {
      mn_role?: unknown;
    };
    return json.mn_role === 'admin' || json.mn_role === 'trusted' || json.mn_role === 'user'
      ? json.mn_role
      : null;
  } catch {
    return null;
  }
}

/** Data calls only work from the app's registered origin: RLS uses it to tell apps apart. */
export function createMininode(config: MininodeConfig): Mininode {
  const supabase = createBrowserClient(config.supabaseUrl, config.supabasePublishableKey, {
    cookieOptions: {
      name: 'mn-auth',
      path: '/',
      sameSite: 'lax',
      secure: location.protocol === 'https:',
      ...(config.cookieDomain ? { domain: config.cookieDomain } : {}),
    },
  });

  // In the installed portal's app viewer the portal opens its own pages (ADR 0032).
  const leaveTo = (url: string) => leavePage(url, config.portalUrl);

  const loginUrl = () => {
    const url = new URL('/login', config.portalUrl);
    url.searchParams.set('next', location.href);
    return url.toString();
  };

  // Offline the server cannot confirm the user: fall back to the stored session (ADR 0005).
  // The last confirmed user of this app on this device (ADR 0005): offline, or once the access
  // token expired without a connection, supabase-js has no session to offer, but the app should
  // keep working with that user's local data.
  const userKey = `mininode:user:${config.appSlug}`;
  const remember = (user: User) => {
    try {
      localStorage.setItem(userKey, JSON.stringify(user));
    } catch {
      // Storage blocked: offline start just is not possible then.
    }
  };
  /** The remembered user, but only while the session cookie still belongs to them. */
  const remembered = (): User | null => {
    try {
      const raw = localStorage.getItem(userKey);
      const user = raw ? (JSON.parse(raw) as User) : null;
      return user && cookieSessionUserId(document.cookie) === user.id ? user : null;
    } catch {
      return null;
    }
  };
  const currentUser = async (): Promise<User | null> => {
    // Offline, supabase-js would retry a token refresh for up to 30 s before giving up.
    if (!navigator.onLine) return remembered();
    const { data, error } = await supabase.auth.getUser();
    if (data.user) {
      remember(data.user);
      return data.user;
    }
    return error && isNetworkError(error) ? remembered() : null;
  };
  const sessionToken = async () =>
    (await supabase.auth.getSession()).data.session?.access_token ?? null;

  // Resolves the owner folder for file paths: shared-account apps store under the app owner.
  const ownerFolder = async (shared?: boolean, team?: string): Promise<string> => {
    if (team) {
      if (!/^[0-9a-f-]{36}$/.test(team)) throw new Error('mininode: invalid team id');
      return `team-${team}`; // the database checks the membership
    }
    if (shared) return 'shared';
    const { data, error } = await supabase
      .schema('platform')
      .rpc('effective_owner', { p_slug: config.appSlug });
    if (error || typeof data !== 'string') throw new Error('mininode: not signed in');
    return data;
  };
  const objectPath = async (path: string, shared?: boolean, team?: string) => {
    const clean = path.replace(/^\/+/, '');
    if (!clean || clean.includes('..')) throw new Error('mininode: invalid file path');
    return `${config.appSlug}/${await ownerFolder(shared, team)}/${clean}`;
  };

  const stores = new Map<string, LocalStore>();
  const localStore = async (): Promise<LocalStore> => {
    const sessionUser = navigator.onLine
      ? (await supabase.auth.getSession()).data.session?.user
      : undefined;
    if (sessionUser) remember(sessionUser);
    // Never a store for "nobody": changes written there would never be sent.
    const userId = sessionUser?.id ?? remembered()?.id;
    if (!userId) throw new Error('mininode: not signed in');
    let store = stores.get(userId);
    if (!store) {
      store =
        typeof indexedDB === 'undefined'
          ? memoryStore()
          : indexedDbStore(`mininode:${config.appSlug}:${userId}`);
      stores.set(userId, store);
    }
    return store;
  };
  const kvRemote = createKv(supabase, config.appSlug);
  const conflictTargets: ConflictTargets = new Map();
  const tableRemote = createTableRemote(supabase, config.appSlug, conflictTargets);
  // One local copy and one queue for kv and tables; the scope `table` goes to the app's tables.
  const offlineKv = createOfflineKv(
    {
      get: (key, scope = 'user') =>
        scope === 'table' ? tableRemote.get(key) : kvRemote.get(key, scope),
      set: (key, value, scope = 'user') =>
        scope === 'table' ? tableRemote.set(key, value) : kvRemote.set(key, value, scope),
      delete: (key, scope = 'user') =>
        scope === 'table' ? tableRemote.delete(key) : kvRemote.delete(key, scope),
      list: (prefix = '', scope = 'user') =>
        scope === 'table' ? tableRemote.list(prefix) : kvRemote.list(prefix, scope),
    },
    localStore,
  );

  return {
    config,
    supabase,
    auth: {
      user: currentUser,
      async role() {
        const { data } = await supabase.auth.getSession();
        return decodeRole(data.session?.access_token);
      },
      async requireLogin() {
        const user = await currentUser();
        if (user) {
          // The start screen of the platform (the gate's splash) waits for this.
          (globalThis as { __mnReady?: boolean }).__mnReady = true;
          globalThis.dispatchEvent?.(new Event('mn:ready'));
          return user;
        }
        leaveTo(loginUrl());
        return new Promise<never>(() => {});
      },
      async signOut() {
        // Cached pages and the offline user of this app belong to the user who signs out.
        navigator.serviceWorker?.controller?.postMessage({ type: 'mininode:clear' });
        localStorage.removeItem(userKey);
        // File names the kit remembers for "Save" (files.js) belong to them too.
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith('mn-files-linked:')) localStorage.removeItem(key);
        }
        // The portal signs out the shared session and switches this device's push off.
        leaveTo(new URL('/logout', config.portalUrl).toString());
      },
      accountUrl: () => new URL('/account', config.portalUrl).toString(),
    },
    db: supabase.schema(appSchema(config.appSlug)),
    kv: offlineKv.kv,
    offline: offlineKv.offline,
    table: createTables(offlineKv.rows, conflictTargets),
    team: createTeams(supabase, config.appSlug),
    files: {
      async upload(path, body, options = {}) {
        const target = await objectPath(path, options.shared, options.team);
        const { error } = await supabase.storage.from(FILE_BUCKET).upload(target, body, {
          upsert: true,
          ...(options.contentType ? { contentType: options.contentType } : {}),
        });
        if (error) throw error;
        return target;
      },
      async url(path, options = {}) {
        const target = await objectPath(path, options.shared, options.team);
        const { data, error } = await supabase.storage
          .from(FILE_BUCKET)
          .createSignedUrl(target, options.expiresIn ?? 3600);
        if (error) throw error;
        return data.signedUrl;
      },
      async list(prefix = '', options = {}) {
        const folder =
          `${config.appSlug}/${await ownerFolder(options.shared, options.team)}/${prefix}`.replace(
            /\/$/,
            '',
          );
        const { data, error } = await supabase.storage.from(FILE_BUCKET).list(folder);
        if (error) throw error;
        return data.map((entry) => entry.name);
      },
      async remove(path, options = {}) {
        const { error } = await supabase.storage
          .from(FILE_BUCKET)
          .remove([await objectPath(path, options.shared, options.team)]);
        if (error) throw error;
      },
    },
    realtime: (channel) => supabase.channel(`${config.appSlug}:${channel}`),
    ai: createAi(config, sessionToken),
    google: createGoogle(config, sessionToken),
    apple: createApple(config, sessionToken),
    calendarGroups: createCalendarGroups(config, sessionToken),
    api: createApi(config, sessionToken),
    image: createImage(config, sessionToken),
    push: createPush(config, supabase),
    game: createGame(config, supabase),
    suite: createSuite(supabase),
    async people() {
      const { data, error } = await supabase
        .schema('platform')
        .rpc('app_people', { p_slug: config.appSlug });
      if (error) throw error;
      return ((data ?? []) as { user_id: string; display_name: string }[]).map((p) => ({
        id: p.user_id,
        name: p.display_name,
      }));
    },
    async birthdays() {
      const { data, error } = await supabase
        .schema('platform')
        .rpc('app_birthdays', { p_slug: config.appSlug });
      if (error) throw error;
      return (
        (data ?? []) as {
          user_id: string;
          display_name: string;
          month: number;
          day: number;
          year: number | null;
        }[]
      ).map((p) => ({
        id: p.user_id,
        name: p.display_name,
        month: p.month,
        day: p.day,
        year: p.year,
      }));
    },
    async notify(title, body, url) {
      const { error } = await supabase.schema('platform').rpc('notify_self', {
        p_app_slug: config.appSlug,
        p_title: title,
        p_body: body ?? null,
        p_url: url ?? null,
      });
      if (error) throw error;
    },
  };
}

let instance: Promise<Mininode> | undefined;

/** Loads the host configuration once and returns the shared client. */
export function mininode(): Promise<Mininode> {
  instance ??= loadConfig().then(createMininode);
  return instance;
}
