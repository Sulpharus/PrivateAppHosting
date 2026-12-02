# Kalender: Google finish, Apple sync, group calendars — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Verify and finish the Google Calendar sync, add two-way iCloud sync over CalDAV with the
same engine, and add group calendars with availability overlap and shared events with RSVP.

**Architecture:** The sync engine in the API Worker (ADR 0010) becomes provider-neutral. The
`gcal_*` tables gain a `provider` column (`google` | `apple`), and a CalDAV adapter sits beside the
Google one. Group calendars follow the same pattern as the sync: `platform.kal_*` tables with RLS on
and no user grants. All access goes through `/kalender/groups` on the API, which checks the
Kalender origin and `has_grant`. A pure `hosted/kalender/busy.js` module is shared by the Kalender
and the Worker. It turns records into busy blocks and all-day markers.

**Tech Stack:** Cloudflare Workers (Hono, zod), Supabase Postgres (plpgsql, pgTAP), plain-ESM
Kalender with the MiniNode UI kit, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-02-kalender-apple-and-groups-design.md`

## Global Constraints

- TypeScript strict, ESM, no `any`, no non-null assertions. zod at every route boundary.
- New platform tables: RLS enabled, revoke all from `public, anon, authenticated`, grant to
  `service_role` only (the `gcal_*` pattern). Every function is `security definer` with
  `set search_path = ''`, and execute is granted only to `service_role`.
- Subrequest budget: 50 per invocation. Every CalDAV or DB call goes through `Budget.take()`.
- Secrets: the Apple app-specific password is sealed with `seal(GOOGLE_TOKEN_KEY…)` under the same
  key. The env var is reused and documented as the calendar token key. It is never returned,
  logged or committed.
- "nur belegt" responses carry only `{start, end, allDay}`. Sources the member doesn't own are
  always "nur belegt" on the server.
- Busy rule: timed entries are busy unless `data.busy === false` or `data.status === 'cancelled'`.
  All-day entries are not busy unless `data.busy === true`. Only types `event` and `activity` count.
  Tasks, reminders, projects, contracts and transactions never count and are not shown in groups.
- UI: kit tokens only, light/dark, 44 px targets, `:focus-visible`, dialogs trap focus and close
  on Escape, `transform`/`opacity` animations only, honour reduced motion, no gradients, no
  emoji. German default plus English i18n keys.
- Every user-visible change updates `docs/wiki/` (article, `neuigkeiten.md`, `startup-guide.md`
  where it is a first step, `fehlerbehebung.md`). New ADRs 0033 (Apple) and 0034 (groups) are
  named in a wiki article.
- `pnpm check` before every commit. `pnpm db:test` after SQL changes. Conventional Commits.

## Review Focus

1. A group member removed while an invitation is pending or accepted: their invitation row and
   copy must disappear, and their availability must stop being returned
   (pgTAP `kal_remove_member_cleans_up`).
2. A record in a family calendar shared "mit Details" by a member who isn't its collection
   owner: the API must return it without title or place (integration test
   `forces busy-only for sources the member does not own`).
3. iCloud returning a calendar resource with a master VEVENT plus RECURRENCE-ID overrides: the
   master gets exdates and each override becomes a single event (ical unit test
   `overrides become exclusions plus singles`).
4. Two members editing the same shared event, or a participant deleting their copy: deleting it
   in the Kalender declines; editing it in Google or Apple is restored on the next sync
   (`gcal_editable` false for copies, pgTAP).
5. The Apple password is wrong or later revoked (401 from iCloud): connect fails with a clear
   message, and the sync shows `apple_auth_invalid` without retrying every 5 minutes
   (integration test).

---

### Task 1: Google audit and fixes

**Files:** `apps/api/src/{lib,routes}/gcal.ts`, `apps/api/src/lib/gcal.test.ts`,
`supabase/tests/99_gcal_sync.test.sql`, `hosted/kalender/app.js` (Google sheet),
`docs/wiki/google.md`, `docs/runbooks/kalender.md`, `docs/runbooks/setup-cloudflare.md`.

- [ ] Run `pnpm --filter @mininode/api test`, the gcal integration test against the local stack,
      and `pnpm db:test`. Record the results.
- [ ] Map Google `transparency: "transparent"` to `data.busy = false` (and back on push).
      Unit test: `eventFields maps transparency to busy`.
- [ ] Read the Kalender's Google sheet and the portal Google section for broken paths, and fix
      what is wrong.
- [ ] Owner checklist: consent screen "In production" (refresh tokens expire after 7 days in
      Testing), three secrets, deploy, connect, Kalender grants. Put it in the runbook, the wiki
      and STATUS.
- [ ] Commit `fix(kalender): …` / `docs: …`.

### Task 2: Provider-neutral sync tables (migration)

**Files:** Create `supabase/migrations/20261202090000_calendar_sync_providers.sql`, test
`supabase/tests/109_calendar_providers.test.sql`.

**Produces:**
- Column `provider text not null default 'google' check (provider in ('google','apple'))` on
  `gcal_sync` (PK `(user_id, provider)`), `gcal_calendars` (PK `(user_id, provider, google_id)`)
  and `gcal_links` (PK `(user_id, provider, record_id)`, unique
  `(user_id, provider, google_calendar_id, google_event_id)`).
- Every `gcal_*` function takes a trailing `p_provider text default 'google'`, so old calls keep
  working. The functions are dropped and recreated with the same names.
- `platform.caldav_accounts (user_id pk, email text, password_enc text, principal_url text,
  home_url text, created_at)`, service role only.
- `gcal_editable` returns false when `p_record.data ? 'group_event'`.
- The event schema gains `group_event` (uuid string pattern).
- Tests: existing `99_gcal_sync` still passes. New: a record is linked to google and apple
  independently, `gcal_due` per provider, `caldav_accounts` is not readable by `authenticated`.

### Task 3: iCalendar mapping (`apps/api/src/lib/ical.ts`)

**Produces:**
- `parseCalendar(text: string): VEvent[]`
- `toApplyItems(href: string, etag: string, ics: string, tz: string, now?: Date): ApplyItem[]`
  (master `event_id = href`; override `event_id = href + '#' + recurrenceKey`, `master_event_id = href`)
- `recordToIcs(r: PlanRecord, opts: { own: boolean; mirrored: boolean }): string`
  (UID `<record id>@mininode`, `X-MININODE-ID`, `TRANSP` from `data.busy`, STATUS, RRULE/EXDATE)

**Tests** (`ical.test.ts`):
- `parses timed, all-day and TZID events`
- `overrides become exclusions plus singles`
- `cancelled override becomes exdate only`
- `round-trips a record with recurrence and exdates`
- `escapes commas, semicolons and newlines`
- `folds lines at 75 octets`

### Task 4: CalDAV client (`apps/api/src/lib/caldav.ts`)

**Produces:**
- `davXml(text): XmlNode`, a tiny namespace-aware parser.
- `class CalDav { constructor(email, password, take: () => void, fetcher = fetch) }` with
  `discover(): {principal, home}`, `calendars(home)`, `syncCollection(url, token)`,
  `multiget(url, hrefs)`, `put(href, ics, etag|null)`, `remove(href, etag?)`,
  `mkcalendar(home, name)`.
- `CalDavError` with codes `apple_auth_invalid`, `apple_error`.

**Tests** (`caldav.test.ts`, with a fake fetcher): discovery follows the partition redirect,
sync-collection returns changed and removed hrefs, a 401 maps to `apple_auth_invalid`,
`put` sends `If-None-Match: *` when creating and `If-Match` when updating.

### Task 5: Apple sync engine and routes

**Files:** Modify `apps/api/src/routes/gcal.ts` (extract `Budget`, `SyncError`, `kalenderOnly`
into `apps/api/src/lib/calsync.ts`). Create `apps/api/src/routes/acal.ts`. Wire `index.ts` (route
`/apple`, cron alternates providers). Integration test `apps/api/src/acal.integration.test.ts`
with an in-memory CalDAV server.

**Routes:**
- `POST /apple` `{email, password}` (portal origin): validate with `discover()`, then seal and store.
- `DELETE /apple`: delete the account and disable the sync.
- `GET|PUT /apple/calendar` and `POST /apple/calendar/sync`: same shapes as Google.

The cron syncs the most overdue user of each provider per run.

### Task 6: Apple UI

**Files:** portal account page (Apple section, next to Google), Kalender header "Apple Kalender"
sheet (reuse the Google sheet with a provider parameter), i18n de/en, tests for portal section.

### Task 7: Group tables and functions

**Files:** `supabase/migrations/20261202090100_kalender_groups.sql`,
`supabase/tests/110_kalender_groups.test.sql`.

**Tables:** `kal_groups`, `kal_members (role owner|coowner|member, can_create, color)`,
`kal_hours (user_id, weekday 0-6, start_min, end_min)`, `kal_shares (group_id, user_id, source,
detail)`, `kal_events (… rrule, exdates, place, description, all_day)`,
`kal_participants (event_id, user_id, status pending|accepted|declined, record_id)`.

**Functions** (service role; take `p_actor uuid`, enforce roles, raise `forbidden`):
`kal_create_group`, `kal_add_member`, `kal_remove_member`, `kal_set_role`, `kal_set_can_create`,
`kal_set_color`, `kal_leave`, `kal_delete_group`, `kal_set_shares`, `kal_set_hours`,
`kal_save_event` (create/update, syncs accepted copies), `kal_delete_event`, `kal_rsvp`,
`kal_overview(p_actor)`, `kal_availability_rows(p_actor, p_group, p_from, p_to)`.

**pgTAP:** each role rule, `kal_remove_member_cleans_up`, copies get `data.group_event`, an update
propagates to copies, decline removes the copy, and `kal_availability_rows` never returns a title
for busy-only or non-owned sources.

### Task 8: `busy.js`

**Produces:** `busyBlocks(records, { from, to, tz }) → { busy: Block[], allDay: Marker[] }`
following the busy rule. It uses `occurrences` from `rrule.js`. `freeOverlap(members, hours, from,
to, stepMin=15)` returns per-slot free counts, and `findSlots(...)` returns the next N slots where
all chosen people are free. A `busy.d.ts` gives the API its types. Tests in
`hosted/kalender/test/busy.test.js`.

### Task 9: Groups API

`apps/api/src/routes/groups.ts` mounted at `/kalender/groups` (Kalender origin plus has_grant):
`GET /` overview, `POST /` create, `PATCH /:id`, `DELETE /:id`, member routes, shares, hours,
events, rsvp, and `GET /:id/availability?from&to` (≤ 42 days), which calls
`kal_availability_rows` and `busyBlocks`. Integration test covering privacy and roles.

### Task 10: Groups UI in the Kalender

New view "Gruppen" (tab and badge): group list with invitations, group page with week overlap
lanes, a month bar, "Termin finden", members sheet (roles, may create, colour), "Was ich teile"
sheet, available-hours sheet, and the shared event editor with participants and RSVP. Copies are
read-only, and deleting a copy declines.

### Task 11: Docs and review

ADR 0033 and 0034, the wiki (`kalender` article, `google.md`, a new `apple-kalender` section,
`neuigkeiten.md`, startup guide), `docs/runbooks/kalender.md`, STATUS, the Kalender README, and
`pnpm kb`. Then the reviewer subagent, fixes, push.
