---
title: Cutting move without a feed rate (feed_missing)
group: lint
tags: [lint, feed_missing, error]
synonyms: [feed missing, Diagnose, Prüfung, lint]
---
Code `feed_missing`, severity error.

## What it means

A `G1`, `G2` or `G3` was reached before any `F` was ever set.

## Why it matters

The controller has no valid feed. Some use the last feed from an earlier job, some refuse the move. Neither is predictable, and a wrong guess can be much too fast for the cutter.

## How to fix

Write an `F` on or before the first cutting move. It stays active afterwards.

## Example

Wrong:

```gcode
G1 Z-1
G1 X50
```

Right:

```gcode
G1 Z-1 F300
G1 X50 F1200
```
