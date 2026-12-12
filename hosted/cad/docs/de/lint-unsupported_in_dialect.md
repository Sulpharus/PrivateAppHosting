---
title: Befehl in diesem Dialekt nicht unterstützt (unsupported_in_dialect)
group: lint
tags: [lint, unsupported_in_dialect, error]
synonyms: [unsupported in dialect, diagnostic, Diagnose, Prüfung]
---
Code `unsupported_in_dialect`, Schweregrad Fehler.

## Was es bedeutet

Der Code gibt es in anderen G-Code-Varianten, aber nicht im Dialekt deiner Maschine, zum Beispiel einen Bohrzyklus `G81` bei FluidNC oder `M104` bei einer CNC-Steuerung.

## Warum es wichtig ist

Die Steuerung verweigert die Zeile oder ignoriert sie. Ein übersprungener Bohrzyklus heißt, die Löcher werden nie gebohrt, und die folgenden Bewegungen können in falscher Tiefe passieren.

## So behebst du es

Schreibe den Befehl mit einfachen Bewegungen (`G0` und `G1`) neu, oder wähle ein Maschinenprofil mit dem richtigen Dialekt. CAM-Postprozessoren können Bohrzyklen oft ausschreiben.

## Beispiel

Falsch:

```gcode
G81 X10 Y10 Z-5 R2 F200
```

Richtig:

```gcode
G0 X10 Y10
G0 Z2
G1 Z-5 F200
G0 Z2
```
