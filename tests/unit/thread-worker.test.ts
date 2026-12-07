/**
 * The main process's task threads (#4276): the thread's service on a real message channel, answering a failure with
 * its code alone; and real `worker_threads`, started with the app's own options (thread-pool.ts spawnThread) on the
 * service run from source: memory moves both ways without breaking Node's shared Buffer pool, a thread sees no
 * environment, nothing a task writes reaches the output, an aborted task's thread is ended and the next task gets a
 * new one, and an idle thread does not keep its process alive.
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MessageChannel, type Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { createThreadPool, spawnThread, type ThreadHandle, type ThreadPool } from '../../src/main/thread-pool';
import { dedicatedBytes, movable, type ThreadReply, type ThreadRequest, type ThreadTask } from '../../src/main/thread-protocol';
import { serveTasks } from '../../src/main/thread-service';
import handshake from '../../src/main/thread-tasks/handshake';

const FIXTURE = resolve('tests/unit/fixtures/thread-node-worker.ts');

describe('the thread’s service', () => {
  /** The service on one end of a real channel, with `tasks`; `ask` posts requests and gathers the replies. */
  function serve(tasks: Record<string, ThreadTask<never, unknown>>) {
    const { port1, port2 } = new MessageChannel();
    const ran: string[] = [];
    serveTasks(port1, (name) =>
      Object.hasOwn(tasks, name)
        ? Promise.resolve(((input: never) => (ran.push(name), tasks[name](input))) as ThreadTask<unknown, unknown>)
        : undefined
    );
    const replies: ThreadReply[] = [];
    port2.on('message', (m: ThreadReply) => replies.push(m));
    const ask = async (requests: unknown[], last: number) => {
      for (const r of requests) port2.postMessage(r);
      while (!replies.some((r) => r.id === last)) await new Promise((done) => setTimeout(done, 5));
      return replies;
    };
    const close = () => (port1.close(), port2.close());
    return { ask, ran, close };
  }

  it('answers a failure with its code alone, whatever the task threw or returned', async () => {
    const { ask, close } = serve({
      throws: () => {
        throw Object.assign(new Error('the secret is hunter2'), { secret: 'hunter2' });
      },
      hostile: () => {
        throw {
          get message(): string {
            throw new Error('hunter2');
          }
        };
      },
      uncloneable: () => ({ value: () => 'hunter2' }),
      unmovable: () => ({ value: 'hunter2', transfer: [Buffer.from('hunter2')] }),
      ok: () => ({ value: 'fine' })
    });
    try {
      const replies = await ask(
        ['throws', 'hostile', 'uncloneable', 'unmovable', 'missing', 'ok'].map(
          (task, i) => ({ id: i + 1, task, input: null }) satisfies ThreadRequest
        ),
        6
      );
      expect([...replies].sort((a, b) => a.id - b.id)).toEqual([
        { id: 1, ok: false, code: 'task-failed' },
        { id: 2, ok: false, code: 'task-failed' },
        { id: 3, ok: false, code: 'invalid-result' },
        { id: 4, ok: false, code: 'invalid-result' },
        { id: 5, ok: false, code: 'unknown-task' },
        { id: 6, ok: true, output: 'fine' }
      ]);
    } finally {
      close();
    }
  });

  it('ignores a request that is not numbered as the pool numbers its tasks', async () => {
    const { ask, ran, close } = serve({ ok: () => ({ value: 'fine' }) });
    try {
      const replies = await ask(
        [
          ...[0, -1, 1.5, Number.NaN, 2 ** 53, '1', null].map((id) => ({ id, task: 'ok', input: null })),
          { id: 7, task: 'ok', input: null }
        ],
        7
      );
      expect(replies).toEqual([{ id: 7, ok: true, output: 'fine' }]);
      expect(ran).toEqual(['ok']);
    } finally {
      close();
    }
  });

  it('runs the handshake task, moving back its own copy of what it was given', async () => {
    const out = await handshake({ bytes: Buffer.from('abc') });
    expect(out.value.sum).toBe(97 + 98 + 99);
    expect(out.transfer).toEqual([out.value.bytes]);
    expect(movable(out.value.bytes)).toBe(true);
  });
});

let pool: ThreadPool | null = null;
const started: ThreadHandle[] = [];
afterEach(() => {
  pool?.stop();
  pool = null;
  started.length = 0;
});

function threads(size = 2, env?: Record<string, string>) {
  pool = createThreadPool(
    () => {
      const t = spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'], ...(env ? { env } : {}) });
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
  it('moves the bytes it is given to the thread, and its answer back', async () => {
    const p = threads(1);
    const sent = new Uint8Array([3, 5, 8]);
    const out = await p.run<typeof handshake>('handshake', {
      bytes: 6,
      prepare: () => ({ value: { bytes: sent }, transfer: [sent] })
    });
    expect(sent.byteLength).toBe(0);
    expect(out.sum).toBe(16);
    expect([...out.bytes]).toEqual([3, 5, 8]);
    expect(out.url).toMatch(/\/src\/main\/thread-tasks\/handshake\.ts$/);

    // What a task moves back is no longer the thread's.
    const back = await p.run<ThreadTask<{ bytes: Uint8Array }, Uint8Array>>('keep', {
      bytes: 6,
      prepare: () => {
        const bytes = new Uint8Array([1, 2, 3]);
        return { value: { bytes }, transfer: [bytes] };
      }
    });
    expect([...back]).toEqual([1, 2, 3]);
    expect(await run<number>(p, 'kept')).toBe(0);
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

  it('gives a thread no environment but what it is started with', async () => {
    process.env.SITEORIGIN_TEST_PARENT = 'set';
    try {
      expect(await run<string[]>(threads(), 'env')).toEqual([]);
      pool!.stop();
      expect(await run<string[]>(threads(1, { SITEORIGIN_TEST_GIVEN: '1' }), 'env')).toEqual(['SITEORIGIN_TEST_GIVEN']);
    } finally {
      delete process.env.SITEORIGIN_TEST_PARENT;
    }
  });

  it('ends the thread of an aborted running task, and runs the next task on a new one', async () => {
    const p = threads(1);
    const controller = new AbortController();
    const spinning = run(p, 'spin', controller.signal);
    // Abort once the thread is really busy with it, or fail at once if the task ended before it began.
    const busy = new Promise<void>((resolve) => {
      const check = () =>
        started[0] ? (started[0] as Worker).on('message', (m) => m?.started === 'spin' && resolve()) : setTimeout(check, 5);
      check();
    });
    await Promise.race([busy, spinning.then(() => Promise.reject(new Error('the spin ended')))]);
    controller.abort();
    await expect(spinning).rejects.toMatchObject({ name: 'AbortError' });
    expect(await run<string[]>(p, 'env')).toEqual([]);
    expect(started).toHaveLength(2);
  });

  /** A process that runs a handshake and the logging task on threads of its own, then has nothing left to do. */
  async function child(mode: 'quiet' | 'loud') {
    const script = `
      import { createThreadPool, spawnThread } from ${JSON.stringify(pathToFileURL(resolve('src/main/thread-pool.ts')).href)};
      const env = process.argv[1] === 'loud' ? { SITEORIGIN_TEST_LOUD: '1' } : {};
      const pool = createThreadPool(() => spawnThread(${JSON.stringify(FIXTURE)}, { execArgv: ['--import', 'tsx'], env }), { size: 2 });
      const bytes = new Uint8Array([1, 2]);
      const out = await pool.run('handshake', { bytes: 4, prepare: () => ({ value: { bytes }, transfer: [bytes] }) });
      await pool.run('log', { bytes: 1, prepare: () => ({ value: null }) });
      process.stdout.write('sum ' + out.sum + '\\n');
    `;
    // Colour settings would add escape codes to its output, or a warning when both are set.
    const env = { ...process.env };
    delete env.FORCE_COLOR;
    delete env.NO_COLOR;
    const proc = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, mode], {
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    let answered = 0;
    proc.stdout.on('data', (d) => {
      out += d;
      if (!answered && out.includes('sum')) answered = Date.now();
    });
    proc.stderr.on('data', (d) => (err += d));
    const code = await new Promise<number | null>((done, fail) => {
      // Starting two loaders and a thread takes a while on a busy machine; a thread or timer holding the process would
      // keep it to this deadline.
      const timer = setTimeout(() => (proc.kill('SIGKILL'), done(null)), 45_000);
      proc.on('error', fail);
      // Its output is all in once its streams have closed.
      proc.on('close', (c) => (clearTimeout(timer), done(c)));
    });
    return { code, out, err, idle: answered ? Date.now() - answered : null };
  }

  it('lets its process exit while a thread waits for work, with nothing a task wrote in its output', async () => {
    const quiet = await child('quiet');
    expect({ code: quiet.code, out: quiet.out.trim(), err: quiet.err }).toEqual({ code: 0, out: 'sum 3', err: '' });
    // Exiting does not wait for the idle threads to end (30 s).
    expect(quiet.idle).toBeLessThan(10_000);

    // The same task with its thread's output left on is heard.
    const loud = await child('loud');
    expect(loud.code).toBe(0);
    expect(loud.out + loud.err).toContain('hunter2');
  }, 120_000);
});
