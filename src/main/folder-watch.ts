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
 * Throws, like fs.watch, when the folder itself cannot be watched.
 */
export function watchTree(dir: string, listener: FolderListener, options: { tree?: boolean } = {}): FolderWatch {
  const tree = options.tree ?? !(process.platform === 'darwin' || process.platform === 'win32');
  return tree ? new TreeWatch(dir, listener) : nativeWatch(dir, listener);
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
const identity = (stat: fs.Stats) => `${stat.dev}:${stat.ino}`;

/** When a folder's list of entries last changed: unchanged, only its files' own metadata need looking at. */
const folderStamp = (stat: fs.Stats) => `${stat.mtimeMs}:${stat.ctimeMs}`;

/** What a file is and when it last changed; null for a folder, which is no file to watch. */
const fileStamp = (stat: fs.Stats | null) =>
  !stat || stat.isDirectory() ? null : `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;

/**
 * Changed at or after `since`, so not there yet when the watch began. Where a file system keeps whole seconds only, a
 * change made just after `since` is stamped with the second it fell in: anything stamped in that second is taken as
 * changed. (A change within a clock tick of `since` may be stamped just before it, and goes unreported: what was there
 * when the watch began must not be reported as new.)
 */
const changedSince = (stat: fs.Stats, since: number) =>
  stat.ctimeMs % 1000 === 0 ? stat.ctimeMs >= Math.floor(since / 1000) * 1000 : stat.ctimeMs >= since;

/** How long the tree rests between looks at every folder in it, counted from the end of the last look. */
const POLL_MS = 2000;

/** How many paths are looked at together: enough to keep the disk busy, few enough not to queue the whole tree at once. */
const STAT_LIMIT = 32;

/**
 * How many changes told by the watches may wait their turn one by one. Past it (a burst of thousands while a large
 * folder is read), a change is looked at as its whole folder read again, once per folder, so the queue stays small.
 */
const PENDING_LIMIT = 1000;

/** A path's own metadata (a link's, not what it leads to), or null when it is not there. */
async function lstat(path: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.lstat(path);
  } catch (e) {
    if (isGone(e)) return null;
    throw e;
  }
}

/** `look` at every item, at most `STAT_LIMIT` at a time, with the answers in the items' order. One failure fails it. */
async function lookAtAll<T, R>(items: readonly T[], look: (item: T) => Promise<R>): Promise<R[]> {
  const answers = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        answers[i] = await look(items[i]);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(STAT_LIMIT, items.length) }, worker));
  return answers;
}

/** What a read of a folder reports: nothing (the first look), the subfolders new to the watch, or all it holds. */
type Report = 'quiet' | 'new' | 'all';

type Entry = { name: string; isDirectory(): boolean };

/**
 * One non-recursive watch per folder of the tree. A folder that appears is watched and read, and what is already in it
 * reported, since it may have filled before its watch began; one that goes is forgotten with everything below it. The
 * watched folder itself going is reported under an empty name, as Node reports it, and ends the watch. Symbolic links
 * are not followed, as the native watches of macOS and Windows do not follow them.
 * Anything else that goes wrong (no inotify watches left, a folder that cannot be read) closes the whole watch and is
 * reported once as its `error`: what it would miss from then on is not known.
 *
 * Only the watched folder itself is looked at before the watch is returned. The tree below it is read off the main
 * thread's way, one step at a time: what a folder's watch tells is reported at once, and the looking it calls for (and
 * every read of a folder, and each look of the poll) waits its turn in one queue, so no step ever sees another's half
 * done. Only closing touches the watch out of turn, so every step stops at its next look once the watch is closed.
 * A folder is watched only once its turn in that first read comes, so what changed in it after the watch began and
 * before then is reported by its stamp: a file by its own, and a folder (standing for whatever went from it) by its.
 */
class TreeWatch extends EventEmitter implements FolderWatch {
  /** Every watched folder, by absolute path, with what the folder its watch was made for is. */
  private readonly folders = new Map<string, { watcher: FSWatcher; id: string }>();
  /** Entries last read in each folder, so a quiet platform watch can be caught up by a scan. */
  private readonly entries = new Map<string, Set<string>>();
  /** File metadata last seen in each folder: an in-place edit need not change its parent directory's stamp. */
  private readonly files = new Map<string, Map<string, string>>();
  private readonly stamps = new Map<string, string>();
  private readonly root: string;
  /** Folders whose own watch said they were moved or removed: watched afresh once the events read with that are handled. */
  private readonly rearm = new Set<string>();
  /** What a folder's watch told that is queued to be looked at and not begun, with the watch that told it: once each. */
  private readonly pending = new Map<string, FSWatcher>();
  /** The last step queued: the next one starts when it has finished. */
  private queue: Promise<void> = Promise.resolve();
  /** The wait before the next poll, and the poll itself while it runs: one at a time, never two. */
  private pollTimer: NodeJS.Timeout | null = null;
  private polling = false;
  private closed = false;
  /**
   * When the watch began: the first read of the tree, which reports nothing, still reports what changed after this. The
   * clock gives whole milliseconds, rounded down, and a file's stamp finer ones: the next whole one is when it began.
   */
  private readonly started = Date.now() + 1;

  constructor(
    dir: string,
    private readonly listener: FolderListener
  ) {
    super();
    // The folder itself must be watchable: its failure is thrown to the caller, as fs.watch throws it. A link to a
    // folder is watched as the folder it leads to. This one folder is looked at here; everything below it is read later.
    this.root = fs.realpathSync(dir);
    const stat = fs.lstatSync(this.root);
    if (!stat.isDirectory()) throw Object.assign(new Error(`ENOTDIR: not a directory, watch '${dir}'`), { code: 'ENOTDIR', path: dir });
    this.folders.set(this.root, { watcher: this.watchOne(this.root), id: identity(stat) });
    void this.enqueue(async () => {
      await this.scan(this.root, 'quiet');
      this.pollLater();
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.rearm.clear();
    this.pending.clear();
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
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
    const run = this.queue.then(async () => {
      if (this.closed) return;
      try {
        await step();
      } catch (e) {
        this.fail(e);
      }
    });
    this.queue = run;
    return run;
  }

  private fail(e: unknown) {
    if (this.closed) return;
    // Told later, so a failure in the first scan reaches the error handler the caller adds once this returns.
    process.nextTick(() => {
      if (this.listenerCount('error')) this.emit('error', e);
    });
    this.close();
  }

  private watchOne(dir: string): FSWatcher {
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
  private onEvent(dir: string, watcher: FSWatcher, current: () => boolean, event: string, name: string | null) {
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
      if (current()) await this.settle(dir, event, look);
    });
  }

  /** Bring the watch up to date with a change a folder's watch told of. */
  private async settle(dir: string, event: string, name: string | null) {
    try {
      if (name === null) {
        // Something in this folder changed, but not what: it is read again.
        await this.recheck(dir, false);
        return;
      }
      const path = join(dir, name);
      await this.recheck(path, false);
      const stat = await lstat(path);
      if (this.closed) return;
      const entries = this.entries.get(dir);
      if (entries) {
        if (stat) entries.add(name);
        else entries.delete(name);
      }
      const files = this.files.get(dir);
      if (files) {
        const stamp = fileStamp(stat);
        if (stamp) files.set(name, stamp);
        else files.delete(name);
      }
      // A watched folder's own change is told under its own name, as if about something in it: it is looked at too.
      if (name === basename(dir)) {
        await this.recheck(dir, false);
        // Moved or removed, it may be back already, even as a new folder given the old one's number: so its watch, which
        // may now be watching nothing, is made again.
        if (event === 'rename' && dir !== this.root) this.rearmSoon(dir);
      } else if (dir === this.root && !(await this.stillSame(dir)) && !this.closed) this.gone(dir);
    } catch (e) {
      // A failure below a folder that is no longer the one watched (moved, replaced) is its going, not the watch's end.
      if (this.closed || !PATH_CODES.has(errorCode(e)) || (await this.stillSame(dir))) throw e;
      if (!this.closed) this.gone(dir);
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
   * Directory entry changes can be missed by an otherwise live fs.watch. Stat first so a quiet tree costs little. Each
   * folder is its own step, so what the watches tell meanwhile is looked at between them rather than after them all.
   */
  private async poll() {
    for (const dir of [...this.folders.keys()]) {
      if (this.closed) return;
      await this.enqueue(() => this.pollFolder(dir));
    }
  }

  private async pollFolder(dir: string) {
    if (!this.folders.has(dir)) return;
    const stat = await lstat(dir);
    if (this.closed || !this.folders.has(dir)) return;
    if (!stat) return this.gone(dir);
    if (!stat.isDirectory() || identity(stat) !== this.folders.get(dir)?.id) return this.recheck(dir, false);
    if (this.stamps.get(dir) !== folderStamp(stat)) return this.recheck(dir, false);
    await this.pollFiles(dir);
  }

  private async pollFiles(dir: string) {
    const files = this.files.get(dir);
    if (!files?.size) return;
    const names = [...files.keys()];
    const stamps = await lookAtAll(names, async (name) => fileStamp(await lstat(join(dir, name))));
    for (const [i, name] of names.entries()) {
      // A listener told of one may have closed the watch.
      if (this.closed || this.files.get(dir) !== files) return;
      const stamp = stamps[i];
      if (!files.has(name) || stamp === files.get(name)) continue;
      if (stamp) files.set(name, stamp);
      else files.delete(name);
      this.report(stamp ? 'change' : 'rename', join(dir, name));
    }
  }

  /** Watch a folder afresh once the events read with this one are handled, once however many asked for it. */
  private rearmSoon(dir: string) {
    if (this.closed) return;
    if (this.rearm.size === 0) setImmediate(() => void this.enqueue(() => this.rearmAll()));
    this.rearm.add(dir);
  }

  private async rearmAll() {
    const dirs = [...this.rearm].sort((a, b) => a.length - b.length);
    this.rearm.clear();
    // The tree may have been moved from under the watch meanwhile, with no event about the folder itself.
    if (!(await this.stillSame(this.root))) {
      if (!this.closed) this.gone(this.root);
      return;
    }
    const done: string[] = [];
    for (const d of dirs) {
      if (this.closed) return;
      // A folder made again is watched afresh with all it holds: what is below it needs nothing more.
      if (!this.folders.has(d) || done.some((p) => d.startsWith(p + sep))) continue;
      done.push(d);
      try {
        await this.recheck(d, true);
      } catch (e) {
        // As for an event: a failure below a folder that has since been replaced is that folder's going.
        if (this.closed || !PATH_CODES.has(errorCode(e)) || (await this.stillSame(dirname(d)))) throw e;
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
    if (known?.id === identity(stat) && !rearm) {
      // Read again: it may hold folders whose making was not told, or have become unreadable.
      return this.scan(path, 'new');
    }
    // A different folder in its place (or the root replaced): what was watched there is no longer it.
    if (known && path === this.root) return this.gone(path);
    if (known) this.forget(path);
    await this.add(path, identity(stat), 'all');
  }

  /** Watch a folder below the root, and the folders in it. */
  private async add(dir: string, id: string, report: Report) {
    // A listener may have closed the watch while it was told of this folder, and it is never watched twice.
    if (this.closed || this.folders.has(dir)) return;
    let watcher: FSWatcher;
    try {
      watcher = this.watchOne(dir);
    } catch (e) {
      // Gone again already: its parent's watch tells of that, and its parent is read again at the next poll in case not.
      if (!isGone(e)) throw e;
      this.stamps.delete(dirname(dir));
      return;
    }
    this.folders.set(dir, { watcher, id });
    await this.scan(dir, report);
  }

  /** Watch the folders in `dir` not watched yet, reporting what is found as `report` says. */
  private async scan(dir: string, report: Report) {
    // Its stamp is taken before it is read, so a change made while it is read still differs from it at the next poll.
    const before = await lstat(dir);
    if (this.closed || !this.folders.has(dir)) return;
    if (!before?.isDirectory() || identity(before) !== this.folders.get(dir)?.id) return this.gone(dir);
    const entries = await this.list(dir);
    if (this.closed || !this.folders.has(dir)) return;
    if (!entries) return this.gone(dir);
    const stats = await lookAtAll(entries, (entry) => lstat(join(dir, entry.name)));
    if (this.closed || !this.folders.has(dir)) return;
    // What was read is of the folder watched, not of one put in its place while it was read.
    if (!(await this.stillSame(dir))) return this.closed ? undefined : this.gone(dir);
    if (this.closed || !this.folders.has(dir)) return;
    this.stamps.set(dir, folderStamp(before));
    const previous = this.entries.get(dir) ?? new Set<string>();
    const previousFiles = this.files.get(dir) ?? new Map<string, string>();
    const current = new Set(entries.map((entry) => entry.name));
    const currentFiles = new Map<string, string>();
    this.entries.set(dir, current);
    if (report === 'new') {
      for (const name of previous) {
        if (this.closed) return;
        if (!current.has(name)) {
          const path = join(dir, name);
          this.report('rename', path);
          await this.recheck(path, false);
        }
      }
    }
    for (const [i, entry] of entries.entries()) {
      if (this.closed || !this.folders.has(dir)) return;
      const path = join(dir, entry.name);
      const stat = stats[i];
      if (!entry.isDirectory()) {
        const stamp = fileStamp(stat);
        if (stamp) currentFiles.set(entry.name, stamp);
        if (report === 'all' || (report === 'new' && !previous.has(entry.name))) this.report('rename', path);
        else if (report === 'new' && stamp && previousFiles.get(entry.name) !== stamp) this.report('change', path);
        else if (report === 'quiet' && stat && changedSince(stat, this.started)) this.report('change', path);
        continue;
      }
      // Not a folder (any more), or a link to one, which is not followed.
      if (!stat?.isDirectory()) continue;
      const known = this.folders.get(path);
      if (known?.id === identity(stat)) continue;
      // Another folder put in the place of one watched, whose own watch has not told of it (yet): watched in its place.
      if (known) this.forget(path);
      if (report !== 'quiet' || known || changedSince(stat, this.started)) this.report('rename', path);
      await this.add(path, identity(stat), report === 'quiet' && !known ? 'quiet' : 'all');
    }
    if (this.closed || !this.folders.has(dir)) return;
    this.files.set(dir, currentFiles);
  }

  /** What a watched folder holds, or null once it is no longer the folder watched. */
  private async list(dir: string): Promise<Entry[] | null> {
    try {
      return await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (!isGone(e)) throw e;
    }
    // Where the file system does not say what each entry is, Node looks, and fails when one just went: so the folder
    // itself is looked at, and if it is still there its names are read and each looked at here, one gone just skipped.
    if (this.closed || !(await this.stillSame(dir))) return null;
    let names: string[];
    try {
      names = await fs.promises.readdir(dir);
    } catch (e) {
      if (!isGone(e) || (await this.stillSame(dir))) throw e;
      return null;
    }
    const stats = await lookAtAll(names, (name) => lstat(join(dir, name)));
    const entries: Entry[] = [];
    for (const [i, name] of names.entries()) {
      const folder = stats[i]?.isDirectory();
      if (folder !== undefined) entries.push({ name, isDirectory: () => folder });
    }
    // Each was looked at by its path: had the folder been swapped meanwhile, they may be of another one.
    return (await this.stillSame(dir)) ? entries : null;
  }

  /** A watched folder is gone: everything below it is forgotten, and the root going ends the watch. */
  private gone(dir: string) {
    if (dir !== this.root) return this.forget(dir);
    this.report('rename', this.root);
    this.close();
  }

  /**
   * Stop watching a folder and everything below it. Its parent is read again at the next poll: a folder put in its place
   * may not have been told of, and the parent's stamp may have been taken with it already there.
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

  /** The folder watched at `dir` is still the one there. */
  private async stillSame(dir: string) {
    const stat = await lstat(dir);
    return !!stat?.isDirectory() && identity(stat) === this.folders.get(dir)?.id;
  }

  private report(event: string, path: string | null) {
    if (this.closed) return;
    this.listener(event, path === null ? null : relative(this.root, path));
  }
}
