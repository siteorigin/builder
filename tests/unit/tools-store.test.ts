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
/** Each install the store asked for: the folder it ran in, and what ends it (`finish`, or `fail`). */
let installs: Array<{ dir: string; signal: AbortSignal; finish: () => void; fail: (e: Error) => void; say: (line: string) => void }> = [];
/** Folders a project is served from now. */
let used = new Set<string>();
/** Whether the next installs leave a whole install (their stand-in check passes). */
let whole = true;

/** An install that writes the lock's key as its contents once finished, and stops when its signal aborts. */
const hooks: ToolsStoreHooks = {
  install: (dir, onLine, signal) =>
    new Promise<string[]>((resolve, reject) => {
      onLine(`installing in ${dir}`);
      const finish = () => {
        const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8')) as { key: string };
        mkdirSync(join(dir, 'node_modules'), { recursive: true });
        writeFileSync(join(dir, 'node_modules', 'whole'), whole ? lock.key : 'part');
        resolve(['node_modules/native/binding.node']);
      };
      signal.addEventListener('abort', () => reject(new Error('Canceled')), { once: true });
      installs.push({ dir, signal, finish, fail: reject, say: onLine });
    }),
  serves: async (dir, key) =>
    existsSync(join(dir, 'node_modules', 'whole')) && readFileSync(join(dir, 'node_modules', 'whole'), 'utf8') === key,
  inUse: (dir) => used.has(dir),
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
