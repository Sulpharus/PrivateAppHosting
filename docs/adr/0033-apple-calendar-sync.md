# ADR 0033: Apple (iCloud) Calendar sync for the Kalender

- Status: accepted
- Date: 2026-12-02

## Context

The Kalender syncs both ways with Google (ADR 0010). People with an iPhone want the same with
Apple's calendar: chosen MiniNode dates on their phone, their iCloud calendars in MiniNode, changes
going both ways. iCloud has no REST API and no OAuth for calendars; the only way in for a server is
CalDAV (RFC 4791) at `caldav.icloud.com` with the Apple ID and an **app-specific password** (made at
account.apple.com, revocable, never the real password). A subscribed ICS feed would need no password
but only works one way and refreshes slowly.

## Decision

**The same engine as Google, with a CalDAV adapter.** `apps/api/src/lib/calsync.ts` holds what both
share (subrequest budget, run lock, status, the Kalender-only check); `routes/gcal.ts` and
`routes/acal.ts` are the two providers.

- **Tables**: the `gcal_*` tables and functions gained a `provider` (`google` | `apple`), part of
  every key, so a record can be linked to both. Every function takes a trailing
  `p_provider default 'google'`, so the running API kept working while the migration deployed (the
  tables only held Google rows). `platform.caldav_accounts` keeps the Apple ID, the discovered
  calendar home and the password, sealed with AES-GCM under `VAULT_KEY` (ADR 0006; it exists on
  every installation, so Apple needs no secret of its own) and the user id as associated data. RLS
  on, no grants to users.
- **Connect** under *Dein Konto* (portal origin only): the API discovers principal and calendar home
  (PROPFIND, following the partition redirect by hand, since fetch drops `Authorization` on a
  cross-origin redirect) before storing anything; a refusal is "Apple hat die Anmeldung abgelehnt".
  Disconnecting deletes the password and switches the sync off.
- **Push**: chosen sources go to an iCloud calendar "MiniNode" (MKCALENDAR). New resources are
  `<record id>.ics` with UID `<record id>@mininode` and `X-MININODE-ID`, created with
  `If-None-Match: *`, changed with `If-Match`.
- **Pull**: each event calendar (not reminder lists) becomes a collection of the family `kalender`,
  read-only ones with a viewer membership; records carry `source_app = 'apple'`. Changes come with
  `sync-collection` (RFC 6578) and `calendar-multiget` in batches of 40; a forgotten sync token
  starts a full listing, which also tells which resources are gone.
- **Series**: iCloud keeps a series and its changed occurrences (RECURRENCE-ID) in one resource. The
  series is linked as `href`, a changed occurrence as `href#<local occurrence key>`; as for Google it
  becomes an exclusion of the series plus a single event. Every write fetches the resource first and
  replaces only what the record owns (times, title, place, description, status, TRANSP, RRULE,
  EXDATE, alarms of own events); the UID, the other occurrences and unknown properties stay.
  Deleting a changed occurrence here cancels that date in iCloud; a deleted resource takes its
  occurrences along.
- **Busy**: `TRANSP` (and Google's `transparency`) map to the event's `busy` flag, which the
  services now own like status and description.
- **Runs**: the cron trigger `2-59/5` runs one provider per invocation (each keeps the whole
  subrequest budget); when both have someone due they take turns. The Kalender asks for a sync when
  opened and after changes, as for Google.

## Consequences

- The person makes an app-specific password once; Apple revokes it when the Apple ID password
  changes. The sync then shows "Apple hat das Passwort abgelehnt" and waits an hour between tries.
- iCloud can only be reached while Apple's CalDAV servers accept app-specific passwords; the code
  has no other path. Other CalDAV servers would mostly work but are not supported or tested.
- Records pulled from Google can be pushed into iCloud's "MiniNode" and the other way round; a
  provider's own calendars never go back into its "MiniNode".
- `VAULT_KEY` now also protects Apple passwords: losing it means reconnecting Apple.
