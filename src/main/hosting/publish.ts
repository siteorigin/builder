/**
 * Handing a built and verified website to a hosting provider (#2492). The controller builds and checks the website as
 * the website export does (buildFromStaging), in its isolated staging copy; what this module gets is that build's root
 * folder, or for a full site (#2522) the host adapter's build in its parts (provider.ts, StagedServerBuild). It lists
 * every file of it with their digests, searches each for the user's secrets, server code and host configuration as
 * much as pages, and only then hands the files to the provider's adapter, saying each stage as it reaches it.
 *
 * The search is for what the user saved in the app (source secrets, AI keys, remote and hosting tokens), in each file's
 * name, its text in every form a secret can be written, and its raw bytes. A pattern for credentials in general is not
 * applied here: the built website holds bundled packages' code, whose examples the author could not take out.
 */
import { createHash } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { promises as fs, type Stats } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { holdsSecretValue, MIN_SECRET_LENGTH } from '@shared/sources';
import {
  HOSTING_OUTCOME_UNKNOWN,
  HOSTING_CANCELLED,
  hostingKindTakes,
  type HostingFailure,
  type HostingStage,
  type HostingTargetKind
} from '@shared/hosting';
import type { ExportStage } from '@shared/api';
import { holdsSecret } from '../sources/sync';
import { perf } from '../perf';
import { redactSecrets } from '../sources/redact';
import { opaqueOk } from '../remote/binding';
import { publicHttpsUrl } from './binding';
import { nodeServerLayoutProblem } from './node-server-layout';
import { openRegularFile, readAtMost } from '../regular-file';
import { ThreadTaskError, type ThreadRun } from '../thread-pool';
import { dedicatedBytes } from '../thread-protocol';
import {
  contentSecret,
  deployFileWork,
  isPrecompressed,
  MAX_UNPACKED,
  sha1Of,
  sha256Of,
  type ContentVerdict,
  type DeployFileHint,
  type DeployFileInput,
  type DeployFileOutput
} from './deploy-scan';
import {
  HostingError,
  HostingPermissionRequired,
  type DeployFile,
  type DeployOutcome,
  type HostingProviderAdapter,
  type ServerBuildArtifact,
  type StagedServerBuild
} from './provider';

/** The most files a website handed to a provider may have: more than any brochure or blog site builds. */
export const MAX_DEPLOY_FILES = 20_000;

/** A website export's stage as a publish run says it, or null for the stages that only a local export has. */
export function hostingStageOf(stage: ExportStage): { stage: HostingStage; done?: number; total?: number } | null {
  switch (stage.phase) {
    case 'prepare':
    case 'tools':
    case 'build':
    case 'verify':
      return { stage: stage.phase };
    case 'browser':
      return { stage: 'verify', done: stage.done, total: stage.total };
    default:
      return null;
  }
}

export class DeployListError extends Error {
  constructor(
    message: string,
    readonly code: 'failed' | 'secret' = 'failed'
  ) {
    super(message);
  }
}

/** The most contents (and, apart, searches found clean) a memo keeps before it starts over: a few websites' files. */
const MEMO_LIMIT = 4 * MAX_DEPLOY_FILES;

/**
 * How the files of one listing are searched for one set of secrets (DeployMemo.inspector): the set, and what the memo
 * knows of which files were found clean of it.
 */
export interface DeployInspector {
  /** The secrets searched for, each once. */
  readonly values: readonly string[];
  /** Whether `path` holding the contents `sha256` was found clean of these secrets. */
  isClean(path: string, sha256: string): boolean;
  /** `path` was searched: holding `sha256` (null when its name alone refused it), and found clean or not. */
  searched(path: string, sha256: string | null, clean: boolean): void;
}

/**
 * What listing a website learnt of the contents it read, so a publish of files listed before, unchanged, neither
 * hashes them twice over nor searches them again. A content's SHA-1 is a function of its bytes, kept by their SHA-256.
 * Whether a file holds one of a set of secrets is a function of its path, its bytes and that set alone (secretInFile),
 * so a file listed with the same path, SHA-256 and set of secrets as one found to hold none holds none: only that is
 * kept, for one set of secrets at a time, and any other set searches every file again. A file that holds a secret is
 * searched again each time, and refused each time.
 *
 * A file is hashed and searched on a task thread (#4285), which learns its SHA-256 only once it has its bytes: so the
 * memo also keeps the SHA-256 each path held when it was last listed, and hands that thread what it knows of those
 * contents. A file whose bytes are still those is neither searched nor SHA-1 hashed again.
 */
export class DeployMemo {
  private readonly sha1s = new Map<string, string>();
  /** The SHA-256 each path (as it is searched) held when it was last listed. */
  private readonly lastAt = new Map<string, string>();
  /** Files found to hold none of the secrets `secrets` names, by path and SHA-256. */
  private clean = new Set<string>();
  private secrets = '';
  /** Files searched, rather than known clean already: what a test watches. */
  searched = 0;

  /** What is known of the contents `path` held when it was last listed, for `inspect`'s secrets; null when nothing. */
  hint(path: string, inspect?: DeployInspector): DeployFileHint | null {
    const sha256 = this.lastAt.get(path);
    if (sha256 === undefined) return null;
    return { sha256, sha1: this.sha1s.get(sha256) ?? null, clean: inspect?.isClean(path, sha256) ?? false };
  }

  /** `path` was listed holding the contents `sha256`, whose SHA-1 is `sha1`. */
  listed(path: string, sha256: string, sha1: string): void {
    if (this.sha1s.size >= MEMO_LIMIT) this.sha1s.clear();
    this.sha1s.set(sha256, sha1);
    if (this.lastAt.size >= MEMO_LIMIT) this.lastAt.clear();
    this.lastAt.set(path, sha256);
  }

  /** How each file is searched for `values`: as secretInFile, unless the same file was found clean of the same set. */
  inspector(values: readonly string[]): DeployInspector {
    // The set, whatever its order or repeats: secretInFile asks whether the file holds any of them. Taken now, so a set
    // the caller adds to later is never searched under this one's name.
    const set = [...new Set(values)];
    const secrets = createHash('sha256')
      .update(JSON.stringify([...set].sort()))
      .digest('hex');
    return {
      values: set,
      isClean: (path, sha256) => this.secrets === secrets && this.clean.has(`${sha256}\0${path}`),
      searched: (path, sha256, clean) => {
        if (this.secrets !== secrets) {
          this.secrets = secrets;
          this.clean = new Set();
        }
        this.searched++;
        if (!clean || sha256 === null) return;
        if (this.clean.size >= MEMO_LIMIT) this.clean.clear();
        this.clean.add(`${sha256}\0${path}`);
      }
    };
  }
}

/** The app's memo, kept while it runs: what one publish listed, the next need not search and hash again. */
const appMemo = new DeployMemo();

/**
 * Runs one file's work (deploy-scan.ts deployFileWork): in the app, on the main process's task threads
 * (thread-client.ts, set by index.ts); otherwise here.
 */
export type DeployFileRunner = (run: ThreadRun<DeployFileInput>) => Promise<DeployFileOutput>;

let mainLane: Promise<unknown> = Promise.resolve();

/**
 * A file's work done on the main process: where there are no task threads (a test), or when they would not take it (too
 * much for their memory, or a thread that failed). One file at a time, whatever asks, as the listing always read them
 * here, so a few large files never sit in memory together.
 */
export const onMainProcess: DeployFileRunner = (run) => {
  const signal = run.signal ?? new AbortController().signal;
  const work = async () => {
    if (signal.aborted) throw signal.reason;
    const { value } = await run.prepare(signal);
    if (signal.aborted) throw signal.reason;
    return deployFileWork(value);
  };
  const before = mainLane;
  const done = before.then(work, work);
  // The next file waits for those before it, then for this one to end or be called off: a read that hangs never holds
  // up a later publish, and a file called off while it waits never lets the next past one still being read.
  mainLane = before.then(
    () =>
      new Promise<void>((free) => {
        if (signal.aborted) return free();
        const listening = addAbortListener(signal, () => free());
        const end = () => {
          listening[Symbol.dispose]();
          free();
        };
        done.then(end, end);
      })
  );
  return done;
};

let fileRunner: DeployFileRunner = onMainProcess;

/** Where each file's work runs from now on: the task threads (index.ts), or null for the main process. */
export function setDeployFileRunner(runner: DeployFileRunner | null): void {
  fileRunner = runner ?? onMainProcess;
}

/** A file's work on the task threads, or on the main process when they would not take it or failed it. */
async function runFileWork(run: ThreadRun<DeployFileInput>): Promise<DeployFileOutput> {
  try {
    return await fileRunner(run);
  } catch (e) {
    // The caller's abort, or the file's own failure (it changed, it could not be read) stands; only the threads'
    // refusal or failure is worked around, the same work done here instead.
    if (run.signal?.aborted || !(e instanceof ThreadTaskError)) throw e;
    return onMainProcess(run);
  }
}

/** How many files are worked on at once: enough to keep every task thread busy, far fewer than may wait for one. */
const DEPLOY_WINDOW = 8;

/**
 * `work` for each of `items`, a few at once, its results in the order of `items`. The first to fail in that order
 * fails the whole, as one at a time would have: those after it are called off. `signal` cancels it.
 */
async function eachInOrder<T, R>(
  items: readonly T[],
  signal: AbortSignal | undefined,
  work: (item: T, signal: AbortSignal) => Promise<R>
): Promise<R[]> {
  if (signal?.aborted) throw new DeployListError(HOSTING_CANCELLED);
  const out: R[] = [];
  const stop = new AbortController();
  // A cancel is heard at once, whatever work is still to answer.
  let cancelled: Promise<never> | null = null;
  let listening: Disposable | null = null;
  if (signal) {
    cancelled = new Promise<never>((_, reject) => {
      listening = addAbortListener(signal, () => {
        stop.abort(signal.reason);
        reject(new DeployListError(HOSTING_CANCELLED));
      });
    });
    cancelled.catch(() => undefined);
  }
  const running: (Promise<R> | undefined)[] = [];
  let next = 0;
  try {
    for (let i = 0; i < items.length; i++) {
      for (; next < items.length && next < i + DEPLOY_WINDOW; next++) {
        const p = work(items[next], stop.signal);
        // Heard in its turn: a failure after one still running waits for it.
        p.catch(() => undefined);
        running[next] = p;
      }
      out.push(await (cancelled ? Promise.race([running[i]!, cancelled]) : running[i]!));
      running[i] = undefined;
      if (signal?.aborted) throw new DeployListError(HOSTING_CANCELLED);
    }
    return out;
  } catch (e) {
    throw signal?.aborted ? new DeployListError(HOSTING_CANCELLED) : e;
  } finally {
    stop.abort();
    (listening as Disposable | null)?.[Symbol.dispose]();
  }
}

/** What working on a file holds beside its threads' own memory: its request, its answer, the hash states. */
const TASK_OVERHEAD = 64 * 1024;
/** The least a precompressed file is unpacked to on a task thread, however small it is. */
const MIN_THREAD_UNPACK = 1024 * 1024;
/** What a precompressed file of `size` bytes is unpacked to at most on a task thread: more is unpacked on main. */
const threadUnpackLimit = (size: number) => Math.min(MAX_UNPACKED, Math.max(MIN_THREAD_UNPACK, 16 * size));

/**
 * The most memory a file's work holds (ThreadRun.bytes): its bytes, and when it is searched, its text and that text
 * with HTML's references read (each up to twice its bytes, as UTF-16), and the same of what it unpacks to (up to
 * `limit`), with the decoder's own window.
 */
function workBytes(path: string, size: number, searched: boolean, limit: number): number {
  if (!searched) return size + TASK_OVERHEAD;
  const text = (n: number) => 5 * n;
  if (!isPrecompressed(path)) return text(size) + TASK_OVERHEAD;
  return text(size) + text(limit) + (/\.br$/i.test(path) ? 16 : 1) * 1024 * 1024 + TASK_OVERHEAD;
}

/** Each listed regular file's place on disk and the path it was searched by: what searching it again needs. */
const listedAt = new WeakMap<DeployFile, { abs: string; shown: string; stat: Stats }>();

const changedError = (path: string) => new DeployListError(`${path} changed after the website was checked, so it was not uploaded.`);

/**
 * The bytes of the file `abs`, still a plain file of the size it was listed at (`listed`), reached through no link,
 * and with `sameFile` the very file listed, read into a buffer of their own to move to a task thread.
 */
async function readListed(
  abs: string,
  listed: Stats,
  shown: string,
  sameFile: boolean
): Promise<{ bytes: Uint8Array; length: number; mode: number }> {
  const opened = await openRegularFile(abs).catch(() => null);
  if (!opened) throw changedError(shown);
  try {
    const { stat, handle } = opened;
    if (stat.size !== listed.size || (sameFile && (stat.ino !== listed.ino || stat.dev !== listed.dev))) throw changedError(shown);
    const read = await readAtMost(handle, listed.size, listed.size);
    // Grown or cut short while it was read.
    if (!read || read.length !== listed.size) throw changedError(shown);
    // The whole of the buffer read into, as it is moved; the task takes its first `length` bytes.
    const bytes = read.byteOffset === 0 ? new Uint8Array(read.buffer) : dedicatedBytes(read);
    return { bytes, length: read.length, mode: stat.mode };
  } finally {
    await opened.handle.close().catch(() => undefined);
  }
}

const namedMessage = 'A file of the website is named with one of your secrets. Rename it, then publish again.';
const heldMessage = (path: string) => `${path} holds one of your secrets. Take it out, then publish again.`;
const tooLargeMessage = (path: string) =>
  `${path} unpacks to more than ${MAX_UNPACKED / 1024 / 1024} MB, too much to search for your secrets. Remove it, then publish again.`;

/** Why a file whose work found `verdict` cannot be published; null when it can. */
const refusalOf = (path: string, verdict: ContentVerdict): string | null =>
  verdict === 'held' ? heldMessage(path) : verdict === 'too-large' ? tooLargeMessage(path) : null;

/**
 * One file's work, run from its listing's stat: on a task thread unless it would not fit there, its precompressed
 * contents unpacked there only as far as its size suggests, and again here in full when they unpack to more.
 */
async function workOn(
  abs: string,
  listed: Stats,
  shown: string,
  signal: AbortSignal,
  input: Omit<DeployFileInput, 'bytes' | 'length' | 'limit' | 'path'>,
  counts: { read(length: number): void; worked(out: DeployFileOutput): void },
  sameFile = true
): Promise<{ out: DeployFileOutput; mode: number }> {
  let mode = listed.mode;
  const run = (limit: number): ThreadRun<DeployFileInput> => ({
    bytes: workBytes(shown, listed.size, input.values.length > 0, limit),
    signal,
    prepare: async () => {
      const read = await readListed(abs, listed, shown, sameFile);
      mode = read.mode;
      counts.read(read.length);
      return { value: { ...input, bytes: read.bytes, length: read.length, path: shown, limit }, transfer: [read.bytes] };
    }
  });
  const limit = isPrecompressed(shown) ? threadUnpackLimit(listed.size) : MAX_UNPACKED;
  let out = await runFileWork(run(limit));
  counts.worked(out);
  if (out.verdict === 'too-large' && limit < MAX_UNPACKED) {
    out = await runFileWork(run(MAX_UNPACKED));
    counts.worked(out);
  }
  return { out, mode };
}

/**
 * Every file of the website built in `root`, sorted by path, each read once to be searched and hashed: a link, or
 * anything else that is not a plain file or folder, stops the list, since what it leads to is no file of the website.
 * `inspect` names the secrets each file is searched for, and what is known of which are clean of them.
 */
export async function deployManifest(root: string, opts: ListOptions = {}): Promise<DeployFile[]> {
  const paths: string[] = [];
  const walk = async (rel: string) => {
    for (const e of await fs.readdir(rel ? join(root, rel) : root, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(r);
      else if (e.isFile()) paths.push(r);
      else throw new DeployListError(`The built website has ${r}, which is not a plain file, so it was not published.`);
      if (paths.length > MAX_DEPLOY_FILES)
        throw new DeployListError(`The built website has more than ${MAX_DEPLOY_FILES} files, more than can be published directly.`);
    }
  };
  await walk('');
  paths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return listedFiles(root, paths, '', opts);
}

/** What the listing has to hand: whether to go on, what each file is searched for, and what was learnt of contents before. */
interface ListOptions {
  signal?: AbortSignal;
  inspect?: DeployInspector;
  memo?: DeployMemo;
}

/**
 * `paths` below `root`, each read once to be searched (by `prefix` + its path) and hashed, a few at once on the task
 * threads; the list is in the order of `paths`, and the first file refused in that order is the one said.
 */
async function listedFiles(root: string, paths: readonly string[], prefix: string, opts: ListOptions): Promise<DeployFile[]> {
  const values = opts.inspect?.values ?? [];
  return eachInOrder(paths, opts.signal, async (path, signal) => {
    const abs = join(root, ...path.split('/'));
    const shown = prefix + path;
    const listed = await fs.lstat(abs);
    if (!listed.isFile()) throw changedError(shown);
    // Its name first, here: what the engine or the library would make of a secret in it too (holdsSecret).
    if (values.length && holdsSecret(shown, values)) {
      opts.inspect!.searched(shown, null, false);
      throw new DeployListError(namedMessage, 'secret');
    }
    const { out, mode } = await workOn(
      abs,
      listed,
      shown,
      signal,
      { values, sha1: true, hint: opts.memo?.hint(shown, opts.inspect) ?? null },
      {
        read: (n) => {
          perf.count('deploy.filesRead');
          perf.count('deploy.bytesRead', n);
        },
        worked: (o) => {
          perf.count('deploy.bytesHashed', (o.sha1Hashed ? 2 : 1) * listed.size);
          perf.count('deploy.bytesSearched', o.searchedBytes);
        }
      }
    );
    if (out.scanned) opts.inspect!.searched(shown, out.sha256, out.verdict === null);
    const refused = refusalOf(shown, out.verdict);
    if (refused) throw new DeployListError(refused, 'secret');
    const sha256 = out.sha256;
    const sha1 = out.sha1!;
    opts.memo?.listed(shown, sha256, sha1);
    const file: DeployFile = {
      path,
      size: listed.size,
      sha1,
      sha256,
      ...(mode & 0o111 ? { executable: true as const } : {}),
      read: async () => {
        // Still the plain file that was searched: never a link put there since, nor other bytes.
        const st = await fs.lstat(abs);
        if (!st.isFile()) throw changedError(path);
        const now = await fs.readFile(abs);
        perf.count('deploy.uploadReads');
        perf.count('deploy.uploadBytes', now.length);
        if (sha256Of(now) !== sha256) throw changedError(path);
        return now;
      }
    };
    listedAt.set(file, { abs, shown, stat: listed });
    return file;
  });
}

/**
 * Every file listed searched again for `inspect`'s secrets (a secret saved since they were listed), each as the
 * upload would send it: still the bytes that were listed, or it is said to have changed. Regular files are searched on
 * the task threads as they were listed; a server link's path, here.
 */
async function searchedAgain(files: readonly DeployFile[], inspect: DeployInspector, signal: AbortSignal): Promise<void> {
  await eachInOrder(files, signal, async (f, stop) => {
    const at = listedAt.get(f);
    const shown = at?.shown ?? linkShown.get(f) ?? f.path;
    if (holdsSecret(shown, inspect.values)) {
      inspect.searched(shown, null, false);
      throw new DeployListError(namedMessage, 'secret');
    }
    if (!at) {
      const why = searchHere(inspect, shown, await f.read(), f.sha256);
      if (why) throw new DeployListError(why, 'secret');
      return;
    }
    const { out } = await workOn(
      at.abs,
      at.stat,
      shown,
      stop,
      { values: inspect.values, sha1: false, hint: { sha256: f.sha256, sha1: null, clean: inspect.isClean(shown, f.sha256) } },
      {
        // Read as the upload reads it, and counted as it was when the upload's own read was searched.
        read: (n) => {
          perf.count('deploy.uploadReads');
          perf.count('deploy.uploadBytes', n);
        },
        worked: (o) => perf.count('deploy.bytesSearched', o.searchedBytes)
      },
      // The same bytes the upload checks, whatever file now holds them (DeployFile.read).
      false
    );
    if (out.sha256 !== f.sha256) throw changedError(f.path);
    if (out.scanned) inspect.searched(shown, out.sha256, out.verdict === null);
    const refused = refusalOf(shown, out.verdict);
    if (refused) throw new DeployListError(refused, 'secret');
  });
}

/** Why `bytes` at `path` cannot be published, searched here, as secretInFile, unless known clean already. */
function searchHere(inspect: DeployInspector, path: string, bytes: Buffer, sha256: string): string | null {
  if (inspect.isClean(path, sha256)) return null;
  const why = secretInFile(path, bytes, inspect.values);
  inspect.searched(path, sha256, why === null);
  return why;
}

/**
 * One digest of everything a publish hands the host (#2651): each file's path, bytes (its SHA-256) and whether it is a
 * link or may be run, and for a full site the part each is in, the part's folder, the server's entry modules and the
 * host it was built for; and `packaging`, what else shapes the upload (the app's version, whose adapters package it).
 * Two builds with the same digest upload the same thing; any file added, removed, moved or changed, in pages or in
 * code, gives another.
 */
export function deployDigest(build: { files: readonly DeployFile[] } | { artifact: ServerBuildArtifact }, packaging: string): string {
  const h = createHash('sha256');
  const line = (...parts: unknown[]) => h.update(`${JSON.stringify(parts)}\n`);
  const list = (part: string, dir: string, files: readonly DeployFile[]) => {
    line(part, dir, files.length);
    for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)))
      line(f.path, f.sha256, !!f.link, !!f.executable);
  };
  line('packaging', packaging);
  if ('artifact' in build) {
    const { artifact } = build;
    line('full', artifact.provider, artifact.server.entries);
    list('assets', artifact.assets.dir, artifact.assets.files);
    list('server', artifact.server.dir, artifact.server.files);
    list('links', artifact.server.dir, artifact.server.links ?? []);
    list('config', artifact.config.dir, artifact.config.files);
  } else list('static', '', build.files);
  return h.digest('hex');
}

/** What publishing a preview live says when the project no longer builds the website that was previewed (#3882). */
export const PREVIEW_CHANGED =
  'The website builds differently from the preview now, so the preview wasn’t published live and the live site is unchanged. Publish a new preview to check the changes, or publish to the live site.';

/** The longest a host is asked which deployment it serves before a publish sends the website rather than wait (#2651). */
export const LIVE_LOOKUP_MS = 15_000;

/** A path below a folder as a build names it: forward slashes, no empty, `.` or `..` part, nothing absolute. */
const relOk = (v: unknown, allowEmpty = false): v is string =>
  typeof v === 'string' &&
  v.length <= 1024 &&
  (v === '' ? allowEmpty : !v.includes('\\') && !v.includes('\0') && v.split('/').every((p) => p !== '' && p !== '.' && p !== '..'));

/**
 * A full site's build (#2522) as it is handed to a provider: every file of its three parts, each read once to be
 * searched and hashed as a static site's are. The build must lie inside `within` (the staged project), and each of its
 * files be a plain file reached through plain folders only: a link anywhere on the way leads somewhere that is no part
 * of the build. Its server code names its entry modules among its own files.
 */
export async function serverArtifact(build: StagedServerBuild, opts: ListOptions & { within: string }): Promise<ServerBuildArtifact> {
  const unreadable = () => new DeployListError('The website’s server build could not be read, so it was not published.');
  if (!build || typeof build.root !== 'string' || !isAbsolute(build.root)) throw unreadable();
  // The staged project itself is a root too: Netlify's adapter, for one, writes the pages and the functions apart.
  const inside = relative(opts.within, build.root);
  if (inside.split(sep)[0] === '..' || isAbsolute(inside)) throw unreadable();
  const parts = [build.assets, build.server, build.config];
  if (parts.some((p) => !p || !relOk(p.dir, true) || !Array.isArray(p.files))) throw unreadable();
  const links = build.server.links === undefined ? [] : build.server.links;
  if (!Array.isArray(links)) throw unreadable();
  // The server's links are named alongside its files: every name once, in the same count.
  const lists = [build.assets.files, build.server.files, links, build.config.files];
  if (lists.reduce((n, l) => n + l.length, 0) > MAX_DEPLOY_FILES)
    throw new DeployListError(`The built website has more than ${MAX_DEPLOY_FILES} files, more than can be published directly.`);
  // Spread first, so a list with holes is read as the undefined it holds there, never skipped.
  if (lists.some((l) => ![...l].every((f) => relOk(f)) || new Set(l).size !== l.length)) throw unreadable();
  const serverFiles = new Set(build.server.files);
  if (
    !Array.isArray(build.server.entries) ||
    !build.server.entries.length ||
    ![...build.server.entries].every((e) => typeof e === 'string' && serverFiles.has(e))
  )
    throw unreadable();
  const layout = build.provider === 'web-server' ? nodeServerLayoutProblem(build) : null;
  if (layout) throw new DeployListError(`The website’s server build can’t run on a web server, so it was not published: ${layout}.`);
  // Each file is one part's alone, as the staged project names it: never server code listed as an asset too, which
  // the host would serve to anyone; and never in the staged project's own node_modules, the build tools kept for the
  // next build once this one is handed over.
  const listed = new Set<string>();
  const atRoot = inside ? inside.split(sep).join('/') : '';
  for (const p of [...parts, { dir: build.server.dir, files: links }])
    for (const f of p.files) {
      const rel = [p.dir, f].filter(Boolean).join('/');
      // Compared as a disk that ignores case, or the form of an accented letter, would find the file: lower-cased, and
      // folded up and down too, so letters with two lower-case forms (σ and ς) meet, and ß still meets ẞ.
      const n = rel.normalize('NFC');
      const keys = [n.toLowerCase(), n.toUpperCase().toLowerCase()];
      if (keys.some((k) => listed.has(k)))
        throw new DeployListError(`The website’s server build lists ${rel} twice, so it was not published.`);
      for (const k of keys) listed.add(k);
      if ([atRoot, rel].filter(Boolean).join('/').split('/')[0].normalize('NFC').toUpperCase().toLowerCase() === 'node_modules')
        throw unreadable();
    }
  const stopped = () => {
    if (opts.signal?.aborted) throw new DeployListError(HOSTING_CANCELLED);
  };
  // Every folder from the staged project to the build's root, and on to each file, is looked at once: a plain folder,
  // never a link, which would lead to files that are no part of the build.
  const seen = new Set<string>();
  const plainFrom = async (base: string, rel: string, lastIsFile: boolean, shown: (part: string) => string) => {
    if (!rel) return;
    const at = rel.split('/');
    for (let i = 1; i <= at.length; i++) {
      stopped();
      const abs = join(base, ...at.slice(0, i));
      const last = i === at.length;
      const file = last && lastIsFile;
      if (!file && seen.has(abs)) continue;
      const st = await fs.lstat(abs).catch(() => null);
      if (!st || (file ? !st.isFile() : !st.isDirectory()))
        throw new DeployListError(
          `The website’s server build has ${shown(at.slice(0, i).join('/'))}, which is not a plain ${file ? 'file' : 'folder'}, so it was not published.`
        );
      if (!file) seen.add(abs);
    }
  };
  // The staged project itself too: never a link put in its place.
  stopped();
  const withinSt = await fs.lstat(opts.within).catch(() => null);
  if (!withinSt?.isDirectory()) throw unreadable();
  await plainFrom(opts.within, atRoot, false, () => 'a folder on the way to it');
  stopped();
  const rootSt = await fs.lstat(build.root).catch(() => null);
  if (!rootSt?.isDirectory()) throw unreadable();
  const list = async (dir: string, files: readonly string[]) => {
    const prefix = dir ? `${dir}/` : '';
    for (const f of files) await plainFrom(build.root, prefix + f, true, (part) => part);
    return listedFiles(dir ? join(build.root, ...dir.split('/')) : build.root, files, prefix, opts);
  };
  const serverFilesListed = await list(build.server.dir, build.server.files);
  return {
    provider: build.provider,
    assets: { dir: build.assets.dir, files: await list(build.assets.dir, build.assets.files) },
    server: {
      dir: build.server.dir,
      entries: [...build.server.entries],
      files: serverFilesListed,
      links: await linkedFolders(build.root, build.server.dir, links, build.server.files, {
        ...opts,
        plainFolders: (rel) => plainFrom(build.root, rel, false, (part) => part)
      })
    },
    config: { dir: build.config.dir, files: await list(build.config.dir, build.config.files) }
  };
}

/**
 * The server code's symbolic links (ServerBuildParts.server.links), each listed as a file whose bytes are the relative
 * path it leads to: found on disk as a link, reached through plain folders, and leading to a folder of the server's own
 * listed files that is no link itself, never out of the server's folder or to one of its own folders. Its path is
 * searched for the user's secrets as a file's bytes are, and read again as it is uploaded.
 */
async function linkedFolders(
  root: string,
  dir: string,
  links: readonly string[],
  serverFiles: readonly string[],
  opts: ListOptions & { plainFolders(rel: string): Promise<void> }
): Promise<DeployFile[]> {
  const prefix = dir ? `${dir}/` : '';
  const linked = new Set(links);
  const out: DeployFile[] = [];
  for (const path of links) {
    if (opts.signal?.aborted) throw new DeployListError(HOSTING_CANCELLED);
    const shown = `${prefix}${path}`;
    const refused = () =>
      new DeployListError(
        `The website’s server build has ${shown}, a link that does not lead to a folder of its own server code, so it was not published.`
      );
    const parent = path.split('/').slice(0, -1).join('/');
    if (prefix || parent) await opts.plainFolders([dir, parent].filter(Boolean).join('/'));
    const abs = join(root, ...shown.split('/'));
    const st = await fs.lstat(abs).catch(() => null);
    if (!st?.isSymbolicLink())
      throw new DeployListError(`The website’s server build has ${shown}, which is not a link, so it was not published.`);
    const raw = await fs.readlink(abs).catch(() => null);
    // Windows writes a relative link with its own separator; the host reads one with forward slashes.
    const target = typeof raw === 'string' && sep === '\\' ? raw.replace(/\\/g, '/') : raw;
    if (
      typeof target !== 'string' ||
      !target ||
      target.length > 1024 ||
      isAbsolute(target) ||
      /^[a-z]:/i.test(target) ||
      target.includes('\\') ||
      target.includes('\0')
    )
      throw refused();
    const bytes = Buffer.from(target, 'utf8');
    const sha256 = sha256Of(bytes);
    const why = opts.inspect ? searchHere(opts.inspect, shown, bytes, sha256) : null;
    if (why) throw new DeployListError(why, 'secret');
    // Where it leads, as a path in the server's folder: steps up, then names down (so it leads where it says on any
    // disk, whatever is on the way), inside the folder, to a folder some of its own listed files are in.
    const at: string[] = parent ? parent.split('/') : [];
    let down = false;
    for (const part of target.replace(/\/+$/, '').split('/')) {
      if (part === '' || part === '.' || (part === '..' && down)) throw refused();
      if (part === '..') {
        if (!at.length) throw refused();
        at.pop();
      } else {
        down = true;
        at.push(part);
      }
    }
    const to = at.join('/');
    if (
      !to ||
      to === path ||
      path.startsWith(`${to}/`) ||
      [...linked].some((l) => to === l || to.startsWith(`${l}/`)) ||
      !serverFiles.some((f) => f.startsWith(`${to}/`))
    )
      throw refused();
    const file: DeployFile = {
      path,
      size: bytes.length,
      sha1: sha1Of(bytes),
      sha256,
      link: true,
      read: async () => {
        // Still the link that was checked, leading where it did.
        const now = await fs.lstat(abs).catch(() => null);
        if (!now?.isSymbolicLink() || (await fs.readlink(abs).catch(() => null)) !== raw)
          throw new DeployListError(`${shown} changed after the website was checked, so it was not uploaded.`);
        return Buffer.from(target, 'utf8');
      }
    };
    linkShown.set(file, shown);
    out.push(file);
  }
  return out;
}

/** Each server link's path as it was searched: its part's folder and its path in it. */
const linkShown = new WeakMap<DeployFile, string>();

/**
 * Why a file of the website cannot be published, when it holds one of `values`: in its name, its text (UTF-8 or
 * UTF-16, and with HTML's character references read), its raw bytes, or what it unpacks to when it is precompressed.
 */
export function secretInFile(path: string, bytes: Buffer, values: readonly string[]): string | null {
  if (!values.length) return null;
  if (holdsSecret(path, values)) return namedMessage;
  const { verdict, searched } = contentSecret(path, bytes, values);
  perf.count('deploy.bytesSearched', searched);
  return refusalOf(path, verdict);
}

/** `v` as a public HTTPS address without its query or fragment, or null when it is none. */
export function siteAddress(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    u.search = '';
    u.hash = '';
    return publicHttpsUrl(u.href) ? u.href : null;
  } catch {
    return null;
  }
}

export interface DeployBuiltOptions {
  /** The built website's root folder. */
  root: string;
  /**
   * A full site (#2522): the host adapter's build, inside `within` (the staged project), deployed to a target of
   * `kind` through the adapter's deployServer in place of `root`'s files.
   */
  server?: { build: StagedServerBuild; within: string; kind: HostingTargetKind };
  adapter: HostingProviderAdapter;
  token: string;
  accountId: string;
  siteId: string;
  /** Every secret the user saved, the provider's token among them: none may be in what is uploaded, or said. */
  secrets: readonly string[];
  signal: AbortSignal;
  stage(stage: HostingStage, done?: number, total?: number): void;
  /**
   * Asked just before the upload starts, or before a website the host already serves is said to be (`unchanged`): why
   * it must not go on after all (the project closed, its target changed).
   */
  beforeUpload?(): Promise<HostingFailure | null>;
  /** What else shapes the upload than the website's files (the app's version): folded into its digest (deployDigest). */
  packaging?: string;
  /**
   * Nothing is sent when the website built the same as the last publish to the target (`last`, asked once the website
   * is listed: its digest and the deployment it made, or null when there is none to compare with) and the host still
   * serves that deployment (#2651), unless `force`. `kind`: the target's.
   */
  unchanged?: { kind: HostingTargetKind; last(): Promise<{ digest: string; deployId: string } | null> };
  /** Publish anyway (#2651): sent whatever the host serves, as a new deployment (DeployRequest.force). */
  force?: boolean;
  /** Published as a preview (DeployRequest.preview, #3882): a deployment of its own that leaves the live site as it is. */
  preview?: boolean;
  /**
   * The digest the website must build to (#3882): a preview's, being published live. One that builds to another stops
   * before anything is compared with the host or sent.
   */
  expectDigest?: string;
  /**
   * Asked once the files are listed and searched, before beforeUpload, for the token to upload with in place of
   * `token`: a sign-in that would expire during the upload, the polling and the cleanup is renewed first (#2629). A
   * failure stops it before anything is sent.
   */
  uploadToken?(): Promise<{ ok: true; token: string; secrets: readonly string[] } | HostingFailure>;
  /**
   * Asked once the website is to be sent (it is not what the host serves, or `force`), before the token is asked for
   * again and beforeUpload: whether its pages open as they should in a browser (#1534), which a website the host
   * already serves is not sent to find out. A failure stops it before anything is sent. `secrets`: every secret saved
   * now; a file is searched again for any it was not searched for, as the file the upload would send.
   */
  checkPages?(): Promise<HostingFailure | { ok: true; secrets: readonly string[] }>;
  /** Handed to the adapter (DeployRequest.beforeLive): asked just before the request that can put the deployment live. */
  beforeLive?(): Promise<void>;
  /** Handed to the adapter (DeployRequest.passwordGate): the website carries the password check, which must go live with it. */
  passwordGate?: boolean;
  /** Handed to the adapter too (DeployRequest.beforeRetry): asked before such a request is sent again. */
  beforeRetry?(): void;
  /** Handed to the adapter (DeployRequest.netlifyForms): a page the website ships sends a form through Netlify Forms. */
  netlifyForms?: boolean;
  /** What the adapter says the author has to do at the host (DeployRequest.warn), with no secret in it. */
  warn?(message: string): void;
  /** What earlier listings learnt of the contents they read (DeployMemo): the app's own unless a test gives one. */
  memo?: DeployMemo;
}

/** What a publish handed over, or found it need not (`upToDate`), and the digest of the website it built (deployDigest). */
export type DeployBuiltResult =
  | { ok: true; outcome: DeployOutcome; files: number; digest: string }
  | { ok: true; upToDate: true; files: number; digest: string }
  | (HostingFailure & { deployId?: string; mayBeLive?: true });

/**
 * List, search and upload the website built in `opts.root`, and wait until the provider confirms the deployment.
 * Never throws: whatever stops it is a failure the author is told, with no secret in it. The `finalize` stage is the
 * caller's to say, as it records what the provider confirmed.
 */
export async function deployBuilt(opts: DeployBuiltOptions): Promise<DeployBuiltResult> {
  const values = [...new Set([opts.token, ...opts.secrets].filter((v) => typeof v === 'string' && v.length >= MIN_SECRET_LENGTH))];
  const redact = (text: string) => redactSecrets(text, values);
  const cancelled: HostingFailure = { ok: false, code: 'cancelled', message: HOSTING_CANCELLED };
  // Every value as it is before the listing: those a renewal adds below are issued after it, so cannot be in a file.
  const memo = opts.memo ?? appMemo;
  const inspect = memo.inspector(values);
  // What every file was searched for as it was listed: a secret known since (to keep out of what is said) was not.
  const searched = new Set(values);
  let files: DeployFile[];
  let artifact: ServerBuildArtifact | null = null;
  const listing = perf.span('hosting.list');
  try {
    if (opts.server) {
      artifact = await serverArtifact(opts.server.build, { within: opts.server.within, signal: opts.signal, inspect, memo });
      files = [...artifact.assets.files, ...artifact.server.files, ...(artifact.server.links ?? []), ...artifact.config.files];
    } else files = await deployManifest(opts.root, { signal: opts.signal, inspect, memo });
    listing({ files: files.length });
  } catch (e) {
    listing({ failed: true });
    if (opts.signal.aborted) return cancelled;
    const message = e instanceof DeployListError ? e.message : `The built website could not be read (${(e as Error).message}).`;
    return { ok: false, code: e instanceof DeployListError ? e.code : 'failed', message: redact(message) };
  }
  if (opts.signal.aborted) return cancelled;
  if (!files.length) return { ok: false, code: 'failed', message: 'The built website has no files, so nothing was published.' };
  // Built with another host's adapter, it would not run there.
  if (artifact && artifact.provider !== opts.adapter.id)
    return { ok: false, code: 'failed', message: 'The website’s server was built for another host, so nothing was published.' };
  // A full site goes only to an adapter that can deploy one, to a kind of target that takes one: the controller checked
  // its capabilities, and this is its method.
  const deployServer = opts.adapter.deployServer?.bind(opts.adapter);
  if (artifact && opts.server && !hostingKindTakes(opts.adapter.id, opts.server.kind, 'full'))
    return {
      ok: false,
      code: 'unsupported-target',
      message: 'That kind of site cannot take a site with a server, so nothing was published.'
    };
  if (artifact && !deployServer)
    return {
      ok: false,
      code: 'unsupported-target',
      message: 'This host cannot publish a site with a server from the app yet, so nothing was published.'
    };
  let token = opts.token;
  const renew = async (uploadToken: NonNullable<DeployBuiltOptions['uploadToken']>): Promise<HostingFailure | null> => {
    const fresh = await uploadToken();
    // Called off while it waited: that is what is said, whatever the renewal answered.
    if (opts.signal.aborted) return cancelled;
    if (!fresh.ok) return { ...fresh, message: redact(fresh.message) };
    // A token renewed now was issued after the files were searched, so it cannot be in them: it is kept out of what is said.
    token = fresh.token;
    // With every secret saved now, a refresh token the renewal rotated among them: none may be in what is said or kept.
    for (const v of [token, ...fresh.secrets])
      if (typeof v === 'string' && v.length >= MIN_SECRET_LENGTH && !values.includes(v)) values.push(v);
    return null;
  };
  if (opts.uploadToken) {
    const failed = await renew(opts.uploadToken);
    if (failed) return failed;
  }
  const digest = deployDigest(artifact ? { artifact } : { files }, opts.packaging ?? '');
  // Publishing a preview live (#3882): only the very website that was previewed.
  if (opts.expectDigest !== undefined && digest !== opts.expectDigest) return { ok: false, code: 'failed', message: PREVIEW_CHANGED };
  // Asked before anything is sent, with the token the upload would go with: on Netlify, before the deployment is made,
  // which counts even with no file to upload.
  const comparing = perf.span('hosting.unchanged');
  const upToDate = opts.unchanged && !opts.force ? await stillLive(opts, opts.unchanged, digest, token) : false;
  comparing({ upToDate });
  if (opts.signal.aborted) return cancelled;
  // To be sent: its pages are opened first, which can take as long as the upload's token was asked to last for.
  if (!upToDate && opts.checkPages) {
    const checked = await opts.checkPages();
    if (!checked.ok) return { ...checked, message: redact(checked.message) };
    if (opts.signal.aborted) return cancelled;
    // A secret saved since the files were listed (while the pages were opened, or found by a renewal): every file is
    // searched for it too, read as the upload would send it.
    const added = checked.secrets.filter((v) => typeof v === 'string' && v.length >= MIN_SECRET_LENGTH && !searched.has(v));
    if (added.length) {
      for (const v of added) if (!values.includes(v)) values.push(v);
      try {
        await searchedAgain(files, memo.inspector([...searched, ...added]), opts.signal);
      } catch (e) {
        if (opts.signal.aborted) return cancelled;
        return {
          ok: false,
          code: e instanceof DeployListError ? e.code : 'failed',
          message: redact(e instanceof DeployListError ? e.message : `The built website could not be read (${(e as Error).message}).`)
        };
      }
    }
    if (opts.uploadToken) {
      const failed = await renew(opts.uploadToken);
      if (failed) return failed;
    }
  }
  // Asked after any renewal, and after every wait whether it is sent or not, so the project, its target and its owner
  // are checked last, just before anything is sent: what is said of a target changed meanwhile is never said of it.
  const stop = await opts.beforeUpload?.();
  if (stop) return stop;
  if (opts.signal.aborted) return cancelled;
  if (upToDate) return { ok: true, upToDate: true, files: files.length, digest };
  // A full site's count is the adapter's to say: what it uploads is not the build's files one for one (Netlify zips the
  // server code into functions).
  if (artifact) opts.stage('upload');
  else opts.stage('upload', 0, files.length);
  let outcome: DeployOutcome;
  const request = {
    accountId: opts.accountId,
    siteId: opts.siteId,
    signal: opts.signal,
    ...(opts.force ? { force: true as const } : {}),
    ...(opts.preview ? { preview: true as const } : {}),
    ...(opts.beforeLive ? { beforeLive: opts.beforeLive } : {}),
    ...(opts.passwordGate ? { passwordGate: true as const } : {}),
    ...(opts.beforeRetry ? { beforeRetry: opts.beforeRetry } : {}),
    ...(opts.netlifyForms ? { netlifyForms: true as const } : {}),
    ...(opts.warn ? { warn: (message: string) => opts.warn!(redact(message)) } : {}),
    onProgress: (done: number, total: number) => {
      if (Number.isSafeInteger(done) && Number.isSafeInteger(total) && done >= 0 && done <= total) opts.stage('upload', done, total);
    }
  };
  const uploading = perf.span('hosting.upload');
  try {
    outcome =
      artifact && deployServer && opts.server
        ? await deployServer(token, { ...request, kind: opts.server.kind, artifact })
        : await opts.adapter.deployFiles(token, { ...request, files });
    uploading();
  } catch (e) {
    uploading({ failed: true });
    if (e instanceof HostingError) {
      if (e.code === 'cancelled') return cancelled;
      // The deployment that may have gone live, when the provider named one: Check what's live looks for it (#2656).
      if (e.code === 'outcome-unknown')
        return {
          ok: false,
          code: 'outcome-unknown',
          message: HOSTING_OUTCOME_UNKNOWN,
          ...(typeof e.deployId === 'string' && opaqueOk(e.deployId) && !holdsSecretValue(e.deployId, values)
            ? { deployId: e.deployId }
            : {})
        };
      return {
        ok: false,
        code: e.code,
        message: redact(e.message),
        ...(e.live ? { mayBeLive: true as const } : {}),
        ...(e instanceof HostingPermissionRequired ? { permission: e.need } : {})
      };
    }
    // Anything but the provider's definite answer leaves it open whether the deployment went live (provider.ts).
    return { ok: false, code: 'outcome-unknown', message: HOSTING_OUTCOME_UNKNOWN };
  }
  // What is kept and shown of the deployment is a public address and the provider's name for it, and never a secret.
  // A query or fragment (a signed preview address's) is no part of where the site is served.
  const url = siteAddress(outcome?.url);
  if (!outcome || !url || !opaqueOk(outcome.deployId) || holdsSecretValue(`${url}\n${outcome.deployId}`, values))
    return {
      ok: false,
      code: 'failed',
      mayBeLive: true,
      message: 'The host confirmed the deployment, but its reply could not be read. Check the site at the host.'
    };
  return { ok: true, outcome: { url, deployId: outcome.deployId }, files: files.length, digest };
}

/**
 * Whether the last publish to the target built the website `digest` names and the host still serves the deployment it
 * made, wholly (AdapterLiveDeployment.whole). Anything that leaves it unclear (no answer in time, a refusal) is no: the
 * website is sent.
 */
async function stillLive(
  opts: DeployBuiltOptions,
  unchanged: NonNullable<DeployBuiltOptions['unchanged']>,
  digest: string,
  token: string
): Promise<boolean> {
  const ask = opts.adapter.liveDeployment?.bind(opts.adapter);
  if (!ask) return false;
  const last = await unchanged.last().catch(() => null);
  if (!last || last.digest !== digest || opts.signal.aborted) return false;
  const signal = AbortSignal.any([opts.signal, AbortSignal.timeout(LIVE_LOOKUP_MS)]);
  // Settled by the signal whenever it ends, even during the adapter's own call: an answer that never comes is no answer.
  let stop = () => undefined as void;
  const stopped = new Promise<null>((resolve) => (stop = () => resolve(null)));
  signal.addEventListener('abort', stop, { once: true });
  try {
    const live = await Promise.race([
      Promise.resolve().then(() => ask(token, { accountId: opts.accountId, kind: unchanged.kind, siteId: opts.siteId }, signal)),
      stopped
    ]);
    return !signal.aborted && !!live && typeof live === 'object' && live.deployId === last.deployId && live.whole !== false;
  } catch {
    return false;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
