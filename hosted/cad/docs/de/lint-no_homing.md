---
title: Fahren ohne Referenzfahrt (no_homing)
group: lint
tags: [lint, no_homing, warning]
synonyms: [no homing, diagnostic, Diagnose, Prüfung]
---
Code `no_homing`, Schweregrad Warnung.

## Was es bedeutet

Die erste Bewegung geschieht vor einem `G28`-Referenzbefehl.

## Warum es wichtig ist

Ohne Referenzfahrt weiß der Drucker nicht, wo seine Achsen stehen. Positionen sind falsch, und die Düse kann in das Bett oder den Rahmen fahren.

## So behebst du es

Setze `G28` vor die erste Bewegung, wie es der Slicer normalerweise tut.

## Beispiel

Falsch:

```gcode
G1 X50 Y50 F3000
```

Richtig:

```gcode
G28
G1 X50 Y50 F3000
```
