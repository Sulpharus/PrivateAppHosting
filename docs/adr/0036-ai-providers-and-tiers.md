# ADR 0036: AI providers: free first, flagship by the meter

- Status: accepted; items 1 to 5 built (2026-12-10), the paid-tier monthly cap and the cost view are not
- Date: 2026-12-10

## Context

`apps/ai-proxy` knows two providers (Anthropic, Google) and four fixed aliases. The owner wants
everything that is free, cheap models for volume, and flagship models on demand paid per use.
Subscriptions (Gemini, Claude) are consumer plans without an API for third-party apps, so they
cannot sit behind the proxy; Claude itself reaches MiniNode through the MCP server (ADR 0035)
using the owner's own subscription, which costs MiniNode nothing.

## Decision

1. **A third provider kind, `openai`** (OpenAI-compatible chat completions with streaming).
   One adapter covers OpenRouter (including its `:free` models), Groq, Cerebras, DeepSeek,
   Mistral, Together, Cloudflare Workers AI's compatible endpoint, and later OpenAI itself.
   Every call goes through AI Gateway like the others.
2. **Providers are data.** `platform.ai_providers` (id, kind, base URL, name of the Worker secret
   holding the key, enabled). Keys stay Worker secrets (`AI_KEY_<ID>`); the table holds only
   the secret's name. ADR 0014 stays: AI keys are platform-wide.
3. **Aliases are data.** `platform.ai_models` loses its fixed list: an alias is a row (alias,
   tier, provider, model id, prices, effort, fallback alias). The four existing aliases stay.
   New default aliases: `free` (best free model; fallback chain across providers), `cheap`
   (volume work), `smart` (best mid-price), `flagship` (top models, by the meter).
   Manifests keep naming aliases; the schema accepts any alias that matches a pattern (doctor cannot
   know the admin's aliases; an unknown one is refused by the proxy at run time).
4. **Tiers and money.** Each alias has a tier: `free`, `cheap`, `paid`. Free models are priced at
   a small notional amount (never 0, so the rate limits and budgets still hold, as in ADR 0031),
   and carry request limits per minute and day because free endpoints throttle. `paid` aliases
   are off for an app until the manifest lists them. A separate monthly cap per person for `paid`
   aliases is still open: `ai_reserve` has no per-model scope yet.
5. **Fallback.** A model row may name a fallback alias; on 429, 5xx or timeout the proxy tries
   the next in the chain, records which model answered, and never falls from a cheaper tier to a
   dearer one without the app's allow-list covering it.
6. **Visibility.** Verwaltung → KI-Proxy shows cost and calls per alias and per person; the
   portal shows people their own spend. Responses carry the model that answered.

## Addendum: finding models (2026-12-11)

The proxy pulls `GET <base_url>/models` of every enabled provider nightly (cron `17 3 * * *`) and on
demand (`POST /v1/sync`, admin only) into `platform.ai_model_catalog`. The catalog only suggests: a
model is usable once the admin makes an alias of it, so nothing new is switched on or charged by
itself. Prices are stored as listed (USD per million tokens, only OpenRouter gives them); adopting
a model prefills them as euros, which errs on the safe side, and free models get 0.01. A pull that
fails keeps the old catalog and records the reason on the provider. One pull per provider per minute.

## Consequences

- Cheap and free models are an admin setting, no deploy; adding a provider is a row and a secret.
- Free tiers change terms without notice; the fallback chain and the notional price protect the
  budgets, but quality varies: apps that need reliability ask for `cheap` or `smart`.
- Needs: migration (relax the alias check, add `ai_providers`, tier and fallback columns), proxy
  adapter and tests, Verwaltung page changes, manifest schema, wiki.
