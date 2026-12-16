import { EventEmitter } from 'node:events';
import fs, { type FSWatcher } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

/** A watch of a folder and everything in it. It reports a failure it cannot carry on from as one `error` event. */
export interface FolderWatch extends EventEmitter {
  close(): void;
}

/** Told the event and the changed path relative to the folder; a null path may be about anything in it. */
export type FolderListener = (event: string, file: string | null) => void;

/**
 * Watch a folder and its subfolders. macOS and Windows watch a whole tree natively. Elsewhere (Linux) Node builds the
 * tree in JavaScript and throws some of its failures from inside its own event callbacks, where nothing can catch them
 * (issue 859), so the tree is built here instead, one plain watch per folder, with every failure handled.
 *
 * `tree` asks for the tree where the platform has its own (for its look at every file's metadata, which catches a file
 * rewritten in place that the native watch leaves silent), and `shared` has it told of changes by one native watch of the
 * whole tree instead of one watch per folder: on macOS each folder's watch is costly to close (#6517).
 *
 * Throws, like fs.watch, when the folder itself cannot be watched.
 */
export function watchTree(dir: string, listener: FolderListener, options: { tree?: boolean; shared?: boolean } = {}): FolderWatch {
  const tree = options.tree ?? !(process.platform === 'darwin' || process.platform === 'win32');
  return tree ? new TreeWatch(dir, listener, options.shared ?? false) : nativeWatch(dir, listener);
}

/**
 * The platform's own watch of the whole tree. Windows tells of the watched folder itself going by its full path, and
 * then again and again, many thousands of times a second, until the watch is closed: that is reported once, under an
 * empty name as the tree reports it, and ends the watch.
 */
function nativeWatch(dir: string, listener: FolderListener): FolderWatch {
  let ended = false;
  const watcher = fs.watch(dir, { recursive: true }, (event, file) => {
    if (ended) return;
    const name = file === null ? null : String(file);
    if (name === null || !isAbsolute(name)) return listener(event, name);
    ended = true;
    watcher.close();
    listener(event, '');
  });
  return watcher;
}

/** The path, or something on the way to it, is not there (any more): forgotten, not a failure. */
const isGone = (e: unknown) => {
  const code = errorCode(e);
  return code === 'ENOENT' || code === 'ENOTDIR';
};

const errorCode = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code ?? '';

/** Failures about a path rather than the system: below a folder that has since been replaced, they are about it. */
const PATH_CODES = new Set(['EACCES', 'EPERM', 'ELOOP']);

/** What a folder is, so one put in place of another under the same name is told apart from it. */
type Identity = Pick<fs.Stats, 'dev' | 'ino'>;
const identity = ({ dev, ino }: Identity): Identity => ({ dev, ino });
const sameIdentity = (a: Identity, b: Identity | undefined) => !!b && a.dev === b.dev && a.ino === b.ino;

// Keep the numeric fields only. A quiet poll can compare them without formatting thousands of
// timestamps and inode numbers, and without retaining a Stats object for every file.
type FolderStamp = Pick<fs.Stats, 'mtimeMs' | 'ctimeMs'>;
type FileStamp = FolderStamp & Identity & Pick<fs.Stats, 'size'>;
const sameTime = (a: FolderStamp, b: FolderStamp | undefined) => a.mtimeMs === b?.mtimeMs && a.ctimeMs === b.ctimeMs;

/** What a file is and when it last changed. Reuse the stamp while all five fields match. */
function fileStamp(stat: fs.Stats | null, previous?: FileStamp): FileStamp | null {
  if (!stat || stat.isDirectory()) return null;
  const { dev, ino, size, mtimeMs, ctimeMs } = stat;
  if (previous && sameIdentity(stat, previous) && size === previous.size && sameTime(stat, previous)) return previous;
  return { dev, ino, size, mtimeMs, ctimeMs };
}

/**
 * Changed after `since` (a time from Date.now()), so not as it was then. The clock gives whole milliseconds, rounded
 * down, and a file's stamp finer ones: only from the next whole millisecond is a stamp surely later. Where a file system
 * keeps whole seconds only, a change made just after `since` is stamped with the second it fell in, so anything stamped
 * in that second is taken as changed. (A change within a clock tick of `since` may be stamped just before it and is not
 * taken as changed: what was there before must not be reported as new.)
 */
const changedSince = (stat: fs.Stats, since: number) =>
  stat.ctimeMs % 1000 === 0 ? stat.ctimeMs >= Math.floor(since / 1000) * 1000 : stat.ctimeMs >= since + 1;

/** How long the tree rests between looks at every folder in it, counted from the end of the last look. */
const POLL_MS = 2000;

/** How many paths are looked at together: enough to keep the disk busy, few enough not to queue the whole tree at once. */
const STAT_LIMIT = 32;

/**
 * How many changes told by the watches may wait their turn one by one. Past it (a burst of thousands while a large
 * folder is read), a change is looked at as its whole folder read again, once per folder, so the queue stays as small as
 * the tree of watches itself.
 */
const PENDING_LIMIT = 1000;

/**
 * A path's own metadata (a link's, not what it leads to), or null when it is not there: also when a folder on the way
 * to it has been replaced by a link that leads round in a loop, so the path no longer reaches anything.
 */
function lstat(path: string): Promise<fs.Stats | null> {
  // There can be thousands of these in a quiet poll. Resolve a single promise from the
  // non-blocking stat callback, including the common case of a path that has just gone.
  return new Promise((resolve, reject) => {
    fs.lstat(path, (error, stat) => {
      if (!error) resolve(stat);
      else if (isGone(error) || error.code === 'ELOOP') resolve(null);
      else reject(error);
    });
  });
}

/**
 * `look` at every item, at most `STAT_LIMIT` at a time, with the answers in the items' order. It starts no more once
 * `stopped` says so or one has failed, and returns (or throws the first failure) only when every look begun has ended.
 */
async function lookAtAll<T, R>(items: readonly T[], look: (item: T) => Promise<R>, stopped: () => boolean): Promise<R[]> {
  // Most route folders have just a page and its data. They fit in a single batch, so each
  // look can supply its promise directly. Drain them all on failure as the workers below do.
  if (items.length <= STAT_LIMIT) {
    const reads: Promise<R>[] = [];
    try {
      for (const item of items) {
        if (stopped()) break;
        reads.push(look(item));
      }
      return await Promise.all(reads);
    } catch (error) {
      await Promise.allSettled(reads);
      throw error;
    }
  }
  const answers = new Array<R>(items.length);
  let next = 0;
  let failure = null as { error: unknown } | null;
  const worker = async () => {
    while (!failure && !stopped() && next < items.length) {
      const i = next++;
      try {
        answers[i] = await look(items[i]);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(STAT_LIMIT, items.length) }, worker));
  if (failure) throw failure.error;
  return answers;
}

/** A folder's watch as the tree holds it: its own platform watch, or a mark standing for its part of the shared one. */
type Handle = Pick<FSWatcher, 'close'>;

/** What a read of a folder reports: nothing (the first look), the subfolders new to the watch, or all it holds. */
type Report = 'quiet' | 'new' | 'all';

/**
 * One non-recursive watch per folder of the tree (or, shared, one native watch of it all telling each folder of its
 * changes as the folder's own watch would). A folder that appears is watched and read, and what is already in it
 * reported, since it may have filled before its watch began; one that goes is forgotten with everything below it. The
 * watched folder itself going is reported under an empty name, as Node reports it, and ends the watch. Symbolic links
 * are not followed, as the native watches of macOS and Windows do not follow them.
 * Anything else that goes wrong (no inotify watches left, a folder that cannot be read) closes the whole watch and is
 * reported once as its `error`: what it would miss from then on is not known.
 *
 * Only the watched folder itself is looked at before the watch is returned. The tree below it is read without holding
 * the event loop, one step at a time: what a folder's watch tells is reported at once, and the looking it calls for (and
 * every read of a folder, and each look of the poll) waits its turn in one queue, so no step ever sees another's half
 * done. Only closing touches the watch out of turn, so every step stops at its next look once the watch is closed.
 * A folder is watched only once its turn in that first read comes, so what changed in it after the watch began is
 * reported by its stamp: a file by its own, and a folder (standing for whatever went from it) by its. The first read
 * ends with a `ready` event: from then on every folder is watched.
 */
class TreeWatch extends EventEmitter implements FolderWatch {
  /** Every watched folder, by absolute path, with what the folder its watch was made for is. */
  private readonly folders = new Map<string, { watcher: Handle; id: Identity }>();
  /** Entries last read in each folder, so a quiet platform watch can be caught up by a scan. */
  private readonly entries = new Map<string, Set<string>>();
  /** File metadata last seen in each folder: an in-place edit need not change its parent directory's stamp. */
  private readonly files = new Map<string, Map<string, FileStamp>>();
  private readonly stamps = new Map<string, FolderStamp>();
  private readonly root: string;
  /**
   * Folders whose own watch said they were moved or removed, with that watch: watched afresh once the events read with
   * that are handled, unless a newer watch has been made for the folder meanwhile.
   */
  private readonly rearm = new Map<string, Handle>();
  /** What a folder's watch told that is queued to be looked at and not begun, with the watch that told it: once each. */
  private readonly pending = new Map<string, Handle>();
  /** The last step queued: the next one starts when it has finished. */
  private queue: Promise<void> = Promise.resolve();
  /** The wait before the next poll; while a poll runs there is none, so one never starts before the last has ended. */
  private pollTimer: NodeJS.Timeout | null = null;
  private polling = false;
  private closed = false;
  /** When the watch began: the first read of the tree, which reports nothing, still reports what changed after this. */
  private readonly started = Date.now();

  /**
   * With `shared`, the one platform watch of the whole tree that tells each folder of its changes (macOS), in place of
   * a watch per folder: there every folder's watch is a path in one stream the system keeps for the whole app, and
   * closing each one waits while that stream is made again for every path still in it, so closing a large tree folder
   * by folder holds the main process for most of a minute (#6517).
   */
  private shared: FSWatcher | null = null;

  constructor(
    dir: string,
    private readonly listener: FolderListener,
    shared = false
  ) {
    super();
    // The folder itself must be watchable: its failure is thrown to the caller, as fs.watch throws it. A link to a
    // folder is watched as the folder it leads to. This one folder is looked at here; everything below it is read later.
    this.root = fs.realpathSync(dir);
    const stat = fs.lstatSync(this.root);
    if (!stat.isDirectory()) throw Object.assign(new Error(`ENOTDIR: not a directory, watch '${dir}'`), { code: 'ENOTDIR', path: dir });
    if (shared) this.shared = this.watchShared();
    this.folders.set(this.root, { watcher: this.watchOne(this.root), id: identity(stat) });
    void this.enqueue(async () => {
      await this.scan(this.root, 'quiet');
      if (this.closed) return;
      this.pollLater();
      this.emit('ready');
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.rearm.clear();
    this.pending.clear();
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.shared?.close();
    this.shared = null;
    for (const { watcher } of this.folders.values()) watcher.close();
    this.folders.clear();
    this.entries.clear();
    this.files.clear();
    this.stamps.clear();
    this.emit('close');
  }

  /**
   * Run a step of the watch once every step queued before it has finished. Whatever it throws ends the watch as its
   * error, never reaching the event loop; the promise returned settles when the step is done, and never fails.
   */
  private enqueue(step: () => Promise<void> | void): Promise<void> {
    this.queue = this.queue
      .then(async () => {
        if (this.closed) return;
        try {
          await step();
        } catch (e) {
          this.fail(e);
        }
      })
      // A `close` listener that throws while the watch fails must not stop the steps after it.
      .catch(() => undefined);
    return this.queue;
  }

  private fail(e: unknown) {
    if (this.closed) return;
    // Told later, so a failure in the first scan reaches the error handler the caller adds once this returns.
    process.nextTick(() => {
      if (this.listenerCount('error')) this.emit('error', e);
    });
    this.close();
  }

  /**
   * The one watch of the whole tree, telling each watched folder what it tells of in it, as that folder's own watch
   * would. What it tells of in a folder not watched (yet) is left to the read of that folder, as a folder's own watch
   * not yet made would leave it.
   */
  private watchShared(): FSWatcher {
    const watcher = fs.watch(this.root, { recursive: true }, (event, file) => {
      if (this.closed || this.shared !== watcher) return;
      const name = file === null ? null : String(file);
      try {
        // A name outside the tree (Windows tells of the watched folder going by its full path) is about the folder itself.
        this.tell(name === null || isAbsolute(name) || name === '' ? this.root : join(this.root, name), event);
      } catch (e) {
        // The listener's failure ends the watch rather than reaching the event loop, as in onEvent.
        try {
          this.fail(e);
        } catch {
          // A `close` listener failing as the watch ends: the watch has ended all the same.
        }
      }
    });
    // As the watch of the folder itself failing: its going, when it has gone, and otherwise the end of the watch.
    watcher.on('error', (e) => {
      if (this.closed || this.shared !== watcher) return;
      void this.enqueue(async () => {
        if (await this.stillSame(this.root)) this.fail(e);
        else if (!this.closed) this.gone(this.root);
      });
    });
    return watcher;
  }

  /**
   * The shared watch told of a change at `path` (the root: something in the tree, not said what). It reaches the
   * folder it is in as that folder's own watch would tell of it. In a folder not watched yet (the first read has not
   * come to it, or it is new) the change itself is reported at once, as no folder's own watch could, and the watched
   * folder above it looks at the folder on the way to it.
   */
  private tell(path: string, event: string) {
    if (path === this.root) return this.onFolderEvent(this.root, event, null);
    let dir = dirname(path);
    let name = basename(path);
    while (dir !== this.root && !this.folders.has(dir)) {
      name = basename(dir);
      dir = dirname(dir);
    }
    if (dir !== dirname(path)) this.report(event, path);
    if (!this.closed) this.onFolderEvent(dir, event, name);
  }

  private onFolderEvent(dir: string, event: string, name: string | null) {
    const folder = this.folders.get(dir);
    if (!folder) return;
    const { watcher } = folder;
    this.onEvent(dir, watcher, () => !this.closed && this.folders.get(dir)?.watcher === watcher, event, name);
  }

  private watchOne(dir: string): Handle {
    // Under the shared watch a folder has no watch of its own: a mark of its own stands for it, told apart from the one
    // of a folder watched there before or after it.
    if (this.shared) return { close: () => undefined };
    // Only the watch now registered for the folder is listened to: one replaced or forgotten may still have events queued.
    const current = () => !this.closed && this.folders.get(dir)?.watcher === watcher;
    const watcher = fs.watch(dir, (event, name) => {
      if (current()) this.onEvent(dir, watcher, current, event, name === null ? null : String(name));
    });
    // A folder's own watch failing is its going, when it has gone, and otherwise the end of the watch.
    watcher.on('error', (e) => {
      if (!current()) return;
      void this.enqueue(async () => {
        if (!current()) return;
        if (await this.stillSame(dir)) this.fail(e);
        else if (!this.closed) this.gone(dir);
      });
    });
    return watcher;
  }

  /** A folder's watch told of a change: it is reported now, and what it calls for looked at in turn. */
  private onEvent(dir: string, watcher: Handle, current: () => boolean, event: string, name: string | null) {
    try {
      const told = Date.now();
      this.report(event, name === null ? (dir === this.root ? null : dir) : join(dir, name));
      // Too many waiting: the folder is read again instead, as for a change that does not say what changed. A folder's own
      // move is still looked at as itself, since its watch is made again for it.
      const look = this.pending.size >= PENDING_LIMIT && name !== basename(dir) ? null : name;
      // The same change told again before its looking-at has begun needs no second look.
      const key = JSON.stringify([dir, look === null ? '' : event, look]);
      if (this.closed || this.pending.get(key) === watcher) return;
      this.pending.set(key, watcher);
      void this.enqueue(async () => {
        if (this.pending.get(key) === watcher) this.pending.delete(key);
        if (current()) await this.settle(dir, event, look, told, look !== name);
      });
    } catch (e) {
      // The listener's failure, as any other step's, ends the watch rather than reaching the event loop.
      try {
        this.fail(e);
      } catch {
        // A `close` listener failing as the watch ends: the watch has ended all the same.
      }
    }
  }

  /** Bring the watch up to date with a change a folder's watch told of at `told`. */
  private async settle(dir: string, event: string, name: string | null, told: number, coarse = false) {
    try {
      if (name === null) {
        // Something in this folder changed, but not what: it is read again.
        await this.recheck(dir, false);
        // Looked at as its folder, the change told by name may be of a file gone again since, which a read of the folder
        // cannot tell of: the folder itself is, standing for whatever is in it.
        if (coarse) this.report(event, dir === this.root ? null : dir);
        return;
      }
      const path = join(dir, name);
      // The folder's watch now, before it is looked at: a new one made meanwhile need not be made again.
      const watcher = this.folders.get(dir)?.watcher;
      await this.recheck(path, false);
      const stat = await lstat(path);
      if (this.closed) return;
      const entries = this.entries.get(dir);
      // Gone since it was told of, perhaps after it was read: no poll would find it gone, so it is told of (again, when
      // what was told was its going). Had it only seemed gone, the folder is read again at the next poll.
      if (!stat) {
        this.report('rename', path);
        if (this.files.get(dir)?.has(name)) this.stamps.delete(dir);
      }
      if (this.closed) return;
      if (entries) {
        if (stat) entries.add(name);
        else entries.delete(name);
      }
      const files = this.files.get(dir);
      const stamp = fileStamp(stat, files?.get(name));
      if (files) {
        if (stamp) files.set(name, stamp);
        else files.delete(name);
      }
      // Changed again since it was told of, and perhaps read already: what is recorded now is that later change, which a
      // poll would take as nothing new, so it is told of too.
      if (stamp && stat && changedSince(stat, told)) this.report('change', path);
      // A watched folder's own change is told under its own name, as if about something in it: it is looked at too.
      if (name === basename(dir)) {
        await this.recheck(dir, false);
        // Moved or removed, it may be back already, even as a new folder given the old one's number: so its watch, which
        // may now be watching nothing, is made again.
        if (event === 'rename' && dir !== this.root && watcher) this.rearmSoon(dir, watcher);
      } else if (dir === this.root && !(await this.stillSame(dir)) && !this.closed) this.gone(dir);
    } catch (e) {
      await this.lost(dir, e);
    }
  }

  /** Look at every folder again once the tree has rested, then rest again: a look never starts before the last has ended. */
  private pollLater() {
    if (this.closed || this.pollTimer || this.polling) return;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      this.polling = true;
      void this.poll().finally(() => {
        this.polling = false;
        this.pollLater();
      });
    }, POLL_MS);
    this.pollTimer.unref?.();
  }

  /**
   * A generated site can have hundreds of sibling route folders with one file each. Read their metadata together
   * within STAT_LIMIT, giving queued watch events a turn between groups. Never group a folder with its descendants:
   * a missing or replaced folder must take its old watches with it before anything below it is looked at.
   */
  private async poll() {
    const dirs = [...this.folders.keys()];
    let next = 0;
    while (!this.closed && next < dirs.length) {
      await this.enqueue(async () => {
        const batch: string[] = [];
        const parent = dirname(dirs[next]);
        let paths = 0;
        while (next < dirs.length && dirname(dirs[next]) === parent) {
          const dir = dirs[next];
          // First one look at the folder, then one per file. A larger folder has the step to itself and
          // lookAtAll limits its file checks as usual.
          const cost = Math.max(1, this.files.get(dir)?.size ?? 0);
          if (batch.length && paths + cost > STAT_LIMIT) break;
          batch.push(dir);
          paths += cost;
          next++;
          if (dir === this.root) break;
        }
        await this.pollBatch(batch);
      });
    }
  }

  /**
   * Check a path error at once, while the folder might still be gone. Each sibling has its own subtree, so forgetting
   * one cannot affect another's reads. Keep any fatal error for its turn, even if an earlier read is still pending.
   * Report files in order as soon as we can. Only a rescan needs all the other slots back for its own STAT_LIMIT.
   */
  private async pollBatch(batch: string[]) {
    const reads = batch.map((dir) => this.pollOne(dir));
    let settled: Promise<unknown> | undefined;
    for (const [i, read] of reads.entries()) {
      const change = await read;
      if (this.closed) return;
      const dir = batch[i];
      if (!change || !this.folders.has(dir)) continue;
      if (typeof change === 'object') throw change.error;
      try {
        if (change === 'rescan') {
          await (settled ??= Promise.all(reads));
          await this.recheck(dir, false);
        } else change();
      } catch (e) {
        await this.lost(dir, e);
      }
    }
  }

  /** Read metadata without reporting anything until this folder's turn. */
  private async pollOne(dir: string) {
    try {
      const folder = this.folders.get(dir);
      if (!folder) return;
      const stat = await lstat(dir);
      if (this.closed) return;
      if (!stat) return () => this.gone(dir);
      if (!stat.isDirectory() || !sameIdentity(stat, folder.id) || !sameTime(stat, this.stamps.get(dir))) return 'rescan' as const;
      const files = this.files.get(dir);
      if (!files?.size) return;
      const names = [...files.keys()];
      const stampOf = (name: string) => lstat(join(dir, name)).then((stat) => fileStamp(stat, files.get(name)));
      const stamps = names.length === 1 ? [await stampOf(names[0])] : await lookAtAll(names, stampOf, () => this.closed);
      // Do not make a notification closure on every poll of an unchanged folder.
      if (names.every((name, i) => stamps[i] === files.get(name))) return;
      return () => {
        for (const [i, name] of names.entries()) {
          // A listener told of one may have closed the watch.
          if (this.closed || this.files.get(dir) !== files) return;
          const stamp = stamps[i];
          if (!files.has(name) || stamp === files.get(name)) continue;
          if (stamp) files.set(name, stamp);
          else {
            files.delete(name);
            // Read the folder again at the next poll: had the file only seemed gone for a moment, it is followed again.
            this.stamps.delete(dir);
          }
          this.report(stamp ? 'change' : 'rename', join(dir, name));
        }
      };
    } catch (error) {
      // A path failure needs attention even while an earlier sibling is still being read.
      // Save any fatal error for our turn, without two more promises for every quiet folder.
      return this.lost(dir, error).catch((error: unknown) => ({ error }));
    }
  }

  /** Watch a folder afresh once the events read with this one are handled, once however many asked for it. */
  private rearmSoon(dir: string, watcher: Handle) {
    if (this.closed) return;
    if (this.rearm.size === 0) setImmediate(() => void this.enqueue(() => this.rearmAll()));
    // The latest watch to ask: an earlier one has been replaced by it.
    this.rearm.set(dir, watcher);
  }

  private async rearmAll() {
    const dirs = [...this.rearm].sort(([a], [b]) => a.length - b.length);
    this.rearm.clear();
    // The tree may have been moved from under the watch meanwhile, with no event about the folder itself.
    if (!(await this.stillSame(this.root))) {
      if (!this.closed) this.gone(this.root);
      return;
    }
    const done: string[] = [];
    for (const [d, watcher] of dirs) {
      if (this.closed) return;
      // A folder made again is watched afresh with all it holds: what is below it needs nothing more. One watched afresh
      // since it asked (a folder put in its place, already read) is left as it is.
      if (this.folders.get(d)?.watcher !== watcher || done.some((p) => d.startsWith(p + sep))) continue;
      done.push(d);
      try {
        await this.recheck(d, true);
      } catch (e) {
        // As for an event: a failure below a folder that has since been replaced is that folder's going.
        if (this.closed || !PATH_CODES.has(errorCode(e)) || (await this.stillThere(dirname(d)))) throw e;
        this.forget(d);
      }
    }
  }

  /** Bring the watches for `path` up to date with what is there now: a new folder is watched, a gone one forgotten. */
  private async recheck(path: string, rearm: boolean) {
    if (this.closed) return;
    const stat = await lstat(path);
    if (this.closed) return;
    const known = this.folders.get(path);
    if (!stat?.isDirectory()) {
      if (known) this.gone(path);
      return;
    }
    if (sameIdentity(stat, known?.id) && !rearm) {
      // Read again: it may hold folders whose making was not told, or have become unreadable.
      return this.scan(path, 'new');
    }
    // A different folder in its place (or the root replaced): what was watched there is no longer it.
    if (known && path === this.root) return this.gone(path);
    if (known) this.forget(path);
    await this.add(path, identity(stat), 'all');
  }

  /** Watch a folder below the root, and the folders in it. */
  private async add(dir: string, id: Identity, report: Report) {
    // A listener may have closed the watch while it was told of this folder, and it is never watched twice.
    if (this.closed || this.folders.has(dir)) return;
    let watcher: Handle;
    try {
      watcher = this.watchOne(dir);
    } catch (e) {
      // Gone again already (or its path leads round a loop): its parent's watch tells of that, or failing that a read of
      // its parent at the next poll.
      if (!isGone(e) && errorCode(e) !== 'ELOOP') throw e;
      this.stamps.delete(dirname(dir));
      return;
    }
    // Registered before anything is awaited, so closing closes it.
    this.folders.set(dir, { watcher, id });
    // Its path may now lead through a link put in place of a folder above it: then that folder has gone, and with it
    // this one, whose watch would be of something outside the tree. Each folder up to the root is checked.
    const above: string[] = [];
    for (let d = dirname(dir); d !== this.root && d !== dirname(d); d = dirname(d)) above.push(d);
    above.push(this.root);
    // One that cannot be looked at (a link to a folder that cannot be searched, put in its place) is not the same.
    const same = await lookAtAll(
      above,
      (d) => this.stillThere(d),
      () => this.closed
    );
    if (this.closed) return;
    const moved = above.findLast((_, i) => !same[i]);
    // The root seen missing once is not taken as its going here (its own watch and the poll look at that): only this
    // folder is let go, and its parent read again at the next poll.
    if (moved === this.root) return this.forget(dir);
    if (moved !== undefined) return this.gone(moved);
    if (this.folders.get(dir)?.watcher !== watcher) return;
    await this.scan(dir, report);
  }

  /**
   * Watch the folders in `dir` not watched yet, reporting what is found as `report` says. A failure about a path, once
   * the folder is no longer the one watched (replaced meanwhile, by a link perhaps), is its going.
   */
  private async scan(dir: string, report: Report) {
    try {
      await this.read(dir, report);
    } catch (e) {
      await this.lost(dir, e);
    }
  }

  private async read(dir: string, report: Report) {
    const known = () => !this.closed && this.folders.has(dir);
    const same = (stat: fs.Stats | null) => !!stat?.isDirectory() && sameIdentity(stat, this.folders.get(dir)?.id);
    // Its stamp is taken before it is read, so a change made while it is read still differs from it at the next poll.
    const before = await lstat(dir);
    if (!known()) return;
    if (!same(before)) return this.gone(dir);
    let names: string[] | null;
    try {
      names = await fs.promises.readdir(dir);
    } catch (e) {
      if (!isGone(e)) throw e;
      names = null;
    }
    if (!known()) return;
    if (!names) return this.gone(dir);
    // Each entry is looked at by its own metadata (what the listing says an entry is may be of one replaced since).
    const stats = await lookAtAll(
      names,
      (name) => lstat(join(dir, name)),
      () => this.closed
    );
    if (!known()) return;
    // What was read is of the folder watched, not of one put in its place while it was read.
    const after = await lstat(dir);
    if (!known()) return;
    if (!same(after)) return this.gone(dir);
    this.stamps.set(dir, { mtimeMs: before!.mtimeMs, ctimeMs: before!.ctimeMs });
    // Changed after the watch began and before it was read: what went from it no watch can have told of.
    if (report === 'quiet' && changedSince(after!, this.started)) {
      this.report(dir === this.root ? 'change' : 'rename', dir === this.root ? null : dir);
      if (!known()) return;
    }
    const previous = this.entries.get(dir) ?? new Set<string>();
    const previousFiles = this.files.get(dir) ?? new Map<string, FileStamp>();
    const present = names.flatMap((name, i) => (stats[i] ? [{ name, stat: stats[i] }] : []));
    // Listed, then gone before it was looked at: told of, since what reads it may have found it in between.
    if (report !== 'quiet') {
      for (const [i, name] of names.entries()) {
        if (!known()) return;
        if (!stats[i] && (report === 'all' || !previous.has(name))) this.report('rename', join(dir, name));
      }
    }
    const current = new Set(present.map((entry) => entry.name));
    const currentFiles = new Map<string, FileStamp>();
    this.entries.set(dir, current);
    if (report === 'new') {
      for (const name of previous) {
        if (!known()) return;
        if (!current.has(name)) {
          const path = join(dir, name);
          this.report('rename', path);
          await this.recheck(path, false);
        }
      }
    }
    for (const { name, stat } of present) {
      if (!known()) return;
      const path = join(dir, name);
      if (!stat.isDirectory()) {
        // A file, or a link (to a folder or not), which is not followed.
        const stamp = fileStamp(stat, previousFiles.get(name))!;
        currentFiles.set(name, stamp);
        if (report === 'all' || (report === 'new' && !previous.has(name))) this.report('rename', path);
        else if (report === 'new' && previousFiles.get(name) !== stamp) this.report('change', path);
        else if (report === 'quiet' && changedSince(stat, this.started)) this.report('change', path);
        continue;
      }
      const watched = this.folders.get(path);
      if (sameIdentity(stat, watched?.id)) continue;
      // Another folder put in the place of one watched, whose own watch has not told of it (yet): watched in its place.
      if (watched) this.forget(path);
      if (report !== 'quiet' || watched) this.report('rename', path);
      await this.add(path, identity(stat), report === 'quiet' && !watched ? 'quiet' : 'all');
    }
    if (!known()) return;
    this.files.set(dir, currentFiles);
  }

  /** A watched folder is gone: everything below it is forgotten, and the root going ends the watch. */
  private gone(dir: string) {
    if (dir !== this.root) return this.forget(dir);
    this.report('rename', this.root);
    this.close();
  }

  /**
   * Stop watching a folder and everything below it. Its parent is read again at the next poll, whatever its stamp: the
   * folder may have been forgotten on a look that found it missing only for a moment.
   */
  private forget(path: string) {
    if (path !== this.root) this.stamps.delete(dirname(path));
    const below = path + sep;
    for (const [dir, { watcher }] of this.folders) {
      if (dir !== path && !dir.startsWith(below)) continue;
      watcher.close();
      this.folders.delete(dir);
      this.entries.delete(dir);
      this.files.delete(dir);
      this.stamps.delete(dir);
    }
  }

  /**
   * A step about `dir` failed. A failure about a path below a folder that is no longer the one watched (moved, replaced,
   * or no longer reachable) is that folder's going, not the watch's end; anything else is thrown on, to end the watch.
   * The watched folder itself goes only when it is seen gone or replaced: one that cannot be reached (a folder above it
   * no longer searchable) ends the watch with that failure, as its going would tell the caller it was deleted.
   */
  private async lost(dir: string, e: unknown) {
    if (this.closed) return;
    if (!PATH_CODES.has(errorCode(e))) throw e;
    if (await (dir === this.root ? this.stillSame(dir) : this.stillThere(dir))) throw e;
    if (!this.closed) this.gone(dir);
  }

  /** The folder watched at `dir` is still the one there. */
  private async stillSame(dir: string) {
    const stat = await lstat(dir);
    return !!stat?.isDirectory() && sameIdentity(stat, this.folders.get(dir)?.id);
  }

  /**
   * As `stillSame`, deciding whether a failure about a path is that folder's going: one that cannot even be reached (a
   * folder on the way to it replaced by a link to one that cannot be searched) is not the one watched. One that can be
   * reached but not read is still there, and its failure is the watch's.
   */
  private async stillThere(dir: string) {
    try {
      return await this.stillSame(dir);
    } catch (e) {
      if (PATH_CODES.has(errorCode(e))) return false;
      throw e;
    }
  }

  private report(event: string, path: string | null) {
    if (this.closed) return;
    this.listener(event, path === null ? null : relative(this.root, path));
  }
}
