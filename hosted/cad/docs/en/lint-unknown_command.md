---
title: Unknown command (unknown_command)
group: lint
tags: [lint, unknown_command, warning]
synonyms: [unknown command, Diagnose, Prüfung, lint]
---
Code `unknown_command`, severity warning.

## What it means

The line has a G or M code that this dialect does not list. The linter does not know it, so it cannot check its parameters.

## Why it matters

Firmware ignores or rejects unknown codes, sometimes with an error that stops the job, sometimes silently skipping a step (a missing heater or spindle command). A typo such as `M33` for `M3` changes the meaning completely.

## How to fix

Check the spelling against the manual for your firmware. If the command is valid for your machine (a custom macro, a newer vendor code), you can keep it; otherwise replace it. Pick the right dialect in the machine profile.

## Example

Wrong:

```gcode
M50 S100
```

Right:

```gcode
M3 S100
```
