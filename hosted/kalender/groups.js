// Group calendars (ADR 0034): the "Gruppen" view. Members see each other's busy time in their own
// colour, where their free time overlaps, and plan shared events that reach a participant's own
// calendar once they accept. The server gathers everyone's shared sources fresh on each request
// and decides what is busy only; this module expands series and draws (busy.js).
import {
  busyOf,
  DEFAULT_HOURS,
  eventBlocks,
  findSlots,
  freeOf,
  initials,
  overlap,
  weekdayOf,
} from './busy.js';
import { dateInput, fromInputs, timeInput } from './edit.js';
import { buildRule, describeRule, parseRule } from './rrule.js';

/** Helpers from app.js (h, t, F, icon, toast, ready, S, render, …). */
let C;
const DAY = 86_400_000;
const FIRST_HOUR = 6;
const LAST_HOUR = 24;
const HOUR_PX = 40;

const G = {
  overview: null,
  error: null,
  selected: null,
  /** 'week' or 'month' */
  mode: 'week',
  avail: null,
  availKey: '',
  availError: null,
  /** members left out of the overlap (by id) */
  excluded: new Set(),
};

export function initGroups(ctx) {
  C = ctx;
}

const group = () => G.overview?.groups.find((g) => g.id === G.selected) ?? null;
export const invitationCount = () => G.overview?.invitations?.length ?? 0;
const memberName = (g, id) => g?.members.find((m) => m.userId === id)?.name ?? '—';

function rangeFor() {
  const { startOfWeek, addDays, S } = C;
  const from = startOfWeek(S.anchor);
  return { from, to: addDays(from, G.mode === 'month' ? 42 : 7) };
}

/** Loads groups, invitations and hours; then the selected group's availability. */
export async function loadGroups() {
  try {
    const mn = await C.ready;
    G.overview = await mn.calendarGroups.overview();
    G.error = null;
    if (!group()) G.selected = G.overview.groups[0]?.id ?? null;
  } catch (err) {
    G.error = err?.message || C.t('groups.errLoad');
  }
  updateBadge();
  if (C.S.view === 'groups') await loadAvailability(true);
}

async function loadAvailability(force = false) {
  const g = group();
  if (!g) {
    G.avail = null;
    C.render();
    return;
  }
  const { from, to } = rangeFor();
  const key = `${g.id}|${+from}|${+to}`;
  if (!force && key === G.availKey && G.avail) return;
  G.availKey = key;
  C.render();
  try {
    const mn = await C.ready;
    const avail = await mn.calendarGroups.availability(g.id, from, to);
    if (G.availKey !== key) return;
    G.avail = avail;
    G.availError = null;
  } catch (err) {
    if (G.availKey !== key) return;
    G.availError = err?.message || C.t('groups.errLoad');
  }
  C.render();
}

/** Days one step moves in the Gruppen view. */
export const stepDays = () => (G.mode === 'month' ? 28 : 7);

/** Called by app.js when the period or the view changes. */
export function onRangeChange() {
  if (C.S.view === 'groups') void loadAvailability();
}

function updateBadge() {
  const badge = document.querySelector('[data-groups-badge]');
  if (!badge) return;
  const n = invitationCount();
  badge.textContent = n ? String(n) : '';
  badge.hidden = !n;
  const tab = badge.closest('.mn-tab');
  tab?.setAttribute('aria-label', n ? C.t('groups.tabWithInvites', { n }) : C.t('groups.tab'));
}

// ---------- computing ----------
function computed() {
  const g = group();
  if (!g || !G.avail) return null;
  const range = rangeFor();
  const shared = eventBlocks(g.events, range);
  const people = G.avail.members.map((m) => {
    const own = busyOf(m.records, range);
    const blocks = [...own.blocks, ...(shared.get(m.userId) ?? [])];
    return {
      id: m.userId,
      name: m.name,
      color: m.color,
      hours: m.hours,
      blocks,
      markers: own.markers,
      free: freeOf(m.hours, blocks, range),
    };
  });
  const included = people.filter((p) => !G.excluded.has(p.id));
  return { g, range, people, included, slots: overlap(included, range, 15) };
}

// ---------- view ----------
export function groupsView() {
  const { h, t } = C;
  if (G.error && !G.overview)
    return h('div', { class: 'mn-banner mn-banner--bad', role: 'alert' }, G.error);
  if (!G.overview) return h('span', { class: 'mn-sk cal-sk' });
  const g = group();
  return h(
    'div',
    { class: 'grp' },
    invitationsBlock(),
    h(
      'div',
      { class: 'grp-bar' },
      G.overview.groups.length
        ? h(
            'div',
            { class: 'mn-chips grp-picker', role: 'group', 'aria-label': t('groups.pick') },
            G.overview.groups.map((x) =>
              h(
                'button',
                {
                  type: 'button',
                  class: 'mn-chip grp-pick',
                  'aria-pressed': x.id === G.selected ? 'true' : 'false',
                  onclick: () => {
                    G.selected = x.id;
                    G.excluded.clear();
                    void loadAvailability(true);
                  },
                },
                x.name,
              ),
            ),
          )
        : null,
      h(
        'button',
        { type: 'button', class: 'mn-btn', onclick: openNewGroup },
        C.icon('plus'),
        t('groups.new'),
      ),
    ),
    g ? groupBody(g) : emptyState(),
  );
}

function emptyState() {
  const { h, t } = C;
  return h(
    'div',
    { class: 'mn-empty' },
    h('span', { class: 'mn-empty-icon', 'aria-hidden': 'true' }, C.icon('people')),
    h('h2', {}, t('groups.emptyTitle')),
    h('p', {}, t('groups.emptyText')),
    h(
      'button',
      { type: 'button', class: 'mn-btn mn-btn--primary', onclick: openNewGroup },
      t('groups.new'),
    ),
  );
}

function invitationsBlock() {
  const { h, t } = C;
  const list = G.overview?.invitations ?? [];
  if (!list.length) return null;
  return h(
    'section',
    { class: 'grp-invites', 'aria-labelledby': 'grp-invites-h' },
    h(
      'h2',
      { id: 'grp-invites-h', class: 'cal-sheet-h' },
      t('groups.invitations', { n: list.length }),
    ),
    list.map((inv) =>
      h(
        'div',
        { class: 'mn-card grp-invite' },
        h(
          'div',
          { class: 'grp-invite-text' },
          h('strong', {}, inv.title),
          h('span', {}, whenOf(inv.startsAt, inv.endsAt, inv.allDay)),
          h(
            'small',
            { class: 'mn-muted' },
            t('groups.inviteFrom', { group: inv.groupName, name: inv.from }),
            inv.place ? ` · ${inv.place}` : '',
            inv.rrule ? ` · ${describeRule(parseRule(inv.rrule), t, C.loc())}` : '',
          ),
        ),
        h(
          'div',
          { class: 'grp-invite-actions' },
          h(
            'button',
            { type: 'button', class: 'mn-btn', onclick: () => void rsvp(inv.eventId, 'declined') },
            t('groups.decline'),
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'mn-btn mn-btn--primary',
              onclick: () => void rsvp(inv.eventId, 'accepted'),
            },
            t('groups.accept'),
          ),
        ),
      ),
    ),
  );
}

function whenOf(startsAt, endsAt, allDay) {
  const { F, t, addDays, sameDay } = C;
  const start = new Date(startsAt);
  const end = new Date(endsAt);
  if (allDay) {
    const last = addDays(end, -1);
    return last > start
      ? t('when.range', { from: F.day.format(start), to: F.day.format(last) })
      : t('when.allDay', { day: F.day.format(start) });
  }
  return sameDay(start, end)
    ? t('when.sameDay', {
        day: F.day.format(start),
        from: F.time.format(start),
        to: F.time.format(end),
      })
    : t('when.span', {
        from: `${F.day.format(start)} ${F.time.format(start)}`,
        to: `${F.day.format(end)} ${F.time.format(end)}`,
      });
}

async function rsvp(eventId, status) {
  try {
    const mn = await C.ready;
    await mn.calendarGroups.rsvp(eventId, status);
    C.toast(C.t(status === 'accepted' ? 'groups.accepted' : 'groups.declined'));
    await loadGroups();
    // an accepted event is now in "Meine Termine"
    await C.reload();
    C.syncSoon();
  } catch (err) {
    C.toast(err?.message || C.t('error.generic'));
  }
}

/** For app.js: declining from a copy in the calendar ("Absagen"). */
export const declineCopy = (eventId) => rsvp(eventId, 'declined');

function groupBody(g) {
  const { h, t } = C;
  const c = computed();
  const tools = h(
    'div',
    { class: 'grp-tools' },
    g.canCreate
      ? h(
          'button',
          { type: 'button', class: 'mn-btn mn-btn--primary', onclick: () => openEventEditor(null) },
          C.icon('plus'),
          t('groups.plan'),
        )
      : null,
    h(
      'button',
      { type: 'button', class: 'mn-btn', onclick: openFind },
      C.icon('search'),
      t('groups.find'),
    ),
    h('button', { type: 'button', class: 'mn-btn', onclick: openShares }, t('groups.myShare')),
    h('button', { type: 'button', class: 'mn-btn', onclick: openHours }, t('groups.myHours')),
    h(
      'button',
      { type: 'button', class: 'mn-btn', onclick: openMembers },
      C.icon('people'),
      t('groups.members'),
    ),
    h(
      'div',
      { class: 'mn-seg', role: 'group', 'aria-label': t('groups.modeLabel') },
      ['week', 'month'].map((m) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': G.mode === m ? 'true' : 'false',
            onclick: () => {
              G.mode = m;
              void loadAvailability();
            },
          },
          t(`groups.mode.${m}`),
        ),
      ),
    ),
  );
  const notSharing = !g.shares.length
    ? h(
        'div',
        { class: 'mn-banner mn-banner--warn' },
        t('groups.notSharing'),
        ' ',
        h(
          'button',
          { type: 'button', class: 'mn-link', onclick: openShares },
          t('groups.shareNow'),
        ),
      )
    : null;
  return h(
    'div',
    { class: 'grp-body' },
    tools,
    notSharing,
    legend(c),
    G.availError
      ? h('div', { class: 'mn-banner mn-banner--bad', role: 'alert' }, G.availError)
      : null,
    !c
      ? h('span', { class: 'mn-sk cal-sk' })
      : G.mode === 'month'
        ? monthBoard(c)
        : C.wide.matches
          ? h(
              'div',
              {},
              weekBoard(c),
              h('details', { class: 'mn-more' }, h('summary', {}, t('groups.asList')), agenda(c)),
            )
          : agenda(c),
  );
}

function legend(c) {
  const { h, t } = C;
  const g = group();
  if (!g) return null;
  const people =
    c?.people ?? g.members.map((m) => ({ id: m.userId, name: m.name, color: m.color }));
  return h(
    'div',
    { class: 'grp-legend', role: 'group', 'aria-label': t('groups.legend') },
    h('span', { class: 'grp-legend-label' }, t('groups.overlapOf')),
    people.map((p) =>
      h(
        'button',
        {
          type: 'button',
          class: 'grp-person',
          'data-cat': p.color,
          'aria-pressed': G.excluded.has(p.id) ? 'false' : 'true',
          onclick: () => {
            if (G.excluded.has(p.id)) G.excluded.delete(p.id);
            else G.excluded.add(p.id);
            C.render();
          },
        },
        h('span', { class: 'grp-dot', 'aria-hidden': 'true' }, initials(p.name)),
        p.name,
      ),
    ),
    h(
      'span',
      { class: 'grp-key' },
      h('span', { class: 'grp-free-swatch', 'aria-hidden': 'true' }),
      t('groups.allFree'),
    ),
  );
}

const minutesOf = (ms, day) => (ms - +day) / 60_000;

/** Week board: lanes per member, shaded free overlap behind them, shared events on top. */
function weekBoard(c) {
  const { h, t, F, addDays, sameDay } = C;
  const days = Array.from({ length: 7 }, (_, i) => addDays(c.range.from, i));
  const total = c.included.length;
  const top = (ms, day) => ((minutesOf(ms, day) - FIRST_HOUR * 60) / 60) * HOUR_PX;
  const height = (LAST_HOUR - FIRST_HOUR) * HOUR_PX;
  const clip = (start, end, day) => {
    const lo = +day + FIRST_HOUR * 3_600_000;
    const hi = +day + LAST_HOUR * 3_600_000;
    const s = Math.max(+start, lo);
    const e = Math.min(+end, hi);
    return e > s ? { y: top(s, day), hgt: Math.max(((e - s) / 3_600_000) * HOUR_PX, 4) } : null;
  };
  const g = c.g;
  const events = g.events;
  const head = h(
    'div',
    { class: 'grp-week-head' },
    h('span', {}),
    days.map((d) =>
      h(
        'div',
        { class: `grp-day-head${sameDay(d, new Date()) ? ' is-today' : ''}` },
        h('span', {}, C.weekdays()[weekdayOf(d)]),
        h('strong', {}, String(d.getDate())),
      ),
    ),
  );
  const allDayRow = h(
    'div',
    { class: 'grp-week-allday' },
    h('span', { class: 'grp-gutter-label' }, t('event.allDay')),
    days.map((d) => {
      const next = addDays(d, 1);
      const marks = c.people.flatMap((p) =>
        p.markers.filter((m) => m.start < next && m.end > d).map((m) => ({ p, m })),
      );
      return h(
        'div',
        { class: 'grp-allday-cell' },
        marks.map(({ p, m }) =>
          h(
            'span',
            {
              class: 'grp-mark',
              'data-cat': p.color,
              title: `${p.name}: ${m.title ?? t('groups.allDayBusyOnly')}`,
            },
            h('span', { class: 'grp-mark-who' }, initials(p.name)),
            m.title ?? t('groups.allDayBusyOnly'),
          ),
        ),
      );
    }),
  );
  const hours = h(
    'div',
    { class: 'grp-gutter', style: `height:${height}px` },
    Array.from({ length: LAST_HOUR - FIRST_HOUR }, (_, i) =>
      h('span', { style: `top:${i * HOUR_PX}px` }, `${String(FIRST_HOUR + i).padStart(2, '0')}:00`),
    ),
  );
  const cols = days.map((d) => {
    const next = +addDays(d, 1);
    const shades = c.slots
      .filter((s) => s.start < next && s.end > +d)
      .map((s) => {
        const box = clip(s.start, s.end, d);
        if (!box) return null;
        const ratio = total ? s.free.length / total : 0;
        const level = ratio >= 1 ? 4 : ratio >= 0.75 ? 3 : ratio >= 0.5 ? 2 : 1;
        return h('span', {
          class: `grp-free${ratio >= 1 ? ' is-all' : ''}`,
          'data-level': level,
          style: `top:${box.y}px;height:${box.hgt}px`,
          title: t('groups.freeCount', { n: s.free.length, of: total }),
        });
      });
    const lanes = h(
      'div',
      { class: 'grp-lanes' },
      c.people.map((p) =>
        h(
          'div',
          { class: 'grp-lane', 'data-cat': p.color },
          p.blocks
            .filter((b) => +b.start < next && +b.end > +d)
            .map((b) => {
              const box = clip(b.start, b.end, d);
              if (!box) return null;
              const label = `${p.name}: ${b.title ?? t('groups.busy')}, ${F.time.format(b.start)}–${F.time.format(b.end)}`;
              return h(
                'span',
                {
                  class: `grp-block${b.title ? ' has-title' : ''}${b.tentative ? ' is-tentative' : ''}`,
                  style: `top:${box.y}px;height:${box.hgt}px`,
                  role: 'img',
                  'aria-label': label,
                  title: label,
                },
                b.title && box.hgt >= 18 ? h('span', {}, b.title) : null,
              );
            }),
        ),
      ),
    );
    const shared = events.flatMap((e) =>
      eventOccurrences(e, { from: d, to: new Date(next) }).map((o) => {
        const box = clip(o.start, o.end, d);
        if (!box) return null;
        const yes = e.participants.filter((p) => p.status === 'accepted').length;
        return h(
          'button',
          {
            type: 'button',
            class: 'grp-event',
            style: `top:${box.y}px;height:${Math.max(box.hgt, 22)}px`,
            onclick: () => openEventDetail(e),
            'aria-label': t('groups.eventLabel', {
              title: e.title,
              time: F.time.format(o.start),
              yes,
              n: e.participants.length,
            }),
          },
          h('strong', {}, e.title),
          h('small', {}, `${F.time.format(o.start)} · ${yes}/${e.participants.length}`),
        );
      }),
    );
    return h(
      'div',
      {
        class: 'grp-col',
        style: `height:${height}px`,
        // a free slot in this day starts the planning there
        ondblclick: (ev) => {
          if (!g.canCreate) return;
          const rect = ev.currentTarget.getBoundingClientRect();
          const minutes =
            FIRST_HOUR * 60 + Math.round(((ev.clientY - rect.top) / HOUR_PX) * 2) * 30;
          const start = new Date(+d + minutes * 60_000);
          openEventEditor(null, { start, end: new Date(+start + 3_600_000) });
        },
      },
      h('div', { class: 'grp-shades', 'aria-hidden': 'true' }, shades),
      lanes,
      shared,
    );
  });
  const board = h('div', { class: 'grp-week-grid' }, hours, cols);
  const scroll = h('div', { class: 'grp-week-scroll' }, board);
  requestAnimationFrame(() => {
    scroll.scrollTop = (17 - FIRST_HOUR) * HOUR_PX - 40;
  });
  return h('div', { class: 'grp-week' }, head, allDayRow, scroll);
}

/** Occurrences of a shared event in a range. */
function eventOccurrences(e, range) {
  return busyOf(
    [
      {
        type: 'event',
        starts_at: e.startsAt,
        ends_at: e.endsAt,
        title: e.title,
        data: {
          all_day: e.allDay || undefined,
          busy: true,
          recurrence: e.rrule ? { rrule: e.rrule, exdates: e.exdates ?? [] } : undefined,
        },
      },
    ],
    range,
  ).blocks;
}

/** Text view (narrow screens, screen readers): per day the free stretches and shared events. */
function agenda(c) {
  const { h, t, F, addDays } = C;
  const days = Array.from({ length: 7 }, (_, i) => addDays(c.range.from, i));
  const total = c.included.length;
  return h(
    'div',
    { class: 'grp-agenda' },
    days.map((d) => {
      const next = addDays(d, 1);
      const slots = c.slots.filter(
        (s) => s.start < +next && s.end > +d && s.free.length >= Math.max(2, Math.ceil(total / 2)),
      );
      const marks = c.people.flatMap((p) =>
        p.markers
          .filter((m) => m.start < next && m.end > d)
          .map((m) => `${p.name}: ${m.title ?? t('groups.allDayBusyOnly')}`),
      );
      const shared = c.g.events.flatMap((e) =>
        eventOccurrences(e, { from: d, to: next }).map((o) => ({ e, o })),
      );
      return h(
        'section',
        { class: 'grp-agenda-day' },
        h('h3', {}, C.F.dayLong.format(d)),
        marks.length ? h('p', { class: 'mn-note' }, marks.join(' · ')) : null,
        shared.map(({ e, o }) =>
          h(
            'button',
            { type: 'button', class: 'mn-row grp-agenda-event', onclick: () => openEventDetail(e) },
            h('span', { class: 'mn-row-title' }, e.title),
            h(
              'span',
              { class: 'mn-row-sub' },
              e.allDay ? t('event.allDay') : `${F.time.format(o.start)}–${F.time.format(o.end)}`,
              ' · ',
              t('groups.yesOf', {
                yes: e.participants.filter((p) => p.status === 'accepted').length,
                n: e.participants.length,
              }),
            ),
          ),
        ),
        slots.length
          ? h(
              'ul',
              { class: 'grp-agenda-free' },
              slots.map((s) =>
                h(
                  'li',
                  { class: s.free.length === total ? 'is-all' : '' },
                  h(
                    'strong',
                    {},
                    `${F.time.format(new Date(s.start))}–${F.time.format(new Date(s.end))}`,
                  ),
                  ' ',
                  s.free.length === total
                    ? t('groups.allFree')
                    : t('groups.someFree', {
                        names: s.free.map((id) => memberName(c.g, id)).join(', '),
                      }),
                  c.g.canCreate
                    ? h(
                        'button',
                        {
                          type: 'button',
                          class: 'mn-link',
                          onclick: () =>
                            openEventEditor(null, {
                              start: new Date(s.start),
                              end: new Date(Math.min(s.end, s.start + 2 * 3_600_000)),
                              participants: s.free,
                            }),
                        },
                        t('groups.planHere'),
                      )
                    : null,
                ),
              ),
            )
          : h('p', { class: 'mn-muted' }, t('groups.noCommon')),
      );
    }),
  );
}

/** Six weeks: per day how many hours everyone included is free. */
function monthBoard(c) {
  const { h, t, addDays, sameDay } = C;
  const days = Array.from({ length: 42 }, (_, i) => addDays(c.range.from, i));
  const total = c.included.length;
  const maxHours = 8;
  return h(
    'div',
    { class: 'grp-month' },
    C.weekdays().map((w) => h('span', { class: 'grp-month-dow' }, w)),
    days.map((d) => {
      const next = +addDays(d, 1);
      const all = c.slots
        .filter((s) => s.free.length === total && total > 0 && s.start < next && s.end > +d)
        .reduce((sum, s) => sum + Math.min(s.end, next) - Math.max(s.start, +d), 0);
      const hours = Math.round((all / 3_600_000) * 2) / 2;
      const shared = c.g.events.some(
        (e) => eventOccurrences(e, { from: d, to: new Date(next) }).length,
      );
      return h(
        'button',
        {
          type: 'button',
          class: `grp-month-day${sameDay(d, new Date()) ? ' is-today' : ''}`,
          'aria-label': t('groups.monthDay', { day: C.F.dayLong.format(d), hours }),
          onclick: () => {
            G.mode = 'week';
            C.S.anchor = d;
            void C.reload();
          },
        },
        h('span', { class: 'grp-month-num' }, String(d.getDate())),
        h(
          'span',
          { class: 'grp-meter', 'aria-hidden': 'true' },
          h('span', { style: `transform:scaleX(${Math.min(hours / maxHours, 1)})` }),
        ),
        h('small', {}, hours ? t('groups.hoursFree', { hours }) : '–'),
        shared ? h('span', { class: 'grp-month-event', 'aria-hidden': 'true' }) : null,
      );
    }),
  );
}

// ---------- sheets ----------
function sheet(title, body, foot, opts = {}) {
  const { h, t, frag } = C;
  window.mnui.sheet.open(
    frag(
      h(
        'div',
        { class: 'mn-sheet-bar' },
        h(
          'button',
          { type: 'button', class: 'mn-btn mn-btn--ghost', 'data-mn-close': true },
          t('common.close'),
        ),
        h('h2', {}, title),
        h('span', {}),
      ),
      body,
      foot,
    ),
    { label: title, modal: true, ...opts },
  );
}

async function act(action, done, { close = true } = {}) {
  try {
    const mn = await C.ready;
    const result = await action(mn);
    if (close) window.mnui.sheet.close();
    if (done) C.toast(done);
    await loadGroups();
    return result;
  } catch (err) {
    C.toast(err?.message || C.t('error.generic'));
    return null;
  }
}

function openNewGroup() {
  const { h, t } = C;
  const name = h('input', { name: 'name', maxlength: 80, required: true, autocomplete: 'off' });
  const form = h(
    'form',
    {
      class: 'mn-form mn-sheet-body',
      onsubmit: async (e) => {
        e.preventDefault();
        const value = name.value.trim();
        if (!value) return name.focus();
        const made = await act((mn) => mn.calendarGroups.create(value), t('groups.created'));
        if (made?.id) {
          G.selected = made.id;
          await loadAvailability(true);
          openMembers();
        }
      },
    },
    h('p', { class: 'mn-note' }, t('groups.newNote')),
    h('label', { class: 'mn-field' }, t('groups.name'), name),
    h('button', { type: 'submit', class: 'mn-btn mn-btn--primary' }, t('groups.create')),
  );
  sheet(t('groups.new'), form, null);
  name.focus();
}

const ROLE_KEYS = {
  owner: 'groups.role.owner',
  coowner: 'groups.role.coowner',
  member: 'groups.role.member',
};

async function openMembers() {
  const { h, t, S } = C;
  const g = group();
  if (!g) return;
  const me = g.members.find((m) => m.userId === S.me);
  const iOwn = g.role === 'owner';
  const iManage = g.role === 'owner' || g.role === 'coowner';
  let people = [];
  try {
    const mn = await C.ready;
    people = iManage ? await mn.people() : [];
  } catch {
    people = [];
  }
  const candidates = people.filter((p) => !g.members.some((m) => m.userId === p.id));
  const body = h('div', { class: 'mn-sheet-body grp-members' });
  const row = (m) => {
    const mine = m.userId === S.me;
    const controls = [];
    if (iOwn && !mine) {
      const role = h(
        'select',
        { 'aria-label': t('groups.roleFor', { name: m.name }) },
        C.option('member', t('groups.role.member')),
        C.option('coowner', t('groups.role.coowner')),
        C.option('owner', t('groups.handOver')),
      );
      role.value = m.role;
      role.addEventListener('change', () => {
        if (role.value === 'owner' && !confirm(t('groups.handOverConfirm', { name: m.name }))) {
          role.value = m.role;
          return;
        }
        void act(
          (mn) => mn.calendarGroups.updateMember(g.id, m.userId, { role: role.value }),
          t('groups.saved'),
          {
            close: false,
          },
        ).then(() => openMembers());
      });
      controls.push(role);
    }
    if (iManage && m.role === 'member') {
      const box = h('input', { type: 'checkbox', checked: m.canCreate });
      box.addEventListener(
        'change',
        () =>
          void act(
            (mn) => mn.calendarGroups.updateMember(g.id, m.userId, { canCreate: box.checked }),
            t('groups.saved'),
            {
              close: false,
            },
          ),
      );
      controls.push(h('label', { class: 'grp-check' }, box, t('groups.mayCreate')));
    }
    const removable =
      !mine && (iOwn ? m.role !== 'owner' : g.role === 'coowner' && m.role === 'member');
    if (removable)
      controls.push(
        C.confirmButton(t('groups.remove'), t('groups.removeConfirm', { name: m.name }), () =>
          act((mn) => mn.calendarGroups.removeMember(g.id, m.userId), t('groups.removed'), {
            close: false,
          }).then(() => openMembers()),
        ),
      );
    return h(
      'div',
      { class: 'mn-row mn-row--text grp-member', 'data-cat': m.color },
      h('span', { class: 'grp-dot', 'aria-hidden': 'true' }, initials(m.name)),
      h(
        'span',
        { class: 'grp-member-text' },
        h('span', { class: 'mn-row-title' }, mine ? t('groups.you', { name: m.name }) : m.name),
        h(
          'span',
          { class: 'mn-row-sub' },
          t(ROLE_KEYS[m.role]),
          m.role === 'member' && !m.canCreate ? ` · ${t('groups.cannotCreate')}` : '',
        ),
      ),
      h('span', { class: 'grp-member-controls' }, controls),
    );
  };
  body.append(h('div', { class: 'mn-list' }, g.members.map(row)));
  if (iManage) {
    if (candidates.length) {
      const pick = h(
        'select',
        { 'aria-label': t('groups.addPerson') },
        C.option('', t('groups.choosePerson')),
        candidates.map((p) => C.option(p.id, p.name)),
      );
      body.append(
        h(
          'div',
          { class: 'grp-add' },
          h('label', { class: 'mn-field' }, t('groups.addPerson'), pick),
          h(
            'button',
            {
              type: 'button',
              class: 'mn-btn mn-btn--primary',
              onclick: () => {
                if (!pick.value) return pick.focus();
                void act((mn) => mn.calendarGroups.addMember(g.id, pick.value), t('groups.added'), {
                  close: false,
                }).then(() => openMembers());
              },
            },
            t('groups.add'),
          ),
        ),
      );
    } else body.append(h('p', { class: 'mn-note' }, t('groups.nobodyToAdd')));
  }
  // own colour
  if (me)
    body.append(
      h(
        'div',
        { class: 'mn-field' },
        h('span', {}, t('groups.myColour')),
        h(
          'div',
          { class: 'cal-swatches', role: 'group', 'aria-label': t('groups.myColour') },
          C.COLORS.map((col) =>
            h('button', {
              type: 'button',
              class: 'cal-swatch-btn',
              'data-cat': col,
              'aria-pressed': me.color === col ? 'true' : 'false',
              'aria-label': C.colorName(col),
              title: C.colorName(col),
              onclick: () =>
                void act(
                  (mn) => mn.calendarGroups.updateMember(g.id, S.me, { color: col }),
                  t('groups.saved'),
                  {
                    close: false,
                  },
                ).then(() => openMembers()),
            }),
          ),
        ),
      ),
    );
  // rename, leave or delete
  const foot = h('div', { class: 'mn-sheet-foot grp-foot' });
  if (iManage) {
    const name = h('input', { value: g.name, maxlength: 80, 'aria-label': t('groups.name') });
    body.append(
      h(
        'div',
        { class: 'grp-add' },
        h('label', { class: 'mn-field' }, t('groups.name'), name),
        h(
          'button',
          {
            type: 'button',
            class: 'mn-btn',
            onclick: () => {
              if (!name.value.trim()) return name.focus();
              void act(
                (mn) => mn.calendarGroups.rename(g.id, name.value.trim()),
                t('groups.saved'),
                { close: false },
              );
            },
          },
          t('groups.rename'),
        ),
      ),
    );
  }
  if (iOwn)
    foot.append(
      C.confirmButton(t('groups.delete'), t('groups.deleteConfirm'), () =>
        act((mn) => mn.calendarGroups.remove(g.id), t('groups.deleted')),
      ),
    );
  else
    foot.append(
      C.confirmButton(t('groups.leave'), t('groups.leaveConfirm'), () =>
        act((mn) => mn.calendarGroups.removeMember(g.id, S.me), t('groups.left')),
      ),
    );
  sheet(t('groups.membersOf', { name: g.name }), body, foot, { tall: true });
}

/** Which own sources the group sees: not, busy only, or with details. */
function openShares() {
  const { h, t, S } = C;
  const g = group();
  if (!g) return;
  const current = new Map(g.shares.map((s) => [s.source, s.detail ? 'detail' : 'busy']));
  const choice = new Map(current);
  // event and sport sources only: due dates, projects and bookings never count
  const counted = (s) => s.id.startsWith('col:') || /^app:[^:]+:(event|activity)$/.test(s.id);
  const sources = S.sources.filter(counted);
  const owned = (s) => {
    if (!s.id.startsWith('col:')) return true;
    const col = S.collections.find((c) => `col:${c.id}` === s.id);
    return col?.role === 'owner';
  };
  const body = h(
    'div',
    { class: 'mn-sheet-body grp-shares' },
    h('p', { class: 'mn-note' }, t('groups.shareNote')),
    sources.length
      ? h(
          'div',
          { class: 'mn-list' },
          sources.map((s) => {
            const select = h(
              'select',
              { 'aria-label': t('groups.shareFor', { name: s.name }) },
              C.option('', t('groups.share.none')),
              C.option('busy', t('groups.share.busy')),
              owned(s) ? C.option('detail', t('groups.share.detail')) : null,
            );
            select.value =
              current.get(s.id) === 'detail' && !owned(s) ? 'busy' : (current.get(s.id) ?? '');
            select.addEventListener('change', () => {
              if (select.value) choice.set(s.id, select.value);
              else choice.delete(s.id);
            });
            return h(
              'div',
              { class: 'mn-row mn-row--text grp-share', 'data-cat': s.color },
              h('span', { class: 'cal-src-box grp-share-dot', 'aria-hidden': 'true' }),
              h(
                'span',
                { class: 'grp-member-text' },
                h('span', { class: 'mn-row-title' }, s.name),
                owned(s) ? null : h('span', { class: 'mn-row-sub' }, t('groups.notYours')),
              ),
              select,
            );
          }),
        )
      : h('p', { class: 'mn-note' }, t('google.noSources')),
  );
  const foot = h(
    'div',
    { class: 'mn-sheet-foot' },
    h('span', { class: 'mn-grow' }),
    h(
      'button',
      {
        type: 'button',
        class: 'mn-btn mn-btn--primary',
        onclick: () =>
          void act(
            (mn) =>
              mn.calendarGroups.setShares(
                g.id,
                [...choice].map(([source, v]) => ({ source, detail: v === 'detail' })),
              ),
            t('groups.saved'),
          ),
      },
      C.t('common.save'),
    ),
  );
  sheet(t('groups.myShareIn', { name: g.name }), body, foot, { tall: true });
}

/** Available hours: one range per weekday (or none). */
function openHours() {
  const { h, t } = C;
  const saved = G.overview?.hours ?? [];
  const list = saved.length ? saved : DEFAULT_HOURS;
  const hm = (min) =>
    `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
  const toMin = (v) => {
    const [hh, mm] = v.split(':').map(Number);
    return hh * 60 + mm;
  };
  const rows = [0, 1, 2, 3, 4, 5, 6].map((wd) => {
    const r = list.find((x) => x.weekday === wd);
    const on = h('input', { type: 'checkbox', checked: Boolean(r) });
    const from = h('input', {
      type: 'time',
      step: 900,
      value: hm(r?.start ?? 17 * 60),
      'aria-label': t('groups.hoursFrom'),
    });
    const to = h('input', {
      type: 'time',
      step: 900,
      value: r?.end === 1440 ? '23:59' : hm(r?.end ?? 22 * 60),
      'aria-label': t('groups.hoursTo'),
    });
    const sync = () => {
      from.disabled = !on.checked;
      to.disabled = !on.checked;
    };
    on.addEventListener('change', sync);
    sync();
    return {
      wd,
      on,
      from,
      to,
      el: h(
        'div',
        { class: 'grp-hours-row' },
        h('label', { class: 'grp-check' }, on, t(`weekdayLong.${(wd + 1) % 7}`)),
        from,
        h('span', { 'aria-hidden': 'true' }, '–'),
        to,
      ),
    };
  });
  const error = h('p', { class: 'mn-error', role: 'alert', hidden: true });
  const body = h(
    'div',
    { class: 'mn-sheet-body' },
    h('p', { class: 'mn-note' }, t('groups.hoursNote')),
    rows.map((r) => r.el),
    error,
  );
  const foot = h(
    'div',
    { class: 'mn-sheet-foot' },
    h('span', { class: 'mn-grow' }),
    h(
      'button',
      {
        type: 'button',
        class: 'mn-btn mn-btn--primary',
        onclick: () => {
          const hours = [];
          for (const r of rows) {
            if (!r.on.checked) continue;
            const start = toMin(r.from.value);
            const endRaw = toMin(r.to.value);
            const end = endRaw >= 23 * 60 + 59 ? 1440 : endRaw;
            if (!(end > start)) {
              error.textContent = t('groups.hoursInvalid');
              error.hidden = false;
              r.to.focus();
              return;
            }
            hours.push({ weekday: r.wd, start, end });
          }
          const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin';
          void act((mn) => mn.calendarGroups.setHours(hours, tz), t('groups.saved')).then(() =>
            loadAvailability(true),
          );
        },
      },
      t('common.save'),
    ),
  );
  sheet(t('groups.myHours'), body, foot, { tall: true });
}

/** Find a time: duration and people, then the next slots where all of them are free. */
function openFind() {
  const { h, t, F, S } = C;
  const g = group();
  if (!g) return;
  const duration = h(
    'select',
    { 'aria-label': t('groups.duration') },
    [30, 60, 90, 120, 180, 240].map((m) => C.option(String(m), t('groups.minutes', { n: m }))),
  );
  duration.value = '120';
  const chosen = new Set(g.members.map((m) => m.userId).filter((id) => !G.excluded.has(id)));
  const people = h(
    'div',
    { class: 'mn-checks' },
    g.members.map((m) => {
      const box = h('input', { type: 'checkbox', checked: chosen.has(m.userId) });
      box.addEventListener('change', () => {
        if (box.checked) chosen.add(m.userId);
        else chosen.delete(m.userId);
        void search();
      });
      return h('label', {}, box, m.name);
    }),
  );
  const results = h('div', { class: 'grp-slots', 'aria-live': 'polite' });
  let token = 0;
  const search = async () => {
    const mine = ++token;
    results.replaceChildren(h('span', { class: 'mn-sk cal-sk' }));
    const from = new Date(Math.max(Date.now(), +C.startOfWeek(S.anchor)));
    const to = new Date(+from + 14 * DAY);
    try {
      const mn = await C.ready;
      const avail = await mn.calendarGroups.availability(g.id, from, to);
      if (mine !== token) return;
      const range = { from, to };
      const shared = eventBlocks(g.events, range);
      const who = avail.members
        .filter((m) => chosen.has(m.userId))
        .map((m) => {
          const blocks = [...busyOf(m.records, range).blocks, ...(shared.get(m.userId) ?? [])];
          return { id: m.userId, free: freeOf(m.hours, blocks, range) };
        });
      const slots = findSlots(who, {
        from,
        to,
        durationMin: Number(duration.value),
        stepMin: 30,
        limit: 8,
      });
      results.replaceChildren(
        slots.length
          ? h(
              'div',
              { class: 'mn-list' },
              slots.map((s) =>
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'mn-row',
                    onclick: () =>
                      openEventEditor(null, {
                        start: s.start,
                        end: s.end,
                        participants: [...chosen],
                      }),
                  },
                  h('span', { class: 'mn-row-title' }, C.F.dayLong.format(s.start)),
                  h(
                    'span',
                    { class: 'mn-row-sub' },
                    `${F.time.format(s.start)}–${F.time.format(s.end)}`,
                  ),
                ),
              ),
            )
          : h('p', { class: 'mn-note' }, t('groups.noSlots')),
      );
    } catch (err) {
      if (mine === token)
        results.replaceChildren(h('p', { class: 'mn-error' }, err?.message || t('groups.errLoad')));
    }
  };
  duration.addEventListener('change', () => void search());
  const body = h(
    'div',
    { class: 'mn-sheet-body' },
    h('p', { class: 'mn-note' }, t('groups.findNote')),
    h('label', { class: 'mn-field' }, t('groups.duration'), duration),
    h('fieldset', {}, h('legend', {}, t('groups.who')), people),
    results,
  );
  sheet(t('groups.find'), body, null, { tall: true });
  void search();
}

const ruleFor = (freq, start) => {
  if (!freq) return null;
  if (freq === 'BIWEEKLY')
    return buildRule({ freq: 'WEEKLY', interval: 2, byday: [{ n: 0, wd: start.getDay() }] });
  return buildRule({
    freq,
    interval: 1,
    byday: freq === 'WEEKLY' ? [{ n: 0, wd: start.getDay() }] : [],
  });
};
const freqOf = (rrule) => {
  const r = parseRule(rrule);
  if (!r) return '';
  if (r.freq === 'WEEKLY' && r.interval === 2) return 'BIWEEKLY';
  return r.interval === 1 && !r.count && !r.until ? r.freq : 'KEEP';
};

/** Creates or changes a shared event with its participants. */
function openEventEditor(event, prefill = {}) {
  const { h, t, S, addDays } = C;
  const g = group();
  if (!g) return;
  const start0 = event ? new Date(event.startsAt) : (prefill.start ?? C.nextHalfHour());
  const end0 = event ? new Date(event.endsAt) : (prefill.end ?? new Date(+start0 + 2 * 3_600_000));
  const title = h('input', {
    required: true,
    maxlength: 200,
    autocomplete: 'off',
    value: event?.title ?? '',
  });
  const allDay = h('input', { type: 'checkbox', checked: Boolean(event?.allDay) });
  const sd = h('input', { type: 'date', required: true, value: dateInput(start0) });
  const st = h('input', {
    type: 'time',
    step: 300,
    value: timeInput(start0),
    'aria-label': t('editor.startTime'),
  });
  const ed = h('input', {
    type: 'date',
    value: dateInput(event?.allDay ? addDays(end0, -1) : end0),
  });
  const et = h('input', {
    type: 'time',
    step: 300,
    value: timeInput(end0),
    'aria-label': t('editor.endTime'),
  });
  const keep = event?.rrule && freqOf(event.rrule) === 'KEEP';
  const freq = h(
    'select',
    { 'aria-label': t('fact.repeat') },
    C.option('', t('repeat.never')),
    C.option('DAILY', t('repeat.daily')),
    C.option('WEEKLY', t('repeat.weekly')),
    C.option('BIWEEKLY', t('groups.biweekly')),
    C.option('MONTHLY', t('repeat.monthly')),
    keep ? C.option('KEEP', describeRule(parseRule(event.rrule), t, C.loc())) : null,
  );
  freq.value = event?.rrule ? freqOf(event.rrule) : '';
  const place = h('input', { maxlength: 300, autocomplete: 'off', value: event?.place ?? '' });
  const description = h('textarea', { rows: 3, maxlength: 10000 }, event?.description ?? '');
  const going = new Set(
    event
      ? event.participants.map((p) => p.userId)
      : (prefill.participants ?? g.members.map((m) => m.userId)),
  );
  going.add(event?.createdBy ?? S.me);
  const status = new Map((event?.participants ?? []).map((p) => [p.userId, p.status]));
  const who = h(
    'div',
    { class: 'mn-checks' },
    g.members.map((m) => {
      const creator = m.userId === (event?.createdBy ?? S.me);
      const box = h('input', { type: 'checkbox', checked: going.has(m.userId), disabled: creator });
      box.addEventListener('change', () => {
        if (box.checked) going.add(m.userId);
        else going.delete(m.userId);
      });
      const st0 = status.get(m.userId);
      return h(
        'label',
        { 'data-cat': m.color },
        box,
        h(
          'span',
          {},
          m.name,
          st0
            ? h('small', {}, t(`groups.status.${st0}`))
            : creator
              ? h('small', {}, t('groups.organiser'))
              : null,
        ),
      );
    }),
  );
  const startTimeLabel = h('label', { class: 'mn-field' }, t('editor.time'), st);
  const endTimeLabel = h('label', { class: 'mn-field' }, t('editor.time'), et);
  const syncAllDay = () => {
    startTimeLabel.hidden = allDay.checked;
    endTimeLabel.hidden = allDay.checked;
  };
  allDay.addEventListener('change', syncAllDay);
  syncAllDay();
  const error = h('p', { class: 'mn-error', role: 'alert', hidden: true });
  const fail = (message, field) => {
    error.textContent = message;
    error.hidden = false;
    field?.focus();
  };
  const form = h(
    'form',
    { class: 'mn-form mn-sheet-body', novalidate: true },
    h('label', { class: 'mn-field' }, t('editor.title'), title),
    h('div', { class: 'mn-checks' }, h('label', {}, allDay, t('event.allDay'))),
    h(
      'div',
      { class: 'mn-grid-2' },
      h('label', { class: 'mn-field' }, t('editor.start'), sd),
      startTimeLabel,
    ),
    h(
      'div',
      { class: 'mn-grid-2' },
      h('label', { class: 'mn-field' }, t('editor.end'), ed),
      endTimeLabel,
    ),
    h('label', { class: 'mn-field' }, t('fact.repeat'), freq),
    h('label', { class: 'mn-field' }, t('fact.place'), place),
    h('label', { class: 'mn-field' }, t('fact.description'), description),
    h(
      'fieldset',
      {},
      h('legend', {}, t('groups.participants')),
      h('p', { class: 'mn-note' }, t('groups.participantsNote')),
      who,
    ),
    error,
  );
  let saving = false;
  const save = async () => {
    if (saving) return;
    const text = title.value.trim();
    if (!text) return fail(t('editor.errTitle'), title);
    let s;
    let e;
    if (allDay.checked) {
      s = fromInputs(sd.value);
      const last = fromInputs(ed.value || sd.value);
      e = last ? addDays(last, 1) : null;
    } else {
      s = fromInputs(sd.value, st.value);
      e = fromInputs(ed.value || sd.value, et.value || st.value);
    }
    if (!s) return fail(t('editor.errStart'), sd);
    if (!e || e < s) return fail(t('editor.errEnd'), ed);
    const rrule = freq.value === 'KEEP' ? event.rrule : ruleFor(freq.value, s);
    saving = true;
    const saved = await act(
      (mn) =>
        mn.calendarGroups.saveEvent(
          g.id,
          {
            title: text,
            startsAt: s.toISOString(),
            endsAt: e.toISOString(),
            allDay: allDay.checked,
            rrule,
            exdates: rrule && rrule === event?.rrule ? (event.exdates ?? []) : [],
            place: place.value.trim() || null,
            description: description.value.trim() || null,
            participants: [...going],
          },
          event?.id,
        ),
      t(event ? 'groups.eventSaved' : 'groups.eventCreated'),
    );
    saving = false;
    if (saved) {
      await C.reload();
      C.syncSoon();
    }
  };
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void save();
  });
  const foot = h(
    'div',
    { class: 'mn-sheet-foot' },
    h('span', { class: 'mn-grow' }),
    h(
      'button',
      { type: 'button', class: 'mn-btn mn-btn--primary', onclick: () => void save() },
      t(event ? 'common.save' : 'groups.invite'),
    ),
  );
  sheet(t(event ? 'groups.editEvent' : 'groups.plan'), form, foot, { tall: true });
  title.focus();
}

/** A shared event: when, where, who answered what; answer, change or delete it. */
export function openEventDetail(event) {
  const { h, t, S } = C;
  const g = G.overview?.groups.find((x) => x.events.some((e) => e.id === event.id)) ?? group();
  if (!g) return;
  const mine = event.participants.find((p) => p.userId === S.me);
  const canEdit = g.role === 'owner' || g.role === 'coowner' || event.createdBy === S.me;
  const facts = [[t('groups.group'), g.name]];
  if (event.place) facts.push([t('fact.place'), event.place]);
  if (event.rrule) facts.push([t('fact.repeat'), describeRule(parseRule(event.rrule), t, C.loc())]);
  if (event.createdBy) facts.push([t('groups.organiser'), memberName(g, event.createdBy)]);
  if (event.description) facts.push([t('fact.description'), event.description]);
  const statusIcon = { accepted: () => C.icon('check'), pending: () => '?', declined: () => '–' };
  const body = h(
    'div',
    { class: 'mn-sheet-body cal-detail' },
    h('h2', { class: 'mn-sheet-title' }, event.title),
    h('p', { class: 'cal-detail-when' }, whenOf(event.startsAt, event.endsAt, event.allDay)),
    h(
      'dl',
      { class: 'mn-facts' },
      facts.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))),
    ),
    h('h3', { class: 'cal-sheet-h' }, t('groups.participants')),
    h(
      'ul',
      { class: 'grp-going' },
      event.participants.map((p) => {
        const m = g.members.find((x) => x.userId === p.userId);
        return h(
          'li',
          { 'data-cat': m?.color ?? 'gray', class: `is-${p.status}` },
          h('span', { class: 'grp-dot', 'aria-hidden': 'true' }, initials(m?.name ?? '?')),
          h('span', {}, m?.name ?? '—'),
          h(
            'span',
            { class: 'grp-going-status' },
            h('span', { 'aria-hidden': 'true' }, statusIcon[p.status]()),
            ' ',
            t(`groups.status.${p.status}`),
          ),
        );
      }),
    ),
  );
  const foot = h('div', { class: 'mn-sheet-foot' });
  if (canEdit)
    foot.append(
      C.confirmButton(C.t('common.delete'), C.t('common.deleteConfirm'), () =>
        act((mn) => mn.calendarGroups.deleteEvent(g.id, event.id), t('groups.eventDeleted')).then(
          async () => {
            await C.reload();
            C.syncSoon();
          },
        ),
      ),
    );
  foot.append(h('span', { class: 'mn-grow' }));
  if (mine && event.createdBy !== S.me) {
    if (mine.status !== 'declined')
      foot.append(
        h(
          'button',
          {
            type: 'button',
            class: 'mn-btn',
            onclick: () => {
              window.mnui.sheet.close();
              void rsvp(event.id, 'declined');
            },
          },
          t('groups.decline'),
        ),
      );
    if (mine.status !== 'accepted')
      foot.append(
        h(
          'button',
          {
            type: 'button',
            class: 'mn-btn mn-btn--primary',
            onclick: () => {
              window.mnui.sheet.close();
              void rsvp(event.id, 'accepted');
            },
          },
          t('groups.accept'),
        ),
      );
  }
  if (canEdit)
    foot.append(
      h(
        'button',
        {
          type: 'button',
          class: 'mn-btn',
          onclick: () => {
            G.selected = g.id;
            openEventEditor(event);
          },
        },
        C.t('common.edit'),
      ),
    );
  sheet(event.title, body, foot);
}

/** From a copy in the calendar: the shared event, once the groups are loaded. */
export async function openSharedEvent(eventId) {
  if (!G.overview) await loadGroups();
  const g = G.overview?.groups.find((x) => x.events.some((e) => e.id === eventId));
  const e = g?.events.find((x) => x.id === eventId);
  if (!e) return C.toast(C.t('error.gone'));
  openEventDetail(e);
}

/** Group name of a shared event (for the copy's detail view). */
export const groupNameOf = (eventId) =>
  G.overview?.groups.find((x) => x.events.some((e) => e.id === eventId))?.name ?? null;
