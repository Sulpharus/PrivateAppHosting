# ADR 0037: People's own AI keys

Status: accepted, built (first slice)
Date: 2026-12-11

## Context

AI calls come from a shared pool: the admin's provider keys, paid for by the owner, limited by
budgets. Owner decision (2026-12-11): people with their own AI account should be able to use it
without the owner entering or holding their keys. A consumer subscription (ChatGPT Plus, Claude
Pro, Gemini Advanced) is not an API key and offers no sign-in that third-party apps may use, so
the thing a person can bring is an **API key**. Using a subscription through an agent is already
covered by the MCP server (ADR 0035).

## Decision

1. **A person stores a key per provider** (`google`, `anthropic`, or any provider the admin
   added) under Konto → Eigene KI-Schlüssel (`/account/ai-keys`). Only the AI proxy handles it:
   `GET/PUT/DELETE /v1/keys[/<provider>]`. The browser gets the provider list and the last four
   characters, never a key back.
2. **Encrypted before it reaches the database**: AES-GCM with the platform's `VAULT_KEY` (the
   one that already protects API keys, ADR 0006), additional data `<user_id>:<provider_id>`, so a
   copied row opens neither for another person nor for another provider. `platform.user_ai_keys`
   has no grant for `authenticated`, not even select; only the service role.
   Without `VAULT_KEY` the feature is off (503), which is also the kill switch.
3. **Resolution per request**: if the person has a key for the requested model's provider, the call
   uses it. Nothing is reserved against the pool (the owner pays nothing); the call is logged by
   `platform.ai_log_own` as settled at cost 0 with `own_key = true`, so budgets do not move and the
   usage views still show it. Fallbacks (ADR 0036) are limited to models the person also has a key
   for. No key for the provider: the pool path, unchanged.
4. **No silent fallback to the pool**: when the provider turns the person's key down (401/403),
   the call fails with `own_key_rejected`. Spending the owner's money because a personal key was
   wrong would surprise both sides.
5. **Saving a key checks it** against OpenAI-compatible providers (`GET <base_url>/models`); only a
   clear 401/403 rejects. Gemini and Claude keys are not checked on save.
6. A provider's `base_url` is where the person's key goes, exactly as for the pool key (ADR 0036);
   the admin sets those addresses (recent sign-in), people cannot.

7. The pool's AI Gateway token is still sent with an own-key call (the gateway only logs and
   rate-limits); the person's key replaces the provider key. A key that cannot be read (database
   error) fails the call with 503, never a silent switch to the pool.

## Sign in with OpenRouter

For a provider whose `base_url` host is `openrouter.ai`, the page offers OAuth PKCE (S256) next to
pasting. The portal makes a verifier and a random `state`, keeps both in `sessionStorage` (the
verifier is not the key) and sends the person to `openrouter.ai/auth` with `callback_url` set to
`/account/ai-keys`. On return the page checks `state`, removes the query from the URL and posts
`code` and `verifier` to `POST /v1/keys/:provider/exchange`. The proxy trades them at
`openrouter.ai/api/v1/auth/keys` (10 s timeout, no redirects), validates the key's shape and stores it
like a pasted one, so the key never reaches the browser. A refused code (4xx) is `code_rejected`; an
unreachable provider is 502. The code is single-use and expires after 10 minutes (per the provider's
docs, read 2026-12-11). The person can revoke or cap the key at OpenRouter.
Not yet tried against a real OpenRouter account; the callback is the portal's own `https` address, and
OpenRouter's rules for `localhost` callbacks may make the flow unusable in local development.

## Not built

- A rejected Claude key on a **streamed** call shows up as a broken stream, not `own_key_rejected`
  (the error arrives after the 200 header). Non-streamed calls report it.
- A per-person rate limit for own-key calls (they cost the pool nothing, but they use Worker time).
- Paying with a flagship model through the meter (roadmap) is separate.

## Consequences

- People who bring a key use any model of that provider, including ones the owner never enabled in
  the pool, as long as an alias exists and the app lists it.
- A leaked database copy shows only ciphertext; a leaked `VAULT_KEY` plus a database copy shows the
  keys, as for API keys. Keep `VAULT_KEY` (wiki: Geheimnisse).
- Needs: migration `user_ai_keys`, proxy endpoints and resolution, account page, wiki.
