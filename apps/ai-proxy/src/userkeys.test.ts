import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { createApp, type ProxyEnv, type UserKeys, userKeysFor } from './index.ts';
import { patchFromRows } from './models.ts';
import { type Provider, ProviderError } from './providers.ts';
import { checkOpenAiKey, decryptKey, encryptKey, KEY_PATTERN } from './userkeys.ts';

const SECRET = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const OTHER = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));

describe('encryption of own keys', () => {
  it('round-trips and never stores the key in the clear', async () => {
    const sealed = await encryptKey(SECRET, 'fake-provider-key-one', 'u1', 'google');
    expect(sealed).not.toContain('fake-provider');
    expect(await decryptKey(SECRET, sealed, 'u1', 'google')).toBe('fake-provider-key-one');
    // A fresh IV each time.
    expect(await encryptKey(SECRET, 'fake-provider-key-one', 'u1', 'google')).not.toBe(sealed);
  });

  it('does not open for another owner, another provider, another secret or a damaged row', async () => {
    const sealed = await encryptKey(SECRET, 'fake-provider-key-one', 'u1', 'google');
    expect(await decryptKey(SECRET, sealed, 'u2', 'google')).toBeNull();
    expect(await decryptKey(SECRET, sealed, 'u1', 'anthropic')).toBeNull();
    expect(await decryptKey(OTHER, sealed, 'u1', 'google')).toBeNull();
    expect(await decryptKey(SECRET, `${sealed.slice(0, -4)}AAAA`, 'u1', 'google')).toBeNull();
    expect(await decryptKey(SECRET, 'not base64 !!', 'u1', 'google')).toBeNull();
  });

  it('refuses a secret that is not 32 bytes', async () => {
    await expect(encryptKey(btoa('short'), 'x'.repeat(10), 'u', 'google')).rejects.toThrow('32');
  });

  it('accepts what keys look like and nothing else', () => {
    expect(KEY_PATTERN.test('fake-router-key-cccc')).toBe(true);
    expect(KEY_PATTERN.test('short')).toBe(false);
    expect(KEY_PATTERN.test('has space in it 123')).toBe(false);
    expect(KEY_PATTERN.test(`new\nline${'x'.repeat(10)}`)).toBe(false);
  });
});

describe('checkOpenAiKey', () => {
  it('rejects on 401 or 403 only', async () => {
    const answer = (status: number) => async () => new Response('', { status });
    expect(await checkOpenAiKey('https://p.example.com/v1', 'k'.repeat(10), answer(401))).toBe(
      'rejected',
    );
    expect(await checkOpenAiKey('https://p.example.com/v1', 'k'.repeat(10), answer(403))).toBe(
      'rejected',
    );
    expect(await checkOpenAiKey('https://p.example.com/v1', 'k'.repeat(10), answer(200))).toBe(
      'ok',
    );
    expect(await checkOpenAiKey('https://p.example.com/v1', 'k'.repeat(10), answer(500))).toBe(
      'unknown',
    );
    expect(
      await checkOpenAiKey('https://p.example.com/v1', 'k'.repeat(10), async () => {
        throw new Error('down');
      }),
    ).toBe('unknown');
  });
});

/** A proxy with in-memory own keys, a recording database and a scripted provider. */
function setup(
  options: {
    keys?: Record<string, string>;
    enabled?: boolean;
    fail?: Record<string, number>;
    unreadable?: boolean;
  } = {},
) {
  const stored = new Map<string, string>(Object.entries(options.keys ?? {}));
  const calls: string[] = [];
  const logged: { app: string; model: string }[] = [];
  const used: { model: string; key: string | undefined }[] = [];
  const db = {
    schema: () => ({
      rpc: async (fn: string) => {
        calls.push(fn);
        return { data: fn === 'ai_reserve' ? 'usage-1' : null, error: null };
      },
    }),
  } as unknown as SupabaseClient;
  const userKeys: UserKeys = {
    enabled: options.enabled ?? true,
    list: async () => [
      { id: 'google', name: 'Google Gemini' },
      { id: 'anthropic', name: 'Anthropic Claude' },
      { id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
    ],
    put: async (_u, provider, key) => void stored.set(provider, key),
    remove: async (_u, provider) => void stored.delete(provider),
    get: async (_u, provider) => {
      if (options.unreadable) throw new Error('own key unreadable');
      return stored.get(provider) ?? null;
    },
  };
  const row = (alias: string, extra: object = {}) => ({
    alias,
    model_id: `${alias}-model`,
    input_eur_per_mtok: 0.1,
    output_eur_per_mtok: 0.2,
    effort: null,
    provider_id: 'groq',
    tier: 'free' as const,
    ...extra,
  });
  const app = createApp(() => ({
    verifier: {
      async verify(token: string) {
        return token === 'good'
          ? { status: 'valid' as const, claims: { sub: 'user-1', mn_role: 'user' as const } }
          : { status: 'invalid' as const, reason: 'bad' };
      },
    },
    db,
    checkGrant: async () => true,
    isAdmin: async () => false,
    sync: async () => [],
    appAi: async () => ({ models: ['gemini-flash', 'fast', 'backup'], maxOutputTokens: 500 }),
    models: async () =>
      patchFromRows(
        [
          row('fast', { fallback_alias: 'backup' }),
          row('backup', { fallback_alias: 'gemini-flash' }),
        ],
        [
          {
            id: 'groq',
            base_url: 'https://api.groq.com/openai/v1',
            secret_name: 'AI_KEY_GROQ',
            enabled: true,
          },
        ],
      ),
    provider: (model, ownKey): Provider => ({
      async complete() {
        used.push({ model: model.id, key: ownKey });
        const status = options.fail?.[model.id];
        if (status) throw new ProviderError('no', status);
        return { text: 'ok', usage: { input: 10, output: 5 } };
      },
      async stream() {
        throw new Error('unused');
      },
    }),
    userKeys,
    logOwn: async (_u, app, model) => void logged.push({ app, model }),
  }));
  const env = { PORTAL_URL: 'https://example.org', MODEL_CATALOG: '' } as ProxyEnv;
  const ctx = {
    waitUntil() {},
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext;
  const send = (method: string, path: string, body?: unknown, token = 'good') =>
    app.fetch(
      new Request(`https://ai.example.org${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: 'https://rezepte.example.org',
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
      ctx,
    );
  return { send, stored, calls, logged, used };
}

const chat = { app: 'rezepte', messages: [{ role: 'user', content: 'Hi' }] };

describe('/v1/keys', () => {
  it('lists providers and never returns a key', async () => {
    const { send } = setup({ keys: { google: 'fake-google-key-aaaa' } });
    const res = await send('GET', '/v1/keys');
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).not.toContain('fake-google-key');
  });

  it('saves and removes a key; refuses a bad key, an unknown provider and anonymous calls', async () => {
    const { send, stored } = setup();
    const saved = await send('PUT', '/v1/keys/google', { key: 'fake-google-key-aaaa' });
    expect(await saved.json()).toEqual({ ok: true, last4: 'aaaa' });
    expect(stored.get('google')).toBe('fake-google-key-aaaa');
    expect((await send('PUT', '/v1/keys/google', { key: 'bad key' })).status).toBe(400);
    expect((await send('PUT', '/v1/keys/nope', { key: 'fake-google-key-aaaa' })).status).toBe(404);
    expect(
      (await send('PUT', '/v1/keys/google', { key: 'fake-google-key-aaaa' }, 'bad')).status,
    ).toBe(401);
    expect((await send('DELETE', '/v1/keys/google')).status).toBe(200);
    expect(stored.has('google')).toBe(false);
  });

  it('is off until the encryption secret is set', async () => {
    const { send } = setup({ enabled: false });
    expect((await send('GET', '/v1/keys')).status).toBe(503);
    expect((await send('PUT', '/v1/keys/google', { key: 'fake-google-key-aaaa' })).status).toBe(
      503,
    );
  });
});

describe('chat with an own key', () => {
  it('uses the key, reserves nothing and logs the call at no cost to the pool', async () => {
    const { send, calls, logged, used } = setup({ keys: { groq: 'fake-groq-key-bbbbbb' } });
    const res = await send('POST', '/v1/chat', { ...chat, model: 'fast' });
    expect(res.status).toBe(200);
    expect(used).toEqual([{ model: 'fast-model', key: 'fake-groq-key-bbbbbb' }]);
    expect(calls).toEqual([]);
    expect(logged).toEqual([{ app: 'rezepte', model: 'fast' }]);
  });

  it('falls back only to models the person also has a key for', async () => {
    const { send, used } = setup({
      keys: { groq: 'fake-groq-key-bbbbbb' },
      fail: { 'fast-model': 429, 'backup-model': 503 },
    });
    // fast → backup (same provider, same key) → gemini-flash (no own key: not tried).
    const res = await send('POST', '/v1/chat', { ...chat, model: 'fast' });
    expect(res.status).toBe(502);
    expect(used.map((u) => u.model)).toEqual(['fast-model', 'backup-model']);
  });

  it('says so when the provider turns the own key down, and does not fall back to the pool', async () => {
    const { send, calls } = setup({
      keys: { groq: 'fake-groq-key-bbbbbb' },
      fail: { 'fast-model': 401 },
    });
    const res = await send('POST', '/v1/chat', { ...chat, model: 'fast' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'own_key_rejected' });
    expect(calls).toEqual([]);
  });

  it('stays on the pool when only the fallback has a key', async () => {
    // gemini-flash has no key; groq (a fallback elsewhere) does: the call is not an own-key call.
    const { send, calls, used, logged } = setup({ keys: { groq: 'fake-groq-key-bbbbbb' } });
    const res = await send('POST', '/v1/chat', { ...chat, model: 'gemini-flash' });
    expect(res.status).toBe(200);
    expect(used.every((u) => u.key === undefined)).toBe(true);
    expect(calls).toEqual(['ai_reserve', 'ai_settle']);
    expect(logged).toEqual([]);
  });

  it('says so when the keys cannot be read, instead of using the pool', async () => {
    const { send, calls } = setup({ keys: { groq: 'x' }, unreadable: true });
    const res = await send('POST', '/v1/chat', { ...chat, model: 'fast' });
    expect(res.status).toBe(503);
    expect(calls).toEqual([]);
  });

  it('keeps the pool path for a provider without an own key', async () => {
    const { send, calls, used, logged } = setup({ keys: { groq: 'fake-groq-key-bbbbbb' } });
    const res = await send('POST', '/v1/chat', { ...chat, model: 'gemini-flash' });
    expect(res.status).toBe(200);
    expect(used).toEqual([{ model: expect.any(String), key: undefined }]);
    expect(calls).toEqual(['ai_reserve', 'ai_settle']);
    expect(logged).toEqual([]);
  });
});

describe('userKeysFor', () => {
  /** A database double that records the columns read and can answer or fail. */
  const fakeDb = (answer: { data: unknown; error: unknown }) => {
    const selected: string[] = [];
    const db = {
      schema: () => ({
        from: () => ({
          select: (columns: string) => {
            selected.push(columns);
            const chain = { eq: () => chain, maybeSingle: async () => answer };
            return chain;
          },
        }),
      }),
    } as unknown as SupabaseClient;
    return { db, selected };
  };

  it('reads only columns the table has, and opens the stored key', async () => {
    const sealed = await encryptKey(SECRET, 'fake-own-key-dddddd', 'u1', 'groq');
    const { db, selected } = fakeDb({ data: { ciphertext: sealed }, error: null });
    expect(await userKeysFor(db, SECRET).get('u1', 'groq')).toBe('fake-own-key-dddddd');
    expect(selected).toEqual(['ciphertext']);
  });

  it('gives null when there is no key and throws when the read fails, never "no key"', async () => {
    expect(
      await userKeysFor(fakeDb({ data: null, error: null }).db, SECRET).get('u1', 'groq'),
    ).toBeNull();
    await expect(
      userKeysFor(fakeDb({ data: null, error: { message: 'boom' } }).db, SECRET).get('u1', 'groq'),
    ).rejects.toThrow('unreadable');
  });

  it('is off without the secret', async () => {
    const { db } = fakeDb({ data: null, error: null });
    expect(userKeysFor(db, undefined).enabled).toBe(false);
    expect(await userKeysFor(db, undefined).get('u1', 'groq')).toBeNull();
  });
});
