/** The canvas's side of the preview bridge: every message the frame sends, taken for the canvas showing it. */
import { EARLY_NAVIGATION } from '@shared/preview-frame';
import { useEffect, useLayoutEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { activeWorkspace, canvasCovered } from '../../lib/workspace';
import { CANVAS_DRAFT, reportRefused } from '../../lib/pending';
import { holdRevealedItem } from '../prop-editors/use-revealed-item';
import { standInReport } from '../../lib/stand-ins';
import { frameReady, scrollMotionJumpLeft, settleScrollMotionJump, visitorMovedOn } from '../../lib/scroll-motion-preview';
import { clickTargetIn, clickedListItem, treeFor } from '@shared/model';
import type { ElementRef } from '@shared/types';
import { refKey, sameRef } from '@shared/types';
import {
  aiActivity,
  api,
  commitDraft,
  getOverlay,
  getState,
  inspectorFocusRequest,
  markDraft,
  queryKey,
  setOverlay,
  setState,
  previewSize,
  stylePartKey,
  toast,
  type OverlayState,
  type Rect
} from '../../store';
import {
  PROTOCOL,
  acceptMessage,
  documentOf as navigationDocument,
  frameShowsOrigin,
  inPage,
  staleFor,
  viewAfter,
  type BridgeMessage,
  type FrameView
} from '@shared/bridge';
import type { BuildErrorRecovery, BuildErrorWhere } from '../../lib/build-error-recovery';
import {
  bindDescOf,
  chainOf,
  commentPointOf,
  descOrNull,
  selectedTextsOf,
  emptyAreaOf,
  handlePartsOf,
  handleRowsOf,
  rectList,
  sameRects,
  slotBoxes,
  spacingOf
} from '../../lib/payload';
import { blocksFromDom, richDom } from '../../lib/richtext';
import { collectionIndexRoutes, linkRoutes } from '@shared/archives';
import { gatedPick, type PageGate } from '../../lib/page-gate';
import { followed, followReport, samePath, type FrameNav } from '../../lib/frame-nav';
import {
  arrived,
  arrivedBroken,
  arrivedPassing,
  brokenAtWidth,
  documentOf,
  navigatedIn,
  noteScroll,
  restoreEnded,
  type ScrollMemory
} from '../../lib/scroll-memory';
import { inlineLinkProblem } from '../../lib/link-problems';
import type { RevealTarget } from '../../lib/reveal';
import { arrivalShown, pendingArrival, takeArrival } from '../../lib/arrival';
import { externalLink } from '@shared/links';
import { confirmOpenExternal } from '../../lib/open-external';
import { openEditorDestination } from '../../lib/open-destination';
import { richTextToMarkdown } from '@shared/richtext';
import { hasDarkPalette } from '@shared/color-scheme';
import { codeTextTarget, computedAt, inDefinition, resolveRef, type BridgeDesc, type CodeTextTarget } from '@shared/model';
import type { StudioLoads } from '@shared/studio';
import {
  canvasTextLimit,
  canvasTooLargeReport,
  canInlineEdit,
  canInlineEditCode,
  commitCodeText,
  commitText,
  holdTextHit,
  showsCodeText,
  showsInlineText,
  selectOnPage
} from '../../lib/actions';
import type { KeptFrame } from '@shared/kept-page';
import { pointerPickOnPage } from '../../lib/inspector-focus';
import { keyboardLeavesPage } from '../../lib/clip-keys';
import {
  formMarkedOf,
  formSendOf,
  formsOf,
  sendSettled,
  type FormMarked,
  type FormSend,
  type PracticeResult,
  type PreviewForm
} from '../../lib/form-practice';
import { noteFormPractised, previewAt } from '../../lib/visitor-route';
import { isRemoteShell, loadedRevision, shellRole } from '../../lib/remote-session';
import { canvasPickPanel, clickPickPanel, doubleClickPanel, pickOpensDock, rightSideKey } from '../../lib/right-rail';
import { forgetPressOnHeading, notePressOnHeading, noteTypingBegun, pressBeginsHeadingEdit, teachesTyping } from '../../lib/first-heading';
import { contentJumpsOffered, entryJumpLabel, entryTitle, openEntryFrom, sectionOf } from '../../lib/collection-jumps';
import { codeTextEntry, entryAt, shownFieldOf } from '../../lib/entry-source';
import { dropPin } from '../../lib/comment-pins';
import { isReadOnlyCollection } from '@shared/content';
import { shownView, viewKey, type ShownView } from '@shared/template-view';
import { closeCursorChat, slashOnPage } from '../../lib/live-cursor';
import { addressPath, frameEntry, movedOn, observe, type FrameEntry, type VisitorHistory } from '../../lib/preview-history';
import { perfCount, perfMark, perfOn, perfWork } from '../../lib/perf';
import { copyEditing, copyGrant } from '../../lib/copy-only';
import { leavingForPage, visitWanted, visitWantedMoved, visitWantedReload } from './navigation';
import { editDescKey, frameTextFocus, type PendingTextEdit, type TypeHint } from './inline-edit-state';
import {
  canvasDraftCommitted,
  canvasDraftRefused,
  dropCanvasDraft,
  keepCanvasDraft,
  takeCanvasDraftOffer,
  type CanvasDraft
} from '../../lib/canvas-drafts';
import { dismissTooltip, pointerInFrame } from '../../components/Tooltip';
import { replayHolds, variantReply } from '../../lib/variant-preview';
import { PAGE_FILE_DRAG } from '../../lib/window-drop';
import { onColumnNumber } from '../../lib/column-grid';
import { canvasArrival } from '../../lib/size-compare';
import { takeComparePicks, type ComparePick } from '../../lib/compare-pick';
import { commentModeOn } from '../../lib/comment-pins';
import { switchShopView } from '../../lib/shop-view';
import { isShopView } from '@shared/shop-view';
import { VIEWPORT_PRESETS } from '@shared/styles';
import { pageReported } from '../../lib/page-reports';

/** No text or pictures reported around the hovered element. */
const NO_NEARBY: ReturnType<typeof rectList> = [];

/** Whether two reports measured the same element (or both nothing). */
const sameMeasured = (a: BridgeDesc | null, b: BridgeDesc | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.ctx === b.ctx &&
    a.node === b.node &&
    (a.items || '') === (b.items || '') &&
    (a.part || '') === (b.part || '') &&
    (a.partItem || '') === (b.partItem || '') &&
    a.slot === b.slot);

/** Where a click the page gate held was made: the frame, the view and way of editing it, and what was selected then. */
/** A click held for the page to catch up, with what the editor showed when it was made (`right`: lib/right-rail rightSideKey). */
export type HeldPick = { session: string; scene: string; selection: string | null; right: string; madeAt: number };
const selectionKey = (s: ReturnType<typeof getState>): string | null => (s.selection ? refKey(s.selection) : null);

/**
 * The canvas's frame arrived at `path` (`address` as the browser has it, when it says more), answering an error there
 * or not (Compare sizes follows it, #5380): noted once per page, opening and server, and again when a page that
 * answered an error works.
 */
function noteCanvasAt(path: string, address: unknown, error: boolean) {
  const s = getState();
  const url = s.runtime.state === 'ready' ? s.runtime.url : null;
  const at = canvasArrival(s.canvasAt, s.snapshot?.workspaceKey ?? null, url, path, address, error);
  if (at !== s.canvasAt) setState({ canvasAt: at });
}
const sceneKey = (s: ReturnType<typeof getState>): string =>
  JSON.stringify([
    viewKey(s),
    s.mode,
    s.definitionMode?.definitionId ?? null,
    !!s.definitionMode?.studio,
    s.definitionMode?.studio?.board ?? null
  ]);
/**
 * Everything a bridge message handler reaches in the canvas, gathered on every render (the handler is bound again
 * each render, so it sees that render's frame, session and page).
 */
export interface BridgeContext {
  scrollMemory: RefObject<ScrollMemory>;
  // What this render of the canvas shows, as it was when the handler was bound.
  origin: string | null;
  practice: PracticeResult;
  ready: boolean;
  session: string;
  view: ShownView | null;
  // The canvas's refs, read and written in place by the handler.
  arrivals: RefObject<number>;
  arrivalScrolled: RefObject<{ session: string; key: string } | null>;
  assetDrag: RefObject<{ end: (commit: boolean) => void; remeasure: () => void } | null>;
  /** The build error the canvas is recovering from (#4509), as the problem it shows, and its recovery. */
  buildIssue: RefObject<string | null>;
  /** Where the page with the build error is (#4509). */
  buildWhere: RefObject<BuildErrorWhere>;
  buildRecovery: RefObject<BuildErrorRecovery | null>;
  errorAt: RefObject<number | null>;
  frameApplied: RefObject<number | null>;
  frameAt: RefObject<string | null>;
  frameLoadFailed: RefObject<boolean>;
  frameRef: RefObject<HTMLIFrameElement | null>;
  frameRevision: RefObject<{ session: string; revision: number } | null>;
  frameView: RefObject<{ session: string; view: FrameView | null }>;
  gate: RefObject<PageGate | null>;
  ghostKey: RefObject<string | null>;
  heldHover: RefObject<boolean>;
  hoverChain: RefObject<BridgeDesc[] | null>;
  hoverTimed: RefObject<{ key: string; at: number } | null>;
  journeyRef: RefObject<VisitorHistory>;
  keptShownRef: RefObject<boolean>;
  leavingFrameRef: RefObject<boolean>;
  lastReport: RefObject<string>;
  liveRequestRef: RefObject<string | null>;
  markBoxesSeen: RefObject<string>;
  measureWaiters: RefObject<Map<string, (rects: unknown) => void>>;
  nav: RefObject<FrameNav>;
  overTag: RefObject<boolean>;
  pageMessage: RefObject<((m: BridgeMessage, unmeasured: boolean, held?: HeldPick) => void) | null>;
  pendingEdits: RefObject<Map<string, PendingTextEdit>>;
  placeAsked: RefObject<{ opening: string; frame: KeptFrame; key: string } | null>;
  readySession: RefObject<string | null>;
  recoverySeq: RefObject<number>;
  rectsFor: RefObject<{ selected: BridgeDesc | null; hovered: BridgeDesc | null }>;
  selTextsAt: RefObject<{ desc: string; texts: ReturnType<typeof selectedTextsOf> }>;
  sentReveal: RefObject<RevealTarget | null>;
  sentTyped: RefObject<string>;
  shownRevision: RefObject<number>;
  slotRectsSeen: RefObject<string>;
  spacingSeen: RefObject<string>;
  studioAt: RefObject<{ url: string; path: string; revision: number | undefined; definitionId: string } | null>;
  studioLoads: RefObject<StudioLoads | null>;
  studioPending: RefObject<boolean>;
  studioSwap: RefObject<{ revision: number; show: () => void } | null>;
  stylePort: RefObject<MessagePort | null>;
  timedOut: RefObject<boolean>;
  // The canvas's state setters.
  setApplied: Dispatch<SetStateAction<number>>;
  setArrival: Dispatch<SetStateAction<{ key: string; n: number } | null>>;
  setForms: (forms: PreviewForm[]) => void;
  /** The page's report on the form it rings for a real test (#6852). */
  noteMarked: (report: FormMarked) => void;
  setFormsView: Dispatch<SetStateAction<number>>;
  setLastSend: (send: FormSend | null) => void;
  setPaged: (paged: string | null) => void;
  setReady: Dispatch<SetStateAction<boolean>>;
  setRetrying: Dispatch<SetStateAction<boolean>>;
  setSelTexts: Dispatch<SetStateAction<{ desc: string; texts: ReturnType<typeof selectedTextsOf> }>>;
  setTagHidden: (hidden: boolean) => void;
  /** Whether the selection was asked to be shown (a Show) on its way to the page arriving now. */
  showAsked: () => boolean;
  // The canvas's own steps the handler takes, bound for this render.
  arrivalScroll: (desc: BridgeDesc) => { desc: BridgeDesc; show: true } | { desc: BridgeDesc; show?: undefined };
  backToShownPage: (path: string) => void;
  beginTextEdit: (
    ref: ElementRef,
    desc: BridgeDesc,
    hit?: string,
    code?: CodeTextTarget,
    within?: BridgeDesc,
    restore?: { id: string; seed: { text: string } | { rich: unknown } },
    opts?: { all?: boolean; fallback?: (reason?: string) => void; from?: { nth?: number; place?: unknown }; how?: PendingTextEdit['how'] }
  ) => boolean;
  currentZoom: () => number;
  descFor: (ref: ElementRef | null, via?: ElementRef | null) => BridgeDesc | null;
  endInlineEdit: (editId?: string) => void;
  textEditStarted: (edit: PendingTextEdit) => void;
  setTypeHint: (hint: TypeHint | null) => void;
  endKeptHold: (ready: boolean) => void;
  holdForFirstScreen: (path: string) => void;
  keyboardAt: (s: ReturnType<typeof getState>) => { frameFocused: boolean; mode: 'preview' | 'edit'; inlineEdit: boolean };
  markTimedOut: (on: boolean) => void;
  noteIssue: (
    message: string,
    texts: Array<string | undefined>,
    revision: number | null,
    studio?: { definitionId: string; revision: number | undefined }
  ) => void;
  notePageWorking: (revision?: number) => void;
  notePostPreviewAt: (path: string) => void;
  noteSitePreviewAt: (path: string) => void;
  openContextMenu: (x: number, y: number, ref: ElementRef | null, trigger?: HTMLElement, focusLast?: boolean) => void;
  openShownPage: () => undefined;
  pageBehind: () => boolean;
  pagePick: () => void;
  pick: (chain: BridgeDesc[], deep: boolean, hovering?: boolean) => ElementRef | null;
  post: (type: string, payload?: unknown) => void;
  recoverRoute: (route: string, revision: number, openingSession: string) => void;
  /** The frame's page is about to load again for a change, unless the editor is taking it to another (#6937). */
  reloadHeld: (navigationId: string) => Promise<void>;
  resolveHover: () => void;
  setFrameError: (m: string | null) => void;
  setJourney: (h: VisitorHistory) => void;
  setLiveRequest: (id: string | null) => void;
  showsStudio: () => boolean;
  /** Takes the port a page hands over with its `ready`, which the canvas asks whether it is still there (#4510). */
  adoptLivenessPort: (port: MessagePort | null) => void;
  studioClicked: (chain: BridgeDesc[], ref: ElementRef) => BridgeDesc | null;
  studioDefName: () => string | undefined;
  swapStudio: () => void;
  syncForcedState: () => void;
  syncGhost: (force?: boolean) => void;
  syncPage: (path: string) => void;
  syncReveal: () => void;
  syncTrack: () => void;
  syncTypedText: () => void;
  viewNow: () => FrameView | null;
  visit: (path: string, fullReload?: boolean, whenServed?: boolean) => boolean;
  visitorAt: (at: FrameEntry) => void;
  /** The page reported where the pointer is, or that it left (#4645): for the others in a live session. */
  shareCursorAt: (p: Record<string, unknown>) => void;
  /** The page reported the site's container sizes at its width, for the column grid (#4514). */
  columnGridMeasured: (p: Record<string, unknown>) => void;
}

/** How long a double-click in Compare sizes waits for the canvas to be laid out at that size before its edit is let go. */
export const COMPARE_EDIT_MS = 2000;

/** An edit a double-click in Compare sizes asked for, waiting for the canvas's page at `width` in `session`. */
type CompareEdit = { session: string; width: number; begin: () => void; timer: ReturnType<typeof setTimeout> };

function dropCompareEdit(edit: RefObject<CompareEdit | null>) {
  if (edit.current) clearTimeout(edit.current.timer);
  edit.current = null;
}

/** Which copy on the page an element of a pick's chain is (the bridge's `nths`), or none it says. */
function nthOf(nths: unknown, i: number): number | undefined {
  const n = Array.isArray(nths) ? nths[i] : undefined;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 10_000 ? n : undefined;
}

/** The word a Compare sizes press was on, for the edit it begins (`place`), with which of the text nodes holding its
 *  words it is inside the element edited: the marked text's copy (`at` undefined) or the chain's element `at`. */
function placeIn(place: unknown, at: number | undefined): Record<string, unknown> | undefined {
  if (!place || typeof place !== 'object') return undefined;
  const p = place as Record<string, unknown>;
  const nth = at === undefined ? nthOf([p.withinBind], 0) : nthOf(p.within, at);
  return { text: p.text, caret: p.caret, char: p.char, ...(nth !== undefined ? { nth } : {}) };
}

/**
 * Takes the preview frame's bridge messages for the canvas. The window's listener is attached once for the canvas's
 * life; what it hands each message to is bound again on every render of the canvas, as it commits, so it always reads
 * that render's origin, session and steps.
 */
export function useBridgeMessages(ctx: BridgeContext): void {
  const onMessage = useRef<((e: MessageEvent) => void) | null>(null);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => onMessage.current?.(e);
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);
  // Picks made in Compare sizes (#5506, lib/compare-pick), taken as this render's canvas takes them.
  const onComparePick = useRef<((pick: ComparePick, held?: HeldPick) => boolean) | null>(null);
  /** A double-click's edit asked for in Compare sizes, begun once the page here is laid out at that size's width. */
  const compareEdit = useRef<CompareEdit | null>(null);
  /** The width the canvas's page last said it is laid out at, in its session. */
  const laidOut = useRef<{ session: string; width: number } | null>(null);
  useEffect(() => {
    const off = takeComparePicks((pick) => onComparePick.current?.(pick) ?? false);
    return () => {
      off();
      dropCompareEdit(compareEdit);
    };
  }, []);
  useLayoutEffect(() => {
    const {
      origin,
      practice,
      ready,
      session,
      view,
      scrollMemory,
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
      textEditStarted,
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
      adoptLivenessPort,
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
    } = ctx;
    /**
     * The page reports it is scrolled `y` down: kept as where the author has it (#4511) while the page is working, ready
     * and showing the editor's page or a visitor's, not Component Studio's preview or a problem.
     */
    const keepScroll = (navigationId: unknown, y: unknown, width?: unknown) => {
      const s = getState();
      const path = frameAt.current;
      const workspace = s.snapshot?.workspaceKey;
      if (!path || !workspace || !s.frameReady || frameLoadFailed.current || s.previewIssue || showsStudio()) return;
      noteScroll(scrollMemory.current, { doc: documentOf(session, navigationId), workspace, path, y, width, now: Date.now() });
    };
    /**
     * The page reported a build error (#4509): Vite's overlay, or an update that failed to compile. It is the canvas's
     * problem, and the page is loaded again once the preview can serve it. A component preview has its own way back.
     */
    /**
     * Where a build error the page told is: the head script names its page's address, which it tells before the bridge
     * can say it is ready; the bridge's is its page's, unless it was heard as the page was being left.
     */
    const buildWhereOf = (m: BridgeMessage): BuildErrorWhere => {
      const p = m.payload as Record<string, unknown>;
      if (m.navigationId === EARLY_NAVIGATION)
        return typeof p.address === 'string' && p.address.startsWith('/') && !p.address.startsWith('//')
          ? { address: p.address.slice(0, 2000) }
          : 'unknown';
      return p.unplaced === true ? 'unknown' : 'frame';
    };
    const raiseBuildError = (
      error: { message?: unknown; file?: unknown; stack?: unknown },
      revision: number | null,
      where: BuildErrorWhere = 'frame'
    ) => {
      if (typeof error.message !== 'string' || showsStudio()) return;
      buildWhere.current = where;
      const message = error.message.slice(0, 400);
      const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
      noteIssue(message, [text(error.file), text(error.stack), message], revision);
      markTimedOut(false);
      setFrameError(message);
      setRetrying(false);
      buildIssue.current = message;
      buildRecovery.current!.start();
    };
    /**
     * The text a pick on the page lets the author type into, as a double-click there begins its edit: text a code
     * placement's author marked as showing one of its properties, or a list item's field, typed over where it shows with
     * what the pick selects (the placement, or its part) selected; else the element's own text. Null for anything else.
     */
    const inlineTextAt = (
      chain: BridgeDesc[],
      bind: unknown,
      ref = pick(chain, true)
    ): { ref: ElementRef; desc: BridgeDesc; code?: CodeTextTarget } | null => {
      const s = getState();
      const st = s.snapshot?.state;
      if (!st || !ref) return null;
      const bound = bindDescOf(bind);
      const code = bound && !s.definitionMode ? codeTextTarget(st, bound) : null;
      if (bound && canInlineEditCode(code)) return { ref, desc: bound, code };
      // In Component Studio the element double-clicked is the one edited, as the preview names it: a list's item
      // the selection leaves out (one only a sample has, or one inside another list's item) is still that item.
      const clicked = s.definitionMode?.studio ? studioClicked(chain, ref) : null;
      const desc = canInlineEdit(ref) ? (clicked ?? descFor(ref)) : null;
      return desc ? { ref, desc } : null;
    };
    /**
     * A double-click on `ref` where the page shows nothing to type into (`marked`: text a code placement's author marked
     * there, `code` what it shows): says where its words are changed instead, when they can be.
     */
    const nothingToType = (
      s: ReturnType<typeof getState>,
      st: NonNullable<NonNullable<ReturnType<typeof getState>['snapshot']>['state']>,
      ref: ElementRef,
      marked: BridgeDesc | null,
      code: CodeTextTarget | null
    ) => {
      const r = resolveRef(st, ref);
      const bound = r.node?.kind === 'text' ? r.node.text : r.node?.kind === 'link' ? r.node.label : undefined;
      // Words shown for one entry of a collection: a connected list's card or a loop's row, a code component's included.
      const sample = s.templateMode && !s.templateMode.archive ? s.templateMode.entryId : null;
      // Text a code component marks in a connected list's item is that entry's too, with or without a part to select.
      const shownEntry =
        (r.node?.kind === 'text' || r.node?.kind === 'link' || (!r.node && !!ref.partId) ? entryAt(st, ref, sample) : null) ??
        (marked && !s.definitionMode ? codeTextEntry(st, marked, sample) : null);
      // A copy editor (#1318) types here only into a page's own text and the copy the host lets it change (#2191),
      // and only while editing is not paused: a section's other words say where to go instead of doing nothing.
      // A live session's viewer types nothing on the host's page (#2778): its role says so.
      if (shellRole(s) === 'viewer') {
        if (r.node?.kind === 'text' || r.node?.kind === 'link' || code || ref.instancePath.length || r.node?.kind === 'instance')
          toast(s.snapshot?.readOnly?.reason ?? 'Only the host can change this text.', 'info');
      } else if (shownEntry) {
        // A card or row showing one entry of a collection shows that entry's words, changed only in Content's writer (#3018).
        const title = entryTitle(shownEntry);
        const synced = isReadOnlyCollection(shownEntry.collection);
        // Words that are one field of the entry (its title, its excerpt) open the writer at that field (#6933).
        const field = shownFieldOf(st, ref, shownEntry, sample);
        toast(
          `This shows “${title}” from ${shownEntry.collection.settings.name}${synced ? ', which is synced from its source' : ''}, so it is changed in the entry.`,
          'info',
          contentJumpsOffered(s)
            ? {
                label: entryJumpLabel(shownEntry, field),
                run: () => void openEntryFrom(shownEntry, { section: sectionOf(st, ref), item: ref }, field)
              }
            : undefined
        );
      } else if (copyGrant(s.snapshot) && (r.node?.kind === 'text' || r.node?.kind === 'link' || code))
        toast(
          copyEditing(s.snapshot)
            ? 'Only the host can change this text. What you can change here is in the Inspector.'
            : s.snapshot!.readOnly!.reason,
          'info'
        );
      // Words a section shows without marking them (a tab's label) are changed in the Inspector, when they may be.
      else if (copyGrant(s.snapshot) && (ref.instancePath.length || r.node?.kind === 'instance'))
        toast(copyEditing(s.snapshot) ? 'What you can change in this section is in the Inspector.' : s.snapshot!.readOnly!.reason, 'info');
      // A computed list's card shows an entry's own words, changed in that entry.
      else if (computedAt(st, ref, bound))
        toast('This comes from an entry the list shows. Change it in that entry, under Content.', 'info');
      else if (ref.owner.kind === 'template' && (r.node?.kind === 'text' || r.node?.kind === 'link'))
        toast('This shows each entry’s own words, so it is edited in the entry. Choose what it shows in the Inspector.', 'info');
      else if (r.node?.kind === 'text' || r.node?.kind === 'link')
        toast(
          s.definitionMode && inDefinition(ref, s.definitionMode.definitionId)
            ? 'Each placement fills in this text. Change its default in the Inspector, or click Done editing to change it on a page.'
            : 'This text is part of the component design. Use Edit everywhere or Make unique to change it.'
        );
    };
    const handle = (m: BridgeMessage, unmeasured: boolean, held?: HeldPick) => {
      const s = getState();
      const st = s.snapshot?.state;
      const p = m.payload as Record<string, unknown>;
      // A click held for the page to catch up is taken only on the frame, the navigation, the page and the way of
      // editing it was made in, while nothing else has been selected since (in Layers, say), and only when the element clicked is still in
      // the project, inside what the page showed around it.
      if (
        held &&
        (held.session !== session ||
          m.navigationId !== viewNow()?.navigationId ||
          held.scene !== sceneKey(s) ||
          held.selection !== selectionKey(s) ||
          !st ||
          !clickTargetIn(st, chainOf(p.chain)))
      )
        return;
      // While a save is publishing, a pick waits for the page to show it (#755): a click is taken again
      // once the page catches up, resolved against the project as it is then; a double-click or menu is dropped, and so
      // is any pick the canvas would not take anyway (one from a page that is leaving).
      const gated = gatedPick(m.type, s.mode);
      // Component Studio's board covers the frame: a pick it sends meanwhile (one made just before the board opened)
      // is dropped, never acted on out of sight.
      if (gated && s.definitionMode?.studio?.board) return;
      if (gated && pageBehind()) {
        if (gated === 'hold' && st && s.frameReady && !leavingForPage() && !canvasCovered(activeWorkspace(s))) {
          // When the click was made is kept through every wait, for the Inspector focus it may set aside (#1476).
          const at: HeldPick = {
            session,
            scene: sceneKey(s),
            selection: selectionKey(s),
            right: held?.right ?? rightSideKey(s),
            madeAt: held?.madeAt ?? performance.now()
          };
          // Taken after whatever opened the gate (a page's `ready`) has finished with the frame.
          gate.current!.hold(() => setTimeout(() => pageMessage.current?.(m, false, at)));
        }
        return;
      }
      switch (m.type) {
        // Its first screen is drawn under the picture kept of it: the page takes the picture's place (#1766).
        case 'firstScreen':
          endKeptHold(true);
          break;
        // The page is done scrolling back to where the author had it (#4511): where it is now is the author's again.
        case 'scrollRestored':
          restoreEnded(scrollMemory.current, documentOf(session, m.navigationId));
          if (p.broken !== true) keepScroll(m.navigationId, p.y, p.width);
          break;
        // Whether the element the next opening selects again shows on the page's first screen (#1766).
        case 'placeAtTop': {
          const asked = placeAsked.current;
          if (!asked || asked.key !== p.key || typeof p.fits !== 'boolean') break;
          placeAsked.current = null;
          void api.project.keepPlace(asked.opening, asked.frame, { key: asked.key, fits: p.fits }).catch(() => undefined);
          break;
        }
        case 'ready': {
          const path = String(p.path);
          const intended = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
          const errorPage = typeof p.title === 'string' && /^Error (404|500)$/.test(p.title);
          // An error page, or any page that answered an error (a Not Found in the site's own words), is no place the
          // author had (#4511): what it reports is not kept, and the place stays for the page once it works.
          // A page that is there with a placement's note in it (answered as an error for it) is the page, and goes back
          // where the author had it: its reports say it is broken until the note goes (#1526).
          const brokenPage = errorPage || (typeof p.status === 'number' && p.status >= 400 && !(p.status >= 500 && p.broken === true));
          if (brokenPage) arrivedBroken(scrollMemory.current, documentOf(session, m.navigationId), path);
          // Vite's overlay was already over the page as it arrived (#4509): broken by a build error, raised below.
          const buildError = p.buildError && typeof p.buildError === 'object' ? (p.buildError as Record<string, unknown>) : null;
          if (intended?.route && samePath(intended.route, path) && errorPage) {
            frameLoadFailed.current = true;
            frameAt.current = null;
            // The frame is back on the editor's page, failed: it is no longer where a visitor's link went.
            setState({ frameReady: false, ...(s.sitePreviewAt !== null ? { sitePreviewAt: null } : {}) });
            // An error page under Vite's overlay is recovered from as a build error, for as long as it stands and within
            // its cap on loads (#4509); any other, as a page that has not arrived yet.
            if (buildError && !showsStudio())
              raiseBuildError(buildError, null, typeof p.path === 'string' && p.path.startsWith('/') ? { address: p.path } : 'unknown');
            else recoverRoute(intended.route, s.snapshot!.revision, session);
            // Where the canvas is meanwhile, for Compare sizes (#5380): its own page, answering an error for as long as
            // it does. The page working later is noted again, and loaded again.
            // Never while the canvas has asked for somewhere else (a post's address) that this late report is not.
            const asked = nav.current.request;
            if (!showsStudio() && !s.definitionMode?.studio && (!asked || samePath(asked.path, path))) noteCanvasAt(path, p.address, true);
            break;
          }
          // A component preview reports whether the component is on the page; only the one the frame was last given counts.
          const studio = showsStudio();
          // A preview of a component the author has since moved on from is set up, but takes no picks until they come
          // back to it (or the next preview replaces it).
          let elsewhere = false;
          if (studio) {
            const shown = p.preview as { key?: unknown; mounted?: unknown; error?: unknown } | undefined;
            if (!studioLoads.current!.shows(shown?.key)) break;
            elsewhere = studioAt.current!.definitionId !== s.definitionMode?.definitionId;
            if (shown?.mounted !== true) {
              // Another component's failure is not this one's to report.
              if (elsewhere) break;
              const name = studioDefName() ?? 'The component';
              const failed = `${name} couldn’t be shown${typeof shown?.error === 'string' && shown.error ? `: ${shown.error.slice(0, 300)}` : '.'}`;
              // The component shown is the one that failed, and the change that failed it can be reverted.
              noteIssue(failed, [], null, studioAt.current!);
              setFrameError(failed);
              setRetrying(false);
              markTimedOut(false);
              break;
            }
            if (!elsewhere) studioPending.current = false;
          }
          // A page loaded in full inside the same frame while previewing (a visitor's Back across documents) is
          // followed, so the editor and the frame agree on the page.
          // A page loaded again while an image from Assets is dragged over it will answer nothing the drag asked: it ends.
          assetDrag.current?.end(false);
          // The page shows the project as the preview served it: the editor's revision locally, and for the host's
          // project in a live session, the revision its host last said its preview serves (#766).
          shownRevision.current =
            isRemoteShell(s) && frameRevision.current?.session === session ? frameRevision.current.revision : loadedRevision(s);
          gate.current!.shown(shownRevision.current);
          const sameFrame = readySession.current === session;
          const reloaded = sameFrame && s.mode === 'preview';
          readySession.current = session;
          // A new document: a remark open beside the pointer was on the one it replaced (#4646).
          closeCursorChat();
          // The page's bridge is ready for the author to work on it (src/shared/perf.ts).
          perfMark('canvas.ready', { revision: shownRevision.current, path, mode: s.mode, studio });
          // The visitor left the page they were on.
          if (reloaded && !studio && s.previewReturn) setState({ previewReturn: null });
          // And the container a rise jump carried into Preview, with what the jump said of the page before (#5056). Any
          // page arriving lets go of what a jump said of the one before it.
          if (reloaded && !studio) visitorMovedOn();
          frameReady();
          setReady(true);
          frameLoadFailed.current = false;
          // A page that arrives after Component Studio was opened, before its first preview, takes no picks either. One
          // arriving under the picture kept of it (#1766) or a leaving frame (#4508) takes its place once its first
          // screen (images, fonts, and any arrival scroll) is drawn.
          const takesPicks = !elsewhere && (studio || !studioPending.current);
          setState({ frameStudio: studio });
          if (takesPicks && !studio && (keptShownRef.current || leavingFrameRef.current)) holdForFirstScreen(path);
          else setState({ frameReady: takesPicks });
          // What is reported about the preview on its way (it could not be prepared) stays until that one arrives.
          if (!elsewhere) {
            setFrameError(null);
            setRetrying(false);
            markTimedOut(false);
            errorAt.current = null;
          }
          frameAt.current = path;
          // A visitor may open another page while an earlier editor route's recovery timer is waiting. That timer
          // belongs to the page it asked for and must never send the visitor back after this page has loaded.
          if (s.mode === 'preview' && !nav.current.request) recoverySeq.current++;
          // Scheduled once the frame's page is known, which the baseline belongs to.
          if (!elsewhere) notePageWorking();
          // The page is here, but broken by a build error, which the canvas recovers from as from one raised later.
          if (!studio && buildError) raiseBuildError(buildError, shownRevision.current);
          // Each document starts at 100%: told the canvas zoom before it is asked to show anything, so the room it keeps
          // under the site's header is at the editor's size from the first scroll (#4173). Canvas tells it of a change.
          post('chromeScale', { scale: currentZoom() });
          // A page loaded again on the address the author had scrolled (Try again, the recovery from a load that failed,
          // the preview server started again) goes back there (#4511), and not also to the selection: the author had
          // the page where they wanted it. Any other page starts at its top.
          const doc = documentOf(session, m.navigationId);
          const workspace = s.snapshot?.workspaceKey;
          // A new frame on its way to the address a visitor's link opened (a post previewed, below): this page is only
          // passing, and the place is the one there, given back when it arrives.
          const passing = !sameFrame && !!visitWanted && !samePath(visitWanted, path);
          if (passing && !studio && !brokenPage && doc) arrivedPassing(scrollMemory.current, doc);
          const restoreTo =
            !studio && !brokenPage && !passing && doc && workspace
              ? arrived(scrollMemory.current, {
                  doc,
                  workspace,
                  path,
                  navType: p.navType,
                  shown: showAsked() || pendingArrival(s.selection),
                  selection: s.selection ? refKey(s.selection) : null,
                  now: Date.now()
                })
              : null;
          // A page loaded in full while the frame was already up (Try again, a page-switch handoff, or a load that
          // could not go in place) shows the selection before its first screen is revealed, as an arrival in place does
          // (`navigated`); the initial load under a kept bitmap scrolls to it once the frame is ready.
          if (
            restoreTo === null &&
            (studio || ready || nav.current.request || leavingFrameRef.current) &&
            getState().mode !== 'preview' &&
            (studio || (view?.route && samePath(view.route, path)))
          ) {
            const sel = getState().selection;
            const desc = descFor(sel);
            if (desc) {
              const hiddenHandoff = !studio && leavingFrameRef.current;
              post('scrollTo', hiddenHandoff ? { ...arrivalScroll(desc), instant: true } : arrivalScroll(desc));
              if (hiddenHandoff && sel) arrivalScrolled.current = { session, key: refKey(sel) };
            }
          }
          frameTextFocus.active = false;
          endInlineEdit();
          post('mode', { mode: !studio && studioPending.current ? 'edit' : getState().mode, canvas: true });
          if (restoreTo !== null) post('restoreScroll', { y: restoreTo });
          // Each document gets its own way for a style shown before its save (lib/style-preview).
          stylePort.current?.close();
          stylePort.current = null;
          const target = frameRef.current?.contentWindow;
          if (!studio && target && origin && frameShowsOrigin(frameRef.current, origin)) {
            // A port's messages pass straight between the editor and the frame, where a window message between them
            // waits for the main process, which a save keeps busy.
            const channel = new MessageChannel();
            target.postMessage(
              { protocolVersion: PROTOCOL, sessionId: session, navigationId: '', revision: 0, type: 'stylePort', payload: {} },
              origin,
              [channel.port2]
            );
            stylePort.current = channel.port1;
            // The page's answers to the options of a design shown on it (lib/variant-preview).
            channel.port1.onmessage = (ev) => {
              if (ev.data && ev.data.variant) variantReply(ev.data);
            };
            // A page that reloads before an option chosen shows its save is told to keep it until then.
            replayHolds(getState().snapshot);
          }
          // A new page load knows nothing of the last one's forms or sends.
          setForms([]);
          setLastSend(null);
          setLiveRequest(null);
          setFormsView((v) => v + 1);
          post('formPractice', { result: practice });
          syncTrack();
          // A new page load draws no outline of its own until it scrolls.
          setPaged(null);
          syncGhost(true);
          // A new page starts with nothing revealed.
          sentReveal.current = null;
          syncReveal();
          sentTyped.current = 'null';
          syncTypedText();
          syncForcedState();
          // A component preview has no address of its own to go to: the frame stays on it.
          if (studio) break;
          const request = nav.current.request;
          if (!sameFrame) {
            // A new frame (another server, Try again, a page-switch handoff) opened the page shown when it was made,
            // and a request sent while it loaded never reached it: it is asked for the page shown now, unless a route
            // probe for the currently shown page is already in flight.
            const pendingForShown =
              !!request && !!intended?.route && nav.current.asked === intended.key && samePath(intended.route, request.path);
            if (!pendingForShown) {
              nav.current.request = null;
              // An address visitAddress opened (a post previewed) is opened again in the new frame.
              if (visitWanted) visit(visitWanted, visitWantedReload, visitWantedMoved);
              else if (viewKey(s)) openShownPage();
              else {
                syncPage(path);
                followed(nav.current, viewKey(getState()));
              }
            }
          } else if (request) {
            // A new document loaded while the editor's request was on its way (the request's own fallback, or a
            // visitor's link): the request still stands, and goes to the new document if it is not there already.
            // Sent there once the preview said it serves it, so an error is no answer yet: its recovery loads it again. A
            // guest's frame goes unchecked, and an error under Vite's overlay is build recovery's.
            const notYet = request.unsent === false && brokenPage && !buildError && !isRemoteShell(s) && samePath(path, request.path);
            if (request.unsent || notYet) {
              // The preview does not serve it yet, so a page there already came from before the change: what is on its
              // way goes there once it does (#6937).
              frameAt.current = null;
              setState({ frameReady: false });
            } else if (samePath(path, request.path)) {
              nav.current.request = null;
              noteSitePreviewAt(path);
            } else {
              frameAt.current = null;
              post('navigate', { path: request.path, navId: request.id });
            }
          }
          // A page chosen in the editor that the frame has not been asked for yet wins: the navigate effect opens it.
          else if (reloaded && viewKey(s) === nav.current.asked) {
            syncPage(path);
            followed(nav.current, viewKey(getState()));
          }
          // A document a visitor opened in full that loads after Edit began goes back to the editor's page.
          else if (sameFrame) backToShownPage(path);
          notePostPreviewAt(path);
          // Where the canvas stays, for Compare sizes (#5380) to show at its other sizes: never a page the frame is
          // being sent on from (its arrival there is noted instead). A page answering an error is where the canvas is
          // too; the same page working later is noted again, and loaded again.
          if (!nav.current.request && !s.definitionMode?.studio) noteCanvasAt(path, p.address, brokenPage);
          break;
        }
        // The preview server asked the page to load again for a change (#6937): whether it does is the editor's to say.
        case 'reloadHeld':
          void reloadHeld(m.navigationId);
          break;
        case 'history': {
          if (showsStudio() || s.definitionMode?.studio) break;
          const at = frameEntry(p);
          if (at && getState().mode === 'preview') {
            visitorAt(at);
            // The visitor went to another entry than the last (a link, a #section, Back): what a rise jump said was about
            // the place left, and the container it carried into Preview goes with it (#5056).
            if (movedOn(journeyRef.current.at, at)) visitorMovedOn();
          }
          if (at) setJourney(observe(journeyRef.current, at, getState().mode === 'preview'));
          break;
        }
        case 'scrollMotionPreviewResult':
          // What the page shows at the point of the rise the Inspector jumped to (#5056), for the jump still on its way.
          settleScrollMotionJump(p);
          break;
        case 'scrollMotionPreviewLeft':
          // The page was scrolled away from where the jump left it: what it said, and its mark, are about a place left.
          scrollMotionJumpLeft();
          break;
        case 'motion':
          // Whether the canvas shows reduced motion: the Inspector's Replay says why it is off.
          if (typeof p.reduce === 'boolean' && p.reduce !== getState().canvasReducedMotion) setState({ canvasReducedMotion: p.reduce });
          break;
        case 'colorScheme':
          // The site's Light/Dark switch, pressed in the preview: the canvas previews that palette, as its own control would.
          if ((p.scheme === 'light' || p.scheme === 'dark') && hasDarkPalette(st?.tokens)) setState({ previewScheme: p.scheme });
          break;
        case 'navigated': {
          if (showsStudio() || s.definitionMode?.studio) break;
          // Only the report for the page the editor last asked for counts while that request is on its way: a late
          // report for an earlier one must not switch back to a page the author has since left. In Preview, a
          // visitor's own link clicks then move the editor along with them; while editing, the page goes
          // nowhere the editor did not send it.
          const path = String(p.path);
          if (
            !followReport(
              nav.current,
              path,
              typeof p.navId === 'number' ? p.navId : null,
              viewKey(getState()),
              getState().mode === 'preview'
            )
          ) {
            // A visitor's own step that lands after Edit began goes back to the editor's page.
            if (typeof p.navId !== 'number') backToShownPage(path);
            break;
          }
          // The page the frame is showing, so following it below does not send the frame back there (which would
          // drop a #section the visitor's link went to, and its scroll position).
          frameAt.current = path;
          // A page that works, reached in place from an error page: where the author scrolls it is kept. One a new frame
          // opened on its way to a visitor's address goes back to where the author had that page (#4511).
          {
            const now = getState();
            const back = navigatedIn(scrollMemory.current, documentOf(session, m.navigationId), {
              workspace: now.snapshot?.workspaceKey ?? '',
              path,
              selection: now.selection ? refKey(now.selection) : null,
              now: Date.now(),
              error: p.error === true
            });
            if (back !== null) post('restoreScroll', { y: back });
          }
          if (getState().mode === 'preview' && typeof p.navId !== 'number') recoverySeq.current++;
          notePostPreviewAt(path);
          // The page arrived: it counts as working once it has gone a moment without an error.
          if (!getState().previewIssue) notePageWorking();
          // In Preview the page the frame is on is a visit, also when the editor opened it (the page picker).
          const at = journeyRef.current.at;
          if (getState().mode === 'preview' && at && samePath(addressPath(at.address), path))
            setJourney(observe(journeyRef.current, at, true));
          // An open edit is not ended here: one in the shared header outlives the page change, and the page
          // ends any other (its element goes away) with its own cancel.
          setState({ frameReady: !studioPending.current });
          // A page that arrived after the canvas reported it as too slow is no longer a problem.
          if (timedOut.current) {
            markTimedOut(false);
            setFrameError(null);
            setRetrying(false);
          }
          syncPage(path);
          followed(nav.current, viewKey(getState()));
          // A visitor's step followed in Edit (the frame was never asked for a page, so any address is followed) that
          // left the editor's page goes back to it.
          if (typeof p.navId !== 'number') backToShownPage(path);
          // Where the canvas went (Compare sizes, #5380): never a page it is being sent back from.
          if (!nav.current.request) noteCanvasAt(path, p.address, p.error === true);
          // What is outlined may be shown through a different placement on this page.
          syncTrack();
          // What the panel said about the last page's sends is not about this one, and nor is a live test's answer.
          setLastSend(null);
          setLiveRequest(null);
          setFormsView((v) => v + 1);
          // A selection made with the page change (a usage list showing a placement on another page) asked to be
          // scrolled to before this page was there: now it is.
          if (getState().mode !== 'preview') {
            const desc = descFor(getState().selection);
            if (desc) post('scrollTo', arrivalScroll(desc));
          }
          break;
        }
        case 'hover': {
          const chain = chainOf(p.chain);
          // The pointer left the page for the name of what it was over, or for its Add button: the hover stays (WCAG 1.4.13).
          if (!chain.length && overTag.current) {
            heldHover.current = true;
            break;
          }
          // Back on the page after a kept hover: the page dropped what it outlined when the pointer left, so it is told
          // again even when the hover is the same.
          const held = heldHover.current;
          heldHover.current = false;
          hoverChain.current = chain;
          const was = perfOn ? getOverlay().hover : null;
          resolveHover();
          if (held) syncTrack();
          // The pointer reached another element: its outline is timed from the move in the page to the frame that
          // paints it (the `canvas` scenario).
          if (perfOn) {
            perfCount('canvas.hoverReports');
            const now = getOverlay().hover;
            if (now && !sameRef(now, was)) hoverTimed.current = { key: refKey(now), at: typeof p.at === 'number' ? p.at : NaN };
          }
          break;
        }
        case 'cursor':
          shareCursorAt(p);
          break;
        case 'chatKey':
          // The page took a `/` away from its own fields for cursor chat (#4646): half of what opens a remark, the
          // real key press the main process passes on the other, so the page alone never opens one.
          slashOnPage('page');
          break;
        // Matched to the watch that asked for it, whatever the page's revision: sizes are sent only when they change.
        case 'columnGridMeasured':
          columnGridMeasured(p);
          break;
        case 'rects': {
          {
            const at = p.viewport as { scrollY?: unknown; width?: unknown; broken?: unknown } | undefined;
            if (at?.broken !== true) keepScroll(m.navigationId, at?.scrollY, at?.width);
            // Another width while a note shows: the place kept at the last one is no place at this one.
            else brokenAtWidth(scrollMemory.current, documentOf(session, m.navigationId), at.width);
            // Laid out at a size a double-click in Compare sizes put on the canvas: its edit begins now (#5506).
            if (typeof at?.width === 'number') {
              laidOut.current = { session, width: at.width };
              const edit = compareEdit.current;
              if (edit && edit.session === session && edit.width === at.width) {
                dropCompareEdit(compareEdit);
                edit.begin();
              }
            }
          }
          if (perfOn) {
            perfCount('canvas.rectReports');
            // The page's own time measuring is not part of what it reports.
            const { measureMs: _measureMs, ...report } = p;
            const seen = JSON.stringify(report);
            if (seen === lastReport.current) perfCount('canvas.rectReportsSame');
            lastReport.current = seen;
          }
          const hovered = rectList(p.hovered);
          const selected = rectList(p.selected);
          // The page drawing the selection's outline as it scrolls, as the editor would draw it now (the key it was drawn
          // for: the room, the zoom, the colour), for the selection the editor has: its own steps aside.
          const sel = s.selection;
          setPaged(
            typeof p.ghost === 'string' &&
              p.ghost === ghostKey.current &&
              sel &&
              JSON.stringify(descFor(sel)) === JSON.stringify(p.selectedDesc ?? null)
              ? JSON.stringify([refKey(sel), p.ghost])
              : null
          );
          // The pointer is on the name of what it was over (or its Add button): that element keeps its outline while it
          // rests there.
          const kept = !hovered.length && overTag.current;
          const measuredBefore = rectsFor.current;
          rectsFor.current = { selected: descOrNull(p.selectedDesc), hovered: kept ? rectsFor.current.hovered : descOrNull(p.hoveredDesc) };
          // A list that did not move keeps the one drawn, and a report where nothing moved changes nothing: the canvas is
          // not drawn again for it (the page reports every frame while anything moves). One measured for something else
          // is drawn, even with the same boxes: two elements can share a box, and what is drawn on it (an Add button)
          // belongs to the one it was measured for.
          const was = getOverlay().rects;
          const next = {
            selected: sameRects(selected, was.selected),
            hovered: kept ? was.hovered : sameRects(hovered, was.hovered),
            revealed: sameRects(rectList(p.revealed), was.revealed),
            headers: sameRects(rectList(p.headers), was.headers),
            // Kept with the hover it was measured around.
            nearby: kept ? was.nearby : sameRects(rectList(p.nearby), was.nearby ?? NO_NEARBY),
            within: kept ? was.within : sameRects(rectList(p.within), was.within ?? NO_NEARBY),
            selNearby: sameRects(rectList(p.selNearby), was.selNearby ?? NO_NEARBY),
            selWithin: sameRects(rectList(p.selWithin), was.selWithin ?? NO_NEARBY),
            marginNearby: sameRects(rectList(p.marginNearby), was.marginNearby ?? NO_NEARBY),
            front: p.front === true
          };
          const remeasured =
            !sameMeasured(measuredBefore.selected, rectsFor.current.selected) ||
            !sameMeasured(measuredBefore.hovered, rectsFor.current.hovered);
          // What changed of what the page measures goes to the overlay in one update, for the chrome that draws it alone:
          // the canvas is not drawn again for it (#3885).
          const measured: Partial<OverlayState> = {};
          if (
            remeasured ||
            next.selected !== was.selected ||
            next.hovered !== was.hovered ||
            next.revealed !== was.revealed ||
            next.headers !== was.headers ||
            (next.nearby ?? NO_NEARBY) !== (was.nearby ?? NO_NEARBY) ||
            (next.within ?? NO_NEARBY) !== (was.within ?? NO_NEARBY) ||
            next.selNearby !== (was.selNearby ?? NO_NEARBY) ||
            next.selWithin !== (was.selWithin ?? NO_NEARBY) ||
            next.marginNearby !== (was.marginNearby ?? NO_NEARBY) ||
            next.front !== !!was.front
          )
            measured.rects = next;
          // The others' marks: kept only when they move, as the slots' are.
          const peerBoxes: Record<string, Rect> = {};
          if (Array.isArray(p.marks))
            // As many as the page measures: the others' marks, then the comment pins' (#4547).
            for (const m of p.marks.slice(0, 80))
              if (m && typeof m.key === 'string') for (const r of rectList([m.box])) peerBoxes[m.key] = r;
          const peerSeen = JSON.stringify(peerBoxes);
          if (peerSeen !== markBoxesSeen.current) {
            markBoxesSeen.current = peerSeen;
            measured.marks = peerBoxes;
          }
          // Every box of the part the Inspector's Style edits (#4179), under what it was measured for: kept only when it
          // changes, as the slots' are.
          const reported = (p.stylePart ?? null) as { part?: unknown; boxes?: unknown } | null;
          const part =
            reported && typeof reported.part === 'string'
              ? { key: stylePartKey(p.selectedDesc, reported.part), boxes: rectList(reported.boxes) }
              : null;
          if (JSON.stringify(part) !== JSON.stringify(getOverlay().stylePart)) measured.stylePart = part;
          // The parts the selection's split handles name, under the selection they were measured for.
          const handleParts =
            p.handleParts === undefined && p.handleRows === undefined
              ? null
              : {
                  key: JSON.stringify(p.selectedDesc ?? null),
                  parts: handlePartsOf(p.handleParts),
                  rows: p.handleRows === undefined ? null : handleRowsOf(p.handleRows)
                };
          if (JSON.stringify(handleParts) !== JSON.stringify(getOverlay().handleParts)) measured.handleParts = handleParts;
          const slots = slotBoxes(p.slots);
          const slotsSeen = JSON.stringify(slots);
          if (slotsSeen !== slotRectsSeen.current) {
            slotRectsSeen.current = slotsSeen;
            measured.slots = slots;
          }
          // An element just inserted now shows in view (mounted, and scrolled to): its outline arrives with a brief
          // highlight. Only for a report measured for it, on its own page, while its outline is drawn (editing, the
          // frame showing the page the editor has, Site styles closed).
          const shownPage = st && s.pageId ? st.pages[s.pageId] : null;
          const drawn = s.mode === 'edit' && s.frameReady && !(s.rightTab === 'styles' && s.dockOpen);
          const own = drawn && shownPage && samePath(shownPage.route, frameAt.current) ? descFor(s.selection) : null;
          if (takeArrival(s.selection, arrivalShown(descOrNull(p.selectedDesc), own, selected[0], p.viewport)) && s.selection)
            setArrival({ key: refKey(s.selection), n: ++arrivals.current });
          const area = emptyAreaOf(p.empty);
          if (JSON.stringify(area) !== JSON.stringify(getOverlay().empty)) measured.empty = area;
          // What was measured on the page by request (Insert's click destination, #6828) may have moved with it.
          pageReported();
          // Kept only when it changes: the page reports every frame while it scrolls.
          const sp = spacingOf(p.spacing);
          const seen = JSON.stringify(sp);
          if (seen !== spacingSeen.current) {
            spacingSeen.current = seen;
            measured.spacing = sp;
          }
          // The query container around the selection, only from a report measured for the selection the editor has.
          const qw = p.queryWidth;
          const query =
            sel &&
            (qw === null || (typeof qw === 'number' && Number.isFinite(qw) && qw >= 0)) &&
            JSON.stringify(descFor(sel)) === JSON.stringify(p.selectedDesc ?? null)
              ? { key: queryKey(sel), width: qw }
              : null;
          if (JSON.stringify(query) !== JSON.stringify(getOverlay().queryWidth)) measured.queryWidth = query;
          const tall = (p.viewport as { height?: unknown } | undefined)?.height;
          const pageHeight = typeof tall === 'number' && Number.isFinite(tall) && tall > 0 ? tall : null;
          if (pageHeight !== getOverlay().pageHeight) measured.pageHeight = pageHeight;
          if (Object.keys(measured).length) setOverlay(measured);
          // Kept only when it changes, with the selection it was found in.
          const texts = { desc: JSON.stringify(p.selectedDesc ?? null), texts: selectedTextsOf(p.selectedTexts) };
          if (JSON.stringify(texts) !== JSON.stringify(selTextsAt.current)) {
            selTextsAt.current = texts;
            setSelTexts(texts);
          }
          break;
        }
        case 'select': {
          // A pick on a page the editor has not yet confirmed (one leaving) selects nothing: also one made while another
          // page chosen in Pages a moment ago waits to open, which then opens. Nor does one that arrives once a workspace
          // covers the canvas (#700): the page is out of sight. One on a page a save has not reached yet waits for it
          // (#735, #755: see the gate above the switch).
          if (!st || !s.frameReady || leavingForPage() || canvasCovered(activeWorkspace(s))) return;
          perfMark('canvas.select');
          pagePick();
          const chain = chainOf(p.chain);
          // The text a press of the pointer landed on, when a double-click there would type into it.
          const text = p.pointer === true ? inlineTextAt(chain, p.bind) : null;
          // The first press on a new site's main heading, not yet rewritten, while the right panel waits for the first
          // pick (#4994): the press puts the caret where it landed, as the Welcome screen promises, with the heading
          // selected as a double-click selects it. Not for a press held for the page to catch up, whose place in the text
          // may have moved, nor one that adds to the selection. The page answers only its latest press (or double-click).
          const hit = typeof p.hit === 'string' && p.hit.length <= 20 ? p.hit : undefined;
          if (text && hit && !held && !p.alt && !p.meta && pressBeginsHeadingEdit(s.snapshot, s.firstSteps, pickOpensDock(s), text)) {
            const opening = s.snapshot!.workspaceKey;
            notePressOnHeading(opening);
            selectOnPage(text.ref);
            holdTextHit(text.code ? text.desc : null);
            const panel = canvasPickPanel(getState());
            if (panel) setState(panel);
            // Refused by the page (a later press took over, or an update replaced the heading meanwhile): the next press
            // may begin one.
            beginTextEdit(text.ref, text.desc, hit, text.code, undefined, undefined, {
              fallback: () => forgetPressOnHeading(opening),
              how: 'begun-for-them'
            });
            break;
          }
          // A press on other text that ended an edit of the page's text (#5297): the editing carries on there, with the
          // caret where the press landed and the text selected as a double-click selects it, so typing goes on with no
          // second click. Not a press that adds to the selection, nor one held for the page to catch up once the keyboard
          // has left the page or gone to a field on it meanwhile (the author has moved on). Should the editor or the page
          // refuse it (a preview catching up, a later press, the text pressed gone), the keyboard goes where it goes for
          // any press.
          const moved = !!held && (!keyboardAt(s).frameFocused || frameTextFocus.active);
          if (text && hit && p.fromEdit === true && !p.alt && !p.meta && !moved) {
            selectOnPage(text.ref);
            holdTextHit(text.code ? text.desc : null);
            const panel = !held || held.right === rightSideKey(getState()) ? canvasPickPanel(getState()) : null;
            if (panel) setState(panel);
            const pressed = { pointer: p.pointer, picked: true, held: !!held };
            // Refused because the author took the keyboard elsewhere on the page meanwhile: it stays there.
            const refused = (reason?: string) => {
              if (reason !== 'keyboard' && keyboardLeavesPage(keyboardAt(getState()), pressed)) frameRef.current?.blur();
            };
            if (!beginTextEdit(text.ref, text.desc, hit, text.code, undefined, undefined, { fallback: refused })) refused();
            break;
          }
          const next = pick(chain, !!p.alt || !!p.meta);
          const before = JSON.stringify(s.selection ?? null);
          // A click inside one item of a section's list that selects the whole section opens that item's row in the
          // section's list (#4045): held before the selection changes, so the list opens on it as it first shows.
          const clicked = !s.definitionMode && next && JSON.stringify(next) !== before ? clickedListItem(st, chain, next) : null;
          if (clicked && next) holdRevealedItem({ ref: next, list: clicked.list }, clicked.itemId);
          selectOnPage(next);
          // The marked words pressed, for an Edit text on what the press selected to begin on (#6360).
          holdTextHit(text?.code && next && !p.alt && !p.meta ? text.desc : null);
          // Text the press only selected, after one that typed into the new site's heading: how to type in it (#6366).
          // Marked text only where the page shows it as its property is (`rich`), or a double-click there begins no edit.
          const opening = s.snapshot?.workspaceKey;
          const types = !!text && (!text.code || p.rich === text.code.rich);
          const teach = types && next && !p.alt && !p.meta && opening && teachesTyping(opening);
          setTypeHint(teach ? { opening, selected: next, ref: text.ref, ...(text.code ? { bind: text.desc } : {}) } : null);
          // A pick the pointer made on the page leaves no focus ring in the Inspector (#1476). Compared whole, as the
          // Inspector keys its content (a part named in Component Studio is a new panel).
          if (p.pointer === true)
            pointerPickOnPage({ changed: JSON.stringify(getState().selection ?? null) !== before, madeAt: held?.madeAt });
          // The element picked shows in the Inspector, in the AI column's place where the AI shows (lib/right-rail), unless
          // the right side has changed since the click was made (one held for the page to catch up). Before the blur below,
          // so focus is still the page's and stays with the selection.
          const now = getState();
          // A right panel the project opened without in a narrow window comes forward for the first pick (#3765).
          // Not for a press on text the author can type into (#4994): the page keeps its room while they read and edit it.
          const panel = next && (!held || held.right === rightSideKey(now)) ? clickPickPanel(now, !!text) : null;
          if (panel) setState(panel);
          // A press of the pointer on the page makes the selection the keyboard's target (lib/clip-keys, #1361). Blurred
          // rather than moved, as pagePick does: the window's last input was a key, so a moved focus would draw a ring.
          if (keyboardLeavesPage(keyboardAt(s), { pointer: p.pointer, picked: !!next, held: !!held })) frameRef.current?.blur();
          break;
        }
        case 'dblclick': {
          if (!st || !s.frameReady || leavingForPage() || canvasCovered(activeWorkspace(s))) return;
          const chain = chainOf(p.chain);
          const ref = pick(chain, true);
          // Text a code placement's author marked, for what the double-click says when it cannot be typed over here.
          const marked = bindDescOf(p.bind);
          const code = marked && ref && !s.definitionMode ? codeTextTarget(st, marked) : null;
          const text = ref ? inlineTextAt(chain, p.bind, ref) : null;
          if (text) {
            selectOnPage(text.ref);
            holdTextHit(text.code ? text.desc : null);
            // The double-click it answers, so the edit starts at the word clicked (and not after a newer one).
            const hit = typeof p.hit === 'string' && p.hit.length <= 20 ? p.hit : undefined;
            beginTextEdit(text.ref, text.desc, hit, text.code, undefined, undefined, { how: 'asked' });
          } else if (ref) {
            // Nothing here to type into: the double-click asks for the element's Inspector (lib/right-rail).
            selectOnPage(ref, doubleClickPanel(s));
            holdTextHit(null);
            nothingToType(s, st, ref, marked, code);
          }
          break;
        }
        case 'textCommit': {
          const editId = String(p.editId);
          const edit = pendingEdits.current.get(editId);
          if (!edit) break;
          endInlineEdit(editId);
          const d = descOrNull(p.desc);
          // Accept only the commit for an edit the editor started, on that exact element. Text whose element changed
          // or went away while it was typed (the page was updated from somewhere else) is still committed, against
          // the element as it was: it is checked before it is applied and kept for the author if it cannot be.
          if (!d || editDescKey(d) !== edit.desc) break;
          // Text the editor keeps nothing of goes back to what the page showed, so it never looks saved.
          const putBack = () => post('restoreText', { editId });
          if (!edit.base && !(edit.code ? canInlineEditCode(edit.code) : canInlineEdit(edit.ref))) {
            putBack();
            break;
          }
          // Rich text arrives as a copy of its structure (marks, lists and links included), plain text as a string.
          const dom = p.rich !== undefined ? richDom(p.rich) : null;
          const live = getState().snapshot?.state;
          // Links to entries' pages and terms' archives read back as what they were stored as (#2278).
          const rich = dom
            ? blocksFromDom(dom, live?.pages ?? {}, undefined, live ? collectionIndexRoutes(live) : {}, live ? linkRoutes(live) : {})
            : null;
          // Plain text of any length the page could send is held to its field's own limit when it is saved (#1447).
          const value = rich ? rich.blocks : p.rich === undefined && typeof p.text === 'string' ? p.text : null;
          if (rich?.droppedLinks) {
            toast('A link pointed to something that is not a page, web address, email or phone number, so it was removed.', 'error');
            reportRefused('A link pointed to something that is not a page, web address, email or phone number, so it was removed.');
          }
          // Rich text with more blocks than a field takes goes on to be refused there, with its text offered back.
          if (value === null) {
            toast('That text change could not be saved.', 'error');
            reportRefused('That text change could not be saved.');
            putBack();
            break;
          }
          // Typed on the page, like any typed edit: if the AI ran meanwhile, it is the edit of the text as it was
          // when editing began, checked before it is applied (held while the AI works).
          const snap = getState().snapshot;
          const typedText = typeof value === 'string' ? value : richTextToMarkdown(value, snap?.state.pages ?? {});
          // The words handed back are kept as the edit's last draft before they go to be saved, so a crash before the
          // save lands still finds them (lib/canvas-drafts); a save that lands drops them.
          const opening = edit.base?.workspaceKey;
          const kept =
            edit.kept && opening
              ? { id: editId, seq: keepCanvasDraft(opening, editId, canvasDraftOf(edit.kept, value, typedText, p.rich)) }
              : undefined;
          // An edit that leaves the field as it was rebuilds nothing: the page puts back the text it showed.
          const restore = (r: 'restore' | void) => {
            if (kept && opening) canvasDraftCommitted(opening, editId, r);
            if (r === 'restore') putBack();
          };
          const commit = (base: typeof edit.base | undefined) =>
            edit.code ? commitCodeText(edit.code, value, base) : commitText(edit.ref, value, base);
          // Kept text put back on its element is saved only by the author leaving it: handed back by a re-render (the
          // AI's work arriving, say), it waits for them to look, whatever the page showed.
          const restoredDetached = !!edit.base && !!edit.restored && p.detached === true;
          if (!restoredDetached && (snap?.aiBusy || aiActivity() !== edit.ai))
            commitDraft(edit.base, () => void commit(edit.base).then(restore), typedText, { check: true, ...(kept ? { kept } : {}) });
          else {
            // Built from the field editing began on, and written only while it still holds what it held then (see
            // commitOps). Text handed back because an update re-rendered its element may have been typed over text
            // the page showed before it caught up with the project: then it waits for the author to look.
            // Rich text has no plain baseline to compare, so a re-rendered one always waits for the author to look.
            const shown = p.detached === true && typeof p.before === 'string' ? p.before : null;
            const shows = (base: NonNullable<typeof edit.base>, words: string) =>
              edit.code ? showsCodeText(base, edit.code, words) : showsInlineText(base, edit.ref, words);
            const review =
              restoredDetached ||
              (!!edit.base && p.detached === true && (shown === null ? Array.isArray(value) : !shows(edit.base, shown)));
            commitDraft(edit.base, () => void commit(edit.base ?? undefined).then(restore), typedText, {
              ...(review ? { review, ...(shown !== null && !edit.restored ? { shown } : {}) } : {}),
              ...(kept ? { kept } : {})
            });
          }
          break;
        }
        case 'textEditChanged': {
          // Whether an open edit's text differs from what it began as: the toolbar says Unsaved change only then (#3768).
          const edit = pendingEdits.current.get(String(p.editId));
          const d = descOrNull(p.desc);
          if (!edit || !d || editDescKey(d) !== edit.desc || typeof p.changed !== 'boolean') break;
          edit.changed = p.changed;
          markDraft(
            CANVAS_DRAFT,
            [...pendingEdits.current.values()].some((e) => e.changed)
          );
          break;
        }
        case 'textEditStarted': {
          const edit = pendingEdits.current.get(String(p.editId));
          if (!edit) break;
          edit.started = true;
          textEditStarted(edit);
          if (edit.how && edit.base) {
            noteTypingBegun(edit.base.workspaceKey, edit.how);
            if (edit.how === 'asked') setTypeHint(null);
          }
          // Kept text put back is on its element now, to carry on with: it is no longer on offer.
          if (edit.restored) takeCanvasDraftOffer(String(p.editId));
          break;
        }
        case 'textDraft': {
          // What is typed in an edit, as it is typed, kept on this computer through a crash (lib/canvas-drafts).
          const editId = String(p.editId);
          const edit = pendingEdits.current.get(editId);
          const d = descOrNull(p.desc);
          if (!edit?.kept || !edit.base || !d || editDescKey(d) !== edit.desc) break;
          const opening = edit.base.workspaceKey;
          if (p.unchanged === true) {
            dropCanvasDraft(opening, editId);
            break;
          }
          const dom = p.rich !== undefined ? richDom(p.rich) : null;
          const live = getState().snapshot?.state;
          const rich = dom
            ? blocksFromDom(dom, live?.pages ?? {}, undefined, live ? collectionIndexRoutes(live) : {}, live ? linkRoutes(live) : {})
            : null;
          const value = rich ? rich.blocks : p.rich === undefined && typeof p.text === 'string' ? p.text : null;
          if (value === null) break;
          const draft = canvasDraftOf(
            edit.kept,
            value,
            typeof value === 'string' ? value : richTextToMarkdown(value, live?.pages ?? {}),
            p.rich
          );
          // Rich text too large for the page to copy whole comes as its words alone: kept to be copied, never put back.
          keepCanvasDraft(opening, editId, p.wordsOnly === true && typeof value === 'string' ? { ...draft, wordsOnly: true } : draft);
          break;
        }
        case 'checkLink': {
          // A destination typed in the page's link field, checked against the site's pages before the words are
          // linked: the field keeps it, and says what is wrong, until it names somewhere the site can link to.
          if (!pendingEdits.current.has(String(p.editId)) || typeof p.href !== 'string') break;
          const live = getState().snapshot?.state;
          const problem = inlineLinkProblem(
            p.href.slice(0, 2000),
            live?.pages ?? {},
            live ? collectionIndexRoutes(live) : {},
            live ? linkRoutes(live) : {}
          );
          post('linkChecked', { check: p.check, ...(problem ? { problem } : {}) });
          break;
        }
        case 'standInShown':
          // Which of a change's new elements the page shows at once, or that it has taken them away (lib/stand-ins).
          standInReport(
            String(p.id ?? ''),
            p.ended === true ? null : Array.isArray(p.shown) ? p.shown.filter((i: unknown): i is number => Number.isSafeInteger(i)) : []
          );
          break;
        case 'linkDropped':
          // Saving or leaving handed back the text without the link still being typed there.
          if (pendingEdits.current.has(String(p.editId))) {
            toast('The link you were typing on the page was not applied, so it was left out.', 'error');
            reportRefused('The link you were typing on the page was not applied, so it was left out.');
          }
          break;
        case 'textCancel': {
          const edit = pendingEdits.current.get(String(p.editId));
          if (!edit) break;
          endInlineEdit(String(p.editId));
          // The page found nothing to edit where it was asked to begin: the edit goes where it was asked to instead.
          if (!edit.started) edit.fallback?.(typeof p.reason === 'string' ? p.reason : undefined);
          // Ended with nothing to save (Escape, or the text as it was): what was kept of it goes. Kept text put back
          // whose element the page could not find stays on offer.
          if (edit.restored && !edit.started)
            toast('That text could not be put back on the page. Copy it from its notice instead.', 'error');
          else if (edit.kept && edit.base)
            (p.reason === 'too-large' ? canvasDraftRefused : dropCanvasDraft)(edit.base.workspaceKey, String(p.editId));
          if (p.reason === 'too-large') {
            // Said with the limit of the field the text was for, which no other panel lifts (#1447).
            const snap = getState().snapshot;
            const message = canvasTooLargeReport(p, snap ? canvasTextLimit(snap, edit) : null);
            toast(message, 'error');
            reportRefused(message);
          }
          break;
        }
        case 'key':
          // Shortcuts are taken from trusted keyboard input (see App), never from the page. Escape only hides the
          // hover name (WCAG 1.4.13), which changes nothing in the project, so the page's report of it counts.
          if (p.key === 'Escape' && getOverlay().hover) setTagHidden(true);
          break;
        case 'textFocus':
          frameTextFocus.active = p.on === true;
          break;
        case 'editLeftByKey':
          // Enter or Escape ended an edit of the page's text, which keeps the focus: it comes back for the selection.
          if (keyboardLeavesPage(keyboardAt(s))) frameRef.current?.blur();
          break;
        case 'commentPoint': {
          // A click on the page in Comment pin mode (#4547): a pin dropped where it landed, on the page the editor shows.
          if (!st || !s.frameReady || leavingForPage() || canvasCovered(activeWorkspace(s))) return;
          const at = commentPointOf(p);
          if (at) dropPin(at.chain, at.rects, at.at, at.scroll, at.nths);
          break;
        }
        case 'contextmenu': {
          if (!st || !s.frameReady || leavingForPage() || canvasCovered(activeWorkspace(s))) return;
          const fr = frameRef.current!.getBoundingClientRect();
          const z = currentZoom();
          const at = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
          const x = fr.left + at(p.x) * z;
          const y = fr.top + at(p.y) * z;
          // A right-click on a column's number (#4895) opens the grid's settings, and leaves the page's selection be.
          // The numbers take no pointer themselves, so a click and hover there still reach the page beneath.
          if (onColumnNumber(x, y, document)) {
            setState({ columnGridOpen: true });
            break;
          }
          pagePick();
          const chain = chainOf(p.chain);
          const ref = pick(chain, false);
          if (!ref && s.definitionMode) {
            setState({ selection: null });
            break;
          }
          const text = ref ? inlineTextAt(chain, p.bind) : null;
          if (ref) selectOnPage(ref, canvasPickPanel(s) ?? {});
          // The menu's Edit text begins on the words right-clicked (#6360).
          holdTextHit(text?.code ? text.desc : null);
          openContextMenu(x, y, ref);
          break;
        }
        case 'download': {
          // Previewing: a link to one of the site's documents. Visitors download it; the preview does not.
          const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'the document';
          toast(`Visitors download ${name} from this link. The preview doesn’t download files; export the website to try it.`, 'info');
          break;
        }
        case 'openFile': {
          // Previewing: a link that opens one of the site's files, which the preview's frame stays out of.
          const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'the file';
          toast(`Visitors open ${name} from this link. The preview shows pages; export the website to try it.`, 'info');
          break;
        }
        case 'feed': {
          // Previewing: a link to one of the site's RSS feeds (#3139), which feed readers read: the preview shows pages.
          const path = typeof p.path === 'string' ? p.path.slice(0, 100) : '/rss.xml';
          toast(
            `Visitors open the site’s RSS feed (${path}) from this link, or add it to their feed reader. The preview shows pages, so it stays here.`,
            'info'
          );
          break;
        }
        case 'shopView': {
          // The sample banner's way to what visitors see without a store (#6474, generator/commerce/ShopNote.svelte).
          // Only while the canvas is the page in view.
          if (!s.frameReady || leavingForPage() || canvasCovered(activeWorkspace(s)) || !isShopView(p.view)) break;
          void switchShopView(p.view);
          break;
        }
        case 'mediaAction': {
          // An empty media section's own button on the canvas (#6771, the editor-only placeholder a Video, Map, Embed or a
          // list of images shows until it has content): the section, selected, with the Inspector open on the field that
          // fills it, opened as the button promised (a choice's list shown, Choose images pressed). Only while the canvas is the
          // page in view, and only for a field the section has.
          if (!st || !s.frameReady || leavingForPage() || canvasCovered(activeWorkspace(s))) break;
          const prop = typeof p.prop === 'string' ? p.prop.slice(0, 100) : '';
          // An address that failed is selected to be typed over; otherwise the field's choice opens.
          const control = p.control === 'replace' ? 'replace' : 'open';
          const at = pick(chainOf(p.chain), false);
          const opening = s.snapshot?.workspaceKey;
          if (!at || !prop || !opening || at.instancePath.length || at.partId) break;
          const node = treeFor(st, at.owner)?.nodes[at.nodeId];
          const def = node?.kind === 'instance' ? st.components[node.definitionId] : undefined;
          const schema = def?.properties[prop];
          if (!schema) break;
          pagePick();
          selectOnPage(at);
          setState({
            mode: 'edit',
            rightTab: 'inspect',
            dockOpen: true,
            inspectorFocus: inspectorFocusRequest({
              opening,
              owner: at.owner,
              nodeId: at.nodeId,
              prop,
              control,
              label: schema.label ?? prop
            })
          });
          break;
        }
        case 'openShopifySettings': {
          // A shop section's way to the store the site lacks (#4224, generator/commerce/ShopNote.svelte): Site settings >
          // Shopify store, where Project health's finding about it leads too. Only while the canvas is the page in view.
          if (!s.frameReady || leavingForPage() || canvasCovered(activeWorkspace(s))) break;
          openEditorDestination({ kind: 'siteSection', section: 'site-shopify' });
          break;
        }
        case 'componentLeave': {
          // Previewing in Component Studio: a link or form that would leave the component stays.
          if (!showsStudio()) break;
          const to = typeof p.to === 'string' ? p.to.slice(0, 300) : '';
          toast(
            to
              ? `Visitors go to ${to} from this link. Component Studio shows the component on its own, so it stays here.`
              : 'This form opens another address. Component Studio shows the component on its own, so it stays here.',
            'info'
          );
          break;
        }
        case 'fileDrag':
          // A file dragged from the desktop straight onto the page (#4563): the window takes the drag from here.
          window.dispatchEvent(new Event(PAGE_FILE_DRAG));
          break;
        case 'externalLink': {
          // Previewing: a link that leaves the site opens outside the app, after the visitor's-eye check here.
          const link = externalLink(p.href);
          if (!link) {
            toast('This link can’t be opened from the preview.', 'error');
            break;
          }
          confirmOpenExternal(link);
          break;
        }
        case 'runtimeError': {
          // While a build error stands, Vite's overlay covers the page: another problem on it (a placement's note reported
          // as the page arrived) is not shown in its place, nor ends its recovery.
          if (p.build !== true && buildIssue.current && getState().previewIssue === buildIssue.current) break;
          if (p.build === true) {
            gate.current!.failed();
            raiseBuildError(p, typeof p.revision === 'number' && Number.isSafeInteger(p.revision) ? p.revision : null, buildWhereOf(m));
            if (!showsStudio()) break;
          }
          const message = String(p.message).slice(0, 400);
          const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
          noteIssue(
            message,
            [text(p.file), text(p.stack), message],
            typeof p.revision === 'number' && Number.isSafeInteger(p.revision) ? p.revision : null
          );
          markTimedOut(false);
          setFrameError(message);
          setRetrying(false);
          break;
        }
        case 'overlayCleared': {
          // An update cleared Vite's overlay from the page (#4509): the build error it showed is mended, without a change
          // of the editor's to say so (a file fixed outside the app). Only this document's, and only that error.
          const view = frameView.current!.view;
          if (!view || navigationDocument(m.navigationId) !== navigationDocument(view.navigationId)) break;
          if (timedOut.current || !buildIssue.current || getState().previewIssue !== buildIssue.current) break;
          // A page that never said it was there (an error page under the overlay) is loaded again by the recovery.
          if (!getState().frameReady) break;
          setFrameError(null);
          errorAt.current = null;
          notePageWorking();
          break;
        }
        case 'revisionApplied': {
          const at = typeof p.revision === 'number' && Number.isSafeInteger(p.revision) ? p.revision : undefined;
          // The page shows that revision now (src/shared/perf.ts).
          perfMark('canvas.revisionApplied', { revision: at ?? null });
          if (at !== undefined) {
            shownRevision.current = at;
            gate.current!.shown(at);
            // The frame has told the preview server too (src/runtime/bridge.client.js): a preview waiting for it goes in.
            frameApplied.current = Math.max(frameApplied.current ?? at, at);
            if (studioSwap.current && at >= studioSwap.current.revision) swapStudio();
          }
          // A change shown by the page clears its own error, not the canvas's report that a page never arrived, and not
          // an error the page had while showing this same change (the change that broke it, shown a moment later).
          const sameChange = at !== undefined && errorAt.current !== null && at <= errorAt.current;
          // Nor a build error the page says still stands (#4509): a change that touched none of its files mends nothing.
          const stillBroken = p.buildBroken === true && !!buildIssue.current && getState().previewIssue === buildIssue.current;
          if (!timedOut.current && !sameChange && !stillBroken) {
            setFrameError(null);
            errorAt.current = null;
            notePageWorking(at);
          }
          // The page now shows the latest change (a last section deleted): what is measured on it is measured again.
          setApplied((n) => n + 1);
          break;
        }
        case 'forms':
          setForms(formsOf(p.forms));
          break;
        case 'formMarked': {
          const report = formMarkedOf(p);
          if (report) noteMarked(report);
          break;
        }
        case 'formResult': {
          const send = formSendOf(p);
          // A live test's reports count only for the test the editor asked for.
          if (!send || (send.kind === 'live' && send.requestId !== liveRequestRef.current)) break;
          if (send.kind === 'live' && sendSettled(send)) setLiveRequest(null);
          // A practice send answered in the page is Get started's rehearsal of the site's form (#5878): it sent nothing.
          if (send.kind === 'practice' && sendSettled(send)) {
            const now = getState();
            noteFormPractised(now.snapshot?.workspaceKey, previewAt(now));
          }
          setLastSend(send);
          break;
        }
        case 'measured': {
          const w = measureWaiters.current.get(String(p.requestId));
          if (w) {
            measureWaiters.current.delete(String(p.requestId));
            w(unmeasured ? null : p.rects);
          }
          break;
        }
        case 'edgeTried': {
          const w = measureWaiters.current.get(String(p.requestId));
          if (w) {
            measureWaiters.current.delete(String(p.requestId));
            w(unmeasured ? null : p.rects);
          }
          break;
        }
        case 'spaceMeasured': {
          const w = measureWaiters.current.get(String(p.requestId));
          if (w) {
            measureWaiters.current.delete(String(p.requestId));
            w(unmeasured ? null : p.px);
          }
          break;
        }
        case 'surroundingsMeasured': {
          const w = measureWaiters.current.get(String(p.requestId));
          if (w) {
            measureWaiters.current.delete(String(p.requestId));
            w(unmeasured ? null : p.surround);
          }
          break;
        }
        case 'computedMeasured': {
          const w = measureWaiters.current.get(String(p.requestId));
          if (w) {
            measureWaiters.current.delete(String(p.requestId));
            w(unmeasured ? null : p);
          }
          break;
        }
        case 'pointed': {
          const w = measureWaiters.current.get(String(p.requestId));
          if (w) {
            measureWaiters.current.delete(String(p.requestId));
            w(unmeasured ? null : p);
          }
          break;
        }
      }
    };
    /**
     * A press or double-click on one of Compare sizes' pages (#5506, lib/compare-pick), taken as the same on this page
     * would be, at that size: the canvas shows the size (its width, and the Style section's scope with it, as choosing
     * the size does: previewSize), selects what was pressed with its own pick, and shows it here; a double-click on text
     * begins its edit here, on the copy and word pressed, once the page is laid out at that width, so it is the copy the
     * size shows. Not taken (false) where a pick on this page would not be: Preview, a comment pin's place being chosen,
     * Component Studio, a page not ready or being left, the canvas covered, or what was pressed gone from the project. A
     * press made while a save is on its way waits for the page to show it, as one here does (`held`); a double-click
     * then is let go.
     */
    const fromCompare = (made: ComparePick, held?: HeldPick): boolean => {
      const s = getState();
      const st = s.snapshot?.state;
      if (!st || s.mode !== 'edit' || !s.frameReady || commentModeOn(s) || s.definitionMode?.studio) return false;
      if (canvasCovered(activeWorkspace(s)) || leavingForPage()) return false;
      if (held && (held.session !== session || held.scene !== sceneKey(s) || held.selection !== selectionKey(s))) return false;
      const chain = chainOf(made.chain);
      // A press on no element of the project's (the page's own margin) selects nothing, as on the canvas.
      if (chain.length && !clickTargetIn(st, chain)) return false;
      // Another press or double-click since: an edit still waiting for the canvas's width is not the one wanted now.
      dropCompareEdit(compareEdit);
      if (pageBehind()) {
        if (made.double) return false;
        const at: HeldPick = held ?? {
          session,
          scene: sceneKey(s),
          selection: selectionKey(s),
          right: rightSideKey(s),
          madeAt: performance.now()
        };
        gate.current!.hold(() => setTimeout(() => onComparePick.current?.(made, at)));
        return true;
      }
      pagePick();
      const width = VIEWPORT_PRESETS[made.size];
      // The pick below reveals its own target. Don't also scroll to the previous selection.
      previewSize(made.size, { revealSelection: false });
      // Shown here, also when it is selected already and has scrolled out of view (as a Layers row shows its layer).
      const show = (ref: ElementRef | null, also: Parameters<typeof setState>[0] = {}) =>
        setState({ ...also, selection: ref, ...(ref ? { showSelection: getState().showSelection + 1 } : {}) });
      if (!made.double) {
        const next = pick(chain, made.deep);
        const before = JSON.stringify(s.selection ?? null);
        // A press inside one item of a section's list opens that item's row in the list, as on the canvas (#4045).
        const clicked = !s.definitionMode && next && JSON.stringify(next) !== before ? clickedListItem(st, chain, next) : null;
        if (clicked && next) holdRevealedItem({ ref: next, list: clicked.list }, clicked.itemId);
        show(next);
        // The marked words pressed, for an Edit text on what the press selected to begin on, as on the canvas (#6360).
        const pressed = next && !made.deep ? inlineTextAt(chain, made.bind) : null;
        holdTextHit(pressed?.code ? pressed.desc : null);
        pointerPickOnPage({ changed: JSON.stringify(getState().selection ?? null) !== before, madeAt: held?.madeAt });
        const now = getState();
        const panel = next && (!held || held.right === rightSideKey(now)) ? clickPickPanel(now, false) : null;
        if (panel) setState(panel);
        return true;
      }
      const ref = pick(chain, true);
      const marked = bindDescOf(made.bind);
      const code = marked && ref && !s.definitionMode ? codeTextTarget(st, marked) : null;
      const text = ref ? inlineTextAt(chain, made.bind, ref) : null;
      if (!text) {
        if (ref) {
          show(ref, doubleClickPanel(s));
          nothingToType(s, st, ref, marked, code);
        }
        return true;
      }
      show(text.ref);
      holdTextHit(text.code ? text.desc : null);
      // The copy pressed: of the marked text, or of the element whose text it is, and the word pressed inside it.
      const edited = text.code ? undefined : chain.findIndex((d) => sameMeasured(d, text.desc));
      const copy = edited === undefined ? nthOf([made.bindNth], 0) : nthOf(made.nths, edited);
      const place = placeIn(made.place, edited);
      const from = { ...(copy !== undefined ? { nth: copy } : {}), ...(place ? { place } : {}) };
      // Where the keyboard was as the double-click was made: one taken elsewhere since (the Inspector) keeps it there.
      const focusAt = made.focus !== undefined ? made.focus : document.activeElement;
      const begin = () => {
        const now = getState();
        if (now.mode !== 'edit' || !now.frameReady || now.viewport !== width || !sameRef(now.selection, text.ref) || pageBehind()) return;
        if (document.activeElement !== focusAt) return;
        frameRef.current?.focus();
        beginTextEdit(text.ref, text.desc, undefined, text.code, undefined, undefined, { from, how: 'asked' });
      };
      if (laidOut.current?.session === session && laidOut.current.width === width) begin();
      else compareEdit.current = { session, width, begin, timer: setTimeout(() => dropCompareEdit(compareEdit), COMPARE_EDIT_MS) };
      return true;
    };
    onComparePick.current = fromCompare;
    pageMessage.current = handle;
    const onMsg = (e: MessageEvent) => {
      const known = viewNow();
      const m = acceptMessage(e, frameRef.current, origin, session, known);
      if (!m) return;
      // The person is working in the page: a tooltip the editor's chrome still shows gives way, whatever the canvas does with it.
      if (inPage(m)) {
        if (m.type === 'hover') pointerInFrame(typeof m.payload.at === 'number' ? m.payload.at : undefined);
        else dismissTooltip();
      }
      // Each page says it is ready with the port the canvas watches it over (lib/preview-liveness): the frame's page is
      // this one now, whatever the canvas makes of its `ready`.
      if (m.type === 'ready') adoptLivenessPort(e.ports?.[0] ?? null);
      // A page loaded, moved on in place or caught up with a change: what it reports from here on is about that.
      frameView.current = { session, view: viewAfter(m, known) };
      // A measurement the editor waits on, taken from a page or revision since left (or asked of one the frame had
      // left when it got the request), answers as nothing measured.
      const unmeasured = staleFor(m, frameView.current.view) || m.payload.unmeasured === true;
      // The page's reports of what moved under the pointer and where its outlines are, timed with the render and
      // commit each sets off (the `canvas` scenario).
      // A report of where the outlines are says how long the page spent measuring them (`pageMs`).
      if (perfOn && (m.type === 'rects' || m.type === 'hover'))
        perfWork(
          `canvas.${m.type}`,
          () => handle(m, unmeasured),
          typeof m.payload.measureMs === 'number' ? { pageMs: m.payload.measureMs } : undefined
        );
      else handle(m, unmeasured);
    };
    onMessage.current = onMsg;
  }); // re-bound each render so handlers see fresh origin/session
}

/** A canvas edit's draft to keep: where it was typed, and what is typed now (`rich`, as the page copied it). */
function canvasDraftOf(base: NonNullable<PendingTextEdit['kept']>, value: CanvasDraft['value'], text: string, rich: unknown): CanvasDraft {
  return { ...base, value, text, ...(Array.isArray(value) && Array.isArray(rich) ? { rich } : {}) };
}
