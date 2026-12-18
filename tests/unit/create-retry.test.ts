/**
 * New project after a cancelled or failed attempt: the destination is left as it was found, so creating again with
 * the same name and folder works. A folder the author made stays (empty); a folder the app made goes; a folder that
 * already held something is never written to.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fs,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { editorView } from './editor-feed';
import { SECOND_THEME_ID, registerSecondTheme } from './second-theme';
import { restorePacks } from './fixtures/packs';
import { listThemes, registerPacks, releasesKey } from '@catalogue/index';
import { partOf } from './controller-parts';

/** A character the preview refuses in a folder's path that this system lets a folder's name have: Windows allows no “?”. */
const ODD = process.platform === 'win32' ? '#' : '?';

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => tmpdir(), getVersion: () => '0.0.0' },
  BrowserWindow: class {},
  dialog: {},
  shell: {}
}));
// `atTrust` runs as the new project is trusted, once it holds its lock and before the switch to it: the last point an
// attempt can still be called off or fail, since its website tools are set up once the editor has it (#3830).
const settings = vi.hoisted(() => ({ recentsFail: false, recents: 0, atTrust: null as null | ((dir: string) => Promise<void> | void) }));
vi.mock('../../src/main/settings', () => ({
  addRecent: async () => {
    settings.recents++;
    if (settings.recentsFail) throw new Error('EACCES: permission denied, open settings.json');
  },
  setRecentThemeReleases: async () => undefined,
  renameRecent: async () => {
    if (settings.recentsFail) throw new Error('EACCES: permission denied, open settings.json');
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
  /** Whether the New project form is setting the starter's tools up now (#4393), and the package files each creation asked about. */
  seeding: false,
  seedAsked: [] as Array<Record<string, string>>,
  /** The hold the last New project form's check of the website tools was given. */
  seedHold: null as AbortSignal | null,
  /** Whether that hold had been let go each time a creation asked after the copy (seedUnderWay). */
  seedHoldGone: [] as boolean[],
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
    seedUnderWay: (files: Record<string, string>) => (
      deps.seedAsked.push(files),
      deps.seedHoldGone.push(!!deps.seedHold?.aborted),
      deps.seeding
    ),
    starterTools: async (_dir: string, seed?: AbortSignal) => ((deps.seedHold = seed ?? null), 'local'),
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
      setShopView() {
        return true;
      }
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
const { ToolsDownloadError } = await import('../../src/main/runtime/availability');
const { ProjectLockedError, ProjectSession } = await import('../../src/main/project/session');
const { projectFolderName } = await import('@shared/project-name');
const { themeHolds } = await import('../../src/main/packs/theme-holds');
const { isUntouchedStarterSite } = await import('@catalogue/starters');

type Step = 'files' | 'preview';

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  // Closed first: a new project's tools set up behind its editor stop, and count nothing in the next test.
  for (const c of controllers.splice(0)) await c.close();
  deps.run = null;
  deps.previewFails = false;
  deps.ready = null;
  deps.installed.clear();
  deps.installs = 0;
  deps.starts = 0;
  deps.staged = [];
  deps.discard = null;
  deps.atInstall = null;
  deps.onStage = null;
  deps.seeding = false;
  deps.seedAsked = [];
  deps.seedHold = null;
  deps.seedHoldGone = [];
  deps.startedWith = [];
  settings.recentsFail = false;
  settings.atTrust = null;
  settings.recents = 0;
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A controller whose window hears creation progress, so a test can press Cancel when a step begins. */
function setup() {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'so-create-retry-')));
  dirs.push(parent);
  const hooks = {
    cancelAt: null as Step | null,
    sent: [] as Array<{ channel: string; payload: unknown }>,
    /** Told each step of the creation as it begins. */
    onStep: null as ((step: string) => void) | null
  };
  const view = editorView();
  let c!: InstanceType<typeof Controller>;
  const win = {
    isDestroyed: () => false,
    webContents: {
      send: (channel: string, p: { step: string }) => {
        hooks.sent.push({ channel, payload: view(channel, p) });
        if (channel !== 'create:progress') return;
        hooks.onStep?.(p.step);
        if (p.step === hooks.cancelAt) {
          hooks.cancelAt = null;
          c.cancelCreate();
        }
      }
    }
  };
  c = new Controller(() => win as never);
  controllers.push(c);
  return { c, parent, hooks };
}

/** Every path in the folder, files and folders alike. */
const tree = (d: string) => (readdirSync(d, { recursive: true }) as string[]).sort();
const theirLock = JSON.stringify({
  pid: 1,
  host: 'another computer',
  instance: 'other-app',
  token: 'f00dfacef00dface',
  started: new Date().toISOString()
});

const opts = (parent: string, name = 'Meadow Studio') => ({ name, parentDir: parent, starter: 'business' as const, sampleImages: true });

/** Press Cancel while the project's files are written, or once it holds its lock, the last point before the switch. */
function cancelAt(c: InstanceType<typeof Controller>, hooks: { cancelAt: Step | null }, step: 'files' | 'lock') {
  if (step === 'files') hooks.cancelAt = 'files';
  else
    settings.atTrust = () => {
      settings.atTrust = null;
      c.cancelCreate();
    };
}

describe('New project after Cancel', () => {
  for (const step of ['files', 'lock'] as const) {
    const during = step === 'files' ? 'while its files are written' : 'once it holds its lock';
    it(`keeps an empty folder the author made, empty, when cancelled ${during}, and the same settings then create the project`, async () => {
      const { c, parent, hooks } = setup();
      const dir = join(parent, 'meadow-studio');
      mkdirSync(dir);
      cancelAt(c, hooks, step);
      const r = await c.create(opts(parent));
      expect(r).toEqual({ ok: false, message: 'Canceled.' });
      expect(existsSync(dir)).toBe(true);
      expect(readdirSync(dir)).toEqual([]);
      expect(c.session).toBeNull();

      expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
      expect(c.session!.dir).toBe(dir);
      expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    });

    it(`removes a folder the app made when cancelled ${during}, and the same settings then create the project`, async () => {
      const { c, parent, hooks } = setup();
      const dir = join(parent, 'meadow-studio');
      cancelAt(c, hooks, step);
      expect(await c.create(opts(parent))).toEqual({ ok: false, message: 'Canceled.' });
      expect(existsSync(dir)).toBe(false);
      expect(readdirSync(parent)).toEqual([]);

      expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
      expect(c.session!.dir).toBe(dir);
    });
  }

  it('releases the new project’s lock when the attempt stops after taking it, so nothing keeps writing to the folder', async () => {
    const { c, parent, hooks } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    const released = vi.spyOn(ProjectSession.prototype, 'releaseLock');
    cancelAt(c, hooks, 'lock');
    expect((await c.create(opts(parent))).ok).toBe(false);
    // The session never reached the editor, so closing the editor's project could not release it.
    expect(released).toHaveBeenCalledTimes(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('takes the manifest away while the lock is still held, and the claim on the folder last', async () => {
    const { c, parent, hooks } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    const atClose: string[][] = [];
    const close = ProjectSession.prototype.close;
    vi.spyOn(ProjectSession.prototype, 'close').mockImplementation(async function (this: InstanceType<typeof ProjectSession>) {
      atClose.push(readdirSync(dir).sort());
      return close.call(this);
    });
    cancelAt(c, hooks, 'lock');
    expect((await c.create(opts(parent))).ok).toBe(false);
    // Until the lock goes no other app can open the folder as a project, and once it goes there is none to open.
    expect(atClose).toEqual([['.siteorigin']]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('installs the website tools beside the project while its sample photos are encoded, before its documents', async () => {
    const { c, parent } = setup();
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    await vi.waitFor(() => expect(deps.starts).toBe(1), { timeout: 5000 });
    expect(deps.staged).toHaveLength(1);
    const [staged] = deps.staged;
    expect(staged.dir).toBe(join(parent, 'meadow-studio'));
    expect(staged.held).toEqual(expect.arrayContaining(['.siteorigin', 'package.json', 'package-lock.json']));
    expect(staged.held).not.toContain('siteorigin.project.json');
    expect(staged.held).not.toContain('static');
    // Moved in once the project was locked (here, where the install runs), and nothing left to discard.
    expect(deps.installs).toBe(1);
    expect(staged.discarded).toBe(false);
  });

  it('starts no install once the attempt is cancelled before its photos are encoded', async () => {
    const { c, parent, hooks } = setup();
    hooks.cancelAt = 'files';
    expect(await c.create(opts(parent))).toEqual({ ok: false, message: 'Canceled.' });
    expect(deps.staged).toEqual([]);
    expect(deps.installs).toBe(0);
  });

  it('installs the website tools in the project after its files, as before, when no photos are encoded', async () => {
    const { c, parent } = setup();
    expect(await c.create({ ...opts(parent), sampleImages: false })).toEqual({ ok: true, workspaceKey: expect.any(String) });
    await vi.waitFor(() => expect(deps.starts).toBe(1), { timeout: 5000 });
    expect(deps.staged).toEqual([]);
    expect(deps.installs).toBe(1);
    // In the project once its documents are written and it holds its lock.
    expect(deps.atInstall).toEqual({ manifest: true, lock: true });
    expect(existsSync(join(parent, 'meadow-studio', 'siteorigin.project.json'))).toBe(true);
  });

  it('waits on the tools the New project form is setting up from the start, before its documents, photos or none (#4393)', async () => {
    for (const sampleImages of [true, false]) {
      const { c, parent } = setup();
      deps.seeding = true;
      deps.staged = [];
      deps.seedAsked = [];
      expect(await c.create({ ...opts(parent), sampleImages })).toEqual({ ok: true, workspaceKey: expect.any(String) });
      await vi.waitFor(() => expect(deps.starts).toBeGreaterThan(0), { timeout: 5000 });
      // Asked about the package files it wrote, and waiting on that setup before anything else of the project is written.
      const [asked] = deps.seedAsked;
      expect(JSON.parse(asked['package.json']).name).toBe(JSON.parse(deps.staged[0].files['package.json']).name);
      expect(deps.staged).toHaveLength(1);
      expect(deps.staged[0].held).not.toContain('siteorigin.project.json');
      expect(deps.staged[0].held).not.toContain('static');
      expect(deps.staged[0].discarded).toBe(false);
      await c.close();
      deps.starts = 0;
    }
  });

  it('holds what the New project form set going until it closes, or until a Create pressed before then has looked for it', async () => {
    const { c, parent, hooks } = setup();
    expect(await c.websiteTools('form-1')).toBe('local');
    const first = deps.seedHold!;
    // A form opened in its place takes the hold over; a late release from the one before changes nothing.
    expect(await c.websiteTools('form-2')).toBe('local');
    expect(first.aborted).toBe(true);
    const second = deps.seedHold!;
    c.releaseWebsiteTools('form-1');
    expect(second.aborted).toBe(false);
    // The form closes just after Create is pressed: the hold lasts until the creation has joined the copy, and goes
    // as soon as it has, well before the creation ends (the editor opening).
    deps.seeding = true;
    let goneAtOpening: boolean | null = null;
    hooks.onStep = (step) => {
      if (step === 'preview') goneAtOpening = second.aborted;
    };
    const joining = c.create(opts(parent, 'joined'));
    c.releaseWebsiteTools('form-2');
    expect(second.aborted).toBe(false);
    expect((await joining).ok).toBe(true);
    expect(deps.seedHoldGone).toEqual([false]);
    expect(goneAtOpening).toBe(true);
    hooks.onStep = null;
    // The window goes just after Create is pressed, and the Create is cancelled before it looked: the hold goes with
    // the cancel, not once the creation has ended.
    deps.seeding = false;
    expect(await c.websiteTools('form-3')).toBe('local');
    const third = deps.seedHold!;
    let creatingAtGone: boolean | null = null;
    third.addEventListener('abort', () => (creatingAtGone = c.isCreating));
    hooks.cancelAt = 'files';
    const cancelled = c.create(opts(parent, 'cancelled'));
    c.releaseWebsiteTools();
    expect(third.aborted).toBe(false);
    expect(await cancelled).toEqual({ ok: false, message: 'Canceled.' });
    await vi.waitFor(() => expect(third.aborted).toBe(true));
    expect(creatingAtGone).toBe(true);
    // It went on as far as asking after the copy before it heard the cancel, and found it let go by then.
    expect(deps.seedHoldGone).toEqual([false, true]);
    // With nothing being made, a form closing lets go at once; with no form asking, nothing is held.
    expect(await c.websiteTools('form-4')).toBe('local');
    c.releaseWebsiteTools('form-4');
    expect(deps.seedHold!.aborted).toBe(true);
    expect(await c.websiteTools()).toBe('local');
    expect(deps.seedHold).toBeNull();
  });

  it('installs from the package files it wrote, made from its own template, whatever the folder held after the copy', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    const cp = fs.cp.bind(fs);
    vi.spyOn(fs, 'cp').mockImplementation(async (from, to, o) => {
      await cp(from, to, o);
      // Something changes the copied package files before the app has made them this project's.
      if (String(to) === dir)
        for (const f of ['package.json', 'package-lock.json']) writeFileSync(join(dir, f), '{"name":"x","changedMeanwhile":true}');
    });
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    const [staged] = deps.staged;
    expect(Object.keys(staged.files).sort()).toEqual(['package-lock.json', 'package.json']);
    for (const f of ['package.json', 'package-lock.json'] as const) {
      expect(staged.files[f]).toBe(readFileSync(join(dir, f), 'utf8'));
      expect(staged.files[f]).not.toContain('changedMeanwhile');
    }
    expect(JSON.parse(staged.files['package.json']).name).toBe('meadow-studio');
  });

  it('stops the install beside the project when the attempt stops before it is moved in, and waits for it', async () => {
    const { c, parent } = setup();
    let stopped = false;
    deps.discard = async () => {
      await new Promise((r) => setTimeout(r, 30));
      stopped = true;
    };
    // Cancel pressed as the install begins, while the photos are encoded.
    deps.onStage = () => c.cancelCreate();
    expect(await c.create(opts(parent))).toEqual({ ok: false, message: 'Canceled.' });
    expect(deps.staged.map((s) => s.discarded)).toEqual([true]);
    expect(stopped).toBe(true);
    expect(deps.installs).toBe(0);
    expect(readdirSync(parent)).toEqual([]);
  });

  it('cancels a Cancel pressed straight after Create, before anything is written', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    const pending = c.create(opts(parent));
    c.cancelCreate();
    expect(await pending).toEqual({ ok: false, message: 'Canceled.' });
    expect(readdirSync(dir)).toEqual([]);
    expect(c.session).toBeNull();
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
  });

  it('a creation that ends while a later one runs leaves that later one cancellable', async () => {
    const { c, parent } = setup();
    // Each waits once it holds its lock: the first until it fails, the second until it is let go on.
    let failFirst!: (e: Error) => void;
    let goOn!: () => void;
    settings.atTrust = (d) =>
      new Promise<void>((resolve, reject) => {
        if (d.endsWith('first-light')) failFirst = reject;
        else goOn = resolve;
      });
    const first = c.create({ ...opts(parent), name: 'First Light' });
    await vi.waitFor(() => expect(failFirst).toBeTypeOf('function'), { timeout: 5000 });
    const second = c.create(opts(parent));
    await vi.waitFor(() => expect(goOn).toBeTypeOf('function'), { timeout: 5000 });
    failFirst(new Error('EIO: i/o error, write'));
    expect((await first).ok).toBe(false);
    c.cancelCreate();
    goOn();
    expect(await second).toEqual({ ok: false, message: 'Canceled.' });
    expect(readdirSync(parent)).toEqual([]);
  });

  it('cancels only the creation a Cancel names by its attempt, and a Cancel for one that has ended cancels nothing (#4991)', async () => {
    const { c, parent } = setup();
    // Each waits once it holds its lock, until it is let go on.
    const waiting = new Map<string, () => void>();
    settings.atTrust = (d) => new Promise<void>((resolve) => waiting.set(d.endsWith('first-light') ? 'first' : 'second', resolve));
    const first = c.create({ ...opts(parent), name: 'First Light', attempt: 'a-first' });
    await vi.waitFor(() => expect(waiting.has('first')).toBe(true), { timeout: 5000 });
    const second = c.create({ ...opts(parent), attempt: 'a-second' });
    await vi.waitFor(() => expect(waiting.has('second')).toBe(true), { timeout: 5000 });
    // A second creation under a name one running has is refused before anything is made.
    expect(await c.create({ ...opts(parent), name: 'Twice Over', attempt: 'a-first' })).toEqual({
      ok: false,
      message: 'That project is already being made, so it was not made again.'
    });
    // The first is named: the second, begun later and so the one an unnamed Cancel means, goes on.
    c.cancelCreate('a-first');
    // One never begun cancels nothing.
    c.cancelCreate('a-never');
    waiting.get('first')!();
    expect(await first).toEqual({ ok: false, message: 'Canceled.' });
    waiting.get('second')!();
    expect(await second).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(readdirSync(parent)).toEqual(['meadow-studio']);
    // Ended, its attempt names nothing: a late Cancel for it never reaches a creation begun since.
    settings.atTrust = (d) => new Promise<void>((resolve) => waiting.set(d.endsWith('third-way') ? 'third' : 'other', resolve));
    const third = c.create({ ...opts(parent), name: 'Third Way', attempt: 'a-third' });
    await vi.waitFor(() => expect(waiting.has('third')).toBe(true), { timeout: 5000 });
    c.cancelCreate('a-second');
    waiting.get('third')!();
    expect(await third).toEqual({ ok: true, workspaceKey: expect.any(String) });
    // And its name is free again once it has ended.
    settings.atTrust = null;
    expect(await c.create({ ...opts(parent), name: 'First Again', attempt: 'a-first' })).toEqual({
      ok: true,
      workspaceKey: expect.any(String)
    });
    expect(readdirSync(parent).sort()).toEqual(['first-again', 'meadow-studio', 'third-way']);
  });

  for (const starter of ['business', 'blank'] as const) {
    it(`opens the project and sets its tools up when Cancel lands as the switch to it is made, too late to stop it (${starter} starter)`, async () => {
      const { c, parent } = setup();
      const dir = join(parent, 'meadow-studio');
      mkdirSync(dir);
      // The switch closes the open project (none here) once it can no longer be called off: Cancel lands then.
      const lifecycle = partOf<{ close: () => Promise<void> }>(c, 'lifecycle');
      const close = lifecycle.close.bind(lifecycle);
      vi.spyOn(lifecycle, 'close').mockImplementationOnce(() => {
        c.cancelCreate();
        return close();
      });
      expect(await c.create({ ...opts(parent), starter })).toEqual({ ok: true, workspaceKey: expect.any(String) });
      expect(c.session!.dir).toBe(dir);
      await vi.waitFor(() => expect(deps.starts).toBe(1), { timeout: 5000 });
      expect(deps.installs).toBe(1);
      expect(deps.staged.map((x) => x.discarded)).toEqual(starter === 'business' ? [false] : []);
      expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    });
  }
});

describe('a redesigned copy (#4991)', () => {
  it('is made from the opening it was asked for in, and refused once another opening is the one open', async () => {
    const { c, parent } = setup();
    const made = await c.create({ ...opts(parent), name: 'Old Site', starter: 'blank' });
    expect(made).toEqual({ ok: true, workspaceKey: expect.any(String) });
    const from = c.session!.dir;
    expect(
      (await c.apply({ operations: [{ type: 'site.update', description: 'Hand-thrown pottery from the valley.' }] }, { label: 'Describe' }))
        .ok
    ).toBe(true);
    // Asked for in an opening that has since closed (another project opened while its theme downloaded): nothing is made.
    const stale = await c.create({ ...opts(parent), name: 'New Look', redesign: true, redesignOpening: 'an-earlier-opening' });
    expect(stale).toEqual({ ok: false, message: 'The project to redesign is no longer open. Open it again, then redesign it.' });
    expect(readdirSync(parent).sort()).toEqual(['old-site']);
    expect(c.session!.dir).toBe(from);
    // Asked for in the opening that is open, it is made, and the project it came from stays as it was.
    const copy = await c.create({ ...opts(parent), name: 'New Look', redesign: true, redesignOpening: made.workspaceKey });
    expect(copy).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(c.session!.dir).toBe(join(parent, 'new-look'));
    // The old site's details carried into the new design, under the name it was asked for.
    expect(c.session!.state.site).toMatchObject({ name: 'New Look', description: 'Hand-thrown pottery from the valley.' });
    expect(existsSync(join(from, 'siteorigin.project.json'))).toBe(true);
  });

  it('keeps the site’s name in a free folder beside the original, and again for a second copy (#5929)', async () => {
    const { c, parent } = setup();
    const named = { ...opts(parent), name: 'The Monday Loaf', starter: 'blank' as const };
    const made = await c.create(named);
    const original = c.session!.dir;
    const folder = await c.suggestRedesignFolder('The Monday Loaf', 'Foundation', parent);
    expect(folder).toBe('the-monday-loaf-foundation');
    expect(await c.checkCreateDestination('The Monday Loaf', parent, original, folder)).toBeNull();
    const copy = await c.create({ ...named, folder, redesign: true, redesignOpening: made.workspaceKey });
    expect(copy).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(c.session!.dir).toBe(join(parent, folder));
    expect(c.session!.state.site.name).toBe('The Monday Loaf');
    expect(existsSync(join(original, 'siteorigin.project.json'))).toBe(true);
    // The same design again, from the copy open now: the next number, made beside the two.
    const second = await c.suggestRedesignFolder('The Monday Loaf', 'Foundation', parent);
    expect(second).toBe(`${folder}-2`);
    const again = await c.create({ ...named, folder: second, redesign: true, redesignOpening: copy.workspaceKey });
    expect(again).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(c.session!.dir).toBe(join(parent, second));
    expect(c.session!.state.site.name).toBe('The Monday Loaf');
    expect(readdirSync(parent).sort()).toEqual(['the-monday-loaf', folder, second]);
    // Past one that is only an empty folder, and one that is a link that leads nowhere.
    mkdirSync(join(parent, `${folder}-3`));
    expect(await c.suggestRedesignFolder('The Monday Loaf', 'Foundation', parent)).toBe(`${folder}-4`);
    symlinkSync(join(parent, 'gone'), join(parent, `${folder}-4`));
    expect(await c.suggestRedesignFolder('The Monday Loaf', 'Foundation', parent)).toBe(`${folder}-5`);
  });

  it('says a taken folder of its own is about the folder, and is never made inside the original (#5929)', async () => {
    const { c, parent } = setup();
    const named = { ...opts(parent), name: 'The Monday Loaf', starter: 'blank' as const };
    const made = await c.create(named);
    const original = c.session!.dir;
    const before = readdirSync(original).sort();
    const folder = 'the-monday-loaf-foundation';
    mkdirSync(join(parent, folder));
    writeFileSync(join(parent, folder, 'notes.txt'), 'theirs');
    const message = `${join(parent, folder)} already exists and is not empty. Choose another folder.`;
    expect(await c.checkCreateDestination('The Monday Loaf', parent, original, folder)).toEqual({ about: 'location', message });
    const redesign = { ...named, folder, redesign: true, redesignOpening: made.workspaceKey };
    expect(await c.create(redesign)).toEqual({ ok: false, message });
    expect(readdirSync(join(parent, folder))).toEqual(['notes.txt']);
    // Another project's own folder chosen to put the copy in, an earlier copy's say: about the folder, and left alone.
    const other = join(parent, 'other');
    mkdirSync(other);
    writeFileSync(join(other, 'siteorigin.project.json'), '{}');
    const nested = `${other} is a project already, and a copy can’t be made inside it. Choose another folder.`;
    expect(await c.checkCreateDestination('The Monday Loaf', other, original, folder)).toEqual({ about: 'location', message: nested });
    expect(await c.create({ ...redesign, parentDir: other })).toEqual({ ok: false, message: nested });
    expect(readdirSync(other)).toEqual(['siteorigin.project.json']);
    // The original's own folder chosen to put the copy in, whatever the form says it starts from.
    expect(await c.create({ ...redesign, parentDir: original, source: other })).toEqual({
      ok: false,
      message: expect.stringMatching(/^The project can’t be made inside the-monday-loaf/)
    });
    // A folder that is a path is no folder's name.
    expect((await c.create({ ...redesign, folder: '../outside' })).ok).toBe(false);
    expect(readdirSync(original).sort()).toEqual(before);
    expect(readdirSync(parent).sort()).toEqual(['other', 'the-monday-loaf', folder]);
    expect(c.session!.dir).toBe(original);
  });
});

describe('New project whose editor opens before its website tools are set up (#3830)', () => {
  /** npm holds until the test lets it finish, and says whether it was called off meanwhile. */
  const holdInstall = () => {
    const held = { started: false, stopped: false, finish: () => {}, say: (_l: string) => {} };
    deps.run = (_d, signal, onLine) =>
      new Promise<void>((resolve, reject) => {
        held.started = true;
        held.finish = resolve;
        held.say = (l) => onLine?.(l);
        const stop = () => {
          held.stopped = true;
          reject(new Error('Canceled'));
        };
        if (signal?.aborted) return stop();
        signal?.addEventListener('abort', stop, { once: true });
      });
    return held;
  };

  for (const sampleImages of [true, false]) {
    it(`opens the editor, writable, while the tools are set up, and previews what was saved meanwhile (${sampleImages ? 'installed beside it' : 'installed in it'})`, async () => {
      const { c, parent, hooks } = setup();
      const dir = join(parent, 'meadow-studio');
      const install = holdInstall();
      // The create call returns with npm still running.
      expect(await c.create({ ...opts(parent), sampleImages })).toEqual({ ok: true, workspaceKey: expect.any(String) });
      expect(c.session!.dir).toBe(dir);
      expect(c.session!.readOnly).toBeFalsy();
      expect(hooks.sent.some((m) => m.channel === 'project:changed' && (m.payload as { dir: string }).dir === dir)).toBe(true);
      await vi.waitFor(() => expect(install.started).toBe(true), { timeout: 5000 });
      expect(c.snapshot()!.runtime).toMatchObject({ state: 'preparing', message: 'Setting up website tools…' });
      // A line written for people shows in the preview; npm's own output never replaces it.
      install.say('A saved copy of the website tools could not be used, so it is being downloaded again…');
      install.say('npm warn deprecated inflight@1.0.6: This module is not supported');
      expect(c.snapshot()!.runtime).toMatchObject({
        state: 'preparing',
        message: 'A saved copy of the website tools could not be used, so it is being downloaded again…'
      });
      expect(deps.starts).toBe(0);
      expect(deps.staged).toHaveLength(sampleImages ? 1 : 0);
      // An edit made meanwhile is saved as any other.
      expect((await c.apply({ operations: [{ type: 'site.update', name: 'Meadow Light' }] }, { label: 'Rename' })).ok).toBe(true);
      expect(readFileSync(join(dir, 'siteorigin', 'site.json'), 'utf8')).toContain('Meadow Light');
      install.finish();
      // The preview starts once the tools are set up, from the files as the edit left them.
      await vi.waitFor(() => expect(deps.starts).toBe(1), { timeout: 5000 });
      expect(deps.startedWith[0]).toContain('Meadow Light');
      expect(install.stopped).toBe(false);
      expect(deps.staged.map((x) => x.discarded)).toEqual(sampleImages ? [false] : []);
    });
  }

  it('stops setting the tools up when the project is closed, and keeps the project', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    const install = holdInstall();
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    await vi.waitFor(() => expect(install.started).toBe(true), { timeout: 5000 });
    await c.close();
    expect(install.stopped).toBe(true);
    expect(c.session).toBeNull();
    expect(deps.starts).toBe(0);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
  });

  it('stops setting the tools up when another app takes the project over, and keeps the project', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    const install = holdInstall();
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    await vi.waitFor(() => expect(install.started).toBe(true), { timeout: 5000 });
    writeFileSync(join(dir, '.siteorigin', 'lock.json'), theirLock);
    c.session!.emit('lock-lost');
    await vi.waitFor(() => expect(install.stopped).toBe(true), { timeout: 5000 });
    expect(deps.starts).toBe(0);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    expect(readFileSync(join(dir, '.siteorigin', 'lock.json'), 'utf8')).toBe(theirLock);
  });

  it('drops the install made beside it when its tools are found set up already, and starts the preview', async () => {
    const { c, parent } = setup();
    deps.ready = true;
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    await vi.waitFor(() => expect(deps.staged.map((x) => x.discarded)).toEqual([true]), { timeout: 5000 });
    await vi.waitFor(() => expect(deps.starts).toBe(1), { timeout: 5000 });
    expect(deps.installs).toBe(0);
  });

  for (const how of ['closed', 'taken over'] as const) {
    it(`stops the install made beside it when the project is ${how} before its preview starts, and keeps the project`, async () => {
      const { c, parent } = setup();
      const dir = join(parent, 'meadow-studio');
      // The preview's first start waits, so the install is still the new project's, not yet taken by a start.
      let go!: () => void;
      const waiting = new Promise<void>((r) => (go = r));
      const runtime = partOf<{ startRuntime: () => Promise<void> }>(c, 'runtime');
      const start = runtime.startRuntime.bind(runtime);
      vi.spyOn(runtime, 'startRuntime').mockImplementationOnce(() => waiting.then(start));
      // Closing waits for the install to be stopped and its stage removed.
      let removed = false;
      deps.discard = async () => {
        await new Promise((r) => setTimeout(r, 30));
        removed = true;
      };
      try {
        expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
        expect(deps.staged.map((x) => x.discarded)).toEqual([false]);
        if (how === 'closed') {
          await c.close();
          expect(removed).toBe(true);
        } else {
          writeFileSync(join(dir, '.siteorigin', 'lock.json'), theirLock);
          c.session!.emit('lock-lost');
          await vi.waitFor(() => expect(removed).toBe(true), { timeout: 5000 });
        }
        expect(deps.staged.map((x) => x.discarded)).toEqual([true]);
      } finally {
        go();
      }
      await new Promise((r) => setTimeout(r, 20));
      expect(deps.installs).toBe(0);
      expect(deps.starts).toBe(0);
      expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    });
  }
});

describe('New project after a recoverable failure', () => {
  it('leaves an empty folder the author made empty when setting it up fails before the switch, and a retry works', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    settings.atTrust = () => {
      settings.atTrust = null;
      throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' });
    };
    const r = await c.create(opts(parent));
    expect(r.ok).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
  });

  it('stays open when its website tools fail to install, its preview saying so, and Try again sets them up', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    deps.run = async (d) => {
      mkdirSync(join(d, 'node_modules', 'vite'), { recursive: true });
      writeFileSync(join(d, 'node_modules', 'vite', 'package.json'), '{}');
      throw new Error('Installing dependencies failed (exit 1). npm ERR! code E500');
    };
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    await vi.waitFor(() => expect(c.snapshot()!.runtime.state).toBe('error'), { timeout: 5000 });
    expect(c.session!.dir).toBe(dir);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    expect(deps.starts).toBe(0);
    await c.startRuntime();
    expect(deps.installs).toBe(2);
    expect(deps.starts).toBe(1);
  });
});

describe('New project when the website tools cannot be downloaded', () => {
  /** The tools needed a download and the registry could not be reached, after npm had made a start. */
  const offline = async (d: string) => {
    mkdirSync(join(d, 'node_modules', 'vite'), { recursive: true });
    throw new ToolsDownloadError('Downloading the website tools failed (ENOTFOUND). npm error code ENOTFOUND', 'ENOTFOUND');
  };

  it('opens the new project for editing with its preview saying what is missing, and Try again sets the tools up', async () => {
    const { c, parent, hooks } = setup();
    const dir = join(parent, 'meadow-studio');
    deps.run = offline;
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(c.session!.dir).toBe(dir);
    expect(c.session!.readOnly).toBeFalsy();
    // A site still as its starter made it, with the sample photos it was given recorded as given (#3842).
    const made = c.session!.state;
    const photos = Object.values(made.assets.assets).filter((a) => a.kind === 'image');
    expect(photos.length).toBeGreaterThan(0);
    expect(made.manifest.starterSite?.pictures).toEqual(Object.fromEntries(photos.map((a) => [a.id, a.hash])));
    expect(isUntouchedStarterSite(made)).toBe(true);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    expect(settings.recents).toBe(1);
    const error = {
      state: 'error',
      message: 'The website tools could not be downloaded. Check your internet connection and try again. A connection is only needed once.'
    };
    await vi.waitFor(() => expect(c.snapshot()!.runtime).toMatchObject(error), { timeout: 5000 });
    // One install, and no preview started without its tools.
    expect(deps.installs).toBe(1);
    expect(deps.starts).toBe(0);
    // The preview said the tools were being set up, then what is missing.
    const statuses = hooks.sent.filter((m) => m.channel === 'runtime:status').map((m) => m.payload as { state: string });
    expect(statuses.findIndex((p) => p.state === 'preparing')).toBeGreaterThan(-1);
    expect(statuses.at(-1)).toMatchObject(error);
    // The switch to it is told as opening the project.
    const steps = hooks.sent.filter((m) => m.channel === 'create:progress').map((m) => m.payload as { step: string; message: string });
    expect(steps.filter((p) => p.step === 'preview').map((p) => p.message)).toEqual(['Opening the project…']);

    // Back online, Try again installs the tools and starts the preview.
    await c.startRuntime();
    expect(deps.installs).toBe(2);
    expect(deps.starts).toBe(1);
  });

  it('opens the new project with Try again when setting the tools up stopped making progress, wherever it stalled (#3835)', async () => {
    const { c, parent } = setup();
    deps.ready = false;
    // A stall in an install from this computer's copies (a file held open, say): not a download, still recoverable.
    deps.run = async () => {
      throw Object.assign(new Error('npm made no progress for 6 minutes, so it was stopped.'), { code: 'ESTALLED' });
    };
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    await vi.waitFor(
      () =>
        expect(c.snapshot()!.runtime).toMatchObject({
          state: 'error',
          message: expect.stringMatching(/^Setting up the website tools stopped making progress/)
        }),
      { timeout: 5000 }
    );
    await c.startRuntime();
    expect(deps.installs).toBe(2);
    expect(deps.starts).toBe(1);
  });
});

describe('New project whose lock another app takes before the editor has it', () => {
  it('does not open the project when its lock is no longer this app’s once it is set up', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    settings.atTrust = () => void vi.spyOn(ProjectSession.prototype, 'stillOwner').mockResolvedValue(false);
    expect((await c.create(opts(parent))).ok).toBe(false);
    expect(c.session).toBeNull();
    expect(deps.starts).toBe(0);
    expect(deps.installs).toBe(0);
  });

  it('does not open the project when its lock stopped being this app’s while the open project closed for it', async () => {
    const { c, parent } = setup();
    // Still this app's until the switch; another app's by the time the open project has closed for it.
    const lifecycle = partOf<{ close: () => Promise<void> }>(c, 'lifecycle');
    const close = lifecycle.close.bind(lifecycle);
    vi.spyOn(lifecycle, 'close').mockImplementationOnce(() => {
      vi.spyOn(ProjectSession.prototype, 'stillOwner').mockResolvedValue(false);
      return close();
    });
    const r = await c.create(opts(parent));
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/lock was taken or removed/);
    expect(c.session).toBeNull();
  });
});

/** Make handing the new project to the editor fail once, after the editor was given it. */
function failAttach(c: InstanceType<typeof Controller>) {
  const target = partOf<{ attachShown: (...a: unknown[]) => Promise<void> }>(c, 'lifecycle');
  const attachShown = target.attachShown;
  vi.spyOn(target, 'attachShown').mockImplementationOnce(async function (...a: unknown[]) {
    await attachShown.apply(target, a);
    throw new Error('The project could not be shown.');
  });
}

describe('New project when the preview fails to start', () => {
  it('stays open, its preview saying so, and Try again starts it', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    deps.previewFails = true;
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    await vi.waitFor(() => expect(c.snapshot()!.runtime.state).toBe('error'), { timeout: 5000 });
    expect(c.session!.dir).toBe(dir);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    deps.previewFails = false;
    await c.startRuntime();
    expect(deps.starts).toBe(2);
  });
});

describe('New project when handing it to the editor fails', () => {
  it('closes the project it had opened and leaves an author’s folder empty, and a retry works', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    failAttach(c);
    const r = await c.create(opts(parent));
    expect(r).toEqual({ ok: false, message: 'The project could not be shown.' });
    expect(c.session).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
    // Its website tools, handed over with it, never went into the folder.
    expect(deps.staged.map((x) => x.discarded)).toEqual([true]);
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
  });

  it('gives a project it could not close its manifest back, and removes nothing of it', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    failAttach(c);
    let refuse = true;
    c.onSessionClosing = async () => {
      if (refuse) throw new Error('EIO: the workspace could not be saved');
    };
    const r = await c.create(opts(parent));
    expect(r.ok).toBe(false);
    expect(r.message).toContain(`The new project’s files were left in ${dir}.`);
    // Still open in the editor, and still a project on disk.
    expect(c.session?.dir).toBe(dir);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    expect(existsSync(join(dir, 'package.json'))).toBe(true);
    refuse = false;
  });
});

describe('New project when cleaning up goes wrong', () => {
  it('gives the claim up when the folder cannot be read again after claiming it, so a retry works', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    const readdir = fs.readdir.bind(fs);
    let looks = 0;
    vi.spyOn(fs, 'readdir').mockImplementation((async (p: string, ...rest: unknown[]) => {
      if (p === dir && ++looks === 3) throw Object.assign(new Error('EMFILE: too many open files, scandir'), { code: 'EMFILE' });
      return (readdir as (...a: unknown[]) => Promise<string[]>)(p, ...rest);
    }) as never);
    expect((await c.create(opts(parent))).ok).toBe(false);
    expect(looks).toBe(3);
    expect(readdirSync(dir)).toEqual([]);
    vi.restoreAllMocks();
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
  });

  it('says so when some of the new project’s files could not be removed', async () => {
    const { c, parent, hooks } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    const rm = fs.rm.bind(fs);
    vi.spyOn(fs, 'rm').mockImplementation((async (p: string, o?: object) => {
      if (p === join(dir, 'README.md')) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return rm(p, o);
    }) as never);
    hooks.cancelAt = 'files';
    const r = await c.create(opts(parent));
    expect(r.ok).toBe(false);
    expect(r.message).toBe(`Canceled. Some of the new project’s files could not be removed from ${dir}.`);
    expect(readdirSync(dir)).toEqual(['README.md']);
  });

  it('keeps a project that opened when its recent-projects entry cannot be saved', async () => {
    const { c, parent } = setup();
    settings.recentsFail = true;
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(settings.recents).toBe(1);
    expect(existsSync(join(parent, 'meadow-studio', 'siteorigin.project.json'))).toBe(true);
    expect(c.session).not.toBeNull();
  });
});

describe('protecting what was already there', () => {
  it('keeps entries named like project files that this attempt never wrote', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    // A blank project has no image notice and, before its preview, no preview output: these are someone else's.
    settings.atTrust = (d) => {
      writeFileSync(join(d, 'NOTICE.md'), 'synced from elsewhere');
      mkdirSync(join(d, '.svelte-kit'));
      writeFileSync(join(d, '.svelte-kit', 'note.txt'), 'not the preview’s');
      throw new Error('EIO: i/o error, write');
    };
    expect((await c.create({ ...opts(parent), starter: 'blank' })).ok).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(['.svelte-kit', 'NOTICE.md']);
    expect(readFileSync(join(dir, 'NOTICE.md'), 'utf8')).toBe('synced from elsewhere');
    expect(readFileSync(join(dir, '.svelte-kit', 'note.txt'), 'utf8')).toBe('not the preview’s');
  });

  it('removes nothing when another app took the new project over while it was being set up', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    const theirs = theirLock;
    let before: string[] = [];
    // Unlock in another window: the lock is now that app's, and then Cancel is pressed.
    settings.atTrust = (d) => {
      writeFileSync(join(d, '.siteorigin', 'lock.json'), theirs);
      before = tree(d);
      c.cancelCreate();
    };
    expect(await c.create(opts(parent))).toEqual({ ok: false, message: `Canceled. The new project’s files were left in ${dir}.` });
    expect(tree(dir)).toEqual(before);
    expect(before).toContain('siteorigin.project.json');
    expect(before).toContain(join('.siteorigin', 'lock.json'));
    expect(readFileSync(join(dir, '.siteorigin', 'lock.json'), 'utf8')).toBe(theirs);
  });

  for (const made of [false, true]) {
    it(`keeps a file another app put in ${made ? 'the folder the app made' : 'the author’s folder'} during the attempt, and the folder with it`, async () => {
      const { c, parent } = setup();
      const dir = join(parent, 'meadow-studio');
      if (!made) mkdirSync(dir);
      settings.atTrust = (d) => {
        settings.atTrust = null;
        writeFileSync(join(d, 'notes.txt'), 'not the project’s');
        mkdirSync(join(d, 'Drafts'));
        writeFileSync(join(d, 'Drafts', 'plan.md'), 'mine');
        throw new Error('EIO: i/o error, write');
      };
      expect((await c.create(opts(parent))).ok).toBe(false);
      expect(readdirSync(dir).sort()).toEqual(['Drafts', 'notes.txt']);
      expect(readFileSync(join(dir, 'Drafts', 'plan.md'), 'utf8')).toBe('mine');
      // Still not empty, so still protected.
      expect((await c.create(opts(parent))).message).toContain('already exists and is not empty');
      expect(readdirSync(dir).sort()).toEqual(['Drafts', 'notes.txt']);
    });
  }

  it('writes nothing when another creation claims the same empty folder first, and removes nothing of it', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    // The other app claims the folder just after this attempt has last found it empty.
    const readdir = fs.readdir.bind(fs);
    let looks = 0;
    vi.spyOn(fs, 'readdir').mockImplementation((async (p: string, ...rest: unknown[]) => {
      const seen = await (readdir as (...a: unknown[]) => Promise<string[]>)(p, ...rest);
      if (p === dir && ++looks === 2) mkdirSync(join(dir, '.siteorigin', 'sessions'), { recursive: true });
      return seen;
    }) as never);
    const r = await c.create(opts(parent));
    expect(looks).toBe(2);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('already exists and is not empty');
    expect(readdirSync(dir)).toEqual(['.siteorigin']);
    expect(readdirSync(join(dir, '.siteorigin'))).toEqual(['sessions']);
  });

  it('lets go of a folder that something else wrote into just before the claim, untouched', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    const readdir = fs.readdir.bind(fs);
    let looks = 0;
    vi.spyOn(fs, 'readdir').mockImplementation((async (p: string, ...rest: unknown[]) => {
      const seen = await (readdir as (...a: unknown[]) => Promise<string[]>)(p, ...rest);
      if (p === dir && ++looks === 2) writeFileSync(join(dir, '.DS_Store'), 'finder');
      return seen;
    }) as never);
    const r = await c.create(opts(parent));
    expect(r.ok).toBe(false);
    expect(r.message).toContain('already exists and is not empty');
    expect(readdirSync(dir)).toEqual(['.DS_Store']);
    expect(readFileSync(join(dir, '.DS_Store'), 'utf8')).toBe('finder');
  });

  it('removes nothing once another app has opened the new project and holds its lock', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    let before: string[] = [];
    vi.spyOn(ProjectSession.prototype, 'acquireLock').mockImplementation(async () => {
      writeFileSync(join(dir, '.siteorigin', 'lock.json'), theirLock);
      before = tree(dir);
      return new ProjectLockedError('This project is already open in SiteOrigin Studio on another computer.', {
        host: 'another computer',
        token: 'x'
      } as never);
    });
    const r = await c.create(opts(parent));
    expect(r.ok).toBe(false);
    expect(before).toContain('siteorigin.project.json');
    expect(tree(dir)).toEqual(before);
    expect(readFileSync(join(dir, '.siteorigin', 'lock.json'), 'utf8')).toBe(theirLock);
  });

  it('removes nothing when taking the lock fails and another app’s lock is there', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    let before: string[] = [];
    vi.spyOn(ProjectSession.prototype, 'acquireLock').mockImplementation(async () => {
      writeFileSync(join(dir, '.siteorigin', 'lock.json'), theirLock);
      before = tree(dir);
      throw Object.assign(new Error('EMFILE: too many open files, open lock.json'), { code: 'EMFILE' });
    });
    const r = await c.create(opts(parent));
    expect(r.ok).toBe(false);
    expect(r.message).toContain(`The new project’s files were left in ${dir}.`);
    expect(before).toContain('siteorigin.project.json');
    expect(tree(dir)).toEqual(before);
  });

  for (const foreignLock of [false, true]) {
    it(`${foreignLock ? 'removes nothing' : 'cleans up'} when setting the project up fails part way${foreignLock ? ' and another app has locked it meanwhile' : ''}`, async () => {
      const { c, parent } = setup();
      const dir = join(parent, 'meadow-studio');
      mkdirSync(dir);
      const writeNew = ProjectSession.prototype.writeNew;
      let before: string[] = [];
      vi.spyOn(ProjectSession.prototype, 'writeNew').mockImplementation(async function (this: InstanceType<typeof ProjectSession>) {
        await writeNew.call(this);
        const d = this.dir;
        if (foreignLock) writeFileSync(join(d, '.siteorigin', 'lock.json'), theirLock);
        before = tree(d);
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      });
      const r = await c.create(opts(parent));
      expect(r.ok).toBe(false);
      expect(before).toContain('siteorigin.project.json');
      if (foreignLock) {
        expect(tree(dir)).toEqual(before);
      } else {
        expect(r.message).toBe('Your disk is full. Free up some space and try again.');
        expect(readdirSync(dir)).toEqual([]);
        vi.restoreAllMocks();
        expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
      }
    });
  }

  it('removes nothing when another app took over a project whose manifest it had put there first', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    const cp = fs.cp.bind(fs);
    vi.spyOn(fs, 'cp').mockImplementation((async (from: string, to: string, o?: object) => {
      await cp(from, to, o);
      if (to === dir) writeFileSync(join(dir, 'siteorigin.project.json'), '{}');
    }) as never);
    let before: string[] = [];
    settings.atTrust = (d) => {
      writeFileSync(join(d, '.siteorigin', 'lock.json'), theirLock);
      before = tree(d);
      c.cancelCreate();
    };
    expect((await c.create(opts(parent))).ok).toBe(false);
    expect(tree(dir)).toEqual(before);
  });

  it('takes the manifest away first when setting up fails before the lock was taken', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    const writeNew = ProjectSession.prototype.writeNew;
    vi.spyOn(ProjectSession.prototype, 'writeNew').mockImplementation(async function (this: InstanceType<typeof ProjectSession>) {
      await writeNew.call(this);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    });
    const removed: string[] = [];
    const rm = fs.rm.bind(fs);
    vi.spyOn(fs, 'rm').mockImplementation((async (p: string, o?: object) => {
      if (p.startsWith(dir)) removed.push(p.slice(dir.length + 1));
      return rm(p, o);
    }) as never);
    expect((await c.create(opts(parent))).ok).toBe(false);
    expect(removed[0]).toBe('siteorigin.project.json');
    expect(removed).toContain('package.json');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('keeps a folder something else made under a project name before this attempt wrote there', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    // It arrives while the template is copied, before the project's own documents and site are written.
    const cp = fs.cp.bind(fs);
    vi.spyOn(fs, 'cp').mockImplementation((async (from: string, to: string, o?: object) => {
      await cp(from, to, o);
      if (to === dir) {
        mkdirSync(join(dir, 'static'));
        writeFileSync(join(dir, 'static', 'synced.txt'), 'theirs');
      }
    }) as never);
    settings.atTrust = () => {
      throw new Error('EIO: i/o error, write');
    };
    expect((await c.create({ ...opts(parent), starter: 'blank' })).ok).toBe(false);
    expect(readdirSync(dir)).toEqual(['static']);
    expect(readFileSync(join(dir, 'static', 'synced.txt'), 'utf8')).toBe('theirs');
  });

  it('refuses a folder that already holds files and leaves them untouched', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'meadow-studio');
    mkdirSync(dir);
    writeFileSync(join(dir, 'notes.txt'), 'mine');
    const r = await c.create(opts(parent));
    expect(r.ok).toBe(false);
    expect(r.message).toContain('already exists and is not empty');
    expect(readdirSync(dir)).toEqual(['notes.txt']);
    expect(readFileSync(join(dir, 'notes.txt'), 'utf8')).toBe('mine');
  });
});

describe('the theme a new project starts with (#390)', () => {
  it('records the theme chosen, and refuses one it cannot start from before writing anything', async () => {
    const { c, parent } = setup();
    // Only Foundation ships, so the choice that is not the default is another offered theme.
    await registerSecondTheme();
    try {
      expect(await c.create({ ...opts(parent), themeId: SECOND_THEME_ID })).toEqual({ ok: true, workspaceKey: expect.any(String) });
      const site = JSON.parse(readFileSync(join(parent, 'meadow-studio', 'siteorigin', 'site.json'), 'utf8'));
      expect(site.themeId).toBe(SECOND_THEME_ID);
      expect(JSON.parse(readFileSync(join(parent, 'meadow-studio', 'siteorigin', 'theme-lock.json'), 'utf8')).theme).toEqual({
        id: SECOND_THEME_ID,
        version: '0.1.0'
      });
    } finally {
      await restorePacks();
    }

    // Removed after the checks, before the themes are held (a removal queued behind a catalogue install, #4991): said,
    // and nothing is made, rather than a project on the default theme.
    await registerSecondTheme();
    const removedFrom = realpathSync(mkdtempSync(join(tmpdir(), 'so-create-theme-')));
    dirs.push(removedFrom);
    const hold = themeHolds.hold.bind(themeHolds);
    vi.spyOn(themeHolds, 'hold').mockImplementationOnce(async () => {
      await restorePacks();
      return hold();
    });
    try {
      expect(await c.create({ ...opts(removedFrom), themeId: SECOND_THEME_ID, starter: 'blank' })).toEqual({
        ok: false,
        message: `The theme "${SECOND_THEME_ID}" is not installed. Choose another theme.`
      });
      expect(readdirSync(removedFrom)).toEqual([]);
    } finally {
      await restorePacks();
    }

    // Replaced after the checks by a release that no longer makes the kit (#5142): refused as the starting point's own,
    // named with the releases held, so New project leaves it out while those are installed, and nothing is made.
    const replacedIn = realpathSync(mkdtempSync(join(tmpdir(), 'so-create-theme-')));
    dirs.push(replacedIn);
    const checkedUnder = releasesKey();
    let heldUnder = '';
    vi.spyOn(themeHolds, 'hold').mockImplementationOnce(async () => {
      registerPacks(
        listThemes().map((t) =>
          t.id === 'foundation'
            ? { ...t, version: '99.0.0-no-business', digest: 'no-business', siteKits: t.siteKits?.filter((k) => k.id !== 'business') }
            : t
        )
      );
      heldUnder = releasesKey();
      return hold();
    });
    try {
      expect(await c.create({ ...opts(replacedIn), themeId: 'foundation' })).toEqual({
        ok: false,
        message: expect.stringMatching(/no starting point "business"/),
        starterRefused: { themeId: 'foundation', releases: heldUnder }
      });
      expect(heldUnder).toContain('foundation@99.0.0-no-business#no-business');
      expect(heldUnder).not.toBe(checkedUnder);
      expect(readdirSync(replacedIn)).toEqual([]);
    } finally {
      await restorePacks();
    }

    const other = realpathSync(mkdtempSync(join(tmpdir(), 'so-create-theme-')));
    dirs.push(other);
    expect(await c.create({ ...opts(other), themeId: 'nope' })).toEqual({
      ok: false,
      message: 'The theme "nope" is not installed. Choose another theme.'
    });
    expect(await c.create({ ...opts(other), themeId: 'foundation-alt' })).toEqual({
      ok: false,
      message: expect.stringMatching(/development fixture/)
    });
    expect(readdirSync(other)).toEqual([]);
  });
});

describe('New project with no theme installed (#5060)', () => {
  it('makes nothing, and says a theme is needed, whether the default or a named theme is asked for', async () => {
    const { c, parent } = setup();
    // A fresh install: only the development fixture, which starts no project, or nothing at all.
    for (const packs of [listThemes().filter((t) => t.devOnly), []]) {
      registerPacks(packs);
      try {
        expect(await c.create(opts(parent))).toEqual({ ok: false, message: expect.stringMatching(/^No theme is installed/) });
        expect(await c.create({ ...opts(parent), themeId: 'foundation' })).toEqual({
          ok: false,
          message: 'The theme "foundation" is not installed. Choose another theme.'
        });
        expect(readdirSync(parent)).toEqual([]);
      } finally {
        await restorePacks();
      }
    }
  });
});

describe('the folder a new project is made in (#808)', () => {
  const named = (parent: string, name: string) => ({ ...opts(parent), name });
  const long = 'Kowhai Garden Supplies and Landscaping Co-operative of Greater Wellington and the Hutt Valley';

  it('is the folder projectFolderName gives for a long name, cut at the end of a word', async () => {
    const { c, parent } = setup();
    const folder = projectFolderName(long);
    expect(folder).toBe('kowhai-garden-supplies-and-landscaping-co-operative-of');
    expect(await c.create(named(parent, long))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(readdirSync(parent)).toEqual([folder]);
    expect(c.session!.dir).toBe(join(parent, folder));
    // The package keeps an npm-safe name.
    expect(JSON.parse(readFileSync(join(parent, folder, 'package.json'), 'utf8')).name).toBe(
      'kowhai-garden-supplies-and-landscaping-co-operative-of-great'
    );
    // The project file records the name as the app's to change when a renamed copy is handed on (#2755).
    const read = (f: string) => JSON.parse(readFileSync(join(parent, folder, f), 'utf8'));
    const lock = read('package-lock.json');
    expect([read('siteorigin.project.json').generatedPackageName, lock.name, lock.packages[''].name]).toEqual(
      Array(3).fill('kowhai-garden-supplies-and-landscaping-co-operative-of-great')
    );
  });

  it('keeps a name in another script as written, so two such projects can share a parent folder beside “website”', async () => {
    const { c, parent } = setup();
    mkdirSync(join(parent, 'website'));
    writeFileSync(join(parent, 'website', 'notes.txt'), 'mine');
    expect(await c.create(named(parent, '日本語サイト'))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(await c.create(named(parent, 'Ресторан'))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(readdirSync(parent).sort()).toEqual(['website', 'ресторан', '日本語サイト'].sort());
    expect(c.session!.dir).toBe(join(parent, projectFolderName('Ресторан')));
    expect(JSON.parse(readFileSync(join(parent, '日本語サイト', 'package.json'), 'utf8')).name).toBe('website');
    expect(JSON.parse(readFileSync(join(parent, '日本語サイト', 'siteorigin.project.json'), 'utf8')).generatedPackageName).toBe('website');
    expect(readdirSync(join(parent, 'website'))).toEqual(['notes.txt']);
  });

  it('says the name is the problem when a name with nothing a folder can keep meets a taken “website”', async () => {
    const { c, parent } = setup();
    mkdirSync(join(parent, 'website'));
    writeFileSync(join(parent, 'website', 'notes.txt'), 'mine');
    for (const name of ['🌸🌸', '...']) {
      const r = await c.create(named(parent, name));
      expect(r.ok).toBe(false);
      expect(r.message).toBe(
        `“${name}” has no letters or numbers to name its folder, so it would go in ${join(parent, 'website')}, which already exists and is not empty. Add a letter or number to the name, or choose another folder.`
      );
    }
    // A project really named Website is told the folder is taken, as for any other name.
    expect((await c.create(named(parent, 'Website'))).message).toBe(
      `${join(parent, 'website')} already exists and is not empty. Choose another name or folder.`
    );
    expect(readdirSync(join(parent, 'website'))).toEqual(['notes.txt']);
  });

  it('is never in a folder whose path the preview cannot run under, and says which folder before making anything (#1366)', async () => {
    const { c, parent } = setup();
    const hashed = join(parent, 'Archive #8');
    const asked = join(parent, `Client ${ODD}47`);
    mkdirSync(hashed);
    mkdirSync(asked);
    symlinkSync(hashed, join(parent, 'linked'));
    // A folder of the project's own name, empty, that leads into one: judged by where it leads.
    const sites = join(parent, 'sites');
    mkdirSync(join(hashed, 'target'));
    mkdirSync(sites);
    symlinkSync(join(hashed, 'target'), join(sites, 'meadow-studio'));
    for (const [where, folder, char] of [
      [hashed, 'Archive #8', '#'],
      [join(asked, 'clients', 'new'), `Client ${ODD}47`, ODD],
      [join(parent, 'linked'), 'Archive #8', '#'],
      [join(parent, 'linked', 'clients', 'new'), 'Archive #8', '#'],
      [sites, 'Archive #8', '#']
    ] as const) {
      const r = await c.create(named(where, 'Meadow Studio'));
      expect(r).toEqual({
        ok: false,
        message: `The preview can’t run from a folder whose path contains “${char}”, and “${folder}” does. Choose a folder with no “#” or “?” anywhere in its path, or rename that folder.`
      });
    }
    expect(readdirSync(hashed)).toEqual(['target']);
    expect(readdirSync(join(hashed, 'target'))).toEqual([]);
    expect(readdirSync(asked)).toEqual([]);
    expect(deps.installs).toBe(0);
    expect(c.session).toBeNull();
    // A name with them is fine: its folder keeps neither. So are the folders the preview does run under.
    expect(await c.create(named(parent, 'Client #47?'))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(c.session!.dir).toBe(join(parent, 'client-47'));
    const odd = join(parent, 'Client 47% & %20 日本語 café');
    mkdirSync(odd);
    expect(await c.create(named(odd, 'Meadow Studio'))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(c.session!.dir).toBe(join(odd, 'meadow-studio'));
  });

  it('never gives a folder Windows keeps for a device', async () => {
    const { c, parent } = setup();
    expect(await c.create(named(parent, 'Con'))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(readdirSync(parent)).toEqual(['con-site']);
  });

  it('treats a file in the folder’s place as taken, and leaves it', async () => {
    const { c, parent } = setup();
    writeFileSync(join(parent, 'website'), 'mine');
    const r = await c.create(named(parent, '🌸🌸'));
    expect(r).toEqual({
      ok: false,
      message: expect.stringMatching(/^“🌸🌸” has no letters or numbers to name its folder.*already exists and is not empty/)
    });
    expect(readFileSync(join(parent, 'website'), 'utf8')).toBe('mine');
  });

  it('says the name is the problem when “website” fills up just before the claim, and leaves what arrived', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'website');
    mkdirSync(dir);
    const readdir = fs.readdir.bind(fs);
    let looks = 0;
    vi.spyOn(fs, 'readdir').mockImplementation((async (p: string, ...rest: unknown[]) => {
      const seen = await (readdir as (...a: unknown[]) => Promise<string[]>)(p, ...rest);
      if (p === dir && ++looks === 2) writeFileSync(join(dir, 'notes.txt'), 'theirs');
      return seen;
    }) as never);
    const r = await c.create(named(parent, '...'));
    expect(r).toEqual({
      ok: false,
      message: `“...” has no letters or numbers to name its folder, so it would go in ${dir}, which already exists and is not empty. Add a letter or number to the name, or choose another folder.`
    });
    expect(readdirSync(dir)).toEqual(['notes.txt']);
    expect(readFileSync(join(dir, 'notes.txt'), 'utf8')).toBe('theirs');
  });

  it('tells a folder taken while it waited the same way, however long the message', async () => {
    const { c, parent } = setup();
    const dir = join(parent, 'website');
    vi.spyOn(partOf<{ mayLeave: () => Promise<boolean> }>(c, 'lifecycle'), 'mayLeave').mockImplementation(async () => {
      mkdirSync(dir);
      writeFileSync(join(dir, 'notes.txt'), 'theirs');
      return true;
    });
    const r = await c.create(named(parent, '🌸🌸'));
    expect(r).toEqual({
      ok: false,
      message: expect.stringMatching(/^“🌸🌸” has no letters or numbers to name its folder.*already exists and is not empty/)
    });
    expect(readdirSync(dir)).toEqual(['notes.txt']);
  });
});

describe('the Get started list a new project opens with (#3768)', () => {
  for (const starter of ['business', 'blank'] as const) {
    it(`is there for a ${starter} site, measured against the site as it was made`, async () => {
      const { c, parent } = setup();
      expect(await c.create({ ...opts(parent), starter })).toEqual({ ok: true, workspaceKey: expect.any(String) });
      const record = c.snapshot()?.localState.firstSteps;
      expect(record).toBeDefined();
      expect(record!.hidden).toBeUndefined();
      // A Blank site's home page has no heading yet: its first step is to add one.
      if (starter === 'blank') {
        expect(record!.start.heading).toBeUndefined();
        expect(record!.start.headings).toEqual([]);
      } else expect(record!.start.heading).toBeDefined();
      // Only the Business starter comes with contact details of its own to replace (#6855).
      expect(record!.start.sampleContacts).toBe(starter === 'business' ? true : undefined);
    });
  }

  it('is not there for the development showcase', async () => {
    const { c, parent } = setup();
    expect(await c.create({ ...opts(parent), starter: 'showcase' })).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(c.snapshot()?.localState.firstSteps).toBeUndefined();
  });
});

const { KeptPageStore } = await import('../../src/main/kept-page-store');
const { STARTER_PAGE_HEADER } = await import('../../src/main/starter-page');

describe('New project whose starter’s page stands in while its preview starts (#3832)', () => {
  type Shot = {
    server: string;
    route: string;
    frame: { pageId: string; route: string; width: number };
    headers: Record<string, string>;
    status: number;
    signal: AbortSignal;
  };
  type Said = { ok: true } | { ok: false; why: string };
  /** A controller that pictures pages as the app's hidden window does: each shot fetches the page it is given. */
  function picturing(answer: (shot: Shot) => Said | Promise<Said> = () => ({ ok: true })) {
    const s = setup();
    const store = mkdtempSync(join(tmpdir(), 'so-kept-store-'));
    dirs.push(store);
    const shots: Shot[] = [];
    s.c.keepPages({
      store: new KeptPageStore(store),
      shoot: async (server, route, frame, signal, headers = {}) => {
        const res = await fetch(new URL(route, server), { headers });
        const shot = { server, route, frame, headers, status: res.status, signal: signal! };
        shots.push(shot);
        const said = await answer(shot);
        if (!said.ok) return said;
        const picture = Buffer.from(`picture of ${route} at ${frame.width}`);
        return { ok: true, picture, format: 'png', pixelWidth: frame.width, pixelHeight: frame.height };
      },
      build: () => 'test-build'
    });
    return { ...s, shots };
  }
  const frameOf = (pageId: string, width = 1200) => ({
    pageId,
    route: '/',
    width,
    height: 800,
    scale: 2,
    dpr: 2,
    scheme: 'light' as const
  });
  /** npm holds until the test ends, so the preview never starts. */
  const holdTools = () => {
    deps.run = (_d, signal) =>
      new Promise<void>((_r, reject) => signal?.addEventListener('abort', () => reject(new Error('Canceled')), { once: true }));
  };

  it('opens a Business project with its home page standing in, pictured from the starter’s files at the canvas’s frame', async () => {
    const { c, parent, hooks, shots } = picturing();
    holdTools();
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    const home = c.session!.state.site.homePageId;
    // The editor's first snapshot of it says so, while the tools are still being set up.
    const first = hooks.sent.find((m) => m.channel === 'project:changed')!.payload as { starterPage?: unknown };
    expect(first.starterPage).toEqual({ pageId: home, route: '/' });
    await vi.waitFor(() => expect(c.snapshot()!.runtime.state).toBe('preparing'), { timeout: 5000 });
    expect(c.snapshot()!.starterPage).toEqual({ pageId: home, route: '/' });
    const picture = await c.starterPicture(c.snapshot()!.workspaceKey, frameOf(home));
    expect(picture?.info).toMatchObject({ ...frameOf(home), pixelWidth: 1200, pixelHeight: 800 });
    expect(picture?.info.token).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.from(picture!.bytes).toString()).toBe('picture of / at 1200');
    // Served from this computer, only to a request that carries the server's secret.
    expect(shots).toHaveLength(1);
    expect(shots[0]).toMatchObject({ route: '/', status: 200 });
    expect(new URL(shots[0].server).hostname).toBe('127.0.0.1');
    expect(shots[0].headers[STARTER_PAGE_HEADER]).toMatch(/^[0-9a-f]{48}$/);
    expect((await fetch(new URL('/', shots[0].server))).status).toBe(403);
    // The same frame again is the same picture, not another.
    expect((await c.starterPicture(c.snapshot()!.workspaceKey, frameOf(home)))?.info.token).toBe(picture!.info.token);
    expect(shots).toHaveLength(1);
    // Never for another opening, page or address.
    expect(await c.starterPicture('another-opening', frameOf(home))).toBeNull();
    expect(await c.starterPicture(c.snapshot()!.workspaceKey, frameOf('pg_other'))).toBeNull();
  });

  it('stands in no longer once the project is edited, and its server closes', async () => {
    const { c, parent, shots } = picturing();
    holdTools();
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    const home = c.session!.state.site.homePageId;
    const opening = c.snapshot()!.workspaceKey;
    expect(await c.starterPicture(opening, frameOf(home))).not.toBeNull();
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Meadow Light' }] }, { label: 'Rename' })).ok).toBe(true);
    expect(c.snapshot()!.starterPage).toBeUndefined();
    expect(await c.starterPicture(opening, frameOf(home, 900))).toBeNull();
    await vi.waitFor(
      async () =>
        expect(
          await fetch(new URL('/', shots[0].server), { headers: shots[0].headers }).then(
            () => 'open',
            () => 'closed'
          )
        ).toBe('closed'),
      { timeout: 5000 }
    );
  });

  it('stands in no longer once the live page has settled on the canvas, and is pictured ahead in that frame for the next new project', async () => {
    const { c, parent, shots } = picturing();
    holdTools();
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    const home = c.session!.state.site.homePageId;
    // The canvas reports the live page settled in its frame.
    c.keepPage(c.snapshot()!.workspaceKey, frameOf(home, 1000));
    expect(c.snapshot()!.starterPage).toBeUndefined();
    // The next new project's page is pictured in that frame as soon as the editor has it, before the canvas asks.
    holdTools();
    expect(await c.create({ ...opts(parent), name: 'Second Studio' })).toEqual({ ok: true, workspaceKey: expect.any(String) });
    const next = c.session!.state.site.homePageId;
    await vi.waitFor(() => expect(shots.map((s) => s.frame.width)).toEqual([1000]), { timeout: 5000 });
    expect(shots[0].frame.pageId).toBe(next);
    expect((await c.starterPicture(c.snapshot()!.workspaceKey, frameOf(next, 1000)))?.info.width).toBe(1000);
    expect(shots).toHaveLength(1);
  });

  it('stands in no longer when its page cannot be pictured, and the editor is told', async () => {
    const { c, parent, hooks } = picturing(() => ({ ok: false, why: 'Some images on the page could not be shown.' }));
    holdTools();
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    const home = c.session!.state.site.homePageId;
    const sent = hooks.sent.length;
    expect(await c.starterPicture(c.snapshot()!.workspaceKey, frameOf(home))).toBeNull();
    expect(c.snapshot()!.starterPage).toBeUndefined();
    expect(
      hooks.sent
        .slice(sent)
        .some((m) => m.channel === 'project:changed' && (m.payload as { starterPage?: unknown }).starterPage === undefined)
    ).toBe(true);
  });

  it('pictures only the last of the frames asked for while one is being taken, and none taken across an edit', async () => {
    let let_go = () => undefined as void;
    const held = new Promise<void>((r) => (let_go = r));
    const { c, parent, shots } = picturing(async (shot) => (shot.frame.width === 1000 ? (await held, { ok: true }) : { ok: true }));
    holdTools();
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    const home = c.session!.state.site.homePageId;
    const opening = c.snapshot()!.workspaceKey;
    // The canvas settles through three sizes while the first is being pictured: the middle one is never taken.
    const first = c.starterPicture(opening, frameOf(home, 1000));
    await vi.waitFor(() => expect(shots).toHaveLength(1), { timeout: 5000 });
    const middle = c.starterPicture(opening, frameOf(home, 1100));
    const last = c.starterPicture(opening, frameOf(home, 1200));
    let_go();
    expect((await first)?.info.width).toBe(1000);
    expect(await middle).toBeNull();
    expect((await last)?.info.width).toBe(1200);
    expect(shots.map((s) => s.frame.width)).toEqual([1000, 1200]);
    expect(c.snapshot()!.starterPage).toEqual({ pageId: home, route: '/' });
    // Asked for again, the frame passed over is taken then.
    expect((await c.starterPicture(opening, frameOf(home, 1100)))?.info.width).toBe(1100);
  });

  it('gives no picture taken while the project changed, and calls off the shot when the project closes', async () => {
    const gates: Array<() => void> = [];
    const { c, parent, shots } = picturing(async () => (await new Promise<void>((r) => gates.push(r)), { ok: true }));
    holdTools();
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    const home = c.session!.state.site.homePageId;
    const taking = c.starterPicture(c.snapshot()!.workspaceKey, frameOf(home));
    await vi.waitFor(() => expect(gates).toHaveLength(1), { timeout: 5000 });
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Meadow Light' }] }, { label: 'Rename' })).ok).toBe(true);
    gates[0]();
    expect(await taking).toBeNull();
    expect(c.snapshot()!.starterPage).toBeUndefined();
    // Closed with a shot under way: the shot is called off and the page's server closed before the close ends.
    holdTools();
    expect(await c.create({ ...opts(parent), name: 'Other Studio' })).toEqual({ ok: true, workspaceKey: expect.any(String) });
    const next = c.starterPicture(c.snapshot()!.workspaceKey, frameOf(c.session!.state.site.homePageId));
    await vi.waitFor(() => expect(gates).toHaveLength(2), { timeout: 5000 });
    await c.close();
    expect(shots[1].signal.aborted).toBe(true);
    gates[1]();
    expect(await next).toBeNull();
    await vi.waitFor(
      async () =>
        expect(
          await fetch(new URL('/', shots[1].server), { headers: shots[1].headers }).then(
            () => 'open',
            () => 'closed'
          )
        ).toBe('closed'),
      { timeout: 5000 }
    );
  });

  it('stands in no longer once a file its page read from the project changes, and not for one it never read', async () => {
    const pictures: string[] = [];
    const { c, parent } = picturing(async (shot) => {
      // The page's pictures, read from the project's folder.
      for (const file of pictures)
        expect((await fetch(new URL(`/${file.slice('static/'.length)}`, shot.server), { headers: shot.headers })).status).toBe(200);
      return { ok: true };
    });
    holdTools();
    expect(await c.create(opts(parent))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    const session = c.session!;
    const home = session.state.site.homePageId;
    const assets = readdirSync(join(session.dir, 'static', 'assets')).filter((f) => /\.(jpe?g|png|webp|avif)$/.test(f));
    expect(assets.length).toBeGreaterThan(0);
    pictures.push(`static/assets/${assets[0]}`);
    expect(await c.starterPicture(c.snapshot()!.workspaceKey, frameOf(home))).not.toBeNull();
    session.emit('changed', { changedDocs: [], changedFiles: ['static/never-read.txt'] });
    expect(c.snapshot()!.starterPage).toEqual({ pageId: home, route: '/' });
    session.emit('changed', { changedDocs: [], changedFiles: [pictures[0]] });
    expect(c.snapshot()!.starterPage).toBeUndefined();
  });

  it('never stands in for a Blank project, or once the project is closed', async () => {
    const { c, parent } = picturing();
    holdTools();
    expect(await c.create({ ...opts(parent), starter: 'blank' })).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(c.snapshot()!.starterPage).toBeUndefined();
    expect(await c.starterPicture(c.snapshot()!.workspaceKey, frameOf(c.session!.state.site.homePageId))).toBeNull();
    holdTools();
    expect(await c.create({ ...opts(parent), name: 'Other Studio' })).toEqual({ ok: true, workspaceKey: expect.any(String) });
    const opening = c.snapshot()!.workspaceKey;
    const home = c.session!.state.site.homePageId;
    expect(c.snapshot()!.starterPage).toEqual({ pageId: home, route: '/' });
    await c.close();
    expect(await c.starterPicture(opening, frameOf(home))).toBeNull();
  });
});
