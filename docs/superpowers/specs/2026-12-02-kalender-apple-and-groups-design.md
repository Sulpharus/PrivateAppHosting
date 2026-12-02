# Kalender: finish Google sync, Apple (iCloud) sync, group calendars

- Date: 2026-12-02
- Status: draft for owner approval

## Intent

The Kalender (`hosted/kalender`) is meant to be the one calendar for everything. Three gaps remain:

1. **Google Calendar sync** (ADR 0010) is written but has never run in production. It has to be
   verified end to end and any real gaps fixed. The owner then gets an exact list of what is
   left for them to do (secrets, OAuth consent screen, deploy, connect).
2. **Apple Calendar** (iCloud) should sync both ways exactly like Google. You choose which
   MiniNode sources go to Apple, and which iCloud calendars come into MiniNode.
3. **Group calendars**: a new section where MiniNode users plan together. Each member has their own
   colour and chooses which of their own sources the group sees. The view makes it obvious where
   free time overlaps. Members create shared events with chosen participants, and an event reaches
   a participant's own calendar only after they accept it.

Why: the owner and the people they invite want to coordinate dates without sending messages back
and forth, and want those dates on their phones, Android or iPhone.

## Goals

- Google: a verified, working sync, plus an owner checklist.
- Apple: two-way sync with the same controls and guarantees as Google (ADR 0010 semantics).
- Groups: availability overlay, overlap highlighting, "find a time", shared events with
  invitations and RSVP, roles as below.
- Accepted shared events land in the participant's own calendar, so they also reach Google/Apple
  when that calendar is synced.

## Non-goals

- Inviting people outside MiniNode, and sending e-mail invitations.
- Syncing Google/Apple attendees or RSVP state. Participants live only in MiniNode.
- Other CalDAV servers (Nextcloud, Fastmail). The CalDAV client should not rule them out, but only
  iCloud is supported and tested.
- Replacing the existing shared calendars (collections with members). They stay as they are.

## Anti-goals (a failure even if it technically works)

- Group members seeing more of someone's calendar than that person chose to share. Privacy is the
  hard line: "only busy" must never leak a title, place, description or source.
- An overlap view that claims someone is free when they are not (stale data). This is why busy
  times are computed on request on the server (approach A).
- The Apple password, or any token, reaching the browser, logs or the repo.
- Group events silently appearing in someone's calendar without acceptance.

## Constraints

- Workers Free: 50 subrequests per invocation (ADR 0010 budget model applies to CalDAV as well).
- RLS is the security boundary (CLAUDE.md, ADR 0002); app tables use `platform.secure_table`
  and functions check `platform.app_access('kalender')`. No grants to `anon`.
- Lists are tables (ADR 0022).
- Kalender is plain ESM JavaScript without a build step. The API is TypeScript strict.
- UI rules from CLAUDE.md: kit tokens, light/dark, 44 px targets, AA contrast, focus styles,
  no gradients. German first, English i18n.
- Wiki/ADR/STATUS updates in the same commits (CLAUDE.md "Knowledge").
- Expand/contract for migrations. pgTAP for every new rule. `pnpm check` before every commit.

## Approaches considered

**Busy times for the group view** (the main choice):

- **A. Server computes on request (chosen by the owner).** An API route reads each member's
  shared sources with the service role, expands repeating events, and returns only what each member
  allowed (busy blocks or details). Always current, including Sportplaner, Haushalt and
  Google/Apple changes made while the Kalender was closed. Cost: the record→item mapping and RRULE
  expansion must run in the Worker as well as in the Kalender.
- B. Each Kalender publishes its busy blocks into a group table when opened. Simpler, but stale
  for people who rarely open the Kalender. Rejected because untrustworthy overlaps defeat the
  feature.

**Apple sync:**

- **CalDAV with an app-specific password (chosen).** iCloud has no REST API or OAuth for
  calendars. This is the only route to two-way sync.
- An ICS subscription feed was rejected: it only works one way, and Apple refreshes it slowly.

**Group data:**

- **New `app_kalender` tables (chosen).** Groups need co-owners, a per-member "may create events"
  switch, per-source visibility and RSVP state. Suite collections only have owner/editor/viewer,
  so they don't fit.
- Reusing `platform.collections` for groups was rejected because the role model doesn't match.

## Design

### 1. Google: finish

The builder audits `apps/api/src/{lib,routes}/gcal.ts`, the migration
`20260930124131_google_calendar_sync.sql`, the Kalender's Google sheet, the cron in
`apps/api/wrangler.jsonc`, the deploy workflow's handling of the three secrets, and the existing
unit and integration tests. They fix real defects found, add missing tests, and confirm that the
deploy wires the secrets when present. Known owner items so far:

- Create the OAuth client and the consent screen (External, **publishing status "In production"**).
  In "Testing", Google expires refresh tokens after 7 days and the sync would stop weekly.
- Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_TOKEN_KEY` to the GitHub environment
  `production`, then deploy.
- Connect Google under *Dein Konto*, approve Kalender grants, switch on in the Kalender.

The output is a checklist in the final report, in STATUS and in the wiki (`google.md`, startup guide).

### 2. Apple (iCloud) two-way sync — new ADR 0033

Same model as ADR 0010, with CalDAV in place of the Google REST API:

- **Connect** under *Dein Konto* (portal) with your Apple ID e-mail and an app-specific password,
  with a short guide to appleid.apple.com. The API checks them (PROPFIND for
  `current-user-principal` on `caldav.icloud.com`, then calendar-home-set, with the redirect to the
  user's partition host). It stores them sealed with the existing `seal()` (AES-GCM, key
  `GOOGLE_TOKEN_KEY` renamed or a new `CALDAV_TOKEN_KEY`: builder's call, documented) and keeps
  only the e-mail visible. Disconnecting deletes them and switches the sync off.
- **Push**: the chosen sources are mirrored into an iCloud calendar "MiniNode" created with
  MKCALENDAR. Events are iCalendar (VEVENT, RRULE, EXDATE) with the record id in a private
  property (`X-MININODE-ID`) and the UID derived from the record id. Conflicts work as in Google:
  ETag plus `synced_version`, and `If-Match` on PUT.
- **Pull**: each iCloud calendar (VEVENT-capable, not reminders/tasks) becomes a collection of the
  family `kalender`, with sources switchable one by one. Changes come via `sync-collection` REPORT
  (RFC 6578) with a stored sync token, falling back to a ctag plus etag diff if iCloud refuses.
- **Recurrence**: overridden occurrences (RECURRENCE-ID) become an exclusion plus a single event, as
  ADR 0010 does for Google.
- **Engine**: the cron, budget, locking, status and backoff logic is shared with Google. Wherever
  it doesn't distort the code, the builder extracts a provider-neutral sync core with a Google and
  a CalDAV adapter. Tables: either generalise `gcal_*` with a `provider` column (expand/contract)
  or add parallel `caldav_*` tables. Builder's call; the ADR records which and why.
- **Kalender UI**: the header gets "Apple Kalender" next to "Google Kalender", in the same sheet
  design: status, last sync, sources to push, iCloud calendars to pull.
- **Risk to verify first** (spike): Workers `fetch` with PROPFIND/REPORT/MKCALENDAR against
  iCloud, the auth redirect to `pXX-caldav.icloud.com`, and sync-collection support. If one of these
  fails, stop and report before building on it.
- iCloud's XML is parsed with a small, tested parser (no DOM in Workers). The iCalendar mapping
  reuses `hosted/kalender/ics.js` logic where possible (see Shared logic).

### 3. Group calendars

**Concepts**

- A **group** (UI name "Gruppenkalender") has a name, an owner and members. Each member has a
  colour that is unique within the group, picked automatically from the kit palette and changeable
  by the member.
- **Roles**:
  - **Owner**: everything. Names and removes co-owners, sets each member's "may create events",
    deletes the group.
  - **Co-owner**: adds members, removes members who are not co-owners, sets "may create events".
  - **Member**: sees the group, chooses what they share, RSVPs to invitations, leaves the group.
  - "May create events" is a per-member switch. Owner and co-owners always may.
- Members are added from `mn.people()` (ADR 0008). Joining needs no acceptance, but each member
  shares nothing until they switch sources on. Builder's call, so empty groups don't leak.

**Sharing your availability**

- Per group, each member toggles their Kalender sources (the same source ids as the Kalender:
  `col:<id>`, `app:<slug>:<type>`, Google/Apple pulled calendars). For each source they pick
  **"nur belegt"** (default) or **"mit Details"**.
- Each member sets **available hours** once (not per group): per weekday, one or more ranges.
  Default: Mon–Fri 17:00–22:00, Sat–Sun 09:00–22:00, Europe/Berlin. Free = inside your available
  hours and not busy.

**Busy computation (approach A)**

- `GET /kalender/groups/:id/availability?from&to` on the API Worker. It checks the Kalender origin,
  `has_grant('kalender')` and group membership, and limits the range to 6 weeks.
- For each member, it reads only the records of that member's shared sources, honouring what that
  member may read (collection membership plus Kalender's app type grants). It expands recurrence
  and returns per member:
  - `busy: [{start, end, allDay}]` for "nur belegt";
  - `{start, end, allDay, title, place}` for "mit Details". Nothing else, no description, no
    source name.
  - Their available hours.
- **What counts as busy** (owner's decision): only entries with a start and end time. That means
  own appointments, Sportplaner sessions, Aether Notes meetups, and Google/iCloud events not marked
  "free" (Google `transparency: transparent`, iCalendar `TRANSP:TRANSPARENT`).
  - Cancelled events and pending invitations are not busy. Pending invitations show hatched in
    the member's own view.
  - All-day events (birthdays, vacations, holidays) do **not** block time. They are still shown in
    the group view as an all-day strip at the top of the day, in the member's colour: with the title
    for "mit Details" sources, and as an untitled "ganztägig" marker for "nur belegt" sources.
  - An event can carry an "ganztägig belegt" switch (`data.busy_all_day`) for things like a
    vacation. Such an event blocks the whole day.
  - Due dates, multi-week projects, contracts and transactions never block time and are not
    shown in groups.
- **Sources you don't own** (owner's decision): you may share any calendar you can read. Sources you
  don't own (a family calendar, a pulled calendar owned by someone else, other people's events in
  a shared collection) are forced to "nur belegt" on the server, whatever the client sends. A
  third party's titles and places never reach the group.
- The member's own data in the response is complete. Others get only what they allowed.
- Must stay within the subrequest budget: one or two SQL calls (an RPC returning the rows for all
  members) and no per-member fetches.

**Shared logic (one source of truth)**

- `rrule.js`, the record→item mapping in `items.js`, and the iCalendar helpers in `ics.js` move
  into a new workspace package (e.g. `packages/calendar`, ESM with JSDoc types and `// @ts-check`,
  or TS emitting JS). The Kalender keeps loading them without a build step (vendored copy via the
  existing vendor mechanism, or deploy-time copy). Builder's call; tests stay green and are not
  duplicated.

**Group view (Kalender)**

- A new navigation entry "Gruppen" lists your groups and pending invitations (with a count badge).
  Opening a group shows:
  - **Week view (default)**: one column per day. Within each day, every member gets a thin lane in
    their colour showing busy blocks (solid) and detail events (labelled). Behind the lanes, an
    **overlap band** shades the time where everyone selected is free. The shade gets stronger with
    more people free: a single-hue ramp, darkest = all free, no gradient fill per block. A legend
    lists members with their colour, with a toggle to include or exclude each from the overlap.
  - **Month view**: per day, a small bar of free-overlap hours (for picking a day quickly).
  - **"Termin finden"**: duration plus the chosen people, then the next free slots where all of
    them are available, as a list. Tapping one opens "new shared event" prefilled.
  - Shared events appear in the group view with participants and their RSVP status (attending
    ✓ / pending / declined, shown as text and icon, not by colour alone).
- Text sketch (week, one day):

  ```
  Di 8.12.   ░░ = alle frei
  17:00 ┃Anna██┃Ben  ┃Cem  ┃ ░░░░
  18:00 ┃Anna██┃Ben██┃Cem  ┃
  19:00 ┃      ┃     ┃     ┃ ░░░░  ← all three free
  20:00 ┃      ┃Ben"Kino"┃ ┃
  ```

**Shared events and invitations**

- A shared event belongs to the group. It has title, time (including all-day and recurrence via
  RRULE), place, description, creator and participants. The creator is a participant, attending.
  Only members with "may create events" create them. The creator, owner and co-owners edit or
  delete them.
- Participants are chosen from the group's members. Each gets an invitation with status `pending`.
  They open it in the Kalender (Gruppen → invitation, plus an in-app notice), then **accept** or
  **decline**.
- **Accept**: a SECURITY DEFINER function creates a copy as a suite `event` record in the
  participant's personal Kalender collection, linked to the shared event (link table or
  `data.group_event`). The participant shows "Attending" in the group. Because it is an ordinary
  record, it syncs to Google/Apple if "Meine Termine" is pushed.
- **Changes** to the shared event update every accepted copy, in the same transaction, through the
  function that edits the shared event or a trigger. If the time changes, statuses stay as they
  are. The builder may add a "changed" marker.
- **Read-only copies** (my call, owner did not object):
  - Copies carry `data.group_event` and are not editable in the Kalender UI. Opening one shows the
    shared event; editing it there is possible only for the creator, owner or co-owners.
  - `platform.gcal_editable` (and the CalDAV equivalent) return false for them, so edits or deletes
    made in Google or Apple are restored on the next sync, like other apps' records in ADR 0010.
  - Deleting the copy in the Kalender counts as **declining**.
- **Recurring shared events** (my call): accept or decline applies to the whole series. Moving or
  cancelling one occurrence (EXDATE plus a single event, as in the Kalender) keeps everyone's
  status and updates the accepted copies.
- **Decline** or **leave** after accepting removes the copy. Deleting the shared event deletes all
  copies. When a member is removed from the group, their pending invitations go and their accepted
  copies are removed.
- Push notification on invitation if the participant has push (ADR 0005); otherwise only the badge.
  Builder's call whether this phase includes push.

**Data (app schema `app_kalender`, new `hosted/kalender/db/`)**

Tables (sketch, builder finalises):

- `groups` (id, name, owner_id, created_at)
- `group_members` (group_id, user_id, role `owner|coowner|member`, can_create, color)
- `member_hours` (user_id, weekday, start, end, tz)
- `group_shares` (group_id, user_id, source, detail boolean)
- `group_events` (id, group_id, created_by, title, starts_at, ends_at, all_day, rrule, exdates,
  place, description, updated_at)
- `group_event_participants` (event_id, user_id, status `pending|accepted|declined`,
  record_id of the copy)

All with RLS through `secure_table`/functions that check `app_access('kalender')` plus membership.
Role rules are enforced in SQL functions, not just in the UI. pgTAP covers each role rule and the
privacy rule ("nur belegt" never returns a title).

## What the owner decided

- Three parts in this order: Google, then Apple, then groups.
- Apple through CalDAV with an app-specific password, stored encrypted, connected under Dein Konto.
- Per-source visibility (busy only / with details), default busy only.
- Invitations need acceptance. Only then the event lands in your calendar and you show as
  "Attending".
- Roles: owner, co-owners (add members, remove non-co-owners), owner decides who may create events.
- Free time = personal available hours minus busy. Overlap view plus "find a time".
- Busy times computed on the server on request (approach A).
- Busy = timed entries only. All-day events such as birthdays still show in the group view.
- Calendars you don't own can be shared, but only as "busy only".
- Testing: the builder tests locally and against mocks, and checks CalDAV basics against iCloud
  without credentials where possible. The owner runs the real Google and Apple checks after deploy,
  following a checklist. The Apple spike therefore covers Worker `fetch` with custom methods and
  unauthenticated iCloud responses. The full Apple flow is verified by the owner.

## Left to the builder

Marked above as "builder's call":

- Table layout for CalDAV state (generalise or parallel).
- Encryption key naming.
- How shared logic is packaged.
- Whether push notifications for invitations ship now.
- Exact colours and visual details, within the UI rules.
- Group join without acceptance.
- How co-owners interact with the "may create" switch: they may set it (confirmed with the owner).

## Built differently than drafted (recorded in ADR 0033 and 0034)

- **Group data** lives in `platform.kal_*` (service role, behind `/kalender/*`), not `app_kalender`:
  availability reads other people's records and accepting writes into their calendars, which only
  the API can do safely.
- **Series are expanded in the Kalender**, not the Worker: the Worker runs in UTC and `rrule.js`
  keeps wall-clock times in the runtime's zone. The server still gathers and filters everything
  fresh per request (approach A's point), so no shared code package was needed.
- **Apple passwords are sealed with `VAULT_KEY`** (present on every installation), not a new key.
- **`gcal_*` generalised with a `provider` column** (the tables held only Google rows), one engine.
- **New members may create events** until the owner or a co-owner switches it off.
- **No push notification for invitations** yet: a badge on the "Gruppen" tab.
