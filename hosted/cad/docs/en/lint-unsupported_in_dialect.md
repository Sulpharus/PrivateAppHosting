---
title: Command not supported in this dialect (unsupported_in_dialect)
group: lint
tags: [lint, unsupported_in_dialect, error]
synonyms: [unsupported in dialect, Diagnose, Prüfung, lint]
---
Code `unsupported_in_dialect`, severity error.

## What it means

The code exists in other G-code flavours but not in the dialect of your machine, for example a canned drilling cycle `G81` on FluidNC, or `M104` on a CNC controller.

## Why it matters

The controller will reject the line or ignore it. A drilling cycle that is skipped means the holes are never drilled, and the following moves may happen at the wrong depth.

## How to fix

Rewrite the command with basic moves (`G0` and `G1`), or choose a machine profile with the right dialect. CAM post-processors often have an option to expand canned cycles.

## Example

Wrong:

```gcode
G81 X10 Y10 Z-5 R2 F200
```

Right:

```gcode
G0 X10 Y10
G0 Z2
G1 Z-5 F200
G0 Z2
```
