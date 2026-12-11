# ADR 0035: Agent access: one MCP server for all of MiniNode, with personal tokens

- Status: accepted; built so far: tokens (§2, §3 apps and builder flag) and `apps/mcp` with `apps` and the Sculta tools (§1). Not built: data tools (§4), builder tools, record scopes, OAuth (§5)
- Date: 2026-12-10

## Context

The owner wants to work with MiniNode from Claude (claude.ai, no local install) and later from other
agents. The agent should (1) use the data of the apps across apps, (2) operate any app as
efficiently as a purpose-built MCP server would (the first case is Sculta: evaluate, inspect and
export 3D parts), and (3) build and change apps inside MiniNode. Each person decides what their
connection may see and which apps it may use.

## Decision

### 1. One remote MCP server, tools per token

`apps/mcp` is a Cloudflare Worker at `mcp.<domain>` speaking MCP over Streamable HTTP (stateless:
JSON responses, no server-side session). Claude connects to it as a custom connector.

The tool list depends on the token, which keeps it as lean as a specialised server:

- **Core tools** (always, few, terse descriptions): `apps` (list what this token may use, with a
  one-line purpose each), `app_help(slug)` (the app's agent guide: rules, examples, limits; loaded
  on demand, never up front), `records` (query and write suite records, ADR 0002), `table`
  (typed tables of an allowed app, `mn.table` semantics), `kv`, `files`.
- **App tools**: an app may declare `mcp.tools` in `mininode.json` (name, description, JSON Schema
  of the input, a handler). Only apps the token allows appear, as `<slug>_<tool>` (for Sculta:
  `sculta_eval`, `sculta_inspect`, `sculta_export`). Handlers run in the MCP Worker (WebAssembly
  engines such as Sculta run there with the same vendored file the app ships) or call the app's
  own server code. Results are compact: text first, big payloads become a file in the person's
  MiniNode files and the tool returns a short link, not bytes.
- **Builder tools** (opt-in per token, admin and trusted users only): read and write the files of
  an app they may edit, run `mininode doctor`, open a pull request. They reuse the GitHub flow of
  ADR 0012 and 0029: the agent never deploys, it proposes a change that CI and a human merge.

Progressive disclosure is the efficiency rule: the model sees names and one line per tool, and
pulls `app_help` only for the app it works on. A typical Sculta session therefore costs the same
tokens as with a dedicated Sculta server.

### 2. Personal tokens

- Dein Konto → Agenten (Verwaltung shows counts only): create a token with a **name**, an
  optional **expiry**, and a **scope** (below). The secret (`mnk_` plus 32 random bytes,
  base64url) is **shown once**; the database stores only its SHA-256 and the last four
  characters. Any number of tokens; each can be revoked at once. Last-used time and the calling
  client are recorded; revoking and creating are audited.
- Table `platform.agent_tokens` (user, name, hash, last4, scope, expires_at, revoked_at,
  last_used_at). No client grants; the API Worker writes it, the MCP Worker reads it through a
  security-definer function that takes the hash. The token authenticates only to `mcp.<domain>`
  and is no Supabase session.
- Tokens never exceed their owner: if the user loses access to an app or is deleted, the token
  loses it too (checked on every call, not at creation).

### 3. Scope: what a token may touch

Per token, chosen by the user in a checklist:

- **Apps**: an allow-list of slugs. An app not listed does not exist for this token: its tools,
  tables, kv and files are not reachable and `apps` does not name it.
- **Mode per app**: `read` or `read+write`. Default is read.
- **Suite data**: record types or collections (ADR 0002) the token may read or write; default none.
- **Builder tools**: off by default.
- **AI budget**: calls the agent makes through MiniNode's AI proxy count against the person's
  budget and optionally a per-token monthly cap.

### 4. How the Worker acts as the user (open: data tools)

The Sculta tools only compute, so they need no database access beyond verifying the token. The
tools that read or write app data (tables, kv, files, suite records) must act as the user without
weakening RLS, which needs `platform.app_access(slug)` (user and calling app) and, through
`has_grant`, `platform.mfa_ok()`.

Findings from reading the code (not yet tried against a real stack):

- The idea of minting a short-lived user session (`generateLink` + `verifyOtp`) **does not work for
  people with an authenticator app**: such a session is aal1 and `mfa_ok()` turns every
  `has_grant` into false. The Worker also cannot sign its own JWTs (the project verifies with
  asymmetric keys, JWKS only).
- So the data tools need `security definer` functions `platform.agent_*` that take the token's user
  (never a parameter the Worker may choose freely), check scope and the owner's current grant
  (`agent_token_verify` already cuts the scope down), and repeat the access rules of the data mode
  they touch. The second factor was proven when the token was created (`mfa_ok` and a recent
  sign-in are required there), which is the reason a token may skip it afterwards.
- Every such function needs a pgTAP test per data mode (private, group, team, readonly,
  shared-account) and a meta-test that none runs without a scope check. That is the real work and
  it should start with `kv` and records, where the rules are in one place, not with typed tables.

### 5. Authorisation to the connector

Claude Code and other clients that take a header send the token as `Authorization: Bearer`. For the
connector UI of claude.ai this is **unverified**: it may accept only no authentication or OAuth. If
it does, the way in is a small OAuth 2.1 layer (authorization code with PKCE and dynamic client
registration) whose consent step is "pick or create a token"; the token stays what is checked. OAuth (so a person signs in with the MiniNode login
and approves scopes on a consent screen) can be added later without changing tokens: the token
becomes what OAuth issues.

## Consequences

- One connector for everything; adding an app's agent tools is a manifest change, not a new
  server.
- A leaked token is limited to its scope, visible in the account, revocable at once, and cannot
  deploy anything.
- Sculta's engine runs in two places (browser, MCP Worker) from one vendored file; the app's
  `mcp` handler and the browser use the same `runScript`.
- Needs: migration `agent_tokens` with pgTAP, `apps/mcp` with its CI smoke test, a manifest field
  `mcp` (schema, doctor, docs/ai spec), the account page, wiki articles.
- The per-token rate limit is per isolate; a hard limit is a Cloudflare rate-limit rule on `mcp.<domain>`.
- No CORS or Origin handling: browser clients are not supported, only agents that send the bearer header.
