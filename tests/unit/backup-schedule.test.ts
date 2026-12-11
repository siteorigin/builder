/**
 * When automatic backups are made (#5514): the first once a folder is chosen, then once the interval has passed and
 * the project has been saved or published since the last one began (kept across openings), saves close together
 * making one; never two at once; a failure said and tried again later without stopping anything; and nothing more once
 * the project closes.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const archive = vi.hoisted(() => ({
  writes: [] as Array<{ folder: string; name: string; resolve: () => void; reject: (e: Error) => void; signal?: AbortSignal }>,
  pruned: [] as Array<{ folder: string; keep: number; count: number }>,
  // Each write waits until the test settles it, unless `auto`.
  auto: true as boolean | Error,
  // A write that reached the folder before it was called off still returns its file.
  landsAfterAbort: false,
  // Whether the folder could be synced once the ZIP was named.
  synced: true
}));

vi.mock('../../src/main/project/backup-archive', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/project/backup-archive')>();
  const { writeFileSync: write, rmSync: rm, statSync: stat } = await import('node:fs');
  const { join: at } = await import('node:path');
  return {
    ...real,
    writeBackup: async (opts: { folder: string; name: string; capture: (dest: string) => Promise<void>; signal?: AbortSignal }) => {
      await opts.capture('/nowhere');
      await new Promise<void>((resolve, reject) => {
        archive.writes.push({ folder: opts.folder, name: opts.name, resolve, reject, signal: opts.signal });
        if (archive.auto === true) resolve();
        else if (archive.auto instanceof Error) reject(archive.auto);
      });
      if (!archive.landsAfterAbort) opts.signal?.throwIfAborted();
      write(at(opts.folder, opts.name), 'zip');
      const mtime = stat(at(opts.folder, opts.name)).mtimeMs;
      return { folder: opts.folder, name: opts.name, size: 3, mtime, sha256: 'x', at: Date.now(), synced: archive.synced };
    },
    pruneBackups: async (folder: string, files: Array<{ folder: string; name: string; at: number }>, keeping: number | (() => number)) => {
      const keep = typeof keeping === 'number' ? keeping : keeping();
      const here = files.filter((f) => f.folder === folder).sort((a, b) => a.at - b.at);
      archive.pruned.push({ folder, keep, count: here.length });
      const gone = here.slice(0, Math.max(0, here.length - keep));
      for (const f of gone) rm(at(folder, f.name), { force: true });
      return { files: files.filter((f) => !gone.includes(f)).sort((a, b) => a.at - b.at), problem: null };
    }
  };
});

const { ProjectBackups, BackupRaced, BACKUP_SETTLE_MS, BACKUP_RETRY_MS, BACKUP_WAIT_MS, BACKUP_RECHECK_MS } =
  await import('../../src/main/controller/backups');
const { BackupStore } = await import('../../src/main/project/backup-archive');

const HOUR = 3_600_000;
const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-backup-schedule-')));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(Date.UTC(2026, 11, 11, 9));
  archive.writes = [];
  archive.pruned = [];
  archive.auto = true;
  archive.landsAfterAbort = false;
  archive.synced = true;
});
afterEach(() => {
  vi.useRealTimers();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

function setUp(
  over: {
    waitReason?: () => string | null;
    readOnly?: boolean;
    capture?: () => Promise<void>;
    folderFacts?: () => Promise<{ provider: string | null; sameDisk: boolean | null }>;
    copies?: () => Promise<Array<{ kind: 'git'; host: string } | { kind: 'synced'; provider: string }>>;
  } = {}
) {
  const project = temp();
  const folder = temp();
  const storeFile = join(temp(), 'project-backups.json');
  const session = {
    dir: project,
    readOnly: over.readOnly ? { reason: 'Another app has it.' } : null,
    state: { site: { name: 'Storefront' }, manifest: { projectId: 'p1' } }
  };
  let open = true;
  let broadcasts = 0;
  // A new app run each time: its own store over the same file, as after a restart.
  const make = () =>
    new ProjectBackups({
      store: new BackupStore(() => storeFile),
      isOpen: (s) => open && s === session,
      waitReason: over.waitReason ?? (() => null),
      capture: over.capture ?? (async () => undefined),
      broadcast: () => void broadcasts++,
      copies: over.copies ?? (async () => []),
      folderFacts: over.folderFacts ?? (async () => ({ provider: null, sameDisk: false }))
    });
  const t = {
    project,
    folder,
    storeFile,
    session,
    backups: make(),
    record: () => new BackupStore(() => storeFile).get(`p1\n${project}`),
    broadcasts: () => broadcasts,
    close: () => {
      open = false;
      t.backups.detach(session);
    },
    /** Opened again in a new app run. */
    reopen: async (opening: string) => {
      open = true;
      t.backups = make();
      await t.backups.attach(session, opening);
    }
  };
  return t;
}

/**
 * Let the I/O and promises a step started finish, without moving the clock: the event loop turned for a while of real
 * time (performance isn't faked), each turn running what the fake clock has due now.
 */
async function settle(ms = 60) {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((r) => setImmediate(r));
  }
}

describe('automatic backups', () => {
  it('make none until a folder is chosen', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    t.backups.changed(t.session);
    await vi.advanceTimersByTimeAsync(48 * HOUR);
    expect(archive.writes).toEqual([]);
    expect(t.backups.status(t.session)).toEqual({ copies: [], automatic: null });
  });

  it('make the first backup a moment after a folder is chosen, then wait the interval and a save', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    expect(await t.backups.setFolder('o1', t.folder)).toEqual({ ok: true });
    await settle();
    expect(archive.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(1);
    expect(archive.writes[0]!.name).toMatch(/^storefront-backup-2026-12-11T09-00-10Z-[0-9a-f]{6}\.zip$/);
    expect(t.backups.status(t.session)!.automatic).toMatchObject({
      folder: t.folder,
      count: 1,
      failure: null,
      running: false,
      keep: 7,
      intervalHours: 24
    });

    // Saves within the interval make no backup, however many.
    for (let i = 0; i < 5; i++) {
      t.backups.changed(t.session);
      await vi.advanceTimersByTimeAsync(HOUR);
    }
    await settle();
    expect(archive.writes).toHaveLength(1);
    // Once it has passed, the save waiting makes one backup.
    await vi.advanceTimersByTimeAsync(20 * HOUR);
    await settle();
    expect(archive.writes).toHaveLength(2);
    // With nothing saved since, none follows.
    await vi.advanceTimersByTimeAsync(72 * HOUR);
    await settle();
    expect(archive.writes).toHaveLength(2);
    // A publish counts as a save.
    t.backups.published(t.session);
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(3);
    expect(archive.pruned.at(-1)).toEqual({ folder: t.folder, keep: 7, count: 3 });
  });

  it('follow the interval set, not the default', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await t.backups.setSchedule('o1', 6, 7);
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(1);
    t.backups.changed(t.session);
    // Six hours from when the first finished.
    await vi.advanceTimersByTimeAsync(6 * HOUR - 1000);
    await settle();
    expect(archive.writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(archive.writes).toHaveLength(2);
  });

  it('make one backup of saves close together, settled after the last, and never two at once', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    archive.auto = false;
    await t.backups.setFolder('o1', t.folder);
    for (let i = 0; i < 5; i++) {
      t.backups.changed(t.session);
      await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS / 2);
    }
    // Half the settling time since the last save: still waiting.
    await settle();
    expect(archive.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS / 2);
    await settle();
    expect(archive.writes).toHaveLength(1);
    expect(t.backups.status(t.session)!.automatic!.running).toBe(true);
    // Saved while it runs, and long enough for another to be due: still one at a time.
    t.backups.changed(t.session);
    await vi.advanceTimersByTimeAsync(30 * HOUR);
    await settle();
    expect(archive.writes).toHaveLength(1);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: false, message: 'A backup is being made now.' });
    archive.auto = true;
    archive.writes[0]!.resolve();
    await settle();
    // The save made meanwhile is backed up once the interval since that backup was made has passed.
    await vi.advanceTimersByTimeAsync(23 * HOUR);
    await settle();
    expect(archive.writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(HOUR + BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(2);
  });

  it('say a failure, keep the last good backup’s time, and try again later without a save', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    const good = t.backups.status(t.session)!.automatic!.lastAt;
    expect(good).not.toBeNull();

    archive.auto = new Error('The backup folder /Volumes/Backup can’t be found. Connect the drive it is on, or choose another folder.');
    t.backups.changed(t.session);
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    await settle();
    const failed = t.backups.status(t.session)!.automatic!;
    expect(failed.failure?.message).toMatch(/can’t be found/);
    expect(failed.lastAt).toBe(good);
    expect(failed.running).toBe(false);
    const tries = archive.writes.length;

    // Tried again after a while, with no save.
    archive.auto = true;
    await vi.advanceTimersByTimeAsync(BACKUP_RETRY_MS - 1000);
    await settle();
    expect(archive.writes).toHaveLength(tries);
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(archive.writes).toHaveLength(tries + 1);
    expect(t.backups.status(t.session)!.automatic!.failure).toBeNull();
  });

  it('make again, saying no failure, a copy the project changed during', async () => {
    let raced = true;
    const t = setUp({
      capture: async () => {
        if (raced) {
          raced = false;
          throw new BackupRaced();
        }
      }
    });
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(0);
    expect(t.backups.status(t.session)!.automatic!.failure).toBeNull();
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(1);
  });

  it('say, and try again only now and then, a project that changes during every copy', async () => {
    let copies = 0;
    const t = setUp({
      capture: async () => {
        copies++;
        throw new BackupRaced();
      }
    });
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
      await settle();
    }
    expect(copies).toBe(3);
    expect(t.backups.status(t.session)!.automatic!.failure?.message).toMatch(/kept changing while it was being copied/);
    // Not every few seconds after that: once the retry is due.
    await vi.advanceTimersByTimeAsync(BACKUP_RETRY_MS - 1000);
    await settle();
    expect(copies).toBe(3);
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(copies).toBe(4);
  });

  it('count only automatic copies raced in a row: one that lands starts again', async () => {
    let race = 0;
    const t = setUp({
      capture: async () => {
        if (race > 0) {
          race--;
          throw new BackupRaced();
        }
      }
    });
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    race = 2;
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
      await settle();
    }
    expect(archive.writes).toHaveLength(1);
    // Two more after that one landed: not three in a row, so nothing said.
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    t.backups.changed(t.session);
    race = 2;
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
      await settle();
    }
    expect(archive.writes).toHaveLength(2);
    expect(t.backups.status(t.session)!.automatic!.failure).toBeNull();
  });

  it('wait while the AI is at work or a save didn’t finish', async () => {
    let wait: string | null = 'Wait for the AI to finish, then back up again.';
    const t = setUp({ waitReason: () => wait });
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(0);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: false, message: 'Wait for the AI to finish, then back up again.' });
    wait = null;
    await vi.advanceTimersByTimeAsync(BACKUP_WAIT_MS);
    await settle();
    expect(archive.writes).toHaveLength(1);
  });

  it('stop when the project closes: a backup being made is called off, said as such, and still owed', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    archive.auto = false;
    await t.backups.setFolder('o1', t.folder);
    const asked = t.backups.backUpNow('o1');
    await settle();
    expect(archive.writes).toHaveLength(1);
    const before = t.broadcasts();
    t.close();
    expect(archive.writes[0]!.signal?.aborted).toBe(true);
    archive.writes[0]!.resolve();
    expect(await asked).toEqual({ ok: false, message: expect.stringMatching(/^The backup was called off/) });
    await settle();
    // Nothing recorded as a failure or a backup, nothing planned, the editor not told.
    const record = await t.record();
    expect(record).toMatchObject({ failure: null, lastAt: null, pending: true, files: [] });
    expect(t.backups.status(t.session)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(48 * HOUR);
    await settle();
    expect(archive.writes).toHaveLength(1);
    expect(t.broadcasts()).toBe(before);
    // Opened again: the backup still owed is made.
    archive.auto = true;
    await t.reopen('o2');
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(2);
  });

  it('record a backup that reached the folder as the project closed, without removing older ones', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await t.backups.setSchedule('o1', 24, 1);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    archive.auto = false;
    archive.landsAfterAbort = true;
    const asked = t.backups.backUpNow('o1');
    await settle();
    t.close();
    archive.writes[1]!.resolve();
    await asked;
    await settle();
    const record = await t.record();
    expect(record!.files.map((f) => f.name)).toEqual([archive.writes[0]!.name, archive.writes[1]!.name]);
    // Pruned only by the backup before it; the next one prunes both.
    expect(archive.pruned).toHaveLength(1);
  });

  it('never let a backup of an opening before touch the next one', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    archive.auto = false;
    await t.backups.setFolder('o1', t.folder);
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    // Opened again while the first backup is still being written.
    await t.backups.attach(t.session, 'o2');
    expect(await t.backups.setFolder('o1', t.folder)).toEqual({ ok: false, message: 'The project was closed or opened again. Try again.' });
    archive.writes[0]!.reject(new Error('late failure'));
    await settle();
    expect(t.backups.status(t.session)!.automatic!.failure).toBeNull();
  });

  it('refuse a folder inside the project, chosen so or made so later, and any change in a project open read-only', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    const inside = 'Choose a folder outside the project: a backup inside it would be copied into every backup after it.';
    expect(await t.backups.setFolder('o1', join(t.project, 'backups'))).toEqual({ ok: false, message: inside });
    expect(await t.backups.setFolder('o1', t.project)).toMatchObject({ ok: false });

    // Chosen outside, then replaced by a link into the project.
    const parent = temp();
    const chosen = join(parent, 'Backups');
    mkdirSync(chosen);
    expect(await t.backups.setFolder('o1', chosen)).toEqual({ ok: true });
    rmSync(chosen, { recursive: true });
    mkdirSync(join(t.project, 'trap'));
    symlinkSync(join(t.project, 'trap'), chosen);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: false, message: inside });
    expect(archive.writes).toHaveLength(0);

    const ro = setUp({ readOnly: true });
    await ro.backups.attach(ro.session, 'r1');
    expect(await ro.backups.setFolder('r1', ro.folder)).toEqual({
      ok: false,
      message: 'This project is open read-only, so its backups can’t be set up here.'
    });
    expect(ro.backups.status(ro.session)!.unavailable).toMatch(/read-only/);
  });

  it('take a schedule only from the choices offered, and keep fewer from the next backup', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    expect(await t.backups.setSchedule('o1', 6, 3)).toEqual({ ok: false, message: 'Automatic backups are not set up for this project.' });
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.setSchedule('o1', 5, 3)).toEqual({ ok: false, message: 'That schedule can’t be used.' });
    expect(await t.backups.setSchedule('o1', 6, 0)).toEqual({ ok: false, message: 'That schedule can’t be used.' });
    expect(await t.backups.setSchedule('o1', 6, 3)).toEqual({ ok: true });
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ intervalHours: 6, keep: 3 });
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(archive.pruned.at(-1)).toMatchObject({ keep: 3 });
    // Back up now makes another at once, whatever the interval.
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(archive.writes).toHaveLength(2);
  });

  it('count only the backups still in the folder', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(t.backups.status(t.session)!.automatic!.count).toBe(2);
    rmSync(join(t.folder, archive.writes[0]!.name));
    rmSync(join(t.folder, archive.writes[1]!.name));
    t.close();
    await t.reopen('o2');
    expect(t.backups.status(t.session)!.automatic!.count).toBe(0);
  });

  it('stop when turned off, leaving the backups made, and count them again when the folder is chosen again', async () => {
    const t = setUp();
    const other = temp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    // Another folder for a while, then back.
    await t.backups.setFolder('o1', other);
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ folder: other, count: 0, lastAt: null });
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    await t.backups.setFolder('o1', t.folder);
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ folder: t.folder, count: 1, lastFile: archive.writes[0]!.name });

    expect(await t.backups.turnOff('o1')).toEqual({ ok: true });
    expect(t.backups.status(t.session)!.automatic).toBeNull();
    t.backups.changed(t.session);
    await vi.advanceTimersByTimeAsync(48 * HOUR);
    await settle();
    expect(archive.writes).toHaveLength(2);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: false, message: 'Choose a backup folder first.' });
    // Turned on again with the same folder: the backup made before still counts toward the number kept.
    await t.backups.setFolder('o1', t.folder);
    await t.backups.setSchedule('o1', 24, 1);
    expect(t.backups.status(t.session)!.automatic!.count).toBe(1);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(archive.pruned.at(-1)).toEqual({ folder: t.folder, keep: 1, count: 2 });
  });

  it('carry what is owed across openings: none for a project opened unchanged, one for a change not yet backed up', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    t.close();
    // Opened again in a new app run long after, unchanged: nothing.
    await vi.advanceTimersByTimeAsync(72 * HOUR);
    await t.reopen('o2');
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(1);
    // Saved, then closed before a backup was due.
    t.backups.changed(t.session);
    await settle();
    t.close();
    // Opened again: the save still owed a backup, made at once since the interval passed.
    await t.reopen('o3');
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(2);
    expect((await t.record())!.pending).toBe(false);

    // Saved while a backup is being made, then closed once it is: the save is still owed in the next app run.
    archive.auto = false;
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    const asked = t.backups.backUpNow('o3');
    await settle();
    t.backups.changed(t.session);
    archive.writes[2]!.resolve();
    expect(await asked).toEqual({ ok: true });
    await settle();
    t.close();
    expect((await t.record())!.pending).toBe(true);
    archive.auto = true;
    await t.reopen('o4');
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    // Owed, once the interval since the last has passed.
    expect(archive.writes).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    await settle();
    expect(archive.writes).toHaveLength(4);
  });

  it('record a save made while a backup is being made at once, and a backup asked for that failed as owed', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect((await t.record())!.pending).toBe(false);
    // Asked for with nothing saved since; held while it is made.
    archive.auto = false;
    const asked = t.backups.backUpNow('o1');
    await settle();
    expect((await t.record())!.pending).toBe(false);
    t.backups.changed(t.session);
    await settle();
    // On record before the backup is: the app may stop first.
    expect((await t.record())!.pending).toBe(true);
    archive.writes[1]!.resolve();
    await asked;
    await settle();

    // Nothing saved since, asked for, and failing: retried in the next opening too.
    archive.auto = true;
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    await settle();
    expect((await t.record())!.pending).toBe(false);
    archive.auto = new Error('The drive is full.');
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: false, message: 'The drive is full.' });
    await settle();
    expect((await t.record())!.pending).toBe(true);
  });

  it('record a save made before the record was read, or as the project closed, as owed', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    t.close();
    // Saved as it was closing: the write landed after.
    t.backups.changed(t.session);
    await settle();
    expect((await t.record())!.pending).toBe(true);
    expect(await t.backups.backUpNow('o1')).toMatchObject({ ok: false });

    // Opened again in a new app run: a backup, owed, follows once due. Then saved before the record is read.
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    await t.reopen('o2');
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(2);
    expect((await t.record())!.pending).toBe(false);
    t.close();
    const reopening = t.reopen('o3');
    t.backups.changed(t.session);
    await reopening;
    await settle();
    expect((await t.record())!.pending).toBe(true);
  });

  it('remove older backups only once the newest one’s folder could be synced', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await t.backups.setSchedule('o1', 24, 1);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    archive.synced = false;
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(archive.pruned).toHaveLength(1);
    // Kept, and said to be: the folder may hold more than chosen.
    expect(t.backups.status(t.session)!.automatic!.pruneProblem).toMatch(/were kept: the drive couldn’t confirm/);
    archive.synced = true;
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(archive.pruned.at(-1)).toEqual({ folder: t.folder, keep: 1, count: 3 });
    expect(t.backups.status(t.session)!.automatic!.pruneProblem).toBeNull();
  });

  it('never put back what a look begun before a backup found', async () => {
    // The next look at the folder's drive is held until let go.
    let hold: { release: () => void; promise: Promise<void> } | null = null;
    const t = setUp({
      folderFacts: async () => {
        const held = hold;
        hold = null;
        await held?.promise;
        return { provider: null, sameDisk: false };
      }
    });
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    rmSync(join(t.folder, archive.writes[0]!.name));
    let release = () => undefined as void;
    hold = { release: () => release(), promise: new Promise<void>((r) => (release = r)) };
    // The look a while later begins, finding the backup gone, and is held; a backup is made meanwhile.
    await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
    await settle();
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(t.backups.status(t.session)!.automatic!.count).toBe(1);
    release();
    await settle();
    expect(t.backups.status(t.session)!.automatic!.count).toBe(1);
  });

  it('look at the folder again a while later, and stop counting backups removed there', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(t.backups.status(t.session)!.automatic!.count).toBe(1);
    const told = t.broadcasts();
    rmSync(join(t.folder, archive.writes[0]!.name));
    await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
    await settle();
    expect(t.backups.status(t.session)!.automatic!.count).toBe(0);
    expect(t.broadcasts()).toBeGreaterThan(told);
  });

  it('stop counting a backup changed in place, though its size is the same', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    const file = join(t.folder, archive.writes[0]!.name);
    writeFileSync(file, 'ZIP');
    // Earlier or later than it was written, past what a drive rounds a time to.
    for (const when of [new Date(2020, 0, 1), new Date(Date.now() + 86_400_000)]) {
      utimesSync(file, when, when);
      await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
      await settle();
      expect(t.backups.status(t.session)!.automatic!.count).toBe(0);
    }
  });

  it('look at the folder again while a slow backup is being made', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    archive.auto = false;
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    const making = t.backups.backUpNow('o1');
    await settle();
    expect(archive.writes).toHaveLength(2);
    // The only backup there is moved away while the next is still being made.
    rmSync(join(t.folder, archive.writes[0]!.name));
    await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
    await settle();
    expect(t.backups.status(t.session)!.automatic!.count).toBe(0);
    archive.writes[1]!.resolve();
    expect(await making).toEqual({ ok: true });
    expect(t.backups.status(t.session)!.automatic!.count).toBe(1);
  });

  it('look again at the copies kept off this computer, with no backup folder', async () => {
    let copies: Array<{ kind: 'git'; host: string }> = [{ kind: 'git', host: 'github.com' }];
    const t = setUp({ copies: async () => copies });
    await t.backups.attach(t.session, 'o1');
    await settle();
    expect(t.backups.status(t.session)!.copies).toEqual([{ kind: 'git', host: 'github.com' }]);
    // The branch holding it is gone from the remote since.
    copies = [];
    const told = t.broadcasts();
    await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
    await settle();
    expect(t.backups.status(t.session)!.copies).toEqual([]);
    expect(t.broadcasts()).toBeGreaterThan(told);
    // And every while after.
    copies = [{ kind: 'git', host: 'gitlab.com' }];
    await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
    await settle();
    expect(t.backups.status(t.session)!.copies).toEqual([{ kind: 'git', host: 'gitlab.com' }]);
  });

  it('make no more backups for one whose record couldn’t be written', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    // The records can't be written from here on: a folder where their file was.
    rmSync(t.storeFile);
    mkdirSync(join(t.storeFile, 'in-the-way'), { recursive: true });
    t.backups.changed(t.session);
    await vi.advanceTimersByTimeAsync(24 * HOUR + BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(2);
    expect(t.backups.status(t.session)!.automatic!.count).toBe(2);
    // Not saved since: nothing more is made, however long.
    await vi.advanceTimersByTimeAsync(3 * 24 * HOUR);
    await settle();
    expect(archive.writes).toHaveLength(2);
  });

  it('tell a project opened again while a backup of the opening before was failing that one is owed', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    archive.auto = false;
    const asked = t.backups.backUpNow('o1');
    await settle();
    // Opened again in this app run before the backup under way has given up.
    await t.backups.attach(t.session, 'o2');
    archive.writes[1]!.reject(new Error('The drive went away.'));
    await asked;
    await settle();
    archive.auto = true;
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(3);
  });

  it('keep a backup owed while one is being made, should the app stop before it is written', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    t.backups.changed(t.session);
    archive.auto = false;
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    await settle();
    expect(archive.writes).toHaveLength(2);
    // The app stops here, the second backup unwritten: what the record says is all the next run has.
    expect((await t.record())!.pending).toBe(true);
  });

  it('record a backup that reached the old folder as the folder was changed', async () => {
    const t = setUp();
    const other = temp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    archive.auto = false;
    archive.landsAfterAbort = true;
    const asked = t.backups.backUpNow('o1');
    await settle();
    // Changed while the first is being written: it is called off, but reaches the folder all the same.
    await t.backups.setFolder('o1', other);
    archive.writes[0]!.resolve();
    await asked;
    await settle();
    const record = await t.record();
    expect(record!.files).toEqual([expect.objectContaining({ folder: t.folder, name: archive.writes[0]!.name })]);
    expect(record!.folder).toBe(other);
  });
});
