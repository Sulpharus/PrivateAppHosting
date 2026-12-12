// Syntax highlighting for one G-code line: classed segments whose texts concatenate to the input.
// Built on parseLine columns; never throws. Tested in test/gcode-highlight.test.js.

import { commandName, DIALECT_IDS, getDialect, isKnown } from './dialects.js';
import { parseLine } from './parse.js';

/**
 * @typedef {'g'|'m'|'axis'|'feed'|'num'|'comment'|'n'|'unknown'|'plain'} SegmentClass
 * @typedef {{ text: string, cls: SegmentClass }} Segment
 */

const AXES = new Set(['X', 'Y', 'Z', 'A', 'B', 'C', 'U', 'V', 'W', 'E', 'I', 'J', 'K', 'R']);
const isSpace = (c) => c === ' ' || c === '\t' || c === '\v' || c === '\f';
const isLetter = (c) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
const isNumChar = (c) => (c >= '0' && c <= '9') || c === '.' || c === '+' || c === '-';

/**
 * @param {string} text
 * @param {string} dialectId
 * @returns {Segment[]}
 */
export function highlightLine(text, dialectId) {
  const src = String(text);
  if (src === '') return [];
  /** @type {Segment[]} */
  const out = [];
  /** @param {string} t @param {SegmentClass} cls */
  const push = (t, cls) => {
    if (t === '') return;
    const last = out[out.length - 1];
    if (last && last.cls === cls) last.text += t;
    else out.push({ text: t, cls });
  };

  const pl = parseLine(src, 1);
  if (pl.percent) {
    push(src, 'plain');
    return out;
  }
  const dialect = DIALECT_IDS.includes(dialectId) ? getDialect(dialectId) : null;

  /** Text between words: whitespace, comments, the N line number and stray characters. */
  const gap = (from, to) => {
    let i = from;
    while (i < to) {
      const c = src[i];
      if (c === ';') {
        push(src.slice(i, to), 'comment');
        return;
      }
      if (c === '(') {
        const close = src.indexOf(')', i + 1);
        const end = close === -1 || close >= to ? to : close + 1;
        push(src.slice(i, end), 'comment');
        i = end;
      } else if (isLetter(c) && (c === 'N' || c === 'n') && pl.lineNumber !== null) {
        let j = i + 1;
        while (j < to && isSpace(src[j])) j++;
        while (j < to && isNumChar(src[j])) j++;
        push(src.slice(i, j), 'n');
        i = j;
      } else {
        push(c, isSpace(c) ? 'plain' : c === '/' ? 'plain' : 'unknown');
        i++;
      }
    }
  };

  let pos = 0;
  let freeText = false;
  for (const w of pl.words) {
    gap(pos, w.start);
    const t = src.slice(w.start, w.end);
    if (freeText) {
      push(t, 'plain');
    } else {
      const valid = w.expr || Number.isFinite(w.value);
      if (w.letter === 'G' || w.letter === 'M') {
        const code = Number.isFinite(w.value) ? commandName(w.letter, w.value) : '';
        const known = code !== '' && (dialect === null || isKnown(dialect, code));
        push(t, known ? (w.letter === 'G' ? 'g' : 'm') : 'unknown');
        if (known && dialect?.commands[code]?.text) freeText = true;
      } else if (!valid) {
        push(t, 'unknown');
      } else if (AXES.has(w.letter)) {
        push(t, 'axis');
      } else if (w.letter === 'F') {
        push(t, 'feed');
      } else {
        push(t, 'num');
      }
    }
    pos = w.end;
  }
  gap(pos, src.length);
  return out;
}
