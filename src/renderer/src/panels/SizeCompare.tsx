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
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { CircleAlert, X } from 'lucide-react';
import { acceptMessage, newSessionId, postToFrame, staleFor, viewAfter, type FrameView } from '@shared/bridge';
import type { BridgeDesc } from '@shared/model';
import { MEASURING_SESSION_PREFIX } from '@shared/measuring-frame';
import { shownView } from '@shared/template-view';
import { hasDarkPalette, type PaletteScheme } from '@shared/color-scheme';
import { api, previewSize, setState, useStore } from '../store';
import { Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { COMPARE_SETTLE_MS, COMPARE_SIZES, compareLayout, compareTarget, type CompareCard } from '../lib/size-compare';
import { comparePick, useCompareSelection } from '../lib/compare-pick';
import { commentModeOn } from '../lib/comment-pins';
import { rectList, sameRects, type FrameRect } from '../lib/payload';
import './SizeCompare.css';

/** How long a size's page gets to say it is ready before its card says it did not load. */
const LOAD_MS = 15_000;
/** A wheel's lines and pages, in pixels, for one that does not count in pixels. */
const LINE_PX = 16;
/** Each press's question to its page, numbered across the pane's frames. */
let asked = 0;
/** The latest press whose answer was handed to the canvas: an earlier press's answer, from any size, comes too late. */
let answered = 0;

type Target = NonNullable<ReturnType<typeof compareTarget>>;

export function SizeCompare({ width }: { width: number }) {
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
  const cards = compareLayout(COMPARE_SIZES, room.w, room.h);
  // Closed from its own button, focus goes to the canvas the pane stood beside, never to nowhere.
  const hide = () => {
    setState({ compareSizes: false });
    document.querySelector<HTMLElement>('main.canvas')?.focus({ preventScroll: true });
  };

  return (
    <aside className="size-compare" style={{ width }} aria-labelledby="size-compare-title" data-testid="size-compare">
      <div className="size-compare-head">
        <h2 id="size-compare-title" className="size-compare-title grow">
          Compare sizes
        </h2>
        <Tooltip label="Hide Compare sizes">
          <button type="button" className="icon-btn" aria-label="Hide Compare sizes" onClick={hide}>
            <X aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      <div className="size-compare-body" ref={body}>
        {!url ? (
          <p className="size-compare-note">
            <Spinner decorative /> Starting the preview…
          </p>
        ) : noEntry ? (
          <p className="size-compare-note">This layout has no entry to show it on yet.</p>
        ) : target?.error ? (
          <p className="size-compare-note">The page on the canvas answered with an error. The sizes show it once it works.</p>
        ) : (
          room.w > 0 &&
          cards.map((card) => (
            <CompareSizeCard
              key={card.size}
              card={card}
              shown={now}
              body={body}
              onCanvas={canvasWidth === card.width}
              editing={editing}
              pickable={pickable}
              selected={editing ? selected : null}
              scheme={scheme}
              // Laid out from the pane's own width, never wider.
              room={room.w}
            />
          ))
        )}
      </div>
    </aside>
  );
}

function CompareSizeCard({
  card,
  shown,
  onCanvas,
  editing,
  pickable,
  selected,
  scheme,
  room,
  body
}: {
  card: CompareCard;
  shown: Target | null;
  onCanvas: boolean;
  editing: boolean;
  pickable: boolean;
  selected: BridgeDesc | null;
  scheme: PaletteScheme | undefined;
  room: number;
  body: RefObject<HTMLDivElement | null>;
}) {
  const nameId = `size-compare-${card.size}`;
  // The size being edited: the one the canvas shows, while editing. One at a time, or none at a width of the author's own.
  const active = editing && onCanvas;
  return (
    <section
      className={`size-compare-card${active ? ' active' : ''}`}
      aria-labelledby={nameId}
      aria-current={active || undefined}
      data-size={card.size}
    >
      <div className="size-compare-label">
        <span id={nameId} className="size-compare-name">
          {card.name}
        </span>
        <span className="size-compare-width mono">{card.width}&nbsp;px</span>
        <span className="grow" />
        {/* One button throughout, so focus stays on it as its size goes onto the canvas. */}
        <button
          type="button"
          className={`link-btn size-compare-show${onCanvas ? ' on' : ''}`}
          aria-disabled={onCanvas || undefined}
          aria-describedby={nameId}
          onClick={() => !onCanvas && previewSize(card.size)}
        >
          {onCanvas ? 'On the canvas' : 'Show on canvas'}
        </button>
      </div>
      <div className="size-compare-frame" style={{ width: Math.min(room, Math.ceil(card.width * card.scale)), height: card.shownHeight }}>
        {shown ? (
          <CompareFrame key={shown.key} src={shown.src} card={card} scheme={scheme} body={body} pickable={pickable} selected={selected} />
        ) : (
          <p className="size-compare-state">
            <Spinner decorative /> Waiting for the page…
          </p>
        )}
      </div>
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
  const scale = useRef(card.scale);
  scale.current = card.scale;
  const height = useRef(card.pageHeight);
  height.current = card.pageHeight;
  // Whether the page is at its top or bottom, as it last said after a scroll: a page starts at its top.
  const edges = useRef({ top: true, bottom: false });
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
        return;
      }
      if (m.type !== 'ready') return;
      edges.current = { top: true, bottom: false };
      // A press asked about the page before this load is about nothing here now, and nor is where the last one was.
      asks.current.clear();
      setBoxes([]);
      // Nothing here asks whether the page is still there: the port it hands over is let go of.
      e.ports?.[0]?.close();
      // Shown as visitors see it, again after every full load (an update that loads the page again).
      postToFrame(el.current, origin, session, 'mode', { mode: 'preview' }, view.current);
      // The selection to measure, also after a full load, whose page starts knowing of none.
      if (want.current) postToFrame(el.current, origin, session, 'track', { selected: want.current }, view.current);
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
  }, [origin, session]);

  // Another selection: the page measures that one, and nothing is outlined until it says where it is. A page not yet
  // ready is told with its `ready`.
  useEffect(() => {
    setBoxes([]);
    if (view.current) postToFrame(el.current, origin, session, 'track', { selected: want.current }, view.current);
  }, [wantKey, origin, session]);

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
        boxes.map((r, i) => (
          <div
            key={i}
            className="size-compare-selected"
            aria-hidden="true"
            style={{ left: r.x * card.scale, top: r.y * card.scale, width: r.width * card.scale, height: r.height * card.scale }}
          />
        ))}
      {failed ? (
        <p className="size-compare-state" role="alert">
          <CircleAlert aria-hidden="true" /> The page did not load at this size.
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
