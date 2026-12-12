---
title: Units, distance mode and planes
group: basics
tags: [g20, g21, g90, g91, units, absolute, relative, plane]
synonyms: [Einheiten, Zoll, inch, Millimeter, millimetre, absolut, relativ, inkremental, incremental, Ebene, plane, G17, G18, G19, G53, Koordinatensystem]
---
Three modes change how numbers are read. Set them at the start of every program, because the controller may remember them from the last job.

## Units: G20 and G21

`G21` means millimetres, `G20` inches. A wrong unit makes everything 25.4 times too small or too big. The simulator converts to millimetres internally, so a unit change in the middle of a program is shown correctly.

## Distance mode: G90 and G91

`G90` absolute: `X10` means the position 10. `G91` relative: `X10` means move 10 further. Relative mode is handy for repeated passes, but one forgotten `G91` shifts the rest of the program. Switch back with `G90`.

```gcode
G21 G90
G0 X10 Y10
G91
G1 X5 F600     ; now at X15
G90
G1 X5          ; back to X5
```

On 3D printers the extruder has its own mode: `M82` absolute `E`, `M83` relative `E` (see fdm-basics). `G91` changes X, Y, Z; check whether your firmware also changes E.

## Plane: G17, G18, G19

The plane decides where arcs are drawn: XY, XZ or YZ (see g2-g3).

## Machine coordinates: G53

`G53 G0 Z0` moves in machine coordinates, ignoring work offsets. Commands that use `G53` may legitimately go below zero.

## Work offsets

`G54` to `G59` select stored work coordinate systems (GRBL-like controllers). `G92` sets an offset temporarily on printers. Know which one your machine uses.
