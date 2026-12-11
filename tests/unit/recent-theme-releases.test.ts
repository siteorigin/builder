/**
 * The theme releases the recent projects record (#5350, settings.ts recentThemeReleases): what keeps a release kept for
 * a project that isn't open. Each project's theme lock as it is on disk, or the pin recorded when it was last opened
 * when the lock isn't there or is damaged, and a lock that doesn't answer in time leaves nothing settled.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

type Settings = typeof import('../../src/main/settings');
const dirs: string[] = [];
let root = '';
let settings: Settings;
const D = (c: string) => c.repeat(64);

beforeEach(async () => {
  env.userData = realpathSync(mkdtempSync(join(tmpdir(), 'so-pins-userdata-')));
  root = realpathSync(mkdtempSync(join(tmpdir(), 'so-pins-sites-')));
  dirs.push(env.userData, root);
  vi.resetModules();
  settings = await import('../../src/main/settings');
});
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/**
 * A listed project, recorded with the pin `recorded`, its lock on disk holding `theme` (none when undefined) and, when
 * given, `components`.
 */
async function listed(folder: string, recorded: { id: string; digest: string } | null, theme?: unknown, components?: unknown) {
  const dir = join(root, folder);
  mkdirSync(join(dir, 'siteorigin'), { recursive: true });
  writeFileSync(join(dir, 'siteorigin.project.json'), '{}');
  if (theme !== undefined)
    writeFileSync(
      join(dir, 'siteorigin', 'theme-lock.json'),
      JSON.stringify({ schemaVersion: 1, theme, ...(components === undefined ? {} : { components }) })
    );
  await settings.addRecent(dir, folder, folder, undefined, recorded ? [recorded] : null);
  return dir;
}

describe('the releases recent projects record', () => {
  it('reads each project’s lock, and the pin recorded for it when the lock isn’t there or is damaged', async () => {
    // Updated since it was opened: the lock on disk is what it uses now.
    await listed('updated', { id: 'studio', digest: D('a') }, { id: 'studio', version: '1.1.0', digest: D('b') });
    // On a drive that isn't connected: what it recorded.
    rmSync(join(root, 'gone'), { recursive: true, force: true });
    await settings.addRecent(join(root, 'gone'), 'gone', 'gone', undefined, [{ id: 'studio', digest: D('c') }]);
    // Damaged: no theme ID, or a digest that names no manifest.
    await listed('no-id', { id: 'studio', digest: D('d') }, { version: '1.0.0' });
    await listed('bad-digest', { id: 'studio', digest: D('e') }, { id: 'studio', version: '1.0.0', digest: 'bad' });
    // On a theme the app ships, with no digest: no release, whatever it recorded.
    await listed('shipped', { id: 'studio', digest: D('f') }, { id: 'foundation', version: '0.1.0' });
    // Never recorded one, and its lock has none.
    await listed('plain', null);
    const { pins, settled } = await settings.recentThemeReleases();
    expect(settled).toBe(true);
    expect(pins.map((p) => p.digest).sort()).toEqual([D('b'), D('c'), D('d'), D('e')]);
    // Never shown with the recent list.
    expect((await settings.recents()).some((r) => 'themeReleases' in r)).toBe(false);
  });

  it('reads the release each of a project’s theme definitions came from, a mixed-in theme’s too (#5352)', async () => {
    const entry = (componentId: string, extra: Record<string, unknown>) => ({ componentId, version: '1.0.0', hash: 'h', ...extra });
    await listed(
      'mixed',
      { id: 'studio', digest: D('a') },
      { id: 'studio', version: '1.1.0', digest: D('b') },
      {
        // Held back on the theme's earlier release, and one from a theme it mixes sections in from.
        'studio.hero.split': entry('hero.split', { theme: 'studio', digest: D('c') }),
        'harbour.hero.split': entry('hero.split', { theme: 'harbour', digest: D('d') }),
        'harbour.cta': entry('cta', { theme: 'harbour', digest: D('d') }),
        // From the theme's own release, already its pin.
        'studio.cta': entry('cta', { theme: 'studio', digest: D('b') }),
        // From a release the app ships, or damaged: none.
        'foundation.cta': entry('cta', {}),
        bad: entry('cta', { theme: 'harbour', digest: 'bad' }),
        worse: null
      }
    );
    // On a theme the app ships, with a section mixed in from an installed one.
    await listed(
      'shipped',
      null,
      { id: 'foundation', version: '0.1.0' },
      { 'harbour.cta': entry('cta', { theme: 'harbour', digest: D('e') }) }
    );
    const { pins, settled } = await settings.recentThemeReleases();
    expect(settled).toBe(true);
    expect(pins.map((p) => `${p.id}:${p.digest[0]}`).sort()).toEqual(['harbour:d', 'harbour:e', 'studio:b', 'studio:c']);
  });

  it('settles nothing while a project’s lock doesn’t answer in time, or the settings couldn’t be read', async () => {
    const slow = await listed('slow', { id: 'studio', digest: D('a') }, { id: 'studio', version: '1.1.0', digest: D('b') });
    // Another project answers at once: one that doesn't still unsettles the lot.
    await listed('quick', null, { id: 'studio', version: '1.2.0', digest: D('c') });
    const { promises } = await import('node:fs');
    const readFile = promises.readFile.bind(promises);
    // The lock alone never answers, as on a share that doesn't respond.
    vi.spyOn(promises, 'readFile').mockImplementation(((path: Parameters<typeof readFile>[0], ...rest: unknown[]) =>
      String(path).startsWith(slow)
        ? new Promise(() => undefined)
        : (readFile as (...a: unknown[]) => Promise<unknown>)(path, ...rest)) as typeof promises.readFile);
    // Waited for two seconds, on real time, so the other project's lock is read as it would be.
    const { pins, settled } = await settings.recentThemeReleases();
    expect(settled).toBe(false);
    expect(pins.map((p) => p.digest).sort()).toEqual([D('a'), D('c')]);
  });

  it('records the releases a project uses as its lock changes, for when its folder can’t be read', async () => {
    const dir = await listed('switched', { id: 'studio', digest: D('a') });
    await settings.setRecentThemeReleases(dir, [{ id: 'harbor', digest: D('b') }]);
    // Its drive disconnected: what it last recorded stands for it.
    rmSync(dir, { recursive: true });
    expect((await settings.recentThemeReleases()).pins).toEqual([{ id: 'harbor', digest: D('b') }]);
    // With a section mixed in from another theme's release (#5352): both stand for it.
    await settings.setRecentThemeReleases(dir, [
      { id: 'harbor', digest: D('b') },
      { id: 'studio', digest: D('d') }
    ]);
    expect((await settings.recentThemeReleases()).pins).toEqual([
      { id: 'harbor', digest: D('b') },
      { id: 'studio', digest: D('d') }
    ]);
    // Switched to a theme the app ships, with nothing mixed in: no release.
    await settings.setRecentThemeReleases(dir, []);
    expect((await settings.recentThemeReleases()).pins).toEqual([]);
    // A folder that isn't listed records nothing.
    await settings.setRecentThemeReleases(join(root, 'elsewhere'), [{ id: 'studio', digest: D('c') }]);
    expect((await settings.recentThemeReleases()).pins).toEqual([]);
  });

  it('keeps the releases a project moved off while it is listed, beside the one its lock names (#5353)', async () => {
    // Moved from Studio 1.0.0 (a) to 1.1.0 (b): its lock names b, and its Undo puts a back.
    const dir = await listed('moved', { id: 'studio', digest: D('b') }, { id: 'studio', version: '1.1.0', digest: D('b') });
    await settings.setRecentThemeReleases(dir, [{ id: 'studio', digest: D('b') }], [{ id: 'studio', digest: D('a') }]);
    expect((await settings.recentThemeReleases()).pins).toEqual([
      { id: 'studio', digest: D('b') },
      { id: 'studio', digest: D('a') }
    ]);
    // A later opening that moved off nothing, or wrote before it knew of a, never takes a away.
    await settings.addRecent(dir, 'moved', 'moved', undefined, [{ id: 'studio', digest: D('b') }]);
    await settings.setRecentThemeReleases(dir, [{ id: 'studio', digest: D('b') }], []);
    expect((await settings.recentThemeReleases()).pins).toContainEqual({ id: 'studio', digest: D('a') });
    // One it moves off next is added.
    writeFileSync(
      join(dir, 'siteorigin', 'theme-lock.json'),
      JSON.stringify({ schemaVersion: 1, theme: { id: 'studio', version: '1.2.0', digest: D('c') } })
    );
    await settings.setRecentThemeReleases(dir, [{ id: 'studio', digest: D('c') }], [{ id: 'studio', digest: D('b') }]);
    expect((await settings.recentThemeReleases()).pins.map((p) => p.digest).sort()).toEqual([D('a'), D('b'), D('c')]);
    // Never shown with the recent list.
    expect((await settings.recents()).some((r) => 'historyReleases' in r)).toBe(false);
    // Moved to another folder: they go with it.
    const moved = join(root, 'moved-here');
    rmSync(dir, { recursive: true });
    mkdirSync(join(moved, 'siteorigin'), { recursive: true });
    writeFileSync(join(moved, 'siteorigin.project.json'), '{}');
    await settings.addRecent(moved, 'moved', 'moved', dir, []);
    expect((await settings.recentThemeReleases()).pins.map((p) => p.digest).sort()).toEqual([D('a'), D('b')]);
  });

  it('settles nothing when the settings file couldn’t be read', async () => {
    await listed('one', { id: 'studio', digest: D('a') }, { id: 'studio', version: '1.0.0', digest: D('a') });
    writeFileSync(join(env.userData, 'settings.json'), '{ damaged');
    vi.resetModules();
    settings = await import('../../src/main/settings');
    expect(await settings.recentThemeReleases()).toEqual({ pins: [], settled: false });
  });
});
