---
title: Move outside the work area (out_of_bounds)
group: lint
tags: [lint, out_of_bounds, error]
synonyms: [out of bounds, Diagnose, Prüfung, lint]
---
Code `out_of_bounds`, severity error.

## What it means

A target position is below the minimum or above the maximum of an axis in the machine profile.

## Why it matters

The machine may crash into its end stops, lose steps, trip a limit switch and stop mid-job, or (with soft limits on) refuse the line and abort. The ruined part is the smaller cost; a crash can damage the machine.

## How to fix

Move the part or the origin, shrink the toolpath, or fix a missing `G90` (relative mode shifts every later point). If your machine is really larger than the profile says, edit the profile.

## Example

Wrong:

```gcode
G1 X900 F1200   ; machine reaches X800
```

Right:

```gcode
G1 X780 F1200
```
