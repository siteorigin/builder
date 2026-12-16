/** History, the review of an AI turn, saved versions and previews of another branch. Part of `@shared/api`. */
import type { ChatChange } from './chat';
import type { FileText } from './project';
import type { Op } from '../ops';

/** How many steps History keeps: past this, each new step lets the oldest go. */
export const HISTORY_LIMIT = 100;

/**
 * History as the editor showed it when it sent an Undo or Redo pressed while another was on its way (#4058): the
 * opening, the project's revision, and the entry the step takes. The project takes the step only while it still
 * stands so, so a change saved meanwhile (the author's, a guest's, the AI's) is never undone in its place.
 */
export interface HistoryExpectation {
  workspaceKey: string;
  revision: number;
  entryId: string;
  /**
   * Presses made in a row the same way, sent together (#5305): up to this many steps, from `entryId` on, taken in one
   * change as far as separate presses would each take one (ProjectSession.undo). One when absent.
   */
  count?: number;
}

export interface HistoryInfo {
  canUndo: boolean;
  canRedo: boolean;
  /**
   * Which chat turns' designs History keeps (#5168), as a stamp that changes as one is recorded or ages out (#5173):
   * the replies a conversation offers to fork from are read again when it does. Absent while none is kept.
   */
  turnStates?: string;
  undoLabel?: string;
  redoLabel?: string;
  /**
   * Why Undo, or Redo, can't take the step its label names now (#4648): a live-session guest's own edit the host has
   * narrowed its access since, or a guest's editing that waits. Said on the control in place of "Nothing to undo".
   */
  undoBlocked?: string;
  redoBlocked?: string;
  entries: Array<{
    id: string;
    label: string;
    source: string;
    time: string;
    /** The revision the step last changed the project at: a step that later edits joined has a newer one. */
    revision: number;
    applied: boolean;
    runId?: string;
    /** The conversation whose design owns this step. A branch can display a copy of its reply. */
    branch?: string;
    /** The AI run this step took back on its own, keeping the edits made after it (issue 164). */
    revertsRunId?: string;
    /**
     * The changes of an AI run this step took back on their own (#4549), by their keys (AiTurnRow.key), keeping the
     * run's other changes. The step that takes back the last of them takes back the whole run, and has `revertsRunId` too.
     */
    revertsItems?: { runId: string; keys: string[] };
    /** On an AI run's step, the changes the author chose to keep when asked to review them (#4549), by their keys. */
    kept?: string[];
    /** The live-session guest who made this step, by the name the host let them in under (#765). */
    guestName?: string;
    /** The View as preview this step was made in (#5206): while it is on, only its own steps are undone or redone. */
    preview?: string;
    /** On an AI run's step, how many components it changed in place: each pictured before and after it (#3477). */
    components?: number;
  }>;
  /**
   * AI runs whose step History has let go, and whether it was applied or undone when it went (issue 276): `partly`
   * applied with some of its changes undone on their own (#4549).
   */
  droppedRuns?: Record<string, 'applied' | 'undone' | 'partly'>;
}

/**
 * One thing a History step changed, named the way the editor names it: `owner` is what it is part of (a page by its
 * title, "Site settings", "Header"), `property` what changed there. `before` and `after` are the values as they were
 * and became, absent when there was none (a page added has no `before`); a change with neither has no single value
 * to show, such as a page's content (`detail` then says how much changed).
 */
export interface StepChange {
  owner: string;
  property: string;
  change: 'added' | 'removed' | 'changed';
  before?: string;
  after?: string;
  detail?: string;
}

/**
 * A change made after an AI turn, and how it stands with taking that turn back on its own: `depends` when it changed
 * something the turn changed or made (a page it added) or relies on it (a link to that page), so it can only go back
 * with the turn; `separate` when it did neither. `reason` says why it depends.
 */
export interface TurnLaterChange {
  entryId: string;
  label: string;
  source: string;
  time: string;
  changes: StepChange[];
  relation: 'depends' | 'separate';
  reason?: string;
}

/** What an AI turn's History step changed, what came after it, and whether it can be taken back on its own (issue 164). */
export interface AiTurnReview {
  entryId: string;
  runId: string;
  label: string;
  /** The revision this was worked out at: a revert passes it back, and a project changed since is refused. */
  revision: number;
  /** History as it stood then, passed back the same way: steps recorded or let go since change what this says. */
  history: string;
  /** The turn's step is applied in History. */
  applied: boolean;
  /** The later step that already took the turn back on its own, while it is applied. */
  revertedBy?: { entryId: string; label: string };
  /** Made in a conversation that doesn't hold the site now (#5170): it is that conversation's to undo on its own. */
  elsewhere?: true;
  /** History can't step back (or forward) to it in one go: that would go through more than one conversation's steps. */
  stepBlocked?: true;
  changes: StepChange[];
  /** History no longer holds the versions the turn's step names, so what it changed can't be shown. */
  detailsLost?: boolean;
  /** The applied changes made after it, oldest first. */
  later: TurnLaterChange[];
  /** Undone changes after History's position, which any new change (a revert too) leaves no longer redoable. */
  redoable: number;
  /** Whether the turn can be taken back on its own, keeping every later change; otherwise why not. */
  revert: { ok: true } | { ok: false; reason: string };
  /** The changes of the turn this review is of (#4549), by their keys and names, when it is of some of them only. */
  items?: Array<{ key: string; name: string }>;
}

/** What one change of an AI turn is, as its card lists it (#4549). */
export type AiTurnRowKind =
  'page' | 'component' | 'code' | 'site' | 'styles' | 'library' | 'collection' | 'entry' | 'source' | 'project' | 'notes' | 'endpoint';

/**
 * One change of an AI turn, as its result card lists it (#4549): one document the turn's History step wrote (a page,
 * the site settings with the header and footer, a component with its code), named the way the editor names it. It is
 * undone on its own as a whole, by its `key`, which stays the same for as long as History holds the step.
 */
export interface AiTurnRow {
  key: string;
  kind: AiTurnRowKind;
  /** What it is: a page by its title, a component by its name, "Site settings". */
  name: string;
  change: 'added' | 'removed' | 'changed';
  /** What changed in it, property by property, with the values it had and was given. */
  changes: StepChange[];
  /** Its code before and after the turn (empty where there was none), compared line by line: code and text files only. */
  text?: { before: string; after: string };
  /** Where it is in the editor, as a change the card can open: absent when there is nowhere to show it. */
  target?: ChatChange;
  /** It goes back only with the whole turn (an API endpoint's files, #1974): with Undo, or from History. */
  wholeTurn?: true;
}

/**
 * The changes of AI turn `entryId` (a History step), one row each (#4549). `wholeOnly` says why all of it goes back
 * only together, when that is so (the turn also changed the site's API endpoints): its other rows can still go on their own. `gone` when History no longer
 * holds the step or what it changed; `unavailable` when the project is not open as asked.
 */
export type AiTurnChanges =
  | { state: 'found'; entryId: string; runId: string; rows: AiTurnRow[]; wholeOnly?: string }
  | { state: 'gone' }
  | { state: 'unavailable'; message: string };

/**
 * The pictures of one component an AI turn changed in place, before and after it (#3466): still being taken, both
 * pictures as PNG data URLs, why they could not be taken, or gone (pruned from the project's cache, or never kept).
 */
export type AiTurnCapture = { definitionId: string; name: string } & (
  { state: 'pending' } | { state: 'ready'; before: string; after: string } | { state: 'failed'; message: string } | { state: 'gone' }
);

/**
 * The pictures of an AI turn's components (#3466): each component its History step changed in place, none when it
 * changed none; `gone` when History no longer holds the step; `unavailable` when the project is not open as asked.
 */
export type AiTurnCaptures =
  | { state: 'found'; entryId: string; runId: string; captures: AiTurnCapture[] }
  | { state: 'gone' }
  | { state: 'unavailable'; message: string };

/** One saved version of the site, as History lists it (issue 260). */
export interface SavedVersionInfo {
  id: string;
  name: string;
  /** When it was saved (ISO time). */
  time: string;
  /** Saved by the app, not the author: before a restore, as the way back to the work it replaced, or after one. */
  auto: boolean;
  /** Saved by the app after a restore, with Git snapshots on: the site as that restore left it (#1155). */
  restored?: boolean;
  /** Protected from being deleted until it is unpinned (#2405). */
  pinned?: boolean;
  /** The project as it was handed over (#2405). */
  handover?: boolean;
  /** A project recovered from an automatic backup (#5898), as it was at its first opening: when that backup was made (ISO time). */
  recovered?: string;
  /** How many pages it holds. */
  pages: number;
  /**
   * What deleting it frees: what no other saved version also holds. Null for a version saved with Git snapshots on,
   * whose snapshot stays in the project's version history when it is deleted from the list: at most the few files kept
   * beside the history (an external source's settings) are freed.
   */
  bytes: number | null;
  /** Files its documents name that were missing from the project folder when it was saved. */
  missing: string[];
}

/** The saved versions of the open project. */
export interface VersionsInfo {
  /** Newest first. */
  list: SavedVersionInfo[];
  /** What all saved versions take together, each file counted once. */
  bytes: number;
  /**
   * Of `bytes`, what the project's version history takes (versions saved with Git snapshots on): kept for good, since
   * deleting a version from the list leaves its snapshot there. Absent when the project has none.
   */
  historyBytes?: number;
  /** Why versions can't be saved or deleted (their list could not be read), if so. */
  problem?: string;
  /**
   * What the versions take is still being measured (#4398), a moment after the project opens: until then `bytes`,
   * `historyBytes` and each version's own `bytes` (but for null, a version in Git) say nothing.
   */
  sizesPending?: true;
}

/**
 * Work the saved versions don't hold (#4621): the site matches none of them. `since` is when the oldest of that work was
 * made (ISO time), as History and this opening of the project know it, and `edits` how many History steps it takes.
 */
export interface UnversionedWork {
  since: string;
  edits: number;
}

/** What restoring a saved version would change in the project as it is now. */
export interface VersionReview {
  /** The revision this was worked out at: a restore passes it back, and a project changed since is refused. */
  revision: number;
  /** Why the version can't be restored, if so. */
  problem?: string;
  /** Page titles: pages that come back, pages that go, and pages that change. */
  pages: { back: string[]; gone: string[]; changed: string[] };
  /** Collection entries, named by title: entries that come back, go, and change. */
  entries: { back: string[]; gone: string[]; changed: string[] };
  /** Collection names: collections that come back, go, and whose own settings change. */
  collections: { back: string[]; gone: string[]; changed: string[] };
  /** External data sources, named: sources that come back, go, and whose settings or converter change (#2281). */
  sources: { back: string[]; gone: string[]; changed: string[] };
  /** Site settings (name, header, footer, addresses) change. */
  site: boolean;
  /** Site styles (colors, fonts, spacing, or the theme release they follow) change. */
  styles: boolean;
  /** How many components change, come back or go. */
  components: number;
  /** The image and font library changes. */
  library: boolean;
  /** The project's to-do list changes: the version holds other tasks, or none (#1927). */
  tasks: boolean;
  /** The site's author directory changes: the version holds other author profiles, or none (#4325). */
  authors: boolean;
  /** A document none of the other fields names changes: the review still says so, never an empty list (#2281). */
  other: boolean;
  /** Any of the project's documents change, so the restore is a History step that Undo takes back (#1947); otherwise it puts back files only. */
  documents: boolean;
  /** Files put back in the project folder: missing now, or holding something else. */
  files: string[];
  /** Of those, the files there now holding something else: Undo leaves them as the version has them. */
  replaced: string[];
  /** Files the restore that saved this version put where none were, which restoring it leaves (Undo of that needs them). */
  left: string[];
  /** Files its documents name that were missing when it was saved: restoring can't bring them back. */
  missing: string[];
  /**
   * With Git snapshots on, the other files of the site that differ from its snapshot (hand-written code, setup and
   * public files, as project paths): restoring doesn't copy them from it (#1396).
   */
  others: string[];
  /** Restoring would change nothing: its documents and the media they name already match (`others` may still differ). */
  unchanged: boolean;
  /**
   * Every project path that differs between the site now and the version, one row each, for the review's line-by-line
   * diffs (#4620): documents (a component's document and its code are two rows), media put back and other files.
   */
  items: VersionReviewItem[];
  /**
   * The pages, collection entries and media files the version can put back one at a time (#4619): each one it holds
   * that is gone from the site since, or there now and different. One the version doesn't hold is never listed.
   */
  restorable: VersionRestoreItem[];
}

/** A page, collection entry or media file a saved version can put back on its own, from its review (#4619). */
export interface VersionRestoreItem {
  kind: 'page' | 'entry' | 'media';
  /** Its project path: the page's or entry's document, or the media file. It names the item to restore. */
  path: string;
  /** Its title as the version has it, or a media file's own name. */
  title: string;
  /** A page's or entry's title as the site has it now, when that differs from `title` (#5730): which one it replaces. */
  titleNow?: string;
  /** Where it is: a page's address, an entry's collection, the folder of a media file. */
  detail: string;
  /** `back`: gone from the site since the version was saved; `changed`: there now and different. */
  status: 'back' | 'changed';
  /**
   * What the site holds there now, as the restore checks it was reviewed: the SHA-256 of the document's text or of the
   * file's bytes, null when there is none.
   */
  current: string | null;
  /** Why it can't be put back on its own, when that is known from the review. */
  problem?: string;
  /** Putting it back changes the site's design, which Content mode refuses (#2403). */
  design: boolean;
  /**
   * A page's, or an entry's own page's, ID in the version's view (SavedVersionPageInfo.id), to look at it as the version
   * has it before putting it back (#5897): absent when the version has no page of it to show.
   */
  view?: string;
}

/** Which item of a saved version to restore on its own (#4619), as its review saw it. */
export interface VersionItemTarget {
  /** VersionRestoreItem.path. */
  path: string;
  /** VersionRestoreItem.current: anything else there now is a change since the review, and nothing is restored. */
  current: string | null;
  /** The author agreed to replace the media file there now with the version's. */
  replace?: boolean;
  /** RestoreReviewed.designOwner. */
  designOwner?: string | null;
}

/** What a saved version's review saw, which a restore of the whole version holds to. */
export interface RestoreReviewed {
  files: string[];
  replaced: string[];
  others?: string[];
  /**
   * The conversation whose design the editor named as the one restoring changes (ProjectSnapshot.designOwner, null for
   * none), as Restore was pressed (#5438): another taking the site since, even with the same documents, is `stale`.
   */
  designOwner?: string | null;
}

export interface RestoreVersionItemResult {
  ok: boolean;
  /** Why it was refused; on success, anything the author should still know (a file the disk couldn't confirm stored). */
  message?: string;
  revision?: number;
  /** The History step that put back a page or entry, for its Undo. */
  entryId?: string;
  /** The saved version that holds the media file the restore replaced: Undo can't bring a file back. */
  backup?: { id: string; name: string };
  /** The item changed since the version was reviewed: review it again. */
  stale?: boolean;
  /** The item already matched the version, so nothing changed. */
  unchanged?: boolean;
}

/** One file that differs between the site now and a saved version, as its review lists it to expand (#4620). */
export interface VersionReviewItem {
  /** Its project path: what `versionDiff` reads. */
  path: string;
  /** What it is, as the review names it: “Page “Home””, “Site settings”, or its path for a file. */
  label: string;
  /** Restoring brings it back, removes it, or changes it; `kept`: an other file (`others`), which restoring leaves as it is. */
  change: 'back' | 'gone' | 'changed' | 'kept';
}

/** A file of a saved version's review on each side, for its diff (#4620): as text, or why it isn't shown as text. */
export type VersionDiff = { ok: true; now: FileText; saved: FileText } | { ok: false; message: string };

/**
 * A page of a saved version, as its view lists the pages to choose from (#4062), or a collection entry's own page
 * (#5897), whose ID is savedEntryTarget's.
 */
export interface SavedVersionPageInfo {
  id: string;
  /** Its title as the version has it. */
  title: string;
  /** Its address in the version's site. */
  route: string;
  /** An entry's collection, by its ID and its name as the version has them: absent for a page. */
  collection?: { id: string; name: string };
}

/**
 * A page of a saved version prepared for its view on the preview server running now (#4062): released, as a component
 * preview is, with `releaseComponentPreview(key)`.
 */
export type SavedVersionPage =
  | { ok: true; key: string; path: string; pageId: string; pages: SavedVersionPageInfo[] }
  /** With the version's pages (and the one asked for) when it was read and only that page couldn't be shown. */
  | { ok: false; message: string; pages?: SavedVersionPageInfo[]; pageId?: string };

/**
 * The design a live branch preview shows (#5172): a conversation branch's design state, at its head (where its
 * committed changes have reached) or its base (where it was forked), or a state ref (ConversationDesignState) while some
 * branch's head or base is still that state.
 */
export type BranchPreviewSource = { conversationId: string; at: 'head' | 'base' } | { stateRef: string };

/** Which page of a design a branch preview shows: by its ID, by its address, or (null) its Home, else its first page. */
export type BranchPreviewPage = { pageId: string } | { route: string } | null;

/**
 * A live page preview of a conversation branch's design (#5172) asked of the preview server running now. `handle`, as a
 * result gave it, prepares that preview again in its place (its branch's head moved, or another page is wanted); none
 * starts a new one.
 */
export interface BranchPagePreviewRequest {
  source: BranchPreviewSource;
  page: BranchPreviewPage;
  handle?: string;
}

/**
 * Why a branch preview was not prepared (#5172), for the editor to act on: `page-missing`, the design has no such page
 * (choose another of its pages); `not-running`, the preview server isn't running now (ask again once it is);
 * `state-unavailable`, no branch holds that design now, or what it stored can't be read; `preview-gone`, the handle was
 * released, or let go as the preview stopped (prepare a new one); `project-closed`, the opening is no longer the open
 * project; `invalid-request`, the request is not one; `prepare-failed`, the page couldn't be made or written.
 */
export type BranchPreviewRefusal =
  'page-missing' | 'not-running' | 'state-unavailable' | 'preview-gone' | 'project-closed' | 'invalid-request' | 'prepare-failed';

/**
 * A branch preview prepared (#5172): the address the preview server shows it at and the key of its files, the design
 * state and page it shows, and every page that design has. Prepared again under the same handle, it gets a new key and
 * address, and the one before goes. Released with `releaseBranchPagePreview(handle)`.
 */
export type BranchPagePreview =
  | { ok: true; handle: string; key: string; path: string; stateRef: string; pageId: string; pages: SavedVersionPageInfo[] }
  /**
   * The design has no such page: its pages are given to choose from, and the handle shows nothing until it is prepared
   * again.
   */
  | { ok: false; reason: 'page-missing'; message: string; handle: string; stateRef: string; pages: SavedVersionPageInfo[] }
  /** Anything else: the handle, when one is given back, keeps what it showed; none given back is no use any more. */
  | { ok: false; reason: Exclude<BranchPreviewRefusal, 'page-missing'>; message: string; handle?: string };

/**
 * The site's own pages before and after the newer release of its theme Project health offers (#6335), or a switch to
 * another theme Site styles offers (#6763): the update as it would be taken (themeReleaseOperation) or the switch, the
 * revision it was offered at, and the page to compare (a page's ID or an entry's, SavedVersionPageInfo.id). One the
 * change reaches nothing of, or null, gives Home, else the first it does.
 */
export interface ThemeReleasePagesRequest {
  operation: Op<'theme.refresh'> | Op<'theme.apply'>;
  revision: number;
  pageId: string | null;
}

/**
 * One page before and after that update, both prepared on the preview server running now from the same revision, and
 * every page the update changes something of. Each side is released, as a component preview is, with
 * `releaseComponentPreview(key)`.
 */
export type ThemeReleasePages =
  | {
      ok: true;
      before: { key: string; path: string };
      after: { key: string; path: string };
      pageId: string;
      pages: SavedVersionPageInfo[];
    }
  /**
   * `stale`: the project or the release offered is another now, or the update would be refused as it stands.
   * `unreached`: the update changes nothing any page shows. `failed`: this page could not be prepared, the others still
   * there to choose (`pages`, with the one asked for); or nothing could, without them.
   */
  | { ok: false; reason: 'stale' | 'unreached' | 'failed'; message: string; pages?: SavedVersionPageInfo[]; pageId?: string };

export interface RestoreVersionResult {
  ok: boolean;
  message?: string;
  revision?: number;
  /** The history entry the restore made, for its Undo. Absent when only files changed. */
  entryId?: string;
  /** The saved version that holds the work the restore replaced. */
  backup?: { id: string; name: string };
  /** The project changed since the version was reviewed: review it again. */
  stale?: boolean;
  /** The project already matched the version, so nothing changed. */
  unchanged?: boolean;
  /** How many files that held something else it put back: Undo leaves them, the saved work from before has them. */
  replaced?: number;
  /** Files an earlier restore put back that this one leaves in the project folder. */
  left?: string[];
  /** The other files of the site that differ from the version, which the restore didn't copy from it (VersionReview.others). */
  others?: string[];
  /**
   * With Git snapshots on: why the site as restored is not, or not yet, a saved version of its own, though the restore
   * itself is done (#1155).
   */
  notice?: string;
}
