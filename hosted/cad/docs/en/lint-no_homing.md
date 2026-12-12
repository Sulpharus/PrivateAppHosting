---
title: Moving without homing (no_homing)
group: lint
tags: [lint, no_homing, warning]
synonyms: [no homing, Diagnose, Prüfung, lint]
---
Code `no_homing`, severity warning.

## What it means

The first move happens before a `G28` homing command.

## Why it matters

Without homing, the printer does not know where its axes are. Positions are wrong, and the nozzle can crash into the bed or the frame.

## How to fix

Put `G28` before the first move, as the slicer normally does.

## Example

Wrong:

```gcode
G1 X50 Y50 F3000
```

Right:

```gcode
G28
G1 X50 Y50 F3000
```
