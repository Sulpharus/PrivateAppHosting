// The docs tab of the G-code workspace: search over docs/index.json (BM25 in the person's
// language, then the other one) and the article view, rendered from DOM nodes only.

import { renderArticle } from '../docs/render.js';
import { buildIndex, search } from '../docs/search.js';
import { el } from '../ui.js';

/** Docs index, loaded once per page (the AI panel uses the same one). @type {Promise<{ index: import('../docs/search.js').Index, docs: import('../docs/search.js').Doc[] }> | null} */
let docsLoad = null;
export function loadDocs() {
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
 * @param {HTMLElement} host the (empty) tab panel
 * @param {{ t: (k: string, p?: object) => string, lang: () => 'de' | 'en' }} o
 * @returns {{ search: (q: string) => void, open: (id: string, backTo?: string) => void, destroy: () => void }}
 */
export function createDocsPanel(host, o) {
  const { t, lang } = o;
  let destroyed = false;
  const input = /** @type {HTMLInputElement} */ (
    el('input', { type: 'search', autocomplete: 'off', placeholder: t('gcode.docs.placeholder') })
  );
  const out = el('div.cad-gc-docs-out', { 'aria-live': 'polite' });
  host.append(el('label.mn-field', {}, t('gcode.docs.search'), input), out);
  let timer = 0;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => runSearch(input.value), 150);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(timer);
      runSearch(input.value);
    }
  });

  function intro() {
    out.replaceChildren(el('p.mn-hint', {}, t('gcode.docs.intro')));
  }
  intro();

  function failed(retry) {
    out.replaceChildren(
      el('p.mn-error', { role: 'alert' }, t('gcode.docs.loadError')),
      el('button.mn-btn', { type: 'button', onclick: retry }, t('common.retry')),
    );
  }

  async function runSearch(q) {
    if (!q.trim()) return intro();
    let d;
    try {
      d = await loadDocs();
    } catch {
      return failed(() => runSearch(q));
    }
    if (destroyed || input.value !== q) return;
    let hits = search(d.index, q, { lang: lang() });
    if (!hits.length) hits = search(d.index, q, { lang: lang() === 'de' ? 'en' : 'de' });
    if (!hits.length) {
      out.replaceChildren(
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
    out.replaceChildren(list);
  }

  /** @param {string} id @param {string} [backTo] query to return to */
  async function openArticle(id, backTo) {
    let d;
    try {
      d = await loadDocs();
    } catch {
      return failed(() => openArticle(id, backTo));
    }
    if (destroyed) return;
    const doc =
      d.docs.find((x) => x.id === id && x.lang === lang()) ?? d.docs.find((x) => x.id === id);
    if (!doc) {
      input.value = id;
      return runSearch(id);
    }
    const ids = new Set(d.docs.map((x) => x.id));
    const heading = el('h3', { tabindex: '-1' }, doc.title);
    out.replaceChildren(
      el(
        'article.cad-gc-article',
        {},
        el(
          'button.mn-btn.mn-btn--ghost',
          {
            type: 'button',
            onclick: () => (backTo ? runSearch(backTo) : intro()),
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

  return {
    /** Shows the hits for `q` and puts it in the search field. */
    search(q) {
      input.value = q;
      runSearch(q);
    },
    /** Opens article `id`; "back" returns to the hits for `backTo` (or the intro). */
    open(id, backTo) {
      if (backTo !== undefined) input.value = backTo;
      openArticle(id, backTo);
    },
    destroy() {
      destroyed = true;
      clearTimeout(timer);
    },
  };
}
