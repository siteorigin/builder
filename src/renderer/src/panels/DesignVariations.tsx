/**
 * Design Variations (#5175): the branches of a conversation's family (#5166) side by side, each a live page of its
 * branch's design (#5172) on the preview server running now, over the centre of the editor between the sidebars. The
 * chat stays open beside it: an artboard's Open in chat shows that branch's conversation there, and what is sent from
 * it updates the artboard as its branch's head moves.
 *
 * Each artboard prepares a preview of its own (lib/branch-preview-loader) in a measuring frame (MEASURING_SESSION_PREFIX)
 * with a session of its own, so none of them speaks for the canvas, which stays loaded under the stage. Every artboard
 * is laid out at one width (Desktop, Tablet or Phone) and drawn at one scale (Fit, or a step of the zoom bar), shows one
 * page (badged where a branch's design lacks it), and, with Sync scroll, follows the one the author scrolls. The branch
 * the chat has open is the one on the canvas, ringed and badged. An optional Baseline shows the design the first forked
 * branch on the stage started from, named after every branch shown that was forked there with it (#5408). A fork's
 * More menu promotes it (#5435): its whole design applied to the conversation the family started from, which opens in
 * the chat, with the other variations archived if the author asks, ending the comparison (lib/variation-promote).
 *
 * Escape (Editor's handleShortcut) or the close button leave it, back to the single canvas.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, CircleAlert, CornerLeftUp, Ellipsis, GitBranch, Merge, MessageSquare, Minus, Plus, X } from 'lucide-react';
import type {
  BranchPreviewPage,
  BranchPreviewSource,
  CanvasBranch,
  ConversationSummary,
  RunState,
  RunStatus,
  SavedVersionPageInfo
} from '@shared/api';
import { acceptMessage, newSessionId, postToFrame, viewAfter, type FrameView } from '@shared/bridge';
import { cleanTitle, NEW_CONVERSATION, TITLE_MAX } from '@shared/conversations';
import { BOARD_SESSION_PREFIX } from '@shared/measuring-frame';
import { presetForWidth } from '@shared/styles';
import {
  afterEditsOpen,
  api,
  confirmDialog,
  errorText,
  getState,
  openThread,
  setState,
  toast,
  undoAction,
  useStore,
  withdrawConfirm,
  type RunEnd
} from '../store';
import { Field, Modal, Segmented, Spinner, useMenu, type MenuItem, type MenuTriggerProps } from '../components/ui';
import { Tooltip, untruncated } from '../components/Tooltip';
import { boardZoomStep, holdBoardZoom, wheelZoom, type BoardZoom } from '../lib/board-zoom';
import {
  askDeleteConversation,
  conversationEditHeldNow,
  forgetConversation,
  missingFile,
  renamedConversation
} from '../lib/conversation-edits';
import { isImeComposing } from '../lib/ime';
import { BranchPreviewLoader, type BranchPreviewState } from '../lib/branch-preview-loader';
import {
  ARTBOARD_GAP,
  MAX_ARTBOARDS,
  MIN_ARTBOARDS,
  VARIATION_WIDTHS,
  askedSelection,
  baselineNote,
  baselineOf,
  baselineTip,
  familyMembers,
  familyOf,
  firstSelection,
  fitLayout,
  zoomLayout,
  hasBranches,
  keptSelection,
  pageUnion,
  promoteOthers,
  promoteTarget,
  rememberedSelection,
  toggledSelection,
  variationWidth,
  type FamilyMember,
  type VariationBackdrop,
  type VariationWidth
} from '../lib/design-variations';
import { closeDesignVariations, combineVariations, handOffToParent, keepDesignVariationsSelection } from '../lib/actions';
import { appliedMessage } from '../lib/variation-adopt';
import { promoteVariation, promotionUnderWay } from '../lib/variation-promote';
import { AdoptVariation, adoptHeld } from './AdoptVariation';
import { handoffTarget } from '../lib/branch-handoff';
import { runLabel } from '../lib/conversations';
import { RunBadge } from './chat/RunBadge';
import { useEditorDirection } from '../lib/i18n';
import { useEditorScheme } from '../lib/appearance';
import './DesignVariations.css';

/** No request going: one object, so the store's selector returns the same value each time it is asked. */
const NO_RUNS: Record<string, RunState> = {};
const NO_ENDS: Record<string, RunEnd> = {};

/**
 * A branch's request that ended without doing all it was asked (#5402), as its artboard says it: the chat's word for
 * its turn (`label`, never color alone), what a screen reader hears as it ends (`said`), and why, until its turn's
 * result says (`why`).
 */
interface Unfinished {
  label: string;
  tone: string;
  said: string;
  why: string;
}
const UNFINISHED: Partial<Record<RunStatus, Unfinished>> = {
  partial: {
    label: 'Partly done',
    tone: '',
    said: 'the AI did part of the request in this branch',
    why: 'The AI did part of the request. Its chat says what is left.'
  },
  failed: {
    label: 'Failed',
    tone: ' red',
    said: 'the AI’s request in this branch failed',
    why: 'The AI’s request failed. Its chat says why.'
  },
  cancelled: {
    label: 'Stopped',
    tone: '',
    said: 'the AI’s request in this branch was stopped',
    why: 'The AI’s request was stopped before it finished.'
  },
  conflicted: {
    label: 'Needs your review',
    tone: ' amber',
    said: 'the AI’s request in this branch needs your review',
    why: 'A file changed outside SiteOrigin Builder, so the AI’s changes were kept for review in its chat.'
  }
};
/** A request that changed nothing and left what was asked unfinished: the chat's Not finished. */
const NOT_FINISHED: Unfinished = {
  label: 'Not finished',
  tone: '',
  said: 'the AI’s request in this branch is not finished',
  why: 'The AI’s request is not finished. Its chat says what is left.'
};
/** How `end` is said on its artboard while it did not do all it was asked; null for one that did (or a plain answer). */
const unfinishedOf = (end: RunEnd): Unfinished | null =>
  end.status === 'no-changes' ? (end.incomplete ? NOT_FINISHED : null) : (UNFINISHED[end.status] ?? null);

/** How long a page gets to load once prepared, before its artboard says it did not. */
const LOAD_MS = 15_000;
/** An artboard's name over its page, and the room under it. */
const LABEL = 34;
/** The room under a card's name, before its page: part of LABEL. */
const HEAD_GAP = 6;
/** A card narrower than this puts its actions on a second line under its name, which takes this much more room. */
const NARROW_CARD = 210;
const NARROW_EXTRA = 38;
/** A card at least this wide says its Use action in full. */
const WIDE_CARD = 360;
/** The room kept free under the artboards for the zoom bar floating over the stage's foot. */
const BAR_ROOM = 52;
/** How long a run of saves and replies settles before the branches' heads are prepared again. */
const SETTLE_MS = 300;
/** How long the stage settles after its pages are laid out again at a new width, or Sync scroll turns on. */
const SETTLE_LAYOUT_MS = 1000;

/** The calls an artboard's loader makes, in the opening it was made for. */
const calls = {
  prepare: (request: Parameters<typeof api.project.prepareBranchPagePreview>[0], opening: string) =>
    api.project.prepareBranchPagePreview(request, opening),
  release: (handle: string, opening: string) => api.project.releaseBranchPagePreview(handle, opening)
};

/** One artboard the stage shows: a branch at its head, or the baseline at the first forked branch's fork point. */
interface Board {
  key: string;
  source: BranchPreviewSource;
  title: string;
  /** What the baseline is the design of, said under its name. */
  note?: string;
  conversationId: string | null;
}

export function DesignVariations() {
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const conversation = useStore((s) => s.conversation);
  // The branch whose design the canvas holds, as main says (#5398): an open that couldn't put its design there leaves
  // it with the one before, while the chat shows the one opened.
  const onCanvas = useStore((s) => shownOnCanvas(s.snapshot));
  // Another branch's design is applied only onto the chat's own conversation, while the site's saves are its own.
  const holder = useStore((s) => s.snapshot?.canvasBranch?.conversationId ?? null);
  const adoptInto = conversation && conversation.id === holder ? holder : null;
  const runtime = useStore((s) => s.runtime);
  const url = runtime.state === 'ready' ? runtime.url : null;
  const revision = useStore((s) => s.snapshot?.revision);
  const canvasWidth = useStore((s) => s.viewport);
  const canvasPage = useStore((s) => s.pageId);
  /** The editor going to a page (Pages, the AI, a link followed): asked anew each time, even for the page it shows. */
  const reveal = useStore((s) => s.pageReveal);
  const editorDir = useEditorDirection();
  const uid = useId();
  const menu = useMenu();

  const [members, setMembers] = useState<FamilyMember[] | null>(null);
  /** Every conversation as main last listed them: what Delete's question says of a branch and of the branches forked from it. */
  const [listing, setListing] = useState<ConversationSummary[]>([]);
  /** The conversations archived as main last listed them (#5435): none to offer for archiving again. Null until read. */
  const [archived, setArchived] = useState<ReadonlySet<string> | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  /** The branches the stage was asked to show (Compare all directions, #5179), and the last such ask it showed. */
  const askedBranches = useStore((s) => s.designVariations?.select ?? null);
  const shownAsk = useRef<string[] | null>(null);
  const listedOnce = useRef(false);
  const [baseline, setBaseline] = useState(false);
  const [width, setWidth] = useState<VariationWidth>(() => {
    const p = presetForWidth(canvasWidth);
    return p === 'tablet' || p === 'phone' ? p : 'desktop';
  });
  const [zoom, setZoom] = useState<BoardZoom>('fit');
  // The backdrop follows the editor's appearance, so a dark editor never opens on a light slab, until the author picks one.
  const scheme = useEditorScheme();
  const [picked, setBackdrop] = useState<VariationBackdrop | null>(null);
  const backdrop: VariationBackdrop = picked ?? scheme;
  const runs = useStore((s) => s.aiRuns ?? NO_RUNS);
  const ends = useStore((s) => s.aiRunEnds ?? NO_ENDS);
  const [sync, setSync] = useState(true);
  /** The page every artboard shows, by ID: the canvas's as the stage opens, and as the editor goes to a page (#5404). */
  const [page, setPage] = useState<string | null>(canvasPage);
  /** That page is the one the editor went to since the stage opened, not one chosen here: it stays, had by a design or not. */
  const [followed, setFollowed] = useState(false);
  /** Each artboard's design's pages, as its last preparation gave them. */
  const [pagesOf, setPagesOf] = useState<Record<string, SavedVersionPageInfo[]>>({});
  /** Counts the moments the branches' heads may have moved: each prepares them again. */
  const [tick, setTick] = useState(0);

  // The family as main lists it: read as the stage opens, as the chat moves to another of its conversations, and as a
  // reply ends (a title it gave, a branch forked meanwhile).
  const [listed, setListed] = useState(0);
  const edited = useStore((s) => s.conversationsEdited);
  useEffect(() => {
    if (!conversation || !opening) return;
    let live = true;
    void api.ai.conversations().then(
      (r) => {
        if (!live || getState().snapshot?.workspaceKey !== opening) return;
        const family = familyMembers(conversation, listOf(r));
        // Its branches deleted but one: nothing is left to compare.
        if (!hasBranches(family)) return closeDesignVariations();
        setMembers(family);
        setListing(listOf(r) as ConversationSummary[]);
        setArchived(new Set(Array.isArray(r?.organization?.archived) ? r.organization.archived : []));
        // Asked for anew (the stage opened or compared again), those branches show; otherwise what was shown is kept.
        const ask = getState().designVariations?.select ?? null;
        const fresh = ask && ask !== shownAsk.current ? ask : null;
        if (fresh) shownAsk.current = fresh;
        // Whose design the canvas holds as the list answers: it may have changed hands while it was read.
        const held = shownOnCanvas(getState().snapshot);
        // Closed and opened again for this family in this project: the branches it showed (#5434), unless asked anew.
        const kept = getState().designVariationsKept;
        const remembered = kept && kept.opening === opening ? (kept.families[familyOf(conversation)] ?? null) : null;
        // The first list read puts the remembered branches back; the menu waits for it, so nothing ticked can replace them.
        const first = !listedOnce.current;
        listedOnce.current = true;
        setSelected((was) =>
          fresh
            ? askedSelection(fresh, family, held)
            : remembered && first
              ? rememberedSelection(remembered, family, held)
              : was.length
                ? keptSelection(was, family, held)
                : firstSelection(family, held)
        );
      },
      () => live && setMembers((was) => was ?? [conversation])
    );
    return () => {
      live = false;
    };
    // The conversation's own changes (a message, a title) are read with the list on a reply's end, not on each.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation?.id, opening, listed, edited, askedBranches]);

  // A reply that ended, in any of the family's branches, may have moved its head (and given it a title); a save of the
  // project moves the head of the branch on the canvas. Both are settled into one round of preparing, which main
  // answers at once for a head that hasn't moved.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (list = false) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        setTick((n) => n + 1);
        if (list) setListed((n) => n + 1);
      }, SETTLE_MS);
    };
    const off = api.on('ai:event', (e) => {
      if (e.kind === 'message' && e.message?.role === 'assistant' && e.message.result) settle(true);
    });
    settleRef.current = settle;
    return () => {
      clearTimeout(timer);
      off();
      settleRef.current = null;
    };
  }, []);
  const settleRef = useRef<((list?: boolean) => void) | null>(null);
  const firstRevision = useRef(true);
  useEffect(() => {
    if (firstRevision.current) return void (firstRevision.current = false);
    settleRef.current?.();
  }, [revision]);

  const family = members ?? (conversation ? [conversation] : []);
  const base = baselineOf(selected, family);
  const boards: Board[] = useMemo(
    () => [
      ...(baseline && base
        ? [
            {
              key: `base:${base.from.id}`,
              source: base.source,
              title: 'Baseline',
              note: baselineNote(base),
              conversationId: null
            }
          ]
        : []),
      ...selected.flatMap((id) => {
        const m = family.find((c) => c.id === id);
        return m ? [{ key: id, source: { conversationId: id, at: 'head' as const }, title: m.title, conversationId: id }] : [];
      })
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [baseline, base?.from.id, base && baselineNote(base), selected, members]
  );

  const pages = useMemo(() => pageUnion(boards.map((b) => pagesOf[b.key])), [boards, pagesOf]);
  // A board taken off forgets what its design had: put back, it says again before the page shown can give way.
  useEffect(() => {
    setPagesOf((was) => {
      const kept = Object.fromEntries(Object.entries(was).filter(([key]) => boards.some((b) => b.key === key)));
      return Object.keys(kept).length === Object.keys(was).length ? was : kept;
    });
  }, [boards]);
  // The editor going to another page, or to the one it shows again (Pages, the AI showing one, a link followed in the
  // preview), shows it on every artboard (#5404), as the top bar and the chat's scope name it. Not as the stage opens.
  const went = useRef({ page: canvasPage, reveal });
  useEffect(() => {
    const was = went.current;
    went.current = { page: canvasPage, reveal };
    if (canvasPage === was.page && (!reveal || reveal === was.reveal)) return;
    setPage(canvasPage);
    setFollowed(canvasPage !== null);
  }, [canvasPage, reveal]);
  // The page shown is one some design has: the canvas's page, else the first one listed, once any is. One chosen here
  // that none of the designs shown has any more (the board that had it taken off) gives way to the first, once every
  // board has said what it has. The page the editor went to stays, as the top bar and the chat name it: each design
  // that lacks it says so, and a page the AI has just made shows once its branch's head has it.
  const listedAll = boards.length > 0 && boards.every((b) => !!pagesOf[b.key]);
  useEffect(() => {
    if (!pages.length) return;
    if (page === null || (!followed && listedAll && !pages.some((p) => p.id === page))) setPage(pages[0]!.id);
  }, [page, pages, listedAll, followed]);
  /** The page the editor went to, as the canvas names it, while no design shown lists it (yet). */
  const canvasOwn = useStore((s) => {
    const all = s.snapshot?.state?.pages;
    return page && all && Object.hasOwn(all, page) ? all[page] : undefined;
  });
  const unlisted = followed && page !== null && canvasOwn && !pages.some((p) => p.id === page) ? canvasOwn : null;
  const asked: BranchPreviewPage = page ? { pageId: page } : null;

  // Laid out at the stage's width, as large as fits the room (Fit) or at the scale the author set.
  const row = useRef<HTMLUListElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) setRoom({ w: el.clientWidth, h: el.clientHeight });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pageWidth = variationWidth(width);
  // Fit shows every artboard at once, wrapped into even rows when one row would draw them too small to read (#5180); at a
  // scale the author set, as many share a row as the stage holds, so zooming never sends some of them off sideways.
  const chrome = { label: LABEL, bar: BAR_ROOM };
  const layout =
    zoom === 'fit' ? fitLayout(room, boards.length, pageWidth, chrome) : zoomLayout(room, boards.length, pageWidth, zoom, chrome);
  const scale = layout.scale;
  const drawn = useRef(scale);
  drawn.current = scale;
  // Its frames' height on screen and how many share a row: Fit's, or as many as the stage holds at the author's scale.
  const frameHeight = layout.height;
  const perRow = layout.perRow;
  // A trackpad's pinch and a Ctrl/Cmd+wheel (#5408), over the stage's own surface or over a page (whose bridge says so,
  // see Artboard): a burst of them is gathered into one change a frame, each taken in turn from the scale drawn (Fit's,
  // while it is Fit) or the one the last set.
  const wheeled = useRef<Array<readonly [deltaY: number, deltaMode: number]>>([]);
  const wheelFrame = useRef(0);
  const [zoomByWheel] = useState(() => (deltaY: number, deltaMode: number) => {
    wheeled.current.push([deltaY, deltaMode]);
    if (wheelFrame.current) return;
    wheelFrame.current = requestAnimationFrame(() => {
      wheelFrame.current = 0;
      const steps = wheeled.current;
      wheeled.current = [];
      setZoom((was) => {
        const from = was === 'fit' ? drawn.current : was;
        const to = steps.reduce((at, [d, m]) => wheelZoom(at, d, m), from);
        // Nothing moved (out past the least, in Fit): it stays Fit.
        return to === from ? was : to;
      });
    });
  });
  /** A zoom the author set by the bar or the keys: what a pinch had gathered but not yet drawn gives way to it. */
  const [zoomTo] = useState(() => (next: BoardZoom) => {
    cancelAnimationFrame(wheelFrame.current);
    wheelFrame.current = 0;
    wheeled.current = [];
    setZoom(next);
  });
  useEffect(
    () =>
      holdBoardZoom('variations', (command) => {
        if (command === 'zoom-fit') return zoomTo('fit');
        if (command === 'zoom-100') return zoomTo(1);
        const next = boardZoomStep(drawn.current, command === 'zoom-in' ? 1 : -1);
        if (next !== null) zoomTo(next);
      }),
    [zoomTo]
  );
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    // Its own listener, as React's are passive: the wheel neither scrolls the stage nor zooms the editor (Cmd+wheel
    // would scroll it).
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomByWheel(e.deltaY, e.deltaMode);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      cancelAnimationFrame(wheelFrame.current);
      wheelFrame.current = 0;
      wheeled.current = [];
    };
  }, [zoomByWheel]);
  const zoomIn = boardZoomStep(scale, 1);
  const zoomOut = boardZoomStep(scale, -1);
  const percent = Math.round(scale * 100);

  // Sync scroll: the artboard the author scrolls leads, and every other follows it. One the pointer or focus is in leads
  // (where the editor hears it: a preview on another site keeps its pointer to itself), and so does one that scrolls
  // without (by the keyboard or the page's own link), except while the stage settles after a new width or Sync scroll
  // turned on, when every page may move as it lays out again. A page says which of its reports are of where a follow
  // put it (its bridge marks them `followed`, a shorter page stopped short included): those never lead.
  const leader = useRef<string | null>(null);
  const followers = useRef(new Map<string, (y: number) => void>());
  /** Where the leader was last scrolled to: a page loaded later (a head prepared again) starts there. */
  const sharedY = useRef(0);
  /** Until when only the artboard the author is in can lead. */
  const settling = useRef(0);
  const syncRef = useRef(sync);
  syncRef.current = sync;
  const laidOut = useRef(false);
  useEffect(() => {
    sharedY.current = 0;
    if (laidOut.current) settling.current = performance.now() + SETTLE_LAYOUT_MS;
    laidOut.current = true;
  }, [page, width, sync]);
  // A zoom of the author's (a pinch, the bar, the keys) gives every frame another height: a shorter page that must stop
  // short of where it was follows no scroll of the author's, and leads none (#5408).
  const zoomDrawn = useRef(false);
  useEffect(() => {
    if (zoomDrawn.current) settling.current = performance.now() + SETTLE_LAYOUT_MS;
    zoomDrawn.current = true;
  }, [zoom]);
  /** Where each artboard last said it was scrolled: a report that moved nothing (a new width, a hover) is no scroll. */
  const lastY = useRef(new Map<string, number>());
  const scrolled = (key: string, y: number, followed: boolean) => {
    // A page starts at its top.
    const was = lastY.current.get(key) ?? 0;
    lastY.current.set(key, y);
    if (followed || Math.abs(was - y) < 1 || !syncRef.current) return;
    if (leader.current !== key) {
      if (performance.now() < settling.current) return;
      leader.current = key;
    }
    sharedY.current = y;
    for (const [k, follow] of followers.current) if (k !== key) follow(y);
  };
  /** Where a page that has just loaded starts: where the others are, with Sync scroll on. */
  const startAt = () => (syncRef.current ? sharedY.current : 0);

  const close = () => closeDesignVariations();
  const openChat = (id: string) => {
    if (!opening) return;
    // The chat brought forward with it, where another panel had taken its place.
    void openThread(afterEditsOpen(id), opening, () => ({ aiOpen: true })).then(
      (shown) => {
        if (!shown) return;
        // The chat's message box, ready for a follow-up to this branch, once the panel shows.
        requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('#editor-ai .composer-field textarea')?.focus());
      },
      (e: Error) => toast(errorText(e) || 'Could not open that conversation.', 'error')
    );
  };

  // Taking a branch's design onto the canvas (#5177): all of it, or what the author picks of it. Either is a step of
  // the branch the canvas holds and the chat has open, so both name it (#5407).
  const [adopting, setAdopting] = useState<{ conversationId: string; title: string; into: string; opener: HTMLElement } | null>(null);
  const canvasTitle = canvasBranchTitle(adoptInto, family, conversation);
  // The branch either is applied to, as it is when chosen: a Use menu opened before the chat moved on names the old one,
  // so it closes as the chat does, and what it starts reads the chat as it is then.
  const target = useRef({ id: adoptInto, title: canvasTitle });
  target.current = { id: adoptInto, title: canvasTitle };
  const closeMenu = menu.close;
  useEffect(() => {
    closeMenu();
  }, [adoptInto, closeMenu]);
  // Choosing changes is for the conversation that had the chat, and the site's saves, as it began: done once either
  // moves on. Main's own check would let it through onto the site's owner after the chat opened one it couldn't put
  // there (#5398). The chat moving on is the list's own to close and say (AdoptVariation), once an Apply under way has
  // answered; the saves passing to another while the chat stays closes it here.
  const savesMoved = !!adopting && conversation?.id === adopting.into && adopting.into !== adoptInto;
  useEffect(() => {
    if (savesMoved) setAdopting(null);
  }, [savesMoved]);
  /** Why nothing can be applied onto conversation `into` now: the chat, or the canvas, has moved on from it. */
  const movedFrom = (into: string) => {
    const s = getState();
    if (s.conversation?.id !== into) return 'Another conversation is open in the chat now, so nothing was applied.';
    if ((s.snapshot?.canvasBranch?.conversationId ?? null) !== into)
      return 'The canvas holds another conversation’s design now, so nothing was applied.';
    return null;
  };
  const applyWhole = async (b: Board) => {
    const { id: into, title: intoTitle } = target.current;
    if (!opening || !into || !b.conversationId) return;
    const held = adoptHeld(getState());
    if (held) return toast(held, 'error');
    const sure = await confirmDialog({
      title: `Apply the design of “${b.title}”?`,
      body: `This replaces the design of “${intoTitle}”, the branch open in the chat, with the whole design of “${b.title}”: its styles, pages, collections, components and media library.`,
      confirmLabel: 'Apply design',
      tone: 'caution',
      icon: 'replace',
      details: [
        { kind: 'note', text: `To apply it to another branch instead, open that branch in the chat first.` },
        { kind: 'keep', text: `“${b.title}” stays as it is, to compare and pick from again.` },
        { kind: 'keep', text: 'Who can see the site, its password, the brief, the to-do list and the handover note stay as they are.' },
        { kind: 'undo', text: 'Undo takes it back in one step.' }
      ]
    });
    if (!sure || getState().snapshot?.workspaceKey !== opening) return;
    // Asked again now it is answered: the chat may have opened another conversation, or the AI started, meanwhile.
    const moved = movedFrom(into);
    if (moved) return toast(moved, 'error');
    const heldNow = adoptHeld(getState());
    if (heldNow) return toast(heldNow, 'error');
    try {
      const review = await api.project.reviewVariation(b.conversationId, into, opening);
      if (!review.ok) return toast(review.message, 'error');
      // And once it is compared: the chat may have moved while it was.
      const since = getState().snapshot?.workspaceKey === opening ? movedFrom(into) : 'That project is no longer open.';
      if (since) return toast(since, 'error');
      const r = await api.project.adoptVariation(review.stamp, { whole: true }, b.title, opening);
      if (!r.ok) return toast(r.message ?? 'That design could not be applied.', 'error');
      if (r.unchanged) return toast(`“${intoTitle}” already has this branch’s design.`);
      toast(appliedMessage(b.title, true), 'info', undoAction({ entryId: r.entryId, revision: r.revision ?? 0, workspaceKey: opening }));
    } catch (e) {
      toast((e as Error).message || 'That design could not be applied.', 'error');
    }
  };
  const adoptItems = (b: Board, opener: HTMLElement) => () => {
    // Held (the AI at work, read-only, content mode): said on the item rather than by a toast once it is chosen.
    const held = adoptHeld(getState());
    return [
      {
        id: 'whole',
        label: 'Apply whole design…',
        description: held ?? `Its styles, pages and components replace those of “${canvasTitle}”`,
        disabled: !!held,
        onSelect: () => void applyWhole(b)
      },
      {
        id: 'choose',
        label: 'Choose changes…',
        description: `Pick styles, pages or sections to apply to “${canvasTitle}”`,
        onSelect: () => {
          const into = target.current.id;
          if (b.conversationId && into && into !== b.conversationId)
            setAdopting({ conversationId: b.conversationId, title: b.title, into, opener });
        }
      }
    ];
  };
  /** The branches on the stage, in its order (the baseline aside): what Combine variations names in the chat (#5178). */
  const combined = selected.flatMap((id) => family.find((c) => c.id === id) ?? []);
  /** Hand a branch's work to the conversation it was forked from, or a new one once that is deleted (#5178). */
  const handOff = (m: FamilyMember) => {
    if (opening) void handOffToParent(m, opening, family);
  };

  // A card's own actions (#5408): take it off the stage, or rename or delete its branch, without leaving the stage.
  const branchesButton = useRef<HTMLButtonElement>(null);
  // What the stage shows is kept as it changes, for the next time it opens (#5434).
  const familyId = conversation ? familyOf(conversation) : null;
  useEffect(() => {
    if (opening && familyId && members && selected.length) keepDesignVariationsSelection(opening, familyId, selected);
  }, [opening, familyId, members, selected]);

  const shownNow = useRef(selected);
  shownNow.current = selected;
  const [renaming, setRenaming] = useState<{ id: string; title: string; opener: HTMLElement } | null>(null);
  const deleting = useRef(new Set<string>());
  const deleteKey = `variations-delete:${uid}`;
  const promoteKey = `variations-promote:${uid}`;
  // A question still unanswered as the stage closes is taken back: it was about a card no longer there. A delete main is
  // still reading what it would lose for (#5429) is never asked.
  const stageOpen = useRef(false);
  useEffect(() => {
    stageOpen.current = true;
    return () => {
      stageOpen.current = false;
      withdrawConfirm(deleteKey);
      withdrawConfirm(promoteKey);
    };
  }, [deleteKey, promoteKey]);
  /** Off the stage, as unticking it in Branches does, while more than MIN_ARTBOARDS show: Branches puts it back. */
  const hide = (id: string) => setSelected((was) => (was.includes(id) ? (toggledSelection(was, id, family) ?? was) : was));
  /** What Delete's question reads of a branch: as main listed it, or as the stage knows it before main lists it. */
  const summaryOf = (m: FamilyMember): ConversationSummary =>
    listing.find((c) => c.id === m.id) ?? {
      id: m.id,
      title: m.title,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt ?? m.createdAt,
      prompts: [],
      replies: [],
      changes: []
    };
  const remove = async (m: FamilyMember) => {
    if (!opening || deleting.current.has(m.id)) return;
    const held = conversationEditHeldNow();
    if (held) return toast(`Can’t delete “${m.title}” now: ${held}`, 'info');
    const open = getState().conversation?.id === m.id;
    // Without it, the family may have nothing left to compare, and the stage closes as the list is read again.
    const last = !hasBranches(family.filter((c) => c.id !== m.id));
    const sure = await askDeleteConversation(summaryOf(m), listing, opening, {
      key: deleteKey,
      still: () => stageOpen.current,
      // The chat's own conversation, whose design may not be the one on the canvas (#5398): its question says which.
      more: open
        ? [
            {
              kind: 'note',
              text: 'It’s open in the chat: the chat starts a new conversation in its place, and Design Variations closes.'
            }
          ]
        : last
          ? [{ kind: 'note', text: 'No other branch is left to compare, so Design Variations closes.' }]
          : []
    });
    if (!sure || getState().snapshot?.workspaceKey !== opening || deleting.current.has(m.id)) return;
    // A request that started while the question was open holds it: each saves its thread when it ends.
    const heldNow = conversationEditHeldNow();
    if (heldNow) return toast(`“${m.title}” wasn’t deleted: ${heldNow}`, 'info');
    deleting.current.add(m.id);
    const r = await api.ai.deleteConversation(m.id, opening, sure.designKept).then(
      (active) => ({ ok: true as const, active }),
      (e: unknown) => ({ ok: false as const, message: errorText(e) })
    );
    // Deleted, it stays marked until its card goes as the list is read again, so it is never asked about twice.
    if (!r.ok) deleting.current.delete(m.id);
    // Finished whatever the stage did meanwhile, so long as the project is the one it was deleted in.
    if (getState().snapshot?.workspaceKey !== opening) return;
    if (!r.ok) {
      if (!missingFile(r.message)) return toast(`“${m.title}” couldn’t be deleted. ${r.message || 'Try again.'}`, 'error');
      // Gone already: the stage reads the list again, and lets its card go.
      setState({ conversationsEdited: getState().conversationsEdited + 1 });
      return toast(`“${m.title}” couldn’t be deleted: its saved file is missing, so it’s been taken off the stage.`, 'error');
    }
    forgetConversation(m.id, r.active);
    toast(`Deleted “${m.title}”.`, 'info');
    // Its card goes as the list is read again: focus waits on Branches, where the stage's branches are chosen, unless the
    // author has gone on elsewhere (the chat, another card) meanwhile.
    const at = document.activeElement;
    const card = at?.closest<HTMLElement>('.variations-card');
    if (!at || at === document.body || card?.dataset.variation === m.id) branchesButton.current?.focus();
  };
  /**
   * Promote a branch (#5435): its whole design applied to the conversation its family started from, opened in the chat,
   * with the other variations archived if the author ticks it; or, that one deleted, the branch carried on in its place.
   * One at a time (promotionUnderWay).
   */
  const promote = (m: FamilyMember) => {
    const target = archived && promoteTarget(m, listing);
    if (!opening || !archived || !target) return;
    const others = promoteOthers(m, family, archived, (id) => !!runWords(id));
    void promoteVariation({ branch: { id: m.id, title: m.title }, target, others, opening, key: promoteKey });
  };
  /** The card's Promote item, for a fork whose family's first conversation is known listed or deleted: none otherwise. */
  const promoteItem = (m: FamilyMember): MenuItem[] => {
    const target = archived && promoteTarget(m, listing);
    if (!target) return [];
    // Held (the AI at work, read-only, Content mode), or this branch still being made: said on the item.
    const why = runWords(m.id)
      ? 'This branch is still being made'
      : promotionUnderWay(opening)
        ? 'A promotion is under way'
        : target.kind === 'root'
          ? adoptHeld(getState())
          : null;
    return [
      target.kind === 'root'
        ? {
            id: 'promote',
            label: `Promote to “${target.title}”…`,
            description: why ?? 'Apply its whole design to the original conversation, and finish comparing',
            disabled: !!why,
            onSelect: () => promote(m)
          }
        : {
            id: 'promote',
            label: 'Carry on in this branch…',
            description: why ?? 'The original conversation was deleted, so continue here and finish comparing',
            disabled: !!why,
            onSelect: () => promote(m)
          },
      { separator: true }
    ];
  };
  const moreItems = (m: FamilyMember, opener: HTMLElement, foldedNow: () => Folded) => (): MenuItem[] => {
    // Read as the menu draws: a request that starts while it is open says so on the items it holds, and a card that
    // finishes updating meanwhile offers its hand off.
    const held = conversationEditHeldNow();
    const few = shownNow.current.length <= MIN_ARTBOARDS;
    // Every branch of the family on the stage already: there is none to put on in its place.
    const another = family.length > shownNow.current.length ? ': put another on first' : '';
    // A narrow card's own buttons, folded in here so its head still holds Use and this.
    const folded = foldedNow();
    const fold: MenuItem[] = [
      ...(folded.chat ? [{ id: 'chat', label: 'Open in chat', onSelect: () => openChat(m.id) }] : []),
      ...(folded.handOff
        ? [
            {
              id: 'handoff',
              label: handoffTarget(m, family)?.kind === 'new' ? 'Hand off to a new conversation' : 'Hand off to parent',
              onSelect: () => handOff(m)
            }
          ]
        : [])
    ];
    return [
      ...(fold.length ? [...fold, { separator: true }] : []),
      ...promoteItem(m),
      {
        id: 'hide',
        label: 'Hide from the stage',
        description: few ? `The stage compares ${MIN_ARTBOARDS} branches at least${another}.` : 'Branches puts it back',
        disabled: few,
        onSelect: () => hide(m.id)
      },
      {
        id: 'rename',
        label: 'Rename…',
        description: held ? `Can’t rename now: ${held}` : undefined,
        disabled: !!held,
        onSelect: () => setRenaming({ id: m.id, title: m.title, opener })
      },
      { separator: true },
      {
        id: 'delete',
        label: 'Delete…',
        description: held ? `Can’t delete now: ${held}` : undefined,
        disabled: !!held,
        danger: true,
        onSelect: () => void remove(m)
      }
    ];
  };

  const runWords = (id: string) => {
    const r = Object.values(runs).find((x) => x.conversationId === id);
    return r ? runLabel(id, r) : null;
  };
  const branchItems = () => {
    // Read as the menu draws, so one open as the canvas changes hands names the branch that holds it now.
    const held = shownOnCanvas(getState().snapshot);
    return family.map((c) => ({
      id: c.id,
      label: c.title,
      checked: selected.includes(c.id),
      toggle: true,
      // On the canvas, or its request's state (Working, Queued, next), for a branch that may not be on the stage.
      badge: c.id === held ? 'On canvas' : (runWords(c.id) ?? undefined),
      ariaLabel: c.id === held ? `${c.title}, on canvas` : runWords(c.id) ? `${c.title}, ${runWords(c.id)}` : undefined,
      disabled: toggledSelection(selected, c.id, family) === null,
      description: selected.includes(c.id)
        ? selected.length <= MIN_ARTBOARDS
          ? `The stage compares ${MIN_ARTBOARDS} branches at least: put another on first.`
          : undefined
        : selected.length >= MAX_ARTBOARDS
          ? `The stage shows ${MAX_ARTBOARDS} branches at most: take one off first.`
          : undefined,
      onSelect: () => {
        // Before the family is listed the menu knows only this conversation: nothing is ticked from it.
        if (!listedOnce.current) return;
        const next = toggledSelection(selected, c.id, family);
        if (next) setSelected(next);
      }
    }));
  };

  const headingId = `${uid}-heading`;
  return (
    <div
      ref={stage}
      className="variations"
      role="region"
      aria-labelledby={headingId}
      data-testid="design-variations"
      data-backdrop={backdrop}
    >
      {/* Two settled rows (#5180): what is compared, and how it is shown. Each keeps its controls on one line at the
          narrowest stage beside the chat and the drawer, and the close button stays at the end of the first. */}
      <div className="variations-head" dir={editorDir}>
        <div className="variations-bar">
          <h2 id={headingId} className="variations-title">
            Design Variations
          </h2>
          <button
            ref={branchesButton}
            type="button"
            className="btn btn-sm btn-ghost variations-branches"
            {...menu.triggerProps('branches')}
            data-variations-branches
            // Its list of branches is read first: until then the menu would know only this conversation.
            disabled={!members}
            onClick={(e) => menu.openAt(e.currentTarget, branchItems, 'Branches')}
          >
            <GitBranch aria-hidden="true" /> {selected.length} of {family.length} branches <ChevronDown aria-hidden="true" />
          </button>
          <Tooltip label="Baseline" state={base ? baselineTip(base) : 'No branch on the stage was forked'}>
            <label className="variations-toggle">
              <input
                type="checkbox"
                checked={baseline}
                disabled={!base}
                onChange={(e) => setBaseline(e.target.checked)}
                data-variations-baseline
              />
              Baseline
            </label>
          </Tooltip>
          <span className="variations-spacer" />
          <Tooltip label="Name these branches in the chat’s message box, to say how to combine them">
            <button
              type="button"
              className="btn btn-sm btn-ghost variations-combine"
              data-variations-combine
              disabled={combined.length < 2}
              onClick={() => combineVariations(combined)}
            >
              <Merge aria-hidden="true" /> Combine variations
            </button>
          </Tooltip>
          <Tooltip label="Back to the canvas" state="Esc also closes Design Variations">
            <button type="button" className="icon-btn" aria-label="Close Design Variations" aria-keyshortcuts="Escape" onClick={close}>
              <X aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
        <div className="variations-bar">
          <select
            id={`${uid}-page`}
            className="select sm variations-page"
            aria-label="Page"
            value={page ?? ''}
            disabled={!pages.length && !unlisted}
            onChange={(e) => {
              setFollowed(false);
              setPage(e.target.value);
            }}
            data-variations-page
          >
            {!pages.length && !unlisted && <option value="">Loading pages…</option>}
            {unlisted && page && (
              <option value={page}>
                {unlisted.title?.trim() || 'Untitled page'} ({unlisted.route})
              </option>
            )}
            {pages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} ({p.route})
              </option>
            ))}
          </select>
          <Segmented
            label="Width"
            ringed
            value={width}
            options={VARIATION_WIDTHS.map((w) => ({ value: w.value, label: w.label, tip: `Every artboard ${w.width} px wide` }))}
            onChange={setWidth}
          />
          <Segmented
            label="Backdrop"
            ringed
            value={backdrop}
            options={[
              { value: 'light', label: 'Light', tip: 'Artboards on a light stage' },
              { value: 'dark', label: 'Dark', tip: 'Artboards on a dark stage' }
            ]}
            onChange={setBackdrop}
          />
          <span className="variations-spacer" />
          <label className="variations-toggle">
            <input type="checkbox" checked={sync} onChange={(e) => setSync(e.target.checked)} data-variations-sync />
            Sync scroll
          </label>
        </div>
      </div>
      {/* The stage's zoom, floating over its foot: a step out, the scale (back to 100% from anywhere), a step in, and
          every artboard fitted to the stage. Ahead of the artboards in the keyboard's order, as it is how they are seen. */}
      <div className="variations-zoom" role="group" aria-label="Stage zoom" dir={editorDir}>
        <Tooltip label="Zoom out">
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Zoom out"
            aria-disabled={zoomOut === null || undefined}
            onClick={() => zoomOut !== null && zoomTo(zoomOut)}
          >
            <Minus aria-hidden="true" />
          </button>
        </Tooltip>
        <Tooltip label="Reset to 100%">
          <button type="button" className="variations-zoom-level" aria-label={`${percent}%, reset to 100%`} onClick={() => zoomTo(1)}>
            {percent}%
          </button>
        </Tooltip>
        <Tooltip label="Zoom in">
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Zoom in"
            aria-disabled={zoomIn === null || undefined}
            onClick={() => zoomIn !== null && zoomTo(zoomIn)}
          >
            <Plus aria-hidden="true" />
          </button>
        </Tooltip>
        <Tooltip state="Every artboard at once, as large as the stage holds">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-pressed={zoom === 'fit'}
            data-variations-fit
            onClick={() => zoomTo('fit')}
          >
            Fit
          </button>
        </Tooltip>
      </div>
      <ul
        className="variations-row"
        ref={row}
        data-zoomed={zoom === 'fit' ? undefined : ''}
        style={{
          gap: ARTBOARD_GAP,
          padding: `${ARTBOARD_GAP}px ${ARTBOARD_GAP}px ${ARTBOARD_GAP + BAR_ROOM}px`,
          // A control the keyboard reaches is scrolled clear of the zoom bar floating over the stage's foot.
          scrollPaddingBottom: ARTBOARD_GAP + BAR_ROOM,
          gridTemplateColumns: `repeat(${Math.max(1, perRow)}, max-content)`
        }}
      >
        {opening &&
          boards.map((b) => (
            <Artboard
              key={`${opening}:${b.key}`}
              board={b}
              opening={opening}
              url={url}
              page={asked}
              pageWidth={pageWidth}
              scale={scale}
              height={frameHeight}
              tick={b.conversationId ? tick : 0}
              onCanvas={!!b.conversationId && b.conversationId === onCanvas}
              chatHolds={!!b.conversationId && b.conversationId === adoptInto}
              run={b.conversationId ? (Object.values(runs).find((r) => r.conversationId === b.conversationId) ?? null) : null}
              ended={b.conversationId ? (ends[b.conversationId] ?? null) : null}
              onPages={(list) => setPagesOf((was) => (was[b.key] === list ? was : { ...was, [b.key]: list }))}
              onOpenChat={b.conversationId ? () => openChat(b.conversationId!) : undefined}
              onAdopt={
                b.conversationId && adoptInto && b.conversationId !== adoptInto
                  ? (el) => menu.openAt(el, adoptItems(b, el), `Use “${b.title}”`)
                  : undefined
              }
              adoptTrigger={menu.triggerProps(`adopt:${b.key}`)}
              handOffNew={(() => {
                const m = b.conversationId ? family.find((c) => c.id === b.conversationId) : undefined;
                return !!m && handoffTarget(m, family)?.kind === 'new';
              })()}
              onHandOff={(() => {
                const m = b.conversationId ? family.find((c) => c.id === b.conversationId) : undefined;
                return m && handoffTarget(m, family) ? () => handOff(m) : undefined;
              })()}
              onMore={(() => {
                const m = b.conversationId ? family.find((c) => c.id === b.conversationId) : undefined;
                // Focus goes back to the card's button, or to Branches once the card has gone (hidden, deleted).
                return m
                  ? (el: HTMLElement, folded: () => Folded) =>
                      menu.openAt(el, moreItems(m, el, folded), `Actions for “${m.title}”`, {
                        returnTo: () => (el.isConnected ? el : branchesButton.current)
                      })
                  : undefined;
              })()}
              moreTrigger={menu.triggerProps(`more:${b.key}`)}
              promotes={(() => {
                const m = b.conversationId ? family.find((c) => c.id === b.conversationId) : undefined;
                const target = m && archived ? promoteTarget(m, listing) : null;
                return target ? (target.kind === 'root' ? 'Promote' : 'Carry on') : undefined;
              })()}
              onZoomWheel={zoomByWheel}
              onLead={() => (leader.current = b.key)}
              onScrolled={(y, followed) => scrolled(b.key, y, followed)}
              follow={(fn) => {
                lastY.current.delete(b.key);
                if (fn) followers.current.set(b.key, fn);
                else followers.current.delete(b.key);
              }}
              startY={startAt}
            />
          ))}
      </ul>
      {menu.node}
      {renaming && opening && (
        <RenameBranch
          key={renaming.id}
          id={renaming.id}
          title={renaming.title}
          opening={opening}
          opener={renaming.opener}
          onClose={() => setRenaming(null)}
        />
      )}
      {adopting && opening && !savesMoved && (
        <AdoptVariation
          conversationId={adopting.conversationId}
          title={adopting.title}
          into={adopting.into}
          intoTitle={adopting.into === adoptInto ? canvasTitle : canvasBranchTitle(adopting.into, family, null)}
          canvas={conversation?.id ?? null}
          opening={opening}
          opener={adopting.opener}
          onClose={() => setAdopting(null)}
        />
      )}
    </div>
  );
}

/**
 * The branch the canvas shows (#5398): the conversation whose design the site holds, once the site is known to be its
 * design (CanvasBranch.known). None while it holds what no branch's design is.
 */
const shownOnCanvas = (snap: { canvasBranch?: CanvasBranch | null } | null) =>
  snap?.canvasBranch?.known ? snap.canvasBranch.conversationId : null;

/**
 * The name of the branch on the canvas (#5407), the conversation the chat has open: as the stage's card for it says,
 * else as the chat has it. Adopting a variation changes that branch, so what applies one names it.
 */
export function canvasBranchTitle(
  onCanvas: string | null,
  family: readonly Pick<FamilyMember, 'id' | 'title'>[],
  conversation: { id: string; title?: string } | null
): string {
  const listed = onCanvas ? family.find((c) => c.id === onCanvas)?.title?.trim() : '';
  return listed || (conversation && conversation.id === onCanvas ? conversation.title?.trim() : '') || NEW_CONVERSATION;
}

/** The conversations a reply of `api.ai.conversations` lists: none, where it lists nothing readable. */
const listOf = (r: { list?: unknown } | null | undefined): FamilyMember[] => (Array.isArray(r?.list) ? (r.list as FamilyMember[]) : []);

/**
 * Whether the family of the conversation the chat has open has branches to compare (#5175), as main lists the
 * project's conversations: asked again as the chat moves to another conversation, or one is renamed or deleted. False
 * until it is known.
 */
export function useFamilyBranches(conversation: FamilyMember | null, opening: string | null): boolean {
  const [known, setKnown] = useState<{ key: string; yes: boolean } | null>(null);
  const key = conversation && opening ? `${opening}\n${conversation.id}` : null;
  const asked = useRef(conversation);
  asked.current = conversation;
  // Read again as a conversation is renamed or deleted in the editor.
  const edited = useStore((s) => s.conversationsEdited);
  useEffect(() => {
    const c = asked.current;
    if (!key || !c) return;
    let live = true;
    void Promise.resolve()
      .then(() => api.ai.conversations())
      .then(
        (r) => live && setKnown({ key, yes: hasBranches(familyMembers(c, listOf(r))) }),
        () => undefined
      );
    return () => {
      live = false;
    };
  }, [key, edited]);
  return !!key && known?.key === key && known.yes;
}

/** A narrow card's buttons folded into its More menu (#5408): Open in chat, and Hand off to parent. */
interface Folded {
  chat: boolean;
  handOff: boolean;
}

/** What the frame holds: the preview prepared (its key), its address on the preview server, and the frame's session. */
interface Framed {
  key: string;
  src: string;
  session: string;
}

/** One artboard: a branch's page, live in a frame of its own, under its name and its badges. */
function Artboard({
  board,
  opening,
  url,
  page,
  pageWidth,
  scale,
  height,
  tick,
  onCanvas,
  chatHolds,
  run,
  ended,
  onPages,
  onOpenChat,
  onAdopt,
  adoptTrigger,
  onHandOff,
  handOffNew,
  onMore,
  moreTrigger,
  promotes,
  onZoomWheel,
  onLead,
  onScrolled,
  follow,
  startY
}: {
  board: Board;
  opening: string;
  url: string | null;
  page: BranchPreviewPage;
  pageWidth: number;
  scale: number;
  height: number;
  tick: number;
  /** Its design is the one the canvas holds. */
  onCanvas: boolean;
  /** Its conversation is the one the chat has open, and the site's saves are its own: opening it again does nothing. */
  chatHolds: boolean;
  /** A request filed in its branch's conversation now (#5169): its design is still being made, or waits its turn. */
  run: RunState | null;
  /** How the last request filed in its branch's conversation ended, in this opening (#5402). */
  ended: RunEnd | null;
  onPages: (pages: SavedVersionPageInfo[]) => void;
  onOpenChat?: () => void;
  /** Its design onto the canvas, from the control `el` (#5177): none for the baseline. */
  onAdopt?: (el: HTMLElement) => void;
  adoptTrigger?: MenuTriggerProps;
  /** Hand its branch's work to the conversation it was forked from (#5178): absent for one never forked. */
  onHandOff?: () => void;
  /** The parent was deleted, so Hand off starts a new conversation instead of opening it. */
  handOffNew?: boolean;
  /** Its branch's own actions, from the control `el` (#5408): hide it, rename it, delete it, with the buttons a narrow
   *  card folds in (`folded`, asked as the menu draws). None for the baseline. */
  onMore?: (el: HTMLElement, folded: () => Folded) => void;
  moreTrigger?: MenuTriggerProps;
  /** What its More menu offers to end the comparison with (#5435): Promote to its family's first conversation, or Carry on
   *  in it once that is deleted. None for a branch never forked. */
  promotes?: 'Promote' | 'Carry on';
  /** A pinch or Ctrl/Cmd+wheel over its page, as its bridge said it (#5408): the stage zooms. */
  onZoomWheel: (deltaY: number, deltaMode: number) => void;
  onLead: () => void;
  /** Where its page says it is scrolled, and whether a follow put it there. */
  onScrolled: (y: number, followed: boolean) => void;
  follow: (fn: ((y: number) => void) | null) => void;
  startY: () => number;
}) {
  const [state, setPreview] = useState<BranchPreviewState>({ kind: 'preparing' });
  // One loader for the artboard's life: its source and opening are its key's.
  const [loader] = useState(() => new BranchPreviewLoader(board.source, opening, calls, setPreview));
  useEffect(() => () => loader.dispose(), [loader]);
  const told = useRef(onPages);
  told.current = onPages;
  useEffect(() => {
    if (state.kind === 'shown' || state.kind === 'missing') told.current(state.pages);
  }, [state]);

  // The preview server it prepares on: none (stopped, starting again) lets go of what it held, and its next start
  // prepares the page afresh.
  const pageKey = JSON.stringify(page);
  useEffect(() => {
    if (!url) return void loader.reset();
    loader.show(JSON.parse(pageKey) as BranchPreviewPage);
  }, [loader, url, pageKey]);
  useEffect(() => {
    if (tick && url) loader.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  // A new key is a new page in a new frame; the same key keeps the frame (and where it is scrolled) as it is.
  const [framed, setFramed] = useState<Framed | null>(null);
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const framedKey = framed?.key ?? null;
  useEffect(() => {
    // Preparing again keeps the page shown until the next replaces it; anything else that isn't a page takes it away.
    if (state.kind !== 'shown' || !url) {
      if (state.kind !== 'preparing' || !url) setFramed(null);
      return;
    }
    if (framedKey === state.key) return;
    setReady(false);
    setProblem(null);
    setFramed({ key: state.key, src: url + state.path, session: BOARD_SESSION_PREFIX + newSessionId() });
  }, [state, url, framedKey]);

  const frame = useRef<HTMLIFrameElement>(null);
  const origin = url ? new URL(url).origin : null;
  const session = framed?.session ?? null;
  const shownKey = framed?.key ?? null;
  const scrolledTo = useRef(onScrolled);
  scrolledTo.current = onScrolled;
  const start = useRef(startY);
  start.current = startY;
  const zoomed = useRef(onZoomWheel);
  zoomed.current = onZoomWheel;
  useEffect(() => {
    if (!session) return;
    let view: FrameView | null = null;
    let live = false;
    const deadline = setTimeout(() => setProblem((was) => was ?? 'The page did not load.'), LOAD_MS);
    const onMsg = (e: MessageEvent) => {
      const m = acceptMessage(e, frame.current, origin, session, view);
      if (!m) return;
      if (m.type === 'zoomWheel') {
        // Only from the page this frame shows, once it has said it is ready, with a wheel's numbers.
        const w = m.payload as { deltaY?: unknown; deltaMode?: unknown };
        if (
          live &&
          typeof w.deltaY === 'number' &&
          Number.isFinite(w.deltaY) &&
          (w.deltaMode === 0 || w.deltaMode === 1 || w.deltaMode === 2)
        )
          zoomed.current(w.deltaY, w.deltaMode);
        return;
      }
      if (m.type === 'rects' && live) {
        view = viewAfter(m, view);
        const at = (m.payload as { viewport?: { scrollY?: unknown; followed?: unknown } }).viewport;
        if (typeof at?.scrollY === 'number' && Number.isFinite(at.scrollY)) scrolledTo.current(at.scrollY, at.followed === true);
        return;
      }
      if (m.type !== 'ready') return;
      // Only the page prepared for this frame speaks for it.
      const p = m.payload as { preview?: { key?: unknown; mounted?: unknown; error?: unknown } };
      if (!p.preview || p.preview.key !== shownKey) return;
      view = viewAfter(m, view);
      // Shown as visitors see it, with nothing of the editor's on it.
      postToFrame(frame.current, origin, session, 'mode', { mode: 'preview' }, view);
      clearTimeout(deadline);
      if (p.preview.mounted === false)
        return void setProblem(
          typeof p.preview.error === 'string' ? `The page could not be shown: ${p.preview.error}` : 'The page could not be shown.'
        );
      // Loaded after all, past the time it was given.
      setProblem(null);
      live = true;
      // Where the others are, with Sync scroll on.
      const y = start.current();
      if (y > 0) postToFrame(frame.current, origin, session, 'syncScroll', { y }, view);
      follow((to) => postToFrame(frame.current, origin, session, 'syncScroll', { y: to }, view));
      setReady(true);
    };
    window.addEventListener('message', onMsg);
    const off = api.on('preview:load-failed', (f) => f && f.frame === session && setProblem('The page did not load.'));
    return () => {
      clearTimeout(deadline);
      window.removeEventListener('message', onMsg);
      off();
      follow(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, origin, shownKey]);

  const missing = state.kind === 'missing';
  const alert = state.kind === 'failed' ? state.message : (problem ?? (!url ? 'Waiting for the preview to run…' : null));
  /**
   * Its page tried again, where it could not be prepared or shown (#5402): main is asked for it again. A page prepared
   * but not shown (it did not load, or could not mount) is let go of, a reply still on its way included, and prepared
   * afresh in a frame of its own. Focus stays on the card as the button goes.
   */
  const frameBox = useRef<HTMLDivElement>(null);
  const retry = () => {
    if (!url) return;
    frameBox.current?.focus({ preventScroll: true });
    setProblem(null);
    setReady(false);
    if (framed) {
      setFramed(null);
      loader.reset();
    }
    loader.refresh();
  };
  const showing = !!framed && ready && !problem && state.kind === 'shown';
  // Whole pixels, never rounded up past the room Fit measured.
  const cardWidth = Math.floor(pageWidth * scale + 1e-6);
  /** Too narrow for its name and its status and actions on one line (a phone page side by side): its name takes up to
   * two lines of its own and the rest goes on a line under it. */
  const narrow = cardWidth < NARROW_CARD;
  const headHeight = narrow ? LABEL + NARROW_EXTRA : LABEL;
  const frameHeight = narrow ? Math.max(120, height - NARROW_EXTRA) : height;
  /** Its branch's request in words while one is filed: Working, Queued, next, Needs your answer. */
  const working = run && board.conversationId ? runLabel(board.conversationId, run) : null;
  /** That request, while it is filed: the one whose end the card says is done once its page shows it. */
  const going = working && run ? run.runId : null;
  // Once its branch's request ends, its page is still the one before until it is prepared again: it asks for that at
  // once and says Updating, offering nothing to take, until main has answered since (the same page, or a new one now
  // loaded in its frame) or the page can't be had. Then a screen reader hears that it is done, as the badge it
  // replaces just goes, once the store has heard that it finished. A preview that never answers lets go after LOAD_MS,
  // saying only that the AI has finished.
  const wasWorking = useRef(!!going);
  const [watched, setWatched] = useState(going);
  const [updating, setUpdating] = useState<BranchPreviewState | null>(null);
  const [made, setMade] = useState<'shown' | 'ended' | null>(null);
  useEffect(() => {
    if (going) {
      setWatched(going);
      setUpdating(null);
      setMade(null);
    } else if (wasWorking.current) {
      setUpdating(state);
      if (url) loader.refresh();
    }
    wasWorking.current = !!going;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [going]);
  useEffect(() => {
    if (!updating || state === updating) return;
    if (state.kind === 'preparing' || (state.kind === 'shown' && (framed?.key !== state.key || !ready))) return;
    setUpdating(null);
    setMade(state.kind === 'shown' ? 'shown' : 'ended');
  }, [updating, state, framed, ready]);
  useEffect(() => {
    if (!updating) return;
    const done = setTimeout(() => {
      setUpdating(null);
      setMade('ended');
    }, LOAD_MS);
    return () => clearTimeout(done);
  }, [updating]);
  /**
   * Its branch's last request failed, was stopped, did only part of what was asked or left its changes for review
   * (#5402): said until another is sent, however the card came to show it, rather than leave its design looking made.
   * Its chat says more, and is where it is sent again.
   */
  const words = !working && ended ? unfinishedOf(ended) : null;
  const unfinished = ended && words ? { ...ended, ...words } : null;
  /** The request it watched finished, and its page is shown again (or can't be): said once, never for one that didn't. */
  const finished = !working && !unfinished && made && ended && ended.runId === watched ? ended : null;
  /** Still being made, or made and its page not yet shown again: nothing to take from it or hand on yet. */
  /**
   * An end that kept nothing (failed, stopped, not finished) has no new design to wait for: what it says, and its design
   * to take, are there at once. One that kept work (partly done, kept for review) waits for its page like a finished one.
   */
  const keptNothing = !!unfinished && unfinished.status !== 'partial' && unfinished.status !== 'conflicted';
  const busy = !!working || (!!updating && !keptNothing);
  // On a narrow card, with its More actions (#5408), Open in chat and Hand off go into that menu: its head holds Use and
  // More beside its badges, at the narrowest a card is drawn.
  const chat = !!onOpenChat && !chatHolds;
  const handing = !!onHandOff && !busy;
  const folded: Folded = { chat: narrow && !!onMore && chat, handOff: narrow && !!onMore && handing };
  const foldedNow = useRef(folded);
  foldedNow.current = folded;
  return (
    <li
      className={`variations-card${onCanvas ? ' on-canvas' : ''}`}
      style={{ width: cardWidth }}
      data-variation={board.key}
      data-run={working ? (run?.status ?? undefined) : updating && !keptNothing ? 'updating' : undefined}
      data-ended={unfinished?.status}
      data-state={missing ? 'missing' : alert ? 'problem' : showing ? 'ready' : 'loading'}
    >
      <div className={`variations-card-head${narrow ? ' narrow' : ''}`} style={{ height: headHeight - HEAD_GAP }}>
        {/* What it is first, so the ellipsis never hides it: on the canvas, still being made, or missing the page. */}
        <span className="variations-card-badges">
          {onCanvas && <span className="badge variations-badge">On canvas</span>}
          <span className="variations-status" role="status">
            {working && board.conversationId ? (
              <>
                <span className="sr-only">“{board.title}”: </span>
                <RunBadge id={board.conversationId} run={run} data-variation-run={run?.status ?? undefined} />
              </>
            ) : unfinished ? (
              <>
                <span className="sr-only">
                  “{board.title}”: {unfinished.said}.{' '}
                </span>
                <span className={`badge variations-badge${unfinished.tone}`} aria-hidden="true">
                  {unfinished.label}
                </span>
              </>
            ) : updating ? (
              <>
                <span className="sr-only">“{board.title}”: </span>
                <span className="badge variations-badge">Updating</span>
              </>
            ) : (
              finished && (
                <span className="sr-only">
                  “{board.title}”: the AI has finished with this branch
                  {finished.status === 'no-changes' ? ', without changing its design' : made === 'shown' ? ', and its page shows it' : ''}.
                </span>
              )
            )}
          </span>
          {missing && <span className="badge amber variations-badge">Page missing</span>}
        </span>
        {/* Its whole name (and the baseline's note) where the card cuts it short. */}
        <Tooltip label={board.note ? `${board.title}: ${board.note}` : board.title} skip={untruncated}>
          <span className="variations-card-title">
            {board.title}
            {board.note && <span className="variations-card-note">{board.note}</span>}
          </span>
        </Tooltip>
        {/* Its actions. The branch on the canvas has nothing to take onto it, and needs no way to its chat while that is
            open; one the chat has open without the site's saves is opened again to try putting its design there once
            more. One still being made has nothing to take or hand on yet, only its chat to watch. Every branch's own
            (hide, rename, delete) are last, under one button, so a narrow card still holds them. */}
        <span className="variations-card-actions">
          {onAdopt && !onCanvas && !busy && (
            <Tooltip label="Use this design" state="Apply all of it to the canvas, or choose its styles and sections">
              <button
                type="button"
                className="btn btn-sm btn-ghost variations-use"
                aria-label={`Use “${board.title}” on the canvas`}
                {...adoptTrigger}
                data-variations-adopt
                onClick={(e) => onAdopt(e.currentTarget)}
              >
                {cardWidth >= WIDE_CARD ? 'Use this design' : 'Use'} <ChevronDown aria-hidden="true" />
              </button>
            </Tooltip>
          )}
          {chat && !folded.chat && (
            <Tooltip label="Open in chat">
              <button
                type="button"
                className="icon-btn sm"
                aria-label={`Open “${board.title}” in chat`}
                data-variations-chat
                onClick={onOpenChat}
              >
                <MessageSquare aria-hidden="true" />
              </button>
            </Tooltip>
          )}
          {handing && !folded.handOff && (
            <Tooltip
              label={
                handOffNew
                  ? 'Start a new conversation with this branch named in its message box'
                  : 'Open the parent conversation with this branch named in its message box'
              }
            >
              <button
                type="button"
                className="icon-btn sm"
                aria-label={`Hand “${board.title}” off to the conversation it was forked from`}
                data-variations-handoff
                onClick={onHandOff}
              >
                <CornerLeftUp aria-hidden="true" />
              </button>
            </Tooltip>
          )}
          {onMore && (
            <Tooltip
              label="More actions"
              state={promotes ? `${promotes}, hide from the stage, rename or delete` : 'Hide from the stage, rename or delete'}
            >
              <button
                type="button"
                className="icon-btn sm"
                aria-label={`More actions for “${board.title}”`}
                {...moreTrigger}
                data-variations-more
                onClick={(e) => onMore(e.currentTarget, () => foldedNow.current)}
              >
                <Ellipsis aria-hidden="true" />
              </button>
            </Tooltip>
          )}
        </span>
      </div>
      <div
        ref={frameBox}
        className="variations-frame"
        style={{ width: cardWidth, height: frameHeight }}
        tabIndex={-1}
        onPointerEnter={onLead}
        onFocus={onLead}
        // A pinch zooms the stage: it scrolls no page, so it leads none.
        onWheel={(e) => !(e.ctrlKey || e.metaKey) && onLead()}
      >
        {framed && !missing && (
          <iframe
            key={framed.session}
            ref={frame}
            name={framed.session}
            title={`“${board.title}” at ${pageWidth} px`}
            src={framed.src}
            sandbox="allow-scripts allow-same-origin"
            style={{
              width: pageWidth,
              height: Math.max(1, Math.round(frameHeight / scale)),
              transform: `scale(${scale})`,
              visibility: showing ? undefined : 'hidden'
            }}
          />
        )}
        {unfinished && !busy && (
          <Tooltip label={unfinished.summary ?? unfinished.why} skip={untruncated}>
            <p className="variations-ended">{unfinished.summary ?? unfinished.why}</p>
          </Tooltip>
        )}
        {busy && showing && (
          <p className="variations-working" aria-hidden="true">
            {!working
              ? 'Updating to the new design.'
              : run?.status === 'queued'
                ? 'Waiting its turn. Starts from this design.'
                : run?.status === 'awaiting-input'
                  ? 'The AI has a question in this branch’s chat.'
                  : 'Being made. Updates when the AI finishes.'}
          </p>
        )}
        {missing ? (
          <p className="variations-state" role="status">
            <CircleAlert aria-hidden="true" /> This branch’s design has no such page.
          </p>
        ) : alert ? (
          <div className="variations-state problem">
            <p role="alert">
              <CircleAlert aria-hidden="true" /> {alert}
            </p>
            {url && (
              <button type="button" className="btn btn-sm" aria-label={`Try again to show “${board.title}”`} onClick={retry}>
                Try again
              </button>
            )}
          </div>
        ) : (
          !showing && (
            <p className="variations-state" role="status">
              <Spinner decorative /> Preparing…
            </p>
          )
        )}
      </div>
    </li>
  );
}

/**
 * Rename a branch from its card (#5408): the name its card, the chat and the conversation lists show it by. Held while
 * the project is read-only here or the AI is at work, as the conversation manager's Rename is; a name that can't be
 * saved keeps what was typed, to try again.
 */
function RenameBranch({
  id,
  title,
  opening,
  opener,
  onClose
}: {
  id: string;
  title: string;
  opening: string;
  opener: HTMLElement;
  onClose: () => void;
}) {
  const [text, setText] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (busy) return;
    const name = cleanTitle(text);
    if (!name) return setError(`A conversation’s name needs some text, up to ${TITLE_MAX} characters.`);
    if (name === title) return onClose();
    const held = conversationEditHeldNow();
    if (held) return setError(`It can’t be renamed now: ${held}`);
    setBusy(true);
    setError(null);
    const r = await api.ai.renameConversation(id, name, opening).then(
      (v) => ({ ok: true as const, title: v.title }),
      (e: unknown) => ({ ok: false as const, message: errorText(e) })
    );
    setBusy(false);
    if (getState().snapshot?.workspaceKey !== opening) return onClose();
    if (!r.ok) {
      if (!missingFile(r.message)) return setError(`It couldn’t be renamed. ${r.message || 'Try again.'}`);
      // Gone already: the stage reads the list again, and lets its card go.
      setState({ conversationsEdited: getState().conversationsEdited + 1 });
      return setError('Its saved file is missing, so it can’t be renamed.');
    }
    renamedConversation(id, r.title);
    onClose();
  };
  return (
    <Modal
      title="Rename branch"
      onClose={onClose}
      busy={busy}
      opener={opener}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={busy || !cleanTitle(text)} onClick={() => void save()}>
            {busy ? 'Renaming…' : 'Rename'}
          </button>
        </>
      }
    >
      <Field label="Branch name" hint="Its card, the chat and the conversation lists show it by this name." error={error ?? undefined}>
        <input
          className="input"
          autoFocus
          readOnly={busy}
          aria-required="true"
          maxLength={TITLE_MAX * 2}
          value={text}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || isImeComposing(e)) return;
            e.preventDefault();
            void save();
          }}
        />
      </Field>
    </Modal>
  );
}
