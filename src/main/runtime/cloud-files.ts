import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { CONFLICT_NUMBER, conflictCopyOf } from '../../runtime/policy';

/**
 * What a project's folder holds that the app can make again, kept out of a cloud drive's reach (macOS).
 *
 * A project can sit in a synced folder such as Documents, which iCloud syncs on many Macs ("Desktop & Documents Folders"), as it can
 * Dropbox, OneDrive or Google Drive. Synced, `node_modules` is thousands of files uploaded for nothing, and once the
 * drive frees space it leaves them in the cloud only: every file the preview then loads waits on a download of its
 * own, and its start stalls at "creating the server" with nothing said. So the tools are checked for files left in
 * the cloud only (set up again when they have any), and marked never to be synced, which keeps them on this Mac. So
 * are the preview's output and the app's cache: the project's own sources are what a drive is there for.
 *
 * A folder is marked only as it is made, while it is still empty (makeLocalFolder), never once it is there: iCloud
 * treats a folder it already holds that takes the mark as forked, keeping it as `<name> 2` and leaving an empty one in
 * its place (#3437). So a folder found without the mark stays synced, and one with it is never marked again.
 *
 * The rest of a project is the author's own and stays synced. Left in the cloud only, its files are downloaded before
 * the project opens, many at a time (downloadCloudOnly, #3413): read by the open, one after another, they took minutes.
 */
export interface CloudFiles {
  /** Whether any file under `dir` is in the cloud only (`SF_DATALESS`): reading it would download it first. */
  cloudOnly(dir: string): Promise<boolean>;
  /**
   * Mark each of `dirs` never to be synced, and so never left in the cloud only: whether they all are now. Only ever for
   * a folder just made and still empty (makeLocalFolder).
   */
  keepLocal(...dirs: string[]): Promise<boolean>;
  /** Whether `dir` itself (never what a link points at) carries the mark; null when that cannot be told, or nothing here does. */
  marked(dir: string): Promise<boolean | null>;
  /**
   * The files under `dir` in the cloud only, by path, never through a link, and none of its website tools
   * (`node_modules`, looked at and set up again on their own: dependenciesReady). With `first`, at most the first one
   * found. Null when they could not be looked at: a look that stalls is a drive not answering. Ending `signal` stops
   * the look (its answer is then of no use).
   */
  cloudOnlyFiles(dir: string, opts?: { first?: boolean; signal?: AbortSignal }): Promise<string[] | null>;
  /**
   * Download `file`, in the cloud only, by reading it through: whether it was read, or is not there any more (gone
   * since it was found, so it needs nothing). Ending `signal` stops it.
   */
  download(file: string, signal: AbortSignal): Promise<boolean>;
}

/** The extended attribute macOS's file provider (iCloud Drive and the drives built on it) leaves unsynced. */
export const SYNC_IGNORE_ATTRIBUTE = 'com.apple.fileprovider.ignore#P';

/** Long enough for find to walk a large `node_modules` (about 70ms for 14,000 files); a stalled one says nothing. */
const LIMIT_MS = 5000;

/** Long enough for find to walk a project's own files and its Git history, which take well under a second. */
const LIST_LIMIT_MS = 15_000;
/** A file the drive has not sent in this long is taken as not coming (offline, or refused). */
const DOWNLOAD_LIMIT_MS = 60_000;

/** A command's answer by LIMIT_MS (bounded): one held in a call the drive never answers is not waited for. */
const run = (cmd: string, args: string[]) =>
  bounded<{ ok: boolean; out: string }>(
    (settle) =>
      execFile(cmd, args, { killSignal: 'SIGKILL', encoding: 'utf8' }, (error, stdout) =>
        settle({ ok: !error, out: String(stdout ?? '') })
      ),
    {
      deadline: LIMIT_MS,
      stopped: { ok: false, out: '' }
    }
  );

/**
 * A child process run for an answer by `deadline`, or until `signal` ends: either way, `stopped` is the answer then,
 * at once, and the process is killed. A process held in a read the drive never answers may outlive the kill (macOS
 * waits for the drive); it is not waited for.
 */
function bounded<T>(
  start: (settle: (answer: T) => void) => ChildProcess,
  opts: { deadline: number; signal?: AbortSignal; stopped: T }
): Promise<T> {
  return new Promise<T>((resolve) => {
    if (opts.signal?.aborted) return resolve(opts.stopped);
    let child: ChildProcess | null = null;
    let settled = false;
    const settle = (answer: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', stop);
      if (child && child.exitCode === null && child.signalCode === null) {
        // Its output is of no use now, and is not kept for a process that may take a while to go.
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.kill('SIGKILL');
      }
      resolve(answer);
    };
    const stop = () => settle(opts.stopped);
    const timer = setTimeout(stop, opts.deadline);
    opts.signal?.addEventListener('abort', stop, { once: true });
    try {
      child = start(settle);
      child.once('error', stop);
    } catch {
      stop();
    }
  });
}

/**
 * find's arguments for a walk of `dir` that runs `found` on each of its files, passing over its website tools
 * (`node_modules` anywhere) and Vite's cache (`.svelte-kit/cache`), and a cloud drive's conflict copies of what the app generates (removeConflictCopies), which
 * nothing reads: `node_modules 2` and `build 2` at the top, `.siteorigin/cache 2`, `.siteorigin/lock 2.json`. Each copy
 * is named where its original is, so an author's `src/build 2` is walked. macOS's find (`-E`, `-depth n`).
 */
export function cloudLookArgs(dir: string, found: string[]): string[] {
  const escape = (name: string) => name.replace(/[.]/g, '\\.');
  // Matched as the whole path, at the depth the original is at: a file's number goes before its extension.
  const copy = (path: string, as: 'folder' | 'file' = 'folder') => {
    const at = path.split('/');
    const name = at.pop()!;
    const dot = as === 'file' ? name.lastIndexOf('.') : -1;
    const copied =
      dot > 0 ? `${escape(name.slice(0, dot))}${CONFLICT_NUMBER}${escape(name.slice(dot))}` : `${escape(name)}${CONFLICT_NUMBER}`;
    return ['(', '-depth', String(at.length + 1), '-regex', `.*/${[...at.map(escape), copied].join('/')}`, ')'];
  };
  const or = (parts: string[][]) => parts.flatMap((p, i) => (i ? ['-o', ...p] : p));
  // Vite's cache (project-tools.ts) is passed over as it was while it lived in node_modules.
  const viteCache = ['(', '-depth', '2', '-regex', `.*/${escape('.svelte-kit')}/cache`, ')'];
  const folders = or([['-name', 'node_modules'], viteCache, ...[...GENERATED_FOLDERS, '.svelte-kit/cache'].map((f) => copy(f))]);
  const files = or(GENERATED_FILES.map((f) => copy(f, 'file')));
  return [
    '-E',
    '-P',
    dir,
    '-mindepth',
    '1',
    '(',
    '-type',
    'd',
    '(',
    ...folders,
    ')',
    '-prune',
    ')',
    '-o',
    '(',
    '-type',
    'f',
    '(',
    ...files,
    ')',
    ')',
    '-o',
    '(',
    '-type',
    'f',
    ...found,
    ')'
  ];
}

/** find's look for files in the cloud only under `dir`, as cloudOnlyFiles describes it. */
const listCloudOnly = (dir: string, first: boolean, signal?: AbortSignal) =>
  bounded<string[] | null>(
    (settle) => {
      const args = cloudLookArgs(dir, ['-flags', '+dataless', '-print0', ...(first ? ['-quit'] : [])]);
      return execFile('/usr/bin/find', args, { killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
        // Each path ends in a NUL: whatever follows the last one is a path cut off by a stop, or nothing.
        const found = String(stdout ?? '').split('\0');
        found.pop();
        // A folder it may not enter is passed over and the rest still walked (find exits 1 then); a listing too long to
        // take whole is taken as far as it goes; a find that could not run looked at nothing.
        settle(!error || typeof error.code === 'number' || found.length > 0 ? found : null);
      });
    },
    // Past its deadline the walk has stalled on a folder the drive was asked for and did not send.
    { deadline: first ? LIMIT_MS : LIST_LIMIT_MS, signal, stopped: null }
  );

const darwin: CloudFiles = {
  // find reads each file's flags without opening it, so it downloads nothing; it stops at the first one found.
  cloudOnly: async (dir) => (await run('/usr/bin/find', [dir, '-flags', '+dataless', '-print', '-quit'])).out.trim() !== '',
  // -s: a link is marked itself, never what it points at.
  keepLocal: async (...dirs) => (await run('/usr/bin/xattr', ['-w', '-s', SYNC_IGNORE_ATTRIBUTE, '1', ...dirs])).ok,
  // The names of its attributes, one a line: a folder it cannot list them for (gone, or a look that stalled) says nothing.
  marked: async (dir) => {
    const { ok, out } = await run('/usr/bin/xattr', ['-s', dir]);
    return ok ? out.split('\n').includes(SYNC_IGNORE_ATTRIBUTE) : null;
  },
  cloudOnlyFiles: (dir, opts = {}) => listCloudOnly(dir, opts.first === true, opts.signal),
  // Read to its end by a process of its own: a read waits for the whole file to come down, and one in this process
  // would hold a thread every file read here shares (libuv's few) for that long, with no way to call it off.
  // A file gone since it was found is told by cat itself, so nothing here looks at it through those threads either.
  download: (file, signal) =>
    bounded<boolean>(
      (settle) => {
        const child = spawn('/bin/cat', [file], { stdio: ['ignore', 'ignore', 'pipe'] });
        let said = '';
        child.stderr?.setEncoding('utf8').on('data', (text: string) => (said = (said + text).slice(-2048)));
        child.once('close', (code) => settle(code === 0 || GONE.some((why) => said === `cat: ${file}: ${why}\n`)));
        return child;
      },
      { deadline: DOWNLOAD_LIMIT_MS, signal, stopped: false }
    )
};

/** What cat says of a file that is not there, after its path, and nothing else (macOS's messages are not translated). */
const GONE = ['No such file or directory', 'Not a directory'];

const elsewhere: CloudFiles = {
  cloudOnly: async () => false,
  keepLocal: async () => false,
  marked: async () => null,
  cloudOnlyFiles: async () => [],
  download: async () => true
};

let current: CloudFiles = process.platform === 'darwin' ? darwin : elsewhere;

export const cloudFiles = (): CloudFiles => current;

/**
 * The folders of a project the app generates and can make again. Of `.wrangler` only what a build writes: the rest holds
 * the local data of the project's Cloudflare bindings.
 */
export const GENERATED_FOLDERS = [
  'node_modules',
  '.svelte-kit',
  '.siteorigin/cache',
  'build',
  '.vercel/output',
  '.netlify/v1',
  '.wrangler/deploy'
];

/** The app's own files in a project that it writes again whenever they are needed: its lock, its revision. */
export const GENERATED_FILES = ['.siteorigin/lock.json', '.siteorigin/state.json'];

/**
 * Remove `path` and everything in it: whether it went. On macOS by a process of its own, as download reads: a folder a
 * drive left in the cloud only can stall a look into it, and one in this process would hold a thread every file read
 * here shares for that long.
 */
const discard = (path: string) =>
  process.platform === 'darwin'
    ? new Promise<boolean>((resolve) => execFile('/bin/rm', ['-rf', '--', path], (error) => resolve(!error)))
    : fs.rm(path, { recursive: true, force: true }).then(
        () => true,
        () => false
      );

/**
 * Remove the conflict copies a cloud drive (iCloud) made of the generated folders and files `dir` holds
 * (`node_modules 2`, `.siteorigin/cache 3`, `.siteorigin/lock 2.json`, #3438): copies of what the app makes again, which
 * nothing reads. Only those beside their original, of its kind, and nothing that is or is reached through a link; a
 * copy of anything of the author's (`src 2`, `siteorigin 2`, `.git 2`, `package 2.json`) is kept. Each is looked at again
 * just before it goes, and goes only while `stillOpen` says the project is open for editing. Gives the paths removed.
 * Never throws.
 */
export async function removeConflictCopies(dir: string, opts: { stillOpen?: () => boolean } = {}): Promise<string[]> {
  const places = new Map<string, { folders: Set<string>; files: Set<string> }>();
  const place = (path: string) => {
    const at = path.lastIndexOf('/');
    const parent = at < 0 ? '' : path.slice(0, at);
    const there = places.get(parent) ?? { folders: new Set<string>(), files: new Set<string>() };
    places.set(parent, there);
    return { there, name: path.slice(at + 1) };
  };
  for (const path of GENERATED_FOLDERS) {
    const { there, name } = place(path);
    there.folders.add(name);
  }
  for (const path of GENERATED_FILES) {
    const { there, name } = place(path);
    there.files.add(name);
  }
  const removed: string[] = [];
  for (const [parent, { folders, files }] of places) {
    if (parent && !(await realFolder(dir, parent).catch(() => false))) continue;
    const entries = await fs.readdir(join(dir, parent), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      // A link is never one: a drive copies what it syncs, and whatever one leads to is not this project's to remove.
      const as = e.isDirectory() ? 'folder' : e.isFile() ? 'file' : null;
      const original = as && conflictCopyOf(e.name, as);
      if (!as || !original || !(as === 'folder' ? folders : files).has(original)) continue;
      // Only one beside its original, of the same kind: a drive makes a copy of what is there, so a lone `build 2` may be
      // a folder of the author's own.
      if (!(await isKind(join(dir, parent, original), as))) continue;
      // A project closed meanwhile is no longer this app's to tidy: what is at its paths may be another folder now.
      if (opts.stillOpen && !opts.stillOpen()) return removed;
      const path = join(dir, parent, e.name);
      // Looked at again just before it goes, the folders on the way to it too: none may have become a link meanwhile.
      if ((parent && !(await realFolder(dir, parent).catch(() => false))) || !(await isKind(path, as))) continue;
      // One at a time: the editor and the preview read the disk meanwhile. A file goes by itself, never as a folder.
      const gone =
        as === 'folder'
          ? await discard(path)
          : await fs.unlink(path).then(
              () => true,
              () => false
            );
      if (gone) removed.push(path);
    }
  }
  return removed;
}

/** Whether `path` itself (not what a link there leads to) is a folder or a file, as `as` says. */
const isKind = async (path: string, as: 'folder' | 'file') => {
  const st = await fs.lstat(path).catch(() => null);
  return !!st && (as === 'folder' ? st.isDirectory() : st.isFile());
};

/** Whether `path`, under `dir`, is there as a folder with no link on the way to it. */
async function realFolder(dir: string, path: string): Promise<boolean> {
  let at = dir;
  for (const part of path.split('/')) {
    at = join(at, part);
    if (!(await fs.lstat(at).catch(() => null))?.isDirectory()) return false;
  }
  return true;
}

/** Whether every folder on the way to `path` under `dir` (`path` itself left out) is a real one, with no link. */
async function realParents(dir: string, path: string): Promise<boolean> {
  let at = dir;
  for (const part of path.split('/').slice(0, -1)) {
    at = join(at, part);
    if (!(await fs.lstat(at).catch(() => null))?.isDirectory()) return false;
  }
  return true;
}

/** The marks of folders made here not yet settled, by path: one found there meanwhile is ready once its mark is. */
const marking = new Map<string, Promise<boolean>>();

/**
 * Settles once the mark of the folder `path` under `dir`, made here and still being marked (markMadeFolder), is done:
 * at once when none is. Makes and writes nothing, for a look at a folder found there already. Never rejects.
 */
export async function madeFolderMarked(dir: string, path: string): Promise<void> {
  await marking.get(join(dir, path));
}

/**
 * Mark `path` under `dir` never to be synced, a folder the caller has just made and nothing has written into yet (a
 * mark covers whatever is written into it later): whether it is marked now. A folder right in `dir` is asked for at
 * once, before this returns, so a process the caller starts next comes after it. Nothing reached through a link is
 * marked. Never rejects.
 */
export function markMadeFolder(dir: string, path: string): Promise<boolean> {
  const at = join(dir, path);
  const done: Promise<boolean> = (
    path.includes('/') ? realParents(dir, path).then((real) => real && current.keepLocal(at)) : current.keepLocal(at)
  )
    .catch(() => false)
    .finally(() => {
      if (marking.get(at) === done) marking.delete(at);
    });
  marking.set(at, done);
  return done;
}

/**
 * Make the folder `path` under `dir` (with any folder on the way to it, never `dir` itself), marked never to be synced
 * while it is still empty when this made it (markMadeFolder). One there already is left as it is, marked or not:
 * marking a folder a drive may hold already forks it (#3437); one made here whose mark is still being made is ready
 * once it is. Throws only when the folder cannot be made.
 */
export async function makeLocalFolder(dir: string, path: string): Promise<void> {
  const parts = path.split('/');
  let at = dir;
  for (const [i, part] of parts.entries()) {
    at = join(at, part);
    try {
      await fs.mkdir(at);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      if (i === parts.length - 1) await marking.get(at);
      continue;
    }
    if (i === parts.length - 1) await markMadeFolder(dir, path);
  }
}

/** Tests: stand in for the platform's checks; null puts them back. */
export function setCloudFiles(files: CloudFiles | null): void {
  current = files ?? (process.platform === 'darwin' ? darwin : elsewhere);
}

/** The macOS checks themselves, whatever the platform the tests run on stands in with. */
export const darwinCloudFiles = darwin;

/** How many files are downloaded at once: about a fifth of a second each, where one at a time takes two seconds each. */
export const DOWNLOADS_AT_ONCE = 16;

/**
 * What downloadCloudOnly did: `none` when nothing under the folder is in the cloud only, `done` once all `total` files
 * it found have been downloaded, `failed` at the first one that could not be (with `done` downloaded by then),
 * `cancelled` when its signal ended while it was downloading, and `unanswered` when the folder could not be looked at.
 */
export type CloudDownload =
  | { state: 'none' }
  | { state: 'done'; total: number }
  | { state: 'failed'; total: number; done: number; file: string }
  | { state: 'cancelled' }
  | { state: 'unanswered' };

/**
 * Download every file under `dir` a cloud drive left in the cloud only (CloudFiles.cloudOnlyFiles), DOWNLOADS_AT_ONCE
 * at a time, telling `onProgress` how many of how many are down: first with none, then after each one. At the first
 * that cannot be downloaded the rest are stopped, as they are when `signal` ends. Once they are down the folder is
 * looked at once more, and what the drive left in the cloud only meanwhile (a newer copy from another device, a file
 * let go again) is downloaded too, the same way.
 */
export async function downloadCloudOnly(
  dir: string,
  opts: { signal: AbortSignal; onProgress?: (done: number, total: number) => void }
): Promise<CloudDownload> {
  // The checks this download began with, whatever a test stands in with meanwhile.
  const drive = current;
  let done = 0;
  let total = 0;
  for (let look = 0; look < 2; look++) {
    const files = await drive.cloudOnlyFiles(dir, { signal: opts.signal });
    // Called off during a look (its Cancel, or its window going), whatever the look answered.
    if (opts.signal.aborted) return { state: 'cancelled' };
    if (!files) return { state: 'unanswered' };
    if (!files.length) break;
    total += files.length;
    const stop = new AbortController();
    const off = () => stop.abort();
    opts.signal.addEventListener('abort', off, { once: true });
    let next = 0;
    let failed: string | null = null;
    const lane = async () => {
      while (!stop.signal.aborted && next < files.length) {
        const file = files[next++];
        const ok = await drive.download(file, stop.signal).catch(() => false);
        if (stop.signal.aborted) return;
        if (!ok) {
          failed = file;
          stop.abort();
          return;
        }
        opts.onProgress?.(++done, total);
      }
    };
    opts.onProgress?.(done, total);
    try {
      await Promise.all(Array.from({ length: Math.min(DOWNLOADS_AT_ONCE, files.length) }, lane));
    } finally {
      opts.signal.removeEventListener('abort', off);
    }
    if (failed !== null) return { state: 'failed', total, done, file: failed };
    if (opts.signal.aborted) return { state: 'cancelled' };
  }
  return total ? { state: 'done', total } : { state: 'none' };
}
