# AI roadmap

Goal (owner, 2026-12-10): an agent that uses the data of all apps, operates any app as
efficiently as a dedicated tool, and builds apps inside MiniNode; AI that is free or cheap by
default with flagship models paid by the meter; every person decides what their agent may see.
Design: ADR 0035 (agent access) and ADR 0036 (providers and tiers). Nothing below is built unless
marked done.

| # | Step | Why first | Status |
| --- | --- | --- | --- |
| 1 | Sculta app, skills `sculta` and `sprite-stacking-stack` | First app that is built for AI use; the test case for step 4 | done (PR 84, untested on the real stack) |
| 2 | OpenAI-compatible provider, `ai_providers`, dynamic aliases, tiers, fallback (ADR 0036) | Self-contained, testable with unit tests, gives free and cheap models at once | built (unit tests; migration and admin page not yet run on the real stack). Open: per-person cap for paid aliases, gateway routing, cost view (step 7) |
| 3 | `agent_tokens`, the account page, the spike for acting as the user (ADR 0035 §4) | Decides the whole MCP design; small | built (pgTAP and the account page not yet run on the real stack). Spike answered on paper: a minted session fails `mfa_ok()` for people with an authenticator, so data tools need `platform.agent_*` functions |
| 4 | `apps/mcp` with core tools, the manifest field `mcp`, Sculta tools | The connector; Sculta proves "as efficient as a dedicated server" | core `apps` + Sculta tools built (real engine in the tests); the manifest field `mcp`, data tools and the Sculta project hand-over are open. claude.ai connector unverified (needs OAuth?) |
| 5 | Agent guides: a short `agent` section per app (`app_help`), `mininode doctor` checks it | Makes any app usable by an agent without reading its source | open |
| 6 | Builder tools (read and change app files, doctor, pull request) | Building apps from the agent; needs 3 and 4 and review rules | open |
| 7 | Cost view per person and per alias, per-token caps | Keeps flagship use visible | open |

## Ideas not yet decided

- A prompt library shared across apps (prompts as records, versioned).
- Agent memory as a suite collection the person can read and edit.
- The agent proposing automations (a record in a calendar, a reminder) that the person confirms.
- Printable-part checks for Sculta (the upstream `sculta-print` crate: printer profiles, DFM checks).
- Routing by task: a cheap model plans, a stronger one is only asked for the hard step.

## Constraints that shape the design

- Consumer subscriptions (Gemini, Claude) have no API for third-party apps. Claude reaches MiniNode
  through the MCP server with the owner's subscription; MiniNode's own AI features use API keys.
- Free endpoints throttle and change terms: fallback chains and notional prices keep budgets true.
- RLS stays the only security boundary; a token's scope is an extra filter, never the only check.
