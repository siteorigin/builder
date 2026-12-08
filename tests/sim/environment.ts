/**
 * Everything a simulated run reads that would otherwise differ between runs or machines (#4574), pinned for the run
 * and put back after it: the clock and timers, every source of randomness (temporary file names, lock tokens, IDs,
 * History entry IDs), the computer's name, the process ID and whether a process is alive, the cloud-file checks (a
 * program run on macOS), and the website the session generates beside the documents, which reads the theme's files
 * from the real disk and is not what the simulator tests: the canonical documents, their journal and History are.
 */
import { vi } from 'vitest';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import type { Random } from './random';

const require = createRequire(import.meta.url);

/** The simulated clock starts here: 2026-01-01T00:00:00.000Z. */
export const EPOCH_MS = Date.UTC(2026, 0, 1);
export const SIM_HOST = 'simulated-host';
export const SIM_PID = 424242;

type Restore = () => void;
type WebCrypto = typeof globalThis.crypto;

function swap<T extends object, K extends keyof T>(obj: T, key: K, value: T[K], undo: Restore[]) {
  const was = Object.getOwnPropertyDescriptor(obj, key);
  Object.defineProperty(obj, key, { value, writable: true, configurable: true, enumerable: was?.enumerable ?? true });
  undo.push(() => (was ? Object.defineProperty(obj, key, was) : delete obj[key]));
}

function uuidOf(r: Random): `${string}-${string}-${string}-${string}-${string}` {
  const b = r.fill(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Buffer.from(b).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Pin the run's environment. `ids` feeds the IDs the app makes for what it stores (newId, History entries); `bytes`
 * the random bytes of temporary names, lock tokens and saved copies: separate streams, so a temporary file more or
 * less never changes which IDs the edits get. Returns the function that puts everything back.
 */
export async function pinEnvironment(ids: Random, bytes: Random): Promise<Restore> {
  if (vi.isFakeTimers()) throw new Error('The simulator runs its own clock: it cannot start while fake timers are already in use.');
  const undo: Restore[] = [];
  try {
    vi.useFakeTimers({ now: EPOCH_MS, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    undo.push(() => vi.useRealTimers());

    // Runs last on the way out, once every built-in module's own functions are back, so named imports of them (which
    // copy the module's functions when synchronized) get the real ones again.
    undo.push(() => syncBuiltinESMExports());
    const crypto = require('node:crypto') as typeof import('node:crypto') & Record<string, unknown>;
    swap(
      crypto,
      'randomBytes',
      ((size: number, cb?: (e: Error | null, b: Buffer) => void) => {
        const out = Buffer.from(bytes.fill(new Uint8Array(size)));
        if (cb) queueMicrotask(() => cb(null, out));
        return out;
      }) as typeof crypto.randomBytes,
      undo
    );
    swap(crypto, 'randomUUID', (() => uuidOf(bytes)) as typeof crypto.randomUUID, undo);
    const web = globalThis.crypto as WebCrypto & Record<string, unknown>;
    swap(
      web,
      'getRandomValues',
      (<T extends ArrayBufferView | null>(array: T): T => {
        if (array) ids.fill(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
        return array;
      }) as WebCrypto['getRandomValues'],
      undo
    );
    swap(web, 'randomUUID', (() => uuidOf(ids)) as WebCrypto['randomUUID'], undo);
    swap(Math, 'random', () => ids.uint32() / 0x100000000, undo);

    const os = require('node:os') as typeof import('node:os');
    swap(os, 'hostname', () => SIM_HOST, undo);
    syncBuiltinESMExports();

    swap(process, 'pid', SIM_PID, undo);
    // Only this run's own process is alive: a lock left by any other process ID on this computer is a stale one.
    swap(
      process,
      'kill',
      ((pid: number, signal?: string | number) => {
        if (signal !== 0 && signal !== undefined) throw new Error('The simulator sends no signals.');
        if (pid === SIM_PID) return true;
        throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH', errno: -3, syscall: 'kill' });
      }) as typeof process.kill,
      undo
    );

    const { cloudFiles, setCloudFiles } = await import('../../src/main/runtime/cloud-files');
    const previous = cloudFiles();
    setCloudFiles({
      cloudOnly: async () => false,
      keepLocal: async () => false,
      marked: async () => null,
      cloudOnlyFiles: async () => [],
      download: async () => true
    });
    undo.push(() => setCloudFiles(previous));

    // The website's files are left out: generating them reads the theme's files from the real disk, and the canonical
    // documents' save (the journal, the documents, History, the revision) is what is simulated.
    const { ProjectSession } = await import('../../src/main/project/session');
    const proto = ProjectSession.prototype as unknown as Record<string, unknown>;
    swap(proto, 'generate', () => new Map<string, string>(), undo);
    swap(proto, 'publishGeneratedNow', async () => [], undo);
  } catch (e) {
    for (const u of undo.reverse()) u();
    throw e;
  }
  return () => {
    for (const u of undo.reverse()) u();
  };
}

const realSetImmediate = globalThis.setImmediate;

/** Let every promise and immediate already queued run, by waiting a turn of the event loop several times. */
export async function drain(turns = 3) {
  for (let i = 0; i < turns; i++) await new Promise<void>((r) => realSetImmediate(r));
}

/**
 * Wait for `work` to finish, letting only the simulated clock move it on: after the queued work runs, the next timer
 * the session set (a retried rename's wait, a lock claim's) fires, until it settles. A command that is still waiting
 * after `limit` timers is a simulator failure, not an outcome.
 */
export async function settle<T>(work: Promise<T>, limit = 400): Promise<T> {
  let done = false;
  let value: { ok: true; v: T } | { ok: false; e: unknown } | undefined;
  work.then(
    (v) => ((done = true), (value = { ok: true, v })),
    (e: unknown) => ((done = true), (value = { ok: false, e }))
  );
  for (let i = 0; ; i++) {
    await drain();
    if (done) break;
    if (i >= limit) throw new Error(`A simulated command never finished after ${limit} timers.`);
    if (!vi.getTimerCount()) {
      // Nothing to wait for but work already queued: give it more turns before calling it stuck.
      await drain(20);
      if (done) break;
      if (!vi.getTimerCount()) throw new Error('A simulated command is waiting on something that will never come (no timer is pending).');
    }
    await vi.advanceTimersToNextTimerAsync();
  }
  if (value!.ok) return value!.v;
  throw value!.e;
}
