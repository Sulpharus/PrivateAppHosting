import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Back from "Mit OpenRouter anmelden": the one-time code goes to the proxy once, a foreign or
// missing state is refused (and the message stays visible), and the code is gone from the URL.
vi.mock('../components/TopBar.tsx', () => ({ TopBar: () => null }));
vi.mock('../config.ts', () => ({ runtimeConfig: () => ({ aiUrl: 'https://ai.example' }) }));
vi.mock('../lib/supabase.ts', () => ({
  supabase: () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
  }),
}));

const { AccountAiKeys } = await import('./AccountAiKeys.tsx');

const providers = [
  { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
];
const VERIFIER = 'v'.repeat(43);
let root: Root;
let host: HTMLDivElement;
let posts: { path: string; body: unknown }[];
let exchangeAnswer: { status: number; body: unknown };

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  posts = [];
  exchangeAnswer = { status: 200, body: { ok: true } };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') {
        posts.push({ path: url, body: JSON.parse(init.body ?? '{}') });
        return Response.json(exchangeAnswer.body, { status: exchangeAnswer.status });
      }
      return Response.json({ providers });
    }),
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

async function mount(search: string) {
  window.history.replaceState(null, '', `/account/ai-keys${search}`);
  await act(async () => {
    root.render(<AccountAiKeys />);
  });
  await act(async () => {});
}

const remember = (state: string) =>
  sessionStorage.setItem(
    'mn-openrouter-pkce',
    JSON.stringify({ verifier: VERIFIER, state, provider: 'openrouter' }),
  );

describe('return from the OpenRouter sign-in', () => {
  it('offers the sign-in for OpenRouter', async () => {
    await mount('');
    expect(host.textContent).toContain('Mit OpenRouter anmelden');
    expect(posts).toHaveLength(0);
  });

  it('sends code and verifier once and cleans the URL and the stored verifier', async () => {
    remember('s1');
    await mount('?code=abcdefgh1234&state=s1');
    expect(posts).toEqual([
      {
        path: 'https://ai.example/v1/keys/openrouter/exchange',
        body: { code: 'abcdefgh1234', verifier: VERIFIER },
      },
    ]);
    expect(window.location.search).toBe('');
    expect(sessionStorage.getItem('mn-openrouter-pkce')).toBeNull();
    expect(host.textContent).toContain('Angemeldet');
  });

  it('refuses a foreign state, keeps the message and sends nothing', async () => {
    remember('s1');
    await mount('?code=abcdefgh1234&state=other');
    expect(posts).toHaveLength(0);
    expect(host.textContent).toContain('gehört nicht zu dieser Sitzung');
    expect(window.location.search).toBe('');
  });

  it('refuses a code without a stored sign-in (reload, other tab)', async () => {
    await mount('?code=abcdefgh1234&state=s1');
    expect(posts).toHaveLength(0);
    expect(host.textContent).toContain('gehört nicht zu dieser Sitzung');
  });

  it('shows that an expired code must be restarted', async () => {
    remember('s1');
    exchangeAnswer = { status: 400, body: { error: 'code_rejected', message: 'x' } };
    await mount('?code=abcdefgh1234&state=s1');
    expect(host.textContent).toContain('abgelaufen oder ungültig');
  });
});
