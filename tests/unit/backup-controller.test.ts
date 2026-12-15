/**
 * Automatic backups through the controller (#5514): the folder chosen in the main process's chooser, the open
 * project's backup copied as Duplicate project copies it, its status in the snapshot the editor is sent, and the ZIP
 * file opened again as File › Open Project opens one.
 */
import { EventEmitter } from 'node:events';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  promises,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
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
  beforeCopy: null as null | (() => Promise<void>),
  copies: 0,
  // What the final move of an unpacked project does instead of moving it, when set: given the move itself.
  move: null as null | ((move: () => Promise<void>) => Promise<void>),
  // The records of automatic backups can't be written: a full disk.
  recordsFull: false
}));
vi.mock('../../src/main/project/fsutil', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/project/fsutil')>();
  return {
    ...real,
    atomicWrite: async (...args: Parameters<typeof real.atomicWrite>) => {
      if (env.recordsFull && basename(args[0]) === 'project-backups.json')
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      return real.atomicWrite(...args);
    }
  };
});
// The project's files copied as Duplicate project copies them, with hooks to change the project meanwhile.
vi.mock('../../src/main/export', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/export')>();
  return {
    ...real,
    copyProjectSource: async (...args: Parameters<typeof real.copyProjectSource>) => {
      env.copies++;
      // Changed as the copy starts, before its first look at the folder.
      const first = env.beforeCopy;
      env.beforeCopy = null;
      await first?.();
      const copied = await real.copyProjectSource(...args);
      // Changed once the files are copied: the copy holds the project as it was.
      const hook = env.duringCopy;
      env.duringCopy = null;
      await hook?.();
      return copied;
    },
    replaceEmptyFolder: async (...args: Parameters<typeof real.replaceEmptyFolder>) =>
      env.move ? env.move(() => real.replaceEmptyFolder(...args)) : real.replaceEmptyFolder(...args)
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
const { BACKUP_CONFLICT } = await import('../../src/main/controller/backups');
const { SCHEMA_VERSION } = await import('@shared/types');
const { sha, toJson } = await import('../../src/main/project/fsutil');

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
  env.move = null;
  env.beforeCopy = null;
  env.recordsFull = false;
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

/** The one project's backup record, as kept on this computer for the next app run. */
function record(): { pending: boolean; lastAt: number | null } {
  const projects = JSON.parse(readFileSync(join(env.userData, 'project-backups.json'), 'utf8')).projects;
  return Object.values(projects)[0] as { pending: boolean; lastAt: number | null };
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
    expect(status.automatic!.newestFile).toBe(zips[0]);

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

  it('owe a backup for a save finished as the project opened, and none for one opened unchanged (#6355)', async () => {
    const project = await makeProject();
    const first = controller();
    expect((await first.trustAndOpen(project)).ok).toBe(true);
    await backupKnown(first);
    env.chosen = temp('backups');
    expect(await first.chooseBackupFolder(first.openingKey!)).toEqual({ ok: true });
    expect(await first.backUpNow(first.openingKey!)).toEqual({ ok: true });
    await first.close();
    controllers.splice(controllers.indexOf(first), 1);
    expect(record().pending).toBe(false);

    // Opened again unchanged: nothing owed.
    const unchanged = controller();
    expect((await unchanged.trustAndOpen(project)).ok).toBe(true);
    await backupKnown(unchanged);
    await new Promise((r) => setTimeout(r, 100));
    expect(record().pending).toBe(false);
    await unchanged.close();
    controllers.splice(controllers.indexOf(unchanged), 1);

    // A save the app stopped during, before its file was replaced: only its journal and the version it was writing.
    const sitePath = join(project, 'siteorigin/site.json');
    const before = readFileSync(sitePath, 'utf8');
    const after = toJson({ ...JSON.parse(before), name: 'Recovered Storefront' });
    mkdirSync(join(project, '.siteorigin/history/blobs'), { recursive: true });
    writeFileSync(join(project, '.siteorigin/history/blobs', `${sha(after)}.json`), after);
    writeFileSync(
      join(project, '.siteorigin/journal.json'),
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        writes: [{ path: 'siteorigin/site.json', blob: sha(after), before: sha(before) }],
        deletes: []
      })
    );

    // Opened again: the save is finished, and owes a backup as any save does.
    const recovered = controller();
    expect((await recovered.trustAndOpen(project)).ok).toBe(true);
    expect(JSON.parse(readFileSync(sitePath, 'utf8')).name).toBe('Recovered Storefront');
    await backupKnown(recovered);
    for (let i = 0; i < 200 && !record().pending; i++) await new Promise((r) => setTimeout(r, 10));
    expect(record().pending).toBe(true);
  });

  it('owe a backup for a save finished as the project opened, though the app stopped before that opening went on (#6494)', async () => {
    const project = await makeProject();
    const first = controller();
    expect((await first.trustAndOpen(project)).ok).toBe(true);
    await backupKnown(first);
    env.chosen = temp('backups');
    expect(await first.chooseBackupFolder(first.openingKey!)).toEqual({ ok: true });
    expect(await first.backUpNow(first.openingKey!)).toEqual({ ok: true });
    await first.close();
    controllers.splice(controllers.indexOf(first), 1);
    expect(record().pending).toBe(false);

    // A save the app stopped during, before its file was replaced.
    const sitePath = join(project, 'siteorigin/site.json');
    const before = readFileSync(sitePath, 'utf8');
    const after = toJson({ ...JSON.parse(before), name: 'Recovered Storefront' });
    mkdirSync(join(project, '.siteorigin/history/blobs'), { recursive: true });
    writeFileSync(join(project, '.siteorigin/history/blobs', `${sha(after)}.json`), after);
    writeFileSync(
      join(project, '.siteorigin/journal.json'),
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        writes: [{ path: 'siteorigin/site.json', blob: sha(after), before: sha(before) }],
        deletes: []
      })
    );

    // The note that a backup is owed is on disk before the journal goes: an opening whose removal of it fails has both.
    const rm = promises.rm.bind(promises);
    const spy = vi.spyOn(promises, 'rm').mockImplementation(async (path, opts) => {
      if (String(path).endsWith('journal.json')) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      return rm(path, opts);
    });
    try {
      await expect(ProjectSession.open(project, 'cut-short')).rejects.toThrow();
    } finally {
      spy.mockRestore();
    }
    expect(readdirSync(join(project, '.siteorigin'))).toEqual(expect.arrayContaining(['journal.json', 'backup-owed.json']));

    // Opened again, and the app stopped once the save was finished and its journal gone, before the opening went any
    // further: nothing of the app's own heard of it.
    const cut = await ProjectSession.open(project, 'cut-short');
    expect(cut.finishedSaveOnOpen).toBe(true);
    await cut.close();
    expect(readdirSync(join(project, '.siteorigin'))).not.toContain('journal.json');
    expect(readdirSync(join(project, '.siteorigin'))).toContain('backup-owed.json');
    expect(JSON.parse(readFileSync(sitePath, 'utf8')).name).toBe('Recovered Storefront');
    expect(record().pending).toBe(false);

    // Opened again with nothing more saved: the save it finished is still owed a backup.
    const reopened = controller();
    expect((await reopened.trustAndOpen(project)).ok).toBe(true);
    await backupKnown(reopened);
    for (let i = 0; i < 200 && !record().pending; i++) await new Promise((r) => setTimeout(r, 10));
    expect(record().pending).toBe(true);
    // On record: the note in the project has gone.
    expect(readdirSync(join(project, '.siteorigin'))).not.toContain('backup-owed.json');
    await reopened.close();
    controllers.splice(controllers.indexOf(reopened), 1);

    // Owed once: a backup made since, the opening after owes none.
    const backedUp = controller();
    expect((await backedUp.trustAndOpen(project)).ok).toBe(true);
    await backupKnown(backedUp);
    expect(await backedUp.backUpNow(backedUp.openingKey!)).toEqual({ ok: true });
    await backedUp.close();
    controllers.splice(controllers.indexOf(backedUp), 1);
    expect(record().pending).toBe(false);
    const unchanged = controller();
    expect((await unchanged.trustAndOpen(project)).ok).toBe(true);
    await backupKnown(unchanged);
    await new Promise((r) => setTimeout(r, 100));
    expect(record().pending).toBe(false);
  });

  it('make no backup while a file is in conflict, so the last one made is kept until the owner chooses (#6419)', async () => {
    const project = await makeProject();
    const c = controller();
    expect((await c.trustAndOpen(project)).ok).toBe(true);
    const opening = c.openingKey!;
    await backupKnown(c);
    const folder = temp('backups');
    env.chosen = folder;
    expect(await c.chooseBackupFolder(opening)).toEqual({ ok: true });
    expect(await c.setBackupSchedule(opening, 1, 1)).toEqual({ ok: true });
    expect(await c.backUpNow(opening)).toEqual({ ok: true });
    const kept = readdirSync(folder);
    expect(kept).toHaveLength(1);

    // A post with two versions to choose between, as an interrupted save reopened against a synced copy leaves it.
    const session = c.session!;
    session.conflicts.push({ path: 'siteorigin/site.json', reason: 'Changed outside SiteOrigin Studio.', kind: 'canonical' });
    expect(await c.backUpNow(opening)).toEqual({ ok: false, message: BACKUP_CONFLICT });
    expect(readdirSync(folder)).toEqual(kept);
    expect(c.snapshot()!.backup!.automatic!.failure).toBeNull();

    // A conflict found while the files are copied: that copy is never made the backup.
    session.conflicts.length = 0;
    // A project code component's file deleted outside the app, its code held in the editor.
    env.duringCopy = async () => {
      session.conflicts.push({
        path: 'src/lib/siteorigin/custom/Hours.svelte',
        reason: 'Deleted outside SiteOrigin Studio.',
        kind: 'canonical',
        deletedCode: { definitionId: 'cmp_hours' }
      });
    };
    expect(await c.backUpNow(opening)).toEqual({ ok: false, message: BACKUP_CONFLICT });
    expect(readdirSync(folder)).toEqual(kept);

    // Chosen: backed up again.
    session.conflicts.length = 0;
    expect(await c.backUpNow(opening)).toEqual({ ok: true });
    expect(readdirSync(folder)).toHaveLength(1);
    expect(readdirSync(folder)).not.toEqual(kept);

    // A generated file edited outside the app: the folder holds its text and the documents it is made from, so it
    // holds nothing back.
    session.conflicts.push({
      path: 'src/routes/+page.svelte',
      reason: 'Generated file was edited outside SiteOrigin Studio.',
      kind: 'generated'
    });
    expect(await c.backUpNow(opening)).toEqual({ ok: true });
  });

  it('wait while part of an interrupted save may be in the files, keeping the last backup made before it (#6425)', async () => {
    const project = await makeProject();
    const first = controller();
    expect((await first.trustAndOpen(project)).ok).toBe(true);
    await backupKnown(first);
    const folder = temp('backups');
    env.chosen = folder;
    expect(await first.chooseBackupFolder(first.openingKey!)).toEqual({ ok: true });
    expect(await first.backUpNow(first.openingKey!)).toEqual({ ok: true });
    const kept = readdirSync(folder);
    expect(kept).toHaveLength(1);
    await first.close();
    controllers.splice(controllers.indexOf(first), 1);

    // A save whose journal a crash left damaged: which of its files it had replaced cannot be known.
    writeFileSync(join(project, '.siteorigin/journal.json'), '{"schemaVersion":');
    const c = controller();
    expect((await c.trustAndOpen(project)).ok).toBe(true);
    const opening = c.openingKey!;
    await backupKnown(c);
    expect(c.snapshot()!.saveFailure).toMatchObject({ kind: 'partial' });
    expect(await c.backUpNow(opening)).toMatchObject({ ok: false, message: expect.stringMatching(/Part of an interrupted save/) });
    expect(readdirSync(folder)).toEqual(kept);

    // Checked by the author: backups go on.
    expect(await c.settlePartialSave(`${opening}x`)).toMatchObject({ ok: false });
    expect(await c.settlePartialSave(opening)).toEqual({ ok: true });
    expect(c.snapshot()!.saveFailure ?? null).toBeNull();
    expect(await c.backUpNow(opening)).toEqual({ ok: true });
  });

  it('wait while an interrupted AI change’s record reads back cut short, keeping the last backup made before it (#6529)', async () => {
    const project = await makeProject();
    const first = controller();
    expect((await first.trustAndOpen(project)).ok).toBe(true);
    await backupKnown(first);
    const folder = temp('backups');
    env.chosen = folder;
    expect(await first.chooseBackupFolder(first.openingKey!)).toEqual({ ok: true });
    expect(await first.backUpNow(first.openingKey!)).toEqual({ ok: true });
    const kept = readdirSync(folder);
    expect(kept).toHaveLength(1);
    await first.close();
    controllers.splice(controllers.indexOf(first), 1);

    // The record of how to undo an AI request, read back with only its first bytes: never taken for no request.
    const marker = join(project, '.siteorigin/sessions/active-run.json');
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, '{"id":"run_cut","paths":{"siteorigin/site.json":{"before":"');
    const c = controller();
    expect((await c.trustAndOpen(project)).ok).toBe(true);
    const opening = c.openingKey!;
    await backupKnown(c);
    expect(c.snapshot()!.saveFailure).toMatchObject({ kind: 'unfinished' });
    expect(await c.backUpNow(opening)).toMatchObject({ ok: false, message: expect.stringMatching(/save did not finish/) });
    expect(readdirSync(folder)).toEqual(kept);
    expect(existsSync(marker)).toBe(true);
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

  it('never hand the backups of a project gone from its folder to a copy a ZIP file is unpacked into there (#6439)', async () => {
    const project = await makeProject();
    const first = controller();
    expect((await first.trustAndOpen(project)).ok).toBe(true);
    const opening = first.openingKey!;
    await backupKnown(first);
    const folder = temp('backups');
    env.chosen = folder;
    expect(await first.chooseBackupFolder(opening)).toEqual({ ok: true });
    expect(await first.backUpNow(opening)).toEqual({ ok: true });
    // An older copy of the project, kept apart from its backups.
    const older = join(temp('older'), 'storefront.zip');
    copyFileSync(join(folder, readdirSync(folder)[0]!), older);
    // Hourly, keeping one: the backup of the later edit is the only one left.
    expect(await first.setBackupSchedule(opening, 1, 1)).toEqual({ ok: true });
    const brief = (notes: string) =>
      first.apply({ operations: [{ type: 'brief.update', description: 'The shop', notes }] }, { label: 'Edit brief', opening });
    expect((await brief('February 540')).ok).toBe(true);
    expect(await first.flush()).toBe(true);
    expect(await first.backUpNow(opening)).toEqual({ ok: true });
    const newer = readdirSync(folder);
    expect(newer).toHaveLength(1);
    const bytes = readFileSync(join(folder, newer[0]!));
    // Edited once more, so a backup is owed, and closed before it is made.
    expect((await brief('March 719')).ok).toBe(true);
    expect(await first.flush()).toBe(true);
    await first.close();
    controllers.splice(controllers.indexOf(first), 1);
    expect(record().pending).toBe(true);

    // The project set aside, and its next backup due.
    renameSync(project, `${project}-aside`);
    const file = join(env.userData, 'project-backups.json');
    const kept = JSON.parse(readFileSync(file, 'utf8'));
    for (const r of Object.values(kept.projects) as Array<{ lastAt: number }>) r.lastAt -= 2 * 3_600_000;
    writeFileSync(file, JSON.stringify(kept));

    // The older ZIP file opened in the folder the project was in: a copy of its own, with no backups yet.
    const second = controller();
    env.chosen = dirname(project);
    expect((await second.open(older)).needsTrust?.dir).toBe(project);
    expect((await second.trustAndOpen(project)).ok).toBe(true);
    expect((await backupKnown(second)).automatic).toBeNull();
    expect(JSON.parse(readFileSync(file, 'utf8')).projects).toEqual({});
    expect(readdirSync(folder)).toEqual(newer);
    expect(readFileSync(join(folder, newer[0]!)).equals(bytes)).toBe(true);

    // Backed up to the same folder, keeping one: the copy's backups are its own, and the newer one is never removed.
    env.chosen = folder;
    expect(await second.chooseBackupFolder(second.openingKey!)).toEqual({ ok: true });
    expect(await second.setBackupSchedule(second.openingKey!, 1, 1)).toEqual({ ok: true });
    expect(await second.backUpNow(second.openingKey!)).toEqual({ ok: true });
    expect(readdirSync(folder)).toHaveLength(2);
    expect(readFileSync(join(folder, newer[0]!)).equals(bytes)).toBe(true);
  });

  it('keep the backups of a project away from its folder when a ZIP file unpacked there never lands (#6472)', async () => {
    const project = await makeProject();
    const first = controller();
    expect((await first.trustAndOpen(project)).ok).toBe(true);
    const opening = first.openingKey!;
    await backupKnown(first);
    const folder = temp('backups');
    env.chosen = folder;
    expect(await first.chooseBackupFolder(opening)).toEqual({ ok: true });
    expect(await first.setBackupSchedule(opening, 1, 2)).toEqual({ ok: true });
    expect(await first.backUpNow(opening)).toEqual({ ok: true });
    const zip = join(temp('zip'), 'storefront.zip');
    copyFileSync(join(folder, readdirSync(folder)[0]!), zip);
    // Edited once more, so a backup is owed, and closed before it is made.
    const edited = await first.apply(
      { operations: [{ type: 'brief.update', description: 'The shop', notes: 'April 802' }] },
      { label: 'Edit brief', opening }
    );
    expect(edited.ok).toBe(true);
    expect(await first.flush()).toBe(true);
    await first.close();
    controllers.splice(controllers.indexOf(first), 1);
    const file = join(env.userData, 'project-backups.json');
    const kept = readFileSync(file, 'utf8');
    expect(record().pending).toBe(true);

    // The project set aside, and the ZIP file opened where it was: the disk fills as the copy moves into place.
    renameSync(project, `${project}-aside`);
    const second = controller();
    env.chosen = dirname(project);
    env.move = async () => {
      throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' });
    };
    expect((await second.open(zip)).message).toMatch(/There is not enough space to unpack/);
    expect(readdirSync(dirname(project))).toEqual(['storefront-aside']);
    // Its record is as it was: schedule, backups made and the backup owed.
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(kept));

    // Called off just before the move: kept the same.
    env.move = async () => {
      second.cancelUnpacking();
      throw Object.assign(new Error('Called off'), { name: 'AbortError' });
    };
    expect((await second.open(zip)).ok).toBe(false);
    expect(readdirSync(dirname(project))).toEqual(['storefront-aside']);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(kept));

    // Put back, the project is backed up as before, the edit it owes included.
    env.move = null;
    renameSync(`${project}-aside`, project);
    expect((await second.trustAndOpen(project)).ok).toBe(true);
    const status = await backupKnown(second);
    expect(status.automatic).toMatchObject({ folder, intervalHours: 1, keep: 2 });
    expect(record().pending).toBe(true);
  });

  /** A project backed up hourly keeping two, a ZIP file of it, an edit owed a backup, then closed and set aside. */
  async function scheduledAside() {
    const project = await makeProject();
    const first = controller();
    expect((await first.trustAndOpen(project)).ok).toBe(true);
    const opening = first.openingKey!;
    await backupKnown(first);
    const folder = temp('backups');
    env.chosen = folder;
    expect(await first.chooseBackupFolder(opening)).toEqual({ ok: true });
    expect(await first.setBackupSchedule(opening, 1, 2)).toEqual({ ok: true });
    expect(await first.backUpNow(opening)).toEqual({ ok: true });
    const zip = join(temp('zip'), 'storefront.zip');
    copyFileSync(join(folder, readdirSync(folder)[0]!), zip);
    const edited = await first.apply(
      { operations: [{ type: 'brief.update', description: 'The shop', notes: 'May updates 663' }] },
      { label: 'Edit brief', opening }
    );
    expect(edited.ok).toBe(true);
    expect(await first.flush()).toBe(true);
    await first.close();
    controllers.splice(controllers.indexOf(first), 1);
    const file = join(env.userData, 'project-backups.json');
    const kept = JSON.parse(readFileSync(file, 'utf8')).projects;
    expect(record().pending).toBe(true);
    renameSync(project, `${project}-aside`);
    return { project, folder, zip, file, kept };
  }

  /** The app quits (or stops) and starts again: the next run reads only what is on disk. */
  async function restart(c: InstanceType<typeof Controller>) {
    await c.close();
    controllers.splice(controllers.indexOf(c), 1);
    return controller();
  }

  it('keep the backups of a project away from its folder when the app stops before a ZIP file unpacked there lands (#6533)', async () => {
    const { project, folder, zip, file, kept } = await scheduledAside();
    const parent = dirname(project);
    const stops: Record<string, (move: () => Promise<void>) => { left: () => void; quit?: () => void }> = {
      // Stopped as the copy is about to move into place: the records and the private folder as they are then.
      'stopped just before the move': () => {
        const onDisk = readFileSync(file);
        const open = readdirSync(parent).find((n) => n.startsWith('.siteorigin-open-'))!;
        // Set aside on disk, under the claim the copy is marked with.
        const claims = Object.keys(JSON.parse(onDisk.toString()).claims);
        expect(claims).toHaveLength(1);
        expect(readdirSync(join(parent, open, '.siteorigin'))).toEqual([`unpacked-${claims[0]}`]);
        const held = join(temp('held'), open);
        cpSync(join(parent, open), held, { recursive: true });
        return {
          left: () => {
            writeFileSync(file, onDisk);
            cpSync(held, join(parent, open), { recursive: true });
          }
        };
      },
      // The move fails for a full disk, and so does putting the records back: then the app quits as usual.
      'stopped normally once the move and the put-back both failed': () => {
        env.recordsFull = true;
        return {
          left: () => undefined,
          quit: () => {
            env.recordsFull = false;
          }
        };
      }
    };
    let c = controller();
    for (const [what, stop] of Object.entries(stops)) {
      let after: ReturnType<typeof stop> | null = null;
      env.chosen = parent;
      env.move = async (move) => {
        after = stop(move);
        throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' });
      };
      expect((await c.open(zip)).ok, what).toBe(false);
      env.move = null;
      try {
        await c.close();
        controllers.splice(controllers.indexOf(c), 1);
      } finally {
        after!.quit?.();
      }
      after!.left();
      c = controller();
      // No copy in place: the reservation set aside, and the project put back where it was.
      expect(
        readdirSync(parent).filter((n) => !n.startsWith('.siteorigin-open-')),
        what
      ).toEqual(['storefront-aside']);
      renameSync(`${project}-aside`, project);
      expect((await c.trustAndOpen(project)).ok, what).toBe(true);
      expect((await backupKnown(c)).automatic, what).toMatchObject({ folder, intervalHours: 1, keep: 2 });
      // Still owed after another restart: the edit made before the ZIP file was opened is backed up.
      c = await restart(c);
      expect(JSON.parse(readFileSync(file, 'utf8')).projects, what).toEqual(kept);
      expect(record().pending, what).toBe(true);
      renameSync(project, `${project}-aside`);
    }
  });

  it('never hand the backups of a project to a copy a ZIP file put in its folder just before the app stopped (#6533)', async () => {
    const { project, folder, zip, file } = await scheduledAside();
    const backups = readdirSync(folder);
    let onDisk: Buffer | null = null;
    const held = join(temp('held'), 'local');
    const c = controller();
    env.chosen = dirname(project);
    // Moved into place, and stopped before anything else is written: the records, and the copy, as they are then.
    env.move = async (move) => {
      await move();
      onDisk = readFileSync(file);
      cpSync(join(project, '.siteorigin'), held, { recursive: true });
    };
    expect((await c.open(zip)).needsTrust?.dir).toBe(project);
    env.move = null;
    // The claim then on disk is the one the copy is marked with.
    const claims = Object.keys(JSON.parse(onDisk!.toString()).claims);
    expect(claims).toHaveLength(1);
    expect(readdirSync(held)).toEqual([`unpacked-${claims[0]}`]);
    const next = await restart(c);
    writeFileSync(file, onDisk!);
    rmSync(join(project, '.siteorigin'), { recursive: true, force: true });
    cpSync(held, join(project, '.siteorigin'), { recursive: true });
    expect((await next.trustAndOpen(project)).ok).toBe(true);
    expect((await backupKnown(next)).automatic).toBeNull();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ projects: {} });
    expect(existsSync(join(project, '.siteorigin', `unpacked-${claims[0]}`))).toBe(false);
    expect(readdirSync(folder)).toEqual(backups);
  });

  it.each([
    { what: 'another project', when: 'as the copy begins', other: true, lock: false, back: false, hook: 'beforeCopy' },
    // Its files replaced around this app's lock (#6368), which still reads as this session's own.
    {
      what: 'another project, with this one’s lock,',
      when: 'as the copy begins',
      other: true,
      lock: true,
      back: false,
      hook: 'beforeCopy'
    },
    { what: 'another project', when: 'once its files are copied', other: true, lock: false, back: false, hook: 'duringCopy' },
    // Moved out again, and this one back, before the copy is looked at: only the copy says.
    { what: 'another project', when: 'only while its files are copied', other: true, lock: false, back: true, hook: 'beforeCopy' },
    // A copy of this project itself, under its ID and with its lock, as one restored from a copy taken while it was open
    // is: only the folder says.
    {
      what: 'an older copy of this one, with its lock,',
      when: 'as the copy begins',
      other: false,
      lock: true,
      back: false,
      hook: 'beforeCopy'
    }
  ] as const)('never back up $what put in the folder $when, nor prune for it (#6449)', async ({ other: another, lock, back, hook }) => {
    const project = await makeProject();
    const c = controller();
    expect((await c.trustAndOpen(project)).ok).toBe(true);
    const opening = c.openingKey!;
    await backupKnown(c);
    const folder = temp('backups');
    env.chosen = folder;
    expect(await c.chooseBackupFolder(opening)).toEqual({ ok: true });
    // Keeping one: a backup counted for this project would remove the only good one.
    expect(await c.setBackupSchedule(opening, 1, 1)).toEqual({ ok: true });
    const brief = (notes: string) =>
      c.apply({ operations: [{ type: 'brief.update', description: 'The shop', notes }] }, { label: 'Edit brief', opening });
    expect((await brief('Client A 371')).ok).toBe(true);
    expect(await c.flush()).toBe(true);
    expect(await c.backUpNow(opening)).toEqual({ ok: true });
    const kept = readdirSync(folder);
    expect(kept).toHaveLength(1);
    const bytes = readFileSync(join(folder, kept[0]!));
    const lastAt = record().lastAt;
    expect((await brief('Client A 372')).ok).toBe(true);
    expect(await c.flush()).toBe(true);
    await quiet(project);

    // A different project under the same name beside it, made before the backup is asked for, with every file this
    // one has (none of them written since the copy began) and, unless its files were replaced around it, none of this
    // app's own: what a sync or a move puts in its place.
    const other = join(dirname(project), 'storefront-other');
    cpSync(project, other, { recursive: true, filter: (p) => lock || p !== join(project, '.siteorigin') });
    const manifest = JSON.parse(readFileSync(join(other, 'siteorigin.project.json'), 'utf8'));
    const otherId = another ? `${manifest.projectId}-other` : manifest.projectId;
    writeFileSync(join(other, 'siteorigin.project.json'), toJson({ ...manifest, projectId: otherId }));
    const otherBrief = JSON.parse(readFileSync(join(other, 'siteorigin', 'brief.json'), 'utf8'));
    writeFileSync(join(other, 'siteorigin', 'brief.json'), toJson({ ...otherBrief, notes: 'Client B 903' }));
    await new Promise((r) => setTimeout(r, 20));

    // The project moved away and the other put where it was. No edit is made, and no file of it is written.
    env[hook] = async () => {
      renameSync(project, `${project}-moved`);
      renameSync(other, project);
    };
    if (back)
      env.duringCopy = async () => {
        renameSync(project, other);
        renameSync(`${project}-moved`, project);
      };
    const r = await c.backUpNow(opening);
    expect(r).toMatchObject({
      ok: false,
      message: expect.stringMatching(
        another
          ? /^A different project, also called “Storefront”,.*so this project wasn’t backed up/
          : /^This project’s folder was moved or replaced/
      )
    });
    // The last good backup is the one still there, as it was, and a backup is still owed.
    expect(readdirSync(folder)).toEqual(kept);
    expect(readFileSync(join(folder, kept[0]!)).equals(bytes)).toBe(true);
    expect(record()).toMatchObject({ pending: true, lastAt });
    expect(c.snapshot()!.backup!.automatic!.failure?.message).toMatch(/wasn’t backed up/);
    // The other project is as it was, and this one's latest work is where it is now.
    const [own, others] = back ? [project, other] : [`${project}-moved`, project];
    expect(JSON.parse(readFileSync(join(others, 'siteorigin.project.json'), 'utf8')).projectId).toBe(otherId);
    expect(JSON.parse(readFileSync(join(others, 'siteorigin', 'brief.json'), 'utf8')).notes).toBe('Client B 903');
    expect(JSON.parse(readFileSync(join(own, 'siteorigin', 'brief.json'), 'utf8')).notes).toBe('Client A 372');
  });

  it('never back up a project found taken over while its files were copied, nor prune for it (#6449)', async () => {
    const project = await makeProject();
    const c = controller();
    expect((await c.trustAndOpen(project)).ok).toBe(true);
    const opening = c.openingKey!;
    await backupKnown(c);
    const folder = temp('backups');
    env.chosen = folder;
    expect(await c.chooseBackupFolder(opening)).toEqual({ ok: true });
    expect(await c.setBackupSchedule(opening, 1, 1)).toEqual({ ok: true });
    expect(await c.backUpNow(opening)).toEqual({ ok: true });
    const kept = readdirSync(folder);
    // Found by the lock's heartbeat as the files are copied: another app edits the folder now.
    const session = c.session!;
    env.duringCopy = async () => {
      session.readOnly = { reason: 'Another copy of SiteOrigin Studio took over this project.', canUnlock: true };
    };
    expect(await c.backUpNow(opening)).toEqual({ ok: false, message: 'Another copy of SiteOrigin Studio took over this project.' });
    expect(readdirSync(folder)).toEqual(kept);
    expect(record().pending).toBe(true);
  });
});
