# Kalender

One calendar for everything on MiniNode: your own and shared calendars plus every record with a
date from other apps (sport sessions, due contracts, tasks), mixed and coloured as you like.

## Data

Nothing app-specific: the calendar works only on suite records (ADR 0002, `mn.suite`).

- **Own events** are records of type `event` in collections of the family `kalender`: the
  personal "Meine Termine" plus any shared calendars (members as viewer or editor).
- **Other apps** show up read-only, grouped as "App · Type" (e.g. "Sportplaner · Sporteinheit").
  The admin decides in Verwaltung → Gemeinsame Daten which types the calendar may read
  (`suite.uses` in `mininode.json`). Bookings (`transaction`) start hidden.
- **Pictures:** a record may carry a tiny inline picture in `data.image` (event and activity types; the Sportplaner
  sends its cover photo at about 80 px). `items.js` `imageOf` accepts only `data:image/jpeg|png|webp;base64,…`. The list
  view and the day view (entries longer than an hour; on the left, one grid hour tall) show it; a switch inside each view turns it on or off
  (`prefs.images.list` / `prefs.images.day`).
- **Preferences** (visible sources, colours, default calendar) live in `mn.kv` under `prefs`. An app's colour for all
  its sources is `prefs.appColors[app]` (a source's own saved colour wins).

## Map (`map.js`, `route.js`)

Events with a place as pins (Leaflet from `/vendor`), for a day, a week or seven weeks: a single entry with a picture is
its own pin (picture with an outline in the colour of its source), otherwise a numbered pin like in the list; entries at
the same address or within 38 px at the current zoom become one pin with their count and a list in its popup
(`clusterPixels` in `route.js`, drawn again at every zoom). Places without
coordinates are looked up with Nominatim (one request per second, cached in `mn.kv` under `geo`); the editor's
"Ort prüfen" stores the point on the record (`lat`, `lon`). Layer, way of travelling, buffer and start point live in
`prefs.map`. Addresses and routes come from Geoapify (`apis` → `geoapify`, one shared key under Verwaltung → API-Schlüssel);
without a key, or when it fails, the free services are used: Nominatim and `routing.openstreetmap.de` (car, bike, foot),
both through the platform proxy; `route.js` holds the pure parts (legs of a day, judging the time between two
appointments) and is covered by `test/route.test.js`. Shortcut: O.

## Features

- Month, week, day, list (six weeks) and **map** views; mini month and source list on wide screens.
- Events with all-day flag, place, description, link, colour and status (tentative, cancelled).
- Repeating events (daily to yearly, interval, weekdays, count or end date). Changes and deletes
  ask for "Nur dieser Termin", "Dieser und alle folgenden" or "Alle Termine der Serie".
- Drag to move or resize (mouse and pen) in week and day views, drag between days in the month.
- Reminders via `mn.push`: the next occurrence is scheduled on save and on every start.
- Search by title, ICS import (4 at a time, source key `ics:<UID>` so re-imports update) and export.
- Google Kalender (button in the header, ADR 0010): chosen calendars and app sources appear in
  a Google calendar "MiniNode"; your Google calendars appear here. Changes go both ways; the API
  syncs every five minutes, when the app opens and after each change.
- Apple Kalender (button in the header when the server offers it, ADR 0033): the same as Google, with
  an iCloud calendar "MiniNode"; connected under Dein Konto with an app-specific password.
- **Gruppen** (tab, ADR 0034): groups of MiniNode people. Each member chooses per source what the
  group sees (busy only or with details), sets their available hours once, and sees a lane per member
  in their colour with the common free time shaded (week), a list per day (phones), six weeks of
  common free hours, and "Termin finden". Shared events invite members; an accepted one is copied
  into "Meine Termine" (`data.group_event`), read-only here, "Absagen" removes it. The server
  (`/kalender/*`, `mn.calendarGroups`) gathers availability fresh per request and enforces roles and
  privacy; series are expanded here (`busy.js`). Events have a busy switch (`data.busy`): all-day
  "Ganztägig belegt", timed "In Gruppen als frei zeigen".
- Shortcuts: T today, J/N next, K/P back, M/W/D/L/O/G views, C new event, / search.

## Files

| File | Content |
|---|---|
| `app.js` | UI: views, detail, editor, calendars, search, import and export |
| `items.js` | records → sources and calendar items (occurrences in a range) |
| `edit.js` | series edits (shift, end before, exclude), reminder times, form values |
| `rrule.js` | RRULE subset with EXDATE, German descriptions |
| `ics.js` | iCalendar import and export |
| `layout.js` | lanes for overlapping events, week and month grids |
| `groups.js` | Gruppen view: groups, sharing, hours, members, find a time, shared events, invitations |
| `busy.js` | busy rule, available windows, free time, overlap, slot search (group calendars) |

## Develop

```bash
pnpm --filter @mininode-hosted/kalender test   # logic (Europe/Berlin)
pnpm mininode dev hosted/kalender --port 8799    # behind the local gate
pnpm e2e kalender                                # end to end
```

Reminders for a series are refreshed when the app is opened; a series reminded only on closed
devices fires for its next occurrence and then waits for the next start.

## Languages

German and English (`i18n/de.json`, `i18n/en.json`, declared under `i18n` in `mininode.json`). The person's choice in Konto → Sprache applies; an unknown key falls back to German. New texts need a key in both files; `pnpm mininode doctor hosted/kalender` checks them (ADR 0017). Month and weekday names, the repeat summary (`describeRule(rule, t, locale)`) and all texts follow the language; `test/rrule.test.js` checks both.
