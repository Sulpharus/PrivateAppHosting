// The Sculta engine (pure-Rust, compiled to WebAssembly, vendored in vendor/). It runs in the
// browser: no server, no account data leaves the device when a script is evaluated.

import { loadSculta } from '../vendor/sculta-engine.mjs';

export const UNITS = ['mm', 'cm', 'm', 'in'];
export const VIEWS = ['iso', 'front', 'right', 'top', 'quad'];
export const FORMATS = ['glb', 'stl', 'step', '3mf', 'obj', 'svg', 'png'];

let engine;

/** Loads the engine once. `source` (bytes) is for tests; the app fetches the vendored file. */
export function getEngine(source) {
  engine ??= (async () => {
    const bytes =
      source ??
      (await (await fetch(new URL('../vendor/sculta.wasm', import.meta.url))).arrayBuffer());
    return loadSculta(bytes);
  })();
  return engine;
}

/** A readable one-line reason out of whatever the engine threw. */
export function errorText(err) {
  const text = String(err?.message ?? err ?? '').trim();
  return text.replace(/^Error:\s*/, '').slice(0, 1500) || 'unknown error';
}

/**
 * Evaluates a whole script in a fresh strict session (a script is always the full truth, so the
 * result never depends on what ran before). `{ ok: true, session, obs, lint }`: the caller owns the
 * session and frees it; `{ ok: false, error }` otherwise.
 */
export async function runScript(script, { unit = 'mm' } = {}) {
  const eng = await getEngine();
  const session = eng.createSession();
  try {
    const obs = session.eval(script, { unit, strict: true });
    if (obs.ok === false) {
      session.free();
      return { ok: false, error: obs.text || 'the engine rejected the script' };
    }
    const lint = session.lint();
    return { ok: true, session, obs, lint };
  } catch (err) {
    session.free();
    return { ok: false, error: errorText(err) };
  }
}

/** The text the model gets back about a successful run. */
export function describeRun(result) {
  const lines = [result.obs.text];
  if (result.obs.warnings?.length) lines.push(`warnings: ${result.obs.warnings.join('; ')}`);
  lines.push(result.lint.clean ? 'lint: clean' : result.lint.text);
  return lines.join('\n');
}

export function partNames(result) {
  return Object.keys(result.obs.parts ?? {});
}

/** PNG bytes of a studio view of all parts, or null for an empty scene. */
export function renderView(result, { view = 'iso', size = 720 } = {}) {
  if (!partNames(result).length) return null;
  return result.session.exportViewPngBytes({ scene: true, size, view });
}

/** Bytes for an export format (all parts). */
export function exportAll(result, format) {
  if (!partNames(result).length) throw new Error('the scene is empty');
  if (format === 'png') return result.session.exportScenePngBytes(1024, 'quad');
  if (format === 'svg') return new TextEncoder().encode(result.session.exportSceneSvg());
  return result.session.exportSceneBytes(format);
}
