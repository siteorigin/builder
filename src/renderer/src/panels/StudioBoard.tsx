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
import { X } from 'lucide-react';
import type { ComponentDefinition } from '@shared/types';
import type { PaletteScheme } from '@shared/color-scheme';
import { axesOf } from '@shared/variants';
import { getState, setState, useStore } from '../store';
import { setStudioView } from '../lib/actions';
import { studioBoard, studioBoardChoice, type StudioBoardFrame, type StudioScheme } from '@shared/studio';
import { IsolatedFrame } from '../components/IsolatedFrame';
import { Tooltip } from '../components/Tooltip';
import './StudioBoard.css';
import { useEditorDirection } from '../lib/i18n';

/** The narrowest a frame is drawn on screen: past that, the row scrolls sideways rather than shrinking it further. */
const MIN_CARD = 220;
/** The room between frames, and round the row. */
const GAP = 16;

/** The axes a board can show: those with more than one option to compare. */
export const boardAxes = (def: Pick<ComponentDefinition, 'variantAxes'>) =>
  axesOf(def).filter(([, a]) => Object.keys(a.options).length > 1);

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

export function StudioBoard({
  def,
  url,
  viewport,
  scheme,
  palette,
  bottom = 0
}: {
  def: ComponentDefinition;
  url: string | null;
  viewport: number;
  scheme?: PaletteScheme;
  /** The palette the frames show it in, which the surroundings taken from a page show only in (studioSurround). */
  palette?: StudioScheme;
  bottom?: number;
}) {
  const editorDir = useEditorDirection();
  const uid = useId();
  const view = useStore((s) => (s.definitionMode?.definitionId === def.id ? s.definitionMode.studio : undefined));
  const styled = useStore((s) => s.variantStyle);
  const project = useStore((s) => s.snapshot?.state);
  const revision = useStore((s) => s.snapshot?.revision);
  // A placement's content is read from the project as it is now; with none chosen, the project does not change a frame's request.
  const placementState = view?.placement ? project : undefined;
  const board = useMemo(
    () => (view ? studioBoard(def, view, styled, placementState, palette) : null),
    [def, view, styled, placementState, palette]
  );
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
        const back =
          (chosen && document.querySelector<HTMLElement>(`.studio-controls [data-studio-axis="${CSS.escape(chosen)}"]`)) ||
          document.querySelector<HTMLElement>('.studio-controls [data-studio-board-open]') ||
          document.querySelector<HTMLElement>('.mode-band-done');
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
    <div
      className="studio-board"
      ref={ref}
      tabIndex={-1}
      role="region"
      aria-labelledby={headingId}
      data-testid="studio-board"
      style={bottom ? { bottom } : undefined}
    >
      {/* The board's own bar is the editor's and reads its way; the frames below are the canvas's, left to right (#4564). */}
      <div className="studio-board-head" dir={editorDir}>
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
          {board.hidden > 0 && (
            <strong data-testid="studio-board-hidden">
              {' '}
              {board.hidden === 1 ? '1 more option is not shown.' : `${board.hidden} more options are not shown.`}
            </strong>
          )}
        </span>
        <Tooltip label="Back to one option" state="Esc also closes the board">
          <button type="button" className="icon-btn" aria-label="Close the board" aria-keyshortcuts="Escape" onClick={close}>
            <X aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      <ul className="studio-board-row" style={{ gap: GAP, padding: GAP }}>
        {board.frames.map((f) => (
          <li
            key={`${board.axis}:${f.option}`}
            className={`studio-board-card${f.current ? ' current' : ''}`}
            style={{ width: card }}
            data-studio-board-option={f.option}
          >
            <BoardFrame
              frame={f}
              name={def.name}
              url={url}
              revision={revision}
              viewport={viewport}
              scale={scale}
              height={frameH}
              scheme={scheme}
              onChoose={() => ((chosenAxis.current = board.axis), chooseBoardFrame(def.id, board.axis, f.option))}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One option's frame (IsolatedFrame), under the button that chooses it. */
function BoardFrame({
  frame,
  name,
  url,
  revision,
  viewport,
  scale,
  height,
  scheme,
  onChoose
}: {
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
  return (
    <>
      <button
        type="button"
        className="studio-board-choose"
        onClick={onChoose}
        aria-label={`Edit ${frame.label}${frame.current ? ', shown now' : ''}`}
      >
        <span className="studio-board-label">{frame.label}</span>
        {frame.current && <span className="studio-board-badge">Shown</span>}
      </button>
      {/* The frame chooses too, for the pointer; the button above is the way for the keyboard and screen readers. */}
      <IsolatedFrame
        spec={frame.spec}
        title={`${name}, ${frame.label}`}
        what="This option"
        url={url}
        revision={revision}
        viewport={viewport}
        scale={scale}
        height={height}
        scheme={scheme}
        prefix="studio-board"
        onClick={onChoose}
        forms
      />
    </>
  );
}
