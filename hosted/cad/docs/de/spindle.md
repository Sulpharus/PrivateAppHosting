---
title: Spindel und Laserleistung (M3, M4, M5, S)
group: machine
tags: [spindel, m3, m4, m5, s, drehzahl, laser, fräser]
synonyms: [spindle, router, rpm, stop, start, stoppen, anhalten, ausschalten, einschalten, Fräser, Oberfräse, Leistung, power, dynamic]
---
Spindel (oder Fräse, oder Laser) werden mit M-Codes geschaltet, und `S` setzt die Drehzahl in Umdrehungen pro Minute (oder die Laserleistung).

## Befehle

- `M3 S12000` im Uhrzeigersinn starten mit 12000 U/min.
- `M4 S12000` gegen den Uhrzeigersinn starten. In GRBL-artiger Firmware mit Lasermodus bedeutet `M4` dynamische Leistung: Die Steuerung skaliert die Leistung mit der tatsächlichen Geschwindigkeit, damit Ecken nicht verbrennen.
- `M5` **Spindel anhalten**. Setze es vor Werkzeugwechsel, am Programmende und bevor du die Maschine verlässt.
- `S` allein ändert die Drehzahl während des Laufs.

```gcode
M3 S12000     ; starten
G4 P2         ; auf Drehzahl warten (Sekunden bei GRBL-artigen Steuerungen)
G1 Z-1 F300
G1 X50 F1200
M5            ; anhalten
```

## Grenzen

Jedes Maschinenprofil hat ein Minimum und ein Maximum für `S`. Ein Wert außerhalb wird gemeldet (lint-spindle_range). Viele Spindeln bekommen die Drehzahl als PWM- oder Analogsignal, das die Firmware zwischen ihrem eingestellten Minimum und Maximum skaliert.

## Sicherheit

Schneiden bei abgeschalteter Spindel zerbricht Werkzeuge (lint-spindle_off_cut). Schaltest du deine Fräse von Hand, schalte die Profiloption aus, damit der Linter nicht warnt. Beende Programme immer mit `M5`. Ein Laser sollte bei jeder Leerfahrt aus sein (`M5` oder `S0`).

Details der Firmware (Lasermodus, Drehzahlbereiche) unterscheiden sich: siehe fluidnc-lowrider und die Firmware-Dokumentation.
