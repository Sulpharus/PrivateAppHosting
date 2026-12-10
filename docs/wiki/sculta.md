---
title: Sculta, 3D-Teile per Skript und KI
category: apps
order: 85
summary: Die App Sculta baut 3D-Teile aus einem kurzen Skript oder aus einem Chat mit der KI, prüft sie mit einem echten CAD-Kern und exportiert sie als GLB, STL, STEP oder 3MF
---

**Sculta** (`sculta.<deine Domain>`) baut 3D-Teile aus einem kurzen Skript. Du schreibst es selbst oder lässt es die KI schreiben („ein Flansch, 80 mm, vier M6-Löcher“). Die Engine ([wrong-nebula/sculta](https://github.com/wrong-nebula/sculta), Rust als WebAssembly) läuft in deinem Browser: das Skript wird streng geprüft (das Teil muss dicht sein), gerendert und gemessen. Alles ist privat. Wie es gebaut ist, steht in `hosted/sculta/README.md`.

## Benutzen

- **Assistent:** Beschreibe das Teil. Die KI antwortet mit einem Skript; lehnt die Engine es ab, bekommt die KI deren Fehlermeldung zurück und versucht es bis zu dreimal selbst. Du siehst nur Skripte, die laufen. Ein Hinweis der Konstruktionsprüfung (zum Beispiel ein Teil, das nur berührt statt zu überlappen) lässt sich mit einem Knopf der KI zum Beheben geben.
- **Skript:** frei editierbar, `Strg+Enter` führt aus. Die Einheit (mm, cm, m, in) stellst du daneben ein. Das Skript ist die Wahrheit: jede Ausführung baut das Teil neu.
- **Vorschau:** Iso, Vorne, Rechts, Oben oder vier Ansichten (die Studio-Darstellung der Engine); darunter die Teile mit Größe, Volumen und ob sie geschlossen sind.
- **Exportieren:** GLB, STL, STEP, 3MF, OBJ, SVG (Bauplan) oder PNG, als Download oder in *Dateien* (`models/<Projekt>/`).
- **Modelle:** Gemini Flash (Standard), Gemini Pro oder Claude Sonnet; 5 € im Monat und Person.

## Gut zu wissen

- Die Vorschau ist ein gerendertes Bild, noch keine drehbare 3D-Ansicht.
- Die App ist neu und noch nicht gegen die echte Plattform und den echten KI-Proxy getestet (siehe Stand in `docs/STATUS.md`): probiere zuerst eine kleine Anfrage aus.
- Die Engine steht unter GPL-3.0 (Quelle und Prüfsumme: `hosted/sculta/vendor/README.md`); die App ist privat. Wer sie als eigenes Projekt exportiert (siehe [Apps exportieren](wiki:apps-exportieren-releases)), braucht eine dazu passende Lizenz.

## Für KI-Agenten im Repository

Der Skill `.claude/skills/sculta` beschreibt, wie man die Engine in einem Skript, in Tests oder in einer anderen App benutzt, mit den Regeln, die kaputte Geometrie verhindern. `.claude/skills/sprite-stacking-stack` (aus [wrong-nebula/skills](https://github.com/wrong-nebula/skills)) plant Sprite-Stacking-Pipelines; BoneDry und Flareup laufen nur als native Programme, nicht in MiniNode.
