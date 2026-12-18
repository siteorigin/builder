import { describe, expect, it } from 'vitest';
import type { ProviderStatus } from '@shared/api';
const load = (path: string) => import(/* @vite-ignore */ path);
const { aiUnconnected, editorSetupIssue } = (await load('../../src/renderer/src/lib/ai-features')) as {
  aiUnconnected: (p: ProviderStatus[], chosen?: string) => boolean;
  editorSetupIssue: (unconnected: boolean, fixed: string | null, active?: string | null) => string | null;
};

const p = (id: string, configured: boolean, ok?: boolean) =>
  ({ id, configured, ...(ok === undefined ? {} : { check: { ok } }) }) as unknown as ProviderStatus;

describe('editor setup guidance', () => {
  it('distinguishes an active offline editor from a missing provider', () => {
    expect(editorSetupIssue(true, 'local-2b', 'local-2b')).toBeNull();
    expect(editorSetupIssue(true, null, 'local-0.8b')).toBeNull();
    expect(editorSetupIssue(true, null, null)).toBe('provider');
    expect(editorSetupIssue(false, null, null)).toBeNull();
  });
  it('waits for status and recommends starting a missing fixed model even with a saved provider', () => {
    expect(editorSetupIssue(true, 'local-2b', undefined)).toBeNull();
    expect(editorSetupIssue(false, 'local-2b', null)).toBe('editor');
    expect(editorSetupIssue(true, 'local-2b', 'local-0.8b')).toBe('editor');
  });
});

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
