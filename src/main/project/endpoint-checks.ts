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

/** `check`'s answer, from the task threads when they are set up and take it, else made here. */
export async function endpointCheck<C extends EndpointCheck>(check: C): Promise<EndpointCheckAnswers[C['kind']]> {
  const run = runner;
  if (run)
    try {
      return (await run({
        bytes: endpointCheckBytes(Buffer.byteLength(check.text)),
        prepare: () => ({ value: check })
      })) as EndpointCheckAnswers[C['kind']];
    } catch (e) {
      // Only the threads' refusal or failure is worked around: anything else is the check's own.
      if (!(e instanceof ThreadTaskError)) throw e;
    }
  return checkEndpointHere(check);
}
