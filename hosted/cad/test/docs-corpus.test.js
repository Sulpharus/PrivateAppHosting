import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DIALECT_IDS, DOC_IDS, getDialect } from '../js/gcode/dialects.js';
import { LINT_CODES } from '../js/gcode/lint.js';
import { buildDocsIndex, loadDocs } from '../scripts/build-docs-index.mjs';

const docs = loadDocs();
const byLang = (lang) => new Map(docs.filter((d) => d.lang === lang).map((d) => [d.id, d]));
const de = byLang('de');
const en = byLang('en');
const GROUPS = ['basics', 'motion', 'machine', 'lint', 'tools'];

describe('docs corpus', () => {
  it('has front matter with title, group and tags on every article', () => {
    expect(docs.length).toBeGreaterThan(20);
    for (const d of docs) {
      expect(d.title, `${d.lang}/${d.id} title`).toBeTruthy();
      expect(GROUPS, `${d.lang}/${d.id} group`).toContain(d.group);
      expect(Array.isArray(d.tags) && d.tags.length > 0, `${d.lang}/${d.id} tags`).toBe(true);
      expect(Array.isArray(d.synonyms), `${d.lang}/${d.id} synonyms`).toBe(true);
      expect(d.body.length, `${d.lang}/${d.id} body`).toBeGreaterThan(80);
    }
  });

  it('has an English twin for every German article and the reverse', () => {
    expect([...de.keys()].sort()).toEqual([...en.keys()].sort());
  });

  it('covers the required articles and one lint article per code', () => {
    const required = [
      ...DOC_IDS,
      'simulator',
      'editor',
      'export',
      'ai-gcode',
      ...LINT_CODES.map((c) => `lint-${c}`),
    ];
    for (const id of required) {
      expect(de.has(id), `de/${id}`).toBe(true);
      expect(en.has(id), `en/${id}`).toBe(true);
    }
  });

  it('has every doc id referenced by a dialect command', () => {
    for (const dialectId of DIALECT_IDS) {
      for (const c of Object.values(getDialect(dialectId).commands)) {
        expect(en.has(c.doc), `${dialectId} ${c.code} -> ${c.doc}`).toBe(true);
        expect(de.has(c.doc), `${dialectId} ${c.code} -> ${c.doc}`).toBe(true);
      }
    }
  });

  it('marks vendor articles as unverified', () => {
    for (const id of ['bambu-a2l', 'fluidnc-lowrider', 'heads']) {
      expect(de.get(id)?.status).toBe('unverified');
      expect(en.get(id)?.status).toBe('unverified');
    }
  });

  it('keeps the committed index equal to a fresh build and small', () => {
    const committed = readFileSync(new URL('../docs/index.json', import.meta.url), 'utf8');
    expect(committed).toBe(buildDocsIndex());
    expect(committed.length).toBeLessThan(400 * 1024);
  });
});
