import './Canvas.css';
import { registerCanvasSurface } from '../lib/canvas-capture';
import { computedValues, provideComputedStyle } from '../lib/computed-style';
import { commentModeOn, shownPins, trackedPins } from '../lib/comment-pins';
import { CommentPinBar, CommentPinLayer } from '../components/CommentPins';
import { PersonalizeCard } from './PersonalizeCard';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { handlesTarget } from '../lib/spacing-drag';
import { selectedSplits, splitsMeasure } from '../lib/variable-split';
import { chosenReach, reachVersion, subscribeReach } from '../lib/item-reach';
import { canvasFoot } from '../lib/canvas-foot';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
  Ban,
  CircleHelp,
  Eye,
  ExternalLink,
  GripVertical,
  Image,
  Pencil,
  Plus,
  Sparkles,
  Square,
  TriangleAlert
} from 'lucide-react';
import { findParent } from '@engine/tree';
import { newId } from '@shared/ids';
import { presetForWidth, scopeForWidth } from '@shared/styles';
import { commitOps } from '../store';
import { MOVE_SHOW_MS, moveLists, moveShow, saveShown, type NodeMove } from '../lib/move-preview';
import { REPLAY_ENTRANCE_EVENT, type ReplayEntranceDetail } from '../lib/entrance-replay';
import { currentScrollMotionJump, SCROLL_MOTION_PREVIEW_EVENT, type ScrollMotionPreviewDetail } from '../lib/scroll-motion-preview';
import { activeWorkspace, canvasCovered } from '../lib/workspace';
import { CANVAS_DRAFT, setCanvasCommit } from '../lib/pending';
import { codeTextDesc, refExists, treeFor } from '@shared/model';
import { slotOverviews } from '../lib/slot-overview';
import { openInsertSearch } from '../lib/insert-focus';
import { editLabel } from '../lib/edit-label';
import type { ElementRef, OwnerRef, StyleScope } from '@shared/types';
import type { PreviewFrameEnd } from '@shared/api';
import { isContainerScope, refKey, sameRef } from '@shared/types';
import { canOpenInBrowser, openPreviewInBrowser, setPreviewAddress } from '../lib/open-in-browser';
import {
  aiActivity,
  api,
  errorText,
  framedKey,
  getOverlay,
  getState,
  markDraft,
  NO_MEASURES,
  openRunThread,
  stopAiRun,
  overlayView,
  questionShownInChat,
  saveLocal,
  scopeAtWidth,
  setOverlay,
  setState,
  showLayer,
  stepHistory,
  stylePartKey,
  toast,
  useOverlay,
  useStore,
  type OverlayState,
  type State,
  type TreeDrop,
  type Rect
} from '../store';
import { canvasStep, type CanvasStep } from '../lib/canvas-steps';
import { layerLists } from '../lib/layer-rows';
import { selectionToolbarStop } from '../lib/selection-focus';
import { appliedSteps, errorComponent, revertStep, stillNewest } from '../lib/preview-error';
import { frameShowsOrigin, newSessionId, postToFrame, type BridgeMessage, type FrameView } from '@shared/bridge';
import { descOrNull, selectedTextsOf, measuredRects, pinChainOf, pointedAt, spaceSizes, type FrameSpacing } from '../lib/payload';
import { dropLineBox, edgeSpeed, type EdgeView } from '../lib/edge-scroll';
import { createPageGate, failedWithRevision, PAGE_CATCH_UP_MS, type PageGate, type SeenFailure } from '../lib/page-gate';
import { insertOps, insertRole, whereText, type InsertAt, type Where } from '@shared/insert-at';
import {
  dropRefusal,
  incomingOrder,
  insertDestination,
  markFor,
  measuredLists,
  measureIds,
  movedOrder,
  moveDestination,
  savingProblems,
  slotOfKey,
  treeListSpec,
  type DropList,
  type ListSpec,
  type Measured,
  type MoveAim,
  type PlaceCheck,
  type SlotSurface
} from '../lib/insert-drop';
import { insertTreeTarget, setInsertDragging, setInsertDropTarget, type InsertDrag } from '../lib/insert-drag';
import { setAssetDropTarget, type AssetDrag } from '../lib/asset-drag';
import {
  aimKey,
  assetAim,
  descKey,
  imageDropTargets,
  imageInsertOps,
  resolveImageDrop,
  type AssetAim,
  type ImageTarget
} from '../lib/image-drop';
import { askFrame, atFrame, newFrameNav, samePath, sendsFrame } from '../lib/frame-nav';
import { arrivedRestored, documentOf, leaving, newScrollMemory, reloadingFrame } from '../lib/scroll-memory';
import { revealTarget, sameTarget, typedTarget, type RevealTarget } from '../lib/reveal';
import { setStylePreviewSink } from '../lib/style-preview';
import { setTokenPreviewSink } from '../lib/token-preview';
import { earlyDesc, setStandInSink } from '../lib/stand-ins';
import { deletionAddress, placementsShown, setDeletionSink } from '../lib/delete-preview';
import { replayHolds, setVariantPreviewSink } from '../lib/variant-preview';
import { ARRIVAL_MS } from '../lib/arrival';
import { hasDarkPalette } from '@shared/color-scheme';
import {
  cursorsNow,
  marksAnnouncement,
  marksNow,
  LivePeerCursors,
  OwnCursorChat,
  PeerMarks,
  SpotlightPrompts,
  trackedCursors,
  trackedOwnChat,
  trackedMarks,
  useCanvasMarks
} from './CanvasMarks';
import { presenceOf } from '../lib/live-host';
import { sharedSelection } from '../lib/live-session';
import {
  cursorChat,
  cursorLeft,
  cursorOffPage,
  cursorPlace,
  followCursorPlace,
  shareCursor,
  sharesCursor,
  subscribeCursorChat
} from '../lib/live-cursor';
import {
  definitionPick,
  descOf,
  designCtx,
  inDefinition,
  itemStep,
  needsStudio,
  placementsOn,
  refFromDesc,
  refLabel,
  resolveRef,
  selectionFromChain,
  stepItem,
  studioDescOf,
  studioDesignCtx,
  studioPick,
  throughPlacement,
  toDefinitionRef,
  type BridgeDesc,
  type CodeTextTarget
} from '@shared/model';
import {
  NEW_STUDIO,
  StudioLoads,
  capturingSurround,
  studioSpec,
  surroundAnswer,
  swapHold,
  type StudioCapture,
  type StudioSurround
} from '@shared/studio';
import { useCanvasScheme } from '../lib/appearance';
import { StudioBoard } from './StudioBoard';
import { axesOf } from '@shared/variants';
import { ComponentPreviewPane } from './ComponentPreviewPane';
import { componentPreviewShown } from '../lib/component-open';
import { pageInSight } from '../lib/history-notice';
import { titleOnlyPage } from '../lib/page-start';
import { chipLeft } from '../lib/chip-place';
import { lineShown, seenAcross, sidewaysReveal } from '../lib/selection-view';
import { EMPTY_LABEL, MOVE_GRIP, emptyLabelAvoid, placeMoveGrip } from '../lib/move-grip-place';
import { pastPageSides, thinOutline } from '../lib/thin-outline';
import { selectedFrameLabel } from '@engine/card-links';
import {
  setShownPageReturn,
  writePageWithAi,
  canInlineEdit,
  canInlineEditCode,
  chromeCodeText,
  dropAsset,
  dropAssetAt,
  insertHere,
  moveLayers,
  setMode,
  selectOnPage,
  setStudioView,
  settleStudioSurround,
  structuralTarget,
  takeUnscrolled,
  liveGroup
} from '../lib/actions';
import { selectionLock, structuralLockWhy } from '../lib/locks';
import { shareCompareSelection } from '../lib/compare-pick';
import { notePointerInput, openMenus, Spinner, useMenu } from '../components/ui';
import { Tooltip, quietFocus } from '../components/Tooltip';
import { PreviewStatus, stoppedAnnouncement, useSlowWait } from './PreviewStatus';
import { CanvasSkeleton } from '../components/EditorSkeleton';
import { useRoutingReviewShown } from '../components/FormRoutingHost';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { outlinesFirstPage, showsKeptPage, startupProgress } from '../lib/first-page';
import { canHandoffPage, HANDOFF_MS, leavingLoad, shownLoad, type FrameLoad } from '../lib/frame-handoff';
import { releaseKeptPage, releaseStarterPicture, useKeptPicture, useStarterPicture } from '../lib/kept-page';
import { placeOn } from '../lib/page-place';
import { KeptPage } from './KeptPage';
import { PROGRESS_LEAST, StartupProgress } from './StartupProgress';
import { keptPageFits, keptPlaceFits, type KeptFrame } from '@shared/kept-page';
import { useTransitionAnnouncement } from '../lib/announce';
import { runPhase } from '../lib/savestate';
import { clampViewport, frameKeyResize, VIEWPORT_LIMITS, type FrameSide } from '../lib/layout';
import { practiceSentNote, type FormSend, type PracticeResult, type PreviewForm } from '../lib/form-practice';
import { FormPractice } from './FormPractice';
import { aiChatOffered, editWithAiOffered, isRemoteShell, loadedRevision, structureOffered } from '../lib/remote-session';
import { clickPickPanel } from '../lib/right-rail';
import { takeHeadingEdits } from '../lib/first-heading';
import { SpacingHandles } from './SpacingHandles';
import { SpacingHints } from './SpacingHints';
import { QuickInsert } from './QuickInsert';
import { addPoints, offeredAt, pointLabel, resolvePoint, type AddPoint, type QuickItem } from '../lib/inline-insert';
import { placeAdds, underHeader, type AddBox } from '../lib/add-place';
import { headerClip, inHeader, outsideRoom, shownTop, TAG_H, tagBeside, tagInside, tagPlace } from '../lib/header-clip';
import { PasteHere } from './CopyPaste';
import { isShellPart, showsPart } from '@shared/page-shell';
import { shownView, templateOwner, viewAt, viewKey } from '@shared/template-view';
import { arrivedPreviewAt } from '../lib/preview-place';
import { addressPath, NO_HISTORY, startJourney, stepTarget, type FrameEntry, type VisitorHistory } from '../lib/preview-history';
import { perfCount, perfMark, perfOn } from '../lib/perf';
import { aiRunning } from '../lib/blocked';
import { copyGrant } from '../lib/copy-only';
import { contentMode } from '../lib/content-mode';
import { traceEditor } from '../lib/trace';
import { TemplateNoEntries, TemplateStrip, layoutScope, layoutTitle } from './canvas/TemplateStrip';
import { packsGeneration } from '@catalogue/index';
import {
  DragGhost,
  type DragPoint,
  TAG_MAX_W,
  TAG_TALL,
  tagWidth,
  addListHolds,
  chromeLabel,
  elideAddress,
  gripOffered,
  kindIcon,
  OutlineGrip,
  siblings,
  stepKey,
  wrapLabel
} from './canvas/SelectionChrome';
import { clearWantedVisit, setFrameVisit, setVisitorStep, showEditedPage, siteNow, visitWanted } from './canvas/navigation';
import { editDescKey, frameTextFocus, inlineEdit, type PendingTextEdit } from './canvas/inline-edit-state';
import { setPlainPaste } from '../lib/plain-paste';
import { hairlineBox } from './canvas/hairline';
import { canvasDraftBase, canvasView, releaseCanvasDrafts, restoreSeen, setLiveCanvasDrafts } from '../lib/canvas-drafts';
import { SelectionChip } from './canvas/SelectionChrome';
import { ColumnGridOverlay } from './canvas/ColumnGridOverlay';
import { columnGridLayout, type SiteGrid } from '../lib/column-grid';
import { moveAxis, type MoveAxis } from './canvas/move-direction';
import { CanvasChrome } from './canvas/CanvasChrome';
import { useDevicePixelRatio } from '../lib/device-pixel-ratio';
import { useEditorDirection } from '../lib/i18n';
import { type HeldPick, useBridgeMessages } from './canvas/useBridgeMessages';
import { usePreviewLiveness } from './canvas/usePreviewLiveness';
import { createBuildErrorRecovery, type BuildErrorRecovery, type BuildErrorWhere } from '../lib/build-error-recovery';
import { PREVIEW_STALLED } from '../lib/preview-liveness';
import { openCanvasContextMenu } from './canvas/context-menu';
import { startSiblingReorder, takePageShield } from './canvas/reorder';

/** How long Get started's heading waits for its page to show in Edit before going to its field in the Inspector. */
const HEADING_WAIT_MS = 5000;

export { frameTextFocus, inlineEdit } from './canvas/inline-edit-state';
export { showEditedPage, stepVisitor, visitAddress } from './canvas/navigation';
export { SelectionChip } from './canvas/SelectionChrome';

setShownPageReturn(showEditedPage);

/**
 * The part of the selected code placement its Style → Part edits, for the page to mark apart from the selection's
 * outline (#4179): only while editing with the Inspector showing that selection. Its Content stays where it is.
 */
/** No spacing at all, for a box whose handles are only its splits' dividers (SpacingHandles' splitsOnly). */
function noSpacing(desc: BridgeDesc): FrameSpacing {
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  return { padding: none, border: none, margin: none, rtl: false, desc, layout: null };
}

function shownStylePart(s: State): string | null {
  const sp = s.stylePart;
  return sp && s.mode === 'edit' && s.dockOpen && s.rightTab === 'inspect' && sameRef(sp.selection, s.selection) ? sp.part : null;
}

/** The width of an empty container's frame name in page pixels, measured in the font the page writes it in (see
 *  EMPTY_LABEL); none where the editor can't measure text. */
let labelContext: CanvasRenderingContext2D | null | undefined;
function labelWidth(text: string): number {
  if (labelContext === undefined) labelContext = document.createElement('canvas').getContext('2d');
  if (!labelContext) return 0;
  labelContext.font = EMPTY_LABEL.font;
  return labelContext.measureText(text).width;
}

/** The store's change for the canvas setting off to another page: where it was is forgotten if that answered an error. */
const leftError = () => (getState().canvasAt?.error ? { canvasAt: null } : {});

export function Canvas() {
  // Each render of the canvas, for the performance harness (scripts/perf/README.md, the `canvas` scenario).
  perfCount('canvas.renders');
  const editorDir = useEditorDirection();
  const runtime = useStore((s) => s.runtime);
  const snapshot = useStore((s) => s.snapshot);
  const pageId = useStore((s) => s.pageId);
  const templateMode = useStore((s) => s.templateMode);
  const viewport = useStore((s) => s.viewport);
  // On a site with a dark palette, the canvas can show either palette whatever this computer's setting: the frame's
  // own color scheme is what the page's prefers-color-scheme reads (see styles.css), never the editor's Appearance.
  const frameScheme = useStore((s) =>
    s.previewScheme !== 'system' && hasDarkPalette(s.snapshot?.state.tokens) ? s.previewScheme : undefined
  );
  // The page as a visitor who asks for reduced motion sees it (#3491), which the pictures kept of it never are.
  const reducedMotion = useStore((s) => s.previewReducedMotion);
  const zoomSetting = useStore((s) => s.zoom);
  const mode = useStore((s) => s.mode);
  // An entry previewed in the site (#578): leaving the preview goes back to its writer, with the Posts panel.
  const entryPreview = useStore((s) => activeWorkspace(s) === 'preview');
  const selection = useStore((s) => s.selection);
  const revealedItem = useStore((s) => s.revealedItem);
  const typedText = useStore((s) => s.typedText);
  const showSelection = useStore((s) => s.showSelection);
  const showMoved = useStore((s) => s.showMoved);
  const showChange = useStore((s) => s.showChange);
  const inspectorShown = useStore((s) => s.dockOpen && s.rightTab === 'inspect');
  const runStatus = useStore((s) => s.runStatus);
  // Write with AI, only where the AI column is (AI features on, #3385).
  const writesWithAi = useStore(aiChatOffered);
  // A request the AI has started on, before its first status arrives (as Chat counts it).
  const turnOpen = useStore(
    (s) => !!s.activeRunId && !!s.conversation?.messages.some((m) => m.role === 'assistant' && m.runId === s.activeRunId && !m.result)
  );
  const reading = useStore((s) => s.runMode === 'ask');
  /** Capturing the client review edition the request asked for, its changes kept (#1984): Stop undoes nothing. */
  const capturing = useStore((s) => s.runCapturing);
  const activeRunId = useStore((s) => s.activeRunId);
  // The question waits in the thread that asked it: Answer in chat goes back to that thread, whichever the chat shows
  // (#1125). A request whose project closed mid-run belongs to no thread here.
  const asked = useStore((s) => s.runStatus === 'awaiting-input' && !!s.runConversationId);
  // The chat already shows that question, so the notice would only repeat it over the page.
  const askedInView = useStore(questionShownInChat);
  // While the form-routing review is the dialog on screen, it is where the question is answered (#1322): the canvas's
  // own prompt to answer in chat steps back, and comes back if the dialog is taken away with the question still open.
  const reviewing = useRoutingReviewShown();
  const devMode = useStore((s) => !!s.settings?.developerMode);
  const definitionMode = useStore((s) => s.definitionMode);
  // The theme catalogue, which a reload of development themes (#3781) replaces at the same project revision.
  const loadedPacks = useStore((s) => s.packs);
  // While Site styles is open, edits are site-wide; the element selection steps back.
  const stylesOpen = useStore((s) => s.rightTab === 'styles' && s.dockOpen);
  const styleScope = useStore((s) => s.styleScope);
  const styleState = useStore((s) => s.styleState);
  const styleStatePart = useStore((s) => s.styleStatePart);
  const scrollRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  // Edges land on device pixels (see snap below), on the screen the window is on now: CanvasChrome draws with the
  // canvas's last render, so a move to another screen renders it.
  const dpr = useDevicePixelRatio();
  // The part of the frame in view sideways, from the frame's left, so the selection chip can stay in view (#2741).
  // Up and down too, for the grip on the selection's outline (#4074), which keeps to what the canvas shows.
  const [scrollView, setScrollView] = useState<{ left: number; right: number; top: number; bottom: number } | null>(null);
  // How far each open panel's seam (its splitter and grip, Editor.tsx Seam) reaches over the canvas from its edges, in
  // screen pixels: the seam stands over the canvas, so the selection's toolbar keeps out of that reach rather than put
  // a button where a press would resize the panel instead.
  const [seamReach, setSeamReach] = useState({ left: 0, right: 0 });
  const measureScrollView = () => {
    const el = scrollRef.current;
    const wrap = wrapRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      const from = r.left + el.clientLeft;
      const to = from + el.clientWidth;
      let left = 0;
      let right = 0;
      for (const g of document.querySelectorAll('.seam:not(.collapsed) :is(.resizer, .split-grip)')) {
        const b = g.getBoundingClientRect();
        if (b.right <= from || b.left >= to || !b.width) continue;
        if (b.left + b.width / 2 < (from + to) / 2) left = Math.max(left, Math.ceil(b.right - from));
        else right = Math.max(right, Math.ceil(to - b.left));
      }
      setSeamReach((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    }
    // The wrap's offsets already count its nudge (a relative offset, below).
    const left = el && wrap ? el.scrollLeft - wrap.offsetLeft : 0;
    const top = el && wrap ? el.scrollTop - wrap.offsetTop : 0;
    const next = el && wrap ? { left, right: left + el.clientWidth, top, bottom: top + el.clientHeight } : null;
    setScrollView((prev) =>
      prev === next ||
      (prev && next && prev.left === next.left && prev.right === next.right && prev.top === next.top && prev.bottom === next.bottom)
        ? prev
        : next
    );
  };
  const [session, setSession] = useState(() => newSessionId());
  const [ready, setReady] = useState(false);
  /** The frame document's port for styles shown before their save (lib/style-preview), from its last ready. */
  const stylePort = useRef<MessagePort | null>(null);
  /** Whether the picture kept of the first page stands in for it now (#1766), for the frame's messages to read. */
  const keptShownRef = useRef(false);
  /**
   * The frame whose page said it is ready under the kept picture, while the picture waits for its first screen to be
   * drawn (images, fonts), so nothing on it goes missing as the page takes over (#1766): the page is not taken as
   * ready until then, nor scrolled to the place it opens at.
   */
  const keptHold = useRef<{ session: string; path: string; navigationId: string | undefined; timer: ReturnType<typeof setTimeout> } | null>(
    null
  );
  const [keptHolding, setKeptHolding] = useState(false);
  /** The frame's session as the latest render has it, for timers and handlers set up by an earlier one. */
  const sessionNow = useRef(session);
  sessionNow.current = session;
  /**
   * The load whose page the canvas shows (lib/frame-handoff), kept on screen while a reload or a server's restart
   * replaces it (#4508), and the shown load that was asked to stay through its replacement.
   */
  const [shownState, setShownState] = useState<FrameLoad | null>(null);
  const shownNow = useRef<FrameLoad | null>(null);
  const keepFrom = useRef<string | null>(null);
  /** The page problem shown as the handoff began: one already there is no reason to let the kept page go. */
  const keptError = useRef<string | null>(null);
  /** The frame whose page's process was ended for not answering (#4510): what it shows is no page to keep. */
  const endedFrame = useRef<string | null>(null);
  /** The session of a kept page let go because its replacement never said it was ready (HANDOFF_MS). */
  const [handoffExpired, setHandoffExpired] = useState<string | null>(null);
  const handoffExpiredRef = useRef<string | null>(null);
  handoffExpiredRef.current = handoffExpired;
  /** Selection already scrolled on arrival while hidden under a leaving frame, so releasing the hold does not re-scroll. */
  const arrivalScrolled = useRef<{ session: string; key: string } | null>(null);
  /** The load kept on screen while another replaces it, for bridge handlers that run before React re-renders. */
  const leavingFrameRef = useRef(false);
  /** The route a page-switch handoff asked the next frame session to open directly. */
  const handoffRoute = useRef<{ session: string; route: string } | null>(null);
  /**
   * Load the page again in a frame of its own (a new session), the page shown staying on screen, out of reach, until
   * the new frame's page says it is ready (#4508). Focus in the page leaving goes back to the canvas.
   */
  const reloadFrame = () => {
    handoffRoute.current = null;
    keepFrom.current = shownNow.current?.session ?? null;
    keptError.current = getState().previewIssue;
    if (frameRef.current && document.activeElement === frameRef.current) canvasRef.current?.focus({ preventScroll: true });
    setSession(newSessionId());
  };
  /**
   * Open `route` in a fresh hidden frame while keeping the current page on screen until the new page's first screen
   * (fonts, visible images, and any arrival scroll) has painted, then swap in one render.
   */
  const handoffFrame = (route: string): string => {
    const next = newSessionId();
    handoffRoute.current = { session: next, route };
    keepFrom.current = shownNow.current?.session ?? null;
    keptError.current = getState().previewIssue;
    if (frameRef.current && document.activeElement === frameRef.current) canvasRef.current?.focus({ preventScroll: true });
    setSession(next);
    return next;
  };
  /** The element the page was asked about for the next opening (`placeAtTop`), and the page and opening it is of. */
  const placeAsked = useRef<{ opening: string; frame: KeptFrame; key: string } | null>(null);
  /** Forms in Preview (issue #193): the page's forms, the reply practice sends get, the last send, the live test on its way. */
  const [forms, setForms] = useState<PreviewForm[]>([]);
  const [practice, setPractice] = useState<PracticeResult>('success');
  // The forms panel folded to its title line, kept from page to page while Preview is open.
  const [practiceFolded, setPracticeFolded] = useState(false);
  const [lastSend, setLastSend] = useState<FormSend | null>(null);
  const [liveRequest, setLiveRequestState] = useState<string | null>(null);
  /** The live test the editor is waiting on, read by message handlers that may run before React re-renders. */
  const liveRequestRef = useRef<string | null>(null);
  const setLiveRequest = (id: string | null) => {
    liveRequestRef.current = id;
    setLiveRequestState(id);
  };
  /** Changes with each page shown, so a live-test confirmation never outlives the page it was opened on. */
  const [formsView, setFormsView] = useState(0);
  // The page's own error is shared through the store, so the status bar and Project health tell the same story.
  const frameError = useStore((s) => s.previewIssue);
  const setFrameError = (m: string | null) => setState({ previewIssue: m });
  // After Try again, the problem stays reported as "Restarting preview" until the new page says it is ready.
  const [retrying, setRetrying] = useState(false);
  /** The problem shown is the canvas's own "took too long" report, which a late arrival of the page clears. */
  const timedOut = useRef(false);
  /**
   * What the page's own error can be put down to (#738), for the message it came with: the component it was thrown in
   * (Open source), and the change that could have caused it (Revert), worked out from History as it was when the error
   * happened and offered only while that change is still History's newest.
   */
  const [issueCause, setIssueCause] = useState<{
    message: string;
    definitionId: string | null;
    revert: { id: string; label: string; key: string } | null;
  } | null>(null);
  /** The change the page had been told of, or the editor had made, when its error happened: showing it does not mend it. */
  const errorAt = useRef<number | null>(null);
  /**
   * History's applied steps when the page was last seen working: in the project and on the page it was seen on (a
   * page's own problem is never put down to a change made while another page was shown). See notePageWorking.
   */
  const healthy = useRef<{ workspaceKey: string; target: string | null; steps: string[] } | null>(null);
  const healthyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Undoing the change Revert names: Try again and Revert wait for it, whatever else the page reports meanwhile. */
  const [reverting, setReverting] = useState(false);
  /** What the frame shows, for the page-working baseline: the component in Component Studio, with its sample and
   *  variant, or the page's path. */
  const previewTarget = () => {
    if (!showsStudio()) return frameAt.current;
    const s = getState();
    return `studio:${JSON.stringify([studioAt.current!.definitionId, s.definitionMode?.studio, s.variantStyle])}`;
  };
  /**
   * The page loaded, arrived or showed a change, with nothing wrong: once it has gone a moment without an error it
   * counts as working with the project as it is now, for Revert to name what changed after. The moment matters,
   * because a change's error can arrive after the page says the change is shown, and a page's own error after it says
   * it loaded. `revision` is the change the page says it shows: one the editor has already moved past vouches for
   * nothing.
   */
  const notePageWorking = (revision?: number) => {
    if (healthyTimer.current) clearTimeout(healthyTimer.current);
    healthyTimer.current = null;
    const snap = getState().snapshot;
    if (!snap || (revision !== undefined && revision !== snap.revision)) return;
    const { workspaceKey, revision: at } = snap;
    const steps = appliedSteps(snap.history);
    const target = previewTarget();
    healthyTimer.current = setTimeout(() => {
      healthyTimer.current = null;
      const now = getState();
      if (now.previewIssue || now.snapshot?.workspaceKey !== workspaceKey || now.snapshot.revision !== at || previewTarget() !== target)
        return;
      healthy.current = { workspaceKey, target, steps };
    }, 1500);
  };
  /**
   * The page reported a problem: it has not been seen working with the project as it is now, and what the problem can
   * be put down to is kept with it. `revision` is the change the page had been told of; the editor's own may be newer
   * (a change's update can reach the page before word of the change does), and either may be the cause. A component
   * preview names its own (`studio`): one prepared before the latest change cannot be put down to it.
   */
  const noteIssue = (
    message: string,
    texts: Array<string | undefined>,
    revision: number | null,
    studio?: { definitionId: string; revision: number | undefined }
  ) => {
    if (healthyTimer.current) clearTimeout(healthyTimer.current);
    healthyTimer.current = null;
    const snap = getState().snapshot;
    errorAt.current = Math.max(revision ?? 0, snap?.revision ?? 0);
    const base = healthy.current;
    const current = !studio || studio.revision === snap?.revision;
    const seen = current && base && snap && base.workspaceKey === snap.workspaceKey && base.target === previewTarget() ? base.steps : null;
    setIssueCause(
      snap
        ? {
            message,
            definitionId: studio?.definitionId ?? errorComponent(texts, snap.state.components, snap.dir),
            revert: revertStep(snap.history, seen)
          }
        : null
    );
  };
  useEffect(
    () => () => {
      if (healthyTimer.current) clearTimeout(healthyTimer.current);
    },
    []
  );
  const [slowPage, setSlowPage] = useState(false);
  /** Counts the changes the page has finished showing, so measurements of it can follow. */
  const [applied, setApplied] = useState(0);
  const markTimedOut = (on: boolean) => {
    timedOut.current = on;
    setSlowPage(on);
  };
  const frameReady = useStore((s) => s.frameReady);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  /** A visitor's journey through the site in Preview (see lib/preview-history): the frame's own history entries,
   *  and which of them were visited while previewing. Kept apart from project Undo. */
  const [journey, setJourneyState] = useState<VisitorHistory>(NO_HISTORY);
  const journeyRef = useRef(journey);
  const setJourney = (h: VisitorHistory) => {
    journeyRef.current = h;
    setJourneyState(h);
  };
  /** The frame's entry when Preview was entered, or null until the page reports one: a visitor who leaves it (a link,
   *  a section jump, Back or Forward) has moved on, and Edit then selects nothing again (see setMode). */
  const previewFrom = useRef<FrameEntry | null>(null);
  function visitorAt(at: FrameEntry) {
    const from = previewFrom.current;
    // The first entry of the page Edit would return to is where the visitor starts (a report of the page it replaces
    // is not).
    if (!from) {
      const back = getState().previewReturn;
      const route = back && getState().snapshot?.state.pages[back.pageId]?.route;
      if (route && samePath(addressPath(at.address), route)) previewFrom.current = at;
    } else if ((from.key !== at.key || from.address !== at.address) && getState().previewReturn) setState({ previewReturn: null });
  }
  const [dragging, setDragging] = useState(false);
  /** A frame resize in progress: the pointer, where it started, and the opening its width belongs to. */
  const resizeDrag = useRef<{
    el: HTMLDivElement;
    pointer: number;
    x: number;
    from: number;
    /** What the Style section styled when the drag began: the size it follows from (scopeAtWidth), and Escape's. */
    scope: StyleScope;
    zoom: number;
    opening: string | undefined;
    changed: boolean;
    onKey: (e: KeyboardEvent) => void;
  } | null>(null);
  /** Resizing the frame by a handle, which alone lights the handles (a section drag does not). */
  const [resizing, setResizing] = useState<'left' | 'right' | null>(null);
  /** An inline text edit is open on the page: the selection and chip say so, with a way to finish. */
  const [editing, setEditing] = useState(false);
  /** Said to screen readers after a move, since the drop line and the new order are visual only. */
  const [announcement, setAnnouncement] = useState('');
  /** Ways the selection chip's Previous or Next item found no item showing the part in, for the selection and page as
   *  they were (see stepItemSelection). */
  const [stepBlocked, setStepBlocked] = useState<{ key: string; prev: boolean; next: boolean } | null>(null);
  // What the page shows can change without a new version of the project (an answer opened): a new pick asks again.
  useEffect(() => setStepBlocked(null), [selection && refKey(selection)]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Which way the selection's siblings sit on the page at the size being previewed (side by side, or stacked), for what
   *  the Move commands are called; an answer stands for its selection until the project or width changes and it is measured again. */
  const menuAsked = useRef(0);
  const [siblingAxis, setSiblingAxis] = useState<{ sel: string; key: string; axis: MoveAxis } | null>(null);
  const axisKey = selection ? `${refKey(selection)}@${snapshot?.revision ?? 0}@${viewport}@${applied}` : '';
  useEffect(() => {
    const sel = getState().selection;
    if (!sel) return;
    let live = true;
    const requests: string[] = [];
    void (async () => {
      const axis = await measureAxisFor(sel, requests);
      for (const id of requests) measureWaiters.current.delete(id);
      if (live && axis) setSiblingAxis({ sel: refKey(sel), key: axisKey, axis });
    })();
    return () => {
      live = false;
      for (const id of requests) measureWaiters.current.delete(id);
    };
  }, [axisKey, frameReady]); // eslint-disable-line react-hooks/exhaustive-deps
  const moveAxisNow: MoveAxis = siblingAxis && selection && siblingAxis.sel === refKey(selection) ? siblingAxis.axis : 'vertical';
  const menu = useMenu();
  // A menu open while the guest's role or AI access changes offers what it no longer has: it closes (#2778).
  const offer = useStore((s) => `${structureOffered(s)}:${editWithAiOffered(s)}`);
  // The grip on the selection's outline (#4074) is offered as the toolbar's is (see gripOffered).
  const structure = useStore(structureOffered);
  const layerSet = useStore((s) => s.layerSet);
  useEffect(() => menu.close(), [offer]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The inline edit the editor started; the preview cannot commit text on its own. */
  /** Inline text edits in progress, with the project and the AI's activity when each began. */
  const pendingEdits = useRef(new Map<string, PendingTextEdit>());
  // Text still open on the page is not offered back: it is there to carry on with.
  useEffect(() => setLiveCanvasDrafts(() => new Set(pendingEdits.current.keys())), []);
  /** The pages the editor asked the frame for, and which of its reports it follows (see lib/frame-nav). */
  const nav = useRef(newFrameNav());
  /** The list item the page was last asked to reveal (see syncReveal). */
  const sentReveal = useRef<RevealTarget | null>(null);
  /** The typed text the page was last asked to show (see syncTypedText). */
  const sentTyped = useRef('null');
  /** The route the page last said it is showing, or null while a navigation the editor asked for is on its way. */
  const frameAt = useRef<string | null>(null);
  const frameLoadFailed = useRef(false);
  const recoverySeq = useRef(0);
  /** Where the author last had the page scrolled while it worked, to take a page loaded again back there (#4511). */
  const scrollMemory = useRef(newScrollMemory());
  /** The frame session whose page has said it is ready at least once. */
  const readySession = useRef<string | null>(null);
  const measureWaiters = useRef(new Map<string, (rects: unknown) => void>());
  /** The selected element's padding, border and margin as the page last reported them (the overlay's `spacing`, for its
   *  spacing handles), as JSON: a report that says the same again changes nothing. */
  const spacingSeen = useRef('null');
  /** The marked text the page last reported for the selection it measured (`desc`, as JSON), which Edit text from the
   *  chip and menu begins on for a code placement or its part (#2263). Kept in a ref too, for an edit begun a moment later. */
  const [selTexts, setSelTexts] = useState<{ desc: string; texts: ReturnType<typeof selectedTextsOf> }>({ desc: 'null', texts: [] });
  const selTextsAt = useRef(selTexts);
  /** The selection just inserted, outlined with the arrival cue for a moment (see lib/arrival); `n` counts insertions. */
  const [arrival, setArrival] = useState<{ key: string; n: number } | null>(null);
  const arrivals = useRef(0);
  useEffect(() => {
    if (!arrival) return;
    // Only this cue ends: a next one may already be on its way to the screen.
    const t = setTimeout(() => setArrival((a) => (a === arrival ? null : a)), ARRIVAL_MS);
    return () => clearTimeout(t);
  }, [arrival]);
  // Preview hides it, and Edit after it shows the selection as it is, without the rest of a cue.
  useEffect(() => {
    if (mode !== 'edit') setArrival(null);
  }, [mode]);
  /** The element chain under the pointer in the page, so hover can be re-resolved when the selection changes. */
  const hoverChain = useRef<BridgeDesc[] | null>(null);
  /** While editing a component everywhere: the placement the last pick went through, and the one under the
   *  pointer. The component's own nodes are outlined through them. */
  const placementRef = useRef<ElementRef | null>(null);
  const hoverPlacement = useRef<ElementRef | null>(null);
  const shownHover = useRef<ElementRef | null>(null);
  const canvasHover = useRef<ElementRef | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  /** The canvas itself: where focus goes when the chip control that had it goes away. */
  const canvasRef = useRef<HTMLElement>(null);
  const [chipW, setChipW] = useState(0);
  /** The least the selection's toolbar takes in its most compact form, as it last said (chipLeast). */
  const [chipLeastW, setChipLeastW] = useState(SCOPE_LEAST_CHIP);
  /** The pointer is on the name of a short hovered element, which sits outside it, off the page, or on one of the
   *  hover's Add buttons. */
  const overTag = useRef(false);
  /** The page said the pointer left it while the pointer rested on the hover's name or Add button, and the hover was
   *  kept (see the 'hover' report). */
  const heldHover = useRef(false);
  /** Escape hides the hover tag (WCAG 1.4.13) until the pointer moves to another element. */
  const [tagHidden, setTagHiddenState] = useState(false);
  // Set only when it changes: it is cleared for each element the pointer reaches (see the hover's subscription below).
  const tagHiddenNow = useRef(false);
  const setTagHidden = (hidden: boolean) => {
    if (hidden === tagHiddenNow.current) return;
    tagHiddenNow.current = hidden;
    setTagHiddenState(hidden);
  };
  // A name that goes away under the pointer (dismissed, or its element no longer hovered: see the hover's subscription
  // below) fires no pointer leave.
  useEffect(() => {
    overTag.current = false;
  }, [tagHidden]);
  useEffect(() => {
    // An open menu or Add list takes its own Escape.
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !openMenus.count && getOverlay().hover && setTagHidden(true);
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  /** While dragging to reorder: the insertion line in page pixels (null where the drop would change nothing) and
   *  the name of what is moving. */
  const [reorder, setReorder] = useState<{ line: Rect | null; name: string; clip?: EdgeView | null; refused?: Rect | null } | null>(null);
  /** While a tile from Insert, or the selection by its grip (`moving`), is dragged onto the page: what dropping where
   *  the pointer is does (in page pixels, the gap's line and the outline of the container it goes into; `refused` says
   *  why it can't go there). It changes only when what it draws does: the pointer itself is `insertPoint`. */
  const [insertDrop, setInsertDrop] = useState<{
    name: string;
    moving?: boolean;
    over: boolean;
    line: Rect | null;
    outline: Rect | null;
    label: string;
    refused: string | null;
    surfaces: SlotSurface[];
    clip?: EdgeView | null;
  } | null>(null);
  /** Where the pointer of a drag onto the page is, for what it carries beside the pointer (DragGhost), which follows it
   *  without the canvas rendering again. */
  const insertPoint = useRef<DragPoint>({ x: 0, y: 0, moved: null });
  /** The place a drag over Layers points at (#4655), and what the page measured of it: the outline of its list and the
   *  line at its gap, in page pixels. Drawn only while the overlay still names that place (`for`), so it goes as soon
   *  as the drag drops, is cancelled or leaves the row. */
  const treeDrop = useOverlay((o) => o.treeDrop);
  const [treeMark, setTreeMark] = useState<{
    for: TreeDrop;
    outline: Rect | null;
    line: Rect | null;
    clip: EdgeView | null;
  } | null>(null);
  /** The drag onto the page that is running (see startCanvasDrop); `source`: the selection a move drags. */
  const insertDrag = useRef<{ end: (commit: boolean) => void; remeasure: () => void; lost: () => void; source?: string } | null>(null);
  /** What the page measured the selected and hovered boxes for, so an Add button is drawn only on the box of what it
   *  belongs to, never on one measured for the selection before. */
  const rectsFor = useRef<{ selected: BridgeDesc | null; hovered: BridgeDesc | null }>({ selected: null, hovered: null });
  /** With timing marks on: the last report from the page as it came, and the hover whose outline is still to be painted,
   *  with when the pointer moved onto it in the page (the `canvas` scenario). */
  const lastReport = useRef('');
  const hoverTimed = useRef<{ key: string; at: number } | null>(null);
  /** The boxes of the empty slots a selected placement shows several of, each with what it was measured for, for their
   *  Add buttons (the overlay's `slots`, #657), as JSON: kept only when they change, since the page reports every frame
   *  while it scrolls. */
  const slotRectsSeen = useRef('[]');
  /** The others in a live session on this page (#768), and each one's box as the page last measured it, by key. */
  const peerMarks = useCanvasMarks();
  // What the page is asked to measure, so the page is asked again whenever any of it changes.
  const peerMarksKey = JSON.stringify(peerMarks.marks.map((m) => [m.key, m.ref, m.point]));
  /** The comment pins the page is asked to track (#4547): asked again whenever the mode, the pins or the width change. */
  // Out of the mode, its sent pins not done yet still show (#4548).
  const pinsTracked = useStore((s) => (commentModeOn(s) || shownPins(s).length ? s.commentPins : null));
  const pinsWhere = useStore((s) =>
    commentModeOn(s) || shownPins(s).length ? `${s.pageId}|${scopeForWidth(s.viewport)}|${commentModeOn(s)}` : ''
  );
  /** The part whose picture is framed while its placement is selected (the store's `framedPart`), measured with them. */
  const framed = useStore((s) => (s.framedPart ? framedKey(s.framedPart) : null));
  /** The part of the selection its Style edits, when the page is to mark it (see shownStylePart). */
  const stylePartShown = useStore((s) => shownStylePart(s));
  /** Each one's box as the page last measured it, by key (the overlay's `marks`), as JSON. */
  const markBoxesSeen = useRef('{}');
  // What the page last measured is the overlay's, which outlives the canvas: a canvas that opens starts from nothing
  // measured, as what it keeps of the reports does.
  useEffect(() => {
    setOverlay(NO_MEASURES);
    return () => setOverlay(NO_MEASURES);
  }, []);
  /**
   * The Add button whose list is open (#387): its place, its button, where the button was drawn (in the overlay) and
   * its box on screen as it opened, what it offers, and the project, page and revision it was opened on (any change
   * puts it away). `empty`: why nothing fits, when its place is a slot that is full or takes nothing. `refused`: why the
   * last choice can't go there.
   */
  const [adding, setAdding] = useState<{
    point: AddPoint;
    trigger: HTMLElement;
    at: { left: number; top: number };
    box: AddBox;
    anchor: { left: number; top: number; width: number; height: number };
    items: QuickItem[];
    empty: string | null;
    opening: string;
    view: string;
    revision: number;
    packs: object;
    refused: string | null;
  } | null>(null);
  /** Set while a choice from it is being added, so a second Enter adds nothing more. */
  const choosing = useRef(false);
  /** An Add button has keyboard focus. One that goes away with it (its hover moved on, its section scrolled out of
   *  view) hands focus to the canvas rather than dropping it on the document. */
  const addFocused = useRef(false);
  const keepAddFocus = () => {
    if (!addFocused.current || canvasRef.current?.querySelector('.ov-add:focus')) return;
    addFocused.current = false;
    const a = document.activeElement;
    if (!a || a === document.body) canvasRef.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(keepAddFocus);
  /** While an image from Assets is dragged: where the pointer is, the image a drop there changes (outlined, in page
   *  pixels; none where no image takes it), and what the strip says. */
  const [imageDrop, setImageDrop] = useState<{
    name: string;
    x: number;
    y: number;
    over: boolean;
    idle: boolean;
    outline: Rect | null;
    line: Rect | null;
    list: Rect | null;
    label: string;
    refused: string | null;
    surfaces: SlotSurface[];
    clip: EdgeView | null;
  } | null>(null);
  const assetDrag = useRef<{ end: (commit: boolean) => void; remeasure: () => void } | null>(null);
  /** The project revision the page shows: as it loads, the one the editor has; then each one it says it has applied. */
  const shownRevision = useRef(0);
  /** The selection asked to be shown (showSelection) before the page it is on arrived, by its refKey. */
  const showOnArrival = useRef<string | null>(null);
  /** The scroll to the selection as its page arrives: shown as asked, when it was asked to be shown on its way. */
  const arrivalScroll = (desc: BridgeDesc) => {
    const sel = getState().selection;
    const show = !!sel && showOnArrival.current === refKey(sel);
    showOnArrival.current = null;
    return show ? { desc, show } : { desc };
  };
  /** Whether the selection was asked to be shown on its way to the page arriving now (arrivalScroll shows it). */
  const showAsked = () => {
    const sel = getState().selection;
    return !!sel && showOnArrival.current === refKey(sel);
  };
  /**
   * Whether the page still shows an older version of the project than the editor has: a save's update has not reached
   * it yet (lib/page-gate). What is picked or measured on it would be the old page, so picks and canvas
   * edits wait, and work again once the page says it shows the new version, reports that the update failed, or has
   * been waited for long enough. A click made meanwhile is taken again then.
   */
  const gate = useRef<PageGate | null>(null);
  // The host's project in a live session has no fallback (#766): every change it sends is published to its preview and
  // followed by a reload, so a page behind it is shown again soon, and one that waited too long could be edited blind.
  gate.current ??= createPageGate(
    () => getState().snapshot?.revision ?? 0,
    undefined,
    () => (isRemoteShell(getState()) ? Infinity : PAGE_CATCH_UP_MS)
  );
  const pageBehind = () => gate.current!.behind();
  /** The latest render's handling of a message from the page, for a click the gate held to be taken with. */
  const pageMessage = useRef<((m: BridgeMessage, unmeasured: boolean, held?: HeldPick) => void) | null>(null);
  useEffect(() => () => gate.current?.drop(), []);
  /** The navigation and revision the frame of `session` last reported showing; reports about any other are stale. */
  const frameView = useRef<{ session: string; view: FrameView | null }>({ session: '', view: null });
  const url = runtime.state === 'ready' ? runtime.url : null;
  // The frame is reset whenever the preview server changes: in this render, so no frame of the last server is ever
  // given an address on the next one. The page shown stays on screen until the new server's page is ready (#4508).
  const [sessionUrl, setSessionUrl] = useState(url);
  /** This render gives way to one with the new server's session: nothing it works out about the frame is kept. */
  const serverChanging = sessionUrl !== url;
  if (serverChanging) {
    setSessionUrl(url);
    keepFrom.current = shownNow.current?.session ?? null;
    keptError.current = frameError;
    setSession(newSessionId());
  }
  const origin = url ? new URL(url).origin : null;
  const state = snapshot?.state;
  const page = state && pageId ? state.pages[pageId] : null;
  // What the frame shows: the page, or a collection's layout on one of its entries (lib/template-view).
  const view = state ? shownView(state, pageId, templateMode) : null;
  // A layout with no entry to show it on keeps the page behind it, under its note, so the frame is there for what comes next.
  const initialRoute = view?.route ?? page?.route;
  /**
   * Component Studio (see lib/studio): the component edited everywhere shown on its own, in an isolated preview the
   * editor prepares for what the studio shows and the project as it is now. Each one is a new preview, loaded in a
   * frame of its own (a new session), so nothing the last one reports is taken for it. `studioAt` is the preview the
   * frame was given, and on which server; `studioLoads` numbers the requests, so only the latest is shown, and releases
   * every other preview's files.
   */
  const studioAt = useRef<{ url: string; path: string; revision: number | undefined; definitionId: string } | null>(null);
  /** What the preview in the frame (or on its way there) was made from, so the same request is never made twice. */
  const studioFrom = useRef<string | null>(null);
  /** The studio has stopped the frame taking picks until its first preview of the component arrives. */
  const studioPending = useRef(false);
  const studioLoads = useRef<StudioLoads | null>(null);
  /** The latest revision the frame has applied (its bridge said so), on the preview server running now. */
  const frameApplied = useRef<number | null>(null);
  /** A prepared preview waiting for the frame on screen to apply its save before it replaces it (swapHold). */
  const studioSwap = useRef<{ revision: number; show: () => void } | null>(null);
  studioLoads.current ??= new StudioLoads((key) => void api.project.releaseComponentPreview(key).catch(() => undefined));
  const [studioRetry, setStudioRetry] = useState(0);
  const studioView = useStore((s) => (s.definitionMode?.studio ? s.definitionMode : null));
  const variantStyle = useStore((s) => s.variantStyle);
  const studioDef =
    studioView && state && Object.hasOwn(state.components, studioView.definitionId) ? state.components[studioView.definitionId] : null;
  // A placement's content is read from the project as it is now: an edit to that placement (or its removal) is a new request.
  const studioPlacementState = studioView?.studio?.placement ? state : undefined;
  // The palette the frame shows the studio's preview in (#4533): surroundings taken from a page in another palette
  // give way to the site's own surface until the canvas shows that one again.
  const studioScheme = useCanvasScheme();
  // While the page is still asked for the surroundings of the placement the studio was opened from, the frame keeps
  // the page and nothing is prepared: the first preview is shown in them, never without them first.
  const studioRequest = useMemo(
    () =>
      studioView?.studio && studioDef && !capturingSurround(studioView.studio)
        ? JSON.stringify(studioSpec(studioDef, studioView.studio, variantStyle, studioPlacementState ?? undefined, studioScheme))
        : null,
    [studioView, studioDef, variantStyle, studioPlacementState, studioScheme]
  );
  // Component Studio's board (#3465): every option of one axis side by side, over the canvas, while editing with the
  // canvas in view. The canvas's own frame stays loaded under it, out of reach.
  const covered = useStore((s) => canvasCovered(activeWorkspace(s)));
  const boardAxis = studioView?.studio?.board;
  // Only whether its axis is still there: the frames themselves (a grid's pairs) are the board's to work out.
  const boardGone = !!boardAxis && !!studioDef && !axesOf(studioDef).some(([axis]) => axis === boardAxis);
  // An axis removed since (an edit, an Undo) closes its board, so a later Redo does not open it again unasked.
  useEffect(() => {
    if (boardGone) setStudioView({ board: undefined });
  }, [boardGone]);
  // A theme component opened from the Components tab (#3470) is shown over the canvas, and over the board.
  const themeShown = useStore(componentPreviewShown) && !covered;
  // Not while the studio still asks its page for surroundings (#4533): its frames would show first without them.
  const boardShown =
    !!boardAxis && !boardGone && !!studioDef && mode === 'edit' && !covered && !themeShown && !capturingSurround(studioView?.studio);
  /** The prepared preview waiting to replace the frame (if one is) goes in now. */
  const swapStudio = () => {
    const swap = studioSwap.current;
    studioSwap.current = null;
    swap?.show();
  };
  /** The frame shows (or is being given) a component preview, on the server running now. */
  const showsStudio = () => !!studioAt.current && studioAt.current.url === url;
  /** The name of the component edited everywhere, for what the canvas says about its preview. */
  const studioDefName = () => {
    const s = getState();
    const id = s.definitionMode?.definitionId;
    return id && s.snapshot && Object.hasOwn(s.snapshot.state.components, id) ? s.snapshot.state.components[id].name : undefined;
  };
  const initialSrc = useMemo(() => {
    if (!url) return null;
    if (studioAt.current?.url === url) return url + studioAt.current.path;
    const target = handoffRoute.current?.session === session ? handoffRoute.current.route : initialRoute;
    return target ? url + target : null;
  }, [url, session]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new frame (another server, or Try again) is not ready until it says so: nothing is sent to it before then.
  useEffect(() => {
    setState({ frameReady: false });
    setReady(false);
    endKeptHold(false);
  }, [url, session]);
  // Nor to a page kept on screen while it loads (#4508): its port for styles is closed in the commit that leaves it.
  // Nor is the new frame anywhere yet, for Compare sizes (#5380), another server or Try again at the same address
  // included: forgotten in that same commit, before the new frame's first report can be heard.
  useLayoutEffect(() => {
    stylePort.current?.close();
    stylePort.current = null;
    if (getState().canvasAt) setState({ canvasAt: null });
  }, [url, session]);

  // The page shown stays on screen, out of reach, while the frame that replaces it loads (#4508): for a reload the
  // canvas asked for (reloadFrame) or a server restarting, never across projects, for Component Studio's previews, once
  // the preview has failed since it began, for a frame whose process was ended, nor past HANDOFF_MS for a frame that
  // never says it is ready (a server's own start aside, which reports its own progress and failure).
  const currentLoad: FrameLoad | null = initialSrc ? { session, src: initialSrc, opening: workspaceKey ?? null } : null;
  const handoffHold =
    !!shownState &&
    keepFrom.current === shownState.session &&
    handoffExpired !== shownState.session &&
    endedFrame.current !== shownState.session &&
    !(frameError && !retrying && frameError !== keptError.current) &&
    runtime.state !== 'error' &&
    runtime.state !== 'unavailable' &&
    !studioView &&
    !studioAt.current;
  const shown = shownLoad(shownState, {
    current: currentLoad,
    ready: frameReady && readySession.current === session,
    hold: handoffHold,
    opening: workspaceKey ?? null
  });
  // Not from a render the server's change replaces: there the frame's session is still the last server's, with the next
  // one's address, which the page kept must never be given.
  if (shown !== shownState && !serverChanging) setShownState(shown);
  if (!serverChanging) shownNow.current = shown;
  const leavingFrame = leavingLoad(shown, currentLoad);
  leavingFrameRef.current = !!leavingFrame;
  const serverStarting = runtime.state === 'starting' || runtime.state === 'preparing';
  useEffect(() => {
    if (!leavingFrame || serverStarting) return;
    const t = setTimeout(() => setHandoffExpired(leavingFrame.session), HANDOFF_MS);
    return () => clearTimeout(t);
  }, [leavingFrame?.session, session, serverStarting]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Measured before the first paint too: the frame is drawn at its own size from the start, and a page kept from the
    // last opening is shown at once when it fits it (#1766).
    // The width laid out, floored, less the scrollbar: zoomed, a canvas lands on fractions of a pixel, and clientWidth
    // rounds up past them, so Fit would draw the page a pixel too wide and the canvas would scroll sideways.
    const measure = () =>
      setSize({ w: Math.floor(el.getBoundingClientRect().width - Math.max(0, el.offsetWidth - el.clientWidth)), h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const zoom = zoomSetting === 'fit' ? Math.min(1, (size.w - 56) / viewport) : zoomSetting;
  // The scale Fit to window draws the page at, for the toolbar's Zoom to name: it depends on the canvas's width. Not before the
  // canvas has measured itself, and nothing once it has gone (a workspace covering it takes Zoom away too).
  const fitScale = size.w > 56 ? Math.round(Math.min(1, (size.w - 56) / viewport) * 100) : null;
  useEffect(() => setState({ fitScale }), [fitScale]);
  useEffect(() => () => setState({ fitScale: null }), []);
  // Forms in Preview: the panel stands at the top of the canvas's foot.
  const formsShown = mode === 'preview' && forms.length > 0;
  // A component previewed on its own (Component Studio) is no form of the website's: it is offered no real test.
  const shownForms = studioView ? forms.map((f) => ({ ...f, live: false })) : forms;
  const issueShown = !!frameError && runtime.state === 'ready';
  const runRef = useRef<HTMLDivElement>(null);
  const issueRef = useRef<HTMLDivElement>(null);
  const exitRef = useRef<HTMLButtonElement>(null);
  // The canvas's foot (Canvas.css): the Previewing bar, the AI's notice, a page problem and Form practice, stacked
  // bottom-up in one column, each at its own height, so a bar that wraps lifts the ones above it. Measured in one place:
  // how far above the canvas floor its top stands (0 while nothing is in it), where Form practice starts, and the
  // canvas's height, which the page, the panel's height, the state card and the window's notices all keep clear of.
  const footRef = useRef<HTMLDivElement>(null);
  const [foot, setFoot] = useState({ top: 0, practice: 0, canvas: 0 });
  useLayoutEffect(() => {
    const el = footRef.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    const measure = () => {
      const floor = canvas.getBoundingClientRect().bottom;
      const panel = el.querySelector<HTMLElement>(':scope > .form-practice');
      const top = el.offsetHeight ? Math.ceil(floor - el.getBoundingClientRect().top) : 0;
      const practice = panel ? Math.floor(floor - panel.getBoundingClientRect().bottom) : 0;
      const height = canvas.clientHeight;
      setFoot((was) => (was.top === top && was.practice === practice && was.canvas === height ? was : { top, practice, canvas: height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);
  // The window's notices stand above the foot too (lib/canvas-foot.ts).
  useLayoutEffect(() => canvasFoot(footRef.current), []);
  // Stop leaves the notice once the AI is stopping, and the notice leaves when the run ends: focus that was on it moves
  // to a control that stays. Read while rendering, because the button has gone by the time an effect runs.
  const focusInRun = useRef(false);
  focusInRun.current = !!runRef.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    if (focusInRun.current && !runRef.current?.contains(document.activeElement))
      (getState().mode === 'preview' ? exitRef.current : canvasRef.current)?.focus({ preventScroll: true });
  }, [runStatus, askedInView]);
  // When the bar closes with focus in it, focus moves to a control that stays. Read while rendering, because the
  // bar has already left the page by the time an effect runs.
  const focusInIssue = useRef(false);
  focusInIssue.current = !!issueRef.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    if (!issueShown && focusInIssue.current)
      (getState().mode === 'preview' ? exitRef.current : canvasRef.current)?.focus({ preventScroll: true });
  }, [issueShown]);
  // Back to editing takes the whole Previewing bar away with it, the focused button included: focus that was left in it
  // moves to the canvas, where the restored selection's keys work. Focus moved somewhere else on purpose stays there.
  const pillRef = useRef<HTMLDivElement>(null);
  const focusInPill = useRef(false);
  focusInPill.current = !!pillRef.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (mode === 'edit' && focusInPill.current && (!active || active === document.body)) canvasRef.current?.focus({ preventScroll: true });
  }, [mode]);
  // The panel and the page share the canvas above the bars below it: past this the panel scrolls, so the page keeps its
  // floor (PAGE_FLOOR at this zoom) with the pasteboard's padding and the frame's label above it and FOOT_CLEAR below.
  const practiceMax = Math.max(120, foot.canvas - foot.practice - (PASTEBOARD_PAD + FRAME_LABEL + FOOT_CLEAR) - PAGE_FLOOR * zoom);
  // While a restarted page loads, the pill keeps naming the page it is on.
  const address = journey.at?.address ?? view?.route ?? '';
  // How many characters the address slot holds. An address that does not fit keeps both of its ends in view.
  const addressRef = useRef<HTMLOutputElement>(null);
  const [addressFit, setAddressFit] = useState(Infinity);
  /** The whole address shows: keyboard focus is on an elided one, and Escape has not put it away. */
  const [addressOpen, setAddressOpen] = useState(false);
  // Opened by the pointer, Escape puts the whole address away wherever focus is, and does nothing else (WCAG 1.4.13).
  useEffect(() => {
    if (!addressOpen) return;
    const away = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.activeElement?.matches('.pill-address')) return;
      e.stopPropagation();
      setAddressOpen(false);
    };
    window.addEventListener('keydown', away, true);
    return () => window.removeEventListener('keydown', away, true);
  }, [addressOpen]);
  useLayoutEffect(() => {
    const el = addressRef.current;
    const ctx = document.createElement('canvas').getContext('2d');
    if (!el || !ctx) return;
    const measure = () => {
      const css = getComputedStyle(el);
      ctx.font = css.font;
      const room = el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
      setAddressFit(Math.max(3, Math.floor(room / ctx.measureText('0').width)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [mode, !!studioView]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setPreviewAddress(address);
    return () => setPreviewAddress('');
  }, [address]);
  const elided = elideAddress(address, addressFit);
  // Nothing to read whole once the address fits again.
  useEffect(() => {
    if (!elided) setAddressOpen(false);
  }, [elided]);
  // While the foot holds anything, the pasteboard's scroll area ends FOOT_CLEAR above it, without its bottom padding, in
  // Edit and in Preview: no bar ever stands on the page's own foot (a footer's links, a form's Send button), and a page
  // held at its floor, or one scrolled at a fixed zoom, is clipped above the bars rather than passing under them.
  const footRoom = foot.top ? foot.top + FOOT_CLEAR : 0;
  // A collection's layout being edited has its band (TemplateStrip) over the pasteboard, which starts below it.
  const layoutBand = !!templateMode && mode === 'edit';
  // The frame's whole footprint (the pasteboard's padding above and below and the label's room) fits at Fit, so the
  // pasteboard needs no scrollbar of its own until the page is held at its floor.
  const frameH = Math.max(foot.top ? PAGE_FLOOR : 300, (size.h - (footRoom ? 1 : 2) * PASTEBOARD_PAD - FRAME_LABEL) / zoom);
  // Said once on opening a collection's layout and once on leaving it, as editing a component everywhere is; stepping
  // through its entries says nothing.
  const layoutKey =
    layoutBand && state && templateMode && Object.hasOwn(state.collections, templateMode.collectionId)
      ? `${layoutTitle(state, templateMode)}\n${layoutScope(state, templateMode)}`
      : null;
  const layoutSaid = useTransitionAnnouncement(layoutKey, (prev, next) =>
    next ? `Editing the ${next.split('\n')[0]}. ${next.split('\n')[1]}.` : prev ? `Finished editing the ${prev.split('\n')[0]}` : null
  );

  // While editing, a page that never says it has opened (no reply, no error) is reported as a problem after a while,
  // so the canvas offers Try again instead of saying "Opening…" for ever with the page closed to picks. A restart
  // (Try again) gets the same deadline, and its expiry hands Try again back, in Preview too. Otherwise Preview keeps its
  // own recovery: a visitor's own navigation is never timed.
  useEffect(() => {
    // Component Studio's preview is the editor's own to open, in Preview as in Edit: nothing there is a visitor's step.
    if (!url || frameReady || runtime.state !== 'ready' || (mode !== 'edit' && !retrying && !studioView) || !(retrying || !frameError))
      return;
    const t = setTimeout(() => {
      if (getState().frameReady) return;
      setRetrying(false);
      const s = getState();
      const shown = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
      const name = s.definitionMode?.studio ? studioDefName() : undefined;
      setFrameError(
        `${name ?? (shown?.template ? `The ${shown.title}` : shown ? `The ${shown.title} page` : 'The page')} took too long to open.`
      );
      markTimedOut(true);
    }, 20000);
    return () => clearTimeout(t);
  }, [url, session, view?.key, frameReady, frameError, retrying, mode, !!studioView, runtime.state]); // eslint-disable-line react-hooks/exhaustive-deps

  // The page frame is centred, which can put its origin on half a device pixel; it is nudged onto a whole one, so the
  // page and the 1px keylines drawn over it are crisp (the overlay edges are snapped relative to this origin).
  const [nudge, setNudge] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    const r = wrapRef.current?.getBoundingClientRect();
    if (!r) return;
    const d = window.devicePixelRatio || 1;
    const frac = (v: number) => ((((v * d) % 1) + 1) % 1) / d;
    const x = frac(r.left + nudge.x);
    const y = frac(r.top + nudge.y);
    if (Math.abs(x - nudge.x) > 0.01 || Math.abs(y - nudge.y) > 0.01) setNudge({ x, y });
  });

  /** The width label's forms, measured off screen: the width; the width with its screen size and zoom (while the frame
   *  is resized); what the toolbar does not say (a custom width's screen size); and the size styled alone. */
  const labelMeasure = useRef<HTMLSpanElement>(null);
  const [labelW, setLabelW] = useState({ short: 60, full: 200, note: 120, scope: 140 });
  /** What the strip shows on its left (a page opening, a section moving), and how wide it is. */
  const stripLeft = useRef<HTMLDivElement>(null);
  const [stripLeftW, setStripLeftW] = useState(0);
  const measureLabels = () => {
    const [short, full, note, scope] = [...(labelMeasure.current?.children ?? [])].map((el) => (el as HTMLElement).offsetWidth);
    if (short && full && (short !== labelW.short || full !== labelW.full || note !== labelW.note || scope !== labelW.scope))
      setLabelW({ short, full, note: note ?? 0, scope: scope ?? 0 });
    const left = stripLeft.current?.offsetWidth ?? 0;
    if (left !== stripLeftW) setStripLeftW(left);
  };
  useLayoutEffect(measureLabels);

  /** A page with nothing on it (only the shared header and footer, if it shows them): the canvas offers the first
   *  step between them, where the page's sections will go. The page keeps that much room in its empty <main> while
   *  editing, and reports where it is with its other outlines, so the card follows a scroll. */
  const emptyPage = mode === 'edit' && !definitionMode && !templateMode && !!page && page.rootIds.length === 0;
  /** A page with only its title (see titleOnlyPage): the strip offers the same first steps as an empty page. A project
   *  open read-only takes none of them. */
  const titleOnly =
    mode === 'edit' && !definitionMode && !templateMode && !!page && !!state && !snapshot?.readOnly && titleOnlyPage(state, page);
  // Where the page keeps its room (the overlay's `empty`) is cleared only when the page changes or stops being empty, so
  // the card does not blink while the frame is resized.
  useEffect(() => setOverlay({ empty: null }), [session, pageId, emptyPage]);
  /** The card's height as last drawn (its actions wrap in a narrow page); until then, its height on one row. */
  const emptyCardRef = useRef<HTMLDivElement>(null);
  const [emptyCardH, setEmptyCardH] = useState(186);
  // Also after each commit of CanvasChrome, which draws the card: a report of the page's room can show it without the
  // canvas rendering.
  const measureEmptyCard = () => {
    const h = emptyCardRef.current?.offsetHeight;
    if (h && h !== emptyCardH) setEmptyCardH(h);
  };
  useLayoutEffect(measureEmptyCard);
  // While the strip stands in for the card it can't be measured, so a frame of another width is tried afresh.
  useEffect(() => {
    if (!emptyCardRef.current) setEmptyCardH(186);
  }, [viewport * zoom]); // eslint-disable-line react-hooks/exhaustive-deps
  // The card and the same space above and below it, in page pixels.
  const emptyRoom = Math.ceil((emptyCardH + 48) / zoom);
  useEffect(() => {
    if (!frameReady) return;
    const st = getState().snapshot?.state;
    if (!emptyPage || !page || !st) return post('emptySpace', { space: null });
    const header = showsPart(page, 'header')
      ? st.site.shell.header.rootIds.flatMap(
          (id) => descOf(st, { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: id }) ?? []
        )
      : [];
    post('emptySpace', { space: { key: page.id, height: emptyRoom, header } });
    // Said again to every page the frame loads or arrives at (formsView counts those), and after every change it shows.
  }, [emptyPage, emptyRoom, frameReady, pageId, formsView, snapshot?.revision, applied]); // eslint-disable-line react-hooks/exhaustive-deps

  // The column grid (#4514): drawn over the page in Edit from the site's container sizes, as the page works them out at
  // its width. The page watches them while the grid is wanted and says them again whenever they change. Each watch is
  // numbered, the page answering with the number it was last given, so sizes from an earlier watch (a page since left,
  // a frame since restarted) are never drawn. A watch is started again for each page the frame loads or arrives at.
  const gridShown = useStore((s) => s.columnGridShown);
  const gridSettings = useStore((s) => s.columnGrid);
  const gridWanted = gridShown && mode === 'edit' && frameReady && !!url && !studioView;
  // The page measures the site's sizes while the grid is drawn, and while its settings are open, so the fields that follow
  // the site can show its values before the grid is shown.
  const gridOpen = useStore((s) => s.columnGridOpen);
  const gridMeasured = (gridShown || gridOpen) && mode === 'edit' && frameReady && !!url && !studioView;
  const gridWatch = useRef(0);
  const gridAsked = useRef(false);
  const [gridSizes, setGridSizes] = useState<(SiteGrid & { width: number }) | null>(null);
  useEffect(() => {
    setGridSizes(null);
    if (!gridMeasured) {
      if (gridAsked.current) post('columnGrid', { on: false });
      gridAsked.current = false;
      return;
    }
    gridAsked.current = true;
    post('columnGrid', { on: true, watch: ++gridWatch.current });
  }, [gridMeasured, formsView, session]); // eslint-disable-line react-hooks/exhaustive-deps
  // The site's sizes the grid follows, for its settings popover to show in the fields that follow them.
  useEffect(() => {
    setState({ columnGridSite: gridSizes });
  }, [gridSizes]);
  // Said when it is turned on or off in Edit, where it shows (its key and Zoom's menu work there only).
  const gridSaid = useTransitionAnnouncement(gridShown, (_, now) =>
    getState().mode !== 'edit' ? null : now ? 'Column grid shown.' : 'Column grid hidden.'
  );

  /** What the frame of the current session shows, as it last reported (null before it reported a page). */
  const viewNow = () => (frameView.current.session === session ? frameView.current.view : null);
  const post = (type: string, payload: unknown = {}) => postToFrame(frameRef.current, origin, session, type, payload, viewNow());
  /**
   * What a canvas screenshot for the AI reads of the canvas (#4538): the page's frame, the part of the window the page
   * shows in, and how far the page is scrolled, as the page says when asked (nothing, if it hasn't said within half a
   * second). The latest render's `post` asks it, so it asks the page the frame shows now.
   */
  const postNow = useRef(post);
  postNow.current = post;
  // Edit → Paste and Match Style while text on the canvas is being edited (#4519): the page reads plain text pasted
  // into rich text as Markdown when it is written in Markdown, and cannot tell the browser's Paste and Match Style from
  // a paste, so the menu item hands the edit the clipboard's words to put in as written (pastePlain in the bridge): the
  // page notes where the caret is as it is chosen, and takes the words only where the caret still is.
  useEffect(
    () =>
      setPlainPaste(() => {
        const frame = frameRef.current;
        const editId = [...pendingEdits.current.keys()].at(-1);
        if (!frame || document.activeElement !== frame || editId === undefined) return false;
        const ask = Math.random().toString(36).slice(2);
        postNow.current('pastePlain', { editId, ask });
        void api.edit.plainText().then(
          (text) => {
            if (text && pendingEdits.current.has(editId) && document.activeElement === frameRef.current)
              postNow.current('pastePlain', { editId, ask, text });
          },
          () => undefined
        );
        return true;
      }),
    []
  );
  useEffect(
    () =>
      registerCanvasSurface({
        frame: () => frameRef.current,
        // Its client area: never the scroll view's own scrollbars.
        view: () => {
          const el = scrollRef.current;
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return new DOMRect(r.x + el.clientLeft, r.y + el.clientTop, el.clientWidth, el.clientHeight);
        },
        scroll: () =>
          new Promise((resolve) => {
            const requestId = Math.random().toString(36).slice(2);
            const timer = setTimeout(() => {
              measureWaiters.current.delete(requestId);
              resolve(null);
            }, 500);
            measureWaiters.current.set(requestId, (raw) => {
              measureWaiters.current.delete(requestId);
              clearTimeout(timer);
              const at = (raw as { scroll?: unknown } | null)?.scroll;
              resolve(Array.isArray(at) && typeof at[0] === 'number' && typeof at[1] === 'number' ? { x: at[0], y: at[1] } : null);
            });
            postNow.current('pointAt', { requestId, x: 0, y: 0 });
          }),
        // What a comment pin let go at a point lands on (#4547): the page's elements there, with their boxes.
        pointPin: (x, y) =>
          new Promise((resolve) => {
            const requestId = Math.random().toString(36).slice(2);
            const timer = setTimeout(() => {
              measureWaiters.current.delete(requestId);
              resolve(null);
            }, 1000);
            measureWaiters.current.set(requestId, (raw) => {
              measureWaiters.current.delete(requestId);
              clearTimeout(timer);
              const r = raw as { pin?: unknown; scroll?: unknown } | null;
              const pin = r ? pinChainOf(r.pin) : null;
              const at = r?.scroll;
              resolve(
                pin && Array.isArray(at) && typeof at[0] === 'number' && typeof at[1] === 'number'
                  ? { ...pin, scroll: { x: at[0], y: at[1] } }
                  : null
              );
            });
            postNow.current('pointAt', { requestId, x, y, pin: true });
          })
      }),
    []
  );
  // What the browser computes for the selected element, for the Style provenance popover (#4605): asked of the page
  // the frame shows now, and null when it has no answer within a second. Each answer carries the revision the page
  // shows as it lands, so a reading of a change not yet drawn is known as one (a guest's page follows the host's).
  const descForNow = useRef(descFor);
  descForNow.current = descFor;
  useEffect(
    () =>
      provideComputedStyle(
        (names) =>
          new Promise((resolve) => {
            const desc = descForNow.current(getState().selection);
            if (!desc || !frameRef.current) return resolve(null);
            const requestId = Math.random().toString(36).slice(2);
            const timer = setTimeout(() => {
              measureWaiters.current.delete(requestId);
              resolve(null);
            }, 1000);
            measureWaiters.current.set(requestId, (raw) => {
              measureWaiters.current.delete(requestId);
              clearTimeout(timer);
              const values = computedValues(raw);
              resolve(values && { values, revision: isRemoteShell(getState()) ? null : shownRevision.current });
            });
            postNow.current('measureComputed', { requestId, desc, names });
          })
      ),
    []
  );

  /**
   * The page said it is ready under the picture kept of it (#1766): it takes the picture's place once its first screen
   * is drawn, as the bridge says (`firstScreen`), or after KEPT_HOLD_MS whatever it says.
   */
  function holdForFirstScreen(path: string) {
    endKeptHold(false);
    keptHold.current = {
      session,
      path,
      navigationId: frameView.current.view?.navigationId,
      timer: setTimeout(() => endKeptHold(true), KEPT_HOLD_MS)
    };
    setKeptHolding(true);
    // Asked once the page has been told everything the frame's arrival tells it (Edit, the selection, the revealed
    // item), so its first screen is the one it shows from here.
    queueMicrotask(() => post('firstScreen'));
  }
  /**
   * The wait under the kept picture is over; with `ready`, the page that said it was ready takes the picture's place
   * now, if it is still the one the frame shows and the editor wants there (the author may have opened another page,
   * or the frame another load, meanwhile): any other is left to its own arrival.
   */
  function endKeptHold(ready: boolean) {
    const held = keptHold.current;
    if (!held) return;
    keptHold.current = null;
    clearTimeout(held.timer);
    setKeptHolding(false);
    if (!ready) return;
    const s = getState();
    const intended = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
    const same =
      held.session === sessionNow.current &&
      frameView.current.session === held.session &&
      frameView.current.view?.navigationId === held.navigationId;
    // Never while Component Studio prepares a preview of its own. A page with a problem reported after it said it was
    // ready is ready as it would be without the picture, under its problem's card, so its recovery has a page to show.
    const accepted = (!!intended?.route && samePath(intended.route, held.path)) || (!!visitWanted && samePath(visitWanted, held.path));
    const wanted = !frameLoadFailed.current && !s.definitionMode?.studio && frameAt.current === held.path && accepted;
    if (same && wanted) setState({ frameReady: true });
  }
  const recoverRoute = (route: string, revision: number, openingSession: string) => {
    const seq = ++recoverySeq.current;
    void (async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        const frame = frameRef.current;
        if (seq !== recoverySeq.current || !frame || frame.name !== openingSession) return;
        if (samePath(route, frameAt.current) && !frameLoadFailed.current) return;
        const live = getState().runtime;
        if (live.state !== 'ready') continue;
        const canServe = await api.project.previewRouteReady(route, revision).catch(() => false);
        if (seq !== recoverySeq.current || !canServe || frameRef.current !== frame) continue;
        if (samePath(route, frameAt.current) && !frameLoadFailed.current) return;
        // A build error stands on this page: its loads are build recovery's, within its cap (#4509).
        const target = recovering() ? recoveryTarget() : null;
        if (target && samePath(route, targetRoute(target))) return;
        frameLoadFailed.current = false;
        const now = getState();
        if (
          canHandoffPage({
            url: live.url,
            shown: shownNow.current,
            opening: now.snapshot?.workspaceKey ?? null,
            previewing: now.mode === 'preview',
            studio: showsStudio() || !!now.definitionMode?.studio,
            expired: handoffExpiredRef.current,
            ended: endedFrame.current
          })
        ) {
          handoffFrame(route);
          return;
        }
        // The same page, loaded again: it comes back where the author had it (#4511).
        reloadingFrame(scrollMemory.current, openingSession);
        frame.src = live.url + route;
        // A newly added route can still hit SvelteKit's transient hydration error on the first reload. Keep checking
        // until its frame reports the route, within this bounded recovery window.
      }
    })();
  };
  /**
   * The way back from a build error on the page (#4509, lib/build-error-recovery): Vite's overlay, or an update that
   * failed to compile. `buildIssue` is the problem shown for it; while it is the canvas's problem, the preview is asked
   * now and then whether the page can be served, and the page is loaded again (as Try again does) once it can.
   */
  const buildIssue = useRef<string | null>(null);
  /** Where the page with the build error is (lib/build-error-recovery). */
  const buildWhere = useRef<BuildErrorWhere>('frame');
  const recoveryHooks = useRef({ probe: async () => false, reload: () => {} });
  const buildRecovery = useRef<BuildErrorRecovery | null>(null);
  buildRecovery.current ??= createBuildErrorRecovery({
    probe: () => recoveryHooks.current.probe(),
    reload: () => recoveryHooks.current.reload()
  });
  /** Whether the problem shown is the build error recovery is for, in a frame recovery can load again. */
  const recovering = () => {
    const s = getState();
    return !!buildIssue.current && s.previewIssue === buildIssue.current && !showsStudio() && !isRemoteShell(s);
  };
  /**
   * The page build recovery asks about and loads again: in Edit, the editor's page; in Preview, the page's own address
   * when it is known (named by the page, or where the frame's page said it was ready), never the address the frame last
   * named for an error that may be another page's, nor one other than a page the editor asked for and is opening.
   */
  const recoveryTarget = (): string | null => {
    const s = getState();
    if (!s.snapshot) return null;
    // A layout with no entry to show has no route of its own: the page behind it is the frame's.
    if (s.mode !== 'preview') return shownView(s.snapshot.state, s.pageId, s.templateMode)?.route ?? frameAt.current;
    const where = buildWhere.current;
    const at = typeof where === 'object' ? where.address : where === 'frame' && s.frameReady ? frameAt.current : null;
    const asked = nav.current.request?.path;
    return at && (!asked || samePath(targetRoute(at), asked)) ? at : null;
  };
  /** A target's route as the project spells it: its path, unescaped as the bridge reads one ("/お問い合わせ/"). */
  const targetRoute = (at: string) => {
    const path = addressPath(at);
    try {
      return decodeURI(path);
    } catch {
      return path;
    }
  };
  /** What the last question was about: a page loads again only when it is the one the preview said it can serve. */
  const recoveryAsked = useRef<string | null>(null);
  recoveryHooks.current = {
    probe: async () => {
      const s = getState();
      recoveryAsked.current = null;
      if (!recovering() || !s.snapshot || s.runtime.state !== 'ready') return false;
      const target = recoveryTarget();
      if (!target) return false;
      const ready = (await api.project.previewRouteReady(targetRoute(target), s.snapshot.revision).catch(() => false)) === true;
      if (ready) recoveryAsked.current = target;
      return ready;
    },
    reload: () => {
      // Try again or Revert is loading the page already.
      if (!recovering() || retrying || reverting) return;
      const s = getState();
      const target = recoveryTarget();
      if (!target || target !== recoveryAsked.current) return;
      const shown = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode)?.route : undefined;
      const frame = frameRef.current;
      // A visitor previewing an address of their own is shown it again, in place: a new frame would open the editor's
      // page. Without its fragment, so the address is loaded again rather than scrolled to (#4511 keeps the place).
      if (s.mode === 'preview' && frame && s.runtime.state === 'ready' && !(shown && target === shown)) {
        reloadingFrame(scrollMemory.current, session);
        frame.src = s.runtime.url + target.split('#')[0];
        return;
      }
      reloadFrame();
    }
  };
  // The problem shown is no longer the build error (the page works again, another page is shown, another problem took
  // its place): the asking ends.
  useEffect(() => {
    if (frameError !== null && frameError === buildIssue.current) return;
    buildIssue.current = null;
    buildRecovery.current!.stop();
  }, [frameError]);
  // A change saved (an edit, Undo, a file changed outside the app and taken in) may be the fix: asked about again soon.
  useEffect(() => buildRecovery.current!.nudge(), [snapshot?.revision]);
  // So may the window coming back to the front, after the file was fixed in another program.
  useEffect(() => {
    const recovery = buildRecovery.current!;
    const onFocus = () => recovery.nudge();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') recovery.nudge();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      recovery.stop();
    };
  }, []);
  useEffect(
    () =>
      api.on('preview:load-failed', ({ url: failedUrl, frame: failedFrame }) => {
        const frame = frameRef.current;
        if (!origin || !frame || frame.name !== session) return;
        // Only a failure the main process found in this frame is the canvas's: another frame's showing the same page (the
        // code workspace's preview), or one it could not tell the frame of, never resets a canvas that may be fine.
        if (failedFrame !== session) return;
        let failed: URL;
        try {
          failed = new URL(failedUrl);
        } catch {
          return;
        }
        if (failed.origin !== origin) return;
        const requested = nav.current.request?.path;
        const loaded = frameAt.current;
        const initial = new URL(frame.src).pathname;
        if (![requested, loaded, initial].some((path) => path && samePath(failed.pathname, path))) return;
        frameLoadFailed.current = true;
        frameAt.current = null;
        setState({ frameReady: false });
        // The frame is Component Studio's: the page is not loaded into it. Try again prepares the preview anew.
        if (showsStudio()) {
          setFrameError(`${studioDefName() ?? 'The component'} couldn’t be loaded.`);
          setRetrying(false);
          return;
        }
        const s = getState();
        const shown = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
        if (shown?.route) recoverRoute(shown.route, s.snapshot!.revision, session);
      }),
    [origin, session]
  ); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * The selection's outline while the page scrolls (#1307): the page draws it in its own document, which its compositor
   * moves with the page in the same frame, where the editor's own would follow a frame behind. `ghostKey` is what the
   * page should draw as this render has it (set below, from the outline's own conditions), null whenever the editor
   * draws anything but the plain outline; `paged` is the selection whose outline the page says it is drawing, and the
   * key it drew it for, while the editor's own (and the controls on it, which would trail) is kept out of sight.
   */
  const ghostKey = useRef<string | null>(null);
  const ghostSent = useRef<string | null | undefined>(undefined);
  const [paged, setPagedState] = useState<string | null>(null);
  // Set only when it changes: the page says it again with every report while it scrolls.
  const pagedNow = useRef<string | null>(null);
  const setPaged = (next: string | null) => {
    if (next === pagedNow.current) return;
    pagedNow.current = next;
    setPagedState(next);
  };
  const pagedWas = useRef(false);
  function syncGhost(force = false) {
    const key = ghostKey.current;
    if (!force && key === ghostSent.current) return;
    ghostSent.current = key;
    if (!key) return post('outlineGhost', { spec: null });
    const { pad, z, edges } = JSON.parse(key) as { pad: number; z: number; edges?: number[] };
    const color = (canvasRef.current && getComputedStyle(canvasRef.current).getPropertyValue('--select').trim()) || '#1766c0';
    post('outlineGhost', { spec: { key, color, pad, z, ...(edges ? { edges } : {}) } });
  }
  /** The outline the page is asked to draw changed (CanvasChrome sets `ghostKey` as it draws), or the frame did. */
  function ghostChanged() {
    // Not drawing the plain outline (nothing selected, Preview, a frame on its way, a control in use): whatever the page
    // said of its own no longer stands, and is not reused once the outline is drawn again before it says it anew.
    if (!ghostKey.current) setPaged(null);
    syncGhost();
  }
  // A frame of another session knows nothing of it.
  useEffect(() => {
    ghostSent.current = undefined;
    setPaged(null);
  }, [session]);
  // The editor's outline is back where the page's is: once a frame has shown it, the page's can go.
  useEffect(() => {
    if (paged) {
      pagedWas.current = true;
      return;
    }
    if (!pagedWas.current) return;
    pagedWas.current = false;
    let second = 0;
    const first = requestAnimationFrame(() => (second = requestAnimationFrame(() => post('outlineGhostDone'))));
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [paged]); // eslint-disable-line react-hooks/exhaustive-deps
  // Saving or leaving the project asks the preview to hand back an inline edit that is still open.
  useEffect(() => {
    setCanvasCommit(
      () => post('commitTextEdit'),
      () => pendingEdits.current.size > 0
    );
    return () => setCanvasCommit(null);
  });

  /**
   * The host's preview changed, in a live session this app is a guest in (#766): no hot update reaches the page
   * through the relay, so the page is loaded again in a frame of its own (a new session), and the revision that frame
   * shows is the one the host had said its preview serves as it started loading. A report from an earlier frame is
   * another session's, so no page loaded before a change can pass for one after it. An inline edit open on the page is
   * left to finish first: the reload follows it.
   */
  const remoteReloadSeq = useStore((s) => (isRemoteShell(s) ? s.remoteReload.seq : 0));
  const remoteReloadOwed = useRef(false);
  const mounted = useRef(true);
  /**
   * The revision each frame's page shows, read as the frame is made: in the render that gives it its address, before
   * the page can start loading, so nothing published after that is taken for what it shows.
   */
  const frameRevision = useRef<{ session: string; revision: number } | null>(null);
  if (frameRevision.current?.session !== session) frameRevision.current = { session, revision: loadedRevision(getState()) };
  const reloadRemoteFrame = () => {
    if (!mounted.current) return;
    if (inlineEdit.active) return void (remoteReloadOwed.current = true);
    remoteReloadOwed.current = false;
    reloadFrame();
  };
  // The first frame already loads the current preview, including any reload sent before this view opened.
  const seenReload = useRef(remoteReloadSeq);
  useEffect(() => {
    if (seenReload.current === remoteReloadSeq) return;
    seenReload.current = remoteReloadSeq;
    if (remoteReloadSeq) reloadRemoteFrame();
  }, [remoteReloadSeq]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Unsaved change shows while an open edit's text differs from what it began as, as the page reports (#3768): not
   *  for an edit only opened, and no longer once the typing is taken back. */
  function markTypedEdits() {
    markDraft(
      CANVAS_DRAFT,
      [...pendingEdits.current.values()].some((e) => e.changed)
    );
  }
  /** How many text edits the canvas has asked the page to begin: one begun since a request is the author's. */
  const editsBegun = useRef(0);
  /** The inline edit is over (committed, cancelled, or its page went away): shortcuts work again. */
  function endInlineEdit(editId?: string) {
    // Edits whose page went away (it crashed, or loaded again) without handing their text back: what was kept of it
    // is offered back (lib/canvas-drafts).
    const lost = editId === undefined ? [...pendingEdits.current.keys()] : [];
    if (editId === undefined) pendingEdits.current.clear();
    else pendingEdits.current.delete(editId);
    if (lost.length) releaseCanvasDrafts(lost);
    inlineEdit.active = pendingEdits.current.size > 0;
    setEditing(inlineEdit.active);
    markTypedEdits();
    // A reload of the host's preview waited for the edit (#766): its text is on its way to the host now.
    if (!inlineEdit.active && remoteReloadOwed.current) setTimeout(reloadRemoteFrame);
  }
  /** Start editing an element's text on the page (a double-click, or Edit text in its menu). A double-click passes
   *  its gesture id (`hit`) so the edit starts at the word clicked. Text a code placement's author marked (`code`) is
   *  edited where `desc` finds it, while `ref` (the placement, or its part) stays selected. `all` begins it with the
   *  whole text selected, to type over; `fallback` is what to do should the page find nothing to edit (#4994). `from`:
   *  a double-click on one of Compare sizes' pages that asked for it (#5506), for the copy of the text and the word it
   *  was on there (lib/compare-pick).
   *  Whether it was asked of the page: not while the page is about to show other text. */
  function beginTextEdit(
    ref: ElementRef,
    desc: BridgeDesc,
    hit?: string,
    code?: CodeTextTarget,
    within?: BridgeDesc,
    restore?: { id: string; seed: { text: string } | { rich: unknown } },
    opts?: { all?: boolean; fallback?: (reason?: string) => void; from?: { nth?: number; place?: unknown } }
  ): boolean {
    // A Component Studio preview made before the project's latest change shows text that may be gone: typing over it
    // would put it back. The next preview is on its way.
    if (showsStudio() && studioAt.current!.revision !== getState().snapshot?.revision) {
      toast('The preview is catching up with the latest change. Try again in a moment.', 'info');
      return false;
    }
    // Nor is text on a page a save has not reached yet (#755): it is about to be replaced.
    if (pageBehind()) return false;
    // Kept text put back carries on as the draft it was kept as.
    const editId = restore?.id ?? Math.random().toString(36).slice(2);
    editsBegun.current++;
    // Where it is typed, to keep its text through a crash (lib/canvas-drafts).
    const kept = canvasDraftBase(getState(), { ref, desc, code, within });
    pendingEdits.current.set(editId, {
      ref,
      desc: editDescKey(desc),
      base: getState().snapshot,
      ai: aiActivity(),
      ...(code ? { code } : {}),
      ...(kept ? { kept } : {}),
      ...(restore ? { restored: true } : {}),
      ...(opts?.fallback ? { fallback: opts.fallback } : {})
    });
    inlineEdit.active = true;
    setEditing(true);
    // Marked text is edited as the text its property is: the page refuses an element that shows it otherwise.
    // The canvas zoom, so the page draws its formatting toolbar at the editor's size, and the site's pages, which its
    // link field suggests (as the Inspector's does).
    post('beginTextEdit', {
      desc,
      editId,
      hit,
      scale: currentZoom(),
      pages: linkPages(),
      ...(code ? { rich: code.rich } : {}),
      ...(within ? { within } : {}),
      ...(copyGrant(getState().snapshot) ? { copyOnly: true } : {}),
      ...(kept ? { keep: true } : {}),
      ...(restore ? { seed: restore.seed } : {}),
      ...(opts?.all ? { all: true } : {}),
      ...(opts?.from ? { from: opts.from } : {})
    });
    return true;
  }
  /**
   * A kept draft being put back on its element (lib/canvas-drafts): its edit begins, with the kept words in it, once the
   * frame shows the view it was typed in and has caught up with the project. A frame that never gets there in a while
   * gives up, and the draft stays on offer.
   */
  const canvasRestore = useStore((s) => s.canvasRestore);
  // This render's, which posts to the frame shown now: Try again may have replaced the one there when the wait began.
  const beginTextEditNow = useRef(beginTextEdit);
  beginTextEditNow.current = beginTextEdit;
  useEffect(() => {
    if (!canvasRestore) return;
    const began = Date.now();
    let timer: ReturnType<typeof setInterval> | undefined;
    const finish = () => {
      clearInterval(timer);
      if (getState().canvasRestore === canvasRestore) setState({ canvasRestore: null });
    };
    const tick = () => {
      const s = getState();
      const o = s.canvasDrafts.find((d) => d.id === canvasRestore.id && d.opening === canvasRestore.opening);
      if (s.canvasRestore !== canvasRestore || !o || s.snapshot?.workspaceKey !== canvasRestore.opening) return finish();
      const shown = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
      const there =
        showsStudio() || (!!shown?.route && !!frameAt.current && samePath(frameAt.current, shown.route) && !nav.current.request);
      if (
        !readyNow.current ||
        s.mode !== 'edit' ||
        canvasView(s) !== o.draft.view ||
        !there ||
        pageBehind() ||
        inlineEdit.active ||
        canvasCovered(activeWorkspace(s))
      ) {
        if (Date.now() - began < 10000) return;
        toast('That text could not be put back on the page. Copy it from its notice instead.', 'error');
        return finish();
      }
      // Its element (or the pages its links go to) changed while the page caught up: the notice says how, to look at again.
      if (restoreSeen(s, o) !== canvasRestore.seen) {
        toast('The text there changed while yours was being put back. Check its notice, then put it back again.', 'info');
        return finish();
      }
      frameRef.current?.focus();
      // Begun before the wait ends, so the draft is never left neither on its way back nor in an edit (see restoringCanvasDraft).
      beginTextEditNow.current(o.draft.ref, o.draft.desc, undefined, o.draft.code, o.draft.within, {
        id: o.id,
        seed: Array.isArray(o.draft.value) ? { rich: o.draft.rich } : { text: o.draft.value }
      });
      finish();
    };
    // Not at once: the frame hears it is in Edit from an effect of this same render, which runs after this one.
    timer = setInterval(tick, 150);
    return () => clearInterval(timer);
  }, [canvasRestore]); // eslint-disable-line react-hooks/exhaustive-deps
  /**
   * Get started's Rewrite the main heading (#4994): the heading's words, selected on the page to type over, once the
   * frame shows its page in Edit and has caught up with the project. The author moving on ends the wait with nothing
   * done: another selection or project, a dialog, focus taken somewhere else, a text edit begun, or a newer request. A
   * frame that never gets there in a while, or a heading the page cannot edit there, goes to its field in the Inspector.
   */
  const headingWait = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  useEffect(() => {
    const stop = takeHeadingEdits((req) => {
      clearInterval(headingWait.current);
      const began = Date.now();
      // Where focus was as it was asked for (the step's button): focus somewhere else since is the author's. A text
      // edit open then is let finish (the click on the step ends it); one begun since is the author's too.
      const from = document.activeElement;
      const begun = editsBegun.current;
      const finish = () => {
        clearInterval(headingWait.current);
        headingWait.current = undefined;
      };
      const tick = () => {
        const s = getState();
        const focus = document.activeElement;
        if (
          s.snapshot?.workspaceKey !== req.opening ||
          !sameRef(s.selection, req.ref) ||
          s.modal ||
          editsBegun.current !== begun ||
          (focus !== from && !!focus && focus !== document.body && focus !== frameRef.current)
        )
          return finish();
        const shown = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
        const there =
          req.ref.owner.kind === 'page' &&
          s.pageId === req.ref.owner.id &&
          !s.definitionMode &&
          !s.templateMode &&
          !!shown?.route &&
          !!frameAt.current &&
          samePath(frameAt.current, shown.route) &&
          !nav.current.request;
        if (!readyNow.current || s.mode !== 'edit' || !there || pageBehind() || inlineEdit.active || canvasCovered(activeWorkspace(s))) {
          if (Date.now() - began < HEADING_WAIT_MS) return;
          finish();
          return req.fallback();
        }
        finish();
        const within = descFor(req.ref);
        if (req.code && within && canInlineEditCode(req.code)) {
          frameRef.current?.focus();
          return beginTextEditNow.current(req.ref, codeTextDesc(req.code), undefined, req.code, within, undefined, {
            all: true,
            fallback: req.fallback
          });
        }
        if (!req.code && within && canInlineEdit(req.ref)) {
          frameRef.current?.focus();
          return beginTextEditNow.current(req.ref, within, undefined, undefined, undefined, undefined, {
            all: true,
            fallback: req.fallback
          });
        }
        req.fallback();
      };
      // Not at once: the page chosen for it is opened by an effect of the render the selection sets off.
      headingWait.current = setInterval(tick, 100);
    });
    return () => {
      stop();
      clearInterval(headingWait.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** The site's pages, in the editor's order, as the canvas link field suggests them. */
  function linkPages() {
    const live = getState().snapshot?.state;
    return live
      ? live.site.pageOrder
          .filter((p) => Object.hasOwn(live.pages, p))
          .map((p) => ({ title: live.pages[p].title, route: live.pages[p].route }))
      : [];
  }
  /** Edit text from the editor's own controls (the chip's Edit text, or the menu's): the page takes focus for it,
   *  after a menu has closed and handed focus back, so the edit keeps the focus it is given. */
  function startTextEditFromChrome(ref: ElementRef) {
    setState({ selection: ref });
    setTimeout(() => {
      // Escape (or another pick) let it go meanwhile: nothing is edited.
      if (pageBehind() || !sameRef(getState().selection, ref)) return;
      const desc = descFor(ref);
      if (desc && canInlineEdit(ref)) {
        frameRef.current?.focus();
        beginTextEdit(ref, desc);
        return;
      }
      // A code placement, or its part: the first text its author marked in it, as a double-click would type over it.
      const marked = chromeTextFor(ref, selTextsAt.current);
      if (!marked || !desc) return;
      frameRef.current?.focus();
      beginTextEdit(ref, marked.desc, undefined, marked.code, desc);
    }, 60);
  }
  /** The marked text Edit text begins on for `ref` (see chromeCodeText), from the page's report `at` for the selection
   *  it measured: none from a report measured for anything else. */
  function chromeTextFor(ref: ElementRef | null, at = selTexts) {
    if (!ref || !at.texts.length || JSON.stringify(descFor(ref) ?? null) !== at.desc) return null;
    return chromeCodeText(at.texts);
  }
  /** Whether Edit text, from the chip or the menu, has text to begin on for `ref`. */
  const canEditTextFromChrome = (ref: ElementRef) => (canInlineEdit(ref) && !!descFor(ref)) || !!chromeTextFor(ref);
  /** Run a move of the selection and tell screen readers where it went among its siblings, from and to. */
  async function announcedMove(move: () => Promise<unknown>) {
    const before = getState().snapshot?.state;
    const t = structuralTarget(getState().selection);
    const from = before && t ? siblings(before, t) : null;
    const name = before && t ? chromeLabel(before, t) : '';
    await move();
    const after = getState().snapshot?.state;
    const to = after && t && resolveRef(after, t).node ? siblings(after, t) : null;
    if (!from || !to || from.index === to.index) return;
    setAnnouncement(`${name} moved from position ${from.index + 1} to ${to.index + 1} of ${to.count}.`);
  }
  // A new page load (another server, Try again) or closing the editor ends any edit the old page had open.
  useEffect(() => {
    frameAt.current = null;
    nav.current = newFrameNav();
    arrivalScrolled.current = null;
    // Where the old frame's visitor went is not where the new one is (it opens the editor's page, or the address visited).
    if (getState().sitePreviewAt !== null) setState({ sitePreviewAt: null });
    frameTextFocus.active = false;
    endInlineEdit();
  }, [url, session]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new frame (another server, Try again) or another project starts a fresh journey, on the site as it is now.
  useEffect(() => setJourney({ ...NO_HISTORY, site: siteNow() }), [url, session, workspaceKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // An address visited in one opening of a project (a post previewed) is nothing to another.
  useEffect(() => {
    clearWantedVisit();
  }, [workspaceKey]);
  useEffect(() => () => endInlineEdit(), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Component Studio opened from a placement on the page (#4533): the page in the frame is asked, once, for the
  // surroundings of that placement (the one the last pick went through, else the one editing everywhere was entered
  // from), and the studio's previews are shown in them. It is asked only once the frame is ready on that page and the
  // page shows the latest save, checked every SURROUND_POLL_MS up to one deadline from the request (the frame loading
  // again, or on its way back from another page, arrives in that time). No answer by then (the placement gone, the
  // page never there) leaves the site's own surface. Only the studio that asked takes the answer: one opened again
  // since has a request of its own, or none.
  const surroundAsked = studioView?.studio && capturingSurround(studioView.studio) ? (studioView.studio.surround as StudioCapture) : null;
  const surroundBy = useRef<{ asked: StudioCapture; at: number } | null>(null);
  const studioSchemeNow = useRef(studioScheme);
  studioSchemeNow.current = studioScheme;
  const routeNow = useRef(view?.route);
  routeNow.current = view?.route;
  useEffect(() => {
    const asked = surroundAsked;
    if (!asked) return;
    if (surroundBy.current?.asked !== asked) surroundBy.current = { asked, at: Date.now() + SURROUND_WAIT_MS };
    const by = surroundBy.current.at;
    const left = by - Date.now();
    const s = getState();
    const st = s.snapshot?.state;
    const placement = [placementRef.current, s.definitionMode?.returnSelection].find(shownPlacement);
    const page = st && s.pageId && Object.hasOwn(st.pages, s.pageId) ? st.pages[s.pageId] : undefined;
    if (left <= 0 || !st || !placement || !page) return settleStudioSurround(asked, null);
    const requestId = Math.random().toString(36).slice(2);
    let done = false;
    let sent = false;
    const stop = () => {
      done = true;
      clearInterval(poll);
      clearTimeout(timer);
      measureWaiters.current.delete(requestId);
    };
    const finish = (got: StudioSurround | null) => {
      if (done) return;
      stop();
      settleStudioSurround(asked, got);
    };
    const tryAsk = () => {
      if (done || sent) return;
      const now = getState().snapshot?.state;
      // A check held up past the deadline (a busy editor) asks nothing: the timer settles it.
      if (Date.now() >= by) return finish(null);
      if (!now || !shownPlacement(placement) || showsStudio()) return finish(null);
      // That page, ready in this frame, with the latest save on it: measured before it, a move undone could still show.
      const route = routeNow.current;
      if (!readyNow.current || readySession.current !== session || !route || !samePath(route, frameAt.current) || pageBehind()) return;
      sent = true;
      // In the palette the page says it measured them in, else the one the canvas shows as it is asked; named as the
      // page is named then.
      const scheme = studioSchemeNow.current;
      const title = Object.hasOwn(now.pages, page.id) ? now.pages[page.id].title : page.title;
      measureWaiters.current.set(requestId, (raw) => finish(surroundAnswer(raw, title, scheme)));
      post('measureSurroundings', { requestId, desc: descOf(now, placement) });
    };
    const timer = setTimeout(() => finish(null), left);
    const poll = setInterval(tryAsk, SURROUND_POLL_MS);
    tryAsk();
    // Gone before the answer (the canvas closed, the frame made again): asked again, as the studio is still asking.
    return stop;
  }, [surroundAsked, session]); // eslint-disable-line react-hooks/exhaustive-deps

  // Component Studio: a preview of what it shows, prepared again whenever that or the project changes (a quick run of
  // changes is one more preview once it pauses). While an inline text edit is open the frame is left as it is, since replacing it would
  // lose what is being typed: the edit's own commit changes the project, and the preview after it follows.
  useEffect(() => {
    const loads = studioLoads.current!;
    if (!studioRequest || !url || editing) return void loads.supersede();
    const revision = getState().snapshot?.revision;
    // The preview shown already (an inline edit cancelled, say, changes nothing) is kept, with what the author opened in it.
    const from = JSON.stringify([studioRequest, revision, url, workspaceKey, studioRetry, packsGeneration()]);
    if (from === studioFrom.current && showsStudio()) {
      // Back to what is shown (Long copy, then Starting content again, before it arrived): what was on its way is
      // dropped, and the preview on screen takes picks again.
      loads.supersede();
      if (studioPending.current && readySession.current === session) {
        studioPending.current = false;
        setState({ frameReady: true });
      }
      return;
    }
    const request = loads.begin();
    // A preview of this revision is asked for (scripts/perf: the studioEdit scenario).
    if (perfOn) perfMark('studio.asked', { revision: revision ?? null });
    const spec = JSON.parse(studioRequest) as { definitionId: string };
    // Until the first preview of this component is there, what the frame shows (the page, or another component) is
    // not what is being edited: it takes no picks.
    const first = !showsStudio() || studioAt.current!.definitionId !== spec.definitionId;
    if (first) {
      studioPending.current = true;
      setState({ frameReady: false });
    }
    const server = url;
    const failed = (message: string) => {
      if (!loads.latest(request)) return;
      setFrameError(message);
      setRetrying(false);
    };
    // A single edit is prepared at once; a quick run of them, once it pauses (StudioLoads.settle).
    const wait = loads.settle(performance.now(), first);
    const timer = setTimeout(() => {
      if (perfOn) perfMark('studio.prepareStart', { revision: revision ?? null });
      api.project.prepareComponentPreview(spec).then(
        (prepared) => {
          if (!prepared.ok) return failed(prepared.message);
          // Out of date already: released.
          if (!loads.latest(request)) return void loads.prepared(request, prepared.key);
          if (perfOn) perfMark('studio.prepared', { revision: revision ?? null });
          // Taken (and the preview it replaces released) only as it goes in the frame: one made out of date while it
          // waits is released instead.
          const show = () => {
            // An inline edit begun while it waited keeps the frame it is typed in: the preview is released.
            if (inlineEdit.active) loads.supersede();
            if (!loads.prepared(request, prepared.key)) return;
            studioAt.current = { url: server, path: prepared.path, revision, definitionId: prepared.definitionId };
            studioFrom.current = from;
            // Each prepared preview is loaded in a frame of its own.
            perfCount('studio.frames');
            setSession(newSessionId());
          };
          // A component's first preview replaces a page, or another component, that has no save of this one to apply.
          const hold = first ? 0 : swapHold(wait, revision, frameApplied.current);
          if (hold === 0) return show();
          // One waits at a time: one still waiting is out of date now, and goes (released) first.
          swapStudio();
          const held = setTimeout(swapStudio, hold);
          studioSwap.current = { revision: revision!, show: () => (clearTimeout(held), show()) };
        },
        (e: unknown) => failed(`The component preview could not be prepared: ${e instanceof Error ? e.message : String(e)}`)
      );
    }, wait);
    return () => clearTimeout(timer);
  }, [studioRequest, snapshot?.revision, url, workspaceKey, editing, studioRetry, loadedPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  // Revisions start again with another preview server.
  useEffect(() => void (frameApplied.current = null), [url]);
  // The studio's frame says it shows the component, as of the revision its preview was prepared from (scripts/perf:
  // studioEdit). Only once this frame's bridge has said so: until then `ready` is still the frame's before it.
  useEffect(() => {
    if (perfOn && ready && readySession.current === session && showsStudio())
      perfMark('studio.shown', { revision: studioAt.current!.revision ?? null });
  }, [ready, session]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving the studio releases its preview, and the frame opens the page again.
  // An inline edit still open there is finished first (committed, or kept for the author when it no longer can be), so
  // leaving never loses what was typed; a preview that does not answer is left without it after a while.
  const inStudio = !!studioView;
  useEffect(() => {
    if (inStudio) return;
    studioLoads.current!.end();
    studioFrom.current = null;
    // Left before the first preview arrived: the page it stopped taking picks is opened again.
    const pending = studioPending.current;
    studioPending.current = false;
    if (!studioAt.current) return void (pending && setSession(newSessionId()));
    if (editing) {
      post('commitTextEdit');
      // A preview that does not answer at all can no longer give the text back.
      const t = setTimeout(() => endInlineEdit(), 10000);
      return () => clearTimeout(t);
    }
    studioAt.current = null;
    // The component preview is no page: nothing starts from it (a visitor's journey, a Preview still going).
    frameAt.current = null;
    setSession(newSessionId());
  }, [inStudio, editing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => studioLoads.current?.end(), []);

  const currentZoom = () => {
    const s = getState();
    return s.zoom === 'fit' ? Math.min(1, (size.w - 56) / s.viewport) : s.zoom;
  };

  /**
   * A page that stopped answering (#4510, lib/preview-liveness): its renderer crashed, or its own script is stuck in a
   * loop. Its process is ended first (the editor's own never is), so the page loaded in its place gets a working one
   * rather than the stuck one, and a page loaded again twice in five minutes is left behind the notice instead, with
   * Restart. Nothing of the editor's goes with it: the project, the selection and History are the editor's, and text
   * being typed on the page is offered back as a draft, as any new page load does (endInlineEdit).
   */
  const endStuckFrame = (frame: string): Promise<PreviewFrameEnd> => {
    // Where the stuck page was last known to be, so a page loaded in the frame since is never the one ended.
    const at = urlNow.current && frameAt.current ? new URL(frameAt.current, urlNow.current).href : null;
    return Promise.resolve()
      .then(() => api.app.endPreviewFrame(frame, at))
      .catch(() => 'none' as const);
  };
  /** The preview server and Revert as the latest render has them, for a step taken after a wait. */
  const urlNow = useRef(url);
  urlNow.current = url;
  const revertingNow = useRef(reverting);
  revertingNow.current = reverting;
  /** The frame the page stopped answering in, while it is still the one shown, on the same server. */
  const stillStuck = (current: () => boolean) => {
    const frame = sessionNow.current;
    const at = urlNow.current;
    return () => current() && sessionNow.current === frame && urlNow.current === at;
  };
  /** The page is gone: text being typed on it is offered back as a draft now, and it takes nothing more. */
  const leaveStuckPage = () => {
    endedFrame.current = sessionNow.current;
    frameTextFocus.active = false;
    endInlineEdit();
    setState({ frameReady: false });
  };
  const liveness = usePreviewLiveness(
    !!url && frameReady && runtime.state === 'ready' && !retrying,
    (current, veto) => {
      const still = stillStuck(current);
      const frame = sessionNow.current;
      api.trace?.('canvas', 'the preview stopped answering: loading it again');
      void endStuckFrame(frame).then((ended) => {
        // Not when another page or frame has come since (Try again, another server, a page loaded in full), nor while
        // the window's developer tools are open: a page paused at a breakpoint answers nothing either.
        if (!still() || ended === 'debugging') return veto();
        // The page is gone: before Component Studio is asked again (by this or by a Revert on its way), since it
        // prepares its next preview only once no text is being edited.
        leaveStuckPage();
        // A Revert on its way loads a page of its own, in a process of its own now this one is ended.
        if (revertingNow.current) return veto();
        setRetrying(true);
        if (getState().definitionMode?.studio) setStudioRetry((n) => n + 1);
        else setSession(newSessionId());
      });
    },
    (current, veto) => {
      const still = stillStuck(current);
      void endStuckFrame(sessionNow.current).then((ended) => {
        if (!still()) return;
        if (ended === 'debugging') return veto();
        api.trace?.('canvas', 'the preview stopped answering again: leaving the restart to the author');
        setRetrying(false);
        setFrameError(PREVIEW_STALLED);
        // Kept until the page says it is ready again: a change it showed before it stopped never clears it.
        markTimedOut(true);
        leaveStuckPage();
      });
    }
  );

  // Bridge messages
  useBridgeMessages({
    origin,
    scrollMemory,
    practice,
    ready,
    session,
    view,
    arrivals,
    arrivalScrolled,
    assetDrag,
    buildIssue,
    buildWhere,
    buildRecovery,
    errorAt,
    frameApplied,
    frameAt,
    frameLoadFailed,
    frameRef,
    frameRevision,
    frameView,
    gate,
    ghostKey,
    heldHover,
    hoverChain,
    hoverTimed,
    journeyRef,
    keptShownRef,
    leavingFrameRef,
    lastReport,
    liveRequestRef,
    markBoxesSeen,
    measureWaiters,
    nav,
    overTag,
    pageMessage,
    pendingEdits,
    placeAsked,
    readySession,
    recoverySeq,
    rectsFor,
    selTextsAt,
    sentReveal,
    sentTyped,
    shownRevision,
    slotRectsSeen,
    spacingSeen,
    studioAt,
    studioLoads,
    studioPending,
    studioSwap,
    stylePort,
    timedOut,
    setApplied,
    setArrival,
    setForms,
    setFormsView,
    setLastSend,
    setPaged,
    setReady,
    setRetrying,
    setSelTexts,
    setTagHidden,
    showAsked,
    arrivalScroll,
    backToShownPage,
    beginTextEdit,
    currentZoom,
    descFor,
    endInlineEdit,
    endKeptHold,
    holdForFirstScreen,
    keyboardAt,
    markTimedOut,
    noteIssue,
    notePageWorking,
    notePostPreviewAt,
    noteSitePreviewAt,
    openContextMenu,
    openShownPage,
    pageBehind,
    pagePick,
    pick,
    post,
    recoverRoute,
    resolveHover,
    setFrameError,
    setJourney,
    setLiveRequest,
    showsStudio,
    adoptLivenessPort: liveness.adopt,
    studioClicked,
    studioDefName,
    swapStudio,
    syncForcedState,
    syncGhost,
    syncPage,
    syncReveal,
    syncTrack,
    syncTypedText,
    viewNow,
    visit,
    visitorAt,
    shareCursorAt,
    columnGridMeasured
  });

  /** The page's sizes for the column grid (#4514): kept only for the watch asked for last, and only as sizes. */
  function columnGridMeasured(p: Record<string, unknown>) {
    if (!gridAsked.current || p.watch !== gridWatch.current) return;
    const size = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100_000 ? v : null);
    const width = size(p.width);
    if (width === null || width === 0) return;
    setGridSizes({ width, content: size(p.content), margin: size(p.margin), columns: size(p.columns), gutter: size(p.gutter) });
  }

  /**
   * The page reported where the pointer is (#4645): told to the others in the live session as a place on the page the
   * canvas shows, and on the element there the editor names under it, when the others can be shown it; or, when the
   * pointer left the page, or the frame shows another place than the editor's, taken off their canvases.
   */
  function shareCursorAt(p: Record<string, unknown>) {
    const s = getState();
    const st = s.snapshot?.state;
    const place = cursorPlace(s);
    // Only from a page the editor knows the frame is on, with no other on its way: a move still reported from the page
    // being left is never shown on the next.
    const onPlace = frameAt.current !== null && !nav.current.request && marksOnFrame();
    if (p.gone === true && st && place !== null && onPlace) return cursorOffPage();
    if (!st || p.gone === true || place === null || !onPlace) return shareCursor(null);
    const share = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null);
    const page = p.page as { x?: unknown; y?: unknown } | null;
    const px = share(page?.x);
    const py = share(page?.y);
    // A report the page could not have made (no point on it, or no time it was made) is not passed on.
    if (px === null || py === null || typeof p.at !== 'number' || !Number.isFinite(p.at)) return;
    const t = p.target as { desc?: unknown; x?: unknown; y?: unknown } | null;
    const desc = t ? descOrNull(t.desc) : null;
    let ref: ElementRef | null = null;
    try {
      ref = desc ? sharedSelection(refFromDesc(st, desc), presenceOf(s).pageId) : null;
    } catch {
      ref = null;
    }
    const tx = share(t?.x);
    const ty = share(t?.y);
    // Where it is in the frame's window, for a remark opened beside it (#4646).
    const c = p.client as { x?: unknown; y?: unknown } | null;
    const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    shareCursor(
      { previewPath: place, page: { x: px, y: py }, target: ref && tx !== null && ty !== null ? { ref, x: tx, y: ty } : null },
      p.at,
      c && finite(c.x) && finite(c.y) ? { x: c.x, y: c.y } : null
    );
  }

  // A move of the pointer this window sees outside the frame is off the page, whose moves it never sees (#4645): the
  // others stop being shown this app's pointer, even when the page cannot tell it has gone (a frame of another process
  // may not hear it). Over the frame (the editor's own controls drawn on it, a drag) it is still on the page.
  // Taken off the others' canvases when the canvas leaves its place, and when it goes altogether.
  useEffect(() => {
    const unfollow = followCursorPlace();
    return () => {
      shareCursor(null);
      unfollow();
    };
  }, []);

  useEffect(() => {
    const off = (e: PointerEvent) => {
      // Over the canvas (not a panel), within the part of the frame's box its scroller shows.
      const f = frameRef.current?.getBoundingClientRect();
      const v = scrollRef.current?.getBoundingClientRect();
      const overCanvas = e.target instanceof Element && e.target.closest('.canvas') !== null;
      const inside = (r: DOMRect | undefined) =>
        !r || (e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom);
      if (f && overCanvas && inside(f) && inside(v)) return;
      cursorLeft(performance.timeOrigin + e.timeStamp);
    };
    window.addEventListener('pointermove', off, true);
    return () => window.removeEventListener('pointermove', off, true);
  }, []);

  /**
   * While a post is previewed, the address the frame is now on, for the toolbar and the Inspector to name (lib/posts
   * postShown): the post, or wherever a visitor's link went on to. Not while the editor's own request is on its way,
   * so the page being left is never named in the post's place.
   */
  function notePostPreviewAt(path: string) {
    const s = getState();
    if (s.postView === 'preview' && !nav.current.request && s.postPreviewAt !== path) setState({ postPreviewAt: path });
  }

  /**
   * The address the frame arrived at, as the toolbar and Pages name it while the site is previewed (#3102): one with no
   * page or entry of the editor's (a collection's index, a category's archive) is named for itself, since the page
   * under it is not what the frame shows; anywhere the editor has a view of is named by that view.
   */
  function noteSitePreviewAt(path: string) {
    const s = getState();
    const at = s.snapshot ? arrivedPreviewAt(s.snapshot.state, s, path) : null;
    if (s.sitePreviewAt !== at) setState({ sitePreviewAt: at });
  }

  function syncPage(path: string) {
    const st = getState().snapshot?.state;
    if (!st) return;
    noteSitePreviewAt(path);
    const s = getState();
    // While a collection's layout is open, another of its entries keeps it open on that entry; a page closes it.
    const to = viewAt(st, s.templateMode, path);
    // While a post is visited (visitAddress), an entry's page is that visit, not its collection's layout opened for
    // editing: the editor keeps the page it shows, and Back to writing returns the canvas there. An entry a visitor's
    // link went on to from an index visited (View index) is followed as any link is, so the editor names it (#3102).
    if (to && 'templateMode' in to && visitWanted !== null && (samePath(visitWanted, path) || s.postView === 'preview')) return;
    // Another entry of the same collection keeps what is selected in its layout; another collection's starts afresh.
    if (to && 'templateMode' in to)
      setState({
        templateMode: to.templateMode,
        definitionMode: null,
        ...(to.templateMode.collectionId === s.templateMode?.collectionId ? {} : { selection: null })
      });
    // A link followed in the preview: Pages shows the page it led to (pageReveal).
    else if (to && (to.pageId !== s.pageId || s.templateMode))
      setState({
        pageId: to.pageId,
        templateMode: null,
        selection: null,
        ...(s.snapshot ? { pageReveal: { opening: s.snapshot.workspaceKey, pageId: to.pageId } } : {})
      });
  }

  /** Where the keyboard is, for whether it comes back from the page (lib/clip-keys). */
  function keyboardAt(s: ReturnType<typeof getState>) {
    return { frameFocused: !!frameRef.current && document.activeElement === frameRef.current, mode: s.mode, inlineEdit: inlineEdit.active };
  }

  /** A click in the page is pointer input this window never sees: menus opened from it should not jump to
   *  an item, and a chip button that kept focus from an earlier keyboard visit should not keep its ring. */
  function pagePick() {
    notePointerInput();
    // Blur rather than move focus: the window's last input was a key, so a moved focus would draw a ring.
    // The editor's shortcuts (Delete, ⌘D) still act on the selection from the page body.
    const active = document.activeElement as HTMLElement | null;
    if (active?.closest('.ov-chip')) active.blur();
  }

  /** Hover previews what a click would select: the same resolution as a click, against the current
   *  selection. Nothing while previewing, editing text, reordering or with a menu open. */
  function resolveHover() {
    const s = getState();
    const st = s.snapshot?.state;
    const chain = hoverChain.current;
    const next = st && chain?.length && s.mode === 'edit' && !inlineEdit.active && !openMenus.count ? pick(chain, false, true) : null;
    if (!sameRef(next, getOverlay().hover)) setOverlay({ hover: next });
    // The same node of a component, now under the pointer in another of its placements.
    else if (next && hoverPlacement.current !== shownHover.current) syncTrack();
    shownHover.current = hoverPlacement.current;
    canvasHover.current = next;
  }

  // Pointer events inside the page never reach this window, so any move seen here (the pasteboard, the chip,
  // a panel) means the pointer has left the page and the page's hover ends. A hover a Layers row set stays.
  useEffect(() => {
    const leave = (e: PointerEvent) => {
      // Resting on the name of what is hovered, or on one of its Add buttons, keeps it hovered.
      if ((e.target as Element | null)?.closest?.('.ov-label.outside, .ov-add')) return;
      if (!hoverChain.current) return;
      heldHover.current = false;
      hoverChain.current = null;
      const was = getOverlay().hover;
      if (was && sameRef(was, canvasHover.current)) setOverlay({ hover: null });
      canvasHover.current = null;
    };
    window.addEventListener('pointermove', leave, true);
    return () => window.removeEventListener('pointermove', leave, true);
  }, []);

  /**
   * The pointer has left the hover's name or Add button. A hover kept while it rested there ends now: the page has
   * already said the pointer left it, and says nothing more if it comes back to the same element or to none, so the
   * hover would otherwise outlive the pointer, or lose its outline while the pointer is back on it. Back on the page, the
   * page reports what it is over again.
   */
  function leaveHoverChrome(e: React.PointerEvent) {
    // Straight onto another of them (two Add buttons of a short section): the hover is still being rested on.
    if (e.relatedTarget instanceof Element && e.relatedTarget.closest('.ov-label.outside, .ov-add')) return;
    overTag.current = false;
    if (!heldHover.current) return;
    heldHover.current = false;
    hoverChain.current = null;
    const was = getOverlay().hover;
    if (was && sameRef(was, canvasHover.current)) setOverlay({ hover: null });
    canvasHover.current = null;
  }

  /**
   * Whether the frame shows the place the others' marks are for (#768): the editor's page, not another the frame has
   * gone on to (a link followed in Preview, a page not found), whose boxes would put them on something else.
   */
  function marksOnFrame(): boolean {
    const at = presenceOf(getState()).previewPath;
    const shown = frameAt.current;
    // The page reports its path decoded (readablePath in the bridge), the editor's place is URL-encoded: both are read decoded.
    const plain = (path: string) => {
      const bare = path.split('?', 1)[0];
      try {
        return decodeURI(bare);
      } catch {
        return bare;
      }
    };
    return !at || !shown || samePath(plain(at), plain(shown));
  }

  function syncTrack() {
    const s = getState();
    const st = s.snapshot?.state;
    if (!st) return;
    // With timing marks on, the page times its measuring too (the `canvas` scenario).
    const part = shownStylePart(s);
    const sizing = s.selection ? handlesTarget(st, s.selection, chosenReach) : null;
    // The splits its code component declares between its parts (shared/part-variables.ts), whose parts are measured.
    const splits = s.selection && s.mode === 'edit' ? selectedSplits(st, s.selection) : null;
    const selected = descFor(s.selection);
    post('track', {
      selected,
      ...(part ? { part } : {}),
      // A size handle's drag on a list's item changes every item, unless that item alone is chosen: the page tries it so.
      ...(sizing?.everyItem ? { sizeEvery: true } : {}),
      // A code placement's part is measured for its handles only where it declares a size or spacing of its own (#4900).
      ...((sizing || splits) && selected?.part ? { handlesPart: true } : {}),
      ...(splits ? { handleParts: splitsMeasure(splits.handles) } : {}),
      hovered: descFor(getOverlay().hover, hoverPlacement.current),
      slots: trackedSlots(),
      // The part whose picture is framed first, so the page's limit on marks only ever leaves out a live one.
      marks: [
        ...(s.framedPart ? [{ key: framedKey(s.framedPart), desc: descFor(s.framedPart), point: null }] : []),
        ...trackedMarks(st, marksNow(s).marks),
        ...trackedCursors(st, cursorsNow(s)),
        // This app's own cursor chat (#4646), where `/` was pressed: placed as the others are shown it.
        ...trackedOwnChat(st, cursorChat()),
        // The comment pins shown (#4547), each on its element: after the others', whose room on the page they never take.
        ...trackedPins(s)
      ],
      // Whether the page reports the pointer, for the others in a live session to see (#4645).
      cursor: sharesCursor(s),
      // Comment pin mode (#4547): a click drops a pin instead of selecting.
      comment: commentModeOn(s),
      ...(perfOn ? { timed: true } : {})
    });
  }

  /** The empty slots of the selected placement whose Add buttons are drawn on their own boxes (#657), for the page to
   *  measure with the selection's outline. */
  function trackedSlots(): BridgeDesc[] {
    const s = getState();
    const st = s.snapshot?.state;
    const owner: OwnerRef | null = s.templateMode ? templateOwner(s.templateMode) : s.pageId ? { kind: 'page', id: s.pageId } : null;
    if (!st || !owner || !s.selection || s.definitionMode) return [];
    const sel = s.selection;
    return addPoints(st, owner, sel)
      .filter((p) => p.onSlot)
      .flatMap((p) => descFor({ ...sel, slot: p.slot }) ?? []);
  }

  // A click changes what the next click would select, even if the pointer has not moved.
  useEffect(() => {
    if (hoverChain.current) resolveHover();
  }, [selection && refKey(selection), mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // How long the page has been behind is counted from when the editor took the revision. A save that failed after its
  // revision was taken (its files had reached the preview) arrives as that revision with the failure, and sends the
  // page no revision: picks stop waiting for one, and the save indicator shows the failure. A save that failed before
  // its revision moved leaves the one still publishing to be waited for.
  const saveFailed = snapshot?.saveFailure ? JSON.stringify(snapshot.saveFailure) : null;
  const seenFailure = useRef<SeenFailure>({ revision: 0, failure: null });
  useEffect(() => {
    const now = { revision: snapshot?.revision ?? 0, failure: saveFailed };
    gate.current!.took(now.revision);
    if (failedWithRevision(seenFailure.current, now)) gate.current!.failed();
    seenFailure.current = now;
  }, [snapshot?.revision, saveFailed]);

  // With timing marks on: the first commit that draws the hovered element's outline where the page measured it for that
  // element, marked once the frame it is in is painted (the `canvas` scenario).
  function markHoverOutlined() {
    const timed = hoverTimed.current;
    if (!perfOn || !timed) return;
    const now = getOverlay().hover;
    if (!now || refKey(now) !== timed.key) return void (hoverTimed.current = null);
    const want = descFor(now, hoverPlacement.current);
    const got = rectsFor.current.hovered;
    if (
      !want ||
      !got ||
      got.ctx !== want.ctx ||
      got.node !== want.node ||
      (got.items || '') !== (want.items || '') ||
      (got.part || '') !== (want.part || '') ||
      got.slot !== want.slot
    )
      return;
    if (!wrapRef.current?.querySelector('.ov-hover')) return;
    hoverTimed.current = null;
    requestAnimationFrame(() => perfMark('canvas.hoverOutlined', { movedAt: timed.at }));
  }

  // Keep the bridge in sync with selection, hover and document revisions. Asked again when Site styles opens or closes,
  // or Edit and Preview change places, so the page reports afresh what the canvas can draw again (an insertion's
  // arrival cue waits for that, and the page sends no report that would only repeat the last).
  // And when the style reach chosen for a list's item changes, which a size handle's drag on it follows.
  const reachV = useSyncExternalStore(subscribeReach, reachVersion);
  useEffect(() => {
    if (ready) syncTrack();
  }, [ready, selection, snapshot?.revision, stylesOpen, mode, peerMarksKey, framed, stylePartShown, pinsTracked, pinsWhere, reachV]); // eslint-disable-line react-hooks/exhaustive-deps
  // Compare sizes outlines the selection on each size's page as this page names it (#5506, lib/compare-pick), through a
  // placement it was picked through while a component is edited everywhere.
  useEffect(() => {
    shareCompareSelection(descFor(selection));
  }, [selection, snapshot?.revision, definitionMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => shareCompareSelection(null), []);
  // The hover changes many times a second, and the canvas is not drawn again for it (#3885): CanvasChrome draws it, and
  // what else follows it follows it here, once the update that changed it is done.
  const readyNow = useRef(ready);
  readyNow.current = ready;
  const syncTrackNow = useRef(syncTrack);
  syncTrackNow.current = syncTrack;
  useEffect(() => {
    let live = true;
    let queued = false;
    const off = overlayView.subscribe((now, was) => {
      if (now.hover === was.hover) return;
      if ((now.hover && refKey(now.hover)) !== (was.hover && refKey(was.hover))) {
        // Escape hid the last one's name until the pointer moved to another element.
        setTagHidden(false);
        // Its name went away under the pointer, which fires no pointer leave.
        overTag.current = false;
      }
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (live && readyNow.current) syncTrackNow.current();
      });
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  // The others' pointers move many times a second (#4645): the page is asked to measure them again whenever one moves,
  // and told whether to report this app's own pointer, without the canvas being drawn again (PeerCursors draws them).
  useEffect(() => {
    // And this app's own cursor chat (#4646) as it opens and ends, never at its keystrokes.
    const keyOf = (s: ReturnType<typeof getState>) => {
      const cursors = cursorsNow(s);
      return `${sharesCursor(s)}|${cursorChat()?.seq ?? ''}|${cursors.length ? JSON.stringify(cursors.map((c) => [c.key, c.page])) : ''}`;
    };
    let was = keyOf(getState());
    let live = true;
    let queued = false;
    const changed = () => {
      const now = keyOf(getState());
      if (now === was) return;
      was = now;
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (live && readyNow.current) syncTrackNow.current();
      });
    };
    const off = useStore.subscribe(changed);
    const offChat = subscribeCursorChat(changed);
    return () => {
      live = false;
      off();
      offChat();
    };
  }, []);

  // A new selection is scrolled to once the frame shows its page (not one picked on the page: selectOnPage), and so
  // is one a Layers row asks to show again (showLayer). Asked from Layers, one taller than the page shows from its top. One made with a page change (a page
  // opened at its remembered place, a usage on another page) is scrolled to when the page says it has arrived
  // (`navigated`). The selection Edit makes again after Preview stays where the visitor left the page.
  const shownFor = useRef(showSelection);
  useEffect(() => {
    // Not while the page waits under the picture kept of it, which is of the page at its top (#1766): asked once it
    // has taken the picture's place.
    if (keptHolding) return;
    // A request is for the moment it is made: one the page could not take then never carries over to a later pick,
    // except to the page it is on its way to (a section picked from the command menu on another page, issue #902).
    const show = shownFor.current !== showSelection;
    shownFor.current = showSelection;
    const desc = ready && (showsStudio() || (view?.route && samePath(view.route, frameAt.current))) ? descFor(selection) : null;
    // A mode change can make the frame temporarily unready. Keep the unscrolled selection until there is a page to
    // receive it, otherwise the next ready effect scrolls the visitor's page back to the selected element.
    const quiet = desc ? takeUnscrolled(selection) : false;
    // Kept through the frame becoming ready on the page it is leaving; let go once delivered or another is selected.
    const key = selection ? refKey(selection) : null;
    if (show && !desc) showOnArrival.current = key;
    else if (desc || showOnArrival.current !== key) showOnArrival.current = null;
    // A page loaded again and taken back to where the author had it (#4511) stays there: only a Show asked for now moves it.
    // Asked of every selection, none included, so one made since ends what the arrival kept from it.
    const restored = arrivedRestored(scrollMemory.current, documentOf(session, viewNow()?.navigationId), key) && !show && !!desc;
    // A page-switch handoff already scrolled to this selection before revealing the frame: do not re-scroll on release.
    const alreadyScrolled = !show && !!key && arrivalScrolled.current?.session === session && arrivalScrolled.current?.key === key;
    if (arrivalScrolled.current && (alreadyScrolled || arrivalScrolled.current.key !== key)) arrivalScrolled.current = null;
    if (desc && (show || !quiet) && !restored && !alreadyScrolled) post('scrollTo', show ? { desc, show } : { desc });
  }, [ready, selection && refKey(selection), showSelection, keptHolding]); // eslint-disable-line react-hooks/exhaustive-deps

  // A selection moved from the keyboard (issue #902) is shown where it went. The page may still show it in its old
  // place, so one the page does not have yet is asked about the move's revision: the page waits for it, and the
  // author scrolling or clicking there meanwhile ends the wait. Asked once, and only while it is still selected.
  useEffect(() => {
    if (!showMoved) return;
    setState({ showMoved: null });
    if (!ready || getState().mode === 'preview' || getState().selection !== showMoved.ref) return;
    const desc = showsStudio() || (view?.route && samePath(view.route, frameAt.current)) ? descFor(showMoved.ref) : null;
    if (!desc) return;
    post('scrollTo', shownRevision.current >= showMoved.revision ? { desc } : { desc, revision: showMoved.revision });
  }, [showMoved]); // eslint-disable-line react-hooks/exhaustive-deps

  // What an Undo or Redo changed on the page shown is brought into view, unless the first of it that shows is in sight
  // already (#4060): the page waits for the step's revision, and leaves the selection where the author has it. Asked
  // once, of the page as the step left it, when the frame is ready there (a page still loading, or still on its way
  // from the page before, is asked once it arrives); one that has moved on since (another change, another page,
  // Preview, another pick) or waited too long is not asked.
  useEffect(() => {
    if (!showChange) return;
    const s = getState();
    const { picked } = showChange;
    const stale =
      s.mode !== 'edit' ||
      (s.selection ? refKey(s.selection) : null) !== (picked.selection ? refKey(picked.selection) : null) ||
      s.layerSet !== picked.layerSet ||
      s.slotTarget !== picked.slotTarget ||
      s.showSelection !== picked.showSelection ||
      s.snapshot?.workspaceKey !== showChange.workspaceKey ||
      s.snapshot.revision !== showChange.revision ||
      !pageInSight(s, showChange.pageId) ||
      componentPreviewShown(s) ||
      Date.now() - showChange.asked > HISTORY_CHANGE_MS;
    if (stale) return void setState({ showChange: null });
    if (!ready || !view?.route || !samePath(view.route, frameAt.current)) return;
    setState({ showChange: null });
    const descs = showChange.refs.map((ref) => descFor(ref)).filter((d): d is BridgeDesc => !!d);
    if (!descs.length) return;
    post('showChange', {
      descs,
      // With the selection as the editor has it: one the step let go of may reach the page just after this.
      selected: descFor(s.selection),
      // The step's own revision, which a page past it has moved on from; waited for only when the page is known not to
      // have it yet (a page just loaded shows the editor's revision before its bridge hears of any).
      revision: showChange.revision,
      wait: shownRevision.current < showChange.revision,
      asked: showChange.asked
    });
  }, [showChange, ready, frameReady]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * The list item open in the inspector, revealed on the page while it is edited (see lib/reveal): only while
   * editing, with the inspector in view. The page is told only when that changes.
   */
  function syncReveal() {
    const s = getState();
    const st = s.snapshot?.state;
    const r = s.revealedItem;
    const dm = s.definitionMode;
    const shown = !!st && !!r && s.mode === 'edit' && s.dockOpen && s.rightTab === 'inspect';
    const at = shown && !dm?.studio ? pageRefFor(r.ref) : null;
    const ctx = !shown
      ? undefined
      : dm?.studio
        ? (studioDesignCtx(st, dm.definitionId, r.ref) ?? undefined)
        : at
          ? designCtx(st, at)
          : undefined;
    const target = st && r && ctx ? revealTarget(st, r, ctx) : null;
    if (sameTarget(target, sentReveal.current)) return;
    sentReveal.current = target;
    post('reveal', { target });
  }
  useEffect(() => {
    if (ready) syncReveal();
  }, [ready, revealedItem, mode, inspectorShown, snapshot?.revision, view?.key, definitionMode]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Text being typed in the Inspector for a code placement, shown on the page under the same terms as a list item. */
  function syncTypedText() {
    const s = getState();
    const typed = s.typedText;
    const shown = !!typed && s.mode === 'edit' && s.dockOpen && s.rightTab === 'inspect';
    const desc = shown ? descFor(typed.ref) : null;
    const target = typed && desc ? typedTarget(typed, desc) : null;
    const key = JSON.stringify(target);
    if (key === sentTyped.current) return;
    sentTyped.current = key;
    post('typedText', { target });
  }
  useEffect(() => {
    if (ready) syncTypedText();
  }, [ready, typedText, mode, inspectorShown, snapshot?.revision, view?.key, definitionMode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (ready) post('mode', { mode: studioPending.current ? 'edit' : mode, canvas: true });
  }, [mode, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // The Inspector's jump through a rise (#5056): asked of the page once it has been told Preview, after the effect
  // above in the same render, so the page never hears it while still in Edit. One the editor has since let go of
  // (another jump, selection, mode, page or revision) is never asked.
  const [jumpAsked, setJumpAsked] = useState<ScrollMotionPreviewDetail | null>(null);
  useEffect(() => {
    const ask = (e: Event) => setJumpAsked((e as CustomEvent<ScrollMotionPreviewDetail>).detail ?? null);
    window.addEventListener(SCROLL_MOTION_PREVIEW_EVENT, ask);
    return () => window.removeEventListener(SCROLL_MOTION_PREVIEW_EVENT, ask);
  }, []);
  useEffect(() => {
    if (!jumpAsked) return;
    if (currentScrollMotionJump()?.id !== jumpAsked.id) {
      setJumpAsked(null);
      return;
    }
    // Not yet to a frame that holds no page of the preview's (one replacing it): it is asked once that page is ready.
    if (!ready || mode !== 'preview' || studioPending.current || !frameShowsOrigin(frameRef.current, origin)) return;
    const desc = descFor(getState().selection);
    if (desc) post('scrollMotionPreview', { id: jumpAsked.id, point: jumpAsked.point, desc });
    setJumpAsked(null);
  }, [jumpAsked, ready, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // The page draws the editor's own controls (the formatting toolbar) at the editor's size: it is told the zoom as it
  // changes, a window resized at Fit included.
  useEffect(() => {
    if (ready) post('chromeScale', { scale: zoom });
  }, [zoom, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * The hover, focus or pressed state the Inspector edits, shown on the selected element (or the part of it being
   * styled) so its changes can be seen without the pointer on the page: only while editing, with the inspector in
   * view. Anything else (Default, Preview, another selection, the inspector closed) clears it.
   */
  function syncForcedState() {
    const s = getState();
    const shown = !!s.styleState && s.mode === 'edit' && s.dockOpen && s.rightTab === 'inspect';
    const desc = shown ? descFor(s.selection) : null;
    post('forceState', desc ? { state: s.styleState, desc, part: s.styleStatePart } : { state: null });
  }
  useEffect(() => {
    if (ready) syncForcedState();
    // The selection itself, not its key: in Edit everywhere a click on the same node in another placement shows it there.
  }, [ready, mode, styleState, styleStatePart, inspectorShown, selection, snapshot?.revision, view?.key, definitionMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // The Inspector's Replay: the selection's entrance plays once in the page, wherever it is (#3500). The page plays it
  // only while that is still its selection; a frame that has not reported a page yet has nothing to play.
  useEffect(() => {
    const replay = (e: Event) => {
      const preset = (e as CustomEvent<ReplayEntranceDetail>).detail?.preset;
      const desc = ready ? descFor(getState().selection) : null;
      if (desc) post('replayEntrance', preset ? { desc, preset } : { desc });
    };
    window.addEventListener(REPLAY_ENTRANCE_EVENT, replay);
    return () => window.removeEventListener(REPLAY_ENTRANCE_EVENT, replay);
  }); // re-bound each render, as the frame's messages are, so it posts to the frame shown now

  // Each visit to Preview starts practising successful sends, with nothing said about earlier ones.
  useEffect(() => {
    setLastSend(null);
    setLiveRequest(null);
    setFormsView((v) => v + 1);
    if (mode === 'preview') setPractice('success');
  }, [mode]);
  useEffect(() => {
    if (ready) post('formPractice', { result: practice });
  }, [practice, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const liveTest = (form: PreviewForm) => {
    const requestId = `live-${Date.now()}`;
    setLiveRequest(requestId);
    setLastSend(null);
    // The address the author was shown: the page refuses the test if the form would now send anywhere else.
    post('formLiveTest', { id: form.id, target: form.destination, requestId });
  };

  // Entering Preview starts the visitor's journey where the frame is (or carries on with the last one, when the
  // author went back to editing, opened no other page and moved none). A page the editor is still opening is where
  // it starts, once the frame is there.
  // What Edit returns to, chosen again while previewing (Preview pressed with a layer picked), starts from where the
  // frame is then.
  const previewReturn = useStore((s) => s.previewReturn);
  useEffect(() => {
    if (getState().mode === 'preview' && previewReturn) previewFrom.current = frameAt.current !== null ? journeyRef.current.at : null;
  }, [previewReturn]);
  const modeBefore = useRef(mode);
  /** Previewing the site, rather than a component on its own in Component Studio, which has no visitor's journey. */
  const sitePreview = mode === 'preview' && !studioView;
  /** The page and the address the frame was last sent back from while editing (see backToShownPage). */
  const sentBack = useRef<string | null>(null);
  useEffect(() => {
    const left = modeBefore.current === 'preview' && mode === 'edit';
    modeBefore.current = mode;
    // Where a visitor's link went is named only while previewing; the next Preview starts on the editor's page.
    if (mode !== 'preview' && getState().sitePreviewAt !== null) setState({ sitePreviewAt: null });
    if (mode === 'preview') sentBack.current = null;
    // Back in Edit, the canvas shows the page the editor names, wherever Preview went (the blog index, a post): an
    // address visited there is not reopened, and the frame goes back unless it is on that page already (#868). Called
    // here rather than through showEditedPage, whose frameVisit is not set again until a later effect of this render.
    if (left) {
      clearWantedVisit();
      // In Component Studio what the visitor did (a tab chosen, a drawer opened) goes, in a new frame of the same
      // preview, so Edit shows what the preview bar says.
      // An inline edit Preview is still finishing keeps its frame, so what was typed is not lost with it.
      if (showsStudio()) {
        if (studioView && !inlineEdit.active) setSession(newSessionId());
      } else if (ready) openShownPage();
    }
    // Where the frame is when Preview is entered (or, while a page is still opening, the first entry it reports).
    previewFrom.current = sitePreview && frameAt.current !== null ? journeyRef.current.at : null;
    if (!sitePreview) return;
    setJourney(startJourney(journeyRef.current, siteNow(), frameAt.current !== null));
  }, [mode, sitePreview]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Back or Forward: the frame steps through its own history, so the site restores the page and its scroll. */
  function step(dir: 'back' | 'forward'): boolean {
    const key = getState().mode === 'preview' && !getState().definitionMode?.studio ? stepTarget(journeyRef.current, dir) : null;
    if (!key) return false;
    post('traverse', { key });
    return true;
  }
  useEffect(() => {
    setVisitorStep(step);
    return () => {
      setVisitorStep(null);
    };
  });
  // A style chosen in the Inspector, shown on the page before its save (lib/style-preview): only on the page being edited
  // in this canvas, never in Preview or Component Studio.
  useEffect(() => {
    setStylePreviewSink({
      show: (id, seq, pick, media, pointed) => {
        const s = getState();
        if (!ready || s.mode !== 'edit' || s.definitionMode) return false;
        const desc = descFor(pick.ref);
        if (!desc) return false;
        const { decls, base, times, important, cls, edge, rule } = pick;
        sendStyle({ id, seq, desc, decls, base, times, important, cls, edge, rule, media, ...(pointed ? { pointed: true } : {}) });
        return true;
      },
      handoff: (id, seq, revision) => sendStyle({ id, seq, handoff: revision }),
      clear: (id, seq) => sendStyle({ id, seq, clear: true })
    });
    return () => setStylePreviewSink(null);
  });
  // A site style changed in Site styles, shown on the page before its save (lib/token-preview): on the canvas in Edit,
  // never in Preview or Component Studio. Site-wide, so not tied to the page shown: it goes on the same port.
  useEffect(() => {
    setTokenPreviewSink({
      show: (id, seq, rules, pointed) => {
        const s = getState();
        if (!ready || s.mode !== 'edit' || s.definitionMode) return false;
        sendStyle({ tokens: true, id, seq, rules, ...(pointed ? { pointed: true } : {}) }, 'tokenPreview');
        return true;
      },
      handoff: (id, seq, revision) => sendStyle({ tokens: true, id, seq, handoff: revision }, 'tokenPreview'),
      clear: (id, seq) => sendStyle({ tokens: true, id, seq, clear: true }, 'tokenPreview')
    });
    return () => setTokenPreviewSink(null);
  });
  // An element inserted or duplicated, shown on the page before its save (lib/stand-ins, #4593): on the canvas in Edit,
  // never in Preview or Component Studio, nor while the AI works on the project (the save is refused then). It goes on
  // the same port, which reaches the page while a save keeps the main process busy.
  useEffect(() => {
    setStandInSink({
      show: (id, entries) => {
        const s = getState();
        if (!ready || s.mode !== 'edit' || s.definitionMode || s.snapshot?.aiBusy) return false;
        sendStyle({ standIn: true, id, entries }, 'standIn');
        return true;
      },
      handoff: (id, revision) => sendStyle({ standIn: true, id, handoff: revision }, 'standIn'),
      clear: (id) => sendStyle({ standIn: true, id, clear: true }, 'standIn')
    });
    return () => setStandInSink(null);
  });
  // An element deleted, taken off the page before its save (lib/delete-preview, #4506): on the canvas in Edit, never in
  // Preview or Component Studio, nor while the AI works on the project (the save is refused then). On the same port. A
  // design's element edited everywhere goes from every placement of the design on the page shown, nested ones too.
  useEffect(() => {
    setDeletionSink({
      addresses: (st, ref) => {
        const s = getState();
        const dm = s.definitionMode;
        if (!dm || !inDefinition(ref, dm.definitionId)) return deletionAddress(st, ref);
        if (dm.studio || !s.pageId) return [];
        return placementsShown(st, dm.definitionId, s.pageId).flatMap((pl) => deletionAddress(st, throughPlacement(ref, pl)));
      },
      show: (id, show) => {
        const s = getState();
        if (!ready || s.mode !== 'edit' || s.definitionMode?.studio || s.snapshot?.aiBusy) return false;
        sendStyle({ deletion: true, id, ...show }, 'deletePreview');
        return true;
      },
      handoff: (id, revision) => sendStyle({ deletion: true, id, handoff: revision }, 'deletePreview'),
      clear: (id) => sendStyle({ deletion: true, id, clear: true }, 'deletePreview')
    });
    return () => setDeletionSink(null);
  });
  // An option of a component's design pointed at or chosen in the Inspector, shown on the page before its save
  // (lib/variant-preview, #4595): on the canvas in Edit, never in Preview or Component Studio. Every copy of each element
  // that carries the option's axis, wherever it is found on the page shown.
  useEffect(() => {
    setVariantPreviewSink({
      show: (id, seq, show, hold) => {
        const s = getState();
        if (!ready || s.mode !== 'edit' || s.definitionMode) return false;
        const descs = show.refs.flatMap((r) => descFor(r) ?? []);
        if (!descs.length) return false;
        sendStyle({ variant: true, id, seq, prefix: show.prefix, cls: show.cls, descs, hold }, 'variantPreview');
        return true;
      },
      handoff: (id, seq, revision) => sendStyle({ variant: true, id, seq, handoff: revision }, 'variantPreview'),
      clear: (id, seq) => sendStyle({ variant: true, id, seq, clear: true }, 'variantPreview')
    });
    return () => setVariantPreviewSink(null);
  });
  // A new frame is told the options chosen whose saves it has yet to show once it can take them (its page told them as
  // its port opened, before the canvas took it as ready).
  useEffect(() => {
    if (ready) replayHolds(getState().snapshot);
  }, [ready]);
  useEffect(
    () => () => {
      stylePort.current?.close();
      stylePort.current = null;
    },
    []
  );
  /** A style or token preview's message, on the frame's own port when it has one (see openFramePort). */
  function sendStyle(
    payload: Record<string, unknown>,
    type: 'stylePreview' | 'tokenPreview' | 'standIn' | 'variantPreview' | 'deletePreview' = 'stylePreview'
  ) {
    // Stamped with the page the editor knows the frame to show, so a pick reaching a page it has since left shows nothing.
    const stamped = { ...payload, navigationId: viewNow()?.navigationId ?? '' };
    if (stylePort.current) stylePort.current.postMessage(stamped);
    else post(type, stamped);
  }
  useEffect(() => {
    setFrameVisit((path, fullReload = false) => {
      if (path === null) {
        if (ready) openShownPage();
        return ready;
      }
      if (!ready) return false;
      return visit(path, fullReload);
    });
    return () => {
      setFrameVisit(null);
    };
  });
  /** Ask the frame for an address that is no page of the editor's (see visitAddress). */
  function visit(path: string, fullReload = false): boolean {
    // Already there, with nothing asked for since.
    if (!nav.current.request && samePath(path, frameAt.current)) return true;
    // As a page the editor opens: "opening" until the frame says it is there, and a problem reported was about the
    // address it is leaving. The request is the editor's latest, so a page asked for after it (Back to writing)
    // overtakes it, and its late report is never followed. An error page it leaves is no longer where it is, for Compare
    // sizes (#5380), which shows such a page whether the canvas is ready or not.
    setState({ frameReady: false, ...leftError() });
    markTimedOut(false);
    setFrameError(null);
    setRetrying(false);
    if (document.activeElement === frameRef.current) canvasRef.current?.focus({ preventScroll: true });
    // An address the author goes to starts at its top (#4511).
    leaving(scrollMemory.current, path);
    const navId = askFrame(nav.current, viewKey(getState()) ?? '', path);
    frameAt.current = null;
    // Named once the frame is there (noteSitePreviewAt), not the address it is leaving.
    if (getState().sitePreviewAt !== null) setState({ sitePreviewAt: null });
    post('navigate', { path, navId, fullReload });
    // A route added during a preview update can render before SvelteKit's browser loaders catch up. If its frame
    // never reports that it opened, load the now-published route again instead of leaving Preview on an error page.
    const revision = getState().snapshot?.revision;
    if (revision !== undefined) recoverRoute(path, revision, session);
    // A post previewed is on its way: what the frame showed before is not named in its place (see notePostPreviewAt).
    if (getState().postView === 'preview' && getState().postPreviewAt !== null) setState({ postPreviewAt: null });
    return true;
  }

  /**
   * While editing, the frame shows the editor's page: one it reached on its own at `path` (a visitor's link or Back
   * followed just as Preview ended) is sent back, unless the editor has a request of its own on the way (#868).
   */
  function backToShownPage(path: string) {
    const s = getState();
    if (s.mode !== 'edit' || nav.current.request || showsStudio() || !s.snapshot) return;
    const shown = shownView(s.snapshot.state, s.pageId, s.templateMode);
    if (!shown?.route || samePath(shown.route, path)) return;
    // Once for each page and address until Preview is entered again: a page that sends itself on to `path` each time
    // it loads stays where it went rather than going back and forth.
    const from = `${shown.key}\n${path}`;
    if (sentBack.current === from) return;
    sentBack.current = from;
    frameAt.current = path;
    openShownPage();
  }

  /** Ask the frame for the page the editor shows, unless it is there already or already asked for. */
  function openShownPage() {
    // The frame shows a component on its own in Component Studio: it opens the page again when that ends.
    if (showsStudio()) return;
    // The editor's page is what the frame shows from now on, not an address visited before.
    clearWantedVisit();
    if (getState().sitePreviewAt !== null) setState({ sitePreviewAt: null });
    const s = getState();
    const shown = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
    if (!shown?.route) return;
    const request = nav.current.request;
    if (request && nav.current.asked === shown.key && samePath(shown.route, request.path)) return;
    // The page already went there itself (a link clicked while previewing, or a handoff frame that opened straight on
    // this route): leave it where it is and lock the Edit-mode route.
    if (samePath(shown.route, frameAt.current)) return void atFrame(nav.current, shown.key, shown.route);
    // A page the editor opens while previewing (a new address, a page picked) is where the visitor starts again; Edit
    // no longer returns to a selection on another page.
    if (getState().mode === 'preview') {
      previewFrom.current = null;
      if (getState().previewReturn && getState().previewReturn?.pageId !== shown.key) setState({ previewReturn: null });
    }
    // Until the page confirms the navigation, it is "opening", not ready. Focus in the leaving page moves to the
    // canvas, which stays. An error page it leaves is no longer where it is, for Compare sizes (#5380).
    setState({ frameReady: false, ...leftError() });
    // Any problem reported was about the page that is leaving.
    markTimedOut(false);
    setFrameError(null);
    setRetrying(false);
    if (document.activeElement === frameRef.current) canvasRef.current?.focus({ preventScroll: true });
    leaving(scrollMemory.current, shown.route);
    const navId = askFrame(nav.current, shown.key, shown.route);
    recoverySeq.current++;
    frameAt.current = null;
    // A newly published entry can be on disk before Vite serves its route. This applies to ordinary pages as well
    // as template pages: navigating during that gap can leave the canvas on Vite's error page.
    // Ask the preview to compile the route first. The request remains authoritative while the old page reports
    // its final state during the wait. A guest in a live session has no preview of its own to ask (#1529).
    const asked = nav.current;
    const remote = isRemoteShell(s);
    perfMark('canvas.pageAsked', { navId, path: shown.route });
    void api.project
      .previewRouteReady(shown.route, s.snapshot!.revision)
      .catch(() => false)
      .then((canServe) => {
        // Another page asked for meanwhile, or another frame since: a late answer sends neither frame back here.
        if (nav.current !== asked || asked.request?.id !== navId) return;
        let openingSession = session;
        if (sendsFrame(canServe, remote)) {
          const now = getState();
          if (
            canHandoffPage({
              url: urlNow.current,
              shown: shownNow.current,
              opening: now.snapshot?.workspaceKey ?? null,
              previewing: now.mode === 'preview',
              studio: showsStudio() || !!now.definitionMode?.studio,
              expired: handoffExpiredRef.current,
              ended: endedFrame.current
            })
          ) {
            openingSession = handoffFrame(shown.route!);
          } else {
            post('navigate', { path: shown.route, navId, fullReload: true });
          }
        }
        perfMark('canvas.pageNavigate', { navId, path: shown.route, canServe, sends: sendsFrame(canServe, remote) });
        recoverRoute(shown.route!, s.snapshot!.revision, openingSession);
      });
  }
  // Navigate when the current page changes. A frame that has just become ready while a post is visited (the preview
  // restarted) stays on the post its 'ready' report asked for again.
  const shownBefore = useRef<string | null>(null);
  useEffect(() => {
    const key = `${view?.key}\n${view?.route}`;
    const first = shownBefore.current === null;
    const moved = shownBefore.current !== key;
    shownBefore.current = key;
    // Another page chosen is what the frame shows from now on, even before it is ready.
    if (moved && !first) clearWantedVisit();
    // Switching again while a previous handoff is still loading starts the new page immediately without waiting for
    // the superseded hidden frame to finish.
    if (view?.route && !showsStudio() && ((ready && (moved || !visitWanted)) || (moved && !first && !!leavingFrame && !!url)))
      openShownPage();
  }, [view?.key, view?.route, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  // The page shown ready to edit, however it arrived (loaded in full, or in place): where switching pages is timed to
  // (scripts/perf: pageSwitch).
  useEffect(() => {
    if (perfOn && frameReady) perfMark('canvas.pageReady', { path: frameAt.current, mode: getState().mode, studio: showsStudio() });
  }, [frameReady]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * What a pick in the page selects. Normally the selection steps in one level per click (see
   * selectionFromChain). While a component is edited everywhere it is the component's own node under the
   * pointer, any node of the design, and a pick outside the component selects nothing (the overview), so the
   * canvas, chip and inspector never describe a different section under the "everywhere" band.
   */
  function pick(chain: BridgeDesc[], deep: boolean, hovering = false): ElementRef | null {
    const s = getState();
    const st = s.snapshot?.state;
    if (!st || !chain.length) return null;
    const dm = s.definitionMode;
    if (!dm) return selectionFromChain(st, chain, s.selection, deep);
    // In Component Studio the component is not placed anywhere on screen: its own nodes are picked directly.
    if (dm.studio) return studioPick(st, dm.definitionId, chain);
    const hit = definitionPick(st, dm.definitionId, chain);
    if (hovering) hoverPlacement.current = hit?.placement ?? null;
    else if (hit) placementRef.current = hit.placement;
    return hit?.ref ?? null;
  }

  /** The element the page shows for a reference: a component's own node is shown through one of its
   *  placements (the one it was picked through, else the first on this page); null when there is none. */
  function descFor(ref: ElementRef | null, via: ElementRef | null = null): BridgeDesc | null {
    const dm = getState().definitionMode;
    const st = getState().snapshot?.state;
    if (dm?.studio) return st ? studioDescOf(st, dm.definitionId, ref) : null;
    // A new element selected as the page shows its stand-in, before the project has it: found as its stand-in is (a
    // placement's copy by its design's root), lib/stand-ins.
    const planned = earlyDesc(ref);
    if (planned && ref && st && !refExists(st, ref)) return planned;
    const at = pageRefFor(ref, via);
    return st && at ? descOf(st, at) : null;
  }

  /** In Component Studio, the element of a pick's chain that a reference of the design names, as the preview names it. */
  function studioClicked(chain: BridgeDesc[], ref: ElementRef): BridgeDesc | null {
    const want = descFor({ ...ref, itemPath: [] });
    return want ? (chain.find((d) => d.ctx === want.ctx && d.node === want.node) ?? null) : null;
  }

  /** Where a reference shows on the page: itself, or while editing everywhere, through a placement there. */
  function pageRefFor(ref: ElementRef | null, via: ElementRef | null = null): ElementRef | null {
    const s = getState();
    const st = s.snapshot?.state;
    if (!ref || !st) return null;
    const dm = s.definitionMode;
    if (!dm || !inDefinition(ref, dm.definitionId)) return ref;
    // A remembered placement counts only while it is on the page the canvas shows.
    const placement =
      [via, placementRef.current].find(shownPlacement) ?? (s.pageId ? placementsOn(st, dm.definitionId, s.pageId)[0] : undefined);
    return placement ? throughPlacement(ref, placement) : null;
  }

  /**
   * Whether `pl` is a placement of the component edited everywhere on the page the canvas shows: in the page's own
   * tree, or in the shared header or footer the page shows.
   */
  function shownPlacement(pl: ElementRef | null | undefined): pl is ElementRef {
    const s = getState();
    const st = s.snapshot?.state;
    const dm = s.definitionMode;
    const page = st && s.pageId ? st.pages[s.pageId] : undefined;
    if (
      !pl ||
      !st ||
      !dm ||
      !page ||
      (pl.owner.kind === 'page'
        ? pl.owner.id !== page.id
        : pl.owner.kind !== 'shell' || !isShellPart(pl.owner.id) || !showsPart(page, pl.owner.id))
    )
      return false;
    const n = resolveRef(st, pl).node;
    return n?.kind === 'instance' && n.definitionId === dm.definitionId;
  }

  // The component being edited went away (its copy was undone): editing it everywhere ends. A snapshot that takes it
  // away ends the mode itself (keepViewValid); this covers a mode entered for a component that had already gone.
  useEffect(() => {
    if (definitionMode && state && !state.components[definitionMode.definitionId])
      setState({ definitionMode: null, pageId: definitionMode.returnPageId, selection: null });
  }, [definitionMode, state]);
  // Editing everywhere a component the page no longer places (its last placement there removed or undone): Component
  // Studio shows it on its own, so the canvas still has it to edit. Not while previewing, where a visitor's link moves
  // the page on: back in Edit, it is shown there.
  useEffect(() => {
    const s = getState();
    // A request the AI is still working on can take a placement away and put it back (stopped, it is rolled back): the
    // view follows the project once it settles.
    if (state && s.mode === 'edit' && !s.snapshot?.aiBusy && needsStudio(state, s.definitionMode, s.pageId))
      setState({ definitionMode: { ...s.definitionMode!, studio: NEW_STUDIO } });
  }, [definitionMode, state, pageId, mode, snapshot?.aiBusy]);
  // A new component being edited starts without a remembered placement (declared first: it runs before the
  // effect below, which may set one).
  useEffect(() => {
    placementRef.current = null;
    hoverPlacement.current = null;
  }, [definitionMode?.definitionId]);
  // While editing everywhere, a selection made through a placement (entering the mode, the page's own
  // commands) becomes the component's own node, so Layers, the inspector and edits all name the design.
  useEffect(() => {
    const st = state;
    if (!definitionMode || !selection || !st || inDefinition(selection, definitionMode.definitionId)) return;
    const hit = toDefinitionRef(st, definitionMode.definitionId, selection);
    if (hit) placementRef.current = hit.placement;
    setState({ selection: hit?.ref ?? null });
  }, [definitionMode?.definitionId, selection && refKey(selection)]); // eslint-disable-line react-hooks/exhaustive-deps

  /** See openCanvasContextMenu. */
  function openContextMenu(x: number, y: number, ref: ElementRef | null, trigger?: HTMLElement, focusLast?: boolean) {
    const open = (axis: MoveAxis) =>
      openCanvasContextMenu(
        {
          state,
          mode,
          devMode,
          definitionMode,
          menu,
          wrapRef,
          canvasRef,
          startTextEditFromChrome,
          canEditTextFromChrome,
          announcedMove,
          moveAxis: axis
        },
        x,
        y,
        ref,
        trigger,
        focusLast
      );
    // A menu on an element other than the selection (a right-click that selects it) names its moves by measuring its own
    // siblings first, not by the last selection's.
    const asked = ++menuAsked.current;
    if (!ref || (selection && sameRef(ref, selection) && siblingAxis?.key === axisKey)) open(moveAxisNow);
    else {
      const page = getState().pageId;
      const requests: string[] = [];
      void measureAxisFor(ref, requests).then((axis) => {
        for (const id of requests) measureWaiters.current.delete(id);
        // Another menu asked for meanwhile is the one that opens.
        const now = getState();
        if (menuAsked.current === asked && now.pageId === page && now.snapshot && refExists(now.snapshot.state, ref))
          open(axis ?? 'vertical');
      });
    }
  }

  /** Which way the siblings of `ref` sit on the page at the size being previewed; null when it has none to move among. */
  async function measureAxisFor(ref: ElementRef, requests: string[]): Promise<MoveAxis | null> {
    const opening = getState().snapshot?.workspaceKey;
    if (!opening) return null;
    // Wait for the preview of this project, letting a close or a different opening end the measurement.
    for (let i = 0; i < 6; i++) {
      const snap = getState().snapshot;
      if (snap?.workspaceKey !== opening || shownRevision.current >= snap.revision) break;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    const snap = getState().snapshot;
    if (snap?.workspaceKey !== opening) return null;
    const t = structuralTarget(ref, { state: snap.state });
    const tree = t ? treeFor(snap.state, t.owner) : null;
    const info = tree && t ? findParent(tree, t.nodeId) : null;
    if (!t || !info || info.list.length < 2) return null;
    const itemPath = ref.itemPath;
    const descs = info.list.map(
      (id) =>
        descFor({ owner: t.owner, instancePath: [], nodeId: id, ...(itemPath?.length ? { itemPath } : {}) }) ?? {
          ctx: '',
          node: '',
          items: ''
        }
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const measured = await Promise.race([
        measureDescs(descs, requests),
        new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), 1500)))
      ]);
      return measured ? moveAxis(measured, info.index) : 'vertical';
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The part of the page the canvas shows now, in screen pixels (`view`) and from the frame's top left corner (`clip`),
   * and the canvas's own scrolling area (`scroller`), less its scrollbars. Null without a frame.
   */
  const shownFrame = () => {
    const wrap = wrapRef.current?.getBoundingClientRect();
    const el = scrollRef.current;
    if (!wrap || !el) return null;
    const r = el.getBoundingClientRect();
    const scroller = {
      left: r.left + el.clientLeft,
      top: r.top + el.clientTop,
      right: r.left + el.clientLeft + el.clientWidth,
      bottom: r.top + el.clientTop + el.clientHeight
    };
    const view = {
      left: Math.max(wrap.left, scroller.left),
      top: Math.max(wrap.top, scroller.top),
      right: Math.min(wrap.right, scroller.right),
      bottom: Math.min(wrap.bottom, scroller.bottom)
    };
    return {
      wrap,
      scroller,
      view,
      clip: { left: view.left - wrap.left, top: view.top - wrap.top, right: view.right - wrap.left, bottom: view.bottom - wrap.top }
    };
  };

  /**
   * A move dropped on the canvas the page may still show as the bridge's copy (commitCanvasMove): `until` is the
   * revision its save made (Infinity until the save answers), `at` when it was dropped. The grip starts no other drag
   * until the page shows that revision, or MOVE_SHOW_MS has passed: a second move shown meanwhile takes the first
   * one's copy off the page and would be placed among the elements where the page still has them.
   */
  const movePending = useRef<{ until: number; at: number } | null>(null);
  const moveShowing = () => {
    const p = movePending.current;
    return !!p && shownRevision.current < p.until && Date.now() - p.at < MOVE_SHOW_MS;
  };
  /**
   * Save a move dropped on the canvas (#4507), shown on the page in its new place at once: the page shows a copy of the
   * element where it lands (src/runtime/bridge/move-preview.js) until it renders the saved change itself, and puts the
   * element back where it was if the save is refused. `itemPath` is the copy of a repeated list the drag was in.
   * Answers as commitOps does.
   */
  async function commitCanvasMove(op: NodeMove, label: string, revision: number, itemPath?: string[]) {
    const st = getState().snapshot?.state;
    const tree = st && treeFor(st, op.owner);
    const lists = st && tree ? moveLists(st, tree, op) : null;
    const desc = (nodeId: string, slot?: string) =>
      descFor({
        owner: op.owner,
        instancePath: [],
        nodeId,
        ...(slot !== undefined ? { slot } : {}),
        ...(itemPath?.length ? { itemPath } : {})
      });
    // Never shown when the save is refused before it is sent (the AI is working on the project).
    const show = lists && !getState().snapshot?.aiBusy ? moveShow(lists, op.nodeId, desc) : null;
    const pending = { until: Infinity, at: Date.now() };
    movePending.current = pending;
    let r: Awaited<ReturnType<typeof commitOps>> = null;
    try {
      r = await saveShown(post, show, () => commitOps([op], label, undefined, revision));
      return r;
    } finally {
      if (movePending.current === pending) movePending.current = show && r?.ok ? { ...pending, until: r.revision } : null;
    }
  }

  /** See startSiblingReorder. */
  function startReorder(e: React.PointerEvent): Promise<void> {
    return startSiblingReorder(
      {
        canvasRef,
        insertPoint,
        measureWaiters,
        setDragging,
        setReorder,
        pageBehind,
        post,
        descFor,
        shownFrame,
        currentZoom,
        announcedMove,
        commitMove: commitCanvasMove
      },
      e
    );
  }

  /** The chip's grip: the selection moves anywhere on the page a drop can take it, or else among its siblings. */
  const onGrip = (e: React.PointerEvent) => {
    if (moveShowing()) return;
    const started = startMoveDrag(e);
    if (started === 'unsupported') void startReorder(e);
  };

  /**
   * Drag the selected element by its chip's grip to another place on the page (#658): among its siblings, or into any
   * container, grid column or component slot on the page that takes it (see moveDestination), measured and shown as a
   * drag from Insert is (see startCanvasDrop). A place the project would refuse (a slot's contract, a place inside
   * itself, a link inside a card that is a link) says why while the pointer is on it, and on release. The release
   * moves it there as one node.move, planned on the project as the drag found it; let go where it was picked up, on its
   * own place, or off the page, nothing changes, and Escape (or another selection) cancels. 'unsupported' when the
   * selection is not one this drag moves (a component's own design, one of a repeated list's items, content the page's
   * lists don't hold), for the grip to keep it among its siblings; 'blocked' when nothing can move now.
   */
  function startMoveDrag(e: React.PointerEvent): 'started' | 'blocked' | 'unsupported' {
    const s = getState();
    const snap = s.snapshot;
    if (
      !snap ||
      snap.readOnly ||
      snap.aiBusy ||
      s.mode !== 'edit' ||
      !s.frameReady ||
      dragging ||
      insertDrag.current ||
      assetDrag.current ||
      resizeDrag.current
    )
      return 'blocked';
    const t = structuralTarget(s.selection);
    if (!t || !s.selection || s.definitionMode || !s.pageId || s.selection.itemPath?.length || s.selection.instancePath.length)
      return 'unsupported';
    // Locked (#2404), inside a locked layer or holding one: it stays where it is.
    if (structuralLockWhy(snap.state, t)) return 'blocked';
    const owner: OwnerRef = s.templateMode ? templateOwner(s.templateMode) : { kind: 'page', id: s.pageId };
    if (t.owner.kind !== owner.kind || t.owner.id !== owner.id) return 'unsupported';
    const st = snap.state;
    const dest = moveDestination(st, owner, t.nodeId);
    if (!dest) return 'unsupported';
    const source = refKey(s.selection);
    e.preventDefault();
    // Keys reach this window, not the page, while dragging: Escape cancels.
    canvasRef.current?.focus({ preventScroll: true });
    const name = chromeLabel(st, t);
    const label = editLabel(st, 'Move', t);
    const from = { x: e.clientX, y: e.clientY };
    // Let go where it was picked up (the grip can sit over another place on the page): nothing moves.
    const still = (point: { x: number; y: number }) => Math.hypot(point.x - from.x, point.y - from.y) < 4;
    startCanvasDrop<{ op: NonNullable<MoveAim['op']>; where: Where }>(
      {
        owner,
        name,
        moving: true,
        source,
        still,
        specs: dest.specs,
        lists: dest.lists,
        surfaces: dest.surfaces,
        idle: () => `Moving ${name}`,
        aim: (lists, x, y, z, point) => {
          if (still(point)) return null;
          const a = dest.aim(lists, x, y, z);
          return (
            a && {
              at: a.op && { op: a.op, where: a.where },
              refused: a.refused,
              line: a.line,
              outline: a.outline,
              label: a.refused ? `Can’t move ${name} here` : a.where ? `${name} ${whereText(a.where)}` : null
            }
          );
        },
        drop: ({ op, where }) =>
          void (async () => {
            // Planned on the project as the drag found it, for what was selected then: a project that has moved on since,
            // or another selection, takes none of it.
            const now = getState();
            if (now.snapshot?.workspaceKey !== snap.workspaceKey || !now.selection || refKey(now.selection) !== source) return;
            const r = await commitCanvasMove(op, label, snap.revision);
            if (r && where) setAnnouncement(`${name} moved ${whereText(where)}.`);
          })(),
        refuse: (why) => toast(`${name} wasn’t moved: ${why}`, 'info'),
        unanswered: () => toast(`The page didn’t answer, so ${name} can’t be dragged now. Move it in Layers instead.`, 'info')
      },
      { x: e.clientX, y: e.clientY, pointerId: e.pointerId }
    );
    return 'started';
  }

  /** Each site style's size as padding on the box `desc` finds (null where it has none), a percentage taken of the
   *  page, the box's width or height, or its container (`basis`); null when the page doesn't answer. */
  const measureSpace = (vars: string[], desc: BridgeDesc, basis: 'page' | 'box' | 'boxHeight' | 'parent' = 'page') =>
    new Promise<Array<number | null> | null>((resolve) => {
      const requestId = Math.random().toString(36).slice(2);
      measureWaiters.current.set(requestId, (raw) => resolve(spaceSizes(raw, vars.length)));
      post('measureSpace', { requestId, vars, desc, basis });
      setTimeout(() => {
        measureWaiters.current.delete(requestId);
        resolve(null);
      }, 1500);
    });

  /**
   * Measure what the page shows for `descs`, in batches it answers (it reads at most 200 at a time); one it can't show
   * measures as nothing. Each batch's request goes in `requests`, for a drag that ends meanwhile to drop: its answer
   * then never comes.
   */
  function measureDescs(descs: BridgeDesc[], requests: string[]): Promise<Array<Measured | null>> {
    const out: Array<Measured | null> = descs.map(() => null);
    const starts: number[] = [];
    for (let i = 0; i < descs.length; i += 200) starts.push(i);
    return Promise.all(
      starts.map(
        (from) =>
          new Promise<void>((resolve) => {
            const batch = descs.slice(from, from + 200);
            const requestId = Math.random().toString(36).slice(2);
            requests.push(requestId);
            measureWaiters.current.set(requestId, (raw) => {
              measureWaiters.current.delete(requestId);
              const rects = measuredRects(raw, batch.length);
              batch.forEach((_, i) => (out[from + i] = rects?.[i] ?? null));
              resolve();
            });
            post('measure', {
              requestId,
              descs: batch.map((d) => ({ ctx: d.ctx, node: d.node, items: d.items, ...(d.slot !== undefined ? { slot: d.slot } : {}) }))
            });
          })
      )
    ).then(() => out);
  }
  /**
   * Previous (-1) or Next (1) item from the selection chip: the same part in the nearest item that way the page shows
   * it in, measured when asked, so a part a rule hides in some items (a button whose link is left empty) is never
   * selected where it has no outline. A way with no item showing it is then marked as one there is nothing to step
   * to. A page that doesn't answer leaves the plain neighbour. Presses take turns, each from where the last one went,
   * so a held key steps once per press. Only the selection changes; the new position is announced.
   */
  /** Presses waiting their turn, and what the next one steps from: where the press that started them was, then where
   *  each step went. Another selection meanwhile (a click, an Undo) drops the rest. */
  const stepping = useRef({ chain: Promise.resolve(), waiting: 0, from: '' });
  const onStep = (dir: -1 | 1) => {
    const q = stepping.current;
    if (!q.waiting) q.from = stepKey(getState());
    q.waiting++;
    q.chain = q.chain
      .then(() => stepItemSelection(dir))
      .catch(() => {})
      .finally(() => q.waiting--);
  };
  async function stepItemSelection(dir: -1 | 1) {
    const q = stepping.current;
    const s = getState();
    const st = s.snapshot?.state;
    const from = s.selection;
    const asked = stepKey(s);
    if (asked !== q.from) return;
    const info = st && from ? itemStep(st, from, s.templateMode ?? undefined) : null;
    if (!st || !from || !info || !stepItem(info.parts, info.n, dir)) return;
    // A page still showing an older version of the project tells nothing, and one that catches up while it answers may
    // have answered part of it from the older one.
    const current = shownRevision.current >= (s.snapshot?.revision ?? 0);
    const requests: string[] = [];
    const descs = info.parts.map((p) => (p && descFor(p)) ?? { ctx: '', node: '', items: '' });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let measured: Array<Measured | null> | null;
    try {
      measured = await Promise.race([
        measureDescs(descs, requests),
        new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), 1500)))
      ]);
    } finally {
      clearTimeout(timer);
      for (const id of requests) measureWaiters.current.delete(id);
    }
    // A step answered after the selection, the project or what the page shows moved on (another click, an Undo, another
    // entry for a layout) is dropped.
    const now = getState();
    if (stepKey(now) !== asked) return;
    if (!current) measured = null;
    const to = stepItem(
      info.parts,
      info.n,
      dir,
      measured?.map((m) => !!m)
    );
    if (!to) {
      if (measured)
        setStepBlocked((b) => ({
          key: asked,
          prev: dir === -1 || (b?.key === asked && b.prev),
          next: dir === 1 || (b?.key === asked && b.next)
        }));
      return;
    }
    setState({ selection: to });
    q.from = stepKey(getState());
    const at = itemStep(st, to, s.templateMode ?? undefined);
    if (at) setAnnouncement(`${refLabel(st, to)}, ${at.n} of ${at.count}.`);
  }
  /** The elements the page shows for nodes of `owner`'s own tree (a drop's lists), and for a placement's empty slot (a
   *  slot key, see insert-drop) its placeholder; one that shows none named so. */
  const listDescs = (owner: OwnerRef, ids: string[]): BridgeDesc[] =>
    ids.map((id) => {
      const slot = slotOfKey(id);
      return (
        descFor(slot ? { owner, instancePath: [], nodeId: slot.parentId, slot: slot.slot } : { owner, instancePath: [], nodeId: id }) ?? {
          ctx: '',
          node: '',
          items: ''
        }
      );
    });

  /**
   * Drag a new section or element from Insert onto the page. The lists on the page that can take it are measured (and
   * measured again when the page shows a newer version or scrolls under the wheel); the pointer then picks a list and a
   * gap in it (lib/insert-drop), shown by a line and the outline of the container, and the release inserts it there as
   * one change, planned on the project as the drag found it. A place the project would refuse, or that no position
   * reaches, is shown as refused and says why on release. Escape, leaving the window, or releasing off the page
   * cancels. Only the pointer that started it moves or drops it. Returns false when the canvas can't take a drag now.
   */
  function startInsertDrag(drag: InsertDrag, start: { x: number; y: number; pointerId: number }): boolean {
    const s = getState();
    const snap = s.snapshot;
    if (
      !snap ||
      snap.readOnly ||
      s.mode !== 'edit' ||
      s.definitionMode ||
      !s.pageId ||
      !getState().frameReady ||
      dragging ||
      insertDrag.current ||
      assetDrag.current ||
      resizeDrag.current
    )
      return false;
    const st = snap.state;
    const owner: OwnerRef = s.templateMode ? templateOwner(s.templateMode) : { kind: 'page', id: s.pageId };
    const role = insertRole(st, drag.spec);
    const own = incomingOrder(st, drag.spec);
    const dest = insertDestination(st, owner, role, own, (at) => insertOps(at, drag.spec, role));
    if (!dest.specs.length) return false;
    startCanvasDrop<InsertAt>(
      {
        owner,
        name: drag.name,
        specs: dest.specs,
        lists: dest.lists,
        surfaces: dest.surfaces,
        // Over Layers' tree, the tree names the place, checked by the same rules (#4655).
        tree: { name: drag.name, place: dest.place, own },
        idle: (over) => (over ? `Placing ${drag.name}` : `Drag ${drag.name} onto the page or into Layers`),
        aim: (lists, x, y, z) => {
          const t = dest.aim(lists, x, y, z);
          return (
            t && {
              at: t.at,
              refused: t.refused,
              line: t.line,
              outline: t.outline,
              label: t.refused ? `Can’t place ${drag.name} here` : t.where ? `${drag.name} ${whereText(t.where)}` : null
            }
          );
        },
        // Planned on the project as the drag found it (see insertHere).
        drop: (at) => void insertHere(drag.spec, drag.name, role, at, snap, drag.tile),
        refuse: (why) => toast(`${drag.name} wasn’t added: ${why}`, 'info'),
        unanswered: () =>
          toast(
            `The page didn’t answer, so ${drag.name} can’t be dragged onto it now. Drop it in Layers, or click its tile to add it instead.`,
            'info'
          )
      },
      start
    );
    return true;
  }

  /**
   * A drag of something onto the page (see startInsertDrag, startMoveDrag). The lists on the page that can take it are
   * measured (and measured again when the page shows a newer version or scrolls under the wheel); the pointer then picks
   * a list and a gap in it, shown by a line and the outline of the container, and the release drops it there. A place
   * that is refused says why on release. Escape, leaving the window, or releasing off the page cancels. Only the pointer
   * that started it moves or drops it. `aim`'s label is null where the idle one says enough.
   */
  function startCanvasDrop<A>(
    d: {
      owner: OwnerRef;
      name: string;
      moving?: boolean;
      /** The selection it moves (see refKey): another selection meanwhile cancels it. */
      source?: string;
      /** Let go at this point, nothing is dropped, whether or not the page has been measured. */
      still?: (point: { x: number; y: number }) => boolean;
      specs: ListSpec[];
      lists: (measured: Map<string, Measured | null>) => DropList[];
      surfaces: (lists: DropList[]) => SlotSurface[];
      idle: (over: boolean) => string;
      aim: (
        lists: DropList[],
        x: number,
        y: number,
        scale: number,
        point: { x: number; y: number }
      ) => { at: A | null; refused: string | null; line: Rect | null; outline: Rect | null; label: string | null } | null;
      drop: (at: A) => void;
      refuse: (why: string) => void;
      unanswered: () => void;
      /** Off the page, Layers' tree can take it too (#4655): only a drag of something new, whose place is an InsertAt.
       *  `place` checks a place the tree names, as `aim` does one on the page. */
      tree?: { name: string; place: (at: InsertAt) => PlaceCheck; own: number | null };
    },
    start: { x: number; y: number; pointerId: number }
  ) {
    const { owner, specs } = d;
    let lists: DropList[] | null = null;
    // The empty slots it can go into, drawn while it runs at the size a drop finds them (#652).
    let surfaces: SlotSurface[] = [];
    let point = { x: start.x, y: start.y };
    let done = false;
    /** The page never answered its measure: only Layers' tree still takes the drag (#4655), the page no longer does. */
    let pageGone = false;
    // Released while the page was still being measured: the drop waits for the measure, at the release point.
    let released = false;
    // Where a release would put it now: the place, or why it can't go there, and whether the pointer is on the page, or
    // on a row of Layers' tree (`tree`), which then names the place.
    let aim: { at: A | null; refused: string | null; over: boolean; tree?: boolean } = { at: null, refused: null, over: false };
    const tree = d.tree && {
      name: d.tree.name,
      owner,
      place: d.tree.place,
      own: d.tree.own,
      // A branch opened, or the tree scrolled, under a pointer held still: aimed again where it is.
      refresh: () => {
        if (!done && !released) show();
      }
    };
    /** What the canvas last drew for the drag: it renders again only when that changes, never for the pointer alone. */
    let drawn = '';
    const show = () => {
      perfCount('canvas.dropShows');
      const wrap = wrapRef.current?.getBoundingClientRect();
      const view = canvasRef.current?.querySelector('.canvas-scroll')?.getBoundingClientRect();
      const inBox = (b: DOMRect | undefined) => !!b && point.x >= b.left && point.x <= b.right && point.y >= b.top && point.y <= b.bottom;
      const onPage = inBox(wrap) && inBox(view);
      const over = !pageGone && onPage;
      aim = { at: null, refused: null, over };
      let line: Rect | null = null;
      let outline: Rect | null = null;
      let label = d.idle(over);
      // Off the page, a row of Layers' tree under the pointer names the place; anywhere else, it lets go of its rows.
      const inTree = !over && tree ? (insertTreeTarget()?.aim(point, tree) ?? null) : null;
      if (tree && !inTree) insertTreeTarget()?.clear();
      if (inTree) {
        // Only an insert drag has a tree (see `tree` above), and its place is an InsertAt.
        aim = { at: inTree.at as A | null, refused: inTree.refused, over: false, tree: true };
        label = inTree.label;
      } else if (pageGone && onPage) {
        // The page no longer answers for this drag: refused there, and said where it can go instead.
        label = `The page isn’t answering, so ${d.name} can’t go there now. Drop it in Layers instead.`;
        aim = { at: null, refused: label, over: false };
      }
      if (over && lists && wrap) {
        // The page's scale as it is drawn now (the panels beside the canvas can change it mid-drag).
        const z = wrap.width / getState().viewport;
        const t = d.aim(lists, (point.x - wrap.left) / z, (point.y - wrap.top) / z, z, point);
        if (t) {
          aim = { at: t.at, refused: t.refused, over };
          outline = t.outline;
          line = t.line;
          label = t.label ?? label;
        }
      }
      // Over a place that refuses it, the pointer says so too (see html.drop-refused).
      document.documentElement.classList.toggle('drop-refused', !!aim.refused);
      const clip = shownFrame()?.clip ?? null;
      // What it carries moves only once the page's boxes have been read: moved first, it would make the reads lay the window out again.
      const p = insertPoint.current;
      p.x = point.x;
      p.y = point.y;
      p.moved?.();
      const shown = {
        name: d.name,
        ...(d.moving ? { moving: true } : {}),
        over,
        line,
        outline,
        label,
        refused: aim.refused,
        surfaces: lists && !pageGone ? surfaces : [],
        clip
      };
      const key = JSON.stringify(shown);
      if (key === drawn) return;
      drawn = key;
      setInsertDrop(shown);
    };
    const requests: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One measure on its way at a time; asked for again meanwhile (a burst of wheel steps), one more follows it.
    let measuring = false;
    /** The lists were measured while the page still showed an older version of the project. */
    let listsBehind = false;
    let again = false;
    /** The lists were measured after the page's last scroll: only then does a release drop by them, at the place on the
     *  page now under the pointer. Until then the ones measured before it still show the line (a measure behind), so a
     *  scroll never takes it away. */
    let fresh = false;
    /** A measure asked for since the one on its way was asked for, of a page that has changed (not only scrolled): what
     *  that one finds is of the page before the change, and shows nothing. */
    let invalid = false;
    // Held near the canvas's top or bottom edge, the page scrolls (#904): one animation frame at a time while the pointer
    // stays in the band, by the distance its speed covers in the time since the last (`owed`, carried while a measure
    // is on its way, so the page scrolls only once what it shows has been measured).
    let scrollFrame = 0;
    let lastFrame = 0;
    let owed = 0;
    const listen = (on: boolean) => {
      if (on) {
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerup', up, true);
        window.addEventListener('pointercancel', cancel, true);
      } else {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', cancel, true);
      }
    };
    const end = (commit: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const id of requests) measureWaiters.current.delete(id);
      listen(false);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('wheel', wheel, true);
      cancelAnimationFrame(scrollFrame);
      document.documentElement.classList.remove('insert-dragging', 'drop-refused');
      insertDrag.current = null;
      setDragging(false);
      setInsertDrop(null);
      if (tree) {
        setInsertDragging(false);
        insertTreeTarget()?.clear();
      }
      if (!commit) return;
      // Dropped on a row of Layers: at the place the tree names, planned on the project as the drag found it. The page's
      // measures play no part in it.
      if (aim.tree) {
        if (aim.refused) return void d.refuse(aim.refused);
        if (aim.at) d.drop(aim.at);
        return;
      }
      if (!aim.over) return;
      if (aim.refused) return void d.refuse(aim.refused);
      // Aimed on a page a save had not reached yet: where it would go was read from the page before the save.
      if (aim.at && (listsBehind || pageBehind())) return void d.refuse('the page was still updating. Drag it again.');
      if (aim.at) d.drop(aim.at);
    };
    /** Measure the page's lists, in batches the page answers (it reads at most 200 at a time); a node it can't show
     *  measures as nothing. A release drops by them only once they land. What was measured before no longer shows
     *  either, unless the page has only scrolled (`scrolled`): then it shows until the new measure replaces it. */
    const measure = (scrolled = false) => {
      if (pageGone) return;
      fresh = false;
      if (!scrolled) {
        lists = null;
        invalid = true;
      }
      if (measuring) {
        again = true;
        return;
      }
      measuring = true;
      again = false;
      invalid = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (fresh || done) return;
        // Held over Layers, or on its way there, a drag from Insert still drops into the tree; only one let go over the
        // page, waiting for the measure, ends.
        if (tree && !released) {
          pageGone = true;
          d.unanswered();
          return show();
        }
        end(false);
        d.unanswered();
      }, 3000);
      const ids = measureIds(specs);
      // Measured on a page a save has not reached yet: where a drop would go is read from the page before the save.
      const behind = pageBehind();
      const asked = perfOn ? performance.now() : 0;
      perfCount('canvas.dropMeasures');
      perfCount('canvas.dropMeasured', ids.length);
      void measureDescs(listDescs(owner, ids), requests).then((rects) => {
        measuring = false;
        if (perfOn) perfMark('canvas.dropMeasure', { ms: performance.now() - asked, lists: ids.length });
        if (done) return;
        const take = () => {
          listsBehind = behind;
          lists = d.lists(new Map(ids.map((id, i) => [id, rects[i]])));
          surfaces = d.surfaces(lists);
          show();
        };
        // Scrolled again meanwhile: what this found shows until the next one lands, but drops nothing.
        if (again) {
          if (!invalid) take();
          return measure(true);
        }
        clearTimeout(timer);
        fresh = true;
        take();
        if (released) end(true);
      });
    };
    /** Scroll by `px` screen pixels: the canvas first, where it cuts off the frame's edge that way, and the page in its
     *  frame by the rest, measured again where it then shows. */
    const scrollStep = (px: number) => {
      const shown = shownFrame();
      const el = scrollRef.current;
      if (!shown || !el) return;
      let rest = px;
      const cut = px > 0 ? shown.wrap.bottom - shown.scroller.bottom : shown.wrap.top - shown.scroller.top;
      if ((px > 0 && cut > 0) || (px < 0 && cut < 0)) {
        const before = el.scrollTop;
        el.scrollTop += px > 0 ? Math.min(px, cut) : Math.max(px, cut);
        rest -= el.scrollTop - before;
      }
      if (Math.abs(rest) >= 1) {
        post('scrollBy', { y: rest / (shown.wrap.width / getState().viewport) });
        measure(true);
      }
      perfCount('canvas.dropScrolls');
      show();
    };
    const tick = (now: number) => {
      scrollFrame = 0;
      if (done || released) return;
      const shown = shownFrame();
      // Only on the page: off it (the room above it, say) a release cancels, and nothing scrolls under the pointer.
      const speed = shown && !d.still?.(point) ? edgeSpeed(point.x, point.y, shown.view) : 0;
      if (!speed) {
        // Out of the band it stops, until the pointer comes back to it.
        lastFrame = 0;
        owed = 0;
        return;
      }
      // A frame that came late (a busy renderer) scrolls no further than a tenth of a second does.
      const dt = lastFrame ? Math.min(now - lastFrame, 100) : 16;
      lastFrame = now;
      // Gone over to the other edge while a measure was on its way: what was owed the old way is dropped.
      if (owed * speed < 0) owed = 0;
      owed = Math.max(-200, Math.min(200, owed + (speed * dt) / 1000));
      if (!measuring && Math.abs(owed) >= 1) {
        const px = owed;
        owed = 0;
        scrollStep(px);
      }
      scrollFrame = requestAnimationFrame(tick);
    };
    const edge = () => {
      if (!scrollFrame && !done && !released) scrollFrame = requestAnimationFrame(tick);
    };
    const mine = (ev: PointerEvent) => ev.pointerId === start.pointerId;
    const move = (ev: PointerEvent) => {
      if (!mine(ev)) return;
      point = { x: ev.clientX, y: ev.clientY };
      show();
      edge();
    };
    const up = (ev: PointerEvent) => {
      if (!mine(ev)) return;
      point = { x: ev.clientX, y: ev.clientY };
      if (d.still?.(point)) return end(false);
      show();
      if ((lists && fresh) || !aim.over) return end(true);
      // Released on the page before it was measured where it now shows (scrolled since, say): dropped where it was let
      // go, once it is.
      released = true;
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
      listen(false);
    };
    const cancel = (ev?: Event) => {
      if (ev instanceof PointerEvent && !mine(ev)) return;
      end(false);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      end(false);
    };
    // The page scrolls inside its frame, which takes no pointer while a drag runs: the wheel over the canvas scrolls it
    // there, and what was measured is measured again where it now shows.
    const wheel = (ev: WheelEvent) => {
      if (released || !aim.over || !ev.deltaY) return;
      ev.preventDefault();
      post('scrollBy', { y: ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY });
      measure(true);
      show();
    };
    // Release and cancel are heard from the start, before the page is measured.
    listen(true);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    window.addEventListener('wheel', wheel, { capture: true, passive: false });
    // This drag holds the page's pointer now: a grip's press still being measured lets go of nothing of it.
    takePageShield();
    document.documentElement.classList.add('insert-dragging');
    // Held over the Layers rail button, it opens Layers to drop into (see Rail).
    if (tree) setInsertDragging(true);
    // Measured again, what was drawn from the old measures goes until the new ones land.
    insertDrag.current = {
      end,
      ...(d.source !== undefined ? { source: d.source } : {}),
      remeasure: () => {
        measure();
        show();
      },
      // The page loaded again in a frame of its own (it stopped answering, say): its boxes, and the measures asked of
      // it, went with the old frame. A drag from Insert aimed into Layers' tree goes on there, the page refusing it
      // (see `pageGone`); any other drag ends.
      lost: () => {
        if (!tree || released || !aim.tree) return end(false);
        pageGone = true;
        clearTimeout(timer);
        show();
      }
    };
    setDragging(true);
    show();
    measure();
    // Picked up already in the band along an edge (a tile dragged straight there): it scrolls without another move.
    edge();
  }
  useEffect(() => {
    setInsertDropTarget(startInsertDrag);
    return () => setInsertDropTarget(null);
  });
  // A drag in progress ends with the canvas, and with the page, project or editing it was planned on.
  useEffect(() => () => insertDrag.current?.end(false), []);
  useEffect(() => insertDrag.current?.end(false), [view?.key, mode, snapshot?.workspaceKey, !!definitionMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => insertDrag.current?.lost(), [session]);
  // A move ends with the selection it drags: another one meanwhile (in Layers, say) is not what it would move.
  const selectedKey = selection ? refKey(selection) : '';
  useEffect(() => {
    const d = insertDrag.current;
    if (d?.source !== undefined && d.source !== selectedKey) d.end(false);
  }, [selectedKey]);

  /**
   * Open an Add button's list (#387), for the place it stands for in the project as it is now: what fits there, as the
   * Insert panel would place each, less what the place would refuse (see offeredAt). `at`: where the button is drawn,
   * on `box`.
   */
  function openAdd(p: AddPoint, trigger: HTMLElement, at: { left: number; top: number }, box: AddBox) {
    const s = getState();
    const snap = s.snapshot;
    const to = snap && resolvePoint(snap.state, p);
    if (!snap || !view || !to || pageBehind()) return;
    const r = trigger.getBoundingClientRect();
    const items = offeredAt(snap.state, to, p.role, !!s.settings?.developerMode);
    // Nothing fits a placed component's slot that is full or takes nothing: the list says so, as the Inspector does.
    const parent = !items.length && to.parentId && to.slot !== undefined ? treeFor(snap.state, to.owner)?.nodes[to.parentId] : undefined;
    const empty =
      parent?.kind === 'instance' ? (slotOverviews(snap.state, to.owner, parent).find((o) => o.slot === to.slot)?.closed ?? null) : null;
    setAdding({
      point: p,
      trigger,
      at,
      box,
      anchor: { left: r.left, top: r.top, width: r.width, height: r.height },
      items,
      empty,
      opening: snap.workspaceKey,
      view: view.key,
      revision: snap.revision,
      packs: s.packs,
      refused: null
    });
  }
  /** Put the list away; `back` hands focus back to its button (or the canvas, once the button has gone). */
  function closeAdd(back: boolean) {
    const trigger = adding?.trigger;
    setAdding(null);
    if (!back) return;
    // Only focus the list left behind: anything that took focus meanwhile keeps it.
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (!a || a === document.body)
        trigger?.isConnected ? quietFocus(trigger, { preventScroll: true }) : canvasRef.current?.focus({ preventScroll: true });
    });
  }
  /**
   * Add what was chosen at the list's place, as one change (see insertHere), on the project the list was made for: a
   * list the project, page or editing has moved on from (its closing not yet drawn) adds nothing. A choice the place
   * refuses stays in the list, saying why; a place that has gone says so.
   */
  function chooseAdd(it: QuickItem) {
    const a = adding;
    const s = getState();
    const snap = s.snapshot;
    if (!a || !snap || choosing.current) return;
    if (!addListHolds(a, s)) return closeAdd(true);
    const at = resolvePoint(snap.state, a.point);
    if (!at) {
      closeAdd(true);
      toast(`That place has changed, so ${it.name} wasn’t added. Try again.`, 'info');
      return;
    }
    const refused = dropRefusal(snap.state, insertOps(at, it.spec, a.point.role), () => savingProblems(snap.state));
    if (refused) return setAdding({ ...a, refused: `${it.name} can’t go here. ${refused}` });
    choosing.current = true;
    setAdding(null);
    // Focus stays on the canvas, where the new element is selected.
    canvasRef.current?.focus({ preventScroll: true });
    void insertHere(it.spec, it.name, a.point.role, at, snap).finally(() => (choosing.current = false));
  }
  // An open list goes with the page, project, revision or editing it was opened on, and in Preview. Focus its search
  // had goes to the canvas.
  useEffect(() => {
    if (!adding || addListHolds(adding, getState())) return;
    setAdding(null);
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (!a || a === document.body) canvasRef.current?.focus({ preventScroll: true });
    });
  }, [
    adding,
    mode,
    snapshot?.workspaceKey,
    snapshot?.revision,
    snapshot?.aiBusy,
    snapshot?.readOnly,
    view?.key,
    definitionMode,
    loadedPacks
  ]);
  // The page now shows a newer version: what a drag measured on it is measured again.
  useEffect(() => insertDrag.current?.remeasure(), [applied]);
  // The place a drag over Layers points at, measured on the page where it shows (#4655), again when the page shows a
  // newer version or another width; an answer for a place it no longer points at draws nothing.
  useEffect(() => {
    const st = getState().snapshot?.state;
    const spec =
      treeDrop && st && mode === 'edit' && frameReady ? treeListSpec(st, treeDrop.owner, treeDrop.parentId, treeDrop.slot) : null;
    if (!treeDrop || !spec || !st) return setTreeMark(null);
    const requests: string[] = [];
    let live = true;
    // Layers being moved are measured with the list, for the Order each lands by (see movedOrder).
    const movers = treeDrop.skip ?? [];
    const ids = measureIds([spec]);
    for (const m of movers) if (!ids.includes(m)) ids.push(m);
    void measureDescs(listDescs(treeDrop.owner, ids), requests).then((rects) => {
      if (!live) return;
      const measured = new Map(ids.map((id, i) => [id, rects[i]]));
      const list = measuredLists([spec], measured)[0];
      // Layers being moved land by their own Order; several with different ones land apart, so no one line says where.
      const orders = new Set(movers.map((m) => movedOrder(st, treeDrop.owner, m, measured.get(m) ?? null)));
      const own = movers.length ? (orders.size === 1 ? [...orders][0] : null) : treeDrop.own === undefined ? 0 : treeDrop.own;
      const m = list ? markFor(list, treeDrop.before, treeDrop.skip, own) : null;
      setTreeMark(m && { for: treeDrop, outline: m.outline, line: treeDrop.refused ? null : m.line, clip: shownFrame()?.clip ?? null });
    });
    return () => {
      live = false;
      for (const id of requests) measureWaiters.current.delete(id);
    };
  }, [treeDrop, applied, viewport, mode, frameReady]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Drag an image from Assets onto the page (#505, #506). As the pointer moves the page is asked what is under it. The
   * image a drop there changes (lib/image-drop) is outlined: the image itself, or off any image, the one empty image of
   * the component or list item the pointer is in. Where no image is targeted, the drop goes between content as a new
   * Image element, shown by the line and container outline an Insert tile shows there (the destination they share,
   * lib/insert-drop); a place that can't hold one shows no line. The release does what the page says is at the release
   * point, measured again there, as one change planned on the project as the drag found it; when that is not what the
   * drag showed as it was let go (the pointer outran the page's answers, or the page moved under it), nothing changes.
   * Escape, leaving the window, or releasing off the page cancels. Only the pointer that started it moves or drops it. Returns false when the canvas can't take a drag
   * now.
   */
  function startAssetDrag(drag: AssetDrag, start: { x: number; y: number; pointerId: number }): boolean {
    const s = getState();
    const snap = s.snapshot;
    if (
      !snap ||
      snap.readOnly ||
      s.mode !== 'edit' ||
      s.definitionMode ||
      s.templateMode ||
      !s.pageId ||
      !getState().frameReady ||
      dragging ||
      insertDrag.current ||
      assetDrag.current ||
      resizeDrag.current
    )
      return false;
    const st = snap.state;
    const opening = snap.workspaceKey;
    const revision = snap.revision;
    const owner: OwnerRef = { kind: 'page', id: s.pageId };
    const targets = imageDropTargets(st, s.pageId);
    // Between content, a new Image element holding the image, where an Insert tile's Image would go (it has no Order).
    const dest = insertDestination(st, owner, 'element', 0, (at) => imageInsertOps(at, drag.assetId, newId('n')), 'use Place on page');
    const listIds = measureIds(dest.specs);
    // What is outlined for an empty image the pointer is not on (its own box, or the card that will show it); an empty
    // image whose box the page does not show now (in a tab not chosen) is not counted.
    const boxes = [...new Map(targets.filter((t) => t.unfilled).map((t) => [descKey(t.box), t.box])).values()];
    const boxOf = (t: ImageTarget) => {
      const m = measured?.get(descKey(t.box));
      // An image shown more than once can't say which copy would be outlined.
      return m && !m.many ? { x: m.x, y: m.y, width: m.width, height: m.height } : null;
    };
    // Shown now, once or more: every such empty image counts, though only one shown once can be outlined.
    const showing = (t: ImageTarget) => !!measured?.get(descKey(t.box));
    // The empty images' boxes and the page's lists, measured together where the page is now scrolled to.
    let measured: Map<string, Measured | null> | null = null;
    let lists: DropList[] | null = null;
    let point = { x: start.x, y: start.y };
    let done = false;
    // The page's latest answer, and the point it was asked about.
    let pointed: (NonNullable<ReturnType<typeof pointedAt>> & { at: { x: number; y: number } }) | null = null;
    // Released on the page: the drop waits for the page's answer about the release point, asked after the release (the
    // page may have moved under a pointer that did not), and for the boxes and lists it needs.
    let released = false;
    let fresh = false;
    // What a release now does, and whether the pointer is on the page.
    let aim: AssetAim = { kind: 'none' };
    let over = false;
    // What the drag last showed a drop on the page would do, once known (an aim pending a moment, after a wheel step,
    // leaves it on screen until the next is drawn), and what it showed as it was let go.
    let seen: AssetAim = { kind: 'pending' };
    let shown: AssetAim = { kind: 'pending' };
    // Let go anywhere but on an image: the page is measured again once, after its answer about the release point.
    let remeasured = false;
    // Counts the wheel steps: the page's answer to a question asked before the latest one says what was there before it
    // scrolled.
    let scrolls = 0;
    const requests: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asking = false;
    let askAgain = false;
    let measuring = false;
    let measureAgain = false;
    // The page's scroll the boxes were measured at (as the latest answer had it): the page scrolled since, they are
    // measured again.
    let scrolled: string | null = null;
    let measuredAt: string | null = null;
    const word = drag.name;
    /** The window point in the page's own pixels, and the page's scale, when it is over the page on screen and nothing of
     *  the editor's (a menu, a note) covers it there. The page takes no pointer while the drag runs, so the window finds
     *  what is over it. */
    const onPage = (): { x: number; y: number; z: number } | null => {
      const wrap = wrapRef.current?.getBoundingClientRect();
      const view = canvasRef.current?.querySelector('.canvas-scroll')?.getBoundingClientRect();
      const inBox = (b: DOMRect | undefined) => !!b && point.x >= b.left && point.x <= b.right && point.y >= b.top && point.y <= b.bottom;
      if (!wrap || !inBox(wrap) || !inBox(view)) return null;
      const top = document.elementFromPoint(point.x, point.y);
      if (!top || !wrapRef.current?.contains(top)) return null;
      const z = wrap.width / getState().viewport;
      return { x: (point.x - wrap.left) / z, y: (point.y - wrap.top) / z, z };
    };
    const show = () => {
      // A drag that has ended (an answer it was waiting on found the pointer off the page) shows nothing again.
      if (done) return;
      const page = onPage();
      over = !!page;
      aim = { kind: 'pending' };
      if (page && pointed) {
        const picture = pointed.picture ? { src: pointed.picture.src, own: pointed.picture.own, inside: pointed.picture.inside } : null;
        const hit = resolveImageDrop(st, targets, { chain: pointed.chain, picture }, showing);
        // On the image, the element under the pointer; off it, the empty image's box.
        const outline =
          hit && 'target' in hit
            ? hit.direct
              ? hit.target.code
                ? (pointed.picture?.rect ?? null)
                : pointed.rect
              : boxOf(hit.target)
            : null;
        aim = assetAim(hit, outline, !!measured && !!lists, () => (lists ? dest.aim(lists, page.x, page.y, page.z) : null));
      }
      // Off the page nothing is shown to go anywhere.
      if (!over) seen = { kind: 'pending' };
      else if (aim.kind !== 'pending') seen = aim;
      const ins = aim.kind === 'insert' ? aim.aim : null;
      const label = !over
        ? `Drag ${word} onto the page`
        : aim.kind === 'image'
          ? aim.target.unfilled
            ? `Place ${word} as ${aim.target.label}`
            : `Replace ${aim.target.label} with ${word}`
          : ins?.refused
            ? `Can’t place ${word} here`
            : ins?.where
              ? `Place ${word} ${whereText(ins.where)}`
              : aim.kind === 'pending'
                ? `Place ${word} on the page`
                : `Point at an image or between content to put ${word} there`;
      const idle = over && aim.kind !== 'image' && !ins?.at && !ins?.refused;
      // Where it isn't filling an image, the empty slots a new Image could go into light up, as for an Insert tile.
      const surfaces = over && aim.kind !== 'image' && lists ? dest.surfaces(lists) : [];
      document.documentElement.classList.toggle('drop-refused', !!ins?.refused);
      // The part of the page the canvas shows, so the line and the reason stay where they are seen (#904).
      const clip = shownFrame()?.clip ?? null;
      setImageDrop({
        name: word,
        x: point.x,
        y: point.y,
        over,
        idle,
        outline: aim.kind === 'image' ? aim.outline : null,
        line: ins?.line ?? null,
        list: ins?.outline ?? null,
        label,
        refused: ins?.refused ?? null,
        surfaces,
        clip
      });
    };
    // An image the page says is at the release point needs nothing measured; anywhere else, what was measured after the
    // page's answer about it (see `ask`).
    const ready = () =>
      released &&
      fresh &&
      !!pointed &&
      pointed.at.x === point.x &&
      pointed.at.y === point.y &&
      !asking &&
      (aim.kind === 'image' || (!!measured && !!lists));
    /** Ask the page what is under the pointer; one question on its way at a time, the latest place asked after it. */
    const ask = () => {
      if (done) return;
      if (asking) {
        askAgain = true;
        return;
      }
      const at = onPage();
      if (!at) {
        pointed = null;
        show();
        if (released) end(false);
        return;
      }
      asking = true;
      askAgain = false;
      const asked = { ...point };
      const late = released;
      const step = scrolls;
      const requestId = Math.random().toString(36).slice(2);
      requests.push(requestId);
      measureWaiters.current.set(requestId, (raw) => {
        measureWaiters.current.delete(requestId);
        asking = false;
        if (done) return;
        // An answer from a page still showing an older version of the project than the drag found counts for nothing
        // (its elements may show other fields): the page is asked again once it shows that version (see `applied`). Nor
        // does one asked before the page last scrolled, which is asked again (see `wheel`).
        const p = shownRevision.current >= revision && step === scrolls ? pointedAt(raw) : null;
        pointed = p ? { ...p, at: asked } : null;
        if (late && p) fresh = true;
        if (p) scrolled = p.scroll;
        const moved = !!p && p.scroll !== measuredAt;
        if (moved) measure();
        if (askAgain) ask();
        if (done) return;
        // Covered since it was let go (a menu or note of the editor's over the release point): nothing changes.
        if (late && p && !onPage()) return end(false);
        show();
        // Let go anywhere but on an image: the place goes by the page as it lays out now (a picture or font that loaded
        // while the pointer was still can move it without a scroll), measured again after this answer, never ahead of it.
        if (late && p && !remeasured && aim.kind !== 'image') {
          remeasured = true;
          if (!moved) measure();
          return;
        }
        if (ready()) end(true);
      });
      post('pointAt', { requestId, x: at.x, y: at.y });
    };
    /** Measure the boxes outlined for empty images and the page's lists, together. */
    const measure = () => {
      if (done) return;
      measured = null;
      lists = null;
      if (measuring) {
        measureAgain = true;
        return;
      }
      measuring = true;
      measureAgain = false;
      measuredAt = scrolled;
      void measureDescs([...boxes, ...listDescs(owner, listIds)], requests).then((rects) => {
        measuring = false;
        if (done) return;
        if (measureAgain) return measure();
        measured = new Map(boxes.map((d, i) => [descKey(d), rects[i]]));
        lists = dest.lists(new Map(listIds.map((id, i) => [id, rects[boxes.length + i]])));
        show();
        if (ready()) end(true);
      });
    };
    const listen = (on: boolean) => {
      if (on) {
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerup', up, true);
        window.addEventListener('pointercancel', cancel, true);
      } else {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', cancel, true);
      }
    };
    const end = (commit: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const id of requests) measureWaiters.current.delete(id);
      listen(false);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('wheel', wheel, true);
      document.documentElement.classList.remove('insert-dragging', 'drop-refused');
      assetDrag.current = null;
      setDragging(false);
      setImageDrop(null);
      if (!commit || !over || getState().snapshot?.workspaceKey !== opening) return;
      const at = aim.kind === 'insert' ? aim.aim.at : null;
      // What is at the release point is not what the drag showed there as it was let go (the pointer outran the page's
      // answers, or the page moved under it): neither is done. Nothing shown yet promised nothing, so it is done.
      const promised = aimKey(shown);
      if (promised !== null && promised !== aimKey(aim)) {
        const acts = (a: AssetAim) => a.kind === 'image' || (a.kind === 'insert' && !!a.aim.at);
        if (acts(shown) || acts(aim)) toast(`Where ${word} would go changed as it was let go, so it wasn’t placed. Drag it again.`, 'info');
        return;
      }
      if (aim.kind === 'image') void dropAsset(drag.assetId, aim.target, revision);
      else if (at) void dropAssetAt(drag.assetId, at, revision);
      else if (aim.kind === 'insert' && aim.aim.refused) toast(`${word} wasn’t placed: ${aim.aim.refused}`, 'info');
    };
    const mine = (ev: PointerEvent) => ev.pointerId === start.pointerId;
    const move = (ev: PointerEvent) => {
      if (!mine(ev)) return;
      point = { x: ev.clientX, y: ev.clientY };
      show();
      ask();
    };
    const up = (ev: PointerEvent) => {
      if (!mine(ev)) return;
      point = { x: ev.clientX, y: ev.clientY };
      released = true;
      listen(false);
      // Let go off the page (or over the editor's own menus and notes): nothing changes.
      if (!onPage()) return end(false);
      // What the drag last showed on the page as it is let go: a release does that, or nothing.
      shown = seen;
      // The drop goes where it was let go, once the page has said what is there now.
      timer = setTimeout(() => {
        if (done) return;
        end(false);
        toast(`The page didn’t answer, so ${word} wasn’t placed. Drag it again.`, 'info');
      }, 3000);
      ask();
    };
    const cancel = (ev?: Event) => {
      if (ev instanceof PointerEvent && !mine(ev)) return;
      end(false);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      end(false);
    };
    // The page scrolls inside its frame, which takes no pointer while a drag runs: the wheel over the canvas scrolls it
    // there. What the page said and what was measured no longer hold until it is asked again where it now shows (its
    // answer then has the boxes and lists measured again).
    const wheel = (ev: WheelEvent) => {
      if (released || !onPage() || !ev.deltaY) return;
      ev.preventDefault();
      post('scrollBy', { y: ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY });
      scrolls++;
      pointed = null;
      measuredAt = null;
      show();
      ask();
    };
    listen(true);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    window.addEventListener('wheel', wheel, { capture: true, passive: false });
    // This drag holds the page's pointer now: a grip's press still being measured lets go of nothing of it.
    takePageShield();
    document.documentElement.classList.add('insert-dragging');
    assetDrag.current = {
      end,
      remeasure: () => {
        measure();
        ask();
      }
    };
    setDragging(true);
    show();
    // The boxes and lists are measured once the page has said where it is scrolled to.
    ask();
    return true;
  }
  useEffect(() => {
    setAssetDropTarget(startAssetDrag);
    return () => setAssetDropTarget(null);
  });
  // As for a drag from Insert: it ends with the canvas, and with the page, project or editing it was planned on.
  useEffect(() => () => assetDrag.current?.end(false), []);
  useEffect(() => assetDrag.current?.end(false), [view?.key, mode, session, snapshot?.workspaceKey, !!definitionMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => assetDrag.current?.remeasure(), [applied]);

  // Drag-to-resize viewport. The frame stays centered, so both edges follow the pointer, within the widths the
  // toolbar's width field accepts. The handle captures the pointer (as the panel splitters do), so the drag always
  // hears its release; the width is remembered once, for the opening it was made in. One drag at a time: a second
  // pointer, or one pressed during a block reorder, is ignored.
  const startResize = (e: React.PointerEvent<HTMLDivElement>, side: FrameSide) => {
    if (e.button !== 0 || resizeDrag.current || dragging) return;
    e.preventDefault();
    // A drag takes over from arrow keys on the handle: it is the one resize Escape puts back.
    endKeyResize();
    e.currentTarget.setPointerCapture(e.pointerId);
    // Escape puts the width back where the drag found it, and what the Style section styled with it (#4139).
    const onKey = (ev: KeyboardEvent) => {
      const d = resizeDrag.current;
      if (ev.key !== 'Escape' || !d) return;
      ev.preventDefault();
      ev.stopPropagation();
      d.changed = false;
      setState({ viewport: d.from, styleScope: d.scope });
      endResize();
    };
    window.addEventListener('keydown', onKey, true);
    resizeDrag.current = {
      el: e.currentTarget,
      pointer: e.pointerId,
      x: e.clientX,
      from: getState().viewport,
      scope: getState().styleScope,
      zoom,
      opening: getState().snapshot?.workspaceKey,
      changed: false,
      onKey
    };
    setDragging(true);
    setResizing(side);
  };
  const moveResize = (e: React.PointerEvent<HTMLDivElement>, side: FrameSide) => {
    const d = resizeDrag.current;
    if (d?.pointer !== e.pointerId) return;
    // Another project opened under the drag: it is not this one's to resize.
    if (getState().snapshot?.workspaceKey !== d.opening) return endResize();
    const w = clampViewport(d.from + ((e.clientX - d.x) / d.zoom) * 2 * (side === 'right' ? 1 : -1));
    if (w === getState().viewport) return;
    // One size styled follows the width from the size the drag began in, so crossing into another size and back
    // returns to it rather than to All sizes.
    setState({ viewport: w, styleScope: scopeAtWidth(d.scope, w) });
    d.changed = true;
  };
  /** End the resize in progress, if any (only `pointer`'s, when given): on release, or when its handle goes away. */
  const endResize = (pointer?: number) => {
    const d = resizeDrag.current;
    if (!d || (pointer !== undefined && d.pointer !== pointer)) return;
    resizeDrag.current = null;
    window.removeEventListener('keydown', d.onKey, true);
    setDragging(false);
    setResizing(null);
    if (d.el.isConnected && d.el.hasPointerCapture(d.pointer)) d.el.releasePointerCapture(d.pointer);
    if (d.changed && getState().snapshot?.workspaceKey === d.opening) saveLocal({ viewport: getState().viewport });
  };
  // The handles go with the frame (the preview restarting, the project closing) and the canvas: a drag they held
  // ends where it is, so the frame never stays unclickable behind a drag nobody can release.
  const frameShown = !!(url && initialSrc);
  useEffect(() => {
    if (!frameShown) {
      endResize();
      endKeyResize();
    }
  }, [frameShown]); // eslint-disable-line react-hooks/exhaustive-deps
  // Arrow keys on a handle make one resize, as a drag does (#4139): it holds the width and the scope it began with
  // until the handle loses focus (or Enter), so stepping across a size and back returns to the size it started in, and
  // Escape puts both back.
  const keyResize = useRef<{ from: number; scope: StyleScope; onKey: (ev: KeyboardEvent) => void } | null>(null);
  const endKeyResize = () => {
    const k = keyResize.current;
    if (!k) return;
    keyResize.current = null;
    window.removeEventListener('keydown', k.onKey, true);
  };
  const keyResizeStep = (side: FrameSide, key: string) => {
    const w = frameKeyResize(side, key, getState().viewport);
    if (w === null) return;
    if (!keyResize.current) {
      const onKey = (ev: KeyboardEvent) => {
        const k = keyResize.current;
        if (ev.key !== 'Escape' || !k) return;
        ev.preventDefault();
        ev.stopPropagation();
        setState({ viewport: k.from, styleScope: k.scope });
        saveLocal({ viewport: k.from });
        endKeyResize();
      };
      window.addEventListener('keydown', onKey, true);
      keyResize.current = { from: getState().viewport, scope: getState().styleScope, onKey };
    }
    setState({ viewport: w, styleScope: scopeAtWidth(keyResize.current.scope, w) });
    saveLocal({ viewport: w });
  };
  const endResizes = () => {
    endResize();
    endKeyResize();
  };
  useEffect(() => endResizes, []); // eslint-disable-line react-hooks/exhaustive-deps
  const frameHandle = (side: FrameSide) => (
    <Tooltip label="Resize the preview" state="Drag, or use the arrow keys" side="top">
      <div
        // Only the edge being dragged lights up (a block reorder lights neither).
        className={`frame-handle ${side}${resizing === side ? ' dragging' : ''}`}
        tabIndex={0}
        role="separator"
        aria-orientation="vertical"
        aria-valuenow={viewport}
        aria-valuemin={VIEWPORT_LIMITS.min}
        aria-valuemax={VIEWPORT_LIMITS.max}
        aria-valuetext={`${viewport} pixels`}
        aria-label={`Preview width, ${side} edge`}
        onPointerDown={(e) => startResize(e, side)}
        onPointerMove={(e) => moveResize(e, side)}
        onPointerUp={(e) => endResize(e.pointerId)}
        onPointerCancel={(e) => endResize(e.pointerId)}
        onLostPointerCapture={(e) => endResize(e.pointerId)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') return endKeyResize();
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          // Not under a drag: the pointer has the width.
          if (!resizeDrag.current) keyResizeStep(side, e.key);
        }}
        onBlur={endKeyResize}
      />
    </Tooltip>
  );

  // A project's first page keeps the outline the window showed from the click on its card (App, EditorSkeleton) until
  // it is ready to edit: the preview being started, then the page loading, read as one wait. Only a wait that has
  // something to say takes its card instead: the website tools being set up, a start running long, a stop, a page
  // that failed. Each opening has its first page once; later pages, restarts and retries show as they always have.
  // Not for a project followed from another computer, whose preview is the host's to start or pause.
  const slowWait = useSlowWait(runtime, workspaceKey);
  const [firstPageOf, setFirstPageOf] = useState<string | null>(null);
  // Marked by this opening's own frame: a new opening starts with the frame not ready and no page problem (App's
  // openSnapshot), so nothing the project open before reported can mark it.
  useEffect(() => {
    if (frameReady && runtime.state === 'ready' && workspaceKey) setFirstPageOf(workspaceKey);
  }, [frameReady, runtime.state, workspaceKey]);
  const firstOpening = !!workspaceKey && firstPageOf !== workspaceKey && !isRemoteOpening(workspaceKey);
  // The page as it last rendered, kept from the project's last opening, in the outline's place (#1766): the frame it
  // would be drawn in now, as the picture was taken (the page at its address, the frame's layout size, the screen's
  // pixels per CSS pixel at this zoom, and the scheme a page opened now is shown in).
  // The scheme a page opened now is shown in: this computer's, the frame given no other (an opening always starts so).
  const systemScheme: KeptFrame['scheme'] = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  // Never for a frame wider than the pasteboard shows (a set zoom), which would cut the picture short at its side.
  const keptFrameIn = (scheme: KeptFrame['scheme']): KeptFrame | null =>
    pageId && page && view?.route === page.route && viewport * zoom <= size.w - 56 + 0.5
      ? {
          pageId,
          route: page.route,
          width: viewport,
          height: Math.round(frameH),
          scale: zoom * window.devicePixelRatio,
          dpr: window.devicePixelRatio,
          scheme
        }
      : null;
  // As the frame shows the page now: in the scheme it is given, the author's Light or Dark included.
  const keptNow = keptFrameIn(frameScheme ?? systemScheme);
  const keptBitmap = useKeptPicture(snapshot?.dir, snapshot?.keptPage, firstOpening);
  // A new project has no page kept: its starter's page, as the starter made it, stands in the same way (#3832),
  // pictured by the main process at the frame it would be drawn in now, while the opening's snapshot says it still is.
  const starterAt = snapshot?.starterPage;
  const starterFrame = starterAt && keptNow && keptNow.pageId === starterAt.pageId && keptNow.route === starterAt.route ? keptNow : null;
  const starterPicture = useStarterPicture(
    workspaceKey,
    starterFrame,
    firstOpening && !snapshot?.keptPage && !!starterAt && !reducedMotion
  );
  const standing = snapshot?.keptPage ?? (starterAt ? starterPicture?.info : undefined);
  const standingBitmap = snapshot?.keptPage ? keptBitmap : starterAt ? (starterPicture?.bitmap ?? null) : null;
  const firstWait = {
    pending: firstOpening && !frameError && !retrying,
    runtime: runtime.state,
    slow: slowWait,
    frameShown,
    frameReady,
    onPage: mode === 'edit' && !templateMode && !studioView,
    // Only with its picture in hand and drawn as the canvas is now: otherwise (none taken yet, reduced motion, another
    // frame, a layer selected) the setup keeps its card.
    standIn:
      !!starterAt &&
      !snapshot?.keptPage &&
      !reducedMotion &&
      !!starterPicture &&
      !!keptNow &&
      keptPageFits(starterPicture.info, keptNow) &&
      keptPlaceFits(starterPicture.info, selection ? refKey(selection) : '')
  };
  const outlined = outlinesFirstPage(firstWait);
  // Pictured as this computer's setting shows the page: never in place of one shown with reduced motion (#3491).
  const keptShown = !reducedMotion && showsKeptPage(firstWait, standing, keptNow, !!standingBitmap, selection ? refKey(selection) : '');
  keptShownRef.current = keptShown;
  // The picture or leaving frame gone another way (Preview, a page problem, the canvas resized): a page waiting under
  // it is ready now.
  const holdingCover = keptShown || !!leavingFrame;
  useEffect(() => {
    if (!holdingCover) endKeptHold(true);
  }, [holdingCover]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => endKeptHold(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  // Once the first page has shown, the picture has done its part.
  useEffect(() => {
    if (workspaceKey && firstPageOf === workspaceKey) {
      releaseKeptPage();
      releaseStarterPicture();
    }
  }, [firstPageOf, workspaceKey]);
  useEffect(
    () => () => {
      releaseKeptPage();
      releaseStarterPicture();
    },
    []
  );
  // The outline as drawn: not while the picture stands in its place.
  const outlineDrawn = outlined && !keptShown;
  // How far the wait has got, over the outline or the picture standing in for the page (#4403): the start's steps as
  // its process reports them, then the page opening, its first screen under the picture included.
  const progress = startupProgress(firstWait, runtime.state === 'starting' ? runtime.steps : undefined, keptShown);
  // When this opening's wait began, so its progress shows once the wait, not the progress, has lasted long enough: a
  // card in between (the website tools' setup before the starter's page stands in) never starts it over.
  const waitBegan = useRef<{ key: string | undefined; at: number }>({ key: undefined, at: 0 });
  if (waitBegan.current.key !== workspaceKey) waitBegan.current = { key: workspaceKey, at: Date.now() };
  // The status bar says the preview is starting while the picture stands in, as its progress on the canvas does.
  useLayoutEffect(() => {
    if (getState().keptPageShown !== keptShown) setState({ keptPageShown: keptShown });
  }, [keptShown]);
  useEffect(() => () => setState({ keptPageShown: false }), []);
  // The opening's one loading sign: the status bar and the announcements leave the first page's wait to it.
  useLayoutEffect(() => {
    if (getState().openingPage !== outlined) setState({ openingPage: outlined });
  }, [outlined]);
  // What the first page waits on, for the app's trace (lib/trace.ts).
  useEffect(
    () =>
      traceEditor(
        'canvas',
        `outlined=${outlined} kept=${keptShown ? 'shown' : standing ? (standingBitmap ? 'unfit' : 'undecoded') : starterAt ? 'starter' : 'none'} pending=${!!workspaceKey && firstPageOf !== workspaceKey} runtime=${runtime.state} slow=${slowWait} frame=${frameShown ? 'given' : 'none'} ready=${frameReady} problem=${frameError ? JSON.stringify(frameError.slice(0, 120)) : 'none'} retrying=${retrying} mode=${mode}`
      ),
    [outlined, keptShown, workspaceKey, firstPageOf, runtime.state, slowWait, frameShown, frameReady, frameError, retrying, mode] // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => traceEditor('canvas', `frame address ${initialSrc ?? 'none'} (session ${session})`), [initialSrc, session]);
  // The page shown in Edit, settled, is pictured for the project's next opening (#1766): a moment after it has taken
  // the frame, after each change lands in it, after a switch to another page, and after the frame changes size, zoom
  // or scheme. Only this computer's own project, as the author edits it; never a guest's view or one opened read-only.
  // Pictured as the next opening shows it: in this computer's scheme, which an opening starts in whatever the author
  // previews now.
  const keptReported = keptFrameIn(systemScheme);
  const keptReport =
    frameReady &&
    keptReported &&
    mode === 'edit' &&
    !templateMode &&
    !studioView &&
    workspaceKey &&
    !isRemoteOpening(workspaceKey) &&
    !snapshot?.readOnly
      ? JSON.stringify(keptReported)
      : null;
  const keptRevision = snapshot?.revision;
  useEffect(() => {
    if (!keptReport || !workspaceKey) return;
    const t = setTimeout(
      () => void api.project.keepPage(workspaceKey, JSON.parse(keptReport) as KeptFrame).catch(() => undefined),
      KEPT_REPORT_MS
    );
    return () => clearTimeout(t);
  }, [keptReport, workspaceKey, keptRevision]);
  // With it, the element the next opening selects again on this page (lib/page-place), and whether it shows on the
  // first screen with the page at its top, as the page says: an opening that would scroll to it shows the outline.
  // Measured in the frame as it is pictured: only while the frame shows the page in the scheme it is pictured in, and
  // again whenever that frame, the element or the page changes.
  const pagePlaces = useStore((s) => s.pagePlaces);
  // Nor while it shows reduced motion, which can lay the page out otherwise than the picture (#3491).
  const keptPlace = keptReport && !frameScheme && !reducedMotion && state && pageId ? placeOn(state, pagePlaces, pageId) : null;
  const keptPlaceKey =
    keptReport && !frameScheme && !reducedMotion && pageId ? `${keptReport}\n${keptPlace ? refKey(keptPlace) : ''}` : null;
  useEffect(() => {
    if (!keptPlaceKey || !keptReport || !workspaceKey) return;
    const frame = JSON.parse(keptReport) as KeptFrame;
    const t = setTimeout(() => {
      const key = keptPlace ? refKey(keptPlace) : '';
      const desc = keptPlace ? descFor(keptPlace) : null;
      placeAsked.current = null;
      if (!keptPlace) return void api.project.keepPlace(workspaceKey, frame, { key: '', fits: true }).catch(() => undefined);
      if (!desc) return void api.project.keepPlace(workspaceKey, frame, { key, fits: false }).catch(() => undefined);
      placeAsked.current = { opening: workspaceKey, frame, key };
      post('placeAtTop', { key, desc });
    }, KEPT_REPORT_MS);
    return () => clearTimeout(t);
  }, [keptPlaceKey, workspaceKey, keptRevision]); // eslint-disable-line react-hooks/exhaustive-deps
  // A place asked for as reduced motion turns on may be measured in its layout: its answer is never kept (#3491).
  useEffect(() => {
    placeAsked.current = null;
  }, [reducedMotion]);
  useEffect(() => () => setState({ openingPage: false }), []);
  // The page arriving takes the outline's place by a short fade, the outline lifting off the page underneath; with
  // reduced motion, or when the wait ended any other way (a card, a problem), at once.
  const [fadingOutline, setFadingOutline] = useState(false);
  const wasOutlined = useRef(false);
  // The render the page arrives in keeps the outline mounted (the same one, its sign included), before the effect
  // below starts its fade: never a frame without it, nor a fresh copy of it.
  const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const pageArriving = !outlineDrawn && wasOutlined.current && frameReady && !reduced;
  useEffect(() => {
    const was = wasOutlined.current;
    wasOutlined.current = outlineDrawn;
    if (outlineDrawn || !was || !frameReady || reduced) return setFadingOutline(false);
    setFadingOutline(true);
    const t = setTimeout(() => setFadingOutline(false), OUTLINE_FADE_MS);
    return () => clearTimeout(t);
  }, [outlineDrawn]); // eslint-disable-line react-hooks/exhaustive-deps

  // Measured again when the frame's width, the pane's size or the frame's nudge change, and as the canvas scrolls (its
  // onScroll), so the chip meets them in the same paint.
  const wrapShown = !!(url && initialSrc) || keptShown || !!leavingFrame;
  useLayoutEffect(measureScrollView, [viewport, zoom, frameH, size.w, size.h, nudge.x, nudge.y, wrapShown, layoutBand, footRoom]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!snapshot) return <div className="canvas" dir="ltr" />;

  // The frame shows a page the editor has not confirmed (one leaving, or one that never arrived): it takes no picks,
  // nothing is drawn on it, and it steps back. "Opening" is that, before anything has been reported wrong.
  // So does the frame on its way while the page it replaces stays on screen (#4508), the server's restart included.
  const staleFrame = ((runtime.state === 'ready' && !!url) || !!leavingFrame) && !frameReady && mode === 'edit';
  // A layout with no entry to show it on: the page left behind is covered, and out of the tab order with it.
  const noEntries = !!templateMode && !!state && !view?.route;
  const opening = staleFrame && !frameError && runtime.state === 'ready';
  // A page that is showing but threw is not "couldn't be previewed", while editing or in Preview: something on it went
  // wrong. Only while editing does a page that never opened say how long it was waited for.
  // What the page's error can be put down to, while it still holds: the same error, the change still History's newest
  // and undoable (not while the AI works), the component still in the project.
  const cause = issueCause && issueCause.message === frameError && !slowPage ? issueCause : null;
  const revertOffered =
    cause?.revert && snapshot?.history.canUndo && !snapshot.aiBusy && !snapshot.readOnly && stillNewest(snapshot.history, cause.revert.key)
      ? cause.revert
      : null;
  const sourceOffered = cause?.definitionId && snapshot?.state.components[cause.definitionId] ? cause.definitionId : null;
  /** What went wrong, under the bar's own words, naming the component it was put down to (#1526). */
  // A build error is named before the page has said it is ready too (#4509): its overlay may be all that arrived.
  const issueDetail =
    cause && (frameReady || cause.message === buildIssue.current) && !slowPage
      ? sourceOffered
        ? `${snapshot!.state.components[sourceOffered].name}: ${cause.message}`
        : cause.message
      : null;
  /** Load the page again, as Try again does. In Component Studio the preview is prepared again, from the project as it is now. */
  const restartPreview = () => {
    if (reverting) return;
    setRetrying(true);
    if (getState().definitionMode?.studio) setStudioRetry((n) => n + 1);
    else reloadFrame();
  };
  /** Undo the change the page broke after, then load the page again so it comes back without it. */
  const revertIssue = () => {
    const snap = getState().snapshot;
    if (retrying || reverting || !revertOffered || !snap) return;
    setReverting(true);
    void stepHistory(revertOffered.id, 'undo', 1, snap).then(
      (r) => {
        setReverting(false);
        if (!r.ok) return toast(r.error?.message ?? 'That change couldn’t be reverted.', 'error');
        setRetrying(true);
        if (getState().definitionMode?.studio) setStudioRetry((n) => n + 1);
        else reloadFrame();
      },
      (e: unknown) => {
        setReverting(false);
        toast(errorText(e), 'error');
      }
    );
  };
  /** The page stopped answering and was loaded again as often as it may be (#4510): Restart is left to the author. */
  const stalled = frameError === PREVIEW_STALLED;
  const issueText =
    (mode === 'edit' && slowPage && frameError) || stalled
      ? frameError
      : frameReady
        ? 'Something on this page didn’t work.'
        : 'This page couldn’t be previewed.';
  const z = zoom;
  const frameW = viewport * z;
  // Edges land on device pixels, so a 1px keyline at a fractional zoom is one crisp pixel, not two faint ones.
  const snap = (v: number) => Math.round(v * dpr) / dpr;
  const toBox = (r: Rect) => {
    const left = snap(r.x * z);
    const top = snap(r.y * z);
    return { left, top, width: snap((r.x + r.width) * z) - left, height: snap((r.y + r.height) * z) - top };
  };
  // The drop line keeps the same weight at any zoom (see dropLineBox), inside the part of the page the canvas shows
  // (`clip`, from the drag; the whole frame without one), so the place a drop takes is always seen (#904).
  const dropBox = (r: Rect, clip?: EdgeView | null) =>
    dropLineBox(toBox(r), clip ?? { left: 0, top: 0, right: frameW, bottom: frameH * z }, snap);
  // Text and other small parts get a few pixels of breathing room, so the outline (drawn inside its box) never
  // touches the glyphs. While editing everywhere, the component's own nodes are its parts; its root stands for
  // the whole design.
  const inDef = !!definitionMode && inDefinition(selection, definitionMode.definitionId);
  const defRoot =
    inDef && !selection!.instancePath.length && state?.components[definitionMode!.definitionId]?.tree?.rootIds[0] === selection!.nodeId;
  const isPart = !!selection?.instancePath.length || (inDef && !defRoot);
  // Text and links placed straight on the page get the same room as parts: the ring is drawn inside the box.
  const textKind = (ref: ElementRef | null) => !!ref && !!state && ['text', 'link'].includes(resolveRef(state, ref).node?.kind ?? '');
  const pad = isPart || textKind(selection) ? 6 : 0;
  // Text being typed in has its box only as wide as its ring (drawn inside, see Canvas.css): the ring keeps off the
  // words and the caret, and reaches no further onto the text beside it, such as an eyebrow set close above a heading
  // (#3768).
  const selPad = editing && pad ? 5 : pad;
  const selLabel = selection && state ? chromeLabel(state, selection) : '';
  // Only on the inserted element's own outline, and not once it is being moved or its text typed.
  const arriving = !!arrival && !!selection && arrival.key === refKey(selection) && !reorder && !editing;
  // Spacing handles sit on the selected box itself (not its outline's breathing room), while editing and not while
  // text is being typed, a block moved, the page resized or a component's design edited everywhere.
  const spaceDesc = selection ? descFor(selection) : null;
  // The canvas's Add buttons (#387), on the box of the selection and of what is hovered, each only on a box the page
  // measured for it (one copy: a repeated item's place would be every item's). Below one section and above the next
  // are one place, drawn once, the selection's first. While a list is open, only its own button is drawn, where it was.
  const addOwner: OwnerRef | null = templateMode ? templateOwner(templateMode) : pageId ? { kind: 'page', id: pageId } : null;
  // Whether the grip can drag the selection to another place on the page (see startMoveDrag): an element of the page's
  // own tree, inside a section, as the page shows it once.
  const canMoveSelection = (() => {
    const t =
      state &&
      mode === 'edit' &&
      !definitionMode &&
      !snapshot?.readOnly &&
      !snapshot?.aiBusy &&
      addOwner &&
      selection &&
      !selection.itemPath?.length &&
      !selection.instancePath.length
        ? structuralTarget(selection, { state })
        : null;
    if (!t || t.owner.kind !== addOwner!.kind || t.owner.id !== addOwner!.id || structuralLockWhy(state!, t)) return false;
    const tree = treeFor(state!, t.owner);
    return !!tree && !!findParent(tree, t.nodeId)?.parentId;
  })();
  // Content mode (#2403) adds nothing to a page: how it is arranged is protected.
  const addReady =
    mode === 'edit' &&
    !!state &&
    !!addOwner &&
    frameReady &&
    !staleFrame &&
    !stylesOpen &&
    !definitionMode &&
    !editing &&
    !reorder &&
    !resizing &&
    !insertDrop &&
    !dragging &&
    !snapshot?.readOnly &&
    !snapshot?.aiBusy &&
    !menu.isOpen &&
    !contentMode(snapshot);
  const measuredFor = (a: BridgeDesc | null, b: BridgeDesc | null) =>
    !!a &&
    !!b &&
    a.ctx === b.ctx &&
    a.node === b.node &&
    (a.items || '') === (b.items || '') &&
    (a.part || '') === (b.part || '') &&
    a.slot === b.slot;
  const device = viewport < 768 ? 'Phone' : viewport < 1024 ? 'Tablet' : 'Desktop';
  const scalePct = Math.round(z * 100);
  const customWidth = presetForWidth(viewport) === null;
  const fullLabel = (
    <>
      <b>{viewport}</b>&nbsp;px, {device.toLowerCase()}
      {scalePct !== 100 && `, ${scalePct}% zoom`}
    </>
  );
  const noteLabel = <>{device}</>;
  // One screen size styled alone (the preview size chose it): changes made on the canvas reach that size only. The
  // Inspector's Style jump says so while it shows; with it hidden the strip does, where the width label stands.
  const sizeStyled = mode === 'edit' && styleScope !== 'base' && !isContainerScope(styleScope);
  const styledWords = styleScope === 'wide' ? 'wide screens' : `${styleScope}s`;
  const scopeLabel = sizeStyled ? <>Styling {styledWords} only</> : null;
  // While the AI works, the page's copy waits: a question it asks would take over the message box, and the copy would
  // become the answer. A project open read-only takes no AI edits.
  const aiWorking = !!runStatus || turnOpen;
  const writeWithAi = (className: string) =>
    snapshot?.readOnly || !writesWithAi ? null : (
      <Tooltip
        state={
          aiWorking || runStatus === 'awaiting-input'
            ? aiRunning(runStatus, 'use this')
            : 'Opens the AI panel to paste copy for this page or describe what goes on it'
        }
      >
        <button className={className} disabled={aiWorking} onClick={() => pageId && writePageWithAi(pageId)}>
          <Sparkles /> <span>Write with AI</span>
        </button>
      </Tooltip>
    );
  // The strip offers the first steps when there is no room for the card, or on a page that has only its title.
  // What the page measured for the place a drag over Layers points at, while it still does (#4655).
  const treeShown = treeMark && treeDrop && treeMark.for === treeDrop ? treeMark : null;
  // Where a drag of something new would go between content, the same for a tile from Insert and an image from Assets.
  const between =
    insertDrop ??
    (imageDrop && {
      outline: imageDrop.list,
      line: imageDrop.line,
      refused: imageDrop.refused,
      surfaces: imageDrop.surfaces,
      clip: imageDrop.clip
    });
  /** Where a refusal's reason hangs (#652): from the top edge of the place it is about, outside it, so what the pointer
   *  carries (below and right of the pointer, inside the place) never covers it; below the place where the shown page
   *  has no room above it, and just inside the top of the part of the place that shows where it has room for neither.
   *  It starts at the place's start, or ends at its end where the shown page's edge is nearer, so it stays on screen
   *  however narrow the place; it is measured in its own type, and past about 400px, or the page's width, it wraps. */
  const reasonAt = (
    b: { left: number; top: number; width: number; height: number },
    text: string,
    clip?: EdgeView | null
  ): { style: React.CSSProperties; edge: 'above' | 'below' | 'inside' } => {
    const view = clip ?? { left: 0, top: 0, right: frameW, bottom: frameH * z };
    // The tag's glyph, gap and padding take 32px, each line 16px and its padding 6px; it stands 5px off the place.
    const most = Math.min(Math.max(b.width - 12, 400), view.right - view.left - 8);
    const wrapped = wrapLabel(text, most - 32);
    const width = Math.ceil(wrapped.widest) + 34;
    const need = wrapped.lines * 16 + 6 + 5 + 4;
    const edge = b.top - view.top >= need ? 'above' : view.bottom - (b.top + b.height) >= need ? 'below' : 'inside';
    const inset = edge === 'inside' ? 6 : 0;
    const top = edge === 'above' ? b.top : edge === 'below' ? b.top + b.height + 5 : Math.max(b.top, view.top) + inset;
    const left =
      b.left + inset + width <= view.right - 4
        ? Math.max(view.left + 4, b.left + inset)
        : Math.max(view.left + 4, Math.min(b.left + b.width - inset, view.right - 4) - width);
    return { edge, style: { top, left, width } };
  };
  // The empty slot under the pointer, among those lit, takes the place's filled name tag.
  const sameBox = (a: Rect | null | undefined, b: Rect) =>
    !!a && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;
  // The shared header or footer selected turns the canvas's marks green; placing something new on the page, which the
  // selection steps aside for, keeps the page's blue.
  const selShared = selection?.owner.kind === 'shell' && !definitionMode && !(insertDrop && !insertDrop.moving) && !imageDrop;

  /** After each commit of what CanvasChrome draws, which it makes without the canvas on a hover or scroll frame. */
  const chromeCommitted = () => {
    keepAddFocus();
    measureLabels();
    measureEmptyCard();
    markHoverOutlined();
  };
  // The page with what is laid over it: the frame and the picture kept of it, as this render has them.
  const frameBox = { width: viewport, height: frameH, transform: `scale(${z})` };
  const frameNode = (
    <>
      {/* The page shown before, kept on screen while the frame after it loads (#4508): the same frame, in the same
          place, so its page stays as it was drawn, out of reach and unheard (its reports are another session's). */}
      {leavingFrame && (
        <div key={leavingFrame.session} className="frame-leaving" style={frameBox} inert aria-hidden="true">
          <iframe
            name={leavingFrame.session}
            title="Website preview, leaving"
            src={leavingFrame.src}
            sandbox="allow-scripts allow-same-origin allow-forms"
            style={{ pointerEvents: 'none', colorScheme: frameScheme }}
            tabIndex={-1}
          />
        </div>
      )}
      {/* Keyed by the frame's session, so the frame becomes the one kept above when another replaces it. Out of sight
          while one is kept, and loading under it at full size. */}
      <div key={session} className="frame-box" style={leavingFrame ? { ...frameBox, opacity: 0 } : frameBox}>
        {/* Given its page once the preview has one to give: until then the box holds the place of the picture
            kept of it. */}
        {initialSrc && (
          <iframe
            ref={frameRef}
            name={session}
            title="Website preview"
            src={initialSrc}
            sandbox="allow-scripts allow-same-origin allow-forms"
            // While a drag runs, and while another page is on its way, picks on the page would act on what is leaving.
            style={{ pointerEvents: dragging || staleFrame || leavingFrame ? 'none' : undefined, colorScheme: frameScheme }}
            tabIndex={staleFrame || noEntries || leavingFrame ? -1 : undefined}
          />
        )}
      </div>
      {keptShown && standingBitmap && <KeptPage bitmap={standingBitmap} width={viewport} height={frameH} zoom={z} route={keptNow!.route} />}
    </>
  );
  /**
   * What is drawn over the page from where the page says its outlines are and what the pointer is over: the hover's
   * outline and name, the selection's outlines, chip and Add buttons, and the strip above the page they share. Both
   * change many times a second (every frame while the page scrolls), so only CanvasChrome reads them, and draws this
   * again for each change without the rest of the canvas (#3885). Bound again on each render of the canvas, so it
   * reads that render's state.
   */
  // The column grid as the page's sizes lay it out at the frame's width (#4514). Sizes the page measured at another width
  // (it has not caught up with a new preview width yet) are not drawn, except while the frame is being dragged wider or
  // narrower, when they are a frame behind at most. Never over a page that is opening or the picture standing in for one.
  const gridLayout =
    gridWanted && gridSizes && !staleFrame && !keptShown && !outlined && (!!resizing || Math.round(gridSizes.width) === viewport)
      ? columnGridLayout(viewport, gridSettings, gridSizes)
      : null;
  const chrome = ({
    hover,
    rects,
    spacing,
    slots: slotRects,
    marks: markBoxes,
    empty: emptyArea,
    stylePart,
    handleParts
  }: OverlayState) => {
    // The page's report must be for this selection: one from before it changed measured something else. A code
    // component's marked part is measured only where it declares a size or spacing of its own (#4900), and a report for
    // its placement, another part or another item of it is never one for the part.
    const spaceFor =
      !!spacing &&
      !!spaceDesc &&
      spaceDesc.slot === undefined &&
      spacing.desc.ctx === spaceDesc.ctx &&
      spacing.desc.node === spaceDesc.node &&
      spacing.desc.items === spaceDesc.items &&
      (spacing.desc.part ?? '') === (spaceDesc.part ?? '') &&
      (spacing.desc.partItem ?? '') === (spaceDesc.partItem ?? '');
    // The selection's own writing direction, from the page's report for it: its inside + goes in the trailing corner.
    const selRtl = spaceFor && !!spacing?.rtl;
    // Where the card goes, in page pixels: at the top of the empty page's room, below a header that covers its start.
    // Where the room or the frame is too short for it (scrolled away, a low window), the strip says it instead.
    const emptyAt = emptyArea && emptyArea.key === pageId ? Math.max(emptyArea.top, emptyArea.headerBottom) : null;
    // The room counts as the size asked for until the page reports it, so a change of zoom never swaps the card (and
    // the focus on its buttons) for the strip while the page catches up.
    const emptyEnd = emptyArea ? emptyArea.top + Math.max(emptyArea.height, emptyRoom) : 0;
    const emptyFits = emptyAt !== null && emptyAt * z + 24 + emptyCardH <= frameH * z && 24 + emptyCardH <= (emptyEnd - emptyAt) * z + 1;
    // While another page opens, what is outlined belongs to the page that is leaving: nothing is drawn on it.
    // A design's root no taller than a line or two of text (a note, a caption) is outlined a few pixels out, as its parts
    // are, so the ring drawn inside it never runs through its words: each edge on its own, between its words and those
    // of what is above and below it, and onto the pasteboard at the page's edge (lib/thin-outline). The page reports the
    // words of the first selected box, and of the hovered one; another copy keeps clear of its own box alone. A taller
    // root keeps its ring inside, as a placement does.
    const selWords = (rects.selWithin ?? []).map(toBox);
    const selNear = (rects.selNearby ?? []).map(toBox);
    const thinSel = (b: AddBox, i: number) => thinOutline(b, i ? [] : selWords, i ? [] : selNear, frameW, snap);
    const selBoxes =
      mode === 'edit' && !stylesOpen && !staleFrame
        ? rects.selected
            .map(toBox)
            .map((b, i) =>
              defRoot && !selPad
                ? thinSel(b, i).box
                : { left: b.left - selPad, top: b.top - selPad, width: b.width + selPad * 2, height: b.height + selPad * 2 }
            )
        : [];
    // A selected element with no height or no width (an empty container, a wrapper with nothing in it) is marked with a
    // hairline where it sits, in place of a ring it has no room for (#4515); the ring takes over once it has both. Told
    // apart by its size on the canvas before snapping, so a thin box never flips between the two as the page scrolls.
    // Text being typed in keeps the ring it is typed in.
    const selHair =
      selBoxes.length && !editing
        ? rects.selected.map((r) => hairlineBox(toBox(r), { width: r.width * z, height: r.height * z }, viewport * z))
        : [];
    // Where only some of the selection has a box of its own, the rest only marking where it sits.
    const selAnchored = selBoxes.length > 0 && rects.selected.some((r) => r.anchor);
    // A hovered part gets the same room as a selected one, so its outline does not jump when it is clicked.
    const hovDef = !!definitionMode && inDefinition(hover, definitionMode.definitionId);
    const hovRoot =
      hovDef && !hover!.instancePath.length && state?.components[definitionMode!.definitionId]?.tree?.rootIds[0] === hover!.nodeId;
    const hovPad = hover?.instancePath.length || textKind(hover) || (hovDef && !hovRoot) ? 6 : 0;
    // The hovered element's tag, as the page reports it: a code component's part has no node to tell its kind by.
    const hovTag = hover?.partId ? hoverChain.current?.find((d) => d.part === hover.partId)?.tag : undefined;
    // What the hover names is a leaf: text, a link, a picture, or a part of a component (whose own content is what it
    // shows). A leaf carries its name beside it, never over its words or its picture; a section or a group, inside.
    const hovLeaf =
      !!hover &&
      hover.slot === undefined &&
      (textKind(hover) || !!hover.instancePath.length || (!!state && resolveRef(state, hover).node?.kind === 'image'));
    const hovBoxes =
      mode === 'edit' && !staleFrame
        ? rects.hovered
            .map(toBox)
            .map((b) =>
              hovRoot && !hovPad
                ? thinOutline(b, (rects.within ?? []).map(toBox), (rects.nearby ?? []).map(toBox), frameW, snap).box
                : { left: b.left - hovPad, top: b.top - hovPad, width: b.width + hovPad * 2, height: b.height + hovPad * 2 }
            )
        : [];
    // A part of a repeated item selected on the page, and outlined there, already marks its item: the item stays
    // revealed, without a second outline.
    // One with no height shows where its line is in the frame, its top edge included.
    const selShown = rects.selected.some((r) => (r.height ? r.y + r.height > 0 && r.y < frameH : r.y >= 0 && r.y <= frameH));
    const revBoxes = mode === 'edit' && !staleFrame && !(selection?.itemPath?.length && selShown) ? rects.revealed.map(toBox) : [];
    // The part the Inspector's Style edits, each element of it: drawn only from a report measured for this selection
    // and this part, so a late one for the last never marks the wrong thing (#4179).
    const partBoxes =
      mode === 'edit' &&
      !stylesOpen &&
      !staleFrame &&
      stylePartShown &&
      stylePart &&
      stylePart.key === stylePartKey(descFor(selection), stylePartShown)
        ? stylePart.boxes.map(toBox)
        : [];
    const hovering = hover && !sameRef(hover, selection) && !reorder && !dragging && !menu.isOpen;
    const firstSel = selBoxes[0];
    // What the page draws of the selection's outline while it scrolls: the plain outline only, as drawn below (no repeated
    // items dimmed, nothing moved, placed, typed or arriving), and not while a control on it is in use.
    const plainInk =
      selBoxes.length > 0 &&
      !selHair.some(Boolean) &&
      !selAnchored &&
      !!selection &&
      !(selection.itemPath?.length && selBoxes.length > 1) &&
      !insertDrop &&
      !imageDrop &&
      !reorder &&
      !editing &&
      !arriving &&
      !adding &&
      !dragging &&
      !resizing;
    // A thin design root's outline goes out by as much as each of its edges is drawn here, measured unsnapped (and to the
    // half pixel) so the key stays the same while the page scrolls.
    const rawBox = (r: Rect): AddBox => ({ left: r.x * z, top: r.y * z, width: r.width * z, height: r.height * z });
    const thinEdges =
      plainInk && defRoot && !selPad && rects.selected[0]
        ? thinOutline(rawBox(rects.selected[0]), (rects.selWithin ?? []).map(rawBox), (rects.selNearby ?? []).map(rawBox), frameW).edges
        : null;
    const half = (v: number) => Math.round(v * 2) / 2;
    // A thin root's outline drawn out onto the pasteboard, past the page's side, would be cut where the page's document
    // ends if the page drew it: the editor keeps drawing that one itself while the page scrolls, gutter and all.
    const pastSides = !!thinEdges && pastPageSides(rawBox(rects.selected[0]), thinEdges, frameW);
    ghostKey.current =
      plainInk && !pastSides
        ? JSON.stringify({
            pad,
            z,
            dpr,
            shared: selection?.owner.kind === 'shell',
            defining: !!definitionMode,
            ...(thinEdges ? { edges: [thinEdges.top, thinEdges.right, thinEdges.bottom, thinEdges.left].map(half) } : {})
          })
        : null;
    // Only while the page's outline is drawn for what the editor would draw now: a change of zoom shows the editor's own
    // until the page has drawn the outline again for it.
    const inkPaged = plainInk && !!paged && paged === JSON.stringify([refKey(selection!), ghostKey.current]);
    // The selection's chip is parked in the strip above the page (see chipLeft). A collection layout's band is a row of
    // its own above that strip, so the chip always has the strip's whole width.
    const chipShown = !!firstSel && !!selection;
    // A drag reads and previews the box at the canvas's screen size, so it has no handles while a container width is
    // being edited: that width's value shows wherever the element sits in a container that wide, not where it is dragged.
    // The parts the selection's split handles name, as measured for it: a report for the one before draws nothing here.
    const splitParts = handleParts && handleParts.key === JSON.stringify(spaceDesc) ? handleParts.parts : null;
    // A code placement's own box is measured on its code's root element (the bridge's ownBoxOf); where the page gives no
    // report for it (its root lays out nothing either), only its dividers are drawn.
    const splitsOnly = !spaceFor && !!splitParts && Object.keys(splitParts).length > 0;
    // Where the handles are drawn: the box the page measured for them (a code placement's root element, which its wrapper's
    // outline may be larger than), else the selection's.
    const spaceRect = (spaceFor && spacing?.layout?.box) || rects.selected[0];
    const spaceShown =
      selBoxes.length > 0 &&
      (spaceFor || splitsOnly) &&
      !!state &&
      !editing &&
      !reorder &&
      !insertDrop &&
      !imageDrop &&
      !resizing &&
      !definitionMode &&
      !snapshot?.aiBusy &&
      !snapshot?.readOnly &&
      !isContainerScope(styleScope) &&
      !selectionLock(state, selection);
    /** What the canvas shows of the page, from the overlay's origin: the frame, less what the canvas has scrolled away. */
    const hintClip = () => {
      const c = shownFrame()?.clip;
      const w = viewport * z;
      const h = frameH * z;
      return c
        ? { left: Math.max(0, c.left), top: Math.max(0, c.top), right: Math.min(w, c.right), bottom: Math.min(h, c.bottom) }
        : { left: 0, top: 0, right: w, bottom: h };
    };
    /** Where a selected placement's Add button is drawn: on the selection's box, or on its own slot's (onSlot), once the
     *  page has measured that slot for it. */
    const selectedBox = (p: AddPoint): AddBox | null => {
      if (!p.onSlot) return toBox(rects.selected[0]);
      const d = selection ? descFor({ ...selection, slot: p.slot }) : null;
      const hit = slotRects.find((r) => measuredFor(r.desc, d));
      return hit ? toBox(hit.box) : null;
    };
    const addButtons: Array<{ p: AddPoint; box: AddBox; rtl?: boolean; own?: boolean }> = adding
      ? [{ p: adding.point, box: adding.box }]
      : !addReady
        ? []
        : [
            // Not on where a selection with no size sits (#4515): it has no box to add before, after or into. Its empty
            // copies, marked after the one with a box, leave that one's buttons as they were.
            ...(!rects.selected[0]?.anchor &&
            rects.selected.filter((r) => !r.anchor).length === 1 &&
            measuredFor(rectsFor.current.selected, spaceDesc)
              ? addPoints(state!, addOwner!, selection).flatMap((p) => {
                  const box = selectedBox(p);
                  return box ? [{ p, box, rtl: selRtl, own: true }] : [];
                })
              : []),
            ...(hovering && rects.hovered.length === 1 && measuredFor(rectsFor.current.hovered, descFor(hover))
              ? addPoints(state!, addOwner!, hover, true).map((p) => ({ p, box: toBox(rects.hovered[0]) }))
              : [])
          ].filter((b, i, all) => all.findIndex((o) => o.p.key === b.p.key) === i);
    // The shared header's boxes as the page shows them now: an edge's Add button keeps off them (see placeAdd).
    const headerBoxes = rects.headers.map(toBox);
    // The page's own elements are neither outlined nor named on the shared header (#1315): one scrolled under a header
    // that stays in view shows its outline only where the element shows. The header's own elements are outlined whole.
    // Told by what the boxes were measured for (a part of a header placement can be a component's in Edit Everywhere),
    // not what is picked now: until the page measures a new pick, the boxes drawn are still the last one's.
    const headerOwned = (desc: BridgeDesc | null, ref: ElementRef | null) =>
      desc ? inHeader(desc.ctx) : ref?.owner.kind === 'shell' && ref.owner.id === 'header';
    const selHeaders = rects.front || headerOwned(rectsFor.current.selected, selection) ? [] : headerBoxes;
    const hovHeaders = headerOwned(rectsFor.current.hovered, hover) ? [] : headerBoxes;
    // Whether the selection shows enough of itself to be worked on beside its fields: of the room the canvas shows below
    // a header that stays in view, at least three quarters of what it could fill (all of a short one, most of the room
    // for one taller than it), and as much across the part of the frame in view, which a zoom past Fit scrolls sideways.
    // Less, the selection's toolbar offers Show, which brings it back.
    const sideView = { left: Math.max(0, scrollView?.left ?? 0), right: Math.min(frameW, scrollView?.right ?? frameW) };
    const selUseful = (() => {
      const r = rects.selected[0];
      if (!r) return selShown;
      const b = toBox(r);
      const viewTop = Math.max(0, scrollView?.top ?? 0);
      const viewBottom = Math.min(frameH * z, scrollView?.bottom ?? frameH * z);
      // A box with no height (an empty line) or no width is still somewhere across the frame: one scrolled out of
      // sight sideways offers Show as any other does (seenAcross takes a zero width as a line that is in view or not).
      // Down the page, its line shows only in the room the canvas shows and clear of a header that stays in view, where
      // its hairline is cut away: one under the header has no mark to see, so it offers Show too.
      if (!r.height)
        return selShown && lineShown(selHair[0] ?? b, { top: viewTop, bottom: viewBottom }, selHeaders) && seenAcross(b, sideView);
      const roomTop = shownTop({ left: b.left, top: viewTop, width: b.width, height: 0 }, selHeaders);
      const seen = Math.min(b.top + b.height, viewBottom) - Math.max(shownTop(b, selHeaders), viewTop);
      return seen >= 0.75 * Math.min(b.height, viewBottom - roomTop) && seenAcross(b, sideView);
    })();
    // A container's own Add button keeps off the header too (#5224), unless the container is the header's own, or one
    // drawn in front of it, which holds its button where it shows.
    const placedAdds = placeAdds(
      addButtons.map((b) => ({
        ...b,
        key: b.p.key,
        side: b.p.side,
        ...(b.p.side === 'inside' ? { headers: b.own ? selHeaders : hovHeaders } : {})
      })),
      { width: frameW, height: frameH * z },
      headerBoxes,
      adding?.at
    );
    // The grip on the selection's outline (#4074): the selection picked up where it is, as by the toolbar's grip parked
    // in the strip above the page (onGrip), at its outline's leading top corner (see placeMoveGrip), clear of the Add
    // buttons and of a header that stays in view. Only on one box measured for this selection (a repeated item's part
    // shows on every item, and a grip on one would read as moving that one), and only while nothing else is in hand.
    const frameName = state && selection ? selectedFrameLabel(state, resolveRef(state, selection).node) : null;
    const placeGrip =
      firstSel &&
      selBoxes.length === 1 &&
      // Not on an anchor that only marks where a selection with no box of its own sits (#4515): it moves by the arrows.
      !rects.selected[0]?.anchor &&
      selection &&
      state &&
      !selection.itemPath?.length &&
      frameReady &&
      !editing &&
      !reorder &&
      !insertDrop &&
      !resizing &&
      !imageDrop &&
      !dragging &&
      !adding &&
      !menu.isOpen &&
      !snapshot?.readOnly &&
      !snapshot?.aiBusy &&
      measuredFor(rectsFor.current.selected, descFor(selection)) &&
      gripOffered(
        structure,
        state,
        selection,
        siblings(state, structuralTarget(selection)),
        canMoveSelection,
        layerSet ? liveGroup() : null
      )
        ? (handles: AddBox[]) =>
            placeMoveGrip(
              firstSel,
              // The part of the frame the canvas shows (a frame larger than the canvas runs on under the panels beside it).
              {
                left: Math.max(0, scrollView?.left ?? 0),
                right: Math.min(frameW, scrollView?.right ?? frameW),
                top: Math.max(0, scrollView?.top ?? 0),
                bottom: Math.min(frameH * z, scrollView?.bottom ?? frameH * z)
              },
              selRtl,
              // The selection's own Add buttons only: the hover's come and go as the pointer travels to the grip, which
              // stays where it is under the pointer (and under them). A header that stays in view keeps it off its whole
              // height beside it too, where the outline it would stand by is hidden. The spacing handles as drawn (see
              // OutlineGrip): they go round each other along their edges.
              [
                ...selHeaders.map((h) => ({ ...h, left: h.left - MOVE_GRIP, width: h.width + MOVE_GRIP * 2 })),
                ...handles,
                // The name written in an empty container's frame (#4942): the grip keeps off it, and off the edge above it.
                ...(frameName === null ? [] : emptyLabelAvoid(firstSel, labelWidth(frameName), z, selRtl)),
                ...placedAdds.filter((a) => a.own).map(({ at }) => ({ left: at.left - 16, top: at.top - 16, width: 32, height: 32 }))
              ],
              // The words in and around the selection, as the page measured them for it: the grip never covers a letter.
              [...selWords, ...selNear]
            )
        : null;
    // The toolbar already gives the width, the preset and the zoom with the scale it draws at (#2887): the label adds
    // only what it does not, the screen size a width between the presets is laid out for, beside a parked chip if that
    // fits. While the frame is being resized it always shows the live width in full. What the strip says on its left (a
    // page opening, a section moving) never takes the room the label needs.
    // The toolbar's part of the strip: what the canvas shows, short of the open panels' seams (seamReach).
    const chipView = scrollView && {
      ...scrollView,
      left: scrollView.left + seamReach.left,
      right: Math.max(scrollView.left + seamReach.left, scrollView.right - seamReach.right)
    };
    // The size styled alone, with the Inspector hidden, is said wherever the selection's toolbar is, however little
    // room the strip has: on the strip when the toolbar leaves room for it; else on the pasteboard beside the page, at
    // the strip's height, where the canvas shows enough of it; else on the strip all the same, the toolbar giving way to
    // it (`scopeReserve`: the toolbar is kept to the rest of the strip, and steps down to its compact forms to fit).
    // Decided from the frame and the canvas alone, never from the toolbar's width, which the room it is left changes.
    const scopeWanted = sizeStyled && !inspectorShown && !resizing;
    // The strip as the canvas shows it, from the frame's left: where it starts, and where the frame's part of it ends
    // (short of the frame's end where the canvas cuts it off, so what is said there stays in view).
    const stripFrom = Math.max(0, chipView?.left ?? 0);
    const frameEnd = Math.max(stripFrom, Math.min(frameW, chipView?.right ?? frameW));
    // A frame that shows less of the strip than the toolbar's full form takes (a phone at a small zoom) lends it the
    // pasteboard beside the page, on both sides, as far as the canvas shows, so its name and actions are not squeezed off
    // a strip with room to spare beside it. So does one that leaves the toolbar's compact form (chipLeastW) too little
    // beside the size styled alone, where that has no room beside the page. The size styled alone then goes at the end
    // of that longer strip, not beside the page.
    const pasteFrom = (chipView?.left ?? 0) + SCOPE_BESIDE_GAP;
    const pasteEnd = (chipView?.right ?? frameW) - SCOPE_BESIDE_GAP;
    const besideRoom = labelW.scope + 2 * SCOPE_BESIDE_GAP;
    const besideSide: 'right' | 'left' | null =
      (scrollView?.right ?? frameW) - frameW >= besideRoom ? 'right' : -(scrollView?.left ?? 0) >= besideRoom ? 'left' : null;
    const frameRoom = frameEnd - stripFrom;
    const lent =
      (pasteEnd > frameEnd || pasteFrom < stripFrom) &&
      (frameRoom < CHIP_ROOM || (scopeWanted && !besideSide && frameRoom - labelW.scope - 12 < chipLeastW));
    const toolbarFrom = lent ? Math.min(stripFrom, pasteFrom) : stripFrom;
    const stripEnd = lent ? Math.max(frameEnd, pasteEnd) : frameEnd;
    const scopeBeside = !scopeWanted || lent ? null : besideSide;
    const stripView = stripEnd - toolbarFrom;
    const scopeReserve = scopeWanted && !scopeBeside && stripView - labelW.scope - 12 >= chipLeastW ? labelW.scope + 12 : 0;
    // The toolbar's own stretch of the strip: from its start to its end, short of what the size styled alone keeps there.
    const toolbarWidth = stripEnd - scopeReserve;
    const toolbarView = chipView && { ...chipView, right: Math.max(chipView.left, toolbarWidth) };
    const chipEnd =
      chipShown && !reorder && !resizing && !insertDrop && !imageDrop && firstSel
        ? chipLeft(firstSel.left, chipW, toolbarWidth, toolbarView, toolbarFrom) + chipW + 12
        : 0;
    // The first page's progress over the picture standing in for it keeps its least room (StartupProgress).
    const leftEnd = chipEnd || (stripLeftW ? stripLeftW + 12 : 0) || (keptShown && progress ? PROGRESS_LEAST + 12 : 0);
    // The size styled alone says more than a custom width's screen size, which it implies.
    const labelMode = resizing
      ? 'full'
      : scopeWanted && (scopeReserve || leftEnd + labelW.scope <= stripEnd)
        ? 'scope'
        : scopeBeside
          ? 'beside'
          : customWidth && leftEnd + labelW.note <= frameEnd
            ? 'note'
            : 'gone';
    // Where the label on the strip ends: the size styled alone at the strip's end, beside the toolbar; what describes
    // the frame (its width, its screen size) at the frame's end as the canvas shows it.
    const labelEnd = labelMode === 'scope' ? stripEnd : frameEnd;
    const stripRoom = Math.max(
      80,
      labelEnd -
        (resizing ? labelW.short : labelMode === 'scope' ? labelW.scope : labelMode === 'beside' ? 0 : customWidth ? labelW.note : 0) -
        12
    );
    // Not while the first page is on its way: its actions would be out of reach (the frame is inert under the outline).
    const stripStart =
      !staleFrame &&
      !outlined &&
      !resizing &&
      !reorder &&
      !insertDrop &&
      !imageDrop &&
      !chipShown &&
      ((emptyPage && emptyAt !== null && !emptyFits) || titleOnly);
    return {
      ghost: ghostKey.current,
      node: (
        <>
          {/* The strip above the page: what the page is doing on the left, its screen size on the right. */}
          {opening && !outlined && !resizing && !templateMode && (
            <div className="frame-status" ref={stripLeft} style={{ maxWidth: stripRoom }} aria-hidden="true">
              <Spinner decorative />
              <span>Opening {(studioView && studioDef?.name) ?? view?.title ?? 'the page'}…</span>
            </div>
          )}
          {noEntries && state && templateMode && <TemplateNoEntries state={state} mode={templateMode} readOnly={!!snapshot?.readOnly} />}
          <Tooltip
            label={
              labelMode === 'full' || labelMode === 'gone'
                ? undefined
                : labelMode === 'scope' || labelMode === 'beside'
                  ? `Style changes go to ${styledWords} only, as the preview size chose`
                  : scalePct !== 100
                    ? `${viewport} px wide, shown at ${scalePct}%`
                    : `${viewport} px wide, shown at actual size`
            }
          >
            <div
              className={`frame-width-label${labelMode === 'gone' ? ' gone' : ''}${labelMode === 'beside' ? ` beside-${scopeBeside}` : ''}${resizing ? ' live' : ''}`}
              // On the strip, it ends where the strip does as the canvas shows it (labelEnd), never off the canvas's edge.
              style={labelMode === 'beside' || labelEnd === frameW ? undefined : { insetInlineEnd: frameW - labelEnd }}
            >
              {labelMode === 'full' && fullLabel}
              {labelMode === 'note' && noteLabel}
              {(labelMode === 'scope' || labelMode === 'beside') && scopeLabel}
            </div>
          </Tooltip>
          <span className="frame-width-label measure" ref={labelMeasure} aria-hidden="true">
            <span>
              <b>{viewport}</b>&nbsp;px
            </span>
            <span>{fullLabel}</span>
            <span>{noteLabel}</span>
            <span>{scopeLabel ?? 'Styling phones only'}</span>
          </span>
          {/* A chip parked in the strip (the shared header selected) takes the strip; Layers keeps its own Add sections. */}
          {stripStart && (
            <div className="frame-status empty" ref={stripLeft} style={{ maxWidth: stripRoom }} data-testid="canvas-start-strip">
              <span>{emptyPage ? 'This page has no sections yet' : 'Start this page'}</span>
              <button className="link-btn" onClick={openInsertSearch}>
                <Plus /> <span>Add a section</span>
              </button>
              {writeWithAi('link-btn')}
            </div>
          )}
          {insertDrop && (
            <div
              className={`ov-moving ov-placing${insertDrop.refused ? ' refused' : ''}`}
              ref={stripLeft}
              style={{ maxWidth: stripRoom }}
              data-testid="insert-drop-label"
            >
              {insertDrop.refused ? <Ban /> : insertDrop.moving ? <GripVertical /> : <Plus />}
              <span className="what">{insertDrop.label}</span>
              <span className="sr-only">, </span>
              <span className="hint">Esc to cancel</span>
            </div>
          )}
          {imageDrop && (
            <div
              className={`ov-moving ov-placing${imageDrop.refused ? ' refused' : imageDrop.idle ? ' idle' : ''}`}
              ref={stripLeft}
              style={{ maxWidth: stripRoom }}
              data-testid="image-drop-label"
            >
              {imageDrop.refused ? <Ban /> : <Image />}
              <span className="what">{imageDrop.label}</span>
              <span className="sr-only">, </span>
              <span className="hint">Esc to cancel</span>
            </div>
          )}
          {reorder && firstSel && (
            <div
              className={`ov-moving${reorder.refused ? ' refused' : ''}`}
              ref={stripLeft}
              style={{ maxWidth: stripRoom }}
              aria-hidden="true"
            >
              {reorder.refused ? <Ban /> : <GripVertical />}
              <span className="what">{reorder.refused ? `Can’t move ${reorder.name} here` : `Moving ${reorder.name}`}</span>
              <span className="hint">Esc to cancel</span>
            </div>
          )}
          {/* Before the page in the order Tab takes (#4151), so the selection's toolbar and its Add buttons are reached from
              the canvas without passing through every link on the page. Drawn over it all the same (its z-index). */}
          <div className={`overlay-layer${inkPaged ? ' paged' : ''}`}>
            <div className="overlay-clip">
              {/* The column grid (#4514), under everything else: the page's chrome is drawn over it. */}
              {gridLayout && (
                <ColumnGridOverlay
                  layout={gridLayout}
                  color={gridSettings.color}
                  opacity={gridSettings.opacity}
                  numbers={gridSettings.numbers}
                  scale={z}
                  snap={snap}
                />
              )}
              {/* The others in a live session, under everything of the editor's own. */}
              {!staleFrame && peerMarks.marks.length > 0 && marksOnFrame() && (
                <PeerMarks marks={peerMarks.marks} boxes={markBoxes} toBox={toBox} width={frameW} height={frameH * z} />
              )}
              {!staleFrame && marksOnFrame() && <LivePeerCursors boxes={markBoxes} toBox={toBox} width={frameW} height={frameH * z} />}
              {!staleFrame && marksOnFrame() && <OwnCursorChat boxes={markBoxes} toBox={toBox} width={frameW} height={frameH * z} />}
              {/* Under the rest of the editor's marks, so a hover's name, an Add button or a spacing handle it meets keeps
                  its press. */}
              {placeGrip && <OutlineGrip place={placeGrip} onGrip={onGrip} />}
              {hovering &&
                hovBoxes.map((b, i) => (
                  <div key={`h${i}`} className="ov-box ov-hover" style={{ ...b, clipPath: headerClip(hovHeaders, b) }} />
                ))}
              {revBoxes.map((b, i) => (
                <div key={`r${i}`} className="ov-box ov-revealed" style={{ ...b, clipPath: headerClip(selHeaders, b) }} />
              ))}
              {/* Placing something new, the selection steps aside: the marks are where it goes, not what is picked. */}
              {!(insertDrop && !insertDrop.moving) &&
                !imageDrop &&
                selBoxes.map((b, i) => {
                  const hair = selHair[i];
                  const drawn = hair ?? b;
                  return (
                    // The arrival cue's box is a new one, so the next insertion's cue starts from its beginning. A hairline
                    // keeps its key, so the ring takes its place when the element gains a size (#4515).
                    <div
                      key={i === 0 && arriving && !hair ? `s0-${arrival.n}` : `s${i}`}
                      className={`ov-box ov-selected${hair ? ' hairline' : ''}${i > 0 && selection?.itemPath?.length ? ' dim' : ''}${i === 0 && (reorder || insertDrop?.moving) ? ' moving' : ''}${i === 0 && editing ? ' editing' : ''}${i === 0 && arriving && !hair ? ' arriving' : ''}${inkPaged ? ' paged' : ''}`}
                      style={{ ...drawn, clipPath: headerClip(selHeaders, drawn) }}
                    />
                  );
                })}
              {/* Over the selection's ring, so a part as large as the placement (its container) still shows apart from it. */}
              {partBoxes.map((b, i) => (
                <div key={`p${i}`} className="ov-box ov-style-part" style={{ ...b, clipPath: headerClip(selHeaders, b) }} />
              ))}
              {/* The hovered element's name, in a box of its own after the outlines of the selection and its parts, so
                  none of them is drawn across it (#4940). */}
              {hovering &&
                hovBoxes.slice(0, 1).map((b) => {
                  // A tall container carries its name inside its top-left corner (kept in view when its top has
                  // scrolled out of the page); a short element, and a leaf of any height (text, a button, a picture),
                  // whose content the name would cover, above it, or below when it sits at the top of the page (#905).
                  // A leaf with no room either side (as tall as the visible page) keeps it inside, so it is still shown.
                  const tall = b.height >= TAG_TALL && (!hovLeaf || (b.top < 24 && b.top + b.height + 20 > frameH * z));
                  // Near the page's right edge the name is anchored to the element's right, so the page edge never cuts it.
                  const nearEdge = b.left + TAG_MAX_W > frameW && b.left + b.width > frameW / 2;
                  // Kept off the header too: below it, inside the part of the element that shows, or not shown.
                  const placed = !tagHidden ? tagPlace(b, tall, hovHeaders, nearEdge) : null;
                  // Only where the whole name fits: a tab that would show as a sliver at the frame's foot, or inside a
                  // box too narrow for a readable name, is left out and the outline stands alone.
                  const tagTop =
                    placed?.at === 'inside' ? b.top + placed.top : placed?.at === 'below' ? b.top + b.height - 2 : b.top + 2 - TAG_H;
                  const span = Math.min(b.left + b.width, frameW) - Math.max(b.left, 0) - 2;
                  const fits =
                    placed && (tagTop < 0 || tagTop + TAG_H > frameH * z || (placed.at === 'inside' && span < 48)) ? null : placed;
                  // Outside its element, kept off the text and pictures around it too: at the other end of that edge, or
                  // on the other side (#4940).
                  const beside =
                    fits && fits.at !== 'inside' && state && hover
                      ? tagBeside(
                          b,
                          tagWidth(chromeLabel(state, hover)),
                          { at: fits.at, right: nearEdge },
                          { width: frameW, height: frameH * z },
                          hovHeaders,
                          (rects.nearby ?? []).map(toBox),
                          // The Add buttons, 22px dots centred where they are placed.
                          placedAdds.map(({ at }) => ({ left: at.left - 11, top: at.top - 11, width: 22, height: 22 }))
                        )
                      : null;
                  // Inside a container, kept off its own words and pictures too: the other corner of its top, a corner of
                  // its foot, or no name at all, the outline standing alone. A leaf kept inside (no room either side)
                  // is all content, so it keeps its corner.
                  const insideAt =
                    fits?.at === 'inside' && !hovLeaf && state && hover
                      ? tagInside(
                          b,
                          Math.min(TAG_MAX_W, tagWidth(chromeLabel(state, hover))),
                          { top: fits.top, right: nearEdge },
                          { width: frameW, height: frameH * z },
                          hovHeaders,
                          (rects.within ?? []).map(toBox),
                          placedAdds.map(({ at }) => ({ left: at.left - 11, top: at.top - 11, width: 22, height: 22 }))
                        )
                      : undefined;
                  const place = beside
                    ? { at: beside.at }
                    : insideAt
                      ? { at: 'inside' as const, top: insideAt.top }
                      : insideAt === null
                        ? null
                        : fits;
                  const right = beside ? beside.right : insideAt ? insideAt.right : nearEdge;
                  const inside = place?.at === 'inside';
                  // A tab on the outline: its edge lies on the outline's inner (coloured) keyline, 1px in from the box,
                  // so the two read as one line. Inside, it hangs from the top edge (or, kept in view under a header,
                  // from the side edge alone: pinned); outside, it stands on the top edge or hangs from the bottom one.
                  const pinned = place?.at === 'inside' && place.top > 1;
                  // A part flush with the frame's edge is outlined a few pixels past it: the tab keeps inside the frame.
                  const side = right
                    ? { left: 'auto', right: Math.max(1, b.left + b.width - frameW + 1) }
                    : { left: Math.max(1, 1 - b.left) };
                  // Never wider than the frame leaves on its side (nor, inside, than its own box), so a long name ends
                  // in an ellipsis, not at an edge.
                  const room = Math.min(TAG_MAX_W, inside ? span : outsideRoom(b, right, frameW));
                  const tagAt = {
                    ...side,
                    maxWidth: room,
                    top: place?.at === 'inside' ? place.top : place?.at === 'above' ? 2 - TAG_H : b.height - 2
                  };
                  const tagClass = `ov-label${inside ? (pinned ? ' pinned' : '') : place?.at === 'above' ? ' outside' : ' outside below'}${right ? ' right' : ''}`;
                  return (
                    place && (
                      <div key="name" className="ov-box ov-hover-name" style={{ ...b, clipPath: headerClip(hovHeaders, b) }}>
                        {/* Outside its element the name is hoverable (WCAG 1.4.13): the pointer can rest on it without the
                            hover moving on, and a click there selects what it names, as a click on the element would. */}
                        <span
                          className={tagClass}
                          style={tagAt}
                          onClick={
                            inside
                              ? undefined
                              : () => {
                                  overTag.current = false;
                                  pagePick();
                                  if (hover) selectOnPage(hover, clickPickPanel(getState()) ?? {});
                                }
                          }
                          onPointerEnter={() => (overTag.current = true)}
                          onPointerLeave={leaveHoverChrome}
                        >
                          {state && hover && (
                            <>
                              {kindIcon(state, hover, hovTag)}
                              <span className="ov-label-text">{chromeLabel(state, hover)}</span>
                            </>
                          )}
                        </span>
                      </div>
                    )
                  );
                })}
              {placedAdds.map(({ p, box, at }) => {
                const label = pointLabel(p);
                return (
                  <span key={p.key} className="ov-add-at">
                    {/* Below a bottom edge's +, on the side the new section lands. */}
                    <Tooltip label={label} side={p.side === 'after' ? 'bottom' : undefined}>
                      <button
                        type="button"
                        className={`ov-add ${p.side}`}
                        style={at}
                        aria-label={label}
                        aria-haspopup="dialog"
                        aria-expanded={!!adding}
                        data-testid="canvas-add"
                        data-side={p.side}
                        data-node={p.nodeId}
                        data-slot={p.slot}
                        onPointerEnter={() => (overTag.current = true)}
                        onPointerLeave={leaveHoverChrome}
                        onFocus={() => (addFocused.current = true)}
                        onBlur={(e) => {
                          addFocused.current = false;
                          // Gone with its focus (its hover moved on): focus goes to the canvas, as below.
                          const el = e.currentTarget;
                          requestAnimationFrame(() => {
                            const a = document.activeElement;
                            if (!el.isConnected && (!a || a === document.body)) canvasRef.current?.focus({ preventScroll: true });
                          });
                        }}
                        onClick={(e) => (adding ? closeAdd(true) : openAdd(p, e.currentTarget, at, box))}
                      >
                        <Plus aria-hidden="true" />
                      </button>
                    </Tooltip>
                    {/* Where it lands, shown while the button is pointed at, focused or open: the edge it adds at, or the box it adds into. */}
                    {p.side === 'inside' ? (
                      <span className="ov-add-mark zone" style={box} aria-hidden="true" />
                    ) : underHeader(p.side === 'before' ? box.top : box.top + box.height, box, headerBoxes) ? null : (
                      <span
                        className="ov-add-mark line"
                        style={{ left: box.left, top: p.side === 'before' ? box.top : box.top + box.height, width: box.width }}
                        aria-hidden="true"
                      />
                    )}
                  </span>
                );
              })}
              {/* A Style panel spacing row's sides, under the handles: on a code component's part too, which the page measures
                  where it declares a size or spacing of its own (#4900). */}
              {selBoxes.length > 0 && spaceFor && !!state && !reorder && !dragging && (
                <SpacingHints
                  state={state}
                  selection={selection!}
                  box={toBox(spaceRect)}
                  clipNow={hintClip}
                  scroller={scrollRef.current}
                  spacing={spacing!}
                  zoom={z}
                  viewport={viewport}
                  studio={studioView?.definitionId ?? null}
                />
              )}
              {spaceShown && (
                <SpacingHandles
                  // A drag belongs to one selection, at one size, zoom and page: any change ends it.
                  key={JSON.stringify([
                    session,
                    pageId,
                    refKey(selection!),
                    selection!.partId ?? '',
                    selection!.itemPath ?? [],
                    styleScope,
                    viewport,
                    z
                  ])}
                  state={state!}
                  selection={selection!}
                  desc={spaceDesc!}
                  box={toBox(spaceRect)}
                  frame={{ width: viewport * z, height: frameH * z }}
                  adds={placedAdds.map((a) => a.at)}
                  spacing={splitsOnly ? noSpacing(spaceDesc!) : spacing!}
                  splitsOnly={splitsOnly}
                  zoom={z}
                  post={post}
                  measureSpace={measureSpace}
                  onDragging={setDragging}
                  focusCanvas={() => canvasRef.current?.focus({ preventScroll: true })}
                  pageBehind={pageBehind}
                  applied={applied}
                  avoid={placedAdds.filter((a) => a.own).map(({ at }) => ({ x: at.left, y: at.top }))}
                  // Widths and dividers snap to the column grid only while it is drawn and Snap to grid is on (#4901).
                  snapGrid={gridSettings.snap ? gridLayout : null}
                  // Only as measured for this selection: a report for the one before never draws its dividers here.
                  handleParts={splitParts}
                  // Where the selection's outline shows: the part of the frame the canvas shows, less a header that stays
                  // in view over it. A handle is pressed only there.
                  view={{
                    left: Math.max(0, scrollView?.left ?? 0),
                    right: Math.min(frameW, scrollView?.right ?? frameW),
                    top: Math.max(0, scrollView?.top ?? 0),
                    bottom: Math.min(frameH * z, scrollView?.bottom ?? frameH * z),
                    covers: selHeaders
                  }}
                  // What the canvas shows across, pasteboard included, short of the panels' seams: where a readout too
                  // wide for a narrow page is read beside it.
                  pasteboard={
                    scrollView
                      ? {
                          left: scrollView.left + seamReach.left,
                          right: Math.max(scrollView.left + seamReach.left, scrollView.right - seamReach.right)
                        }
                      : undefined
                  }
                />
              )}
              {reorder?.refused &&
                (() => {
                  // Why a gap among its siblings can't take it, at the gap (the place a line would be).
                  const why = 'Its Order style keeps it out of here at this size.';
                  const r = reasonAt(dropBox(reorder.refused, reorder.clip), why, reorder.clip);
                  return (
                    <div className={`ov-drop-reason ${r.edge}`} style={r.style}>
                      <Ban aria-hidden="true" />
                      <span>{why}</span>
                    </div>
                  );
                })()}
              {reorder?.line &&
                (() => {
                  const d = dropBox(reorder.line, reorder.clip);
                  return (
                    <div
                      className={`ov-drop${d.vertical ? ' vertical' : ''}`}
                      style={{ left: d.left, top: d.top, width: d.width, height: d.height }}
                      role="presentation"
                    />
                  );
                })()}
              {between?.surfaces.map((sf) => (
                <div
                  key={sf.key}
                  className={`ov-box ov-slot-surface${!between.refused && sameBox(between.outline, sf.box) ? ' aimed' : ''}`}
                  style={toBox(sf.box)}
                  data-testid="insert-slot-surface"
                  data-slot={sf.label}
                >
                  <span>{sf.label}</span>
                </div>
              ))}
              {between?.outline && (
                <div
                  className={`ov-box ov-drop-target${between.refused ? ' refused' : ''}`}
                  style={toBox(between.outline)}
                  data-testid="insert-drop-target"
                />
              )}
              {between?.outline &&
                between.refused &&
                (() => {
                  // Why it can't go here, said at the place itself while the drag holds it (#652).
                  const r = reasonAt(toBox(between.outline), between.refused, between.clip);
                  return (
                    <div className={`ov-drop-reason ${r.edge}`} style={r.style} data-testid="insert-drop-reason">
                      <Ban aria-hidden="true" />
                      <span>{between.refused}</span>
                    </div>
                  );
                })()}
              {imageDrop?.outline && (
                <div className="ov-box ov-image-drop" style={toBox(imageDrop.outline)} data-testid="image-drop-target" />
              )}
              {between?.line &&
                (() => {
                  const d = dropBox(between.line, between.clip);
                  return (
                    <div
                      className={`ov-drop${d.vertical ? ' vertical' : ''}`}
                      style={{ left: d.left, top: d.top, width: d.width, height: d.height }}
                      role="presentation"
                      data-testid="insert-drop-line"
                    />
                  );
                })()}
              {/* The place a drag over Layers points at (#4655): its list's outline, at least 4px tall so an empty row
                  shows, and the line at its gap. */}
              {treeShown?.outline && (
                <div
                  className={`ov-box ov-drop-target${treeShown.for.refused ? ' refused' : ''}`}
                  style={toBox(
                    treeShown.outline.height * z < 4
                      ? { ...treeShown.outline, y: treeShown.outline.y - 2 / z, height: 4 / z }
                      : treeShown.outline
                  )}
                  data-testid="tree-drop-target"
                />
              )}
              {treeShown?.line &&
                (() => {
                  const d = dropBox(treeShown.line, treeShown.clip);
                  return (
                    <div
                      className={`ov-drop${d.vertical ? ' vertical' : ''}`}
                      style={{ left: d.left, top: d.top, width: d.width, height: d.height }}
                      role="presentation"
                      data-testid="tree-drop-line"
                    />
                  );
                })()}
            </div>
            {emptyPage && !staleFrame && emptyFits && (
              <div className="canvas-empty" style={{ top: emptyAt! * z + 24 }}>
                <div
                  className="canvas-card empty-card"
                  ref={emptyCardRef}
                  role="group"
                  aria-labelledby="canvas-empty-title"
                  data-testid="canvas-empty-page"
                >
                  <h3 id="canvas-empty-title">This page has no sections yet</h3>
                  <p>
                    {snapshot?.readOnly || !writesWithAi
                      ? 'Add a first section to start building it.'
                      : 'Add a first section, or write it with AI.'}{' '}
                    Visitors never see this note.
                  </p>
                  <div className="empty-actions">
                    <button className="btn btn-primary" onClick={openInsertSearch}>
                      <Plus /> Add a section
                    </button>
                    {writeWithAi('btn')}
                    <PasteHere className="btn" />
                  </div>
                </div>
              </div>
            )}
            {firstSel && selection && state && chipShown && !reorder && !insertDrop && !resizing && !imageDrop && (
              <SelectionChip
                box={firstSel}
                // Its stretch of the strip (toolbarWidth): short of the end the size styled alone keeps (scopeReserve),
                // which the toolbar stays clear of, stepping down to its compact forms where that leaves it too little.
                frameWidth={toolbarWidth}
                view={toolbarView}
                from={toolbarFrom}
                name={defRoot ? state.components[definitionMode!.definitionId].name : selLabel}
                icon={kindIcon(state, selection)}
                parent={
                  isPart && !definitionMode
                    ? chromeLabel(state, {
                        owner: selection.owner,
                        instancePath: selection.instancePath.slice(0, -1),
                        nodeId: selection.instancePath[selection.instancePath.length - 1]
                      })
                    : null
                }
                repeats={selBoxes.length}
                item={itemStep(state, selection, templateMode ?? undefined)}
                repeatsLabel={selLabel ? `${selLabel.toLowerCase()}${/s$/.test(selLabel) ? '' : 's'}` : 'items'}
                sib={siblings(state, structuralTarget(selection))}
                axis={moveAxisNow}
                onWidth={setChipW}
                onLeast={setChipLeastW}
                onLostFocus={() => canvasRef.current?.focus({ preventScroll: true })}
                onMore={(el, focusLast) => openContextMenu(0, 0, selection, el, focusLast)}
                more={menu.triggerProps('chip')}
                onGrip={onGrip}
                canMove={canMoveSelection}
                // Dragged from where it shows: one with no box of its own on the page has nowhere to drag from (#4515).
                gripless={!!rects.selected[0]?.anchor}
                editing={editing}
                onDone={() => post('commitTextEdit')}
                onMove={(dir) => void announcedMove(() => moveLayers(dir))}
                onStep={onStep}
                stepBlocked={stepBlocked && stepBlocked.key === stepKey(getState()) ? stepBlocked : null}
                onEditText={canEditTextFromChrome(selection) ? () => startTextEditFromChrome(selection) : null}
                onReveal={
                  selUseful
                    ? null
                    : () => {
                        // Panned out of sight sideways, the canvas scrolls back the least that shows it whole; the page
                        // then brings it into view down the page, where it was not already.
                        const r = rects.selected[0];
                        const el = scrollRef.current;
                        const dx = r && el ? sidewaysReveal(toBox(r), sideView, selRtl) : 0;
                        if (el && dx) el.scrollLeft += dx;
                        // Asked for in so many words: one too tall to show whole shows from its top, under the header.
                        const desc = descFor(selection);
                        if (desc) post('scrollTo', { desc, show: true });
                      }
                }
              />
            )}
          </div>
          {frameNode}
        </>
      )
    };
  };

  // The canvas's own keys, pressed with focus on the canvas itself while editing (#4151): Tab goes to the selection's
  // toolbar, before the page's own links, and the arrows move the selection as Layers lists it (↑ and ↓ among its
  // siblings, → into it, ← out to what holds it), the outline, the toolbar and Layers following. Keys pressed on the
  // page, the toolbar or a notice inside it are theirs, and Preview keeps the page's own order for visitors.
  const canvasKeys = mode === 'edit' && !covered && !boardShown && !themeShown;
  const onCanvasKey = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!canvasKeys || e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
    const s = getState();
    if (e.key === 'Tab') {
      const stop = !e.shiftKey && s.selection ? selectionToolbarStop(e.currentTarget, refKey(s.selection)) : null;
      if (stop) (e.preventDefault(), stop.focus());
      return;
    }
    // Not while the page's text is being edited: the selection stays on what is being written in.
    const how: CanvasStep | null =
      e.shiftKey || openMenus.count || inlineEdit.active
        ? null
        : e.key === 'ArrowDown'
          ? 'next'
          : e.key === 'ArrowUp'
            ? 'previous'
            : e.key === 'ArrowRight'
              ? 'in'
              : e.key === 'ArrowLeft'
                ? 'out'
                : null;
    if (!how) return;
    e.preventDefault();
    const st = s.snapshot?.state;
    if (!st || !s.pageId || !Object.hasOwn(st.pages, s.pageId)) return;
    const defOwner: OwnerRef | null = s.definitionMode ? { kind: 'component', id: s.definitionMode.definitionId } : null;
    const layoutOwner = s.templateMode ? templateOwner(s.templateMode) : null;
    const lists = layerLists(st, s.pageId, { kind: 'page', id: s.pageId }, defOwner, s.templateMode, layoutOwner);
    const to = canvasStep(st, lists, s.selection, how, s.definitionMode);
    if (!to) return;
    showLayer(to);
    // Picked on the page as a click picks: Site styles, which draws no selection, gives way to the Inspector.
    const panel = clickPickPanel(getState());
    if (panel) setState(panel);
    setAnnouncement(`${refLabel(st, to)} selected.`);
  };

  return (
    // The page is drawn left to right, as it is placed and measured, whichever way the editor reads (#4564); its foot and
    // state card are the editor's own and read its way.
    <main
      ref={canvasRef}
      dir="ltr"
      tabIndex={-1}
      data-keys={canvasKeys ? 'selection' : undefined}
      onKeyDown={onCanvasKey}
      className={`canvas${mode === 'edit' ? ' edit-mode' : ''}${selShared ? ' sel-shared' : ''}${reorder ? ' reordering' : ''}${insertDrop || imageDrop ? ' placing' : ''}${resizing ? ' resizing' : ''}`}
      aria-label="Website preview"
      // How high the foot stands, for the state card to keep clear of (PreviewStatus.css).
      style={{ '--foot-top': `${foot.top}px` } as React.CSSProperties}
      // Read by the test driver's UI snapshots (tests/driver): which opening of a project this is, whether the frame's
      // page is ready, the selection as the editor holds it, and where it shows on the page as the page's own element
      // ids (absent: nothing selected; empty: a selection with no place on this page).
      data-opening={workspaceKey}
      data-frame={frameReady ? 'ready' : 'loading'}
      data-selected-ref={selection ? JSON.stringify(selection) : undefined}
      data-selection={selection ? (spaceDesc ? JSON.stringify(spaceDesc) : '') : undefined}
    >
      {runtime.state !== 'ready' && (
        <div className="canvas-state" dir={editorDir}>
          <PreviewStatus runtime={runtime} slow={slowWait} outlined={outlined} />
        </div>
      )}
      {(outlineDrawn || fadingOutline || pageArriving) && <CanvasSkeleton leaving={!outlineDrawn} caption={false} />}
      {progress && (
        <StartupProgress
          // Each opening's own: another project opened mid-wait starts its timing and its bar afresh.
          key={workspaceKey}
          progress={progress}
          since={waitBegan.current.at}
          viewport={viewport}
          zoom={zoomSetting}
          // The frame holding the picture's place is measured; its width label, for a width between the presets, keeps
          // the strip's right-hand end when both fit (the chrome's labelMode).
          at={
            keptShown && scrollView
              ? {
                  left: Math.max(0, -scrollView.left),
                  room: frameW - (customWidth && PROGRESS_LEAST + 12 + labelW.note <= frameW ? labelW.note + 12 : 0)
                }
              : null
          }
        />
      )}
      {/* Said in the strip above the page (see frame-status below), and here for screen readers. The project's first
          page is part of its opening, which App announces. */}
      <p className="sr-only" role="status">
        {opening && !outlined ? `Opening ${view?.title ?? 'the page'}…` : ''}
      </p>
      <p className="sr-only" role="status">
        {announcement}
      </p>
      {/* The canvas's foot: one column of bars, bottom-up from its floor (Canvas.css). In tab order the Previewing bar
          comes first, then a page problem (recovery close at hand), Form practice and the AI's notice. */}
      <div ref={footRef} className="canvas-foot" dir={editorDir}>
        <CommentPinBar />
        {/* Its brief and request belong to the opening it was shown in. */}
        <PersonalizeCard key={workspaceKey} />
        {mode === 'preview' && (
          <div ref={pillRef} className="preview-pill" role="group" aria-label="Preview">
            <Tooltip
              state={
                studioView
                  ? 'The component works as it will for visitors. Links to other addresses stay here.'
                  : 'Links and menus work as they will for visitors'
              }
            >
              <span className="pill-note">
                <Eye aria-hidden="true" /> <span className="pill-word">Previewing</span>
              </span>
            </Tooltip>
            {/* A component on its own has no address and no pages to step through. */}
            {studioView ? (
              <Tooltip label={studioDef?.name} clipped>
                <span className="pill-name">{studioDef?.name}</span>
              </Tooltip>
            ) : (
              <>
                {/* Not natively disabled: a step that reaches the end of the journey keeps keyboard focus. */}
                <Tooltip label="Back" shortcut="back" side="top">
                  <button
                    className="pill-step"
                    aria-label="Back"
                    aria-disabled={!stepTarget(journey, 'back') || undefined}
                    onClick={() => step('back')}
                  >
                    <ArrowLeft />
                  </button>
                </Tooltip>
                <Tooltip label="Forward" shortcut="forward" side="top">
                  <button
                    className="pill-step"
                    aria-label="Forward"
                    aria-disabled={!stepTarget(journey, 'forward') || undefined}
                    onClick={() => step('forward')}
                  >
                    <ArrowRight />
                  </button>
                </Tooltip>
                {/* The address the visitor is at, #section included. Stays mounted, so it is announced as it changes. One
                that does not fit takes focus, which shows it in full for anyone not using a pointer. */}
                <output
                  ref={addressRef}
                  className="pill-address"
                  aria-label="Page address"
                  tabIndex={elided ? 0 : undefined}
                  // The pointer resting on one that is cut short reads it whole too, as the keyboard's focus does.
                  onPointerEnter={(e) => e.pointerType !== 'touch' && setAddressOpen(!!elided)}
                  onPointerLeave={(e) => !e.currentTarget.matches(':focus-visible') && setAddressOpen(false)}
                  onFocus={(e) => setAddressOpen(e.currentTarget.matches(':focus-visible'))}
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape' || !elided || !addressOpen) return;
                    // Escape puts the full address away with focus left where it is (WCAG 1.4.13); the next focus shows it again.
                    e.stopPropagation();
                    setAddressOpen(false);
                  }}
                  onBlur={() => setAddressOpen(false)}
                >
                  {elided ? (
                    <>
                      <span className="sr-only">{address}</span>
                      <span aria-hidden="true">{elided}</span>
                    </>
                  ) : (
                    address
                  )}
                </output>
              </>
            )}
            {!studioView && canOpenInBrowser(getState()) && (
              <Tooltip label="Open in browser">
                <button className="pill-step" aria-label="Open in browser" onClick={openPreviewInBrowser}>
                  <ExternalLink />
                </button>
              </Tooltip>
            )}
            <button ref={exitRef} onClick={() => (entryPreview ? setState({ postView: 'write', leftTab: 'posts' }) : setMode('edit'))}>
              <Pencil size={13} /> {entryPreview ? 'Back to writing' : 'Back to editing'}
            </button>
          </div>
        )}
        {/* The whole of an address too long for its slot, while a keyboard user is on it: a row of the foot just above
            the bar, so it lifts the bars over it rather than covering them, and the page and the notices keep clear of
            it as of any bar. Escape puts it away with focus left on the address. */}
        {sitePreview && elided && addressOpen && (
          <div className="pill-address-full" aria-hidden="true">
            {address}
          </div>
        )}
        {/* Mounted before they have anything to say, so both are announced. The problem clears during a restart, so a
            restart that fails is announced again. */}
        <p className="sr-only" role="alert">
          {issueShown && !retrying
            ? `${issueText}${issueDetail ? ` ${issueDetail}.` : ''} Your work is safe.`
            : stoppedAnnouncement(runtime)}
        </p>
        <p className="sr-only" role="status">
          {issueShown && retrying ? 'Reloading the page…' : ''}
        </p>
        {issueShown && (
          // Above the AI's notice in the foot, and right after the Previewing bar in the tab order, ahead of the form
          // panel and the page, so recovery is close at hand.
          <div
            ref={issueRef}
            className={`canvas-notice issue${retrying ? ' retrying' : ''}`}
            dir={editorDir}
            role="group"
            aria-label="Page problem"
          >
            <span className="canvas-notice-icon">{retrying ? <Spinner decorative /> : <TriangleAlert aria-hidden="true" />}</span>
            <span className="canvas-notice-text issue-text">
              <strong>{retrying ? 'Reloading the page…' : issueText}</strong> <span className="issue-safe">Your work is safe.</span>
              {issueDetail && !retrying && (
                <span className="issue-detail" tabIndex={0}>
                  {issueDetail}
                </span>
              )}
            </span>
            {/* Help first, then the way back, with the one filled button last. Try again is the primary because it keeps
                the work as it is; Revert, when there is a change to put down to, undoes it. The group wraps below the
                words as one row when the canvas is narrow. Not natively disabled, so focus stays here while the page
                reloads. */}
            <div className="canvas-notice-actions">
              <button className="btn btn-sm btn-ghost" onClick={() => setState({ modal: { kind: 'health' } })}>
                Project health
              </button>
              {sourceOffered && (
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => setState({ modal: { kind: 'source', definitionId: sourceOffered } })}
                >
                  Open source
                </button>
              )}
              {revertOffered && (
                <Tooltip label={`Undo “${revertOffered.label}”`} state="The change made before this problem started">
                  <button
                    className="btn btn-sm"
                    aria-disabled={retrying || reverting || undefined}
                    aria-label={`Revert “${revertOffered.label}”`}
                    onClick={revertIssue}
                  >
                    Revert
                  </button>
                </Tooltip>
              )}
              <button
                className="btn btn-sm btn-primary"
                aria-disabled={retrying || reverting || undefined}
                onClick={() => {
                  if (retrying) return;
                  restartPreview();
                }}
              >
                {stalled ? 'Restart' : 'Try again'}
              </button>
            </div>
          </div>
        )}
        <p className="sr-only" role="status">
          {layoutSaid}
        </p>
        <p className="sr-only" role="status">
          {gridSaid}
        </p>
        {/* Said once when a page with forms opens, for an author whose focus stays in the page and never meets the panel. */}
        <p className="sr-only" role="status">
          {formsShown ? `Form sends are practice in Preview. ${practiceSentNote(forms, origin, !!studioView)}` : ''}
        </p>
        {formsShown && (
          <FormPractice
            key={formsView}
            forms={shownForms}
            sentNote={practiceSentNote(forms, origin, !!studioView)}
            practice={practice}
            onPractice={setPractice}
            last={lastSend}
            liveBusy={!!liveRequest}
            onLiveTest={liveTest}
            folded={practiceFolded}
            onFold={setPracticeFolded}
            maxHeight={practiceMax}
            previewOrigin={origin}
          />
        )}
        {runStatus && !askedInView && !(runStatus === 'awaiting-input' && reviewing) && (
          // What the AI is doing, as a status card of the canvas notices: the spinner while it works, its phase first, and
          // what that leaves you free to do after it. No live region of its own: the chat (from outside the dock) and the
          // toolbar's save state already say each phase, wherever focus is. It never takes focus; Stop (which undoes an
          // edit's changes, so it says so) and Answer are in the tab order, and Stop leaves once the AI is stopping, since
          // there is nothing left to press.
          <div
            ref={runRef}
            className={`canvas-notice ai-run${runStatus === 'awaiting-input' ? ' attention' : runStatus === 'stopping' ? ' stopping' : ''}`}
            role="group"
            aria-label="AI at work"
          >
            <span className="canvas-notice-icon">
              {runStatus === 'awaiting-input' ? (
                <CircleHelp aria-hidden="true" />
              ) : (
                <Spinner key={runStatus === 'stopping' ? 'stopping' : 'working'} decorative />
              )}
            </span>
            <span className="canvas-notice-text">
              {runStatus === 'awaiting-input' ? (
                <strong>The AI has a question for you.</strong>
              ) : reading ? (
                runStatus === 'stopping' ? (
                  <strong>Stopping the question.</strong>
                ) : (
                  <>
                    <strong>The AI is reading the site to answer your question.</strong>{' '}
                    <span className="canvas-notice-more">You can keep editing.</span>
                  </>
                )
              ) : runPhase(runStatus) === 'stopping' ? (
                <strong>
                  {capturing ? 'Stopping the review edition capture. The changes are kept.' : 'Stopping the AI and undoing its changes.'}
                </strong>
              ) : (
                <>
                  <strong>{runPhase(runStatus) === 'checking' ? 'The AI is checking its changes.' : 'The AI is editing this site.'}</strong>{' '}
                  <span className="canvas-notice-more">You can look around.</span>
                </>
              )}
            </span>
            {runStatus !== 'stopping' && (
              <span className="canvas-notice-actions">
                <Tooltip
                  state={
                    reading
                      ? 'Stops this question'
                      : capturing
                        ? 'Stops capturing the client review edition. The changes are kept.'
                        : 'Stops this request and undoes its changes'
                  }
                >
                  <button
                    className="btn btn-sm btn-ghost"
                    onClick={() => {
                      // That request, and its thread as it is now (it may end before the thread opens): the chat goes
                      // back to it, where its outcome shows.
                      const thread = getState().runConversationId;
                      if (activeRunId) void stopAiRun(activeRunId);
                      void openRunThread(thread);
                    }}
                  >
                    <Square fill="currentColor" aria-hidden="true" /> {reading ? 'Stop' : capturing ? 'Stop capture' : 'Stop and undo'}
                  </button>
                </Tooltip>
                {asked && (
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => {
                      // To the answer box itself, as Write with AI does, in the thread that asked: the chat takes the
                      // request once it shows.
                      const { snapshot: snap, pageId: page } = getState();
                      setState({ aiOpen: true });
                      void openRunThread().then(
                        (shown) =>
                          shown &&
                          snap &&
                          page &&
                          getState().snapshot?.workspaceKey === snap.workspaceKey &&
                          setState({ chatFocus: { workspaceKey: snap.workspaceKey, pageId: page, at: Date.now() } })
                      );
                    }}
                  >
                    Answer in chat
                  </button>
                )}
              </span>
            )}
          </div>
        )}
      </div>
      {/* Over the pasteboard, never scrolled away, at every zoom and through every drag, and while the preview is not
          running. Stays while another entry opens, so the entry picker keeps focus as the author steps through
          entries. As wide as the frame within the canvas's margins, and at least wide enough for its words, so it is
          centred over a narrow frame. */}
      {layoutBand && state && templateMode && (
        <TemplateStrip
          state={state}
          mode={templateMode}
          width={Math.max(0, Math.min(Math.max(frameW, TEMPLATE_BAND_MIN), size.w - 56))}
          left={size.w / 2}
          opening={opening}
        />
      )}
      {/* Above the canvas's foot, whose notices (the AI at work, a page problem) stay in view and in reach. */}
      {boardShown && (
        <StudioBoard def={studioDef!} url={url} viewport={viewport} scheme={frameScheme} palette={studioScheme} bottom={foot.top} />
      )}
      {themeShown && <ComponentPreviewPane url={url} viewport={viewport} scheme={frameScheme} bottom={foot.top} />}
      <div
        // While the first page is on its way the page under the pointer takes no clicks (the frame is inert under the
        // outline or the picture standing in, so neither can show a cursor of its own): the pointer says so.
        className={`canvas-scroll${outlined ? ' first-wait' : ''}`}
        inert={boardShown || themeShown || undefined}
        style={
          layoutBand || footRoom
            ? { top: layoutBand ? TEMPLATE_BAND_ROOM : undefined, bottom: footRoom || undefined, paddingBottom: footRoom ? 0 : undefined }
            : undefined
        }
        ref={scrollRef}
        onScroll={measureScrollView}
        // Not through the picture kept of the first page, which takes no clicks (#1766): it would forget the page's place.
        onMouseDown={(e) => e.target === e.currentTarget && !keptShownRef.current && setState({ selection: null })}
      >
        {((url && initialSrc) || keptShown || leavingFrame) && (
          // Under the outline, the page loading is out of reach, to screen readers too, until it is the one shown. The
          // picture kept of it is drawn in the frame's place before the preview has a page to give the frame (#1766).
          <div
            className={`frame-wrap${staleFrame && !keptShown ? ' stale' : ''}${opening || retrying ? ' waiting' : ''}`}
            inert={outlined || undefined}
            ref={wrapRef}
            style={{
              width: frameW,
              height: frameH * z,
              marginTop: FRAME_LABEL,
              // A relative offset, not a transform, so the wrap makes no stacking context of its own: the preview's
              // width grips in it stand over the panel seams beside the canvas (Canvas.css, .frame-handle).
              left: nudge.x ? -nudge.x : undefined,
              top: nudge.y ? -nudge.y : undefined
            }}
          >
            <CanvasChrome render={chrome} session={session} onGhost={ghostChanged} onCommit={chromeCommitted} />
            {/* The comment pins on the page (#4547), over the editor's marks. */}
            {!staleFrame && marksOnFrame() && <CommentPinLayer z={z} width={frameW} height={frameH * z} />}
            {/* A guest pointed at another page: who, where, and a way there (#768). */}
            <SpotlightPrompts away={peerMarks.away} />
            <span className="sr-only" role="status">
              {marksAnnouncement(peerMarks.marks, peerMarks.away)}
            </span>
            {/* Not while the page is outlined: drawn over, they would still take focus and a drag. */}
            {!outlined && frameHandle('left')}
            {!outlined && frameHandle('right')}
          </div>
        )}
      </div>
      {menu.node}
      {adding && (
        <QuickInsert
          title={pointLabel(adding.point)}
          search={adding.point.role === 'section' ? 'Search sections' : 'Search elements'}
          items={adding.items}
          anchor={adding.anchor}
          trigger={adding.trigger}
          empty={adding.empty}
          refused={adding.refused}
          onChoose={chooseAdd}
          onClose={closeAdd}
        />
      )}
      {/* The image a drag from Assets carries, beside the pointer wherever it is in the window. */}
      {imageDrop &&
        createPortal(
          <div
            className={`insert-ghost${imageDrop.refused ? ' refused' : ''}`}
            style={{ left: imageDrop.x + 14, top: imageDrop.y + 12 }}
            aria-hidden="true"
          >
            {imageDrop.refused ? <Ban /> : <Image />}
            <span>{imageDrop.name}</span>
          </div>,
          document.body
        )}
      {/* What a move among its siblings carries, beside the pointer, as a move anywhere on the page does. */}
      {reorder &&
        createPortal(
          <DragGhost point={insertPoint} className={`insert-ghost${reorder.refused ? ' refused' : ''}${selShared ? ' sel-shared' : ''}`}>
            {reorder.refused ? <Ban /> : <GripVertical />}
            <span>{reorder.name}</span>
          </DragGhost>,
          document.body
        )}
      {/* What a drag from Insert carries, beside the pointer wherever it is in the window. */}
      {insertDrop &&
        createPortal(
          <DragGhost point={insertPoint} className={`insert-ghost${insertDrop.refused ? ' refused' : ''}${selShared ? ' sel-shared' : ''}`}>
            {insertDrop.refused ? <Ban /> : insertDrop.moving ? <GripVertical /> : <Plus />}
            <span>{insertDrop.name}</span>
          </DragGhost>,
          document.body
        )}
    </main>
  );
}

/** The least height the page keeps, in its own pixels, while the foot stands below it. */
const PAGE_FLOOR = 160;
/** How far above the canvas's foot the page ends, in screen pixels. */
const FOOT_CLEAR = 8;
/** The pasteboard's padding round the page (Canvas.css, .canvas-scroll), in screen pixels. */
const PASTEBOARD_PAD = 28;
/** The frame's top margin, which holds the strip above the page (its label, the selection's chip), in screen pixels. */
const FRAME_LABEL = 14;
/** The room the size styled alone keeps from the page, and from the canvas's edge, drawn beside the page (Canvas.css,
 *  .frame-width-label.beside), in screen pixels. */
const SCOPE_BESIDE_GAP = 12;
/** The least of the strip the selection's toolbar keeps when it gives way to the size styled alone, in screen pixels,
 *  until the toolbar has said what its own compact form takes (chipLeast). Narrower, the toolbar keeps the strip and
 *  the label goes. */
const SCOPE_LEAST_CHIP = 160;
/** The strip the selection's toolbar takes in its full form (a card's: name, parent, steps and actions), in screen
 *  pixels. A frame that shows less of the strip than this lends the toolbar the pasteboard beside it. */
const CHIP_ROOM = 360;
/** How long the outline of a project's first page takes to lift off the page once it has arrived (EditorSkeleton.css). */
const OUTLINE_FADE_MS = 150;
/**
 * How long Component Studio opened from a placement waits for its page's surroundings (#4533): the frame getting to the
 * page, a save the page has not shown yet, and the answer, before its first preview shows on the site's own surface.
 */
const SURROUND_WAIT_MS = 1500;
/** How often Component Studio's request for surroundings checks the frame is ready for it (#4533). */
const SURROUND_POLL_MS = 100;
/** How long a page ready under the picture kept of it waits for its first screen to be drawn before it takes the picture's place anyway (#1766). */
const KEPT_HOLD_MS = 2000;
/** How long the page shown must stay as it is before it is pictured for the project's next opening (#1766). */
const KEPT_REPORT_MS = 1200;
/** How long after an Undo or Redo was sent its change may still be brought into view, as a page still loading arrives. */
const HISTORY_CHANGE_MS = 10_000;

/** How far down the pasteboard starts under a collection layout's band (8px above it, 42px high), in screen pixels. */
const TEMPLATE_BAND_ROOM = 50;
/** The narrowest the band is drawn, room permitting: over a narrower frame (a phone's) it is centred and wider than the
 *  page, so its words and the entry's title keep their room. */
const TEMPLATE_BAND_MIN = 960;
