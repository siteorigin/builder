/**
 * Saved versions (issue 260) and time travel: capturing, listing, reviewing and restoring versions of the site, and
 * moving through History (Undo, Redo, steps and AI turns). ProjectSession delegates each of these to the function of
 * the same name here, handing itself over as the host: the write queue, the lock and every commit stay the session's.
 */
import { type Stats, existsSync, constants as fsConstants, promises as fs } from 'node:fs';
import { join } from 'node:path';
import { type EntryDoc, type PageDoc, type ProjectState, SCHEMA_VERSION, type SiteDoc } from '@shared/types';
import { BRIEF_FILE } from '@shared/brief';
import { HANDOVER_FILE } from '@shared/handover-note';
import { TASKS_FILE } from '@shared/tasks';
import { PUBLISHED_FILE } from '@shared/published';
import { AUTHORS_FILE, newAuthorReferencesProblem } from '@shared/authors';
import { WORDPRESS_MIGRATION_FILE } from '@shared/wordpress-migration';
import type { ApplyResult, ToolErrorCode } from '@shared/ops';
import type {
  AiTurnChanges,
  AiTurnReview,
  CloudCopy,
  RestoreVersionItemResult,
  RestoreReviewed,
  RestoreVersionResult,
  TurnLaterChange,
  FileText,
  UnversionedWork,
  VersionDiff,
  VersionItemTarget,
  VersionReview,
  VersionReviewItem,
  VersionRestoreItem,
  VersionsInfo
} from '@shared/api';
import { formatRefusal, isOtherFormat } from '@shared/format';
import { listThemes, themePinProblem } from '@catalogue/index';
import { anchorsInUse, displayName, instancesOf } from '@engine/tree';
import { frozen } from '@shared/frozen';
import { lockedChange } from '@engine/locks';
import { findRemoval, restoreRemoval } from '@engine/restore';
import { revertedReview, reviewOnlyChange, settleTranslationReview, withReview } from '@engine/translation-review';
import { pageLinkUses } from '@engine/page-links';
import { foreignSyncedEntry, strandedSyncedEntry, syncedEntryChange } from '@engine/collections';
import { sourceIntegrityChange, syncedDependencyLoss } from '@engine/sources';
import { codeNeeds } from '@engine/definitions';
import { publicationPlan, scheduledTarget } from '@generator/checks';
import {
  type CoreValidation,
  type Diagnostic,
  diagnosticKey,
  introducedDiagnostics,
  refusalText,
  stopsExportOnly,
  validateState
} from '@pipeline/validate';
import { CONTENT_MODE_UNLOCK, contentModeOn, contentModeRefusal } from '@pipeline/content-mode';
import { isSyncedCollection } from '@shared/collections';
import {
  collectionClashMessage,
  collectionTranslationClashes,
  translationClash,
  translationClashMessage,
  translationGroup
} from '@shared/languages';
import { placePage } from '@engine/page-place';
import { fileName, savedEntryTarget, savedVersionTargets } from '@shared/version-review';
import { IMPORTED_MEDIA_FILE as IMPORTED_ASSET_RE, assetSearchText, assetToken, libraryFiles } from './asset-files';
import { GENERATED_DIR, defFile } from '@shared/component-paths';
import { componentSources } from '../codecheck';
import { checkSvelteSource, inOrder } from '../codecheck-offload';
import {
  COMPONENT_DOC,
  type DocVersions,
  asRoute,
  componentCycle,
  linksInto,
  ownUrlLinks,
  pageOrderWith,
  placementsOf,
  sideChanges,
  siteAddresses,
  siteBases,
  stepChanges,
  type TurnRowPlan,
  turnRows
} from './turn-review';
import { atomicWrite, removeDurable, RenameConflict, safeJoin, sha, toJson, WriteNotDurable } from './fsutil';
import { isRunFile, readRunFile, runFileHash } from './run-files';
import type { StoppedSwitch } from './session-branches';
import { ENV_NAMES_FILE } from '@shared/endpoint-env';
import { endpointRoute, isApiEndpointFile } from '@shared/endpoints';
import { endpointNaming } from './endpoints';
import {
  ASSETS_DOC,
  DOC_DIR,
  MANIFEST_FILE,
  collectionPathOf,
  collectionsFromDocs,
  componentDocPath,
  converterPathOf,
  isCanonicalPath,
  readProject,
  shareUnchanged,
  sourceDocPath,
  sourcePathOf,
  stateToDocs,
  docsToState
} from './documents';
import { countMediaRead, perf } from '../perf';
import { sameValue } from '@shared/held';
import { OPEN_READ, hashFileAt, readTextAt, stampOf, statTrusted } from './stable-read';
import {
  type PendingOutcome,
  type SavedVersion,
  VERSION_DAMAGED,
  VERSION_NAME_MAX,
  VERSIONS_RETURNED,
  VersionStore,
  claimedFiles,
  heldAsMedia,
  newVersionId
} from './versions';
import { clearHandoverMark, handoverMarked, stampHandover } from './handover-marker';
import { type VersionsGit, gitSaveProblem, keptOutOfGit, versionsGit, writeVersionCommit } from './versions-git';
import { HashMemo } from './hash-memo';
import { GENERATED_MANIFEST, MAX_SNAPSHOT_FILE, captureSnapshotInventory, foldName, listSnapshotFiles } from './snapshot-inventory';
import { type FileInput, GitError } from '../git/protocol';
import type {
  ActiveRunInfo,
  Conflict,
  GeneratedManifest,
  HistoryEntry,
  HistoryFile,
  PendingNotes,
  PersistOptions,
  ReadOnlyInfo,
  RunMarker,
  SessionEvent
} from './session-types';
import {
  DiskConflictError,
  FATAL_CODES,
  LOCK_UNCHECKED,
  OUTSIDE_HISTORY,
  PAGE_DOC,
  historyManifest,
  notesOf,
  TEXT_LIMIT,
  sameContent,
  sameDocument,
  textOf
} from './session-shared';

/** Does `text` name `file` as a whole file name, so that `a-logo.svg` is not found inside `ba-logo.svg`? */
function namesFile(text: string, file: string): boolean {
  for (let i = text.indexOf(file); i >= 0; i = text.indexOf(file, i + 1)) if (i === 0 || !/[\w.-]/.test(text[i - 1])) return true;
  return false;
}

/** A restore stopped before its documents were saved: the files it put back are put back as they were. */
class RestoreStopped extends Error {}

/** A version could not be saved to Git because the project's version history is damaged. */
class HistoryDamaged extends Error {}

/** Whether a part of project path `rel` that is there is a link: looked at from the top down; a part not there ends it. */
async function linkOnTheWay(root: string, rel: string): Promise<boolean> {
  let at = root;
  for (const part of rel.split('/')) {
    const st = await fs.lstat((at = join(at, part))).catch(() => null);
    if (!st) return false;
    if (st.isSymbolicLink()) return true;
  }
  return false;
}

/** The version the app saves of a project that has never had one (#1156). */
export const STARTING_VERSION = 'Starting version';

/** The starting version of a project handed over (#2405), pinned. */
export const ORIGINAL_HANDOVER = 'Original handover';

/** The starting version of a project recovered from an automatic backup (#5898), pinned. */
export const RECOVERED_COPY = 'Recovered copy';

/** The version the app saves of the site before its theme is switched (#1156). */
export const BEFORE_THEME = 'Before changing theme';

/**
 * A version an export captured, listed once the export is delivered: what collection must keep until `release`, and
 * with Git snapshots on, every file of the site its commit holds from disk, by SHA-256.
 */
export interface ExportedVersion {
  version: SavedVersion;
  release: () => void;
  files: Map<string, string>;
}

/** How a version is captured (captureVersion). */
export interface CaptureOptions {
  /** Saved by the app by itself. */
  auto?: boolean;
  /** The version of the site as a restore left it (#1155), by the ID its restore noted first. */
  restored?: { id: string };
  /** Files a restore is about to put something else in, held as they are now. */
  also?: string[];
  /** Files a restore put where none were, by what it put there. */
  filled?: Record<string, string>;
  /** Saved in the plain store whatever the Git snapshots setting says. */
  plain?: boolean;
  /** Asked between files: true stops the capture (CaptureStopped), with nothing listed. */
  stop?: () => boolean;
  /** Filled, with Git snapshots on, with every file of the site the commit holds from disk, by its SHA-256. */
  hashes?: Map<string, string>;
  /** Stops the Git write part way (as `stop` does between files). */
  signal?: AbortSignal;
}

/** A capture stopped by its `stop` (the project is closing). */
export class CaptureStopped extends Error {
  constructor() {
    super('The version was not saved: the project is closing.');
  }
}

const stopIf = (stop?: () => boolean) => {
  if (stop?.()) throw new CaptureStopped();
};

/** A version's name as another's names it, kept short however often restores nest. */
const shortName = (name: string) => (name.length > 50 ? `${name.slice(0, 49).trimEnd()}…` : name);

/** The name of the version saved before restoring the one named `name`. */
function backupName(name: string): string {
  return `Before restoring “${shortName(name)}”`;
}

/** The name of the version of the site as restoring the one named `name` left it (#1155). */
function restoredName(name: string): string {
  return `Restored “${shortName(name)}”`;
}

/** The asset document without its original names: those name files on the author's computer, never project files. */
function withoutOriginalNames(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), (key, value) => (key === 'originalName' ? undefined : value));
  } catch {
    return text;
  }
}

/** The manifest text `text` with the fields saved outside History as `now` has them. */
const manifestKeeping = (text: string, now: ProjectState['manifest']): string => {
  const m = historyManifest(text);
  for (const k of OUTSIDE_HISTORY) if (now[k] !== undefined) m[k] = now[k];
  return toJson(m);
};

/**
 * The collections whose documents, among `steps`, only restores of saved versions (HistoryEntry.restore) and an AI
 * run's own syncs of them (HistoryEntry.synced) change.
 */
function restoredOnly(steps: HistoryEntry[]): Set<string> {
  const [restored, edited] = [new Set<string>(), new Set<string>()];
  for (const step of steps)
    for (const path of Object.keys(step.docs)) {
      const c = collectionPathOf(path)?.collectionId;
      if (c) (step.restore || step.synced?.includes(c) ? restored : edited).add(c);
    }
  for (const c of edited) restored.delete(c);
  return restored;
}

/** History as it stands, as a review is worked out at: its steps and where it is among them. */
function historyKey(h: HistoryFile): string {
  return `${h.cursor}:${h.entries.map((e) => e.id).join(',')}`;
}

/**
 * What saved versions and time travel need of the project session: ProjectSession itself, as its delegates hand it over
 * (session.ts checks that it has each of these). Members read live, so a later change or spy on the session is seen.
 */
export interface SavedVersionsHost {
  activeRun: ActiveRunInfo | null;
  /** The conversation whose branch saves belong to, and the one wanted, as session-branches.ts keeps them (#5168). */
  branchOwner: string | null;
  branchWanted: string | null;
  ownerUnknown: boolean;
  /** How many times a design has been put on the site (session-branches.ts checkoutBranch, #5170). */
  checkouts: number;
  /** A switch's incoming owner, until it is handed the site (ProjectSession.designOwner, #5406). */
  arrivingOwner: string | null;
  /** Set while a switch whose design no conversation is known to have is on its way (#5406). */
  arrivingUnknown: boolean | null;
  /** How many times another design has been put on the site in this opening (ProjectSession.designPuts, #5406). */
  designPuts: number;
  /** The conversation whose design the site holds, as the editor is told it (ProjectSession.designOwner, #5406). */
  readonly designOwner: string | null;
  stoppedSwitch: StoppedSwitch | null;
  stopMidSwitch: (to: string | null, docs: ReadonlyMap<string, string>, before: ReadonlyMap<string, string>, toUnknown?: boolean) => void;
  conversationKept: (id: string) => Promise<boolean>;
  headIsDesign: (id: string, docs: ReadonlyMap<string, string>) => Promise<boolean>;
  readonly cloudCopies: CloudCopy[];
  aiTurnReview: (entryId: string, keys?: readonly string[]) => Promise<{ error: string } | AiTurnReviewed>;
  captureAuto: (name: string, opts?: Omit<CaptureOptions, 'auto' | 'plain'>) => Promise<SavedVersion>;
  captureGitVersion: (git: VersionsGit, name: string, opts: CaptureOptions) => Promise<SavedVersion>;
  captureVersion: (name: string, opts?: CaptureOptions) => Promise<SavedVersion>;
  readonly conflicts: Conflict[];
  coreOf: (state: ProjectState) => CoreValidation;
  declaredPackages: () => Promise<Set<string>>;
  readonly dir: string;
  diskConflict: (e: DiskConflictError) => NonNullable<ApplyResult['error']>;
  diskContent: (path: string) => Promise<string | null>;
  docName: (path: string) => string;
  readonly docs: Map<string, string>;
  emit: (eventName: string | symbol, ...args: unknown[]) => boolean;
  emitNotes: (pending: PendingNotes[]) => void;
  fenced: <T>(fn: () => Promise<T>) => Promise<T>;
  readonly generated: GeneratedManifest;
  getBlob: (h: string) => Promise<string>;
  handoverContents: () => Promise<Array<[string, string]>>;
  readonly history: HistoryFile;
  installHistory: (history: HistoryFile) => Promise<void>;
  inHistoryNow: (path: string, text: string) => string;
  readonly landing: Set<string> | null;
  readonly leaving: boolean;
  readonly leavingAbort: AbortController;
  listAuto: (v: SavedVersion, name?: string, stop?: () => boolean) => Promise<SavedVersion>;
  local: (...parts: string[]) => string;
  otherFiles: (v: SavedVersion, docs: Map<string, string>, retires: boolean) => Promise<string[]>;
  readonly pending: Map<string, string | null>;
  pendingVersionBlocks: () => Promise<string | null>;
  persist: (next: ProjectState, opts: PersistOptions) => Promise<SessionEvent>;
  problemsOf: (state: ProjectState) => Diagnostic[];
  publishing: <T>(fn: () => Promise<T>) => Promise<T>;
  putFilesBack: (written: Array<{ path: string; hash: string; prior: string | null }>, aside: string) => Promise<boolean>;
  readonly readOnly: ReadOnlyInfo | null;
  recordRestore: (v: SavedVersion, backup: { name: string }, op: string, files: string[]) => Promise<string | undefined>;
  readonly recoveryNotes: string[];
  refreshAssetFiles: () => Promise<boolean>;
  restoreNow: (
    id: string,
    expectedRevision: number,
    reviewed?: { files: string[]; replaced: string[]; others?: string[] },
    stopped?: () => boolean,
    forRun?: boolean,
    branch?: string | null
  ) => Promise<RestoreVersionResult>;
  restoreOnItsOwn: (entry: HistoryEntry, at: number) => Promise<ApplyResult>;
  restorePlan: (v: SavedVersion) => Promise<
    | { ok: false; message: string }
    | {
        ok: true;
        state: ProjectState;
        docs: Map<string, string>;
        files: Array<{ path: string; hash: string; replaces: boolean }>;
        left: string[];
        others: string[];
      }
  >;
  readonly revision: number;
  routeTaken: (path: string, leaving?: ReadonlySet<string>) => Promise<string | null>;
  runChanged: () => boolean;
  sameInHistory: (path: string, cur: string | undefined, hash: string | null) => Promise<boolean>;
  savingProblems: (state: ProjectState) => Diagnostic[];
  serialize: <T>(fn: () => Promise<T>, writes?: boolean) => Promise<T>;
  readonly settleMs: number;
  readonly state: ProjectState;
  stepVersions: (entry: HistoryEntry) => Promise<DocVersions[] | null>;
  stillOwner: () => Promise<boolean>;
  storeVersion: (
    name: string,
    why: string | null,
    stopped?: () => boolean
  ) => Promise<{ ok: boolean; message?: string; id?: string; name?: string; missing?: string[] }>;
  travel: (to: number, checkpointRun?: string, reach?: TravelReach) => Promise<ApplyResult>;
  unloadedEdit: (skip: Set<string>) => Promise<string | null>;
  readonly unsettled: boolean;
  readonly versionHashes: HashMemo;
  versionMediaPaths: (docs: Map<string, string>) => Promise<string[]>;
  readonly versions: VersionStore;
  versionsBlocked: () => Promise<string | null>;
  versionsShown: {
    store: VersionStore;
    versions: readonly SavedVersion[];
    problem: string | null;
    sizes: number;
    info: VersionsInfo;
  } | null;
  writeBlocked: () => Promise<ApplyResult | null>;
}

/**
 * The saved versions, newest first, with what each one alone takes on disk. Every snapshot shows them, and an edit
 * changes none of it: worked out again only once the list, its problem or a stored object's size changed.
 */
export function versionsInfo(session: SavedVersionsHost): VersionsInfo {
  const store = session.versions;
  const shown = session.versionsShown;
  if (
    shown &&
    shown.store === store &&
    shown.versions === store.versions &&
    shown.problem === store.problem &&
    shown.sizes === store.sizesChanged
  )
    return shown.info;
  const timing = perf.span('session.versionsInfo', { versions: store.versions.length });
  // Sizes not measured yet are not added up: nothing would be shown of them.
  const pending = !store.sizesKnown;
  const info: VersionsInfo = {
    list: [...store.versions].reverse().map((v) => ({
      id: v.id,
      name: v.name,
      time: v.time,
      auto: !!v.auto,
      ...(v.restored ? { restored: true } : {}),
      ...(v.pinned ? { pinned: true } : {}),
      ...(v.handover ? { handover: true } : {}),
      ...(v.recovered ? { recovered: v.recovered } : {}),
      pages: Object.keys(v.docs).filter((p) => PAGE_DOC.test(p)).length,
      bytes: pending ? (v.git ? null : 0) : store.exclusiveBytes(v),
      missing: Object.keys(v.media).filter((p) => v.media[p] === null)
    })),
    bytes: pending ? 0 : store.totalBytes(),
    ...(!pending && store.historyBytes() ? { historyBytes: store.historyBytes() } : {}),
    ...(store.problem ? { problem: store.problem } : {}),
    ...(pending ? { sizesPending: true as const } : {})
  };
  timing();
  // Frozen, so the editor's feed turns it into text once, not on each snapshot (#4291).
  frozen(info);
  session.versionsShown = { store, versions: store.versions, problem: store.problem, sizes: store.sizesChanged, info };
  return info;
}

/** One opening's record of the reminder to save a version (unversionedWork), kept beside its session. */
interface UnversionedMemo {
  /** What the last answer was worked out from: the versions the site matches, History's place and the versions listed. */
  matching: readonly string[] | null;
  history: string;
  versions: readonly SavedVersion[] | null;
  /** The revision the newest listed version was saved at: History's steps after it are work it doesn't hold. */
  newest: number;
  /** The newest revision any version listed in this opening was saved at: a version past it is a new starting point. */
  highest: number;
  /**
   * Where the site last matched a saved version in this opening: the last step applied then (null: none was), and the
   * revision. The work since is the steps applied after that one (Redo's, which keep the revisions they were made at,
   * included) and the steps changed after that revision (that one itself, when an edit joins it).
   */
  clean: { marker: string | null; revision: number } | null;
  /** When this opening first saw the work no saved version holds: the oldest it knows of where History can't say. */
  seen: string | null;
  result: UnversionedWork | null;
}

const unversionedMemos = new WeakMap<SavedVersionsHost, UnversionedMemo>();

/**
 * Work no saved version holds (#4621), from `matching`, the saved versions the site matches as it is now (#4216;
 * undefined while that is still being worked out, when the last answer stands). Null while it matches one, any of them
 * (after restoring an older one, the newest is the way back from it), and in a project open read-only or whose versions
 * can't be read. Otherwise when the oldest of that work was made and how many History steps it takes: the applied steps
 * since the site last matched a version in this opening, or else those made since the newest version was saved, leaving
 * out restores (what they put back is a version's) and steps of only the brief. A coalesced step's time moves on as it
 * is added to, so what this opening first saw is the oldest it can be.
 */
export function unversionedWork(session: SavedVersionsHost, matching: readonly string[] | undefined): UnversionedWork | null {
  const store = session.versions;
  if (session.readOnly || store.problem) return null;
  let memo = unversionedMemos.get(session);
  if (!memo) {
    memo = { matching: null, history: '', versions: null, newest: -1, highest: -1, clean: null, seen: null, result: null };
    unversionedMemos.set(session, memo);
  }
  if (!matching) return memo.result;
  const h = session.history;
  const last = h.entries[h.entries.length - 1];
  const history = `${h.cursor}:${h.entries.length}:${last?.id ?? ''}:${last?.revision ?? ''}`;
  if (memo.matching === matching && memo.history === history && memo.versions === store.versions) return memo.result;
  if (memo.versions !== store.versions) {
    memo.versions = store.versions;
    memo.newest = store.versions.reduce((n, v) => (v.revision > n ? v.revision : n), -1);
    // A version newer than any before (one an export or publish captured, listed once it was delivered) is where the
    // work starts from now: what this opening saw first, and where it last matched, may be in it.
    if (memo.newest > memo.highest) {
      memo.highest = memo.newest;
      memo.seen = null;
      memo.clean = null;
    }
  }
  memo.matching = matching;
  memo.history = history;
  const applied = h.entries.slice(0, h.cursor);
  if (matching.length) {
    memo.clean = { marker: applied[applied.length - 1]?.id ?? null, revision: session.revision };
    memo.seen = null;
    return (memo.result = null);
  }
  const clean = memo.clean;
  // The place of the step last applied at the match: every step applied now came after it when none was (-1); when it
  // is no longer applied (undone, or gone from History), only the revisions tell (Infinity).
  const at = !clean || clean.marker === null ? -1 : applied.findIndex((e) => e.id === clean.marker);
  const place = at < 0 && clean?.marker ? Infinity : at;
  const newer = (e: HistoryEntry, i: number) => (clean ? i > place || e.revision > clean.revision : e.revision > memo.newest);
  // Nor a step of only what a version keeps as the project has it (the brief): it changes nothing a version holds.
  const steps = applied.filter((e, i) => newer(e, i) && !e.restore && Object.keys(e.docs ?? {}).some((p) => !KEPT_BY_RESTORE.has(p)));
  // A project with no saved version yet that no step has changed is as it was made: there is nothing to keep.
  if (!store.versions.length && !steps.length) return (memo.result = null);
  memo.seen ??= new Date().toISOString();
  // A step's time is read only when it is one: a History file from elsewhere may hold anything there.
  const time = (t: unknown) => (typeof t === 'string' ? Date.parse(t) : NaN);
  const oldest = steps.reduce((o, e) => (time(e.time) < time(o) ? e.time : o), memo.seen);
  const edits = Math.max(1, steps.length);
  if (memo.result?.since === oldest && memo.result.edits === edits) return memo.result;
  return (memo.result = { since: oldest, edits });
}

/** Why a version can't be saved or restored now, if so. */
export async function versionsBlocked(session: SavedVersionsHost): Promise<string | null> {
  const blocked = await session.writeBlocked();
  if (blocked) return blocked.error?.message ?? LOCK_UNCHECKED;
  // The documents hold the AI's provisional work while it runs.
  if (session.activeRun) return 'Wait for the AI to finish, then try again.';
  return session.versions.problem;
}

/**
 * The media files a version of `docs` holds: every file the asset library lists (originals and smaller copies), and
 * every other public file under static/ that a document names. A file directly in static/assets/ is named as the
 * sweep finds it, an imported one by its eight hash characters and any other by its whole name (a code component's
 * /assets/logo.svg); one anywhere else by its address on the site (/brand/logo.svg, or /brand/My%20Logo.svg).
 * Generated and private files are never held (see heldAsMedia).
 */
export async function versionMediaPaths(session: SavedVersionsHost, docs: Map<string, string>): Promise<string[]> {
  const out = new Set(libraryFiles(docs.get(ASSETS_DOC)).filter(heldAsMedia));
  let root: string;
  try {
    root = safeJoin(session.dir, 'static');
  } catch {
    return [...out].sort();
  }
  // The brief, the to-do list and the handover note are notes: a file they name is not one the site uses. Nor is one the
  // WordPress migration record names, which says what an import could not bring (#5770).
  // A cropped or turned picture's source is the library's (above), but the copies made of it before it was edited are
  // no one's (#2280): the asset document is read without its edit sources.
  const texts = [...docs]
    .filter(([p]) => p !== BRIEF_FILE && p !== TASKS_FILE && p !== HANDOVER_FILE && p !== WORDPRESS_MIGRATION_FILE)
    .map(([p, t]) => (p === ASSETS_DOC ? (assetSearchText(withoutOriginalNames(t))?.text ?? withoutOriginalNames(t)) : t));
  const byAddress = (rel: string) => {
    const address = rel.slice('static'.length);
    const encoded = encodeURI(address);
    return texts.some((t) => namesFile(t, address) || (encoded !== address && namesFile(t, encoded)));
  };
  const consider = async (abs: string, rel: string, name: string) => {
    if (out.has(rel) || !heldAsMedia(rel) || session.generated.files[rel]) return;
    const named =
      rel === `static/assets/${name}`
        ? IMPORTED_ASSET_RE.test(name)
          ? texts.some((t) => t.includes(assetToken(name)))
          : texts.some((t) => namesFile(t, name)) || byAddress(rel)
        : byAddress(rel);
    // A link it names is held as missing, so the author is told rather than the file left out unseen. Folders aren't files.
    const st = named ? await fs.lstat(abs).catch(() => null) : null;
    if (st && !st.isDirectory()) out.add(rel);
  };
  const entries = async (dir: string) =>
    (await fs.lstat(dir).catch(() => null))?.isDirectory() ? await fs.readdir(dir).catch(() => [] as string[]) : [];
  // static/assets/, where the app keeps media, always in full; then the rest of static/, through real folders only,
  // up to a generous number of entries, so a huge folder of other files can't hold a save up.
  for (const name of await entries(join(root, 'assets')))
    if (!name.startsWith('.')) await consider(join(root, 'assets', name), `static/assets/${name}`, name);
  let budget = 20_000;
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    for (const name of await entries(dir)) {
      if (name.startsWith('.') || --budget < 0) continue;
      const childRel = `${rel}/${name}`;
      const abs = join(dir, name);
      const st = await fs.lstat(abs).catch(() => null);
      if (st?.isDirectory()) {
        if (depth < 12) await walk(abs, childRel, depth + 1);
      } else if (st && !st.isDirectory() && childRel !== `static/assets/${name}`) await consider(abs, childRel, name);
    }
  };
  await walk(root, 'static', 0);
  return [...out].sort();
}

/**
 * Store the project as it is now, its documents and the media they name (and `also`, files a restore is about to put
 * something else in), as a version not yet in the list. A file that is not there, or is a link, is kept as missing;
 * one that could not be read stops the save.
 */
export async function captureVersion(session: SavedVersionsHost, name: string, opts: CaptureOptions = {}): Promise<SavedVersion> {
  await session.versions.checkFolders();
  // Asked once per version: the same Git decides and stores it. `plain` keeps it to this store whatever the setting.
  const git = opts.plain ? null : versionsGit();
  if (git && (await git.enabled())) return session.captureGitVersion(git, name, opts);
  const docs: Record<string, string> = {};
  // A version is of the site: the brief says what the project is for, and a restore keeps the one it has.
  // Nor what has been published: a restore never takes back what the website was exported with. The to-do list is
  // the version's own (#1927): what was left to do on the site as it was then, brought back with it.
  for (const [path, content] of session.docs) {
    if (path === BRIEF_FILE || path === PUBLISHED_FILE) continue;
    stopIf(opts.stop);
    docs[path] = await session.versions.putText(content);
  }
  const media: Record<string, string | null> = {};
  for (const rel of new Set([...(await session.versionMediaPaths(session.docs)), ...(opts.also ?? [])])) {
    stopIf(opts.stop);
    let abs: string;
    try {
      abs = safeJoin(session.dir, rel);
    } catch {
      // Reached through a link out of the project: not the project's own file, so held as missing.
      media[rel] = null;
      continue;
    }
    try {
      const st = await fs.lstat(abs);
      media[rel] = st.isFile() ? await session.versions.putFile(abs, session.versionHashes) : null;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error(`${rel} could not be read, so nothing was saved: ${(e as Error).message}`);
      media[rel] = null;
    }
  }
  const filled = opts.filled && Object.keys(opts.filled).length ? { filled: opts.filled } : {};
  return {
    id: newVersionId(),
    name,
    time: new Date().toISOString(),
    revision: session.revision,
    schemaVersion: SCHEMA_VERSION,
    ...(opts.auto ? { auto: true } : {}),
    docs,
    media,
    ...filled
  };
}

/**
 * captureVersion with Git snapshots on (#1153): the whole site (snapshot-inventory.ts) written as a tree and a commit
 * of it on the versions branch's tip, the branch not moved yet (VersionStore.add moves it). The documents are the
 * loaded ones, as for any version, so what the row records is what the tree holds; external sources' settings and
 * converters are objects of the list's store instead, never in Git, as is a file the site names that a snapshot
 * leaves out (a private name, a file of a nested repository). The media a restore puts back are recorded as ever, by
 * their SHA-256, and the worker stores each file only while it still holds the bytes hashed.
 */
export async function captureGitVersion(
  session: SavedVersionsHost,
  git: VersionsGit,
  name: string,
  opts: CaptureOptions
): Promise<SavedVersion> {
  // A restore's version takes the ID its restore noted first, so a stop is matched with the restore it belongs to.
  const id = opts.restored?.id ?? newVersionId();
  const time = new Date().toISOString();
  const docs: Record<string, string> = {};
  const files: FileInput[] = [];
  const inline = new Set<string>();
  for (const [path, content] of session.docs) {
    if (path === BRIEF_FILE || path === PUBLISHED_FILE) continue;
    if (keptOutOfGit(path)) docs[path] = await session.versions.putText(content);
    else {
      const bytes = Buffer.from(content, 'utf8');
      docs[path] = sha(bytes);
      files.push({ path, bytes });
      inline.add(path);
    }
  }
  let inventory: Awaited<ReturnType<typeof captureSnapshotInventory>>;
  const captured = perf.span('versions.capture');
  try {
    inventory = await captureSnapshotInventory(session.dir, {
      settleMs: session.settleMs,
      memo: session.versionHashes,
      ...(opts.stop ? { paused: () => stopIf(opts.stop), stop: opts.stop } : {})
    });
    captured({ files: inventory.tree.length + inventory.attachments.length });
  } catch (e) {
    captured({ failed: true });
    if (e instanceof CaptureStopped || opts.stop?.()) throw new CaptureStopped();
    throw new Error(`${(e as Error).message} Nothing was saved.`);
  }
  // Every other file of the site, as it is on disk (the record of what was published, and code no component claims,
  // included); the documents on disk are the loaded ones, checked before saving.
  const hashed = new Map<string, string>();
  // A document loaded under another spelling of a file's name is that file, where the disk ignores case: the same
  // file under both names. Two files whose names differ only so are two, and the worker refuses the clash.
  const folded = (p: string) => p.split('/').map(foldName).join('/');
  const inlineNames = new Map([...inline].map((p) => [folded(p), p]));
  const sameFile = async (a: string, b: string) => {
    const [x, y] = await Promise.all([a, b].map((p) => fs.stat(join(session.dir, p), { bigint: true }).catch(() => null)));
    return !!x && !!y && x.dev === y.dev && x.ino === y.ino;
  };
  for (const f of inventory.tree) {
    const loaded = inlineNames.get(folded(f.path));
    if (loaded === f.path || (loaded !== undefined && (await sameFile(loaded, f.path)))) continue;
    hashed.set(f.path, f.sha256);
    files.push({ path: f.path, source: f.path, sha256: f.sha256, mode: f.mode });
    perf.count('versions.gitSourceFiles');
    perf.count('versions.gitSourceBytes', f.size);
  }
  if (opts.hashes) for (const [p, h] of hashed) opts.hashes.set(p, h);
  const outside: string[] = [];
  const media: Record<string, string | null> = {};
  for (const rel of new Set([...(await session.versionMediaPaths(session.docs)), ...(opts.also ?? [])])) {
    let abs: string;
    try {
      abs = safeJoin(session.dir, rel);
    } catch {
      media[rel] = null;
      continue;
    }
    let st: Stats;
    try {
      st = await fs.lstat(abs);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error(`${rel} could not be read, so nothing was saved: ${(e as Error).message}`);
      media[rel] = null;
      continue;
    }
    if (!st.isFile()) {
      media[rel] = null;
      continue;
    }
    const h = hashed.get(rel);
    if (h) {
      media[rel] = h;
      continue;
    }
    // A file the site names that a snapshot leaves out (a private name, a nested repository's, another spelling of a
    // file on a disk that ignores case): held as it always was, an object beside the list, and never in history.
    stopIf(opts.stop);
    media[rel] = await session.versions.putFile(abs, session.versionHashes);
    outside.push(rel);
  }
  stopIf(opts.stop);
  let stored: { commit: string; tree: string };
  const written = perf.span('versions.gitWrite', { files: files.length });
  try {
    stored = await writeVersionCommit(
      git.repository(session.dir),
      files,
      id,
      time,
      opts.restored ? 'restored' : opts.auto ? 'auto' : 'saved',
      opts.signal ? { signal: opts.signal } : {}
    );
  } catch (e) {
    // The worker read a file whose bytes were not the ones its hash was taken from: anything kept by stat alone may be
    // as wrong, so the next capture reads every file again.
    if (e instanceof GitError && e.code === 'changed') session.versionHashes.clear();
    if (opts.stop?.()) throw new CaptureStopped();
    if (e instanceof GitError && e.code === 'corrupt') throw new HistoryDamaged(gitSaveProblem(e));
    throw new Error(gitSaveProblem(e));
  } finally {
    written();
    // Whatever was written counts from now, whether this version is listed or not.
    await session.versions.measureGit();
  }
  const filled = opts.filled && Object.keys(opts.filled).length ? { filled: opts.filled } : {};
  const made = opts.restored ? { auto: true, restored: true } : opts.auto ? { auto: true } : {};
  return {
    id,
    name,
    time,
    revision: session.revision,
    schemaVersion: SCHEMA_VERSION,
    ...made,
    docs,
    media,
    ...filled,
    git: { ...stored, ...(outside.length ? { outside: outside.sort() } : {}) }
  };
}

/**
 * Save the site as it is now as a named version, kept until the author deletes it. A file its documents name that
 * is missing from the folder does not stop the save: it is listed in `missing`, and the version records it as such.
 * `designSeen`: the snapshot's designPuts as Save was pressed, when the editor named the design it saves (#5438). A
 * version is never captured of another design put on the site since (a switch's Undo still under way, say).
 */
export function saveVersion(
  session: SavedVersionsHost,
  name: string,
  designSeen?: number
): Promise<{ ok: boolean; message?: string; id?: string; name?: string; missing?: string[] }> {
  return session.serialize(async () =>
    designSeen !== undefined && designSeen !== session.designPuts
      ? { ok: false, message: VERSION_DESIGN_MOVED }
      : session.storeVersion(name, await session.versionsBlocked())
  );
}

/** What a save says when another design was put on the canvas after Save was pressed (#5438). */
export const VERSION_DESIGN_MOVED =
  'Another design was put on the canvas before this version was saved, so nothing was saved. Check it, then save again.';

/**
 * Whether the site passed to another conversation than the one the editor named as Restore was pressed (#5438), when it
 * named one: a branch handed a design the same as the site's takes it with no change to the revision, so only this tells.
 */
function ownerMoved(session: SavedVersionsHost, named: string | null | undefined): boolean {
  return named !== undefined && named !== session.designOwner;
}

/** What a restore says when another conversation's design branch holds the canvas than the review named (#5438). */
export const RESTORE_OWNER_MOVED =
  'The design branch on the canvas changed before this version could be restored, so nothing was restored. Check the review, then restore again.';

/**
 * Save a named version for the AI request `runId`, which the author asked for (#1406). Only a run that has changed
 * nothing can: its documents are then the author's own, settled, and the version holds no provisional work. A
 * version is no change to the site, so the run keeps the project and may go on to change it.
 */
export function saveVersionForRun(
  session: SavedVersionsHost,
  runId: string,
  name: string,
  stopped?: () => boolean
): Promise<{ ok: boolean; message?: string; id?: string; name?: string; missing?: string[] }> {
  return session.serialize(async () => {
    const run = session.activeRun;
    if (!run || run.id !== runId) return { ok: false, message: 'This request no longer holds the project.' };
    if (session.runChanged() || session.revision !== run.startRevision)
      return {
        ok: false,
        message:
          'This request has already changed the site, so a version saved now would hold its unfinished changes. Nothing was saved: the author can save it from History, Versions, once this request finishes.'
      };
    const blocked = await session.writeBlocked();
    return session.storeVersion(name, blocked ? (blocked.error?.message ?? LOCK_UNCHECKED) : session.versions.problem, stopped);
  });
}

/**
 * saveVersion's work, run inside serialize once `why` (what stops a version being saved now, if anything) is known.
 * `stopped`: the request that asked was stopped meanwhile, so the version it captured is never listed.
 */
export async function storeVersion(
  session: SavedVersionsHost,
  name: string,
  why: string | null,
  stopped?: () => boolean
): Promise<{ ok: boolean; message?: string; id?: string; name?: string; missing?: string[] }> {
  why ??= await session.pendingVersionBlocks();
  if (why) return { ok: false, message: why };
  const clean = name.replace(/\s+/g, ' ').trim();
  if (!clean) return { ok: false, message: 'Give the version a name.' };
  if (clean.length > VERSION_NAME_MAX) return { ok: false, message: `Use a name of at most ${VERSION_NAME_MAX} characters.` };
  // A change made outside the app and not loaded yet would be missing from it, under the author's chosen name.
  const unloaded = await session.unloadedEdit(new Set());
  if (unloaded) return { ok: false, message: `${unloaded} changed outside the app. Try again in a moment.` };
  let v: SavedVersion;
  try {
    v = await session.captureVersion(clean);
    // Storing a large library takes a while: something may have changed outside the app meanwhile, or an Unlock
    // from another app taken the project over.
    const late = await session.unloadedEdit(new Set());
    if (late) return { ok: false, message: `${late} changed outside the app. Try again in a moment.` };
    if (!(await session.stillOwner())) return { ok: false, message: session.readOnly?.reason ?? LOCK_UNCHECKED };
    if (stopped?.()) return { ok: false, message: 'Canceled' };
    v = await session.versions.add(v);
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  session.emit('history');
  return { ok: true, id: v.id, name: clean, missing: Object.keys(v.media).filter((p) => v.media[p] === null) };
}

/**
 * captureVersion for a version the app saves by itself. With the version history damaged it is saved in the plain
 * store instead, so a safety version is still there to go back to.
 */
export function captureAuto(
  session: SavedVersionsHost,
  name: string,
  opts: Omit<CaptureOptions, 'auto' | 'plain'> = {}
): Promise<SavedVersion> {
  return session
    .captureVersion(name, { ...opts, auto: true })
    .catch((e: unknown) =>
      e instanceof HistoryDamaged ? session.captureVersion(name, { ...opts, auto: true, plain: true }) : Promise.reject(e)
    );
}

/**
 * List `v`, a version the app captured by itself, unless one listed already holds exactly what it does (with `name`,
 * one by that name): that one stands for it. Gives back the row that does. Run in turn with every other command.
 */
export async function listAuto(session: SavedVersionsHost, v: SavedVersion, name?: string, stop?: () => boolean): Promise<SavedVersion> {
  const kept = await session.versions.sameAs(v, name);
  // Capturing (and reading a version's commit back) takes a while: another app may have taken the project over
  // meanwhile, which a version kept as it is must not hide from what follows (a theme switch's save).
  if (!(await session.stillOwner())) throw new Error(session.readOnly?.reason ?? LOCK_UNCHECKED);
  stopIf(stop);
  if (kept) return kept;
  // The version of a restore still being recorded (#1155) goes first, as before any version saved: this one builds on it.
  if (v.git) {
    const pending = await session.pendingVersionBlocks();
    if (pending) throw new Error(pending);
  }
  const row = await session.versions.add(v);
  session.emit('history');
  return row;
}

/**
 * What tells whether a project handed over (#2405) changed between attempts to save it: its documents, and each media
 * file a version of them holds by its bytes (a file's time changes when the same one is put back). The record of what was published and the brief are no part of one.
 */
export async function handoverContents(session: SavedVersionsHost): Promise<Array<[string, string]>> {
  const contents = [...session.docs].filter(([p]) => p !== BRIEF_FILE && p !== PUBLISHED_FILE);
  for (const rel of await session.versionMediaPaths(session.docs)) {
    // A link, or a file that can't be read, counts as missing, as a version holds it.
    const path = join(session.dir, rel);
    const bytes = (await fs.lstat(path).catch(() => null))?.isFile() ? await fs.readFile(path).catch(() => null) : null;
    contents.push([rel, bytes ? sha(bytes) : '']);
  }
  return contents;
}

/**
 * Save the "Starting version" (#1156) of a project that has never had a version saved: a new project once it is
 * created, locked and generated, or an existing one on its first writable opening. A project with a list of versions
 * (even one whose versions were all deleted) gets none, so reopening never adds another. Queued in turn with every
 * other command, so it holds the project as it was opened, ahead of any edit. A failure leaves the project as usable
 * as ever, with a notice saying so; the next opening tries again. Gives back whether one was saved.
 *
 * A project marked as handed over (#2405) gets "Original handover" instead, pinned, while History holds no change
 * and its documents and media are those the first attempt found (stampHandover): one changed since it was delivered is never
 * saved as what was delivered. The mark is removed once a version is listed. One recovered from an automatic backup
 * (#5898) gets "Recovered copy" the same way, with when the backup was made:
 * the project as it was when first opened here, which an edit outside the app can have changed since the backup.
 */
export function recordStartingVersion(session: SavedVersionsHost): Promise<boolean> {
  return session.serialize(async () => {
    if (session.leaving || session.readOnly || session.versions.problem) return false;
    const marked = await handoverMarked(session.dir);
    if (session.versions.listed) {
      // A mark left behind (its removal failed, or it was checked out again) says nothing once there is a list.
      if (marked && !(await session.writeBlocked())) await clearHandoverMark(session.dir).catch(() => undefined);
      return false;
    }
    let handover = false;
    let recovered: string | null = null;
    let again = true;
    // Only a project in a settled state, as an edit would find it: never one waiting for a format update, a save to
    // finish on reopening, or a choice between versions of a file.
    if (session.unsettled || session.pending.size || session.conflicts.length || session.activeRun) return false;
    if (await session.writeBlocked()) return false;
    try {
      // A change outside the app not loaded yet: the next opening saves it, loaded.
      if (await session.unloadedEdit(new Set())) return false;
      if (marked) {
        const delivered = await stampHandover(session.dir, await session.handoverContents());
        ({ backup: recovered, again } = delivered);
        handover = delivered.original && !session.history.entries.length;
      }
      const name = !handover ? STARTING_VERSION : recovered ? RECOVERED_COPY : ORIGINAL_HANDOVER;
      const captured = await session.captureAuto(name, {
        stop: () => session.leaving,
        signal: session.leavingAbort.signal
      });
      const v: SavedVersion = handover ? { ...captured, pinned: true, ...(recovered ? { recovered } : { handover: true }) } : captured;
      if (session.leaving) return false;
      const late = await session.unloadedEdit(new Set());
      if (late || session.leaving) return false;
      await session.listAuto(v, undefined, () => session.leaving);
      if (marked) await clearHandoverMark(session.dir).catch(() => undefined);
      return true;
    } catch (e) {
      if (session.leaving || e instanceof CaptureStopped) return false;
      // The list came back since the project opened (#6381): it is shown as it is, with nothing to start.
      if ((e as Error).message === VERSIONS_RETURNED) {
        session.emit('history');
        return false;
      }
      session.recoveryNotes.push(
        handover
          ? [
              recovered
                ? 'This copy of the project, opened from a backup, could not be saved, so it isn’t in Saved versions yet:'
                : 'The original handover of this project could not be saved, so it isn’t in Saved versions yet:',
              (e as Error).message,
              again
                ? 'SiteOrigin Studio tries again at the next opening, as long as nothing has been changed by then.'
                : 'SiteOrigin Studio can’t try again in this copy.',
              recovered ? 'Keep the backup ZIP file: opening it again makes a new copy.' : 'Keep the files you were sent.'
            ].join(' ')
          : `The starting version of this project could not be saved, so it isn’t in History yet: ${(e as Error).message} Your project is fine to work on, and you can save a version yourself under Saved versions.`
      );
      session.emit('history');
      return false;
    }
  });
}

/**
 * Capture the project as it is now as a version an export can list once it is delivered (#1156), not listed yet:
 * collection keeps what it holds until `release` is called. Run within the export's hold of the project, so it is
 * the project the export copies.
 */
export async function captureExported(session: SavedVersionsHost, name: string): Promise<ExportedVersion | { changed: string }> {
  // Written to the project's own store, so under the lock generation's claim, as any write of a command is; the
  // export's hold of the project is otherwise only a turn in the queue.
  return session.fenced(async () => {
    const why = await session.versionsBlocked();
    if (why) throw new Error(why);
    // A document changed outside the app and not loaded yet would be exported as the folder has it, and saved as the
    // app does: the export waits for it instead. The brief and the record of what was published are never a version's.
    const changed = await session.unloadedEdit(new Set([BRIEF_FILE, PUBLISHED_FILE]));
    if (changed) return { changed };
    const files = new Map<string, string>();
    const version = await session.captureAuto(name, { hashes: files });
    return { version, release: session.versions.hold(version), files };
  });
}

/**
 * List the version a publish captured (captureExported) now that its target has it (#2649): a row of its own for
 * every delivery, even of what an earlier row holds, so Versions says what was live when. Run in turn with every
 * other command.
 */
export function listPublished(session: SavedVersionsHost, v: SavedVersion): Promise<SavedVersion> {
  return session.serialize(async () => {
    const blocked = await session.writeBlocked();
    if (blocked) throw new Error(blocked.error?.message ?? LOCK_UNCHECKED);
    if (session.versions.problem) throw new Error(session.versions.problem);
    if (!(await session.stillOwner())) throw new Error(session.readOnly?.reason ?? LOCK_UNCHECKED);
    if (v.git) {
      const pending = await session.pendingVersionBlocks();
      if (pending) throw new Error(pending);
    }
    const row = await session.versions.add(v);
    session.emit('history');
    return row;
  });
}

/**
 * List the version an export captured (captureExported) now that it is delivered, unless one by its name already
 * holds exactly that. Gives back the row standing for it.
 */
export function listExported(session: SavedVersionsHost, v: SavedVersion): Promise<SavedVersion> {
  return session.serialize(async () => {
    // Captured before any AI request that began since: listing it saves none of that request's work.
    const blocked = await session.writeBlocked();
    if (blocked) throw new Error(blocked.error?.message ?? LOCK_UNCHECKED);
    if (session.versions.problem) throw new Error(session.versions.problem);
    return session.listAuto(v, v.name);
  });
}

/**
 * The site saved version `v` holds, as restoring it reads it: every document it holds read and checked, then the
 * project they make, with this project's own manifest (its identity stays, whichever version of the site it holds), its
 * brief and its record of what was exported, validated. Nothing is written. `doing` says what a refusal stops: the
 * version being restored, or shown (#4062).
 */
async function savedSite(
  session: SavedVersionsHost,
  v: SavedVersion,
  doing: 'restored' | 'shown'
): Promise<{ ok: false; message: string } | { ok: true; state: ProjectState; stored: Map<string, string> }> {
  const refuse = (message: string) => ({ ok: false as const, message });
  if (isOtherFormat(v.schemaVersion)) return refuse(formatRefusal(`“${v.name}”`, v.schemaVersion));
  const stored = new Map<string, string>();
  try {
    // A version never holds the brief; one that does (saved before that was so) is restored without it.
    for (const [path, h] of Object.entries(v.docs))
      if (path !== BRIEF_FILE && path !== PUBLISHED_FILE) stored.set(path, (await session.versions.readFile(v, path, h)).toString('utf8'));
  } catch (e) {
    return refuse((e as Error).message);
  }
  let state: ProjectState;
  try {
    const read = await readProject(session.dir, { only: stored });
    // The brief stays too: it says what the project is for, whichever version of the site it holds.
    // Named as the site it holds is called (#2755).
    state = {
      ...read.state,
      manifest:
        read.state.site.name === session.state.manifest.name
          ? session.state.manifest
          : { ...session.state.manifest, name: read.state.site.name }
    };
    if (session.state.brief) state.brief = session.state.brief;
    else delete state.brief;
    // So does the record of what was exported, which no version of the site takes back.
    if (session.state.published) state.published = session.state.published;
    else delete state.published;
  } catch (e) {
    return refuse(`“${v.name}” can’t be ${doing}: ${(e as Error).message}`);
  }
  // Reading fills a component's missing code with nothing: a version without it is damaged, not empty.
  for (const def of Object.values(state.components)) if (def.sourcePath && !stored.has(def.sourcePath)) return refuse(VERSION_DAMAGED);
  const fatal = validateState(state, { sectionLinks: false }).find((d) => d.severity === 'error' && FATAL_CODES.has(d.code));
  if (fatal) return refuse(`“${v.name}” can’t be ${doing}: ${fatal.message}`);
  return { ok: true, state, stored };
}

/**
 * Saved version `id`'s site as it was saved, for its view (#4062), with the version's name and the media it holds (by
 * project path, null for a file missing when it was saved): read as restoring reads it, queued behind any save, restore
 * or deletion under way, and never writing, so a project open read-only, or one the AI is at work on, can be looked at.
 */
export function savedVersionSite(
  session: SavedVersionsHost,
  id: string
): Promise<
  { ok: false; message: string } | { ok: true; name: string; state: ProjectState; media: Readonly<Record<string, string | null>> }
> {
  return session.serialize(async () => {
    const v = session.versions.versions.find((x) => x.id === id);
    if (!v) return { ok: false as const, message: 'That saved version is no longer there.' };
    const read = await savedSite(session, v, 'shown');
    if (!read.ok) return read;
    return { ok: true as const, name: v.name, state: read.state, media: { ...v.media } };
  }, false);
}

/**
 * The saved bytes of media `paths` of saved version `id`, by path, for its view (#4062): each file the version holds,
 * read and checked as restoring reads it. A file it holds none of (or can't be read) is left out, and the view shows
 * what the project has there now; null when the version has gone. Never writes.
 */
export function savedVersionMedia(session: SavedVersionsHost, id: string, paths: readonly string[]): Promise<Map<string, Buffer> | null> {
  return session.serialize(async () => {
    const out = new Map<string, Buffer>();
    const v = session.versions.versions.find((x) => x.id === id);
    // Deleted since its site was read: nothing of it is mixed with the project's files as if it were.
    if (!v) return null;
    for (const path of new Set(paths)) {
      const h = Object.hasOwn(v.media, path) ? v.media[path] : null;
      if (!h || !heldAsMedia(path)) continue;
      try {
        out.set(path, await session.versions.readFile(v, path, h));
      } catch {
        // Shown as the project has it now.
      }
    }
    return out;
  }, false);
}

/**
 * What restoring `v` leaves: the project it holds, with this
 * project's own manifest (its identity stays, whichever version of the site it holds), and the files to put back.
 * Every object it needs is read and checked, and the project it leaves validated, before anything is written.
 */
export async function restorePlan(
  session: SavedVersionsHost,
  v: SavedVersion
): Promise<
  | { ok: false; message: string }
  | {
      ok: true;
      state: ProjectState;
      docs: Map<string, string>;
      files: Array<{ path: string; hash: string; replaces: boolean }>;
      left: string[];
      others: string[];
    }
> {
  const refuse = (message: string) => ({ ok: false as const, message });
  const read = await savedSite(session, v, 'restored');
  if (!read.ok) return read;
  const { state } = read;
  const resolve = componentSources(state.components);
  // The package files stay as they are now: restored code may import what the project declares now.
  const packages = await session.declaredPackages();
  // Checked together in the compile workers (#4280), and read in turn: the first with a problem is the one said.
  const changed = Object.values(state.components).filter(
    (def) =>
      def.kind === 'code' &&
      def.source !== undefined &&
      def.source !== session.state.components[def.id]?.source &&
      !(def.owner === 'theme' && listThemes().some((t) => t.components.some((c) => c.id === def.id && c.source === def.source)))
  );
  const checks = inOrder(changed, (def) => checkSvelteSource(def.source!, { filename: def.sourcePath, resolve, packages }));
  for (const [i, def] of changed.entries()) {
    const bad = (await checks[i]()).filter((p) => p.severity === 'error');
    if (bad.length) return refuse(`The code for “${def.name}” in “${v.name}” has problems, so it can’t be restored: ${bad[0].message}`);
  }
  const files: Array<{ path: string; hash: string; replaces: boolean }> = [];
  for (const [path, h] of Object.entries(v.media)) {
    if (h === null || !heldAsMedia(path) || session.generated.files[path]) continue;
    let abs: string;
    try {
      abs = safeJoin(session.dir, path);
    } catch (e) {
      return refuse(`“${v.name}” can’t put back ${path}: ${(e as Error).message}`);
    }
    const st = await fs.lstat(abs).catch(() => null);
    if (st && !st.isFile()) return refuse(`${path} is not a file, so “${v.name}” can’t put back its own.`);
    if (st && sha(await fs.readFile(abs)) === h) continue;
    // Never through a link inside the project, which could lead into its own `.git` or `.siteorigin`.
    if (await linkOnTheWay(session.dir, path)) return refuse(`${path} is reached through a link, so “${v.name}” can’t put it back.`);
    try {
      await session.versions.readFile(v, path, h);
    } catch (e) {
      return refuse((e as Error).message);
    }
    files.push({ path, hash: h, replaces: !!st });
  }
  // Files the restore that saved this version put where none were, still as it left them: restoring this leaves them.
  const left: string[] = [];
  for (const [path, h] of Object.entries(v.filled ?? {})) {
    if (v.media[path]) continue;
    const abs = safeJoin(session.dir, path);
    if ((await fs.lstat(abs).catch(() => null))?.isFile() && sha(await fs.readFile(abs)) === h) left.push(path);
  }
  const docs = stateToDocs(state);
  let others: string[] = [];
  if (v.git) {
    try {
      others = await session.otherFiles(v, docs, docs.size !== session.docs.size || [...docs].some(([p, c]) => session.docs.get(p) !== c));
    } catch (e) {
      return refuse((e as Error).message);
    }
  }
  return { ok: true, state, docs, files, left, others };
}

/**
 * The files of the site a restore of `v`, a version in Git, doesn't copy from it that differ from what the project
 * folder holds now (#1396): the code, setup and public files besides SiteOrigin Studio's documents and the media they name. A
 * file counts where either side holds it as written by hand, not by the generator (each side's record of what it
 * generated says which of its files were): generated output follows the documents restored, and the media a restore
 * puts back are reviewed as ever. Compared by Git's name for the bytes, so only a file both sides hold is read.
 * `docs` are the documents the restore leaves; `retires`, whether they differ from the project's, so the generator
 * may rewrite or remove a file it writes now.
 */
export async function otherFiles(
  session: SavedVersionsHost,
  v: SavedVersion,
  docs: Map<string, string>,
  retires: boolean
): Promise<string[]> {
  const saved = await session.versions.gitFiles(v);
  const now = new Map((await listSnapshotFiles(session.dir)).map((f) => [f.path, f]));
  // SiteOrigin Studio's own: the documents on every side, the media the version holds and either side's library.
  const builders = new Set([
    ...docs.keys(),
    ...session.docs.keys(),
    ...Object.keys(v.docs),
    ...Object.keys(v.media),
    ...libraryFiles(docs.get(ASSETS_DOC)),
    ...libraryFiles(session.docs.get(ASSETS_DOC))
  ]);
  // A project open read-only never loaded the generator's record: it is read for this (never waiting on a pipe), and
  // nothing written.
  const current = session.readOnly
    ? claimedFiles((await readTextAt(join(session.dir, GENERATED_MANIFEST)))?.text)
    : [...Object.keys(session.generated.files), ...Object.keys(session.generated.pending ?? {})];
  const generatedNow = new Set(current);
  const generatedThen = new Set(saved.generated);
  // A file listed under another spelling of a name SiteOrigin Studio knows it by, where the disk ignores case, is that file (as
  // captureGitVersion finds a document): the same entry, never through a link. Two files whose names differ only so are two.
  const folded = (p: string) => p.split('/').map(foldName).join('/');
  const known = new Map([...builders, ...generatedNow].map((p) => [folded(p), p]));
  const sameEntry = async (a: string, b: string) => {
    const [x, y] = await Promise.all([a, b].map((p) => fs.lstat(join(session.dir, p), { bigint: true }).catch(() => null)));
    return !!x && !!y && x.dev === y.dev && x.ino === y.ino;
  };
  const out: string[] = [];
  for (const path of new Set([...saved.files.keys(), ...now.keys()])) {
    if (path === MANIFEST_FILE || path.startsWith('siteorigin/') || builders.has(path)) continue;
    const was = saved.files.get(path);
    const is = now.get(path);
    const alias = is && !generatedNow.has(path) ? known.get(folded(path)) : undefined;
    const aliased = alias !== undefined && alias !== path && (await sameEntry(alias, path));
    // SiteOrigin Studio's own file under the disk's spelling: a document or a media file, which a restore puts back by its own
    // spelling, or generated output where the version has nothing by this spelling either.
    if (aliased && (!was || builders.has(alias))) continue;
    // Whether the file at this path now is SiteOrigin Studio's: its generated output, or a file it knows by another spelling.
    const buildersNow = !!is && (generatedNow.has(path) || aliased);
    const byHandThen = !!was && !generatedThen.has(path);
    if (!byHandThen && !(is && !buildersNow)) continue;
    // The version's own copy of a file SiteOrigin Studio has taken over since: with other documents restored, the generator may
    // rewrite or remove it, and the version's copy isn't put back, however alike the two are now.
    const retired = retires && byHandThen && buildersNow;
    // Git's mode says whether a file runs, which Windows doesn't keep: there only the bytes are compared. A file too
    // large for a snapshot is none the version could hold, so it is never read.
    if (
      !retired &&
      was &&
      is &&
      is.size <= MAX_SNAPSHOT_FILE &&
      (process.platform === 'win32' || (was.mode === '100755') === is.executable) &&
      (await is.blobOid()) === was.oid
    )
      continue;
    out.push(path);
  }
  return out.sort();
}

/** What restoring saved version `id` would change in the project as it is now. Changes nothing. */
export function reviewVersion(session: SavedVersionsHost, id: string): Promise<{ ok: boolean; message?: string; review?: VersionReview }> {
  // Queued behind any save, so it compares with a settled project, but it never writes.
  return session.serialize(async () => {
    const v = session.versions.versions.find((x) => x.id === id);
    if (!v) return { ok: false, message: 'That saved version is no longer there.' };
    const review: VersionReview = {
      revision: session.revision,
      pages: { back: [], gone: [], changed: [] },
      entries: { back: [], gone: [], changed: [] },
      collections: { back: [], gone: [], changed: [] },
      sources: { back: [], gone: [], changed: [] },
      site: false,
      styles: false,
      components: 0,
      library: false,
      tasks: false,
      authors: false,
      other: false,
      documents: false,
      files: [],
      replaced: [],
      left: [],
      others: [],
      missing: Object.keys(v.media).filter((p) => v.media[p] === null),
      unchanged: false,
      items: [],
      restorable: []
    };
    const plan = await session.restorePlan(v);
    if (!plan.ok) {
      // The whole of it can't go back (a component's code, a file behind a link), but a page, an entry or a file of it
      // may on its own.
      const read = await savedSite(session, v, 'restored');
      const files = await filesOnTheirOwn(session, v);
      const items = await reviewItems(session, read.ok ? read.state : null, read.ok ? stateToDocs(read.state) : new Map(), files);
      return { ok: true, review: { ...review, problem: plan.message, restorable: items } };
    }
    const title = (s: ProjectState, pageId: string) => s.pages[pageId]?.title?.trim() || 'Untitled page';
    // A component is its document and, for authored code, its source file: it changes when either does, compared as
    // the files restore writes, never as the definitions in memory, whose keys can come in another order (#2281).
    const componentPaths = new Map<string, string>();
    for (const s of [plan.state, session.state])
      for (const def of Object.values(s.components)) {
        componentPaths.set(componentDocPath(def.id), def.id);
        if (def.sourcePath) componentPaths.set(def.sourcePath, def.id);
      }
    const components = new Set<string>();
    // A source is its settings and its converter: named once however many of its files change.
    const sources = new Set<string>();
    let differs = false;
    const sourceName = (s: ProjectState, id: string) => s.sources?.[id]?.name?.trim() || id;
    // Each differing document is a row of its own to expand (#4620), named by what it is in the state it comes from.
    const docItems: VersionReviewItem[] = [];
    for (const p of [...new Set([...plan.docs.keys(), ...session.docs.keys()])].sort()) {
      if (plan.docs.get(p) === session.docs.get(p)) continue;
      differs = true;
      const change = !session.docs.has(p) ? 'back' : !plan.docs.has(p) ? 'gone' : 'changed';
      // The state that has it: the version's, unless restoring removes it.
      const from = change === 'gone' ? session.state : plan.state;
      let label = p;
      const component = componentPaths.get(p);
      const source = sourcePathOf(p) ?? converterPathOf(p);
      const pageId = p.match(PAGE_DOC)?.[1];
      if (component !== undefined) {
        components.add(component);
        const def = from.components[component] ?? plan.state.components[component] ?? session.state.components[component];
        label = `Component “${def?.name?.trim() || component}”`;
      } else if (source !== null) {
        sources.add(source);
        label = `External data source “${sourceName(from, source)}”`;
      } else if (pageId) {
        if (change === 'back') review.pages.back.push(title(plan.state, pageId));
        else if (change === 'gone') review.pages.gone.push(title(session.state, pageId));
        else review.pages.changed.push(title(plan.state, pageId));
        label = `Page “${title(from, pageId)}”`;
      } else if (collectionPathOf(p)) {
        const at = collectionPathOf(p)!;
        const text = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim() : fallback);
        const name = (s: ProjectState) => text(s.collections[at.collectionId]?.settings.name, at.collectionId);
        const entry = (s: ProjectState) => text(s.collections[at.collectionId]?.entries[at.entryId!]?.title, 'Untitled entry');
        if (at.entryId === undefined) {
          if (change === 'back') review.collections.back.push(name(plan.state));
          else if (change === 'gone') review.collections.gone.push(name(session.state));
          else review.collections.changed.push(name(plan.state));
          label = `Settings of collection “${name(from)}”`;
        } else {
          if (change === 'back') review.entries.back.push(entry(plan.state));
          else if (change === 'gone') review.entries.gone.push(entry(session.state));
          else review.entries.changed.push(entry(plan.state));
          label = `Entry “${entry(from)}” of “${name(from)}”`;
        }
      } else if (p === `${DOC_DIR}/site.json`) {
        review.site = true;
        label = 'Site settings';
      } else if (p === `${DOC_DIR}/tokens.json` || p === `${DOC_DIR}/theme-lock.json`) {
        review.styles = true;
        label = 'Site styles';
      } else if (p === ASSETS_DOC) {
        review.library = true;
        label = 'Image and font library';
      } else if (p === TASKS_FILE) {
        review.tasks = true;
        label = 'To-do list';
      } else if (p === AUTHORS_FILE) {
        review.authors = true;
        label = 'Author profiles';
      }
      // Any other document still changes, and the review says so rather than list nothing (#2281): named by what it is
      // where it has a name, not by its path (#5246).
      else {
        review.other = true;
        if (p === MANIFEST_FILE) label = 'Project settings';
        else if (p === HANDOVER_FILE) label = 'Handover note';
        else if (p === WORDPRESS_MIGRATION_FILE) label = 'WordPress migration record';
      }
      docItems.push({ path: p, label, change });
    }
    for (const id of [...sources].sort()) {
      const doc = sourceDocPath(id);
      if (!session.docs.has(doc)) review.sources.back.push(sourceName(plan.state, id));
      else if (!plan.docs.has(doc)) review.sources.gone.push(sourceName(session.state, id));
      else review.sources.changed.push(sourceName(plan.state, id));
    }
    review.components = components.size;
    review.restorable = await reviewItems(session, plan.state, plan.docs, plan.files);
    review.files = plan.files.map((f) => f.path);
    review.replaced = plan.files.filter((f) => f.replaces).map((f) => f.path);
    review.left = plan.left;
    review.others = plan.others;
    review.documents = differs;
    review.unchanged = !differs && !plan.files.length;
    review.items = [
      ...docItems,
      ...plan.files.map((f): VersionReviewItem => ({ path: f.path, label: f.path, change: f.replaces ? 'changed' : 'back' })),
      ...plan.others.map((path): VersionReviewItem => ({ path, label: path, change: 'kept' }))
    ];
    return { ok: true, review };
  }, false);
}

/** How many times the diffs asked for have been dropped (cancelVersionDiffs): a read asked for before then never starts. */
const diffEpochs = new WeakMap<SavedVersionsHost, number>();

/** Drop the versionDiff reads not yet under way: the review that asked for them is no longer shown (#4620). */
export function cancelVersionDiffs(session: SavedVersionsHost): void {
  diffEpochs.set(session, (diffEpochs.get(session) ?? 0) + 1);
}

/** What a diff read dropped before it started says. */
const DIFF_DROPPED = 'That review is no longer shown.';

/** Saved documents as restoring writes them, for a version's diffs (#4620), kept for the last version and revision asked. */
const savedDocsMemo = new WeakMap<SavedVersionsHost, { id: string; revision: number; docs: Map<string, string> }>();

/** A file's bytes as a diff shows them: text, or why not, with the size of a file that isn't shown as text. */
function diffSide(bytes: Buffer | string | null): FileText {
  if (bytes === null) return { state: 'missing' };
  const shown = textOf(bytes);
  if (shown.state !== 'binary' && shown.state !== 'too-large') return shown;
  return { ...shown, size: typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.length };
}

/** A file in the project folder now, for a diff: never through a link, and one too large to show is never read whole. */
async function diskSide(session: SavedVersionsHost, path: string): Promise<FileText> {
  let abs: string;
  try {
    abs = safeJoin(session.dir, path);
  } catch {
    return { state: 'unreadable' };
  }
  const st = await fs.lstat(abs).catch(() => null);
  if (!st) return { state: 'missing' };
  if (!st.isFile() || (await linkOnTheWay(session.dir, path))) return { state: 'unreadable' };
  // Read through the one handle opened, never following a link put there since, and only a regular file (a pipe could
  // block the queue), at most one byte past what is shown, however much it has grown since it was looked at.
  const handle = await fs.open(abs, OPEN_READ | (fsConstants.O_NOFOLLOW ?? 0)).catch(() => null);
  if (!handle) return { state: 'unreadable' };
  try {
    const at = await handle.stat();
    // The file the checks above looked at, not one a folder on the way swapped for a link since led to.
    if (!at.isFile() || at.dev !== st.dev || at.ino !== st.ino) return { state: 'unreadable' };
    if (at.size > TEXT_LIMIT) return { state: 'too-large', size: at.size };
    const buf = Buffer.alloc(TEXT_LIMIT + 1);
    let read = 0;
    for (let n = -1; n && read < buf.length; read += n) n = (await handle.read(buf, read, buf.length - read, read)).bytesRead;
    if (read > TEXT_LIMIT) return { state: 'too-large', size: Math.max(read, (await handle.stat()).size) };
    return diffSide(buf.subarray(0, read));
  } catch {
    return { state: 'unreadable' };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * File `path` of saved version `id`'s review (VersionReviewItem.path) as the site has it now and as the version holds
 * it, for the review's line-by-line diff (#4620): a document as restoring would write it, a media file the version holds,
 * or, for a version in Git, another file of its snapshot. Only those: any other path is refused. Queued behind any save,
 * and never writes.
 */
export function versionDiff(session: SavedVersionsHost, id: string, path: string): Promise<VersionDiff> {
  const epoch = diffEpochs.get(session) ?? 0;
  return session.serialize(async (): Promise<VersionDiff> => {
    // Dropped while it waited its turn: nothing is read for a review no longer shown.
    if ((diffEpochs.get(session) ?? 0) !== epoch) return { ok: false, message: DIFF_DROPPED };
    const v = session.versions.versions.find((x) => x.id === id);
    if (!v) return { ok: false, message: 'That saved version is no longer there.' };
    try {
      // Dropped between its two reads: the saved one, which may be a large file, isn't started.
      const dropped = () => (diffEpochs.get(session) ?? 0) !== epoch;
      if (Object.hasOwn(v.media, path) && heldAsMedia(path)) {
        const h = v.media[path];
        const now = await diskSide(session, path);
        if (dropped()) return { ok: false, message: DIFF_DROPPED };
        return { ok: true, now, saved: h ? diffSide(await session.versions.readFile(v, path, h)) : { state: 'missing' } };
      }
      // A document, or a component's code, on either side: read as restoring would write it.
      let memo = savedDocsMemo.get(session);
      if (!memo || memo.id !== id || memo.revision !== session.revision) {
        const read = await savedSite(session, v, 'shown');
        if (!read.ok) return read;
        memo = { id, revision: session.revision, docs: stateToDocs(read.state) };
        savedDocsMemo.set(session, memo);
      }
      if (memo.docs.has(path) || session.docs.has(path))
        return { ok: true, now: diffSide(session.docs.get(path) ?? null), saved: diffSide(memo.docs.get(path) ?? null) };
      if (v.git && path !== MANIFEST_FILE && !path.startsWith('siteorigin/')) {
        const was = (await session.versions.gitFiles(v)).files.get(path);
        if (was) {
          const now = await diskSide(session, path);
          if (dropped()) return { ok: false, message: DIFF_DROPPED };
          return { ok: true, now, saved: diffSide(await session.versions.readGitBlob(v, was.oid)) };
        }
        if ((await listSnapshotFiles(session.dir)).some((f) => f.path === path))
          return { ok: true, now: await diskSide(session, path), saved: { state: 'missing' } };
        // A file only the site had when it was reviewed, gone since: neither side has it now, which the row says.
        const gone = await fs.lstat(safeJoin(session.dir, path)).then(
          () => false,
          (e: NodeJS.ErrnoException) => e.code === 'ENOENT'
        );
        if (gone) return { ok: true, now: { state: 'missing' }, saved: { state: 'missing' } };
      }
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    return { ok: false, message: 'That file is not part of this saved version’s review.' };
  }, false);
}

/**
 * What a review of a version offers to put back one at a time (#4619), in the order it shows them: the pages and
 * entries of its site `saved` (`docs`, its documents) that differ from the project's now, and its media `files` that
 * would go back.
 */
async function reviewItems(
  session: SavedVersionsHost,
  saved: ProjectState | null,
  docs: Map<string, string>,
  files: ReadonlyArray<{ path: string; replaces: boolean }>
): Promise<VersionRestoreItem[]> {
  const items: VersionRestoreItem[] = [];
  // What the version's own view can show of it (#5897): its pages, and the entries it has a page for.
  let viewable: Set<string> | null = null;
  const view = (state: ProjectState, id: string) => (viewable ??= new Set(savedVersionTargets(state).map((t) => t.id))).has(id);
  // Its documents can't be read (null): only its files, which are read one by one, are offered.
  for (const [p, text] of saved ? docs : []) {
    if (!saved || session.docs.get(p) === text) continue;
    const pageId = p.match(PAGE_DOC)?.[1];
    const at = pageId === undefined ? collectionPathOf(p) : null;
    const target = pageId ?? (at?.entryId !== undefined ? savedEntryTarget(at.collectionId, at.entryId) : null);
    const item =
      pageId !== undefined
        ? pageItem(session, saved, p, pageId)
        : at?.entryId !== undefined
          ? entryItem(session, saved, p, at.collectionId, at.entryId)
          : null;
    if (item && target !== null && view(saved, target)) item.view = target;
    if (item) items.push(item);
  }
  for (const f of files) items.push(await mediaItem(session, f.path, f.replaces));
  const kinds = ['page', 'entry', 'media'];
  return items.sort(
    (a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || a.title.localeCompare(b.title) || a.path.localeCompare(b.path)
  );
}

/**
 * The media files of `v` that could go back one at a time when the whole of it can't (restorePlan refused it): each
 * checked as restorePlan checks it, and one it would refuse for (a folder in its place, a link on the way, a copy that
 * can't be read) left out rather than holding up the rest.
 */
async function filesOnTheirOwn(session: SavedVersionsHost, v: SavedVersion): Promise<Array<{ path: string; replaces: boolean }>> {
  const out: Array<{ path: string; replaces: boolean }> = [];
  for (const [path, h] of Object.entries(v.media)) {
    if (h === null || !heldAsMedia(path) || session.generated.files[path]) continue;
    try {
      const abs = safeJoin(session.dir, path);
      const st = await fs.lstat(abs).catch(() => null);
      if (st && !st.isFile()) continue;
      if (st && sha(await fs.readFile(abs)) === h) continue;
      if (await linkOnTheWay(session.dir, path)) continue;
      await session.versions.readFile(v, path, h);
      out.push({ path, replaces: !!st });
    } catch {
      // Left out: restoring it on its own would be refused just the same.
    }
  }
  return out;
}

/** A page of saved version state `saved` at document `path` as an item its review offers to put back (#4619), or null. */
function pageItem(session: SavedVersionsHost, saved: ProjectState, path: string, pageId: string): VersionRestoreItem | null {
  const page = Object.hasOwn(saved.pages, pageId) ? saved.pages[pageId] : undefined;
  if (!page) return null;
  const now = Object.hasOwn(session.state.pages, pageId) ? session.state.pages[pageId] : undefined;
  // Only its translation review differs (records of its other versions now, which a restore keeps): nothing to put back.
  if (now && reviewOnlyChange(now, page)) return null;
  const text = session.docs.get(path);
  const title = page.title?.trim() || 'Untitled page';
  const titleNow = now?.title?.trim();
  return {
    kind: 'page',
    path,
    title,
    ...(titleNow && titleNow !== title ? { titleNow } : {}),
    detail: page.route,
    status: now ? 'changed' : 'back',
    current: text === undefined ? null : sha(text),
    // A page is its layout as well as its words.
    design: true
  };
}

/** An entry of saved version state `saved` at document `path` as an item its review offers to put back (#4619), or null. */
function entryItem(
  session: SavedVersionsHost,
  saved: ProjectState,
  path: string,
  collectionId: string,
  entryId: string
): VersionRestoreItem | null {
  const was = Object.hasOwn(saved.collections, collectionId) ? saved.collections[collectionId] : undefined;
  const entry = was && Object.hasOwn(was.entries, entryId) ? was.entries[entryId] : undefined;
  if (!was || !entry) return null;
  const col = Object.hasOwn(session.state.collections, collectionId) ? session.state.collections[collectionId] : undefined;
  const now = col && Object.hasOwn(col.entries, entryId) ? col.entries[entryId] : undefined;
  const text = session.docs.get(path);
  const name = (col ?? was).settings.name?.trim() || collectionId;
  const title = entry.title?.trim() || 'Untitled entry';
  const titleNow = now?.title?.trim();
  return {
    kind: 'entry',
    path,
    title,
    ...(titleNow && titleNow !== title ? { titleNow } : {}),
    detail: name,
    status: now ? 'changed' : 'back',
    current: text === undefined ? null : sha(text),
    ...(entryProblem(col, name) ? { problem: entryProblem(col, name)! } : {}),
    design: entryDesign(now, entry)
  };
}

/** Why an entry can't go back into collection `col` (named `name`) on its own, or null. */
function entryProblem(col: ProjectState['collections'][string] | undefined, name: string): string | null {
  if (!col) return `Its collection, “${name}”, is no longer in the site. Restore the whole version to bring it back.`;
  if (isSyncedCollection(col.settings))
    return `“${name}” is synced from an external source, so its entries are read-only here. Change them in the source.`;
  return null;
}

/** Putting `entry` back in place of `now` changes more than its content: where it was imported from is the site's setup (#2403). */
const entryDesign = (now: EntryDoc | undefined, entry: EntryDoc) => !sameValue(now?.imported, entry.imported);

/** A media file a restore of the version would put back (restorePlan's `files`) as an item its review offers (#4619). */
async function mediaItem(session: SavedVersionsHost, path: string, replaces: boolean): Promise<VersionRestoreItem> {
  const slash = path.lastIndexOf('/');
  return {
    kind: 'media',
    path,
    title: fileName(path),
    detail: slash > 0 ? path.slice(0, slash) : '',
    status: replaces ? 'changed' : 'back',
    current: replaces ? await currentHash(session, path) : null,
    design: mediaDesignProblem(session.state, path) !== null
  };
}

/**
 * Why putting the version's bytes at media file `path` (in place of the file there, or where there is none) changes
 * the site's design, or null when it changes only content: as Content mode (#2403) has a picture replaced
 * (asset.replace), for every library image the file is part of. A file of a font, a document or no library item at
 * all is the design's.
 */
function mediaDesignProblem(state: ProjectState, path: string): string | null {
  const owners = Object.entries(state.assets.assets).filter(
    ([, a]) => a && (a.file === path || a.variants?.some((x) => x.file === path) || a.edit?.source?.file === path)
  );
  const design = `Putting back ${fileName(path)} changes the site’s design.`;
  if (!owners.length) return design;
  for (const [assetId] of owners)
    if (
      contentModeRefusal({ ...state, manifest: { ...state.manifest, editingMode: 'content' } }, [
        { type: 'asset.replace', assetId, withAssetId: assetId }
      ])
    )
      return design;
  return null;
}

/**
 * Put back one page, collection entry or media file of saved version `id` on its own (#4619), as its review at
 * `expectedRevision` saw it (`target`), leaving the rest of the site as it is. A page or entry is saved as one ordinary
 * History step that Undo takes back; a media file is written in place, after the file there now is kept in a saved
 * version of its own (Undo changes documents only). Anything at the target other than what the review saw, or a
 * project changed since, is `stale`: nothing is restored, and the review is worked out again.
 */
export function restoreVersionItem(
  session: SavedVersionsHost,
  id: string,
  expectedRevision: number,
  target: VersionItemTarget
): Promise<RestoreVersionItemResult> {
  return session.serialize(async () => {
    const why = await session.versionsBlocked();
    if (why) return { ok: false, message: why };
    const v = session.versions.versions.find((x) => x.id === id);
    if (!v) return { ok: false, message: 'That saved version is no longer there.' };
    if (expectedRevision !== session.revision) return ITEM_STALE;
    if (ownerMoved(session, target.designOwner)) return { ok: false, stale: true, message: RESTORE_OWNER_MOVED };
    const page = target.path.match(PAGE_DOC)?.[1];
    const entry = collectionPathOf(target.path);
    if (page !== undefined || entry?.entryId !== undefined) return restoreDocItem(session, v, target);
    return restoreMediaItem(session, v, target);
  });
}

const ITEM_STALE: RestoreVersionItemResult = {
  ok: false,
  stale: true,
  message: 'That changed since this version was reviewed. Check the review again before restoring it.'
};

/** restoreVersionItem for a page or entry: the version's document in place of the project's, as one History step. */
async function restoreDocItem(session: SavedVersionsHost, v: SavedVersion, target: VersionItemTarget): Promise<RestoreVersionItemResult> {
  const refuse = (message: string): RestoreVersionItemResult => ({ ok: false, message });
  const text = session.docs.get(target.path);
  if ((text === undefined ? null : sha(text)) !== target.current) return ITEM_STALE;
  const read = await savedSite(session, v, 'restored');
  if (!read.ok) return refuse(read.message);
  const saved = read.state;
  const state = session.state;
  const pageId = target.path.match(PAGE_DOC)?.[1];
  let next: ProjectState;
  let name: string;
  let content = false;
  if (pageId !== undefined) {
    const page = Object.hasOwn(saved.pages, pageId) ? saved.pages[pageId] : undefined;
    if (!page) return refuse(`“${v.name}” has no such page to restore.`);
    name = page.title?.trim() || 'Untitled page';
    // A page is its layout as well as its words, which Content mode (#2403) never brings back.
    if (contentModeOn(state)) return refuse(`Restoring “${name}” brings back its design too. ${CONTENT_MODE_UNLOCK}`);
    const was = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
    // What its other versions in other languages are waiting on is about them as they are now: the page keeps its
    // records, and they are worked out again from what the restore changes, as after an edit of it.
    const doc: PageDoc = { ...page };
    if (was?.translationReview) doc.translationReview = was.translationReview;
    else delete doc.translationReview;
    if (was && sameValue(was, doc)) return { ok: true, unchanged: true, revision: session.revision };
    next = { ...state, pages: { ...state.pages, [pageId]: doc } };
    placePage(next, pageId, doc, was);
    // Two versions of one page in the same language can't be told apart, which an edit is refused for too.
    const group = translationGroup(doc);
    const clash = group && !translationClash(state, group) ? translationClash(next, group) : null;
    if (clash) return refuse(`“${name}” can’t be restored on its own: ${translationClashMessage(clash)}`);
    settleTranslationReview(state, next);
  } else {
    const { collectionId, entryId } = collectionPathOf(target.path)!;
    const was = Object.hasOwn(saved.collections, collectionId) ? saved.collections[collectionId] : undefined;
    const entry = was && Object.hasOwn(was.entries, entryId!) ? was.entries[entryId!] : undefined;
    if (!was || !entry) return refuse(`“${v.name}” has no such entry to restore.`);
    name = entry.title?.trim() || 'Untitled entry';
    const col = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
    const problem = entryProblem(col, (col ?? was).settings.name?.trim() || collectionId);
    if (problem || !col) return refuse(`“${name}” can’t be restored on its own. ${problem}`);
    const now = Object.hasOwn(col.entries, entryId!) ? col.entries[entryId!] : undefined;
    if (contentModeOn(state)) {
      if (entryDesign(now, entry))
        return refuse(`Restoring “${name}” changes where it was imported from, which is part of the site’s setup. ${CONTENT_MODE_UNLOCK}`);
      // A post's words and pictures, published or not: content, which Content mode lets through and Undo takes back in it.
      content = true;
    }
    // Its collection is local now (detached from its source since): nothing says the entry came from one, as detaching
    // leaves its entries.
    const restored: EntryDoc = { ...entry };
    delete restored.source;
    if (now && sameValue(now, restored)) return { ok: true, unchanged: true, revision: session.revision };
    // Gone since: listed again last, as a new entry is, when the collection keeps an order of its own.
    const order = col.settings.entryOrder;
    const settings =
      !now && Array.isArray(order) && !order.includes(entryId!) ? { ...col.settings, entryOrder: [...order, entryId!] } : col.settings;
    next = {
      ...state,
      collections: { ...state.collections, [collectionId]: { settings, entries: { ...col.entries, [entryId!]: restored } } }
    };
  }
  // A post crediting an author the directory no longer has, or a version in a language another of its translations
  // has taken since: refused, as an edit is.
  const unnamed = newAuthorReferencesProblem(state, next);
  if (unnamed) return refuse(`“${name}” can’t be restored on its own: ${unnamed}`);
  const clashes = collectionTranslationClashes(next);
  if (clashes.length) {
    const had = new Set(collectionTranslationClashes(state).map((c) => c.key));
    const added = clashes.find((c) => !had.has(c.key));
    if (added) return refuse(`“${name}” can’t be restored on its own: ${collectionClashMessage(added.clash)}`);
  }
  // What it brings back must still make sense with everything changed since: a component or image it uses may be gone,
  // its address taken by another page, a grouping it is filed under removed. Refused for that as an edit is.
  const introduced = introducedDiagnostics(session.savingProblems(state), session.savingProblems(next));
  if (introduced.length) return refuse(`“${name}” can’t be restored on its own: ${refusalText(next, introduced)}`);
  // Those checks read the project as loaded. A document changed on disk and not loaded yet (this one, even to just
  // what the restore writes, or one they read) makes them stale: the review is worked out again once it has loaded.
  const unloaded = await session.unloadedEdit(new Set());
  if (unloaded)
    return { ...ITEM_STALE, message: `${unloaded} changed outside the app, so nothing was restored. Try again once it has loaded.` };
  let ev: SessionEvent;
  try {
    ev = await session.persist(next, {
      label: `Restore “${shortName(name)}” from “${shortName(v.name)}”`,
      source: 'user',
      // Until it is written, so an edit made outside the app meanwhile still holds it up.
      wholeProject: true,
      ...(content ? { contentMode: true } : {})
    });
  } catch (e) {
    // Changed on disk and not loaded yet, with nothing written: the review is worked out again once it has been.
    if (e instanceof DiskConflictError && !session.unsettled) return { ...ITEM_STALE, message: session.diskConflict(e).message };
    throw e;
  }
  return { ok: true, revision: session.revision, entryId: ev.entryId };
}

/**
 * restoreVersionItem for a media file: the version's bytes written at its path. One there now, the author agreed to
 * replace (`target.replace`), is kept first in a saved version of its own, which can put it back.
 */
async function restoreMediaItem(session: SavedVersionsHost, v: SavedVersion, target: VersionItemTarget): Promise<RestoreVersionItemResult> {
  const refuse = (message: string): RestoreVersionItemResult => ({ ok: false, message });
  const { path } = target;
  const file = fileName(path);
  if (!Object.hasOwn(v.media, path)) return refuse(`“${v.name}” doesn’t hold ${path}.`);
  const h = v.media[path];
  if (h === null) return refuse(`${file} was missing from the project folder when “${v.name}” was saved, so it can’t be restored from it.`);
  if (!heldAsMedia(path) || session.generated.files[path] || session.generated.pending?.[path])
    return refuse(`SiteOrigin Studio writes ${path} itself, so it isn’t restored from a version.`);
  let abs: string;
  try {
    abs = safeJoin(session.dir, path);
  } catch (e) {
    // Out of the project (a link on the way that leads out of it now): the review offered none such.
    return { ...ITEM_STALE, message: `${path} can’t be put back: ${(e as Error).message}` };
  }
  // Never through a link inside the project, which could lead into its own `.git` or `.siteorigin`. The review offered
  // none reached so: one there now is a change since.
  if (await linkOnTheWay(session.dir, path))
    return { ...ITEM_STALE, message: `${path} is reached through a link now, so it can’t be put back.` };
  const hashNow = () => fs.readFile(abs).then(sha, (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  let before: string | null;
  try {
    const st = await fs.lstat(abs).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
    if (st && !st.isFile()) return { ...ITEM_STALE, message: `${path} is not a file now, so it can’t be put back.` };
    before = st ? await hashNow() : null;
  } catch (e) {
    return refuse(`${path} could not be read, so nothing was restored: ${(e as Error).message}`);
  }
  if (before !== target.current) return ITEM_STALE;
  if (before === h) return { ok: true, unchanged: true, revision: session.revision };
  if (before && !target.replace)
    return refuse(`${file} in the project folder is different now. Nothing was restored: confirm replacing it first.`);
  if (contentModeOn(session.state)) {
    const design = mediaDesignProblem(session.state, path);
    if (design) return refuse(`${design} ${CONTENT_MODE_UNLOCK}`);
  }
  let bytes: Buffer;
  try {
    bytes = await session.versions.readFile(v, path, h);
  } catch (e) {
    return refuse((e as Error).message);
  }
  let backup: SavedVersion | undefined;
  if (before) {
    // The file there now is kept with the site as it is, so the way back outlasts this review.
    const unloaded = await session.unloadedEdit(new Set());
    if (unloaded) return refuse(`${unloaded} changed outside the app. Try again in a moment.`);
    let kept: SavedVersion;
    try {
      kept = await session.captureAuto(`Before restoring “${shortName(file)}”`, { also: [path] });
    } catch (e) {
      return refuse(`${file} could not be saved first, so nothing was restored. ${(e as Error).message}`);
    }
    // Changed while it was being kept (and maybe back since): the copy kept isn't what would be replaced.
    if (kept.media[path] !== before)
      return { ...ITEM_STALE, message: `${path} changed while it was being saved, so nothing was restored.` };
    try {
      backup = await session.listAuto(kept);
    } catch (e) {
      return refuse(`${file} could not be saved first, so nothing was restored. ${(e as Error).message}`);
    }
  }
  const way = backup ? { backup: { id: backup.id, name: backup.name } } : {};
  // Only while the file is still what was looked at, as close to the write as can be.
  const still = async () => (await hashNow()) === before && !(await linkOnTheWay(session.dir, path));
  let wrote = false;
  let unsure: string | undefined;
  try {
    await session.publishing(async () => {
      if (!(await session.stillOwner())) throw new RestoreStopped(session.readOnly?.reason ?? LOCK_UNCHECKED);
      try {
        wrote = await atomicWrite(abs, bytes, { beforeReplace: still, retryCheck: still });
      } catch (e) {
        // In place, though the disk couldn't confirm it is stored: restored all the same, and said so.
        if (!(e instanceof WriteNotDurable)) throw e;
        wrote = true;
        unsure = e.message;
      }
      if (!wrote) return;
      session.landing?.add(path);
      await session.refreshAssetFiles().catch(() => false);
    });
  } catch (e) {
    if (e instanceof RestoreStopped) return { ...refuse(e.message), ...way };
    if (e instanceof RenameConflict) return { ...ITEM_STALE, message: e.message, ...way };
    return { ...refuse(`${file} could not be restored: ${(e as Error).message}`), ...way };
  }
  if (!wrote) return { ...ITEM_STALE, message: `${path} changed while it was being restored, so nothing was restored.`, ...way };
  try {
    session.emit('changed', {
      revision: session.revision,
      changedDocs: [],
      changedFiles: [path],
      label: `Restore ${file} from “${shortName(v.name)}”`,
      source: 'user'
    } satisfies SessionEvent);
  } catch {
    /* restored all the same */
  }
  return { ok: true, revision: session.revision, ...way, ...(unsure ? { message: unsure } : {}) };
}

/**
 * The documents a restore keeps as the project has them now, whichever version it restores (restorePlan): the brief,
 * the record of what was published, and the manifest (its identity, named as the site it holds), so a version's match
 * never turns on them.
 */
const KEPT_BY_RESTORE = new Set([BRIEF_FILE, PUBLISHED_FILE, MANIFEST_FILE]);

/**
 * The saved versions the site matches as it is now (#4216): those whose review would find nothing to restore and no
 * other file of theirs differing, so the list can say which one the site is. Changes nothing. Worked out from what the
 * list records rather than by reading each version: the documents by their hashes (`hashes` keeps each one's for the
 * text it was worked out from, across calls), then, only for a version holding the same documents, the media a restore
 * would put back, by the hashes of the files now, and for a version in Git the other files of the site. Null once
 * `stop` says the answer is no longer wanted.
 */
export async function matchingVersions(
  session: SavedVersionsHost,
  hashes: Map<string, { text: string; hash: string }>,
  stop: () => boolean
): Promise<string[] | null> {
  // Worked out between commands, never holding one up: after the save under way, and only kept when no command ran
  // meanwhile (a restore half done), which the caller tells from the site having changed since (VersionMatch).
  const settled = () => session.serialize(async () => undefined, false);
  await settled();
  if (stop()) return null;
  const found = await matchingNow(session, hashes, stop);
  await settled();
  return stop() ? null : found;
}

async function matchingNow(
  session: SavedVersionsHost,
  hashes: Map<string, { text: string; hash: string }>,
  stop: () => boolean
): Promise<string[] | null> {
  const store = session.versions;
  if (store.problem) return [];
  // A restore names the manifest as the site it holds is named: one named otherwise now is a change to every version.
  if (session.state.manifest.name !== session.state.site.name) return [];
  const docs = session.docs;
  const now = new Map<string, string>();
  for (const [path, text] of docs) {
    if (KEPT_BY_RESTORE.has(path)) continue;
    let known = hashes.get(path);
    if (known?.text !== text) hashes.set(path, (known = { text, hash: sha(text) }));
    now.set(path, known.hash);
  }
  for (const path of hashes.keys()) if (!docs.has(path)) hashes.delete(path);
  const sameDocs = (v: SavedVersion) => {
    let n = 0;
    for (const [path, h] of Object.entries(v.docs)) {
      if (KEPT_BY_RESTORE.has(path)) continue;
      if (now.get(path) !== h) return false;
      n++;
    }
    return n === now.size;
  };
  const candidates = store.versions.filter((v) => !isOtherFormat(v.schemaVersion) && sameDocs(v));
  // Each file is hashed once however many versions name it: null when it is not a regular file of the project's own.
  const files = new Map<string, Promise<string | null>>();
  const fileHash = (path: string) => {
    let found = files.get(path);
    if (!found) files.set(path, (found = currentHash(session, path)));
    return found;
  };
  // Versions in Git holding the same tree, and naming the same documents and media (which the comparison leaves to the
  // review of each), differ from the folder in the same files: they are looked at once for them all.
  const others = new Map<string, Promise<boolean>>();
  const othersDiffer = (v: SavedVersion & { git: NonNullable<SavedVersion['git']> }) => {
    const key = JSON.stringify([v.git.tree, Object.keys(v.docs).sort(), Object.keys(v.media).sort()]);
    let found = others.get(key);
    if (!found)
      others.set(
        key,
        (found = session.otherFiles(v, docs, false).then(
          (paths) => paths.length > 0,
          () => true
        ))
      );
    return found;
  };
  const out: string[] = [];
  for (const v of [...candidates].reverse()) {
    if (stop()) return null;
    let same = true;
    // As restorePlan finds the files to put back: a file the version held as missing is never one of them.
    for (const [path, h] of Object.entries(v.media)) {
      if (h === null || !heldAsMedia(path) || session.generated.files[path]) continue;
      if ((await fileHash(path)) !== h) {
        same = false;
        break;
      }
    }
    if (!same || stop()) continue;
    // A version in Git holds the whole site: a hand-written file differing from its own is a difference too (#1396).
    if (v.git && (await othersDiffer({ ...v, git: v.git }))) continue;
    out.push(v.id);
  }
  return stop() ? null : out;
}

/** The SHA-256 of the project's file at `path` now, or null when it is not a regular file there (missing, a link, unreadable). */
async function currentHash(session: SavedVersionsHost, path: string): Promise<string | null> {
  let abs: string;
  try {
    abs = safeJoin(session.dir, path);
  } catch {
    return null;
  }
  const at = Date.now();
  const st = await fs.lstat(abs, { bigint: true }).catch(() => null);
  if (!st?.isFile()) return null;
  const known = session.versionHashes.get(abs, stampOf(st));
  if (known) return known;
  const read = await hashFileAt(abs, countMediaRead);
  if (typeof read !== 'object') return null;
  // Kept, as a version's save keeps it, only when what was read is the file that was looked at and had settled.
  if (read.stamp === stampOf(st) && statTrusted(st, at, session.settleMs)) session.versionHashes.keepSettled(abs, read.stamp, read.hash);
  return read.hash;
}

/**
 * Restore saved version `id`, as reviewed at `expectedRevision` with `reviewed` files to put back. Whatever each of
 * those files holds now is copied aside first, and the work the restore replaces is saved as a version of its own
 * (holding those files too), unless one already holds exactly that, so the way back outlasts the undo history. Then
 * the files are put back and the documents saved as one ordinary step that Undo takes back. Undo changes documents
 * only: a file put back over another stays (the version saved first has the other), and one put back where none was
 * is never removed, so every step history keeps still finds the files it names. If anything fails before the
 * documents' save is journaled, the files go back to what they held; a stop part way is reported on reopening.
 */
export function restoreVersion(
  session: SavedVersionsHost,
  id: string,
  expectedRevision: number,
  reviewed?: RestoreReviewed
): Promise<RestoreVersionResult> {
  return session.serialize(async () => {
    const why = (await session.versionsBlocked()) ?? (await session.pendingVersionBlocks());
    if (why) return { ok: false, message: why };
    if (ownerMoved(session, reviewed?.designOwner)) return { ok: false, stale: true, message: RESTORE_OWNER_MOVED };
    if (!reviewed) return session.restoreNow(id, expectedRevision);
    const { designOwner: _named, ...files } = reviewed;
    return session.restoreNow(id, expectedRevision, files);
  });
}

/**
 * Restore saved version `id` for the AI request `runId`, once the author confirmed its review in the chat (#1947):
 * the same restore as History's, with its version of the work it replaces and its Undo step, recorded as the
 * author's. As with stepHistoryForRun, the run lets go of the project for it, so it must have changed nothing, and the
 * project must be where the run started and the review was worked out. A restore that changed nothing (refused, or
 * nothing to change) leaves the run holding the project as it was; once it has, the run holds nothing.
 */
export function restoreVersionForRun(
  session: SavedVersionsHost,
  runId: string,
  id: string,
  expectedRevision: number,
  reviewed: { files: string[]; replaced: string[]; others?: string[] },
  stopped?: () => boolean
): Promise<RestoreVersionResult> {
  return session.serialize(async () => {
    const run = session.activeRun;
    if (!run || run.id !== runId) return { ok: false, message: 'This request no longer holds the project.' };
    if (session.runChanged())
      return {
        ok: false,
        revision: session.revision,
        message:
          'This request has already changed the site, so it cannot also restore a version. Nothing was restored: the author can restore it from History, Versions, once this request finishes.'
      };
    if (session.revision !== run.startRevision || session.revision !== expectedRevision)
      return {
        ok: false,
        stale: true,
        revision: session.revision,
        message:
          'The project changed since this request started, so the review the author confirmed may no longer hold. Nothing was restored: ask them to send the request again.'
      };
    const blocked = await session.writeBlocked();
    const why = (blocked ? (blocked.error?.message ?? LOCK_UNCHECKED) : session.versions.problem) ?? (await session.pendingVersionBlocks());
    if (why) return { ok: false, message: why };
    if (stopped?.()) return { ok: false, message: 'Canceled' };
    // Unchanged since its checkpoint, the run's project is the author's as it was: letting go of it restores nothing.
    // Its marker goes first, before anything of the restore is written, so reopening never takes a file the restore
    // wrote for one the run meant to write (a save of the run's that never landed can leave such a marker).
    const at = session.revision;
    try {
      await removeDurable(session.local('sessions', 'active-run.json'));
    } catch (e) {
      return { ok: false, message: `Nothing was restored: ${(e as Error).message}` };
    }
    session.activeRun = null;
    let r: RestoreVersionResult;
    try {
      // The author's step, asked for in the run's conversation: that branch's head moves with it (#5168).
      r = await session.restoreNow(id, expectedRevision, reviewed, stopped, true, run.conversationId);
    } catch (e) {
      // Saved, and something after the save failed (a listener): the restore landed, and is reported as it stands, with
      // the History step it made when that is the newest.
      if (session.revision !== at && !session.unsettled) {
        const name = session.versions.versions.find((x) => x.id === id)?.name;
        const step = session.history.entries[session.history.cursor - 1];
        return {
          ok: true,
          revision: session.revision,
          ...(step && name !== undefined && step.label === `Restore “${name}”` ? { entryId: step.id } : {})
        };
      }
      if (session.revision === at && !session.unsettled) session.activeRun = run;
      throw e;
    }
    // Nothing written (refused before it began, stopped, or put back as it was): the run holds the project again,
    // unchanged, and a change it goes on to make writes its marker anew. Otherwise the restore is the author's step.
    if ((!r.ok || r.unchanged) && session.revision === at && !session.unsettled) session.activeRun = run;
    return r;
  });
}

/** restoreVersion's work, run inside serialize once nothing stops a restore. */
/**
 * `forRun`: an AI request restoring it for the author, which never changes what the author locked (#2404). `branch`:
 * the conversation whose branch the restore belongs to (CommitOptions.branch), when not the one open.
 */
export async function restoreNow(
  session: SavedVersionsHost,
  id: string,
  expectedRevision: number,
  reviewed?: { files: string[]; replaced: string[]; others?: string[] },
  stopped?: () => boolean,
  forRun = false,
  branch?: string | null
): Promise<RestoreVersionResult> {
  // A saved version holds the site's design as it was: Content mode (#2403) never puts that back.
  if (contentModeOn(session.state))
    return { ok: false, message: `Restoring a saved version brings back its design too. ${CONTENT_MODE_UNLOCK}` };
  {
    const v = session.versions.versions.find((x) => x.id === id);
    if (!v) return { ok: false, message: 'That saved version is no longer there.' };
    const stale = {
      ok: false,
      stale: true,
      message: 'The project changed since this version was reviewed. Review it again before restoring.'
    };
    if (expectedRevision !== session.revision) return stale;
    const plan = await session.restorePlan(v);
    if (!plan.ok) return { ok: false, message: plan.message };
    const lock = forRun ? lockedChange(session.state, plan.state) : null;
    if (lock)
      return {
        ok: false,
        message: `Restoring “${v.name}” would change “${lock.name}”, which the author locked, so nothing was restored. The author can unlock it, or restore the version from History, Versions.`
      };
    // A file changed outside the app since the review would be put back without the author having been told.
    const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    if (
      reviewed &&
      (!same(
        reviewed.files,
        plan.files.map((f) => f.path)
      ) ||
        !same(
          reviewed.replaced,
          plan.files.filter((f) => f.replaces).map((f) => f.path)
        ))
    )
      return stale;
    // So would one of the other files a restore doesn't copy, come to differ or stopped differing since (#1396): a
    // route written by hand where the version's page goes, say.
    if (reviewed?.others && !same(reviewed.others, plan.others)) return stale;
    const docsChange = plan.docs.size !== session.docs.size || [...plan.docs].some(([p, c]) => session.docs.get(p) !== c);
    // What it doesn't copy from the version, as of now (#1396).
    const others = plan.others.length ? { others: plan.others } : {};
    if (!docsChange && !plan.files.length) return { ok: true, unchanged: true, revision: session.revision, ...others };
    // A change made outside the app and not loaded yet would vanish under the restore: it waits for it.
    const unloaded = await session.unloadedEdit(new Set());
    if (unloaded) return { ok: false, message: `${unloaded} changed outside the app. Try again in a moment.` };
    // What each file holds now, by hash, one at a time; whatever would be replaced is copied aside, path and all.
    const aside = `restore-${Date.now()}`;
    const prior = new Map<string, string | null>();
    for (const f of plan.files) {
      const abs = safeJoin(session.dir, f.path);
      let bytes: Buffer | null = null;
      try {
        if (!(await fs.lstat(abs)).isFile()) return { ok: false, message: `${f.path} is not a file, so nothing was restored.` };
        bytes = await fs.readFile(abs);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
          return { ok: false, message: `${f.path} could not be read, so nothing was restored: ${(e as Error).message}` };
      }
      if (!!bytes !== f.replaces) return stale;
      prior.set(f.path, bytes && sha(bytes));
      if (bytes && sha(bytes) !== f.hash) await atomicWrite(session.local('recovery', aside, f.path), bytes);
    }
    // The way back. If it can't be saved nothing is restored; a stop after it leaves one more version.
    const replaced = plan.files.filter((f) => prior.get(f.path)).map((f) => f.path);
    const filled = Object.fromEntries(plan.files.filter((f) => !prior.get(f.path)).map((f) => [f.path, f.hash]));
    let backup: SavedVersion;
    // With Git snapshots on, what the restore leaves is saved after it as a version of its own (#1155): decided once,
    // by the store the way back went to.
    let inGit = false;
    let damaged = false;
    try {
      // With the version history damaged, the way back is saved in the plain store instead: a restore still has one.
      const now = await session.captureVersion(backupName(v.name), { auto: true, also: replaced, filled }).catch((e: unknown) => {
        if (!(e instanceof HistoryDamaged)) return Promise.reject(e);
        damaged = true;
        return session.captureVersion(backupName(v.name), { auto: true, also: replaced, filled, plain: true });
      });
      inGit = !!now.git;
      // A version that already holds exactly this is the way back: in the store the work was just saved to (whose objects
      // that save has checked or written again), and with Git snapshots on, of the whole site, its tree the same.
      const kept = await session.versions.sameAs(now, undefined, true);
      if (kept) backup = kept;
      else {
        if (!(await session.stillOwner())) return { ok: false, message: session.readOnly?.reason ?? LOCK_UNCHECKED };
        backup = await session.versions.add(now);
      }
    } catch (e) {
      return { ok: false, message: `Your current work could not be saved first, so nothing was restored. ${(e as Error).message}` };
    }
    const way = { id: backup.id, name: backup.name };
    session.emit('history');
    // Stopped while the work it replaces was saved: nothing of the restore is written, and that version stays.
    if (stopped?.()) return { ok: false, message: 'Canceled', backup: way };
    const label = `Restore “${v.name}”`;
    const written: Array<{ path: string; hash: string; prior: string | null }> = [];
    let ev: SessionEvent | null = null;
    // The ID of the version recording what the restore leaves, noted with it so a stop is matched with that version.
    const op = inGit ? newVersionId() : undefined;
    const earlier = await session.versions.markRestoring(v.name, way.name, op);
    const clear = async () => {
      if (!earlier) await session.versions.clearRestoring().catch(() => undefined);
    };
    const docsBefore = session.docs;
    try {
      // The version's files and the documents saved with them reach the preview as one update.
      ev = await session.publishing(async () => {
        // Stopped while the way back was noted or the preview held: nothing is written yet, and nothing will be.
        if (stopped?.()) throw new RestoreStopped('Canceled');
        for (const f of plan.files) {
          const before = prior.get(f.path) ?? null;
          if (before === f.hash) continue;
          // A takeover by another app, or a change to the file since it was copied aside, stops the restore.
          if (!(await session.stillOwner())) throw new RestoreStopped(session.readOnly?.reason ?? LOCK_UNCHECKED);
          const abs = safeJoin(session.dir, f.path);
          // Read before the file is checked, so as little time as possible passes between the check and the write.
          const bytes = await session.versions.readFile(v, f.path, f.hash);
          const now = await fs.readFile(abs).then(sha, (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
          if (now !== before || (await linkOnTheWay(session.dir, f.path)))
            throw new RestoreStopped(`${f.path} changed while the version was being restored, so nothing was restored.`);
          // Stopped meanwhile: what was written goes back, and nothing more is.
          if (stopped?.()) throw new RestoreStopped('Canceled');
          // Noted before writing: a write that lands but fails to report so is still undone.
          written.push({ path: f.path, hash: f.hash, prior: before });
          await atomicWrite(abs, bytes);
          session.landing?.add(f.path);
        }
        if (written.length) await session.refreshAssetFiles().catch(() => false);
        if (!(await session.stillOwner())) throw new RestoreStopped(session.readOnly?.reason ?? LOCK_UNCHECKED);
        if (stopped?.()) throw new RestoreStopped('Canceled');
        // Read from the version's files, every document is a new object: those that read the same are the project's
        // own (shareUnchanged), so the editor is sent only the documents the restore changes (#967).
        return docsChange
          ? await session.persist(shareUnchanged(session.state, session.docs, plan.state, plan.docs), {
              label,
              source: 'user',
              restore: true,
              ...(branch !== undefined ? { branch } : {})
            })
          : null;
      });
    } catch (e) {
      // Once the documents are saved (in place, or journaled for reopening to finish), the files stay with them; before
      // that, nothing of the restore is kept.
      const installed = session.docs !== docsBefore;
      const journaled = session.unsettled && existsSync(session.local('journal.json'));
      if (installed && !journaled) await clear();
      if (!installed && !journaled) {
        if (await session.putFilesBack(written, aside)) await clear();
        if (written.length) await session.refreshAssetFiles().catch(() => false);
      }
      // One that leaves the save unsettled is told as any save stopped so is: Retry or reopening finishes it.
      if (e instanceof DiskConflictError)
        return { ok: false, message: session.unsettled ? session.diskConflict(e).message : e.message, backup: way };
      if (e instanceof RestoreStopped) return { ok: false, message: e.message, backup: way };
      throw e;
    }
    if (!ev) {
      // The files are back: a listener that fails to hear of it is no failure of the restore, which has landed.
      try {
        session.emit('changed', {
          revision: session.revision,
          changedDocs: [],
          changedFiles: written.map((w) => w.path),
          label,
          source: 'user'
        } satisfies SessionEvent);
      } catch {
        /* reported as restored all the same */
      }
    }
    let notice: string | undefined;
    if (op) {
      // Everything is back: a stop from here is told as the version of it not saved, not as a restore that may have
      // left something out. The note stays until the version is noted itself, so a stop is never told of by neither.
      if (!earlier) await session.versions.settleRestoring(v.name, way.name, op).catch(() => undefined);
      notice = await session.recordRestore(
        v,
        way,
        op,
        plan.files.map((f) => f.path)
      );
    } else if (damaged) notice = 'The project’s version history is damaged, so the site as restored was not added to it.';
    await clear();
    return {
      ok: true,
      revision: session.revision,
      entryId: ev?.entryId,
      backup: way,
      replaced: written.filter((w) => w.prior).length,
      left: plan.left,
      ...others,
      ...(notice ? { notice } : {})
    };
  }
}

/**
 * Undo a restore's file writes, each only while it still holds what the restore wrote: a file goes back to the copy
 * set aside in recovery/`aside`, and one that was not there is removed again. Says whether every one was settled.
 */
export async function putFilesBack(
  session: SavedVersionsHost,
  written: Array<{ path: string; hash: string; prior: string | null }>,
  aside: string
): Promise<boolean> {
  let clean = true;
  for (const w of [...written].reverse()) {
    try {
      const abs = safeJoin(session.dir, w.path);
      // The copy is read first, so the check below comes as close to the write as it can.
      const copy = w.prior === null ? null : await fs.readFile(session.local('recovery', aside, w.path));
      if (copy && sha(copy) !== w.prior) throw new Error('The copy set aside is damaged.');
      const now = await fs.readFile(abs).then(sha, (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
      // Never written, or changed again since by someone else: either way, not the restore's to touch.
      if (now !== w.hash) continue;
      if (copy) await atomicWrite(abs, copy);
      else await removeDurable(abs);
    } catch {
      clean = false;
    }
  }
  return clean;
}

/**
 * With Git snapshots on, save the site as restoring `v` left it as a version of its own, on top of the history
 * (#1155): a restore goes forward, never back. The whole site is committed on the versions branch's tip, the version
 * noted with the commit the branch moves from (VersionStore.recordPending), and only then the branch moved and the
 * row listed, so a stop anywhere is finished on reopening rather than repeated. The restore itself is done whatever
 * happens here: gives what to tell the author when the version is not, or not yet, saved.
 */
export async function recordRestore(
  session: SavedVersionsHost,
  v: SavedVersion,
  backup: { name: string },
  op: string,
  files: string[]
): Promise<string | undefined> {
  const notSaved = (why: string) => `The site as restored could not be saved as a version of its own. ${why}`;
  const git = versionsGit();
  if (!git) return notSaved('The project’s version history can’t be reached.');
  try {
    // A change made outside the app meanwhile is not the restore's to record: it is loaded as ever, and the version
    // of the restore not saved, rather than either taken for the other.
    const before = await session.unloadedEdit(new Set());
    if (before) return notSaved(`${before} changed outside the app meanwhile.`);
    const row = await session.captureGitVersion(git, restoredName(v.name), { restored: { id: op }, also: files });
    const late = await session.unloadedEdit(new Set());
    if (late) return notSaved(`${late} changed outside the app meanwhile.`);
    if (!(await session.stillOwner())) return notSaved(session.readOnly?.reason ?? LOCK_UNCHECKED);
    const expected = (await git.repository(session.dir).readCommit(row.git!.commit)).parents[0] ?? null;
    const record = { op, version: v.name, backup: backup.name, expected, row };
    await session.versions.writePending(record).catch(async (e: unknown) => {
      // Written whole though its folder could not be flushed: it stands, and is finished like any other.
      const there = await session.versions.readPending().catch(() => null);
      if (!there || typeof there === 'string' || JSON.stringify(there) !== JSON.stringify(record)) throw e;
      await session.versions.flushPending().catch(() => Promise.reject(e));
    });
  } catch (e) {
    // Not noted, or perhaps noted only part way (its folder could not be flushed): nothing is left to finish.
    await session.versions.clearPending().catch(() => undefined);
    return notSaved(e instanceof GitError ? gitSaveProblem(e) : (e as Error).message);
  }
  const r = await session.versions
    .recordPending()
    .catch((e: Error): PendingOutcome => ({ state: 'pending', op, version: v.name, backup: backup.name, reason: e.message }));
  session.emit('history');
  if (r.state === 'pending')
    return `The site as restored is not in Saved versions yet. ${r.reason} It is added the next time the project opens or a version is saved.`;
  if (r.state === 'moved')
    return 'The project’s version history was changed by something else meanwhile, so the site as restored was not added to it.';
  return undefined;
}

/**
 * Finish recording the version a restore left (#1155) before anything else moves the versions branch. Says why no
 * version can be saved to Git now, while that is still to be done.
 */
export async function pendingVersionBlocks(session: SavedVersionsHost): Promise<string | null> {
  const r = await session.versions.recordPending().catch(() => null);
  if (r?.state === 'recorded' && r.op) session.emit('history');
  if (r?.state !== 'pending' && !(r?.state === 'unreadable' && r.retry)) return null;
  const git = versionsGit();
  if (!git || !(await git.enabled())) return null;
  if (r.state === 'unreadable') return 'The version still being saved after a restore could not be read just now. Try again in a moment.';
  return `The site as restoring “${r.version}” left it is not in Saved versions yet. ${r.reason} Try again in a moment.`;
}

/** Give saved version `id` another name. What it holds, and when it was saved, stay as they are. */
export function renameVersion(session: SavedVersionsHost, id: string, name: string): Promise<{ ok: boolean; message?: string }> {
  return session.serialize(async () => {
    const blocked = await session.writeBlocked();
    if (blocked) return { ok: false, message: blocked.error?.message };
    if (session.versions.problem) return { ok: false, message: session.versions.problem };
    const clean = name.replace(/\s+/g, ' ').trim();
    if (!clean) return { ok: false, message: 'Give the version a name.' };
    if (clean.length > VERSION_NAME_MAX) return { ok: false, message: `Use a name of at most ${VERSION_NAME_MAX} characters.` };
    const v = session.versions.versions.find((x) => x.id === id);
    if (!v) return { ok: false, message: 'That saved version is no longer there.' };
    if (v.name === clean) return { ok: true };
    try {
      await session.versions.publish(session.versions.versions.map((x) => (x.id === id ? { ...x, name: clean } : x)));
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    session.emit('history');
    return { ok: true };
  });
}

/** Pin saved version `id`, which protects it from being deleted (#2405), or unpin it. */
export function pinVersion(session: SavedVersionsHost, id: string, pinned: boolean): Promise<{ ok: boolean; message?: string }> {
  return session.serialize(async () => {
    const blocked = await session.writeBlocked();
    if (blocked) return { ok: false, message: blocked.error?.message };
    if (session.versions.problem) return { ok: false, message: session.versions.problem };
    const v = session.versions.versions.find((x) => x.id === id);
    if (!v) return { ok: false, message: 'That saved version is no longer there.' };
    if (!!v.pinned === pinned) return { ok: true };
    try {
      await session.versions.publish(
        session.versions.versions.map((x) => {
          if (x.id !== id) return x;
          const { pinned: _pinned, ...rest } = x;
          return pinned ? { ...rest, pinned: true } : rest;
        })
      );
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    session.emit('history');
    return { ok: true };
  });
}

/** Delete saved version `id`, and what no other version holds. A pinned one is refused. */
export function deleteVersion(session: SavedVersionsHost, id: string): Promise<{ ok: boolean; message?: string; freed?: number }> {
  return session.serialize(async () => {
    const blocked = await session.writeBlocked();
    if (blocked) return { ok: false, message: blocked.error?.message };
    if (session.versions.problem) return { ok: false, message: session.versions.problem };
    const left = session.versions.versions.filter((v) => v.id !== id);
    if (left.length === session.versions.versions.length) return { ok: true, freed: 0 };
    if (session.versions.versions.some((v) => v.id === id && v.pinned))
      return { ok: false, message: 'That version is pinned. Unpin it before deleting it.' };
    try {
      await session.versions.forgetPending(id);
      await session.versions.publish(left);
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    const freed = await session.versions.collect().catch(() => 0);
    session.emit('history');
    return { ok: true, freed };
  });
}

/**
 * The first of `paths` (the brief, the to-do list) whose file differs on disk from the loaded project (changed, added or removed outside the
 * app, or no longer readable), or null.
 */
export async function unloadedNotes(session: SavedVersionsHost, paths: readonly string[]): Promise<string | null> {
  for (const path of paths) {
    const held = session.docs.get(path);
    try {
      const disk = await session.diskContent(path);
      if (held === undefined ? disk !== null : !sameContent(path, disk, held)) return path;
    } catch {
      return path;
    }
  }
  return null;
}

/** A canonical document, other than `skip`, that differs on disk from the loaded project, or a page file it lacks. */
export async function unloadedEdit(session: SavedVersionsHost, given: Set<string>): Promise<string | null> {
  // A cloud drive's conflict copy listed in Project health (#3836) is no document of the project, whatever it is named.
  const copied = (path: string) => session.cloudCopies.some((c) => path === c.path || path.startsWith(`${c.path}/`));
  const skip = { has: (path: string) => given.has(path) || copied(path) };
  for (const [path, cur] of session.docs) if (!skip.has(path) && !sameContent(path, await session.diskContent(path), cur)) return path;
  // A brief written outside the app while the project had none.
  if (!session.docs.has(BRIEF_FILE) && !skip.has(BRIEF_FILE) && existsSync(join(session.dir, BRIEF_FILE))) return BRIEF_FILE;
  // Or a to-do list.
  if (!session.docs.has(TASKS_FILE) && !skip.has(TASKS_FILE) && existsSync(join(session.dir, TASKS_FILE))) return TASKS_FILE;
  // Or a handover note.
  if (!session.docs.has(HANDOVER_FILE) && !skip.has(HANDOVER_FILE) && existsSync(join(session.dir, HANDOVER_FILE))) return HANDOVER_FILE;
  if (!session.docs.has(PUBLISHED_FILE) && !skip.has(PUBLISHED_FILE) && existsSync(join(session.dir, PUBLISHED_FILE)))
    return PUBLISHED_FILE;
  // Or an author directory.
  if (!session.docs.has(AUTHORS_FILE) && !skip.has(AUTHORS_FILE) && existsSync(join(session.dir, AUTHORS_FILE))) return AUTHORS_FILE;
  // Or a WordPress migration record.
  if (
    !session.docs.has(WORDPRESS_MIGRATION_FILE) &&
    !skip.has(WORDPRESS_MIGRATION_FILE) &&
    existsSync(join(session.dir, WORDPRESS_MIGRATION_FILE))
  )
    return WORDPRESS_MIGRATION_FILE;
  for (const f of await fs.readdir(join(session.dir, DOC_DIR, 'pages')).catch(() => [] as string[])) {
    const path = `${DOC_DIR}/pages/${f}`;
    if (isCanonicalPath(path) && !session.docs.has(path) && !skip.has(path)) return path;
  }
  // A component added outside the app (a folder left by an interrupted delete has no definition, and is no edit).
  for (const d of await fs.readdir(join(session.dir, DOC_DIR, 'components')).catch(() => [] as string[])) {
    const path = `${DOC_DIR}/components/${d}/component.json`;
    if (isCanonicalPath(path) && !session.docs.has(path) && !skip.has(path) && existsSync(join(session.dir, path))) return path;
  }
  // A collection or an entry added outside the app.
  for (const c of await fs.readdir(join(session.dir, DOC_DIR, 'collections')).catch(() => [] as string[])) {
    const paths = [`${DOC_DIR}/collections/${c}/collection.json`];
    for (const f of await fs.readdir(join(session.dir, DOC_DIR, 'collections', c, 'entries')).catch(() => [] as string[]))
      paths.push(`${DOC_DIR}/collections/${c}/entries/${f}`);
    for (const path of paths)
      if (isCanonicalPath(path) && !session.docs.has(path) && !skip.has(path) && existsSync(join(session.dir, path))) return path;
  }
  // A source added outside the app.
  for (const d of await fs.readdir(join(session.dir, DOC_DIR, 'sources')).catch(() => [] as string[])) {
    // Its converter only while its settings name one: a module beside settings that do not is no part of the project.
    const declared = Object.hasOwn(session.state.sources ?? {}, d) && session.state.sources![d].converter !== undefined;
    for (const path of [`${DOC_DIR}/sources/${d}/source.json`, ...(declared ? [`${DOC_DIR}/sources/${d}/converter.mjs`] : [])])
      if (isCanonicalPath(path) && !session.docs.has(path) && !skip.has(path) && existsSync(join(session.dir, path))) return path;
  }
  return null;
}

/**
 * Whether the document at `path`, `cur` now, is the one a step left (`hash`) as History sees it: for the manifest,
 * whatever the fields saved outside History (OUTSIDE_HISTORY) say.
 */
export async function sameInHistory(
  session: SavedVersionsHost,
  path: string,
  cur: string | undefined,
  hash: string | null
): Promise<boolean> {
  if (path !== MANIFEST_FILE || cur === undefined || hash === null) return false;
  try {
    return sameDocument(historyManifest(cur), historyManifest(await session.getBlob(hash)));
  } catch {
    return false;
  }
}

/** A document a step puts back, `text`: the manifest keeps the fields saved outside History as they are now. */
export function inHistoryNow(session: SavedVersionsHost, path: string, text: string): string {
  if (path !== MANIFEST_FILE) return text;
  try {
    return manifestKeeping(text, session.state.manifest);
  } catch {
    return text;
  }
}

/**
 * Move history to `to`, an undo position: restore the documents of every entry between it and the current one, as
 * one change however many entries that is. Each entry's documents must still be as it left them (once the entries
 * nearer the present are taken back, or the ones before it redone), or nothing changes. Only where it arrives is
 * checked as a whole project, since nothing in between is ever saved.
 */
/** How far a move through History (travel) of presses sent together got (#5305). */
export interface TravelReach {
  /** It got as far as writing, or may have: one refused, or failed, before that changed nothing at all. */
  write: boolean;
  /**
   * Several steps in one move: the change's own update tells the editor all of it, so History's is not sent again after
   * it (a switch between conversations' designs, which says more once it is saved, is never one of several).
   */
  several?: boolean;
}

/**
 * `checkpointRun`: the active run taking this step for the author (stepHistoryForRun), which goes on from where it leaves.
 * `reach` hears whether it got as far as writing.
 */
export async function travel(session: SavedVersionsHost, to: number, checkpointRun?: string, reach?: TravelReach): Promise<ApplyResult> {
  const h = session.history;
  const direction = to < h.cursor ? 'undo' : 'redo';
  // In the order they are taken back or put back.
  const steps = direction === 'undo' ? h.entries.slice(to, h.cursor).reverse() : h.entries.slice(h.cursor, to);
  const expect = direction === 'undo' ? 'after' : 'before';
  const target = direction === 'undo' ? 'before' : 'after';
  const what = steps.length === 1 ? `"${steps[0].label}"` : `${steps.length} changes`;
  // Content mode (#2403) moves only through steps made in it: one from before may be the design it protects.
  const designStep = contentModeOn(session.state) ? steps.find((e) => !e.contentMode) : undefined;
  if (designStep)
    return {
      ok: false,
      revision: session.revision,
      error: {
        code: 'SCOPE_MISMATCH',
        message: `Cannot ${direction} "${designStep.label}": it was made before Content mode was turned on. ${CONTENT_MODE_UNLOCK}`,
        recoverable: true
      }
    };
  // Build the target state from documents, an entry at a time.
  const docs = new Map(session.docs);
  for (const entry of steps) {
    for (const [path, d] of Object.entries(entry.docs)) {
      const cur = docs.get(path);
      const curHash = cur === undefined ? null : sha(cur);
      if (curHash !== d[expect] && !(await session.sameInHistory(path, cur, d[expect])))
        return {
          ok: false,
          revision: session.revision,
          error: {
            code: 'CONFLICT',
            message: `Cannot ${direction} "${entry.label}" because ${session.docName(path)} has changed since.`,
            recoverable: false
          }
        };
    }
    for (const [path, d] of Object.entries(entry.docs)) {
      const blob = d[target];
      if (blob === null) docs.delete(path);
      else docs.set(path, session.inHistoryNow(path, await session.getBlob(blob)));
    }
  }
  // The project files AI steps wrote besides their documents (#1974), from where the steps start to where they end.
  const moves = new Map<string, { from: string | null; to: string | null }>();
  for (const entry of steps)
    for (const [path, f] of Object.entries(entry.files ?? {})) {
      const at = moves.get(path);
      if (!isRunFile(path) || (at && at.to !== f[expect]))
        return {
          ok: false,
          revision: session.revision,
          error: {
            code: 'CONFLICT',
            message: `Cannot ${direction} "${entry.label}" because ${path} has changed since.`,
            recoverable: false
          }
        };
      moves.set(path, { from: at ? at.from : f[expect], to: f[target] });
    }
  // Each holds where the steps start, or nothing moves: one changed since is the author's. They move in the same
  // journaled change as the documents and undo position (Journal.runFiles), so a crash never separates them.
  const fileMoves: NonNullable<PersistOptions['runFiles']> = [];
  for (const [path, m] of moves) {
    let disk: string | null;
    try {
      disk = await readRunFile(session.dir, path);
    } catch (e) {
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'CONFLICT', message: `Cannot ${direction} ${what}: ${(e as Error).message}`, recoverable: false }
      };
    }
    // Held where the steps start even when they end where they began: otherwise the steps are not what is there.
    if (runFileHash(disk) !== m.from)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'CONFLICT', message: `Cannot ${direction} ${what} because ${path} has changed since.`, recoverable: false }
      };
    if (m.from !== m.to) fileMoves.push({ path, from: m.from, to: m.to, text: m.to === null ? null : await session.getBlob(m.to) });
  }
  // An endpoint brought back may not share its route with one made since (in the other language, or a group).
  const leaving = new Set(fileMoves.filter((f) => f.to === null).map((f) => f.path));
  for (const f of fileMoves.filter((m) => m.from === null && m.to !== null && isApiEndpointFile(m.path))) {
    const same = await session.routeTaken(f.path, leaving);
    if (same)
      return {
        ok: false,
        revision: session.revision,
        error: {
          code: 'CONFLICT',
          message: `Cannot ${direction} ${what}: ${same} ${same.includes(' ') ? 'may answer' : 'answers'} at ${endpointRoute(f.path)} now, where ${f.path} would.`,
          recoverable: false
        }
      };
  }
  // The variable names first, so declarations that read names kept as the author left them stay with them.
  fileMoves.sort((a, b) => (a.path === ENV_NAMES_FILE ? -1 : b.path === ENV_NAMES_FILE ? 1 : 0));
  // An entry is kept only with its collection: a restore that would leave one without it (its collection deleted
  // outside the app since) cannot be saved.
  // Nor beside another entry with its ID (one added to another collection outside the app since).
  const restored = collectionsFromDocs([...docs].filter(([p]) => collectionPathOf(p)).map(([p, c]) => [p, JSON.parse(c)]));
  const unsaveable = restored.orphans.length
    ? `${restored.orphans[0]} would have no collection`
    : restored.duplicates.length
      ? `${restored.duplicates[0]} would share its entry ID with another entry`
      : null;
  if (unsaveable)
    return {
      ok: false,
      revision: session.revision,
      error: { code: 'CONFLICT', message: `Cannot ${direction} ${what}: ${unsaveable}.`, recoverable: false }
    };
  // The documents it does not change are the very objects the project holds (shareUnchanged).
  const next = shareUnchanged(session.state, session.docs, docsToState(docs, session.state), docs);
  // Several steps that leave every document as it is (a title changed and changed back) would save none, and so move
  // no conversation's branch where each step would (#5305): presses sent together take one at a time instead.
  if (reach?.several && sameDocs(stateToDocs(next), session.docs))
    return {
      ok: false,
      revision: session.revision,
      error: { code: 'CONFLICT', message: `Cannot ${direction} ${what} together: they change nothing between them.`, recoverable: true }
    };
  // A request's step never changes what the author locked (#2404): that Undo or Redo is the author's to take.
  const lock = checkpointRun ? lockedChange(session.state, next) : null;
  if (lock)
    return {
      ok: false,
      revision: session.revision,
      error: {
        code: 'SCOPE_MISMATCH',
        message: `That ${direction === 'undo' ? 'Undo' : 'Redo'} would change “${lock.name}”, which the author locked, so only the author can take it: from the toolbar or History.`,
        recoverable: false
      }
    };
  // History restores only its own documents, and another may have changed outside the app since (a page now on
  // a route this restores, an old address kept there): never save a project that could not be opened again.
  const fatal = (s: ProjectState) => session.coreOf(s).core.filter((d) => d.severity === 'error' && FATAL_CODES.has(d.code));
  const already = new Set(fatal(session.state).map((d) => d.message));
  const broken = fatal(next).find((d) => !already.has(d.message));
  if (broken)
    return {
      ok: false,
      revision: session.revision,
      error: { code: 'CONFLICT', message: `Cannot ${direction} ${what}: ${broken.message}`, recoverable: false }
    };
  // Nor one that rewrites a synced collection's entries (an edit made before it was synced, say), as no change may,
  // except a collection only restores of saved versions on the way change (#1474): a restore may rewrite its entries,
  // so taking one back, or putting it back again, may too. Nor one that takes away what such an entry needs, or
  // leaves a collection synced from a source that is gone.
  // A collection left out must still hold only entries its source wrote: one synced since from another, say.
  const byRestore = restoredOnly(steps);
  const synced =
    syncedEntryChange(session.state, next, byRestore) ??
    foreignSyncedEntry(next, byRestore) ??
    strandedSyncedEntry(session.state, next) ??
    syncedDependencyLoss(session.state, next) ??
    sourceIntegrityChange(session.state, next);
  if (synced)
    return {
      ok: false,
      revision: session.revision,
      error: { code: 'CONFLICT', message: `Cannot ${direction} ${what}: it ${synced}`, recoverable: false }
    };
  // Nor one that leaves a post or a collection naming an author the directory no longer has (#4327): a credit written
  // into a post's file outside the app since, say, to an author this takes away.
  const unnamed = newAuthorReferencesProblem(session.state, next);
  if (unnamed)
    return {
      ok: false,
      revision: session.revision,
      error: { code: 'CONFLICT', message: `Cannot ${direction} ${what}: ${unnamed}`, recoverable: false }
    };
  // Nor one that takes away a component an API endpoint left in place may import for its server (#4549): one made
  // since, by hand or in a later turn.
  const taken = Object.keys(session.state.components).filter((id) => !next.components[id]);
  if (taken.length) {
    const moved = new Map(fileMoves.filter((f) => isApiEndpointFile(f.path)).map((f) => [f.path, f.text]));
    const named = await endpointNaming(
      session.dir,
      taken.map((id) => defFile(session.state.components[id])),
      moved
    );
    if (named) {
      const id = taken.find((g) => defFile(session.state.components[g]) === named.path)!;
      return {
        ok: false,
        revision: session.revision,
        error: {
          code: 'CONFLICT',
          message: `Cannot ${direction} ${what}: ${endpointUse(named.file, session.state.components[id].name)}, which it takes away.`,
          recoverable: false
        }
      };
    }
  }
  const pin = themePinProblem(next);
  if (pin)
    return {
      ok: false,
      revision: session.revision,
      error: { code: 'CONFLICT', message: `Cannot ${direction} ${what}: ${pin}`, recoverable: false }
    };
  // That check sees the project as loaded. An edit made outside the app that has not been loaded yet would slip
  // past it, so the restore waits for it. Saving checks the documents it writes itself, as it writes them: only
  // those are left out here, not every one an entry on the way touched (one changed and changed back is not saved).
  const writes = new Set([...session.docs.keys(), ...docs.keys()].filter((p) => session.docs.get(p) !== docs.get(p)));
  const unloaded = await session.unloadedEdit(writes);
  if (unloaded)
    return {
      ok: false,
      revision: session.revision,
      error: {
        code: 'CONFLICT',
        message: `Cannot ${direction} ${what} yet: ${session.docName(unloaded)} changed outside the app. Try again in a moment.`,
        recoverable: true
      }
    };
  let changed: string[];
  // The pinned notes AI steps on the way changed (#2000) follow them, recorded with the move and made once it is kept.
  const notes = steps.flatMap((e) => notesOf(e, direction === 'undo' ? 'back' : 'forward'));
  // A step that put a conversation's design on the site (#5170) makes the site the design of the one it replaced when
  // taken back, and its own again when put back: the move saves as that conversation's (its head is where it arrives,
  // as it left it), and so do the author's changes after it; one no longer listed leaves the site's saves with none.
  const crossed = steps.length === 1 ? steps[0].switched : undefined;
  // Put back, a switch gives the site to the conversation that held it as it was taken back, when that one took it as it
  // was after the switch (HistoryEntry.switched.back) and is still the project's, a branch of its own yet or not: the
  // steps it made after the switch, put back after it, stay its own.
  const backTo =
    crossed && direction === 'redo' && crossed.back && (await session.conversationKept(crossed.back)) ? crossed.back : undefined;
  const arrives = crossed ? (direction === 'undo' ? crossed.from : (backTo ?? crossed.to)) : undefined;
  const owner =
    arrives === undefined
      ? undefined
      : arrives !== null && (session.history.branches?.[arrives] || arrives === session.branchOwner || arrives === backTo)
        ? arrives
        : null;
  // A variation kept while the site held another design (#5176) may have moved that conversation's head on from the
  // design this step gives back (HistoryEntry.switched.kept): taken across, the step would put the older design on the
  // site as its own, and its head back. Unless its head is that design again.
  if (crossed && owner && crossed.kept?.includes(owner) && !(await session.headIsDesign(owner, docs)))
    return {
      ok: false,
      revision: session.revision,
      error: {
        code: 'CONFLICT',
        message: `Cannot ${direction} ${what}: that conversation’s design has changed since (a variation of it was kept). Open the conversation to put its design on the site.`,
        recoverable: false
      }
    };
  const handsOver = owner !== undefined && owner !== session.branchOwner;
  // Put on the site with no conversation known to have it (#5406): a design no conversation was known to have as the
  // switch left it (HistoryEntry.switched.fromUnknown), or one whose conversation was deleted since, a fork's maybe.
  // Told as such, never as the main design.
  const unknownArrives = owner === null && (arrives !== null || (direction === 'undo' && crossed?.from === null && !!crossed.fromUnknown));
  // Only through one conversation's changes at a time, a switch between two on its own, and never from under a request.
  const made = new Set(steps.flatMap((e) => (e.branch ? [e.branch] : [])));
  const mixed = mixedSteps(steps);
  // Any other step is the conversation's that made it: its branch goes with the site from the design it held, as one
  // that took the site as it was (a fork, a new conversation) holds it. With none holding it, the site's saves are no
  // branch's, Undo and Redo among them.
  const follows = !crossed && made.size === 1 && session.branchOwner !== null ? [...made][0] : undefined;
  if (mixed)
    return {
      ok: false,
      revision: session.revision,
      error: {
        code: 'CONFLICT',
        message: `Cannot ${direction} ${what}: they were made in more than one conversation. ${direction === 'undo' ? 'Undo' : 'Redo'} them one at a time.`,
        recoverable: false
      }
    };
  if (crossed && (checkpointRun || session.activeRun))
    return {
      ok: false,
      revision: session.revision,
      error: {
        code: 'CONFLICT',
        message: `Cannot ${direction} ${what} while the AI is working: it would put another conversation’s design on the site.`,
        recoverable: true
      }
    };
  // Taken back, a switch is put back for the conversation holding the site now, unless the site isn't known to be its
  // design: recorded on the step (HistoryEntry.switched.back), with the move.
  const holder = session.branchOwner;
  const back =
    crossed && direction === 'undo' ? { entry: steps[0].id, id: holder !== null && !session.ownerUnknown ? holder : undefined } : undefined;
  const before = session.docs;
  if (reach) reach.write = true;
  try {
    // The cursor moves in the same journaled change as the documents and files, so a crash never separates them.
    changed = (
      await session.persist(next, {
        label: `${direction === 'undo' ? 'Undo' : 'Redo'} ${steps.length === 1 ? steps[0].label : what}`,
        history: false,
        cursor: to,
        source: 'user',
        notesPending: notes,
        ...(checkpointRun ? { checkpointRun } : {}),
        ...(crossed ? { designMoves: true as const } : {}),
        ...(crossed && owner === null ? { arrivesUnknown: unknownArrives } : {}),
        ...(fileMoves.length ? { runFiles: fileMoves } : {}),
        ...(owner !== undefined ? { branch: owner } : {}),
        ...(owner ? { holder: owner } : {}),
        ...(follows ? { follows } : {}),
        ...(back ? { switchedBack: back } : {})
      })
    ).changedDocs;
  } catch (e) {
    // Its documents in (a listener threw), or to be put in on Retry, or not: as a checkout leaves it (checkoutBranch).
    if (crossed && (session.docs !== before || session.unsettled)) {
      if (session.docs === before) session.stopMidSwitch(handsOver ? owner! : session.branchOwner, docs, before, unknownArrives);
      else {
        session.checkouts++;
        if (handsOver) [session.branchOwner, session.branchWanted, session.ownerUnknown] = [owner, owner, unknownArrives];
        else if (owner === null) [session.branchOwner, session.ownerUnknown] = [null, unknownArrives];
        session.emit('site-conversation', owner);
      }
    }
    // Whoever's it is now, no owner is still on its way (#5406).
    session.arrivingOwner = null;
    session.arrivingUnknown = null;
    if (e instanceof DiskConflictError) {
      // Refused before the save did anything (a document on disk is neither what the project holds nor what this
      // leaves there): presses sent together may take fewer steps instead.
      if (reach && !crossed && e.untouched && !session.unsettled) reach.write = false;
      return { ok: false, revision: session.revision, error: session.diskConflict(e) };
    }
    throw e;
  }
  // Another conversation's design is on the site, whoever's it is: a request sent before it does not start on it.
  if (crossed) session.checkouts++;
  // Handed to no conversation across a switch (#5406): the design it puts back was none known to have, maybe a fork's
  // whose chat couldn't be read, so it is never taken for the main design.
  if (handsOver) [session.branchOwner, session.branchWanted, session.ownerUnknown] = [owner, owner, unknownArrives];
  // Handed to no one, as no one held it: whether anyone is known to have it is the step's (#5406).
  // Set as an owner of no one, which settles a reopened project's too: unsettled, the answer would not be told.
  else if (crossed && owner === null) [session.branchOwner, session.ownerUnknown] = [null, unknownArrives];
  // Not handed over (the site stays with the conversation holding it): no owner is still on its way (#5406).
  session.arrivingOwner = null;
  session.arrivingUnknown = null;
  // The editor's chat follows: it opens the conversation whose design the step put on the site, or one of none (#5397).
  if (crossed) session.emit('site-conversation', owner);
  session.emitNotes(notes);
  const moved = fileMoves.filter((f) => f.moved).map((f) => f.path);
  // One saved outside the app in the moment before it moved is the author's: left, and said.
  const kept = fileMoves.filter((f) => !f.moved).map((f) => f.path);
  if (moved.length) session.emit('run-files', moved);
  if (!reach?.several) session.emit('history');
  // What it changed and the step it took, so the editor can say so when that is not on the page it shows (#903).
  return {
    ok: true,
    revision: session.revision,
    changed,
    ...(steps.length === 1 ? { label: steps[0].label } : {}),
    ...(kept.length ? { kept } : {})
  };
}

/**
 * What History showed for a press that waited behind another (#4058): the revision and the entry next to take, and how
 * many presses made the same way in a row were sent together (#5305), one when absent.
 */
export interface StepExpectation {
  revision: number;
  entryId: string;
  count?: number;
}

/**
 * A step sent with what History showed (`expected`, #4058) goes only while the project stands at that revision with
 * that entry next to take: otherwise it is refused, changing nothing.
 */
function historyMoved(
  session: SavedVersionsHost,
  entry: HistoryEntry | undefined,
  expected: StepExpectation | undefined
): ApplyResult | null {
  if (!expected || (session.revision === expected.revision && entry?.id === expected.entryId)) return null;
  return {
    ok: false,
    revision: session.revision,
    error: { code: 'STALE_REVISION', message: 'Nothing was changed: History moved on since that was pressed.', recoverable: true }
  };
}

/**
 * Undo the latest applied History step. A live-session guest's step (#2192) is taken back only when the author
 * confirmed that very step as it stands (`confirmedGuest`: its id and revision, as History showed it): a guest's
 * change saved after the author pressed Undo, or one that grew since they confirmed, is refused, changing nothing,
 * so Undo never takes back someone else's change unasked. A confirmed Undo takes back the step it names or nothing:
 * any change saved on top of it meanwhile (the author's own, or one from outside the app) is refused too, never
 * undone in its place. `undone` hears of a guest's step once it is taken back. `expected`: see historyMoved.
 */
export function undo(
  session: SavedVersionsHost,
  confirmedGuest?: { entryId: string; revision: number },
  undone?: (entry: { label: string; guestName: string; guestGrant?: string }) => void,
  expected?: StepExpectation
): Promise<ApplyResult> {
  return session.serialize(async () => {
    if (session.activeRun)
      return { ok: false, revision: session.revision, error: { code: 'BUSY', message: 'Stop the AI before undoing.', recoverable: true } };
    const blocked = await session.writeBlocked();
    if (blocked) return blocked;
    const entry = session.history.entries[session.history.cursor - 1];
    const moved = historyMoved(session, entry, expected);
    if (moved) return moved;
    if (!entry)
      return { ok: false, revision: session.revision, error: { code: 'INVALID_ARGUMENT', message: 'Nothing to undo.', recoverable: true } };
    const guestName = entry.guestName;
    const asConfirmed = confirmedGuest?.entryId === entry.id && confirmedGuest.revision === entry.revision;
    if (guestName && !asConfirmed)
      return {
        ok: false,
        revision: session.revision,
        error: {
          code: 'STALE_REVISION',
          message: `Nothing was undone: the latest change, “${entry.label}”, is a guest’s. Undo again to review it.`,
          recoverable: true
        }
      };
    if (confirmedGuest && !asConfirmed)
      return {
        ok: false,
        revision: session.revision,
        error: {
          code: 'STALE_REVISION',
          message: `Nothing was undone: “${entry.label}” was saved after you chose to undo the guest’s change. Undo again to review it.`,
          recoverable: true
        }
      };
    // Presses sent together never start at a guest's step, which is asked about first, nor take one after it. A guest's
    // step the author confirmed goes alone.
    if (expected?.count !== undefined && !confirmedGuest) return stepsTogether(session, 'undo', expected.count);
    const r = await session.travel(session.history.cursor - 1);
    if (r.ok && guestName) undone?.({ label: entry.label, guestName, ...(entry.guestGrant ? { guestGrant: entry.guestGrant } : {}) });
    return r;
  });
}

/** Redo the next History step. `expected`: see historyMoved. */
export function redo(session: SavedVersionsHost, expected?: StepExpectation): Promise<ApplyResult> {
  return session.serialize(async () => {
    if (session.activeRun)
      return { ok: false, revision: session.revision, error: { code: 'BUSY', message: 'Stop the AI before redoing.', recoverable: true } };
    const blocked = await session.writeBlocked();
    if (blocked) return blocked;
    const entry = session.history.entries[session.history.cursor];
    const moved = historyMoved(session, entry, expected);
    if (moved) return moved;
    if (!entry)
      return { ok: false, revision: session.revision, error: { code: 'INVALID_ARGUMENT', message: 'Nothing to redo.', recoverable: true } };
    if (expected?.count !== undefined) return stepsTogether(session, 'redo', expected.count);
    return session.travel(session.history.cursor + 1);
  });
}

/**
 * Presses of Undo or Redo made the same way in a row, sent together (#5305): up to `count` steps from where History
 * stands, taken in one change, as far as separate presses would each take one and land just where they would. A run
 * stops before a step that goes alone or asks first: a live-session guest's step on Undo (#2192), one Content mode
 * keeps (#2403), a switch between conversations' designs (#5170), and an AI step that moved the site's API endpoint
 * files (#1974), whose routes are checked against the files each step leaves. It moves through one conversation's
 * steps, or the steps of none, at a time, that conversation's branch moving with them as one step at a time moves it:
 * a branch follows the site only from the design its head holds (followBranch), so while its head holds another
 * design one step goes, and so it does when the steps leave every document as it was, which saves nothing and so moves
 * no branch where each step would (travel refuses those). A run refused, or failing, before the save did anything (a
 * page changed outside the app since, say) takes one step instead, so a press still lands as far as it would on its
 * own and the press that can't go is refused as it would be. The reply says how many steps were taken (`historySteps`); the editor sends the
 * presses not taken again. Called inside the session's queue, with the next step checked already.
 */
async function stepsTogether(session: SavedVersionsHost, direction: 'undo' | 'redo', count: number): Promise<ApplyResult> {
  const h = session.history;
  // In the order they are taken back or put back.
  const ahead = direction === 'undo' ? h.entries.slice(0, h.cursor).reverse() : h.entries.slice(h.cursor);
  const first = ahead[0];
  const content = contentModeOn(session.state);
  const alone = (e: HistoryEntry) => !!e.switched || !!(e.files && Object.keys(e.files).length) || (content && !e.contentMode);
  let n = 1;
  if (!alone(first))
    while (n < Math.min(count, ahead.length)) {
      const e = ahead[n];
      if (alone(e) || e.branch !== first.branch || (direction === 'undo' && e.guestName)) break;
      n++;
    }
  if (n > 1 && first.branch !== undefined && !(await session.headIsDesign(first.branch, session.docs))) n = 1;
  const delta = direction === 'undo' ? -1 : 1;
  if (n > 1) {
    const reach: TravelReach = { write: false, several: true };
    let jump: ApplyResult | null = null;
    try {
      jump = await session.travel(h.cursor + delta * n, undefined, reach);
    } catch (e) {
      if (reach.write) throw e;
    }
    if (jump && (jump.ok || reach.write)) return jump.ok ? { ...jump, historySteps: n } : jump;
  }
  const r = await session.travel(session.history.cursor + delta);
  return r.ok ? { ...r, historySteps: 1 } : r;
}

/** Whether two sets of documents hold the same documents, each with the same text (as a save compares them). */
function sameDocs(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [path, text] of a) if (b.get(path) !== text) return false;
  return true;
}

/**
 * Step History to an entry chosen in it, however far back or ahead, in one change: `undo` undoes that entry and
 * every applied one after it, `redo` redoes every undone entry up to and including it. What is undone can still be
 * redone until a new change is made. An entry that has gone, or already stands where it was asked to go (History
 * moved after it was shown), is refused, changing nothing, so this never goes somewhere other than where it names;
 * so is any step once History is not as it was shown (`expected`): the project has moved on from its revision, or the
 * step would no longer take `count` changes (an AI turn recorded since, at the revision of its last change).
 */
export function stepTo(
  session: SavedVersionsHost,
  entryId: string,
  direction: 'undo' | 'redo',
  expected: { revision?: number; count?: number } = {}
): Promise<ApplyResult> {
  return session.serialize(async () => {
    if (session.activeRun)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'BUSY', message: `Stop the AI before ${direction === 'undo' ? 'undoing' : 'redoing'}.`, recoverable: true }
      };
    const blocked = await session.writeBlocked();
    if (blocked) return blocked;
    // Chosen from History as it stood at `expectedRevision`: a change made since (one folded into the same entry,
    // say) would make the step take back more, or other, than the row said.
    const stale = {
      ok: false,
      revision: session.revision,
      error: { code: 'STALE_REVISION', message: 'History changed. Choose the change again.', recoverable: true }
    } satisfies ApplyResult;
    if (expected.revision !== undefined && expected.revision !== session.revision) return stale;
    const h = session.history;
    const at = h.entries.findIndex((e) => e.id === entryId);
    const entry = h.entries[at];
    if (!entry)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'CONFLICT', message: 'That change is no longer in History.', recoverable: false }
      };
    if (direction === 'undo' && at >= h.cursor)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'CONFLICT', message: `“${entry.label}” was already undone.`, recoverable: false }
      };
    if (direction === 'redo' && at < h.cursor)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'CONFLICT', message: `“${entry.label}” was already redone.`, recoverable: false }
      };
    const to = direction === 'undo' ? at : at + 1;
    if (expected.count !== undefined && expected.count !== Math.abs(h.cursor - to)) return stale;
    return session.travel(to);
  });
}

/** Why an AI turn made in a conversation that doesn't hold the site now is not undone on its own (#5170). */
export const OTHER_CONVERSATION_TURN = 'This turn was made in another conversation. Open it to undo the turn.';

/**
 * Whether History can't step through `steps` in one go (#5170): they were made in more than one conversation, or take a
 * switch between two with other steps.
 */
function mixedSteps(steps: readonly HistoryEntry[]): boolean {
  const made = new Set(steps.flatMap((e) => (e.branch ? [e.branch] : [])));
  return made.size > 1 || (steps.length > 1 && steps.some((e) => e.switched));
}

/** Undo a specific history group only when it is the latest applied group. */
export function undoGroup(session: SavedVersionsHost, runId: string): Promise<ApplyResult> {
  return session.serialize(async () => {
    if (session.activeRun)
      return { ok: false, revision: session.revision, error: { code: 'BUSY', message: 'Stop the AI before undoing.', recoverable: true } };
    const blocked = await session.writeBlocked();
    if (blocked) return blocked;
    const latest = session.history.entries[session.history.cursor - 1];
    if (!latest || latest.runId !== runId)
      return {
        ok: false,
        revision: session.revision,
        error: {
          code: 'CONFLICT',
          message: 'Later changes were made after this AI turn. Undo those first from the history.',
          recoverable: false
        }
      };
    if (latest.branch && latest.branch !== session.branchOwner)
      return { ok: false, revision: session.revision, error: { code: 'CONFLICT', message: OTHER_CONVERSATION_TURN, recoverable: true } };
    return session.travel(session.history.cursor - 1);
  });
}

/**
 * Undo or redo `steps` History entries for the AI run `runId`, which the author asked to do (#1405): the same step the
 * toolbar's Undo or Redo takes, recorded as the author's, never as an AI change. The run must have changed nothing,
 * and the project must be at the revision the run started from: an edit of the author's saved while it waited moves
 * what "the latest change" is, and the step is refused. One step per run. The run holds the project throughout and
 * goes on from where the step leaves it (#2012): its checkpoint moves there, so what it changes next is its own
 * History entry after the step, and stopping it takes back only that, never the step.
 */
export function stepHistoryForRun(session: SavedVersionsHost, runId: string, direction: 'undo' | 'redo', steps = 1): Promise<ApplyResult> {
  return session.serialize(async () => {
    const run = session.activeRun;
    const refuse = (code: ToolErrorCode, message: string, recoverable = false): ApplyResult => ({
      ok: false,
      revision: session.revision,
      error: { code, message, recoverable }
    });
    if (!run || run.id !== runId) return refuse('CONFLICT', 'This request no longer holds the project.');
    if (run.stepped)
      return refuse(
        'CONFLICT',
        `This request already stepped History once, so it cannot also ${direction}. The author can ${direction} from the toolbar once it finishes.`
      );
    if (session.runChanged())
      return refuse(
        'CONFLICT',
        `This request has already changed the site, so it cannot also ${direction}. The author can ${direction} from the toolbar once it finishes.`
      );
    if (session.revision !== run.startRevision)
      return refuse(
        'STALE_REVISION',
        `The author saved changes while this request ran, so its ${direction} might take back other changes than they meant. Nothing was ${direction === 'undo' ? 'undone' : 'redone'}: ask them to send it again.`
      );
    const blocked = await session.writeBlocked();
    if (blocked) return blocked;
    const h = session.history;
    const to = direction === 'undo' ? h.cursor - steps : h.cursor + steps;
    const left = direction === 'undo' ? h.cursor : h.entries.length - h.cursor;
    if (!left) return refuse('INVALID_ARGUMENT', `Nothing to ${direction}.`);
    if (to < 0 || to > h.entries.length)
      return refuse(
        'INVALID_ARGUMENT',
        `Only ${left} ${left === 1 ? 'change' : 'changes'} can be ${direction === 'undo' ? 'undone' : 'redone'}.`,
        true
      );
    // A step that changes the site's API endpoints (#1974) puts server code back or takes it away: the author's to
    // take, from the toolbar or History, never a request's.
    const range = direction === 'undo' ? h.entries.slice(to, h.cursor) : h.entries.slice(h.cursor, to);
    if (range.some((e) => e.files && Object.keys(e.files).length))
      return refuse(
        'SCOPE_MISMATCH',
        `That ${direction === 'undo' ? 'Undo' : 'Redo'} also changes the site's API endpoints, so only the author can take it: from the toolbar or History.`
      );
    // A live-session guest's change (#2192) is taken back only by the author, who is asked first.
    const guest = direction === 'undo' ? range.find((e) => e.guestName) : undefined;
    if (guest)
      return refuse(
        'SCOPE_MISMATCH',
        `That Undo would also take back “${guest.label}”, a live-session guest’s change, so only the author can take it: from the toolbar or History.`
      );
    const label = steps === 1 ? h.entries[direction === 'undo' ? h.cursor - 1 : h.cursor].label : undefined;
    // The run's marker names nothing before the step moves the cursor: the run changed nothing, so its checkpoint and
    // the one the step leaves both restore nothing, and a crash on either side of the step finds no AI work to undo.
    // A version an earlier refused save of the run named is let go with it. Written before anything moves, so a
    // failure here leaves the run holding the project as it was.
    await atomicWrite(session.local('sessions', 'active-run.json'), toJson({ id: run.id, paths: {} } satisfies RunMarker));
    const at = { revision: session.revision, cursor: h.cursor };
    try {
      return await session.travel(to, run.id);
    } catch (e) {
      // Nothing was written: the run holds the project at its checkpoint, as before.
      if (session.revision === at.revision && session.history.cursor === at.cursor && !session.unsettled) throw e;
      // Saved, and something after the save failed (a listener): the step landed with the run's new checkpoint, and
      // is reported as it stands. A save that did not finish is reopening's to settle, and is no success.
      if (session.history.cursor !== to || session.unsettled) throw e;
      return { ok: true, revision: session.revision, ...(label ? { label } : {}) };
    }
  });
}

/**
 * Undo one history entry, for an Undo offered beside the change it made. The newest entry is undone like Undo.
 * An older one is undone on its own only when it removed one section or element from a page and nothing since
 * stands in the way: that subtree is put back where it was, as a new change, and every later edit stays. Anything
 * else is refused, changing nothing, so this never undoes a different change from the one it names.
 */
export function undoEntry(session: SavedVersionsHost, entryId: string): Promise<ApplyResult> {
  return session.serialize(async () => {
    if (session.activeRun)
      return { ok: false, revision: session.revision, error: { code: 'BUSY', message: 'Stop the AI before undoing.', recoverable: true } };
    const blocked = await session.writeBlocked();
    if (blocked) return blocked;
    const h = session.history;
    const at = h.entries.findIndex((e) => e.id === entryId);
    const entry = h.entries[at];
    if (!entry)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'CONFLICT', message: 'That change is no longer in History.', recoverable: false }
      };
    if (at >= h.cursor)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'CONFLICT', message: `“${entry.label}” was already undone.`, recoverable: false }
      };
    if (at === h.cursor - 1) return session.travel(at);
    return session.restoreOnItsOwn(entry, at);
  });
}

/** Put back what an older, still applied history entry removed from a page, keeping every later change (see undoEntry). */
export async function restoreOnItsOwn(session: SavedVersionsHost, entry: HistoryEntry, at: number): Promise<ApplyResult> {
  // Content mode (#2403) puts back only what was removed in it, as Undo does (travel).
  if (contentModeOn(session.state) && !entry.contentMode)
    return {
      ok: false,
      revision: session.revision,
      error: {
        code: 'SCOPE_MISMATCH',
        message: `Cannot undo “${entry.label}”: it was made before Content mode was turned on. ${CONTENT_MODE_UNLOCK}`,
        recoverable: true
      }
    };
  const refuse = (why?: string): ApplyResult => ({
    ok: false,
    revision: session.revision,
    error: {
      code: 'CONFLICT',
      message: `Other changes came after “${entry.label}”${why ? `, so it can’t be undone on its own. ${why}` : '.'} Open History to undo it.`,
      recoverable: false
    }
  });
  // A step that also changed the site's API endpoints (#1974) is taken back whole, from History.
  if (entry.files && Object.keys(entry.files).length) return refuse('It also changed the site’s API endpoints.');
  const versions = new Map<string, PageDoc | null>();
  const read = async (hash: string) => {
    if (!versions.has(hash))
      versions.set(
        hash,
        await session.getBlob(hash).then(
          (t) => JSON.parse(t) as PageDoc,
          () => null
        )
      );
    return versions.get(hash)!;
  };
  // Besides its page, the step may have written the page's versions in other languages, whose translation review
  // alone the removal moved (#2127): those are not what it changed.
  const all = Object.keys(entry.docs);
  const paths: string[] = [];
  for (const p of all) {
    const e = entry.docs[p];
    if (all.length > 1 && PAGE_DOC.test(p) && e.before && e.after && reviewOnlyChange(await read(e.before), await read(e.after))) continue;
    paths.push(p);
  }
  const path = paths[0];
  const pageId = path?.match(PAGE_DOC)?.[1];
  const d = entry.docs[path];
  if (paths.length !== 1 || !pageId || !d.before || !d.after) return refuse();
  const page = session.state.pages[pageId];
  if (!page) return refuse('Its page has been deleted.');
  const lost = 'History no longer holds the page as it was.';
  const [before, after] = [await read(d.before), await read(d.after)];
  if (!before || !after) return refuse(lost);
  const removal = findRemoval(before, after);
  if (!removal) return refuse();
  // What the page went through since. Once the subtree has been back (put back by an earlier Undo, say, and then
  // deleted again), this removal is no longer the one that took it away.
  for (const e of session.history.entries.slice(at + 1, session.history.cursor)) {
    const later = e.docs[path];
    if (!later) continue;
    if (!later.before || !later.after) return refuse('Its page has been deleted and made again since.');
    for (const v of [await read(later.before), await read(later.after)]) {
      if (!v) return refuse(lost);
      if (Object.hasOwn(v.nodes, removal.rootId))
        return {
          ok: false,
          revision: session.revision,
          error: { code: 'CONFLICT', message: `“${entry.label}” was already undone.`, recoverable: false }
        };
    }
  }
  let put = restoreRemoval(before, removal, page);
  if (!put.ok && put.gap) {
    // Only versions the page really went through count: an undone change shows an order the user took back.
    // A version history can no longer read could have shown another order, so it refuses rather than skips.
    const applied: PageDoc[] = [];
    for (const e of session.history.entries.slice(0, session.history.cursor).reverse())
      for (const hash of [e.docs[path]?.after, e.docs[path]?.before]) {
        if (!hash) continue;
        const v = await read(hash);
        if (!v) return refuse(lost);
        applied.push(v);
      }
    put = restoreRemoval(before, removal, page, applied);
  }
  if (!put.ok) return refuse(put.reason);
  const taken = anchorsInUse(session.state, { kind: 'page', id: pageId });
  const clash = removal.ids.map((id) => before.nodes[id].anchor).find((a) => a && taken.has(a));
  if (clash) return refuse(`Something else on the page now uses its anchor “#${clash}”.`);
  // The translation review the removal moved on its own page goes back too, where nothing has changed it since
  // (#2127). Its other versions keep what they were flagged for: a later edit of the page may have flagged them too.
  const next: ProjectState = {
    ...session.state,
    pages: {
      ...session.state.pages,
      [pageId]: withReview({ ...page, rootIds: put.tree.rootIds, nodes: put.tree.nodes }, revertedReview(page, before, after))
    }
  };
  // What it brings back must still make sense with everything changed since (a component or image it uses may be
  // gone). Diagnostics are told apart by where they are, as two missing images on one page share a message.
  const known = new Set(session.savingProblems(session.state).map(diagnosticKey));
  const introduced = session.savingProblems(next).filter((x) => !known.has(diagnosticKey(x)));
  if (introduced.length) return refuse(introduced.map((x) => x.message).join(' '));
  let ev: SessionEvent;
  try {
    ev = await session.persist(next, {
      label: `Restore ${displayName(next, put.tree.nodes[put.rootId])}`,
      source: 'user',
      contentMode: !!entry.contentMode
    });
  } catch (e) {
    if (e instanceof DiskConflictError) return { ok: false, revision: session.revision, error: session.diskConflict(e) };
    throw e;
  }
  return { ok: true, revision: session.revision, changed: ev.changedDocs, entryId: ev.entryId };
}

/**
 * The AI turn History holds as step `entryId`, with the components it changed in place (HistoryEntry.components);
 * null when History holds no such AI step (any more).
 */
export function aiTurnComponents(
  session: SavedVersionsHost,
  entryId: string
): { entryId: string; runId: string; components: Array<{ id: string; name: string }> } | null {
  const entry = session.history.entries.find((e) => e.id === entryId);
  if (!entry || entry.source !== 'ai' || !entry.runId) return null;
  return { entryId, runId: entry.runId, components: (entry.components ?? []).map((c) => ({ id: c.id, name: c.name })) };
}

/**
 * What an AI turn's History step changed, the changes applied after it and how each stands with it, and whether the
 * turn can be taken back on its own (issue 164). It never writes.
 */
export function reviewAiEntry(
  session: SavedVersionsHost,
  entryId: string,
  keys?: readonly string[]
): Promise<{ ok: boolean; message?: string; review?: AiTurnReview }> {
  // Queued behind any save, so it reads a settled project and History.
  return session.serialize(async () => {
    const r = await session.aiTurnReview(entryId, keys);
    return 'error' in r ? { ok: false, message: r.error } : { ok: true, review: r.review };
  }, false);
}

/**
 * AI step `entryId`'s changes, one row each (#4549): what changed in each, for its card to show. It never writes, and
 * what it says of a step never changes while History holds it: where each change stands is History's to say.
 */
export function aiTurnChanges(session: SavedVersionsHost, entryId: string): Promise<AiTurnChanges> {
  return session.serialize(async () => {
    const entry = session.history.entries.find((e) => e.id === entryId);
    if (!entry || entry.source !== 'ai' || !entry.runId) return { state: 'gone' as const };
    const versions = await session.stepVersions(entry);
    if (!versions) return { state: 'gone' as const };
    const flagged = versions.filter((v) => reviewOnlyChange(v.before, v.after)).map((v) => v.path);
    const plan = await turnPlan(session, entry, versions, new Set(flagged.length < versions.length ? flagged : []));
    return {
      state: 'found' as const,
      entryId,
      runId: entry.runId,
      // An API endpoint's files, and a component one may import, go back only with the whole turn (#1974), as
      // aiTurnReview says: with Undo, or from History.
      rows: plan.rows.map(({ paths, files, notes, ...row }) =>
        goesWithEndpoints(entry, { ...row, paths, files, notes }) ? { ...row, wholeTurn: true as const } : row
      ),
      ...(entry.files && Object.keys(entry.files).length
        ? {
            wholeOnly:
              'It also changed the site’s API endpoints or the environment variables they read, so all of it goes back only together.'
          }
        : {})
    };
  }, false);
}

/**
 * Record that the author keeps AI step `entryId`'s changes `keys` (#4549), when asked to review them, or with null
 * every one of them not undone (Keep all, however many a turn made), in one write: on the step, in History's file, with
 * no change to the project and no step of its own. Refused, recording nothing, while a request holds the project, for a
 * change that is not one of the step's, or one already undone, and once History has moved from `history` (historyKey),
 * as the card showed it.
 */
export function keepAiItems(
  session: SavedVersionsHost,
  entryId: string,
  asked: readonly string[] | null,
  history?: string
): Promise<{ ok: boolean; message?: string }> {
  return session.serialize(async () => {
    if (session.activeRun) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    if (session.readOnly) return { ok: false, message: session.readOnly.reason };
    const h = session.history;
    if (history !== undefined && history !== historyKey(h))
      return { ok: false, message: 'History changed. Look at the turn again, then keep it.' };
    const at = h.entries.findIndex((e) => e.id === entryId);
    const entry = h.entries[at];
    if (!entry || entry.source !== 'ai' || !entry.runId) return { ok: false, message: 'That change is no longer in History.' };
    if (at >= h.cursor || h.entries.slice(0, h.cursor).some((e) => e.revertsRunId === entry.runId))
      return { ok: false, message: 'Those changes were undone.' };
    const versions = await session.stepVersions(entry);
    if (!versions) return { ok: false, message: 'History no longer holds what this turn changed.' };
    const flagged = versions.filter((v) => reviewOnlyChange(v.before, v.after)).map((v) => v.path);
    const { rows } = await turnPlan(session, entry, versions, new Set(flagged.length < versions.length ? flagged : []));
    const undone = itemsUndone(h, entry.runId);
    const keys = asked ?? rows.filter((r) => !undone.has(r.key)).map((r) => r.key);
    if (keys.some((k) => !rows.some((r) => r.key === k))) return { ok: false, message: 'That change is not one of this turn’s.' };
    if (keys.some((k) => undone.has(k))) return { ok: false, message: 'That change was undone.' };
    // Written again even when nothing is new, so a retry after a write that failed records what it said it would.
    const kept = [...new Set([...(entry.kept ?? []), ...keys])].sort();
    if (session.unsettled || !(await session.stillOwner())) return { ok: false, message: 'The project is busy. Try again in a moment.' };
    await session.installHistory({ ...h, entries: h.entries.map((e) => (e === entry ? { ...e, kept } : e)) });
    session.emit('history');
    return { ok: true };
  });
}

/**
 * Take an AI turn back on its own, as reviewed at `expected.revision` (see reviewAiEntry): each document its step
 * wrote goes back to how the step found it, as one new change that can itself be undone, and every change made
 * after it stays. Refused, changing nothing, when a later change depends on the turn, the result would break
 * something, or the project has changed since the review.
 */
export function revertAiEntry(
  session: SavedVersionsHost,
  entryId: string,
  expected: { revision?: number; history?: string } = {},
  keys?: readonly string[]
): Promise<ApplyResult> {
  return session.serialize(async () => {
    if (session.activeRun)
      return { ok: false, revision: session.revision, error: { code: 'BUSY', message: 'Stop the AI before undoing.', recoverable: true } };
    const blocked = await session.writeBlocked();
    if (blocked) return blocked;
    // Reviewed at this revision and History as it was then: an AI step recorded since, or one let go, changes what
    // the review said would be kept or no longer redoable, even at the same revision.
    if (
      (expected.revision !== undefined && expected.revision !== session.revision) ||
      (expected.history !== undefined && expected.history !== historyKey(session.history))
    )
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'STALE_REVISION', message: 'The project changed. Review the turn again.', recoverable: true }
      };
    const r = await session.aiTurnReview(entryId, keys);
    if ('error' in r) return { ok: false, revision: session.revision, error: { code: 'CONFLICT', message: r.error, recoverable: false } };
    const { review, next, entry, selection } = r;
    // Content mode (#2403) takes back only a turn made in it, as Undo does (travel).
    if (contentModeOn(session.state) && !entry.contentMode)
      return {
        ok: false,
        revision: session.revision,
        error: {
          code: 'SCOPE_MISMATCH',
          message: `Cannot undo “${entry.label}”: it was made before Content mode was turned on. ${CONTENT_MODE_UNLOCK}`,
          recoverable: true
        }
      };
    if (!review.revert.ok || !next)
      return {
        ok: false,
        revision: session.revision,
        error: {
          code: 'CONFLICT',
          message: review.revert.ok ? 'This turn can’t be undone on its own.' : review.revert.reason,
          recoverable: false
        }
      };
    // As in travel: an edit made outside the app that has not been loaded yet would slip past the checks. Taking back
    // some of the turn (#4549) leaves its other documents as they are, so only those it writes are checked as it lands.
    const part = selection && !selection.whole ? selection : null;
    const unloaded = await session.unloadedEdit(new Set(part ? (part.writes ?? []) : Object.keys(entry.docs)));
    if (unloaded)
      return {
        ok: false,
        revision: session.revision,
        error: {
          code: 'CONFLICT',
          message: `Cannot undo “${entry.label}” yet: ${session.docName(unloaded)} changed outside the app. Try again in a moment.`,
          recoverable: true
        }
      };
    // The notes the turn changed (#2000) go back with it, as this new step's own: undoing it makes them again. Taking
    // back some of its changes (#4549) takes them back only when they are one of those.
    const notes = !part || part.rows.some((row) => row.notes) ? notesOf(entry, 'back') : [];
    const turn = entry.label.replace(/^AI(?: \(partial\))?: /, '');
    const label = !part
      ? `Undo AI turn: ${turn}`
      : part.rows.length === 1
        ? `Undo AI change: ${part.rows[0].name}`
        : part.complete
          ? `Undo AI turn: ${turn}`
          : `Undo ${part.rows.length} AI changes: ${turn}`;
    let ev: SessionEvent;
    try {
      // Taking back what the turn's own sync wrote, which taking this back puts back again. A step that takes back some
      // of the turn says which (#4549); the one that leaves nothing of it takes back the turn.
      ev = await session.persist(next, {
        label,
        source: 'user',
        ...(!part || part.complete ? { revertsRunId: entry.runId } : {}),
        ...(part ? { revertsItems: { runId: entry.runId, keys: part.rows.map((row) => row.key) } } : {}),
        contentMode: !!entry.contentMode,
        ...(entry.synced?.length ? { synced: entry.synced } : {}),
        ...(notes.length ? { notes: entry.notes, notesBack: true as const, notesPending: notes } : {})
      });
    } catch (e) {
      if (e instanceof DiskConflictError) return { ok: false, revision: session.revision, error: session.diskConflict(e) };
      throw e;
    }
    session.emitNotes(notes);
    return { ok: true, revision: session.revision, changed: ev.changedDocs, entryId: ev.entryId };
  });
}

/**
 * A step's documents, each version parsed (authored code stays text, and a document that is not JSON is its text);
 * null when History no longer holds one. Absent is only ever a version the step recorded as none.
 */
export async function stepVersions(session: SavedVersionsHost, entry: HistoryEntry): Promise<DocVersions[] | null> {
  const read = async (path: string, hash: string | null) => {
    if (hash === null) return null;
    const text = await session.getBlob(hash);
    if (!path.endsWith('.json')) return text;
    try {
      return (JSON.parse(text) as unknown) ?? text;
    } catch {
      return text;
    }
  };
  try {
    const out: DocVersions[] = [];
    for (const [path, d] of Object.entries(entry.docs))
      out.push({ path, before: await read(path, d.before), after: await read(path, d.after) });
    return out;
  } catch {
    return null;
  }
}

/** A document by what it holds, as the review names it. */
export function docName(session: SavedVersionsHost, path: string): string {
  const page = path.match(PAGE_DOC)?.[1];
  if (page) return session.state.pages[page]?.title || 'a page';
  if (path === `${DOC_DIR}/site.json`) return 'the site settings, header or footer';
  if (path === `${DOC_DIR}/tokens.json` || path === `${DOC_DIR}/theme-lock.json`) return 'the site styles';
  if (path === `${DOC_DIR}/assets.json`) return 'the library';
  if (path === TASKS_FILE) return 'the to-do list';
  if (path === HANDOVER_FILE) return 'the handover note';
  if (path === AUTHORS_FILE) return 'the author directory';
  if (path === WORDPRESS_MIGRATION_FILE) return 'the WordPress migration record';
  const source = sourcePathOf(path) ?? converterPathOf(path);
  if (source !== null) return session.state.sources?.[source]?.name ?? 'an external source';
  const component = Object.values(session.state.components).find((d) => componentDocPath(d.id) === path || d.sourcePath === path);
  return component ? component.name : path;
}

/**
 * The review of AI step `entryId`, and the project with it taken back on its own when that can be done: each of the
 * step's documents as the step found it, every other document as it is now. A later applied step depends on the
 * turn when it changed one of the turn's documents (taking the turn back would take that change with it, or leave it
 * on something the turn made), added a link to a page the turn made (by the page, or typed as the site's own web
 * address), or changed a placement of a component whose design the turn changed. With none depending, the result is
 * still refused when it would break something: a check the project fails that it passes now, a link left to a page
 * that would be gone or no longer published, or code that needs a component the turn added.
 */
export async function aiTurnReview(
  session: SavedVersionsHost,
  entryId: string,
  keys?: readonly string[]
): Promise<{ error: string } | AiTurnReviewed> {
  const h = session.history;
  const at = h.entries.findIndex((e) => e.id === entryId);
  const found = h.entries[at];
  if (!found) return { error: 'That change is no longer in History.' };
  if (found.source !== 'ai' || !found.runId) return { error: 'That change was not made by the AI.' };
  const entry = found as HistoryEntry & { runId: string };
  const versions = await session.stepVersions(entry);
  // Pages whose translation review alone the turn moved, by flagging them for its edits of their other versions
  // (#2127): a later change to one is not built on the turn, and taking the turn back leaves them as they are.
  // A turn that changed nothing else (an edit it took back itself) is taken back whole.
  const flagged = (versions ?? []).filter((v) => reviewOnlyChange(v.before, v.after)).map((v) => v.path);
  const reviewOnly = new Set(flagged.length < Object.keys(entry.docs).length ? flagged : []);
  const applied = at < h.cursor;
  const reverter = h.entries.slice(0, h.cursor).find((e) => e.revertsRunId === entry.runId);
  // Its changes, one row each (#4549), and those already undone on their own by a step still applied. Asked for some
  // of them (`keys`), the review is of those; asked for none, of every one not undone yet: the whole turn while none is.
  const plan = versions ? await turnPlan(session, entry, versions, reviewOnly) : null;
  const undone = itemsUndone(h, entry.runId);
  if (keys && !plan) return { error: 'History no longer holds what this turn changed.' };
  const unknown = keys?.find((k) => !plan!.rows.some((r) => r.key === k));
  if (unknown !== undefined) return { error: 'That change is not one of this turn’s.' };
  const remaining = (plan?.rows ?? []).filter((r) => !undone.has(r.key));
  const chosen = keys ? (plan?.rows ?? []).filter((r) => keys.includes(r.key)) : remaining;
  /** The turn as a whole, as before any of it could be undone on its own. */
  const whole = !keys && !undone.size;
  /** This review leaves nothing of the turn in the site: the step that takes it back takes back the whole turn. */
  const complete = !!plan && remaining.every((r) => chosen.includes(r));
  // Taken back with the last of the turn's changes, however they were chosen: what its rows don't say (its pages'
  // places in the page order, a theme component an element it placed brought in) goes back with them, where nothing
  // has changed it since.
  const bookkeeping = new Set(!whole && complete ? (plan?.silent ?? []) : []);
  const selected = new Set(whole ? Object.keys(entry.docs) : chosen.flatMap((r) => r.paths));
  /** Each document as this run's own steps that took some of it back left it: what is there now unless changed since. */
  const leftBy = new Map<string, string | null>();
  for (const e of h.entries.slice(at + 1, h.cursor))
    if (e.revertsItems?.runId === entry.runId) for (const [path, d] of Object.entries(e.docs)) leftBy.set(path, d.after);
  // What the turn made or published that taking it back takes away (by page, and by the address it answers at), and
  // the designs it changed that later work may build on.
  const made = new Map<string, { title: string; how: 'added' | 'published' }>();
  const addresses = new Set<string>();
  const moved = new Map<string, string>();
  const designs = new Set<string>();
  let siteBefore: unknown = null;
  for (const v of (versions ?? []).filter((v) => selected.has(v.path))) {
    const page = v.path.match(PAGE_DOC)?.[1];
    const [b, a] = [v.before as Partial<PageDoc> | null, v.after as Partial<PageDoc> | null];
    const title = a && typeof a === 'object' && typeof a.title === 'string' ? a.title : 'a page';
    const published = !!b && typeof b === 'object' && b.draft === true && !!a && typeof a === 'object' && a.draft !== true;
    if (page && a && typeof a === 'object' && (!b || published)) made.set(page, { title, how: b ? 'published' : 'added' });
    if (page && a && typeof a === 'object' && typeof a.route === 'string') {
      if (!b || published) addresses.add(asRoute(a.route).toLowerCase());
      else if (b.route !== a.route) moved.set(asRoute(a.route).toLowerCase(), page);
    }
    // A design is what placements show: its name and description are only what the library calls it.
    const design = v.path.match(COMPONENT_DOC)?.[1] ?? Object.values(session.state.components).find((d) => d.sourcePath === v.path)?.id;
    const shown = (d: unknown) =>
      d && typeof d === 'object' ? { ...d, name: undefined, description: undefined, tags: undefined, category: undefined } : d;
    if (design && v.before !== null && v.after !== null && JSON.stringify(shown(v.before)) !== JSON.stringify(shown(v.after)))
      designs.add(design);
    if (v.path === `${DOC_DIR}/site.json`) siteBefore = v.before;
  }
  // An address a page moved to is lost by taking the move back unless an old address kept for that same page answered
  // there before the turn: one kept for another page would send a later link there instead.
  const redirects = (siteBefore && typeof siteBefore === 'object' ? (siteBefore as SiteDoc) : session.state.site).redirects ?? [];
  for (const [a, page] of moved)
    if (!redirects.some((r) => typeof r?.from === 'string' && asRoute(r.from).toLowerCase() === a && r.pageId === page)) addresses.add(a);
  // A link typed as the site's own address names it by the public URL the site has now, or had before the turn.
  const bases = siteBases(session.state.site, siteBefore && typeof siteBefore === 'object' ? (siteBefore as SiteDoc) : null);
  const pageIds = new Set(made.keys());
  /** A document as it is now, read the way stepVersions reads a step's. */
  const now = (path: string): unknown => {
    const text = session.docs.get(path);
    if (text === undefined || !path.endsWith('.json')) return text ?? null;
    try {
      return (JSON.parse(text) as unknown) ?? text;
    } catch {
      return text;
    }
  };
  // Each document as it was when the turn ended, before any later step changed it: a link it already held then is no
  // later change's doing, whatever later steps added and took away around it.
  const atTurn = new Map<string, unknown>();
  const later: TurnLaterChange[] = [];
  /** Documents a later step changed, but for this run's own partial undos: what the rows don't say stays the author's. */
  const changedLater = new Set<string>();
  for (const e of h.entries.slice(at + 1, h.cursor)) {
    const own = await session.stepVersions(e);
    if (e.revertsItems?.runId !== entry.runId) for (const p of Object.keys(e.docs)) changedLater.add(p);
    for (const v of own ?? []) if (!atTurn.has(v.path)) atTurn.set(v.path, v.before);
    // Nor is a later step that only flagged one of the turn's pages for an edit of another version built on it, nor
    // one that took some of the turn's own changes back (#4549).
    const onlyFlagged = new Set((own ?? []).filter((v) => reviewOnlyChange(v.before, v.after)).map((v) => v.path));
    const ours = e.revertsItems?.runId === entry.runId;
    const paths = ours ? [] : Object.keys(e.docs).filter((p) => selected.has(p) && !reviewOnly.has(p) && !onlyFlagged.has(p));
    const shared = paths.find((p) => entry.docs[p].before === null && entry.docs[p].after !== null) ?? paths[0];
    let reason: string | undefined;
    if (shared)
      reason =
        entry.docs[shared].before === null
          ? `It changes ${session.docName(shared)}, which this turn added.`
          : `It changes ${session.docName(shared)}, which this turn changed too.`;
    // Only what this change itself added, and what of it is still there, counts: a link it kept or that a later
    // change took out again, or a placement it left alone or deleted, is no reason.
    for (const v of ours ? [] : (own ?? [])) {
      if (reason) break;
      const current = now(v.path);
      // By where each link goes: one swapped for a link elsewhere into what the turn made is a new link.
      const [after, before, nowLinks, then] = [v.after, v.before, current, atTurn.get(v.path) ?? null].map((d) =>
        linksInto(d, pageIds, addresses, bases)
      );
      if ([...after].some(([to, n]) => n > (before.get(to) ?? 0) && (nowLinks.get(to) ?? 0) > (then.get(to) ?? 0))) {
        const one = made.size === 1 ? [...made.values()][0] : null;
        reason = one
          ? `It adds a link to “${one.title}”, which this turn ${one.how}.`
          : 'It adds a link to a page this turn added or published.';
        continue;
      }
      const [was, became, stays] = [placementsOf(v.before, designs), placementsOf(v.after, designs), placementsOf(current, designs)];
      if ([...became].some(([id, text]) => stays.has(id) && was.get(id) !== text)) {
        const names = [...designs].map((id) => session.state.components[id]?.name).filter(Boolean);
        reason = `It changes where ${names.length === 1 ? `“${names[0]}”` : 'a component'} is used, after this turn changed its design.`;
      }
    }
    later.push({
      entryId: e.id,
      label: e.label,
      source: e.source,
      time: e.time,
      changes: [...(own ? stepChanges(own, session.state) : []), ...sideChanges(e)],
      relation: reason ? 'depends' : 'separate',
      ...(reason ? { reason } : {})
    });
  }
  const review: AiTurnReview = {
    entryId: entry.id,
    runId: entry.runId,
    label: entry.label,
    revision: session.revision,
    history: historyKey(h),
    applied,
    ...(reverter ? { revertedBy: { entryId: reverter.id, label: reverter.label } } : {}),
    changes: whole ? [...(versions ? stepChanges(versions, session.state) : []), ...sideChanges(entry)] : chosen.flatMap((r) => r.changes),
    ...(versions ? {} : { detailsLost: true }),
    later,
    redoable: h.entries.length - h.cursor,
    revert: { ok: true },
    ...(whole ? {} : { items: chosen.map((r) => ({ key: r.key, name: r.name })) }),
    // History's own step back (or forward) to it, refused when it would go through more than one conversation's.
    ...(mixedSteps(applied ? h.entries.slice(at, h.cursor) : h.entries.slice(h.cursor, at + 1)) ? { stepBlocked: true as const } : {})
  };
  const selection: TurnSelection = { whole, complete, rows: chosen };
  const refuse = (reason: string) => {
    review.revert = { ok: false, reason };
    return { review, entry, selection };
  };
  if (reverter) return refuse(`It was already undone on its own by “${reverter.label}”. Undo that change to bring the turn back.`);
  // Made in another conversation, whose design the site doesn't hold now (#5170): taken back here, it would change this
  // design and say that one's turn was undone.
  if (entry.branch && entry.branch !== session.branchOwner) {
    review.elsewhere = true;
    return refuse(OTHER_CONVERSATION_TURN);
  }
  if (!applied) return refuse('It is already undone.');
  const already = chosen.filter((r) => undone.has(r.key));
  if (keys && already.length)
    return refuse(
      `${already.length === 1 ? `“${already[0].name}” was` : 'Those changes were'} already undone on ${already.length === 1 ? 'its' : 'their'} own. Undo that change in History to bring ${already.length === 1 ? 'it' : 'them'} back.`
    );
  if (!whole && !chosen.length) return refuse('Nothing of it is left to undo.');
  // A turn that also changed the site's API endpoint files (#1974) is taken back whole, with Undo or from History:
  // those files with it, and the components an endpoint may import, though its other changes can go back on their
  // own (#4549).
  if (entry.files && Object.keys(entry.files).length && (!keys || chosen.some((r) => goesWithEndpoints(entry, r))))
    return refuse(
      'It also changed the site’s API endpoints or the environment variables they read, so it can only be undone whole: use Undo, or undo it in History.'
    );
  if (!versions) return refuse('History no longer holds what it changed.');
  const depends = later.filter((l) => l.relation === 'depends');
  if (depends.length)
    return refuse(
      `${depends.length === 1 ? 'A later change depends' : `${depends.length} later changes depend`} on it, so it can only be undone together with ${depends.length === 1 ? 'that change' : 'them'}.`
    );
  // Every one of its documents is still as it left them: no later step touched one, so only a change made outside
  // History (none is ever made without a step) could tell them apart. One this run's own step took some of the turn
  // back from is as that step left it (#4549).
  const docs = new Map(session.docs);
  const stepOf = new Map((versions ?? []).filter((v) => selected.has(v.path) || bookkeeping.has(v.path)).map((v) => [v.path, v]));
  for (const [path, d] of Object.entries(entry.docs)) {
    if (reviewOnly.has(path) || (!selected.has(path) && !bookkeeping.has(path))) continue;
    // What the rows don't say is put back only while nothing has changed it since: the rest is the author's now. A
    // later change the run's own partial undo carried along (a setting beside the page order it wrote) counts too.
    if (bookkeeping.has(path) && changedLater.has(path)) {
      stepOf.delete(path);
      continue;
    }
    const cur = docs.get(path);
    const left = leftBy.has(path) ? leftBy.get(path)! : d.after;
    // A page whose translation review alone was changed since (an edit of another version flagged it) is put back
    // all the same: its records are taken back one by one below.
    if (
      (cur === undefined ? null : sha(cur)) !== left &&
      !reviewOnlyChange(stepOf.get(path)?.after, now(path)) &&
      !(await session.sameInHistory(path, cur, left))
    ) {
      if (bookkeeping.has(path)) {
        stepOf.delete(path);
        continue;
      }
      return refuse(`${session.docName(path)} has changed since.`);
    }
    if (d.before === null) docs.delete(path);
    else docs.set(path, session.inHistoryNow(path, await session.getBlob(d.before)));
  }
  // A theme component the turn brought in stays, with the pins, while anything that stays still places it (#4549).
  if (bookkeeping.size) {
    const trial = docsToState(docs, session.state);
    const placed = [...stepOf.keys()].some((path) => {
      const id = path.match(COMPONENT_DOC)?.[1];
      return !!id && !!session.state.components[id] && !trial.components[id] && instancesOf(trial, id).length > 0;
    });
    if (placed)
      for (const path of [...stepOf.keys()]) {
        if (!bookkeeping.has(path) || (!path.match(COMPONENT_DOC) && path !== `${DOC_DIR}/theme-lock.json`)) continue;
        const cur = session.docs.get(path);
        if (cur === undefined) docs.delete(path);
        else docs.set(path, cur);
        stepOf.delete(path);
      }
  }
  // The same gates as an Undo (see travel): a project that could not be saved or opened again is never made.
  const restored = collectionsFromDocs([...docs].filter(([p]) => collectionPathOf(p)).map(([p, c]) => [p, JSON.parse(c)]));
  if (restored.orphans.length) return refuse(`${restored.orphans[0]} would have no collection.`);
  if (restored.duplicates.length) return refuse(`${restored.duplicates[0]} would share its entry ID with another entry.`);
  // The documents it does not change are the very objects the project holds (shareUnchanged).
  const next = { ...shareUnchanged(session.state, session.docs, docsToState(docs, session.state), docs) };
  // Some of the turn taken back (#4549): each page it added or deleted that goes or comes back takes its place in the
  // page order with it, and leaves every other page where it is.
  if (!whole) {
    const order = pageOrderWith(next.site.pageOrder, next.pages, versions ?? [], session.state.site.pageOrder);
    if (order !== next.site.pageOrder) next.site = { ...next.site, pageOrder: order };
  }
  // Each page the turn wrote waits on what it waited on before the turn, but for records changed since (#2127):
  // the review is taken back as the turn changed it, not worked out again from the words it puts back.
  for (const [path, v] of stepOf) {
    const id = path.match(PAGE_DOC)?.[1];
    if (!id || !Object.hasOwn(next.pages, id) || !Object.hasOwn(session.state.pages, id)) continue;
    const page = withReview(next.pages[id], revertedReview(session.state.pages[id], v.before, v.after));
    if (page !== next.pages[id]) next.pages = { ...next.pages, [id]: page };
  }
  // Nothing of it left to take back (a turn that only flagged a page since marked up to date): no step is made.
  if (
    flagged.length &&
    flagged.length === Object.keys(entry.docs).length &&
    flagged.every((p) => sameValue(next.pages[p.match(PAGE_DOC)![1]], session.state.pages[p.match(PAGE_DOC)![1]]))
  )
    return refuse('Nothing it changed is still there to take back. Undo it in History to go back to before it.');
  const pin = themePinProblem(next);
  if (pin) return refuse(pin);
  const problem = (why: string) => refuse(`Undoing it on its own would leave a problem: ${why}`);
  // What the turn's own sync wrote may go back to what was there before it (HistoryEntry.synced), as an Undo of it does.
  const ownSync = new Set(entry.synced ?? []);
  const synced =
    syncedEntryChange(session.state, next, ownSync) ??
    foreignSyncedEntry(next, ownSync) ??
    strandedSyncedEntry(session.state, next) ??
    syncedDependencyLoss(session.state, next) ??
    sourceIntegrityChange(session.state, next);
  if (synced) return refuse(`Undoing it on its own ${synced}`);
  // A post it took away, put back crediting an author removed since, or an author it added taken away while a later
  // post credits them (#4327).
  const unnamed = newAuthorReferencesProblem(session.state, next);
  if (unnamed) return problem(unnamed);
  // Anything the project would newly fail, warnings aside: a broken link is as much a reason as a page left out of
  // the page order.
  // A link to a draft is no problem of the project's: only the website export stops on it, and says so.
  const broken = introducedDiagnostics(session.problemsOf(session.state), session.problemsOf(next), { byNode: true }).filter(
    (d) => d.severity === 'error' && !stopsExportOnly(d)
  );
  if (broken.length) return problem(broken[0].message);
  // Links to a page that would be gone, counted rather than told apart by message, so one already broken nearby
  // never hides another.
  for (const id of Object.keys(session.state.pages)) {
    if (next.pages[id]) continue;
    const use = pageLinkUses(next, id)[0];
    if (use) return problem(`${use.where}: “${use.label}” links to ${session.state.pages[id].title}, which would no longer be there.`);
  }
  const gone = siteAddresses(session.state);
  for (const a of siteAddresses(next)) gone.delete(a);
  const url = ownUrlLinks(next, new Set([...gone].map((a) => a.toLowerCase())), siteBases(session.state.site, next.site))[0];
  if (url) return problem(`${url.where} links to ${url.url}, which would no longer be there.`);
  // A published page left linking to one the turn published, now a draft again, would stop the website export. A
  // typed address is read on the public URL the site has now too, when the turn is what set it. Told apart by where
  // the link is and where it goes, not by its words.
  const where = (l: { owner: object; nodeId: string; inText: boolean; pageId?: string; entryId?: string; anchor?: string }) =>
    JSON.stringify([l.owner, l.nodeId, l.inText, l.pageId, l.entryId, l.anchor]);
  const stranded = new Set(publicationPlan(session.state).draftLinks.map(where));
  const withBase =
    next.site.baseUrl === session.state.site.baseUrl ? next : { ...next, site: { ...next.site, baseUrl: session.state.site.baseUrl } };
  const draft = [...publicationPlan(next).draftLinks, ...(withBase === next ? [] : publicationPlan(withBase).draftLinks)].find(
    (l) => !stranded.has(where(l))
  );
  if (draft)
    return problem(
      `a published page would link to ${scheduledTarget(next, draft) ? 'a scheduled entry' : 'a draft'}${draft.label ? ` (“${draft.label}”)` : ''}, which stops the website export.`
    );
  // Code that needs a component the turn added, which nothing above reads.
  for (const id of Object.keys(session.state.components)) {
    if (next.components[id]) continue;
    const needs = Object.values(next.components).find((d) => codeNeeds(session.state, d, id));
    if (needs) return problem(`“${needs.name}” needs “${session.state.components[id].name}”, which this turn added.`);
  }
  // Nor an API endpoint, which the project's state does not hold, that names one: made in a later turn or by hand, it
  // may import it for its server (#4549). A turn that wrote endpoints of its own is not taken back here (above).
  const taken = Object.keys(session.state.components).filter((id) => !next.components[id]);
  if (taken.length) {
    const named = await endpointNaming(
      session.dir,
      taken.map((id) => defFile(session.state.components[id]))
    );
    if (named) {
      const id = taken.find((g) => defFile(session.state.components[g]) === named.path)!;
      return problem(`${endpointUse(named.file, session.state.components[id].name)}, which this turn added.`);
    }
  }
  // Code the turn changed comes back as it was, and must still build with the components there are now: one it
  // imported may have been deleted since. Only the site's own components are looked for; the rest of src/lib is
  // the app's, there whatever was undone.
  const resolve = componentSources(next.components);
  const generated = new Set(Object.values(next.components).map(defFile));
  const modules = (spec: string) => {
    // A Vite query (?raw) asks for the same file.
    const path = spec.replace(/[?#].*$/, '');
    if (path.startsWith('src/lib/siteorigin/custom/')) return resolve(path) !== undefined;
    // A component's generated file is there only while the component is; other generated modules are the app's.
    if (path.startsWith(`${GENERATED_DIR}/`) && path.includes('.svelte')) return generated.has(path);
    return true;
  };
  const packages = await session.declaredPackages();
  // Checked together in the compile workers (#4280), and read in turn: the first with a problem is the one said.
  const changed = Object.values(next.components).filter(
    (def) => def.kind === 'code' && def.source !== undefined && def.source !== session.state.components[def.id]?.source
  );
  const checks = inOrder(changed, (def) => checkSvelteSource(def.source!, { filename: def.sourcePath, resolve, modules, packages }));
  for (const [i, def] of changed.entries()) {
    const bad = (await checks[i]()).filter((p) => p.severity === 'error');
    if (bad.length) return problem(`the code for “${def.name}” would have problems: ${bad[0].message}`);
  }
  // Nor may restored code close a loop with code changed since, a component that ends up rendering itself.
  const loop = componentCycle(next);
  if (loop && !componentCycle(session.state))
    return problem(`${loop.map((id) => next.components[id]?.name ?? id).join(' → ')} would each render the next, without end.`);
  // Only what was chosen goes back (#4549): a change worked out from the documents put back (a component's code kept
  // from the project as it is now, a definition without the code it names) that reaches another change of the turn,
  // or anything else, is refused rather than made.
  if (!whole) {
    const nextDocs = stateToDocs(next);
    const writes = new Set([...nextDocs.keys(), ...session.docs.keys()].filter((p) => nextDocs.get(p) !== session.docs.get(p)));
    const allowed = new Set([...selected, ...stepOf.keys()]);
    const outside = [...writes].find(
      (p) =>
        !allowed.has(p) &&
        // A page's place in the page order goes with it.
        !(p === `${DOC_DIR}/site.json` && sameValue({ ...next.site, pageOrder: [] }, { ...session.state.site, pageOrder: [] }))
    );
    if (outside) return refuse(`Undoing it on its own would also change ${session.docName(outside)}. Undo it together with that change.`);
    selection.writes = [...writes];
  }
  return { review, next, entry, selection };
}

/** Which of an AI turn's changes a review is of (#4549), and what taking them back writes. */
interface TurnSelection {
  /** The whole turn, as before any of it could be undone on its own. */
  whole: boolean;
  /** Taking them back leaves nothing of the turn in the site. */
  complete: boolean;
  rows: TurnRowPlan[];
  /** The documents taking them back writes, when not the whole turn. */
  writes?: string[];
}

/** An AI turn's review, the project with what it is of taken back when that can be done, and which changes it is of. */
export type AiTurnReviewed = {
  review: AiTurnReview;
  next?: ProjectState;
  entry: HistoryEntry & { runId: string };
  selection?: TurnSelection;
};

/** Why an API endpoint keeps component `name` (see endpointNaming): `file` may import it, or not all could be read. */
function endpointUse(file: string | null, name: string): string {
  return file
    ? `the API endpoint ${file} may import “${name}”`
    : `not every API endpoint could be read to check that none imports “${name}”`;
}

/**
 * Whether change `row` of AI step `entry` goes back only with the whole turn (#4549): the step wrote the site's API
 * endpoint files (#1974), and the row is one of them, or a component one may import for its server.
 */
function goesWithEndpoints(entry: HistoryEntry, row: TurnRowPlan): boolean {
  if (!entry.files || !Object.keys(entry.files).length) return false;
  return row.files.length > 0 || row.kind === 'code' || row.kind === 'component';
}

/**
 * The changes of AI run `runId` that steps History holds applied took back on their own (#4549), by their keys.
 */
function itemsUndone(h: HistoryFile, runId: string): Set<string> {
  const out = new Set<string>();
  for (const e of h.entries.slice(0, h.cursor)) if (e.revertsItems?.runId === runId) for (const k of e.revertsItems.keys) out.add(k);
  return out;
}

/**
 * What a turn's changes are made of (turn-review.ts turnRows), from its step's documents (`versions`) and the project
 * files it wrote, each read from History: `skip` are pages whose translation review alone it flagged.
 */
async function turnPlan(
  session: SavedVersionsHost,
  entry: HistoryEntry,
  versions: DocVersions[],
  skip: ReadonlySet<string>
): Promise<{ rows: TurnRowPlan[]; silent: string[] }> {
  const files: Record<string, { before: string | null; after: string | null }> = {};
  for (const [path, f] of Object.entries(entry.files ?? {})) {
    const read = async (hash: string | null) => (hash === null ? null : await session.getBlob(hash).catch(() => ''));
    files[path] = { before: await read(f.before), after: await read(f.after) };
  }
  return turnRows(versions, files, sideChanges({ notes: entry.notes }), session.state, skip);
}
