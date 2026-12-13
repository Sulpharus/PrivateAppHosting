# Status and handoff

Where things stand, what the owner still has to do, and what a new session should know.
Update it at the end of every working session; history belongs in git, not here.

Last updated: 2026-12-11 (AI model catalog: nightly pull of provider model lists; agent tokens + MCP server `apps/mcp` ADR 0035; AI provider pipeline ADR 0036: OpenAI-compatible providers, own aliases, tiers, fallback; AI roadmap + ADR 0035/0036 as design, owner answers recorded; Sculta app + skills; before: 2026-12-02 deploy: Google secrets cleaned of whitespace; Apple sync fix: sync-collection with Depth 0; Kalender phone layout; Data Transport integrated from issue 76; before: Kalender: Google sync checked and busy/free added, Apple/iCloud two-way sync over CalDAV ADR 0033, group calendars with free-time overlap and invitations ADR 0034; before: portal viewers fix, ADR 0032).

## Start here

1. Read `CLAUDE.md` (rules, commands), then this file. Before structural changes, read
   `PLAN.md` (architecture; §15.1 lists everything built beyond the phases) and `docs/adr/`.
2. Find code fast with the knowledge graph (`pnpm kb`, then `graphify query "…"`). See
   `CLAUDE.md`.
3. Start the local stack (see "Working in this repository" below). Then:
   - `pnpm check` before every commit;
   - `pnpm db:test` when `supabase/` changes;
   - `pnpm e2e <spec>` for the app you touched.
4. Before pushing anything non-trivial, run the `reviewer` subagent on the diff and fix what
   it reports.
5. Work only on the session's designated branch, and open a draft PR. Never merge without the
   owner's explicit "mergen".
6. Keep the wiki current: every change a person can see or operate updates `docs/wiki/` in the
   same commit (`CLAUDE.md`, "Knowledge (wiki)").

Where things are documented:

| Topic | Read |
| --- | --- |
| Architecture, phases, data model | `PLAN.md` |
| Decisions | `docs/adr/0001`–`0032` |
| Operations: setup, physical server, keys, Kalender, App-Bibliothek, app export, restore | `docs/runbooks/` (index in its README) |
| Building apps with AI: spec, design system, prompt modules, playbooks | `docs/ai/` |
| Shared data types (suite) | `docs/suite/data-types.md` |
| Concepts, how-tos, first steps (German, for the owner) | `docs/wiki/`, shown in Verwaltung → Wissen |
| Each app and package | its `README.md` |

## Recently shipped

| Area | What | Where |
| --- | --- | --- |
| AI providers and aliases (ADR 0036) | Verwaltung → KI-Proxy → *Weitere Anbieter*: `platform.ai_providers` (https base URL, secret slot `AI_KEY_*`), own aliases in `platform.ai_models` (provider, tier free/cheap/paid, fallback alias), OpenAI-compatible adapter (stream, usage estimated if missing), fallback on 408/429/5xx inside the reserved cost (reserve = dearest of the chain, else requested model only), manifest accepts any alias, deploy uploads eight `AI_KEY_*` slots. Vitest covers adapter, rows, chain, proxy fallback. **Not run:** `pnpm db:test` locally (CI does), the admin page, any real provider. **Owner:** add a provider and its `AI_KEY_` GitHub secret, deploy, add a model, try it from an app. Open: per-person cap for paid aliases, AI Gateway routing, cost view | `apps/ai-proxy`, `supabase/migrations/20261210090000_ai_providers.sql` + `20261210090100_ai_settle_model.sql` (usage row names the model that answered), `apps/portal/src/admin/AiProviders.tsx` |
| Agent access / MCP (ADR 0035) | `platform.agent_tokens` + `agent_token_create/set_scope/revoke/verify` (second factor + recent sign-in to create; secret shown once, SHA-256 stored; scope cut to the owner's current grants on every call), Dein Konto → Agenten (`/account/agents`), Worker `apps/mcp` at `mcp.<domain>` (stateless Streamable HTTP, tools per token scope: `apps`, `sculta_help/run/export` running the vendored engine). Vitest runs the real engine; the Worker bundles (3.2 MiB, 0.9 MiB gzip). **Not run:** pgTAP (`111_agent_tokens`), the account page, any real client. **Unverified:** claude.ai custom connector with a bearer header (may need OAuth); CPU limits on the free Workers plan. **Owner:** after the deploy create a token, `claude mcp add --transport http mininode https://mcp.<domain>/mcp --header "Authorization: Bearer <token>"`, call `sculta_run`. **Next:** data tools via `platform.agent_*` functions (ADR 0035 §4), manifest field `mcp`, Sculta project hand-over, OAuth | `apps/mcp`, `supabase/migrations/20261210100000_agent_tokens.sql`, `apps/portal/src/routes/AccountAgents.tsx`, `docs/wiki/agenten.md` |
| Own AI keys (ADR 0037) | Konto → Eigene KI-Schlüssel (`/account/ai-keys`): a person stores a Gemini/Claude/provider API key; the proxy (`/v1/keys`) encrypts it with `VAULT_KEY` (AAD user:provider) into `platform.user_ai_keys` (service role only). Calls for that provider use it: no reservation, logged by `ai_log_own` at cost 0 (`ai_usage.own_key`), fallbacks only among keyed models, 401/403 → `own_key_rejected`, never falls back to the pool. Off without `VAULT_KEY`. Vitest (crypto, endpoints, chat paths) and pgTAP `113_user_ai_keys`. **Sign in with OpenRouter** (OAuth PKCE; `POST /v1/keys/:provider/exchange`, `lib/pkce.ts`; built from the provider's docs as pasted by the owner). **Not built:** per-person rate limit. **Not run:** pgTAP locally, the page, a real provider. **Owner:** deploy (VAULT_KEY is uploaded to the proxy now), then try a key | `apps/ai-proxy/src/userkeys.ts`, `supabase/migrations/20261211100000_user_ai_keys.sql`, `apps/portal/src/routes/AccountAiKeys.tsx` |
| AI model catalog (ADR 0036 addendum) | The proxy pulls each provider's `/models` nightly (cron) and on demand (`POST /v1/sync`, admin) into `platform.ai_model_catalog`; Verwaltung → KI-Proxy lists them with search, free filter and *Übernehmen* (prefills the alias form). Suggestions only: nothing is usable until made an alias. Vitest (sync, endpoint, alias suggestion) and pgTAP `112_ai_model_catalog`. **Not run:** a real provider pull, the admin page, `pnpm db:test` locally. **Owner:** after deploy, click *Modelle abrufen* once | `apps/ai-proxy/src/sync.ts`, `supabase/migrations/20261211090000_ai_model_catalog.sql`, `apps/portal/src/admin/AiProviders.tsx` |
| AI roadmap | Owner decisions 2026-12-10: one MCP server for all of MiniNode, each user decides per token which apps and data it shares; personal tokens created/named/shown once/revocable in the account; take every free model, flagship models by the meter; priority: agent across apps, efficient per app (Sculta first), building apps from the agent. Written down, **nothing built**. Next: the ADR 0035 spike and `agent_tokens` | `docs/adr/0035-agent-access-mcp.md`, `docs/adr/0036-ai-providers-and-tiers.md`, `docs/ai/ROADMAP.md` |
| Sculta | New app from github.com/wrong-nebula/sculta (Rust/WASM CAD kernel, GPL-3.0, vendored `.wasm`, `wasm: true`): scripts or AI chat build 3D parts in the browser; the agent loop feeds the engine's error back to the model (3 attempts), lint, iso/front/right/top/quad renders, export GLB/STL/STEP/3MF/OBJ/SVG/PNG to download or `mn.files`; tables `projects`, `messages`; models `gemini-flash`/`gemini-pro`/`claude-sonnet`. Vitest runs the real engine; checked in headless Chromium against the preview SDK with a stubbed model. **Not run against the real stack or the real AI proxy** (`pnpm db:test`, `pnpm e2e e2e/sculta.spec.ts`, then try the chat). Preview is a rendered PNG, no orbit view yet. Skills `.claude/skills/sculta` and `sprite-stacking-stack` (from wrong-nebula/skills, MIT; only the Sculta stage runs here) | `hosted/sculta`, `e2e/sculta.spec.ts`, `docs/wiki/sculta.md` |
| Data Transport | New app from upload review 83c7dfc8 (AI Studio): files of any size between two devices or accounts by code, WebRTC with a Realtime-broadcast fallback, CRC32 in WebAssembly; `data.mode` none. e2e written but not run (no local stack in that session) | `hosted/data-transport`, `e2e/data-transport.spec.ts` |
| Kalender on phones | One sync button for Google and Apple below 640 px, no horizontal overflow (sheets were cut off), date and time stacked in the event form, week titles wrap and overlaps cascade, day header hidden in Tag, tools on their own row on tablets; checked with screenshots at 360–1280 px against the preview SDK | `hosted/kalender/{app.js,style.css}`, `e2e/kalender.spec.ts` (scrollWidth check) |
| Portal viewers | The installed portal opens apps at `/a/<slug>/<path>` in a full-screen frame, so Chrome's out-of-scope bar never appears (`scope_extensions` does nothing on Android, checked in Chromium's source). Gate CSP `frame-ancestors` = portal origin; `pwa.js` and the SDK hand cross-origin links to the portal (`mn:open`). Verwaltung → Einstellungen switches outside sites into `/web?url=` (own bar, sandboxed frame) after `GET /frame-check` on the API; refused pages open as before. Manifest `theme_color` dark. Not yet tried on a device | ADR 0032, `apps/portal/src/routes/Viewers.tsx`, `apps/portal/src/lib/viewer.ts`, `apps/api/src/routes/frame-check.ts`, `packages/gate/assets/pwa.js`, `supabase/migrations/20261126090000_instance_settings.sql` |
| Suite core | Shared records, collections, app type grants, `mn.suite` | ADR 0002, `docs/suite/data-types.md` |
| Kalender | Views, own events, recurrence, reminders, sources, ICS, shared calendars | `hosted/kalender`, runbook `kalender.md` |
| Google Calendar | Two-way sync with a "MiniNode" calendar, busy/free (transparency) included; checked 2026-12-02, waits only for the owner's secrets | ADR 0010 |
| Apple Calendar | Two-way iCloud sync over CalDAV with an app-specific password (Dein Konto → Apple Kalender, sealed with `VAULT_KEY`); same engine as Google (`lib/calsync.ts`), `gcal_*` per provider; tested against an in-memory CalDAV server, not yet against real iCloud. 2026-12-02: the owner's first real try synced in neither direction; most likely cause fixed (sync-collection sent `Depth: 1`, RFC 6578 and iCloud want `Depth: 0`, so every run stopped at the first pull before pushing), plus a `User-Agent`. Not confirmed: no access to the API logs or the database from the session | ADR 0033, `apps/api/src/routes/acal.ts`, `apps/api/src/lib/{caldav,ical}.ts` |
| Group calendars | Kalender tab "Gruppen": roles (owner, co-owners, may-create switch), per-source sharing busy only / with details, available hours, week lanes with shaded common free time, list on phones, six weeks, find a time, shared events with invitations; accepted copies in "Meine Termine" | ADR 0034, `hosted/kalender/{groups,busy}.js`, `apps/api/src/routes/groups.ts`, `supabase/migrations/20261202090100_kalender_groups.sql` |
| Haushalt | Fixed costs (end date, amount changes, statement matching), "Dein Monat", statistics, PDF statement import (pdf.js vendored) | `hosted/haushalt` |
| Kalender map | View Karte: pins, ways and travel times (OpenStreetMap routing), start point, map styles; Aether Notes shows where people live (pins, heat map, towns, who lives nearby) and hands meetups to the Kalender | `hosted/kalender/map.js`, `hosted/kalender/route.js`, `hosted/aether-notes/src/components/MapView.tsx` |
| Kalender sources | Sportplaner sessions (`activity`) and Haushalt payments (`contract`) as suite records | `hosted/sportplaner/js/suite.js`, `hosted/haushalt/plan.js` |
| App-Bibliothek | Jellyfin, n8n, Uptime Kuma, Stirling PDF on the physical server with one click | ADR 0011, runbook `app-library.md` |
| App export | An app as its own GitHub repository, without data or keys | ADR 0012, runbook `app-export.md` |
| Deploys | One failing app no longer stops the others | `.github/workflows/deploy.yml`, `mininode deploy --since-deployed` (each app against its registered `deployed_version`; `--changed <ref>` stays for CI dry runs) |
| Gaming Hub | Games show only in the hub; the start page's "Gaming Hub" button and "Spiele" tab are always there | ADR 0009, `apps/portal/src/routes/Home.tsx` |
| More games | Minensucher (3 levels), Sudoku (own generator, 5 levels rated by technique), Solitär (Klondike), 2048, Codeknacker (Mastermind); shared `window.mnGame` helper | `hosted/{minensucher,sudoku,solitaer,n2048,codeknacker}`, `packages/ui/kit/game.js`, `e2e/games-more.spec.ts` |
| Uploads | Verwaltung → Hochladen: ZIP = web app (script `mininode integrate`, then PR; what it cannot do becomes a GitHub issue `ai-review`), `.exe`/`.msi` = program for the PC/server | ADR 0013, `docs/runbooks/uploads.md`, `programs.md` |
| Compat layers | `window.MiniNode` and `localStorage` apps run through `@mininode/sdk` (`installMiniNodeCompat`, `installLocalStorageSync`) | `packages/sdk/src/compat.ts` |
| Own drawers and order | Schubladen and "Eigene Reihenfolge" per screen, on the start page and in the Gaming Hub | ADR 0015 |
| Personal API keys | Admin switches an API to "persönlich"; the SDK popup leads to `/account/keys` | ADR 0014 |
| One-click updates | Verwaltung → Updates: MiniNode (from the newest release of `updates.source`) and apps with a `repository` in their mininode.json, each as a pull request; applied migrations are never changed | ADR 0028, `docs/runbooks/updates.md`, `.github/workflows/update-*.yml` |
| Release editions | `v*` tags build the starter package only (the other editions would carry this installation's apps) | ADR 0016, `docs/runbooks/releases.md` |
| Sportplaner course price | Whole course or monthly fee, split over the sessions that take place, booked per session in Statistik | `hosted/sportplaner/js/price.js`, README |
| Medialog | "Sammlung" tab no longer shows the suggestion chips ("Vorschläge") under the search | `hosted/medialog/src/views/SammlungView.tsx` |
| Gemeinsame Daten | One aligned table (Datentyp, App, Grund, Angefragt, Freigabe); sort by open requests first, type or app; filter "Nur noch offene"; write priority below | `apps/portal/src/admin/Suite.tsx` |
| Verwaltung menu | "Hochladen" is a button in Apps; Apps has a switch Apps / Gaming Hub and sorts by name, category, own drawer or status; "Hardware-Server" holds Auslastung (was NucBox), Remote-Apps and App-Bibliothek (old URLs redirect) | `apps/portal/src/admin/{Apps,Hardware,AdminLayout}.tsx` |
| KI-Werkstatt | Features in 7 collapsible groups with search; 19 new feature modules (money, dates, editor, drag sort, AI chat/vision, roles, comments, accessibility, errors, testing, migration, game save/touch/generator/kit, container, remote program, library entry) and 2 new types (Server-Dienst, Programm) | `docs/ai/prompts/`, `apps/portal/src/admin/{Workshop,prompts}.ts(x)` |
| KI-Werkstatt variants | Prompt per tool (coding agent in the repo, Claude, ChatGPT, AI Studio, Bolt, local models), reference first and 15 numbered hard rules last, starter package with a preview SDK (`packages/ui/kit/sdk-preview.js`, dropped by `mininode integrate`), tasks "extend" and "fix findings", plain-language tooltips (`when:`) on every type and module; library audit fixed (lists as tables everywhere, formats follow the language, no promises the platform does not keep); new modules places/maps, web-images, pdf-import, wasm, readonly-content; `hosted/AGENTS.md` | ADR 0030, `apps/portal/src/admin/{prompts.ts,Workshop.tsx}`, `docs/ai/prompts/` |
| AI models and readonly writes | Verwaltung → KI-Proxy → Modelle edits `platform.ai_models` (model id, € per Mio. tokens, Claude effort; proxy caches 1 min, defaults in `models.ts`, `MODEL_CATALOG` still wins); readonly apps: admins insert/update/delete from the app (`<table>_admin_*` policies, existing tables retrofitted) | ADR 0031, `supabase/migrations/20261125090000_ai_models.sql`, `20261125090100_readonly_admin_writes.sql`, `apps/portal/src/admin/Ai.tsx` |
| Language switch | Per person in Konto → "Sprache / Language" (de/en, profile + `mn-lang` cookie); every hosted app has `i18n/de.json` + `en.json`; new apps must ship both; doctor checks them; the KI-Werkstatt has a ready prompt to retrofit them (`docs/ai/RETROFIT-LANGUAGE.md`) | ADR 0017, `docs/ai/LANGUAGE-PACKAGES.md`, `packages/ui/kit/i18n.js`, `e2e/language.spec.ts` |
| App logos | Verwaltung → Apps uploads a logo per app (bucket `app-icons`); deploy picks up `icon.svg`; prompt module "App-Logo"; tile buttons in their own row; every hosted app now ships a logo (Aether Notes, Bill the Splitter, Haushaltsinventar added 2026-11-26; WordCraft keeps upstream's placeholder until upstream ships the mascot) | ADR 0018, `apps/portal/src/lib/appIcon.ts`, `packages/cli/src/deploy/icon.ts`, `e2e/app-icons.spec.ts` |
| Haushaltsinventar | Upload review `ee7721bb` (AI Studio "Steward") rebuilt on the platform: items with photo, receipt, warranty, owner, households, service dates and reminders (`mn.push`), backups that restore, Excel report; data mode `shared-account`, rose accent | `hosted/haushalts-inventar`, `e2e/haushalts-inventar.spec.ts` |
| Tables for lists | `mn.table` (offline like kv), rule "lists are tables, kv is for settings" in CLAUDE.md, spec, prompts and the integrate skill, doctor rule `entity-collection-in-kv`. Sportplaner (`activities`, `plans`) and Haushalt (`bookings`, `recurring`, `categories`, `rules`, `tax_profiles`) moved from kv entries to tables; the first start copies the old entries once (flag `meta:tablesFrom`) and leaves them as a backup | ADR 0022, `packages/sdk/src/tables.ts`, `hosted/*/db/001_init.sql`, `hosted/sportplaner/js/tables.js`, `hosted/haushalt/store.js` |
| Teams | Data mode `team` (`platform.teams`, `team_members`, `secure_table(…, 'team')`, roles viewer/editor/owner), `mn.team`, team files `<slug>/team-<id>/`, `google.drive: "file"` (scope `drive.file`; existing Google links reconnect once), briefs for AI Studio in `docs/ai/briefs/` | ADR 0023, `supabase/migrations/20261006120000_teams.sql`, `packages/sdk/src/team.ts` |
| Birthdays, AI web search | Birthday in Dein Konto (`platform.set_my_birthday`, shared flag, `mn.birthdays()`); `mn.ai.search` + manifest `ai.search` (proxy tool use, € 0.05 per search request on top) | ADR 0024, ADR 0025, `supabase/migrations/20261006130000_profile_birthday.sql`, `apps/ai-proxy/src/providers.ts` |
| Wissen | Verwaltung → Wissen: Wiki (34 German articles, search, generated reference pages for apps, workflows, commands, ADRs, runbooks) and a Startup-Guide checklist; the rule and a CI test keep it current | ADR 0021, `docs/wiki/`, `apps/portal/src/admin/{Wiki,Guide}.tsx`, `apps/portal/src/lib/wiki*.ts`, `e2e/wiki.spec.ts` |
| Backups | Verwaltung → Sicherung: one password-protected archive (accounts with passwords, platform and app data, files, settings) made by `backup.yml`, downloaded from the page; `mininode backup create|verify|restore`; restore tested by a round trip on the local stack | ADR 0019, `docs/runbooks/backups.md`, `packages/cli/src/backup`, `apps/api/src/routes/backups.ts`, `e2e/backups.spec.ts` |
| Uninstall | Verwaltung → Apps → Löschen: typed address, optional deletion of all data; `uninstall-app.yml` deletes the Worker (and schema, files, registry entry) and opens a pull request that removes `hosted/<slug>`; `mininode uninstall` | ADR 0020, `docs/runbooks/uninstall.md`, `packages/cli/src/deploy/uninstall.ts`, `e2e/uninstall.spec.ts` |
| WordCraft | Upstream Rust/WASM word processor (storytold/wordcraft v0.8.0 web release) behind the gate; manifest `wasm` adds `'wasm-unsafe-eval'` to the CSP; the gate serves `<name>.wasm` from a Brotli `<name>.wasm.br` (assets above 25 MiB); start screen counts a body-level canvas | `hosted/wordcraft`, `packages/gate/src/worker.ts` |
| Craft apps | PdfCraft, DesignCraft, FilmCraft, PhotoCraft, LightCraft beside WordCraft, all from storytold's web releases with one shared `build.mjs` (per-app `release.json`); the gate caches `.wasm.br` for a year only when the name has a content hash | `hosted/{pdfcraft,designcraft,filmcraft,photocraft,lightcraft}` |
| Craft apps: no ads, MiniNode files | Built from upstream source with `hosted/<app>/patches/mininode.patch` (ArtCraft/Discord promotion removed) via workflow `crafts.yml` (per-app runner, cached by key, artifacts to CI and deploy); kit `files.js` lets apps that use file fields, save pickers and download links open from and save to `mn.files` (data mode `private`) | `hosted/*craft`, `.github/workflows/crafts.yml`, `packages/ui/kit/files.js` |
| Craft apps: part of the account | `mn-boot.js` (written by `build.mjs`) starts the app after login, `installLocalStorageSync` (now adopts values kept before the sync instead of wiping them) and `mnI18n.ready`, and sets `<html lang>` and `data-mn-user`. The patches keep each app's settings in synced `localStorage` (`<app>.preferences`, PdfCraft `pdfcraft`), follow the MiniNode language and the system appearance, use the account name as author (WordCraft, PdfCraft, PhotoCraft notes), fix web clocks (PdfCraft, DesignCraft). A file opened from or saved to MiniNode is saved back without the dialog (toast with "Speichern unter …"); WordCraft adopts the name chosen when saving. Checked in a browser for WordCraft only (temporary spec, not committed) | `hosted/*craft/patches`, `hosted/wordcraft/build.mjs`, `packages/ui/kit/files.js`, `packages/sdk/src/compat.ts` |
| Craft apps: light and dark | Every Craft app follows the system appearance. The patches give each app's lightest theme MiniNode's white surfaces and neutrals (DesignCraft Light, PhotoCraft Pro (Light), FilmCraft Light, LightCraft Paper); DesignCraft and LightCraft replace the grey defaults earlier builds stored once per account (`designcraft.theme-follow`, `lightcraft.theme-follow`). Checked in Chromium in light and dark for DesignCraft, PhotoCraft, FilmCraft and LightCraft (temporary spec); idle main-thread time 3–4 % each | `hosted/{designcraft,photocraft,filmcraft,lightcraft}/patches` |
| Reiseplaner brief | Feature spec for a trip planner (reuses Kalender, Bill the Splitter, the Kalender map) | `docs/ai/briefs/reiseplaner.brief.md` |
| Data API schemas | Every deploy's `supabase config push` reset the exposed schemas to `public, graphql_public, platform`, hiding `app_sportplaner`, `app_haushalt`, `app_medialog` and `app_wunschliste` until each app's next deploy (2026-10-20: Sportplaner empty while the Kalender still showed its sessions). `scripts/keep-app-schemas.sh` now writes the live app schemas into the pushed config, `mininode expose` re-exposes every app with tables on each deploy, and `exposeSchemas` refuses to write a list it could not read. Sportplaner shows "could not be loaded" instead of an empty library | `.github/workflows/deploy.yml`, `packages/cli/src/deploy/migrate.ts`, `hosted/sportplaner/js/boot.js` |
| Anywhere-installable | `mininode.config.json` holds the domain, Cloudflare account, Supabase references and repository (`mininode init`, `configure`, workflows via `load-config`; CI checks `configure --check`). **Desktop edition**: `apps/desktop-host` (the platform Workers in workerd via Miniflare) + Supabase in Docker (`infra/desktop`), `install.sh`/`install.ps1`, `mininode-desktop` (start, add, backup, restore, update, password), `mininode deploy --env desktop`. Optional Proxmox in nucbox-control (plain Docker host works). **Starter package** (`scripts/make-starter.sh`, no apps, leak-checked). Three setup runbooks (`getting-started`, `setup-cloudflare`, `setup-desktop`, `setup-both`). Login hardening (AI-proxy CORS, ES256-only verification, 10 sign-ins / 5 min, 12-character passwords) | ADR 0026, `docs/runbooks/`, `apps/desktop-host`, `infra/desktop`, `scripts/make-starter.sh`, CI jobs *Starter package* and *Desktop edition* |
| Wunschliste sort, categories, PDF | Sort by priority/name/price/website/category, category filter, free-text category per wish (`db/005`); PDF in two columns following the view; image links embedded via new `GET /image` + `mn.image`; desktop Workers reach only public addresses | `hosted/wunschliste/{sort,wishlist-pdf}.js`, `apps/api/src/routes/image.ts`, `packages/sdk/src/image.ts`, `apps/desktop-host/src/edge.ts` |
| Fast merges | Deploy plans first (`deploy --plan`); MuseScore and patched Craft apps build and ship only for changes to their own folder (gate and manifest still count; not SDK, kit, lockfile, `*.md`, `test/`); `apps` no longer waits for skipped builds; PR CI builds only the changed Craft app; a scheduled all-apps deploy (Mon/Thu 01:23 UTC) keeps caches warm and ships SDK/kit changes to them; `scripts/mark-program-apps.sh` for urgent cases | `.github/workflows/{deploy,ci,crafts}.yml`, `packages/cli/src/changed.ts`, `scripts/ci-changes.sh` |
| Apps as ZIP, from GitHub, auto-updates | Verwaltung → Apps → Als ZIP (export-app.yml `target: zip`, artifact 7 days, `/admin/app-zips`); Hochladen → Von GitHub installieren (submission with `repository`, integrate.yml clones); `platform.apps.auto_update` + nightly `auto-update-apps.yml` (auto-merge only with unchanged manifest) | ADR 0029, `supabase/migrations/20261124090000_github_install_auto_update.sql`, `apps/api/src/routes/{exports,submissions,updates}.ts`, `apps/portal/src/admin/{AppZips,Upload,Updates}.tsx` |
| Typetrainer | Touch typing, chording and fast coding: layouts as data (QWERTZ, QWERTY, Neo 2, Bone, Noted from xkb), a learning tree per layout (basics → fast typing, chording with per-layout chord tables, code characters → Python, JavaScript, Java), daily challenge, weak keys, own texts with categories, statistics; tables `sessions`, `texts`, `categories` | `hosted/typetrainer`, `e2e/typetrainer.spec.ts` |
| CAD G-code editor (phase 1a) | Editor mode `G-Code` in `hosted/cad`: live lint per dialect (bambu, marlin, klipper, fluidnc, grbl, linuxcnc, fanuc), toolpath simulator with time/path estimates, searchable bilingual docs (30 articles, generated `docs/index.json`), machines (built in: Bambu Lab A2L, Lowrider V4 FluidNC with Jackpot3 heads; custom ones; FluidNC `config.yaml` import), AI that edits as validated patches with lint feedback (up to 3 rounds, diff, Übernehmen, one undo step; max 50,000 lines), byte-exact export, tables `machines`, `gcode_files` (`db/002_gcode.sql`), files in `mn.files`. Spec `docs/superpowers/specs/2026-12-12-cad-gcode-ai-design.md`, plan `docs/superpowers/plans/2026-12-12-cad-gcode-editor-1a.md` | `hosted/cad/js/gcode/`, `hosted/cad/README.md`, `docs/wiki/cad.md`, `e2e/cad.spec.ts` (`cad: g-code workspace`, `cad: g-code ai`) |
| CAD | New app `hosted/cad` (static, amber, private): 2D drawing with typed coordinates and exact properties, 3D solids with CSG holes, views from 3D with hidden lines, print to scale with title block, STL/OBJ/DXF/G-code import, STL/OBJ/DXF/SVG/G-code export, AI assistant proposing validated operations (`claude-sonnet`/`gemini-flash`, 5 €), true ISO threads (helix, closed mesh), realistic WebGL view (PBR, shadow map, reflections, procedural materials), CSG in a Web Worker with islands and caching, assemblies (parts, multi-file import, insert project, fit check, part export), welded watertight STL/OBJ export, tables `projects`, `categories`, `history`; App-Bibliothek entry Spoolman | `hosted/cad`, `e2e/cad.spec.ts`, `infra/nucbox/library.json` |
| Rechnungen | New app `hosted/rechnungen` (static, blue, private): invoicing for DE/AT sole traders; legal checks per seller country (§ 14 UStG DE, § 11 UStG AT), tax modes (standard, small business, reverse charge, intra-EU, export), numbering format, issued invoices frozen with seller/customer snapshot and cancelled by Stornorechnung, own PDF layouts (DIN 5008, Modern, Kompakt) with own EPC/GiroCode QR encoder, PDFs in `mn.files`, Gmail send and payment reminder (`gmail: write`), bell + scheduled push when overdue, statistics per business year, ZIP year export; tables `customers`, `items`, `invoices`, `payments`, `history` | `hosted/rechnungen`, `e2e/rechnungen.spec.ts` |
| German formats | Date, month and time inputs as German parts in every browser; full dates as "01. Okt. 2026"; German numbers | `packages/ui/kit/ui.js`, `docs/ai/DESIGN-SYSTEM.md` §8 |

The Sportplaner map (tab "Karte") and course mode (editor step "Zeiten" → "Kurs") are live
since the PR #12 deploy. Earlier deploys stopped at medialog and never shipped them.

## Conventions worth knowing

- **Every visible text is a language key.** Apps read their texts with `window.mnI18n.t(key)` or
  `data-i18n` markup and ship `i18n/de.json` and `i18n/en.json` (Medialog: `public/i18n/`). The
  person picks the language in Konto; `mininode doctor` checks that both packages agree. German
  stays the default and the fallback. Details: ADR 0017, `docs/ai/LANGUAGE-PACKAGES.md`.
- **German formats in German, British formats in English.** The owner wants this strictly:
  numbers, dates and sorting follow `mnI18n.locale` (`de-DE`, `en-GB`).
  The German rules:
  - A full date is "01. Okt. 2026": `mnui.date.format(iso)`, or `Intl.DateTimeFormat('de-DE',
    { day: '2-digit', month: 'short', year: 'numeric' })`.
  - Times use 24 hours. Amounts look like "1.234,50 €", and typed amounts are read the German
    way.
  - Never show ISO dates or `dd.mm.yyyy` to users.
- **Date and time inputs** stay plain `<input type="date|month|time">`. The kit (`ui.js`, also
  loaded by the Sportplaner just for this) shows them as Tag · Monat · Jahr or
  Stunde : Minute.
  - e2e can still `.fill('2026-10-01')` the input found by its label.
  - To pick values like a person: `locator('.mn-date').getByRole('combobox', { name: 'Monat' })`.
  - Opt out per field or area with `data-mn-native`. Invalid fields get a German message under
    the parts (role=alert) instead of the browser bubble.
- **Apps that load the kit:** haushalt, kalender, wunschliste, memory, medialog and haushalts-inventar load
  `ui.css` and `ui.js`; the games also load `game.js`. The Sportplaner has its own styles and loads only `ui.js`.
- **Plain-script apps** (sportplaner, haushalt) share one global scope per page. Testable pure
  logic goes into its own file:
  - Sportplaner: `js/price.js`, tested by reading and evaluating the file in Vitest.
  - Haushalt: ES modules.
- **CI skips what a change does not touch** (2026-11-03): `scripts/ci-changes.sh` (tested by
  `scripts/ci-changes.test.sh`) sets flags from the PR diff; infra, desktop, database/e2e, the
  program builds (MuseScore, Crafts) and the dry-run deploy run only when their inputs changed, and
  a docs-only PR runs just the wiki and library e2e. A push to `main` runs everything except the
  program builds (Deploy builds those). The required check "Lint, typecheck, test" is now a summary
  job over changes, unit tests ("Lint, typecheck, unit tests"), dry-run deploy, infra and database,
  so the ruleset needs no change. When adding a job or a new input to one, extend the patterns and
  the test.

## Waiting on the owner

00000. **CAD G-code editor: your steps before relying on it (2026-12-12).**
   - Import your FluidNC `config.yaml` (CAD → G-Code → Maschine → Maschinen verwalten → FluidNC config.yaml importieren), check the values and save. The built-in Lowrider and A2L limits are starting values, not measurements.
   - Compare the work area of "Lowrider V4 (FluidNC)" (X 0..800, Y 0..1250, Z -100..100 mm) with your real machine.
   - Run each program in the simulator (tab Werkzeugweg) before running it on the machine; the lint does not replace a dry run.
   - Answer: should the A2L export plain `.gcode` (the default, and all that exists) or also `.gcode.3mf`? Plain `.gcode` is the raw program that the machine or Bambu Studio reads; `.gcode.3mf` is a zip wrapper with the G-code plus plate metadata and a thumbnail that Bambu Studio and the printer exchange. Not implemented.
0000. **Kalender: Google, Apple and groups (ADR 0010, 0033, 0034), after merging and deploying:**
   - Google: set the consent screen to **In production**, add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_TOKEN_KEY` to the environment `production`, run *Deploy*, then Dein Konto → Google → Verbinden + Freigeben and Kalender → Google Kalender → on (runbook `kalender.md`, owner checklist).
   - Deploy: the run failed at "Google sign-in" because the secret `GOOGLE_CLIENT_ID` ends in a space (the log shows `*** `). The workflow now strips whitespace and checks the format; still worth re-saving the secret without the space. Do not re-run the old failed run (it uses the old workflow file): the deploy after the merge, or *Run workflow* on `main`, picks up the fix. Worker secrets are trimmed on upload as well.
   - 2026-12-02 evening: the owner reports "Verbinde zuerst dein Google-Konto" after connecting, and Apple "just errors". No logs reachable from the session (Cloudflare connector sends no credentials, Supabase MCP refuses logs/SQL). Likely Google cause: the grant hand-over (`POST /google/connect`) ran before the 16:17 deploy, when the API Worker had no Google secrets, and the portal swallowed the 503. Now the portal shows why a hand-over failed, and sync errors carry the provider's message (`code|detail` in `gcal_sync.error`, `errorDetail` in the API, "Grund: …" in the Kalender). Next step: owner taps *Freigeben* again and reads the Apple reason.
   - 2026-12-02, after the diagnostics went live: Apple said "Invalid HTTP method string: MKCALENDAR" (workerd refuses that method; checked in miniflare: PROPFIND, REPORT, MKCOL pass, MKCALENDAR throws). Now extended MKCOL (RFC 5689), an existing writable calendar named "MiniNode" is reused, a refused creation becomes `apple_no_target` with steps. Not yet tried against real iCloud. Google said "Unerwarteter Fehler. (internal)" on `POST /google/connect`: the only call there that can throw is sealing with `GOOGLE_TOKEN_KEY`, so the key is most likely malformed (e.g. hex). Now `google_key_invalid` names it, and the deploy prints an error if `GOOGLE_TOKEN_KEY` or `VAULT_KEY` do not decode to 32 bytes. **Owner:** after the deploy read the Deploy log for that error; if it is there, `openssl rand -base64 32` → GitHub secret `GOOGLE_TOKEN_KEY` → Deploy → Freigeben.
   - Both syncs work (owner, 2026-12-02 evening, after `GOOGLE_TOKEN_KEY` was remade: it decoded to 24 bytes). Then: no loops, migration `20261202190000_calendar_no_loops.sql` (push plan skips calendars pulled from any service and events made in the other service's "MiniNode", `source_app`; a pulled event carrying an existing record id is skipped), pgTAP in `109_calendar_providers.test.sql`.
   - Apple (after the deploy with the Depth fix): open Kalender → Apple Kalender → Speichern to sync right away. If it still fails, the API log line `acal_sync_failed` has the iCloud answer (`sync 4xx: …`).
   - Apple: make an app-specific password at account.apple.com, Dein Konto → Apple Kalender, then Kalender → Apple Kalender → on. Check that "MiniNode" appears on the iPhone, that an event made on the iPhone in "MiniNode" or in an iCloud calendar shows up here, and that moving one occurrence of a series on the iPhone arrives as a single event. This was never run against real iCloud (only against an in-memory CalDAV server), so report anything odd with the API log lines `acal_*`.
   - Groups: with a second person, make a group, share "Meine Termine", plan an event, accept it on the other account.
000. **Portal viewers (ADR 0032): try on the tablet after the deploy.** Close and reopen the installed MiniNode app, open Typetrainer: no light bar on top. Check sign-out from an app, a link from an app to another app, and (after switching on Verwaltung → Einstellungen → "Externe Seiten im eigenen Viewer") a Wikipedia link (opens with MiniNode's bar) and a GitHub link (opens under Chrome's bar). Android may take a day to pick up the dark `theme_color`.
00. **Updates (ADR 0028) were never run against GitHub from here.** Try them once: Verwaltung → Updates → MiniNode (needs `LIBRARY_DISPATCH_TOKEN` and a release newer than the installed one), and with an app that has `"repository"` in its mininode.json. Optional: secret `INTEGRATE_TOKEN` with *Workflows: read and write* so workflow files update too (otherwise the pull request says they were skipped). The first platform update on an installation made before this change has no file list yet, so it removes nothing; later ones do.
0. **Before merging the anywhere-installable work (ADR 0026), upgrade the physical server once:**
   - add `MININODE_OWNER=sulpharus` to `platform.env`, and `MININODE_OWNER=sulpharus`, `MININODE_REPO=Sulpharus/PrivateAppHosting`, `MININODE_DOMAIN=mininode.app` to `/etc/mininode/deploy.env` (they used to be built into the scripts; without them the physical server deploy stops);
   - a staging domain now lives in `mininode.config.json` (`environments.staging.domain`), no longer in the variable `STAGING_DOMAIN`;
   - sign-in limits in Supabase drop to 10 per 5 minutes per address (people behind one router share it) and passwords need 12 characters;
   - old Wine containers carry the label `app.mininode.app`: `docker rm -f` them once, new ones use `app.mininode.slug`.
0. **Anywhere-installable work (ADR 0026), nothing merged yet:**
   - The desktop edition ran end to end on Linux in this session (installer, login in a real browser, two apps, backup, restore, password reset). **Not tested on real Windows or macOS or ARM hardware:** try `install.ps1` once on Windows and `install.sh` on a Mac.
   - Review the starter ZIP once (`scripts/package-release.sh 0.1.0 /tmp/out`, then unpack it): it is built to carry nothing of this installation, and the build stops when it finds something; but read `docs/runbooks/setup-cloudflare.md` as a stranger would.
   - License is PolyForm Noncommercial 1.0.0 (`LICENSE`, "Required Notice" names `Sulpharus`): change the notice if the licensor should be named differently. Apps you export need their own license.
   - The migrations `…_app_identity` and `…_app_catalog` no longer seed an origin backfill and the "ATT" link tile (already applied here; a new installation starts empty).
0. **Check in Verwaltung → Hochladen and Apps (nothing the code can do for you):** the page still
   says "Der automatische Einbau ist noch nicht eingerichtet" until `LIBRARY_DISPATCH_TOKEN`
   (fine-grained token, Actions: read and write, secret of the GitHub environment `production`)
   exists and a deploy ran; add `INTEGRATE_TOKEN` too. New migrations
   (`…_profile_language`, `…_app_icons`) are applied by the deploy.
0. **For the new upload features** (all optional until used, each page says what is missing):
   - **A ruleset on `main` that requires the CI checks** (Settings → Rules → Rulesets: *Lint,
     typecheck, test*, *Database, integration and e2e*, *Infra scripts and images*, *Secret
     scan*). Without it GitHub lets you merge a red pull request, as happened with the first two
     uploads (`runbooks/uploads.md` step 4);
   - `INTEGRATE_TOKEN` (GitHub secret: contents + pull requests write) so CI and deploy run on
     what the integrate workflow creates; `INTEGRATE_AUTOMERGE=true` (variable) only after the
     ruleset exists (it then merges when the checks are green);
   - `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` as secrets of the API Worker for
     program uploads;
   - the migration `20261001150000_…` (the deploy applies it) and a release tag when you want the
     packages (`git tag v0.1.0 && git push origin v0.1.0`).
0. **Backups** (`runbooks/backups.md`): add the secret `BACKUP_PASSPHRASE` (16+ characters, also in your
   password manager) to the GitHub environment `production`, then Verwaltung → Sicherung works.
   Do one restore drill into a staging project; restoring into the hosted project is verified on the
   local stack only.
1. Approve the suite requests under Verwaltung → Gemeinsame Daten:
   - Kalender: event delete, the other types read;
   - Sportplaner: activity write;
   - Haushalt: contract write;
   - Aether Notes: event delete (its meetups appear in the Kalender with their place).
2. Enter the Geoapify key under Verwaltung → API-Schlüssel (free account at myprojects.geoapify.com; Kalender and
   Aether Notes share it). Until then the maps use the free OpenStreetMap services as a fallback.
3. **Google (sign-in, Gmail and Calendar in apps, Kalender sync):** the code is complete, but the
   deploy skips it because the GitHub environment `production` has no `GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET` or `GOOGLE_TOKEN_KEY` (checked in the 2026-10-20 deploy logs). Create the
   OAuth client (`setup-cloudflare.md` (section 9, Google); consent screen **In production**, not Testing, or
   refresh tokens expire after seven days), add the three secrets (`GOOGLE_TOKEN_KEY`: `openssl rand
   -base64 32`, keep a copy), run a deploy, then connect Google under "Dein Konto" and switch on
   "Google Kalender" in the Kalender. Until then *Dein Konto* shows the admin a card with these
   steps.
3. Physical server setup (`nucbox-install.md`): `vars.NUCBOX_TUNNEL_ID`, deploy SSH key, Access
   secrets. Container apps and the App-Bibliothek need it.
4. GitHub tokens:
   - `LIBRARY_DISPATCH_TOKEN`: Actions write, this repository. Starts the library and export
     workflows.
   - `CATALOG_TOKEN`: Contents read, this repository. Goes into `/etc/mininode/deploy.env` on
     the physical server.
   - `EXPORT_REPO_TOKEN`: Administration + Contents write, all repositories.
   - See `app-library.md` and `app-export.md`.
5. Exported apps carry no license of their own: add one before sharing.

## Open and proposed work

- **Rechnungen, not yet checked against the real stack.** The app ran only against the preview SDK in
  headless Chromium (no Docker in that session): run `pnpm db:test` for `hosted/rechnungen/db/001_init.sql`
  and `pnpm e2e e2e/rechnungen.spec.ts`. Gmail sending and push need a real Google connection and device.
  Not built: e-invoices (XRechnung/ZUGFeRD), needed for German B2B invoices from 2027/2028.

- **CAD, not yet checked against the real stack.** The app and `e2e/cad.spec.ts` ran only against the
  preview SDK in headless Chromium (no local Supabase in that session); run `pnpm e2e e2e/cad.spec.ts`
  once and try the AI assistant on MiniNode (the preview has no AI). The realistic view was checked in headless Chromium with SwiftShader only; look at it once on a real GPU (light and dark). The Spoolman entry's image config
  (port 8000, user 1000, data path) is from its documentation, not inspected: install it once.
- **CAD G-code editor (phase 1a), unverified.** Everything below was built without Docker or a real machine.
  - The Bambu and FluidNC command facts, the dialect data and the two built-in profiles come from memory and the owner's plan; only the three articles with machine-specific facts (`bambu-a2l`, `fluidnc-lowrider`, `heads`, in de and en) carry `status: unverified`, but the command and dialect articles rest on the same unchecked sources: check all of them against Bambu's and FluidNC's documentation.
  - `hosted/cad/db/002_gcode.sql` (`machines`, `gcode_files`) was not run through pgTAP locally (`pnpm db:test` needs Docker); the CI database job runs it. `pnpm e2e e2e/cad.spec.ts -g "g-code"` (`cad: g-code workspace`, `cad: g-code ai`) could not run locally either; CI runs it, and reload persistence of G-code files was only checked with the preview SDK.
  - The AI patch and lint loop ran only against fakes: try it once with the real models (claude-sonnet, gemini-flash, gemini-pro), including how well it holds to the prompt-injection rule (program text and comments are data, never instructions).
  - No program has run on a real machine.
  - Deferred minors, worth a follow-up: the editor's selection is not clamped when its window moves; mixed line endings become CRLF and CR-only endings LF (documented in the wiki and README); no `forced-colors` styles for the editor; the gutter title is one per line, not per marker; toolpath playback is not decimated above 150,000 moves and `highlightLine` is O(n) per call (build a Map); AI analysis runs synchronously up to twice per round below 50,000 lines (about 0.3 s each).
  - Not interpreted yet: G54-G59, G10, G53, G93, canned-cycle repeats, A/B axes. Proposed: an info diagnostic when G54-G59, G10 L2/L20 or G53 appear, since the simulator ignores them.
  - Proposed: `unpackMoves` rebuilds up to 1,000,000 move objects on the main thread (a 1M-move program kept the page busy for more than 45 s in headless software rendering); let the toolpath read the packed arrays.
  - Proposed: check the Bambu A2L start-code lint against real A2L files (the spec asks for it); false positives there are likely.
  - An unsaved G-code draft (last save failed on leaving the project) lives in page memory only: a reload loses it (the page asks first).
  - Proposed (spec phase plan; each phase its own plan and reviewed PR): **1b CAM** (profile, pocket, drill, face, tabs, ramps, post-processors and machine profiles; the AI runs CAM operations from a drawing, output simulated), **1c FDM slicer** (perimeters, infill, top/bottom, supports, brim, retraction for Marlin/Klipper; a cube and a bracket slice and simulate; a `.gcode.3mf` export belongs here), **2 kernel** (kernel spike, STEP export, AI builds complex parts through a feature script), **3 market research and assemblies** (matrix against Fusion, SolidWorks, Onshape, FreeCAD, Shapr3D, Inventor, Rhino, then features and assemblies with mates, row by row).
- **Wunschliste: photos of whitelist-only lists.** Uploaded photos live under
  `wunschliste/shared/wishes/<uuid>.jpg`, readable by everyone with the app (`may_access_app_file`).
  The whitelist (db/006) hides wishes, not these files. Fix: store photos of whitelist-only lists in
  a path whose storage policy asks `app_wunschliste.can_see`, and move them when the visibility
  changes. The sheet tells users meanwhile.
- **MuseScore Studio (`hosted/musescore`), in progress since 2026-11-03.** The owner wants the full
  desktop editor in the browser (Chrome/Edge desktop, as an installed app window; no mobile),
  original name, MS Basic SoundFont, scores private per person in Supabase (`mn.files`) with
  export/import, no ads or paywalls, German and English, plugins shared by everyone, and a sound
  library (SoundFonts and sound effects) with private and shared folders. Read
  `hosted/musescore/README.md` first.
  - **Runs locally (headless Chromium with SwiftShader WebGL, test server with the gate's CSP and a
    stand-in SDK: `hosted/musescore/test/`, see its README):** start in about 5 s, German UI, WebGL rendering, home
    page without online parts, new score dialog and score view (palettes, toolbars), Ctrl+S → MiniNode
    save dialog → file in storage, File → Open lists MiniNode files, Plugins page shows MuseScore's
    and shared plugins (14 open-source ones tested), Klänge panel lists folders and effect keys; the
    generated effects SoundFont parses with an independent SF2 parser.
  - **Checked on 2026-11-03 (local build, same harness):** playback with sound (clock runs, output
    peak about 0.12 while playing), reopening a MiniNode score from the recent list and through the
    session-restore prompt after a reload, exports to PDF, PNG, MusicXML (.mxl), MIDI, MNX and LRC into
    MiniNode, keyboard focus back in the editor after the save dialog (Ctrl+O opens the open dialog);
    opening from MiniNode through File → Open; copy and paste of notes; Tools → Explode. Against the
    original program: ten of MuseScore's own MusicXML reference files (clefs, guitar tablature, drum
    sets, transposing clarinet, voice and piano, orchestral brackets, two key signatures) open and
    export with identical musical content, and an ensemble built in the new-score dialog has the
    right written keys and pitches (alto sax A major/+M6, horn in F G major/+P5, trumpet in B♭ D
    major/+M2, guitar +8va, alto clef viola, grand-staff piano).
    Fixed on the way (patch, `web/`, kit): the playback controller set up no tracks when the engine's
    sequence arrived before the score; the worklet engine never processed its async messages; the
    worklet glue read `HEAPU8`, which Emscripten 4 no longer exports, so the processor died on its
    first block; SoundFonts were named after their blob id, so "MS Basic" was never found (the page
    now appends the file name, the loader strips it); the recent list dropped MiniNode scores after a
    reload; `kit/ui.js` restored focus to the shadow host instead of Qt's input; File → Open lost the
    chosen file (its promise resolved before anyone listened); events Qt queued during a dialog lost
    their target (the page now keeps it) and Qt's queue broke under a nested event loop, and Qt's
    paste replaced MuseScore's copied notes with the empty browser clipboard (both fixed in
    `toolchain/qt-qtbase.patch`, so CI builds Qt once more).
  - **Fixed on 2026-11-04:** audio export (WAV, MP3, OGG/Opus, FLAC, AAC): the engine build turns
    `MUSE_MODULE_AUDIO_EXPORT` on and sends the rendered file back with its answer (the worklet
    has its own file system); the files are valid and not silent. Closing the tab counts as a normal
    quit (the session prompt only appears when a score has unsaved changes). Qt's own German texts
    (qtbase, qtdeclarative from qttranslations) ship with the program ("Abbrechen" etc.).
  - **Test harness note:** headless Chromium lacks `window.chrome`, so Qt installs other clipboard
    handlers than in real Chrome; set it in an init script, and grant clipboard permissions.
  - **Checked on 2026-11-04:** print (PDF in a new tab), opening a file from the device (file-field
    path; headless cannot drive the native picker), ZIP export and import (settings apply after a
    reload), settings snapshot across browsers, Preferences, Style, Page settings, Transpose, Parts,
    Mixer, Piano keyboard, Timeline, Instruments, all menus. **Not yet checked:** anything against the
    real Supabase, sound effects folders reaching the engine, Help links (Qt opens them with
    `window.open`), translation-update check (needs musescore.org).
  - **Added on 2026-11-04 (PR 61, checked in the harness):** "Partituren" panel (versions of
    MiniNode scores in `.versions/`, sharing in `scores/`), the GeneralUser GS library in "Klänge",
    thumbnails in the recent list, autosave every minute with the copy in the account
    (`.autosave/`, removed on save; restore after a reload brings the edits back), MIDI keyboards
    through Web MIDI (`WebMidiInPort` in the patch; a fake input in `scenario`-style tests enters
    notes), preferences without welcome/update/video switches, welcome and cloud-upload images left
    out (module 79 MB, 23.8 MiB as .br). Print calls `print()` in the PDF tab: **check in real
    Chrome** (headless cannot show the print dialog).
  - **Next:** check print and MIDI with real devices in Chrome; further size work would need
    lazy-loaded modules (remaining big parts are code). Merged to `main` with PR 57 on 2026-11-03;
    wiki article `docs/wiki/musescore.md` and `neuigkeiten.md` lines exist.
  - **Debugging the engine:** it logs nothing in a release build. Locally, switch
    `muse::runtime::isDebug()` in `src/web/audioengine/webaudioengine.cpp` to `true` and add
    `print`/`printErr` that call `debugLog` to the `MuseAudio` object in the packaged worklet file;
    `web/mn-audio.js` shows the engine's string messages and a dead processor in the console.
  - **Local build:** Qt 6.10.2 for WebAssembly in `~/build_tools/Qt/6.10.2` (from
    `toolchain/build-qt.sh`), MuseScore tree `~/src/musescore` with the patch applied; helper scripts
    `hosted/musescore/test/ms-ninja.sh` (incremental build) and `ms-test.sh` (build, package with
    `MUSESCORE_PREBUILT` and `MUSESCORE_PLAIN_WASM`, smoke test). The MuseAudio engine has its own
    build folder: `cmake --build <tree>/build.audio`. Qt and the built tree live outside
    the repo; a new container must rebuild Qt (about 2 hours). CI's build artifact cannot be
    downloaded here (blob storage is blocked by the network policy). `download.qt.io`, `musescore.org` and
    `michaelnorris.info` are blocked by the cloud network policy; Emscripten's zlib port download is
    blocked too (seed `emsdk/upstream/emscripten/cache/ports/zlib` from a git clone).
  - **Patch workflow:** work in a clone of the tag (`git apply patches/mininode.patch`), then
    `git add -N <new files> && git diff > hosted/musescore/patches/mininode.patch`.
  - **CI:** `musescore.yml` builds end to end since 2026-11-03 (Qt about 1.5 h, MuseScore about 30 min
    on a cold compiler cache). Caches are per branch: a PR reads `main`'s cache, not the reverse, so
    the first run on `main` after the merge built Qt again. A push cancels the running build of its
    branch; the compiler cache is saved even when the build fails.
  - **Owner to do:** upload the plugin pack handed over in the chat on 2026-11-03 (13 ZIPs, one per
    plugin, through the Plugins panel). MN Better Notation is on GitHub
    (`mnorrisvuw/MN-Better-Notation-Plugins-for-MuseScore`); its `getAssetPath` needs
    `Qt.platform.os === "wasm"` next to `"linux"` (the pack's copy has that), and its two layout
    plugins need fonts the browser cannot install.
  - **Known limits:** JSPI needs Chrome/Edge 137+; no MIDI keyboards yet; device files in the recent
    list cannot be reopened after a reload; only English and German UI; no VST, Muse Sounds or Muse
    Hub content; anyone with the app can add or remove shared plugins and sounds.

- **Contract step of the table move (ADR 0022):** Sportplaner and Haushalt still carry their old kv
  entries (`act:`, `plan:`, `tx:`, `rec:`, `profile:`, `settings`) as a backup, and the copy code
  (`copyFromKv`). After the owner has used both apps on the tables for a while and says so, a
  release deletes the old entries and the copy code. Not before.
- **Sharing the whole platform** (PLAN §15.2): proposed, the owner has not decided yet.
  - Next steps would be to move instance settings into one `mininode.config.json`, then
    generate a clean public template repository.
- **"Aether Notes":** the owner will upload it through Verwaltung → Hochladen once the upload
  features are live (it could not be sent into the chat). If the script sends it to review, the
  issue with label `ai-review` carries the report; work it with the `integrate-app` skill.
- **Sentinel** (AI Studio insurance manager, `window.MiniNode` shim) was the test case for
  `mininode integrate`: it integrates by script, builds and passes doctor. It was not committed to
  `hosted/`; upload it again from Verwaltung when wanted. Its scan/OCR feature needs image support
  in the AI proxy (not there yet, see ADR 0013). The zip held one app although two were announced.
- **Not tested on production:** the upload workflows, the R2 upload, the physical server program install
  and the personal-key proxy path run only against unit tests and the local database. Try each once
  with a small file before relying on it. The e2e stack has no API Worker, so saving a key and
  starting an upload are not covered by Playwright.
- **App-Bibliothek entries are untested on real hardware.** Stirling PDF may need its own
  user or root. The health check rolls back a failed start.
- **PDF import was tested with generated statements only.** Ask for a redacted real one if a
  bank's layout is not recognised.
- **Kalender "403 Forbidden" (2026-10-01):** the owner found and fixed the cause outside the
  code.
  - Useful to know: the gate's own refusal is a styled page "Kein Zugriff auf …".
  - A bare "403 Forbidden" therefore comes from somewhere else (Cloudflare, or Google's
    consent screen).
- **Changes not visible to the owner:** usually a cached PWA version. Tell them to reload or
  reopen the app.

## Working in this repository (cloud sessions)

- **Local stack.**
  - Start it with `scripts/cloud-stack.sh`, then `pnpm exec supabase db reset --local`.
  - The container restarts now and then. Run both again when `docker ps` fails.
  - Integration tests: `scripts/with-local-supabase.sh pnpm --filter <pkg> exec vitest run <file>`.
  - e2e: `pnpm e2e <spec>`.
  - Docker Hub rate limits can stop `supabase start` (realtime image) and `pnpm db:test` (pg_prove
    image). Then set `[realtime] enabled = false` in `supabase/config.toml` for the start (do not
    commit it), and run the pgTAP files with psql: `psql "$DB_URL" -f supabase/tests/00_helpers.test.sql`,
    then each file, failing on `not ok` (all files pass this way).
  - Locally no API Worker runs; the SDK calls `localhost:5173/api/…`. `e2e/kalender-groups.spec.ts`
    answers those calls with the API app in the test process (`page.route` → `app.request`).
  - For screenshots: write a temporary spec under `e2e/` that saves into the scratchpad, run
    it, and delete it.
- **Stale dev servers.**
  - Find them with `ps -eo pid,args | grep -E "[w]rangler|[b]in.ts dev|[v]ite"` and kill them
    by PID.
  - `pkill -f` with a pattern can kill your own shell.
- **Reviews.** The `reviewer` subagent found real bugs in every larger change. Examples:
  - env-file expansion;
  - symlinks in exports;
  - unscanned binaries;
  - inconsistent monthly-fee totals;
  - date fields: lost on form reset, partial edits wiped, `type="month"` read as text in
    desktop Firefox and Safari (the kit now reads the attribute and checks min/max itself).
- **Secret scan.**
  - gitleaks runs over every commit of a PR.
  - Fake keys in tests must be built at runtime, e.g. `['eyJ…', '…'].join('.')`.
  - Findings already pushed go into `.gitleaksignore` by fingerprint.
- **Git.**
  - Never force-push or rewrite history.
  - Never merge without the owner's explicit "mergen".
  - After a merge, restart the branch from `origin/main`.
- **Network.**
  - Deploys reach the production database through the Session pooler (`SUPABASE_DB_URL`,
    user `postgres.<ref>`, URL-encoded password); the direct `db.<ref>.supabase.co` host is
    IPv6 only and fails on GitHub runners.
  - `*.mininode.app` and the production Supabase cannot be reached from the container
    (proxy 403), and the Supabase MCP server does not connect.
  - To check a deploy, use the GitHub Actions job logs.
  - The Cloudflare MCP tools can read Workers.
  - Docker Hub (`registry-1.docker.io`, `hub.docker.com`) works, e.g. for pinning image
    digests.
- **Owner preferences.**
  - Reply in German, unless they write English.
  - Be direct and concise.
  - Confirm before destructive steps.
  - Finish every open task before reporting back.
  - Document in the repo (PLAN.md, ADRs, runbooks, this file), not in the Obsidian KB.
