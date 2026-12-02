import { describe, expect, it } from 'vitest';
import { CalDavError } from './caldav.ts';
import { errorText, splitError } from './calsync.ts';

describe('sync error detail', () => {
  it('keeps the provider message next to the code, in one line and short', () => {
    const err = new CalDavError(
      'apple_error',
      `sync 403:\n  <error>${'x'.repeat(400)}</error>`,
      403,
    );
    const text = errorText('apple_error', err);
    expect(text.startsWith('apple_error|sync 403: <error>')).toBe(true);
    expect(text.length).toBeLessThanOrEqual('apple_error|'.length + 240);
    expect(splitError(text)).toEqual({ error: 'apple_error', errorDetail: text.slice(12) });
  });

  it('stores the bare code when the message adds nothing', () => {
    expect(errorText('apple_auth_invalid', new Error('apple_auth_invalid'))).toBe(
      'apple_auth_invalid',
    );
    expect(splitError('apple_auth_invalid')).toEqual({
      error: 'apple_auth_invalid',
      errorDetail: null,
    });
    expect(splitError(null)).toEqual({ error: null, errorDetail: null });
    expect(errorText('sync_failed', { weird: true })).toBe('sync_failed');
  });
});
