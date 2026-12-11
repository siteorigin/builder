/**
 * The open project's automatic backups (#5514) and whether it has a copy off this computer at all: what Project health
 * and Saved versions say (BackupStatus), and the backups themselves (project/backup-archive.ts).
 *
 * A backup is made once the interval set has passed since the last one and the project has been saved or published
 * since that backup began (kept across openings, so opening a project unchanged makes none): saves within a few
 * seconds of each other make one backup, and a backup is never made while another is. The project's files are copied
 * without holding its writer queue (BackupDeps.capture), so a large project's copy never holds a save or a close; a copy
 * a save landed during is thrown away and made again. The ZIP is made, checked and written to the backup folder
 * without it too, so a backup folder that is slow or gone never holds editing. A backup that fails is said in the
 * status (the editor tells the author once, as it starts failing) and tried again a while later; nothing else stops.
 *
 * No electron import: the controller passes in what it needs (BackupDeps), so the schedule is tested on its own.
 */
import { promises as fs } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AutomaticBackup, BackupStatus, OffMachineCopy } from '@shared/backup';
import { DEFAULT_BACKUP_INTERVAL, DEFAULT_BACKUP_KEEP, isBackupInterval, isBackupKeep } from '@shared/backup';
import {
  asWritten,
  backupKey,
  clearStaging,
  backupName,
  filesIn,
  pruneBackups,
  writeBackup,
  type BackupRecord,
  type BackupStore
} from '../project/backup-archive';
import { isWithin } from '../project/backup-status';

/** What a backup reads of the open project (ProjectSession has all of it). */
export interface BackupSession {
  readonly dir: string;
  readonly readOnly: unknown;
  readonly state: { readonly site: { readonly name: string }; readonly manifest: { readonly projectId: string } };
}

/** The project changed while its files were being copied: the copy is thrown away and made again, nothing failed. */
/** Copies in a row the project changed during before that is said as a failure. */
const RACES_SAID = 3;
const KEPT_CHANGING =
  'The project kept changing while it was being copied, so it wasn’t backed up. Another app may be writing to a file in the project all the time.';

/** Why older backups were kept: the folder couldn't say the newest one's name is on its drive. */
const UNSYNCED = (folder: string) =>
  `Older backups in ${folder} were kept: the drive couldn’t confirm the newest one was saved, so the folder may hold more than you chose.`;

export class BackupRaced extends Error {
  constructor() {
    super('The project changed while it was being backed up.');
  }
}

export interface BackupDeps {
  store: BackupStore;
  /** Whether `s` is still the open project, and not closing. */
  isOpen(s: BackupSession): boolean;
  /** Why a backup should wait (the AI at work, a save that didn't finish), or null. */
  waitReason(s: BackupSession): string | null;
  /**
   * Copy the project's files into `dest`, as Duplicate project copies it, without holding the project while the files
   * are copied. Throws BackupRaced when the project changed meanwhile.
   */
  capture(s: BackupSession, dest: string, signal: AbortSignal): Promise<void>;
  /** Send the editor the snapshot again, the status having changed. */
  broadcast(): void;
  /** The copies off this computer the project's folder has. */
  copies(dir: string): Promise<OffMachineCopy[]>;
  /** The cloud drive a folder is synced by, and whether it is on the same disk as the project (null: can't tell). */
  folderFacts(folder: string, dir: string): Promise<{ provider: string | null; sameDisk: boolean | null }>;
  /**
   * A folder of this app's own where a ZIP is made and checked before it goes to the backup folder, cleared as the app
   * starts (what a backup the app quit during left); the system's temporary folder when there is none.
   */
  scratch?: string;
  platform?: NodeJS.Platform;
}

/** Saves this close together make one backup. */
export const BACKUP_SETTLE_MS = 10_000;
/** A backup that failed is tried again after this long, or the interval if that is shorter. */
export const BACKUP_RETRY_MS = 10 * 60_000;
/** A backup asked to wait (the AI at work, a save that didn't finish) is looked at again after this long. */
export const BACKUP_WAIT_MS = 60_000;
/** The backup folder is looked at again this often while the project is open: backups removed there stop counting. */
export const BACKUP_RECHECK_MS = 15 * 60_000;
const HOUR = 3_600_000;

export type BackupResult = { ok: true } | { ok: false; message: string };

const CALLED_OFF = 'The backup was called off: the project closed, or its backups were changed.';
const INSIDE = 'Choose a folder outside the project: a backup inside it would be copied into every backup after it.';
const REOPENED = 'The project was closed or opened again. Try again.';

interface Opening {
  session: BackupSession;
  opening: string;
  key: string;
  record: BackupRecord | null;
  copies: OffMachineCopy[];
  folder: { provider: string | null; sameDisk: boolean | null };
  /** How many of the backups recorded in the folder are there, as last looked at. */
  present: number;
  /** Saved or published since the last backup began, so one is owed (BackupRecord.pending holds it until one is recorded). */
  pending: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** When the backup folder is looked at again. */
  recheck: ReturnType<typeof setTimeout> | null;
  running: AbortController | null;
  /** The record and the folders have been looked at once. */
  checked: boolean;
  /** Counts each look at the folder (BackupFolder.look): only the newest one's findings are kept. */
  looks: number;
  /** Automatic copies in a row the project changed during (RACES_SAID). */
  races: number;
}

export class ProjectBackups {
  private current: Opening | null = null;
  /**
   * The opening followed last, once it is not: a write landing as it closed still leaves a backup owed. Held weakly, so
   * a closed project's session is never kept for it.
   */
  private closed: { session: WeakRef<BackupSession>; key: string } | null = null;

  constructor(private readonly deps: BackupDeps) {
    // What backups the app quit during left in its own staging folder, cleared before any backup starts.
    if (deps.scratch) this.ready = clearStaging(deps.scratch).catch(() => undefined);
  }

  /** Once the staging folder is cleared: every backup waits for it. */
  private ready: Promise<void> = Promise.resolve();

  private get platform() {
    return this.deps.platform ?? process.platform;
  }

  /** Start following the project opened as `opening`: what it has off this computer is looked at, and its backups planned. */
  async attach(session: BackupSession, opening: string): Promise<void> {
    this.detachAll();
    const o: Opening = {
      session,
      opening,
      key: backupKey(session.state.manifest.projectId, session.dir),
      record: null,
      copies: [],
      folder: { provider: null, sameDisk: null },
      present: 0,
      pending: false,
      timer: null,
      recheck: null,
      running: null,
      checked: false,
      looks: 0,
      races: 0
    };
    this.current = o;
    await this.refresh(o);
  }

  /** The project `s` is closing (or closed): no backup is planned for it, and one being made is called off. */
  detach(s: BackupSession): void {
    if (this.current?.session === s) this.detachAll();
  }

  private detachAll() {
    const o = this.current;
    if (!o) return;
    this.current = null;
    this.closed = { session: new WeakRef(o.session), key: o.key };
    this.stop(o);
    if (o.recheck) clearTimeout(o.recheck);
    o.recheck = null;
  }

  /** No backup planned, and the one being made called off. */
  private stop(o: Opening) {
    if (o.timer) clearTimeout(o.timer);
    o.timer = null;
    o.running?.abort();
  }

  /** The project was saved (or changed on disk): a backup is planned for when it is due. */
  changed(s: BackupSession): void {
    const o = this.current;
    if (s.readOnly) return;
    if (o?.session !== s) {
      // Closed as the write landed: owed in the next opening, and in one that has read the record already.
      const closed = this.closed;
      if (!closed || closed.session.deref() !== s) return;
      void this.deps.store.update(closed.key, (r) => (r && !r.pending ? { ...r, pending: true } : r)).catch(() => undefined);
      if (o && o.key === closed.key && !o.pending) {
        o.pending = true;
        this.schedule(o);
      }
      return;
    }
    if (!o.pending) {
      o.pending = true;
      // Kept for the next opening, so a change made now is backed up even if the project closes before it is due (and
      // even before the record has been read: the store's update reads it first).
      void this.deps.store.update(o.key, (r) => (r ? { ...r, pending: true } : r)).catch(() => undefined);
    }
    this.schedule(o);
  }

  /** The website was published: as a save, a backup follows once it is due. */
  published(s: BackupSession): void {
    this.changed(s);
  }

  /** What the snapshot says of the project's copies off this computer, while `s` is the project followed. */
  status(s: BackupSession): BackupStatus | undefined {
    const o = this.current;
    if (o?.session !== s) return undefined;
    const r = o.record;
    const files = r ? filesIn(r, r.folder) : [];
    const automatic: AutomaticBackup | null =
      r && r.folder !== null
        ? {
            folder: r.folder,
            intervalHours: r.intervalHours,
            keep: r.keep,
            provider: o.folder.provider,
            sameDisk: o.folder.sameDisk,
            lastAt: r.lastAt,
            lastFile: files.length ? files[files.length - 1]!.name : null,
            count: Math.min(o.present, files.length),
            failure: r.failure,
            pruneProblem: r.pruneProblem,
            running: !!o.running
          }
        : null;
    return {
      copies: o.copies,
      automatic,
      ...(s.readOnly ? { unavailable: 'This project is open read-only, so this computer doesn’t back it up.' } : {}),
      ...(o.checked ? {} : { checking: true as const })
    };
  }

  /** The opening `opening` if it is the one followed and backups can be changed in it, or why not. */
  private writable(opening: unknown): Opening | string {
    const o = this.current;
    if (!o || typeof opening !== 'string' || o.opening !== opening || !this.deps.isOpen(o.session)) return REOPENED;
    if (o.session.readOnly) return 'This project is open read-only, so its backups can’t be set up here.';
    return o;
  }

  /** Whether `folder`, as it is now (a link followed), is inside the project. */
  private async inside(folder: string, dir: string): Promise<boolean> {
    const [at, project] = await Promise.all([fs.realpath(folder).catch(() => resolve(folder)), fs.realpath(dir).catch(() => dir)]);
    return isWithin(at, project, this.platform);
  }

  /**
   * Back the project up to `folder` from now on (a folder the author chose), with the interval and number kept so far,
   * or the defaults. The first backup follows a moment later. A folder inside the project is refused: each backup would
   * hold the ones before it. Backups recorded in that folder before (it was chosen once already) still count.
   */
  async setFolder(opening: unknown, folder: unknown): Promise<BackupResult> {
    const o = this.writable(opening);
    if (typeof o === 'string') return { ok: false, message: o };
    if (typeof folder !== 'string' || !folder) return { ok: false, message: 'No folder was chosen.' };
    const at = await fs.realpath(folder).catch(() => resolve(folder));
    if (await this.inside(at, o.session.dir)) return { ok: false, message: INSIDE };
    if (this.current !== o) return { ok: false, message: REOPENED };
    // Nothing planned or under way for the folder before goes on: it would be counted for no folder.
    this.stop(o);
    let next: BackupRecord | null;
    try {
      next = await this.deps.store.update(
        o.key,
        (r) => {
          const files = r?.files ?? [];
          const there = files.filter((f) => f.folder === at);
          return {
            folder: at,
            intervalHours: r?.intervalHours ?? DEFAULT_BACKUP_INTERVAL,
            keep: r?.keep ?? DEFAULT_BACKUP_KEEP,
            lastAt: there.length ? there[there.length - 1]!.at : null,
            failure: null,
            pruneProblem: null,
            // The first backup in this folder is made whatever was saved: it may hold none of the project as it is now.
            pending: true,
            files
          };
        },
        { asked: true }
      );
    } catch (e) {
      // Not kept: the project is as it was, looked at again.
      if (this.current === o) await this.refresh(o);
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    if (this.current !== o) return { ok: true };
    o.record = next;
    o.pending = true;
    await this.refresh(o);
    return { ok: true };
  }

  /** How often backups are made and how many are kept. Fewer kept removes the oldest at the next backup. */
  async setSchedule(opening: unknown, intervalHours: unknown, keep: unknown): Promise<BackupResult> {
    const o = this.writable(opening);
    if (typeof o === 'string') return { ok: false, message: o };
    if (!isBackupInterval(intervalHours) || !isBackupKeep(keep)) return { ok: false, message: 'That schedule can’t be used.' };
    let next: BackupRecord | null;
    try {
      next = await this.deps.store.update(o.key, (r) => (r && r.folder !== null ? { ...r, intervalHours, keep } : r), {
        asked: true
      });
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    if (!next || next.folder === null) return { ok: false, message: 'Automatic backups are not set up for this project.' };
    if (this.current === o) {
      o.record = next;
      this.schedule(o);
      this.deps.broadcast();
    }
    return { ok: true };
  }

  /** Stop backing the project up. The backups already made stay where they are, and recorded. */
  async turnOff(opening: unknown): Promise<BackupResult> {
    const o = this.writable(opening);
    if (typeof o === 'string') return { ok: false, message: o };
    this.stop(o);
    let next: BackupRecord | null;
    try {
      next = await this.deps.store.update(o.key, (r) => (r ? { ...r, folder: null, lastAt: null, failure: null, pruneProblem: null } : r), {
        asked: true
      });
    } catch (e) {
      // Still on: planned again as it was.
      if (this.current === o) await this.refresh(o);
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    if (this.current === o) {
      o.record = next;
      await this.refresh(o);
    }
    return { ok: true };
  }

  /** Make a backup now, whatever the interval: done once it is in the folder, or failed, saying why. */
  async backUpNow(opening: unknown): Promise<BackupResult> {
    const o = this.writable(opening);
    if (typeof o === 'string') return { ok: false, message: o };
    if (!o.record || o.record.folder === null) return { ok: false, message: 'Choose a backup folder first.' };
    if (o.running) return { ok: false, message: 'A backup is being made now.' };
    const wait = this.deps.waitReason(o.session);
    if (wait) return { ok: false, message: wait };
    if (o.timer) clearTimeout(o.timer);
    o.timer = null;
    return this.run(o, true);
  }

  /** Read the record and what the folders have off this computer again, then plan the next backup. */
  private async refresh(o: Opening): Promise<void> {
    // The folder is looked at last, so what is said first after opening is as it is then, however long Git took.
    const copies = await this.deps.copies(o.session.dir).catch(() => [] as OffMachineCopy[]);
    if (this.current !== o) return;
    await this.look(o);
    if (this.current !== o) return;
    o.copies = copies;
    const record = o.record;
    // Never backed up to this folder: the first backup is due. Otherwise as the record says (BackupRecord.pending).
    if (record && record.folder !== null && (record.lastAt === null || record.pending)) o.pending = true;
    o.checked = true;
    this.schedule(o);
    this.planRecheck(o);
    this.deps.broadcast();
  }

  /**
   * Look at the backup folder (how many of the backups recorded there are, and which drive it is on), then take the
   * record as it is by then. Only the newest look's findings are kept, so one that started before a backup was made, or
   * the folder changed, never puts back what it found. Whether this look's were kept.
   */
  private async look(o: Opening): Promise<boolean> {
    const mine = ++o.looks;
    const first = await this.deps.store.get(o.key).catch(() => null);
    const folder = first?.folder ?? null;
    const [present, facts] =
      first && folder !== null
        ? await Promise.all([
            countPresent(first, folder),
            this.deps.folderFacts(folder, o.session.dir).catch(() => ({ provider: null, sameDisk: null }))
          ])
        : [0, { provider: null, sameDisk: null }];
    const record = await this.deps.store.get(o.key).catch(() => first);
    if (this.current !== o || o.looks !== mine) return false;
    o.record = record;
    // Another folder by now: what was found is of the one before, and the look that change starts says the rest.
    if ((record?.folder ?? null) === folder) {
      o.present = present;
      o.folder = facts;
    }
    return true;
  }

  /** Look again a while from now, and every while after, at what is kept off this computer: Git, sync and the folder. */
  private planRecheck(o: Opening): void {
    if (o.recheck) clearTimeout(o.recheck);
    o.recheck = null;
    if (this.current !== o) return;
    o.recheck = setTimeout(() => {
      o.recheck = null;
      void this.recount(o);
    }, BACKUP_RECHECK_MS);
    o.recheck.unref?.();
  }

  /** The copies off this computer, and how many backups the folder holds on which drive, again: said if any changed. */
  private async recount(o: Opening): Promise<void> {
    if (this.current !== o) return;
    const copies = await this.deps.copies(o.session.dir).catch(() => o.copies);
    if (this.current !== o) return;
    const was = { present: o.present, record: o.record, copies: JSON.stringify(o.copies), ...o.folder };
    o.copies = copies;
    // While a backup is made too: the newest look is kept, the run's own after it (look).
    const looked = await this.look(o);
    const moved =
      was.copies !== JSON.stringify(o.copies) ||
      (looked &&
        (was.present !== o.present || was.record !== o.record || was.provider !== o.folder.provider || was.sameDisk !== o.folder.sameDisk));
    if (moved) this.deps.broadcast();
    this.planRecheck(o);
  }

  /** Plan the next backup: when the interval has passed, a failure's retry is due, and saves have settled. */
  private schedule(o: Opening): void {
    if (o.timer) clearTimeout(o.timer);
    o.timer = null;
    const r = o.record;
    if (this.current !== o || !r || r.folder === null || o.running || o.session.readOnly || !o.pending) return;
    const now = Date.now();
    const interval = r.intervalHours * HOUR;
    const at = Math.max(
      r.lastAt !== null ? r.lastAt + interval : 0,
      r.failure ? r.failure.at + Math.min(BACKUP_RETRY_MS, interval) : 0,
      now + BACKUP_SETTLE_MS
    );
    o.timer = setTimeout(() => {
      o.timer = null;
      void this.run(o, false);
    }, at - now);
    o.timer.unref?.();
  }

  /**
   * Make the backup ZIP in `folder`, `tries` times over while the project keeps changing as it is copied (a backup asked
   * for just after a save), then the last copy's BackupRaced.
   */
  private async write(o: Opening, folder: string, signal: AbortSignal, beforeWrite: () => Promise<void>, tries: number) {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.ready;
        return await writeBackup({
          folder,
          name: backupName(o.session.state.site.name, new Date()),
          signal,
          scratch: this.deps.scratch,
          beforeWrite,
          capture: async (dest) => {
            if (signal.aborted || !this.deps.isOpen(o.session)) throw new Error(CALLED_OFF);
            await this.deps.capture(o.session, dest, signal);
          }
        });
      } catch (e) {
        if (!(e instanceof BackupRaced) || attempt >= tries || signal.aborted || this.deps.waitReason(o.session)) throw e;
      }
    }
  }

  private async run(o: Opening, asked: boolean): Promise<BackupResult> {
    const r = o.record;
    const folder = r?.folder ?? null;
    if (this.current !== o || !r || folder === null || o.running || !this.deps.isOpen(o.session) || o.session.readOnly)
      return { ok: false, message: CALLED_OFF };
    if (!asked) {
      const wait = this.deps.waitReason(o.session);
      if (wait) {
        o.timer = setTimeout(() => {
          o.timer = null;
          void this.run(o, false);
        }, BACKUP_WAIT_MS);
        o.timer.unref?.();
        return { ok: false, message: wait };
      }
    }
    const abort = new AbortController();
    o.running = abort;
    // What is saved from here on is for the next backup. The record keeps saying a backup is owed until one is recorded,
    // so a quit or a crash meanwhile leaves it owed.
    o.pending = false;
    const ours = (x: BackupRecord | null): x is BackupRecord => !!x && x.folder === folder;
    this.deps.broadcast();
    let result: BackupResult = { ok: true };
    let recorded = false;
    try {
      // The folder may have become a link into the project since it was chosen: looked at again as the ZIP goes in.
      const outside = async () => {
        if (await this.inside(folder, o.session.dir)) throw new Error(INSIDE);
      };
      await outside();
      const { synced, ...file } = await this.write(o, folder, abort.signal, outside, asked ? 3 : 1);
      // In the folder now: recorded as this project's even if it closed or its backups were changed meanwhile, so it is
      // counted and pruned with the other backups in that folder.
      const added = await this.deps.store
        .update(o.key, (x) =>
          x
            ? {
                ...x,
                files: [...x.files, file],
                // Owed still if saved meanwhile; an opening closed since leaves it as recorded, for the next to decide.
                ...(ours(x) ? { lastAt: file.at, failure: null, pending: this.current === o ? o.pending : x.pending } : {})
              }
            : x
        )
        // Taken in this app run whether or not it could be written (BackupStore.update), so it isn't made again.
        .catch(() => this.deps.store.get(o.key));
      recorded = true;
      o.races = 0;
      // Older backups go only once this one's name is known to last (its folder synced); kept, they are said to be.
      if (ours(added) && !abort.signal.aborted && !synced)
        await this.deps.store.update(o.key, (x) => (x && x.folder === folder ? { ...x, pruneProblem: UNSYNCED(folder) } : x));
      if (ours(added) && !abort.signal.aborted && synced) {
        // As many as are to be kept when each goes: a number raised meanwhile is kept to.
        const keep = () => Math.max(added.keep, this.current === o && o.record?.folder === folder ? o.record.keep : 0);
        const pruned = await pruneBackups(folder, added.files, keep, abort.signal);
        const gone = added.files.filter((f) => f.folder === folder && !pruned.files.includes(f));
        // Only what this pruning removed comes off the list, whatever was recorded or removed meanwhile.
        await this.deps.store.update(o.key, (x) =>
          x
            ? {
                ...x,
                files: x.files.filter((f) => !gone.some((g) => g.folder === f.folder && g.name === f.name)),
                pruneProblem: x.folder === folder ? pruned.problem : x.pruneProblem
              }
            : x
        );
      }
      if (abort.signal.aborted) result = { ok: false, message: CALLED_OFF };
    } catch (e) {
      if (abort.signal.aborted || this.current !== o || (e instanceof Error && e.message === CALLED_OFF))
        result = { ok: false, message: CALLED_OFF };
      else if (e instanceof BackupRaced && (asked || ++o.races < RACES_SAID)) {
        // Saved meanwhile: made again once saves settle, with nothing said.
        result = { ok: false, message: 'The project changed while it was being backed up. Back up again in a moment.' };
      } else {
        // Changed during every copy of a few in a row (another app writing to a file of it all the time): said, and
        // tried again as a failure is, not every few seconds.
        const message = e instanceof BackupRaced ? KEPT_CHANGING : e instanceof Error ? e.message : String(e);
        // Counted again from here: only races in a row are said as one.
        o.races = 0;
        await this.deps.store.update(o.key, (x) => (ours(x) ? { ...x, failure: { message, at: Date.now() } } : x)).catch(() => undefined);
        // Tried again later, whether or not the project is saved again.
        result = { ok: false, message };
      }
    } finally {
      if (o.running === abort) o.running = null;
      // Nothing recorded: a backup is still owed, in this opening and the next (a backup asked for with nothing saved
      // since, that failed, is retried there too).
      if (!recorded) {
        o.pending = true;
        await this.deps.store.update(o.key, (x) => (ours(x) && !x.pending ? { ...x, pending: true } : x)).catch(() => undefined);
        // Opened again meanwhile, having read the record before this: told here.
        const now = this.current;
        if (now && now !== o && now.key === o.key && (now.record?.folder ?? folder) === folder && !now.pending) {
          now.pending = true;
          this.schedule(now);
        }
      }
    }
    if (this.current !== o) return result.ok ? { ok: false, message: CALLED_OFF } : result;
    // The folder looked at again: a drive gone since, or another one in its place, isn't counted as before.
    await this.look(o);
    if (this.current !== o) return result;
    this.schedule(o);
    this.deps.broadcast();
    return result;
  }
}

/** How many of the backups recorded in `folder` are there now, as they were written (asWritten). */
async function countPresent(r: BackupRecord, folder: string): Promise<number> {
  let n = 0;
  for (const f of filesIn(r, folder)) if (asWritten(await fs.lstat(join(folder, f.name)).catch(() => null), f)) n++;
  return n;
}
