/**
 * Watching a project folder and everything in it (issue 859). On Linux Node builds a recursive watch in JavaScript and
 * throws some failures from inside its own callbacks, crashing the main process; the app's own tree of watches must
 * turn every failure into something it handles. The tree is used by default on Linux and asked for elsewhere, so these
 * run on every platform, and on Linux against the default.
 */
import fs, { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { watchTree, type FolderWatch } from '../../src/main/folder-watch';

const TREE = process.platform === 'linux' ? {} : { tree: true };
/**
 * Windows will not rename a folder while anything inside it is held open, as the tree's watch of each folder below it
 * is (the watch of the folder itself does not stop it, nor does the native watch, which holds only the watched folder).
 * So there a folder a test moves holds no folder of its own: what is moved is watched, but nothing within it.
 */
const DEEP = process.platform === 'win32' ? '' : 'deep';
const dirs: string[] = [];
const watches: FolderWatch[] = [];

/** Delay a particular metadata check or give it a file system error. */
function interceptStats(read: (path: fs.PathLike) => Promise<fs.Stats>) {
  vi.spyOn(fs, 'lstat').mockImplementation(((path: fs.PathLike, done: (cause: NodeJS.ErrnoException | null, stat?: fs.Stats) => void) => {
    void read(path).then(
      (stat) => done(null, stat),
      (error) => done(error)
    );
  }) as typeof fs.lstat);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const w of watches.splice(0)) w.close();
  for (const d of dirs.splice(0)) {
    // A test may leave a folder that cannot be read: it is made removable again first.
    for (const locked of [d, join(d, 'locked')]) {
      try {
        fs.chmodSync(locked, 0o700);
      } catch {
        /* not made by this test */
      }
    }
    rmSync(d, { recursive: true, force: true });
  }
});

function temp() {
  const scratch = resolve('.tmp');
  mkdirSync(scratch, { recursive: true });
  const d = realpathSync(mkdtempSync(join(scratch, 'so-watch-')));
  dirs.push(d);
  return d;
}

/** A watch of `dir` that records what it reports and the errors it ends with. */
function start(dir: string, options: { tree?: boolean; shared?: boolean } = TREE) {
  const events: Array<string | null> = [];
  const errors: NodeJS.ErrnoException[] = [];
  const w = watchTree(dir, (_event, file) => void events.push(file), options);
  w.on('error', (e: NodeJS.ErrnoException) => void errors.push(e));
  watches.push(w);
  // A tree of watches has read the whole tree, and watches every folder in it (the native watch never says).
  const ready = new Promise<void>((r) => w.once('ready', () => r()));
  return { w, events, errors, ready };
}

/**
 * A watch just started may not report yet (macOS starts its events a moment later), and what happens before then is
 * never told. So a file is touched until the watch reports it.
 */
async function untilWatching(dir: string, events: Array<string | null>) {
  let touched = 0;
  await vi.waitFor(
    () => {
      if (!events.some((file) => file?.startsWith('probe-'))) {
        if (Date.now() - touched > 500) {
          touched = Date.now();
          writeFileSync(join(dir, `probe-${touched}.txt`), String(touched));
        }
        throw new Error(`The watch has not reported yet: ${JSON.stringify(events.slice(-20))}`);
      }
    },
    { timeout: 15_000, interval: 50 }
  );
}

/** `file` (relative to the watched folder) is reported, written again until it is. */
async function reported(events: Array<string | null>, dir: string, file: string) {
  let wrote = 0;
  await vi.waitFor(
    () => {
      if (!events.includes(file)) {
        if (Date.now() - wrote > 500) {
          wrote = Date.now();
          // A directory watch can coalesce repeated writes to one file on macOS. Recreate the entry so each probe
          // produces a directory change while still requiring the watcher to report this exact path.
          rmSync(join(dir, file), { force: true });
          writeFileSync(join(dir, file), String(wrote));
        }
        throw new Error(`${file} was not reported: ${JSON.stringify(events.slice(-20))}`);
      }
    },
    { timeout: 15_000, interval: 50 }
  );
}

const settle = (ms = 500) => new Promise((r) => setTimeout(r, ms));

type SilentWatch = EventEmitter & { close: Mock };

/** fs.watch made silent: each watch is one the test makes speak (`emit('change', event, name)`), by the folder it watches. */
function silentWatches() {
  const made = new Map<string, SilentWatch[]>();
  vi.spyOn(fs, 'watch').mockImplementation(((path: fs.PathLike, listener?: unknown) => {
    const w: SilentWatch = Object.assign(new EventEmitter(), { close: vi.fn() });
    if (typeof listener === 'function') w.on('change', listener as (...args: unknown[]) => void);
    made.set(String(path), [...(made.get(String(path)) ?? []), w]);
    return w;
  }) as unknown as typeof fs.watch);
  return made;
}

/** The first read of a folder `which` picks is held once it has its listing, until released. */
function holdRead(which: (path: string) => boolean) {
  const readdir = fs.promises.readdir;
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let reached!: () => void;
  const held = new Promise<void>((r) => (reached = r));
  let holding = false;
  vi.spyOn(fs.promises, 'readdir').mockImplementation((async (path: fs.PathLike, options?: unknown) => {
    const listing = await (readdir as (...args: unknown[]) => Promise<unknown>)(path, options);
    if (!holding && which(String(path))) {
      holding = true;
      reached();
      await released;
    }
    return listing;
  }) as typeof fs.promises.readdir);
  return { held, release };
}

/** Wait on real time while timers are faked (vi.waitFor would move the faked ones on). */
async function until(check: () => boolean, ms = 5000) {
  const end = performance.now() + ms;
  while (!check() && performance.now() < end) await new Promise((r) => setImmediate(r));
  expect(check()).toBe(true);
}

/** Let real time pass while timers are faked. */
const pass = (ms: number) =>
  until(
    (
      (end) => () =>
        performance.now() >= end
    )(performance.now() + ms),
    ms + 1000
  );

describe('watching a folder and everything in it', { timeout: 30_000 }, () => {
  it('reports an added file when the platform watch stays silent', async () => {
    const dir = temp();
    vi.spyOn(fs, 'watch').mockImplementation((() => Object.assign(new EventEmitter(), { close: vi.fn() })) as unknown as typeof fs.watch);
    const { events, errors, ready } = start(dir, { tree: true });
    // The first read of the tree is what a poll compares with: a change within the clock tick the watch began in cannot
    // be told from what was there before it, so it is made after.
    await ready;
    writeFileSync(join(dir, 'silent.txt'), 'new');
    await vi.waitFor(() => expect(events).toContain('silent.txt'), { timeout: 5000 });
    expect(errors).toEqual([]);
  });

  it('reports an in-place file edit when the platform watch stays silent', async () => {
    const dir = temp();
    const file = join(dir, 'page.svelte');
    writeFileSync(file, 'before');
    vi.spyOn(fs, 'watch').mockImplementation((() => Object.assign(new EventEmitter(), { close: vi.fn() })) as unknown as typeof fs.watch);
    const { events, errors, ready } = start(dir, { tree: true });
    await ready;
    writeFileSync(file, 'after the edit');
    await vi.waitFor(() => expect(events).toContain('page.svelte'), { timeout: 5000 });
    expect(errors).toEqual([]);
  });

  it('watches natively where the platform watches a tree, and builds its own tree elsewhere', () => {
    const dir = temp();
    const w = watchTree(dir, () => undefined);
    watches.push(w);
    expect(w.constructor.name === 'TreeWatch').toBe(!(process.platform === 'darwin' || process.platform === 'win32'));
  });

  it('throws, as fs.watch does, when the folder itself cannot be watched', () => {
    const dir = temp();
    expect(() => watchTree(join(dir, 'missing'), () => undefined, TREE)).toThrow(expect.objectContaining({ code: 'ENOENT' }));
    writeFileSync(join(dir, 'file'), '');
    expect(() => watchTree(join(dir, 'file'), () => undefined, TREE)).toThrow(expect.objectContaining({ code: 'ENOTDIR' }));
  });

  it('reports changes in nested folders by their path within the watched folder', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    const { events, errors, ready } = start(dir);
    await ready;
    await untilWatching(dir, events);
    // What was there when it started is not reported as new (macOS also tells of changes made just before a watch began).
    if (process.platform === 'linux') expect(events.filter((e) => !e?.startsWith('probe-'))).toEqual([]);
    await reported(events, dir, join('a', 'b', 'page.json'));
    expect(errors).toEqual([]);
  });

  it.runIf(process.platform === 'darwin' || process.platform === 'win32')(
    'reports changes in nested folders through the native watch',
    async () => {
      const dir = temp();
      mkdirSync(join(dir, 'a', 'b'), { recursive: true });
      const { events, errors } = start(dir, {});
      await untilWatching(dir, events);
      await reported(events, dir, join('a', 'b', 'page.json'));
      expect(errors).toEqual([]);
    }
  );

  it.runIf(process.platform === 'darwin' || process.platform === 'win32')(
    'leaves a folder with folders in it free to be moved under the native watch',
    async () => {
      // Windows will not rename a folder while anything inside it is held open: the native watch holds only the folder
      // watched, so the folders of an open project can still be moved there.
      const dir = temp();
      const outside = temp();
      mkdirSync(join(dir, 'sub', 'deep'), { recursive: true });
      mkdirSync(join(outside, 'other', 'deep'), { recursive: true });
      const { events, errors } = start(dir, {});
      await untilWatching(dir, events);
      await reported(events, dir, join('sub', 'deep', 'seen.txt'));
      renameSync(join(dir, 'sub'), join(outside, 'aside'));
      renameSync(join(outside, 'other'), join(dir, 'sub'));
      await reported(events, dir, join('sub', 'deep', 'later.txt'));
      expect(errors).toEqual([]);
    }
  );

  it.runIf(process.platform === 'darwin' || process.platform === 'win32')(
    'tells of the folder itself removed through the native watch a few times, not without end',
    async () => {
      const dir = join(temp(), 'watched');
      mkdirSync(join(dir, 'a'), { recursive: true });
      const { w, events, errors } = start(dir, {});
      const closed = vi.fn();
      w.on('close', closed);
      await untilWatching(dir, events);
      const seen = events.length;
      rmSync(dir, { recursive: true });
      await settle(1000);
      // Windows tells of it by its full path, and again many thousands of times a second until the watch is closed.
      expect(events.length - seen).toBeLessThan(20);
      expect(events.filter((e) => e && isAbsolute(e))).toEqual([]);
      if (process.platform === 'win32') {
        // As the tree tells of it: once, under an empty name, ending the watch.
        expect(events.slice(seen).filter((e) => e === '')).toHaveLength(1);
        expect(closed).toHaveBeenCalledTimes(1);
      }
      expect(errors).toEqual([]);
    }
  );

  it('watches a folder made after it started, and reports what the folder already held', async () => {
    const dir = temp();
    const { events, errors } = start(dir);
    await untilWatching(dir, events);
    // Filled before its watch can have begun.
    mkdirSync(join(dir, 'new', 'deep'), { recursive: true });
    writeFileSync(join(dir, 'new', 'early.txt'), '');
    writeFileSync(join(dir, 'new', 'deep', 'early.txt'), '');
    await vi.waitFor(() => expect(events).toEqual(expect.arrayContaining([join('new', 'early.txt'), join('new', 'deep', 'early.txt')])), {
      timeout: 15_000
    });
    await reported(events, dir, join('new', 'deep', 'later.txt'));
    expect(errors).toEqual([]);
  });

  it('forgets a folder that is removed, and watches one put back in its place', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a'));
    const { events, errors } = start(dir);
    await untilWatching(dir, events);
    rmSync(join(dir, 'a'), { recursive: true });
    await vi.waitFor(() => expect(events).toContain('a'), { timeout: 15_000 });
    mkdirSync(join(dir, 'a'));
    await reported(events, dir, join('a', 'back.txt'));
    renameSync(join(dir, 'a'), join(dir, 'b'));
    await reported(events, dir, join('b', 'moved.txt'));
    expect(errors).toEqual([]);
  });

  it('watches a filled folder moved in place of a watched one, not the one moved away', async () => {
    const dir = temp();
    const outside = temp();
    // Both hold a deep/, so a watch of the old one's left behind would pass for the new one's.
    mkdirSync(join(dir, 'sub', DEEP), { recursive: true });
    mkdirSync(join(outside, 'other', DEEP), { recursive: true });
    writeFileSync(join(outside, 'other', 'held.txt'), '');
    const { events, errors } = start(dir);
    await untilWatching(dir, events);
    await reported(events, dir, join('sub', 'seen.txt'));
    // Both before either move is told.
    renameSync(join(dir, 'sub'), join(outside, 'aside'));
    renameSync(join(outside, 'other'), join(dir, 'sub'));
    await vi.waitFor(() => expect(events).toContain(join('sub', 'held.txt')), { timeout: 15_000 });
    await reported(events, dir, join('sub', DEEP, 'later.txt'));
    // The folder moved away is no longer watched as sub/.
    const seen = events.length;
    writeFileSync(join(outside, 'aside', 'gone.txt'), '');
    writeFileSync(join(outside, 'aside', DEEP, 'gone.txt'), '');
    await settle();
    expect(events.slice(seen)).not.toContain(join('sub', 'gone.txt'));
    expect(events.slice(seen)).not.toContain(join('sub', DEEP, 'gone.txt'));
    expect(errors).toEqual([]);
  });

  it('still watches a folder moved away and back many times before any of it is told', async () => {
    const dir = temp();
    const outside = temp();
    mkdirSync(join(dir, 'sub', DEEP), { recursive: true });
    const { events, errors } = start(dir);
    await untilWatching(dir, events);
    await reported(events, dir, join('sub', DEEP, 'seen.txt'));
    for (let i = 0; i < 20; i++) {
      renameSync(join(dir, 'sub'), join(outside, 'aside'));
      renameSync(join(outside, 'aside'), join(dir, 'sub'));
    }
    await settle();
    await reported(events, dir, join('sub', DEEP, 'later.txt'));
    await reported(events, dir, join('sub', 'later.txt'));
    expect(errors).toEqual([]);
  });

  it.for([
    ['removed', (dir: string) => rmSync(dir, { recursive: true })],
    // The old one is kept, under another name, so the new one cannot be given its number.
    ['replaced by another folder', (dir: string) => (renameSync(dir, `${dir}-old`), mkdirSync(dir))]
  ] as const)('reports the folder itself %s under an empty name, and ends without an error', async ([name, change], { skip }) => {
    // Windows tells a folder's own watch nothing of the folder being renamed (the watch follows it to its new name), so
    // no tree of watches can see it replaced there; the app watches natively on Windows, not with the tree.
    if (process.platform === 'win32' && name !== 'removed') skip();
    const dir = join(temp(), 'watched');
    mkdirSync(join(dir, 'a'), { recursive: true });
    const { w, events, errors } = start(dir);
    const closed = vi.fn();
    w.on('close', closed);
    await untilWatching(dir, events);
    change(dir);
    await vi.waitFor(() => expect(events).toContain(''), { timeout: 15_000 });
    expect(closed).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  });

  it('keeps running when a folder is replaced by a file while its events are still queued (ENOTDIR)', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'sub'));
    const watch = fs.watch;
    const closes = new Map<string, ReturnType<typeof vi.spyOn>>();
    vi.spyOn(fs, 'watch').mockImplementation(((path: fs.PathLike, ...rest: unknown[]) => {
      const w = (watch as (...args: unknown[]) => fs.FSWatcher)(path, ...rest);
      closes.set(String(path), vi.spyOn(w, 'close'));
      return w;
    }) as typeof fs.watch);
    const { events, errors } = start(dir);
    await untilWatching(dir, events);
    await reported(events, dir, join('sub', 'seen.txt'));
    // All at once, before any of the events they cause is handled: by then sub/fresh.txt is under a file.
    writeFileSync(join(dir, 'sub', 'fresh.txt'), '');
    mkdirSync(join(dir, 'sub', 'inner'));
    rmSync(join(dir, 'sub'), { recursive: true });
    writeFileSync(join(dir, 'sub'), 'now a file');
    await settle();
    // Still watching, nothing thrown, and no error: a folder that went is not a failure. Its watch is let go.
    await reported(events, dir, 'after.txt');
    await vi.waitFor(() => expect(closes.get(join(dir, 'sub'))).toHaveBeenCalled(), { timeout: 15_000 });
    expect(errors).toEqual([]);
  });

  it('skips an entry that went between the folder being listed and the entry being looked at', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a'));
    writeFileSync(join(dir, 'file.txt'), '');
    const readdir = fs.promises.readdir;
    let listed = 0;
    vi.spyOn(fs.promises, 'readdir').mockImplementation((async (path: fs.PathLike, options?: unknown) => {
      const names = (await (readdir as (...args: unknown[]) => Promise<string[]>)(path, options)) as string[];
      // The first read of the folder, which reports nothing, lists one gone before it is looked at.
      if (String(path) !== dir || listed++) return names;
      return [...names, 'vanished'];
    }) as typeof fs.promises.readdir);
    const { events, errors, ready } = start(dir, { tree: true });
    await ready;
    expect(listed).toBeGreaterThan(0);
    await untilWatching(dir, events);
    await reported(events, dir, join('a', 'x.txt'));
    expect(events).not.toContain('vanished');
    expect(errors).toEqual([]);
  });

  it('ends with one error and every watch closed when no watch is left for a new folder (ENOSPC)', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'old'));
    const watch = fs.watch;
    const closes: Array<ReturnType<typeof vi.spyOn>> = [];
    vi.spyOn(fs, 'watch').mockImplementation(((path: fs.PathLike, ...rest: unknown[]) => {
      if (String(path) === join(dir, 'full'))
        throw Object.assign(new Error(`ENOSPC: System limit for number of file watchers reached, watch '${String(path)}'`), {
          code: 'ENOSPC',
          syscall: 'watch'
        });
      const w = (watch as (...args: unknown[]) => fs.FSWatcher)(path, ...rest);
      closes.push(vi.spyOn(w, 'close'));
      return w;
    }) as typeof fs.watch);
    const { w, events, errors } = start(dir);
    const closed = vi.fn();
    w.on('close', closed);
    await untilWatching(dir, events);
    mkdirSync(join(dir, 'full'));
    await vi.waitFor(() => expect(errors).toHaveLength(1), { timeout: 15_000 });
    expect(errors[0].code).toBe('ENOSPC');
    expect(closed).toHaveBeenCalledTimes(1);
    for (const close of closes) expect(close).toHaveBeenCalled();
    // Nothing is reported once it has ended, and it ends once.
    const seen = events.length;
    writeFileSync(join(dir, 'old', 'later.txt'), '');
    await settle();
    expect(events).toHaveLength(seen);
    expect(errors).toHaveLength(1);
  });

  it('ends with one error, after it is returned, when no watch is left for a folder it starts with (ENOSPC)', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'old', 'full'), { recursive: true });
    const watch = fs.watch;
    vi.spyOn(fs, 'watch').mockImplementation(((path: fs.PathLike, ...rest: unknown[]) => {
      if (String(path) === join(dir, 'old', 'full'))
        throw Object.assign(new Error('ENOSPC: System limit for number of file watchers reached'), { code: 'ENOSPC' });
      return (watch as (...args: unknown[]) => fs.FSWatcher)(path, ...rest);
    }) as typeof fs.watch);
    const { errors } = start(dir);
    expect(errors).toEqual([]);
    await vi.waitFor(() => expect(errors.map((e) => e.code)).toEqual(['ENOSPC']));
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'ends with an error when a folder in it cannot be read (EACCES)',
    async () => {
      const dir = temp();
      const { events, errors } = start(dir);
      await untilWatching(dir, events);
      mkdirSync(join(dir, 'locked'), { mode: 0 });
      await vi.waitFor(() => expect(errors).toHaveLength(1), { timeout: 15_000 });
      expect(errors[0].code).toBe('EACCES');
    }
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'ends with an error when a watched folder becomes unreadable (EACCES)',
    async () => {
      const dir = temp();
      mkdirSync(join(dir, 'locked'));
      const { events, errors } = start(dir);
      await untilWatching(dir, events);
      fs.chmodSync(join(dir, 'locked'), 0);
      // A folder made beside it makes the tree be read again, wherever a permission change is not told.
      mkdirSync(join(dir, 'nudge'));
      await vi.waitFor(() => expect(errors).toHaveLength(1), { timeout: 15_000 });
      expect(errors[0].code).toBe('EACCES');
    }
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'ends with an error when the watched folder itself becomes unreadable (EACCES)',
    async () => {
      const dir = temp();
      mkdirSync(join(dir, 'a'));
      const { events, errors } = start(dir);
      await untilWatching(dir, events);
      // Still searchable and writable, but its list of files cannot be read.
      fs.chmodSync(dir, 0o300);
      await vi.waitFor(() => expect(errors.map((e) => e.code)).toEqual(['EACCES']), { timeout: 15_000 });
    }
  );

  it('opens no watch once a listener closed it while being told of a new folder', async () => {
    const dir = temp();
    const watch = fs.watch;
    const made: Array<ReturnType<typeof vi.spyOn>> = [];
    const paths: string[] = [];
    vi.spyOn(fs, 'watch').mockImplementation(((...args: unknown[]) => {
      const w = (watch as (...a: unknown[]) => fs.FSWatcher)(...args);
      made.push(vi.spyOn(w, 'close'));
      paths.push(String(args[0]));
      return w;
    }) as typeof fs.watch);
    const events: Array<string | null> = [];
    const w = watchTree(
      dir,
      (_e, file) => {
        events.push(file);
        if (file === 'new') w.close();
      },
      TREE
    );
    watches.push(w);
    await untilWatching(dir, events);
    mkdirSync(join(dir, 'new', 'deep'), { recursive: true });
    await vi.waitFor(() => expect(events).toContain('new'), { timeout: 15_000 });
    await settle();
    for (const close of made) expect(close).toHaveBeenCalled();
    // Told of it, then closed before its turn came to be watched: it never was.
    if (!events.includes(join('new', 'deep'))) expect(paths.filter((p) => p.startsWith(join(dir, 'new')))).toEqual([]);
  });

  it('reports nothing once closed, and can be closed again', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a'));
    const { w, events, errors } = start(dir);
    const closed = vi.fn();
    w.on('close', closed);
    await untilWatching(dir, events);
    w.close();
    w.close();
    expect(closed).toHaveBeenCalledTimes(1);
    const seen = events.length;
    writeFileSync(join(dir, 'a', 'x.txt'), '');
    mkdirSync(join(dir, 'b'));
    await settle();
    expect(events).toHaveLength(seen);
    expect(errors).toEqual([]);
  });
});

/**
 * The tree below the watched folder is read and polled without holding the main process's event loop (issue 4293):
 * every look is asynchronous, one step at a time, and what the watches tell meanwhile is reconciled with it.
 */
describe('reading the tree of watches off the event loop', { timeout: 30_000 }, () => {
  it('looks at nothing but the watched folder itself synchronously, starting or polling', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    writeFileSync(join(dir, 'a', 'page.svelte'), 'before');
    const ours = (spy: Mock) => spy.mock.calls.filter(([path]) => String(path).startsWith(dir)).length;
    const sync = {
      realpath: vi.spyOn(fs, 'realpathSync') as unknown as Mock,
      lstat: vi.spyOn(fs, 'lstatSync') as unknown as Mock,
      stat: vi.spyOn(fs, 'statSync') as unknown as Mock,
      readdir: vi.spyOn(fs, 'readdirSync') as unknown as Mock,
      exists: vi.spyOn(fs, 'existsSync') as unknown as Mock
    };
    // Silent, so only the poll can find what changes.
    silentWatches();
    const { events, errors, ready } = start(dir, { tree: true });
    expect([ours(sync.realpath), ours(sync.lstat)]).toEqual([1, 1]);
    await ready;
    writeFileSync(join(dir, 'a', 'b', 'new.txt'), '');
    await vi.waitFor(() => expect(events).toContain(join('a', 'b', 'new.txt')), { timeout: 10_000 });
    writeFileSync(join(dir, 'a', 'page.svelte'), 'after an edit in place');
    await vi.waitFor(() => expect(events).toContain(join('a', 'page.svelte')), { timeout: 10_000 });
    expect(Object.values(sync).map(ours)).toEqual([1, 1, 0, 0, 0]);
    expect(errors).toEqual([]);
  });

  it('reports what changed after it began in a folder its first read had not reached yet', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    writeFileSync(join(dir, 'a', 'b', 'kept.txt'), 'before');
    writeFileSync(join(dir, 'a', 'b', 'gone.txt'), '');
    writeFileSync(join(dir, 'a', 'b', 'mode.txt'), '');
    writeFileSync(join(dir, 'a', 'old.txt'), '');
    // Older than the watch, even where a file system keeps whole seconds.
    await settle(2100);
    const made = silentWatches();
    const read = holdRead((path) => path === join(dir, 'a'));
    const { events, errors } = start(dir, { tree: true });
    await read.held;
    await settle(1100);
    // a/b is not watched yet: what changes in it now no watch could have told.
    expect(made.has(join(dir, 'a', 'b'))).toBe(false);
    writeFileSync(join(dir, 'a', 'b', 'kept.txt'), 'edited');
    rmSync(join(dir, 'a', 'b', 'gone.txt'));
    // Only its change time moves. Windows only honours the owner's write bit, so make the file read-only.
    fs.chmodSync(join(dir, 'a', 'b', 'mode.txt'), 0o400);
    read.release();
    await vi.waitFor(() =>
      expect(events).toEqual(expect.arrayContaining([join('a', 'b', 'kept.txt'), join('a', 'b', 'mode.txt'), join('a', 'b')]))
    );
    expect(events).not.toContain(join('a', 'old.txt'));
    expect(errors).toEqual([]);
  });

  it('reports a folder whose file went while the folder itself was being read for the first time', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a'));
    writeFileSync(join(dir, 'a', 'only.txt'), '');
    await settle(2100);
    silentWatches();
    const read = holdRead((path) => path === join(dir, 'a'));
    const { events, errors, ready } = start(dir, { tree: true });
    // Listed with the file in it, and stamped before it went, a clock tick or more after the watch began.
    await read.held;
    await settle(50);
    rmSync(join(dir, 'a', 'only.txt'));
    read.release();
    await ready;
    expect(events).toEqual(['a']);
    expect(errors).toEqual([]);
  });

  it('reports a change in the watched folder itself, unnamed, made while it was being read for the first time', async () => {
    const dir = temp();
    writeFileSync(join(dir, 'top.txt'), '');
    await settle(2100);
    silentWatches();
    const read = holdRead((path) => path === dir);
    const { events, errors, ready } = start(dir, { tree: true });
    await read.held;
    await settle(50);
    rmSync(join(dir, 'top.txt'));
    read.release();
    await ready;
    expect(events).toEqual([null]);
    expect(errors).toEqual([]);
  });

  it('checks quiet files asynchronously with just one callback per path', async () => {
    const dir = temp();
    const file = join(dir, 'one.txt');
    writeFileSync(file, 'old');
    silentWatches();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { events, errors, ready } = start(dir, { tree: true });
    await ready;
    const callbacks = vi.spyOn(fs, 'lstat');
    const sync = vi.spyOn(fs, 'lstatSync');
    const promises = vi.spyOn(fs.promises, 'lstat');
    vi.advanceTimersByTime(2000);
    await until(() => vi.getTimerCount() === 1);
    expect(callbacks.mock.calls.map(([path]) => path)).toEqual([dir, file]);
    expect(sync).not.toHaveBeenCalled();
    expect(promises).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('looks at no more than 32 paths at a time', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'many'));
    for (let i = 0; i < 80; i++) writeFileSync(join(dir, 'many', `${i}.txt`), '');
    silentWatches();
    let open = 0;
    let most = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    interceptStats(async (path) => {
      if (!String(path).startsWith(join(dir, 'many') + sep)) return fs.promises.lstat(path);
      most = Math.max(most, ++open);
      await gate;
      open--;
      return fs.promises.lstat(path);
    });
    const { errors, ready } = start(dir, { tree: true });
    await vi.waitFor(() => expect(open).toBe(32));
    await settle(100);
    expect(most).toBe(32);
    release();
    await ready;
    expect(most).toBe(32);
    expect(errors).toEqual([]);
  });

  it.each([0, 15])('polls up to 32 paths together and reports in order when sibling %i is slow', async (slow) => {
    const dir = temp();
    for (let i = 0; i < 24; i++) {
      const d = join(dir, 'page-' + i);
      mkdirSync(d);
      for (const name of ['a.txt', 'b.txt']) writeFileSync(join(d, name), '');
    }
    const made = silentWatches();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { events, errors, ready } = start(dir, { tree: true });
    await ready;
    const pages = [...made.keys()].filter((d) => d !== dir);
    for (const d of pages) writeFileSync(join(d, 'a.txt'), 'new content');
    events.length = 0;

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let finish!: () => void;
    const held = new Promise<void>((r) => (finish = r));
    let open = 0;
    let most = 0;
    interceptStats(async (path) => {
      if (String(path).startsWith(dir + sep) && String(path).endsWith('.txt')) {
        most = Math.max(most, ++open);
        await gate;
        if (String(path) === join(pages[slow], 'a.txt')) await held;
        open--;
      }
      return fs.promises.lstat(path);
    });
    const changes = pages.map((d) => relative(dir, join(d, 'a.txt')));
    vi.advanceTimersByTime(2000);
    try {
      await until(() => open >= 32);
      await pass(50);
      expect(most).toBe(32);
      // Earlier changes are reported at once. Later ones wait their turn.
      release();
      await until(() => open === 1);
      await until(() => events.length === slow);
      await pass(50);
      expect(events).toEqual(changes.slice(0, slow));
    } finally {
      release();
      finish();
    }
    await until(() => vi.getTimerCount() === 1);
    expect(events).toEqual(changes);
    expect(errors).toEqual([]);
  });

  it('keeps a later poll failure for its turn while the first sibling reports a file change', async () => {
    const dir = temp();
    for (const name of ['a', 'b']) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, 'page.txt'), 'old');
    }
    const made = silentWatches();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { events, errors, ready } = start(dir, { tree: true });
    await ready;
    events.length = 0;
    const [first, last] = [...made.keys()].filter((d) => d !== dir).map((d) => join(d, 'page.txt'));
    writeFileSync(first, 'changed');
    const fault = Object.assign(new Error('read failed'), { code: 'EIO' });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached = false;
    interceptStats(async (path) => {
      if (path === first) await gate;
      if (path === last) {
        reached = true;
        throw fault;
      }
      return fs.promises.lstat(path);
    });
    vi.advanceTimersByTime(2000);
    try {
      await until(() => reached);
      expect(errors).toEqual([]);
      expect(events).toEqual([]);
    } finally {
      release();
    }
    await until(() => errors.length > 0);
    expect(events).toEqual([relative(dir, first)]);
    expect(errors).toEqual([fault]);
  });

  it('checks a path failure while the folder is gone, even when a sibling is slow', async () => {
    const dir = temp();
    for (const name of ['a', 'b']) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, 'page.txt'), 'old');
    }
    const made = silentWatches();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { events, errors, ready } = start(dir, { tree: true });
    await ready;
    events.length = 0;
    const [first, last] = [...made.keys()].filter((d) => d !== dir);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let away = false;
    let swapped = false;
    interceptStats(async (path) => {
      if (path === join(last, 'page.txt')) await gate;
      if (!swapped && path === join(first, 'page.txt')) {
        // The first folder was replaced with a link to an unsearchable folder between the two stats.
        swapped = true;
        away = true;
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      }
      if (away && path === first) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return fs.promises.lstat(path);
    });
    vi.advanceTimersByTime(2000);
    try {
      await until(() => made.get(first)![0].close.mock.calls.length > 0);
      expect(made.get(last)![0].close).not.toHaveBeenCalled();
    } finally {
      away = false;
      release();
    }
    await until(() => vi.getTimerCount() === 1);
    writeFileSync(join(last, 'page.txt'), 'later edit');
    vi.advanceTimersByTime(2000);
    await until(() => vi.getTimerCount() === 1);
    expect(errors).toEqual([]);
    expect(events).toContain(relative(dir, join(last, 'page.txt')));
  });

  it('checks other siblings when a folder is replaced, without following the old paths', async () => {
    const dir = temp();
    for (const name of ['a', 'b', 'c']) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, 'old.txt'), 'old');
    }
    mkdirSync(join(dir, 'b', 'child'));
    writeFileSync(join(dir, 'b', 'child', 'old.txt'), 'old');
    const made = silentWatches();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { events, errors, ready } = start(dir, { tree: true });
    await ready;
    expect(made.has(join(dir, 'b', 'child'))).toBe(true);
    events.length = 0;
    // Both the parent and a sibling need rescans. The old folder's file must never be reached through its replacement.
    rmSync(join(dir, 'b'), { recursive: true });
    if (process.platform === 'win32') writeFileSync(join(dir, 'b'), 'a file now');
    else symlinkSync(temp(), join(dir, 'b'), 'dir');
    writeFileSync(join(dir, 'a', 'new.txt'), 'new');
    writeFileSync(join(dir, 'c', 'old.txt'), 'edited');
    fs.utimesSync(dir, 0, 0);
    fs.utimesSync(join(dir, 'a'), 0, 0);
    const looks = vi.spyOn(fs, 'lstat');
    vi.advanceTimersByTime(2000);
    await until(() => vi.getTimerCount() === 1);
    expect(looks.mock.calls.map(([path]) => path).filter((path) => String(path).startsWith(join(dir, 'b') + sep))).toEqual([]);
    expect(made.get(join(dir, 'b', 'child'))![0].close).toHaveBeenCalled();
    expect(events).toContain('b');
    expect(events).toContain(join('a', 'new.txt'));
    expect(events).toContain(join('c', 'old.txt'));
    expect(errors).toEqual([]);
  });

  it('waits for both file checks in a two-file route before reporting a poll failure', async () => {
    const dir = temp();
    const page = join(dir, 'page.svelte');
    const data = join(dir, 'page.ts');
    writeFileSync(page, 'page');
    writeFileSync(data, 'data');
    silentWatches();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { events, errors, ready } = start(dir, { tree: true });
    await ready;
    await until(() => vi.getTimerCount() === 1);
    const failure = Object.assign(new Error('could not read'), { code: 'EIO' });
    let finish!: () => void;
    const reading = new Promise<void>((resolve) => (finish = resolve));
    let checked = 0;
    interceptStats(async (path) => {
      if (path === page) {
        checked++;
        throw failure;
      }
      if (path === data) {
        checked++;
        await reading;
      }
      return fs.promises.lstat(path);
    });
    try {
      vi.advanceTimersByTime(2000);
      await until(() => checked === 2);
      await pass(25);
      expect(errors).toEqual([]);
      expect(events).toEqual([]);
    } finally {
      finish();
    }
    await until(() => errors.length > 0);
    expect(errors).toEqual([failure]);
  });

  it('notices each part of a file stamp exactly once while its folder stays still', async () => {
    const dir = temp();
    const file = join(dir, 'page.svelte');
    writeFileSync(file, 'before');
    silentWatches();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { events, errors, ready } = start(dir, { tree: true });
    await ready;
    await until(() => vi.getTimerCount() === 1);
    const original = await fs.promises.lstat(file);
    interceptStats(async (path) => {
      if (path === file) return original;
      return fs.promises.lstat(path);
    });
    const poll = async () => {
      vi.advanceTimersByTime(2000);
      await until(() => vi.getTimerCount() === 1);
    };
    events.length = 0;
    let n = 0;
    for (const field of ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'] as const) {
      original[field] += field.endsWith('Ms') ? 0.625 : 8;
      await poll();
      await poll();
      expect(events).toEqual(Array(++n).fill('page.svelte'));
    }
    expect(errors).toEqual([]);
  });

  it('starts a poll only once the one before has finished, and rests a full interval after it', async () => {
    const dir = temp();
    silentWatches();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    let looks = 0;
    let hold: Promise<void> | null = null;
    interceptStats(async (path) => {
      if (String(path) === dir) {
        looks++;
        if (hold) await hold;
      }
      return fs.promises.lstat(path);
    });
    const { errors } = start(dir, { tree: true });
    // The first read of the tree has finished when the wait for the first poll begins.
    await until(() => vi.getTimerCount() === 1);
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    const before = looks;
    vi.advanceTimersByTime(2000);
    await until(() => looks === before + 1);
    // However long it takes, no other poll starts, nor is one waited for.
    vi.advanceTimersByTime(20_000);
    await pass(100);
    expect(looks).toBe(before + 1);
    expect(vi.getTimerCount()).toBe(0);
    hold = null;
    release();
    await until(() => vi.getTimerCount() === 1);
    vi.advanceTimersByTime(1999);
    await pass(100);
    expect(looks).toBe(before + 1);
    vi.advanceTimersByTime(1);
    await until(() => looks === before + 2);
    expect(errors).toEqual([]);
  });

  it('opens no watch, reports nothing and fails nothing once closed while a folder is being read', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    writeFileSync(join(dir, 'a', 'x.txt'), '');
    // Made long enough before the watch that its first read reports none of it.
    await settle(2100);
    const made = silentWatches();
    const read = holdRead((path) => path === join(dir, 'a'));
    const { w, events, errors } = start(dir, { tree: true });
    await read.held;
    w.close();
    const looks = vi.spyOn(fs, 'lstat');
    read.release();
    await settle(2500);
    expect([...made.keys()]).toEqual([dir, join(dir, 'a')]);
    for (const watches of made.values()) for (const watch of watches) expect(watch.close).toHaveBeenCalled();
    // Nothing more is looked at, and what the closed watches still tell is not heard.
    expect(looks).not.toHaveBeenCalled();
    made.get(join(dir, 'a'))![0].emit('change', 'rename', 'late.txt');
    made.get(dir)![0].emit('error', Object.assign(new Error('EINVAL'), { code: 'EINVAL' }));
    await settle(100);
    expect(looks).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('reports what a watch tells while the tree is read at once, and watches a folder it tells of once', async () => {
    const dir = temp();
    const made = silentWatches();
    const read = holdRead((path) => path === dir);
    const reads = fs.promises.readdir as unknown as Mock;
    const { events, errors } = start(dir, { tree: true });
    await read.held;
    // Made after the folder was listed, so the read held does not hold it.
    mkdirSync(join(dir, 'new'));
    writeFileSync(join(dir, 'new', 'early.txt'), '');
    made.get(dir)![0].emit('change', 'rename', 'new');
    made.get(dir)![0].emit('change', 'rename', 'new');
    expect(events).toEqual(['new', 'new']);
    read.release();
    await vi.waitFor(() => expect(events).toContain(join('new', 'early.txt')));
    await settle(2500);
    expect(made.get(join(dir, 'new'))).toHaveLength(1);
    // Told twice before its turn came, it was read once.
    expect(reads.mock.calls.filter(([path]) => String(path) === join(dir, 'new'))).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('watches a folder put in place of a watched one, even when the old one fails while its parent is read', async () => {
    const dir = temp();
    const outside = temp();
    mkdirSync(join(dir, 'sub'));
    const made = silentWatches();
    const { events, errors } = start(dir, { tree: true });
    await vi.waitFor(() => expect(made.has(join(dir, 'sub'))).toBe(true));
    await settle(200);
    // Replaced, with no watch telling of it.
    renameSync(join(dir, 'sub'), join(outside, 'aside'));
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'sub', 'held.txt'), '');
    const read = holdRead((path) => path === dir);
    await read.held;
    // The old folder's watch fails while the poll reads its parent.
    made.get(join(dir, 'sub'))![0].emit('error', Object.assign(new Error('EINVAL'), { code: 'EINVAL' }));
    read.release();
    // By the read that was held, not some later poll.
    await vi.waitFor(() => expect(events).toContain(join('sub', 'held.txt')), { timeout: 1500 });
    writeFileSync(join(dir, 'sub', 'later.txt'), '');
    await vi.waitFor(() => expect(events).toContain(join('sub', 'later.txt')), { timeout: 10_000 });
    const watches = made.get(join(dir, 'sub'))!;
    expect(watches[0].close).toHaveBeenCalled();
    expect(watches.filter((watch) => !watch.close.mock.calls.length)).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('does not follow a link to a folder, starting or polling', async () => {
    const dir = temp();
    const outside = temp();
    mkdirSync(join(outside, 'inner'));
    symlinkSync(outside, join(dir, 'link'));
    const made = silentWatches();
    const { events, errors, ready } = start(dir, { tree: true });
    await ready;
    writeFileSync(join(dir, 'seen.txt'), '');
    await vi.waitFor(() => expect(events).toContain('seen.txt'), { timeout: 10_000 });
    writeFileSync(join(outside, 'inner', 'x.txt'), '');
    writeFileSync(join(outside, 'y.txt'), '');
    await settle(2500);
    expect([...made.keys()]).toEqual([dir]);
    expect(events.filter((e) => e?.startsWith(`link${sep}`))).toEqual([]);
    expect(errors).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('does not watch a folder replaced by a link after its parent listed it', async () => {
    const dir = temp();
    const outside = temp();
    mkdirSync(join(dir, 'sub'));
    const made = silentWatches();
    const read = holdRead((path) => path === dir);
    const { errors, ready } = start(dir, { tree: true });
    await read.held;
    rmSync(join(dir, 'sub'), { recursive: true });
    symlinkSync(outside, join(dir, 'sub'));
    read.release();
    await ready;
    expect([...made.keys()]).toEqual([dir]);
    expect(errors).toEqual([]);
  });

  it('opens no watch for a folder once a listener told of it closed the watch', async () => {
    const dir = temp();
    const made = silentWatches();
    const events: Array<string | null> = [];
    const w = watchTree(
      dir,
      (_e, file) => {
        events.push(file);
        if (file === 'new') w.close();
      },
      { tree: true }
    );
    watches.push(w);
    mkdirSync(join(dir, 'new', 'deep'), { recursive: true });
    made.get(dir)![0].emit('change', 'rename', 'new');
    await settle(2500);
    expect(events).toEqual(['new']);
    expect([...made.keys()]).toEqual([dir]);
  });

  it('reports a file told of and gone again before its turn to be looked at came', async () => {
    const dir = temp();
    const made = silentWatches();
    const read = holdRead((path) => path === dir);
    const { events, errors, ready } = start(dir, { tree: true });
    await read.held;
    writeFileSync(join(dir, 'brief.txt'), '');
    made.get(dir)![0].emit('change', 'rename', 'brief.txt');
    // Read by whoever was told, then gone with no watch telling of it.
    rmSync(join(dir, 'brief.txt'));
    read.release();
    await ready;
    await vi.waitFor(() => expect(events.filter((e) => e === 'brief.txt')).toHaveLength(2));
    expect(errors).toEqual([]);
  });

  it('follows a file again that only seemed gone when the poll looked at it', async () => {
    const dir = temp();
    writeFileSync(join(dir, 'page.svelte'), 'before');
    silentWatches();
    const { events, errors, ready } = start(dir, { tree: true });
    await ready;
    let missed = 0;
    interceptStats(async (path) => {
      if (String(path) === join(dir, 'page.svelte') && !missed++)
        throw Object.assign(new Error('ENOENT: no such file or directory, lstat'), { code: 'ENOENT' });
      return fs.promises.lstat(path);
    });
    // Missed once, then found again by a read of its folder: an edit to it after that is still found.
    await vi.waitFor(() => expect(events.filter((e) => e === 'page.svelte')).toHaveLength(2), { timeout: 10_000 });
    writeFileSync(join(dir, 'page.svelte'), 'after an edit in place');
    await vi.waitFor(() => expect(events.filter((e) => e === 'page.svelte')).toHaveLength(3), { timeout: 10_000 });
    expect(errors).toEqual([]);
  });

  it('reports the folder itself for changes past the most that wait their turn by name', async () => {
    const dir = temp();
    const made = silentWatches();
    const read = holdRead((path) => path === dir);
    const { events, errors, ready } = start(dir, { tree: true });
    await read.held;
    // Each told and gone at once: by the time their turn comes, a read of the folder finds none of them.
    for (let i = 0; i <= 1000; i++) made.get(dir)![0].emit('change', 'change', `burst-${i}.txt`);
    expect(events.filter((e) => e === null)).toEqual([]);
    expect(new Set(events).size).toBe(1001);
    read.release();
    await ready;
    // The 1000 named changes ahead of it each check the disk, in order.
    await vi.waitFor(() => expect(events).toContain(null), { timeout: 10_000 });
    expect(events.filter((e) => e === null)).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'lets a folder go, not the whole watch, when one above it is replaced by a link to a folder that cannot be searched',
    async () => {
      const dir = temp();
      const outside = temp();
      mkdirSync(join(dir, 'a', 'b'), { recursive: true });
      writeFileSync(join(dir, 'a', 'b', 'x.txt'), '');
      mkdirSync(join(dir, 'other'));
      mkdirSync(join(outside, 'locked', 'b'), { recursive: true });
      writeFileSync(join(outside, 'locked', 'b', 'x.txt'), '');
      const made = silentWatches();
      const { events, errors, ready } = start(dir, { tree: true });
      await ready;
      renameSync(join(dir, 'a'), join(outside, 'aside'));
      symlinkSync(join(outside, 'locked'), join(dir, 'a'));
      fs.chmodSync(join(outside, 'locked'), 0);
      try {
        // Told by a/b's own watch, so a/b is looked at by itself, before any poll finds a/ replaced.
        made.get(join(dir, 'a', 'b'))![0].emit('change', 'change', null);
        await vi.waitFor(() => expect(made.get(join(dir, 'a', 'b'))![0].close).toHaveBeenCalled());
        writeFileSync(join(dir, 'other', 'later.txt'), '');
        await vi.waitFor(() => expect(events).toContain(join('other', 'later.txt')), { timeout: 10_000 });
        expect(made.get(join(dir, 'a'))![0].close).toHaveBeenCalled();
        expect(errors).toEqual([]);
      } finally {
        fs.chmodSync(join(outside, 'locked'), 0o700);
      }
    }
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'lets a folder go, not the whole watch, when its files cannot be reached at a poll',
    async () => {
      const dir = temp();
      const outside = temp();
      mkdirSync(join(dir, 'a', 'b'), { recursive: true });
      writeFileSync(join(dir, 'a', 'b', 'x.txt'), '');
      mkdirSync(join(dir, 'other'));
      mkdirSync(join(outside, 'locked', 'b'), { recursive: true });
      const made = silentWatches();
      const { events, errors, ready } = start(dir, { tree: true });
      await ready;
      // a/b's own poll, its stamp unchanged, finds its files unreachable before any other poll finds a/ replaced.
      let swapped = false;
      interceptStats(async (path) => {
        if (!swapped && String(path) === join(dir, 'a', 'b', 'x.txt')) {
          swapped = true;
          renameSync(join(dir, 'a'), join(outside, 'aside'));
          symlinkSync(join(outside, 'locked'), join(dir, 'a'));
          fs.chmodSync(join(outside, 'locked'), 0);
        }
        return fs.promises.lstat(path);
      });
      try {
        await vi.waitFor(() => expect(made.get(join(dir, 'a', 'b'))![0].close).toHaveBeenCalled(), { timeout: 10_000 });
        writeFileSync(join(dir, 'other', 'later.txt'), '');
        await vi.waitFor(() => expect(events).toContain(join('other', 'later.txt')), { timeout: 10_000 });
        expect(errors).toEqual([]);
      } finally {
        fs.chmodSync(join(outside, 'locked'), 0o700);
      }
    }
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'ends with an error, not as deleted, when a folder above the watched one can no longer be searched (EACCES)',
    async () => {
      const parent = temp();
      const dir = join(parent, 'watched');
      mkdirSync(join(dir, 'a'), { recursive: true });
      writeFileSync(join(dir, 'a', 'x.txt'), '');
      silentWatches();
      const { events, errors, ready } = start(dir, { tree: true });
      await ready;
      fs.chmodSync(parent, 0o600);
      try {
        await vi.waitFor(() => expect(errors.map((e) => e.code)).toEqual(['EACCES']), { timeout: 10_000 });
        expect(events).not.toContain('');
      } finally {
        fs.chmodSync(parent, 0o700);
      }
    }
  );
});

describe('a tree told of changes by one shared watch (#6517)', { timeout: 30_000 }, () => {
  /** fs.watch made silent, as `silentWatches`, recording each watch with the options it was made with. */
  function sharedWatches() {
    const made: Array<{ path: string; options: unknown; watch: SilentWatch }> = [];
    vi.spyOn(fs, 'watch').mockImplementation(((path: fs.PathLike, ...rest: unknown[]) => {
      const watch: SilentWatch = Object.assign(new EventEmitter(), { close: vi.fn() });
      const listener = rest.find((r) => typeof r === 'function');
      if (listener) watch.on('change', listener as (...args: unknown[]) => void);
      made.push({ path: String(path), options: typeof rest[0] === 'function' ? undefined : rest[0], watch });
      return watch;
    }) as unknown as typeof fs.watch);
    return made;
  }

  /** A tree of `n` folders, some nested, with a file in each. */
  function manyFolders(dir: string, n: number) {
    for (let i = 0; i < n; i++) {
      const folder = join(dir, `route-${i % 10}`, ...(i >= 10 ? [`child-${i}`] : []));
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, '+page.svelte'), String(i));
    }
  }

  it('makes one platform watch for the whole tree, and closing it closes only that one', async () => {
    // On macOS closing each folder's own watch waits while the system remakes its stream of watched paths, once for
    // every folder: a project's generated routes held the main process for most of a minute as it closed.
    const dir = temp();
    manyFolders(dir, 60);
    const made = sharedWatches();
    const { w, errors, ready } = start(dir, { tree: true, shared: true });
    await ready;
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ path: dir, options: { recursive: true } });
    w.close();
    expect(made[0].watch.close).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  });

  it('looks at what the shared watch tells of as the folder’s own watch would', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    const made = sharedWatches();
    const { events, errors, ready } = start(dir, { tree: true, shared: true });
    await ready;
    const told = made[0].watch;
    // A folder made deep in the tree, with a file already in it: told of by its path within the tree, it is watched and
    // what it holds reported.
    mkdirSync(join(dir, 'a', 'b', 'new'));
    writeFileSync(join(dir, 'a', 'b', 'new', 'early.txt'), '');
    told.emit('change', 'rename', join('a', 'b', 'new'));
    expect(events).toContain(join('a', 'b', 'new'));
    await vi.waitFor(() => expect(events).toContain(join('a', 'b', 'new', 'early.txt')), { timeout: 1500 });
    // A folder removed is forgotten with what was in it: made again, it is watched afresh.
    rmSync(join(dir, 'a'), { recursive: true });
    told.emit('change', 'rename', 'a');
    await settle(200);
    mkdirSync(join(dir, 'a'));
    writeFileSync(join(dir, 'a', 'again.txt'), '');
    events.length = 0;
    told.emit('change', 'rename', 'a');
    await vi.waitFor(() => expect(events).toContain(join('a', 'again.txt')), { timeout: 1500 });
    // Still one watch: none is made per folder.
    expect(made).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('still reports an in-place file edit the shared watch stays silent about', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'blog'));
    const file = join(dir, 'blog', '+page.svelte');
    writeFileSync(file, 'before');
    sharedWatches();
    const { events, errors, ready } = start(dir, { tree: true, shared: true });
    await ready;
    writeFileSync(file, 'after the edit');
    await vi.waitFor(() => expect(events).toContain(join('blog', '+page.svelte')), { timeout: 5000 });
    expect(errors).toEqual([]);
  });

  it('ends with the failure of the shared watch while the folder is still there', async () => {
    const dir = temp();
    const made = sharedWatches();
    const { w, errors, ready } = start(dir, { tree: true, shared: true });
    const closed = vi.fn();
    w.on('close', closed);
    await ready;
    made[0].watch.emit('error', Object.assign(new Error('EINVAL'), { code: 'EINVAL' }));
    await vi.waitFor(() => expect(errors.map((e) => e.code)).toEqual(['EINVAL']));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(made[0].watch.close).toHaveBeenCalledTimes(1);
  });

  it('tells of the folder itself going, once, and ends the watch', async () => {
    const dir = join(temp(), 'watched');
    mkdirSync(join(dir, 'a'), { recursive: true });
    const made = sharedWatches();
    const { w, events, errors, ready } = start(dir, { tree: true, shared: true });
    const closed = vi.fn();
    w.on('close', closed);
    await ready;
    rmSync(dir, { recursive: true });
    made[0].watch.emit('change', 'rename', '');
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(events.filter((e) => e === '')).toHaveLength(1);
    expect(made[0].watch.close).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  });

  it('reports a change in a folder the first read has not come to yet', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    const made = sharedWatches();
    const read = holdRead((path) => path === dir);
    const { events, errors, ready } = start(dir, { tree: true, shared: true });
    await read.held;
    // Made and gone again before the read comes to its folder: only the shared watch can tell of it.
    writeFileSync(join(dir, 'a', 'b', 'brief.txt'), '');
    made[0].watch.emit('change', 'rename', join('a', 'b', 'brief.txt'));
    rmSync(join(dir, 'a', 'b', 'brief.txt'));
    // Told at once, and the folder on the way to it told of by the watched folder above it, as that folder's watch would.
    expect(events).toEqual([join('a', 'b', 'brief.txt'), 'a']);
    read.release();
    await ready;
    expect(made).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('ends with the failure of a listener told of a change in a folder not watched yet, never throwing it', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    const made = sharedWatches();
    const read = holdRead((path) => path === dir);
    const failure = new Error('listener failed');
    const w = watchTree(
      dir,
      () => {
        throw failure;
      },
      { tree: true, shared: true }
    );
    watches.push(w);
    const errors: unknown[] = [];
    w.on('error', (e) => void errors.push(e));
    await read.held;
    expect(() => made[0].watch.emit('change', 'rename', join('a', 'b', 'brief.txt'))).not.toThrow();
    read.release();
    await vi.waitFor(() => expect(errors).toEqual([failure]));
    expect(made[0].watch.close).toHaveBeenCalledTimes(1);
  });

  it.runIf(process.platform === 'darwin')('reports changes in nested folders through the real shared watch', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    const { events, errors, ready } = start(dir, { tree: true, shared: true });
    await ready;
    // The poll's first read of a changed folder is held from now on, so only the shared watch can report.
    const read = holdRead(() => true);
    try {
      await untilWatching(dir, events);
      await reported(events, dir, join('a', 'b', 'page.json'));
      expect(errors).toEqual([]);
    } finally {
      read.release();
    }
  });
});
