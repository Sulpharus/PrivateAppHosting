import { describe, expect, it } from 'vitest';
import type { PlanRecord } from './gcal.ts';
import {
  applyItems,
  cancelOccurrence,
  escapeText,
  parseIcs,
  recordIcs,
  unescapeText,
  veventFields,
} from './ical.ts';

const TZ = 'Europe/Berlin';
const wrap = (...events: string[]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Apple Inc.//iCloud//EN',
    ...events,
    'END:VCALENDAR',
  ].join('\r\n');
const event = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const first = (text: string) => {
  const ev = parseIcs(text)[0]?.children.find((c) => c.name === 'VEVENT');
  if (!ev) throw new Error('no event');
  return ev;
};

describe('reading iCloud events', () => {
  it('parses timed, all-day and TZID events', () => {
    const timed = veventFields(
      first(
        wrap(
          event(
            'UID:a',
            'DTSTART;TZID=Europe/Berlin:20261203T180000',
            'DTEND;TZID=Europe/Berlin:20261203T193000',
            'SUMMARY:Chor',
          ),
        ),
      ),
      TZ,
    );
    expect(timed).toMatchObject({
      title: 'Chor',
      starts_at: '2026-12-03T17:00:00.000Z',
      ends_at: '2026-12-03T18:30:00.000Z',
      data: {},
    });
    const allDay = veventFields(
      first(
        wrap(
          event(
            'UID:b',
            'DTSTART;VALUE=DATE:20261224',
            'DTEND;VALUE=DATE:20261227',
            'SUMMARY:Ferien',
            'TRANSP:TRANSPARENT',
          ),
        ),
      ),
      TZ,
    );
    expect(allDay).toMatchObject({
      starts_at: '2026-12-23T23:00:00.000Z',
      ends_at: '2026-12-26T23:00:00.000Z',
      data: { all_day: true },
    });
    const utc = veventFields(
      first(
        wrap(
          event(
            'UID:c',
            'DTSTART:20261203T080000Z',
            'DURATION:PT45M',
            'SUMMARY:Call',
            'TRANSP:TRANSPARENT',
          ),
        ),
      ),
      TZ,
    );
    expect(utc).toMatchObject({ ends_at: '2026-12-03T08:45:00.000Z', data: { busy: false } });
  });

  it('reads reminders, status and escaped text', () => {
    const f = veventFields(
      first(
        wrap(
          [
            'BEGIN:VEVENT',
            'UID:d',
            'DTSTART:20261203T080000Z',
            'SUMMARY:Treffen\\, kurz',
            'DESCRIPTION:Zeile 1\\nZeile 2',
            'LOCATION:Café\\; Ecke',
            'STATUS:TENTATIVE',
            'BEGIN:VALARM',
            'TRIGGER:-PT15M',
            'ACTION:DISPLAY',
            'END:VALARM',
            'END:VEVENT',
          ].join('\r\n'),
        ),
      ),
      TZ,
    );
    expect(f).toMatchObject({
      title: 'Treffen, kurz',
      place_name: 'Café; Ecke',
      data: {
        description: 'Zeile 1\nZeile 2',
        status: 'tentative',
        reminders: [{ offset: '-PT15M', channel: 'push' }],
      },
    });
  });

  it('recognises a MiniNode event by its UID when X-MININODE-ID is gone (a copy)', () => {
    const id = '11111111-2222-3333-4444-555555555555';
    const text = wrap(
      event(
        `UID:${id}@mininode`,
        'DTSTART:20301203T190000Z',
        'DTEND:20301203T200000Z',
        'SUMMARY:Kopie',
      ),
    );
    expect(applyItems('/cal/home/k.ics', '"e1"', text, TZ)[0]).toMatchObject({ record_id: id });
  });

  it('overrides become exclusions plus singles', () => {
    const text = wrap(
      event(
        'UID:series',
        'DTSTART;TZID=Europe/Berlin:20261203T190000',
        'DTEND;TZID=Europe/Berlin:20261203T200000',
        'RRULE:FREQ=WEEKLY',
        'EXDATE;TZID=Europe/Berlin:20261217T190000',
        'SUMMARY:Probe',
        'X-MININODE-ID:11111111-2222-3333-4444-555555555555',
      ),
      event(
        'UID:series',
        'RECURRENCE-ID;TZID=Europe/Berlin:20261210T190000',
        'DTSTART;TZID=Europe/Berlin:20261210T200000',
        'DTEND;TZID=Europe/Berlin:20261210T210000',
        'SUMMARY:Probe (später)',
      ),
    );
    const items = applyItems('/cal/home/s.ics', '"e1"', text, TZ, new Date('2026-12-01T00:00:00Z'));
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      event_id: '/cal/home/s.ics',
      etag: '"e1"',
      record_id: '11111111-2222-3333-4444-555555555555',
      fields: { data: { recurrence: { rrule: 'FREQ=WEEKLY', exdates: ['2026-12-17T19:00'] } } },
    });
    expect(items[1]).toMatchObject({
      event_id: '/cal/home/s.ics#2026-12-10T19:00',
      master_event_id: '/cal/home/s.ics',
      exdate_key: '2026-12-10T19:00',
      fields: { title: 'Probe (später)', starts_at: '2026-12-10T19:00:00.000Z' },
    });
  });

  it('cancelled override becomes exdate only', () => {
    const text = wrap(
      event('UID:s', 'DTSTART:20261203T180000Z', 'RRULE:FREQ=DAILY', 'SUMMARY:x'),
      event(
        'UID:s',
        'RECURRENCE-ID:20261204T180000Z',
        'DTSTART:20261204T180000Z',
        'STATUS:CANCELLED',
        'SUMMARY:x',
      ),
    );
    const items = applyItems('/r.ics', '"e"', text, TZ, new Date('2026-12-01T00:00:00Z'));
    expect(items[1]).toEqual({
      event_id: '/r.ics#2026-12-04T19:00',
      etag: '"e"',
      master_event_id: '/r.ics',
      exdate_key: '2026-12-04T19:00',
      deleted: true,
    });
  });

  it('skips old history but not series', () => {
    const old = wrap(event('UID:o', 'DTSTART:20200101T100000Z', 'SUMMARY:alt'));
    expect(applyItems('/o.ics', '"e"', old, TZ, new Date('2026-12-01T00:00:00Z'))).toEqual([
      { event_id: '/o.ics', skip: true },
    ]);
  });
});

describe('writing records', () => {
  const record: PlanRecord = {
    id: '11111111-2222-3333-4444-555555555555',
    type: 'event',
    title: 'Zahnarzt, Kontrolle',
    starts_at: '2026-12-05T08:00:00Z',
    ends_at: '2026-12-05T09:00:00Z',
    due_at: null,
    place_name: 'Praxis; 2. OG',
    data: {
      description: 'Karte\nmitnehmen',
      reminders: [{ offset: '-PT1H' }],
      recurrence: { rrule: 'FREQ=MONTHLY', exdates: ['2027-01-05T09:00'] },
    },
    created_by_app: 'kalender',
    source_app: 'kalender',
    collection_id: 'c1',
    version: 2,
    projection: 'span',
  };

  it('round-trips a record with recurrence and exdates', () => {
    const text = recordIcs(record, { own: true, mirrored: true, tz: TZ });
    const [item] = applyItems('/mn/x.ics', '"e"', text, TZ, new Date('2026-12-01T00:00:00Z'));
    expect(item).toMatchObject({
      record_id: record.id,
      fields: {
        title: 'Zahnarzt, Kontrolle',
        place_name: 'Praxis; 2. OG',
        starts_at: '2026-12-05T08:00:00.000Z',
        data: {
          description: 'Karte\nmitnehmen',
          reminders: [{ offset: '-PT60M', channel: 'push' }],
          recurrence: { rrule: 'FREQ=MONTHLY', exdates: ['2027-01-05T09:00'] },
        },
      },
    });
    expect(text).toContain(`UID:${record.id}@mininode`);
    expect(text).toContain('TRANSP:OPAQUE');
  });

  it('escapes commas, semicolons and newlines', () => {
    expect(escapeText('a,b;c\nd\\e')).toBe('a\\,b\\;c\\nd\\\\e');
    expect(unescapeText(escapeText('a,b;c\nd\\e'))).toBe('a,b;c\nd\\e');
  });

  it('folds lines at 75 octets', () => {
    const long = recordIcs({ ...record, title: 'Ä'.repeat(80) }, { own: true, mirrored: false });
    for (const line of long.split('\r\n'))
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(applyItems('/l.ics', '', long, TZ, new Date('2026-12-01'))[0]?.fields?.title).toBe(
      'Ä'.repeat(80),
    );
  });

  it('keeps the UID and changed occurrences of an existing resource', () => {
    const existing = wrap(
      event(
        'UID:apple-uid',
        'DTSTART:20261205T080000Z',
        'RRULE:FREQ=MONTHLY',
        'SUMMARY:alt',
        'X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC',
      ),
      event(
        'UID:apple-uid',
        'RECURRENCE-ID:20270105T080000Z',
        'DTSTART:20270105T100000Z',
        'SUMMARY:verschoben',
      ),
    );
    const text = recordIcs(record, { own: true, mirrored: false, existing, tz: TZ });
    expect(text).toContain('UID:apple-uid');
    expect(text).not.toContain('@mininode');
    expect(text).toContain('X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC');
    expect(text).toContain('SUMMARY:verschoben');
    // the changed occurrence replaces its date: no EXDATE for it
    expect(text).not.toContain('EXDATE');
    const items = applyItems('/a.ics', '', text, TZ, new Date('2026-12-01'));
    expect(items.map((i) => i.event_id)).toEqual(['/a.ics', '/a.ics#2027-01-05T09:00']);
  });

  it('writes a changed occurrence into its resource and cancels one', () => {
    const existing = wrap(
      event('UID:u', 'DTSTART:20261205T080000Z', 'RRULE:FREQ=MONTHLY', 'SUMMARY:s'),
    );
    const single = {
      ...record,
      data: {},
      title: 'nur heute',
      starts_at: '2027-01-05T10:00:00Z',
      ends_at: '2027-01-05T11:00:00Z',
    };
    const text = recordIcs(single, {
      own: true,
      mirrored: false,
      existing,
      key: '2027-01-05T09:00',
      tz: TZ,
    });
    const items = applyItems('/u.ics', '', text, TZ, new Date('2026-12-01'));
    expect(items[1]).toMatchObject({
      event_id: '/u.ics#2027-01-05T09:00',
      fields: { title: 'nur heute' },
    });
    const cancelled = cancelOccurrence(text, '2027-01-05T09:00', TZ) ?? '';
    const after = applyItems('/u.ics', '', cancelled, TZ, new Date('2026-12-01'));
    expect(after).toHaveLength(1);
    expect(after[0]?.fields?.data.recurrence).toEqual({
      rrule: 'FREQ=MONTHLY',
      exdates: ['2027-01-05T09:00'],
    });
  });

  it('writes series in local time with their zone, so summer dates keep the hour', () => {
    const winter = {
      ...record,
      starts_at: '2026-12-08T18:00:00Z', // Tuesday 19:00 in Berlin (winter)
      ends_at: '2026-12-08T19:00:00Z',
      data: { recurrence: { rrule: 'FREQ=WEEKLY', exdates: ['2027-06-08T19:00'] } },
    };
    const text = recordIcs(winter, { own: true, mirrored: true, tz: TZ });
    expect(text).toContain('DTSTART;TZID=Europe/Berlin:20261208T190000');
    expect(text).toContain('DTEND;TZID=Europe/Berlin:20261208T200000');
    // the summer exclusion is the local 19:00 occurrence, not 18:00 UTC
    expect(text).toContain('EXDATE;TZID=Europe/Berlin:20270608T190000');
    expect(text).toContain('BEGIN:VTIMEZONE');
    expect(text).toContain('TZOFFSETTO:+0200');
    const [item] = applyItems('/w.ics', '', text, TZ, new Date('2026-12-01'));
    expect(item?.fields).toMatchObject({
      starts_at: '2026-12-08T18:00:00.000Z',
      data: { recurrence: { rrule: 'FREQ=WEEKLY', exdates: ['2027-06-08T19:00'] } },
    });
    // an iPhone series written back keeps its zone and one VTIMEZONE
    const again = recordIcs(winter, { own: true, mirrored: false, tz: TZ, existing: text });
    expect(again.match(/BEGIN:VTIMEZONE/g)).toHaveLength(1);
    expect(again).toContain('DTSTART;TZID=Europe/Berlin:20261208T190000');
  });
});
