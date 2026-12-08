/**
 * Compile worker (Electron utility process): compiles the generated Svelte files a build check hands it
 * (compile-client.ts), so a check of a large site never holds up the editor's main process, and runs the checks of
 * authored code the main process hands it (codecheck-task.ts, #4280). It loads the compiler once, on its first batch,
 * and keeps it; the checks, with their first batch of checks. Both use the one compiler.
 */
import type { Session } from 'node:inspector';
import { compileFile, type CompileReply, type CompileRequest } from './compile-file';
import { svelteCompiler } from './lazy-packages';

const port = (
  process as unknown as {
    parentPort: { on: (e: 'message', cb: (ev: { data: CompileRequest }) => void) => void; postMessage: (m: CompileReply) => void };
  }
).parentPort;

let checks: Promise<typeof import('./codecheck-task')> | null = null;

/**
 * Once a batch is answered, what compiling it allocated is collected, so the worker waits for the next check holding
 * its compiler and little else. Through the process's own inspector (connected in-process: no port is opened), since
 * Electron does not pass `--expose-gc` on to a utility process. Best effort: the inspector is loaded only here, so a
 * runtime without one, or a collection that cannot be made, changes nothing a check is told.
 */
let inspector: Session | null = null;
function collect() {
  try {
    if (!inspector) {
      const { Session } = process.getBuiltinModule('node:inspector');
      inspector = new Session();
      inspector.connect();
    }
    inspector.post('HeapProfiler.collectGarbage', () => {});
  } catch {
    inspector = null;
  }
}

port.on(
  'message',
  ({ data: m }) =>
    void (async () => {
      try {
        if ('checks' in m) {
          let runCodecheckTask: (typeof import('./codecheck-task'))['runCodecheckTask'];
          try {
            ({ runCodecheckTask } = await (checks ??= import('./codecheck-task')));
          } catch (e) {
            // A module that failed to load stays failed in this process, so it ends once it has said so: the next batch of
            // checks gets a fresh worker, and this one's go to the main process.
            port.postMessage({ id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) });
            setImmediate(() => process.exit(1));
            return;
          }
          const answers = [];
          for (const task of m.checks) answers.push(await runCodecheckTask(task));
          port.postMessage({ id: m.id, ok: true, answers });
        } else {
          const { compile } = svelteCompiler();
          let runs = 0;
          const outcomes = m.files.map(([path, source]) => compileFile(compile, path, source, () => runs++));
          port.postMessage({ id: m.id, ok: true, outcomes, runs });
        }
      } catch (e) {
        port.postMessage({ id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
      setImmediate(collect);
    })()
);
