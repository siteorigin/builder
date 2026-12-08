/**
 * A component shown on its own in a live frame (@shared/component-preview), drawn at the editor's width and scaled:
 * Component Studio's board draws one per option (#3465), and the Components tab one for a theme component (#3470).
 * Its preview is prepared on the preview server running now, prepared again (once a quick run of edits pauses)
 * whenever the request or the project changes, each in a new frame of its own; every preview but the one shown is let
 * go of, and that one too as the frame goes. The files live in the editor's dev cache only, never in the site.
 *
 * The frames are measuring frames (MEASURING_SESSION_PREFIX): they never speak for the canvas, so none of them is
 * taken for the page the preview's server waits on.
 *
 * `fit` shows only as much of the frame as the component fills (as Insert's live preview does): measured once it shows,
 * again as late pictures and fonts settle, and while the pointer or the keyboard is in it (an accordion opened, a tab
 * chosen), with the frame itself kept at its whole height, so a component as tall as the window still measures (and
 * scrolls) as it would.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { ComponentPreviewSpec } from '@shared/component-preview';
import type { PaletteScheme } from '@shared/color-scheme';
import { api } from '../store';
import { acceptMessage, newSessionId, postToFrame, viewAfter, type FrameView } from '@shared/bridge';
import { MEASURING_SESSION_PREFIX } from '@shared/measuring-frame';
import { STUDIO_SETTLE_MS, StudioLoads, studioBoardFrameHeight, studioBoardMeasured, type StudioBoardMeasure } from '@shared/studio';
import { Spinner } from './ui';

/** How long a frame's preview gets to be prepared before it says it could not be. */
const PREPARE_MS = 15_000;
/** A fitted frame's least height, and its height until the component is measured. */
const FIT_FLOOR = 96;
const FIT_WAIT = 240;
/** How often a fitted frame is measured again while the author tries the component in it. */
const TRY_MEASURE_MS = 1200;

export function IsolatedFrame({
  spec,
  title,
  what,
  url,
  revision,
  viewport,
  scale,
  height,
  scheme,
  prefix,
  onClick,
  forms = false,
  interactive = false,
  fit = false,
  grow = false,
  onMeasured
}: {
  spec: ComponentPreviewSpec;
  /** The frame's title, for what it shows. */
  title: string;
  /** What it shows, as its problems say it: "This option". */
  what: string;
  url: string | null;
  revision: number | undefined;
  viewport: number;
  scale: number;
  height: number;
  scheme?: PaletteScheme;
  /** The class names' prefix: `{prefix}-frame` round the frame, `{prefix}-state` for what it says while it has nothing to show. */
  prefix: string;
  onClick?: () => void;
  /** Whether the preview may submit its forms. */
  forms?: boolean;
  /** Whether the author scrolls and tries the frame itself (a theme component's preview), rather than choosing it whole (the board's). */
  interactive?: boolean;
  /** Show only as much of the frame as the component fills, down to a floor (see above). */
  fit?: boolean;
  /**
   * A `fit` frame whose component is taller than `height` draws its page as tall as the component (to a bound,
   * studioBoardFrameHeight), so none of it is cut off: the tallest the preview on screen has measured at this width.
   */
  grow?: boolean;
  /** Told how tall the component is at the editor's width, each time a `fit` frame measures it. */
  onMeasured?: (height: number) => void;
}) {
  const loads = useMemo(() => new StudioLoads((key) => void api.project.releaseComponentPreview(key).catch(() => undefined)), []);
  useEffect(() => () => loads.end(), [loads]);
  const [shown, setShown] = useState<{ src: string; session: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  /** How tall the component is in the frame, top margin included, as last measured (`fit`). */
  const [content, setContent] = useState<number | null>(null);
  /**
   * What the preview on screen has measured of the component (`grow`, studioBoardMeasured), by that preview's session
   * and the width it was measured at: a new preview or another width starts again, and none of another preview's
   * reports is ever counted.
   */
  const [tallest, setTallest] = useState<StudioBoardMeasure | null>(null);
  const width = useRef(viewport);
  width.current = viewport;
  const base = useRef(height);
  base.current = height;
  /** The page's height as drawn now (`grow`), for what each measure was taken on. */
  const drawn = useRef(height);
  const told = useRef(onMeasured);
  told.current = onMeasured;
  /** Measures the component again (`fit`), once its page is ready. */
  const remeasure = useRef<(() => void) | null>(null);
  /** Whether the pointer or the keyboard is in the frame, where trying the component can change its height. */
  const [trying, setTrying] = useState(false);
  const specKey = JSON.stringify(spec);
  const from = url ? JSON.stringify([specKey, revision, url]) : null;
  const first = useRef(true);
  useEffect(() => {
    if (!from || !url) {
      // No preview server to prepare on: what was shown goes with it, and the next server's first preview is prepared at once.
      loads.end();
      setShown(null);
      setProblem(null);
      setReady(false);
      first.current = true;
      return;
    }
    const asked = JSON.parse(specKey) as ComponentPreviewSpec;
    const request = loads.begin();
    // The first preview is prepared at once; one after an edit, once a quick run of them pauses.
    const wait = first.current ? 0 : STUDIO_SETTLE_MS;
    first.current = false;
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const start = setTimeout(() => {
      timeout = setTimeout(() => {
        if (settled || !loads.latest(request)) return;
        settled = true;
        setProblem(`${what} took too long to prepare.`);
      }, PREPARE_MS);
      void api.project
        .prepareComponentPreview(asked)
        .then((r) => {
          clearTimeout(timeout);
          if (r?.ok === true) {
            // Prepared after a later request, after the frame gave up on it, or after the frame went: let go of at once.
            if (settled) return void api.project.releaseComponentPreview(r.key).catch(() => undefined);
            settled = true;
            if (!loads.prepared(request, r.key)) return;
            setProblem(null);
            setReady(false);
            setShown({ src: url + r.path, session: MEASURING_SESSION_PREFIX + newSessionId() });
            return;
          }
          if (settled || !loads.latest(request)) return;
          settled = true;
          setProblem(r && r.ok === false ? r.message : `${what} could not be prepared.`);
        })
        .catch((e: unknown) => {
          clearTimeout(timeout);
          if (settled || !loads.latest(request)) return;
          settled = true;
          setProblem(`${what} could not be prepared: ${e instanceof Error ? e.message : String(e)}`);
        });
    }, wait);
    return () => {
      clearTimeout(start);
      clearTimeout(timeout);
      // A request still waiting to start is never made; one on its way is out of date and let go of as it arrives.
      loads.supersede();
    };
  }, [from]); // eslint-disable-line react-hooks/exhaustive-deps

  const el = useRef<HTMLIFrameElement>(null);
  const origin = url ? new URL(url).origin : null;
  const session = shown?.session ?? null;
  useEffect(() => {
    if (!session) return;
    let view: FrameView | null = null;
    let measure = '';
    /** The board's page height when the latest measure was asked for: a reply from before a resize is not counted. */
    let askedAt = base.current;
    let askedOn = drawn.current;
    let askedWide = width.current;
    const settle: Array<ReturnType<typeof setTimeout>> = [];
    setContent(null);
    remeasure.current = null;
    // A preview whose page never says it is ready (its script failed before the bridge started) says so, never spins on.
    const deadline = setTimeout(() => setProblem((was) => was ?? `${what} did not load.`), PREPARE_MS);
    const onMsg = (e: MessageEvent) => {
      const m = acceptMessage(e, el.current, origin, session, view);
      if (!m) return;
      view = viewAfter(m, view);
      if (m.type === 'inspectResult' && (m.payload as { requestId?: unknown }).requestId === measure) {
        const report = (m.payload as { report?: { viewportWidth?: unknown; preview?: { bounds?: { y: number; height: number } | null } } })
          .report;
        const b = report?.preview?.bounds;
        // Counted towards the page's growth only when the page was laid out at the frame's width now: a page measured
        // before a new width reached it (Desktop to Phone) says nothing of the new width's height. The page's own width
        // has no scrollbar (the preview bridge hides them in these frames), so it is the frame's, give or take a pixel's
        // rounding on a display scaled by a fraction.
        const at = typeof report?.viewportWidth === 'number' ? report.viewportWidth : null;
        const now = width.current;
        if (b && b.height > 0) {
          setContent(Math.max(0, b.y) + b.height);
          if (at !== null && Math.abs(at - now) <= 1 && askedWide === now && askedAt === base.current)
            setTallest((was) => studioBoardMeasured(was, `${session}@${now}`, Math.max(0, b.y) + b.height, base.current, askedOn));
          told.current?.(Math.max(0, b.y) + b.height);
        }
        return;
      }
      if (m.type !== 'ready') return;
      // Shown as visitors see it, with nothing of the editor's on it.
      postToFrame(el.current, origin, session, 'mode', { mode: 'preview' }, view);
      if (fit) {
        // Measured at once, and again as late pictures and fonts settle its height (Insert's live preview does the same).
        const ask = () => {
          measure = newSessionId();
          askedAt = base.current;
          askedOn = drawn.current;
          askedWide = width.current;
          postToFrame(el.current, origin, session, 'inspect', { requestId: measure }, view);
        };
        ask();
        settle.push(setTimeout(ask, 700), setTimeout(ask, 1800));
        remeasure.current = ask;
      }
      const p = m.payload as { preview?: { mounted?: unknown; error?: unknown } };
      if (p.preview && p.preview.mounted === false)
        setProblem(typeof p.preview.error === 'string' ? `${what} could not be shown: ${p.preview.error}` : `${what} could not be shown.`);
      clearTimeout(deadline);
      setReady(true);
    };
    window.addEventListener('message', onMsg);
    const off = api.on('preview:load-failed', (f) => f && f.frame === session && setProblem(`${what} did not load.`));
    return () => {
      clearTimeout(deadline);
      settle.forEach(clearTimeout);
      remeasure.current = null;
      window.removeEventListener('message', onMsg);
      off();
    };
  }, [session, origin]); // eslint-disable-line react-hooks/exhaustive-deps

  // While the author tries it, measured again now and then, so what it opens is shown rather than cut off.
  useEffect(() => {
    if (!fit || !trying || !ready) return;
    remeasure.current?.();
    const again = setInterval(() => remeasure.current?.(), TRY_MEASURE_MS);
    return () => clearInterval(again);
  }, [fit, trying, ready]);

  // The page's height: the board's, or (`grow`) as tall as the component measured on the page shown, at this width.
  // A board whose page height changed (a zoom, a resize) keeps what it measured at this width, so a tall card does not
  // fall short and grow back.
  const measured = grow && fit && tallest?.preview === `${session}@${viewport}` ? tallest.height : null;
  const page = grow ? studioBoardFrameHeight(height, measured) : height;
  drawn.current = page;

  // A new width or height (its own growth included) lays the page out again (Desktop to Phone, a board resized): measured again once it has, and
  // once more as what reflowed settles, so the fitted height follows rather than keeping the last layout's.
  useEffect(() => {
    if (!fit) return;
    const soon = setTimeout(() => remeasure.current?.(), 150);
    const later = setTimeout(() => remeasure.current?.(), 900);
    return () => {
      clearTimeout(soon);
      clearTimeout(later);
    };
  }, [fit, viewport, height, page]);

  // Fitted: the component's own height, never under a floor that keeps the frame's state readable, never over the room.
  const whole = page * scale;
  const shownHeight = fit
    ? content && ready && !problem
      ? Math.min(whole, Math.max(FIT_FLOOR, Math.ceil(content * scale)))
      : Math.min(whole, FIT_WAIT)
    : whole;
  return (
    <div
      className={`${prefix}-frame`}
      style={{ height: shownHeight }}
      data-fit={fit ? (content && ready ? 'fitted' : 'measuring') : undefined}
      onClick={onClick}
      {...(fit && {
        onMouseEnter: () => setTrying(true),
        onMouseLeave: () => setTrying(false),
        onFocus: () => setTrying(true),
        onBlur: () => setTrying(false)
      })}
    >
      {shown && (
        <iframe
          aria-hidden={interactive ? undefined : 'true'}
          key={shown.session}
          ref={el}
          name={shown.session}
          title={title}
          src={shown.src}
          tabIndex={interactive ? undefined : -1}
          sandbox={forms ? 'allow-scripts allow-same-origin allow-forms' : 'allow-scripts allow-same-origin'}
          style={{ width: viewport, height: page, transform: `scale(${scale})`, colorScheme: scheme }}
        />
      )}
      {problem ? (
        <p className={`${prefix}-state`} role="alert">
          <TriangleAlert aria-hidden="true" /> {problem}
        </p>
      ) : (
        (!shown || !ready) && (
          <p className={`${prefix}-state`}>
            <Spinner decorative /> Preparing…
          </p>
        )
      )}
    </div>
  );
}
