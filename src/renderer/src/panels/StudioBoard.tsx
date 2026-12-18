/**
 * Component Studio's board (#3465): the options of one variant axis side by side, each in a live frame of its own at
 * the editor's width (Desktop, Tablet or Phone) and with the content the studio shows, over the canvas while it is
 * open. Choosing a frame returns to editing that option on the canvas. Each frame prepares an isolated preview of its
 * own (@shared/component-preview), prepared again once a run of edits pauses, and lets go of its files as a newer one
 * replaces it, as the board closes or the component changes: they live in the editor's dev cache only, never in the
 * site.
 *
 * Frames are laid out to be read, not only told apart (#5924). Each page is laid out at the editor's width, so its
 * breakpoints are the real ones, and framed round the component's own edges with a strip of the page either side (the
 * same band across every frame, so they keep one scale and their real differences in width): a 680 px feature is not
 * drawn small inside a 1280 px page of margin. "Whole page" shows the page's full width instead. Fitted ("Fit all"),
 * the frames take the arrangement that shows the most options whole in the board's room, then the largest scale, never
 * under MIN_SCALE (fewer to a row rather than smaller), each only as tall as the component; the board scrolls past
 * what does not fit. While the board shows, the side panels are put away (lib/preview-panels) so the designs get the
 * window. The board's own zoom bar (#4534),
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
import { getState, useStore } from '../store';
import { studioBoardCrop, studioBoardFit, type StudioBoardBox } from '../lib/studio-board-fit';
import { Segmented } from '../components/ui';
import { leaveStyledLook, setStudioView } from '../lib/actions';
import {
  studioBoard,
  studioBoardChoice,
  studioSurround,
  studioVariants,
  takenSurround,
  type StudioBoardFrame,
  type StudioBoardSurface,
  type StudioScheme
} from '@shared/studio';
import { IsolatedFrame } from '../components/IsolatedFrame';
import { Tooltip } from '../components/Tooltip';
import './StudioBoard.css';
import { useEditorDirection } from '../lib/i18n';
import { boardZoomStep, holdBoardZoom, wheelZoom, type BoardZoom } from '../lib/board-zoom';

type MeasuredBoxes = { at: number; of: Record<string, StudioBoardBox> };
/** What the board last measured of each component's frames, by the component's ID, for the board opened on it again. */
const measuredBoxes = new Map<string, MeasuredBoxes>();

/**
 * The narrowest a frame is drawn on screen: a Phone page at about 41%, so a grid of Phone frames shows two of its rows
 * whole in an ordinary window rather than one (#5924).
 */
const MIN_CARD = 160;
/** The smallest scale a frame is drawn at, so its words stay readable: fewer frames to a row rather than smaller ones. */
const MIN_SCALE = 0.3;
/** The room between frames, and round them. */
const GAP = 16;
/** An option's name over its frame, and the room under it (in rows; a grid's frames are named by its rows and columns). */
const LABEL = 30;
/**
 * The gap between a grid's rows: room over each frame for the On canvas badge, set outside the frame's ring, without a
 * line of its own for every frame (#5924).
 */
const GRID_ROW_GAP = 32;
/** A grid's column names, over its first row of frames, and the gap under them. */
const COLUMN_HEAD = 24 + GRID_ROW_GAP;
/** The room a grid's row names take, at the start of each row. */
const ROW_HEAD = 112;
/** The backdrops the board offers (StudioView.boardSurface), by name, after "studio": what the canvas shows (unset). */
const SURFACES: ReadonlyArray<[StudioBoardSurface, string]> = [
  ['site', 'Site default'],
  ['light', 'Light'],
  ['dark', 'Dark'],
  ['checker', 'Checkerboard']
];

/**
 * How far a list scrolls along one direction to show a card at `start`, `size` long, within the room from `from` to
 * `to`: as little as does it, and from the card's start when it is longer than the room, where its name is.
 */
const revealBy = (start: number, size: number, from: number, to: number) =>
  start < from || size > to - from ? start - from : Math.max(0, start + size - to);

/**
 * Bring the cell the canvas shows into view in a grid (#5900), clear of the sticky names and the zoom bar: once for
 * each `chosen`, which names the grid's variants and the choices the author previews it with. Frames grow as their
 * previews load and the board can narrow, so it is held there until the list is moved: previews prepared again after
 * that leave it where the author put it.
 */
function useRevealChosen(list: React.RefObject<HTMLUListElement | null>, chosen: string | null) {
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || chosen === null) return;
    // Where the list was last left. Anywhere else, past what shrinking content takes off the end of its scroll, is
    // someone's own move: a wheel, its scrollbar, a key, a screen reader.
    let left = el.scrollLeft;
    let top = el.scrollTop;
    const moved = () =>
      Math.abs(el.scrollLeft - Math.min(left, el.scrollWidth - el.clientWidth)) > 1 ||
      Math.abs(el.scrollTop - Math.min(top, el.scrollHeight - el.clientHeight)) > 1;
    const reveal = () => {
      if (moved()) return release();
      const card = el.querySelector('.studio-board-card.current');
      if (!card) return;
      const box = el.getBoundingClientRect();
      const at = card.getBoundingClientRect();
      // The room the names and the zoom bar leave: the list's own scroll padding, which keyboard focus keeps too.
      const pad = getComputedStyle(el);
      const inset = (side: string) => parseFloat(side) || 0;
      el.scrollLeft += revealBy(at.left - box.left, at.width, inset(pad.scrollPaddingLeft), el.clientWidth);
      el.scrollTop += revealBy(at.top - box.top, at.height, inset(pad.scrollPaddingTop), el.clientHeight - inset(pad.scrollPaddingBottom));
      left = el.scrollLeft;
      top = el.scrollTop;
    };
    const ro = new ResizeObserver(reveal);
    const onScroll = () => {
      if (moved()) release();
    };
    const release = () => {
      ro.disconnect();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('focusin', release);
      el.style.overflowAnchor = '';
    };
    // The browser's own anchoring would move the list as a row above grows, which would read as a move.
    el.style.overflowAnchor = 'none';
    el.addEventListener('scroll', onScroll, { passive: true });
    // Focus on a frame's button is a look at that frame, whether or not the list had to move for it.
    el.addEventListener('focusin', release);
    reveal();
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
    return release;
  }, [list, chosen]);
}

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
  if (look?.definitionId === definitionId && chosen !== null && look.variant !== chosen) leaveStyledLook();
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
  const [zoom, setZoomNow] = useState<BoardZoom>('fit');
  const drawn = useRef(1);
  // A trackpad's pinch and a Ctrl/Cmd+wheel (#5408), as Design Variations takes them: a burst gathered into one change
  // a frame, each step taken from the scale drawn (Fit's, while it is Fit) or the one the last set.
  const wheeled = useRef<Array<readonly [deltaY: number, deltaMode: number]>>([]);
  const wheelFrame = useRef(0);
  /** A pinch's run of steps is drawn at once, each, not eased (`data-wheeling`), until it pauses: no lag behind the fingers. */
  const wheelRest = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [zoomByWheel] = useState(() => (deltaY: number, deltaMode: number) => {
    const list = rowRef.current;
    if (list) {
      list.setAttribute('data-wheeling', '');
      clearTimeout(wheelRest.current);
      wheelRest.current = setTimeout(() => list.removeAttribute('data-wheeling'), 150);
    }
    wheeled.current.push([deltaY, deltaMode]);
    if (wheelFrame.current) return;
    wheelFrame.current = requestAnimationFrame(() => {
      wheelFrame.current = 0;
      const steps = wheeled.current;
      wheeled.current = [];
      setZoomNow((was) => {
        const from = was === 'fit' ? drawn.current : was;
        const to = steps.reduce((at, [d, m]) => wheelZoom(at, d, m), from);
        return to === from ? was : to;
      });
    });
  });
  /** A zoom the author set by the bar or the keys: what a pinch had gathered but not yet drawn gives way to it. */
  const [setZoom] = useState(() => (next: BoardZoom) => {
    cancelAnimationFrame(wheelFrame.current);
    wheelFrame.current = 0;
    wheeled.current = [];
    setZoomNow(next);
  });
  useEffect(
    () =>
      holdBoardZoom('studio', (command) => {
        if (command === 'zoom-fit') return setZoom('fit');
        if (command === 'zoom-100') return setZoom(1);
        const next = boardZoomStep(drawn.current, command === 'zoom-in' ? 1 : -1);
        if (next !== null) setZoom(next);
      }),
    [setZoom]
  );
  useEffect(
    () => () => {
      cancelAnimationFrame(wheelFrame.current);
      clearTimeout(wheelRest.current);
    },
    []
  );
  /**
   * What each frame's component measured, by its frame's key, at the width named: a new width (Desktop to Phone) starts
   * again, so nothing measured at another width frames or fits this one. The board opened again on the same component
   * starts from what it last measured (`measuredBoxes`), so it opens framed and fitted as it closed, not on the whole
   * page until every frame has answered again; each frame's new measure still replaces it.
   */
  const [boxes, setBoxes] = useState<MeasuredBoxes>(() => measuredBoxes.get(def.id) ?? { at: viewport, of: {} });
  const measured = (key: string, height: number, across: { x: number; width: number; at: number | null }) => {
    if (across.at !== null && Math.abs(across.at - viewport) > 1) return;
    setBoxes((was) => {
      const of = was.at === viewport ? was.of : {};
      const had = of[key];
      if (had && had.height === height && had.x === across.x && had.width === across.width && was.at === viewport) return was;
      const next = { at: viewport, of: { ...of, [key]: { height, x: across.x, width: across.width } } };
      measuredBoxes.set(def.id, next);
      return next;
    });
  };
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
  // Named once the list is measured, so the cell is looked for where it will stand.
  useRevealChosen(
    rowRef,
    view && board?.grid && size.w > 0
      ? JSON.stringify([
          def.id,
          board.axis,
          board.grid.axis,
          // An untouched default is left out, so styling it, or a variant the design gains, is no new choice; a choice made
          // stays in, even once the design starts there.
          Object.entries(studioVariants(def, view, styled)).filter(
            ([axis, option]) => Object.hasOwn(view.variants, axis) || def.variantAxes?.[axis]?.default !== option
          ),
          view.sample,
          view.placement,
          view.states,
          view.props,
          view.surface
        ])
      : null
  );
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
  // A pinch or Ctrl/Cmd+wheel anywhere on the board zooms its frames, never the editor (#5408): its own listener, as
  // React's are passive. The frames take no pointer, so the board has the wheel over them too.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomByWheel(e.deltaY, e.deltaMode);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [shown, zoomByWheel]);
  if (!view || !board) return null;
  const n = board.frames.length;
  const grid = board.grid;
  const inner = Math.max(MIN_CARD, size.w - GAP * 2);
  const label = grid ? 0 : LABEL;
  // The band of the page every frame shows (#5924): round the components' edges, once every frame has measured its own
  // at this width, with a strip of the page either side; the page's whole width while any has not, for a component as
  // wide as the page, or when the author asks for it.
  const keys = board.frames.map((f) => frameKey(board.axis, f, grid?.axis));
  const known = boxes.at === viewport ? keys.map((k) => boxes.of[k]) : keys.map(() => undefined);
  const band = studioBoardCrop(viewport, known);
  const wholePage = !!view.boardWhole;
  const crop = wholePage ? null : band;
  const page = crop ? crop.width : viewport;
  // Fitted ("Fit all"): the arrangement that shows the most frames whole in the board's room, then the largest scale
  // (studioBoardFit), never under the readable least, nor wider than the band drawn at full size. A grid keeps its
  // columns, scrolling sideways under its sticky names when they are wider than the board (#5237). At a zoom the author
  // set (100% to read the small print), every frame is drawn at that zoom, and the frames scroll as one, both ways, so
  // the same part of each option stays side by side.
  const least = Math.max(MIN_CARD, Math.ceil(page * MIN_SCALE)) / page;
  const fit = studioBoardFit({
    width: inner,
    height: size.h - GAP * 2,
    page,
    heights: known.map((b) => b?.height ?? null),
    least,
    gap: GAP,
    label,
    grid: grid ? { columns: grid.columns.length, head: COLUMN_HEAD, rowHead: ROW_HEAD, rowGap: GRID_ROW_GAP } : undefined
  });
  const fitCard = Math.max(1, Math.floor(page * fit.scale));
  const fitScale = Math.min(1, fitCard / page);
  const card = zoom === 'fit' ? fitCard : Math.round(page * zoom);
  const columns = grid || zoom === 'fit' ? fit.columns : Math.max(1, Math.min(n, Math.floor((inner + GAP) / (card + GAP))));
  const scale = zoom === 'fit' ? fitScale : zoom;
  const percent = Math.round(scale * 100);

  const zoomIn = boardZoomStep(scale, 1);
  const zoomOut = boardZoomStep(scale, -1);
  // Each frame is drawn at the editor's width, a page as tall as the board's room holds at Fit, and shows only as much
  // as the component fills (IsolatedFrame's fit), so a short component is not lost at the top of an empty page. Zoomed
  // in, the page stays that tall: a card then runs past the board's height, and the board scrolls down through it, so
  // nothing Fit showed is cut off at a closer look.
  const frameH = Math.max(160, size.h - GAP * 2 - label) / Math.min(scale, fitScale);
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
    // Focus goes back to the select of the axis the choice changed: across, for a grid's frame in the row on the canvas.
    const acrossOnly =
      grid &&
      f.across !== undefined &&
      grid.rows.some((r) => r.option === f.option && r.current) &&
      !grid.columns.some((c) => c.option === f.across && c.current);
    chosenAxis.current = acrossOnly ? grid.axis : board.axis;
    chooseBoardFrame(def.id, board.axis, f.option, grid && f.across !== undefined ? { axis: grid.axis, option: f.across } : undefined);
  };
  const frame = (f: StudioBoardFrame, i: number) => (
    <li
      key={keys[i]}
      className={`studio-board-card${f.current ? ' current' : ''}`}
      data-studio-board-option={f.option}
      data-studio-board-across={f.across}
      // Its place in a grid, so its row's and column's names answer the pointer and keyboard on it (StudioBoard.css).
      data-grid-row={grid ? Math.floor(i / grid.columns.length) : undefined}
      data-grid-column={grid ? i % grid.columns.length : undefined}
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
        crop={crop ?? undefined}
        onMeasured={(h, across) => measured(keys[i], h, across)}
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
      aria-describedby={`${uid}-note`}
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
                    of {grid ? `${board.label} and ${grid.label}` : board.label}, on {def.name}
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
        {/* What every frame is drawn at, for a screen reader: the eye has the toolbar's width, the zoom bar's scale and
            the frames themselves, so the board's own room goes to the designs (#5924). */}
        <p id={`${uid}-note`} className="sr-only">
          {viewport} px wide at {percent}%, {crop ? 'framed round the component' : 'the whole page'}, with the same content. Choose one to
          show it on the canvas.
        </p>
      </div>
      <BoardDrawn columns={columns} grid={!!grid} scale={scale} row={rowRef} drawn={drawn} />
      <ul
        className={`studio-board-row${grid ? ' studio-board-grid' : ''}`}
        ref={rowRef}
        data-zoomed={zoom === 'fit' ? undefined : ''}
        // Which way the list is scrolled from its start, for the grid's names to take a backing only then (StudioBoard.css).
        onScroll={(e) => {
          const el = e.currentTarget;
          el.toggleAttribute('data-scrolled-x', Math.abs(el.scrollLeft) > 0);
          el.toggleAttribute('data-scrolled-y', el.scrollTop > 0);
        }}
        style={{
          columnGap: GAP,
          rowGap: grid ? GRID_ROW_GAP : GAP,
          scrollPaddingBottom: GAP,
          // A grid's sticky names cover the top and the start of the list: a frame focused under them scrolls clear. In
          // rows, the focus ring (outside the card) stays clear of the board's edge.
          ...(grid ? { scrollPaddingTop: COLUMN_HEAD + 8, scrollPaddingLeft: ROW_HEAD + GAP * 2 } : { scrollPaddingTop: GAP }),
          padding: GAP,
          gridTemplateColumns: grid ? `${ROW_HEAD}px repeat(${columns}, ${card}px)` : `repeat(${columns}, ${card}px)`
        }}
      >
        {grid ? (
          <>
            {/* The variant across names its options over the columns, the one down the side each row's, both staying in
                view as the grid scrolls (#5237): for the eye, so a frame's own button shows only whether the canvas
                shows it, and names both for the keyboard and screen readers. */}
            {/* Empty: the Down and Across pickers already say which variant is which; it covers what passes under it. */}
            <li className="studio-board-corner" aria-hidden="true" />
            {grid.columns.map((c, j) => (
              <li
                key={`head:${c.option}`}
                data-grid-column={j}
                className={`studio-board-colhead${c.current ? ' current' : ''}`}
                aria-hidden="true"
              >
                <span className="studio-board-name">{c.label}</span>
              </li>
            ))}
            {/* One flat list, so a frame keeps its preview when swapping the variants moves it to another row. */}
            {grid.rows.flatMap((r, i) => [
              <li
                key={`row:${r.option}`}
                data-grid-row={i}
                className={`studio-board-rowhead${r.current ? ' current' : ''}`}
                aria-hidden="true"
              >
                <span className="studio-board-name">{r.label}</span>
              </li>,
              ...board.frames
                .slice(i * grid.columns.length, (i + 1) * grid.columns.length)
                .map((f, j) => frame(f, i * grid.columns.length + j))
            ])}
          </>
        ) : (
          board.frames.map((f, i) => frame(f, i))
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
        <Tooltip label={percent === 100 ? 'Shown at full size' : 'Reset to 100%'}>
          <button
            type="button"
            className="studio-board-zoom-level"
            aria-label={percent === 100 ? '100%' : `${percent}%, reset to 100%`}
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
        {/* Named as the design board's is (DesignVariations): as many whole options as the board holds, as large as they
            fit, so a grid too tall for the board shows its first rows whole rather than all of them too small to read. */}
        <Tooltip state="As many whole options as the board holds, as large as they fit">
          <button
            type="button"
            className="btn btn-sm btn-ghost studio-board-zoom-fit"
            aria-pressed={zoom === 'fit'}
            data-studio-board-fit
            onClick={() => setZoom('fit')}
          >
            Fit
          </button>
        </Tooltip>
        {/* The frames show the band round the components' edges; this shows each page's whole width instead, its margins
            as a visitor sees them. Only while there is a band to widen (a component narrower than the page). */}
        {band && (
          <>
            <span className="studio-board-zoom-rule" aria-hidden="true" />
            <Tooltip state={wholePage ? `Each ${viewport} px page, all of it` : `All ${viewport} px of each page, not only the component`}>
              <button
                type="button"
                className="btn btn-sm btn-ghost studio-board-zoom-fit"
                aria-pressed={wholePage}
                data-studio-board-whole
                onClick={() => setStudioView({ boardWhole: !wholePage || undefined })}
              >
                Whole page
              </button>
            </Tooltip>
          </>
        )}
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
  crop,
  onMeasured,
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
  crop?: { x: number; width: number };
  onMeasured: (height: number, across: { x: number; width: number; at: number | null }) => void;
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
        // Keyboard focus brings the card into view, its ring clear of the board's edges and a grid's sticky names (the
        // list's scroll padding), in rows as in a grid (#5924): the whole card when the board holds it; at a set zoom,
        // where a card in rows runs past the board, its top, so the name with the ring and its frame under it. Not a
        // press of the pointer, which would move the button from under its click.
        onFocus={(e) => {
          const button = e.currentTarget;
          if (!button.matches(':focus-visible')) return;
          const card = button.parentElement;
          const list = button.closest<HTMLElement>('.studio-board-row');
          if (!card || !list) return;
          // Taller than the board (a set zoom in rows): its top, the name and as much of the frame as the board holds.
          const tall = !inGrid && list.hasAttribute('data-zoomed') && card.offsetHeight > list.clientHeight - GAP * 2;
          card.scrollIntoView({ block: tall ? 'start' : 'nearest', inline: 'nearest' });
        }}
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
        crop={crop}
        onMeasured={onMeasured}
        prefix="studio-board"
        onClick={onChoose}
        forms
        fit
      />
    </>
  );
}
