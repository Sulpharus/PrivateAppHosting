---
title: Agenten und MCP-Server
category: daten
order: 45
summary: Wie Claude oder ein anderer Agent mit einem persönlichen Token deine Apps nutzt, ohne Installation
---

Ein **Agent** (zum Beispiel Claude) kann deine Apps nutzen, ohne dass du auf dem Rechner etwas installierst. Er verbindet sich mit dem **MCP-Server**
`mcp.{{domain}}` (`apps/mcp`, ADR 0035) und meldet sich mit einem **persönlichen Token** an. Du bestimmst, was dieses Token darf.

## Token anlegen

Dein Konto → **Agenten** → *Neues Token*:

| Feld | Bedeutung |
| --- | --- |
| **Name** | wofür das Token ist, z. B. „Claude“ |
| **Gültig** | nie, 30 Tage, 90 Tage oder 1 Jahr |
| **Apps** | je App: kein Zugriff, nur lesen, lesen und schreiben. Nur Apps, die du selbst öffnen darfst |
| **Bauen** | nur für Admins und Vertrauenswürdige: der Agent darf Apps ändern, immer als Pull Request, nie direkt live (noch nicht gebaut) |

Das Anlegen verlangt die zweite Stufe der Anmeldung (Authenticator oder Passkey) und eine frische Anmeldung. Das Token (`mnk_…`) siehst du **nur einmal**,
direkt danach; gespeichert wird nur sein Hash. Du kannst jederzeit weitere anlegen (bis 20 gültige) und mit *Widerrufen* eines sofort sperren.
Die Liste zeigt, wann und womit es zuletzt benutzt wurde.

**Der Agent kann nie mehr als du.** Bei jedem Aufruf prüft der Server, ob du die App noch öffnen darfst; verlierst du eine Freigabe, verliert sie auch das Token.
Anlegen, Ändern und Widerrufen stehen im Protokoll der Datenbank (`audit_log`).

## Verbinden

- **Claude Code:** `claude mcp add --transport http mininode https://mcp.{{domain}}/mcp --header "Authorization: Bearer <Token>"`.
- **Andere Clients mit eigener Kopfzeile** funktionieren genauso: Adresse `https://mcp.{{domain}}/mcp`, Kopfzeile `Authorization: Bearer <Token>`.
- **claude.ai (Connector im Browser):** ungeprüft. Dort lassen sich vermutlich nur Verbindungen ohne Anmeldung oder mit OAuth eintragen, kein fester Token;
  dafür wäre eine OAuth-Anmeldung nötig (offen, siehe ADR 0035).

## Was der Agent sieht

Der Server zeigt nur Werkzeuge der Apps, die das Token erlaubt: `apps` (immer: welche Apps, welcher Zugriff, welche Werkzeuge) und je App ihre eigenen.
Zurzeit hat nur **Sculta** Werkzeuge:

| Werkzeug | Was es tut |
| --- | --- |
| `sculta_help` | Regeln, Rezepte und die Sprachbeschreibung des Engine; mit `topic` ein Teilgebiet |
| `sculta_run` | ein komplettes Skript prüfen: Bericht (Teile, Maße, Lint) und ein Bild; Fehler nennen die Korrektur |
| `sculta_export` | Export als `svg` oder `obj`; GLB, STL, STEP und 3MF gehen in der Sculta-App |

Die Werkzeuge rechnen nur, sie lesen und schreiben keine Daten. Zugriff auf die Daten der Apps (Tabellen, Dateien, Suite-Daten) und das Speichern in einem
Sculta-Projekt kommen als Nächstes; der Weg dafür ist noch nicht entschieden (ADR 0035, Abschnitt 4).

## Grenzen

- Das Rechnen im Worker braucht CPU-Zeit; auf dem kostenlosen Cloudflare-Tarif kann ein großes Skript das Zeitlimit reißen.
- Sculta steht unter GPL: der MCP-Worker enthält dieselbe Engine wie die App (siehe `hosted/sculta/vendor/README.md`).
- Der Server ist zustandslos (keine Sitzungen, kein Strom vom Server) und begrenzt Aufrufe je Token (120 pro Minute und Worker; das Limit gilt je Cloudflare-Instanz, für eine harte Grenze eine Rate-Limit-Regel auf `mcp.<domain>` anlegen).
- Nicht in der Desktop-Version.
