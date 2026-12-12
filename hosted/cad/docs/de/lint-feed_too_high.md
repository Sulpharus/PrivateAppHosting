---
title: Vorschub über dem Maximum der Maschine (feed_too_high)
group: lint
tags: [lint, feed_too_high, warning]
synonyms: [feed too high, diagnostic, Diagnose, Prüfung]
---
Code `feed_too_high`, Schweregrad Warnung.

## Was es bedeutet

Ein `F`-Wert ist größer als der höchste Vorschub im Maschinenprofil.

## Warum es wichtig ist

Die Firmware begrenzt ihn meist auf ihr eigenes Maximum, der Job läuft also langsamer als geplant und die Zeitschätzung stimmt nicht. Manche Aufbauten verlieren stattdessen Schritte.

## So behebst du es

Senke `F` auf das Limit der Maschine oder erhöhe das Limit im Profil, wenn die Maschine es wirklich kann. Die Einheit ist mm/min; 1200 ist eher langsam, 12000 schnell.

## Beispiel

Falsch:

```gcode
G1 X100 F60000
```

Richtig:

```gcode
G1 X100 F5000
```
