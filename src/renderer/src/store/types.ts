/** The editor store's types: the dialogs, held edits, notices and requests its state is made of. Nothing here runs. */
import type { LocalStudent } from '@shared/ai-students';
import type { RecordTable } from '@shared/record-table';
import type {
  BackupPasswordAsk,
  ChatMode,
  ContentImportTarget,
  ImportReviewRow,
  ImportSiteChoice,
  LiveRun,
  PostImportPreview,
  ProviderId,
  RunStatus,
  SourceSettingsDraft
} from '@shared/api';
import type { LiveAiContext } from '@shared/live/ai';
import type { DetailDeparture, EditOperation } from '@shared/ops';
import type { ElementRef, OwnerRef } from '@shared/types';
import type { ScreenshotRect } from '@shared/chat-screenshots';
import type { ImportPlatformId, RouteWay } from '@shared/import-routes';
import type { PublishFocus } from '../lib/publish-readiness';

/** One of the narrower import tools, opened where it lives (see `toolRequest`). */
export type ImportTool = 'figma' | 'picture-url' | 'tokens';
export interface ImportToolRequest {
  tool: ImportTool;
  opening: string;
  /** Each request its own, so one asked again is taken again. */
  seq: number;
}

/**
 * Words of a post's text: the paragraph or list item they are in (by block and item, as the writer draws them), where
 * in it, and the words themselves, to find them again when the writer's text has moved (see lib/post-dom revealWords).
 */
export interface PostTextAt {
  block: number;
  item?: number;
  start: number;
  end: number;
  words: string;
}

export type LeftTab = 'pages' | 'posts' | 'layers' | 'insert' | 'components' | 'assets' | 'seo' | 'site';
export type RightTab = 'inspect' | 'styles';
/** The Publish dialog's tabs (#2497): publishing straight to a host, or saving the website's files. */
export type PublishTab = 'publish' | 'files';
/** Which part of the Notes & tasks popover should take focus when opened or targeted (#2890). */
export type NotesFocusTarget = 'notes' | 'tasks' | 'new-task';
export interface NotesFocusRequest {
  opening: string;
  target: NotesFocusTarget;
  /** The note being written goes to the selected element, whatever was chosen for it before (#4034). */
  element?: true;
  /** A task (target `tasks`) or note (target `notes`) to bring into view and focus: one piece of work followed from
   *  the other view, a note to the task made from it or back (#5781). */
  reveal?: string;
}
export type Modal =
  | null
  | {
      kind: 'settings';
      tab?: string;
      provider?: ProviderId;
      focus?: 'developer-mode' | 'git-snapshots' | 'keyboard-shortcuts' | 'ai-features';
      /** The offline editor's size to bring into view and focus, from Welcome's Offline editor row (#6979) or a chat that needs it back (#6980). */
      editorModel?: LocalStudent;
    }
  | {
      kind: 'export';
      tab?: PublishTab;
      /** What it opens at, from Publish changes (#2650). */ focus?: PublishFocus;
      /** What focus goes back to, when another dialog hands over to it: Settings › Hosting's Open Publish (#5249). */
      opener?: HTMLElement | null;
    }
  /** Client review (#5931): rounds of pictures of chosen pages for a client, of the project open as `opening`. */
  | { kind: 'client-review'; opening: string; opener?: HTMLElement | null }
  /** Contributor links (#4344), of the project open as `opening`; from Content, with a collection's new entries chosen. */
  | { kind: 'contributors'; opening: string; collectionId?: string }
  /**
   * The Review Inbox (#4345) of the project open as `opening`: contributors' work to decide, opened at the first that
   * waits among the pages' (`pages`) or a collection's entries (`collectionId`).
   */
  | { kind: 'review'; opening: string; pages?: true; collectionId?: string }
  | { kind: 'source'; definitionId: string }
  /**
   * The code workspace, opened at one of the project's own files (`file`) or a code component (`component`, its
   * definition ID), at `line` and `column` (each from 1) when given: a package's use in Packages (#4633).
   */
  | {
      kind: 'code-workspace';
      file?: string;
      component?: string;
      line?: number;
      column?: number;
      /** Every place in the file to step through, when there are several; `line` and `column` name the one to start at. */
      spots?: { line: number; column?: number }[];
    }
  | { kind: 'page-source'; pageId: string }
  | { kind: 'cmdk' }
  | { kind: 'find'; query?: string; sample?: string; replace?: boolean }
  /** Every image's alt text (#4143); `missing` opens it at the images that have none. */
  | { kind: 'alt-text'; missing?: boolean }
  | { kind: 'create-component'; ref: ElementRef }
  | { kind: 'repeat-as-list'; ref: ElementRef; workspaceKey?: string }
  | { kind: 'turn-into-slot'; ref: ElementRef; workspaceKey?: string }
  | { kind: 'make-unique'; owner: OwnerRef; nodeId: string; definitionId: string }
  | { kind: 'swap-component'; owner: OwnerRef; nodeId: string; definitionId: string }
  | { kind: 'rename-component'; definitionId: string }
  | { kind: 'rename-saved'; id: string; digest: string; name: string }
  | { kind: 'duplicate-component'; definitionId: string; workspaceKey?: string }
  | {
      kind: 'rebuild-component';
      definitionId: string;
      workspaceKey?: string;
      /** The change asked for before, put back (Edit and try again). */ change?: string;
      /** The placement it was asked from, which Switch placements starts with (#3479). */ placement?: { owner: OwnerRef; nodeId: string };
    }
  | {
      kind: 'switch-placements';
      /** The theme component whose placements switch. */ from: string;
      /** The design of the author's own they switch to: the first when not named. */ to?: string;
      /** The placement the author started from, chosen when the dialog opens. */ start?: { owner: OwnerRef; nodeId: string };
      workspaceKey?: string;
    }
  /**
   * `picked`: the only page chosen in Pages' Select mode, which ends once it is deleted. `back`: asked from Project
   * health's sample content (#6940), which it goes back to once deleted or kept.
   */
  | { kind: 'delete-page'; pageId: string; picked?: true; back?: 'samples' }
  // Pages chosen together in Pages' Select mode (#4654), in the opening they were chosen in.
  | { kind: 'delete-pages'; pageIds: string[]; opening: string }
  // A page about to be made a draft while the website links to it (#6500): `label` names the step in History, and
  // `back` says it was asked from Project health's sample content (#6940), which it goes back to.
  | { kind: 'draft-page'; pageId: string; label: string; opening: string; back?: 'samples' }
  | { kind: 'set-home'; pageId: string }
  | { kind: 'add-translation'; pageId: string }
  | {
      kind: 'history';
      entryId?: string;
      tab?: 'versions';
      review?: boolean;
      /** With `review`: the AI turn's changes it is of, by their keys (#4549), when it is of some of them only. */
      items?: string[];
      versionId?: string;
      opening?: string;
      /** What focus goes back to once it closes: what opened the dialog it took the place of (Studio Help, #5812). */
      opener?: HTMLElement | null;
      /** Opened on Saved versions from Studio Help (#5812): the tab takes focus, not the version's name. */
      focus?: 'tab';
    }
  | { kind: 'new-code'; /** The dialog's opener, when Create component hands over to it. */ opener?: HTMLElement | null }
  // Insert's paste target for a section copied in Webflow's Designer (#5385), or for an HTML snippet (`source: 'html'`, #5512).
  | { kind: 'webflow-paste'; source?: 'html'; /** What opened it, which focus goes back to. */ opener?: HTMLElement | null }
  | {
      kind: 'new-component';
      /** Asked to build one with the AI (the Components tab, #3469): Build with AI is its main action. */ build?: true;
      /** The name it opens with: what was searched for when nothing matched. */ name?: string;
    }
  | { kind: 'edit-definition'; ref: ElementRef }
  | { kind: 'health'; section?: 'seo' | 'warnings' | 'samples' | 'contacts' | 'updates' | 'wordpress-migration' }
  | { kind: 'packages' }
  /** Studio Help (#5809): its topics, or the article `ref` names, at the section it names (`importing.wordpress#pictures`). */
  | {
      kind: 'help';
      ref?: string;
      /** What focus goes back to, when what asked for Help is gone by then (the Command Menu's field). */ opener?: HTMLElement | null;
    }
  | { kind: 'import-review'; id: number; opening: string; rows: ImportReviewRow[] }
  | {
      kind: 'import';
      id: number;
      opening: string;
      target: ContentImportTarget;
      /** What asked for Import, which focus goes back to. */ opener?: HTMLElement | null;
      /** A backup it opens asking the password of (#3709): Welcome's, read before Import was open. */ password?: BackupPasswordAsk;
      /** The platform whose ways in it opens showing (#5458): one searched for by name in the command menu. */ platform?: ImportPlatformId;
      /** A file or folder to read as it opens: one another Import read and found is imported here (#5458). */ first?: { path: string };
      /** The route of `platform` another Import handed over for (#5458): its first action takes focus. */ way?: RouteWay;
    }
  | {
      kind: 'import-site';
      id: number;
      opening: string;
      choice: ImportSiteChoice;
      /** Where Import was opened, which the site's review imports into (#3710). */ target: ContentImportTarget;
      /** What opened Import, which focus goes back to. */ opener?: HTMLElement | null;
    }
  | {
      kind: 'post-import';
      opening: string;
      preview: PostImportPreview;
      /** Where Import was opened, which its Import… action opens again (#3695). */ target?: ContentImportTarget;
      /** What opened Import, which focus goes back to. */ opener?: HTMLElement | null;
    }
  | { kind: 'source-settings'; collectionId: string; opening: string; draft?: SourceSettingsDraft }
  /** A Sanity source's drafts (#4651): its documents, or `documentId`'s at once. */
  | { kind: 'sanity-drafts'; collectionId: string; opening: string; documentId?: string }
  | { kind: 'record-import'; id: number; opening: string; collectionId: string; table: RecordTable; opener?: HTMLElement | null }
  | { kind: 'paste-style'; refs: ElementRef[]; label?: string; opening: string }
  | { kind: 'removal-review'; opening: string; definitionId: string; slot?: string }
  /**
   * The welcome card of a handed-over project (#2406, #5930): `arrival` as the project first opens on this computer,
   * `preview` as its author checks it from Site settings, neither when it is read again later.
   */
  | { kind: 'handover'; opening: string; via?: 'arrival' | 'preview' }
  /** Write suggested alt text with AI for many library images, and review it (#4266). */
  | { kind: 'alt-run'; opening: string };

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Where a selection with no size sits, not a box of its own (#4515): see FrameRect. */
  anchor?: true;
}

/**
 * A typed edit that could not be saved as it was made: typed while the AI was working, or into a field that
 * changed somewhere else while it was typed (`cause: 'elsewhere'`). It is kept until the author applies or
 * discards it.
 * waiting: the AI is (or was) working; the author can stop it and apply the edit.
 * applying: the AI is being stopped and the edit is applied once its changes are undone.
 * changed: a field it writes holds something else now (shown in `current`); the author decides.
 * gone: what it was for no longer exists. failed: the project refused it (`note` says why), or could not write it to
 * its folder (`save` says what became of it).
 */
export interface HeldEdit {
  id: number;
  /** The fields it writes: a newer edit of the same fields replaces it. */
  key: string;
  /** The opening of the project it was made in (its snapshot's workspaceKey). */
  workspace: string;
  operations: EditOperation[];
  label: string;
  /** What each field held when the author made the edit. */
  base: unknown[];
  /** Where the edit is (a page title, "Header"), for the author. */
  place: string;
  /** What the author typed, when it is plain text. */
  text: string | null;
  phase: 'waiting' | 'applying' | 'changed' | 'gone' | 'failed';
  /** Commit order: a newer commit of the same fields replaces it, never an older one. */
  seq: number;
  /** While applying: the AI is being stopped first. */
  stopping?: boolean;
  /** While applying: the save is on its way and can no longer be called back. */
  writing?: boolean;
  /** For "changed": what the fields hold now; checked again before the author's edit replaces it. */
  current?: unknown[];
  currentText?: string | null;
  /** For "gone": what no longer exists. For "failed" or "waiting": why. */
  note?: string;
  /** The handoff in progress; a reply for any other is ignored. */
  attempt?: number;
  /**
   * elsewhere: not typed while the AI was working, but into a field that changed somewhere else (a file edited
   * outside the app, say) while the author typed. offline: typed in a live session's host's project while the
   * connection was down (the host away, this computer reconnecting, #4650): sent once it is back, while its fields still
   * hold what they did when typing began. Absent: typed while the AI was working.
   */
  cause?: 'elsewhere' | 'offline';
  /** For `offline`: the revision of the host's project typing began at. */
  revision?: number;
  /** For `offline`: it was on its way as the connection dropped, so the host may have it; it is never sent again. */
  uncertain?: boolean;
  /** For a page rename: the labels to offer once it is saved (see renamePage). Discarding the edit drops them. */
  rename?: PendingRename;
  /**
   * For "failed": its save did not reach the project's folder (#1435). `failed`: nothing of it was written, so it can be
   * tried again. `unfinished`: its journal is on disk and Retry in Project health (#3840), or reopening the project,
   * finishes it. `blocked`: nothing of it was written and nothing more is saved until Retry or a reopen finishes that
   * earlier save, which does not save this one. Neither of the last two is sent again from here (main refuses every save
   * until then); the text is kept to copy, and once Retry has finished the save, either not in the project is `failed`.
   */
  save?: HeldSave;
  /**
   * Save now was refused (#1281): the AI request changed a field it writes, or made what it is for, so it waits for the
   * request to end, as an edit made while the AI works does. `note` says why.
   */
  waitsForEnd?: boolean;
  /** The draft kept of the text on this computer (#3839, lib/canvas-drafts), kept until the edit is saved or discarded. */
  kept?: KeptDraftRef;
}

/** A draft kept on this computer of text being committed (lib/canvas-drafts): its id and the version kept. */
export interface KeptDraftRef {
  id: string;
  seq: number;
}

/**
 * Text a guest typed in a live session that ended without them choosing it (the host ended it or removed them, their
 * access ran out) before the host had it (#1462). Only the guest's own words, and what they were for, outlive the
 * host's project: nothing of it is sent anywhere, and it stays on offer to copy until the guest discards it, whatever
 * is opened or joined meanwhile. Gone when the app quits.
 */
export interface UnsentCard {
  id: number;
  /** What the text was for, as History names the edit: "Edit Heading in Split hero on Home". */
  label: string;
  /** The host's project it was typed in. */
  project: string;
  /** Why it was not sent: how the session ended, as the main process said it ("The host ended the live session."). */
  why: string;
  text: string;
  /** It was on its way to the host as the session ended: the host may have it. */
  uncertain?: boolean;
  /** The ending it came from: every card of one ending shares it. */
  batch: number;
}

/**
 * How the last AI request ended, for the toolbar: `run` is its final status (null when a held edit was
 * applied after the request had already ended), `edit` what happened to a held edit applied after it.
 */
export interface AiOutcome {
  run: RunStatus | null;
  /** The request `run` is the ending of. */
  runId?: string;
  edit?: 'saved' | 'held';
}

/**
 * A page renamed by the author, once the rename is saved: the offer to bring the labels visitors read (its heading,
 * its menu links) along from `from` to the page's title. Shown in the page editor while the page is still called `to`,
 * and kept while the author is elsewhere (Site settings, say) for when they are back (#4085); what it offers is read
 * from the project as it is then, and it ends once there is nothing left to offer.
 */
export interface RenameOffer {
  /** The opening of the project it was made in (its snapshot's workspaceKey). */
  opening: string;
  pageId: string;
  from: string;
  to: string;
  /** The page's address once the rename was saved: the first one's, for renames made while the offer was open. */
  route: string;
  /** The project's revision once the rename was saved: a snapshot older than that does not show it yet. */
  revision: number;
  /** A title the rename replaced that was not `from`: one changed elsewhere while the author typed. Its labels are old too. */
  also?: string;
}

/**
 * A contact detail an edit of the author's stopped a place from showing (#6839), to offer its new value to the rest of
 * the site: in the opening it was made in, and at the revision that saved it (a snapshot older than that does not show
 * it yet). Edits of the same detail made while it is open join it.
 */
export type DetailDepartureOffer = DetailDeparture & { opening: string; revision: number };

/** A rename on its way, for the edit to carry if it is held (see renamePage): its offer, before it is saved. */
export type PendingRename = Omit<RenameOffer, 'revision'> & {
  /** `route` comes from the offer this rename follows. Otherwise it is as the author saw it, until the save says. */
  carried: boolean;
};

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'success' | 'error';
  /** What an Undo or Redo said: one at a time, and gone for good once retired (`historyRetired`). */
  history?: true;
  /** About a choice made in the workspace in front of the author: it goes once they leave that workspace (toastHere). */
  here?: true;
  /** Says a live session's guests left notes (lib/note-notices.ts): gone for good once retired (`guestNotesRetired`). */
  guestNotes?: true;
  /** The fields whose typed value this error refused (see toastRefusal), each with that commit's place among the
   *  edits: a later save of the field retires it (retireRefusals). */
  refused?: Record<string, number>;
  /** A notice can outlive what its action is for, so the action is withdrawn once that has gone: `stops` names the
   *  AI request its stop is for, and `opening` the opening of the project whose content the action goes to; `live`
   *  marks an Update live site (#3068), offered only while the store holds it (lib/publish-changes.ts takes it down). */
  action?: {
    label: string;
    run: () => void;
    undoes?: UndoTarget;
    stops?: string;
    opening?: string;
    copies?: CopiedText;
    live?: true;
  };
}

/**
 * Words a notice offers to copy, and the edit they were for: `label` names it as History would. A refused edit also
 * carries the edit itself (`edit`, see editSignature) and the opening it was made in, so that same edit saved there
 * later retires the offer (retireCopyOffers).
 */
export interface CopiedText {
  label: string;
  text: string;
  edit?: string;
  opening?: string;
}

/** One committed change, in the opening of the project it was made in (see `undoAction`). */
export interface UndoTarget {
  entryId: string;
  workspaceKey: string;
  /** The revision the change produced: a snapshot older than this has not heard of the entry yet. */
  revision: number;
}

/**
 * What a request to the host's AI being written is about, fixed when the guest starts writing or chooses: the reach,
 * and the page and selection it was then, with the names they had, so the draft can still say what it is about once
 * they are gone.
 */
export type RemoteAiPin = {
  scope: LiveAiContext['scope'];
  pageId: string | null;
  selection: string | null;
  label: string | null;
  pageTitle: string | null;
  where: string | null;
  shell: boolean;
};

/** The request to the host's AI being written in one join (#1841): its words, what they are about, and Edit or Ask. */
export interface RemoteAiDraft {
  joinId: string;
  text: string;
  /** Null until the guest starts writing or chooses: it follows what is chosen and selected. */
  pinned: RemoteAiPin | null;
  mode: ChatMode;
  /** The request on its way to the host, as sent, until the host answers: the host may have it already. */
  sending?: string | null;
}

/** A recording of a canvas region (#4539), as the editor shows it: see State.canvasRecording. */
export interface CanvasRecordingState {
  id: string;
  conversationId: string;
  workspaceKey: string;
  phase: 'recording' | 'picking' | 'keeping';
  /** How many frames it has taken. */
  frames: number;
  /** The region of the window it records, in CSS pixels: the recording bar stands clear of it. */
  rect: ScreenshotRect;
  /** When it started (performance.now()): the bar's timer counts from it. */
  startedAt: number;
}

/** What the live session's status last told screen readers (State.liveNotice). */
export interface LiveNotice {
  id: number;
  text: string;
  run: LiveRun | null;
  guestIds?: string[];
}

/** The list a version's row is in: Translation review's changed or waiting versions, or Language's Versions. */
export type ComparisonList = 'changed' | 'waiting' | 'versions';

/**
 * One request to focus a content field, taken by the Inspector of the component named. `opening` is the
 * project opening it was made in, and a request that no Inspector took soon after is dropped.
 */
export interface InspectorFocus {
  seq: number;
  at: number;
  opening: string;
  owner: OwnerRef;
  nodeId: string;
  prop: string;
  itemId?: string;
  field?: string;
  /** Which of the field's controls to land on, when not its first: an image's description, or rich text's words; `open` opens the first (field-reveal). */
  control?: 'alt' | 'text' | 'replace' | 'open';
  /** The field's label, to say it has gone. */
  label: string;
}

export type PreviewScheme = 'system' | 'light' | 'dark';

/**
 * Keep sample content as it is (LocalWorkspaceState.keptSampleContent, keys from engine keptSampleKey): one item, a
 * page's, or all of it. `text` is what Project health's Undo says was done; Undo takes back exactly the keys this added.
 */
/**
 * A spot in Project health's sample content: an item (its place, its key, its position in the place), or with `place`
 * the place itself; `top`, how far down the dialog's scroller its row was, for an Undo to put it back there.
 */
export type SampleSpot = { area: string; key: string; index: number; place?: boolean; top?: number; until?: number };

/** What became of a save of a held edit (see HeldEdit.save). */
export type HeldSave = 'failed' | 'unfinished' | 'blocked';

/**
 * How a request ended (State.aiRunEnds, #5402): its run and its status, and, once its turn's result is told (just after
 * the status), the summary it gave and whether it left what was asked unfinished (`incomplete`).
 */
export interface RunEnd {
  runId: string;
  status: RunStatus;
  summary?: string;
  incomplete?: true;
}
