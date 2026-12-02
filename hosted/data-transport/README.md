# Data Transport

Direkter, ausfallsicherer Dateitransfer zwischen zwei Geräten per Code – auch über verschiedene MiniNode-Konten, Netzwerke und Firewalls hinweg.

## Funktionsweise

- **Kein Größenlimit:** Dateien werden blockweise (`File.slice`) gestreamt statt komplett in den Arbeitsspeicher geladen. Auf Browsern mit File System Access API können empfangene Dateien direkt auf den Datenträger geschrieben werden.
- **Direkt & Firewall-tauglich:** Die Verbindung wird über `mn.realtime` per 8-stelligem Code (`XXXX-XXXX`) ausgehandelt und nutzt direktes WebRTC (P2P). Blockiert eine Firewall den direkten Weg, geht die Übertragung automatisch über MiniNode (Realtime, TLS bis MiniNode, nicht Ende-zu-Ende).
- **Ausfall- und Paketverlustschutz:** Jeder Datenblock wird per gebündeltem WebAssembly-CRC32-Modul geprüft. Bei Paketverlust wird nur der betroffene Block erneut angefordert; bei kurzen Verbindungsabbrüchen setzt der Transfer exakt beim letzten bestätigten Byte fort, ohne neu zu starten.
- **Mehrere Dateien gleichzeitig:** Drag-and-drop sowie Dateiauswahl für beliebig viele Dateien mit Vorschaubildern, Suche und virtualisierter Liste für sehr große Dateimengen.

## Datenspeicherung

`data.mode` ist `none`. Die App speichert keine Daten dauerhaft auf MiniNode, nicht in `localStorage` und nicht in `IndexedDB`. Alle Sitzungsdaten existieren nur im Arbeitsspeicher während der laufenden Übertragung.

## Ausprobieren & Entwicklung

1. `npm run dev` startet die Vorschau auf Port 3000 (mit dem MiniNode-Vorschau-SDK aus `public/_mininode/`).
2. Auf MiniNode selbst funktioniert der Transfer direkt zwischen zwei beliebigen angemeldeten Geräten oder Konten über denselben Code oder per kopiertem Link (`?code=XXXX-XXXX`).
3. Das App-Logo (`public/icon.svg`) erscheint automatisch beim Deploy und kann jederzeit unter **Verwaltung → Apps → „Logo hochladen“** ersetzt werden.

## Einbau in MiniNode

Hochgeladen über Verwaltung → Hochladen (Google AI Studio, Upload `83c7dfc8`), eingebaut mit
`mininode integrate` (Issue „KI-Prüfung: data-transport.zip“). Geändert beim Einbau:

- `send.subtitleQueue`: die Form `zero` entfernt (doctor `i18n-placeholder`: alle Formen brauchen dieselben
  Platzhalter; der Untertitel erscheint ohnehin erst ab einer Datei).
- Plattform-Client aus `@mininode/sdk` statt `window.mininode` aus `/_mininode/sdk.js`; Vorschau-SDK aus
  `public/_mininode/` entfernt.
- Tests laufen mit Vitest (`pnpm test`), e2e in `e2e/data-transport.spec.ts`.

Offene Punkte:

- Die Ersatzverbindung („Relay“) schickt die Blöcke über Supabase Realtime Broadcast (24-KiB-Blöcke, base64). Das
  ist für kurze Aussetzer gedacht; große Dateien darüber sind durch die Nachrichtenlimits des Supabase-Plans
  langsam. Ein TURN-Server ist nicht eingerichtet.
- Die Kanäle `data-transport:dt-<CODE>` sind öffentliche Broadcast-Kanäle; der 8-stellige Code ist das Geheimnis.
  Über das Relay gehen die Blöcke unverschlüsselt (nur TLS bis MiniNode); wer den Code kennt, könnte mitlesen.
  Ende-zu-Ende-Verschlüsselung des Relays (AES-GCM mit einem Schlüssel aus dem Code) wäre der nächste Schritt.
- STUN nur über `stun.cloudflare.com` (Googles STUN-Server beim Einbau entfernt); Cloudflare sieht dabei die IP-Adresse des Geräts.
- Sind zwei Geräte verbunden, hört jedes nur noch auf das andere (beim Einbau ergänzt): ein drittes Gerät mit demselben Code kann die Übertragung nicht übernehmen.
