import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildIndex, SYNONYMS, search, sections } from '../js/docs/search.js';

const docs = JSON.parse(readFileSync(new URL('../docs/index.json', import.meta.url), 'utf8'));
const index = buildIndex(docs);

describe('docs search', () => {
  it('finds the spindle article for an English question', () => {
    expect(search(index, 'how do I stop the spindle', { lang: 'en' })[0].id).toBe('spindle');
  });

  it('tolerates a typo (trigram fallback)', () => {
    expect(search(index, 'Vorshub', { lang: 'de' })[0].id).toBe('feed');
  });

  it('expands synonyms across concepts', () => {
    const ids = search(index, 'Geschwindigkeit beim Fräsen', { lang: 'de' })
      .slice(0, 3)
      .map((h) => h.id);
    expect(ids).toContain('feed');
  });

  it('returns nothing for nonsense and empty queries', () => {
    expect(search(index, 'xyzzy')).toEqual([]);
    expect(search(index, '')).toEqual([]);
    expect(search(index, '   ')).toEqual([]);
  });

  it('returns hits with title, group, score and snippet, in the requested language', () => {
    const hits = search(index, 'arc radius', { lang: 'en', limit: 3 });
    expect(hits.length).toBeLessThanOrEqual(3);
    expect(hits[0]).toMatchObject({ id: expect.any(String), title: expect.any(String) });
    expect(typeof hits[0].score).toBe('number');
    expect(typeof hits[0].snippet).toBe('string');
    const de = search(index, 'Bogen Radius', { lang: 'de' });
    expect(de[0].id).toBe('g2-g3');
  });

  it('finds a lint article by its message words', () => {
    const ids = search(index, 'extrude cold nozzle', { lang: 'en' })
      .slice(0, 3)
      .map((h) => h.id);
    expect(ids).toContain('lint-extrude_cold');
  });

  it('exports concept groups in both languages and a sections helper', () => {
    expect(SYNONYMS.some((g) => g.includes('vorschub') && g.includes('speed'))).toBe(true);
    const s = sections({
      id: 'x',
      lang: 'en',
      title: 'T',
      body: 'intro\n\n## A\nalpha\n\n## B\nbeta',
    });
    expect(s.map((x) => x.heading)).toEqual(['T', 'A', 'B']);
    expect(s[1].text).toBe('alpha');
  });
});
