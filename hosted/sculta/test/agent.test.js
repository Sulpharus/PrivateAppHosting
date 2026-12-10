import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildSystem,
  cleanHistory,
  extractScript,
  extractTopics,
  runAgent,
  stripCode,
  userTurn,
} from '../js/agent.js';
import { exportAll, getEngine, partNames, renderView, runScript } from '../js/engine.js';

const wasm = readFileSync(new URL('../vendor/sculta.wasm', import.meta.url));

beforeAll(async () => {
  await getEngine(wasm);
});

const fence = (code) => `Eine Platte.\n\`\`\`sculta\n${code}\n\`\`\``;
const PLATE = 'units("mm")\nplate = box(40, 20, 4) | cut(cyl(5, 10))';

describe('reading answers', () => {
  it('takes the last code block and strips code from the text', () => {
    const text = `Erst.\n\`\`\`\nold\n\`\`\`\nDann.\n\`\`\`sculta\nnew = box(1,1,1)\n\`\`\``;
    expect(extractScript(text)).toBe('new = box(1,1,1)');
    expect(stripCode(text)).toBe('Erst.\n\nDann.');
    expect(extractScript('nur Text')).toBeNull();
  });
  it('reads topic requests and ignores unknown ones', () => {
    expect(extractTopics('TOPIC: curves\nTOPIC: nonsense\ntopic: deform')).toEqual([
      'curves',
      'deform',
    ]);
  });
  it('shows the current script to the model', () => {
    expect(userTurn({ script: 'a = box(1,1,1)', request: 'größer', lang: 'de' })).toContain(
      'a = box(1,1,1)',
    );
    expect(userTurn({ script: '', request: 'x', lang: 'en' })).toContain('Answer in English');
  });
  it('puts the engine spec and the unit in the system prompt', async () => {
    const spec = (await getEngine()).spec();
    const system = buildSystem({ spec, unit: 'mm' });
    expect(system).toContain('Sculta-Pipe');
    expect(system).toContain('units("mm")');
    expect(system).toContain(spec);
    for (const rule of ['on(base, gap=0)', 'These do NOT exist', '180/z2', 'TOPIC: <name>'])
      expect(system).toContain(rule);
  });
});

describe('history', () => {
  it('drops errors, leading assistant turns and repeated roles', () => {
    const h = [
      { role: 'assistant', text: 'alt' },
      { role: 'user', text: 'a' },
      { role: 'assistant', text: 'KI nicht erreichbar', failed: true },
      { role: 'user', text: 'b' },
      { role: 'assistant', text: 'ok', script: 'x = box(1,1,1)' },
      { role: 'user', text: 'lone' },
    ];
    expect(cleanHistory(h)).toEqual([
      { role: 'user', content: 'a\nb' },
      { role: 'assistant', content: 'ok' },
    ]);
  });
});

describe('the real engine', () => {
  it('runs a script, lints it, renders and exports', async () => {
    const result = await runScript(PLATE, { unit: 'mm' });
    expect(result.ok).toBe(true);
    expect(partNames(result)).toEqual(['plate']);
    expect(result.obs.parts.plate.watertight).toBe(true);
    const png = renderView(result, { view: 'iso', size: 256 });
    expect([...png.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    for (const format of ['glb', 'stl', 'step', '3mf', 'obj', 'svg', 'png'])
      expect(exportAll(result, format).length).toBeGreaterThan(100);
    result.session.free();
  });
  it('returns the engine error with its hint', async () => {
    const result = await runScript('y = foo(3)');
    expect(result.ok).toBe(false);
    expect(result.error).toContain("did you mean 'box'");
  });
  it('treats a skin-thin cut as an error (strict)', async () => {
    const result = await runScript('z = box(1,1,1) | cut(box(1,1,1))');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('empty result');
  });
});

describe('the loop', () => {
  const run = (script) => runScript(script, { unit: 'mm' });
  const scripted = (...answers) => {
    const seen = [];
    const chat = async (messages) => {
      seen.push(messages.map((m) => ({ ...m })));
      return answers[seen.length - 1];
    };
    return { chat, seen };
  };

  it('feeds the engine error back and ends with a script that runs', async () => {
    const { chat, seen } = scripted(fence('p = foo(1)'), fence(PLATE));
    const out = await runAgent({ chat, run, request: 'Platte mit Loch', script: '' });
    expect(out.result?.ok).toBe(true);
    expect(out.rounds).toBe(2);
    expect(out.reply).toBe('Eine Platte.');
    const retry = seen[1].at(-1).content;
    expect(retry).toContain('The engine rejected the script');
    expect(retry).toContain("did you mean 'box'");
    out.result.session.free();
  });

  it('gives up after maxRounds with the last error and script', async () => {
    const { chat } = scripted(fence('a = foo(1)'), fence('b = bar(1)'), fence('c = baz(1)'));
    const out = await runAgent({ chat, run, request: 'x', maxRounds: 3 });
    expect(out.result).toBeNull();
    expect(out.script).toBe('c = baz(1)');
    expect(out.error).toContain('baz');
    expect(out.rounds).toBe(3);
  });

  it('answers a question without a script', async () => {
    const { chat } = scripted('Eine Gewindesteigung von 1,5 mm passt zu M10.');
    const out = await runAgent({ chat, run, request: 'Welche Steigung?' });
    expect(out.script).toBeNull();
    expect(out.reply).toContain('M10');
  });

  it('serves a topic reference, then takes the script', async () => {
    const { chat, seen } = scripted('TOPIC: curves', fence(PLATE));
    const topic = (await getEngine()).specTopic.bind(await getEngine());
    const out = await runAgent({ chat, run, topic, request: 'Kurve' });
    expect(seen[1].at(-1).content).toContain('bezier');
    expect(out.result?.ok).toBe(true);
    out.result.session.free();
  });
});
