// iCalendar (RFC 5545) ↔ suite records for the Apple (CalDAV) sync (ADR 0033): pure, no I/O.
// One calendar resource (an .ics at `href`) holds an event, or a series plus its changed
// occurrences (VEVENTs with RECURRENCE-ID). The series is the record `href`; a changed occurrence
// is `href#<local occurrence key>`, which the Kalender keeps as an exclusion of the series plus a
// single event, as for Google (ADR 0010).

import {
  type ApplyItem,
  DEFAULT_TZ,
  exdatesOf,
  localKey,
  type PlanRecord,
  type RecordFields,
  utcUntil,
  zoned,
} from './gcal.ts';

const DAY = 86_400_000;
const CANCELLED = 'Abgesagt: ';

export interface IcsProp {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** A component: VCALENDAR, VEVENT, VALARM, VTIMEZONE … with its properties and children. */
export interface IcsComponent {
  name: string;
  props: IcsProp[];
  children: IcsComponent[];
}

// ---------- text ----------
export const unescapeText = (s: string): string =>
  s.replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
export const escapeText = (s: string): string =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/([,;])/g, '\\$1');

function parseLine(line: string): IcsProp | null {
  // the name and parameters end at the first colon outside quotes
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ':' && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const parts: string[] = [];
  let cur = '';
  quoted = false;
  for (const ch of head) {
    if (ch === '"') quoted = !quoted;
    if (ch === ';' && !quoted) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  const [name = '', ...rest] = parts;
  const params: Record<string, string> = {};
  for (const p of rest) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) };
}

/** The component tree of an iCalendar text (lines unfolded; unknown parts kept as they are). */
export function parseIcs(text: string): IcsComponent[] {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n');
  const roots: IcsComponent[] = [];
  const stack: IcsComponent[] = [];
  for (const raw of lines) {
    if (!raw) continue;
    const prop = parseLine(raw);
    if (!prop) continue;
    if (prop.name === 'BEGIN') {
      const comp: IcsComponent = { name: prop.value.trim().toUpperCase(), props: [], children: [] };
      const parent = stack.at(-1);
      if (parent) parent.children.push(comp);
      else roots.push(comp);
      stack.push(comp);
    } else if (prop.name === 'END') stack.pop();
    else stack.at(-1)?.props.push(prop);
  }
  return roots;
}

const encoder = new TextEncoder();
/** Folds a content line at 75 octets without splitting a UTF-8 character. */
function fold(line: string): string {
  if (encoder.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = '';
  let size = 0;
  for (const ch of line) {
    const n = encoder.encode(ch).length;
    if (size + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      size = 0;
    }
    cur += ch;
    size += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

function propLine(p: IcsProp): string {
  const params = Object.entries(p.params)
    .map(([k, v]) => `;${k}=${/[:;,]/.test(v) ? `"${v}"` : v}`)
    .join('');
  return fold(`${p.name}${params}:${p.value}`);
}

/** iCalendar text of components (CRLF line ends, folded). */
export function writeIcs(components: IcsComponent[]): string {
  const out: string[] = [];
  const walk = (c: IcsComponent) => {
    out.push(`BEGIN:${c.name}`);
    for (const p of c.props) out.push(propLine(p));
    for (const child of c.children) walk(child);
    out.push(`END:${c.name}`);
  };
  for (const c of components) walk(c);
  return `${out.join('\r\n')}\r\n`;
}

// ---------- times ----------
const validZone = (tz: string | undefined): tz is string => {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** The instant of a DATE or DATE-TIME property (TZID, UTC or floating in `tz`). */
export function instantOf(
  prop: IcsProp | undefined,
  tz: string,
): { at: Date; allDay: boolean; zone: string } | null {
  if (!prop) return null;
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(prop.value.trim());
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const zone = validZone(prop.params.TZID) ? prop.params.TZID : tz;
  if (m[4] === undefined || prop.params.VALUE === 'DATE')
    return { at: zoned(date, '00:00:00', zone), allDay: true, zone };
  const time = `${m[4]}:${m[5]}:${m[6] ?? '00'}`;
  if (m[7]) return { at: new Date(`${date}T${time}Z`), allDay: false, zone };
  return { at: zoned(date, time, zone), allDay: false, zone };
}

/** Milliseconds of an iCalendar DURATION (`PT1H30M`, `P1D`, `-PT15M`). */
export function durationMs(text: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    text.trim(),
  );
  if (!m) return null;
  const ms =
    ((((Number(m[2] ?? 0) * 7 + Number(m[3] ?? 0)) * 24 + Number(m[4] ?? 0)) * 60 +
      Number(m[5] ?? 0)) *
      60 +
      Number(m[6] ?? 0)) *
    1000;
  return m[1] === '-' ? -ms : ms;
}

const pad = (n: number) => String(n).padStart(2, '0');
function utcStamp(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(
    d.getUTCHours(),
  )}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/** Local wall-clock `YYYYMMDDTHHMMSS` of an instant in a zone (for TZID properties). */
function localStamp(d: Date, tz: string): string {
  return `${localKey(d, tz).replace(/[-:]/g, '')}00`;
}
/** An occurrence key `YYYY-MM-DDTHH:MM` as a TZID value. */
const keyStamp = (key: string) => `${key.replace(/[-:]/g, '')}00`;

/**
 * The VTIMEZONE of the default zone (EU daylight saving rules), so iCloud and other clients
 * expand series at the same wall-clock time all year. Other zones rely on the IANA name.
 */
function vtimezone(tz: string): IcsComponent | null {
  if (tz !== 'Europe/Berlin') return null;
  const part = (
    name: string,
    from: string,
    to: string,
    abbr: string,
    start: string,
    rule: string,
  ) => ({
    name,
    props: [
      { name: 'TZOFFSETFROM', params: {}, value: from },
      { name: 'TZOFFSETTO', params: {}, value: to },
      { name: 'TZNAME', params: {}, value: abbr },
      { name: 'DTSTART', params: {}, value: start },
      { name: 'RRULE', params: {}, value: rule },
    ],
    children: [],
  });
  return {
    name: 'VTIMEZONE',
    props: [{ name: 'TZID', params: {}, value: tz }],
    children: [
      part(
        'DAYLIGHT',
        '+0100',
        '+0200',
        'CEST',
        '19700329T020000',
        'FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
      ),
      part(
        'STANDARD',
        '+0200',
        '+0100',
        'CET',
        '19701025T030000',
        'FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
      ),
    ],
  };
}

// ---------- event → record ----------
const get = (c: IcsComponent, name: string) => c.props.find((p) => p.name === name);
const all = (c: IcsComponent, name: string) => c.props.filter((p) => p.name === name);

/** The local occurrence key of a RECURRENCE-ID (as the Kalender's EXDATE keys). */
export function occurrenceKey(prop: IcsProp | undefined, tz: string): string | null {
  const t = instantOf(prop, tz);
  if (!t) return null;
  return t.allDay ? `${localKey(t.at, t.zone).slice(0, 10)}T00:00` : localKey(t.at, tz);
}

/** Record fields of a VEVENT, or null when it has no usable start. */
export function veventFields(ev: IcsComponent, tz: string): RecordFields | null {
  const start = instantOf(get(ev, 'DTSTART'), tz);
  if (!start) return null;
  const endProp = instantOf(get(ev, 'DTEND'), tz);
  const duration = get(ev, 'DURATION');
  let end: Date;
  if (endProp) end = endProp.at;
  else if (duration) end = new Date(start.at.getTime() + (durationMs(duration.value) ?? 0));
  else end = new Date(start.at.getTime() + (start.allDay ? DAY : 0));
  if (end < start.at) end = start.at;

  const data: Record<string, unknown> = {};
  if (start.allDay) data.all_day = true;
  const description = unescapeText(get(ev, 'DESCRIPTION')?.value ?? '').trim();
  if (description) data.description = description.slice(0, 10_000);
  const status = get(ev, 'STATUS')?.value.trim().toUpperCase();
  if (status === 'TENTATIVE') data.status = 'tentative';
  if (status === 'CANCELLED') data.status = 'cancelled';
  let title = unescapeText(get(ev, 'SUMMARY')?.value ?? '').trim();
  if (title.startsWith(CANCELLED)) {
    title = title.slice(CANCELLED.length).trim();
    data.status = 'cancelled';
  }
  // `busy` only where it differs from the Kalender's default (timed: busy, all-day: free);
  // iCalendar's default is OPAQUE, Apple writes TRANSPARENT for free and all-day events
  const busy = get(ev, 'TRANSP')?.value.trim().toUpperCase() !== 'TRANSPARENT';
  if (busy !== !start.allDay) data.busy = busy;
  const rrule = get(ev, 'RRULE');
  if (rrule) {
    const exdates = exdatesOf(
      all(ev, 'EXDATE').map(
        (p) =>
          `EXDATE${Object.entries(p.params)
            .map(([k, v]) => `;${k}=${v}`)
            .join('')}:${p.value}`,
      ),
      tz,
    );
    data.recurrence = {
      rrule: rrule.value.trim().slice(0, 500),
      ...(exdates.length ? { exdates } : {}),
    };
  }
  const reminders = ev.children
    .filter((c) => c.name === 'VALARM')
    .map((a) => get(a, 'TRIGGER'))
    .filter((t): t is IcsProp => Boolean(t) && t?.params.VALUE !== 'DATE-TIME')
    .map((t) => durationMs(t.value))
    .filter((ms): ms is number => ms !== null && ms <= 0)
    .slice(0, 3)
    .map((ms) => ({
      offset: ms === 0 ? 'PT0M' : `-PT${Math.round(-ms / 60_000)}M`,
      channel: 'push',
    }));
  if (reminders.length) data.reminders = reminders;
  const location = unescapeText(get(ev, 'LOCATION')?.value ?? '').trim();
  return {
    title: title.slice(0, 500) || '(ohne Titel)',
    starts_at: start.at.toISOString(),
    ends_at: end.toISOString(),
    place_name: location ? location.slice(0, 300) : null,
    data,
  };
}

const vevents = (text: string): IcsComponent[] =>
  parseIcs(text)
    .filter((c) => c.name === 'VCALENDAR')
    .flatMap((c) => c.children.filter((e) => e.name === 'VEVENT'));

/**
 * gcal_apply items of one calendar resource: the series (or single event) as `href`, each
 * changed occurrence as `href#key` (a cancelled one only excludes its date). Old history is
 * marked `skip`, as for Google.
 */
export function applyItems(
  href: string,
  etag: string,
  text: string,
  tz = DEFAULT_TZ,
  now = new Date(),
): ApplyItem[] {
  const events = vevents(text);
  const master = events.find((e) => !get(e, 'RECURRENCE-ID'));
  const out: ApplyItem[] = [];
  const base = (id: string): ApplyItem => ({ event_id: id, ...(etag ? { etag } : {}) });
  const updated = (e: IcsComponent) => {
    const t = instantOf(get(e, 'LAST-MODIFIED') ?? get(e, 'DTSTAMP'), 'UTC');
    return t ? { updated: t.at.toISOString() } : {};
  };
  const occurrences = master
    ? events
        .map((e) => occurrenceKey(get(e, 'RECURRENCE-ID'), tz))
        .filter((k): k is string => Boolean(k))
        .map((k) => `${href}#${k}`)
    : [];
  if (master) {
    const fields = veventFields(master, tz);
    // MiniNode's record id: X-MININODE-ID, else a UID it gave (`<id>@mininode`) that survives copies
    const recordId =
      get(master, 'X-MININODE-ID')?.value.trim() ??
      /^([0-9a-f-]{36})@mininode$/.exec(get(master, 'UID')?.value.trim() ?? '')?.[1];
    if (fields) {
      const old =
        !fields.data.recurrence && new Date(fields.ends_at).getTime() < now.getTime() - 365 * DAY;
      out.push(
        old
          ? { event_id: href, skip: true }
          : {
              ...base(href),
              ...updated(master),
              ...(recordId && /^[0-9a-f-]{36}$/.test(recordId) ? { record_id: recordId } : {}),
              occurrences,
              fields,
            },
      );
    }
  }
  for (const ev of events) {
    const rid = get(ev, 'RECURRENCE-ID');
    if (!rid) continue;
    const key = occurrenceKey(rid, tz);
    if (!key) continue;
    const id = `${href}#${key}`;
    const link = master ? { master_event_id: href, exdate_key: key } : {};
    const fields = veventFields(ev, tz);
    if (fields?.data.status === 'cancelled' && master) {
      out.push({ ...base(id), ...link, deleted: true });
      continue;
    }
    if (!fields) continue;
    out.push({ ...base(id), ...updated(ev), ...link, fields });
  }
  return out;
}

// ---------- record → event ----------
function dateValue(d: Date, tz: string): string {
  return localKey(d, tz).slice(0, 10).replace(/-/g, '');
}

/** The VEVENT properties a record owns (everything else in an existing event stays). */
function ownedProps(
  r: PlanRecord,
  own: boolean,
  tz: string,
): { props: IcsProp[]; alarms: IcsComponent[] } {
  const data = r.data ?? {};
  const due = r.projection === 'due';
  const start = new Date((due ? r.due_at : r.starts_at) ?? Date.now());
  let end = due
    ? new Date(start.getTime() + 30 * 60_000)
    : new Date(r.ends_at ?? start.getTime() + 3600_000);
  if (end < start) end = start;
  const allDay = Boolean(data.all_day) || (due && localKey(start, tz).endsWith('T00:00'));
  const props: IcsProp[] = [];
  if (allDay) {
    const first = dateValue(start, tz);
    let last = due ? first : dateValue(end, tz);
    if (last <= first)
      last = dateValue(
        new Date(
          zoned(
            `${first.slice(0, 4)}-${first.slice(4, 6)}-${first.slice(6)}`,
            '12:00:00',
            tz,
          ).getTime() + DAY,
        ),
        tz,
      );
    props.push({ name: 'DTSTART', params: { VALUE: 'DATE' }, value: first });
    props.push({ name: 'DTEND', params: { VALUE: 'DATE' }, value: last });
  } else {
    // local wall-clock time with its zone: a series keeps its hour across daylight saving
    props.push({ name: 'DTSTART', params: { TZID: tz }, value: localStamp(start, tz) });
    props.push({ name: 'DTEND', params: { TZID: tz }, value: localStamp(end, tz) });
  }
  const cancelled = data.status === 'cancelled' || data.plan_status === 'cancelled';
  props.push({ name: 'SUMMARY', params: {}, value: escapeText(r.title ?? '(ohne Titel)') });
  const description = typeof data.description === 'string' ? data.description : '';
  const note = own
    ? ''
    : `Aus ${r.app_name ?? r.created_by_app ?? 'einer App'} auf MiniNode. Änderungen bitte dort, sie gelten hier beim nächsten Abgleich.`;
  const text = [description, note].filter(Boolean).join('\n\n');
  if (text) props.push({ name: 'DESCRIPTION', params: {}, value: escapeText(text) });
  if (r.place_name) props.push({ name: 'LOCATION', params: {}, value: escapeText(r.place_name) });
  props.push({
    name: 'STATUS',
    params: {},
    value: cancelled ? 'CANCELLED' : data.status === 'tentative' ? 'TENTATIVE' : 'CONFIRMED',
  });
  const busy = typeof data.busy === 'boolean' ? data.busy : !allDay;
  props.push({ name: 'TRANSP', params: {}, value: busy ? 'OPAQUE' : 'TRANSPARENT' });
  const alarms: IcsComponent[] = [];
  if (own && Array.isArray(data.reminders))
    for (const x of data.reminders.slice(0, 5)) {
      const offset = (x as { offset?: unknown }).offset;
      const ms = typeof offset === 'string' ? durationMs(offset) : null;
      if (ms === null || ms > 0 || ms < -40_320 * 60_000) continue;
      alarms.push({
        name: 'VALARM',
        props: [
          { name: 'ACTION', params: {}, value: 'DISPLAY' },
          { name: 'DESCRIPTION', params: {}, value: escapeText(r.title ?? 'Termin') },
          {
            name: 'TRIGGER',
            params: {},
            value: ms === 0 ? 'PT0M' : `-PT${Math.round(-ms / 60_000)}M`,
          },
        ],
        children: [],
      });
    }
  return { props, alarms };
}

const OWNED = new Set([
  'DTSTART',
  'DTEND',
  'DURATION',
  'SUMMARY',
  'DESCRIPTION',
  'LOCATION',
  'STATUS',
  'TRANSP',
  'RRULE',
  'EXDATE',
  'RDATE',
  'X-MININODE-ID',
]);

function recurrenceProps(r: PlanRecord, tz: string, skip: Set<string>): IcsProp[] {
  const data = r.data ?? {};
  const recurrence = data.recurrence as { rrule?: string; exdates?: string[] } | undefined;
  if (!recurrence?.rrule) return [];
  const allDay = Boolean(data.all_day);
  const props: IcsProp[] = [
    {
      name: 'RRULE',
      params: {},
      value: utcUntil(recurrence.rrule, allDay, tz).replace(/^RRULE:/i, ''),
    },
  ];
  const exdates = (recurrence.exdates ?? []).filter((k) => !skip.has(k));
  if (exdates.length)
    props.push(
      allDay
        ? {
            name: 'EXDATE',
            params: { VALUE: 'DATE' },
            value: exdates.map((k) => k.slice(0, 10).replace(/-/g, '')).join(','),
          }
        : { name: 'EXDATE', params: { TZID: tz }, value: exdates.map(keyStamp).join(',') },
    );
  return props;
}

/**
 * The calendar resource for a record. `existing` is the resource as the server has it: its UID
 * and every other part (changed occurrences, unknown properties) stay; only what the record owns
 * is replaced. `key` addresses a changed occurrence (`href#key`) inside it.
 */
export function recordIcs(
  r: PlanRecord,
  options: {
    own: boolean;
    mirrored: boolean;
    tz?: string;
    existing?: string | null;
    key?: string | null;
  },
): string {
  const tz = options.tz ?? DEFAULT_TZ;
  const now = utcStamp(new Date());
  const roots = options.existing ? parseIcs(options.existing) : [];
  let cal = roots.find((c) => c.name === 'VCALENDAR');
  if (!cal) {
    cal = {
      name: 'VCALENDAR',
      props: [
        { name: 'VERSION', params: {}, value: '2.0' },
        { name: 'PRODID', params: {}, value: '-//MiniNode//Kalender//DE' },
      ],
      children: [],
    };
  }
  const events = cal.children.filter((c) => c.name === 'VEVENT');
  const master = events.find((e) => !get(e, 'RECURRENCE-ID'));
  const uid =
    get(master ?? events[0] ?? { name: '', props: [], children: [] }, 'UID')?.value ??
    `${r.id}@mininode`;
  const { props, alarms } = ownedProps(r, options.own, tz);
  const keyOfEvent = (e: IcsComponent) => occurrenceKey(get(e, 'RECURRENCE-ID'), tz);

  const target = options.key ? events.find((e) => keyOfEvent(e) === options.key) : master;
  const keep = (e: IcsComponent | undefined) =>
    (e?.props ?? []).filter(
      (p) => !OWNED.has(p.name) && p.name !== 'DTSTAMP' && p.name !== 'LAST-MODIFIED',
    );
  const next: IcsComponent = {
    name: 'VEVENT',
    props: [
      ...(target ? keep(target) : [{ name: 'UID', params: {}, value: uid }]),
      { name: 'DTSTAMP', params: {}, value: now },
      { name: 'LAST-MODIFIED', params: {}, value: now },
      ...props,
      ...(options.key
        ? []
        : recurrenceProps(
            r,
            tz,
            // changed occurrences in the resource replace their date already
            new Set(events.map(keyOfEvent).filter((k): k is string => Boolean(k))),
          )),
      ...(options.mirrored && !options.key
        ? [{ name: 'X-MININODE-ID', params: {}, value: r.id }]
        : []),
    ],
    // own reminders replace the alarms; others' records keep what the server has
    children: options.own ? alarms : (target?.children ?? []),
  };
  if (options.key && !target)
    next.props.unshift({
      name: 'RECURRENCE-ID',
      params: options.key.endsWith('T00:00') && r.data?.all_day ? { VALUE: 'DATE' } : { TZID: tz },
      value:
        options.key.endsWith('T00:00') && r.data?.all_day
          ? options.key.slice(0, 10).replace(/-/g, '')
          : keyStamp(options.key),
    });
  if (!next.props.some((p) => p.name === 'UID'))
    next.props.unshift({ name: 'UID', params: {}, value: uid });
  cal.children = [...cal.children.filter((c) => c !== target), next];
  // the zone the times refer to, unless the resource defines it already
  const zone = vtimezone(tz);
  if (zone && !cal.children.some((c) => c.name === 'VTIMEZONE' && get(c, 'TZID')?.value === tz))
    cal.children.unshift(zone);
  return writeIcs([cal, ...roots.filter((c) => c !== cal)]);
}

/** The resource without one changed occurrence, whose date is excluded from the series instead. */
export function cancelOccurrence(existing: string, key: string, tz = DEFAULT_TZ): string | null {
  const roots = parseIcs(existing);
  const cal = roots.find((c) => c.name === 'VCALENDAR');
  if (!cal) return null;
  const events = cal.children.filter((c) => c.name === 'VEVENT');
  const master = events.find((e) => !get(e, 'RECURRENCE-ID'));
  if (!master) return null;
  cal.children = cal.children.filter(
    (c) =>
      c.name !== 'VEVENT' || c === master || occurrenceKey(get(c, 'RECURRENCE-ID'), tz) !== key,
  );
  const start = instantOf(get(master, 'DTSTART'), tz);
  master.props.push(
    start?.allDay
      ? { name: 'EXDATE', params: { VALUE: 'DATE' }, value: key.slice(0, 10).replace(/-/g, '') }
      : { name: 'EXDATE', params: { TZID: tz }, value: keyStamp(key) },
  );
  const zone = vtimezone(tz);
  if (zone && !cal.children.some((c) => c.name === 'VTIMEZONE' && get(c, 'TZID')?.value === tz))
    cal.children.unshift(zone);
  return writeIcs(roots);
}
