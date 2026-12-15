/**
 * The shapes ProjectSession (session.ts) and the modules it delegates to share: History, AI run checkpoints and markers,
 * the publication journal, conflicts, and how a change is saved. Types only, so any of them can import it.
 */
import type { NoteChange } from '@shared/live/notes';
import type { ProjectState } from '@shared/types';
import type { EditOperation, ToolError } from '@shared/ops';
import type { GuestRole } from '@shared/live/limits';

export interface ReadOnlyInfo {
  reason: string;
  /** Why there is no preview, when the project cannot be unlocked and so has none. */
  preview?: string;
  /** The lock may belong to a crashed or unreachable app; the user can take it over. */
  canUnlock: boolean;
  /** The owner the user is shown: unlocking takes over this owner only. */
  lockToken?: string;
  /**
   * Open read-only because its theme pin can't be met by the themes installed here (#4993): downloading the release it
   * needs from the theme catalogue, and reopening it, repairs it.
   */
  themeMissing?: true;
}

/** What a live-session guest's admission let it do when it made a change (HistoryEntry.guestAccess). */
export interface GuestAccess {
  role: GuestRole;
  /** How many times the host had narrowed the admission's role (the live host's grant generation). */
  generation: number;
  /**
   * A copy editor's edit as the host checked it (#4648): its Undo or Redo is asked again as that edit, made over the
   * project as it is by then (copyEditorBatchProblem), so a field the host has since kept from copy editors stays the
   * host's to change back. Kept with the step, so a save the host finished later, or History read again, still has it.
   */
  operations?: EditOperation[];
}

export interface HistoryEntry {
  id: string;
  label: string;
  source: 'user' | 'ai' | 'system';
  time: string;
  revision: number;
  /** Document path -> blob hash before and after (null = absent). */
  docs: Record<string, { before: string | null; after: string | null }>;
  /**
   * The project files an AI run wrote besides its documents (#1974, run-files.ts), path -> blob hash before and after:
   * its API endpoints and variable declarations, taken back and put back with the documents.
   */
  files?: Record<string, { before: string | null; after: string | null }>;
  coalesceKey?: string;
  runId?: string;
  /**
   * The AI run whose change this entry took back on its own, keeping the edits made after it (issue 164): while this
   * entry is applied, that run's turn reads as undone. Never on the AI run's own entry, which `runId` names.
   */
  revertsRunId?: string;
  /**
   * The changes of an AI run's step this entry took back on their own (#4549), by their keys (turn-review.ts turnRows),
   * keeping the run's other changes: while this entry is applied, those changes read as undone. The entry that takes
   * back the last of them takes back the whole run, and has `revertsRunId` too.
   */
  revertsItems?: { runId: string; keys: string[] };
  /**
   * On an AI run's step, the changes of it the author chose to keep when asked to review them (#4549), by their keys.
   * Only a record of that choice: it changes nothing in the project, and no Undo or Redo changes it.
   */
  kept?: string[];
  /** The live-session guest who made this change, by the name the host let them in under (#765); on an AI step, the guest the AI ran for (#769). */
  guestName?: string;
  /**
   * The View as preview the author made this change in (#5206), by the editor's name for it: while that preview is on,
   * only its own steps are undone or redone, and none of them ever joins a step made outside it.
   */
  preview?: string;
  /** That guest's admission (the live host's grant id), so an Undo of this step can tell them (#2192). Never shown. */
  guestGrant?: string;
  /**
   * What that admission let the guest do when it made this change (#4648): its role, and how many times the host had
   * narrowed it. The guest undoes or redoes it itself only while its access has not narrowed since. Never shown.
   */
  guestAccess?: GuestAccess;
  /** A guest's own Undo or Redo of an edit of theirs (#4648, session-guest-history.ts): that edit, by its ID. */
  guestStep?: { of: string; direction: 'undo' | 'redo' };
  /**
   * A saved version's restore (#1474). It may rewrite a synced collection's entries, as no edit may, so taking it back
   * or putting it back again may too: Undo returns what the last sync wrote, Redo the version's own.
   */
  restore?: true;
  /**
   * The step put conversation `to`'s design on the site in place of conversation `from`'s (#5170, null: none's). Taking
   * it back makes the site `from`'s again, and putting it back `to`'s: the author's saves go to that
   * conversation's branch, never to the one open when the design it holds is another's.
   */
  switched?: {
    from: string | null;
    /**
     * Set when the design the switch left was no conversation's known one (ProjectSession.ownerUnknown, #5406): taken
     * back, it is told as such, never as the main design.
     */
    fromUnknown?: true;
    to: string;
    /**
     * The conversation holding the site as the switch was last taken back, when the site was known to be its design: put
     * back, the switch gives the site to it, so one that took the site as it was after the switch keeps its later steps.
     */
    back?: string;
    /**
     * The conversations a variation was kept in since (#5176): their heads have moved on from the designs this step
     * moves between, so it is never taken back or put back for them, which would put the older design back as theirs.
     */
    kept?: string[];
  };
  /**
   * The conversation whose branch the step was saved as (#5170). Taken back or put back while another holds the site
   * (one that took it as it was), that conversation's branch moves with it too (CommitOptions.follows).
   */
  branch?: string;
  /**
   * The collections an AI run's own syncs of their sources wrote (#1964). Like a restore, taking the run back or putting
   * it back again may rewrite their entries: Undo returns what was there before the run, Redo what its sync wrote.
   */
  synced?: string[];
  /**
   * The pinned notes an AI run pinned, resolved or reopened (#2000), which follow its step: taken back with it on
   * Undo and made again on Redo (applyNoteChanges). On a step that takes a run back on its own (`revertsRunId`), they
   * are that run's, and `notesBack` says they are taken back while this step is applied.
   */
  notes?: NoteChange[];
  notesBack?: true;
  /**
   * Saved while the project was in Content mode (#2403), so it passed Content mode's check: only such a step is taken
   * back or put back while Content mode is on. One made before it was turned on may be the design it protects.
   */
  contentMode?: true;
  /**
   * On an AI run's step, the component definitions it changed in place (there before and after it), by ID with the
   * name each had after it: the ones pictured before and after the turn (#3466, main/runtime/ai-turn-captures).
   */
  components?: Array<{ id: string; name: string }>;
}

/**
 * Note changes a History move still has to make to the project's notes (#2000), written with the move itself so a
 * crash before the notes are saved finishes them on reopening (ProjectSession.notesPending).
 */
export interface PendingNotes {
  id: string;
  changes: NoteChange[];
  direction: 'forward' | 'back';
}

export interface HistoryFile {
  /** The document format of the versions these entries restore. */
  schemaVersion: number;
  entries: HistoryEntry[];
  /** Number of entries currently applied (entries beyond this are redoable). */
  cursor: number;
  /**
   * AI runs whose step History has let go, and whether that step was applied or undone when it went, so the chat
   * turn that made it still shows where its change stands (issue 276). Oldest first, at most DROPPED_RUN_LIMIT.
   */
  droppedRuns?: Record<string, DroppedRun>;
  /** Note changes History moves made that the notes may not have yet (PendingNotes), oldest first. */
  notesPending?: PendingNotes[];
  /**
   * The project's revision as this file was written (#3841). A save that records History records its revision here
   * rather than in `.siteorigin/state.json` as well, one write fewer; opening takes the later of the two. Only on disk:
   * the session's own History never carries it.
   */
  revision?: number;
  /**
   * The design state of each conversation branch (#5168), by conversation ID: kept with History so a save moves the
   * head of the branch it belongs to in the same journal as its documents. Absent when no conversation is a branch.
   */
  branches?: Record<string, BranchState>;
  /**
   * The design state each recent chat turn left (#5168), by its run ID, oldest first and at most HISTORY_LIMIT: what a
   * fork from that turn starts from. A turn no longer listed has aged out, and so has its state.
   */
  turnStates?: TurnState[];
  /**
   * The conversation holding the site as History was last saved (#5170), or the one a switch saved with it gave the site
   * to: opened again, the project gives the site to it while its head is still the site's design, before another whose
   * head is the same.
   */
  holder?: string;
}

/**
 * A conversation branch's design state (#5168): each a ref, the hash of a stored manifest of the site's canonical
 * documents (design-state.ts). `base` is where it was forked, `head` where its committed changes have taken it. Both
 * are null for a fork from a turn whose state had aged out of History, until a change of its own gives it a head.
 * `parent` (#5437): the conversation it was forked from, when `base` is that conversation's own design as it was then,
 * so the two branches' changes since can be told apart (session-adopt.ts commonBase). `fromHead`: `base` was the
 * parent's branch head as it was forked, so it descends from the parent's own base too.
 */
export interface BranchState {
  base: string | null;
  head: string | null;
  parent?: string;
  fromHead?: true;
}

/** The design state a chat turn left (#5168): its run, and the ref of the site as the turn ended. */
export interface TurnState {
  runId: string;
  ref: string;
}

/**
 * Where an AI run's step stood when History let it go: still in the site, or undone; `partly` in the site with some
 * of its changes undone on their own (#4549), as a step History let go applied had taken them back.
 */
export type DroppedRun = 'applied' | 'undone' | 'partly';

/** The AI run holding the project (ProjectSession.activeRun): its checkpoint, and what it has written. */
export interface ActiveRunInfo {
  id: string;
  before: Map<string, string>;
  beforeState: ProjectState;
  startRevision: number;
  written: Map<string, Set<string | null>>;
  hashes: Map<string, { text: string; hash: string }>;
  /** The run took its one History step (stepHistoryForRun, #2012): its checkpoint is where that step left the project. */
  stepped?: true;
  /** The collections the main process's own syncs wrote for this run (#1964), which its History step may then rewrite. */
  synced?: Set<string>;
  /**
   * The project files the run wrote besides its documents (writeRunFiles), by path: the text each held before the run
   * (null: none), the text the run left (null: removed), and every version (by hash) it put there.
   */
  files: Map<string, { before: string | null; after: string | null; written: Set<string | null> }>;
  /** The conversation the run's request was made in (#5168), whose branch its committed changes move: null for none. */
  conversationId: string | null;
}

/**
 * `sessions/active-run.json`: what an AI run has changed, file by file, so a crash restores its checkpoint. `before` and
 * `after` name stored versions; `written` every version the run has put in the file.
 */
export interface RunMarker {
  id: string;
  paths: Record<string, { before: string | null; after: string | null; written: Array<string | null> }>;
  /** The same for the project files the run wrote besides its documents (ActiveRunInfo.files). */
  files?: Record<string, { before: string | null; after: string | null; written: Array<string | null> }>;
}

/**
 * The publication journal: everything one change does, written durably before any of it is. Recovery rolls it
 * forward, so a crash leaves the whole change or none of it. Besides the documents it carries the history the change
 * leaves (so the undo position moves with the documents) and, for a finishing AI run, the run it finishes.
 */
export interface Journal {
  schemaVersion: number;
  writes: Array<{ path: string; blob: string; before: string | null }>;
  deletes: Array<{ path: string; before: string }>;
  /** The history file after this change. Absent when the change leaves history as it is. */
  history?: HistoryFile;
  /** The project revision after this change. */
  revision?: number;
  /**
   * In a session that opened without History's file (#6424), the hashes of the lists it wrote: recovery puts `history` in
   * place only over one of them, or where there is none, never over a list that came back meanwhile.
   */
  ownLists?: readonly string[];
  /** The AI run this change completes: its marker goes once the change is done. */
  finishRun?: string;
  /**
   * Project files besides documents (#1974, run-files.ts) an Undo or Redo of AI steps moves with them, each from the
   * version it holds (`from`) to another (`to`), by blob hash, null for none: put in place after the documents, and by a
   * recovery that comes first, only while each still holds `from`.
   */
  runFiles?: Array<{ path: string; from: string | null; to: string | null }>;
  /**
   * The marker of the AI run this change was saved into the checkpoint of (an edit saved while the run waits for an
   * answer, #1281): it replaces the run's marker once the change is done, so stopping the run, or a crash, restores a
   * checkpoint that holds the change.
   */
  runMarker?: RunMarker;
  /**
   * The versions (by hash) the change's writes and History name that were not stored when it was journaled: they are
   * stored after its documents, and from here by a recovery that comes first.
   */
  versions?: Record<string, string>;
}

export interface GeneratedManifest {
  generator: string;
  files: Record<string, string>;
  /** Files a publication was writing when it stopped: each is this app's own if it holds that version. */
  pending?: Record<string, string>;
}

/**
 * A variation's draft as ProjectSession.apply checks a batch against it (#5176): the site it holds and its revision,
 * and, once a batch lands, the state it leaves and the batch's results, for the draft to take.
 */
export interface DraftBase {
  readonly state: ProjectState;
  readonly revision: number;
  landed?: { state: ProjectState; results: unknown[] };
}

export interface CommitOptions {
  label: string;
  source?: 'user' | 'ai' | 'system';
  /** Merge into the previous history entry when keys match and it was recent. */
  coalesceKey?: string;
  /**
   * Each operation of the batch is a History step of its own, saved together (#2222): one key per operation, which
   * joins its step to the one before it as `coalesceKey` does. The editor's own edits only; `coalesceKey` is not used.
   */
  steps?: string[];
  /** Skip history (used for provisional AI batches and undo/redo themselves). */
  history?: boolean;
  /** The AI run this change takes back on its own (see HistoryEntry.revertsRunId). */
  revertsRunId?: string;
  /** The changes of an AI run this change takes back on their own (see HistoryEntry.revertsItems). */
  revertsItems?: { runId: string; keys: string[] };
  /** The live-session guest the change is from (see HistoryEntry.guestName), and their admission (HistoryEntry.guestGrant). */
  guestName?: string;
  guestGrant?: string;
  /** What that admission let the guest do (HistoryEntry.guestAccess), and the edit of theirs this change undoes or redoes (HistoryEntry.guestStep). */
  guestAccess?: GuestAccess;
  guestStep?: HistoryEntry['guestStep'];
  /**
   * A live-session guest's grant (#765), asked with the project as the change would leave it, as the last thing before
   * anything is written: a refusal then leaves the project, its files and History as they were, with no failed save.
   */
  guard?: (next: ProjectState | null) => ToolError | null;
  /** The change passed Content mode's check (#2403): its History step says so (HistoryEntry.contentMode). */
  contentMode?: boolean;
  /** The View as preview the change was made in (#5206): its History step says so (HistoryEntry.preview). */
  preview?: string;
  /**
   * The conversation whose branch the change belongs to (#5168), when it is not the one open as the change is saved: a
   * command that saves only once something else is done says where it was asked (ProjectSession.branchNow). null: no
   * branch's, as for an AI request's rollback, which commits nothing of one.
   */
  branch?: string | null;
  /**
   * How many designs the session had put on the site when `branch` was taken (ProjectSession.checkouts, #5170): once
   * another conversation's design has been put there since, the change lands on that design, and belongs to the
   * conversation whose design it is instead.
   */
  branchAt?: number;
  /**
   * The change puts conversation `branch`'s design on the site in place of conversation `from`'s (#5170, null: none's,
   * the author's saves going to no branch): recorded on its step (HistoryEntry.switched), so Undo and Redo move the
   * site back and forth with it.
   */
  switched?: { from: string | null; unknown?: true };
  /** Taking back switch step `entry`, the conversation holding the site now, which putting it back gives the site to. */
  switchedBack?: { entry: string; id: string | undefined };
  /** The conversation the change gives the site to, a switch's or Undo or Redo of one (HistoryFile.holder). */
  holder?: string;
  /** The change puts another design on the site, a switch's or Undo or Redo across one (designPuts, #5406). */
  designMoves?: true;
  /**
   * Set (true or false) when the change hands the site to no conversation: whether the design it puts there is one no
   * conversation is known to have, told with its documents (ProjectSession.designUnknown, #5406).
   */
  arrivesUnknown?: boolean;
  /**
   * The change takes back or puts back a step conversation `follows` made (HistoryEntry.branch, #5170) while another
   * holds the site: one that took it as it was, a fork or a new conversation. Its branch moves with the site too when
   * its head is the design the site held, so its design is what its History says.
   */
  follows?: string;
  /**
   * The conversation whose change this is (writeState decides it, #5170): its step joins the last one only if that was
   * the same conversation's, so each step stays one conversation's (HistoryEntry.branch).
   */
  savedAs?: string | null;
}

/** How a change is saved (ProjectSession.persist). */
export type PersistOptions = CommitOptions & {
  runId?: string;
  /** The state after each operation of a batch saved as steps (CommitOptions.steps), the last being the change's own. */
  stepStates?: ProjectState[];
  cursor?: number;
  /** The note changes this History move makes (#2000), recorded as pending with it (HistoryFile.notesPending). */
  notesPending?: PendingNotes[];
  /** The notes the step this change records changes (HistoryEntry.notes, notesBack). */
  notes?: NoteChange[];
  notesBack?: true;
  wholeProject?: boolean;
  amendHistory?: boolean;
  /** The change is a saved version's restore (see HistoryEntry.restore). */
  restore?: boolean;
  /** The collections an AI run's own syncs wrote, which the change may rewrite (see HistoryEntry.synced). */
  synced?: string[];
  /**
   * The active run's checkpoint with this change made to it too (#1281): an author's edit saved while the run waits for
   * an answer. Its History step goes from the checkpoint to this, and the run's checkpoint becomes this in the same
   * journaled step, so stopping the run, or a crash, keeps the edit, and the run's own step never holds it.
   */
  rebaseRun?: ProjectState;
  /**
   * The active run with this ID is taking its History step (stepHistoryForRun, #2012): the change is the author's Undo
   * or Redo, never the run's own work, so no run marker names it, and the run's checkpoint moves to the project it
   * leaves as its documents, cursor and revision take their places. The run holds the project throughout.
   */
  checkpointRun?: string;
  /**
   * Files the change removes that are already gone from disk, as the project knows (a code component's file deleted
   * outside the app, #1540): their absence is what the change expects there. A file back at one of them is still kept.
   */
  absent?: ReadonlySet<string>;
  /**
   * Project files besides documents an Undo or Redo moves with them (Journal.runFiles), with the text each is to hold.
   * Each is checked before the journal takes its place; one changed in the moment after is left, and `moved` says which
   * took their versions.
   */
  runFiles?: Array<{ path: string; from: string | null; to: string | null; text: string | null; moved?: boolean }>;
};

export interface SessionEvent {
  revision: number;
  changedDocs: string[];
  changedFiles: string[];
  label: string;
  source: 'user' | 'ai' | 'system';
  /** The history entry the change was recorded in (absent when history was skipped or nothing changed). */
  entryId?: string;
}

export interface Conflict {
  path: string;
  reason: string;
  /** canonical: a project document changed outside the app; generated: a derived source file was edited. */
  kind: 'canonical' | 'generated';
  /** SiteOrigin Studio's version has no such file: using it removes the file. */
  builderMissing?: boolean;
  /**
   * Left by an AI request rolled back around an external edit: SiteOrigin Studio's version is the one from before the
   * request, and the version the request tried to save is kept beside it for inspection.
   */
  aiRun?: boolean;
  /**
   * A design's own file, written by the app and edited outside it, whose text can become a project code component in
   * the design's place (#737): the design it is the file of.
   */
  convert?: { definitionId: string };
  /**
   * A project code component's file deleted outside the app while the project was open (#1540): SiteOrigin Studio's
   * version is the code it last loaded, which the component keeps meanwhile; the file can be put back from it, or the
   * component removed with its placements.
   */
  deletedCode?: { definitionId: string };
}

/** The version an AI request tried to save, held beside its conflict: its blob (null = removed) and its text once read. */
export interface Attempt {
  ref: string | null;
  content?: string;
  /** Its blob is gone or damaged, so there is nothing left to show or keep. */
  lost?: boolean;
}
