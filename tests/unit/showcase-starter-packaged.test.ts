/**
 * The Component showcase is a development fixture (#2335): a packaged build neither offers it nor makes it from a
 * code path that is not the dialog, the way it refuses a `devOnly` theme; a development run still makes it.
 */
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '', packaged: false }));
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return env.packaged;
    },
    getPath: () => env.userData,
    getVersion: () => '0.0.0',
    getAppPath: () => process.cwd(),
  },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: {},
}));

const { Controller } = await import('../../src/main/controller');
const { startersFor } = await import('@catalogue/starters');
const { listThemes } = await import('@catalogue/index');

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-showcase-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
  env.packaged = false;
});
afterEach(() =>
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })),
);

describe('the Component showcase starter in a packaged build', () => {
  it('is the only starter marked development-only', () => {
    for (const theme of listThemes())
      expect(startersFor(theme.id).filter((s) => s.devOnly).map((s) => s.id), theme.id).toEqual([
        'showcase',
      ]);
  });

  it('is refused before anything is made', async () => {
    env.packaged = true;
    const parent = temp('parent');
    const c = new Controller(() => null as never);
    const r = await partOf<{
      createProject(
        o: object,
        a: AbortController,
      ): Promise<{ ok: boolean; message?: string }>;
    }>(c, 'lifecycle').createProject(
      {
        name: 'Showcase',
        parentDir: parent,
        starter: 'showcase',
        sampleImages: false,
      },
      new AbortController(),
    );
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/development fixture/);
    expect(existsSync(join(parent, 'showcase'))).toBe(false);
  });
});
