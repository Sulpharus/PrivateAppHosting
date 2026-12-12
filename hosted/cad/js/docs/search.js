// Search over the bilingual docs: BM25 with field weights, stop-words, light stemming,
// query expansion through concept groups and a trigram fallback for typos. Pure: it runs in the
// browser and in node.

/**
 * @typedef {{ id: string, lang: 'de'|'en', title: string, group: string, tags: string[], synonyms: string[], status?: string, body: string }} Doc
 * @typedef {{ id: string, title: string, group: string, score: number, snippet: string }} Hit
 * @typedef {{ doc: Doc, len: number, tf: Map<string, number>, sentences: string[] }} Entry
 * @typedef {{ entries: Entry[], df: Map<string, number>, avgdl: number, vocab: string[], grams: Map<string, Set<string>> }} LangIndex
 * @typedef {{ langs: Record<string, LangIndex> }} Index
 */

const K1 = 1.2;
const B = 0.75;
const W_TITLE = 3;
const W_TAG = 2;
const W_SYN = 2;
const W_BODY = 1;
/** Weight of a term that came from a synonym group instead of the query itself. */
const EXPAND_WEIGHT = 0.6;
const FUZZY_MIN = 0.3;
const FUZZY_TOP = 3;

/** Concept groups, both languages. Entries are plain words; phrases are split into words. */
export const SYNONYMS = [
  ['feed', 'feedrate', 'vorschub', 'geschwindigkeit', 'speed', 'tempo', 'schnell', 'fast', 'f'],
  ['spindle', 'spindel', 'fräser', 'router', 'drehzahl', 'rpm', 'oberfräse', 'motor'],
  ['stop', 'stoppen', 'halt', 'anhalten', 'abschalten', 'ausschalten', 'off', 'aus', 'm5'],
  ['start', 'starten', 'einschalten', 'on', 'an', 'm3'],
  ['arc', 'bogen', 'kreis', 'circle', 'circular', 'kreisbogen', 'radius', 'g2', 'g3'],
  ['rapid', 'eilgang', 'positionieren', 'g0'],
  ['linear', 'gerade', 'line', 'g1'],
  ['inch', 'zoll', 'metric', 'millimeter', 'mm', 'units', 'einheiten', 'g20', 'g21'],
  ['absolute', 'absolut', 'relative', 'relativ', 'incremental', 'inkremental', 'g90', 'g91'],
  ['temperature', 'temperatur', 'heat', 'heizen', 'hotend', 'nozzle', 'düse', 'bed', 'heizbett'],
  ['extrude', 'extrusion', 'extrudieren', 'filament', 'plastic', 'kunststoff'],
  ['home', 'homing', 'referenzfahrt', 'referenzieren', 'g28', 'endstop'],
  ['limit', 'grenze', 'bounds', 'bereich', 'arbeitsbereich', 'travel', 'verfahrweg', 'workspace'],
  ['laser', 'brenner', 'dynamic', 'dynamisch'],
  ['patch', 'änderung', 'edit', 'bearbeiten', 'assistant', 'assistent', 'ki', 'ai'],
  ['export', 'download', 'speichern', 'save', 'datei', 'file'],
  ['simulator', 'simulation', 'vorschau', 'preview', 'werkzeugweg', 'toolpath', 'zeit', 'time'],
  ['error', 'fehler', 'warning', 'warnung', 'problem', 'diagnose', 'lint', 'linter', 'prüfen'],
  ['number', 'zahl', 'nummer', 'value', 'wert', 'invalid', 'ungültig'],
  ['printer', 'drucker', 'printing', 'drucken', '3d', 'bambu', 'a2l', 'fdm'],
  ['cnc', 'fräse', 'fräsen', 'milling', 'lowrider', 'fluidnc', 'grbl'],
  ['head', 'kopf', 'werkzeug', 'tool', 'aufsatz', 'tuft', 'pnp', 'pyro', 'otk', 'rotary'],
  ['comment', 'kommentar', 'semicolon', 'semikolon'],
];

const STOP_DE = new Set(
  'der die das den dem des ein eine einen einem einer eines und oder aber nicht kein keine ist sind war wird werden wie was wo wann wer warum wenn dass daß zu zum zur im in am an auf aus bei beim mit von vom für fuer über um als auch noch nur schon ich du er sie es wir ihr man mich mir dich dir sich kann können soll sollen muss müssen hat haben hatte sein seine dieser diese dieses'.split(
    ' ',
  ),
);
const STOP_EN = new Set(
  'a an the and or but not no is are was were be been being how what where when who why which if that this these those to of in on at by for with from as it its i you he she we they me my your do does did done can could should would will shall may might must have has had there here so than then about into out up down over under also just only'.split(
    ' ',
  ),
);

/** @param {string} t @param {string} lang */
function stem(t, lang) {
  if (t.length < 5 || /\d/.test(t)) return t;
  const rules =
    lang === 'de'
      ? ['ungen', 'ung', 'ern', 'en', 'er', 'es', 'em', 'e', 'n', 's']
      : ['ings', 'ing', 'ies', 'ed', 'es', 'ly', 's'];
  for (const r of rules) {
    if (t.endsWith(r) && t.length - r.length >= 3) return t.slice(0, -r.length);
  }
  return t;
}

/**
 * @param {string} text
 * @param {string} lang
 * @returns {string[]}
 */
function tokenize(text, lang) {
  const stop = lang === 'de' ? STOP_DE : STOP_EN;
  const out = [];
  for (const raw of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (stop.has(raw)) continue;
    out.push(stem(raw, lang));
  }
  return out;
}

/** Stems for synonym lookup, language independent: both stemmers' outputs map to one concept. */
const GROUP_OF = new Map();
SYNONYMS.forEach((g, i) => {
  for (const w of g) {
    for (const lang of ['de', 'en']) {
      for (const tok of tokenize(w, lang)) {
        const set = GROUP_OF.get(tok) ?? new Set();
        set.add(i);
        GROUP_OF.set(tok, set);
      }
    }
    for (const tok of w.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      const set = GROUP_OF.get(tok) ?? new Set();
      set.add(i);
      GROUP_OF.set(tok, set);
    }
  }
});

/** @param {string} term @param {string} lang @returns {string[]} */
function expand(term, lang) {
  const groups = GROUP_OF.get(term);
  if (!groups) return [];
  const out = new Set();
  for (const i of groups) {
    for (const w of SYNONYMS[i])
      for (const tok of tokenize(w, lang)) if (tok !== term) out.add(tok);
  }
  return [...out];
}

/** @param {string} t */
function trigrams(t) {
  const p = `  ${t} `;
  const s = new Set();
  for (let i = 0; i + 3 <= p.length; i++) s.add(p.slice(i, i + 3));
  return s;
}

/** @param {Set<string>} a @param {Set<string>} b */
function jaccard(a, b) {
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Splits an article into sections at `##` headings; text before the first heading gets the title.
 * @param {{ title: string, body: string }} doc
 * @returns {{ heading: string, text: string }[]}
 */
export function sections(doc) {
  const out = [];
  let heading = doc.title;
  /** @type {string[]} */
  let lines = [];
  const flush = () => {
    const text = lines.join('\n').trim();
    if (text) out.push({ heading, text });
  };
  for (const line of doc.body.split(/\r?\n/)) {
    const m = /^#{1,3}\s+(.*)$/.exec(line);
    if (m) {
      flush();
      heading = m[1].trim();
      lines = [];
    } else lines.push(line);
  }
  flush();
  return out;
}

/** @param {Doc[]} docs @param {string} lang @returns {LangIndex} */
function buildLang(docs, lang) {
  /** @type {Entry[]} */
  const entries = [];
  /** @type {Map<string, number>} */
  const df = new Map();
  let total = 0;
  for (const doc of docs) {
    /** @type {Map<string, number>} */
    const tf = new Map();
    let len = 0;
    /** @param {string} text @param {number} w */
    const add = (text, w) => {
      for (const t of tokenize(text, lang)) {
        tf.set(t, (tf.get(t) ?? 0) + w);
        len += w;
      }
    };
    add(doc.title, W_TITLE);
    add((doc.tags ?? []).join(' '), W_TAG);
    add((doc.synonyms ?? []).join(' '), W_SYN);
    add(doc.body, W_BODY);
    for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    total += len;
    entries.push({
      doc,
      len,
      tf,
      sentences: doc.body
        .split(/\n+/)
        .map((s) => s.replace(/^[#>*\-\s]+/, '').trim())
        .filter((s) => s.length > 0 && !s.startsWith('```')),
    });
  }
  const vocab = [...df.keys()];
  /** @type {Map<string, Set<string>>} */
  const grams = new Map();
  for (const v of vocab) {
    for (const g of trigrams(v)) {
      const set = grams.get(g) ?? new Set();
      set.add(v);
      grams.set(g, set);
    }
  }
  return { entries, df, avgdl: entries.length ? total / entries.length : 1, vocab, grams };
}

/**
 * @param {Doc[]} docs
 * @returns {Index}
 */
export function buildIndex(docs) {
  /** @type {Record<string, LangIndex>} */
  const langs = {};
  for (const lang of ['de', 'en']) {
    langs[lang] = buildLang(
      docs.filter((d) => d.lang === lang),
      lang,
    );
  }
  return { langs };
}

/** Terms of the vocabulary that look like `term`, best first. @param {LangIndex} li @param {string} term */
function fuzzy(li, term) {
  const g = trigrams(term);
  /** @type {Set<string>} */
  const cands = new Set();
  for (const x of g) for (const v of li.grams.get(x) ?? []) cands.add(v);
  /** @type {[string, number][]} */
  const scored = [];
  for (const v of cands) {
    const s = jaccard(g, trigrams(v));
    if (s >= FUZZY_MIN) scored.push([v, s]);
  }
  scored.sort((a, b) => b[1] - a[1]);
  return scored.slice(0, FUZZY_TOP);
}

/** @param {Entry} e @param {Set<string>} terms */
function snippetOf(e, terms) {
  let best = '';
  let bestN = 0;
  for (const s of e.sentences) {
    const toks = new Set(tokenize(s, e.doc.lang));
    let n = 0;
    for (const t of terms) if (toks.has(t)) n++;
    if (n > bestN) {
      best = s;
      bestN = n;
    }
  }
  const text = best || e.sentences[0] || '';
  return text.length > 180 ? `${text.slice(0, 177)}...` : text;
}

/**
 * @param {Index} index
 * @param {string} query
 * @param {{ lang?: 'de'|'en', limit?: number }} [o]
 * @returns {Hit[]}
 */
export function search(index, query, o = {}) {
  const limit = o.limit ?? 8;
  const langs = o.lang ? [o.lang] : ['de', 'en'];
  /** @type {Map<string, Hit>} */
  const best = new Map();
  for (const lang of langs) {
    const li = index.langs[lang];
    if (!li || li.entries.length === 0) continue;
    const base = [...new Set(tokenize(query, lang))];
    if (base.length === 0) continue;
    /** @type {Map<string, number>} */
    const weights = new Map();
    /** @param {string} t @param {number} w */
    const put = (t, w) => weights.set(t, Math.max(weights.get(t) ?? 0, w));
    for (const t of base) {
      let exact = li.df.has(t);
      if (exact) put(t, 1);
      for (const x of expand(t, lang)) {
        if (li.df.has(x)) {
          put(x, EXPAND_WEIGHT);
          exact = true;
        }
      }
      if (!exact) for (const [v, s] of fuzzy(li, t)) put(v, s);
    }
    if (weights.size === 0) continue;
    const n = li.entries.length;
    const terms = new Set(weights.keys());
    for (const e of li.entries) {
      let score = 0;
      for (const [t, w] of weights) {
        const f = e.tf.get(t);
        if (!f) continue;
        const d = li.df.get(t) ?? 0;
        const idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
        score += w * idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * e.len) / li.avgdl)));
      }
      if (score <= 0) continue;
      const prev = best.get(e.doc.id);
      if (prev && prev.score >= score) continue;
      best.set(e.doc.id, {
        id: e.doc.id,
        title: e.doc.title,
        group: e.doc.group,
        score,
        snippet: snippetOf(e, terms),
      });
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}
