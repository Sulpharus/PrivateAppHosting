// Line parser for G-code: words with columns, comments, line numbers, block delete, % lines.
// Single pass, no regex backtracking, never throws. Tested in test/gcode-parse.test.js.

/**
 * @typedef {{ letter: string, value: number, raw: string, expr: boolean, start: number, end: number }} Word
 * @typedef {{ col: number, kind: 'bad_number' | 'stray' }} Problem
 * @typedef {{ n: number, text: string, code: string, comment: string, words: Word[], lineNumber: number | null, blockDelete: boolean, percent: boolean, problems: Problem[] }} ParsedLine
 */

export const MAX_LINE_LENGTH = 4000;

const isLetter = (c) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
const isDigit = (c) => c >= '0' && c <= '9';
const isSpace = (c) => c === ' ' || c === '\t' || c === '\v' || c === '\f';

/**
 * Parse a numeric literal at `i`: optional sign, digits with at most one dot.
 * Returns the end column and whether it is a valid number.
 */
const scanNumber = (text, i) => {
  let j = i;
  if (text[j] === '+' || text[j] === '-') j++;
  let digits = 0;
  let dots = 0;
  while (j < text.length && (isDigit(text[j]) || text[j] === '.')) {
    if (text[j] === '.') dots++;
    else digits++;
    j++;
  }
  let ok = digits > 0 && dots <= 1;
  // A sign or dot glued to the number ("1.2-3") is part of the broken run.
  while (
    j < text.length &&
    (text[j] === '+' || text[j] === '-' || text[j] === '.' || isDigit(text[j]))
  ) {
    ok = false;
    j++;
  }
  return { end: j, ok };
};

/**
 * @param {string} text
 * @param {number} n 1-based line number
 * @returns {ParsedLine}
 */
export function parseLine(text, n) {
  const src = String(text);
  /** @type {Word[]} */
  const words = [];
  /** @type {Problem[]} */
  const problems = [];
  const comments = [];
  let code = '';
  let lineNumber = null;
  let blockDelete = false;
  let percent = false;

  if (src.length > MAX_LINE_LENGTH) problems.push({ col: 0, kind: 'stray' });

  if (src.trim() === '%') {
    percent = true;
    return {
      n,
      text: src,
      code: '%',
      comment: '',
      words,
      lineNumber,
      blockDelete,
      percent,
      problems,
    };
  }

  const len = src.length;
  let i = 0;
  while (i < len && isSpace(src[i])) i++;
  if (src[i] === '/') {
    blockDelete = true;
    code += ' ';
    i++;
  }

  while (i < len) {
    const c = src[i];
    if (isSpace(c)) {
      code += c;
      i++;
    } else if (c === ';') {
      comments.push(src.slice(i + 1).trim());
      i = len;
    } else if (c === '(') {
      const close = src.indexOf(')', i + 1);
      const end = close === -1 ? len : close;
      comments.push(src.slice(i + 1, end).trim());
      i = close === -1 ? len : close + 1;
    } else if (isLetter(c)) {
      const start = i;
      let j = i + 1;
      while (j < len && isSpace(src[j])) j++;
      let raw = '';
      let value = Number.NaN;
      let expr = false;
      const vc = src[j];
      if (vc === '[') {
        let depth = 0;
        let k = j;
        while (k < len) {
          if (src[k] === '[') depth++;
          else if (src[k] === ']' && --depth === 0) break;
          k++;
        }
        if (k < len) {
          expr = true;
          raw = src.slice(j, k + 1);
          j = k + 1;
        } else {
          raw = src.slice(j);
          j = len;
          problems.push({ col: start, kind: 'bad_number' });
        }
      } else if (vc === '#') {
        expr = true;
        let k = j + 1;
        while (
          k < len &&
          (isDigit(src[k]) ||
            isLetter(src[k]) ||
            src[k] === '_' ||
            src[k] === '<' ||
            src[k] === '>')
        )
          k++;
        raw = src.slice(j, k);
        j = k;
      } else if (vc !== undefined && (isDigit(vc) || vc === '.' || vc === '+' || vc === '-')) {
        const num = scanNumber(src, j);
        raw = src.slice(j, num.end);
        j = num.end;
        if (num.ok && Number.isFinite(Number(raw))) value = Number(raw);
        else problems.push({ col: start, kind: 'bad_number' });
      } else {
        problems.push({ col: start, kind: 'bad_number' });
      }
      const letter = c.toUpperCase();
      if (
        letter === 'N' &&
        words.length === 0 &&
        lineNumber === null &&
        !expr &&
        Number.isFinite(value)
      ) {
        lineNumber = value;
      } else {
        words.push({ letter, value, raw, expr, start, end: j });
      }
      code += src.slice(start, j);
      i = j;
    } else {
      problems.push({ col: i, kind: 'stray' });
      code += c;
      i++;
    }
  }

  return {
    n,
    text: src,
    code: code.trim(),
    comment: comments.filter(Boolean).join(' '),
    words,
    lineNumber,
    blockDelete,
    percent,
    problems,
  };
}

/**
 * @param {string} text
 * @returns {ParsedLine[]}
 */
export function parseProgram(text) {
  let src = String(text);
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  const lines = src.split(/\r\n|\n|\r/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.map((l, idx) => parseLine(l, idx + 1));
}
