/**
 * Read-only opens through the Controller (spec 16.6, 18.1): the preview, export and Duplicate leave the project folder
 * byte-identical, a project this app cannot generate starts no preview at all, and a project taken over by
 * another app moves its preview out of the folder at once.
 */
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { denyAccess } from './deny-access';
import { editorView } from './editor-feed';

/** A stand-in for Electron's utility process that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  posted: Array<{ type: string; dir?: string }> = [];
  exited = false;
  constructor(public cwd: string) {
    super();
  }
  /** A worker still starting: it never says it is ready. */
  silent = env.silent;
  postMessage(m: { type: string; dir?: string }) {
    this.posted.push(m);
    if (m.type === 'start' && !this.silent) queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    // The preview holds a save's hot updates when asked (runtime/manager.ts hold), as the real one does, so no save waits
    // out HOLD_ACK_MS.
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'revision') queueMicrotask(() => this.emit('message', { ...m, type: 'published' }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

const env = vi.hoisted(() => ({ userData: '', saveTo: '', silent: false }));
const workers: FakeWorker[] = [];
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => (name === 'userData' ? env.userData : env.userData),
    getVersion: () => '0.0.0',
    getAppPath: () => process.cwd()
  },
  BrowserWindow: class {},
  nativeTheme: { shouldUseDarkColors: false },
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showSaveDialog: async () => ({ canceled: false, filePath: env.saveTo }),
    showOpenDialog: async () => ({ canceled: true, filePaths: [] })
  },
  utilityProcess: {
    fork: (_path: string, _args: string[], opts: { cwd: string }) => {
      const w = new FakeWorker(opts.cwd);
      workers.push(w);
      return w;
    }
  }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { SCHEMA_VERSION } = await import('@shared/types');
const { sha } = await import('../../src/main/project/fsutil');
const { listThemes, registerPacks } = await import('@catalogue/index');
const { installMissingTheme, missingThemeOffer } = await import('../../src/main/packs/missing-theme');
const { HISTORY_BEHIND, HISTORY_UNREADABLE } = await import('../../src/main/project/session-shared');

/** A theme catalogue that offers exactly the release a pin names. */
const exactCatalogue = {
  forPin: (pin: { theme: string; version: string; digest?: string }) =>
    ({
      ok: true,
      exact: true,
      theme: { id: pin.theme, name: 'Foundation' },
      release: { version: pin.version, digest: pin.digest, archive: { size: 1 } }
    }) as never
};

type Tree = Record<string, { kind: string; size: number; mtimeMs: number; hash?: string; link?: string }>;

/** Everything in the folder: paths, kinds, sizes, modification times and content hashes. */
function snapshotTree(root: string): Tree {
  const out: Tree = { '.': { kind: 'dir', size: 0, mtimeMs: lstatSync(root).mtimeMs } };
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      const rel = relative(root, p);
      if (st.isSymbolicLink()) out[rel] = { kind: 'link', size: st.size, mtimeMs: st.mtimeMs, link: readlinkSync(p) };
      else if (st.isDirectory()) {
        out[rel] = { kind: 'dir', size: 0, mtimeMs: st.mtimeMs };
        walk(p);
      } else
        out[rel] = { kind: 'file', size: st.size, mtimeMs: st.mtimeMs, hash: createHash('sha256').update(readFileSync(p)).digest('hex') };
    }
  };
  walk(root);
  return out;
}

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-ro-${name}-`)));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  env.userData = temp('userdata');
  env.silent = false;
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  workers.splice(0);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A project with its website tools in place, as the app leaves it once the preview has run. */
async function makeProject(at?: string): Promise<string> {
  const dir = at ?? temp('project');
  mkdirSync(dir, { recursive: true });
  // A heading on Home, so the page the preview serves carries the editor's markup.
  const blank = createStarterState('blank', 'Read Only Site', false);
  const home = { kind: 'page' as const, id: blank.site.homePageId };
  const placed = applyOperations(blank, [{ type: 'node.insert', owner: home, componentId: 'layout.section' }]);
  const state = applyOperations(placed.state, [
    {
      type: 'node.insert',
      owner: home,
      parentId: placed.results[0].nodeId as string,
      slot: 'content',
      primitive: 'heading',
      text: 'Read Only Site'
    }
  ]).state;
  const created = await ProjectSession.create(dir, state);
  await created.close();
  const pkg = '{"name":"site","type":"module"}';
  writeFileSync(join(dir, 'package.json'), pkg);
  writeFileSync(join(dir, 'vite.config.js'), 'export default {};');
  mkdirSync(join(dir, 'node_modules/@sveltejs/kit'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/@sveltejs/kit/package.json'), '{"name":"@sveltejs/kit"}');
  mkdirSync(join(dir, 'node_modules/.bin'));
  symlinkSync('../@sveltejs/kit/package.json', join(dir, 'node_modules/.bin/kit'));
  writeFileSync(
    join(dir, '.siteorigin/cache/deps.json'),
    JSON.stringify({ lockHash: sha('' + pkg), preparedAt: '2026-01-01T00:00:00.000Z' })
  );
  return dir;
}

function lockByAnother(dir: string) {
  writeFileSync(
    join(dir, '.siteorigin/lock.json'),
    JSON.stringify({ pid: process.pid, host: hostname(), instance: 'another-window', started: new Date().toISOString() })
  );
}

/** Records a theme copy this app does not have, so the project opens for inspection only, with nothing to unlock. */
function makeThemeUnavailable(dir: string) {
  const path = join(dir, 'siteorigin/theme-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...lock, theme: { ...lock.theme, digest: `sha256:${'0'.repeat(64)}` } }, null, 2));
}

/**
 * Records a release of the project's theme that is not installed here, which the catalogue could bring (#4993): the
 * theme is taken out of the registered ones until `install` puts it back as the release the lock records.
 */
function makeThemeMissing(dir: string) {
  const path = join(dir, 'siteorigin/theme-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  const digest = 'a'.repeat(64);
  writeFileSync(path, JSON.stringify({ ...lock, theme: { ...lock.theme, digest } }, null, 2));
  const themes = listThemes();
  const id: string = lock.theme.id;
  registerPacks(themes.filter((p) => p.id !== id));
  return {
    install: () => registerPacks(themes.map((p) => (p.id === id ? { ...p, digest } : p))),
    restore: () => registerPacks(themes)
  };
}

function controller() {
  const c = new Controller(() => null);
  const sent: Array<[string, unknown]> = [];
  const view = editorView();
  c.send = (channel: string, payload?: unknown) => void sent.push([channel, view(channel, payload)]);
  controllers.push(c);
  return { c, sent };
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  if (!check()) throw new Error(`Timed out waiting for ${what}`);
}

const inside = (dir: string, p: string) => {
  const rel = relative(dir, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};
const stagingRoot = () => join(env.userData, 'preview-staging');
const stages = () => (existsSync(stagingRoot()) ? readdirSync(stagingRoot()) : []);

it('copies a saved page and its editor variant together before the next write can replace either', async () => {
  const dir = await makeProject();
  const { c } = controller();
  const location = await import('../../src/main/project-location');
  const deep = vi.spyOn(location, 'workingDirectoryTooLong').mockImplementation((path) => path === dir);
  const stage = await import('../../src/main/runtime/stage');
  const sync = stage.syncPreviewStage;
  const mirror = vi.spyOn(stage, 'syncPreviewStage');
  try {
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    await c.previewRevision();
    const s = c.session!;
    const order: string[] = [];
    mirror.mockImplementationOnce(async (...args) => {
      order.push('copying');
      // A second command joins the writer queue while the mirror is reading the generated files.
      void s.exclusive(async () => order.push('next command'));
      const changed = await sync(...args);
      order.push('copied');
      return changed;
    });
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'First save' }] }, { label: 'Rename' })).ok).toBe(true);
    await until(() => order.length === 3, 'both commands and the preview copy');
    expect(order).toEqual(['copying', 'copied', 'next command']);
    expect(await c.previewRevision()).toBe(s.revision);
  } finally {
    mirror.mockRestore();
    deep.mockRestore();
  }
}, 60_000);

it.each([
  { styles: 'current', expected: 1 },
  { styles: 'out of date', expected: 2 }
])(
  'only reuses a component picture from a writable preview copy with matching styles ($styles)',
  async ({ styles, expected }) => {
    const dir = await makeProject();
    const { c } = controller();
    const location = await import('../../src/main/project-location');
    const deep = vi.spyOn(location, 'workingDirectoryTooLong').mockImplementation((path) => path === dir);
    try {
      expect((await c.trustAndOpen(dir)).ok).toBe(true);
      await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
      const stage = workers.at(-1)!.cwd;
      expect(inside(stagingRoot(), stage)).toBe(true);
      const session = c.session!;
      const made = await session.apply(
        {
          operations: [
            {
              type: 'component.upsert',
              name: 'Plain card',
              properties: {},
              nodes: [
                { kind: 'element', tag: 'article', id: 'root', children: ['label'] },
                { kind: 'text', tag: 'h3', id: 'label', text: 'Hello' }
              ]
            }
          ]
        },
        { label: 'Make card' }
      );
      expect(made.ok).toBe(true);
      const id = made.results![0].definitionId;
      const capture = vi.fn(async () => {
        // A picture of a card that uses no brand colours. Only the copy the preview serves can be behind.
        if (styles === 'out of date') writeFileSync(join(stage, 'src/lib/siteorigin/styles/tokens.css'), '/* old */');
        return { ok: true as const, png: Buffer.from('picture'), reads: [] };
      });
      c.thumbCapture = capture;
      const first = await c.componentThumb(id, c.openingKey);
      expect(first.state).toBe('ready');
      const changed = await session.apply(
        { operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#1f7a5c' }] },
        { label: 'Green' }
      );
      expect(changed.ok).toBe(true);
      const second = await c.componentThumb(id, c.openingKey);
      expect(second.state).toBe('ready');
      expect(capture).toHaveBeenCalledTimes(expected);
      if (styles === 'current') expect(second).toEqual(first);
    } finally {
      deep.mockRestore();
    }
  },
  60_000
);

it.runIf(process.platform === 'win32')(
  'previews a deeply nested Windows site from a short copy and saves edits in place',
  async () => {
    const dir = await makeProject(join(temp('projects'), 'Client work/Active websites/Autumn photography/'.repeat(6), 'Portfolio'));
    const { c } = controller();
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    expect(c.session?.readOnly).toBeNull();
    expect(c.session?.dir).toBe(dir);
    expect(workers).toHaveLength(1);
    const stage = workers[0].cwd;
    expect(inside(stagingRoot(), stage)).toBe(true);
    expect(stage.length).toBeLessThan(259);
    const name = 'Autumn portfolio';
    const edit = await c.session!.apply({ operations: [{ type: 'site.update', name }] }, { label: 'Rename the site' });
    expect(edit.ok).toBe(true);
    const title = (folder: string) => JSON.parse(readFileSync(join(folder, 'siteorigin/site.json'), 'utf8')).name;
    await until(() => title(stage) === name, 'the preview to catch up with the edit');
    await c.close();
    expect(existsSync(stage)).toBe(false);
    expect(title(dir)).toBe(name);
  },
  60_000
);

describe('a project another app is editing', () => {
  it('keeps the read-only preview out of a profile with # and removes only its private copy', async () => {
    env.userData = temp('user #1');
    const dir = await makeProject();
    lockByAnother(dir);
    const before = snapshotTree(dir);
    const { c } = controller();
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    const stage = workers[0].cwd;
    expect(stage).not.toContain('#');
    expect(inside(dir, stage)).toBe(false);
    await c.close();
    expect(existsSync(stage)).toBe(false);
    expect(snapshotTree(dir)).toEqual(before);
  });

  it('can use a second temporary folder when the profile and the default one both contain #', async () => {
    env.userData = temp('user #1');
    const spare = temp('spare');
    const dir = await makeProject();
    lockByAnother(dir);
    const before = snapshotTree(dir);
    const { c } = controller();
    // Node prefers TEMP on Windows and TMPDIR elsewhere. TMP can name another folder.
    vi.stubEnv('TEMP', env.userData).stubEnv('TMPDIR', env.userData).stubEnv('TMP', spare);
    try {
      await c.trustAndOpen(dir);
      await until(() => ['ready', 'unavailable'].includes(c.snapshot()?.runtime.state ?? ''), 'the preview');
      expect(c.snapshot()?.runtime.state).toBe('ready');
      expect(inside(spare, workers[0].cwd)).toBe(true);
      await c.close();
      expect(readdirSync(spare)).toEqual([]);
      expect(snapshotTree(dir)).toEqual(before);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('explains an unusable temporary folder without asking to move the locked project', async () => {
    env.userData = temp('user #1');
    const dir = await makeProject();
    lockByAnother(dir);
    const before = snapshotTree(dir);
    const { c } = controller();
    vi.stubEnv('TEMP', env.userData).stubEnv('TMPDIR', env.userData).stubEnv('TMP', env.userData);
    try {
      await c.trustAndOpen(dir);
      await until(() => c.snapshot()?.runtime.state === 'unavailable', 'the temporary folder advice');
      expect(c.snapshot()?.runtime).toMatchObject({ message: expect.stringMatching(/temporary folder without/) });
      expect(workers).toHaveLength(0);
      expect(snapshotTree(dir)).toEqual(before);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('previews from a private copy and leaves the folder byte-identical', async () => {
    const dir = await makeProject();
    lockByAnother(dir);
    const before = snapshotTree(dir);
    const { c } = controller();
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.readOnly?.canUnlock).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    expect(workers).toHaveLength(1);
    const [w] = workers;
    const start = w.posted.find((m) => m.type === 'start')!;
    expect(inside(dir, w.cwd)).toBe(false);
    expect(start.dir).toBe(w.cwd);
    expect(inside(stagingRoot(), w.cwd)).toBe(true);
    const variant = '.siteorigin/cache/dev/src/routes/+page.svelte';
    expect(readFileSync(join(w.cwd, variant), 'utf8')).toBe(readFileSync(join(dir, variant), 'utf8'));
    expect(readFileSync(join(w.cwd, variant), 'utf8')).toContain('data-so-');
    // The preview's tools are the copy's own: what they write stays there.
    mkdirSync(join(w.cwd, 'node_modules/.vite-temp'));
    expect(existsSync(join(dir, 'node_modules/.vite-temp'))).toBe(false);
    await c.close();
    expect(w.exited).toBe(true);
    expect(stages()).toEqual([]);
    expect(snapshotTree(dir)).toEqual(before);
  }, 60_000);

  it('says an unlock that could not take the project did not unlock it, and stays read-only (#6473)', async () => {
    const dir = await makeProject();
    lockByAnother(dir);
    const { c } = controller();
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.readOnly?.canUnlock).toBe(true);
    // Another app takes the project before the author confirms Unlock: the owner shown is no longer the one there.
    writeFileSync(
      join(dir, '.siteorigin/lock.json'),
      JSON.stringify({ pid: process.pid, host: hostname(), instance: 'third-window', token: 'ffff', started: new Date().toISOString() })
    );
    const r = await c.unlock();
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/^The project was not unlocked\. .*unlock the project/) });
    expect(c.session?.readOnly?.canUnlock).toBe(true);
    expect(c.session?.readOnly?.lockToken).toBe('ffff');
  }, 60_000);

  it('refuses both direct exports and leaves the folder byte-identical', async () => {
    const dir = await makeProject();
    lockByAnother(dir);
    const out = temp('out');
    const before = snapshotTree(dir);
    const { c } = controller();
    await c.trustAndOpen(dir);
    for (const r of [
      await c.exportSourceTo(join(out, 'source')),
      await c.buildStaticTo(join(out, 'site')),
      await c.exportSourceTo(join(out, 'source.zip'), 'zip')
    ]) {
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/read-only/);
    }
    expect(readdirSync(out)).toEqual([]);
    await c.close();
    expect(snapshotTree(dir)).toEqual(before);
  });

  it('refuses a Duplicate inside the project and leaves the folder byte-identical', async () => {
    const dir = await makeProject();
    lockByAnother(dir);
    const before = snapshotTree(dir);
    const { c } = controller();
    await c.trustAndOpen(dir);
    // The copy's folder is named after it, in the folder chosen for it: here, the project itself or a folder in it.
    for (const [parentDir, name] of [
      [dir, 'copy'],
      [join(dir, '..draft'), 'copy'],
      [join(dir, 'missing'), 'copy']
    ]) {
      expect(await c.duplicate({ mode: 'copy', name, parentDir, opening: c.openingKey! })).toEqual({
        ok: false,
        field: 'location',
        message: 'Choose a folder outside the project folder.'
      });
    }
    // Through a linked folder that leads back into the project, to a folder not made yet.
    const link = join(temp('links'), 'back');
    symlinkSync(dir, link);
    expect(await c.duplicate({ mode: 'copy', name: 'copy', parentDir: join(link, 'new'), opening: c.openingKey! })).toEqual({
      ok: false,
      field: 'location',
      message: 'Choose a folder outside the project folder.'
    });
    await c.close();
    expect(snapshotTree(dir)).toEqual(before);
    // A new folder elsewhere is still fine.
    const { c: again } = controller();
    await again.trustAndOpen(dir);
    const elsewhere = temp('elsewhere');
    expect((await again.duplicate({ mode: 'copy', name: 'copy', parentDir: elsewhere, opening: again.openingKey! })).ok).toBe(true);
    expect(existsSync(join(elsewhere, 'copy', 'siteorigin.project.json'))).toBe(true);
  });
});

describe('a project that cannot be generated or read', () => {
  it('starts no preview, reports it unavailable with nothing to retry, and leaves the folder byte-identical', async () => {
    const dir = await makeProject();
    makeThemeUnavailable(dir);
    const before = snapshotTree(dir);
    const { c, sent } = controller();
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.readOnly?.canUnlock).toBe(false);
    await until(
      () => sent.some(([ch, p]) => ch === 'runtime:status' && (p as { state: string }).state === 'unavailable'),
      'the unavailable status'
    );
    await c.startRuntime();
    c.broadcast();
    expect(c.snapshot()?.runtime).toMatchObject({ state: 'unavailable', message: expect.stringMatching(/The preview needs it too/) });
    const statuses = sent.filter(([ch]) => ch === 'runtime:status').map(([, p]) => (p as { state: string }).state);
    expect(statuses.every((s) => s === 'unavailable')).toBe(true);
    const changed = sent.filter(([ch]) => ch === 'project:changed').map(([, p]) => (p as { runtime: { state: string } }).runtime.state);
    expect(changed.length).toBeGreaterThan(0);
    expect(changed.every((s) => s === 'unavailable')).toBe(true);
    for (const r of [await c.exportSourceTo(join(temp('out'), 'source')), await c.buildStaticTo(join(temp('out'), 'site'))])
      expect(r.ok).toBe(false);
    await c.close();
    expect(workers).toHaveLength(0);
    expect(stages()).toEqual([]);
    // A theme that is not here is learnt only under the lock, so the project's own folder is written to and its lock
    // let go again: every file and folder in it is as it was, that folder's times aside.
    expect(snapshotTree(dir)).toEqual({ ...before, '.siteorigin': expect.objectContaining({ kind: 'dir' }) });
  });

  it('reopens to edit once the theme it was open read-only for is installed, and only that opening (#4993)', async () => {
    const dir = await makeProject();
    const theme = makeThemeMissing(dir);
    try {
      const { c } = controller();
      expect((await c.trustAndOpen(dir)).ok).toBe(true);
      expect(c.session?.readOnly?.themeMissing).toBe(true);
      const opening = c.missingThemeProject()!.opening;
      const was = c.session;
      // Its pin is not met yet: it is checked again, and the copy open now stays.
      expect(await c.reopenWithTheme(opening)).toMatchObject({ ok: false, message: expect.stringMatching(/is not installed/) });
      expect(await c.reopenWithTheme('another opening')).toEqual({ ok: false, message: 'The project was closed, so it was not reopened.' });
      expect(c.session).toBe(was);
      // The release it pins is registered now, as a download from the catalogue leaves it.
      theme.install();
      expect(await c.reopenWithTheme(opening)).toEqual({ ok: true });
      expect(c.session).not.toBe(was);
      expect(c.session?.readOnly).toBeNull();
      expect(c.missingThemeProject()?.opening).not.toBe(opening);
      // Asked again for the opening that has gone, nothing more is reopened.
      const now = c.session;
      expect(await c.reopenWithTheme(opening)).toMatchObject({ ok: false });
      expect(c.session).toBe(now);
    } finally {
      theme.restore();
    }
  });

  it('opens read-only with no theme installed at all, and to edit once its theme is (#5060)', async () => {
    const dir = await makeProject();
    const theme = makeThemeMissing(dir);
    const id = JSON.parse(readFileSync(join(dir, 'siteorigin/theme-lock.json'), 'utf8')).theme.id as string;
    // A problem of its own, which has nothing to do with its theme: a heading marked locked with "yes".
    const pages = join(dir, 'siteorigin/pages');
    const pageFile = readdirSync(pages).find((f) => readFileSync(join(pages, f), 'utf8').includes('Read Only Site'))!;
    const page = JSON.parse(readFileSync(join(pages, pageFile), 'utf8'));
    const heading = Object.values(page.nodes as Record<string, { kind: string; locked?: unknown }>).find((n) => n.kind === 'text')!;
    heading.locked = 'yes';
    writeFileSync(join(pages, pageFile), JSON.stringify(page, null, 2));
    // A fresh install: no theme registered, so nothing can stand in for the project's own.
    registerPacks([]);
    try {
      const { c } = controller();
      const r = await c.trustAndOpen(dir);
      expect(r.ok).toBe(true);
      expect(c.session?.readOnly?.reason).toMatch(/is not installed/);
      expect(c.session?.readOnly?.themeMissing).toBe(true);
      expect(c.snapshot()?.state.site.themeId).toBe(id);
      // It is never checked against no theme, where every site style it uses would read as missing: its checks wait,
      // and say so, for Project health and the assistant alike, rather than passing it as sound.
      const waiting = [
        {
          severity: 'error',
          code: 'THEME_UNAVAILABLE',
          message: expect.stringMatching(/is not installed.*checked once its theme is installed/)
        }
      ];
      expect(c.snapshot()?.diagnostics).toEqual(waiting);
      expect(c.session?.diagnosticsWith([[], []])).toEqual(waiting);
      const opening = c.missingThemeProject()!.opening;
      // Its theme is the first one installed: only it is registered, as a download from the catalogue leaves it.
      theme.install();
      registerPacks(listThemes().filter((p) => p.id === id));
      expect(await c.reopenWithTheme(opening)).toEqual({ ok: true });
      expect(c.session?.readOnly).toBeNull();
      // Checked once its theme is there: its own problem is reported, and its styles are found.
      const codes = c.snapshot()?.diagnostics.map((d) => d.code);
      expect(codes).toContain('NODE_LOCK_INVALID');
      expect(codes).not.toContain('TOKEN_MISSING');
    } finally {
      theme.restore();
    }
  });

  it('offers a project made with a checkout’s signed Foundation that release where it isn’t installed, and opens to edit once it is (#5459)', async () => {
    const dir = await makeProject();
    const themes = listThemes();
    const foundation = themes.find((p) => p.id === 'foundation')!;
    // Pinned to the committed release, as the catalogue's copy of it would pin it.
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin/theme-lock.json'), 'utf8')).theme).toEqual({
      id: 'foundation',
      version: foundation.version,
      digest: foundation.digest
    });
    // A launch with no committed release, and no theme installed.
    registerPacks([]);
    try {
      const { c } = controller();
      expect((await c.trustAndOpen(dir)).ok).toBe(true);
      expect(c.session?.readOnly?.reason).toMatch(/"foundation" 0\.1\.0, which is not installed/);
      expect(c.session?.readOnly?.themeMissing).toBe(true);
      const project = c.missingThemeProject()!;
      expect(missingThemeOffer(project, exactCatalogue, new Set())).toMatchObject({
        state: 'download',
        exact: true,
        version: foundation.version,
        digest: foundation.digest
      });
      // Downloaded from the catalogue: the very release, which registers as an installed one, and the project reopens.
      const installs: unknown[] = [];
      const offer = () => {
        const p = c.missingThemeProject();
        return p ? missingThemeOffer(p, exactCatalogue, new Set()) : null;
      };
      const result = await installMissingTheme(
        { opening: project.opening, requestId: 'r1', version: foundation.version, digest: foundation.digest! },
        {
          current: () => c.missingThemeProject(),
          offer,
          install: async (r, how) => {
            installs.push({ ...r, ...how });
            registerPacks([{ ...foundation, source: 'user', installOrigin: 'catalog', signed: true }]);
            return { ok: true, id: 'foundation', name: 'Foundation', version: foundation.version, replaced: null };
          },
          reopen: (opening, adopt) => c.reopenWithTheme(opening, adopt)
        }
      );
      expect(installs).toEqual([{ requestId: 'r1', theme: 'foundation', version: foundation.version, digest: foundation.digest }]);
      expect(result).toEqual({ ok: true });
      expect(c.session?.readOnly).toBeNull();
      expect(JSON.parse(readFileSync(join(dir, 'siteorigin/theme-lock.json'), 'utf8')).theme.digest).toBe(foundation.digest);
    } finally {
      registerPacks(themes);
    }
  });

  it('opens a project made with a checkout’s signed Foundation read-only where a newer one is committed, and updates it only when asked (#5459)', async () => {
    const dir = await makeProject();
    const themes = listThemes();
    const foundation = themes.find((p) => p.id === 'foundation')!;
    const lockFile = join(dir, 'siteorigin/theme-lock.json');
    const css = join(dir, 'src/lib/siteorigin/styles/theme.css');
    expect(readFileSync(css, 'utf8')).not.toContain('.so-newer');
    // The checkout's committed Foundation moved on, with another base stylesheet.
    const newer = {
      ...foundation,
      version: '0.1.2',
      digest: 'b'.repeat(64),
      baseCss: `${foundation.baseCss}\n.so-newer { color: red; }\n`
    };
    registerPacks(themes.map((p) => (p.id === 'foundation' ? newer : p)));
    try {
      const { c } = controller();
      expect((await c.trustAndOpen(dir)).ok).toBe(true);
      // Never switched to it by opening, nor refused as another design.
      expect(c.session?.readOnly?.reason).toMatch(
        /"foundation" 0\.1\.0, which is not on this computer: this copy of SiteOrigin Studio has the newer 0\.1\.2/
      );
      expect(c.session?.readOnly?.reason).not.toMatch(/different design/);
      expect(c.session?.readOnly?.themeMissing).toBe(true);
      expect(JSON.parse(readFileSync(lockFile, 'utf8')).theme.digest).toBe(foundation.digest);
      expect(readFileSync(css, 'utf8')).not.toContain('.so-newer');
      // Offered the update, never a download, which would not load beside the committed release.
      const project = c.missingThemeProject()!;
      const offer = () => {
        const p = c.missingThemeProject();
        return p ? missingThemeOffer(p, exactCatalogue, new Set(['foundation'])) : null;
      };
      expect(offer()).toMatchObject({ state: 'update', pinned: '0.1.0', version: '0.1.2', digest: newer.digest, committed: true });
      const installs: unknown[] = [];
      const result = await installMissingTheme(
        { opening: project.opening, requestId: 'r1', version: '0.1.2', digest: newer.digest, update: true },
        {
          current: () => c.missingThemeProject(),
          offer,
          install: async (r) => (installs.push(r), { ok: false, reason: 'download', message: 'Nothing is downloaded.' }),
          reopen: (opening, adopt) => c.reopenWithTheme(opening, adopt)
        }
      );
      // Taken when asked: recorded in its theme lock, and open to edit.
      expect(result).toEqual({ ok: true });
      expect(installs).toEqual([]);
      expect(c.session?.readOnly).toBeNull();
      expect(JSON.parse(readFileSync(lockFile, 'utf8')).theme).toEqual({ id: 'foundation', version: '0.1.2', digest: newer.digest });
      // Restyled only now, from the release it was updated to.
      await until(() => readFileSync(css, 'utf8').includes('.so-newer'), 'the newer release’s stylesheet');
    } finally {
      registerPacks(themes);
    }
  });

  it('keeps the read-only copy, and says why, when the reopening would be read-only again (#4993)', async () => {
    const dir = await makeProject();
    const theme = makeThemeMissing(dir);
    try {
      const { c } = controller();
      expect((await c.trustAndOpen(dir)).ok).toBe(true);
      const opening = c.missingThemeProject()!.opening;
      const was = c.session;
      theme.install();
      // Another app took the project while the theme downloaded.
      lockByAnother(dir);
      expect(await c.reopenWithTheme(opening)).toMatchObject({
        ok: false,
        message: expect.stringMatching(/already open in SiteOrigin Studio/)
      });
      expect(c.session).toBe(was);
      expect(c.missingThemeProject()?.opening).toBe(opening);
    } finally {
      theme.restore();
    }
  });

  it('does not reopen a project closed while its reopening waited (#4993)', async () => {
    const dir = await makeProject();
    const theme = makeThemeMissing(dir);
    try {
      const { c } = controller();
      expect((await c.trustAndOpen(dir)).ok).toBe(true);
      const opening = c.missingThemeProject()!.opening;
      theme.install();
      const reopening = c.reopenWithTheme(opening);
      await c.close();
      expect(await reopening).toEqual({ ok: false, message: 'The project was closed, so it was not reopened.' });
      expect(c.session).toBeNull();
    } finally {
      theme.restore();
    }
  });

  it('fails to open, writing nothing, when a broken page sorts before a newer one', async () => {
    const dir = await makeProject();
    rmSync(join(dir, '.siteorigin'), { recursive: true, force: true });
    const pages = join(dir, 'siteorigin/pages');
    const [first] = readdirSync(pages).sort();
    writeFileSync(
      join(pages, first),
      JSON.stringify({ ...JSON.parse(readFileSync(join(pages, first), 'utf8')), schemaVersion: SCHEMA_VERSION + 1 })
    );
    writeFileSync(join(pages, 'aaa-broken.json'), '{ not json');
    const before = snapshotTree(dir);
    const { c } = controller();
    const r = await c.trustAndOpen(dir);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/newer version/);
    expect(workers).toHaveLength(0);
    expect(snapshotTree(dir)).toEqual(before);
  });
});

describe('a project taken over while it is open', () => {
  it('moves the running preview out of the folder at once', async () => {
    const dir = await makeProject();
    const { c } = controller();
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.readOnly).toBeNull();
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    const [live] = workers;
    expect(live.cwd).toBe(dir);
    // Another app unlocks the project and takes it over; this one notices on its next heartbeat.
    lockByAnother(dir);
    const theirs = readFileSync(join(dir, '.siteorigin/lock.json'), 'utf8');
    await c.session!.refreshLock();
    expect(live.posted.at(-1)?.type).toBe('stop');
    await until(() => workers.length === 2 && c.snapshot()?.runtime.state === 'ready', 'the staged preview');
    expect(live.exited).toBe(true);
    const staged = workers[1];
    expect(inside(dir, staged.cwd)).toBe(false);
    expect(inside(stagingRoot(), staged.cwd)).toBe(true);
    await c.close();
    expect(stages()).toEqual([]);
    expect(readFileSync(join(dir, '.siteorigin/lock.json'), 'utf8')).toBe(theirs);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'says an unwritable destination cannot be written, for a folder and a ZIP file',
    async () => {
      const dir = await makeProject();
      const { c } = controller();
      await c.trustAndOpen(dir);
      await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
      const out = temp('out');
      chmodSync(out, 0o555);
      try {
        for (const r of [await c.exportSourceTo(join(out, 'source')), await c.exportSourceTo(join(out, 'source.zip'), 'zip')]) {
          expect(r.ok).toBe(false);
          expect(r.message).toContain('cannot write to');
          expect(r.message).toContain('Choose another location');
        }
      } finally {
        chmodSync(out, 0o755);
      }
    }
  );

  it('calls off an export when the lock changed hands before the heartbeat saw it', async () => {
    const dir = await makeProject();
    const { c } = controller();
    await c.trustAndOpen(dir);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    lockByAnother(dir);
    const theirs = readFileSync(join(dir, '.siteorigin/lock.json'), 'utf8');
    const out = temp('out');
    const r = await c.exportSourceTo(join(out, 'source'));
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/took over/);
    expect(readdirSync(out)).toEqual([]);
    expect(c.session?.readOnly).not.toBeNull();
    expect(readFileSync(join(dir, '.siteorigin/lock.json'), 'utf8')).toBe(theirs);
  });
});

describe('a project another app is editing, as it changes', () => {
  it('follows the other app’s edits into the copy', async () => {
    const dir = await makeProject();
    lockByAnother(dir);
    const { c } = controller();
    await c.trustAndOpen(dir);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    const stage = workers[0].cwd;
    // The other app regenerates a page and its editor variant.
    writeFileSync(join(dir, 'src/routes/+page.svelte'), '<h1>Changed by the other app</h1>');
    await until(
      () => readFileSync(join(stage, 'src/routes/+page.svelte'), 'utf8').includes('Changed by the other app'),
      'the copy to follow'
    );
    expect(workers).toHaveLength(1);
  });

  it('never clears copies around a project kept inside the folder they are made in', async () => {
    const dir = await makeProject(join(stagingRoot(), 'preview-999999-abc'));
    lockByAnother(dir);
    const before = snapshotTree(dir);
    const { c, sent } = controller();
    await c.trustAndOpen(dir);
    await until(() => sent.some(([ch, p]) => ch === 'runtime:status' && (p as { state: string }).state === 'error'), 'the preview error');
    expect(workers).toHaveLength(0);
    await c.close();
    expect(snapshotTree(dir)).toEqual(before);
  });

  it('never makes or clears copies through a data folder that leads into the project', async () => {
    const dir = await makeProject();
    lockByAnother(dir);
    mkdirSync(join(dir, 'inside'));
    writeFileSync(join(dir, 'inside', 'preview-1-keep'), 'mine');
    symlinkSync(join(dir, 'inside'), stagingRoot());
    const before = snapshotTree(dir);
    const { c, sent } = controller();
    await c.trustAndOpen(dir);
    await until(() => sent.some(([ch, p]) => ch === 'runtime:status' && (p as { state: string }).state === 'error'), 'the preview error');
    expect(workers).toHaveLength(0);
    // The explanation survives the next snapshot instead of turning into "paused".
    c.broadcast();
    expect(c.snapshot()?.runtime.state).toBe('error');
    await c.close();
    expect(snapshotTree(dir)).toEqual(before);
  });
});

describe('a takeover at the last moment', () => {
  it('previews from a copy when the lock changed hands just before the preview would start in the folder', async () => {
    const dir = await makeProject();
    const original = ProjectSession.prototype.stillOwner;
    let armed = true;
    // Another app takes the project over after it opened, before the heartbeat could notice.
    ProjectSession.prototype.stillOwner = async function (this: InstanceType<typeof ProjectSession>) {
      if (armed) {
        armed = false;
        lockByAnother(dir);
      }
      return original.call(this);
    };
    try {
      const { c } = controller();
      await c.trustAndOpen(dir);
      await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
      expect(armed).toBe(false);
      expect(workers.length).toBeGreaterThan(0);
      for (const w of workers) expect(inside(dir, w.cwd)).toBe(false);
      expect(c.session?.readOnly?.canUnlock).toBe(true);
    } finally {
      ProjectSession.prototype.stillOwner = original;
    }
  });

  it('stops a live preview that is still starting, at once', async () => {
    const dir = await makeProject();
    env.silent = true;
    const { c } = controller();
    await c.trustAndOpen(dir);
    // Forked while the project opened, and taken over by its start: the open project's own preview, still starting.
    await until(() => workers.length === 1 && c.dev !== null, 'the live worker');
    const [live] = workers;
    expect(live.cwd).toBe(dir);
    env.silent = false;
    lockByAnother(dir);
    await c.session!.refreshLock();
    expect(live.posted.at(-1)?.type).toBe('stop');
    await until(() => workers.length === 2 && c.snapshot()?.runtime.state === 'ready', 'the staged preview');
    expect(inside(dir, workers[1].cwd)).toBe(false);
  });

  it('calls off an export taken over just before it is put in place, keeping the previous ZIP', async () => {
    const dir = await makeProject();
    const { c } = controller();
    await c.trustAndOpen(dir);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    // Owned through the whole snapshot, then taken over as the archive is about to be put in place. The takeover goes
    // in when delivery starts rather than at a count of ownership checks: the export's own checks change as it gains
    // steps, and background work (a history sweep, the opening's icon refresh) checks ownership in the same window.
    const internals = (c as unknown as { exports: { publish: (...args: unknown[]) => Promise<string | null> } }).exports;
    const deliver = internals.publish.bind(internals);
    const delivered: Array<string | null> = [];
    vi.spyOn(internals, 'publish').mockImplementation(async (...args: unknown[]) => {
      lockByAnother(dir);
      const refused = await deliver(...args);
      delivered.push(refused);
      return refused;
    });
    const out = temp('out');
    const zip = join(out, 'source.zip');
    writeFileSync(zip, 'the previous export');
    const r = await c.exportSourceTo(zip, 'zip');
    // Delivery itself called it off: the snapshot finished as the owner's.
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatch(/took over/);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/took over/);
    expect(readFileSync(zip, 'utf8')).toBe('the previous export');
    expect(readdirSync(out)).toEqual(['source.zip']);
  });
});

describe('reinstalling the website tools', () => {
  it('reports a removal that fails instead of staying on "Reinstalling"', async () => {
    const dir = await makeProject();
    const { c } = controller();
    await c.trustAndOpen(dir);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    const restore = denyAccess(join(dir, 'node_modules/@sveltejs'), 'delete');
    try {
      await c.repairDependencies();
    } finally {
      restore();
    }
    expect(c.snapshot()?.runtime.state).toBe('error');
  });
});

describe('closing', () => {
  it('waits for a copy still being made, and leaves none behind', async () => {
    const dir = await makeProject();
    lockByAnother(dir);
    const before = snapshotTree(dir);
    const { c } = controller();
    await c.trustAndOpen(dir);
    await c.close();
    expect(stages()).toEqual([]);
    expect(workers.every((w) => w.exited)).toBe(true);
    expect(snapshotTree(dir)).toEqual(before);
  });

  it('is joined by a second close, which waits for the preview copy to go', async () => {
    const dir = await makeProject();
    lockByAnother(dir);
    const { c } = controller();
    await c.trustAndOpen(dir);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    const first = c.close();
    expect(c.isClosing).toBe(true);
    await c.close();
    expect(stages()).toEqual([]);
    await first;
    expect(c.isClosing).toBe(false);
  });
});

describe('a cloud drive’s conflict copies of what the app generates (#3438)', () => {
  /** Copies of the project's generated folders and files, and of the author's own, as iCloud leaves them. */
  function makeCopies(dir: string) {
    const write = (rel: string) => {
      mkdirSync(join(dir, rel, '..'), { recursive: true });
      writeFileSync(join(dir, rel), rel);
    };
    const generated = [
      'node_modules 2/vite/package.json',
      'node_modules 3/x.js',
      '.svelte-kit 2/x.js',
      'build 2/index.html',
      '.siteorigin/cache 2/deps.json',
      '.siteorigin/lock 2.json',
      '.siteorigin/lock 3.json'
    ];
    // The originals beside them that the project lacks so far: a drive copies only what is there.
    write('build/index.html');
    const own = [
      'siteorigin 2/site.json',
      'src 2/routes/+page.svelte',
      'static 2/a.txt',
      'package 2.json',
      '.git 2/HEAD',
      '.siteorigin/history 2/history.json'
    ];
    for (const rel of [...generated, ...own]) write(rel);
    return {
      generated: generated.map((rel) =>
        rel
          .split('/')
          .slice(0, rel.startsWith('.siteorigin/') ? 2 : 1)
          .join('/')
      ),
      own
    };
  }

  it('removes them once the preview of a project open for editing has started, and keeps the author’s', async () => {
    const dir = await makeProject();
    const { generated, own } = makeCopies(dir);
    for (const rel of generated) expect(existsSync(join(dir, rel)), rel).toBe(true);
    // A preview still starting: nothing is removed while it does.
    env.silent = true;
    const { c } = controller();
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.readOnly).toBeNull();
    await until(() => workers.length === 1, 'the preview to start');
    await new Promise((r) => setTimeout(r, 300));
    for (const rel of generated) expect(existsSync(join(dir, rel)), rel).toBe(true);
    workers[0].emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
    await until(() => generated.every((rel) => !existsSync(join(dir, rel))), 'the copies to go');
    expect(c.snapshot()?.runtime.state).toBe('ready');
    for (const rel of own) expect(readFileSync(join(dir, rel), 'utf8'), rel).toBe(rel);
    for (const rel of [
      'node_modules/@sveltejs/kit/package.json',
      'build/index.html',
      '.siteorigin/cache/deps.json',
      '.siteorigin/lock.json'
    ])
      expect(existsSync(join(dir, rel)), rel).toBe(true);
  }, 60_000);

  it('leaves every one of them in a project another app is editing', async () => {
    const dir = await makeProject();
    lockByAnother(dir);
    const { generated } = makeCopies(dir);
    for (const rel of generated) expect(existsSync(join(dir, rel)), rel).toBe(true);
    const before = snapshotTree(dir);
    const { c } = controller();
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.readOnly?.canUnlock).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    // Past when an editable open's removal is under way.
    await new Promise((r) => setTimeout(r, 300));
    await c.close();
    expect(snapshotTree(dir)).toEqual(before);
  }, 60_000);
});

describe('a project whose History can’t be gone on from just now (#6424, #6532)', () => {
  /** A project whose History's file holds `text`, and whose documents were last recorded after a list at revision 40. */
  async function withList(text: string) {
    const dir = await makeProject();
    const local = join(dir, '.siteorigin');
    mkdirSync(join(local, 'history'), { recursive: true });
    const record = { revision: 40, listed: 40, awaited: null, removed: null, came: {}, applied: [], cli: null, docs: {} };
    writeFileSync(join(local, 'saved-documents.json'), JSON.stringify(record));
    writeFileSync(join(local, 'history', 'history.json'), text);
    return { dir, list: join(local, 'history', 'history.json') };
  }
  const listAt = (revision: number) => JSON.stringify({ schemaVersion: SCHEMA_VERSION, entries: [], cursor: 0, revision });

  it.each([
    ['emptied', '', HISTORY_UNREADABLE],
    ['an earlier list', listAt(12), HISTORY_BEHIND]
  ])(
    'opens read-only (%s), leaves its files as they were, and opens for editing once the list is back',
    async (_how, text, reason) => {
      const { dir, list } = await withList(text);
      const before = snapshotTree(dir);
      const { c } = controller();
      expect((await c.trustAndOpen(dir)).ok).toBe(true);
      expect(c.session?.readOnly).toEqual({ reason, preview: reason, canUnlock: false, lockToken: undefined });
      expect(c.snapshot()?.runtime).toMatchObject({ state: 'unavailable', message: reason });
      // Learnt only under the lock, so the project's own folder is written to and its lock let go again.
      expect(snapshotTree(dir)).toEqual({ ...before, '.siteorigin': expect.objectContaining({ kind: 'dir' }) });
      writeFileSync(list, listAt(40));
      expect((await c.trustAndOpen(dir)).ok).toBe(true);
      expect(c.session?.readOnly).toBeNull();
    },
    60_000
  );

  it('never says the project is open when a damaged document stops it opening at all', async () => {
    const { dir } = await withList('');
    writeFileSync(join(dir, 'siteorigin', 'site.json'), '{');
    const { c } = controller();
    const opened = await c.trustAndOpen(dir);
    expect(opened).toMatchObject({ ok: false, damaged: { dir } });
    expect((opened as { message: string }).message).not.toContain('read-only');
    expect(c.session).toBeNull();
  }, 60_000);
});
