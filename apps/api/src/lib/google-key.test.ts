import { describe, expect, it } from 'vitest';
import { keyProblem, seal, unseal } from './google.ts';

describe('GOOGLE_TOKEN_KEY check', () => {
  const good = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

  it('accepts 32 bytes as base64, also with stray whitespace', async () => {
    expect(keyProblem(good)).toBeNull();
    expect(keyProblem(` ${good}\n`)).toBeNull();
    expect(await unseal(good, await seal(good, 'refresh', 'u1'), 'u1')).toBe('refresh');
  });

  it('names what is wrong with a hex key or a non-base64 one', async () => {
    // `openssl rand -hex 32`: 64 hex characters are valid base64 for 48 bytes
    expect(keyProblem('ab'.repeat(32))).toBe('48 bytes instead of 32');
    expect(keyProblem('not-base64!')).toBe('not base64');
    await expect(seal('ab'.repeat(32), 'x', 'u1')).rejects.toThrow(/48 bytes instead of 32/);
  });
});
