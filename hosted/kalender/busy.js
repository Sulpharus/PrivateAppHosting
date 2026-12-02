// Group calendars (ADR 0034): from what each member shares to busy blocks, all-day markers and
// the free time the members have in common. Pure functions; times are local (the viewer's time
// zone), like everything else in the Kalender.
//
// Busy rule: entries with a start and end time are busy unless marked free (data.busy === false)
// or cancelled; all-day entries (birthdays, holidays) are not busy unless marked "ganztägig
// belegt" (data.busy === true), but show as a marker on their day. Only events and sport
// sessions count; due dates, projects, contracts and bookings never do.
import { spanOf } from './items.js';
import { occurrences, parseRule } from './rrule.js';

const DAY = 86_400_000;
const MIN = 60_000;
const COUNTED = new Set(['event', 'activity']);

/** Mon–Fri 17–22, Sat–Sun 9–22 (minutes, weekday 0 = Monday). */
export const DEFAULT_HOURS = [
  ...[0, 1, 2, 3, 4].map((weekday) => ({ weekday, start: 17 * 60, end: 22 * 60 })),
  ...[5, 6].map((weekday) => ({ weekday, start: 9 * 60, end: 22 * 60 })),
];

const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** Monday-based weekday of a date (0 = Monday). */
export const weekdayOf = (d) => (d.getDay() + 6) % 7;

/**
 * Busy blocks and all-day markers of one member's records in [from, to).
 * Records: { starts_at, ends_at, type, title?, place_name?, detail?, data: { all_day, busy,
 * status, plan_status, recurrence } }.
 */
export function busyOf(records, { from, to }) {
  const blocks = [];
  const markers = [];
  for (const r of records) {
    if (!COUNTED.has(r.type ?? 'event')) continue;
    const data = r.data ?? {};
    if (data.status === 'cancelled' || data.plan_status === 'cancelled') continue;
    const span = spanOf(r, 'span');
    if (!span) continue;
    const busy = typeof data.busy === 'boolean' ? data.busy : !span.allDay;
    const length = span.end - span.start;
    const rule = parseRule(data.recurrence?.rrule);
    const exdates = new Set(data.recurrence?.exdates ?? []);
    const starts = rule
      ? occurrences(span.start, rule, { from: new Date(from.getTime() - length), to, exdates })
      : [span.start];
    for (const start of starts) {
      const end = new Date(start.getTime() + length);
      if (end <= from || start >= to) continue;
      const entry = {
        start,
        end,
        title: r.title ?? null,
        place: r.place_name ?? null,
        tentative: data.status === 'tentative',
      };
      if (busy) blocks.push(entry);
      if (span.allDay) markers.push(entry);
    }
  }
  const byStart = (a, b) => a.start - b.start || a.end - b.end;
  return { blocks: blocks.sort(byStart), markers: markers.sort(byStart) };
}

/** Merged, sorted intervals ({start, end} as ms). */
function merge(intervals) {
  const sorted = intervals
    .filter((i) => i.end > i.start)
    .map((i) => ({ start: +i.start, end: +i.end }))
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const i of sorted) {
    const last = out.at(-1);
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push({ ...i });
  }
  return out;
}

const viewerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const zoneParts = new Map();
/** The instant of a wall-clock time (minutes after midnight) on a date in a time zone. */
function zonedInstant(y, m, d, minutes, tz) {
  let f = zoneParts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    });
    zoneParts.set(tz, f);
  }
  const offset = (t) => {
    const p = Object.fromEntries(
      f.formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]),
    );
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - t;
  };
  const wall = Date.UTC(y, m, d, 0, minutes);
  let t = wall - offset(wall);
  t = wall - offset(t);
  return t;
}
const validZone = (tz) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/**
 * The member's available windows in [from, to) from weekly hours (minutes in the member's own
 * time zone `tz`; the viewer's zone when it is the same or missing).
 */
export function availableWindows(hours, { from, to }) {
  const list = hours?.length ? hours : DEFAULT_HOURS;
  const out = [];
  const here = viewerZone();
  for (let d = addDays(dayStart(from), -1); d < addDays(to, 1); d = addDays(d, 1)) {
    for (const h of list) {
      const tz = h.tz && h.tz !== here && validZone(h.tz) ? h.tz : null;
      // the member's calendar day: its weekday counts, not the viewer's
      const wd = tz
        ? (new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).getUTCDay() + 6) % 7
        : weekdayOf(d);
      if (h.weekday !== wd) continue;
      const start = tz
        ? zonedInstant(d.getFullYear(), d.getMonth(), d.getDate(), h.start, tz)
        : +new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, h.start);
      const end = tz
        ? zonedInstant(d.getFullYear(), d.getMonth(), d.getDate(), h.end, tz)
        : +new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, h.end);
      const s = Math.max(start, +from);
      const e = Math.min(end, +to);
      if (e > s) out.push({ start: s, end: e });
    }
  }
  return merge(out);
}

/** Free intervals: available windows minus busy blocks (ms). */
export function freeOf(hours, blocks, range) {
  const busy = merge(blocks);
  const out = [];
  for (const w of availableWindows(hours, range)) {
    let cursor = w.start;
    for (const b of busy) {
      if (b.end <= cursor || b.start >= w.end) continue;
      if (b.start > cursor) out.push({ start: cursor, end: b.start });
      cursor = Math.max(cursor, b.end);
      if (cursor >= w.end) break;
    }
    if (cursor < w.end) out.push({ start: cursor, end: w.end });
  }
  return out;
}

/**
 * How many of the people are free in each step of [from, to): [{ start, end, free: [ids] }],
 * only steps where at least one is free. `people`: [{ id, free: intervals }].
 */
export function overlap(people, { from, to }, stepMin = 15) {
  const step = stepMin * MIN;
  const out = [];
  for (let t = +from; t < +to; t += step) {
    const end = Math.min(t + step, +to);
    const free = people
      .filter((p) => p.free.some((i) => i.start <= t && i.end >= end))
      .map((p) => p.id);
    if (!free.length) continue;
    const last = out.at(-1);
    if (last && last.end === t && last.free.join() === free.join()) last.end = end;
    else out.push({ start: t, end, free });
  }
  return out;
}

/**
 * The first `limit` start times in [from, to) where every chosen person is free for
 * `durationMin`, on a `stepMin` grid, at most one per free stretch: [{ start, end }] (Dates).
 */
export function findSlots(people, { from, to, durationMin, stepMin = 30, limit = 6 }) {
  if (!people.length) return [];
  const need = durationMin * MIN;
  const step = stepMin * MIN;
  // intersection of everyone's free intervals
  let common = people[0].free.map((i) => ({ ...i }));
  for (const p of people.slice(1)) {
    const next = [];
    for (const a of common)
      for (const b of p.free) {
        const start = Math.max(a.start, b.start);
        const end = Math.min(a.end, b.end);
        if (end > start) next.push({ start, end });
      }
    common = merge(next);
  }
  const out = [];
  for (const i of common) {
    const first = Math.ceil(Math.max(i.start, +from) / step) * step;
    if (first + need <= Math.min(i.end, +to))
      out.push({ start: new Date(first), end: new Date(first + need) });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Busy blocks of shared group events for the people who accepted them: [{ userId, blocks }].
 * Events: { startsAt, endsAt, allDay, rrule, exdates, title, place, participants }.
 */
export function eventBlocks(events, range) {
  const per = new Map();
  for (const e of events) {
    const record = {
      type: 'event',
      starts_at: e.startsAt,
      ends_at: e.endsAt,
      title: e.title,
      place_name: e.place,
      data: {
        all_day: e.allDay || undefined,
        busy: true,
        recurrence: e.rrule ? { rrule: e.rrule, exdates: e.exdates ?? [] } : undefined,
      },
    };
    const { blocks } = busyOf([record], range);
    for (const p of e.participants ?? []) {
      if (p.status !== 'accepted') continue;
      per.set(p.userId, [...(per.get(p.userId) ?? []), ...blocks]);
    }
  }
  return per;
}

/** Initials for a lane label ("Anna Berg" → "AB"). */
export const initials = (name) =>
  String(name ?? '?')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('') || '?';

export { DAY };
