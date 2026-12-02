# ADR 0034: Group calendars in the Kalender

- Status: accepted
- Date: 2026-12-02

## Context

Shared calendars (collections with members, ADR 0002) show everyone every event. People who plan
together want something else: see where their free time overlaps without showing each other their
whole calendar, and plan events with some of them that land in a participant's calendar only once
they accept. The data needed comes from several sources per person (own events, other apps such as
the Sportplaner, Google and Apple calendars) and changes while the Kalender is closed.

## Decision

- **Groups** (`platform.kal_groups`, `kal_members`) have an owner, co-owners and members, each with a
  colour of the kit palette (the next unused one when added; everyone picks their own later):
  - the owner names co-owners, hands the group over, deletes it;
  - owner and co-owners add members, remove members who are not co-owners, and switch "may create
    events" per member;
  - members share their availability, answer invitations, create events when allowed, leave.

  New members may create events until switched off. The roles are enforced in the SQL functions,
  not only in the UI.
- **Sharing**: per group, each member chooses which of their Kalender sources the group sees, busy
  only or with details (`kal_shares`). A record carries title and place only when its member shows
  the source with details and owns it (created it, in a calendar they own); sources they do not own
  (a family calendar, someone else's Google calendar) are busy only, whatever the client sends.
- **Busy rule**: timed entries are busy unless marked free (`data.busy = false`) or cancelled;
  all-day entries (birthdays, holidays) are not busy unless marked "ganztägig belegt"
  (`data.busy = true`) but show as a marker on their day. Only events and sport sessions count.
- **Available hours** per person (`kal_hours`, default Mon–Fri 17–22, Sat–Sun 9–22): free means
  inside them and not busy.
- **Fresh on request**: `GET /kalender/groups/:id/availability` gathers every member's shared records
  for at most six weeks on each request (no published copies that go stale). The Kalender expands
  series in the viewer's time zone with its own `rrule.js` (the Worker runs in UTC, where wall-clock
  series would drift across daylight saving) and computes overlap and "Termin finden" in `busy.js`.
- **Shared events** (`kal_events`, `kal_participants`): participants are members, the creator always
  takes part. Others are invited; accepting writes a copy into the participant's "Meine Termine"
  (`data.group_event`, source key `group:<id>`), which reaches Google or Apple like any own event.
  Changes to the event update every accepted copy; declining, leaving or removal deletes the copy.
  Copies are read-only in the Kalender ("Absagen" declines) and edits made in Google or Apple are
  restored (`gcal_editable` is false for them). A series is accepted as a whole.
- **Where**: like the calendar sync, these tables sit in `platform` with RLS on and no user grants;
  the API (`/kalender/*`, Kalender origin and `has_grant`) is the only way in, because availability
  must read other people's records and copies must be written into their calendars, which no
  per-app RLS policy (ADR 0022 app tables) could express safely.

## Consequences

- Others see a member as free wherever that member shares nothing; the group view says so until
  they choose what to share.
- Availability costs one database call per view and period; series are expanded in the browser.
- Members are limited to 50 per group, and colours repeat after seven people (lanes also show
  initials, so colour is never the only cue).
- Invitations show as a badge on the "Gruppen" tab; there is no push notification for them yet.
