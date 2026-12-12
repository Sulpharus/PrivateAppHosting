import { describe, expect, it } from 'vitest';
import {
  applyRecord,
  joinText,
  replaceLines,
  sameLines,
  splitText,
  wholeRecord,
  wholeReplacement,
} from '../js/gcode/editor-model.js';

const many = (n, tag = 'G1 X') => Array.from({ length: n }, (_, i) => `${tag}${i}`);

describe('replaceLines', () => {
  it('replaces a range without mutating the input', () => {
    const lines = ['a', 'b', 'c', 'd'];
    expect(replaceLines(lines, 1, 2, ['x'])).toEqual(['a', 'x', 'd']);
    expect(lines).toEqual(['a', 'b', 'c', 'd']);
  });

  it('takes a 300,000-line insert (a large paste) without a RangeError', () => {
    const big = many(300000);
    const out = replaceLines(['head', 'old', 'tail'], 1, 1, big);
    expect(out.length).toBe(300002);
    expect(out[0]).toBe('head');
    expect(out[1]).toBe('G1 X0');
    expect(out[300000]).toBe('G1 X299999');
    expect(out[300001]).toBe('tail');
  });
});

describe('sameLines', () => {
  it('compares by value', () => {
    expect(sameLines(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameLines(['a', 'b'], ['a', 'c'])).toBe(false);
    expect(sameLines(['a'], ['a', ''])).toBe(false);
  });
});

describe('splitText / joinText', () => {
  it('round-trips BOM, CRLF and a final newline byte-exact', () => {
    for (const text of ['﻿G1 X1\r\nG1 X2\r\n', 'G0\nG1', '', 'M3\n']) {
      const { lines, eol, bom } = splitText(text);
      expect(joinText(lines, eol, bom)).toBe(text);
    }
  });
});

describe('records', () => {
  it('undo and redo a 300,000-line whole-program replacement', () => {
    const before = many(300000);
    const after = ['X'];
    const r = wholeRecord(before, after);
    const undone = applyRecord(after, r, 'undo');
    expect(sameLines(undone.lines, before)).toBe(true);
    expect(undone).toMatchObject({ at: 0, length: 300000 });
    expect(applyRecord(undone.lines, r, 'redo').lines).toEqual(['X']);
  });

  it('undo a window record in the middle of a program', () => {
    const lines = ['a', 'B1', 'B2', 'B3', 'c'];
    const r = { at: 1, before: ['b'], after: ['B1', 'B2', 'B3'] };
    expect(applyRecord(lines, r, 'undo').lines).toEqual(['a', 'b', 'c']);
  });
});

describe('wholeReplacement', () => {
  it('maps inputs that replace a full selection to the new program', () => {
    expect(wholeReplacement('insertText', 'X')).toEqual(['X']);
    expect(wholeReplacement('insertFromPaste', 'G0\r\nG1\r\n')).toEqual(['G0', 'G1', '']);
    expect(wholeReplacement('insertLineBreak', null)).toEqual(['', '']);
    expect(wholeReplacement('deleteContentBackward', null)).toEqual(['']);
    expect(wholeReplacement('deleteByCut', null)).toEqual(['']);
    expect(wholeReplacement('historyUndo', null)).toBeNull();
    expect(wholeReplacement('insertCompositionText', 'a')).toBeNull();
  });
});
