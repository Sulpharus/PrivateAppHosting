// Pure line-model operations behind the G-code editor (editor.js). No DOM; never uses argument
// spreading, so programs of any size work. Tested in test/gcode-editor-model.test.js.

/**
 * @typedef {{ at: number, before: string[], after: string[] }} EditRecord
 * `before` and `after` are the lines starting at `at` before and after the edit.
 */

/**
 * A new array with `count` lines at `at` replaced by `insert`.
 * @param {string[]} lines @param {number} at @param {number} count @param {string[]} insert
 * @returns {string[]}
 */
export const replaceLines = (lines, at, count, insert) =>
  lines.slice(0, at).concat(insert, lines.slice(at + count));

/** @param {string[]} a @param {string[]} b */
export const sameLines = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

const BOM = String.fromCharCode(0xfeff);

/**
 * Split program text into lines, remembering a BOM and CRLF line ends.
 * @param {string} text
 * @returns {{ lines: string[], eol: '\n' | '\r\n', bom: string }}
 */
export function splitText(text) {
  let src = String(text);
  const bom = src.charCodeAt(0) === 0xfeff ? BOM : '';
  if (bom) src = src.slice(1);
  return { lines: src.split(/\r\n|\n|\r/), eol: src.includes('\r\n') ? '\r\n' : '\n', bom };
}

/** @param {string[]} lines @param {string} eol @param {string} bom */
export const joinText = (lines, eol, bom) => bom + lines.join(eol);

/**
 * Apply a record backwards (undo) or forwards (redo).
 * @param {string[]} lines @param {EditRecord} r @param {'undo'|'redo'} kind
 * @returns {{ lines: string[], at: number, length: number }} the new lines and the changed range
 */
export function applyRecord(lines, r, kind) {
  const [now, next] = kind === 'undo' ? [r.after, r.before] : [r.before, r.after];
  return { lines: replaceLines(lines, r.at, now.length, next), at: r.at, length: next.length };
}

/** Input types that replace the selection, and so the whole program while it is all selected. */
export const REPLACING_INPUT = new Set([
  'insertText',
  'insertReplacementText',
  'insertLineBreak',
  'insertParagraph',
  'insertFromPaste',
  'insertFromDrop',
  'insertFromYank',
  'deleteContentBackward',
  'deleteContentForward',
  'deleteWordBackward',
  'deleteWordForward',
  'deleteSoftLineBackward',
  'deleteSoftLineForward',
  'deleteHardLineBackward',
  'deleteHardLineForward',
  'deleteByCut',
  'deleteByDrag',
]);

/**
 * The lines that replace the whole program when everything is selected and this input arrives.
 * @param {string} inputType @param {string | null} data inserted text, if any
 * @returns {string[] | null} null when the input does not replace the selection
 */
export function wholeReplacement(inputType, data) {
  if (!REPLACING_INPUT.has(inputType)) return null;
  if (inputType === 'insertLineBreak' || inputType === 'insertParagraph') return ['', ''];
  if (inputType.startsWith('delete')) return [''];
  return splitText(data ?? '').lines;
}

/**
 * The undo record for replacing the whole program.
 * @param {string[]} lines @param {string[]} next @returns {EditRecord}
 */
export const wholeRecord = (lines, next) => ({ at: 0, before: lines, after: next });
