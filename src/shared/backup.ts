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
  keep: number;
  /** The cloud drive the folder syncs to, when it is inside one. */
  provider: string | null;
  /** The folder is on the same disk as the project (null: the folder or the project couldn't be looked at). */
  sameDisk: boolean | null;
  /** When the last backup was written and checked, in ms since the epoch, and its file's name. */
  lastAt: number | null;
  lastFile: string | null;
  /** How many of this project's backups the folder holds, as last looked at. */
  count: number;
  /** Why the last try failed, while it is the latest outcome, and when. */
  failure: { message: string; at: number } | null;
  /** Why older backups couldn't be removed after the last one was written. */
  pruneProblem: string | null;
  /** A backup is being made now. */
  running: boolean;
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
  if (auto?.failure)
    return {
      tone: 'danger',
      title: 'The last automatic backup failed.',
      detail: [auto.failure.message, auto.lastAt ? `The last good backup was made ${when(auto.lastAt)}.` : null, ...places]
        .filter(Boolean)
        .join(' ')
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
  if (auto && auto.sameDisk && !auto.provider)
    return {
      tone: 'warn',
      title: 'Backups stay on this computer.',
      detail: `${autoLine(auto)} The backup folder is on the same disk as the project, so losing this computer loses both. Choose a folder on another drive or in a cloud drive.`
    };
  if (auto)
    return {
      tone: 'warn',
      title: auto.running || auto.lastAt === null ? 'The first backup is on its way.' : 'No backup is in the backup folder.',
      detail: autoLine(auto)
    };
  return {
    tone: 'warn',
    title: 'Only on this computer.',
    detail:
      'No Git remote, cloud drive or automatic backup was found for this project. If this computer is lost or fails, the editable project goes with it.'
  };
}

/** A time, as the author's computer writes one. */
const when = (at: number) => new Date(at).toLocaleString();

function autoLine(auto: AutomaticBackup): string {
  const where = auto.provider ? `${auto.folder}, which ${auto.provider} syncs` : auto.folder;
  const now = auto.running
    ? 'A backup is being made now.'
    : auto.lastAt !== null
      ? `The last backup was made ${when(auto.lastAt)}. The folder holds ${auto.count} of this project’s backups.`
      : 'No backup has been made yet.';
  return `${intervalLabel(auto.intervalHours)}, a ZIP file of the project goes to ${where}, and the newest ${auto.keep} are kept. ${now}${auto.pruneProblem ? ` ${auto.pruneProblem}` : ''}`;
}
