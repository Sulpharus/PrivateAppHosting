# CAD: G-code editor, AI that builds parts, professional CAD features

Status: approved by the owner 2026-12-12. Scope of this document: the whole programme and the
detailed design of phase 1a. Later phases get their own design before they start.

## Intent

The owner wants to make an object (by hand or with AI, in G-code or in CAD) and export a file the
machine runs as it is: G-code for printers and CNC, STEP/STL for exchange. The AI must understand
CAD and G-code well enough to produce complex parts, not toy shapes. Assembling parts must feel like
a professional CAD (intuitive controls). Everything must be findable in documentation by meaning.
The owner left the technical route to me ("choose the best option").

## Goals

- A real G-code editor: highlighting, line numbers, live lint per dialect, hover help, simulator with
  3D toolpath, line-to-move sync, time/material/extent estimates, exact download for the machine.
- CAM from drawings and models (profile, pocket, drill, face), and an FDM slicer, so the AI can go
  from a part to a runnable program without typing thousands of lines.
- AI on the new proxy (aliases, tiers, fallback, own keys; no hard-coded provider): edits G-code as
  validated patches, calls generators, and checks its own output with the linter and simulator,
  retrying on errors (the Sculta agent loop, ADR 0036).
- Semantic documentation inside the app (de/en), also used as the AI's knowledge.
- Later: STEP export (true B-rep), a feature tree, fillet/chamfer/shell/revolve/sweep/loft, patterns,
  assemblies with mates, based on a researched feature matrix of the market leaders.

## Non-goals and anti-goals

- No sending to machines over USB/network (Web Serial, OctoPrint, Moonraker) in phase 1.
- No claim of parity with SolidWorks/Fusion. Each phase lists what it covers and what it does not.
- No G-code the app has not linted and simulated: an unchecked program on a real machine can crash a
  tool or a hotend. Dialect and machine limits are explicit, never guessed silently.
- No new runtime libraries in phase 1 (the app is static, no build step, ADR-conform).

## Approaches (kernel)

1. **Extend the mesh CSG kernel.** Cheapest, no download. Cannot produce true STEP (only facets), no
   exact fillets or face selection. Fine for G-code and STL, not for the STEP requirement.
2. **Sculta WASM (vendored, 1.6 MB).** Already in the repo, watertight, scripts are AI-friendly, lists
   STEP export. Unverified: whether its STEP carries analytic surfaces or only facets, and whether
   it has fillet/shell. Second paradigm (script) beside the editor's operations.
3. **OpenCascade WASM (prebuilt, vendored, in a worker).** Real B-rep: fillet, shell, loft, sweep,
   STEP AP214. Cost: roughly 10 MB wasm (Brotli smaller), LGPL, a rewrite of the model layer.

**Pick:** phase 1 needs no kernel decision (G-code works on toolpaths and meshes), so it ships first.
Phase 2 opens with a measured spike (STEP fidelity, fillet/shell, size, load time of 2 and 3, on the
real gate). Expectation, to be confirmed: OpenCascade in a lazily loaded worker for B-rep and STEP,
the existing mesh path kept for fast preview and slicing. If the spike shows Sculta's STEP is exact,
Sculta wins on cost and the AI script path.

## Phase plan

| Phase | Content | Done when |
| --- | --- | --- |
| 1a | G-code editor, linter, dialects, simulator, 3D toolpath, estimates, docs search, AI patch/lint loop, export | editor + AI edits a real program, lint/simulate tested, e2e |
| 1b | CAM: profile, pocket, drill, face, tabs, ramps, post-processors, machine profiles | AI runs CAM ops from a drawing; output simulated |
| 1c | FDM slicer: perimeters, infill, top/bottom, supports, brim, retraction, Marlin/Klipper | a cube and a bracket slice and simulate with plausible time/filament |
| 2 | Kernel spike, STEP export, AI builds complex parts through a feature script/ops | STEP opens in another CAD (checked by re-import), AI part set |
| 3 | Market research (Fusion, SolidWorks, Onshape, FreeCAD, Shapr3D, Inventor, Rhino): matrix, then features and assemblies with mates | matrix in docs, each implemented row has a test |

Honest scale note: each phase is a separate reviewed PR. Phase 3 is open-ended; it will be done
row by row from the matrix, not as one drop.

## Phase 1a design

**Editor** (`hosted/cad/js/gcode/`, own module, no library): textarea over a highlighted layer,
gutter with line numbers and diagnostics, find/replace, undo from the browser, large files (100k
lines) through virtualised rendering. Hover or `F1` on a word opens its doc entry.

**Dialects and machine profiles**: `bambu`, `marlin`, `klipper`, `grbl`, `fluidnc` (GRBL 1.1 syntax plus FluidNC extensions), `linuxcnc`, `fanuc-like` as data
(codes, parameters, ranges, modal groups). A machine profile (table `machines`: dialect, bed or
travel limits, max feed, spindle range, tool table, start/end blocks) drives linting. Owner's machines
(2026-12-12): Bambu Lab A2L (build volume 330 x 320 x 325 mm per Bambu's blog; dialect `bambu` =
Marlin-like plus Bambu's own codes; details from memory, to be checked against Bambu's wiki and real
files before the linter rejects anything). Output is plain `.gcode`; the `.gcode.3mf` wrapper
(zip with the G-code, plate metadata and thumbnail, as Bambu Studio sends it) is a later option.
CNC: V1 Engineering Lowrider V4 on a Jackpot3 (ESP32, FluidNC), usable area 800 x 1250 mm by default
(editable, the owner says the size may change; 6 drivers: X, Y0, Y1 (auto-squared), Z0, Z1, one
shared auxiliary axis; Z homes upward). Source: the owner's "Modular CNC Workshop" plan. The profile
carries swappable heads, each with its own rules for the linter, simulator and CAM:
router (M3/M5 only if wired), laser (M4 dynamic power, `S0` disable), oscillating knife on a
tangential C axis (post-processor: C = atan2(dy, dx), Z lift on corners over 25 degrees, +/-360 deg
limit), tufting gun (M3/M5 as trigger: plunge first, M5 before retract), pick-and-place (M8/M9 vacuum),
rotary A axis (Y mapped to degrees), pyrography and foil stamping (spring-loaded, temperature), mist
and vacuum outputs. A FluidNC `config.yaml` can be pasted to fill axis limits and rates. FluidNC
specifics are from the plan and memory; verify against the FluidNC wiki while implementing.
Profiles start with these two; others stay selectable.

**Parser/simulator**: extends `readGcode` in `io.js` into a full interpreter: modal state, G17-19,
G20/21, G90/91, G91.1, G92, G54-59, G2/G3 with I/J/K and R, G4, canned cycles G81-G83, M3/4/5,
M104/109/140/190, M82/83, retractions (G10/G11, firmware retract), tool changes, F/S. Output: moves,
bounding box, time (with acceleration estimate and a stated error band), filament/stock volume,
warnings with line numbers. Tested against hand-computed programs.

**Preview**: reuse `view3d.js` for lines coloured by feed, type (rapid/cut/extrude) or layer; a scrub
slider, line selection highlights the move and vice versa; machine bounds box.

**AI** (`js/gcode/ai.js`): knowledge pack from `docs/` (same files the search uses); the model answers
with text plus operations: `replace_lines`, `insert`, `delete`, `generate` (calls CAM/slicer once
they exist). The app validates, lints and simulates the result, feeds errors back (max 3 rounds),
and shows a diff to accept. Model chosen from the proxy's aliases, not hard-coded.

**Documentation**: `hosted/cad/docs/{de,en}/*.md` with front matter (title, tags, synonyms), shipped
with the app. Search in the browser without libraries: BM25 over title/tags/body, a curated synonym
and concept map ("Schruppen" = roughing = pocket clearing), typo tolerance by trigrams, de/en. An
"Ask the docs" button sends the top sections to the AI for a cited answer. This is semantic in
effect, not vector embeddings; embeddings need an endpoint the proxy does not have yet (open).

**Data**: tables `machines`, `gcode_files` (id, project, name, dialect, machine, text in `mn.files`
for large programs); old kv untouched. New numbered migration in `db/`.

**Export**: download with the dialect's extension (`.gcode`, `.nc`, `.ngc`), line endings and header
per machine profile, saved to `mn.files`. Exact bytes, no reformatting.

**Wiki/docs rules**: wiki article, `neuigkeiten.md`, `docs/ai/` knowledge entry; i18n de+en; doctor ok;
e2e `e2e/cad.spec.ts` extended; reviewer subagent before push.

## Constraints

CLAUDE.md and hosted/AGENTS.md apply (tables for lists, RLS, no raw colours, 44 px targets, focus
styles, de/en). No real stack in this session: pgTAP and real-AI behaviour will be marked unverified
in STATUS.md as in earlier phases.

## Left to the builder

Highlighter details, virtualisation thresholds, exact diagnostics wording, canned-cycle subset
beyond G81-G83.

## Open for the owner

None blocking. Later: `.gcode.3mf` wrapper for the A2L, sending to machines.
