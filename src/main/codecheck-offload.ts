/**
 * The checks of authored Svelte code (codecheck.ts) and the compiles of the designs a change brings, run in the compile
 * workers (compile-client.ts, #4280) rather than on the main process's event loop, which keeps answering the editor
 * meanwhile. Each function here gives what its namesake in codecheck.ts gives, and is called the same way.
 *
 * - **Batches.** Checks asked for in the same turn of the event loop go to the workers as one batch, shared between
 *   them: a change that checks many components (a theme switch, a package of components) checks them at the same time.
 *   `inOrder` asks for a list's checks together and reads them back in the list's order.
 * - **Nothing skipped.** A check no worker answered for (none was started, or it failed, crashed, took too long, gave an
 *   answer of the wrong shape, or asked of the project something it was not told: codecheck-task.ts) is made here, as
 *   it always was; for an item of an `inOrder` list, only once that item is read, so a list read up to its first
 *   problem makes none here past it. Without workers (tests, scripts, the app quitting) every check is made here.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { MAX_COMPONENT_SOURCE } from '@shared/code-workspace';
import type { ComponentDefinition } from '@shared/types';
import * as here from './codecheck';
import type { CheckOptions, CodeManifest, CodeProblem } from './codecheck';
import { checkSnapshot, fitsTask, type CodecheckAnswer, type CodecheckTask, type CodecheckValues } from './codecheck-task';
import type { CompilePool } from './compile-client';
import { compileFile, type CompileFailure } from './compile-file';
import { svelteCompiler } from './lazy-packages';
import { perf } from './perf';

/** The workers the checks go to, set once they are made (app/assistant.ts); null while there are none. */
let workers: Pick<CompilePool, 'check' | 'compile'> | null = null;

/** Send the checks to `pool` from now on, or (null) make every check here. */
export function useCompileWorkers(pool: Pick<CompilePool, 'check' | 'compile'> | null): void {
  workers = pool;
}

/** Whether checks go to the workers, so a list of them is best asked for at once (inOrder). */
export const checksInWorkers = (): boolean => workers !== null;

/** The turn of the `inOrder` item a check is made for, which opens when that item is read. */
const turns = new AsyncLocalStorage<Promise<void>>();

/** `local`, made here once the turn of the item it is for (if any) has come. */
async function onTurn<T>(local: () => Promise<T>): Promise<T> {
  await turns.getStore();
  return local();
}

/** The checks asked for in this turn of the event loop, sent together once it ends. */
let waiting: Array<{ task: CodecheckTask; settle: (answer: CodecheckAnswer | undefined) => void }> = [];

function send(): void {
  const batch = waiting;
  waiting = [];
  const pool = workers;
  if (!pool) return batch.forEach((w) => w.settle(undefined));
  pool.check(batch.map((w) => w.task)).then(
    (answers) => batch.forEach((w, i) => w.settle(answers[i])),
    () => batch.forEach((w) => w.settle(undefined))
  );
}

/** `task` run in a worker, its value; else `local`, here. */
async function inWorker<K extends keyof CodecheckValues>(
  task: () => Extract<CodecheckTask, { kind: K }>,
  local: () => Promise<CodecheckValues[K]>
): Promise<CodecheckValues[K]> {
  if (!workers) return local();
  let asked: CodecheckTask;
  try {
    asked = task();
  } catch {
    // Asking the project about the code's imports failed: here, the check says so as it always did.
    return onTurn(local);
  }
  const answer = await new Promise<CodecheckAnswer | undefined>((settle) => {
    if (!waiting.length) setImmediate(send);
    waiting.push({ task: asked, settle });
  });
  if (answer && typeof answer === 'object' && answer.ok === true && fitsTask(asked.kind, answer.value)) {
    perf.count('codecheck.worker');
    return answer.value as CodecheckValues[K];
  }
  perf.count('codecheck.here');
  return onTurn(local);
}

export function checkSvelteSource(source: string, opts: CheckOptions = {}): Promise<CodeProblem[]> {
  // Code too large to check is refused at once, here: it is never compiled.
  if (source.length > MAX_COMPONENT_SOURCE) return here.checkSvelteSource(source, opts);
  return inWorker(
    () => ({ kind: 'check', source, opts: checkSnapshot(source, opts) }),
    () => here.checkSvelteSource(source, opts)
  );
}

export function codePropsTaken(
  source: string,
  manifest: Partial<Pick<CodeManifest, 'variantAxes' | 'designFile' | 'properties'>> = {}
): Promise<CodecheckValues['propsTaken']> {
  if (manifest.designFile) return here.codePropsTaken(source, manifest);
  return inWorker(
    () => ({
      kind: 'propsTaken',
      source,
      manifest: { variantAxes: manifest.variantAxes, designFile: manifest.designFile, properties: manifest.properties }
    }),
    () => here.codePropsTaken(source, manifest)
  );
}

export function codeContractNames(source: string): Promise<CodecheckValues['contractNames']> {
  return inWorker(
    () => ({ kind: 'contractNames', source }),
    () => here.codeContractNames(source)
  );
}

/** A code component's layout controls (#6333), which its code is held to (controlProblems), for telling a change of them. */
export const controlsKey = (def: ComponentDefinition): string =>
  JSON.stringify([Object.entries(def.parts ?? {}).map(([id, p]) => [id, p?.variables ?? null]), def.handles ?? []]);

/**
 * What a change to a project's own code component brings that stops its layout controls working (controlProblems, #6333),
 * whether its code or its controls changed: nothing the component as it was (`was`) had wrong already counts.
 */
export async function newControlProblems(was: ComponentDefinition | undefined, def: ComponentDefinition): Promise<string[]> {
  const read = async (d: ComponentDefinition | undefined) => {
    if (d?.kind !== 'code' || d.owner !== 'project' || !d.source || !here.hasControls(d)) return [];
    return here.controlProblems(d.source, d, (await codeContractNames(d.source)) ?? { parts: [], styled: [], lists: {} });
  };
  const now = await read(def);
  if (!now.length) return now;
  const had = new Set(await read(was));
  return now.filter((m) => !had.has(m));
}

export function codeManifestProblems(source: string, manifest: CodeManifest, strict = false): Promise<CodeProblem[] | null> {
  return inWorker(
    () => ({ kind: 'manifestProblems', source, manifest, strict }),
    () => here.codeManifestProblems(source, manifest, strict)
  );
}

export function codeAxisPropProblems(source: string, variantAxes: ComponentDefinition['variantAxes']): Promise<CodeProblem[] | null> {
  return inWorker(
    () => ({ kind: 'axisProblems', source, variantAxes }),
    () => here.codeAxisPropProblems(source, variantAxes)
  );
}

export function packManifestProblems(components: readonly ComponentDefinition[]): Promise<string[]> {
  return inWorker(
    () => ({ kind: 'packManifest', components: [...components] }),
    () => here.packManifestProblems(components)
  );
}

/**
 * Each of `files` (`[path, source]`) compiled both ways, as the website is built (compile-file.ts compileFile), in the
 * workers: for each, what reads its first failure, or null. A file no worker answered for is compiled here when it is
 * read, so files read only up to the first failure compile none here past it.
 */
export async function compileFiles(files: Array<[string, string]>): Promise<Array<() => CompileFailure | null>> {
  const pool = workers;
  const batch = pool && files.length ? await pool.compile(files) : null;
  const outcomes = batch?.outcomes.length === files.length ? batch.outcomes : [];
  return files.map(([path, source], i) => () => {
    const outcome = outcomes[i];
    return outcome !== undefined ? outcome : compileFile(svelteCompiler().compile, path, source);
  });
}

/**
 * `each` of `items`, read in their order: when the checks go to the workers, all asked for at once (so they go as one
 * batch, shared between them), with any of an item's checks that must be made here waiting until that item is read;
 * otherwise each only once the one before it has been read. So a list read only up to its first problem makes no check
 * here past it. One that fails fails when it is read, and a failure past the one a caller stops at goes unreported, as
 * it would have gone unasked.
 */
export function inOrder<T, R>(items: readonly T[], each: (item: T) => Promise<R>): Array<() => Promise<R>> {
  if (!checksInWorkers()) return items.map((item) => () => each(item));
  return items.map((item) => {
    let open!: () => void;
    const turn = new Promise<void>((resolve) => (open = resolve));
    const p = turns.run(turn, () => each(item));
    p.catch(() => {});
    return () => {
      open();
      return p;
    };
  });
}
