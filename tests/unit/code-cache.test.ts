/**
 * The editor window keeps compiled code from a script's first run until this build's editor has run once, so the
 * second launch after an update reuses it (#958), and returns to Chromium's default after that, so the preview's
 * scripts (a new dev server port each launch) are not stored every launch.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CODE_CACHE_NOTE,
  createEditorCodeCache,
  keepsMainCode,
  MAIN_CODE_CACHE,
  mainCodeCacheDir,
  pruneMainCodeCache
} from '../../src/main/code-cache';

const dirs: string[] = [];
const profile = () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-code-cache-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('the editor window’s code cache policy', () => {
  it('keeps code from the first run until the build’s editor has run, then uses Chromium’s default', async () => {
    const dir = profile();
    const first = createEditorCodeCache(() => dir, 'build A');
    expect(await first.policy()).toBe('bypassHeatCheck');
    await first.ran();
    // A window made later in the same launch (macOS reopens one), and the next launch of the build.
    expect(await first.policy()).toBe('code');
    expect(await createEditorCodeCache(() => dir, 'build A').policy()).toBe('code');
    expect(readFileSync(join(dir, CODE_CACHE_NOTE), 'utf8')).toBe('build A');
  });

  it('keeps code from the first run again for another build, and once the cache is cleared', async () => {
    const dir = profile();
    await createEditorCodeCache(() => dir, 'build A').ran();
    // An update: the new build's scripts have never run.
    expect(await createEditorCodeCache(() => dir, 'build B').policy()).toBe('bypassHeatCheck');
    // Clearing Chromium's code cache clears the note with it.
    rmSync(join(dir, 'Code Cache'), { recursive: true, force: true });
    expect(await createEditorCodeCache(() => dir, 'build A').policy()).toBe('bypassHeatCheck');
  });

  it('asks where the profile is only when it needs it', async () => {
    const dir = profile();
    let at = join(dir, 'not yet');
    const cache = createEditorCodeCache(() => at, 'build A');
    at = join(dir, 'profile');
    await cache.ran();
    expect(readFileSync(join(at, CODE_CACHE_NOTE), 'utf8')).toBe('build A');
  });

  it('a note it cannot write only means the next launch keeps code from the first run again', async () => {
    const dir = profile();
    // A file where the folder should be.
    writeFileSync(join(dir, 'Code Cache'), '');
    const cache = createEditorCodeCache(() => dir, 'build A');
    await expect(cache.ran()).resolves.toBeUndefined();
    expect(await createEditorCodeCache(() => dir, 'build A').policy()).toBe('bypassHeatCheck');
  });
});

describe('the main process’s compiled scripts (boot.ts)', () => {
  it('are kept per build inside Chromium’s code cache folder, so a cleared cache takes them too', () => {
    const dir = profile();
    const a = mainCodeCacheDir(dir, '0.1.0 abc 2026-12-01');
    expect(a.startsWith(join(dir, 'Code Cache', 'siteorigin-main'))).toBe(true);
    expect(MAIN_CODE_CACHE.startsWith('Code Cache')).toBe(true);
    expect(mainCodeCacheDir(dir, '0.1.0 abc 2026-12-01')).toBe(a);
    expect(mainCodeCacheDir(dir, '0.1.0 def 2026-12-02')).not.toBe(a);
  });

  it('lose what other builds kept once the app has started, and keep this build’s', async () => {
    const dir = profile();
    const mine = mainCodeCacheDir(dir, 'this build');
    const other = mainCodeCacheDir(dir, 'an older build');
    for (const d of [mine, other]) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'entry'), 'compiled');
    }
    await pruneMainCodeCache(dir, mine);
    expect(existsSync(join(mine, 'entry'))).toBe(true);
    expect(existsSync(other)).toBe(false);
    // Nothing kept (an AppImage): every build's go.
    await pruneMainCodeCache(dir, '');
    expect(existsSync(mine)).toBe(false);
    // A profile with none at all is fine.
    await expect(pruneMainCodeCache(profile(), '')).resolves.toBeUndefined();
  });

  it('are not kept from an AppImage, which Linux mounts somewhere new each launch', () => {
    expect(keepsMainCode({})).toBe(true);
    expect(keepsMainCode({ APPIMAGE: '/home/a/SiteOrigin Builder.AppImage' })).toBe(false);
  });
});
