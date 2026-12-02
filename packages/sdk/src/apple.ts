import type { MininodeConfig } from './config.ts';

// Apple (iCloud) Calendar sync of the Kalender app (ADR 0033). The user connects Apple once in
// the portal ("Dein Konto": Apple ID and an app-specific password); the API syncs. Other apps
// get 403.

export class AppleError extends Error {
  constructor(
    message: string,
    /** `apple_not_connected`: send the user to `connectUrl`; `apple_auth_invalid`: connect again. */
    readonly code: string,
    readonly status: number,
    readonly connectUrl: string,
  ) {
    super(message);
    this.name = 'AppleError';
  }
}

type TokenSource = () => Promise<string | null>;

export interface AppleCalendarSyncState {
  available: boolean;
  connected: boolean;
  email: string | null;
  /** Always true (Apple has no scopes); kept so the Kalender treats both syncs alike. */
  scopeOk: boolean;
  connectUrl: string;
  enabled: boolean;
  /** Kalender source ids mirrored into the iCloud calendar "MiniNode". */
  pushSources: string[];
  status: 'idle' | 'running' | 'paused' | 'error';
  error: string | null;
  /** The provider's own message for the last failure (shown under the error), if any. */
  errorDetail?: string | null;
  lastSyncAt: string | null;
  calendars: {
    id: string;
    name: string;
    color: string | null;
    enabled: boolean;
    writable: boolean;
    collectionId: string | null;
  }[];
}

export interface AppleCalendarSyncSettings {
  enabled: boolean;
  pushSources: string[];
  /** iCloud calendar path → shown in MiniNode. */
  calendars?: Record<string, boolean>;
}

export function createApple(config: MininodeConfig, session: TokenSource) {
  const connectUrl = new URL('/account#apple', config.portalUrl).toString();
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const token = await session();
    if (!token) throw new AppleError('Not signed in', 'unauthenticated', 401, connectUrl);
    const response = await fetch(`${config.apiUrl.replace(/\/$/, '')}/apple/calendar${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = (await response.json().catch(() => ({}))) as T & {
      error?: string;
      message?: string;
    };
    if (!response.ok)
      throw new AppleError(
        result.message ?? response.statusText,
        result.error ?? 'error',
        response.status,
        connectUrl,
      );
    return result;
  };
  return {
    /** Portal page where the user connects Apple. */
    connectUrl: () => connectUrl,
    /** Apple Calendar sync of the Kalender app (ADR 0033); other apps get 403. */
    calendarSync: {
      get: () => call<AppleCalendarSyncState>('GET', ''),
      set: (settings: AppleCalendarSyncSettings) => call<{ ok: true }>('PUT', '', settings),
      /** Syncs now; `ran` is false when a sync is already running or the sync is off. */
      sync: () => call<{ ran: boolean; error?: string }>('POST', '/sync'),
    },
  };
}
