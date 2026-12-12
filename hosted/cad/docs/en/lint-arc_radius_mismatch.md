---
title: Arc start and end radius do not match (arc_radius_mismatch)
group: lint
tags: [lint, arc_radius_mismatch, error]
synonyms: [arc radius mismatch, Diagnose, Prüfung, lint]
---
Code `arc_radius_mismatch`, severity error.

## What it means

On a `G2` or `G3` the distance from the centre to the start point is not the same as the distance to the end point (beyond a small tolerance), or the radius `R` is too small to reach the target.

## Why it matters

A real arc has one radius. The controller either rejects the line (GRBL-like firmware reports an arc error), or draws something else than you intended.

## How to fix

Recompute the centre offsets `I J K`, or the target. For `R`, make it at least half the distance between start and end. Remember that `I J` are offsets from the start point, not coordinates.

## Example

Wrong:

```gcode
G0 X10 Y0
G2 X0 Y5 I-10 J0
```

Right:

```gcode
G0 X10 Y0
G3 X0 Y10 I-10 J0
```
