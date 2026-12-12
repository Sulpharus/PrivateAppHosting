---
title: Feed rate above the machine maximum (feed_too_high)
group: lint
tags: [lint, feed_too_high, warning]
synonyms: [feed too high, Diagnose, Prüfung, lint]
---
Code `feed_too_high`, severity warning.

## What it means

An `F` value is larger than the highest feed in the machine profile.

## Why it matters

The firmware usually clamps it to its own maximum, so the job runs slower than you planned and the time estimate is wrong. Some setups skip steps instead.

## How to fix

Lower `F` to the machine limit or raise the limit in the profile if the machine really can do it. Remember the unit is mm/min, and 1200 is slow-ish, 12000 is fast.

## Example

Wrong:

```gcode
G1 X100 F60000
```

Right:

```gcode
G1 X100 F5000
```
