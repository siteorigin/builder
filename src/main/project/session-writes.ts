/**
 * Canonical writes and generated-file publishing: writing the documents through the save journal, generating the
 * website and publishing its files (the clean ones to src/, editor instrumentation only to .siteorigin/cache/dev),
 * the generated manifest and the site icons. ProjectSession delegates each of these to the function of the same name
 * here, handing itself over as the host: serialization, revision order and the commit pipeline stay the session's.
 */
import { randomBytes } from 'node:crypto';
import type { NoteChange } from '@shared/live/notes';
import { promises as fs, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative as relativePath, resolve as resolvePath } from 'node:path';
import { type ComponentDefinition, type ProjectState, SCHEMA_VERSION } from '@shared/types';
import type { ApplyResult } from '@shared/ops';
import type { PackageUsage, SavedCopy } from '@shared/api';
import { frozen } from '@engine/draft';
import { packsGeneration, themePinProblem } from '@catalogue/index';
import { askedBranch } from './asked-branch';
import type { WriteFailure } from './save-error';
import {
  generateProject,
  GENERATOR_VERSION,
  packFileCopies,
  type PackFileCopy,
  ROUTE_CSS_PREFIX,
  SERVER_HOOK_FILE
} from '@generator/index';
import { CUSTOM_DIR } from '@shared/component-paths';
import { STATIC_PAGE_MODULES } from '@generator/static-pages';
import { importsStorefront } from '@generator/storefront';
import type { GenerationCache } from '@generator/cache';
import { todayDate } from '@shared/dates';
import { scheduleNow } from '@shared/generation-day';
import { packFileInfo, readPackFile } from '../packs/files';
import { type IconInput, SITE_ICON_PATHS, type SiteIconMaker, siteIconRecord } from './site-icons';
import { ownServerHook as ownServerHookOf } from './server-hook';
import { isPageModule, isSourceCode, ownRouteFiles } from './page-module';
import { componentSources, declaredPackages as declaredPackagesOf } from '../codecheck';
import { scanPackageUsage, usageOf } from './package-usage';
import { isAppCodePath } from '@shared/code-workspace';
import { isDiscoveryPath } from '@shared/llms';
import { isRssPath } from '@generator/rss';
import { HOST_REDIRECTS_FILE, HTACCESS_FILE, VERCEL_CONFIG_FILE, yieldsToOwnFile } from '@generator/host-redirects';
import {
  atomicWrite,
  eachAtMost,
  ensureDir,
  ensureParents,
  pathExists,
  FolderPass,
  inBatches,
  landingDir,
  type Looked,
  readBytesIfExists,
  refusalOf,
  readIfExists,
  removeDurable,
  removeEmptyDirs,
  RenameConflict,
  safeJoin,
  safeJoinLooking,
  sha,
  stageEach,
  type StagedWrite,
  stageWrites,
  syncDir,
  syncStaged,
  toJson,
  WRITES_AT_ONCE,
  WriteRefused
} from './fsutil';
import { designAt, textOfBytes } from './edited-design';
import { keepPageCopies, wipedPages } from './page-recovery';
import { putRunFile, readRunFile, runFileHash } from './run-files';
import { ENV_DECLARATIONS_FILE, ENV_NAMES_FILE } from '@shared/endpoint-env';
import { isApiEndpointFile } from '@shared/endpoints';
import {
  collectionDocPath,
  collectionPathOf,
  converterPathOf,
  CUSTOM_SOURCE_RE,
  DOC_DIR,
  entryOnDisk,
  stateToAuthoredSources,
  stateToDocs
} from './documents';
import { perf, timed } from '../perf';
import { type Published, recordReopen, type ReopenMemo, reopenPublished } from './reopen-record';
import { absent, handleStamp, isMissing, lookAt, readFileAt, readTextAt, stampOf, statTrusted } from './stable-read';
import type { OwnList } from './own-list';
import { foldName } from './snapshot-inventory';
import type {
  ActiveRunInfo,
  CommitOptions,
  Conflict,
  GeneratedManifest,
  HistoryEntry,
  HistoryFile,
  Journal,
  PendingNotes,
  PersistOptions,
  ReadOnlyInfo,
  RunMarker,
  SessionEvent
} from './session-types';
import {
  HISTORY_RETURNED,
  DiskConflictError,
  EntryArrivedError,
  GuardRefusal,
  historyText,
  LOCAL_DIR,
  LOCK_UNCHECKED,
  manifestText,
  sameContent,
  SAVED_COPIES,
  UNSETTLED,
  withNotesPending,
  stepsSavedAs
} from './session-shared';

/** In the dev cache: hashes of the generated project files the dev variants stand in for. */
export const CLEAN_HASHES = '.clean-hashes.json';

/** What a generated file that is there but cannot be read hashes to: never ours, never missing. */
const UNREADABLE = 'unreadable';
/** Why a generated file that could not be replaced as it is (WriteRefused, whose `message` says why) is in conflict. */
const refusedGeneratedReason = (message: string) =>
  `Generated file could not be replaced: ${message} Once it can be, restore it to resume generation.`;
/** Why a file for AI agents the website no longer has, edited outside the app, is in conflict. */
const OBSOLETE_DISCOVERY_REASON =
  'This file for AI agents was edited outside SiteOrigin Studio, and the website no longer has it, so a build would still publish what it says. Restore it to remove it (your version is kept as a copy), or move it out of static/.';
/** A generated file that publishes what the project says, not only where its pages are: one for AI agents, or the RSS feed. */
const publishesWords = (path: string) => isDiscoveryPath(path) || isRssPath(path);
const OBSOLETE_FEED_REASON =
  'This RSS feed was edited outside SiteOrigin Studio, and the website no longer has one, so a build would still publish what it says. Restore it to remove it (your version is kept as a copy), or move it out of static/.';
/** A generated file of redirect rules a host follows ahead of the website's pages (generator/host-redirects.ts). */
const routesVisitors = (path: string) => path === HOST_REDIRECTS_FILE || path === VERCEL_CONFIG_FILE || path === HTACCESS_FILE;
const OBSOLETE_REDIRECTS_REASON =
  'These redirect rules were edited outside SiteOrigin Studio, and the website no longer has any, so its host would still follow them, even past a page at one of those addresses. Restore it to remove it (your version is kept as a copy), or rename it.';
/** Why a page's route module the page no longer has, edited outside the app, is in conflict (generator/static-pages.ts). */
const OBSOLETE_PAGE_MODULE_REASON =
  'This page’s route module was edited outside SiteOrigin Studio, and the page no longer has one, so a build would still serve the page as it says, perhaps without the scripts the page needs now. Restore it to remove it (your version is kept as a copy), or move it.';
/** An obsolete generated file that stays claimed while edited outside the app, since a build would still act on it. */
/** vercel.json, once the site is built as a Node.js server: it holds Vercel's caching rule as well as any redirects. */
const OBSOLETE_VERCEL_REASON =
  'This vercel.json was edited outside SiteOrigin Studio, and the website, now built as a Node.js server, no longer has one, so Vercel would still follow its rules, even its redirects past a page at one of those addresses. Restore it to remove it (your version is kept as a copy), or rename it.';
/** .htaccess, once the site is built as a Node.js server: it holds the not-found page as well as any redirects (#2643). */
const OBSOLETE_HTACCESS_REASON =
  'This .htaccess was edited outside SiteOrigin Studio, and the website, now built as a Node.js server, no longer has one, so Apache would still follow its rules if the site went there as plain files. Restore it to remove it (your version is kept as a copy), or rename it.';
/** Why a storefront's route module the website no longer has, edited outside the app, is in conflict (#3219). */
const OBSOLETE_STORE_REASON =
  'This route of the Shopify storefront was edited outside SiteOrigin Studio, and the website is now made another way, so a build would stop at what it imports. Restore it to remove it (your version is kept as a copy), or move it.';
const claimedWhenObsolete = (path: string) => publishesWords(path) || routesVisitors(path) || isPageModule(path);
const UNREADABLE_REASON =
  'Generated file could not be read, so SiteOrigin Studio left it as it is. Check that it is a file you can open, then restore it.';

/**
 * History with a change folded into it rather than recorded as a step (a library image's copies arriving after the
 * import that added it, #979): for each document the change rewrote, the nearest applied step that left it and the
 * nearest undone step that expects it name the new version instead of the one replaced, when they named that one. Those
 * are the versions Undo and Redo check the document against first, so both still find it as they left it, and each
 * then restores what it always did (an Undo of the import, the images without their copies). Steps further away, and
 * the order and number of steps, are as they were.
 */
function amendedHistory(h: HistoryFile, changed: Record<string, { before: string | null; after: string | null }>): HistoryFile {
  const entries = h.entries.map((e) => ({ ...e, docs: { ...e.docs } }));
  for (const [path, { before, after }] of Object.entries(changed)) {
    if (!before || !after) continue;
    for (let i = h.cursor - 1; i >= 0; i--) {
      const d = entries[i].docs[path];
      if (!d) continue;
      if (d.after === before) entries[i].docs[path] = { ...d, after };
      break;
    }
    for (let i = h.cursor; i < entries.length; i++) {
      const d = entries[i].docs[path];
      if (!d) continue;
      if (d.before === before) entries[i].docs[path] = { ...d, before: after };
      break;
    }
  }
  return { ...h, entries };
}

/** The most new versions, and the most bytes of them, a save's journal carries; a save with more stores them before it. */
const CARRIED_VERSIONS = 64;
const CARRIED_BYTES = 4 * 1024 * 1024;

/** A canonical file changed on disk since the app last read or wrote it. */
const MANIFEST = 'siteorigin.project.json';

/**
 * A save's two generations of the website, made before its documents are written (writeState): on one day (#4227),
 * under the packs as they were then (packsGeneration).
 */
export interface Pregenerated {
  clean: Map<string, string>;
  dev: Map<string, string>;
  day: string;
  /** The moment both publish scheduled entries as of (#5504). */
  at: number;
  packs: number;
}

/**
 * What writing and publishing needs of the project session: ProjectSession itself, as its delegates hand it over
 * (session.ts checks that it has each of these).
 */
export interface WritesHost {
  readonly absentSources: Set<string>;
  activeRun: ActiveRunInfo | null;
  appWrites: () => (path: string) => boolean;
  blobWrites: (blobs: Map<string, string>) => Array<{ path: string; data: string }>;
  carryChecks: (from: ProjectState, to: ProjectState, changed: readonly string[]) => void;
  cleanRecord: string | null;
  conflicts: Conflict[];
  contentHashes: Map<string, { content?: string | Buffer; hash: string }>;
  readonly dir: string;
  diskContent: (path: string) => Promise<string | null>;
  docs: Map<string, string>;
  emit: (eventName: string | symbol, ...args: unknown[]) => boolean;
  /** The conversation a switch hands the site to, told with its documents (#5406): see ProjectSession.designOwner. */
  arrivingOwner: string | null;
  arrivingUnknown: boolean | null;
  designPuts: number;
  failedSave: { label: string; message: string } | null;
  finishSave: (documents: StagedWrite[], files: Array<{ path: string; data: string; still?: () => Promise<boolean> }>) => Promise<void>;
  gcCountdown: number;
  generate: (state: ProjectState, instrument: boolean, today?: string, at?: number) => Map<string, string>;
  generated: GeneratedManifest;
  generatedContent: (path: string) => Promise<string | Buffer | undefined>;
  generateTimed: (state: ProjectState, instrument: boolean, today?: string, at?: number) => Map<string, string>;
  readonly generation: GenerationCache & { timing: boolean };
  filesDay: string | undefined;
  filesAt: number | undefined;
  history: HistoryFile;
  readonly branchOwner: string | null;
  /** Whose design the site held was not known as the project opened (session-branches.ts settleBranch). */
  ownerUnknown: boolean;
  readonly checkouts: number;
  advanceBranch: (
    h: HistoryFile,
    owner: string | null | undefined,
    docs: ReadonlyMap<string, string>,
    live?: boolean
  ) => Promise<HistoryFile | null>;
  followBranch: (
    h: HistoryFile,
    id: string,
    before: ReadonlyMap<string, string>,
    after: ReadonlyMap<string, string>
  ) => Promise<HistoryFile | null>;
  headIsDesign: (id: string, docs: ReadonlyMap<string, string>) => Promise<boolean>;
  iconsAsked: string | null;
  iconsPublished: { key: string; id: number | null } | null;
  iconsRecalled: boolean;
  iconsRecord: string | null;
  journalInPlace: boolean;
  journalOf: (revision: number) => boolean;
  keptPageModules: string[];
  landing: Set<string> | null;
  lateConflict: boolean;
  loadSavedCopies: (opts?: { forWrite?: boolean }) => Promise<SavedCopy[]>;
  local: (...parts: string[]) => string;
  manifestRead: { text: string; stamp: string } | null;
  ownServerHook: () => string | undefined;
  readonly pending: Map<string, string | null>;
  placeJournal: (j: Omit<Journal, 'schemaVersion'>, beforeReplace: () => Promise<boolean>) => Promise<void>;
  planHistory: (
    docs: HistoryEntry['docs'] | Array<{ docs: HistoryEntry['docs']; coalesceKey: string }>,
    opts: CommitOptions & {
      runId?: string;
      restore?: boolean;
      synced?: string[];
      notes?: NoteChange[];
      notesBack?: true;
      notesPending?: PendingNotes[];
      components?: HistoryEntry['components'];
    },
    revision: number,
    files?: HistoryEntry['files']
  ) => { history: HistoryFile; pruned: boolean; entryId: string };
  readonly previewHold: (() => Promise<(files: string[]) => void>) | null;
  projectModules: (state: ProjectState, files?: Map<string, string>, writes?: ProjectState) => (path: string) => boolean;
  publishGenerated: (initial: boolean, pre?: Pregenerated, reopen?: boolean) => Promise<string[]>;
  publishGeneratedNow: (initial: boolean, pre?: Pregenerated) => Promise<string[]>;
  publishing: <T>(fn: () => Promise<T>) => Promise<T>;
  publishInstalled: () => Promise<string[]>;
  readHash: (abs: string, keep?: (bytes: Buffer) => void) => Promise<{ hash: string | null; stamp: string | null }>;
  readonly readOnly: ReadOnlyInfo | null;
  recallSiteIcons: () => Promise<IconInput | undefined>;
  recordSiteIcons: (
    icons: { key: string; files: Map<string, Buffer> | null; standIn: boolean },
    hashes: Map<string, { hash: string }>
  ) => Promise<void>;
  removeCanonical: (path: string) => Promise<void>;
  restoreGeneratedLocked: (path: string) => Promise<void>;
  retireGeneratedLocked: (path: string) => Promise<void>;
  revision: number;
  routeTaken: (path: string, leaving?: ReadonlySet<string>) => Promise<string | null>;
  runCheckpoint: (runId: string, conversationId: string | null) => ActiveRunInfo;
  runMarker: (before: Map<string, string>, docs: Map<string, string>) => Promise<{ marker: RunMarker; written: ActiveRunInfo['written'] }>;
  saveCopy: (path: string, kind: Conflict['kind'], side: SavedCopy['side'], bytes: string | Buffer | null) => Promise<void>;
  savedCopies: SavedCopy[];
  seenHash: (abs: string, looked?: Looked) => Promise<string | undefined>;
  readonly seenOnDisk: Map<string, { stamp: string; hash: string; written?: true }>;
  serialize: <T>(fn: () => Promise<T>, writes?: boolean) => Promise<T>;
  readonly settleMs: number;
  readonly siteIcons: SiteIconMaker;
  state: ProjectState;
  stillOwner: () => Promise<boolean>;
  storeBlobs: (blobs: Map<string, string>) => Promise<void>;
  /** History's list, in a session that opened without one (#6424). */
  readonly ownList: OwnList | null;
  listStillOwn: () => Promise<boolean>;
  /** The revision History's file was written at as the session last read or wrote it (#6532). */
  listedRevision: number | null;
  readonly docsAtReturn: ReadonlyMap<string, string> | null;
  keepAtReturn: () => void;
  noteFound: (paths: Iterable<string>) => void;
  sweepSoon: () => void;
  unloadedEdit: (skip: Set<string>) => Promise<string | null>;
  unsettled: boolean;
  readonly untouched: Set<string>;
  readonly reopen: ReopenMemo;
  readonly writeFailures: WeakMap<object, WriteFailure>;
  writeManifest: (files: Record<string, string>, pending?: Record<string, string>) => Promise<void>;
  writeRevision: (revision: number) => Promise<void>;
  writeRunMarker: (docs?: Map<string, string>) => Promise<void>;
  writeState: (next: ProjectState, opts: PersistOptions) => Promise<SessionEvent>;
  readonly written: WeakMap<ProjectState, Set<string> | null>;
  writtenFiles: (state: ProjectState) => Set<string> | null;
}

export async function writeAllDocs(session: WritesHost) {
  session.docs = stateToDocs(session.state);
  // In the order they were always written, but for the pages and component definitions, which need nothing of each
  // other: the manifest, which says the folder holds a project, then the documents every page and component is
  // read with (the site, its tokens, its library and its theme's lock), one after another; then the pages and
  // components a few at a time, each as durably, into folders made first; then the rest one after another (each
  // collection's settings before its entries, a component's code after its definition).
  const docs = [...session.docs];
  const together = ([path]: [string, string]) => path.startsWith(`${DOC_DIR}/pages/`) || path.startsWith(`${DOC_DIR}/components/`);
  const first = docs.findIndex(together);
  const at = first < 0 ? docs.length : first;
  const batch = docs.slice(at).filter(together);
  const after = docs.slice(at).filter((d) => !together(d));
  for (const [path, content] of docs.slice(0, at)) await atomicWrite(safeJoin(session.dir, path), content);
  await ensureParents(
    session.dir,
    batch.map(([path]) => path)
  );
  await eachAtMost(WRITES_AT_ONCE, batch, ([path, content]) => atomicWrite(safeJoin(session.dir, path), content));
  for (const [path, content] of after) await atomicWrite(safeJoin(session.dir, path), content);
}

/**
 * Persist a new canonical state, regenerate derived files and record history. `cursor` moves the undo position
 * instead of recording a new step (undo and redo). A save that fails is kept for the editor to show until a later one
 * succeeds; one stopped cleanly by a file saved outside the app is a conflict instead, which Project health lists.
 */
export async function persist(session: WritesHost, next: ProjectState, opts: PersistOptions): Promise<SessionEvent> {
  try {
    return await session.writeState(next, opts);
  } catch (e) {
    if (e instanceof GuardRefusal) throw e;
    if (!(e instanceof DiskConflictError) || session.unsettled) {
      // What became of it (#1435): nothing of it written; its documents in place, with only the rest of the save left
      // for reopening to finish; its journal on disk, which reopening finishes; or its journal never put in place (its
      // rename failed), so reopening finishes nothing of it, although nothing more is saved until then.
      const kind: WriteFailure = !session.unsettled
        ? 'failed'
        : session.state === next
          ? 'landed'
          : session.journalInPlace && session.journalOf(session.revision + 1)
            ? 'unfinished'
            : 'blocked';
      // The save indicator names the change reopening finishes, and so none that it does not.
      session.failedSave =
        kind === 'blocked' ? null : { label: opts.label, message: e instanceof Error && e.message ? e.message : String(e) };
      if (e && typeof e === 'object') session.writeFailures.set(e, kind);
      session.emit('save-failed');
    }
    throw e;
  }
}

/**
 * The versions in `named` (by hash) that are not stored in History yet, each looked for once, several at a time, off
 * the main thread. One that cannot be looked at is stored again: writing a version is always safe, as it is named by
 * its content.
 */
async function unstoredBlobs(session: WritesHost, named: Map<string, string>): Promise<Map<string, string>> {
  const versions = [...named];
  perf.count('files.stats', versions.length);
  const stored = await inBatches(versions, ([h]) => pathExists(session.local('history', 'blobs', `${h}.json`)));
  return new Map(versions.filter((_, i) => !stored[i]));
}

/** `h` with switch step `back.entry` recording the conversation it gives the site back to when put back (#5170). */
function switchedBack(h: HistoryFile, back: CommitOptions['switchedBack']): HistoryFile {
  if (!back) return h;
  const entries = h.entries.map((e) => {
    if (e.id !== back.entry || !e.switched) return e;
    const { back: _was, ...switched } = e.switched;
    return { ...e, switched: back.id ? { ...switched, back: back.id } : switched };
  });
  return { ...h, entries };
}

export async function writeState(session: WritesHost, next: ProjectState, opts: PersistOptions): Promise<SessionEvent> {
  session.journalInPlace = false;
  // Frozen now, as it will be once it is the project: generated and serialized as it will stay.
  frozen(next);
  // A state whose theme is not available here would be generated from the wrong pack.
  const pin = themePinProblem(next);
  if (pin) throw new Error(pin);
  // Generate first: a generator failure must not leave canonical documents half-published.
  // One day for both (#4227), which the files on disk list dated entries on once they are written (publishGeneratedNow).
  const day = todayDate();
  // And one moment, which scheduled entries are on the website as of (#5504).
  const at = scheduleNow();
  const packs = packsGeneration();
  const generatingClean = perf.span('session.generate', { variant: 'clean' });
  const clean = session.generate(next, false, day, at);
  generatingClean();
  const generatingDev = perf.span('session.generate', { variant: 'dev' });
  const generated: Pregenerated = { clean, dev: session.generate(next, true, day, at), day, at, packs };
  generatingDev();
  // The documents the change rewrites, adds and removes: every document serialized, each compared with its last text.
  const finding = perf.span('session.changedDocs');
  const nextDocs = stateToDocs(next);
  const rewritten: Array<[string, string]> = [];
  for (const [path, content] of nextDocs) if (session.docs.get(path) !== content) rewritten.push([path, content]);
  const removed: Array<[string, string]> = [];
  for (const [path, prev] of session.docs) if (!nextDocs.has(path)) removed.push([path, prev]);
  finding({ docs: nextDocs.size, changed: rewritten.length + removed.length });
  const changed: Record<string, { before: string | null; after: string | null }> = {};
  const writes: Array<{ path: string; blob: string; content: string; before: string | null }> = [];
  const deletes: Array<{ path: string; before: string }> = [];
  // Every version this change's journal and History step name, by hash, each once: looked for together below.
  const named = new Map<string, string>();
  const blobOf = (content: string) => {
    const h = sha(content);
    if (!named.has(h)) named.set(h, content);
    return h;
  };
  for (const [path, content] of rewritten) {
    const prev = session.docs.get(path);
    changed[path] = { before: prev === undefined ? null : blobOf(prev), after: blobOf(content) };
    writes.push({ path, blob: changed[path].after!, content, before: changed[path].before });
  }
  for (const [path, prev] of removed) {
    changed[path] = { before: blobOf(prev), after: null };
    // A file already gone (#1540) is History's to put back, never the journal's to remove: a file put back there
    // before an interrupted save is finished is kept.
    if (!opts.absent?.has(path)) deletes.push({ path, before: changed[path].before! });
  }
  // A batch saved as steps (CommitOptions.steps): each step goes from the documents the one before it left to its own,
  // every version stored with this change for Undo and Redo to find. A step that changed nothing records nothing.
  const stepped: Array<{ docs: HistoryEntry['docs']; coalesceKey: string }> = [];
  if (opts.stepStates) {
    let from = session.docs;
    for (const [i, state] of opts.stepStates.entries()) {
      const to = state === next ? nextDocs : stateToDocs(frozen(state));
      const docs: HistoryEntry['docs'] = {};
      for (const path of new Set([...from.keys(), ...to.keys()])) {
        const b = from.get(path);
        const a = to.get(path);
        if (b !== a) docs[path] = { before: b === undefined ? null : blobOf(b), after: a === undefined ? null : blobOf(a) };
      }
      if (Object.keys(docs).length) stepped.push({ docs, coalesceKey: opts.steps![i] });
      from = to;
    }
    // A document a step changes and a later one puts back is written again as it is: its journal checks it is still
    // that, as late as any write is checked and when a save is finished on reopening, so its steps undo from there.
    for (const path of new Set(stepped.flatMap((st) => Object.keys(st.docs)))) {
      const content = nextDocs.get(path);
      if (Object.hasOwn(changed, path) || content === undefined) continue;
      const blob = blobOf(content);
      writes.push({ path, blob, content, before: blob });
    }
  }
  // An edit saved into a waiting run's checkpoint (#1281) is the author's step from that checkpoint: what the run
  // changed before it is the run's own, recorded when the run finishes, from the checkpoint the edit leaves.
  const run = opts.rebaseRun ? session.activeRun : null;
  if (opts.rebaseRun && !run) throw new Error('That AI request is no longer running.');
  const rebased = opts.rebaseRun ? stateToDocs(frozen(opts.rebaseRun)) : null;
  const step: HistoryEntry['docs'] = {};
  if (run && rebased)
    for (const path of new Set([...run.before.keys(), ...rebased.keys()])) {
      const b = run.before.get(path);
      const a = rebased.get(path);
      if (b !== a) step[path] = { before: b === undefined ? null : blobOf(b), after: a === undefined ? null : blobOf(a) };
    }
  // The versions named that are not stored yet: stored with the journal. Saves and sweeps take turns (serialize), so
  // none found here is swept before the journal or History that names it is on disk.
  const blobs = await unstoredBlobs(session, named);
  // Authored sources go before the definitions that name them, so a component's definition is never missing
  // beside its source part way through a delete: recovery can then tell that from a definition deleted outside.
  // Entries go before their collection's settings for the same reason: an entry is never left without the collection
  // it belongs to, which reading the project would refuse.
  // A source's converter goes before its settings, which name it.
  const deleteRank = (p: string) =>
    CUSTOM_SOURCE_RE.test(p) || converterPathOf(p) !== null ? 0 : collectionPathOf(p)?.entryId !== undefined ? 1 : 2;
  deletes.sort((a, b) => deleteRank(a.path) - deleteRank(b.path));
  // A change worked out from the whole project (a theme update or switch, a format update) also depends on files it
  // does not write: what builds on a component, what its placements hold. One changed outside the app since it was
  // read (an edit the watcher has not delivered yet) makes those checks stale, so the change waits for it. The
  // manifest says nothing they read, and the watcher does not see it change. The files it writes are checked after
  // this, last, so an edit to one of them while this reads is still caught.
  if (opts.wholeProject) {
    // Files held in conflict are SiteOrigin Studio's version until settled, whatever is on disk.
    const unloaded = await session.unloadedEdit(
      new Set([...Object.keys(changed), MANIFEST, ...session.pending.keys(), ...(opts.absent ?? [])])
    );
    if (unloaded) throw new DiskConflictError(unloaded, true);
  }
  // A change to an entry is allowed by its collection's settings, which it may not write (a synced collection's
  // entries are read-only): one changed outside the app since it was read makes the change wait for it.
  // So is a step of one saved as steps (CommitOptions.steps) that a later step puts back as it was.
  const touched = new Set([...Object.keys(changed), ...stepped.flatMap((st) => Object.keys(st.docs))]);
  const settings = new Set(
    [...touched].flatMap((p) => (collectionPathOf(p)?.entryId !== undefined ? [collectionDocPath(collectionPathOf(p)!.collectionId)] : []))
  );
  for (const path of settings)
    if (!Object.hasOwn(changed, path) && !sameContent(path, await session.diskContent(path), session.docs.get(path) ?? null))
      throw new DiskConflictError(path, true);
  // Never overwrite a newer version on disk (for example an edit the file watcher has not delivered yet). A file
  // that already holds exactly what this change leaves there (a source kept when its definition was deleted
  // outside the app, say) is not overwritten by it.
  const unchangedOnDisk = async (path: string) => {
    const disk = await session.diskContent(path);
    // Still gone, and nothing else: a file back there (even as it was) is never removed with the component.
    if (opts.absent?.has(path)) {
      if (disk === null && !nextDocs.has(path)) return true;
      throw new DiskConflictError(path);
    }
    const target = nextDocs.get(path);
    const already =
      (!session.activeRun || !!opts.checkpointRun) && target !== undefined && disk !== null && sameContent(path, disk, target);
    if (!sameContent(path, disk, session.docs.get(path) ?? null) && !already) throw new DiskConflictError(path);
    return true;
  };
  // So is a file a step changes and a later one puts back: its steps are Undo's to take back from what is there.
  // Checked here, before the change does anything, a conflict leaves everything as it was (it is checked again as each
  // file is replaced, once something may have been).
  for (const path of touched)
    await unchangedOnDisk(path).catch((e: unknown) => {
      throw e instanceof DiskConflictError ? new DiskConflictError(e.path, true) : e;
    });
  // The project files an Undo or Redo moves with its documents hold what it starts from, or nothing is written.
  for (const f of opts.runFiles ?? [])
    if ((await readRunFile(session.dir, f.path).then(runFileHash, () => undefined)) !== f.from) throw new DiskConflictError(f.path, true);
  // An AI run's marker names the version it is leaving each file at, which is stored before the marker names it.
  if (session.activeRun) {
    await session.storeBlobs(blobs);
    blobs.clear();
    // The marker an edit saved into the checkpoint leaves goes with its journal instead: until that is on disk, a crash
    // restores the checkpoint without it, and the files without it are still the run's own. A run's History step is
    // the author's: its marker already names nothing (stepHistoryForRun).
    if (!rebased && !opts.checkpointRun) await session.writeRunMarker(nextDocs);
  }
  const rebasedMarker = run && rebased ? await session.runMarker(rebased, nextDocs) : undefined;
  const runMarker = rebasedMarker?.marker;
  // Whose change it is (#5168), which its step records (HistoryEntry.branch). A change the app makes on its own (source
  // 'system': a reload, a background copy, a record of an export) or a live guest's is no conversation's, unless it
  // names one.
  const nobody = opts.source === 'system' || !!opts.guestName || !!opts.guestGrant;
  // A conversation named before another's design was put on the site (#5170) is not where the change lands now.
  const branchHolds = opts.branch !== undefined && (opts.branchAt === undefined || opts.branchAt === session.checkouts);
  const said = branchHolds ? opts.branch : nobody ? null : askedBranch(session, session.checkouts);
  // Nor is one named as a request began (branchAt, or the conversation it was asked in) that has since let another take
  // the site as it was, once that one has changed it: the change lands on that one's design, and is that one's.
  const early = branchHolds ? opts.branchAt !== undefined : !nobody;
  const asked =
    early && typeof said === 'string' && said !== session.branchOwner && !(await session.headIsDesign(said, session.docs))
      ? undefined
      : said;
  const owner = opts.checkpointRun ? session.activeRun?.conversationId : asked !== undefined ? asked : session.branchOwner;
  const planOpts = { ...opts, savedAs: owner };
  // The undo position is part of the change: planned now, journaled with the documents, installed with them. A change
  // folded into History (amendHistory) is journaled with the History it leaves too.
  let planned: { history: HistoryFile; pruned: boolean; entryId: string | undefined } | null = rebased
    ? Object.keys(step).length
      ? session.planHistory(step, planOpts, session.revision + 1)
      : null
    : opts.stepStates
      ? stepped.length
        ? session.planHistory(stepped, planOpts, session.revision + 1)
        : null
      : opts.history !== false && (Object.keys(changed).length || opts.notes?.length)
        ? session.planHistory(changed, planOpts, session.revision + 1)
        : opts.cursor !== undefined
          ? {
              history: withNotesPending(switchedBack({ ...session.history, cursor: opts.cursor }, opts.switchedBack), opts.notesPending),
              pruned: false,
              entryId: undefined
            }
          : opts.amendHistory && Object.keys(changed).length
            ? { history: amendedHistory(session.history, changed), pruned: false, entryId: undefined }
            : null;
  // The conversation branch the change belongs to (#5168) moves its head to the project as the change commits it, in
  // the same journal as its documents: the open conversation's (or the one the change names) for an author's change,
  // the run's own for a run's History step. A run's provisional work moves none, nor does a change that names none
  // (an AI request's rollback, which commits nothing). A save that changes no document moves none either: the head
  // is where the branch's own changes left it, not wherever the canvas stands.
  const moves = run && rebased ? Object.keys(step).length > 0 : Object.keys(changed).length > 0;
  const branchDocs = !moves ? null : opts.checkpointRun ? nextDocs : run && rebased ? rebased : session.activeRun ? null : nextDocs;
  // An AI request's own conversation, whose transcript is saved only as the request ends (an undo or a restore it
  // takes for the author), becomes a branch without its file.
  const live = !!owner && owner === session.activeRun?.conversationId;
  const branched = branchDocs && owner ? await session.advanceBranch(planned?.history ?? session.history, owner, branchDocs, live) : null;
  if (branched) planned = planned ? { ...planned, history: branched } : { history: branched, pruned: false, entryId: undefined };
  // Saved as the site's owner's, its design is the owner's own from now (#5170): its head moved to it, or was it already.
  const known =
    !!branched ||
    (!!branchDocs && !!owner && owner === session.branchOwner && session.ownerUnknown && (await session.headIsDesign(owner, branchDocs)));
  // A step another conversation made, taken back or put back while one that took the site as it was holds it: that
  // conversation's branch goes with the site too, from the design it held (CommitOptions.follows).
  if (moves && opts.follows && opts.follows !== owner) {
    const followed = await session.followBranch(planned?.history ?? session.history, opts.follows, session.docs, nextDocs);
    if (followed) planned = planned ? { ...planned, history: followed } : { history: followed, pruned: false, entryId: undefined };
  }
  // Each step it records says whose it is (HistoryEntry.branch), and History whose the site is from now on: the one a
  // switch gives it to, or the one holding it.
  if (planned) stepsSavedAs(planned.history, session.history, planned.entryId, owner);
  const holder = opts.holder ?? session.branchOwner;
  // Handed to no conversation (#5406): History names none, so a reopened project never names the one that had it.
  if (planned && opts.arrivesUnknown !== undefined && !opts.holder) {
    const { holder: _was, ...rest } = planned.history;
    planned = { ...planned, history: rest };
  } else if (planned && holder && planned.history.holder !== holder) planned = { ...planned, history: { ...planned.history, holder } };
  const journaled = !!(writes.length || deletes.length || planned || opts.runFiles?.length);
  // A guard (CommitOptions.guard) is asked now, and again as the journal is about to take its place: the last moment
  // the change can be turned away whole, with nothing of it on disk but its blobs.
  const guard = opts.guard;
  const stillAllowed = () => {
    const refused = guard?.(next);
    if (refused) throw new GuardRefusal(refused);
    return true;
  };
  stillAllowed();
  // A page this change empties, or takes more than half the nodes of, is kept as it is on disk first (#4572), each
  // copy flushed before the journal that could finish the change takes its place. Best-effort: never stops the save.
  // A page whose file is already gone has nothing on disk to keep.
  const wiped = wipedPages(session.state, next, Object.keys(changed)).filter((p) => !opts.absent?.has(p.path));
  if (wiped.length) await keepPageCopies(session.dir, wiped, session.docs);
  let changedFiles: string[];
  // Files replaced or removed so far: a change stopped before the first one has changed nothing on disk.
  let installed = 0;
  // The documents, History and revision of this change, written and flushed beside their paths before they replace them.
  let staged: StagedWrite[] = [];
  // Whether this change's journal may be on disk: from the moment it is about to take its place.
  let journalPlaced = false;
  // A document refused as the documents were staged, before any was written (WriteRefused).
  let refusedStaging: WriteRefused | null = null;
  let event!: SessionEvent;
  // What a listener of the announcement threw, raised once the save is done, as it was when the save announced last.
  let unheard: { error: unknown } | null = null;
  try {
    // Journal first, then replace files. Each durable file is written and flushed beside its path, several at once,
    // before any takes its place, so their flushes overlap; a folder is flushed once for all the files renamed in it.
    // A batch with many or large new versions (a sync of a whole collection) stores them first, as a smaller journal
    // is quicker to write than they are; it carries the rest.
    if (blobs.size > CARRIED_VERSIONS || [...blobs.values()].reduce((n, c) => n + c.length, 0) > CARRIED_BYTES) {
      await session.storeBlobs(blobs);
      blobs.clear();
    }
    if (journaled)
      await session.placeJournal(
        {
          writes: writes.map(({ path, blob, before }) => ({ path, blob, before })),
          deletes,
          history: planned?.history,
          revision: session.revision + 1,
          ...(runMarker ? { runMarker } : {}),
          ...(opts.runFiles?.length ? { runFiles: opts.runFiles.map(({ path, from, to }) => ({ path, from, to })) } : {}),
          ...(blobs.size ? { versions: Object.fromEntries(blobs) } : {})
        },
        async () => {
          journalPlaced = true;
          return stillAllowed();
        }
      );
    try {
      // A code component's source the preview watches is replaced with the files generated from it, in one update.
      changedFiles = await session.publishing(async () => {
        // The documents, flushed together once the journal that can finish them is on disk.
        staged = await stageWrites(
          writes.map((w) => ({ path: safeJoin(session.dir, w.path), data: w.content })),
          { within: session.dir }
        ).catch((e: unknown) => {
          // Refused before any of it was written (a read-only document, say): nothing of the change is on disk.
          if (e instanceof WriteRefused) refusedStaging = e;
          throw e;
        });
        // Each file is checked again just before it is replaced or removed: one saved outside the app since the check
        // above (while the journal was being written) is never replaced unseen.
        for (const [i, w] of writes.entries()) {
          // One saved outside the app while its rename waited to be tried again is kept, as one the check found is.
          await staged[i]
            .replace(() => unchangedOnDisk(w.path))
            .catch((e: unknown) => {
              throw e instanceof RenameConflict ? new DiskConflictError(w.path) : e;
            });
          session.landing?.add(w.path);
          installed++;
        }
        // Still gone, checked again just before the documents that named it are removed.
        for (const path of opts.absent ?? []) if (Object.hasOwn(changed, path)) await unchangedOnDisk(path);
        for (const d of deletes) {
          await unchangedOnDisk(d.path);
          // A collection's settings go only once none of its entries is left: one added outside the app since this change
          // read the project (while its journal took its place, say) would be left without its collection, which stops
          // the project opening (#6486). The save stops before them, its journal kept: finishing it keeps them.
          const settingsOf = collectionPathOf(d.path);
          const arrived = settingsOf && settingsOf.entryId === undefined ? await entryOnDisk(session.dir, settingsOf.collectionId) : null;
          if (arrived) throw new EntryArrivedError(arrived);
          await session.removeCanonical(d.path);
          session.landing?.add(d.path);
          installed++;
        }
        // The documents, their undo position and the revision change together, before the generated files are
        // written: a snapshot taken while those land (which can take a second on Windows) never shows the new
        // documents beside the History and revision of the step before, which would show one step too few to undo.
        session.carryChecks(session.state, next, Object.keys(changed));
        session.state = next;
        session.docs = nextDocs;
        // An AI request's own changes may yet be put back: only the author's count, as made or removed.
        if (!session.activeRun || run) session.noteFound(Object.keys(changed));
        // A switch's documents are another conversation's design (#5406): any snapshot from here on names whose they
        // are, not only once the site is handed over (its caller does that as this save returns).
        if (opts.holder && (opts.holder !== session.branchOwner || session.ownerUnknown)) session.arrivingOwner = opts.holder;
        // Handed to no conversation: told so with its documents, and whether any is known to have it.
        else if (opts.arrivesUnknown !== undefined) session.arrivingUnknown = opts.arrivesUnknown;
        // Counted as another design put on the site from the moment its documents are the project's.
        if (opts.designMoves) session.designPuts++;
        for (const w of writes) session.absentSources.delete(w.path);
        // The run's checkpoint holds the edit from now on, as its marker will once the journal is done.
        if (run && rebased && rebasedMarker) {
          run.before = rebased;
          run.beforeState = opts.rebaseRun!;
          run.written = rebasedMarker.written;
        }
        if (planned) session.history = planned.history;
        if (known && owner === session.branchOwner) session.ownerUnknown = false;
        session.revision++;
        // The run's History step is taken: it goes on from the project the step leaves, with nothing of its own yet.
        if (opts.checkpointRun && session.activeRun?.id === opts.checkpointRun)
          session.activeRun = { ...session.runCheckpoint(opts.checkpointRun, session.activeRun.conversationId), stepped: true };
        // A list found back meanwhile (by the preview, say) kept the run's checkpoint from before these.
        if (session.docsAtReturn) session.keepAtReturn();
        return session.publishGenerated(false, generated);
      });
      // The project files it moves with them, once the documents are in place: a crash from here on finishes them. An
      // endpoint brought back beside one made for its route since, or declarations whose names were kept, stay.
      const leavingFiles = new Set((opts.runFiles ?? []).filter((f) => f.to === null).map((f) => f.path));
      for (const f of opts.runFiles ?? []) {
        const namesKept =
          f.path === ENV_DECLARATIONS_FILE && (opts.runFiles ?? []).some((n) => n.path === ENV_NAMES_FILE && n.moved === false);
        const taken =
          f.from === null && f.to !== null && isApiEndpointFile(f.path) && (await session.routeTaken(f.path, leavingFiles)) !== null;
        f.moved = !namesKept && !taken && (await putRunFile(session.dir, f.path, f.from, f.text));
      }
      const files = changedFiles;
      const announce = () => {
        // This save reached the disk, so an earlier one that failed no longer describes the project.
        session.failedSave = null;
        event = {
          revision: session.revision,
          changedDocs: Object.keys(changed),
          changedFiles: files,
          label: opts.label,
          source: opts.source ?? 'user',
          entryId: planned?.entryId
        };
        perf.mark('session.changed', { revision: session.revision, docs: event.changedDocs.length, files: files.length });
        try {
          session.emit('changed', event);
        } catch (error) {
          unheard = { error };
        }
      };
      // A journaled change is committed now: its journal is on disk, so a crash from here on finishes it, and its
      // documents and the preview's files are in place. It is announced at once, so the editor need not wait for its
      // versions, History and revision to take their places and the journal to go; a failure to finish them still
      // says the project must be reopened. One with no journal has only its revision to record, so that comes first.
      if (journaled) announce();
      const listed = planned ? historyText(planned.history, session.revision) : null;
      if (listed !== null) session.ownList?.writing(listed);
      await session.finishSave(staged, [
        ...session.blobWrites(blobs),
        // A change that records History records its revision there (HistoryFile.revision): one file and folder fewer to flush.
        // Not over a list that came back since the save began (#6424): the change stands, its revision recorded alone.
        ...(listed !== null
          ? [
              {
                path: session.local('history', 'history.json'),
                data: listed,
                ...(session.ownList ? { still: () => listStillTaken(session, planned!.history) } : {})
              }
            ]
          : []),
        ...(runMarker ? [{ path: session.local('sessions', 'active-run.json'), data: toJson(runMarker) }] : []),
        ...(listed !== null && !session.ownList
          ? []
          : [{ path: session.local('state.json'), data: toJson({ revision: session.revision }) }])
      ]);
      // Read-only since, a list came back and this one was never written.
      if (listed !== null && !session.readOnly) session.listedRevision = session.revision;
      if (!journaled) announce();
    } finally {
      await Promise.all(staged.map((f) => f.discard()));
    }
    if (journaled) await removeDurable(session.local('journal.json'));
  } catch (e) {
    // Turned away by its guard before its journal took its place: nothing of it reached the project.
    if (e instanceof GuardRefusal) throw e;
    // Stopped by a file saved outside the app, or by a document it may not replace (WriteRefused: read-only, say) as
    // the documents were staged, before anything was replaced: nothing of this change is on disk, so its journal goes
    // and the project carries on (an AI request's own recovery marker is left to its rollback). An edit saved into a
    // run's checkpoint left the run's marker as it was, so that goes on too. A refusal once something has landed (a
    // run's endpoint, say) leaves the journal for reopening to finish.
    if (
      journaled &&
      installed === 0 &&
      (!session.activeRun || !!runMarker || !!opts.checkpointRun) &&
      (e instanceof DiskConflictError || (refusedStaging !== null && e === refusedStaging))
    ) {
      const cleared = await removeDurable(session.local('journal.json')).then(
        () => true,
        () => false
      );
      if (cleared) throw e;
    }
    // The journal on disk may now describe this change; a later save would replace it. Reopening finishes it. One
    // stopped before its journal could take its place left only versions no journal names: nothing to finish.
    if (journalPlaced) session.unsettled = true;
    throw e;
  }
  if (planned && (planned.pruned || --session.gcCountdown <= 0)) session.sweepSoon();
  // Set inside `announce`, which the compiler cannot follow.
  const listener = unheard as { error: unknown } | null;
  if (listener) throw listener.error;
  return event;
}

/**
 * Put a change's journal in place for good: flushed, renamed, its folder flushed. It carries the versions it names
 * that are not stored yet (`versions`), so nothing else need reach the disk before it. `beforeReplace` is asked as
 * the journal is about to take its place.
 */
export async function placeJournal(session: WritesHost, j: Omit<Journal, 'schemaVersion'>, beforeReplace: () => Promise<boolean>) {
  const [journal] = await stageWrites([{ path: session.local('journal.json'), data: journalText(session, j) }]);
  try {
    if (await journal.replace(beforeReplace)) session.journalInPlace = true;
    await syncStaged([journal]);
  } finally {
    await journal.discard();
  }
}

/**
 * The end of a save, once the preview has its update: the versions its journal carries, the History that names them
 * and the revision (`files`, flushed together) take their places after the documents (`documents`, in place already),
 * then every folder a file of the save was renamed in is flushed, together, before its journal goes. A file with a
 * `still` that says no as it is about to take its place is left out.
 */
export async function finishSave(
  session: WritesHost,
  documents: StagedWrite[],
  files: Array<{ path: string; data: string; still?: () => Promise<boolean> }>
) {
  const staged = await stageWrites(files);
  try {
    for (const [i, f] of staged.entries()) await f.replace(files[i].still);
    await syncStaged([...documents, ...staged]);
  } finally {
    await Promise.all(staged.map((f) => f.discard()));
  }
}

/**
 * Whether a save's History may take its place (listStillOwn). Where a list came back and the save has note changes still to
 * make (#2000), which are in no other file, the save is left unfinished instead: the next opening takes them from its
 * journal into that list (putHistory, session-conflicts.ts).
 */
async function listStillTaken(session: WritesHost, history: HistoryFile): Promise<boolean> {
  if (await session.listStillOwn()) return true;
  if (history.notesPending?.length) throw new Error(HISTORY_RETURNED);
  return false;
}

export async function writeJournal(
  session: WritesHost,
  j: Omit<Journal, 'schemaVersion'>,
  beforeReplace?: () => Promise<boolean>
): Promise<boolean> {
  // Asked again before each Windows rename retry too: the journal is the run's decision, and what decided it must hold.
  return atomicWrite(
    session.local('journal.json'),
    journalText(session, j),
    beforeReplace ? { beforeReplace, retryCheck: beforeReplace } : {}
  );
}

/** A journal as written: in a session that opened without History's file (#6424), it names the lists that are its own. */
function journalText(session: WritesHost, j: Omit<Journal, 'schemaVersion'>): string {
  return toJson({
    schemaVersion: SCHEMA_VERSION,
    ...j,
    ...(j.history && session.ownList ? { ownLists: session.ownList.hashes } : {})
  } satisfies Journal);
}

/**
 * The npm packages the project's package.json declares now (#1480), which a developer's code may import. Read when a
 * check needs them, so a package added or removed (in the app or outside it) counts from the next check on.
 */
export async function declaredPackages(session: WritesHost): Promise<Set<string>> {
  return declaredPackagesOf(await readIfExists(join(session.dir, 'package.json')).catch(() => null));
}

/**
 * Where the project uses the npm package `name` (#4633): its code components' code, its own code files under src/ and
 * package.json's scripts, as far as the scan's bounds let it read.
 */
export async function packageUsage(session: WritesHost, name: string): Promise<PackageUsage> {
  return usageOf(await scanPackageUsage({ dir: session.dir, appWrites: session.appWrites(), components: session.state.components }), name);
}

/**
 * Whether code in `state` finds a file of the project at `path` (CheckOptions.modules): a code component's source,
 * a file of the project's own on disk (never a folder) that the app never wrote nor holds a component's code in, or a file the app writes for
 * `writes` (the runtime helpers, the designs' files, the theme's font copies). A file the app wrote before is there
 * only while it still writes it, whatever is on disk now. The app's files are made only when an import reaches
 * past the others, once per resolver and state, unless `files` already holds them.
 */
export function projectModules(
  session: WritesHost,
  state: ProjectState,
  files?: Map<string, string>,
  writes: ProjectState = state
): (path: string) => boolean {
  const sources = componentSources(state.components);
  const saved = componentSources(session.state.components);
  let made: Set<string> | null | undefined = files
    ? new Set([...files.keys(), ...packFileCopies(writes, session.generation).map((c) => c.path)])
    : undefined;
  return (path) => {
    if (sources(path) !== undefined) return true;
    // A code component's file is the app's too: it goes with the component.
    if (!Object.hasOwn(session.generated.files, path) && saved(path) === undefined) {
      try {
        if (statSync(safeJoin(session.dir, path)).isFile()) return true;
      } catch {
        // Not a file of the project's own: the app may still write one there.
      }
    }
    made ??= session.writtenFiles(writes);
    // A project that cannot be generated is refused by its save, which says why; no import is blamed for it.
    return made === null || made.has(path);
  };
}

/**
 * Whether the app writes a project-relative path or holds it as its own, for the code workspace (#1483): anything in
 * src/lib/siteorigin/, a file it generated or is generating, one its next publication writes for the project as it is
 * now (a page added since takes its route), and a code component's file. A server hook of the project's own (as
 * publication finds it, ownServerHook) is the project's. Names are compared folded, as a disk that ignores case
 * compares them. When the project cannot be generated, so what it writes cannot be said, every path is the app's.
 */
export function appWrites(session: WritesHost): (path: string) => boolean {
  const claimed = [...Object.keys(session.generated.files), ...Object.keys(session.generated.pending ?? {})];
  const written = session.writtenFiles(session.state);
  const hook = session.ownServerHook();
  const sources = componentSources(session.state.components);
  const app = new Set([...claimed, ...(written ?? [])].map(foldName));
  return (path) => {
    if (isAppCodePath(path) || written === null) return true;
    if (hook !== undefined && foldName(hook) === foldName(path)) return false;
    return app.has(foldName(path)) || sources(path) !== undefined;
  };
}

/**
 * The project's own server hook (#2798), as publication finds it (ownServerHook): its path, or undefined when the site
 * runs only the hook SiteOrigin Studio generates, which every site has and which needs no server of its own.
 */
export function ownServerHook(session: WritesHost): string | undefined {
  return ownServerHookOf(
    session.dir,
    Object.hasOwn(session.generated.files, SERVER_HOOK_FILE) || Object.hasOwn(session.generated.pending ?? {}, SERVER_HOOK_FILE)
  );
}

/** The files the app writes for `state`, or null when it cannot be generated; kept per state, as states never change. */
export function writtenFiles(session: WritesHost, state: ProjectState): Set<string> | null {
  const known = session.written.get(state);
  if (known !== undefined) return known;
  let files: Set<string> | null;
  try {
    files = new Set([...session.generate(state, false).keys(), ...packFileCopies(state, session.generation).map((c) => c.path)]);
  } catch {
    files = null;
  }
  session.written.set(state, files);
  return files;
}

/**
 * projectModules for code being edited and not yet saved (the code editor's check, as it types): the project as it
 * is, with the draft as the code of the component it edits. What the app writes is read from the project as it is
 * (made once per saved state), and only for an import that finds nothing there, from the project with the draft in
 * it: what the app writes can hang on the code itself (the search helper is written once a component searches).
 * A new component's draft stands in under a name of its own, which no import may find.
 */
export function draftModules(session: WritesHost, source: string, definitionId?: string): (path: string) => boolean {
  const was =
    definitionId !== undefined && Object.hasOwn(session.state.components, definitionId)
      ? session.state.components[definitionId]
      : undefined;
  const own = was?.kind === 'code';
  const stand = `${CUSTOM_DIR}/.draft-check.svelte`;
  const def: ComponentDefinition = own
    ? { ...was!, source }
    : {
        schemaVersion: SCHEMA_VERSION,
        id: 'code.draft-check',
        componentId: 'project.draft-check',
        contractVersion: 1,
        kind: 'code',
        owner: 'project',
        name: 'Draft',
        description: '',
        category: 'custom',
        tags: [],
        properties: {},
        parts: { root: { nodeId: 'root', label: 'Root' } },
        source,
        sourcePath: stand
      };
  const draft: ProjectState = { ...session.state, components: { ...session.state.components, [def.id]: def } };
  const base = own ? draft : session.state;
  const now = session.projectModules(base, undefined, session.state);
  let drafted: ((path: string) => boolean) | undefined;
  return (path) => now(path) || (path !== stand && (drafted ??= session.projectModules(base, undefined, draft))(path));
}

/** Every generated file for `state`, reusing what earlier generations made from inputs that are unchanged. */
export function generate(session: WritesHost, state: ProjectState, instrument: boolean, today?: string, at?: number): Map<string, string> {
  const files = generateProject(
    state,
    { instrument, ...(today ? { today } : {}), ...(at !== undefined ? { at } : {}) },
    session.generation
  );
  // How long the generation cache spent finding which files' inputs are unchanged (src/generator/cache.ts).
  if (perf.on)
    perf.mark('session.generateCheck', {
      variant: instrument ? 'dev' : 'clean',
      ms: session.generation.checkMs,
      files: session.generation.checked,
      looked: session.generation.looked,
      derived: session.generation.derived
    });
  return files;
}

/**
 * The website's files for the project as it is now (the clean variant, which the build checks compile), made through
 * the generation cache every save and publication shares: only what changed since the last generation is made again.
 */
export function websiteFiles(session: WritesHost): Map<string, string> {
  return session.generate(session.state, false);
}

/** `generate`, timed as a save's generations are (writeState), for a publication that generates its own. */
export function generateTimed(
  session: WritesHost,
  state: ProjectState,
  instrument: boolean,
  today?: string,
  at?: number
): Map<string, string> {
  const generating = perf.span('session.generate', { variant: instrument ? 'dev' : 'clean' });
  const files = session.generate(state, instrument, today, at);
  generating();
  return files;
}

/**
 * The hash a generated file's bytes had when last read, while its stat is still what it was then: looking costs a
 * stat, never a read, and nothing when the path's containment check just saw the file (`looked`, from
 * safeJoinLooking). Undefined when the file has to be read to be known.
 */
export async function seenHash(session: WritesHost, abs: string, looked?: Looked): Promise<string | undefined> {
  const seen = session.seenOnDisk.get(abs);
  if (!seen) return undefined;
  let st = looked;
  if (st === undefined) {
    perf.count('files.stats');
    st = await fs.stat(abs, { bigint: true }).catch(() => null);
  }
  return st && stampOf(st) === seen.stamp ? seen.hash : undefined;
}

/**
 * What is at a generated file's path now: the SHA-256 of its bytes, null when nothing is there, or UNREADABLE when
 * something is there that cannot be read as it is (no access, a folder or pipe, a file swapped under every read),
 * which is someone else's and never passes for missing. `stamp` is the path's stat the hash belongs to, so a
 * decision made on it can be checked again just before it is acted on. Stats are only ever compared with stats
 * taken the same way (path with path, handle with handle), since the two can differ in form on some systems.
 * Remembered by its stat when it can stand for its bytes.
 */
export async function readHash(
  session: WritesHost,
  abs: string,
  keep?: (bytes: Buffer) => void
): Promise<{ hash: string | null; stamp: string | null }> {
  session.seenOnDisk.delete(abs);
  for (let attempt = 0; attempt < 3; attempt++) {
    const started = Date.now();
    const before = await lookAt(abs);
    if (before === 'missing') return { hash: null, stamp: null };
    if (before === 'failed') return { hash: UNREADABLE, stamp: null };
    const read = await readFileAt(abs);
    if (read === 'failed') return { hash: UNREADABLE, stamp: null };
    if (read === 'missing' || read === 'changed') continue;
    // The path still reaches the file that was read, and its stat did not change meanwhile. Where a path's stat and a
    // handle's are taken the same way (everywhere but Windows), they must name the same file too.
    const after = await lookAt(abs);
    if ((await handleStamp(abs)) !== read.stamp || typeof after === 'string' || stampOf(after) !== stampOf(before)) continue;
    if (process.platform !== 'win32' && stampOf(before) !== read.stamp) continue;
    const hash = sha(read.bytes);
    perf.count('files.hashed');
    perf.count('files.hashedBytes', read.bytes.length);
    const stamp = stampOf(before);
    if (statTrusted(before, started, session.settleMs)) session.seenOnDisk.set(abs, { stamp, hash });
    keep?.(read.bytes);
    return { hash, stamp };
  }
  // Changing under every read: someone else is writing it.
  return { hash: UNREADABLE, stamp: null };
}

/**
 * Run `fn`, which replaces files the preview shows, with the preview's hot updates held, so it takes what `fn`
 * changes (each noted in `landing`) as one update once `fn` is done. Inside another such run, `fn` is part of it.
 */
export async function publishing<T>(session: WritesHost, fn: () => Promise<T>): Promise<T> {
  if (session.landing || !session.previewHold) return fn();
  const landing = new Set<string>();
  session.landing = landing;
  let release: ((files: string[]) => void) | null = null;
  try {
    release = await session.previewHold().catch(() => null);
    return await fn();
  } finally {
    if (session.landing === landing) session.landing = null;
    // Also after a publication that stopped part way: the preview then shows what is on disk, as reopening would.
    release?.([...landing]);
  }
}

/**
 * Regenerate derived files. Files edited externally since the last generation are preserved and reported. An
 * opening's publication (`reopen`) first tries the record the last publication left (reopen-record.ts): when it proves
 * this would change nothing, nothing is generated or read back, and the trace says so (`reopen: 'hit'`).
 */
export function publishGenerated(session: WritesHost, initial: boolean, pre?: Pregenerated, reopen = false): Promise<string[]> {
  let outcome: 'hit' | 'full' | undefined;
  return session.publishing(
    timed(
      'session.publish',
      async () => {
        if (reopen) {
          outcome = (await reopenPublished(session, CLEAN_HASHES).catch(() => false)) ? 'hit' : 'full';
          if (outcome === 'hit') return [];
        }
        return session.publishGeneratedNow(initial, pre);
      },
      (files) => ({ initial, changed: files?.length ?? null, ...(outcome ? { reopen: outcome } : {}) })
    )
  );
}

export async function publishGeneratedNow(session: WritesHost, initial: boolean, pre?: Pregenerated): Promise<string[]> {
  // The icons the project holds, taken as the set for it when the record of them says they are that very drawing (an
  // opening that took the record of its publication left this to the first one after it). The website's icons are
  // drawn in the media worker while this generates and checks the files (on opening, when none are kept yet, that
  // takes as long as everything else here); they are waited for below, as before.
  const recalled = await session.recallSiteIcons();
  if (!pre) await session.siteIcons.prepare(session.dir, session.state, recalled);
  // The day the files list dated entries on (#4227), one for both, theirs on disk once they are all in place below.
  const day = pre?.day ?? todayDate();
  // The moment they publish scheduled entries as of (#5504), one for both too.
  const at = pre?.at ?? scheduleNow();
  // The packs the files are generated under: a record of them is kept only while those are still the packs.
  const packs = pre?.packs ?? packsGeneration();
  const clean = new Map(pre?.clean ?? session.generateTimed(session.state, false, day, at));
  const dev = new Map(pre?.dev ?? session.generateTimed(session.state, true, day, at));
  const devRoot = session.local('cache', 'dev');
  const changedFiles: string[] = [];
  const prev = session.generated.files;
  const inflight = session.generated.pending ?? {};
  const known = (path: string) => !!prev[path] || !!inflight[path];
  // A file there that already is what is generated now is this app's too, unclaimed or not (a manifest set aside as
  // damaged, #6421): never taken for one of the author's, which would leave its generated server hook or route out.
  const generatedHere = (path: string) => {
    if (known(path)) return true;
    const content = clean.get(path);
    if (content === undefined) return false;
    const bytes = typeof content === 'string' ? Buffer.from(content) : content;
    try {
      // Only a plain file of the same size is read: never a pipe, which would block.
      const abs = safeJoin(session.dir, path);
      const st = statSync(abs, { throwIfNoEntry: false });
      return !!st?.isFile() && st.size === bytes.length && readFileSync(abs).equals(bytes);
    } catch {
      return false;
    }
  };
  // SvelteKit runs one server hook: a project with its own keeps it, and the generated one is left out. The site's
  // server hook is still written to the library, for the project's own to run (see generateServerHook); one that
  // does not leaves the not-found page with the addresses it was built with, and pages without their languages, which
  // the export of the website says.
  const hook = ownServerHookOf(session.dir, generatedHere(SERVER_HOOK_FILE)) ?? null;
  if (hook) for (const files of [clean, dev]) files.delete(SERVER_HOOK_FILE);
  // A page served as plain HTML says so in a route module of its own (generator/static-pages.ts). A page with route
  // files of the project's own runs as they say instead (see ownRouteFiles), its preview's copy of the module gone too.
  const pageModules = [...clean].filter(([, content]) => STATIC_PAGE_MODULES.includes(content)).map(([path]) => path);
  const kept: string[] = [];
  const hasOwnRoute = ownRouteFiles(session.dir, generatedHere);
  for (const path of pageModules) {
    if (!hasOwnRoute(path)) continue;
    for (const files of [clean, dev]) files.delete(path);
    await fs.rm(safeJoin(devRoot, path), { force: true });
    kept.push(path);
  }
  const ours = (path: string, hash: string | null) => hash !== null && (hash === prev[path] || hash === inflight[path]);
  const nextFiles: Record<string, string> = {};
  const authored = new Set(stateToAuthoredSources(session.state).keys());
  const hashes = new Map<string, { content: string | Buffer; hash: string }>();
  const hashOf = (abs: string, content: string | Buffer) => {
    const was = session.contentHashes.get(abs);
    const cached = !!was && was.content === content;
    const hash = cached ? was!.hash : sha(content);
    if (!cached) {
      perf.count('files.hashed');
      if (perf.on) perf.count('files.hashedBytes', typeof content === 'string' ? Buffer.byteLength(content) : content.length);
    }
    hashes.set(abs, { content, hash });
    return hash;
  };
  session.conflicts = session.conflicts.filter((c) => c.kind !== 'generated');
  session.lateConflict = false;
  /** Files this app wrote that were edited outside it: a design's own may become a code component (see below). */
  const edited = new Set<string>();
  // The publication's stretches, one after another, for the benchmark's traces.
  let stretch = perf.span('session.publish.copies');
  const next = (name: string, attrs?: Parameters<typeof perf.span>[1]) => {
    stretch();
    stretch = perf.span(name, attrs);
  };
  // The theme's font files are copied from its pack beside the generated text, under the same ownership rules.
  const copies = new Map<string, string | Buffer>();
  const fonts = packFileCopies(session.state, session.generation).filter((c) => !authored.has(c.path) && !clean.has(c.path));
  /** Copies taken from the pack's bytes the last publication held rather than read from the pack now (see below). */
  const held = new Map<string, PackFileCopy>();
  /** Something this publication could not do now and left as it was: no record of it is kept for the next opening. */
  let heldBack = false;
  /** A pack that cannot supply a copy costs that font's update, not the save. */
  const uncopied = async (c: PackFileCopy, e: unknown) => {
    heldBack = true;
    // A copy already in the project stays, still claimed, so it is neither replaced nor removed as obsolete.
    console.warn(`Not copying ${c.path}: ${(e as Error).message}`);
    // Only a copy that already is the pack's validated file is kept: another theme's file of the same name is not.
    // A copy that cannot be read stays claimed, so it is never removed and a missing one is still noticed.
    if (!known(c.path)) return;
    // Checked again on its own: the pack was being read meanwhile.
    const disk = await readBytesIfExists(safeJoin(session.dir, c.path));
    const h = disk === null ? null : sha(disk);
    if (h === null) nextFiles[c.path] = prev[c.path] ?? inflight[c.path];
    else if (ours(c.path, h) && h === packFileInfo(c.pack, c.file, c.digest)?.sha256) nextFiles[c.path] = h;
  };
  for (const c of fonts) {
    // Published last time from bytes that hash to what the pack lists for it now: the pack's validated bytes, held
    // since. While the copy on disk is still those bytes (found below), the pack is not read, nor its bytes hashed,
    // again; a copy that is anything else is decided only once the pack has been read and checked, as ever.
    // Named as the check below names it (safeJoinLooking): `resolve` is what it comes to for any path it accepts.
    const was = session.contentHashes.get(resolvePath(session.dir, c.path));
    if (was?.content !== undefined && was.hash === packFileInfo(c.pack, c.file, c.digest)?.sha256) {
      copies.set(c.path, was.content);
      held.set(c.path, c);
      continue;
    }
    try {
      copies.set(c.path, await readPackFile(c.pack, c.file, c.digest));
    } catch (e) {
      await uncopied(c, e);
    }
  }
  // The website's icons are drawn from the favicon (or the monogram) beside the generated text, under the same rules.
  // A set that cannot be made now costs the icons' update, not the save: icons already claimed stay, still claimed,
  // so they are neither replaced nor removed as obsolete. A file of someone else's at an icon's path is still named.
  next('session.publish.icons');
  const icons = await session.siteIcons.make(session.dir, session.state);
  session.iconsAsked = icons.key;
  for (const path of SITE_ICON_PATHS) {
    if (authored.has(path) || clean.has(path)) continue;
    const made = icons.files?.get(path);
    if (made) {
      copies.set(path, made);
      continue;
    }
    // A file there that this app never wrote is someone else's, whatever it holds: named, never read.
    const abs = safeJoin(session.dir, path);
    if (!known(path)) {
      // Anything there but nothing at all, including what cannot be looked at, counts as there.
      perf.count('files.stats');
      const there = await fs.lstat(abs).then(
        () => true,
        (e: NodeJS.ErrnoException) => e.code !== 'ENOENT'
      );
      if (!initial && there)
        session.conflicts.push({
          path,
          reason: 'Generated file would replace a file that SiteOrigin Studio did not create. Move or delete that file, then restore.',
          kind: 'generated'
        });
      continue;
    }
    // One of this app's is kept as it is: claimed as whichever of its own versions is there (a publication that
    // stopped part way may have left the newer one), named when it is neither, and still claimed when it has gone.
    const { hash } = await session.readHash(abs);
    if (hash !== null && ours(path, hash)) nextFiles[path] = hash;
    else {
      nextFiles[path] = prev[path] ?? inflight[path];
      if (hash !== null)
        session.conflicts.push({
          path,
          reason:
            hash === UNREADABLE
              ? UNREADABLE_REASON
              : 'Generated file was edited outside SiteOrigin Studio. Restore it to resume generation.',
          kind: 'generated'
        });
    }
  }
  next('session.publish.check');
  // Looked at together, in one pass that checks each folder on the way once: a file unchanged on disk since it was
  // last read is not read again. A file is checked again, on its own, just before it is replaced or removed.
  const projectFiles = [...copies, ...clean].filter(([path]) => !authored.has(path));
  const projectPass = new FolderPass();
  const project = projectFiles.map(([path, content]) => ({ path, content, ...safeJoinLooking(session.dir, path, projectPass) }));
  const seen = await inBatches(project, (f) => session.seenHash(f.abs, f.st));
  // Decide first which project files are someone else's now, so no editor variant shadows them in the preview.
  const plan: Array<{ path: string; content: string | Buffer; hash: string; stamp: string | null }> = [];
  /** Files generated where a file of the project's own is, which gives way to it unnamed (yieldsToOwnFile). */
  const yielded: Published['yielded'] = [];
  const desired: Record<string, string> = {};
  // Generated the same as last time, and still the bytes it was then: nothing to decide.
  const wanted = project.map(({ abs, content }, i) => {
    const was = session.contentHashes.get(abs)?.hash;
    const h = hashOf(abs, content);
    return { h, settled: seen[i] === h && was === h };
  });
  // Any other is replaced, kept as someone else's, or found already right: decided on its bytes as they are now,
  // read a few at a time. A replacement looks at the file again just before it takes its path (`replace`, below).
  const onDisk = await inBatches(
    project.map((f, i) => ({ abs: f.abs, settled: wanted[i].settled })),
    (f) => (f.settled ? null : session.readHash(f.abs))
  );
  for (const [i, { path, content, abs, st }] of project.entries()) {
    const { h, settled } = wanted[i];
    desired[path] = h;
    nextFiles[path] = h;
    if (settled) continue;
    const { hash: diskHash, stamp } = onDisk[i]!;
    if (diskHash === h) continue;
    // A copy taken from the pack's held bytes that is not those bytes on disk (gone, or someone else's): the pack is
    // read and checked first, and one that cannot supply it now leaves the copy as a failed read of it would.
    const copy = held.get(path);
    if (copy) {
      const failed = await readPackFile(copy.pack, copy.file, copy.digest).then(
        () => null,
        (e: unknown) => ({ e })
      );
      if (failed) {
        delete desired[path];
        delete nextFiles[path];
        hashes.delete(abs);
        await uncopied(copy, failed.e);
        continue;
      }
    }
    if (!initial && diskHash !== null && known(path) && !ours(path, diskHash)) {
      // Edited outside the app (or no longer readable by it): keep the external version.
      nextFiles[path] = prev[path] ?? inflight[path];
      session.conflicts.push({
        path,
        reason:
          diskHash === UNREADABLE
            ? UNREADABLE_REASON
            : 'Generated file was edited outside SiteOrigin Studio. Restore it to resume generation.',
        kind: 'generated'
      });
      if (diskHash !== UNREADABLE) edited.add(path);
      continue;
    }
    if (!initial && diskHash !== null && !known(path)) {
      // A file we never wrote already lives here: never overwrite someone's own work. One that only tunes caching
      // (the host's _headers), or one host's own configuration (.htaccess, vercel.json), gives way to it unnamed.
      delete nextFiles[path];
      if (yieldsToOwnFile(path)) {
        yielded.push({ path, abs, hash: h });
        continue;
      }
      session.conflicts.push({
        path,
        reason: 'Generated file would replace a file that SiteOrigin Studio did not create. Move or delete that file, then restore.',
        kind: 'generated'
      });
      continue;
    }
    // One it may not replace as it is (read-only, or a file with other names) is kept as a conflict now, before the
    // pages this publication serves are planned, rather than found by its write (WriteRefused) once they are.
    // Only for a file still there as it was read (`diskHash`): one gone since it was looked at is simply written.
    const refusal = initial || diskHash === null ? null : refusalOf(st);
    if (refusal) {
      if (known(path)) nextFiles[path] = prev[path] ?? inflight[path];
      else delete nextFiles[path];
      session.conflicts.push({ path, reason: refusedGeneratedReason(new WriteRefused(abs, refusal).message), kind: 'generated' });
      continue;
    }
    plan.push({ path, content, hash: h, stamp });
  }
  next('session.publish.variants');
  const keptExternal = new Set(session.conflicts.filter((c) => c.kind === 'generated').map((c) => c.path));
  // Generated code kept as edited outside the app, or someone else's file where it goes, may need scripts the
  // documents know nothing of: while there is any, no page is served as plain HTML (generator/static-pages.ts).
  if ([...keptExternal].some((path) => isSourceCode(path) && !pageModules.includes(path))) {
    for (const path of pageModules) {
      if (!clean.has(path) || keptExternal.has(path)) continue;
      for (const files of [clean, dev]) files.delete(path);
      delete desired[path];
      delete nextFiles[path];
      hashes.delete(safeJoin(session.dir, path));
      const planned = plan.findIndex((f) => f.path === path);
      if (planned >= 0) plan.splice(planned, 1);
      kept.push(path);
    }
  }
  session.keptPageModules = kept.sort();
  // Dev variants (with editor identity attributes, never part of the portable source) are written before the
  // project files, so the dev server never loads a stale instrumented file. A file kept as edited outside the
  // app has no variant: the preview shows the external version, as the exported site would.
  // Looked at together as the project's files are, each checked again on its own before it is written or removed.
  const variantFiles = [...dev].filter(([path]) => !authored.has(path));
  const variantPass = new FolderPass();
  const variants = variantFiles.map(([path, content]) => ({ path, content, ...safeJoinLooking(devRoot, path, variantPass) }));
  // A variant that cannot be read is written again: only the app writes them.
  const variantsOnDisk = await inBatches(variants, async (f) =>
    keptExternal.has(f.path) ? null : ((await session.seenHash(f.abs, f.st)) ?? (await session.readHash(f.abs)).hash)
  );
  /** Project files whose variant this publication changed (an empty Grid arranged as a Row is named a Row there only). */
  const variantsChanged = new Set<string>();
  /** The variants as published, for the record of this publication. */
  const variantsPublished: Published['dev'] = [];
  for (const [i, { path, content, abs }] of variants.entries()) {
    if (keptExternal.has(path)) {
      // Removed if it is there, in one call: a variant already gone, or one that cannot be seen at all, leaves nothing
      // to drop; one there that cannot be removed stops the publication.
      const variant = safeJoin(devRoot, path);
      const dropped = await fs.rm(variant).then(
        () => true,
        async (e: unknown) => {
          if (isMissing(e) || !(await pathExists(variant))) return false;
          throw e;
        }
      );
      if (dropped) {
        session.seenOnDisk.delete(abs);
        // The preview may have cached the variant; touching the real file makes it load that file instead.
        const now = new Date();
        if (
          await fs.utimes(safeJoin(session.dir, path), now, now).then(
            () => true,
            () => false
          )
        )
          session.landing?.add(path);
      }
      continue;
    }
    // Rebuilt from the documents on every publication, so a power loss costs nothing here.
    const hash = hashOf(abs, content);
    variantsPublished.push({ path, abs, hash });
    if (variantsOnDisk[i] !== hash) {
      variantsChanged.add(path);
      session.seenOnDisk.delete(abs);
      await atomicWrite(safeJoin(devRoot, path), content, { durable: false });
      // Only the app writes its preview variants, so the file now on disk is this one. Its stat was taken after the
      // write rather than as it was read, so the record of this publication does not stand on it (reopen-record.ts).
      perf.count('files.stats');
      const st = await fs.stat(abs, { bigint: true }).catch(() => null);
      if (st) session.seenOnDisk.set(abs, { stamp: stampOf(st), hash, written: true });
    }
  }
  // The preview serves a variant only while the project file is the one generated here; written before the
  // project files, so a file mid-publication is never mistaken for an edit made outside the app.
  const record = JSON.stringify(desired);
  // Left alone when the file already holds these exact bytes (an unchanged reopen, a reload that publishes nothing):
  // read only through a regular file with no link on the way, and written as ever when it is missing, unreadable,
  // different, or anything else the check cannot vouch for.
  const recordBytes = Buffer.from(record);
  const recordFile = (() => {
    try {
      return safeJoinLooking(devRoot, CLEAN_HASHES);
    } catch {
      return null; // a link on the way: the record is written afresh in its place
    }
  })();
  // Only a file of the right size is read, and only when nothing from the project down to it is a link
  // (the cache folder itself included, which `safeJoinLooking` starts below).
  const unlinked =
    recordFile?.st && recordFile.st.size === BigInt(recordBytes.length)
      ? await Promise.all([fs.realpath(recordFile.abs), fs.realpath(session.dir)]).then(
          ([real, root]) => real === join(root, relativePath(session.dir, recordFile.abs)),
          () => false
        )
      : false;
  const recorded = unlinked && recordFile ? await readFileAt(recordFile.abs) : null;
  if (!recorded || typeof recorded === 'string' || !recorded.bytes.equals(recordBytes)) {
    await atomicWrite(join(devRoot, CLEAN_HASHES), record, { durable: false });
  }
  session.cleanRecord = record;
  next('session.publish.write', { files: plan.length });
  // Claimed before they are written: a publication that stops part way (a crash, an AI run being rolled back)
  // leaves files the next one recognises as its own, to replace or remove, never as someone else's.
  if (plan.length) await session.writeManifest(prev, { ...inflight, ...Object.fromEntries(plan.map((f) => [f.path, f.hash])) });
  // Then each replacement is written and flushed beside its path, all of them together so their flushes overlap,
  // before any takes its path; their folders are flushed once for all of them (#3841). Each path is checked again
  // as its own write starts: one that leads out of the project through a link by then stops the publication.
  const staged =
    initial || !plan.length
      ? []
      : await stageEach(
          plan.map((f) => ({ path: () => safeJoin(session.dir, f.path), data: f.content })),
          { within: session.dir }
        );
  const isStaged = (w: StagedWrite | { error: unknown }): w is StagedWrite => !('error' in w);
  const discardStaged = () => Promise.all(staged.filter(isStaged).map((w) => w.discard()));
  const codeOf = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code ?? '';
  // A folder on the way that is a file is someone else's, and one that went is made again (below); anything else that
  // kept a file from being staged stops the publication before any of them takes its path.
  // A file that cannot be replaced as it is (WriteRefused: read-only, say) is someone else's too: kept, as a conflict.
  const unstaged = staged.find(
    (w) => !isStaged(w) && !(w.error instanceof WriteRefused) && !['ENOTDIR', 'EEXIST', 'ENOENT'].includes(codeOf(w.error))
  );
  if (unstaged) {
    await discardStaged();
    throw (unstaged as { error: unknown }).error;
  }
  if (initial) {
    // A new project's first publication, into the folder it was made in: nothing of anyone's can be in the way and
    // no preview watches it, so its files are written a few at a time, each as durably, into folders made first.
    for (const f of plan) session.seenOnDisk.delete(safeJoin(session.dir, f.path));
    await ensureParents(
      session.dir,
      plan.map((f) => f.path)
    );
    await eachAtMost(WRITES_AT_ONCE, plan, (f) => atomicWrite(safeJoin(session.dir, f.path), f.content, { within: session.dir }));
    for (const f of plan) {
      changedFiles.push(f.path);
      session.landing?.add(f.path);
    }
  }
  try {
    for (const [i, { path, content, hash: h, stamp }] of (initial ? [] : plan).entries()) {
      // Checked again on its own, just before it is replaced: the pass that found it changed only looked.
      const abs = safeJoin(session.dir, path);
      session.seenOnDisk.delete(abs);
      let theirs = false;
      /** Saved by someone else since the check above: not a path the next publication would find blocked again. */
      let raced = false;
      /** Why the file there could not be replaced as it is (WriteRefused), when that kept it. */
      let refused: string | null = null;
      // Checked again once the new file is ready, just before it takes the path: a file that changed since it was
      // looked at (saved by an editor meanwhile, say) is decided again on what is there now.
      const replace = async () => {
        // And once more as the new file is about to take its path: a folder swapped for a link while it was being
        // written is refused, never written through.
        safeJoin(session.dir, path);
        if (initial) return true;
        const now = await lookAt(abs);
        if ((now === 'missing' ? null : now === 'failed' ? UNREADABLE : stampOf(now)) === stamp) return true;
        const { hash: there } = await session.readHash(abs);
        if (there === h) return false;
        // Nothing readable there may still be something: a link to nowhere is someone else's too.
        if (there === null) {
          perf.count('files.stats');
          if (!(await fs.lstat(abs).catch(() => null))) return true;
        }
        if (there !== null && ours(path, there)) return true;
        theirs = true;
        raced = true;
        return false;
      };
      let written = false;
      // Its folder removed since its new version was staged there: written again from the start, as it always was.
      const again = (e: unknown) =>
        codeOf(e) === 'ENOENT' ? atomicWrite(abs, content, { beforeReplace: replace, within: session.dir }) : Promise.reject(e);
      try {
        const write = staged[i];
        written = await (isStaged(write) ? write.replace(replace).catch(again) : again(write.error));
      } catch (e) {
        // A folder on the way that is now a file, a file that cannot be replaced as it is, or one saved outside the app
        // while its rename waited to be tried again: what is in the way is someone else's, never a reason to stop.
        if (initial || !(e instanceof RenameConflict || e instanceof WriteRefused || ['ENOTDIR', 'EEXIST'].includes(codeOf(e)))) throw e;
        theirs = true;
        // Found only now, after the pages this publication serves were planned: owed to the next, as a race is.
        if (e instanceof RenameConflict || e instanceof WriteRefused) raced = true;
        if (e instanceof WriteRefused) refused = e.message;
      }
      if (written) {
        changedFiles.push(path);
        session.landing?.add(path);
      } else if (theirs) {
        if (known(path)) {
          nextFiles[path] = prev[path] ?? inflight[path];
          // Only a file someone else wrote can be theirs to make a code component of (#737); a refused one may be ours.
          if (!refused) edited.add(path);
        } else delete nextFiles[path];
        session.conflicts.push({
          path,
          reason: refused
            ? refusedGeneratedReason(refused)
            : 'Generated file was edited outside SiteOrigin Studio. Restore it to resume generation.',
          kind: 'generated'
        });
        // Too late for this publication to keep pages from being served as plain HTML for it (above): owed to the next.
        if (raced && isSourceCode(path) && !pageModules.includes(path) && pageModules.some((m) => !kept.includes(m)))
          session.lateConflict = true;
        const variant = safeJoin(devRoot, path);
        await fs.rm(variant, { force: true });
        session.seenOnDisk.delete(variant);
      }
    }
    // Every folder a file was renamed into is flushed once, for all of them, before anything that depends on them: the
    // manifest below, which stops claiming the versions they replaced.
    await syncStaged(staged.filter(isStaged));
  } finally {
    await discardStaged();
  }
  next('session.publish.finish');
  // The preview does not watch the editor's cache: a project file whose variant alone changed is touched, so the
  // preview loads the new variant (as a read-only project's private copy does, see syncPreviewStage). Only a file
  // that is this app's own as it stands, and only once the preview may be running.
  // A file that could not be touched is tried again at the next publication; one written meanwhile needs none.
  if (!initial) {
    const now = new Date();
    for (const path of new Set([...variantsChanged, ...session.untouched])) {
      session.untouched.delete(path);
      if (!(path in nextFiles) || changedFiles.includes(path) || keptExternal.has(path) || session.conflicts.some((c) => c.path === path))
        continue;
      // Never a reason for the save to fail: the path checked again (it may lead elsewhere now), the file read, the stamp set.
      try {
        const abs = safeJoin(session.dir, path);
        if ((await session.seenHash(abs)) !== nextFiles[path] && (await session.readHash(abs)).hash !== nextFiles[path]) continue;
        session.seenOnDisk.delete(abs);
        await fs.utimes(abs, now, now);
        session.landing?.add(path);
      } catch {
        session.untouched.add(path);
      }
    }
  }
  // A route's stylesheet (#5314) that a route module kept as edited outside the app still imports stays, claimed, until
  // that module is restored, so the preview and a build still find it.
  let editedRoutes: string[] | undefined;
  const importedByEdited = async (path: string) => {
    if (!path.startsWith(ROUTE_CSS_PREFIX)) return false;
    editedRoutes ??= await Promise.all(
      [...edited].filter((p) => p.startsWith('src/routes/')).map(async (p) => (await readTextAt(safeJoin(session.dir, p)))?.text ?? '')
    );
    const name = path.slice(path.lastIndexOf('/') + 1);
    return editedRoutes.some((text) => text.includes(name));
  };
  // Remove files that are no longer generated, for good before the manifest stops claiming them.
  for (const path of new Set([...Object.keys(prev), ...Object.keys(inflight)])) {
    if (path in nextFiles) continue;
    if (await importedByEdited(path)) {
      nextFiles[path] = prev[path] ?? inflight[path];
      continue;
    }
    let store = false;
    const abs = safeJoin(session.dir, path);
    const variant = safeJoin(devRoot, path);
    await fs.rm(variant, { force: true });
    session.seenOnDisk.delete(variant);
    // Read just before it goes, so a save made meanwhile is never removed.
    const { hash: diskHash } = await session.readHash(abs);
    // An obsolete file that was edited outside the app is left alone and no longer owned.
    if (ours(path, diskHash)) {
      session.seenOnDisk.delete(abs);
      await removeDurable(abs);
      session.landing?.add(path);
      await removeEmptyDirs(dirname(abs), join(session.dir, 'src'));
      changedFiles.push(path);
    } else if (
      diskHash !== null &&
      (claimedWhenObsolete(path) || (store = importsStorefront(path, (await readTextAt(abs))?.text ?? ''))) &&
      (await fs.lstat(abs).then(
        (st) => st.isFile(),
        () => false
      ))
    ) {
      // A file for AI agents or feed readers edited outside the app that the website no longer has (its page made a
      // draft or hidden from search engines, its copy turned off, its last post unpublished) would still publish its
      // words: it stays claimed, so neither export carries it unnoticed, and named, until it is restored (removed)
      // or moved away.
      nextFiles[path] = prev[path] ?? inflight[path];
      // So would redirect rules a host follows, even past a page given one of their addresses since.
      session.conflicts.push({
        path,
        reason: isRssPath(path)
          ? OBSOLETE_FEED_REASON
          : path === VERCEL_CONFIG_FILE
            ? OBSOLETE_VERCEL_REASON
            : path === HTACCESS_FILE
              ? OBSOLETE_HTACCESS_REASON
              : routesVisitors(path)
                ? OBSOLETE_REDIRECTS_REASON
                : store
                  ? OBSOLETE_STORE_REASON
                  : isPageModule(path)
                    ? OBSOLETE_PAGE_MODULE_REASON
                    : OBSOLETE_DISCOVERY_REASON,
        kind: 'generated',
        builderMissing: true
      });
    }
  }
  // A publication that stopped part way may have renamed files into folders it never flushed; found already right
  // here, they were not written again. Their folders are flushed before the manifest stops claiming what they replaced.
  // A link written through put its file in the folder of the file it leads to (landingDir).
  const interrupted = (
    await Promise.all(
      Object.keys(inflight).map(async (path) => {
        try {
          return [await landingDir(safeJoin(session.dir, path), session.dir)];
        } catch {
          return [];
        }
      })
    )
  ).flat();
  // A folder that is gone holds nothing to flush; any other failure stops the publication, so the claims stay.
  if (interrupted.length)
    await inBatches([...new Set(interrupted)], (dir) =>
      syncDir(dir).catch((e: unknown) =>
        ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException)?.code ?? '') ? undefined : Promise.reject(e)
      )
    );
  await session.writeManifest(nextFiles);
  session.filesDay = day;
  session.filesAt = at;
  // The icons count as published only now, once every file and the manifest claiming them are in place.
  if (icons.files) {
    session.iconsPublished = { key: icons.key, id: icons.id };
    await session.recordSiteIcons(icons, hashes);
  }
  session.contentHashes = hashes;
  // Only files still generated are worth remembering.
  for (const abs of session.seenOnDisk.keys()) if (!hashes.has(abs)) session.seenOnDisk.delete(abs);
  // A design's own file, one this app wrote, edited outside it and still text, can become a code component (#737).
  // Never a page, a stylesheet, the helpers or any other file, nor one that is gone, unreadable or binary.
  for (const c of session.conflicts) {
    const design = edited.has(c.path) ? designAt(session.state, c.path) : undefined;
    if (!design) continue;
    const read = await readFileAt(safeJoin(session.dir, c.path));
    if (typeof read === 'object' && textOfBytes(read.bytes) !== null) c.convert = { definitionId: design.id };
  }
  // What this publication published, for the next opening to take as it is (reopen-record.ts). Only ever a shortcut:
  // a record that cannot be kept costs the next opening its shortcut, never this publication.
  next('session.publish.record');
  const absOf = new Map(project.map((f) => [f.path, f.abs]));
  await recordReopen(session, {
    day,
    at,
    packs,
    clean: Object.entries(nextFiles).map(([path, hash]) => ({ path, abs: absOf.get(path) ?? '', hash })),
    dev: variantsPublished,
    cleanHashes: record,
    pageModules,
    kept,
    hook,
    yielded,
    icons: { key: icons.key, made: !!icons.files, standIn: icons.standIn },
    heldBack: heldBack || Object.keys(nextFiles).some((path) => !absOf.has(path))
  }).catch(() => undefined);
  stretch();
  return changedFiles;
}

/**
 * On opening, take the website's icons in the project as the set for the project as it is when the record their
 * publication left says they are that very drawing: made from the same input (the favicon's bytes, the monogram, each
 * icon's size and background) by the same build of the renderer, and each still the bytes the generated manifest
 * claims for it. Nothing is drawn for them then. Any difference, or anything that cannot be read, and they are drawn.
 */
export async function recallSiteIcons(session: WritesHost): Promise<IconInput | undefined> {
  if (session.iconsRecalled) return undefined;
  session.iconsRecalled = true;
  const where = siteIconRecord(session.dir);
  if (!where) return undefined;
  // A regular file of the app's own, read without waiting: anything else there is no record.
  const text = (await readTextAt(where.file))?.text ?? null;
  let record: { renderer?: unknown; dir?: unknown; key?: unknown; files?: Record<string, unknown> } | null = null;
  try {
    record = text ? JSON.parse(text) : null;
  } catch {
    record = null;
  }
  const input = await session.siteIcons.input(session.dir, session.state);
  if (
    !record ||
    record.renderer !== where.renderer ||
    record.dir !== session.dir ||
    record.key !== input.key ||
    !record.files ||
    typeof record.files !== 'object'
  )
    return input;
  const files = new Map<string, Buffer>();
  const known = new Map<string, { content: Buffer; hash: string }>();
  for (const { path } of input.icons) {
    const want = Object.hasOwn(record.files, path) ? record.files[path] : undefined;
    if (typeof want !== 'string' || session.generated.files[path] !== want) return input;
    const abs = safeJoin(session.dir, path);
    let bytes: Buffer | null = null;
    const { hash } = await session.readHash(abs, (b) => (bytes = b));
    if (hash !== want || !bytes) return input;
    files.set(path, bytes);
    known.set(abs, { content: bytes, hash });
  }
  session.iconsRecord = text;
  // Read and hashed just now: the publication finds them so, as it finds a file it generated before.
  for (const [abs, k] of known) session.contentHashes.set(abs, k);
  const adopting = session.siteIcons.madeId(input.key) === null;
  session.siteIcons.adopt(input.key, files);
  // An opening that took the last publication's record (reopen-record.ts) published the icons the project holds
  // without naming their drawing: this is it.
  if (adopting && session.iconsPublished?.key === input.key && session.iconsPublished.id === null)
    session.iconsPublished = { key: input.key, id: session.siteIcons.madeId(input.key) };
  return input;
}

/** Note which drawing the icons a publication carried are, for the next opening (recallSiteIcons). A cache: never durable. */
export async function recordSiteIcons(
  session: WritesHost,
  icons: { key: string; files: Map<string, Buffer> | null; standIn: boolean },
  hashes: Map<string, { hash: string }>
): Promise<void> {
  const where = siteIconRecord(session.dir);
  // A stand-in for a picture that could not be decoded is drawn again in a while: never taken as the picture's.
  if (!where || !icons.files || icons.standIn) return;
  const files: Record<string, string> = {};
  for (const path of [...icons.files.keys()].sort()) {
    const hash = hashes.get(safeJoin(session.dir, path))?.hash;
    if (!hash) return;
    files[path] = hash;
  }
  const text = toJson({ renderer: where.renderer, dir: session.dir, key: icons.key, files });
  if (text === session.iconsRecord) return;
  await atomicWrite(where.file, text, { durable: false }).then(
    () => (session.iconsRecord = text),
    () => undefined
  );
}

export async function writeManifest(session: WritesHost, files: Record<string, string>, pending?: Record<string, string>) {
  session.generated = { generator: GENERATOR_VERSION, files, ...(pending ? { pending } : {}) };
  const path = join(session.dir, 'siteorigin', 'generated-manifest.json');
  const text = manifestText(files, pending);
  // The file holds this very text already, as opening read it and unchanged since (reopening a project whose files
  // are current): writing it again would change nothing on disk. Only the final manifest: claims written ahead of
  // replacing files are always written, and made to last, before any file is replaced. The folder is flushed, so the
  // file the last writer put there stays even if that writer stopped before flushing it.
  const read = session.manifestRead;
  session.manifestRead = null;
  if (!pending && read?.text === text) {
    // The very file read, in place: a link there is replaced by the manifest itself, as any write would.
    perf.count('files.stats');
    const now = await fs.lstat(path, { bigint: true }).catch(() => null);
    if (now?.isFile() && stampOf(now) === read.stamp) {
      await syncDir(dirname(path));
      session.manifestRead = read;
      return;
    }
  }
  // The app's own record: a link in its place is replaced by the manifest, never written through (#4571).
  await atomicWrite(path, text, { replaceEntry: true });
}

/** Restore a generated file from the managed documents, discarding the external edit. */
export function restoreGeneratedFile(session: WritesHost, path: string): Promise<void> {
  return session.serialize(async () => {
    if (!(await session.stillOwner())) throw new Error(session.readOnly?.reason ?? LOCK_UNCHECKED);
    await session.restoreGeneratedLocked(path);
  });
}

/** Writes are refused while the project is read-only or a project document is in conflict. */
export async function writeBlocked(session: WritesHost): Promise<ApplyResult | null> {
  if (!(await session.stillOwner())) {
    if (session.readOnly)
      return {
        ok: false,
        revision: session.revision,
        error: { code: 'SCOPE_MISMATCH', message: session.readOnly.reason, recoverable: false }
      };
    return { ok: false, revision: session.revision, error: { code: 'BUSY', message: LOCK_UNCHECKED, recoverable: true } };
  }
  if (session.pending.size)
    return {
      ok: false,
      revision: session.revision,
      error: { code: 'CONFLICT', message: 'Resolve the file conflicts in Project health before making more changes.', recoverable: false }
    };
  // A new save would replace the journal the failed update left.
  // Nothing of this change is written, and reopening the project finishes only the earlier save: the editor keeps the
  // typed text to make again (#1435).
  if (session.unsettled)
    return {
      ok: false,
      revision: session.revision,
      error: { code: 'CONFLICT', message: UNSETTLED, recoverable: false, details: { save: 'blocked' } }
    };
  return null;
}

export async function restoreGeneratedLocked(session: WritesHost, path: string) {
  const content = await session.generatedContent(path);
  if (content === undefined) {
    if ((claimedWhenObsolete(path) || session.conflicts.some((c) => c.path === path && c.builderMissing)) && session.generated.files[path])
      return session.retireGeneratedLocked(path);
    if (SITE_ICON_PATHS.includes(path))
      throw new Error('The site’s icons could not be made just now, so it was not restored. Try again in a moment.');
    throw new Error('That file is no longer generated.');
  }
  const abs = safeJoin(session.dir, path);
  // Kept byte for byte before it is replaced; a file that cannot be read is never replaced unkept.
  const disk = await readFileAt(abs);
  if (disk === 'failed' || disk === 'changed')
    throw new Error(`${path} could not be read, so it was not restored. Check that it is a file you can open, then try again.`);
  // A file that already is what SiteOrigin Studio makes has nothing of anyone else's to keep.
  if (disk !== 'missing' && !disk.bytes.equals(typeof content === 'string' ? Buffer.from(content) : content))
    await session.saveCopy(path, 'generated', 'external', disk.bytes);
  session.seenOnDisk.delete(abs);
  // Saved again while the copy was kept: that save is not replaced unkept either.
  const unchanged = async () => {
    if (disk === 'missing' ? await absent(abs) : (await handleStamp(abs)) === disk.stamp) return true;
    throw new Error(`${path} changed while it was being restored, so it was not restored. Try again.`);
  };
  await session.publishing(async () => {
    await atomicWrite(abs, content, { beforeReplace: unchanged });
    session.landing?.add(path);
    session.generated.files[path] = sha(content);
    session.conflicts = session.conflicts.filter((c) => c.path !== path);
    await session.publishGenerated(false);
  });
  session.emit('changed', {
    revision: session.revision,
    changedDocs: [],
    changedFiles: [path],
    label: 'Restore generated file',
    source: 'user'
  } satisfies SessionEvent);
}

/**
 * Writes the generated files for a state already installed from disk. Should that fail, the files may still say what
 * the project said before (a page since made a draft, in llms-full.txt): the save is unfinished, so nothing more is
 * written and no export runs until the project is reopened.
 */
export async function publishInstalled(session: WritesHost): Promise<string[]> {
  try {
    return await session.publishGenerated(false);
  } catch (e) {
    if (!session.readOnly) session.unsettled = true;
    throw e;
  }
}

/**
 * Restores a file for AI agents the website no longer has (see publishGenerated): the file itself is moved into the
 * recovery folder in one step and listed under Saved copies, so what is kept is exactly what was there, and nothing
 * is left part way under static/ whatever happens meanwhile.
 */
export async function retireGeneratedLocked(session: WritesHost, path: string) {
  const abs = safeJoin(session.dir, path);
  const st = await fs.lstat(abs).catch(() => null);
  if (st && !st.isFile())
    throw new Error(
      `${path} is not a file, so it was not restored. Move it ${path.startsWith('static/') ? 'out of static/' : 'away'}, then try again.`
    );
  await session.publishing(async () => {
    if (st) {
      // Read first, so a list that cannot be added to stops the restore before anything moves.
      const listed = await session.loadSavedCopies({ forWrite: true });
      const id = randomBytes(8).toString('hex');
      const savedAt = Date.now();
      const file = `${LOCAL_DIR}/recovery/${savedAt}-${id}-${path.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)}.external`;
      const kept = safeJoin(session.dir, file);
      await ensureDir(dirname(kept));
      await fs.rename(abs, kept);
      session.landing?.add(path);
      session.seenOnDisk.delete(abs);
      const copy: SavedCopy = { id, path, kind: 'generated', side: 'external', savedAt, file };
      await atomicWrite(safeJoin(session.dir, `${LOCAL_DIR}/recovery/${SAVED_COPIES}`), toJson({ copies: [copy, ...listed] }));
      session.savedCopies = [copy, ...session.savedCopies];
    }
    // The claim stays until the publication below finds the path empty: a file put back there meanwhile is named again.
    await session.publishGenerated(false);
  });
  session.emit('changed', {
    revision: session.revision,
    changedDocs: [],
    changedFiles: [path],
    label: 'Restore generated file',
    source: 'user'
  } satisfies SessionEvent);
}

/**
 * Run `write`, which creates, renames or deletes project code files at `paths` from the code workspace (#1873), and
 * then bring the generated files up to date with what it left: a server hook of the project's own takes the generated
 * one's place, and route files of its own take a page's route module's (see publishGeneratedNow). Called in the
 * project's turn (whileOwner), so nothing else the app does comes between the change and the files that follow from
 * it, and the preview takes both as one update. Nothing follows a change `landed` says did not land. Null when the
 * generated files are up to date, or why they are not (or why the change was not made at all: a save unfinished).
 */
export async function codeFilesChangedLocked(
  session: WritesHost,
  paths: string[],
  write: () => Promise<void>,
  landed: () => boolean
): Promise<string | null> {
  // A save that did not finish holds the generated files as they are until the project is reopened (see persist).
  if (session.unsettled)
    return 'The project’s last save did not finish, so a file that changes what SiteOrigin Studio generates can’t be changed until the project is reopened.';
  let changedFiles: string[] = [];
  let failed: string | null = null;
  await session.publishing(async () => {
    await write();
    // A change refused (a name taken, a file changed meanwhile) left the files as they were: nothing follows from it.
    if (!landed()) return;
    for (const p of paths) session.landing?.add(p);
    try {
      changedFiles = await session.publishInstalled();
    } catch (e) {
      failed = `The generated files could not be brought up to date: ${(e as Error).message} Reopen the project to try again.`;
    }
  });
  if (landed())
    session.emit('changed', {
      revision: session.revision,
      changedDocs: [],
      changedFiles: [...new Set([...paths, ...changedFiles])],
      label: 'Change code files',
      source: 'user'
    } satisfies SessionEvent);
  return failed;
}

export async function saveLocalState(session: WritesHost) {
  await session.writeRevision(session.revision);
}

export async function writeRevision(session: WritesHost, revision: number) {
  await atomicWrite(session.local('state.json'), toJson({ revision }));
}
