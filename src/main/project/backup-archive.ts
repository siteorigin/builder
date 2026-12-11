/**
 * An automatic backup of the editable project (#5514): a ZIP file of the project as Duplicate project copies it (its
 * drafts, brief and to-do list included; its history, tools, builds and private files such as .env left out), written
 * to the folder the author chose and checked there before it counts.
 *
 * The ZIP is made and checked on this computer first: read back as File › Open Project reads a project ZIP file
 * (readProjectZip), every file unpacked with its CRC checked (extractEntries), and the project read from what was
 * unpacked as opening it reads it (readProject, its generated files' manifest, and the checks that keep a project with
 * inconsistent documents from opening). Only then is it copied to the backup folder, under a temporary name, compared byte for byte
 * with what was checked, and given its name. A folder that isn't there (a drive not plugged in) is never made: the
 * backup fails, saying so, and the backups already there are untouched.
 *
 * Older backups are removed only once a new one is in place, and only the ones this computer wrote for this project
 * to that folder and recorded (BackupRecord.files), each still the very file it wrote (its SHA-256, checked just
 * before it goes): anything else in the folder is never touched.
 *
 * No electron import: the record's file is passed in, so this is tested on its own.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { BACKUP_KEEP_MAX } from '@shared/backup';
import { slugify } from '@shared/routes';
import { zipDirectory } from '../zip';
import { extractEntries, isLocalState, readProjectZip } from '../unzip';
import { coreValidation } from '../../pipeline/validate';
import { readProject } from './documents';
import { atomicWrite, safeJoin, syncDir } from './fsutil';
import { isPrivateFileName } from './private-files';
import { FATAL_CODES } from './session-shared';

/** One backup this computer wrote and recorded: the folder it went to, its name there, its size and its SHA-256. */
export interface BackupFile {
  folder: string;
  name: string;
  size: number;
  /** Its modification time as written: a backup changed in place since (same size) isn't counted. */
  mtime: number;
  sha256: string;
  at: number;
}

/** The automatic backups of one project on this computer (its folder and ID: backupKey). */
export interface BackupRecord {
  /** Where backups go now; null once they are turned off (the backups written stay recorded, so they are still counted). */
  folder: string | null;
  intervalHours: number;
  keep: number;
  /** When the last backup to `folder` was written and checked. */
  lastAt: number | null;
  /** The last try's failure, while it is the latest outcome. */
  failure: { message: string; at: number } | null;
  /** Why older backups couldn't be removed after the last one. */
  pruneProblem: string | null;
  /** Saved or published since the last backup began, whether or not the project has closed since. */
  pending: boolean;
  /** Every backup written and not removed, to whichever folder, oldest first. */
  files: BackupFile[];
}

/** The backups recorded in `folder`. */
export const filesIn = (r: Pick<BackupRecord, 'files'>, folder: string | null) =>
  folder === null ? [] : r.files.filter((f) => f.folder === folder);

/** The name a backup ZIP is given: the site's, when it was made (UTC) and a few random letters, so two never collide. */
export function backupName(siteName: string, at: Date, random = randomBytes(3).toString('hex')): string {
  const stamp = at
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/:/g, '-');
  return `${backupPrefix(siteName)}${stamp}-${random}.zip`;
}

/** What every backup of a site starts with. */
export const backupPrefix = (siteName: string) => `${slugify(siteName) || 'website'}-backup-`;

/** Why the folder can't take a backup, in words a person can act on; null when it can. Never makes the folder. */
export async function folderProblem(folder: string): Promise<string | null> {
  try {
    const st = await fs.stat(folder);
    if (!st.isDirectory()) return `${folder} is not a folder. Choose another backup folder.`;
    await fs.access(folder, fs.constants.W_OK);
    return null;
  } catch (e) {
    return reachProblem(folder, e);
  }
}

/** What a failure to reach or write the backup folder says. */
export function reachProblem(folder: string, e: unknown): string {
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR')
    return `The backup folder ${folder} can’t be found. Connect the drive it is on, or choose another folder.`;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
    return `SiteOrigin Builder can’t write to the backup folder ${folder}. Choose another folder.`;
  if (code === 'ENOSPC') return `The backup folder ${folder} is full. Free up some space or choose another folder.`;
  return `The backup couldn’t be written to ${folder}: ${(e as Error)?.message ?? String(e)}`;
}

/**
 * Whether `file` holds the bytes recorded (by SHA-256) and is still the file they were read from: read through one open
 * file, then the name checked to lead to that same file, so a file put in its place meanwhile is never taken for it.
 */
async function sameFile(file: string, digest: string): Promise<boolean> {
  const handle = await fs.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) return false;
    const h = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) h.update(chunk as Buffer);
    if (h.digest('hex') !== digest) return false;
    const now = await fs.lstat(file);
    return now.isFile() && now.dev === opened.dev && now.ino === opened.ino && now.size === opened.size;
  } finally {
    await handle.close();
  }
}

/**
 * Whether anything of the project at `source` changed since `since` (ms since the epoch), as far as the copy of it at
 * `copy` shows: a file or folder the copy holds that the project no longer has, or one written since. A file a writer
 * changed while the copy was being made has a later time, whichever writer it was.
 */
export async function changedDuringCopy(source: string, copy: string, since: number, rel = ''): Promise<boolean> {
  for (const e of await fs.readdir(join(copy, rel), { withFileTypes: true })) {
    const inner = rel ? join(rel, e.name) : e.name;
    const st = await fs.lstat(join(source, inner)).catch(() => null);
    if (!st || st.mtimeMs >= since || st.ctimeMs >= since) return true;
    if (e.isDirectory() && (await changedDuringCopy(source, copy, since, inner))) return true;
  }
  // A file added to a folder since changes the folder's time.
  const top = await fs.lstat(join(source, rel)).catch(() => null);
  return !top || top.mtimeMs >= since;
}

export async function sha256(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/**
 * What an editor adds to a file's name for its copy: a backup (Emacs's numbered `.~1~` among them), a swap or undo file
 * (Vim's `.swp` to `.swa` and `.un~`, Kate's `.kate-swp`), what nano saves as it is cut off (`.save`, `.save.1`),
 * JetBrains' safe-write copies (`___jb_tmp___`), an autosave.
 */
const EDITOR_SUFFIX = /(\.~\d+~|\.un~|~|#|___jb_(tmp|old)___|\.kate-swp|\.save(\.\d+)?|\.(bak|old|orig|sw[a-p]|tmp|sav))+$/i;

/**
 * The private files known by their whole name (PRIVATE_FILE), not by an extension, and what a sync tool or a file
 * manager adds to one's name for its copy: a space or a bracket (`.env (Ana's conflicted copy)`, `.npmrc 2`,
 * `.auth copy`). A name going on with anything else is another file (`.npmrc.template`, `.environment.ts`).
 */
const NAMED_PRIVATE = /^(\.env|\.envrc|\.auth|\.dev\.vars|\.npmrc|\.netrc|\.git-credentials|id_(rsa|ed25519|ecdsa|dsa))(?=$|[\s(])/i;

/** What Syncthing puts in a conflicting copy's name, before its extension (`.sync-conflict-20261211-103005-ABCDEFG.env`). */
const SYNC_CONFLICT = /\.sync-conflict-\d{8}-\d{6}-[a-z0-9]{7}/i;

/**
 * Whether `name` is a copy an editor, a sync tool or a file manager left of a private file or folder
 * (isPrivateFileName), which the project copy keeps: `.env~`, `..env.swp`, `#.npmrc#`, `.npmrc.save.1`,
 * `.env (Ana's conflicted copy)`, `client.pem.bak`, a folder `.auth copy`. Only a copy: a file merely named like one
 * (`example-api-keys.json`, `primary.key.ts`, `.npmrc.template`) is the project's.
 */
function copyOfPrivate(name: string, folder: boolean): boolean {
  const named = name.replace(SYNC_CONFLICT, '');
  if (folder) return NAMED_PRIVATE.test(named);
  const bare = named.replace(EDITOR_SUFFIX, '');
  // Emacs's `#…#` and `.#…`, and Vim's swap and undo files, a dot before the name.
  const names = [named, bare, bare.replace(/^\.?#/, ''), ...(bare !== named ? [bare.replace(/^\./, '')] : [])];
  return names.some((n) => n && (isPrivateFileName(n) || NAMED_PRIVATE.test(n)));
}

/**
 * Remove, at any depth, what opening a project ZIP file leaves out as another computer's own (isLocalState), and the
 * copies an editor leaves of a private file (`.env~`, `client.pem~`, `#.npmrc#`), which the project copy keeps: a
 * backup goes to a folder others may read, a cloud drive's shared one among them.
 */
async function removeLocalState(root: string, rel = ''): Promise<void> {
  for (const e of await fs.readdir(join(root, rel), { withFileTypes: true })) {
    const inner = rel ? `${rel}/${e.name}` : e.name;
    if (isLocalState(inner) || copyOfPrivate(e.name, e.isDirectory())) {
      // In a read-only folder of the project (this app's copy of it, as it is): made writable first, so it goes.
      await fs.chmod(join(root, rel), 0o700).catch(() => undefined);
      await removeTree(join(root, inner));
      // Still there (a scanner holding it open on Windows): no backup, rather than one with it in.
      if (
        await fs.lstat(join(root, inner)).then(
          () => true,
          () => false
        )
      )
        throw new Error(`${inner} couldn’t be left out of the backup, so none was made. The next backup tries again.`);
    } else if (e.isDirectory()) await removeLocalState(root, inner);
  }
}

/**
 * Whether the project unpacked at `dir` opens as File › Open Project would open it: its documents read, its generated
 * files' manifest read, and none of the problems that stop a project with inconsistent documents from opening.
 */
async function checkOpens(dir: string): Promise<void> {
  const { state } = await readProject(dir);
  const manifest = await fs.readFile(join(dir, 'siteorigin', 'generated-manifest.json'), 'utf8').catch(() => null);
  // Empty or absent, opening starts from none; otherwise it takes what it parses as the generated files' record.
  if (manifest) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(manifest);
    } catch {
      parsed = undefined;
    }
    const files = (parsed as { files?: unknown } | null)?.files;
    const pending = (parsed as { pending?: unknown } | null)?.pending;
    // Each a file in the project, as generating the website reads them.
    const inProject = (paths: object) =>
      Object.keys(paths).every((path) => {
        try {
          safeJoin(dir, path);
          return true;
        } catch {
          return false;
        }
      });
    const usable =
      parsed === null ||
      (typeof parsed === 'object' &&
        !!files &&
        typeof files === 'object' &&
        !Array.isArray(files) &&
        inProject(files) &&
        (pending === undefined || (!!pending && typeof pending === 'object' && !Array.isArray(pending) && inProject(pending))));
    if (!usable)
      throw new Error(
        'siteorigin/generated-manifest.json is damaged, so the backup wouldn’t open. Open Project health to repair the project.'
      );
  }
  const fatal = coreValidation(state).core.filter((d) => d.severity === 'error' && FATAL_CODES.has(d.code));
  if (fatal.length)
    throw new Error(
      `The project’s documents are inconsistent, so the backup wouldn’t open: ${fatal
        .slice(0, 2)
        .map((d) => d.message)
        .join(' ')}`
    );
}

/**
 * Make a backup of the project `capture` copies into the folder it is given, and put it in `folder` as `name`. Throws,
 * in words a person can act on, when the copy can't be made, the ZIP doesn't read back as the project, or the folder
 * can't take it; nothing is left in `folder` then.
 */
export async function writeBackup(opts: {
  folder: string;
  name: string;
  capture: (dest: string) => Promise<void>;
  signal?: AbortSignal;
  /** Where the ZIP is made and checked first (a test's folder); the system's temporary folder otherwise. */
  scratch?: string;
  /** Throws to stop the ZIP going into the folder, just before it would (the folder no longer fit for it). */
  beforeWrite?: () => Promise<void>;
}): Promise<BackupFile & { synced: boolean }> {
  const { folder, name, signal } = opts;
  const before = await folderProblem(folder);
  if (before) throw new Error(before);
  await sweepUnfinished(opts.folder, opts.name);
  if (opts.scratch) await fs.mkdir(opts.scratch, { recursive: true });
  const staging = await fs.mkdtemp(join(opts.scratch ?? tmpdir(), 'siteorigin-backup-'));
  try {
    const project = join(staging, 'project');
    await fs.mkdir(project);
    await opts.capture(project);
    signal?.throwIfAborted();
    // Nothing opening the ZIP file would leave out goes in: a vendored checkout's own Git history and remotes, say.
    await removeLocalState(project);
    const zip = join(staging, name);
    const root =
      name
        .replace(/\.zip$/, '')
        .replace(/[^\w.-]/g, '-')
        .replace(/^[^\w]+/, '') || 'project';
    await zipDirectory(project, zip, root, undefined, () => signal?.throwIfAborted());
    // Read back as opening the ZIP file would, every file of it unpacked and checked, then the project read.
    const read = await readProjectZip(zip);
    if (read.kind !== 'project') throw new Error('The backup ZIP file didn’t read back as a project, so it wasn’t kept.');
    const check = join(staging, 'check');
    await fs.mkdir(check);
    await extractEntries(zip, read.entries, read.root, check, signal);
    await checkOpens(check);
    signal?.throwIfAborted();
    const digest = await sha256(zip);
    // Into the folder under a name no backup has, then compared with what was checked, then named.
    // The folder as it is now, just before anything goes in it.
    await opts.beforeWrite?.();
    const tmp = join(folder, `.${name}.${randomBytes(4).toString('hex')}.partial`);
    const final = join(folder, name);
    try {
      await fs.copyFile(zip, tmp, fs.constants.COPYFILE_EXCL);
      // On the drive, not in its cache, before it counts: older backups are removed once it does.
      const written = await fs.open(tmp, 'r+');
      try {
        await written.sync();
      } finally {
        await written.close();
      }
      if ((await sha256(tmp)) !== digest)
        throw new Error(`The backup written to ${folder} didn’t match the one checked, so it wasn’t kept.`);
      signal?.throwIfAborted();
      // Never over a file already there.
      if (
        await fs.lstat(final).then(
          () => true,
          () => false
        )
      )
        throw new Error(`${final} is already there.`);
      await fs.rename(tmp, final);
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      // A file system's error, said for the folder; an abort or a failed check as it is.
      if (typeof (e as NodeJS.ErrnoException)?.code === 'string' && !signal?.aborted) throw new Error(reachProblem(folder, e));
      throw e;
    }
    // Its name made lasting too, where the drive can. It is in the folder whatever this says (its bytes were flushed),
    // but older backups wait for one whose name is known to last (`synced`).
    const synced = await syncDir(folder).then(
      () => true,
      () => false
    );
    const st = await fs.stat(final);
    return { folder, name, size: st.size, mtime: st.mtimeMs, sha256: digest, at: Date.now(), synced };
  } finally {
    await removeTree(staging);
  }
}

/** How old an unfinished backup must be to be taken for one cut short: no backup takes that long to go in. */
/**
 * How many backups recorded in a folder but not there now stay on the list: more than the most kept on each of a few
 * drives taken in turn at the same path, few enough that backups removed by hand don't add up for ever.
 */
const MISSING_KEPT = 4 * BACKUP_KEEP_MAX;

const LEFTOVER_MS = 24 * 3600 * 1000;

/**
 * Remove what a backup of this project cut short (the app quit, the computer stopped) left in `folder`: its unfinished
 * file, by the exact name writeBackup gives one (the project's backup name, then `.zip.`, 8 hex digits and `.partial`,
 * behind a dot), and only once a day old. (Its staging copy is cleared by clearStaging when the app starts.)
 */
async function sweepUnfinished(folder: string, name: string): Promise<void> {
  const prefix = name.replace(/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-[0-9a-f]{6}\.zip$/, '');
  if (prefix === name) return;
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mine = new RegExp(`^\\.${escaped}\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}Z-[0-9a-f]{6}\\.zip\\.[0-9a-f]{8}\\.partial$`);
  for (const e of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
    if (!e.isFile() || !mine.test(e.name)) continue;
    const st = await fs.lstat(join(folder, e.name)).catch(() => null);
    if (st && st.mtimeMs < Date.now() - LEFTOVER_MS) await fs.rm(join(folder, e.name), { force: true }).catch(() => undefined);
  }
}

/**
 * Clear the staging copies left in `scratch`, a folder of this app's own, by backups the app quit during. Called as the
 * app starts, before any backup: nothing else is ever there.
 */
export async function clearStaging(scratch: string): Promise<void> {
  for (const e of await fs.readdir(scratch, { withFileTypes: true }).catch(() => []))
    if (e.isDirectory() && e.name.startsWith('siteorigin-backup-')) await removeTree(join(scratch, e.name));
}

/** Remove a folder of this app's own, with any read-only folder the project's copy brought into it made writable first. */
async function removeTree(dir: string): Promise<void> {
  if (
    await fs.rm(dir, { recursive: true, force: true }).then(
      () => true,
      () => false
    )
  )
    return;
  const writable = async (at: string): Promise<void> => {
    await fs.chmod(at, 0o700).catch(() => undefined);
    for (const e of await fs.readdir(at, { withFileTypes: true }).catch(() => [])) if (e.isDirectory()) await writable(join(at, e.name));
  };
  await writable(dir);
  await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Whether what is at a backup's name now is that backup as it was written: a file of its size, modified when it was (to
 * within the two seconds a FAT or exFAT drive rounds a time to). One changed in place since, or replaced, isn't.
 * (Reading each in whole every time would cost too much; its bytes are compared before it is removed.)
 */
export function asWritten(st: { isFile(): boolean; size: number; mtimeMs: number } | null, f: BackupFile): boolean {
  return !!st && st.isFile() && st.size === f.size && Math.abs(st.mtimeMs - f.mtime) <= 2000;
}

/**
 * Remove the oldest of the backups recorded in `folder` until `keep` are left, the others recorded (in other folders)
 * as they are. Only plain files named as written (no folder in the name), each still as written (asWritten) and, just
 * before it is kept or goes, the very file written (its SHA-256): one changed, moved or replaced since is no longer this
 * app's, and is forgotten, not removed. Newest is last recorded, whatever the clock said; `keep` is asked before each
 * removal, so a number raised meanwhile is kept to. Stops once
 * `signal` aborts (backups turned off or moved meanwhile). Returns every file still recorded, and why any couldn't be
 * removed.
 */
export async function pruneBackups(
  folder: string,
  files: readonly BackupFile[],
  keep: number | (() => number),
  signal?: AbortSignal
): Promise<{ files: BackupFile[]; problem: string | null }> {
  const keeping = typeof keep === 'number' ? () => keep : keep;
  const kept: BackupFile[] = [];
  const present: BackupFile[] = [];
  const missing: BackupFile[] = [];
  // Oldest first as recorded (the order they were made in), whatever the clock said when each was.
  for (const f of files.filter((x) => x.folder === folder)) {
    if (basename(f.name) !== f.name || f.name.startsWith('.') || f.name.includes('\\')) continue;
    const st = await fs.lstat(join(folder, f.name)).then(
      (x) => x,
      (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : undefined)
    );
    // Couldn't be looked at now (a share that dropped for a moment): kept on the list, as it is.
    if (st === undefined) kept.push(f);
    // Not there: kept on the list but not counted. The drive may be unplugged, or another one is at the same path
    // (backup drives taken in turn), and its backups are counted and kept to the number again when it is back.
    else if (st === null) missing.push(f);
    // Changed or replaced since: forgotten, neither kept as one of the newest nor removed (asWritten).
    else if (asWritten(st, f)) present.push(f);
  }
  const order = [...present].reverse();
  let failed = 0;
  // The newest that are still the very files written stay, so an older good backup is never removed to keep one
  // damaged since. An unreadable one stays on the list, but not as one of the good ones.
  let good = 0;
  for (const f of order) {
    const file = join(folder, f.name);
    if (signal?.aborted) {
      kept.push(f);
      continue;
    }
    let same: boolean;
    try {
      same = await sameFile(file, f.sha256);
    } catch (e) {
      // Gone as it was read (a drive unplugged): missing, as above.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') missing.push(f);
      else kept.push(f);
      continue;
    }
    if (!same) continue;
    if (good < keeping() || signal?.aborted) {
      good++;
      kept.push(f);
      continue;
    }
    try {
      await fs.rm(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        failed++;
        kept.push(f);
      }
    }
  }
  // Only the newest of those not there stay on the list, so backups removed by hand don't add up for ever.
  kept.push(...files.filter((f) => missing.includes(f)).slice(-MISSING_KEPT));
  return {
    // In the order they were recorded.
    files: files.filter((f) => f.folder !== folder || kept.includes(f)),
    problem: failed
      ? `${failed === 1 ? 'An older backup' : `${failed} older backups`} couldn’t be removed from ${folder}, so the folder holds more than ${keeping()}.`
      : null
  };
}

/** The record of a project's backups is kept by its ID and folder: a copy of it elsewhere has backups of its own. */
export const backupKey = (projectId: string, dir: string) => `${projectId}\n${dir}`;

/**
 * This computer's records of every project's automatic backups, in one file of the app's own (`project-backups.json`
 * in its data folder), never in the project: where backups go is this computer's choice, and a project synced to
 * another computer or handed over doesn't take it along. Writes are one at a time, each of the records as they are.
 */
export class BackupStore {
  /** The records as read once, then as changed: one read however many ask at once, so no change lands in a copy. */
  private cache: Promise<Record<string, BackupRecord>> | null = null;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: () => string) {}

  private load(): Promise<Record<string, BackupRecord>> {
    this.cache ??= fs.readFile(this.file(), 'utf8').then(
      (text) => {
        let parsed: { projects?: unknown } | null = null;
        try {
          parsed = JSON.parse(text) as { projects?: unknown };
        } catch {
          // Damaged: read as no records, as a missing file is.
        }
        const projects = parsed && typeof parsed.projects === 'object' && parsed.projects ? parsed.projects : {};
        return Object.fromEntries(Object.entries(projects).filter(([, r]) => validRecord(r))) as Record<string, BackupRecord>;
      },
      (e: NodeJS.ErrnoException) => {
        // None there (no such file, or a file where a folder of its path would be): no records yet.
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return {};
        // Couldn't be read now: read again next time, never taken as no records (writing those would lose every
        // other project's).
        this.cache = null;
        throw e;
      }
    );
    return this.cache;
  }

  async get(key: string): Promise<BackupRecord | null> {
    return (await this.load())[key] ?? null;
  }

  /**
   * Change one project's record (null removes it) and write the records. A change the author asked for (`asked`) is
   * taken only once written, so one that failed changes nothing; what a backup records is taken at once, so a backup
   * that couldn't be recorded still counts in this app run (its time and failure pace the next try).
   */
  async update(
    key: string,
    change: (r: BackupRecord | null) => BackupRecord | null,
    opts: { asked?: boolean } = {}
  ): Promise<BackupRecord | null> {
    const run = this.writes.then(async () => {
      const all = await this.load();
      const next = change(all[key] ?? null);
      const after = { ...all };
      if (next) after[key] = next;
      else delete after[key];
      const take = () => {
        if (next) all[key] = next;
        else delete all[key];
      };
      if (!opts.asked) take();
      await atomicWrite(this.file(), JSON.stringify({ projects: after }, null, 2), { mode: 0o600 });
      if (opts.asked) take();
      return next;
    });
    this.writes = run.catch(() => undefined);
    return run;
  }
}

function validRecord(r: unknown): r is BackupRecord {
  const x = r as BackupRecord;
  return (
    !!x &&
    (typeof x.folder === 'string' || x.folder === null) &&
    typeof x.intervalHours === 'number' &&
    typeof x.keep === 'number' &&
    typeof x.pending === 'boolean' &&
    Array.isArray(x.files) &&
    x.files.every(
      (f) =>
        f &&
        typeof f.folder === 'string' &&
        typeof f.name === 'string' &&
        typeof f.size === 'number' &&
        typeof f.mtime === 'number' &&
        typeof f.sha256 === 'string' &&
        typeof f.at === 'number'
    )
  );
}
