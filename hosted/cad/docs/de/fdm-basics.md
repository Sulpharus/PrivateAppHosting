---
title: 3D-Drucker G-Code Grundlagen (Temperaturen, Extrusion, Referenzfahrt)
group: machine
tags: [fdm, 3d-drucker, extrusion, temperatur, referenzfahrt, marlin, m104, m109, m140, m190]
synonyms: [printer, 3D printing, extruder, temperature, nozzle, Düse, hotend, Heizbett, bed, filament, homing, retraction, Retraktion, Lüfter, fan, Marlin]
---
Drucker-G-Code ist dieselbe Bewegung mit G0/G1 plus eine `E`-Achse für das Filament und M-Codes für Heizungen und Lüfter.

## Extrusion (E)

`E` ist die Menge geförderten Filaments in mm Filament. Mit `M82` sind die Werte absolute Positionen, mit `M83` relativ zur letzten Bewegung. Slicer nutzen meist einen davon für die ganze Datei; eine Mischung führt oft zu Klecksen oder fehlendem Material. `G92 E0` setzt den absoluten Zähler zurück. Ein negatives `E` zieht Filament zurück (Retraktion) gegen Fäden.

## Temperaturen

- `M104 S210` Düsentemperatur setzen und weitermachen.
- `M109 S210` setzen und **warten**, bis sie erreicht ist.
- `M140 S60` / `M190 S60` dasselbe für das Heizbett.
- `M106 S255` Lüfter volle Leistung (0 bis 255), `M107` Lüfter aus.

Extrudieren unter etwa 170 Grad kann den Extruder beschädigen (lint-extrude_cold). Setze die Temperatur zuerst und warte mit `M109`.

## Referenzfahrt und Grenzen

`G28` referenziert die Achsen. Fahren ohne Referenz heißt, der Drucker weiß nicht, wo er ist (lint-no_homing). Positionen außerhalb von Bett oder Höhe werden gemeldet (lint-out_of_bounds).

## Typischer Start

```gcode
G28            ; referenzieren
M140 S60       ; Bett
M104 S210      ; Düse
M190 S60
M109 S210
G92 E0
M83            ; relatives E
G1 X10 Y10 Z0.3 F3000
G1 X100 E8 F1200
```

Marlin, Klipper und Bambu teilen das meiste. Herstellerbefehle stehen in bambu-a2l.
