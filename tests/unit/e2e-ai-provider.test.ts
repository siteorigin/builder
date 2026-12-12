import { describe, expect, it } from 'vitest';
// @ts-expect-error the helper is plain JavaScript
import { liveCases, liveModel, liveProvider } from '../e2e/ai-provider.mjs';

const BOTH = { OPENAI_API_KEY: 'sk-openai', ANTHROPIC_API_KEY: 'sk-ant' };

describe('the live AI smoke test’s provider', () => {
  it('uses the app default or the explicitly requested listed model, refusing an unknown ID before a paid call', () => {
    const models = [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6-luna' }];
    expect(liveModel({}, models)).toBe(models[0]);
    expect(liveModel({ AI_TEST_MODEL: ' gpt-6-luna ' }, models)).toBe(models[1]);
    expect(() => liveModel({ AI_TEST_MODEL: 'gpt6-luna' }, models)).toThrow('AI_TEST_MODEL');
    expect(() => liveModel({ AI_TEST_MODEL: models[1].id }, [{ id: 'claude-sonnet-5-5' }])).toThrow('AI_TEST_MODEL');
  });

  it('is OpenAI unless PROVIDER says otherwise, with that provider’s key only', () => {
    expect(liveProvider(BOTH)).toEqual({ provider: 'openai', variable: 'OPENAI_API_KEY', key: 'sk-openai' });
    expect(liveProvider({ ...BOTH, PROVIDER: '' }).provider).toBe('openai');
    expect(liveProvider({ ...BOTH, PROVIDER: 'anthropic' })).toEqual({
      provider: 'anthropic',
      variable: 'ANTHROPIC_API_KEY',
      key: 'sk-ant'
    });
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

describe('the live AI smoke test’s cases', () => {
  it('runs the targeted and multi-step cases when ONLY is unset, and either alone when named', () => {
    expect(liveCases({})).toEqual(['targeted', 'multi']);
    expect(liveCases({ ONLY: '' })).toEqual(['targeted', 'multi']);
    expect(liveCases({ ONLY: 'both' })).toEqual(['targeted', 'multi']);
    expect(liveCases({ ONLY: 'targeted' })).toEqual(['targeted']);
    expect(liveCases({ ONLY: 'multi' })).toEqual(['multi']);
  });

  it('runs each table path only when it is named (#3990)', () => {
    expect(liveCases({ ONLY: 'table-managed' })).toEqual(['table-managed']);
    expect(liveCases({ ONLY: 'table-code' })).toEqual(['table-code']);
    for (const env of [{}, { ONLY: 'both' }, { ONLY: 'targeted' }, { ONLY: 'multi' }])
      expect(liveCases(env).some((c: string) => c.startsWith('table-'))).toBe(false);
  });

  it('refuses a case it does not have', () => {
    for (const name of ['table', 'managed', 'code', 'table_managed', 'Table-managed', 'toString', 'all'])
      expect(() => liveCases({ ONLY: name })).toThrow(`not "${name}"`);
  });
});
