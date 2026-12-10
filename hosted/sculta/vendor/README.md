# Vendored Sculta engine

Unmodified copies from https://github.com/wrong-nebula/sculta at release 0.4.6 (GPL-3.0-or-later,
see `LICENSE`):

| File here | Upstream file |
| --- | --- |
| `sculta.wasm` | `wasm/sculta.wasm` (SHA-256 `5bee5822d1e507b95d1368243610967bebc292fee1ae03df6aaa93902630aebb`) |
| `sculta-engine.mjs` | `lib/edge.mjs` |

Corresponding source: the upstream repository at that release (`crates/sculta-wasm` builds the
module, `npm run build:wasm`). The app around it (`../js`, `../index.html`) is separate MiniNode code;
whether the combination is one work for GPL purposes is the owner's call (see `../README.md`).
