/**
 * Where the main process's parses of endpoints and params modules run (endpoint-parse.ts, #4281): on the task threads
 * once the app has set them up (index.ts), so a large module never holds up the main process, and here until then, as
 * the unit tests run them. A check the threads refuse or fail is made here instead, so every check answers as it
 * always has, wherever it ran.
 */
import { checkEndpointHere, type EndpointCheck, type EndpointCheckAnswers } from './endpoint-parse';
import { ThreadTaskError, type ThreadRun } from '../thread-pool';

/** Runs one check on the task threads: `runThreadTask('endpoint-check', run)`. */
export type EndpointCheckRunner = (run: ThreadRun<EndpointCheck>) => Promise<unknown>;

let runner: EndpointCheckRunner | null = null;

/** Where each check runs from now on: the task threads (index.ts), or null for the main process. */
export function setEndpointCheckRunner(next: EndpointCheckRunner | null): void {
  runner = next;
}

/**
 * The memory a check of `bytes` of text may take in a thread: its tree with every node's position, which Acorn makes at
 * up to some 115 times the source for dense code (calls and short literals), on top of what a thread holds anyway. An
 * endpoint at its largest (MAX_ENDPOINT_BYTES) takes some 80 MB of the pool's budget; a larger params module is
 * refused by the pool and checked here.
 */
export const endpointCheckBytes = (bytes: number): number => 16 * 1024 * 1024 + 128 * bytes;

/**
 * `check`'s answer, from the task threads when they are set up and take it, else made here. With `signal`, a check
 * called off rejects with its reason, waiting or running, and is never made here instead.
 */
export async function endpointCheck<C extends EndpointCheck>(check: C, signal?: AbortSignal): Promise<EndpointCheckAnswers[C['kind']]> {
  signal?.throwIfAborted();
  const run = runner;
  if (run)
    try {
      return (await run({
        bytes: endpointCheckBytes(Buffer.byteLength(check.text)),
        ...(signal ? { signal } : {}),
        prepare: () => ({ value: check })
      })) as EndpointCheckAnswers[C['kind']];
    } catch (e) {
      // Only the threads' refusal or failure is worked around: a check called off, or anything else, stands.
      if (signal?.aborted || !(e instanceof ThreadTaskError)) throw e;
    }
  return checkEndpointHere(check);
}

/**
 * The Endpoints editor's check as it is typed, at most one on the task threads and the newest waiting behind it: each
 * pause in typing asks again, and a pool slowed by other work (a publish) would otherwise queue one check per pause, each
 * holding its text, until the queue refuses every other task. A check that a newer one replaced before it started
 * answers with the newer one's marks, which the editor sets aside as being for text it no longer shows.
 */
export function latestEndpointDiagnostics(): (
  check: Extract<EndpointCheck, { kind: 'diagnostics' }>
) => Promise<EndpointCheckAnswers['diagnostics']> {
  type Check = Extract<EndpointCheck, { kind: 'diagnostics' }>;
  type Answer = EndpointCheckAnswers['diagnostics'];
  interface Waiting {
    check: Check;
    settle: Array<{ resolve(a: Answer): void; reject(e: unknown): void }>;
  }
  let busy = false;
  let waiting: Waiting | null = null;
  const start = (next: Waiting): void => {
    busy = true;
    void endpointCheck(next.check)
      .then(
        (a) => next.settle.forEach((s) => s.resolve(a)),
        (e: unknown) => next.settle.forEach((s) => s.reject(e))
      )
      .finally(() => {
        busy = false;
        const after = waiting;
        waiting = null;
        if (after) start(after);
      });
  };
  return (check) =>
    new Promise<Answer>((resolve, reject) => {
      if (!busy) start({ check, settle: [{ resolve, reject }] });
      else if (waiting) {
        waiting.check = check;
        waiting.settle.push({ resolve, reject });
      } else waiting = { check, settle: [{ resolve, reject }] };
    });
}
