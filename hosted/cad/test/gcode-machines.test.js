import { describe, expect, it } from 'vitest';
import { BUILTIN_MACHINES, normaliseMachine, parseFluidNcYaml } from '../js/gcode/machines.js';

const byId = (id) => BUILTIN_MACHINES.find((m) => m.id === id);

describe('built-in machines', () => {
  it('has the Bambu A2L', () => {
    const m = byId('bambu-a2l');
    expect(m.dialect).toBe('bambu');
    expect(m.kind).toBe('fdm');
    expect(m.work.max).toEqual([330, 320, 325]);
    expect(m.spindle).toBeNull();
  });
  it('has the Lowrider', () => {
    const m = byId('lowrider-v4-fluidnc');
    expect(m.dialect).toBe('fluidnc');
    expect(m.kind).toBe('cnc');
    expect(m.work.max[0]).toBe(800);
    expect(m.work.max[1]).toBe(1250);
    expect(m.heads).toEqual(expect.arrayContaining(['router', 'laser', 'otk']));
    expect(m.requiresSpindle).toBe(false);
  });
});

describe('parseFluidNcYaml', () => {
  const yaml = `axes:
  x:
    max_rate_mm_per_min: 5000
    acceleration_mm_per_sec2: 100
    max_travel_mm: 800
  y:
    max_rate_mm_per_min: 5000
    max_travel_mm: 1250
`;
  it('reads limits', () => {
    const p = parseFluidNcYaml(yaml);
    expect(p.work.max[0]).toBe(800);
    expect(p.work.max[1]).toBe(1250);
    expect(p.maxFeed.x).toBe(5000);
    expect(p.accel).toBe(100);
  });
  it('uses the smallest acceleration', () => {
    const p = parseFluidNcYaml(
      'axes:\n  x:\n    acceleration_mm_per_sec2: 200\n  z:\n    acceleration_mm_per_sec2: 50\n',
    );
    expect(p.accel).toBe(50);
  });
  it('ignores junk without throwing', () => {
    expect(parseFluidNcYaml('foo: bar\n   weird:\n\t- x\naxes:\n x: [\n')).toBeTypeOf('object');
    expect(parseFluidNcYaml('')).toEqual({});
    expect(parseFluidNcYaml(null)).toEqual({});
  });
});

describe('normaliseMachine', () => {
  it('throws without a valid dialect', () => {
    expect(() => normaliseMachine({})).toThrow('invalid_machine');
    expect(() => normaliseMachine({ dialect: 'nope' })).toThrow('invalid_machine');
    expect(() => normaliseMachine(null)).toThrow('invalid_machine');
  });
  it('fills defaults and clamps', () => {
    const m = normaliseMachine({ dialect: 'fluidnc', accel: -5, id: 'x1' });
    expect(m.id).toBe('x1');
    expect(m.kind).toBe('cnc');
    expect(m.accel).toBeGreaterThanOrEqual(0);
    expect(m.work.max).toHaveLength(3);
    const f = normaliseMachine({ dialect: 'bambu' });
    expect(f.kind).toBe('fdm');
    expect(typeof f.id).toBe('string');
    expect(f.lineEnding).toBe('lf');
  });
});
