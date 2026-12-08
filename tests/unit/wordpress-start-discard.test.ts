/**
 * Delete project, offered when a project just made from a WordPress site can't read that site (#4106): it closes the
 * project and moves its folder to the Trash, but only the folder this app made for that start, while it is the one open.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { editorView } from './editor-feed';
import { partOf } from './controller-parts';

/** A character the preview refuses in a folder's path that this system lets a folder's name have: Windows allows no “?”. */
const ODD = process.platform === 'win32' ? '#' : '?';

const trash = vi.hoisted(() => ({ items: [] as string[], fails: null as Error | null, before: null as null | ((path: string) => void) }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => tmpdir(), getVersion: () => '0.0.0' },
  BrowserWindow: class {},
  dialog: {},
  shell: {
    trashItem: async (path: string) => {
      trash.before?.(path);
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
    seedUnderWay: () => false,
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
const { ProjectSession } = await import('../../src/main/project/session');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];

afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  deps.installed.clear();
  deps.staged = [];
  settings.removed = [];
  trash.items = [];
  trash.fails = null;
  trash.before = null;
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

/** Where the WordPress site each project starts from would be: never there, so reading it fails. */
const site = (parent: string) => join(parent, 'gone.daf');

const opts = (parent: string, wordpressStart = true) => ({
  name: 'Meadow Studio',
  parentDir: parent,
  starter: 'business' as const,
  sampleImages: false,
  ...(wordpressStart ? { wordpressStart: site(parent) } : {})
});

const REFUSED = { ok: false, message: 'That project can’t be deleted from here, so nothing was deleted.' };

/** The editor reads the site a project was made from for its review, as it does once the project opens. */
async function readSite(c: InstanceType<typeof Controller>, opening: string, path: string) {
  const r = await c.reviewContentImport(opening, { collectionId: null, pages: true }, { path });
  expect(r.ok).toBe(false);
}

/** A project made from a WordPress site that then couldn't be read. */
async function failedStart() {
  const t = setup();
  const made = await t.c.create(opts(t.parent));
  expect(made.ok).toBe(true);
  await readSite(t.c, made.workspaceKey!, site(t.parent));
  return { ...t, opening: made.workspaceKey! };
}

const staged = (parent: string) => readdirSync(parent).filter((n) => n.includes('.deleting-'));

describe('Delete project after a WordPress start that can’t be read (#4106)', () => {
  it('closes the project, moves the folder it made to the Trash and takes it off Recent projects', async () => {
    const { c, parent, dir, sent, opening } = await failedStart();
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    expect(await c.discardWordPressStart(opening)).toEqual({ ok: true });
    expect(trash.items).toHaveLength(1);
    expect(trash.items[0]).toMatch(/[/\\]\.meadow-studio\.deleting-[0-9a-f]{8}$/);
    expect(existsSync(dir)).toBe(false);
    expect(staged(parent)).toEqual([]);
    expect(settings.removed).toEqual([dir]);
    expect(sent).toContain('project:closed');
    // Asked again, there is nothing of it left to delete.
    expect(await c.discardWordPressStart(opening)).toEqual(REFUSED);
  });

  it('deletes nothing before its site has failed to be read, nor for another site’s read, another project or opening', async () => {
    const { c, parent, dir } = setup();
    const made = await c.create(opts(parent));
    expect(await c.discardWordPressStart(made.workspaceKey!)).toEqual(REFUSED);
    // Another file's read failing is not the start's.
    await readSite(c, made.workspaceKey!, join(parent, 'other.daf'));
    expect(await c.discardWordPressStart(made.workspaceKey!)).toEqual(REFUSED);
    const plain = setup();
    const notWordPress = await plain.c.create(opts(plain.parent, false));
    await readSite(plain.c, notWordPress.workspaceKey!, site(plain.parent));
    expect(await plain.c.discardWordPressStart(notWordPress.workspaceKey!)).toEqual(REFUSED);
    const other = await failedStart();
    expect(await other.c.discardWordPressStart(`${other.opening}-not`)).toEqual(REFUSED);
    expect(await other.c.discardWordPressStart(made.workspaceKey!)).toEqual(REFUSED);
    expect(trash.items).toEqual([]);
    for (const d of [dir, plain.dir, other.dir]) expect(existsSync(join(d, 'siteorigin.project.json'))).toBe(true);
  });

  it('never deletes a folder the author made, empty, for the project', async () => {
    const { c, parent, dir } = setup();
    mkdirSync(dir);
    const made = await c.create(opts(parent));
    expect(made.ok).toBe(true);
    await readSite(c, made.workspaceKey!, site(parent));
    expect(await c.discardWordPressStart(made.workspaceKey!)).toEqual(REFUSED);
    expect(trash.items).toEqual([]);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
  });

  it('keeps the project when the author keeps editing', async () => {
    const { c, dir, opening } = await failedStart();
    const lifecycle = partOf<{ mayLeave: () => Promise<boolean> }>(c, 'lifecycle');
    lifecycle.mayLeave = async () => false;
    expect(await c.discardWordPressStart(opening)).toEqual({ ok: false });
    expect(trash.items).toEqual([]);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
  });

  it('deletes nothing once another app has taken the project over', async () => {
    const { c, dir, opening } = await failedStart();
    vi.spyOn(ProjectSession.prototype, 'stillOwner').mockResolvedValue(false);
    expect(await c.discardWordPressStart(opening)).toEqual(REFUSED);
    vi.restoreAllMocks();
    expect(trash.items).toEqual([]);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
  });

  it('leaves the folder where it was moved when the Trash refuses and something new is at its path', async () => {
    const { c, parent, dir, opening } = await failedStart();
    trash.before = () => mkdirSync(dir);
    trash.fails = new Error('The Trash is not available.');
    const r = await c.discardWordPressStart(opening);
    const [aside] = staged(parent);
    expect(aside).toBeDefined();
    expect(r).toEqual({
      ok: false,
      message: `The project was closed, but its folder couldn’t be moved to the Trash: The Trash is not available. It is still in ${join(parent, aside)}.`
    });
    // The new folder is left as it is, and the project is whole where it was moved.
    expect(readdirSync(dir)).toEqual([]);
    expect(existsSync(join(parent, aside, 'siteorigin.project.json'))).toBe(true);
  });

  it('puts the folder back and says where it is when the Trash refuses', async () => {
    const { c, parent, dir, opening } = await failedStart();
    trash.fails = new Error('The Trash is not available.');
    expect(await c.discardWordPressStart(opening)).toEqual({
      ok: false,
      message: `The project was closed, but its folder couldn’t be moved to the Trash: The Trash is not available. It is still in ${dir}.`
    });
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    expect(staged(parent)).toEqual([]);
    expect(settings.removed).toEqual([]);
  });

  it('leaves a folder put in its place, or opened by another app, once the project has closed', async () => {
    for (const change of ['swapped', 'locked'] as const) {
      const { c, parent, dir, opening } = await failedStart();
      const lifecycle = partOf<{ close: () => Promise<void> }>(c, 'lifecycle');
      const real = lifecycle.close.bind(lifecycle);
      lifecycle.close = async () => {
        lifecycle.close = real;
        await real();
        if (change === 'swapped') {
          renameSync(dir, `${dir}-moved`);
          mkdirSync(dir);
        } else {
          mkdirSync(join(dir, '.siteorigin'), { recursive: true });
          writeFileSync(join(dir, '.siteorigin', 'lock.json'), '{}');
        }
      };
      const r = await c.discardWordPressStart(opening);
      expect(r, change).toEqual({
        ok: false,
        message: `The project was closed, but the folder in ${dir} is not only the one made for it any more, so it was left as it is.`
      });
      expect(trash.items, change).toEqual([]);
      expect(existsSync(dir), change).toBe(true);
      expect(staged(parent), change).toEqual([]);
    }
  });
});
