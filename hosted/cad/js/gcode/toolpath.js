// Canvas toolpath view (2D canvas, no WebGL): machine work box, moves batched by colour, orbit
// camera (drag, wheel, pinch, arrow keys, +/-), four view presets, progress for the simulator,
// click-to-pick a line and a heavier highlight for one line.
//
// Performance: segments live in typed arrays; a frame is one stroked path per colour bucket. While
// the person interacts and the program has more than DECIMATE_ABOVE segments, only every n-th
// segment is drawn; the full path returns when interaction has been idle for IDLE_MS.

import { basis, VIEW_PRESETS } from './projection3d.js';

/**
 * @typedef {import('./analyze.js').Move} Move
 * @typedef {import('./machines.js').Machine} Machine
 * @typedef {'type'|'feed'|'layer'} ColourMode
 * @typedef {'iso'|'top'|'front'|'right'} ViewName
 */

const DECIMATE_ABOVE = 150_000;
/** Segments drawn per frame while interacting with a program above DECIMATE_ABOVE. */
const INTERACT_BUDGET = 50_000;
const IDLE_MS = 160;
const PICK_PX = 12;
const DRAG_PX = 4;
const BUCKETS = 5;
/** Bucket index of rapid and travel moves: always dashed and dimmed, in every colour mode. */
const TRAVEL = BUCKETS;
const PALETTE = ['--gc-tp-c0', '--gc-tp-c1', '--gc-tp-c2', '--gc-tp-c3', '--gc-tp-c4'];
const THEME_VARS = [
  ...PALETTE,
  '--gc-tp-travel',
  '--gc-tp-box',
  '--gc-tp-hi',
  '--gc-tp-pos',
  '--gc-tp-bg',
];
const VIEWS = /** @type {ViewName[]} */ (['iso', 'top', 'front', 'right']);

/** @param {string} tag @param {string} [cls] */
const el = (tag, cls) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
};

const clamp = (/** @type {number} */ v, /** @type {number} */ lo, /** @type {number} */ hi) =>
  Math.min(hi, Math.max(lo, v));

/**
 * @param {HTMLElement} host
 * @param {{ t: (key: string, p?: object) => string, onPickLine: (n: number) => void }} o
 */
export function createToolpathView(host, o) {
  const { t, onPickLine } = o;
  const ac = new AbortController();
  const { signal } = ac;
  let destroyed = false;

  const root = el('div', 'gc-tp');
  const stage = el('div', 'gc-tp-stage');
  const canvas = el('canvas', 'gc-tp-canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', t('gcode.tp.label'));
  const keyHint = el('span', 'mn-sr-only');
  keyHint.id = `gc-tp-keys-${Math.random().toString(36).slice(2, 8)}`;
  keyHint.textContent = t('gcode.tp.keys');
  canvas.setAttribute('aria-describedby', keyHint.id);
  const empty = el('p', 'gc-tp-empty');
  empty.textContent = t('gcode.tp.empty');
  stage.append(canvas, empty, keyHint);

  const bar = el('div', 'gc-tp-bar');
  const seg = el('div', 'mn-seg gc-tp-views');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', t('gcode.tp.views'));
  /** @type {Record<string, HTMLButtonElement>} */
  const viewButtons = {};
  for (const v of VIEWS) {
    const b = el('button');
    b.type = 'button';
    b.textContent = t(`gcode.tp.view.${v}`);
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => api.setView(v), { signal });
    viewButtons[v] = b;
    seg.append(b);
  }
  const zoomGroup = el('div', 'gc-tp-zoom');
  zoomGroup.setAttribute('role', 'group');
  zoomGroup.setAttribute('aria-label', t('gcode.tp.zoom'));
  /** @param {string} text @param {string} key @param {() => void} fn */
  const tool = (text, key, fn) => {
    const b = el('button', 'mn-btn gc-tp-tool');
    b.type = 'button';
    b.textContent = text;
    b.setAttribute('aria-label', t(key));
    b.title = t(key);
    b.addEventListener('click', fn, { signal });
    return b;
  };
  zoomGroup.append(
    tool('−', 'gcode.tp.zoomOut', () => zoomBy(1 / 1.25)),
    tool('+', 'gcode.tp.zoomIn', () => zoomBy(1.25)),
    tool(t('gcode.tp.fit'), 'gcode.tp.fitLabel', () => fit()),
  );
  bar.append(seg, zoomGroup);
  const legend = el('p', 'gc-tp-legend');
  root.append(stage, bar, legend);
  host.append(root);

  const ctx = canvas.getContext('2d');

  // ---- state
  /** @type {Move[]} */
  let moves = [];
  let count = 0;
  let progress = 0;
  /** @type {Float32Array} x1 y1 z1 x2 y2 z2 per move */
  let seg6 = new Float32Array(0);
  /** @type {Uint8Array} colour bucket per move in the current mode */
  let bucket = new Uint8Array(0);
  /** @type {ColourMode} */
  let mode = 'type';
  /** @type {number | null} */
  let hlLine = null;
  /** @type {number[]} */
  let hlIdx = [];
  let feedRange = [0, 0];
  /** @type {{ min: number[], max: number[] }} */
  let box = { min: [0, 0, 0], max: [100, 100, 100] };
  /** @type {{ min: number[], max: number[] }} */
  let fitBox = box;
  /** @type {import('./projection3d.js').Camera} */
  const cam = {
    yaw: VIEW_PRESETS.iso.yaw,
    pitch: VIEW_PRESETS.iso.pitch,
    zoom: 1,
    target: [50, 50, 50],
  };
  let fitZoom = 1;
  let size = { w: 300, h: 225 };
  let dpr = 1;
  let interacting = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let idleTimer;
  let raf = 0;
  /** @type {Record<string, string>} */
  let colours = {};

  // ---- theme colours (custom properties resolved by the browser, so any CSS colour works)
  function readColours() {
    const cs = getComputedStyle(root);
    colours = {};
    for (const name of THEME_VARS) colours[name] = cs.getPropertyValue(name).trim() || 'CanvasText';
    requestDraw();
  }
  const mql = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
  mql?.addEventListener('change', readColours, { signal });
  const themeObserver = new MutationObserver(readColours);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'class'],
  });

  // ---- geometry preparation
  const numberFormat = () =>
    new Intl.NumberFormat(globalThis.mnI18n?.locale || undefined, { maximumFractionDigits: 1 });

  /** @param {Move[]} list @param {{ min: number[], max: number[] } | null} bbox @param {Machine | null} machine */
  function prepare(list, bbox, machine) {
    moves = list;
    count = list.length;
    progress = count;
    seg6 = new Float32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const m = list[i];
      const k = i * 6;
      seg6[k] = m.from[0];
      seg6[k + 1] = m.from[1];
      seg6[k + 2] = m.from[2] ?? 0;
      seg6[k + 3] = m.to[0];
      seg6[k + 4] = m.to[1];
      seg6[k + 5] = m.to[2] ?? 0;
    }
    const work = machine?.work;
    const wbox = work ? { min: work.min.slice(), max: work.max.slice() } : null;
    const bb = bbox ? { min: bbox.min.slice(), max: bbox.max.slice() } : null;
    box = wbox ?? bb ?? { min: [0, 0, 0], max: [100, 100, 100] };
    fitBox = box;
    if (wbox && bb) {
      // Whole machine when the part is a sizeable share of it, else the part alone.
      const diag = (/** @type {{ min: number[], max: number[] }} */ b) =>
        Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
      const union = {
        min: wbox.min.map((v, i) => Math.min(v, bb.min[i])),
        max: wbox.max.map((v, i) => Math.max(v, bb.max[i])),
      };
      fitBox = diag(bb) >= 0.15 * diag(union) ? union : bb;
    } else if (bb) fitBox = bb;
    // A flat or single-point part still needs an extent to fit.
    fitBox = {
      min: fitBox.min.slice(),
      max: fitBox.max.map((v, i) => (v - fitBox.min[i] < 1e-6 ? v + 1 : v)),
    };
    applyColours();
    hlIdx = lineIndices(hlLine);
    legend.hidden = false;
    empty.hidden = count > 0;
    canvas.setAttribute('aria-label', summary(bb));
    fit();
  }

  /** @param {{ min: number[], max: number[] } | null} bb */
  function summary(bb) {
    if (!bb || count === 0) return t('gcode.tp.label');
    const f = numberFormat();
    return t('gcode.tp.summary', {
      moves: f.format(count),
      x0: f.format(bb.min[0]),
      x1: f.format(bb.max[0]),
      y0: f.format(bb.min[1]),
      y1: f.format(bb.max[1]),
      z0: f.format(bb.min[2]),
      z1: f.format(bb.max[2]),
    });
  }

  function applyColours() {
    bucket = new Uint8Array(count);
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    if (mode === 'feed') {
      for (const m of moves) {
        if (m.kind === 'rapid' || m.kind === 'travel') continue;
        if (m.feed < lo) lo = m.feed;
        if (m.feed > hi) hi = m.feed;
      }
      if (lo > hi) lo = hi = 0;
      feedRange = [lo, hi];
    }
    for (let i = 0; i < count; i++) {
      const m = moves[i];
      if (m.kind === 'rapid' || m.kind === 'travel') bucket[i] = TRAVEL;
      else if (mode === 'type') bucket[i] = m.kind === 'extrude' ? 2 : 0;
      else if (mode === 'feed') {
        bucket[i] =
          hi > lo ? Math.min(BUCKETS - 1, Math.floor(((m.feed - lo) / (hi - lo)) * BUCKETS)) : 0;
      } else bucket[i] = Math.abs(m.layer | 0) % BUCKETS;
    }
    const f = numberFormat();
    legend.textContent =
      mode === 'feed'
        ? t('gcode.tp.legend.feed', { min: f.format(feedRange[0]), max: f.format(feedRange[1]) })
        : t(`gcode.tp.legend.${mode}`);
  }

  /** @param {number | null} n */
  function lineIndices(n) {
    /** @type {number[]} */
    const out = [];
    if (n == null) return out;
    for (let i = 0; i < count; i++) if (moves[i].line === n) out.push(i);
    return out;
  }

  // ---- camera
  function fit() {
    const b = fitBox;
    cam.target = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2);
    computeFitZoom();
    cam.zoom = fitZoom;
    requestDraw();
  }

  /** Zoom at which the fit box fills the canvas from the current angle. */
  function computeFitZoom() {
    const b = fitBox;
    const probe = { ...cam, zoom: 1 };
    const bs = basis(probe);
    let mx = 1e-9;
    let my = 1e-9;
    for (const x of [b.min[0], b.max[0]]) {
      for (const y of [b.min[1], b.max[1]]) {
        for (const z of [b.min[2], b.max[2]]) {
          const dx = x - cam.target[0];
          const dy = y - cam.target[1];
          const dz = z - cam.target[2];
          mx = Math.max(mx, Math.abs(bs.r[0] * dx + bs.r[1] * dy + bs.r[2] * dz));
          my = Math.max(my, Math.abs(bs.u[0] * dx + bs.u[1] * dy + bs.u[2] * dz));
        }
      }
    }
    const pad = 16;
    fitZoom = Math.max(1e-6, Math.min((size.w / 2 - pad) / mx, (size.h / 2 - pad) / my));
  }

  /** @param {number} factor */
  function zoomBy(factor) {
    cam.zoom = clamp(cam.zoom * factor, fitZoom * 0.1, fitZoom * 60);
    touch();
  }

  /** @param {number} dYaw @param {number} dPitch */
  function orbit(dYaw, dPitch) {
    cam.yaw = (((cam.yaw + dYaw) % 360) + 360) % 360;
    cam.pitch = clamp(cam.pitch + dPitch, -90, 90);
    markView(null);
    touch();
  }

  /** @param {string | null} v */
  function markView(v) {
    for (const k of VIEWS) viewButtons[k].setAttribute('aria-pressed', String(k === v));
  }

  // ---- drawing
  function requestDraw() {
    if (destroyed || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      draw();
    });
  }

  /** Mark interaction: decimate until the person stops. */
  function touch() {
    interacting = true;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      interacting = false;
      requestDraw();
    }, IDLE_MS);
    requestDraw();
  }

  function draw() {
    if (destroyed || !ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    ctx.fillStyle = colours['--gc-tp-bg'] ?? 'Canvas';
    ctx.fillRect(0, 0, size.w, size.h);
    const b = basis(cam);
    const cx = size.w / 2;
    const cy = size.h / 2;
    const z = cam.zoom;
    const [tx, ty, tz] = cam.target;
    // Screen coordinates of a point, inlined so a frame allocates nothing.
    const sx = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ zz) =>
      cx + z * (b.r[0] * (x - tx) + b.r[1] * (y - ty) + b.r[2] * (zz - tz));
    const sy = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ zz) =>
      cy - z * (b.u[0] * (x - tx) + b.u[1] * (y - ty) + b.u[2] * (zz - tz));

    // Machine work box
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt'; // round caps make 100k+ separate segments 10x slower to rasterise
    ctx.setLineDash([]);
    ctx.strokeStyle = colours['--gc-tp-box'] ?? 'GrayText';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const corners = [];
    for (const zz of [box.min[2], box.max[2]]) {
      for (const [x, y] of [
        [box.min[0], box.min[1]],
        [box.max[0], box.min[1]],
        [box.max[0], box.max[1]],
        [box.min[0], box.max[1]],
      ]) {
        corners.push([sx(x, y, zz), sy(x, y, zz)]);
      }
    }
    for (let i = 0; i < 4; i++) {
      const n = (i + 1) % 4;
      ctx.moveTo(corners[i][0], corners[i][1]);
      ctx.lineTo(corners[n][0], corners[n][1]);
      ctx.moveTo(corners[4 + i][0], corners[4 + i][1]);
      ctx.lineTo(corners[4 + n][0], corners[4 + n][1]);
      ctx.moveTo(corners[i][0], corners[i][1]);
      ctx.lineTo(corners[4 + i][0], corners[4 + i][1]);
    }
    ctx.stroke();

    // Moves
    const limit = Math.min(progress, count);
    const step = interacting && limit > DECIMATE_ABOVE ? Math.ceil(limit / INTERACT_BUDGET) : 1;
    ctx.lineWidth = 1.25;
    for (let k = 0; k <= BUCKETS; k++) {
      const travel = k === TRAVEL;
      ctx.strokeStyle = colours[travel ? '--gc-tp-travel' : PALETTE[k]] ?? 'CanvasText';
      ctx.setLineDash(travel ? [4, 4] : []);
      ctx.beginPath();
      let any = false;
      for (let i = 0; i < limit; i += step) {
        if (bucket[i] !== k) continue;
        const j = i * 6;
        ctx.moveTo(sx(seg6[j], seg6[j + 1], seg6[j + 2]), sy(seg6[j], seg6[j + 1], seg6[j + 2]));
        ctx.lineTo(
          sx(seg6[j + 3], seg6[j + 4], seg6[j + 5]),
          sy(seg6[j + 3], seg6[j + 4], seg6[j + 5]),
        );
        any = true;
      }
      if (any) ctx.stroke();
    }
    ctx.setLineDash([]);

    // Highlighted line
    if (hlIdx.length > 0) {
      ctx.strokeStyle = colours['--gc-tp-hi'] ?? 'Highlight';
      ctx.lineWidth = 3.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const i of hlIdx) {
        if (i >= limit) break;
        const j = i * 6;
        ctx.moveTo(sx(seg6[j], seg6[j + 1], seg6[j + 2]), sy(seg6[j], seg6[j + 1], seg6[j + 2]));
        ctx.lineTo(
          sx(seg6[j + 3], seg6[j + 4], seg6[j + 5]),
          sy(seg6[j + 3], seg6[j + 4], seg6[j + 5]),
        );
      }
      ctx.stroke();
    }

    // Tool position at the progress mark
    if (limit > 0 && limit < count) {
      const j = (limit - 1) * 6;
      const x = sx(seg6[j + 3], seg6[j + 4], seg6[j + 5]);
      const y = sy(seg6[j + 3], seg6[j + 4], seg6[j + 5]);
      ctx.fillStyle = colours['--gc-tp-pos'] ?? 'Highlight';
      ctx.strokeStyle = colours['--gc-tp-bg'] ?? 'Canvas';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  // ---- picking
  /** @param {number} px @param {number} py */
  function pick(px, py) {
    const limit = Math.min(progress, count);
    const b = basis(cam);
    let best = -1;
    let bestD = PICK_PX * PICK_PX;
    const [tx, ty, tz] = cam.target;
    for (let i = 0; i < limit; i++) {
      const j = i * 6;
      const ax =
        size.w / 2 +
        cam.zoom *
          (b.r[0] * (seg6[j] - tx) + b.r[1] * (seg6[j + 1] - ty) + b.r[2] * (seg6[j + 2] - tz));
      const ay =
        size.h / 2 -
        cam.zoom *
          (b.u[0] * (seg6[j] - tx) + b.u[1] * (seg6[j + 1] - ty) + b.u[2] * (seg6[j + 2] - tz));
      const bx =
        size.w / 2 +
        cam.zoom *
          (b.r[0] * (seg6[j + 3] - tx) + b.r[1] * (seg6[j + 4] - ty) + b.r[2] * (seg6[j + 5] - tz));
      const by =
        size.h / 2 -
        cam.zoom *
          (b.u[0] * (seg6[j + 3] - tx) + b.u[1] * (seg6[j + 4] - ty) + b.u[2] * (seg6[j + 5] - tz));
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const u = len2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1) : 0;
      const ex = ax + u * dx - px;
      const ey = ay + u * dy - py;
      const d = ex * ex + ey * ey;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  // ---- pointer, wheel, keyboard
  /** @type {Map<number, { x: number, y: number }>} */
  const pointers = new Map();
  let moved = 0;
  let pinchDist = 0;
  /** @param {PointerEvent} e */
  const local = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // A synthetic or already ended pointer cannot be captured; dragging still works.
      }
      pointers.set(e.pointerId, local(e));
      if (pointers.size === 1) moved = 0;
      else {
        moved = DRAG_PX + 1;
        const [a, c] = [...pointers.values()];
        pinchDist = Math.hypot(a.x - c.x, a.y - c.y);
      }
    },
    { signal },
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      const p = local(e);
      pointers.set(e.pointerId, p);
      if (pointers.size === 1) {
        const dx = p.x - prev.x;
        const dy = p.y - prev.y;
        moved += Math.abs(dx) + Math.abs(dy);
        if (moved > DRAG_PX) orbit(-dx * 0.4, dy * 0.4);
      } else if (pointers.size === 2) {
        const [a, c] = [...pointers.values()];
        const d = Math.hypot(a.x - c.x, a.y - c.y);
        if (pinchDist > 0 && d > 0) zoomBy(d / pinchDist);
        pinchDist = d;
      }
    },
    { signal },
  );
  /** @param {PointerEvent} e */
  const release = (e) => {
    const wasSingle = pointers.size === 1;
    const p = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    if (pointers.size === 1) moved = DRAG_PX + 1;
    if (e.type === 'pointerup' && wasSingle && p && moved <= DRAG_PX) {
      const i = pick(p.x, p.y);
      if (i >= 0) onPickLine(moves[i].line);
    }
  };
  canvas.addEventListener('pointerup', release, { signal });
  canvas.addEventListener('pointercancel', release, { signal });
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      zoomBy(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)));
    },
    { signal, passive: false },
  );
  canvas.addEventListener(
    'keydown',
    (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const step = e.shiftKey ? 15 : 5;
      switch (e.key) {
        case 'ArrowLeft':
          orbit(step, 0);
          break;
        case 'ArrowRight':
          orbit(-step, 0);
          break;
        case 'ArrowUp':
          orbit(0, step);
          break;
        case 'ArrowDown':
          orbit(0, -step);
          break;
        case '+':
        case '=':
          zoomBy(1.25);
          break;
        case '-':
        case '_':
          zoomBy(1 / 1.25);
          break;
        case '0':
          fit();
          break;
        default:
          return;
      }
      e.preventDefault();
    },
    { signal },
  );

  // ---- size
  function resize() {
    const r = stage.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width));
    const h = Math.max(1, Math.round(r.height));
    const ratio = globalThis.devicePixelRatio || 1;
    if (w === size.w && h === size.h && ratio === dpr && canvas.width === Math.round(w * ratio))
      return;
    size = { w, h };
    dpr = ratio;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    // Keep the framing proportional when the width changes.
    const rel = cam.zoom / fitZoom;
    computeFitZoom();
    cam.zoom = fitZoom * rel;
    requestDraw();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(stage);

  // ---- public API
  const api = {
    /** @param {Move[]} list @param {{ min: number[], max: number[] } | null} bbox @param {Machine | null} machine */
    setMoves(list, bbox, machine) {
      if (destroyed) return;
      prepare(list, bbox, machine);
    },
    /** @param {ColourMode} m */
    setColourMode(m) {
      if (destroyed || (m !== 'type' && m !== 'feed' && m !== 'layer')) return;
      mode = m;
      applyColours();
      requestDraw();
    },
    /** @param {number} n number of moves drawn */
    setProgress(n) {
      if (destroyed) return;
      progress = clamp(Math.round(Number(n)) || 0, 0, count);
      requestDraw();
    },
    /** @param {number | null} n 1-based source line */
    highlightLine(n) {
      if (destroyed) return;
      hlLine = n;
      hlIdx = lineIndices(n);
      requestDraw();
    },
    /** @param {ViewName} v */
    setView(v) {
      if (destroyed || !VIEW_PRESETS[v]) return;
      cam.yaw = VIEW_PRESETS[v].yaw;
      cam.pitch = VIEW_PRESETS[v].pitch;
      markView(v);
      fit();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      ac.abort();
      ro.disconnect();
      themeObserver.disconnect();
      clearTimeout(idleTimer);
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      pointers.clear();
      moves = [];
      seg6 = new Float32Array(0);
      bucket = new Uint8Array(0);
      hlIdx = [];
      root.remove();
    },
  };

  markView('iso');
  readColours();
  resize();
  prepare([], null, null);
  return api;
}
