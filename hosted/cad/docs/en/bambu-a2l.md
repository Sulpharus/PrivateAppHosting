---
title: Bambu Lab A2L
group: machine
tags: [bambu, a2l, 3d-printer, m620, ams, m1002]
synonyms: [Bambu Lab, A2L, Drucker, 3D-Druck, AMS, Filamentwechsel, filament change, Bambu Studio, Bauraum, build volume]
status: unverified
---
This article is **unverified**. The facts come from memory and the owner's plan; check Bambu's documentation before relying on them.

## Build volume

The built-in profile assumes a build volume of 330 x 320 x 325 mm and a maximum speed of 30000 mm/min. These are editable defaults, not measured values. Compare them with Bambu's specification and edit the machine profile.

## Where the G-code comes from

Bambu Studio and Orca-style slicers write the G-code and put it into a project file. The start and end blocks contain machine-specific lines (calibration, purge, filament handling). Editing them can break a print: change the moves, not the start block, unless you know what a line does.

## Vendor commands

The dialect accepts commands seen in Bambu files, for example `M620`/`M621` (filament change related), `M1002` (a text command), `M73` (progress), `M400` (wait for moves to finish), `M900` (pressure advance, from the Marlin family), `G29.1`, `G39`. What exactly each does depends on the firmware version. Check Bambu's documentation and test with a small job. The linter treats commands it does not know as warnings, not errors.

## Practical advice

- Keep `M82`/`M83` as the slicer wrote them.
- Do not remove homing or levelling lines from a file the slicer made.
- Use the simulator to look at the toolpath and estimated time, and the linter for temperatures and bounds.
- Export is byte exact, see export.

See also fdm-basics for the general commands.
