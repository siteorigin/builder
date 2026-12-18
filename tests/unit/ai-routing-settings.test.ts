/** Automatic routing in the main process's settings (#3866): off by default, with no frontier model until one is chosen. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => env.userData, getVersion: () => '1.0.0' } }));

import { loadSettings, updateSettings } from '../../src/main/settings';

beforeAll(() => {
  env.userData = mkdtempSync(join(tmpdir(), 'so-routing-'));
  // A hand-edited file with values that are not routing's own.
  writeFileSync(
    join(env.userData, 'settings.json'),
    JSON.stringify({ settings: { ai: { routing: 'sometimes', frontier: 'gemini', editorThinking: 'false' } } })
  );
});
afterAll(() => rmSync(env.userData, { recursive: true, force: true }));

describe('automatic routing settings', () => {
  it('reads values that are not routing’s own as fixed routing with no frontier model', async () => {
    const { settings } = await loadSettings();
    expect(settings.ai.routing).toBe('fixed');
    expect(settings.ai.frontier).toBeNull();
  });

  it('keeps Thinking on unless explicitly turned off, including after switching sizes and using Automatic', async () => {
    expect((await loadSettings()).settings.ai.editorThinking).toBe(true);
    expect((await updateSettings({ ai: { editorThinking: false } })).ai.editorThinking).toBe(false);
    await updateSettings({ ai: { editorModel: 'local-2b', routing: 'automatic' } });
    await updateSettings({ ai: { editorThinking: 1 as never, editorModel: 'local-0.8b' } });
    expect((await loadSettings()).settings.ai.editorThinking).toBe(false);
    await updateSettings({ ai: { editorThinking: true, editorModel: null, routing: 'fixed' } });
    expect((await loadSettings()).settings.ai.editorThinking).toBe(true);
  });

  it('saves routing and the frontier provider, and refuses anything else', async () => {
    let s = await updateSettings({ ai: { routing: 'automatic', frontier: 'anthropic' } });
    expect(s.ai).toMatchObject({ routing: 'automatic', frontier: 'anthropic' });
    s = await updateSettings({ ai: { routing: 'always' as never, frontier: 'siteorigin' as never } });
    expect(s.ai).toMatchObject({ routing: 'automatic', frontier: 'anthropic' });
    // None turns escalation to a frontier model off.
    s = await updateSettings({ ai: { frontier: null } });
    expect(s.ai.frontier).toBeNull();
  });
});
