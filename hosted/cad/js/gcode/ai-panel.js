// The AI tab of the G-code workspace: a conversation with the assistant (js/gcode/ai.js), quick
// prompts, a model picker, "ask the docs" with cited articles, and the proposal view (reply, line
// diff, diagnostics before and after). Nothing changes until the person presses "Übernehmen";
// then the program is replaced as one undo step.

import { aiErrorKey } from '../ai.js';
import { buildIndex } from '../docs/search.js';
import { el } from '../ui.js';
import { AI_MAX_LINES, askDocs, GCODE_MODELS, lineDiff, runGcodeAgent } from './ai.js';
import { loadDocs } from './docs-panel.js';
import { openSheet } from './sheet.js';
import { registerGcodePanel } from './workspace.js';

/**
 * @typedef {import('./workspace.js').WorkspaceContext} WorkspaceContext
 * @typedef {import('./ai.js').AgentResult} AgentResult
 * @typedef {import('./analyze.js').Diagnostic} Diagnostic
 * @typedef {{ role: 'user'|'assistant', text: string, error?: boolean, sources?: { id: string, title: string }[] }} Message
 * @typedef {AgentResult & { base: string }} Proposal
 */

const QUICK = ['explain', 'fix', 'toolChange', 'comment', 'safeEnd'];
const MAX_DIFF_ROWS = 300;
const DIFF_KEYS = {
  add: 'gcode.ai.diff.add',
  del: 'gcode.ai.diff.del',
  same: 'gcode.ai.diff.same',
};
const MAX_DIAG_ROWS = 12;

registerGcodePanel('ai', mountAiPanel);

/** @param {HTMLElement} panel @param {WorkspaceContext} ctx */
function mountAiPanel(panel, ctx) {
  const { t } = ctx;
  const mn = /** @type {any} */ (ctx.mn);
  /** @type {Message[]} */
  const chat = [];
  /** @type {Proposal | null} */
  let proposal = null;
  /** @type {AbortController | null} */
  let busy = null;
  let destroyed = false;

  // Model picker: the manifest's list; the choice is the app-wide AI setting.
  const stored = ctx.store?.settings?.aiModel;
  let model = GCODE_MODELS.includes(stored) ? stored : GCODE_MODELS[0];
  const modelSel = /** @type {HTMLSelectElement} */ (
    el(
      'select',
      {},
      GCODE_MODELS.map((id) => el('option', { value: id }, t(`gcode.ai.model.${id}`))),
    )
  );
  modelSel.value = model;
  modelSel.addEventListener('change', () => {
    model = modelSel.value;
    Promise.resolve(ctx.store?.saveSettings?.({ aiModel: model })).catch(() => {});
  });

  const log = el('div.cad-gc-ai-log', {
    role: 'log',
    'aria-live': 'polite',
    'aria-label': t('gcode.ai.log'),
  });
  const status = el('p.cad-gc-ai-status', { role: 'status' });
  const out = el('div.cad-gc-ai-proposal', { 'aria-live': 'polite' });

  const input = /** @type {HTMLTextAreaElement} */ (
    el('textarea', { rows: 3, placeholder: t('gcode.ai.placeholder') })
  );
  const send = el('button.mn-btn.mn-btn--primary', { type: 'submit' }, t('gcode.ai.send'));
  const docsBtn = el(
    'button.mn-btn',
    { type: 'button', onclick: () => run('docs') },
    t('gcode.ai.askDocs'),
  );
  const stop = el(
    'button.mn-btn.mn-btn--ghost',
    { type: 'button', hidden: true, onclick: () => busy?.abort() },
    t('gcode.ai.stop'),
  );
  const form = el(
    'form.cad-gc-ai-form',
    {},
    el('label.mn-field', {}, t('gcode.ai.inputLabel'), input),
    el('p.mn-hint', {}, t('gcode.ai.sendHint')),
    el('div.cad-gc-ai-actions', {}, send, docsBtn, stop),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    run('edit');
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      run('edit');
    }
  });

  const quick = el('div.mn-chips', { role: 'group', 'aria-label': t('gcode.ai.quick') });
  /** @type {HTMLButtonElement[]} */
  const quickBtns = QUICK.map(
    (k) =>
      /** @type {HTMLButtonElement} */ (
        el(
          'button.mn-filter',
          {
            type: 'button',
            onclick: () => {
              input.value = t(`gcode.ai.q.${k}`);
              run('edit');
            },
          },
          t(`gcode.ai.q.${k}`),
        )
      ),
  );
  quick.append(...quickBtns);

  panel.append(
    el('p.mn-hint', {}, t('gcode.ai.intro')),
    el('label.mn-field', {}, t('gcode.ai.model'), modelSel),
    log,
    status,
    out,
    quick,
    form,
  );
  renderLog();

  // ------------------------------------------------------------------------------------------

  // Messages are only appended, so the live log announces each new one once.
  let rendered = 0;
  function renderLog() {
    if (!chat.length) {
      log.replaceChildren(el('p.mn-hint.cad-gc-ai-empty', {}, t('gcode.ai.empty')));
      return;
    }
    if (rendered === 0) log.replaceChildren();
    for (const m of chat.slice(rendered)) {
      const who = t(m.role === 'user' ? 'gcode.ai.you' : 'gcode.ai.assistant');
      const body = el('p.cad-gc-ai-text', {}, m.text);
      const row = el(
        `div.cad-gc-ai-msg.cad-gc-ai-msg--${m.role}${m.error ? '.cad-gc-ai-msg--error' : ''}`,
        {},
        el('strong.cad-gc-ai-who', {}, who),
        body,
      );
      if (m.sources?.length) {
        row.append(
          el(
            'div.cad-gc-ai-sources',
            {},
            el('span.cad-gc-ai-who', {}, t('gcode.ai.sources')),
            ...m.sources.map((s) =>
              el(
                'button.mn-btn.mn-btn--ghost.cad-gc-doclink',
                { type: 'button', dataset: { doc: s.id }, onclick: () => ctx.openDoc(s.id) },
                s.title,
              ),
            ),
          ),
        );
      }
      log.append(row);
    }
    rendered = chat.length;
    log.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }

  /** @param {boolean} on */
  function setBusy(on) {
    send.toggleAttribute('disabled', on);
    docsBtn.toggleAttribute('disabled', on);
    for (const b of quickBtns) b.disabled = on;
    stop.hidden = !on;
    status.textContent = on ? t('gcode.ai.busy') : '';
    panel.setAttribute('aria-busy', String(on));
  }

  /** @param {unknown} err */
  function errorText(err) {
    const key = aiErrorKey(err);
    const e = /** @type {{ name?: string, message?: string }} */ (err ?? {});
    // An AI error code the app has no text for: show the proxy's own message as well.
    if (key === 'ai.error.network' && e.name === 'AiError' && e.message)
      return t('gcode.ai.errorPlain', { text: t(key), message: e.message });
    return t(key);
  }

  async function docsIndex() {
    try {
      return (await loadDocs()).index;
    } catch {
      return buildIndex([]);
    }
  }

  /** @param {'edit'|'docs'} kind */
  async function run(kind) {
    if (busy || destroyed) return;
    const request = input.value.trim();
    if (!request) {
      input.focus();
      return;
    }
    const history = chat.map((m) => ({ role: m.role, text: m.text }));
    chat.push({ role: 'user', text: request });
    input.value = '';
    renderLog();
    const ac = new AbortController();
    busy = ac;
    setBusy(true);
    try {
      const index = await docsIndex();
      if (kind === 'docs') {
        const r = await askDocs(mn, {
          model,
          question: request,
          index,
          lang: ctx.lang(),
          signal: ac.signal,
        });
        if (destroyed) return;
        chat.push({
          role: 'assistant',
          text: r.noHits ? t('gcode.ai.docsNoHits') : r.answer || t('gcode.ai.noReply'),
          sources: r.sources,
        });
      } else {
        const base = ctx.getText();
        const r = await runGcodeAgent(mn, {
          model,
          text: base,
          machine: ctx.machine(),
          selection: ctx.selection(),
          diagnostics: ctx.diagnostics(),
          history,
          request,
          lang: ctx.lang(),
          index,
          signal: ac.signal,
        });
        if (destroyed) return;
        chat.push({ role: 'assistant', text: r.reply || t('gcode.ai.noReply') });
        // A patch for a program too large to check on the page is refused, never shown unchecked.
        if (r.tooLarge)
          chat.push({
            role: 'assistant',
            text: t('gcode.ai.tooLarge', {
              max: AI_MAX_LINES.toLocaleString(window.mnI18n?.locale),
            }),
            error: true,
          });
        proposal = r.changed || r.patchError ? { ...r, base } : null;
        renderProposal();
      }
    } catch (err) {
      if (destroyed) return;
      chat.push({ role: 'assistant', text: errorText(err), error: true });
    } finally {
      if (!destroyed) {
        busy = null;
        setBusy(false);
        renderLog();
      }
    }
  }

  // ------------------------------------------------------------------------------------------
  // Proposal

  /** @param {Diagnostic} d */
  const diagText = (d) =>
    `${t('gcode.diag.line', { line: d.line })}: ${t(`gcode.editor.severity.${d.severity}`)}: ${t(`lint.${d.code}`, d.params)}`;

  /** @param {Diagnostic[]} ds @param {'error'|'warning'} s */
  const count = (ds, s) => ds.filter((d) => d.severity === s).length;

  function renderProposal() {
    out.replaceChildren();
    if (!proposal) return;
    const p = proposal;
    const heading = el('h3', { tabindex: '-1' }, t('gcode.ai.proposal'));
    const box = el('section.cad-gc-ai-card', { 'aria-label': t('gcode.ai.proposal') }, heading);

    if (p.patchError) {
      box.append(
        el(
          'p.mn-chip.mn-chip--bad',
          {},
          t('gcode.ai.patchError', { rounds: p.rounds, code: p.patchError.code }),
        ),
        el(
          'div.cad-gc-ai-actions',
          {},
          el('button.mn-btn', { type: 'button', onclick: discard }, t('gcode.ai.discard')),
        ),
      );
      out.append(box);
      return;
    }

    box.append(
      p.ok
        ? el('p.mn-chip.mn-chip--ok', {}, t('gcode.ai.ok'))
        : p.unchecked
          ? el('p.mn-chip.mn-chip--warn', {}, t('gcode.ai.unchecked'))
          : el(
              'p.mn-chip.mn-chip--warn',
              {},
              t('gcode.ai.notOk', { rounds: p.rounds, n: p.newErrors.length }),
            ),
      el(
        'p.cad-gc-ai-counts',
        {},
        t('gcode.ai.counts', {
          e1: count(p.before, 'error'),
          e2: count(p.diagnostics, 'error'),
          w1: count(p.before, 'warning'),
          w2: count(p.diagnostics, 'warning'),
        }),
      ),
    );
    const listed = p.newErrors.length ? p.newErrors : p.diagnostics;
    if (listed.length) {
      box.append(
        el('h4', {}, t(p.newErrors.length ? 'gcode.ai.newErrors' : 'gcode.ai.after')),
        el(
          'ul.cad-gc-ai-diags',
          {},
          listed.slice(0, MAX_DIAG_ROWS).map((d) => el('li', {}, diagText(d))),
        ),
      );
      if (listed.length > MAX_DIAG_ROWS)
        box.append(
          el('p.mn-hint', {}, t('gcode.ai.moreDiags', { n: listed.length - MAX_DIAG_ROWS })),
        );
    }

    box.append(el('h4', {}, t('gcode.ai.diffTitle')), renderDiff(lineDiff(p.base, p.text)));

    const apply = el(
      'button.mn-btn.mn-btn--primary',
      { type: 'button', onclick: () => tryApply(apply) },
      t('gcode.ai.apply'),
    );
    box.append(
      el(
        'div.cad-gc-ai-actions',
        {},
        apply,
        el('button.mn-btn', { type: 'button', onclick: discard }, t('gcode.ai.discard')),
      ),
    );
    out.append(box);
  }

  /** @param {import('./ai.js').DiffRow[]} rows */
  function renderDiff(rows) {
    const list = el('div.cad-gc-diff', { role: 'list' });
    let prevOld = 0;
    let prevNew = 0;
    let changed = 0;
    let shown = 0;
    for (const r of rows) {
      if (r.kind !== ' ') changed++;
      if (shown >= MAX_DIFF_ROWS) continue;
      const jumped =
        shown > 0 &&
        ((r.old !== undefined && prevOld && r.old > prevOld + 1) ||
          (r.new !== undefined && prevNew && r.new > prevNew + 1));
      if (jumped)
        list.append(el('div.cad-gc-diff-gap', { role: 'listitem' }, t('gcode.ai.diffGap')));
      const kind = r.kind === '+' ? 'add' : r.kind === '-' ? 'del' : 'same';
      const n = r.kind === '-' ? r.old : r.new;
      list.append(
        el(
          `div.cad-gc-diff-row.cad-gc-diff--${kind}`,
          { role: 'listitem' },
          el('span.cad-gc-diff-mark', { 'aria-hidden': 'true' }, r.kind === '-' ? '−' : r.kind),
          el('span.cad-gc-diff-n', { 'aria-hidden': 'true' }, String(n ?? '')),
          el(
            'span.mn-sr-only',
            {},
            `${t(DIFF_KEYS[kind])}, ${t('gcode.diag.line', { line: n ?? 0 })}: `,
          ),
          el('code.cad-gc-diff-text', {}, r.text || ' '),
        ),
      );
      if (r.old !== undefined) prevOld = r.old;
      if (r.new !== undefined) prevNew = r.new;
      shown++;
    }
    const total = rows.filter((r) => r.kind !== ' ').length;
    const visible = rows.slice(0, MAX_DIFF_ROWS).filter((r) => r.kind !== ' ').length;
    const wrap = el('div.cad-gc-diff-wrap', {}, list);
    if (total > visible)
      wrap.append(el('p.mn-hint', {}, t('gcode.ai.diffMore', { n: total - visible })));
    if (!changed) wrap.replaceChildren(el('p.mn-hint', {}, t('gcode.ai.diffNone')));
    return wrap;
  }

  /** @param {HTMLElement} back */
  function tryApply(back) {
    const p = proposal;
    if (!p) return;
    if (ctx.getText() !== p.base) {
      status.textContent = t('gcode.ai.stale');
      return;
    }
    if (p.ok) return apply(p);
    const go = el(
      'button.mn-btn.mn-btn--danger',
      {
        type: 'button',
        onclick: () => {
          window.mnui.sheet.close();
          if (ctx.getText() !== p.base) status.textContent = t('gcode.ai.stale');
          else apply(p);
        },
      },
      t('gcode.ai.applyAnyway'),
    );
    openSheet(
      t,
      p.unchecked ? 'gcode.ai.applyUncheckedTitle' : 'gcode.ai.applyAnywayTitle',
      el(
        'div',
        {},
        el(
          'p',
          {},
          p.unchecked
            ? t('gcode.ai.applyUncheckedText')
            : t('gcode.ai.applyAnywayText', { n: p.newErrors.length }),
        ),
        el(
          'ul.cad-gc-ai-diags',
          {},
          p.newErrors.slice(0, 5).map((d) => el('li', {}, diagText(d))),
        ),
      ),
      go,
      { back },
    );
  }

  /** @param {Proposal} p */
  function apply(p) {
    ctx.replaceText(p.text);
    proposal = null;
    renderProposal();
    status.textContent = t('gcode.ai.applied');
    input.focus({ preventScroll: true });
  }

  function discard() {
    proposal = null;
    renderProposal();
    status.textContent = t('gcode.ai.discarded');
    input.focus({ preventScroll: true });
  }

  return {
    destroy() {
      destroyed = true;
      busy?.abort();
    },
  };
}
