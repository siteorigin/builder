/**
 * One store of website tools shared by every project (#3826): an install per lock and kind of computer
 * (project-tools.ts, toolsIdentity), set up once per app data folder and kept outside every project, which serves each
 * project with that lock through its view of links (tools-view.ts). A second project made from the starter finds the
 * install the first one made, and runs no npm at all; a project whose author added a package gets an entry of its own,
 * installed once.
 *
 * The store's folder holds three folders of its own:
 * - `entries/<key>`: one install each, made from the package files of the first project that needed it (its manifest
 *   and the lock npm installs from), with npm's record and the app's note of it (manager.ts), and a stamp whose time is
 *   when a project last used it.
 * - `staging/<id>`: an install under way. Only a whole one is moved into `entries`, by one rename, so an entry is never
 *   part made: one a crash interrupted stays here, and is cleared at the next sweep.
 * - `trash/<id>`: an entry being removed, moved here first by one rename, so it is gone from `entries` at once.
 *
 * What installs an entry, and what tells one is whole, are the app's (manager.ts); nothing here depends on Electron, so
 * it is unit tested directly.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';

/** The store's folder, in the app's data folder. */
export const STORE_FOLDER = 'website-tools';
/** An entry not used by any project for this long is removed by the next sweep: a project opened later installs it again. */
export const STORE_UNUSED_MS = 30 * 24 * 60 * 60 * 1000;
/** How often a project's use of an entry is written to its stamp, at most. */
const TOUCH_EVERY_MS = 60 * 60 * 1000;
/** Each entry's stamp: written as it is published, its time when a project last used it. */
export const ENTRY_STAMP = '.siteorigin-store-entry';
/** An entry is named by its identity's key (toolsIdentity): nothing else in `entries` is ever one. */
const KEY_RE = /^[0-9a-f]{64}$/;
/** Windows can refuse to move a folder of files just written while something (an indexer, antivirus) holds one open. */
const MOVE_RETRY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const MOVE_ATTEMPTS = 6;

/** The package files an entry is installed from: `package.json`, and `package-lock.json` or `npm-shrinkwrap.json`. */
export type EntryFiles = Record<string, string>;

/** What the store asks of the app. */
export interface ToolsStoreHooks {
  /**
   * Install the package files already written in `dir` (a folder of the store's own), whose identity has `key`, as a
   * whole install the app noted, stopping when `signal` aborts. Gives back the native modules it installed, relative
   * to `dir`.
   */
  install(dir: string, onLine: (line: string) => void, signal: AbortSignal, key: string): Promise<string[]>;
  /** Whether `dir` holds a whole install, the app's, of the lock whose identity has `key`. */
  serves(dir: string, key: string): Promise<boolean>;
  /** Whether a project, or a copy of one, is served by the install in `dir` now (placeTools). */
  inUse(dir: string): boolean;
  /** The time now, in milliseconds. */
  now?(): number;
}

/**
 * An entry made ready for a project: where it is, whether it was installed just now (or found), and the native modules
 * installed for it just now (none when found).
 */
export interface Acquired {
  root: string;
  installed: boolean;
  natives: string[];
}

/** One entry being looked for, and installed when it is not there, for every project waiting on it. */
interface Acquisition {
  done: Promise<Acquired>;
  abort: AbortController;
  waiters: number;
  lines: Set<(line: string) => void>;
}

const canceled = () => new Error('Canceled');

export class ToolsStore {
  /** The entries being looked for or installed, by key: every project asking for one waits on the same work. */
  private readonly acquiring = new Map<string, Acquisition>();
  /** The entries being removed, by key: a project asking for one waits until it is gone, then installs it again. */
  private readonly retiring = new Map<string, Promise<boolean>>();
  /** When each entry's stamp was last written in this app. */
  private readonly touched = new Map<string, number>();
  /** The installs under way in `staging`: never cleared by a sweep. */
  private readonly staging = new Set<string>();

  constructor(
    readonly root: string,
    private readonly hooks: ToolsStoreHooks
  ) {}

  private now(): number {
    return this.hooks.now?.() ?? Date.now();
  }

  /** The folder of the entry for `key`, whether or not it is there. */
  entry(key: string): string {
    if (!KEY_RE.test(key)) throw new Error(`Not a website tools identity: ${key}`);
    return join(this.root, 'entries', key);
  }

  /** The entry for `key`, when it is there and whole; nothing is installed. */
  async lookup(key: string): Promise<string | null> {
    await this.retiring.get(key);
    const dir = this.entry(key);
    return (await this.hooks.serves(dir, key)) ? dir : null;
  }

  /**
   * The entry for `key`, installed from `files` when it is not there or not whole: every project asking for the same
   * key meanwhile waits on the one install, and gets npm's lines as they come (`onLine`). `signal` stops only this
   * project's wait; the install stops once no project is waiting on it.
   */
  async acquire(key: string, files: EntryFiles, onLine: (line: string) => void, signal?: AbortSignal): Promise<Acquired> {
    this.entry(key);
    if (signal?.aborted) throw canceled();
    // One being stopped (every project waiting on it gave up) is let finish first, and this one starts anew.
    for (let found = this.acquiring.get(key); found?.abort.signal.aborted; found = this.acquiring.get(key))
      await found.done.catch(() => undefined);
    if (signal?.aborted) throw canceled();
    const acquisition = this.acquiring.get(key) ?? this.begin(key, files);
    acquisition.waiters++;
    acquisition.lines.add(onLine);
    return new Promise<Acquired>((resolve, reject) => {
      let left = false;
      const leave = () => {
        if (left) return;
        left = true;
        signal?.removeEventListener('abort', giveUp);
        acquisition.lines.delete(onLine);
        if (--acquisition.waiters === 0) acquisition.abort.abort();
      };
      const giveUp = () => {
        leave();
        reject(canceled());
      };
      signal?.addEventListener('abort', giveUp, { once: true });
      acquisition.done.then(
        (found) => {
          if (left) return;
          leave();
          resolve(found);
        },
        (e) => {
          if (left) return;
          leave();
          reject(e);
        }
      );
    });
  }

  /** Look for the entry for `key`, and install it from `files` when it is not there or not whole. */
  private begin(key: string, files: EntryFiles): Acquisition {
    const acquisition: Acquisition = {
      abort: new AbortController(),
      waiters: 0,
      lines: new Set(),
      done: null as unknown as Promise<Acquired>
    };
    const { signal } = acquisition.abort;
    acquisition.done = (async () => {
      await this.retiring.get(key);
      const dir = this.entry(key);
      if (await this.hooks.serves(dir, key)) {
        await this.touch(key, true);
        return { root: dir, installed: false, natives: [] };
      }
      if (signal.aborted) throw canceled();
      const stage = join(this.root, 'staging', `${process.pid}-${randomBytes(6).toString('hex')}`);
      this.staging.add(stage);
      try {
        await fs.mkdir(stage, { recursive: true });
        for (const [name, text] of Object.entries(files)) await fs.writeFile(join(stage, name), text);
        const natives = await this.hooks.install(stage, (line) => acquisition.lines.forEach((to) => to(line)), signal, key);
        if (signal.aborted) throw canceled();
        if (!(await this.hooks.serves(stage, key)))
          throw new Error('The website tools could not be set up: npm finished without installing every package the project’s lock names.');
        // No project waits on it any more (the last gave up during that check): nothing is published.
        if (signal.aborted) throw canceled();
        await fs.writeFile(join(stage, ENTRY_STAMP), JSON.stringify({ key }));
        await fs.mkdir(join(this.root, 'entries'), { recursive: true });
        // An entry there that is not whole (damaged, or emptied outside the app) goes to the trash first.
        await this.discard(dir);
        await this.move(stage, dir);
        this.touched.set(key, this.now());
        return { root: dir, installed: true, natives };
      } finally {
        this.staging.delete(stage);
        await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined);
      }
    })();
    this.acquiring.set(key, acquisition);
    void acquisition.done
      .catch(() => undefined)
      .finally(() => {
        if (this.acquiring.get(key) === acquisition) this.acquiring.delete(key);
      });
    return acquisition;
  }

  /** Rename `from` to `to`, trying a move Windows refuses for a moment again. */
  private async move(from: string, to: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await fs.rename(from, to);
        return;
      } catch (e) {
        if (!MOVE_RETRY.has((e as NodeJS.ErrnoException).code ?? '') || attempt === MOVE_ATTEMPTS) throw e;
        await new Promise((r) => setTimeout(r, 100 * attempt));
      }
    }
  }

  /** Move the entry at `dir` to the trash and remove it there: whether there was one. */
  private async discard(dir: string): Promise<boolean> {
    const trash = join(this.root, 'trash', `${process.pid}-${randomBytes(6).toString('hex')}`);
    await fs.mkdir(join(this.root, 'trash'), { recursive: true });
    try {
      await this.move(dir, trash);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw e;
    }
    // What cannot be removed now (a file Windows holds open) is cleared by a later sweep.
    void fs.rm(trash, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    return true;
  }

  /**
   * Note that a project uses the entry for `key` now, at most once an hour unless `now`; an entry not there is left so.
   */
  async touch(key: string, now = false): Promise<void> {
    const at = this.now();
    if (!now && at - (this.touched.get(key) ?? -Infinity) < TOUCH_EVERY_MS) return;
    this.touched.set(key, at);
    const time = new Date(at);
    await fs.utimes(join(this.entry(key), ENTRY_STAMP), time, time).catch(() => undefined);
  }

  /** How long ago a project last used the entry in `dir` (its stamp, else the folder), or null when it is not there. */
  private async unusedFor(dir: string): Promise<number | null> {
    const st = (await fs.stat(join(dir, ENTRY_STAMP)).catch(() => null)) ?? (await fs.stat(dir).catch(() => null));
    return st ? this.now() - st.mtimeMs : null;
  }

  /**
   * Remove the entry for `key`, unless a project or a copy of one is served by it, or one is waiting on it; with
   * `unusedFor`, only when no project has used it for that long. Whether it was removed.
   */
  async retire(key: string, opts: { unusedFor?: number } = {}): Promise<boolean> {
    const dir = this.entry(key);
    const busy = () => this.acquiring.has(key) || this.hooks.inUse(dir);
    if (busy() || this.retiring.has(key)) return false;
    const removing = (async () => {
      if (opts.unusedFor !== undefined) {
        const unused = await this.unusedFor(dir);
        if (unused === null || unused < opts.unusedFor) return false;
      }
      // Looked at again after the wait: a project may have come to use it meanwhile.
      if (busy()) return false;
      return this.discard(dir);
    })().catch(() => false);
    this.retiring.set(key, removing);
    try {
      return await removing;
    } finally {
      this.retiring.delete(key);
    }
  }

  /**
   * Remove every entry no project has used for `unusedFor` (and none uses now), what crashed installs left in
   * `staging`, and whatever is still in the trash. The keys of the entries removed.
   */
  async sweep(unusedFor = STORE_UNUSED_MS): Promise<string[]> {
    const removed: string[] = [];
    const list = (folder: string) => fs.readdir(join(this.root, folder)).catch(() => [] as string[]);
    for (const name of await list('entries')) if (KEY_RE.test(name) && (await this.retire(name, { unusedFor }))) removed.push(name);
    // One app runs per data folder: an install in staging that is not this app's own was left by one that ended.
    for (const name of await list('staging')) {
      const path = join(this.root, 'staging', name);
      if (!this.staging.has(path)) await fs.rm(path, { recursive: true, force: true }).catch(() => undefined);
    }
    for (const name of await list('trash'))
      await fs.rm(join(this.root, 'trash', name), { recursive: true, force: true }).catch(() => undefined);
    return removed;
  }
}
