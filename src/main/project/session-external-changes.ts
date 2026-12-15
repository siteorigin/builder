/**
 * External changes: reading the project again after its files were changed outside the app, holding what that read
 * refuses (code components edited into errors, files deleted while open) and reconciling held conflicts. ProjectSession
 * delegates each of these to the function of the same name here, handing itself over as the host.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { PUBLISHED_FILE } from '@shared/published';
import { projectDisplayName } from '@shared/project-name';
import { EXTERNAL_SOURCE_REFUSED, type CloudCopy } from '@shared/api';
import { choicesLost } from '@shared/variants';
import { frozen } from '@shared/frozen';
import { themePinProblem } from '@catalogue/index';
import type { Diagnostic } from '@pipeline/validate';
import { checkSvelteSource, controlsKey, newControlProblems } from '../codecheck-offload';
import { safeJoin, toJson } from './fsutil';
import { otherProjectIn } from './replaced-project';
import {
  MANIFEST_FILE,
  componentDocPath,
  isCanonicalPath,
  readProject,
  shareUnchanged,
  stateToAuthoredSources,
  stateToDocs
} from './documents';
import { perf } from '../perf';
import { absent, readFileAt } from './stable-read';
import type { ActiveRunInfo, Attempt, CommitOptions, Conflict, HistoryEntry, ReadOnlyInfo, SessionEvent } from './session-types';
import { LOCK_UNCHECKED, UNSETTLED, settledOnDisk } from './session-shared';

/** Why a code component's file is held after it was deleted outside the app (#1540). */
const DELETED_CODE_REASON = 'Deleted outside SiteOrigin Studio.';

/** A code component's file edited outside the app and not loaded: where, and what the editor is told (#1533). */
export interface RefusedSource {
  path: string;
  message: string;
  /** Its code is fine, but waits on the rest of the read, which was refused. */
  held?: true;
}

/** A code component's source as a read found it changed: where, and the refusal if it has errors. */
export interface EditedSource {
  id: string;
  name: string;
  path: string;
  problem: boolean;
  message: string;
}

/**
 * What reading external changes needs of the project session: ProjectSession itself, as its delegates hand it over
 * (session.ts checks that it has each of these).
 */
export interface ExternalChangesHost {
  absentSources: Set<string>;
  readonly activeRun: ActiveRunInfo | null;
  readonly cloudCopies: CloudCopy[];
  codeOwnerOf: (path: string) => string | undefined;
  readonly conflicts: Conflict[];
  declaredPackages: () => Promise<Set<string>>;
  readonly dir: string;
  diskContent: (path: string) => Promise<string | null>;
  diskPresent: (path: string) => Promise<string | null>;
  docs: Map<string, string>;
  readonly docsAtReturn: ReadonlyMap<string, string> | null;
  editedSources: (next: ProjectState) => Promise<EditedSource[]>;
  keepAtReturn: () => void;
  noteFound: (paths: Iterable<string>) => void;
  emit: (eventName: string | symbol, ...args: unknown[]) => boolean;
  holdConflict: (
    path: string,
    builder: string | null,
    reason: string,
    run?: { attempted: Attempt | undefined },
    deletedCode?: { definitionId: string }
  ) => void;
  holdDeletedCode: (next: ProjectState, raw: Map<string, string>) => Promise<boolean>;
  introducedProblems: (next: ProjectState) => Diagnostic[];
  noteAbsentSources: (state: ProjectState, raw: Map<string, string>) => void;
  noteCloudCopies: (copies: CloudCopy[]) => boolean;
  noteReplaced: (other: string) => Promise<void>;
  ownSave: (paths: string[]) => Promise<boolean>;
  readonly pending: Map<string, string | null>;
  publishInstalled: () => Promise<string[]>;
  putBlob: (content: string) => Promise<string>;
  readBack: () => Promise<{ ok: boolean; message?: string }>;
  readonly readOnly: ReadOnlyInfo | null;
  reconcileHolds: (state: ProjectState) => Promise<boolean>;
  recordHistory: (docs: HistoryEntry['docs'], opts: CommitOptions & { runId?: string }) => Promise<void>;
  refuseSources: (sources: EditedSource[], why: string, result: { ok: false; message: string }) => { ok: false; message: string };
  refusedSources: Map<string, RefusedSource>;
  releaseConflict: (path: string) => void;
  reloadReadOnly: () => Promise<{ ok: boolean; message?: string }>;
  revision: number;
  saveAttempt: (path: string) => Promise<void>;
  saveConflicts: () => Promise<undefined>;
  saveLocalState: () => Promise<void>;
  serialize: <T>(fn: () => Promise<T>, writes?: boolean) => Promise<T>;
  setRefusedSources: (standing: Map<string, RefusedSource>, opts?: { quiet?: boolean }) => void;
  state: ProjectState;
  stillOwner: () => Promise<boolean>;
  readonly unsettled: boolean;
}

/** Re-read canonical documents after an external edit, accepting them only when valid. */
export async function reloadFromDisk(session: ExternalChangesHost): Promise<{ ok: boolean; message?: string }> {
  // Every call counts, refused or not: a reload the app's own save set off is work even when it finds nothing.
  perf.count('session.reloadFromDisk');
  perf.mark('session.reloadFromDisk');
  return session.serialize(() => session.readBack());
}

/**
 * The file watch saw `paths` (project-relative) change. When each holds exactly what the app last left there, that
 * was the app's own save and nothing is read; otherwise the whole project is read again, as reloadFromDisk does.
 */
export function reloadChanged(session: ExternalChangesHost, paths: Iterable<string>): Promise<{ ok: boolean; message?: string }> {
  const named = [...paths];
  return session.serialize(async () => {
    if (await session.ownSave(named)) return { ok: true };
    perf.count('session.reloadFromDisk');
    perf.mark('session.reloadFromDisk');
    return session.readBack();
  });
}

/**
 * Whether `paths` hold just what the app left at them, in a project this window holds and nothing waits on: each is a
 * document whose file reads as exactly its text, or a document's place with nothing there and none in the project. The
 * project's manifest, which no watch covers, is looked at too, as a full read would. Anything else (a file the app
 * does not keep, a folder, a held conflict, a format update due, an interrupted save) is for the full read to decide.
 */
export async function ownSave(session: ExternalChangesHost, paths: string[]): Promise<boolean> {
  // A refused outside edit is looked at again by the full read, whatever the watch named: only it can tell it settled.
  if (!paths.length || session.activeRun || session.readOnly || session.unsettled || session.pending.size || session.refusedSources.size)
    return false;
  // A code component's file put back after it was missing (even empty) is read, so the project stops saying so.
  if (paths.some((p) => session.absentSources.has(p))) return false;
  // As is a cloud drive's conflict copy listed in Project health (#3836): gone or changed, the list is read again.
  // So is the original of one, whose going or coming back changes what the list says of it.
  const near = (p: string, at: string) => p === at || p.startsWith(`${at}/`);
  if (paths.some((p) => session.cloudCopies.some((c) => near(p, c.path) || near(p, c.original)))) return false;
  // A lock taken over is noticed now, as any reload notices it.
  if (!(await session.stillOwner())) return false;
  try {
    for (const p of new Set([...paths, MANIFEST_FILE])) {
      const mine = session.docs.get(p);
      const abs = safeJoin(session.dir, p);
      if (mine === undefined) {
        if (!isCanonicalPath(p) || !(await absent(abs))) return false;
        continue;
      }
      const read = await readFileAt(abs);
      if (typeof read === 'string') return false;
      // Read as a full read reads it: text that cannot be stored as it is (a lone surrogate) is not what the file says.
      const text = read.bytes.toString('utf8');
      if (text === mine) continue;
      // The manifest is read whatever the watch named: one stored in another layout says the same when it parses the same.
      if (p !== MANIFEST_FILE || toJson(JSON.parse(text)) !== mine) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function readBack(session: ExternalChangesHost): Promise<{ ok: boolean; message?: string }> {
  if (session.activeRun) return { ok: false, message: 'Busy' };
  if (session.readOnly) return session.reloadReadOnly();
  if (!(await session.stillOwner())) return session.readOnly ? session.reloadReadOnly() : { ok: false, message: LOCK_UNCHECKED };
  if (session.unsettled) return { ok: false, message: UNSETTLED };
  // A different project put in this one's folder around its lock (#6368) is none of this project's, so nothing is
  // settled from it, read from it or written into it. Looked for again once the project is read, in case it came between.
  const other = await otherProjectIn(session.dir, session.state.manifest.projectId);
  if (other) return replaced(session, other.name);
  // A held conflict is settled outside the app when its file is put back to SiteOrigin Studio's version.
  let settled = false;
  let reheld = false;
  for (const [p, builder] of [...session.pending]) {
    // A file that cannot be read just now is never taken for one put back, or for one deleted (#6430): held as it is.
    const disk = await session.diskPresent(p).catch(() => undefined);
    if (disk === undefined) continue;
    if (!settledOnDisk(p, disk, builder)) {
      // A deleted code component's file put back with other code is that file changed outside the app, and one in
      // conflict deleted outside is a deleted file again (#1540).
      const held = session.conflicts.find((c) => c.path === p);
      const owner = builder === null ? undefined : session.codeOwnerOf(p);
      if (held?.deletedCode && disk !== null) {
        session.holdConflict(p, builder, 'Changed outside SiteOrigin Studio.');
        reheld = true;
      } else if (held && !held.deletedCode && !held.aiRun && owner && disk === null && (await absent(safeJoin(session.dir, p)))) {
        session.holdConflict(p, builder, DELETED_CODE_REASON, undefined, { definitionId: owner });
        reheld = true;
      }
      continue;
    }
    // What an AI request attempted is kept first, as when it is settled in Project health; held until it is.
    if (
      !(await session.saveAttempt(p).then(
        () => true,
        () => false
      ))
    )
      continue;
    session.releaseConflict(p);
    settled = true;
  }
  if (settled || reheld) await session.saveConflicts();
  if (reheld) session.emit('history');
  let next: ProjectState;
  let raw: Map<string, string>;
  try {
    // Files still in conflict are read as SiteOrigin Studio's version until the user chooses.
    const read = await readProject(session.dir, { overlay: session.pending });
    if (read.state.manifest.projectId !== session.state.manifest.projectId) return replaced(session, projectDisplayName(read.state));
    next = read.state;
    raw = read.raw;
    // The copies found are listed whatever becomes of the rest of what was read.
    if (session.noteCloudCopies(read.cloudCopies)) session.emit('history');
  } catch (e) {
    if (settled) session.emit('history');
    return { ok: false, message: (e as Error).message };
  }
  // A code component's file deleted outside the app (#1540) is held with the code last loaded, which the component
  // keeps meanwhile: the author puts the file back from it, or removes the component, in Project health. Told at once,
  // whatever becomes of the rest of what was read.
  if (await session.holdDeletedCode(next, raw)) {
    await session.saveConflicts();
    session.emit('history');
  }
  // Every component's edited code is checked, so each refused file is told of, and one put right is no longer. Edited
  // code that is fine but held back with the rest of the read is told of too, until it loads (#1533).
  const sources = await session.editedSources(next);
  const refusedCode = sources.filter((e) => e.problem);
  if (refusedCode.length)
    return session.refuseSources(sources, ', because other edited code has problems', {
      ok: false,
      message: refusedCode.map((e) => e.message).join(' ')
    });
  const errors = session.introducedProblems(next);
  if (errors.length)
    return session.refuseSources(sources, ' with the other changed files', { ok: false, message: errors.map((e) => e.message).join(' ') });
  const pin = themePinProblem(next);
  if (pin)
    return session.refuseSources(sources, ' with the other changed files', {
      ok: false,
      message: `The changed files were not loaded: ${pin}`
    });
  // A component put back from an older copy (or one from before a theme update) can lack an option placements
  // chose since: loading it would quietly show them its default instead.
  const lost = choicesLost(session.state, next);
  if (lost.length)
    return session.refuseSources(sources, ' with the other changed files', {
      ok: false,
      message: `The changed files were not loaded: ${lost[0]} Put back the matching page files too, or choose another option first.`
    });
  // Frozen as it will be once it is the project, so its documents' texts are kept from here.
  const nextDocs = stateToDocs(frozen(next));
  let same = nextDocs.size === session.docs.size;
  if (same) for (const [p, c] of nextDocs) if (session.docs.get(p) !== c) same = false;
  const srcSame = JSON.stringify([...stateToAuthoredSources(next)]) === JSON.stringify([...stateToAuthoredSources(session.state)]);
  // Read and found sound: holds whose component has gone are let go, and which code components' files are missing
  // follows what was read (#1540), said at once when only that changed.
  const dropped = await session.reconcileHolds(next);
  if (dropped) await session.saveConflicts();
  const absentBefore = [...session.absentSources].sort().join('\n');
  session.noteAbsentSources(next, raw);
  if (dropped || [...session.absentSources].sort().join('\n') !== absentBefore) session.emit('history');
  if (same && srcSame) {
    // Every document read to find nothing changed: what a reload set off by the app's own save costs.
    if (!settled) {
      perf.count('session.reloadUnchanged');
      perf.mark('session.reloadUnchanged');
    }
    // Nothing changed: a refused file was put back as it was loaded. Cleared before a settled conflict tells of it.
    session.setRefusedSources(new Map(), { quiet: settled });
    if (settled)
      session.emit('changed', {
        revision: session.revision,
        changedDocs: [],
        changedFiles: [],
        label: 'Conflict resolved',
        source: 'system'
      } satisfies SessionEvent);
    return { ok: true };
  }
  // Treat the external change as a normal committed edit.
  // Accept the external change as a normal committed edit. The cache is updated to what is on disk
  // so the history entry records the correct before and after.
  const prevDocs = session.docs;
  const changed: HistoryEntry['docs'] = {};
  for (const p of new Set([...prevDocs.keys(), ...nextDocs.keys()])) {
    const b = prevDocs.get(p);
    const a = nextDocs.get(p);
    // The record of what was exported is loaded, never a step of History: no undo takes back what was published.
    if (b === a || p === PUBLISHED_FILE) continue;
    changed[p] = { before: b === undefined ? null : await session.putBlob(b), after: a === undefined ? null : await session.putBlob(a) };
  }
  // Read again from the files, every document is a new object: those that read the same are the project's own.
  session.state = shareUnchanged(session.state, prevDocs, next, nextDocs);
  session.docs = nextDocs;
  session.noteFound(nextDocs.keys());
  const changedFiles = await session.publishInstalled();
  session.revision++;
  if (Object.keys(changed).length) await session.recordHistory(changed, { label: 'External change', source: 'system' });
  await session.saveLocalState();
  // The edited code is loaded: its notices go with the change that brings it, never in a snapshot of their own. Kept
  // until then, so a step above that fails leaves them for the next read to clear, and tell of.
  session.setRefusedSources(new Map(), { quiet: true });
  session.emit('changed', {
    revision: session.revision,
    changedDocs: Object.keys(changed),
    changedFiles,
    label: 'External change',
    source: 'system'
  } satisfies SessionEvent);
  return { ok: true };
}

/**
 * The code components of `next` whose source, or layout controls (#6333), differ from the project's, each with its file
 * and its first error if it has one. Inline code (a theme's component) is in the component's document.
 */
export async function editedSources(session: ExternalChangesHost, next: ProjectState): Promise<EditedSource[]> {
  const recoded = (def: ComponentDefinition) => def.source !== session.state.components[def.id]?.source;
  const changed = Object.values(next.components).filter((def) => {
    if (def.kind !== 'code') return false;
    const was = session.state.components[def.id];
    return recoded(def) || (!!was && controlsKey(was) !== controlsKey(def));
  });
  if (!changed.length) return [];
  const packages = await session.declaredPackages();
  // Checked together in the compile workers (#4280).
  const problems = await Promise.all(
    changed.map(async (def): Promise<{ message: string; line?: number } | undefined> => {
      const error = recoded(def)
        ? (await checkSvelteSource(def.source ?? '', { packages })).find((p) => p.severity === 'error')
        : undefined;
      if (error) return error;
      // Code that stops setting or showing what a layout control reads, or a control its code never reads, would leave the
      // control doing nothing (#6333).
      const [message] = await newControlProblems(session.state.components[def.id], def);
      return message === undefined ? undefined : { message };
    })
  );
  return changed.map((def, i) => {
    const problem = problems[i];
    const edited = recoded(def);
    const path = (edited && def.sourcePath) || componentDocPath(def.id);
    const where = problem?.line ? `${path}, line ${problem.line}${def.sourcePath ? '' : ' of its source'}` : path;
    return {
      id: def.id,
      name: def.name,
      path,
      problem: !!problem,
      message: problem
        ? `The edited ${edited ? 'code' : 'layout controls'} for "${def.name}" ${edited ? 'has' : 'have'} problems, so ${edited ? 'it was' : 'they were'} not loaded (${where}): ${problem.message}`
        : ''
    };
  });
}

/**
 * A read of `sources` refused (`result`): those with errors stand as refusals, and the rest are held back with them,
 * `why` finishing "it waits…".
 */
export function refuseSources(session: ExternalChangesHost, sources: EditedSource[], why: string, result: { ok: false; message: string }) {
  const standing = new Map<string, RefusedSource>();
  for (const e of sources)
    standing.set(
      e.id,
      e.problem
        ? { path: e.path, message: e.message }
        : {
            path: e.path,
            message: `The edited code for "${e.name}" (${e.path}) has not loaded yet: it waits${why}. ${result.message}`,
            held: true
          }
    );
  session.setRefusedSources(standing);
  return result;
}

/** Keep `standing` as the refusals, telling (`refused-sources`) of a change unless a snapshot of the read tells it. */
export function setRefusedSources(session: ExternalChangesHost, standing: Map<string, RefusedSource>, opts: { quiet?: boolean } = {}) {
  const before = JSON.stringify([...session.refusedSources]);
  session.refusedSources = standing;
  if (!opts.quiet && JSON.stringify([...standing]) !== before) session.emit('refused-sources');
}

/**
 * The outside edits of code components refused for their errors (and those held back with them, as warnings), as
 * Project health and the source editor show them.
 */
export function refusedSourceDiagnostics(session: ExternalChangesHost): Diagnostic[] {
  return [...session.refusedSources].map(([id, r]) => ({
    severity: r.held ? 'warning' : 'error',
    code: EXTERNAL_SOURCE_REFUSED,
    message: r.message,
    owner: { kind: 'component', id },
    site: r.path
  }));
}

/**
 * Hold each project code component's file that `next` (just read, its documents' texts in `raw`) finds gone, where
 * the project had loaded code from it: the hold keeps that code, which `next` takes too. A file that cannot be read
 * just now is not taken as gone.
 */
export async function holdDeletedCode(session: ExternalChangesHost, next: ProjectState, raw: Map<string, string>): Promise<boolean> {
  let held = false;
  for (const def of Object.values(next.components)) {
    if (
      def.kind !== 'code' ||
      def.owner !== 'project' ||
      !def.sourcePath ||
      raw.has(def.sourcePath) ||
      session.pending.has(def.sourcePath) ||
      session.absentSources.has(def.sourcePath)
    )
      continue;
    const loaded = Object.hasOwn(session.state.components, def.id) ? session.state.components[def.id] : undefined;
    if (loaded?.sourcePath !== def.sourcePath || loaded.source === undefined) continue;
    if (!(await absent(safeJoin(session.dir, def.sourcePath)))) continue;
    session.holdConflict(def.sourcePath, loaded.source, DELETED_CODE_REASON, undefined, { definitionId: def.id });
    def.source = loaded.source;
    held = true;
  }
  return held;
}

/**
 * Holds on project code components' files, squared with `state` (#1540): a deleted file's hold whose component no
 * longer has that file is let go (History keeps the code, as a removal's step does), and a changed file's hold whose
 * file is gone again is a deleted file's. Holds an AI request left are its own.
 */
export async function reconcileHolds(session: ExternalChangesHost, state: ProjectState): Promise<boolean> {
  let changed = false;
  for (const c of [...session.conflicts]) {
    const builder = session.pending.get(c.path);
    if (c.kind !== 'canonical' || c.aiRun || builder === undefined || builder === null) continue;
    if (c.deletedCode) {
      const def = Object.hasOwn(state.components, c.deletedCode.definitionId) ? state.components[c.deletedCode.definitionId] : undefined;
      if (def?.sourcePath === c.path) continue;
      session.releaseConflict(c.path);
      changed = true;
      continue;
    }
    const owner = Object.values(state.components).find((d) => d.kind === 'code' && d.owner === 'project' && d.sourcePath === c.path);
    if (owner && (await absent(safeJoin(session.dir, c.path)))) {
      session.holdConflict(c.path, builder, DELETED_CODE_REASON, undefined, { definitionId: owner.id });
      changed = true;
    }
  }
  return changed;
}

/** The project code component whose file `path` is, in the project as loaded. */
export function codeOwnerOf(session: ExternalChangesHost, path: string): string | undefined {
  return Object.values(session.state.components).find((d) => d.kind === 'code' && d.owner === 'project' && d.sourcePath === path)?.id;
}

/** Which code components' files `state`, read with its documents' texts in `raw`, found missing (#1540). */
export function noteAbsentSources(session: ExternalChangesHost, state: ProjectState, raw: Map<string, string>) {
  session.absentSources = new Set(
    Object.values(state.components).flatMap((d) =>
      d.kind === 'code' && d.owner === 'project' && d.sourcePath && !raw.has(d.sourcePath) && !session.pending.has(d.sourcePath)
        ? [d.sourcePath]
        : []
    )
  );
}

/** Read-only inspection follows the owner's edits without writing anything. */
/** A different project found in this one's folder (#6368): none of it is loaded, and the project says so. */
async function replaced(session: ExternalChangesHost, other: string): Promise<{ ok: false; message: string }> {
  await session.noteReplaced(other);
  return { ok: false, message: session.readOnly?.reason ?? 'A different project is now in this project’s folder.' };
}

export async function reloadReadOnly(session: ExternalChangesHost): Promise<{ ok: boolean; message?: string }> {
  // A project only inspected loads whatever its owner keeps: nothing it shows is a refused edit of this window's.
  session.setRefusedSources(new Map());
  let next: ProjectState;
  let raw: Map<string, string>;
  try {
    let cloudCopies: CloudCopy[];
    ({ state: next, raw, cloudCopies } = await readProject(session.dir));
    // A different project now in this one's folder (#6368) is none of this project's: nothing of it is loaded, and the
    // project says so, with nothing to unlock.
    if (next.manifest.projectId !== session.state.manifest.projectId) return replaced(session, projectDisplayName(next));
    if (session.noteCloudCopies(cloudCopies)) session.emit('history');
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  // Which code components' files are missing is followed too, and said as soon as it changes.
  const absentBefore = [...session.absentSources].sort().join('\n');
  session.noteAbsentSources(next, raw);
  if ([...session.absentSources].sort().join('\n') !== absentBefore) session.emit('history');
  const nextDocs = stateToDocs(frozen(next));
  if (nextDocs.size === session.docs.size && [...nextDocs].every(([p, c]) => session.docs.get(p) === c)) {
    perf.count('session.reloadUnchanged');
    perf.mark('session.reloadUnchanged');
    return { ok: true };
  }
  const changedDocs = [...new Set([...nextDocs.keys(), ...session.docs.keys()])].filter((p) => nextDocs.get(p) !== session.docs.get(p));
  // What this session saved is recorded as it closes where a list came back (#6424), never what is read after.
  if (!session.docsAtReturn) session.keepAtReturn();
  session.state = shareUnchanged(session.state, session.docs, next, nextDocs);
  session.docs = nextDocs;
  session.revision++;
  session.emit('changed', {
    revision: session.revision,
    changedDocs,
    changedFiles: [],
    label: 'External change',
    source: 'system'
  } satisfies SessionEvent);
  return { ok: true };
}
