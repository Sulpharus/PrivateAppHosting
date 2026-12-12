// One analysis pass for the workspace: interpreter plus linter, with the moves packed into typed
// arrays so a worker can transfer them. Pure; runs in the worker and, without workers, on the page.

import { analyze } from './analyze.js';
import { lint } from './lint.js';
import { normaliseMachine } from './machines.js';

/**
 * @typedef {import('./analyze.js').Move} Move
 * @typedef {import('./analyze.js').MoveKind} MoveKind
 * @typedef {import('./analyze.js').Diagnostic} Diagnostic
 * @typedef {import('./analyze.js').Stats} Stats
 * @typedef {{ pos: Float64Array, feed: Float32Array, line: Int32Array, layer: Int32Array, kind: Uint8Array }} PackedMoves
 * @typedef {{ stats: Stats, bbox: { min: number[], max: number[] } | null, truncated: boolean, diagnostics: Diagnostic[], packed: PackedMoves }} ProgramAnalysis
 */

/** @type {MoveKind[]} */
const KINDS = ['rapid', 'cut', 'extrude', 'travel'];

/**
 * @param {string} text
 * @param {unknown} machine a machine profile (normalised here, so a stored one cannot break it)
 * @returns {ProgramAnalysis}
 */
export function analyzeProgram(text, machine) {
  const m = normaliseMachine(machine);
  const a = analyze(text, m);
  const diagnostics = lint(text, m, a);
  return {
    stats: a.stats,
    bbox: a.bbox,
    truncated: a.truncated,
    diagnostics,
    packed: packMoves(a.moves),
  };
}

/** @param {Move[]} moves @returns {PackedMoves} */
export function packMoves(moves) {
  const n = moves.length;
  const pos = new Float64Array(n * 6);
  const feed = new Float32Array(n);
  const line = new Int32Array(n);
  const layer = new Int32Array(n);
  const kind = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const mv = moves[i];
    const k = i * 6;
    pos[k] = mv.from[0];
    pos[k + 1] = mv.from[1];
    pos[k + 2] = mv.from[2];
    pos[k + 3] = mv.to[0];
    pos[k + 4] = mv.to[1];
    pos[k + 5] = mv.to[2];
    feed[i] = mv.feed;
    line[i] = mv.line;
    layer[i] = mv.layer;
    kind[i] = Math.max(0, KINDS.indexOf(mv.kind));
  }
  return { pos, feed, line, layer, kind };
}

/** @param {PackedMoves} p @returns {Move[]} */
export function unpackMoves(p) {
  const n = p.kind.length;
  /** @type {Move[]} */
  const out = new Array(n);
  const pos = p.pos;
  for (let i = 0; i < n; i++) {
    const k = i * 6;
    out[i] = {
      kind: KINDS[p.kind[i]] ?? 'rapid',
      from: [pos[k], pos[k + 1], pos[k + 2]],
      to: [pos[k + 3], pos[k + 4], pos[k + 5]],
      line: p.line[i],
      feed: p.feed[i],
      layer: p.layer[i],
    };
  }
  return out;
}
