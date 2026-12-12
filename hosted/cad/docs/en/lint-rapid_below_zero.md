---
title: Rapid move below Z0 (rapid_below_zero)
group: lint
tags: [lint, rapid_below_zero, warning]
synonyms: [rapid below zero, Diagnose, Prüfung, lint]
---
Code `rapid_below_zero`, severity warning.

## What it means

A `G0` rapid move goes to a negative Z, which on a router is usually inside the material.

## Why it matters

A rapid is not controlled by the feed rate. Rapidly plunging into the material can snap the cutter or damage the part.

## How to fix

Use `G0` only above the material. Plunge with `G1` and a feed. If Z0 is not the top of the material in your setup, check your work offset.

## Example

Wrong:

```gcode
G0 Z-3
```

Right:

```gcode
G0 Z2
G1 Z-3 F300
```
