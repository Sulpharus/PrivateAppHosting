import { describe, expect, it } from 'vitest';
import {
  availableWindows,
  busyOf,
  DEFAULT_HOURS,
  eventBlocks,
  findSlots,
  freeOf,
  initials,
  overlap,
} from '../busy.js';

// local times (the tests run in the machine's zone; all values are built locally)
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m);
const range = { from: at(7, 0), to: at(14, 0) }; // Mon 7 Dec – Mon 14 Dec 2026
const rec = (start, end, data = {}, extra = {}) => ({
  type: 'event',
  starts_at: start.toISOString(),
  ends_at: end.toISOString(),
  data,
  ...extra,
});

describe('busy rule', () => {
  it('timed entries are busy, free or cancelled ones are not', () => {
    const { blocks } = busyOf(
      [
        rec(at(8, 18), at(8, 19), {}, { title: 'Chor' }),
        rec(at(8, 20), at(8, 21), { busy: false }),
        rec(at(9, 18), at(9, 19), { status: 'cancelled' }),
        rec(at(10, 18), at(10, 19), {}, { type: 'task' }),
      ],
      range,
    );
    expect(blocks.map((b) => [b.start.getDate(), b.title])).toEqual([[8, 'Chor']]);
  });

  it('all-day entries are markers, busy only when marked so', () => {
    const { blocks, markers } = busyOf(
      [
        rec(at(9, 0), at(10, 0), { all_day: true }, { title: 'Geburtstag Tom' }),
        rec(at(11, 0), at(13, 0), { all_day: true, busy: true }, { title: 'Urlaub' }),
      ],
      range,
    );
    expect(markers.map((m) => m.title)).toEqual(['Geburtstag Tom', 'Urlaub']);
    expect(blocks.map((b) => [b.title, b.start.getDate(), b.end.getDate()])).toEqual([
      ['Urlaub', 11, 13],
    ]);
  });

  it('series repeat at their local time, without excluded dates', () => {
    const { blocks } = busyOf(
      [
        rec(at(1, 18), at(1, 19), {
          recurrence: { rrule: 'FREQ=DAILY', exdates: ['2026-12-09T18:00'] },
        }),
      ],
      range,
    );
    expect(blocks.map((b) => b.start.getDate())).toEqual([7, 8, 10, 11, 12, 13]);
    expect(blocks.every((b) => b.start.getHours() === 18)).toBe(true);
  });

  it('activities count, sessions planned but cancelled do not', () => {
    const { blocks } = busyOf(
      [
        rec(at(8, 7), at(8, 8), {}, { type: 'activity' }),
        rec(at(9, 7), at(9, 8), { plan_status: 'cancelled' }, { type: 'activity' }),
      ],
      range,
    );
    expect(blocks).toHaveLength(1);
  });
});

describe('free time', () => {
  it('available hours default to evenings and weekend days', () => {
    expect(DEFAULT_HOURS).toHaveLength(7);
    const windows = availableWindows([], { from: at(7, 0), to: at(8, 0) });
    expect(windows).toEqual([{ start: +at(7, 17), end: +at(7, 22) }]);
  });

  it('hours in another time zone are converted', () => {
    // 17:00–18:00 in New York is 23:00–24:00 in Berlin (both winter time)
    const windows = availableWindows(
      [{ weekday: 0, start: 17 * 60, end: 18 * 60, tz: 'America/New_York' }],
      {
        from: at(7, 0),
        to: at(8, 6),
      },
    );
    expect(windows).toEqual([{ start: +at(7, 23), end: +at(8, 0) }]);
    // the viewer's own zone is used as it is
    expect(
      availableWindows([{ weekday: 0, start: 600, end: 660, tz: 'Europe/Berlin' }], {
        from: at(7, 0),
        to: at(8, 0),
      }),
    ).toEqual([{ start: +at(7, 10), end: +at(7, 11) }]);
  });

  it('busy blocks cut the windows', () => {
    const hours = [{ weekday: 0, start: 17 * 60, end: 22 * 60 }];
    const free = freeOf(
      hours,
      [
        { start: at(7, 18), end: at(7, 19) },
        { start: at(7, 21, 30), end: at(7, 23) },
      ],
      {
        from: at(7, 0),
        to: at(8, 0),
      },
    );
    expect(free).toEqual([
      { start: +at(7, 17), end: +at(7, 18) },
      { start: +at(7, 19), end: +at(7, 21, 30) },
    ]);
  });

  it('overlap counts who is free per step and joins equal steps', () => {
    const people = [
      { id: 'a', free: [{ start: +at(7, 17), end: +at(7, 20) }] },
      { id: 'b', free: [{ start: +at(7, 18), end: +at(7, 22) }] },
    ];
    expect(overlap(people, { from: at(7, 17), to: at(7, 22) }, 60)).toEqual([
      { start: +at(7, 17), end: +at(7, 18), free: ['a'] },
      { start: +at(7, 18), end: +at(7, 20), free: ['a', 'b'] },
      { start: +at(7, 20), end: +at(7, 22), free: ['b'] },
    ]);
  });

  it('finds slots where everyone chosen is free long enough', () => {
    const people = [
      {
        id: 'a',
        free: [
          { start: +at(7, 17), end: +at(7, 20) },
          { start: +at(8, 17), end: +at(8, 22) },
        ],
      },
      {
        id: 'b',
        free: [
          { start: +at(7, 18, 15), end: +at(7, 19) },
          { start: +at(8, 19), end: +at(8, 22) },
        ],
      },
    ];
    const slots = findSlots(people, { ...range, durationMin: 90 });
    expect(slots.map((s) => [s.start.getDate(), s.start.getHours(), s.start.getMinutes()])).toEqual(
      [[8, 19, 0]],
    );
    expect(
      findSlots(people, { ...range, durationMin: 30 }).map((s) => s.start.getMinutes()),
    ).toEqual([30, 0]);
  });
});

describe('shared events', () => {
  it('count as busy only for those who accepted', () => {
    const per = eventBlocks(
      [
        {
          startsAt: at(8, 19).toISOString(),
          endsAt: at(8, 21).toISOString(),
          title: 'Kino',
          participants: [
            { userId: 'a', status: 'accepted' },
            { userId: 'b', status: 'pending' },
          ],
        },
      ],
      range,
    );
    expect([...per.keys()]).toEqual(['a']);
    expect(per.get('a')?.[0]?.title).toBe('Kino');
  });

  it('initials label the lanes', () => {
    expect(initials('Anna Berg')).toBe('AB');
    expect(initials('cem')).toBe('C');
    expect(initials('')).toBe('?');
  });
});
