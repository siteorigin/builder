/**
 * The shared store of website tools (#3826): one install per lock, set up once per app data folder for every project
 * that asks for it, published whole or not at all, and removed once no project has used it for a while. The install
 * and the check that one is whole are the app's (manager.ts); here they are stand-ins that write a file per package.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENTRY_STAMP, STORE_UNUSED_MS, ToolsStore, type ToolsStoreHooks } from '../../src/main/runtime/tools-store';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const DAY = 24 * 60 * 60 * 1000;

let root = '';
let now = 0;
/** Each install the store asked for: the folder it ran in, whether for a seed, and what ends it (`finish`, or `fail`). */
let installs: Array<{
  dir: string;
  signal: AbortSignal;
  seed: boolean;
  finish: () => void;
  fail: (e: Error) => void;
  say: (line: string) => void;
}> = [];
/** Each seed's entry put in place, with the native modules handed over to load (hooks.seeded). */
let seeded: Array<{ dir: string; natives: string[] }> = [];
/** Folders a project is served from now. */
let used = new Set<string>();
/** Whether the next installs leave a whole install (their stand-in check passes). */
let whole = true;

/** An install that writes the lock's key as its contents once finished, and stops when its signal aborts. */
const hooks: ToolsStoreHooks = {
  install: (dir, onLine, signal, _key, seed) =>
    new Promise<string[]>((resolve, reject) => {
      onLine(`installing in ${dir}`);
      const finish = () => {
        const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8')) as { key: string };
        mkdirSync(join(dir, 'node_modules'), { recursive: true });
        writeFileSync(join(dir, 'node_modules', 'whole'), whole ? lock.key : 'part');
        resolve(['node_modules/native/binding.node']);
      };
      signal.addEventListener('abort', () => reject(new Error('Canceled')), { once: true });
      installs.push({ dir, signal, seed, finish, fail: reject, say: onLine });
    }),
  serves: async (dir, key) =>
    existsSync(join(dir, 'node_modules', 'whole')) && readFileSync(join(dir, 'node_modules', 'whole'), 'utf8') === key,
  inUse: (dir) => used.has(dir),
  seeded: (dir, natives) => void seeded.push({ dir, natives }),
  now: () => now
};
const files = (key: string) => ({ 'package.json': '{"name":"site"}', 'package-lock.json': JSON.stringify({ key }) });
const make = () => new ToolsStore(root, hooks);
const entries = () => (existsSync(join(root, 'entries')) ? readdirSync(join(root, 'entries')).sort() : []);
const folder = (name: string) => (existsSync(join(root, name)) ? readdirSync(join(root, name)) : []);
/** Until the store has asked for `n` installs. */
const asked = (n: number) => vi.waitFor(() => expect(installs).toHaveLength(n));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'so-tools-store-'));
  now = Date.UTC(2026, 11, 6);
  installs = [];
  seeded = [];
  used = new Set();
  whole = true;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the shared store of website tools', () => {
  it('installs a lock once for every project that asks for it, and never again for the same app data folder', async () => {
    const store = make();
    const lines: string[][] = [[], []];
    const first = store.acquire(A, files(A), (l) => lines[0].push(l));
    const second = store.acquire(A, files(A), (l) => lines[1].push(l));
    await asked(1);
    installs[0].finish();
    const [one, two] = await Promise.all([first, second]);
    expect(one).toEqual({ root: join(root, 'entries', A), installed: true, natives: ['node_modules/native/binding.node'] });
    expect(two).toEqual(one);
    // Both waiting projects are told how it goes.
    expect(lines[0]).toEqual([`installing in ${installs[0].dir}`]);
    expect(lines[1]).toEqual(lines[0]);
    expect(entries()).toEqual([A]);
    expect(existsSync(join(root, 'entries', A, ENTRY_STAMP))).toBe(true);
    expect(folder('staging')).toEqual([]);
    // Found there by a later project, and by the store of the next launch: nothing installed, nothing native to load.
    expect(await store.acquire(A, files(A), () => undefined)).toEqual({ root: one.root, installed: false, natives: [] });
    expect(await make().acquire(A, files(A), () => undefined)).toEqual({ root: one.root, installed: false, natives: [] });
    expect(await make().lookup(A)).toBe(one.root);
    expect(installs).toHaveLength(1);
  });

  it('installs each lock as an entry of its own, from the package files it was asked with', async () => {
    const store = make();
    const a = store.acquire(A, files(A), () => undefined);
    const b = store.acquire(B, files(B), () => undefined);
    await asked(2);
    expect(installs.map((i) => JSON.parse(readFileSync(join(i.dir, 'package-lock.json'), 'utf8')).key).sort()).toEqual([A, B]);
    // Each from the manifest it was asked with too.
    expect(installs.map((i) => readFileSync(join(i.dir, 'package.json'), 'utf8'))).toEqual(['{"name":"site"}', '{"name":"site"}']);
    installs.forEach((i) => i.finish());
    expect((await a).root).not.toBe((await b).root);
    expect(entries()).toEqual([A, B]);
    expect(await store.lookup(B)).toBe(join(root, 'entries', B));
    expect(() => store.entry('../elsewhere')).toThrow();
  });

  it('keeps installing for the projects still waiting when one stops waiting', async () => {
    const store = make();
    const stop = new AbortController();
    const told: string[][] = [[], []];
    const leaving = store.acquire(A, files(A), (l) => told[0].push(l), stop.signal);
    const staying = store.acquire(A, files(A), (l) => told[1].push(l));
    await asked(1);
    stop.abort();
    await expect(leaving).rejects.toThrow('Canceled');
    expect(installs[0].signal.aborted).toBe(false);
    // Only those still waiting are told how it goes from then on.
    installs[0].say('added 120 packages');
    expect(told[0]).not.toContain('added 120 packages');
    expect(told[1]).toContain('added 120 packages');
    installs[0].finish();
    expect((await staying).root).toBe(join(root, 'entries', A));
    expect(entries()).toEqual([A]);
  });

  it('stops the install once no project waits on it, publishes nothing, and installs anew for the next', async () => {
    const store = make();
    const stop = new AbortController();
    const only = store.acquire(A, files(A), () => undefined, stop.signal);
    await asked(1);
    stop.abort();
    await expect(only).rejects.toThrow('Canceled');
    expect(installs[0].signal.aborted).toBe(true);
    // Asked again while the stopped one is still ending: a fresh install, once it has.
    const again = store.acquire(A, files(A), () => undefined);
    await asked(2);
    expect(installs[1].dir).not.toBe(installs[0].dir);
    installs[1].finish();
    expect((await again).root).toBe(join(root, 'entries', A));
    await vi.waitFor(() => expect(folder('staging')).toEqual([]));
  });

  it('publishes nothing once the last project waiting gives up while the install is checked', async () => {
    let checked: ((whole: boolean) => void) | null = null;
    const slow: ToolsStoreHooks = {
      ...hooks,
      serves: (dir, key) => (dir.includes('staging') ? new Promise<boolean>((r) => (checked = r)) : hooks.serves(dir, key))
    };
    const store = new ToolsStore(root, slow);
    const stop = new AbortController();
    const only = store.acquire(A, files(A), () => undefined, stop.signal);
    await asked(1);
    installs[0].finish();
    await vi.waitFor(() => expect(checked).not.toBeNull());
    stop.abort();
    await expect(only).rejects.toThrow('Canceled');
    checked!(true);
    await vi.waitFor(() => expect(folder('staging')).toEqual([]));
    expect(entries()).toEqual([]);
  });

  it('never publishes an install that failed or is not whole, and installs again when next asked', async () => {
    const store = make();
    const failing = store.acquire(A, files(A), () => undefined);
    await asked(1);
    installs[0].fail(new Error('npm error code ENOTFOUND'));
    await expect(failing).rejects.toThrow('ENOTFOUND');
    expect(entries()).toEqual([]);
    expect(folder('staging')).toEqual([]);
    whole = false;
    const part = store.acquire(A, files(A), () => undefined);
    await asked(2);
    installs[1].finish();
    await expect(part).rejects.toThrow('could not be set up');
    expect(entries()).toEqual([]);
    expect(folder('staging')).toEqual([]);
    whole = true;
    const good = store.acquire(A, files(A), () => undefined);
    await asked(3);
    installs[2].finish();
    expect((await good).root).toBe(join(root, 'entries', A));
  });

  it('replaces an entry that is no longer whole, the old one moved out of the way first', async () => {
    const store = make();
    const first = store.acquire(A, files(A), () => undefined);
    await asked(1);
    installs[0].finish();
    await first;
    writeFileSync(join(root, 'entries', A, 'node_modules', 'whole'), 'damaged');
    expect(await store.lookup(A)).toBeNull();
    const again = store.acquire(A, files(A), () => undefined);
    await asked(2);
    installs[1].finish();
    expect((await again).root).toBe(join(root, 'entries', A));
    expect(readFileSync(join(root, 'entries', A, 'node_modules', 'whole'), 'utf8')).toBe(A);
    await vi.waitFor(() => expect(folder('trash')).toEqual([]));
  });

  describe('set up ahead of any project (a seed, #4393)', () => {
    it('sets the entry up from what the app has to hand, and a project asking meanwhile waits on that same work', async () => {
      const store = make();
      const hold = new AbortController();
      const seed = store.seed(A, files(A), hold.signal);
      await asked(1);
      expect(installs[0].seed).toBe(true);
      expect(store.seeding(A)).toBe(true);
      const lines: string[] = [];
      const project = store.acquire(A, files(A), (l) => lines.push(l));
      // The form closes as the editor opens: the project still waits on the copy, which goes on.
      hold.abort();
      await expect(seed).rejects.toThrow('Canceled');
      expect(installs[0].signal.aborted).toBe(false);
      installs[0].say('copied');
      installs[0].finish();
      const got = await project;
      expect(got).toEqual({ root: join(root, 'entries', A), installed: true, natives: [] });
      expect(lines).toEqual(['copied']);
      // Its native modules handed over once, as the entry went in place: the project has none left to load.
      expect(seeded).toEqual([{ dir: got.root, natives: ['node_modules/native/binding.node'] }]);
      expect(installs).toHaveLength(1);
      expect(store.seeds).toBe(false);
    });

    it('hands the native modules over once when the seed alone waits, and gives it none to load itself', async () => {
      const store = make();
      const seed = store.seed(A, files(A), new AbortController().signal);
      await asked(1);
      installs[0].finish();
      expect(await seed).toEqual({ root: join(root, 'entries', A), installed: true, natives: [] });
      expect(seeded).toHaveLength(1);
      // Found there by the project after it: nothing installed, nothing to load, nothing handed over again.
      expect(await store.acquire(A, files(A), () => undefined)).toEqual({ root: join(root, 'entries', A), installed: false, natives: [] });
      expect(seeded).toHaveLength(1);
    });

    it('stops once its hold ends with no project waiting, publishes nothing, and a later seed starts anew', async () => {
      const store = make();
      const hold = new AbortController();
      const seed = store.seed(A, files(A), hold.signal);
      await asked(1);
      hold.abort();
      await expect(seed).rejects.toThrow('Canceled');
      expect(installs[0].signal.aborted).toBe(true);
      await vi.waitFor(() => expect(folder('staging')).toEqual([]));
      expect(entries()).toEqual([]);
      const again = store.seed(A, files(A), new AbortController().signal);
      await asked(2);
      installs[1].finish();
      expect((await again)?.root).toBe(join(root, 'entries', A));
      expect(seeded).toHaveLength(1);
    });

    it('never joins a project’s own setup, which then stops with that project as before', async () => {
      const store = make();
      const stop = new AbortController();
      const project = store.acquire(A, files(A), () => undefined, stop.signal);
      await asked(1);
      expect(installs[0].seed).toBe(false);
      expect(await store.seed(A, files(A), new AbortController().signal)).toBeNull();
      expect(store.seeding(A)).toBe(false);
      stop.abort();
      await expect(project).rejects.toThrow('Canceled');
      // Nothing of the seed's kept it going for the seed alone.
      expect(installs[0].signal.aborted).toBe(true);
      expect(installs).toHaveLength(1);
    });

    it('leaves a project that joined a seed that failed to set the entry up anew, as any project would', async () => {
      const store = make();
      const hold = new AbortController();
      const seed = store.seed(A, files(A), hold.signal);
      await asked(1);
      const early = store.acquire(A, files(A), () => undefined);
      installs[0].fail(new Error('the shipped tools would not copy'));
      // One asking just as it failed, before what it staged is gone, joins it and is set up anew too.
      const late = store.acquire(A, files(A), () => undefined);
      await expect(seed).rejects.toThrow('would not copy');
      await asked(2);
      // Set up by a project's own install (npm, when the copy fails again), and only once for both.
      expect(installs[1].seed).toBe(false);
      installs[1].finish();
      expect((await early).root).toBe(join(root, 'entries', A));
      expect((await late).root).toBe(join(root, 'entries', A));
      expect((await early).natives).toEqual(['node_modules/native/binding.node']);
      expect(installs).toHaveLength(2);
      expect(seeded).toEqual([]);
      expect(folder('staging')).toEqual([]);
    });

    it('stops the setup a failed seed left to a project when that project gives up, though the seed’s hold is still on', async () => {
      const store = make();
      const hold = new AbortController();
      void store.seed(A, files(A), hold.signal).catch(() => undefined);
      await asked(1);
      const stop = new AbortController();
      const project = store.acquire(A, files(A), () => undefined, stop.signal);
      installs[0].fail(new Error('the shipped tools would not copy'));
      await asked(2);
      stop.abort();
      await expect(project).rejects.toThrow('Canceled');
      // The project's own install (npm) never runs on for the seed.
      expect(installs[1].signal.aborted).toBe(true);
      expect(hold.signal.aborted).toBe(false);
      await vi.waitFor(() => expect(folder('staging')).toEqual([]));
      expect(entries()).toEqual([]);
    });

    it('stops every seed as the app quits, whoever waits on it, and settles once what each staged is gone', async () => {
      const store = make();
      const seed = store.seed(A, files(A), new AbortController().signal);
      await asked(1);
      const project = store.acquire(A, files(A), () => undefined);
      // A project's own setup of another entry is none of the quit's.
      const other = store.acquire(B, files(B), () => undefined);
      await asked(2);
      expect(store.seeds).toBe(true);
      await store.endSeeds();
      // Settled only once what the seed staged is gone.
      expect(folder('staging')).toEqual([installs[1].dir.split(/[\\/]/).pop()]);
      expect(store.seeds).toBe(false);
      expect(installs[0].signal.aborted).toBe(true);
      expect(installs[1].signal.aborted).toBe(false);
      await expect(seed).rejects.toThrow('Canceled');
      // Stopped outright, never set up anew for the project.
      await expect(project).rejects.toThrow('Canceled');
      expect(installs).toHaveLength(2);
      installs[1].finish();
      expect((await other).root).toBe(join(root, 'entries', B));
      // None starts from then on, until the quit is called off.
      expect(await store.seed(A, files(A), new AbortController().signal)).toBeNull();
      expect(installs).toHaveLength(2);
      store.resumeSeeds();
      const again = store.seed(A, files(A), new AbortController().signal);
      await asked(3);
      installs[2].finish();
      expect((await again)?.root).toBe(join(root, 'entries', A));
    });

    it('starts a seed asked for while the last is still stopping once that has gone, and none once the app quits', async () => {
      const store = make();
      const first = new AbortController();
      void store.seed(A, files(A), first.signal).catch(() => undefined);
      await asked(1);
      // The form closes, and opens again while the copy it started is still being stopped: the new one waits for it.
      first.abort();
      const reopened = store.seed(A, files(A), new AbortController().signal);
      await asked(2);
      expect(installs[0].signal.aborted).toBe(true);
      expect(installs[1].seed).toBe(true);
      installs[1].finish();
      expect((await reopened)?.root).toBe(join(root, 'entries', A));
      // The same again for another lock, with the app quitting while the next one waits: it never starts.
      const second = new AbortController();
      void store.seed(B, files(B), second.signal).catch(() => undefined);
      await asked(3);
      second.abort();
      const queued = store.seed(B, files(B), new AbortController().signal);
      await store.endSeeds();
      expect(await queued).toBeNull();
      expect(installs).toHaveLength(3);
      expect(folder('staging')).toEqual([]);
      expect(entries()).toEqual([A]);
    });

    it('seeds a lock no more once a seed of it failed, while a project still sets it up', async () => {
      const store = make();
      const seed = store.seed(A, files(A), new AbortController().signal);
      await asked(1);
      installs[0].fail(new Error('the shipped tools would not copy'));
      await expect(seed).rejects.toThrow('would not copy');
      expect(await store.seed(A, files(A), new AbortController().signal)).toBeNull();
      expect(installs).toHaveLength(1);
      // One stopped is no failure: another lock's seed stopped by its form is seeded again.
      const stop = new AbortController();
      const stopped = store.seed(B, files(B), stop.signal);
      await asked(2);
      stop.abort();
      await expect(stopped).rejects.toThrow('Canceled');
      const again = store.seed(B, files(B), new AbortController().signal);
      await asked(3);
      installs[2].finish();
      expect((await again)?.root).toBe(join(root, 'entries', B));
      // A project sets the failed one up as it always has.
      const project = store.acquire(A, files(A), () => undefined);
      await asked(4);
      expect(installs[3].seed).toBe(false);
      installs[3].finish();
      expect((await project).root).toBe(join(root, 'entries', A));
      // Still never seeded, set up or not.
      expect(await store.seed(A, files(A), new AbortController().signal)).toBeNull();
      expect(installs).toHaveLength(4);
    });
  });

  describe('removing what no project uses', () => {
    /** An entry of `key`, installed and last used `age` ago. */
    const entry = async (store: ToolsStore, key: string, age: number) => {
      const got = store.acquire(key, files(key), () => undefined);
      await vi.waitFor(() => expect(installs.length).toBeGreaterThan(0));
      installs.shift()!.finish();
      const { root: dir } = await got;
      const then = new Date(now - age);
      utimesSync(join(dir, ENTRY_STAMP), then, then);
      return dir;
    };

    it('removes entries unused for the grace period, keeps recent ones and those a project or copy is served by', async () => {
      const store = make();
      // A month: 31 days unused goes, 29 days stays.
      const old = await entry(store, A, 31 * DAY);
      const recent = await entry(store, B, 29 * DAY);
      const busy = await entry(store, 'c'.repeat(64), 90 * DAY);
      used.add(busy);
      // Left by installs and removals a crash interrupted.
      mkdirSync(join(root, 'staging', '1-abc', 'node_modules'), { recursive: true });
      mkdirSync(join(root, 'trash', '1-def'), { recursive: true });
      expect(await store.sweep()).toEqual([A]);
      expect(existsSync(old)).toBe(false);
      expect(existsSync(recent) && existsSync(busy)).toBe(true);
      expect(folder('staging')).toEqual([]);
      await vi.waitFor(() => expect(folder('trash')).toEqual([]));
      // Removed, it is installed again by the next project that needs it.
      const again = store.acquire(A, files(A), () => undefined);
      await asked(1);
      installs[0].finish();
      expect((await again).root).toBe(old);
    });

    it('counts a project’s use, so an entry used again is kept', async () => {
      const store = make();
      const dir = await entry(store, A, STORE_UNUSED_MS + DAY);
      await store.touch(A, true);
      expect(await store.sweep()).toEqual([]);
      expect(existsSync(dir)).toBe(true);
      // At most once an hour unless asked: a use just noted is not written again.
      const then = new Date(now - STORE_UNUSED_MS - DAY);
      utimesSync(join(dir, ENTRY_STAMP), then, then);
      await store.touch(A);
      expect(await store.sweep()).toEqual([A]);
    });

    it('never removes an entry a project is waiting on, nor an install under way', async () => {
      const store = make();
      await entry(store, A, STORE_UNUSED_MS + DAY);
      // Looked for by a project while the sweep runs: the project gets it.
      let found!: (v: boolean) => void;
      const slow: ToolsStoreHooks = {
        ...hooks,
        serves: (dir, key) => new Promise((r) => (found = (v) => r(v && dir.length > 0 && key.length > 0)))
      };
      const racing = new ToolsStore(root, slow);
      const acquiring = racing.acquire(A, files(A), () => undefined);
      expect(await racing.retire(A, { unusedFor: STORE_UNUSED_MS })).toBe(false);
      found(true);
      expect((await acquiring).natives).toEqual([]);
      expect(entries()).toEqual([A]);
      // An install in staging is never cleared by a sweep.
      const installing = store.acquire(B, files(B), () => undefined);
      await asked(1);
      await store.sweep();
      expect(existsSync(installs[0].dir)).toBe(true);
      installs[0].finish();
      expect((await installing).root).toBe(join(root, 'entries', B));
    });

    it('lets a project asking for an entry being removed wait, then install it again', async () => {
      const store = make();
      await entry(store, A, 0);
      const retiring = store.retire(A);
      const again = store.acquire(A, files(A), () => undefined);
      expect(await retiring).toBe(true);
      await asked(1);
      installs[0].finish();
      expect((await again).natives).toEqual(['node_modules/native/binding.node']);
      expect(entries()).toEqual([A]);
    });
  });
});
