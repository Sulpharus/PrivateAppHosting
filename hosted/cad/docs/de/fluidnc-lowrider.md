---
title: FluidNC und der Lowrider V4
group: machine
tags: [fluidnc, lowrider, cnc, jackpot, grbl, config]
synonyms: [Fräse, CNC, router, Lowrider, Jackpot, GRBL, config.yaml, Konfiguration, Arbeitsbereich, canned cycles, Bohrzyklus, G81, Werkzeugwechsel, M6]
status: unverified
---
Dieser Artikel ist **ungeprüft**: Die Angaben stammen aus dem Gedächtnis und dem Plan des Besitzers. Prüfe die Dokumentation von FluidNC, bevor du dich darauf verlässt.

## Die Maschine

Der Lowrider V4 ist eine große CNC-Fräse, hier mit FluidNC auf einem Jackpot3-Board betrieben. Das eingebaute Profil nutzt einen Arbeitsbereich von 800 x 1250 mm in X und Y und Z von -100 bis 100, ein Vorschublimit von 5000 mm/min und ein Spindellimit von 24000 U/min. Das sind änderbare Standardwerte. Die echten Grenzen stehen in deiner FluidNC-`config.yaml` (`max_travel_mm`, `max_rate_mm_per_min`, `acceleration_mm_per_sec2`). Der Profil-Editor kann sie importieren.

## Dialekt

FluidNC spricht ein GRBL-kompatibles G-Code: Bewegungen (`G0 G1 G2 G3`), Einheiten und Ebenen, Nullpunkte `G54` bis `G59`, Antasten `G38.x`, Spindel `M3 M4 M5`, Kühlung `M7 M8 M9`. Es unterstützt **keine** Bohrzyklen wie `G81` oder `G73`. Schreibe die Bewegungen aus, oder lass das CAM es tun. Der Linter warnt davor.

## Köpfe

Die Maschine kann verschiedene Köpfe tragen (Fräse, Laser und so weiter). Sie stehen in heads. Welche M-Codes sie schalten, gehört zu deiner eigenen Konfiguration und deinen Makros.

## Praktische Hinweise

- Beginne mit `G21 G90 G17 G94`.
- Sende vor der Arbeit `$H` oder deine eigene Referenzfahrt, wenn deine Konfiguration Endschalter hat.
- Ein Werkzeugwechsel `M6` wird meist von einem Makro oder von Hand erledigt; prüfe, was deine Konfiguration tut.
- Ende mit `M5`, Anheben und `M2`.

```gcode
G21 G90 G17 G94
M3 S12000
G0 X10 Y10 Z5
G1 Z-1 F300
G1 X100 F2000
G0 Z5
M5
M2
```
