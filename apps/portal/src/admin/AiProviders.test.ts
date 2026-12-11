import { describe, expect, it } from 'vitest';
import { suggestAlias } from './AiProviders.tsx';

describe('suggestAlias', () => {
  it('shortens a model id to a name an app can use', () => {
    expect(suggestAlias('meta-llama/llama-3.3-70b-instruct:free', [])).toBe(
      'llama-3-3-70b-instruct',
    );
    expect(suggestAlias('gpt-5', [])).toBe('gpt-5');
  });

  it('leaves it empty when the name is taken, built in, or does not fit', () => {
    expect(suggestAlias('vendor/free', ['free'])).toBe('');
    expect(suggestAlias('vendor/x', [])).toBe('');
    expect(suggestAlias('vendor/日本語', [])).toBe('');
  });
});
