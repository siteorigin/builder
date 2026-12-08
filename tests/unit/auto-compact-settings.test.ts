/** The share of the context window at which a message compacts the conversation first (#4543): off until chosen. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

  it.skipIf(process.platform === 'win32')('keeps the share on disk when saving a new one fails', async () => {
    await updateSettings({ ai: { autoCompact: 90 } });
    chmodSync(env.userData, 0o500);
    try {
      await expect(updateSettings({ ai: { autoCompact: 70 } })).rejects.toThrow();
      // Two at once, both failing: neither is taken up, not even the first, which never reached the disk either.
      const both = await Promise.allSettled([updateSettings({ ai: { autoCompact: 70 } }), updateSettings({ ai: { autoCompact: 80 } })]);
      expect(both.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    } finally {
      chmodSync(env.userData, 0o700);
    }
    // A request compacts at the share Settings still shows.
    expect((await loadSettings()).settings.ai.autoCompact).toBe(90);
  });
});
