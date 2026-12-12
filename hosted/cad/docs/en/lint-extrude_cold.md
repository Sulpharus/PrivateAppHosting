---
title: Extruding with a cold nozzle (extrude_cold)
group: lint
tags: [lint, extrude_cold, error]
synonyms: [extrude cold, Diagnose, Prüfung, lint]
---
Code `extrude_cold`, severity error.

## What it means

The program pushes filament (`E` moves forward) while the hotend temperature is below about 170 degrees, or was never set.

## Why it matters

The firmware protects the extruder by refusing cold extrusion, and the print stops or the lines are skipped. Without the protection the extruder grinds the filament.

## How to fix

Set the temperature before the first extruding move, and use `M109` to wait for it.

## Example

Wrong:

```gcode
G1 X50 E5 F1200
```

Right:

```gcode
M109 S210
G1 X50 E5 F1200
```
