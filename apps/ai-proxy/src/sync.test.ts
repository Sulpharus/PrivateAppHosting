import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { createApp, type ProxyEnv } from './index.ts';
import { fetchCatalog, parseModelList, type SyncProvider, syncCatalog } from './sync.ts';

const provider: SyncProvider = {
  id: 'openrouter',
  base_url: 'https://openrouter.ai/api/v1',
  secret_name: 'AI_KEY_OPENROUTER',
  last_sync_at: null,
};

const list = {
  data: [
    { id: 'vendor/model-a:free', name: 'Model A', pricing: { prompt: '0', completion: '0' } },
    {
      id: 'vendor/model-b',
      name: 'Model B',
      pricing: { prompt: '0.0000015', completion: '0.000006' },
    },
    { id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' } },
    { id: 'plain/no-pricing' },
    { id: 'Bad Model!' },
    { id: 'vendor/model-b' },
    42,
  ],
};

describe('parseModelList', () => {
  it('reads ids, names and prices per million tokens, and skips what does not fit', () => {
    const rows = parseModelList(list);
    expect(rows.map((r) => r.model_id)).toEqual([
      'vendor/model-a:free',
      'vendor/model-b',
      'openrouter/auto',
      'plain/no-pricing',
    ]);
    expect(rows[0]).toMatchObject({ free: true, input_per_mtok: 0, output_per_mtok: 0 });
    expect(rows[1]).toMatchObject({ free: false, input_per_mtok: 1.5, output_per_mtok: 6 });
    expect(rows[2]).toMatchObject({ input_per_mtok: null, output_per_mtok: null, free: false });
    expect(rows[3]).toMatchObject({ input_per_mtok: null, free: false, name: null });
  });

  it('gives nothing for an answer of another shape', () => {
    expect(parseModelList({ error: 'nope' })).toEqual([]);
    expect(parseModelList(null)).toEqual([]);
  });

  it('keeps at most a thousand models', () => {
    const many = { data: Array.from({ length: 1500 }, (_, i) => ({ id: `m/model-${i}` })) };
    expect(parseModelList(many)).toHaveLength(1000);
  });
});

describe('fetchCatalog', () => {
  it('sends the key to the provider only and does not follow redirects', async () => {
    let seen: { url: string; init?: RequestInit } | undefined;
    const rows = await fetchCatalog(provider, 'sk-secret', async (url, init) => {
      seen = { url: String(url), ...(init ? { init } : {}) };
      return Response.json(list);
    });
    expect(seen?.url).toBe('https://openrouter.ai/api/v1/models');
    expect(new Headers(seen?.init?.headers).get('authorization')).toBe('Bearer sk-secret');
    expect(seen?.init?.redirect).toBe('manual');
    expect(rows).toHaveLength(4);
  });

  it('fails on an HTTP error, an empty list, and an oversized answer', async () => {
    await expect(
      fetchCatalog(provider, 'k', async () => new Response('no', { status: 401 })),
    ).rejects.toThrow('HTTP 401');
    await expect(
      fetchCatalog(provider, 'k', async () => Response.json({ data: [] })),
    ).rejects.toThrow('keine Modelle');
    await expect(
      fetchCatalog(provider, 'k', async () => new Response('x'.repeat(4_100_000))),
    ).rejects.toThrow('too large');
  });
});

/** A database double that records what the sync writes. */
function fakeDb(providers: SyncProvider[]) {
  const upserts: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  const deletes: string[] = [];
  const table = (name: string) => ({
    select: () => {
      const chain: Promise<unknown> & { eq: () => unknown } = Object.assign(
        Promise.resolve({ data: providers, error: null }),
        { eq: () => chain },
      );
      return chain;
    },
    update: (values: Record<string, unknown>) => ({
      eq: async () => {
        updates.push(values);
        return { error: null };
      },
    }),
    upsert: async (rows: Record<string, unknown>[]) => {
      upserts.push(...rows);
      return { error: null };
    },
    delete: () => ({
      eq: () => ({
        lt: async () => {
          deletes.push(name);
          return { error: null };
        },
      }),
    }),
  });
  const db = { schema: () => ({ from: table }) } as unknown as SupabaseClient;
  return { db, upserts, updates, deletes };
}

describe('syncCatalog', () => {
  it('stores the list, drops what disappeared and records success', async () => {
    const { db, upserts, updates, deletes } = fakeDb([provider]);
    const results = await syncCatalog(db, () => 'sk', { fetcher: async () => Response.json(list) });
    expect(results).toEqual([{ provider: 'openrouter', ok: true, models: 4 }]);
    expect(upserts).toHaveLength(4);
    expect(upserts[0]).toMatchObject({
      provider_id: 'openrouter',
      model_id: 'vendor/model-a:free',
    });
    expect(deletes).toEqual(['ai_model_catalog']);
    expect(updates.at(-1)).toMatchObject({ last_sync_error: null });
  });

  it('records a missing key without calling the provider', async () => {
    const { db, upserts, updates } = fakeDb([provider]);
    let called = false;
    const results = await syncCatalog(db, () => undefined, {
      fetcher: async () => {
        called = true;
        return Response.json(list);
      },
    });
    expect(called).toBe(false);
    expect(results[0]).toMatchObject({ ok: false, error: 'key missing' });
    expect(upserts).toHaveLength(0);
    expect(String(updates[0]?.last_sync_error)).toContain('AI_KEY_OPENROUTER');
  });

  it('keeps the old catalog when a pull fails', async () => {
    const { db, deletes, updates } = fakeDb([provider]);
    const results = await syncCatalog(db, () => 'sk', {
      fetcher: async () => new Response('', { status: 500 }),
    });
    expect(results[0]).toMatchObject({ ok: false });
    expect(deletes).toHaveLength(0);
    expect(String(updates[0]?.last_sync_error)).toContain('HTTP 500');
  });

  it('leaves a provider alone within a minute of its last pull, and one failing does not stop the rest', async () => {
    const now = Date.parse('2026-12-11T10:00:00Z');
    const fresh = { ...provider, id: 'groq', last_sync_at: '2026-12-11T09:59:30Z' };
    const other = { ...provider, id: 'mistral', secret_name: 'AI_KEY_MISTRAL' };
    const { db } = fakeDb([fresh, provider, other]);
    const results = await syncCatalog(
      db,
      (name) => (name === 'AI_KEY_MISTRAL' ? 'sk' : undefined),
      {
        fetcher: async () => Response.json(list),
        now: () => now,
      },
    );
    expect(results.map((r) => [r.provider, r.ok, r.skipped ?? r.error ?? r.models])).toEqual([
      ['groq', true, 'cooldown'],
      ['openrouter', false, 'key missing'],
      ['mistral', true, 4],
    ]);
  });
});

describe('POST /v1/sync', () => {
  const env = { PORTAL_URL: 'https://example.org' } as ProxyEnv;
  const build = (admin: boolean, calls: (string | undefined)[]) =>
    createApp(
      () =>
        ({
          verifier: {
            async verify(token: string) {
              return token === 'good'
                ? { status: 'valid' as const, claims: { sub: 'u', mn_role: 'user' as const } }
                : { status: 'invalid' as const, reason: 'bad' };
            },
          },
          isAdmin: async () => admin,
          sync: async (only?: string) => {
            calls.push(only);
            return [{ provider: only ?? 'all', ok: true, models: 3 }];
          },
        }) as never,
    );
  const post = (app: ReturnType<typeof build>, token: string, body: unknown) =>
    app.fetch(
      new Request('https://ai.example.org/v1/sync', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
    );

  it('needs a session and an admin', async () => {
    const calls: (string | undefined)[] = [];
    expect((await post(build(true, calls), 'bad', {})).status).toBe(401);
    expect((await post(build(false, calls), 'good', {})).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('syncs everything or one provider for an admin, and refuses a bad provider id', async () => {
    const calls: (string | undefined)[] = [];
    const app = build(true, calls);
    expect((await post(app, 'good', {})).status).toBe(200);
    const one = await post(app, 'good', { provider: 'openrouter' });
    expect(await one.json()).toEqual({
      results: [{ provider: 'openrouter', ok: true, models: 3 }],
    });
    expect((await post(app, 'good', { provider: 'Bad Id' })).status).toBe(400);
    expect(calls).toEqual([undefined, 'openrouter']);
  });
});
