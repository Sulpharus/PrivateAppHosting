# Sculta

3D parts from a script or from a chat with an AI assistant, checked by a real CAD kernel, with a
preview and export to GLB, STL, STEP, 3MF, OBJ, SVG and PNG.

## Origin

Integrates [wrong-nebula/sculta](https://github.com/wrong-nebula/sculta) v0.4.6 (GPL-3.0-or-later,
Rust). Only its WebAssembly build is used, unchanged: `vendor/sculta.wasm` (1.6 MB) and
`vendor/sculta-engine.mjs` (its `lib/edge.mjs` loader), with the upstream `vendor/LICENSE`. The
engine runs in the browser; nothing of a model leaves the device except chat requests to `mn.ai`.
The rest of the app (UI, store, AI loop) is new and built on MiniNode.

## How the AI uses it

`js/agent.js`. The system prompt carries working rules, two verified recipes and the engine's own
language reference (`engine.spec()`, so it always matches the installed version). The model answers
with a short text and one complete ```` ```sculta ```` script. The engine evaluates it strictly
(watertight or rolled back); if it rejects the script, its error text (it names the fix, e.g. "did
you mean 'box'") goes back to the model, up to three attempts, so the person only sees scripts that
ran. Advanced operations are loaded on request (`TOPIC: curves` → `engine.specTopic`). The design
check (lint) can be sent back to the model with one button. The script is always the whole truth:
every run is a fresh session.

Models: `gemini-flash` (default), `gemini-pro`, `claude-sonnet`, 5 € a month per person.

## Data

`db/001_init.sql`: `projects` (name, script, unit) and `messages` (chat per project, with the
script an answer produced). Settings in `mn.kv`. Exports go to `mn.files` under `models/<id>/`.

## Upstream docs

Both repositories were read (sculta: AGENTS.md, SKILL.md, llms.txt, language reference, how-tos, tutorial, craftsmanship and roadmap; skills: sprite-stacking-stack). Features the docs list as roadmap items (`assert`, the `stdlib` topic) were checked against the engine and do not exist in 0.4.6, so the prompt tells the model not to use them. Not used: `sculta-print` (DFM checks, printer profiles) is a separate Rust crate, a candidate for a later MiniNode feature.

## Open points

- The preview is the engine's own studio render (PNG, views iso/front/right/top/quad), not an
  interactive 3D view. A three.js-free orbit view from the GLB export is the next step.
- Not run against the real stack yet (no local Supabase in the session that built it): run
  `pnpm db:test` and try the chat on MiniNode once.
- GPL: the app is private (invite-only). Exporting the app as its own project (ADR 0012) needs a
  GPL-compatible license.
- Import of existing meshes (`load("x.glb")`) is not wired: the engine takes assets by name, the
  app has no upload step for them yet.
