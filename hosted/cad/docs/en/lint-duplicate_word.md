---
title: Same letter twice in one line (duplicate_word)
group: lint
tags: [lint, duplicate_word, error]
synonyms: [duplicate word, Diagnose, Prüfung, lint]
---
Code `duplicate_word`, severity error.

## What it means

A line contains the same letter two times, for example two `X` words or two `F` words.

## Why it matters

The controller either rejects the line or uses only one of them. It is almost always a copy and paste error.

## How to fix

Keep the value you want. If you wanted two moves, split them into two lines.

## Example

Wrong:

```gcode
G1 X10 X20 F1000
```

Right:

```gcode
G1 X20 F1000
```
