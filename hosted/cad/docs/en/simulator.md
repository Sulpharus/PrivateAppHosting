---
title: Simulator and toolpath view
group: tools
tags: [simulator, toolpath, time, preview, 3d]
synonyms: [Simulation, Werkzeugweg, Vorschau, preview, Zeit, estimate, Schätzung, Laufzeit, Ansicht, view, orbit, scrub, Zeitleiste, 3D]
---
The simulator reads the G-code and draws the toolpath in 3D. It does not run a machine and it is not a physical simulation: it shows where the tool goes.

## What you see

- Rapid moves and feed moves in different colours; extruding moves on printers.
- A slider (scrub) along the program. The current line is highlighted in the editor and the other way round.
- The bounding box, the path length, the number of layers and a time estimate.

## How the time is estimated

The estimate adds the length of each move divided by its feed rate, with simple acceleration. Real machines can be slower (look-ahead, firmware limits) or faster. Treat it as a guide, not a promise.

## Large programs

Very long programs are capped. When the limit is reached the view is marked as truncated, and the linter reports lint-too_large. The beginning of the program is still shown.

## Camera

Drag to orbit, scroll to zoom. Everything is in millimetres; inch programs (`G20`) are converted.

## Use it before you run

Check the bounding box against the work area, look for unexpected jumps (a missing `G90`, a wrong sign) and compare the estimate with what you expect. See editor for the diagnostics list.
