import { describe, expect, it } from 'vitest';
import { analyze } from '../js/gcode/analyze.js';
import { LINT_CODES, lint } from '../js/gcode/lint.js';
import { BUILTIN_MACHINES } from '../js/gcode/machines.js';

const byId = (id) => BUILTIN_MACHINES.find((m) => m.id === id);
const lowrider = byId('lowrider-v4-fluidnc');
const bambu = byId('bambu-a2l');
const brief = (ds) => ds.map((d) => ({ line: d.line, code: d.code, severity: d.severity }));
const only = (ds, code) => brief(ds.filter((d) => d.code === code));

describe('lint: one test per code', () => {
  it('unknown_command', () => {
    expect(brief(lint('G21 G90\nG999\nM5', lowrider))).toEqual([
      { line: 2, code: 'unknown_command', severity: 'warning' },
    ]);
  });

  it('unsupported_in_dialect', () => {
    expect(
      only(lint('G21 G90\nG81 X1 Y1 Z-1 R2 F100\nM5', lowrider), 'unsupported_in_dialect'),
    ).toEqual([{ line: 2, code: 'unsupported_in_dialect', severity: 'error' }]);
  });

  it('out_of_bounds, also after G20', () => {
    expect(brief(lint('G21 G90\nG1 X900 F100\nM5', lowrider))).toEqual([
      { line: 2, code: 'out_of_bounds', severity: 'error' },
    ]);
    // 40 in = 1016 mm; 20 in = 508 mm is inside
    expect(only(lint('G20 G90\nG1 X40 F100\nM5', lowrider), 'out_of_bounds')).toEqual([
      { line: 2, code: 'out_of_bounds', severity: 'error' },
    ]);
    expect(lint('G20 G90\nG1 X20 F10\nM5', lowrider)).toEqual([]);
  });

  it('out_of_bounds: at most one per line and axis, with the word column', () => {
    const ds = lint('G21 G90\nG2 X900 Y0 I-450 J0 F100\nM5', lowrider).filter(
      (d) => d.code === 'out_of_bounds',
    );
    expect(ds.length).toBeLessThanOrEqual(1);
    const one = lint('G21 G90\nG1 X900 F100\nM5', lowrider)[0];
    expect([one.col, one.endCol]).toEqual([3, 7]);
  });

  it('feed_too_high', () => {
    expect(brief(lint('G21 G90\nG1 X10 F99999\nM5', lowrider))).toEqual([
      { line: 2, code: 'feed_too_high', severity: 'warning' },
    ]);
  });

  it('feed_missing', () => {
    expect(brief(lint('G21 G90\nG0 X0 Y0\nG1 X10', lowrider))).toEqual([
      { line: 3, code: 'feed_missing', severity: 'error' },
    ]);
    // only the first one
    expect(only(lint('G21 G90\nG1 X10\nG1 X20', lowrider), 'feed_missing')).toHaveLength(1);
  });

  it('spindle_range', () => {
    expect(brief(lint('G21 G90\nM3 S30000\nM5', lowrider))).toEqual([
      { line: 2, code: 'spindle_range', severity: 'error' },
    ]);
  });

  it('spindle_off_cut', () => {
    const m = { ...lowrider, requiresSpindle: true };
    expect(brief(lint('G21 G90\nG1 X10 F100\nM5', m))).toEqual([
      { line: 2, code: 'spindle_off_cut', severity: 'warning' },
    ]);
    expect(lint('G21 G90\nG1 X10 F100\nM5', lowrider)).toEqual([]);
    expect(lint('G21 G90\nM3 S1000\nG1 X10 F100', m)).toEqual([]);
  });

  it('rapid_below_zero', () => {
    expect(brief(lint('G21 G90\nG0 Z-2\nM5', lowrider))).toEqual([
      { line: 2, code: 'rapid_below_zero', severity: 'warning' },
    ]);
  });

  it('arc_radius_mismatch and arc_no_center come from the analysis once', () => {
    expect(
      only(lint('G21 G90\nG2 X10 Y0 I1 J0 F100\nM5', lowrider), 'arc_radius_mismatch'),
    ).toEqual([{ line: 2, code: 'arc_radius_mismatch', severity: 'error' }]);
    const a = analyze('G21 G90\nG2 X10 Y0 F100\nM5', lowrider);
    expect(brief(lint('G21 G90\nG2 X10 Y0 F100\nM5', lowrider, a))).toEqual([
      { line: 2, code: 'arc_no_center', severity: 'error' },
    ]);
  });

  it('duplicate_word', () => {
    expect(brief(lint('G21 G90\nG1 X1 X2 F100\nM5', lowrider))).toEqual([
      { line: 2, code: 'duplicate_word', severity: 'error' },
    ]);
  });

  it('bad_number', () => {
    expect(brief(lint('G21 G90\nG1 X F100\nM5', lowrider))).toEqual([
      { line: 2, code: 'bad_number', severity: 'error' },
    ]);
  });

  it('extrude_cold', () => {
    expect(brief(lint('G28\nM104 S150\nG1 X10 E1 F1000', bambu))).toEqual([
      { line: 3, code: 'extrude_cold', severity: 'error' },
    ]);
    expect(lint('G28\nM109 S200\nG1 X10 E1 F1000', bambu)).toEqual([]);
  });

  it('no_homing', () => {
    expect(brief(lint('G90\nG1 X10 F1000\nG28', bambu))).toEqual([
      { line: 2, code: 'no_homing', severity: 'warning' },
    ]);
  });

  it('c_axis_limit', () => {
    expect(brief(lint('G21 G90\nG1 C400 F100\nM5', lowrider))).toEqual([
      { line: 2, code: 'c_axis_limit', severity: 'error' },
    ]);
    expect(lint('G21 G90\nG1 C300 F100\nM5', lowrider)).toEqual([]);
  });

  it('too_large', () => {
    const text = Array.from({ length: 50 }, (_, i) => `G1 X${i} F100`).join('\n');
    const a = analyze(text, lowrider, { maxMoves: 10 });
    expect(only(lint(text, lowrider, a), 'too_large')).toEqual([
      { line: 11, code: 'too_large', severity: 'info' },
    ]);
  });
});

describe('lint: clean and misc', () => {
  it('clean program', () => {
    expect(lint('G21 G90\nG0 Z5\nG0 X0 Y0\nM3 S10000\nG1 Z-1 F100\nM5', lowrider)).toEqual([]);
  });

  it('comment-only program', () => {
    expect(lint('; nothing\n(also nothing)\n%\n', lowrider)).toEqual([]);
  });

  it('is sorted and deduped, and lists every code', () => {
    const ds = lint('G1 X900 X1 F99999\nG999', lowrider);
    for (let i = 1; i < ds.length; i++) expect(ds[i - 1].line).toBeLessThanOrEqual(ds[i].line);
    const keys = ds.map((d) => `${d.line}:${d.col}:${d.code}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const d of ds) expect(LINT_CODES).toContain(d.code);
  });

  it('fast on 300,000 lines', () => {
    const lines = ['G21 G90', 'M3 S10000'];
    for (let i = 0; i < 300000; i++) lines.push(`G1 X${(i % 700) + 1} Y${i % 1000} F1000`);
    const text = lines.join('\n');
    const analysis = analyze(text, lowrider, { maxMoves: 50000 });
    const t0 = process.cpuUsage();
    lint(text, lowrider, analysis);
    const t = process.cpuUsage(t0);
    expect((t.user + t.system) / 1e6).toBeLessThan(8);
  }, 30_000);

  it('G91: relative moves accumulate against the work area', () => {
    expect(brief(lint('G21 G91\nG1 X500 F100\nG1 X500', lowrider))).toEqual([
      { line: 3, code: 'out_of_bounds', severity: 'error' },
    ]);
  });

  it('G53 and probe lines do not warn about rapids below zero', () => {
    expect(lint('G21 G90\nG53 G0 Z-5\nM5', lowrider)).toEqual([]);
  });

  it('a realistic Bambu start block has no errors', () => {
    const program = [
      'G28',
      'M140 S60',
      'M104 S140',
      'M190 S60',
      'M109 S220',
      'M83',
      'G92 E0',
      'M201 X20000 Y20000 Z500 E5000',
      'M203 X500 Y500 Z30 E30',
      'M205 X9 Y9 Z3 E2.5',
      'M17 X0.8 Y0.8 Z0.5',
      'M220 S100',
      'M221 S100',
      'M106 P1 S0',
      'M107',
      'G29 A',
      'G29.1 Z-0.04',
      'M400',
      'M73 P0 R10',
      'M620 S0A',
      'M621 S0A',
      'M1002 gcode_claim_action : 2',
      'M117 Hello World',
      'G380 S2 Z-0.6 F300',
      'G1 X50 Y50 Z0.2 F3000',
      'G1 X100 Y50 E5 F1500',
      'G1 X100 Y100 E10',
    ].join('\n');
    const ds = lint(program, bambu);
    expect(ds.filter((d) => d.severity === 'error')).toEqual([]);
    // G380 is deliberately not in the dialect: a warning, and it does not move.
    expect(brief(ds)).toEqual([{ line: 24, code: 'unknown_command', severity: 'warning' }]);
  });

  it('a realistic FluidNC job is clean', () => {
    const program = [
      '%',
      '(Pocket, 6 mm end mill)',
      'G21 G90 G17 G94',
      'G0 Z5',
      'G0 X10 Y10',
      'M3 S12000',
      'G1 Z-1 F300',
      'G1 X100 F1000',
      'G2 X120 Y30 I0 J20 F800',
      'G1 X10 Y30',
      'G0 Z5',
      'M5',
      'G0 X0 Y0',
      'M2',
      '%',
    ].join('\n');
    expect(lint(program, lowrider)).toEqual([]);
  });

  it('an unsupported canned cycle leaves modal motion: no phantom moves', () => {
    const p1 =
      'G21 G90\nM3 S12000\nG0 Z5\nG1 X5 F300\nG81 X10 Y10 Z-2 R1 F100\nX20 Y20\nX30 Y30\nG80';
    const a1 = analyze(p1, lowrider);
    expect(a1.moves.filter((m) => m.line > 5)).toEqual([]);
    expect(brief(lint(p1, lowrider, a1))).toEqual([
      { line: 5, code: 'unsupported_in_dialect', severity: 'error' },
    ]);
    const p2 = 'G21 G90\nG0 Z5\nG81 X10 Y10 Z-2 R1 F100\nX20 Y20 Z-3\nG80';
    const a2 = analyze(p2, lowrider);
    expect(a2.moves.filter((m) => m.line > 3)).toEqual([]);
    expect(brief(lint(p2, lowrider, a2))).toEqual([
      { line: 3, code: 'unsupported_in_dialect', severity: 'error' },
    ]);
  });
});
