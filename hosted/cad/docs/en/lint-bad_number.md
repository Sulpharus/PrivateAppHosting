---
title: Invalid number (bad_number)
group: lint
tags: [lint, bad_number, error]
synonyms: [bad number, Diagnose, Prüfung, lint]
---
Code `bad_number`, severity error.

## What it means

A letter has no number, or the number is broken: `G1 X`, `X1.2.3`, `F-100`. Parameter expressions such as `X[#1+2]` are not evaluated by this tool.

## Why it matters

The controller cannot read the line, and a broken value never becomes a valid position. This tool ignores the word so that it never puts NaN into the toolpath.

## How to fix

Write a plain decimal number with a dot. Remove the stray sign or dot. Replace expressions with computed values.

## Example

Wrong:

```gcode
G1 X1.2.3 F-100
```

Right:

```gcode
G1 X1.23 F100
```
