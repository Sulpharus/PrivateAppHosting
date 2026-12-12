---
title: G-code basics
group: basics
tags: [g-code, basics, words, comments, m-codes]
synonyms: [Grundlagen, Einstieg, Befehle, commands, Zeile, line, Wort, word, Kommentar, comment, semicolon, Semikolon, Parameter]
---
G-code is a plain text program for a machine. Each line is a block of words, and each word is one letter plus a number: `G1 X10 Y5 F1200`. The letter says what the word means, the number is its value.

## Words

- `G` selects a motion or a mode (`G0`, `G1`, `G2`, `G90`).
- `M` is a machine function: spindle, fan, heater, program end (`M3`, `M5`, `M104`, `M2`).
- `X Y Z` are axis targets, `A B C` rotary axes, `E` the extruder on 3D printers.
- `F` is the feed rate, `S` the spindle speed or temperature, `I J K R` describe arcs, `P` is a parameter such as a dwell time.

Most letters are modal: `G1` stays active until another motion code replaces it, and `F` stays until you set a new one. Only write what changes.

## Comments

A comment starts with `;` and runs to the end of the line, or sits in parentheses `( like this )`. Controllers ignore comments. Some firmwares use `(MSG, text)` or `M117 text` to show messages.

## Useful commands

- `G4 P500` dwell (wait). The unit of `P` depends on the firmware: milliseconds on most 3D printers, seconds on GRBL-like controllers. Check the dialect.
- `G28` homing: drive the axes to their reference switches.
- `G92 X0 Y0` declare the current position to be X0 Y0 without moving.
- `M0` / `M1` pause the program, `M2` / `M30` end it.

## Example

```gcode
; square, 20 mm side
G21 G90
G0 X0 Y0
G1 X20 F1200
G1 Y20
G1 X0
G1 Y0
M2
```

Dialects differ. Always use commands your firmware knows; the linter flags the rest.
