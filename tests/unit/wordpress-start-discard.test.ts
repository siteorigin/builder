/**
 * Delete project, offered when a project just made from a WordPress site can't read that site (#4106): it closes the
 * project and moves its folder to the Trash, but only the folder this app made for that start, while it is the one open.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { editorView } from './editor-feed';
import { partOf } from './controller-parts';

/** A character the preview refuses in a folder's path that this system lets a folder's name have: Windows allows no “?”. */
const ODD = process.platform === 'win32' ? '#' : '?';

const trash = vi.hoisted(() => ({ items: [] as string[], fails: null as Error | null }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => tmpdir(), getVersion: () => '0.0.0' },
  BrowserWindow: class {},
  dialog: {},
  shell: {
    trashItem: async (path: string) => {
      if (trash.fails) throw trash.fails;
      const { rmSync } = await import('node:fs');
      trash.items.push(path);
      rmSync(path, { recursive: true, force: true });
    }
  }
}));
// `atTrust` runs as the new project is trusted, once it holds its lock and before the switch to it: the last point an
// attempt can still be called off or fail, since its website tools are set up once the editor has it (#3830).
const settings = vi.hoisted(() => ({
  removed: [] as string[],
  recentsFail: false,
  recents: 0,
  atTrust: null as null | ((dir: string) => Promise<void> | void)
}));
vi.mock('../../src/main/settings', () => ({
  addRecent: async () => {
    settings.recents++;
    if (settings.recentsFail) throw new Error('EACCES: permission denied, open settings.json');
  },
  renameRecent: async () => {
    if (settings.recentsFail) throw new Error('EACCES: permission denied, open settings.json');
  },
  removeRecent: async (dir: string) => {
    settings.removed.push(dir);
  },
  isTrusted: async () => true,
  trust: async (dir: string) => {
    await settings.atTrust?.(dir);
  },
  loadSettings: async () => ({ settings: { developerMode: false } })
}));
// The website tools install stands in for npm: by default it finishes at once; a test can make it wait for Cancel,
// fail, or write into the folder while it runs. A creation stages its install beside the project (stageDependencies);
// here the install runs in the project when it is moved in, once the project is locked, as npm did there. `staged`
// records each creation's staging: what the project held when it began, and whether it was discarded.
const deps = vi.hoisted(() => ({
  run: null as null | ((dir: string, signal?: AbortSignal, onLine?: (l: string) => void) => Promise<void>),
  previewFails: false,
  // Whether the tools are found set up: by default, once an install into the folder has finished.
  ready: null as boolean | null,
  installed: new Set<string>(),
  installs: 0,
  starts: 0,
  staged: [] as Array<{ dir: string; held: string[]; discarded: boolean; files: Record<string, string> }>,
  discard: null as null | (() => Promise<void>),
  atInstall: null as null | { manifest: boolean; lock: boolean },
  onStage: null as null | (() => void),
  // The site's document as each preview server found it when it started.
  startedWith: [] as string[]
}));
vi.mock('../../src/main/runtime/manager', async () => {
  const { existsSync, readdirSync } = await import('node:fs');
  const prepareDependencies = async (dir: string, onLine: (l: string) => void, signal?: AbortSignal) => {
    // npm never starts once its install has been called off.
    if (signal?.aborted) throw new Error('Canceled');
    deps.installs++;
    // What the project held as its install began: its manifest, and its lock taken.
    deps.atInstall = { manifest: existsSync(`${dir}/siteorigin.project.json`), lock: existsSync(`${dir}/.siteorigin/lock.json`) };
    const run = deps.run;
    deps.run = null;
    await run?.(dir, signal, onLine);
    deps.installed.add(dir);
  };
  return {
    nativeCheckStuck: () => false,
    dependenciesReady: async (dir: string) => deps.ready ?? deps.installed.has(dir),
    prepareDependencies,
    previewOutputReady: async () => {},
    stageDependencies: (dir: string, files: Record<string, string>, signal?: AbortSignal) => {
      const staged = { dir, held: readdirSync(dir).sort(), discarded: false, files };
      deps.staged.push(staged);
      deps.onStage?.();
      return {
        adopt: (onLine: (l: string) => void) => prepareDependencies(dir, onLine, signal),
        discard: async () => {
          staged.discarded = true;
          await deps.discard?.();
        }
      };
    },
    buildProject: async () => ({ ok: true, logs: [] }),
    DevServer: class {
      status = { state: 'idle' };
      constructor(private dir: string) {}
      onStatus() {}
      onPublished() {}
      onGone() {}
      notifyRevision() {}
      async start() {
        const { readFileSync } = await import('node:fs');
        deps.startedWith.push(readFileSync(`${this.dir}/siteorigin/site.json`, 'utf8'));
        deps.starts++;
        if (!deps.previewFails) return;
        // It got as far as writing its own output into the project.
        const { mkdirSync, writeFileSync } = await import('node:fs');
        mkdirSync(`${this.dir}/.svelte-kit`, { recursive: true });
        writeFileSync(`${this.dir}/.svelte-kit/tsconfig.json`, '{}');
        throw new Error('The preview could not start.');
      }
      async stop() {}
    }
  };
});

const { Controller } = await import('../../src/main/controller');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];

afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  deps.installed.clear();
  deps.staged = [];
  settings.removed = [];
  trash.items = [];
  trash.fails = null;
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

function setup() {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'so-wp-discard-')));
  dirs.push(parent);
  const sent: string[] = [];
  const view = editorView();
  const win = {
    isDestroyed: () => false,
    webContents: {
      send: (channel: string, p: unknown) => {
        sent.push(channel);
        view(channel, p as never);
      }
    }
  };
  const c = new Controller(() => win as never);
  controllers.push(c);
  return { c, parent, dir: join(parent, 'meadow-studio'), sent };
}

const opts = (parent: string, wordpressStart = true) => ({
  name: 'Meadow Studio',
  parentDir: parent,
  starter: 'business' as const,
  sampleImages: false,
  ...(wordpressStart ? { wordpressStart } : {})
});

describe('Delete project after a WordPress start that can’t be read (#4106)', () => {
  it('closes the project, moves the folder it made to the Trash and takes it off Recent projects', async () => {
    const { c, parent, dir, sent } = setup();
    const made = await c.create(opts(parent));
    expect(made.ok).toBe(true);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    expect(await c.discardWordPressStart(made.workspaceKey!)).toEqual({ ok: true });
    expect(trash.items).toEqual([dir]);
    expect(existsSync(dir)).toBe(false);
    expect(settings.removed).toEqual([dir]);
    expect(sent).toContain('project:closed');
    // Asked again, there is nothing of it left to delete.
    expect((await c.discardWordPressStart(made.workspaceKey!)).ok).toBe(false);
  });

  it('deletes nothing for a project not made from a WordPress site, or another opening', async () => {
    const { c, parent, dir } = setup();
    const made = await c.create(opts(parent, false));
    expect(made.ok).toBe(true);
    expect(await c.discardWordPressStart(made.workspaceKey!)).toEqual({
      ok: false,
      message: 'That project is no longer the one open, so nothing was deleted.'
    });
    const other = setup();
    const start = await other.c.create(opts(other.parent));
    expect((await other.c.discardWordPressStart(`${start.workspaceKey}-not`)).ok).toBe(false);
    expect((await other.c.discardWordPressStart(made.workspaceKey!)).ok).toBe(false);
    expect(trash.items).toEqual([]);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    expect(existsSync(join(other.dir, 'siteorigin.project.json'))).toBe(true);
  });

  it('never deletes a folder the author made, empty, for the project', async () => {
    const { c, parent, dir } = setup();
    mkdirSync(dir);
    const made = await c.create(opts(parent));
    expect(made.ok).toBe(true);
    expect((await c.discardWordPressStart(made.workspaceKey!)).ok).toBe(false);
    expect(trash.items).toEqual([]);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
  });

  it('leaves a folder put in its place while it closed, and says where it is when the Trash refuses', async () => {
    const { c, parent, dir } = setup();
    const made = await c.create(opts(parent));
    trash.fails = new Error('The Trash is not available.');
    const r = await c.discardWordPressStart(made.workspaceKey!);
    expect(r).toEqual({
      ok: false,
      message: `The project was closed, but its folder couldn’t be moved to the Trash: The Trash is not available. It is still in ${dir}.`
    });
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    expect(settings.removed).toEqual([]);
    // Another folder at the same path once the project has closed is not the one made for it.
    trash.fails = null;
    const again = setup();
    const start = await again.c.create(opts(again.parent));
    const lifecycle = partOf<{ close: () => Promise<void> }>(again.c, 'lifecycle');
    const real = lifecycle.close.bind(lifecycle);
    lifecycle.close = async () => {
      lifecycle.close = real;
      await real();
      renameSync(again.dir, `${again.dir}-moved`);
      mkdirSync(again.dir);
    };
    const swapped = await again.c.discardWordPressStart(start.workspaceKey!);
    expect(swapped.ok).toBe(false);
    expect(swapped.message).toMatch(/was not the one made for it any more/);
    expect(trash.items).toEqual([]);
    expect(existsSync(again.dir)).toBe(true);
  });
});
