/**
 * Whether the editable project has a copy off this computer (#5514), and its automatic backups: ZIP files of the
 * editable project written to a folder the author chose (a cloud drive's folder, an external drive), on this computer's
 * settings, never the project's. Site settings, Project health and Saved versions say the same thing from the same
 * status (backupSummary).
 */
import { dayAndTime, lowerDay } from './when';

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
 * The backup status as Site settings, Project health and Saved versions say it: the verdict, what it means and what to
 * do, and what there is to recover from, each in a place of its own, so the newest backup and how many there are never
 * have to be read out of a sentence about the schedule (#6857).
 */
export interface BackupSummary {
  tone: BackupTone;
  /** The verdict, one short sentence: whether a copy would survive losing this computer, or what is wrong. */
  title: string;
  /** What the verdict means and what to do about it; empty when nothing needs saying. */
  advice: string;
  /** What there is to recover from now, as labelled values: the newest backup and how many the folder holds. */
  facts: BackupFact[];
  /**
   * Said after the advice in smaller type, empty if nothing: the reason as the app was given it (a file and an error), or
   * a copy kept some other way that doesn't change the verdict.
   */
  detail: string;
}

export interface BackupFact {
  label: string;
  value: string;
  /** Nothing there to recover from: said as a warning. */
  warn?: true;
  /** A file's name, set in code type so it reads as one name, not words of the sentence around it. */
  file?: true;
  /** What qualifies the value (“when last checked”, “missing 2 files”), said after it in lighter type. */
  note?: string;
  /** The note is a warning. */
  noteWarn?: true;
}

/**
 * Whether the automatic backups keep a copy away from the project's own disk now: a checked backup is in the folder,
 * the last try didn't fail, and the folder is on another disk or synced by a cloud drive. (Two partitions of one drive
 * look like two disks here.)
 */
export function backupsOffMachine(auto: AutomaticBackup | null): boolean {
  return !!auto && !auto.failure && auto.lastAt !== null && auto.count > 0 && (!!auto.provider || auto.sameDisk === false);
}

/** Where the backup folder is, as a badge beside it says: a cloud drive's, another disk, or the project's own disk. */
export function backupPlace(auto: AutomaticBackup): { label: string; tone: 'green' | 'amber' | null } | null {
  // Where the folder is, not that each backup has reached the cloud yet: the advice says it keeps a copy while it syncs.
  if (auto.provider) return { label: `In ${auto.provider}`, tone: 'green' };
  if (auto.sameDisk === true) return { label: 'Same drive as the project', tone: 'amber' };
  if (auto.sameDisk === false) return { label: 'Another drive', tone: null };
  return null;
}

/** The folder's own name, the last part of its path, which is how an owner knows it. */
export const folderName = (path: string): string =>
  path
    .split(/[\\/]+/)
    .filter(Boolean)
    .at(-1) ?? path;

const SAME_DISK = 'The backup folder is on the same drive as the project, so losing this computer loses both.';
const MOVE = 'Choose a folder on another drive or in a cloud drive.';
const NONE_LEFT = 'No backup is in the backup folder.';
const SAME_DISK_NEXT = 'The folder is on the same drive as the project, so a backup made there is lost with this computer.';
/** The verdict while the first backup is being made, which the status marks with a spinner. */
export const FIRST_MAKING = 'The first backup is being made.';

/**
 * Whether the project has a copy off this computer, said once for every place that shows it. `card`: said on Site
 * settings' Backups card, whose own controls say how many are kept, so the number recorded that can't be used is said
 * there, beside the choice, and not again here.
 */
export function backupSummary(status: BackupStatus, { card = false }: { card?: boolean } = {}): BackupSummary {
  const auto = status.automatic;
  const places = status.copies.map((c) =>
    c.kind === 'git'
      ? `The project is checked in to a Git repository with a remote at ${c.host}. Commit and push to keep that copy up to date.`
      : `The project folder is in ${c.provider}, which keeps a copy while it syncs.`
  );
  // Open read-only, the project is another app's to back up: why comes first, and no fix is offered that can't be made here.
  const held = status.unavailable ?? null;
  const facts = auto ? factsOf(auto) : [];
  // What any state of the automatic backups goes on to say: one being made, a newer one gone from the folder, older ones
  // that couldn't be removed, and a number kept that can't be used (#6459).
  const more = auto
    ? [
        auto.newerMissing && auto.lastAt !== null && auto.newestAt !== null
          ? `A newer one, made ${inSentence(auto.lastAt)}, can’t be found unchanged in the folder.`
          : null,
        auto.pruneProblem,
        !card && auto.keep === null
          ? 'No backup is removed until you choose how many to keep in Backup settings: the number recorded on this computer can’t be used.'
          : null
      ]
    : [];
  // One being made is said first, whatever else is: it is what is happening now. Not again when it is the verdict.
  const making = auto?.running ? (auto.lastAt === null ? FIRST_MAKING : 'A backup is being made now.') : null;
  let detail = '';
  // None in the folder (#6354): a fact of its own whenever another verdict wins, so “Last one made” never reads as there.
  const none = !!auto && auto.lastAt !== null && !auto.count;
  const say = (tone: BackupTone, title: string, ...advice: Array<string | null | undefined | false>): BackupSummary => ({
    tone,
    title,
    advice: [held, making, ...advice].filter((a): a is string => !!a && a !== title).join(' '),
    facts:
      none && title !== NONE_LEFT
        ? [{ label: 'In the folder', value: 'No backups', warn: true, ...(auto!.failure ? { note: 'when last checked' } : {}) }, ...facts]
        : facts,
    detail
  });
  // Missing files said where they aren't the verdict: whole, with what to do.
  const alsoLacking = () => (!auto?.lacking ? null : auto.newerMissing ? lackingLine(auto) : lackingAdvice(auto, true).join(' '));
  const fix = held ? null : MOVE;
  // On the project's own disk with nothing else elsewhere: said whatever else is, so a wait or a lack never hides it.
  // A Git remote or a synced project folder holds what it holds (pushed commits, what has synced), not these backups.
  const risk = !!auto && !!auto.sameDisk && !auto.provider ? SAME_DISK : null;
  // Nothing is changed in the records until they can be read (BackupRecordsUnreadable, #6462): the card's controls wait.
  // The owner's answer first; the reason, which names a file, after it in smaller type.
  if (status.unreadable) {
    detail = status.unreadable;
    return say(
      'danger',
      'Backup settings can’t be changed for now.',
      'The backups already made stay in their folder, and the settings are read again shortly.',
      card && auto ? 'Until then, the settings below are the ones last read.' : null,
      ...more,
      ...places
    );
  }
  if (auto?.failure)
    return say(
      'danger',
      'The last automatic backup failed.',
      auto.failure.message,
      // The card's own Back up now, made the first action while the last one failed, is the way to try again.
      card && !held ? 'Back up now tries again.' : null,
      // Held since (#6419): why the retry isn't made either.
      auto.waiting && !auto.running ? auto.waiting : null,
      auto.unrecorded ?? null,
      // One made without files the site uses isn't called good: what it lacks, and the one that has them, are said.
      alsoLacking(),
      ...more,
      ...places
    );
  // Owed, but not on record (#6453): a quit before the next backup would leave the changes saved since out of it.
  if (auto?.unrecorded && !auto.running)
    return say(
      'warn',
      'A backup is owed, but couldn’t be recorded.',
      auto.unrecorded,
      auto.waiting,
      alsoLacking(),
      risk,
      ...more,
      ...places
    );
  // Held until the owner acts (#6419): the backups in the folder are as they were, and no newer one protects the project.
  if (auto?.waiting && !auto.running)
    return say('warn', 'A backup is due, but it is on hold.', auto.waiting, alsoLacking(), risk, ...more, ...places);
  // Said while another is being made too: only a backup made with the files puts it right.
  if (auto?.lacking) {
    if (auto.newerMissing)
      return say('warn', 'The newest backup in the folder lacks files the site used.', lackingLine(auto), risk, ...more, ...places);
    // The count in the verdict, the way to put the files back after it, and the backups kept for them among the facts.
    return say(
      'warn',
      `The newest backup is missing ${auto.lacking === 1 ? 'a file' : `${auto.lacking} files`} the site uses.`,
      ...lackingAdvice(auto),
      risk,
      ...more,
      ...places
    );
  }
  if (backupsOffMachine(auto)) {
    // A cloud drive's folder is off this computer once it has synced; another disk only as far as the disk is kept.
    // Where they are is known; that the cloud drive has synced them isn't, so that is said as what follows from it.
    if (auto!.provider)
      return say(
        'ok',
        `Backups are in ${auto!.provider}.`,
        'Once they have synced, they can be recovered from another computer.',
        ...more,
        ...places
      );
    return say(
      'ok',
      'Backed up to another drive.',
      'If this computer is lost, they survive as long as that drive isn’t lost with it and is a drive of its own, not another partition of the project’s.',
      ...more,
      ...places
    );
  }
  // Nothing to recover from (#6354), which matters before where the folder is, or a copy made some other way.
  // With none there, what to do comes first; where the folder is matters for the next one.
  if (none && risk) return say('warn', NONE_LEFT, held ? null : 'Back up now makes one.', SAME_DISK_NEXT, fix, ...more);
  if (none) return say('warn', NONE_LEFT, held ? null : 'Back up now makes one.', ...more, ...places);
  // Open read-only, nothing is backed up here now: the backups already made are what stays on this computer. Said before
  // a copy the project's own location gives it, which holds only what was pushed or has synced, not these backups.
  if (risk) {
    // A copy kept some other way, which doesn't change this verdict: said after it, quietly.
    detail = places.join(' ');
    return say('warn', held ? 'Backups already made stay on this computer.' : 'Backups stay on this computer.', risk, fix, ...more);
  }
  // A copy the project's own location gives it, said as what is known: a remote has what was pushed to it, a synced
  // folder what has synced (#5514).
  if (places.length && !(auto?.running && auto.lastAt === null)) {
    const c = status.copies[0];
    return say(
      'ok',
      c.kind === 'git' ? 'Pushed commits are kept off this computer.' : `The project folder syncs to ${c.provider}.`,
      ...places,
      ...more
    );
  }
  if (auto)
    return say(
      'warn',
      auto.lastAt === null ? (auto.running ? FIRST_MAKING : 'The first backup is on its way.') : 'Backups may stay on this computer.',
      // Neither a cloud drive's nor known to be on another disk: where it is couldn't be told.
      auto.lastAt !== null && !auto.provider && auto.sameDisk === null
        ? `Which drive the backup folder is on couldn’t be told.${held ? '' : ' A folder your cloud drive syncs keeps a copy off this computer.'}`
        : null,
      ...more
    );
  return say(
    'warn',
    'Only on this computer.',
    'No backup or synced copy was found for this project. If this computer is lost or fails, the editable project goes with it.'
  );
}

/** A time as History says it: “Today, 2:34 PM”, “Nov 21, 10:34 AM”. */
const when = (at: number) => dayAndTime(new Date(at).toISOString());

/** A time inside a sentence: “today at 2:34 PM”, “Nov 21 at 10:34 AM”. */
function inSentence(at: number): string {
  const said = when(at);
  const cut = said.lastIndexOf(', ');
  return `${lowerDay(said.slice(0, cut))} at ${said.slice(cut + 2)}`;
}

/**
 * What there is to recover from (#6354): the newest backup still in the folder and how many the folder holds, as last
 * looked at; with none there, when the last one was made; while the newest lacks files the site uses, the backups kept
 * because they have them (#6475). The first label is the same in every state, so the values stay where the eye left them.
 */
function factsOf(auto: AutomaticBackup): BackupFact[] {
  // The first one being made is said by the verdict alone.
  if (auto.lastAt === null) return auto.running ? [] : [{ label: 'Newest backup', value: 'None yet', warn: true }];
  // None in the folder, which the verdict says: when the last one was made.
  if (auto.newestAt === null || !auto.count) return [{ label: 'Last one made', value: when(auto.lastAt) }];
  // After a failure the folder may not be there to look at: what is said of it is as it was last seen.
  const seen = auto.failure ? { note: 'when last checked' } : {};
  const unsure = auto.unsure ?? [];
  return [
    { label: 'Newest backup', value: when(auto.newestAt), ...seen },
    { label: 'In the folder', value: `${auto.count} ${auto.count === 1 ? 'backup' : 'backups'}`, ...seen },
    // Kept because they have files the newest lacks (#6475): which, and whether each could be checked (#6433).
    ...(auto.lacking && !auto.newerMissing && auto.lastWith.length
      ? [
          {
            label: auto.unheld ? 'With some of them' : 'With the missing files',
            value: auto.lastWith.join(', '),
            file: true as const,
            ...(unsure.length
              ? {
                  note: `${unsure.length === auto.lastWith.length ? (unsure.length === 1 ? 'it' : 'they') : list(unsure)} couldn’t be checked`,
                  noteWarn: true as const
                }
              : {})
          }
        ]
      : [])
  ];
}

/**
 * What is said of the files the newest backup lacks: where they are put back, and which backups are kept for them.
 * `lead`: said where something else is the verdict, so it first says what is missing.
 */
function lackingAdvice(auto: AutomaticBackup, lead = false): string[] {
  const one = auto.lacking === 1;
  const them = one ? 'it' : 'them';
  const files = one ? 'a file' : `${auto.lacking} files`;
  return [
    lead
      ? `The newest backup is also missing ${files} the site uses: open Project health to put ${them} back.`
      : `${one ? 'The file is' : 'The files are'} gone or damaged in the project: open Project health to put ${them} back.`,
    auto.lastWith.length
      ? `${auto.lastWith.length > 1 ? 'The last backups' : 'The last backup'} made with ${auto.unheld ? 'some of them' : them} ${auto.lastWith.length > 1 ? 'are' : 'is'} kept as well until a backup has ${them} again.`
      : `No backup this computer made in the folder has ${them}.`,
    auto.unheld && auto.lastWith.length
      ? `No backup this computer made in the folder has the ${auto.unheld === 1 ? 'other one' : `other ${auto.unheld}`}.`
      : ''
  ].filter(Boolean);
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
