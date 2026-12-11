/**
 * Automatic backups through the controller (#5514): the folder chosen in the main process's chooser, the open
 * project's backup copied as Duplicate project copies it, its status in the snapshot the editor is sent, and the ZIP
 * file opened again as File › Open Project opens one.
 */
import { EventEmitter } from 'node:events';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

const env = vi.hoisted(() => ({
  userData: '',
  chosen: null as string | null,
  duringCopy: null as null | (() => Promise<void>),
  copies: 0
}));
// The project's files copied as Duplicate project copies them, with a hook to change the project meanwhile.
vi.mock('../../src/main/export', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/export')>();
  return {
    ...real,
    copyProjectSource: async (...args: Parameters<typeof real.copyProjectSource>) => {
      env.copies++;
      const copied = await real.copyProjectSource(...args);
      // Changed once the files are copied: the copy holds the project as it was.
      const hook = env.duringCopy;
      env.duringCopy = null;
      await hook?.();
      return copied;
    }
  };
});
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => (env.chosen ? { canceled: false, filePaths: [env.chosen] } : { canceled: true, filePaths: [] }) },
  utilityProcess: { fork: () => new FakeWorker() }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { readProjectZip, unpackProject } = await import('../../src/main/unzip');
const { readProject } = await import('../../src/main/project/documents');
const { backupSummary } = await import('@shared/backup');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-backup-ctl-${name}-`)));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  env.userData = temp('userdata');
  env.chosen = null;
  env.duringCopy = null;
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function makeProject(): Promise<string> {
  const dir = join(temp('sites'), 'storefront');
  mkdirSync(dir);
  const created = await ProjectSession.create(dir, createStarterState('blank', 'Storefront', false));
  await created.close();
  writeFileSync(join(dir, 'package.json'), '{"name":"site","type":"module"}');
  writeFileSync(join(dir, '.env'), 'SECRET=1\n');
  return dir;
}

/** The newest time anything in `dir` was written (its own folders and files, what a backup copies). */
function newestWrite(dir: string): number {
  let newest = lstatSync(dir).mtimeMs;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const at = join(dir, e.name);
    newest = Math.max(newest, e.isDirectory() ? newestWrite(at) : lstatSync(at).mtimeMs);
  }
  return newest;
}

/** Once nothing in the project has been written for half a second: what an edit sets going (its website) is done. */
async function quiet(dir: string): Promise<void> {
  const end = Date.now() + 30_000;
  while (Date.now() < end && Date.now() - newestWrite(dir) < 500) await new Promise((r) => setTimeout(r, 100));
}

function controller() {
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  return c;
}

/** Until the snapshot's backup status is known: it says it is being checked from the opening's first snapshot. */
async function backupKnown(c: InstanceType<typeof Controller>) {
  for (let i = 0; i < 200 && (!c.snapshot()?.backup || c.snapshot()!.backup!.checking); i++) await new Promise((r) => setTimeout(r, 10));
  return c.snapshot()!.backup!;
}

describe('automatic backups of the open project', () => {
  it('say a project kept only on this computer, then back it up to the folder chosen, as a ZIP file that opens', async () => {
    const project = await makeProject();
    const c = controller();
    expect((await c.trustAndOpen(project)).ok).toBe(true);
    const opening = c.openingKey!;
    const before = await backupKnown(c);
    expect(before).toEqual({ copies: [], automatic: null });
    expect(backupSummary(before).tone).toBe('warn');

    // A brief, so the backup is seen to hold it.
    expect(
      (
        await c.apply(
          { operations: [{ type: 'brief.update', description: 'The shop', notes: 'Client: Ana' }] },
          { label: 'Edit brief', opening }
        )
      ).ok
    ).toBe(true);
    expect(await c.flush()).toBe(true);

    // Canceled: nothing set up.
    expect(await c.chooseBackupFolder(opening)).toEqual({ ok: false, canceled: true });
    // Inside the project: refused.
    env.chosen = join(project, 'siteorigin');
    expect(await c.chooseBackupFolder(opening)).toMatchObject({ ok: false, message: expect.stringMatching(/outside the project/) });

    const folder = temp('backups');
    env.chosen = folder;
    expect(await c.chooseBackupFolder(opening)).toEqual({ ok: true });
    expect(await c.backUpNow(opening)).toEqual({ ok: true });
    // A request for another opening is refused.
    expect(await c.backUpNow(`${opening}x`)).toMatchObject({ ok: false });

    const status = c.snapshot()!.backup!;
    expect(status.automatic).toMatchObject({ folder, count: 1, failure: null, running: false });
    const zips = readdirSync(folder);
    expect(zips).toHaveLength(1);
    expect(zips[0]).toMatch(/^storefront-backup-.*\.zip$/);
    expect(status.automatic!.lastFile).toBe(zips[0]);

    const read = await readProjectZip(join(folder, zips[0]!));
    expect(read.kind).toBe('project');
    if (read.kind !== 'project') return;
    expect(read.entries.some((e) => e.path.endsWith('/.env'))).toBe(false);
    const restored = await unpackProject(join(folder, zips[0]!), read, temp('restore'), 'storefront');
    expect((await readProject(restored)).state.site.name).toBe('Storefront');
    expect(JSON.parse(readFileSync(join(restored, 'siteorigin', 'brief.json'), 'utf8')).notes).toBe('Client: Ana');

    // Nothing of it went into the project: where backups go is this computer's own record.
    expect(readFileSync(join(env.userData, 'project-backups.json'), 'utf8')).toContain(folder);
    expect(JSON.stringify(readdirSync(join(project, '.siteorigin')))).not.toMatch(/backup/);
  });

  it('say a failure when the folder is gone, and editing goes on', async () => {
    const project = await makeProject();
    const c = controller();
    expect((await c.trustAndOpen(project)).ok).toBe(true);
    const opening = c.openingKey!;
    await backupKnown(c);
    const folder = join(temp('drive'), 'Backups');
    mkdirSync(folder);
    env.chosen = folder;
    expect(await c.chooseBackupFolder(opening)).toEqual({ ok: true });
    rmSync(folder, { recursive: true });
    const r = await c.backUpNow(opening);
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/can’t be found\. Connect the drive it is on/) });
    expect(c.snapshot()!.backup!.automatic!.failure?.message).toMatch(/can’t be found/);
    expect(backupSummary(c.snapshot()!.backup!).tone).toBe('danger');
    // An edit still saves.
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Fall Storefront' }] }, { label: 'Rename', opening })).ok).toBe(true);
    expect(await c.flush()).toBe(true);
    expect(JSON.parse(readFileSync(join(project, 'siteorigin/site.json'), 'utf8')).name).toBe('Fall Storefront');
  });
  it('make again a copy the project was saved during, without holding the save or calling it a failure', async () => {
    const project = await makeProject();
    const c = controller();
    expect((await c.trustAndOpen(project)).ok).toBe(true);
    const opening = c.openingKey!;
    await backupKnown(c);
    const folder = temp('backups');
    env.chosen = folder;
    expect(await c.chooseBackupFolder(opening)).toEqual({ ok: true });
    // Saved while the files are copied: the save isn't held by the backup.
    env.duringCopy = async () => {
      expect((await c.apply({ operations: [{ type: 'site.update', name: 'Fall Storefront' }] }, { label: 'Rename', opening })).ok).toBe(
        true
      );
      expect(await c.flush()).toBe(true);
      // The website the rename generates written too, however slow this computer is: the next copy has it all.
      await quiet(project);
    };
    env.copies = 0;
    // Asked for: the copy the save landed during is thrown away, and made again with the change in it.
    expect(await c.backUpNow(opening)).toEqual({ ok: true });
    expect(env.copies).toBe(2);
    expect(c.snapshot()!.backup!.automatic!.failure).toBeNull();
    const zips = readdirSync(folder);
    expect(zips).toHaveLength(1);
    const read = await readProjectZip(join(folder, zips[0]!));
    if (read.kind !== 'project') throw new Error('not a project');
    expect((await readProject(await unpackProject(join(folder, zips[0]!), read, temp('restore'), 'storefront'))).state.site.name).toBe(
      'Fall Storefront'
    );

    // Written by another app, which the editor hears of only later: told by the file's time.
    env.duringCopy = async () => writeFileSync(join(project, 'package.json'), '{"name":"site","type":"module","private":true}');
    env.copies = 0;
    const before = new Set(readdirSync(folder));
    expect(await c.backUpNow(opening)).toEqual({ ok: true });
    // Made again at least once: the website the rename generates may still be landing as the next copy is taken.
    expect(env.copies).toBeGreaterThanOrEqual(2);
    const newest = readdirSync(folder).find((n) => !before.has(n))!;
    const again = await readProjectZip(join(folder, newest));
    if (again.kind !== 'project') throw new Error('not a project');
    const restored = await unpackProject(join(folder, newest), again, temp('restore'), 'storefront');
    expect(JSON.parse(readFileSync(join(restored, 'package.json'), 'utf8')).private).toBe(true);
  });
});
