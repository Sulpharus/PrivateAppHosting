// Builds docs/index.json from docs/{de,en}/*.md. Run: node scripts/build-docs-index.mjs
// The browser fetches the JSON; a test checks the committed file equals a fresh build.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DOCS_DIR = fileURLToPath(new URL('../docs/', import.meta.url));
const LANGS = ['de', 'en'];

/** @param {string} v @returns {string|string[]} */
function value(v) {
  const s = v.trim();
  if (s.startsWith('[') && s.endsWith(']')) {
    return s
      .slice(1, -1)
      .split(',')
      .map((x) => x.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);
  }
  return s.replace(/^["']|["']$/g, '');
}

/**
 * @param {string} id
 * @param {'de'|'en'} lang
 * @param {string} text
 */
export function parseDoc(id, lang, text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text.replace(/^﻿/, ''));
  if (!m) throw new Error(`${lang}/${id}: missing front matter`);
  /** @type {Record<string, string|string[]>} */
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_]+)\s*:\s*(.*)$/.exec(line);
    if (kv) fm[kv[1]] = value(kv[2]);
  }
  const list = (/** @type {string|string[]|undefined} */ v) => (Array.isArray(v) ? v : []);
  const doc = {
    id,
    lang,
    title: typeof fm.title === 'string' ? fm.title : '',
    group: typeof fm.group === 'string' ? fm.group : '',
    tags: list(fm.tags),
    synonyms: list(fm.synonyms),
    ...(fm.status === 'unverified' ? { status: 'unverified' } : {}),
    body: m[2].trim(),
  };
  return doc;
}

/** @param {string} [dir] @returns {ReturnType<typeof parseDoc>[]} */
export function loadDocs(dir = DOCS_DIR) {
  const out = [];
  for (const lang of LANGS) {
    const files = readdirSync(`${dir}${lang}`)
      .filter((f) => f.endsWith('.md'))
      .sort();
    for (const f of files) {
      out.push(
        parseDoc(
          f.slice(0, -3),
          /** @type {'de'|'en'} */ (lang),
          readFileSync(`${dir}${lang}/${f}`, 'utf8'),
        ),
      );
    }
  }
  return out;
}

/** @param {string} [dir] @returns {string} the JSON text of docs/index.json */
export function buildDocsIndex(dir = DOCS_DIR) {
  return `[\n${loadDocs(dir)
    .map((d) => JSON.stringify(d))
    .join(',\n')}\n]\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const json = buildDocsIndex();
  writeFileSync(`${DOCS_DIR}index.json`, json);
  console.log(`docs/index.json: ${json.length} bytes`);
}
