import { createContext, useContext } from 'react';
import { create, useStore as useStoreOf, type StoreApi } from 'zustand';
import type { RecordTable } from '@shared/record-table';
import type { CanvasConversation } from './lib/canvas-branch';
import type {
  AiEvent,
  AppSettings,
  BackupPasswordAsk,
  SiteSettingsGroup,
  EditorOpening,
  BuilderApi,
  DamagedProject,
  ChatContext,
  ChatCopiedComponent,
  ChatEditScope,
  ChatMessage,
  ChatMode,
  ContentImportTarget,
  Conversation,
  ConversationCheckout,
  FormRoutingPrompt,
  ImportReviewRow,
  ImportSiteChoice,
  LiveHostState,
  LivePresence,
  LocalWorkspaceState,
  PostImportKind,
  PostImportPreview,
  PostReadProgress,
  PackRefusal,
  ProjectSnapshot,
  ProviderId,
  ProviderStatus,
  SavedLayout,
  SettingsPatch,
  RemoteAi,
  RemotePresence,
  RemoteState,
  RetrySaveResult,
  RunState,
  RunStatus,
  RuntimeState,
  SavedAltReview,
  SourceSettingsDraft,
  HistoryExpectation
} from '@shared/api';
import type { LiveNotes } from '@shared/live/notes';
import type { HostThemeInstall, HostThemes } from './lib/host-themes';
import type { ChosenDesign } from './lib/design-gallery-state';
import { NO_COMMENT_PINS, type CommentPinsState } from '@shared/comment-pins';
import type { FrameEmptyArea, FrameHandlePart, FrameSpacing, SlotBox } from './lib/payload';
import type { LiveAiContext } from '@shared/live/ai';
import type { ApplyResult, EditOperation } from '@shared/ops';
import type { FirstStepsRecord } from '@shared/first-steps';
import type { PersonalizeRecord } from '@shared/personalize';
import {
  isContainerScope,
  refKey,
  type ElementRef,
  type OwnerRef,
  type ProjectState,
  type StyleScope,
  type StyleState
} from '@shared/types';
import { VIEWPORT_PRESETS, scopeForWidth, type ViewportPreset } from '@shared/styles';
import type { SampleContactKind } from '@shared/sample-contact';
import { openingInSite } from '@shared/editor-opening';
import { keepSeoSubject, seoSubjectKey, type SeoFilter, type SeoViewSubject } from './lib/seo-view';
import { authorSnapshot, viewedSnapshot, type ViewAs } from './lib/view-as-snapshot';
import { keepViewValid, refExists, treeFor } from '@shared/model';
import {
  activeWorkspace,
  canvasCovered,
  dockStepsAsideFor,
  panelAfter,
  panelAfterSeo,
  rememberPanelBefore,
  entryTableTakesSidebar,
  sidebarBesideTable,
  viewChoice,
  workspaceFor,
  type CentreWorkspace,
  type Workspace
} from './lib/workspace';
import { renameLabels, type RenameLabel } from './lib/page-navigation';
import { assetsExpandedShown } from './lib/asset-view';
import { familyOf, sameCanvasView } from './lib/design-variations';
import { earlyPending } from './lib/early-selection';
import { isAssetSort, type AssetSort } from '@shared/asset-order';
import { parseSerpView, SERP_VIEW_KEY, type SerpView } from './lib/serp-page';
import { parseColumnGridSettings, type ColumnGridSettings, type SiteGrid } from './lib/column-grid';
import { waitingQuestion } from './lib/chatQuestions';
import {
  attachImage,
  chatStatePatch,
  draftFor,
  keepAnswer,
  imagesFor,
  withDraft,
  type ChatDrafts,
  type ChatImages,
  type ChatScreenshots,
  type ChatTextFiles
} from './lib/chatDrafts';
import { keptWithQueue, pauseQueuesAfter, type ChatQueue } from './lib/chatQueue';
import type { ScreenshotRect } from '@shared/chat-screenshots';
import type { ChatModel } from './lib/chatModel';
import { PANEL_DEFAULTS, compactSidePanels, restorePanelWidth, restoreViewport, restoreZoom, type Zoom } from './lib/layout';
import {
  assetWritesUnderWay,
  draftCount,
  HELD_DRAFT,
  heldRefusal,
  onDraftsChange,
  refusedDraftCount,
  refusedDraftNote,
  registerUnsent,
  sendTyped,
  onEditBegun,
  isLeaving,
  setDraft,
  settle,
  trackApply,
  type ApplyOutcome,
  type UnsentText
} from './lib/pending';
import { picksSoFar, sendHeldPicks, sendInLane } from './lib/pick-gate';
import {
  checkHeld,
  fieldKey,
  placeOf,
  publisherOnlyChange,
  readFields,
  sameValue,
  savedRowName,
  shownField,
  tableRowNameEdit,
  tableStep,
  typedText,
  whereOf
} from '@shared/held';
import { isRemoteOpening, liveDelivery } from '@shared/remote-snapshot';
import type { RevealedItem, TypedText } from './lib/reveal';
import { withoutAltReview, type AltReviewRecord } from './lib/alt-review-saved';
import type { StyleCopy } from './lib/style-copy';
import type { LayerSet } from './lib/layer-set';
import type { ElementLockClaim } from './lib/element-lock';
import { slotTargetHolds, type SlotTarget } from '@shared/slot-target';
import { leaveField, leaveTypingField } from './lib/leave-field';
import { postInspectorHost } from './lib/post-inspector-host';
import type { PostRef } from './lib/posts';
import type { CanvasDraftOffer } from './lib/canvas-drafts';
import { chosenLeftTab, previewPutsPanelsAway, type PreviewPanels } from './lib/preview-panels';
import { asksForPanel, focusWritingShown, focusWritingTarget, type FocusWriting } from './lib/focus-writing';
import type { ContentRequest, ContentReturn } from './lib/entry-source';
import type { ImportPlatformId, RouteWay } from '@shared/import-routes';

import type { NewEntryDraft } from './lib/new-entry';
import { perfCount, perfMark, perfOn, perfSelector } from './lib/perf';
import type { HostingRunView } from './lib/hosting-run';
import type { DestinationRunView } from './lib/destination-run';
import type { PublishFocus } from './lib/publish-readiness';
import { notePlace, type PagePlaces } from './lib/page-place';
import { changedPages, historyNotice, pageInSight } from './lib/history-notice';
import { historyChangeRefs, SITE_DOC } from './lib/history-change';
import { templateOwner, type TemplateMode } from '@shared/template-view';
import type { DefinitionMode } from '@shared/studio';
import type { ChatFocusRequest } from './lib/page-start';
import type { ChatCodeAdd, ChatCodeFocus } from './lib/chatCodeHandoff';
import { hasRoom, liveFor, type RelayClock } from './lib/live-session';
import { appliedCount, guestUndo } from './lib/history-steps';
import { createTransport } from './lib/transport';
import { createMemoryRelease } from './lib/release-memory';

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

/**
 * The editor's API: this computer's own, or, while the editor shows another computer's project as a guest in its
 * live session, that project's (lib/transport.ts, lib/remote-session.ts).
 */
export const transport = createTransport(() => window.builder);
export const api = transport.api;
/** What a closed project left in this renderer, given back once Welcome has stood a while (lib/release-memory.ts, #1941). */
export const memoryRelease = createMemoryRelease(() => api.app.releaseMemory());

export type LeftTab = 'pages' | 'posts' | 'layers' | 'insert' | 'components' | 'assets' | 'seo' | 'site';
const LEFT_TABS: readonly LeftTab[] = ['pages', 'posts', 'layers', 'insert', 'components', 'assets', 'seo', 'site'];
export type { PostRef };
export type RightTab = 'inspect' | 'styles';
/** Every view of the right panel, in the order the dock shows them: the Inspector first, as the view a new window opens on. The AI has a column of its own (#2895). */
export const RIGHT_TABS: readonly RightTab[] = ['inspect', 'styles'];
/** The view remembered from an earlier opening, or the Inspector when there is none or it names a view this version does not have. */
export const restoreRightTab = (saved: unknown): RightTab => RIGHT_TABS.find((t) => t === saved) ?? 'inspect';
/**
 * The sidebar, the panel widths and the page's width and zoom a project opens with, from its saved workspace state (or
 * the defaults). The project's arrival sets them (App openSnapshot), and so does a click on its recent card, from the
 * same saved state, so the outline shown between is drawn where the editor will draw (#1758).
 */
export const restoreLayout = (
  saved: SavedLayout
): { leftTab: LeftTab; leftWidth: number; rightWidth: number; aiOpen: boolean; viewport: number; zoom: Zoom } => ({
  // A sidebar that was closed, or a view this version does not have (a hand-edited file), opens on Pages.
  leftTab: LEFT_TABS.find((t) => t === saved.leftTab) ?? 'pages',
  // Every project opens with its own panel widths (or the defaults), never the last project's: the right side's one
  // width, whichever of its sections shows (#3021).
  leftWidth: restorePanelWidth('left', saved.leftWidth),
  rightWidth: restorePanelWidth('right', saved.rightWidth),
  // The AI column as it was left (#2895). A project opened for the first time shows the Inspector alone (#2964), whatever
  // the window: the AI is a click or Cmd/Ctrl+J away.
  aiOpen: typeof saved.aiOpen === 'boolean' ? saved.aiOpen : false,
  viewport: restoreViewport(saved.viewport),
  zoom: restoreZoom(saved.zoom)
});
/** The Publish dialog's tabs (#2497): publishing straight to a host, or saving the website's files. */
export type PublishTab = 'publish' | 'files';
/** Which part of the Notes & tasks popover should take focus when opened or targeted (#2890). */
export type NotesFocusTarget = 'notes' | 'tasks' | 'new-task';
export interface NotesFocusRequest {
  opening: string;
  target: NotesFocusTarget;
  /** The note being written goes to the selected element, whatever was chosen for it before (#4034). */
  element?: true;
}
export type Modal =
  | null
  | {
      kind: 'settings';
      tab?: string;
      provider?: ProviderId;
      focus?: 'developer-mode' | 'git-snapshots' | 'keyboard-shortcuts' | 'ai-features';
    }
  | {
      kind: 'export';
      section?: 'review';
      tab?: PublishTab;
      /** What it opens at, from Publish changes (#2650). */ focus?: PublishFocus;
      /** What focus goes back to, when another dialog hands over to it: Settings › Hosting's Open Publish (#5249). */
      opener?: HTMLElement | null;
    }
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
  | { kind: 'find'; query?: string; sample?: SampleContactKind; replace?: boolean }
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
  | { kind: 'delete-page'; pageId: string }
  // Pages chosen together in Pages' Select mode (#4654), in the opening they were chosen in.
  | { kind: 'delete-pages'; pageIds: string[]; opening: string }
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
  | { kind: 'health'; section?: 'seo' | 'warnings' | 'samples' | 'updates' }
  | { kind: 'packages' }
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
  | { kind: 'handover'; opening: string }
  /** Write missing alt text with AI for many library images, and review it (#4266). */
  | { kind: 'alt-run'; opening: string };

/** Settings → General, on the keyboard shortcuts reference (#2267): Cmd/Ctrl+/ and the command menu's Keyboard shortcuts. */
export const KEYBOARD_SHORTCUTS: Modal = { kind: 'settings', tab: 'general', focus: 'keyboard-shortcuts' };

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
 * Where a rename's offer is shown and answered: the page editor, with nothing over its canvas (#3107). A post's
 * preview is on the canvas, with the Pages list beside it, so it counts.
 */
export const inPageEditor = (s: State) => !canvasCovered(activeWorkspace(s));

/** A rename on its way, for the edit to carry if it is held (see renamePage): its offer, before it is saved. */
type PendingRename = Omit<RenameOffer, 'revision'> & {
  /** `route` comes from the offer this rename follows. Otherwise it is as the author saw it, until the save says. */
  carried: boolean;
};

/**
 * The offer a saved rename makes. The address is the one the save reports: an AI request undone before a held rename
 * was saved may have had the page somewhere else when it was typed. A live session's guest is told none.
 */
function savedRename({ carried, ...rename }: PendingRename, saved: ApplyResult): RenameOffer {
  const route = saved.results?.[0]?.route;
  return { ...rename, revision: saved.revision, ...(!carried && typeof route === 'string' ? { route } : {}) };
}

/** Counts AI activity (every status the AI reports). An edit typed while it changed knows the AI ran meanwhile. */
let aiEpoch = 0;
export const aiActivity = () => aiEpoch;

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
  /** A notice can outlive what its action is for, so the action is withdrawn once that has gone: `stops` names the
   *  AI request a Stop AI is for, and `opening` the opening of the project whose content the action goes to; `live`
   *  marks an Update live site (#3068), offered only while the store holds it (lib/publish-changes.ts takes it down). */
  action?: {
    label: string;
    run: () => void;
    undoes?: UndoTarget;
    stops?: string;
    opening?: string;
    copies?: { label: string; text: string };
    live?: true;
  };
}

/** A refusal's details when it has already been explained some other way (a live session's ending kept the text, with
 *  why, #1462): nothing more is said about it. */
export const SAID_ELSEWHERE = { said: 'elsewhere' } as const;
const saidElsewhere = (e: ApplyResult['error']) => (e?.details as { said?: string } | undefined)?.said === SAID_ELSEWHERE.said;

/**
 * A notice's Copy text for words that were not saved, carrying them as well as copying them: a live session that ends
 * meanwhile clears the notice, and keeps the words to copy instead (#1462). `label` names the edit as History would.
 */
export function copyTextAction(text: string, label: string): NonNullable<Toast['action']> {
  return { label: 'Copy text', run: () => void navigator.clipboard?.writeText(text).catch(() => undefined), copies: { label, text } };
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

export interface State {
  screen: 'welcome' | 'editor';
  /** A recent project being opened straight from Welcome: the window shows the editor's outline from the click until the
   *  project's snapshot arrives (or the open is refused, needs trust or fails, and Welcome comes back). `id` tells one
   *  attempt from the next, so a late answer to one never ends another. */
  openingProject: { id: number; name: string } | null;
  /**
   * A project that was not opened because one of its files is damaged (#2151), said in its own dialog, with how to open
   * it again once it is restored from a saved version (#3837): as the request that found it damaged opens projects.
   */
  damagedProject: (DamagedProject & { reopen?: (dir: string) => void }) | null;
  /** A project restored from a saved version (#3837) after the editor that asked for it was closed for the repair: Welcome opens it. */
  repairedOpen: string | null;
  /**
   * A WordPress site a new project was made from on Welcome (#3698), whose import review opens once that project is open:
   * its file, and the opening the creation made, the only one that takes it; `reading` while it is read.
   */
  wordpressImport: { path: string; opening: string; reading?: true; kind?: 'static-site' } | null;
  /**
   * A project made from Welcome's guide to other platforms (#5458): it opens on Import at that platform, its ways in
   * shown, once its editor is free (lib/wordpress-start.ts usePlatformStart).
   */
  platformStart: { opening: string; platform: ImportPlatformId } | null;
  /** The Recent projects entry that dialog last removed, for Welcome to read its list again. */
  removedRecent: { dir: string } | null;
  /** When the opening on its way began (performance.now()): the click on a recent project, or the project's arrival for
   *  any other open. The one loading sign shows only once the wait has run past a moment (EditorSkeleton). */
  openingSince: number | null;
  /** The canvas is outlining this opening's first page while its preview starts and the page loads (Canvas): the
   *  opening's one loading sign, which the status bar and the announcements leave to it. */
  openingPage: boolean;
  /** The canvas shows the project's first page as it last rendered, kept from its last opening, in the outline's place (#1766). */
  keptPageShown: boolean;
  /** Whether the theme catalogue has arrived and is registered; theme packs found at startup but refused, and where a
   *  person installs packs. */
  /** The theme catalogue's state: loaded, what was refused, where themes are installed, and the development folders (#3781). */
  packs: { ready: boolean; refused: PackRefusal[]; userDir: string; devDirs: string[] };
  snapshot: ProjectSnapshot | null;
  /**
   * View as (#5206): the role the author views the editor as, for one opening of the project, on this computer only and
   * never saved; null for the author's own editor. `snapshot` is then the project as that role's editor shows it
   * (lib/view-as-snapshot.ts), made again from the author's own as each change lands.
   */
  viewAs: ViewAs | null;
  runtime: RuntimeState;
  settings: AppSettings | null;
  /** Settings changes still being saved. A message sent meanwhile would name the model from before (#954). */
  settingsSaving: number;
  /**
   * Settings changes sent that turn AI features off, counted as they are sent: main stops AI work at once, before the
   * editor's settings say so, and an off and on again saved together may both answer on.
   */
  aiTurnedOff: number;
  providers: ProviderStatus[];
  pageId: string | null;
  /**
   * A page just gone to, for Pages to bring out of any collapsed page it is under, then clear: asked even when that page
   * is the one already open, and kept until Pages is there to answer. `opening` is the project's (its workspaceKey).
   */
  /** `find`: a page just made, whose row a find in Pages would hide, clears it (#4164). */
  pageReveal: { opening: string; pageId: string; find?: true } | null;
  /** Bring these index settings into view in Pages, even when a find or a fold hid them. */
  indexReveal: { opening: string; collectionId: string } | null;
  /** The listing just chosen, while its route is getting ready. The old page is still where Edit returns. */
  openingIndex: { route: string } | null;
  /** The post open in the Posts workspace (shown while the Posts panel is), kept while other panels are. */
  post: PostRef | null;
  /**
   * The collection the Content list was last turned to, kept while other panels are; null until it is. An open entry's
   * collection is shown before it, and with neither, the blog or else the first. Everything that names the collection
   * shown reads it through lib/posts listedCollection, so the toolbar, Inspector, composer and writer agree with the
   * list's head.
   */
  contentCollection: string | null;
  /**
   * Whether the Content sidebar shows its top level, the project's collections, rather than one collection's entries
   * (lib/actions showContentIndex). An entry may stay open in the writer beside it.
   */
  contentIndex: boolean;
  /**
   * Add a collection, opened from the Content level's head (#5231), in the writer's wide pane: the opening's number, or 0
   * while it is closed (lib/actions toggleAddCollection). It belongs to that level, and the writer lets it go once the
   * level goes, the writer is put away, an entry opens, or the project can no longer be changed here.
   */
  contentAdding: number;
  /** Whether the Posts workspace shows its writer, or the post on the canvas as visitors see it. */
  postView: 'write' | 'preview';
  /**
   * While the open post is previewed: the address the canvas last reported, a page or another post when a visitor's
   * link went on from the post; null until it reports (the post is on its way). Never saved (see lib/posts postShown).
   */
  postPreviewAt: string | null;
  /**
   * While the site is previewed on the canvas: the address a visitor's link took the frame to when it is no page or
   * entry of the editor's (a collection's index, a category's archive), for the toolbar and Pages to name in place of
   * the page under it (lib/preview-place). Null on a page or layout, and once the editor asks for one. Never saved.
   */
  sitePreviewAt: string | null;
  /**
   * What of the open post's text to bring into view once the writer shows it: a picture (Show in Assets, counted from
   * 1), or words of a paragraph or list item to select (a Find and Replace match, see lib/find-content entryTextAt).
   */
  /** `alt`: picture `picture` opens at its description (a Find and Replace match in its alt text, #4140). */
  postReveal: { entryId: string; seq: number; picture?: number; text?: PostTextAt; alt?: boolean } | null;
  /**
   * An entry the Content panel is making or copying, to open in the writer once it is (#1394). Until then the writer
   * still shows the entry open before it: that one takes nothing typed, and the writer says what it is waiting for
   * (`label`). With `field`, the new entry's text can be typed meanwhile, in a field of that name (lib/typed-ahead).
   */
  postOpening: { label: string; field?: string } | null;
  /**
   * Where a jump from a section to its collection or one of its entries began (#3018), for Content's Back to return
   * to: kept while Content shows, let go once it is left (lib/collection-jumps).
   */
  contentReturn: ContentReturn | null;
  /**
   * What a jump asks of Content's list once it shows the collection (#3018): its drafts. The Posts panel takes it once,
   * in the opening it was asked in. A jump's new entry is begun as one (newEntry) instead.
   */
  contentRequest: ContentRequest | null;
  /**
   * A narrower import tool asked for from Import or the command menu (#5458): Insert's Import from Figma, Assets' Import
   * from URL, or Site styles' Import tokens. The panel that has the tool opens it once it shows, in the opening it was
   * asked in, and lets the request go.
   */
  toolRequest: ImportToolRequest | null;
  /**
   * A new entry being named in Content (#4078), whichever of its forms shows it, the sidebar's or the main list's
   * (lib/new-entry). Kept while Content is left, so its title is never lost; never saved.
   */
  newEntry: NewEntryDraft | null;
  /** The opening whose Content shows its main list of a collection now: a new entry begun in that list shows there. */
  entryListShown: string | null;
  /**
   * The opening whose Content shows a collection's entries as a table now (#5308): the sidebar, which would list the same
   * entries again, gives the table its width while it does (lib/entry-table entryTableTakesSidebar).
   */
  entryTableShown: string | null;
  /**
   * The page, post or archive the SEO view has chosen (shown while the SEO panel is), kept while other panels are. Null with none
   * chosen, and once the project no longer has it (see App). Never saved: each opening starts with none.
   */
  seoSubject: SeoViewSubject | null;
  /** What the SEO view's list and overview are narrowed to, for the opening it was typed in. */
  seoFilter: SeoFilter | null;
  selection: ElementRef | null;
  /** Sibling layers selected in Layers together with `selection`, which is always one of them (lib/layer-set). */
  layerSet: LayerSet | null;
  /** A slot of a placed component picked as where Insert puts things, while nothing is selected (lib/slot-target). */
  slotTarget: SlotTarget | null;
  /** The element last selected on each page, resumed when the page is opened again (lib/page-place). Never in the site. */
  pagePlaces: PagePlaces;
  /**
   * What was selected when Preview was entered, on which page, at which revision and in which component edited
   * everywhere: Edit selects it again when the visitor stayed where they were. A visitor's link, Back or Forward lets
   * it go (see Canvas), and so does opening a page.
   */
  previewReturn: { pageId: string; ref: ElementRef; revision: number; definitionId: string | null; layers?: LayerSet } | null;
  /**
   * The card last chosen in the Components tab (#3469), in the opening it was chosen in, by its library key: drawn
   * pressed there, and what leaving Component Studio entered from it gives focus back to (#3470).
   */
  componentsPicked: { opening: string; key: string } | null;
  /** The Components tab's card Component Studio was entered from (#3470): what leaving that studio gives focus back to. */
  componentsStudio: { opening: string; definitionId: string; key: string } | null;
  /**
   * A theme component opened from the Components tab (#3470), shown on its own over the canvas, read-only: by its
   * definition ID (the same before and after the project installs it), in the opening it was opened in, with the
   * variant options chosen. Let go of as another card opens, the tab closes or the project changes (lib/component-open).
   */
  /** `compare`: a design of the author's own made from it (#3478), shown beside it. */
  /** `start`: the placement Make it my own was asked from, which Switch placements chooses first (#3479). */
  /**
   * The Assets panel widened over the canvas (#4637), by the opening it was widened in: let go of as the Assets tab
   * closes or the project changes, and by the panel itself when it leaves the project's images (lib/asset-view).
   */
  assetsExpanded: string | null;
  /**
   * Design Variations open over the centre (#5175), by the opening it was opened in and the family of conversations it
   * compares (lib/design-variations familyOf): let go of as the project changes, the chat moves to another family, or
   * another workspace or Assets widened covers the canvas. `select`: the branches it was asked to show (Compare all
   * directions, #5179), shown in place of its own first choice each time it is asked.
   */
  designVariations: { opening: string; family: string; select?: string[] } | null;
  /**
   * The branches Design Variations showed when it was last closed (#5434), by the opening and each family they belong to:
   * put back as the stage opens again for that family, so a branch compared isn't dropped off the stage by closing it.
   */
  designVariationsKept: { opening: string; families: Record<string, string[]> } | null;
  /**
   * Counts the changes made in the editor to the project's list of conversations (a rename, a delete): what keeps its
   * own copy of the list (Design Variations, its toggle in the chat) reads it again as it moves.
   */
  conversationsEdited: number;
  /**
   * The project's conversations as last listed in an opening, for naming the design branch on the canvas (#5406,
   * lib/canvas-branch): read again as whose design the site holds, the list, or the requests going change.
   */
  canvasConversations: { opening: string; list: CanvasConversation[] } | null;
  /** Why the chat's conversation can't be left now (a message on its way, its history being cleared), or null (#5406). */
  chatSwitchBlocked: string | null;
  /**
   * The composer's message is tried as variations (#5176) when sent, as a selection's Try variations… asks: each in a
   * conversation of its own, tried on drafts of the open one's design. Asked in one conversation of one opening of the
   * project (variationsKey), and only there (variationsArmed): another conversation, or project, sends as usual.
   */
  chatVariations: string | null;
  componentPreview: {
    opening: string;
    id: string;
    variants?: Record<string, string>;
    compare?: string;
    start?: { owner: OwnerRef; nodeId: string };
  } | null;
  viewport: number;
  /**
   * The palette the canvas previews on a site with a dark one: the one this computer's setting would show a visitor
   * (`system`), or the light or dark palette. Never the editor's own Appearance, and never saved: each opening starts
   * from `system`.
   */
  previewScheme: PreviewScheme;
  /**
   * The canvas shows the site as a visitor who asks for reduced motion sees it (#3491), whatever this computer's setting;
   * off, as that setting says. Never saved: each opening starts off.
   */
  previewReducedMotion: boolean;
  /**
   * The canvas's column grid is on (#4514): drawn over the page in Edit, hidden in Preview. Never saved: each opening
   * starts with it off.
   */
  columnGridShown: boolean;
  /**
   * Compare sizes (#5380): the canvas's page shown at Desktop, Tablet and Phone beside it, each in a passive frame of its
   * own (panels/SizeCompare). For this opening only: each opening starts with it off.
   */
  compareSizes: boolean;
  /**
   * Where the canvas's own frame last said it arrived (a page it reported as ready or navigated to, never one that
   * answered an error or a component preview), on which preview server, in which opening: the page Compare sizes shows.
   * Null until it reports.
   */
  canvasAt: { opening: string; url: string; path: string; error: boolean } | null;
  /** The column grid's settings popover is open under the toolbar (#4895). */
  columnGridOpen: boolean;
  /** How the column grid is drawn, kept on this computer across projects (see setColumnGrid). */
  columnGrid: ColumnGridSettings;
  /** The site's own grid sizes as the page last measured them for the column grid, at the width it was measured at;
   *  null while the grid is hidden. Its settings popover shows them in the fields that follow the site. */
  columnGridSite: (SiteGrid & { width: number }) | null;
  /** Whether the canvas shows the page with reduced motion, as its page last said: the Inspector's Replay is off then. */
  canvasReducedMotion: boolean;
  zoom: number | 'fit';
  /** The scale Fit to window draws the page at, in whole percent (from the canvas's width), so Zoom can name it. */
  fitScale: number | null;
  mode: 'edit' | 'preview';
  /** The sidebar's list, or null while the sidebar is hidden. */
  leftTab: LeftTab | null;
  /**
   * The workspace held in the centre (#2886): the SEO view, Site settings (#2894) or the Posts workspace, apart from
   * whether the sidebar shows.
   * Kept in step with `leftTab` by every write (see withWorkspace): hiding the sidebar keeps it, another list leaves it.
   */
  workspace: CentreWorkspace | null;
  /** The group Site settings shows (#2896): its sidebar list's choice, which a way into one of its sections sets too. */
  siteSettingsGroup: SiteSettingsGroup;
  /** What the Layers panel shows for a page: its layers, or the outline of the headings it renders. */
  layersView: 'layers' | 'outline';
  rightTab: RightTab;
  /** The preview page itself has loaded and connected (not just the website tools). */
  frameReady: boolean;
  /** The document the frame last connected is a component on its own (Component Studio), not a page of the site. */
  frameStudio: boolean;
  /** Fields holding typed text that is not committed yet (the toolbar says "Editing…" rather than "Saved"). */
  drafting: number;
  /** Of those, fields whose text was refused as too long to save: kept for the author to shorten. */
  refusedDrafts: number;
  /** What the first of those says about why it is still open (its field's words, or the post writer's note). */
  refusedNote: string | undefined;
  /** Why the first field keeping text its check refused can't save it (lib/pending heldRefusal): the toolbar says Not saved
   *  for it rather than Unsaved change, since clicking away saves nothing. Undefined while no field keeps any. */
  checkRefusal: string | undefined;
  /** Whether that text can be gone back to (its field, in a panel that is closed too, or its place): the toolbar's Not
   *  saved leads there. */
  checkRefusalShown: boolean;
  /** Bumped when text refused somewhere else (an inline rename) is handed to a page's settings: they show it afresh. */
  keptHandoff: number;
  /** The project is about to close (pending edits are saved): the editor takes no more input. */
  leaving: boolean;
  /** The openings in which main is opening another conversation, whose design the site may take (#5403): the canvas and
   *  the views that edit the site take no input until it has (see holdSite). The chat stays as it is. */
  siteHeld: readonly string[];
  /** The openings in which main is opening another conversation whose design the editor may not show yet (switchingIn). */
  conversationsOpening: readonly string[];
  /** A problem the preview page itself reported (a component that failed to render), in plain words. */
  previewIssue: string | null;
  /** Whether the right dock (Inspector / Site styles) is shown. Never together with the AI column (oneRightPanel). */
  dockOpen: boolean;
  /**
   * The right panel was left hidden as the project opened in a narrow window, and the first element picked on the canvas
   * brings it forward on the Inspector (#3765, lib/layout dockWaitsAtOpening). Gone once the right side is shown or hidden
   * by anything else.
   */
  dockAwaitsPick: boolean;
  /** Whether the AI column at the window's right edge is shown (#2895). Never together with the dock (oneRightPanel). */
  aiOpen: boolean;
  /**
   * Focus writing mode (#3028), entered for this article in this opening: the rails and the side panels are out of sight
   * while the writer shows it (lib/focus-writing). Never saved, and never a change to the panels themselves.
   */
  focusWriting: FocusWriting | null;
  /**
   * The dock was put away for the SEO view or Site settings (#2899), which have nothing for it to inspect: leaving
   * them brings it back, on the tab it showed. The author showing or hiding it inside them makes it theirs again.
   */
  dockSteppedAside: boolean;
  /**
   * The panels site Preview put away to give the canvas the window's width (#4051), while it shows: leaving it gives
   * them back (lib/preview-panels). Never saved.
   */
  previewPanels: PreviewPanels | null;
  /**
   * The widths the sidebar and the right side were given (lib/layout fits them to the window when it is too small for
   * both). The right side has one width, whichever of the AI, the Inspector and Site styles shows (#3021).
   */
  leftWidth: number;
  rightWidth: number;
  /**
   * Where the Style section's changes go: every size, one screen size, or one width range of the container around it.
   * One screen size is always the size the canvas shows (#4139): choosing it shows the canvas at that size, and the
   * canvas changing size takes it along (see the subscription below). All sizes and the container widths are edited
   * from any preview.
   */
  styleScope: StyleScope;
  /**
   * The interactive state the Style section edits (hover, keyboard focus, pressed), or null for the resting style.
   * While one is chosen in Edit mode the canvas shows the selected element in it. Selecting something else, or
   * another page or component, goes back to the resting style.
   */
  styleState: StyleState | null;
  /** The part of the selected element that `styleState` styles, when not its whole self (a code component's part). */
  styleStatePart: string | null;
  /**
   * A style property whose control the Style section focuses once it shows (#4605): where a provenance row went, in
   * this layer or another one opened for it. Cleared once focused; a request no Style section takes within a couple of
   * seconds (its row is not offered there) is let go.
   */
  styleFocus: { prop: string; at: number; owner?: string } | null;
  /**
   * A part whose picture's focus is chosen while its placement is selected (the placement's Style → Part, #4219): the
   * canvas measures where it shows (see framedRatio), since the box it outlines is the whole placement's. Never saved.
   */
  framedPart: ElementRef | null;
  /**
   * The part of the selected code placement its Style → Part edits, when not the whole placement (#4179): the canvas
   * marks every element of it, apart from the selection's outline, while the Inspector shows that selection. Never saved.
   */
  stylePart: { selection: ElementRef; part: string } | null;
  /** The list item open in the inspector, revealed on the page while it is edited. Never saved. */
  revealedItem: RevealedItem | null;
  /** A code placement's text being typed in the Inspector, shown on the page before it is saved. Never saved. */
  typedText: TypedText | null;
  /** Bumped when a Layers row asks for its layer to be shown on the page, even one already selected (see showLayer). */
  showSelection: number;
  /**
   * The selection a move just put somewhere else on the page, to be shown there once the page has the move's
   * `revision` (issue #902), and followed in Layers (#4169), one place up (`dir` -1) or down (1): the selection itself
   * is the same, so nothing else asks the page or the tree to scroll to it.
   */
  showMoved: { ref: ElementRef; revision: number; dir: -1 | 1 } | null;
  /**
   * The elements an Undo or Redo just changed on the page the canvas shows (#4060, lib/history-change), to be brought
   * into view once the page has the step's `revision`, unless the first that shows is in sight already. `asked` is
   * when the step was sent (Date.now()): the author scrolling the page since keeps it where it is. `picked` is what was
   * selected once the step showed: another pick before the canvas asks the page has the last word. Taken once by the
   * canvas.
   */
  showChange: {
    workspaceKey: string;
    pageId: string;
    revision: number;
    refs: ElementRef[];
    asked: number;
    picked: Pick<State, 'selection' | 'layerSet' | 'slotTarget' | 'showSelection'>;
  } | null;
  /** Bumped when the personal component library changes (#372), so Insert lists it again. */
  libraryVersion: number;
  pendingSave: number;
  modal: Modal;
  toasts: Toast[];
  /** History notices up to this ID are gone, one the notice stack still holds after its time ran out included. */
  historyRetired: number;
  /** The same for notices of guests' notes: replaced, or what they said has been seen or left behind. */
  guestNotesRetired: number;
  /** The live session the open project is hosting, as the main process last said (lib/live-session.ts). */
  live: LiveHostState;
  /** The relay's clock as the latest state with a room read it (lib/live-session.ts), or null while there is no room. */
  liveClock: RelayClock | null;
  /** What screen readers were last told about guests asking to join; `id` changes with each telling. */
  liveNotice: { id: number; text: string };
  /**
   * Where the collaborators of the session this app hosts are, with each guest's latest spotlight and each
   * collaborator's latest edit while they are shown (#768), as the main process last said; null with no session.
   */
  livePresence: LivePresence | null;
  /**
   * This editor's claim on editing what it selected, in a live session it hosts or collaborates in (#4647,
   * lib/element-lock.ts), and the host's answer about it once it has come; null with no claim.
   */
  elementLock: ElementLockClaim | null;
  /** The Share popover is open. */
  shareOpen: boolean;
  /** Why the last live session started from the open Share popover did not start (#4207), until Share closes or starts again. */
  shareStartFailure: string | null;
  /** The publish to a host under way, or the last one's outcome until it is seen (lib/hosting-run.ts, #2650). */
  hostingRun: HostingRunView | null;
  /** The publish to a named destination under way, or the last one's outcome until it is seen (lib/destination-run.ts, #4559). */
  destinationRun: DestinationRunView | null;
  /** The external source syncing now, in the project opening it was asked in (lib/source-sync.ts, #3064). */
  sourceSyncing: { opening: string; collectionId: string; sourceId: string } | null;
  /**
   * When each source may be synced from the editor again (lib/source-sync.ts, #4558), by source ID: in the project
   * opening it was synced in, as milliseconds since the epoch.
   */
  sourceSyncCooldowns: Record<string, { opening: string; until: number }>;
  /**
   * The posts import being read for a review, in the project opening it was asked in (lib/post-read.ts, #3691): what it
   * reads, and how far it has got (null: read, and its review being prepared). Set once the reader first reports.
   */
  postRead: { opening: string; requestId: string; kind: PostImportKind; name: string; progress: PostReadProgress | null } | null;
  /**
   * The toolbar's Publish changes popover (#2650): open and taking focus, open without taking it (a result that came
   * after it was put away), open on the site as it stands without publishing (`inspect`, from the state beside the
   * button or Published, #2898), or closed.
   */
  publishOpen: false | 'focus' | 'quiet' | 'inspect';
  /**
   * Counts the times the Publish dialog was asked for while already open (#4729): its variables section reads the host
   * again each time, as a dialog opened afresh does.
   */
  publishAskedAgain: number;
  /**
   * The post writer in front with a filled action of its own for the author to take first (#3261 follow-up): Add to next
   * publish on a draft, or the review of text saved elsewhere. The toolbar's Publish then shows outlined, so one action
   * is filled at a time and the order reads: the post first, then the site.
   */
  writerPrimary: boolean;
  /**
   * Assets showing an image whose placing is the filled action (Place on page, Add as new section): the toolbar's Publish
   * then shows outlined too, as for the post writer, since the author is deciding where the picture goes.
   */
  assetPrimary: boolean;
  /**
   * The shown project's pinned notes (#770), for the opening they were read in (its snapshot's workspaceKey): this
   * computer's own, or the host's in the remote shell. Null until read, or while no project is shown.
   */
  notes: (LiveNotes & { opening: string }) | null;
  /** The Notes & tasks popover is open. */
  notesOpen: boolean;
  /** Where focus (and scroll) should land inside the Notes & tasks popover once it is shown (#2890). */
  notesFocusRequest: NotesFocusRequest | null;
  /**
   * This app as a guest in another computer's live session (lib/remote-session.ts), as the main process last said.
   * While it is admitted the editor shows the host's project, and `snapshot` is that project's.
   */
  remote: RemoteState;
  /** Where the host and the other collaborators are, for the join shown, as each last said. */
  remotePresence: RemotePresence | null;
  /** This app's own requests to the host's AI in the join shown (#769), as the main process last said. */
  remoteAi: RemoteAi | null;
  /**
   * The request to the host's AI this guest is writing in the join shown (#1841): kept here rather than in the AI
   * panel, so a role without the panel (a viewer) and back again finds it where it was. Null once the join ends.
   */
  remoteAiDraft: RemoteAiDraft | null;
  /**
   * The host's preview changed and the canvas loads its page again: `seq` counts the reloads asked for, and
   * `revision` is the project revision a page loaded now shows (null when the host has not said).
   */
  remoteReload: { seq: number; revision: number | null };
  /**
   * The theme releases the host of the join shown names for its sections (#4995, lib/host-themes.ts), while this guest
   * reads its project: what the guest's app is offered when it lacks one. `declined` holds the offers answered Not now
   * in this join, and `problems` why an install of one did not go in, each by release (hostThemeKey).
   */
  hostThemes: HostThemes | null;
  /** The install of a host's theme release under way (#4995), from Install on its offer until it ends, join or none. */
  hostThemeInstall: HostThemeInstall | null;
  /** The Join live session dialog is open. */
  joinOpen: boolean;
  /** The Themes view is open (#5145): every design to browse, over Welcome or the open project (ThemesView.tsx). */
  themesOpen: boolean;
  /** What the Themes view returns focus to when it closes, when what opened it went as it opened (Settings, #5148). */
  themesOpener: HTMLElement | null;
  /**
   * The design the Themes view opens on, its preview, when it was opened from one (Welcome's showcase, #5151, or a
   * recommendation of the startup assistant, #5340, in its style and release, with a name for the site).
   */
  themesDesign: ChosenDesign | null;
  /**
   * The designs Home showed, by key, when the view was opened from a first run's counted way to the rest: the gallery
   * opens with the first design after them in sight and focused, every design and filter as ever.
   */
  themesAfter: readonly string[] | null;
  /** The newest notice there was when a draft last began: no "saved" notice up to it is kept on screen. */
  savedRetired: number;
  /** Definition editing mode: the project-owned definition being edited, and in Component Studio how it is shown. */
  definitionMode: DefinitionMode;
  /**
   * A collection's layout being edited on the canvas, shown on one of its entries (lib/template-view). The page that
   * was open stays `pageId`, shown again when the layout is closed; opening a page closes it.
   */
  templateMode: TemplateMode | null;
  /**
   * While editing a component everywhere: the variant option its Style section styles, across the layers the author
   * selects; the base design when null or when it names another component or an option that no longer exists.
   */
  variantStyle: { definitionId: string; axis: string; variant: string } | null;
  conversation: Conversation | null;
  /**
   * The requests going in the open project, by run ID (#5167), each with the conversation it was filed in ('' once its
   * project closed). The run fields below show the one of them that holds the app (projectRuns), which every reader of
   * `runStatus` reads.
   */
  aiRuns: Record<string, RunState>;
  /**
   * How the last request filed in each conversation ended in this opening of the project (#5402), by conversation ID,
   * until another is filed there: what a Design Variations artboard says of its branch once its request has gone from
   * `aiRuns`, so one that failed or was stopped never passes for one that finished.
   */
  aiRunEnds: Record<string, RunEnd>;
  runStatus: RunStatus | null;
  activeRunId: string | null;
  /** What kind of request is running, while `runStatus` is set: a question never holds the project. */
  runMode: ChatMode | null;
  /**
   * The conversation the running request was filed in, which need not be the one on screen (see shownRun). The run
   * holds the app whichever thread it is in; '' once its project closed and it belongs to none.
   */
  runConversationId: string | null;
  /**
   * The running request waits for an answer its held edits can be saved beside, without stopping it (#1281): a
   * question the AI asked, not the app's own about where forms send.
   */
  runSaveable: boolean;
  /** The request running is capturing the client review edition it asked for, its changes kept (#1984): Stop undoes nothing. */
  runCapturing: boolean;
  /** Unsent messages per conversation of the open project (see lib/chatDrafts). */
  chatDrafts: ChatDrafts;
  /** Library images attached to those unsent messages, by asset ID (see lib/chatDrafts). */
  chatImages: ChatImages;
  /** Text files attached to those unsent messages as source copy (#1925), kept whole (see lib/chatDrafts). */
  chatTextFiles: ChatTextFiles;
  /** Canvas screenshots attached to those unsent messages (#4538), what each shows (see lib/chatDrafts). */
  chatScreenshots: ChatScreenshots;
  /**
   * The canvas region being chosen for a screenshot (#4538), for the conversation and opening it was asked in: the
   * selector covers the window until it is taken or cancelled.
   */
  regionCapture: { conversationId: string; workspaceKey: string } | null;
  /**
   * A recording of a canvas region (#4539, lib/canvas-recording), for the conversation and opening it was started in:
   * taking frames while the author works the page (`recording`), then the Pick frames sheet (`picking`, and `keeping`
   * while the picked frames are kept). The frames themselves are lib/canvas-recording's, never the store's.
   */
  canvasRecording: CanvasRecordingState | null;
  /** The comment pins dropped on the open project's canvas and not yet sent (#4547, lib/comment-pins), kept in its workspace state. */
  commentPins: CommentPinsState;
  /** Comment pin mode (#4547): on for the opening it was turned on in, while the canvas edits a page there. */
  commentMode: { workspaceKey: string } | null;
  /** The pin whose editor is open beside it, by ID. */
  openPin: string | null;
  /** The pins whose crop is being taken, by ID. */
  pinCrops: Record<string, true>;
  /** The copied component attached to each conversation's unsent message (#3476), by conversation ID. Never saved. */
  chatCopiedComponent: Record<string, ChatCopiedComponent>;
  /** The answer being typed to the waiting question (by its run and question), so leaving the project can keep it. */
  chatAnswer: { key: string; text: string };
  /**
   * Answers typed to other questions still waiting (#5169), by their key: a question in one thread and another in the
   * next can wait at once, and moving to one keeps what was typed to the other until the author comes back to it.
   */
  chatAnswersAside: Record<string, string>;
  /**
   * A request another part of the editor asked the chat to send (Create component's Build with AI). `held` once it
   * waits for the author to send it from the chat, or while it is being sent.
   */
  chatRequest: {
    id: string;
    text: string;
    context: ChatContext;
    workspaceKey: string;
    held?: boolean;
    /** A Send of comment pins (#4547): each pin it sends, as it was sent, which leaves the canvas once the request is sent. */
    pins?: Array<{ id: string; key: string }>;
  } | null;
  /** Follow-ups written while a request ran, sent one at a time after it (#1998, #4540): a queue per conversation, this opening's alone. */
  chatQueue: ChatQueue;
  /**
   * Conversations whose request ended while another one was on screen, not yet looked at (#4546): this opening's alone,
   * and gone once the conversation shows.
   */
  chatUnread: Record<string, true>;
  /** What the next message is about: the open page (or Home), and how far an edit may reach (see chatTarget.editScope). */
  chatContextEnabled: { page: boolean; scope: ChatEditScope };
  /**
   * The open post, collection layout or component design (by chatTarget.targetKey) for which the author chose Whole
   * site in the composer (#1961). Only while that one is what a message is about: an edit there otherwise keeps to it.
   * Let go whenever what the editor shows changes (targetSiteFollows), so it is never the default.
   */
  chatTargetSite: string | null;
  /**
   * The open project's conversations in which the author allowed the AI to change the whole site, by conversation ID
   * (#1412): their later edits start from the whole site (chatTarget.grantedScope) until the page is chosen by hand.
   * Kept with the project's workspace state, so a conversation reopened later keeps it.
   */
  chatSiteGrants: Record<string, true>;
  /**
   * The canvas selection standing when each conversation allowed the whole site (#2787), by conversation, as
   * `canvasTarget` names it: it does not narrow that conversation's next edits. Let go once something else is
   * selected, or the selection is chosen again from the composer (setAsideFollows). Never saved.
   */
  chatSetAside: Record<string, string>;
  /**
   * The model picked from a conversation's own model menu this session, by conversation ID (#3393): it sends there,
   * whatever the default model in Settings is. Each pick is also kept on this computer (`storePick`), so it outlasts a
   * restart.
   */
  chatModels: Record<string, ChatModel>;
  /** What the next message is: a change for the AI to make, or a read-only question. */
  chatMode: ChatMode;
  /**
   * Write with AI asked for the message box, for the page it was asked on in this opening of the project: Chat puts
   * focus there once it shows (a provider that is still loading can swap the box in late), then lets the request go.
   */
  chatFocus: ChatFocusRequest | null;
  /** A Command Menu request for the chat to start a new conversation or open Find, rename or delete, taken once Chat shows (see Chat). */
  chatCommand: { kind: 'new' | 'manage'; workspaceKey: string; at: number } | null;
  /** Code from the code editor for the composer to take at its caret (#4545), taken once by Chat (see lib/chatCodeHandoff). */
  chatCodeAdd: ChatCodeAdd | null;
  /** The composer's focus after code was added from a dialog that has since closed (#4545), taken once by Chat. */
  chatCodeFocus: ChatCodeFocus | null;
  /**
   * A request to show the turn of run `runId` in conversation `conversationId` (a sent comment pin's, #4548), taken once
   * Chat shows that conversation with the turn in it (see Chat).
   */
  chatReveal: { conversationId: string; runId: string; workspaceKey: string; at: number } | null;
  /** Sample contact details the author chose to publish as they are, so the export stops reviewing them. */
  keptSamples: string[];
  /** A Public URL the author keeps though the site is published at another address (LocalWorkspaceState.keptPublicUrl). */
  keptPublicUrl: { url: string; live: string } | null;
  /** Sample content Project health named that the author chose to keep as it is (LocalWorkspaceState.keptSampleContent). */
  keptSampleContent: string[];
  /** The image replacements whose alt text checks are unfinished, oldest first (LocalWorkspaceState.altReviews, lib/alt-review). */
  altReviews: AltReviewRecord[];
  /**
   * The last time sample content was kept in Project health, for its Undo: the keys that keep added (none it already
   * had), what it says it did, and the opening it was in. Kept until undone, replaced by the next keep, or the project
   * closes, so reopening Project health still offers it.
   */
  sampleKeep: { keys: string[]; text: string; workspaceKey: string } | null;
  /**
   * The last change to Project health's rules made while it was open (#4553), for the Undo its footer offers in place of
   * a notice's, which can't be reached past the dialog: what it says, the History step its Undo takes back (none once
   * an Undo was refused, when the text says why), and the opening it was made in.
   */
  healthRuleReceipt: { text: string; entryId?: string; revision?: number; workspaceKey: string } | null;
  /**
   * Where the author is in Project health's sample content, so leaving it to rewrite a field and coming back carries
   * on there: the places they opened, and the item they last went to (its place, its key, its position in the place).
   */
  sampleReview: { workspaceKey: string; open: string[]; at: { area: string; key: string; index: number } | null } | null;
  /** This project's Get started list (shared/first-steps), or null for a project that has none. */
  firstSteps: FirstStepsRecord | null;
  /** This project's Personalize with AI card (#4996): closed for good, and the answers kept for a retry. */
  personalize: PersonalizeRecord | null;
  /** A field to bring into view and focus once its component shows in the Inspector ("Open in inspector"). */
  inspectorFocus: InspectorFocus | null;
  /** Typed edits made while the AI was working (see HeldEdit). */
  heldEdits: HeldEdit[];
  /** Text a guest typed that a live session ended before the host had it (see UnsentCard): kept to copy until discarded. */
  unsentTexts: UnsentCard[];
  /** Text typed on the canvas that a crash of the editor or its preview ended before it was saved (#3839): offered back. */
  canvasDrafts: CanvasDraftOffer[];
  /** A kept canvas draft being put back on its element (lib/canvas-drafts): the canvas begins its edit once it shows it. */
  canvasRestore: { id: string; opening: string; seen: string } | null;
  aiOutcome: AiOutcome | null;
  /** How library images are listed, in Assets and in every image picker (see setAssetSort). */
  assetSort: AssetSort;
  /** How search results are previewed, wherever they show (see setSerpView). */
  serpView: SerpView;
  /** What Copy style took, for Paste style in the same opening of the project (`opening`). Never saved. */
  styleCopy: (StyleCopy & { opening: string }) | null;
  /** The labels a rename left behind, offered until the author updates or keeps them. Never saved. */
  renameOffer: RenameOffer | null;
  /**
   * What Copy last took, for the menus that offer Paste (kept by lib/clipboard). Never saved. Content copied from a page
   * (`element`) pastes in the opening it was copied in (`opening`); a component (#3467) in the project it was copied in
   * (`dir` and `projectId`, as the app's clipboard names it), opened again or not, and one that `travels` (#3475) in
   * any other project too.
   */
  copyNote:
    | { kind: 'element'; opening: string; label: string; count: number }
    | { kind: 'component'; dir: string; projectId: string; definitionId: string; label: string; count: 1; travels: boolean }
    | null;
  setState: (p: Partial<State>) => void;
}

/** The image order is this person's choice on this computer, kept across projects and restarts. */
const ASSET_SORT_KEY = 'siteorigin.assetSort';
function savedAssetSort(): AssetSort {
  try {
    const v = globalThis.localStorage?.getItem(ASSET_SORT_KEY);
    return isAssetSort(v) ? v : 'newest';
  } catch {
    return 'newest';
  }
}

/** How the canvas's column grid is drawn is remembered the same way. */
const COLUMN_GRID_KEY = 'siteorigin.columnGrid';
function savedColumnGrid(): ColumnGridSettings {
  try {
    return parseColumnGridSettings(JSON.parse(globalThis.localStorage?.getItem(COLUMN_GRID_KEY) ?? 'null'));
  } catch {
    return parseColumnGridSettings(null);
  }
}

/** Which results page is previewed (a computer's or a phone's, light or dark) is remembered the same way. */
function savedSerpView(): SerpView {
  try {
    return parseSerpView(globalThis.localStorage?.getItem(SERP_VIEW_KEY));
  } catch {
    return parseSerpView(null);
  }
}

/**
 * A selection made anywhere but Layers' own Shift and Cmd/Ctrl picks (a canvas click, a crumb, a plain row click,
 * even of the same layer) selects that one layer, so the layers picked with it are let go.
 */
const oneSelection = (p: Partial<State>): Partial<State> => ('selection' in p && !('layerSet' in p) ? { ...p, layerSet: null } : p);
/**
 * A slot picked for Insert to fill is let go by any selection (of an element, or of nothing), by another page,
 * component or layout on the canvas, and by a change to the project that takes away its placement or the slot.
 */
const slotFollows = (p: Partial<State>): Partial<State> => {
  const s = useStore.getState();
  const t = s.slotTarget;
  if (!t || 'slotTarget' in p) return p;
  const gone =
    'selection' in p ||
    ('pageId' in p && p.pageId !== s.pageId) ||
    ('definitionMode' in p && (p.definitionMode?.definitionId ?? null) !== (s.definitionMode?.definitionId ?? null)) ||
    ('templateMode' in p && (p.templateMode?.collectionId ?? null) !== (s.templateMode?.collectionId ?? null)) ||
    ('snapshot' in p && !slotTargetHolds(p.snapshot?.state, t));
  return gone ? { ...p, slotTarget: null } : p;
};
/** Opening a page, or editing a component everywhere, closes a collection's layout: the canvas shows one thing. */
const oneView = (p: Partial<State>): Partial<State> => {
  const s = useStore.getState();
  if ('templateMode' in p || !s.templateMode) return p;
  if (!(('pageId' in p && p.pageId !== s.pageId) || p.definitionMode)) return p;
  // What was selected in the layout goes with it: nothing is ever acted on that the canvas no longer shows.
  const selection = 'selection' in p ? p.selection : s.selection;
  return {
    ...p,
    templateMode: null,
    ...(selection?.owner.kind === 'template' || selection?.owner.kind === 'archive' ? { selection: null } : {})
  };
};

const live = create<State>((set) => ({
  screen: 'welcome',
  openingProject: null,
  damagedProject: null,
  repairedOpen: null,
  wordpressImport: null,
  platformStart: null,
  removedRecent: null,
  openingSince: null,
  openingPage: false,
  keptPageShown: false,
  packs: { ready: false, refused: [], userDir: '', devDirs: [] },
  snapshot: null,
  viewAs: null,
  runtime: { state: 'idle' },
  settings: null,
  settingsSaving: 0,
  aiTurnedOff: 0,
  providers: [],
  pageId: null,
  pageReveal: null,
  indexReveal: null,
  openingIndex: null,
  post: null,
  contentCollection: null,
  contentIndex: false,
  contentAdding: 0,
  postView: 'write',
  postPreviewAt: null,
  sitePreviewAt: null,
  postReveal: null,
  postOpening: null,
  contentReturn: null,
  contentRequest: null,
  toolRequest: null,
  newEntry: null,
  entryListShown: null,
  entryTableShown: null,
  seoSubject: null,
  seoFilter: null,
  selection: null,
  layerSet: null,
  slotTarget: null,
  pagePlaces: {},
  previewReturn: null,
  componentsPicked: null,
  componentsStudio: null,
  componentPreview: null,
  assetsExpanded: null,
  designVariations: null,
  designVariationsKept: null,
  conversationsEdited: 0,
  canvasConversations: null,
  chatSwitchBlocked: null,
  chatVariations: null,
  viewport: 1280,
  previewScheme: 'system',
  previewReducedMotion: false,
  columnGridShown: false,
  compareSizes: false,
  canvasAt: null,
  columnGridOpen: false,
  columnGridSite: null,
  columnGrid: savedColumnGrid(),
  canvasReducedMotion: false,
  zoom: 'fit',
  fitScale: null,
  mode: 'edit',
  leftTab: 'pages',
  workspace: null,
  siteSettingsGroup: 'details',
  layersView: 'layers',
  rightTab: 'inspect',
  frameReady: false,
  frameStudio: false,
  drafting: 0,
  refusedDrafts: 0,
  refusedNote: undefined,
  checkRefusal: undefined,
  checkRefusalShown: false,
  keptHandoff: 0,
  leaving: false,
  siteHeld: [],
  conversationsOpening: [],
  previewIssue: null,
  dockOpen: true,
  dockAwaitsPick: false,
  aiOpen: false,
  focusWriting: null,
  dockSteppedAside: false,
  previewPanels: null,
  leftWidth: PANEL_DEFAULTS.left,
  rightWidth: PANEL_DEFAULTS.right,
  styleScope: 'base',
  styleState: null,
  styleStatePart: null,
  styleFocus: null,
  framedPart: null,
  stylePart: null,
  revealedItem: null,
  typedText: null,
  showSelection: 0,
  showMoved: null,
  showChange: null,
  libraryVersion: 0,
  pendingSave: 0,
  modal: null,
  toasts: [],
  historyRetired: 0,
  guestNotesRetired: 0,
  live: { phase: 'idle', lastError: null },
  liveClock: null,
  liveNotice: { id: 0, text: '' },
  livePresence: null,
  elementLock: null,
  shareOpen: false,
  shareStartFailure: null,
  hostingRun: null,
  destinationRun: null,
  sourceSyncing: null,
  sourceSyncCooldowns: {},
  postRead: null,
  publishOpen: false,
  publishAskedAgain: 0,
  writerPrimary: false,
  assetPrimary: false,
  notes: null,
  notesOpen: false,
  notesFocusRequest: null,
  remote: { phase: 'idle', ended: null },
  remotePresence: null,
  remoteAi: null,
  remoteAiDraft: null,
  remoteReload: { seq: 0, revision: null },
  hostThemes: null,
  hostThemeInstall: null,
  joinOpen: false,
  themesOpen: false,
  themesOpener: null,
  themesDesign: null,
  themesAfter: null,
  savedRetired: 0,
  definitionMode: null,
  templateMode: null,
  variantStyle: null,
  conversation: null,
  aiRuns: {},
  aiRunEnds: {},
  runStatus: null,
  activeRunId: null,
  runMode: null,
  runConversationId: null,
  runSaveable: false,
  runCapturing: false,
  chatDrafts: {},
  chatImages: {},
  chatTextFiles: {},
  chatScreenshots: {},
  regionCapture: null,
  canvasRecording: null,
  commentPins: NO_COMMENT_PINS,
  commentMode: null,
  openPin: null,
  pinCrops: {},
  chatCopiedComponent: {},
  chatAnswer: { key: '', text: '' },
  chatAnswersAside: {},
  chatRequest: null,
  chatQueue: {},
  chatUnread: {},
  chatContextEnabled: { page: true, scope: 'selection' },
  chatTargetSite: null,
  chatSiteGrants: {},
  chatSetAside: {},
  chatModels: {},
  chatMode: 'edit',
  chatFocus: null,
  chatCommand: null,
  chatCodeAdd: null,
  chatCodeFocus: null,
  chatReveal: null,
  keptSamples: [],
  keptPublicUrl: null,
  keptSampleContent: [],
  altReviews: [],
  sampleKeep: null,
  healthRuleReceipt: null,
  sampleReview: null,
  firstSteps: null,
  personalize: null,
  inspectorFocus: null,
  heldEdits: [],
  unsentTexts: [],
  canvasDrafts: [],
  canvasRestore: null,
  aiOutcome: null,
  assetSort: savedAssetSort(),
  serpView: savedSerpView(),
  styleCopy: null,
  renameOffer: null,
  copyNote: null,
  setState: (p) => set(slotFollows(oneSelection(p)))
}));

/**
 * What the canvas draws over the page from moment to moment: what the pointer is over, and where the page's outlines
 * are. Kept apart from the editor's store, which runs the selector of every component reading it on each change: the
 * page reports where its outlines are every frame while it scrolls, and the pointer reaches another element many times
 * a second, so only what reads these hears of them (#969).
 */
export interface OverlayState {
  /** What the pointer is over on the page, or a Layers row is. */
  hover: ElementRef | null;
  /** `revealed`: the list item open in the inspector, outlined on the page (see revealedItem). `headers`: the shared
   *  header, which the canvas's Add buttons keep off. `front`: the selection is drawn in front of that header. `nearby`:
   *  text and pictures above and below the hovered element, which its name keeps off (#4940). `within`: its own text and
   *  pictures near the top and foot of what shows of it, which the name a tall container carries inside keeps off.
   *  `selNearby` and `selWithin`: the same for the first selected box, text alone, which the grip on its outline and the
   *  outline of a thin design root keep off. */
  rects: {
    selected: Rect[];
    hovered: Rect[];
    revealed: Rect[];
    headers: Rect[];
    nearby?: Rect[];
    within?: Rect[];
    selNearby?: Rect[];
    selWithin?: Rect[];
    front?: boolean;
  };
  /** What else the page measures with its outlines, each kept only when it changes (the page reports every frame while
   *  it scrolls): the selected element's padding, border, margin and layout, for its spacing handles; the boxes of the
   *  selected placement's empty slots, for their Add buttons (#657); each of the others' marks in a live session, by key
   *  (#768), and the part whose picture is framed (framedKey); and where an empty page keeps room for its first step. */
  spacing: FrameSpacing | null;
  slots: SlotBox[];
  marks: Record<string, Rect>;
  empty: FrameEmptyArea | null;
  /** Every box of the selected code placement's part its Style edits (the store's `stylePart`, #4179), under the key
   *  of what it was measured for (stylePartKey), so a report for an earlier selection or part is never drawn. */
  stylePart: { key: string; boxes: Rect[] } | null;
  /** The parts the selected code placement's split handles name (shared/part-variables.ts), as the page measured them
   *  for the selection it names (`key`, the selection as the page names it), for their dividers. */
  handleParts: { key: string; parts: Record<string, FrameHandlePart> } | null;
  /** How wide the nearest query container around the selection is on the page (`width` null: there is none), with the
   *  selection it was measured for (queryKey): whether the Style section's container widths reach it here (#4139). */
  queryWidth: { key: string; width: number | null } | null;
  /** The place a drag over Layers points at (#4655), drawn on the page while it does: see TreeDrop. */
  treeDrop: TreeDrop | null;
}

/**
 * A place in a tree that a drag over Layers points at (#4655): the list (its owner, its holder, null for the top level,
 * and the slot) and the layer it goes before (null: the list's end). `skip`: the layers a move takes out of the list,
 * which leave their place. `own`: the CSS order of what lands there (null: not known). `refused`: the place won't take
 * it, so only its list is outlined, as refused.
 */
export interface TreeDrop {
  owner: OwnerRef;
  parentId: string | null;
  slot?: string;
  before: string | null;
  skip?: string[];
  own?: number | null;
  refused?: boolean;
}
/** Whether two tree drops name the same place, drawn the same way. */
export const sameTreeDrop = (a: TreeDrop | null, b: TreeDrop | null): boolean => JSON.stringify(a) === JSON.stringify(b);
/** What the page measures besides its outlines, as it is before the page says anything. */
export const NO_MEASURES: Pick<OverlayState, 'spacing' | 'slots' | 'marks' | 'empty' | 'stylePart' | 'handleParts' | 'queryWidth'> = {
  spacing: null,
  slots: [],
  marks: {},
  empty: null,
  stylePart: null,
  handleParts: null,
  queryWidth: null
};
/** What the page measures a styled part's boxes for: the selection as the page names it, and the part. */
export const stylePartKey = (selected: unknown, part: string) => JSON.stringify([selected ?? null, part]);
/** What a measure of the selection is kept under: the element and the part of it, which `refKey` leaves out. */
export const queryKey = (ref: ElementRef) => `${refKey(ref)}|${ref.partId ?? ''}`;
const overlay = create<OverlayState>(() => ({
  hover: null,
  rects: { selected: [], hovered: [], revealed: [], headers: [] },
  treeDrop: null,
  ...NO_MEASURES
}));
export const getOverlay = overlay.getState;
export const setOverlay = (p: Partial<OverlayState>) => overlay.setState(p);
/** The shape of the selection's first box on the canvas (its width over its height), or null with none to measure: what
 *  the Inspector reads of it, which a scroll leaves as it is. */
export const selectedRatio = (s: OverlayState): number | null => {
  const box = s.rects.selected[0];
  return box && box.width > 0 && box.height > 0 ? box.width / box.height : null;
};

/**
 * What the page is asked to measure for `framedPart`, among the tracked marks: a key of its own, which no live mark's
 * is. It names the part too, which `refKey` leaves out, since two parts of a code placement can share a node.
 */
export const framedKey = (ref: ElementRef) => `framed:${refKey(ref)}|${ref.partId ?? ''}`;
/** The shape of the box the page last measured under `key` (see framedKey), as `selectedRatio` is the selection's. */
export const framedRatio = (s: OverlayState, key: string): number | null => {
  const box = Object.hasOwn(s.marks, key) ? s.marks[key] : undefined;
  return box && box.width > 0 && box.height > 0 ? box.width / box.height : null;
};

/** A view of the overlay's state, as a hidden panel holds it. */
export type OverlayView = Pick<StoreApi<OverlayState>, 'getState' | 'getInitialState' | 'subscribe'>;
/** The overlay's own view, for what reads it outside a component's hook (the performance harness's panel probes). */
export const overlayView: OverlayView = overlay;
/** What the editor's components read the store through: the store itself, or a hidden panel's view of it (with its
 *  view of the overlay's state). */
export type StoreView = Pick<StoreApi<State>, 'getState' | 'getInitialState' | 'subscribe'> & { overlay?: OverlayView };
/**
 * The view of the store for the components inside it, when that is not the store itself: a panel that can be hidden
 * gives its contents one that holds still while it is (lib/hideable.tsx).
 */
export const StoreViewContext = createContext<StoreView | null>(null);

/** The part of the state `selector` picks, re-rendering when it changes, as the component's view of the store has it. */
function useStoreView<T>(selector: (s: State) => T): T {
  return useStoreOf(useContext(StoreViewContext) ?? live, perfOn ? perfSelector(selector) : selector);
}
/** The part of the overlay's state `selector` picks (OverlayState), re-rendering when it changes, as the component's
 *  view of the store has it: a hidden panel's holds still. */
export function useOverlay<T>(selector: (s: OverlayState) => T): T {
  return useStoreOf(useContext(StoreViewContext)?.overlay ?? overlay, perfOn ? perfSelector(selector) : selector);
}
// Each change of the editor's state, for the performance harness (scripts/perf/README.md, the `canvas` scenario).
if (perfOn)
  for (const store of [live, overlay] as Array<Pick<StoreApi<unknown>, 'subscribe'>>) store.subscribe(() => perfCount('store.updates'));

/**
 * The editor's store. As a hook, it is read through the view of the panel the component is in (StoreViewContext);
 * `getState`, `setState` and `subscribe` are always the store's own, so what code does outside rendering sees every
 * change at once, in a hidden panel too.
 */
export const useStore = Object.assign(useStoreView, {
  getState: live.getState,
  // A write straight to the store keeps the workspace in step with the sidebar's list as setState does.
  setState: ((partial, replace) =>
    live.setState(
      typeof partial === 'function' ? (st: State) => withWorkspace(partial(st)) : withWorkspace(partial),
      replace as false
    )) as typeof live.setState,
  subscribe: live.subscribe,
  getInitialState: live.getInitialState
});

/** Changes how search results are previewed everywhere at once, and remembers it where storage allows. */
export function setSerpView(change: Partial<SerpView>) {
  const serpView = { ...useStore.getState().serpView, ...change };
  useStore.setState({ serpView });
  try {
    globalThis.localStorage?.setItem(SERP_VIEW_KEY, JSON.stringify(serpView));
  } catch {
    // Not remembered: the choice still holds until the editor closes.
  }
}

/** Changes how the canvas's column grid is drawn, and remembers it where storage allows. */
export function setColumnGrid(change: Partial<ColumnGridSettings>) {
  const columnGrid = parseColumnGridSettings({ ...useStore.getState().columnGrid, ...change });
  useStore.setState({ columnGrid });
  try {
    globalThis.localStorage?.setItem(COLUMN_GRID_KEY, JSON.stringify(columnGrid));
  } catch {
    // Not remembered: the grid still draws this way until the editor closes.
  }
}

/** Lists images in this order everywhere at once, and remembers it where storage allows. */
export function setAssetSort(sort: AssetSort) {
  useStore.setState({ assetSort: sort });
  try {
    globalThis.localStorage?.setItem(ASSET_SORT_KEY, sort);
  } catch {
    // Not remembered: the order still holds until the editor closes.
  }
}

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
  /** Which of the field's controls to land on, when not its first: an image's description, or rich text's words. */
  control?: 'alt' | 'text' | 'replace';
  /** The field's label, to say it has gone. */
  label: string;
}

let focusSeq = 0;
/** A new request to focus a content field (see InspectorFocus), numbered apart from every earlier one. */
export const inspectorFocusRequest = (f: Omit<InspectorFocus, 'seq' | 'at'>): InspectorFocus => ({ ...f, seq: ++focusSeq, at: Date.now() });

/** The status of a request that may change the site; a read-only question is not one. */
export const editRunStatus = (s: Pick<State, 'runStatus' | 'runMode'>) => (s.runMode === 'ask' ? null : s.runStatus);

/** A request as the thread it runs in shows it. */
export interface ShownRun {
  runId: string;
  status: RunStatus;
  mode: ChatMode;
  /** While it waits its turn (`queued`, #5169): its place in line. */
  position?: number;
}

/**
 * The request filed in the conversation on screen, going or waiting its turn (#5169); null while there is none there.
 * A request in another thread is shown (and stopped, and answered) there. Whether a request holds the app is
 * `runStatus`, whichever thread it is in: the one shown here may be a question beside it, or one still waiting.
 */
export const shownRun = (
  s: Pick<State, 'conversation' | 'runStatus' | 'activeRunId' | 'runMode' | 'runConversationId'> & Partial<Pick<State, 'aiRuns'>>
): ShownRun | null => {
  if (!s.conversation) return null;
  const id = s.conversation.id;
  if (s.runStatus && s.activeRunId && s.runConversationId === id)
    return { runId: s.activeRunId, status: s.runStatus, mode: s.runMode ?? 'edit' };
  // Each conversation takes one request at a time: the one filed here, when it is not the one holding the app.
  const run = Object.values(s.aiRuns ?? {}).find((r) => r.conversationId === id && r.runId !== s.activeRunId);
  return run ? { runId: run.runId, status: run.status, mode: run.mode, ...(run.position ? { position: run.position } : {}) } : null;
};

/**
 * The question the AI waits on is on screen: the dock shows the Chat tab, on the thread that asked. The canvas's notice
 * ("The AI has a question for you", Answer in chat) then has nothing to point at, and leaves.
 */
export const questionShownInChat = (
  s: Pick<State, 'conversation' | 'runStatus' | 'activeRunId' | 'runMode' | 'runConversationId' | 'aiOpen'>
): boolean =>
  // The status can arrive before the question's message does: until the card exists, the notice stays.
  s.runStatus === 'awaiting-input' &&
  s.aiOpen &&
  shownRun(s) !== null &&
  waitingQuestion(s.conversation, s.activeRunId, s.runStatus) !== null;

/** What the Inspector shows its fields for, as it keys them: the selection in the component edited, or with nothing
 *  selected the page, the component or the layout; or none, a theme component previewed over the canvas. */
const inspectorShows = (
  v: Pick<State, 'selection' | 'pageId' | 'definitionMode' | 'templateMode' | 'componentPreview' | 'leftTab' | 'snapshot'>
) => {
  // A theme component shown over the canvas from the Components tab (#5236): the Inspector shows it, read-only, in place
  // of the fields of what is under it (lib/component-open's componentPreviewShown).
  if (v.componentPreview && v.leftTab === 'components' && v.componentPreview.opening === v.snapshot?.workspaceKey) return 'preview';
  const def = v.definitionMode?.definitionId ?? null;
  return JSON.stringify(v.selection ? [v.selection, def] : [null, v.pageId, def, v.templateMode?.collectionId ?? null]);
};

/**
 * Before the Inspector shows its fields for something else, the draft field being typed in there is left, so what it
 * holds is saved (or refused, and offered to copy) for the element it was typed for, with the editor still as it was
 * typed in (#896). Other controls keep their own way of going (a choice's label is offered to copy).
 * Most ways of selecting move focus first (a Layers row, a button), but a pick on the canvas takes none, and a field
 * removed while it has focus never hears its blur. A change to the project that takes the field's element away (an
 * Undo, the AI, the files changing on disk) is left to the field itself as it goes.
 */
function leaveInspectorField(p: Partial<State>) {
  if (
    'snapshot' in p ||
    !('selection' in p || 'pageId' in p || 'definitionMode' in p || 'templateMode' in p || 'componentPreview' in p || 'leftTab' in p)
  )
    return;
  const s = useStore.getState();
  if (inspectorShows({ ...s, ...p }) === inspectorShows(s) || typeof document === 'undefined') return;
  leaveField(document.getElementById('dock-panel-inspect'), '[data-draft-field]');
}

/**
 * The open entry's details in the Inspector, beside the writer (#5309): whose they are while they show, else null.
 * Focus writing puts them out of sight with the rest of the side panels.
 */
const postDetailsShown = (s: State): string | null =>
  activeWorkspace(s) === 'write' && s.dockOpen && s.rightTab === 'inspect' && !s.focusWriting && s.post
    ? `${s.post.collectionId}:${s.post.entryId}`
    : null;

/**
 * The same for the writer's details in the Inspector (#5309): before they go out of sight (the dock put away by its
 * shortcut, another view, focus writing) or are another entry's, the draft field typed in is left, so what it holds is
 * saved for the entry it was typed for while it can still hear its blur.
 */
function leavePostDetailsField(p: Partial<State>) {
  if (
    typeof document === 'undefined' ||
    !(
      'dockOpen' in p ||
      'rightTab' in p ||
      'post' in p ||
      'postView' in p ||
      'workspace' in p ||
      'mode' in p ||
      'leftTab' in p ||
      'focusWriting' in p
    )
  )
    return;
  const s = useStore.getState();
  const was = postDetailsShown(s);
  if (!was || postDetailsShown({ ...s, ...p }) === was) return;
  const host = postInspectorHost();
  const typing = !!host && host.contains(document.activeElement);
  leaveField(host, '[data-draft-field]');
  // The dock put away around the field: focus goes to its rail button, as it does for any control in it, which the
  // editor's own handoff no longer sees once the field has been left. Not when it steps aside for a workspace, which
  // takes focus itself.
  if (typing && p.dockOpen === false && !p.aiOpen && !p.dockSteppedAside && document.activeElement === document.body)
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.querySelector<HTMLElement>('.rail-right [data-rail="inspect"]')?.focus();
    });
}

export const getState = () => useStore.getState();

/**
 * Once the theme catalogue has arrived and is registered, an empty one too (#5060): what opening a project, or showing
 * one, needs. Never, when it failed: the page shows why instead (main.tsx), and nothing is opened.
 */
export function whenThemesReady(): Promise<void> {
  if (getState().packs.ready) return Promise.resolve();
  return new Promise((resolve) => {
    const off = useStore.subscribe((s) => {
      if (!s.packs.ready) return;
      off();
      resolve();
    });
  });
}

/** Send an edit to the main process; while timing marks are on, the moment it leaves is marked (src/shared/perf.ts). */
/** Send an edit; `typed` is what the author typed for it, when it was typed (see sendTyped). */
function sendEdit(
  batch: Parameters<BuilderApi['project']['apply']>[0],
  opts: Parameters<BuilderApi['project']['apply']>[1],
  typed?: string | null,
  picksBefore?: number
): ReturnType<BuilderApi['project']['apply']> {
  // Made while main opens another conversation (#5403): on the design shown, which the site may no longer have.
  const snap = getState().snapshot;
  if (switchingIn(opts?.opening ?? snap?.workspaceKey))
    return Promise.resolve({
      ok: false,
      revision: snap?.revision ?? 0,
      error: { code: 'CANCELLED', message: SWITCHING, recoverable: true }
    });
  // A colour picked before this edit was made reaches the project before it (lib/pick-gate). Only those: an edit sent
  // in turn after others (a typed one) leaves a step held since for its own lane to send.
  sendPicksAhead(picksBefore);
  if (perfOn) perfMark('edit.requested', { operations: batch.operations.length, revision: getState().snapshot?.revision ?? null });
  return sendTyped(typed, () => api.project.apply(batch, opts));
}
/**
 * The workspace a write asks for (#2886), from the sidebar list it names before any panel gives way: the SEO or Posts
 * list enters its workspace, another list leaves it, and a hidden sidebar (null) keeps the one held. A write that names
 * its workspace says so itself.
 */
function withWorkspace<T extends Partial<State>>(p: T): T {
  if ('workspace' in p || !('leftTab' in p) || !p.leftTab) return p;
  return { ...p, workspace: workspaceFor(p.leftTab) };
}

/** The list showing the held workspace's own, else Pages: what showing the sidebar again opens on. */
export const sidebarList = (s: Pick<State, 'workspace'>): LeftTab => s.workspace ?? 'pages';

/**
 * Shows or hides the sidebar. Inside a workspace, it shows that workspace's own list, and the workspace stays. In focus
 * writing mode the sidebar is out of sight, so it shows (and the mode ends).
 */
export function toggleSidebar() {
  const s = getState();
  // Put away for a collection's Table view (#5308): asked for, it shows beside the table.
  if (entryTableTakesSidebar(s) && !focusWritingShown(s)) return setState(sidebarBesideTable);
  setState({ leftTab: s.leftTab && !focusWritingShown(s) ? null : (s.leftTab ?? sidebarList(s)) });
}

/** Shows or hides the right panel; in focus writing mode it is out of sight, so it shows (and the mode ends). */
export function toggleRightPanel() {
  const s = getState();
  setState({ dockOpen: focusWritingShown(s) || !s.dockOpen });
}

/** Enters focus writing mode for the article the writer shows, or leaves it (#3028). Returns whether it is on now. */
export function toggleFocusWriting(): boolean {
  const s = getState();
  if (focusWritingShown(s)) {
    setState({ focusWriting: null });
    return false;
  }
  const target = focusWritingTarget(s);
  setState({ focusWriting: target });
  return !!target;
}

/**
 * The right side holds one panel at a time (#3008), at every window width: the AI column or the dock (the Inspector or
 * Site styles). The one brought forward takes the other's place, and the one put away stays away until it is asked for
 * again. Hiding either brings nothing back. Pure, for the tests.
 */
export function oneRightPanel(before: Pick<State, 'aiOpen' | 'dockOpen'>, p: Partial<State>): Partial<State> {
  if (p.aiOpen === true) return p.dockOpen === false || (!('dockOpen' in p) && !before.dockOpen) ? p : { ...p, dockOpen: false };
  if (p.dockOpen === true) return p.aiOpen === false || (!('aiOpen' in p) && !before.aiOpen) ? p : { ...p, aiOpen: false };
  return p;
}

/** Whether the dock steps aside for the workspace (lib/workspace dockStepsAsideFor): the SEO view or Site settings. */
const dockGoesAside = (s: Pick<State, 'workspace' | 'postView' | 'mode' | 'post'>): boolean => dockStepsAsideFor(activeWorkspace(s));

type DockAsideState = Pick<
  State,
  'workspace' | 'postView' | 'mode' | 'post' | 'leftTab' | 'assetsExpanded' | 'snapshot' | 'dockOpen' | 'dockSteppedAside' | 'aiOpen'
>;

/**
 * The dock steps aside for the SEO view and Site settings (#2899), and for Assets widened over the canvas (#5228):
 * they have nothing for it to inspect, and their tables and fields (the images) get its width. Entering one puts a showing dock away and remembers it; leaving gives it back, on
 * the tab it showed, unless the AI column holds the right side by then (#3008): the right side's one panel is not taken
 * from it. The author showing or hiding the dock inside them (its toggle, its shortcut) is a choice kept on leaving, and
 * so is one made on the way out. A move the window's room makes (`layout`) is no choice. In a one-panel window a list
 * asked for on leaving keeps its room, and the dock is not owed any more: nothing comes back as the window grows (#3008).
 * A project opening (`fresh`) starts from its own dock, whatever the last one held.
 * Pure, for the tests: `compact` is whether the window holds one side panel.
 */
export function dockStepsAside(
  before: DockAsideState,
  p: Partial<State>,
  o: { fresh: boolean; layout: boolean; compact: boolean }
): Partial<State> {
  // Most updates touch neither what the workspace is, Assets widened, nor the dock.
  if (
    !o.fresh &&
    !(
      'workspace' in p ||
      'postView' in p ||
      'mode' in p ||
      'post' in p ||
      'dockOpen' in p ||
      'assetsExpanded' in p ||
      'leftTab' in p ||
      'snapshot' in p
    )
  )
    return p;
  const at = <K extends keyof DockAsideState>(k: K): DockAsideState[K] => (k in p ? (p as DockAsideState)[k] : before[k]);
  const after = {
    workspace: at('workspace'),
    postView: at('postView'),
    mode: at('mode'),
    post: at('post'),
    leftTab: at('leftTab'),
    assetsExpanded: at('assetsExpanded'),
    snapshot: at('snapshot'),
    dockOpen: at('dockOpen'),
    aiOpen: at('aiOpen')
  };
  const was = !o.fresh && (dockGoesAside(before) || assetsExpandedShown(before));
  const now = dockGoesAside(after) || assetsExpandedShown(after);
  const asked = 'dockOpen' in p && !o.fresh && !o.layout;
  const aside = !o.fresh && before.dockSteppedAside;
  if (!was && now) {
    if (asked) return { ...p, dockSteppedAside: false };
    // Still owed from a workspace left in a one-panel window (below): it stays owed.
    if (!after.dockOpen) return aside ? p : { ...p, dockSteppedAside: false };
    return { ...p, dockOpen: false, dockSteppedAside: true };
  }
  // Shown, by the author or the window, it is there now: nothing is left to give back. Hidden by the author, it is theirs.
  const shown = aside && (asked || p.dockOpen === true) ? { ...p, dockSteppedAside: false } : p;
  if (!was) return o.fresh ? { ...p, dockSteppedAside: false } : shown;
  if (now) return shown;
  if (!aside) return p;
  if (asked) return { ...p, dockSteppedAside: false };
  // A list asked for on the way out keeps the one panel's room in a one-panel window, and the panel is owed no more. A way
  // out that asks for no list (Preview in site, the open list's own rail button) gives the panel back now, and the
  // window's one slot with it. The AI column opened meanwhile keeps the right side. Assets put back in the sidebar keeps
  // the one panel's room too (an image's details open there), so the panel is owed no more.
  const assetsStay = !dockGoesAside(before) && !!after.leftTab;
  if ((o.compact && (p.leftTab || assetsStay)) || after.aiOpen) return { ...p, dockSteppedAside: false };
  return { ...p, dockSteppedAside: false, dockOpen: true };
}

/** Set while the editor moves the panels to fit the window (layoutChange): those moves are not the author's choices. */
let layoutDriven = false;
/** Whether the update being applied is the window's room moving the panels (layoutChange), not the author. */
export const layoutDrivenNow = (): boolean => layoutDriven;
/** A panel change the window's room made, not the author: the AI column it hides or shows is not saved as their choice. */
export function layoutChange(p: Partial<State>) {
  const outer = layoutDriven;
  layoutDriven = true;
  try {
    setState(p);
  } finally {
    layoutDriven = outer;
  }
}

/** Whether the update being applied asked for the AI column itself, rather than moving it to make room (aiOpenAsked). */
let aiAsked = false;
/**
 * Read by a subscriber while an update is applied: whether that update named `aiOpen` itself, so a choice of the author's
 * is kept with the project and the AI column given way for another panel is not (#2895).
 */
export const aiOpenAsked = (): boolean => aiAsked;

/** Whether the update being applied named `leftTab` itself (leftTabAsked). */
let leftAsked = false;
/**
 * Read by a subscriber while an update is applied: whether that update asked for the sidebar itself. The panels site
 * Preview gives back as it ends (#4051) are no choice of the author's, and are not saved as one.
 */
export const leftTabAsked = (): boolean => leftAsked;

export const setState = (p: Partial<State>) => {
  const before = getState();
  // Kept for this update's subscribers, and given back to an outer update once a subscriber's own update is done.
  const outerAsked = aiAsked;
  aiAsked = 'aiOpen' in p;
  const outerLeftAsked = leftAsked;
  leftAsked = 'leftTab' in p;
  // The panels the caller named itself: what the store adds below (the dock given back, room made) is no choice (#4051).
  const named = { left: 'leftTab' in p, right: 'dockOpen' in p || 'aiOpen' in p };
  // The right panel waiting for a pick (#3765) waits no more once anything shows or hides the right side.
  if (before.dockAwaitsPick && !('dockAwaitsPick' in p) && ('dockOpen' in p || 'aiOpen' in p)) p = { ...p, dockAwaitsPick: false };
  // A panel the author asks for while focus writing mode hides them all ends the mode, so it shows (#3028). Not a move
  // the window's room makes, nor a write that says what becomes of the mode itself.
  if (before.focusWriting && !('focusWriting' in p) && !layoutDriven && asksForPanel(p)) p = { ...p, focusWriting: null };
  p = withWorkspace(p);
  // A different view cancels a listing still waiting for its route. A project refresh repeats the editing page's ID
  // while publishing a new listing. Only a real change (or an explicit choice in choosePage) cancels the visit.
  if (
    before.openingIndex &&
    !('openingIndex' in p) &&
    ('screen' in p ||
      ('pageId' in p && p.pageId !== before.pageId) ||
      p.mode === 'edit' ||
      p.workspace ||
      p.templateMode ||
      p.definitionMode)
  )
    p = { ...p, openingIndex: null };
  // Content left: the way back to where a jump to it began, and what that jump asked of its list, go with it (#3018).
  if ('workspace' in p && p.workspace !== 'posts' && (before.contentReturn || before.contentRequest) && !('contentReturn' in p))
    p = { ...p, contentReturn: null, contentRequest: null };
  // Settled before the dock is, so a page or mode change that puts Assets back gives the dock back with it (#5228).
  p = assetsLetGo(before, p);
  const win = typeof window !== 'undefined';
  p = dockStepsAside(before, p, { fresh: 'screen' in p, layout: layoutDriven, compact: win && compactSidePanels(window.innerWidth) });
  p = previewPutsPanelsAway(before, p, {
    fresh: 'screen' in p,
    layout: layoutDriven,
    compact: win && compactSidePanels(window.innerWidth),
    named
  });
  const one = oneRightPanel(before, p);
  // The AI column put away for the dock is the author's choice too (#3008): the project opens on the dock next time.
  if (one.aiOpen === false && !('aiOpen' in p) && !('screen' in p)) aiAsked = true;
  p = one;
  if (!p.screen && (p.leftTab || p.dockOpen || p.aiOpen) && typeof window !== 'undefined' && compactSidePanels(window.innerWidth)) {
    // The dock and the AI column are both on the right: whichever shows is the one panel there.
    const right = (p.dockOpen ?? before.dockOpen) || (p.aiOpen ?? before.aiOpen);
    if ((p.leftTab === undefined ? before.leftTab : p.leftTab) && right) {
      // Bringing a panel forward in a compact window gives it the other panel's room. Nothing gives the right side's back
      // (#3008), so the AI column put away for the sidebar is the author's choice, as hiding it would be.
      if (p.dockOpen || p.aiOpen) p = { ...p, leftTab: null };
      else {
        if ((p.aiOpen ?? before.aiOpen) && !layoutDriven) aiAsked = true;
        p = { ...p, dockOpen: false, aiOpen: false };
      }
    }
  }

  // The panel showing as the SEO view or Site settings opens is where leaving it goes back to: the list of a workspace
  // whose list was hidden, Pages for a hidden sidebar, or a project just opened with the view showing.
  if ((p.workspace === 'seo' || p.workspace === 'site') && (before.workspace !== p.workspace || 'screen' in p))
    rememberPanelBefore(p.workspace, 'screen' in p ? 'pages' : ((chosenLeftTab(before) as LeftTab | null) ?? before.workspace ?? 'pages'));
  // A theme component shown from the Components tab goes as the tab closes or the project changes (#3470).
  if (
    before.componentPreview &&
    !('componentPreview' in p) &&
    previewLetGo(
      before.componentPreview,
      'leftTab' in p ? p.leftTab : before.leftTab,
      'snapshot' in p ? p.snapshot?.workspaceKey : before.snapshot?.workspaceKey
    )
  )
    p = { ...p, componentPreview: null };
  // Again, for a sidebar the window's room closed above: the right side it went for keeps the dock's slot, so the dock
  // stepped aside for Assets is owed no more.
  const late = assetsLetGo(before, p);
  if (late !== p) p = assetsExpandedShown(before) && !dockGoesAside({ ...before, ...late }) ? { ...late, dockSteppedAside: false } : late;
  // Design Variations goes as the project changes, as the chat moves to a conversation of another family, and as a
  // workspace, Assets widened or a theme component opened takes the centre (#5175). So it does as the canvas under it
  // changes view (#5404): Edit or Preview, a component opened (in Component Studio too) or a collection's layout, or the
  // design locked or unlocked, so the view asked for shows. Another page shown it follows instead (DesignVariations).
  if (before.designVariations && !('designVariations' in p)) {
    const after = { ...before, ...p };
    if (
      // A layout left for another page or a component (oneView, below) is a view of its own left too.
      !sameCanvasView(before, { ...after, ...oneView(p) }) ||
      (!!after.componentPreview && after.componentPreview !== before.componentPreview) ||
      after.snapshot?.workspaceKey !== before.designVariations.opening ||
      !after.conversation ||
      familyOf(after.conversation) !== before.designVariations.family ||
      canvasCovered(activeWorkspace(after)) ||
      assetsExpandedShown(after)
    )
      p = { ...p, designVariations: null };
  }
  leaveInspectorField(p);
  leavePostDetailsField(p);
  // Asked of the caller's own update: the scope `scopeFollows` puts back by itself is no choice.
  const narrowed = p.chatContextEnabled?.scope === 'selection';
  try {
    useStore.setState(setAsideFollows(targetSiteFollows(slotFollows(oneSelection(scopeFollows(oneView(p))))), narrowed));
  } finally {
    aiAsked = outerAsked;
    leftAsked = outerLeftAsked;
  }
};

/** Whether a theme component shown from the Components tab is let go of: its tab is not the one open, or its project is not. */
export const previewLetGo = (preview: { opening: string }, leftTab: LeftTab | null | undefined, opening: string | undefined): boolean =>
  leftTab !== 'components' || opening !== preview.opening;

/**
 * Assets widened over the canvas goes back to the sidebar as its tab closes or the project changes (#4637), and as the
 * page shown or the editing mode changes, so the canvas the author asked for is not left out of sight under it. So it
 * does as a component or a collection's layout opens on the canvas, or the canvas leaves one (#5228): Component Studio,
 * a new component opened on its placement.
 */
function assetsLetGo(before: State, p: Partial<State>): Partial<State> {
  if (
    before.assetsExpanded &&
    !('assetsExpanded' in p) &&
    (('leftTab' in p ? p.leftTab : before.leftTab) !== 'assets' ||
      ('snapshot' in p ? p.snapshot?.workspaceKey : before.snapshot?.workspaceKey) !== before.assetsExpanded ||
      ('pageId' in p && p.pageId !== before.pageId) ||
      ('mode' in p && p.mode !== before.mode) ||
      ('definitionMode' in p && (p.definitionMode?.definitionId ?? null) !== (before.definitionMode?.definitionId ?? null)) ||
      ('templateMode' in p && (p.templateMode?.collectionId ?? null) !== (before.templateMode?.collectionId ?? null)))
  )
    return { ...p, assetsExpanded: null };
  return p;
}

/** Leave the SEO view for the canvas as it was, with the sidebar back on the panel it replaced. */
export function leaveSeoView() {
  if (getState().workspace !== 'seo') return;
  setState({ leftTab: panelAfterSeo() as State['leftTab'] });
}

/** Leave Site settings (#2894) for where it was opened from, as the SEO view is left: the canvas as it was, or the SEO view. */
export function leaveSiteSettings() {
  if (getState().workspace !== 'site') return;
  setState({ leftTab: panelAfter('site') as State['leftTab'] });
}

/** Leave Content (#4932) for the page, as choosing Pages does: what the writer holds stays in it, and saves. */
export function leaveContent() {
  if (getState().workspace !== 'posts') return;
  setState(viewChoice(getState(), 'pages'));
}

/** What is selected on the canvas, by identity: the element, or the layers selected together, whichever of them leads. */
export const canvasTarget = (selection: ElementRef, layerSet: LayerSet | null): string =>
  layerSet && layerSet.ids.length > 1
    ? [`${layerSet.owner.kind}:${layerSet.owner.id}`, ...[...layerSet.ids].sort()].join('|')
    : refKey(selection);

/**
 * A selection set aside by allowing the whole site (#2787) narrows again once the author chooses: another element or
 * set of layers selected, in whichever conversation, or `narrowed`, an update asking for the selection by name (the
 * composer's menu, Edit with AI about this, Edit and try again), which is about the conversation shown. Selecting
 * nothing, or the very same thing again (a preview left, a page come back to), chooses nothing new. An update that
 * says what is set aside keeps it.
 */
function setAsideFollows(p: Partial<State>, narrowed: boolean): Partial<State> {
  if ('chatSetAside' in p) return p;
  const s = useStore.getState();
  const entries = Object.entries(s.chatSetAside);
  if (!entries.length) return p;
  const selection = 'selection' in p ? p.selection : s.selection;
  const now =
    ('selection' in p || 'layerSet' in p) && selection
      ? canvasTarget(selection, ('layerSet' in p ? p.layerSet : s.layerSet) ?? null)
      : null;
  const shown = narrowed ? (p.conversation ?? s.conversation)?.id : undefined;
  const kept = entries.filter(([id, target]) => id !== shown && (now === null || target === now));
  return kept.length === entries.length ? p : { ...p, chatSetAside: Object.fromEntries(kept) };
}

/** The address chosen in Pages takes over immediately. The frame confirming that same address is still one visit. */
function previewMoved(s: State, p: Partial<State>): boolean {
  if (!('openingIndex' in p || 'sitePreviewAt' in p)) return false;
  const pending = 'openingIndex' in p ? p.openingIndex : s.openingIndex;
  const at = 'sitePreviewAt' in p ? p.sitePreviewAt : s.sitePreviewAt;
  return (pending?.route ?? at) !== (s.openingIndex?.route ?? s.sitePreviewAt);
}

/**
 * Whole site chosen with a post, layout or component design open (#1961) is let go as soon as the editor shows anything
 * else: another post or none, a preview gone on elsewhere, another SEO document, panel or editor mode, a layout or design opened or
 * left, another element. Coming back starts from the open one again. An update that says its own choice (Edit and try
 * again) keeps it.
 */
function targetSiteFollows(p: Partial<State>): Partial<State> {
  if ('chatTargetSite' in p) return p;
  const s = useStore.getState();
  if (s.chatTargetSite === null) return p;
  const post = (r: PostRef | null | undefined) => (r ? `${r.collectionId}/${r.entryId}` : null);
  const layout = (t: TemplateMode | null | undefined) => (t ? `${t.archive ? 'archive' : 'template'}:${t.collectionId}` : null);
  const sel = (r: ElementRef | null | undefined) => (r ? refKey(r) : null);
  const moved =
    // An update that sets the composer's own choice (Edit with AI about an element, say) names its own reach.
    'chatContextEnabled' in p ||
    previewMoved(s, p) ||
    ('post' in p && post(p.post) !== post(s.post)) ||
    // A preview that goes on from the post to another address, or the SEO view choosing another document.
    ('postPreviewAt' in p && s.postPreviewAt !== null && p.postPreviewAt !== s.postPreviewAt) ||
    ('seoSubject' in p && (p.seoSubject ? seoSubjectKey(p.seoSubject) : null) !== (s.seoSubject ? seoSubjectKey(s.seoSubject) : null)) ||
    // Another panel, or another workspace. Hiding or showing a held workspace's list shows nothing else.
    ('leftTab' in p &&
      p.leftTab !== s.leftTab &&
      !(s.workspace && ('workspace' in p ? p.workspace : s.workspace) === s.workspace && (p.leftTab === null || s.leftTab === null))) ||
    ('workspace' in p && p.workspace !== s.workspace) ||
    ('mode' in p && p.mode !== s.mode) ||
    ('templateMode' in p && layout(p.templateMode) !== layout(s.templateMode)) ||
    ('definitionMode' in p && (p.definitionMode?.definitionId ?? null) !== (s.definitionMode?.definitionId ?? null)) ||
    ('selection' in p && sel(p.selection) !== sel(s.selection));
  return moved ? { ...p, chatTargetSite: null } : p;
}

/**
 * What the next AI message may change starts again from the selected element (or, with none, the page) whenever what
 * the editor shows changes: another page, a component edited everywhere or not, another element, set of layers or none
 * (#3357: one layer picked alone from those selected with it is another target too), the SEO view
 * opened or left, or another document chosen there. A choice
 * made for one view never carries into the next. An update that says its own scope ("Edit and try again", Edit with AI
 * about this) keeps it.
 */
function scopeFollows(p: Partial<State>): Partial<State> {
  if (p.chatContextEnabled) return p;
  const s = useStore.getState();
  if (s.chatContextEnabled.scope === 'selection') return p;
  const subject = (x: SeoViewSubject | null | undefined) => (x ? seoSubjectKey(x) : null);
  const moved =
    ('pageId' in p && p.pageId !== s.pageId) ||
    previewMoved(s, p) ||
    // The SEO view's document is what a message is about while the view shows (#700): opening, leaving or changing it is
    // another view too. One it remembers while another panel shows (let go once deleted) is not.
    ('seoSubject' in p && subject(p.seoSubject) !== subject(s.seoSubject) && ('workspace' in p ? p.workspace : s.workspace) === 'seo') ||
    ('workspace' in p && (p.workspace === 'seo') !== (s.workspace === 'seo')) ||
    ('definitionMode' in p && (p.definitionMode?.definitionId ?? null) !== (s.definitionMode?.definitionId ?? null)) ||
    ('templateMode' in p && (p.templateMode?.collectionId ?? null) !== (s.templateMode?.collectionId ?? null)) ||
    selectsAnother(p, s);
  return moved ? { ...p, chatContextEnabled: { ...s.chatContextEnabled, scope: 'selection' } } : p;
}

/**
 * Whether an update selects another target than the one selected now, by identity (canvasTarget): another element or
 * none, or another set of layers selected together, as the update leaves them (a selection made anywhere but Layers' own
 * picks lets the layers selected with it go, oneSelection). One layer picked alone from those selected with it is
 * another target (#3357).
 */
function selectsAnother(p: Partial<State>, s: State): boolean {
  if (!('selection' in p || 'layerSet' in p)) return false;
  const target = (r: ElementRef | null | undefined, set: LayerSet | null | undefined) => (r ? canvasTarget(r, set ?? null) : null);
  return (
    target('selection' in p ? p.selection : s.selection, 'layerSet' in p ? p.layerSet : 'selection' in p ? null : s.layerSet) !==
    target(s.selection, s.layerSet)
  );
}

/** Picks a slot of a placed component as where Insert puts things: the selection, and any layers picked with it, go. */
export function selectSlot(target: SlotTarget) {
  setState({ slotTarget: target, selection: null, layerSet: null });
}

/** Selects one layer from Layers and scrolls the page to it, also when it is selected already and has scrolled away. */
export function showLayer(ref: ElementRef) {
  setState({ selection: ref, showSelection: getState().showSelection + 1 });
}

export type PreviewScheme = 'system' | 'light' | 'dark';

/** Save workspace state (open page, viewport, tabs) to the project that is open now. */
export function saveLocal(state: LocalWorkspaceState) {
  const key = getState().snapshot?.workspaceKey;
  if (key) void api.project.saveLocalState(state, key);
}

/**
 * Remember the starter's sample contact details the author keeps on purpose (or, with `keep` false, review again), for
 * this project: Project health and the Export dialog both leave them out (lib/sample-review).
 */
export function keepSamples(values: string[], keep: boolean) {
  const was = getState().keptSamples;
  const next = keep ? [...new Set([...was, ...values])] : was.filter((v) => !values.includes(v));
  setState({ keptSamples: next });
  saveLocal({ keptSamples: next });
}

/**
 * Remember that the author keeps this Public URL though the site is published at another address, or (null) ask about
 * it again, for this project (#2641).
 */
export function keepPublicUrl(kept: { url: string; live: string } | null) {
  setState({ keptPublicUrl: kept });
  saveLocal({ keptPublicUrl: kept });
}

/**
 * Keep the alt text check an image replacement left (lib/alt-review), for the opening it was made in: saved with the
 * project's workspace, it is offered again when the project reopens, until Done or every use is dealt with (#1864).
 */
export function keepAltReview(review: SavedAltReview, made: { workspaceKey: string; revision: number }) {
  const s = getState();
  if (s.snapshot?.workspaceKey !== made.workspaceKey) return;
  saveAltReviews([...s.altReviews.filter((r) => r.entryId !== review.entryId), { ...review, arrivesAt: made.revision }]);
}

/** Done with a replacement's alt text check: it is not offered again (see withoutAltReview). */
export function dropAltReview(entryId: string) {
  const s = getState();
  const next = withoutAltReview(s.altReviews, entryId);
  if (next.length !== s.altReviews.length) saveAltReviews(next);
}

function saveAltReviews(next: AltReviewRecord[]) {
  setState({ altReviews: next });
  // Which snapshot a check waits for is this opening's own, never saved.
  saveLocal({ altReviews: next.map(savedAltReview) });
}

/** A check as the workspace file keeps it. */
export function savedAltReview(r: AltReviewRecord): SavedAltReview {
  return {
    entryId: r.entryId,
    assetId: r.assetId,
    withId: r.withId,
    review: r.review,
    ...(r.picture !== undefined ? { picture: r.picture } : {})
  };
}

/**
 * Keep sample content as it is (LocalWorkspaceState.keptSampleContent, keys from engine keptSampleKey): one item, a
 * page's, or all of it. `text` is what Project health's Undo says was done; Undo takes back exactly the keys this added.
 */
export function keepSampleContent(keys: string[], text: string) {
  const s = getState();
  const added = [...new Set(keys)].filter((k) => !s.keptSampleContent.includes(k));
  if (!added.length) return;
  const next = [...s.keptSampleContent, ...added];
  setState({
    keptSampleContent: next,
    sampleKeep: { keys: added, text, workspaceKey: s.snapshot?.workspaceKey ?? '' },
    // The footer offers one Undo: this keep's.
    healthRuleReceipt: null
  });
  saveLocal({ keptSampleContent: next });
}

/** Take back the last keep of sample content: what it kept is listed again, and nothing kept before it changes. */
export function undoSampleKeep() {
  const s = getState();
  const last = s.sampleKeep;
  if (!last) return;
  const next = s.keptSampleContent.filter((k) => !last.keys.includes(k));
  setState({ keptSampleContent: next, sampleKeep: null });
  saveLocal({ keptSampleContent: next });
}

/** Show the preview at `width` and remember it for this project, wherever the width was chosen. */
export function setViewport(width: number) {
  setState({ viewport: width });
  saveLocal({ viewport: width });
}

/**
 * What the Style section styles once the canvas is `width` wide, coming from `scope` (#4139): one screen size follows
 * the canvas into the size the width falls in, and back out to All sizes in the desktop range; one it started in stays
 * itself. All sizes and the container widths stay at any width. A drag of the canvas's edge passes the scope it began
 * with, so crossing a size and coming back (or Escape) returns to it.
 */
export function scopeAtWidth(scope: StyleScope, width: number): StyleScope {
  if (scope === 'base' || isContainerScope(scope)) return scope;
  const shown = scopeForWidth(width);
  return shown === scope ? scope : shown === 'desktop' ? 'base' : shown;
}

/**
 * A preview size chosen as a size (the toolbar's presets, the command menu): the canvas shows its preset width, and the
 * Style section styles what is shown, chosen in Preview as in Edit, so looking at a size and styling it is one step
 * (#4139). Phone and Tablet style that size alone, from All sizes too and when the size is already shown. Desktop goes
 * back to All sizes, where a page is designed, unless Desktop alone is being styled: coming back to the desktop never
 * leaves later changes on desktops alone. Wide desktop's width is in Wide (1440px and over,
 * #5384), which it styles alone as Phone and Tablet do theirs. A container width being edited stays: it applies at every
 * screen size.
 */
export function previewSize(size: ViewportPreset) {
  const was = getState().viewport;
  setViewport(VIEWPORT_PRESETS[size]);
  const s = getState();
  // The page reflows at the new width under the selection, which can leave it out of sight or cut short. In Edit it
  // is shown again as a Show asks (from its top under the site's header when it is too tall to show whole), once the
  // page has settled at the new width; one still comfortably in view stays put, and the author's own scrolling ends
  // it, as it ends any Show. Preview is the visitor's page, scrolled only by the author.
  if (s.mode === 'edit' && s.selection && s.viewport !== was) setState({ showSelection: s.showSelection + 1 });
  // In Preview too: the order of Preview, a size and Edit never decides what is styled.
  if (isContainerScope(s.styleScope)) return;
  const shown = scopeForWidth(VIEWPORT_PRESETS[size]);
  const scope: StyleScope = shown !== 'desktop' ? shown : s.styleScope === 'desktop' ? 'desktop' : 'base';
  if (scope !== s.styleScope) setState({ styleScope: scope });
}

/** Send an Undo or Redo (`start`) and follow it like an edit, so Save (and leaving) waits for it and hears if it failed.
 *  One refused before writing anything (nothing left to undo) is no failure. A colour picked before it reaches the
 *  project first (lib/pick-gate), so an Undo right after a drag takes back the whole drag. `press`: a press of Undo or
 *  Redo (projectHistory), which is no change the author started; `guarded` when it waited behind another, so the
 *  project refusing it once History has moved on (STALE_REVISION) is no failure either. */
export function trackHistory<T extends ApplyResult | null | undefined>(start: () => Promise<T>, press?: { guarded: boolean }): Promise<T> {
  sendPicksAhead();
  const run = start();
  trackApply(
    run.then((r) => ({
      ok: !r || r.ok || r.error?.code === 'INVALID_ARGUMENT' || (!!press?.guarded && r.error?.code === 'STALE_REVISION'),
      message: r?.error?.message
    })),
    !press
  );
  return run;
}

/** How a notice opens a page (lib/actions selectPage, which needs this store first, so it is handed over from there). */
let pageOpener: ((pageId: string) => void) | null = null;
export function setPageOpener(open: (pageId: string) => void) {
  pageOpener = open;
}
/** Open page `pageId` in the editor as choosing it in Pages does, from a module the editor's actions don't load with them. */
export function openPage(pageId: string) {
  pageOpener?.(pageId);
}

/**
 * How Chat opens an entry, a section or an editor view the author asked for (#1406): lib/actions openFromChat, handed
 * over from there as the page opener is. `still` says whether the request that asked is still the one to follow,
 * checked again after anything the opening waits for.
 */
let editorOpener: ((opening: EditorOpening, still: () => boolean) => void) | null = null;
export function setEditorOpener(open: (opening: EditorOpening, still: () => boolean) => void) {
  editorOpener = open;
}

/** How long a saved Undo or Redo waits for the editor to show it before asking for the whole project again (projectHistory). */
const HISTORY_SHOWN_MS = 3000;
/** An Undo or Redo is on its way (projectHistory): sent, and not shown yet, or a guest's change is being asked about. */
let historyBusy = false;
/**
 * Separate presses of Undo and Redo made while a step is on its way (#4058), in the order they were made, sent in turn
 * once the editor shows the step before them: those made the same way in a row together, as one step (#5305). Null
 * while presses are dropped instead: no step is on its way, or a guest's change is being asked about.
 */
let historyQueue: Array<'undo' | 'redo'> | null = null;
/**
 * Presses sent together (#5305) that may come back: the project takes as many steps as it can in one go and says how
 * many (ApplyResult.historySteps), and the presses it did not take wait again, first in line. Let go of with the presses
 * waiting, so a reply never brings back presses dropped meanwhile.
 */
let pressesSent: { count: number } | null = null;
/** Lands the presses waiting, followed as a change on its way (lib/pending) so Save and leaving wait for them too. */
let pressesLanded: (() => void) | null = null;

/** The presses waiting are let go of, unsent, with those sent together that could come back: Save and leaving no longer wait for them. */
function dropPresses() {
  if (historyQueue) historyQueue.length = 0;
  pressesSent = null;
  landPresses();
}

/** Save and leaving stop waiting for presses once none waits and none sent together can come back. */
function landPresses() {
  if (historyQueue?.length || pressesSent) return;
  pressesLanded?.();
  pressesLanded = null;
}

/** Counts interruptHistory: a press made before a count moved (one still saving the writer's typing first) is dropped. */
let interruptions = 0;
export const historyInterruptions = () => interruptions;

/**
 * The author started a change (an edit on its way, text typed, a control changed), or the project is being left: the
 * presses waiting are dropped, and so are presses made until the step on its way is done, so none made before the
 * change is taken after it (#4058). The next press after that step starts from History as it then stands.
 */
export function interruptHistory() {
  interruptions++;
  dropPresses();
  historyQueue = null;
}
onEditBegun(interruptHistory);

/** The author typed into a field or changed a control (an `input` event they made: one the editor dispatches itself,
 *  filling a search box, is none). */
export function noteInput(e?: Event) {
  if (e && !e.isTrusted) return;
  interruptHistory();
}

/** Nothing is on its way any more: the next press is sent at once. */
function releaseHistory() {
  dropPresses();
  historyQueue = null;
  historyBusy = false;
}

/**
 * Undo or redo the project, from any button, shortcut or menu. A failure is said at once. One whose change is not on
 * the page shown says what it changed and where, and offers that page (#903): the author sees nothing happen otherwise.
 *
 * One step goes at a time, until the editor shows it (#1452). Held down, the key repeats far faster than a step is
 * saved and shown: a repeat made meanwhile (`repeat`: a held key's, or a press that may be one), in either direction,
 * is dropped, never kept for later, so letting go stops within a step of what the editor shows instead of undoing on
 * for seconds. A separate press made meanwhile (a key pressed again, a click, a menu choice) is not dropped (#4058):
 * the presses wait their turn and each takes one step, in the order made. They go once the step before them is saved
 * and shown, and only while History is just as that step left it: a change the author starts meanwhile drops the
 * presses still waiting, so nothing pressed before an edit is taken after it, and the project refuses one sent after
 * a change it has not shown yet (a guest's, say), changing nothing. Presses waiting that go the same way in a row go
 * together, as one step through as many of History's steps (#5305): a quick run of presses is one save and one
 * update of the editor, not one for each, and lands where the presses one at a time would.
 *
 * An Undo that would take back a live-session guest's change (#2192) asks first, naming it, and sends nothing unless
 * the author confirms; it then takes back only that step as it was shown, and the project refuses it once History has
 * moved on. A press waiting that reaches a guest's change asks the same, and the presses after it are dropped, as
 * are presses made while the question is open.
 */
export function projectHistory(action: 'undo' | 'redo', repeat = false) {
  // Nor a step through History while main opens another conversation (#5403): it would take one the editor doesn't show.
  if (switchingIn(getState().snapshot?.workspaceKey)) {
    if (!repeat)
      toast(
        `Nothing was ${action === 'undo' ? 'undone' : 'redone'}, because another conversation is being opened. Try again once it shows.`,
        'info'
      );
    return;
  }
  if (historyBusy) {
    if (repeat || !historyQueue) return;
    // Followed until they land, once however many wait: presses sent together may come back while none waits.
    if (!pressesLanded) trackApply(new Promise<ApplyOutcome>((r) => (pressesLanded = () => r({ ok: true }))), false);
    historyQueue.push(action);
    return;
  }
  startHistory(action, getState().snapshot);
}

/**
 * Take a step from History as `shown` shows it (projectHistory), asking first when it is a guest's change (#2192).
 * `expected`: the press waited behind another, and goes only while the project is as `shown` shows it.
 */
function startHistory(action: 'undo' | 'redo', shown: ProjectSnapshot | null, expected?: HistoryExpectation) {
  const guest =
    action === 'undo' && shown ? guestUndo(shown.history?.entries ?? [], hasRoom(liveFor(getState().live, shown.workspaceKey))) : null;
  if (!guest) return sendHistory(action, shown, undefined, expected);
  const workspaceKey = shown!.workspaceKey;
  // The question takes no presses: those waiting go, and those made while it is open are dropped.
  dropPresses();
  historyQueue = null;
  historyBusy = true;
  // The project it was asked about closing takes the question with it.
  const stop = useStore.subscribe((s) => void (s.snapshot?.workspaceKey !== workspaceKey && withdrawConfirm(GUEST_UNDO_KEY)));
  const answered = (ok: boolean | null) => {
    stop();
    historyBusy = false;
    const now = getState().snapshot;
    // Answered for the project it was asked in, or not at all.
    if (ok !== true || now?.workspaceKey !== workspaceKey) return;
    sendHistory('undo', now, { workspaceKey, entryId: guest.entryId, revision: guest.revision, label: guest.label });
  };
  // A question that could not be asked sends nothing, and never holds Undo and Redo back.
  void confirmDialog({
    title: guest.title,
    body: guest.body,
    subject: guest.label,
    confirmLabel: 'Undo their change',
    cancelLabel: 'Keep it',
    tone: 'caution',
    icon: 'revert',
    key: GUEST_UNDO_KEY
  }).then(answered, () => answered(null));
}

/** Names the question an Undo of a guest's change asks (projectHistory). */
const GUEST_UNDO_KEY = 'guest-undo';

/**
 * Send an Undo or Redo (projectHistory), followed until the editor shows it. A guest's change taken back as confirmed
 * is said even when nothing on the page shown changes (an SEO title, say), as long as no notice says so already.
 * `expected`: a press that waited behind another (#4058), which the project takes only while History is as the editor
 * showed it; refused once it has moved on, it is dropped unsaid, as a press made too late. With a `count`, presses made
 * the same way in a row, sent together (#5305).
 */
function sendHistory(
  action: 'undo' | 'redo',
  before: ProjectSnapshot | null,
  confirmed?: { workspaceKey: string; entryId: string; revision: number; label: string },
  expected?: HistoryExpectation
) {
  const run = trackHistory(
    () =>
      action === 'redo'
        ? expected
          ? api.project.redo(expected)
          : api.project.redo()
        : expected
          ? api.project.undo(undefined, expected)
          : confirmed
            ? api.project.undo({ workspaceKey: confirmed.workspaceKey, entryId: confirmed.entryId, revision: confirmed.revision })
            : api.project.undo(),
    { guarded: !!expected }
  );
  // An Undo of a deletion made here selects what it brings back (#4199); a Redo of one lets it go, as any change does.
  // Several sent together select what each brings back in turn, so the last of them stays selected.
  if (action === 'undo')
    followRestore(
      before,
      confirmed ? [confirmed.entryId] : before ? historyEntries('undo', authorSnapshot(before), expected?.count ?? 1) : [],
      run
    );
  const sentFrom = placeSent();
  historyBusy = true;
  historyQueue ??= [];
  const together = (expected?.count ?? 1) > 1 ? (pressesSent = { count: expected!.count! }) : null;
  /** Presses sent together that all went, or none: none of them comes back to wait again. */
  const settled = (r: ApplyResult | null | undefined) => {
    if (!together || pressesSent !== together || (r?.ok && (r.historySteps ?? 0) < together.count)) return;
    pressesSent = null;
    landPresses();
  };
  void run.then(
    (r) => {
      settled(r);
      if (expected && r?.error?.code === 'STALE_REVISION') return;
      if (r && !r.ok && r.error) toast(r.error.message, 'error');
      else if (r?.ok && before) {
        void noticeElsewhere(action, r, before).then((said) => {
          if (!said && confirmed && getState().snapshot?.workspaceKey === confirmed.workspaceKey)
            historyToast(`Undid “${confirmed.label}”.`);
        });
        void showHistoryChange(r, before, sentFrom);
      }
    },
    (e: unknown) => (settled(null), toast(errorText(e), 'error'))
  );
  const viewing = getState().viewAs?.id;
  // It settles once, and only then can the next go.
  stepShown(
    action,
    before,
    run,
    HISTORY_SHOWN_MS,
    () => !!historyQueue?.length || (!!together && pressesSent === together),
    (r) => takeNext(action, before, r, together, viewing)
  );
}

/**
 * The step `action` took from History as `before` showed it is shown, or let go of (stepShown, with its reply `r` when
 * that came first). The next presses waiting go now, while the editor shows just what the step left: the same opening
 * (and View as preview) at the step's own revision, the next after the one it was sent at, with History's steps as they
 * were and the steps it took taken. Those made the same way in a row go together (#5305); of presses sent `together`,
 * those the project did not take go first. Anything else (another change saved or shown since, a refusal, the project
 * left or being left) drops the presses waiting. History is read as the author's own (a View as preview's shows none
 * of its steps to a copy editor), and the step is sent from what the editor shows.
 */
function takeNext(
  action: 'undo' | 'redo',
  before: ProjectSnapshot | null,
  r: ApplyResult | null,
  together: { count: number } | null,
  viewing: string | undefined
) {
  const s = getState();
  const now = s.snapshot;
  // A live-session guest's Undo and Redo take only its own edits (#4648), which its History does not list: what the
  // host offers it next says whether there is another to take. Its presses go one at a time.
  const guest = !!before && isRemoteOpening(before.workspaceKey);
  // How many steps it took: one, unless it was presses sent together, which the reply says.
  const took = !r?.ok ? 0 : together ? (r.historySteps ?? 0) : 1;
  const exact =
    !!r?.ok &&
    !!now &&
    !s.leaving &&
    s.viewAs?.id === viewing &&
    now.workspaceKey === before?.workspaceKey &&
    // Nothing saved between what the editor showed when the step was sent and the step itself (a setting, say).
    r.revision === before.revision + 1 &&
    now.revision === r.revision &&
    took >= 1 &&
    took <= (together?.count ?? 1) &&
    (guest || historyMoved(authorSnapshot(before), authorSnapshot(now), action, took));
  const mine = !!together && pressesSent === together;
  if (mine) pressesSent = null;
  // Those it did not take wait again, first in line, as pressed.
  if (exact && mine && historyQueue) historyQueue.unshift(...Array.from({ length: together.count - took }, () => action));
  const shown = now && authorSnapshot(now);
  while (exact && shown && historyQueue?.length) {
    const next = historyQueue[0];
    let run = 1;
    while (!guest && historyQueue[run] === next) run++;
    historyQueue.splice(0, run);
    const entryId = guest ? guestStepFor(next, shown) : historyEntryFor(next, shown);
    // Nothing left to take that way: pressed on their own just then, they would change nothing either. Presses beyond
    // what is left would change nothing after it.
    if (entryId === undefined) continue;
    const count = guest ? 1 : Math.min(run, stepsLeft(next, shown));
    startHistory(next, now, { workspaceKey: now.workspaceKey, revision: now.revision, entryId, ...(count > 1 ? { count } : {}) });
    // Followed by the step itself from here on.
    landPresses();
    return;
  }
  releaseHistory();
}

/**
 * Whether History as `now` shows it is History as `before` showed it moved `took` steps `action`'s way, and nothing
 * else: the same steps, in the same order.
 */
function historyMoved(before: ProjectSnapshot, now: ProjectSnapshot, action: 'undo' | 'redo', took: number): boolean {
  const was = before.history?.entries ?? [];
  const is = now.history?.entries ?? [];
  if (was.length !== is.length || was.some((e, i) => e.id !== is[i].id)) return false;
  return appliedCount(is) === appliedCount(was) + (action === 'redo' ? took : -took);
}

/** How many of History's steps, as `snap` shows it, are left to take `action`'s way. */
function stepsLeft(action: 'undo' | 'redo', snap: ProjectSnapshot): number {
  const entries = snap.history?.entries ?? [];
  const cursor = appliedCount(entries);
  return action === 'undo' ? cursor : entries.length - cursor;
}

/** The `count` History entries Undo takes back, or Redo brings back, next, in that order, by History as `snap` shows it. */
function historyEntries(action: 'undo' | 'redo', snap: ProjectSnapshot, count: number): string[] {
  const entries = snap.history?.entries ?? [];
  const cursor = appliedCount(entries);
  const ahead = action === 'undo' ? entries.slice(Math.max(0, cursor - count), cursor).reverse() : entries.slice(cursor, cursor + count);
  return ahead.map((e) => e.id);
}

/**
 * A live-session guest's own next step, which way `action` goes (#4648): the host takes the one it offered when the
 * press arrives, so any name stands for it here. Undefined when there is none to take.
 */
function guestStepFor(action: 'undo' | 'redo', snap: ProjectSnapshot): string | undefined {
  return (action === 'undo' ? snap.history?.canUndo : snap.history?.canRedo) ? 'guest-step' : undefined;
}

/** The History entry an Undo takes back, or a Redo brings back, by History as `snap` shows it. */
function historyEntryFor(action: 'undo' | 'redo', snap: ProjectSnapshot): string | undefined {
  return historyEntries(action, snap, 1)[0];
}

/**
 * Calls `done` once the editor shows the step `run` takes, that opening is no longer shown, or the step was refused or
 * failed, with the step's reply when it has come. A step shows before its reply comes: the project announces it as
 * soon as its journal is on disk (ProjectSession.persist), while the rest of its save goes on. Until the reply it is
 * known by its History entry changing (another change shown meanwhile, an edit saved ahead of it, says nothing about
 * it); once saved, by its own revision. While presses wait behind it (`holding`), only the reply says where it left
 * the project, so it waits for that too. Saved and still not shown after `ms`, it asks for the whole project again,
 * every `ms` until it shows: an update lost on its way never lets a step go that the editor has not shown, nor holds
 * Undo and Redo back once the editor has caught up.
 */
function stepShown(
  action: 'undo' | 'redo',
  before: ProjectSnapshot | null,
  run: Promise<ApplyResult | null | undefined>,
  ms: number,
  holding: () => boolean,
  done: (r: ApplyResult | null) => void
): void {
  // With no project shown there is nothing to see: the reply is enough.
  if (!before) {
    void run.then(
      (r) => done(r ?? null),
      () => done(null)
    );
    return;
  }
  const { workspaceKey } = before;
  const entry = historyEntryFor(action, before);
  /** The step's own revision, once its reply has come. */
  let saved: number | null = null;
  let reply: ApplyResult | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let over = false;
  const shown = () => {
    const s = getState().snapshot;
    if (!s || s.workspaceKey !== workspaceKey) return true;
    if (saved !== null && s.revision >= saved) return true;
    return !holding() && entry !== undefined && s.history?.entries.find((e) => e.id === entry)?.applied === (action === 'redo');
  };
  const finish = () => {
    // Once: a reply that fails after the step was shown must not let go of the step that came after it.
    if (over) return;
    over = true;
    stop();
    clearInterval(timer);
    done(reply);
  };
  const stop = useStore.subscribe(() => void (shown() && finish()));
  void run.then(
    (r) => {
      if (over) return;
      reply = r ?? null;
      if (!r?.ok) return finish();
      saved = r.revision;
      if (shown()) return finish();
      timer = setInterval(() => {
        // The editor has fallen behind the project: presses waiting would go on from a History it has not shown, and
        // Save would wait on them for as long as it stays behind. They are dropped.
        dropPresses();
        void Promise.resolve()
          .then(() => api.project.resync())
          .catch(() => undefined);
      }, ms);
    },
    () => finish()
  );
}

/** The notice for an Undo or Redo that changed a page out of sight (see projectHistory). `label` stands in for a step
 *  the result does not name. */
async function noticeElsewhere(action: 'undo' | 'redo', r: ApplyResult, before: ProjectSnapshot, label?: string): Promise<boolean> {
  if (!changedPages(r.changed).length) return false;
  const opening = before.workspaceKey;
  // Judged once the step is shown: the page as it now stands, and whatever the editor shows by then. A step not shown
  // in time is not judged on a project that has not heard of it.
  if (!(await shownAt(r.revision, opening))) return false;
  const s = getState();
  if (s.snapshot?.workspaceKey !== opening) return false;
  const notice = historyNotice(action, r.label ?? label, r.changed, s, before.state, s.snapshot.state, r.historySteps);
  if (!notice) return false;
  const show = notice.show;
  historyToast(
    notice.text,
    show && {
      label: `Show ${show.title}`,
      opening,
      run: () => {
        const now = getState();
        if (now.snapshot?.workspaceKey !== opening || !now.snapshot.state.pages[show.pageId]) return;
        if (now.modal?.kind === 'history') setState({ modal: null });
        pageOpener?.(show.pageId);
      }
    },
    show && { opening, pageId: show.pageId }
  );
  return true;
}

/** The page the canvas showed, what was selected, and when, as an Undo or Redo was sent (showHistoryChange). */
interface SentFrom {
  pageId: string | null;
  selection: ElementRef | null;
  layerSet: LayerSet | null;
  slotTarget: SlotTarget | null;
  showSelection: number;
  /** Date.now(): the page's own scrolling since then has the last word (the bridge's showChange). */
  at: number;
}
const placeSent = (): SentFrom => {
  const s = getState();
  return {
    pageId: s.pageId,
    selection: s.selection,
    layerSet: s.layerSet,
    slotTarget: s.slotTarget,
    showSelection: s.showSelection,
    at: Date.now()
  };
};

/**
 * Whether the author has picked something else since `sent`: another element, layers or slot, or nothing in place of
 * an element still there. One the step itself took away (its selection let go as the change showed) is no pick.
 */
function pickedSince(s: State, sent: SentFrom, state: ProjectState): boolean {
  // Layers asked to show the selection, also the one selected already.
  if (s.showSelection !== sent.showSelection) return true;
  // The same element leading other layers picked with it, or alone now, is another pick too.
  if (s.selection) return !sent.selection || refKey(s.selection) !== refKey(sent.selection) || s.layerSet !== sent.layerSet;
  if (sent.selection && refExists(state, sent.selection)) return true;
  return (!!s.layerSet && s.layerSet !== sent.layerSet) || (!!s.slotTarget && s.slotTarget !== sent.slotTarget);
}

/**
 * Brings what an Undo or Redo changed on the page the canvas shows into view (#4060), as the step shows: on a long page
 * a change out of sight would look like nothing happened. Asked only while the canvas shows that page, as `sent`
 * found it, with nothing in front of it, and only of the step alone: nothing else saved with it or since, which the
 * elements would be read off too. The author picking something else meanwhile has the last word, and so does what a
 * step selected itself (an Undo of a delete, #4199), which the canvas shows as any selection. A change on a page out of
 * sight is said by its notice (noticeElsewhere).
 */
async function showHistoryChange(r: ApplyResult, before: ProjectSnapshot, sent: SentFrom): Promise<void> {
  const { pageId } = sent;
  const opening = before.workspaceKey;
  if (!pageId || r.revision !== before.revision + 1) return;
  if (!changedPages(r.changed).includes(pageId) && !r.changed?.includes(SITE_DOC)) return;
  if (!(await shownAt(r.revision, opening))) return;
  const s = getState();
  const snap = s.snapshot;
  if (snap?.workspaceKey !== opening || snap.revision !== r.revision || s.mode !== 'edit') return;
  if (s.pageId !== pageId || !pageInSight(s, pageId) || pickedSince(s, sent, snap.state)) return;
  const refs = historyChangeRefs(before.state, snap.state, pageId, r.changed);
  if (!refs.length) return;
  const picked = { selection: s.selection, layerSet: s.layerSet, slotTarget: s.slotTarget, showSelection: s.showSelection };
  setState({ showChange: { workspaceKey: opening, pageId, revision: r.revision, refs, asked: sent.at, picked } });
}

/** The page the latest History notice offers to show, until it is shown. */
let offeredPage: { id: number; opening: string; pageId: string } | null = null;

/**
 * Say what an Undo or Redo did, in the place of what the one before it said (#2742). `offers` is the page its action
 * shows: once that page is on the canvas, however it was opened, the notice has nothing left to offer and goes.
 */
function historyToast(text: string, action?: Toast['action'], offers?: { opening: string; pageId: string }) {
  const id = toastWithId(text, 'info', action, false, true);
  offeredPage = offers ? { id, ...offers } : null;
}

const offeredShown = (s: State, o: NonNullable<typeof offeredPage>) => s.snapshot?.workspaceKey === o.opening && pageInSight(s, o.pageId);

/**
 * Step History to an entry chosen in it, `count` changes away (api.project.stepHistory), followed like an Undo. It
 * goes only as far as History stood in `snap`: once History has moved on it is refused, for the author to choose again.
 */
export function stepHistory(entryId: string, direction: 'undo' | 'redo', count: number, snap: ProjectSnapshot): Promise<ApplyResult> {
  return trackHistory(() => api.project.stepHistory(entryId, direction, { revision: snap.revision, count }, snap.workspaceKey));
}

/**
 * Undo an AI turn on its own as reviewed in History (issue 164), followed like an Undo. Refused once the project has
 * moved on from the revision the review was worked out at, for the author to look again.
 */
export function revertAiTurn(
  entryId: string,
  reviewed: { revision: number; history: string },
  snap: ProjectSnapshot,
  items?: string[]
): Promise<ApplyResult> {
  return trackHistory(() => api.project.revertAiTurn(entryId, reviewed, snap.workspaceKey, items));
}

/** Zoom the preview and remember it for this project. */
export function setZoom(zoom: number | 'fit') {
  setState({ zoom });
  saveLocal({ zoom });
}

/** The unsent message of the open conversation. */
export const selectChatDraft = (s: State) => draftFor(s.chatDrafts, s.conversation?.id);

/** Set the unsent message of one conversation (an edit while no conversation is shown has nowhere to go). */
export function setChatDraft(conversationId: string | null | undefined, text: string) {
  if (!conversationId) return;
  const drafts = getState().chatDrafts;
  const next = withDraft(drafts, conversationId, text);
  if (next !== drafts) setState({ chatDrafts: next });
}

/**
 * An answer typed to a waiting question and not sent becomes the open conversation's unsent message when the project
 * is left: the request stops and the question comes back as not answered, so this is where it can be recovered (#1471).
 */
export function keepUnsentAnswer() {
  const s = getState();
  if (!s.chatAnswer.text.trim()) return;
  // Only an answer to the question still waiting in the open conversation: one typed to a question since answered
  // (by a choice, say) or asked in another thread is not the author's to recover here.
  const here = shownRun(s);
  const asking = waitingQuestion(s.conversation, here?.runId ?? null, here?.status ?? null);
  const mine = !!s.conversation && !!asking && s.chatAnswer.key === `${asking.runId}:${asking.question.id}`;
  setState({
    chatAnswer: { key: '', text: '' },
    chatAnswersAside: {},
    ...(mine ? { chatDrafts: keepAnswer(s.chatDrafts, s.conversation!.id, s.chatAnswer.text) } : {})
  });
}

/** The images attached to the open conversation's unsent message. */
export const selectChatImages = (s: State) => imagesFor(s.chatImages, s.conversation?.id);

/**
 * Attach a library image to the AI message being written, and show it there. It goes to the open conversation of
 * the project it was chosen in; while a question waits, the message (and its images) waits beside it.
 */
export function attachToChat(opening: string, assetId: string) {
  const s = getState();
  // No AI column to attach to while AI features are off (#3385).
  if (s.snapshot?.workspaceKey !== opening || s.settings?.ai?.enabled === false) return;
  const asset = s.snapshot.state.assets.assets[assetId];
  if (asset?.kind !== 'image') return toast('That image is no longer in Assets.', 'info');
  if (!s.conversation) return toast('The AI conversation is still loading. Try again in a moment.', 'info');
  const r = attachImage(s.chatImages, s.conversation.id, assetId);
  if (r.outcome === 'full') toast('A message can carry up to 4 images. Remove one from the message first.', 'info');
  else if (r.outcome === 'already')
    toast(`${(typeof asset.name === 'string' && asset.name.trim()) || 'This image'} is already in your message.`, 'info');
  setState({ chatImages: r.images, aiOpen: true });
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('#editor-ai .composer textarea')?.focus());
}

/** Save drafts and the open conversation to the project they belong to, as they change. */
export function persistChatState(s: State, prev: State) {
  // A queued follow-up is saved as part of its conversation's draft (#1998): closed or reloaded before it is sent, it
  // comes back in the box.
  const was = keptWithQueue(
    prev.chatDrafts,
    prev.chatImages,
    prev.chatTextFiles,
    prev.chatQueue,
    prev.snapshot?.workspaceKey,
    prev.chatScreenshots
  );
  const now = keptWithQueue(s.chatDrafts, s.chatImages, s.chatTextFiles, s.chatQueue, s.snapshot?.workspaceKey, s.chatScreenshots);
  const out = chatStatePatch(
    {
      key: prev.snapshot?.workspaceKey ?? null,
      drafts: was.drafts,
      images: was.images,
      files: was.files,
      shots: was.shots,
      conversationId: prev.conversation?.id ?? null,
      grants: prev.chatSiteGrants
    },
    {
      key: s.snapshot?.workspaceKey ?? null,
      drafts: now.drafts,
      images: now.images,
      files: now.files,
      shots: now.shots,
      conversationId: s.conversation?.id ?? null,
      grants: s.chatSiteGrants
    }
  );
  if (out) void api.project.saveLocalState(out.patch, out.key);
}

/**
 * Remember the element selected on each page as the author selects it (lib/page-place), and save the places to the
 * opening they belong to, as they change. A new opening brings its own, which are not saved back.
 */
export function persistPlaces(s: State, prev: State) {
  const places = notePlace(prev, s);
  if (places !== s.pagePlaces) return setState({ pagePlaces: places });
  const key = s.snapshot?.workspaceKey;
  // The page the author is working on is saved with it: a page a visitor's link opened becomes the one to reopen at
  // once the author works there.
  if (key && s.pagePlaces !== prev.pagePlaces && key === prev.snapshot?.workspaceKey)
    void api.project.saveLocalState({ pagePlaces: s.pagePlaces, ...(s.pageId ? { pageId: s.pageId } : {}) }, key);
}

/** The readable part of an error from the main process (Electron prefixes rejected IPC calls). */
export function errorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '');
}

/** What a check's warnings say, every one of them: the notice stays until it is dismissed, since a warning cut to the
 *  first, or gone in four seconds, cannot be read or fixed. */
export function warningsToast(done: 'Saved' | 'Created', warnings: string[], key?: string): void {
  const n = warnings.length;
  if (key) clearWarningsToast(key);
  const head = `${done} with ${n} warning${n === 1 ? '' : 's'}.`;
  const id = toastWithId(
    n === 1 ? `${head} ${warnings[0]}` : `${head}\n${warnings.map((w) => `• ${w}`).join('\n')}`,
    'info',
    undefined,
    true
  );
  if (key) warningToasts.set(key, id);
}

/** The warnings notice last shown for `key` (a component), so a later save of it can take it down. */
const warningToasts = new Map<string, number>();

/** A save of `key` that came back clean (or fixed) retires the warnings notice its earlier save left, which stays
 *  until dismissed and would otherwise keep saying what has been fixed. */
export function clearWarningsToast(key: string): void {
  const id = warningToasts.get(key);
  if (id === undefined) return;
  warningToasts.delete(key);
  dismissToast(id);
}

let toastId = 0;
export function toast(text: string, kind: Toast['kind'] = 'info', action?: Toast['action'], stays = false): void {
  toastWithId(text, kind, action, stays);
}

/** A toast, as `toast` shows it, with the id that dismisses it. */
export function toastWithId(text: string, kind: Toast['kind'] = 'info', action?: Toast['action'], stays = false, history = false): number {
  const id = ++toastId;
  // An error stays until it is dismissed, so one said again takes the earlier one's place instead of stacking. One
  // with an action of its own stays beside it: that action can hold something else (the text for Copy text).
  const repeats = (t: Toast) =>
    (kind === 'error' || stays) &&
    t.kind === kind &&
    t.text === text &&
    (action ? !!action.stops && t.action?.stops === action.stops : !t.action);
  setState({
    toasts: [
      ...getState().toasts.filter((t) => !repeats(t) && !(history && t.history)),
      { id, text, kind, action, ...(history ? { history } : {}) }
    ],
    ...(history ? { historyRetired: id - 1 } : {})
  });
  if (kind !== 'error' && !stays) setTimeout(() => dismissToast(id), 4000);
  return id;
}

/**
 * An error about a choice made in workspace `at` (one the project moved on from, to make again): it stays while the
 * author is there, and goes once they leave, never following them into a workspace it says nothing about (#3107). Said
 * once they have left already, it shows only as long as a passing notice does.
 */
export function toastHere(text: string, at: Workspace): void {
  const id = toastWithId(text, 'error');
  if (activeWorkspace(getState()) !== at) setTimeout(() => dismissToast(id), 4000);
  else setState({ toasts: getState().toasts.map((t) => (t.id === id ? { ...t, here: true as const } : t)) });
}

export function dismissToast(id: number) {
  setState({ toasts: getState().toasts.filter((t) => t.id !== id) });
}

useStore.subscribe((s) => {
  const offered = offeredPage;
  if (!offered || !offeredShown(s, offered)) return;
  // Judged again once the navigation is done: leaving a view for another page puts the view away first (selectPage),
  // which shows the page behind it for a moment.
  queueMicrotask(() => {
    if (offeredPage !== offered || !offeredShown(getState(), offered)) return;
    offeredPage = null;
    setState({ historyRetired: offered.id });
    dismissToast(offered.id);
  });
});

let unsentSeq = 0;
let unsentBatch = 0;
/** Keep text a live session's ending left unsent, one card each, after any kept from earlier endings. */
export function keepUnsent(texts: Array<{ label: string; text: string; uncertain?: boolean }>, why: string, project: string): void {
  if (!texts.length) return;
  const batch = ++unsentBatch;
  setState({
    unsentTexts: [
      ...getState().unsentTexts,
      ...texts.map((t) => ({
        id: ++unsentSeq,
        label: t.label,
        project,
        why,
        text: t.text,
        ...(t.uncertain ? { uncertain: true } : {}),
        batch
      }))
    ]
  });
}
/** The guest has finished with a kept text: it goes. */
export function discardUnsent(id: number): void {
  setState({ unsentTexts: getState().unsentTexts.filter((u) => u.id !== id) });
}

/** Options for a typed edit (see commitDraft). */
interface DraftOptions {
  check?: boolean;
  shown?: string;
  review?: boolean;
  /** The control it was typed in, for as long as it is on screen (see writeTyped). */
  control?: object;
  /** Hears that the project refused the edit once it was sent (it turned read-only when its folder moved, say): the field
   *  it was typed in can keep the text instead of putting the saved value back. */
  refused?: () => void;
  /** Joins the edit to the field's last one in History (see applyOps' `coalesceKey`): a field that saves as the author
   *  pauses makes one undo step of what was typed in one go. */
  coalesce?: string;
  /** Hears the revision the edit made once it is written (see DraftField's idle save). */
  saved?: (revision: number) => void;
  /** Saved before the author has left the field (as they pause): anything but a clean write is dropped without a word,
   *  never held, toasted or counted as refused, and `refused` hears it. The field still holds the text, and sends it as
   *  it is left, when a conflict or a refusal is answered as usual. */
  tentative?: boolean;
  /** The draft of the text kept on this computer (lib/canvas-drafts): an edit held carries it, so it is kept until the
   *  edit is saved or discarded. */
  kept?: KeptDraftRef;
}

/**
 * The project as the author saw it when they began typing the edit being committed (see commitDraft), or null outside
 * one: what a control that writes a whole value from one typed part builds the rest of that value on, so it writes
 * exactly what the typed guard checks.
 */
export const typedBase = (): ProjectSnapshot | null => draft?.base ?? null;

/** Whether the typed edit being committed is a tentative one (see DraftOptions.tentative): its refusal is no refusal. */
export const tentativeCommit = () => !!draft?.tentative;

/** The typed edit being committed (see commitDraft). */
let draft: ({ base: ProjectSnapshot | null; text: string | null } & DraftOptions) | null = null;

/**
 * Commit a typed edit: `commit` calls applyOps. `base` is the project as the author saw it when editing
 * began and `text` what was typed. Only edits committed this way are held while the AI works (gestures
 * are not): one held is checked against `base` before it is applied. `check` says the AI ran while the
 * author typed: the edit is then never applied blindly, but held and checked, at once when the AI is idle.
 * Otherwise it is written only while each field it writes still holds what it held in `base` (see
 * writeTyped). `review` says the author typed over something other than `base` holds (the page had not
 * caught up), so the edit waits for them to look at the field, unless it holds just `shown`, the text
 * they typed over. `control` names the control it was typed in, when another control can edit the same field (a
 * post's search title, in the post writer and in the SEO view): only that control's own save is written over unseen.
 */
export function commitDraft<T>(base: ProjectSnapshot | null, commit: () => T, text: string | null = null, opts: DraftOptions = {}): T {
  const prev = draft;
  draft = { base, text, ...opts, check: !!opts.check };
  try {
    return commit();
  } finally {
    draft = prev;
  }
}

/**
 * A refusal the control that made an edit answers itself, beside the field, instead of an error toast: it returns
 * true when it has said so (see claimRefusals).
 */
export type RefusalSink = (error: { code: string; message: string; details?: unknown }) => boolean;

/** The control committing an edit, which hears whether it was refused (see claimRefusals). */
let refusalSink: RefusalSink | null = null;

/**
 * Commit edits from `commit` (it calls applyOps) whose refusal `sink` may answer at the field they were made in: a
 * value a component requires that the edit would have emptied, say. A refusal it does not take is a toast, as usual.
 */
export function claimRefusals<T>(sink: RefusalSink, commit: () => T): T {
  const prev = refusalSink;
  refusalSink = sink;
  try {
    return commit();
  } finally {
    refusalSink = prev;
  }
}

/**
 * Send a control's save through its lane (lib/pick-gate, sendInLane): while a save of the same lane is on its way, or
 * its steps come as a burst, only the newest waits, and goes once that save has been answered. A save held goes as the
 * commit it was made in (its typed draft, the field that hears its refusal), never as whatever is being committed then.
 * One that cannot wait is sent at once: checked before it is applied (commitIfUnchanged), or typed while the AI ran.
 */
export function saveInLane(key: string, send: () => unknown, keep = false): unknown {
  if (checked || draft?.check) return send();
  const made = { draft, refusalSink };
  // A kept save this one sends ahead of itself (pick-gate) takes the picks held before it along: each is an edit of its
  // own, never one of this commit (see sendPicksAhead). This save, sent now or later, goes as the commit it was made in.
  draft = null;
  refusalSink = null;
  try {
    return sendInLane(
      key,
      () => {
        const now = { draft, refusalSink };
        ({ draft, refusalSink } = made);
        try {
          return send();
        } finally {
          ({ draft, refusalSink } = now);
        }
      },
      undefined,
      keep
    );
  } finally {
    ({ draft, refusalSink } = made);
  }
}

/**
 * Send every colour pick held back while a save of its swatch is on its way (lib/pick-gate), ahead of an edit, an Undo
 * or a request to the AI that is about to reach the project. Each is an edit of its own: never one of the commit being
 * sent (its typed draft, its field's refusals, its check), even when that commit is what asked.
 */
export function sendPicksAhead(picksBefore?: number): void {
  const was = { draft, refusalSink, checked };
  draft = null;
  refusalSink = null;
  checked = null;
  try {
    sendHeldPicks(picksBefore);
  } finally {
    ({ draft, refusalSink, checked } = was);
  }
}

/** Orders commits, so a late reply for an older one never replaces a newer edit of the same field. */
let commitSeq = 0;
/** The newest commit of each field, by opening and field key, held or not, discarded or not. */
const newestCommit = new Map<string, number>();
/** Fields a save of which may have reached a live session's host without its answer (#4650), until one lands. */
const uncertainFields = new Set<string>();
const fieldOf = (workspace: string | undefined, operations: EditOperation[]) => `${workspace ?? ''}\n${fieldKey(operations)}`;

/** Edits a change needs first, saved in the same batch: a section's new ID before the link that jumps to it. */
export interface PendingEdit {
  operations: EditOperation[];
  /** The project revision the edits were planned against: the batch is refused if the project has moved on. */
  expectedRevision?: number;
  /** Its own undo step, never joined to the field's last edit: a formatting command, as opposed to typing. */
  separate?: boolean;
}

/**
 * Apply operations through the shared command service. Returns per-op results or null on failure. With
 * `expectedRevision`, the batch applies only to the project as it was at that revision.
 */
export async function applyOps(
  operations: EditOperation[],
  label: string,
  coalesceKey?: string,
  expectedRevision?: number
): Promise<Array<Record<string, unknown>> | null> {
  const r = await commitOps(operations, label, coalesceKey, expectedRevision);
  return r ? (r.results ?? []) : null;
}

/**
 * Like `applyOps`, but returns the whole result: with the history entry the change made, for an Undo beside it.
 * `replanStale`: an edit planned against `expectedRevision` that finds the project has moved on is answered quietly,
 * with the refusal itself (`ok: false`), for the caller to plan again against the project's own copy.
 */
export async function commitOps(
  operations: EditOperation[],
  label: string,
  coalesceKey?: string,
  expectedRevision?: number,
  opts: { replanStale?: boolean; steps?: string[] } = {}
): Promise<(ApplyResult & { workspaceKey: string }) | null> {
  // Asked for earlier and checked before it is applied (commitIfUnchanged), whose caller follows it until it lands.
  // Only such an edit is saved as steps (`steps`, one History step per operation: BuilderApi.project.apply).
  if (checked) return applyChecked(checked, operations, label, opts.steps ? { steps: opts.steps } : { coalesceKey }, expectedRevision);
  // Followed until it lands, so saving and leaving the project wait for it and hear if it failed.
  let landed!: (o: ApplyOutcome) => void;
  trackApply(new Promise<ApplyOutcome>((r) => (landed = r)));
  const sink = refusalSink;
  const s = getState();
  // Where the choice was made: a refusal to choose again is said there (toastHere).
  const at = activeWorkspace(s);
  // A rename being committed goes with its typed edit, so whichever way that edit is held (now, when main answers
  // that the AI has just started, or because the title changed elsewhere) it carries the rename's offer.
  const typed = draft
    ? {
        base: draft.base ?? s.snapshot,
        text: draft.text,
        seq: ++commitSeq,
        check: !!draft.check,
        shown: draft.shown,
        review: !!draft.review,
        rename: renaming,
        control: draft.control,
        refused: draft.refused,
        saved: draft.saved,
        tentative: !!draft.tentative,
        kept: draft.kept,
        picks: picksSoFar()
      }
    : null;
  coalesceKey ??= draft?.coalesce;
  if (typed) newestCommit.set(fieldOf(typed.base?.workspaceKey, operations), typed.seq);
  // A tentative edit that cannot be written cleanly waits for the field to be left.
  const drop = () => {
    typed?.refused?.();
    landed({ ok: true });
    return null;
  };
  if (s.snapshot?.aiBusy) {
    if (typed?.tentative) return drop();
    landed({ ok: false, message: refuseWhileAiBusy(typed, operations, label) });
    return null;
  }
  // Typed while the AI ran: checked against what the author saw before it is applied, never blindly.
  if (typed?.check && typed.base) {
    const held = holdEdit(typed.base, operations, label, { text: typed.text, seq: typed.seq, rename: typed.rename, kept: typed.kept });
    if (held) {
      const id = held.id;
      if (id === null) landed({ ok: true });
      // A row left whose save reopening finishes loses nothing by leaving (#1435).
      else
        void applyHeld(id).then(() => {
          const left = heldById(id);
          landed(left && left.save !== 'unfinished' ? { ok: false, message: HELD_MESSAGE } : { ok: true });
        });
      return null;
    }
  }
  // A typed edit is written only while each field it writes holds what it held when typing began.
  const guard = typed && !opts.replanStale ? typedGuard(typed.base, operations) : null;
  const workspaceKey = s.snapshot?.workspaceKey ?? '';
  setState({ pendingSave: s.pendingSave + 1 });
  try {
    let r: ApplyResult;
    if (guard && typed) {
      const kept = await inTurn(
        guard.base.workspaceKey,
        () => writeTyped(guard, typed, operations, label, coalesceKey, expectedRevision),
        typed.text?.trim() ? { key: fieldKey(operations), label, text: typed.text } : null
      );
      if (kept.held) {
        if (typed.tentative) return drop();
        landed(kept.outcome);
        return null;
      }
      r = kept.result;
    }
    // Named by the opening of its project, so a change sent just as that project closes never lands in the next.
    else {
      const sent = sendEdit(
        expectedRevision === undefined ? { operations } : { operations, expectedRevision },
        { label, coalesceKey, opening: s.snapshot?.workspaceKey },
        typed?.text
      );
      // A choice of the author's (not typed) is followed until it is answered, so a field typed meanwhile can tell
      // the change it made from one made elsewhere (see writeTyped).
      const gesture = typed
        ? null
        : sent.then(
            (a) => {
              if (a.ok && workspaceKey) recordOwnRevision(workspaceKey, a.revision);
            },
            () => undefined
          );
      // Only a choice of who publishes the site is waited for: no other save can explain a publisher changed meanwhile.
      const publishing = operations.some((op) => op.type === 'site.update' && op.identity !== undefined);
      const gestures = gesture && publishing && workspaceKey ? (ownGestures.get(workspaceKey) ?? new Set<Promise<unknown>>()) : null;
      if (gesture && gestures) {
        ownGestures.set(workspaceKey, gestures.add(gesture));
        void gesture.then(() => {
          gestures.delete(gesture);
          if (!gestures.size && ownGestures.get(workspaceKey) === gestures) ownGestures.delete(workspaceKey);
        });
      }
      r = await sent;
    }
    if (!r.ok && opts.replanStale && r.error?.code === 'STALE_REVISION') {
      landed({ ok: true });
      return { ...r, workspaceKey };
    }
    const delivery = r.ok ? null : liveDelivery(r.error);
    const field = fieldOf(workspaceKey, operations);
    // A save of the field that may have reached the host (#4650): whatever is held of the field until one lands may
    // repeat it, so it is never sent again on its own.
    if (delivery === 'uncertain') uncertainFields.add(field);
    else if (r.ok) uncertainFields.delete(field);
    if (!r.ok && typed?.tentative) return drop();
    // Refused because a live session's connection let it down (#4650): a typed field edit is held, to send once the
    // connection is back, rather than offered only to copy.
    if (delivery && typed?.base) {
      const held = holdEdit(typed.base, operations, label, {
        text: typed.text,
        seq: typed.seq,
        cause: 'offline',
        rename: typed.rename,
        kept: typed.kept,
        uncertain: uncertainFields.has(field)
      });
      if (held) {
        landed(held.id === null ? { ok: true } : { ok: false, message: HELD_MESSAGE });
        return null;
      }
    }
    if (!r.ok) {
      // The AI started between the last snapshot and this edit.
      const message =
        r.error?.code === 'BUSY'
          ? refuseWhileAiBusy(typed, operations, label)
          : r.error?.code === 'STALE_REVISION'
            ? 'The project changed while you were choosing. Choose again.'
            : (r.error?.message ?? 'That change could not be applied.');
      // The field the edit was made in may say why itself (see claimRefusals).
      const claimed =
        !!r.error &&
        r.error.code !== 'BUSY' &&
        r.error.code !== 'STALE_REVISION' &&
        !!sink?.({ code: r.error.code, message, details: r.error.details });
      // Refused by a live session's host or its pause (#1318): what was typed is offered back to copy, never only dropped.
      const copy = r.error?.code === 'CANCELLED' && typed?.text?.trim() ? copyTextAction(typed.text, label) : undefined;
      if (r.error?.code !== 'BUSY' && !claimed && !saidElsewhere(r.error)) {
        if (r.error?.code === 'STALE_REVISION') toastHere(message, at);
        else toast(message, 'error', copy);
      }
      // Not written to the project's folder: what was typed is kept, to copy (or try again), never only put back. One
      // whose documents landed is on the page already.
      const save = saveKind(r.error);
      const kept = save && save !== 'landed' && typed?.base ? keepUnwritten(typed, operations, label, heldNote(r.error, save), save) : null;
      // Leaving loses nothing of one reopening finishes (or whose documents landed), so a leave waiting on it never says
      // it would, and the field it was typed in keeps nothing of it.
      const lost = !keptOnLeave(r);
      if (r.error?.code !== 'BUSY' && lost) typed?.refused?.();
      landed(lost ? (kept ?? { ok: false, message }) : { ok: true });
      return null;
    }
    landed({ ok: true });
    typed?.saved?.(r.revision);
    return { ...r, workspaceKey };
  } catch (e) {
    if (typed?.tentative) return drop();
    // Main did not answer with the save's fate: what was typed is kept all the same, in case it never landed.
    const why = errorText(e);
    const message = `That change could not be saved${why ? `: ${why}` : '.'}`;
    toast(message, 'error');
    const kept = keepUnwritten(typed, operations, label, message);
    typed?.refused?.();
    landed(kept.ok ? kept : { ok: false, message });
    return null;
  } finally {
    setState({ pendingSave: Math.max(0, getState().pendingSave - 1) });
  }
}

const HELD_MESSAGE = 'An edit you made has not been saved yet.';

/** What became of a save of a held edit (see HeldEdit.save). */
type HeldSave = 'failed' | 'unfinished' | 'blocked';
/**
 * What became of a save main could not write (Controller.apply), from its refusal's details, or of one main refused
 * because an earlier save did not finish (`blocked`). `landed`: its documents are in place, so it is not held. Null for
 * any other refusal.
 */
function saveKind(error: { code: string; details?: unknown } | undefined): HeldSave | 'landed' | null {
  const save = (error?.details as { save?: unknown } | null | undefined)?.save;
  // A refusal until reopening (`blocked`), or a file changed outside the app part way through a save reopening finishes.
  if (error?.code === 'CONFLICT') return save === 'blocked' || save === 'unfinished' ? save : null;
  if (error?.code !== 'SAVE_FAILED') return null;
  return save === 'unfinished' || save === 'landed' || save === 'blocked' ? save : 'failed';
}
/** Said beside an edit main refused until an earlier save is finished (`why`): Retry in Project health, after which the
 *  edit can be saved again from its row (#3840); a reopen never saves it. */
const blockedNote = (why: string | undefined) =>
  `Not saved: ${why ?? 'nothing more is saved until an earlier save is finished.'} This edit can be saved again once it is.`;
/** A refusal's note for a held row: a refusal until reopening says what to do with the text. */
const heldNote = (error: { code: string; message?: string } | undefined, save: HeldSave) =>
  save === 'blocked' && error?.code === 'CONFLICT' ? blockedNote(error.message) : (error?.message ?? 'That change could not be saved.');
/** Whether nothing of an edit is lost by leaving the project: saved, or left for reopening to finish (#1435). */
const keptOnLeave = (r: { ok: boolean; error?: { code: string; details?: unknown } }) => {
  const save = r.ok ? null : saveKind(r.error);
  return r.ok || save === 'unfinished' || save === 'landed';
};

/**
 * Keep a typed edit whose save did not reach the project's folder as a held edit, with `note` saying why, so the text
 * can be copied (and tried again, unless the save is `unfinished`). Anything that is not a typed field edit is not kept.
 */
function keepUnwritten(
  typed: { base: ProjectSnapshot | null; text: string | null; seq: number; rename: PendingRename | null; kept?: KeptDraftRef } | null,
  operations: EditOperation[],
  label: string,
  note: string,
  save?: HeldSave
): ApplyOutcome {
  const held = typed?.base
    ? holdEdit(typed.base, operations, label, {
        text: typed.text,
        seq: typed.seq,
        cause: 'elsewhere',
        phase: 'failed',
        note,
        rename: typed.rename,
        kept: typed.kept,
        ...(save ? { save } : {})
      })
    : null;
  // The author has committed the same field since: that commit says what became of the field, not this one.
  return held && held.id === null ? { ok: true } : { ok: false, message: note };
}

/** Said of a typed edit main still refused as stale after it was checked and sent again: never the engine's revisions. */
/** How many times a typed edit refused as stale is checked and sent again before it is held. */
const STALE_TRIES = 3;
const STALE_NOTE = 'The project kept changing while this edit was saving. Try again.';
/** A refusal's words for the author: a stale revision is said plainly, anything else as main put it. */
const refusalNote = (error: { code: string; message?: string } | undefined, otherwise: string) =>
  error?.code === 'STALE_REVISION' ? STALE_NOTE : (error?.message ?? otherwise);

/** Each opening's typed saves still to finish: the last one's settling, which the next one waits for (see inTurn). */
const typedTurns = new Map<string, Promise<unknown>>();
/** Resolves once every typed save of `opening` committed so far has been answered and recorded (ownSaves, ownRevisions). */
export const typedLanded = (opening: string): Promise<unknown> => typedTurns.get(opening) ?? Promise.resolve();
/**
 * Run an opening's typed saves one at a time, in the order they were committed (#2177). Fields left one after another
 * (tabbing down a form, across a table's cells) would otherwise all be sent on the revision the window had when the
 * first was left, so each save refuses the rest as stale; in turn, each is checked and sent once the last has landed
 * and recorded what it saved (ownSaves). The first starts at once; one that fails never stops the next. `unsent`, the
 * text one waiting its turn holds, is read as unsent until its turn comes (a live session the host ends meanwhile
 * offers it back to copy), and only while its project is the one open: its field has let it go, and it is not on its way.
 */
function inTurn<T>(opening: string, job: () => Promise<T>, unsent: UnsentText | null = null): Promise<T> {
  const ahead = typedTurns.get(opening);
  const off = ahead && unsent ? registerUnsent(() => (getState().snapshot?.workspaceKey === opening ? unsent : null)) : null;
  const run = ahead
    ? ahead.then(() => {
        off?.();
        return job();
      })
    : job();
  const settled = run.then(
    () => undefined,
    () => undefined
  );
  typedTurns.set(opening, settled);
  void settled.then(() => {
    if (typedTurns.get(opening) === settled) typedTurns.delete(opening);
  });
  return run;
}

/** The revision this window's latest typed save made, by opening: a copy of the project behind it is read again. */
const latestOwnSave = new Map<string, number>();

/** The revision each field's latest typed save made, and the control it was typed in, by opening and field (see writeTyped). */
const ownSaves = new Map<string, { revision: number; text: string | null; control?: object }>();
/** The latest typed save of this window's own, with the project as it was written to (sent on its revision): what it left
 *  in its field is read from that only when a later edit of the field needs it (savedFields). Only the latest is kept. */
let lastTypedSave: { field: string; revision: number; from: ProjectState; operations: EditOperation[] } | null = null;
/** Tentative typed saves on their way (sent as the author paused), by opening and field, with the control each was typed
 *  in: one this window may already show the result of before its answer comes (see writeTyped). */
const ownSending = new Map<string, Set<{ sent: Promise<unknown>; control?: object }>>();

/** How many of an opening's latest revisions ownRevisions remembers. */
const OWN_REVISIONS = 64;
/** The revisions this window's own saves made lately, typed or not, by opening: a change the author made themselves. */
const ownRevisions = new Map<string, number[]>();
/** This window's own saves of the site's identity that are not typed (Published by, say) still on their way, by opening (see writeTyped). */
const ownGestures = new Map<string, Set<Promise<unknown>>>();

function recordOwnRevision(opening: string, revision: number): void {
  const seen = ownRevisions.get(opening) ?? [];
  if (!seen.includes(revision)) seen.push(revision);
  ownRevisions.set(opening, seen.slice(-OWN_REVISIONS));
}

type ApplyOperations = typeof import('@pipeline/apply').applyOperations;
let applyEdits: ApplyOperations | null = null;

/**
 * The engine's editing, handed over by the editor when it loads (editor-entry.ts), so that Welcome's launch never
 * evaluates the engine (#958) while an open project's saves can still be read back (savedFields).
 */
export function provideEditing(apply: ApplyOperations): void {
  applyEdits = apply;
}

/** Whether every revision after `from`, up to and including `to`, is one of this window's own saves. */
export function ownSince(opening: string, from: number, to: number): boolean {
  const seen = ownRevisions.get(opening);
  if (!seen || to <= from) return false;
  for (let r = from + 1; r <= to; r++) if (!seen.includes(r)) return false;
  return true;
}

/** Whether every field read holds what a save left in it (savedFields). */
const sameFields = (current: unknown[], saved: unknown[] | null) =>
  !!saved && saved.length === current.length && current.every((v, i) => sameValue(v, saved[i]));

/**
 * What the latest typed save of this window's own (lastTypedSave) left in the fields `operations` write, when it is the
 * save of that field that made `revision`: read from the project it was written to with its operations applied, as main
 * applies them. Null when that cannot be told: a later edit of the field is then never taken as written over only the
 * author's own.
 */
function savedFields(field: string, revision: number, operations: EditOperation[]): unknown[] | null {
  const save = lastTypedSave;
  if (!save || save.field !== field || save.revision !== revision) return null;
  // The engine comes with the editor (editor-entry.ts), which a save from an open project has loaded.
  if (!applyEdits) return null;
  try {
    const reads = readFields(applyEdits(save.from, save.operations).state, operations);
    return reads && reads.every((r) => r.found) ? reads.map((r) => (r.found ? r.value : undefined)) : null;
  } catch {
    return null;
  }
}

/** A typed edit's fields as they were when typing began: what it is checked against before it is written. */
function typedGuard(base: ProjectSnapshot | null, operations: EditOperation[]): { base: ProjectSnapshot; before: unknown[] } | null {
  if (!base) return null;
  const reads = readFields(base.state, operations);
  // Not an edit of fields that can be read back: written as it is.
  if (!reads || reads.some((r) => !r.found)) return null;
  return { base, before: reads.map((r) => (r.found ? r.value : undefined)) };
}

/**
 * Write a typed edit only while every field it writes still holds what it held when the author began typing
 * (`guard.base`). The project may have moved on meanwhile (a file saved outside the app, say): a change to other
 * fields stays and the edit is written beside it, but a field that changed is never written over. The edit is
 * held instead, beside the newer value, for the author to replace it or not. Checked on this window's copy of the
 * project first, and on the project's own once that copy proves to be behind (the write is refused as stale, or the
 * file was saved outside the app before the app read it).
 */
async function writeTyped(
  guard: { base: ProjectSnapshot; before: unknown[] },
  typed: {
    text: string | null;
    seq: number;
    shown?: string;
    review: boolean;
    rename: PendingRename | null;
    control?: object;
    tentative?: boolean;
    kept?: KeptDraftRef;
    /** Where the picks had got to when it was made (sendEdit sends only those picked before it). */
    picks?: number;
  },
  operations: EditOperation[],
  label: string,
  coalesceKey: string | undefined,
  /** The revision the caller built the edit on (the image focus editor builds on the value it reads then): the edit
   *  applies only there, and a refusal is the caller's to answer. */
  expected?: number
): Promise<{ held: true; outcome: ApplyOutcome } | { held: false; result: ApplyResult }> {
  const { base, before } = guard;
  const hold = (opts: Parameters<typeof holdEdit>[3]): { held: true; outcome: ApplyOutcome } => {
    // A tentative edit is never held: the field still has it, and sends it again as it is left.
    if (typed.tentative) return { held: true, outcome: { ok: true } };
    const held = holdEdit(base, operations, label, {
      text: typed.text,
      seq: typed.seq,
      cause: 'elsewhere',
      rename: typed.rename,
      kept: typed.kept,
      ...opts
    });
    // Nothing to hold: the author has committed the same field again since.
    return { held: true, outcome: held && held.id === null ? { ok: true } : { ok: false, message: HELD_MESSAGE } };
  };
  const field = fieldOf(base.workspaceKey, operations);
  let snap: ProjectSnapshot | null = getState().snapshot;
  // A save of this window's own (the one just ahead in turn) has landed, and the window has not heard of it yet: the
  // fields are checked on the project's own copy, which has it (a table row named by the cell saved ahead).
  if (snap?.workspaceKey === base.workspaceKey && (latestOwnSave.get(base.workspaceKey) ?? -1) > snap.revision) {
    try {
      snap = await api.project.snapshot();
    } catch {
      // Checked on this window's copy: a write it is behind for is refused as stale, and checked again then.
    }
  }
  let waited = 0;
  for (let tries = 0; ; tries++) {
    // The project closed (or another opened): sent as it is, for the project to refuse.
    if (!snap || snap.workspaceKey !== base.workspaceKey)
      return {
        held: false,
        result: await sendEdit({ operations }, { label, coalesceKey, opening: base.workspaceKey }, typed.text, typed.picks)
      };
    if (snap.revision !== base.revision || typed.review) {
      const check = checkHeld(snap.state, operations, before);
      if (check.kind === 'gone') return hold({ phase: 'gone', note: check.what });
      const current =
        check.kind === 'changed' ? check.current : (readFields(snap.state, operations) ?? []).map((r) => (r.found ? r.value : undefined));
      // Changed only by the author's own save of this field, which typing began before this window heard of, and
      // nothing since: nothing they did not see is lost.
      // The only change since the base is that save, so nothing else it reads (a route a link names, say) moved.
      // A save typed in another control of the same field (the SEO view's, while the writer's held text too long to
      // save) is not one the author saw from here: the edit waits for them to choose.
      const save = ownSaves.get(field);
      const own = save && (!save.control || !typed.control || save.control === typed.control) ? save.revision : undefined;
      // Or saved from this control as the author paused, with every save since the base this window's own (the post's text,
      // saved in turn while its excerpt was typed, #3138): written over only while the field holds exactly what that save
      // left there, which is what the author typed and saw.
      const ownOnly =
        own !== undefined &&
        ((own === base.revision + 1 && own === snap.revision) ||
          (check.kind === 'changed' &&
            own > base.revision &&
            own <= snap.revision &&
            ownSince(base.workspaceKey, base.revision, snap.revision) &&
            sameFields(current, savedFields(field, own, operations))));
      // Tab can start the next cell before this window hears that it saved the row's first cell.
      const rowName = check.kind === 'changed' ? tableRowNameEdit(operations, before, current) : null;
      const rowNameSave = rowName ? ownSaves.get(fieldOf(base.workspaceKey, [rowName])) : undefined;
      const ownRowName =
        rowName &&
        rowNameSave &&
        rowNameSave.revision > base.revision &&
        rowNameSave.revision <= snap.revision &&
        savedRowName(rowNameSave.text, rowName, snap.state);
      // Changed only in who publishes the site, by the author's own choice (Published by, chosen just before typing
      // began, #2156): every save since the base is this window's own, and the fields typed still hold what they did.
      const publisherOnly = check.kind === 'changed' && publisherOnlyChange(snap.state, operations, before, current);
      const ownPublisher = publisherOnly && ownSince(base.workspaceKey, base.revision, snap.revision);
      // Typed over text the page showed before it caught up: written only while the field holds just that text.
      const words = (t: string) => t.replace(/\s+/g, ' ').trim();
      const now = operations.length === 1 ? shownField(operations[0], current[0]) : null;
      const asShown = typed.shown !== undefined && typeof now === 'string' && words(now) === words(typed.shown);
      // Changed by a save of this field sent as the author paused, from the same control, that has not been answered yet
      // (its project already here): checked again once it is, when it counts as the author's own. Only those: any other
      // edit is held at once, as it always has been, so a live session that ends meanwhile still finds it.
      const sending = [...(ownSending.get(field) ?? [])].filter((o) => !o.control || !typed.control || o.control === typed.control);
      if (!typed.review && check.kind === 'changed' && !ownOnly && !ownRowName && !ownPublisher && sending.length && waited++ < 3) {
        await Promise.all(sending.map((o) => o.sent));
        snap = getState().snapshot;
        tries--;
        continue;
      }
      // Likewise a publisher changed by a choice of this window's that has not been answered yet (its project already here).
      const gestures = [...(ownGestures.get(base.workspaceKey) ?? [])];
      if (!typed.review && publisherOnly && !ownPublisher && gestures.length && waited++ < 3) {
        await Promise.all(gestures);
        snap = getState().snapshot;
        tries--;
        continue;
      }
      if (typed.review ? !asShown : check.kind === 'changed' && !ownOnly && !ownRowName && !ownPublisher)
        return hold({ phase: 'changed', current });
    }
    // Answered once its answer is recorded (ownSaves), so an edit waiting on it reads that.
    let answered!: () => void;
    const mine = { sent: new Promise<void>((done) => (answered = done)), control: typed.control };
    const all = ownSending.get(field) ?? new Set();
    if (typed.tentative) ownSending.set(field, all.add(mine));
    const settled = () => {
      all.delete(mine);
      if (!all.size && ownSending.get(field) === all) ownSending.delete(field);
      answered();
    };
    let r: ApplyResult;
    try {
      r = await sendEdit(
        { operations, expectedRevision: expected ?? snap.revision },
        { label, coalesceKey, opening: base.workspaceKey },
        typed.text,
        typed.picks
      );
    } catch (e) {
      settled();
      throw e;
    }
    if (r.ok) {
      const [op] = operations;
      const text = operations.length === 1 && tableStep(op)?.action === 'setCell' ? typed.text : null;
      ownSaves.set(field, { revision: r.revision, text, control: typed.control });
      // Read again only for a save sent on `snap`'s own revision (never one of the caller's).
      lastTypedSave = expected === undefined ? { field, revision: r.revision, from: snap.state, operations } : null;
      latestOwnSave.set(base.workspaceKey, Math.max(r.revision, latestOwnSave.get(base.workspaceKey) ?? -1));
      recordOwnRevision(base.workspaceKey, r.revision);
      settled();
      return { held: false, result: r };
    }
    settled();
    const code = r.error?.code;
    // Built on a revision of the caller's: its refusal is the caller's to answer.
    if (expected !== undefined || (code !== 'STALE_REVISION' && code !== 'CONFLICT')) return { held: false, result: r };
    // This window's copy is behind (an earlier save of its own it has not heard of yet, a switch flipped meanwhile, a
    // file saved outside the app): read the project's own, check the fields on it again, and send on its revision.
    if (tries < STALE_TRIES && (code === 'STALE_REVISION' || r.error?.recoverable)) {
      // Saved outside the app since the app last read it: read it now, then check again.
      if (code === 'CONFLICT') await api.project.reloadFromDisk().catch(() => undefined);
      try {
        snap = await api.project.snapshot();
      } catch (e) {
        // Never written without the check: kept, with why, for the author to try again.
        return hold({ phase: 'failed', note: `The project could not be read to check your edit: ${errorText(e)}` });
      }
      continue;
    }
    // Refused because an earlier save did not finish (kept to copy, and to save again once Retry finishes that save), or
    // stopped part way through a save Retry or a reopen finishes (kept to copy).
    const save = saveKind(r.error);
    if (save === 'blocked' || save === 'unfinished') return hold({ phase: 'failed', note: heldNote(r.error, save), save });
    // Still refused (a file in conflict, one that cannot be read, a project that kept changing): kept, with why, so
    // nothing typed is lost.
    return hold({ phase: 'failed', note: refusalNote(r.error, 'That change could not be saved.') });
  }
}

/** A typed field edit is held for the author to apply once the AI stops; anything else is refused. Returns
 *  what became of it, for a save or a leave that is waiting on it. */
function refuseWhileAiBusy(
  typed: { base: ProjectSnapshot | null; text: string | null; seq: number; rename: PendingRename | null; kept?: KeptDraftRef } | null,
  operations: EditOperation[],
  label: string
): string {
  if (typed?.base && holdEdit(typed.base, operations, label, { text: typed.text, seq: typed.seq, rename: typed.rename, kept: typed.kept }))
    return HELD_MESSAGE;
  // With AI features off (#3385) the request is already stopping, its changes being undone: nothing to stop.
  const off = getState().settings?.ai?.enabled === false;
  const message = off
    ? 'The AI’s last changes are being undone. Edit again in a moment.'
    : 'The AI is making changes. Stop it to edit manually.';
  // The notice outlives the request, so Stop AI is offered only for a request it can name, never a later one.
  const stops = off ? undefined : getState().snapshot?.aiRunId;
  toast(message, 'error', stops ? { label: 'Stop AI', stops, run: () => void stopAiRun(stops) } : undefined);
  return message;
}

let heldSeq = 0;
let attemptSeq = 0;
/** The rename renamePage is committing, during its call to commitOps, which hands it to the typed edit it makes. */
let renaming: PendingRename | null = null;

/**
 * Hold a typed edit made against `base`. Returns null when it is not a field edit that can be checked
 * later, otherwise the held edit's ID, or null as the ID when there is nothing to hold: its project has
 * closed, or the author has committed the same fields since (`seq` orders commits), even if that newer
 * edit was saved or discarded meanwhile.
 */
export function holdEdit(
  base: ProjectSnapshot,
  operations: EditOperation[],
  label: string,
  opts: {
    text?: string | null;
    seq?: number;
    cause?: HeldEdit['cause'];
    phase?: 'changed' | 'gone' | 'failed';
    current?: unknown[];
    note?: string;
    rename?: PendingRename | null;
    save?: HeldSave;
    kept?: KeptDraftRef;
    uncertain?: boolean;
  } = {}
): { id: number | null } | null {
  // A reply that arrives after its project closed has nothing to be held in.
  if (getState().snapshot?.workspaceKey !== base.workspaceKey) return { id: null };
  const reads = readFields(base.state, operations);
  if (!reads || reads.some((r) => !r.found)) return null;
  const key = fieldKey(operations);
  const seq = opts.seq ?? ++commitSeq;
  if ((newestCommit.get(fieldOf(base.workspaceKey, operations)) ?? -1) > seq) return { id: null };
  const held = getState().heldEdits;
  const edit: HeldEdit = {
    id: ++heldSeq,
    seq,
    key,
    workspace: base.workspaceKey,
    operations,
    label,
    base: reads.map((r) => (r.found ? r.value : undefined)),
    place: placeOf(base.state, operations[0]),
    text: opts.text !== undefined && opts.text !== null ? opts.text : typedText(operations[0]),
    phase: opts.phase ?? 'waiting',
    ...(opts.cause ? { cause: opts.cause } : {}),
    ...(opts.cause === 'offline' ? { revision: base.revision, ...(opts.uncertain ? { uncertain: true } : {}) } : {}),
    ...(opts.current ? { current: opts.current, currentText: shownField(operations[0], opts.current[0]) } : {}),
    ...(opts.note !== undefined ? { note: opts.note } : {}),
    ...(opts.save ? { save: opts.save } : {}),
    ...(isRenameOf(operations, opts.rename) ? { rename: opts.rename } : {}),
    ...(opts.kept ? { kept: opts.kept } : {})
  };
  // A newer edit of the same fields replaces the older one (and any handoff still running for it).
  // One already being written cannot be called back: it stays until its save answers.
  setState({ heldEdits: [...held.filter((h) => h.key !== key || h.workspace !== base.workspaceKey || h.writing), edit] });
  return { id: edit.id };
}

/** Whether the edit is exactly that page's rename, so a held edit carries the rename's offer only when it is one. */
function isRenameOf(operations: EditOperation[], rename: PendingRename | null | undefined): rename is PendingRename {
  const op = operations.length === 1 ? operations[0] : null;
  return !!rename && op?.type === 'page.update' && op.pageId === rename.pageId && op.title === rename.to && Object.keys(op).length === 3;
}

const heldById = (id: number) => getState().heldEdits.find((h) => h.id === id);
function patchHeld(id: number, patch: Partial<HeldEdit>, extra: Partial<State> = {}) {
  setState({ heldEdits: getState().heldEdits.map((h) => (h.id === id ? { ...h, ...patch } : h)), ...extra });
}
const removeHeld = (id: number) => getState().heldEdits.filter((h) => h.id !== id);

/** Whether two values are the same throughout: a key missing in one is the same as one left undefined in the other. */
function sameThroughout(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameThroughout(x, b[i]));
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return Object.is(a, b);
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  return [...new Set([...Object.keys(ao), ...Object.keys(bo)])].every((k) => sameThroughout(ao[k], bo[k]));
}

/**
 * Whether `state` already holds everything a held edit writes: applied to it, the edit would leave the project exactly
 * as it is (an override it would set where the value is inherited, or formatting, is a change). False when that cannot
 * be told (the engine is not loaded, or the edit no longer applies). The engine copies only what an edit changes, so
 * what it leaves is compared by identity.
 */
function heldInProject(state: ProjectState, h: HeldEdit): boolean {
  if (!applyEdits) return false;
  try {
    return sameThroughout(applyEdits(state, h.operations).state, state);
  } catch {
    return false;
  }
}

/** Each opening's Retry still on its way (retryUnfinishedSave): pressing Retry again meanwhile waits for it. */
const retries = new Map<string, Promise<RetrySaveResult>>();

/**
 * Retry, in Project health, of a save that did not finish (#3840): main finishes it as reopening the project would, and
 * saving goes on. An edit held because of it (whose save stopped, or one refused meanwhile) is let go once the project
 * holds all it writes (where a file was changed outside the app meanwhile, as SiteOrigin Builder's version Project health
 * holds); any other can be saved again from its row, never on its own. What finishing it found to tell is told, as
 * reopening tells of it, in the project it was asked in.
 */
export function retryUnfinishedSave(): Promise<RetrySaveResult> {
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return Promise.resolve({ ok: false, message: 'No project is open.' });
  const running = retries.get(opening);
  if (running) return running;
  const done = retryNow(opening).finally(() => retries.delete(opening));
  retries.set(opening, done);
  return done;
}

async function retryNow(opening: string): Promise<RetrySaveResult> {
  const r: RetrySaveResult = await api.project.retrySave(opening).catch((e: unknown) => ({ ok: false as const, message: errorText(e) }));
  if (!r.ok) return r;
  const snap = await api.project.snapshot().catch(() => null);
  if (getState().snapshot?.workspaceKey !== opening) return r;
  // The project as the Retry left it, when it can be read: without it, no held edit is taken for saved, and each can
  // still be saved again from its row, which checks it against the project first.
  const project = snap?.workspaceKey === opening ? snap.state : null;
  const kept = (h: HeldEdit) => h.workspace === opening && h.phase === 'failed' && (h.save === 'unfinished' || h.save === 'blocked');
  setState({
    heldEdits: getState().heldEdits.flatMap((h) =>
      !kept(h)
        ? [h]
        : project && heldInProject(project, h)
          ? []
          : [{ ...h, save: 'failed' as const, note: 'Not saved yet: saving can go on again now, so this edit can be saved again.' }]
    )
  });
  for (const note of r.notes) toast(note);
  return r;
}

/** Discard a held edit. One whose save is already on its way cannot be called back. */
export function discardHeld(id: number) {
  if (heldById(id)?.writing) return;
  // Nothing was saved: the toolbar must not announce an earlier save as this one's.
  const outcome = getState().aiOutcome;
  setState({ heldEdits: removeHeld(id), aiOutcome: outcome ? { run: outcome.run, runId: outcome.runId } : null });
}

/**
 * Apply a held edit: "Stop AI and apply my edit" (`stopRunId`: the request the author chose to stop),
 * "Apply my edit" after the AI ended, or with `replace`, the author's choice to replace what a changed
 * field holds now. Only the named request is stopped, and the edit applies after its changes are rolled
 * back, and only while every field it writes still holds what the author edited (or, with `replace`,
 * what the author reviewed).
 */
export async function applyHeld(id: number, opts: { replace?: boolean; stopRunId?: string } = {}): Promise<void> {
  const held = heldById(id);
  // Main refuses every save until Retry (retryUnfinishedSave) or a reopen finishes one that did not finish.
  if (
    !held ||
    held.phase === 'applying' ||
    held.save === 'unfinished' ||
    held.save === 'blocked' ||
    (opts.replace && (held.phase !== 'changed' || held.cause === 'offline'))
  )
    return;
  const attempt = ++attemptSeq;
  const expected = opts.replace ? held.current! : held.base;
  patchHeld(id, { phase: 'applying', attempt, stopping: !!opts.stopRunId, writing: false, note: undefined, save: undefined });
  const live = () => {
    const h = heldById(id);
    return h && h.attempt === attempt ? h : null;
  };
  const settle = (patch: Partial<HeldEdit>, extra: Partial<State> = {}) =>
    patchHeld(id, { attempt: undefined, stopping: false, writing: false, ...patch }, extra);
  // How the request this stopped ended; null when it stopped none.
  let run: RunStatus | null = null;
  if (opts.stopRunId) {
    // Resolves once that request has ended and its changes are rolled back. Another request is left alone.
    let stopped: Awaited<ReturnType<typeof api.ai.stop>> | null = null;
    try {
      stopped = await stopAiRun(opts.stopRunId);
    } catch {
      /* The snapshot below says whether it ended. */
    }
    if (stopped?.stopped) run = stopped.status ?? 'cancelled';
    else {
      // It had already ended on its own: that is how it ended, if its last status was for that request.
      const last = getState().aiOutcome;
      run = last?.runId === opts.stopRunId ? last.run : null;
    }
    if (!live()) return;
    // Only a request that ended cleanly (rolled back, or finished before the stop reached it) leaves a
    // project the edit can be checked against. One whose rollback failed or kept changes for review does not.
    if (run !== null && run !== 'cancelled' && run !== 'completed' && run !== 'partial' && run !== 'no-changes')
      return settle(
        { phase: 'failed', note: 'The AI request did not end cleanly, so your edit was not applied. Check the page, then try again.' },
        { aiOutcome: { run, edit: 'held' } }
      );
    patchHeld(id, { stopping: false });
  }
  // The toolbar tells how an AI request ended and what became of an edit held for it. An edit held because its
  // field changed somewhere else has nothing to do with the AI: it leaves that alone.
  const aiHeld = !held.cause;
  const outcome = (edit: AiOutcome['edit']): Partial<State> =>
    aiHeld ? { aiOutcome: { run, ...(run && opts.stopRunId ? { runId: opts.stopRunId } : {}), edit } } : {};
  for (let tries = 0; ; tries++) {
    let snap: ProjectSnapshot | null;
    try {
      snap = await api.project.snapshot();
    } catch (e) {
      if (live()) settle({ phase: 'failed', note: (e as Error).message });
      return;
    }
    const h = live();
    // Discarded, replaced by a newer edit, or the project closed meanwhile.
    if (!h) return;
    // The edit belongs to a project that is no longer open.
    if (!snap || snap.workspaceKey !== h.workspace) return setState({ heldEdits: removeHeld(id) });
    if (snap.aiBusy) return settle({ phase: 'waiting', note: 'The AI is working on another request.' });
    const check = checkHeld(snap.state, h.operations, expected);
    if (check.kind === 'gone') return settle({ phase: 'gone', note: check.what }, outcome('held'));
    if (check.kind === 'changed')
      return settle(
        { phase: 'changed', current: check.current, currentText: shownField(h.operations[0], check.current[0]) },
        outcome('held')
      );
    patchHeld(id, { stopping: false, writing: true });
    setState({ pendingSave: getState().pendingSave + 1 });
    const writing = sendEdit(
      { operations: h.operations, expectedRevision: snap.revision },
      { label: h.label, opening: h.workspace },
      h.text
    ).catch((e: unknown) => ({ ok: false as const, revision: 0, error: { code: 'FAILED', message: errorText(e), details: undefined } }));
    // Followed like any change on its way, so saving or leaving the project waits for it.
    trackApply(
      writing.then((x) => ({
        ok: keptOnLeave(x),
        message: x.error ? refusalNote(x.error, 'That change could not be applied.') : undefined
      }))
    );
    const r = await writing;
    const pendingSave = Math.max(0, getState().pendingSave - 1);
    // The project closed while the save was on its way.
    if (!live()) return setState({ pendingSave });
    // In one update, so the toolbar goes straight from the AI to "your edit was saved".
    if (r.ok)
      return setState({
        pendingSave,
        heldEdits: removeHeld(id),
        ...outcome('saved'),
        ...landedRename(id, r, shownField(h.operations[0], expected[0]))
      });
    setState({ pendingSave });
    // The live session's connection let it down (#4650): it waits for the connection again, and one that may have reached
    // the host is never sent again.
    const delivery = liveDelivery(r.error);
    if (delivery)
      return settle({ phase: 'waiting', cause: 'offline', uncertain: h.uncertain || delivery === 'uncertain', note: undefined });
    // Something else changed the project between the check and the write: check again.
    if (r.error?.code === 'STALE_REVISION' && tries < 2) {
      patchHeld(id, { writing: false });
      continue;
    }
    if (r.error?.code === 'BUSY')
      return getState().snapshot?.aiBusy
        ? settle({ phase: 'waiting', note: 'The AI is working on another request.' })
        : settle(
            {
              phase: 'failed',
              note: 'The project is still locked by an AI request that did not end cleanly. Reopen the project, then try again.'
            },
            outcome('held')
          );
    const save = saveKind(r.error);
    // Its documents are in place: nothing is left to hold, though saving did not finish, which is said.
    if (save === 'landed') {
      setState({ heldEdits: removeHeld(id) });
      return toast(r.error!.message, 'error');
    }
    if (save) return settle({ phase: 'failed', note: heldNote(r.error, save), save }, outcome('held'));
    return settle({ phase: 'failed', note: refusalNote(r.error, 'That change could not be applied.') }, outcome('held'));
  }
}

/** The edits typed in `opening` while a live session's connection was down (#4650), still waiting for it. */
export const offlineHeld = (s: Pick<State, 'heldEdits'>, opening: string | undefined): HeldEdit[] =>
  opening ? s.heldEdits.filter((h) => h.workspace === opening && h.cause === 'offline' && h.phase === 'waiting') : [];

/**
 * Put back edits typed in `opening` while a live session's connection was down (#4650), as the main process kept them
 * for the join (the editor was loaded again meanwhile): each one the editor holds no edit of the same fields for, as it
 * stood, but waiting again where it was being sent.
 */
export function restoreOfflineHeld(opening: string, edits: Array<Omit<HeldEdit, 'id' | 'workspace'>>): void {
  const s = getState();
  if (s.snapshot?.workspaceKey !== opening) return;
  // Ordered again among this editor's own commits, which count from the start once it is loaded again.
  const fresh = edits
    .filter((e) => !s.heldEdits.some((h) => h.workspace === opening && h.key === e.key))
    .map((e): HeldEdit => ({
      ...e,
      id: ++heldSeq,
      seq: ++commitSeq,
      workspace: opening,
      cause: 'offline',
      ...(e.phase === 'applying' ? { phase: 'waiting' } : {})
    }));
  if (fresh.length) setState({ heldEdits: [...s.heldEdits, ...fresh] });
}

/**
 * Send the edits typed in `opening` while a live session's connection was down, once it is back (#4650), one at a time
 * and against the host's project as just read: each whose fields still hold what they did when typing began is sent,
 * and goes; any other is kept to copy or discard, never written over what the host has there now. One that was on its
 * way as the connection dropped is never sent again: it goes if the host's project already holds all it writes, and
 * otherwise it too is kept to copy or discard.
 */
export async function replayOfflineHeld(opening: string, go: () => boolean = () => true): Promise<void> {
  for (const { id } of offlineHeld(getState(), opening)) {
    // The connection dropped again, or editing paused, part way through: the rest wait for it.
    if (!go()) return;
    const h = heldById(id);
    if (!h || h.phase !== 'waiting' || h.cause !== 'offline' || getState().snapshot?.workspaceKey !== opening) continue;
    // The author has committed the same fields since, which may yet land or not: this one is never sent over it, and
    // stays to copy or discard.
    if ((newestCommit.get(fieldOf(opening, h.operations)) ?? -1) > h.seq) {
      const current = (readFields(getState().snapshot!.state, h.operations) ?? []).map((r) => (r.found ? r.value : undefined));
      patchHeld(id, { phase: 'changed', current, currentText: shownField(h.operations[0], current[0]) });
      continue;
    }
    if (!h.uncertain) {
      await applyHeld(id);
      continue;
    }
    const snap = await api.project.snapshot().catch(() => null);
    if (heldById(id) !== h) continue;
    if (snap?.workspaceKey !== opening) return;
    if (heldInProject(snap.state, h)) {
      setState({ heldEdits: removeHeld(id) });
      continue;
    }
    const check = checkHeld(snap.state, h.operations, h.base);
    if (check.kind === 'gone') patchHeld(id, { phase: 'gone', note: check.what });
    else {
      const current = (readFields(snap.state, h.operations) ?? []).map((r) => (r.found ? r.value : undefined));
      patchHeld(id, { phase: 'changed', current, currentText: shownField(h.operations[0], current[0]) });
    }
  }
}

/**
 * Save a held edit now, while the AI waits for the author's answer, without stopping it (#1281). It lands only while
 * every field it writes holds what the author edited, both in the project and where the request started: refused, the
 * edit stays held, saying why, and one the request changed waits for it to end.
 */
export async function saveHeldNow(id: number): Promise<void> {
  const held = heldById(id);
  const s = getState();
  const runId = s.activeRunId;
  if (!held || held.phase !== 'waiting' || held.cause || held.waitsForEnd || !runId || !s.runSaveable) return;
  const attempt = ++attemptSeq;
  patchHeld(id, { phase: 'applying', attempt, stopping: false, writing: true, note: undefined });
  const live = () => {
    const h = heldById(id);
    return h && h.attempt === attempt ? h : null;
  };
  setState({ pendingSave: getState().pendingSave + 1 });
  // Sent as the author made it, with what its fields held then: main checks it against both versions of the project.
  sendPicksAhead();
  const writing = api.project
    .saveWhileAsking({ operations: held.operations }, { runId, base: held.base, label: held.label, opening: held.workspace })
    .catch((e: unknown) => ({ ok: false as const, revision: 0, error: { code: 'FAILED', message: errorText(e), details: undefined } }));
  // Followed like any change on its way, so saving or leaving the project waits for it.
  trackApply(
    writing.then((x) => ({ ok: keptOnLeave(x), message: x.error ? refusalNote(x.error, 'That change could not be applied.') : undefined }))
  );
  const r = await writing;
  const pendingSave = Math.max(0, getState().pendingSave - 1);
  // The project closed while the save was on its way.
  if (!live()) return setState({ pendingSave });
  if (r.ok) {
    setState({ pendingSave, heldEdits: removeHeld(id), ...landedRename(id, r, shownField(held.operations[0], held.base[0])) });
    // Answered while it was saved, the AI is on its way again: only a question still waiting is said to be.
    toast(getState().runSaveable ? 'Your edit is saved. The AI is still waiting for your answer.' : 'Your edit is saved.', 'success');
    return;
  }
  setState({ pendingSave });
  // Not written to the project's folder, or refused until the project is reopened: kept, saying why, to try again (or
  // to copy) like any edit whose save failed. One whose documents landed is saved.
  const save = saveKind(r.error);
  if (save === 'landed') {
    setState({ heldEdits: removeHeld(id) });
    return toast(r.error!.message, 'error');
  }
  if (save) return patchHeld(id, { phase: 'failed', attempt: undefined, writing: false, note: heldNote(r.error, save), save });
  // The request changed what the edit writes, or made what it is for: saved now, stopping the request would lose its
  // changes to it, so the edit waits for the request to end. Answered or stopped meanwhile, it just waits again.
  const why = ((r.error as { details?: unknown } | undefined)?.details as { held?: unknown } | undefined)?.held;
  patchHeld(id, {
    phase: 'waiting',
    attempt: undefined,
    writing: false,
    ...(why
      ? { waitsForEnd: true, note: r.error?.message }
      : r.error?.code === 'BUSY' || r.error?.code === 'CANCELLED'
        ? {}
        : { note: r.error?.message })
  });
}

/**
 * A rename held while the AI worked is saved now: its offer is made, shown in the page editor (saved once the author
 * has left it, it waits for them there).
 */
function landedRename(heldId: number, saved: ApplyResult, replaced: unknown): Partial<State> {
  const rename = heldById(heldId)?.rename;
  if (!rename) return {};
  // Replacing a title changed elsewhere meanwhile: labels with that title are as old as the ones with the author's.
  const also = typeof replaced === 'string' && replaced && replaced !== rename.from && replaced !== rename.to ? { also: replaced } : {};
  return { renameOffer: { ...savedRename(rename, saved), ...also } };
}

/**
 * Rename a page as the author typed it (from Pages or the inspector; called inside the typed edit's commitDraft), then
 * offer to bring along the labels that still say its old name. `from` is the title the author renamed: when the page
 * was renamed from it moments ago and that offer is still open, the labels still say the name before that one.
 */
export function renamePage(pageId: string, from: string, title: string): Promise<unknown> {
  const opening = getState().snapshot?.workspaceKey ?? '';
  const prev = getState().renameOffer;
  const open = prev && prev.opening === opening && prev.pageId === pageId && prev.to === from ? prev : null;
  const original = open?.from ?? from;
  const route = open?.route ?? getState().snapshot?.state.pages[pageId]?.route ?? '';
  const offer: PendingRename = { opening, pageId, from: original, to: title, route, carried: !!open };
  const operations: EditOperation[] = [{ type: 'page.update', pageId, title }];
  // commitOps takes the rename with its typed edit before it awaits anything: an edit held while the AI works carries
  // the offer, shown once it is saved and dropped with it. A rename the project refused is not held, and offers nothing.
  renaming = original === title ? null : offer;
  let saved: ReturnType<typeof commitOps>;
  try {
    saved = commitOps(operations, `Rename page ${from} to ${title}`);
  } finally {
    renaming = null;
  }
  // Saved once the author has left the page editor (the title field left for Site settings), the offer waits for them
  // there (#4085).
  return saved.then((r) => {
    if (r?.ok && original !== title && r.workspaceKey === opening && getState().snapshot?.workspaceKey === opening)
      setState({ renameOffer: savedRename(offer, r) });
  });
}

/**
 * Update the labels the author picked on a rename's offer, against the project they were read from (`revision`). One
 * that has moved on meanwhile (a save landing just before, a field committed by leaving it for the button) is read
 * again, quietly: the picked labels it still has, saying what they said, are updated there, once, while the page
 * still has the name offered. Otherwise the card shows what there is now to choose from. True once they are updated.
 * Answered only in the page editor, where the card shows; an answer on its way finishes if the author leaves meanwhile.
 */
export async function updateRenameLabels(
  offer: RenameOffer,
  picked: ReadonlyArray<Pick<RenameLabel, 'key' | 'text' | 'op'>>,
  revision: number
): Promise<boolean> {
  if (!picked.length || getState().renameOffer !== offer || !inPageEditor(getState())) return false;
  const label = (n: number) => (n === 1 ? 'Update label to match page title' : 'Update labels to match page title');
  // Followed until it is answered, so saving or leaving the project waits for the second try too.
  let done!: (o: ApplyOutcome) => void;
  trackApply(new Promise<ApplyOutcome>((r) => (done = r)));
  try {
    let r = await commitOps(
      picked.map((l) => l.op),
      label(picked.length),
      undefined,
      revision,
      { replanStale: true }
    );
    if (r && !r.ok) {
      const now = await api.project.snapshot().catch(() => null);
      const page =
        now && now.workspaceKey === offer.opening && Object.hasOwn(now.state.pages, offer.pageId)
          ? now.state.pages[offer.pageId]
          : undefined;
      const chose = new Map(picked.map((l) => [l.key, l.text]));
      // Renamed again, or a label rewritten meanwhile: not what the author said yes to.
      const still =
        now && page?.title === offer.to && getState().renameOffer === offer
          ? renameLabels(now.state, offer.pageId, offer.also ? [offer.from, offer.also] : offer.from).filter(
              (l) => chose.get(l.key) === l.text
            )
          : [];
      r = still.length
        ? await commitOps(
            still.map((l) => l.op),
            label(still.length),
            undefined,
            now!.revision,
            { replanStale: true }
          )
        : null;
    }
    if (!r?.ok) return false;
    if (getState().renameOffer === offer) setState({ renameOffer: null });
    return true;
  } finally {
    done({ ok: true });
  }
}

// Focus writing mode ends once the writer no longer shows its article: a post's preview, a page, the SEO view, Site
// settings, another article, the article deleted, the project closed (#3028). Entering the writer again starts without it.
useStore.subscribe((s) => {
  if (s.focusWriting && !focusWritingShown(s)) setState({ focusWriting: null });
});

// Leaving any workspace puts away a refusal said about a choice made there (#3107). A rename's offer stays, out of
// sight until the author is back in the page editor (RenameOffer.tsx, #4085).
useStore.subscribe((s, prev) => {
  if (activeWorkspace(s) === activeWorkspace(prev) || !s.toasts.some((t) => t.here)) return;
  setState({ toasts: s.toasts.filter((t) => !t.here) });
});

/**
 * Apply `operations` after the edits they need first, as one batch and one undo step, against the revision the
 * edit was planned on. A batch that adds edits of its own is its own undo step, never merged into the last one.
 */
export function applyWith(edit: PendingEdit | undefined, operations: EditOperation[], label: string, coalesceKey?: string) {
  if (!edit) return applyOps(operations, label, coalesceKey);
  return applyOps(
    [...edit.operations, ...operations],
    label,
    edit.operations.length || edit.separate ? undefined : coalesceKey,
    edit.expectedRevision
  );
}

/**
 * The Undo for a notification about one committed change (a `commitOps` result). It undoes that history entry, in
 * the project it was made in, and never whatever happens to be newest: when later edits leave it no way to do that
 * on its own, it says why and opens History at the entry. None when the change made no history entry, or its
 * project is no longer the one open.
 */
/**
 * Resolves once the editor shows the project at `revision` or later (true), or after a moment without it (false): a
 * change made outside an apply (a design just made, a component imported) is shown before anything acts on it. Another
 * project open (or none) never shows it: false at once.
 */
export function shownAt(revision: number, workspaceKey: string, ms = 3000): Promise<boolean> {
  const ok = () => {
    const s = getState().snapshot;
    return !!s && s.workspaceKey === workspaceKey && s.revision >= revision;
  };
  if (ok()) return Promise.resolve(true);
  if (getState().snapshot?.workspaceKey !== workspaceKey) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      stop();
      clearTimeout(timer);
      resolve(v);
    };
    const stop = useStore.subscribe(() => {
      if (ok()) done(true);
      else if (getState().snapshot?.workspaceKey !== workspaceKey) done(false);
    });
    const timer = setTimeout(() => done(ok()), ms);
  });
}

// ---------------------------------------------------------------------------
// An Undo that brings back what Delete took selects it again (#4199), as Delete let it go.
// ---------------------------------------------------------------------------

/**
 * A deletion made in this window: its History entry and the revision it landed at (null while it is on its way), what
 * it took, and what stood for that as selected.
 */
interface Deletion {
  workspaceKey: string;
  entryId: string | null;
  revision: number | null;
  owner: OwnerRef;
  ids: string[];
  selection: ElementRef;
  layerSet: LayerSet | null;
}
/** The deletions an Undo can still take back: those on their way, and those History still holds for the opening shown. */
let deletions: Deletion[] = [];

/**
 * Note a deletion as it is sent (lib/actions deleteSelection, deleteLayers): an Undo of it selects what it brings back,
 * as `selection` and `layerSet` (the layers selected together, the same one leading). It is noted before it lands, since
 * the editor can show it, and the author press Undo, before its reply comes. Call what this returns with its reply once
 * it lands, or with nothing when it does not.
 */
export function noteDeletion(
  workspaceKey: string,
  what: Omit<Deletion, 'workspaceKey' | 'entryId' | 'revision'>
): (landed?: { entryId?: string; revision: number }) => void {
  const mine: Deletion = { workspaceKey, entryId: null, revision: null, ...what };
  deletions.push(mine);
  return (landed) => {
    if (!landed?.entryId) {
      // No Undo takes back what never landed: one following it goes too.
      deletions = deletions.filter((d) => d !== mine);
      restoring = restoring.filter((r) => r.deletion !== mine);
      return;
    }
    mine.entryId = landed.entryId;
    mine.revision = landed.revision;
    // What History has let go of (a redo branch replaced, the oldest past its limit), or another opening's, goes: judged
    // only by a History shown since it landed, which one still catching up has not heard of.
    const snap = getState().snapshot;
    const held = new Set(snap?.history?.entries.map((e) => e.id));
    deletions = deletions.filter(
      (d) =>
        d.workspaceKey === snap?.workspaceKey &&
        (d.entryId === null || d.revision === null || snap.revision < d.revision || held.has(d.entryId))
    );
  };
}

/**
 * An Undo of a deletion on its way: what it brings back is selected in the update that shows it (shownUpdate), unless
 * the author picked something else (or a slot) after it was sent. `picked`: what was selected when it was sent, or
 * what an Undo before it selected since; `sent`: the revision shown then; `revision`: its reply's, once that has come.
 */
interface Restoring {
  deletion: Deletion;
  picked: Pick<State, 'selection' | 'layerSet' | 'slotTarget'>;
  sent: number;
  revision: number | null;
}
/** In the order sent: a notice's Undo can be clicked while a press of Undo is on its way. */
let restoring: Restoring[] = [];

const deletedBack = (d: Deletion, state: ProjectState) => {
  const tree = treeFor(state, d.owner);
  return !!tree && d.ids.every((id) => Object.hasOwn(tree.nodes, id));
};
/** Whether everything `d` took is gone from `state`: only then can an Undo of it bring it back. */
const deletedAll = (d: Deletion, state: ProjectState) => {
  const tree = treeFor(state, d.owner);
  return !tree || !d.ids.some((id) => Object.hasOwn(tree.nodes, id));
};

/**
 * Follow an Undo of History entries `entryIds` (newest first: one, or several sent together, #5305), sent with `before`
 * shown, when it takes back deletions made here: noted with those entries, or else any still on its way with what it
 * took gone from `before` (an Undo pressed as soon as one showed, the newest change). It shows as what was deleted
 * coming back, which can come before its reply: an Undo of an older deletion from its notice puts it back as a new
 * change, which History knows only by its revision. One that brings nothing back (an entry the project did not take
 * after all) is let go once its reply's revision shows.
 */
function followRestore(before: ProjectSnapshot | null, entryIds: readonly string[], run: Promise<ApplyResult | null | undefined>) {
  if (!before) return;
  const here = deletions.filter((d) => d.workspaceKey === before.workspaceKey && deletedAll(d, before.state));
  // Taken back in turn, the newest first, each selecting what it brings back: the oldest stays selected, as when they
  // are pressed one at a time.
  const noted = entryIds.flatMap((id) => here.filter((d) => d.entryId === id));
  // Several on their way are each followed, the newest first: those an Undo brings back together are selected in turn,
  // so the one sent first, which took all of it (a later one asked for what it was already taking), is what stays.
  const followed = noted.length ? noted : here.filter((d) => d.entryId === null).reverse();
  const s = getState();
  for (const deletion of followed) {
    const mine: Restoring = {
      deletion,
      picked: { selection: s.selection, layerSet: s.layerSet, slotTarget: s.slotTarget },
      sent: before.revision,
      revision: null
    };
    restoring.push(mine);
    const drop = () => void (restoring = restoring.filter((r) => r !== mine));
    void run.then((r) => {
      if (!restoring.includes(mine)) return;
      if (!r?.ok) return drop();
      mine.revision = r.revision;
      // Shown already without bringing it back (what came back is selected as it shows), or its project left: done.
      const now = getState().snapshot;
      if (now?.workspaceKey !== deletion.workspaceKey || now.revision >= r.revision) drop();
    }, drop);
  }
}

/**
 * What the Undo followed brings back selected, as `snap` shows it in the editor's `view` (the page shown, kept valid
 * with it), while what is selected (`now`) is still what was when it was sent. Only where the author edits it: its page
 * on the canvas with nothing in front of it, or the component or layout being edited. Null when not, which leaves the
 * selection as it is (one on another page is offered by its notice, #903).
 */
function restoredSelection(
  r: Restoring,
  now: Restoring['picked'],
  view: State,
  snap: ProjectSnapshot
): Pick<State, 'selection' | 'layerSet'> | null {
  const { deletion: d, picked } = r;
  if (now.selection !== picked.selection || now.layerSet !== picked.layerSet || now.slotTarget !== picked.slotTarget) return null;
  if (snap.workspaceKey !== d.workspaceKey || view.mode !== 'edit' || activeWorkspace(view)) return null;
  // A theme component shown over the canvas from the Components tab (#3470), or Component Studio's board, puts what is
  // under it out of reach (lib/component-open, Editor's Escape).
  if (view.componentPreview && view.leftTab === 'components' && view.componentPreview.opening === snap.workspaceKey) return null;
  if (view.definitionMode?.studio?.board) return null;
  const shown = view.definitionMode
    ? { kind: 'component', id: view.definitionMode.definitionId }
    : view.templateMode
      ? templateOwner(view.templateMode)
      : { kind: 'page', id: view.pageId };
  if (shown.kind !== d.owner.kind || shown.id !== d.owner.id) return null;
  if (!deletedBack(d, snap.state) || !refExists(snap.state, d.selection)) return null;
  return { selection: d.selection, layerSet: d.layerSet };
}

/**
 * The editor's update for a project update of the opening it shows (App's `project:changed`): the snapshot, with the
 * current page, the one editing everywhere returns to, and the selection kept valid in the same update, so nothing is
 * ever shown or sent for what has gone. A selection whose page, element, part or list item went (an Undo took it away)
 * goes with it, so a Redo that brings it back never leaves it selected, and acted on, while the author has moved on; a
 * component edited everywhere that went ends that mode (#196). What an Undo of a deletion made here brings back is
 * selected in that same update (#4199), so a key pressed as soon as it shows acts on it.
 */
export function shownUpdate(raw: ProjectSnapshot, s: State = getState()): Partial<State> {
  // As the role the author views the editor as shows it (#5206): their own snapshot otherwise.
  const snap = viewedSnapshot(raw, s.viewAs);
  const view = keepViewValid(snap.state, s);
  // A new element selected as the canvas shows it, its save still on its way (lib/stand-ins): an update that does not
  // have it yet (another change landing first) keeps it, on the page it was made on.
  if (
    view.selection === null &&
    earlyPending(s.selection) &&
    view.pageId === s.pageId &&
    view.definitionMode === s.definitionMode &&
    (!('templateMode' in view) || view.templateMode === s.templateMode)
  )
    delete view.selection;
  let update: Partial<State> = { snapshot: snap, runtime: snap.runtime, ...view, ...keepSeoSubject(snap.state, s.seoSubject) };
  if (!restoring.length) return update;
  let now: Restoring['picked'] = { selection: s.selection, layerSet: s.layerSet, slotTarget: s.slotTarget };
  for (const r of restoring) {
    const back = snap.workspaceKey === r.deletion.workspaceKey && snap.revision > r.sent && deletedBack(r.deletion, snap.state);
    // Not shown yet; or shown (by its reply's revision) without bringing it back; or its project left.
    if (!back && snap.workspaceKey === r.deletion.workspaceKey && (r.revision === null || snap.revision < r.revision)) continue;
    restoring = restoring.filter((x) => x !== r);
    const sel = back ? restoredSelection(r, now, { ...s, ...update }, snap) : null;
    if (!sel) continue;
    update = { ...update, ...sel };
    // What it selected is no choice of the author's: an Undo still on its way goes on from it.
    const after = { selection: sel.selection, layerSet: sel.layerSet, slotTarget: null };
    const was = now;
    for (const o of restoring)
      if (o.picked.selection === was.selection && o.picked.layerSet === was.layerSet && o.picked.slotTarget === was.slotTarget)
        o.picked = after;
    now = after;
  }
  return update;
}

export function undoAction(r: { entryId?: string; revision: number; workspaceKey: string }): Toast['action'] {
  const { entryId, workspaceKey } = r;
  if (!entryId || !workspaceKey || getState().snapshot?.workspaceKey !== workspaceKey) return undefined;
  // History opens at the entry only while its project is still the one open.
  const history = {
    label: 'History',
    opening: workspaceKey,
    run: () => {
      if (getState().snapshot?.workspaceKey === workspaceKey) setState({ modal: { kind: 'history', entryId } });
    }
  };
  return {
    label: 'Undo',
    undoes: { entryId, workspaceKey, revision: r.revision },
    run: () => {
      const before = getState().snapshot;
      const sentFrom = placeSent();
      const run = trackHistory(() => api.project.undoEntry(entryId, workspaceKey));
      // A deletion's notice brings back what it took selected (#4199), as Undo does.
      if (before?.workspaceKey === workspaceKey) followRestore(before, [entryId], run);
      void run.then(
        (res) => {
          if (!res.ok)
            toast(res.error?.message ?? 'That change could not be undone.', 'error', res.error?.code === 'CONFLICT' ? history : undefined);
          // Its notice has gone with the click: one on another page by now says where it was undone (#903).
          else if (before?.workspaceKey === workspaceKey) {
            void noticeElsewhere('undo', res, before, before.history?.entries.find((e) => e.id === entryId)?.label);
            void showHistoryChange(res, before, sentFrom);
          }
        },
        () => toast('That change could not be undone.', 'error', history)
      );
    }
  };
}

/** Whether a notification's Undo still has its change to undo: same project, and the entry is still applied. */
export function undoAvailable(t: UndoTarget, snap: ProjectSnapshot | null): boolean {
  if (!snap || snap.workspaceKey !== t.workspaceKey) return false;
  if (snap.revision < t.revision) return true;
  return snap.history.entries.some((e) => e.id === t.entryId && e.applied);
}

/** What became of an edit committed with commitIfUnchanged. `where` names what it writes ("Split hero on Home"). */
export type CheckedOutcome =
  | { kind: 'applied'; where: string }
  /** Checked only (`checkOnly`): every field it writes still holds what it held, and nothing was written. */
  | { kind: 'unchanged'; where: string }
  /** Something it writes was edited meanwhile: applying it would replace that newer edit. */
  | { kind: 'changed'; where: string }
  /** What it writes was removed meanwhile: `what` says what is missing ("list item", "element", "page"). */
  | { kind: 'gone'; what: string; where: string }
  /** The project is busy: the AI is working on it, or (with `message`) the project said why it is locked. */
  | { kind: 'busy'; message?: string }
  /** The project it was asked for in is no longer open. */
  | { kind: 'closed' }
  /** Not saved. `refused`: the project turned the change itself down (it is not valid), before saving any of it. */
  | { kind: 'failed'; message: string; refused?: true };

interface CheckedCommit {
  base: ProjectSnapshot;
  checkOnly: boolean;
  /** What was typed for it, read as unsent while it waits its turn (see inTurn). */
  unsent: UnsentText | null;
  outcome: Promise<CheckedOutcome> | null;
}
/** The commit in progress in commitIfUnchanged: commitOps checks the edit it is handed. */
let checked: CheckedCommit | null = null;

/**
 * Whether an edit made now is one commitIfUnchanged checks (an import placed as it lands): checked field by field in
 * its turn, it is sent at no revision of its caller's, which its turn may already have moved past.
 */
export const inCheckedCommit = () => checked !== null;

/**
 * Commit an edit the author asked for earlier, once the work it waited on (an import) has finished, wherever the
 * author is by then. `commit` calls the change handler of the field the edit was asked for, kept from that moment,
 * so the edit goes to that field and never to whatever is selected now. `base` is the project as that field's
 * editor showed it then. The edit applies only in the same opening of the project, and only while every field it
 * writes still holds what it held in `base`: it never replaces a newer edit, and never lands on something removed
 * meanwhile. With `checkOnly`, the edit names the field and is checked the same way, but not written (the field
 * already holds what was asked for). One edit per commit. The caller follows the work as a save in flight, from
 * where it began. It takes its turn with the opening's typed saves; `unsent` is what was typed for it, offered back to
 * copy while it waits.
 */
export function commitIfUnchanged(
  base: ProjectSnapshot,
  commit: () => unknown,
  opts: { checkOnly?: boolean; unsent?: UnsentText } = {}
): Promise<CheckedOutcome> {
  const prev = checked;
  const c: CheckedCommit = { base, checkOnly: !!opts.checkOnly, unsent: opts.unsent ?? null, outcome: null };
  checked = c;
  try {
    commit();
  } catch (e) {
    c.outcome ??= Promise.resolve({ kind: 'failed', message: errorText(e) });
  } finally {
    checked = prev;
  }
  return c.outcome ?? Promise.resolve({ kind: 'failed', message: 'That change could not be made.' });
}

function applyChecked(
  c: CheckedCommit,
  operations: EditOperation[],
  label: string,
  history: { coalesceKey?: string; steps?: string[] },
  expectedRevision?: number
): Promise<(ApplyResult & { workspaceKey: string }) | null> {
  // One edit per commit: a second one is never applied, checked or not.
  if (c.outcome) return Promise.resolve(null);
  let result: (ApplyResult & { workspaceKey: string }) | null = null;
  const run = () =>
    checkAndApply(c, operations, label, history, expectedRevision, (r) => (result = { ...r, workspaceKey: c.base.workspaceKey }));
  // Takes its turn with the opening's typed saves (inTurn): a post's text saved as its fields save as the author pauses
  // would otherwise refuse them, or be refused by them, as stale until the tries run out (#3138). A check waits its turn
  // too, so it reads the project as the edits committed before it left it. Text waiting its turn is offered back to copy
  // if a live session's host ends it meanwhile.
  c.outcome = inTurn(c.base.workspaceKey, run, c.unsent);
  return c.outcome.then(() => result);
}

async function checkAndApply(
  c: CheckedCommit,
  operations: EditOperation[],
  label: string,
  history: { coalesceKey?: string; steps?: string[] },
  expectedRevision: number | undefined,
  done: (result: ApplyResult) => void
): Promise<CheckedOutcome> {
  const { base } = c;
  const reads = readFields(base.state, operations);
  if (!reads || reads.some((r) => !r.found)) return { kind: 'failed', message: 'That change could not be checked.' };
  const before = reads.map((r) => (r.found ? r.value : undefined));
  // Checked first against the project as this window has it. That copy can be behind: a refusal is made only
  // after checking the project itself, and a write sent from a copy that was behind is refused and checked again.
  let snap = getState().snapshot;
  let fresh = false;
  // A save of this window's own, ahead in turn, has landed and the window has not heard of it yet: checked on the
  // project's own copy, which has it, so the write is not sent on a revision already behind (see writeTyped).
  if (snap?.workspaceKey === base.workspaceKey && (latestOwnSave.get(base.workspaceKey) ?? -1) > snap.revision) {
    try {
      snap = await api.project.snapshot();
      fresh = true;
    } catch {
      // Checked on this window's copy: a write it is behind for is refused as stale, and checked again then.
    }
  }
  for (let tries = 0; ;) {
    if (!snap || snap.workspaceKey !== base.workspaceKey) return { kind: 'closed' };
    const check = checkHeld(snap.state, operations, before);
    const where = whereOf(check.kind === 'gone' ? base.state : snap.state, operations[0]);
    const refusal: CheckedOutcome | null = snap.aiBusy
      ? { kind: 'busy' }
      : check.kind === 'gone'
        ? { kind: 'gone', what: check.what, where }
        : // Edits planned against a revision (a section's new ID before the link to it) hold only for that revision.
          check.kind === 'changed' || (expectedRevision !== undefined && snap.revision !== expectedRevision)
          ? { kind: 'changed', where }
          : null;
    if (refusal && fresh) return refusal;
    // Nothing is written to refuse a check made on a copy that is behind, so it is made on the project's own.
    if (!refusal && c.checkOnly && fresh) return { kind: 'unchanged', where };
    if (!refusal && !c.checkOnly) {
      // Sent with what was typed for it, which a live session's host ending meanwhile offers back (see sendTyped).
      const r = await sendEdit(
        { operations, expectedRevision: snap.revision },
        { label, ...history, opening: base.workspaceKey },
        c.unsent?.text
      ).catch((e: unknown) => ({ ok: false as const, revision: 0, error: { code: 'FAILED' as const, message: errorText(e) } }));
      if (r.ok) {
        // The author's own save: a typed save in turn after it reads the project's own copy rather than spend a try.
        latestOwnSave.set(base.workspaceKey, Math.max(r.revision, latestOwnSave.get(base.workspaceKey) ?? -1));
        recordOwnRevision(base.workspaceKey, r.revision);
        done(r);
        return { kind: 'applied', where };
      }
      if (r.error?.code === 'BUSY') return { kind: 'busy', message: r.error.message };
      if (r.error?.code !== 'STALE_REVISION' || ++tries > 2)
        return {
          kind: 'failed',
          message: refusalNote(r.error, 'That change could not be applied.'),
          ...(r.error?.code === 'VALIDATION_FAILED' || r.error?.code === 'INVALID_ARGUMENT' ? { refused: true as const } : {})
        };
    }
    try {
      snap = await api.project.snapshot();
      fresh = true;
    } catch (e) {
      return { kind: 'failed', message: errorText(e) };
    }
  }
}

let providersRequest = 0;

/**
 * Read the providers' status again (what is set up, and what the local server last showed). Only the latest
 * request's answer is kept, whichever part of the app asked; a failure leaves the status as it was.
 */
const settingsSavedListeners = new Set<() => void>();
/** Told after each settings change main saved to disk, which also saves anything it held in memory only. */
export function onSettingsSaved(listener: () => void): () => void {
  settingsSavedListeners.add(listener);
  return () => settingsSavedListeners.delete(listener);
}

/**
 * Save a settings change and show what main kept. While it is being saved the composer sends nothing, since the message
 * would name the provider and model from before it and main would refuse it as moved (#954). Main can take a change in
 * memory and then fail to write it to disk, so after a failure the settings are read back from main.
 */
export async function saveSettings(patch: SettingsPatch): Promise<AppSettings> {
  setState({
    settingsSaving: getState().settingsSaving + 1,
    ...(patch.ai?.enabled === false ? { aiTurnedOff: getState().aiTurnedOff + 1 } : {})
  });
  try {
    const settings = await api.app.setSettings(patch);
    setState({ settings });
    for (const saved of settingsSavedListeners) saved();
    return settings;
  } catch (e) {
    // Only the provider, model and local server are taken from it, which the composer names to main, whether AI
    // features are on, which main admits requests by (#3385), and automatic routing and its frontier model, which
    // decide whether a paid provider may be sent a request (#3866), and Git snapshots, by which main decides where the
    // next version is saved (#4218): those never show other than what main holds. The rest shows what is saved.
    const held = await api.app.getSettings().catch(() => null);
    const shown = getState().settings;
    if (held && shown)
      setState({
        settings: {
          ...shown,
          gitSnapshots: held.gitSnapshots,
          liveRelayUrl: held.liveRelayUrl,
          ai: {
            ...shown.ai,
            enabled: held.ai.enabled,
            provider: held.ai.provider,
            models: held.ai.models,
            routing: held.ai.routing,
            frontier: held.ai.frontier,
            // Whether new images go to a model for their alt text (#4269) shows as main holds it too.
            autoAltText: held.ai.autoAltText ?? null,
            local: { ...shown.ai.local, baseURL: held.ai.local.baseURL }
          }
        }
      });
    throw e;
  } finally {
    setState({ settingsSaving: getState().settingsSaving - 1 });
    // Each change can change what Chat shows (the provider, the local server, its model or its last check).
    void refreshProviders();
  }
}

/** Providers' status as an answer just gave it: kept, and any older read still under way is dropped. */
export function setProviders(providers: ProviderStatus[]) {
  providersRequest++;
  setState({ providers });
}

export function refreshProviders(): Promise<void> {
  const id = ++providersRequest;
  return Promise.resolve()
    .then(() => api.ai.providers())
    .then(
      (providers) => {
        if (id === providersRequest) setState({ providers });
      },
      () => undefined
    );
}

/** The run fields of state `s` (see `aiRuns`). */
type RunFields = Pick<State, 'aiRuns' | 'runStatus' | 'activeRunId' | 'runMode' | 'runConversationId' | 'runSaveable' | 'runCapturing'>;

/**
 * Mark the threads main says have something new to read (#5169), as a list of conversations reads them: kept across a
 * reload of this window, and for a request whose end it never heard. The thread on screen is being read.
 */
export function noteUnread(list: readonly { id: string; unread?: true }[]) {
  const s = getState();
  const add = list.filter((c) => c.unread && c.id !== s.conversation?.id && !s.chatUnread[c.id]).map((c) => c.id);
  if (add.length) setState({ chatUnread: { ...s.chatUnread, ...Object.fromEntries(add.map((id) => [id, true as const])) } });
}

/**
 * `runs` as the store keeps them (#5167): the registry, and the app-wide run fields showing the request that holds the
 * app, the one that may change the site, or else a question going. None going leaves them empty: one waiting its turn
 * (#5169) holds nothing, and is shown only in its own thread (shownRun).
 */
export function projectRuns(runs: Record<string, RunState>): RunFields {
  // A variation's request (#5176) works on its own draft: it holds nothing, and shows only in its own thread too.
  const all = Object.values(runs).filter((r) => r.status !== 'queued' && r.target !== 'draft');
  const run = all.find((r) => r.mode !== 'ask') ?? all[0];
  if (!run)
    return {
      aiRuns: runs,
      runStatus: null,
      activeRunId: null,
      runMode: null,
      runConversationId: null,
      runSaveable: false,
      runCapturing: false
    };
  const ask = run.mode === 'ask';
  return {
    aiRuns: runs,
    runStatus: run.status,
    activeRunId: run.runId,
    runMode: ask ? 'ask' : 'edit',
    runConversationId: run.conversationId,
    runSaveable: !ask && run.status === 'awaiting-input' && !!run.saveable,
    runCapturing: !ask && !!run.capturing
  };
}

/**
 * The requests `s` tracks: its registry, with the one holding the app as its run fields show it. Kept through
 * projectRuns, the two always agree; a state whose run fields were set on their own (a restored or seeded one) is
 * read by those fields: none named means none going.
 */
function trackedRuns(s: Omit<RunFields, 'aiRuns' | 'runSaveable' | 'runCapturing'> & Partial<RunFields>): Record<string, RunState> {
  const id = s.activeRunId;
  // None holding the app: only requests waiting their turn (#5169), which the run fields never show, may be tracked.
  if (!id || !s.runStatus)
    return Object.fromEntries(Object.entries(s.aiRuns ?? {}).filter(([, r]) => r.status === 'queued' || r.target === 'draft'));
  return {
    ...s.aiRuns,
    [id]: {
      runId: id,
      status: s.runStatus,
      mode: s.runMode === 'ask' ? 'ask' : 'edit',
      conversationId: s.runConversationId ?? '',
      ...(s.runSaveable ? { saveable: true } : {}),
      ...(s.runCapturing ? { capturing: true } : {})
    }
  };
}

/** Request `runId` as `s` tracks it, going or waiting its turn (#5169), or null when it tracks none by that ID. */
/** Where the composer was asked to try its message as variations (#5176): this opening of the project, this conversation. */
export const variationsKey = (s: Pick<State, 'snapshot' | 'conversation'>): string | null =>
  s.snapshot?.workspaceKey && s.conversation ? `${s.snapshot.workspaceKey}\n${s.conversation.id}` : null;

/** Whether the composer's message is tried as variations (#5176): asked in the conversation open now, in this opening. */
export const variationsArmed = (s: Pick<State, 'snapshot' | 'conversation' | 'chatVariations'>): boolean =>
  s.chatVariations !== null && s.chatVariations === variationsKey(s);

export const trackedRun = (s: Parameters<typeof trackedRuns>[0], runId: string): RunState | null => {
  const runs = trackedRuns(s);
  return Object.hasOwn(runs, runId) ? runs[runId] : null;
};

/** The requests going, if any, filed in no thread now: their project closed, so they show in none of the next one's. */
export const detachedRun = (): Partial<State> => {
  const runs = trackedRuns(getState());
  const ids = Object.keys(runs);
  return ids.length ? projectRuns(Object.fromEntries(ids.map((id) => [id, { ...runs[id], conversationId: '' }]))) : {};
};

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

/**
 * `ends` after status event `e` of a request (`was`: how it was tracked): its end recorded against its conversation
 * (`terminal`), or, as another request is filed in that conversation, the end before it let go of. A request filed in no
 * conversation (its project closed) changes nothing, nor does a question, which changes no design.
 */
function runEndsAfter(ends: Record<string, RunEnd>, e: AiEvent, terminal: boolean, was: RunState | null): Record<string, RunEnd> {
  const id = e.conversationId;
  if (!id || was?.conversationId === '' || (e.mode ?? was?.mode) === 'ask') return ends;
  if (terminal) return { ...ends, [id]: { runId: e.runId, status: e.status! } };
  if (!Object.hasOwn(ends, id)) return ends;
  const { [id]: _replaced, ...rest } = ends;
  return rest;
}

/** Requests that have ended, newest last: nothing they send after their end (their final message aside) runs them again. */
const endedRuns: string[] = [];
const ENDED_KEPT = 20;
/**
 * Requests a read let go of as main no longer had them (showConversation), newest last, as they were tracked: main's
 * read can reach this window before a status main sent earlier, so a request's end may arrive after the read that
 * left it out, and is still that request's end (its outcome, the edits held for it).
 */
const droppedRuns = new Map<string, RunState>();

/**
 * Status is each run's own (#5167): it says which request runs, and in which conversation, whichever one is on screen
 * (main sends it from the moment a request starts), and changes that request's record alone. Messages and text change
 * only the conversation they name, and only while it is on screen.
 */
export function applyAiEvent(e: AiEvent) {
  const s = getState();
  if (e.kind === 'status') {
    for (const touched of statusReads) touched.add(e.runId);
    if (endedRuns.includes(e.runId)) return;
    const terminal = ['completed', 'partial', 'no-changes', 'cancelled', 'failed', 'conflicted'].includes(e.status!);
    const runs = { ...trackedRuns(s) };
    const was = Object.hasOwn(runs, e.runId) ? runs[e.runId] : (droppedRuns.get(e.runId) ?? null);
    droppedRuns.delete(e.runId);
    // How it ended, kept for its conversation; or another request filed there, which the end before it no longer speaks for.
    const before = s.aiRunEnds ?? {};
    const after = runEndsAfter(before, e, terminal, was);
    const ends = after !== before ? { aiRunEnds: after } : {};
    if (terminal) {
      endedRuns.push(e.runId);
      if (endedRuns.length > ENDED_KEPT) endedRuns.shift();
      // The end of a request this window does not track ends none of those it does: each request ends only itself. Its
      // thread still has something new to read (one that ended before a reloaded window heard of it, #5169), and it is
      // still how that thread's last request ended.
      if (!was && Object.keys(runs).length) {
        const unread =
          e.status !== 'cancelled' && e.conversationId && e.conversationId !== s.conversation?.id
            ? { chatUnread: { ...s.chatUnread, [e.conversationId]: true as const } }
            : {};
        if (Object.keys(unread).length || Object.keys(ends).length) setState({ ...unread, ...ends });
        return;
      }
    }
    // A question never changes the site, so edits typed while it runs are not held or checked against it. Nor does an
    // edit waiting its turn (#5169), or one cancelled before it started: neither ever held the project.
    const ask = e.mode === 'ask';
    // Nor does a variation's (#5176), which edits a draft of its own.
    const draft = e.target === 'draft' || was?.target === 'draft';
    const neverStarted = e.status === 'queued' || (terminal && was?.status === 'queued');
    if (!ask && !draft && !neverStarted) aiEpoch++;
    // A request whose project closed mid-run (tagged with no conversation) ends for no project open now.
    const detached = e.conversationId === '' || was?.conversationId === '';
    // Follow-ups queued behind a request the author stops are theirs to send once they have seen how it ended: the
    // request can still finish cleanly after Stop is pressed (#1998, #4540).
    const stopped = e.status === 'stopping' ? pauseQueuesAfter(s.chatQueue, e.runId, QUEUE_STOPPED) : s.chatQueue;
    // A request that ended in a thread other than the one on screen has something new there to read (#4546); one the
    // author stopped has nothing they haven't seen.
    const unread =
      terminal && !detached && e.status !== 'cancelled' && e.conversationId && e.conversationId !== s.conversation?.id
        ? { chatUnread: { ...s.chatUnread, [e.conversationId]: true as const } }
        : {};
    if (terminal) delete runs[e.runId];
    else
      runs[e.runId] = {
        runId: e.runId,
        status: e.status!,
        mode: ask ? 'ask' : 'edit',
        conversationId: detached ? '' : e.conversationId,
        ...(!ask && e.status === 'awaiting-input' && e.saveable ? { saveable: true } : {}),
        ...(!ask && e.capturing ? { capturing: true } : {}),
        ...(e.status === 'queued' && typeof e.position === 'number' ? { position: e.position } : {}),
        ...(draft ? { target: 'draft' as const } : {})
      };
    // A held edit Save now refused because this request changed what it writes no longer waits on it once it has ended,
    // and no other request that may change the site is going.
    const ended =
      terminal &&
      !ask &&
      !draft &&
      !neverStarted &&
      !Object.values(runs).some((r) => r.mode !== 'ask' && r.status !== 'queued' && r.target !== 'draft') &&
      s.heldEdits.some((h) => h.waitsForEnd)
        ? { heldEdits: s.heldEdits.map((h) => (h.waitsForEnd ? { ...h, waitsForEnd: undefined, note: undefined } : h)) }
        : {};
    setState({
      ...projectRuns(runs),
      ...ends,
      ...(terminal
        ? { ...ended, ...unread, ...(ask || draft || detached || neverStarted ? {} : { aiOutcome: { run: e.status!, runId: e.runId } }) }
        : stopped !== s.chatQueue
          ? { chatQueue: stopped }
          : {})
    });
    // What the request learned about a local server (it answered, or it is down), or about the free SiteOrigin tier (it
    // answered, or its allowance is used up), is what Chat and Settings show next, whichever model the chat used.
    if (terminal) void refreshProviders();
    return;
  }
  const conv = s.conversation;
  // Why a request ended, and whether it left what was asked unfinished, as its turn's result says (#5402), whichever
  // conversation shows: kept with that end while it is still its conversation's last.
  const end = e.kind === 'message' && e.message?.role === 'assistant' && e.message.result ? s.aiRunEnds?.[e.conversationId] : undefined;
  if (end && end.runId === e.runId) {
    const result = e.message!.result!;
    const summary = typeof result.summary === 'string' ? result.summary.trim() : '';
    const told: RunEnd = { ...end, ...(summary ? { summary } : {}), ...(result.incomplete ? { incomplete: true as const } : {}) };
    if (told.summary !== end.summary || told.incomplete !== end.incomplete)
      setState({ aiRunEnds: { ...s.aiRunEnds, [e.conversationId]: told } });
  }
  // The conversation is still being read for (showConversation): what it says now is read again once it shows.
  if (showing && e.conversationId === showing.id) showing.missed = true;
  // A run's messages belong to the conversation it was filed in: one shown in any other thread (or from a project
  // closed mid-run, tagged with none) would look sent there while being saved elsewhere.
  if (!conv || e.conversationId !== conv.id) return;
  if (e.kind === 'open-page') {
    // The page the author asked to go to (#1357), opened as Pages opens it: only while that request is the one running,
    // and only if the page is still in the site this window shows.
    const pageId = e.pageId;
    if (pageId && trackedRun(s, e.runId) && s.snapshot && Object.hasOwn(s.snapshot.state.pages, pageId)) pageOpener?.(pageId);
    return;
  }
  if (e.kind === 'open-editor') {
    // An entry, a section or an editor view the author asked for (#1406), on the same terms as a page, checked again
    // after anything the opening waits for (an entry open in the writer saving its text first).
    const opening = e.opening;
    const key = s.snapshot?.workspaceKey;
    const still = () => {
      const now = getState();
      return (
        !!opening &&
        !!now.snapshot &&
        now.snapshot.workspaceKey === key &&
        now.conversation?.id === e.conversationId &&
        (trackedRun(now, e.runId)?.status ?? 'stopping') !== 'stopping' &&
        openingInSite(now.snapshot.state, opening)
      );
    };
    if (opening && still()) editorOpener?.(opening, still);
    return;
  }
  if (e.kind === 'compacted') {
    // The request compacted the conversation before it went (#4543): the log marks where.
    if (Array.isArray(e.compactions)) setState({ conversation: { ...conv, compactions: e.compactions } });
    return;
  }
  if (e.kind === 'message' && e.message) {
    const msgs = [...conv.messages];
    const i = msgs.findIndex((m) => m.id === e.message!.id);
    if (i >= 0) msgs[i] = e.message;
    else msgs.push(e.message);
    shownWhole?.add(e.message.id);
    setState({ conversation: { ...conv, messages: msgs, ...(typeof e.title === 'string' && e.title ? { title: e.title } : {}) } });
  } else if (e.kind === 'text') {
    // A request that has ended sent its text whole in its final message: nothing after that is a piece of it.
    if (endedRuns.includes(e.runId)) return;
    // The turn's text whole, or the piece it gained after exactly the text this window was sent before (`at`). A piece
    // that does not follow the text shown here means something was missed on the way (the window was reloaded
    // mid-reply): main holds the turn, so the conversation is read from there, and the pieces after that follow it.
    const piece = e.text ?? '';
    let found = false;
    let lost = false;
    const msgs = conv.messages.map((m): ChatMessage => {
      if (m.runId !== e.runId || m.role !== 'assistant') return m;
      found = true;
      if (e.at === undefined) {
        shownWhole?.add(m.id);
        return { ...m, text: piece };
      }
      if (typeof m.text !== 'string' || m.text.length !== e.at) {
        lost = true;
        return m;
      }
      // A piece that follows what is shown makes this copy as new as main's: a read under way is no newer.
      shownWhole?.add(m.id);
      return { ...m, text: m.text + piece };
    });
    // Text for a turn this window does not show at all is as lost as a piece that does not fit.
    if (lost || !found) return catchUpConversation(conv.id, s.snapshot?.workspaceKey);
    setState({ conversation: { ...conv, messages: msgs } });
  }
}

/** The opening and conversation being read again from main, after text arrived that did not follow what is shown. */
let catchingUp: { key: string; again: boolean } | null = null;
/**
 * While a read is under way, the messages main has sent whole since it began (a message, a turn's whole text): this
 * window's copy of those is as new as the answer, or newer (a turn's final message), so it is kept over main's.
 */
let shownWhole: Set<string> | null = null;

/**
 * For each conversation read under way (showConversation), the runs whose status arrived meanwhile: what the read says
 * of those is older than what the window has now.
 */
const statusReads = new Set<Set<string>>();
/** The conversation showConversation is reading, and whether events for it arrived meanwhile (with nothing to land in). */
let showing: { id: string; missed: boolean } | null = null;

/**
 * Show conversation `fallback.id` of opening `opening` as main has it now, with the request running in it, if any: a
 * window reloaded mid-run has neither its newest text nor the run's status, which is sent only when it changes. Shown
 * with what `extra()` gives then, and only while `current()` says the restore that asked is still the latest. `fallback` is shown when
 * it cannot be read. Events for it that arrive meanwhile have nothing to land in, so it is read again once it shows.
 */
export async function showConversation(
  fallback: Conversation,
  opening: string,
  current: () => boolean,
  extra: () => Partial<State> = () => ({})
): Promise<void> {
  const id = fallback.id;
  const mine = { id, missed: false };
  showing = mine;
  const touched = new Set<string>();
  // Heard until the read is applied: a status arriving at any point before then is newer than the read.
  statusReads.add(touched);
  try {
    const read = await Promise.resolve()
      .then(() => api.ai.readConversation(id, opening))
      .catch(() => null);
    if (showing === mine) showing = null;
    if (!current() || getState().snapshot?.workspaceKey !== opening) return;
    // The requests still going, in this thread, others or none (their project closed while they ended): a window
    // reloaded on another thread learns which hold the app, and where each is answered and stopped (#1125, #5167). The
    // read has every one main has, so one this window shows that it lacks has ended unheard (its end reached no window:
    // one joined to another computer's session hears none of its own). A status that arrived while it was read is
    // newer than the read (the run may have ended or started meanwhile), and a request that has ended never comes back.
    const answered = read?.conversation.id === id ? read : null;
    let status: Partial<State> = {};
    if (answered) {
      const runs = trackedRuns(getState());
      const fresh = answered.runs.filter((r) => !touched.has(r.runId) && !endedRuns.includes(r.runId));
      const next = Object.fromEntries([
        ...Object.entries(runs).filter(([runId]) => touched.has(runId)),
        ...fresh.map((r) => [r.runId, r] as const)
      ]);
      // An edit still waiting its turn (#5169) has not touched the project: no edit typed meanwhile is checked against it.
      if (fresh.some((r) => r.mode !== 'ask' && r.status !== 'queued' && r.target !== 'draft')) aiEpoch++;
      const same = Object.keys(next).length === Object.keys(runs).length && fresh.every((r) => sameRun(runs[r.runId], r));
      if (!same) status = projectRuns(next);
      for (const runId of Object.keys(runs)) {
        if (Object.hasOwn(next, runId)) continue;
        droppedRuns.set(runId, runs[runId]);
        if (droppedRuns.size > ENDED_KEPT) droppedRuns.delete(droppedRuns.keys().next().value!);
      }
    }
    setState({ conversation: answered ? answered.conversation : fallback, ...extra(), ...status });
    if (mine.missed) catchUpConversation(id, opening);
  } finally {
    statusReads.delete(touched);
  }
}

/** Whether `a` is request `b` as `b` has it: nothing about it to show again. */
const sameRun = (a: RunState | undefined, b: RunState) =>
  !!a &&
  a.status === b.status &&
  a.position === b.position &&
  a.mode === b.mode &&
  a.conversationId === b.conversationId &&
  !!a.saveable === !!b.saveable &&
  !!a.capturing === !!b.capturing &&
  a.target === b.target;

/** Moves between conversations, counted: only the latest one asked for shows its conversation. */
let navigation = 0;
/** How many moves between conversations have been asked for so far: a move begun since a mark was taken changes it. */
export const navigationMark = () => navigation;

/**
 * Take the next move between conversations: what it answers says whether it is still the latest one asked for, in
 * the opening `opening`. A restore of the project's last conversation takes one too, so a jump made while it reads
 * (Answer in chat) is never undone by it.
 */
export function claimNavigation(opening?: string): () => boolean {
  const mine = ++navigation;
  return () => mine === navigation && (opening === undefined || getState().snapshot?.workspaceKey === opening);
}

/** Show conversation `c` at once, over any move still under way: what Clear history leaves (nothing opens meanwhile). */
export function replaceThread(c: Conversation, extra?: Partial<State>) {
  navigation++;
  catchingUp = null;
  setState({ conversation: c, ...extra });
}

/** Where a move to another conversation is asked from: the chat, or the Conversations manager over it. A field there
 *  holds nothing of the site, and keeps focus, so Ctrl+Tab goes on from the message box. */
const MOVE_ASKED_FROM = '#editor-ai, [data-conversations-manager]';
/** How long a move waits for changes on their way into the site before saying one is still being saved (#5403). */
const MOVE_SAVE_MS = 10_000;
/**
 * The longest the site is held once main is asked to open a conversation, in case it never answers or the editor never
 * hears of the design it put there (as leaving's hold ends).
 */
const MOVE_HOLD_MS = 60_000;

/** Said of a pick the chat following History overtook while it landed edits (openConversationAfterEdits). */
export const FOLLOW_OVERTOOK =
  'The conversation you picked was not opened, because the site’s design changed meanwhile and the chat followed it. Pick it again.';

/** A move to another conversation refused because something typed on the site could not be saved first (#5403). */
export class EditsNotSaved extends Error {}

/** Count `key` in `counts` until the release returned is called, which counts once; `said` hears of each change. */
function counted(counts: Map<string, number>, key: string, said?: () => void): () => void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
  said?.();
  let on = true;
  return () => {
    if (!on) return;
    on = false;
    const left = (counts.get(key) ?? 1) - 1;
    if (left) counts.set(key, left);
    else counts.delete(key);
    said?.();
  };
}

/** Holds of the site, by opening (holdSite). */
const siteHolds = new Map<string, number>();
/**
 * Hold the site of opening `opening` while main opens another conversation (#5403): what was typed has landed on the
 * branch it was made on, and the canvas, the views that edit the site and the toolbar take nothing more until the
 * conversation is open and its design shows. The chat stays as it is, and so does another project opened meanwhile.
 * Anything that still reaches the site meanwhile (a key, a menu command, a dialog) is refused once main has been asked
 * (switchingIn). Returns the release, which counts once.
 */
const holdSite = (opening: string): (() => void) => counted(siteHolds, opening, () => setState({ siteHeld: [...siteHolds.keys()] }));

/** Openings in which main has been asked to open another conversation whose design the editor may not show yet. */
const switching = new Map<string, number>();
/**
 * Whether an edit made in opening `opening` now would be made on a design the site may no longer have (#5403): main is
 * opening another conversation there, and the editor has not shown what that did. Such an edit is refused, never sent.
 */
export const switchingIn = (opening: string | undefined): boolean => !!opening && switching.has(opening);
/** Whether main is opening another conversation in the opening on screen (switchingIn), as the store has it. */
export const switchingHere = (s: State): boolean => !!s.snapshot && s.conversationsOpening.includes(s.snapshot.workspaceKey);
/** Why an edit made while main opens another conversation was not sent (switchingIn). */
export const SWITCHING = 'Nothing was changed, because another conversation is being opened. Make the change again once it shows.';

/** Whether the site on screen is held while main opens another conversation (holdSite): nothing may change it. */
export const siteHeldHere = (s: State): boolean => !!s.snapshot && s.siteHeld.includes(s.snapshot.workspaceKey);

/** Resolves once the editor shows revision `revision` of opening `opening` (a design a checkout put on the site), the
 *  opening has gone, or `ms` has passed. */
function revisionShown(revision: number, opening: string, ms?: number): Promise<void> {
  const there = (s: State) => s.snapshot?.workspaceKey !== opening || (s.snapshot?.revision ?? 0) >= revision;
  if (there(getState())) return Promise.resolve();
  return new Promise((resolve) => {
    let off = () => {};
    const timer = ms === undefined ? undefined : setTimeout(() => (off(), resolve()), ms);
    off = useStore.subscribe((s) => {
      if (!there(s)) return;
      clearTimeout(timer);
      off();
      resolve();
    });
  });
}

/**
 * Open conversation `id` in main once every edit on its way into the site has landed (#5403). Opening it gives the site,
 * and its saves, to that conversation, with its design, once the branch left is moved to the site as it is: an inline
 * edit still open on the canvas, or a field's change still being saved, would otherwise be lost from the branch it was
 * made on, or land on the one opened. What is being typed is committed and waited for, as an explicit save does, and the
 * site is held until the conversation is open and its design shows (holdSite). What can't be saved (text a field
 * refused, an inline edit the page kept, a change still being saved after a while) keeps the conversation from opening,
 * and says why; with `unsaved` 'keepSite' (the thread of a request, whose question can't wait for it) it is opened with
 * the site kept as it is instead, main leaving its design off the site (its checkout 'blocked', said with a way to try
 * again). A move overtaken while that settles (`current` false), or asked for as the project is being left, never asks.
 */
export async function openConversationAfterEdits(
  id: string,
  current: () => boolean = () => true,
  unsaved: 'refuse' | 'keepSite' = 'refuse'
): Promise<Conversation> {
  const opening = getState().snapshot?.workspaceKey;
  let release: (() => void) | undefined;
  let asking: (() => void) | undefined;
  let cap: ReturnType<typeof setTimeout> | undefined;
  try {
    const { problems, finish } = await settle({
      blur: () => leaveTypingField(MOVE_ASKED_FROM),
      // Once the canvas has handed back its edit: nothing typed meanwhile is left out of what is waited for.
      hold: () => void (opening && (release ??= holdSite(opening))),
      wait: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
      saveTimeoutMs: MOVE_SAVE_MS,
      writing: () => !!opening && assetWritesUnderWay(opening)
    });
    finish();
    if (!current() || getState().leaving || isLeaving()) {
      // Overtaken by the chat following a design History put on the site (#5397), which the author did not ask for here:
      // the pick is said to be dropped, never silently, in the project it was made in.
      if (opening && opening === getState().snapshot?.workspaceKey && !getState().leaving && !isLeaving() && followClaim?.())
        toast(FOLLOW_OVERTOOK, 'info');
      throw new Error('Another conversation was opened meanwhile.');
    }
    if (unsaved === 'refuse' && problems.length) {
      throw new EditsNotSaved(`${problems.join(' ')} Open the conversation again once that is saved or discarded.`);
    }
    // From here, until the editor shows what main did, an edit made is refused: it would land on whichever design the
    // site has then. The panels' hold gives way after a while; this does not.
    if (opening) asking = counted(switching, opening, () => setState({ conversationsOpening: [...switching.keys()] }));
    // Main decides, as it opens it, whether its design can go on the site: never over something here left unsaved.
    const asked = problems.length ? api.ai.openConversation(id, { keepSite: true }) : api.ai.openConversation(id);
    if (release) cap = setTimeout(release, MOVE_HOLD_MS);
    const c = await asked;
    if (opening && c.checkout?.status === 'applied') {
      const shown = revisionShown(c.checkout.revision, opening);
      // Edits are taken again only once the editor shows the design put on the site, however long that takes; the
      // panels, and the conversation, once it does or after a while.
      const taking = asking;
      asking = undefined;
      // An editor fallen behind the project would never show it: it asks for the project whole, a minute at a time.
      const behind = setInterval(
        () =>
          void Promise.resolve()
            .then(() => api.project.resync())
            .catch(() => undefined),
        MOVE_HOLD_MS
      );
      void shown.then(() => (clearInterval(behind), taking?.()));
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([shown, new Promise<void>((r) => (timer = setTimeout(r, MOVE_HOLD_MS)))]);
      clearTimeout(timer);
    }
    return c;
  } finally {
    clearTimeout(cap);
    release?.();
    asking?.();
  }
}

/** What was said of the site with the conversation a move showed last (openThread), or by a recovery since (#5403). */
let noticed: { opening: string; id: string; checkout?: ConversationCheckout } | null = null;
const sameCheckout = (a: ConversationCheckout | undefined, b: ConversationCheckout) =>
  a?.status === b.status && (a.status === 'applied' || a.message === (b as { message?: string }).message);

/**
 * A move that failed, here or in main, may leave the screen on a conversation main no longer shows (#5403): one it
 * overtook may have been opened meanwhile, with its design. Once this failure has been said, what main shows after its
 * moves under way (shownConversation) is shown, unless it is on screen already or another move is asked for meanwhile.
 * Called by whoever gives the move up: a move that goes on to ask main for something else (Hand off to parent's new
 * conversation) never is.
 */
export function recoverOpened(opening: string, current: () => boolean) {
  const recover = async () => {
    if (!current()) return;
    const shown = await Promise.resolve()
      .then(() => api.ai.shownConversation(opening))
      .catch(() => null);
    if (!shown || !current()) return;
    // Why the site is not its design comes with it (shownConversation): on screen already, that is said unless it was.
    if (getState().conversation?.id === shown.id) {
      const { checkout } = shown;
      if (!checkout || (noticed?.opening === opening && noticed.id === shown.id && sameCheckout(noticed.checkout, checkout))) return;
      noticed = { opening, id: shown.id, checkout };
      return designNotice(checkout, shown.id, opening);
    }
    await openThread(Promise.resolve(shown), opening).catch(() => false);
  };
  setTimeout(() => void recover());
}

/** Conversation `id`, opened once edits have landed (openConversationAfterEdits), as a pick for openThread. */
export const afterEditsOpen = (id: string) => (current: () => boolean) => openConversationAfterEdits(id, current);

/**
 * The opening whose follow (followSite) a newer move overtook before it showed: if that move is refused, nothing else
 * shows what main moved to, so the follow asks main again.
 */
let followOwed: string | null = null;
/** The claim of the latest follow's move (followSite), whose own refusal asks nothing again. */
let followClaim: (() => boolean) | null = null;

/**
 * Show the conversation `pick` opens in main (Earlier conversations, New conversation, the manager, or a way back to
 * the thread a request runs in) in opening `opening`, with what `extra(c)` gives then. Only the latest move shows: one
 * that answers after another was asked for, or after the project changed, shows nothing and fails silently. A thread
 * with a turn still going is read again as main has it (showConversation): what its request sent while another thread
 * was on screen, or while it opened, lands nowhere, and the request may have ended meanwhile (#1125). True once shown.
 */
export async function openThread(
  pick: Promise<Conversation> | ((current: () => boolean) => Promise<Conversation>),
  opening: string,
  extra?: (c: Conversation) => Partial<State>
): Promise<boolean> {
  const current = claimNavigation(opening);
  // Given as a function, the pick is made under this move's claim: a second step it takes (Hand off to parent opening a
  // new conversation, #5178) can check the move is still the latest before asking main for it.
  const picked = await (typeof pick === 'function' ? pick(current) : pick).catch((e: unknown) => {
    if (current()) {
      // The latest move refused, over a follow it overtook (#5397): what main shows now is asked for again.
      if (followOwed === opening && followClaim !== current) {
        // Unless a newer move began meanwhile: it shows what main does.
        const mark = navigationMark();
        queueMicrotask(() => followOwed === opening && navigationMark() === mark && followSite({ workspaceKey: opening }));
      } else if (followClaim !== current) recoverOpened(opening, current);
      throw e;
    }
    return null;
  });
  if (!picked || !current()) return false;
  // What opening it did to the site (#5170) is said once, never kept with the thread.
  const { checkout, ...c } = picked;
  if (checkout) designNotice(checkout, c.id, opening);
  noticed = { opening, id: c.id, checkout };
  // A read for the thread on screen that is still out is older than this: the thread it was for has been left.
  catchingUp = null;
  if (c.messages.some((m) => m.role === 'assistant' && !!m.runId && !m.result))
    await showConversation(c, opening, current, () => extra?.(c) ?? {});
  else setState({ conversation: c, ...extra?.(c) });
  const shown = current();
  // Shown from main's answer after the follow: main's state as of then.
  if (shown && followOwed === opening) followOwed = null;
  return shown;
}

/**
 * Main opened the conversation whose design History put on the site (#5397), in opening `workspaceKey`: the chat shows
 * what main shows once its moves between conversations under way are done, as a move of its own. One asked for later
 * is newer and shows instead; one asked for earlier has been answered or refused in main by then.
 */
export function followSite({ workspaceKey }: { workspaceKey: string }) {
  if (getState().snapshot?.workspaceKey !== workspaceKey) return;
  followOwed = workspaceKey;
  const pick = (current: () => boolean) => {
    followClaim = current;
    return api.ai.shownConversation(workspaceKey);
  };
  void openThread(pick, workspaceKey).catch(() => undefined);
}

/**
 * Say what opening conversation `id` did to the site (#5170): its design put there, or why it could not be, with a way
 * to try again once it can (opening it again, which tries once more).
 */
export function designNotice(checkout: ConversationCheckout, id: string, opening: string) {
  if (checkout.status === 'applied') return toast('The site now shows this conversation’s design. Undo puts back the one before.');
  if (!checkout.message) return;
  if (checkout.status === 'unchanged') return toast(checkout.message);
  toast(checkout.message, 'info', {
    label: 'Try again',
    opening,
    run: () =>
      void openThread(afterEditsOpen(id), opening).catch(
        (e: Error) => getState().snapshot?.workspaceKey === opening && toast(errorText(e) || 'Could not open that conversation.', 'error')
      )
  });
}

/**
 * Show the thread the running request was filed in (`id`, taken when its Stop or Answer was pressed, before the
 * request can end), in the opening on screen. True once it shows; a thread that cannot be opened is said so. Opened in
 * main even when it is on screen: a switch to another thread may still be under way, and this one is asked for later.
 */
/** What a queue waiting for a request the author stopped says (#1998). */
export const QUEUE_STOPPED = 'You stopped the request before it.';
/** Requests the author pressed Stop for, from any control: see `stopAiRun`. */
const stoppedRuns = new Set<string>();
/**
 * Stop a request, from wherever the author pressed Stop. A queue waiting for it is paused from the press (#4540): the
 * request may finish cleanly before main hears it, and the author has said they want to see how it ended first. A
 * queued message main has not yet started a request for is paused once it has (`stoppedRun`).
 */
export function stopAiRun(runId: string): ReturnType<typeof api.ai.stop> {
  stoppedRuns.add(runId);
  const s = getState();
  const paused = pauseQueuesAfter(s.chatQueue, runId, QUEUE_STOPPED);
  if (paused !== s.chatQueue) setState({ chatQueue: paused });
  return api.ai.stop(runId);
}
/** Whether the author pressed Stop for the request. */
export const stoppedRun = (runId: string): boolean => stoppedRuns.has(runId);

export function openRunThread(id = getState().runConversationId): Promise<boolean> {
  const { snapshot } = getState();
  if (!id || !snapshot) return Promise.resolve(false);
  // Edits on their way land first, as for any move. What can't be saved (an edit held while the request has the site)
  // never keeps the author from its question: the thread opens with the site kept as it is, its design left off it.
  return openThread((current) => openConversationAfterEdits(id, current, 'keepSite'), snapshot.workspaceKey).catch((e: Error) => {
    toast(errorText(e) || 'Could not open that conversation.', 'error');
    return false;
  });
}

/**
 * Show the open conversation as main has it now, read without opening anything (main keeps its open conversation as it
 * is), only while the same conversation of the same opening is on screen. Text that did not fit while the read was
 * under way is read for again once it is done, so the last gap is always read after it opened.
 */
function catchUpConversation(id: string, opening: string | undefined) {
  const key = `${opening ?? ''}|${id}`;
  if (catchingUp?.key === key) return void (catchingUp.again = true);
  const reading = { key, again: false };
  catchingUp = reading;
  const kept = (shownWhole = new Set());
  void Promise.resolve()
    .then(() => api.ai.readConversation(id, opening ?? ''))
    .then(
      ({ conversation: active }) => {
        const s = getState();
        // A read overtaken by another (this thread left and shown again meanwhile) is older than that one.
        if (catchingUp !== reading || active.id !== id || s.conversation?.id !== id || s.snapshot?.workspaceKey !== opening) return;
        const mine = new Map(s.conversation.messages.map((m) => [m.id, m]));
        const messages = active.messages.map((m) => (kept.has(m.id) ? (mine.get(m.id) ?? m) : m));
        for (const k of kept) if (!active.messages.some((m) => m.id === k) && mine.has(k)) messages.push(mine.get(k)!);
        setState({ conversation: { ...active, messages } });
      },
      () => undefined
    )
    .finally(() => {
      if (catchingUp !== reading) return;
      catchingUp = null;
      shownWhole = null;
      const s = getState();
      if (reading.again && s.conversation?.id === id && s.snapshot?.workspaceKey === opening) catchUpConversation(id, opening);
    });
}

// A conversation is read once it shows (#4546), and what was unread in one project is nothing to the next; nor is how its
// requests ended (#5402), though an end heard before any project shows (a window reloaded on one) is that project's.
useStore.subscribe((s, prev) => {
  const key = s.snapshot?.workspaceKey;
  const was = prev.snapshot?.workspaceKey;
  if (key !== was) {
    const cleared = {
      ...(Object.keys(s.chatUnread).length ? { chatUnread: {} } : {}),
      ...(was != null && Object.keys(s.aiRunEnds ?? {}).length ? { aiRunEnds: {} } : {})
    };
    if (Object.keys(cleared).length) return void setState(cleared);
  }
  const id = s.conversation?.id;
  if (id && id !== prev.conversation?.id && s.chatUnread[id]) {
    const { [id]: _read, ...rest } = s.chatUnread;
    setState({ chatUnread: rest });
  }
});

/** Mark or clear an uncommitted edit (a field, an inline rename, canvas text) so the toolbar says "Editing…". */
// Held edits are unsaved work: saving or leaving the project says so, as it does for any open draft. One whose save did
// not finish is not lost by leaving: reopening the project finishes it (#1435).
useStore.subscribe((s, prev) => {
  if (s.heldEdits !== prev.heldEdits)
    markDraft(
      HELD_DRAFT,
      s.heldEdits.some((h) => h.save !== 'unfinished')
    );
});

// A hover, focus or pressed state is chosen for one element: selecting another, or another page or component, edits
// (and shows) the resting style again, so the canvas never keeps an element it no longer edits in that state.
useStore.subscribe((s, prev) => {
  if (!s.styleState) return;
  const key = (r: ElementRef | null) => (r ? refKey(r) : null);
  if (
    key(s.selection) !== key(prev.selection) ||
    s.pageId !== prev.pageId ||
    s.definitionMode?.definitionId !== prev.definitionMode?.definitionId ||
    s.templateMode?.collectionId !== prev.templateMode?.collectionId
  )
    useStore.setState({ styleState: null, styleStatePart: null });
});

// One screen size being styled is the size the canvas shows (#4139). Choosing one (in the Inspector, or a jump to a
// style set for it) shows the canvas at its preset, unless the width shown already falls in it; the canvas changing
// size any other way (the width field, a drag of its edge or its arrow keys, the AI's preview control, a live
// session's viewer) takes the styling along, and back out to All sizes at a desktop width, as previewSize does. All
// sizes and the container widths stay as they are at any width.
useStore.subscribe((s, prev) => {
  const scope = s.styleScope;
  if (scope === 'base' || isContainerScope(scope)) return;
  if (scope !== prev.styleScope) {
    if (scopeForWidth(s.viewport) !== scope) setViewport(VIEWPORT_PRESETS[scope]);
    return;
  }
  if (s.viewport === prev.viewport) return;
  const next = scopeAtWidth(scope, s.viewport);
  if (next !== scope) useStore.setState({ styleScope: next });
});

// A property to focus is asked for one element (#4605): selecting another lets an unclaimed request go, so it never
// lands on whatever is selected next. A jump that selects its element asks after selecting it.
useStore.subscribe((s, prev) => {
  const key = (r: ElementRef | null) => (r ? refKey(r) : null);
  if (s.styleFocus && s.styleFocus === prev.styleFocus && key(s.selection) !== key(prev.selection)) useStore.setState({ styleFocus: null });
});

// Desktop alone and a container width look on the canvas just as All sizes does, so another element selected (or one
// just added, or none), another page or another component starts back at All sizes rather than carry either over
// unseen, in the Inspector or on the toolbar's Desktop. Phone and Tablet stay: they are the size the canvas shows.
useStore.subscribe((s, prev) => {
  if (s.styleScope !== 'desktop' && !isContainerScope(s.styleScope)) return;
  const key = (r: ElementRef | null) => (r ? refKey(r) : null);
  if (
    key(s.selection) !== key(prev.selection) ||
    s.pageId !== prev.pageId ||
    s.definitionMode?.definitionId !== prev.definitionMode?.definitionId ||
    s.templateMode?.collectionId !== prev.templateMode?.collectionId
  )
    useStore.setState({ styleScope: 'base' });
});

// The look Edit everywhere styles belongs to that one visit: leaving the component, or editing another, starts again
// on its base design. A look that is gone (an Undo, a removal) is forgotten whatever is on screen, so one made again
// later under the same ID is not styled without being chosen.
useStore.subscribe((s, prev) => {
  const v = s.variantStyle;
  if (!v) return;
  if (s.definitionMode?.definitionId !== prev.definitionMode?.definitionId) return void useStore.setState({ variantStyle: null });
  if (s.snapshot === prev.snapshot) return;
  const options = s.snapshot?.state.components[v.definitionId]?.variantAxes?.[v.axis]?.options;
  if (!options || !Object.hasOwn(options, v.variant)) useStore.setState({ variantStyle: null });
});

// Text a field's check refused, kept as it is left, said as it changes: retained apart from the draft it holds open, so
// marking that draft alone may say nothing new.
onDraftsChange(() => {
  const r = heldRefusal();
  useStore.setState({ checkRefusal: r?.message, checkRefusalShown: !!r?.field });
});

export function markDraft(key: string, on: boolean, note?: string | null) {
  if (!setDraft(key, on, note)) return;
  useStore.setState({ drafting: draftCount(), refusedDrafts: refusedDraftCount(), refusedNote: refusedDraftNote() });
  // A new draft retires any "saved" notice still on screen: it no longer describes what you are typing.
  if (on) {
    const toasts = useStore.getState().toasts;
    useStore.setState({
      savedRetired: toastId,
      ...(toasts.some((t) => t.kind === 'success') ? { toasts: toasts.filter((t) => t.kind !== 'success') } : {})
    });
  }
}

export type ConfirmIcon =
  | 'delete'
  | 'discard'
  | 'revert'
  | 'replace'
  | 'unlock'
  | 'leave'
  | 'key'
  | 'web'
  | 'email'
  | 'phone'
  | 'warning'
  | 'code'
  | 'publish'
  | 'publish-site';
export interface ConfirmDetail {
  kind: 'lose' | 'risk' | 'keep' | 'undo' | 'final' | 'note';
  text: string;
}
export interface ConfirmRequest {
  /** Each question has its own id, so one replacing another starts again on its own safe choice. */
  id: number;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** A third, safe choice ("Keep editing") that resolves like a dismissal and takes the initial focus, so
   *  a second Enter never discards anything. */
  stayLabel?: string;
  /** Shorthand for tone 'danger'. */
  danger?: boolean;
  /** The confirm button is the expected answer and takes the initial focus, for a question where it risks nothing. */
  confirmFirst?: boolean;
  /** What is at stake, shown by the icon and the confirm button. 'danger': lost for good, or saved work at risk
   *  (a red button). 'caution': unsaved or recoverable work is lost (an outlined red button). 'neutral' (the
   *  default): nothing is lost. */
  tone?: 'danger' | 'caution' | 'neutral';
  /** The glyph beside the title, naming the kind of action. */
  icon?: ConfirmIcon;
  /** The one thing the answer acts on (a version's name, a link's address), set apart so it can be checked. */
  subject?: string;
  subjectKind?: 'version' | 'component' | 'field' | 'web' | 'email' | 'phone';
  /** A quiet fact about the subject, such as the space it takes. */
  subjectNote?: string;
  /** One short line each: what is lost, what is at risk, what stays safe, how to take it back or that it can't
   *  be, and anything else to know. Shown in the order given, each with its own icon. */
  details?: ConfirmDetail[];
  /** The app's review of an AI change to where contact forms send: each form, before and after (#1130). */
  formRouting?: FormRoutingPrompt;
  /** Two orders to compare (a menu now and after), each a labelled numbered list, side by side. */
  compare?: { label: string; items: string[] }[];
  /** Names a question its asker may take back unanswered (withdrawConfirm), once it no longer needs an answer. */
  key?: string;
  /**
   * What focus goes back to once it is answered, named by an asker whose control has gone by the time the question
   * opens (a menu's item, its menu closed while main was read): otherwise whatever has focus as it opens.
   */
  opener?: HTMLElement | null;
  /**
   * A choice to make with the answer, as a checkbox under the details, unticked each time: its label. Keeping the answer
   * (#4623), or archiving the other variations with a promoted one (#5435). Asked with confirmRemembering, which says
   * whether it was ticked when the question was confirmed.
   */
  remember?: string;
  /** true = confirm, false = the cancel button, null = dismissed (Escape, ×, backdrop): stay where you were. With
   *  `remember`, `remembered` says whether its box was ticked as it was confirmed. */
  resolve: (ok: boolean | null, remembered?: boolean) => void;
}
/** The open question first, then the ones waiting their turn, in the order they were asked. */
let confirmQueue: ConfirmRequest[] = [];
const confirmListeners = new Set<() => void>();
const notifyConfirm = () => confirmListeners.forEach((f) => f());
/** The question on screen. */
export function getConfirm() {
  return confirmQueue[0] ?? null;
}
/** Every question not yet answered, the one on screen first. */
export function pendingConfirms(): readonly ConfirmRequest[] {
  return confirmQueue;
}
export function onConfirmChange(fn: () => void) {
  confirmListeners.add(fn);
  return () => confirmListeners.delete(fn);
}
/** Ask a yes/no question in the app's own dialog (never the system's), resolving to the answer. A question
 *  asked while another is open waits its turn, so every caller hears its own answer. */
let confirmIds = 0;
function askConfirm(req: Omit<ConfirmRequest, 'resolve' | 'id'>): Promise<{ ok: boolean | null; remember: boolean }> {
  return new Promise((resolve) => {
    const entry: ConfirmRequest = {
      ...req,
      id: ++confirmIds,
      resolve: (ok, remembered) => {
        // Answered once: a second click or a late dismissal finds it already gone.
        if (!confirmQueue.includes(entry)) return;
        const wasOpen = confirmQueue[0] === entry;
        confirmQueue = confirmQueue.filter((q) => q !== entry);
        // The host only shows the question on screen: a waiting one that leaves changes nothing it draws.
        if (wasOpen) notifyConfirm();
        resolve({ ok, remember: ok === true && !!req.remember && remembered === true });
      }
    };
    confirmQueue = [...confirmQueue, entry];
    // Only a question that takes the screen changes what the host shows.
    if (confirmQueue.length === 1) notifyConfirm();
  });
}
export function confirmDialog(req: Omit<ConfirmRequest, 'resolve' | 'id' | 'remember'>): Promise<boolean | null> {
  return askConfirm(req).then((a) => a.ok);
}
/**
 * confirmDialog with a box to keep the answer (`remember`, its label): the answer, and whether the box was ticked as it
 * was confirmed (never for a cancel or a dismissal).
 */
export function confirmRemembering(
  req: Omit<ConfirmRequest, 'resolve' | 'id'> & { remember: string }
): Promise<{ ok: boolean | null; remember: boolean }> {
  return askConfirm(req);
}
/**
 * Take back the questions asked with `key` that no one answered: off the screen, or out of the queue. Each resolves
 * as dismissed (null), so its asker, which withdrew it, should not read that as an answer.
 */
export function withdrawConfirm(key: string) {
  for (const entry of confirmQueue.filter((q) => q.key === key)) entry.resolve(null);
}
