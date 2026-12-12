import { describe, expect, it } from 'vitest';
import { analyzeProgram, packMoves, unpackMoves } from '../js/gcode/analysis.js';
import { analyze } from '../js/gcode/analyze.js';
import { BUILTIN_MACHINES } from '../js/gcode/machines.js';

const lowrider = BUILTIN_MACHINES.find((m) => m.id === 'lowrider-v4-fluidnc');

describe('analyzeProgram', () => {
  it('lints and packs the moves of a program', () => {
    const r = analyzeProgram('G21 G90\nG0 Z5\nG1 X900 Y0 F500', lowrider);
    expect(r.diagnostics.map((d) => [d.line, d.code])).toEqual([[3, 'out_of_bounds']]);
    expect(r.diagnostics[0].params).toMatchObject({ axis: 'X', value: 900, min: 0, max: 800 });
    expect(r.packed.kind.length).toBe(2);
    expect(r.stats.pathMm).toBeCloseTo(905, 6);
    expect(r.truncated).toBe(false);
  });

  it('round-trips moves through the packed form', () => {
    const { moves } = analyze('G21 G90\nG0 Z5\nG1 X10 Y20 F500\nG2 X20 Y20 I5 J0', lowrider);
    expect(unpackMoves(packMoves(moves))).toEqual(
      moves.map((m) => ({ ...m, feed: Math.fround(m.feed) })),
    );
  });

  it('refuses a machine with an unknown dialect instead of guessing', () => {
    expect(() => analyzeProgram('G0 X1', { dialect: 'nope' })).toThrow('invalid_machine');
  });
});
