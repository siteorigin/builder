import { describe, expect, it } from 'vitest';
import type { ProviderStatus } from '@shared/api';
const load = (path: string) => import(/* @vite-ignore */ path);
const { aiUnconnected } = (await load('../../src/renderer/src/lib/ai-features')) as {
  aiUnconnected: (p: ProviderStatus[], chosen?: string) => boolean;
};

const p = (id: string, configured: boolean, ok?: boolean) =>
  ({ id, configured, ...(ok === undefined ? {} : { check: { ok } }) }) as unknown as ProviderStatus;

describe('aiUnconnected', () => {
  it('says nothing before the providers are read', () => {
    expect(aiUnconnected([])).toBe(false);
  });
  it('is true while no provider has a key and no local model passed its check', () => {
    expect(aiUnconnected([p('openai', false), p('anthropic', false), p('local', false)])).toBe(true);
    expect(aiUnconnected([p('openai', false), p('local', true, false)])).toBe(true);
  });
  it('is false once a hosted provider or a checked local model is connected', () => {
    expect(aiUnconnected([p('openai', true), p('local', false)])).toBe(false);
    expect(aiUnconnected([p('openai', false), p('anthropic', true)])).toBe(false);
    expect(aiUnconnected([p('openai', false), p('local', true)])).toBe(false);
    expect(aiUnconnected([p('openai', false), p('local', true, true)])).toBe(false);
  });
  it('counts the free SiteOrigin tier, offered to everyone, only once it is the provider chosen (#3865)', () => {
    const list = [p('siteorigin', true), p('openai', false), p('anthropic', false), p('local', false)];
    expect(aiUnconnected(list, 'openai')).toBe(true);
    expect(aiUnconnected(list)).toBe(true);
    expect(aiUnconnected(list, 'siteorigin')).toBe(false);
    // A provider that is ready counts whichever is chosen.
    expect(aiUnconnected([p('siteorigin', true), p('openai', false), p('anthropic', true)], 'openai')).toBe(false);
    expect(aiUnconnected([p('siteorigin', true), p('openai', true)], 'anthropic')).toBe(false);
    expect(aiUnconnected([p('siteorigin', true), p('openai', false), p('local', true, true)], 'openai')).toBe(false);
  });
});
