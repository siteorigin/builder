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
import { DEFAULT_BACKUP_INTERVAL, DEFAULT_BACKUP_KEEP, isBackupInterval, isBackupKeep, lackingNote } from '@shared/backup';
import {
  asWritten,
  backupKey,
  BackupRecordsUnreadable,
  clearStaging,
  backupName,
  filesIn,
  lastWith,
  markUnpacked,
  pruneBackups,
  writeBackup,
  type BackupFile,
  type BackupRecord,
  type BackupStore
} from '../project/backup-archive';
import { isWithin } from '../project/backup-status';
import type { Prepared } from '../unzip';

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

/** Why older backups were kept: a file came into conflict as the newest one was made (#6419). */
const CONFLICT_KEPT = (folder: string) =>
  `Older backups in ${folder} were kept: a file has two versions to choose between, and the newest backup may hold only one of them.`;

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
   * The documents the project holds that its folder is missing, by path (#6376): a backup copied from the folder is
   * made without them, recorded with the files it lacks (BackupFile.lacking), so the last backup made with each is kept.
   */
  missing?(s: BackupSession): string[];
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

/** `warning`: the backup was made, but without files the site uses (lackingNote). */
export type BackupResult = { ok: true; warning?: string } | { ok: false; message: string };

const CALLED_OFF = 'The backup was called off: the project closed, or its backups were changed.';

/**
 * Why no backup was made of a project whose folder was put in another's place while it was copied (#6449): the copy
 * may be of that one, an older copy of this project among them, and is never counted with its backups and pruned for.
 */
export const BACKUP_FOLDER_REPLACED =
  'This project’s folder was moved or replaced during the backup, so this project wasn’t backed up. The backups already made are kept as they are.';

/**
 * Why no backup is made while a file has two versions to choose between (#6419): a ZIP holds only the one in the
 * folder, and the backups pruned for it may be the only ones left with the other.
 */
export const BACKUP_CONFLICT =
  'A file has two versions to choose between in Project health, and a backup made now would keep only one of them. Choose one there, then back up again: the backups already made are kept as they are until then.';
const INSIDE = 'Choose a folder outside the project: a backup inside it would be copied into every backup after it.';
const REOPENED = 'The project was closed or opened again. Try again.';
/** Why the backup owed for what was saved couldn't be put on record (#6453). */
const UNRECORDED = (why: string | undefined) =>
  `SiteOrigin Studio couldn’t record that the changes saved since the last backup still need one${why ? ` (${why})` : ''}, so they could be left out of backups if it quits before the next one is made. Recording it is tried again every minute, or choose Back up now.`;
/** Why a project found in another folder isn't backed up yet: its record couldn't be moved there (#6467). */
const UNMOVED = (why: string | undefined) =>
  `This project’s automatic backups were set up in the folder it was in before, and SiteOrigin Studio couldn’t move them to this one${why ? ` (${why})` : ''}, so it isn’t backed up automatically until they are.`;

/** What a failed change of the records is said with: why they couldn't be read, or the error's code alone. */
function whyFailed(e: unknown): string | undefined {
  if (e instanceof BackupRecordsUnreadable) return e.why;
  const code = (e as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

interface Opening {
  session: BackupSession;
  opening: string;
  key: string;
  record: BackupRecord | null;
  copies: OffMachineCopy[];
  folder: { provider: string | null; sameDisk: boolean | null };
  /**
   * The names of the backups recorded in the folder that weren't there as they were written, as last looked at, and that
   * folder: one recorded since was just checked there, so it is never said to be missing.
   */
  gone: { folder: string; names: string[] } | null;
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
  /** Why the automatic backup that is due is held (BackupDeps.waitReason), while it is. */
  waiting: string | null;
  /** Why this computer's backup records couldn't be read at the last look (BackupRecordsUnreadable), while they can't. */
  unreadable: string | null;
  /** Why the backup owed couldn't be put on record (BackupRecord.pending), while it can't (#6453). */
  unrecorded: string | null;
  /** When putting it on record is tried again, while it is planned. */
  rerecord: ReturnType<typeof setTimeout> | null;
  /** A backup being made hasn't been recorded yet: what was saved before it began is owed until it is. */
  recording: boolean;
}

export class ProjectBackups {
  private current: Opening | null = null;
  /**
   * The opening followed last, once it is not: a write landing as it closed still leaves a backup owed. Held weakly, so
   * a closed project's session is never kept for it.
   */
  private closed: { session: WeakRef<BackupSession>; key: string } | null = null;
  /**
   * Records that couldn't be moved to a project's new folder (moved), by the opening that found it there: moved by it
   * once they can be, never by a later opening of that folder, which may hold another copy (#6467).
   */
  private unmoved = new WeakMap<BackupSession, string>();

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
      gone: null,
      pending: false,
      timer: null,
      recheck: null,
      running: null,
      checked: false,
      looks: 0,
      races: 0,
      waiting: null,
      unreadable: null,
      unrecorded: null,
      rerecord: null,
      recording: false
    };
    this.current = o;
    await this.refresh(o);
  }

  /**
   * The project `projectId` was found in its folder `to`, moved from `from` (#6364): its backups, kept by the folder they
   * were set up in, are its own there, and go on as they were. Moved before it is followed there; a record of the new
   * folder's own stays as it is: whether it was moved. One that throws (the records couldn't be read or written) is
   * moved by `opening`, the session found there, once they can be, and said in it until then (#6467).
   */
  async moved(projectId: string, from: string, to: string, opening?: BackupSession): Promise<boolean> {
    try {
      return await this.deps.store.move(backupKey(projectId, from), backupKey(projectId, to));
    } catch (e) {
      if (opening) this.unmoved.set(opening, backupKey(projectId, from));
      throw e;
    }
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
    if (o.rerecord) clearTimeout(o.rerecord);
    o.rerecord = null;
    // Owed, and maybe not yet on record: tried once more as it closes (no write when it is), and waited for as the app
    // quits (BackupStore.busy), so the next opening makes it.
    // A backup being made isn't counted: it records what it owes itself, as it is recorded or called off (run).
    if (o.pending) void this.deps.store.update(o.key, owing(o)).catch(() => undefined);
  }

  /** Whether the records are still being written, and once they are: the app waits for them as it quits (#6453). */
  get writing(): boolean {
    return this.deps.store.busy;
  }

  recordsSettled(): Promise<void> {
    return this.deps.store.settled();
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
      // Opened again meanwhile: owed there, and said there while it can't be recorded.
      if (o && o.key === closed.key) {
        if (!o.pending || o.unrecorded) {
          o.pending = true;
          this.keepOwed(o);
          this.schedule(o);
        }
      } else void this.deps.store.update(closed.key, (r) => (r && !r.pending ? { ...r, pending: true } : r)).catch(() => undefined);
      return;
    }
    // Kept for the next opening, so a change made now is backed up even if the project closes before it is due (and
    // even before the record has been read: the store's update reads it first). Written again by a later save while it
    // couldn't be (#6453).
    if (!o.pending || o.unrecorded) {
      o.pending = true;
      this.keepOwed(o);
    }
    this.schedule(o);
  }

  /**
   * Put the backup owed on record (BackupRecord.pending), so the next opening makes it should the app stop first. One that
   * can't be written is said (AutomaticBackup.unrecorded) and tried again a while later, saved again or not (#6453).
   */
  private keepOwed(o: Opening): void {
    if (o.rerecord) clearTimeout(o.rerecord);
    o.rerecord = null;
    void this.deps.store.update(o.key, owing(o)).then(
      () => this.recorded(o, null),
      (e: unknown) => {
        // The error's code (ENOSPC, EIO) alone: its message names the app's own file, not something to act on.
        const code = (e as NodeJS.ErrnoException | null)?.code;
        this.recorded(o, UNRECORDED(typeof code === 'string' ? code : undefined));
        if (this.current !== o || o.rerecord) return;
        o.rerecord = setTimeout(() => {
          o.rerecord = null;
          if (this.current === o && o.unrecorded) this.keepOwed(o);
        }, BACKUP_WAIT_MS);
        o.rerecord.unref?.();
      }
    );
  }

  /** Whether the backup owed is on record now (null), or why not: said if that changed. */
  private recorded(o: Opening, why: string | null): void {
    if (o.unrecorded === why) return;
    o.unrecorded = why;
    if (!why && o.rerecord) {
      clearTimeout(o.rerecord);
      o.rerecord = null;
    }
    if (this.current === o) this.deps.broadcast();
  }

  /**
   * A folder was just made at `dir` for a project being unpacked from a ZIP file in `staged` (#6439): a copy of its own,
   * though it has the ID of a project that was in a folder by that path before (moved or deleted since). That project's
   * record is set aside (its backup folder, schedule, owed backup and the list of backups it made), so this copy starts
   * with no backups and never counts or removes those: they stay in their folder as they are. Throws when the records
   * can't be written. Returns what drops them once the copy has landed there, or puts them back should it not (#6472):
   * the project they belong to may come back to it. The copy is marked with its claim, so an app run that stops before
   * either is written leaves the next one to tell from the folder (#6533).
   */
  async forgetFolder(dir: string, staged: string): Promise<Prepared> {
    // Said as the app's own record, never as the folder chosen (an error's code would be read as that folder's).
    const token = await this.deps.store.setAside(dir).catch((e: unknown) => {
      throw new Error(`SiteOrigin Studio couldn’t update its record of automatic backups. ${e instanceof Error ? e.message : String(e)}`);
    });
    const undo = token ? () => this.deps.store.putBack(token).catch(() => undefined) : async () => undefined;
    // The copy's own folder, written as its other files are: a full disk is said as that folder's.
    await markUnpacked(staged, token).catch(async (e: unknown) => {
      await undo();
      throw e;
    });
    return token ? { undo, landed: () => this.deps.store.landed(token, dir).catch(() => undefined) } : {};
  }

  /** The website was published: as a save, a backup follows once it is due. */
  published(s: BackupSession): void {
    this.changed(s);
  }

  /**
   * Opening `s` finished a save a crash cut short (#6355): a backup is owed, on record at once, so it stays owed though
   * this opening is never followed (another project kept open instead) and the journal that showed it is gone. Whether
   * it is on record (#6494): not with no record kept by this folder (none set up, or one a moved folder's couldn't be
   * given). Throws when the record couldn't be written.
   */
  async owed(s: BackupSession): Promise<boolean> {
    if (s.readOnly) return false;
    const key = backupKey(s.state.manifest.projectId, s.dir);
    const r = await this.deps.store.update(key, (r) => (r && !r.pending ? { ...r, pending: true } : r));
    return r?.pending === true;
  }

  /** What the snapshot says of the project's copies off this computer, while `s` is the project followed. */
  status(s: BackupSession): BackupStatus | undefined {
    const o = this.current;
    if (o?.session !== s) return undefined;
    const r = o.record;
    const files = r ? filesIn(r, r.folder) : [];
    // What there is to recover from (#6354): the last one written may have been moved or removed since.
    const gone = new Set(o.gone && o.gone.folder === r?.folder ? o.gone.names : []);
    const there = files.filter((f) => !gone.has(f.name));
    const newest = there.at(-1);
    const lacking = lackingIn(there);
    const automatic: AutomaticBackup | null =
      r && r.folder !== null
        ? {
            folder: r.folder,
            intervalHours: r.intervalHours,
            // One that can't be kept is said not to be, never shown as a choice it isn't (#6459).
            keep: isBackupKeep(r.keep) ? r.keep : null,
            provider: o.folder.provider,
            sameDisk: o.folder.sameDisk,
            lastAt: r.lastAt,
            newestAt: newest?.at ?? null,
            newestFile: newest?.name ?? null,
            newerMissing: !!newest && newest.at !== r.lastAt,
            count: there.length,
            failure: r.failure,
            pruneProblem: r.pruneProblem,
            lacking: lacking.lacking,
            ...(o.waiting && !o.running ? { waiting: o.waiting } : {}),
            ...(o.unrecorded ? { unrecorded: o.unrecorded } : {}),
            lastWith: lacking.lastWith,
            unheld: lacking.unheld,
            ...(lacking.unsure.length ? { unsure: lacking.unsure } : {}),
            running: !!o.running
          }
        : null;
    return {
      copies: o.copies,
      automatic,
      ...(s.readOnly ? { unavailable: 'This project is open read-only, so this computer doesn’t back it up.' } : {}),
      ...(o.unreadable ? { unreadable: o.unreadable } : {}),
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

  /**
   * How often backups are made and how many are kept. Fewer kept removes the oldest at the next backup. A `keep` of null
   * leaves the number recorded as it is: one that can't be kept stays so, removing nothing, until one is chosen (#6459).
   */
  async setSchedule(opening: unknown, intervalHours: unknown, keep: unknown): Promise<BackupResult> {
    const o = this.writable(opening);
    if (typeof o === 'string') return { ok: false, message: o };
    if (!isBackupInterval(intervalHours) || (keep !== null && !isBackupKeep(keep)))
      return { ok: false, message: 'That schedule can’t be used.' };
    let next: BackupRecord | null;
    try {
      next = await this.deps.store.update(
        o.key,
        (r) => (r && r.folder !== null ? { ...r, intervalHours, keep: keep === null ? r.keep : keep } : r),
        { asked: true }
      );
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    if (!next || next.folder === null) return { ok: false, message: 'Automatic backups are not set up for this project.' };
    if (this.current === o) {
      o.record = next;
      // Written with it, should the owed backup have been taken but not yet written (#6453): said so no longer.
      if (o.unrecorded) this.keepOwed(o);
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
    // Owed as taken in this app run, but its write failed (opened again meanwhile): written, or said, here (#6453).
    if (o.pending && !this.deps.store.written(o.key)) this.keepOwed(o);
    o.checked = true;
    this.schedule(o);
    this.planRecheck(o);
    this.deps.broadcast();
  }

  /**
   * Look at the backup folder (which of the backups recorded there are gone, and which drive it is on), then take the
   * record as it is by then. Only the newest look's findings are kept, so one that started before a backup was made, or
   * the folder changed, never puts back what it found. Whether this look's were kept.
   */
  private async look(o: Opening): Promise<boolean> {
    const mine = ++o.looks;
    // The record of the folder it was found moved from, moved first (#6467): said, in place of a read's problem, until it is.
    let unmoved: string | null = null;
    const moveFrom = o.session.readOnly ? undefined : this.unmoved.get(o.session);
    if (moveFrom !== undefined)
      await this.deps.store.move(moveFrom, o.key).then(
        async (done) => {
          // Moved, or this folder has a record of its own: nothing left to move. None read (the file missing a while) moves later.
          if ((done || (await this.deps.store.get(o.key).catch(() => null))) && this.unmoved.get(o.session) === moveFrom)
            this.unmoved.delete(o.session);
          // Owed in this opening before its record was here (a save it finished): put on record with it.
          if (done && o.pending && this.current === o) this.keepOwed(o);
        },
        (e: unknown) => {
          unmoved = UNMOVED(whyFailed(e));
        }
      );
    // Records that can't be read now leave the one known as it was, and the reason is said until they can (#6462).
    let unreadable: string | null = null;
    const read = (known: BackupRecord | null) =>
      this.deps.store.get(o.key).then(
        (r) => {
          unreadable = null;
          return r;
        },
        (e: unknown) => {
          unreadable = e instanceof Error ? e.message : String(e);
          return known;
        }
      );
    const first = await read(o.record);
    const folder = first?.folder ?? null;
    const [gone, facts] =
      first && folder !== null
        ? await Promise.all([
            goneFrom(first, folder),
            this.deps.folderFacts(folder, o.session.dir).catch(() => ({ provider: null, sameDisk: null }))
          ])
        : [[], { provider: null, sameDisk: null }];
    const record = await read(first);
    if (this.current !== o || o.looks !== mine) return false;
    o.record = record;
    o.unreadable = unmoved ?? unreadable;
    // Another folder by now: what was found is of the one before, and the look that change starts says the rest.
    if ((record?.folder ?? null) === folder) {
      o.gone = folder !== null ? { folder, names: gone } : null;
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
    const was = {
      gone: o.gone?.names.join('\n'),
      record: o.record,
      unreadable: o.unreadable,
      copies: JSON.stringify(o.copies),
      ...o.folder
    };
    o.copies = copies;
    // While a backup is made too: the newest look is kept, the run's own after it (look).
    const looked = await this.look(o);
    const moved =
      was.copies !== JSON.stringify(o.copies) ||
      (looked &&
        (was.gone !== o.gone?.names.join('\n') ||
          was.record !== o.record ||
          was.unreadable !== o.unreadable ||
          was.provider !== o.folder.provider ||
          was.sameDisk !== o.folder.sameDisk));
    // Read again after they couldn't be (#6462): what is owed, on record or saved meanwhile, is planned and kept.
    // A record found that wasn't before counts too (the file was missing for a while as it was set right).
    if (looked && !o.unreadable && (was.unreadable || (!was.record && o.record))) this.recovered(o);
    if (moved) this.deps.broadcast();
    this.planRecheck(o);
  }

  /** The records could be read again: a backup owed by them or by a save made while they couldn't is planned, and kept. */
  private recovered(o: Opening): void {
    const r = o.record;
    if (!r || r.folder === null) return;
    if (r.lastAt === null || r.pending) o.pending = true;
    else if (o.pending) this.keepOwed(o);
    this.schedule(o);
  }

  /** Plan the next backup: when the interval has passed, a failure's retry is due, and saves have settled. */
  private schedule(o: Opening): void {
    if (o.timer) clearTimeout(o.timer);
    o.timer = null;
    const r = o.record;
    if (this.current !== o || !r || r.folder === null || o.running || o.session.readOnly || !o.pending) {
      // Nothing due: nothing held.
      if (!o.running) o.waiting = null;
      return;
    }
    const now = Date.now();
    const interval = r.intervalHours * HOUR;
    const at = Math.max(
      r.lastAt !== null ? r.lastAt + interval : 0,
      r.failure ? r.failure.at + Math.min(BACKUP_RETRY_MS, interval) : 0,
      now + BACKUP_SETTLE_MS
    );
    // Not due for a while (the interval changed while it was held): no longer said to be held.
    if (at - now > BACKUP_WAIT_MS) o.waiting = null;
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
        let missing: string[] = [];
        const made = await writeBackup({
          folder,
          name: backupName(o.session.state.site.name, new Date()),
          signal,
          scratch: this.deps.scratch,
          beforeWrite,
          capture: async (dest) => {
            if (signal.aborted || !this.deps.isOpen(o.session)) throw new Error(CALLED_OFF);
            // The documents the project holds that the folder is without, before and after it is copied: one put back
            // meanwhile may have come too late for the copy.
            missing = this.deps.missing?.(o.session) ?? [];
            await this.deps.capture(o.session, dest, signal);
            missing = [...missing, ...(this.deps.missing?.(o.session) ?? [])];
          }
        });
        // Of those, the ones the copy is without: one put back in time for it is in the backup (BackupFile.held).
        const held = new Set(made.held);
        const without = missing.filter((p) => !held.has(p));
        return without.length ? { ...made, lacking: [...new Set([...(made.lacking ?? []), ...without])].sort() } : made;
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
      // Said while it is held, so the owner knows the backups in the folder are as they were (#6419).
      if (wait !== o.waiting) {
        o.waiting = wait;
        if (wait) this.deps.broadcast();
      }
      if (wait) {
        o.timer = setTimeout(() => {
          o.timer = null;
          void this.run(o, false);
        }, BACKUP_WAIT_MS);
        o.timer.unref?.();
        return { ok: false, message: wait };
      }
    }
    o.waiting = null;
    const abort = new AbortController();
    o.running = abort;
    // What is saved from here on is for the next backup. The record keeps saying a backup is owed until one is recorded,
    // so a quit or a crash meanwhile leaves it owed.
    o.pending = false;
    o.recording = true;
    const ours = (x: BackupRecord | null): x is BackupRecord => !!x && x.folder === folder;
    this.deps.broadcast();
    let result: BackupResult = { ok: true };
    let recorded = false;
    /** What is said of the files the site uses the backup made was made without (lackingIn). */
    let lacking: ReturnType<typeof lackingIn> | null = null;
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
        .update(o.key, (x) => {
          // Owed from here only for what is saved since it began (keepOwed, queued behind this, reads it).
          o.recording = false;
          return x
            ? {
                ...x,
                files: [...x.files, file],
                // Owed still if saved meanwhile; an opening closed since leaves it as recorded, for the next to decide.
                ...(ours(x) ? { lastAt: file.at, failure: null, pending: this.current === o ? o.pending : x.pending } : {})
              }
            : x;
        })
        .then(
          (x) => {
            // On record with the backup, as owed or not: nothing left to put on record (#6453).
            if (ours(x) && this.current === o) this.recorded(o, null);
            return x;
          },
          // Taken in this app run whether or not it could be written (BackupStore.update), so it isn't made again.
          () => this.deps.store.get(o.key)
        );
      recorded = true;
      o.races = 0;
      // Older backups go only once this one's name is known to last (its folder synced); kept, they are said to be.
      if (ours(added) && !abort.signal.aborted && !synced)
        await this.deps.store.update(o.key, (x) => (x && x.folder === folder ? { ...x, pruneProblem: UNSYNCED(folder) } : x));
      // A conflict heard of only once the files were copied (#6419): the older backups may hold the version this one
      // lacks, so they are kept, and said to be, until a backup is made with it chosen.
      const conflicted = this.deps.waitReason(o.session) === BACKUP_CONFLICT;
      if (ours(added) && !abort.signal.aborted && synced && conflicted)
        await this.deps.store.update(o.key, (x) => (x && x.folder === folder ? { ...x, pruneProblem: CONFLICT_KEPT(folder) } : x));
      if (ours(added) && !abort.signal.aborted && synced && !conflicted) {
        // As many as are to be kept when each goes: a number raised meanwhile is kept to.
        const keep = () => Math.max(added.keep, this.current === o && o.record?.folder === folder ? o.record.keep : 0);
        const pruned = await pruneBackups(folder, added.files, keep, abort.signal);
        const same = (a: BackupFile, b: BackupFile) => a.folder === b.folder && a.name === b.name;
        const gone = added.files.filter((f) => f.folder === folder && !pruned.files.some((p) => same(p, f)));
        // Read to check them as they were kept (#6433): what that found is recorded, so it is said without reading them.
        const told = pruned.files.filter((p) => !added.files.includes(p));
        // Only what this pruning removed comes off the list, whatever was recorded or removed meanwhile.
        await this.deps.store.update(o.key, (x) =>
          x
            ? {
                ...x,
                files: x.files
                  .filter((f) => !gone.some((g) => same(g, f)))
                  .map((f) => {
                    const t = told.find((p) => same(p, f) && p.sha256 === f.sha256);
                    if (!t) return f;
                    const { unchecked: _, ...rest } = f;
                    return t.unchecked ? { ...rest, unchecked: true } : rest;
                  }),
                pruneProblem: x.folder === folder ? pruned.problem : x.pruneProblem
              }
            : x
        );
      }
      if (abort.signal.aborted) result = { ok: false, message: CALLED_OFF };
      else if (file.lacking?.length) {
        // Those made with them, as the folder holds them now that older ones are gone (pruneBackups keeps them).
        const now = await this.deps.store.get(o.key).catch(() => null);
        const files = now ? filesIn(now, folder) : [];
        const at = files.findIndex((f) => f.name === file.name);
        const gone = new Set(now ? await goneFrom(now, folder) : []);
        lacking = lackingIn([...(at < 0 ? files : files.slice(0, at)).filter((f) => !gone.has(f.name)), file]);
      }
    } catch (e) {
      if (abort.signal.aborted || this.current !== o || (e instanceof Error && e.message === CALLED_OFF))
        result = { ok: false, message: CALLED_OFF };
      else if (e instanceof BackupRaced && this.deps.waitReason(o.session)) {
        // A reason to wait arose as the files were copied (a conflict, a save that failed): said as it is, and the
        // backup is held as one that was due then is.
        const wait = this.deps.waitReason(o.session)!;
        if (!asked) o.waiting = wait;
        result = { ok: false, message: wait };
      } else if (e instanceof BackupRaced && (asked || ++o.races < RACES_SAID)) {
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
      o.recording = false;
      // Nothing recorded: a backup is still owed, in this opening and the next (a backup asked for with nothing saved
      // since, that failed, is retried there too).
      if (!recorded) {
        o.pending = true;
        await this.deps.store
          .update(o.key, (x) => (ours(x) && !x.pending ? { ...x, pending: true } : x))
          // Said, and tried again a while later, while it can't be written (#6453).
          .catch(() => (this.current === o ? this.keepOwed(o) : undefined));
        // Opened again meanwhile, having read the record before this: told here.
        const now = this.current;
        if (now && now !== o && now.key === o.key && (now.record?.folder ?? folder) === folder && !now.pending) {
          now.pending = true;
          // On record there too, or said and tried again there while it can't be (#6453).
          this.keepOwed(now);
          this.schedule(now);
        }
      }
    }
    if (this.current !== o) return result.ok ? { ok: false, message: CALLED_OFF } : result;
    // The folder looked at again: a drive gone since, or another one in its place, isn't counted as before.
    await this.look(o);
    if (this.current !== o) return result;
    if (result.ok && lacking?.lacking)
      result = { ok: true, warning: lackingNote(lacking.lacking, lacking.lastWith, lacking.unheld, lacking.unsure) };
    this.schedule(o);
    this.deps.broadcast();
    return result;
  }
}

/** The names of the backups recorded in `folder` that aren't there now as they were written (asWritten). */
async function goneFrom(r: BackupRecord, folder: string): Promise<string[]> {
  const gone: string[] = [];
  for (const f of filesIn(r, folder)) if (!asWritten(await fs.lstat(join(folder, f.name)).catch(() => null), f)) gone.push(f.name);
  return gone;
}

/**
 * A record changed to owe a backup, while `o` owes one: saved since the last backup began, or one being made isn't
 * recorded yet (Opening.recording). Read as the change is written, so a backup recorded before it isn't owed again.
 */
const owing = (o: Opening) => (r: BackupRecord | null) => (r && !r.pending && (o.pending || o.recording) ? { ...r, pending: true } : r);

/**
 * How many files the site uses the last of `files` (the backups a folder still holds, oldest first) was made without,
 * and of those before it, the newest made with each of them (lastWith), how many none was made with, and which of those
 * named couldn't be read to check them when they were kept for the files (`unsure`, #6433).
 */
function lackingIn(files: readonly BackupFile[]): {
  lacking: number;
  lastWith: string[];
  unheld: number;
  unsure: string[];
} {
  const newest = files.at(-1);
  if (!newest?.lacking?.length) return { lacking: 0, lastWith: [], unheld: 0, unsure: [] };
  const { holders, unheld } = lastWith([...files].reverse());
  return {
    lacking: newest.lacking.length,
    lastWith: holders.map((f) => f.name),
    unheld,
    unsure: holders.filter((f) => f.unchecked).map((f) => f.name)
  };
}
