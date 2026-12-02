---
title: Google, Apple und Kalender-Sync
category: daten
order: 30
summary: Mit Google anmelden, Gmail und Kalender in Apps, und der Sync des Kalenders mit Google und Apple
---

## Mit Google anmelden (optional)

**Stand 02.12.2026:** Der Code ist fertig und geprüft (Anmelden, Gmail und Kalender in Apps, Kalender-Sync in beide Richtungen, auch
frei/belegt). `GOOGLE_CLIENT_ID` und `GOOGLE_CLIENT_SECRET` sind eingetragen; der Deploy entfernt Leerzeichen und Zeilenumbrüche aus
beiden und prüft ihr Format, bevor er Google einschaltet. Der Kalender-Sync braucht zusätzlich `GOOGLE_TOKEN_KEY` (siehe unten).
Solange Google aus ist, zeigt *Dein Konto* dem Admin eine Karte mit den Schritten; alle anderen sehen keinen Google-Bereich.

Für den Zustimmungsbildschirm (*Branding*) gibt es: Logo `https://{{domain}}/logo-120.png` (120 × 120 px), Startseite `https://{{domain}}/`,
Datenschutzerklärung `https://{{domain}}/datenschutz`, Nutzungsbedingungen `https://{{domain}}/nutzungsbedingungen` (Dateien in
`apps/portal/public/`; Betreiber und Kontakt stehen darin).

Einrichten in der Google-Cloud-Konsole (OAuth-Zustimmungsbildschirm, Veröffentlichungsstatus **In production**, nicht *Testing*: im
Testmodus verfällt Googles Zugang nach sieben Tagen und der Kalender-Sync bricht jede Woche ab; Gmail- und Calendar-API
aktivieren, OAuth-Client mit Rückleitung `https://<supabase>/auth/v1/callback`), danach `GOOGLE_CLIENT_ID` und `GOOGLE_CLIENT_SECRET` als
GitHub-Geheimnisse; der nächste Deploy schaltet den Anbieter ein. Anleitung: Runbook `setup-cloudflare.md` (section 9, Google). Nicht zur Prüfung einreichen: die
Warnung „Google hat diese App nicht überprüft“ ist hier normal (bis 100 Konten).

Neue Konten entstehen nicht über Google: die Google-Adresse muss zu einem eingeladenen Konto passen, oder die Person verbindet Google unter
*Dein Konto*.

## Gmail und Kalender in Apps (ADR 0004)

- Eine **Einwilligung** im Portal (Anmelden, „Verbinden“ oder „Freigeben“) fragt Gmail- und Kalender-Bereiche ab, mit Dauerzugriff.
- Das Portal gibt das Token an die API, die es mit `GOOGLE_TOKEN_KEY` verschlüsselt in `platform.google_grants` ablegt (nur die API kann es lesen).
- Eine App **deklariert** im Manifest `"google": { "gmail": "read", "calendar": "write" }`. `mn.google.fetch(url)` holt über die API ein
  kurzlebiges Token, das nur diese Bereiche erlaubt; geprüft werden Adresse der App, Freigabe, Manifest und zweiter Faktor.
- Dazu kommt `"drive": "file"` (Google Drive, ADR 0023): die App sieht **nur Dateien, die sie selbst angelegt hat**, nie dein ganzes Drive; sie legt
  einen Ordner an, lädt hinein und teilt ihn über Drives eigene Freigabe. Bereits verbundene Konten müssen Google einmal neu verbinden
  (*Dein Konto*), weil der Drive-Bereich neu ist.
- Der Browser ruft Google dann **direkt** auf; das Gate erlaubt die Google-Adressen nur Apps mit `google`-Block.
- *Dein Konto → Zugriff entziehen* widerruft das Token bei Google und löscht den Eintrag.
- **`GOOGLE_TOKEN_KEY` aufbewahren:** ohne ihn sind die gespeicherten Verbindungen unlesbar ([Geheimnisse](wiki:geheimnisse)).

## Kalender-Sync (ADR 0010)

Voraussetzungen: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_TOKEN_KEY` (32 zufällige Bytes als Base64: `openssl rand -base64 32`, **nicht** `-hex`) und der zweite Cron-Trigger der API (`2-59/5 * * * *` in
`apps/api/wrangler.jsonc`).

1. Jede Person verbindet Google unter *Dein Konto* mit vollem Kalenderzugriff.
2. Im Kalender: **Google Kalender** (Kopfzeile) einschalten und wählen, was nach Google soll. Der Sync legt in Google den Kalender „MiniNode“
   an und holt Google-Kalender herein. Er läuft alle fünf Minuten, beim Öffnen und nach jeder Änderung.

| Symptom | Prüfen |
| --- | --- |
| „Verbinde zuerst dein Google-Konto“, obwohl Google verbunden ist | Das Google-*Konto* ist verbunden, aber die *Freigabe* für Gmail und Kalender fehlt. *Dein Konto → Google* zeigt dann „Noch nicht freigegeben“: **Freigeben** tippen. Wer vor dem Deploy vom 02.12., 16:17 freigegeben hat, wiederholt das am besten: bis dahin fehlten der API die Google-Zugangsdaten, und sie hat die Freigabe vermutlich abgelehnt, ohne dass es angezeigt wurde. Scheitert sie, nennt *Dein Konto* seit dem 02.12. den Grund |
| *Dein Konto*: „Die Freigabe … wurde nicht gespeichert: Unerwarteter Fehler. (internal)“ oder „GOOGLE_TOKEN_KEY ist kein gültiger Schlüssel“ | `GOOGLE_TOKEN_KEY` hat das falsche Format (z. B. mit `openssl rand -hex 32` erzeugt: 48 statt 32 Bytes). Neu erzeugen mit `openssl rand -base64 32`, in der GitHub-Umgebung `production` ersetzen, Deploy starten, dann **Freigeben**. Gespeichert war mit dem falschen Schlüssel nichts, es geht also nichts verloren. Der Deploy meldet ein falsches Format seit 02.12. selbst |
| „Zugriff“ fehlt | Google unter *Dein Konto* neu freigeben (Bereich fehlt oder Widerruf) |
| Status „Fehler“ | Unter der Meldung steht „Grund: …“ mit der Antwort von Google; dieselbe Zeile im API-Log `gcal_sync_failed`; es wird nach einer Stunde wiederholt |
| Sync langsam bei großem Kalender | `gcal_sync_paused` ist normal: es geht seitenweise weiter |
| Ein Google-Termin fehlt | API-Logs: `gcal_apply_failed` |
| Ein Google-Kalender soll nicht herein | im Google-Kalender-Blatt ausschalten; seine Termine gehen in den Papierkorb, bei Google ändert sich nichts |

Ausschalten lässt „MiniNode“ in Google stehen und entfernt die Google-Kalender aus MiniNode.

Frei oder belegt („Verfügbarkeit“ in Google) reist mit: ein Termin, der in Google als *frei* steht, ist im Kalender „als frei gezeigt“ und
zählt in [Gruppenkalendern](wiki:gemeinsame-daten) nicht als belegt.

## Keine Schleifen zwischen Google, iCloud und MiniNode

Seit 02.12. gilt, vom Server erzwungen (nicht nur in der Auswahl):

- Was aus Google kommt, geht nie nach iCloud, und was aus iCloud kommt, nie nach Google. Das gilt für hereingeholte Kalender und für
  Termine, die im Kalender „MiniNode“ des einen Dienstes angelegt wurden: sie bleiben bei diesem Dienst. Wurde früher etwas hinübergespiegelt,
  entfernt der nächste Abgleich es auf der anderen Seite.
- Was MiniNode nach Google oder iCloud schickt, trägt die Nummer des Termins (bei Google eine private Eigenschaft, in iCloud `X-MININODE-ID`
  und die UID `…@mininode`). Taucht es dort wieder auf (im „MiniNode“-Kalender oder in einem anderen Kalender, in den es kopiert wurde),
  erkennt der Abgleich es und holt keinen zweiten Termin. Wird es dort aus „MiniNode“ in einen anderen Kalender *verschoben*, verschwindet
  es aus MiniNode und kommt über den anderen Kalender herein.
- Grenzen: Eine Kopie, bei der der Dienst die Nummer nicht übernimmt, oder ein Abo per Internetadresse („Aus URL“) wird nicht erkannt.
  Doppelte Termine, die vor dem 02.12. schon entstanden sind, bitte von Hand löschen.
- Verschiebst du in MiniNode selbst einen Termin aus einem Google-Kalender in einen eigenen Kalender, ist er ab dann ein MiniNode-Termin
  und kann auch nach iCloud gehen.

## Apple Kalender (ADR 0033)

Der Kalender gleicht genauso mit dem Kalender von iPhone, iPad und Mac (iCloud) ab, in beide Richtungen. Apple bietet dafür nur CalDAV mit
einem **app-spezifischen Passwort**; dein Apple-Passwort sieht MiniNode nie.

1. Auf [account.apple.com](https://account.apple.com/account/manage) unter *Anmelden und Sicherheit → App-spezifische Passwörter* ein
   Passwort erzeugen (Name z. B. „MiniNode“). Es sieht aus wie `abcd-efgh-ijkl-mnop`.
2. Im Portal unter *Dein Konto → Apple Kalender* Apple-ID und dieses Passwort eintragen. MiniNode prüft es sofort bei iCloud und speichert
   es verschlüsselt (mit `VAULT_KEY`, [Geheimnisse](wiki:geheimnisse)); nur die API kann es lesen.
3. Im Kalender: **Apple Kalender** (Kopfzeile) einschalten und wählen, was nach iCloud soll und welche iCloud-Kalender herein sollen. Der
   Sync legt in iCloud den Kalender „MiniNode“ an. Er läuft alle fünf Minuten (abwechselnd mit Google), beim Öffnen und nach Änderungen.

Gibt es in iCloud schon einen Kalender „MiniNode“ (z. B. von Hand angelegt), nimmt der Abgleich ihn als Ziel; er erscheint dann nicht mehr
zusätzlich unter „Aus iCloud zeigen“, seine Termine kommen über das Ziel herein.

Eine Einrichtung durch den Admin braucht es nicht: Der Schalter erscheint, sobald `VAULT_KEY` gesetzt ist (wie für API-Schlüssel).
Wiederholungen mit einzeln verschobenen Terminen bleiben in iCloud erhalten; MiniNode ändert nur, was zum Termin gehört.

| Symptom | Prüfen |
| --- | --- |
| „Apple hat die Anmeldung abgelehnt“ beim Verbinden | Apple-ID (E-Mail) und das **app-spezifische** Passwort prüfen, nicht das Apple-Passwort |
| Status „Apple hat das Passwort abgelehnt“ | Das Passwort wurde widerrufen oder das Apple-Passwort geändert: unter *Dein Konto* neu verbinden |
| Status „Fehler“ | Unter der Meldung steht „Grund: …“ mit der Antwort von iCloud (seit 02.12.); dieselbe Zeile steht im API-Log `acal_sync_failed` |
| „Grund: Invalid HTTP method string: MKCALENDAR“ | Cloudflare Workers lassen die Anfrage `MKCALENDAR` nicht zu; damit legte MiniNode den iCloud-Kalender „MiniNode“ an, und jeder Abgleich brach dort ab. Seit 02.12. (abends) legt MiniNode ihn mit `MKCOL` an und nimmt einen vorhandenen Kalender „MiniNode“ |
| „iCloud lässt MiniNode keinen Kalender anlegen“ | In der Kalender-App auf iPhone oder Mac einen iCloud-Kalender „MiniNode“ anlegen; der nächste Abgleich nutzt ihn |
| Verbinden klappt, aber kein Abgleich in beide Richtungen (bis 02.12.) | Vermutlich lehnte iCloud die Änderungsabfrage ab, weil MiniNode sie mit `Depth: 1` statt `Depth: 0` schickte (der Standard RFC 6578 verlangt 0, Server antworten sonst mit Fehler 400); dann bricht jeder Lauf beim ersten Kalender ab, noch vor dem Senden. Behoben, aber ohne Log noch nicht bestätigt; scheitert es weiter, nennt `acal_sync_failed` die Antwort von iCloud; nach dem Deploy im Kalender *Apple Kalender* öffnen und *Speichern* tippen, um sofort abzugleichen |
| Ein iCloud-Termin fehlt | API-Logs: `acal_apply_failed` |

*Dein Konto → Apple Kalender → Trennen* löscht das Passwort und schaltet den Sync aus; „MiniNode“ bleibt in iCloud stehen, die iCloud-Kalender
verschwinden aus MiniNode.
