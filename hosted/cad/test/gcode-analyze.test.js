import { describe, expect, it } from 'vitest';
import { analyze } from '../js/gcode/analyze.js';
import { BUILTIN_MACHINES } from '../js/gcode/machines.js';

const byId = (id) => BUILTIN_MACHINES.find((m) => m.id === id);
const lowrider = byId('lowrider-v4-fluidnc');
const bambu = byId('bambu-a2l');
const fast = { x: 100000, y: 100000, z: 100000, rapid: 100000, e: 100000 };
const cnc = { ...lowrider, maxFeed: fast, accel: 1e9 };
const linuxcnc = { ...cnc, dialect: 'linuxcnc' };
const grbl = { ...cnc, dialect: 'grbl' };
const marlin = { ...bambu, dialect: 'marlin', maxFeed: fast, accel: 1e9 };

const near = (actual, expected, tol) =>
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol);
const rel = (actual, expected, frac) => near(actual, expected, Math.abs(expected) * frac);
const noNaN = (a) => {
  for (const m of a.moves) {
    for (const v of [...m.from, ...m.to]) expect(Number.isFinite(v)).toBe(true);
  }
};
/** The centre is equidistant from every arc point. */
const centredOn = (moves, c, r) => {
  for (const m of moves) near(Math.hypot(m.to[0] - c[0], m.to[1] - c[1]), r, 1e-6);
};

describe('analyze: basics', () => {
  it('rapid then cut with path and cut length', () => {
    const a = analyze('G21 G90\nG0 X10\nG1 X20 F600', cnc);
    expect(a.moves.map((m) => m.kind)).toEqual(['rapid', 'cut']);
    expect(a.stats.pathMm).toBe(20);
    expect(a.stats.cutMm).toBe(10);
    expect(a.moves[1].line).toBe(3);
    expect(a.moves[1].feed).toBe(600);
    expect(a.stats.lines).toBe(3);
    expect(a.stats.moveCount).toBe(2);
    expect(a.truncated).toBe(false);
    expect(a.diagnostics).toEqual([]);
    expect(a.bbox).toEqual({ min: [0, 0, 0], max: [20, 0, 0] });
  });
  it('G20 converts inches to mm', () => {
    const a = analyze('G20\nG1 X1 F10', cnc);
    expect(a.moves[0].to[0]).toBe(25.4);
    expect(a.moves[0].feed).toBeCloseTo(254, 9);
  });
  it('switches units mid-program', () => {
    const a = analyze('G20\nG1 X1 F10\nG21\nG1 X30', cnc);
    expect(a.moves[1].to[0]).toBe(30);
  });
  it('G91 relative moves accumulate', () => {
    const a = analyze('G91\nG1 X1 Y2 F100\nG1 X1 Y2\nG1 X1 Z-1', cnc);
    expect(a.moves.map((m) => m.to)).toEqual([
      [1, 2, 0],
      [2, 4, 0],
      [3, 4, -1],
    ]);
  });
  it('an empty program has no bbox', () => {
    const a = analyze('', cnc);
    expect(a.moves).toEqual([]);
    expect(a.bbox).toBeNull();
    expect(a.stats.lines).toBe(0);
  });
  it('G92 shifts the coordinate system', () => {
    const a = analyze('G0 X10\nG92 X0\nG0 X5', cnc);
    expect(a.moves[1].to[0]).toBe(15);
  });
});

describe('analyze: arcs', () => {
  it('full circle with end = start', () => {
    const a = analyze('G1 F100\nG2 X0 Y0 I5 J0', cnc);
    expect(a.diagnostics).toEqual([]);
    near(a.bbox.min[0], 0, 0.05);
    near(a.bbox.max[0], 10, 0.05);
    near(a.bbox.min[1], -5, 0.05);
    near(a.bbox.max[1], 5, 0.05);
    rel(a.stats.pathMm, 2 * Math.PI * 5, 0.005);
    centredOn(a.moves, [5, 0], 5);
    // clockwise from (0,0) around (5,0) goes up first
    expect(a.moves[0].to[1]).toBeGreaterThan(0);
    expect(a.moves.every((m) => m.kind === 'cut' && m.line === 2)).toBe(true);
  });
  it('G3 with R at exactly half a circle goes counter-clockwise through (5,-5)', () => {
    for (const r of ['R5', 'R-5']) {
      const a = analyze(`G1 F100\nG3 X10 Y0 ${r}`, cnc);
      expect(a.diagnostics).toEqual([]);
      centredOn(a.moves, [5, 0], 5);
      near(a.bbox.min[1], -5, 0.05);
      near(a.bbox.max[1], 0, 1e-9);
      rel(a.stats.pathMm, 5 * Math.PI, 0.01);
      const last = a.moves[a.moves.length - 1].to;
      near(last[0], 10, 1e-9);
      near(last[1], 0, 1e-9);
    }
  });
  it('G2 with positive R is the short arc', () => {
    const a = analyze('G1 F100\nG2 X5 Y5 R5', cnc);
    centredOn(a.moves, [5, 0], 5);
    rel(a.stats.pathMm, (5 * Math.PI) / 2, 0.01);
  });
  it('G2 with negative R is the long arc', () => {
    const a = analyze('G1 F100\nG2 X5 Y5 R-5', cnc);
    centredOn(a.moves, [0, 5], 5);
    rel(a.stats.pathMm, (15 * Math.PI) / 2, 0.01);
  });
  it('segments are at most 5 degrees and within 0.01 mm chord error', () => {
    const big = analyze('G1 F100\nG2 X0 Y0 I1000 J0', cnc);
    for (const m of big.moves) {
      const len = Math.hypot(m.to[0] - m.from[0], m.to[1] - m.from[1]);
      const angle = 2 * Math.asin(len / 2000);
      expect(1000 * (1 - Math.cos(angle / 2))).toBeLessThanOrEqual(0.01 + 1e-9);
    }
    const small = analyze('G1 F100\nG2 X0 Y0 I5 J0', cnc);
    expect(small.moves.length).toBeGreaterThanOrEqual(72);
  });
  it('G90.1 makes IJ absolute and G91.1 restores incremental', () => {
    const abs = analyze('G0 X10 Y0\nG90.1\nG3 X0 Y0 I5 J0 F100', cnc);
    expect(abs.diagnostics).toEqual([]);
    centredOn(abs.moves.slice(1), [5, 0], 5);
    near(abs.bbox.max[1], 5, 0.05);
    const inc = analyze('G90.1\nG91.1\nG3 X10 Y0 I5 J0 F100', cnc);
    expect(inc.diagnostics).toEqual([]);
    centredOn(inc.moves, [5, 0], 5);
    near(inc.bbox.min[1], -5, 0.05);
  });
  it('G18 arcs move in XZ', () => {
    const a = analyze('G18\nG2 X10 Z0 I5 K0 F100', cnc);
    expect(a.diagnostics).toEqual([]);
    for (const m of a.moves) {
      expect(m.to[1]).toBe(0);
      near(Math.hypot(m.to[0] - 5, m.to[2]), 5, 1e-6);
    }
    near(Math.max(Math.abs(a.bbox.min[2]), Math.abs(a.bbox.max[2])), 5, 0.05);
    rel(a.stats.pathMm, 5 * Math.PI, 0.01);
  });
  it('G19 arcs move in YZ', () => {
    const a = analyze('G19\nG3 Y10 Z0 J5 K0 F100', cnc);
    for (const m of a.moves) expect(m.to[0]).toBe(0);
    rel(a.stats.pathMm, 5 * Math.PI, 0.01);
  });
  it('an arc without centre is a line with arc_no_center', () => {
    const a = analyze('G1 F100\nG2 X10 Y0', cnc);
    expect(a.moves).toHaveLength(1);
    expect(a.moves[0].to).toEqual([10, 0, 0]);
    expect(a.diagnostics).toEqual([
      expect.objectContaining({ line: 2, code: 'arc_no_center', severity: 'error' }),
    ]);
  });
  it('an R arc back to its start has no centre', () => {
    const a = analyze('G1 F100\nG2 X0 Y0 R5', cnc);
    expect(a.diagnostics[0].code).toBe('arc_no_center');
    noNaN(a);
  });
  it('mismatched radii give arc_radius_mismatch and a line', () => {
    const a = analyze('G1 F100\nG2 X20 Y0 I5 J0', cnc);
    expect(a.diagnostics).toEqual([
      expect.objectContaining({ line: 2, code: 'arc_radius_mismatch', severity: 'error' }),
    ]);
    expect(a.moves).toHaveLength(1);
    const short = analyze('G1 F100\nG2 X20 Y0 R2', cnc);
    expect(short.diagnostics[0].code).toBe('arc_radius_mismatch');
    noNaN(short);
  });
});

describe('analyze: broken numbers', () => {
  it('never lets an expression or NaN reach geometry', () => {
    const a = analyze('G1 F100\nG1 X[#1+2] Y5\nG1 X1.2.3\nG1 X\nG1 F-100 X3', cnc);
    noNaN(a);
    expect(a.moves.map((m) => m.to)).toEqual([
      [0, 5, 0],
      [3, 5, 0],
    ]);
    const bad = a.diagnostics.filter((d) => d.code === 'bad_number');
    expect(bad.map((d) => d.line)).toEqual([2, 3, 4, 5]);
    expect(bad[0]).toEqual({
      line: 2,
      col: 3,
      endCol: 10,
      severity: 'error',
      code: 'bad_number',
      params: {},
    });
    expect(a.moves[1].feed).toBe(100);
  });
});

describe('analyze: fdm', () => {
  it('extrude and travel kinds', () => {
    const a = analyze('G1 X10 E1 F1800\nG1 E-2\nG0 X20', marlin);
    expect(a.moves.map((m) => m.kind)).toEqual(['extrude', 'travel', 'travel']);
  });
  it('M83 relative E counts extrudedMm', () => {
    const a = analyze('M83\nG1 X10 E1 F1800\nG1 X20 E1.5', marlin);
    rel(a.stats.extrudedMm, 2.5, 1e-9);
  });
  it('absolute E with G92 E0 reset', () => {
    const a = analyze('M82\nG1 X10 E5 F1800\nG92 E0\nG1 X20 E3', marlin);
    rel(a.stats.extrudedMm, 8, 1e-9);
    expect(a.moves.map((m) => m.kind)).toEqual(['extrude', 'extrude']);
  });
  it('counts layers when extrusion Z rises', () => {
    const a = analyze(
      'M83\nG0 Z0.2\nG1 X10 E1 F1800\nG1 X20 E1\nG0 Z0.4\nG1 X10 E1\nG0 Z1',
      marlin,
    );
    expect(a.stats.layers).toBe(2);
    expect(a.moves.filter((m) => m.kind === 'extrude').map((m) => m.layer)).toEqual([1, 1, 2]);
  });
  it('M-code parameter words are never motion targets', () => {
    const start = [
      'M201 X20000 Y20000 Z500 E5000',
      'M203 X500 Y500 Z20 E30',
      'M205 X10 Y10',
      'M17 X1.2 Y1.2 Z0.75',
      'M104 S250 T0',
      'G1 X10 E1 F1800',
    ].join('\n');
    const a = analyze(start, bambu);
    expect(a.moves).toHaveLength(1);
    expect(a.moves[0].kind).toBe('extrude');
    expect(a.moves[0].line).toBe(6);
    expect(a.bbox).toEqual({ min: [0, 0, 0], max: [10, 0, 0] });
    expect(a.stats.extrudedMm).toBe(1);
    expect(a.stats.layers).toBe(1);
    expect(a.stats.maxHotend).toBe(250);
  });
  it('an explicit motion G word with an M word on the line still moves', () => {
    const a = analyze('G1 F100\nG1 X5 M7', cnc);
    expect(a.moves.map((m) => m.to[0])).toEqual([5]);
  });
  it('on cnc an axis-only block with an M word moves in the modal mode', () => {
    const a = analyze('G1 F100\nG1 X5 M7\nX6 M8\nM3 S12000\nM62 P0', lowrider);
    expect(a.moves.map((m) => m.to[0])).toEqual([5, 6]);
  });
  it('on fdm an M line after a G1 does not move', () => {
    const a = analyze('G1 X5 F1800\nX6 M8', bambu);
    expect(a.moves.map((m) => m.to[0])).toEqual([5]);
  });
  it('temperatures', () => {
    const a = analyze('M104 S200\nM109 S215\nM140 S60\nM190 S65\nM104 S0', marlin);
    expect(a.stats.maxHotend).toBe(215);
    expect(a.stats.maxBed).toBe(65);
  });
});

describe('analyze: time', () => {
  const m = { ...cnc, accel: 1000 };
  it('trapezoid for a long move', () => {
    rel(analyze('G1 X100 F6000', m).stats.timeSec, 100 / 100 + 100 / 1000, 0.01);
  });
  it('triangle when shorter than v²/a', () => {
    rel(analyze('G1 X5 F6000', m).stats.timeSec, 2 * Math.sqrt(5 / 1000), 0.01);
  });
  it('capped by maxFeed per axis', () => {
    const slow = { ...m, maxFeed: { ...fast, x: 3000 } };
    rel(analyze('G1 X100 F6000', slow).stats.timeSec, 100 / 50 + 50 / 1000, 0.01);
  });
  it('G4 dwell follows the dialect unit', () => {
    rel(analyze('G4 P500', marlin).stats.timeSec, 0.5, 1e-9);
    rel(analyze('G4 P500', grbl).stats.timeSec, 500, 1e-9);
    rel(analyze('G4 S2', marlin).stats.timeSec, 2, 1e-9);
  });
});

describe('analyze: canned cycles and tools', () => {
  it('G81 on linuxcnc expands to rapid, rapid, feed, rapid', () => {
    const a = analyze('G81 X10 Y10 Z-5 R2 F100', linuxcnc);
    expect(a.moves.map((x) => x.kind)).toEqual(['rapid', 'rapid', 'cut', 'rapid']);
    expect(a.moves[2].to).toEqual([10, 10, -5]);
    expect(a.moves[3].to).toEqual([10, 10, 2]);
  });
  it('G81 repeats for following XY lines and stops at G80', () => {
    const a = analyze('G0 Z10\nG81 X10 Y10 Z-5 R2 F100\nX20\nG80\nX30', linuxcnc);
    const drills = a.moves.filter((x) => x.kind === 'cut');
    expect(drills.map((x) => x.to)).toEqual([
      [10, 10, -5],
      [20, 10, -5],
    ]);
    // G98: retract to the initial level 10
    expect(a.moves.find((x) => x.line === 2 && x.kind === 'rapid' && x.to[2] === 10)).toBeTruthy();
  });
  it('G81 on fluidnc expands to nothing', () => {
    const a = analyze('G81 X10 Y10 Z-5 R2 F100', { ...cnc, dialect: 'fluidnc' });
    expect(a.moves).toEqual([]);
  });
  it('counts tool changes only with M6', () => {
    expect(analyze('T3 M6\nT4\nT5 M6', cnc).stats.toolChanges).toBe(2);
    expect(analyze('T3', cnc).stats.toolChanges).toBe(0);
  });
});

describe('analyze: limits', () => {
  it('truncates at maxMoves without throwing', () => {
    const text = Array.from({ length: 100 }, (_, i) => `G1 X${i + 1} F100`).join('\n');
    const a = analyze(text, cnc, { maxMoves: 10 });
    expect(a.truncated).toBe(true);
    expect(a.moves).toHaveLength(10);
    expect(a.diagnostics).toEqual([
      expect.objectContaining({ line: 11, code: 'too_large', severity: 'info' }),
    ]);
  });
  it('analyzes 300,000 lines', () => {
    const lines = new Array(300000);
    for (let i = 0; i < lines.length; i++) {
      lines[i] = `G1 X${(i % 400) / 2} Y${(i * 7) % 300} Z-${i % 3} F1500 ; move ${i}`;
    }
    const text = lines.join('\n');
    // CPU time of this process, not wall time: `pnpm check` runs every package's tests at once
    // on a few cores, and the budget is about the interpreter, not about the machine's load.
    const cpu0 = process.cpuUsage();
    const a = analyze(text, lowrider);
    const cpu = process.cpuUsage(cpu0);
    const ms = (cpu.user + cpu.system) / 1000;
    expect(a.moves).toHaveLength(300000);
    expect(a.truncated).toBe(false);
    expect(ms).toBeLessThan(8000);
  }, 30_000);
  it('an unsupported canned cycle makes no moves and ends modal motion', () => {
    const p1 =
      'G21 G90\nM3 S12000\nG0 Z5\nG1 X5 F300\nG81 X10 Y10 Z-2 R1 F100\nX20 Y20\nX30 Y30\nG80';
    expect(analyze(p1, lowrider).moves.filter((m) => m.line >= 5)).toEqual([]);
    const p2 = 'G21 G90\nG0 Z5\nG81 X10 Y10 Z-2 R1 F100\nX20 Y20 Z-3\nG80';
    expect(analyze(p2, lowrider).moves.filter((m) => m.line >= 3)).toEqual([]);
  });
  it('never throws on an unknown dialect or garbage', () => {
    expect(() => analyze('G2 R\nG3 I J K\n%\n(x', { ...cnc, dialect: 'nope' })).not.toThrow();
  });
});
