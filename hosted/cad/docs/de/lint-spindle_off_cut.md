---
title: Schneiden bei ausgeschalteter Spindel (spindle_off_cut)
group: lint
tags: [lint, spindle_off_cut, warning]
synonyms: [spindle off cut, diagnostic, Diagnose, Prüfung]
---
Code `spindle_off_cut`, Schweregrad Warnung.

## Was es bedeutet

Das Programm macht eine Schnittbewegung, obwohl die Spindel nicht mit `M3` oder `M4` gestartet (oder mit `M5` gestoppt) wurde. Die Prüfung gilt nur, wenn das Profil sagt, dass das Programm die Spindel steuern muss.

## Warum es wichtig ist

Ein Werkzeug, das ohne Drehen ins Material gedrückt wird, bricht oder verbrennt. Bei einem Laser wird nichts geschnitten.

## So behebst du es

Starte die Spindel mit `M3 S...` vor dem ersten Schnitt und warte, bis sie hochgelaufen ist. Schaltest du deine Fräse von Hand, schalte die Option "Programm startet die Spindel" im Profil aus.

## Beispiel

Falsch:

```gcode
G1 Z-1 F300
```

Richtig:

```gcode
M3 S12000
G4 P2
G1 Z-1 F300
```
