// Linter: small rule functions over parsed lines, the analysis and the machine profile.
// Severity and params only, no text (the UI translates `lint.<code>`). Never throws on program
// text. Tested in test/gcode-lint.test.js.

import { analyze } from './analyze.js';
import { commandName, getDialect, isKnown, knownElsewhere } from './dialects.js';
import { parseProgram } from './parse.js';

/**
 * @typedef {import('./machines.js').Machine} Machine
 * @typedef {import('./analyze.js').Analysis} Analysis
 * @typedef {import('./analyze.js').Diagnostic} Diagnostic
 * @typedef {import('./parse.js').ParsedLine} ParsedLine
 */

/** Every code `lint` can emit, interpreter codes included. */
export const LINT_CODES = [
  'unknown_command',
  'unsupported_in_dialect',
  'out_of_bounds',
  'feed_too_high',
  'feed_missing',
  'spindle_range',
  'spindle_off_cut',
  'rapid_below_zero',
  'arc_radius_mismatch',
  'arc_no_center',
  'duplicate_word',
  'bad_number',
  'extrude_cold',
  'no_homing',
  'c_axis_limit',
  'too_large',
];

const INCH = 25.4;
const COLD_C = 170;
const EPS = 1e-6;
const AXIS_LETTERS = ['X', 'Y', 'Z'];
// G codes (times ten) whose axis words are parameters, not a motion target (as in analyze.js).
const NO_MOTION = new Set([40, 100, 280, 281, 300, 301, 431, 920, 921, 922, 923]);

/** @param {Machine} machine */
function dialectOf(machine) {
  try {
    return getDialect(machine.dialect);
  } catch {
    return getDialect(machine.kind === 'fdm' ? 'marlin' : 'grbl');
  }
}

/**
 * @param {string} text
 * @param {Machine} machine
 * @param {Analysis} [analysis] precomputed result of `analyze(text, machine)`
 * @returns {Diagnostic[]}
 */
export function lint(text, machine, analysis) {
  const dialect = dialectOf(machine);
  const fdm = (machine.kind ?? dialect.kind) === 'fdm';
  const a = analysis ?? analyze(text, machine);
  const parsed = parseProgram(text);
  /** @type {Diagnostic[]} */
  const out = [];
  const seen = new Set();

  /** @param {number} line @param {number} col @param {number} endCol @param {Diagnostic['severity']} severity @param {string} code @param {Record<string, string|number>} [params] */
  const add = (line, col, endCol, severity, code, params = {}) => {
    const key = `${line}:${col}:${code}:${params.axis ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ line, col, endCol, severity, code, params });
  };

  for (const d of a.diagnostics) add(d.line, d.col, d.endCol, d.severity, d.code, d.params);

  const maxFeedXY = Math.max(machine.maxFeed?.x ?? 0, machine.maxFeed?.y ?? 0);
  const spindle = machine.spindle;
  const cLimit = machine.heads?.includes('otk') ? machine.cAxisLimit : undefined;

  // State in program order.
  let scale = 1;
  let absolute = true;
  let motion = -1; // G code times ten
  let feedSet = false;
  let feedMissingDone = false;
  let spindleOn = false;
  let spindleOffReported = false;
  let hotend = 0;
  let coldReported = false;
  let homed = false;
  let noHomingDone = false;
  const firstMove = a.moves.length > 0 ? a.moves[0].line : Number.POSITIVE_INFINITY;
  /** Lines holding an extruding move. */
  const extrudeLines = new Set();
  for (const m of a.moves) if (m.kind === 'extrude') extrudeLines.add(m.line);

  /** Lines with G53 or a G38.x probe: moves below zero are intended. */
  const noRapidCheck = new Set();
  const seenLetter = new Uint8Array(26);
  /** @type {number[]} */
  const touched = [];

  for (const pl of parsed) {
    if (pl.percent || pl.words.length === 0) continue;
    const n = pl.n;
    /** @type {number[]} */
    const gs = [];
    /** @type {number[]} */
    const ms = [];
    /** @type {Record<string, import('./parse.js').Word>} */
    const first = {};

    for (const slot of touched) seenLetter[slot] = 0;
    touched.length = 0;

    // Free-text commands (M117, M1002) have no words to check; flag letters may be bare.
    let cmd0;
    let firstSeen = false;
    for (const w of pl.words) {
      if ((w.letter !== 'G' && w.letter !== 'M') || w.expr || !Number.isFinite(w.value)) continue;
      cmd0 = dialect.commands[commandName(w.letter, w.value)];
      firstSeen = true;
      break;
    }
    if (firstSeen && cmd0?.text) continue;
    const flags = cmd0?.flags;
    let unknownG = false;

    for (const w of pl.words) {
      if (flags && w.raw === '' && !w.expr && flags.includes(w.letter)) continue;
      const ok = !w.expr && Number.isFinite(w.value);
      const slot = w.letter.charCodeAt(0) - 65;
      if (slot >= 0 && slot < 26 && w.letter !== 'G' && w.letter !== 'M') {
        if (seenLetter[slot])
          add(n, w.start, w.end, 'error', 'duplicate_word', { letter: w.letter });
        else {
          seenLetter[slot] = 1;
          touched.push(slot);
        }
      }
      if (!ok) continue;
      if (!(w.letter in first)) first[w.letter] = w;
      if (w.letter === 'G' || w.letter === 'M') {
        const name = commandName(w.letter, w.value);
        if (w.letter === 'G') gs.push(Math.round(w.value * 10));
        else ms.push(Math.round(w.value));
        if (!isKnown(dialect, name)) {
          if (w.letter === 'G') unknownG = true;
          if (knownElsewhere(name)) {
            add(n, w.start, w.end, 'error', 'unsupported_in_dialect', {
              command: name,
              dialect: dialect.id,
            });
          } else add(n, w.start, w.end, 'warning', 'unknown_command', { command: name });
        }
      }
    }

    if (unknownG) {
      // Same as analyze: an unsupported canned cycle leaves modal motion.
      for (const g of gs)
        if ((g >= 730 && g <= 890 && g !== 800) || g === 740 || g === 760) motion = -1;
      continue;
    }

    // Modal state, in the order analyze applies it.
    let motionOnLine = false;
    let suppress = false;
    let homing = false;
    for (const g of gs) {
      if (g === 200) scale = INCH;
      else if (g === 210) scale = 1;
      else if (g === 900) absolute = true;
      else if (g === 910) absolute = false;
      else if (g === 800) motion = -1;
      else if (g === 0 || g === 10 || g === 20 || g === 30) {
        motion = g;
        motionOnLine = true;
      } else if (g >= 730 && g <= 890) {
        motion = g;
        motionOnLine = true;
      }
      if (NO_MOTION.has(g)) suppress = true;
      if (g === 280) homing = true;
      if (g === 530 || (g >= 382 && g <= 385)) noRapidCheck.add(n);
    }
    const hasAxis = 'X' in first || 'Y' in first || 'Z' in first;
    const moving = !suppress && hasAxis && !(fdm && ms.length > 0 && !motionOnLine);
    const fWord = first.F;
    const sWord = first.S;
    const dwell = gs.includes(40);

    // Feed
    if (fWord && fWord.value > 0) {
      if (maxFeedXY > 0 && fWord.value * scale > maxFeedXY) {
        add(n, fWord.start, fWord.end, 'warning', 'feed_too_high', {
          feed: Math.round(fWord.value * scale * 100) / 100,
          max: maxFeedXY,
        });
      }
    }
    const cutting = moving && (motion === 10 || motion === 20 || motion === 30);
    if (!fdm && cutting && !feedSet && !(fWord && fWord.value > 0) && !feedMissingDone) {
      feedMissingDone = true;
      const at = gs.length > 0 ? pl.words.find((w) => w.letter === 'G') : undefined;
      const w = at ?? first.X ?? first.Y ?? first.Z;
      add(n, w ? w.start : 0, w ? w.end : pl.text.length, 'error', 'feed_missing');
    }
    if (fWord && fWord.value > 0) feedSet = true;

    // Spindle (CNC)
    if (!fdm) {
      const on = ms.includes(3) || ms.includes(4);
      const checkS = sWord && !dwell && ms.every((m) => m === 3 || m === 4);
      if (spindle && checkS && (sWord.value < spindle.min || sWord.value > spindle.max)) {
        add(n, sWord.start, sWord.end, 'error', 'spindle_range', {
          value: sWord.value,
          min: spindle.min,
          max: spindle.max,
        });
      }
      if (on) {
        spindleOn = !(sWord && sWord.value === 0);
        spindleOffReported = false;
      } else if (ms.includes(5)) spindleOn = false;
      else if (sWord && sWord.value === 0 && checkS) spindleOn = false;
      if (machine.requiresSpindle && cutting && !spindleOn && !spindleOffReported) {
        spindleOffReported = true;
        const w = pl.words.find((x) => x.letter === 'G') ?? first.X ?? first.Y ?? first.Z;
        add(n, w ? w.start : 0, w ? w.end : pl.text.length, 'warning', 'spindle_off_cut');
      }
      // C axis
      const c = first.C;
      if (cLimit !== undefined && c && !suppress && absolute && Math.abs(c.value) > cLimit + EPS) {
        add(n, c.start, c.end, 'error', 'c_axis_limit', { value: c.value, limit: cLimit });
      }
    }

    // FDM
    if (fdm) {
      for (const m of ms) {
        if (m === 104 || m === 109) {
          const t = first.S ?? first.R;
          if (t) hotend = t.value;
        }
      }
      if (hotend >= COLD_C) coldReported = false;
      if (extrudeLines.has(n) && hotend < COLD_C && !coldReported) {
        coldReported = true;
        const w = first.E ?? pl.words[0];
        add(n, w.start, w.end, 'error', 'extrude_cold', { temp: hotend, min: COLD_C });
      }
      if (n >= firstMove && !homed && !homing && !noHomingDone) {
        noHomingDone = true;
        const w = first.X ?? first.Y ?? first.Z ?? pl.words[0];
        add(n, w.start, w.end, 'warning', 'no_homing');
      }
      if (homing) homed = true;
    }
  }

  // Rules over the interpreted moves: one diagnostic per line and axis.
  const flagged = new Set();
  const [minW, maxW] = [machine.work?.min, machine.work?.max];
  const wordAt = (line, letter) => parsed[line - 1]?.words.find((w) => w.letter === letter);
  for (const m of a.moves) {
    if (minW && maxW) {
      for (let k = 0; k < 3; k++) {
        const v = m.to[k];
        const lo = minW[k];
        const hi = maxW[k];
        if (!(v < lo - EPS || v > hi + EPS)) continue;
        const key = m.line * 3 + k;
        if (flagged.has(key)) continue;
        flagged.add(key);
        const w = wordAt(m.line, AXIS_LETTERS[k]);
        add(
          m.line,
          w ? w.start : 0,
          w ? w.end : (parsed[m.line - 1]?.text.length ?? 0),
          'error',
          'out_of_bounds',
          {
            axis: AXIS_LETTERS[k],
            value: Math.round(v * 1000) / 1000,
            min: lo,
            max: hi,
          },
        );
      }
    }
    if (!fdm && m.kind === 'rapid' && m.to[2] < -EPS && !noRapidCheck.has(m.line)) {
      const key = -m.line;
      if (!flagged.has(key)) {
        flagged.add(key);
        const w = wordAt(m.line, 'Z');
        add(
          m.line,
          w ? w.start : 0,
          w ? w.end : (parsed[m.line - 1]?.text.length ?? 0),
          'warning',
          'rapid_below_zero',
          {
            z: Math.round(m.to[2] * 1000) / 1000,
          },
        );
      }
    }
  }

  out.sort((p, q) => p.line - q.line || p.col - q.col);
  return out;
}
