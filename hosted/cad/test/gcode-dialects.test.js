import { describe, expect, it } from 'vitest';
import { DIALECT_IDS, DOC_IDS, getDialect, isKnown, knownElsewhere } from '../js/gcode/dialects.js';

describe('dialects', () => {
  it('resolves every dialect id', () => {
    expect(DIALECT_IDS).toEqual([
      'bambu',
      'marlin',
      'klipper',
      'fluidnc',
      'grbl',
      'linuxcnc',
      'fanuc',
    ]);
    for (const id of DIALECT_IDS) {
      const d = getDialect(id);
      expect(d.id).toBe(id);
      expect(['fdm', 'cnc']).toContain(d.kind);
      expect(['gcode', 'nc']).toContain(d.extension);
      expect(d.commands.G1.code).toBe('G1');
    }
  });

  it('uses the exact doc id set', () => {
    expect(DOC_IDS).toEqual([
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
    ]);
    for (const id of DIALECT_IDS) {
      for (const c of Object.values(getDialect(id).commands)) expect(DOC_IDS).toContain(c.doc);
    }
  });

  it('separates canned cycles and known-elsewhere', () => {
    expect(getDialect('fluidnc').commands.G81).toBeUndefined();
    expect(knownElsewhere('G81')).toBe(true);
    expect(knownElsewhere('G999')).toBe(false);
    expect(getDialect('linuxcnc').cannedCycles).toBe(true);
    expect(getDialect('fluidnc').cannedCycles).toBe(false);
    expect(isKnown(getDialect('linuxcnc'), 'G81')).toBe(true);
    expect(isKnown(getDialect('grbl'), 'G81')).toBe(false);
  });

  it('has dwell units per dialect', () => {
    expect(getDialect('marlin').dwellUnit).toBe('ms');
    expect(getDialect('grbl').dwellUnit).toBe('s');
    expect(getDialect('fluidnc').dwellUnit).toBe('s');
  });

  it('keeps Bambu codes out of Marlin', () => {
    expect(getDialect('bambu').commands.M620).toBeDefined();
    expect(getDialect('marlin').commands.M620).toBeUndefined();
    expect(getDialect('bambu').commands.M104).toBeDefined();
  });

  it('knows FluidNC extras and params', () => {
    const f = getDialect('fluidnc').commands;
    expect(f['G38.2']).toBeDefined();
    expect(f.M62).toBeDefined();
    expect(f.G53).toBeDefined();
    expect(getDialect('grbl').commands.M62).toBeUndefined();
    expect(f.G1.params).toContain('F');
    expect(f.G2.params).toEqual(expect.arrayContaining(['I', 'J', 'R']));
    expect(f['G91.1'].doc).toBe('units-distance');
    expect(f.G0.doc).toBe('g0-g1');
  });

  it('has the commonly used extras (review fixes)', () => {
    expect(getDialect('grbl').commands.G80).toBeDefined();
    expect(getDialect('fanuc').commands.M98).toBeDefined();
    expect(getDialect('fanuc').commands.G4.params).toContain('X');
    expect(getDialect('linuxcnc').commands.G64).toBeDefined();
    expect(getDialect('marlin').commands.M18).toBeDefined();
    expect(getDialect('klipper').commands.M600).toBeUndefined();
    expect(getDialect('fluidnc').commands.M6).toBeDefined();
  });
});
