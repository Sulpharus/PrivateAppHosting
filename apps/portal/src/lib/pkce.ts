// OAuth PKCE (RFC 7636) for "Mit OpenRouter anmelden" (ADR 0037). The verifier stays in this tab's
// sessionStorage until the person returns; only the one-time code ever reaches the AI proxy, which
// trades it for the key. The key itself never passes through the browser.

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

export async function createPkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

export const randomState = () => base64url(crypto.getRandomValues(new Uint8Array(16)));

export function openRouterAuthUrl(callbackUrl: string, challenge: string, state: string): string {
  const url = new URL('https://openrouter.ai/auth');
  url.searchParams.set('callback_url', callbackUrl);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('key_label', 'MiniNode');
  url.searchParams.set('state', state);
  return url.toString();
}
