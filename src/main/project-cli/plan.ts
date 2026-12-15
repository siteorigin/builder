/**
 * Planning a change to a project from the CLI (#4576): the project read as the app reads it, the operations checked as
 * the app checks them (their shape, then the pipeline, then the save gate), and the project files the change would
 * write, each with its bytes on disk now and after. Nothing here writes; transaction.ts does, from a plan made here.
 */
import { promises as fs, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { Diagnostic } from '@shared/api';
import { validateOperation, type EditOperation, type OperationType } from '@shared/ops';
import { formatRefusal } from '@shared/format';
import { applyOperations } from '@pipeline/apply';
import { blocksSaving, coreValidation, introducedDiagnostics, refusalText } from '@pipeline/validate';
import { contentModeRefusal } from '@pipeline/content-mode';
import { findTheme, listThemes, recordsRelease, themePinProblem } from '@catalogue/index';
import { madeRequiredBy } from '@engine/required';
import { EngineError } from '@engine/tree';
import {
  foreignDocument,
  isCanonicalPath,
  MANIFEST_FILE,
  ProjectFormatError,
  readProject,
  stateToDocs,
  type ReadOptions
} from '../project/documents';
import { safeJoin, sha } from '../project/fsutil';
import { CliError, type FileChangeSummary } from './envelope';
import { missingThemeText } from './themes';

/** The project as one read found it: its state, and the exact text of each document it was read from. */
export interface Snapshot {
  dir: string;
  state: ProjectState;
  raw: Map<string, string>;
}

/** One project file a change writes, with its bytes now and after (null: absent). */
export interface FileChange {
  path: string;
  before: Buffer | null;
  after: Buffer | null;
}

export const shaOf = (b: Buffer | null) => (b === null ? null : sha(b));

export function summarize(f: FileChange): FileChangeSummary {
  return {
    path: f.path,
    change: f.before === null ? 'create' : f.after === null ? 'delete' : 'update',
    beforeSha256: shaOf(f.before),
    afterSha256: shaOf(f.after)
  };
}

/** That `dir` is a project at all (its manifest is there), or INVALID_PROJECT. */
export function requireProject(dir: string): void {
  if (!existsSync(join(dir, MANIFEST_FILE)))
    throw new CliError('INVALID_PROJECT', `${dir} is not a SiteOrigin Studio project: it has no ${MANIFEST_FILE}.`);
}

/** Read the project in `dir`, or say plainly why it cannot be (INVALID_PROJECT). */
export async function readSnapshot(dir: string, opts: ReadOptions = {}): Promise<Snapshot> {
  requireProject(dir);
  const other = await foreignDocument(dir);
  if (other) throw new CliError('INVALID_PROJECT', formatRefusal(other.path, other.version), { paths: [other.path] });
  try {
    const read = await readProject(dir, opts);
    return { dir, state: read.state, raw: read.raw };
  } catch (e) {
    if (e instanceof ProjectFormatError) throw new CliError('INVALID_PROJECT', e.message, { paths: e.damaged ? [e.damaged.file] : [] });
    throw e;
  }
}

/** A project file's bytes as they are now: null when nothing is there. Anything but a plain file there is refused. */
export async function diskBytes(dir: string, rel: string): Promise<Buffer | null> {
  const abs = safeJoin(dir, rel);
  const st = await fs.lstat(abs).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  if (!st) return null;
  if (!st.isFile()) throw new CliError('CONFLICT', `${rel} is not a plain file, so the CLI does not write it.`, { paths: [rel] });
  return fs.readFile(abs);
}

/**
 * The files that take `snapshot` to `next`: each document whose text the change alters, paired with what is on disk
 * now. A document the change leaves alone is never written, so a file formatted by hand stays exactly as it is.
 */
async function changedFiles(snapshot: Snapshot, next: ProjectState): Promise<FileChange[]> {
  const before = stateToDocs(snapshot.state);
  const after = stateToDocs(next);
  const out: FileChange[] = [];
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    if (before.get(path) === after.get(path)) continue;
    if (!isCanonicalPath(path)) throw new CliError('INTERNAL', `The change would write ${path}, which is not a project document.`);
    const now = await diskBytes(snapshot.dir, path);
    const text = after.get(path);
    const then = text === undefined ? null : Buffer.from(text, 'utf8');
    if (now === null ? then === null : then !== null && now.equals(then)) {
      // Already as the change leaves it, so not written: only if it was so when the project was read. A file that came
      // to hold it since (and may go back before the write) changed after the read, and is a conflict like any other.
      if ((snapshot.raw.get(path) ?? null) !== (text ?? null))
        throw new CliError('CONFLICT', `${path} changed after the project was read, so nothing was changed. Plan the change again.`, {
          paths: [path]
        });
      continue;
    }
    // A file there that the project was not read from (a cloud drive's conflict copy, say) is never written over.
    if (now !== null && !snapshot.raw.has(path))
      throw new CliError('CONFLICT', `${path} is there, but is not part of the project as it reads, so the CLI does not write over it.`, {
        paths: [path]
      });
    out.push({ path, before: now, after: then });
  }
  return out;
}

/** Operations that need something only the app has, and why. */
const NEEDS_APP: Partial<Record<OperationType, string>> = {
  'asset.add': 'adds a library file, which only the app imports',
  'asset.relink': 'gives a library item a new file, which only the app imports',
  'asset.edit': 'crops or turns a library image, which only the app draws',
  'asset.convert': 'gives a library image a converted file, which only the app makes',
  'component.import': 'lands a component package the app has read and checked',
  'wordpressMigration.record': 'records what a WordPress import found, which only the app imports',
  'component.upsert': 'builds a design the app compiles before saving it',
  'component.setPartVariable': "declares a layout control the app checks against the component's code",
  'component.removePartVariable': "takes away a layout control the app checks against the component's code",
  'node.paste': "places what the editor copied, which the CLI doesn't have",
  'theme.refresh': 'updates components, or the site, to a theme release the app installs',
  'asset.remove': 'removes a library item, whose file the app keeps for its own undo and then clears away',
  'asset.replace': 'swaps library files, which the app keeps for its own undo and then clears away',
  'source.upsert': 'sets up an external source, which the app tries out before it saves it'
};

/** The operations that need the app, by type, for `schema`. */
export const appOnlyOperations = () =>
  Object.entries(NEEDS_APP)
    .map(([type, why]) => ({ type, why: why! }))
    .sort((a, b) => (a.type < b.type ? -1 : 1));

/** Operation types that remove something by their name. */
const REMOVES = /remove|clear|resetAll/i;

/** What a document holds that has an identity of its own: every object's `id`, and the keys of every node or field map. */
function identities(bytes: Buffer | null): Set<string> {
  const out = new Set<string>();
  if (bytes === null) return out;
  let doc: unknown;
  try {
    doc = JSON.parse(bytes.toString('utf8'));
  } catch {
    return out; // Code, not a document.
  }
  const walk = (v: unknown, at: string, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 64) return;
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${at}/${i}`, depth + 1));
    const o = v as Record<string, unknown>;
    if (typeof o.id === 'string') out.add(o.id);
    if (o.nodes && typeof o.nodes === 'object' && !Array.isArray(o.nodes)) for (const k of Object.keys(o.nodes)) out.add(`node:${k}`);
    // A collection's fields are keyed by name, by where they are (a list's cells are fields of their own): one that
    // goes takes its value out of every entry.
    if (o.fields && typeof o.fields === 'object' && !Array.isArray(o.fields))
      for (const k of Object.keys(o.fields)) out.add(`field:${at}/fields/${JSON.stringify(k)}`);
    // So are a collection's groupings and each grouping's terms, keyed by ID: one that goes is taken off every entry
    // filed under it. (An entry's own `terms`, lists of the IDs it is filed under, are values, not identities.)
    for (const key of ['taxonomies', 'terms'] as const) {
      const map = o[key];
      if (map && typeof map === 'object' && !Array.isArray(map))
        for (const [k, v] of Object.entries(map))
          if (v && typeof v === 'object' && !Array.isArray(v)) out.add(`${key}:${at}/${key}/${JSON.stringify(k)}`);
    }
    for (const [k, x] of Object.entries(o)) walk(x, `${at}/${JSON.stringify(k)}`, depth + 1);
  };
  walk(doc, '', 0);
  return out;
}

/**
 * Does the change remove something, so that applying it needs `--yes`? It does when an operation is a removal by its
 * type, when a file goes, or when something with an identity of its own (a node, a token, a menu link, a task) is in a
 * document before and not after: a container emptied into a slot, a node an undo takes back out.
 */
export function removesSomething(types: readonly string[], files: readonly FileChange[]): boolean {
  if (types.some((t) => REMOVES.test(t)) || files.some((f) => f.after === null)) return true;
  return files.some((f) => {
    const after = identities(f.after);
    for (const id of identities(f.before)) if (!after.has(id)) return true;
    return false;
  });
}

/**
 * The code a change writes: a project component's source or a source's converter that is new or different. The app
 * puts every such change through its code checks (a compiler and its safety policy), which the CLI does not carry, so
 * the CLI leaves code to the app. A theme's own code, as a release the CLI loaded has it (checked as the app checks it,
 * themes.ts), is not authored here.
 */
function writesCode(before: ProjectState, next: ProjectState): string | null {
  const shipped = (id: string, source: string) =>
    listThemes().some((t) => t.components.some((c) => c.id === id && c.kind === 'code' && c.source === source));
  // What the code is held to of its manifest: its properties, the props its variant axes arrive in, its slots and parts.
  const contract = (d: ComponentDefinition) =>
    JSON.stringify([d.properties ?? {}, d.variantAxes ?? null, d.slots ?? null, d.parts ?? null]);
  for (const def of Object.values(next.components)) {
    if (def.source === undefined) continue;
    const was = before.components[def.id];
    if (was?.source === def.source) {
      // Unchanged code held to a changed contract is checked again by the app, against what the code reads.
      if (def.owner === 'project' && contract(was) !== contract(def)) return `what the code of “${def.name}” takes`;
      continue;
    }
    if (def.owner === 'theme' && shipped(def.id, def.source)) continue;
    return `the code of “${def.name}”`;
  }
  for (const [id, doc] of Object.entries(next.sources ?? {}))
    if (doc.converter?.code !== undefined && before.sources?.[id]?.converter?.code !== doc.converter.code)
      return `the converter of the source “${id}”`;
  return null;
}

/**
 * Why the CLI cannot read or change a project with its theme (`themePinProblem`), said for the CLI. A theme it has no
 * release of is said with where the CLI looked and how to give it one (themes.ts); a release it has that the pin does
 * not take (an older one, another copy) is said as the app says it. A newer release stands in for the one the lock
 * records when that one is not here (#5350): the CLI has no way to offer the update, never moves the lock, and makes
 * the site with the release loaded under the theme's ID, as the app does.
 */
export function cliThemeProblem(state: ProjectState): string | null {
  const pin = themePinProblem(state, { newer: true });
  if (!pin) return null;
  const id = state.site.themeId;
  if (findTheme(id)) return pin;
  const lock = state.themeLock?.theme?.id === id ? state.themeLock.theme : undefined;
  return missingThemeText(id, lock?.version, recordsRelease(lock));
}

const savingProblems = (state: ProjectState): Diagnostic[] => coreValidation(state).core.filter(blocksSaving);

/**
 * The app's save gate: what stops `next` from being saved that `before` did not have already, as an edit in the app is
 * refused for what it brings, not for an older problem it leaves as it was.
 */
export function gate(before: ProjectState, next: ProjectState, ops: readonly EditOperation[], opts: { code?: boolean } = {}): void {
  const pin = cliThemeProblem(next);
  if (pin) throw new CliError('THEME_UNAVAILABLE', pin);
  const code = opts.code === false ? null : writesCode(before, next);
  if (code) throw new CliError('UNSUPPORTED_OPERATION', `The change writes ${code}. Change code in SiteOrigin Studio, which checks it.`);
  const asked: ReadonlyArray<{ type: string; definitionId?: unknown }> = ops;
  const introduced = introducedDiagnostics(savingProblems(before), savingProblems(next)).filter(
    (d) => !madeRequiredBy(before, next, asked, d)
  );
  if (introduced.length) throw new CliError('VALIDATION_REFUSED', refusalText(next, introduced), { diagnostics: introduced });
}

/** Operations as the CLI was given them, each checked for its shape as every other way into the pipeline checks it. */
export function parseOperations(raw: unknown): EditOperation[] {
  if (!Array.isArray(raw) || !raw.length)
    throw new CliError('INVALID_OPERATION', 'The operations must be a JSON array of at least one operation.');
  return raw.map((o, i) => {
    const v = validateOperation(o);
    if (!v.ok) throw new CliError('INVALID_OPERATION', `Operation ${i + 1}: ${v.message}`);
    return v.op;
  });
}

export interface EditPlan {
  ops: EditOperation[];
  results: unknown[];
  files: FileChange[];
  requiresYes: boolean;
}

/** Plan `ops` on `snapshot` through the app's own pipeline and save gate, or refuse them. */
export async function planOperations(snapshot: Snapshot, ops: EditOperation[]): Promise<EditPlan> {
  const { state } = snapshot;
  const pin = cliThemeProblem(state);
  if (pin) throw new CliError('THEME_UNAVAILABLE', pin);
  for (const [i, op] of ops.entries()) {
    const why = NEEDS_APP[op.type];
    if (why) throw new CliError('UNSUPPORTED_OPERATION', `Operation ${i + 1} (${op.type}) ${why}: make it in SiteOrigin Studio.`);
  }
  const content = contentModeRefusal(state, ops);
  if (content) throw new CliError('REFUSED', `Operation ${content.operationIndex + 1}: ${content.message}`);
  let next: ProjectState;
  let results: unknown[];
  try {
    ({ state: next, results } = applyOperations(state, ops, { author: 'user' }));
  } catch (e) {
    if (e instanceof EngineError) throw new CliError('REFUSED', e.message);
    throw e;
  }
  gate(state, next, ops);
  const files = await changedFiles(snapshot, next);
  return {
    ops,
    results: JSON.parse(JSON.stringify(results ?? [])) as unknown[],
    files,
    requiresYes: removesSomething(
      ops.map((o) => o.type),
      files
    )
  };
}
