/**
 * The main process's side of code intelligence (#4627): the questions the code workspace asks about a project's own
 * JavaScript and TypeScript, answered one at a time by a TypeScript language service in a utility process of its own
 * (worker.ts), so a slow answer never holds up the editor's main process and nothing of the project runs in it.
 *
 * The worker starts with the first question and ends once it has had nothing to do for a while, or when the code
 * workspace stops (the project closing or switching, Developer mode turned off, the editor gone). Questions wait their
 * turn, a person's (completions, hover, signature help) ahead of the background check (diagnostics), and a newer
 * question of the same kind about the same file takes the place of one still waiting (newer as the editor asked them,
 * whatever order they arrive in). Nothing is ever thrown: a question the worker cannot answer in time, or one asked as it
 * fails, is answered `unavailable`, and the worker is ended. Building the project's graph gets a new worker's time,
 * whenever it happens (a changed config or package makes it again). A
 * worker that keeps failing (crashing or timing out several times within a minute) is not started again for that
 * opening of the project: the editor carries on without code intelligence until the project is opened again.
 */
import { INTERACTIVE_KINDS, type CodeIntelQuery, type CodeIntelReply } from '@shared/code-intel';
import type { CodeIntelRequest, CodeIntelWorkerReply } from './protocol';
import type { CodeIntelProject } from './service';

/** A worker process as the client uses it: Electron's UtilityProcess, or a stand-in in tests. */
export interface CodeIntelWorkerHandle {
  postMessage(message: CodeIntelRequest): void;
  on(event: 'message', listener: (message: CodeIntelWorkerReply) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  /** A fatal error in the worker (an exit follows), or the worker having started. */
  on(event: 'error' | 'spawn', listener: () => void): unknown;
  /** False when the process has not started yet, or has already ended. */
  kill(): boolean;
}

export interface CodeIntelClient {
  /**
   * Ask `query` about a file of `project`, in the opening `opening` of it (the code workspace's key for one opening of
   * a project). A question in another opening than the last ends the worker and forgets the last opening's failures.
   * `order` is when the editor asked, among the opening's questions (by default, when it arrives here): a question older
   * than one already asked of the same kind about the same file is superseded by it. Never rejects.
   */
  ask(opening: string, project: CodeIntelProject, query: CodeIntelQuery, order?: number): Promise<CodeIntelReply>;
  /** End the worker, answering every question in flight or waiting `unavailable`. The opening's failures are kept. */
  stop(): void;
}

export interface CodeIntelClientOptions {
  /** How long a worker's first question may take, its start and the project's first graph included. */
  coldMs?: number;
  /** How long each later question may take. */
  warmMs?: number;
  /** How long a worker with nothing to do is kept. */
  idleMs?: number;
  /** How long a question may wait its turn. */
  queueMs?: number;
  /** The most questions waiting at once. */
  maxQueued?: number;
  /** Failures within `windowMs` that stop the worker being started again for the opening. */
  failures?: number;
  windowMs?: number;
}

/** A worker's first question builds the project's graph from nothing, which a large project on a slow disk takes a while for. */
export const COLD_MS = 15_000;
export const WARM_MS = 5_000;
export const IDLE_MS = 60_000;
export const QUEUE_MS = 15_000;
export const MAX_QUEUED = 16;
export const BREAKER_FAILURES = 3;
export const BREAKER_WINDOW_MS = 60_000;

const UNAVAILABLE = {
  slow: 'Code intelligence took too long to answer.',
  crashed: 'Code intelligence stopped unexpectedly.',
  failed: 'Code intelligence could not answer that.',
  busy: 'Code intelligence is busy. Try again in a moment.',
  stopped: 'Code intelligence stopped.',
  tripped: 'Code intelligence stopped after failing several times in a row. It starts again when the project is opened again.'
} as const;

const unavailable = (message: string): CodeIntelReply => ({ ok: false, reason: 'unavailable', message });
const superseded: CodeIntelReply = { ok: false, reason: 'superseded', message: 'A newer question took this one’s place.' };

interface Waiting {
  /** The kind and file: a newer question with the same key takes this one's place. */
  key: string;
  interactive: boolean;
  project: CodeIntelProject;
  query: CodeIntelQuery;
  resolve: (reply: CodeIntelReply) => void;
  /** Answers it `unavailable` if it is still waiting at the end of QUEUE_MS. */
  expiry: ReturnType<typeof setTimeout>;
}

interface Worker {
  handle: CodeIntelWorkerHandle;
  /** Whether it has answered a question: its next ones are given the warm time. */
  warm: boolean;
}

export function createCodeIntelClient(spawn: () => CodeIntelWorkerHandle, opts: CodeIntelClientOptions = {}): CodeIntelClient {
  const coldMs = opts.coldMs ?? COLD_MS;
  const warmMs = opts.warmMs ?? WARM_MS;
  const idleMs = opts.idleMs ?? IDLE_MS;
  const queueMs = opts.queueMs ?? QUEUE_MS;
  const maxQueued = opts.maxQueued ?? MAX_QUEUED;
  const breakerFailures = opts.failures ?? BREAKER_FAILURES;
  const windowMs = opts.windowMs ?? BREAKER_WINDOW_MS;

  /** The opening the worker, the failures and the questions belong to. */
  let opening: string | null = null;
  /** When each recent failure happened: one for each worker that crashed or timed out. */
  let failures: number[] = [];
  let tripped = false;
  let worker: Worker | null = null;
  let current: { id: number; waiting: Waiting; worker: Worker; timer: ReturnType<typeof setTimeout> } | null = null;
  const queue: Waiting[] = [];
  let idle: ReturnType<typeof setTimeout> | null = null;
  let nextId = 0;
  /** The newest question asked of each kind about each file, in this opening: an older one arriving later is stale. */
  const newest = new Map<string, number>();
  let arrived = 0;

  const clearIdle = () => {
    if (idle) clearTimeout(idle);
    idle = null;
  };

  /** End `w`; one that has not started yet is ended as soon as it does. Its events from now on belong to nothing. */
  const end = (w: Worker) => {
    if (worker === w) worker = null;
    try {
      if (!w.handle.kill()) w.handle.on('spawn', () => w.handle.kill());
    } catch {
      // Already gone.
    }
  };

  const settleCurrent = (reply: CodeIntelReply) => {
    const c = current;
    if (!c) return;
    current = null;
    clearTimeout(c.timer);
    c.waiting.resolve(reply);
  };

  /** Answer everything still waiting with `reply`. */
  const drain = (reply: CodeIntelReply) => {
    for (const w of queue.splice(0)) {
      clearTimeout(w.expiry);
      w.resolve(reply);
    }
  };

  /** A worker failed: counted within the window, and once there are enough, none is started again for the opening. */
  const recordFailure = () => {
    const t = Date.now();
    failures = [...failures.filter((f) => t - f < windowMs), t];
    if (failures.length >= breakerFailures) tripped = true;
  };

  /** Go on after a failure: the next question waiting, or, once tripped, an answer for each. */
  const afterFailure = () => {
    if (tripped) drain(unavailable(UNAVAILABLE.tripped));
    else pump();
  };

  /** The worker `w` crashed, timed out or could not be asked: the question it had is answered, and it is ended. */
  const failed = (w: Worker, message: string) => {
    if (worker !== w) return;
    end(w);
    clearIdle();
    recordFailure();
    if (current?.worker === w) settleCurrent(unavailable(message));
    afterFailure();
  };

  const start = (): Worker => {
    const handle = spawn();
    const w: Worker = { handle, warm: false };
    worker = w;
    handle.on('message', (m) => {
      // Only the answer to the question asked of this worker now: one from a worker since ended, or to a question
      // since given up on, belongs to nothing.
      if (worker !== w || !current || current.worker !== w || m.id !== current.id) return;
      if ('building' in m) {
        // The graph is being built for it (a changed config or package, or the worker's first): it gets the time a new
        // worker's first question does, from now.
        const c = current;
        clearTimeout(c.timer);
        c.timer = setTimeout(() => failed(w, UNAVAILABLE.slow), coldMs);
        return;
      }
      w.warm = true;
      // A question the language service could not answer is answered so: the worker itself is well.
      settleCurrent(m.ok ? { ok: true, answer: m.answer } : unavailable(UNAVAILABLE.failed));
      pump();
    });
    handle.on('exit', () => {
      if (worker !== w) return;
      // Ended between questions (by the system, say): only a worker lost while answering counts as failing.
      if (current?.worker === w) failed(w, UNAVAILABLE.crashed);
      else {
        worker = null;
        clearIdle();
      }
    });
    // Unhandled, an 'error' event would be thrown in the main process.
    handle.on('error', () => {
      if (worker !== w) return;
      if (current?.worker === w) failed(w, UNAVAILABLE.crashed);
      else {
        end(w);
        clearIdle();
      }
    });
    return w;
  };

  /** Ask the next question waiting, if no other is being answered. */
  function pump() {
    if (current || tripped || !queue.length) {
      if (!current && !queue.length && worker && !idle) {
        const w = worker;
        idle = setTimeout(() => {
          idle = null;
          if (worker === w && !current) end(w);
        }, idleMs);
        idle.unref?.();
      }
      return;
    }
    clearIdle();
    const at = queue.findIndex((w) => w.interactive);
    const [waiting] = queue.splice(at === -1 ? 0 : at, 1);
    clearTimeout(waiting.expiry);
    let w: Worker;
    try {
      w = worker ?? start();
    } catch {
      // A worker that cannot be started fails as one that crashed would.
      waiting.resolve(unavailable(UNAVAILABLE.crashed));
      recordFailure();
      afterFailure();
      return;
    }
    const id = ++nextId;
    current = { id, waiting, worker: w, timer: setTimeout(() => failed(w, UNAVAILABLE.slow), w.warm ? warmMs : coldMs) };
    try {
      w.handle.postMessage({ id, project: waiting.project, query: waiting.query });
    } catch {
      failed(w, UNAVAILABLE.crashed);
    }
  }

  /** End the worker and answer everything in flight or waiting. */
  function stop() {
    clearIdle();
    if (worker) end(worker);
    settleCurrent(unavailable(UNAVAILABLE.stopped));
    drain(unavailable(UNAVAILABLE.stopped));
  }

  return {
    ask(at, project, query, order) {
      if (at !== opening) {
        // Another opening: what the last one asked, and how often its worker failed, are nothing to this one.
        stop();
        opening = at;
        failures = [];
        tripped = false;
        newest.clear();
        arrived = 0;
      }
      if (tripped) return Promise.resolve(unavailable(UNAVAILABLE.tripped));
      const key = `${query.kind}\0${query.file}`;
      const when = order ?? ++arrived;
      // A question the editor asked before one already here is out of date before it is asked.
      if (when < (newest.get(key) ?? -Infinity)) return Promise.resolve(superseded);
      newest.set(key, when);
      const interactive = INTERACTIVE_KINDS.has(query.kind);
      return new Promise<CodeIntelReply>((resolve) => {
        const stale = queue.findIndex((w) => w.key === key);
        if (stale !== -1) {
          const [old] = queue.splice(stale, 1);
          clearTimeout(old.expiry);
          old.resolve(superseded);
        }
        if (queue.length >= maxQueued) {
          // The oldest background question gives way first, then the oldest of a person's; a background question never
          // pushes out a person's, so it is the one turned away when only theirs are waiting.
          const background = queue.findIndex((w) => !w.interactive);
          if (background === -1 && !interactive) return resolve(unavailable(UNAVAILABLE.busy));
          const [old] = queue.splice(background === -1 ? 0 : background, 1);
          clearTimeout(old.expiry);
          old.resolve(unavailable(UNAVAILABLE.busy));
        }
        const waiting: Waiting = {
          key,
          interactive,
          project,
          query,
          resolve,
          expiry: setTimeout(() => {
            const i = queue.indexOf(waiting);
            if (i === -1) return;
            queue.splice(i, 1);
            resolve(unavailable(UNAVAILABLE.busy));
          }, queueMs)
        };
        queue.push(waiting);
        pump();
      });
    },
    stop
  };
}
