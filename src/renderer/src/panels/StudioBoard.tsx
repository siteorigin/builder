/**
 * Component Studio's board (#3465): every option of one variant axis side by side, each in a live frame of its own at
 * the editor's width (Desktop, Tablet or Phone) and with the content the studio shows, over the canvas while it is
 * open. Choosing a frame returns to editing that option on the canvas. Each frame prepares an isolated preview of its
 * own (@shared/component-preview), prepared again once a run of edits pauses, and lets go of its files as a newer one
 * replaces it, as the board closes or the component changes: they live in the editor's dev cache only, never in the
 * site.
 *
 * The frames are measuring frames (MEASURING_SESSION_PREFIX): they never speak for the canvas, so none of them is
 * taken for the page the preview's server waits on, and the canvas's own frame stays loaded under the board.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { TriangleAlert, X } from 'lucide-react';
import type { ComponentDefinition } from '@shared/types';
import type { ComponentPreviewSpec } from '@shared/component-preview';
import type { PaletteScheme } from '@shared/color-scheme';
import { axesOf } from '@shared/variants';
import { api, getState, setState, useStore } from '../store';
import { setStudioView } from '../lib/actions';
import { acceptMessage, newSessionId, postToFrame, viewAfter, type FrameView } from '../lib/bridge';
import { MEASURING_SESSION_PREFIX } from '../lib/measuring-frame';
import { STUDIO_SETTLE_MS, StudioLoads, studioBoard, studioBoardChoice, type StudioBoardFrame } from '../lib/studio';
import { Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import './StudioBoard.css';

/** How long a frame's preview gets to be prepared before its card says it could not be. */
const PREPARE_MS = 15_000;
/** The narrowest a frame is drawn on screen: past that, the row scrolls sideways rather than shrinking it further. */
const MIN_CARD = 220;
/** The room between frames, and round the row. */
const GAP = 16;

/** The axes a board can show: those with more than one option to compare. */
export const boardAxes = (def: Pick<ComponentDefinition, 'variantAxes'>) => axesOf(def).filter(([, a]) => Object.keys(a.options).length > 1);

/** Open the board on `axis` of the component in the studio. */
export function openStudioBoard(axis: string) {
  setStudioView({ board: axis });
}

/**
 * Show `option` on `axis` in the studio and close the board. A look being styled on that axis gives way to it, as
 * choosing it in the Variants select does, so the canvas shows the option chosen.
 */
export function chooseBoardFrame(definitionId: string, axis: string, option: string) {
  const s = getState();
  const view = s.definitionMode?.definitionId === definitionId ? s.definitionMode.studio : undefined;
  if (!view) return;
  const look = s.variantStyle;
  if (look?.definitionId === definitionId && look.axis === axis && look.variant !== option) setState({ variantStyle: null });
  setStudioView(studioBoardChoice(view, axis, option));
}

export function StudioBoard({ def, url, viewport, scheme, bottom = 0 }: { def: ComponentDefinition; url: string | null; viewport: number; scheme?: PaletteScheme; bottom?: number }) {
  const uid = useId();
  const view = useStore((s) => (s.definitionMode?.definitionId === def.id ? s.definitionMode.studio : undefined));
  const styled = useStore((s) => s.variantStyle);
  const project = useStore((s) => s.snapshot?.state);
  const revision = useStore((s) => s.snapshot?.revision);
  // A placement's content is read from the project as it is now; with none chosen, the project does not change a frame's request.
  const placementState = view?.placement ? project : undefined;
  const board = useMemo(() => (view ? studioBoard(def, view, styled, placementState) : null), [def, view, styled, placementState]);
  const axes = boardAxes(def);
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The board takes focus as it opens, so the keyboard is on its frames rather than the canvas under it. As it closes
  // with focus in it, focus goes back to the way it was opened (the axis's select once a frame is chosen).
  useEffect(() => {
    const el = ref.current;
    el?.focus({ preventScroll: true });
    return () => {
      const at = document.activeElement;
      if (!el || !(at === document.body || at === null || el.contains(at))) return;
      requestAnimationFrame(() => {
        const s = getState().definitionMode?.studio;
        const chosen = s && !s.board ? chosenAxis.current : null;
        const back = (chosen && document.querySelector<HTMLElement>(`.studio-controls [data-studio-axis="${CSS.escape(chosen)}"]`)) || document.querySelector<HTMLElement>('.studio-controls [data-studio-board-open]') || document.querySelector<HTMLElement>('.mode-band-done');
        if (document.activeElement === document.body || document.activeElement === null) back?.focus();
      });
    };
  }, []);
  /** The axis of the frame chosen, if the board closes for that. */
  const chosenAxis = useRef<string | null>(null);
  if (!view || !board) return null;
  const n = board.frames.length;
  // Frames share one width: the row's, split evenly, never under MIN_CARD (the row then scrolls).
  const card = Math.max(MIN_CARD, Math.floor((size.w - GAP * (n + 1)) / Math.max(1, n)));
  const scale = Math.min(1, card / viewport);
  // Each frame drawn at the editor's width and scaled to the card: on screen, as tall as it is wide, or as the board
  // leaves under its heading when that is less.
  const frameH = Math.max(120, Math.min(card, size.h - 120)) / scale;
  const close = () => setStudioView({ board: undefined });
  const headingId = `${uid}-heading`;
  return (
    <div className="studio-board" ref={ref} tabIndex={-1} role="region" aria-labelledby={headingId} data-testid="studio-board" style={bottom ? { bottom } : undefined}>
      <div className="studio-board-head">
        <h2 id={headingId} className="studio-board-title">
          Every {board.label} option of {def.name}
        </h2>
        {axes.length > 1 && (
          <label className="studio-board-axis">
            <span>Variant</span>
            <select className="select sm" data-studio-board-axis value={board.axis} onChange={(e) => openStudioBoard(e.target.value)}>
              {axes.map(([axis, a]) => (
                <option key={axis} value={axis}>
                  {a.label || axis}
                </option>
              ))}
            </select>
          </label>
        )}
        <span className="studio-board-note">
          {viewport} px wide, with the same content. Choose one to edit it.
          {board.hidden > 0 && <strong data-testid="studio-board-hidden"> {board.hidden === 1 ? '1 more option is not shown.' : `${board.hidden} more options are not shown.`}</strong>}
        </span>
        <Tooltip label="Back to one option" state="Esc also closes the board">
          <button type="button" className="icon-btn" aria-label="Close the board" aria-keyshortcuts="Escape" onClick={close}>
            <X aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      <ul className="studio-board-row" style={{ gap: GAP, padding: GAP }}>
        {board.frames.map((f) => (
          <li key={`${board.axis}:${f.option}`} className={`studio-board-card${f.current ? ' current' : ''}`} style={{ width: card }} data-studio-board-option={f.option}>
            <BoardFrame frame={f} name={def.name} url={url} revision={revision} viewport={viewport} scale={scale} height={frameH} scheme={scheme} onChoose={() => ((chosenAxis.current = board.axis), chooseBoardFrame(def.id, board.axis, f.option))} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * One option's frame: a preview prepared for its request on the server running now, prepared again (once a quick run
 * of edits pauses) whenever the request or the project changes, each in a new frame of its own; every preview but the
 * one shown is let go of, and that one too as the frame goes.
 */
function BoardFrame({ frame, name, url, revision, viewport, scale, height, scheme, onChoose }: {
  frame: StudioBoardFrame;
  name: string;
  url: string | null;
  revision: number | undefined;
  viewport: number;
  scale: number;
  height: number;
  scheme?: PaletteScheme;
  onChoose: () => void;
}) {
  const loads = useMemo(() => new StudioLoads((key) => void api.project.releaseComponentPreview(key).catch(() => undefined)), []);
  useEffect(() => () => loads.end(), [loads]);
  const [shown, setShown] = useState<{ src: string; session: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const specKey = JSON.stringify(frame.spec);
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
    const spec = JSON.parse(specKey) as ComponentPreviewSpec;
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
        setProblem('This option took too long to prepare.');
      }, PREPARE_MS);
      void api.project
        .prepareComponentPreview(spec)
        .then((r) => {
          clearTimeout(timeout);
          if (r?.ok === true) {
            // Prepared after a later request, after the card gave up on it, or after the frame went: let go of at once.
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
          setProblem(r && r.ok === false ? r.message : 'This option could not be prepared.');
        })
        .catch((e: unknown) => {
          clearTimeout(timeout);
          if (settled || !loads.latest(request)) return;
          settled = true;
          setProblem(`This option could not be prepared: ${e instanceof Error ? e.message : String(e)}`);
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
    // A preview whose page never says it is ready (its script failed before the bridge started) says so, never spins on.
    const deadline = setTimeout(() => setProblem((was) => was ?? 'This option did not load.'), PREPARE_MS);
    const onMsg = (e: MessageEvent) => {
      const m = acceptMessage(e, el.current, origin, session, view);
      if (!m) return;
      view = viewAfter(m, view);
      if (m.type !== 'ready') return;
      // Shown as visitors see it, with nothing of the editor's on it.
      postToFrame(el.current, origin, session, 'mode', { mode: 'preview' }, view);
      const p = m.payload as { preview?: { mounted?: unknown; error?: unknown } };
      if (p.preview && p.preview.mounted === false) setProblem(typeof p.preview.error === 'string' ? `This option could not be shown: ${p.preview.error}` : 'This option could not be shown.');
      clearTimeout(deadline);
      setReady(true);
    };
    window.addEventListener('message', onMsg);
    const off = api.on('preview:load-failed', (f) => f && f.frame === session && setProblem('This option did not load.'));
    return () => {
      clearTimeout(deadline);
      window.removeEventListener('message', onMsg);
      off();
    };
  }, [session, origin]);

  return (
    <>
      <button type="button" className="studio-board-choose" onClick={onChoose} aria-label={`Edit ${frame.label}${frame.current ? ', shown now' : ''}`}>
        <span className="studio-board-label">{frame.label}</span>
        {frame.current && <span className="studio-board-badge">Shown</span>}
      </button>
      {/* The frame chooses too, for the pointer; the button above is the way for the keyboard and screen readers. */}
      <div className="studio-board-frame" style={{ height: height * scale }} onClick={onChoose}>
        {shown && (
          <iframe
            aria-hidden="true"
            key={shown.session}
            ref={el}
            name={shown.session}
            title={`${name}, ${frame.label}`}
            src={shown.src}
            tabIndex={-1}
            sandbox="allow-scripts allow-same-origin allow-forms"
            style={{ width: viewport, height, transform: `scale(${scale})`, colorScheme: scheme }}
          />
        )}
        {problem ? (
          <p className="studio-board-state" role="alert">
            <TriangleAlert aria-hidden="true" /> {problem}
          </p>
        ) : (
          (!shown || !ready) && (
            <p className="studio-board-state">
              <Spinner decorative /> Preparing…
            </p>
          )
        )}
      </div>
    </>
  );
}
