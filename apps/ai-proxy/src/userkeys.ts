// People's own provider keys (ADR 0037). A key is encrypted here, with a Worker secret, before it
// reaches the database, and bound to its owner and provider so a copied row is useless elsewhere.
// The secret is the platform's VAULT_KEY (as for API keys, ADR 0006). It is deliberately not an
// AI_KEY_* name: provider rows may name any AI_KEY_* secret, and the encryption secret must never
// be one a provider row can point at.

const IV_BYTES = 12;

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function importSecret(secret: string): Promise<CryptoKey> {
  const raw = fromBase64(secret.trim());
  if (raw.byteLength !== 32) throw new Error('VAULT_KEY must be 32 random bytes, base64');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

const aad = (userId: string, providerId: string) =>
  new TextEncoder().encode(`${userId}:${providerId}`);

export async function encryptKey(
  secret: string,
  plain: string,
  userId: string,
  providerId: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(userId, providerId) },
      await importSecret(secret),
      new TextEncoder().encode(plain),
    ),
  );
  const out = new Uint8Array(IV_BYTES + sealed.byteLength);
  out.set(iv);
  out.set(sealed, IV_BYTES);
  return toBase64(out);
}

/** The key, or null when the row does not open (wrong secret, other owner, other provider). */
export async function decryptKey(
  secret: string,
  ciphertext: string,
  userId: string,
  providerId: string,
): Promise<string | null> {
  try {
    const bytes = fromBase64(ciphertext);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, IV_BYTES), additionalData: aad(userId, providerId) },
      await importSecret(secret),
      bytes.slice(IV_BYTES),
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

/** Printable ASCII without spaces, a sane length: what every provider's keys look like. */
export const KEY_PATTERN = /^[\x21-\x7e]{8,512}$/;

/**
 * Asks an OpenAI-compatible provider whether it accepts the key (GET <base_url>/models). Only a
 * clear refusal (401/403) counts as "rejected": a provider that is down or has no such route
 * must not stop people from saving a key.
 */
export async function checkOpenAiKey(
  baseUrl: string,
  key: string,
  fetcher: typeof fetch = fetch,
): Promise<'ok' | 'rejected' | 'unknown'> {
  try {
    const response = await fetcher(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401 || response.status === 403) return 'rejected';
    return response.ok ? 'ok' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Where OpenRouter's "sign in" hands a person back a key of their own (OAuth PKCE). */
const OPENROUTER_EXCHANGE = 'https://openrouter.ai/api/v1/auth/keys';

/** A provider whose keys can be created by signing in to it, not only pasted. */
export const supportsOAuth = (baseUrl: string | undefined): boolean => {
  try {
    return baseUrl !== undefined && new URL(baseUrl).hostname === 'openrouter.ai';
  } catch {
    return false;
  }
};

/** PKCE: 43-128 characters of the unreserved set (RFC 7636). */
export const VERIFIER_PATTERN = /^[A-Za-z0-9_~.-]{43,128}$/;
export const AUTH_CODE_PATTERN = /^[A-Za-z0-9_.~-]{8,512}$/;

/**
 * Trades the one-time code from the sign-in for the person's API key. The key goes straight into
 * the vault; the browser never sees it. A 4xx answer means the code or verifier was refused.
 */
export async function exchangeOpenRouterCode(
  code: string,
  verifier: string,
  fetcher: typeof fetch = fetch,
): Promise<{ status: 'ok'; key: string } | { status: 'rejected' } | { status: 'unavailable' }> {
  try {
    const response = await fetcher(OPENROUTER_EXCHANGE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    // 408 and 429 say "try again", not "this code is bad".
    if (response.status === 408 || response.status === 429) return { status: 'unavailable' };
    if (response.status >= 400 && response.status < 500) return { status: 'rejected' };
    if (!response.ok) return { status: 'unavailable' };
    const body = (await response.json().catch(() => null)) as { key?: unknown } | null;
    return typeof body?.key === 'string' && KEY_PATTERN.test(body.key)
      ? { status: 'ok', key: body.key }
      : { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
}
