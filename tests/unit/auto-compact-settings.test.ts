/**
 * The share of the context window at which a message compacts the conversation first (#4543): nothing chosen until the
 * author chooses, which compacts a small window at its default (#5306), and 'off' when they turn it off.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => env.userData, getVersion: () => '1.0.0' } }));

import { loadSettings, updateSettings } from '../../src/main/settings';
import { autoCompactAt, SMALL_WINDOW_AUTO_COMPACT, SMALL_WINDOW_TOKENS } from '@shared/context-usage';

beforeAll(() => {
  env.userData = mkdtempSync(join(tmpdir(), 'so-auto-compact-'));
  // A hand-edited file with a share Settings does not offer.
  writeFileSync(join(env.userData, 'settings.json'), JSON.stringify({ settings: { ai: { autoCompact: 55 } } }));
});
afterAll(() => rmSync(env.userData, { recursive: true, force: true }));

describe('automatic compaction settings', () => {
  it('reads a share Settings does not offer as no choice', async () => {
    expect((await loadSettings()).settings.ai.autoCompact).toBeNull();
  });

  it('saves one of the offered shares or off, refuses any other, and goes back to no choice with null', async () => {
    let s = await updateSettings({ ai: { autoCompact: 80 } });
    expect(s.ai.autoCompact).toBe(80);
    s = await updateSettings({ ai: { autoCompact: 75 as never } });
    expect(s.ai.autoCompact).toBe(80);
    s = await updateSettings({ ai: { autoCompact: 'off' } });
    expect(s.ai.autoCompact).toBe('off');
    // Off is kept on disk as it was chosen, not as no choice.
    expect(JSON.parse(readFileSync(join(env.userData, 'settings.json'), 'utf8')).settings.ai.autoCompact).toBe('off');
    s = await updateSettings({ ai: { autoCompact: null } });
    expect(s.ai.autoCompact).toBeNull();
  });

  it('compacts a window of 16K or less at its default while nothing is chosen, and never once turned off (#5306)', () => {
    expect([SMALL_WINDOW_TOKENS, SMALL_WINDOW_AUTO_COMPACT]).toEqual([16_384, 80]);
    for (const window of [1, 4096, 8192, 16_384]) {
      expect(autoCompactAt(null, window)).toBe(80);
      expect(autoCompactAt('off', window)).toBeNull();
      expect(autoCompactAt(70, window)).toBe(70);
    }
    expect(autoCompactAt(null, 16_385)).toBeNull();
    expect(autoCompactAt(null, 20_480)).toBeNull();
    expect(autoCompactAt(null, 20_480, true)).toBe(80);
    expect(autoCompactAt('off', 20_480, true)).toBeNull();
    expect(autoCompactAt(90, 20_480, true)).toBe(90);
    expect(autoCompactAt(null, 200_000)).toBeNull();
    expect(autoCompactAt(90, 200_000)).toBe(90);
    // A window not known yet is not taken for a small one.
    expect(autoCompactAt(null, 0)).toBeNull();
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
