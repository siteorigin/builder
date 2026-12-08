/** The local server's context size as Settings stores it: what is saved, what is refused, and what a run is given. */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const userData = mkdtempSync(join(tmpdir(), 'so-settings-'));
vi.mock('electron', () => ({ app: { getPath: () => userData, isPackaged: false } }));
afterAll(() => rmSync(userData, { recursive: true, force: true }));

describe('the context size in Settings', () => {
  it('reads a hand-edited value that is not a usable size as automatic, and keeps a good one', async () => {
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({ settings: { ai: { local: { baseURL: 'http://127.0.0.1:8080/v1', contextWindow: 'lots' } } } })
    );
    const { loadSettings, localEndpoint, updateSettings } = await import('../../src/main/settings');
    expect((await loadSettings()).settings.ai.local.contextWindow).toBeNull();

    await updateSettings({ ai: { local: { contextWindow: 8192 } } });
    expect((await localEndpoint()).contextWindow).toBe(8192);
    // A value that is not a usable size never erases the one in use.
    for (const bad of ['16384', 512, 4096.5, -1]) {
      const s = await updateSettings({ ai: { local: { contextWindow: bad as unknown as number } } });
      expect(s.ai.local.contextWindow).toBe(8192);
    }
    // The rest of the same change still applies.
    const s = await updateSettings({ ai: { local: { contextWindow: 'x' as unknown as number, toolMode: 'native' } } });
    expect(s.ai.local).toMatchObject({ contextWindow: 8192, toolMode: 'native' });
    // Null is how the author goes back to automatic.
    expect((await updateSettings({ ai: { local: { contextWindow: null } } })).ai.local.contextWindow).toBeNull();
    expect((await localEndpoint()).contextWindow).toBeNull();
  });

  it('ignores a change that is not shaped like one, and still applies the well-formed parts of a mixed change (#1856)', async () => {
    const { loadSettings, settingsPatch, updateSettings } = await import('../../src/main/settings');
    const before = structuredClone((await loadSettings()).settings);
    for (const bad of [
      null,
      undefined,
      'x',
      7,
      [],
      { ai: 'bad' },
      { ai: { local: 'bad' } },
      { ai: { local: ['x'], models: 5 } },
      { shortcuts: 'Mod+K' },
      { ai: { local: { modelsByServer: 'x' } } }
    ])
      expect(await updateSettings(bad as never)).toEqual(before);
    expect(settingsPatch({ ai: { local: 'bad', models: null, provider: 'anthropic' }, shortcuts: 3, appearance: 'dark' })).toEqual({
      ai: { provider: 'anthropic' },
      appearance: 'dark'
    });
    const s = await updateSettings({
      ai: { local: { toolMode: 'constrained-json', modelsByServer: 'x' }, models: 'y' },
      shortcuts: null,
      appearance: 'dark'
    } as never);
    expect(s.ai.local.toolMode).toBe('constrained-json');
    expect(s.ai.local.modelsByServer).toEqual(before.ai.local.modelsByServer);
    expect(s.ai.models).toEqual(before.ai.models);
    expect(s.shortcuts).toEqual(before.shortcuts);
    expect(s.appearance).toBe('dark');

    // A value of the wrong kind keeps the one saved: it never reaches the file, where it could not be written (a BigInt)
    // or would break what reads it back (a model ID that is not text).
    const now = structuredClone((await loadSettings()).settings);
    for (const bad of [
      { ai: { local: { toolMode: 1n } } },
      { ai: { local: { toolMode: 'json', allowRemote: 'false', baseURL: { toString: null } } } },
      { ai: { models: { openai: 42, local: ['m'] }, provider: 'other', sendOnEnter: 'yes', askToKeepChanges: 'yes' } },
      { appearance: 'blue', developerMode: 1, gitSnapshots: 'true', unknownSetting: 'x' }
    ])
      expect(await updateSettings(bad as never)).toEqual(now);
    expect(Object.hasOwn((await loadSettings()).settings, 'unknownSetting')).toBe(false);
    expect(settingsPatch({ ai: { local: { allowRemote: 'false', toolMode: 'auto' } } })).toEqual({ ai: { local: { toolMode: 'auto' } } });
    // The well-formed values still apply, a per-server model among them.
    const good = await updateSettings({
      ai: {
        models: { openai: 'gpt-x' },
        local: { allowRemote: false, modelsByServer: { 'http://127.0.0.1:8080/v1': 'llama' } },
        sendOnEnter: false,
        askToKeepChanges: true
      }
    });
    expect(good.ai.models.openai).toBe('gpt-x');
    expect(good.ai.sendOnEnter).toBe(false);
    // Ask me to keep AI changes (#4549), off until the author turns it on.
    expect(now.ai.askToKeepChanges).toBe(false);
    expect(good.ai.askToKeepChanges).toBe(true);
    expect(Object.values(good.ai.local.modelsByServer)).toContain('llama');
  });
});
