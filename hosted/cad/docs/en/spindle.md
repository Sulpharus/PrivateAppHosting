---
title: Spindle and laser power (M3, M4, M5, S)
group: machine
tags: [spindle, m3, m4, m5, s, rpm, laser, router]
synonyms: [Spindel, Fräser, Drehzahl, stoppen, anhalten, ausschalten, einschalten, stop, start, rpm, Laser, Leistung, power, Oberfräse, router, dynamic]
---
The spindle (or router, or laser) is switched with M-codes, and `S` sets its speed in revolutions per minute (or laser power).

## Commands

- `M3 S12000` start clockwise at 12000 rpm.
- `M4 S12000` start counter-clockwise. In GRBL-like firmware with laser mode, `M4` means dynamic power: the controller scales power with the actual speed, so corners are not burned.
- `M5` **stop the spindle**. Put it before tool changes, at the end of the program and before leaving the machine.
- `S` alone changes the speed while running.

```gcode
M3 S12000     ; start
G4 P2         ; wait to reach speed (seconds on GRBL-like controllers)
G1 Z-1 F300
G1 X50 F1200
M5            ; stop
```

## Limits

Each machine profile has a minimum and a maximum `S`. A value outside is flagged (lint-spindle_range). Many spindles accept a speed as a PWM or analogue signal, which the firmware scales between its configured minimum and maximum.

## Safety

Cutting with the spindle off breaks tools (lint-spindle_off_cut). If your router is switched by hand, turn the profile option off, so the linter does not warn. Always end programs with `M5`. A laser should be off (`M5`, or `S0`) during every travel move.

Firmware details (laser mode, speed ranges) differ: see fluidnc-lowrider and check the firmware documentation.
