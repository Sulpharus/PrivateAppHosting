---
name: sculta
description: Build, check and export 3D parts with Sculta (Sculta-Pipe scripts, watertight CAD kernel in WebAssembly). Use when a task touches hosted/sculta, asks for a 3D model, mechanical part, enclosure, gear, thread, GLB/STL/STEP/3MF/OBJ export, or when an app should generate 3D geometry from an AI prompt.
---

# Sculta in MiniNode

Sculta (github.com/wrong-nebula/sculta, GPL-3.0) is a pure-Rust 3D modelling engine for AI agents.
MiniNode runs its WebAssembly build in the browser as the app `hosted/sculta`; the same engine is
vendored at `hosted/sculta/vendor/` and works in Node (tests) and Workers.

## Where things are

| Need | Use |
| --- | --- |
| Run a script, get invariants, render, export | `hosted/sculta/js/engine.js` (`runScript`, `renderView`, `exportAll`) |
| Let a model write scripts and fix them | `hosted/sculta/js/agent.js` (`buildSystem`, `runAgent`): the engine's error goes back to the model, up to 3 attempts |
| The language reference, always matching the installed engine | `(await getEngine()).spec()` and `.specTopic('deform'\|'curves'\|'uv'\|'remesh'\|'scene')` |
| A quick check from a shell | `node -e` with `loadSculta(bytes)` from `hosted/sculta/vendor/sculta-engine.mjs`, or upstream `npx -y sculta-3d eval --strict ...` |
| Use the engine in another hosted app | copy the pattern: vendor the `.wasm` and the loader, `"wasm": true` in `mininode.json`, fetch the bytes yourself (`loadSculta(arrayBuffer)`) |

## Working loop (what the in-app assistant does too)

1. Write the whole part as one script; scalars on top (`w = 40`), `units("mm")` first, Z up, build plate at z = 0.
2. Evaluate strictly. A failure auto-rolls back and the error names the fix (`unknown function 'foo' (did you mean 'box'?)`, `empty result: ... cutter ...`). Fix exactly that.
3. Read the observation (`WT=ok NM=0 B=0`, `bbox`, `vol`, `g`), run `session.lint()` (contact graph, craftsmanship findings), render one view, then export.
4. Never deliver a part that is not watertight (`WT=ok NM=0`).

## Rules that prevent broken geometry (verified against engine 0.4.6)

- **Transform order:** `prim(...) | rot(...) | move(x,y,z)`. `prim(..., at=(x,y,z)) | rot(...)` rotates around the world origin: `box(2,1,1, at=(5,0,0)) | rot(0,0,90)` ends at y = 5, not at x = 5.
- **Through-cuts** use a cutter longer than the part (4 thick plate, 10 long cylinder); a cutter that removes everything fails with `empty result`.
- **Joins with `add()`** overlap by ~0.02 or more; never touch on a plane.
- **`bevel` before `shell`**; `segs=64` on measured bores; walls of printable parts at least 1.2 mm.
- **Selectors are words** (`vertical`, `top_rim`, `outer_rim`, `top`, `sides`), never indices.
- **Helpers start with `_`** (`_hole = ...`) and stay out of the scene; remove stale parts with `del("name")`.
- **Assemblies:** keep parts separate and named, in their assembled positions. Never `add()` parts just to preview them together; the scene export (`exportSceneBytes`, `exportScenePngBytes`) includes all of them.
- **Comments** are `#`, plain ASCII. Units: `m` default; set `units("mm")` for CAD so 3MF/STEP open at the right size (GLB is metres, STL/OBJ keep model units).
- **`on(base, gap=0)`** sets only Z (lowest point = top of `base` + gap); X/Y stay, add `| move(x, y, 0)` to centre.
- **Bolt circle:** `cut(cyl(r, h), at=[(R*cos(2*pi*i/n), R*sin(2*pi*i/n), 0) for i in range(n)])`; a hexagon is `cyl(r, h, segs=6)`.
- **Gear pair:** centre distance `m*(z1+z2)/2`, second gear rotated `180/z2` degrees about Z when `z2` is even, 0 when odd.
- **Threads:** `thread(r_minor, r_major, pitch, turns)`, overlapped into the head, placed with `align_z0`.
- **Materials:** `alpha=` blends, `transmission=` + `ior=` refracts (glass, water), `emissive=` glows; colours are sRGB 0..1; no image textures.
- **Queries as bare statements:** `clearance(a, b)`, `section(part, z)`, `features(part)`; the answers come back as `query:` lines in the report.
- **Open or leaky meshes:** `solidify(t)` for a sheet, `remesh(voxel_size=)` for a leaky closed shell, `bisect(normal=, offset=)` to split with a flat cap (topics `deform`, `remesh`). Strict mode rejects open meshes; never switch it off to get a green run.
- **Does not exist in 0.4.6** although the repository's roadmap mentions it: `assert ...` contracts, the `stdlib` topic, cutaway/wire render modes. `.blend` export needs a local Blender; FBX is not supported; imports drop textures, UVs, rigs. Import budgets: 32 MB, 200,000 faces.
- A session keeps scalars between `eval` calls; MiniNode runs every script in a fresh session so a script is always the full truth.

## Reading list (all read when this skill was written)

Upstream `AGENTS.md`, `SKILL.md`, `llms.txt`, `docs/reference/language-and-formats.md`, `docs/how-to/*`, `docs/tutorials/first-part.md`, `contribute/craftsmanship.md`, `ROADMAP.md` (sculta repo), and `skills/sprite-stacking-stack` (skills repo). Not folded in because MiniNode does not run them: the `sculta-print` crate (18 printer profiles, DFM checks, auto-orientation, AMS 3MF; roadmap tier 1 exists as a separate Rust crate), `sculta-cad`, `sculta-server` (HTTP), `sculta-mcp` (stdio, see the MCP note in `docs/STATUS.md`), GBNF constrained decoding (only for self-hosted models).

## Beyond one part

Sprite-stacking, rigging and destruction pipelines (BoneDry, Flareup) are in the
`sprite-stacking-stack` skill. They need native tools that MiniNode does not run; use that skill
for planning and for the Sculta stage only.

## MiniNode rules that still apply

An app that uses the engine follows `CLAUDE.md` and `hosted/AGENTS.md`: data in tables via
`mn.table`, AI only through `mn.ai`, both language packages, App Kit styling, doctor clean.
