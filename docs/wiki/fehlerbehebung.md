---
title: Fehlerbehebung
category: betrieb
order: 50
summary: Typische Probleme und die schnellste Prüfung dafür
---

## Ich sehe eine Änderung nicht

Meist eine **zwischengespeicherte** PWA-Version: Seite neu laden oder die App schließen und neu öffnen. Prüfe sonst im Deploy-Lauf (GitHub → Actions → *Deploy*), ob die App an der Reihe war.

## Updates

| Symptom | Ursache und Schritt |
| --- | --- |
| „CONFLICT (applied migration changed)“ | Die neue Version ändert eine Migration, die schon gelaufen ist. Es wurde nichts verändert. Das Projekt soll eine neue Migration schreiben ([Aktualisieren](wiki:aktualisieren)) |
| Der Pull Request hat keine Prüfungen | Das Secret `INTEGRATE_TOKEN` fehlt: Pull Request schließen und wieder öffnen startet sie, nicht ungeprüft mergen |
| „updates.source is missing“ | `updates.source` in `mininode.config.json` eintragen |

## Anmelden, Zugriff

| Symptom | Ursache und Schritt |
| --- | --- |
| Gate-Seite „Kein Zugriff auf …“ | Person hat keine Freigabe: Verwaltung → Apps → Zugriff |
| nacktes „403 Forbidden“ | kommt nicht vom Gate (das hat eine eigene Seite): Cloudflare oder Googles Zustimmungsbildschirm prüfen |
| Passkey geht nicht auf neuem Gerät | Passwort-Anmeldung nutzen, Passkey unter *Dein Konto* neu anlegen |
| Authenticator-Code verloren | [Anmeldung](wiki:anmeldung): Faktor in Supabase löschen, neu koppeln |
| App mit Tabellen (Sportplaner, Haushalt, Medialog, Wunschliste) leer oder „konnten nicht geladen werden“, der Kalender zeigt die Termine aber noch | das Schema der App fehlt in der Daten-API. Die Daten sind da. Deploy starten (GitHub → Actions → *Deploy* → *Run workflow*): der Schritt *Expose the schemas* gibt alle wieder frei. Kam am 20.10. vor, weil `supabase config push` die Liste zurückgesetzt hat (behoben) |
| Helle Leiste mit Name und Adresse über einer App (installierte MiniNode-App) | Die App wurde direkt geöffnet statt im Viewer des Portals. Seit 26.11. öffnet die installierte App Apps unter `/a/<app>` ohne Leiste; MiniNode einmal schließen und neu öffnen, damit die neue Version lädt ([Installierte App](wiki:push-offline)) |
| In der installierten MiniNode-App zeigt eine App „Dieser Inhalt ist blockiert“ (z. B. beim Öffnen eines PDFs in Rechnungen) | Die App öffnete eine Seite, die sie selbst im Browser erzeugt hat (PDF, Vorschau, Export); das Portal erlaubte im Viewer nur `https:`-Seiten. Behoben am 27.11.: PDFs, Belege und Vorschauen öffnen jetzt in MiniNode selbst, nie in einem zusätzlichen Browserfenster; zurück mit der Zurück-Geste. MiniNode einmal schließen und neu öffnen ([Installierte App](wiki:push-offline)) |
| Fremde Seite bleibt im Viewer leer | Die Seite verweigert das Einbetten erst auf einer späteren Seite (z. B. der Anmeldung). Oben „Im Browser öffnen“ antippen |
| App zeigt keine Daten | wird sie von ihrer eigenen Adresse aufgerufen? Daten gehen nur von dort ([App-Kit und SDK](wiki:app-kit-sdk)) |

## Desktop-Version

| Symptom | Ursache und Schritt |
| --- | --- |
| Installer: „Docker is installed but not running“ | Docker Desktop oder den Dienst starten, Installer erneut ausführen |
| „port 8787 is already in use“ | `--port 8788` wählen oder das andere Programm beenden |
| `mininode.localhost` lässt sich nicht öffnen | manche Systeme lösen `*.localhost` nicht auf: Chrome, Edge oder Firefox nehmen oder Einträge in die hosts-Datei schreiben (`mininode.localhost`, `api.`, `ai.`, `supabase.` und je App) |
| Bauen bricht mit einem Zertifikatsfehler ab | Firmen-Proxy: sein Zertifikat mit `--ca-file` übergeben |
| kurz nach dem Start Fehler 503 oder leere Daten | die Datenbank startet noch: eine Minute warten; `mininode-desktop logs rest` zeigt, wann sie bereit ist |
| Passwort vergessen | `mininode-desktop password <E-Mail>` |

## Hochladen, Einbau, Deploy

| Symptom | Ursache und Schritt |
| --- | --- |
| „GitHub hat den Start … abgelehnt (404)“ | Standard-Branch ist nicht `main`, oder `integrate.yml` nicht auf `main`, oder Token sieht das Repository nicht ([Hochladen](wiki:hochladen)) |
| „(403)“ | dem Token fehlt *Actions: Read and write* |
| Upload steht auf „Pull Request offen“, Prüfungen rot | nicht mergen; Ursache im Pull Request lesen; neu hochladen oder per Claude Code beheben |
| Einbau geht an die KI-Prüfung | Grund im Bericht; „arbeite die ai-review-Issues ab“ ([Mit Claude Code arbeiten](wiki:claude-code)) |
| Prüf-Issue ist geschlossen, der Upload steht in Verwaltung → Hochladen aber weiter auf „KI-Prüfung“ | Die Issue hatte das Label `ai-review` nicht (kam am 02.12. vor); nur dann läuft „KI-Prüfung abgeschlossen“. Label setzen, Issue wieder öffnen und schließen. Der Einbau setzt das Label jetzt ein zweites Mal und warnt, wenn es fehlt |
| Prüf-Issue nennt `Unrecognized key "accent"` im Manifest | der Generator hat die Farbe in `mininode.json` geschrieben; sie gehört als `data-accent` ins HTML. Das Einbau-Skript entfernt unbekannte Schlüssel inzwischen selbst |
| Prüf-Issue: `window.MiniNode` / `sdk-required` / `sdk-not-loaded` / `stand-in-sdk` | die App bringt ihren eigenen Ersatz für das Plattform-Gerüst mit (Rückfall auf Browser-Speicher); der Einbau ersetzt ihn durch `@mininode/sdk` ([App-Kit und SDK](wiki:app-kit-sdk)) |
| Die KI baut immer wieder einen eigenen Ersatz für MiniNode (`stand-in-sdk`), weil die App in ihrer Vorschau sonst nicht läuft | In der [KI-Werkstatt](wiki:ki-werkstatt) das **Startpaket** herunterladen und dem Werkzeug mitgeben: es bringt ein Vorschau-SDK mit, das beim Hochladen wieder entfernt wird |
| Prüfung meldet `reserved-path` für `_mininode/` | ein Rest des Startpakets; der Upload entfernt ihn von selbst, im Repository den Ordner löschen |
| Prüfung meldet `preview-sdk` | eine Kopie des Vorschau-SDK aus dem Startpaket liegt noch in der App (die KI hat sie verschoben); der Upload entfernt sie samt `<script>`-Verweis, im Repository die genannte Datei löschen und ihren Import entfernen |
| `entity-collection-in-kv`: Einträge als einzelne kv-Schlüssel | Listen gehören in Tabellen ([Daten speichern](wiki:daten-speichern)); in der KI-Werkstatt *Prüfbefunde beheben* wählen und die Meldung einfügen |
| Sportplaner oder Haushalt zeigt nach dem Update Einträge nicht oder nur teilweise | Beim ersten Öffnen werden die alten kv-Einträge einmalig in Tabellen kopiert. Ein Eintrag, den die Tabelle ablehnt (z. B. ein unmögliches Datum), wird übersprungen; die Übernahme versucht es beim nächsten Öffnen mit Netz erneut. Die alten Einträge sind als Sicherung noch da (Verwaltung → Daten) |
| App „durcheinander“: Icon-Namen als Text (`dashboard`, `settings`) | Google-Schriften sind durch die Sicherheitsregeln gesperrt; Icons als Teilmenge einbinden (`python3 scripts/subset-icons.py hosted/<name>`), Schriften als npm-Paket |
| Neue App heißt „Neue App“ / `neue-app` | in der KI-Werkstatt kein Name eingetragen; Einbau fragt jetzt nach (`placeholder_name`): Name vergeben, oder beim Hochladen eine Adresse angeben |
| Prüf-Issue: E-Mail-Adresse `max@beispiel.de` | Beispielpersonen mit echten Adressen verhindern den Export; das Skript ersetzt sie durch `@example.com` |
| Deploy: „SUPABASE_DB_URL points at the IPv6-only direct connection“ | Session-pooler-Adresse verwenden |
| Deploy rot bei „Database migrations and auth config“, letzter Schritt Google, ohne Fehlermeldung | Das Geheimnis `GOOGLE_CLIENT_ID` hatte ein Leerzeichen am Ende (beim Einfügen mitkopiert); Supabase speichert die ID ohne, der Vergleich danach schlug fehl. Seit 02.12. entfernt der Deploy Leerzeichen selbst und meldet ein falsches Format mit Klartext. Den alten Lauf nicht wiederholen (er nimmt den alten Workflow); nach dem Merge läuft der Deploy neu, sonst *Run workflow* auf `main`. Das Geheimnis am besten ohne Leerzeichen neu speichern |
| App-Deploy stoppt bei `doctor` | die Fehlerliste nennt `[regel] datei: text`; ausbessern, `pnpm mininode doctor hosted/<name>` |
| App hat nach dem Deploy kein Logo; im Log steht `logo skipped: … too large` | das Logo ist zu groß (SVG höchstens 128 KB, PNG/WebP 256 KB). Ein kleineres `icon.png` (z. B. 512 px) in den App-Ordner legen; `mininode doctor` warnt jetzt davor (`icon-too-large`) |
| Eine Craft-App lädt ewig oder meldet „FilmCraft failed to start: … failed to grow table“ | Der Bau hatte ein altes `wasm-opt` (binaryen aus Ubuntu) im PATH; Trunk und die FilmCraft-/LightCraft-Bauten nehmen es und zerstören damit die App. Die offiziellen Releases bauen ohne. `crafts.yml` installiert es nicht mehr, und `build.mjs` bricht ab, wenn eines im PATH liegt |
| Eine Craft-App startet nach einer Korrektur weiter nicht | Der Browser hielt das alte Modul fest: Ein Name mit Prüfsumme wird ein Jahr lang nicht neu geladen, und Trunk vergab nach der Korrektur denselben Namen. `build.mjs` benennt jedes `.wasm` mit Prüfsumme im Namen jetzt nach seinem fertigen Inhalt; ein geändertes Modul bekommt immer einen neuen Namen |
| Firefox: „FilmCraft failed to start: AbortError“, WordCraft startet nicht (Konsole: „Ein ServiceWorker fing die Anfrage ab …“) | Der Service Worker reichte die großen WebAssembly-Module durch und legte sie in seinen Cache; Firefox brach das ab. `.wasm` geht jetzt direkt übers Netz (und den normalen Browser-Cache); offline starten WebAssembly-Apps darum nur, solange der Browser das Modul noch hat |
| Craft-App wirkt grau und trist (DesignCraft „Medium Dark“, helle Designs in Grautönen) | Die Apps bringen die Helligkeitsstufen ihrer Vorbilder mit, die hellen sind grau. Der Patch gibt dem hellsten Design jeder App die weißen Flächen von MiniNode, und die Apps folgen der Darstellung des Geräts (hell oder dunkel). Eine eigene Wahl in der App gilt weiter; „Medium Dark“ oder „Silver“ wählst du dort wieder, wenn du sie magst |
| Deploy: „crafts / Build …“ rot mit „Failed to FinalizeArtifact … (404) Not Found: artifact not found“, „Hosted apps“ übersprungen | Ein Aussetzer des Artefakt-Dienstes von GitHub, nicht des Baus (das Hochladen war fertig). Actions → den Deploy-Lauf öffnen → „Re-run failed jobs“; danach läuft „Hosted apps“ mit |
| „Speichern in MiniNode“ meldet „Failed to fetch“ | Die App übergibt die Datei als `blob:`-Adresse, die die Seite nicht abrufen durfte. `files.js` übernimmt die Datei jetzt direkt, und das Gate erlaubt `blob:` in `connect-src` |
| Ein Deploy-Schritt für eine App scheitert, die anderen gehen weiter | gewollt: eine kaputte App stoppt die anderen nicht; am Ende schlägt der Lauf fehl |

## Daten und Schlüssel

| Symptom | Ursache und Schritt |
| --- | --- |
| KI-Anfragen schlagen nach einem Modellwechsel fehl (`provider_error`) | die Modell-ID unter Verwaltung → KI-Proxy → **Modelle** ist falsch geschrieben oder vom Anbieter abgeschaltet: mit der Modell-Liste des Anbieters vergleichen und korrigieren; wirkt nach spätestens einer Minute |
| „Schlüssel fehlt“ in einer App | Verwaltung → API-Schlüssel: Schlüssel eintragen (oder Person trägt persönlichen ein) |
| `budget_exceeded` | KI-Budget aufgebraucht: Verwaltung → KI-Proxy erhöhen |
| Kalender zeigt nichts | Gemeinsame Daten genehmigen ([Gemeinsame Daten](wiki:gemeinsame-daten)) |
| Google- oder Apple-Sync Fehler | [Google, Apple und Kalender-Sync](wiki:google), Tabellen dort |
| In einer Gruppe ist jemand immer frei | die Person teilt dort nichts: sie wählt im Kalender unter Gruppen → **Was ich teile** ihre Kalender ([Gemeinsame Daten](wiki:gemeinsame-daten)) |
| Gemeinsamer Termin fehlt im eigenen Kalender | erst nach **Zusagen** steht er dort (Einladungen oben unter Gruppen) |
| Sicherung scheitert | Protokoll lesen: oft fehlt `BACKUP_PASSPHRASE` (16+ Zeichen) oder `SUPABASE_DB_URL` |
| App gelöscht, kommt wieder | der Pull Request mit dem entfernten Code wurde nicht gemergt ([App löschen](wiki:app-loeschen)) |

## Entwicklung

| Symptom | Schritt |
| --- | --- |
| CI rot nach Merge, Test „language“ flackert | kalte Dev-Server: Wartezeiten, nicht die App; im Zweifel Lauf wiederholen **und** Ursache beheben, nie Tests abschalten |
| Lokal geht Docker/Supabase nicht | `scripts/cloud-stack.sh` (Cloud-Sitzung), dann `pnpm exec supabase db reset --local` |
| Alter Dev-Server blockiert Port | Prozess per PID beenden (`ps -eo pid,args \| grep -E "[w]rangler\|[v]ite"`), nicht `pkill -f` |
| Deploy bricht bei `supabase link` ab: „FGA Authentication Error. Unauthorized“ | Fehler der Supabase-Seite, nicht des Tokens (Projekt-Abfrage 200, Listen-Abfragen 500). Der Deploy versucht den Link jetzt bis zu 5-mal; sonst Deploy neu starten |
| Eine App ist nach einem Deploy nicht auf dem neuesten Stand | Der Deploy vergleicht jede App mit `platform.apps.deployed_version` (Verwaltung → Apps zeigt sie). Alles neu ausliefern: Actions → Deploy → Run workflow → `all_apps`. Apps, die nur registriert werden (Server-Hardware, Remote), bekommen ihre Version schon beim Registrieren; schlägt ihr Rollout-Job fehl, `all_apps` ausführen |
| Punkte im Monat sind weiß statt farbig | Der ausgewählte Tag ist dunkel; das Kit färbte dort alle Punkte in die Hintergrundfarbe. Der Kalender setzt jetzt die Quellenfarbe mit hellem Ring. Im Sportplaner sind **noch nicht erledigte** Einheiten im Modus „Geplant“ absichtlich Ringe, erledigte gefüllt |
| MuseScore spielt nicht ab (Zeit bleibt bei 0:00) oder Tastenkürzel gehen nach einem Dialog nicht mehr | Seit 03.11. behoben (Wiedergabe-Engine im Browser, Fokus nach MiniNode-Dialogen). Spielt es danach immer noch nicht: einmal in die Seite klicken (der Browser verlangt das vor dem ersten Ton); die Browser-Konsole zeigt mit „[musescore audio]“, ob die Engine stehen geblieben ist |
| Echte Schlüssel in Chat/Terminal gelandet | widerrufen, neu erstellen |

Mehr: die Runbooks ([Liste](wiki:ref-runbooks)) und [Wissen aktuell halten](wiki:wissen-pflegen), falls hier ein Fall fehlt: ergänze ihn.
