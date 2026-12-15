/**
 * Blobs, the save journal and canonical conflicts: storing history blobs, holding documents in conflict with their
 * files and settling them, comparing conflict versions and saved copies, checking generated files, and recovering an
 * interrupted save or AI run. ProjectSession delegates each of these to the function of the same name here, handing
 * itself over as the host: serialization, revision order and the commit pipeline stay the session's.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { type ComponentDefinition, type ProjectState, SCHEMA_VERSION } from '@shared/types';
import type { ApplyResult } from '@shared/ops';
import type { CloudCopy, ConflictChoice, FileText, SavedCopy } from '@shared/api';
import { formatRefusal, isOtherFormat } from '@shared/format';
import { applyOperations, convertEditedDesign } from '@pipeline/apply';
import { frozen } from '@shared/frozen';
import { clone } from '@engine/install';
import { themePinProblem } from '@catalogue/index';
import { declareCodeNames, dependentsOf, filledSlots, removalWithPlacements } from '@engine/definitions';
import { type Diagnostic, introducedDiagnostics } from '@pipeline/validate';
import { CONTENT_MODE_UNLOCK, contentModeOn } from '@pipeline/content-mode';
import type { WriteFailure } from './save-error';
import { packFileCopies, webMcpFormFile } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { readPackFile } from '../packs/files';
import { SITE_ICON_PATHS, type SiteIconMaker } from './site-icons';
import { componentSources } from '../codecheck';
import { checkSvelteSource, codeContractNames, controlsKey, inOrder, newControlProblems } from '../codecheck-offload';
import { isWebMcpForm } from '@shared/webmcp';
import { AUTHORS_FILE, newAuthorReferencesProblem } from '@shared/authors';
import {
  atomicWrite,
  FolderPass,
  inBatches,
  landingDir,
  type Looked,
  readIfExists,
  RenameConflict,
  removeDurable,
  removeEmptyDirs,
  safeJoin,
  safeJoinLooking,
  pathExists,
  sha,
  stageWrites,
  syncDir,
  syncStaged,
  toJson
} from './fsutil';
import { designAt, relocateSource, textOfBytes } from './edited-design';
import { isAuthorShaped, isRunFile, putRunFile, readRunFile, RUN_FILE_REFUSED, runFileHash, runFileOrder } from './run-files';
import { ENV_DECLARATIONS_FILE, ENV_NAMES_FILE } from '@shared/endpoint-env';
import { isApiEndpointFile } from '@shared/endpoints';
import {
  collectionPathOf,
  CUSTOM_SOURCE_RE,
  DOC_DIR,
  entryOnDisk,
  foreignFormat,
  isCanonicalPath,
  ProjectFormatError,
  readProject,
  shareUnchanged,
  stateToDocs
} from './documents';
import { absent, handleStamp, isMissing, readFileAt } from './stable-read';
import type { OwnList } from './own-list';
import { HistoryUnavailableError } from './project-lock';
import { parseRecord } from './damaged-records';
import { copyId, historyBehind, readSavedDocuments, SAVED_DOCUMENTS_FILE } from './saved-documents';
import type {
  ActiveRunInfo,
  Attempt,
  CommitOptions,
  Conflict,
  GeneratedManifest,
  HistoryEntry,
  HistoryFile,
  Journal,
  PersistOptions,
  ReadOnlyInfo,
  RunMarker,
  SessionEvent
} from './session-types';
import {
  assertKnownRollbackOf,
  BACKUP_OWED,
  DiskConflictError,
  EntryArrivedError,
  foreignJournal,
  HISTORY_BEHIND,
  HISTORY_RETURNED,
  HISTORY_UNREADABLE,
  historyRevision,
  historyText,
  LIST_UNREAD,
  LOCAL_DIR,
  LOCK_UNCHECKED,
  notesOf,
  readHistoryFile,
  readPresent,
  runMarkerOf,
  sameContent,
  SAVED_COPIES,
  settledOnDisk,
  TEXT_LIMIT,
  textOf,
  UNSETTLED
} from './session-shared';
import type { RefusedSource } from './session-external-changes';

/** A change stopped part way by a file saved outside the app: this change, not an earlier one, waits on Retry or reopening. */
const STOPPED_PART_WAY =
  'A file was changed outside SiteOrigin Studio while this change was being saved, so the save did not finish. Choose Retry in Project health, or close and reopen the project, to finish it: Project health then shows the file in conflict.';
/** The same, stopped by an entry added to a collection it was removing (#6486), which finishing it keeps: no conflict to show. */
const ENTRY_KEPT_PART_WAY =
  'An entry was added outside SiteOrigin Studio to a collection this change removes, so the save did not finish. Choose Retry in Project health, or close and reopen the project, to finish it: the collection is kept with that entry.';
/** The same, stopped before anything of it was written, with its journal gone but its folder not confirmed: reopening finishes nothing of it. */
const STOPPED_UNSAVED =
  'A file was changed outside SiteOrigin Studio while this change was being saved, so it was not saved, and nothing more is saved until you choose Retry in Project health, or close and reopen the project.';

/** Said of a save finished after the list its session opened without had come back (#6424). */
const RETURNED_PART_WAY =
  'History’s file came back before an interrupted save was finished, so it was kept as it is. What that save changed is in your site, but can’t be undone.';

/**
 * How a design's edited file is converted, or a merge (#4624) written: `expect` is the hash of the bytes on disk the
 * author compared, when they did (a merge always has it).
 */
export interface ConvertOptions {
  expect?: string;
  /** Developer mode, as every way of making code asks it: false refuses. */
  codeAllowed?: boolean;
  /** A merge's file: SiteOrigin Studio's version and the file on disk, merged difference by difference. */
  content?: string;
}

/**
 * The most a merge's file may hold, in UTF-8 bytes: both versions it is made from whole, as compareConflict shows them,
 * and the line ending put between SiteOrigin Studio's last line and the disk's first when Both takes the two.
 */
export const MERGE_LIMIT = 2 * TEXT_LIMIT + 2;

/**
 * An interrupted save that was set aside after part of it may already have reached the project's files (#6425): kept
 * in .siteorigin/recovery/ until the author has checked them (settlePartialSave), so every opening says so and nothing
 * replaces the last backup made before it. `asides`: where each such save's journal was kept, project-relative. `paths`:
 * the files it had already changed, or null when that is not known (a journal that could not be read).
 */
export interface PartialSave {
  asides: string[];
  paths: string[] | null;
}

/** The record of saves set aside part way (PartialSave), in .siteorigin/recovery/. */
export const PARTIAL_SAVE = 'partial-save.json';

/** Opening stops for a version an interrupted save needs that cannot be read just now: never set aside for it (#6425). */
const SAVE_UNREAD =
  'This project has an interrupted save that could not be finished, because a file it needs could not be read just now. Check that you can read the files in its .siteorigin folder, then open it again.';

/** Said when the file in conflict is no longer the version the author compared and chose against. */
const CHANGED_SINCE_COMPARED = 'The file changed since you compared the versions. Look again, then choose.';

/** An attempted version named by a run marker or a conflict list: null for a removal, undefined when unusable. */
function attemptAt(ref: unknown): Attempt | undefined {
  if (ref === null) return { ref: null };
  return typeof ref === 'string' && /^[a-f0-9]{64}$/.test(ref) ? { ref } : undefined;
}

const COMPONENT_DOC_RE = /^siteorigin\/components\/[^/]+\/component\.json$/;

/** A history file from a journal is installed only when it is well formed and in this format: undo steps hold whole documents. */
function usableJournalHistory(h: unknown): h is HistoryFile {
  if (!h || typeof h !== 'object') return false;
  const { entries, cursor, schemaVersion } = h as Partial<HistoryFile>;
  return (
    schemaVersion === SCHEMA_VERSION && Array.isArray(entries) && Number.isInteger(cursor) && cursor! >= 0 && cursor! <= entries.length
  );
}

function isSavedCopy(c: unknown): c is SavedCopy {
  const o = c as Record<string, unknown> | null;
  return (
    !!o &&
    typeof o.id === 'string' &&
    /^[0-9a-f]{16}$/.test(o.id) &&
    typeof o.path === 'string' &&
    (o.kind === 'canonical' || o.kind === 'generated') &&
    (o.side === 'external' || o.side === 'builder' || o.side === 'attempted') &&
    typeof o.savedAt === 'number' &&
    Number.isFinite(o.savedAt) &&
    typeof o.file === 'string' &&
    (o.removed === undefined || o.removed === true) &&
    // Only a file directly in the recovery folder: never a path that leads anywhere else.
    /^\.siteorigin\/recovery\/[A-Za-z0-9._-]+$/.test(o.file) &&
    !o.file.endsWith(`/${SAVED_COPIES}`)
  );
}

/** A file as text to show; one too large to show is never read whole. */
async function readText(abs: string): Promise<FileText> {
  const size = await fs.stat(abs).then(
    (st) => st.size,
    () => 0
  );
  if (size > TEXT_LIMIT) return { state: 'too-large' };
  const read = await readFileAt(abs);
  if (read === 'missing') return { state: 'missing' };
  if (read === 'failed' || read === 'changed') return { state: 'unreadable' };
  return textOf(read.bytes);
}

/**
 * What holding and settling conflicts needs of the project session: ProjectSession itself, as its delegates hand it
 * over (session.ts checks that it has each of these).
 */
export interface ConflictsHost {
  readonly absentSources: Set<string>;
  readonly activeRun: ActiveRunInfo | null;
  attemptContent: (path: string) => Promise<string | null | undefined>;
  readonly attempts: Map<string, Attempt>;
  blobWrites: (blobs: Map<string, string>) => Array<{ path: string; data: string }>;
  readonly branchOwner: string | null;
  /** History's list, in a session that opened without one (#6424). */
  readonly ownList: OwnList | null;
  listedRevision: number | null;
  codeOwnerOf: (path: string) => string | undefined;
  conflicts: Conflict[];
  readonly contentHashes: Map<string, { content?: string | Buffer; hash: string }>;
  noteCloudCopies: (copies: CloudCopy[]) => boolean;
  convertEditedLocked: (conflict: Conflict, opts: ConvertOptions) => Promise<{ ok: boolean; message?: string; definitionId?: string }>;
  declaredPackages: () => Promise<Set<string>>;
  diffDocs: (prev: Map<string, string>, next: Map<string, string>) => Promise<HistoryEntry['docs']>;
  readonly dir: string;
  diskContent: (path: string) => Promise<string | null>;
  diskPresent: (path: string) => Promise<string | null>;
  readonly dismissedCopies: Map<string, SavedCopy>;
  docs: Map<string, string>;
  emit: (eventName: string | symbol, ...args: unknown[]) => boolean;
  generate: (state: ProjectState, instrument: boolean) => Map<string, string>;
  readonly generated: GeneratedManifest;
  generatedContent: (path: string) => Promise<string | Buffer | undefined>;
  getBlob: (h: string) => Promise<string>;
  holdConflict: (
    path: string,
    builder: string | null,
    reason: string,
    run?: { attempted: Attempt | undefined },
    deletedCode?: { definitionId: string }
  ) => void;
  holdDeletedCode: (next: ProjectState, raw: Map<string, string>) => Promise<boolean>;
  readonly iconsAsked: string | null;
  readonly iconsPublished: { key: string; id: number | null } | null;
  introducedProblems: (next: ProjectState) => Diagnostic[];
  readonly keptPageModules: string[];
  readonly landing: Set<string> | null;
  readonly lateConflict: boolean;
  readonly loadedHolds: Set<string>;
  loadSavedCopies: (opts?: { forWrite?: boolean }) => Promise<SavedCopy[]>;
  local: (...parts: string[]) => string;
  markerFit: (m: unknown, markerText: string) => Promise<'fits' | 'other' | 'unfit'>;
  noteAbsentSources: (state: ProjectState, raw: Map<string, string>) => void;
  otherAtRoute: (path: string, leaving: ReadonlySet<string>) => Promise<string | null>;
  partialSave: PartialSave | null;
  readonly pending: Map<string, string | null>;
  persist: (next: ProjectState, opts: PersistOptions) => Promise<SessionEvent>;
  projectModules: (state: ProjectState, files?: Map<string, string>, writes?: ProjectState) => (path: string) => boolean;
  publishGenerated: (initial: boolean) => Promise<string[]>;
  publishing: <T>(fn: () => Promise<T>) => Promise<T>;
  publishInstalled: () => Promise<string[]>;
  putBlob: (content: string) => Promise<string>;
  readHash: (abs: string, keep?: (bytes: Buffer) => void) => Promise<{ hash: string | null; stamp: string | null }>;
  readonly readOnly: ReadOnlyInfo | null;
  recordHistory: (docs: HistoryEntry['docs'], opts: CommitOptions & { runId?: string }) => Promise<void>;
  readonly recoveryNotes: string[];
  releaseConflict: (path: string) => void;
  removeCanonical: (path: string) => Promise<void>;
  removeDeletedCodeLocked: (conflict: Conflict) => Promise<{ ok: boolean; message?: string }>;
  restoreGeneratedLocked: (path: string) => Promise<void>;
  revision: number;
  routeTaken: (path: string, leaving?: ReadonlySet<string>) => Promise<string | null>;
  sameAsVersion: (path: string, disk: string | null, blob: string | null) => Promise<boolean>;
  saveAttempt: (path: string) => Promise<void>;
  saveConflicts: () => Promise<undefined>;
  saveCopy: (path: string, kind: Conflict['kind'], side: SavedCopy['side'], bytes: string | Buffer | null) => Promise<void>;
  savedCopies: SavedCopy[];
  saveLocalState: () => Promise<void>;
  savingProblems: (state: ProjectState) => Diagnostic[];
  seenHash: (abs: string, looked?: Looked) => Promise<string | undefined>;
  serialize: <T>(fn: () => Promise<T>, writes?: boolean) => Promise<T>;
  setRefusedSources: (standing: Map<string, RefusedSource>, opts?: { quiet?: boolean }) => void;
  readonly siteIcons: SiteIconMaker;
  recallSiteIcons: () => Promise<unknown>;
  siteIconSource: (dir?: string) => Promise<string>;
  sourcePathOf: (blob: string | null | undefined) => Promise<string | null>;
  state: ProjectState;
  stillOwner: () => Promise<boolean>;
  syncFoldersOf: (paths: string[]) => Promise<void>;
  readonly unsettled: boolean;
  writeFailure: (e: unknown) => WriteFailure | null;
  writeRevision: (revision: number) => Promise<void>;
}

// -------------------------------------------------------------------------------------------------------------------
// Blobs and journal
// -------------------------------------------------------------------------------------------------------------------

export async function putBlob(session: ConflictsHost, content: string): Promise<string> {
  const h = sha(content);
  const p = session.local('history', 'blobs', `${h}.json`);
  // Looked for without blocking: a save made during an AI request stores its versions through here.
  if (!(await pathExists(p))) await atomicWrite(p, content);
  return h;
}

/** Where each version in `blobs` (by hash) is stored, with its content. */
export function blobWrites(session: ConflictsHost, blobs: Map<string, string>): Array<{ path: string; data: string }> {
  return [...blobs].map(([h, content]) => ({ path: session.local('history', 'blobs', `${h}.json`), data: content }));
}

/** Store versions (by hash) for good, flushed together. */
export async function storeBlobs(session: ConflictsHost, blobs: Map<string, string>) {
  if (!blobs.size) return;
  const files = await stageWrites(session.blobWrites(blobs));
  try {
    for (const f of files) await f.replace();
    await syncStaged(files);
  } finally {
    await Promise.all(files.map((f) => f.discard()));
  }
}

export async function getBlob(session: ConflictsHost, h: string): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(h)) throw new Error('Invalid history blob reference.');
  const content = await fs.readFile(session.local('history', 'blobs', `${h}.json`), 'utf8');
  if (sha(content) !== h) throw new Error('A history blob is corrupted.');
  return content;
}

/** The authored source a component definition's text names, if any. */
function sourcePathIn(text: string | null | undefined): string | null {
  if (!text) return null;
  try {
    const def = JSON.parse(text) as { sourcePath?: unknown };
    return typeof def.sourcePath === 'string' && CUSTOM_SOURCE_RE.test(def.sourcePath) ? def.sourcePath : null;
  } catch {
    return null;
  }
}

/**
 * The authored source a stored component definition names, if any. One missing or damaged for good names none; one
 * that cannot be read just now is an error, never taken for one that names none (#6409).
 */
export async function sourcePathOf(session: ConflictsHost, blob: string | null | undefined): Promise<string | null> {
  if (!blob) return null;
  const text = await session
    .getBlob(blob)
    .catch((e: NodeJS.ErrnoException) => (typeof e?.code === 'string' && !isMissing(e) && e.code !== 'EISDIR' ? Promise.reject(e) : null));
  return sourcePathIn(text);
}

export async function diskContent(session: ConflictsHost, path: string): Promise<string | null> {
  return readIfExists(safeJoin(session.dir, path));
}

/** A project file's text, or null when it is not there: one that cannot be read just now is an error, never none. */
export function diskPresent(session: ConflictsHost, path: string): Promise<string | null> {
  return readPresent(safeJoin(session.dir, path));
}

export async function removeCanonical(session: ConflictsHost, path: string) {
  const abs = safeJoin(session.dir, path);
  await removeDurable(abs);
  await removeEmptyDirs(dirname(abs), join(session.dir, path.startsWith('src/') ? 'src' : 'siteorigin'));
}

// -------------------------------------------------------------------------------------------------------------------
// Canonical conflicts
// -------------------------------------------------------------------------------------------------------------------

/**
 * Hold SiteOrigin Studio's version of a document whose file was changed outside the app, replacing any earlier hold. `run`:
 * the hold an AI request's rollback leaves, with the version it tried to save (undefined: no usable reference).
 */
export function holdConflict(
  session: ConflictsHost,
  path: string,
  builder: string | null,
  reason: string,
  run?: { attempted: Attempt | undefined },
  deletedCode?: { definitionId: string }
) {
  session.pending.set(path, builder);
  session.attempts.delete(path);
  if (run?.attempted) session.attempts.set(path, run.attempted);
  session.conflicts = session.conflicts.filter((c) => c.path !== path);
  session.conflicts.push({
    path,
    reason,
    kind: 'canonical',
    ...(builder === null ? { builderMissing: true } : {}),
    ...(run ? { aiRun: true } : {}),
    ...(deletedCode ? { deletedCode } : {})
  });
}

export function releaseConflict(session: ConflictsHost, path: string) {
  session.pending.delete(path);
  session.attempts.delete(path);
  session.conflicts = session.conflicts.filter((c) => c.path !== path);
}

/** Canonical conflicts outlive a restart, so a reopened project never silently takes the external version. */
export async function saveConflicts(session: ConflictsHost) {
  const file = session.local('conflicts.json');
  if (!session.pending.size) return void (await fs.rm(file, { force: true }));
  const list = [];
  for (const [path, builder] of session.pending) {
    const held = session.conflicts.find((c) => c.path === path);
    const reason = held?.reason ?? 'Changed outside SiteOrigin Studio.';
    // The attempted version is stored like SiteOrigin Studio's, so garbage collection keeps it while the conflict is held.
    const a = session.attempts.get(path);
    const attempted = a && a.ref !== null && a.content !== undefined ? await session.putBlob(a.content) : a?.ref;
    const run = held?.aiRun ? { aiRun: true, ...(attempted === undefined ? {} : { attempted }) } : {};
    list.push({
      path,
      reason,
      builder: builder === null ? null : await session.putBlob(builder),
      ...run,
      ...(held?.deletedCode ? { deletedCode: held.deletedCode.definitionId } : {})
    });
  }
  await atomicWrite(file, toJson({ conflicts: list }));
}

/** Why opening stops at a list of conflicts, or a version it holds, that is there but cannot be read just now. */
const HOLD_UNREAD = (what: string) =>
  `${what} could not be read, so the project was not opened, to keep the choice between the versions still to be made. Check that you can read the files in its ${LOCAL_DIR} folder, then open it again.`;

export async function loadConflicts(session: ConflictsHost, read?: string | null, strict = false) {
  // One that is there but cannot be read is never taken for none, at an opening either (#6430): the next hold settled
  // or made would replace the only record of the others.
  const text =
    read === undefined
      ? await readPresent(session.local('conflicts.json')).catch(() => {
          throw new Error(HOLD_UNREAD(`The list of files in conflict (${LOCAL_DIR}/conflicts.json)`));
        })
      : read;
  // In a Retry (`strict`, reloadHolds), a version or file that cannot be read just now stops it: a hold is never let
  // go of for a passing fault. An opening goes on, but never takes a file it cannot read for one put back (undefined).
  const disk = (path: string): Promise<string | null | undefined> =>
    strict ? session.diskPresent(path) : session.diskPresent(path).catch(() => undefined);
  if (!text) return;
  let list: Array<{ path: string; reason: string; builder: string | null; aiRun?: unknown; attempted?: unknown; deletedCode?: unknown }> =
    [];
  try {
    list = JSON.parse(text).conflicts ?? [];
  } catch {
    return;
  }
  let settled = false;
  for (const c of list) {
    if (typeof c?.path !== 'string' || !isCanonicalPath(c.path)) continue;
    // A version gone or damaged has nothing left to choose; one there that cannot be read just now stops a Retry, and an
    // opening, rather than being dropped from the list (#6430).
    const builder =
      c.builder === null
        ? null
        : await session.getBlob(String(c.builder)).catch((e: NodeJS.ErrnoException) => {
            // Missing, or something other than a file where it should be: damaged, as attemptContent takes it.
            if (typeof e?.code !== 'string' || isMissing(e) || e.code === 'EISDIR') return undefined;
            if (strict) throw e;
            throw new Error(HOLD_UNREAD(`SiteOrigin Studio’s version of ${c.path}, kept while that file is in conflict,`));
          });
    if (builder === undefined) continue;
    const run = c.aiRun === true ? { attempted: attemptAt(c.attempted) } : undefined;
    // A deleted code component's file put back with other code while the project was closed is a changed file (#1540).
    // One that cannot be read just now is held as it was recorded.
    const deleted = typeof c.deletedCode === 'string' && builder !== null && ((await disk(c.path)) ?? null) === null;
    session.holdConflict(
      c.path,
      builder,
      deleted || typeof c.deletedCode !== 'string'
        ? String(c.reason ?? 'Changed outside SiteOrigin Studio.')
        : 'Changed outside SiteOrigin Studio.',
      run,
      deleted ? { definitionId: c.deletedCode as string } : undefined
    );
    await session.attemptContent(c.path);
    // Already settled outside the app (the file was put back): nothing to choose. What an AI request attempted is
    // kept first, as when it is settled in Project health; held until it is.
    const now = await disk(c.path);
    if (
      now !== undefined &&
      settledOnDisk(c.path, now, builder) &&
      (await session.saveAttempt(c.path).then(
        () => true,
        () => false
      ))
    ) {
      session.releaseConflict(c.path);
      settled = true;
      continue;
    }
    session.loadedHolds.add(c.path);
  }
  // Forgotten on disk too, or a later change to that file would bring the old choice back.
  if (settled) await session.saveConflicts();
}

/**
 * Settle one conflict. "restore" puts SiteOrigin Studio's version back (the external file is copied to the recovery
 * folder first); "keep" accepts the external file, but only when the project is still valid with it; "merge" (#4624)
 * writes the two merged difference by difference in its place, checked as "keep" checks the external file, and only
 * while the file on disk is still the one compared (`changed` when it is not).
 */
export function resolveConflict(
  session: ConflictsHost,
  path: string,
  choice: ConflictChoice,
  opts: ConvertOptions = {}
): Promise<{ ok: boolean; message?: string; definitionId?: string; changed?: true }> {
  // A code component's source put back, or a design's file converted, reaches the preview with the files generated
  // from it, as one update.
  return session.serialize(() =>
    session.publishing(async () => {
      if (!(await session.stillOwner())) return { ok: false, message: session.readOnly?.reason ?? LOCK_UNCHECKED };
      if (session.activeRun) return { ok: false, message: 'Stop the AI before resolving conflicts.' };
      if (session.unsettled) return { ok: false, message: UNSETTLED };
      const conflict = session.conflicts.find((c) => c.path === path);
      // A file not in conflict (settled meanwhile, by a second click or a reload, or never listed) is refused, never
      // reported as settled: the dialog says so rather than telling of a choice that was never made.
      if (!conflict) return { ok: false, message: 'That file is no longer in conflict.' };
      // Each changes the site's components and what is placed on its pages, which Content mode (#2403) protects.
      if ((choice === 'convert' || choice === 'remove') && contentModeOn(session.state))
        return {
          ok: false,
          message: `${choice === 'convert' ? 'Turning a design into a code component' : 'Removing a component and its placements'} changes the site’s design. ${CONTENT_MODE_UNLOCK}`
        };
      if (choice === 'convert') return session.convertEditedLocked(conflict, opts);
      if (choice === 'remove') return session.removeDeletedCodeLocked(conflict);
      // A code component's file kept deleted would leave the component with no code (#1540): it is removed instead.
      if (choice === 'keep' && session.codeOwnerOf(path) && (await absent(safeJoin(session.dir, path))))
        return { ok: false, message: `${path} is not there to keep. Put the file back, or remove the component.` };
      if (conflict.kind === 'generated') {
        if (choice === 'merge')
          return {
            ok: false,
            message: 'A generated file can’t be merged. Restore it, then make your edits in the page or a code component.'
          };
        if (choice !== 'restore')
          return { ok: false, message: 'A generated file can only be restored. Move your edits into the page or a code component.' };
        await session.restoreGeneratedLocked(path);
        return { ok: true };
      }
      const builder = session.pending.get(path) ?? null;
      let changed: HistoryEntry['docs'] = {};
      if (choice === 'restore') {
        const abs = safeJoin(session.dir, path);
        // Kept byte for byte, and listed under Saved copies, before it is replaced; a file that cannot be read is
        // never replaced unkept.
        const disk = await readFileAt(abs);
        if (disk === 'failed' || disk === 'changed')
          return {
            ok: false,
            message: `${path} could not be read, so it was not replaced. Check that it is a file you can open, then try again.`
          };
        // The attempted version first: one that cannot be read just now refuses the choice before anything is kept.
        await session.saveAttempt(path);
        if (disk !== 'missing') await session.saveCopy(path, 'canonical', 'external', disk.bytes);
        // Saved again while the copy was kept: that save is not replaced unkept either.
        const unchanged = async () => {
          // A file that was missing must still be missing, not merely one that cannot be looked at now.
          if (disk === 'missing' ? await absent(abs) : (await handleStamp(abs)) === disk.stamp) return true;
          throw new Error(`${path} changed while SiteOrigin Studio’s version was being put back, so it was not replaced. Try again.`);
        };
        if (builder === null) {
          await unchanged();
          await session.removeCanonical(path);
        } else {
          await atomicWrite(abs, builder, { beforeReplace: unchanged });
          session.absentSources.delete(path);
        }
        session.landing?.add(path);
        session.releaseConflict(path);
      } else {
        const merging = choice === 'merge';
        // What a merge writes, and the bytes on disk it was compared against, checked before anything is read.
        let compared: { bytes: Buffer; stamp: string } | null = null;
        if (merging) {
          const content = opts.content;
          if (typeof content !== 'string' || Buffer.byteLength(content) > MERGE_LIMIT || content.includes('\0'))
            return { ok: false, message: 'Choose which version of each difference to keep.' };
          const abs = safeJoin(session.dir, path);
          // A link would write the file it leads to, another of the project's perhaps, never checked as this one.
          if (
            await fs.lstat(abs).then(
              (st) => st.isSymbolicLink(),
              () => false
            )
          )
            return { ok: false, message: `${path} is a link to another file, so it can’t be merged. Use one version whole.` };
          const disk = await readFileAt(abs);
          if (disk === 'missing')
            return {
              ok: false,
              message: `${path} is no longer on disk, so there is nothing to merge with. Compare the versions again, then choose.`,
              changed: true
            };
          // Saved while it was being read: it is no longer the file compared.
          if (disk === 'changed') return { ok: false, message: CHANGED_SINCE_COMPARED, changed: true };
          if (disk === 'failed')
            return {
              ok: false,
              message: `${path} could not be read, so it was not replaced. Check that it is a file you can open, then try again.`
            };
          if (opts.expect === undefined || sha(disk.bytes) !== opts.expect)
            return { ok: false, message: CHANGED_SINCE_COMPARED, changed: true };
          // Only text is merged difference by difference, as Compare offers it: anything else is settled whole.
          if (builder === null || textOf(builder).state !== 'text' || builder.includes('\0') || textOf(disk.bytes).state !== 'text')
            return { ok: false, message: `${path} can’t be merged difference by difference. Use one version whole.` };
          compared = disk;
        }
        const which = merging ? 'merged version' : 'external version';
        const overlay = new Map(session.pending);
        if (merging) overlay.set(path, opts.content!);
        else overlay.delete(path);
        let next: ProjectState;
        let raw: Map<string, string>;
        try {
          const read = await readProject(session.dir, { overlay });
          next = read.state;
          raw = read.raw;
          session.noteCloudCopies(read.cloudCopies);
        } catch (e) {
          return {
            ok: false,
            message: `The ${which} of ${path} could not be read, so it was not ${merging ? 'used' : 'kept'}: ${(e as Error).message}`
          };
        }
        // Deleted while it was being kept: there is nothing to keep (#1540).
        if (!merging && session.codeOwnerOf(path) && !raw.has(path))
          return { ok: false, message: `${path} is not there to keep. Put the file back, or remove the component.` };
        // A merge is only of a file the project reads as one of its own: one it would pass over settles nothing.
        if (merging && !raw.has(path)) return { ok: false, message: `The merged version of ${path} is not a file the project can use.` };
        // Nor the author directory kept deleted, or kept as changed outside, while posts or collections still credit
        // authors it would take away (#6483): every other way the directory changes refuses that too (#4327). Refused
        // before anything is held or written. Nothing is edited while a file is held, so the credits change once it is
        // put back.
        const unnamed = path === AUTHORS_FILE ? newAuthorReferencesProblem(session.state, next) : null;
        if (unnamed)
          return {
            ok: false,
            message: `${merging ? 'Using the merged version of the author directory' : raw.has(path) ? 'Keeping the external version of the author directory' : 'Keeping the author directory deleted'} would take away authors the site still credits. ${unnamed.replace(
              'Credit those to someone else in the same change, then remove the author.',
              'Put the author directory back, then credit those to someone else before you remove the authors.'
            )}`
          };
        // Another code component's file deleted meanwhile is held, not taken as empty code (#1540).
        if (await session.holdDeletedCode(next, raw)) {
          await session.saveConflicts();
          session.emit('history');
        }
        const errors = session.introducedProblems(next);
        if (errors.length)
          return {
            ok: false,
            message: `${merging ? 'Using the merged version' : 'Keeping the external version'} of ${path} would leave the site inconsistent: ${errors
              .slice(0, 3)
              .map((d) => d.message)
              .join(
                ' '
              )} ${merging ? 'Choose differently for some of the differences, or use one version whole.' : "Restore SiteOrigin Studio's version instead, or fix the file."}`
          };
        const packages = await session.declaredPackages();
        // Checked together in the compile workers (#4280), and read in turn: the first with a problem is the one said.
        // A merge's own file is checked whatever it holds: the same code can have problems now (a package taken out).
        const recoded = (def: ComponentDefinition) =>
          def.source !== session.state.components[def.id]?.source || (merging && def.sourcePath === path);
        const edited = Object.values(next.components).filter((def) => {
          const was = session.state.components[def.id];
          return def.kind === 'code' && (recoded(def) || (!!was && controlsKey(was) !== controlsKey(def)));
        });
        const checks = inOrder(edited, async (def): Promise<Array<{ message: string }>> => {
          const errors = recoded(def)
            ? (await checkSvelteSource(def.source ?? '', { packages })).filter((p) => p.severity === 'error')
            : [];
          // Its layout controls (#6333) must still reach the page, as any save of its code is held to.
          return errors.length ? errors : (await newControlProblems(session.state.components[def.id], def)).map((message) => ({ message }));
        });
        for (const [i, def] of edited.entries()) {
          const bad = await checks[i]();
          if (bad.length)
            return {
              ok: false,
              message: `The ${merging ? 'merged' : 'external'} code for "${def.name}" has problems, so it was not ${merging ? 'used' : 'kept'}: ${bad[0].message}`
            };
        }
        const pin = themePinProblem(next);
        if (pin) return { ok: false, message: `The ${which} of ${path} was not ${merging ? 'used' : 'kept'}: ${pin}` };
        await session.saveAttempt(path);
        // Both versions a merge replaces are kept byte for byte, and listed under Saved copies, before it is written.
        if (compared) await session.saveCopy(path, 'canonical', 'external', compared.bytes);
        if (builder !== null) await session.saveCopy(path, 'canonical', 'builder', builder);
        if (compared) {
          // Written only over the file compared: one saved again meanwhile (while the copies were kept, say) stays.
          const abs = safeJoin(session.dir, path);
          const still = async () => (await handleStamp(abs)) === compared.stamp;
          const written = await atomicWrite(abs, opts.content!, { beforeReplace: still, retryCheck: still, within: session.dir }).catch(
            (e: unknown) => {
              if (e instanceof RenameConflict) return false;
              throw e;
            }
          );
          if (!written) return { ok: false, message: CHANGED_SINCE_COMPARED, changed: true };
          session.landing?.add(path);
        }
        // Frozen as it will be once it is the project, so its documents' texts are kept from here.
        const nextDocs = stateToDocs(frozen(next));
        changed = await session.diffDocs(session.docs, nextDocs);
        session.state = shareUnchanged(session.state, session.docs, next, nextDocs);
        session.docs = nextDocs;
        session.releaseConflict(path);
        session.noteAbsentSources(next, raw);
      }
      await session.saveConflicts();
      // Kept, the external version is a state installed from disk; put back, SiteOrigin Studio's is the one it had.
      const changedFiles = choice === 'restore' ? await session.publishGenerated(false) : await session.publishInstalled();
      session.revision++;
      if (Object.keys(changed).length)
        await session.recordHistory(changed, {
          label: choice === 'merge' ? 'Merge external change' : 'Keep external change',
          source: 'system',
          // The author's choice, made in the conversation open in the editor: its branch takes it (#5168).
          branch: session.branchOwner
        });
      await session.saveLocalState();
      // Kept, the external version brought every edited code with it (code with errors refuses the choice): nothing waits.
      if (choice !== 'restore') session.setRefusedSources(new Map(), { quiet: true });
      session.emit('changed', {
        revision: session.revision,
        changedDocs: Object.keys(changed),
        changedFiles,
        label: 'Resolve conflict',
        source: 'user'
      } satisfies SessionEvent);
      return { ok: true };
    })
  );
}

/**
 * A design's file edited outside the app made a project code component (#737): the edited file, as it reads from the
 * custom folder, is the component's code, and every placement of the design places it instead. Checked as any code is
 * before anything changes. Then the edited file is kept under Saved copies and claimed as the app's, so the save itself
 * (one step of history) writes the design's file again, once its journal is down: a save stopped at any point leaves
 * the edited file there, still listed, never lost, and one that did not start leaves the conflict as it was.
 */
export async function convertEditedLocked(
  session: ConflictsHost,
  conflict: Conflict,
  opts: ConvertOptions
): Promise<{ ok: boolean; message?: string; definitionId?: string }> {
  const path = conflict.path;
  const refuse = (message: string) => ({ ok: false, message });
  if (conflict.kind !== 'generated' || !conflict.convert)
    return refuse('Only a component’s own file, edited outside SiteOrigin Studio, can become a code component.');
  // Asked here, as every way of making code is, whoever asks: only a plain yes allows it.
  if (opts.codeAllowed !== true)
    return refuse('Custom code needs Developer mode. Turn on Developer mode in Settings to convert this file into a code component.');
  // The project's own files are written by the conversion: a conflict on one of them is settled first.
  if (session.pending.size) return refuse('Settle the conflicts of the project’s own files first.');
  const design = designAt(session.state, path);
  if (!design || design.id !== conflict.convert.definitionId)
    return refuse('That file is no longer a component’s own file, so it was not converted.');
  const abs = safeJoin(session.dir, path);
  // Read again just before converting: what is converted, kept and checked is exactly what is there now.
  const disk = await readFileAt(abs);
  if (disk === 'missing') return refuse(`${path} is no longer there, so there is nothing to convert.`);
  if (disk === 'failed' || disk === 'changed')
    return refuse(`${path} could not be read, so it was not converted. Check that it is a file you can open, then try again.`);
  if (opts.expect !== undefined && sha(disk.bytes) !== opts.expect) return refuse(CHANGED_SINCE_COMPARED);
  const builder = await session.generatedContent(path);
  if (builder === undefined) return refuse('That file is no longer generated.');
  // Put back as SiteOrigin Studio's version meanwhile: nothing of anyone's to convert, and no conflict once looked at.
  if (
    disk.bytes.equals(typeof builder === 'string' ? Buffer.from(builder) : builder) ||
    sha(disk.bytes) === session.generated.files[path]
  ) {
    const changedFiles = await session.publishGenerated(false);
    session.emit('changed', {
      revision: session.revision,
      changedDocs: [],
      changedFiles,
      label: 'Resolve conflict',
      source: 'user'
    } satisfies SessionEvent);
    return refuse('The file is SiteOrigin Studio’s version again, so there is nothing to convert.');
  }
  const text = textOfBytes(disk.bytes);
  if (text === null) return refuse(`${path} is not text, so it can’t become a code component.`);
  const next = clone(session.state);
  let made: { definitionId: string; sourcePath: string };
  try {
    made = convertEditedDesign(next, design.id, text);
  } catch (e) {
    return refuse((e as Error).message);
  }
  const def = next.components[made.definitionId];
  // A contact form's copy for AI agents is written only while the site declares tools: the code imports the form.
  const adapters = new Map(
    Object.values(next.components).flatMap((d) => (isWebMcpForm(d) ? [[webMcpFormFile(d), defFile(d)] as const] : []))
  );
  def.source = await relocateSource(text, path, made.sourcePath, (target) => adapters.get(target));
  // The parts and slots the edited code shows for itself are declared too, as for any code saved.
  const names = await codeContractNames(def.source);
  if (names) declareCodeNames(def, names);
  const pin = themePinProblem(next);
  if (pin) return refuse(pin);
  // Held to what any code component is, with every import it makes found in the project as it will be.
  let files: Map<string, string>;
  try {
    files = session.generate(next, false);
  } catch (e) {
    return refuse(`The project could not be generated with the code component: ${(e as Error).message}`);
  }
  const resolve = componentSources(next.components);
  const exists = session.projectModules(next, files);
  const problems = (
    await checkSvelteSource(def.source, {
      filename: def.sourcePath,
      contract: {
        slots: def.slots,
        parts: def.parts,
        filled: filledSlots(next, def),
        variantAxes: def.variantAxes,
        properties: def.properties
      },
      // The design's properties, which the converted file must still take under the keys its design's file did.
      manifest: { ...def, designFile: true },
      resolve,
      modules: exists,
      packages: await session.declaredPackages()
    })
  ).filter((p) => p.severity === 'error');
  if (problems.length)
    return refuse(
      `The edited file can’t become a code component: ${problems.map((e) => (e.line ? `line ${e.line}: ` : '') + e.message).join(' ')} Fix the file and try again, or use SiteOrigin Studio’s version.`
    );
  const introduced = introducedDiagnostics(session.savingProblems(session.state), session.savingProblems(next));
  if (introduced.length) return refuse(`The edited file can’t become a code component: ${introduced.map((d) => d.message).join(' ')}`);
  // Kept byte for byte, and listed under Saved copies, before anything is replaced.
  await session.saveCopy(path, 'generated', 'external', disk.bytes);
  const claimed = session.generated.files[path];
  session.generated.files[path] = sha(disk.bytes);
  const before = session.state;
  try {
    await session.persist(next, { label: `Convert “${design.name}” to code`, source: 'user', wholeProject: true });
  } catch (e) {
    const why = (e as Error).message;
    // Stopped part way (or unsure how far it got): reopening finishes it, or finds the file still in conflict.
    if (session.state !== before || session.unsettled)
      return refuse(
        `The conversion could not be finished: ${why} Choose Retry in Project health, or close and reopen the project: either finishes the conversion, or shows the file in conflict as it was.`
      );
    // Nothing of it installed: the edited file is someone else's again, still in conflict, to choose for again.
    if (claimed === undefined) delete session.generated.files[path];
    else session.generated.files[path] = claimed;
    return refuse(
      e instanceof DiskConflictError
        ? `${why} Nothing was converted.`
        : `The conversion could not be saved, so nothing was converted: ${why}`
    );
  }
  // Saved again outside the app while it was being converted: that newer version stays, listed again.
  if (session.conflicts.some((c) => c.path === path))
    return {
      ok: true,
      definitionId: made.definitionId,
      message: `${path} was saved again while it was being converted. The version read is now the code component; the newer one is listed again.`
    };
  return { ok: true, definitionId: made.definitionId };
}

/**
 * Remove a code component whose file was deleted outside the app, with every placement of it, as one step of History
 * that Undo takes back, file and all (#1540). Checked as any edit is before anything changes; refused while the file
 * is back, while other components need it, or while another file is in conflict. The hold stays until the removal is
 * saved, so one that fails leaves the file to be put back.
 */
export async function removeDeletedCodeLocked(session: ConflictsHost, conflict: Conflict): Promise<{ ok: boolean; message?: string }> {
  const path = conflict.path;
  const refuse = (message: string) => ({ ok: false, message });
  if (!conflict.deletedCode) return refuse('Only a code component whose file was deleted can be removed here.');
  const id = conflict.deletedCode.definitionId;
  const def = Object.hasOwn(session.state.components, id) ? session.state.components[id] : undefined;
  // The component has gone already (removed with its file before a crash, say): there is nothing left to hold.
  if (!def || def.sourcePath !== path) {
    session.releaseConflict(path);
    await session.saveConflicts();
    session.emit('history');
    return { ok: true };
  }
  // Other deleted code components' files may stay held: this writes none of them. Any other conflict is settled first.
  const others = [...session.pending.keys()].filter((p) => p !== path);
  if (others.some((p) => !session.conflicts.find((c) => c.path === p)?.deletedCode))
    return refuse('Settle the other file conflicts first.');
  // Another deleted file put back, and not loaded yet, may now need this component: it is loaded first.
  for (const p of others)
    if (!(await absent(safeJoin(session.dir, p))))
      return refuse(`${p} is back and still being loaded, so “${def.name}” was not removed. Try again in a moment.`);
  if (!(await absent(safeJoin(session.dir, path))))
    return refuse(`${path} is back, so “${def.name}” was not removed. Compare the versions, then choose again.`);
  const dependents = dependentsOf(session.state, def.id);
  if (dependents.length)
    return refuse(
      `“${def.name}” is used in the code of ${dependents.map((d) => `“${d.name}”`).join(', ')}, so it was not removed. Change that code first, or put the file back.`
    );
  const { operations, placements } = removalWithPlacements(session.state, def.id);
  let next: ProjectState;
  try {
    next = applyOperations(session.state, operations).state;
  } catch (e) {
    return refuse(`“${def.name}” could not be removed: ${(e as Error).message}`);
  }
  const introduced = introducedDiagnostics(session.savingProblems(session.state), session.savingProblems(next));
  if (introduced.length) return refuse(`“${def.name}” could not be removed: ${introduced.map((d) => d.message).join(' ')}`);
  const builder = session.pending.get(path) ?? null;
  const before = session.state;
  // Released for the save, which the hold would refuse: History's step keeps the code last loaded as the file's before.
  // Its placements were found in the project as loaded: one added outside the app since (a page saved in another
  // editor the watch has not delivered) would be left placing a component that is gone, so the save, worked out from
  // the whole project, waits for it.
  session.releaseConflict(path);
  try {
    await session.persist(next, {
      label: placements
        ? `Remove “${def.name}” and its ${placements === 1 ? 'placement' : `${placements} placements`}`
        : `Remove “${def.name}”`,
      source: 'user',
      absent: new Set([path]),
      wholeProject: true
    });
  } catch (e) {
    const why = (e as Error).message;
    if (session.state !== before || session.unsettled)
      return refuse(
        `The removal could not be finished: ${why} Choose Retry in Project health, or close and reopen the project, to finish it.`
      );
    session.holdConflict(path, builder, conflict.reason, undefined, conflict.deletedCode);
    session.emit('history');
    return refuse(
      e instanceof DiskConflictError ? `${why} Nothing was removed.` : `The removal could not be saved, so nothing was removed: ${why}`
    );
  }
  await session.saveConflicts();
  return { ok: true };
}

// -------------------------------------------------------------------------------------------------------------------
// Comparing conflict versions, and saved copies
// -------------------------------------------------------------------------------------------------------------------

/**
 * The versions of a file in conflict, as text to compare: SiteOrigin Studio's, and the one on disk now. A conflict an
 * AI request's rollback left also shows the version that request tried to save.
 */
export async function compareConflict(
  session: ConflictsHost,
  path: string
): Promise<{ ok: boolean; builder?: FileText; disk?: FileText; attempted?: FileText; message?: string }> {
  const conflict = session.conflicts.find((c) => c.path === path);
  if (!conflict) return { ok: false, message: 'That file is no longer in conflict.' };
  let builder: string | Buffer | null | undefined;
  try {
    builder =
      conflict.kind === 'canonical'
        ? (session.pending.get(path) ?? null)
        : conflict.builderMissing
          ? null
          : await session.generatedContent(path);
  } catch {
    builder = undefined;
  }
  const disk = await readText(safeJoin(session.dir, path));
  const shown = (v: string | Buffer | null | undefined): FileText =>
    v === undefined ? { state: 'unreadable' } : v === null ? { state: 'missing' } : textOf(v);
  return { ok: true, builder: shown(builder), disk, ...(conflict.aiRun ? { attempted: shown(await session.attemptContent(path)) } : {}) };
}

/** What a saved copy holds. Only a copy on the list is read, and only as the plain file it was saved as. */
export async function readSavedCopy(session: ConflictsHost, id: string): Promise<{ ok: boolean; content?: FileText; message?: string }> {
  const copy = session.savedCopies.find((c) => c.id === id);
  if (!copy) return { ok: false, message: 'That saved copy is no longer listed.' };
  if (copy.removed) return { ok: true, content: { state: 'missing' } };
  // A link in the recovery folder could lead anywhere: only a plain file is read.
  const abs = (() => {
    try {
      return safeJoin(session.dir, copy.file);
    } catch {
      return null;
    }
  })();
  const plain =
    abs !== null &&
    (await fs.lstat(abs).then(
      (st) => st.isFile(),
      () => false
    ));
  return { ok: true, content: plain ? await readText(abs) : { state: 'missing' } };
}

/** Take a saved copy off the list. Its file stays in the recovery folder. */
export function dismissSavedCopy(session: ConflictsHost, id: string): Promise<{ ok: boolean; message?: string }> {
  return session.serialize(async () => {
    if (!(await session.stillOwner())) return { ok: false, message: session.readOnly?.reason ?? LOCK_UNCHECKED };
    if (!session.savedCopies.some((c) => c.id === id)) return { ok: true };
    // The list on disk is the one to take it off.
    let listed: SavedCopy[];
    try {
      listed = await session.loadSavedCopies({ forWrite: true });
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    await atomicWrite(
      safeJoin(session.dir, `${LOCAL_DIR}/recovery/${SAVED_COPIES}`),
      toJson({ copies: listed.filter((c) => c.id !== id) })
    );
    const gone = session.savedCopies.find((c) => c.id === id);
    if (gone) session.dismissedCopies.set(id, gone);
    session.savedCopies = session.savedCopies.filter((c) => c.id !== id);
    return { ok: true };
  });
}

/**
 * Put a saved copy taken off the list in this opening back on it (Undo), newest first as the list is kept. Only an
 * entry this opening took off is put back, and only while its file is still a plain file in the recovery folder.
 */
export function restoreSavedCopy(session: ConflictsHost, id: string): Promise<{ ok: boolean; message?: string }> {
  return session.serialize(async () => {
    if (!(await session.stillOwner())) return { ok: false, message: session.readOnly?.reason ?? LOCK_UNCHECKED };
    if (session.savedCopies.some((c) => c.id === id)) return { ok: true };
    const copy = session.dismissedCopies.get(id);
    if (!copy) return { ok: false, message: 'That saved copy can’t be put back on the list.' };
    const plain = copy.removed || (await (async () => (await fs.lstat(safeJoin(session.dir, copy.file))).isFile())().catch(() => false));
    if (!plain)
      return { ok: false, message: 'That saved copy’s file is no longer in the recovery folder, so it wasn’t put back on the list.' };
    let listed: SavedCopy[];
    try {
      listed = await session.loadSavedCopies({ forWrite: true });
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    const newest = (a: SavedCopy, b: SavedCopy) => b.savedAt - a.savedAt;
    await atomicWrite(
      safeJoin(session.dir, `${LOCAL_DIR}/recovery/${SAVED_COPIES}`),
      toJson({ copies: [...listed.filter((c) => c.id !== id), copy].sort(newest) })
    );
    session.savedCopies = [...session.savedCopies, copy].sort(newest);
    session.dismissedCopies.delete(id);
    return { ok: true };
  });
}

/**
 * The text of the version an AI request tried to save (null: it removed the file; undefined: it cannot be read). A
 * blob that could not be read is read again each time, until it can be; one gone or damaged is marked `lost`.
 */
export async function attemptContent(session: ConflictsHost, path: string): Promise<string | null | undefined> {
  const a = session.attempts.get(path);
  if (!a) return undefined;
  if (a.ref === null) return null;
  if (a.content === undefined) {
    try {
      const text = await fs.readFile(session.local('history', 'blobs', `${a.ref}.json`), 'utf8');
      if (sha(text) === a.ref) a.content = text;
      a.lost = a.content === undefined;
    } catch (e) {
      // Missing, or something other than a file where it should be: damaged, not merely unreadable for now.
      a.lost = isMissing(e) || (e as NodeJS.ErrnoException).code === 'EISDIR';
    }
  }
  return a.content;
}

/**
 * List the version an AI request tried to save under Saved copies, as its conflict is settled, however it is: it is
 * never offered as a choice, so this copy is the only place it stays. A removal attempted is listed with no file.
 * One that cannot be read just now refuses (the conflict stays, to try again); one whose blob is gone or damaged has
 * nothing left to keep, and never keeps the conflict from being settled.
 */
export async function saveAttempt(session: ConflictsHost, path: string) {
  const attempted = await session.attemptContent(path);
  if (attempted !== undefined) return session.saveCopy(path, 'canonical', 'attempted', attempted);
  if (session.attempts.get(path)?.lost === false)
    throw new Error(`The version the AI request tried to save for ${path} could not be read, so nothing was changed. Try again.`);
}

/**
 * Where the saved copy named `name` of `path` goes: the file's own name is cut short, as the list says where it came from
 * in full, and a deep route must not make a name too long to save. Only ever inside this project: a recovery folder that
 * is a link elsewhere is not written through.
 */
const copyFile = (name: string, path: string, side: SavedCopy['side']) =>
  `${LOCAL_DIR}/recovery/${name}-${path.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)}.${side}`;

/**
 * Keep one version of a file in conflict before the other replaces it, and list it under Saved copies so it can be
 * found again, also after the project is reopened. The copy is listed before anything is replaced: a crash between
 * the two leaves it in the recovery folder, never lost.
 */
export async function saveCopy(
  session: ConflictsHost,
  path: string,
  kind: Conflict['kind'],
  side: SavedCopy['side'],
  bytes: string | Buffer | null
) {
  const id = randomBytes(8).toString('hex');
  const savedAt = Date.now();
  // Named for its time too, and made unique by its ID, so it never replaces an earlier copy.
  const file = copyFile(`${savedAt}-${id}`, path, side);
  const list = safeJoin(session.dir, `${LOCAL_DIR}/recovery/${SAVED_COPIES}`);
  // A version that has no file (an AI request that removed it) is listed with nothing written.
  if (bytes !== null) await atomicWrite(safeJoin(session.dir, file), bytes);
  // Read again first: the list on disk is the one to add to, entries whose copy is away for now included.
  const listed = await session.loadSavedCopies({ forWrite: true });
  const copy: SavedCopy = { id, path, kind, side, savedAt, file, ...(bytes === null ? { removed: true } : {}) };
  await atomicWrite(list, toJson({ copies: [copy, ...listed] }));
  session.savedCopies = [copy, ...session.savedCopies];
}

/**
 * Save a copy of SiteOrigin Studio's version of each of `docs`, the list read and written once for them all: many may be
 * kept at one opening. With the list unreadable nothing is written. Each is named for its path and text, so one made
 * again after a write that failed takes the place of what that left.
 */
export async function saveCopies(session: ConflictsHost, docs: ReadonlyArray<{ path: string; text: string }>) {
  if (!docs.length) return;
  const listed = await session.loadSavedCopies({ forWrite: true });
  const savedAt = Date.now();
  const copies = docs.map(({ path, text }): SavedCopy => {
    const id = copyId(path, sha(text));
    return { id, path, kind: 'canonical', side: 'builder', savedAt, file: copyFile(id, path, 'builder') };
  });
  await inBatches([...copies.entries()], ([i, c]) => atomicWrite(safeJoin(session.dir, c.file), docs[i].text));
  const made = new Set(copies.map((c) => c.id));
  const list = [...copies, ...listed.filter((c) => !made.has(c.id))];
  await atomicWrite(safeJoin(session.dir, `${LOCAL_DIR}/recovery/${SAVED_COPIES}`), toJson({ copies: list }));
  session.savedCopies = [...copies, ...session.savedCopies.filter((c) => !made.has(c.id))];
}

/**
 * The saved copies list as stored, keeping only well-formed entries whose copy is a plain file in the recovery
 * folder. A list that cannot be read lists nothing. `forWrite` (before it is written again): a list that is not
 * a list of copies is moved aside under another name first, and one that cannot be read now (locked, or no
 * permission) refuses the write, so the entries either holds are never written over.
 */
export async function loadSavedCopies(session: ConflictsHost, opts: { forWrite?: boolean } = {}): Promise<SavedCopy[]> {
  // Never through a recovery folder that is a link out of the project: not even to set a list aside.
  const file = opts.forWrite ? safeJoin(session.dir, `${LOCAL_DIR}/recovery/${SAVED_COPIES}`) : session.local('recovery', SAVED_COPIES);
  let list: unknown = [];
  let text: string | null = null;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (e) {
    if (!isMissing(e) && opts.forWrite)
      throw new Error(
        `The list of saved copies (${LOCAL_DIR}/recovery/${SAVED_COPIES}) could not be read, so nothing was changed: ${(e as Error).message}`
      );
  }
  if (text !== null) {
    try {
      list = JSON.parse(text).copies;
    } catch {
      list = undefined;
    }
    if (!Array.isArray(list)) {
      list = [];
      if (opts.forWrite) await fs.rename(file, session.local('recovery', `copies-unreadable-${Date.now()}.json`));
    }
  }
  // Every well-formed entry is kept in the list as stored, so a copy that is away for a while (a sync tool moved
  // it) is listed again once it is back; only those whose copy is a plain file here now are shown.
  const all: SavedCopy[] = [];
  const shown: SavedCopy[] = [];
  for (const c of Array.isArray(list) ? list : []) {
    if (!isSavedCopy(c) || all.some((x) => x.id === c.id)) continue;
    const entry: SavedCopy = {
      id: c.id,
      path: c.path,
      kind: c.kind,
      side: c.side,
      savedAt: c.savedAt,
      file: c.file,
      ...(c.removed ? { removed: true } : {})
    };
    all.push(entry);
    // One entry that cannot be checked (it leads outside the project) is left out; the rest still are shown. A
    // version that had no file has none to check.
    const plain = c.removed || (await (async () => (await fs.lstat(safeJoin(session.dir, c.file))).isFile())().catch(() => false));
    if (plain) shown.push(entry);
  }
  session.savedCopies = shown.sort((a, b) => b.savedAt - a.savedAt);
  return all;
}

/**
 * What SiteOrigin Studio generates for a file now: the clean source, a theme file copied from its pack, or one of
 * the website's icons (undefined while they cannot be made).
 */
export async function generatedContent(session: ConflictsHost, path: string): Promise<string | Buffer | undefined> {
  const clean = session.generate(session.state, false);
  const copy = packFileCopies(session.state).find((c) => c.path === path);
  if (!clean.has(path) && !copy && SITE_ICON_PATHS.includes(path))
    return (await session.siteIcons.make(session.dir, session.state)).files?.get(path);
  return clean.get(path) ?? (copy ? await readPackFile(copy.pack, copy.file, copy.digest) : undefined);
}

/**
 * Make the website's icons again when what they are made from changed with no document changing (a favicon file put
 * back or replaced in the folder, or a set a save stopped waiting for now ready), publishing them as any save does.
 * Gives the key of what the publication made them from, whether it carried them and, when not, whether they are
 * still being drawn (rather than impossible to make now), or null when the project is not this app's to write.
 */
export function refreshSiteIcons(session: ConflictsHost): Promise<{ key: string; published: boolean; drawing: boolean } | null> {
  return session.serialize(async () => {
    if (session.readOnly || session.unsettled || !(await session.stillOwner())) return null;
    const key = await session.siteIconSource();
    // Published already, unless a newer drawing of the same input has been made since (a picture tried again after
    // the monogram stood in for it).
    const made = session.siteIcons.madeId(key);
    if (session.iconsPublished?.key === key && (made === null || made === session.iconsPublished.id))
      return { key, published: true, drawing: false };
    const before = JSON.stringify(session.conflicts);
    const changedFiles = await session.publishInstalled();
    if (changedFiles.length || JSON.stringify(session.conflicts) !== before)
      session.emit('changed', {
        revision: session.revision,
        changedDocs: [],
        changedFiles,
        label: 'Update site icons',
        source: 'system'
      } satisfies SessionEvent);
    const asked = session.iconsAsked ?? key;
    const published = asked === session.iconsPublished?.key;
    return { key: asked, published, drawing: !published && session.siteIcons.drawing(asked) };
  });
}

/**
 * Whether generated files were edited outside the app, or put back, since the last publication named them (#2237):
 * the preview's dev server shows such an edit at once, so Project health says so at once too, not at the next save.
 * The watch names the files (or folders of them) as they are saved; with no `paths`, every file the app claims is
 * looked at (the editor window brought to the front again). Only when a file's conflict would come or go is the
 * publication run, as any save runs it; the app's own files, as it left them, cost a stat each. 'busy' while an AI
 * request holds the project, so the caller asks again once it has ended.
 */
export function checkGeneratedFiles(session: ConflictsHost, paths?: Iterable<string>): Promise<'busy' | 'checked'> {
  const named = paths ? [...new Set(paths)] : null;
  return session.serialize(async () => {
    if (session.activeRun) return 'busy';
    if (session.readOnly || session.unsettled) return 'checked';
    const prev = session.generated.files;
    const inflight = session.generated.pending ?? {};
    const held = new Set(session.conflicts.filter((c) => c.kind === 'generated').map((c) => c.path));
    const all = [...new Set([...Object.keys(prev), ...Object.keys(inflight), ...held])];
    const looked = named ? all.filter((p) => named.some((n) => p === n || p.startsWith(`${n}/`))) : all;
    // A conflict found as a file was about to be replaced came too late for the rest of that publication to allow
    // for it (no page served as plain HTML while generated code is someone else's): the next one does.
    let due = session.lateConflict;
    const pass = new FolderPass();
    const files = looked.flatMap((path) => {
      try {
        return [{ path, ...safeJoinLooking(session.dir, path, pass) }];
      } catch {
        return [];
      }
    });
    const hashes = due
      ? []
      : await inBatches(files, async (f) => (await session.seenHash(f.abs, f.st)) ?? (await session.readHash(f.abs)).hash);
    for (const [i, hash] of hashes.entries()) {
      const { path, abs } = files[i];
      // Someone else's: anything there that is none of the app's own versions, nor what it would write there now (a
      // held file put back as the app generates it today). A file gone is written again by the next save, as ever.
      const edited = hash !== null && hash !== prev[path] && hash !== inflight[path] && hash !== session.contentHashes.get(abs)?.hash;
      if (edited !== held.has(path)) {
        due = true;
        break;
      }
    }
    if (!due || !(await session.stillOwner())) return 'checked';
    const before = JSON.stringify([session.conflicts, session.keptPageModules]);
    let changedFiles: string[];
    try {
      changedFiles = await session.publishInstalled();
    } catch {
      // The save is unfinished now (publishInstalled): the editor says so.
      session.emit('history');
      return 'checked';
    }
    if (changedFiles.length || JSON.stringify([session.conflicts, session.keptPageModules]) !== before)
      session.emit('changed', {
        revision: session.revision,
        changedDocs: [],
        changedFiles,
        label: 'Generated files checked',
        source: 'system'
      } satisfies SessionEvent);
    return 'checked';
  });
}

/**
 * Wait, without holding the project's lock, until the website's icons for the project as it is now are made or
 * cannot be: an export then finds them ready rather than going out with icons a save stopped waiting for.
 */
export async function prepareSiteIcons(session: ConflictsHost): Promise<void> {
  if (session.readOnly) return;
  // Icons the project holds that are known to be the very drawing (recallSiteIcons) are taken before any is drawn: an
  // opening that took the last publication's record (reopen-record.ts) has not looked at them yet.
  await session.serialize(() => session.recallSiteIcons(), false);
  await session.siteIcons.make(session.dir, session.state, Infinity);
}

/** The key naming what the website's icons are made from now, read from the project or from a copy of it in `dir`. */
export async function siteIconSource(session: ConflictsHost, dir = session.dir): Promise<string> {
  return (await session.siteIcons.input(dir, session.state)).key;
}

/** Whether the icons made from `key` are being drawn, or waiting to be; or cannot be made now. */
export function siteIconsDrawing(session: ConflictsHost, key: string): boolean {
  return session.siteIcons.drawing(key);
}

export function siteIconsUnmakeable(session: ConflictsHost, key: string): boolean {
  return session.siteIcons.unmakeable(key);
}

/**
 * A change stopped because a file was saved outside the app: refused cleanly, to be tried again once the file is
 * read, unless part of the change was already on disk, which only reopening the project can finish.
 */
export function diskConflict(session: ConflictsHost, e: DiskConflictError): NonNullable<ApplyResult['error']> {
  // Its journal could not be confirmed gone, so nothing more is saved; yet there is none for reopening to finish.
  if (session.unsettled && session.writeFailure(e) === 'blocked')
    return { code: 'CONFLICT', message: STOPPED_UNSAVED, recoverable: false, details: { save: 'blocked' } };
  // Its journal is on disk: reopening finishes it, so the editor keeps the typed text only to copy (#1435).
  return session.unsettled
    ? {
        code: 'CONFLICT',
        message: e instanceof EntryArrivedError ? ENTRY_KEPT_PART_WAY : STOPPED_PART_WAY,
        recoverable: false,
        ...(session.writeFailure(e) === 'unfinished' ? { details: { save: 'unfinished' } } : {})
      }
    : { code: 'CONFLICT', message: e.message, recoverable: true };
}

/** Before/after blobs for every document that differs between two document maps. */
export async function diffDocs(
  session: ConflictsHost,
  prev: Map<string, string>,
  next: Map<string, string>
): Promise<HistoryEntry['docs']> {
  const changed: HistoryEntry['docs'] = {};
  for (const p of new Set([...prev.keys(), ...next.keys()])) {
    const b = prev.get(p);
    const a = next.get(p);
    if (b === a) continue;
    changed[p] = { before: b === undefined ? null : await session.putBlob(b), after: a === undefined ? null : await session.putBlob(a) };
  }
  return changed;
}

/** Whether `disk` is the stored version `blob` of `path`, as a save's check of a file before replacing it sees it. */
export async function sameAsVersion(session: ConflictsHost, path: string, disk: string | null, blob: string | null): Promise<boolean> {
  if (disk === null || blob === null) return false;
  const version = await session.getBlob(blob).catch(() => null);
  return version !== null && sameContent(path, disk, version);
}

/**
 * What becomes of the save that stopped with the journal of `revision` on disk if the author leaves without it (#6489;
 * UnfinishedSaveFate), and with `discard`, its journal let go of when nothing of it reached the files. Only a journal
 * every file of which still holds the version it replaced, and that finishes no AI request, is let go of: one that
 * changed any file already is the only way back to a whole project, and reopening finishes it. Called under the lock.
 */
export async function unfinishedSaveFate(
  session: ConflictsHost,
  revision: number,
  discard: boolean
): Promise<'none' | 'kept' | 'discardable' | 'discarded'> {
  // Read strictly: one that cannot be read just now is never taken for none, which reopening could still finish.
  const text = await readPresent(session.local('journal.json'));
  if (text === null) return 'none';
  let journal: Partial<Journal> | null;
  try {
    journal = JSON.parse(text);
  } catch {
    // One that cannot be read is set aside by reopening, never finished: nothing of this save comes back with it.
    return 'none';
  }
  if (!journal || typeof journal !== 'object' || journal.revision !== revision) return 'none';
  if (
    journal.schemaVersion !== SCHEMA_VERSION ||
    !Array.isArray(journal.writes) ||
    !Array.isArray(journal.deletes) ||
    journal.finishRun !== undefined ||
    journal.runMarker !== undefined ||
    (Array.isArray(journal.runFiles) && journal.runFiles.length > 0)
  )
    return 'kept';
  // Each file as the save found it: read strictly, so one that cannot be read just now is never taken for untouched.
  // A file held for the author to choose (a Retry found it changed) keeps a version of this save's: never let go of here.
  // Every hold is in `pending` while it stands, one read from the conflict list included; one resolved since is not.
  const untouched = async (path: unknown, before: unknown) => {
    if (typeof path !== 'string' || !isCanonicalPath(path) || session.pending.has(path)) return false;
    const disk = await session.diskPresent(path);
    return (disk === null ? null : sha(disk)) === before;
  };
  for (const w of journal.writes) if (!(await untouched(w?.path, w?.before))) return 'kept';
  for (const d of journal.deletes) if (!(await untouched(d?.path, d?.before))) return 'kept';
  if (!discard) return 'discardable';
  // The versions it had not stored yet go with it: nothing else names them.
  await removeDurable(session.local('journal.json'));
  return 'discarded';
}

/**
 * Roll forward an interrupted publication: every intended write is stored as a blob before any file is replaced. Says
 * whether there was a journal to finish (`none`), one that could not be finished and was set aside (`set-aside`), or
 * one finished (`finished`).
 */
export async function recoverJournal(
  session: ConflictsHost,
  replayed: Set<string> | null = null
): Promise<'none' | 'set-aside' | 'finished' | 'unfinished'> {
  // Retry (which passes `replayed`) reads strictly whatever decides what it writes over, sets aside or lets go of: a
  // file that cannot be read just now stops it, to be tried again, never taken for none. Opening reads as it always has.
  const strict = replayed !== null;
  // Whether a version's read failed for now, not for good (#6425): Retry takes any failure but a missing file for one, as
  // it always has; opening, which must not be locked out for good, takes neither a missing path nor a folder in its place.
  const passing = (e: NodeJS.ErrnoException) =>
    typeof e?.code === 'string' && e.code !== 'ENOENT' && (strict || (!isMissing(e) && e.code !== 'EISDIR'));
  // A project file as this save finds it, or null when it is not there. One that cannot be read just now is never taken
  // for none (#6409): a creation's replay would write over whatever another computer put there, so opening stops with the
  // save kept, to be finished, or held against that file, once it can be read.
  const unread = (path: string, e: NodeJS.ErrnoException) =>
    Promise.reject(
      strict
        ? e
        : new Error(
            `This project has an interrupted save that could not be finished, because ${path} could not be read just now. Check that you can read it, then open the project again.`,
            { cause: e }
          )
    );
  const onDisk = (path: string) =>
    session.diskPresent(path).catch((e: NodeJS.ErrnoException) => (typeof e?.code === 'string' && !passing(e) ? null : unread(path, e)));
  const j = await readIfExists(session.local('journal.json'));
  // One that is there but cannot be read is never taken for none: the next save would replace the only copy of what
  // it was saving (#1435). Nor, in a Retry, one that cannot even be looked at.
  if (
    j === null &&
    (await fs.lstat(session.local('journal.json')).then(
      () => true,
      (e: NodeJS.ErrnoException) => strict && e.code !== 'ENOENT'
    ))
  )
    throw new Error(
      'This project has an interrupted save that could not be read. Check that you can read and write the files in its .siteorigin folder, then open it again.'
    );
  // An empty one is a damaged journal, never none: the save it was written for may have replaced files since (#6425).
  if (j === null) return 'none';
  /**
   * Keep the journal in the recovery folder and let it go. `partly`: the files the save had already changed (null: not
   * known), recorded before the journal goes as a save set aside part way (PartialSave), until the author has checked them.
   */
  const keepAside = async (why: string, partly?: string[] | null) => {
    const name = `journal-${Date.now()}.json`;
    await atomicWrite(session.local('recovery', name), j);
    if (partly !== undefined)
      await notePartialSave(session, `${LOCAL_DIR}/recovery/${name}`, partly).catch((e: unknown) => {
        throw strict ? e : new Error(SAVE_UNREAD, { cause: e });
      });
    await removeDurable(session.local('journal.json'));
    session.recoveryNotes.push(why);
    return 'set-aside' as const;
  };
  // What it changed cannot be known: any of its files may hold the new version while the rest hold the old one.
  const UNREADABLE =
    'An interrupted save could not be read, so it was set aside. Part of it may already be in your files, so pages it was changing may not match each other. Project health says what to do.';
  let journal: Partial<Journal> & Pick<Journal, 'writes' | 'deletes'>;
  try {
    journal = JSON.parse(j);
  } catch {
    return keepAside(UNREADABLE, null);
  }
  // Checked again under the lock: another app may have written this journal after the check before it. One of another
  // format is refused and left where it is, never set aside as a damaged one is.
  if (isOtherFormat(journal?.schemaVersion)) throw foreignJournal(journal!.schemaVersion!);
  // Only well-formed journals for canonical documents, with verified blobs, are ever replayed.
  if (!journal || journal.schemaVersion !== SCHEMA_VERSION || !Array.isArray(journal.writes) || !Array.isArray(journal.deletes))
    return keepAside(UNREADABLE, null);
  const allPaths = [...journal.writes, ...journal.deletes].map((e) => e?.path);
  const bad = allPaths.some((p) => typeof p !== 'string' || !isCanonicalPath(p)) || new Set(allPaths).size !== allPaths.length;
  if (bad) return keepAside(UNREADABLE, null);
  // Versions the change had not stored yet travel with it: stored first, since its writes and History name them. One
  // that is not what its name says is never stored, so a change that needs it is set aside below.
  if (journal.versions && typeof journal.versions === 'object' && !Array.isArray(journal.versions)) {
    const named = new Set<unknown>([...journal.writes.flatMap((w) => [w?.blob, w?.before]), ...journal.deletes.map((d) => d?.before)]);
    const steps = (journal.history as { entries?: unknown } | undefined)?.entries;
    if (Array.isArray(steps))
      for (const e of steps)
        for (const d of Object.values((e as { docs?: Record<string, { before?: unknown; after?: unknown }> } | null)?.docs ?? {}))
          named.add(d?.before).add(d?.after);
    for (const [h, content] of Object.entries(journal.versions)) {
      if (!named.has(h) || !/^[a-f0-9]{64}$/.test(h) || typeof content !== 'string' || sha(content) !== h) continue;
      if (
        !(await session.getBlob(h).then(
          () => true,
          () => false
        ))
      )
        await atomicWrite(session.local('history', 'blobs', `${h}.json`), content);
    }
  }
  const contents = new Map<string, string>();
  for (const w of journal.writes) {
    // A version missing or damaged for good sets the save aside. One that cannot be read just now stops opening, as it
    // stops Retry, with the journal kept: a passing fault never sets aside a save that could still be finished (#6425).
    const c = await session.getBlob(w.blob).catch((e: NodeJS.ErrnoException) => {
      if (!passing(e)) return null;
      throw strict ? e : new Error(SAVE_UNREAD, { cause: e });
    });
    if (c === null) {
      // Said as it is: the files it may already have changed, if any, may not match the rest of the site.
      const landed = await landedPaths(session, journal);
      if (!landed.length) return keepAside('An interrupted save was missing data, so it was set aside. Your files were not changed.');
      const one = landed.length === 1;
      return keepAside(
        `An interrupted save was missing data, so it could not be finished and was set aside. It may already have changed ${landed.join(', ')}, so ${one ? 'that file' : 'those files'} may not match the rest of your site. Project health says what to do.`,
        landed
      );
    }
    contents.set(w.path, c);
  }
  // Every document it would write is of this format, or none is written.
  for (const [path, content] of contents) {
    const version = foreignFormat(path, content);
    if (version !== null)
      throw new ProjectFormatError(`${formatRefusal(`This project’s unfinished save of ${path}`, version)} Nothing was changed.`);
  }
  const marker = session.local('sessions', 'active-run.json');
  let markerText: string | null;
  try {
    markerText = await fs.readFile(marker, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    markerText = null;
  }
  // A marked run whose record reads short, empty or damaged decides nothing that rests on it yet (#6529). A save that
  // finishes the run (which writes no document) waits with the run, both records kept: an opening leaves it
  // unfinished, a Retry stops. One that would replace the record with its own (an edit saved while the AI waited) is
  // never replayed half-way past it, so the project's documents are never read out of step: nothing is opened. Any
  // other save is replayed as it always is, the run left for its own recovery.
  const marked = markerText === null ? null : runMarkerOf(markerText);
  const runUnread = markerText !== null && !marked;
  if (runUnread && typeof journal.finishRun === 'string') return runRecordUnread(session, strict);
  if (runUnread && journal.runMarker !== undefined) throw runRecordStops(strict);
  if (typeof journal.finishRun === 'string') {
    // Finishing a run only records its step: the journal is only acted on when that step is whole and applied,
    // and belongs to the run still marked. Otherwise it is set aside and the marked run is rolled back.
    const run: { id?: unknown; paths?: Record<string, { before?: unknown; after?: unknown }> } | null = marked;
    const h = usableJournalHistory(journal.history) ? journal.history : null;
    const at = h ? h.entries.findIndex((e) => e?.runId === journal.finishRun) : -1;
    const docs = at >= 0 ? h!.entries[at].docs : null;
    // A step may change project files besides documents (#1974), which only an AI request's own may.
    const files: unknown = at >= 0 ? (h!.entries[at].files ?? {}) : {};
    const fileSteps =
      files && typeof files === 'object' && Object.keys(files).every(isRunFile) ? Object.values(files as Record<string, unknown>) : null;
    const steps = docs && typeof docs === 'object' && fileSteps ? [...Object.values(docs), ...fileSteps] : [];
    // A step that changed only pinned notes (#2000) names no documents or files: its note changes are the evidence instead.
    const notesOnly =
      !steps.length &&
      !!fileSteps &&
      !!docs &&
      typeof docs === 'object' &&
      !Object.keys(docs).length &&
      notesOf(h!.entries[at], 'forward').length > 0;
    const blobs = steps.length
      ? steps.flatMap((d) =>
          d && typeof d === 'object' ? [(d as { before?: unknown }).before, (d as { after?: unknown }).after] : [undefined]
        )
      : notesOnly
        ? []
        : null;
    // A version that cannot be read just now is not a missing one: the finished run is never rolled back for it (#6425).
    const stored = (b: unknown) =>
      session.getBlob(String(b)).then(
        () => true,
        (e: NodeJS.ErrnoException) => (passing(e) ? Promise.reject(strict ? e : new Error(SAVE_UNREAD, { cause: e })) : false)
      );
    let whole =
      at >= 0 && at < h!.cursor && !!blobs && (await Promise.all(blobs.map((b) => (b === null ? true : stored(b))))).every(Boolean);
    // The step must cover every file the marked run changed, from its checkpoint to what it left.
    if (whole && run?.paths && typeof run.paths === 'object')
      for (const [path, d] of Object.entries(run.paths))
        if (d && d.before !== d.after && (docs![path]?.before !== d.before || docs![path]?.after !== d.after)) whole = false;
    const runFiles = (run as { files?: Record<string, { before?: unknown; after?: unknown }> } | null)?.files;
    const stepFiles = files as Record<string, { before?: unknown; after?: unknown }>;
    if (whole && runFiles && typeof runFiles === 'object') {
      for (const [path, d] of Object.entries(runFiles))
        if (d && d.before !== d.after && (stepFiles[path]?.before !== d.before || stepFiles[path]?.after !== d.after)) whole = false;
      // Nor a file the marked run never changed: the step is exactly the run's.
      for (const [path, d] of Object.entries(stepFiles))
        if (
          !Object.hasOwn(runFiles, path) ||
          runFiles[path]?.before === runFiles[path]?.after ||
          runFiles[path]?.before !== d?.before ||
          runFiles[path]?.after !== d?.after
        )
          whole = false;
    } else if (whole && Object.keys(stepFiles).length && markerText !== null) whole = false;
    // A marker that is there must be this run's (one already cleared by an earlier recovery is fine).
    const sameRun = markerText === null || run?.id === journal.finishRun;
    if (!sameRun || !whole) return keepAside('An interrupted AI change could not be finished, so it was undone instead.');
  }
  // An edit saved into a waiting run's checkpoint (#1281) carries the marker naming that checkpoint, which replaces the
  // run's own once the save is done. Checked before anything is rolled forward: one that cannot stand in for the marker
  // on disk leaves the save undone, so the run's recovery restores the checkpoint as it was before the edit.
  let runMarker: RunMarker | null = null;
  if (journal.runMarker !== undefined && markerText !== null) {
    const fit = await session.markerFit(journal.runMarker, markerText);
    if (fit === 'unfit')
      return keepAside(
        'An edit saved while the AI waited for an answer could not be finished, so it was set aside. The AI change was undone.'
      );
    if (fit === 'fits') runMarker = journal.runMarker as RunMarker;
  }
  let conflicts = 0;
  for (const w of journal.writes) {
    // An earlier recovery of this journal already held this file for the user to choose.
    if (session.loadedHolds.has(w.path)) {
      conflicts++;
      continue;
    }
    const disk = await onDisk(w.path);
    const h = disk === null ? null : sha(disk);
    if (h === w.blob) {
      // Already applied: noted all the same, as the save that stopped never told the preview of it (replayed).
      replayed?.add(w.path);
      continue;
    }
    // A file that differs from the version this change replaced only in its formatting (saved so by another editor,
    // which the save's own check let pass) is that version: its replacement was lost, not overtaken.
    if (h !== w.before && !(await session.sameAsVersion(w.path, disk, w.before))) {
      // Changed by someone else since: keep their file, and hold this batch's version so the documents
      // the project is opened with stay consistent with the rest of the batch until the user chooses.
      conflicts++;
      session.holdConflict(w.path, contents.get(w.path)!, 'Changed outside SiteOrigin Studio while a save was interrupted.');
      continue;
    }
    // One it may not replace as it is now (read-only, say) stops the opening with that refusal, the journal kept, so
    // reopening once it can be replaced finishes the save (and an AI run's rollback after it) as it was. Written only
    // over the file just looked at: one that changed meanwhile (synced from another computer, say) is held as above.
    const still = async () => {
      const now = await onDisk(w.path);
      return (now === null ? null : sha(now)) === h;
    };
    const written = await atomicWrite(safeJoin(session.dir, w.path), contents.get(w.path)!, {
      within: session.dir,
      beforeReplace: still,
      retryCheck: still
    }).catch((e: unknown) => {
      if (e instanceof RenameConflict) return false;
      throw e;
    });
    if (!written) {
      conflicts++;
      session.holdConflict(w.path, contents.get(w.path)!, 'Changed outside SiteOrigin Studio while a save was interrupted.');
      continue;
    }
    replayed?.add(w.path);
  }
  // Sources are deleted before the definitions that name them, so a definition already gone while its source is
  // still here was deleted outside the app. Before this save deletes the source too, that is recorded in the marker
  // of the AI run it belongs to (if any), durably: rolling the run back then reports the deletion rather than
  // bringing the definition back, however many times recovery is interrupted.
  const deletedOutside: string[] = [];
  // Only a save that deletes a code file too has anything to record, so only then is a definition's version read.
  const deletesSource = journal.deletes.some((x) => CUSTOM_SOURCE_RE.test(x.path));
  for (const d of journal.deletes) {
    if (!deletesSource || !COMPONENT_DOC_RE.test(d.path) || (await onDisk(d.path)) !== null) continue;
    const source = await session
      .sourcePathOf(d.before)
      .catch((e: unknown) => Promise.reject(strict ? e : new Error(SAVE_UNREAD, { cause: e })));
    if (source && journal.deletes.some((x) => x.path === source) && (await onDisk(source)) !== null) deletedOutside.push(d.path);
  }
  // What it found is recorded in the run's record before the source goes: one that cannot be read whole stops it.
  if (deletedOutside.length && runUnread) throw runRecordStops(strict);
  if (deletedOutside.length && marked) {
    const run: RunMarker & { deletedOutside?: unknown } = marked;
    // Written before the source goes; if it cannot be, recovery stops here and is tried again on the next open.
    const known = Array.isArray(run.deletedOutside) ? run.deletedOutside : [];
    await atomicWrite(marker, toJson({ ...run, deletedOutside: [...new Set([...known, ...deletedOutside])] }));
  }
  for (const d of journal.deletes) {
    if (session.loadedHolds.has(d.path)) {
      conflicts++;
      continue;
    }
    const disk = await onDisk(d.path);
    if (disk === null) {
      // Removed before the interruption: the folders that leaves empty go too, as they do after a whole delete.
      await removeEmptyDirs(dirname(safeJoin(session.dir, d.path)), join(session.dir, d.path.startsWith('src/') ? 'src' : 'siteorigin'));
      replayed?.add(d.path);
      continue;
    }
    if (sha(disk) !== d.before && !(await session.sameAsVersion(d.path, disk, d.before))) {
      conflicts++;
      session.holdConflict(d.path, null, 'Changed outside SiteOrigin Studio while a save was interrupted.');
      continue;
    }
    // A collection's settings stay while any of its entries is still there (one added outside the app since, or one
    // held above): an entry is never left without its collection, which would stop the project opening.
    const settingsOf = collectionPathOf(d.path);
    // Entries that cannot be listed just now are never taken for none (#6409).
    if (
      settingsOf &&
      settingsOf.entryId === undefined &&
      (await entryOnDisk(session.dir, settingsOf.collectionId).catch((err: NodeJS.ErrnoException) =>
        unread(`${DOC_DIR}/collections/${settingsOf.collectionId}/entries`, err)
      ))
    )
      continue;
    // Removed only while it is the file just looked at, checked again last thing: one synced in meanwhile is held, and
    // one gone meanwhile is removed already.
    const now = await onDisk(d.path);
    if (now !== null && now !== disk) {
      conflicts++;
      session.holdConflict(d.path, null, 'Changed outside SiteOrigin Studio while a save was interrupted.');
      continue;
    }
    await session.removeCanonical(d.path);
    replayed?.add(d.path);
  }
  // A file the interrupted save had already replaced or removed may not have reached the disk for good yet.
  await session.syncFoldersOf(allPaths as string[]);
  // The project files an Undo or Redo moved with its documents (#1974), each only while it holds what it started from.
  const leftFiles: string[] = [];
  const hashOrNull = (h: unknown): h is string | null => h === null || (typeof h === 'string' && /^[a-f0-9]{64}$/.test(h));
  const runFileMoves = runFileOrder(
    (Array.isArray(journal.runFiles) ? journal.runFiles : [])
      .filter((f) => !!f && isRunFile(f.path) && hashOrNull(f.from) && hashOrNull(f.to))
      .map((f) => f.path)
  ).map((path) => journal.runFiles!.find((f) => f?.path === path)!);
  const leavingOnReplay = new Set(runFileMoves.filter((f) => f.to === null).map((f) => f.path));
  for (const f of runFileMoves) {
    // One that cannot be read just now stops recovery, which the next opening tries again: never taken for an edit.
    const now = await readRunFile(session.dir, f.path).then(runFileHash, (e: unknown) =>
      (e as { code?: unknown }).code === RUN_FILE_REFUSED ? undefined : Promise.reject(e)
    );
    if (now === f.to) {
      replayed?.add(f.path);
      continue;
    }
    // Changed outside the app since: kept, whatever its version could be read as.
    if (now !== f.from) {
      leftFiles.push(f.path);
      continue;
    }
    // A version missing or damaged for good is left; one that cannot be read just now stops recovery too.
    const text =
      f.to === null
        ? null
        : await session
            .getBlob(f.to)
            .catch((e: NodeJS.ErrnoException) =>
              e.code === 'ENOENT' || e.message === 'A history blob is corrupted.' ? undefined : Promise.reject(e)
            );
    // Nor brought back beside another endpoint made for its route while the app was closed, nor declarations whose
    // names stay as someone else left them.
    const taken =
      f.from === null && f.to !== null && isApiEndpointFile(f.path) && (await session.routeTaken(f.path, leavingOnReplay)) !== null;
    const namesKept = f.path === ENV_DECLARATIONS_FILE && leftFiles.includes(ENV_NAMES_FILE);
    if (text === undefined || taken || namesKept || !(await putRunFile(session.dir, f.path, f.from, text))) leftFiles.push(f.path);
    else replayed?.add(f.path);
  }
  await session.syncFoldersOf(runFileMoves.map((f) => f.path));
  if (leftFiles.length)
    session.recoveryNotes.push(
      `An interrupted Undo or Redo left ${leftFiles.join(', ')} as ${leftFiles.length === 1 ? 'it is' : 'they are'}: changed outside the app since.`
    );
  // Held versions are recorded before the journal goes, so a second crash cannot lose them.
  await session.saveConflicts();
  // The undo position and revision the change left, then the run it finished: all before the journal goes.
  const revision = Number.isInteger(journal.revision) ? journal.revision! : undefined;
  // A journal that names no revision leaves the one History recorded, rather than losing it. In a Retry, a History
  // that cannot be read just now stops it, never taken for one that recorded none.
  const kept = async () => {
    const text = await (strict ? readPresent : readIfExists)(session.local('history', 'history.json'));
    let file: HistoryFile | null = null;
    try {
      file = text ? (JSON.parse(text) as HistoryFile) : null;
    } catch {
      // Unparseable: it recorded none.
    }
    return historyRevision(file) || undefined;
  };
  const listed =
    !usableJournalHistory(journal.history) ||
    (await putHistory(session, journal.history, journal.ownLists, historyText(journal.history, revision ?? (await kept()))));
  if (!listed) session.recoveryNotes.push(RETURNED_PART_WAY);
  // Known at once, so a Retry that fails further on never takes an earlier list, or none, for this one.
  else if (usableJournalHistory(journal.history)) session.listedRevision = revision ?? (await kept()) ?? null;
  if (revision !== undefined) await session.writeRevision(revision);
  const finished = typeof journal.finishRun === 'string';
  if (finished) await removeDurable(marker);
  // The marker an edit saved into a waiting run's checkpoint leaves, checked above, before the journal goes: the run's
  // recovery after this restores the edit with the rest of the checkpoint.
  else if (runMarker) await atomicWrite(marker, toJson(runMarker));
  // The backup it owes, before the journal goes: a crash before the opening records it leaves it owed (#6494).
  // Its own token, so an opening removes only the note it read, never one a later replay wrote.
  await atomicWrite(session.local(BACKUP_OWED), `${randomBytes(8).toString('hex')}\n`);
  await removeDurable(session.local('journal.json'));
  session.recoveryNotes.push(
    conflicts
      ? `Finished an interrupted save. ${conflicts} file(s) had been changed outside the app and were kept as they are; choose which version to keep in Project health.`
      : finished && !journal.writes.length && !journal.deletes.length
        ? `Finished saving an AI change that was interrupted.${listed ? ' It can be undone in one step.' : ''}`
        : `Finished an interrupted save (${journal.writes.length + journal.deletes.length} file(s)).`
  );
  return 'finished';
}

/**
 * Put a finished save's History (`text`) in place, unless the session that made the save had opened without a list (`own`,
 * Journal.ownLists) and one came back since (#6424), which stays: false then. The note changes the save left to make
 * (#2000) are in no other file, so they are added to the list that stays before the journal goes.
 */
async function putHistory(session: ConflictsHost, history: HistoryFile, own: unknown, text: string): Promise<boolean> {
  const path = session.local('history', 'history.json');
  session.ownList?.writing(text);
  if (!Array.isArray(own)) return atomicWrite(path, text);
  const ours = [...own, ...(session.ownList?.hashes ?? []), sha(text)];
  const replaces = async () => (await listBack(session, ours)) === null;
  if (await atomicWrite(path, text, { beforeReplace: replaces, retryCheck: replaces })) return true;
  const back = await listBack(session, ours);
  // Gone again since: the journal stays for the next opening.
  if (!back) throw new HistoryUnavailableError(HISTORY_UNREADABLE);
  const notes = (f: HistoryFile) => (Array.isArray(f.notesPending) ? f.notesPending : []);
  const waiting = notes(history).filter((p) => !notes(back.file).some((q) => q?.id === p?.id));
  if (!waiting.length) return false;
  // Of another format, it would be opened as no History, and the note changes lost with it.
  if (!usableJournalHistory(back.file)) throw new HistoryUnavailableError(HISTORY_UNREADABLE);
  // The file itself, read last: nothing else is waited on between it and the rename.
  const same = async () => {
    const there = await readHistoryFile(path);
    return typeof there === 'string' && sha(there) === back.hash;
  };
  const added = historyText({ ...back.file, notesPending: [...notes(back.file), ...waiting] }, historyRevision(back.file));
  if (!(await atomicWrite(path, added, { beforeReplace: same, retryCheck: same }))) throw new HistoryUnavailableError(HISTORY_UNREADABLE);
  return false;
}

/**
 * The list there now when it is none of `ours` (hashes), or null when it is or there is none. One the opening would not go
 * on from (unreadable, damaged, earlier than the one last recorded) stops recovery with its journal kept, so nothing only
 * the journal holds is let go for it; so does any in a Retry, whose session can't take it up.
 */
async function listBack(session: ConflictsHost, ours: readonly unknown[]): Promise<{ file: HistoryFile; hash: string } | null> {
  const there = await readHistoryFile(session.local('history', 'history.json'));
  if (there === null) return null;
  const refuse = (inRetry: string, opening: string) => (session.ownList ? new Error(inRetry) : new HistoryUnavailableError(opening));
  if (there === false) throw refuse(LIST_UNREAD, HISTORY_UNREADABLE);
  const hash = sha(there);
  if (ours.includes(hash)) return null;
  const file = parseRecord('history', session.dir, there);
  if (session.ownList || !file || file === 'damaged') throw refuse(HISTORY_RETURNED, HISTORY_UNREADABLE);
  const list = file as unknown as HistoryFile;
  // A record that can't be read just now can't tell whether the list is an earlier one: the journal waits for it.
  const text = await readPresent(session.local(SAVED_DOCUMENTS_FILE)).catch(() => {
    throw new HistoryUnavailableError(HISTORY_UNREADABLE);
  });
  const record = readSavedDocuments(text);
  if (historyBehind(record, historyRevision(list))) throw new HistoryUnavailableError(HISTORY_BEHIND);
  return { file: list, hash };
}

/**
 * The documents an interrupted save may already have written or removed: every one whose file no longer holds the
 * version from before it, or cannot be read (or looked for) now.
 */
async function landedPaths(session: ConflictsHost, journal: Pick<Journal, 'writes' | 'deletes'>): Promise<string[]> {
  const landed: string[] = [];
  for (const e of [...journal.writes, ...journal.deletes]) {
    const disk = await Promise.resolve()
      .then(() => session.diskPresent(e.path))
      .catch(() => undefined);
    if (disk === undefined || (disk === null ? e.before !== null : sha(disk) !== e.before)) landed.push(e.path);
  }
  return landed;
}

/** The record of saves set aside part way, as stored (PartialSave): null when there is none. One unreadable is one whose files are not known. */
export async function loadPartialSave(session: ConflictsHost): Promise<PartialSave | null> {
  let text: string;
  try {
    text = await fs.readFile(session.local('recovery', PARTIAL_SAVE), 'utf8');
  } catch (e) {
    session.partialSave = isMissing(e) ? null : { asides: [], paths: null };
    return session.partialSave;
  }
  let parsed: Partial<PartialSave> | null = null;
  try {
    parsed = JSON.parse(text) as Partial<PartialSave> | null;
  } catch {
    // Damaged: a save was set aside, though which files it changed is lost with it.
  }
  session.partialSave = partialSaveOf(parsed);
  return session.partialSave;
}

/** A stored record as PartialSave: only journals kept in the recovery folder are named. */
function partialSaveOf(parsed: Partial<PartialSave> | null): PartialSave {
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
  return {
    asides: strings(parsed?.asides) ? parsed.asides.filter((a) => /^\.siteorigin\/recovery\/journal-\d+\.json$/.test(a)) : [],
    paths: strings(parsed?.paths) ? parsed.paths : null
  };
}

/** Record a save set aside part way, with any recorded before it: kept at `aside`, having changed `paths` (null: not known). */
async function notePartialSave(session: ConflictsHost, aside: string, paths: string[] | null) {
  // As the disk holds it, never as an opening that could not read it took it.
  const text = await readPresent(session.local('recovery', PARTIAL_SAVE));
  let was: PartialSave | null = null;
  if (text !== null)
    try {
      was = partialSaveOf(JSON.parse(text) as Partial<PartialSave> | null);
    } catch {
      was = partialSaveOf(null);
    }
  const next: PartialSave = {
    asides: [...(was?.asides ?? []), aside],
    paths: paths === null || (was && was.paths === null) ? null : [...new Set([...(was?.paths ?? []), ...paths])]
  };
  await atomicWrite(session.local('recovery', PARTIAL_SAVE), toJson(next));
  session.partialSave = next;
}

/**
 * The author has checked the files a save set aside part way may have left out of step (#6425): its record goes, so
 * the save indicator, backups and exports go on as before. The journals it kept stay in the recovery folder.
 */
export function settlePartialSave(session: ConflictsHost): Promise<{ ok: boolean; message?: string }> {
  return session.serialize(async () => {
    if (!(await session.stillOwner())) return { ok: false, message: session.readOnly?.reason ?? LOCK_UNCHECKED };
    await removeDurable(session.local('recovery', PARTIAL_SAVE));
    session.partialSave = null;
    return { ok: true };
  });
}

/**
 * Whether `m`, the marker an interrupted save carries (Journal.runMarker), may replace the marker on disk
 * (`markerText`). `fits`: one of the same run, naming only project documents, every file the marker on disk names
 * and every version it lists as the run's, each checkpoint version it names stored. `other`: the marker on disk is
 * another run's, so it is left alone (recovery never reaches this with one it could not read whole). `unfit`: it cannot stand in for it.
 * A version that cannot be read for any other reason than being missing or damaged stops recovery, to be tried again.
 */
export async function markerFit(session: ConflictsHost, m: unknown, markerText: string): Promise<'fits' | 'other' | 'unfit'> {
  let onDisk: { id?: unknown; paths?: Record<string, { written?: unknown } | null> } | null;
  try {
    onDisk = JSON.parse(markerText);
  } catch {
    return 'other';
  }
  if (!onDisk || typeof onDisk !== 'object' || typeof onDisk.id !== 'string') return 'other';
  const marker = m as Partial<RunMarker> | null;
  const id = marker && typeof marker === 'object' ? marker.id : undefined;
  if (typeof id === 'string' && id !== onDisk.id) return 'other';
  if (typeof id !== 'string' || !marker!.paths || typeof marker!.paths !== 'object') return 'unfit';
  const paths = marker!.paths;
  const hash = (h: unknown) => h === null || (typeof h === 'string' && /^[a-f0-9]{64}$/.test(h));
  for (const [path, d] of Object.entries(paths))
    if (
      !isCanonicalPath(path) ||
      !d ||
      typeof d !== 'object' ||
      !hash(d.before) ||
      !hash(d.after) ||
      !Array.isArray(d.written) ||
      !d.written.every(hash)
    )
      return 'unfit';
  // The project files the run wrote besides its documents (#1974), held to the same.
  const files = marker!.files ?? {};
  if (!files || typeof files !== 'object') return 'unfit';
  for (const [path, d] of Object.entries(files))
    if (
      !isRunFile(path) ||
      !d ||
      typeof d !== 'object' ||
      !hash(d.before) ||
      !hash(d.after) ||
      !Array.isArray(d.written) ||
      !d.written.every(hash)
    )
      return 'unfit';
  const filesOnDisk = (onDisk as { files?: Record<string, { written?: unknown } | null> }).files;
  for (const [path, d] of Object.entries(filesOnDisk && typeof filesOnDisk === 'object' ? filesOnDisk : {})) {
    const now = Object.hasOwn(files, path) ? files[path] : undefined;
    const had = Array.isArray(d?.written) ? (d.written as unknown[]) : [];
    if (!now || had.some((h) => !now.written.includes(h as string | null))) return 'unfit';
  }
  // It covers all the run has done: a file the marker on disk names, and a version it lists as the run's, are in it too.
  for (const [path, d] of Object.entries(onDisk.paths && typeof onDisk.paths === 'object' ? onDisk.paths : {})) {
    const now = Object.hasOwn(paths, path) ? paths[path] : undefined;
    const had = Array.isArray(d?.written) ? (d.written as unknown[]) : [];
    if (!now || had.some((h) => !now.written.includes(h as string | null))) return 'unfit';
  }
  for (const d of [...Object.values(paths), ...Object.values(files)]) {
    if (d.before === null) continue;
    try {
      await session.getBlob(d.before);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' || (e as Error).message === 'A history blob is corrupted.') return 'unfit';
      throw e;
    }
  }
  return 'fits';
}

/**
 * An AI run without a completion marker is restored to its pre-run state. Only the files the run
 * changed are touched, and only when they still hold exactly what the run wrote. Says `unfinished` when an open could
 * not finish rolling it back (its record, or a version of a file from before it, could not be read): its marker stays,
 * and the save is unfinished until Retry or a later open rolls it back (#6442). The project files it puts back go in
 * `putBack`.
 */
export async function recoverInterruptedRun(
  session: ConflictsHost,
  strict = false,
  putBack?: Set<string>
): Promise<'unfinished' | undefined> {
  // In a Retry (`strict`), the marker, the files it names and their versions from before the run are read strictly:
  // one that cannot be read just now stops it, never taken for none (which would leave the run unrolled, or write its
  // checkpoint over someone's file). Opening, which must open, never takes the marker or a version it names that is
  // there but cannot be read for none either: it leaves the run to be rolled back later, as Retry stops for it.
  let marker: string | null;
  try {
    marker = await readPresent(session.local('sessions', 'active-run.json'));
  } catch (e) {
    // Something other than a file in its place is damaged for good: none to roll back.
    if (isMissing(e) || (e as NodeJS.ErrnoException)?.code === 'EISDIR') return;
    return runRecordUnread(session, strict, e);
  }
  if (marker === null) return;
  // Read short, empty or damaged, it is kept for a read that finds it whole: never taken for no run (#6529).
  const whole = runMarkerOf(marker);
  if (!whole) return runRecordUnread(session, strict);
  const run: RunMarker & { deletedOutside?: unknown } = whole;
  // Checked again where it is rolled back, before any file is, on the record it rolls back: a replayed journal can have
  // replaced the marker.
  await assertKnownRollbackOf(session.dir, run);
  const runFiles = run.files && typeof run.files === 'object' ? run.files : {};
  // Every version from before the run, read before any file is changed: one there that cannot be read just now leaves
  // the run as it is, never rolled back in part (a page removed that the page order the run wrote still names). Missing,
  // or damaged for good (something other than a file in its place, as loadConflicts takes it), it is none.
  const befores = new Map<string, string | undefined>();
  const unread: string[] = [];
  const read = (path: string, h: string) =>
    session.getBlob(h).catch((e: NodeJS.ErrnoException) => {
      if (typeof e?.code !== 'string' || isMissing(e) || e.code === 'EISDIR') return undefined;
      if (strict) throw unreadableRun(`the version of ${path} from before it`, e);
      unread.push(path);
      return undefined;
    });
  // Only those it may restore: of a file it rolls back that is not back as it was already.
  const need = async (path: string, d: { before?: unknown } | null | undefined, now: () => Promise<string | null>) => {
    const h = d && typeof d === 'object' ? d.before : null;
    if (typeof h === 'string' && !befores.has(h) && (await now().catch(() => undefined)) !== h) befores.set(h, await read(path, h));
  };
  for (const [path, d] of Object.entries(run.paths ?? {}))
    if (isCanonicalPath(path)) await need(path, d, () => session.diskPresent(path).then((t) => (t === null ? null : sha(t))));
  for (const [path, d] of Object.entries(runFiles))
    if (isRunFile(path)) await need(path, d, () => readRunFile(session.dir, path).then(runFileHash));
  if (unread.length) {
    session.recoveryNotes.push(runLeftUnfinished(`the version of ${unread.join(', ')} from before it`));
    return 'unfinished';
  }
  // One not read yet (its file changed since it was looked at) is read now.
  const beforeOf = async (path: string, h: string | null) => (h === null ? null : befores.has(h) ? befores.get(h) : read(path, h));
  const conflicts: string[] = [];
  let restored = 0;
  for (const [path, d] of Object.entries(run.paths ?? {})) {
    if (!isCanonicalPath(path)) continue;
    // An opening never takes a file it cannot read just now for one never written or already removed (#6430): it is
    // held as one changed outside (undefined matches no version the run recorded).
    const disk = strict ? await session.diskPresent(path) : await session.diskPresent(path).catch(() => undefined);
    const h = disk === undefined ? undefined : disk === null ? null : sha(disk);
    // Never written, or already restored. The run is being undone, so a version an interrupted save of
    // the run was holding no longer applies.
    if (h === d.before) {
      // An AI hold whose attempted version could not be listed under Saved copies yet stays until it is.
      if (
        await session.saveAttempt(path).then(
          () => true,
          () => false
        )
      )
        session.releaseConflict(path);
      continue;
    }
    const before = await beforeOf(path, d.before);
    // A code component's definition and source are only ever published together (and a delete removes the source
    // first), so a definition missing beside its source was deleted outside the app. A source recovery is itself
    // holding for the user is not evidence of that: the save that held it may have removed the definition.
    // An interrupted save of the run that went on to delete the source records what it found in the marker.
    // Named by the version from before the run, already read: a source that is there but cannot be read just now is
    // there all the same, so the definition is never brought back beside it (#6409). A Retry stops for it instead.
    const source = h === null && COMPONENT_DOC_RE.test(path) ? sourcePathIn(before) : null;
    const there = (p: string) =>
      session.diskPresent(p).then(
        (t) => t !== null,
        (e: NodeJS.ErrnoException) => (isMissing(e) || e?.code === 'EISDIR' ? false : strict ? Promise.reject(e) : true)
      );
    const deletedOutside =
      (Array.isArray(run.deletedOutside) && run.deletedOutside.includes(path)) ||
      (!!source && !session.pending.has(source) && (await there(source)));
    // Any version the run itself wrote (an earlier batch, if it stopped between batches) is the run's to undo.
    // A hold saved by an earlier session is the user's pending choice: never decided for them here.
    const runWrote =
      !deletedOutside &&
      !session.loadedHolds.has(path) &&
      h !== undefined &&
      (h === d.after || (Array.isArray(d.written) && d.written.includes(h)));
    if (!runWrote || before === undefined) {
      conflicts.push(path);
      // The pre-run version is what the project is restored to, so it is the version held for the user.
      // The latest version the run recorded for it (stored before the marker named it) is shown beside it.
      if (before !== undefined) {
        session.holdConflict(path, before, 'Changed outside SiteOrigin Studio during an interrupted AI run.', {
          attempted: attemptAt(d.after)
        });
        await session.attemptContent(path);
      }
      continue;
    }
    if (before === null) await session.removeCanonical(path);
    else await atomicWrite(safeJoin(session.dir, path), before);
    session.releaseConflict(path);
    restored++;
  }
  // The project files it wrote besides its documents (#1974), each only while it holds a version the run put there.
  const keptFiles: string[] = [];
  for (const path of runFileOrder(Object.keys(runFiles))) {
    const d = runFiles[path];
    if (!isRunFile(path) || !d || typeof d !== 'object') continue;
    if (path === ENV_DECLARATIONS_FILE && keptFiles.includes(ENV_NAMES_FILE)) continue;
    const disk = await readRunFile(session.dir, path).catch((e: unknown) => (isAuthorShaped(e) ? undefined : Promise.reject(e)));
    if (disk === undefined) {
      keptFiles.push(path);
      continue;
    }
    const h = runFileHash(disk);
    if (h === d.before) continue;
    const before = await beforeOf(path, d.before);
    const runWrote = h === d.after || (Array.isArray(d.written) && d.written.includes(h));
    // An endpoint the run deleted is never brought back beside another made for its route since (#3062): one the run
    // made itself goes as it is rolled back.
    const made = new Set(
      Object.entries(runFiles)
        .filter(([, g]) => g && typeof g === 'object' && g.before === null)
        .map(([p]) => p)
    );
    const taken =
      disk === null && typeof before === 'string' && isApiEndpointFile(path) && (await session.otherAtRoute(path, made)) !== null;
    if (runWrote && !taken && before !== undefined && (await putRunFile(session.dir, path, h, before))) {
      restored++;
      putBack?.add(path);
    } else keptFiles.push(path);
  }
  if (keptFiles.length)
    session.recoveryNotes.push(
      `An interrupted AI change left ${keptFiles.join(', ')} as ${keptFiles.length === 1 ? 'it is' : 'they are'}: changed outside the app since the AI wrote ${keptFiles.length === 1 ? 'it' : 'them'}.`
    );
  await session.saveConflicts();
  if (conflicts.length) {
    session.recoveryNotes.push(
      `An interrupted AI change was only partly reverted: ${conflicts.length} file(s) were changed outside the app. Choose which version to keep in Project health.`
    );
  } else if (restored && !keptFiles.length) {
    session.recoveryNotes.push(
      'An AI change was interrupted before it finished. The project was restored to how it was before that request.'
    );
  }
  // A file restored by an earlier, interrupted attempt may not have reached the disk for good yet.
  await session.syncFoldersOf([...Object.keys(run.paths ?? {}).filter(isCanonicalPath), ...Object.keys(runFiles).filter(isRunFile)]);
  if (unread.length) return 'unfinished';
  await removeDurable(session.local('sessions', 'active-run.json'));
}

/**
 * An interrupted AI run whose record (its marker) could not be read whole (`e`: the read failed; none: it read short,
 * empty or damaged): a Retry stops, saying so, and an opening leaves the run unfinished, the record kept (#6442, #6529).
 */
function runRecordUnread(session: ConflictsHost, strict: boolean, e?: unknown): 'unfinished' {
  if (strict) throw unreadableRun('its record', e);
  session.recoveryNotes.push(runLeftUnfinished('its record'));
  return 'unfinished';
}

/** An interrupted save that cannot be finished yet, as the record of the AI run it belongs to could not be read whole. */
function runRecordStops(strict: boolean): Error {
  return strict
    ? unreadableRun('its record')
    : new Error(
        'This project has an interrupted save that could not be finished yet, as the record of an interrupted AI change could not be read. Check that you can read the files in its .siteorigin folder, then open it again.'
      );
}

/** Why a Retry could not roll an interrupted AI run back: `what` could not be read. Said in words, as the read failed. */
function unreadableRun(what: string, e?: unknown): Error {
  return new Error(`an interrupted AI change could not be undone, as ${what} could not be read`, { cause: e });
}

/** What an open says of an interrupted AI run it could not roll back, as `what` could not be read: nothing more is saved. */
function runLeftUnfinished(what: string): string {
  return `An AI change was interrupted before it finished, and it could not be undone yet: ${what} could not be read. Nothing more is saved until it is. Check that you can read the files in this project’s .siteorigin folder, then choose Retry in Project health, or close and reopen the project.`;
}

/**
 * Flush the folders of these project files, and every folder above them up to the project, so changes already
 * made to them (by an attempt that stopped part way, perhaps creating the folders) survive a power loss.
 */
export async function syncFoldersOf(session: ConflictsHost, paths: string[]) {
  const dirs = new Set<string>();
  for (const p of paths) {
    const abs = safeJoin(session.dir, p);
    for (let d = dirname(abs); d.startsWith(session.dir) && !dirs.has(d); d = dirname(d)) dirs.add(d);
    // A link written through put its file in the folder of the file it leads to: that folder took the rename.
    dirs.add(await landingDir(abs, session.dir));
  }
  for (const dir of dirs) if (existsSync(dir)) await syncDir(dir);
}
