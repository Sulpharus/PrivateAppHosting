---
title: FluidNC and the Lowrider V4
group: machine
tags: [fluidnc, lowrider, cnc, jackpot, grbl, config]
synonyms: [Fräse, CNC, Lowrider, Jackpot, GRBL, config.yaml, Konfiguration, Arbeitsbereich, canned cycles, Bohrzyklus, G81, Werkzeugwechsel, M6]
status: unverified
---
This article is **unverified**: the facts come from memory and the owner's plan. Check FluidNC's documentation before relying on them.

## The machine

The Lowrider V4 is a large CNC router, run here by FluidNC on a Jackpot3 controller board. The built-in profile uses a work area of 800 x 1250 mm in X and Y and Z from -100 to 100, a feed limit of 5000 mm/min and a spindle limit of 24000 rpm. These are editable defaults. The real limits live in your FluidNC `config.yaml` (`max_travel_mm`, `max_rate_mm_per_min`, `acceleration_mm_per_sec2`). The profile editor can import them.

## Dialect

FluidNC speaks a GRBL-compatible G-code: motion (`G0 G1 G2 G3`), units and planes, work offsets `G54` to `G59`, probing `G38.x`, spindle `M3 M4 M5`, coolant `M7 M8 M9`. It does **not** support canned cycles such as `G81` (drilling) or `G73`. Write the moves out, or let CAM do it. The linter warns about them.

## Heads

The machine can carry different heads (router, laser and so on). The heads are described in heads. Which M-codes switch them is part of your own config and macros.

## Practical advice

- Start with `G21 G90 G17 G94`.
- Send a `$H` or your own homing routine before work, if your config has homing switches.
- A tool change `M6` is normally handled by a macro or by hand; check what your config does.
- End with `M5`, a lift, and `M2`.

```gcode
G21 G90 G17 G94
M3 S12000
G0 X10 Y10 Z5
G1 Z-1 F300
G1 X100 F2000
G0 Z5
M5
M2
```
