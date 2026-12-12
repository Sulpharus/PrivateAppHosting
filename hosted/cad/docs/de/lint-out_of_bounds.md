---
title: Bewegung außerhalb des Arbeitsbereichs (out_of_bounds)
group: lint
tags: [lint, out_of_bounds, error]
synonyms: [out of bounds, diagnostic, Diagnose, Prüfung]
---
Code `out_of_bounds`, Schweregrad Fehler.

## Was es bedeutet

Eine Zielposition liegt unter dem Minimum oder über dem Maximum einer Achse im Maschinenprofil.

## Warum es wichtig ist

Die Maschine kann an die Endanschläge fahren, Schritte verlieren, einen Endschalter auslösen und mitten im Job stoppen oder (mit Softlimits) die Zeile verweigern und abbrechen. Das ruinierte Teil ist der kleinere Schaden; ein Crash kann die Maschine beschädigen.

## So behebst du es

Verschiebe das Teil oder den Nullpunkt, verkleinere den Werkzeugweg, oder behebe ein fehlendes `G90` (der Relativmodus verschiebt jeden späteren Punkt). Ist deine Maschine wirklich größer als das Profil sagt, ändere das Profil.

## Beispiel

Falsch:

```gcode
G1 X900 F1200   ; Maschine erreicht X800
```

Richtig:

```gcode
G1 X780 F1200
```
