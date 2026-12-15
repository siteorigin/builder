/**
 * An open project whose folder is removed or renamed (issue 830): no watch on it throws, and the project is reported
 * as gone rather than left to fail at the next write. One whose folder now holds a different project (#6368) stays the
 * project it was, read-only, and nothing unlocks, reads or writes the other one.
 */
import type { FolderWatch } from '../../src/main/folder-watch';
import {
  existsSync,
  mkdtempSync,
  promises as fs,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { editorView } from './editor-feed';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: {}
}));

const { Controller, FOLDER_POLL_MS } = await import('../../src/main/controller');
const { LOCK_HEARTBEAT_MS, ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-gone-${name}-`)));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

type Watching = {
  watchers: FolderWatch[];
  stageWatchers: FolderWatch[];
  watchStageSources(s: unknown): void;
  attach(s: unknown, workspace: object, runtime: object): Promise<void>;
};

/** The watches of `c`: the document watches (controller/external-changes.ts) and the preview's copy's (controller/preview-stage.ts). */
function watching(c: InstanceType<typeof Controller>): Watching {
  const lifecycle = partOf<Pick<Watching, 'attach'>>(c, 'lifecycle');
  const stage = partOf<Pick<Watching, 'stageWatchers' | 'watchStageSources'>>(c, 'previewStage');
  const external = partOf<Pick<Watching, 'watchers'>>(c, 'external');
  return {
    get watchers() {
      return external.watchers;
    },
    get stageWatchers() {
      return stage.stageWatchers;
    },
    watchStageSources: (s) => stage.watchStageSources(s),
    attach: (s, workspace, runtime) => lifecycle.attach(s, workspace, runtime)
  };
}

/** The look a watch asks for when it reports anything (the app's own timed look is not one). */
const watchLook = (c: InstanceType<typeof Controller>) =>
  vi.spyOn(partOf<{ checkFolderSoon(s: unknown): void }>(c, 'external'), 'checkFolderSoon');

/** A project open for editing, its watches running. No preview is started. */
async function openProject() {
  const dir = join(temp('project'), 'site');
  await (await ProjectSession.create(dir, createStarterState('blank', 'Gone Site', false))).close();
  const session = await ProjectSession.open(dir, 'this-window');
  const c = new Controller(() => null);
  const sent: Array<[string, unknown]> = [];
  const view = editorView();
  c.send = (channel: string, payload?: unknown) => void sent.push([channel, view(channel, payload)]);
  controllers.push(c);
  const inside = watching(c);
  await inside.attach(session, {}, { state: 'error', message: 'No preview in this test.' });
  // The icons attach leaves publishing take the lock claim too: done here, they cannot be what notices a folder gone.
  await session.refreshSiteIcons().catch(() => null);
  // The tests either emit a watch error themselves or exercise the independent folder poll. A platform watch need
  // not deliver a probe event before the project is ready for either path.
  return { dir, c, session, sent, inside, watchers: inside.watchers };
}

async function expectReportedGone(c: InstanceType<typeof Controller>) {
  await vi.waitFor(() => expect(c.snapshot()?.readOnly?.reason).toMatch(/project folder is gone/i), { timeout: 15_000 });
  expect(c.snapshot()?.readOnly?.canUnlock).toBe(false);
  expect(c.snapshot()?.runtime).toMatchObject({ state: 'unavailable', message: expect.stringMatching(/project folder is gone/i) });
}

// Each opens a real project on disk and waits on real watches: room for a busy machine.
describe('an open project whose folder goes away', { timeout: 30_000 }, () => {
  it('survives an error from any of its watches, closing it and looking for the folder', async () => {
    const { c, session, inside, watchers } = await openProject();
    inside.watchStageSources(session);
    const all = [...watchers, ...inside.stageWatchers];
    expect(watchers).toHaveLength(4);
    expect(inside.stageWatchers.length).toBeGreaterThan(0);
    const look = watchLook(c);
    for (const w of all) {
      const close = vi.spyOn(w, 'close');
      look.mockClear();
      // As Windows ends a watch whose folder went: with no handler, this is thrown.
      expect(() => w.emit('error', Object.assign(new Error('EPERM: operation not permitted, watch'), { code: 'EPERM' }))).not.toThrow();
      expect(close).toHaveBeenCalled();
      await vi.waitFor(() => expect(look).toHaveBeenCalled(), { timeout: 15_000 });
    }
    for (const w of inside.stageWatchers.splice(0)) w.close();
  });

  it('is reported as gone when it is removed, and can still be closed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { dir, c, sent } = await openProject();
    rmSync(dir, { recursive: true, force: true });
    // The watches usually report it; a busy Mac sometimes never does, and then the app's slow look finds it.
    vi.advanceTimersByTime(LOCK_HEARTBEAT_MS);
    await expectReportedGone(c);
    expect(sent).toContainEqual([
      'project:changed',
      expect.objectContaining({ readOnly: expect.objectContaining({ reason: expect.stringMatching(/project folder is gone/i) }) })
    ]);
    expect((await c.closeProject()).ok).toBe(true);
    expect(c.session).toBeNull();
    expect(sent.map(([channel]) => channel)).toContain('project:closed');
    // Nothing the app did afterwards made the folder again.
    expect(existsSync(dir)).toBe(false);
  });

  it('is reported as gone at the next lock check when it is renamed', async () => {
    const { dir, c, session, watchers } = await openProject();
    if (process.platform === 'win32') {
      // Windows will not rename a folder while anything inside it is held open, as the watches of its folders are: a
      // project open in the app cannot be renamed there. Once they have stopped it can, and is found gone all the same.
      expect(() => renameSync(dir, `${dir}-moved`)).toThrow(expect.objectContaining({ code: 'EPERM' }));
      for (const w of watchers) w.close();
    }
    renameSync(dir, `${dir}-moved`);
    await expect(session.refreshLock()).resolves.toBe('unknown');
    await expectReportedGone(c);
    await expect(session.stillOwner()).resolves.toBe(false);
    expect(existsSync(dir)).toBe(false);
  });

  it('is reported as gone within a second of a rename that no watch reports, well before the lock check', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { dir, c, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    // The looks the watches last asked for (300 ms, 400 ms) have been and gone: only the app's own timing can notice.
    await new Promise((r) => setTimeout(r, 800));
    let lost = 0;
    session.on('lock-lost', () => lost++);
    renameSync(dir, `${dir}-moved`);
    expect(FOLDER_POLL_MS).toBeLessThanOrEqual(1000);
    vi.advanceTimersByTime(FOLDER_POLL_MS);
    // What stops the preview (lock-lost), and the editor shows the folder gone, with no edit and no lock check.
    await vi.waitFor(() => expect(lost).toBe(1), { timeout: 15_000, interval: 1 });
    await expectReportedGone(c);
    expect(existsSync(dir)).toBe(false);
  });

  it('is not mistaken for a removed lock when it goes during a lock check', async () => {
    const { dir, c, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    const open = fs.open;
    // The folder goes once the check has its claim, just as it reads the lock.
    let went = false;
    vi.spyOn(fs, 'open').mockImplementation(async (path, flags, mode) => {
      if (!went && flags === 'r' && String(path) === join(dir, '.siteorigin', 'lock.json')) {
        went = true;
        rmSync(dir, { recursive: true, force: true });
      }
      return open(path, flags, mode);
    });
    await expect(session.refreshLock()).resolves.toBe('unknown');
    expect(went).toBe(true);
    await expectReportedGone(c);
  });

  it('is reported as gone when a read-only project moves and no watch says so', async () => {
    const dir = join(temp('project'), 'site');
    await (await ProjectSession.create(dir, createStarterState('blank', 'Gone Site', false))).close();
    const session = await ProjectSession.openReadOnly(dir, { reason: 'Another app has it.', canUnlock: true });
    const c = new Controller(() => null);
    c.send = () => undefined;
    controllers.push(c);
    const inside = watching(c);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await inside.attach(session, {}, { state: 'error', message: 'No preview in this test.' });
    for (const w of inside.watchers) w.close();
    renameSync(dir, `${dir}-moved`);
    vi.advanceTimersByTime(LOCK_HEARTBEAT_MS);
    await expectReportedGone(c);
    await c.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is still watched after a close that failed', async () => {
    const { dir, c, inside, watchers } = await openProject();
    c.onSessionClosing = async () => {
      throw new Error('Not yet.');
    };
    await expect(c.closeProject()).rejects.toThrow('Not yet.');
    c.onSessionClosing = null;
    expect(inside.watchers).toHaveLength(4);
    expect(inside.watchers.some((w) => watchers.includes(w))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
    // Told by the new watch's error, not by when the system gets round to reporting the removal.
    inside.watchers[0].emit('error', new Error('EPERM'));
    await expectReportedGone(c);
  });

  it('is not called gone while it still has either of its own files, and its other lock errors are not hidden', async () => {
    const { dir, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    const manifest = join(dir, 'siteorigin.project.json');
    renameSync(manifest, `${manifest}.aside`);
    await expect(session.checkFolder()).resolves.toBe(false);
    const open = fs.open;
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (path, flags, mode) => {
      if (String(path).includes('.claim.')) throw Object.assign(new Error('EACCES: claim refused'), { code: 'EACCES' });
      return open(path, flags, mode);
    });
    await expect(session.refreshLock()).rejects.toThrow('claim refused');
    spy.mockRestore();
    renameSync(`${manifest}.aside`, manifest);
    await expect(session.stillOwner()).resolves.toBe(true);
  });

  it('can be closed when nothing noticed before the close', async () => {
    const { dir, c, watchers } = await openProject();
    for (const w of watchers) w.close();
    rmSync(dir, { recursive: true, force: true });
    expect((await c.closeProject()).ok).toBe(true);
    expect(c.session).toBeNull();
    expect(existsSync(dir)).toBe(false);
  });

  it('stays open and editable when only a watched folder is removed', async () => {
    const { dir, c, session, watchers } = await openProject();
    rmSync(join(dir, 'static'), { recursive: true, force: true });
    for (const w of watchers) w.emit('error', new Error('EPERM'));
    await new Promise((r) => setTimeout(r, 800));
    expect(c.snapshot()?.readOnly).toBeNull();
    await expect(session.stillOwner()).resolves.toBe(true);
  });
});

/** Another project beside the one openProject opens, under its own ID but with the same name, as a client's copy has (#6368). */
async function otherProject() {
  const dir = join(temp('other'), 'site');
  await (await ProjectSession.create(dir, createStarterState('blank', 'Gone Site', false))).close();
  return dir;
}

/** Every file in `dir` with its bytes, so a test can show nothing was written there. */
function filesIn(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
    const abs = join(dir, rel);
    if (statSync(abs).isFile()) out[rel] = readFileSync(abs, 'base64');
  }
  return out;
}

/** The project ID the manifest in `dir` records. */
const idIn = (dir: string): string => JSON.parse(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8')).projectId;

// A sync or a hand move puts a different project where the open one was: the open project stays itself, never the
// other one, and nothing it does unlocks, reads or writes the other project (#6368).
describe('an open project whose folder now holds a different project', { timeout: 30_000 }, () => {
  it('stays the project it was, read-only with nothing to unlock, once its lock check finds the other project', async () => {
    const { dir, c, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    const mine = session.state.manifest.projectId;
    const other = await otherProject();
    expect(idIn(other)).not.toBe(mine);
    renameSync(dir, `${dir}-moved`);
    renameSync(other, dir);
    const theirs = filesIn(dir);
    await session.refreshLock();
    await vi.waitFor(() => expect(c.snapshot()?.readOnly?.reason).toMatch(/different project, also called “Gone Site”/));
    expect(c.snapshot()?.readOnly?.canUnlock).toBe(false);
    expect(c.snapshot()?.runtime).toMatchObject({ state: 'unavailable', message: expect.stringMatching(/different project/) });
    expect(session.state.manifest.projectId).toBe(mine);
    // Unlock asked for anyway opens nothing, and a look at the folder loads none of the other project into this one.
    expect((await c.unlock()).ok).toBe(false);
    expect(c.session).toBe(session);
    await session.reloadFromDisk();
    await expect(session.checkFolder()).resolves.toBe(true);
    expect(session.state.manifest.projectId).toBe(mine);
    expect(filesIn(dir)).toEqual(theirs);
    expect(idIn(dir)).not.toBe(mine);
  });

  it('is found when the other project’s folder carries another app’s lock', async () => {
    const { dir, c, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    const mine = session.state.manifest.projectId;
    const other = await otherProject();
    writeFileSync(
      join(other, '.siteorigin', 'lock.json'),
      JSON.stringify({ pid: process.pid, host: hostname(), instance: 'another-window', started: new Date().toISOString() })
    );
    renameSync(dir, `${dir}-moved`);
    renameSync(other, dir);
    const theirs = readFileSync(join(dir, '.siteorigin', 'lock.json'), 'utf8');
    await session.refreshLock();
    await vi.waitFor(() => expect(c.snapshot()?.readOnly?.reason).toMatch(/different project/));
    expect(c.snapshot()?.readOnly?.canUnlock).toBe(false);
    expect(session.state.manifest.projectId).toBe(mine);
    // The other app's lock is that app's: left exactly as it was.
    expect(readFileSync(join(dir, '.siteorigin', 'lock.json'), 'utf8')).toBe(theirs);
  });

  it('loads none of the other project into a copy already read-only, and will not unlock into it', async () => {
    const { dir, c, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    const mine = session.state.manifest.projectId;
    // The lock is removed first, so the project is read-only here with Unlock offered, as an app unlocked and closed.
    rmSync(join(dir, '.siteorigin', 'lock.json'));
    await session.refreshLock();
    expect(c.snapshot()?.readOnly).toMatchObject({ reason: expect.stringMatching(/lock was removed/), canUnlock: true });
    const other = await otherProject();
    renameSync(dir, `${dir}-moved`);
    renameSync(other, dir);
    const theirs = filesIn(dir);
    // Unlock asked for before anything looked at the folder again opens nothing, and says why.
    expect(await c.unlock()).toMatchObject({ ok: false, message: expect.stringMatching(/different project, also called “Gone Site”/) });
    expect(c.session).toBe(session);
    expect(filesIn(dir)).toEqual(theirs);
    // A look at the folder's files loads none of them, and the notice says why, with nothing to unlock.
    await session.reloadFromDisk();
    expect(session.state.manifest.projectId).toBe(mine);
    expect(c.snapshot()?.readOnly).toMatchObject({ reason: expect.stringMatching(/different project/), canUnlock: false });
    expect(filesIn(dir)).toEqual(theirs);
  });

  it('copies none of the other project when Duplicate is asked for before anything looked again', async () => {
    const { dir, c, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    rmSync(join(dir, '.siteorigin', 'lock.json'));
    await session.refreshLock();
    const other = await otherProject();
    renameSync(dir, `${dir}-moved`);
    renameSync(other, dir);
    const parent = temp('copies');
    const r = await c.duplicate({ name: 'Copy', parentDir: parent, opening: c.snapshot()!.workspaceKey, mode: 'copy' });
    expect(r).toMatchObject({ ok: false, field: 'form', message: expect.stringMatching(/different project, also called “Gone Site”/) });
    expect(readdirSync(parent)).toEqual([]);
  });

  it('stays open as it was when the other project arrives while Unlock asks to leave it', async () => {
    const { dir, c, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    rmSync(join(dir, '.siteorigin', 'lock.json'));
    await session.refreshLock();
    const other = await otherProject();
    const lifecycle = partOf<{ mayLeave(): Promise<boolean> }>(c, 'lifecycle');
    // The author answers a question about unsaved text while a sync swaps the folders.
    vi.spyOn(lifecycle, 'mayLeave').mockImplementation(async () => {
      renameSync(dir, `${dir}-moved`);
      renameSync(other, dir);
      return true;
    });
    expect(await c.unlock()).toMatchObject({ ok: false, message: expect.stringMatching(/different project/) });
    expect(c.session).toBe(session);
  });

  it('reopens nothing in its place when the other project arrives while Unlock closes it', async () => {
    const { dir, c, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    rmSync(join(dir, '.siteorigin', 'lock.json'));
    await session.refreshLock();
    expect(c.snapshot()?.readOnly?.canUnlock).toBe(true);
    const other = await otherProject();
    const close = session.close.bind(session);
    let theirs: Record<string, string> = {};
    // The swap lands after every look Unlock makes before closing the project, as a sync could.
    vi.spyOn(session, 'close').mockImplementation(async () => {
      renameSync(dir, `${dir}-moved`);
      renameSync(other, dir);
      theirs = filesIn(dir);
      return close();
    });
    const opened = vi.spyOn(ProjectSession.prototype as unknown as { openLocked(): Promise<void> }, 'openLocked');
    expect(await c.unlock()).toMatchObject({ ok: false, message: expect.stringMatching(/different project, also called “Gone Site”/) });
    expect(c.session).toBeNull();
    // Refused before anything of the other project was recovered, read or written, and left unlocked.
    expect(opened).not.toHaveBeenCalled();
    expect(filesIn(dir)).toEqual(theirs);
  });

  it('stops, taking its own lock out, when its files are replaced by another project’s around that lock', async () => {
    const { dir, c, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    const mine = session.state.manifest.projectId;
    const other = await otherProject();
    // A sync that leaves the app's local folder alone writes the other project's files over this one's.
    for (const name of readdirSync(dir)) if (name !== '.siteorigin') rmSync(join(dir, name), { recursive: true, force: true });
    for (const name of readdirSync(other)) if (name !== '.siteorigin') renameSync(join(other, name), join(dir, name));
    expect(existsSync(join(dir, '.siteorigin', 'lock.json'))).toBe(true);
    // The heartbeat finds it, with no watch saying a thing, and from then on no write is this session's.
    await expect(session.refreshLock()).resolves.toBe('lost');
    await expect(session.stillOwner()).resolves.toBe(false);
    expect(c.snapshot()?.readOnly).toMatchObject({ reason: expect.stringMatching(/different project/), canUnlock: false });
    expect(existsSync(join(dir, '.siteorigin', 'lock.json'))).toBe(false);
    const r = await session.reloadFromDisk();
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/different project/) });
    expect(session.state.manifest.projectId).toBe(mine);
  });

  it('takes no write into another project’s files put around its lock before the reload looks', async () => {
    const { dir, c, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    const mine = session.state.manifest.projectId;
    const other = await otherProject();
    for (const name of readdirSync(dir)) if (name !== '.siteorigin') rmSync(join(dir, name), { recursive: true, force: true });
    for (const name of readdirSync(other)) if (name !== '.siteorigin') renameSync(join(other, name), join(dir, name));
    const r = await session.reloadFromDisk();
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/different project/) });
    expect(session.state.manifest.projectId).toBe(mine);
    expect(c.snapshot()?.readOnly).toMatchObject({ reason: expect.stringMatching(/different project/), canUnlock: false });
    expect(existsSync(join(dir, '.siteorigin', 'lock.json'))).toBe(false);
  });

  it('is found when the other project has none of the app’s local folders', async () => {
    const { dir, c, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    const mine = session.state.manifest.projectId;
    const other = await otherProject();
    rmSync(join(other, '.siteorigin'), { recursive: true, force: true });
    renameSync(dir, `${dir}-moved`);
    renameSync(other, dir);
    await expect(session.stillOwner()).resolves.toBe(false);
    expect(c.snapshot()?.readOnly).toMatchObject({ reason: expect.stringMatching(/different project/), canUnlock: false });
    expect(session.state.manifest.projectId).toBe(mine);
    expect(existsSync(join(dir, '.siteorigin'))).toBe(false);
  });

  it('is not taken for another project when only its lock went', async () => {
    const { dir, c, session, watchers } = await openProject();
    for (const w of watchers) w.close();
    rmSync(join(dir, '.siteorigin', 'lock.json'));
    await session.refreshLock();
    expect(c.snapshot()?.readOnly?.canUnlock).toBe(true);
    await session.reloadFromDisk();
    expect(c.snapshot()?.readOnly?.reason).toMatch(/lock was removed/);
    await expect(session.checkFolder()).resolves.toBe(false);
  });
});
