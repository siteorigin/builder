/**
 * An automatic backup of the editable project (#5514): a ZIP file of the project as Duplicate project copies it (its
 * drafts, brief and to-do list included; its history, tools, builds and private files such as .env left out), written
 * to the folder the author chose and checked there before it counts.
 *
 * It holds a mark saying when it was made (handover-marker.ts), so opening it lists the project in Saved versions as a
 * recovered copy (#5898): the versions saved in the project itself are no part of it.
 *
 * The ZIP is made and checked on this computer first: read back as File › Open Project reads a project ZIP file
 * (readProjectZip), every file unpacked with its CRC checked (extractEntries), and the project read from what was
 * unpacked as opening it reads it (readProject, its generated files' manifest, and the checks that keep a project with
 * inconsistent documents from opening). Only then is it copied to the backup folder, under a temporary name, compared byte for byte
 * with what was checked, and given its name. A folder that isn't there (a drive not plugged in) is never made: the
 * backup fails, saying so, and the backups already there are untouched.
 *
 * Older backups are removed only once a new one is in place, and only the ones this computer wrote for this project
 * to that folder and recorded (BackupRecord.files), each still as it wrote it (its size and modification time, read
 * without opening it, so a cloud drive's online-only copy stays online): anything else in the folder is never touched.
 *
 * No electron import: the record's file is passed in, so this is tested on its own.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, promises as fs, type Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { BACKUP_KEEP_MAX, isBackupKeep } from '@shared/backup';
import { originalUnusable } from '@shared/api';
import { slugify } from '@shared/routes';
import type { ProjectState } from '@shared/types';
import { missingWebsiteAssets } from '../export';
import { zipDirectory } from '../zip';
import { extractEntries, isLocalState, readProjectZip } from '../unzip';
import { coreValidation } from '../../pipeline/validate';
import { assetUsages } from '../../pipeline/apply';
import { readProject } from './documents';
import { findMissingAssetFiles } from './asset-files';
import { atomicWrite, safeJoin, syncDir } from './fsutil';
import { usableManifest } from './damaged-records';
import { markHandover } from './handover-marker';
import { isPrivateFileName } from './private-files';
import { FATAL_CODES, LOCAL_DIR } from './session-shared';

/** One backup this computer wrote and recorded: the folder it went to, its name there, its size, time and SHA-256. */
export interface BackupFile {
  folder: string;
  name: string;
  size: number;
  /** Its modification time as written: a backup changed in place since (same size) isn't counted. */
  mtime: number;
  sha256: string;
  at: number;
  /**
   * The files the site uses it was made without (#6349), by their paths in the project: library images' originals and
   * smaller copies, documents, videos, recordings and fonts missing or damaged in the project as it was copied, as
   * Project health counts them, and the documents the project held that its folder was missing (#6376). Absent when it
   * has them all. One lacking a file never displaces the newest backup made with it (pruneBackups, #6475).
   */
  lacking?: string[];
  /**
   * When it was last kept for files a newer backup lacks, it couldn't be read to check it was still as written (#6433):
   * held online only, or unreadable. It never stands alone for them then (settle). Absent once checked.
   */
  unchecked?: boolean;
  /**
   * The files it was made with, of those any backup can be made without, by their paths in the project: every library
   * item's original and smaller copies that are there and whole, used or not, and every document and project code
   * component's file it holds. Only a file it lists is taken to be in it (#6530): a backup of a version that never had a
   * picture or a post doesn't list its files, and is never kept or named for them.
   */
  held: string[];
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
    return `SiteOrigin Studio can’t write to the backup folder ${folder}. Choose another folder.`;
  if (code === 'ENOSPC') return `The backup folder ${folder} is full. Free up some space or choose another folder.`;
  return `The backup couldn’t be written to ${folder}: ${(e as Error)?.message ?? String(e)}`;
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
  // A file added to a folder since changes the folder's time; moving one, the project's own among them (moved out and
  // back while it was copied, #6449), changes its status time.
  const top = await fs.lstat(join(source, rel)).catch(() => null);
  return !top || top.mtimeMs >= since || top.ctimeMs >= since;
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
 * manager adds to one's name for its copy: a space or a bracket, then no extension (`.env (Ana's conflicted copy
 * 2026-12-11)`, `.npmrc 2`, `.auth copy`). A name going on otherwise is another file (`.npmrc.template`,
 * `.environment.ts`, `.npmrc (example).txt`).
 */
const NAMED_PRIVATE = /^(\.env|\.envrc|\.auth|\.dev\.vars|\.npmrc|\.netrc|\.git-credentials|id_(rsa|ed25519|ecdsa|dsa))(?=$|[\s(][^.]*$)/i;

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
 * files' manifest read, and none of the problems that stop a project with inconsistent documents from opening. Returns
 * what it read.
 */
async function checkOpens(dir: string): Promise<{ state: ProjectState; raw: ReadonlyMap<string, string> }> {
  const { state, raw } = await readProject(dir);
  const manifest = await fs.readFile(join(dir, 'siteorigin', 'generated-manifest.json'), 'utf8').catch(() => null);
  // Empty or absent, opening starts from none; otherwise it takes what it parses as the generated files' record.
  if (manifest) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(manifest);
    } catch {
      parsed = undefined;
    }
    const usable = parsed === null || usableManifest(dir, parsed);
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
  return { state, raw };
}

/**
 * What the project unpacked at `dir` (read as `state`, its documents' text `raw`) is without and what it has, by path.
 * Without (BackupFile.lacking): each missing or damaged file of a library image, document, video, recording or font the
 * site uses, in its documents or by address in its code, and each project code component's file. Has (BackupFile.held):
 * every library item's file that is there and whole, used or not, and every document and code component's file read.
 */
async function backupContents(
  dir: string,
  state: ProjectState,
  raw: ReadonlyMap<string, string>
): Promise<{ lacking: string[]; held: string[] }> {
  const used = assetUsages(state);
  const assets = state.assets.assets;
  // Every library item's files are looked at, used or not, as Project health looks at those it uses: one used again
  // later is in this backup only if it was here and whole (#6530).
  const missing = await findMissingAssetFiles(dir, assets);
  // One only the author's own code names by its address is used as well, though no document says so (#6386).
  const named = new Set((await missingWebsiteAssets(dir, state)).filter((m) => m.used).map((m) => m.asset.id));
  const paths = new Set<string>();
  const unwhole = new Set<string>();
  const fileOf = new Map(Object.values(assets).map((a) => [a?.id, a?.file]));
  for (const m of missing) {
    const file = fileOf.get(m.assetId);
    // An original that is there but is not the picture recorded (#6386) is not whole either: an earlier backup may hold
    // the one the site is of.
    for (const f of [...(originalUnusable(m) && typeof file === 'string' ? [file] : []), ...m.variants]) {
      unwhole.add(f);
      if (used[m.assetId] || named.has(m.assetId)) paths.add(f);
    }
  }
  const gone = async (rel: string) => {
    try {
      // A folder or a link in its place holds nothing to load either.
      return !(await fs.lstat(safeJoin(dir, rel))).isFile();
    } catch {
      return true;
    }
  };
  const sizeOf = (rel: string) =>
    fs.lstat(safeJoin(dir, rel)).then(
      (st) => (st.isFile() ? st.size : -1),
      () => -1
    );
  // The others of the files findMissingAssetFiles looks at, as it looks at them: an original, and the smaller copies of
  // anything but a font.
  const held = new Set<string>();
  for (const a of Object.values(assets)) {
    if (!a || !HELD_KINDS.has(a.kind) || typeof a.file !== 'string') continue;
    for (const f of [a.file, ...(a.kind === 'font' ? [] : (a.variants ?? []).map((v) => v?.file))])
      if (typeof f === 'string' && !unwhole.has(f)) held.add(f);
    // A cropped or turned picture's source (#1932): its file again in a version from before the edit. Only one of the
    // size its edit recorded, so a copy cut short is never credited.
    const source = a.edit?.source;
    if (typeof source?.file === 'string' && !unwhole.has(source.file) && (await sizeOf(source.file)) === source.bytes)
      held.add(source.file);
  }
  // A project code component whose file is gone (#6419): deleted outside the app, its code is only in the editor and in
  // older backups, whatever the watcher has said of it by the time they would be pruned.
  for (const c of Object.values(state.components))
    if (c.sourcePath && (await gone(c.sourcePath))) paths.add(c.sourcePath);
    else if (c.sourcePath) held.add(c.sourcePath);
  // Every document read: what reading the project found there.
  for (const rel of raw.keys()) if (!paths.has(rel)) held.add(rel);
  return { lacking: [...paths].sort(), held: [...held].sort() };
}

/** The kinds of library item whose files findMissingAssetFiles looks at. */
const HELD_KINDS: ReadonlySet<string> = new Set(['image', 'document', 'video', 'audio', 'font']);

const CHANGED = (final: string) =>
  `${final} changed as it was saved, so it doesn’t count as a backup and the older backups are kept. Back up again.`;

/**
 * The file at `file` as it is, when it holds exactly the `size` bytes hashed to `digest` and stayed the same file while
 * it was read; null when it doesn't.
 */
async function delivered(file: string, size: number, digest: string) {
  const before = await fs.lstat(file);
  if (!before.isFile() || before.size !== size || (await sha256(file)) !== digest) return null;
  const after = await fs.lstat(file);
  const same = after.dev === before.dev && after.ino === before.ino && after.size === before.size && after.mtimeMs === before.mtimeMs;
  return after.isFile() && same ? after : null;
}

/**
 * Make a backup of the project `capture` copies into the folder it is given, and put it in `folder` as `name`. Throws,
 * in words a person can act on, when the copy can't be made, the ZIP doesn't read back as the project, or the folder
 * can't take it; nothing is left in `folder` then, except a file found changed under the backup's name once it was named
 * (left unrecorded, since it may be another's by then).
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
    const captured = new Date().toISOString();
    await opts.capture(project);
    signal?.throwIfAborted();
    // Nothing opening the ZIP file would leave out goes in: a vendored checkout's own Git history and remotes, say.
    await removeLocalState(project);
    await markHandover(project, captured);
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
    const opened = await checkOpens(check);
    const { lacking, held } = await backupContents(check, opened.state, opened.raw);
    signal?.throwIfAborted();
    const digest = await sha256(zip);
    const size = (await fs.stat(zip)).size;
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
    // Read again under its name, as it will be counted and kept, before it counts: a file emptied, cut short or replaced
    // as it was named is no backup, and older backups never make way for it (#6477). It is left as it is, unrecorded:
    // what is there by then may be another's.
    const st = await delivered(final, size, digest).catch(async (e: unknown) => {
      // Gone from a folder still there: changed like any other, not a drive to connect.
      const gone = (e as NodeJS.ErrnoException)?.code === 'ENOENT' && !(await folderProblem(folder));
      throw new Error(gone ? CHANGED(final) : reachProblem(folder, e));
    });
    if (!st) throw new Error(CHANGED(final));
    return {
      folder,
      name,
      size: st.size,
      mtime: st.mtimeMs,
      sha256: digest,
      at: Date.now(),
      ...(lacking.length ? { lacking } : {}),
      held,
      synced
    };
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
 * None is read: a cloud drive may hold it online only, and reading it would download it again.
 */
export function asWritten(st: { isFile(): boolean; size: number; mtimeMs: number } | null, f: BackupFile): boolean {
  return !!st && st.isFile() && st.size === f.size && Math.abs(st.mtimeMs - f.mtime) <= 2000;
}

/**
 * Remove the oldest of the backups recorded in `folder` until `keep` are left, the others recorded (in other folders)
 * as they are. Only plain files named as written (no folder in the name), each still as written (asWritten), none of
 * them read: one changed, moved or replaced since is no longer this app's, and is forgotten, not removed; one not there
 * (a drive taken out) stays recorded. Newest is last recorded, whatever the clock said; `keep` is asked before each
 * removal, so a number raised meanwhile is kept to, and one that can't be kept (isBackupKeep) removes none. Stops once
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
  const stats = new Map<BackupFile, Stats>();
  /** Those whose check was told again: kept as told. */
  const told = new Map<BackupFile, BackupFile>();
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
    else if (asWritten(st, f)) {
      present.push(f);
      stats.set(f, st);
    }
  }
  let failed = 0;
  // The newest still as they were written stay. None is read: a cloud drive may hold the older ones online only, and
  // reading them would download them all again.
  let good = 0;
  // The files a backup kept as one of the newest was made without that none kept newer than it holds. For each, the
  // newest backup that holds it stays too, past the number kept (#6349): a backup made after a file went missing never
  // displaces the last one that has it, whatever else that one lacks (#6475), and one that doesn't hold it (a backup of
  // a version without it) never stands in for it (#6530).
  let need = new Set<string>();
  const holding = new Set<string>();
  // Of those, the files a backup kept for them that couldn't be checked has, and those only such backups have (settle).
  const doubt = new Set<string>();
  const unsure = new Set<string>();
  for (const f of [...present].reverse()) {
    const file = join(folder, f.name);
    // Kept for files newer ones lack: read first, since only a backup still as it was made has them (#6433). Its size
    // and time say nothing of a byte changed in place since. One with files only unchecked ones have is read too, and
    // kept unless it is found damaged. None other is read.
    const holds: boolean = hasSome(f, need);
    const surer: boolean = hasSome(f, unsure);
    const check: Checked | null = (holds || surer) && !signal?.aborted ? await checkBackup(file, f, stats.get(f)!, signal) : null;
    // Damaged since: forgotten, neither kept nor removed, as one changed in place is (asWritten).
    if (check === 'damaged' && !signal?.aborted) continue;
    const now: BackupFile = check && !signal?.aborted ? (check === 'unchecked' ? { ...f, unchecked: true } : withoutUnchecked(f)) : f;
    if (now !== f) told.set(f, now);
    // A number that can't be kept (a record damaged since: none, a fraction, one out of range) removes nothing (#6459).
    const keep = keeping();
    const newest = !isBackupKeep(keep) || good < keep || !!signal?.aborted;
    if (newest || holds || surer) {
      if (newest) {
        good++;
        for (const p of f.lacking ?? []) if (!holding.has(p)) need.add(p);
      }
      kept.push(f);
      need = settle(need, now, doubt, unsure);
      for (const p of f.held) if (!need.has(p)) holding.add(p);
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
    files: files.filter((f) => f.folder !== folder || kept.includes(f)).map((f) => told.get(f) ?? f),
    problem: failed
      ? `${failed === 1 ? 'An older backup' : `${failed} older backups`} couldn’t be removed from ${folder}, so the folder holds more than ${keeping()}.`
      : null
  };
}

/** Of `need`, the files `f` was made without too: those it doesn't hold (BackupFile.held). */
function lackedBy(need: ReadonlySet<string>, f: BackupFile): Set<string> {
  if (!need.size) return new Set();
  const held = new Set(f.held);
  return new Set([...need].filter((p) => !held.has(p)));
}

/** Whether `f` holds any of `need`: it lacks fewer than all of them. */
const hasSome = (f: BackupFile, need: ReadonlySet<string>) => lackedBy(need, f).size < need.size;

/**
 * Of `need`, what is still needed once `f`, kept for some of it, is: what it was made without. One that couldn't be
 * checked (unchecked) has what it was made with only where another unchecked one kept for it has it too (`doubt`, added
 * to): an older backup stays for it, and two such copies settle it, so a folder held online only isn't kept whole. Those
 * settled so stay `unsure` until the next one with them, checked or not, is kept too: never displaced by them.
 */
function settle(need: ReadonlySet<string>, f: BackupFile, doubt: Set<string>, unsure: Set<string>): Set<string> {
  const lacked = lackedBy(need, f);
  const held = new Set(f.held);
  for (const p of [...unsure]) if (held.has(p)) unsure.delete(p);
  if (!f.unchecked) return lacked;
  const has = [...need].filter((p) => !lacked.has(p));
  for (const p of has) if (doubt.has(p)) unsure.add(p);
  for (const p of has) doubt.add(p);
  return new Set([...lacked, ...has.filter((p) => !unsure.has(p))]);
}

type Checked = 'ok' | 'damaged' | 'unchecked';

const withoutUnchecked = (f: BackupFile): BackupFile => {
  if (!f.unchecked) return f;
  const { unchecked: _, ...rest } = f;
  return rest;
};

/**
 * Whether a backup (`st` its lstat) is still the one written, by its SHA-256 (#6433): `damaged` when it read through
 * and differs, `unchecked` when it couldn't be read, or is held online only (no block of it on this drive), which would
 * download it.
 */
async function checkBackup(file: string, f: BackupFile, st: Stats, signal?: AbortSignal): Promise<Checked> {
  if (st.blocks === 0 && st.size > 0) return 'unchecked';
  try {
    const h = createHash('sha256');
    for await (const chunk of createReadStream(file, { signal })) h.update(chunk as Buffer);
    return h.digest('hex') === f.sha256 ? 'ok' : 'damaged';
  } catch {
    return 'unchecked';
  }
}

/**
 * Of a folder's backups, newest first, those after the first that have what it was made without (#6475): for each file
 * it lacks, the newest that holds it (#6530), each named once; and how many of those files none of them holds.
 */
export function lastWith(newestFirst: readonly BackupFile[]): { holders: BackupFile[]; unheld: number } {
  const [newest, ...older] = newestFirst;
  let need = new Set(newest?.lacking);
  const doubt = new Set<string>();
  const unsure = new Set<string>();
  const holders: BackupFile[] = [];
  for (const f of older) {
    if (!need.size && !unsure.size) break;
    if (!hasSome(f, need) && !hasSome(f, unsure)) continue;
    holders.push(f);
    // One that couldn't be checked when it was kept for them doesn't stand alone for them: the one before it is named
    // too, and one older still, as pruneBackups keeps them (settle, #6433).
    need = settle(need, f, doubt, unsure);
  }
  return { holders, unheld: [...need].filter((p) => !doubt.has(p)).length };
}

/** The record of a project's backups is kept by its ID and folder: a copy of it elsewhere has backups of its own. */
export const backupKey = (projectId: string, dir: string) => `${projectId}\n${dir}`;

/** The project folder a record's key (backupKey) is for. */
const backupKeyFolder = (key: string) => key.slice(key.indexOf('\n') + 1);

/**
 * The records of automatic backups couldn't be read as they are now (unreadable, or not whole: cut short, emptied or
 * changed by hand), so nothing is taken from them or written over them until they can be (#6462).
 */
export class BackupRecordsUnreadable extends Error {
  /** Why, in a word or two (an error's code, or that the file isn't whole). */
  readonly why: string;
  constructor(file: string, why: string) {
    super(
      `This computer’s backup settings couldn’t be read (${why}), so no project’s backups are changed until they can be. They are in ${file}.`
    );
    this.name = 'BackupRecordsUnreadable';
    this.why = why;
  }
}

/** The records as read: those that can be used, the others (kept as they are, never used, never lost), and the claims. */
export interface Records {
  records: Record<string, BackupRecord>;
  others: Record<string, unknown>;
  /**
   * What is set aside for a folder a ZIP file is being unpacked into (#6533), by the token of its claim (Claim): kept on
   * disk until the copy is known to have landed there (dropped) or not (put back), so an app run that stops in between
   * loses neither. One that can't be used is kept as it is, as the others are.
   */
  claims: Record<string, unknown>;
}

/** The records of every project kept for the folder `dir`, set aside while a copy is unpacked into it (setAside). */
interface Claim {
  dir: string;
  projects: Record<string, unknown>;
}

const validClaim = (c: unknown): c is Claim => isObject(c) && typeof c.dir === 'string' && isObject(c.projects);

/** The name of the mark, in its `.siteorigin` folder, of the copy unpacked under a claim's token (#6533). */
const claimMark = (token: string) => `unpacked-${token}`;
const CLAIM_MARK = /^unpacked-[a-f0-9]{32}$/;
/** Only a token this app makes is ever part of a path: a records file changed by hand can say anything. */
const CLAIM_TOKEN = /^[a-f0-9]{32}$/;

/**
 * Mark the copy being unpacked in `staged` as the one unpacked under the claim `token` (#6533), and as no other: the mark
 * of a folder tried before (someone else's files in it) is removed, so it never goes with the copy. A ZIP file's own
 * `.siteorigin` is never unpacked (isLocalState), so no ZIP file brings one.
 */
export async function markUnpacked(staged: string, token: string | null): Promise<void> {
  const local = join(staged, LOCAL_DIR);
  const there = await fs.readdir(local).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [] as string[];
    throw e;
  });
  for (const name of there.filter((n) => CLAIM_MARK.test(n))) await fs.rm(join(local, name), { force: true });
  if (!token) return;
  await fs.mkdir(local, { recursive: true });
  await fs.writeFile(join(local, claimMark(token)), '', { flag: 'wx' });
  await syncDir(local);
  await syncDir(staged);
}

/**
 * Whether the copy unpacked under `token` is in the folder `dir` (#6533): true when the folder holds its mark, false when
 * something else is there (the project it was unpacked over, put back), and null when nothing is (the copy may have
 * been moved away, and the empty folder claimed for it says nothing of where it went) or that can't be told now.
 */
async function claimLanded(dir: string, token: string): Promise<boolean | null> {
  // What is at `p` by its own type, never through a link: none (null), or undefined when that can't be told.
  const at = (p: string) =>
    fs.lstat(p).then(
      (st) => st,
      (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : undefined)
    );
  const folder = await at(dir);
  if (!folder) return null;
  if (!folder.isDirectory()) return false;
  if (!(await fs.readdir(dir).catch(() => [])).length) return null;
  const local = await at(join(dir, LOCAL_DIR));
  if (local === undefined) return null;
  if (!local?.isDirectory()) return false;
  const mark = await at(join(dir, LOCAL_DIR, claimMark(token)));
  if (mark === undefined) return null;
  // Its move on disk, as landed makes sure, before anything is dropped for it.
  return (
    !!mark?.isFile() &&
    (await syncDir(dirname(dir)).then(
      () => true,
      () => null
    ))
  );
}

/**
 * This computer's records of every project's automatic backups, in one file of the app's own (`project-backups.json`
 * in its data folder), never in the project: where backups go is this computer's choice, and a project synced to
 * another computer or handed over doesn't take it along. Writes are one at a time, each of the records as they are.
 * Only a change writes them, and each write keeps every other project's record, one that can't be used included: a
 * project without backups never writes over the others' (#6462).
 */
export class BackupStore {
  /** The records as read once, then as changed: one read however many ask at once, so no change lands in a copy. */
  private cache: Promise<Records> | null = null;
  /** Records taken but not yet written (a write that failed): while there are any, every update writes them. */
  private unwritten = new Set<string>();
  private writes: Promise<unknown> = Promise.resolve();
  /** Updates queued or being written. */
  private queued = 0;
  /** The claims of copies this app run is unpacking: never settled from their folder, which says nothing yet (#6533). */
  private unpacking = new Set<string>();

  constructor(private readonly file: () => string) {}

  /** Whether an update is still to be written: the app waits for it as it quits. */
  get busy(): boolean {
    return this.queued > 0;
  }

  /** Once every update queued so far is written, or failed. */
  settled(): Promise<void> {
    return this.writes.then(() => undefined);
  }

  /** Whether `key`'s record is on disk as taken: not one taken from a write that failed and not written since (#6453). */
  written(key: string): boolean {
    return !this.unwritten.has(key);
  }

  /** Run `change` once every change queued before it is done, counted as one still to be written until it is. */
  private queue<T>(change: () => Promise<T>): Promise<T> {
    const run = this.writes.then(change);
    this.queued++;
    this.writes = run.catch(() => undefined).finally(() => this.queued--);
    return run;
  }

  private load(): Promise<Records> {
    const file = this.file();
    this.cache ??= fs.readFile(file, 'utf8').then(
      (text) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = undefined;
        }
        const projects = (parsed as { projects?: unknown } | undefined)?.projects;
        const claims = (parsed as { claims?: unknown } | undefined)?.claims;
        // Not whole (a read cut short, or a file emptied or damaged): read again next time, never taken as no records,
        // since writing those would lose every other project's.
        if (!isObject(parsed) || !isObject(projects) || (claims !== undefined && !isObject(claims))) {
          this.cache = null;
          throw new BackupRecordsUnreadable(file, 'the file isn’t whole');
        }
        const read: Records = { records: {}, others: {}, claims: { ...claims } };
        for (const [k, r] of Object.entries(projects)) sortInto(read, k, r);
        return read;
      },
      (e: NodeJS.ErrnoException) => {
        // None there (no such file, or a file where a folder of its path would be): no records yet, read again next time,
        // so a file put back meanwhile (one set right by hand) is read, never written over.
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR') {
          this.cache = null;
          return { records: {}, others: {}, claims: {} };
        }
        // Couldn't be read now: read again next time, never taken as no records.
        this.cache = null;
        throw new BackupRecordsUnreadable(file, e.code ?? e.message);
      }
    );
    return this.cache;
  }

  /**
   * Write `records` and `claims`, with the others read that aren't `dropped` or replaced by one of them, then take them.
   */
  private async write(
    read: Records,
    records: Record<string, BackupRecord>,
    dropped: string[] = [],
    claims: Record<string, unknown> = read.claims
  ): Promise<void> {
    const others = Object.fromEntries(Object.entries(read.others).filter(([k]) => !(k in records) && !dropped.includes(k)));
    const projects = { ...others, ...records };
    const text = JSON.stringify(Object.keys(claims).length ? { projects, claims } : { projects }, null, 2);
    await atomicWrite(this.file(), text, { mode: 0o600 });
    read.others = others;
    read.claims = claims;
    this.unwritten.clear();
    // Written: kept as read from now on.
    this.cache ??= Promise.resolve(read);
  }

  /** Write the records as taken already: one the disk refuses is written with the next write (`taken` names what is). */
  private async writeTaken(read: Records, taken: string[]): Promise<void> {
    for (const k of taken) this.unwritten.add(k);
    this.cache ??= Promise.resolve(read);
    await this.write(read, { ...read.records });
  }

  /**
   * The claims on the folder `dir` left by an app run that stopped before it knew whether its copy landed there: none
   * while a copy is being unpacked into it in this one, since the folder says nothing yet.
   */
  private unsettled(read: Records, dir: string): Array<[string, Claim]> {
    const on = Object.entries(read.claims).filter(
      (e): e is [string, Claim] => CLAIM_TOKEN.test(e[0]) && validClaim(e[1]) && e[1].dir === dir
    );
    return on.some(([t]) => this.unpacking.has(t)) ? [] : on;
  }

  /** Put back what the claim `token` set aside, each only where nothing has been kept as its key since, and drop it. */
  private reinstate(read: Records, token: string, claim: Claim): string[] {
    const back = Object.entries(claim.projects).filter(([k]) => !(k in read.records) && !(k in read.others));
    for (const [k, r] of back) sortInto(read, k, r);
    delete read.claims[token];
    return [token, ...back.map(([k]) => k)];
  }

  /**
   * Settle the claims on the folder `dir` that no copy being unpacked now holds (#6533), as the folder `found` (`dir`
   * itself, or where the project once there was found since: move) says: dropped when its copy is there, its mark then
   * removed (and every other claim on `dir` when that is where the copy is); put back when something other than a copy
   * is, the newest first, and never for a copy; kept while nothing is there or that can't be told. Taken whether or not
   * it can be written: the folder says the same next time. Whether any is kept.
   */
  private async settle(read: Records, dir: string, found = dir): Promise<boolean> {
    const claims = this.unsettled(read, dir).reverse();
    const there: Array<boolean | null> = [];
    for (const [token] of claims) there.push(await claimLanded(found, token));
    const copy = there.includes(true);
    const taken: string[] = [];
    claims.forEach(([token, claim], i) => {
      if (there[i] || (copy && found === dir)) {
        delete read.claims[token];
        taken.push(token);
      } else if (there[i] === false && !copy) taken.push(...this.reinstate(read, token, claim));
    });
    const kept = !copy && there.includes(null);
    if (!taken.length) return kept;
    const written = await this.writeTaken(read, taken).then(
      () => true,
      () => false
    );
    if (written)
      for (const [t] of claims.filter((_, i) => there[i]))
        await fs.rm(join(found, LOCAL_DIR, claimMark(t)), { force: true }).catch(() => undefined);
    return kept;
  }

  async get(key: string): Promise<BackupRecord | null> {
    const dir = backupKeyFolder(key);
    const read = await this.load();
    if (!this.unsettled(read, dir).length) return read.records[key] ?? null;
    return this.queue(async () => {
      const now = await this.load();
      await this.settle(now, dir);
      return now.records[key] ?? null;
    });
  }

  /**
   * Change one project's record (null removes it) and write the records, unless the change leaves it as it was (the
   * same record returned). A change the author asked for (`asked`) is taken only once written, so one that failed
   * changes nothing; what a backup records is taken at once, so a backup that couldn't be recorded still counts in this
   * app run (its time and failure pace the next try).
   */
  async update(
    key: string,
    change: (r: BackupRecord | null) => BackupRecord | null,
    opts: { asked?: boolean } = {}
  ): Promise<BackupRecord | null> {
    return this.queue(async () => {
      const read = await this.load();
      await this.settle(read, backupKeyFolder(key));
      const all = read.records;
      const was = all[key] ?? null;
      const next = change(was);
      if (next === was && !this.unwritten.size) return next;
      const after = { ...all };
      if (next) after[key] = next;
      else delete after[key];
      const take = () => {
        if (next) all[key] = next;
        else delete all[key];
      };
      if (!opts.asked) {
        take();
        this.unwritten.add(key);
        // Counted in this app run whether or not it is written: what was read is kept as changed (no file read as none).
        this.cache ??= Promise.resolve(read);
      }
      // Dropped only when a record is removed: a change that leaves none as there was none keeps one that can't be used.
      await this.write(read, after, next || !was ? [] : [key]);
      if (opts.asked) take();
      return next;
    });
  }

  /**
   * Give the record kept as `from` to `to` (a project whose folder moved, #6364), and write the records. Nothing changes
   * when there is none as `from`, or `to` has one of its own already (one that can't be used is replaced): whether it was moved.
   * What a ZIP file unpacked into `from` set aside is settled first, as the project found in `to` says: throws, nothing
   * moved, when there is no record to move and that can't be told now, so the folder can be found again.
   */
  async move(from: string, to: string): Promise<boolean> {
    return this.queue(async () => {
      const read = await this.load();
      const kept = await this.settle(read, backupKeyFolder(from), backupKeyFolder(to));
      const all = read.records;
      const record = all[from];
      if (!record && kept) throw new Error(`Whether the project in ${backupKeyFolder(to)} was unpacked from a ZIP file can’t be told now.`);
      if (from === to || !record || all[to]) return false;
      const after = { ...all, [to]: record };
      delete after[from];
      await this.write(read, after);
      all[to] = record;
      delete all[from];
      return true;
    });
  }

  /**
   * Set aside the record of every project kept for the project folder `dir`, whatever its ID (a folder just made there
   * holds none of them), for a copy being unpacked into it (#6439): a claim on the folder, kept on disk until the copy has
   * landed there (landed) or not (putBack), so the next app run can tell from the folder should this one stop before
   * then (#6533). Made too when only a claim an app run that stopped left is on the folder: the copy's landing drops that
   * one as well, and a copy that doesn't leaves it as it was. Taken only once written, so one that failed changes nothing.
   * Returns the claim's token (markUnpacked), or null when there is nothing to set aside.
   */
  async setAside(dir: string): Promise<string | null> {
    return this.queue(async () => {
      const read = await this.load();
      const keys = [...Object.keys(read.records), ...Object.keys(read.others)].filter((k) => backupKeyFolder(k) === dir);
      if (!keys.length && !this.unsettled(read, dir).length) return null;
      const token = randomBytes(16).toString('hex');
      const projects = Object.fromEntries(keys.map((k) => [k, read.records[k] ?? read.others[k]]));
      const claims = { ...read.claims, [token]: { dir, projects } satisfies Claim };
      const after = Object.fromEntries(Object.entries(read.records).filter(([k]) => !keys.includes(k)));
      await this.write(read, after, keys, claims);
      for (const k of keys) delete read.records[k];
      this.unpacking.add(token);
      return token;
    });
  }

  /**
   * The copy unpacked under the claim `token` landed in its folder `dir`: what was set aside for it is dropped, with any
   * claim an app run that stopped left there, and the copy's mark removed once that is written (until then the folder
   * says so, to the next app run too).
   */
  async landed(token: string, dir: string): Promise<void> {
    return this.queue(async () => {
      this.unpacking.delete(token);
      const read = await this.load();
      if (!(token in read.claims)) return;
      // The move on disk before the claim goes: a power cut never keeps one without the other.
      await syncDir(dirname(dir));
      // Every other claim on the folder goes too: it holds this copy now.
      const gone = [token, ...this.unsettled(read, dir).map(([t]) => t)];
      for (const t of gone) delete read.claims[t];
      await this.writeTaken(read, gone);
      await fs.rm(join(dir, LOCAL_DIR, claimMark(token)), { force: true }).catch(() => undefined);
    });
  }

  /**
   * Put back what the claim `token` set aside (#6472), each only where nothing has been kept as its key since, and write
   * the records. Taken before the write, as what a backup records is: one the disk refuses is written with the next
   * change, and until then is on disk as the claim, which the next app run puts back from the folder (#6533).
   */
  async putBack(token: string): Promise<void> {
    return this.queue(async () => {
      this.unpacking.delete(token);
      const read = await this.load();
      const claim = read.claims[token];
      if (!validClaim(claim)) return;
      await this.writeTaken(read, this.reinstate(read, token, claim));
    });
  }
}

/** Keep `r` as `key`'s record when it can be used, among the others otherwise. */
function sortInto(read: Records, key: string, r: unknown) {
  // A number kept that JSON can't write back (`1e400` read as Infinity, written as null) is kept as one that can't be
  // kept, removing nothing (pruneBackups), so the record outlives the next write (#6459).
  if (validRecord(r)) read.records[key] = Number.isFinite(r.keep) ? r : { ...r, keep: 0 };
  else read.others[key] = r;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A list of paths, as a record holds one. */
const isPathList = (x: unknown) => Array.isArray(x) && x.every((p) => typeof p === 'string');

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
        typeof f.at === 'number' &&
        (f.lacking === undefined || isPathList(f.lacking)) &&
        isPathList(f.held) &&
        (f.unchecked === undefined || typeof f.unchecked === 'boolean')
    )
  );
}
