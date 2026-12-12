// Virtualised G-code editor. One scroller holds a full-height gutter (sticky on the left, it sets
// the scroll height) and the code area. A transparent native <textarea> lies over a highlighted
// layer; both scroll natively with the content, so they never drift apart.
//
// Performance: a browser lays out all text of a textarea on every keystroke, which takes hundreds
// of milliseconds for 100,000 lines. So the textarea holds a window of at most WINDOW lines (the
// whole program when it is shorter) placed at its line offset, and the window moves when the view
// nears its edge. Only the visible lines plus BUFFER are rendered into the layer and the gutter.
//
// Undo: native undo inside the window. Chromium ends a typing undo group whenever nodes are added
// or removed anywhere in the document, so the layer is a fixed set of "lanes": one <pre> per
// highlight class holding the rendered lines, every character of another class blanked to a space
// (the font is monospaced, so columns line up). Typing only changes text node data and styles.
// When the window moves after edits, the change is kept as one record, and Ctrl+Z / Ctrl+Shift+Z
// fall back to those records when native undo has nothing left.

import { commandName } from './dialects.js';
import {
  applyRecord,
  joinText,
  replaceLines,
  sameLines,
  splitText,
  wholeRecord,
  wholeReplacement,
} from './editor-model.js';
import { highlightLine } from './highlight.js';
import { parseLine } from './parse.js';

/**
 * @typedef {{ line: number, col: number, endCol: number, severity: 'error'|'warning'|'info', code: string, params: Record<string, string|number> }} Diagnostic
 * @typedef {{ t: (key: string, p?: object) => string, onChange?: (text: string) => void, onCaretLine?: (n: number) => void, onHelp?: (word: string) => void }} EditorOptions
 * @typedef {import('./editor-model.js').EditRecord} EditRecord
 */

const BUFFER = 30;
const WINDOW = 2000;
/** Move the window when fewer lines than this remain between the view and its edge. */
const EDGE = 400;
const CLASSES = ['plain', 'g', 'm', 'axis', 'feed', 'num', 'comment', 'n', 'unknown'];
const SEVERITIES = /** @type {const} */ (['error', 'warning', 'info']);
const RANK = { error: 3, warning: 2, info: 1 };
/** Gutter letter and squiggle character per severity: shape and letter, not colour alone. */
const MARK = { error: 'E', warning: 'W', info: 'i' };
const SQUIGGLE = { error: '~', warning: '_', info: '.' };
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** @param {string} tag @param {string} [cls] */
const el = (tag, cls) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
};

/** A <pre> lane with one text node whose data is replaced on render. */
const lane = (/** @type {string} */ cls) => {
  const e = el('pre', cls);
  const node = document.createTextNode('');
  e.append(node);
  return { e, node };
};

/** Same columns, no glyphs: every character but a tab becomes a space. @param {string} s */
const blank = (s) => s.replace(/[^\t]/g, ' ');

/** Display width in columns (tabs count as four). @param {string} s */
const width = (s) => {
  let w = s.length;
  for (let i = s.indexOf('\t'); i !== -1; i = s.indexOf('\t', i + 1)) w += 3;
  return w;
};

/**
 * @param {HTMLElement} host
 * @param {EditorOptions} o
 */
export function createGcodeEditor(host, o) {
  const { t } = o;
  const root = el('div', 'gc-ed');
  const scroller = el('div', 'gc-ed-scroll');
  const gutter = el('div', 'gc-ed-gutter');
  gutter.setAttribute('aria-hidden', 'true');
  const gutterRows = el('div', 'gc-ed-gutter-rows');
  const gutterActive = el('div', 'gc-ed-bar gc-ed-bar--active');
  const gutterCaret = el('div', 'gc-ed-bar gc-ed-bar--caret');
  const numbers = lane('gc-ed-lane gc-ed-numbers');
  const marks = Object.fromEntries(
    SEVERITIES.map((s) => [s, lane(`gc-ed-lane gc-ed-marks gc-ed-marks--${s}`)]),
  );
  gutterRows.append(gutterActive, gutterCaret, numbers.e, ...SEVERITIES.map((s) => marks[s].e));
  gutter.append(gutterRows);
  const code = el('div', 'gc-ed-code');
  const layer = el('div', 'gc-ed-layer');
  layer.setAttribute('aria-hidden', 'true');
  const activeBar = el('div', 'gc-ed-bar gc-ed-bar--active');
  const lanes = Object.fromEntries(CLASSES.map((c) => [c, lane(`gc-ed-lane gc-${c}`)]));
  const squiggles = Object.fromEntries(
    SEVERITIES.map((s) => [s, lane(`gc-ed-lane gc-ed-squiggle gc-ed-squiggle--${s}`)]),
  );
  layer.append(
    activeBar,
    ...CLASSES.map((c) => lanes[c].e),
    ...SEVERITIES.map((s) => squiggles[s].e),
  );
  let ta = /** @type {HTMLTextAreaElement} */ (el('textarea', 'gc-ed-input'));
  ta.setAttribute('aria-label', t('gcode.editor.label'));
  ta.setAttribute('aria-keyshortcuts', 'F1 Control+Space');
  ta.spellcheck = false;
  ta.wrap = 'off';
  ta.setAttribute('autocapitalize', 'off');
  ta.setAttribute('autocomplete', 'off');
  ta.setAttribute('autocorrect', 'off');
  ta.setAttribute('translate', 'no');
  const live = el('div', 'mn-sr-only');
  live.setAttribute('role', 'status');
  const liveText = document.createTextNode('');
  live.append(liveText);
  code.append(layer, ta);
  scroller.append(gutter, code);
  root.append(scroller, live);
  host.append(root);

  let dialect = 'marlin';
  let eol = '\n';
  let bom = '';
  /** The whole program; lines [ws, ws + wn) mirror the textarea. */
  let lines = [''];
  let ws = 0;
  let wn = 1;
  /** Start offset of each window line inside the textarea value. */
  let starts = new Int32Array(1);
  /** The window as loaded, for the undo record when it moves. */
  let loaded = [''];
  let edited = false;
  /** The textarea value after the last load or input, to spot undo steps that change nothing. */
  let winText = '';
  /** @type {EditRecord[]} */
  const undo = [];
  /** @type {EditRecord[]} */
  const redo = [];
  /** @type {'undo'|'redo'|null} */
  let pendingHistory = null;
  let composing = false;
  /** Ctrl+A on a program larger than the window: copy, cut, paste and typing act on all of it. */
  let allSelected = false;
  let destroyed = false;
  /** Set while indent() inserts its own text, so that insert is never taken for a whole-program edit. */
  let indenting = false;
  let maxCols = 0;
  /** @type {Map<number, Diagnostic[]>} */
  let diags = new Map();
  /** @type {number | null} */
  let active = null;
  let caretLine = 0;
  let lh = 22;
  let pad = 0;
  let from = 0;
  let to = 0;
  let dirty = true;
  let frame = 0;

  const measure = () => {
    lh = Number.parseFloat(getComputedStyle(ta).lineHeight) || 22;
    pad = Number.parseFloat(getComputedStyle(code).paddingTop) || 0;
  };

  /** @param {number} offset @returns {number} 0-based line inside the window */
  const lineAt = (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  const indexWindow = () => {
    starts = new Int32Array(wn);
    let off = 0;
    for (let i = 0; i < wn; i++) {
      starts[i] = off;
      off += lines[ws + i].length + 1;
      const w = width(lines[ws + i]);
      if (w > maxCols) maxCols = w;
    }
  };

  const size = () => {
    gutter.style.height = `${lines.length * lh + 2 * pad}px`;
    code.style.height = `${lines.length * lh}px`;
    code.style.setProperty('--gc-cols', String(maxCols + 2));
    root.style.setProperty('--gc-digits', String(Math.max(3, String(lines.length).length)));
    ta.style.transform = `translateY(${ws * lh}px)`;
    ta.style.height = `${wn * lh}px`;
  };

  /** Keep the window's edits as an undo record. */
  const commit = () => {
    if (!edited) return;
    edited = false;
    const after = lines.slice(ws, ws + wn);
    if (!sameLines(after, loaded)) undo.push({ at: ws, before: loaded, after });
  };

  /** Load the window that starts near 0-based line `start`, keeping the caret where it was. */
  const load = (start, keepCaret = true) => {
    const a = ta.selectionStart;
    const b = ta.selectionEnd;
    const ia = lineAt(a);
    const ib = lineAt(b);
    const la = ws + ia;
    const ca = a - starts[ia];
    const lb = ws + ib;
    const cb = b - starts[ib];
    const focused = document.activeElement === ta;
    // Live check: a scroll after an arrow key can land here before selectionchange clears the flag.
    const whole = allSelected && a === 0 && b === ta.value.length;
    allSelected = whole;
    commit();
    ws = Math.max(0, Math.min(Math.round(start), lines.length - WINDOW));
    wn = Math.min(WINDOW, lines.length - ws);
    loaded = lines.slice(ws, ws + wn);
    winText = loaded.join('\n');
    // A fresh element for every window. Chromium's undo stack belongs to the page, and its steps
    // from the previous window would otherwise be replayed against the new text. Steps that point
    // at the detached element do nothing, and the window records take over.
    const fresh = /** @type {HTMLTextAreaElement} */ (ta.cloneNode(false));
    ta.replaceWith(fresh);
    ta = fresh;
    ta.value = winText;
    if (focused) ta.focus({ preventScroll: true });
    indexWindow();
    size();
    if (whole) {
      ta.setSelectionRange(0, winText.length);
    } else if (keepCaret && focused) {
      const pos = (/** @type {number} */ line, /** @type {number} */ col) => {
        const i = Math.min(Math.max(line - ws, 0), wn - 1);
        return starts[i] + Math.min(col, lines[ws + i].length);
      };
      ta.setSelectionRange(pos(la, ca), pos(lb, cb));
    }
    dirty = true;
  };

  /** @param {Diagnostic} d */
  const message = (d) =>
    `${t(`gcode.editor.severity.${d.severity}`)}: ${t(`lint.${d.code}`, d.params)}`;

  /** Place a full-width bar on 0-based line `i`, or hide it. */
  const bar = (/** @type {HTMLElement} */ e, /** @type {number | null} */ i) => {
    e.style.visibility = i === null ? 'hidden' : 'visible';
    if (i !== null) e.style.transform = `translateY(${(i - from) * lh}px)`;
  };

  const render = () => {
    /** @type {Record<string, string[]>} */
    const out = Object.fromEntries(CLASSES.map((c) => [c, []]));
    /** @type {Record<string, string[]>} */
    const sq = { error: [], warning: [], info: [] };
    /** @type {Record<string, string[]>} */
    const mk = { error: [], warning: [], info: [] };
    const nums = [];
    const digits = String(lines.length).length;
    for (let i = from; i < to; i++) {
      const text = lines[i];
      /** @type {Record<string, string>} */
      const row = {};
      for (const c of CLASSES) row[c] = '';
      for (const s of highlightLine(text, dialect)) {
        const b = blank(s.text);
        for (const c of CLASSES) row[c] += c === s.cls ? s.text : b;
      }
      for (const c of CLASSES) out[c].push(row[c].trimEnd());
      nums.push(String(i + 1).padStart(digits));
      const ds = diags.get(i + 1);
      /** @type {Record<string, string[] | null>} */
      const cols = { error: null, warning: null, info: null };
      let worst = null;
      if (ds) {
        for (const d of ds) {
          if (!worst || RANK[d.severity] > RANK[worst]) worst = d.severity;
          const c0 = Math.max(0, d.col);
          const c1 = Math.max(c0 + 1, d.endCol);
          if (!cols[d.severity]) {
            const base = text.length < c1 ? text + ' '.repeat(c1 - text.length) : text;
            cols[d.severity] = blank(base).split('');
          }
          const arr = /** @type {string[]} */ (cols[d.severity]);
          for (let k = c0; k < c1; k++) arr[k] = SQUIGGLE[d.severity];
        }
      }
      for (const s of SEVERITIES) {
        sq[s].push(cols[s] ? cols[s].join('').trimEnd() : '');
        mk[s].push(worst === s ? MARK[s] : '');
      }
    }
    for (const c of CLASSES) lanes[c].node.data = out[c].join('\n');
    for (const s of SEVERITIES) {
      squiggles[s].node.data = sq[s].join('\n');
      marks[s].node.data = mk[s].join('\n');
    }
    numbers.node.data = nums.join('\n');
    const y = `translateY(${from * lh}px)`;
    layer.style.transform = y;
    gutterRows.style.transform = y;
    const ai = active === null || active - 1 < from || active - 1 >= to ? null : active - 1;
    bar(activeBar, ai);
    bar(gutterActive, ai);
    bar(gutterCaret, caretLine >= from && caretLine < to ? caretLine : null);
  };

  const update = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const top = scroller.scrollTop;
    const n = lines.length;
    const visFirst = Math.min(n, Math.max(0, Math.floor((top - pad) / lh)));
    const visLast = Math.min(n, Math.ceil((top - pad + scroller.clientHeight) / lh));
    // Never replace the value during IME composition; the next scroll or input catches up.
    if (
      !composing &&
      ((ws > 0 && visFirst - ws < EDGE) || (ws + wn < n && ws + wn - visLast < EDGE))
    ) {
      load((visFirst + visLast - WINDOW) / 2);
    }
    // Re-render only when content changed or less than half the buffer is left on either side.
    const half = BUFFER / 2;
    const short = (from > 0 && visFirst - from < half) || (to < n && to - visLast < half);
    if (dirty || short || visFirst < from || visLast > to) {
      from = Math.max(0, visFirst - BUFFER);
      to = Math.min(n, visLast + BUFFER);
      dirty = false;
      render();
    }
  };

  const schedule = () => {
    if (!frame && !destroyed) frame = requestAnimationFrame(update);
  };

  const announce = () => {
    const ds = diags.get(caretLine + 1);
    liveText.data = ds ? ds.map(message).join('. ') : '';
  };

  const caret = () => {
    const n = ws + lineAt(ta.selectionStart);
    if (n === caretLine) return;
    caretLine = n;
    bar(gutterCaret, caretLine >= from && caretLine < to ? caretLine : null);
    announce();
    o.onCaretLine?.(n + 1);
  };

  const getText = () => joinText(lines, eol, bom);

  /** Scroll so 0-based line `i` is visible, centred when it was off screen. */
  const scrollToLine = (i) => {
    const y = pad + i * lh;
    if (y < scroller.scrollTop || y + lh > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = Math.max(0, y - (scroller.clientHeight - lh) / 2);
    }
  };

  /** Put the caret at the start of 0-based line `i`, moving the window there first. */
  const caretTo = (i) => {
    if (i < ws || i >= ws + wn) load(i - WINDOW / 2, false);
    const p = starts[i - ws];
    ta.setSelectionRange(p, p);
    scrollToLine(i);
    update();
    caret();
  };

  /** Apply an edit record backwards (undo) or forwards (redo). */
  const replay = (/** @type {'undo'|'redo'} */ kind) => {
    if (destroyed) return;
    commit();
    const r = (kind === 'undo' ? undo : redo).pop();
    if (!r) return;
    const res = applyRecord(lines, r, kind);
    lines = res.lines;
    (kind === 'undo' ? redo : undo).push(r);
    allSelected = false;
    load(r.at - (WINDOW - Math.min(res.length, WINDOW)) / 2, false);
    caretTo(Math.min(r.at, lines.length - 1));
    o.onChange?.(getText());
  };

  /** The word under the caret, or the line's first G/M word. */
  const wordAtCaret = () => {
    const i = lineAt(ta.selectionStart);
    const col = ta.selectionStart - starts[i];
    const pl = parseLine(lines[ws + i], ws + i + 1);
    const w =
      pl.words.find((x) => x.start <= col && col <= x.end) ??
      pl.words.find((x) => x.letter === 'G' || x.letter === 'M');
    if (!w) return '';
    if ((w.letter === 'G' || w.letter === 'M') && Number.isFinite(w.value))
      return commandName(w.letter, w.value);
    return `${w.letter}${w.raw}`.toUpperCase();
  };

  const onInput = (/** @type {Event} */ e) => {
    const type = e instanceof InputEvent ? e.inputType : '';
    const history = type === 'historyUndo' || type === 'historyRedo';
    if (history) pendingHistory = null;
    if (ta.value === winText) {
      // Chromium keeps undo steps from before the window was loaded; they change nothing.
      if (history) replay(type === 'historyUndo' ? 'undo' : 'redo');
      return;
    }
    if (!history) redo.length = 0;
    const value = ta.value;
    const win = value.split('\n');
    lines = replaceLines(lines, ws, wn, win);
    wn = win.length;
    winText = value;
    edited = true;
    indexWindow();
    // A large paste grows the window; shrink it again around the caret so typing stays cheap.
    if (!composing && wn > 1.5 * WINDOW) {
      const at = ws + lineAt(ta.selectionStart);
      load(at - WINDOW / 2);
      scrollToLine(at);
    }
    size();
    dirty = true;
    update();
    caret();
    o.onChange?.(getText());
  };

  /** Replace the whole program as one undo record, the caret at the end of the new text. */
  const replaceWhole = (/** @type {string[]} */ next) => {
    commit();
    undo.push(wholeRecord(lines, next));
    redo.length = 0;
    lines = next;
    allSelected = false;
    maxCols = 0;
    load(lines.length - WINDOW, false);
    const last = lines.length - 1;
    const p = starts[last - ws] + lines[last].length;
    ta.setSelectionRange(p, p);
    scrollToLine(last);
    dirty = true;
    update();
    caret();
    o.onChange?.(getText());
  };
  /** The whole-program flag holds only while the native selection still covers the window. */
  const wholeSelected = () => {
    if (allSelected && (ta.selectionStart !== 0 || ta.selectionEnd !== ta.value.length)) {
      allSelected = false;
    }
    return allSelected;
  };
  const onBeforeInput = (/** @type {InputEvent} */ e) => {
    if (indenting || !wholeSelected()) return;
    const data = e.data ?? e.dataTransfer?.getData('text/plain') ?? null;
    const next = wholeReplacement(e.inputType, data);
    if (!next) return;
    e.preventDefault();
    replaceWhole(next);
  };
  const onClipboard = (/** @type {ClipboardEvent} */ e) => {
    if (!wholeSelected() || !e.clipboardData) return;
    e.preventDefault();
    if (e.type === 'paste') {
      replaceWhole(splitText(e.clipboardData.getData('text/plain')).lines);
      return;
    }
    e.clipboardData.setData('text/plain', getText());
    if (e.type === 'cut') replaceWhole(['']);
  };

  /** Indent (or outdent) every selected line by two spaces through the native undo stack. */
  const indent = (/** @type {boolean} */ out) => {
    const a = lineAt(ta.selectionStart);
    const b = lineAt(Math.max(ta.selectionStart, ta.selectionEnd - 1));
    const blockStart = starts[a];
    const blockEnd = starts[b] + lines[ws + b].length;
    const block = lines.slice(ws + a, ws + b + 1);
    const next = block.map((l) => (out ? l.replace(/^ {1,2}/, '') : `  ${l}`)).join('\n');
    ta.setSelectionRange(blockStart, blockEnd);
    indenting = true;
    try {
      if (!document.execCommand('insertText', false, next)) {
        ta.setRangeText(next);
        onInput(new Event('input'));
      }
    } finally {
      indenting = false;
    }
    ta.setSelectionRange(blockStart, blockStart + next.length);
  };

  const onKey = (/** @type {KeyboardEvent} */ e) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const key = e.key.toLowerCase();
    if (e.key === 'F1' || (e.key === ' ' && e.ctrlKey)) {
      if (e.isComposing || composing) return;
      e.preventDefault();
      const word = wordAtCaret();
      if (word) o.onHelp?.(word);
    } else if (e.key === 'Tab' && ta.selectionStart !== ta.selectionEnd && !e.altKey) {
      e.preventDefault();
      // Tab indents the selected window lines only, even after Ctrl+A on a larger program.
      allSelected = false;
      indent(e.shiftKey);
    } else if (mod && (key === 'z' || key === 'y')) {
      // When native undo has nothing left no input event follows: use the window records.
      const kind = key === 'y' || e.shiftKey ? 'redo' : 'undo';
      pendingHistory = kind;
      setTimeout(() => {
        if (destroyed || pendingHistory !== kind) return;
        pendingHistory = null;
        replay(kind);
      }, 0);
    } else if (mod && key === 'a' && lines.length > wn) {
      // Native select-all covers the window; remember that the person means the whole program.
      allSelected = true;
    } else if (mod && (e.key === 'Home' || e.key === 'End') && lines.length > wn) {
      e.preventDefault();
      caretTo(e.key === 'Home' ? 0 : lines.length - 1);
    }
  };
  const onSelection = () => {
    if (document.activeElement !== ta) return;
    wholeSelected();
    caret();
  };
  const onClick = () => {
    allSelected = false;
    caret();
  };
  // The textarea is as large as its text, so it never needs to scroll itself.
  const onTaScroll = () => {
    ta.scrollTop = 0;
    ta.scrollLeft = 0;
  };
  /** Tooltip with the translated messages of the gutter line under the pointer. */
  const onGutterMove = (/** @type {PointerEvent} */ e) => {
    const y = e.clientY - gutter.getBoundingClientRect().top - pad;
    const ds = diags.get(Math.floor(y / lh) + 1);
    const title = ds ? ds.map(message).join('\n') : '';
    if (gutter.title !== title) gutter.title = title;
  };
  const ro = new ResizeObserver(() => {
    measure();
    size();
    dirty = true;
    schedule();
  });

  const onCompose = (/** @type {CompositionEvent} */ e) => {
    composing = e.type === 'compositionstart';
    if (composing) allSelected = false;
  };
  // Listeners sit on the code area, because the textarea is replaced whenever the window moves.
  /**
   * @template {Event} E
   * @param {(e: E) => void} fn
   * @returns {(e: Event) => void}
   */
  const onTa = (fn) => (e) => {
    if (e.target === ta) fn(/** @type {E} */ (e));
  };
  /** @type {Array<[string, (e: Event) => void, boolean]>} */
  const taListeners = [
    ['compositionstart', onTa(onCompose), false],
    ['compositionend', onTa(onCompose), false],
    ['keydown', onTa(onKey), false],
    ['input', onTa(onInput), false],
    ['beforeinput', onTa(onBeforeInput), false],
    ['copy', onTa(onClipboard), false],
    ['cut', onTa(onClipboard), false],
    ['paste', onTa(onClipboard), false],
    ['scroll', onTa(onTaScroll), true],
    ['click', onTa(onClick), false],
    ['keyup', onTa(caret), false],
  ];
  for (const [type, fn, capture] of taListeners) code.addEventListener(type, fn, capture);
  scroller.addEventListener('scroll', update, { passive: true });
  gutter.addEventListener('pointermove', onGutterMove);
  document.addEventListener('selectionchange', onSelection);
  ro.observe(scroller);

  measure();
  load(0, false);
  update();

  return {
    /** @param {string} s */
    setText(s) {
      if (destroyed) return;
      ({ lines, eol, bom } = splitText(s));
      allSelected = false;
      undo.length = 0;
      redo.length = 0;
      edited = false;
      maxCols = 0;
      for (const l of lines) maxCols = Math.max(maxCols, width(l));
      caretLine = 0;
      ws = 0;
      load(0, false);
      ta.setSelectionRange(0, 0);
      scroller.scrollTop = 0;
      scroller.scrollLeft = 0;
      update();
    },
    getText,
    /** @param {string} id */
    setDialect(id) {
      if (destroyed) return;
      dialect = id;
      dirty = true;
      schedule();
    },
    /** @param {Diagnostic[]} d */
    setDiagnostics(d) {
      if (destroyed) return;
      diags = new Map();
      for (const x of d) {
        const list = diags.get(x.line);
        if (list) list.push(x);
        else diags.set(x.line, [x]);
      }
      dirty = true;
      schedule();
      announce();
    },
    /** @param {number | null} n 1-based line to mark, e.g. the simulator position */
    setActiveLine(n) {
      if (destroyed || n === active) return;
      active = n;
      dirty = true;
      schedule();
    },
    /** Scroll line `n` (1-based) into view, centred when it was off screen. Leaves the caret. */
    reveal(n) {
      if (destroyed) return;
      scrollToLine(Math.min(Math.max(1, Math.round(n) || 1), lines.length) - 1);
      update();
    },
    focus() {
      ta.focus({ preventScroll: true });
    },
    /** Put the caret at the start of line `n` (1-based), scroll there and focus the editor. */
    goTo(n) {
      if (destroyed) return;
      caretTo(Math.min(Math.max(1, Math.round(n) || 1), lines.length) - 1);
      ta.focus({ preventScroll: true });
    },
    /** @returns {number} the caret's line, 1-based */
    caretLine() {
      return caretLine + 1;
    },
    /** @returns {{ from: number, to: number }} first and last selected line, 1-based */
    selection() {
      if (wholeSelected()) return { from: 1, to: lines.length };
      const a = ta.selectionStart;
      const b = ta.selectionEnd > a ? ta.selectionEnd - 1 : a;
      return { from: ws + lineAt(a) + 1, to: ws + lineAt(b) + 1 };
    },
    /** @returns {number} number of lines in the program */
    lineCount() {
      return lines.length;
    },
    /** Replace the whole program as one undo step (Ctrl+Z brings the old text back). @param {string} s */
    replaceText(s) {
      if (destroyed) return;
      replaceWhole(splitText(String(s)).lines);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (frame) cancelAnimationFrame(frame);
      ro.disconnect();
      document.removeEventListener('selectionchange', onSelection);
      root.remove();
    },
  };
}
