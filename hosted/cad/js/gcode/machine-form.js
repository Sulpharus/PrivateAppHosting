// Machine profiles in the G-code workspace: the list (built-in and own), the form (work area,
// feeds, spindle, heads, line ending) and "Import FluidNC config.yaml".

import { el, icon, readNumber } from '../ui.js';
import { DIALECT_IDS, getDialect } from './dialects.js';
import { BUILTIN_MACHINES, HEAD_IDS, normaliseMachine, parseFluidNcYaml } from './machines.js';
import { openNode, openSheet } from './sheet.js';

/** @typedef {import('./machines.js').Machine} Machine */

/** Fields that must be above zero (a feed or acceleration of 0 would stop the estimate). */
const POSITIVE = new Set(['feedX', 'feedY', 'feedZ', 'rapid', 'accel', 'feedE']);

/** A number in the person's language without grouping, as the form fields read it back. */
const plain = (/** @type {number} */ v) =>
  new Intl.NumberFormat(globalThis.mnI18n?.locale, {
    maximumFractionDigits: 3,
    useGrouping: false,
  }).format(v);

/**
 * Opens the machines sheet.
 * @param {{
 *   store: { saveMachine: (m: object) => Promise<Machine>, deleteMachine: (id: string) => Promise<void> },
 *   t: (k: string, p?: object) => string,
 *   custom: () => Machine[],
 *   current: () => Machine,
 *   reload: () => Promise<void>,
 *   onSaved: (saved: Machine, base: Machine | null) => void,
 *   onDeleted: () => void,
 *   back: HTMLElement,
 * }} o `reload` refreshes the own machines (so `custom()` is current); `back` gets the focus when
 *   a sheet closes and the element that opened it is gone.
 */
export function openMachinesSheet(o) {
  const { store, t } = o;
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
    for (const m of o.custom())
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
    openSheet(
      t,
      'gcode.machine.title',
      el('div', {}, el('p.mn-hint', {}, t('gcode.machine.hint')), list),
      add,
      { tall: true, back: o.back },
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
          await o.reload();
          o.onDeleted();
          machinesSheet();
        },
      },
      t('common.delete'),
    );
    openSheet(
      t,
      'gcode.machine.deleteTitle',
      el('p', {}, t('gcode.machine.deleteText', { name: m.name })),
      go,
      { back: o.back },
    );
  }

  /** @param {Machine | null} base */
  function machineForm(base) {
    const start = base ?? normaliseMachine({ ...o.current(), id: '', name: '' });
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
        if (POSITIVE.has(k) && x <= 0) return fail('gcode.machine.positiveError', input);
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
      await o.reload();
      window.mnui.sheet.close();
      window.mnui.toast(t('gcode.machine.saved'));
      // saveMachine may give the machine a new id (a copy of a built-in): pass on the returned one.
      o.onSaved(saved, base);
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
    openNode(node, { tall: true, modal: true, back: o.back });
    name.focus();
  }

  machinesSheet();
}
