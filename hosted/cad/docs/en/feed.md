---
title: Feed rate (F) and speed
group: motion
tags: [f, feed, feedrate, speed, mm/min, m220]
synonyms: [Vorschub, Vorschubgeschwindigkeit, Geschwindigkeit, speed, tempo, schnell, langsam, slow, fast, mm/min, F, Eilgang, Fräsen, milling]
---
`F` sets the feed rate: how fast the tool moves along the path during `G1`, `G2` and `G3`. The unit is **mm per minute** (inches per minute after `G20`). `F1200` is 20 mm per second.

## Rules

- `F` is modal. It stays until you change it. Set it before the first cut.
- `G0` ignores `F`, it moves at the machine's maximum rapid speed.
- A cutting move without any `F` is an error on CNC machines (lint-feed_missing).
- An `F` above the machine's maximum feed is flagged (lint-feed_too_high). The machine either clamps it or runs into its limit.
- `F0` is not a valid feed on most controllers.

## Choosing a feed

For milling, the feed depends on the material, the cutter, the spindle speed and the depth of cut. Plunge slower than you cut sideways. Start low and increase when the cut sounds and looks good. For 3D printing, the slicer chooses feeds per feature (outer wall slow, infill fast).

## Override

On printers, `M220 S50` scales all feeds to 50 percent until reset with `M220 S100`. On CNC controllers the operator panel usually has a feed override.

```gcode
G1 Z-1 F200     ; plunge
G1 X80 F1500    ; cut
G1 X0           ; still F1500
```

Time estimates in the simulator use your feeds and the machine's acceleration, so they are approximate.
