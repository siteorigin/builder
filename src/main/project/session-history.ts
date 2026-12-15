/**
 * History bookkeeping: planning and recording steps, imports, sweeping unused blobs and assets, the storage the
 * project uses and reclaiming it. ProjectSession delegates each of these to the function of the same name here,
 * handing itself over as the host: serialization, revision order and the commit pipeline stay the session's.
 */
import type { NoteChange } from '@shared/live/notes';
import { type Dirent, promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { ProjectState } from '@shared/types';
import type { ApplyResult } from '@shared/ops';
import { HISTORY_LIMIT, type StorageInfo } from '@shared/api';
import { assetSearchText, assetToken, IMPORTED_MEDIA_FILE, IMPORTED_WHOLE_FILE, libraryFiles } from './asset-files';
import { atomicWrite, safeJoin, sha, WriteNotDurable } from './fsutil';
import { ASSETS_DOC, DOC_DIR } from './documents';
import { isRecordedPath, SAVED_DOCUMENTS_FILE } from './saved-documents';
import { perf, timed } from '../perf';
import { hashFileAt, statTrusted } from './stable-read';
import { keptUnlisted, type OwnList, type Unlisted } from './own-list';
import type { VersionStore } from './versions';
import { type DesignCache, type DesignRoots, withoutTurns } from './design-state';
import type {
  ActiveRunInfo,
  Attempt,
  CommitOptions,
  DroppedRun,
  HistoryEntry,
  HistoryFile,
  PendingNotes,
  PersistOptions,
  ReadOnlyInfo,
  SessionEvent
} from './session-types';
import {
  DiskConflictError,
  HISTORY_RETURNED,
  historyText,
  LOCAL_DIR,
  LOCK_UNCHECKED,
  readPresent,
  stepsSavedAs,
  UNSETTLED,
  withNotesPending
} from './session-shared';

/** How many let-go AI runs History remembers the standing of (see HistoryFile.droppedRuns). */
const DROPPED_RUN_LIMIT = 200;

/** Pictures and fonts written by the asset importer: name-hash8.ext, plus -480w style responsive copies. */
const IMPORTED_ASSET_RE = IMPORTED_MEDIA_FILE;
/**
 * Documents, videos and recordings named as the importer names them, never searched for the names of other files
 * unless they are text (WHOLE_TEXT_RE).
 * Authors placed such files in static/assets/ by hand before the library took them, often with dated names
 * ("rates-20240131.pdf") that look imported, and those must never be counted as removed or deleted: one counts as the
 * importer's only while its bytes still have the hash its name gives (see wroteWhole), as exports decide too.
 */
const IMPORTED_WHOLE_RE = IMPORTED_WHOLE_FILE;
/** Documents that are text, which the site may serve and which may name other files, so they are searched like any file. */
const WHOLE_TEXT_RE = /\.(csv|txt)$/;
/** An imported file is never collected this soon after it was written (its asset may still be on its way in). */
const ASSET_GRACE_MS = 10 * 60_000;
/** How many answers (a stored version or a project file, and a token) the session remembers before starting over. */
const MENTION_CACHE_LIMIT = 200_000;
/** Project files are searched this much at a time, so a file of any size can be searched. */
const SEARCH_CHUNK = 1024 * 1024;
/** Top-level folders that are not the project's own work: tools, caches, history and builds. */
const NOT_SEARCHED = new Set(['node_modules', '.git', LOCAL_DIR, '.svelte-kit', 'build', '.vercel', '.netlify', '.wrangler']);
/** Folders never searched wherever they are: installed packages and version control. */
const NEVER_SEARCHED = new Set(['node_modules', '.git']);
/** Top-level folders searched even through a link, as the project's documents, source and public files. */
const OWN_FOLDERS = new Set([DOC_DIR, 'src', 'static']);

/** The files in static/assets/, with what still needs each (see assetInventory). */
export interface AssetInventory {
  /** The static/assets/ folder. */
  dir: string;
  /** Regular files directly in it. */
  files: AssetFile[];
  /** Needles (see fileNeedles) of imported files that recovery material (an active run, a held conflict) names. */
  pinned: Set<string>;
  /** For each history entry, the needles of imported files its versions name. */
  byEntry: Array<Set<string>>;
  /**
   * For each recent chat turn's design state no branch holds (#5168), the needles of imported files it names. Counted
   * only when space is freed: a sweep pins them instead.
   */
  byTurn: Array<{ runId: string; named: Set<string> }>;
  /** A file the importer wrote: a picture or font named as it names them, or a document, video or recording whose bytes have the hash its name gives. */
  imported(f: AssetFile): boolean;
  /** A file the project uses now: one the library lists, or one something in the project names. */
  inUse(f: AssetFile): boolean;
  /** An imported file nothing names: the project, recovery material and history all do without it. */
  unneeded(f: AssetFile): boolean;
}
export interface AssetFile {
  name: string;
  bytes: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  token: string;
}

/** Every stored version a history entry restores or expects. */
const entryBlobs = (e: HistoryEntry) =>
  [...Object.values(e.docs), ...Object.values(e.files ?? {})].flatMap((d) => [d.before, d.after]).filter((x): x is string => !!x);

/** Whether `copy` is a file of the responsive copies of the library file `file`, as the importer names them. */
const copyOf = (file: string, copy: string) =>
  copy.startsWith(`${file.replace(/\.[a-z0-9]+$/, '')}-`) && /^static\/assets\/[a-z0-9][a-z0-9-]*-\d+w\.(jpg|png|webp|avif)$/.test(copy);

/**
 * What a search for an imported file in static/assets/ looks for: its eight hash characters (assetToken), and its whole
 * path, which only the asset document's edit sources are matched against (see needlesIn).
 */
const pathNeedle = (name: string) => `static/assets/${name}`.toLowerCase();
const fileNeedles = (f: AssetFile) => [f.token, pathNeedle(f.name)];
/** Whether `found` (needles a search found) names the file `f`. */
const namesAsset = (found: ReadonlySet<string>, f: AssetFile) => found.has(f.token) || found.has(pathNeedle(f.name));

/**
 * Which of `needles` (see fileNeedles) the text of the project file `path` holds. In the asset document, a token counts
 * only outside the edit sources and a path only as an edit source (the library's own files are known by name); any other
 * text, or an asset document that can't be read as one, holds whatever it contains.
 */
function needlesIn(path: string | null, text: string, needles: Iterable<string>): string[] {
  const doc = path === ASSETS_DOC ? assetSearchText(text) : null;
  const out: string[] = [];
  for (const n of needles) if (doc ? (n.includes('/') ? doc.sources.has(n) : doc.text.includes(n)) : text.includes(n)) out.push(n);
  return out;
}

/** Which of `tokens` the file at `abs` holds, read a piece at a time with an overlap, so nothing split is missed. */
async function searchFile(abs: string, tokens: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const overlap = Math.max(1, ...tokens.map((t) => t.length)) - 1;
  const buf = Buffer.alloc(SEARCH_CHUNK + overlap);
  const handle = await fs.open(abs, 'r');
  try {
    let carry = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buf, carry, SEARCH_CHUNK, null);
      if (!bytesRead) break;
      const view = buf.subarray(0, carry + bytesRead);
      for (const t of tokens) if (!found.has(t) && view.includes(t, 0, 'latin1')) found.add(t);
      if (found.size === tokens.length) break;
      carry = Math.min(overlap, view.length);
      view.copy(buf, 0, view.length - carry);
    }
  } finally {
    await handle.close();
  }
  return found;
}

/**
 * Note in `h` each AI step of `dropped`, which History is letting go, as standing `status` (see HistoryFile.droppedRuns).
 * A step that took an AI run back on its own (issue 164) and goes while applied leaves that run undone; one let go
 * undone took nothing back, so its run stands as its own step or note says.
 */
function noteDropped(h: HistoryFile, dropped: Array<HistoryEntry | null | undefined>, status: DroppedRun) {
  const runs = dropped.flatMap((e): Array<[string, DroppedRun]> => {
    if (!e || typeof e !== 'object') return [];
    if (typeof e.runId === 'string' && e.runId) return [[e.runId, status]];
    if (status !== 'applied') return [];
    if (typeof e.revertsRunId === 'string' && e.revertsRunId) return [[e.revertsRunId, 'undone']];
    // One that took some of a run back (#4549) leaves the rest of it in the site.
    const part = e.revertsItems;
    return part && typeof part === 'object' && typeof part.runId === 'string' && part.runId ? [[part.runId, 'partly']] : [];
  });
  if (!runs.length) return;
  const map: Record<string, DroppedRun> = { ...h.droppedRuns };
  // In History's order, so a revert let go with the run it took back has the last word.
  for (const [runId, standing] of runs) {
    // The newest standing goes last, so the oldest are the first let go past the limit.
    delete map[runId];
    map[runId] = standing;
  }
  const ids = Object.keys(map);
  for (const runId of ids.slice(0, Math.max(0, ids.length - DROPPED_RUN_LIMIT))) delete map[runId];
  h.droppedRuns = map;
}

/**
 * What keeping history needs of the project session: ProjectSession itself, as its delegates hand it over
 * (session.ts checks that it has each of these).
 */
export interface HistoryHost {
  readonly activeRun: ActiveRunInfo | null;
  readonly partialSave: { asides: string[] } | null;
  /** The conversation whose branch the site's design is (session-branches.ts, #5168). */
  readonly branchOwner: string | null;
  /** Whose design the site held was not known as the project opened (session-branches.ts settleBranch). */
  ownerUnknown: boolean;
  assetGate: Promise<void> | null;
  assetInventory: (h: HistoryFile, mode: 'storage' | 'sweep') => Promise<AssetInventory | null>;
  attemptContent: (path: string) => Promise<string | null | undefined>;
  readonly attempts: Map<string, Attempt>;
  blobSizes: () => Promise<Map<string, number>>;
  blobsNamedOnDisk: (files?: string[]) => Promise<Set<string>>;
  collectAssets: () => Promise<void>;
  collectGarbage: () => Promise<void>;
  collectGarbageNow: () => Promise<void>;
  /** Record the site's documents as saved (saved-documents.ts), before a sweep decides what History's store keeps. */
  keepSavedDocuments: () => Promise<void>;
  readonly dir: string;
  diskContent: (path: string) => Promise<string | null>;
  readonly docs: Map<string, string>;
  emit: (eventName: string | symbol, ...args: unknown[]) => boolean;
  readonly fileMentions: Map<string, { stamp: string; known: Map<string, boolean> }>;
  gateAssets: <T>(fn: () => Promise<T>) => Promise<T | null>;
  gcCountdown: number;
  getBlob: (h: string) => Promise<string>;
  history: HistoryFile;
  readonly historyByteLimit: number;
  /** The revision History's file was written at as the session last read or wrote it (#6532). */
  listedRevision: number | null;
  /** What the project held as it opened with no list naming it (#6424): none of it is collected or freed. */
  readonly unlisted: Unlisted | null;
  /** History's list, in a session that opened without one (#6424). */
  readonly ownList: OwnList | null;
  listStillOwn: () => Promise<boolean>;
  importing: number;
  installHistory: (history: HistoryFile) => Promise<void>;
  local: (...parts: string[]) => string;
  mentionCount: number;
  readonly mentions: Map<string, Map<string, boolean>>;
  namedIn: (hash: string, tokens: string[], path?: string | null) => Promise<string[]>;
  namedInFile: (rel: string, tokens: string[]) => Promise<string[] | null>;
  namedNow: (tokens: string[]) => Promise<Set<string>>;
  noteMentions: (n: number) => void;
  readonly pending: Map<string, string | null>;
  persist: (next: ProjectState, opts: PersistOptions) => Promise<SessionEvent>;
  pinnedBlobs: () => Set<string>;
  /** What the kept design states of conversation branches and recent turns need (session-branches.ts, #5168). */
  designRoots: () => Promise<DesignRoots>;
  advanceBranch: (
    h: HistoryFile,
    owner: string | null | undefined,
    docs: ReadonlyMap<string, string>,
    live?: boolean
  ) => Promise<HistoryFile | null>;
  readonly designCache: DesignCache;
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
  readonly readOnly: ReadOnlyInfo | null;
  reclaimBlocked: () => string | undefined;
  recordStep: (
    h: HistoryFile,
    docs: HistoryEntry['docs'],
    opts: CommitOptions & {
      runId?: string;
      restore?: boolean;
      synced?: string[];
      notes?: NoteChange[];
      notesBack?: true;
      components?: HistoryEntry['components'];
    },
    revision: number,
    files?: HistoryEntry['files']
  ) => string;
  readonly revision: number;
  sameAssetFile: (dir: string, f: AssetFile) => Promise<boolean>;
  serialize: <T>(fn: () => Promise<T>, writes?: boolean) => Promise<T>;
  readonly settleMs: number;
  readonly state: ProjectState;
  stillOwner: () => Promise<boolean>;
  storagePlan: (h: HistoryFile) => Promise<{
    info: StorageInfo;
    drop: { dir: string; from: number; to: number; files: AssetFile[]; blobs: Map<string, number>; turns: string[] } | null;
  }>;
  sweep: () => Promise<void>;
  readonly sweepDelayMs: number;
  sweepSoon: () => void;
  sweepTimer: NodeJS.Timeout | null;
  readonly unsettled: boolean;
  readonly versions: VersionStore;
  measureVersionSizes: () => Promise<boolean>;
  readonly wholeFiles: Map<string, { stamp: string; own: boolean }>;
  writeBlocked: () => Promise<ApplyResult | null>;
  wroteWhole: (dir: string, f: AssetFile) => Promise<boolean>;
}

/**
 * The history after recording `docs` as one step at `revision`, built on a copy: nothing changes until it is
 * installed, so it can be journaled with the change it records. `entryId` is the entry that holds the step. A change
 * saved as steps (CommitOptions.steps) gives each of its steps, in order, with its own key, `entryId` holding the last.
 */
export function planHistory(
  session: HistoryHost,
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
): { history: HistoryFile; pruned: boolean; entryId: string } {
  const h = structuredClone(session.history);
  noteDropped(h, h.entries.slice(h.cursor), 'undone');
  // Undone steps let go take with them what History knew of their documents: the record of the documents as saved
  // (saved-documents.ts) is brought up to date soon after, as when History lets a step go for its length.
  const discarded = h.entries.slice(h.cursor).some((e) => Object.keys(e.docs).some(isRecordedPath));
  h.entries = h.entries.slice(0, h.cursor);
  let id = '';
  for (const step of Array.isArray(docs) ? docs : [{ docs, coalesceKey: opts.coalesceKey }])
    id = session.recordStep(h, step.docs, { ...opts, coalesceKey: step.coalesceKey }, revision, files);
  const trimmed = h.entries.length > HISTORY_LIMIT;
  const pruned = trimmed || discarded;
  if (trimmed) {
    noteDropped(h, h.entries.slice(0, h.entries.length - HISTORY_LIMIT), 'applied');
    h.entries = h.entries.slice(h.entries.length - HISTORY_LIMIT);
  }
  h.cursor = h.entries.length;
  return { history: withNotesPending(h, opts.notesPending), pruned, entryId: id };
}

/** Record `docs` as a step at the end of `h`, joined to its last when it carries it on (`coalesceKey`); its entry's ID. */
export function recordStep(
  session: HistoryHost,
  h: HistoryFile,
  docs: HistoryEntry['docs'],
  opts: CommitOptions & {
    runId?: string;
    restore?: boolean;
    synced?: string[];
    notes?: NoteChange[];
    notesBack?: true;
    components?: HistoryEntry['components'];
  },
  revision: number,
  files?: HistoryEntry['files']
): string {
  const last = h.entries[h.entries.length - 1];
  let id: string;
  // Only a change that carries on from where the last step left its documents: one made in between without a step of
  // its own (a sync) would otherwise be taken back with them.
  const joins = !!last && Object.entries(docs).every(([path, d]) => !last.docs[path] || last.docs[path].after === d.before);
  // A step of Content mode's never joins one made outside it (HistoryEntry.contentMode).
  const contentMode = !!opts.contentMode;
  if (
    opts.coalesceKey &&
    last?.coalesceKey === opts.coalesceKey &&
    Date.now() - Date.parse(last.time) < 4000 &&
    joins &&
    !!last.contentMode === contentMode &&
    last.preview === opts.preview &&
    (!last.branch || last.branch === opts.savedAs)
  ) {
    id = last.id;
    for (const [path, d] of Object.entries(docs)) {
      if (last.docs[path]) last.docs[path].after = d.after;
      else last.docs[path] = d;
    }
    last.time = new Date().toISOString();
    last.revision = revision;
  } else {
    // Steps saved together are made in the same moment: each still has an ID of its own.
    do id = `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    while (h.entries.some((e) => e.id === id));
    h.entries.push({
      id,
      label: opts.label,
      source: opts.source ?? 'user',
      time: new Date().toISOString(),
      revision,
      docs,
      ...(files && Object.keys(files).length ? { files } : {}),
      coalesceKey: opts.coalesceKey,
      runId: opts.runId,
      ...(opts.revertsRunId ? { revertsRunId: opts.revertsRunId } : {}),
      ...(opts.revertsItems?.keys.length
        ? { revertsItems: { runId: opts.revertsItems.runId, keys: [...opts.revertsItems.keys].sort() } }
        : {}),
      ...(opts.guestName ? { guestName: opts.guestName } : {}),
      ...(opts.guestName && opts.guestGrant ? { guestGrant: opts.guestGrant } : {}),
      ...(opts.guestName && opts.guestGrant && opts.guestAccess ? { guestAccess: structuredClone(opts.guestAccess) } : {}),
      ...(opts.guestName && opts.guestGrant && opts.guestStep ? { guestStep: { ...opts.guestStep } } : {}),
      ...(opts.restore ? { restore: true as const } : {}),
      ...(opts.switched && typeof opts.branch === 'string'
        ? {
            switched: {
              from: opts.switched.from,
              ...(opts.switched.unknown && opts.switched.from === null ? { fromUnknown: true as const } : {}),
              to: opts.branch
            }
          }
        : {}),
      ...(opts.synced?.length ? { synced: [...opts.synced].sort() } : {}),
      ...(opts.notes?.length ? { notes: opts.notes } : {}),
      ...(opts.notes?.length && opts.notesBack ? { notesBack: true as const } : {}),
      ...(contentMode ? { contentMode: true as const } : {}),
      ...(opts.preview ? { preview: opts.preview } : {}),
      ...(opts.components?.length ? { components: opts.components } : {})
    });
  }
  return id;
}

export async function installHistory(session: HistoryHost, history: HistoryFile) {
  // Once it is written: one refused is never shown, nor saved with a later change. In place but not flushed, it is the
  // project's all the same.
  try {
    await writeList(session, history);
  } catch (e) {
    if (e instanceof WriteNotDurable) session.history = history;
    throw e;
  }
  session.history = history;
}

/**
 * Write History's file: never over a list that came back in a session that opened without one (#6424), which fails the
 * write. At the revision as it stands, which a step recorded before its revision is saved (an outside change's) is
 * already at: a list written later never carries an earlier one (#6532). Whatever reads it takes the later of it and the
 * rest.
 */
async function writeList(session: HistoryHost, history: HistoryFile) {
  const text = historyText(history, session.revision);
  session.ownList?.writing(text);
  const own = () => session.listStillOwn();
  const written = await atomicWrite(
    session.local('history', 'history.json'),
    text,
    session.ownList ? { beforeReplace: own, retryCheck: own } : {}
  ).catch((e: unknown) => {
    if (e instanceof WriteNotDurable) session.listedRevision = session.revision;
    throw e;
  });
  if (!written) throw new Error(HISTORY_RETURNED);
  session.listedRevision = session.revision;
}

/** Record a step for a change already on disk (one made outside the app, or a settled conflict). */
export async function recordHistory(session: HistoryHost, docs: HistoryEntry['docs'], opts: CommitOptions & { runId?: string }) {
  const planned = session.planHistory(docs, { ...opts, savedAs: opts.branch }, session.revision);
  // A change the author chose in conversation `opts.branch` moves its branch's head with the step (#5168).
  const branched = opts.branch ? await session.advanceBranch(planned.history, opts.branch, session.docs) : null;
  const next = branched ?? planned.history;
  stepsSavedAs(next, session.history, planned.entryId, opts.branch);
  // The change is the project's already: where its step can't be kept, as a list came back (#6424), it still goes on to be
  // announced at its revision, in a session read-only from now on. Where the write failed, the step stays in memory for the
  // next save to write: nothing would make it again.
  await session.installHistory(next).catch((e: unknown) => {
    if (session.readOnly) return;
    session.history = next;
    throw e;
  });
  // Kept as the site's owner's, it makes the site that conversation's own design, known from now (#5170).
  if (branched && opts.branch === session.branchOwner) session.ownerUnknown = false;
  // Collect when history was pruned, and every so often for blobs left by provisional AI batches and undo.
  if (planned.pruned || --session.gcCountdown <= 0) session.sweepSoon();
}

export async function withImport<T>(session: HistoryHost, fn: () => Promise<T>): Promise<T> {
  // An import can write a file under the very name a sweep has found unused, so it waits for the sweep to finish.
  while (session.assetGate) await session.assetGate;
  session.importing++;
  try {
    return await fn();
  } finally {
    session.importing--;
  }
}

/** Run `fn` with imports held off. While an import is in progress nothing runs, and the result is null. */
export async function gateAssets<T>(session: HistoryHost, fn: () => Promise<T>): Promise<T | null> {
  if (session.importing || session.assetGate) return null;
  let open!: () => void;
  session.assetGate = new Promise<void>((r) => (open = r));
  try {
    return await fn();
  } finally {
    session.assetGate = null;
    open();
  }
}

/**
 * Give library images the copies made for them after they were added (#979). Each fill names the image, the file and
 * content (`hash`) its copies were made from, and the copies, already written: a record still waiting for them
 * (copiesPending) with that file and content gets them and stops waiting, and everything else about it (a name or alt
 * text changed meanwhile) stays as it is. Any other fill is left out: the image has gone, been given another file, or
 * already has its copies. The change is no step of its own: it is folded into History (amendHistory), so Undo takes
 * back the import that added the images, copies and all. Waits while an AI request is changing the project, and is
 * never made in a project this app may not write. Returns the images that got their copies.
 */
export function fillCopies(
  session: HistoryHost,
  fills: ReadonlyArray<{ assetId: string; file: string; hash: string; variants: ReadonlyArray<{ width: number; file: string }> }>
): Promise<{ ok: boolean; filled: string[]; busy?: boolean }> {
  return session.serialize(
    timed(
      'session.fillCopies',
      async (): Promise<{ ok: boolean; filled: string[]; busy?: boolean }> => {
        if (session.activeRun) return { ok: false, filled: [], busy: true };
        if (await session.writeBlocked()) return { ok: false, filled: [] };
        const assets = session.state.assets.assets;
        const taken = fills.filter((f) => {
          const a = Object.hasOwn(assets, f.assetId) ? assets[f.assetId] : undefined;
          return (
            !!a &&
            a.kind === 'image' &&
            a.copiesPending === true &&
            a.file === f.file &&
            a.hash === f.hash &&
            f.variants.every((v) => copyOf(a.file, v.file))
          );
        });
        if (!taken.length) return { ok: true, filled: [] };
        const nextAssets = { ...assets };
        for (const f of taken) {
          const { copiesPending: _done, ...rest } = assets[f.assetId];
          nextAssets[f.assetId] = f.variants.length
            ? { ...rest, variants: f.variants.map((v) => ({ width: v.width, file: v.file })) }
            : rest;
        }
        const next: ProjectState = { ...session.state, assets: { ...session.state.assets, assets: nextAssets } };
        try {
          await session.persist(next, {
            label: taken.length === 1 ? 'Add image copies' : `Add copies of ${taken.length} images`,
            source: 'system',
            history: false,
            amendHistory: true
          });
        } catch (e) {
          // The assets file changed outside the app: the images keep waiting, and are filled once it has been read.
          if (e instanceof DiskConflictError) return { ok: false, filled: [] };
          throw e;
        }
        return { ok: true, filled: taken.map((f) => f.assetId) };
      },
      (r) => ({ filled: r?.filled.length ?? 0 })
    )
  );
}

/**
 * History retention (spec 18.4): keep at most 100 groups and 512 MiB of history blobs, pruning the oldest
 * groups first, then delete blobs nothing references and imported asset files that neither the project,
 * its retained history, an active run nor a held conflict can still need. Never fails a save.
 */
export function collectGarbage(session: HistoryHost): Promise<void> {
  // Queued behind any save, so a blob is never swept between being written and being recorded.
  return session.serialize(() => session.sweep());
}

/**
 * A sweep a save made due (History let a step go, or enough saves have passed since the last) runs a moment after the
 * save, in its turn like any command, never inside it: no edit waits on a scan of the project's history and asset
 * folders before it is acknowledged. Made due again before it runs, it runs once.
 */
export function sweepSoon(session: HistoryHost) {
  if (session.sweepTimer) return;
  session.sweepTimer = setTimeout(() => {
    session.sweepTimer = null;
    session.collectGarbage().catch(() => undefined);
  }, session.sweepDelayMs);
  session.sweepTimer.unref?.();
}

export async function sweep(session: HistoryHost): Promise<void> {
  const sweeping = perf.span('session.sweep');
  try {
    // A save waiting for reopening may need files only its journal names.
    if (session.unsettled || !(await session.stillOwner())) return;
    session.gcCountdown = 25;
    try {
      await session.collectGarbageNow();
    } catch {
      /* best effort: a failed sweep is retried next time */
    }
    // The documents as saved (#6376), once History is as the sweep leaves it: the record names a step History still has.
    await session.keepSavedDocuments().catch(() => undefined);
  } finally {
    sweeping();
  }
}

/** The size of every stored history version, by hash. */
export async function blobSizes(session: HistoryHost): Promise<Map<string, number>> {
  const blobDir = session.local('history', 'blobs');
  const sizes = new Map<string, number>();
  for (const n of await fs.readdir(blobDir).catch(() => [] as string[])) {
    const m = n.match(/^([a-f0-9]{64})\.json$/);
    if (m) sizes.set(m[1], (await fs.stat(join(blobDir, n)).catch(() => null))?.size ?? 0);
  }
  return sizes;
}

/** Recovery material that is never pruned: the active run's pre-run documents and held conflict versions. */
export function pinnedBlobs(session: HistoryHost): Set<string> {
  const pinned = new Set<string>();
  for (const c of session.activeRun?.before.values() ?? []) pinned.add(sha(c));
  for (const f of session.activeRun?.files.values() ?? []) for (const t of [f.before, f.after]) if (t !== null) pinned.add(sha(t));
  for (const c of session.pending.values()) if (c !== null) pinned.add(sha(c));
  for (const a of session.attempts.values()) if (a.ref !== null) pinned.add(a.ref);
  return pinned;
}

/**
 * Blobs a journal, a run marker, a conflict list or the record of the documents as saved (#6376) on disk names
 * (written by this session or a crash). One that is there but can't be read just now may name any: the fault is thrown,
 * so nothing is collected for it (#6469).
 */
export async function blobsNamedOnDisk(
  session: HistoryHost,
  files = [
    session.local('journal.json'),
    session.local('sessions', 'active-run.json'),
    session.local('conflicts.json'),
    session.local(SAVED_DOCUMENTS_FILE),
    // A save set aside part way (#6425): what its journal names is kept until its files are checked.
    ...(session.partialSave?.asides ?? []).map((a) => join(session.dir, a))
  ]
): Promise<Set<string>> {
  const named = new Set<string>();
  for (const f of files) {
    const t = await readPresent(f);
    if (t) for (const m of t.matchAll(/[a-f0-9]{64}/g)) named.add(m[0]);
  }
  return named;
}

export async function collectGarbageNow(session: HistoryHost) {
  const blobDir = session.local('history', 'blobs');
  const sizes = await session.blobSizes();
  const pinned = session.pinnedBlobs();
  // What branches and forks being made hold (#5168) is kept whatever History keeps: dropping steps frees none of it,
  // so none of it counts toward History's size. A recent turn's state counts once the steps are trimmed.
  const design = await session.designRoots();
  let turns = design.turns;
  // Trimmed on a copy, installed only once it is saved: a failed save leaves History as the disk has it, and the
  // versions it names are kept.
  const next: HistoryFile = { ...session.history, entries: [...session.history.entries] };
  const total = (withTurns = false) => {
    const all = new Set([...pinned, ...next.entries.flatMap(entryBlobs), ...(withTurns ? turns.flatMap((t) => t.blobs) : [])]);
    let bytes = 0;
    for (const b of all) if (!design.blobs.has(b)) bytes += sizes.get(b) ?? 0;
    return bytes;
  };
  let dropped = 0;
  while (next.entries.length > 1 && total() > session.historyByteLimit) {
    // The oldest applied group goes first. With nothing applied, trim redo from its far end instead:
    // dropping the first redo group would leave the next one expecting documents that never return.
    if (next.cursor > 0) {
      noteDropped(next, next.entries.slice(0, 1), 'applied');
      next.entries.shift();
      next.cursor--;
    } else {
      noteDropped(next, next.entries.slice(-1), 'undone');
      next.entries.pop();
    }
    dropped++;
  }
  // Then the oldest turns' states, each a point a fork can no longer start from, never a step of History.
  while (turns.length && total(true) > session.historyByteLimit) turns = turns.slice(1);
  const gone = new Set(design.turns.slice(0, design.turns.length - turns.length).map((t) => t.runId));
  const trimmed = gone.size ? withoutTurns(next, (t) => gone.has(t.runId)) : next;
  if (dropped || trimmed !== next) {
    await writeList(session, trimmed);
    session.history = trimmed;
    session.emit('history');
  }
  const keep = new Set([
    ...pinned,
    ...design.blobs,
    ...turns.flatMap((t) => t.blobs),
    ...session.history.entries.flatMap(entryBlobs),
    ...(await session.blobsNamedOnDisk())
  ]);
  const removed: string[] = [];
  try {
    for (const b of sizes.keys())
      // Nor one found with no list naming it as the project opened (#6424): a step's of one moved away just then, maybe.
      // Nor any while that list may still come, its versions perhaps before it: the next opening collects what is left.
      if (!session.ownList && !keep.has(b) && !keptUnlisted(session.unlisted, 'blobs', b)) {
        // Forgotten first: a design state made later stores again what was taken here, even if a later removal fails.
        session.designCache.forget([b]);
        removed.push(b);
        await fs.rm(join(blobDir, `${b}.json`), { force: true });
      }
  } finally {
    // And again once they are gone: a read outside the queue (storageInfo) that overlapped a removal is not cached.
    session.designCache.forget(removed);
  }
  // What a save of a version that stopped part way left, which no version names.
  await session.versions.collect().catch(() => 0);
  // Nor any imported file, which a step of such a list may name.
  if (!session.unlisted) await session.gateAssets(() => session.collectAssets());
}

/** Delete imported files in static/assets/ that nothing in the project, its retained history or recovery names. */
export async function collectAssets(session: HistoryHost) {
  const inv = await session.assetInventory(session.history, 'sweep');
  if (!inv) return;
  for (const f of inv.files)
    if (inv.unneeded(f) && Date.now() - f.mtimeMs >= ASSET_GRACE_MS && (await session.sameAssetFile(inv.dir, f)))
      await fs.rm(join(inv.dir, f.name), { force: true });
}

/**
 * Whether `f` is still the very file an inventory saw, in the project's own static/assets/ folder: a file written
 * since (by another app) is new and waits its own turn, and a folder swapped for a link is never deleted from.
 */
export async function sameAssetFile(session: HistoryHost, dir: string, f: AssetFile): Promise<boolean> {
  try {
    if (safeJoin(session.dir, 'static/assets') !== dir || !(await fs.lstat(dir)).isDirectory()) return false;
    const st = await fs.lstat(join(dir, f.name));
    return st.isFile() && st.ino === f.ino && st.size === f.bytes && st.mtimeMs === f.mtimeMs && st.ctimeMs === f.ctimeMs;
  } catch {
    return false;
  }
}

/**
 * Whether the importer wrote `f`, a document, video or recording named as it names them: its bytes still have the
 * hash its name gives. The answer is kept for as long as the file stays as it was, so a large video is read once.
 */
export async function wroteWhole(session: HistoryHost, dir: string, f: AssetFile): Promise<boolean> {
  const stamp = `${f.ino}:${f.bytes}:${f.mtimeMs}:${f.ctimeMs}`;
  const known = session.wholeFiles.get(f.name);
  if (known?.stamp === stamp) return known.own;
  const started = Date.now();
  const read = await hashFileAt(join(dir, f.name), () => undefined);
  if (typeof read !== 'object') return false;
  // Only an answer about the very file the inventory saw counts, and is kept only while its stat can be trusted to
  // change with its bytes (not on a disk that keeps whole seconds, nor while it may still be being written).
  const st = await fs.lstat(join(dir, f.name)).catch(() => null);
  if (!st?.isFile() || `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}` !== stamp) return false;
  const own = read.hash.startsWith(f.token);
  const exact = await fs.lstat(join(dir, f.name), { bigint: true }).catch(() => null);
  if (exact && statTrusted(exact, started, session.settleMs)) session.wholeFiles.set(f.name, { stamp, own });
  return own;
}

/** Count new answers, and start over once there are too many to keep. */
export function noteMentions(session: HistoryHost, n: number) {
  session.mentionCount += n;
  if (session.mentionCount <= MENTION_CACHE_LIMIT) return;
  session.mentions.clear();
  session.fileMentions.clear();
  session.mentionCount = n;
}

/**
 * Which of `tokens` (needles, see fileNeedles) the stored version `hash` of the project file `path` names (null when
 * which file it is isn't known). A version that is gone names nothing (nothing can restore it); one that cannot be
 * read is taken to name them all, so that a file it might need is never deleted.
 */
export async function namedIn(session: HistoryHost, hash: string, tokens: string[], path: string | null = null): Promise<string[]> {
  // The same bytes may be stored for the asset document and another file, which read them differently.
  const key = path === ASSETS_DOC ? `${hash}:assets` : hash;
  let known = session.mentions.get(key);
  const unknown = tokens.filter((t) => !known?.has(t));
  if (unknown.length) {
    let text: string;
    try {
      text = await session.getBlob(hash);
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? tokens.filter((t) => known?.get(t)) : tokens;
    }
    session.noteMentions(unknown.length);
    if (!known) {
      known = new Map();
      session.mentions.set(key, known);
    }
    const found = new Set(needlesIn(path, text, unknown));
    for (const t of unknown) known.set(t, found.has(t));
  }
  return tokens.filter((t) => known!.get(t));
}

/** Which of `tokens` the project file `rel` holds; null when it could not be read. */
export async function namedInFile(session: HistoryHost, rel: string, tokens: string[]): Promise<string[] | null> {
  const abs = join(session.dir, rel);
  const gone = (e: unknown) => ((e as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null);
  let stamp: string;
  try {
    const st = await fs.stat(abs);
    stamp = `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`;
  } catch (e) {
    return gone(e);
  }
  let entry = session.fileMentions.get(rel);
  if (entry?.stamp !== stamp) session.fileMentions.set(rel, (entry = { stamp, known: new Map() }));
  const unknown = tokens.filter((t) => !entry!.known.has(t));
  if (unknown.length) {
    let found: Set<string>;
    try {
      found = rel === ASSETS_DOC ? new Set(needlesIn(rel, await fs.readFile(abs, 'utf8'), unknown)) : await searchFile(abs, unknown);
    } catch (e) {
      return gone(e);
    }
    session.noteMentions(unknown.length);
    for (const t of unknown) entry.known.set(t, found.has(t));
  }
  return tokens.filter((t) => entry!.known.get(t));
}

/**
 * Which of `tokens` (needles, see fileNeedles) the project names as it is now: any of its documents in memory, the version on disk of a
 * document held in conflict, and any file in the project folder, whatever kind of file it is, except its tools,
 * caches, history and builds (NOT_SEARCHED, NEVER_SEARCHED) and the imported files themselves. Links are not
 * followed, except to the project's own top-level folders. Anything that cannot be read is taken to name them all.
 */
export async function namedNow(session: HistoryHost, tokens: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const look = (path: string, text: string | null) => {
    if (text)
      for (const t of needlesIn(
        path,
        text,
        tokens.filter((t) => !found.has(t))
      ))
        found.add(t);
  };
  for (const [p, text] of session.docs) look(p, text);
  // Both sides of a held conflict: the version on disk may be kept, wherever a link puts it.
  for (const p of session.pending.keys()) {
    try {
      look(p, await fs.readFile(safeJoin(session.dir, p), 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return new Set(tokens);
    }
  }
  let complete = true;
  const walk = async (rel: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(join(session.dir, rel), { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') complete = false;
      return;
    }
    for (const e of entries) {
      const open = tokens.filter((t) => !found.has(t));
      if (!complete || !open.length) return;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory() || (!rel && e.isSymbolicLink() && OWN_FOLDERS.has(e.name))) {
        if (!NEVER_SEARCHED.has(e.name) && !(!rel && NOT_SEARCHED.has(e.name))) await walk(child);
      } else if (
        e.isFile() &&
        !(rel === 'static/assets' && (IMPORTED_ASSET_RE.test(e.name) || (IMPORTED_WHOLE_RE.test(e.name) && !WHOLE_TEXT_RE.test(e.name))))
      ) {
        const hits = await session.namedInFile(child, open);
        if (hits) hits.forEach((t) => found.add(t));
        else complete = false;
      }
    }
  };
  await walk('');
  return complete ? found : new Set(tokens);
}

/**
 * What still needs each file in static/assets/. The project as it is now comes first (its library, and anything
 * in it that names the file: see namedNow), then recovery material (an active run's starting point, held conflict
 * versions), then each history entry, by either side of every document it changed. A sweep (`mode` 'sweep') only
 * asks the project about files nothing else keeps and that are past their grace period.
 */
export async function assetInventory(session: HistoryHost, h: HistoryFile, mode: 'storage' | 'sweep'): Promise<AssetInventory | null> {
  // Only a real folder inside the project is ever looked at, never one a link (at any level) points elsewhere.
  let dir: string;
  try {
    dir = safeJoin(session.dir, 'static/assets');
  } catch {
    return null;
  }
  if (!(await fs.lstat(dir).catch(() => null))?.isDirectory()) return null;
  const now = Date.now();
  const files: AssetFile[] = [];
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    const st = await fs.lstat(join(dir, name)).catch(() => null);
    if (st?.isFile()) files.push({ name, bytes: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, token: assetToken(name) });
  }
  // The library names its files outright; only the other imported files need a closer look.
  const library = new Set([...libraryFiles(session.docs.get(ASSETS_DOC)), ...libraryFiles(await session.diskContent(ASSETS_DOC))]);
  const listed = (f: AssetFile) => library.has(`static/assets/${f.name}`);
  // A document, video or recording the library no longer lists is read for its hash: an author's own file never
  // counts. A sweep leaves one in its grace period unread, as it would leave it in place.
  const wrote = new Set<string>();
  const names = new Set(files.map((f) => f.name));
  for (const name of session.wholeFiles.keys()) if (!names.has(name)) session.wholeFiles.delete(name);
  for (const f of files)
    if (
      !listed(f) &&
      IMPORTED_WHOLE_RE.test(f.name) &&
      (mode === 'storage' || now - f.mtimeMs >= ASSET_GRACE_MS) &&
      (await session.wroteWhole(dir, f))
    )
      wrote.add(f.name);
  const imported = (f: AssetFile) => IMPORTED_ASSET_RE.test(f.name) || wrote.has(f.name);
  const candidates = files.filter((f) => imported(f) && !listed(f));
  const tokens = [...new Set(candidates.flatMap(fileNeedles))];
  const pinned = new Set<string>();
  const byEntry = h.entries.map(() => new Set<string>());
  const byTurn: AssetInventory['byTurn'] = [];
  let current = new Set<string>();
  if (tokens.length) {
    for (const p of session.attempts.keys()) await session.attemptContent(p);
    const attempted = [...session.attempts.values()].filter((a) => a.ref !== null).map((a) => a.content);
    const recovery: Array<[string, string | null | undefined]> = [
      ...(session.activeRun?.before ?? []),
      ...session.pending,
      ...[...session.attempts].filter(([, a]) => a.ref !== null).map(([p, a]): [string, string | undefined] => [p, a.content])
    ];
    for (const [p, text] of recovery) if (text) for (const t of needlesIn(p, text, tokens)) pinned.add(t);
    // A held attempted version that cannot be read now may name any of them: none is taken while it is so.
    if (attempted.includes(undefined)) for (const t of tokens) pinned.add(t);
    // A conflict list or run marker on disk may name versions too.
    for (const b of await session.blobsNamedOnDisk([session.local('sessions', 'active-run.json'), session.local('conflicts.json')]))
      for (const t of await session.namedIn(b, tokens)) pinned.add(t);
    // So may the design states conversation branches keep (#5168), until they are let go. A recent turn's keeps what it
    // names from a sweep, but not from freeing up space, which lets the turn go instead (reclaimStorage).
    const roots = await session.designRoots();
    for (const [p, b] of roots.docs) for (const t of await session.namedIn(b, tokens, p)) pinned.add(t);
    for (const turn of roots.turns) {
      const named = new Set<string>();
      for (const [p, b] of turn.docs) for (const t of await session.namedIn(b, tokens, p)) named.add(t);
      if (mode === 'sweep') for (const t of named) pinned.add(t);
      else if (named.size) byTurn.push({ runId: turn.runId, named });
    }
    for (const [i, e] of h.entries.entries())
      for (const [p, d] of [...Object.entries(e.docs), ...Object.entries(e.files ?? {})])
        for (const b of [d.before, d.after]) if (b) for (const t of await session.namedIn(b, tokens, p)) byEntry[i].add(t);
    const kept = (f: AssetFile) => namesAsset(pinned, f) || byEntry.some((s) => namesAsset(s, f));
    const ask =
      mode === 'storage'
        ? tokens
        : [...new Set(candidates.filter((f) => !kept(f) && now - f.mtimeMs >= ASSET_GRACE_MS).flatMap(fileNeedles))];
    if (ask.length) current = await session.namedNow(ask);
  }
  const inHistory = (f: AssetFile) => byEntry.some((s) => namesAsset(s, f));
  const inUse = (f: AssetFile) => listed(f) || namesAsset(current, f);
  // A sweep never takes a file in its grace period, nor one whose token it did not ask the project about.
  const due = (f: AssetFile) => mode === 'storage' || now - f.mtimeMs >= ASSET_GRACE_MS;
  return {
    dir,
    files,
    pinned,
    byEntry,
    byTurn,
    imported,
    inUse,
    unneeded: (f) => imported(f) && due(f) && !inUse(f) && !namesAsset(pinned, f) && !inHistory(f)
  };
}

/** Why space cannot be freed now, if so. */
export function reclaimBlocked(session: HistoryHost): string | undefined {
  if (session.readOnly) return session.readOnly.reason;
  if (session.unsettled) return UNSETTLED;
  if (session.activeRun) return 'Wait for the AI to finish, then try again.';
  if (session.pending.size) return 'Resolve the file conflicts in Project health first.';
  return undefined;
}

/**
 * What the project's media and history take on disk, and what freeing up space would do. Removed files kept only
 * for history can go once the history steps that name them are dropped. Steps are dropped from the ends only (the
 * oldest undo steps up to the newest one naming such a file, and the furthest redo steps back to the nearest one),
 * as the byte cap prunes, so every step that stays still undoes and redoes as before.
 */
export async function storagePlan(
  session: HistoryHost,
  h: HistoryFile
): Promise<{
  info: StorageInfo;
  drop: { dir: string; from: number; to: number; files: AssetFile[]; blobs: Map<string, number>; turns: string[] } | null;
}> {
  const inv = await session.assetInventory(h, 'storage');
  const sizes = await session.blobSizes();
  const media = { files: 0, bytes: 0 };
  const kept = { files: 0, bytes: 0 };
  const freeable: AssetFile[] = [];
  for (const f of inv?.files ?? []) {
    if (inv!.inUse(f)) {
      media.files++;
      media.bytes += f.bytes;
      continue;
    }
    if (!inv!.imported(f)) continue;
    // Kept for History's steps or a recent chat turn's state, which can let it go, or pinned by what can't.
    const inHistory = inv!.byEntry.some((s) => namesAsset(s, f)) || inv!.byTurn.some((t) => namesAsset(t.named, f));
    const pinned = namesAsset(inv!.pinned, f);
    if (!inHistory && !pinned) continue;
    kept.files++;
    kept.bytes += f.bytes;
    // Nor one that was here as the project opened with no list naming it (#6424): a list back later may need it too.
    if (inHistory && !pinned && !keptUnlisted(session.unlisted, 'assets', f.name)) freeable.push(f);
  }
  const sum = (blobs: Iterable<string>) => [...new Set(blobs)].reduce((n, b) => n + (sizes.get(b) ?? 0), 0);
  const info: StorageInfo = {
    media,
    kept,
    history: { steps: h.entries.length, bytes: sum(h.entries.flatMap(entryBlobs)) },
    versions: {
      count: session.versions.versions.length,
      bytes: session.versions.totalBytes(),
      ...(session.versions.historyBytes() ? { historyBytes: session.versions.historyBytes() } : {})
    },
    reclaim: null,
    blocked: session.reclaimBlocked()
  };
  if (!inv || !freeable.length) return { info, drop: null };
  const names = (i: number) => freeable.some((f) => namesAsset(inv.byEntry[i], f));
  let from = 0;
  for (let i = h.cursor - 1; i >= 0; i--)
    if (names(i)) {
      from = i + 1;
      break;
    }
  let to = h.entries.length;
  for (let i = h.cursor; i < h.entries.length; i++)
    if (names(i)) {
      to = i;
      break;
    }
  // A recent turn whose design state names a file that goes is let go with it: a fork from it starts with no state.
  const turns = inv.byTurn.filter((t) => freeable.some((f) => namesAsset(t.named, f))).map((t) => t.runId);
  const roots = await session.designRoots();
  const stays = new Set([
    ...session.pinnedBlobs(),
    ...roots.blobs,
    ...roots.turns.filter((t) => !turns.includes(t.runId)).flatMap((t) => t.blobs),
    ...h.entries.slice(from, to).flatMap(entryBlobs),
    ...(await session.blobsNamedOnDisk())
  ]);
  const blobs = new Map<string, number>();
  const goes = (b: string) => !stays.has(b) && sizes.has(b) && !keptUnlisted(session.unlisted, 'blobs', b);
  for (const e of [...h.entries.slice(0, from), ...h.entries.slice(to)])
    for (const b of entryBlobs(e)) if (goes(b)) blobs.set(b, sizes.get(b)!);
  // So do the states of the turns let go, what nothing else keeps of them.
  for (const t of roots.turns) if (turns.includes(t.runId)) for (const b of t.blobs) if (goes(b)) blobs.set(b, sizes.get(b)!);
  const undo = h.entries.slice(0, from);
  const redo = h.entries.slice(to);
  // Everything the author is shown, so a reclaim confirmed for one plan never carries out another.
  const key = sha(
    JSON.stringify({
      cursor: h.cursor,
      undo: undo.map((e) => [e.id, e.docs]),
      redo: redo.map((e) => [e.id, e.docs]),
      files: freeable.map((f) => [f.name, f.bytes]).sort(),
      blobs: [...blobs].sort(),
      turns: [...turns].sort()
    })
  );
  info.reclaim = {
    key,
    files: { files: freeable.length, bytes: freeable.reduce((n, f) => n + f.bytes, 0) },
    historyBytes: [...blobs.values()].reduce((a, b) => a + b, 0),
    undo: undo.map((e) => e.label),
    redo: redo.map((e) => e.label),
    keptUndo: h.cursor - from,
    keptRedo: to - h.cursor
  };
  return { info, drop: { dir: inv.dir, from, to, files: freeable, blobs, turns } };
}

/**
 * What the project's media and history take on disk (see storagePlan). It only reads, outside the queue of writes so
 * it never holds up a save, from a copy of history taken as it starts; reclaimStorage checks the plan again in turn.
 */
export async function storageInfo(session: HistoryHost): Promise<StorageInfo> {
  // What the saved versions take is counted whole, measured now if the opening has not yet (#4398).
  await session.measureVersionSizes();
  return (await session.storagePlan({ ...session.history, entries: [...session.history.entries] })).info;
}

/**
 * Free the space storageInfo offered under `key`: drop the history steps it named, then delete the removed files
 * and history versions only they used. The shorter history is saved before anything is deleted, so a step that
 * stays never needs a file that is gone. Refused, changing nothing, when the plan no longer matches the project.
 */
export function reclaimStorage(session: HistoryHost, key: string): Promise<{ ok: boolean; message?: string; freed?: number }> {
  return session.serialize(async () => {
    const blocked = await session.writeBlocked();
    if (blocked) return { ok: false, message: blocked.error?.message };
    const why = session.reclaimBlocked();
    if (why) return { ok: false, message: why };
    const done = await session.gateAssets(async () => {
      const { drop, info } = await session.storagePlan(session.history);
      if (!drop || info.reclaim?.key !== key)
        return { ok: false, message: 'The project changed since the space was worked out. Check what will be freed, then try again.' };
      const h = session.history;
      const gone = new Set(drop.turns);
      const next: HistoryFile = withoutTurns({ ...h, entries: h.entries.slice(drop.from, drop.to), cursor: h.cursor - drop.from }, (t) =>
        gone.has(t.runId)
      );
      noteDropped(next, h.entries.slice(0, drop.from), 'applied');
      noteDropped(next, h.entries.slice(drop.to), 'undone');
      if (!(await session.listStillOwn())) return { ok: false, message: session.readOnly?.reason ?? LOCK_UNCHECKED };
      await writeList(session, next);
      session.history = next;
      session.emit('history');
      // Another app may have saved a file naming one of them while the plan was worked out: that file stays.
      const named = await session.namedNow([...new Set(drop.files.flatMap(fileNeedles))]);
      let freed = 0;
      let failed = 0;
      const remove = async (path: string, bytes: number) => {
        try {
          await fs.rm(path);
          freed += bytes;
        } catch (e) {
          // Gone already is as good as deleted; anything else is left for a later sweep, which finds it unneeded.
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') failed++;
        }
      };
      for (const f of drop.files)
        if (!namesAsset(named, f) && (await session.sameAssetFile(drop.dir, f))) await remove(join(drop.dir, f.name), f.bytes);
      // Forgotten first, so a design state made later stores again what goes here even if a removal fails, and again
      // once they are gone, so a read outside the queue (storageInfo) that overlapped a removal is not cached.
      session.designCache.forget(drop.blobs.keys());
      for (const [b, bytes] of drop.blobs) await remove(session.local('history', 'blobs', `${b}.json`), bytes);
      session.designCache.forget(drop.blobs.keys());
      // The documents as saved (#6376), as History is left: storing again any text of theirs that went here.
      await session.keepSavedDocuments().catch(() => undefined);
      return {
        ok: true,
        freed,
        ...(failed
          ? {
              message: `${failed === 1 ? 'One file' : `${failed} files`} could not be deleted yet. ${failed === 1 ? 'It is' : 'They are'} removed automatically later.`
            }
          : {})
      };
    });
    return done ?? { ok: false, message: 'Wait for the files being added to finish, then try again.' };
  });
}

export function historyInfo(session: HistoryHost) {
  const h = session.history;
  return {
    canUndo: h.cursor > 0 && !session.activeRun,
    canRedo: h.cursor < h.entries.length && !session.activeRun,
    undoLabel: h.entries[h.cursor - 1]?.label,
    redoLabel: h.entries[h.cursor]?.label,
    entries: h.entries.map((e, i) => ({
      id: e.id,
      label: e.label,
      source: e.source,
      time: e.time,
      revision: e.revision,
      applied: i < h.cursor,
      runId: e.runId,
      ...(e.runId && e.branch ? { branch: e.branch } : {}),
      ...(e.revertsRunId ? { revertsRunId: e.revertsRunId } : {}),
      ...(e.revertsItems ? { revertsItems: { runId: e.revertsItems.runId, keys: [...e.revertsItems.keys] } } : {}),
      ...(e.source === 'ai' && e.kept?.length ? { kept: [...e.kept] } : {}),
      ...(e.guestName ? { guestName: e.guestName } : {}),
      ...(e.preview ? { preview: e.preview } : {}),
      ...(e.source === 'ai' && e.components?.length ? { components: e.components.length } : {})
    })),
    ...(h.droppedRuns ? { droppedRuns: { ...h.droppedRuns } } : {}),
    ...(h.turnStates?.length ? { turnStates: turnStatesStamp(h.turnStates) } : {})
  };
}

/**
 * Which turns' designs History keeps (#5168), as a stamp the editor compares (#5173): it changes as a turn is recorded
 * and as one ages out, so the replies a conversation offers to fork from are read again.
 */
function turnStatesStamp(turns: ReadonlyArray<{ runId: string }>): string {
  return `${turns.length}:${turns[0]?.runId ?? ''}:${turns.at(-1)?.runId ?? ''}`;
}
