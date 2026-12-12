import { describe, expect, it } from 'vitest';
import { highlightLine } from '../js/gcode/highlight.js';

const joined = (segs) => segs.map((s) => s.text).join('');
const classOf = (segs, text) => segs.find((s) => s.text === text)?.cls;

describe('highlightLine', () => {
  it('classes a motion line and concatenates back to the input', () => {
    const input = 'G1 X10 F600 ; go';
    const segs = highlightLine(input, 'marlin');
    expect(joined(segs)).toBe(input);
    expect(classOf(segs, 'G1')).toBe('g');
    expect(classOf(segs, 'X10')).toBe('axis');
    expect(classOf(segs, 'F600')).toBe('feed');
    expect(classOf(segs, '; go')).toBe('comment');
  });

  it('marks an unknown G code as unknown', () => {
    const segs = highlightLine('G999 X1', 'marlin');
    expect(classOf(segs, 'G999')).toBe('unknown');
    expect(classOf(segs, 'X1')).toBe('axis');
  });

  it('classes M words as m', () => {
    expect(classOf(highlightLine('M3 S12000', 'grbl'), 'M3')).toBe('m');
  });

  it('returns an empty list for an empty line', () => {
    expect(highlightLine('', 'marlin')).toEqual([]);
  });

  it('keeps line numbers, paren comments, other parameters and messy input exact', () => {
    const cases = [
      'N10 G01 X1.5 (rough) S100 T1',
      '  /g1 x-2.5 y3',
      '%',
      'G1 X',
      'G1 X1.2.3 F-100',
      'G1 X[#1+2] Y#5',
      'M117 Hello world ; note',
      '(unclosed comment',
      '\tG0\tZ5 ',
      '!@ G1',
    ];
    for (const c of cases) {
      const segs = highlightLine(c, 'linuxcnc');
      expect(joined(segs)).toBe(c);
      for (const s of segs) expect(s.text.length).toBeGreaterThan(0);
    }
    const segs = highlightLine('N10 G01 X1.5 (rough) S100 T1', 'linuxcnc');
    expect(classOf(segs, 'N10')).toBe('n');
    expect(classOf(segs, 'G01')).toBe('g');
    expect(classOf(segs, '(rough)')).toBe('comment');
    expect(classOf(segs, 'S100')).toBe('num');
  });

  it('marks broken numbers as unknown and free text after M117 as plain', () => {
    expect(classOf(highlightLine('G1 X1.2.3', 'marlin'), 'X1.2.3')).toBe('unknown');
    const segs = highlightLine('M117 Hello world ; note', 'marlin');
    expect(classOf(segs, 'M117')).toBe('m');
    expect(segs.some((s) => s.cls === 'axis' || s.cls === 'unknown')).toBe(false);
    expect(classOf(segs, '; note')).toBe('comment');
  });

  it('does not throw for an unknown dialect id', () => {
    expect(joined(highlightLine('G1 X1', 'nope'))).toBe('G1 X1');
  });
});
