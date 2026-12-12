---
title: Cutting with the spindle off (spindle_off_cut)
group: lint
tags: [lint, spindle_off_cut, warning]
synonyms: [spindle off cut, Diagnose, Prüfung, lint]
---
Code `spindle_off_cut`, severity warning.

## What it means

The program makes a cutting move while the spindle was not started with `M3` or `M4` (or was stopped with `M5`). The check only applies when the profile says the spindle must be controlled by the program.

## Why it matters

A tool pushed into material without turning breaks or burns. For a laser nothing is cut.

## How to fix

Start the spindle with `M3 S...` before the first cut and wait for it to spin up. If your router is switched by hand, turn the "program starts the spindle" option off in the profile.

## Example

Wrong:

```gcode
G1 Z-1 F300
```

Right:

```gcode
M3 S12000
G4 P2
G1 Z-1 F300
```
