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
