---
title: Extrudieren mit kalter Düse (extrude_cold)
group: lint
tags: [lint, extrude_cold, error]
synonyms: [extrude cold, diagnostic, Diagnose, Prüfung]
---
Code `extrude_cold`, Schweregrad Fehler.

## Was es bedeutet

Das Programm fördert Filament (`E` vorwärts), während die Hotend-Temperatur unter etwa 170 Grad liegt oder nie gesetzt wurde.

## Warum es wichtig ist

Die Firmware schützt den Extruder und verweigert Kaltextrusion, der Druck stoppt oder die Zeilen werden übersprungen. Ohne den Schutz schleift der Extruder das Filament ab.

## So behebst du es

Setze die Temperatur vor der ersten extrudierenden Bewegung und warte mit `M109` darauf.

## Beispiel

Falsch:

```gcode
G1 X50 E5 F1200
```

Richtig:

```gcode
M109 S210
G1 X50 E5 F1200
```
