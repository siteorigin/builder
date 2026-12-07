/**
 * A task thread's side of the pool (thread-pool.ts): it answers each request with what the named task returns. One
 * request at a time comes to a thread, and its tasks are loaded on first use, so a thread holds only the code of the
 * tasks it has run. A failure is answered with a fixed code, never the error itself: a task may be holding values it
 * must not let out (a secret scan's), and an error's message or properties could carry them.
 *
 * Imports only by relative path, so a test can run it in a real thread with no build (tests/unit/thread-worker.test.ts).
 */
import { transferList, type Payload, type ThreadReply, type ThreadRequest, type ThreadTask } from './thread-protocol';

/**
 * Send everything the thread writes nowhere, so nothing a task outputs (a value it was handed to scan for, say) reaches
 * the main process's output: its console, its own writes, a stream's last chunk and Node's warnings all go through the
 * thread's stdout and stderr, whose chunks are dropped where the stream hands them on, so every way of writing to them
 * keeps working. Writing to the process's own file descriptors (`fs.writeSync(1, …)`) bypasses them; tasks are the
 * app's own code and never do. Only a task thread's entry calls it: it replaces the whole thread's streams.
 */
export function silenceOutput(): void {
  for (const stream of [process.stdout, process.stderr]) {
    stream._write = (_chunk, _encoding, done) => done();
    stream._writev = (_chunks, done) => done();
  }
}

/** The thread's end of its channel to the main process: `parentPort`, or a stand-in in tests. */
export interface TaskPort {
  on(event: 'message', listener: (request: ThreadRequest) => void): unknown;
  postMessage(reply: ThreadReply, transfer?: readonly ArrayBuffer[]): void;
}

/** The task named `name`, loading; undefined when there is no such task. */
export type TaskLoader = (name: string) => Promise<ThreadTask<unknown, unknown>> | undefined;

export function serveTasks(port: TaskPort, load: TaskLoader): void {
  const answer = async (request: ThreadRequest) => {
    const id = request?.id;
    // The pool numbers its tasks from 1: anything else is not one of its requests.
    if (!Number.isSafeInteger(id) || id <= 0) return;
    let payload: Payload<unknown>;
    try {
      const loading = typeof request.task === 'string' ? load(request.task) : undefined;
      if (!loading) {
        port.postMessage({ id, ok: false, code: 'unknown-task' });
        return;
      }
      const task = await loading;
      payload = await task(request.input);
    } catch {
      port.postMessage({ id, ok: false, code: 'task-failed' });
      return;
    }
    try {
      port.postMessage({ id, ok: true, output: payload.value }, transferList(payload.transfer ?? []));
    } catch {
      // An output that cannot be cloned (a function, a class instance's private state), or a view that cannot move.
      port.postMessage({ id, ok: false, code: 'invalid-result' });
    }
  };
  port.on('message', (request) => void answer(request));
}
