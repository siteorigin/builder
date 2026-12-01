import { describe, expect, it } from 'vitest';
// @ts-expect-error the helper is plain JavaScript
import { liveProvider } from '../e2e/ai-provider.mjs';

const BOTH = { OPENAI_API_KEY: 'sk-openai', ANTHROPIC_API_KEY: 'sk-ant' };

describe('the live AI smoke test’s provider', () => {
  it('is OpenAI unless PROVIDER says otherwise, with that provider’s key only', () => {
    expect(liveProvider(BOTH)).toEqual({ provider: 'openai', variable: 'OPENAI_API_KEY', key: 'sk-openai' });
    expect(liveProvider({ ...BOTH, PROVIDER: '' }).provider).toBe('openai');
    expect(liveProvider({ ...BOTH, PROVIDER: 'anthropic' })).toEqual({ provider: 'anthropic', variable: 'ANTHROPIC_API_KEY', key: 'sk-ant' });
  });

  it('names the missing variable, even when the other provider’s key is there', () => {
    expect(() => liveProvider({ ANTHROPIC_API_KEY: 'sk-ant' })).toThrow('needs OPENAI_API_KEY');
    expect(() => liveProvider({ PROVIDER: 'anthropic', OPENAI_API_KEY: 'sk-openai' })).toThrow('needs ANTHROPIC_API_KEY');
    expect(() => liveProvider({ PROVIDER: 'anthropic', ANTHROPIC_API_KEY: '  ' })).toThrow('needs ANTHROPIC_API_KEY');
  });

  it('refuses a provider it cannot test', () => {
    for (const name of ['local', 'Anthropic', 'toString']) expect(() => liveProvider({ ...BOTH, PROVIDER: name })).toThrow(`not "${name}"`);
  });
});
