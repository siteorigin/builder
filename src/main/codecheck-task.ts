/**
 * Authored Svelte code checked in a compile worker (#4280): the checks of codecheck.ts as tasks a worker is handed, and
 * what it says back. The main process makes each task (codecheck-offload.ts) and a worker runs it (compile-worker.ts,
 * which loads this module with its first task), so neither the compiler nor the checks' walks of the syntax tree hold
 * up the main process.
 *
 * A check of code reads the project through CheckOptions' functions (`resolve`, `modules`, `generated`), which cannot
 * cross to a worker. The main process asks them, before the task goes, about every path the code names in an import
 * (checkSnapshot), and the worker's check is answered from those answers. The paths are read from the code as text, so
 * a name the parser reads otherwise (one written with escapes) can leave a question unasked: a check that asks one the
 * main process did not answer is no answer at all (`incomplete`), and the main process makes it itself. A check is never
 * answered from anything but what the main process said of the project.
 */
import type { CodePropsTaken } from '@shared/api';
import type { ComponentDefinition } from '@shared/types';
import {
  COMPONENT_DIR,
  checkSvelteSource,
  codeAxisPropProblems,
  codeContractNames,
  codeManifestProblems,
  codePropsTaken,
  importAllowed,
  importTextSpecs,
  moduleFiles,
  packManifestProblems,
  resolveSpec,
  withoutQuery,
  type CheckOptions,
  type CodeManifest,
  type CodeProblem
} from './codecheck';

/** CheckOptions as a worker is given them: sets as lists, and each function as its answers for the paths it is asked. */
export interface CheckSnapshot extends Omit<CheckOptions, 'resolve' | 'modules' | 'generated' | 'tokens' | 'packages'> {
  tokens?: string[];
  packages?: string[];
  /** Each path `resolve` was asked, with its answer (undefined as null); there when the check had `resolve`. */
  resolve?: Array<[string, string | null]>;
  modules?: Array<[string, boolean]>;
  generated?: Array<[string, boolean]>;
}

/** One check for a worker, by the function of codecheck.ts it runs. */
export type CodecheckTask =
  | { kind: 'check'; source: string; opts: CheckSnapshot }
  | { kind: 'propsTaken'; source: string; manifest: Pick<CodeManifest, 'variantAxes' | 'designFile'> }
  | { kind: 'contractNames'; source: string }
  | { kind: 'manifestProblems'; source: string; manifest: CodeManifest; strict: boolean }
  | { kind: 'axisProblems'; source: string; variantAxes: ComponentDefinition['variantAxes'] }
  | { kind: 'packManifest'; components: ComponentDefinition[] };

/** What each kind of task comes to: what its function in codecheck.ts gives. */
export interface CodecheckValues {
  check: CodeProblem[];
  propsTaken: CodePropsTaken | null;
  contractNames: Awaited<ReturnType<typeof codeContractNames>>;
  manifestProblems: CodeProblem[] | null;
  axisProblems: CodeProblem[] | null;
  packManifest: string[];
}

/**
 * What a worker says of one task: its value, or that it has none, because the check asked of the project something it
 * was not told (`incomplete`) or failed (`failed`, as it would have failed in the main process, which then says why).
 */
export type CodecheckAnswer = { ok: true; value: CodecheckValues[keyof CodecheckValues] } | { ok: false; why: 'incomplete' | 'failed' };

/** Where each kind of comment starts, and what ends it. */
const COMMENT_ENDS: Record<string, string> = { '<!--': '-->', '/*': '*/', '//': '\n' };
const COMMENT_START = /<!--|\/\*|\/\//g;

/**
 * The code without its comments, which import nothing, so their text is never asked about: an HTML one in the markup,
 * a block or line one in the code (a `//` after a colon, a URL's, starts none). Read once through: a start no end
 * follows (`'<!--'` in a string) is text, and so is every later start of its kind, since no end follows those either.
 * One cut wrongly hides an import, which the check then asks about unanswered: it is made in the main process.
 */
export function withoutComments(code: string): string {
  let out = '';
  let from = 0;
  const unclosed = new Set<string>();
  const starts = new RegExp(COMMENT_START);
  for (let m = starts.exec(code); m; m = starts.exec(code)) {
    const open = m[0];
    if (unclosed.has(open) || (open === '//' && code[m.index - 1] === ':')) continue;
    const end = code.indexOf(COMMENT_ENDS[open], m.index + open.length);
    // A line comment on the last line runs to the end of the code.
    if (end < 0 && open !== '//') {
      unclosed.add(open);
      continue;
    }
    out += `${code.slice(from, m.index)} `;
    if (end < 0) return out;
    from = starts.lastIndex = end + COMMENT_ENDS[open].length;
  }
  return out + code.slice(from);
}

/**
 * The check's options for a worker (see the module's comment): `resolve`, `modules` and `generated` asked here about
 * every path the code's imports name, as check() asks them, and those of each project component a strict check follows
 * the imports into, and theirs in turn. Each is asked once, and the component itself (`filename`) is never followed
 * into, as check() never follows it.
 */
export function checkSnapshot(source: string, opts: CheckOptions): CheckSnapshot {
  const { resolve, modules, generated, tokens, packages, ...plain } = opts;
  const sources = new Map<string, string | null>();
  const found = new Map<string, boolean>();
  const made = new Map<string, boolean>();
  const read = (code: string, strict: boolean) => {
    for (const spec of importTextSpecs(withoutComments(code))) {
      const at = resolveSpec(spec);
      if (at === null) continue;
      // check(): a strict import of a project file the app generates (`generated`).
      if (generated && !made.has(at)) made.set(at, !!generated(at));
      // check(): whether an import names a file the project has, each file it may be in turn, up to the first there.
      const file = resolveSpec(withoutQuery(spec));
      if (modules && file !== null && at.split(/[?#]/)[0] === file)
        for (const f of moduleFiles(file)) {
          let there = found.get(f);
          if (there === undefined) found.set(f, (there = !!modules(f)));
          if (there) break;
        }
      // checkSibling(): a project component strict code imports, checked under the strict policy in its turn.
      if (
        strict &&
        resolve &&
        importAllowed(spec, true) &&
        at.startsWith(`${COMPONENT_DIR}/`) &&
        at !== opts.filename &&
        !sources.has(at)
      ) {
        const sibling = resolve(at) ?? null;
        sources.set(at, sibling);
        if (sibling !== null) read(sibling, true);
      }
    }
  };
  read(source, !!opts.strict);
  return {
    ...plain,
    ...(tokens ? { tokens: [...tokens] } : {}),
    ...(packages ? { packages: [...packages] } : {}),
    ...(resolve ? { resolve: [...sources] } : {}),
    ...(modules ? { modules: [...found] } : {}),
    ...(generated ? { generated: [...made] } : {})
  };
}

/** The options a snapshot stands for, each function answering from it; `missed` says whether one was asked anything else. */
export function checkOptionsFrom(snapshot: CheckSnapshot): { opts: CheckOptions; missed: () => boolean } {
  const { resolve, modules, generated, tokens, packages, ...plain } = snapshot;
  let missed = false;
  const answers = <T>(pairs: Array<[string, T]>, unknown: T) => {
    const known = new Map(pairs);
    return (path: string): T => {
      if (known.has(path)) return known.get(path)!;
      missed = true;
      return unknown;
    };
  };
  return {
    opts: {
      ...plain,
      ...(tokens ? { tokens: new Set(tokens) } : {}),
      ...(packages ? { packages: new Set(packages) } : {}),
      ...(resolve ? { resolve: answers(resolve, null) } : {}),
      ...(modules ? { modules: answers(modules, false) } : {}),
      ...(generated ? { generated: answers(generated, false) } : {})
    },
    missed: () => missed
  };
}

/** Whether `value` has the shape a task of `kind` comes to: a worker's answer of any other is no answer. */
export function fitsTask(kind: CodecheckTask['kind'], value: unknown): boolean {
  const list = Array.isArray(value);
  switch (kind) {
    case 'check':
    case 'packManifest':
      return list;
    case 'manifestProblems':
    case 'axisProblems':
      return value === null || list;
    case 'propsTaken':
    case 'contractNames':
      return value === null || (typeof value === 'object' && !list);
    default:
      return false;
  }
}

/** Run one task as the main process would have (a worker's side). Never rejects. */
export async function runCodecheckTask(task: CodecheckTask): Promise<CodecheckAnswer> {
  try {
    switch (task.kind) {
      case 'check': {
        const { opts, missed } = checkOptionsFrom(task.opts);
        const value = await checkSvelteSource(task.source, opts);
        return missed() ? { ok: false, why: 'incomplete' } : { ok: true, value };
      }
      case 'propsTaken':
        return { ok: true, value: await codePropsTaken(task.source, task.manifest) };
      case 'contractNames':
        return { ok: true, value: await codeContractNames(task.source) };
      case 'manifestProblems':
        return { ok: true, value: await codeManifestProblems(task.source, task.manifest, task.strict) };
      case 'axisProblems':
        return { ok: true, value: await codeAxisPropProblems(task.source, task.variantAxes) };
      case 'packManifest':
        return { ok: true, value: await packManifestProblems(task.components) };
      default:
        return { ok: false, why: 'failed' };
    }
  } catch {
    return { ok: false, why: 'failed' };
  }
}
