// G-code interpreter: modal state, moves in millimetres, bounding box, statistics and a time
// estimate (per-command trapezoid, every command starts and ends at rest, so it errs long).
// Pure and DOM-free so it runs in a Web Worker. Never throws on program text, never emits NaN.
// Tested in test/gcode-analyze.test.js.

import { commandName, getDialect, isKnown } from './dialects.js';
import { parseLine } from './parse.js';

/**
 * @typedef {import('./machines.js').Machine} Machine
 * @typedef {import('./dialects.js').Dialect} Dialect
 * @typedef {'rapid'|'cut'|'extrude'|'travel'} MoveKind
 * @typedef {{ kind: MoveKind, from: number[], to: number[], line: number, feed: number, layer: number }} Move
 * @typedef {{ line: number, col: number, endCol: number, severity: 'error'|'warning'|'info', code: string, params: Record<string, string|number> }} Diagnostic
 * @typedef {{ lines: number, moveCount: number, pathMm: number, cutMm: number, extrudedMm: number, timeSec: number, layers: number, toolChanges: number, maxHotend: number, maxBed: number }} Stats
 * @typedef {{ moves: Move[], bbox: { min: number[], max: number[] } | null, stats: Stats, truncated: boolean, diagnostics: Diagnostic[] }} Analysis
 */

export const DEFAULT_MAX_MOVES = 1_000_000;
const MAX_SEGMENT_ANGLE = Math.PI / 36; // 5 degrees
const CHORD_ERROR = 0.01; // mm
const MAX_ARC_SEGMENTS = 20000;
const INCH = 25.4;
const TAU = 2 * Math.PI;

// Letter slots: A=0 ... Z=25.
const L = (c) => c.charCodeAt(0) - 65;
const X = L('X');
const E = L('E');
const F = L('F');
const P = L('P');
const Q = L('Q');
const R = L('R');
const S = L('S');
const T = L('T');
const AXES = [X, L('Y'), L('Z')];
const OFFSETS = [L('I'), L('J'), L('K')];
// Plane: [first axis, second axis, normal axis]
const PLANES = { 17: [0, 1, 2], 18: [2, 0, 1], 19: [1, 2, 0] };
// G codes (times ten) whose axis words are parameters, not a motion target.
const NO_MOTION = new Set([40, 100, 280, 281, 300, 301, 431, 920, 921, 922, 923]);
const CANNED = new Set([730, 810, 820, 830, 840, 850, 860, 870, 880, 890]);

/** Radii differ by more than 0.5 mm, or by more than 0.5 % (ignoring sub-2-micron rounding). */
const radiusMismatch = (diff, r) => diff > 0.5 || (diff > 0.005 * r && diff > 0.002);

/** Euclidean length; Math.hypot is several times slower in V8 and this is the hot path. */
const dist3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);

/** Seconds for a move of `len` mm at `v` mm/s, from rest to rest with acceleration `a`. */
function trapezoid(len, v, a) {
  if (!(len > 0) || !(v > 0)) return 0;
  if (!(a > 0)) return len / v;
  if (len >= (v * v) / a) return len / v + v / a;
  return 2 * Math.sqrt(len / a);
}

/** @param {Machine} machine @returns {Dialect} */
function dialectOf(machine) {
  try {
    return getDialect(machine.dialect);
  } catch {
    return getDialect(machine.kind === 'fdm' ? 'marlin' : 'grbl');
  }
}

/** @param {unknown} v @param {number} fallback */
const positive = (v, fallback) => (typeof v === 'number' && v > 0 ? v : fallback);

/**
 * @param {string} text
 * @param {Machine} machine
 * @param {{ maxMoves?: number }} [o]
 * @returns {Analysis}
 */
export function analyze(text, machine, o = {}) {
  const dialect = dialectOf(machine);
  const fdm = (machine.kind ?? dialect.kind) === 'fdm';
  const maxMoves =
    typeof o.maxMoves === 'number' && o.maxMoves >= 0 ? Math.floor(o.maxMoves) : DEFAULT_MAX_MOVES;
  const mf = machine.maxFeed ?? { x: 0, y: 0, z: 0, rapid: 0 };
  // Axis caps in mm/s; Infinity when the profile has none.
  const cap = [positive(mf.x, 0), positive(mf.y, 0), positive(mf.z, 0)].map((v) =>
    v > 0 ? v / 60 : Number.POSITIVE_INFINITY,
  );
  const capE = positive(mf.e, 0) > 0 ? /** @type {number} */ (mf.e) / 60 : Number.POSITIVE_INFINITY;
  const rapidFeed = positive(mf.rapid, 0);
  const accel = positive(machine.accel, 0);

  /** @type {Move[]} */
  const moves = [];
  /** @type {Diagnostic[]} */
  const diagnostics = [];
  const min = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const max = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  const stats = {
    lines: 0,
    moveCount: 0,
    pathMm: 0,
    cutMm: 0,
    extrudedMm: 0,
    timeSec: 0,
    layers: 0,
    toolChanges: 0,
    maxHotend: 0,
    maxBed: 0,
  };

  // Modal state. Positions are in mm, machine space (program value + G92 offset).
  let pos = [0, 0, 0];
  const offset = [0, 0, 0];
  let scale = 1;
  let absolute = true;
  let arcAbsolute = false;
  let plane = PLANES[17];
  let motion = 0; // G code times ten; -1 = none (after G80, or a canned cycle this dialect lacks)
  let feed = 0; // mm/min
  let eRelative = false;
  let ePos = 0;
  let extruded = 0;
  let layerZ = Number.NEGATIVE_INFINITY;
  let toolPending = false;
  let retractHigh = true; // G98
  /** @type {{ r: number, z: number, q: number, p: number }} */
  const cycle = { r: 0, z: 0, q: 0, p: 0 };
  let truncated = false;

  // Per-line word table, reset by clearing only the slots that were set.
  const has = new Uint8Array(26);
  const val = new Float64Array(26);
  /** @type {number[]} */
  const setSlots = [];
  /** @type {number[]} */
  const gs = [];
  /** @type {number[]} */
  const ms = [];

  /** @type {import('./parse.js').ParsedLine} */
  let pl;

  /** @param {string} code @param {'error'|'warning'|'info'} severity @param {Record<string, string|number>} [params] @param {number} [col] @param {number} [endCol] */
  const diag = (code, severity, params = {}, col = 0, endCol = pl.text.length) => {
    diagnostics.push({ line: pl.n, col, endCol, severity, code, params });
  };

  /**
   * Appends one segment; false (and `truncated`) when the cap is reached.
   * @param {MoveKind} kind @param {number[]} to @param {number} moveFeed
   */
  const push = (kind, to, moveFeed) => {
    if (moves.length >= maxMoves) {
      truncated = true;
      return false;
    }
    const from = pos;
    if (moves.length === 0) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], from[k]);
        max[k] = Math.max(max[k], from[k]);
      }
    }
    for (let k = 0; k < 3; k++) {
      if (to[k] < min[k]) min[k] = to[k];
      if (to[k] > max[k]) max[k] = to[k];
    }
    const len = dist3(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    stats.pathMm += len;
    if (kind === 'cut' || kind === 'extrude') stats.cutMm += len;
    moves.push({ kind, from, to, line: pl.n, feed: moveFeed, layer: stats.layers });
    pos = to;
    return true;
  };

  /** Speed in mm/s for a commanded feed, capped per axis along (dx, dy, dz) of length `len`. */
  const speed = (commanded, dx, dy, dz, len, de) => {
    let v = commanded > 0 ? commanded / 60 : Number.POSITIVE_INFINITY;
    if (len > 0) {
      if (dx !== 0) v = Math.min(v, (cap[0] * len) / Math.abs(dx));
      if (dy !== 0) v = Math.min(v, (cap[1] * len) / Math.abs(dy));
      if (dz !== 0) v = Math.min(v, (cap[2] * len) / Math.abs(dz));
      if (de !== 0 && Number.isFinite(capE)) v = Math.min(v, (capE * len) / Math.abs(de));
    } else if (de !== 0) {
      v = Math.min(v, capE);
    }
    return Number.isFinite(v) ? v : 0;
  };

  /** Straight move; returns false when truncated. */
  const line = (kind, to, moveFeed, de) => {
    const dx = to[0] - pos[0];
    const dy = to[1] - pos[1];
    const dz = to[2] - pos[2];
    const len = dist3(dx, dy, dz);
    const v = speed(moveFeed, dx, dy, dz, len, de);
    stats.timeSec += len > 0 ? trapezoid(len, v, accel) : trapezoid(Math.abs(de), v, accel);
    return push(kind, to, moveFeed);
  };

  /**
   * Arc in the current plane (helical along the normal). Falls back to a line with a
   * diagnostic when the centre is missing or the radii disagree.
   */
  const arc = (kind, target, cw, moveFeed, de) => {
    const [a, b, n] = plane;
    const sa = pos[a];
    const sb = pos[b];
    const ea = target[a];
    const eb = target[b];
    let ca = 0;
    let cb = 0;
    if (has[R]) {
      const r = val[R] * scale;
      const dA = ea - sa;
      const dB = eb - sb;
      const d = Math.hypot(dA, dB);
      if (d < 1e-9 || Math.abs(r) < 1e-9) {
        diag('arc_no_center', 'error');
        return line(kind, target, moveFeed, de);
      }
      const half = d / 2;
      let h2 = r * r - half * half;
      if (h2 < 0) {
        const diff = half - Math.abs(r);
        if (radiusMismatch(diff, half)) {
          diag('arc_radius_mismatch', 'error', { diff: Math.round(diff * 1000) / 1000 });
          return line(kind, target, moveFeed, de);
        }
        h2 = 0;
      }
      const h = Math.sqrt(h2);
      const side = cw === r > 0 ? -1 : 1;
      ca = sa + dA / 2 + (side * h * -dB) / d;
      cb = sb + dB / 2 + (side * h * dA) / d;
    } else if (has[OFFSETS[a]] || has[OFFSETS[b]]) {
      const oa = has[OFFSETS[a]] ? val[OFFSETS[a]] * scale : 0;
      const ob = has[OFFSETS[b]] ? val[OFFSETS[b]] * scale : 0;
      ca = arcAbsolute ? oa + offset[a] : sa + oa;
      cb = arcAbsolute ? ob + offset[b] : sb + ob;
    } else {
      diag('arc_no_center', 'error');
      return line(kind, target, moveFeed, de);
    }
    const r0 = Math.hypot(sa - ca, sb - cb);
    const r1 = Math.hypot(ea - ca, eb - cb);
    if (r0 < 1e-9) {
      diag('arc_no_center', 'error');
      return line(kind, target, moveFeed, de);
    }
    const diff = Math.abs(r0 - r1);
    if (radiusMismatch(diff, Math.max(r0, r1))) {
      diag('arc_radius_mismatch', 'error', { diff: Math.round(diff * 1000) / 1000 });
      return line(kind, target, moveFeed, de);
    }
    const a0 = Math.atan2(sb - cb, sa - ca);
    let sweep = Math.atan2(eb - cb, ea - ca) - a0;
    if (cw) {
      if (sweep > -1e-9) sweep -= TAU;
    } else if (sweep < 1e-9) sweep += TAU;
    const rMax = Math.max(r0, r1);
    let segs = Math.ceil(Math.abs(sweep) / MAX_SEGMENT_ANGLE);
    if (rMax > CHORD_ERROR) {
      segs = Math.max(segs, Math.ceil(Math.abs(sweep) / (2 * Math.acos(1 - CHORD_ERROR / rMax))));
    }
    segs = Math.min(Math.max(segs, 1), MAX_ARC_SEGMENTS);
    // Time over the whole arc: one acceleration and one deceleration.
    const sn = pos[n];
    const dn = target[n] - sn;
    const planar = Math.abs(sweep) * ((r0 + r1) / 2);
    const len = Math.hypot(planar, dn);
    // Direction for the axis caps: the planar part shared equally by both plane axes.
    const dir = [0, 0, 0];
    dir[a] = planar / Math.SQRT2;
    dir[b] = planar / Math.SQRT2;
    dir[n] = dn;
    stats.timeSec += trapezoid(len, speed(moveFeed, dir[0], dir[1], dir[2], len, de), accel);
    for (let i = 1; i <= segs; i++) {
      let p;
      if (i === segs) p = [target[0], target[1], target[2]];
      else {
        const t = i / segs;
        const ang = a0 + sweep * t;
        const rr = r0 + (r1 - r0) * t;
        p = [0, 0, 0];
        p[a] = ca + rr * Math.cos(ang);
        p[b] = cb + rr * Math.sin(ang);
        p[n] = sn + dn * t;
      }
      if (!push(kind, p, moveFeed)) return false;
    }
    return true;
  };

  /** One canned drilling cycle at the target XY (G73, G81-G89); false when truncated. */
  const drill = (target, code) => {
    const z0 = pos[2];
    const rLevel = absolute ? cycle.r * scale + offset[2] : z0 + cycle.r * scale;
    const bottom = absolute ? cycle.z * scale + offset[2] : rLevel + cycle.z * scale;
    const clear = retractHigh ? Math.max(z0, rLevel) : rLevel;
    const rapid = (x, y, z) => {
      if (x === pos[0] && y === pos[1] && z === pos[2]) return true;
      return line('rapid', [x, y, z], rapidFeed, 0);
    };
    if (pos[2] < rLevel && !rapid(pos[0], pos[1], rLevel)) return false;
    if (!rapid(target[0], target[1], pos[2])) return false;
    if (!rapid(target[0], target[1], rLevel)) return false;
    const peck = code === 830 || code === 730 ? Math.abs(cycle.q * scale) : 0;
    if (peck > 0) {
      let depth = rLevel;
      while (depth > bottom + 1e-9) {
        const next = Math.max(depth - peck, bottom);
        if (depth !== rLevel && !rapid(target[0], target[1], depth)) return false;
        if (!line('cut', [target[0], target[1], next], feed, 0)) return false;
        depth = next;
        if (depth > bottom + 1e-9 && !rapid(target[0], target[1], code === 830 ? rLevel : depth))
          return false;
      }
    } else if (!line('cut', [target[0], target[1], bottom], feed, 0)) return false;
    if (code === 820 && cycle.p > 0) stats.timeSec += cycle.p;
    return rapid(target[0], target[1], clear);
  };

  let src = String(text);
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  const lines = src.split(/\r\n|\n|\r/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  stats.lines = lines.length;

  for (let li = 0; li < lines.length && !truncated; li++) {
    pl = parseLine(lines[li], li + 1);
    if (pl.percent || pl.words.length === 0) continue;

    for (const slot of setSlots) has[slot] = 0;
    setSlots.length = 0;
    gs.length = 0;
    ms.length = 0;
    // Dialect data decides: free-text commands (M117, M1002) have no words to interpret, flag
    // letters (M620 ... A) may be bare, and an unknown G code neither moves nor changes state.
    /** @type {import('./dialects.js').Command | undefined} */
    let cmd0;
    let unknownG = false;
    let firstSeen = false;
    for (const w of pl.words) {
      if ((w.letter !== 'G' && w.letter !== 'M') || w.expr || !Number.isFinite(w.value)) continue;
      const name = commandName(w.letter, w.value);
      if (!firstSeen) {
        firstSeen = true;
        cmd0 = dialect.commands[name];
      }
      if (w.letter === 'G' && !isKnown(dialect, name)) unknownG = true;
    }
    if (cmd0?.text) continue;
    const flags = cmd0?.flags;
    for (const w of pl.words) {
      if (flags && w.raw === '' && !w.expr && flags.includes(w.letter)) continue;
      const bad = w.expr || !Number.isFinite(w.value) || (w.letter === 'F' && w.value <= 0);
      if (bad) {
        diag('bad_number', 'error', {}, w.start, w.end);
        continue;
      }
      if (w.letter === 'G') gs.push(Math.round(w.value * 10));
      else if (w.letter === 'M') ms.push(Math.round(w.value));
      else {
        const slot = w.letter.charCodeAt(0) - 65;
        if (slot < 0 || slot > 25 || has[slot]) continue; // duplicate words: the linter reports them
        has[slot] = 1;
        val[slot] = w.value;
        setSlots.push(slot);
      }
    }

    if (unknownG) {
      // An unsupported canned cycle still leaves the motion group: the bare lines after it
      // (X20 Y20) are cycle repeats, not moves in the previous mode.
      for (const g of gs) if (CANNED.has(g) || g === 740 || g === 760) motion = -1;
      continue;
    }

    // Modal settings first, so F, axes and offsets on the same line use them.
    let suppress = false;
    let dwell = false;
    let g92 = false;
    let g28 = false;
    let motionOnLine = false;
    for (const g of gs) {
      if (g === 200) scale = INCH;
      else if (g === 210) scale = 1;
      else if (g === 900) absolute = true;
      else if (g === 910) absolute = false;
      else if (g === 901) arcAbsolute = true;
      else if (g === 911) arcAbsolute = false;
      else if (g === 170 || g === 180 || g === 190) plane = PLANES[g / 10];
      else if (g === 980) retractHigh = true;
      else if (g === 990) retractHigh = false;
      else if (g === 800) motion = -1;
      else if (g === 0 || g === 10 || g === 20 || g === 30) {
        motion = g;
        motionOnLine = true;
      } else if (CANNED.has(g)) {
        motion = dialect.cannedCycles ? g : -1;
        motionOnLine = true;
      }
      if (NO_MOTION.has(g)) suppress = true;
      // FDM commands that take axis words as parameters (G29.1 Z-0.04, G30) are not moves.
      if (fdm && !motionOnLine) {
        const c = dialect.commands[commandName('G', g / 10)];
        if (c && c.modal !== 'motion' && c.params.some((p) => 'XYZ'.includes(p))) suppress = true;
      }
      if (g === 40) dwell = true;
      if (g === 920) g92 = true;
      if (g === 921) offset.fill(0);
      if (g === 280) g28 = true;
    }
    // Marlin: G90/G91 also switch E; M82/M83 on the same line win (applied below).
    for (const g of gs) {
      if (g === 900) eRelative = false;
      else if (g === 910) eRelative = true;
    }
    if (has[F]) feed = val[F] * scale;

    for (const m of ms) {
      if (m === 82) eRelative = false;
      else if (m === 83) eRelative = true;
      else if (m === 104 || m === 109) {
        const t = has[S] ? val[S] : has[R] ? val[R] : 0;
        if (t > stats.maxHotend) stats.maxHotend = t;
      } else if (m === 140 || m === 190) {
        const t = has[S] ? val[S] : has[R] ? val[R] : 0;
        if (t > stats.maxBed) stats.maxBed = t;
      }
    }
    if (has[T]) toolPending = true;
    if (ms.includes(6) && toolPending) {
      stats.toolChanges++;
      toolPending = false;
    }

    if (dwell) {
      if (has[S]) stats.timeSec += Math.max(0, val[S]);
      else if (dialect.id === 'fanuc' && has[X]) stats.timeSec += Math.max(0, val[X]);
      else if (has[P]) {
        const inMs = dialect.id === 'fanuc' || dialect.dwellUnit === 'ms';
        stats.timeSec += Math.max(0, inMs ? val[P] / 1000 : val[P]);
      }
    }
    if (g92) {
      for (let k = 0; k < 3; k++) {
        if (has[AXES[k]]) offset[k] = pos[k] - val[AXES[k]] * scale;
      }
      if (has[E]) ePos = val[E] * scale;
    }
    if (g28) {
      const any = has[AXES[0]] || has[AXES[1]] || has[AXES[2]];
      const next = [pos[0], pos[1], pos[2]];
      for (let k = 0; k < 3; k++) {
        if (!any || has[AXES[k]]) {
          next[k] = 0;
          offset[k] = 0;
        }
      }
      pos = next;
    }
    if (suppress) continue;
    // FDM: M-code parameters (M201 X.. E.., M17 X..) are not targets; only an explicit motion G
    // word on the same line moves. CNC blocks like `X50 Y20 M8` do move in the modal mode.
    if (fdm && ms.length > 0 && !motionOnLine) continue;

    const hasAxis = has[AXES[0]] || has[AXES[1]] || has[AXES[2]];
    const hasE = fdm && has[E] === 1;
    if (!hasAxis && !hasE) continue;
    if (motion < 0) continue;

    const target = [pos[0], pos[1], pos[2]];
    for (let k = 0; k < 3; k++) {
      if (!has[AXES[k]]) continue;
      const v = val[AXES[k]] * scale;
      target[k] = absolute ? v + offset[k] : pos[k] + v;
    }

    if (CANNED.has(motion)) {
      if (has[R]) cycle.r = val[R];
      if (has[AXES[2]]) cycle.z = val[AXES[2]];
      if (has[Q]) cycle.q = val[Q];
      if (has[P]) cycle.p = val[P];
      if (!has[AXES[0]] && !has[AXES[1]] && !motionOnLine) continue;
      target[2] = pos[2];
      if (!drill(target, motion)) break;
      continue;
    }

    let de = 0;
    if (hasE) {
      const v = val[E] * scale;
      if (eRelative) de = v;
      else {
        de = v - ePos;
        ePos = v;
      }
      extruded += de;
    }
    const moved = target[0] !== pos[0] || target[1] !== pos[1] || target[2] !== pos[2];
    /** @type {MoveKind} */
    let kind;
    if (fdm) {
      kind = motion !== 0 && de > 0 && moved ? 'extrude' : 'travel';
      if (kind === 'extrude' && target[2] > layerZ + 1e-6) {
        stats.layers++;
        layerZ = target[2];
      }
    } else kind = motion === 0 ? 'rapid' : 'cut';
    const moveFeed = motion === 0 && !fdm ? rapidFeed : feed;

    const ok =
      motion === 20 || motion === 30
        ? arc(kind, target, motion === 20, moveFeed, de)
        : line(kind, target, moveFeed, de);
    if (!ok) break;
  }

  if (truncated) diag('too_large', 'info', { max: maxMoves });
  stats.extrudedMm = Math.max(0, extruded);
  stats.moveCount = moves.length;
  return {
    moves,
    bbox: moves.length ? { min, max } : null,
    stats,
    truncated,
    diagnostics,
  };
}
