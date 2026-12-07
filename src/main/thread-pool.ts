/**
 * Task threads for the main process (#4276): pure JavaScript work too heavy for the main process's event loop (hashing,
 * compression, parsing) runs on a few `worker_threads`, which share the main process and cost a fraction of the memory
 * a utility process does. Native code, Vite and Git keep their own utility processes (media, runtime and Git workers).
 *
 * - **Threads.** None runs until a task needs one. A task goes to a thread that is waiting if there is one, else to a
 *   new thread while there are fewer than the pool's size, else it waits its turn. A thread with nothing to do for the
 *   idle time ends, and every thread ends when the pool stops (the app is quitting).
 * - **Memory.** Each task names the most memory it holds at once (`bytes`: its input, its output, and anything it
 *   unpacks on the way), and the pool runs tasks only while their bytes together stay within its budget. A task's input
 *   is made (`prepare`) only once its bytes are reserved, so a caller handing over a thousand files reads each only when
 *   its turn comes. Tasks start in the order they were asked for: a large one is never passed over by smaller ones, so
 *   it is never starved. A task larger than the whole budget is refused, and so is one asked for while the line is full.
 * - **Aborts.** A task aborted while waiting is dropped. One aborted while its input is being made, or while it runs,
 *   rejects at once with the signal's reason, but its bytes and its thread stay taken until that work has really
 *   stopped: a thread running a task cannot be interrupted, so it is ended, and its share is given back when it has
 *   exited. A thread that fails or crashes is treated the same way, and its task is never run again, since its input
 *   may already have moved.
 */
import { addAbortListener } from 'node:events';
import { Worker, type WorkerOptions } from 'node:worker_threads';
import { transferList, type Payload, type ThreadFailure, type ThreadReply, type ThreadRequest, type ThreadTask } from './thread-protocol';

/** The memory tasks may hold at once, across all threads. */
export const THREAD_BYTE_BUDGET = 128 * 1024 * 1024;
/** How long a thread waits for another task before it ends. */
export const THREAD_IDLE_MS = 30_000;
/** How many tasks may wait for their turn. */
export const THREAD_QUEUE_LIMIT = 256;

/**
 * What every task thread starts with: no environment (so nothing of the app's settings or keys) and none of the main
 * process's flags. Its heap is capped, so a task that runs away fails alone rather than taking the main process's
 * memory with it. Its output goes nowhere (thread-service.ts silenceOutput); not by taking its output here
 * (`stdout: true`), which would keep a process holding even an idle thread from ever exiting.
 */
export const THREAD_OPTIONS = {
  env: {},
  execArgv: [],
  resourceLimits: { maxOldGenerationSizeMb: 128 },
  name: 'SiteOrigin task'
} satisfies WorkerOptions;

/** A thread as the pool uses it: Node's Worker, or a stand-in in tests. */
export interface ThreadHandle {
  postMessage(request: ThreadRequest, transfer: ArrayBuffer[]): void;
  on(event: 'message', listener: (reply: ThreadReply) => void): unknown;
  /** The thread failed (an uncaught error, running out of memory) or a reply could not be read: an exit follows. */
  on(event: 'error' | 'messageerror', listener: (error: unknown) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  ref(): void;
  unref(): void;
  terminate(): unknown;
}

/** A thread of `file` (the built thread-worker.js) with THREAD_OPTIONS, overridden by `options`. */
export function spawnThread(file: string, options: WorkerOptions = {}): ThreadHandle {
  return new Worker(file, { ...THREAD_OPTIONS, ...options });
}

export type ThreadTaskErrorCode = 'too-large' | 'queue-full' | 'stopped' | 'invalid-input' | 'worker-failed' | ThreadFailure;

/** Why a task gave no output, other than its own abort (which rejects with the signal's reason). */
export class ThreadTaskError extends Error {
  readonly code: ThreadTaskErrorCode;
  constructor(code: ThreadTaskErrorCode, message: string) {
    super(message);
    this.name = 'ThreadTaskError';
    this.code = code;
  }
}

/** How a task is asked for. */
export interface ThreadRun<I> {
  /**
   * The most memory the task holds at once, in bytes: its input as made, any copy of it, what it unpacks or builds, and
   * its output. A task must keep to it (a decompression, say, stopping at its limit), since the pool can only count it.
   */
  bytes: number;
  signal?: AbortSignal;
  /**
   * Makes the task's input, once its bytes are reserved and a thread is free; the signal aborts with the task, and
   * with its thread failing or the pool stopping. Until then a waiting task holds only this function, so it should
   * hold what finds the input (a path, an id), not the input itself. The views listed in `transfer` move to the
   * thread; every other view in the input is copied, together with all of the buffer it is a view of, so list every
   * view, each made with `dedicatedBytes` (see thread-protocol.ts). A Buffer arrives as a plain Uint8Array.
   */
  prepare: (signal: AbortSignal) => Payload<I> | Promise<Payload<I>>;
}

/** Any task's type, for `run`'s type argument: `typeof import('./thread-tasks/name').default`. */
export type AnyThreadTask = ThreadTask<never, unknown>;

export interface ThreadPool {
  /** Run the task named `task` (its module's name in thread-tasks/). Rejects with a ThreadTaskError, or an abort's reason. */
  run<T extends AnyThreadTask>(task: string, run: ThreadRun<Parameters<T>[0]>): Promise<Awaited<ReturnType<T>>['value']>;
  /**
   * End every thread that has no task now, rather than at its idle time: a burst of work is over (the theme packs are
   * loaded) and its threads would only hold memory. A task asked for later starts a thread again.
   */
  trim(): void;
  /** End every thread and refuse every task, waiting or running, for good (the app is quitting). */
  stop(): void;
}

interface Job {
  id: number;
  task: string;
  bytes: number;
  prepare: ThreadRun<unknown>['prepare'];
  /** Aborts the making of its input once the task ends unanswered: its caller's abort, its thread failing, or a stop. */
  preparing: AbortController;
  state: 'waiting' | 'preparing' | 'running' | 'done';
  settled: boolean;
  resolve(value: unknown): void;
  reject(reason: unknown): void;
  /** Takes the caller's abort listener off its signal. */
  unlisten(): void;
}

interface Slot {
  worker: ThreadHandle | null;
  /**
   * The task whose bytes this slot holds: having its input made, running, or ended while its input was still being
   * made or while its thread was still to exit.
   */
  job: Job | null;
  /** The thread was told to end: the slot takes no task until it has exited. */
  ending: boolean;
  idle: ReturnType<typeof setTimeout> | null;
}

export function createThreadPool(
  spawn: () => ThreadHandle,
  opts: { size: number; byteBudget?: number; idleMs?: number; queueLimit?: number }
): ThreadPool {
  const budget = opts.byteBudget ?? THREAD_BYTE_BUDGET;
  const idleMs = opts.idleMs ?? THREAD_IDLE_MS;
  const queueLimit = opts.queueLimit ?? THREAD_QUEUE_LIMIT;
  const slots: Slot[] = Array.from({ length: Math.max(1, Math.floor(opts.size)) }, () => ({
    worker: null,
    job: null,
    ending: false,
    idle: null
  }));
  const waiting: Job[] = [];
  let reserved = 0;
  let nextId = 0;
  let stopped = false;

  const stoppedError = () => new ThreadTaskError('stopped', 'The task threads have stopped.');

  const settle = (job: Job, ok: boolean, value: unknown) => {
    if (job.settled) return;
    job.settled = true;
    job.unlisten();
    if (ok) job.resolve(value);
    else {
      // Whatever ended the task, its input is no longer wanted.
      job.preparing.abort(value);
      job.reject(value);
    }
  };

  const clearIdle = (slot: Slot) => {
    if (slot.idle) clearTimeout(slot.idle);
    slot.idle = null;
  };

  /** Tell the slot's thread to end; the slot stays taken until it has exited. */
  const end = (slot: Slot) => {
    clearIdle(slot);
    const w = slot.worker;
    if (!w || slot.ending) return;
    slot.ending = true;
    try {
      void Promise.resolve(w.terminate()).catch(() => undefined);
    } catch {
      // Already ending.
    }
  };

  /**
   * Give back the bytes of the slot's task, once it is done with them: its result given, and neither its input still
   * being made nor its thread still to exit.
   */
  const release = (slot: Slot) => {
    const job = slot.job;
    if (!job || job.state === 'preparing' || slot.ending) return;
    job.state = 'done';
    reserved -= job.bytes;
    slot.job = null;
  };

  const armIdle = (slot: Slot) => {
    const w = slot.worker;
    if (stopped || slot.idle || !w || slot.job || slot.ending) return;
    slot.idle = setTimeout(() => {
      slot.idle = null;
      if (slot.worker === w && !slot.job && !slot.ending) end(slot);
    }, idleMs);
    slot.idle.unref?.();
  };

  /** Start every waiting task that fits, in order. */
  const pump = () => {
    while (!stopped && waiting.length) {
      const job = waiting[0];
      if (reserved + job.bytes > budget) break;
      // A waiting thread before a new one.
      const slot = slots.find((s) => s.worker && !s.job && !s.ending) ?? slots.find((s) => !s.worker && !s.job);
      if (!slot) break;
      waiting.shift();
      start(slot, job);
    }
    for (const s of slots) armIdle(s);
  };

  /** The slot's task is over (answered, failed or aborted): free its share if it can be, and start what can go next. */
  const finish = (slot: Slot) => {
    release(slot);
    if (!slot.job && !slot.ending) slot.worker?.unref();
    pump();
  };

  const attach = (slot: Slot, w: ThreadHandle) => {
    // Every event of a thread the slot no longer holds, or of a task already over, is ignored.
    w.on('message', (reply) => {
      const job = slot.job;
      if (slot.worker !== w || slot.ending || !job || job.state !== 'running' || reply?.id !== job.id) return;
      if (reply.ok) settle(job, true, reply.output);
      else settle(job, false, new ThreadTaskError(reply.code, `The task ${job.task} failed in its thread (${reply.code}).`));
      finish(slot);
    });
    const fail = () => {
      if (slot.worker !== w) return;
      if (slot.job) settle(slot.job, false, new ThreadTaskError('worker-failed', `The thread running ${slot.job.task} failed.`));
      end(slot);
    };
    w.on('error', fail);
    w.on('messageerror', fail);
    w.on('exit', () => {
      if (slot.worker !== w) return;
      if (slot.job) settle(slot.job, false, new ThreadTaskError('worker-failed', `The thread running ${slot.job.task} ended.`));
      clearIdle(slot);
      slot.worker = null;
      slot.ending = false;
      release(slot);
      pump();
    });
  };

  const start = (slot: Slot, job: Job) => {
    clearIdle(slot);
    slot.job = job;
    reserved += job.bytes;
    job.state = 'preparing';
    let w = slot.worker;
    if (!w) {
      try {
        w = spawn();
      } catch {
        settle(job, false, new ThreadTaskError('worker-failed', 'A task thread could not be started.'));
        job.state = 'done';
        release(slot);
        return;
      }
      slot.worker = w;
      attach(slot, w);
      // A thread keeps the process alive only while it runs a task.
      w.unref();
      // Stopped while it was being started (by something its start set off): the task is already refused.
      if (stopped) end(slot);
    }
    const thread = w;
    // Made in a later turn, so a caller's code never runs inside the pool's own bookkeeping.
    void Promise.resolve().then(async () => {
      let payload: Payload<unknown> | undefined;
      try {
        if (!job.settled) payload = await job.prepare(job.preparing.signal);
      } catch (error) {
        settle(job, false, error);
      }
      dispatch(slot, thread, job, payload);
    });
  };

  const dispatch = (slot: Slot, w: ThreadHandle, job: Job, payload: Payload<unknown> | undefined) => {
    // Failed, aborted or stopped, or its thread failed, while its input was being made: the input is dropped.
    if (job.settled || stopped || slot.worker !== w || slot.ending) {
      // Each of those has already given the task its answer; this one only stands in should any not have.
      settle(job, false, stopped ? stoppedError() : new ThreadTaskError('worker-failed', `The thread for ${job.task} ended.`));
      job.state = 'done';
      finish(slot);
      return;
    }
    try {
      const transfer = transferList(payload!.transfer ?? []);
      w.ref();
      job.state = 'running';
      w.postMessage({ id: job.id, task: job.task, input: payload!.value }, transfer);
    } catch {
      // Nothing was sent: the thread is still free.
      settle(job, false, new ThreadTaskError('invalid-input', `The input of ${job.task} cannot be sent to a thread.`));
      job.state = 'done';
      finish(slot);
      return;
    }
    // Aborted while its input was being copied (a getter in it can run anything): the thread already has it, so ends.
    if (job.settled) end(slot);
  };

  const abort = (job: Job, reason: unknown) => {
    if (job.settled) return;
    const i = waiting.indexOf(job);
    settle(job, false, reason);
    if (i >= 0) {
      waiting.splice(i, 1);
      job.state = 'done';
      pump();
      return;
    }
    const slot = slots.find((s) => s.job === job);
    // A running task cannot be interrupted: its thread is ended, and its share given back when it has exited.
    if (slot && job.state === 'running') end(slot);
  };

  return {
    run<T extends AnyThreadTask>(task: string, run: ThreadRun<Parameters<T>[0]>): Promise<Awaited<ReturnType<T>>['value']> {
      return new Promise((resolve, reject) => {
        const { bytes, signal } = run;
        if (stopped) return reject(stoppedError());
        if (signal?.aborted) return reject(signal.reason);
        if (!Number.isSafeInteger(bytes) || bytes <= 0)
          return reject(new ThreadTaskError('invalid-input', `The task ${task} must name its bytes, a whole number above 0.`));
        if (bytes > budget)
          return reject(
            new ThreadTaskError('too-large', `The task ${task} needs ${bytes} bytes, more than the ${budget} task threads have.`)
          );
        if (waiting.length >= queueLimit)
          return reject(new ThreadTaskError('queue-full', `The task ${task} cannot wait: ${queueLimit} tasks are already waiting.`));
        const job: Job = {
          id: ++nextId,
          task,
          bytes,
          prepare: run.prepare as Job['prepare'],
          preparing: new AbortController(),
          state: 'waiting',
          settled: false,
          resolve: resolve as (value: unknown) => void,
          reject,
          unlisten: () => undefined
        };
        if (signal) {
          // Heard even when another of the signal's listeners stops the event going further.
          const listening = addAbortListener(signal, () => abort(job, signal.reason));
          job.unlisten = () => listening[Symbol.dispose]();
        }
        waiting.push(job);
        pump();
      });
    },
    trim() {
      for (const slot of slots) if (slot.worker && !slot.job && !slot.ending) end(slot);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const job of waiting.splice(0)) {
        job.state = 'done';
        settle(job, false, stoppedError());
      }
      for (const slot of slots) {
        if (slot.job) settle(slot.job, false, stoppedError());
        end(slot);
      }
    }
  };
}
