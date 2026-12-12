// The G-code workspace, mounted as the editor's third mode `gcode`: a top bar (file, machine,
// import, export), the virtualised editor on the left and tabs on the right (toolpath with a
// simulation slider, diagnostics, docs, AI). On phones (<640 px) the code is one more tab.
//
// Analysis and lint run in js/gcode/worker.js, 300 ms after the last change; every request has a
// number and answers to older requests are dropped. Files autosave to `gcode_files` + mn.files.

import { renderArticle } from '../docs/render.js';
import { buildIndex, search } from '../docs/search.js';
import { contextMenu, download, el, icon, readNumber } from '../ui.js';
import { unpackMoves } from './analysis.js';
import { DIALECT_IDS, getDialect } from './dialects.js';
import { createGcodeEditor } from './editor.js';
import { prepareExport } from './export.js';
import { BUILTIN_MACHINES, HEAD_IDS, normaliseMachine, parseFluidNcYaml } from './machines.js';
import { createToolpathView } from './toolpath.js';

/**
 * @typedef {import('./machines.js').Machine} Machine
 * @typedef {import('./analyze.js').Diagnostic} Diagnostic
 * @typedef {import('./analyze.js').Move} Move
 * @typedef {import('./analysis.js').ProgramAnalysis} ProgramAnalysis
 * @typedef {{ id: string|null, name: string, machineId: string }} OpenFile
 * @typedef {{ stats: ProgramAnalysis['stats'], bbox: ProgramAnalysis['bbox'], truncated: boolean, diagnostics: Diagnostic[], moves: Move[] }} WorkspaceAnalysis
 * @typedef {{
 *   getText: () => string, replaceText: (text: string) => void, caretLine: () => number,
 *   selection: () => { from: number, to: number }, goTo: (line: number) => void,
 *   diagnostics: () => Diagnostic[], analysis: () => WorkspaceAnalysis | null,
 *   onAnalysis: (cb: (a: WorkspaceAnalysis) => void) => () => void,
 *   machine: () => Machine, dialect: () => string, file: () => OpenFile,
 *   editor: ReturnType<typeof createGcodeEditor>, mn: unknown, t: (k: string, p?: object) => string,
 *   project: { id: string, name: string }
 * }} WorkspaceContext
 * @typedef {(panel: HTMLElement, ctx: WorkspaceContext) => { destroy?: () => void } | undefined} PanelMount
 */

/** A number in the person's language without grouping, as the form fields read it back. */
const plain = (/** @type {number} */ v) =>
  new Intl.NumberFormat(globalThis.mnI18n?.locale, {
    maximumFractionDigits: 3,
    useGrouping: false,
  }).format(v);

const DEBOUNCE = 300;
const SAVE_DELAY = 1500;
const MAX_ROWS = 300;
const CONFIRM_ERRORS = 5;
const TABS = /** @type {const} */ (['code', 'toolpath', 'diag', 'docs', 'ai']);
const IMPORT_ACCEPT = '.gcode,.nc,.ngc,.tap';

/** @type {Map<string, PanelMount>} */
const panels = new Map();

/**
 * Lets a later module fill a side tab (Task 11: the AI assistant in tab `ai`). The mount gets the
 * empty panel and the workspace context; it may return `{ destroy }`.
 * @param {'ai'} id @param {PanelMount} mount
 */
export function registerGcodePanel(id, mount) {
  panels.set(id, mount);
}

/** Docs index, loaded once per page. @type {Promise<{ index: import('../docs/search.js').Index, docs: import('../docs/search.js').Doc[] }> | null} */
let docsLoad = null;
function loadDocs() {
  docsLoad ??= fetch('/docs/index.json')
    .then((r) => {
      if (!r.ok) throw new Error('docs');
      return r.json();
    })
    .then((docs) => ({ docs, index: buildIndex(docs) }))
    .catch((e) => {
      docsLoad = null;
      throw e;
    });
  return docsLoad;
}

/**
 * @param {HTMLElement} root
 * @param {{ mn: any, store: any, project: { id: string, name: string, purpose?: string }, t: (k: string, p?: object) => string, settings: Record<string, any> }} ctx
 */
export function mountGcodeWorkspace(root, ctx) {
  const { store, project, t } = ctx;
  const lang = () => (globalThis.mnI18n?.lang === 'en' ? 'en' : 'de');
  let destroyed = false;

  // ------------------------------------------------------------------------------------------
  // State

  /** @type {Machine[]} */
  let custom = [];
  /** @type {Array<{ id: string, name: string, machineId: string|null, dialect: string, projectId: string }>} */
  let files = [];
  /** @type {OpenFile} */
  let file = { id: null, name: t('gcode.file.untitled'), machineId: defaultMachineId() };
  let edits = 0;
  let savedEdits = 0;
  /** @type {Promise<void> | null} */
  let saving = null;
  let saveTimer = 0;
  /** @type {'saved'|'pending'|'saving'|'error'} */
  let saveState = 'saved';
  /** @type {WorkspaceAnalysis | null} */
  let result = null;
  let seq = 0;
  let appliedSeq = 0;
  let timer = 0;
  /** @type {Array<() => void>} */
  let waiting = [];
  /** @type {Set<(a: WorkspaceAnalysis) => void>} */
  const listeners = new Set();
  /** @type {typeof TABS[number]} */
  let tab = 'toolpath';
  const phone = matchMedia('(max-width: 639px)');
  if (phone.matches) tab = 'code';

  function defaultMachineId() {
    const chosen = ctx.settings?.gcodeMachine;
    if (typeof chosen === 'string' && chosen) return chosen;
    return project.purpose === 'print' ? 'bambu-a2l' : 'lowrider-v4-fluidnc';
  }
  const allMachines = () => [...BUILTIN_MACHINES, ...custom];
  /** @returns {Machine} */
  const machine = () =>
    allMachines().find((m) => m.id === file.machineId) ??
    allMachines().find((m) => m.id === defaultMachineId()) ??
    BUILTIN_MACHINES[1];

  // ------------------------------------------------------------------------------------------
  // Layout

  root.replaceChildren();
  const wrap = el('div.cad-gc');
  root.append(wrap);

  const fileSel = el('select.cad-gc-file', { 'aria-label': t('gcode.file.label') });
  fileSel.addEventListener('change', () => openFile(fileSel.value));
  const machineSel = el('select.cad-gc-machine', { 'aria-label': t('gcode.machine.label') });
  machineSel.addEventListener('change', () => setMachine(machineSel.value));
  const dialectChip = el('span.mn-chip.mn-chip--plain.cad-gc-dialect');
  const saveChip = el('span.mn-chip.mn-chip--plain.cad-gc-save', { role: 'status' });
  const importInput = el('input', { type: 'file', accept: IMPORT_ACCEPT, hidden: true });
  importInput.addEventListener('change', () => {
    const f = importInput.files?.[0];
    importInput.value = '';
    if (f) importFile(f);
  });
  const btn = (iconName, key, onclick, cls = 'mn-btn') =>
    el(`button.${cls}`, { type: 'button', onclick }, icon(iconName, { size: 18 }), t(key));
  const iconBtn = (iconName, key, onclick) =>
    el(
      'button.mn-icon-btn',
      { type: 'button', 'aria-label': t(key), title: t(key), onclick },
      icon(iconName),
    );
  const moreBtn = iconBtn('more', 'gcode.file.more', (e) => {
    const r = /** @type {HTMLElement} */ (e.currentTarget).getBoundingClientRect();
    contextMenu(
      r.left,
      r.bottom + 4,
      [
        { label: t('gcode.file.rename'), icon: 'pencil', onClick: renameSheet },
        { label: t('gcode.file.delete'), icon: 'trash', danger: true, onClick: deleteSheet },
      ],
      moreBtn,
    );
  });
  const top = el(
    'div.cad-gc-top',
    {},
    el(
      'div.cad-gc-group',
      {},
      el('label.cad-gc-field', {}, el('span', {}, t('gcode.file.label')), fileSel),
      iconBtn('plus', 'gcode.file.new', () => newFile()),
      iconBtn('check', 'gcode.file.save', () => saveNow()),
      moreBtn,
    ),
    el(
      'div.cad-gc-group',
      {},
      el('label.cad-gc-field', {}, el('span', {}, t('gcode.machine.label')), machineSel),
      dialectChip,
      iconBtn('settings', 'gcode.machine.manage', () => machinesSheet()),
    ),
    el(
      'div.cad-gc-group.cad-gc-group--wrap',
      {},
      btn('import', 'gcode.import', () => importInput.click()),
      btn('export', 'gcode.export', () => exportProgram()),
      saveChip,
    ),
    importInput,
  );
  const notice = el('div.mn-banner.mn-banner--warn.cad-gc-notice', {
    role: 'status',
    hidden: true,
  });
  const loadError = el('div.mn-banner.mn-banner--bad.cad-gc-notice', {
    role: 'alert',
    hidden: true,
  });

  // Editor column
  const editorHost = el('div.cad-gc-editor');
  const pos = el('span.cad-gc-pos.mn-num');
  const busy = el('span.cad-gc-busy', { hidden: true }, t('gcode.analysing'));
  const stats = el('div.cad-gc-stats');
  const codeCol = el(
    'section.cad-gc-code',
    { id: 'cad-gc-panel-code', 'aria-label': t('gcode.tab.code') },
    editorHost,
    el('div.cad-gc-posbar', {}, pos, busy),
    stats,
  );

  // Tabs
  const tablist = el('div.mn-seg.cad-gc-tabs', {
    role: 'tablist',
    'aria-label': t('gcode.tabs'),
  });
  const diagCount = el('span.cad-gc-count');
  /** @type {Record<string, HTMLButtonElement>} */
  const tabBtns = {};
  /** @type {Record<string, HTMLElement>} */
  const tabPanels = {};
  for (const id of TABS) {
    const b = /** @type {HTMLButtonElement} */ (
      el(
        `button.cad-gc-tab${id === 'code' ? '.cad-gc-tab-code' : ''}`,
        {
          type: 'button',
          role: 'tab',
          id: `cad-gc-tab-${id}`,
          'aria-controls': `cad-gc-panel-${id}`,
          onclick: () => selectTab(id),
        },
        t(`gcode.tab.${id}`),
        id === 'diag' ? diagCount : null,
      )
    );
    tabBtns[id] = b;
    tablist.append(b);
    if (id !== 'code') {
      tabPanels[id] = el('div.cad-gc-panel', {
        role: 'tabpanel',
        id: `cad-gc-panel-${id}`,
        'aria-labelledby': `cad-gc-tab-${id}`,
        tabindex: '-1',
      });
    }
  }
  tablist.addEventListener('keydown', (e) => {
    const order = TABS.filter((id) => !(id === 'code' && !phone.matches));
    const i = order.indexOf(/** @type {any} */ (tab));
    let next = null;
    if (e.key === 'ArrowRight') next = order[(i + 1) % order.length];
    else if (e.key === 'ArrowLeft') next = order[(i - 1 + order.length) % order.length];
    else if (e.key === 'Home') next = order[0];
    else if (e.key === 'End') next = order[order.length - 1];
    if (!next) return;
    e.preventDefault();
    selectTab(next);
    tabBtns[next].focus();
  });
  const side = el('div.cad-gc-side', {}, ...Object.values(tabPanels));
  const body = el('div.cad-gc-body', {}, tablist, codeCol, side);
  wrap.append(top, notice, loadError, body);

  // ------------------------------------------------------------------------------------------
  // Editor, toolpath and the simulation slider

  const editor = createGcodeEditor(editorHost, {
    t,
    onChange: () => {
      edits++;
      scheduleSave();
      requestAnalysis();
      showPos();
    },
    onCaretLine: (n) => {
      toolpath.highlightLine(n);
      showPos();
    },
    onHelp: (word) => help(word),
  });

  const tpHost = el('div.cad-gc-tp');
  const scrub = /** @type {HTMLInputElement} */ (
    el('input.cad-gc-scrub', { type: 'range', min: '0', max: '0', value: '0', step: '1' })
  );
  const scrubOut = el('output.cad-gc-scrub-out.mn-num');
  const colourSel = el(
    'select',
    {},
    ...['type', 'feed', 'layer'].map((m) => el('option', { value: m }, t(`gcode.colour.${m}`))),
  );
  colourSel.addEventListener('change', () =>
    toolpath.setColourMode(/** @type {any} */ (colourSel.value)),
  );
  tabPanels.toolpath.append(
    tpHost,
    el(
      'div.cad-gc-sim',
      {},
      el('label.mn-field.cad-gc-scrub-field', {}, t('gcode.sim.label'), scrub),
      scrubOut,
      el('label.mn-field.cad-gc-colour', {}, t('gcode.colour.label'), colourSel),
    ),
  );
  const toolpath = createToolpathView(tpHost, {
    t,
    onPickLine: (n) => {
      if (phone.matches) selectTab('code');
      editor.goTo(n);
    },
  });
  scrub.addEventListener('input', () => {
    const n = Number(scrub.value);
    toolpath.setProgress(n);
    const moves = result?.moves ?? [];
    const full = n >= moves.length;
    editor.setActiveLine(full || n === 0 ? null : moves[n - 1].line);
    if (!full && n > 0) editor.reveal(moves[n - 1].line);
    showScrub();
  });
  function showScrub() {
    const total = result?.moves.length ?? 0;
    const n = Math.min(Number(scrub.value), total);
    scrubOut.textContent =
      total === 0
        ? ''
        : t('gcode.sim.position', {
            n,
            total,
            line: n > 0 ? (result?.moves[n - 1].line ?? 0) : 0,
          });
  }

  function showPos() {
    pos.textContent = t('gcode.position', { line: editor.caretLine(), total: editor.lineCount() });
  }

  // ------------------------------------------------------------------------------------------
  // Diagnostics panel

  const diagSummary = el('p.cad-gc-diag-summary', { role: 'status' });
  const diagList = el('div.mn-list.cad-gc-diags');
  const diagMore = el('p.mn-hint', { hidden: true });
  tabPanels.diag.append(diagSummary, diagList, diagMore);
  const message = (/** @type {Diagnostic} */ d) => t(`lint.${d.code}`, d.params);

  function renderDiagnostics() {
    const ds = result?.diagnostics ?? [];
    const count = (s) => ds.filter((d) => d.severity === s).length;
    const errors = count('error');
    const warnings = count('warning');
    diagCount.textContent = ds.length ? String(ds.length) : '';
    diagCount.hidden = !ds.length;
    diagList.replaceChildren();
    if (!ds.length) {
      diagSummary.textContent = '';
      diagList.append(
        el(
          'div.mn-empty',
          {},
          el('h3', {}, t('gcode.diag.none')),
          el('p', {}, t('gcode.diag.noneText')),
        ),
      );
      diagMore.hidden = true;
      return;
    }
    diagSummary.textContent = t('gcode.diag.summary', {
      errors,
      warnings,
      infos: ds.length - errors - warnings,
    });
    for (const d of ds.slice(0, MAX_ROWS)) {
      diagList.append(
        el(
          `button.mn-row.cad-gc-diag.cad-gc-diag--${d.severity}`,
          {
            type: 'button',
            onclick: () => {
              if (phone.matches) selectTab('code');
              editor.goTo(d.line);
            },
          },
          el(
            'span.cad-gc-sev',
            { 'aria-hidden': 'true' },
            { error: 'E', warning: 'W', info: 'i' }[d.severity],
          ),
          el(
            'span',
            {},
            el(
              'span.mn-row-title',
              {},
              `${t(`gcode.editor.severity.${d.severity}`)}: ${message(d)}`,
            ),
            el('span.mn-row-sub', {}, t('gcode.diag.line', { line: d.line })),
          ),
        ),
      );
    }
    diagMore.hidden = ds.length <= MAX_ROWS;
    diagMore.textContent = t('gcode.diag.more', { n: ds.length - MAX_ROWS });
  }

  // ------------------------------------------------------------------------------------------
  // Docs panel

  const docsInput = /** @type {HTMLInputElement} */ (
    el('input', { type: 'search', autocomplete: 'off', placeholder: t('gcode.docs.placeholder') })
  );
  const docsOut = el('div.cad-gc-docs-out', { 'aria-live': 'polite' });
  tabPanels.docs.append(el('label.mn-field', {}, t('gcode.docs.search'), docsInput), docsOut);
  let docsTimer = 0;
  docsInput.addEventListener('input', () => {
    clearTimeout(docsTimer);
    docsTimer = setTimeout(() => runSearch(docsInput.value), 150);
  });
  docsInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(docsTimer);
      runSearch(docsInput.value);
    }
  });

  function docsIntro() {
    docsOut.replaceChildren(el('p.mn-hint', {}, t('gcode.docs.intro')));
  }
  docsIntro();

  function docsFailed(retry) {
    docsOut.replaceChildren(
      el('p.mn-error', { role: 'alert' }, t('gcode.docs.loadError')),
      el('button.mn-btn', { type: 'button', onclick: retry }, t('common.retry')),
    );
  }

  async function runSearch(q) {
    if (!q.trim()) return docsIntro();
    let d;
    try {
      d = await loadDocs();
    } catch {
      return docsFailed(() => runSearch(q));
    }
    if (destroyed || docsInput.value !== q) return;
    let hits = search(d.index, q, { lang: lang() });
    if (!hits.length) hits = search(d.index, q, { lang: lang() === 'de' ? 'en' : 'de' });
    if (!hits.length) {
      docsOut.replaceChildren(
        el(
          'div.mn-empty',
          {},
          el('h3', {}, t('gcode.docs.noHits')),
          el('p', {}, t('gcode.docs.noHitsText')),
        ),
      );
      return;
    }
    const list = el('div.mn-list');
    for (const h of hits) {
      list.append(
        el(
          'button.mn-row.cad-gc-hit',
          { type: 'button', dataset: { doc: h.id }, onclick: () => openArticle(h.id, q) },
          el(
            'span',
            {},
            el('span.mn-row-title', {}, h.title),
            el('span.mn-row-sub', {}, h.snippet),
          ),
        ),
      );
    }
    docsOut.replaceChildren(list);
  }

  /** @param {string} id @param {string} [backTo] query to return to */
  async function openArticle(id, backTo) {
    let d;
    try {
      d = await loadDocs();
    } catch {
      return docsFailed(() => openArticle(id, backTo));
    }
    if (destroyed) return;
    const doc =
      d.docs.find((x) => x.id === id && x.lang === lang()) ?? d.docs.find((x) => x.id === id);
    if (!doc) return runSearch(id);
    const ids = new Set(d.docs.map((x) => x.id));
    const heading = el('h3', { tabindex: '-1' }, doc.title);
    docsOut.replaceChildren(
      el(
        'article.cad-gc-article',
        {},
        el(
          'button.mn-btn.mn-btn--ghost',
          {
            type: 'button',
            onclick: () => (backTo ? runSearch(backTo) : docsIntro()),
          },
          t(backTo ? 'gcode.docs.back' : 'gcode.docs.backIntro'),
        ),
        heading,
        doc.status === 'unverified'
          ? el('p.mn-chip.mn-chip--warn', {}, t('gcode.docs.unverified'))
          : null,
        renderArticle(doc.body, { ids, open: (x) => openArticle(x, backTo) }),
      ),
    );
    heading.focus({ preventScroll: true });
  }

  /** F1 / Ctrl+Space in the editor: the word's article, or a search for it. @param {string} word */
  function help(word) {
    selectTab('docs');
    const cmd = getDialect(machine().dialect).commands[word];
    docsInput.value = word;
    if (cmd?.doc) openArticle(cmd.doc, word);
    else runSearch(word);
  }

  // ------------------------------------------------------------------------------------------
  // AI panel (Task 11 mounts here through registerGcodePanel('ai', …))

  /** @type {WorkspaceContext} */
  const context = {
    getText: () => editor.getText(),
    replaceText: (text) => editor.replaceText(text),
    caretLine: () => editor.caretLine(),
    selection: () => editor.selection(),
    goTo: (line) => editor.goTo(line),
    diagnostics: () => result?.diagnostics ?? [],
    analysis: () => result,
    onAnalysis: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    machine,
    dialect: () => machine().dialect,
    file: () => ({ ...file }),
    editor,
    mn: ctx.mn,
    t,
    project,
  };
  /** @type {{ destroy?: () => void } | undefined} */
  let aiHandle;
  const aiMount = panels.get('ai');
  if (aiMount) aiHandle = aiMount(tabPanels.ai, context) ?? undefined;
  else
    tabPanels.ai.append(
      el(
        'div.mn-empty',
        {},
        el('span.mn-empty-icon', {}, icon('ai')),
        el('h3', {}, t('gcode.ai.title')),
        el('p', {}, t('gcode.ai.soon')),
      ),
    );

  // ------------------------------------------------------------------------------------------
  // Tabs

  /** @param {typeof TABS[number]} id */
  function selectTab(id) {
    if (id === 'code' && !phone.matches) id = 'toolpath';
    tab = id;
    wrap.dataset.tab = id;
    for (const k of TABS) {
      const on = k === id;
      tabBtns[k].setAttribute('aria-selected', String(on));
      tabBtns[k].tabIndex = on ? 0 : -1;
      if (tabPanels[k]) tabPanels[k].hidden = !on;
    }
  }
  const onPhone = () => selectTab(phone.matches ? tab : tab === 'code' ? 'toolpath' : tab);
  phone.addEventListener('change', onPhone);
  selectTab(tab);

  // ------------------------------------------------------------------------------------------
  // Analysis in the worker

  /** @type {Worker | null} */
  let worker = null;
  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || d.id !== seq) return; // an answer to a request that was already replaced
      if (d.ok) apply(d.id, d.result);
      else failed(d.id);
    });
    worker.addEventListener('error', () => {
      worker?.terminate();
      worker = null;
      run(); // the same request again, on the page
    });
  } catch {
    worker = null;
  }

  function requestAnalysis(delay = DEBOUNCE) {
    clearTimeout(timer);
    busy.hidden = false;
    timer = setTimeout(run, delay);
  }

  function run() {
    clearTimeout(timer);
    timer = 0;
    if (destroyed) return;
    const id = ++seq;
    const text = editor.getText();
    const m = machine();
    if (worker) {
      worker.postMessage({ id, text, machine: m });
      return;
    }
    // No worker: the same module on the page, after this frame.
    import('./analysis.js').then(({ analyzeProgram }) =>
      setTimeout(() => {
        if (destroyed || id !== seq) return;
        try {
          apply(id, analyzeProgram(text, m));
        } catch {
          failed(id);
        }
      }, 0),
    );
  }

  /** @param {number} id @param {ProgramAnalysis} r */
  function apply(id, r) {
    if (destroyed || id !== seq) return;
    appliedSeq = id;
    busy.hidden = true;
    result = {
      stats: r.stats,
      bbox: r.bbox,
      truncated: r.truncated,
      diagnostics: r.diagnostics,
      moves: unpackMoves(r.packed),
    };
    editor.setDiagnostics(result.diagnostics);
    editor.setActiveLine(null);
    toolpath.setMoves(result.moves, result.bbox, machine());
    toolpath.highlightLine(editor.caretLine());
    scrub.max = String(result.moves.length);
    scrub.value = String(result.moves.length);
    scrub.disabled = result.moves.length === 0;
    showScrub();
    renderDiagnostics();
    renderStats();
    notice.hidden = !result.truncated;
    notice.textContent = result.truncated
      ? t('gcode.truncated', { max: result.stats.moveCount })
      : '';
    const done = waiting;
    waiting = [];
    for (const f of done) f();
    for (const cb of listeners) cb(result);
  }

  /** @param {number} id */
  function failed(id) {
    if (id !== seq) return;
    appliedSeq = id;
    busy.hidden = true;
    notice.hidden = false;
    notice.textContent = t('gcode.analysisError');
    const done = waiting;
    waiting = [];
    for (const f of done) f();
  }

  /** Resolves once the analysis belongs to the current text. */
  function current() {
    if (!timer && appliedSeq === seq) return Promise.resolve();
    const p = new Promise((resolve) => waiting.push(() => resolve(undefined)));
    if (timer) run();
    return p;
  }

  // ------------------------------------------------------------------------------------------
  // Stats

  /** @param {number} sec */
  function duration(sec) {
    const s = Math.max(0, Math.round(sec));
    if (s >= 3600)
      return t('gcode.dur.h', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
    if (s >= 60) return t('gcode.dur.m', { m: Math.floor(s / 60), s: s % 60 });
    return t('gcode.dur.s', { s });
  }
  const mm = (v) => Math.round(v * 10) / 10;

  function renderStats() {
    stats.replaceChildren();
    if (!result?.moves.length) {
      stats.append(el('span.cad-gc-stat', {}, t('gcode.stats.empty')));
      return;
    }
    const s = result.stats;
    const fdm = machine().kind === 'fdm';
    const item = (text) => el('span.cad-gc-stat.mn-num', {}, text);
    stats.append(item(t('gcode.stats.time', { time: duration(s.timeSec) })));
    stats.append(item(t('gcode.stats.path', { mm: mm(s.pathMm) })));
    if (result.bbox) {
      const [x, y, z] = [0, 1, 2].map((i) => mm(result.bbox.max[i] - result.bbox.min[i]));
      stats.append(item(t('gcode.stats.extents', { x, y, z })));
    }
    stats.append(
      item(
        fdm
          ? t('gcode.stats.filament', { mm: mm(s.extrudedMm) })
          : t('gcode.stats.cut', { mm: mm(s.cutMm) }),
      ),
    );
    if (fdm && s.layers) stats.append(item(t('gcode.stats.layers', { n: s.layers })));
    stats.append(item(t('gcode.stats.moves', { n: s.moveCount })));
  }

  // ------------------------------------------------------------------------------------------
  // Machines

  function renderMachines() {
    machineSel.replaceChildren(
      el(
        'optgroup',
        { label: t('gcode.machine.builtin') },
        ...BUILTIN_MACHINES.map((m) => el('option', { value: m.id }, m.name)),
      ),
      custom.length
        ? el(
            'optgroup',
            { label: t('gcode.machine.custom') },
            ...custom.map((m) => el('option', { value: m.id }, m.name)),
          )
        : null,
    );
    const m = machine();
    machineSel.value = m.id;
    dialectChip.textContent = t(`gcode.dialect.${m.dialect}`);
    editor.setDialect(m.dialect);
  }

  /** @param {string} id */
  function setMachine(id) {
    if (id === file.machineId) return;
    file.machineId = id;
    renderMachines();
    edits++;
    scheduleSave();
    requestAnalysis(0);
  }

  async function loadMachines() {
    try {
      custom = await store.listMachines();
    } catch {
      custom = [];
    }
    if (!destroyed) renderMachines();
  }

  function machinesSheet() {
    const list = el('div.mn-list');
    for (const m of BUILTIN_MACHINES)
      list.append(
        el(
          'div.mn-row.mn-row--text',
          {},
          el(
            'span',
            {},
            el('span.mn-row-title', {}, m.name),
            el(
              'span.mn-row-sub',
              {},
              `${t(`gcode.dialect.${m.dialect}`)} · ${t('gcode.machine.builtinTag')}`,
            ),
          ),
          el(
            'span.mn-row-side',
            {},
            el(
              'button.mn-btn',
              {
                type: 'button',
                onclick: () =>
                  machineForm({
                    ...m,
                    id: '',
                    name: t('gcode.machine.copyName', { name: m.name }),
                  }),
              },
              t('gcode.machine.copy'),
            ),
          ),
        ),
      );
    for (const m of custom)
      list.append(
        el(
          'div.mn-row.mn-row--text',
          {},
          el(
            'span',
            {},
            el('span.mn-row-title', {}, m.name),
            el('span.mn-row-sub', {}, t(`gcode.dialect.${m.dialect}`)),
          ),
          el(
            'span.mn-row-side',
            {},
            el(
              'button.mn-btn',
              { type: 'button', onclick: () => machineForm(m) },
              t('common.edit'),
            ),
            el(
              'button.mn-icon-btn',
              {
                type: 'button',
                'aria-label': t('gcode.machine.deleteNamed', { name: m.name }),
                title: t('common.delete'),
                onclick: () => deleteMachine(m),
              },
              icon('trash'),
            ),
          ),
        ),
      );
    const add = el(
      'button.mn-btn.mn-btn--primary',
      { type: 'button', onclick: () => machineForm(null) },
      t('gcode.machine.new'),
    );
    sheet(
      'gcode.machine.title',
      el('div', {}, el('p.mn-hint', {}, t('gcode.machine.hint')), list),
      add,
      true,
    );
  }

  /** @param {Machine} m */
  function deleteMachine(m) {
    const go = el(
      'button.mn-btn.mn-btn--danger',
      {
        type: 'button',
        onclick: async () => {
          try {
            await store.deleteMachine(m.id);
          } catch {
            window.mnui.toast(t('common.saveError'));
            return;
          }
          await loadMachines();
          requestAnalysis(0);
          machinesSheet();
        },
      },
      t('common.delete'),
    );
    sheet(
      'gcode.machine.deleteTitle',
      el('p', {}, t('gcode.machine.deleteText', { name: m.name })),
      go,
    );
  }

  /** @param {Machine | null} base */
  function machineForm(base) {
    const start = base ?? normaliseMachine({ ...machine(), id: '', name: '' });
    const err = el('p.mn-error', { role: 'alert', hidden: true });
    const name = el('input', {
      type: 'text',
      maxlength: '80',
      required: true,
      value: base?.name ?? '',
    });
    const dialect = el(
      'select',
      {},
      ...DIALECT_IDS.map((d) =>
        el('option', { value: d, selected: d === start.dialect }, t(`gcode.dialect.${d}`)),
      ),
    );
    /** @type {Record<string, HTMLInputElement>} */
    const f = {};
    const num = (key, label, value) => {
      f[key] = /** @type {HTMLInputElement} */ (
        el('input', {
          type: 'text',
          inputmode: 'decimal',
          // No thousands separator: readNumber would take "24.000" for 24.
          value: typeof value === 'number' ? plain(value) : '',
        })
      );
      return el('label.mn-field', {}, label, f[key]);
    };
    const axes = ['X', 'Y', 'Z'];
    const work = el(
      'fieldset.cad-fieldset',
      {},
      el('legend', {}, t('gcode.machine.work')),
      el(
        'div.cad-fields--3.mn-grid-2',
        {},
        ...axes.map((a, i) =>
          num(`min${a}`, t('gcode.machine.min', { axis: a }), start.work.min[i]),
        ),
      ),
      el(
        'div.cad-fields--3.mn-grid-2',
        {},
        ...axes.map((a, i) =>
          num(`max${a}`, t('gcode.machine.max', { axis: a }), start.work.max[i]),
        ),
      ),
    );
    const feeds = el(
      'fieldset.cad-fieldset',
      {},
      el('legend', {}, t('gcode.machine.feeds')),
      el(
        'div.mn-grid-2',
        {},
        num('feedX', t('gcode.machine.feedAxis', { axis: 'X' }), start.maxFeed.x),
        num('feedY', t('gcode.machine.feedAxis', { axis: 'Y' }), start.maxFeed.y),
        num('feedZ', t('gcode.machine.feedAxis', { axis: 'Z' }), start.maxFeed.z),
        num('rapid', t('gcode.machine.rapid'), start.maxFeed.rapid),
      ),
      el(
        'div.mn-grid-2',
        {},
        num('accel', t('gcode.machine.accel'), start.accel),
        el(
          'div',
          { dataset: { only: 'fdm' } },
          num('feedE', t('gcode.machine.feedE'), start.maxFeed.e ?? 3000),
        ),
      ),
    );
    const spindle = el(
      'fieldset.cad-fieldset',
      { dataset: { only: 'cnc' } },
      el('legend', {}, t('gcode.machine.spindle')),
      el(
        'div.mn-grid-2',
        {},
        num('spMin', t('gcode.machine.spindleMin'), start.spindle?.min ?? 0),
        num('spMax', t('gcode.machine.spindleMax'), start.spindle?.max ?? 24000),
      ),
    );
    const requires = el('input', { type: 'checkbox', checked: start.requiresSpindle });
    spindle.append(
      el('div.mn-checks', {}, el('label', {}, requires, t('gcode.machine.requiresSpindle'))),
    );
    const headBoxes = HEAD_IDS.map((h) =>
      el('input', { type: 'checkbox', value: h, checked: start.heads.includes(h) }),
    );
    const heads = el(
      'fieldset.cad-fieldset',
      { dataset: { only: 'cnc' } },
      el('legend', {}, t('gcode.machine.heads')),
      el(
        'div.mn-checks.cad-gc-heads',
        {},
        ...headBoxes.map((b, i) => el('label', {}, b, t(`gcode.head.${HEAD_IDS[i]}`))),
      ),
    );
    const eolSel = el(
      'select',
      {},
      el('option', { value: 'lf', selected: start.lineEnding !== 'crlf' }, t('gcode.machine.lf')),
      el(
        'option',
        { value: 'crlf', selected: start.lineEnding === 'crlf' },
        t('gcode.machine.crlf'),
      ),
    );
    const yamlInput = el('input', { type: 'file', accept: '.yaml,.yml,text/yaml', hidden: true });
    const yamlNote = el('p.mn-hint', { role: 'status' });
    yamlInput.addEventListener('change', async () => {
      const fileIn = yamlInput.files?.[0];
      yamlInput.value = '';
      if (!fileIn) return;
      const parsed = parseFluidNcYaml(await fileIn.text());
      let n = 0;
      const set = (k, v) => {
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
          f[k].value = String(v);
          n++;
        }
      };
      for (const [i, a] of axes.entries()) set(`max${a}`, parsed.work?.max[i]);
      set('feedX', parsed.maxFeed?.x);
      set('feedY', parsed.maxFeed?.y);
      set('feedZ', parsed.maxFeed?.z);
      set('accel', parsed.accel);
      if (n) dialect.value = 'fluidnc';
      showKind();
      yamlNote.textContent = n ? t('gcode.machine.yamlDone', { n }) : t('gcode.machine.yamlNone');
    });
    const kindOf = () => getDialect(dialect.value).kind;
    const showKind = () => {
      for (const node of form.querySelectorAll('[data-only]')) {
        const box = /** @type {HTMLElement} */ (node);
        box.hidden = box.dataset.only !== kindOf();
      }
    };
    dialect.addEventListener('change', showKind);
    const form = el(
      'form.mn-form',
      { novalidate: true },
      el('label.mn-field', {}, t('gcode.machine.name'), name),
      el('label.mn-field', {}, t('gcode.machine.dialect'), dialect),
      el(
        'div.cad-gc-yaml',
        {},
        el(
          'button.mn-btn',
          { type: 'button', onclick: () => yamlInput.click() },
          icon('import', { size: 18 }),
          t('gcode.machine.yaml'),
        ),
        yamlInput,
        yamlNote,
      ),
      work,
      feeds,
      spindle,
      heads,
      el('label.mn-field', {}, t('gcode.machine.lineEnding'), eolSel),
      err,
    );
    showKind();
    const save = el('button.mn-btn.mn-btn--primary', { type: 'button' }, t('common.save'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fail = (key, input) => {
        err.hidden = false;
        err.textContent = t(key);
        input?.setAttribute('aria-invalid', 'true');
        input?.focus();
      };
      for (const input of form.querySelectorAll('[aria-invalid]'))
        input.removeAttribute('aria-invalid');
      if (!name.value.trim()) return fail('gcode.machine.nameError', name);
      /** @type {Record<string, number>} */
      const v = {};
      for (const [k, input] of Object.entries(f)) {
        if (input.closest('[hidden]')) continue;
        const x = readNumber(input.value);
        const signed = k.startsWith('min') || k.startsWith('max');
        if (x === null || (!signed && x < 0)) return fail('gcode.machine.numberError', input);
        v[k] = x;
      }
      if (axes.some((a) => v[`max${a}`] <= v[`min${a}`]))
        return fail('gcode.machine.workError', f.maxX);
      const fdm = kindOf() === 'fdm';
      if (!fdm && v.spMax < v.spMin) return fail('gcode.machine.spindleError', f.spMax);
      let saved;
      save.disabled = true;
      try {
        saved = await store.saveMachine({
          id: base?.id || undefined,
          name: name.value.trim(),
          dialect: dialect.value,
          work: { min: [v.minX, v.minY, v.minZ], max: [v.maxX, v.maxY, v.maxZ] },
          maxFeed: {
            x: v.feedX,
            y: v.feedY,
            z: v.feedZ,
            rapid: v.rapid,
            ...(fdm ? { e: v.feedE } : {}),
          },
          accel: v.accel,
          spindle: fdm ? null : { min: v.spMin, max: v.spMax },
          requiresSpindle: fdm ? false : requires.checked,
          heads: fdm ? [] : headBoxes.filter((b) => b.checked).map((b) => b.value),
          cAxisLimit: base?.cAxisLimit,
          startBlock: base?.startBlock ?? '',
          endBlock: base?.endBlock ?? '',
          lineEnding: eolSel.value,
        });
      } catch {
        save.disabled = false;
        return fail('common.saveError', null);
      }
      await loadMachines();
      // saveMachine may give the machine a new id (a copy of a built-in): use the one it returned.
      window.mnui.sheet.close();
      window.mnui.toast(t('gcode.machine.saved'));
      if (!base?.id || base.id === file.machineId) {
        file.machineId = '';
        setMachine(saved.id);
      } else requestAnalysis(0);
    });
    const node = el(
      'div',
      {},
      el(
        'div.mn-sheet-bar',
        {},
        el(
          'button.mn-btn.mn-btn--ghost',
          { type: 'button', 'data-mn-close': '' },
          t('common.cancel'),
        ),
        el('h2', {}, t(base?.id ? 'gcode.machine.editTitle' : 'gcode.machine.newTitle')),
        el('span'),
      ),
      el('div.mn-sheet-body', {}, form),
      el('div.mn-sheet-foot', {}, el('span.mn-grow'), save),
    );
    save.addEventListener('click', () => form.requestSubmit());
    window.mnui.sheet.open(node, { tall: true, modal: true });
    name.focus();
  }

  // ------------------------------------------------------------------------------------------
  // Files

  function renderFiles() {
    fileSel.replaceChildren(
      ...(file.id === null
        ? [el('option', { value: '' }, t('gcode.file.draft', { name: file.name }))]
        : []),
      ...files.map((f) => el('option', { value: f.id }, f.name)),
    );
    fileSel.value = file.id ?? '';
  }

  function setSaveState(s) {
    saveState = s;
    saveChip.textContent = t(`gcode.save.${s}`);
    saveChip.className = `mn-chip cad-gc-save ${s === 'error' ? 'mn-chip--bad' : 'mn-chip--plain'}`;
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    setSaveState('pending');
    saveTimer = setTimeout(() => save(), SAVE_DELAY);
  }

  /** Saves the open program when it changed since the last save. */
  async function save() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    while (saving) await saving;
    if (edits === savedEdits) {
      if (saveState !== 'error') setSaveState('saved');
      return;
    }
    // A new program with no text is not worth a file yet.
    const text = editor.getText();
    if (file.id === null && !text) {
      savedEdits = edits;
      setSaveState('saved');
      return;
    }
    const at = edits;
    const target = file;
    setSaveState('saving');
    saving = (async () => {
      try {
        const saved = await store.saveGcode({
          id: target.id ?? undefined,
          projectId: project.id,
          name: target.name,
          machineId: target.machineId,
          dialect: machine().dialect,
          text,
        });
        if (target === file) {
          savedEdits = at;
          if (file.id === null) file.id = saved.id;
        }
        const i = files.findIndex((x) => x.id === saved.id);
        if (i >= 0) files[i] = saved;
        else files.unshift(saved);
        if (!destroyed) renderFiles();
        setSaveState(edits === savedEdits ? 'saved' : 'pending');
      } catch {
        setSaveState('error');
      }
    })();
    await saving;
    saving = null;
    if (!destroyed && edits !== savedEdits && saveState !== 'error') scheduleSave();
  }

  async function saveNow() {
    await save();
    if (saveState === 'saved') window.mnui.toast(t('gcode.save.done'));
    else if (saveState === 'error') window.mnui.toast(t('common.saveError'));
  }

  /** Opens a program in the editor without saving it. @param {OpenFile} f @param {string} text */
  function show(f, text) {
    file = f;
    edits = 0;
    savedEdits = 0;
    loadError.hidden = true;
    renderFiles();
    renderMachines();
    editor.setText(text);
    showPos();
    setSaveState('saved');
    requestAnalysis(0);
  }

  /** @param {string} id */
  async function openFile(id) {
    if (!id || id === file.id) return;
    await save();
    const f = files.find((x) => x.id === id);
    if (!f) return;
    fileSel.disabled = true;
    let text;
    try {
      text = await store.loadGcodeText(f);
    } catch {
      fileSel.disabled = false;
      fileSel.value = file.id ?? '';
      loadError.hidden = false;
      loadError.replaceChildren(
        el('span', {}, t('gcode.file.loadError', { name: f.name })),
        el('button.mn-btn', { type: 'button', onclick: () => openFile(id) }, t('common.retry')),
      );
      return;
    }
    fileSel.disabled = false;
    if (destroyed) return;
    show({ id: f.id, name: f.name, machineId: f.machineId ?? defaultMachineId() }, text);
  }

  function untitledName() {
    const names = new Set(files.map((f) => f.name));
    for (let i = 1; ; i++) {
      const n = t('gcode.file.untitledN', { n: i });
      if (!names.has(n)) return n;
    }
  }

  async function newFile() {
    await save();
    show({ id: null, name: untitledName(), machineId: file.machineId || defaultMachineId() }, '');
    editor.focus();
  }

  /** Opens text as a new file and saves it at once. @param {string} text @param {string} name */
  async function openText(text, name) {
    await save();
    show(
      {
        id: null,
        name: name.slice(0, 120) || untitledName(),
        machineId: file.machineId || defaultMachineId(),
      },
      text,
    );
    edits = 1;
    await save();
  }

  /** @param {File} f */
  async function importFile(f) {
    let text;
    try {
      // UTF-8; a byte order mark is dropped, everything else stays as it is.
      text = new TextDecoder('utf-8').decode(await f.arrayBuffer());
    } catch {
      window.mnui.toast(t('gcode.importError'));
      return;
    }
    const name = f.name.replace(/\.(gcode|nc|ngc|tap)$/i, '') || untitledName();
    await openText(text, name);
    window.mnui.toast(t('gcode.imported', { name }));
  }

  function renameSheet() {
    const input = el('input', { type: 'text', maxlength: '120', required: true, value: file.name });
    const err = el('p.mn-error', { role: 'alert', hidden: true });
    const form = el(
      'form.mn-form',
      { novalidate: true },
      el('label.mn-field', {}, t('gcode.file.name'), input),
      err,
    );
    const go = el('button.mn-btn.mn-btn--primary', { type: 'button' }, t('common.save'));
    const submit = async () => {
      const name = input.value.trim();
      if (!name) {
        err.hidden = false;
        err.textContent = t('gcode.file.nameError');
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        return;
      }
      window.mnui.sheet.close();
      if (name === file.name) return;
      file.name = name;
      edits++;
      renderFiles();
      await save();
    };
    go.addEventListener('click', submit);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      submit();
    });
    sheet('gcode.file.renameTitle', form, go);
    input.focus();
    input.select();
  }

  function deleteSheet() {
    const go = el(
      'button.mn-btn.mn-btn--danger',
      {
        type: 'button',
        onclick: async () => {
          clearTimeout(saveTimer);
          if (saving) await saving;
          window.mnui.sheet.close();
          if (file.id) {
            try {
              await store.deleteGcode(file.id);
            } catch {
              window.mnui.toast(t('common.saveError'));
              return;
            }
            files = files.filter((x) => x.id !== file.id);
          }
          window.mnui.toast(t('gcode.file.deleted', { name: file.name }));
          savedEdits = edits;
          if (files.length) {
            file = { id: null, name: '', machineId: file.machineId };
            await openFile(files[0].id);
          } else show({ id: null, name: untitledName(), machineId: file.machineId }, '');
        },
      },
      t('common.delete'),
    );
    sheet(
      'gcode.file.deleteTitle',
      el('p', {}, t('gcode.file.deleteText', { name: file.name })),
      go,
    );
  }

  // ------------------------------------------------------------------------------------------
  // Export

  async function exportProgram() {
    await current();
    const errors = (result?.diagnostics ?? []).filter((d) => d.severity === 'error');
    if (!errors.length) return writeExport();
    const go = el(
      'button.mn-btn.mn-btn--danger',
      {
        type: 'button',
        onclick: () => {
          window.mnui.sheet.close();
          writeExport();
        },
      },
      t('gcode.exportAnyway'),
    );
    sheet(
      'gcode.exportConfirmTitle',
      el(
        'div',
        {},
        el('p', {}, t('gcode.exportConfirmText', { n: errors.length })),
        el(
          'ul.cad-gc-errlist',
          {},
          ...errors
            .slice(0, CONFIRM_ERRORS)
            .map((d) => el('li', {}, `${t('gcode.diag.line', { line: d.line })}: ${message(d)}`)),
        ),
      ),
      go,
    );
  }

  function writeExport() {
    const { bytes, filename, mime } = prepareExport(editor.getText(), machine(), file.name);
    download(new Blob([bytes], { type: mime }), filename);
    window.mnui.toast(t('export.done', { file: filename }));
  }

  // ------------------------------------------------------------------------------------------
  // Sheets

  /** @param {string} titleKey @param {Node} content @param {Node | null} foot @param {boolean} [tall] */
  function sheet(titleKey, content, foot, tall = false) {
    const node = el(
      'div',
      {},
      el(
        'div.mn-sheet-bar',
        {},
        el(
          'button.mn-btn.mn-btn--ghost',
          { type: 'button', 'data-mn-close': '' },
          t('common.cancel'),
        ),
        el('h2', {}, t(titleKey)),
        el('span'),
      ),
      el('div.mn-sheet-body', {}, content),
      foot ? el('div.mn-sheet-foot', {}, el('span.mn-grow'), foot) : null,
    );
    return window.mnui.sheet.open(node, { tall });
  }

  // ------------------------------------------------------------------------------------------
  // Start

  setSaveState('saved');
  renderMachines();
  renderFiles();
  showPos();
  renderStats();
  renderDiagnostics();
  requestAnalysis(0);
  loadMachines();
  (async () => {
    try {
      files = await store.listGcode(project.id);
    } catch {
      files = [];
      loadError.hidden = false;
      loadError.replaceChildren(el('span', {}, t('gcode.file.listError')));
    }
    if (destroyed) return;
    // The newest file opens; nothing typed yet is lost to it.
    if (files.length && edits === 0) {
      file = { id: null, name: '', machineId: file.machineId };
      await openFile(files[0].id);
    } else renderFiles();
  })();

  return {
    /** Context for panels (the AI assistant) and tests. */
    context,
    openText,
    /** Saves pending changes. */
    flush: () => save(),
    /** Re-measures after the workspace became visible. */
    shown() {
      editor.reveal(editor.caretLine());
    },
    destroy() {
      if (destroyed) return;
      const pending = edits !== savedEdits ? save() : null;
      destroyed = true;
      clearTimeout(timer);
      clearTimeout(docsTimer);
      phone.removeEventListener('change', onPhone);
      worker?.terminate();
      worker = null;
      listeners.clear();
      aiHandle?.destroy?.();
      editor.destroy();
      toolpath.destroy();
      root.replaceChildren();
      return pending ?? undefined;
    },
  };
}
