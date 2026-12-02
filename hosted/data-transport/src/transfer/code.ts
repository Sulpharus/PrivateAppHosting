// Unambiguous Crockford-like alphabet (no 0/O, 1/I/L) for easy reading across devices.
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 8;

const ALLOWED_SET = new Set(CODE_ALPHABET.split(''));

/**
 * Normalises a user-typed code by removing whitespace/hyphens and uppercasing.
 */
export function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]+/g, '');
}

/**
 * Formats an up-to-8-character code as XXXX-XXXX as the user types.
 */
export function formatCodeInput(raw: string): string {
  const cleaned = normalizeCode(raw)
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, CODE_LENGTH);
  if (cleaned.length <= 4) return cleaned;
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}

/**
 * Validates that a code has exactly 8 characters from the allowed alphabet.
 */
export function isValidTransferCode(raw: string): boolean {
  const normalized = normalizeCode(raw);
  if (normalized.length !== CODE_LENGTH) return false;
  for (let i = 0; i < normalized.length; i += 1) {
    if (!ALLOWED_SET.has(normalized[i])) return false;
  }
  return true;
}

/**
 * Generates a cryptographically strong 8-character transfer code formatted as XXXX-XXXX.
 */
export function generateTransferCode(): string {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/**
 * Derives a deterministic 4-digit safety code from two peer IDs and the transfer code
 * so both sides can optionally confirm they are paired with each other.
 */
export function deriveSafetyCode(
  code: string,
  senderPeerId: string,
  receiverPeerId: string,
): string {
  const input = `${normalizeCode(code)}:${senderPeerId}:${receiverPeerId}`;
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return String((hash >>> 0) % 10000).padStart(4, '0');
}

/**
 * Builds the MiniNode Realtime channel topic for a transfer code.
 */
export function buildChannelTopic(code: string): string {
  return `dt-${normalizeCode(code)}`;
}

/**
 * Extracts a valid transfer code from a URL search string (e.g. "?code=K7M4-9PX2").
 */
export function extractCodeFromSearch(search: string): string | null {
  const params = new URLSearchParams(search);
  const candidate = params.get('code');
  if (!candidate) return null;
  const formatted = formatCodeInput(candidate);
  return isValidTransferCode(formatted) ? formatted : null;
}

/**
 * Builds a shareable link to the current app pre-filled with the transfer code.
 */
export function buildShareLink(origin: string, pathname: string, code: string): string {
  const normalized = formatCodeInput(code);
  const url = new URL(pathname || '/', origin);
  url.searchParams.set('code', normalized);
  return url.toString();
}
