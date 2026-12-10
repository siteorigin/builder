/**
 * The main process's side of the import reader: each read runs in a utility process of its own, which is ended as
 * soon as it answers, fails, or stops making progress, so a damaged or hostile file can never hold the editor up. A
 * read that keeps reporting progress may take as long as it needs (#3691): a backup of a large site takes minutes. A
 * read the author cancels (its `signal`) or the project no longer wants (it closed, the app is quitting, `stop()`) is
 * ended too, its process with it.
 */
import { basename } from 'node:path';
import { POST_READ_PHASES, type PostReadProgress } from '@shared/api';
import type { RichPages } from '@shared/richtext';
import {
  BackupLocked,
  MAX_NETWORK_SITES,
  type DumpNetwork,
  type KnownPosts,
  type NetworkRead,
  type SourceKind,
  type SourcePost,
  type StaticSiteFrom,
  type WordPressBackup,
  type WordPressDump,
  type ZipExport
} from './source';
import { isDumpNetwork, isOfferedSites } from './network';
import type { SiteKeeping, WordPressRead } from './wxr';

export interface ReadRequest {
  id: number;
  kind: SourceKind;
  path: string;
  /** The project's pages, so a link to one of them stays one. */
  pages: RichPages;
  /** The posts imported before, so a link to one the export leaves out goes to its entry. */
  known?: KnownPosts;
  /** Read a WordPress export's ordinary pages too (#1847): an import into Posts brings them. */
  withPages?: boolean;
  /** `path` is a WordPress database dump rather than an export (#3701): with a site, the one chosen of a network's (#4438). */
  dump?: WordPressDump;
  /** The WordPress post types read as posts (#2132); the reader's default without. */
  postTypes?: string[];
  /** A WordPress review's site, kept by its first read or converted again from what it kept (#3699). */
  keeping?: SiteKeeping;
  /** A WordPress export packed in ZIP file `path` with its uploads (#3702): the member that is the export. */
  zip?: ZipExport;
  /** `path` is a backup of the whole WordPress site (#3704), as Import recognised it, rather than its export. */
  backup?: WordPressBackup;
  /** Report what the read cost (asked only while performance marks are on). */
  stats?: boolean;
  /** The password the author gave for a backup protected by one (#3709): only ever used by the read, never said back. */
  password?: string;
  /** A published web page (#5395), fetched by the main process: its HTML, and where it was fetched from. `path` is its address. */
  page?: WebPageRead;
  /** A plain static website extracted from a ZIP file into folder `path` (#5391): what it is known and named by. */
  site?: StaticSiteFrom;
}

/**
 * A published web page as the import reader is given it (#5395): its HTML, its address after any redirect, and the text
 * of the stylesheets it links to that could be fetched, by their addresses.
 */
export interface WebPageRead {
  url: string;
  html: string;
  styles?: Record<string, string>;
}
/** What one read cost in the reader, reported after its answer when it was asked for (`stats`). */
export interface ReadStats {
  /** From the request arriving to the answer sent. */
  ms: number;
  /** The reader process's peak resident memory once its answer was sent (the copy sending it made included), in bytes. */
  peakRss: number;
}
/**
 * How far a read has got, as the reader reports it while it works (#3691). A report that moves on (a later step begun, or
 * more of one done) also says the reader is still making progress: one that has not moved on for longer than the
 * client's `idleMs` is ended.
 */
export type ReadProgress = PostReadProgress;
const PHASES: ReadonlySet<string> = new Set<string>(POST_READ_PHASES);
const stepOf = (p: ReadProgress) => POST_READ_PHASES.indexOf(p.phase);
/** Whether `p` moves on from `last`: a later step, or more of the same one. Going back to a step is never moving on. */
export const movesOn = (p: ReadProgress, last: ReadProgress | null) =>
  !last || stepOf(p) > stepOf(last) || (p.phase === last.phase && p.done > last.done);
const count = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
/** A report as the reader may send it, or null for anything else. */
function progressOf(p: unknown): ReadProgress | null {
  if (!p || typeof p !== 'object') return null;
  const { phase, done, total } = p as Record<string, unknown>;
  if (typeof phase !== 'string' || !PHASES.has(phase) || !count(done)) return null;
  const known = count(total) && total > 0;
  return { phase: phase as ReadProgress['phase'], done: known ? Math.min(done, total) : done, ...(known ? { total } : {}) };
}
/**
 * The reader's messages for a read: its progress and its posts in batches as they are read, then its answer (holding
 * the posts read after the last batch), and, when asked for, what the read cost.
 */
export type ReadReply =
  | { id: number; progress: ReadProgress }
  | { id: number; posts: SourcePost[] }
  | { id: number; ok: true; source: WordPressRead }
  | { id: number; ok: true; sites: NetworkRead['sites']; dump?: DumpNetwork }
  // `locked`: a backup protected by a password, read with none or the wrong one (#3709).
  | { id: number; ok: false; error: string; locked?: 'required' | 'incorrect' }
  | { id: number; stats: ReadStats };
/** How long a reader that answered is left for the report of what its read cost, when one was asked for. */
const STATS_WAIT_MS = 1000;
/** How long a reader may go without moving on (progress, posts or its answer) before its read is ended as stuck. */
export const READ_IDLE_MS = 60_000;

/** The most often the reader reports progress within one step: a new step is said at once. */
export const PROGRESS_EVERY_MS = 250;

/**
 * The reader's side: `send` told of a read's progress at most every `everyMs` within a step, and at once for a step
 * begun, so a reader that reports from a tight loop costs nothing much (#3691). A report that does not move on is
 * never sent.
 */
export function throttledProgress(
  send: (progress: ReadProgress) => void,
  now: () => number = () => performance.now(),
  everyMs = PROGRESS_EVERY_MS
): (progress: ReadProgress) => void {
  let last: ReadProgress | null = null;
  let at = 0;
  return (p) => {
    if (!movesOn(p, last)) return;
    if (last && p.phase === last.phase && now() - at < everyMs) return;
    last = p;
    at = now();
    send(p);
  };
}

/** A read ended because the author cancelled it or the project no longer wants it, not because of the source. */
export class ReadStopped extends Error {}

/** What a read reports as it goes, and what cancels it. */
export interface ReadOptions {
  /** Each progress report, in order, until the read settles. */
  onProgress?: (progress: ReadProgress) => void;
  /** Aborted: the read ends at once, rejecting with ReadStopped, and its reader process is ended. */
  signal?: AbortSignal;
  /** A WordPress review's site, kept by its first read or converted again from what it kept (#3699). */
  keeping?: SiteKeeping;
  /** A WordPress export packed in ZIP file `path` with its uploads (#3702). */
  zip?: ZipExport;
  /** The WordPress site is a database dump rather than an export (#3701): with a site, the one chosen of a network's (#4438). */
  dump?: WordPressDump;
  /** `path` is a backup of the whole WordPress site (#3704), as Import recognised it. */
  backup?: WordPressBackup;
  /** The password given for a backup protected by one (#3709). Without it, or with the wrong one, the read rejects with a BackupLocked. */
  password?: string;
  /** A published web page's HTML and address (#5395), read in place of a file. */
  page?: WebPageRead;
  /** A plain static website in folder `path` that was extracted from a ZIP file for its review (#5391): that ZIP file's. */
  site?: StaticSiteFrom;
}

/** The reader process as the client uses it: Electron's UtilityProcess, or a stand-in in tests. */
export interface ReaderHandle {
  postMessage(message: ReadRequest): void;
  on(event: 'message', listener: (message: ReadReply) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  on(event: 'error' | 'spawn', listener: () => void): unknown;
  kill(): boolean;
}

export interface SourceReader {
  /**
   * The posts in `path`, and with `withPages` a WordPress export's pages. With `opts.keeping`, a WordPress review's site
   * is kept, or converted again from what was kept (#3699). A backup of a WordPress network with no site chosen gives its
   * sites instead (#3710). Rejects with a reason the author can read.
   */
  read(
    kind: SourceKind,
    path: string,
    pages: RichPages,
    known?: KnownPosts,
    withPages?: boolean,
    postTypes?: string[],
    opts?: ReadOptions
  ): Promise<WordPressRead | NetworkRead>;
  /** End every read in progress; each rejects with ReadStopped. */
  stop(): void;
}

export function createSourceReader(
  spawn: () => ReaderHandle,
  opts: { idleMs?: number; onStats?: (stats: ReadStats) => void } = {}
): SourceReader {
  const idleMs = opts.idleMs ?? READ_IDLE_MS;
  const live = new Map<ReaderHandle, () => void>();
  let ids = 0;
  const end = (w: ReaderHandle) => {
    live.delete(w);
    try {
      // A process that has not started yet cannot be ended; end it as soon as it starts.
      if (!w.kill()) w.on('spawn', () => w.kill());
    } catch {
      // Already gone.
    }
  };
  return {
    read(kind, path, pages, known, withPages, postTypes, { onProgress, signal, keeping, zip, dump, backup, password, page, site } = {}) {
      // A website extracted from a ZIP file is named by that file, never the folder it was extracted into (#5391).
      const name = site?.name ?? basename(path);
      return new Promise<WordPressRead | NetworkRead>((resolve, reject) => {
        if (signal?.aborted) return reject(new ReadStopped('The import was stopped.'));
        const id = ++ids;
        let w: ReaderHandle;
        try {
          w = spawn();
        } catch {
          reject(new Error(`${name} could not be read: the reader did not start.`));
          return;
        }
        let done = false;
        // The posts sent so far, in order: the answer is whole only with them.
        const received: SourcePost[] = [];
        // A reader that answered, left until it says what the read cost (asked only while marks are on).
        let lingering: ReturnType<typeof setTimeout> | undefined;
        const finish = (settle: () => void, linger = false) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', cancel);
          received.length = 0;
          if (linger) {
            live.delete(w);
            lingering = setTimeout(() => {
              lingering = undefined;
              end(w);
            }, STATS_WAIT_MS);
          } else end(w);
          settle();
        };
        const fail = (why: string) => finish(() => reject(new Error(why)));
        const cancel = () => finish(() => reject(new ReadStopped('The import was stopped.')));
        // Ended only once the reader has not moved on for `idleMs`: each step forward starts the wait again. The same
        // report said again, or an earlier step, is not a step on, so a reader stuck in a loop that keeps saying either
        // is still ended.
        const stuck = () =>
          fail(
            `${name} stopped being read: the reader made no progress for ${Math.round(idleMs / 1000)} seconds, so it was ended. The file may be damaged.`
          );
        let timer = setTimeout(stuck, idleMs);
        const alive = () => {
          clearTimeout(timer);
          timer = setTimeout(stuck, idleMs);
        };
        let last: ReadProgress | null = null;
        live.set(w, cancel);
        signal?.addEventListener('abort', cancel, { once: true });
        w.on('message', (m) => {
          if (!m || m.id !== id) return;
          if ('progress' in m) {
            if (done) return;
            const p = progressOf(m.progress);
            if (!p || !movesOn(p, last)) return;
            last = p;
            alive();
            onProgress?.(p);
          } else if ('stats' in m) {
            if (lingering === undefined) return;
            clearTimeout(lingering);
            lingering = undefined;
            end(w);
            opts.onStats?.(m.stats);
          } else if ('posts' in m) {
            if (done) return;
            if (!Array.isArray(m.posts)) return fail(`${name} could not be read.`);
            if (m.posts.length) alive();
            for (const p of m.posts) received.push(p);
          } else if (
            m.ok &&
            'source' in m &&
            m.source &&
            Array.isArray(m.source.posts) &&
            Array.isArray(m.source.media) &&
            // A network's sites come only as their own answer, checked below.
            !('sites' in m.source)
          ) {
            const source = received.length ? { ...m.source, posts: [...received, ...m.source.posts] } : m.source;
            finish(() => resolve(source), !!opts.onStats);
          } else if (
            m.ok &&
            'sites' in m &&
            !received.length &&
            !(keeping && 'from' in keeping) &&
            ((backup && !backup.site && m.dump === undefined) || (!backup && dump === true && isDumpNetwork(m.dump))) &&
            isOfferedSites(m.sites, MAX_NETWORK_SITES)
          ) {
            // A network's sites (#3710), only from a backup, or a network's dump (#4438), read with none chosen, and only
            // as a list the main process takes.
            const sites = m.sites.map(({ id, name, address, main }) => ({ id, name, address, ...(main ? { main } : {}) }));
            const network = m.dump ? { dump: { base: m.dump.base, schema: m.dump.schema, stamp: m.dump.stamp } } : {};
            finish(() => resolve({ sites, ...network }), !!opts.onStats);
          } else if (!m.ok && (m.locked === 'required' || m.locked === 'incorrect'))
            finish(() => reject(new BackupLocked(m.locked === 'incorrect')));
          else fail(m.ok ? `${name} could not be read.` : m.error);
        });
        w.on('exit', () => fail(`${name} could not be read: the reader stopped. It may be damaged, or larger than an import can read.`));
        w.on('error', () => fail(`${name} could not be read: the reader stopped.`));
        try {
          w.postMessage({
            id,
            kind,
            path,
            pages,
            ...(known ? { known } : {}),
            ...(withPages ? { withPages: true } : {}),
            ...(postTypes ? { postTypes } : {}),
            ...(keeping ? { keeping } : {}),
            ...(zip ? { zip } : {}),
            ...(dump ? { dump } : {}),
            ...(backup ? { backup } : {}),
            ...(password !== undefined && backup ? { password } : {}),
            ...(page && kind === 'web-page' ? { page } : {}),
            ...(site && kind === 'static-site' ? { site } : {}),
            ...(opts.onStats ? { stats: true } : {})
          });
        } catch {
          fail(`${name} could not be read: the reader did not start.`);
        }
      });
    },
    stop() {
      for (const cancel of [...live.values()]) cancel();
    }
  };
}
