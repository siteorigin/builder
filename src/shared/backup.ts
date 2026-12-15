/**
 * Whether the editable project has a copy off this computer (#5514), and its automatic backups: ZIP files of the
 * editable project written to a folder the author chose (a cloud drive's folder, an external drive), on this computer's
 * settings, never the project's. Project health and Saved versions say the same thing from the same status
 * (backupSummary).
 */

/** How often a backup may be made, in hours, as Site settings offers it. */
export const BACKUP_INTERVALS = [1, 6, 24, 168] as const;
export type BackupInterval = (typeof BACKUP_INTERVALS)[number];
export const DEFAULT_BACKUP_INTERVAL: BackupInterval = 24;

/** How many backup ZIP files are kept in the folder, oldest removed first. */
export const BACKUP_KEEP_MIN = 1;
export const BACKUP_KEEP_MAX = 50;
export const DEFAULT_BACKUP_KEEP = 7;

export const isBackupInterval = (v: unknown): v is BackupInterval => BACKUP_INTERVALS.includes(v as BackupInterval);
export const isBackupKeep = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= BACKUP_KEEP_MIN && v <= BACKUP_KEEP_MAX;

/** What an interval is called in Site settings and the status. */
export function intervalLabel(hours: number): string {
  if (hours === 1) return 'Every hour';
  if (hours === 24) return 'Every day';
  if (hours === 168) return 'Every week';
  return `Every ${hours} hours`;
}

/** Where a copy of the editable project is kept off this computer, as far as the app can tell. */
export type OffMachineCopy =
  /** The project's folder is inside a Git repository with a remote on another computer: `host` names it. */
  | { kind: 'git'; host: string }
  /** The project's folder is inside a cloud drive's synced folder. */
  | { kind: 'synced'; provider: string };

/** The automatic backups set up for this project on this computer. */
export interface AutomaticBackup {
  folder: string;
  intervalHours: number;
  /**
   * How many backups are kept in the folder; null when the number this computer recorded isn't one that can be kept
   * (isBackupKeep: a record damaged since), so none is removed until the owner chooses one (#6459).
   */
  keep: number | null;
  /** The cloud drive the folder syncs to, when it is inside one. */
  provider: string | null;
  /** The folder is on the same disk as the project (null: the folder or the project couldn't be looked at). */
  sameDisk: boolean | null;
  /** When the last backup was written and checked, in ms since the epoch, whether or not it is still in the folder. */
  lastAt: number | null;
  /**
   * When the newest backup still in the folder was made, and its file's name, as last looked at (#6354): the newest
   * there is to recover from. Null when none is there.
   */
  newestAt: number | null;
  newestFile: string | null;
  /** The last backup, made after that one, isn't there as it was written (moved, removed or changed since). */
  newerMissing: boolean;
  /** How many of this project's backups the folder holds, as last looked at. */
  count: number;
  /** Why the last try failed, while it is the latest outcome, and when. */
  failure: { message: string; at: number } | null;
  /** Why older backups couldn't be removed after the last one was written. */
  pruneProblem: string | null;
  /** How many files the site uses the newest backup still in the folder was made without (missing or damaged in the project then). */
  lacking: number;
  /**
   * While the newest backup lacks files, the newest in the folder made with each of them, which are kept too (#6475),
   * newest first, and how many of those files none in the folder was made with.
   */
  lastWith: string[];
  unheld: number;
  /** Of lastWith, those that couldn't be read to check they are as written when they were kept for the files (#6433). */
  unsure?: string[];
  /** A backup is being made now. */
  running: boolean;
  /** Why the automatic backup that is due is held, while it is (a file in conflict, a save that failed, the AI at work). */
  waiting?: string;
  /**
   * Why this computer couldn't record that the changes saved since the last backup still need one, while it can't
   * (#6453): should the app quit before that backup is made, the next opening wouldn't know it is owed.
   */
  unrecorded?: string;
}

export interface BackupStatus {
  /** Copies off this computer the project's own location gives it (a Git remote, a synced folder). */
  copies: OffMachineCopy[];
  /** The automatic backups set up on this computer, if any. */
  automatic: AutomaticBackup | null;
  /** Backups can't be set up here: the project is open read-only, so it is another app's to back up. */
  unavailable?: string;
  /** Still being looked at, just after the project opened: nothing is said yet. */
  checking?: true;
  /** Why this computer's records of backups couldn't be read, while they can't: nothing is changed in them till then. */
  unreadable?: string;
}

export type BackupTone = 'ok' | 'warn' | 'danger';

/**
 * Whether the automatic backups keep a copy away from the project's own disk now: a checked backup is in the folder,
 * the last try didn't fail, and the folder is on another disk or synced by a cloud drive. (Two partitions of one drive
 * look like two disks here.)
 */
export function backupsOffMachine(auto: AutomaticBackup | null): boolean {
  return !!auto && !auto.failure && auto.lastAt !== null && auto.count > 0 && (!!auto.provider || auto.sameDisk === false);
}

/** Whether the project has a copy off this computer, said once for both places that show it. */
export function backupSummary(status: BackupStatus): { tone: BackupTone; title: string; detail: string } {
  const auto = status.automatic;
  const places = status.copies.map((c) =>
    c.kind === 'git'
      ? `The project is checked in to a Git repository with a remote at ${c.host}. Commit and push to keep that copy up to date.`
      : `The project folder is in ${c.provider}, which keeps a copy while it syncs.`
  );
  if (status.unreadable)
    return {
      tone: 'danger',
      title: 'Backup settings couldn’t be read.',
      detail: [
        status.unreadable,
        'They are read again a while from now, and the backups already made stay where they are.',
        ...(auto ? [autoLine(auto)] : []),
        ...places
      ].join(' ')
    };
  if (auto?.failure)
    return {
      tone: 'danger',
      title: 'The last automatic backup failed.',
      detail: [
        auto.failure.message,
        // Held since (#6419): why the retry isn't made either.
        auto.waiting && !auto.running ? auto.waiting : null,
        auto.unrecorded ?? null,
        // One made without files the site uses isn't called good: what it lacks, and the one that has them, are said.
        auto.lastAt !== null ? madeLine(auto, auto.lastAt, auto.lacking ? 'last' : 'last good') : null,
        auto.lacking ? lackingLine(auto) : null,
        ...places
      ]
        .filter(Boolean)
        .join(' ')
    };
  // Owed, but not on record (#6453): a quit before the next backup would leave the changes saved since out of it.
  if (auto?.unrecorded && !auto.running)
    return {
      tone: 'warn',
      title: 'A backup is owed, but couldn’t be recorded.',
      detail: [auto.unrecorded, auto.waiting ?? null, autoLine(auto), ...places].filter(Boolean).join(' ')
    };
  // Held until the owner acts (#6419): the backups in the folder are as they were, and no newer one protects the project.
  if (auto?.waiting && !auto.running)
    return {
      tone: 'warn',
      title: 'A backup is due, but it is waiting.',
      detail: [auto.waiting, autoLine(auto), ...places].join(' ')
    };
  if (auto?.lacking && !auto.running)
    return {
      tone: 'warn',
      title: auto.newerMissing
        ? 'The newest backup in the folder lacks files the site used.'
        : 'The newest backup is missing files the site uses.',
      detail: [autoLine(auto), ...places].join(' ')
    };
  if (backupsOffMachine(auto)) {
    // A cloud drive's folder is off this computer; another disk is only as far from it as the disk is kept.
    if (auto!.provider || places.length)
      return { tone: 'ok', title: 'Backed up off this computer.', detail: [autoLine(auto!), ...places].join(' ') };
    return {
      tone: 'ok',
      title: 'Backed up to another disk.',
      detail: `${autoLine(auto!)} A disk kept with this computer, or another partition of its own drive, can be lost with it: a cloud drive’s folder keeps a copy elsewhere.`
    };
  }
  if (places.length)
    return { tone: 'ok', title: 'A copy is kept off this computer.', detail: [...places, ...(auto ? [autoLine(auto)] : [])].join(' ') };
  // Nothing to recover from (#6354), which matters before where the folder is.
  const none = !!auto && auto.lastAt !== null && !auto.count;
  if (auto && auto.sameDisk && !auto.provider)
    return {
      tone: 'warn',
      title: none ? NONE_LEFT : 'Backups stay on this computer.',
      detail: `${autoLine(auto)} The backup folder is on the same disk as the project, so losing this computer loses both. Choose a folder on another drive or in a cloud drive.`
    };
  if (auto)
    return {
      tone: 'warn',
      title: none ? NONE_LEFT : auto.lastAt === null ? 'The first backup is on its way.' : 'Backups may stay on this computer.',
      detail: autoLine(auto)
    };
  return {
    tone: 'warn',
    title: 'Only on this computer.',
    detail: 'No backup or synced copy was found for this project. If this computer is lost or fails, the editable project goes with it.'
  };
}

const NONE_LEFT = 'No backup is in the backup folder.';

/** A time, as the author's computer writes one. */
const when = (at: number) => new Date(at).toLocaleString();

/**
 * When the newest backup there is to recover from was made (#6354), and the last one written, at `lastAt`, when that one
 * isn't in the folder now as it was written: moved, removed or changed since, or on a drive that isn't connected. `last`
 * is what it is called while it is there.
 */
function madeLine(auto: AutomaticBackup, lastAt: number, last = 'last'): string {
  if (auto.newestAt === null)
    return `None of this project’s backups can be found unchanged in the folder now. The last one was made ${when(lastAt)}.`;
  if (auto.newerMissing)
    return `The newest backup in the folder was made ${when(auto.newestAt)}. A newer one, made ${when(lastAt)}, can’t be found unchanged there.`;
  return `The ${last} backup was made ${when(lastAt)}.`;
}

function autoLine(auto: AutomaticBackup): string {
  const where = auto.provider ? `${auto.folder}, which ${auto.provider} syncs` : auto.folder;
  const made =
    auto.lastAt !== null
      ? `${madeLine(auto, auto.lastAt)}${auto.count ? ` The folder holds ${auto.count} of this project’s backups.` : ''}`
      : auto.running
        ? ''
        : 'No backup has been made yet.';
  const now = [auto.running ? 'A backup is being made now.' : '', made].filter(Boolean).join(' ');
  const lacking = auto.lacking && !auto.running ? ` ${lackingLine(auto)}` : '';
  const kept =
    auto.keep === null
      ? 'no backup is removed until you choose how many to keep in Backup settings: the number recorded on this computer can’t be used'
      : `the newest ${auto.keep} are kept`;
  return `${intervalLabel(auto.intervalHours)}, a ZIP file of the project goes to ${where}, and ${kept}. ${now}${lacking}${auto.pruneProblem ? ` ${auto.pruneProblem}` : ''}`;
}

/** The first few backups' names. */
const list = (all: readonly string[]) =>
  all.length <= 3
    ? all.length > 1
      ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
      : all[0]
    : `${all.slice(0, 3).join(', ')} and ${all.length - 3} more`;

/** Named, but couldn't be read to check (#6433): an older one made with the files is kept as well, and named. */
const unsureNote = (unsure: readonly string[] = []) =>
  unsure.length
    ? ` ${list(unsure)} couldn’t be read to check that ${unsure.length > 1 ? 'they are' : 'it is'} undamaged: ${unsure.length > 1 ? 'they' : 'it'} may be held online only.`
    : '';

/**
 * What the newest backup in the folder was made without. With a newer one gone from it, only that is known: the project
 * may have had the files back by then.
 */
function lackingLine(auto: AutomaticBackup): string {
  if (!auto.newerMissing) return lackingNote(auto.lacking, auto.lastWith, auto.unheld, auto.unsure);
  const one = auto.lacking === 1;
  const has = auto.lastWith.length
    ? `${list(auto.lastWith)}, also there, ${auto.lastWith.length === 1 ? 'was' : 'were'} made with ${auto.unheld ? `all but ${auto.unheld} of them` : one ? 'it' : 'them'}.${unsureNote(auto.unsure)}`
    : `No other backup in the folder has ${one ? 'it' : 'them'}.`;
  return `The newest backup in the folder was made without ${one ? 'a file' : `${auto.lacking} files`} the site used then. ${has}`;
}

/**
 * What is said of a backup made without `lacking` files the site uses (#6349), of `lastWith`, the newest backups recorded
 * that were made with them (kept past the number set, #6475), and of how many of them none was made with (`unheld`).
 */
export function lackingNote(lacking: number, lastWith: readonly string[], unheld: number, unsure: readonly string[] = []): string {
  const one = lacking === 1;
  const them = one ? 'it' : 'them';
  const files = one ? 'a file the site uses' : `${lacking} files the site uses`;
  const what = `The newest backup was made without ${files}: ${one ? 'it is' : 'they are'} missing or damaged in the project. Open Project health to put ${them} back.`;
  if (!lastWith.length) return `${what} No backup this computer made in the folder has ${them}.`;
  const several = lastWith.length > 1;
  const kept = `The last ${several ? 'backups' : 'backup'} made with ${unheld ? 'some of them' : them}, ${list(lastWith)}, ${several ? 'are' : 'is'} kept as well until a backup has ${them} again.`;
  if (!unheld) return `${what} ${kept}${unsureNote(unsure)}`;
  return `${what} ${kept}${unsureNote(unsure)} No backup this computer made in the folder has the ${unheld === 1 ? 'other one' : `other ${unheld}`}.`;
}
