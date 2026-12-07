/** The free SiteOrigin AI tier in the main process's settings (#3865): no key, one model, a status, and its secrets. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SITEORIGIN_AI_DISCLOSURE, SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => env.userData, getVersion: () => '1.0.0' } }));

import {
  keyValues,
  loadSettings,
  providerStatuses,
  recordSiteOriginCheck,
  setKey,
  siteOriginOrigin,
  updateSettings
} from '../../src/main/settings';

beforeAll(() => {
  env.userData = mkdtempSync(join(tmpdir(), 'so-free-tier-'));
});
afterAll(() => rmSync(env.userData, { recursive: true, force: true }));

const session = () => join(env.userData, 'siteorigin-ai-session.json');

describe('the free SiteOrigin AI tier in settings', () => {
  it('takes no key, and refuses one before anything is written', async () => {
    await expect(setKey('siteorigin', 'sk-anything-at-all')).rejects.toThrow('SiteOrigin AI needs no key.');
    expect(existsSync(join(env.userData, 'api-keys.json'))).toBe(false);
  });

  it('is listed first, always choosable, with its model and what it receives, and no key or billing', async () => {
    const [first, ...rest] = await providerStatuses();
    expect(first).toEqual({
      id: 'siteorigin',
      label: 'SiteOrigin AI',
      configured: true,
      source: null,
      storage: 'local-file',
      models: [expect.objectContaining({ id: SITEORIGIN_AI_MODEL.id, label: SITEORIGIN_AI_MODEL.label })],
      disclosure: SITEORIGIN_AI_DISCLOSURE
    });
    expect(rest.map((p) => p.id)).toEqual(['openai', 'anthropic', 'local']);
    recordSiteOriginCheck({ ok: false, cause: 'quota', message: 'Used up.', resetAt: '2026-12-07T00:00:00.000Z' });
    expect((await providerStatuses())[0].serviceCheck).toEqual({
      ok: false,
      cause: 'quota',
      message: 'Used up.',
      resetAt: '2026-12-07T00:00:00.000Z'
    });
  });

  it('keeps its one model, whatever a change or the settings file asks for', async () => {
    expect((await loadSettings()).settings.ai.models.siteorigin).toBe(SITEORIGIN_AI_MODEL.id);
    const s = await updateSettings({ ai: { provider: 'siteorigin', models: { siteorigin: 'gpt-6.2-sol' } } });
    expect(s.ai.provider).toBe('siteorigin');
    expect(s.ai.models.siteorigin).toBe(SITEORIGIN_AI_MODEL.id);
  });

  it('is served from production in a packaged build, whatever the environment says', () => {
    process.env.SITEORIGIN_HOSTED_AI_URL = 'http://127.0.0.1:1';
    try {
      expect(siteOriginOrigin()).toBe('https://ai.siteorigin.com');
    } finally {
      delete process.env.SITEORIGIN_HOSTED_AI_URL;
    }
  });

  it('gives its saved secret to a publication’s leak check, and never makes one to do so', async () => {
    const before = await keyValues();
    expect(existsSync(session())).toBe(false);
    expect(before.some((v) => v.startsWith('sid_'))).toBe(false);
    const secret = `sid_${'x'.repeat(43)}`;
    writeFileSync(session(), JSON.stringify({ installations: { 'https://ai.siteorigin.com': secret } }), { mode: 0o600 });
    expect(await keyValues()).toContain(secret);
    expect(JSON.parse(readFileSync(session(), 'utf8')).installations['https://ai.siteorigin.com']).toBe(secret);
  });
});
