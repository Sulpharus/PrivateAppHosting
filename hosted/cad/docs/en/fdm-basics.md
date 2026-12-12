---
title: 3D printer G-code basics (temperatures, extrusion, homing)
group: machine
tags: [fdm, 3d-printer, extrusion, temperature, homing, marlin, m104, m109, m140, m190]
synonyms: [Drucker, 3D-Druck, Extruder, Extrusion, Temperatur, Düse, nozzle, hotend, Heizbett, bed, Filament, homing, Referenzfahrt, Retraktion, retraction, Lüfter, fan, Marlin]
---
Printer G-code is the same G0/G1 motion plus an `E` axis for the filament and M-codes for heaters and fans.

## Extrusion (E)

`E` is the amount of filament pushed, in mm of filament. With `M82` the values are absolute positions, with `M83` they are relative to the last move. Slicers usually use one of them for the whole file; a mixture is a common source of blobs or missing material. `G92 E0` resets the absolute counter. A negative `E` retracts filament to prevent stringing.

## Temperatures

- `M104 S210` set nozzle temperature and continue.
- `M109 S210` set and **wait** until reached.
- `M140 S60` / `M190 S60` the same for the heated bed.
- `M106 S255` fan full speed (0 to 255), `M107` fan off.

Extruding below about 170 degrees can damage the extruder (lint-extrude_cold). Set the temperature first, and wait with `M109`.

## Homing and bounds

`G28` homes the axes. Moving without homing means the printer does not know where it is (lint-no_homing). Positions outside the bed or height are flagged (lint-out_of_bounds).

## Typical start

```gcode
G28            ; home
M140 S60       ; bed
M104 S210      ; nozzle
M190 S60
M109 S210
G92 E0
M83            ; relative E
G1 X10 Y10 Z0.3 F3000
G1 X100 E8 F1200
```

Marlin, Klipper and Bambu share most of this. Vendor extras are covered in bambu-a2l.
