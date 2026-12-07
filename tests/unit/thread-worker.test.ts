/**
 * The main process's task threads (#4276) as real `worker_threads`, started with the app's own options
 * (thread-pool.ts spawnThread) on the service run from source: memory moves without breaking Node's shared Buffer pool,
 * a thread sees no environment, a failure or a task's logging lets nothing of the task out, an aborted task's thread is
 * ended and the next task gets a new one, and an idle thread does not keep its process alive.
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createThreadPool, spawnThread, type ThreadHandle, type ThreadPool } from '../../src/main/thread-pool';
import { dedicatedBytes, type ThreadTask } from '../../src/main/thread-protocol';
import type handshake from '../../src/main/thread-tasks/handshake';

const FIXTURE = resolve('tests/unit/fixtures/thread-node-worker.ts');

let pool: ThreadPool | null = null;
const started: ThreadHandle[] = [];
afterEach(() => {
  pool?.stop();
  pool = null;
  started.length = 0;
});

function threads(size = 2) {
  pool = createThreadPool(
    () => {
      const t = spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'] });
      started.push(t);
      return t;
    },
    { size }
  );
  return pool;
}

const run = <O>(p: ThreadPool, task: string, signal?: AbortSignal) =>
  p.run<ThreadTask<null, O>>(task, { bytes: 1024, signal, prepare: () => ({ value: null }) });

describe('task threads', () => {
  it('moves the bytes it is given to the thread and back', async () => {
    const p = threads();
    const sent = new Uint8Array([3, 5, 8]);
    const out = await p.run<typeof handshake>('handshake', {
      bytes: 6,
      prepare: () => ({ value: { bytes: sent }, transfer: [sent] })
    });
    expect(sent.byteLength).toBe(0);
    expect(out.sum).toBe(16);
    expect([...out.bytes]).toEqual([3, 5, 8]);
    expect(out.url).toMatch(/\/src\/main\/thread-tasks\/handshake\.ts$/);
  });

  it('sends a copy of a pooled Buffer, leaving the pool and its other Buffers whole', async () => {
    const p = threads();
    const pooled = Buffer.from('abc');
    const neighbour = Buffer.from('xyz');
    const copy = dedicatedBytes(pooled);
    const out = await p.run<typeof handshake>('handshake', {
      bytes: 6,
      prepare: () => ({ value: { bytes: copy }, transfer: [copy] })
    });
    expect(out.sum).toBe(97 + 98 + 99);
    expect(copy.byteLength).toBe(0);
    expect(pooled.toString()).toBe('abc');
    expect(neighbour.toString()).toBe('xyz');
    expect(pooled.buffer.byteLength).toBeGreaterThan(0);
  });

  it('gives a thread no environment', async () => {
    expect(await run<string[]>(threads(), 'env')).toEqual([]);
  });

  it('answers a failure with its code alone', async () => {
    const p = threads();
    for (const [task, code] of [
      ['no-such-task', 'unknown-task'],
      ['throws', 'task-failed'],
      ['hostile', 'task-failed'],
      ['uncloneable', 'invalid-result']
    ]) {
      const error = await run(p, task).catch((e: unknown) => e);
      expect(error).toMatchObject({ name: 'ThreadTaskError', code });
      expect(JSON.stringify(error) + String(error)).not.toContain('hunter2');
    }
    // The thread that answered them all is still the only one.
    expect(started).toHaveLength(1);
    expect(await run(p, 'log')).toBe('logged');
  });

  it('ends the thread of an aborted running task, and runs the next task on a new one', async () => {
    const p = threads(1);
    const controller = new AbortController();
    const spinning = run(p, 'spin', controller.signal);
    // The thread is running the task once it has loaded it.
    await new Promise((r) => setTimeout(r, 500));
    controller.abort();
    await expect(spinning).rejects.toMatchObject({ name: 'AbortError' });
    expect(await run<string[]>(p, 'env')).toEqual([]);
    expect(started).toHaveLength(2);
  });

  it('lets its process exit while a thread waits for work, with nothing a task logged in its output', async () => {
    const script = `
      import { createThreadPool, spawnThread } from ${JSON.stringify(resolve('src/main/thread-pool.ts'))};
      const pool = createThreadPool(() => spawnThread(${JSON.stringify(FIXTURE)}, { execArgv: ['--import', 'tsx'] }), { size: 2 });
      const bytes = new Uint8Array([1, 2]);
      const out = await pool.run('handshake', { bytes: 4, prepare: () => ({ value: { bytes }, transfer: [bytes] }) });
      await pool.run('log', { bytes: 1, prepare: () => ({ value: null }) });
      console.log('sum', out.sum);
    `;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    const began = Date.now();
    const code = await new Promise<number | null>((done) => {
      // The idle time is 30 s: a thread or timer holding the process would keep it past this.
      const timer = setTimeout(() => (child.kill('SIGKILL'), done(null)), 20_000);
      child.on('exit', (c) => (clearTimeout(timer), done(c)));
    });
    expect({ code, out: out.trim(), err }).toEqual({ code: 0, out: 'sum 3', err: '' });
    expect(Date.now() - began).toBeLessThan(20_000);
  });
});
