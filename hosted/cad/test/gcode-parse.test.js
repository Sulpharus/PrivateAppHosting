import { describe, expect, it } from 'vitest';
import { parseLine, parseProgram } from '../js/gcode/parse.js';

const letters = (l) => l.words.map((w) => w.letter + w.raw).join(' ');

describe('parseLine', () => {
  it('reads words and a semicolon comment', () => {
    const l = parseLine('G1 X10.5 Y-2 F1500 ; fast', 3);
    expect(letters(l)).toBe('G1 X10.5 Y-2 F1500');
    expect(l.comment).toBe('fast');
    expect(l.code).toBe('G1 X10.5 Y-2 F1500');
    expect(l.n).toBe(3);
    expect(l.words[1].value).toBe(10.5);
    expect(l.words[2].value).toBe(-2);
  });

  it('reads words without spaces and parenthesis comments', () => {
    const l = parseLine('G0X1Y2(rapid)Z3', 1);
    expect(letters(l)).toBe('G0 X1 Y2 Z3');
    expect(l.comment).toBe('rapid');
  });

  it('keeps columns of words', () => {
    const l = parseLine('G1 X10', 1);
    expect([l.words[1].start, l.words[1].end]).toEqual([3, 6]);
  });

  it('upper-cases letters, reads N and expressions', () => {
    const l = parseLine('N10 g1 x[#1+2]', 1);
    expect(l.lineNumber).toBe(10);
    expect(l.words[0].letter).toBe('G');
    const x = l.words[1];
    expect(x.letter).toBe('X');
    expect(x.expr).toBe(true);
    expect(Number.isNaN(x.value)).toBe(true);
    expect(x.raw).toBe('[#1+2]');
  });

  it('reports bad numbers without throwing', () => {
    const l = parseLine('G1 X1.2.3', 1);
    expect(l.problems.some((p) => p.kind === 'bad_number')).toBe(true);
    expect(Number.isNaN(l.words[1].value)).toBe(true);
    expect(parseLine('G1 X', 1).problems[0].kind).toBe('bad_number');
    expect(parseLine('F-100', 1).words[0].value).toBe(-100);
  });

  it('rejects overflowing numbers', () => {
    const l = parseLine(`G1 X${'9'.repeat(400)}`, 1);
    expect(l.problems.some((p) => p.kind === 'bad_number')).toBe(true);
    expect(Number.isNaN(l.words[1].value)).toBe(true);
  });

  it('flags stray characters', () => {
    expect(parseLine('G1 ? X1', 1).problems.map((p) => p.kind)).toEqual(['stray']);
  });

  it('detects percent and block delete', () => {
    expect(parseLine('%', 1).percent).toBe(true);
    const b = parseLine('/G1 X1', 1);
    expect(b.blockDelete).toBe(true);
    expect(letters(b)).toBe('G1 X1');
  });

  it('flags very long lines', () => {
    const l = parseLine(`G1 ${'X1 '.repeat(2000)}`, 1);
    expect(l.problems.some((p) => p.kind === 'stray')).toBe(true);
    expect(l.words.length).toBeGreaterThan(1000);
  });

  it('handles unterminated parenthesis comments', () => {
    expect(parseLine('G1 (oops', 1).comment).toBe('oops');
  });
});

describe('parseProgram', () => {
  const clean = 'G0 X1\nG1 Y2 F100\n';
  it('numbers lines from 1 and drops the final empty line', () => {
    const p = parseProgram(clean);
    expect(p.map((l) => l.n)).toEqual([1, 2]);
  });
  it('treats BOM and CRLF like clean text', () => {
    const strip = (p) => p.map((l) => [l.n, l.text, letters(l)]);
    expect(strip(parseProgram(`﻿${clean.replace(/\n/g, '\r\n')}`))).toEqual(
      strip(parseProgram(clean)),
    );
    expect(parseProgram('G0 X1\rG1 Y2').length).toBe(2);
  });
  it('has no extra line without final newline', () => {
    expect(parseProgram('G0 X1\nG1 Y2').length).toBe(2);
    expect(parseProgram('')).toEqual([]);
  });
  it('keeps interior blank lines', () => {
    expect(parseProgram('G0\n\nG1').length).toBe(3);
  });
});
