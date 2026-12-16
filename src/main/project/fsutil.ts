import { createHash, randomBytes } from 'node:crypto';
import { promises as fs, existsSync, lstatSync, readdirSync, realpathSync, type BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { perf } from '../perf';
import { isMissing, stampOf } from './stable-read';

export const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/**
 * `fn` over every item, a few at a time: enough to overlap the disk's waits, never so many open files that one fails
 * to open (and an unreadable file would look like a missing one).
 */
/**
 * Whether something is at `p`, a link followed to what it leads to: `existsSync`, asked without blocking the main
 * thread. Anything that cannot be looked at counts as not there.
 */
export function pathExists(p: string): Promise<boolean> {
  return fs.stat(p).then(
    () => true,
    () => false
  );
}

export async function inBatches<T, R>(items: T[], fn: (item: T) => Promise<R> | R, size = 16): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

/** How many durable writes are made at once where their order does not matter: one flush need not wait for another. */
export const WRITES_AT_ONCE = 8;

/**
 * `fn` for each item, at most `limit` at a time. On the first failure nothing more is started, and that failure is
 * thrown once every call already started has settled, so nothing is still writing when the caller cleans up.
 */
export async function eachAtMost<T>(limit: number, items: readonly T[], fn: (item: T) => Promise<unknown>): Promise<void> {
  let next = 0;
  let failed: { error: unknown } | null = null;
  const lane = async () => {
    while (!failed && next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
      } catch (error) {
        failed ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  if (failed) throw (failed as { error: unknown }).error;
}

/** Each newly made folder has a name to flush in its parent, starting with the deepest. */
function* parentsOfNewDirs(dir: string, first: string): Iterable<string> {
  for (let d = dir; dirname(d) !== d; d = dirname(d)) {
    yield dirname(d);
    if (d.length <= first.length) break;
  }
}

async function prepareFolder(dir: string, parents: Set<string>): Promise<void> {
  const first = await fs.mkdir(dir, { recursive: true });
  if (first) for (const parent of parentsOfNewDirs(dir, first)) parents.add(parent);
}

/** A descendant's path is always longer than its parent's. Flush children before parents. */
function deepestFirst(parents: Set<string>): string[] {
  return [...parents].sort((a, b) => b.length - a.length);
}

/**
 * Make the folders for a group of writes, checking each is inside the project just before making it.
 * No files go in until all those folders are durable. Siblings (such as hundreds of post routes) can
 * therefore share one flush of their parent. Flush even if a later folder could not be made.
 */
export async function ensureParents(root: string, paths: readonly string[]): Promise<void> {
  const made = new Set<string>();
  const parents = new Set<string>();
  try {
    for (const p of paths) {
      const dir = posix.dirname(p.split(sep).join('/'));
      if (dir === '.' || made.has(dir)) continue;
      made.add(dir);
      await prepareFolder(safeJoin(root, dir), parents);
    }
  } finally {
    for (const parent of deepestFirst(parents)) await syncDir(parent);
  }
}

/** Resolve a project-relative path, rejecting traversal and symlink escape. */
export function safeJoin(root: string, rel: string): string {
  return contain(root, rel);
}

/**
 * What `safeJoinLooking` saw at the path itself: its own stat (never through a link) when it is a regular file reached
 * with no link on the way, null when nothing is there, and undefined when the check cannot say (a link on the way, a
 * folder or anything else at the path), so the caller looks for itself.
 */
export type Looked = BigIntStats | null | undefined;

/**
 * `safeJoin`, with what the check saw at the path itself (`Looked`): the check looks at every part of the path on its
 * way down, the file included, so a caller that only needs to know whether a file is still as it was need not look at
 * it again. Compared only with a stat taken by path (`fs.stat`), which for a regular file says the same.
 *
 * `pass` is for checking many paths together in one pass (FolderPass).
 */
export function safeJoinLooking(root: string, rel: string, pass?: FolderPass): { abs: string; st: Looked } {
  const leaf: { st: Looked } = { st: undefined };
  const abs = contain(root, rel, leaf, pass);
  return { abs, st: leaf.st };
}

/** How many folders in one folder a pass looks at one by one before it reads that folder whole instead. */
const READ_FOLDER_AT = 8;

/**
 * The folders on the way to many paths below one root, checked together in one pass (safeJoinLooking): a folder found
 * to be a folder of its own (no link) on the way to one of them is not looked at again on the way to the next, and
 * once the pass has looked at several folders in one folder, that folder is read whole, its entries saying which of the
 * rest are folders of their own instead of each being looked at. Anything its entries do not show as a folder (a link,
 * a file, a name written another way) is looked at as ever, and so is the file or folder at the end of every path.
 * Made for one pass and dropped with it: a path about to be written or removed is checked again first, on its own
 * (safeJoin). A pass that waits between its paths (reading each file as it goes) ends by asking whether every folder
 * it took for one of its own still is (stillOwn), and is made again without one when any is not: a folder swapped for
 * a link part way through is then refused as the paths' own checks would have refused it. Like those checks, which
 * look before a file is opened, it cannot see a folder swapped for a link and back again between two looks.
 */
export class FolderPass {
  /** Folders found to be folders of their own. */
  private own = new Set<string>();
  /** Per folder: how many folders in it were looked at one by one, or the names of its entries that are folders of their own once it has been read whole. */
  private inside = new Map<string, number | Set<string>>();

  /**
   * `readWhole` false: no folder is read whole, each folder on the way looked at one by one. For passes made again and
   * again over the paths of one project (passPerTurn), where reading a wide folder whole for each would cost more than
   * looking at the few of its folders each pass meets.
   */
  constructor(private readonly readWhole = true) {}

  /** Whether `at`, the entry `name` of the folder `dir` (one found to be its own already), is known to be a folder of its own. */
  isOwn(dir: string, name: string, at: string): boolean {
    if (this.own.has(at)) return true;
    let names = this.inside.get(dir);
    if (names === undefined || typeof names === 'number') {
      if (!this.readWhole || (names ?? 0) < READ_FOLDER_AT) return false;
      names = new Set();
      perf.count('fs.syncCalls');
      try {
        for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) names.add(e.name);
      } catch {
        // A folder that cannot be read says nothing: each entry is looked at on its own.
      }
      this.inside.set(dir, names);
    }
    if (!names.has(name)) return false;
    this.own.add(at);
    return true;
  }

  /** `at`, an entry of `dir`, was looked at, and is a folder of its own. */
  found(dir: string, at: string): void {
    this.own.add(at);
    const n = this.inside.get(dir);
    if (n === undefined || typeof n === 'number') this.inside.set(dir, (n ?? 0) + 1);
  }

  /** Whether every folder the pass took for a folder of its own still is one, each looked at again now. */
  stillOwn(): boolean {
    for (const at of this.own) {
      perf.count('fs.syncCalls');
      try {
        if (!lstatSync(at).isDirectory()) return false;
      } catch {
        return false;
      }
    }
    return true;
  }
}

/**
 * A FolderPass for the paths checked in the code running now, up to its next wait, and a new one after that: paths
 * checked one after another with nothing read between them share what was found on the way, as in one synchronous
 * pass, and nothing found is trusted across a wait. Only for code that keeps the getter to itself: a wait already
 * queued elsewhere could otherwise take the pass up before it is dropped. No folder is read whole (FolderPass).
 */
export function passPerTurn(): () => FolderPass {
  let pass: FolderPass | null = null;
  return () => {
    if (!pass) {
      pass = new FolderPass(false);
      queueMicrotask(() => (pass = null));
    }
    return pass;
  };
}

/** Roots already found to be normalized absolute folders other than a disk's top: a part is joined to one by a separator. */
const plainRoots = new Map<string, boolean>();
function isPlainRoot(root: string): boolean {
  let plain = plainRoots.get(root);
  if (plain === undefined) {
    plain = isAbsolute(root) && resolve(root) === root && !root.endsWith(sep);
    if (plainRoots.size < 64) plainRoots.set(root, plain);
  }
  return plain;
}

/**
 * `rel` below `root` as resolve() would give it, worked out without it, when `rel` is a plain relative path (parts
 * joined by `/`, none of them empty, `.` or `..`; on Windows, no `\` or `:` either) and `root` is plain too: such a
 * path's parts are the path itself, so resolving it changes nothing. Null for anything else, which is resolved.
 */
function plainBelow(root: string, rel: string): string | null {
  if (!rel || !isPlainRoot(root)) return null;
  if (sep === '\\' && (rel.includes('\\') || rel.includes(':'))) return null;
  for (let i = 0, j; i <= rel.length; i = j + 1) {
    j = rel.indexOf('/', i);
    if (j < 0) j = rel.length;
    if (j === i || (rel[i] === '.' && (j === i + 1 || (j === i + 2 && rel[i + 1] === '.')))) return null;
  }
  return root + sep + (sep === '/' ? rel : rel.replaceAll('/', sep));
}

function contain(root: string, rel: string, leaf?: { st: Looked }, pass?: FolderPass): string {
  if (rel.includes('\0')) throw new Error('Invalid path.');
  const plain = plainBelow(root, rel);
  const abs = plain ?? resolve(root, rel);
  const r = plain ? plain.slice(root.length + 1) : relative(root, abs);
  if (!r || r === '..' || r.startsWith(`..${sep}`) || isAbsolute(r)) throw new Error(`Path escapes the project: ${rel}`);
  // With no link on the way down from the project's folder, the path's real location is inside the project's, wherever
  // that is: nothing more to check. Looking costs one lstat a part, where the real paths below cost one for every
  // folder from the top of the disk, and a project's files are looked up by the thousand as it opens.
  // Only for the very path returned: on Windows, relative() matches folder names whatever their case, so `r` could
  // name a sibling folder whose name differs from the project's by case alone.
  if ((plain || join(root, r) === abs) && noLinkBelow(root, r, leaf, pass)) return abs;
  if (leaf) leaf.st = undefined;
  // Walk up to the nearest existing ancestor and make sure its real path is inside the project.
  let probe = abs;
  for (;;) {
    perf.count('fs.syncCalls');
    if (existsSync(probe) || probe === root) break;
    probe = dirname(probe);
  }
  perf.count('fs.syncCalls', 2);
  const realRoot = realPath(root);
  const realProbe = realPath(probe);
  if (realProbe !== realRoot && !realProbe.startsWith(realRoot + sep)) throw new Error(`Path escapes the project through a link: ${rel}`);
  return abs;
}

/**
 * Where `path` really is, as the system finds it when a file there is opened. Node's own resolver joins a link's target
 * to the path before the system would follow a link inside it, so `a/../b` through a linked `a` can name another
 * folder than the one a write reaches; the system's own resolver (realpath) is used instead. Windows joins a link's
 * target that way itself, and its resolver can fail on some drives, so there Node's is used, as ever.
 */
export function realPath(path: string): string {
  return process.platform === 'win32' ? realpathSync(path) : realpathSync.native(path);
}

/**
 * Whether each part of `rel` (relative to `root`, normalized) that is there is a folder or file of its own, not a link
 * or a junction: looked at from the top down, without following any. Once one part is not there, the parts below it
 * cannot be either. Anything else (a link, a part that cannot be looked at, a project folder that is not there) is
 * left to the full check of real paths, which then decides as it always has. With `leaf`, says what is at the path
 * itself (`Looked`), from the very look that found it no link. A folder `pass` knows to be one of its own is not
 * looked at again; each one found is told to it.
 */
function noLinkBelow(root: string, rel: string, leaf?: { st: Looked }, pass?: FolderPass): boolean {
  let at = root;
  const parts = rel.split(sep);
  // Below a plain root, each part (normalized already, as `rel` is) is joined to the path so far by a separator.
  const plain = isPlainRoot(root);
  for (let i = 0; i < parts.length; i++) {
    const dir = at;
    at = plain ? at + sep + parts[i] : join(at, parts[i]);
    const last = i === parts.length - 1;
    if (!last && pass?.isOwn(dir, parts[i], at)) continue;
    perf.count('fs.syncCalls');
    try {
      const st = last && leaf ? lstatSync(at, { bigint: true }) : lstatSync(at);
      if (st.isSymbolicLink()) return false;
      if (last && leaf) leaf.st = st.isFile() ? (st as BigIntStats) : undefined;
      else if (!last && st.isDirectory()) pass?.found(dir, at);
    } catch (e) {
      // Below a part that is there (the project's own folder, past its first part): nothing further is.
      const gone = i > 0 && (e as NodeJS.ErrnoException).code === 'ENOENT';
      if (gone && leaf) leaf.st = null;
      return gone;
    }
  }
  return true;
}

/**
 * Flush a folder's entries (a file created, renamed or removed in it) to disk, so the change survives a power loss.
 * Some platforms cannot open or sync a folder (Windows): there a file's own sync is the only guarantee available.
 */
export async function syncDir(dir: string): Promise<void> {
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(dir, 'r');
    await handle.sync();
    perf.count('fs.fsyncs');
  } catch (e) {
    if (!DIR_SYNC_UNSUPPORTED.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
const DIR_SYNC_UNSUPPORTED = new Set(['EPERM', 'EISDIR', 'EINVAL', 'ENOTSUP']);

/** Create a folder and any missing parents, each recorded durably in its own parent. */
export async function ensureDir(dir: string, opts: { durable?: boolean } = {}): Promise<void> {
  const first = await fs.mkdir(dir, { recursive: true });
  if (!first || opts.durable === false) return;
  for (const parent of parentsOfNewDirs(dir, first)) await syncDir(parent);
}

export interface RenameReplacingOptions {
  platform?: NodeJS.Platform;
  rename?: (from: string, to: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** How long to keep retrying a rename the system refuses for a moment. */
  budgetMs?: number;
  /**
   * Asked again before each retry: what decided the rename may no longer hold by then (a caller's `beforeReplace`).
   * When it says no, nothing is renamed and RenameWithdrawn is thrown.
   */
  again?: () => Promise<boolean>;
  /**
   * Asked before each retry, after `again`: whether what is at `to` is still what the rename set out to replace. When
   * it says no, nothing is renamed and RenameConflict is thrown. By default, what is at `to` just before the first try
   * (its stamp, or nothing there) must still be there.
   */
  unchanged?: () => Promise<boolean>;
}

/** A rename called off between its tries (RenameReplacingOptions.again): nothing was replaced. */
export class RenameWithdrawn extends Error {
  constructor() {
    super('The rename was called off.');
    this.name = 'RenameWithdrawn';
  }
}

/**
 * A rename given up because something else changed the file it would replace while it waited to try again
 * (RenameReplacingOptions.unchanged): nothing was replaced, and what the other program saved stays.
 */
export class RenameConflict extends Error {
  readonly code = 'conflict';
  constructor(readonly path: string) {
    super(`“${basename(path)}” was changed by another program while it was being replaced, so it was left as that program saved it.`);
    this.name = 'RenameConflict';
  }
}

/** Why a write left what is at its path as it was (WriteRefused). */
export type WriteRefusal = 'dangling-link' | 'not-a-file' | 'hard-link' | 'read-only' | 'owner' | 'mode' | 'same-file' | 'outside';

const REFUSALS: Record<WriteRefusal, (name: string) => string> = {
  'dangling-link': (name) => `“${name}” is a link to a file that is not there, so nothing was written.`,
  'not-a-file': (name) => `“${name}” is not a file, so it was left as it is.`,
  'hard-link': (name) => `“${name}” is one file with more than one name (a hard link), so it was left as it is.`,
  'read-only': (name) => `“${name}” is read-only, so it was left as it is.`,
  owner: (name) => `“${name}” belongs to another user or group, which its replacement could not be given, so it was left as it is.`,
  mode: (name) => `“${name}” has permissions its replacement could not be given, so it was left as it is.`,
  'same-file': (name) => `“${name}” leads to the same file as another file written with it, so none of them was written.`,
  outside: (name) => `“${name}” is a link that leads out of the project, so nothing was written.`
};

/**
 * A write that left what is at its path as it was, saying why in plain words: nothing was written there. A write goes
 * through a link to the file it leads to, but never one that leads nowhere, and never replaces anything but a file of
 * its own: not a folder, a file with more than one name (whose other names would keep the old bytes), a read-only file,
 * or one whose owner and group its replacement could not be given.
 */
export class WriteRefused extends Error {
  constructor(
    readonly path: string,
    readonly reason: WriteRefusal,
    options?: { cause: unknown }
  ) {
    super(REFUSALS[reason](basename(path)), options);
    this.name = 'WriteRefused';
  }
}

/**
 * A write that is in place but may not survive a power loss: the folder it went into could not be flushed to disk
 * after the rename. Readers see the new file already; nothing of the old one is left to put back. `dir` is the folder
 * that could not be flushed (the first, when several could not), `paths` the files written into any folder that could
 * not be, as the writer named them, and `cause` the system's error.
 */
export class WriteNotDurable extends Error {
  readonly code = 'not-durable';
  constructor(
    readonly dir: string,
    readonly paths: string[],
    cause: unknown
  ) {
    super(
      paths.length === 1
        ? `“${basename(paths[0])}” is in place, but the disk could not confirm it is stored, so a power loss could still undo it.`
        : `${paths.length} files are in place, but the disk could not confirm they are stored, so a power loss could still undo them.`,
      { cause }
    );
    this.name = 'WriteNotDurable';
  }
}

const RENAME_BUDGET_MS = 3000;
const RENAME_FIRST_WAIT_MS = 10;
const RENAME_MAX_WAIT_MS = 250;

/**
 * Whether a rename refused with `code` may go through if tried again in a moment: a busy file anywhere, and on Windows
 * a file another program (OneDrive, Defender, the search indexer) has open, which it refuses as denied.
 */
const transient = (code: string | undefined, platform: NodeJS.Platform) =>
  code === 'EBUSY' || (platform === 'win32' && (code === 'EPERM' || code === 'EACCES'));

/** What is at `path` itself, never followed through a link, as a stamp (stampOf); null when nothing is there. */
async function stampAt(path: string): Promise<string | null> {
  try {
    return stampOf(await fs.lstat(path, { bigint: true }));
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
}

/**
 * Rename `from` onto `to`, replacing it, as `fs.rename` does. A rename refused for a moment (`transient`) is retried
 * with a short, growing wait until the budget runs out, each retry only while `to` is still what the rename set out to
 * replace (RenameReplacingOptions.unchanged; RenameConflict otherwise); any other error fails at once.
 */
export async function renameReplacing(from: string, to: string, opts: RenameReplacingOptions = {}): Promise<void> {
  // Looked up at each call, so a stand-in for `fs.rename` (a test's injected fault) is still the one used.
  const rename = opts.rename ?? ((a: string, b: string) => fs.rename(a, b));
  const platform = opts.platform ?? process.platform;
  let unchanged = opts.unchanged;
  if (!unchanged) {
    // Undefined when it cannot be looked at: then no retry can be shown safe, and none is made.
    const before = await stampAt(to).catch(() => undefined);
    unchanged = async () => {
      if (before === undefined) throw new Error(`${to} could not be looked at.`);
      return (await stampAt(to)) === before;
    };
  }
  const now = opts.now ?? (() => performance.now());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = now() + (opts.budgetMs ?? RENAME_BUDGET_MS);
  for (let wait = RENAME_FIRST_WAIT_MS; ; wait = Math.min(wait * 2, RENAME_MAX_WAIT_MS)) {
    try {
      return await rename(from, to);
    } catch (e) {
      if (!transient((e as NodeJS.ErrnoException).code, platform)) throw e;
      const left = deadline - now();
      if (left <= 0) throw e;
      await sleep(Math.min(wait, left));
      if (opts.again && !(await opts.again())) throw new RenameWithdrawn();
      // Never a retry that cannot first be shown safe: a look that fails gives up with the rename's own error.
      const same = await unchanged().catch(() => {
        throw e;
      });
      if (!same) throw new RenameConflict(to);
    }
  }
}

/**
 * What a write will replace (targetOf), as it was when looked at. `real` is where the new file goes: the path itself,
 * or the file a link there leads to. `st` is what is at `real`, null when nothing is there yet.
 */
interface WriteTarget {
  readonly real: string;
  readonly st: BigIntStats | null;
}

/** The folder in every project that is the app's own (LOCAL_DIR in session-shared.ts). */
const APP_FOLDER = '.siteorigin';

/**
 * Whether `path` is in a project's own folder, whose files are the app's records and caches: written as `replaceEntry`
 * asks (see atomicWrite), whatever is there replaced as it is. They are read only when they are files of their own,
 * never through a link, and a link one came with could otherwise lead the app's writes anywhere.
 */
const inAppFolder = (path: string) =>
  path.split(process.platform === 'win32' ? /[\\/]/ : '/').some((part) => part.toLowerCase() === APP_FOLDER);

/**
 * Why a file looked at as `st` (lstat) is one a write must leave as it is, if it is: a file with more than one name, or
 * a read-only one. Anything else (a link, a folder, nothing) is for targetOf to judge.
 */
export function refusalOf(st: BigIntStats | null | undefined): WriteRefusal | null {
  if (!st?.isFile()) return null;
  if (st.nlink > 1n) return 'hard-link';
  if ((st.mode & 0o222n) === 0n) return 'read-only';
  return null;
}

/** Whether the real path `real` is in the folder `root`, by its real path too. */
async function realInside(root: string, real: string): Promise<boolean> {
  const top = await fs.realpath(root).catch(() => null);
  return !!top && real.startsWith(top.endsWith(sep) ? top : top + sep);
}

/**
 * Look at what a write to `path` would replace, refusing (WriteRefused) anything it must leave as it is: a link that
 * leads nowhere, anything but a file, a file with more than one name, or a read-only one. Nothing there (or a folder
 * on the way missing, which the write makes) is a new file.
 */
async function targetOf(path: string, within?: string): Promise<WriteTarget> {
  let st: BigIntStats;
  try {
    st = await fs.lstat(path, { bigint: true });
  } catch (e) {
    if (isMissing(e)) return { real: path, st: null };
    throw e;
  }
  let real = path;
  if (st.isSymbolicLink()) {
    try {
      real = await fs.realpath(path);
      st = await fs.lstat(real, { bigint: true });
    } catch (e) {
      if (isMissing(e)) throw new WriteRefused(path, 'dangling-link', { cause: e });
      throw e;
    }
    // Checked as the write starts, whatever was checked before (safeJoin): a link put there since is followed only as
    // far as the folder the write is for. Whether it still leads there is checked again just before the rename.
    if (within !== undefined && !(await realInside(within, real))) throw new WriteRefused(path, 'outside');
  }
  if (!st.isFile()) throw new WriteRefused(path, 'not-a-file');
  const refusal = refusalOf(st);
  if (refusal) throw new WriteRefused(path, refusal);
  return { real, st };
}

/** Whether a link at `path` still leads to the file `target` found it leading to (true for no link). */
async function leadsTo(path: string, target: WriteTarget): Promise<boolean> {
  if (target.real === path) return true;
  return (await fs.realpath(path).catch((e: unknown) => (isMissing(e) ? null : Promise.reject(e)))) === target.real;
}

/**
 * Whether `path` still leads where it did when `target` was looked at, to that file just as it was then (stampOf), or
 * still to nothing: asked before each retry of the rename, so a retry never replaces what another program saved.
 */
async function stillTarget(path: string, target: WriteTarget): Promise<boolean> {
  return (await leadsTo(path, target)) && (await stampAt(target.real)) === (target.st && stampOf(target.st));
}

/**
 * Rename the temporary file `tmp` onto `target`, first making sure a link at `path` still leads to the file the write
 * was made for (one led elsewhere since is RenameConflict: the write was made for another file); each retry is
 * stillTarget's to allow, and `again`'s when given.
 */
async function renameOnto(tmp: string, path: string, target: WriteTarget, again?: () => Promise<boolean>): Promise<void> {
  if (!(await leadsTo(path, target))) throw new RenameConflict(path);
  await renameReplacing(tmp, target.real, { ...(again ? { again } : {}), unchanged: () => stillTarget(path, target) });
}

/**
 * Write `data` to the new temporary file `tmp`, made as the file it will replace (`st`, when there is one) is: with the
 * mode a write asks for, or else that file's permissions, exactly (the umask can only take bits away), and on POSIX
 * systems that file's owner and group, refusing (WriteRefused, as `path`) when they cannot be given. Private to its
 * owner until then. Flushed when `durable`.
 */
async function writeTemp(
  tmp: string,
  data: string | Buffer,
  st: BigIntStats | null,
  path: string,
  opts: { mode?: number; durable: boolean }
) {
  const mode = opts.mode ?? (st ? Number(st.mode & 0o7777n) : undefined);
  const handle = await fs.open(tmp, 'wx', mode === undefined ? 0o666 : 0o600);
  try {
    await handle.writeFile(data);
    // Given away before its mode is set: a change of owner can clear the set-user and set-group bits.
    if (st && process.platform !== 'win32') await keepOwner(handle, st, path);
    if (mode !== undefined) await handle.chmod(mode);
    // Linux takes the set-group bit away, saying nothing, from a file whose group its owner is not in.
    if (mode !== undefined && mode & 0o6000 && process.platform !== 'win32' && Number((await handle.stat()).mode & 0o7777) !== mode)
      throw new WriteRefused(path, 'mode');
    if (opts.durable) {
      await handle.sync();
      perf.count('fs.fsyncs');
    }
  } finally {
    await handle.close();
  }
}

/**
 * Give the file open as `handle` the owner and group of `st` where they differ (a new file takes its group from its
 * folder on macOS, and from the process on Linux). Its own owner may give a file any group they are in; anything else
 * takes privileges the app does not have, and the write is refused rather than leave the file someone else's.
 */
async function keepOwner(handle: FileHandle, st: BigIntStats, path: string) {
  const own = await handle.stat({ bigint: true });
  if (own.uid === st.uid && own.gid === st.gid) return;
  try {
    await handle.chown(own.uid === st.uid ? -1 : Number(st.uid), own.gid === st.gid ? -1 : Number(st.gid));
  } catch (e) {
    throw new WriteRefused(path, 'owner', { cause: e });
  }
}

/**
 * Write via a temporary file and rename, so readers never see a partial file. A `mode` is applied when the
 * temporary file is created, so a private file is never readable by others, even briefly.
 *
 * What is at the path already is looked at first (#4571). A link there is written through: the file it leads to is
 * replaced and the link kept. The new file keeps the permissions (unless `mode` asks for others), owner and group of
 * the one it replaces. Anything else is refused with WriteRefused, nothing written: a link that leads nowhere,
 * anything but a file, a file with more than one name, a read-only file, or one whose owner and group cannot be kept.
 * `replaceEntry` is for a copy of the app's own making (an export's staging folder): whatever is at the path is
 * replaced as it is, by a new file with only the `mode` given, as a rename alone would. Every write into a project's
 * own folder (`.siteorigin`) is written so too.
 *
 * Durable by default: the data is flushed before the rename and the folder after it, so when this returns the new
 * file survives a power loss, and a later write that depends on it cannot reach the disk first. A folder that cannot
 * be flushed once the file is in place is WriteNotDurable. `durable: false` is for files that are rebuilt from others
 * anyway (the preview's editor variants).
 *
 * `beforeReplace` runs once the new file is ready, immediately before it takes the path; when it says no, nothing
 * is replaced. It says whether the file was replaced. A rename refused for a moment (a file held open) is retried,
 * each time only while the file it replaces is as it was looked at (RenameConflict otherwise) and `retryCheck`, when
 * given, still says yes.
 *
 * `named` puts the file's own name in the temporary file's, so that what a crash leaves can be told from any other.
 *
 * `within` is the folder (a project's) a link at the path may lead into: one that leads anywhere else is refused
 * (WriteRefused, 'outside'), checked as the write starts and again, as the same file, just before the rename.
 */
export async function atomicWrite(
  path: string,
  data: string | Buffer,
  opts: {
    mode?: number;
    durable?: boolean;
    beforeReplace?: () => Promise<boolean>;
    retryCheck?: () => Promise<boolean>;
    named?: boolean;
    replaceEntry?: boolean;
    within?: string;
  } = {}
): Promise<boolean> {
  const durable = opts.durable !== false;
  const target = opts.replaceEntry || inAppFolder(path) ? null : await targetOf(path, opts.within);
  const dest = target?.real ?? path;
  const dir = dirname(dest);
  await ensureDir(dir, { durable });
  const tmp = join(dir, `.${opts.named ? `${basename(path)}.` : ''}${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeTemp(tmp, data, target?.st ?? null, path, { mode: opts.mode, durable });
    if (opts.beforeReplace && !(await opts.beforeReplace())) {
      await fs.rm(tmp, { force: true });
      return false;
    }
    if (target) await renameOnto(tmp, path, target, opts.retryCheck);
    else await renameReplacing(tmp, dest, opts.retryCheck ? { again: opts.retryCheck } : {});
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    if (e instanceof RenameWithdrawn) return false;
    throw e;
  }
  // Counted once it is in place (src/shared/perf.ts), and as durable once its folder entry has reached the disk too.
  perf.count('fs.writes');
  if (durable) {
    await syncDir(dir).catch((cause: unknown) => {
      throw new WriteNotDurable(dir, [path], cause);
    });
    perf.count('fs.durableWrites');
  }
  return true;
}

/**
 * A durable write split in two, so several can share their waits: the data is already in a flushed temporary file
 * beside `path`; `replace` renames it into place, and the folder it lands in is flushed by `syncStaged`, once for all the
 * files replaced there, before anything depends on them.
 */
export interface StagedWrite {
  readonly path: string;
  /** The folder the file goes into: the path's own, or that of the file a link at the path leads to (see atomicWrite). */
  readonly dir: string;
  /**
   * Rename into place once `beforeReplace` agrees (see atomicWrite), asking it again before each retry of a rename
   * refused for a moment; says whether it was replaced.
   */
  replace(beforeReplace?: () => Promise<boolean>): Promise<boolean>;
  /** Remove the temporary file of a write that will not be replaced. */
  discard(): Promise<void>;
  readonly replaced: boolean;
}

/**
 * The first half of a durable atomicWrite: what is at `path` looked at (and refused, or followed through a link, as
 * atomicWrite does), the folders on the way made and recorded in their parents, the data written to a temporary file
 * beside the file it replaces and flushed. Several staged at once flush together.
 */
export function stageWrite(path: string, data: string | Buffer, opts: { mode?: number; within?: string } = {}): Promise<StagedWrite> {
  return stage(path, data, opts);
}

// Vite watches the project during a publication. Keep its private temporary names distinct from a
// user's .tmp files and another running editor's writes. Each file still has its own random suffix.
export const publicationTempPrefix = `.so-${randomBytes(8).toString('hex')}-`;

async function stage(
  path: string,
  data: string | Buffer,
  opts: { mode?: number; within?: string; parents?: Set<string>; identities?: Map<StagedWrite, string>; publication?: boolean }
): Promise<StagedWrite> {
  const { parents, identities } = opts;
  const target = inAppFolder(path) ? null : await targetOf(path, opts.within);
  const real = target?.real ?? path;
  const dir = dirname(real);
  if (parents) await prepareFolder(dir, parents);
  else await ensureDir(dir);
  // Only an all-or-nothing group checks for aliases. Existing files are identified by inode,
  // new ones by the real path of their folder so a folder link cannot give a file two names.
  let identity: string | undefined;
  if (identities) {
    if (target?.st) identity = `${target.st.dev}:${target.st.ino}`;
    else if (target) identity = join(await fs.realpath(dir).catch(() => resolve(dir)), basename(real));
    else identity = resolve(real);
  }
  const tmp = join(dir, `${opts.publication ? publicationTempPrefix : '.'}${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeTemp(tmp, data, target?.st ?? null, path, { mode: opts.mode, durable: true });
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
  let state: 'staged' | 'replaced' | 'gone' = 'staged';
  const write: StagedWrite = {
    path,
    dir,
    get replaced() {
      return state === 'replaced';
    },
    async replace(beforeReplace) {
      if (state !== 'staged') throw new Error(`A staged write of ${path} was already used.`);
      try {
        if (beforeReplace && !(await beforeReplace())) {
          state = 'gone';
          await fs.rm(tmp, { force: true });
          return false;
        }
        // Asked again before each retry too: what allowed it may no longer hold once a held file is let go.
        if (target) await renameOnto(tmp, path, target, beforeReplace);
        else await renameReplacing(tmp, path, beforeReplace ? { again: beforeReplace } : {});
      } catch (e) {
        state = 'gone';
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        if (e instanceof RenameWithdrawn) return false;
        throw e;
      }
      state = 'replaced';
      perf.count('fs.writes');
      return true;
    },
    async discard() {
      if (state !== 'staged') return;
      state = 'gone';
      await fs.rm(tmp, { force: true }).catch(() => undefined);
    }
  };
  if (identity !== undefined) identities?.set(write, identity);
  return write;
}

/** How many files are written or flushed at once: enough to overlap their flushes, few enough to keep handles free. */
const AT_ONCE = 16;

/** Run `fn` on each item, `AT_ONCE` at a time; once one fails no more are started, and the first failure is thrown. */
async function eachAtOnce<T>(items: readonly T[], fn: (item: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: { reason: unknown } | null = null;
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
      while (!failure && next < items.length) {
        const i = next++;
        await fn(items[i], i).catch((reason: unknown) => {
          failure ??= { reason };
        });
      }
    })
  );
  if (failure) throw (failure as { reason: unknown }).reason;
}

/**
 * Stage the writes in `files` together, so their flushes overlap. All or none: when one cannot be staged, the others'
 * temporary files are removed and its error thrown.
 */
export async function stageWrites(
  files: ReadonlyArray<{ path: string; data: string | Buffer }>,
  opts: { within?: string } = {}
): Promise<StagedWrite[]> {
  const staged: StagedWrite[] = new Array(files.length);
  const identities = new Map<StagedWrite, string>();
  const group = { ...opts, identities };
  try {
    await eachAtOnce(files, async (f, i) => {
      staged[i] = await stage(f.path, f.data, group);
    });
    // Two that lead to one file (a link to another of them) would leave it holding whichever went last.
    const seen = new Set<string>();
    for (const s of staged) {
      const file = identities.get(s)!;
      if (seen.has(file)) throw new WriteRefused(s.path, 'same-file');
      seen.add(file);
    }
  } catch (e) {
    await Promise.all(staged.map((s) => s?.discard()));
    throw e;
  }
  return staged;
}

/**
 * Stage the writes in `files` together, as stageWrites does, but each on its own: one that cannot be staged gives its
 * error in its place, and the others are staged still. The caller replaces or discards every one that was staged.
 * Each path is worked out (`path()`, which may check it and throw) only as its own write starts.
 */
export async function stageEach(
  files: ReadonlyArray<{ path: () => string; data: string | Buffer }>,
  opts: { within?: string } = {}
): Promise<Array<StagedWrite | { error: unknown }>> {
  const staged: Array<StagedWrite | { error: unknown }> = new Array(files.length);
  // A publication can create thousands of sibling routes. Only temporary files exist until this
  // returns. Flush the new folder entries once per parent before any caller can install a file.
  const parents = files.length > 1 ? new Set<string>() : undefined;
  const group = { ...opts, parents, publication: true };
  await eachAtOnce(files, async (f, i) => {
    staged[i] = await Promise.resolve()
      .then(() => stage(f.path(), f.data, group))
      .catch((error: unknown) => ({ error }));
  });
  if (!parents?.size) return staged;
  for (const parent of deepestFirst(parents)) {
    try {
      await syncDir(parent);
    } catch (error) {
      // Keep failures per file. In particular a directory that disappeared can be retried by the publisher
      // without losing the writes staged elsewhere. Never offer to install a file under a failed parent.
      const prefix = parent.endsWith(sep) ? parent : parent + sep;
      await eachAtOnce(staged, async (write, i) => {
        if (!('error' in write) && (write.dir === parent || write.dir.startsWith(prefix))) {
          await write.discard();
          staged[i] = { error };
        }
      });
    }
  }
  return staged;
}

/**
 * Flush, together, the folder of every staged write that was replaced, each folder once, so the renames survive a power
 * loss. Each is then counted as a durable write (src/shared/perf.ts): its data and its folder entry are on disk. A
 * folder that cannot be flushed is WriteNotDurable, naming the files in place there.
 */
export async function syncStaged(staged: Iterable<StagedWrite>): Promise<void> {
  const done = [...staged].filter((s) => s.replaced);
  // Every folder is flushed, even once one cannot be: the files in the others are in place all the same.
  const failed: Array<{ dir: string; cause: unknown }> = [];
  await eachAtOnce([...new Set(done.map((s) => s.dir))], (dir) => syncDir(dir).catch((cause: unknown) => void failed.push({ dir, cause })));
  const lost = done.filter((s) => failed.some((f) => f.dir === s.dir));
  for (let i = lost.length; i < done.length; i++) perf.count('fs.durableWrites');
  if (failed.length)
    throw new WriteNotDurable(
      failed[0].dir,
      lost.map((s) => s.path),
      failed[0].cause
    );
}

export type NewFile = { path: string; content: string | Buffer };

/**
 * An independent group of a new project's files. Make their folders durable before starting. Each file is
 * flushed before it takes its name. The renames can share a flush of their folder, which all of them wait
 * for before the next group starts. Even on failure, wait for the writes under way and flush those that landed.
 */
export async function writeNewFiles(dir: string, files: readonly NewFile[]): Promise<void> {
  await ensureParents(
    dir,
    files.map((f) => f.path)
  );
  await withSharedSync(dir, (put) => eachAtMost(WRITES_AT_ONCE, files, ({ path, content }) => put(path, content)));
}

/**
 * Writes that can share the flush of each folder. The caller decides the order and waits for all puts,
 * including on failure. Each put flushes its own file and checks the path again before replacing it.
 * A caller that may withdraw a write gets the last word before the rename and on each retry.
 */
export async function withSharedSync(
  dir: string,
  group: (put: (path: string, content: string | Buffer, beforeReplace?: () => Promise<boolean>) => Promise<boolean>) => Promise<void>
): Promise<void> {
  const landed: StagedWrite[] = [];
  try {
    await group(async (path, content, beforeReplace) => {
      const write = await stageWrite(safeJoin(dir, path), content, { within: dir });
      const replaced = await write.replace(async () => {
        safeJoin(dir, path);
        return beforeReplace ? beforeReplace() : true;
      });
      if (replaced) landed.push(write);
      return replaced;
    });
  } finally {
    if (landed.length) await syncStaged(landed);
  }
}

/**
 * The folder a write to `abs` (atomicWrite) puts its new file in: the path's own, or, for a link it writes through,
 * that of the file the link leads to, when that is in `root` (a write through a link that leads out of the project is
 * refused, safeJoin, so none landed anywhere else). For flushing what an earlier write may have left unflushed.
 */
export async function landingDir(abs: string, root: string): Promise<string> {
  const st = await fs.lstat(abs).catch(() => null);
  if (!st?.isSymbolicLink() || inAppFolder(abs)) return dirname(abs);
  const real = await fs.realpath(abs).catch(() => null);
  return real && (await realInside(root, real)) ? dirname(real) : dirname(abs);
}

/** Remove a file and flush its folder, so the removal is on disk before anything that depends on it. */
export async function removeDurable(path: string): Promise<void> {
  await fs.rm(path, { force: true });
  await syncDir(dirname(path));
}

export async function readJson<T>(path: string): Promise<T> {
  const text = await fs.readFile(path, 'utf8');
  perf.count('files.read');
  return JSON.parse(text) as T;
}

export async function readIfExists(path: string): Promise<string | null> {
  try {
    const text = await fs.readFile(path, 'utf8');
    perf.count('files.read');
    return text;
  } catch {
    return null;
  }
}

/** A file's bytes, for comparing files that may not be text. */
export async function readBytesIfExists(path: string): Promise<Buffer | null> {
  try {
    const bytes = await fs.readFile(path);
    perf.count('files.read');
    return bytes;
  } catch {
    return null;
  }
}

export async function removeEmptyDirs(dir: string, stopAt: string): Promise<void> {
  let cur = dir;
  while (cur.startsWith(stopAt) && cur !== stopAt) {
    try {
      const entries = await fs.readdir(cur);
      if (entries.length) return;
      await fs.rmdir(cur);
    } catch {
      return;
    }
    cur = dirname(cur);
  }
}

export const toJson = (v: unknown) => JSON.stringify(v, null, 2) + '\n';
