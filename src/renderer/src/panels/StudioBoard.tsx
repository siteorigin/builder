/**
 * Component Studio's board (#3465): the options of one variant axis side by side, each in a live frame of its own at
 * the editor's width (Desktop, Tablet or Phone) and with the content the studio shows, over the canvas while it is
 * open. Choosing a frame returns to editing that option on the canvas. Each frame prepares an isolated preview of its
 * own (@shared/component-preview), prepared again once a run of edits pauses, and lets go of its files as a newer one
 * replaces it, as the board closes or the component changes: they live in the editor's dev cache only, never in the
 * site.
 *
 * Frames are laid out to be read, not only told apart: as many to a row as stay at least MIN_SCALE of the editor's
 * width (a desktop component stacks one under another at a laptop's canvas, phones sit three abreast), each only as tall
 * as the component, and the board scrolls down past what fits. The option the canvas shows carries a ring and the
 * words "On canvas"; the header keeps its close button at the end of its first line, whatever the room.
 *
 * The frames are measuring frames (MEASURING_SESSION_PREFIX): they never speak for the canvas, so none of them is
 * taken for the page the preview's server waits on, and the canvas's own frame stays loaded under the board.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { ComponentDefinition } from '@shared/types';
import type { PaletteScheme } from '@shared/color-scheme';
import { axesOf } from '@shared/variants';
import { getState, setState, setZoom, useStore } from '../store';
import { Segmented } from '../components/ui';
import { setStudioView } from '../lib/actions';
import { studioBoard, studioBoardChoice, type StudioBoardFrame, type StudioScheme } from '@shared/studio';
import { IsolatedFrame } from '../components/IsolatedFrame';
import { Tooltip } from '../components/Tooltip';
import './StudioBoard.css';
import { useEditorDirection } from '../lib/i18n';

/** The narrowest a frame is drawn on screen. */
const MIN_CARD = 180;
/** The smallest scale a frame is drawn at, so its words stay readable: fewer frames to a row rather than smaller ones. */
const MIN_SCALE = 0.3;
/** The room between frames, and round them. */
const GAP = 16;
/** An option's name over its frame, and the room under it. */
const LABEL = 30;

/** The axes a board can show: those with more than one option to compare. */
export const boardAxes = (def: Pick<ComponentDefinition, 'variantAxes'>) =>
  axesOf(def).filter(([, a]) => Object.keys(a.options).length > 1);

/** Open the board on `axis` of the component in the studio. */
export function openStudioBoard(axis: string) {
  setStudioView({ board: axis, boardPage: undefined });
}

/**
 * A select's name inside its control opens the list, as a click on its value does (the preview row's choices and the
 * board's Variant picker): focus goes to the select, and its list opens where the browser allows it.
 */
export function openPickerFromLabel(e: React.MouseEvent, id: string) {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLSelectElement) || el.disabled) return;
  e.preventDefault();
  el.focus();
  try {
    el.showPicker();
  } catch {
    // A list that cannot open from here (no user activation) is still focused, for the keyboard.
  }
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
  const zoom = useStore((s) => s.zoom);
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
  /** The frames' scrolling list: its room inside a scrollbar, whose gutter is kept (StudioBoard.css), so a scrollbar
   * coming and going never changes the frames' width. */
  const rowRef = useRef<HTMLUListElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const shown = !!board;
  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shown]);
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
  const inner = Math.max(MIN_CARD, size.w - GAP * 2);
  // Fitted (the toolbar's zoom at Fit): as many frames to a row as stay readable, all one width, the row's split
  // evenly, never wider than the editor's width drawn at full size. At a zoom the author set (100% to read the small
  // print), every frame is drawn at that zoom, as the canvas is, and the frames scroll as one, both ways, so the same
  // part of each option stays side by side.
  const least = Math.max(MIN_CARD, Math.round(viewport * MIN_SCALE));
  const fitColumns = Math.max(1, Math.min(n, Math.floor((inner + GAP) / (least + GAP))));
  const fitCard = Math.min(viewport, Math.max(MIN_CARD, Math.floor((inner - GAP * (fitColumns - 1)) / fitColumns)));
  const fitScale = Math.min(1, fitCard / viewport);
  const card = zoom === 'fit' ? fitCard : Math.round(viewport * zoom);
  const columns = zoom === 'fit' ? fitColumns : Math.max(1, Math.min(n, Math.floor((inner + GAP) / (card + GAP))));
  const scale = zoom === 'fit' ? fitScale : zoom;
  // Each frame is drawn at the editor's width, a page as tall as the board's room holds at Fit, and shows only as much
  // as the component fills (IsolatedFrame's fit), so a short component is not lost at the top of an empty page. Zoomed
  // in, the page stays that tall: a card then runs past the board's height, and the board scrolls down through it, so
  // nothing Fit showed is cut off at a closer look.
  const frameH = Math.max(160, size.h - GAP * 2 - LABEL) / Math.min(scale, fitScale);
  const close = () => setStudioView({ board: undefined });
  // Another run of options: the list back at its first row (where it was panned sideways stays), and focus, when the
  // arrow pressed is now at its end and unavailable, on the other one.
  const turnPage = (page: number) => {
    setStudioView({ boardPage: page });
    requestAnimationFrame(() => {
      rowRef.current?.scrollTo({ top: 0 });
      const at = document.activeElement;
      if (at instanceof HTMLButtonElement && at.disabled)
        at.closest('.studio-board-pager')?.querySelector<HTMLButtonElement>('[data-board-page]:not(:disabled)')?.focus();
      else if (!at || at === document.body)
        ref.current?.querySelector<HTMLButtonElement>('.studio-board-pager [data-board-page]:not(:disabled)')?.focus();
    });
  };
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
        <div className="studio-board-heading">
          {/* With several variants the picker beside the heading names the one compared; with one, the heading does. */}
          <h2 id={headingId} className="studio-board-title">
            {axes.length > 1 ? (
              <>
                Compare options
                <span className="sr-only">
                  {' '}
                  of {board.label}, on {def.name}
                </span>
              </>
            ) : (
              <>
                Compare {board.label} options<span className="sr-only"> of {def.name}</span>
              </>
            )}
          </h2>
          {axes.length > 1 && (
            <div className="studio-pick studio-board-axis">
              <label htmlFor={`${uid}-axis`} onMouseDown={(e) => openPickerFromLabel(e, `${uid}-axis`)}>
                Variant
              </label>
              <select
                id={`${uid}-axis`}
                className="select sm"
                data-studio-board-axis
                value={board.axis}
                onChange={(e) => openStudioBoard(e.target.value)}
              >
                {axes.map(([axis, a]) => (
                  <option key={axis} value={axis}>
                    {a.label || axis}
                  </option>
                ))}
              </select>
            </div>
          )}
          {/* More options than the board holds at once: a run at a time, the option on the canvas kept beside any run. */}
          {board.pages > 1 && (
            <div className="studio-board-pager" data-testid="studio-board-hidden">
              <span aria-live="polite">
                Options {board.from}–{board.to} of {board.total}
                {board.pinned && ', with the one on the canvas'}
              </span>
              <Tooltip label="Previous options">
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label="Previous options"
                  data-board-page="-1"
                  disabled={board.page === 0}
                  onClick={() => turnPage(board.page - 1)}
                >
                  <ChevronLeft aria-hidden="true" />
                </button>
              </Tooltip>
              <Tooltip label="Next options">
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label="Next options"
                  data-board-page="1"
                  disabled={board.page >= board.pages - 1}
                  onClick={() => turnPage(board.page + 1)}
                >
                  <ChevronRight aria-hidden="true" />
                </button>
              </Tooltip>
            </div>
          )}
        </div>
        {/* The editor's zoom, the canvas's too: fitted to the board, or full size to read the small print, where the
            frames scroll together. */}
        <Segmented
          label="Zoom"
          value={zoom === 'fit' ? 'fit' : String(Math.round(zoom * 100))}
          options={[
            { value: 'fit', label: 'Fit', tip: 'Every option fitted to the board' },
            ...(zoom !== 'fit' && zoom !== 1
              ? [{ value: String(Math.round(zoom * 100)), label: `${Math.round(zoom * 100)}%`, tip: 'The zoom set in the toolbar' }]
              : []),
            { value: '100', label: '100%', tip: 'Full size, to read the small print. The frames scroll together' }
          ]}
          onChange={(v) => setZoom(v === 'fit' ? 'fit' : Number(v) / 100)}
        />
        <Tooltip label="Back to one option" state="Esc also closes the board">
          <button type="button" className="icon-btn" aria-label="Close the board" aria-keyshortcuts="Escape" onClick={close}>
            <X aria-hidden="true" />
          </button>
        </Tooltip>
        {/* Its own line under them all, the board's full width. */}
        <p className="studio-board-note">
          {viewport} px wide at {Math.round(scale * 100)}%, with the same content. Choose one to show it on the canvas.
        </p>
      </div>
      <ul
        className="studio-board-row"
        ref={rowRef}
        data-zoomed={zoom === 'fit' ? undefined : ''}
        style={{ gap: GAP, padding: GAP, gridTemplateColumns: `repeat(${columns}, ${card}px)` }}
      >
        {board.frames.map((f) => (
          <li
            key={`${board.axis}:${f.option}`}
            className={`studio-board-card${f.current ? ' current' : ''}`}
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

/** One option's frame (IsolatedFrame), only as tall as the component, under the button that chooses it. */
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
        aria-label={frame.current ? `${frame.label}, on the canvas now` : `Show ${frame.label} on the canvas`}
      >
        <span className="studio-board-label">{frame.label}</span>
        {frame.current && <span className="badge studio-board-badge">On canvas</span>}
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
        fit
      />
    </>
  );
}
