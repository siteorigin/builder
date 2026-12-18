/**
 * AI runs: the checkpoint a run holds the project at, its crash-durable marker, the files it writes besides its
 * documents, and committing or rolling it back, with the drafts of sources it wrote kept for recovery. ProjectSession
 * delegates each of these to the function of the same name here, handing itself over as the host.
 */
import { NOTE_CHANGE_SCHEMA, type NoteChange } from '@shared/live/notes';
import { promises as fs } from 'node:fs';
import type { ProjectState } from '@shared/types';
import { CONTENT_MODE_UNLOCK, contentModeOn } from '@pipeline/content-mode';
import { atomicWrite, removeDurable, safeJoin, sha, toJson } from './fsutil';
import { isAuthorShaped, isRunFile, putRunFile, readRunFile, runFileHash, runFileOrder } from './run-files';
import { ENV_DECLARATIONS_FILE, ENV_NAMES_FILE } from '@shared/endpoint-env';
import { endpointInventory } from './endpoints';
import { MAX_ENDPOINT_BYTES, endpointRoute, isApiEndpointFile } from '@shared/endpoints';
import { collectionPathOf } from './documents';
import { perf, timed } from '../perf';
import { changedComponents } from '../runtime/ai-turn-captures';
import type {
  ActiveRunInfo,
  Attempt,
  CommitOptions,
  HistoryEntry,
  HistoryFile,
  Journal,
  PendingNotes,
  PersistOptions,
  ReadOnlyInfo,
  RunMarker,
  SessionEvent
} from './session-types';
import { DiskConflictError, LOCAL_DIR, LOCK_UNCHECKED, UNSETTLED, pendingId, stepsSavedAs } from './session-shared';

/** Sources AI runs wrote or tried to write, a folder per run, in the recovery folder (see keepSourceDraft). */
export const SOURCE_DRAFTS = 'ai-runs';

/** A run's ID as the orchestrator makes it (newId): safe to name a folder with. */
const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** What a committed AI run hands the pictures of the components it changed (see HistoryEntry.components). */
export interface AiTurnCommitted {
  entryId: string;
  runId: string;
  components: Array<{ id: string; name: string }>;
  /** The project as the run found it, and as it left it: each a frozen state, never changed. */
  before: ProjectState;
  after: ProjectState;
}

/**
 * What AI runs need of the project session: ProjectSession itself, as its delegates hand it over (session.ts checks that
 * it has each of these).
 */
export interface AiRunsHost {
  activeRun: ActiveRunInfo | null;
  /** The conversation whose branch the site's design is (session-branches.ts, #5168). */
  readonly branchOwner: string | null;
  /** How many times a design was put on the site in place of another conversation's (#5170). */
  readonly checkouts: number;
  /** Whose design the site held was not known as the project opened (session-branches.ts settleBranch). */
  ownerUnknown: boolean;
  commitRun: (
    label: string,
    guest?: { name: string; grant: string },
    stillWanted?: () => boolean,
    notes?: NoteChange[]
  ) => Promise<boolean>;
  readonly dir: string;
  diskContent: (path: string) => Promise<string | null>;
  docHash: (path: string, text: string) => string;
  docs: Map<string, string>;
  emit: (eventName: string | symbol, ...args: unknown[]) => boolean;
  emitNotes: (pending: PendingNotes[]) => void;
  tickResolutions: (before: ProjectState, after: ProjectState) => Array<Extract<NoteChange, { kind: 'resolve' }>>;
  gcCountdown: number;
  readonly history: HistoryFile;
  holdConflict: (
    path: string,
    builder: string | null,
    reason: string,
    run?: { attempted: Attempt | undefined },
    deletedCode?: { definitionId: string }
  ) => void;
  installHistory: (history: HistoryFile) => Promise<void>;
  readonly landing: Set<string> | null;
  local: (...parts: string[]) => string;
  notesPending: () => PendingNotes[];
  otherAtRoute: (path: string, leaving: ReadonlySet<string>) => Promise<string | null>;
  readonly pending: Map<string, string | null>;
  persist: (next: ProjectState, opts: PersistOptions) => Promise<SessionEvent>;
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
  publishGenerated: (initial: boolean) => Promise<string[]>;
  publishing: <T>(fn: () => Promise<T>) => Promise<T>;
  putBlob: (content: string) => Promise<string>;
  readonly readOnly: ReadOnlyInfo | null;
  removeCanonical: (path: string) => Promise<void>;
  restoreRunFiles: (files: ActiveRunInfo['files']) => Promise<string[]>;
  revertAroundConflicts: (run: ActiveRunInfo, touched: string[], changedOutside: string[]) => Promise<void>;
  revision: number;
  runCheckpoint: (runId: string, conversationId: string | null) => ActiveRunInfo;
  runDesignState: (h: HistoryFile, runId: string, conversationId: string | null, docs: ReadonlyMap<string, string>) => Promise<HistoryFile>;
  runMarker: (before: Map<string, string>, docs: Map<string, string>) => Promise<{ marker: RunMarker; written: ActiveRunInfo['written'] }>;
  saveConflicts: () => Promise<undefined>;
  saveLocalState: () => Promise<void>;
  serialize: <T>(fn: () => Promise<T>, writes?: boolean) => Promise<T>;
  state: ProjectState;
  stillOwner: () => Promise<boolean>;
  storeVersion: (
    name: string,
    why: string | null,
    stopped?: () => boolean
  ) => Promise<{ ok: boolean; message?: string; id?: string; name?: string; missing?: string[] }>;
  sweepSoon: () => void;
  unsettled: boolean;
  versionsBlocked: () => Promise<string | null>;
  writeJournal: (j: Omit<Journal, 'schemaVersion'>, beforeReplace?: () => Promise<boolean>) => Promise<boolean>;
  writeRunMarker: (docs?: Map<string, string>) => Promise<void>;
}

/** Why a request whose conversation's design is no longer the site's does not start. */
export const SITE_MOVED =
  'The site’s design changed while your message was being sent, so the AI didn’t start: check it still fits, then send it again.';

/** `designs`: the count of designs put on the site (checkouts) when the request was sent; it starts only on that one. */
export function beginRun(
  session: AiRunsHost,
  runId: string,
  conversationId: string | null = null,
  designs?: number
): Promise<string | null> {
  return session.serialize(
    timed('session.beginRun', async () => {
      if (session.activeRun) return 'Another AI request is already running.';
      if (!(await session.stillOwner())) return session.readOnly?.reason ?? LOCK_UNCHECKED;
      if (session.unsettled) return UNSETTLED;
      if (session.pending.size) return 'A project file was changed outside SiteOrigin Studio. Resolve it in Project health first.';
      // A request works on its own conversation's design (#5170): never on one put on the site, or taken back to by
      // Undo, after it was sent.
      if ((conversationId && session.branchOwner !== conversationId) || (designs !== undefined && designs !== session.checkouts))
        return SITE_MOVED;
      session.activeRun = session.runCheckpoint(runId, conversationId);
      await session.writeRunMarker();
      return null;
    })
  );
}

/**
 * A run `runId` holding the project as it is now, with nothing of its own written yet, for a request made in
 * conversation `conversationId` (#5168).
 */
export function runCheckpoint(session: AiRunsHost, runId: string, conversationId: string | null): ActiveRunInfo {
  // A state is never changed in place (src/engine/draft.ts): the one the run starts from is kept as it is.
  return {
    id: runId,
    before: new Map(session.docs),
    beforeState: session.state,
    startRevision: session.revision,
    written: new Map(),
    hashes: new Map(),
    files: new Map(),
    conversationId
  };
}

/**
 * Record exactly which files the run has changed (or is about to change), with before and after hashes. Both name
 * stored blobs (a save stores its versions before this names them), so recovery can hold the pre-run version and
 * show the version the run last attempted.
 * `written` lists every version the run has put in each file, so a crash between writing this marker and
 * publishing the batch (the file still holds the previous batch) is still recognised as the run's own work.
 */
export async function writeRunMarker(session: AiRunsHost, docs: Map<string, string> = session.docs) {
  const run = session.activeRun;
  if (!run) return;
  const { marker, written } = await session.runMarker(run.before, docs);
  await atomicWrite(session.local('sessions', 'active-run.json'), toJson(marker));
  run.written = written;
}

/**
 * The active run's marker, were its checkpoint `before` and its documents `docs`, and the versions it lists as the
 * run's (`written`, for the run to take once the marker is on disk: a save turned away keeps none of its own). The
 * checkpoint's versions are stored before this returns, as a marker naming them may be written.
 */
export async function runMarker(
  session: AiRunsHost,
  before: Map<string, string>,
  docs: Map<string, string>
): Promise<{ marker: RunMarker; written: ActiveRunInfo['written'] }> {
  const marking = perf.span('session.runMarker');
  const run = session.activeRun!;
  const paths: RunMarker['paths'] = {};
  const all = new Set([...before.keys(), ...docs.keys(), ...run.written.keys()]);
  const kept: ActiveRunInfo['written'] = new Map([...run.written].map(([p, w]) => [p, new Set(w)]));
  for (const path of all) {
    const b = before.get(path);
    const a = docs.get(path);
    const written = kept.get(path) ?? new Set<string | null>();
    // A document the run has not changed, nor written before, is not in the marker: it needs no hash.
    if (b === a && !written.size) continue;
    const after = a === undefined ? null : session.docHash(path, a);
    if (b !== a) written.add(after);
    if (written.size) kept.set(path, written);
    paths[path] = { before: b === undefined ? null : await session.putBlob(b), after, written: [...written] };
  }
  // The project files it wrote besides its documents: each version it put there is stored as it writes it.
  const files: NonNullable<RunMarker['files']> = {};
  for (const [path, f] of run.files)
    files[path] = {
      before: f.before === null ? null : await session.putBlob(f.before),
      after: runFileHash(f.after),
      written: [...f.written]
    };
  // Building the marker: every document hashed, the run's versions stored. Its write is not in the span.
  marking({ paths: Object.keys(paths).length });
  return { marker: { id: run.id, paths, ...(run.files.size ? { files } : {}) }, written: kept };
}

/** `text`'s SHA-256, worked out again only when the document at `path` holds other text than the run last hashed. */
export function docHash(session: AiRunsHost, path: string, text: string): string {
  const hashes = session.activeRun?.hashes;
  const kept = hashes?.get(path);
  if (kept?.text === text) return kept.hash;
  const hash = sha(text);
  perf.count('run.docsHashed');
  hashes?.set(path, { text, hash });
  return hash;
}

/** Tell whoever keeps the notes (the controller) to make these History moves' note changes (#2000). */
export function emitNotes(session: AiRunsHost, pending: PendingNotes[]): void {
  if (pending.length) session.emit('notes', pending);
}

/** The note moves History lists. */
function listedNotes(session: AiRunsHost): NonNullable<AiRunsHost['history']['notesPending']> {
  return Array.isArray(session.history.notesPending) ? session.history.notesPending : [];
}

/**
 * The note changes History moves made that the notes may not have yet (#2000), oldest first: the controller makes
 * them on opening, as a move made just before a crash left them, and then lets them go (notesApplied).
 */
export function notesPending(session: AiRunsHost): PendingNotes[] {
  // Only records this app wrote: a damaged one is never made, so it cannot spoil the notes (notesApplied lets it go).
  return listedNotes(session).filter(
    (p) =>
      !!p &&
      typeof p.id === 'string' &&
      (p.direction === 'forward' || p.direction === 'back') &&
      Array.isArray(p.changes) &&
      p.changes.length > 0 &&
      p.changes.every((c) => NOTE_CHANGE_SCHEMA.safeParse(c).success)
  );
}

/** Pending records that are not ones this app wrote, to let go of without making them. */
export function notesPendingUnreadable(session: AiRunsHost): string[] {
  const fine = new Set(session.notesPending().map((p) => p.id));
  return listedNotes(session).flatMap((p) => (p && typeof p.id === 'string' && !fine.has(p.id) ? [p.id] : []));
}

/** The notes now have these moves' changes (or never will): they are no longer pending. */
export function notesApplied(session: AiRunsHost, ids: readonly string[]): Promise<void> {
  return session.serialize(async () => {
    const all = Array.isArray(session.history.notesPending) ? session.history.notesPending : [];
    // Records that are not ones this app wrote go too.
    const left = all.filter((p) => !!p && typeof p.id === 'string' && !ids.includes(p.id));
    if (
      (left.length === all.length && Array.isArray(session.history.notesPending)) ||
      session.readOnly ||
      session.unsettled ||
      !(await session.stillOwner())
    )
      return;
    const { notesPending: _gone, ...rest } = session.history;
    await session.installHistory(left.length ? { ...rest, notesPending: left } : rest);
  });
}

/** The project the active run's checkpoint holds (#2838): where it started, with what the author saved during it. */
export function runStartState(session: AiRunsHost): ProjectState | null {
  return session.activeRun?.beforeState ?? null;
}

/** Did the active run change anything? */
export function runChanged(session: AiRunsHost): boolean {
  if (!session.activeRun) return false;
  for (const f of session.activeRun.files.values()) if (f.before !== f.after) return true;
  if (session.activeRun.before.size !== session.docs.size) return true;
  for (const [p, c] of session.docs) if (session.activeRun.before.get(p) !== c) return true;
  return false;
}

/**
 * Write project files besides the documents for the AI run `runId` (#1974, run-files.ts): its API endpoints and the
 * declarations of the variables they read. Each change names the text its file holds now (`expected`, null for none)
 * and the text it is to hold (`next`, null removes it). A file the run wrote already must still hold what it last
 * wrote: one changed since (in the Endpoints panel, say) is the author's, and the run leaves it. The run's marker names
 * every version before any is written, so a rollback or a crash takes them back with its documents, and its History
 * step takes them back and puts them back with them. `conflict` names a file changed meanwhile: nothing more is written.
 * `allowed` is asked as the writes are about to happen (the run may still use these files: Developer mode still on).
 * `refused`, asked first where nothing else writes meanwhile, says why nothing may be written (a new endpoint's route
 * taken since the run looked), or null. A failure after some files were written names them (`written`): the run's
 * marker keeps them, as its History step does.
 */
export function writeRunFiles(
  session: AiRunsHost,
  runId: string,
  changes: Array<{ path: string; expected: string | null; next: string | null }>,
  allowed: () => boolean = () => true,
  refused?: () => Promise<string | null>
): Promise<{ ok: true } | { ok: false; message: string; conflict?: string; written?: string[] }> {
  // Files besides the documents changed, which no 'changed' event tells: the project's automatic backup follows them
  // (#5514). Said when some were written, and when it stopped part way.
  type Written = { ok: true } | { ok: false; message: string; conflict?: string; written?: string[] };
  const told = (r: Written): Written => {
    if (r.ok || r.written?.length) session.emit('run-files-written');
    return r;
  };
  return session
    .serialize(async (): Promise<Written> => {
      const run = session.activeRun;
      if (!run || run.id !== runId) return { ok: false, message: 'That AI request is no longer running.' };
      if (session.unsettled) return { ok: false, message: UNSETTLED };
      if (!(await session.stillOwner())) return { ok: false, message: session.readOnly?.reason ?? LOCK_UNCHECKED };
      if (session.readOnly) return { ok: false, message: session.readOnly.reason };
      // The site's own server code is never content (#2407): Content mode keeps every file the run would write as it is.
      if (contentModeOn(session.state))
        return { ok: false, message: `The site’s API endpoints and their settings are part of how it is built. ${CONTENT_MODE_UNLOCK}` };
      if (!changes.length || new Set(changes.map((c) => c.path)).size !== changes.length)
        return { ok: false, message: 'Name each file to change once.' };
      if (refused && !allowed()) return { ok: false, message: 'API endpoints can no longer be changed from this request.' };
      const no = await refused?.().catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
      if (no) return { ok: false, message: no };
      for (const c of changes) {
        if (!isRunFile(c.path)) return { ok: false, message: `${String(c.path)} is not a file an AI request may change.` };
        if (c.next !== null && Buffer.byteLength(c.next) > MAX_ENDPOINT_BYTES)
          return { ok: false, message: `${c.path} can be at most ${MAX_ENDPOINT_BYTES / 1024} KB.` };
        const kept = run.files.get(c.path);
        if (kept && kept.after !== c.expected)
          return {
            ok: false,
            conflict: c.path,
            message: `${c.path} was changed outside this request since it wrote it, so this request leaves it as it is now.`
          };
        let disk: string | null;
        try {
          disk = await readRunFile(session.dir, c.path);
        } catch (e) {
          return { ok: false, message: (e as Error).message };
        }
        if (disk !== c.expected)
          return { ok: false, conflict: c.path, message: `${c.path} changed outside SiteOrigin Studio since it was read. Read it again.` };
      }
      if (!allowed()) return { ok: false, message: 'API endpoints can no longer be changed from this request.' };
      // Each new version stored and named in the marker as the run's before any file takes it. What the run held of each
      // before is kept, to be put back for any that is then not written.
      const was = new Map(
        changes.map((c) => [
          c.path,
          run.files.has(c.path) ? { ...run.files.get(c.path)!, written: new Set(run.files.get(c.path)!.written) } : null
        ])
      );
      const unwritten = async (left: typeof changes) => {
        for (const c of left) {
          const prior = was.get(c.path);
          if (prior) run.files.set(c.path, prior);
          else run.files.delete(c.path);
        }
        await session.writeRunMarker();
      };
      for (const c of changes) {
        const f = run.files.get(c.path) ?? { before: c.expected, after: c.expected, written: new Set<string | null>() };
        if (c.next !== null) await session.putBlob(c.next);
        f.written.add(runFileHash(c.next));
        f.after = c.next;
        run.files.set(c.path, f);
      }
      await session.writeRunMarker();
      for (const [i, c] of changes.entries()) {
        let put: boolean;
        try {
          put = allowed() && (await putRunFile(session.dir, c.path, runFileHash(c.expected), c.next, allowed));
        } catch (e) {
          // This one may have been written: the marker keeps it. Those after it never were.
          await unwritten(changes.slice(i + 1));
          throw e;
        }
        if (put) continue;
        // Changed in the moment before it was replaced (or the run may no longer write): it keeps what it holds, as do
        // the files after it, never written, and the marker says so.
        await unwritten(changes.slice(i));
        const written = i ? { written: changes.slice(0, i).map((w) => w.path) } : {};
        if (!allowed()) return { ok: false, message: 'API endpoints can no longer be changed from this request.', ...written };
        return {
          ok: false,
          conflict: c.path,
          message: `${c.path} changed outside SiteOrigin Studio as it was being saved. Read it again.`,
          ...written
        };
      }
      return { ok: true };
    })
    .then(told, (e: unknown) => {
      session.emit('run-files-written');
      throw e;
    });
}

/**
 * Commit the run as one history group; `guest` is the live-session guest it ran for (#769), if any: their name and admission.
 * `stillWanted` is asked before the run is decided and again as its journal is about to take its place, the moment
 * it is decided: false keeps the run open, so it is rolled back (abortRun), and throws a cancellation (a guest's access
 * taken away while it finished).
 */
export function completeRun(
  session: AiRunsHost,
  label: string,
  guest?: { name: string; grant: string },
  stillWanted?: () => boolean,
  notes: NoteChange[] = []
): Promise<boolean> {
  return session.serialize(() => session.commitRun(label, guest, stillWanted, notes));
}

/**
 * completeRun for a request that asked for named versions of the site as its changes leave it (#1947): once the run
 * is committed, each is saved in the same turn of the queue, so no edit of the author's lands between the AI's
 * changes and the version that holds them. A run that kept nothing saves none (`committed` false). `stopped`: the
 * request was stopped after its changes were kept, so a version not yet saved is never listed.
 */
export function completeRunWithVersions(
  session: AiRunsHost,
  label: string,
  names: string[],
  stillWanted?: () => boolean,
  stopped?: () => boolean,
  notes: NoteChange[] = []
): Promise<{ committed: boolean; versions: Array<{ name: string; ok: boolean; message?: string; id?: string; missing?: string[] }> }> {
  return session.serialize(async () => {
    const committed = await session.commitRun(label, undefined, stillWanted, notes);
    const versions: Array<{ name: string; ok: boolean; message?: string; id?: string; missing?: string[] }> = [];
    if (!committed) return { committed, versions };
    for (const name of names) {
      // Stopped once the changes are kept: no version not yet begun is captured.
      if (stopped?.()) {
        versions.push({ name, ok: false, message: 'Canceled' });
        continue;
      }
      // One version that fails says so on its own, and the others it follows or precedes keep their outcomes.
      const r = await (async () => session.storeVersion(name, await session.versionsBlocked(), stopped))().catch((e: unknown) => ({
        ok: false,
        message: (e as Error).message,
        name: undefined
      }));
      versions.push({ ...r, name: r.name ?? name });
    }
    return { committed, versions };
  });
}

/** completeRun's work, run inside serialize. */
export async function commitRun(
  session: AiRunsHost,
  label: string,
  guest?: { name: string; grant: string },
  stillWanted?: () => boolean,
  notes: NoteChange[] = []
): Promise<boolean> {
  {
    const run = session.activeRun;
    if (!run) return false;
    // Another app took the project over, the lock could not be checked, or a save of the run did not finish:
    // reopening decides what happens to this run's files (its marker is still on disk), so nothing more is written.
    if (session.unsettled || !(await session.stillOwner())) {
      session.activeRun = null;
      if (!session.readOnly) session.unsettled = true;
      throw new Error(session.readOnly?.reason ?? UNSETTLED);
    }
    const changed: HistoryEntry['docs'] = {};
    const paths = new Set([...run.before.keys(), ...session.docs.keys()]);
    for (const p of paths) {
      const b = run.before.get(p);
      const a = session.docs.get(p);
      if (b === a) continue;
      changed[p] = { before: b === undefined ? null : await session.putBlob(b), after: a === undefined ? null : await session.putBlob(a) };
    }
    // Only a collection whose documents the run changed: one synced back to just what it was is no part of the step.
    const synced = [...(run.synced ?? [])].filter((c) => Object.keys(changed).some((p) => collectionPathOf(p)?.collectionId === c));
    // The project files it wrote besides its documents (#1974), each recorded once as the run leaves it.
    const files: NonNullable<HistoryEntry['files']> = {};
    for (const [p, f] of run.files)
      if (f.before !== f.after)
        files[p] = {
          before: f.before === null ? null : await session.putBlob(f.before),
          after: f.after === null ? null : await session.putBlob(f.after)
        };
    // The pinned notes the run changed (#2000) are its step's too, made once it is kept: a run that changed only them
    // still has a step, so its turn can be undone. So are the notes whose tasks it ticked off (#4040), resolved with it.
    const ticked = session
      .tickResolutions(run.beforeState, session.state)
      .filter((t) => !notes.some((c) => c.kind === 'resolve' && c.id === t.id));
    if (ticked.length) notes = [...notes, ...ticked];
    const pending = notes.length ? [{ id: pendingId(), changes: notes, direction: 'forward' as const }] : [];
    // The components it changed in place, pictured before and after it once it is kept (#3466).
    const after = session.state;
    const components = changedComponents(run.beforeState, after, Object.keys(changed)).map((id) => ({
      id,
      name: after.components[id].name
    }));
    // Content mode's step (#2403) only when all it saved passed the check: files the run wrote beside its documents never did.
    const planned =
      Object.keys(changed).length || Object.keys(files).length || notes.length
        ? session.planHistory(
            changed,
            {
              label,
              source: 'ai',
              runId: run.id,
              contentMode: contentModeOn(session.state) && !Object.keys(files).length,
              ...(guest ? { guestName: guest.name, guestGrant: guest.grant } : {}),
              ...(synced.length ? { synced } : {}),
              ...(notes.length ? { notes, notesPending: pending } : {}),
              ...(components.length ? { components } : {})
            },
            session.revision,
            files
          )
        : null;
    // The design state its turn left (#5168), recorded in the step that keeps its changes, and the branch of the
    // conversation it was asked in moved there when it changed a document: decided, and taken back on a crash, with
    // them. One that changed only notes or other files moves no branch.
    if (planned) {
      const before = session.history;
      planned.history = await session.runDesignState(
        planned.history,
        run.id,
        Object.keys(changed).length ? run.conversationId : null,
        session.docs
      );
      if (Object.keys(changed).length) stepsSavedAs(planned.history, before, planned.entryId, run.conversationId);
    }
    if (stillWanted && !stillWanted()) throw new Error('Canceled');
    // From here a failure is settled by reopening: recovery either finishes the run or restores its checkpoint.
    session.activeRun = null;
    let refused = false;
    try {
      if (planned) {
        // The journal is the decision. Before it is on disk, a crash restores the checkpoint (the marker is still
        // there); once it is, recovery records the run's step and clears the marker, so the finished work is kept.
        refused = !(await session.writeJournal(
          { writes: [], deletes: [], history: planned.history, revision: session.revision, finishRun: run.id },
          stillWanted ? async () => stillWanted() : undefined
        ));
      } else {
        // Nothing changed: restoring the checkpoint and keeping the run are the same thing.
        await removeDurable(session.local('sessions', 'active-run.json'));
        // Its turn still left a design state (#5168): the project as it stands, a History step it took included. It
        // moves no branch, as it committed nothing. Best effort: the request's end records it otherwise.
        await session
          .runDesignState(session.history, run.id, null, session.docs)
          .then((h) => session.installHistory(h))
          .catch(() => undefined);
      }
    } catch (e) {
      session.unsettled = true;
      throw e;
    }
    // Turned away at the moment of decision: nothing replaced the journal, and the run is open again to be rolled back.
    if (refused) {
      session.activeRun = run;
      throw new Error('Canceled');
    }
    if (planned) {
      try {
        await session.installHistory(planned.history);
        // Kept in the site's owner's conversation, its changes make the site that conversation's own design (#5170).
        if (Object.keys(changed).length && run.conversationId && run.conversationId === session.branchOwner) session.ownerUnknown = false;
        await removeDurable(session.local('sessions', 'active-run.json'));
        await removeDurable(session.local('journal.json'));
      } catch {
        // The run is decided and kept: reopening finishes recording it. Until then nothing else is written.
        session.unsettled = true;
        session.emit('history');
        return true;
      }
    }
    if (planned && (planned.pruned || --session.gcCountdown <= 0)) session.sweepSoon();
    session.emitNotes(pending);
    // Told once the step is kept, never awaited: picturing the components takes place outside the session's queue.
    if (planned && components.length) {
      try {
        session.emit('ai-turn', {
          entryId: planned.entryId,
          runId: run.id,
          components,
          before: run.beforeState,
          after
        } satisfies AiTurnCommitted);
      } catch {
        // A listener that fails takes nothing from the turn, which is kept.
      }
    }
    session.emit('history');
    return !!planned;
  }
}

/**
 * Restore the pre-run state (failure or cancellation). `kept`: the project files the run wrote besides its documents
 * (#1974) that were changed outside it since, left as they are; every other is back as it was.
 * `restart`: a run that hands the request to another model (#3866) takes a fresh checkpoint for it in the same step,
 * once every change is back as it was, so no other command reaches the project between the two. `restarted` says it
 * did; a caller that then does not go on gives the project back with another abortRun.
 * `wanted` is asked as the rollback is about to start (#6943): when it says no, the run keeps the project as it has it,
 * and `calledOff` says so.
 */
export function abortRun(
  session: AiRunsHost,
  restart?: string,
  wanted?: () => boolean
): Promise<{ restored: boolean; conflict?: string; kept?: string[]; restarted?: true; calledOff?: true }> {
  return session.serialize(async () => {
    const run = session.activeRun;
    if (!run) return { restored: false };
    // As in completeRun: when this session cannot write, the marker stays and reopening restores the checkpoint.
    // A save of the run that failed part way leaves a journal that reopening rolls forward before that, so the
    // marker must survive it too.
    if (session.unsettled || !(await session.stillOwner())) {
      session.activeRun = null;
      if (!session.readOnly) session.unsettled = true;
      return { restored: false };
    }
    if (wanted && !wanted()) return { restored: false, calledOff: true };
    const touched = [...new Set([...run.before.keys(), ...session.docs.keys()])].filter((p) => run.before.get(p) !== session.docs.get(p));
    const changedOutside: string[] = [];
    let kept: string[] = [];
    session.activeRun = null;
    try {
      // Verify, byte for byte, that every file the run touched still holds what the run wrote.
      for (const p of touched) if ((await session.diskContent(p)) !== (session.docs.get(p) ?? null)) changedOutside.push(p);
      if (touched.length && !changedOutside.length) {
        try {
          // A rollback commits nothing of any branch's (#5168): the heads stay where the committed changes left them.
          await session.persist(run.beforeState, { label: 'Revert AI changes', history: false, source: 'system', branch: null });
        } catch (e) {
          if (!(e instanceof DiskConflictError)) throw e;
          changedOutside.push(e.path);
          // A collection's settings changed outside (a source attached): its entries the run wrote are held too,
          // never taken back under it.
          const settings = collectionPathOf(e.path);
          if (settings && settings.entryId === undefined)
            for (const p of touched)
              if (collectionPathOf(p)?.collectionId === settings.collectionId && collectionPathOf(p)?.entryId !== undefined)
                changedOutside.push(p);
        }
      }
      if (changedOutside.length) await session.revertAroundConflicts(run, touched, changedOutside);
      kept = await session.restoreRunFiles(run.files);
      await removeDurable(session.local('sessions', 'active-run.json'));
    } catch (e) {
      // The marker may still be on disk: reopening restores the checkpoint, and nothing is written until then.
      session.unsettled = true;
      throw e;
    }
    let restarted = false;
    if (restart && !changedOutside.length && !kept.length) {
      session.activeRun = session.runCheckpoint(restart, run.conversationId);
      try {
        await session.writeRunMarker();
        restarted = true;
      } catch {
        // No marker, no run: the request ends with the project restored, as it would have without the restart.
        session.activeRun = null;
        await removeDurable(session.local('sessions', 'active-run.json')).catch(() => undefined);
      }
    }
    try {
      session.emit('history');
    } catch (e) {
      // A listener that throws never leaves the project held by a checkpoint nobody will be told about.
      if (restarted) {
        session.activeRun = null;
        await removeDurable(session.local('sessions', 'active-run.json')).catch(() => undefined);
      }
      throw e;
    }
    const files = kept.length ? { kept } : {};
    return changedOutside.length
      ? { restored: false, conflict: changedOutside[0], ...files }
      : { restored: !kept.length, ...files, ...(restarted ? { restarted: true as const } : {}) };
  });
}

/**
 * Whether bringing endpoint `path` back would give its route a second endpoint (#1974): one there now in the other
 * language or a group, other than those in `leaving`, or no way to tell (the project's endpoints could not all be
 * listed), which refuses too.
 */
/**
 * Another endpoint found answering at endpoint `path`'s route, other than those in `leaving`, or null (#3062): for a
 * rollback, which puts a deleted endpoint back unless one is surely there, as a list cut short proves nothing.
 */
export async function otherAtRoute(session: AiRunsHost, path: string, leaving: ReadonlySet<string>): Promise<string | null> {
  const { endpoints } = await endpointInventory(session.dir);
  return endpoints.find((e) => e.file !== path && !leaving.has(e.file) && e.route === endpointRoute(path))?.file ?? null;
}

export async function routeTaken(session: AiRunsHost, path: string, leaving: ReadonlySet<string> = new Set()): Promise<string | null> {
  const { endpoints, complete } = await endpointInventory(session.dir);
  const same = endpoints.find((e) => e.file !== path && !leaving.has(e.file) && e.route === endpointRoute(path));
  return same ? same.file : complete ? null : 'endpoints this app could not all list';
}

/**
 * Put back the project files a run wrote besides its documents (#1974) as they were before it, each only while it
 * still holds a version the run put there: one changed since is the author's, left as it is and named. Says which
 * were left; any restored is announced (`run-files`), so the preview can read changed declarations again.
 */
export async function restoreRunFiles(session: AiRunsHost, files: ActiveRunInfo['files']): Promise<string[]> {
  const kept: string[] = [];
  const restored: string[] = [];
  for (const path of runFileOrder(files.keys())) {
    const f = files.get(path)!;
    if (!f.written.size) continue;
    // Names the author changed since keep the declarations that read them.
    if (path === ENV_DECLARATIONS_FILE && kept.includes(ENV_NAMES_FILE)) continue;
    // A file that cannot be read for any other reason stops the rollback: reopening tries it again.
    const disk = await readRunFile(session.dir, path).catch((e: unknown) => (isAuthorShaped(e) ? undefined : Promise.reject(e)));
    if (disk === f.before) continue;
    const h = disk === undefined ? undefined : runFileHash(disk);
    // An endpoint the run deleted is never brought back beside another made for its route since (#3062): one the run
    // made itself goes as it is rolled back.
    const taken =
      disk === null &&
      f.before !== null &&
      isApiEndpointFile(path) &&
      (await session.otherAtRoute(path, new Set([...files].filter(([, g]) => g.before === null).map(([p]) => p)))) !== null;
    if (h !== undefined && !taken && (disk === f.after || f.written.has(h)) && (await putRunFile(session.dir, path, h, f.before)))
      restored.push(path);
    else kept.push(path);
  }
  if (restored.length) session.emit('run-files', restored);
  return kept;
}

/**
 * Keep a source an AI run wrote or tried to write in the project's recovery folder (spec 14.3): a patch the checks
 * refused (`rejected`), or one that landed (`applied`), kept in case the run is reverted. Returns the file's
 * project-relative path, or null when nothing is written: a project open read-only, or a run that no longer holds it.
 */
export function keepSourceDraft(
  session: AiRunsHost,
  runId: string,
  definitionId: string,
  source: string,
  kind: 'rejected' | 'applied'
): Promise<string | null> {
  return session.serialize(async () => {
    if (session.readOnly || session.activeRun?.id !== runId || !RUN_ID.test(runId)) return null;
    // Named for the component and what was written, so the same source kept twice is one file.
    const name =
      definitionId
        .replace(/[^A-Za-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'component';
    const rel = `${LOCAL_DIR}/recovery/${SOURCE_DRAFTS}/${runId}/${kind}/${name}-${sha(`${definitionId}\0${source}`).slice(0, 12)}.svelte`;
    await atomicWrite(safeJoin(session.dir, rel), source);
    return rel;
  });
}

/**
 * Let go of the copies keepSourceDraft made of a finished run's patches that landed: the project has them now. Only
 * those files go; refused drafts stay, and so does anything else in the folder.
 */
export function discardAppliedDrafts(session: AiRunsHost, runId: string, paths: string[]): Promise<void> {
  return session.serialize(async () => {
    if (session.readOnly || !RUN_ID.test(runId)) return;
    const run = `${LOCAL_DIR}/recovery/${SOURCE_DRAFTS}/${runId}`;
    for (const p of paths)
      if (p.startsWith(`${run}/applied/`) && !p.slice(run.length).split('/').includes('..')) await removeDurable(safeJoin(session.dir, p));
    // Emptied folders go too; one that still holds something stays.
    for (const dir of [`${run}/applied`, run]) await fs.rmdir(safeJoin(session.dir, dir)).catch(() => undefined);
  });
}

/**
 * Some files a cancelled run touched were changed outside the app. Every other file goes back to its pre-run
 * version; each changed file keeps its external version on disk, with the pre-run version held for the user to
 * choose (spec 18.5). The project's documents in memory are the pre-run state, which is always consistent.
 */
export async function revertAroundConflicts(session: AiRunsHost, run: ActiveRunInfo, touched: string[], changedOutside: string[]) {
  const changedFiles = await session.publishing(async () => {
    for (const p of touched) {
      const before = run.before.get(p) ?? null;
      const disk = await session.diskContent(p);
      // Checked again right before replacing it: a file saved elsewhere since the first check is held too.
      if (changedOutside.includes(p) || (disk !== before && disk !== (session.docs.get(p) ?? null))) {
        // What the run last wrote to it is kept beside the pre-run version, for the user to see what was at stake.
        const tried = session.docs.get(p);
        session.holdConflict(p, before, 'Changed outside SiteOrigin Studio during an AI run.', {
          attempted: tried === undefined ? { ref: null } : { ref: sha(tried), content: tried }
        });
        continue;
      }
      if (disk === before) continue;
      if (before === null) await session.removeCanonical(p);
      else await atomicWrite(safeJoin(session.dir, p), before);
      session.landing?.add(p);
    }
    session.state = run.beforeState;
    session.docs = new Map(run.before);
    await session.saveConflicts();
    return session.publishGenerated(false);
  });
  session.revision++;
  await session.saveLocalState();
  session.emit('changed', {
    revision: session.revision,
    changedDocs: touched,
    changedFiles,
    label: 'Revert AI changes',
    source: 'system'
  } satisfies SessionEvent);
}
