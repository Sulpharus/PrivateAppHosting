// Sheets of the G-code workspace on top of the App Kit sheet (focus trap, Escape closes). When a
// sheet closes and focus would fall back to the page body (the element that opened it is gone,
// e.g. a button inside an earlier sheet), focus goes to `back` instead.

import { el } from '../ui.js';

/**
 * @param {HTMLElement} node
 * @param {{ tall?: boolean, modal?: boolean, back?: HTMLElement | null }} [o]
 */
export function openNode(node, o = {}) {
  return window.mnui.sheet.open(node, {
    tall: o.tall,
    modal: o.modal,
    onClose: () => {
      const a = document.activeElement;
      if ((!a || a === document.body || !a.isConnected) && o.back?.isConnected)
        o.back.focus({ preventScroll: true });
    },
  });
}

/**
 * A sheet with a cancel button, a title and an optional primary action in the foot.
 * @param {(k: string, p?: object) => string} t
 * @param {string} titleKey
 * @param {Node} content
 * @param {Node | null} foot
 * @param {{ tall?: boolean, modal?: boolean, back?: HTMLElement | null }} [o]
 */
export function openSheet(t, titleKey, content, foot, o = {}) {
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
  return openNode(node, o);
}
