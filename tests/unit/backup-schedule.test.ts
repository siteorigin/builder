/**
 * When automatic backups are made (#5514): the first once a folder is chosen, then once the interval has passed and
 * the project has been saved or published since the last one began (kept across openings), saves close together
 * making one; never two at once; a failure said and tried again later without stopping anything; and nothing more once
 * the project closes.
 */
import {
  mkdirSync,
  mkdtempSync,
  promises,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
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
  synced: true,
  // The files the site uses the next backups are made without.
  lacking: [] as string[],
  // The files the next backups are made with, of those any can be made without (BackupFile.held): those they lack aside.
  held: [] as string[],
  // Older backups removed by the real pruneBackups, which keeps the newest made with each file the newest lacks.
  realPrune: false
}));

vi.mock('../../src/main/project/backup-archive', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/project/backup-archive')>();
  const { writeFileSync: write, rmSync: rm, statSync: stat } = await import('node:fs');
  const { join: at } = await import('node:path');
  const { createHash } = await import('node:crypto');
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
      return {
        folder: opts.folder,
        name: opts.name,
        size: 3,
        mtime,
        sha256: createHash('sha256').update('zip').digest('hex'),
        at: Date.now(),
        ...(archive.lacking.length ? { lacking: archive.lacking } : {}),
        held: archive.held.filter((p) => !archive.lacking.includes(p)),
        synced: archive.synced
      };
    },
    pruneBackups: async (folder: string, files: Array<{ folder: string; name: string; at: number }>, keeping: number | (() => number)) => {
      if (archive.realPrune) return real.pruneBackups(folder, files as unknown as Parameters<typeof real.pruneBackups>[1], keeping);
      const keep = typeof keeping === 'number' ? keeping : keeping();
      const here = files.filter((f) => f.folder === folder).sort((a, b) => a.at - b.at);
      archive.pruned.push({ folder, keep, count: here.length });
      const gone = here.slice(0, Math.max(0, here.length - keep));
      for (const f of gone) rm(at(folder, f.name), { force: true });
      return { files: files.filter((f) => !gone.includes(f)).sort((a, b) => a.at - b.at), problem: null };
    }
  };
});

const { ProjectBackups, BackupRaced, BACKUP_CONFLICT, BACKUP_SETTLE_MS, BACKUP_RETRY_MS, BACKUP_WAIT_MS, BACKUP_RECHECK_MS } =
  await import('../../src/main/controller/backups');
const { BackupStore } = await import('../../src/main/project/backup-archive');
const { backupSummary } = await import('@shared/backup');

const HOUR = 3_600_000;
/** `n` files of a picture the site shows. */
const pictures = (n: number) => Array.from({ length: n }, (_, i) => `static/assets/kitchen-854c5a0c-${i}w.png`);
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
  archive.lacking = [];
  archive.held = [];
  archive.realPrune = false;
});
afterEach(() => {
  vi.useRealTimers();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

function setUp(
  over: {
    waitReason?: () => string | null;
    missing?: () => string[];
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
      missing: over.missing,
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
    reopen: async (opening: string, before?: (b: InstanceType<typeof ProjectBackups>) => Promise<void>) => {
      open = true;
      t.backups = make();
      if (before) await before(t.backups);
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

  it('keep the backups in the folder while a file is in conflict, and say the one due is held (#6419)', async () => {
    let wait: string | null = null;
    let conflictDuringCopy = false;
    const t = setUp({
      waitReason: () => wait,
      capture: async () => {
        if (!conflictDuringCopy) return;
        // A conflict found as the files are copied: the copy may hold the other version only.
        conflictDuringCopy = false;
        wait = BACKUP_CONFLICT;
        throw new BackupRaced();
      }
    });
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await t.backups.setSchedule('o1', 1, 1);
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(1);
    const kept = readdirSync(t.folder);
    expect(kept).toHaveLength(1);

    // Reopened with a file in conflict, the owner yet to choose: neither Back up now nor the hourly backup makes one.
    wait = BACKUP_CONFLICT;
    t.backups.changed(t.session);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: false, message: BACKUP_CONFLICT });
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    await settle();
    expect(archive.writes).toHaveLength(1);
    expect(readdirSync(t.folder)).toEqual(kept);
    const held = t.backups.status(t.session)!;
    expect(held.automatic).toMatchObject({ waiting: BACKUP_CONFLICT, failure: null });
    expect(backupSummary(held)).toMatchObject({ tone: 'warn', title: 'A backup is due, but it is on hold.' });
    expect(backupSummary(held).advice).toContain(BACKUP_CONFLICT);

    // Chosen: the backup due is made, and nothing is said to be held.
    wait = null;
    await vi.advanceTimersByTimeAsync(BACKUP_WAIT_MS);
    await settle();
    expect(archive.writes).toHaveLength(2);
    expect(t.backups.status(t.session)!.automatic!.waiting).toBeUndefined();
    expect(backupSummary(t.backups.status(t.session)!).title).not.toMatch(/on hold/);

    // A conflict found while the files are copied: the copy is thrown away, the reason said, the backup held.
    await vi.advanceTimersByTimeAsync(HOUR);
    t.backups.changed(t.session);
    conflictDuringCopy = true;
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: false, message: BACKUP_CONFLICT });
    expect(archive.writes).toHaveLength(2);
    expect(t.backups.status(t.session)!.automatic!.failure).toBeNull();
    conflictDuringCopy = true;
    wait = null;
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(2);
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ waiting: BACKUP_CONFLICT, failure: null });

    // Made weekly while it is held: not due for a week, so not said to be held until it is.
    await t.backups.setSchedule('o1', 168, 1);
    expect(t.backups.status(t.session)!.automatic!.waiting).toBeUndefined();
  });

  it('keep the older backups when a file comes into conflict as the newest is made (#6419)', async () => {
    let wait: string | null = null;
    const t = setUp({ waitReason: () => wait });
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await t.backups.setSchedule('o1', 24, 1);
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(readdirSync(t.folder)).toHaveLength(1);

    // Heard of once the files were copied, as the ZIP is written.
    archive.auto = false;
    await vi.advanceTimersByTimeAsync(HOUR);
    const asked = t.backups.backUpNow('o1');
    await settle();
    expect(archive.writes).toHaveLength(2);
    wait = BACKUP_CONFLICT;
    archive.writes[1]!.resolve();
    expect(await asked).toEqual({ ok: true });
    expect(readdirSync(t.folder)).toHaveLength(2);
    expect(archive.pruned).toHaveLength(1);
    expect(t.backups.status(t.session)!.automatic!.pruneProblem).toMatch(/two versions to choose between/);

    // Chosen, and backed up: the older ones go as the number kept says, and nothing more is said of them.
    wait = null;
    archive.auto = true;
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(readdirSync(t.folder)).toHaveLength(1);
    expect(t.backups.status(t.session)!.automatic!.pruneProblem).toBeNull();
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

  it('remove no backup while the number kept recorded can’t be kept, until one is chosen (#6459)', async () => {
    const t = setUp();
    archive.realPrune = true;
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await t.backups.setSchedule('o1', 1, 2);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(readdirSync(t.folder)).toHaveLength(2);
    t.close();
    for (const damaged of [0, -1, 0.5]) {
      // Only the number kept is damaged in the record since, the backups and their records as they were.
      const saved = JSON.parse(readFileSync(t.storeFile, 'utf8'));
      saved.projects[`p1\n${t.project}`].keep = damaged;
      writeFileSync(t.storeFile, JSON.stringify(saved));
      const before = readdirSync(t.folder).sort();
      await t.reopen(`o-${damaged}`);
      const opening = `o-${damaged}`;
      // Said as it is, never shown as a number that would be kept to.
      const auto = t.backups.status(t.session)!.automatic!;
      expect(auto.keep).toBeNull();
      expect(backupSummary({ copies: [], automatic: auto }).advice).toContain(
        'No backup is removed until you choose how many to keep in Backup settings'
      );
      // Made when asked for, and kept with every one before it.
      expect(await t.backups.backUpNow(opening)).toEqual({ ok: true });
      expect(readdirSync(t.folder).sort()).toEqual([...before, archive.writes.at(-1)!.name].sort());
      // Made when due, the same.
      t.backups.changed(t.session);
      await vi.advanceTimersByTimeAsync(2 * HOUR);
      await settle();
      expect(readdirSync(t.folder)).toHaveLength(before.length + 2);
      expect(t.backups.status(t.session)!.automatic).toMatchObject({ keep: null, count: before.length + 2, pruneProblem: null });
      // How often changes, the number kept left as it is.
      expect(await t.backups.setSchedule(opening, 6, null)).toEqual({ ok: true });
      expect(t.backups.status(t.session)!.automatic).toMatchObject({ intervalHours: 6, keep: null });
      expect((await t.record())!.keep).toBe(damaged);
      expect(await t.backups.setSchedule(opening, 1, null)).toEqual({ ok: true });
      t.close();
    }
    // Once a number is chosen, the next backup keeps to it.
    await t.reopen('o2');
    expect(readdirSync(t.folder)).toHaveLength(8);
    expect(await t.backups.setSchedule('o2', 1, 2)).toEqual({ ok: true });
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ keep: 2 });
    expect(await t.backups.backUpNow('o2')).toEqual({ ok: true });
    expect(readdirSync(t.folder).sort()).toEqual(
      archive.writes
        .slice(-2)
        .map((w) => w.name)
        .sort()
    );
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

  it('say the newest backup still in the folder, apart from a newer one gone from it, and when none is left (#6354)', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    const first = t.backups.status(t.session)!.automatic!;
    expect(first).toMatchObject({ newestAt: first.lastAt, newestFile: archive.writes[0]!.name, newerMissing: false, count: 1 });
    await vi.advanceTimersByTimeAsync(HOUR);
    // The newest lacks a file the site uses: said only while it is the newest there is to recover from.
    archive.lacking = pictures(1);
    expect((await t.backups.backUpNow('o1')).ok).toBe(true);
    const second = t.backups.status(t.session)!.automatic!;
    expect(second.lastAt).toBeGreaterThan(first.lastAt!);
    expect(second).toMatchObject({ newestAt: second.lastAt, newestFile: archive.writes[1]!.name, newerMissing: false, lacking: 1 });

    // A sync moved the newest one out while the project was closed.
    t.close();
    const [older, newer] = archive.writes.map((w) => join(t.folder, w.name));
    const away = join(temp(), 'newer.zip');
    renameSync(newer!, away);
    await t.reopen('o2');
    expect(t.backups.status(t.session)!.automatic).toMatchObject({
      lastAt: second.lastAt,
      newestAt: first.lastAt,
      newestFile: archive.writes[0]!.name,
      newerMissing: true,
      count: 1,
      lacking: 0
    });
    // Put back, as the folder is looked at again: the newest there is once more. Only an older one gone says nothing.
    renameSync(away, newer!);
    rmSync(older!);
    await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
    await settle();
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ newestAt: second.lastAt, newerMissing: false, count: 1 });
    rmSync(newer!);
    await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
    await settle();
    expect(t.backups.status(t.session)!.automatic).toMatchObject({
      lastAt: second.lastAt,
      newestAt: null,
      newestFile: null,
      newerMissing: false,
      count: 0,
      lacking: 0
    });
  });

  it('say what the newest backup still in the folder lacks, and the one before it with that (#6354)', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    archive.held = pictures(2);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    archive.held = [];
    archive.lacking = pictures(2);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect((await t.backups.backUpNow('o1')).ok).toBe(true);
    archive.lacking = [];
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ lacking: 0, lastWith: [], count: 3 });
    const [complete, without, whole] = archive.writes.map((w) => w.name);
    rmSync(join(t.folder, whole!));
    await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
    await settle();
    expect(t.backups.status(t.session)!.automatic).toMatchObject({
      newestFile: without,
      newerMissing: true,
      count: 2,
      lacking: 2,
      lastWith: [complete],
      unheld: 0
    });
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
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ folder: t.folder, count: 1, newestFile: archive.writes[0]!.name });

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

  it('owe a backup for a save finished as a project opened, though that opening is never followed (#6355)', async () => {
    const t = setUp();
    // No record kept by this folder (none set up, or a moved folder's not given to it): not on record (#6494).
    expect(await t.backups.owed(t.session)).toBe(false);
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    t.close();
    expect((await t.record())!.pending).toBe(false);
    // Opened again, finishing a save, with the records unwritable (a full disk): said, so the note that the backup is
    // owed stays in the project for the next opening (#6494).
    const rename = promises.rename.bind(promises);
    const spy = vi.spyOn(promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === t.storeFile) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      return rename(from, to);
    });
    try {
      await expect(t.backups.owed(t.session)).rejects.toThrow(/ENOSPC/);
    } finally {
      spy.mockRestore();
    }
    // Opened again, finishing a save, then dropped before its backups were followed (another project kept open).
    expect(await t.backups.owed(t.session)).toBe(true);
    expect((await t.record())!.pending).toBe(true);
    // Opened again once the interval passed: the save is backed up.
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    await t.reopen('o2');
    await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
    await settle();
    expect(archive.writes).toHaveLength(2);
    expect((await t.record())!.pending).toBe(false);
    // One open read-only owes nothing, and puts nothing on record.
    expect(await t.backups.owed({ ...t.session, readOnly: { reason: 'Another app has it.' } })).toBe(false);
    expect((await t.record())!.pending).toBe(false);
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

  it('say a record of backups that couldn’t be forgotten for a folder as the app’s own, never the folder’s (#6439)', async () => {
    const t = setUp();
    // Can't be read: a folder where the file is.
    mkdirSync(t.storeFile);
    const e = await t.backups.forgetFolder(t.project, t.folder).catch((x: unknown) => x);
    expect((e as Error).message).toMatch(/^SiteOrigin Studio couldn’t update its record of automatic backups\. ./);
    // No code a ZIP file's unpacking would read as the chosen folder's (a disk full, a permission missing).
    expect((e as NodeJS.ErrnoException).code).toBeUndefined();
  });

  it('put back what was set aside when the copy can’t be marked, said as the folder’s own (#6533)', async () => {
    const t = setUp();
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    const before = await t.record();
    expect(before).not.toBeNull();
    // The unpacked copy's folder can't take its mark: a file where its folder would be.
    const staged = join(temp(), 'staged');
    writeFileSync(staged, '');
    const e = await t.backups.forgetFolder(t.project, staged).catch((x: unknown) => x);
    expect((e as NodeJS.ErrnoException).code).toBe('ENOTDIR');
    expect(await t.record()).toEqual(before);
    expect(JSON.parse(readFileSync(t.storeFile, 'utf8')).claims).toBeUndefined();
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

  it('keep the last complete backup, and say so, while each new one is made without files the site uses (#6349)', async () => {
    const t = setUp();
    archive.realPrune = true;
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await t.backups.setSchedule('o1', 24, 1);
    archive.held = pictures(10);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    const complete = archive.writes[0]!.name;
    // Ten files of a picture the site shows went missing (a sync cut short): every backup after lacks them.
    archive.lacking = pictures(10);
    for (let i = 0; i < 2; i++) {
      const r = await t.backups.backUpNow('o1');
      expect(r).toEqual({ ok: true, warning: expect.stringContaining('made without 10 files the site uses') });
      expect(r.ok && r.warning).toContain(`The last backup made with them, ${complete}, is kept as well`);
    }
    // The complete one and the newest are in the folder; the incomplete one between them went.
    expect(readdirSync(t.folder).sort()).toEqual([complete, archive.writes[2]!.name].sort());
    const auto = t.backups.status(t.session)!.automatic!;
    expect(auto).toMatchObject({ lacking: 10, lastWith: [complete], unheld: 0, count: 2 });
    expect(backupSummary({ copies: [], automatic: auto })).toMatchObject({
      tone: 'warn',
      title: 'The newest backup is missing 10 files the site uses.'
    });
    // Removed by hand since: it is named no longer, though it is still recorded.
    rmSync(join(t.folder, complete));
    const r = await t.backups.backUpNow('o1');
    expect(r.ok && r.warning).toContain('No backup this computer made in the folder has them.');
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ lacking: 10, lastWith: [], unheld: 10 });
    // The files are back: the next backup has them, and the one kept for them goes.
    archive.lacking = [];
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(readdirSync(t.folder)).toEqual([archive.writes[4]!.name]);
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ lacking: 0, lastWith: [], unheld: 0, count: 1 });
  });

  it('record and say that the backup kept for files the newest lacks couldn’t be checked, until it is (#6433)', async () => {
    const t = setUp();
    archive.realPrune = true;
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await t.backups.setSchedule('o1', 24, 1);
    archive.held = pictures(2);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    const complete = archive.writes[0]!.name;
    archive.lacking = pictures(2);
    // The complete one is held online only: no block of it on this drive.
    const real = promises.lstat.bind(promises);
    const spy = vi.spyOn(promises, 'lstat').mockImplementation((async (p: string, ...rest: unknown[]) => {
      const st = await (real as (...a: unknown[]) => Promise<object>)(p, ...rest);
      return p.endsWith(complete) ? Object.assign(st, { blocks: 0 }) : st;
    }) as typeof promises.lstat);
    try {
      const r = await t.backups.backUpNow('o1');
      expect(r.ok && r.warning).toContain(`${complete} couldn’t be read to check that it is undamaged: it may be held online only.`);
    } finally {
      spy.mockRestore();
    }
    const auto = t.backups.status(t.session)!.automatic!;
    expect(auto).toMatchObject({ lastWith: [complete], unsure: [complete], unheld: 0 });
    expect(backupSummary({ copies: [], automatic: auto }).facts).toContainEqual(
      expect.objectContaining({ label: 'With the missing files', value: complete, note: 'it couldn’t be checked', noteWarn: true })
    );
    // On the drive again: read and found as written when the next is made, and no longer said to be unchecked.
    const r = await t.backups.backUpNow('o1');
    expect(r.ok && r.warning).not.toContain('couldn’t be read');
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ lastWith: [complete], unheld: 0 });
    expect(t.backups.status(t.session)!.automatic).not.toHaveProperty('unsure');
  });

  it('count the documents the project holds that its folder is missing among what a backup lacks (#6376)', async () => {
    let missing: string[] = [];
    const t = setUp({ missing: () => missing });
    archive.realPrune = true;
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await t.backups.setSchedule('o1', 24, 1);
    const posts = ['siteorigin/collections/posts/entries/opening-hours.json', 'siteorigin/collections/posts/entries/reservations.json'];
    archive.held = [...posts, ...pictures(3)];
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    const complete = archive.writes[0]!.name;
    // Two posts went missing while the project was closed, and are held as last saved: every backup after lacks them,
    // counted with the picture files it lacks.
    missing = posts;
    archive.held = pictures(3);
    archive.lacking = pictures(3);
    for (let i = 0; i < 2; i++) {
      const r = await t.backups.backUpNow('o1');
      expect(r).toEqual({ ok: true, warning: expect.stringContaining('made without 5 files the site uses') });
      expect(r.ok && r.warning).toContain(`The last backup made with them, ${complete}, is kept as well`);
    }
    expect(readdirSync(t.folder).sort()).toEqual([complete, archive.writes[2]!.name].sort());
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ lacking: 5, lastWith: [complete], unheld: 0, count: 2 });
    // Put back or kept deleted in Project health: the next backup has every document, and the one kept for them goes.
    missing = [];
    archive.held = [...posts, ...pictures(3)];
    archive.lacking = [];
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(readdirSync(t.folder)).toEqual([archive.writes[3]!.name]);
    // Said missing as it was copied, but put back in time for the copy: the backup holds it, and lacks nothing.
    missing = [posts[0]!];
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
  });

  it('keep and name the backup that holds a missing picture, never a later one of a version without it (#6530)', async () => {
    const t = setUp();
    archive.realPrune = true;
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await t.backups.setSchedule('o1', 24, 2);
    archive.held = pictures(8);
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    const withPicture = archive.writes[0]!.name;
    // The version from before the picture was imported, restored: its backup holds none of the picture's files.
    archive.held = [];
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    const before = archive.writes[1]!.name;
    // The picture's version restored with its files gone: the backup with them is kept past the two, and named.
    archive.lacking = pictures(8);
    const r = await t.backups.backUpNow('o1');
    expect(r.ok && r.warning).toContain(`The last backup made with them, ${withPicture}, is kept as well`);
    expect(readdirSync(t.folder).sort()).toEqual([withPicture, before, archive.writes[2]!.name].sort());
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ lacking: 8, lastWith: [withPicture], unheld: 0, count: 3 });
  });

  it('keep the last backup made with each missing post, though it lacks another post that went missing before (#6475)', async () => {
    const winter = 'siteorigin/collections/posts/entries/winter-supper.json';
    const beacon = 'siteorigin/collections/posts/entries/beacon-watch.json';
    let missing: string[] = [];
    const t = setUp({ missing: () => missing });
    archive.realPrune = true;
    await t.backups.attach(t.session, 'o1');
    await t.backups.setFolder('o1', t.folder);
    await t.backups.setSchedule('o1', 24, 1);
    archive.held = [winter];
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    const complete = archive.writes[0]!.name;
    // Winter supper set aside: the backup made has Beacon watch, written since the complete one.
    missing = [winter];
    archive.held = [beacon];
    let r = await t.backups.backUpNow('o1');
    expect(r.ok && r.warning).toContain(`The last backup made with it, ${complete}, is kept as well until a backup has it again.`);
    const withBeacon = archive.writes[1]!.name;
    // Winter supper put back and Beacon watch set aside: the only backup with Beacon watch stays, and the complete one,
    // which predates it, goes.
    missing = [beacon];
    archive.held = [winter];
    for (let i = 0; i < 2; i++) {
      r = await t.backups.backUpNow('o1');
      expect(r.ok && r.warning).toContain(`The last backup made with it, ${withBeacon}, is kept as well until a backup has it again.`);
      expect(readdirSync(t.folder).sort()).toEqual([withBeacon, archive.writes.at(-1)!.name].sort());
    }
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ lacking: 1, lastWith: [withBeacon], unheld: 0, count: 2 });
    // Beacon watch put back: the next backup has both, and only it is kept.
    missing = [];
    archive.held = [winter, beacon];
    expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
    expect(readdirSync(t.folder)).toEqual([archive.writes.at(-1)!.name]);
    expect(t.backups.status(t.session)!.automatic).toMatchObject({ lacking: 0, lastWith: [], unheld: 0, count: 1 });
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

  it.each([false, true])(
    'say backup records that couldn’t be read whole, change nothing in them, and take them again once they can (#6462, missing a while first: %s)',
    async (missingFirst) => {
      const t = setUp();
      await t.backups.attach(t.session, 'o1');
      await t.backups.setFolder('o1', t.folder);
      expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
      t.close();
      const whole = readFileSync(t.storeFile, 'utf8');
      // Cut short as the next app run opens the project.
      writeFileSync(t.storeFile, whole.slice(0, -23));
      await t.reopen('o2');
      const status = t.backups.status(t.session)!;
      expect(status.unreadable).toMatch(/^This computer’s backup settings couldn’t be read \(the file isn’t whole\)/);
      expect(backupSummary(status)).toMatchObject({ tone: 'danger', title: 'Backup settings can’t be changed for now.' });
      // Nothing the author asks for is written over them.
      expect(await t.backups.setFolder('o2', t.folder)).toMatchObject({ ok: false, message: status.unreadable });
      // A save while they can't be read is owed all the same, though nothing can be written yet.
      t.backups.changed(t.session);
      await settle();
      expect(readFileSync(t.storeFile, 'utf8')).toBe(whole.slice(0, -23));
      if (missingFirst) {
        // Moved away while it is set right: no records for a while, and none written in their place.
        rmSync(t.storeFile);
        await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
        await settle();
        expect(t.backups.status(t.session)!.unreadable).toBeUndefined();
        expect(() => readFileSync(t.storeFile)).toThrow();
      }
      // Whole again: the next look takes the record with no problem said, keeps the save as owed, and backs it up when due.
      writeFileSync(t.storeFile, whole);
      await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
      await settle();
      const now = t.backups.status(t.session)!;
      expect(now.unreadable).toBeUndefined();
      expect(now.automatic).toMatchObject({ folder: t.folder, count: 1 });
      expect(await t.record()).toMatchObject({ folder: t.folder, intervalHours: 24, pending: true });
      await vi.advanceTimersByTimeAsync(24 * HOUR);
      await settle();
      expect(archive.writes).toHaveLength(2);
    }
  );

  it.each([false, true])(
    'make the backup owed once records that couldn’t be read as the project opened can be, with nothing saved meanwhile (#6467, overdue: %s)',
    async (overdue) => {
      const t = setUp();
      await t.backups.attach(t.session, 'o1');
      await t.backups.setFolder('o1', t.folder);
      expect(await t.backups.setSchedule('o1', 1, 2)).toEqual({ ok: true });
      expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
      const lastAt = Date.now();
      // Saved after the backup, then closed before the next was due: owed on record for the next opening.
      t.backups.changed(t.session);
      await settle();
      t.close();
      await settle();
      expect(await t.record()).toMatchObject({ intervalHours: 1, keep: 2, pending: true });
      if (overdue) await vi.advanceTimersByTimeAsync(2 * HOUR);
      // The opening's reads of this computer's records fail (EIO); every read after them works.
      const real = promises.readFile;
      let failed = 0;
      const spy = vi.spyOn(promises, 'readFile').mockImplementation(((file: Parameters<typeof real>[0], ...rest: unknown[]) => {
        if (file === t.storeFile && failed < 2) {
          failed++;
          return Promise.reject(Object.assign(new Error(`EIO: i/o error, open '${t.storeFile}'`), { code: 'EIO' }));
        }
        return (real as (...a: unknown[]) => Promise<unknown>)(file, ...rest);
      }) as typeof real);
      try {
        await t.reopen('o2');
        expect(failed).toBe(2);
        // Paused, and said to be: never shown as backups not set up.
        const paused = t.backups.status(t.session)!;
        expect(paused.automatic).toBeNull();
        expect(paused.unreadable).toMatch(/couldn’t be read \(EIO\)/);
        expect(backupSummary(paused)).toMatchObject({ tone: 'danger', title: 'Backup settings can’t be changed for now.' });
        await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
        await settle();
        const back = t.backups.status(t.session)!;
        expect(back.unreadable).toBeUndefined();
        expect(back.automatic).toMatchObject({ folder: t.folder, intervalHours: 1, keep: 2, count: 1 });
        if (overdue) {
          // Due long ago: made a moment after the records are read again, with no save and no restart.
          await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
          await settle();
          expect(archive.writes).toHaveLength(2);
        } else {
          // Made once the hour has passed since the last one, with no save and no restart.
          expect(archive.writes).toHaveLength(1);
          await vi.advanceTimersByTimeAsync(lastAt + HOUR - Date.now() + BACKUP_SETTLE_MS);
          await settle();
          expect(archive.writes).toHaveLength(2);
        }
        expect(await t.record()).toMatchObject({ intervalHours: 1, keep: 2, pending: false });
        expect(readdirSync(t.folder).filter((f) => f.endsWith('.zip'))).toHaveLength(2);
      } finally {
        spy.mockRestore();
      }
    }
  );

  it.each([
    { codes: ['EIO'], closed: false },
    { codes: ['EIO', 'EIO'], closed: false },
    // Then missing a while as the next look moves it: moved once it is back, never given up on.
    { codes: ['EIO', 'EIO', 'EIO', 'EIO', 'ENOENT'], closed: false },
    // Closed before it could be moved: another copy may be in the folder when it opens again, so it isn't moved there.
    { codes: ['EIO', 'EIO'], closed: true }
  ])(
    'move the record of a project found moved once the records can be read, saying it isn’t backed up until then (#6467, %o)',
    async ({ codes, closed }) => {
      const t = setUp();
      await t.backups.attach(t.session, 'o1');
      await t.backups.setFolder('o1', t.folder);
      expect(await t.backups.setSchedule('o1', 1, 2)).toEqual({ ok: true });
      expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
      t.backups.changed(t.session);
      await settle();
      t.close();
      await settle();
      await vi.advanceTimersByTimeAsync(2 * HOUR);
      // Found in another folder (Find folder…) while this computer's records can't be read for a moment.
      const from = t.project;
      const to = temp();
      t.session.dir = to;
      const real = promises.readFile;
      let failed = 0;
      const spy = vi.spyOn(promises, 'readFile').mockImplementation(((file: Parameters<typeof real>[0], ...rest: unknown[]) => {
        if (file === t.storeFile && failed < codes.length) {
          const code = codes[failed++]!;
          return Promise.reject(Object.assign(new Error(`${code}: open '${t.storeFile}'`), { code }));
        }
        return (real as (...a: unknown[]) => Promise<unknown>)(file, ...rest);
      }) as typeof real);
      try {
        await t.reopen('o2', async (b) => {
          await expect(b.moved('p1', from, to, t.session)).rejects.toThrow(/couldn’t be read \(EIO\)/);
        });
        // The move, then the opening's move and its two reads.
        expect(failed).toBe(Math.min(codes.length, 4));
        if (codes.length > 1) {
          // Not moved as it opened either: not set up here yet, and said so, never offered as backups to set up.
          const paused = t.backups.status(t.session)!;
          expect(paused.automatic).toBeNull();
          expect(paused.unreadable).toMatch(/^This project’s automatic backups were set up in the folder it was in before, .*\(EIO\)/);
          expect(backupSummary(paused)).toMatchObject({ tone: 'danger' });
          await settle();
          expect(archive.writes).toHaveLength(1);
          if (closed) {
            t.close();
            await settle();
            const copy = { ...t.session };
            await t.backups.attach(copy, 'o3');
            await settle();
            expect(t.backups.status(copy)).toMatchObject({ automatic: null });
            expect(t.backups.status(copy)!.unreadable).toBeUndefined();
            expect(await new BackupStore(() => t.storeFile).get(`p1\n${from}`)).toMatchObject({ pending: true });
            expect(archive.writes).toHaveLength(1);
            return;
          }
          await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
          await settle();
          if (codes.length > 4) {
            expect(failed).toBe(5);
            expect(t.backups.status(t.session)!.automatic).toBeNull();
            expect(archive.writes).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(BACKUP_RECHECK_MS);
            await settle();
          }
        }
        // Moved (as it opened, once the records could be read), and the backup it owes made a moment later, with no
        // save and no restart.
        const back = t.backups.status(t.session)!;
        expect(back.unreadable).toBeUndefined();
        expect(back.automatic).toMatchObject({ folder: t.folder, intervalHours: 1, keep: 2, count: 1 });
        await vi.advanceTimersByTimeAsync(BACKUP_SETTLE_MS);
        await settle();
        expect(archive.writes).toHaveLength(2);
        const store = new BackupStore(() => t.storeFile);
        expect(await store.get(`p1\n${from}`)).toBeNull();
        expect(await store.get(`p1\n${to}`)).toMatchObject({ folder: t.folder, intervalHours: 1, keep: 2, pending: false });
      } finally {
        spy.mockRestore();
      }
    }
  );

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
      expect(t.backups.status(t.session)!.automatic).toMatchObject({ count: 0, newestAt: null, newestFile: null });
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

  it('put a backup owed on record once the records can be written again, and say it isn’t until then (#6453)', async () => {
    const t = setUp();
    // Studio's records can't be written while `full`: the rename onto their file fails, as on a full disk.
    let full = false;
    let refused = 0;
    const rename = promises.rename.bind(promises);
    const spy = vi.spyOn(promises, 'rename').mockImplementation(async (from, to) => {
      if (full && String(to) === t.storeFile) {
        refused++;
        throw Object.assign(new Error(`ENOSPC: no space left on device, rename '${String(from)}' -> '${String(to)}'`), { code: 'ENOSPC' });
      }
      return rename(from, to);
    });
    /** `step` run with the disk full, until a write of the records has been refused. */
    const whileFull = async (step: () => unknown) => {
      const was = refused;
      full = true;
      await step();
      for (let i = 0; i < 100 && refused === was; i++) await settle(20);
      await settle();
      full = false;
      expect(refused).toBeGreaterThan(was);
    };
    try {
      await t.backups.attach(t.session, 'o1');
      await t.backups.setFolder('o1', t.folder);
      expect(await t.backups.backUpNow('o1')).toEqual({ ok: true });
      await settle();
      const unrecorded = () => t.backups.status(t.session)!.automatic!.unrecorded;
      const said = /couldn’t record that the changes saved since the last backup still need one \(ENOSPC\)/;

      // One write fails, for the first save only.
      await whileFull(() => t.backups.changed(t.session));
      expect((await t.record())!.pending).toBe(false);
      expect(unrecorded()).toMatch(said);
      expect(backupSummary(t.backups.status(t.session)!)).toMatchObject({
        tone: 'warn',
        title: 'A backup is owed, but couldn’t be recorded.'
      });
      // A later save, with the records writable again: on record at once, and no longer said.
      t.backups.changed(t.session);
      await settle();
      expect((await t.record())!.pending).toBe(true);
      expect(unrecorded()).toBeUndefined();
      // Owed across a restart before it is due: the next run makes it, with no save after.
      await vi.advanceTimersByTimeAsync(HOUR);
      t.close();
      await t.reopen('o2');
      await vi.advanceTimersByTimeAsync(24 * HOUR);
      await settle();
      expect(archive.writes).toHaveLength(2);
      expect((await t.record())!.pending).toBe(false);

      // With no later save: tried again a while later, said until the records can be written.
      await whileFull(() => t.backups.changed(t.session));
      await whileFull(() => vi.advanceTimersByTimeAsync(BACKUP_WAIT_MS));
      expect(unrecorded()).toMatch(said);
      await vi.advanceTimersByTimeAsync(BACKUP_WAIT_MS);
      await settle();
      expect((await t.record())!.pending).toBe(true);
      expect(unrecorded()).toBeUndefined();

      // Closed while it can't be recorded, the records writable again as it closes: written then.
      await vi.advanceTimersByTimeAsync(24 * HOUR);
      await settle();
      expect(archive.writes).toHaveLength(3);
      expect((await t.record())!.pending).toBe(false);
      await whileFull(() => t.backups.changed(t.session));
      expect(unrecorded()).toMatch(said);
      t.close();
      await settle();
      expect((await t.record())!.pending).toBe(true);

      // Closed while it can't be recorded, and opened again in the same app run: written once it can be, with no save.
      await t.reopen('o3');
      await vi.advanceTimersByTimeAsync(24 * HOUR);
      await settle();
      expect((await t.record())!.pending).toBe(false);
      await whileFull(async () => {
        t.backups.changed(t.session);
        await settle();
        t.close();
      });
      expect((await t.record())!.pending).toBe(false);
      await t.backups.attach(t.session, 'o4');
      await settle();
      expect((await t.record())!.pending).toBe(true);
    } finally {
      spy.mockRestore();
    }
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
