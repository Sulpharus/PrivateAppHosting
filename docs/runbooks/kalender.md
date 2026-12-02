# Kalender: Google and Apple sync, group calendars

The Kalender (`hosted/kalender`) shows your own and shared calendars plus every dated record of
other apps (ADR 0002). Its Google (ADR 0010) and Apple (ADR 0033) syncs run in the API Worker, and
so do its group calendars (ADR 0034).

## After the first deploy

1. The deploy registers what the Kalender asks for (`suite.uses` in its `mininode.json`).
   Approve it under **Verwaltung → Gemeinsame Daten**: events with "Löschen", the other types
   with "Lesen". Without approval the Kalender shows nothing and cannot save.
2. Approve the Sportplaner (`activity`, "Bearbeiten") and the Haushalt (`contract`,
   "Bearbeiten") on the same page. They then write planned sessions and the payments of fixed
   costs, which appear in the Kalender as sources "Sportplaner · Sporteinheit" and
   "Haushalt · Vertrag". Each app writes when it is opened next.

## Google Calendar

Prerequisites: the API has `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_TOKEN_KEY`
(ADR 0004), and the API Worker's second cron trigger (`2-59/5 * * * *` in
`apps/api/wrangler.jsonc`) is deployed.

Owner checklist (once):

1. Google Cloud console: OAuth consent screen *External*, publishing status **In production** (in
   *Testing* Google expires refresh tokens after seven days and the sync stops every week; the
   "unverified app" warning is expected for up to 100 accounts). Scopes and redirect as in
   `setup-cloudflare.md` (section 9, Google); enable the Gmail and Calendar APIs.
2. GitHub → environment `production` → secrets `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
   `GOOGLE_TOKEN_KEY` (`openssl rand -base64 32`, keep a copy). Run *Deploy*; its log no longer says
   "skipping Google sign-in".
3. Verwaltung → Gemeinsame Daten: the Kalender's requests approved (see above).
4. Each person: Dein Konto → Google → Verbinden, then "Freigeben" (calendar scope); in the Kalender
   "Google Kalender" → switch on, choose sources, Save. Within a minute "MiniNode" appears in Google
   Calendar.

1. Each person connects Google under **Dein Konto** in the portal, with full Calendar access.
2. In the Kalender: **Google Kalender** (header) → switch on, choose what appears in Google.
   The sync creates the Google calendar "MiniNode" and brings the Google calendars in.
3. It runs every five minutes, when the Kalender opens and after each change.

## When something is off

| Symptom | Check |
|---|---|
| "Verbinde zuerst dein Google-Konto" / "Zugriff" | Reconnect Google under Dein Konto (the grant lacks the calendar scope or was revoked). |
| Status "Fehler" for a while | API logs: `gcal_sync_failed` names the reason; failed runs retry after an hour. |
| Sync slow on a big calendar | `gcal_sync_paused` in the logs is normal: runs continue page by page (Workers Free budget). |
| An event from Google is missing | API logs: `gcal_apply_failed` lists events the data schema refused. |
| A Google calendar should not come in | Switch it off in the Google Kalender sheet; its events go to the bin, nothing changes in Google. |

Switching the sync off (or disconnecting Google) leaves "MiniNode" in Google as it is and
removes the Google calendars from MiniNode.

## Apple Calendar (iCloud)

Prerequisite: `VAULT_KEY` on the API (it seals the app-specific passwords, ADR 0033); nothing else
to set up. The same cron trigger runs it, taking turns with Google when both have someone due.

1. Each person makes an app-specific password at account.apple.com (Sign-In and Security →
   App-Specific Passwords) and enters it with their Apple ID under Dein Konto → Apple Kalender.
   The API checks it at `caldav.icloud.com` before storing it.
2. In the Kalender: **Apple Kalender** (header) → switch on, choose what appears in iCloud and which
   iCloud calendars come in. The sync creates the iCloud calendar "MiniNode".

| Symptom | Check |
|---|---|
| "Apple hat die Anmeldung abgelehnt" when connecting | wrong Apple ID or not an app-specific password |
| Status "Apple hat das Passwort abgelehnt" | password revoked or Apple ID password changed: connect again under Dein Konto (retries wait an hour) |
| Status "Fehler" | API logs: `acal_sync_failed`; `acal_sync_paused` is normal for big calendars |
| An iCloud event is missing | API logs: `acal_apply_failed` lists what the data schema refused |
| A changed occurrence of a series | appears as an exclusion of the series plus its own event, as for Google; changing it here writes it back inside its series |

Disconnecting deletes the password and switches the sync off; "MiniNode" stays in iCloud.

## Group calendars

No setup: the tab "Gruppen" works for everyone who may use the Kalender. What happens where:

- Roles and privacy are enforced in `platform.kal_*` functions (pgTAP `110_kalender_groups`). A
  member's record carries title and place only if the source is shared "mit Details" and the member
  owns the record; otherwise only its times.
- Availability is read per request (`GET /kalender/groups/:id/availability`, at most 42 days, no
  caching); the browser expands series and computes the overlap (`busy.js`).
- Accepting an invitation writes a copy into the person's "Meine Termine" (`data.group_event`,
  source key `group:<event id>`); it reaches Google/Apple when that calendar is synced. Edits in
  Google/Apple are restored; deleting the group, the event, declining or being removed deletes it.

| Symptom | Check |
|---|---|
| Someone is always free | they share nothing in that group (banner "Du teilst … noch nichts" on their side) |
| "Das darfst du in dieser Gruppe nicht." | the role does not allow it (only owner/co-owners add, only the owner names co-owners) |
| A shared event is not in someone's calendar | they have not accepted yet (invitation badge on "Gruppen") |
