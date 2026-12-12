# CAD G-code editor, simulator and AI (phase 1a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A G-code workspace inside `hosted/cad`: editor with live lint per dialect, simulator with 3D toolpath and estimates, searchable bilingual docs, an AI that edits programs as validated patches, and exact file export for the owner's two machines.

**Architecture:** Pure, tested modules under `hosted/cad/js/gcode/` (parse, dialects, machines, analyze, lint, ai, export) and `hosted/cad/js/docs/` (search); thin UI modules (editor, toolpath, workspace) mounted as a third editor mode `gcode`. Analysis runs in a Web Worker. Data in two new tables plus `mn.files`. AI goes through `mn.ai.json` with the app's manifest aliases.

**Tech Stack:** Static ES modules, no build step, no libraries, Vitest, Playwright, MiniNode SDK/App Kit.

**Spec:** `docs/superpowers/specs/2026-12-12-cad-gcode-ai-design.md` (phase 1a section). Phases 1b (CAM), 1c (slicer), 2, 3 get their own plans.

## Global Constraints

- No new runtime libraries, no build step; ES modules, TypeScript-style strictness by JSDoc where cheap, no `any`-equivalents (CLAUDE.md).
- Every visible text is a key in both `i18n/de.json` and `i18n/en.json`; German formats in German (`mnI18n.locale`).
- Lists are tables (`app_cad.machines`, `app_cad.gcode_files` through `platform.secure_table(..., 'private')`), settings in `mn.kv`; no policies or grants written by hand.
- UI: App Kit tokens only, 44 px targets, visible `:focus-visible`, light and dark, dialogs trap focus and close on Escape, animate only transform/opacity.
- G-code is exported byte-exact: no reformatting, no added header unless the person asks.
- Dialect and machine limits are explicit data; the linter never guesses silently. Facts about Bambu and FluidNC come from memory and the owner's plan: docs entries carry `status: unverified` until checked against the vendor docs.
- Units: millimetres internally; G20 converts on read.
- Commits follow Conventional Commits and end with the attribution lines the session supplies. Run `pnpm check` before each commit that touches more than tests; `pnpm mininode doctor hosted/cad` at the end.
- Tests: `pnpm --filter @mininode-hosted/cad exec vitest run test/<file>`.

## Review Focus

1. A huge program (300,000 lines) must not freeze the page or throw: analysis is capped, flagged `truncated`, and runs in a worker; the editor renders only visible lines.
2. Windows line endings, a BOM, missing final newline, lowercase codes, `%` delimiter lines and `;`/`( )` comments must parse the same as clean input.
3. Broken numbers (`G1 X`, `X1.2.3`, `F-100`, `G1 X[#1+2]`) produce diagnostics, never exceptions, and never NaN in the toolpath.
4. Arcs (full circle with end = start, `R` with either sign, zero length, `G91.1`, planes G18/G19) and unit switches mid-program (G20/G21) give the right geometry and bounds in mm.
5. AI answers that are prose only, have line numbers out of range, overlap, or break the program must be rejected or retried, never applied silently.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `js/gcode/parse.js` | Tokenise lines into words, comments, line numbers |
| `js/gcode/dialects.js` | Dialect data: known commands, parameters, doc keys, dwell units |
| `js/gcode/machines.js` | Profile shape, built-in profiles, FluidNC `config.yaml` import |
| `js/gcode/analyze.js` | Interpreter: modal state, moves, bbox, stats, time, interpreter diagnostics |
| `js/gcode/lint.js` | Rules over parsed lines and analysis; stable diagnostic codes |
| `js/gcode/worker.js` | Runs `analyze` + `lint` off the main thread |
| `js/gcode/highlight.js` | Pure: a line to classed segments |
| `js/gcode/editor.js` | Virtualised textarea editor with gutter and diagnostics |
| `js/gcode/projection3d.js` | Pure: orbit camera projection |
| `js/gcode/toolpath.js` | Canvas toolpath view with scrub and line sync |
| `js/gcode/export.js` | Byte-exact export, file names |
| `js/gcode/ai.js` | Schema, prompt, patch application, agent loop |
| `js/gcode/workspace.js` | Mounts everything as editor mode `gcode` |
| `js/docs/search.js` | BM25 + synonyms + trigram search |
| `docs/{de,en}/*.md`, `docs/index.json` | Articles and generated index |
| `scripts/build-docs-index.mjs` | Builds `docs/index.json` |
| `db/002_gcode.sql` | Tables `machines`, `gcode_files` |

---

### Task 1: Line parser

**Files:** Create `hosted/cad/js/gcode/parse.js`; Test `hosted/cad/test/gcode-parse.test.js`

**Interfaces:**
- Produces: `parseLine(text: string, n: number): ParsedLine`, `parseProgram(text: string): ParsedLine[]`.
  `ParsedLine = { n: number /*1-based*/, text: string, code: string /*text without comments*/, comment: string, words: Word[], lineNumber: number|null, blockDelete: boolean, percent: boolean, problems: {col:number, kind:'bad_number'|'stray'}[] }`
  `Word = { letter: string /*upper*/, value: number /*NaN if expr or bad*/, raw: string, expr: boolean, start: number, end: number }`

- [ ] **Step 1: Write failing tests** with these cases: `parseLine('G1 X10.5 Y-2 F1500 ; fast', 3)` gives words `G1 X10.5 Y-2 F1500`, `comment === 'fast'`, `code === 'G1 X10.5 Y-2 F1500'`, `n === 3`; `G0X1Y2(rapid)Z3` gives words G0 X1 Y2 Z3, comment `rapid`; `N10 g1 x[#1+2]` gives `lineNumber 10`, letters upper-cased, X word `expr: true` and `Number.isNaN(value)`; `G1 X1.2.3` gives a `bad_number` problem and no throw; `'%'` gives `percent: true`; `'/G1 X1'` gives `blockDelete: true`; a BOM at the start of the text and `\r\n` endings parse identically to clean text (`parseProgram`), and a text without final newline yields no extra empty trailing line beyond its last line.
- [ ] **Step 2: Run, expect FAIL** (module missing).
- [ ] **Step 3: Implement** a single-pass scanner (no regex backtracking on long lines; lines over 4,000 chars are parsed but flagged `problems: stray`). Words keep `start`/`end` columns for diagnostics and highlighting.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(cad): g-code line parser`.

### Task 2: Dialect data

**Files:** Create `hosted/cad/js/gcode/dialects.js`; Test `hosted/cad/test/gcode-dialects.test.js`

**Interfaces:**
- Produces: `DIALECT_IDS = ['bambu','marlin','klipper','fluidnc','grbl','linuxcnc','fanuc']`; `getDialect(id): Dialect` where `Dialect = { id, kind: 'fdm'|'cnc', extension: 'gcode'|'nc', dwellUnit: 'ms'|'s', cannedCycles: boolean, commands: Record<string, Command> }`, `Command = { code: string /*e.g. 'G1'*/, doc: string /*docs id*/, params: string[] /*allowed letters*/, required?: string[], modal?: 'motion'|'plane'|'units'|'distance'|'spindle'|'coolant'|null }`; `isKnown(dialect: Dialect, code: string): boolean`; `knownElsewhere(code: string): boolean` (true if any dialect has it); `DOC_IDS: string[]`.

- [ ] **Step 1: Failing tests:** every `DIALECT_IDS` entry resolves; `getDialect('fluidnc').commands.G81` is undefined while `knownElsewhere('G81')` is true; `getDialect('linuxcnc').cannedCycles === true`, fluidnc `false`; `getDialect('marlin').dwellUnit === 'ms'`, `grbl` `'s'`; `getDialect('bambu').commands.M620` exists and `getDialect('marlin').commands.M620` does not; every command's `doc` is one of the article ids `gcode-basics, g0-g1, g2-g3, units-distance, feed, spindle, fdm-basics, bambu-a2l, fluidnc-lowrider, heads` (a constant `DOC_IDS` exported from `dialects.js`; Task 6 checks that each has an article).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** as plain data with a small `cmd()` helper to keep the table short. Bambu = Marlin set plus `M620 M621 M1002 M73 M900 M975 M400` and `G29`; FluidNC/GRBL = GRBL 1.1 set plus `M62-M68`, `G10 L20`, `G38.2-.5`, `G53`, `M7 M8 M9`; LinuxCNC adds canned cycles G81-G89, G98/G99, G41/G42, O-words are only recognised, not run.
- [ ] **Step 4: Run, expect PASS. Step 5: Commit** `feat(cad): g-code dialect tables`.

### Task 3: Machine profiles and FluidNC import

**Files:** Create `hosted/cad/js/gcode/machines.js`; Test `hosted/cad/test/gcode-machines.test.js`

**Interfaces:**
- Produces: `Machine = { id, name, dialect: DialectId, kind: 'fdm'|'cnc', work: {min:[x,y,z], max:[x,y,z]}, maxFeed: {x,y,z,rapid,e?: number} /*mm/min*/, accel: number /*mm/s²*/, spindle: {min:number,max:number}|null, requiresSpindle: boolean, heads: string[] /*ids: 'router','laser','otk','tuft','pnp','rotary','pyro'*/, cAxisLimit?: number, startBlock: string, endBlock: string, lineEnding: 'lf'|'crlf' }`; `BUILTIN_MACHINES: Machine[]` (`bambu-a2l`, `lowrider-v4-fluidnc`); `parseFluidNcYaml(text: string): Partial<Machine>`; `normaliseMachine(input: unknown): Machine` (fills defaults, clamps, throws `Error('invalid_machine')` on a missing dialect).

- [ ] **Step 1: Failing tests:** `bambu-a2l` has `work.max` `[330,320,325]`, dialect `bambu`, kind `fdm`; `lowrider-v4-fluidnc` has `work.max` `[800,1250,*]`, dialect `fluidnc`, `heads` containing `router`, `laser`, `otk`; `parseFluidNcYaml` on
  ```
  axes:
    x:
      max_rate_mm_per_min: 5000
      acceleration_mm_per_sec2: 100
      max_travel_mm: 800
    y:
      max_rate_mm_per_min: 5000
      max_travel_mm: 1250
  ```
  returns `work.max[0] === 800`, `work.max[1] === 1250`, `maxFeed.x === 5000`, `accel === 100`; unknown keys and bad indentation are ignored without throwing; `normaliseMachine({})` throws.
- [ ] **Step 2: Run, expect FAIL. Step 3: Implement.** The YAML reader handles only nested `key: value` by indentation (FluidNC configs are that simple); do not add a YAML library. The Lowrider Z range defaults to `[-100, 100]` and Y/X limits to the owner's plan, all editable; the A2L acceleration is a documented estimate (`5000`).
- [ ] **Step 4: Run, expect PASS. Step 5: Commit** `feat(cad): machine profiles and FluidNC config import`.

### Task 4: Interpreter and estimates

**Files:** Create `hosted/cad/js/gcode/analyze.js`; Test `hosted/cad/test/gcode-analyze.test.js`

**Interfaces:**
- Consumes: `parseProgram` (Task 1), `getDialect` (Task 2), `Machine` (Task 3).
- Produces: `analyze(text: string, machine: Machine, o?: {maxMoves?: number}): Analysis` with
  `Analysis = { moves: Move[], bbox: {min:[n,n,n], max:[n,n,n]}|null, stats: {lines, moveCount, pathMm, cutMm, extrudedMm /*filament length*/, timeSec, layers, toolChanges, maxHotend, maxBed}, truncated: boolean, diagnostics: Diagnostic[] }`,
  `Move = { kind: 'rapid'|'cut'|'extrude'|'travel', from: [n,n,n], to: [n,n,n], line: number, feed: number, layer: number }`,
  `Diagnostic = { line: number, col: number, endCol: number, severity: 'error'|'warning'|'info', code: string, params: Record<string, string|number> }` (shared with Task 5).

- [ ] **Step 1: Failing tests:** `G21 G90\nG0 X10\nG1 X20 F600` gives two moves, kinds `rapid` then `cut`, `pathMm 20`, `cutMm 10`; `G20` then `G1 X1 F10` gives `to[0] === 25.4`; `G91` relative moves accumulate; a full circle `G2 X0 Y0 I5 J0` from `(0,0)` (centre `(5,0)`) has bbox `min[0] ≈ 0`/`max[0] ≈ 10`/`min[1] ≈ -5`/`max[1] ≈ 5` (tolerance 0.05) and path length ≈ `2*Math.PI*5` (tolerance 0.5%); `G3 X10 Y0 R5` from `(0,0)` is a half circle through `(5,-5)` (counter-clockwise, `R` sign irrelevant at exactly half); `G2 X5 Y5 R5` from `(0,0)` is the quarter arc (centre `(5,0)`, length ≈ `5*Math.PI/2`, ±1%) and `G2 X5 Y5 R-5` the large arc (centre `(0,5)`, length ≈ `15*Math.PI/2`, ±1%); `G91.1` makes IJ absolute-incremental semantics as in docs; `G18` arcs move in XZ; Marlin: `G1 X10 E1 F1800` is `extrude`, `G1 E-2` and `G0` are `travel`, `M83` relative E counts `extrudedMm`, `G92 E0` resets, layers increase when extrusion Z rises (two layers at Z0.2 and 0.4 give `layers 2`), `M109 S215` sets `maxHotend 215`; time for `G1 X100 F6000` with `accel 1000` ≈ `100/100 + 100/1000` s (±1%), and shorter than `v²/a` takes `2*sqrt(L/a)`; `G4 P500` adds 0.5 s on marlin and 500 s on grbl; canned `G81 X10 Y10 Z-5 R2 F100` on `linuxcnc` expands to rapid, rapid, feed, rapid and on `fluidnc` expands to none (the linter flags it); with `maxMoves: 10` a 100-move program gives `truncated: true` and 10 moves, no throw; a 300,000-line program under the default cap (1,000,000 moves) finishes in under 2 s.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Arc flattening: segment angle ≤ 5° and chord error ≤ 0.01 mm; `R` arcs choose the centre side by sign and direction (existing `readGcode` in `js/io.js` has working R logic to port); wrong or missing arc parameters add a diagnostic and treat the move as a line (never NaN). Time uses a per-move trapezoid, capped by `maxFeed` per axis; the doc says "estimate". Keep `readGcode` in `io.js` untouched.
- [ ] **Step 4: Run, expect PASS. Step 5: Commit** `feat(cad): g-code interpreter with estimates`.

### Task 5: Lint rules

**Files:** Create `hosted/cad/js/gcode/lint.js`; Test `hosted/cad/test/gcode-lint.test.js`

**Interfaces:**
- Consumes: `analyze` (Task 4), dialects, machines.
- Produces: `lint(text: string, machine: Machine, analysis?: Analysis): Diagnostic[]` (sorted by line, deduped; includes `analysis.diagnostics`); `LINT_CODES: string[]` (every `code` that can be emitted, used by docs and i18n tests).

Codes, with the test that pins each (one test per code, a three-line program and the expected `{line, code, severity}`):
`unknown_command` (warning), `unsupported_in_dialect` (error: `G81` on fluidnc), `out_of_bounds` (error: `G1 X900 F100` on the Lowrider with `work.max[0]=800`, after a `G20` too), `feed_too_high` (warning), `feed_missing` (error on cnc: first `G1` without F), `spindle_range` (error), `spindle_off_cut` (warning, only if `requiresSpindle`), `rapid_below_zero` (warning, cnc: `G0 Z-2`), `arc_radius_mismatch` (error, difference over 0.5 mm or 0.5 %), `arc_no_center` (error), `duplicate_word` (error: `G1 X1 X2`), `bad_number` (error, from the parser), `extrude_cold` (error, fdm: extrusion before any `M104/M109` reached 170), `no_homing` (warning, fdm: first move before `G28`), `c_axis_limit` (error: `C` beyond `machine.cAxisLimit` when head `otk`), `too_large` (info, when truncated).

- [ ] **Step 1: Write the failing tests** for each code above plus: a clean `G21 G90\nG0 Z5\nG0 X0 Y0\nM3 S10000\nG1 Z-1 F100\nM5` on the Lowrider returns `[]`, and a comment-only program returns `[]`.
- [ ] **Step 2: Run, expect FAIL. Step 3: Implement** as a list of small rule functions over `(lines, analysis, machine, dialect)`; severity and params only, no text (UI translates `lint.<code>` with params). Diagnostics carry `col`/`endCol` from the offending word.
- [ ] **Step 4: Run, expect PASS. Step 5: Commit** `feat(cad): g-code linter`.

### Task 6: Documentation corpus and semantic search

**Files:** Create `hosted/cad/js/docs/search.js`, `hosted/cad/scripts/build-docs-index.mjs`, `hosted/cad/docs/de/*.md`, `hosted/cad/docs/en/*.md`, `hosted/cad/docs/index.json`; Test `hosted/cad/test/docs-search.test.js`, `hosted/cad/test/docs-corpus.test.js`

**Interfaces:**
- Produces: `Doc = { id: string, lang: 'de'|'en', title: string, group: string, tags: string[], synonyms: string[], status?: 'unverified', body: string }`; `buildIndex(docs: Doc[]): Index`; `search(index: Index, query: string, o?: {lang: 'de'|'en', limit?: number}): Hit[]` with `Hit = { id: string, title: string, group: string, score: number, snippet: string }`; `SYNONYMS: string[][]` (concept groups, both languages); `sections(doc: Doc): {heading: string, text: string}[]` (used by the AI knowledge pack).
- Articles (id, both languages): `gcode-basics`, `g0-g1`, `g2-g3`, `units-distance`, `feed`, `spindle`, `fdm-basics`, `bambu-a2l`, `fluidnc-lowrider`, `heads`, `simulator`, `editor`, `export`, `ai-gcode`, and one article `lint-<code>` per entry of `LINT_CODES`.

- [ ] **Step 1: Failing tests (search):** with the real index: `search('how do I stop the spindle', {lang:'en'})[0].id === 'spindle'`; `search('Vorshub', {lang:'de'})[0].id === 'feed'` (typo); `search('Geschwindigkeit beim Fräsen', {lang:'de'})` contains `feed` in the top 3 (synonym); `search('xyzzy')` returns `[]`; `search('')` returns `[]`.
- [ ] **Step 2: Failing tests (corpus):** every file has front matter with `title`, `group`, `tags`; every `de` article has an `en` twin and the reverse; every `LINT_CODES` entry has `lint-<code>` in both languages; every `doc` id used in `dialects.js` exists; `docs/index.json` equals what `build-docs-index.mjs` produces now (run the builder function in the test).
- [ ] **Step 3: Implement** BM25 (k1 1.2, b 0.75) over title (×3), tags (×2), synonyms (×2), body; stop-words de/en; light stemming by suffix stripping; query expansion through `SYNONYMS` groups (for example `[feed, vorschub, geschwindigkeit, speed, f]`, `[spindle, spindel, fräser, router]`); trigram Jaccard fallback when a term has no exact hit. The builder concatenates all articles into one JSON array. Articles are written in plain Markdown, short, with a worked example; Bambu and FluidNC entries get `status: unverified`.
- [ ] **Step 4: Run both test files, expect PASS. Step 5: Commit** `feat(cad): searchable bilingual docs for g-code`.

### Task 7: Highlighting and the editor component

**Files:** Create `hosted/cad/js/gcode/highlight.js`, `hosted/cad/js/gcode/editor.js`; Modify `hosted/cad/style.css`; Test `hosted/cad/test/gcode-highlight.test.js`

**Interfaces:**
- Produces: `highlightLine(text: string, dialectId: string): {text: string, cls: 'g'|'m'|'axis'|'feed'|'num'|'comment'|'n'|'unknown'|'plain'}[]` (concatenating `text` gives the input exactly); `createGcodeEditor(host: HTMLElement, o: {t: (key: string, p?: object) => string, onChange: (text: string) => void, onCaretLine: (n: number) => void, onHelp: (word: string) => void}): {setText(s), getText(): string, setDialect(id), setDiagnostics(d: Diagnostic[]), setActiveLine(n: number|null), reveal(n: number), focus(), destroy()}`.

- [ ] **Step 1: Failing tests (highlight):** `highlightLine('G1 X10 F600 ; go', 'marlin')` concatenates back to the input and classes `G1` as `g`, `X10` as `axis`, `F600` as `feed`, `; go` as `comment`; an unknown `G999` is `unknown`; `M3` is `m`; empty string returns `[]`.
- [ ] **Step 2: Run, expect FAIL. Step 3: Implement** `highlight.js` on top of `parseLine` columns. The editor: a transparent `<textarea>` over a highlighted layer, fixed line height, **only the visible lines (plus 30 buffer) are rendered** into the layer, gutter with line numbers and a marker per diagnostic (title = translated message), `F1` or Ctrl+Space on a word calls `onHelp(word)`, Tab inserts two spaces only when text is selected (otherwise focus moves on, keeping keyboard access), the textarea keeps native undo. Textarea has `aria-label`, gutter markers are not the only signal (the message list in the workspace repeats them).
- [ ] **Step 4: Run, expect PASS.** Verify visually with a screenshot spec (temporary, deleted after) in light and dark at 360 px and 1280 px.
- [ ] **Step 5: Commit** `feat(cad): g-code editor component`.

### Task 8: Toolpath view

**Files:** Create `hosted/cad/js/gcode/projection3d.js`, `hosted/cad/js/gcode/toolpath.js`; Modify `hosted/cad/style.css`; Test `hosted/cad/test/gcode-projection.test.js`

**Interfaces:**
- Produces: `project(p: [n,n,n], cam: {yaw: number, pitch: number, zoom: number, target: [n,n,n]}, size: {w: number, h: number}): {x: number, y: number, depth: number}`; `createToolpathView(host: HTMLElement, o: {t, onPickLine: (n: number) => void}): {setMoves(moves: Move[], bbox, machine: Machine), setColourMode('type'|'feed'|'layer'), setProgress(count: number), highlightLine(n: number|null), setView('iso'|'top'|'front'|'right'), destroy()}`.

- [ ] **Step 1: Failing tests (projection):** pitch 90 (top view) maps `[1,0,0]` to larger `x` and `[0,1,0]` to smaller screen `y` (Y up) relative to the target; zoom doubles screen distances; the target projects to the canvas centre; a point further along the view direction has a larger `depth`.
- [ ] **Step 2: Run, expect FAIL. Step 3: Implement** the view as a 2D canvas (no WebGL): draw the machine bounds box, then moves batched by colour, stopping at `progress`; drag orbits, wheel and pinch zoom, buttons for the four views; colours from CSS custom properties (read once, re-read on `prefers-color-scheme` change); rapid and travel moves dashed or dimmed; above 150,000 segments draw every n-th while interacting and everything when idle; a click picks the nearest move in screen space and calls `onPickLine(move.line)`; `highlightLine` draws that line's moves heavier.
- [ ] **Step 4: Run, expect PASS. Step 5: Commit** `feat(cad): g-code toolpath view`.

### Task 9: Data, files and export

**Files:** Create `hosted/cad/db/002_gcode.sql`, `hosted/cad/js/gcode/export.js`; Modify `hosted/cad/js/store.js`; Test `hosted/cad/test/gcode-export.test.js`

**Interfaces:**
- Produces (export): `prepareExport(text: string, machine: Machine, name: string): {bytes: Uint8Array, filename: string, mime: 'text/plain'}`.
- Produces (store): `store.listGcode(projectId): Promise<GcodeFile[]>`, `store.saveGcode(f: {id?: string, projectId: string, name: string, machineId: string|null, dialect: string, text: string}): Promise<GcodeFile>`, `store.loadGcodeText(file: GcodeFile): Promise<string>`, `store.deleteGcode(id: string): Promise<void>`, `store.listMachines(): Promise<Machine[]>` (custom ones only), `store.saveMachine(m: Machine): Promise<Machine>`, `store.deleteMachine(id: string): Promise<void>`. `GcodeFile = { id, projectId, name, machineId, dialect, sizeBytes, updatedAt }`.

- [ ] **Step 1: Failing tests (export):** `prepareExport('G1 X1\n', lowrider, 'Plate')` gives filename `Plate.nc`, A2L gives `.gcode`; bytes equal the UTF-8 of the text; a text without final newline gets exactly one added, nothing else changes; `lineEnding: 'crlf'` converts only line breaks; a name like `../a b/ü?.gcode` becomes a safe `a-b-ue.gcode`-style name without path separators or reserved characters (assert it matches `/^[A-Za-z0-9._-]+$/` and has no `..`).
- [ ] **Step 2: Run, expect FAIL. Step 3: Implement** the export and `db/002_gcode.sql`: `machines` (`id uuid pk, owner_id, name text 1-80, dialect text check in the seven ids, profile jsonb object, created_at, updated_at`), `gcode_files` (`id uuid pk, owner_id, project_id uuid not null references app_cad.projects on delete cascade, name text 1-120, dialect text, machine_id uuid references app_cad.machines on delete set null, size_bytes integer check >= 0, created_at, updated_at`), touch triggers and `platform.secure_table('cad', ..., 'private')` as in `001_init.sql`; index on `gcode_files (project_id)`. Program text lives in `mn.files` at `projects/<project id>/gcode-<file id>.<ext>` so project purge removes it (existing purge deletes the folder). Store functions use `mn.table`.
- [ ] **Step 4: Run, expect PASS; run `pnpm db:test` if a local stack exists (otherwise note it in STATUS).** Step 5: Commit `feat(cad): g-code files, machines and export`.

### Task 10: Workspace integration

**Files:** Create `hosted/cad/js/gcode/worker.js`, `hosted/cad/js/gcode/workspace.js`; Modify `hosted/cad/js/editor.js` (a third mode button `gcode`, mount/unmount), `hosted/cad/js/app.js` (settings: default machines), `hosted/cad/index.html` (none expected), `hosted/cad/i18n/de.json`, `hosted/cad/i18n/en.json`, `hosted/cad/style.css`; Test `e2e/cad.spec.ts` (new test `cad: g-code workspace`)

**Interfaces:**
- Consumes: Tasks 1-9. Produces: `mountGcodeWorkspace(root: HTMLElement, ctx: {mn, store, project, t, settings}): {destroy(): void}`.

- [ ] **Step 1: Write the failing e2e** `cad: g-code workspace` in `e2e/cad.spec.ts` (preview SDK like the existing test): open a project, switch to mode G-Code, choose machine "Lowrider V4 (FluidNC)", paste `G21 G90\nG0 Z5\nG1 X900 Y0 F500` and expect a diagnostic row with the translated `out_of_bounds` text, the gutter marker on line 3, and the toolpath canvas non-empty; fix the line to `X700`, expect no error rows and the stats bar to show a path length; click a diagnostic and expect the caret line to change; search "stop the spindle" in the docs panel and expect the `spindle` article; export and expect a download named `*.nc` whose content equals the editor text; open a generated 50,000-line program and expect fewer than 500 `.cad-gc-line` elements in the DOM and the page still responsive (a click answers within 1 s).
- [ ] **Step 2: Run `pnpm e2e e2e/cad.spec.ts -g "g-code"`, expect FAIL** (or skip with a note if no local stack, then rely on the preview-SDK headless run described in STATUS).
- [ ] **Step 3: Implement** the workspace layout: left editor, right tabs (Toolpath, Diagnostics list, Docs, AI), top bar (machine select, dialect label, file select/new/save/rename/delete, import `.gcode/.nc/.ngc/.tap`, export). Analysis and lint run in `worker.js` debounced 300 ms with a request counter so stale answers are dropped; stats bar shows time (prefixed "≈"), path, extents and filament or cut length; the scrub slider drives `setProgress`; caret line highlights the move and a toolpath click reveals the line. Export with errors opens a confirm sheet listing the first five errors. Panel on phones (<640 px) stacks as tabs. Machines: built-ins plus custom, with a form (name, dialect, work area, feeds, spindle, heads) and "Import FluidNC config.yaml". Existing imported G-code solids stay as they are; a button "Open in G-code editor" is added to the G-code sheet (reuses its output). All strings as keys in both language files.
- [ ] **Step 4: Run the e2e, expect PASS; check screenshots at 360, 768 and 1280 px, light and dark.** Step 5: Commit `feat(cad): g-code workspace`.

### Task 11: AI that edits G-code

**Files:** Create `hosted/cad/js/gcode/ai.js`; Modify `hosted/cad/js/gcode/workspace.js` (AI tab), `hosted/cad/mininode.json` (`"models": ["claude-sonnet","gemini-flash","gemini-pro"]`, `"maxOutputTokens": 8000`), `hosted/cad/i18n/*.json`; Test `hosted/cad/test/gcode-ai.test.js`

**Interfaces:**
- Consumes: `analyze`, `lint`, `search`/`sections`, `Machine`.
- Produces:
  `PATCH_OPS = ['replace_lines','insert_after','delete_lines','replace_all']`;
  `GCODE_SCHEMA` (reply: string; ops: array of `{op, from?: number, to?: number, after?: number, text?: string}`, 1-based line numbers of the **original** text);
  `applyPatch(text: string, ops: Op[]): {ok: true, text: string} | {ok: false, error: {code: 'range'|'overlap'|'empty'|'unknown_op', index: number}}`;
  `buildKnowledge(index: Index, request: string, machine: Machine, lang: 'de'|'en', budgetChars?: number): string`;
  `runGcodeAgent(mn, o: {model: string, text: string, machine: Machine, selection?: {from: number, to: number}, history: {role: 'user'|'assistant', text: string}[], request: string, lang: 'de'|'en', index: Index, signal?: AbortSignal}, opts?: {maxRounds?: number}): Promise<{reply: string, text: string, ok: boolean, rounds: number, diagnostics: Diagnostic[]}>`.

- [ ] **Step 1: Failing tests (patch):** replace lines 2-3 of a 4-line text; insert after line 0 prepends; delete 2-2; two ops given in any order apply against original numbering; `{from: 5, to: 5}` on 4 lines gives `range` with its `index`; overlapping ranges give `overlap`; `replace_all` with an empty text gives `empty`; the original text is never mutated.
- [ ] **Step 2: Failing tests (agent, with a fake `mn.ai.json` returning scripted answers):** round 1 answers `G1 X900` (out of bounds on the Lowrider), the agent sends the linter message back, round 2 answers `X700`, result `ok: true`, `rounds: 2`, `text` lint-clean, the second prompt contains `out_of_bounds`; a model that keeps failing returns `ok: false`, `rounds: 3` and the last proposal with its diagnostics (never applied by the agent itself); a prose-only answer (no ops) returns `ok: true`, unchanged text and the reply; a thrown `AiError` propagates unchanged; errors that were already in the input program are not counted against the model (only new `code+line text` pairs); `buildKnowledge` stays under the budget, includes the machine summary (dialect, work area, heads) and at least the `fluidnc-lowrider` section for a Lowrider request.
- [ ] **Step 3: Run, expect FAIL. Step 4: Implement** the prompt: system text with the working rules (units mm, never invent commands the dialect lacks, mention head changes, keep the program's own style, prefer patches over `replace_all`, for long generated toolpaths say that CAM/slicer generators arrive in a later phase), the knowledge pack, the machine profile as JSON, the program with line numbers (windowed around `selection` for programs over 400 lines, with the full outline of comments), and the conversation. Use `mn.ai.json(prompt, GCODE_SCHEMA, {model, system, signal, maxOutputTokens: 8000, temperature: 0})`. The UI shows reply, a line diff and the diagnostics before and after, and applies only on "Übernehmen" as one undo step; the model picker lists `store.settings.aiModel` choices from the manifest list (the proxy accepts any admin alias, so adding one is a manifest edit).
- [ ] **Step 5: Run, expect PASS. Step 6: Commit** `feat(cad): ai edits g-code with lint feedback`.

### Task 12: Documentation, wiki, status, review

**Files:** Modify `hosted/cad/README.md`, `docs/wiki/cad.md`, `docs/wiki/neuigkeiten.md`, `docs/ai/NEW-APP-SPEC.md` (only if apps can use it: no), `docs/STATUS.md`, `graphify-out/` (via `pnpm kb`).

- [ ] **Step 1:** README section "G-code" (what it does, dialects, machines, limits, how to run tests); wiki article section in German with how to use editor, simulator, machines and docs search; one line in `neuigkeiten.md` with date and place; STATUS "Recently shipped" row and "Open and proposed work" (unverified: Bambu/FluidNC code facts, real pgTAP, real AI, real machine; owner to-dos: import `config.yaml`, check bounds against the real Lowrider, try a program in the simulator before running it on the machine).
- [ ] **Step 2:** Run `pnpm check`, `pnpm mininode doctor hosted/cad`, `pnpm --filter @mininode-hosted/cad test`, the e2e (or state why not), `pnpm kb`; the wiki test `apps/portal/src/lib/wiki.test.ts` must pass.
- [ ] **Step 3:** Spawn the `reviewer` subagent on the diff against `origin/main`; fix what it reports; re-run checks.
- [ ] **Step 4:** Push, update PR text, and report what was verified and what was not.
- [ ] **Step 5: Commit** `docs(cad): g-code editor docs, wiki and status`.

---

## Self-review

- **Spec coverage:** editor (7), dialects and machine profiles incl. FluidNC import and heads (2, 3), simulator and estimates (4), preview (8), docs and search (6), AI patches and lint loop (11), export and tables (9), integration (10), wiki/STATUS/review (12). Not in 1a by design: CAM, slicer, `generate` op, `.gcode.3mf`, sending to machines.
- **Types:** `Diagnostic` is defined in Task 4 and reused in 5, 7, 10, 11; `Machine` in Task 3 is used by 4, 5, 9, 11; `Move` in 4 by 8.
- **Open risks to state in the PR:** dialect facts for Bambu and FluidNC are unverified; the Lowrider Z range and A2L acceleration are defaults; no real database or AI run in the authoring session.
