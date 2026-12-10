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
 * The wheel over a size scrolls its page; its Show on canvas button shows that size on the canvas, to edit there.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { CircleAlert, X } from 'lucide-react';
import { acceptMessage, newSessionId, postToFrame, viewAfter, type FrameView } from '@shared/bridge';
import { MEASURING_SESSION_PREFIX } from '@shared/measuring-frame';
import { shownView } from '@shared/template-view';
import { hasDarkPalette, type PaletteScheme } from '@shared/color-scheme';
import { api, previewSize, setState, useStore } from '../store';
import { Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { COMPARE_SETTLE_MS, COMPARE_SIZES, compareLayout, compareTarget, type CompareCard } from '../lib/size-compare';
import './SizeCompare.css';

/** How long a size's page gets to say it is ready before its card says it did not load. */
const LOAD_MS = 15_000;
/** A wheel's lines and pages, in pixels, for one that does not count in pixels. */
const LINE_PX = 16;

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
  // The address the frames show: the pane's first at once, each after it once a run of changes settles, so a page
  // left again at once (an empty layout, then another page) is never loaded on the way.
  // While the canvas is on its way to another page (it is not ready until that page arrives), the sizes keep what they
  // show, and the pane opened meanwhile shows nothing yet: the page the canvas still reports is the one it is leaving.
  // A page answering an error is shown where the canvas stays on it, ready or not. Even the first load waits for the
  // effects of the commit that shows the pane, in which the canvas can set off for another page.
  const canvasReady = useStore((s) => s.frameReady);
  const [shown, setShown] = useState<Target | null>(null);
  const targetKey = target?.key ?? null;
  const latest = useRef(target);
  latest.current = target;
  const first = useRef(true);
  useEffect(() => {
    if (!targetKey) return setShown(null);
    if (!canvasReady && !latest.current?.error) return;
    const wait = first.current ? 0 : COMPARE_SETTLE_MS;
    first.current = false;
    const timer = setTimeout(() => setShown(latest.current), wait);
    return () => clearTimeout(timer);
  }, [targetKey, canvasReady]);
  // Never a page of another opening or server, for as long as the next one takes to settle.
  const now = shown && target && shown.opening === target.opening && shown.url === target.url ? shown : null;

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
        ) : (
          room.w > 0 &&
          cards.map((card) => (
            <CompareSizeCard
              key={card.size}
              card={card}
              shown={now}
              body={body}
              onCanvas={canvasWidth === card.width}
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
  scheme,
  room,
  body
}: {
  card: CompareCard;
  shown: Target | null;
  onCanvas: boolean;
  scheme: PaletteScheme | undefined;
  room: number;
  body: RefObject<HTMLDivElement | null>;
}) {
  const nameId = `size-compare-${card.size}`;
  return (
    <section className="size-compare-card" aria-labelledby={nameId} data-size={card.size}>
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
          <CompareFrame key={shown.key} src={shown.src} card={card} scheme={scheme} body={body} />
        ) : (
          <p className="size-compare-state">
            <Spinner decorative /> Waiting for the page…
          </p>
        )}
      </div>
    </section>
  );
}

/** One size's page: a measuring frame of its own, its own session, its own listeners, gone with it. */
function CompareFrame({
  src,
  card,
  scheme,
  body
}: {
  src: string;
  card: CompareCard;
  scheme: PaletteScheme | undefined;
  body: RefObject<HTMLDivElement | null>;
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
      if (m.type !== 'ready') return;
      edges.current = { top: true, bottom: false };
      // Nothing here asks whether the page is still there: the port it hands over is let go of.
      e.ports?.[0]?.close();
      // Shown as visitors see it, again after every full load (an update that loads the page again).
      postToFrame(el.current, origin, session, 'mode', { mode: 'preview' }, view.current);
      clearTimeout(deadline);
      setFailed(false);
      setReady(true);
    };
    window.addEventListener('message', onMsg);
    const off = api.on('preview:load-failed', (f) => {
      if (f && f.frame === session) setFailed(true);
    });
    return () => {
      clearTimeout(deadline);
      window.removeEventListener('message', onMsg);
      off();
    };
  }, [origin, session]);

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
    <div className="size-compare-page" ref={box} data-state={failed ? 'failed' : ready ? 'ready' : 'loading'}>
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
