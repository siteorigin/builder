import './Editor.css';
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type UIEvent } from 'react';
import {
  EXTERNAL_SOURCE_REFUSED,
  type DifferentProject,
  type SiteDiscovery,
  type TrustRequest,
  type WebsiteStart,
  type WordPressStart
} from '@shared/api';
import {
  Check,
  ClipboardCopy,
  Component,
  Eye,
  FolderOpen,
  LockOpen,
  MessageCircleQuestion,
  NotebookPen,
  Settings,
  ShieldCheck,
  Sparkles,
  SquareDashed,
  Undo2
} from 'lucide-react';
import { instancesOf } from '@engine/tree';
import { templateKindOf } from '@engine/storefront-templates';
import { DialogHandoff, openDialogs, openMenus, openRecentDir, useMenu, useWindowWidth, type MenuItem } from './components/ui';
import { RegionCapture } from './components/RegionCapture';
import { CanvasRecording } from './components/CanvasRecording';
import { stopRecording } from './lib/canvas-recording';
import { cancelRegionCapture, startRegionCapture } from './lib/canvas-capture';
import { closePin, commentModeOn, exitCommentMode } from './lib/comment-pins';
import {
  api,
  dismissToast,
  toastWithId,
  errorText,
  getState,
  KEYBOARD_SHORTCUTS,
  leaveContent,
  projectHistory,
  noteInput,
  RIGHT_TABS,
  saveLocal,
  setState,
  siteHeldHere,
  toast,
  toggleRightPanel,
  toggleSidebar,
  useStore,
  aiOpenAsked,
  leftTabAsked,
  layoutChange,
  layoutDrivenNow,
  type LeftTab,
  type RightTab,
  type State
} from './store';
import { nearbyOffer } from './lib/nearby-project';
import { damagedReply } from './lib/damaged-project';
import { Toolbar } from './panels/Toolbar';
import { Canvas, showEditedPage, stepVisitor, visitAddress } from './panels/Canvas';
import { SizeCompare } from './panels/SizeCompare';
import {
  canvasNeed,
  comparePaneRoom,
  comparePaneWidth,
  panelsCompact,
  panelsWindow,
  sizeCompareShown,
  sizeOnCanvas
} from './lib/size-compare';
import { entryRoute } from '@shared/collections';
import { runWriterShownUndo, saveOpenPost } from './lib/post-draft';
import { activeWorkspace, canvasCovered, entryTableTakesSidebar, viewChoice, workspaceFor } from './lib/workspace';
import { focusWritingShown } from './lib/focus-writing';
import { chosenLeftTab } from './lib/preview-panels';
import { holdingWriterPlace } from './lib/writer-place';
import { waitingPreview } from './lib/posts';
import { useDueEntriesNotice } from './lib/due-entries';
import { followSmallWindowEdits, keepingPages } from './lib/small-window-pages';
import { entriesInSentence, entryNounLower } from '@shared/content';
import { layoutStepOut } from '@shared/breadcrumb';
import { withoutSlot } from '@shared/model';
import { HealthModal, StatusBar } from './panels/StatusBar';
import { PagesPanel } from './panels/PagesPanel';
import { WebflowPasteModal } from './panels/WebflowPaste';
import { FirstSteps, GetStartedStatus, useFirstStepsTracking } from './panels/FirstSteps';
import { PostsPanel } from './panels/PostsPanel';
import { PostWriter } from './panels/PostWriter';
import { SeoPanel, SeoView, useLeaveInspectorForSeo } from './panels/SeoView';
import { SiteSettingsPanel, SiteSettingsView } from './panels/SiteSettings';
import { LayersPanel } from './panels/LayersPanel';
import { InsertPanel } from './panels/InsertPanel';
import { AssetsPanel } from './panels/AssetsPanel';
import { ComponentsPanel } from './panels/ComponentsPanel';
import { closeComponentPreview, componentPreviewShown } from './lib/component-open';
import { everyPlacement, lookName, lookReach, placementsReached } from './lib/component-reach';
import { styledLookHere } from './lib/component-contract';
import { assetsCollapsing, assetsExpandedShown } from './lib/asset-view';
import { designVariationsShown } from './lib/design-variations';
import { DesignVariations } from './panels/DesignVariations';
import { doneEditing } from './panels/inspector/reveal';
import { Inspector } from './panels/Inspector';
import { SiteStyles } from './panels/SiteStyles';
import { HandoverCard, useHandoverWelcome } from './components/HandoverCard';
import { dismissTooltip, quietFocus, Tooltip } from './components/Tooltip';
import { usePublishingRecovery } from './lib/publishing-recovery';
import { Chat } from './panels/Chat';
import { ChatGuide } from './panels/chat/ChatGuide';
import { SettingsModal } from './components/AppSettings';
import { HelpReader } from './components/StudioHelp';
import type { HelpHere } from './lib/help-destinations';
import { ContributorsDialog, useMovedContributorsNotice } from './panels/ContributorsDialog';
import { ClientReviewDialog } from './panels/ClientReview';
import { ReviewInboxDialog } from './panels/ReviewInbox';
// Dialogs whose code loads the first time they show (panels/Deferred.tsx). Each one's stylesheet is imported here, where
// the dialog itself was, so it keeps its place in the editor's stylesheet: the cascade is the same before and after
// the dialog's code loads.
import {
  CodeWorkspace,
  ExportModal,
  NewCodeComponentModal,
  PageSourceModal,
  SanityDraftsDialog,
  SourceDialog,
  SourceModal
} from './panels/Deferred';
import './panels/FindReplace.css';
import './panels/PackagesDialog.css';
import './panels/ExportModal.css';
import { CommandMenu } from './panels/CommandMenu';
import { BackupFailureNotice } from './panels/BackupSettings';
import { ThemeReleaseNotice } from './components/ThemeReleaseNotice';
import { DESIGN_TABS, LEFT_TABS, offeredTabs } from './panels/LeftTabs';
import { RightRail } from './panels/RightRail';
import { shownDockView } from './lib/right-rail';
import { Rail } from './panels/Rail';
import { FindReplaceModal } from './panels/FindReplace';
import { AltTextModal } from './panels/AltTextList';
import { PackagesDialog } from './panels/PackagesDialog';
import { isRemoteOpening } from '@shared/remote-snapshot';
import './panels/PropSchemaEditor.css';
import './panels/CodeWorkspace.css';
import {
  CreateComponentModal,
  DeletePageModal,
  DraftPageModal,
  DeletePagesModal,
  DuplicateComponentModal,
  EditDefinitionModal,
  HistoryModal,
  MakeUniqueModal,
  NewComponentModal,
  RebuildComponentModal,
  RenameComponentModal,
  RenameSavedModal,
  SetHomeModal,
  SwapComponentModal,
  SwitchPlacementsModal
} from './panels/Dialogs';
import { AddTranslationModal } from './panels/AddTranslationModal';
import { RemovalReviewModal } from './panels/RemovalReview';
import { AltRunDialog } from './panels/AltRunDialog';
import { RepeatAsListModal } from './panels/RepeatAsList';
import { TurnIntoSlotModal } from './panels/TurnIntoSlot';
import { ImportReviewModal } from './panels/ImportReview';
import { PostImportReviewModal } from './panels/PostImportReview';
import { RecordImportDialog } from './panels/RecordImportDialog';
import { ImportDialog } from './panels/ImportDialog';
import { ImportSiteDialog } from './panels/ImportSiteDialog';
import './panels/SourceDialog.css';
import './panels/SanityDraftsDialog.css';
import { PasteStyleModal } from './panels/StylePaste';
import {
  DifferentProjectModal,
  DuplicateProjectModal,
  NewProjectModal,
  SitePickerModal,
  TrustProjectModal
} from './components/ProjectDialogs';
import { REDESIGN_EVENT, redesignRequestOf, type RedesignRequest } from './lib/redesign';
import { showProjectTasks } from './lib/project-tasks';
import {
  importIntoSite,
  askAiAbout,
  askAiAboutComponent,
  claimWriterPane,
  closeDesignVariations,
  closeOpenEntry,
  closeWorkspace,
  deleteLayers,
  duplicateLayers,
  leaveLayout,
  moveLayers,
  noteContentChoice,
  openComponentStudio,
  openPost,
  ownsWriterPane,
  openSeoView,
  openSiteStyles,
  planLayers,
  setMode,
  setStudioView,
  ungroupLayers,
  wrapLayers
} from './lib/actions';
import { StudioControls } from './panels/StudioControls';
import { copyComponent, copySelection, cutSelection, pasteShortcut, restoreHeldCopy } from './lib/clipboard';
import { clipKeyIsEditors, deleteKeyIsEditors } from './lib/clip-keys';
import { focusedSurface } from './lib/history';
import { visitorStepKey } from '@shared/preview-keys';
import { useTransitionAnnouncement } from './lib/announce';
import { useAiRunMark } from './lib/ai-run-mark';
import {
  PANEL_DEFAULTS,
  PANEL_LIMITS,
  RAIL_WIDTH,
  compactSidePanels,
  fitPanels,
  panelMax,
  resizePanel,
  type PanelPrefs,
  type PanelSide
} from './lib/layout';
import { closeProject, endEditingHold, saveNow } from './lib/leave';
import { watchWindowDrops } from './lib/window-drop';
import { chosenIn, forgetHandedPath, takeHandedPaths } from './lib/folder-handoff';
import { shortcutLabel } from './lib/shortcut-keys';
import { askAiHint, isAskAiKey } from './lib/ask-ai-key';
import { canvasCommandKey, hasCommandModifier, type ShortcutChord } from '@shared/shortcuts';
import { commandHeld } from './panels/canvas/shortcut-text';
import { canvasKeyFree, runCanvasCommand } from './lib/canvas-commands';
import { openCursorChat } from './lib/live-cursor';
import { cursorChatKeyFree, isCursorChatKey } from './lib/cursor-chat-keys';
import { contentMode, setContentMode } from './lib/content-mode';
import { publishChanges } from './lib/publish-changes';
import { aiFeaturesOn } from './lib/ai-features';
import {
  confirmLeaveLive,
  guestReadsPost,
  guestViewRefused,
  isRemoteShell,
  LOCAL_PROJECT_COMMANDS,
  REMOTE_MODALS,
  aiChatOffered,
  editWithAiOffered,
  remoteAiOffered,
  remoteLeftTabs,
  remoteRightTabs,
  showsRemote,
  viewRole
} from './lib/remote-session';
import { backToAuthor, viewAsLabel, viewAsRefusal, viewAsRole } from './lib/view-as';
import { RemoteChat } from './panels/RemoteChat';
import { timedPanel } from './lib/perf-panels';
import { perfMark } from './lib/perf';
import { Hideable, RevealPanel, ShownOnce } from './lib/hideable';
import { PanelFailure } from './components/PanelFailure';
import { canFocus, cyclePane, notePaneFocus, paneTarget } from './lib/pane-cycle';
import { sameEditorViewMenuSnapshot, type EditorViewMenuSnapshot } from '@shared/view-menu';
import {
  cancelPendingAiFocus,
  editorViewMenuSnapshot,
  openFindReplace,
  runViewMenuAction,
  toggleCommandMenu,
  watchViewMenuHolders
} from './lib/view-menu';
import { refusedUnderDialog } from './lib/menu-dialogs';
import { registerLinkOpener } from './lib/deep-links';
import { openProjectSettings } from './lib/site-settings';
import { usePlatformStart, useWordPressStart } from './lib/wordpress-start';
import { useEditorDirection } from './lib/i18n';

/** Studio Help in a project (#5812): its sections take the person to Import and Saved versions here. */
const PROJECT_HELP: HelpHere = { surface: 'project' };

/** The dialogs a View as preview (#5206) holds for Author view: Publish, and History with its saved versions. */
const PREVIEW_HELD_MODALS: ReadonlySet<string> = new Set(['export', 'history']);
/** The app menu's commands a View as preview (#5206) holds for Author view: publishing, importing and saved versions. */
const PREVIEW_HELD_MENU: ReadonlySet<string> = new Set([
  'publish',
  'publish-changes',
  'export',
  'import',
  'version-history',
  'save-version'
]);

/** The Inspector brought forward, as its rail button does: a field in it gone back to while another view has its place
 *  (lib/hideable usePanelReveal). Site styles is shown by name (openSiteStyles), so its own rules apply. */
/**
 * A right-column view's own scroller (the Inspector's fields, an open Site styles section's pane) says when it is
 * scrolled, so the fixed row over it draws its edge only then and the column head's rule is the one line at rest
 * (#6827). Scroll events don't bubble: the view listens for them on the way down.
 */
const markScrolledBody = (e: UIEvent<HTMLElement>) => {
  const body = e.target;
  if (body instanceof HTMLElement && body.classList.contains('panel-body')) body.toggleAttribute('data-scrolled', body.scrollTop > 0);
};
const showInspector = () => setState({ rightTab: 'inspect', dockOpen: true });
/** The post the writer holds, written again: a field in it gone back to while the writer is put away. */
const showWriter = () => {
  const p = getState().post;
  if (p) void openPost(p.collectionId, p.entryId);
};
/** The SEO view, on the document it last chose: a field in it gone back to while the view is put away. */
const showSeoView = () => void openSeoView();

/**
 * The reference's "Anywhere in the editor" keys that type nothing (lib/shortcut-reference): the command menu, the
 * keyboard shortcuts reference, Save, Publish, the panels, Find and replace and Add a project task (#4154). They work
 * from a field and from Component Studio's board too. Edit with AI is matched on its own binding, and F6 by its own
 * listener; Settings' Cmd/Ctrl+, is the menu's accelerator there.
 */
export function editorWideKey(k: ShortcutChord, mac: boolean): boolean {
  const key = k.key.toLowerCase();
  return (
    hasCommandModifier(k, mac) &&
    (['k', 'e', 's', '\\', '|', '/'].includes(key) || (k.shift && (key === 'f' || key === 't' || key === 'b')))
  );
}

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  // An option of an open list (a customizable select's) has focus while the list is open: its keys are the list's.
  return (
    !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.tagName === 'OPTION' || t.isContentEditable)
  );
}

const textSelected = () => {
  const sel = window.getSelection();
  return !!sel && !sel.isCollapsed;
};

/**
 * Global editor shortcuts. Also called for keys forwarded from the preview frame. `askAi`: the press is Edit with AI's,
 * on the key the author gave it in Settings (#750). It is looked at first, so a binding such as Cmd/Ctrl+Shift+K
 * never also opens what Cmd/Ctrl+K does. `repeat`: the key is held down, and this is its repeat (projectHistory).
 */
/**
 * Escape let go of in a page on Design Variations (#5175), as main says: focus steps out of the page to its artboard,
 * so the next Escape leaves the stage. On the key coming up, so the page has had its press (a lightbox it closes) and
 * no part of that press reaches the editor after focus has moved.
 */
export function stepOutOfArtboard(): void {
  const f = document.activeElement;
  if (f instanceof HTMLIFrameElement) f.closest<HTMLElement>('.variations-frame')?.focus();
}

/**
 * Back to Author view from a View as preview (#5206), by the preview band's button or ⇧⌘B. The band goes with the
 * preview, so focus left on its button goes on to the project's name, the menu the preview was chosen from (the App
 * menu's mark when a narrow window lets the name go), never to nothing. Focus anywhere else stays where it is.
 */
function leavePreview() {
  void backToAuthor().then(() =>
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at && at !== document.body && at.isConnected) return;
      const drawn = (el: HTMLElement | null) => (el && el.getClientRects().length > 0 ? el : null);
      const to =
        drawn(document.querySelector<HTMLElement>('.toolbar button.toolbar-project')) ??
        drawn(document.querySelector<HTMLElement>('.toolbar .toolbar-mark'));
      if (to) quietFocus(to);
    })
  );
}

export function handleShortcut(key: string, mod: boolean, shift: boolean, askAi = false, repeat = false): boolean {
  const s = getState();
  // While the project is being left, nothing may change it any more (the editor itself is inert then).
  if (s.leaving) return true;
  // What is selected on the page under the post writer or the SEO view is out of sight: no key changes it, copies it or
  // asks the AI about it until that page shows again (#578, #700).
  // Assets widened over the canvas (#4637) puts it out of sight the same way.
  // Design Variations over the centre (#5175) too: its artboards are other designs, never the page's.
  const hidden = canvasCovered(activeWorkspace(s)) || assetsExpandedShown(s) || designVariationsShown(s);
  // A theme component shown over the canvas from the Components tab (#3470) puts the page out of reach of every key
  // that changes or copies it, as Component Studio's board does. The Inspector shows the previewed component in its
  // place (#5236), so Edit with AI is about nothing out of sight either.
  const previewing = componentPreviewShown(s);
  const covered = hidden || previewing;
  if (askAi) {
    // It shows and hides the AI column (#2895): from inside the column it hides it, from anywhere else it brings the
    // column forward about what is selected, as Edit with AI always has.
    if (s.aiOpen && document.activeElement?.closest('#editor-ai, .seam.ai')) setState({ aiOpen: false });
    else askAiAbout(covered ? null : s.selection, true);
    return true;
  }
  // F6 and Shift+F6 move focus between the editor's panes (lib/pane-cycle), from a field or the page too. Never from
  // under a dialog or menu, which keeps the keyboard.
  if (!mod && key === 'F6') {
    if (!s.modal && !openDialogs.length && !openMenus.count) cyclePane(shift ? -1 : 1);
    return true;
  }
  // The writer's own step of what its text shows (an empty table, #6301) is newer than anything of the project's.
  if (mod && key.toLowerCase() === 'z') {
    if (shift || !runWriterShownUndo(repeat)) projectHistory(shift ? 'redo' : 'undo', repeat);
    return true;
  }
  if (mod && key.toLowerCase() === 'y') {
    projectHistory('redo', repeat);
    return true;
  }
  if (mod && key.toLowerCase() === 'k') {
    toggleCommandMenu();
    return true;
  }
  // Notes & tasks (#2890), open at a new task, from anywhere in the editor. Never over another dialog or an open menu.
  if (mod && shift && key.toLowerCase() === 't') {
    if (!s.modal && !openDialogs.length && !openMenus.count) showProjectTasks(true);
    return true;
  }
  // Back to Author view from a View as preview (#5206), from anywhere in the editor. Never over another dialog or an open
  // menu, which keeps the keyboard; with no preview the key is not the editor's.
  if (mod && shift && key.toLowerCase() === 'b' && viewAsRole(s)) {
    if (!repeat && !s.modal && !openDialogs.length && !openMenus.count) leavePreview();
    return true;
  }
  // Find and replace in the site's content, as Edit → Find and Replace… opens it.
  if (mod && shift && key.toLowerCase() === 'f') {
    openFindReplace();
    return true;
  }
  // A canvas screenshot for the AI (#4538): a region of the page, dragged out over the window. Pressed again while the
  // selector is open it closes it; it never opens over a dialog or menu, which keeps the keyboard. While a region is
  // recorded (#4539), it stops the recording.
  if (mod && shift && key.toLowerCase() === 's') {
    // Held down, it opens or closes once.
    if (repeat) return true;
    if (s.canvasRecording) {
      if (s.canvasRecording.phase === 'recording') stopRecording();
    } else if (s.regionCapture) cancelRegionCapture();
    else if (!openDialogs.length && !openMenus.count) startRegionCapture();
    return true;
  }
  if (mod && key.toLowerCase() === 's') {
    // Commits the field being typed in (or the text being edited on the page) and waits for it to land. The
    // same settling runs before every way of leaving the project.
    void saveNow();
    return true;
  }
  // Duplicate, delete and move act on every layer selected together in Layers, or on the selection alone.
  if (mod && key.toLowerCase() === 'd') {
    if (!covered) void duplicateLayers();
    return true;
  }
  // Wrap them in a Stack (Group), and Ungroup a container, the same way (#386). Only while editing: Preview selects nothing.
  if (mod && key.toLowerCase() === 'g') {
    if (!covered && s.mode === 'edit') void (shift ? ungroupLayers() : wrapLayers('stack'));
    return true;
  }
  // Copy and paste sections and elements, also between pages. Only while editing, with no dialog or menu open: a key
  // forwarded from the preview frame skips the editor's own focus checks, and Preview mode keeps the site's own copy and
  // paste. Selected text keeps the ordinary copy, and a copy is taken from a page, never from inside a component edited
  // everywhere. A paste goes where the author is editing (a page, or the component edited everywhere), whatever text
  // is selected: the editor's own fields never get here (see Editor's key handler). A section copied in Webflow's
  // Designer since the latest Copy here is pasted in its place (#5387); text being edited on the page keeps the
  // browser's own paste, since its keys never get here (lib/history's forwardedKeyRuns).
  if (mod && !shift && s.mode === 'edit' && !covered && !s.modal && !openDialogs.length && !openMenus.count) {
    if (key.toLowerCase() === 'c' && !textSelected() && !s.definitionMode) return copySelection();
    // Cut (#4170): copied as Copy is, then removed as Delete does. Held down, it cuts once.
    if (key.toLowerCase() === 'x' && !textSelected() && !s.definitionMode) return repeat || cutSelection();
    if (key.toLowerCase() === 'v') return pasteShortcut();
  }
  // With Shift held, macOS reports the backslash key as "|".
  if (mod && (key === '\\' || key === '|')) {
    if (shift) toggleRightPanel();
    // Inside the SEO view or the writer, its own list: the workspace stays either way (#2886).
    else toggleSidebar();
    return true;
  }
  // Settings (the menu's Cmd/Ctrl+,). A key forwarded from the preview frame never reaches the menu's accelerator (#2240).
  // The same guards as the menu command: never over another dialog or an open menu.
  if (mod && !shift && key === ',') {
    if (!s.modal && !openDialogs.length && !openMenus.count) setState({ modal: { kind: 'settings' } });
    return true;
  }
  // The keyboard shortcuts reference, in Settings (#2267), with the same guards as Settings' own key.
  if (mod && key === '/') {
    if (!s.modal && !openDialogs.length && !openMenus.count) setState({ modal: KEYBOARD_SHORTCUTS });
    return true;
  }
  // ⌘E opens the Publish dialog; ⇧⌘E publishes changes to the project's host in one click (#2650).
  if (mod && key.toLowerCase() === 'e') {
    // Never over another dialog, as Find and replace: Publish changes may open the Publish dialog.
    if (shift) void (!s.modal && !openDialogs.length && publishChanges());
    // Nor over a dialog on screen, which File > Publish… isn't offered over either (#4119): the Publish dialog would take
    // its place, and any unsaved work in it, from a key forwarded from the page.
    else if (!openDialogs.length) setState({ modal: { kind: 'export' } });
    return true;
  }
  if (!mod && (key === 'Delete' || key === 'Backspace') && s.selection && !covered) {
    void deleteLayers();
    return true;
  }
  if (!mod && key === 'Escape') {
    const dm = s.definitionMode;
    const inDef = !!dm && !!s.selection;
    if (s.modal) setState({ modal: null });
    // The theme component shown over the canvas goes first, before anything under it is let go.
    else if (previewing) closeComponentPreview();
    // The page's selection under the writer or the SEO view is kept for when the page shows again.
    // The SEO view: Escape steps from a document to the overview, then leaves the view. Not over an open menu.
    else if (s.workspace === 'seo' && !openMenus.count && !openDialogs.length) {
      if (s.seoSubject) setState({ seoSubject: null });
      else closeWorkspace('seo');
    }
    // Site settings is left the same way, back to where it was opened from (#2894). Both leave as their Close does,
    // focus included (closeWorkspace).
    else if (s.workspace === 'site' && !openMenus.count && !openDialogs.length) closeWorkspace('site');
    // Content (#5233) is stepped out of the same way: an open entry's preview goes back to writing it, an open entry
    // closes to its collection's list once what it holds is saved (it stays open when that can't be), and with none
    // open, Content is left for the page, as its Close does. Focus writing mode takes its own Escape first (Editor's key
    // handler), and an entry still on its way holds what is typed ahead for it. Escape forwarded from the entry's
    // preview (the frame has focus) is the visitor's: it closes the site's own lightbox or menu, and never also leaves.
    else if (
      s.workspace === 'posts' &&
      !focusWritingShown(s) &&
      !s.postOpening &&
      document.activeElement?.tagName !== 'IFRAME' &&
      !openMenus.count &&
      !openDialogs.length
    ) {
      if (s.postView === 'preview') setState({ postView: 'write', leftTab: 'posts' });
      else if (s.post) void closeOpenEntry();
      else {
        noteContentChoice();
        leaveContent();
        // As Close Content does, focus lands on the rail's button, where Content opens from, rather than on nothing once
        // the list it was in goes; never taken from somewhere else it was put meanwhile.
        const from = document.activeElement;
        requestAnimationFrame(() => {
          const now = document.activeElement;
          if (now && now !== document.body && now !== from && now.isConnected) return;
          document.querySelector<HTMLElement>('.rail [data-rail="posts"]')?.focus();
        });
      }
    }
    // Assets widened over the canvas goes back to the sidebar (#4637), keeping the page's selection under it.
    else if (assetsExpandedShown(s) && !openMenus.count && !openDialogs.length) {
      assetsCollapsing();
      setState({ assetsExpanded: null });
    }
    // Design Variations goes back to the single canvas (#5175), keeping the page's selection under it.
    else if (designVariationsShown(s) && !openMenus.count && !openDialogs.length) {
      // From inside an artboard's page, Escape is the page's (a lightbox it closes): letting it go steps out to the
      // artboard (stepOutOfArtboard), and the next press leaves the stage.
      const inPage = document.activeElement instanceof HTMLIFrameElement && !!document.activeElement.closest('.variations-frame');
      if (!inPage) closeDesignVariations();
    } else if (covered) return true;
    // Comment pin mode (#4547): the open pin's editor closes, putting back what was kept; then the mode ends.
    else if (commentModeOn(s)) {
      if (s.openPin) closePin(true);
      else exitCommentMode();
    }
    // Component Studio's board closes first, back to the one option it was opened over; what is selected stays.
    else if (s.definitionMode?.studio?.board) setStudioView({ board: undefined });
    // Several layers selected together: the first Escape keeps only the one everything follows.
    else if (planLayers(s)?.several) setState({ layerSet: null });
    // A slot picked for Insert is let go first, as a selection would be; editing a component everywhere stays.
    else if (s.slotTarget) setState({ slotTarget: null });
    // While editing a component everywhere, Escape steps to the component overview, then leaves the mode;
    // it never drops back to the placement's page-level editor.
    else if (inDef) setState({ selection: null });
    // A slot picked by its empty box steps out to its placement.
    else if (s.selection?.slot !== undefined) setState({ selection: withoutSlot(s.selection) });
    else if (s.selection?.instancePath.length) {
      const sel = s.selection;
      setState({
        selection: { owner: sel.owner, instancePath: sel.instancePath.slice(0, -1), nodeId: sel.instancePath[sel.instancePath.length - 1] }
      });
    }
    // An element of a collection's layout steps out one layer at a time, through the wrappers a click passes over (#6945).
    else if (s.selection) setState({ selection: s.snapshot ? layoutStepOut(s.snapshot.state, s.selection) : null });
    // While Component Studio previews, Escape is the visitor's (it closes the component's drawer or dialog): it never
    // ends the studio.
    else if (s.definitionMode) {
      if (!(s.definitionMode.studio && s.mode === 'preview')) doneEditing();
    }
    // A collection's layout is left the same way, once nothing in it is selected, as its Done leaves it.
    else if (s.templateMode && s.mode === 'edit') leaveLayout();
    return true;
  }
  if (mod && shift && (key === 'ArrowUp' || key === 'ArrowDown')) {
    if (!covered) void moveLayers(key === 'ArrowUp' ? -1 : 1);
    return true;
  }
  return false;
}

/** Each side's preferred width, or null while it is closed: the right side's one width while the dock or the AI shows (#3021). */
function panelPrefs(): PanelPrefs {
  const s = getState();
  return {
    left: s.leftTab && !entryTableTakesSidebar(s) ? s.leftWidth : null,
    right: s.dockOpen || (s.aiOpen && aiChatOffered(s)) ? s.rightWidth : null
  };
}

/** The store's preferred width for each side. */
const WIDTH_KEY = { left: 'leftWidth', right: 'rightWidth' } as const satisfies Record<PanelSide, keyof State>;

/** A seam: the sidebar's, the right panel's (the Inspector and Site styles), or the AI column's. */
type SeamSide = PanelSide | 'ai';
/** The side whose width each seam sets: the AI and the right panel share the right side's one width (#3021). */
const SEAM_PANEL = { left: 'left', right: 'right', ai: 'right' } as const satisfies Record<SeamSide, PanelSide>;

/** Keep a panel width with the open project. The main process writes it in order, and before the project closes. */
function saveWidth(side: PanelSide) {
  saveLocal({ [WIDTH_KEY[side]]: getState()[WIDTH_KEY[side]] });
}

/** A shortcut as this platform writes it, as the toolbar's hints do. */
const shortcutKeys = (k: string) => shortcutLabel(k, api.platform);

/** From a seam's top to below the 44px row of heads and bars beside it (a panel's head, a view's bar) and its rule. */
const HEAD_ROW_CLEARANCE = 48;

/** How far down a seam's tooltip starts. The post writer's bar can end lower (a Back row over it, or two rows): measured. */
function underHeads(seam: HTMLElement): number {
  const bar = document.querySelector('.post-writer-holder:not([hidden]) .post-bar');
  const under = bar ? Math.ceil(bar.getBoundingClientRect().bottom - seam.getBoundingClientRect().top) + 3 : 0;
  return Math.max(HEAD_ROW_CLEARANCE, under);
}

/** Each splitter's name, the panel it sizes (its aria-controls), and its grip's name. */
const SPLIT: Record<SeamSide, { label: string; panel: string; hide: string; grip: string }> = {
  left: { label: 'Resize sidebar', panel: 'editor-sidebar', hide: 'Hide sidebar', grip: 'Sidebar width' },
  right: { label: 'Resize right panel', panel: 'editor-dock', hide: 'Hide right panel', grip: 'Right panel width' },
  ai: { label: 'Resize AI', panel: 'editor-ai', hide: 'Hide AI', grip: 'AI width' }
};

/** What closes each panel. */
const CLOSED = { left: { leftTab: null }, right: { dockOpen: false }, ai: { aiOpen: false } } as const satisfies Record<
  SeamSide,
  Partial<State>
>;

/**
 * A panel's seam: a splitter (WAI-ARIA APG window splitter) and its visible grip, drawn on the edge between the
 * panel and the canvas. It lives outside the panel, so it stays at the edge while the panel is hidden: Enter
 * hides the panel and Enter again brings it back, with its view and width, without focus leaving the seam.
 * Dragging (the splitter or the grip) and the arrow keys start from the width the panel is drawn at and stop where
 * the canvas would drop below its minimum (lib/layout). Home and End go to the narrowest and widest the room
 * allows, a double-click on the seam goes back to the default width, and the width menu (a click on the grip, a
 * right-click on the seam, or Shift+F10) offers the same steps without dragging. A step the limit turns into no
 * change leaves the preferred width alone, so a panel squeezed by a small window gets its room back later.
 */
/**
 * The window's width the side panels are fitted to: all of it, less the room Compare sizes takes beside the canvas
 * while it shows (#5380), so the panels give way to it as to a narrower window, and a seam resizes what is drawn.
 */
function panelWindow(width: number, compare = sizeCompareShown(getState())): number {
  return width - (compare ? comparePaneWidth(width - 2 * RAIL_WIDTH) : 0);
}

function Seam({ side, width, max, at, restore }: { side: SeamSide; width: number; max: number; at: number; restore: () => void }) {
  // The side whose width this seam sets: the AI's seam and the right panel's both set the right side's (#3021).
  const panel = SEAM_PANEL[side];
  // `drawn` is the width the drag last left the panel at: if anything else changes it mid-drag (the other
  // panel toggled, the window resized, another project opened), the drag ends rather than jump from a
  // stale starting point. `moved` is set once the pointer has travelled far enough to be a drag at all.
  const drag = useRef<{
    pointer: number;
    x: number;
    /** Which way a move to the right goes, as the drag began. */
    outward: number;
    from: number;
    drawn: number;
    moved: boolean;
    changed: boolean;
    opening: string | undefined;
  } | null>(null);
  // A press on the grip that became a drag must not also open the menu on its click.
  const dragged = useRef(false);
  const splitter = useRef<HTMLDivElement>(null);
  const menu = useMenu();
  // Whether the open menu came from the grip, which then reports itself expanded.
  const fromGrip = useRef(false);
  // The seam stays lit while it is being dragged or its menu is open, from the splitter or from its grip.
  const [dragging, setDragging] = useState(false);
  const collapsed = width === 0;
  // The sidebar is at the window's left as the editor reads left to right, and at its right as it reads right to left
  // (#4564): which way a drag or an arrow key widens the panel goes with the edge it is on.
  const rtl = useEditorDirection() === 'rtl';
  const atLeft = (side === 'left') !== rtl;
  const outward = atLeft ? 1 : -1;
  // A press on the seam can't start dragging something else. Chromium decides what an HTML drag carries by what is
  // under the press point when the pointer has moved far enough, and by then the resize has moved the panel's edge:
  // widening the sidebar puts a draggable page or layer row under it, which would take the drag and every pointer
  // event after it. The refused dragstart is stopped here too, so the row never marks itself as being dragged.
  useEffect(() => {
    const block = (e: DragEvent) => {
      if (!drag.current) return;
      e.preventDefault();
      e.stopPropagation();
    };
    // The release always ends the press, even when the element that held the pointer has gone (the panel was
    // hidden mid-drag, taking the grip with it) and its own handlers never hear it.
    const release = (e: PointerEvent) => {
      const d = drag.current;
      if (d?.pointer !== e.pointerId) return;
      drag.current = null;
      document.body.classList.remove(`splitting-${side}`);
      setDragging(false);
      if (d.changed) saveWidth(panel);
    };
    window.addEventListener('dragstart', block, true);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('dragstart', block, true);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      // A seam that goes mid-drag (Cmd/Ctrl+J brought the AI forward in the right panel's place) keeps the width the drag
      // gave the right side, which the seam taking its place shows (#3021), with the project it was dragged in.
      const d = drag.current;
      drag.current = null;
      // The right side's seam stays mounted as it changes sides (#3113): the drag it was lit for has ended.
      if (d) setDragging(false);
      if (d?.changed && getState().snapshot?.workspaceKey === d.opening) saveWidth(panel);
    };
  }, [side, panel]);
  /** Make `requested` the panel's preferred width, within its room. Returns the width now drawn, or null when
   *  the limit turns the request into no change. */
  const resize = (requested: number) => {
    const prefs = panelPrefs();
    const w = resizePanel(panel, requested, panelWindow(window.innerWidth), prefs);
    if (w === fitPanels(panelWindow(window.innerWidth), prefs)[panel]) return null;
    setState({ [WIDTH_KEY[panel]]: w });
    return w;
  };
  const drawn = () => fitPanels(panelWindow(window.innerWidth), panelPrefs())[panel];
  /** A one-off resize (a key, the menu), kept with the project when it changed anything. */
  const step = (requested: number) => {
    if (resize(requested) !== null) saveWidth(panel);
  };
  /** Back to the default width: the preference itself, so a window too small to show it still gets it back later. */
  const reset = () => {
    setState({ [WIDTH_KEY[panel]]: PANEL_DEFAULTS[panel] });
    saveWidth(panel);
  };
  const hide = () => {
    setState(CLOSED[side]);
    // Hidden from the grip's menu, focus would go back to a grip that has gone: the seam takes it instead.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const a = document.activeElement;
        // The AI column's seam goes with the column: its rail button takes focus instead.
        if (!a || a === document.body || (a as HTMLElement).offsetParent === null)
          (splitter.current ?? (side === 'ai' ? document.querySelector<HTMLElement>('.rail-right [data-rail="ai"]') : null))?.focus();
      })
    );
  };
  const items = (): MenuItem[] => {
    const w = drawn();
    const preferred = getState()[WIDTH_KEY[panel]];
    return [
      { heading: `Width: ${w} px` },
      {
        label: 'Narrower',
        onSelect: () => step(w - 40),
        disabled: w <= PANEL_LIMITS[panel].min,
        description: w <= PANEL_LIMITS[panel].min ? 'This is as narrow as it goes.' : undefined
      },
      {
        label: 'Wider',
        onSelect: () => step(w + 40),
        disabled: w >= max,
        description: w >= max ? 'This is as wide as the window allows.' : undefined
      },
      {
        label: 'Default width',
        hint: `${PANEL_DEFAULTS[panel]} px`,
        onSelect: reset,
        disabled: preferred === PANEL_DEFAULTS[panel],
        // The default kept but the window too narrow to draw it (fitPanels): the heading's width is the drawn one, so
        // this says the default is held and comes back, rather than that the panel is at it now.
        description:
          preferred !== PANEL_DEFAULTS[panel]
            ? undefined
            : w === PANEL_DEFAULTS[panel]
              ? 'It is at the default width now.'
              : `It goes back to ${PANEL_DEFAULTS[panel]} px when the window has room.`
      },
      { separator: true },
      {
        label: SPLIT[side].hide,
        shortcut: side === 'ai' ? shortcutKeys(askAiHint()) : shortcutKeys(side === 'left' ? '⌘\\' : '⇧⌘\\'),
        onSelect: hide
      }
    ];
  };
  /** The width menu at a point: a right-click on the seam, or Shift+F10 / the context menu key. */
  const openMenu = (x: number, y: number, el: HTMLElement) => {
    // The seam's own tooltip steps aside for its menu (a right-click opens it without the control's `aria-expanded`).
    dismissTooltip();
    fromGrip.current = false;
    menu.open(x, y, items(), SPLIT[side].label, el);
  };
  const end = (el: HTMLElement, pointer: number) => {
    const d = drag.current;
    if (d?.pointer !== pointer) return;
    drag.current = null;
    document.body.classList.remove(`splitting-${side}`);
    setDragging(false);
    if (el.hasPointerCapture(pointer)) el.releasePointerCapture(pointer);
    if (d.changed) saveWidth(panel);
  };
  /** Dragging, shared by the splitter and its grip. A cancelled or lost press only cleans up. */
  const dragProps = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0 || collapsed) return;
      // Captured, so the drag follows the pointer over the preview frame and always hears the release.
      e.currentTarget.setPointerCapture(e.pointerId);
      // The first move can cross the preview iframe before React commits the dragging state.
      document.body.classList.add(`splitting-${side}`);
      dragged.current = false;
      const from = drawn();
      drag.current = {
        pointer: e.pointerId,
        x: e.clientX,
        outward,
        from,
        drawn: from,
        moved: false,
        changed: false,
        opening: getState().snapshot?.workspaceKey
      };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (d?.pointer !== e.pointerId) return;
      // The width changed under the drag, or the editor's direction switched (#4564): the drag ends there.
      if (drawn() !== d.drawn || d.outward !== outward) return end(e.currentTarget, e.pointerId);
      // A few pixels of wobble is still a click.
      if (!d.moved) {
        if (Math.abs(e.clientX - d.x) < 3) return;
        d.moved = dragged.current = true;
        setDragging(true);
      }
      const w = resize(d.from + (e.clientX - d.x) * outward);
      if (w !== null) {
        d.drawn = w;
        d.changed = true;
      }
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => end(e.currentTarget, e.pointerId),
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => end(e.currentTarget, e.pointerId),
    onLostPointerCapture: (e: ReactPointerEvent<HTMLElement>) => end(e.currentTarget, e.pointerId)
  };
  const lit = dragging || menu.isOpen;
  // While lit, the preview page takes no pointer events (styles/layout.css), from the commit that lights it.
  useLayoutEffect(() => {
    if (!lit) return;
    const name = `splitting-${side}`;
    document.body.classList.add(name);
    return () => document.body.classList.remove(name);
  }, [lit, side]);
  useEffect(() => () => document.body.classList.remove(`splitting-${side}`), [side]);
  return (
    // The AI column's seam is drawn as the right panel's is: on its left edge, facing the canvas.
    <div
      className={`seam ${side === 'ai' ? 'right ai' : side}${collapsed ? ' collapsed' : ''}`}
      style={side === 'left' ? { insetInlineStart: at } : { insetInlineEnd: at }}
    >
      {/* To the side, over the canvas, near its grip at the top and clear of the grip's button: the seam runs the
          pane's whole height, so a bubble above or below it would stand off the window, and one at its middle far from
          the grip. Under the head row, so it covers no view's Close or other actions there (#4950). */}
      <Tooltip
        side={atLeft ? 'right' : 'left'}
        align="start"
        offset={18}
        alignOffset={underHeads}
        state={
          collapsed
            ? 'Hidden. Press Enter to show it.'
            : 'Drag to resize. Double-click for the default width, or right-click for more.\nFrom the keyboard: arrow keys resize, Enter hides and shows, Shift+F10 for width options.'
        }
      >
        <div
          ref={splitter}
          className={`resizer${lit ? ' dragging' : ''}`}
          tabIndex={0}
          role="separator"
          aria-orientation="vertical"
          aria-valuenow={width}
          aria-valuemin={collapsed ? 0 : PANEL_LIMITS[panel].min}
          aria-valuemax={max}
          aria-valuetext={collapsed ? 'Hidden. Press Enter to show it.' : `${width} pixels wide`}
          aria-label={SPLIT[side].label}
          aria-controls={SPLIT[side].panel}
          {...dragProps}
          onDoubleClick={collapsed ? undefined : reset}
          onContextMenu={(e) => {
            e.preventDefault();
            if (collapsed) return;
            const r = e.currentTarget.getBoundingClientRect();
            // From the keyboard (the context menu key) the menu opens beside the seam, level with the panel heads.
            if (e.clientX || e.clientY) openMenu(e.clientX, e.clientY, e.currentTarget);
            else openMenu(r.left + r.width / 2, r.top + 48, e.currentTarget);
          }}
          onKeyDown={(e) => {
            // Enter puts the panel away and brings it back; focus stays on the seam either way.
            if (e.key === 'Enter') {
              e.preventDefault();
              return collapsed ? restore() : hide();
            }
            if (collapsed) return;
            if (e.key === 'F10' && e.shiftKey) {
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              return openMenu(r.left + r.width / 2, r.top + 48, e.currentTarget);
            }
            const w = drawn();
            const next =
              e.key === 'ArrowRight'
                ? w + 16 * outward
                : e.key === 'ArrowLeft'
                  ? w - 16 * outward
                  : e.key === 'Home'
                    ? PANEL_LIMITS[panel].min
                    : e.key === 'End'
                      ? max
                      : null;
            if (next === null) return;
            e.preventDefault();
            step(next);
          }}
        />
      </Tooltip>
      {/* The seam's visible handle, level with the panel heads, where the preview's own width grips never are:
          drag it like the splitter, or click it for the width menu (a pointer that cannot drag). The keyboard has
          the splitter, whose focus is drawn on this grip. */}
      {!collapsed && (
        <Tooltip label="Drag to resize, or click for width options">
          <button
            type="button"
            className={`split-grip${lit ? ' active' : ''}`}
            tabIndex={-1}
            aria-label={SPLIT[side].grip}
            aria-haspopup="menu"
            aria-expanded={menu.isOpen && fromGrip.current}
            {...dragProps}
            onClick={(e) => {
              if (dragged.current) return void (dragged.current = false);
              // Below the grip, opening over the canvas side; closing it hands focus to the splitter, the seam's
              // keyboard control (the grip is for the pointer and is not in the Tab order).
              const r = e.currentTarget.getBoundingClientRect();
              menu.open(r.left, r.bottom + 4, items(), SPLIT[side].label, splitter.current);
              fromGrip.current = true;
            }}
          />
        </Tooltip>
      )}
      {menu.node}
    </div>
  );
}

export function Editor() {
  // A project made from a WordPress site on Welcome opens on its import review (#3698), once the editor is here.
  useWordPressStart();
  usePlatformStart();
  // Another computer's project, as a guest in its live session (#766): only what a guest may do there is offered,
  // and the views and dialogs that are the host's alone are never mounted.
  const remoteShell = useStore(isRemoteShell);
  // A collaborator has the AI view too (#769); a viewer has only the Inspector and Site styles, and a copy editor
  // (#1318) the Inspector, with the pages and their layers and nothing to insert. So does this computer's project while
  // the author views it as a copy editor (#5206).
  const guestRole = useStore(viewRole);
  const guestRules = guestRole !== null;
  const remoteTabs = remoteRightTabs(guestRole);
  const remoteLeft = remoteLeftTabs(guestRole);
  useFirstStepsTracking();
  // A note left for whoever the project was handed to (#2406), once on this computer.
  useHandoverWelcome();
  // Where a project moved, renamed or copied outside the app published to, for its author to keep or replace (#2654).
  usePublishingRecovery();
  // The canvas as a visitor who asks for reduced motion sees it (#3491): this window's previews follow Zoom's toggle
  // while the editor is up, and the computer's own setting again once it is off or the editor goes.
  const reducedMotion = useStore((s) => s.previewReducedMotion);
  useEffect(() => {
    if (!reducedMotion) return;
    // Never shown as on when it could not be, or no longer is. Only this on's own answer counts: an earlier one's,
    // arriving late, never turns off a later one.
    let current = true;
    const refused = () => {
      if (!current || !getState().previewReducedMotion) return;
      setState({ previewReducedMotion: false });
      toast('Reduced motion couldn’t be shown in the preview.', 'error');
    };
    void api.setPreviewReducedMotion(true).then((shown) => shown || refused(), refused);
    const offLost = api.on('preview:reduced-motion-lost', refused);
    return () => {
      current = false;
      offLost();
      void api.setPreviewReducedMotion(false).catch(() => undefined);
    };
  }, [reducedMotion]);
  const leftTab = useStore((s) => s.leftTab);
  // A collection's Table view takes the sidebar's width while it shows the same entries (#5308).
  const tableWide = useStore(entryTableTakesSidebar);
  const sidebarShown = !!leftTab && !tableWide;
  const heldWorkspace = useStore((s) => s.workspace);
  const rightTab = useStore((s) => s.rightTab);
  const aiOpen = useStore((s) => s.aiOpen);
  const leftWidth = useStore((s) => s.leftWidth);
  const rightWidth = useStore((s) => s.rightWidth);
  // The AI column (#2895): over this computer's own project, or for a collaborator's requests to the host's AI.
  const aiOffered = useStore(aiChatOffered);
  const storedModal = useStore((s) => s.modal);
  const definitionModeOn = useStore((s) => !!s.definitionMode);
  const templateModeOn = useStore((s) => !!s.templateMode);
  const editMode = useStore((s) => s.mode === 'edit');
  // The role the author views the editor as (#5206): Publish and History wait for Author view, however they were asked for.
  const viewing = useStore(viewAsRole);
  const modal =
    storedModal && ((guestRules && !REMOTE_MODALS.has(storedModal.kind)) || (viewing && PREVIEW_HELD_MODALS.has(storedModal.kind)))
      ? null
      : storedModal;
  // Content mode (#2403) protects the site's design: nothing to insert, no Site styles, and no Site settings, whose
  // changes it refuses too.
  const contentOn = useStore((s) => contentMode(s.snapshot));
  // A project open read-only, or held by the AI, can't save the change: Unlock waits rather than asking for nothing.
  const contentHeld = useStore((s) => !!s.snapshot?.readOnly || !!s.snapshot?.aiBusy);
  // `viewing`, above, puts the preview's own band in the lock band's place.
  const leftTabs = offeredTabs(guestRules ? remoteLeft : null, contentOn);
  const rightTabs = guestRules
    ? RIGHT_TABS.filter((t) => remoteTabs.has(t))
    : contentOn
      ? RIGHT_TABS.filter((t) => t !== 'styles')
      : RIGHT_TABS;
  // A component copied before the editor last loaded is still the app's to paste (#3467).
  useEffect(() => restoreHeldCopy(), []);
  // Publish or History asked for in a View as preview (#5206), by a key or a link: said, and closed, so it never opens
  // over the author's editor once they are back unless they ask for it there.
  // A link to a change in History, or to Publish, is kept for the way back.
  useEffect(() => {
    const view = getState().viewAs;
    if (viewing && view && storedModal && PREVIEW_HELD_MODALS.has(storedModal.kind)) {
      const held = storedModal;
      setState({ modal: null });
      // Only from the same preview, and opened only over the same project's own editor with nothing else open.
      const openHeld = () => {
        const s = getState();
        if (!s.viewAs && s.snapshot?.workspaceKey === view.opening && !s.modal && !openDialogs.length) setState({ modal: held });
      };
      toast(viewAsRefusal(viewing), 'info', {
        label: 'Back to Author',
        run: () => void (getState().viewAs?.id === view.id && backToAuthor().then((back) => back && openHeld()))
      });
    }
  }, [viewing, storedModal]);
  // A view or dialog of the host's alone, asked for some other way (a command, a shortcut), gives way at once.
  useEffect(() => {
    if (!guestRole) return;
    const s = getState();
    if (guestViewRefused(s, guestRole)) setState(viewChoice(s, 'pages'));
    if (!remoteRightTabs(guestRole).has(s.rightTab)) setState({ rightTab: 'inspect' });
    // The AI column is a collaborator's alone (#769): a viewer or a copy editor never has it, however it was asked for,
    // and the right panel shows in the place it would have taken (#3008).
    if (s.aiOpen && !remoteAiOffered(guestRole)) layoutChange({ aiOpen: false, dockOpen: true });
    if (s.modal && !REMOTE_MODALS.has(s.modal.kind)) setState({ modal: null });
    // Component definitions and collection layouts are the host's: editing one everywhere, or Component Studio, is not
    // a guest's to open, however it was asked for. In Preview, a collection's layout stands for an entry the visitor
    // went to, and stays.
    if (s.definitionMode) setState({ definitionMode: null });
    if (s.templateMode && s.mode === 'edit') setState({ templateMode: null });
  }, [guestRole, leftTab, heldWorkspace, rightTab, aiOpen, storedModal, definitionModeOn, templateModeOn, editMode]);
  // So do the views that only change the design in Content mode, however they were asked for: a design edited
  // everywhere and a collection's layout are left too.
  useEffect(() => {
    if (!contentOn) return;
    const s = getState();
    if (s.leftTab && DESIGN_TABS.has(s.leftTab)) setState({ leftTab: 'pages' });
    // Site settings stays: its Project group, the design lock among it, is still the author's (#2897).
    if (s.rightTab === 'styles') setState({ rightTab: 'inspect' });
    if (s.definitionMode) setState({ definitionMode: null });
    // What was selected in the layout goes with it, so the Inspector never offers the layout's words to change (#5296).
    if (s.templateMode && s.mode === 'edit')
      setState({ templateMode: null, ...(s.selection?.owner.kind === 'template' ? { selection: null } : {}) });
  }, [contentOn, leftTab, rightTab, definitionModeOn, templateModeOn, editMode]);
  // AI features turned off (#3385) take the AI column with them, from this computer's project or the host's: the right
  // panel shows in the place it took, as it does for a guest without one (#3008).
  const aiOn = useStore(aiFeaturesOn);
  useEffect(() => {
    if (!aiOn && getState().aiOpen) layoutChange({ aiOpen: false, dockOpen: true });
  }, [aiOn]);
  const dockOpen = useStore((s) => s.dockOpen);
  // The right panel's view on screen, or null while it is hidden: what the right rail presses (lib/right-rail).
  const dockView = useStore(shownDockView);
  const windowWidth = useWindowWidth();
  // Compare sizes (#5380) counts as a panel here: a window without room for both side panels, it and the canvas shows
  // one panel at a time (#5875), and the sidebar comes back when it closes.
  const sizeCompare = useStore(sizeCompareShown);
  const onePanel = compactSidePanels(panelsWindow(windowWidth, sizeCompare));
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  useMovedContributorsNotice(opening);
  useDueEntriesNotice(opening);
  const beforeZoom = useRef<{ opening: string | undefined; leftTab: LeftTab; workspace: string | null } | null>(null);
  // When high View zoom leaves room for one panel and the editing area (#2153), the right side's one panel (the dock or
  // the AI column) stays, and the sidebar gives way: resizing never shows or hides a right-side panel by itself (#3008).
  // Widening brings the sidebar back on the list it showed, in the same workspace of the same project, if the author has
  // not opened one meanwhile (below).
  useLayoutEffect(() => {
    const s = getState();
    // The window's room, not the author: focus writing mode stays through it (#3028).
    if (!onePanel) {
      const from = beforeZoom.current;
      beforeZoom.current = null;
      // Only in the same workspace: one entered or left since (#2886) is the author's own choice of list.
      if (from && from.opening === opening && !s.leftTab && s.workspace === from.workspace) {
        // Site Preview has the sidebar put away (#4051): it is the list that comes back when Preview ends.
        const tucked = s.previewPanels;
        if (tucked && !tucked.chose.left) setState({ previewPanels: { ...tucked, leftTab: from.leftTab } });
        else setState({ leftTab: from.leftTab, focusWriting: s.focusWriting });
      }
      return;
    }
    if (!s.leftTab || !(s.dockOpen || s.aiOpen)) return;
    beforeZoom.current = { opening, leftTab: s.leftTab, workspace: s.workspace };
    setState({ leftTab: null, focusWriting: s.focusWriting });
  }, [onePanel, opening]);
  // A list the author opens meanwhile is their choice: widening brings back nothing over it, or after they close it.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (beforeZoom.current && s.leftTab && s.leftTab !== prev.leftTab) beforeZoom.current = null;
        // Site Preview ended in a one-panel window with the right side's panel back (#4051): the sidebar's list it put
        // away comes back as the window widens, as one given way for the room would.
        const owed = prev.previewPanels && !s.previewPanels && !s.leftTab ? chosenLeftTab(prev) : null;
        if (owed && panelsCompact(s))
          beforeZoom.current = { opening: s.snapshot?.workspaceKey, leftTab: owed as LeftTab, workspace: s.workspace };
      }),
    []
  );
  // The panels are drawn at their preferred widths while the canvas keeps its minimum; in a smaller window
  // they give way, and get the room back when it grows. The right side has one width, whichever of the AI, the Inspector
  // and Site styles shows, so switching between them never moves the canvas (#3021).
  const aiShown = aiOpen && aiOffered;
  // The right seam acts for the view the right side shows, or, while it is hidden, for the one it showed last.
  const lastRight = useRef<'ai' | 'right'>('right');
  if (aiShown) lastRight.current = 'ai';
  else if (dockOpen) lastRight.current = 'right';
  const rightSeam = aiShown ? 'ai' : dockOpen || !aiOffered ? 'right' : lastRight.current;
  const prefs: PanelPrefs = { left: sidebarShown ? leftWidth : null, right: dockOpen || aiShown ? rightWidth : null };
  // Compare sizes (#5380) takes its room beside the canvas first: the side panels give way to it as to a narrower
  // window, so the canvas keeps its minimum wherever the panels can make room.
  const panelRoom = panelWindow(windowWidth, sizeCompare);
  // The width the canvas needs to show its page whole: what it leaves over goes to Compare sizes (#5875).
  const compareNeed = useStore((s) => canvasNeed(s.viewport, s.zoom));
  const compareOnCanvas = useStore((s) => sizeOnCanvas(s.viewport));
  // The widest the pane is worth for its grid at its height (SizeCompare reports it): any more goes to the canvas.
  const [compareGridCap, setCompareGridCap] = useState<number | null>(null);
  const compareWant = windowWidth - panelRoom;
  const shown = fitPanels(panelRoom, prefs);
  // The Posts panel's writer takes the canvas's place, except while its post is previewed there, and so does the SEO
  // view while its panel shows (#700). The canvas stays loaded under either, out of reach.
  const workspace = useStore(activeWorkspace);
  const writing = workspace === 'write';
  const seoing = workspace === 'seo';
  const siteSetting = workspace === 'site';
  const siteOffered = leftTabs.some((t) => t.id === 'site');
  // Assets widened over the canvas (#4637): the sidebar keeps its room, and its Assets view reaches across to the right
  // side, over the canvas, which stays loaded underneath and out of reach as under the SEO view.
  const assetsWide = useStore(assetsExpandedShown);
  // Design Variations (#5175) takes the centre the same way, the chat beside it.
  const comparing = useStore(designVariationsShown);
  const covered = canvasCovered(workspace) || assetsWide || comparing;
  // Focus writing mode (#3028): the rails and the side panels are out of sight, still mounted and as they were, and the
  // writer takes the window's width.
  const focusing = useStore(focusWritingShown);
  // A field with focus in the Inspector is left as the SEO view comes in front, the first time too (it is built then).
  useLeaveInspectorForSeo();
  // What the AI column's mark says while a run goes on: a solid pulse while it works, a ring while it waits for you.
  const aiRun = useAiRunMark();
  const leaving = useStore((s) => s.leaving);
  // Main is opening another conversation (#5403): the site's own controls wait for its design, the chat does not.
  const siteHeld = useStore(siteHeldHere);
  // New project, or a project to trust, chosen from here: asked over this project, which stays open until the new
  // one has opened (#80).
  const [switching, setSwitching] = useState<
    | null
    | { kind: 'new'; redesign?: RedesignRequest; wordpress?: WordPressStart; website?: WebsiteStart }
    | { kind: 'duplicate' }
    | ({ kind: 'trust'; replaces?: string; separately?: string } & TrustRequest)
    | { kind: 'different'; found: DifferentProject; page?: string }
    | { kind: 'sites'; sites: SiteDiscovery }
  >(null);
  // A project being opened from here takes no second Open or New project until it has answered: its reply (a
  // trust prompt, the switch itself) must not land over a dialog started meanwhile.
  const openingProject = useRef(false);
  // Open a project from here (a chooser with no `dir`): cancelling, or a project that cannot be opened, leaves this
  // one as it is. Duplicate's Open copy uses it too. `recent`: chosen from Open Recent (#4146), so a project whose folder
  // has gone since it was listed is looked for as Welcome's Find folder… does (#217), with no error. `replaces`: that
  // missing entry, which the project found takes over. `dropped`: a folder or file dropped on the window or handed to the
  // app (#4563), answered as Welcome answers a drop: a website or WordPress site starts a new project, and a folder of
  // them offers them to choose from. `separately`: another project than the missing entry's, by its ID, which the author
  // chose to open all the same (#6371).
  const openProject = (
    dir?: string,
    opts?: { folder?: boolean; replaces?: string; separately?: string; recent?: boolean; page?: string; dropped?: boolean }
  ) => {
    if (openingProject.current) return;
    openingProject.current = true;
    // A project or folder named now takes the place of one the system handed over that has waited (lib/folder-handoff);
    // one chosen in a chooser does once it is chosen, so a chooser cancelled leaves the handed one to open.
    if (dir !== undefined) forgetHandedPath();
    perfMark('open.requested', { chosen: dir === undefined ? 'dialog' : 'path' });
    // The project this was asked over: an offer in the reply belongs to it, and goes when it does.
    const askedIn = getState().snapshot?.workspaceKey;
    // A retry (a repaired project, a project beside the folder chosen) is still for the missing entry, if any, and still
    // shows the page a link asked for.
    const still =
      opts?.replaces === undefined && opts?.page === undefined
        ? undefined
        : { replaces: opts.replaces, separately: opts.separately, page: opts.page };
    const sayDamaged = damagedReply(askedIn, (d) => openProject(d, still), still);
    let findInstead: (() => void) | null = null;
    void api.projects
      .open(
        dir,
        opts?.folder || opts?.replaces !== undefined || opts?.recent || opts?.page || opts?.dropped
          ? {
              folder: opts.folder,
              replaces: opts.replaces,
              separately: opts.separately,
              recent: opts.recent,
              page: opts.page,
              ...(opts.dropped ? { dropped: true } : {})
            }
          : undefined
      )
      .then(
        (r) => {
          if (dir === undefined && chosenIn(r)) forgetHandedPath();
          if (r.needsTrust) setSwitching({ kind: 'trust', ...r.needsTrust, replaces: opts?.replaces, separately: opts?.separately });
          // Another project than the one looked for (#6371), answered before anything was asked of this one, so it holds
          // nothing to let go; not said over another project, or while this one is being closed.
          else if (!r.ok && r.different) {
            if (!getState().leaving && getState().snapshot?.workspaceKey === askedIn)
              setSwitching({ kind: 'different', found: r.different, page: opts?.page });
          }
          // A website or a WordPress site dropped here starts a new project from it, as on Welcome (#3698, #4562); a
          // folder of projects and websites offers them (#4563). This project stays open until one is chosen and made.
          // Nothing was asked of this project for them (no hold to let go), and none is offered over it once it is
          // being closed, or another has taken its place.
          else if (!r.ok && (r.wordpress || r.website || r.sites)) {
            if (getState().leaving || getState().snapshot?.workspaceKey !== askedIn) return;
            if (r.sites) setSwitching({ kind: 'sites', sites: r.sites });
            else setSwitching({ kind: 'new', wordpress: r.wordpress, website: r.website });
          } else if (!r.ok && r.missing && dir !== undefined) {
            // Answered before anything was asked of this project (no save, no question), so it holds nothing to let go.
            // Looked for once this open has ended, and only while this project is still the one shown.
            findInstead = () => {
              if (!getState().leaving && getState().snapshot?.workspaceKey === askedIn)
                openProject(undefined, { folder: true, replaces: dir });
            };
          } else if (!r.ok) {
            // Leaving was agreed but the switch did not happen: this project takes input again.
            endEditingHold();
            if (r.damaged) return sayDamaged(r.damaged);
            // A folder beside a project offers that project (#1433), while this one is open and no live session has
            // taken its place: a project of the author's own opens only once they have left it, as Open project does.
            // Nor while this project is being closed: the notice is outside the editor that leaving holds.
            const offer = nearbyOffer(
              r.nearby,
              (d) => {
                if (showsRemote()) toast('Leave the live session first: a project of your own opens once you have left.', 'info');
                else if (!getState().leaving && getState().snapshot?.workspaceKey === askedIn) openProject(d, still);
              },
              askedIn
            );
            if (r.message) toast(r.message, 'error', offer);
          }
        },
        (e: unknown) => {
          endEditingHold();
          toast(`Could not open the project: ${errorText(e)}`, 'error');
        }
      )
      .finally(() => {
        openingProject.current = false;
        findInstead?.();
      });
  };
  // A folder or file dragged onto the window from the desktop where no part of the editor takes it (#4563): a cue over
  // the window, and a drop opens it as one dropped on Welcome is, over this project, which stays open until the other
  // opens. Not while a project is on its way, a dialog or menu is up, this one is closing, or another computer's is shown.
  const [folderDrop, setFolderDrop] = useState(false);
  const openDropped = useRef(openProject);
  openDropped.current = openProject;
  useEffect(
    () =>
      watchWindowDrops(window, {
        takes: () => !openingProject.current && !openDialogs.length && !openMenus.count && !getState().leaving && !showsRemote(),
        cue: setFolderDrop,
        pathOf: (f) => api.pathForFile(f),
        dropped: (what) => ('message' in what ? toast(what.message, 'error') : openDropped.current(what.path, { dropped: true }))
      }),
    []
  );
  // A folder or file the system handed to the app (#4563), opened as one dropped here is, once nothing is in the way.
  useEffect(
    () =>
      takeHandedPaths((path) => {
        if (openingProject.current || openDialogs.length || openMenus.count || getState().leaving) return false;
        if (showsRemote()) toast('Leave the live session first: a project of your own opens once you have left.', 'info');
        else openDropped.current(path, { dropped: true });
        return true;
      }),
    []
  );
  // Joined, so each new snapshot (a fresh array over IPC) does not repeat the same notes.
  const recovery = useStore((s) => s.snapshot?.recoveryNotes.join('\n') ?? '');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = commandHeld(e);
      // An open dialog owns the keyboard; only Cmd/Ctrl+K (toggle the command menu) passes through.
      // An open dialog owns the keyboard. Cmd/Ctrl+K only toggles the command menu itself; it never
      // replaces another dialog (which could hold an unsaved draft).
      if (openMenus.count) return;
      // While a frame has focus, its keys are the page's, and editor shortcuts come from the main process's
      // forwarded copy (see App). A key that still reaches this document then (injected input, a page still
      // loading) must not run a second time, or in Preview at all.
      if (document.activeElement instanceof HTMLIFrameElement) return;
      if (openDialogs.length && !(mod && e.key.toLowerCase() === 'k' && getState().modal?.kind === 'cmdk')) return;
      // Wrap and Ungroup are Cmd/Ctrl+G and Shift+Cmd/Ctrl+G alone: with Alt it is another key (AltGr on some layouts).
      if (mod && e.altKey && e.key.toLowerCase() === 'g') return;
      // Back and Forward through the visitor's journey in Preview, as a browser's keys do, outside text fields and
      // never for a key a control already used (a panel divider takes Alt+Left and Alt+Right to resize).
      const chord = { key: e.key, code: e.code, meta: e.metaKey, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey };
      const dir = visitorStepKey(chord, api.platform === 'darwin');
      if (dir && getState().mode === 'preview' && !canvasCovered(activeWorkspace(getState())) && !isTyping(e) && !e.defaultPrevented) {
        e.preventDefault();
        if (!getState().leaving) stepVisitor(dir);
        return;
      }
      // The canvas's zoom and the switch between Edit and Preview (#4198), from anywhere in the editor but text being
      // typed (a field, the code editor) and a key a control already used. Covered by another workspace, the canvas
      // takes none of them, and the key goes on.
      const canvasCommand = canvasCommandKey(chord, api.platform === 'darwin');
      if (canvasCommand) {
        if (canvasKeyFree(e) && runCanvasCommand(canvasCommand, e.repeat)) e.preventDefault();
        return;
      }
      // Cursor chat (#4646): `/` with the pointer on the page opens a remark beside it, in a live session the others are
      // shown it in. Never from text being typed, a menu or a dialog of the editor's (nor over one), nor held down; when
      // nothing opens, the key goes on.
      if (isCursorChatKey(chord) && !e.repeat && cursorChatKeyFree(e) && !getState().modal && openCursorChat()) {
        e.preventDefault();
        return;
      }
      // Any other chord with Command or Control (a Mac's Control-E in a field) is no command of the editor's, and no bare
      // key either: Control-Backspace never deletes the selection.
      if (!mod && (e.metaKey || e.ctrlKey)) return;
      // Undo and Redo from a control without text history of its own (a select, a checkbox, the empty chat composer) undo
      // the project. Never a key an input method is composing with: that text is the field's.
      const history =
        mod &&
        !e.altKey &&
        ['z', 'y'].includes(e.key.toLowerCase()) &&
        !e.isComposing &&
        e.keyCode !== 229 &&
        focusedSurface(e.target as HTMLElement) !== 'text';
      const askAi = isAskAiKey(chord);
      const editorWide = editorWideKey(chord, api.platform === 'darwin');
      // The panel shortcuts (Cmd/Ctrl+\ and Shift+Cmd/Ctrl+\) and Edit with AI type nothing, so they work from a field too.
      // Escape in a checkbox or other button-like input (or a closed select of the SEO view or Site settings, whose open
      // list keeps the key) is no typing: it leaves the SEO view or Site settings all the same. Held down, it acts once,
      // so the repeats never reach the page the view has just given back.
      if (e.key === 'Escape' && e.repeat) return;
      // Escape in the writer leaves focus writing mode (#3028), once nothing in it took the key first: a tooltip, a field
      // putting its saved text back, a popover or menu (above), a dialog (above), an input method. With nothing focused
      // (a field's Escape leaves it), it is the writer's too: everything else is out of sight.
      const target = e.target as Element | null;
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !e.isComposing &&
        e.keyCode !== 229 &&
        !getState().modal &&
        focusWritingShown(getState()) &&
        (target === document.body || target?.closest?.('.post-writer-holder'))
      ) {
        e.preventDefault();
        holdingWriterPlace(() => setState({ focusWriting: null }));
        return;
      }
      // Nor is Escape in the layout band's closed entry picker (an open one takes the key itself): it leaves the layout.
      // Nor in the closed axis picker of Component Studio's board, which it closes, or the component band's closed preview
      // pickers (any preview field there while the board is open), or the variant pickers of a theme component shown
      // from the Components tab (#3470), which it closes too.
      const typing =
        isTyping(e) &&
        !(
          e.key === 'Escape' &&
          (getState().workspace === 'seo' || getState().workspace === 'site') &&
          ((e.target instanceof HTMLInputElement && ['checkbox', 'radio', 'button', 'range'].includes(e.target.type)) ||
            e.target instanceof HTMLSelectElement)
        ) &&
        // Nor in a workspace's empty search or closed list filter marked for it (data-escape-exits: the SEO view's,
        // Content's, a collection's, Integrations'): a search's own Escape empties it first, so once empty the next one
        // steps back or leaves, as from anywhere else in the workspace. Never while an input method composes.
        !(
          e.key === 'Escape' &&
          !e.isComposing &&
          e.keyCode !== 229 &&
          !!getState().workspace &&
          ((e.target instanceof HTMLInputElement && e.target.value === '') || e.target instanceof HTMLSelectElement) &&
          e.target.hasAttribute('data-escape-exits')
        ) &&
        !(
          e.key === 'Escape' &&
          e.target instanceof HTMLSelectElement &&
          !!e.target.closest('[data-testid="template-strip"], [data-testid="studio-board"], [data-testid="component-preview"]')
        ) &&
        // Nor in the design options a theme component shown from the Components tab offers in the Inspector (#6838),
        // radio rows that take no typing: Escape closes it from there as from its own bar.
        !(
          e.key === 'Escape' &&
          e.target instanceof HTMLInputElement &&
          e.target.type === 'radio' &&
          !!e.target.closest('.insp-component-preview')
        ) &&
        // Nor in Design Variations' own controls (#5175): its switches, its width and backdrop, its closed page picker.
        !(
          e.key === 'Escape' &&
          !!(e.target as Element | null)?.closest?.('[data-testid="design-variations"]') &&
          (e.target instanceof HTMLSelectElement ||
            (e.target instanceof HTMLInputElement && ['checkbox', 'radio', 'button', 'range'].includes(e.target.type)))
        ) &&
        // A closed preview picker in the component band, as its buttons and switches are (an open list takes the key
        // itself); and, while Studio's board is open, any preview field there: one holding typed text keeps Escape to
        // put it back, so one that lets it through has nothing to undo.
        !(
          e.key === 'Escape' &&
          !!(e.target as Element | null)?.closest?.('.mode-band') &&
          (e.target instanceof HTMLSelectElement || !!getState().definitionMode?.studio?.board)
        );
      // On Component Studio's board, the selection under it is out of sight: nothing but Escape, Undo and Redo and the
      // editor-wide shortcuts acts from there (no Delete, move or paste on a layer it covers). Nor from nowhere while it
      // is open (focus on a frame or control of the board's that went), which would otherwise reach the page under it.
      if (
        ((e.target as Element | null)?.closest?.('[data-testid="studio-board"]') ||
          ((e.target === document.body || e.target === document.documentElement) && !!getState().definitionMode?.studio?.board)) &&
        e.key !== 'Escape' &&
        !history &&
        !askAi &&
        !editorWide
      )
        return;
      // F6 is the capture listener's alone (onPaneKey), with or without a modifier.
      if (e.key === 'F6') return;
      // The code editor keeps Cmd/Ctrl+/ for commenting lines, even where it has nothing to comment.
      if (mod && e.key === '/' && !askAi && (e.defaultPrevented || e.altKey || (e.target as Element | null)?.closest?.('.cm-editor')))
        return;
      if (typing && !history && !askAi && !editorWide) return;
      // Delete removes the canvas selection only from the canvas, Layers or the Insert tile that just made it, never
      // from a button or row in another panel (an Assets tile, a page row) (lib/clip-keys).
      if (
        !mod &&
        (e.key === 'Delete' || e.key === 'Backspace') &&
        !deleteKeyIsEditors(e.target as HTMLElement, document.body, getState().selection, e.repeat)
      )
        return;
      // Cut, copy and paste of sections and elements: Copy only from the page, Layers, the selection's own controls and
      // that Insert tile, Cut only from where Delete is, Paste from any control that takes no typing.
      const clipChord = ({ c: 'copy', x: 'cut', v: 'paste' } as const)[e.key.toLowerCase() as 'c' | 'x' | 'v'];
      if (mod && !askAi && clipChord && !clipKeyIsEditors(clipChord, e.target as HTMLElement, document.body, getState().selection)) return;
      if (handleShortcut(e.key, mod, e.shiftKey, askAi, e.repeat)) e.preventDefault();
    };
    const onCmd = (e: Event) => {
      if (openDialogs.length || openMenus.count || getState().leaving) return;
      const detail: unknown = (e as CustomEvent).detail;
      // File → Open Recent, or the App menu's recent projects (#4146), names the project it opens.
      const recentDir = openRecentDir(detail);
      const cmd = recentDir !== null ? 'open-recent' : typeof detail === 'string' ? detail : '';
      if (
        openingProject.current &&
        (cmd === 'open-project' ||
          cmd === 'open-recent' ||
          cmd === 'open-project-folder' ||
          cmd === 'new-project' ||
          cmd === 'browse-themes' ||
          cmd === 'duplicate-project' ||
          cmd === 'version-history' ||
          cmd === 'save-version' ||
          cmd === 'import' ||
          cmd === 'settings' ||
          cmd === 'keyboard-shortcuts' ||
          cmd === 'studio-help')
      )
        return;
      // Help → Studio Help (#5809) is the app's own, so it opens over this project and a host's alike.
      if (cmd === 'studio-help') return setState({ modal: { kind: 'help' } });
      // The host's project, as a guest in its live session (#766): nothing of this computer's opens over it, and
      // closing it is leaving the session.
      if (showsRemote()) {
        if (cmd === 'close-project') void confirmLeaveLive();
        else if (LOCAL_PROJECT_COMMANDS.has(cmd))
          toast('Leave the live session first: a project of your own opens once you have left.', 'info');
        else if (cmd === 'settings') setState({ modal: { kind: 'settings' } });
        else if (cmd === 'keyboard-shortcuts') setState({ modal: KEYBOARD_SHORTCUTS });
        return;
      }
      // Viewing the editor as another role (#5206): publishing, importing and saved versions wait for Author view.
      const previewing = viewAsRole(getState());
      if (previewing && PREVIEW_HELD_MENU.has(cmd)) return toast(viewAsRefusal(previewing), 'info');
      // Joining another computer's session closes this project first; the dialog says so.
      if (cmd === 'join-live') setState({ joinOpen: true });
      if (cmd === 'publish') setState({ modal: { kind: 'export' } });
      if (cmd === 'publish-changes') publishChanges();
      if (cmd === 'export') setState({ modal: { kind: 'export', tab: 'files' } });
      if (cmd === 'settings') setState({ modal: { kind: 'settings' } });
      // Help → Keyboard Shortcuts (#4154): the reference, as Cmd/Ctrl+/ opens it.
      if (cmd === 'keyboard-shortcuts') setState({ modal: KEYBOARD_SHORTCUTS });
      // Leaving the project saves what is being typed first (the main process asks; see lib/leave.ts).
      if (cmd === 'close-project') void closeProject();
      // Switching projects from the editor uses the same New project and Trust dialogs as Welcome, shown over
      // this project: cancelling them, or a project that cannot be made or opened, leaves it as it is.
      if (cmd === 'open-project' || cmd === 'open-project-folder')
        openProject(undefined, cmd === 'open-project-folder' ? { folder: true } : undefined);
      if (recentDir !== null) openProject(recentDir, { recent: true });
      if (cmd === 'new-project') {
        perfMark('newProject.requested', { from: 'menu' });
        setSwitching({ kind: 'new' });
      }
      // The Themes view (#5145), over this project: a project started from it switches to the new one.
      if (cmd === 'browse-themes') setState({ themesOpen: true });
      if (cmd === 'import') void importIntoSite();
      if (cmd === 'duplicate-project') setSwitching({ kind: 'duplicate' });
      if (cmd === 'version-history' || cmd === 'save-version') setState({ modal: { kind: 'history', tab: 'versions' } });
    };
    // The project behind a switch dialog has closed (the switch happened): the dialog was about it, so it goes too.
    const offClosed = api.on('project:closed', () => setSwitching(null));
    // Site styles → Change theme → Create a redesigned copy: New project on the theme chosen there, carrying this
    // project's details, collections and library over.
    const onRedesign = (e: Event) => {
      const redesign = redesignRequestOf(e);
      if (redesign) setSwitching({ kind: 'new', redesign });
    };
    window.addEventListener(REDESIGN_EVENT, onRedesign);
    // F6 is heard first, before any control can keep it (a rename field stops its keys going further), and types
    // nothing, so it works from a field too. With the page focused, the main process's forwarded copy runs it (see App).
    const onPaneKey = (e: KeyboardEvent) => {
      if (e.key !== 'F6' || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      // Nor while a screenshot's region selector holds the keyboard (#4538).
      if (
        document.activeElement instanceof HTMLIFrameElement ||
        openMenus.count ||
        openDialogs.length ||
        getState().modal ||
        getState().regionCapture
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      handleShortcut('F6', false, e.shiftKey);
    };
    const onFocusIn = (e: FocusEvent) => notePaneFocus(e.target as Element | null);
    window.addEventListener('keydown', onPaneKey, true);
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('keydown', onKey);
    // Typing or changing a control anywhere in the editor is a change started: Undo and Redo pressed before it and not
    // sent yet are dropped (#4058).
    window.addEventListener('input', noteInput, true);
    window.addEventListener('builder-command', onCmd);
    // A confirmed siteorigin:// link's folder (#4578) opens as Open project opens one from here: this project stays
    // unless the other opens, and the link's page is carried through its trust prompt.
    const offLinks = registerLinkOpener({
      busy: () => openingProject.current || getState().leaving,
      open: (dir, page) => openProject(dir, page ? { page } : undefined)
    });
    // A File menu command chosen while there was no window (macOS) is sent now that the editor can act on it.
    api.menuReady();
    // Keep the native View menu's panel and mode items in sync with this editor (#2889).
    let lastView: EditorViewMenuSnapshot | null = null;
    let publishedView = false;
    const publishView = (next: EditorViewMenuSnapshot | null) => {
      if (publishedView && sameEditorViewMenuSnapshot(lastView, next)) return;
      publishedView = true;
      lastView = next;
      api.menuViewState(next);
    };
    const offViewCmd = api.on('menu:view-command', ({ action, target }) => {
      // A dialog takes no View command (#4119): the menu shows them unavailable meanwhile, and one that slips through is
      // said, not dropped without a word. The Command menu takes its own item, which closes it, as Cmd/Ctrl+K does (#4195).
      if (refusedUnderDialog(action === 'command-menu') || openMenus.count || getState().leaving) return;
      runViewMenuAction(action, target);
    });
    publishView(editorViewMenuSnapshot(getState()));
    const offViewStore = useStore.subscribe((s) => publishView(editorViewMenuSnapshot(s)));
    const offViewHolders = watchViewMenuHolders(() => publishView(editorViewMenuSnapshot(getState())));
    return () => {
      cancelPendingAiFocus();
      offViewStore();
      offViewHolders();
      offViewCmd();
      api.menuViewState(null);
      window.removeEventListener('keydown', onPaneKey, true);
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('input', noteInput, true);
      window.removeEventListener('builder-command', onCmd);
      offLinks();
      offClosed();
      window.removeEventListener(REDESIGN_EVENT, onRedesign);
    };
  }, []);

  useEffect(() => {
    if (recovery) recovery.split('\n').forEach((n) => toast(n));
  }, [recovery]);
  // An outside edit of a code component refused for its errors is told as it happens, once, and its notice goes when
  // the file is put right (#1533). Project health and the component's source editor keep saying so meanwhile.
  // Kept as JSON, so each new snapshot (a fresh array over IPC) does not toast the same refusals again.
  const refusedSources = useStore((s) =>
    JSON.stringify(
      (s.snapshot?.diagnostics ?? []).filter((d) => d.code === EXTERNAL_SOURCE_REFUSED && d.severity === 'error').map((d) => d.message)
    )
  );
  const refusalToasts = useRef(new Map<string, number>());
  useEffect(() => {
    const now = new Set(JSON.parse(refusedSources) as string[]);
    for (const [text, id] of refusalToasts.current) if (!now.has(text)) (dismissToast(id), refusalToasts.current.delete(text));
    for (const text of now) if (!refusalToasts.current.has(text)) refusalToasts.current.set(text, toastWithId(text, 'error'));
  }, [refusedSources]);

  useEffect(() => followSmallWindowEdits(), []);

  useEffect(() => {
    const unsub = useStore.subscribe((s, prev) => {
      // The author's list, not the sidebar site Preview put away for the canvas (#4051): their saved layout stays.
      // Nor the list Preview's end could not give back for want of room: the update that ends it saves a list only if it
      // asked for one.
      const ended = !!prev.previewPanels && !s.previewPanels && !leftTabAsked();
      const left = ended ? chosenLeftTab(prev) : chosenLeftTab(s);
      if (left !== chosenLeftTab(prev)) saveLocal({ leftTab: (left as LeftTab) ?? undefined, rightTab: s.rightTab });
      else if (s.rightTab !== prev.rightTab) saveLocal({ rightTab: s.rightTab });
      // Over this computer's own project: a guest's column is the session's, not the project's.
      // Only the author's own choice: never the column given way for another panel, or for want of room.
      if (s.aiOpen !== prev.aiOpen && aiOpenAsked() && !layoutDrivenNow() && s.screen === 'editor' && !isRemoteShell(s))
        saveLocal({ aiOpen: s.aiOpen });
    });
    return unsub;
  }, []);

  // A post's preview ends however it is left (Back to writing, Edit, another post opened): the canvas goes back to the
  // page the editor shows, and the writer shows again.
  useEffect(() => {
    // Preview chosen in the toolbar while writing, waiting for the writer's save: the request, while it still owns the
    // change it asked for. Leaving the writer, choosing a mode or opening another project meanwhile ends it.
    let pending: { askedIn: string | undefined } | null = null;
    return useStore.subscribe((s, prev) => {
      const fate = pending ? waitingPreview({ ...s, workspaceKey: s.snapshot?.workspaceKey }, pending.askedIn) : null;
      if (fate && fate !== 'waits') {
        pending = null;
        // The writer left (another panel, the SEO view) before the post's preview began: the mode it asked for goes back
        // to Edit at once, so the page shows as it was and the writer comes back with Edit. Decided from the state
        // alone, so an update made inside another (a panel closing in a small window) never loses it.
        if (fate === 'undone') return setMode('edit');
      }
      // Where the last preview's visitor went is not where the next one starts: the post is on its way again.
      if (s.postView !== prev.postView && s.postPreviewAt !== null) setState({ postPreviewAt: null });
      if (prev.postView === 'preview' && s.postView === 'write') {
        if (s.mode === 'preview') setMode('edit');
        showEditedPage();
      } else if (s.postView === 'preview' && prev.mode === 'preview' && s.mode === 'edit') setState({ postView: 'write' });
      // Preview chosen in the toolbar while writing: the post open is what is previewed, once what was typed is saved.
      else if (prev.mode === 'edit' && s.mode === 'preview' && s.workspace === 'posts' && s.postView === 'write') {
        if (!s.post) return setState({ postView: 'preview' });
        // The writer stays until what it holds is saved: text that could not be stays in view, with its note. A guest's
        // published post saves nothing: it previews as it is, for a note on it (#4323).
        const asked = s.post;
        const claim = claimWriterPane();
        const request = (pending = { askedIn: s.snapshot?.workspaceKey });
        void (guestReadsPost(s, asked) ? Promise.resolve(true) : saveOpenPost()).then((saved) => {
          // Ended meanwhile: whatever the author did since is theirs.
          if (pending !== request) return;
          pending = null;
          const now = getState();
          if (now.mode !== 'preview' || now.workspace !== 'posts' || now.postView !== 'write') return;
          // Content's Add collection asked for since: the later click wins, and the preview does not start.
          if (!ownsWriterPane(claim)) return setMode('edit');
          // Another post opened while this one saved: the preview was this one's, and the other's text may not be saved.
          if (now.post?.collectionId !== asked.collectionId || now.post?.entryId !== asked.entryId) return setMode('edit');
          if (!saved) {
            setMode('edit');
            return toast(
              `Part of the ${entryNounLower(now.snapshot?.state.collections[asked.collectionId])} is not saved yet, so the preview would not show it. See the note above its text.`,
              'error'
            );
          }
          const c = now.post && now.snapshot?.state.collections[now.post.collectionId];
          const e = c && now.post && Object.hasOwn(c.entries, now.post.entryId) ? c.entries[now.post.entryId] : undefined;
          const route = c && e ? entryRoute(c, e) : undefined;
          // A record with no page of its own (#675) has nothing to preview: the writer stays.
          if (c && e && route === undefined) {
            setMode('edit');
            return toast(`“${e.title}” has no page of its own: it shows wherever a list of ${entriesInSentence(c)} does.`, 'info');
          }
          setState({ postView: 'preview' });
          // Unless the preview ended meanwhile (a page chosen): the canvas stays on that page, which the editor names.
          if (e && route !== undefined)
            requestAnimationFrame(() => getState().postView === 'preview' && getState().post?.entryId === e.id && visitAddress(route));
        });
      }
    });
  }, []);

  // A panel that closes around the focused control (its shortcut, its splitter's menu) hands focus to the
  // control that opens it again: the view's rail button, on the left rail or the right (#2965). The AI column hands it
  // back to where it was before the column opened (#2895), else to the dock it brings back, or else to its rail button.
  // A dock put away for the AI leaves focus to the AI.
  const beforeAi = useRef<HTMLElement | null>(null);
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        const a = document.activeElement;
        const label = LEFT_TABS.find((t) => t.id === prev.leftTab)?.label;
        if (prev.leftTab && !s.leftTab && label && a?.closest('.side-panel'))
          requestAnimationFrame(() => document.querySelector<HTMLElement>(`.rail:not(.rail-right) [aria-label="${label}"]`)?.focus());
        const hidden = shownDockView(prev);
        if (hidden && !s.dockOpen && !s.aiOpen && !s.dockSteppedAside && a?.closest('.dock'))
          requestAnimationFrame(() => document.querySelector<HTMLElement>(`.rail-right [data-rail="${hidden}"]`)?.focus());
        // The dock stepped aside for a workspace (#2899) around the focused control, as one of its own links opened it, or
        // while a dialog that opened it has focus (the command menu), whose opener it may hide: focus goes to the
        // workspace, never the toolbar or nowhere, unless the workspace or the dialog puts it somewhere itself. Two
        // frames: the workspace is drawn, and a closing dialog has given focus back, by then.
        if (prev.dockOpen && !s.dockOpen && s.dockSteppedAside && a?.closest('.dock, [role="dialog"]')) {
          const opening = s.snapshot?.workspaceKey;
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              const now = getState();
              if (now.snapshot?.workspaceKey !== opening || now.dockOpen || !canvasCovered(activeWorkspace(now))) return;
              const at = document.activeElement;
              if (at && at !== document.body && canFocus(at) && !at.closest('.dock')) return;
              paneTarget('main')?.focus();
            })
          );
        }
        if (s.snapshot?.workspaceKey !== prev.snapshot?.workspaceKey) beforeAi.current = null;
        if (!prev.aiOpen && s.aiOpen)
          beforeAi.current = a instanceof HTMLElement && a !== document.body && !a.closest('#editor-ai') ? a : null;
        // The dock put away around the focused control: focus goes to the AI that took its place, unless whatever
        // opened it puts focus there itself (the message box).
        if (prev.dockOpen && !s.dockOpen && s.aiOpen && a?.closest('.dock'))
          requestAnimationFrame(() => {
            const now = document.activeElement;
            if (!now || now === document.body || !canFocus(now))
              document.querySelector<HTMLElement>('#editor-ai .ai-column-title')?.focus();
          });
        if (prev.aiOpen && !s.aiOpen) {
          const back = beforeAi.current;
          beforeAi.current = null;
          // Only when focus was in the column (its splitter's menu included), or went with it: focus the author has moved
          // elsewhere stays there.
          if (!(a?.closest('#editor-ai, .seam.ai, [role="menu"]') || !a || a === document.body)) return;
          // Two frames: a dock brought forward in the column's place is drawn by then.
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              const now = document.activeElement;
              if (now && now !== document.body && !now.closest('#editor-ai')) return;
              // The right panel brought forward in the column's place takes focus (#3008); hidden on its own, the column gives
              // focus back to where it came from.
              const dock = getState().dockOpen ? paneTarget('dock') : null;
              (dock ?? (canFocus(back) ? back : document.querySelector<HTMLElement>('.rail-right [data-rail="ai"]')))?.focus();
            })
          );
        }
      }),
    []
  );

  // The sidebar view a seam brings back after Enter hid the sidebar.
  const lastLeftTab = useRef<LeftTab>(leftTab ?? 'pages');
  useEffect(
    () =>
      useStore.subscribe((s) => {
        if (s.leftTab) lastLeftTab.current = s.leftTab;
      }),
    []
  );

  // The band names the component edited on the canvas, so it goes while the SEO view or Site settings covers the canvas:
  // its buttons would act on what is out of sight. The mode itself is kept for when the canvas shows again.
  const definitionMode = useStore((s) => s.definitionMode);
  const defining = seoing || siteSetting ? null : definitionMode;
  // The page row is outlined only while the page itself is what the inspector shows, on screen.
  const pageInspected = useStore(
    (s) => s.mode === 'edit' && !s.selection && !s.definitionMode && s.dockOpen && s.rightTab === 'inspect' && !activeWorkspace(s)
  );
  const defName = useStore((s) =>
    s.definitionMode ? (s.snapshot?.state.components[s.definitionMode.definitionId]?.name ?? 'component') : null
  );
  // Where the component is used, by page name, bounded so the band stays one line: "Home and About", "4 pages".
  const defPlaces = useStore((s) => {
    if (!s.definitionMode || !s.snapshot) return '';
    const names = [...new Set(instancesOf(s.snapshot.state, s.definitionMode.definitionId).map((u) => u.label))];
    return names.length > 3
      ? `${names.length} pages`
      : names.length > 1
        ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
        : (names[0] ?? '');
  });
  const defUses = useStore((s) =>
    s.definitionMode && s.snapshot ? instancesOf(s.snapshot.state, s.definitionMode.definitionId).length : 0
  );
  // A storefront template shows on the store's pages without being placed on any (#3219).
  const defTemplate = useStore((s) =>
    s.definitionMode && s.snapshot ? templateKindOf(s.snapshot.state, s.definitionMode.definitionId) : null
  );
  // While Style styles one option of the component (#6873), who a style change reaches, as the Inspector says it.
  const defLook = useStore((s) => {
    const dm = s.definitionMode;
    const st = s.snapshot?.state;
    const v = s.variantStyle;
    if (!dm || !st || v?.definitionId !== dm.definitionId || !Object.hasOwn(st.components, dm.definitionId)) return null;
    const def = st.components[dm.definitionId];
    // Only while the Inspector's selection takes the option's styles, as its header says: one that can't is styled
    // on the base design. The rest of the band says who other changes reach, which the Inspector's header also says.
    const look = styledLookHere(def, v, s.selection);
    if (!look) return null;
    const r = lookReach(st, def, look);
    return `Styling ${lookName(def, look)} only. Style changes reach ${placementsReached(r.showing, r.of, r.maybe)}.`;
  });
  const defInfo = defName ? { name: defName, uses: defUses, places: defPlaces, template: defTemplate } : null;
  // Component Studio shows the component on its own (see lib/studio); a project component edited on a page can open there.
  const studio = useStore((s) => !!s.definitionMode?.studio);
  // Edit with AI from the studio's band (#3471), as from the component's card: the chat, ready for a request about all of it.
  const askComponent = useStore(editWithAiOffered);
  const devMode = useStore((s) => !!s.settings?.developerMode);
  const projectReadOnly = useStore((s) => !!s.snapshot?.readOnly);
  const doneRef = useRef<HTMLButtonElement>(null);
  const studied = useStore((s) =>
    s.definitionMode && s.snapshot && Object.hasOwn(s.snapshot.state.components, s.definitionMode.definitionId)
      ? s.snapshot.state.components[s.definitionMode.definitionId]
      : undefined
  );
  // Entering and leaving the mode is announced from a region that is always mounted, so it is heard.
  // Keyed on the view too, so opening the same component in Component Studio is heard.
  const modeKey = defName ? `${studio ? 'studio' : 'everywhere'}\u0000${defName}` : null;
  const modeAnnouncement = useTransitionAnnouncement(modeKey, (prev, next) => {
    const [view, name] = (next ?? prev ?? '').split('\u0000');
    if (next)
      return view === 'studio'
        ? `${name} in Component Studio. Design changes apply everywhere; the preview choices change only what you see.`
        : `Editing ${name} everywhere. Design changes apply wherever it is used.`;
    return prev ? `Finished editing ${name} everywhere` : null;
  });
  // The right panel's views (#2965): the right rail names and switches them, and each has its own one header.
  const dockViews: Record<RightTab, { label: string; panel: () => ReactNode }> = {
    inspect: {
      label: 'Inspector',
      panel: () =>
        timedPanel(
          'inspect',
          <ShownOnce shown={dockView === 'inspect'}>
            <Hideable hidden={dockView !== 'inspect'} covered={focusing} show={showInspector}>
              <PanelFailure name="Inspector" resetKey={opening}>
                <Inspector />
              </PanelFailure>
            </Hideable>
          </ShownOnce>
        )
    },
    styles: {
      label: 'Site styles',
      panel: () =>
        timedPanel(
          'styles',
          <ShownOnce shown={dockView === 'styles'}>
            <Hideable hidden={dockView !== 'styles'} covered={focusing} show={openSiteStyles}>
              <PanelFailure name="Site styles" resetKey={opening}>
                <SiteStyles />
              </PanelFailure>
            </Hideable>
          </ShownOnce>
        )
    }
  };

  return (
    <div
      className={`editor${defining ? ' defining' : ''}${pageInspected ? '' : ' page-quiet'}${sidebarShown ? '' : ' no-sidebar'}${dockOpen || aiShown ? '' : ' no-right'}`}
      inert={leaving || undefined}
    >
      <Toolbar />
      {defining && defInfo && (
        <div
          className={`mode-band${studio ? ' studio' : ''}`}
          role="region"
          aria-label={studio ? `${defInfo.name} in Component Studio` : `Editing ${defInfo.name} everywhere`}
        >
          <p className="mode-band-text">
            <Component aria-hidden="true" />
            <strong>{studio ? `${defInfo.name} in Component Studio` : `Editing ${defInfo.name} everywhere`}</strong>
            {/* Design changes reach every placement; what a placement keeps of its own (what it fills in, a part
                restyled there) is said once, by the Inspector beside the fields. */}
            <span>
              {defLook && !defInfo.template
                ? defLook
                : defInfo.template
                  ? `Design changes reach every ${defInfo.template} page of the store.`
                  : defInfo.uses === 0
                    ? 'Not placed anywhere yet. Design changes reach wherever you add it.'
                    : defInfo.uses === 1
                      ? `Design changes reach its one placement, on ${defInfo.places}.`
                      : `Design changes reach ${everyPlacement(defInfo.uses)} on ${defInfo.places}.`}
            </span>
          </p>
          {!studio && studied?.owner === 'project' && (
            <Tooltip state="Show the component on its own, to try its variants, long or empty content and widths">
              <button
                className="btn btn-sm mode-band-studio"
                onClick={() => {
                  // This button goes once Studio opens; the way out, which stays, takes focus rather than the page.
                  // Shown in what the page gives it here (a dark band's colours, a section's type), taken from the page.
                  if (openComponentStudio(studied.id, { fromPage: true })) requestAnimationFrame(() => doneRef.current?.focus());
                }}
              >
                <SquareDashed aria-hidden="true" />
                Open in Component Studio
              </button>
            </Tooltip>
          )}
          {/* A code component's source is the AI's to change only in Developer mode, as on its card. */}
          {studio && studied?.owner === 'project' && (studied.kind === 'managed' || devMode) && askComponent && (
            <Tooltip
              state={projectReadOnly ? 'Not while the project is read-only' : 'Ask the AI to change this component, wherever it is used'}
            >
              <button
                className="btn btn-sm mode-band-ai"
                data-mode-band-ai
                disabled={projectReadOnly}
                onClick={() => askAiAboutComponent(studied.id)}
              >
                <Sparkles aria-hidden="true" />
                Edit with AI
              </button>
            </Tooltip>
          )}
          {/* The component itself, for a Paste to add another placement of it (#3473). The header and footer say why not. */}
          {studied && !isRemoteShell(getState()) && (
            <Tooltip
              state={
                studied.category === 'shell'
                  ? 'The header and footer are shared by every page that shows them, so they aren’t copied.'
                  : 'Then paste it on any page to add another placement'
              }
            >
              <button
                className="btn btn-sm mode-band-copy"
                aria-disabled={studied.category === 'shell' || undefined}
                onClick={() => studied.category !== 'shell' && void copyComponent(studied.id)}
              >
                <ClipboardCopy aria-hidden="true" />
                Copy
              </button>
            </Tooltip>
          )}
          {/* In Component Studio's Preview, Escape is the visitor's and does not finish. */}
          <Tooltip
            state={
              studio
                ? editMode
                  ? 'Finish editing this component. Esc also finishes once nothing is selected.'
                  : 'Finish editing this component.'
                : 'Finish editing everywhere. Esc also finishes once nothing is selected.'
            }
          >
            <button
              ref={doneRef}
              className="btn btn-sm mode-band-done"
              aria-keyshortcuts={studio && !editMode ? undefined : 'Escape'}
              onClick={doneEditing}
            >
              <Check aria-hidden="true" />
              Done editing
            </button>
          </Tooltip>
          {/* Studio's preview choices take a row of their own under the name and the way out. */}
          {studio && studied && <StudioControls def={studied} />}
        </div>
      )}
      {viewing && !defining ? (
        // Viewing the editor as another role (#5206, #6138): the preview's one bar, for every role, saying what it is
        // and what it changes, beside the one way back. The project's own lock is not this bar's to turn off.
        <div key="view-as" className="mode-band view-as" role="region" aria-label={`Viewing as ${viewAsLabel(viewing)}`}>
          <p className="mode-band-text">
            <Eye aria-hidden="true" />
            <strong>Viewing as {viewAsLabel(viewing)}</strong>
            <span>Only your view changes. Edits you make are saved to this project.</span>
          </p>
          <Tooltip shortcut="backToAuthor" state="Return to your own editor">
            <button className="btn btn-sm mode-band-studio" onClick={leavePreview}>
              <Undo2 aria-hidden="true" />
              Back to Author
            </button>
          </Tooltip>
        </div>
      ) : (
        contentOn &&
        !defining && (
          // Keyed apart from the preview's band, so leaving a preview of a locked project never hands the preview's focused
          // Back to Author on to Unlock: the button goes, and leavePreview finds focus a place.
          <div key="content-mode" className="mode-band content-mode" role="region" aria-label="Design locked">
            <p className="mode-band-text">
              <ShieldCheck aria-hidden="true" />
              <strong>Design locked</strong>
              <span>The site’s design is protected. Edit its words, pictures, SEO and posts.</span>
            </p>
            <Tooltip
              state={
                contentHeld
                  ? 'Not while the project is read-only or the AI is working on it'
                  : 'Change the site’s styles, sections and layout again'
              }
            >
              {/* Quiet, as a way out the client rarely needs: the band's message leads, never the unlock (#5930). */}
              <button
                className="btn btn-sm btn-ghost mode-band-studio mode-band-unlock"
                disabled={contentHeld}
                onClick={() => void setContentMode(false)}
              >
                <LockOpen aria-hidden="true" />
                Unlock design editing
              </button>
            </Tooltip>
          </div>
        )
      )}
      <span className="sr-only" role="status">
        {modeAnnouncement}
      </span>
      {!guestRules && <GetStartedStatus />}
      {/* A newer release of the project's theme, said quietly until it is taken or dismissed (#5460). */}
      <ThemeReleaseNotice />
      <div className={`workspace${focusing ? ' focus-writing' : ''}`}>
        <Rail tabs={leftTabs} />
        {/* Each view is built the first time it shows, and stays mounted while hidden from then on, so a search,
            expanded layers or scroll position survive switching; it is held while hidden, so it does no work for what
            it cannot show (lib/hideable). */}
        <aside
          id="editor-sidebar"
          className={`side-panel${shown.left < 250 && !assetsWide ? ' narrow' : ''}${assetsWide ? ' assets-wide' : ''}`}
          style={{ width: shown.left, display: sidebarShown ? undefined : 'none' }}
          aria-label="Sidebar"
          inert={siteHeld || undefined}
        >
          {leftTabs.map(({ id: t, label }) => (
            <div
              key={t}
              className="side-panel-view"
              hidden={leftTab !== t}
              style={t === 'assets' && assetsWide ? { insetInlineStart: RAIL_WIDTH, insetInlineEnd: RAIL_WIDTH + shown.right } : undefined}
            >
              {/* Each view fails on its own (#3887): the others, the canvas and the right side carry on. */}
              <PanelFailure name={label} resetKey={opening}>
                {timedPanel(
                  t,
                  <ShownOnce shown={leftTab === t}>
                    <Hideable
                      hidden={leftTab !== t}
                      covered={focusing}
                      show={() => keepingPages(() => setState(viewChoice(getState(), t)))}
                    >
                      {t === 'pages' && <PagesPanel />}
                      {t === 'posts' && <PostsPanel />}
                      {t === 'layers' && <LayersPanel />}
                      {t === 'insert' && <InsertPanel />}
                      {t === 'components' && <ComponentsPanel />}
                      {t === 'assets' && <AssetsPanel narrow={shown.left < 240 && !assetsWide} />}
                      {t === 'seo' && <SeoPanel />}
                      {t === 'site' && <SiteSettingsPanel />}
                    </Hideable>
                  </ShownOnce>
                )}
                {t === 'pages' && !guestRules && <FirstSteps />}
              </PanelFailure>
            </div>
          ))}
        </aside>
        {/* Assets widened over the canvas has no edge here to drag: it goes back to the sidebar to be resized. */}
        {!assetsWide && !tableWide && (
          <Seam
            side="left"
            width={shown.left}
            max={panelMax('left', panelRoom, prefs)}
            at={RAIL_WIDTH + shown.left}
            restore={() =>
              setState({ leftTab: getState().workspace ?? (workspaceFor(lastLeftTab.current) ? 'pages' : lastLeftTab.current) })
            }
          />
        )}
        {/* While a post is being written, or the SEO view or Site settings is open, the canvas stays loaded under it, as it was. */}
        <div className="canvas-holder" inert={covered || siteHeld || undefined}>
          <PanelFailure name="Canvas" resetKey={opening}>
            <Canvas />
          </PanelFailure>
          {/* Compare sizes (#5380): the canvas's page at the other sizes, beside it, taking its room from the canvas. */}
          {sizeCompare && (
            <PanelFailure name="Compare sizes" resetKey={opening}>
              <SizeCompare
                width={Math.min(
                  compareGridCap ?? Infinity,
                  comparePaneRoom(compareWant, windowWidth - 2 * RAIL_WIDTH - shown.left - shown.right, compareNeed, compareOnCanvas)
                )}
                onGridCap={setCompareGridCap}
              />
            </PanelFailure>
          )}
        </div>
        <div
          className="variations-holder"
          style={{ insetInlineStart: RAIL_WIDTH + shown.left, insetInlineEnd: RAIL_WIDTH + shown.right }}
          hidden={!comparing}
        >
          {comparing && (
            <PanelFailure name="Design Variations" resetKey={opening}>
              <DesignVariations />
            </PanelFailure>
          )}
        </div>
        <div
          className="post-writer-holder"
          tabIndex={-1}
          inert={siteHeld || undefined}
          style={focusing ? { left: 0, right: 0 } : { insetInlineStart: RAIL_WIDTH + shown.left, insetInlineEnd: RAIL_WIDTH + shown.right }}
          hidden={!writing}
        >
          {timedPanel(
            'postWriter',
            <RevealPanel hidden={!writing} show={showWriter}>
              <PostWriter hidden={!writing} />
            </RevealPanel>
          )}
        </div>
        <div
          className="seo-view-holder"
          tabIndex={-1}
          inert={siteHeld || undefined}
          style={{ insetInlineStart: RAIL_WIDTH + shown.left, insetInlineEnd: RAIL_WIDTH + shown.right }}
          hidden={!seoing}
        >
          {timedPanel(
            'seoView',
            // Built only where the sidebar offers SEO: a guest's request for it (refused, put back to Pages) builds nothing.
            <ShownOnce shown={seoing && leftTabs.some((t) => t.id === 'seo')}>
              <RevealPanel hidden={!seoing} show={showSeoView}>
                <SeoView shown={seoing} />
              </RevealPanel>
            </ShownOnce>
          )}
        </div>
        <div
          className="site-settings-holder"
          tabIndex={-1}
          inert={siteHeld || undefined}
          style={{ insetInlineStart: RAIL_WIDTH + shown.left, insetInlineEnd: RAIL_WIDTH + shown.right }}
          hidden={!siteSetting}
        >
          {timedPanel(
            'siteSettings',
            // Built only where the sidebar offers it: a request a guest or Content mode refuses builds nothing, and one built
            // goes (with any picker it has open) once a guest's role or Content mode takes it away.
            siteOffered && (
              <ShownOnce shown={siteSetting}>
                <SiteSettingsView shown={siteSetting} />
              </ShownOnce>
            )
          )}
        </div>
        {/* The right side's one seam, whichever of the AI, the Inspector and Site styles shows (#3008): kept mounted, so
            Enter hides the view and Enter again brings the same one back, with focus staying on the seam. */}
        <Seam
          key="right"
          side={rightSeam}
          width={shown.right}
          max={panelMax('right', panelRoom, prefs)}
          at={RAIL_WIDTH + shown.right}
          restore={() => setState(rightSeam === 'ai' ? { aiOpen: true } : { dockOpen: true })}
        />
        <aside
          id="editor-dock"
          className="dock"
          style={{ width: shown.right, display: dockOpen ? undefined : 'none' }}
          aria-label="Right panel"
          inert={siteHeld || undefined}
        >
          {/* Every dock panel is built the first time it shows, and each stays mounted from then on, so the inspector
              keeps its state while hidden. The right rail switches them (#2965). */}
          {rightTabs.map((v) => (
            <div
              key={v}
              id={`dock-panel-${v}`}
              className="dock-panel"
              role="region"
              aria-label={dockViews[v].label}
              hidden={dockView !== v}
              onScrollCapture={markScrolledBody}
            >
              {/* The column's one head, the same for every view (the AI's below): its name, level with the sidebar's. */}
              <div className="col-head">
                <h2 className="col-title" tabIndex={-1}>
                  {dockViews[v].label}
                </h2>
              </div>
              {dockViews[v].panel()}
            </div>
          ))}
        </aside>
        {aiOffered && (
          <>
            {/* The AI column (#2895), at the window's right edge. Built at once, shown or not, and never unmounted while
                hidden: it announces a run's progress, which can start while it is hidden, and its conversation, draft
                and waiting question are all there when it shows again. In the remote shell the AI is the host's, asked
                for this collaborator's own requests (#769). */}
            <aside
              id="editor-ai"
              className="ai-column"
              style={{ width: shown.right, display: aiShown ? undefined : 'none' }}
              aria-label="AI"
            >
              <div className="ai-column-head col-head">
                <h2 className="ai-column-title col-title" tabIndex={-1}>
                  AI
                </h2>
                {/* The run's state in words beside the name, with its mark: the rail's mark says it while the column is hidden. */}
                {aiRun && (
                  <span className={`col-status${aiRun.phase === 'asking' ? ' asking' : ''}`}>
                    {aiRun.phase === 'asking' ? (
                      <MessageCircleQuestion className="ai-run-ask" aria-hidden="true" />
                    ) : (
                      <span className="ai-run-mark" aria-hidden="true" />
                    )}
                    {/* Shorter words while it waits: the whole sentence is cut off in the column at its narrowest (#6769). */}
                    {aiRun.phase === 'asking' ? (
                      <>
                        <span className="col-status-words" aria-hidden="true">
                          Waiting for you
                        </span>
                        <span className="sr-only">{aiRun.label}</span>
                      </>
                    ) : (
                      <span className="col-status-words">{aiRun.label}</span>
                    )}
                  </span>
                )}
                {/* The working notes the AI reads on every request (#2897), in Site settings' Project group, and the
                    AI's provider, keys and model in App settings (#3390), there before a conversation or a key is:
                    this computer's own alone, never a guest's, whose chat runs on the host's AI. */}
                {!remoteShell && (
                  <>
                    <ChatGuide />
                    <Tooltip label="Working notes" state="What the AI reads about this project on every request">
                      <button
                        type="button"
                        className="icon-btn sm ai-notes"
                        aria-label="Working notes"
                        onClick={() => void openProjectSettings('notes')}
                      >
                        <NotebookPen />
                      </button>
                    </Tooltip>
                    <Tooltip label="AI settings">
                      <button
                        type="button"
                        className="icon-btn sm ai-settings"
                        aria-label="AI settings"
                        onClick={() => setState({ modal: { kind: 'settings', tab: 'ai' } })}
                      >
                        <Settings />
                      </button>
                    </Tooltip>
                  </>
                )}
              </div>
              <div className="ai-column-body">
                {timedPanel(
                  'chat',
                  <PanelFailure name="AI chat" resetKey={opening}>
                    {remoteShell ? <RemoteChat /> : <Chat />}
                  </PanelFailure>
                )}
              </div>
            </aside>
          </>
        )}
        <RightRail />
      </div>
      <StatusBar />
      {modal?.kind === 'settings' && <SettingsModal />}
      {modal?.kind === 'help' && <HelpReader start={modal.ref} here={PROJECT_HELP} />}
      {modal?.kind === 'export' && <ExportModal />}
      {modal?.kind === 'client-review' && modal.opening === opening && <ClientReviewDialog opening={modal.opening} opener={modal.opener} />}
      {modal?.kind === 'contributors' && modal.opening === opening && (
        <ContributorsDialog opening={modal.opening} collectionId={modal.collectionId} />
      )}
      {modal?.kind === 'review' && modal.opening === opening && (
        <ReviewInboxDialog opening={modal.opening} pages={modal.pages} collectionId={modal.collectionId} />
      )}
      {modal?.kind === 'handover' && modal.opening === opening && <HandoverCard />}
      {modal?.kind === 'cmdk' && <CommandMenu />}
      {/* An automatic backup that starts failing is said once, and editing goes on (#5514). */}
      <BackupFailureNotice />
      <RegionCapture />
      <CanvasRecording />
      {modal?.kind === 'find' && <FindReplaceModal initial={modal.query} sample={modal.sample} replace={modal.replace} />}
      {modal?.kind === 'alt-text' && <AltTextModal missing={modal.missing} />}
      {modal?.kind === 'source' && <SourceModal definitionId={modal.definitionId} />}
      {modal?.kind === 'code-workspace' && (
        <CodeWorkspace
          start={
            modal.component
              ? { kind: 'component', definitionId: modal.component }
              : modal.file
                ? { kind: 'file', path: modal.file }
                : undefined
          }
          at={modal.line ? { line: modal.line, column: modal.column } : undefined}
          spots={modal.spots}
        />
      )}
      {modal?.kind === 'page-source' && <PageSourceModal pageId={modal.pageId} />}
      {modal?.kind === 'new-code' && (
        <DialogHandoff.Provider value={modal.opener ?? null}>
          <NewCodeComponentModal />
        </DialogHandoff.Provider>
      )}
      {modal?.kind === 'new-component' && <NewComponentModal />}
      {modal?.kind === 'webflow-paste' && <WebflowPasteModal opener={modal.opener} source={modal.source} />}
      {modal?.kind === 'create-component' && <CreateComponentModal target={modal.ref} />}
      {modal?.kind === 'repeat-as-list' && <RepeatAsListModal target={modal.ref} workspaceKey={modal.workspaceKey} />}
      {modal?.kind === 'turn-into-slot' && <TurnIntoSlotModal target={modal.ref} workspaceKey={modal.workspaceKey} />}
      {modal?.kind === 'make-unique' && <MakeUniqueModal owner={modal.owner} nodeId={modal.nodeId} definitionId={modal.definitionId} />}
      {modal?.kind === 'swap-component' && (
        <SwapComponentModal owner={modal.owner} nodeId={modal.nodeId} definitionId={modal.definitionId} />
      )}
      {modal?.kind === 'rename-component' && <RenameComponentModal definitionId={modal.definitionId} />}
      {modal?.kind === 'rename-saved' && <RenameSavedModal entry={modal} />}
      {modal?.kind === 'duplicate-component' && <DuplicateComponentModal definitionId={modal.definitionId} openedIn={modal.workspaceKey} />}
      {modal?.kind === 'rebuild-component' && (
        <RebuildComponentModal
          definitionId={modal.definitionId}
          openedIn={modal.workspaceKey}
          change={modal.change}
          placement={modal.placement}
        />
      )}
      {modal?.kind === 'switch-placements' && (
        <SwitchPlacementsModal from={modal.from} to={modal.to} start={modal.start} openedIn={modal.workspaceKey} />
      )}
      {modal?.kind === 'delete-page' && <DeletePageModal pageId={modal.pageId} picking={modal.picked} back={modal.back} />}
      {modal?.kind === 'draft-page' && (
        <DraftPageModal pageId={modal.pageId} label={modal.label} opening={modal.opening} back={modal.back} />
      )}
      {modal?.kind === 'delete-pages' && <DeletePagesModal pageIds={modal.pageIds} opening={modal.opening} />}
      {modal?.kind === 'set-home' && <SetHomeModal pageId={modal.pageId} />}
      {modal?.kind === 'add-translation' && <AddTranslationModal pageId={modal.pageId} />}
      {modal?.kind === 'edit-definition' && <EditDefinitionModal target={modal.ref} />}
      {modal?.kind === 'history' && <HistoryModal />}
      {modal?.kind === 'health' && <HealthModal />}
      {modal?.kind === 'packages' && devMode && opening && !isRemoteOpening(opening) && <PackagesDialog key={opening} />}
      {modal?.kind === 'import-review' && <ImportReviewModal key={modal.id} id={modal.id} rows={modal.rows} />}
      {modal?.kind === 'import' && (
        <ImportDialog
          key={modal.id}
          id={modal.id}
          opening={modal.opening}
          target={modal.target}
          opener={modal.opener}
          password={modal.password}
          platform={modal.platform}
          way={modal.way}
          first={modal.first}
        />
      )}
      {/* A review, or a network backup's choice of site (#3710), that takes Import's place gives focus back to what opened Import, without an entrance of its own. */}
      {modal?.kind === 'import-site' && (
        <DialogHandoff.Provider value={modal.opener ?? null}>
          <ImportSiteDialog
            key={modal.id}
            id={modal.id}
            opening={modal.opening}
            choice={modal.choice}
            target={modal.target}
            opener={modal.opener}
          />
        </DialogHandoff.Provider>
      )}
      {modal?.kind === 'post-import' && (
        <DialogHandoff.Provider value={modal.opener ?? null}>
          <PostImportReviewModal key={modal.preview.id} preview={modal.preview} opening={modal.opening} target={modal.target} />
        </DialogHandoff.Provider>
      )}
      {modal?.kind === 'record-import' && (
        <DialogHandoff.Provider value={modal.opener ?? null}>
          <RecordImportDialog key={modal.id} collectionId={modal.collectionId} opening={modal.opening} table={modal.table} />
        </DialogHandoff.Provider>
      )}
      {modal?.kind === 'source-settings' && (
        <SourceDialog
          key={`${modal.opening}:${modal.collectionId}`}
          collectionId={modal.collectionId}
          opening={modal.opening}
          draft={modal.draft}
          onClose={() => setState({ modal: null })}
        />
      )}
      {modal?.kind === 'sanity-drafts' && (
        <SanityDraftsDialog
          key={`${modal.opening}:${modal.collectionId}:${modal.documentId ?? ''}`}
          collectionId={modal.collectionId}
          opening={modal.opening}
          documentId={modal.documentId}
          onClose={() => setState({ modal: null })}
        />
      )}
      {modal?.kind === 'paste-style' && <PasteStyleModal targets={modal.refs} label={modal.label} opening={modal.opening} />}
      {modal?.kind === 'alt-run' && modal.opening === opening && (
        <AltRunDialog opening={modal.opening} onClose={() => setState({ modal: null })} />
      )}
      {modal?.kind === 'removal-review' && (
        <RemovalReviewModal
          key={`${modal.opening}:${modal.definitionId}:${modal.slot ?? ''}`}
          opening={modal.opening}
          definitionId={modal.definitionId}
          slot={modal.slot}
        />
      )}
      {switching?.kind === 'new' && (
        <NewProjectModal
          redesign={switching.redesign}
          wordpress={switching.wordpress}
          website={switching.website}
          onClose={() => setSwitching(null)}
        />
      )}
      {folderDrop && (
        <div className="window-drop" aria-hidden="true">
          <div className="window-drop-card">
            <FolderOpen size={28} />
            <strong>Drop to open</strong>
            <span>
              A project folder or its ZIP file, a folder holding projects or websites, or a website’s folder or a WordPress export, database
              dump or backup to start a new project from. This project stays open until then.
            </span>
          </div>
        </div>
      )}
      {switching?.kind === 'sites' && (
        <SitePickerModal
          sites={switching.sites}
          onClose={() => setSwitching(null)}
          onChoose={(dir) => {
            if (showsRemote()) toast('Leave the live session first: a project of your own opens once you have left.', 'info');
            else if (!getState().leaving) openProject(dir, { dropped: true });
          }}
        />
      )}
      {switching?.kind === 'duplicate' && (
        <DuplicateProjectModal
          onClose={() => setSwitching(null)}
          onOpen={(dir) => {
            setSwitching(null);
            openProject(dir);
          }}
        />
      )}
      {switching?.kind === 'different' && (
        <DifferentProjectModal
          found={switching.found}
          onClose={() => setSwitching(null)}
          onLookAgain={() => {
            const { found, page } = switching;
            setSwitching(null);
            openProject(undefined, { folder: true, replaces: found.looking.dir, page });
          }}
          onOpen={() => {
            const { found, page } = switching;
            setSwitching(null);
            openProject(found.dir, { replaces: found.looking.dir, separately: found.projectId, page });
          }}
        />
      )}
      {switching?.kind === 'trust' && (
        <TrustProjectModal
          project={switching}
          onReopen={(d) => openProject(d, { replaces: switching.replaces, separately: switching.separately, page: switching.page })}
          onClose={() => setSwitching(null)}
        />
      )}
    </div>
  );
}
