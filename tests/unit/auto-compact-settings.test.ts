/** The share of the context window at which a message compacts the conversation first (#4543): off until chosen. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => env.userData, getVersion: () => '1.0.0' } }));

import { loadSettings, updateSettings } from '../../src/main/settings';

beforeAll(() => {
  env.userData = mkdtempSync(join(tmpdir(), 'so-auto-compact-'));
  // A hand-edited file with a share Settings does not offer.
  writeFileSync(join(env.userData, 'settings.json'), JSON.stringify({ settings: { ai: { autoCompact: 55 } } }));
});
afterAll(() => rmSync(env.userData, { recursive: true, force: true }));

describe('automatic compaction settings', () => {
  it('reads a share Settings does not offer as off', async () => {
    expect((await loadSettings()).settings.ai.autoCompact).toBeNull();
  });

  it('saves one of the offered shares, refuses any other, and turns off with null', async () => {
    let s = await updateSettings({ ai: { autoCompact: 80 } });
    expect(s.ai.autoCompact).toBe(80);
    s = await updateSettings({ ai: { autoCompact: 75 as never } });
    expect(s.ai.autoCompact).toBe(80);
    s = await updateSettings({ ai: { autoCompact: null } });
    expect(s.ai.autoCompact).toBeNull();
  });
});
