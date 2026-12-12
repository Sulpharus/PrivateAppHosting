---
title: Heads: router, laser, knife, tufting, pick and place, rotary, pyrography
group: machine
tags: [heads, router, laser, otk, tuft, pnp, rotary, pyro]
synonyms: [Köpfe, Werkzeugkopf, Fräser, Laser, Messer, Tangentialmesser, tangential knife, Tufting, Pick and Place, Rotationsachse, Brandmalerei, pyrography, C-Achse, C axis, drehachse]
status: unverified
---
This article is **unverified**. It describes the owner's heads in general terms from memory; check your own config and tool documentation.

A head is a tool you mount on the machine. The profile lists which heads exist, so the app can offer matching commands and checks.

- **router**: a spindle with a cutter. `M3 S...`, `M5`. Feed and plunge rules apply (see spindle, feed).
- **laser**: power with `S`, use `M4` for dynamic power in GRBL-like laser mode so corners do not burn. Switch off for travel moves.
- **otk** (oscillating tangential knife): the blade must point along the path. A rotary axis `C` turns the knife to the path direction. The profile has a limit for `C` (360 degrees). Beyond it a cable or the mount may bind (lint-c_axis_limit). Lift the knife and turn at sharp corners instead of dragging it.
- **tuft**: a tufting gun. Treat like a router with its own on/off command; check the tool documentation.
- **pnp** (pick and place): move over the part, lower, switch the vacuum or gripper, lift. The on/off commands come from your own macros.
- **rotary**: a rotary axis, often `A`, replacing Y for round work. Units are degrees; feed is then in degrees per minute in the controller's terms. Check the firmware.
- **pyro** (pyrography): a heated pen. A slow feed controls the burn; treat heat-up and cool-down times as part of the program.

Because heads are switched through the machine's own macros or M-codes, always test with a dry run above the material.
