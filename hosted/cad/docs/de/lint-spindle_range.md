---
title: Spindeldrehzahl außerhalb des erlaubten Bereichs (spindle_range)
group: lint
tags: [lint, spindle_range, error]
synonyms: [spindle range, diagnostic, Diagnose, Prüfung]
---
Code `spindle_range`, Schweregrad Fehler.

## Was es bedeutet

Der `S`-Wert bei `M3` oder `M4` liegt unter dem Minimum oder über dem Maximum der Spindeldrehzahl im Maschinenprofil.

## Warum es wichtig ist

Über dem Maximum begrenzt die Firmware oder dreht die Spindel über ihre Nennwerte. Unter dem Minimum kann die Spindel stehen bleiben oder der Laser bleibt aus. In beiden Fällen passt der Schnitt nicht zu deinem Plan.

## So behebst du es

Nimm einen Wert im Bereich. Prüfe die Profilgrenzen, wenn du sicher bist, dass die Maschine mehr kann.

## Beispiel

Falsch:

```gcode
M3 S30000
```

Richtig:

```gcode
M3 S18000
```
