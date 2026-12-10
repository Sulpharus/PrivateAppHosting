import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { allowed, createApp, hashToken, type McpEnv } from './app.ts';
import type { Principal } from './rpc.ts';
import { scultaTools } from './sculta.ts';

// Node compiles the bytes; the Worker imports the same file as a module.
const compile = (WebAssembly as unknown as { compile(bytes: Buffer): Promise<WebAssembly.Module> })
  .compile;
const wasmUrl = new URL('../../../hosted/sculta/vendor/sculta.wasm', import.meta.url);
const wasm = compile(readFileSync(wasmUrl));
const appTools = scultaTools(() => wasm);

const SECRET = `mnk_${'a'.repeat(43)}`;
const principal = (apps: Principal['scope']['apps']): Principal => ({
  tokenId: 't1',
  userId: 'u1',
  role: 'user',
  name: 'Claude',
  scope: { apps, records: [], builder: false },
});

function harness(who: Principal | null) {
  const seen: { hash: string; client: string | null }[] = [];
  const app = createApp(() => ({
    appTools,
    async verify(hash, client) {
      seen.push({ hash, client });
      return who;
    },
    directory: {
      async describe(slugs) {
        return slugs.map((slug) => ({
          slug,
          name: slug.toUpperCase(),
          description: `The ${slug} app.`,
        }));
      },
    },
  }));
  const post = (
    body: unknown,
    headers: Record<string, string> = { Authorization: `Bearer ${SECRET}` },
  ) =>
    app.fetch(
      new Request('https://mcp.example.org/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'claude-test', ...headers },
        body: JSON.stringify(body),
      }),
      { SUPABASE_SECRET_KEY: 'x' } as McpEnv,
    );
  const rpc = async (method: string, params?: object) =>
    (await (await post({ jsonrpc: '2.0', id: 1, method, params })).json()) as {
      // biome-ignore lint/suspicious/noExplicitAny: the tests read loosely typed JSON-RPC results
      result?: any;
      error?: { code: number };
    };
  return { post, rpc, seen };
}

const SCRIPT = 'units("mm")\nplate = box(40, 20, 4) | cut(cyl(3, 10, segs=32))';

describe('authentication', () => {
  it('refuses a missing, malformed or unknown token, and asks the database only for a well-formed one', async () => {
    const { post, seen } = harness(null);
    const body = { jsonrpc: '2.0', id: 1, method: 'ping' };
    expect((await post(body, {})).status).toBe(401);
    expect((await post(body, { Authorization: 'Bearer nope' })).status).toBe(401);
    expect(seen).toHaveLength(0);
    const unknown = await post(body);
    expect(unknown.status).toBe(401);
    expect(unknown.headers.get('WWW-Authenticate')).toContain('Bearer');
    expect(seen).toEqual([{ hash: await hashToken(SECRET), client: 'claude-test' }]);
  });

  it('sends only the hash of the token to the database', async () => {
    const { rpc, seen } = harness(principal([]));
    await rpc('ping');
    expect(seen[0]?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(seen)).not.toContain(SECRET);
  });

  it('does not offer a stream or sessions', async () => {
    const app = createApp(() => {
      throw new Error('unused');
    });
    expect((await app.request('/mcp', { method: 'GET' })).status).toBe(405);
    expect((await app.request('/mcp', { method: 'DELETE' })).status).toBe(405);
  });

  it('limits calls per token and minute', () => {
    const now = 1_700_000_000_000;
    let ok = 0;
    for (let i = 0; i < 130; i++) if (allowed('rate-test', now)) ok++;
    expect(ok).toBe(120);
    expect(allowed('rate-test', now + 60_000)).toBe(true);
  });
});

describe('limits', () => {
  it('refuses a body over the cap even without a Content-Length, and a batch over ten messages', async () => {
    const { post } = harness(principal([]));
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `{"jsonrpc":"2.0","id":1,"method":"ping","x":"${'a'.repeat(250_000)}"}`,
          ),
        );
        controller.close();
      },
    });
    const app = createApp(() => ({
      appTools,
      verify: async () => principal([]),
      directory: { describe: async () => [] },
    }));
    const res = await app.fetch(
      new Request('https://mcp.example.org/mcp', {
        method: 'POST',
        headers: { Authorization: `Bearer ${SECRET}` },
        body: stream,
        duplex: 'half',
      } as RequestInit),
      { SUPABASE_SECRET_KEY: 'x' } as McpEnv,
    );
    expect(res.status).toBe(413);
    const batch = Array.from({ length: 11 }, (_, id) => ({ jsonrpc: '2.0', id, method: 'ping' }));
    expect((await post(batch)).status).toBe(400);
    expect((await post(batch.slice(0, 3))).status).toBe(200);
  });

  it('answers 503, not 401, when the database cannot be asked', async () => {
    const app = createApp(() => ({
      appTools,
      verify: async () => {
        throw new Error('down');
      },
      directory: { describe: async () => [] },
    }));
    const res = await app.fetch(
      new Request('https://mcp.example.org/mcp', {
        method: 'POST',
        headers: { Authorization: `Bearer ${SECRET}` },
        body: '{}',
      }),
      { SUPABASE_SECRET_KEY: 'x' } as McpEnv,
    );
    expect(res.status).toBe(503);
  });
});

describe('protocol', () => {
  it('initializes with a version the client asked for, or the newest', async () => {
    const { rpc } = harness(principal([]));
    expect(
      (await rpc('initialize', { protocolVersion: '2025-03-26' })).result.protocolVersion,
    ).toBe('2025-03-26');
    expect(
      (await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion,
    ).toBe('2025-06-18');
    expect((await rpc('initialize')).result.capabilities).toEqual({
      tools: { listChanged: false },
    });
  });

  it('answers a notification with 202 and an unknown method with an error', async () => {
    const { post, rpc } = harness(principal([]));
    expect((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    expect((await post({ jsonrpc: '2.0', id: 9, result: {} })).status).toBe(202);
    expect((await rpc('resources/list')).error?.code).toBe(-32601);
    expect((await post('{not json')).status).toBe(200); // valid JSON, not a message
    const invalid = (await (await post('x')).json()) as { error: { code: number } };
    expect(invalid.error.code).toBe(-32600);
  });

  it('shows the tools of the apps in the token scope, and nothing else', async () => {
    const names = async (who: Principal) =>
      (await harness(who).rpc('tools/list')).result.tools.map((t: { name: string }) => t.name);
    expect(await names(principal([]))).toEqual(['apps']);
    expect(await names(principal([{ slug: 'wunsch', mode: 'read' }]))).toEqual(['apps']);
    expect(await names(principal([{ slug: 'sculta', mode: 'read' }]))).toEqual([
      'apps',
      'sculta_help',
      'sculta_run',
      'sculta_export',
    ]);
  });

  it('does not call a tool outside the scope, even by name', async () => {
    const { rpc } = harness(principal([{ slug: 'wunsch', mode: 'read' }]));
    expect(
      (await rpc('tools/call', { name: 'sculta_run', arguments: { script: SCRIPT } })).error?.code,
    ).toBe(-32602);
  });

  it('lists apps with their access and tools', async () => {
    const { rpc } = harness(
      principal([
        { slug: 'sculta', mode: 'read' },
        { slug: 'wunsch', mode: 'write' },
      ]),
    );
    const text = (await rpc('tools/call', { name: 'apps', arguments: {} })).result.content[0]
      .text as string;
    expect(text).toContain('sculta (SCULTA, read)');
    expect(text).toContain('Tools: sculta_help, sculta_run, sculta_export');
    expect(text).toContain('wunsch (WUNSCH, write)');
    expect(text).toContain('No agent tools yet');
  });
});

describe('sculta tools', () => {
  const call = async (name: string, args: object) =>
    (
      await harness(principal([{ slug: 'sculta', mode: 'read' }])).rpc('tools/call', {
        name,
        arguments: args,
      })
    ).result;

  it('runs a script and returns the report and a PNG', async () => {
    const result = await call('sculta_run', { script: SCRIPT });
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain('plate');
    const image = result.content.find((c: { type: string }) => c.type === 'image');
    expect(image.mimeType).toBe('image/png');
    expect(Buffer.from(image.data, 'base64').subarray(1, 4).toString()).toBe('PNG');
  });

  it('gives the engine error back as a tool error that names the fix', async () => {
    const result = await call('sculta_run', { script: 'units("mm")\nx = bax(10, 10, 10)' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('The engine rejected the script');
    expect(result.content[0].text).toMatch(/box/);
  });

  it('checks its input', async () => {
    const missing = await call('sculta_run', {});
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toContain('Invalid input: script');
    expect((await call('sculta_export', { script: SCRIPT, format: 'step' })).isError).toBe(true);
  });

  it('exports text formats', async () => {
    expect(
      (await call('sculta_export', { script: SCRIPT, format: 'svg' })).content[0].text,
    ).toContain('<svg');
    expect(
      (await call('sculta_export', { script: SCRIPT, format: 'obj' })).content[0].text,
    ).toContain('v ');
  });

  it('serves the rules and the topic specs', async () => {
    const help = (await call('sculta_help', {})).content[0].text as string;
    expect(help).toContain('Rules for the script:');
    expect(help).toContain('These do NOT exist');
    expect(help).toContain('Recipes that run:');
    expect((await call('sculta_help', { topic: 'deform' })).content[0].text.length).toBeGreaterThan(
      100,
    );
    expect((await call('sculta_help', { topic: 'stdlib' })).isError).toBe(true);
  });
});
