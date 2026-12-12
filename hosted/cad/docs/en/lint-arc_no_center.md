---
title: Arc without a centre (arc_no_center)
group: lint
tags: [lint, arc_no_center, error]
synonyms: [arc no center, Diagnose, Prüfung, lint]
---
Code `arc_no_center`, severity error.

## What it means

A `G2` or `G3` has no `I J K` and no `R`, or the start point equals the centre, or `R` is zero or the arc has zero length with `R`.

## Why it matters

Without a centre the arc is undefined. Controllers refuse the line or fall back to a straight move.

## How to fix

Add `I`, `J` (and `K` in other planes) or `R`. A full circle needs `I J`: `R` cannot describe it.

## Example

Wrong:

```gcode
G2 X10 Y0
```

Right:

```gcode
G2 X10 Y0 I-5 J0
```
