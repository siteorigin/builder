/**
 * Compare sizes (#5380): the canvas's page at Desktop, Tablet and Phone, side by side with the canvas, so a change that
 * works at one width and breaks at another shows at once. Each size is a passive frame laid out at that size's own
 * width and drawn scaled to the pane (lib/size-compare).
 *
 * The frames are measuring frames (MEASURING_SESSION_PREFIX), named so before they load: they never speak for the
 * canvas, whose frame alone selects, edits, keeps the history and answers the preview server. They show the page the
 * canvas's frame last said it arrived at (State.canvasAt), so a page still being prepared is never asked for, as
 * visitors see it; each save reaches them as it reaches the canvas, through the preview server's own updates, without
 * loading them again. A new page or server gives each a new frame, once a run of page changes settles; another
 * project's or server's page is never shown meanwhile.
 *
 * The wheel over a size scrolls its page; its Show on canvas button shows that size on the canvas, to edit there. In
 * Edit, a press on a size's page does that and more (#5506, lib/compare-pick): the page is asked what is under the
 * pointer, and the canvas takes it as a pick of its own at that size, showing the size, styling it, and selecting what
 * was pressed, or for a double-click on text, editing it there. The page itself takes no pointer, so it stays as visitors
 * see it. The size the canvas shows is the one being edited, and is marked so; every size outlines the selection.
 *
 * Show selection, in the pane's head and the Command menu (#5874), scrolls every size's page to the canvas's selection
 * at once, where that width shows it, and says so on a size whose width hides it. It is asked for, never followed, so
 * each size's page is the author's to scroll between asks; the canvas's selection, edit and size stay as they are.
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { CircleAlert, Crosshair, Eye, Monitor, Pencil, Smartphone, Tablet, X } from 'lucide-react';
import { acceptMessage, newSessionId, postToFrame, staleFor, viewAfter, type FrameView } from '@shared/bridge';
import { descOf, type BridgeDesc } from '@shared/model';
import { MEASURING_SESSION_PREFIX } from '@shared/measuring-frame';
import { shownView } from '@shared/template-view';
import { hasDarkPalette, type PaletteScheme } from '@shared/color-scheme';
import { api, getState, previewSize, setState, useStore } from '../store';
import { Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { COMPARE_SETTLE_MS, compareGridPaneCap, compareLayout, compareTarget, sizeOnCanvas, type CompareCard } from '../lib/size-compare';
import { comparePick, onShowCompareSelection, showCompareSelection, useCompareSelection } from '../lib/compare-pick';
import { commentModeOn } from '../lib/comment-pins';
import { addStylePreviewPage } from '../lib/style-preview';
import { shownDockView } from '../lib/right-rail';
import { rectList, sameRects, type FrameRect } from '../lib/payload';
import './SizeCompare.css';

/** How long a size's page gets to say it is ready before its card says it did not load. */
const LOAD_MS = 15_000;
/** A wheel's lines and pages, in pixels, for one that does not count in pixels. */
const LINE_PX = 16;
/** Whether the author has picked from a size's page this session (the pane's hover hint then stays away), and who hears. */
let pickedOnce = false;
const pickHeard = new Set<() => void>();
const onPicked = () => {
  if (pickedOnce) return;
  pickedOnce = true;
  for (const heard of pickHeard) heard();
};
const hearPicked = (heard: () => void) => (pickHeard.add(heard), () => void pickHeard.delete(heard));
const hasPicked = () => pickedOnce;
/** The least pane width whose head has room for the picking hint beside its title, and for its short form. */
const HINT_PANE = 360;
const HINT_PANE_SHORT = 250;
/** The least a selection is drawn across and down, so its blue line always shows. */
const SELECTION_LEAST = 2;
/** A selection drawn narrower or shorter than this has no room inside for the canvas's keylines: it takes thin ones. */
const SMALL_SELECTION = 12;
/** How far a selection's edge past the card's top or bottom is drawn beyond it, so the card's edge cuts its keylines. */
const SELECTION_OVERHANG = 6;
/**
 * How long Show selection stays asked of a size whose page loads again just after it (an ask sent to the page it was
 * leaving): shown once on the new page, as the page itself waits this long for an element (the bridge's SCROLL_WAIT_MS).
 * A page not yet ready when asked is shown it as it first says it is, however long that takes (LOAD_MS).
 */
const SHOW_WAIT_MS = 3000;
/** How long a double-click's second press may follow its first. */
const DOUBLE_CLICK_MS = 500;
/** Each press's question to its page, numbered across the pane's frames. */
let asked = 0;
/** The latest press whose answer was handed to the canvas: an earlier press's answer, from any size, comes too late. */
let answered = 0;

type Target = NonNullable<ReturnType<typeof compareTarget>>;

export function SizeCompare({ width, onGridCap }: { width: number; onGridCap?: (cap: number | null) => void }) {
  const runtime = useStore((s) => s.runtime);
  const url = runtime.state === 'ready' ? runtime.url : null;
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const at = useStore((s) => s.canvasAt);
  const reload = useStore((s) => s.remoteReload.seq);
  const canvasWidth = useStore((s) => s.viewport);
  // The palette the canvas shows, on a site with a dark one (as Canvas's frameScheme).
  const scheme = useStore((s) => (s.previewScheme !== 'system' && hasDarkPalette(s.snapshot?.state.tokens) ? s.previewScheme : undefined));
  // A collection's layout with no entry to show it on: the canvas keeps the page behind it, under its note, which is
  // not the layout, so no size shows that page as if it were.
  const noEntry = useStore(
    (s) => !!s.templateMode && !!s.snapshot && shownView(s.snapshot.state, s.pageId, s.templateMode)?.route === null
  );
  const target = noEntry ? null : compareTarget(at, opening, url, reload);
  // The address the frames show, once a run of changes settles (the first too), so a page left again at once (an empty
  // layout, then another page; the page behind a post about to be previewed) is never loaded on the way. Only a page
  // the canvas is ready on loads: while it is on its way to another, the sizes keep what they show, and the pane opened
  // meanwhile shows nothing yet. A page answering an error never loads here: the pane says so instead.
  const canvasReady = useStore((s) => s.frameReady);
  const [shown, setShown] = useState<Target | null>(null);
  const targetKey = target?.key ?? null;
  const latest = useRef(target);
  latest.current = target;
  useEffect(() => {
    if (!targetKey || latest.current?.error) return setShown(null);
    if (!canvasReady) return;
    const timer = setTimeout(() => setShown(latest.current), COMPARE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [targetKey, canvasReady]);
  // Never a page of another opening or server, for as long as the next one takes to settle.
  const now = shown && target && shown.opening === target.opening && shown.url === target.url ? shown : null;
  // In Edit, with no comment pin's place being chosen, a press on a size's page is a pick on the canvas (#5506), but
  // only on the page the canvas shows now, never one kept while the next settles in. The size the canvas shows is the
  // one being edited, and each size outlines what is selected.
  const editing = useStore((s) => s.mode === 'edit' && !commentModeOn(s));
  // Site styles change every size, so no one size is marked as edited while their panel shows (#5909).
  const stylesOpen = useStore((s) => shownDockView(s) === 'styles');
  const pickable = editing && canvasReady && !!now && now.key === target?.key;
  const selected = useCompareSelection();

  const body = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    // Inside its padding: the pages are fitted to the room they are drawn in.
    const measure = () => {
      const pad = getComputedStyle(el);
      const x = parseFloat(pad.paddingLeft) + parseFloat(pad.paddingRight);
      const y = parseFloat(pad.paddingTop) + parseFloat(pad.paddingBottom);
      setRoom({ w: Math.max(0, el.clientWidth - x), h: Math.max(0, el.clientHeight - y) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The size the canvas shows and the pane's width, as the pane is drawn. A press on a page that puts another size on
  // the canvas may be the first of a double-click (#5506): the pane keeps its width and its cards where they are until
  // the second press could have come, so it lands on the page the first one did. A size's own button settles at once.
  const onCanvas = sizeOnCanvas(canvasWidth);
  const pickedAt = useRef(0);
  const [drawn, setDrawn] = useState({ onCanvas, width });
  useEffect(() => {
    const settle = () => setDrawn((d) => (d.onCanvas === onCanvas && d.width === width ? d : { onCanvas, width }));
    const wait = pickedAt.current + DOUBLE_CLICK_MS - Date.now();
    if (wait <= 0) return settle();
    const timer = setTimeout(settle, wait);
    return () => clearTimeout(timer);
  }, [onCanvas, width]);
  const layout = compareLayout(room.w, room.h, drawn.onCanvas);
  // The widest the pane is worth for the grid at this height: the Editor gives the rest back to the canvas.
  useEffect(() => onGridCap?.(room.h > 0 ? compareGridPaneCap(room.h) : null), [room.h, onGridCap]);
  // Until the author has picked from a page once, resting the pointer on one says, in the pane's own head and never
  // over a page, what a click there does. Too narrow a head leaves it to the cursor and the picture's ring.
  const picked = useSyncExternalStore(hearPicked, hasPicked);
  // Closed from its own button, focus goes to the canvas the pane stood beside, never to nowhere.
  const hide = () => {
    setState({ compareSizes: false });
    document.querySelector<HTMLElement>('main.canvas')?.focus({ preventScroll: true });
  };

  return (
    <aside
      className="size-compare"
      style={{ width: drawn.width }}
      aria-labelledby="size-compare-title"
      data-testid="size-compare"
      data-arrangement={layout.arrangement}
    >
      <div className="size-compare-head">
        <h2 id="size-compare-title" className="size-compare-title grow">
          Compare sizes
        </h2>
        {pickable && !picked && drawn.width >= HINT_PANE_SHORT && (
          <p className="size-compare-hint" aria-hidden="true">
            {drawn.width >= HINT_PANE ? 'Click to select on the canvas' : 'Click to select'}
          </p>
        )}
        {editing && url && !noEntry && !target?.error && (
          <Tooltip label="Show selection">
            <button
              type="button"
              className="icon-btn"
              aria-label="Show selection"
              aria-disabled={!selected || !now || undefined}
              data-testid="size-compare-show-selection"
              // A press keeps focus where it was (the canvas, a text being edited); Tab and Enter still reach it.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void (now && showCompareSelection())}
            >
              <Crosshair aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        <Tooltip label="Hide Compare sizes">
          <button type="button" className="icon-btn" aria-label="Hide Compare sizes" onClick={hide}>
            <X aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      <div
        className="size-compare-body"
        ref={body}
        onPointerDownCapture={(e) => {
          if ((e.target as Element).closest('.size-compare-page[data-pickable]')) pickedAt.current = Date.now();
        }}
      >
        {!url ? (
          <p className="size-compare-note">
            <Spinner decorative /> Starting the preview…
          </p>
        ) : noEntry ? (
          <p className="size-compare-note">This layout has no entry to show it on yet.</p>
        ) : target?.error ? (
          <p className="size-compare-note">The page on the canvas answered with an error. The sizes show it once it works.</p>
        ) : (
          room.w > 0 && (
            <div className="size-compare-sizes" style={{ height: layout.height }}>
              {layout.cards.map((card) => (
                <CompareSizeCard
                  key={card.size}
                  card={card}
                  shown={now}
                  body={body}
                  onCanvas={drawn.onCanvas === card.size}
                  editing={editing && !stylesOpen}
                  pickable={pickable}
                  selected={editing ? selected : null}
                  scheme={scheme}
                  scaleShown={!layout.sameScale}
                />
              ))}
            </div>
          )
        )}
      </div>
    </aside>
  );
}

/**
 * The line widths a card's line gives way at: its button's words below NARROW_LINE (SCALED_LINE while it also says the
 * scale), and its width, whole, below COMPACT_LINE (SCALED_WIDTH_LINE with the scale). The size on the canvas gives
 * its width up first, below MARK_LINE (MARK_LINE_PREVIEW for the longer "On the canvas"), and its mark's words only
 * below MARK_WORDS (MARK_WORDS_PREVIEW).
 */
const NARROW_LINE = 236;
const SCALED_LINE = 300;
const MARK_LINE = 184;
const MARK_LINE_PREVIEW = 224;
const MARK_WORDS = 128;
const MARK_WORDS_PREVIEW = 164;
/** The mark's words hold this much longer beside a name shorter than "Desktop". */
const SHORT_NAME = 12;
const COMPACT_LINE = 136;
const SCALED_WIDTH_LINE = 190;
/** The device each size is, as the toolbar's size buttons draw it. */
const SIZE_ICON = { desktop: Monitor, tablet: Tablet, phone: Smartphone } as const;

function CompareSizeCard({
  card,
  shown,
  onCanvas,
  editing,
  pickable,
  selected,
  scheme,
  scaleShown,
  body
}: {
  card: CompareCard;
  shown: Target | null;
  onCanvas: boolean;
  editing: boolean;
  pickable: boolean;
  selected: BridgeDesc | null;
  scheme: PaletteScheme | undefined;
  scaleShown: boolean;
  body: RefObject<HTMLDivElement | null>;
}) {
  const nameId = `size-compare-${card.size}`;
  // The size being edited: the one the canvas shows, while editing. One at a time, or none at a width of the author's own.
  const active = editing && onCanvas;
  const Icon = SIZE_ICON[card.size];
  const words = onCanvas ? (editing ? 'Editing' : 'On the canvas') : 'Show on canvas';
  const glyph = onCanvas ? editing ? <Pencil aria-hidden="true" /> : <Eye aria-hidden="true" /> : <Icon aria-hidden="true" />;
  // The line gives way in order: the action's words first (sooner while the line also says the scale), then the
  // width, whole; the mark of the size on the canvas keeps its words while they fit.
  const scaled = scaleShown && !card.collapsed;
  // The size on the canvas keeps its mark's words over its width (the toolbar says the width too).
  const markWords = (editing ? MARK_WORDS : MARK_WORDS_PREVIEW) - (card.size === 'desktop' ? 0 : SHORT_NAME);
  const narrow = card.lineWidth < (onCanvas ? markWords : scaled ? SCALED_LINE : NARROW_LINE);
  // Beside the mark's words the width needs their room too; beside its glyph alone, only its own.
  const widthShown =
    card.lineWidth >= (onCanvas && !narrow ? (editing ? MARK_LINE : MARK_LINE_PREVIEW) : scaled ? SCALED_WIDTH_LINE : COMPACT_LINE);
  return (
    <section
      className={`size-compare-card${active ? ' active' : ''}${card.collapsed ? ' collapsed' : ''}`}
      aria-labelledby={nameId}
      aria-current={onCanvas || undefined}
      data-size={card.size}
      style={{ insetInlineStart: card.x, top: card.y, width: card.lineWidth }}
    >
      <div className="size-compare-label">
        {/* The size's name and width, read out together as the card's name; the width in its own type. */}
        <span id={nameId} className="size-compare-id">
          <span className="size-compare-name">{card.name}</span>
          <span className="sr-only">, </span>
          <span className={`size-compare-width${widthShown ? '' : ' sr-only'}`}>
            {card.width}&nbsp;px{scaled ? ` at ${Math.round(card.scale * 100)}%` : ''}
          </span>
        </span>
        {/* One button throughout, so focus stays on it as its size goes onto the canvas and as the card narrows: a quiet
            button to put the size there, then, once it is there, a neutral mark that says so and takes no click. A card
            too narrow for its words shows the glyph alone, the words kept for its name and its tooltip. */}
        <Tooltip label={words} silent={!narrow}>
          <button
            type="button"
            className={`size-compare-show${narrow ? ' narrow' : ''}${onCanvas ? ' on' : ''}`}
            aria-disabled={onCanvas || undefined}
            aria-describedby={nameId}
            onClick={() => !onCanvas && previewSize(card.size)}
          >
            {glyph}
            <span className={narrow ? 'sr-only' : undefined}>{words}</span>
          </button>
        </Tooltip>
      </div>
      {!card.collapsed && (
        <div className="size-compare-frame" style={{ width: card.shownWidth, height: card.shownHeight }}>
          {shown ? (
            <CompareFrame key={shown.key} src={shown.src} card={card} scheme={scheme} body={body} pickable={pickable} selected={selected} />
          ) : (
            <p className="size-compare-state">
              <Spinner decorative /> Waiting for the page…
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * One size's page: a measuring frame of its own, its own session, its own listeners, gone with it. `pickable`: a press
 * on it is a pick on the canvas (#5506). `selected`: the canvas's selection as the page names it, outlined here.
 */
function CompareFrame({
  src,
  card,
  scheme,
  body,
  pickable,
  selected
}: {
  src: string;
  card: CompareCard;
  scheme: PaletteScheme | undefined;
  body: RefObject<HTMLDivElement | null>;
  pickable: boolean;
  selected: BridgeDesc | null;
}) {
  const [session] = useState(() => MEASURING_SESSION_PREFIX + newSessionId());
  const origin = new URL(src).origin;
  const el = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<FrameView | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  // Retry (#6984): the number of tries at this size's page. A try loads this frame alone, so the other sizes keep the
  // place the author found in them, and the selection and editing scope are untouched.
  const [attempt, setAttempt] = useState(0);
  const scale = useRef(card.scale);
  scale.current = card.scale;
  const height = useRef(card.pageHeight);
  height.current = card.pageHeight;
  // Whether the page is at its top or bottom, as it last said after a scroll: a page starts at its top.
  const edges = useRef({ top: true, bottom: false });
  // Show selection (#5874): asked for the selection there is now (said where this width hides it), and until when one
  // asked while the page loads, or as it loads again, is shown once it is ready: once, and never after the author
  // scrolls the page themselves.
  const [showAsked, setShowAsked] = useState(false);
  const [absent, setAbsent] = useState(false);
  const showUntil = useRef(-Infinity);
  // The selection's boxes on this page, in the page's pixels, as it last measured them for the selection asked about.
  const [boxes, setBoxes] = useState<FrameRect[]>([]);
  const want = useRef(selected);
  want.current = selected;
  const wantKey = JSON.stringify(selected ?? null);
  const takes = useRef(pickable);
  takes.current = pickable;
  // The presses asked about, by request: their number, whether each was a double-click's and went deep, and where focus
  // was as it was made.
  const asks = useRef(new Map<string, { n: number; double: boolean; deep: boolean; focus: Element | null }>());

  useEffect(() => {
    // A page that never says it is ready (its script failed before the bridge started) says so, never spins on.
    const deadline = setTimeout(() => setFailed(true), LOAD_MS);
    const onMsg = (e: MessageEvent) => {
      const m = acceptMessage(e, el.current, origin, session, view.current);
      if (!m) return;
      view.current = viewAfter(m, view.current);
      if (m.type === 'scrollEdges') {
        edges.current = { top: m.payload.top === true, bottom: m.payload.bottom === true };
        return;
      }
      // Where the selection is on this page, from a report measured for the selection the canvas has now; one hidden
      // at this width has no box. (One about a page or revision since left never reaches here: acceptMessage.)
      if (m.type === 'rects') {
        if (JSON.stringify(m.payload.selectedDesc ?? null) !== JSON.stringify(want.current ?? null)) return;
        const next = want.current ? rectList(m.payload.selected).filter((r) => !r.anchor) : [];
        setBoxes((was) => sameRects(next, was));
        // Hidden at this width: no box at all. One without a size of its own (an anchor) is still laid out here.
        setAbsent(!!want.current && rectList(m.payload.selected).length === 0);
        return;
      }
      // What a press was on, on the page this frame shows now, handed to the canvas to pick.
      if (m.type === 'pointed') {
        const id = String(m.payload.requestId);
        const ask = asks.current.get(id);
        if (!ask) return;
        asks.current.delete(id);
        if (m.payload.unmeasured === true || staleFor(m, view.current) || !takes.current || ask.n < answered) return;
        answered = ask.n;
        const p = m.payload;
        comparePick({
          size: card.size,
          double: ask.double,
          deep: ask.deep,
          focus: ask.focus,
          chain: p.chain,
          nths: p.nths,
          bind: p.bind,
          bindNth: p.bindNth,
          place: p.place
        });
        // Picked from a page once, an answer the canvas took: the hint that says it can be has done its job.
        onPicked();
        return;
      }
      if (m.type !== 'ready') return;
      edges.current = { top: true, bottom: false };
      // A press asked about the page before this load is about nothing here now, and nor is where the last one was.
      asks.current.clear();
      setBoxes([]);
      setAbsent(false);
      // Nothing here asks whether the page is still there: the port it hands over is let go of.
      e.ports?.[0]?.close();
      // Shown as visitors see it, again after every full load (an update that loads the page again).
      postToFrame(el.current, origin, session, 'mode', { mode: 'preview' }, view.current);
      // The selection to measure, also after a full load, whose page starts knowing of none.
      if (want.current) postToFrame(el.current, origin, session, 'track', { selected: want.current }, view.current);
      // Show selection asked while the page loaded: shown now it is ready, once.
      if (want.current && performance.now() < showUntil.current) showLatest.current(want.current);
      showUntil.current = -Infinity;
      clearTimeout(deadline);
      setFailed(false);
      setReady(true);
    };
    window.addEventListener('message', onMsg);
    const off = api.on('preview:load-failed', (f) => {
      if (f && f.frame === session) setFailed(true);
    });
    const pending = asks.current;
    return () => {
      clearTimeout(deadline);
      window.removeEventListener('message', onMsg);
      off();
      pending.clear();
    };
    // card.size is the card's own, which keys it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [origin, session, attempt]);

  // A try started from the keyboard hands focus back to the button if the page fails again, so another try is a key away.
  const refocus = useRef(false);
  const retry = (e: { detail: number }) => {
    refocus.current = e.detail === 0;
    view.current = null;
    edges.current = { top: true, bottom: false };
    asks.current.clear();
    showUntil.current = -Infinity;
    setBoxes([]);
    setAbsent(false);
    setReady(false);
    setFailed(false);
    setAttempt((n) => n + 1);
  };

  // Brings the selection into view on this page, as Layers shows it on the canvas (the copy this width shows, clear of a
  // header that stays at the top, from its top when it is taller than the frame). Where the page now is, after, is
  // unknown here until it says: a wheel at either end is the page's first, then the pane's.
  const showOnPage = (desc: BridgeDesc) => {
    edges.current = { top: false, bottom: false };
    postToFrame(el.current, origin, session, 'scrollTo', { desc, show: true }, view.current);
  };
  const showLatest = useRef(showOnPage);
  showLatest.current = showOnPage;
  useEffect(
    () =>
      onShowCompareSelection(() => {
        const desc = want.current;
        if (!desc) return;
        setShowAsked(true);
        if (!view.current) {
          showUntil.current = Infinity;
          return;
        }
        showUntil.current = performance.now() + SHOW_WAIT_MS;
        showLatest.current(desc);
      }),
    []
  );

  // Another selection: the page measures that one, and nothing is outlined until it says where it is. A page not yet
  // ready is told with its `ready`. Whether it was shown, or is hidden at this width, was about the last one.
  useEffect(() => {
    setBoxes([]);
    setAbsent(false);
    setShowAsked(false);
    showUntil.current = -Infinity;
    if (view.current) postToFrame(el.current, origin, session, 'track', { selected: want.current }, view.current);
  }, [wantKey, origin, session]);

  // A picture's focus chosen in the Inspector shows here before its save, as on the canvas (lib/style-preview, #6935):
  // only on the page the canvas shows now, and only in Edit.
  useEffect(() => {
    if (!pickable || !ready || failed) return;
    const send = (payload: Record<string, unknown>) =>
      postToFrame(
        el.current,
        origin,
        session,
        'stylePreview',
        { ...payload, navigationId: view.current?.navigationId ?? '' },
        view.current
      );
    return addStylePreviewPage(card.size, {
      show: (id, seq, pick, media) => {
        const s = getState();
        const state = s.snapshot?.state;
        if (!view.current || !state || s.definitionMode) return false;
        const { ref, decls, base, times, important, cls, edge, rule } = pick;
        send({ id, seq, desc: descOf(state, ref), decls, base, times, important, cls, edge, rule, media });
        return true;
      },
      handoff: (id, seq, revision) => send({ id, seq, handoff: revision }),
      clear: (id, seq) => send({ id, seq, clear: true })
    });
  }, [origin, session, card.size, pickable, ready, failed]);

  // In Edit, a press on the page asks it what is there, at the page's own scale: the canvas picks it (#5506). Each press
  // of a double-click is asked about, then the double-click, as the canvas's own page reports them.
  useEffect(() => {
    const target = box.current;
    if (!target || !pickable) return;
    const ask = (e: MouseEvent, double: boolean) => {
      const frame = el.current;
      if (e.button !== 0 || !frame || !view.current || !ready || failed) return;
      const at = frame.getBoundingClientRect();
      const s = Math.max(scale.current, 0.01);
      const n = ++asked;
      const requestId = `${session}:${n}`;
      asks.current.set(requestId, { n, double, deep: e.altKey || e.metaKey || e.ctrlKey, focus: document.activeElement });
      postToFrame(
        frame,
        origin,
        session,
        'pointAt',
        { requestId, x: (e.clientX - at.left) / s, y: (e.clientY - at.top) / s, parts: true },
        view.current
      );
    };
    const onClick = (e: MouseEvent) => ask(e, false);
    const onDouble = (e: MouseEvent) => ask(e, true);
    target.addEventListener('click', onClick);
    target.addEventListener('dblclick', onDouble);
    const pending = asks.current;
    return () => {
      target.removeEventListener('click', onClick);
      target.removeEventListener('dblclick', onDouble);
      // Presses asked about while the page took them are let go once it no longer does (Preview, another page): an
      // answer arriving after it takes them again is about a press made before.
      pending.clear();
    };
  }, [origin, session, pickable, ready, failed]);

  // The wheel over the size scrolls its page, at the page's own scale. A pinch or a modified wheel is left alone.
  useEffect(() => {
    const target = box.current;
    if (!target) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || !view.current || !e.deltaY) return;
      // A page's worth is the page's own height as shown; lines and pixels are the editor's, scaled up to the page's.
      const y =
        e.deltaMode === 2 ? e.deltaY * height.current : (e.deltaY * (e.deltaMode === 1 ? LINE_PX : 1)) / Math.max(scale.current, 0.01);
      if (!y) return;
      // A pane with more sizes than room scrolls itself until this size is wholly in view, then scrolls its page, and
      // scrolls itself too once the page said it is at its end that way: the page is still asked, so one that has grown
      // since scrolls on and says so. A pane that can go no further leaves it to the page.
      const pane = body.current;
      let paneToo = false;
      if (pane && pane.scrollHeight > pane.clientHeight + 1) {
        const down = e.deltaY > 0;
        const paneAtEnd = down ? pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1 : pane.scrollTop <= 0;
        const at = target.getBoundingClientRect();
        const room = pane.getBoundingClientRect();
        const whole = at.top >= room.top - 1 && at.bottom <= room.bottom + 1;
        if (!paneAtEnd && !whole) return;
        paneToo = !paneAtEnd && (down ? edges.current.bottom : edges.current.top);
      }
      if (!paneToo) e.preventDefault();
      // The author scrolls the page themselves: a Show selection asked before is not shown again on a reload.
      showUntil.current = -Infinity;
      postToFrame(el.current, origin, session, 'scrollBy', { y }, view.current);
    };
    target.addEventListener('wheel', onWheel, { passive: false });
    return () => target.removeEventListener('wheel', onWheel);
  }, [origin, session]);

  return (
    <div
      className="size-compare-page"
      ref={box}
      data-state={failed ? 'failed' : ready ? 'ready' : 'loading'}
      data-pickable={(pickable && ready && !failed) || undefined}
    >
      <iframe
        key={attempt}
        ref={el}
        name={session}
        title={`${card.name} preview`}
        src={src}
        aria-hidden="true"
        tabIndex={-1}
        inert
        sandbox="allow-scripts allow-same-origin"
        style={{ width: card.width, height: card.pageHeight, transform: `scale(${card.scale})`, colorScheme: scheme }}
      />
      {ready &&
        !failed &&
        boxes.map((r, i) => {
          // In whole pixels, across the page's width (its sides are the page's own edges). Above and below, an edge past
          // what the card shows is drawn past it too, so the card cuts it off rather than closing the outline where the
          // section does not end.
          // Whether it shows at all is asked of its true place; a selection that does is at least SELECTION_LEAST across
          // and down, so a rule or an empty block too thin to round to a pixel still draws its line.
          const x0 = r.x * card.scale;
          const x1 = (r.x + r.width) * card.scale;
          const y0 = r.y * card.scale;
          const y1 = (r.y + r.height) * card.scale;
          if (x1 < 0 || x0 > card.shownWidth || y1 < 0 || y0 > card.shownHeight) return null;
          let left = Math.max(0, Math.round(x0));
          let right = Math.min(card.shownWidth, Math.round(x1));
          if (right - left < SELECTION_LEAST) {
            left = Math.max(0, Math.min(left, card.shownWidth - SELECTION_LEAST));
            right = left + SELECTION_LEAST;
          }
          const rawTop = Math.round(y0);
          const rawBottom = Math.max(Math.round(y1), rawTop + SELECTION_LEAST);
          const top = rawTop < 0 ? -SELECTION_OVERHANG : rawTop;
          const bottom = rawBottom > card.shownHeight ? card.shownHeight + SELECTION_OVERHANG : rawBottom;
          return (
            <div
              key={i}
              className={`size-compare-selected${right - left < SMALL_SELECTION || bottom - top < SMALL_SELECTION ? ' small' : ''}`}
              aria-hidden="true"
              style={{ left, top, width: right - left, height: bottom - top }}
            />
          );
        })}

      {ready && !failed && showAsked && absent && (
        <p className="size-compare-absent" role="status">
          <span className="sr-only">{card.name}: </span>The selection is hidden at this size.
        </p>
      )}
      {failed ? (
        <p className="size-compare-state failed" role="status">
          <CircleAlert aria-hidden="true" />
          <span>
            <span className="sr-only">{card.name}: </span>The page did not load at this size.
          </span>
          <button
            type="button"
            className="size-compare-retry"
            // A press never takes focus from the canvas, whose text being edited would end on the blur.
            onMouseDown={(e) => e.preventDefault()}
            onClick={retry}
            ref={(b) => {
              if (b && refocus.current) {
                refocus.current = false;
                b.focus();
              }
            }}
          >
            Try again<span className="sr-only"> at {card.name}</span>
          </button>
        </p>
      ) : (
        !ready && (
          <p className="size-compare-state">
            <Spinner decorative /> Loading…
          </p>
        )
      )}
    </div>
  );
}
