import { describe, expect, it } from 'vitest';
import { createPkce, openRouterAuthUrl, randomState } from './pkce.ts';

describe('pkce', () => {
  it('derives the S256 challenge from the verifier (RFC 7636 appendix B)', async () => {
    const { verifier, challenge } = await createPkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const expected = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(challenge).toBe(expected);
    expect((await createPkce()).verifier).not.toBe(verifier);
  });

  it('builds the authorization URL', () => {
    const url = new URL(openRouterAuthUrl('https://portal.example/account/ai-keys', 'chal', 's1'));
    expect(url.origin + url.pathname).toBe('https://openrouter.ai/auth');
    expect(url.searchParams.get('callback_url')).toBe('https://portal.example/account/ai-keys');
    expect(url.searchParams.get('code_challenge')).toBe('chal');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe('s1');
    expect(randomState()).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});
