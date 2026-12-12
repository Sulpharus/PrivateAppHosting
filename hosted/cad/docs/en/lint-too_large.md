---
title: Program too large for full analysis (too_large)
group: lint
tags: [lint, too_large, info]
synonyms: [too large, Diagnose, Prüfung, lint]
---
Code `too_large`, severity info.

## What it means

The program has more moves than the analysis cap (one million). Analysis stopped there and the result is marked as truncated.

## Why it matters

Simulation, the bounding box, the time estimate and the diagnostics only cover the start of the file. Problems in the rest are not found.

## How to fix

Check the rest by splitting the program, or reduce the resolution in CAM (larger tolerance) to get fewer short segments.

## Example

Wrong:

```text
(a file with several million lines)
```

Right:

```text
(split into parts or reduce arcs and points)
```
