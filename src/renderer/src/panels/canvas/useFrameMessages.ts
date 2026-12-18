import { useBridgeMessages } from './useBridgeMessages';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { PageProblem } from './usePageProblem';
import type { OpenEdits } from './useOpenEdits';
import type { ArrivalCue } from './useArrivalCue';
import type { HoverMarks } from './useHoverMarks';
import type { Drops } from './useDrops';
import type { FrameLoading } from './useFrameLoad';
import type { CanvasPane } from './useCanvasSize';
import type { PracticeForms } from './usePracticeForms';
import type { PreviewAddress } from './usePreviewAddress';
import type { ColumnGrid } from './useColumnGrid';
import type { FrameRecovery } from './useFrameRecovery';
import type { OutlineGhost } from './useOutlineGhost';
import type { FrameReloads } from './useFrameReloads';
import type { TextEditing } from './useTextEditing';
import type { StuckPage } from './useStuckPage';
import type { PageTracking } from './usePageTracking';
import type { PageVisits } from './usePageVisits';
import type { SelectionMenu } from './selectionMenu';

/** Hands the page's messages what they reach in the canvas. */
export function useFrameMessages(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  measures: PageMeasures;
  problem: PageProblem;
  edits: OpenEdits;
  cues: ArrivalCue;
  hovers: HoverMarks;
  drops: Drops;
  load: FrameLoading;
  pane: CanvasPane;
  sends: PracticeForms;
  visitor: PreviewAddress;
  grid: ColumnGrid;
  recovery: FrameRecovery;
  ghost: OutlineGhost;
  reloads: FrameReloads;
  typing: TextEditing;
  stuck: StuckPage;
  tracking: PageTracking;
  visits: PageVisits;
  menus: SelectionMenu;
}) {
  const { origin, view } = canvas.site;
  const {
    scrollMemory,
    ready,
    session,
    arrivalScrolled,
    frameAt,
    frameLoadFailed,
    frameRef,
    frameView,
    keptShownRef,
    leavingFrameRef,
    measureWaiters,
    nav,
    placeAsked,
    readySession,
    recoverySeq,
    shownRevision,
    studioAt,
    stylePort,
    setApplied,
    setFormsView,
    setReady,
    endKeptHold,
    holdForFirstScreen,
    post,
    showsStudio,
    viewNow
  } = canvas.frame;
  const { descFor, pick, studioClicked } = canvas.measures;
  const { errorAt, timedOut, setRetrying, markTimedOut, noteIssue, notePageWorking, setFrameError } = canvas.problem;
  const { pendingEdits, selTextsAt, setSelTexts, setStartedEdit, setTypeHint } = canvas.edits;
  const { arrivals, setArrival, showAsked, arrivalScroll } = canvas.cues;
  const { heldHover, hoverChain, hoverTimed, lastReport, markBoxesSeen, overTag, rectsFor, slotRectsSeen, setTagHidden } = canvas.hovers;
  const { assetDrag } = canvas.drops;
  const { frameApplied, gate, pageMessage, studioLoads, studioPending, studioSwap, pageBehind, studioDefName, swapStudio } = canvas.load;
  const { currentZoom } = canvas.pane;
  const { practice, liveRequestRef, setForms, setLastSend, setLiveRequest, noteMarked } = canvas.sends;
  const { journeyRef, setJourney, visitorAt } = canvas.visitor;
  const { columnGridMeasured } = canvas.grid;
  const { buildIssue, buildWhere, buildRecovery, recoverRoute } = canvas.recovery;
  const { ghostKey, setPaged, syncGhost } = canvas.ghost;
  const { frameRevision } = canvas.reloads;
  const { beginTextEdit, endInlineEdit } = canvas.typing;
  const { liveness } = canvas.stuck;
  const { sentReveal, sentTyped, spacingSeen, resolveHover, syncForcedState, syncReveal, syncTrack, syncTypedText, shareCursorAt } =
    canvas.tracking;
  const { backToShownPage, keyboardAt, notePostPreviewAt, noteSitePreviewAt, openShownPage, pagePick, reloadHeld, syncPage, visit } =
    canvas.visits;
  const { openContextMenu } = canvas.menus;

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
    noteMarked,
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
    textEditStarted: setStartedEdit,
    setTypeHint,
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
    reloadHeld,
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
}
