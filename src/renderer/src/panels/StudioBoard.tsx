/**
 * Component Studio's board (#3465): the options of one variant axis side by side, each in a live frame of its own at
 * the editor's width (Desktop, Tablet or Phone) and with the content the studio shows, over the canvas while it is
 * open. Choosing a frame returns to editing that option on the canvas. Each frame prepares an isolated preview of its
 * own (@shared/component-preview), prepared again once a run of edits pauses, and lets go of its files as a newer one
 * replaces it, as the board closes or the component changes: they live in the editor's dev cache only, never in the
 * site.
 *
 * Frames are laid out to be read, not only told apart: fitted ("Fit all"), as many to a row as stay at least MIN_SCALE
 * of the editor's width (a desktop component stacks one under another at a laptop's canvas, phones sit three abreast),
 * each only as tall as the component, and the board scrolls down past what fits. The board's own zoom bar (#4534),
 * floating over its foot, draws every frame at a scale the author sets instead, without changing the canvas's zoom. The
 * option the canvas shows carries a ring and the words "On canvas"; the header keeps its close button at the end of its
 * first line, whatever the room.
 *
 * With two variants or more, the board compares one in rows or two in a grid (#4534): one variant's options down the
 * side, another's across, a frame for each pair, bounded (STUDIO_GRID_MAX) with what it leaves out counted. The header's
 * Backdrop shows every frame on the site's own surface, plain light or dark, or a checkerboard, in place of the page's
 * surroundings the studio shows (boardSurround).
 *
 * The frames are measuring frames (MEASURING_SESSION_PREFIX): they never speak for the canvas, so none of them is
 * taken for the page the preview's server waits on, and the canvas's own frame stays loaded under the board.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus, X } from 'lucide-react';
import type { ComponentDefinition } from '@shared/types';
import type { PaletteScheme } from '@shared/color-scheme';
import { axesOf } from '@shared/variants';
import { getState, setState, useStore } from '../store';
import { Segmented } from '../components/ui';
import { setStudioView } from '../lib/actions';
import {
  studioBoard,
  studioBoardChoice,
  studioSurround,
  takenSurround,
  type StudioBoardFrame,
  type StudioBoardSurface,
  type StudioScheme
} from '@shared/studio';
import { IsolatedFrame } from '../components/IsolatedFrame';
import { Tooltip } from '../components/Tooltip';
import './StudioBoard.css';
import { useEditorDirection } from '../lib/i18n';
import { boardZoomStep, holdBoardZoom, type BoardZoom } from '../lib/board-zoom';

/** The narrowest a frame is drawn on screen. */
const MIN_CARD = 180;
/** The smallest scale a frame is drawn at, so its words stay readable: fewer frames to a row rather than smaller ones. */
const MIN_SCALE = 0.3;
/** The room between frames, and round them. */
const GAP = 16;
/** An option's name over its frame, and the room under it. */
const LABEL = 30;
/** The room a grid's row names take, at the start of each row. */
const ROW_HEAD = 112;
/** The room kept free under the last frames for the zoom bar floating over the board's foot. */
const BAR_ROOM = 52;
/** The backdrops the board offers (StudioView.boardSurface), by name, after "studio": what the canvas shows (unset). */
const SURFACES: ReadonlyArray<[StudioBoardSurface, string]> = [
  ['site', 'Site default'],
  ['light', 'Light'],
  ['dark', 'Dark'],
  ['checker', 'Checkerboard']
];

/** The axes a board can show: those with more than one option to compare. */
export const boardAxes = (def: Pick<ComponentDefinition, 'variantAxes'>) =>
  axesOf(def).filter(([, a]) => Object.keys(a.options).length > 1);

/** Open the board on `axis` of the component in the studio. */
export function openStudioBoard(axis: string) {
  setStudioView({ board: axis, boardPage: undefined });
}

/**
 * Compare `axis` down the board's side. In a grid (its axis across `across`), the variant across gives way to the one
 * the side showed when it is the one chosen, so the grid keeps two variants; in rows, no axis across is kept, so none
 * left from an earlier grid turns the board into one later.
 */
function setBoardRows(down: string, axis: string, across: string | undefined) {
  setStudioView({ board: axis, boardPage: undefined, boardAcross: across === undefined ? undefined : across === axis ? down : across });
}

/** A frame's key: its options on each axis, whichever is down the side, so swapping a grid's axes keeps its previews. */
const frameKey = (axis: string, f: StudioBoardFrame, across?: string) =>
  JSON.stringify(
    [[axis, f.option], ...(across === undefined ? [] : [[across, f.across]])].sort(([a], [b]) => (String(a) < String(b) ? -1 : 1))
  );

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
export function chooseBoardFrame(definitionId: string, axis: string, option: string, across?: { axis: string; option: string }) {
  const s = getState();
  const view = s.definitionMode?.definitionId === definitionId ? s.definitionMode.studio : undefined;
  if (!view) return;
  const look = s.variantStyle;
  const chosen = look && (look.axis === axis ? option : look.axis === across?.axis ? across.option : null);
  if (look?.definitionId === definitionId && chosen !== null && look.variant !== chosen) setState({ variantStyle: null });
  setStudioView(studioBoardChoice(view, axis, option, across));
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
  // The board's own zoom, Fit as it opens: the canvas's stays as the author left it, and the zoom keys are the board's
  // while it shows (lib/board-zoom), stepping from the scale it draws at now.
  const [zoom, setZoom] = useState<BoardZoom>('fit');
  const drawn = useRef(1);
  useEffect(
    () =>
      holdBoardZoom('studio', (command) => {
        if (command === 'zoom-fit') return setZoom('fit');
        if (command === 'zoom-100') return setZoom(1);
        const next = boardZoomStep(drawn.current, command === 'zoom-in' ? 1 : -1);
        if (next !== null) setZoom(next);
      }),
    []
  );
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
  // Focus on something of the board's that goes (a grid's frame as an Undo leaves one variant, the pager's last run)
  // stays on the board rather than falling to the page, where a key like Delete would act on the layer it covers.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const lost = (e: FocusEvent) => {
      if (e.relatedTarget) return;
      const from = e.target;
      requestAnimationFrame(() => {
        const at = document.activeElement;
        if (el.isConnected && from instanceof Node && !from.isConnected && (at === document.body || at === null))
          el.focus({ preventScroll: true });
      });
    };
    el.addEventListener('focusout', lost);
    return () => el.removeEventListener('focusout', lost);
  }, [shown]);
  if (!view || !board) return null;
  const n = board.frames.length;
  const grid = board.grid;
  const inner = Math.max(MIN_CARD, size.w - GAP * 2);
  // Fitted ("Fit all"): in rows, as many frames to a row as stay readable, all one width, the row's split evenly; in a
  // grid, every column across the board's width, after the rows' names, but never below that same readable width
  // (#5237): a grid wider than the board scrolls sideways under its sticky names instead. Never wider than the editor's
  // width drawn at full size. At a zoom the author set (100% to read the small print), every frame is drawn at that zoom, and the
  // frames scroll as one, both ways, so the same part of each option stays side by side.
  const least = Math.max(MIN_CARD, Math.round(viewport * MIN_SCALE));
  const fitColumns = grid ? grid.columns.length : Math.max(1, Math.min(n, Math.floor((inner + GAP) / (least + GAP))));
  const across = grid ? inner - ROW_HEAD - GAP : inner;
  const fitCard = Math.min(
    viewport,
    Math.max(
      grid ? Math.max(MIN_CARD, Math.ceil(viewport * MIN_SCALE)) : MIN_CARD,
      Math.floor((across - GAP * (fitColumns - 1)) / fitColumns)
    )
  );
  const fitScale = Math.min(1, fitCard / viewport);
  const card = zoom === 'fit' ? fitCard : Math.round(viewport * zoom);
  const columns = grid || zoom === 'fit' ? fitColumns : Math.max(1, Math.min(n, Math.floor((inner + GAP) / (card + GAP))));
  const scale = zoom === 'fit' ? fitScale : zoom;
  const percent = Math.round(scale * 100);

  const zoomIn = boardZoomStep(scale, 1);
  const zoomOut = boardZoomStep(scale, -1);
  // Each frame is drawn at the editor's width, a page as tall as the board's room holds at Fit, and shows only as much
  // as the component fills (IsolatedFrame's fit), so a short component is not lost at the top of an empty page. Zoomed
  // in, the page stays that tall: a card then runs past the board's height, and the board scrolls down through it, so
  // nothing Fit showed is cut off at a closer look.
  const frameH = Math.max(160, size.h - GAP * 2 - LABEL - BAR_ROOM) / Math.min(scale, fitScale);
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
  // The backdrop the select shows: the one chosen on the board, else what the studio shows (a page's surroundings,
  // named after their page, while the canvas shows them; the site's own surface otherwise).
  const pageSurround = takenSurround(view);
  const studioShowsPage = !!studioSurround(view, palette);
  const surface = view.boardSurface ?? 'studio';
  const choose = (f: StudioBoardFrame) => {
    chosenAxis.current = board.axis;
    chooseBoardFrame(def.id, board.axis, f.option, grid && f.across !== undefined ? { axis: grid.axis, option: f.across } : undefined);
  };
  const frame = (f: StudioBoardFrame) => (
    <li
      key={frameKey(board.axis, f, grid?.axis)}
      className={`studio-board-card${f.current ? ' current' : ''}`}
      data-studio-board-option={f.option}
      data-studio-board-across={f.across}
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
        onChoose={() => choose(f)}
      />
    </li>
  );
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
        {/* The heading and the board's settings, wrapping as one: the heading keeps its title and pickers on one line
            while the room allows, the layout and backdrop moving under them before it breaks (#5237). */}
        <div className="studio-board-controls">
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
                  {grid ? 'Down' : 'Variant'}
                </label>
                <select
                  id={`${uid}-axis`}
                  className="select sm"
                  data-studio-board-axis
                  value={board.axis}
                  onChange={(e) => setBoardRows(board.axis, e.target.value, grid?.axis)}
                >
                  {axes.map(([axis, a]) => (
                    <option key={axis} value={axis}>
                      {a.label || axis}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {grid && (
              <div className="studio-pick studio-board-axis">
                <label htmlFor={`${uid}-across`} onMouseDown={(e) => openPickerFromLabel(e, `${uid}-across`)}>
                  Across
                </label>
                <select
                  id={`${uid}-across`}
                  className="select sm"
                  data-studio-board-across-axis
                  value={grid.axis}
                  onChange={(e) => setStudioView({ boardAcross: e.target.value })}
                >
                  {axes
                    .filter(([axis]) => axis !== board.axis)
                    .map(([axis, a]) => (
                      <option key={axis} value={axis}>
                        {a.label || axis}
                      </option>
                    ))}
                </select>
              </div>
            )}
            {/* A grid holds a bounded number of each variant's options, those the canvas shows always among them. */}
            {grid && board.hidden > 0 && (
              <span className="studio-board-count" data-testid="studio-board-grid-hidden" aria-live="polite">
                {n} of {board.total} combinations, {board.hidden} not shown
              </span>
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
          {/* One variant in rows, or two in a grid, with two or more to compare. */}
          {axes.length > 1 && (
            <Segmented
              label="Layout"
              value={grid ? 'grid' : 'rows'}
              options={[
                { value: 'rows', label: 'Rows', tip: 'One variant’s options side by side' },
                { value: 'grid', label: 'Grid', tip: 'Two variants, a frame for each pair of their options' }
              ]}
              onChange={(v) => setStudioView({ boardAcross: v === 'grid' ? axes.find(([axis]) => axis !== board.axis)?.[0] : undefined })}
            />
          )}
          {/* What every frame is shown on: what the studio shows, or a backdrop of the board's own. */}
          <div className="studio-pick studio-board-surface">
            <label htmlFor={`${uid}-surface`} onMouseDown={(e) => openPickerFromLabel(e, `${uid}-surface`)}>
              Backdrop
            </label>
            <select
              id={`${uid}-surface`}
              className="select sm"
              data-studio-board-surface
              value={surface}
              onChange={(e) =>
                setStudioView({ boardSurface: e.target.value === 'studio' ? undefined : (e.target.value as StudioBoardSurface) })
              }
            >
              <option value="studio">{pageSurround && studioShowsPage ? `As on ${pageSurround.label}` : 'Same as the canvas'}</option>
              {SURFACES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>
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
      <BoardDrawn columns={columns} grid={!!grid} scale={scale} row={rowRef} drawn={drawn} />
      <ul
        className={`studio-board-row${grid ? ' studio-board-grid' : ''}`}
        ref={rowRef}
        data-zoomed={zoom === 'fit' ? undefined : ''}
        style={{
          gap: GAP,
          scrollPaddingBottom: BAR_ROOM,
          // A grid's sticky names cover the top and the start of the list: a frame focused under them scrolls clear.
          ...(grid ? { scrollPaddingTop: LABEL + GAP + 8, scrollPaddingLeft: ROW_HEAD + GAP * 2 } : {}),
          padding: `${GAP}px ${GAP}px ${GAP + BAR_ROOM}px`,
          gridTemplateColumns: grid ? `${ROW_HEAD}px repeat(${columns}, ${card}px)` : `repeat(${columns}, ${card}px)`
        }}
      >
        {grid ? (
          <>
            {/* The variant across names its options over the columns, the one down the side each row's, both staying in
                view as the grid scrolls (#5237): for the eye, so a frame's own button shows only whether the canvas
                shows it, and names both for the keyboard and screen readers. */}
            <li className="studio-board-corner" aria-hidden="true">
              {board.label} by {grid.label}
            </li>
            {grid.columns.map((c) => (
              <li key={`head:${c.option}`} className={`studio-board-colhead${c.current ? ' current' : ''}`} aria-hidden="true">
                <span className="studio-board-name">{c.label}</span>
              </li>
            ))}
            {/* One flat list, so a frame keeps its preview when swapping the variants moves it to another row. */}
            {grid.rows.flatMap((r, i) => [
              <li key={`row:${r.option}`} className={`studio-board-rowhead${r.current ? ' current' : ''}`} aria-hidden="true">
                <span className="studio-board-name">{r.label}</span>
              </li>,
              ...board.frames.slice(i * grid.columns.length, (i + 1) * grid.columns.length).map(frame)
            ])}
          </>
        ) : (
          board.frames.map(frame)
        )}
      </ul>
      {/* The board's zoom, floating over its foot: a step out, the scale (back to 100% from anywhere), a step in, and
          every frame fitted to the board. */}
      <div className="studio-board-zoom" role="toolbar" aria-label="Board zoom" dir={editorDir}>
        <Tooltip label="Zoom out">
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Zoom out"
            aria-disabled={zoomOut === null || undefined}
            onClick={() => zoomOut !== null && setZoom(zoomOut)}
          >
            <Minus aria-hidden="true" />
          </button>
        </Tooltip>
        <Tooltip label="Reset to 100%">
          <button
            type="button"
            className="studio-board-zoom-level"
            aria-label={`${percent}%, reset to 100%`}
            data-studio-board-zoom-level
            onClick={() => setZoom(1)}
          >
            {percent}%
          </button>
        </Tooltip>
        <Tooltip label="Zoom in">
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Zoom in"
            aria-disabled={zoomIn === null || undefined}
            onClick={() => zoomIn !== null && setZoom(zoomIn)}
          >
            <Plus aria-hidden="true" />
          </button>
        </Tooltip>
        <button
          type="button"
          className="btn btn-sm btn-ghost studio-board-zoom-fit"
          aria-pressed={zoom === 'fit'}
          data-studio-board-fit
          onClick={() => setZoom('fit')}
        >
          Fit all
        </button>
      </div>
    </div>
  );
}

/**
 * What the board drew, once it is on screen: the scale the zoom keys step from, and, when a step of the zoom changes
 * how many columns the frames take, those frames laid out again at once. Their cards cannot grow with them then, so the
 * scale is not animated either, and no frame is cut off on the way (`data-reflow`, held until the frame after).
 */
function BoardDrawn({
  columns,
  grid,
  scale,
  row,
  drawn
}: {
  columns: number;
  /** A grid adds its rows' names before the columns: switching to or from one lays the frames out again too. */
  grid: boolean;
  scale: number;
  row: React.RefObject<HTMLUListElement | null>;
  drawn: React.RefObject<number>;
}) {
  const was = useRef('');
  useLayoutEffect(() => {
    drawn.current = scale;
  }, [drawn, scale]);
  useLayoutEffect(() => {
    const el = row.current;
    const before = was.current;
    const now = `${grid ? 'grid' : 'rows'}:${columns}`;
    was.current = now;
    if (!el || !before || before === now) return;
    el.setAttribute('data-reflow', '');
    let next = 0;
    const first = requestAnimationFrame(() => (next = requestAnimationFrame(() => el.removeAttribute('data-reflow'))));
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(next);
      el.removeAttribute('data-reflow');
    };
  }, [row, columns, grid]);
  return null;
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
  // In a grid, both options: the row's and the column's. Its names beside and over it show them, so its button shows
  // neither again (#5237), only whether the canvas shows it; the button's name says both.
  const named = frame.acrossLabel ? `${frame.label}, ${frame.acrossLabel}` : frame.label;
  const inGrid = frame.across !== undefined;
  return (
    <>
      <button
        type="button"
        className="studio-board-choose"
        onClick={onChoose}
        // Sticky past the rows' names, the button stays in view while its card is panned off: at Fit, keyboard focus
        // brings the card, and its ring, clear of the names (the list's scroll padding). Not a press of the pointer,
        // which would move the button from under its click, nor at a set zoom, where the ring is on the button itself.
        onFocus={
          inGrid
            ? (e) => {
                const button = e.currentTarget;
                if (button.matches(':focus-visible') && !button.closest('[data-zoomed]'))
                  button.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              }
            : undefined
        }
        aria-label={frame.current ? `${named}, on the canvas now` : `Show ${named} on the canvas`}
      >
        {!inGrid && <span className="studio-board-label">{named}</span>}
        {frame.current && <span className="badge studio-board-badge">On canvas</span>}
      </button>
      {/* The frame chooses too, for the pointer; the button above is the way for the keyboard and screen readers. */}
      <IsolatedFrame
        spec={frame.spec}
        title={`${name}, ${named}`}
        what="This option"
        url={url}
        revision={revision}
        viewport={viewport}
        scale={scale}
        height={height}
        scheme={scheme}
        grow
        prefix="studio-board"
        onClick={onChoose}
        forms
        fit
      />
    </>
  );
}
