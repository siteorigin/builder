/**
 * The main process's side of the compile workers: the files a build check must compile again are shared between a
 * few utility processes, which compile them at the same time, so checking a large site neither holds up the editor's
 * main process nor takes as long as one process would. Each worker starts with the first batch it is given. The
 * first, which takes every check, stops once it has been idle for a while; one beyond it, started for a check too
 * large for one worker, stops as soon as it has answered its share. A worker that fails, crashes or takes too long
 * gives no outcomes for its share: the check then compiles those files itself, so none is skipped and none answered
 * from anything but its own source. Checks of authored code (codecheck-offload.ts, #4280) are shared out the same way,
 * in turn with the build checks.
 */
import type { CompileFailure, CompileReply, CompileRequest } from './compile-file';
import type { CodecheckAnswer, CodecheckTask } from './codecheck-task';

/** A worker process as the pool uses it: Electron's UtilityProcess, or a stand-in in tests. */
export interface CompileWorkerHandle {
  postMessage(message: CompileRequest): void;
  on(event: 'message', listener: (message: CompileReply) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  /** A fatal error in the worker (an exit follows), or the worker having started. */
  on(event: 'error' | 'spawn', listener: () => void): unknown;
  /** False when the process has not started yet, or has already ended. */
  kill(): boolean;
}

export interface CompiledBatch {
  /** Each file's outcome, in the order the files were given; undefined for a file no worker answered for. */
  outcomes: Array<CompileFailure | null | undefined>;
  /** The compiler runs made for the outcomes given. */
  runs: number;
}

export interface CompilePool {
  /** Compile `files` (`[path, source]`) in the workers. Never rejects. */
  compile(files: Array<[string, string]>): Promise<CompiledBatch>;
  /**
   * Run checks of authored code (codecheck-task.ts, #4280) in the workers, in turn with the batches of files: each
   * task's answer, in the order given, or undefined for one no worker answered for. Never rejects.
   */
  check(tasks: CodecheckTask[]): Promise<Array<CodecheckAnswer | undefined>>;
  /** Stop the workers for good (the app is quitting): a batch in flight or still to come is answered for no file. */
  stop(): void;
}

/**
 * A worker is used for each this many files of a batch, up to the pool's size: a check of a few changed files goes to
 * the first worker, already running, and a whole site's is shared between them all (a small site's too, whose first
 * check is the workers' cold start).
 */
export const FILES_PER_WORKER = 8;
/**
 * Checks of authored code are shared out the same way, a worker for each this many checks of a component's code of
 * ordinary size (taskCost): each compiles it both ways, as two or three files of a build check do, and parses it
 * besides. A few such checks take less than starting another worker; large components spread sooner.
 */
export const CHECKS_PER_WORKER = 4;
/** The characters of code a check takes about as long for as any smaller component's. */
export const CHECK_SIZE = 4000;
/**
 * What a task takes of a worker, against a check of a component's code of ordinary size: more for larger code, and a
 * quarter for a task that only parses it and walks it once.
 */
function taskCost(task: CodecheckTask): number {
  const size = (source: string | undefined) => Math.max(1, (source?.length ?? 0) / CHECK_SIZE);
  switch (task.kind) {
    case 'check':
      return size(task.source);
    case 'packManifest':
      return task.components.reduce((sum, c) => sum + size(c.source), 0);
    default:
      return size(task.source) / 4;
  }
}

interface Slot {
  worker: CompileWorkerHandle | null;
  current: { id: number; resolve: (reply: CompileReply | null) => void; timer: ReturnType<typeof setTimeout> } | null;
  /** Ends the worker once it has had nothing to do for the idle time. */
  idle: ReturnType<typeof setTimeout> | null;
}

export function createCompilePool(
  spawn: () => CompileWorkerHandle,
  opts: { size: number; timeoutMs?: number; idleMs?: number }
): CompilePool {
  // A cold worker compiles a large site's thousand-odd builds in a few seconds; a slow machine gets far longer.
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const idleMs = opts.idleMs ?? 60_000;
  const slots: Slot[] = Array.from({ length: Math.max(1, Math.floor(opts.size)) }, () => ({ worker: null, current: null, idle: null }));
  let nextId = 0;
  let queue: Promise<unknown> = Promise.resolve();
  let stopped = false;

  const settle = (slot: Slot, id: number, reply: CompileReply | null) => {
    if (slot.current?.id !== id) return;
    clearTimeout(slot.current.timer);
    const { resolve } = slot.current;
    slot.current = null;
    resolve(reply);
  };
  const kill = (slot: Slot) => {
    if (slot.idle) clearTimeout(slot.idle);
    slot.idle = null;
    const w = slot.worker;
    slot.worker = null;
    if (!w) return;
    try {
      // A process that has not started yet cannot be ended; end it as soon as it starts.
      if (!w.kill()) w.on('spawn', () => w.kill());
    } catch {
      // Already gone.
    }
  };
  const ensure = (slot: Slot): CompileWorkerHandle => {
    if (slot.worker) return slot.worker;
    const w = spawn();
    slot.worker = w;
    // Messages and exits from a worker that has been replaced belong to no batch.
    w.on('message', (m) => {
      if (slot.worker !== w || !slot.current || m.id !== slot.current.id) return;
      settle(slot, m.id, m);
    });
    w.on('exit', () => {
      if (slot.worker !== w) return;
      slot.worker = null;
      if (slot.current) settle(slot, slot.current.id, null);
    });
    // Unhandled, an 'error' event would be thrown in the main process.
    w.on('error', () => {
      if (slot.worker !== w) return;
      kill(slot);
      if (slot.current) settle(slot, slot.current.id, null);
    });
    return w;
  };
  const ask = (slot: Slot, request: (id: number) => CompileRequest) =>
    new Promise<CompileReply | null>((resolve) => {
      if (slot.idle) clearTimeout(slot.idle);
      slot.idle = null;
      const id = ++nextId;
      slot.current = { id, resolve, timer: setTimeout(() => (kill(slot), settle(slot, id, null)), timeoutMs) };
      try {
        ensure(slot).postMessage(request(id));
      } catch {
        kill(slot);
        settle(slot, id, null);
      }
    }).finally(() => {
      if (stopped || !slot.worker) return;
      // Only the first worker waits for the next check: every check goes to it, and one beyond it is needed again only
      // by another check of more than FILES_PER_WORKER files (the first after a project opens, or one after a change to
      // many of the website's files), which starts it afresh. Waiting, it would hold its compiler and what compiling its
      // share left behind.
      if (slot !== slots[0]) {
        if (!slot.current) kill(slot);
        return;
      }
      slot.idle = setTimeout(() => {
        slot.idle = null;
        if (!slot.current) kill(slot);
      }, idleMs);
      slot.idle.unref?.();
    });
  /**
   * `items` shared between `n` workers, each asked with `request` for its share and its reply read by `read` (null when
   * it says nothing about its share): what each item came to, in the order given, undefined where no worker said.
   */
  const deal = async <T, R>(
    items: T[],
    n: number,
    request: (id: number, part: T[]) => CompileRequest,
    read: (reply: CompileReply, part: T[]) => R[] | null
  ): Promise<Array<R | undefined>> => {
    const out: Array<R | undefined> = new Array(items.length).fill(undefined);
    if (stopped || !items.length) return out;
    // Never more workers than items: one with no share would start for nothing.
    n = Math.min(n, items.length);
    // The first workers, already running, before any other is started; the items dealt out in turn so they get alike
    // shares of a site's pages, entries and components.
    const parts = Array.from({ length: n }, () => [] as T[]);
    items.forEach((f, i) => parts[i % n].push(f));
    const replies = await Promise.all(parts.map((part, i) => ask(slots[i], (id) => request(id, part))));
    for (let i = 0; i < n; i++) {
      const r = replies[i];
      // A worker that failed, or answered for other items than it was given, has said nothing about its share.
      const got = r && r.ok ? read(r, parts[i]) : null;
      if (got?.length === parts[i].length) got.forEach((o, j) => (out[j * n + i] = o));
    }
    return out;
  };
  /** As few workers as keep each busy, for work that takes `cost` of what `per` takes of one worker. */
  const workers = (cost: number, per: number) => Math.max(1, Math.min(slots.length, Math.ceil(cost / per)));
  const run = async (files: Array<[string, string]>): Promise<CompiledBatch> => {
    let runs = 0;
    const outcomes = await deal(
      files,
      workers(files.length, FILES_PER_WORKER),
      (id, part) => ({ id, files: part }),
      (r, part) =>
        'outcomes' in r && Array.isArray(r.outcomes) && r.outcomes.length === part.length ? ((runs += r.runs), r.outcomes) : null
    );
    return { outcomes, runs };
  };
  const check = (tasks: CodecheckTask[]) =>
    deal(
      tasks,
      workers(
        tasks.reduce((sum, t) => sum + taskCost(t), 0),
        CHECKS_PER_WORKER
      ),
      (id, part) => ({ id, checks: part }),
      (r) => ('answers' in r && Array.isArray(r.answers) ? r.answers : null)
    );
  /** `work`, once every batch asked for before it is done; what `none` says when it fails. */
  const inTurn = <T>(work: () => Promise<T>, none: () => T): Promise<T> => {
    const p = queue.then(work).catch(none);
    queue = p;
    return p;
  };

  return {
    compile(files) {
      return inTurn(
        () => run(files),
        () => ({ outcomes: new Array<undefined>(files.length).fill(undefined), runs: 0 })
      );
    },
    check(tasks) {
      return inTurn(
        () => check(tasks),
        () => new Array<undefined>(tasks.length).fill(undefined)
      );
    },
    stop() {
      stopped = true;
      for (const s of slots) {
        const pending = s.current;
        kill(s);
        if (pending) settle(s, pending.id, null);
      }
    }
  };
}
