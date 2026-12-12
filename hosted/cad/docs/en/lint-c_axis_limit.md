---
title: C axis beyond its limit (c_axis_limit)
group: lint
tags: [lint, c_axis_limit, error]
synonyms: [c axis limit, Diagnose, Prüfung, lint]
---
Code `c_axis_limit`, severity error.

## What it means

With the tangential knife head (otk), a `C` angle is larger than the limit in the profile (default 360 degrees).

## Why it matters

The knife head cannot turn further. Cables wind up or the mount hits its stop, and the knife drags sideways through the material.

## How to fix

Keep `C` within the limit. Lift the knife and rotate back, or split the program into parts that stay within one turn.

## Example

Wrong:

```gcode
G1 C720 F2000
```

Right:

```gcode
G1 C180 F2000
```
