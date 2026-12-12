---
title: Spindle speed outside the allowed range (spindle_range)
group: lint
tags: [lint, spindle_range, error]
synonyms: [spindle range, Diagnose, Prüfung, lint]
---
Code `spindle_range`, severity error.

## What it means

The `S` value on `M3` or `M4` is below the minimum or above the maximum spindle speed of the machine profile.

## Why it matters

Above the maximum the firmware clamps or runs the spindle beyond its rating. Below the minimum the spindle may stall or the laser stays off. Either way the cut does not match your plan.

## How to fix

Use a value within the range. Check the profile limits if you are sure the machine allows more.

## Example

Wrong:

```gcode
M3 S30000
```

Right:

```gcode
M3 S18000
```
