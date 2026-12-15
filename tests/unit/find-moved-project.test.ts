/**
 * A moved project found from its missing Recent projects entry (#217): Find folder… opens the chosen project through
 * the ordinary open and trust flow, and once it has opened the missing entry gives way to it, in the saved list that a
 * restart reads. A cancel, another project of the same name, or an opening that is not listed keeps the entry.
 */
import { EventEmitter } from 'node:events';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenDialogOptions, OpenDialogReturnValue } from 'electron';

/** A stand-in for Electron's utility process that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    // The preview holds a save's hot updates when asked (runtime/manager.ts hold), as the real one does, so no save waits
    // out HOLD_ACK_MS.
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

/** What the folder picker answers next, in order (a cancel once none are left), and what each picker was asked. */
const env = vi.hoisted(() => ({ userData: '', picks: [] as OpenDialogReturnValue[], asked: [] as OpenDialogOptions[] }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showOpenDialog: async (_win: unknown, opts: OpenDialogOptions) => {
      env.asked.push(opts);
      return env.picks.shift() ?? { canceled: true, filePaths: [] };
    }
  },
  utilityProcess: { fork: () => new FakeWorker() }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { sha } = await import('../../src/main/project/fsutil');
const { SCHEMA_VERSION } = await import('@shared/types');
const { hashConfig } = await import('../../src/main/controller/shared');
const settings = await import('../../src/main/settings');
const { KeptDraftStore } = await import('../../src/main/kept-drafts');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-find-${name}-`)));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  env.userData = temp('userdata');
  env.picks = [];
  env.asked = [];
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function makeProject(parent: string, folder: string, name: string): Promise<string> {
  const dir = join(parent, folder);
  mkdirSync(dir, { recursive: true });
  const created = await ProjectSession.create(dir, createStarterState('blank', name, false));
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

function controller() {
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  return c;
}

/** The next folder picker chooses `dir`. */
const pick = (dir: string) => env.picks.push({ canceled: false, filePaths: [dir] });
const projectId = (dir: string) => JSON.parse(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8')).projectId as string;
/** This test's entries (the settings stay loaded between tests), as the Welcome screen gets them. */
const listed = async (...roots: string[]) => (await settings.recents()).filter((r) => roots.some((root) => r.dir.startsWith(root)));
/** The list as saved, which is what the next start of the app reads. */
const saved = (...roots: string[]) =>
  (
    JSON.parse(readFileSync(join(env.userData, 'settings.json'), 'utf8')) as {
      recents: Array<{ dir: string; name: string; projectId?: string }>;
    }
  ).recents.filter((r) => roots.some((root) => r.dir.startsWith(root)));

/**
 * Mill Road opened once in its client folder, then closed and moved to delivered work while the app was not looking,
 * into a folder called `folder`.
 */
async function movedMillRoad(folder = 'mill-road') {
  const root = temp('work');
  const old = await makeProject(join(root, 'clients'), 'mill-road', 'Mill Road');
  const c = controller();
  expect((await c.trustAndOpen(old)).ok).toBe(true);
  await c.close();
  mkdirSync(join(root, 'delivered'));
  const moved = join(root, 'delivered', folder);
  renameSync(old, moved);
  return { root, old, moved, c };
}

describe('finding a moved project from its missing recent entry (#217)', () => {
  it('lists each project with its own ID, through a rename of its site, and a duplicate with the copy’s', async () => {
    const root = temp('work');
    const dir = await makeProject(root, 'mill-road', 'Mill Road');
    const c = controller();
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Mill Road Bakery' }] }, { label: 'Rename site' })).ok).toBe(true);
    const dup = await c.duplicate({ mode: 'copy', name: 'Mill Road Copy', parentDir: root, opening: c.openingKey! });
    expect(dup).toMatchObject({ ok: true, dir: join(root, 'mill-road-copy') });
    await c.close();
    const copy = join(root, 'mill-road-copy');
    expect(projectId(copy)).not.toBe(projectId(dir));
    expect(saved(root)).toEqual([
      expect.objectContaining({ dir: copy, name: 'Mill Road Copy', projectId: projectId(copy) }),
      expect.objectContaining({ dir, name: 'Mill Road Bakery', projectId: projectId(dir) })
    ]);
  });

  it('replaces the missing entry with the moved folder once it has opened, even when the moved folder is listed already, and keeps it so after a restart', async () => {
    const { root, old, moved, c } = await movedMillRoad();
    expect(await listed(root)).toEqual([expect.objectContaining({ dir: old, name: 'Mill Road', missing: true })]);

    // The report: Open project on the moved folder lists it beside the missing entry, which stays.
    expect((await c.open(moved)).needsTrust).toEqual({ dir: moved, name: 'Mill Road', reason: 'new', summary: expect.any(Object) });
    expect((await c.trustAndOpen(moved)).ok).toBe(true);
    await c.close();
    expect((await listed(root)).map((r) => [r.dir, r.missing])).toEqual([
      [moved, false],
      [old, true]
    ]);

    // Find folder… on the missing entry, choosing the moved folder: it opens, and the list has Mill Road once.
    pick(moved);
    expect(await c.open(undefined, { folder: true, replaces: old })).toEqual({ ok: true });
    expect(c.session?.dir).toBe(moved);
    expect((await listed(root)).map((r) => [r.dir, r.missing])).toEqual([[moved, false]]);
    expect(saved(root).map((r) => r.dir)).toEqual([moved]);

    // A restart reads the same list back.
    vi.resetModules();
    const fresh = await import('../../src/main/settings');
    expect((await fresh.recents()).filter((r) => r.dir.startsWith(root)).map((r) => [r.dir, r.name, r.missing])).toEqual([
      [moved, 'Mill Road', false]
    ]);
  });

  it('keeps the missing entry when the picker or the trust prompt is cancelled, and replaces it once trusted, whatever the folder is now called', async () => {
    const { root, old, moved, c } = await movedMillRoad('mill-road-2026');
    // The picker cancelled. It asked for a folder, naming the project, on every platform.
    expect(await c.open(undefined, { folder: true, replaces: old })).toEqual({ ok: false });
    expect(env.asked).toEqual([
      expect.objectContaining({ title: 'Find Mill Road', message: 'Choose the folder Mill Road is in now.', properties: ['openDirectory'] })
    ]);
    expect((await listed(root)).map((r) => r.dir)).toEqual([old]);
    // A ZIP file would unpack a new copy: it is refused before anything is read or made.
    const zip = join(root, 'mill-road-backup.zip');
    writeFileSync(zip, 'not read');
    const refused = await c.open(zip, { replaces: old });
    expect(refused).toEqual({ ok: false, message: expect.stringContaining('ZIP file') });
    expect((await listed(root)).map((r) => r.dir)).toEqual([old]);
    // The moved folder is not trusted at its new place: the open stops at the trust prompt, and Cancel ends it there.
    pick(moved);
    expect(await c.open(undefined, { folder: true, replaces: old })).toEqual({
      ok: false,
      needsTrust: { dir: moved, name: 'Mill Road', reason: 'new', summary: expect.any(Object), projectId: projectId(moved) }
    });
    expect((await listed(root)).map((r) => r.dir)).toEqual([old]);
    // Trust and open, asked for the same entry: the moved folder takes its place.
    expect(await c.trustAndOpen(moved, { replaces: old })).toEqual({ ok: true });
    expect((await listed(root)).map((r) => [r.dir, r.missing])).toEqual([[moved, false]]);
    expect(saved(root).map((r) => r.dir)).toEqual([moved]);
  });

  it('says another project of the same name, in a folder of the same name, is not the one looked for, and opens nothing until asked to (#6371)', async () => {
    const { root, old, moved, c } = await movedMillRoad();
    const other = await makeProject(join(root, 'another-client'), 'mill-road', 'Mill Road');
    expect(projectId(other)).not.toBe(projectId(moved));
    const different = {
      ok: false,
      message: `The project in "${other}" is not the Mill Road you were looking for, so it was not opened.`,
      different: { dir: other, name: 'Mill Road', projectId: projectId(other), looking: { dir: old, name: 'Mill Road', here: false } }
    };
    // Before it is trusted, and once it is: the report's other project had been opened before.
    pick(other);
    expect(await c.open(undefined, { folder: true, replaces: old })).toEqual(different);
    expect(c.session).toBeFalsy();
    expect((await c.trustAndOpen(other)).ok).toBe(true);
    await c.close();
    const before = saved(root);
    pick(other);
    expect(await c.open(undefined, { folder: true, replaces: old })).toEqual(different);
    expect(c.session).toBeFalsy();
    expect(saved(root)).toEqual(before);

    // Agreed to for one project, it is asked again for any other in that folder.
    expect(await c.open(other, { replaces: old, separately: projectId(moved) + 'x' })).toEqual(different);
    expect(c.session).toBeFalsy();
    // Looking again finds the moved folder.
    pick(moved);
    expect((await c.open(undefined, { folder: true, replaces: old })).needsTrust?.dir).toBe(moved);

    // Opened all the same, it is listed beside the entry it was not.
    expect(await c.open(other, { replaces: old, separately: projectId(other) })).toEqual({ ok: true });
    expect(c.session?.dir).toBe(other);
    expect((await listed(root)).map((r) => [r.dir, r.missing])).toEqual([
      [other, false],
      [old, true]
    ]);
  });

  it('asks before opening a project with another name too, but not for an entry listed without an ID', async () => {
    const { root, old, c } = await movedMillRoad();
    const other = await makeProject(join(root, 'another-client'), 'harbour-lane', 'Harbour Lane');
    expect((await c.open(other, { replaces: old })).different).toMatchObject({ name: 'Harbour Lane', looking: { name: 'Mill Road' } });
    // A damaged ID is no proof of another project: opening goes on to say what is wrong with it.
    const file = join(other, 'siteorigin.project.json');
    const whole = readFileSync(file, 'utf8');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(whole), projectId: ' ' }));
    expect((await c.open(other, { replaces: old })).different).toBeUndefined();
    writeFileSync(file, whole);
    // Nothing tells whether it is the one looked for: it goes on to trust, as before.
    const entry = (await settings.loadSettings()).recents.find((r) => r.dir === old)!;
    delete entry.projectId;
    expect((await c.open(other, { replaces: old })).needsTrust?.dir).toBe(other);
  });

  it('says when the other project is in the missing one’s old folder, or reached through it, and opens it there', async () => {
    const { root, old, c } = await movedMillRoad();
    const other = await makeProject(join(root, 'another-client'), 'mill-road', 'Mill Road');
    expect((await c.trustAndOpen(other)).ok).toBe(true);
    await c.close();
    symlinkSync(other, old, 'dir');
    expect((await c.open(other, { replaces: old })).different?.looking.here).toBe(true);
    const asked = { replaces: old, separately: projectId(other) };
    expect(await c.open(other, asked)).toEqual({ ok: true });
    expect((await listed(root)).map((r) => r.dir)).toEqual([other]);
  });

  it('trusts only the setup files the prompt was shown for, and asks again for changed ones (#6371)', async () => {
    const { old, moved, c } = await movedMillRoad();
    const asked = { replaces: old, projectId: (await c.open(moved, { replaces: old })).needsTrust?.projectId };
    writeFileSync(join(moved, 'vite.config.js'), 'export default { plugins: [] };');
    expect(await c.trustAndOpen(moved, asked)).toEqual({ ok: false, message: expect.stringContaining('setup files') });
    expect(c.session).toBeFalsy();
    expect((await c.open(moved, { replaces: old })).needsTrust?.dir).toBe(moved);
    expect(await c.trustAndOpen(moved, asked)).toEqual({ ok: true });
  });

  it('does not trust a folder the one asked about has become a link to', async () => {
    const { root, moved, c } = await movedMillRoad();
    const other = await makeProject(join(root, 'another-client'), 'mill-road', 'Mill Road');
    expect((await c.open(moved)).needsTrust?.dir).toBe(moved);
    renameSync(moved, join(root, 'aside'));
    symlinkSync(other, moved, 'dir');
    expect(await c.trustAndOpen(moved)).toEqual({ ok: false, message: expect.stringContaining('setup files') });
    expect((await c.open(other)).needsTrust?.dir).toBe(other);
  });

  it('tells setup files apart whatever they hold, and a missing one from an empty one', () => {
    const none = {
      'package.json': null,
      'package-lock.json': null,
      'vite.config.js': null,
      'vite.config.ts': null,
      'svelte.config.js': null
    };
    const hashes = [
      none,
      { ...none, 'package.json': '' },
      { ...none, 'vite.config.js': 'a\n--\nb' },
      { ...none, 'vite.config.js': 'a', 'vite.config.ts': 'b\n--\n' }
    ].map(hashConfig);
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it('neither trusts nor opens another project put in the folder while the trust prompt is up (#6371)', async () => {
    const { root, old, moved, c } = await movedMillRoad();
    const id = (await c.open(moved, { replaces: old })).needsTrust?.projectId;
    expect(id).toBe(projectId(moved));
    const other = await makeProject(join(root, 'another-client'), 'mill-road', 'Mill Road');
    renameSync(moved, join(root, 'aside'));
    renameSync(other, moved);
    expect(await c.trustAndOpen(moved, { replaces: old, projectId: id })).toEqual({
      ok: false,
      message: expect.stringContaining('was replaced by another one')
    });
    expect(c.session).toBeFalsy();
    expect((await c.open(moved)).needsTrust?.dir).toBe(moved);
    expect((await listed(root)).map((r) => r.dir)).toEqual([old]);
  });

  it('keeps the missing entry when the other project chosen for it is trusted and opened', async () => {
    const { root, old, c } = await movedMillRoad();
    const other = await makeProject(join(root, 'another-client'), 'mill-road', 'Mill Road');
    const asked = await c.open(other, { replaces: old, separately: projectId(other) });
    expect(asked.needsTrust?.dir).toBe(other);
    expect(await c.trustAndOpen(other, { replaces: old })).toEqual({ ok: true });
    expect(c.session?.dir).toBe(other);
    expect((await listed(root)).map((r) => [r.dir, r.missing])).toEqual([
      [other, false],
      [old, true]
    ]);
    expect(saved(root).map((r) => r.dir)).toEqual([other, old]);
  });

  it('keeps the entry when its own folder is back, and when the project found opens read-only', async () => {
    // A copy made in Finder shares its original's ID; the original's folder is still there, so its entry stays.
    const root = temp('work');
    const original = await makeProject(join(root, 'clients'), 'mill-road', 'Mill Road');
    const c = controller();
    expect((await c.trustAndOpen(original)).ok).toBe(true);
    await c.close();
    const copy = join(root, 'delivered', 'mill-road');
    mkdirSync(join(root, 'delivered'));
    cpSync(original, copy, { recursive: true, verbatimSymlinks: true });
    expect(await c.trustAndOpen(copy, { replaces: original })).toEqual({ ok: true });
    await c.close();
    expect((await listed(root)).map((r) => r.dir).sort()).toEqual([copy, original].sort());

    // The moved folder is in a newer format: it is refused, and the missing entry stays.
    rmSync(original, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(copy, 'siteorigin.project.json'), 'utf8'));
    rmSync(join(copy, 'siteorigin.project.json'));
    const moved = join(root, 'moved', 'mill-road');
    mkdirSync(join(root, 'moved'));
    renameSync(copy, moved);
    writeFileSync(join(moved, 'siteorigin.project.json'), JSON.stringify({ ...manifest, schemaVersion: SCHEMA_VERSION + 1 }));
    expect(await c.trustAndOpen(moved, { replaces: original })).toMatchObject({
      ok: false,
      message: expect.stringContaining('from a newer version of SiteOrigin Studio')
    });
    expect(c.session).toBeFalsy();
    expect((await listed(root)).map((r) => [r.dir, r.missing])).toEqual([
      [copy, true],
      [original, true]
    ]);
  });

  it('keeps a pinned missing entry when another copy of the project, listed on its own, is chosen for it (#1541)', async () => {
    // Two working copies of one project (an editable ZIP opened twice keeps its ID), each listed by its folder.
    const root = temp('work');
    const source = await makeProject(join(root, 'clients'), 'mill-road', 'Mill Road');
    const staging = join(root, 'staging', 'mill-road');
    mkdirSync(join(root, 'staging'));
    cpSync(source, staging, { recursive: true, verbatimSymlinks: true });
    expect(projectId(staging)).toBe(projectId(source));
    const c = controller();
    expect((await c.trustAndOpen(source)).ok).toBe(true);
    await c.close();
    expect((await c.trustAndOpen(staging)).ok).toBe(true);
    await c.close();
    expect(await settings.pinRecent(source, true)).toBe(true);

    // The source's folder is moved away, and Find folder… on its entry chooses the staging copy.
    renameSync(source, join(root, 'elsewhere'));
    pick(staging);
    expect(await c.open(undefined, { folder: true, replaces: source })).toEqual({ ok: true });
    expect(c.session?.dir).toBe(staging);
    await c.close();
    expect((await listed(root)).map((r) => [r.dir, r.missing, r.pinned === true])).toEqual([
      [staging, false, false],
      [source, true, true]
    ]);
    expect(saved(root).map((r) => r.dir)).toEqual([staging, source]);
    // Each folder's identity is kept in the settings, and never handed to the Welcome screen.
    expect(saved(root).every((r) => typeof (r as { folderId?: unknown }).folderId === 'string')).toBe(true);
    expect((await listed(root)).some((r) => 'folderId' in r)).toBe(false);

    // The source's own folder, found for its entry, takes it over with its pin.
    pick(join(root, 'elsewhere'));
    const found = await c.open(undefined, { folder: true, replaces: source });
    expect(found.needsTrust?.dir).toBe(join(root, 'elsewhere'));
    expect(await c.trustAndOpen(join(root, 'elsewhere'), { replaces: source })).toEqual({ ok: true });
    expect((await listed(root)).map((r) => [r.dir, r.missing, r.pinned === true])).toEqual([
      [join(root, 'elsewhere'), false, true],
      [staging, false, false]
    ]);
  });
});

describe('the recent entry a found project replaces', () => {
  const at = (dir: string, name: string, projectId?: string) => ({
    dir,
    name,
    openedAt: '2026-01-01T00:00:00.000Z',
    ...(projectId ? { projectId } : {})
  });

  it('keeps an entry listed before IDs were kept, or with an ID that is not one, until it is removed', async () => {
    const root = temp('legacy');
    const gone = join(root, 'clients', 'mill-road');
    const odd = join(root, 'odd', 'mill-road');
    const empty = join(root, 'empty', 'mill-road');
    // A settings file from before IDs were kept, and hand-edited rows. A project's folder is named after it, so two
    // Mill Roads sit in two mill-road folders: nothing tells these apart from another project of that name.
    writeFileSync(
      join(env.userData, 'settings.json'),
      JSON.stringify({
        recents: [at(gone, 'Mill Road'), { ...at(odd, 'Mill Road'), projectId: 42 }, { ...at(empty, 'Mill Road'), projectId: '' }]
      })
    );
    vi.resetModules();
    const fresh = await import('../../src/main/settings');
    const mine = async () => (await fresh.recents()).filter((r) => r.dir.startsWith(root)).map((r) => r.dir);
    expect(await mine()).toEqual([gone, odd, empty]);
    const moved = join(root, 'delivered', 'mill-road');
    for (const replaces of [gone, odd, empty]) await fresh.addRecent(moved, 'Mill Road', 'pmill', replaces);
    expect(await mine()).toEqual([moved, gone, odd, empty]);
    expect(saved(root).find((r) => r.dir === moved)?.projectId).toBe('pmill');
    await fresh.removeRecent(gone);
    expect(await mine()).toEqual([moved, odd, empty]);
  });

  it('keeps the entry of a folder that cannot be looked into, which is not known to be gone', async (ctx) => {
    const root = temp('locked');
    const s = await settings.loadSettings();
    const parent = join(root, 'clients');
    const original = join(parent, 'mill-road');
    mkdirSync(original, { recursive: true });
    writeFileSync(join(original, 'siteorigin.project.json'), '{}');
    s.recents = [at(original, 'Mill Road', 'pmill')];
    const copy = join(root, 'copy', 'mill-road');
    chmodSync(parent, 0o000);
    try {
      // Only where the folder really cannot be looked into (not for an administrator, nor on Windows).
      let blocked = false;
      try {
        statSync(join(original, 'siteorigin.project.json'));
      } catch (e) {
        blocked = (e as NodeJS.ErrnoException).code === 'EACCES' || (e as NodeJS.ErrnoException).code === 'EPERM';
      }
      if (!blocked) return ctx.skip();
      await settings.addRecent(copy, 'Mill Road', 'pmill', original);
    } finally {
      chmodSync(parent, 0o755);
    }
    expect(s.recents.map((r) => r.dir)).toEqual([copy, original]);
    // Known to be gone, the same project takes its place.
    rmSync(original, { recursive: true });
    await settings.addRecent(join(root, 'found', 'mill-road'), 'Mill Road', 'pmill', original);
    expect(s.recents.map((r) => r.dir)).toEqual([join(root, 'found', 'mill-road'), copy]);
  });

  it('takes a folder whose place is now a file to be gone', async () => {
    const root = temp('file');
    const s = await settings.loadSettings();
    // The old folder's parent is a file now: the manifest's path cannot exist.
    writeFileSync(join(root, 'clients'), 'a file');
    const gone = join(root, 'clients', 'mill-road');
    s.recents = [at(gone, 'Mill Road', 'pmill')];
    await settings.addRecent(join(root, 'found', 'mill-road'), 'Mill Road', 'pmill', gone);
    expect(s.recents.map((r) => r.dir)).toEqual([join(root, 'found', 'mill-road')]);
  });

  it('is never pushed off a full list by another project opened for it', async () => {
    const root = temp('full');
    const s = await settings.loadSettings();
    const gone = join(root, 'gone', 'mill-road');
    s.recents = [...Array.from({ length: 19 }, (_, i) => at(join(root, `p${i}`), `P${i}`, `id${i}`)), at(gone, 'Mill Road', 'pmill')];
    await settings.addRecent(join(root, 'other', 'mill-road'), 'Mill Road', 'pother', gone);
    const list = s.recents.map((r) => r.dir);
    expect(list).toHaveLength(20);
    expect(list[0]).toBe(join(root, 'other', 'mill-road'));
    expect(list[19]).toBe(gone);
    expect(list).not.toContain(join(root, 'p18'));
    // Any other opening drops the oldest as before.
    await settings.addRecent(join(root, 'new'), 'New', 'pnew');
    expect(s.recents).toHaveLength(20);
    expect(s.recents.at(-1)?.dir).toBe(join(root, 'p17'));
  });
});

describe('the automatic backups of a project found moved (#6364)', () => {
  /** The records of this computer's automatic backups, by project ID and folder, as the next start of the app reads them. */
  const backupRecords = () =>
    JSON.parse(readFileSync(join(env.userData, 'project-backups.json'), 'utf8')).projects as Record<string, { folder: string | null }>;
  /** Until the open project's snapshot says it is backed up automatically, or a few seconds have passed. */
  async function backedUpTo(c: InstanceType<typeof Controller>) {
    for (let i = 0; i < 300 && !c.snapshot()?.backup?.automatic; i++) await new Promise((r) => setTimeout(r, 10));
    return c.snapshot()?.backup?.automatic?.folder ?? null;
  }

  it('are not taken by a found folder whose identity on its disk was never known, or can’t be read', async () => {
    const root = temp('noid');
    const gone = join(root, 'clients', 'mill-road');
    const found = await makeProject(join(root, 'delivered'), 'mill-road', 'Mill Road');
    const id = projectId(found);
    const s = await settings.loadSettings();
    // Listed where no identity was recorded (a file system with no file IDs to give).
    s.recents = [{ dir: gone, name: 'Mill Road', openedAt: '2026-01-01T00:00:00.000Z', projectId: id }];
    expect(await settings.movedFrom(found, id, gone)).toBeUndefined();
    // With the identity it was listed with, the same folder is found moved; another project, or its own place, is not.
    s.recents = [{ ...s.recents[0]!, folderId: `${statSync(found, { bigint: true }).dev}:${statSync(found, { bigint: true }).ino}` }];
    expect(await settings.movedFrom(found, id, gone)).toBe(gone);
    expect(await settings.movedFrom(found, 'pother', gone)).toBeUndefined();
    mkdirSync(join(root, 'clients'));
    cpSync(found, gone, { recursive: true });
    expect(await settings.movedFrom(found, id, gone)).toBeUndefined();
  });

  /** Mill Road with backups set up to a folder of their own, closed and moved while the app was not looking. */
  async function movedWithBackups(how: 'move' | 'copy') {
    const root = temp('backed');
    const old = await makeProject(join(root, 'clients'), 'mill-road', 'Mill Road');
    const folder = temp('backups');
    const c = controller();
    expect((await c.trustAndOpen(old)).ok).toBe(true);
    pick(folder);
    expect(await c.chooseBackupFolder(c.openingKey)).toEqual({ ok: true });
    expect(await backedUpTo(c)).toBe(folder);
    // A schedule of its own, not the defaults a new record would have.
    expect(await c.setBackupSchedule(c.openingKey, 6, 3)).toEqual({ ok: true });
    await c.close();
    mkdirSync(join(root, 'delivered'));
    const found = join(root, 'delivered', 'mill-road');
    if (how === 'move') renameSync(old, found);
    else {
      // Another working copy of it (an editable ZIP opened again), its first folder gone since.
      cpSync(old, found, { recursive: true });
      rmSync(old, { recursive: true, force: true });
    }
    return { old, found, folder, c, id: projectId(found) };
  }

  it('go on from the folder it was moved to, found from its missing entry, as the next start of the app reads them', async () => {
    const { old, found, folder, c, id } = await movedWithBackups('move');
    // Find folder… on its missing entry, then the trust prompt confirmed.
    pick(found);
    expect((await c.open(undefined, { folder: true, replaces: old })).needsTrust).toMatchObject({ dir: found });
    expect(await c.trustAndOpen(found, { replaces: old })).toEqual({ ok: true });
    expect(c.session?.dir).toBe(found);
    expect(await backedUpTo(c)).toBe(folder);
    expect(c.snapshot()?.backup?.automatic).toMatchObject({ intervalHours: 6, keep: 3 });
    // Kept by the folder it is in now, and by that alone: a folder at the old place again has none of its own.
    expect(Object.keys(backupRecords()).filter((k) => k.startsWith(`${id}\n`))).toEqual([`${id}\n${found}`]);
    expect(backupRecords()[`${id}\n${found}`]).toMatchObject({ folder, intervalHours: 6, keep: 3 });
  });

  it('are not taken by another copy of the project found for the missing entry', async () => {
    const { old, found, folder, c, id } = await movedWithBackups('copy');
    // Find folder… on its missing entry, then the trust prompt confirmed.
    pick(found);
    expect((await c.open(undefined, { folder: true, replaces: old })).needsTrust).toMatchObject({ dir: found });
    expect(await c.trustAndOpen(found, { replaces: old })).toEqual({ ok: true });
    expect(c.session?.dir).toBe(found);
    // The entry gives way to it, as a found folder does, but the backups stay the original's.
    expect((await listed(found)).map((r) => r.dir)).toEqual([found]);
    // Its backups are read for the opening once it has opened: none of its own.
    for (let i = 0; i < 300 && (!c.snapshot()?.backup || c.snapshot()!.backup!.checking); i++) await new Promise((r) => setTimeout(r, 10));
    expect(c.snapshot()?.backup?.automatic).toBeNull();
    expect(Object.keys(backupRecords()).filter((k) => k.startsWith(`${id}\n`))).toEqual([`${id}\n${old}`]);
    expect(backupRecords()[`${id}\n${old}`]?.folder).toBe(folder);
  });
});

describe('the kept drafts of a project found moved (#6531)', () => {
  /** The app's store of kept drafts as it starts again (nothing of it in memory), on its data folder. */
  const store = () => new KeptDraftStore(join(env.userData, 'kept-drafts'));
  /** A controller of an app started again, keeping its drafts in `s`. */
  const restarted = (s = store()) => {
    const c = controller();
    c.keptDrafts = s;
    return c;
  };
  const heading = 'Reef trip 578 — 日本語 🌊';
  const draft = { id: 'home-heading', kind: 'canvas-text', seq: 3, at: Date.now(), data: { text: heading } };
  const offered = async (c: InstanceType<typeof Controller>) =>
    (await c.keptDraftsOf(c.openingKey)).map((d) => (d.data as { text: string }).text);

  /** Mill Road with a heading typed and kept, never saved: the app stopped, and its folder moved or copied meanwhile. */
  async function keptThenMoved(how: 'move' | 'copy', same?: InstanceType<typeof KeptDraftStore>) {
    const root = temp('kept');
    const old = await makeProject(join(root, 'clients'), 'mill-road', 'Mill Road');
    const c = restarted(same);
    expect((await c.trustAndOpen(old)).ok).toBe(true);
    expect(await c.keepDraft(c.openingKey, draft)).toBe(true);
    await c.close();
    mkdirSync(join(root, 'delivered'));
    const found = join(root, 'delivered', 'mill-road');
    if (how === 'move') renameSync(old, found);
    else {
      cpSync(old, found, { recursive: true });
      rmSync(old, { recursive: true, force: true });
    }
    return { old, found, id: projectId(found) };
  }

  it('are offered in the folder it was found in, through a restart there, and back in its old place when it is moved back', async () => {
    const { old, found } = await keptThenMoved('move');
    const c = restarted();
    expect(await c.trustAndOpen(found, { replaces: old })).toEqual({ ok: true });
    expect(c.session?.dir).toBe(found);
    expect(await offered(c)).toEqual([heading]);
    await c.close();
    // Started again at the new place: still offered there.
    const again = restarted();
    expect((await again.trustAndOpen(found)).ok).toBe(true);
    expect(await offered(again)).toEqual([heading]);
    await again.close();
    // Moved back to the exact old path and found again from its missing entry.
    renameSync(found, old);
    const back = restarted();
    expect(await back.trustAndOpen(old, { replaces: found })).toEqual({ ok: true });
    expect(back.session?.dir).toBe(old);
    expect(await offered(back)).toEqual([heading]);
  });

  it('follow it within the same run of the app, the old folder’s drafts already read', async () => {
    const same = store();
    const { old, found } = await keptThenMoved('move', same);
    const c = restarted(same);
    expect(await c.trustAndOpen(found, { replaces: old })).toEqual({ ok: true });
    expect(await offered(c)).toEqual([heading]);
    // Nothing is left under the folder it moved from.
    expect(await same.list({ dir: old, projectId: projectId(found) })).toEqual([]);
  });

  it('go back to the folder it moved from when the opening gives way to the project open now, the found folder’s own staying', async () => {
    const { old, found, id } = await keptThenMoved('move');
    const s = store();
    // The found folder's own draft, from an earlier opening there.
    expect(await s.put({ dir: found, projectId: id }, { ...draft, id: 'intro', data: { text: 'Its own' } })).toBe(true);
    const c = restarted(s);
    const other = await makeProject(temp('other'), 'other', 'Other');
    expect((await c.trustAndOpen(other)).ok).toBe(true);
    // The author keeps editing the project open now.
    c.beforeLeave = async () => false;
    expect((await c.trustAndOpen(found, { replaces: old })).ok).toBe(false);
    expect(c.session?.dir).toBe(other);
    const texts = async (dir: string) => (await store().list({ dir, projectId: id })).map((d) => (d.data as { text: string }).text);
    expect(await texts(old)).toEqual([heading]);
    expect(await texts(found)).toEqual(['Its own']);
    // The missing entry stays, and Find folder… moves them when the opening goes ahead.
    c.beforeLeave = null;
    expect(await c.trustAndOpen(found, { replaces: old })).toEqual({ ok: true });
    expect((await offered(c)).sort()).toEqual(['Its own', heading].sort());
  });

  it('are not offered in another copy of the project found for the missing entry, and stay the original’s', async () => {
    const { old, found, id } = await keptThenMoved('copy');
    const c = restarted();
    expect(await c.trustAndOpen(found, { replaces: old })).toEqual({ ok: true });
    expect(c.session?.dir).toBe(found);
    expect(await offered(c)).toEqual([]);
    expect((await store().list({ dir: old, projectId: id })).map((d) => (d.data as { text: string }).text)).toEqual([heading]);
  });
});
