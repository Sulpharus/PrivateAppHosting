// Sculta: projects, the preview of what the engine builds, the script, the AI assistant and exports.
// The engine runs in the browser (WebAssembly); only chat requests leave the device, through mn.ai.

import { buildSystem, runAgent, TOPICS } from './agent.js';
import {
  exportAll,
  FORMATS,
  getEngine,
  partNames,
  renderView,
  runScript,
  UNITS,
  VIEWS,
} from './engine.js';
import { createStore } from './store.js';

const t = (key, params) => window.mnI18n.t(key, params);
const $ = (selector) => document.querySelector(selector);
const MODELS = [
  ['gemini-flash', 'Gemini Flash'],
  ['gemini-pro', 'Gemini Pro'],
  ['claude-sonnet', 'Claude Sonnet'],
];
const STARTER = `units("mm")
plate = box(60, 40, 5)
  | cut(cyl(6, 20, segs=48))
  | mat("steel", color=(0.6, 0.7, 0.8), metallic=0.9, roughness=0.3)
`;
const EXAMPLES = ['flange', 'gears', 'enclosure', 'bolt'];

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

function aiErrorKey(err) {
  const code = err?.code ?? '';
  if (code === 'budget_exceeded') return 'ai.error.budget';
  if (code === 'model_not_allowed') return 'ai.error.model';
  if (code === 'rate_limited') return 'ai.error.rate';
  if (code === 'ai_disabled') return 'ai.error.disabled';
  if (code === 'provider_error') return 'ai.error.provider';
  if (err?.name === 'AbortError') return 'ai.error.cancelled';
  return 'ai.error.network';
}

function download(name, bytes, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const MIME = {
  glb: 'model/gltf-binary',
  stl: 'model/stl',
  step: 'model/step',
  '3mf': 'model/3mf',
  obj: 'model/obj',
  svg: 'image/svg+xml',
  png: 'image/png',
};

async function start() {
  await window.mnI18n.ready;
  const mn = await window.mininode.mininode();
  await mn.auth.requireLogin();
  for (const a of document.querySelectorAll('.mn-home')) a.href = mn.config.portalUrl;
  const store = createStore(mn);
  await store.loadSettings();

  const s = {
    projects: [],
    project: null,
    messages: [],
    result: null,
    imageUrl: null,
    busy: null,
    saveTimer: 0,
  };

  let engine;
  try {
    engine = await getEngine();
  } catch {
    const box = $('#fatal');
    box.textContent = t('engine.error');
    box.hidden = false;
    return;
  }

  // ---- selects -----------------------------------------------------------------------------
  const fill = (select, options, value) => {
    select.replaceChildren(...options.map(([v, label]) => el('option', { value: v }, label)));
    select.value = value;
  };
  fill($('#model'), MODELS, store.settings.model);
  fill(
    $('#unit'),
    UNITS.map((u) => [u, u]),
    store.settings.unit,
  );
  fill(
    $('#format'),
    FORMATS.map((f) => [f, f.toUpperCase()]),
    store.settings.format,
  );
  $('#model').addEventListener('change', (e) => store.saveSettings({ model: e.target.value }));
  $('#format').addEventListener('change', (e) => store.saveSettings({ format: e.target.value }));

  // ---- projects ----------------------------------------------------------------------------
  const refreshProjects = async () => {
    s.projects = await store.projects();
    fill(
      $('#project'),
      s.projects.map((p) => [p.id, p.name]),
      s.project?.id ?? '',
    );
  };
  const open = async (id) => {
    await flushSave();
    s.project = s.projects.find((p) => p.id === id) ?? null;
    if (!s.project) return;
    $('#project').value = s.project.id;
    $('#script').value = s.project.script;
    $('#unit').value = s.project.unit;
    $('#subtitle').textContent = s.project.name;
    s.messages = await store.messages(s.project.id);
    renderMessages();
    await evaluate();
  };
  const create = async (name, script = '') => {
    const project = store.newProject({ name, script });
    await store.saveProject(project);
    await refreshProjects();
    await open(project.id);
  };
  $('#new').addEventListener('click', async () => {
    const name = window.prompt(t('project.namePrompt'), t('project.defaultName'));
    if (name?.trim()) await create(name.trim().slice(0, 120));
  });
  $('#rename').addEventListener('click', async () => {
    const name = window.prompt(t('project.namePrompt'), s.project.name);
    if (!name?.trim()) return;
    s.project = await store.saveProject({ ...s.project, name: name.trim().slice(0, 120) });
    await refreshProjects();
    $('#subtitle').textContent = s.project.name;
  });
  $('#remove').addEventListener('click', async () => {
    if (!window.confirm(t('project.deleteConfirm', { name: s.project.name }))) return;
    await store.removeProject(s.project.id);
    s.project = null;
    await refreshProjects();
    if (s.projects[0]) await open(s.projects[0].id);
    else await create(t('project.defaultName'));
  });
  $('#project').addEventListener('change', (e) => open(e.target.value));

  // ---- script, preview ---------------------------------------------------------------------
  const persist = async () => {
    const project = s.project;
    if (!project) return;
    const saved = await store.saveProject({
      ...project,
      script: $('#script').value,
      unit: $('#unit').value,
    });
    // The person may have switched projects while this was saving: never revive the old row.
    if (s.project?.id === saved.id) s.project = saved;
  };
  const flushSave = async () => {
    if (!s.saveTimer) return;
    clearTimeout(s.saveTimer);
    s.saveTimer = 0;
    await persist().catch(() => mnui.toast(t('common.saveError')));
  };
  const scheduleSave = () => {
    clearTimeout(s.saveTimer);
    s.saveTimer = setTimeout(() => {
      s.saveTimer = 0;
      persist().catch(() => mnui.toast(t('common.saveError')));
    }, 900);
  };
  $('#script').addEventListener('input', scheduleSave);
  $('#unit').addEventListener('change', async (e) => {
    await store.saveSettings({ unit: e.target.value });
    await persist();
    await evaluate();
  });

  const showStatus = (text, bad = false) => {
    const node = $('#status');
    node.textContent = text;
    node.classList.toggle('is-bad', bad);
  };

  /** Runs the script in the editor; keeps the last good result visible when it fails. */
  async function evaluate() {
    const script = $('#script').value;
    const unit = $('#unit').value;
    if (!script.trim()) {
      setResult(null);
      showStatus('');
      return null;
    }
    const result = await runScript(script, { unit });
    if (!result.ok) {
      showStatus(t('status.error', { error: result.error }), true);
      return null;
    }
    setResult(result);
    showStatus(t('status.ok', { ms: Math.round(result.obs.elapsed_ms) }));
    return result;
  }

  function setResult(result) {
    s.result?.session.free();
    s.result = result;
    renderPreview();
    renderParts();
    renderLint();
    $('#download').disabled = $('#save').disabled = !result || !partNames(result).length;
  }

  function renderPreview() {
    const view = store.settings.view;
    const bytes = s.result ? renderView(s.result, { view }) : null;
    if (s.imageUrl) URL.revokeObjectURL(s.imageUrl);
    s.imageUrl = null;
    const img = $('#preview');
    img.hidden = !bytes;
    $('#empty').hidden = Boolean(bytes);
    if (bytes) {
      s.imageUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
      img.src = s.imageUrl;
      img.alt = t('view.alt', { name: s.project?.name ?? '' });
    }
    for (const b of $('#views').children)
      b.setAttribute('aria-pressed', String(b.dataset.view === view));
  }
  $('#views').replaceChildren(
    ...VIEWS.map((view) =>
      el(
        'button',
        {
          type: 'button',
          'data-view': view,
          onclick: async () => {
            await store.saveSettings({ view });
            renderPreview();
          },
        },
        t(`view.${view}`),
      ),
    ),
  );

  const fmt = (n) =>
    new Intl.NumberFormat(window.mnI18n.locale, { maximumFractionDigits: 2 }).format(n);
  function renderParts() {
    const box = $('#parts');
    const names = s.result ? partNames(s.result) : [];
    if (!names.length) return box.replaceChildren();
    const unit = $('#unit').value;
    box.replaceChildren(
      el('h3', {}, t('parts.title')),
      el(
        'div',
        { class: 'sc-table-wrap', tabindex: '0', role: 'region', 'aria-label': t('parts.title') },
        el(
          'table',
          { class: 'sc-table' },
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              ...['name', 'size', 'volume', 'solid'].map((c) =>
                el('th', { scope: 'col' }, t(`parts.${c}`)),
              ),
            ),
          ),
          el(
            'tbody',
            {},
            ...names.map((name) => {
              const p = s.result.obs.parts[name];
              return el(
                'tr',
                {},
                el('th', { scope: 'row' }, name),
                el('td', {}, `${p.size.map(fmt).join(' × ')} ${unit}`),
                el('td', {}, `${fmt(p.volume)} ${unit}³`),
                el(
                  'td',
                  {},
                  p.watertight && p.non_manifold_edges === 0 ? t('parts.ok') : t('parts.open'),
                ),
              );
            }),
          ),
        ),
      ),
    );
  }

  function renderLint() {
    const box = $('#lint');
    const lint = s.result?.lint;
    if (!lint) return box.replaceChildren();
    if (lint.clean) return box.replaceChildren(el('p', { class: 'mn-muted' }, t('lint.clean')));
    box.replaceChildren(
      el('h3', {}, t('lint.title', { n: lint.findings.length })),
      el('pre', { class: 'sc-pre' }, lint.text),
      el(
        'button',
        {
          type: 'button',
          class: 'mn-btn',
          onclick: () => ask(t('lint.request', { text: lint.text })),
        },
        t('lint.fix'),
      ),
    );
  }

  $('#run').addEventListener('click', async () => {
    await persist();
    await evaluate();
  });
  $('#script').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      $('#run').click();
    }
  });

  // ---- exports -----------------------------------------------------------------------------
  const exportNow = () => {
    const format = $('#format').value;
    const bytes = exportAll(s.result, format);
    const base = (s.project.name.replace(/[^\p{L}\p{N}._-]+/gu, '_') || 'sculta').slice(0, 80);
    return { name: `${base}.${format}`, bytes, type: MIME[format] };
  };
  $('#download').addEventListener('click', () => {
    try {
      const { name, bytes, type } = exportNow();
      download(name, bytes, type);
    } catch {
      mnui.toast(t('export.error'));
    }
  });
  $('#save').addEventListener('click', async () => {
    try {
      const { name, bytes, type } = exportNow();
      const path = await store.saveExport(s.project.id, name, new Blob([bytes], { type }));
      mnui.toast(t('export.saved', { path }));
    } catch {
      mnui.toast(t('export.error'));
    }
  });

  // ---- chat --------------------------------------------------------------------------------
  function renderMessages() {
    const list = $('#messages');
    list.replaceChildren(
      ...s.messages.map((m) =>
        el(
          'li',
          { class: `sc-msg sc-msg--${m.role}${m.failed ? ' is-failed' : ''}` },
          el('span', { class: 'sc-who' }, t(m.role === 'user' ? 'chat.you' : 'chat.assistant')),
          el('p', {}, m.text),
          m.script && m.role === 'assistant'
            ? el(
                'button',
                {
                  type: 'button',
                  class: 'mn-btn mn-btn--ghost',
                  onclick: async () => {
                    $('#script').value = m.script;
                    await persist();
                    await evaluate();
                  },
                },
                t(m.failed ? 'chat.loadDraft' : 'chat.loadScript'),
              )
            : null,
        ),
      ),
    );
    $('#examples').hidden = s.messages.length > 0;
    list.parentElement.scrollTop = list.parentElement.scrollHeight;
  }
  $('#examples').replaceChildren(
    ...EXAMPLES.map((name) =>
      el(
        'button',
        { type: 'button', class: 'mn-chip', onclick: () => ask(t(`example.${name}.prompt`)) },
        t(`example.${name}`),
      ),
    ),
  );

  let controller = null;
  function setBusy(text) {
    s.busy = text;
    $('#send').disabled = Boolean(text);
    $('#stop').hidden = !text;
    if (text) showStatus(text);
  }
  $('#stop').addEventListener('click', () => controller?.abort());
  $('#ask').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#request').value.trim();
    if (text) ask(text);
  });
  $('#request').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') $('#ask').requestSubmit();
  });

  const lockProjects = (locked) => {
    for (const id of ['#project', '#new', '#rename', '#remove', '#script', '#unit', '#run'])
      $(id).disabled = locked;
  };

  async function ask(request) {
    if (s.busy || !s.project) return;
    const project = s.project;
    setBusy(t('chat.working'));
    lockProjects(true);
    controller = new AbortController();
    let out = null;
    let applied = false;
    try {
      await persist();
      const history = s.messages.slice();
      const unit = $('#unit').value;
      const userRow = await store.addMessage(project.id, { role: 'user', text: request });
      $('#request').value = '';
      s.messages.push(userRow);
      renderMessages();
      try {
        out = await runAgent({
          history,
          script: $('#script').value,
          request,
          lang: window.mnI18n.lang,
          chat: (messages) =>
            mn.ai.chat(messages, {
              model: store.settings.model,
              system: buildSystem({ spec: engine.spec(), unit }),
              maxOutputTokens: 4000,
              temperature: 0.2,
              signal: controller.signal,
            }),
          run: (script) => runScript(script, { unit }),
          topic: (name) => (TOPICS.includes(name) ? engine.specTopic(name) : ''),
          onStep: ({ round, phase }) =>
            setBusy(
              t(
                phase === 'model'
                  ? round > 1
                    ? 'chat.retrying'
                    : 'chat.working'
                  : 'chat.checking',
                {
                  n: round,
                },
              ),
            ),
        });
      } catch (err) {
        const row = await store.addMessage(project.id, {
          role: 'assistant',
          text: t(aiErrorKey(err)),
          failed: true,
        });
        s.messages.push(row);
        showStatus(t(aiErrorKey(err)), true);
        return;
      }

      let text = out.reply;
      if (out.result) {
        $('#script').value = out.script;
        await persist();
        setResult(out.result);
        out.result = null; // owned by the view now
        applied = true;
        showStatus(t('status.ok', { ms: Math.round(s.result.obs.elapsed_ms) }));
        text ||= t('chat.applied');
        // Answers of clearance(), section() and features() statements belong to the reply.
        const queries = s.result.obs.text
          .split('\n')
          .filter((line) => line.startsWith('query:'))
          .map((line) => line.slice(6).trim());
        if (queries.length) text = `${text}\n${queries.join('\n')}`;
      } else if (out.script) {
        text = `${text ? `${text}\n` : ''}${t('chat.failed', { error: out.error })}`;
      }
      const row = await store.addMessage(project.id, {
        role: 'assistant',
        text: text || t('chat.noAnswer'),
        script: out.script,
        failed: Boolean(out.script && !applied),
      });
      s.messages.push(row);
    } catch {
      mnui.toast(t('common.saveError'));
    } finally {
      out?.result?.session.free();
      controller = null;
      lockProjects(false);
      setBusy(null);
      renderMessages();
      if (s.result) showStatus(t('status.ok', { ms: Math.round(s.result.obs.elapsed_ms) }));
    }
  }

  // ---- go ----------------------------------------------------------------------------------
  await refreshProjects();
  if (s.projects[0]) await open(s.projects[0].id);
  else await create(t('project.defaultName'), STARTER);
  window.addEventListener('pagehide', () => {
    flushSave();
  });
}

start().catch((err) => {
  console.error(err);
  const box = $('#fatal');
  if (box) {
    box.textContent = t('common.startError');
    box.hidden = false;
  }
});
