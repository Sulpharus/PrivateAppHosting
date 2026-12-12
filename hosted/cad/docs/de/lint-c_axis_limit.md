---
title: C-Achse über ihrer Grenze (c_axis_limit)
group: lint
tags: [lint, c_axis_limit, error]
synonyms: [c axis limit, diagnostic, Diagnose, Prüfung]
---
Code `c_axis_limit`, Schweregrad Fehler.

## Was es bedeutet

Beim Tangentialmesser-Kopf (otk) ist ein `C`-Winkel größer als die Grenze im Profil (Standard 360 Grad).

## Warum es wichtig ist

Der Messerkopf kann nicht weiter drehen. Kabel wickeln sich auf oder die Halterung schlägt an, und das Messer wird seitlich durch das Material gezogen.

## So behebst du es

Halte `C` innerhalb der Grenze. Hebe das Messer an und drehe zurück, oder teile das Programm in Teile, die innerhalb einer Umdrehung bleiben.

## Beispiel

Falsch:

```gcode
G1 C720 F2000
```

Richtig:

```gcode
G1 C180 F2000
```
