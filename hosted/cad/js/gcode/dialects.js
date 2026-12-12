// Dialect data for the G-code workspace: which commands each firmware knows, their parameters
// and the docs article that explains them. Plain data; the linter reads it and never guesses.
// Facts for Bambu and FluidNC come from memory and the owner's plan (docs mark them unverified).

/**
 * @typedef {'motion'|'plane'|'units'|'distance'|'spindle'|'coolant'|null} Modal
 * @typedef {{ code: string, doc: string, params: string[], required?: string[], modal?: Modal, text?: boolean, flags?: string[] }} Command
 * @typedef {{ id: string, kind: 'fdm'|'cnc', extension: 'gcode'|'nc', dwellUnit: 'ms'|'s', cannedCycles: boolean, commands: Record<string, Command> }} Dialect
 */

export const DIALECT_IDS = ['bambu', 'marlin', 'klipper', 'fluidnc', 'grbl', 'linuxcnc', 'fanuc'];

export const DOC_IDS = [
  'gcode-basics',
  'g0-g1',
  'g2-g3',
  'units-distance',
  'feed',
  'spindle',
  'fdm-basics',
  'bambu-a2l',
  'fluidnc-lowrider',
  'heads',
];

/**
 * @param {string} code
 * @param {string} doc
 * @param {string} [params] allowed parameter letters, e.g. 'XYZF'
 * @param {{ required?: string, modal?: Modal, text?: boolean, flags?: string }} [extra] `text`: the rest of the line is free text; `flags`: letters allowed bare, without a value
 * @returns {[string, Command]}
 */
function cmd(code, doc, params = '', extra = {}) {
  /** @type {Command} */
  const c = { code, doc, params: params.split('').filter(Boolean) };
  if (extra.required) c.required = extra.required.split('');
  if (extra.modal !== undefined) c.modal = extra.modal;
  if (extra.text) c.text = true;
  if (extra.flags) c.flags = extra.flags.split('');
  return [code, c];
}

/** @param {Array<[string, Command]>[]} groups */
const table = (...groups) => Object.fromEntries(groups.flat());

// Shared by every dialect.
const common = [
  cmd('G0', 'g0-g1', 'XYZABCEF', { modal: 'motion' }),
  cmd('G1', 'g0-g1', 'XYZABCEF', { modal: 'motion' }),
  cmd('G2', 'g2-g3', 'XYZIJKRFP', { modal: 'motion' }),
  cmd('G3', 'g2-g3', 'XYZIJKRFP', { modal: 'motion' }),
  cmd('G4', 'gcode-basics', 'PS'),
  cmd('G17', 'units-distance', '', { modal: 'plane' }),
  cmd('G18', 'units-distance', '', { modal: 'plane' }),
  cmd('G19', 'units-distance', '', { modal: 'plane' }),
  cmd('G20', 'units-distance', '', { modal: 'units' }),
  cmd('G21', 'units-distance', '', { modal: 'units' }),
  cmd('G28', 'gcode-basics', 'XYZ'),
  cmd('G90', 'units-distance', '', { modal: 'distance' }),
  cmd('G91', 'units-distance', '', { modal: 'distance' }),
  cmd('G92', 'gcode-basics', 'XYZE'),
  cmd('M0', 'gcode-basics'),
  cmd('M1', 'gcode-basics'),
  cmd('M2', 'gcode-basics'),
  cmd('M30', 'gcode-basics'),
];

// Marlin-style 3D printer set (also the base for Bambu and Klipper).
const fdm = [
  cmd('G10', 'fdm-basics', 'PSR'),
  cmd('G11', 'fdm-basics'),
  cmd('G29', 'fdm-basics', 'ABCDEFHIJKLPQRSTUVWXYZ', { flags: 'AT' }),
  cmd('G60', 'gcode-basics', 'S'),
  cmd('G61', 'gcode-basics', 'SXYZ'),
  cmd('M17', 'fdm-basics', 'XYZE'),
  cmd('M18', 'fdm-basics', 'SXYZE'),
  cmd('M42', 'fdm-basics', 'PS'),
  cmd('M92', 'fdm-basics', 'XYZE'),
  cmd('M82', 'fdm-basics'),
  cmd('M83', 'fdm-basics'),
  cmd('M84', 'fdm-basics', 'SXYZE'),
  cmd('M104', 'fdm-basics', 'STI'),
  cmd('M105', 'fdm-basics'),
  cmd('M106', 'fdm-basics', 'SPI'),
  cmd('M107', 'fdm-basics', 'P'),
  cmd('M109', 'fdm-basics', 'STIR'),
  cmd('M112', 'gcode-basics'),
  cmd('M114', 'gcode-basics'),
  cmd('M115', 'gcode-basics'),
  cmd('M117', 'gcode-basics', '', { text: true }),
  cmd('M118', 'gcode-basics', '', { text: true }),
  cmd('M140', 'fdm-basics', 'SI'),
  cmd('M141', 'fdm-basics', 'ST'),
  cmd('M190', 'fdm-basics', 'SIR'),
  cmd('M191', 'fdm-basics', 'STR'),
  cmd('M201', 'fdm-basics', 'XYZETS'),
  cmd('M203', 'fdm-basics', 'XYZETS'),
  cmd('M204', 'fdm-basics', 'PRST'),
  cmd('M205', 'fdm-basics', 'XYZEBST'),
  cmd('M220', 'feed', 'SB'),
  cmd('M221', 'fdm-basics', 'ST'),
  cmd('M400', 'gcode-basics'),
  cmd('M500', 'gcode-basics'),
  cmd('M501', 'gcode-basics'),
  cmd('M503', 'gcode-basics'),
];
const fdmExtra = [
  cmd('G80', 'fdm-basics'),
  cmd('G30', 'fdm-basics', 'XYZ'),
  cmd('M600', 'fdm-basics', 'XYZEL'),
];

const bambuOnly = [
  cmd('M620', 'bambu-a2l', 'SA', { flags: 'A' }),
  cmd('M621', 'bambu-a2l', 'SA', { flags: 'A' }),
  cmd('M1002', 'bambu-a2l', '', { text: true }),
  cmd('G29.1', 'bambu-a2l', 'XYZ'),
  cmd('G39', 'bambu-a2l'),
  cmd('M211', 'bambu-a2l', 'SXYZ'),
  cmd('M412', 'bambu-a2l', 'S'),
  cmd('M622', 'bambu-a2l', 'J'),
  cmd('M623', 'bambu-a2l'),
  cmd('M960', 'bambu-a2l', 'SP'),
  cmd('M981', 'bambu-a2l', 'SP'),
  cmd('M1006', 'bambu-a2l', 'ABCDELMNPSTV'),
  cmd('M73', 'bambu-a2l', 'PR'),
  cmd('M900', 'bambu-a2l', 'KLMN'),
  cmd('M975', 'bambu-a2l', 'S'),
];

const klipperOnly = [
  cmd('G28', 'gcode-basics', 'XYZ'),
  cmd('M204', 'fdm-basics', 'PST'),
  cmd('M73', 'fdm-basics', 'PR'),
];

// GRBL 1.1 core.
const grblCore = [
  cmd('G38.2', 'gcode-basics', 'XYZF'),
  cmd('G38.3', 'gcode-basics', 'XYZF'),
  cmd('G38.4', 'gcode-basics', 'XYZF'),
  cmd('G38.5', 'gcode-basics', 'XYZF'),
  cmd('G10', 'gcode-basics', 'LPXYZ'),
  cmd('G28.1', 'gcode-basics'),
  cmd('G30', 'gcode-basics', 'XYZ'),
  cmd('G30.1', 'gcode-basics'),
  cmd('G40', 'gcode-basics'),
  cmd('G43.1', 'gcode-basics', 'XYZ'),
  cmd('G49', 'gcode-basics'),
  cmd('G53', 'units-distance'),
  cmd('G54', 'units-distance'),
  cmd('G55', 'units-distance'),
  cmd('G56', 'units-distance'),
  cmd('G57', 'units-distance'),
  cmd('G58', 'units-distance'),
  cmd('G59', 'units-distance'),
  cmd('G61', 'gcode-basics'),
  cmd('G92.1', 'gcode-basics'),
  cmd('G93', 'feed', 'F'),
  cmd('G94', 'feed', 'F'),
  cmd('M3', 'spindle', 'S', { modal: 'spindle' }),
  cmd('M4', 'spindle', 'S', { modal: 'spindle' }),
  cmd('M5', 'spindle', '', { modal: 'spindle' }),
  cmd('M7', 'gcode-basics', '', { modal: 'coolant' }),
  cmd('M8', 'gcode-basics', '', { modal: 'coolant' }),
  cmd('M9', 'gcode-basics', '', { modal: 'coolant' }),
  cmd('G91.1', 'units-distance'),
  cmd('G90.1', 'units-distance'),
  cmd('G80', 'gcode-basics', '', { modal: 'motion' }),
];

const fluidncExtra = [
  cmd('M6', 'gcode-basics', 'T'),
  cmd('T', 'gcode-basics'),
  cmd('M62', 'heads', 'PQ'),
  cmd('M63', 'heads', 'PQ'),
  cmd('M64', 'heads', 'P'),
  cmd('M65', 'heads', 'P'),
  cmd('M66', 'heads', 'PELQ'),
  cmd('M67', 'heads', 'EQ'),
  cmd('M68', 'heads', 'EQ'),
];

const linuxcncOnly = [
  cmd('G38.2', 'gcode-basics', 'XYZF'),
  cmd('G40', 'gcode-basics'),
  cmd('G41', 'gcode-basics', 'DXYZ'),
  cmd('G42', 'gcode-basics', 'DXYZ'),
  cmd('G43', 'gcode-basics', 'H'),
  cmd('G49', 'gcode-basics'),
  cmd('G53', 'units-distance'),
  cmd('G54', 'units-distance'),
  cmd('G55', 'units-distance'),
  cmd('G56', 'units-distance'),
  cmd('G57', 'units-distance'),
  cmd('G58', 'units-distance'),
  cmd('G59', 'units-distance'),
  cmd('G91.1', 'units-distance'),
  cmd('G94', 'feed', 'F'),
  cmd('G95', 'feed', 'F'),
  cmd('G90.1', 'units-distance'),
  cmd('G30', 'gcode-basics', 'XYZ'),
  cmd('G30.1', 'gcode-basics'),
  cmd('G38.3', 'gcode-basics', 'XYZF'),
  cmd('G38.4', 'gcode-basics', 'XYZF'),
  cmd('G38.5', 'gcode-basics', 'XYZF'),
  cmd('G61', 'gcode-basics'),
  cmd('G64', 'gcode-basics', 'PQ'),
  cmd('G92.1', 'gcode-basics'),
  cmd('G92.2', 'gcode-basics'),
  cmd('G10', 'gcode-basics', 'LPXYZ'),
  cmd('M3', 'spindle', 'S', { modal: 'spindle' }),
  cmd('M4', 'spindle', 'S', { modal: 'spindle' }),
  cmd('M5', 'spindle', '', { modal: 'spindle' }),
  cmd('M6', 'gcode-basics', 'T'),
  cmd('M7', 'gcode-basics', '', { modal: 'coolant' }),
  cmd('M8', 'gcode-basics', '', { modal: 'coolant' }),
  cmd('M9', 'gcode-basics', '', { modal: 'coolant' }),
  cmd('M62', 'heads', 'P'),
  cmd('M63', 'heads', 'P'),
  cmd('M64', 'heads', 'P'),
  cmd('M65', 'heads', 'P'),
  cmd('M66', 'heads', 'PELQ'),
  cmd('M67', 'heads', 'EQ'),
  cmd('M68', 'heads', 'EQ'),
];

const canned = [
  cmd('G80', 'gcode-basics', '', { modal: 'motion' }),
  ...['G81', 'G82', 'G83', 'G84', 'G85', 'G86', 'G87', 'G88', 'G89'].map((c) =>
    cmd(c, 'gcode-basics', 'XYZRLPQF', { modal: 'motion' }),
  ),
  cmd('G73', 'gcode-basics', 'XYZRLQF', { modal: 'motion' }),
  cmd('G76', 'gcode-basics', 'XYZRLPQIJKF', { modal: 'motion' }),
  cmd('G98', 'gcode-basics'),
  cmd('G99', 'gcode-basics'),
];

const fanucOnly = [
  // Fanuc dwell: X is seconds, P is milliseconds (integer); dwellUnit stays 's' for the X form.
  cmd('G4', 'gcode-basics', 'XP'),
  cmd('G10', 'gcode-basics', 'LPRXYZ'),
  cmd('G53', 'units-distance'),
  cmd('G74', 'gcode-basics', 'XYZRPQF', { modal: 'motion' }),
  cmd('M98', 'gcode-basics', 'PL'),
  cmd('M99', 'gcode-basics', 'P'),
  cmd('G40', 'gcode-basics'),
  cmd('G41', 'gcode-basics', 'DXYZ'),
  cmd('G42', 'gcode-basics', 'DXYZ'),
  cmd('G43', 'gcode-basics', 'H'),
  cmd('G49', 'gcode-basics'),
  cmd('G54', 'units-distance'),
  cmd('G55', 'units-distance'),
  cmd('G56', 'units-distance'),
  cmd('G57', 'units-distance'),
  cmd('G58', 'units-distance'),
  cmd('G59', 'units-distance'),
  cmd('G94', 'feed', 'F'),
  cmd('M3', 'spindle', 'S', { modal: 'spindle' }),
  cmd('M4', 'spindle', 'S', { modal: 'spindle' }),
  cmd('M5', 'spindle', '', { modal: 'spindle' }),
  cmd('M6', 'gcode-basics', 'T'),
  cmd('M8', 'gcode-basics', '', { modal: 'coolant' }),
  cmd('M9', 'gcode-basics', '', { modal: 'coolant' }),
];

/** @type {Record<string, Dialect>} */
const DIALECTS = {
  marlin: {
    id: 'marlin',
    kind: 'fdm',
    extension: 'gcode',
    dwellUnit: 'ms',
    cannedCycles: false,
    commands: table(common, fdm, fdmExtra),
  },
  bambu: {
    id: 'bambu',
    kind: 'fdm',
    extension: 'gcode',
    dwellUnit: 'ms',
    cannedCycles: false,
    commands: table(common, fdm, fdmExtra, bambuOnly),
  },
  klipper: {
    id: 'klipper',
    kind: 'fdm',
    extension: 'gcode',
    dwellUnit: 'ms',
    cannedCycles: false,
    commands: table(common, fdm, klipperOnly),
  },
  grbl: {
    id: 'grbl',
    kind: 'cnc',
    extension: 'nc',
    dwellUnit: 's',
    cannedCycles: false,
    commands: table(common, grblCore),
  },
  fluidnc: {
    id: 'fluidnc',
    kind: 'cnc',
    extension: 'nc',
    dwellUnit: 's',
    cannedCycles: false,
    commands: table(common, grblCore, fluidncExtra),
  },
  linuxcnc: {
    id: 'linuxcnc',
    kind: 'cnc',
    extension: 'nc',
    dwellUnit: 's',
    cannedCycles: true,
    commands: table(common, linuxcncOnly, canned),
  },
  fanuc: {
    id: 'fanuc',
    kind: 'cnc',
    extension: 'nc',
    dwellUnit: 's',
    cannedCycles: true,
    commands: table(common, fanucOnly, canned),
  },
};

/** @param {string} id @returns {Dialect} */
export function getDialect(id) {
  const d = DIALECTS[id];
  if (!d) throw new Error(`Unknown dialect: ${id}`);
  return d;
}

/** Canonical command name of a G or M word: letter plus number without padding ('G01' -> 'G1'). */
export const commandName = (letter, value) => `${letter}${Number(value.toFixed(3))}`;

/** @param {Dialect} dialect @param {string} code canonical, e.g. 'G1' or 'G91.1' */
export const isKnown = (dialect, code) => Object.hasOwn(dialect.commands, code);

/** True if any dialect has the code (lets the linter say "not in this dialect" vs "unknown"). */
export const knownElsewhere = (code) => DIALECT_IDS.some((id) => isKnown(DIALECTS[id], code));
