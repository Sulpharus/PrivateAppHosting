# CAD

Construction plans and 3D models for 3D printing and CNC machining, with an AI assistant that
works on the same project. Static HTML with ES modules, no build step and no libraries; the look is
the MiniNode App Kit with the amber accent. Built on MiniNode (not ported from an export).

## What it does

- **Projekte:** a list with a drawing thumbnail, search, filters (category, purpose), multi-select
  (checkboxes, Shift ranges, a sticky bar to move or delete), a context menu (right-click or "…")
  and keyboard shortcuts (`n`, `/`, `j`/`k`, `x`, `e`, `Delete`, `?`).
- **Editor, Zeichnung (2D):** line, polyline, rectangle, circle, arc (three points), dimension
  (horizontal, vertical, aligned) and text. Grid and point snapping (end, middle, centre, quadrant),
  Shift for horizontal/vertical, pan and zoom with mouse, touch or space-drag. Exact input in the
  coordinate field (`x,y`, `@dx,dy`, `length<angle`, a bare length along the cursor; a semicolon
  allows a decimal comma: `12,5;4`) and in the properties panel (every value, shown in mm or inches).
  Line styles (solid, centre, hidden, construction), move/rotate/mirror/array with exact values,
  duplicate, undo/redo (100 steps).
- **Editor, 3D-Modell:** box, cylinder, sphere, cone and extrusions of closed sketch shapes, each as
  material or as a hole (subtracted with CSG, `js/solid.js`). WebGL view with orbit, pan, zoom,
  presets and picking. Model facts: size, volume, weight from the density, a build-volume check,
  open edges of imported meshes and overhangs over 45°.
- **Gewinde:** true ISO 68-1 metric threads (60° flanks, crest P/8, root P/4, minor d − 1.0825·P)
  modelled as a helix, not a texture: external (bolt) or internal (subtracted, a tapped hole),
  ISO coarse pitches M2–M36 or any custom size and pitch, left-hand, a print clearance (bolts get
  thinner, holes wider; pitch 0.2 mm up to a quarter of the diameter, at most 400,000 triangles),
  run-out over half a turn at both ends. As many segments per turn as keep the chord error under
  0.002 mm, so slicers and CAM get the real flanks. The thread mesh is closed with every vertex
  shared exactly (each edge used twice, checked for 40 size, length, hand and clearance
  combinations in `test/solid.test.js`); after CSG (a thread cut into a block) the export is welded,
  so it stays watertight.
- **Darstellung Schnell / Realistisch:** "Schnell" is smooth shading in the material colour.
  "Realistisch" (`js/view3d.js`, WebGL 1) is physically based lighting (GGX), soft shadows from a
  2048² shadow map (16 samples), reflections of a studio environment on metal and gloss, a
  mirroring floor, tone mapping, and procedural surfaces: layer lines at the layer height for
  printed plastics, brushed or milled metal, grain, wood. 14 materials (PLA, PETG, ABS, TPU, resin,
  aluminium milled/anodised, steel, stainless, brass, copper, wood, acrylic) with a free colour per
  solid; hole walls take the material of the part they cut. Materials only change the look, never
  STL or G-code.
- **Baugruppen (assemblies):** solids can form parts (`model.groups`, `solid.group`); a part's holes
  cut only that part, so parts that fit into each other stay separate solids (`combineByPart`).
  - Import several STL/OBJ files at once: each becomes a part, either at the coordinates in the files
    (assemblies exported together) or side by side.
  - "Projekt einfügen" copies the solids of another project in as editable parts (imported meshes and
    G-code are copied into this project's files); the other project stays unchanged.
  - Select a part by clicking it; move it by exact ΔX/ΔY/ΔZ, turn it about its centre, give it one
    material, hide it, dissolve it, delete it (second tap), or export it alone as STL. Single solids
    of a part stay editable from the list of solids.
  - "Passung prüfen" (in the worker): for every pair of parts whose boxes touch, the volume they
    share; overlaps are listed with their size and drawn red through the parts.
  - The assistant can make, move, turn and change parts (`make_group`, `move_group`,
    `rotate_group`, `set_group`, `ungroup`, `delete_group`).
- **Watertight export:** STL and OBJ exports are welded (`weld` in `js/solid.js`): CSG T-junctions
  are removed, every edge is shared by exactly two triangles and equal positions are equal numbers.
- **Zeichnung aus 3D:** front, top, left/right and isometric views with hidden edges dashed
  (software depth buffer), first- or third-angle placement, overall dimensions and centre lines of
  holes along Z (`js/projection.js`). Generated lines are tagged and replaced when made again.
- **Import:** STL (binary/ASCII) and OBJ as meshes, DXF R12 (lines, circles, arcs, polylines, text)
  into the drawing, G-code (G0–G3, G20/G21, G90/G91) as a toolpath that can be copied into the drawing.
- **Export:** STL (binary, mm) and OBJ of the combined model; DXF and SVG of the drawing; G-code for
  contours (outside/inside/on the line, step-downs, circles up to the cutter size drilled); PDF through
  the print view.
- **Drucken:** `?drucken=<id>`: the sheet at its real size (A4–A2, portrait/landscape, standard scales,
  "Einpassen"), frame and title block, `@page` margin 16 mm.
- **KI-Assistent:** the person describes a change; `mn.ai.json` returns a reply and a list of
  operations (the same ones the editor uses, `js/model.js`), validated, previewed in green and applied
  only on "Übernehmen" (one undo step). It sees the project as compact JSON with ids, the selection,
  printer and CNC settings. Model: "Genau" = `claude-sonnet` (default, because exact numbers matter),
  "Schnell" = `gemini-flash`; budget 5 € a month.
- **First start:** an empty state with "Erstes Projekt anlegen" and "Mit Beispieldaten ausprobieren"
  (a bracket for 3D printing with generated views and a cover plate for the CNC router, chip
  "Beispiel", removable in one step), three one-time tips in the editor, "?" help sheets.
- **Undo and history:** single deletes undo from the toast; projects go to the Papierkorb for 30 days
  (purged on start); a version snapshot when the editor is left and every ten minutes, last 20 kept,
  restorable from "Verlauf".
- **Settings:** units, grid, projection method, paper, printer build volume and density, CNC
  defaults, AI model, categories (rename, colour, order, archive), backup export/import, Papierkorb,
  delete all (type "löschen"), account link and sign-out, reset tips.

## G-code

The third editor mode, "G-Code" (`js/gcode/`, mounted by `workspace.js`), for the owner's two machines.
Programs are text; nothing is generated or reformatted behind the person's back.

- **Editor:** line numbers, syntax colours, live lint per dialect (error, warning, hint, shown in the
  gutter, under the code and in the tab "Meldungen"). Files are listed, renamed, deleted, imported and
  exported per project; saved automatically. If the last save fails when the project is left, the
  text stays as an unsaved draft in memory (`js/gcode/drafts.js`) and comes back, in G-code mode,
  the next time the project opens; the page asks before unloading with unsaved changes.
- **Simulator:** the tab "Werkzeugweg" draws the toolpath in 3D (orbit, top, front, right), coloured by
  move type, feed or layer, with a slider "Simulation" that steps through the moves and keeps the
  editor line in sync (click a segment to jump to its line). Estimates: time, path length, extents,
  cutting length or filament, layers. The time is a planning figure from feeds and acceleration, not a
  measurement.
- **Docs:** `docs/{de,en}/*.md` (30 German and English articles: commands, dialects, machines, lint
  codes) with a generated `docs/index.json`; searchable in the tab "Doku" (BM25 + synonyms + trigram,
  German and English) and with F1 on the command under the cursor. Articles carry `status: unverified`
  where the facts are not yet checked against the maker's documentation.
- **AI (tab "KI"):** the model sees the program (a window of it for long ones) and the lint result and
  answers with a validated patch (`js/gcode/ai.js`: line edits against the current text, checked
  against a schema). The app applies the patch to a copy, lints before and after, feeds new errors back
  for up to three rounds, and shows a diff with the counts. Nothing changes until "Übernehmen" (one
  undo step; "Trotzdem übernehmen" asks first when the proposal brings new errors; a stale proposal
  is refused). "Doku fragen" answers from the docs index with sources. Program text is data, never
  instructions: the prompt wraps it in random markers. Models: `claude-sonnet` (default),
  `gemini-flash`, `gemini-pro` through the app's manifest aliases.
- **Line endings and encoding:** the editor splits at CRLF, LF and CR and writes one line ending
  back (`js/gcode/editor-model.js`): CRLF if the text has any CRLF, else LF. A file with only CRLF
  or only LF round-trips byte for byte; mixed endings become CRLF, CR-only endings become LF. An
  import is saved at once, so this applies to the stored file. A BOM is kept. A file that is not
  UTF-8 is read as Windows-1252 and saved and exported as UTF-8.
- **Export:** the editor text as is (`js/gcode/export.js`): no reformatting, no header, no BOM
  added; only a missing final newline is added, and line breaks become CRLF when the machine says
  so. File name
  from the program name (`.gcode` or the dialect's extension). Export with errors, or of a program checked only in part (over 1,000,000 moves), asks first.

**Dialects:** `bambu`, `marlin`, `klipper`, `fluidnc`, `grbl`, `linuxcnc`, `fanuc` (Fanuc-like),
data in `js/gcode/dialects.js` (known commands, parameters, dwell unit, doc ids).

**Machines** (`js/gcode/machines.js`): two built in, copyable and then editable:

- *Bambu Lab A2L* (dialect `bambu`, FDM): build volume 330 x 320 x 325 mm as a starting value.
- *Lowrider V4 (FluidNC)* (V1 Engineering Lowrider CNC V4, FluidNC with Jackpot3, dialect `fluidnc`):
  work area X 0..800, Y 0..1250, Z -100..100 mm as a starting value; heads router, laser, otk
  (oscillating knife on the C axis), tuft, pnp (pick and place), rotary, pyro.

The person adds custom machines in "Maschinen verwalten" (dialect, work area, feeds and acceleration,
spindle range, heads, line ending), and can import a FluidNC `config.yaml` into the form (it reads
`max_travel_mm`, `max_rate_mm_per_min` and `acceleration_mm_per_sec2` per axis; the person checks the
values before saving). The built-in numbers are defaults, not measurements.

**Limits**

- The analysis stops after `DEFAULT_MAX_MOVES` = 1,000,000 moves; the result then has `truncated`
  set, and the UI says that preview, times and lint cover only the first moves. Analysis runs in a Web
  Worker (`worker.js`).
- AI edits work up to `AI_MAX_LINES` = 50,000 lines; above that the AI still answers questions but no
  patch is applied (`tooLarge`). Up to that size the app lints twice per round on the main thread
  (about 0.3 s each).
- The editor keeps a window of at most 2,000 lines in its textarea and virtualises the rest. Ctrl+A,
  copy, cut, paste and typing after Ctrl+A act on the whole program, not only the window; Tab after
  Ctrl+A indents the window lines only.
- Not interpreted: work offsets G54-59, G10, G53, G93, canned-cycle repeats (L), rotary axes A/B.
- The linter ignores what it cannot know and does not replace a dry run.

**Data** (`db/002_gcode.sql`, private per person): `machines` (name, dialect, `profile` jsonb) and
`gcode_files` (project, name, dialect, machine or built-in machine id, size). The program text is
a file in `mn.files` at `projects/<project id>/gcode-<file id>.<ext>`, removed with the project.

**Module map:** pure and tested: `parse.js`, `dialects.js`, `machines.js`, `analyze.js`, `analysis.js`
(result handling), `lint.js`, `highlight.js`, `editor-model.js`, `projection3d.js`, `export.js`,
`ai.js`, `ids.js`, and `js/docs/search.js`. UI: `editor.js`, `toolpath.js`, `sheet.js`,
`machine-form.js`, `docs-panel.js`, `ai-panel.js`, `workspace.js`, with `worker.js` for analysis.

**Tests:** `pnpm --filter @mininode-hosted/cad exec vitest run` (all unit tests, also
`pnpm --filter @mininode-hosted/cad test`); the docs index is rebuilt with
`node hosted/cad/scripts/build-docs-index.mjs` (a test fails when the committed `docs/index.json`
differs); end to end `pnpm e2e e2e/cad.spec.ts` (tests `cad: g-code workspace` and `cad: g-code ai`).

**Not verified yet:** the Bambu and FluidNC command facts and the built-in limits come from memory and
the owner's plan (the docs say so); `db/002_gcode.sql` was not run through pgTAP in the build session
(no Docker; CI's database job runs it); the AI loop ran only against fakes, not a real model; no
program was run on a real machine. The e2e tests could not run in the build session (no Docker); CI runs them.

## Performance (without losing quality)

- The CSG, smooth normals and model facts are built in a Web Worker (`js/worker.js`, `js/scene.js`),
  so the page never freezes; results are cached by geometry (undo, redo, materials are instant), and
  material changes only recolour.
- CSG works on islands: a union or a hole only touches the parts it overlaps (a separate bolt never
  goes through the BSP with a block), which gives the same mesh in a fraction of the time.
- The 3D view draws only on change (no render loop); the shadow map is made only when the geometry
  changes. While the view is dragged in "Realistisch", shadows take one sample and the floor mirror
  pauses; 150 ms after the last movement the full-quality picture is drawn. Exports always use the
  full model.
- Procedural detail finer than about two pixels fades into the roughness it causes instead of
  shimmering, so a part looks the same from afar as it would in reality.
- The 2D canvas draws only what is on screen (bounds cached per entity); placed meshes for picking are
  cached and tested against their bounding box first.
- WebGL contexts and buffers are released when the editor is left.

## Data

`db/001_init.sql`, all private per person:

- `projects`: name, notes, category, purpose (`print`/`cnc`/`drawing`), units, `model` (jsonb: the
  drawing entities, the solids and the sheet; read and written as a whole by the editor), `sample`,
  `deleted_at` (soft delete).
- `categories`: name, colour (`data-cat` names), position, archived, sample.
- `history`: `item_id → projects on delete cascade`, `at`, `by`, `changes` (summary and model snapshot).

`mn.kv`: `settings`, `version`, `seen:<hint>` (three tip flags). `mn.files`:
`projects/<project id>/<solid id>.stl|.nc` for imported meshes (stored as binary STL) and G-code;
removed when the project is purged. Imports need a connection; drawing and editing work offline.

## Code

`js/geom.js` (2D geometry, snapping, typed coordinates), `js/solid.js` (primitives, CSG, volume),
`js/projection.js` (views and hidden lines), `js/io.js` (STL, OBJ, DXF, SVG, G-code), `js/model.js`
(model and operations), `js/ai.js` (prompt, schema, validation) are pure and tested in `test/`.
`js/materials.js` (materials), `js/scene.js` (scene for the view), `js/sketch.js` (2D canvas), `js/view3d.js` (WebGL), `js/worker.js`, `js/editor.js`, `js/print.js`, `js/store.js`
and `js/app.js` are the UI. Imported meshes above 20,000 triangles are not cut by holes (CSG would
freeze the page); they are shown and exported as they are.

## Try it

`pnpm mininode dev hosted/cad --port 8808`, sign in, then "Mit Beispieldaten ausprobieren".
Unit tests: `pnpm --filter @mininode-hosted/cad test`. End to end: `pnpm e2e e2e/cad.spec.ts`.
