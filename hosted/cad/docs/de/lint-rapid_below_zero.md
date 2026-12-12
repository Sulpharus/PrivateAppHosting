---
title: Eilgang unter Z0 (rapid_below_zero)
group: lint
tags: [lint, rapid_below_zero, warning]
synonyms: [rapid below zero, diagnostic, Diagnose, Prüfung]
---
Code `rapid_below_zero`, Schweregrad Warnung.

## Was es bedeutet

Ein `G0`-Eilgang fährt auf ein negatives Z, das bei einer Fräse meist im Material liegt.

## Warum es wichtig ist

Ein Eilgang wird nicht vom Vorschub begrenzt. Schnelles Eintauchen ins Material kann den Fräser abbrechen oder das Teil beschädigen.

## So behebst du es

Nutze `G0` nur über dem Material. Tauche mit `G1` und Vorschub ein. Ist Z0 bei dir nicht die Materialoberseite, prüfe deinen Nullpunkt.

## Beispiel

Falsch:

```gcode
G0 Z-3
```

Richtig:

```gcode
G0 Z2
G1 Z-3 F300
```
