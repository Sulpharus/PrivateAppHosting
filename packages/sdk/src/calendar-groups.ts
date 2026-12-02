import type { MininodeConfig } from './config.ts';

// Group calendars of the Kalender app (ADR 0034): groups of MiniNode users who see each other's
// free time and plan shared events. The API enforces roles and privacy; other apps get 403.

export class CalendarGroupError extends Error {
  constructor(
    message: string,
    /** `forbidden`, `not_found`, `owner_cannot_leave`, `invalid_request` … */
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'CalendarGroupError';
  }
}

type TokenSource = () => Promise<string | null>;
export type GroupRole = 'owner' | 'coowner' | 'member';
export type GroupColor = 'blue' | 'green' | 'violet' | 'amber' | 'rose' | 'teal' | 'gray';
export interface HoursRange {
  /** 0 = Monday. */
  weekday: number;
  /** Minutes after midnight, local. */
  start: number;
  end: number;
}
export interface GroupEventInput {
  title: string;
  startsAt: string;
  endsAt: string;
  allDay?: boolean;
  rrule?: string | null;
  exdates?: string[];
  place?: string | null;
  description?: string | null;
  /** Members taking part (besides the creator, who always does). */
  participants: string[];
}
export interface GroupEvent extends Required<Omit<GroupEventInput, 'participants'>> {
  id: string;
  createdBy: string | null;
  participants: { userId: string; status: 'pending' | 'accepted' | 'declined' }[];
}
export interface CalendarGroup {
  id: string;
  name: string;
  role: GroupRole;
  canCreate: boolean;
  color: GroupColor;
  members: {
    userId: string;
    name: string;
    role: GroupRole;
    canCreate: boolean;
    color: GroupColor;
  }[];
  shares: { source: string; detail: boolean }[];
  events: GroupEvent[];
}
export interface GroupOverview {
  groups: CalendarGroup[];
  invitations: {
    eventId: string;
    groupId: string;
    groupName: string;
    title: string;
    startsAt: string;
    endsAt: string;
    allDay: boolean;
    rrule: string | null;
    place: string | null;
    from: string;
  }[];
  hours: (HoursRange & { tz: string })[];
}
export interface GroupAvailability {
  members: {
    userId: string;
    name: string;
    color: GroupColor;
    hours: (HoursRange & { tz: string })[];
    /** Busy-only records carry no id, title or place. */
    records: {
      id?: string;
      type: string;
      starts_at: string;
      ends_at: string | null;
      detail: boolean;
      title?: string;
      place_name?: string;
      data: Record<string, unknown>;
    }[];
  }[];
}

export function createCalendarGroups(config: MininodeConfig, session: TokenSource) {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const token = await session();
    if (!token) throw new CalendarGroupError('Not signed in', 'unauthenticated', 401);
    const response = await fetch(`${config.apiUrl.replace(/\/$/, '')}/kalender${path}`, {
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
      throw new CalendarGroupError(
        result.message ?? response.statusText,
        result.error ?? 'error',
        response.status,
      );
    return result;
  };
  const g = (id: string) => `/groups/${encodeURIComponent(id)}`;
  return {
    overview: () => call<GroupOverview>('GET', '/groups'),
    create: (name: string) => call<{ id: string }>('POST', '/groups', { name }),
    rename: (id: string, name: string) => call('PATCH', g(id), { name }),
    remove: (id: string) => call('DELETE', g(id)),
    addMember: (id: string, userId: string) => call('POST', `${g(id)}/members`, { userId }),
    /** One change at a time: role (owner only), canCreate (owner, co-owners), color (yourself). */
    updateMember: (
      id: string,
      userId: string,
      change: { role: GroupRole } | { canCreate: boolean } | { color: GroupColor },
    ) => call('PATCH', `${g(id)}/members/${encodeURIComponent(userId)}`, change),
    /** Removes someone, or leaves the group when it is your own id. */
    removeMember: (id: string, userId: string) =>
      call('DELETE', `${g(id)}/members/${encodeURIComponent(userId)}`),
    setShares: (id: string, shares: { source: string; detail: boolean }[]) =>
      call('PUT', `${g(id)}/shares`, { shares }),
    availability: (id: string, from: Date, to: Date) =>
      call<GroupAvailability>(
        'GET',
        `${g(id)}/availability?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`,
      ),
    saveEvent: (id: string, event: GroupEventInput, eventId?: string) =>
      call<{ id: string }>(
        eventId ? 'PUT' : 'POST',
        `${g(id)}/events${eventId ? `/${encodeURIComponent(eventId)}` : ''}`,
        event,
      ),
    deleteEvent: (id: string, eventId: string) =>
      call('DELETE', `${g(id)}/events/${encodeURIComponent(eventId)}`),
    rsvp: (eventId: string, status: 'accepted' | 'declined') =>
      call<{ recordId: string | null }>('POST', `/events/${encodeURIComponent(eventId)}/rsvp`, {
        status,
      }),
    setHours: (hours: HoursRange[], tz = 'Europe/Berlin') => call('PUT', '/hours', { hours, tz }),
  };
}
