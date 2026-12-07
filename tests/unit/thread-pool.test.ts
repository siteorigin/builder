/**
 * The main process's task threads (#4276), with stand-in threads whose replies, failures and exits each test gives
 * itself: threads start only when needed, up to the pool's size, and end when idle or stopped; tasks start in turn
 * within the byte budget, their input made only once admitted; and an aborted or failed task's bytes and thread are
 * given back only when its work has really stopped.
 */
import { markAsUntransferable } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createThreadPool, ThreadTaskError, type ThreadHandle, type ThreadPool, type ThreadRun } from '../../src/main/thread-pool';
import {
  dedicatedBytes,
  movable,
  transferList,
  type Payload,
  type ThreadReply,
  type ThreadRequest,
  type ThreadTask
} from '../../src/main/thread-protocol';

class FakeThread implements ThreadHandle {
  posted: Array<{ request: ThreadRequest; transfer: ArrayBuffer[] }> = [];
  listeners = new Map<string, Array<(x: never) => void>>();
  terminated = false;
  referenced = true;
  refuse = false;
  postMessage(request: ThreadRequest, transfer: ArrayBuffer[]) {
    if (this.refuse) throw new DOMException('could not be cloned', 'DataCloneError');
    // Read as postMessage reads it, so a getter in it runs while it is sent.
    structuredClone(request);
    this.posted.push({ request, transfer });
  }
  on(event: string, listener: (x: never) => void) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }
  emit(event: string, value?: unknown) {
    for (const l of this.listeners.get(event) ?? []) l(value as never);
  }
  /** Answer the last task sent. */
  reply(output: unknown, id = this.posted.at(-1)!.request.id) {
    this.emit('message', { id, ok: true, output } satisfies ThreadReply);
  }
  ref() {
    this.referenced = true;
  }
  unref() {
    this.referenced = false;
  }
  terminate() {
    this.terminated = true;
    return Promise.resolve(1);
  }
}

type Echo = ThreadTask<string, string>;

afterEach(() => {
  vi.useRealTimers();
});

function setup(opts: { size?: number; byteBudget?: number; idleMs?: number; queueLimit?: number } = {}) {
  const threads: FakeThread[] = [];
  const spawn = vi.fn(() => {
    const t = new FakeThread();
    threads.push(t);
    return t;
  });
  const pool = createThreadPool(spawn, { size: opts.size ?? 2, idleMs: opts.idleMs ?? 60_000, ...opts });
  /** A task whose input is made at once, recording that it was made. */
  const made: string[] = [];
  const run = (input: string, extra: Partial<ThreadRun<string>> = {}) =>
    pool.run<Echo>('echo', {
      bytes: 10,
      prepare: () => (made.push(input), { value: input }),
      ...extra
    });
  return { pool, threads, spawn, run, made };
}

/** Everything already due, including a task's input being made and sent. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A promise and the means to settle it from outside. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

const settled = async (p: Promise<unknown>) => {
  let state = 'pending';
  p.then(
    () => (state = 'resolved'),
    () => (state = 'rejected')
  );
  await tick();
  return state;
};

const inputs = (t: FakeThread) => t.posted.map((p) => p.request.input);

describe('threads', () => {
  it('starts none until a task, reuses a waiting one, and adds one per task at once up to its size', async () => {
    const { threads, spawn, run } = setup({ size: 3 });
    expect(spawn).not.toHaveBeenCalled();

    const first = run('a');
    await tick();
    expect(threads).toHaveLength(1);
    threads[0].reply('A');
    await expect(first).resolves.toBe('A');

    const second = run('b');
    await tick();
    expect(threads).toHaveLength(1);
    threads[0].reply('B');
    await expect(second).resolves.toBe('B');

    const many = ['c', 'd', 'e', 'f'].map((x) => run(x));
    await tick();
    expect(threads).toHaveLength(3);
    expect(threads.map((t) => t.posted.length)).toEqual([3, 1, 1]);
    // The fourth waits for the first thread to come free, and goes to it.
    threads[1].reply('D');
    await tick();
    expect(threads).toHaveLength(3);
    expect(inputs(threads[1])).toEqual(['d', 'f']);
    threads[0].reply('C');
    threads[2].reply('E');
    threads[1].reply('F');
    await expect(Promise.all(many)).resolves.toEqual(['C', 'D', 'E', 'F']);
  });

  it('gives a task to a waiting thread before starting one in an empty slot ahead of it', async () => {
    const { threads, run } = setup({ size: 2 });
    const both = [run('a'), run('b')];
    await tick();
    threads[0].reply('A');
    threads[1].reply('B');
    await Promise.all(both);
    threads[0].emit('exit', 0);
    const c = run('c');
    await tick();
    expect(threads).toHaveLength(2);
    expect(inputs(threads[1])).toEqual(['b', 'c']);
    threads[1].reply('C');
    await expect(c).resolves.toBe('C');
  });

  it('keeps a thread from holding the process open except while it runs a task', async () => {
    const { threads, run } = setup();
    const making = deferred<Payload<string>>();
    const task = run('a', { prepare: () => making.promise });
    await tick();
    expect(threads[0].referenced).toBe(false);
    making.resolve({ value: 'a' });
    await tick();
    expect(threads[0].referenced).toBe(true);
    threads[0].reply('A');
    await task;
    expect(threads[0].referenced).toBe(false);
  });

  it('ends a thread idle for the idle time, and starts another only once it has exited', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { threads, run } = setup({ size: 1, idleMs: 1000 });
    const task = run('a');
    await tick();
    threads[0].reply('A');
    await task;
    vi.advanceTimersByTime(999);
    expect(threads[0].terminated).toBe(false);
    vi.advanceTimersByTime(1);
    expect(threads[0].terminated).toBe(true);

    // Its slot is still the ending thread's: the next task waits for the exit.
    const next = run('b');
    await tick();
    expect(threads).toHaveLength(1);
    threads[0].emit('exit', 0);
    await tick();
    expect(threads).toHaveLength(2);
    threads[1].reply('B');
    await expect(next).resolves.toBe('B');
  });

  it('counts a thread’s idle time again from the end of each task', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { threads, run } = setup({ size: 1, idleMs: 1000 });
    const first = run('a');
    await tick();
    threads[0].reply('A');
    await first;
    vi.advanceTimersByTime(500);
    const second = run('b');
    await tick();
    threads[0].reply('B');
    await second;
    // Past the time the first task's idle wait would have ended, but not the second's.
    vi.advanceTimersByTime(501);
    expect(threads[0].terminated).toBe(false);
    vi.advanceTimersByTime(499);
    expect(threads[0].terminated).toBe(true);
  });
});

describe('bytes', () => {
  it('starts tasks in turn within the budget, a smaller one never passing a larger one ahead of it', async () => {
    const { threads, run, made } = setup({ size: 3, byteBudget: 100 });
    const a = run('a', { bytes: 60 });
    const b = run('b', { bytes: 50 });
    const c = run('c', { bytes: 10 });
    await tick();
    // b does not fit beside a, and c, which would, waits behind it.
    expect(made).toEqual(['a']);
    expect(threads).toHaveLength(1);
    threads[0].reply('A');
    await a;
    await tick();
    expect(made).toEqual(['a', 'b', 'c']);
    threads[0].reply('B');
    threads[1].reply('C');
    await expect(Promise.all([b, c])).resolves.toEqual(['B', 'C']);
  });

  it('refuses a task larger than the budget, or with no proper size, without making its input', async () => {
    const { spawn, run, made } = setup({ byteBudget: 100 });
    for (const bytes of [101, 0, -1, 1.5, Number.NaN, 2 ** 53]) {
      const error = await run('x', { bytes }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ThreadTaskError);
      expect((error as ThreadTaskError).code).toBe(bytes === 101 ? 'too-large' : 'invalid-input');
    }
    expect(made).toEqual([]);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('refuses a task once the line of waiting tasks is full', async () => {
    const { run } = setup({ size: 1, queueLimit: 2 });
    const running = run('a');
    await tick();
    const waiting = [run('b'), run('c')];
    await expect(run('d')).rejects.toMatchObject({ code: 'queue-full' });
    expect(await settled(running)).toBe('pending');
    expect(await Promise.all(waiting.map(settled))).toEqual(['pending', 'pending']);
  });

  it('holds a task’s bytes while its input is made, and gives them back when making it fails', async () => {
    const { threads, run, made } = setup({ size: 2, byteBudget: 100 });
    const making = deferred<Payload<string>>();
    const a = run('a', { bytes: 100, prepare: () => making.promise });
    const b = run('b', { bytes: 10 });
    await tick();
    expect(made).toEqual([]);
    making.reject(new Error('the file could not be read'));
    await expect(a).rejects.toThrow('the file could not be read');
    await tick();
    expect(made).toEqual(['b']);
    // The thread started for a is waiting, so b goes to it.
    expect(threads).toHaveLength(1);
    threads[0].reply('B');
    await expect(b).resolves.toBe('B');
  });
});

describe('aborts', () => {
  it('rejects a task whose signal has already aborted, starting nothing', async () => {
    const { spawn, run, made } = setup();
    const reason = new Error('no longer wanted');
    await expect(run('a', { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(spawn).not.toHaveBeenCalled();
    expect(made).toEqual([]);
  });

  it('drops a waiting task at once, letting the one behind it start while others still run', async () => {
    const { threads, run, made } = setup({ size: 2, byteBudget: 100 });
    const a = run('a', { bytes: 60 });
    const controller = new AbortController();
    const reason = new Error('no longer wanted');
    const b = run('b', { bytes: 50, signal: controller.signal });
    const c = run('c', { bytes: 10 });
    await tick();
    expect(made).toEqual(['a']);
    controller.abort(reason);
    await expect(b).rejects.toBe(reason);
    await tick();
    expect(made).toEqual(['a', 'c']);
    threads[1].reply('C');
    threads[0].reply('A');
    await expect(Promise.all([a, c])).resolves.toEqual(['A', 'C']);
  });

  it('is heard even when another listener stops the abort event going further', async () => {
    const { run } = setup({ size: 1 });
    const running = run('a');
    const controller = new AbortController();
    controller.signal.addEventListener('abort', (e) => e.stopImmediatePropagation());
    const b = run('b', { signal: controller.signal });
    await tick();
    controller.abort();
    expect(await settled(b)).toBe('rejected');
    expect(await settled(running)).toBe('pending');
  });

  it('rejects a running task at once, but keeps its thread and bytes until the thread has exited', async () => {
    const { threads, run, made } = setup({ size: 2, byteBudget: 100 });
    const controller = new AbortController();
    const reason = new Error('no longer wanted');
    const a = run('a', { bytes: 100, signal: controller.signal });
    await tick();
    controller.abort(reason);
    await expect(a).rejects.toBe(reason);
    expect(threads[0].terminated).toBe(true);

    // The answer it was already sending changes nothing, and b's input is not made while a's thread lives, though
    // another slot is free.
    threads[0].reply('A');
    const b = run('b', { bytes: 100 });
    await tick();
    expect(made).toEqual(['a']);
    expect(await settled(b)).toBe('pending');

    threads[0].emit('exit', 1);
    await tick();
    expect(made).toEqual(['a', 'b']);
    expect(threads).toHaveLength(2);
    // A late message from the old thread, or one for another task from the new one, is not b's answer.
    const id = threads[1].posted[0].request.id;
    threads[0].emit('message', { id, ok: true, output: 'stale' });
    threads[1].emit('message', { id: id + 1, ok: true, output: 'not b' });
    expect(await settled(b)).toBe('pending');
    threads[1].reply('B');
    await expect(b).resolves.toBe('B');
  });

  it('ends the thread of a task aborted while its input was being sent', async () => {
    const { threads, run } = setup({ size: 1 });
    const controller = new AbortController();
    const input = {
      get name() {
        controller.abort();
        return 'a';
      }
    };
    const a = run('a', { signal: controller.signal, prepare: () => ({ value: input as unknown as string }) });
    await expect(a).rejects.toMatchObject({ name: 'AbortError' });
    expect(threads[0].terminated).toBe(true);
    const b = run('b');
    await tick();
    expect(threads).toHaveLength(1);
    threads[0].emit('exit', 1);
    await tick();
    expect(inputs(threads[1])).toEqual(['b']);
  });

  it('aborts the making of a task’s input, keeps its bytes until that stops, and never sends what it made', async () => {
    const { threads, run, made } = setup({ size: 1, byteBudget: 100 });
    const controller = new AbortController();
    const reason = new Error('no longer wanted');
    const making = deferred<Payload<string>>();
    let seen: AbortSignal | undefined;
    const a = run('a', {
      bytes: 100,
      signal: controller.signal,
      prepare: (signal) => ((seen = signal), making.promise)
    });
    const b = run('b', { bytes: 100 });
    await tick();
    controller.abort(reason);
    await expect(a).rejects.toBe(reason);
    expect(seen?.reason).toBe(reason);
    await tick();
    expect(made).toEqual([]);

    making.resolve({ value: 'a' });
    await tick();
    expect(made).toEqual(['b']);
    // The thread never got a, was not ended for it, and takes b.
    expect(threads).toHaveLength(1);
    expect(threads[0].terminated).toBe(false);
    expect(inputs(threads[0])).toEqual(['b']);
    threads[0].reply('B');
    await expect(b).resolves.toBe('B');
  });

  it('never makes the input of a task aborted before its making began', async () => {
    const { threads, run } = setup({ size: 1 });
    const controller = new AbortController();
    const prepare = vi.fn(() => ({ value: 'a' }));
    const a = run('a', { signal: controller.signal, prepare });
    controller.abort();
    await expect(a).rejects.toMatchObject({ name: 'AbortError' });
    await tick();
    expect(prepare).not.toHaveBeenCalled();
    expect(threads[0].posted).toEqual([]);
  });

  it('takes its own listener off the caller’s signal once the task is over', async () => {
    const { threads, run } = setup();
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const a = run('a', { signal: controller.signal });
    await tick();
    threads[0].reply('A');
    await a;
    const listener = add.mock.calls.find(([type]) => type === 'abort')?.[1];
    expect(listener).toBeTypeOf('function');
    expect(remove).toHaveBeenCalledWith('abort', listener);
  });
});

describe('failures', () => {
  it.each(['unknown-task', 'task-failed', 'invalid-result'] as const)('rejects with the thread’s failure code %s', async (code) => {
    const { threads, run } = setup();
    const a = run('a');
    await tick();
    threads[0].emit('message', { id: threads[0].posted[0].request.id, ok: false, code });
    await expect(a).rejects.toMatchObject({ name: 'ThreadTaskError', code });
    // The thread is fine and takes the next task.
    const b = run('b');
    await tick();
    expect(threads[0].terminated).toBe(false);
    threads[0].reply('B');
    await expect(b).resolves.toBe('B');
  });

  it.each(['error', 'messageerror'])(
    'fails the task of a thread that reports %s, ends it, and gives its share back only when it has exited',
    async (event) => {
      const { threads, run, made } = setup({ size: 2, byteBudget: 100 });
      const a = run('a', { bytes: 100 });
      await tick();
      threads[0].emit(event, Object.assign(new Error('heap out of memory'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }));
      await expect(a).rejects.toMatchObject({ code: 'worker-failed' });
      expect(threads[0].terminated).toBe(true);
      const b = run('b', { bytes: 100 });
      await tick();
      expect(made).toEqual(['a']);
      threads[0].emit('exit', 1);
      await tick();
      expect(made).toEqual(['a', 'b']);
      threads[1].reply('B');
      await expect(b).resolves.toBe('B');
    }
  );

  it('fails a task whose thread exits while it runs', async () => {
    const { threads, run } = setup();
    const a = run('a');
    await tick();
    threads[0].emit('exit', 0);
    await expect(a).rejects.toMatchObject({ code: 'worker-failed' });
  });

  it.each(['exits first', 'input made first'])(
    'fails a task whose thread crashes while its input is made, holding its bytes until both are over (%s)',
    async (order) => {
      const { threads, run, made } = setup({ size: 2, byteBudget: 100 });
      const making = deferred<Payload<string>>();
      let seen: AbortSignal | undefined;
      const a = run('a', { bytes: 100, prepare: (signal) => ((seen = signal), making.promise) });
      await tick();
      threads[0].emit('error', new Error('the script could not load'));
      await expect(a).rejects.toMatchObject({ code: 'worker-failed' });
      // The input is no longer wanted.
      expect(seen?.reason).toMatchObject({ code: 'worker-failed' });
      const b = run('b', { bytes: 100 });
      const steps = [() => threads[0].emit('exit', 1), () => making.resolve({ value: 'a' })];
      if (order === 'input made first') steps.reverse();
      steps[0]();
      await tick();
      expect(made).toEqual([]);
      steps[1]();
      await tick();
      expect(made).toEqual(['b']);
      expect(threads[0].posted).toEqual([]);
      threads[1].reply('B');
      await expect(b).resolves.toBe('B');
    }
  );

  it('refuses an input that cannot be sent, keeping the thread for the next task', async () => {
    const { threads, run } = setup({ size: 1 });
    const a = run('a');
    await tick();
    threads[0].refuse = true;
    const b = run('b');
    await tick();
    threads[0].reply('A', 1);
    await a;
    await expect(b).rejects.toMatchObject({ code: 'invalid-input' });
    threads[0].refuse = false;
    const c = run('c');
    await tick();
    expect(threads).toHaveLength(1);
    expect(threads[0].terminated).toBe(false);
    threads[0].reply('C');
    await expect(c).resolves.toBe('C');
  });

  it('refuses to move a pooled Buffer or a slice, leaving it whole', async () => {
    const { threads, pool } = setup();
    const pooled = Buffer.from('abc');
    const slice = new Uint8Array(new ArrayBuffer(16), 4, 4);
    for (const view of [pooled, slice]) {
      const error = await pool
        .run<ThreadTask<Uint8Array, number>>('sum', { bytes: 10, prepare: () => ({ value: view, transfer: [view] }) })
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'invalid-input' });
    }
    expect(pooled.toString()).toBe('abc');
    expect(slice.byteLength).toBe(4);
    expect(threads[0].posted).toEqual([]);
  });

  it('fails a task whose thread cannot be started, and tries again for the next', async () => {
    let fail = true;
    const thread = new FakeThread();
    const pool = createThreadPool(
      () => {
        if (fail) throw new Error('no thread');
        return thread;
      },
      { size: 1, byteBudget: 10 }
    );
    await expect(pool.run<Echo>('echo', { bytes: 10, prepare: () => ({ value: 'a' }) })).rejects.toMatchObject({ code: 'worker-failed' });
    fail = false;
    const b = pool.run<Echo>('echo', { bytes: 10, prepare: () => ({ value: 'b' }) });
    await tick();
    thread.reply('B');
    await expect(b).resolves.toBe('B');
  });
});

describe('trim', () => {
  it('ends only the threads with nothing to do, keeps a running task’s, and starts a thread again for the next task', async () => {
    const { pool, threads, spawn, run } = setup({ size: 3 });
    const first = run('a');
    const second = run('b');
    const third = run('c');
    await tick();
    threads[0].reply('a');
    threads[2].reply('c');
    await expect(first).resolves.toBe('a');
    await expect(third).resolves.toBe('c');
    pool.trim();
    // Both threads that answered end; the one still running its task does not.
    expect(threads.map((t) => t.terminated)).toEqual([true, false, true]);
    threads[0].emit('exit', 1);
    threads[2].emit('exit', 1);
    threads[1].reply('b');
    await expect(second).resolves.toBe('b');
    // The running thread is free again and takes the next task, so nothing new starts.
    const fourth = run('d');
    await tick();
    expect(spawn).toHaveBeenCalledTimes(3);
    threads[1].reply('d');
    await expect(fourth).resolves.toBe('d');
    pool.trim();
    expect(threads[1].terminated).toBe(true);
    threads[1].emit('exit', 1);
    const fifth = run('e');
    await tick();
    expect(spawn).toHaveBeenCalledTimes(4);
    threads[3].reply('e');
    await expect(fifth).resolves.toBe('e');
  });
});

describe('stop', () => {
  it('refuses every task, waiting, being made or running, ends every thread, and starts nothing after', async () => {
    const { pool, threads, spawn, run } = setup({ size: 2 });
    const making = deferred<Payload<string>>();
    let seen: AbortSignal | undefined;
    const running = run('a');
    const preparing = run('b', { prepare: (signal) => ((seen = signal), making.promise) });
    const waiting = run('c');
    await tick();
    pool.stop();
    pool.stop();
    for (const p of [running, preparing, waiting]) await expect(p).rejects.toMatchObject({ code: 'stopped' });
    expect(seen?.reason).toMatchObject({ code: 'stopped' });
    expect(threads.map((t) => t.terminated)).toEqual([true, true]);
    making.resolve({ value: 'b' });
    await tick();
    expect(threads[1].posted).toEqual([]);
    for (const t of threads) t.emit('exit', 1);
    await expect(run('d')).rejects.toMatchObject({ code: 'stopped' });
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('ends a thread that was still being started when the pool stopped', async () => {
    let pool: ThreadPool | null = null;
    const thread = new FakeThread();
    pool = createThreadPool(
      () => {
        pool!.stop();
        return thread;
      },
      { size: 1 }
    );
    await expect(pool.run<Echo>('echo', { bytes: 1, prepare: () => ({ value: 'a' }) })).rejects.toMatchObject({ code: 'stopped' });
    expect(thread.terminated).toBe(true);
    await tick();
    expect(thread.posted).toEqual([]);
  });
});

describe('moving memory', () => {
  it('moves only a view spanning the whole of an attached, fixed, unshared ArrayBuffer of its own', () => {
    expect(movable(new Uint8Array(8))).toBe(true);
    expect(movable(Buffer.alloc(8))).toBe(true);
    expect(movable(new DataView(new ArrayBuffer(8)))).toBe(true);
    // Node's shared pool, part of a larger buffer, shared memory.
    expect(movable(Buffer.from('abc'))).toBe(false);
    expect(movable(new Uint8Array(new ArrayBuffer(8), 2))).toBe(false);
    expect(movable(new Uint8Array(new SharedArrayBuffer(8)))).toBe(false);
    // Marked as not to be moved, whole as it is.
    const marked = new Uint8Array(8);
    markAsUntransferable(marked.buffer);
    expect(movable(marked)).toBe(false);
    // Already moved.
    const gone = new Uint8Array(4);
    structuredClone(gone.buffer, { transfer: [gone.buffer] });
    expect(movable(gone)).toBe(false);
    // Able to grow.
    const Growable = ArrayBuffer as unknown as new (length: number, opts: { maxByteLength: number }) => ArrayBuffer;
    expect(movable(new Uint8Array(new Growable(8, { maxByteLength: 16 })))).toBe(false);
  });

  it('copies a view that cannot move into one that can, exactly its own bytes, and keeps one that can', () => {
    const pooled = Buffer.from('abc');
    const copy = dedicatedBytes(pooled);
    expect(copy).not.toBe(pooled);
    expect(movable(copy)).toBe(true);
    expect([...copy]).toEqual([97, 98, 99]);
    copy[0] = 0;
    expect(pooled.toString()).toBe('abc');

    const whole = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const part = dedicatedBytes(new Uint16Array(whole.buffer, 2, 2));
    expect([...part]).toEqual([3, 4, 5, 6]);
    expect(part.buffer.byteLength).toBe(4);

    const offset = dedicatedBytes(new DataView(whole.buffer, 1, 2));
    expect(offset).toBeInstanceOf(Uint8Array);
    expect([...offset]).toEqual([2, 3]);

    const own = new Uint8Array(4);
    expect(dedicatedBytes(own)).toBe(own);
    const view = new DataView(new ArrayBuffer(4));
    const bytes = dedicatedBytes(view);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.buffer).toBe(view.buffer);
  });

  it('lists each buffer once, in order, and throws for one that cannot move', () => {
    const one = new Uint8Array(4);
    const two = new Uint8Array(8);
    const list = transferList([one, two, new Uint16Array(one.buffer)]);
    expect(list).toHaveLength(2);
    expect(list[0]).toBe(one.buffer);
    expect(list[1]).toBe(two.buffer);
    expect(() => transferList([Buffer.from('abc')])).toThrow(TypeError);
  });
});
