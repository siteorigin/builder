/**
 * What passes between the main process and its task threads (thread-pool.ts, thread-service.ts), and which memory may
 * be moved to the other side rather than copied.
 *
 * A typed array's whole backing ArrayBuffer travels with it, so only a view that spans all of a buffer of its own is
 * moved: one sliced from a larger buffer would hand over (or, cloned, copy) all of that buffer, and a small Buffer
 * lives in Node's shared pool, whose other Buffers would break if it moved. `dedicatedBytes` gives a view that can.
 */
import { isMarkedAsUntransferable } from 'node:worker_threads';

/** A task for a thread: its own id, the task's name (its module in thread-tasks/), and its input. */
export interface ThreadRequest {
  id: number;
  task: string;
  input: unknown;
}

/** Why a thread answered with no output. Never a thrown error's message, which might carry what the task was given. */
export type ThreadFailure = 'unknown-task' | 'task-failed' | 'invalid-result';

export type ThreadReply = { id: number; ok: true; output: unknown } | { id: number; ok: false; code: ThreadFailure };

/** A value, with the views in it whose memory moves with it and is no longer usable where it was sent from. */
export interface Payload<T> {
  value: T;
  transfer?: readonly ArrayBufferView[];
}

/**
 * A task: the default export of a module in thread-tasks/. It runs in a task thread, with no environment and nothing
 * of the app's but what its input carries, and answers with its output, or throws for a failed task.
 */
export type ThreadTask<I, O> = (input: I) => Payload<O> | Promise<Payload<O>>;

/**
 * Whether `view` spans the whole of an ArrayBuffer that may be moved to another thread. A WebAssembly memory's buffer
 * passes but cannot move, so a task sending one fails to send it: copy its bytes first, with
 * `new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice()`.
 */
export function movable(view: ArrayBufferView): boolean {
  const buffer = view.buffer as ArrayBuffer & { detached?: boolean; resizable?: boolean };
  // A SharedArrayBuffer is shared, never moved.
  if (Object.prototype.toString.call(buffer) !== '[object ArrayBuffer]') return false;
  return (
    !buffer.detached &&
    !buffer.resizable &&
    view.byteOffset === 0 &&
    view.byteLength === buffer.byteLength &&
    !isMarkedAsUntransferable(buffer)
  );
}

/** `view`'s bytes in a buffer of their own: `view` itself when it already spans one that can move, else a copy. */
export function dedicatedBytes(view: ArrayBufferView): Uint8Array {
  if (movable(view)) return view instanceof Uint8Array ? view : new Uint8Array(view.buffer);
  // A plain Uint8Array's slice copies (a Buffer's would share its memory).
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();
}

/** The buffers to move for `views`, each once. Throws for a view that cannot move (see `movable`). */
export function transferList(views: readonly ArrayBufferView[]): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>();
  for (const view of views) {
    if (!ArrayBuffer.isView(view) || !movable(view))
      throw new TypeError('Only a view spanning a whole ArrayBuffer of its own can move to a thread: see dedicatedBytes.');
    buffers.add(view.buffer as ArrayBuffer);
  }
  return [...buffers];
}
