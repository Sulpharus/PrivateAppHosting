// The G-code workspace, mounted as the editor's third mode `gcode`: a top bar (file, machine,
// import, export), the virtualised editor on the left and tabs on the right (toolpath with a
// simulation slider, diagnostics, docs, AI). On phones (<640 px) the code is one more tab.
//
// Analysis and lint run in js/gcode/worker.js, 300 ms after the last change; every request has a
// number and answers to older requests are dropped. Files autosave to `gcode_files` + mn.files.

import { contextMenu, download, el, icon } from '../ui.js';
import { unpackMoves } from './analysis.js';
import { getDialect } from './dialects.js';
import { createDocsPanel } from './docs-panel.js';
import { keepDraft, leftoverDraft, takeDraft } from './drafts.js';
import { createGcodeEditor } from './editor.js';
import { decodeGcodeBytes, prepareExport } from './export.js';
import { openMachinesSheet } from './machine-form.js';
import { BUILTIN_MACHINES } from './machines.js';
import { openSheet } from './sheet.js';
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
 *   project: { id: string, name: string }, store: any, lang: () => 'de'|'en', openDoc: (id: string) => void
 * }} WorkspaceContext
 * @typedef {(panel: HTMLElement, ctx: WorkspaceContext) => { destroy?: () => void } | undefined} PanelMount
 */

const DEBOUNCE = 300;
const SAVE_DELAY = 1500;
const MAX_ROWS = 300;
const CONFIRM_ERRORS = 5;
const TABS = /** @type {const} */ (['code', 'toolpath', 'diag', 'docs', 'ai']);
const IMPORT_ACCEPT = '.gcode,.nc,.ngc,.tap';
const FALLBACK_MACHINE = 'lowrider-v4-fluidnc';
/** Export waits at most this long for the analysis of the current text. */
const EXPORT_WAIT = 5000;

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
  let lastFailed = false;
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
  const byId = (/** @type {string} */ id) =>
    [...BUILTIN_MACHINES, ...custom].find((m) => m.id === id);
  /**
   * The file's machine; when it is gone, the default, else the Lowrider (by id, not position).
   * @returns {Machine}
   */
  const machine = () =>
    byId(file.machineId) ??
    byId(defaultMachineId()) ??
    byId(FALLBACK_MACHINE) ??
    BUILTIN_MACHINES[0];
  let machinesLoaded = false;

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
  const manageBtn = iconBtn('settings', 'gcode.machine.manage', () => machinesSheet());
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
      manageBtn,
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
  const machineNotice = el('div.mn-banner.mn-banner--warn.cad-gc-notice', {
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
  wrap.append(top, notice, machineNotice, loadError, body);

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

  const docs = createDocsPanel(tabPanels.docs, { t, lang });

  /** F1 / Ctrl+Space in the editor: the word's article, or a search for it. @param {string} word */
  function help(word) {
    selectTab('docs');
    const cmd = getDialect(machine().dialect).commands[word];
    if (cmd?.doc) docs.open(cmd.doc, word);
    else docs.search(word);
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
    store,
    lang,
    openDoc: (id) => {
      selectTab('docs');
      docs.open(id);
    },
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
  /** On phones the code column is the panel of the Code tab; on wider screens a plain region. */
  function codeRole() {
    if (phone.matches) {
      codeCol.setAttribute('role', 'tabpanel');
      codeCol.setAttribute('aria-labelledby', 'cad-gc-tab-code');
      codeCol.removeAttribute('aria-label');
    } else {
      codeCol.removeAttribute('role');
      codeCol.removeAttribute('aria-labelledby');
      codeCol.setAttribute('aria-label', t('gcode.tab.code'));
    }
  }
  const onPhone = () => {
    codeRole();
    selectTab(phone.matches ? tab : tab === 'code' ? 'toolpath' : tab);
  };
  codeRole();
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
    lastFailed = false;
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
    lastFailed = true;
    busy.hidden = true;
    notice.hidden = false;
    notice.textContent = t('gcode.analysisError');
    const done = waiting;
    waiting = [];
    for (const f of done) f();
  }

  /**
   * Waits until the analysis belongs to the current text, at most `ms`.
   * @returns {Promise<'ok'|'failed'|'timeout'>}
   */
  function current(ms = EXPORT_WAIT) {
    if (!timer && appliedSeq === seq) return Promise.resolve(lastFailed ? 'failed' : 'ok');
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(limit);
        resolve(lastFailed ? 'failed' : 'ok');
      };
      const limit = setTimeout(() => {
        waiting = waiting.filter((f) => f !== done);
        resolve('timeout');
      }, ms);
      waiting.push(done);
      if (timer) run();
    });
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
    // The stored machine was deleted (or never loaded): say which one checks the program now.
    const missing = machinesLoaded && Boolean(file.machineId) && !byId(file.machineId);
    machineNotice.hidden = !missing;
    machineNotice.textContent = missing ? t('gcode.machine.missing', { name: m.name }) : '';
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
    const before = machine().id;
    try {
      custom = await store.listMachines();
      machinesLoaded = true;
    } catch {
      custom = [];
    }
    if (destroyed) return;
    renderMachines();
    // A custom machine now resolves (or a deleted one no longer does): check against it.
    if (machine().id !== before) requestAnalysis(0);
  }

  function machinesSheet() {
    openMachinesSheet({
      store,
      t,
      custom: () => custom,
      current: machine,
      reload: loadMachines,
      onSaved: (saved, base) => {
        if (!base?.id || base.id === file.machineId) {
          file.machineId = '';
          setMachine(saved.id);
        } else requestAnalysis(0);
      },
      onDeleted: () => requestAnalysis(0),
      back: manageBtn,
    });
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

  /**
   * The machine id to store: a custom machine that no longer exists becomes the one the program
   * is checked with now (a deleted id would break the row's reference).
   * @param {OpenFile} f
   */
  const storedMachineId = (f) =>
    machinesLoaded && f.machineId && !byId(f.machineId) ? machine().id : f.machineId;

  /**
   * Saves the open program when it changed since the last save. `snapshot` is the text to save
   * when the editor is already gone (the workspace closes).
   * @param {string} [snapshot]
   */
  async function save(snapshot) {
    clearTimeout(saveTimer);
    saveTimer = 0;
    while (saving) await saving;
    if (edits === savedEdits) {
      if (saveState !== 'error') setSaveState('saved');
      return;
    }
    // A new program with no text is not worth a file yet.
    const text = snapshot ?? editor.getText();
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
          machineId: storedMachineId(target),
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

  /**
   * Saves the open program before another one replaces it. False (and a message) when that save
   * failed: the program stays open, so nothing typed is lost.
   */
  async function saveFirst() {
    await save();
    if (edits === savedEdits) return true;
    fileSel.value = file.id ?? '';
    window.mnui.toast(t('gcode.save.blocked'));
    return false;
  }

  /** @param {string} id */
  async function openFile(id) {
    if (!id || id === file.id) return;
    if (!(await saveFirst())) return;
    const f = files.find((x) => x.id === id);
    if (!f) return;
    fileSel.disabled = true;
    const was = file;
    const at = edits;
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
    // Typed or switched while the text loaded: keep what is on screen.
    if (file !== was || edits !== at) {
      renderFiles();
      return;
    }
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
    if (!(await saveFirst())) return;
    show({ id: null, name: untitledName(), machineId: file.machineId || defaultMachineId() }, '');
    editor.focus();
  }

  /**
   * Opens text as a new file and saves it at once. False when the open program could not be saved
   * first (it stays open). @param {string} text @param {string} name @returns {Promise<boolean>}
   */
  async function openText(text, name) {
    if (!(await saveFirst())) return false;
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
    return true;
  }

  /** @param {File} f */
  async function importFile(f) {
    let read;
    try {
      // Bytes as they are (byte order mark and line breaks included); not UTF-8: Windows-1252.
      read = decodeGcodeBytes(await f.arrayBuffer());
    } catch {
      window.mnui.toast(t('gcode.importError'));
      return;
    }
    const name = f.name.replace(/\.(gcode|nc|ngc|tap)$/i, '') || untitledName();
    if (!(await openText(read.text, name))) return;
    window.mnui.toast(
      t(read.encoding === 'utf-8' ? 'gcode.imported' : 'gcode.importedLatin1', { name }),
    );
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
          // An empty, named draft first: if the next file cannot be loaded, this stays open.
          show({ id: null, name: untitledName(), machineId: file.machineId }, '');
          if (files.length) await openFile(files[0].id);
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
    const state = await current();
    const partial = state === 'ok' && Boolean(result?.truncated);
    if (state !== 'ok' || partial) {
      // No (or only a partial) analysis of this text: never export as if it were clean.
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
      if (partial)
        sheet(
          'gcode.exportPartialTitle',
          el('p', {}, t('gcode.exportPartialText', { max: result?.stats.moveCount ?? 0 })),
          go,
        );
      else sheet('gcode.exportUncheckedTitle', el('p', {}, t('gcode.exportUncheckedText')), go);
      return;
    }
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

  /** @param {string} titleKey @param {Node} content @param {Node | null} foot */
  const sheet = (titleKey, content, foot) =>
    openSheet(t, titleKey, content, foot, { back: moreBtn });

  // ------------------------------------------------------------------------------------------
  // Start

  setSaveState('saved');
  renderMachines();
  renderFiles();
  showPos();
  renderStats();
  renderDiagnostics();
  // A program whose save failed when this project's workspace last closed: back as a draft
  // that autosave retries.
  const draft = takeDraft(project.id);
  if (draft) {
    file = { id: draft.fileId, name: draft.name, machineId: draft.machineId };
    editor.setText(draft.text);
    edits = 1;
    renderFiles();
    renderMachines();
    showPos();
    scheduleSave();
    window.mnui.toast(t('gcode.draftRestored', { name: draft.name }));
  }
  requestAnalysis(0);
  loadMachines();

  const unsaved = () => edits !== savedEdits;
  /** @param {BeforeUnloadEvent} e */
  const onBeforeUnload = (e) => {
    if (!unsaved()) return;
    e.preventDefault();
    e.returnValue = '';
  };
  // Best effort: the page may be gone before the upload ends.
  const onPageHide = () => {
    if (unsaved()) save();
  };
  window.addEventListener('beforeunload', onBeforeUnload);
  window.addEventListener('pagehide', onPageHide);

  (async () => {
    try {
      files = await store.listGcode(project.id);
    } catch {
      files = [];
      loadError.hidden = false;
      loadError.replaceChildren(el('span', {}, t('gcode.file.listError')));
    }
    if (destroyed) return;
    // The newest file opens unless something was typed already (openFile checks again after load).
    if (files.length && edits === 0) {
      file = { ...file, name: untitledName() };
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
    /**
     * Saves pending changes and tears down. Resolves false when that save failed: the text is
     * then kept as a draft (js/gcode/drafts.js) that the next mount for this project restores.
     * @returns {Promise<boolean>}
     */
    destroy() {
      if (destroyed) return Promise.resolve(true);
      /** @type {import('./drafts.js').Draft | null} */
      const snapshot = unsaved()
        ? {
            fileId: file.id,
            name: file.name,
            text: editor.getText(),
            machineId: file.machineId,
            dialect: machine().dialect,
          }
        : null;
      const pending = snapshot ? save(snapshot.text) : null;
      destroyed = true;
      clearTimeout(timer);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      docs.destroy();
      phone.removeEventListener('change', onPhone);
      worker?.terminate();
      worker = null;
      listeners.clear();
      aiHandle?.destroy?.();
      editor.destroy();
      toolpath.destroy();
      root.replaceChildren();
      if (!pending) return Promise.resolve(true);
      return pending.then(() => {
        const kept = leftoverDraft(snapshot, !unsaved(), file.id);
        if (kept) keepDraft(project.id, kept);
        return !kept;
      });
    },
  };
}
