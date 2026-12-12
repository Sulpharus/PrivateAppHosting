// Machine profiles for the G-code workspace: limits the linter and simulator check against.
// The built-in numbers are editable defaults from the owner's plan, not measured values.

import { DIALECT_IDS, getDialect } from './dialects.js';

/**
 * @typedef {import('./dialects.js').Dialect['id']} DialectId
 * @typedef {{
 *   id: string, name: string, dialect: string, kind: 'fdm'|'cnc',
 *   work: { min: number[], max: number[] },
 *   maxFeed: { x: number, y: number, z: number, rapid: number, e?: number },
 *   accel: number, spindle: { min: number, max: number }|null, requiresSpindle: boolean,
 *   heads: string[], cAxisLimit?: number, startBlock: string, endBlock: string,
 *   lineEnding: 'lf'|'crlf'
 * }} Machine
 */

export const HEAD_IDS = ['router', 'laser', 'otk', 'tuft', 'pnp', 'rotary', 'pyro'];

/** @type {Machine[]} */
export const BUILTIN_MACHINES = [
  {
    id: 'bambu-a2l',
    name: 'Bambu Lab A2L',
    dialect: 'bambu',
    kind: 'fdm',
    work: { min: [0, 0, 0], max: [330, 320, 325] },
    maxFeed: { x: 30000, y: 30000, z: 1200, e: 3000, rapid: 30000 },
    accel: 5000,
    spindle: null,
    requiresSpindle: false,
    heads: [],
    startBlock: '',
    endBlock: '',
    lineEnding: 'lf',
  },
  {
    id: 'lowrider-v4-fluidnc',
    name: 'Lowrider V4 (FluidNC)',
    dialect: 'fluidnc',
    kind: 'cnc',
    work: { min: [0, 0, -100], max: [800, 1250, 100] },
    maxFeed: { x: 5000, y: 5000, z: 1200, rapid: 5000 },
    accel: 100,
    spindle: { min: 0, max: 24000 },
    requiresSpindle: false, // the router is switched by hand
    heads: [...HEAD_IDS],
    cAxisLimit: 360,
    startBlock: 'G21 G90 G17 G94',
    endBlock: 'M5\nG0 Z5\nM2',
    lineEnding: 'lf',
  },
];

/** @param {unknown} v @param {number} fallback */
const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
/** @param {unknown} v @param {number} fallback */
const pos = (v, fallback) => Math.max(0, num(v, fallback));
/** @param {unknown} v @param {number[]} fallback */
const vec3 = (v, fallback) =>
  Array.isArray(v) ? fallback.map((d, i) => num(v[i], d)) : [...fallback];

/**
 * Reads the few limits we use from a FluidNC config.yaml (nested `key: value` by indentation).
 * Never throws; text it cannot read gives `{}`.
 * @param {string} text
 * @returns {Partial<Machine>}
 */
export function parseFluidNcYaml(text) {
  if (typeof text !== 'string') return {};
  /** @type {Partial<Machine>} */
  const out = {};
  /** @type {{ indent: number, key: string }[]} */
  const stack = [];
  /** @type {number[]} */
  const accels = [];
  const axisIndex = { x: 0, y: 1, z: 2 };
  try {
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/\s+#.*$/, '').replace(/^\s*#.*$/, '');
      const m = /^( *)([A-Za-z_][\w]*)\s*:\s*(.*?)\s*$/.exec(line);
      if (!m) continue;
      const indent = m[1].length;
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      const key = m[2].toLowerCase();
      if (m[3] === '') {
        stack.push({ indent, key });
        continue;
      }
      if (stack.length !== 2 || stack[0].key !== 'axes') continue;
      const axis = stack[1].key;
      if (!(axis in axisIndex)) continue;
      const i = axisIndex[/** @type {'x'|'y'|'z'} */ (axis)];
      const value = Number(m[3]);
      if (!Number.isFinite(value) || value < 0) continue;
      if (key === 'max_travel_mm') {
        out.work ??= { min: [0, 0, 0], max: [0, 0, 0] };
        out.work.max[i] = value;
      } else if (key === 'max_rate_mm_per_min') {
        out.maxFeed ??= /** @type {Machine['maxFeed']} */ ({});
        out.maxFeed[/** @type {'x'|'y'|'z'} */ (axis)] = value;
      } else if (key === 'acceleration_mm_per_sec2') {
        accels.push(value);
      }
    }
  } catch {
    return {};
  }
  if (accels.length) out.accel = Math.min(...accels);
  return out;
}

let counter = 0;

/**
 * Fills defaults and clamps a stored or imported machine.
 * @param {unknown} input
 * @returns {Machine}
 */
export function normaliseMachine(input) {
  const o = input && typeof input === 'object' ? /** @type {Record<string, any>} */ (input) : {};
  if (typeof o.dialect !== 'string' || !DIALECT_IDS.includes(o.dialect)) {
    throw new Error('invalid_machine');
  }
  const kind = getDialect(o.dialect).kind;
  const base = BUILTIN_MACHINES.find((b) => b.kind === kind) ?? BUILTIN_MACHINES[0];
  const work = o.work && typeof o.work === 'object' ? o.work : {};
  const feed = o.maxFeed && typeof o.maxFeed === 'object' ? o.maxFeed : {};
  const sp = o.spindle && typeof o.spindle === 'object' ? o.spindle : null;
  /** @type {Machine} */
  const m = {
    id: typeof o.id === 'string' && o.id ? o.id : `machine-${Date.now().toString(36)}-${++counter}`,
    name: typeof o.name === 'string' && o.name ? o.name : base.name,
    dialect: o.dialect,
    kind,
    work: { min: vec3(work.min, base.work.min), max: vec3(work.max, base.work.max) },
    maxFeed: {
      x: pos(feed.x, base.maxFeed.x),
      y: pos(feed.y, base.maxFeed.y),
      z: pos(feed.z, base.maxFeed.z),
      rapid: pos(feed.rapid, base.maxFeed.rapid),
    },
    accel: pos(o.accel, base.accel),
    spindle:
      kind === 'cnc'
        ? sp
          ? { min: pos(sp.min, 0), max: pos(sp.max, 24000) }
          : base.spindle
        : null,
    requiresSpindle: typeof o.requiresSpindle === 'boolean' ? o.requiresSpindle : false,
    heads: Array.isArray(o.heads)
      ? o.heads.filter((h) => typeof h === 'string' && HEAD_IDS.includes(h))
      : [...base.heads],
    startBlock: typeof o.startBlock === 'string' ? o.startBlock : base.startBlock,
    endBlock: typeof o.endBlock === 'string' ? o.endBlock : base.endBlock,
    lineEnding: o.lineEnding === 'crlf' ? 'crlf' : 'lf',
  };
  if (feed.e !== undefined || kind === 'fdm') m.maxFeed.e = pos(feed.e, base.maxFeed.e ?? 3000);
  if (o.cAxisLimit !== undefined || base.cAxisLimit !== undefined) {
    m.cAxisLimit = pos(o.cAxisLimit, base.cAxisLimit ?? 360);
  }
  return m;
}
