import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { ElementRef, ProjectState, ResponsiveScope, StyleValue, TokenGroup } from '@shared/types';
import { isContainerScope } from '@shared/types';
import { gridTemplateShares, scopeForWidth } from '@shared/styles';
import { api, commitOps, getState, useStore } from '../store';
import { overrideWeight } from '@generator/style-rules';
import type { BridgeDesc } from '@shared/model';
import type { FrameHandlePart, FrameHandleRow, FrameRect, FrameSpacing, FrameTrack } from '../lib/payload';
import {
  planVariableHandle,
  selectedHandles,
  splitLine,
  splitMeasured,
  splitRowMeasured,
  handleRowsMeasure,
  splitText,
  splitValueAt,
  splitValues,
  splitXFor,
  type SplitLine
} from '../lib/variable-split';
import type { EdgeHandle, HandleEdge, PartVariable, SplitHandle } from '@shared/types';
import { snapVariable, splitList } from '@shared/part-variables';
import {
  closerTries,
  edgeMeasured,
  edgeMoves,
  edgeSteps,
  edgeText,
  edgeValueAt,
  firstTries,
  nearestEdgeValue,
  shownSide,
  sideAt,
  spreadTries,
  stepEdgeValue,
  type EdgeSamples
} from '../lib/variable-edge';
import { trackApply } from '../lib/pending';
import { CANVAS_KEYS, selectionToolbarStop } from '../lib/selection-focus';
import { forLabel, partName, refTo } from '../lib/edit-label';
import { chosenReach, reachVersion, subscribeReach } from '../lib/item-reach';
import {
  GRIP_HALF,
  SPACING_HANDLES,
  dragLabel,
  dragValue,
  draggedSize,
  groupSignature,
  groupTokens,
  hintNames,
  paddingFollow,
  paddingGripAt,
  planHandle,
  previewDecls,
  previewMedia,
  restLabel,
  sameStyleValue,
  sameWrites,
  spaceScale,
  spacingOp,
  handlesTarget,
  storedSpacing,
  spacingUnchanged,
  type DragValue,
  type SpaceStop,
  type SpacingHandle,
  type SpacingTarget
} from '../lib/spacing-drag';
import {
  HEIGHT_MOST,
  MIN_SPLIT,
  RATIO_STOPS,
  SHAPES,
  WIDTH_STEP,
  columnBoxes,
  cornerDragValue,
  cornerLabel,
  cornerReach,
  contentBox,
  edgeSpot,
  freeSpot,
  gapDecls,
  gutters,
  heightSizeValue,
  heightAtTravel,
  heightTravel,
  hitHalves,
  LONG_HALF,
  reachableClearOf,
  clearOfText,
  type HandleView,
  planCorner,
  planGap,
  planRatio,
  planSizeHeight,
  planSizeWidth,
  planSplit,
  planWidth,
  ratioDragValue,
  ratioLabel,
  sameShape,
  sameSplit,
  sharesPercent,
  sharesText,
  shownSpacing,
  sizeDecls,
  sizeKind,
  splitDecls,
  gridWidthLabel,
  splitDragValue,
  splitGridValue,
  splitLabel,
  splitMedia,
  widthDecls,
  widthDragValue,
  widthGridValue,
  widthReach,
  widthSizeValue,
  type HandleKind,
  type Spot,
  type SplitPlan
} from '../lib/layout-drag';
import {
  planSpan,
  spanArea,
  spanDecls,
  spanMedia,
  spanPlaceOf,
  spanReach,
  spanText,
  spanTravel,
  spanUnchanged,
  spanValue,
  spanWrites,
  trackBoxes
} from '../lib/span-drag';
import type { ColumnGridLayout } from '../lib/column-grid';

/** Screen pixels a press must travel before it is a drag rather than a click. */
const DRAG_START = 3;
const altName = api.platform === 'darwin' ? 'Option' : 'Alt';
/** The readout's inset from the page's edge. */
const HUD_INSET = 4;
/** How far apart, centre to centre, a margin handle stands outside the padding handle on its side. */
const STACK = 26;
/** The readout's hint on the value's line: the gap and margin before its rule, and the rule and space after it. */
const HINT_GAP = 6 + 2 + 9;
const HINT_RULE = 9;

/** Where a measured scale is taken: spacing styles on the page, a column gap against the box's width and a row gap
 *  against its height (as percentages of each are), widths in its container. */
type Scale = 'space' | 'gapX' | 'gapY' | 'width';
type Basis = 'page' | 'box' | 'boxHeight' | 'parent';
const SCALE_GROUP: Record<Scale, TokenGroup> = { space: 'space', gapX: 'space', gapY: 'space', width: 'container' };
const SCALE_BASIS: Record<Scale, Basis> = { space: 'page', gapX: 'box', gapY: 'boxHeight', width: 'parent' };

type Rect = { left: number; top: number; width: number; height: number };

/** One handle on the selected box: what it writes, where it sits, and where a drag of it gets to. */
interface Grip {
  /** Its test ID and key, the same for as long as the selection keeps it. */
  id: string;
  kind: HandleKind;
  label: string;
  /** Which of the selection's handles of that name this is, for its accessible name ("top", "between columns 1 and 2"). */
  where: string;
  property: string;
  axis: 'x' | 'y';
  /** Where it sits, and what it lights while pointed at or dragged, in overlay pixels. */
  at: { x: number; y: number };
  bands: Rect[];
  /** The site styles it snaps to, measured on the page; none for column sizes. */
  scale: Scale | null;
  /** Its size when the press began, in frame pixels, for the HUD until the drag moves. */
  start: number;
  /** The value it has now, in words ("Large (24px)", "60%, 40%"): the readout before a drag moves, and "was" after. */
  rest: string;
  /** The pointer's travel along its axis that makes the value larger (a column divider: moves it right). */
  dir: 1 | -1;
  /** Its value now and its least and largest, as a slider announces them: pixels, or a divider's first column in percent. */
  now: number;
  least: number;
  most: number;
  /** Where the keyboard steps it: its value now as an amount (pixels, or a divider's first column's share of its pair),
   *  the amounts it stops at (site styles, width steps, clean splits), and the pointer travel that reaches an amount. */
  amount: number;
  stopsAt: (stops: SpaceStop[]) => number[];
  travelFor: (amount: number) => number;
  /** Where a drag of `travel` screen pixels along its axis gets to; null for nothing to show. `grid`: the column grid
   *  a width or divider snaps to (#4901), on a pointer drag with the grid shown and Snap to grid on. */
  reach: (travel: number, zoom: number, stops: SpaceStop[], exact: boolean, grid?: ColumnGridLayout | null) => DragValue | null;
  /** A corner's: where a drag of `dx` and `dy` screen pixels gets to, its shape kept unless `free` (Shift). A pointer
   *  drags it both ways; the keyboard steps it along its axis by `reach`, its shape kept. */
  reach2?: (dx: number, dy: number, zoom: number, exact: boolean, free: boolean) => DragValue | null;
  decls: (v: DragValue) => Array<[string, string]>;
  media: string | null;
  /** Whether a value is what the selection already has, so saving it changes nothing. */
  unchanged: (v: DragValue) => boolean;
  text: (v: DragValue) => string;
  /** A column divider's columns as they were when it was drawn. */
  split?: SplitPlan;
  /** The edits a value saves, where it sets more than `property` alone (a grid item's start edge sets its start and span). */
  ops?: (value: StyleValue) => Array<{ property: string; value: StyleValue }>;
  /** The box a value would give a grid item, drawn while it is dragged there. */
  area?: (value: StyleValue) => Rect | null;
  /** A corner whose shape Shift frees. */
  free?: boolean;
  /** A split a code component declares between two of its parts (shared/part-variables.ts): its handle and the line it
   *  was drawn on, and for one between two parts repeated for each item of a list, the row's tracks and the two parts'
   *  boxes there (a drag keeps the row it began in). It steps by whole shares, and writes its variable on the part it names (`target`), shown there (`desc`). */
  share?: { handle: SplitHandle; line: SplitLine; row?: { cols: FrameTrack[] | null; boxes: [FrameRect, FrameRect] } };
  /** An edge a code component declares on one side of a part (shared/part-variables.ts): the side as the page shows it,
   *  where it stood when the handle was drawn (frame pixels along its axis), and what the page has said of where each
   *  value tried puts it. It steps by the variable's own steps, and writes it on the part it names (`target`). */
  edge?: EdgeGrip;
  /** How strong the placement's saved rule for the part is, to preview as strong (an edge's: see tryHandleEdge). */
  weight?: { times: number; important: boolean };
  target?: SpacingTarget;
  desc?: BridgeDesc;
}

/**
 * An edge let go, closing in on where the pointer left it before it saves (two seconds at most): no other drag begins
 * meanwhile, on this selection or the next (the canvas may draw new handles first).
 */
let edgeSettling = false;

/** The slide along its side an edge's grip may take to keep clear of handles drawn before it. */
const edgeSlide = (g: Pick<Grip, 'axis' | 'bands'>): { along: 'x' | 'y'; from: number; to: number } => {
  const [b] = g.bands;
  return g.axis === 'y' ? { along: 'x', from: b.left, to: b.left + b.width } : { along: 'y', from: b.top, to: b.top + b.height };
};

/** What the page has said of where a side stands at each value tried, for one edge handle as it is drawn now. */
interface EdgeTries {
  /** What it was tried for: the page's revision, its width, the value shown and the selection. */
  key: string;
  samples: EdgeSamples;
  /** Values asked of the page, in order; one ask at a time. Whether the last said anything new. */
  busy: Promise<boolean> | null;
  /** The first ask has been answered: until then the handle is not drawn. */
  ready: boolean;
  /** First asks the page left unanswered (a transition under way, a frame still loading), and when to ask again. */
  failed: number;
  retryAt: number;
  /** The page shows the side elsewhere than the placement's value puts it, tried as a save would be (a site style the
   *  save would beat gives the variable another value now): the handle is not drawn, since a drag would start from a
   *  place the page does not show. */
  elsewhere: boolean;
}

interface EdgeGrip {
  handle: EdgeHandle;
  spec: PartVariable;
  side: HandleEdge;
  /** Where the side stood for the value shown when the handle was drawn, in frame pixels along its axis. */
  base: number;
  /** What the page has said, the drag's own once it begins (see fresh). */
  tries: EdgeTries;
  /** Ask the page where the side stands at each of `values` (those not yet asked), into `tries` as it is then: whether it
   *  said anything new. `first`: also read where the page shows the side (EdgeTries.elsewhere). */
  ask: (values: number[], first?: boolean) => Promise<boolean>;
  /** As a drag or keyboard session begins: start what the page has said afresh, its first ask posted at once, before
   *  the session shows anything (a style that pins the side, or a preview that moved it, may have come or gone since).
   *  Answers to earlier asks go to what they were asked for, never to this. */
  fresh: () => void;
  /** Ask a session's first tries again now (let go while they went unanswered). */
  retry: () => Promise<boolean>;
  /** A drag's own: whether it has spread its first tries over the whole range. */
  spread?: boolean;
}

interface Drag {
  id: string;
  pointer: number;
  el: HTMLElement;
  grip: Grip;
  target: SpacingTarget;
  scope: ResponsiveScope;
  x: number;
  y: number;
  zoom: number;
  /** The scale as the page measured it; null until it answers (and always for a grip with none). */
  stops: SpaceStop[] | null;
  /** `share`: a split's value the keyboard stepped to, which stands for itself wherever the divider is drawn for it. */
  at: { x: number; y: number; exact: boolean; free: boolean; share?: number };
  moved: boolean;
  /** What the page is showing now. */
  value: DragValue | null;
  raf: number;
  desc: BridgeDesc;
  /** Settles once the page has said how large its site styles are (or did not answer in time). */
  measured: Promise<void>;
  revision: number;
  /** Begun on a page still showing the project before a save. */
  behind: boolean;
  /** Driven from the keyboard (arrow keys on a focused handle), not a pointer: saved on Enter or leaving the handle. */
  keyboard: boolean;
  opening: string | undefined;
  stop: () => void;
}

/**
 * Handles on the selected box for dragging its padding (each side), its margin (above and below), the gaps between
 * what it holds (in a stack or a grid), its max width (on a box centred in its container) and its columns' sizes (on
 * a grid of fr columns). A drag shows on the page as it moves, snapping to the site's spacing or page-width styles or
 * to clean column splits (Alt or Option for exact values), and is saved as one `node.setStyle` edit at the size being
 * edited when it is released: one Undo takes it back. Escape puts the page back and saves nothing. Handles show only
 * for what the inspector offers here, and only at the size the canvas is showing, so a drag always shows what it saves.
 */
/** Whether a component's split divider (`grip`) stands in the gutter `r` (on screen): across it, and alongside it. */
function splitOwns(grip: Grip, r: Rect, z: number): boolean {
  if (!grip.share) return false;
  const { line } = grip.share;
  const [top, bottom] = [line.top * z, (line.top + line.height) * z];
  // Within the gutter itself, give or take a rounded pixel: a divider beside a narrow gutter does not take it.
  return grip.at.x >= r.left - 2 && grip.at.x <= r.left + r.width + 2 && top < r.top + r.height && bottom > r.top;
}

export function SpacingHandles({
  state,
  selection,
  desc,
  box,
  frame,
  spacing,
  zoom,
  post,
  measureSpace,
  onDragging,
  focusCanvas,
  pageBehind,
  applied,
  avoid = [],
  adds = [],
  snapGrid = null,
  handleParts = null,
  handleRows = null,
  componentOnly = false,
  tryEdge,
  view,
  nearbyText = [],
  pasteboard
}: {
  state: ProjectState;
  selection: ElementRef;
  desc: BridgeDesc;
  /** The selected element's border box on screen, inside the overlay. */
  box: { left: number; top: number; width: number; height: number };
  /** The visible page's size on screen, which a grip stays inside. */
  frame?: { width: number; height: number };
  /** The centres of the Add buttons the canvas draws, on screen inside the overlay, which a size handle keeps clear of. */
  adds?: ReadonlyArray<{ left: number; top: number }>;
  spacing: FrameSpacing;
  zoom: number;
  post: (type: string, payload?: unknown) => void;
  measureSpace: (vars: string[], desc: BridgeDesc, basis: Basis) => Promise<Array<number | null> | null>;
  onDragging: (on: boolean) => void;
  focusCanvas: () => void;
  /** The page still shows the project before a save the editor has (#755): its spacing was measured before the save. */
  pageBehind: () => boolean;
  /** Counts the revisions the page has shown, so what is measured on it is measured again as each one lands. */
  applied: number;
  /** The centres of the selection's own Add buttons on the overlay, which stand over the handles: layout handles keep
   *  clear of them, so each can still be pressed. */
  avoid?: Array<{ x: number; y: number }>;
  /** The column grid as drawn, in frame pixels, while it is shown with Snap to grid on (#4901): widths and dividers
   *  dragged by the pointer snap to its lines, Alt or Option aside. Null otherwise. */
  snapGrid?: ColumnGridLayout | null;
  /** The parts the selected placement's component handles name, as the page measured them for this selection. */
  handleParts?: Record<string, FrameHandlePart> | null;
  /** The rows the selected placement's splits between two parts repeated for each item of a list stand in, as the page
   *  measured them (by the two parts' IDs), for their dividers (#5623). */
  handleRows?: Record<string, FrameHandleRow> | null;
  /** The page measured no spacing for the box (a code placement's own, whose wrapper lays out none): only its
   *  component's handles (dividers, edges) are drawn, and `spacing` stands for nothing. */
  componentOnly?: boolean;
  /** Where a side of part `edge` stands at each of `values` of the variable `css` set on part `owner`, tried on the page
   *  without painting (the bridge's tryHandleEdge); null when it does not answer. Without it, no edge is drawn. */
  tryEdge?: (
    desc: BridgeDesc,
    owner: string,
    edge: string,
    css: string,
    values: number[],
    weight: { times: number; important: boolean }
  ) => Promise<Array<FrameRect | null> | null>;
  /** Where a handle can be pressed: what the canvas shows of the page, less a header that stays in view over the
   *  selection (whose outline it hides too). A handle outside it slides along its edge into it, or is not drawn. */
  view?: HandleView;
  /** The lines of the page's text above and below the selection, on screen inside the overlay: a margin handle slides
   *  along its edge off them, or is not drawn where they cover the whole of it, so it never hides the words (#6725). */
  nearbyText?: HandleView['covers'];
  /** What the canvas shows across, from the page's left on screen, the pasteboard beside the page included (short of
   *  the open panels' seams): where a readout too wide for the page goes instead, so it never covers its own handle. */
  pasteboard?: { left: number; right: number };
}) {
  // The canvas shows no handles while a container width is edited (see Canvas); a drag is for the screen sizes.
  const chosen = useStore((s) => s.styleScope);
  const scope: ResponsiveScope = isContainerScope(chosen) ? 'base' : chosen;
  const viewport = useStore((s) => s.viewport);
  const [hot, setHot] = useState<string | null>(null);
  /** The handle with keyboard focus, and whether Escape has put its readout away (until focus moves). */
  const [focused, setFocused] = useState<string | null>(null);
  const [quiet, setQuiet] = useState(false);
  /** The drag in progress, as the readout says it: where it has got to, and whether it is exact or from the keyboard. */
  const [live, setLive] = useState<{ id: string; text: string; was: string; exact: boolean; free: boolean; keyboard: boolean } | null>(
    null
  );
  const hudRef = useRef<HTMLDivElement>(null);
  /** The canvas's overlay, outside the page's clip, where the readout is drawn so it can take the pasteboard beside a
   *  page too narrow for it. Found from the handles once drawn; without one (drawn on its own) the readout stays here. */
  const groupRef = useRef<HTMLDivElement>(null);
  const [layer, setLayer] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const found = groupRef.current?.closest<HTMLElement>('.overlay-layer') ?? null;
    if (found !== layer) setLayer(found);
  });
  /** A pointed-at handle's readout stays while the pointer crosses to it (WCAG 1.4.13): leaving clears it after this. */
  const leaving = useRef(0);
  const descId = useId();
  /** The readout's size as last drawn, so it can be kept on the page and off what it measures. */
  const [hudSize, setHudSize] = useState({ w: 0, h: 0, hint: 0 });
  const drag = useRef<Drag | null>(null);
  /** The grid a drag snaps to, as drawn now: read as the drag moves, so one shown or hidden mid-drag counts. */
  const gridNow = useRef(snapGrid);
  gridNow.current = snapGrid;
  /** Each scale as the page last measured it for this box, with what it was measured for. */
  const known = useRef<Partial<Record<Scale, { sig: string; stops: SpaceStop[] }>>>({});
  /** What a scale is measured for: the site styles it is made of, and the width a percentage of them is taken of. */
  const signature = (scale: Scale): string | null => {
    const st = getState().snapshot?.state;
    if (!st) return null;
    const layout = spacing.layout;
    // The content box the page measured, as the bridge takes a percentage of it.
    const inner = layout && contentBox(layout, spacing);
    const basis = scale === 'gapX' ? inner?.width : scale === 'gapY' ? inner?.height : scale === 'width' ? layout?.width?.basis : 0;
    return `${groupSignature(st, SCALE_GROUP[scale])}|${Math.round(basis ?? -1)}`;
  };
  /** The last scale measured, while what it was measured for still holds. */
  const current = (scale: Scale): SpaceStop[] | null => {
    const k = known.current[scale];
    return k && k.sig === signature(scale) ? k.stops : null;
  };
  // The inspector's choice of one card or every card changes what the handles write.
  useSyncExternalStore(subscribeReach, reachVersion);
  const shown = scopeForWidth(viewport);
  const rtl = spacing.rtl;
  /** What the box's own handles edit: nothing where only its component's handles are drawn. */
  const ownTarget = (st: ProjectState) => (componentOnly ? null : handlesTarget(st, selection, chosenReach));
  const target = ownTarget(state);
  const z = zoom;

  /** What a drag shows on: the selected box, or with a change for every card, every card's. */
  const everyDesc = (t: SpacingTarget): BridgeDesc => {
    if (!t.everyItem) return desc;
    const { partItem: _one, ...rest } = desc;
    return { ...rest, items: '' };
  };

  /** Ask the page how large a group of site styles is on this box: no answer in time leaves exact values. */
  const measure = (scale: Scale): Promise<SpaceStop[]> => {
    const st = getState().snapshot?.state;
    const group = SCALE_GROUP[scale];
    const tokens = st ? groupTokens(st, group).slice(0, 500) : [];
    const sig = signature(scale) ?? '';
    return measureSpace(
      tokens.map((x) => x.cssVar),
      desc,
      SCALE_BASIS[scale]
    ).then((px) => {
      if (!px) return current(scale) ?? [];
      const stops = tokens.flatMap((x, i) => (px[i] === null ? [] : [{ token: x.token, label: x.label, px: px[i]! }]));
      known.current[scale] = { sig, stops };
      return stops;
    });
  };

  /**
   * The dividers of the selected placement's splits (shared/part-variables.ts), between the two parts each names where
   * they sit side by side, as the page measured them. Each sets its variable on the part it names, by whole shares.
   */
  const splitGrips = (): Grip[] => {
    const st = getState().snapshot?.state;
    const sel = st && (handleParts || handleRows) ? selectedHandles(st, selection) : null;
    if (!sel) return [];
    const out: Grip[] = [];
    sel.handles.forEach((h) => {
      if (h.kind !== 'split') return;
      // The two parts, and the part holding them: its grid's tracks, and the row they share with the gap between them. A
      // split between two parts repeated for each item of a list stands in one of their rows, as the page measured it.
      const everyRow = splitList(sel.def, h) !== undefined;
      // The row asked for, as the canvas asks the page for it (Canvas's syncTrack).
      const asked = everyRow
        ? (handleRowsMeasure(sel.def, [h], selection.instancePath.length ? selection.partId : undefined, desc.partItem)[0]?.item ?? '')
        : '';
      // Numbered by its place among the component's handles, not among those shown: a layout switch that offers other
      // splits never hands a divider being dragged another's number.
      const id = `split-variable-${sel.def.handles?.indexOf(h) ?? 0}`;
      // A divider being dragged keeps the line it was drawn on and the grid's tracks there while its own
      // preview moves the parts; at rest it stands where the component's CSS puts the value it shows (never merely
      // between the two parts' boxes). A split repeated for each item of a list keeps the row it began in, its tracks and
      // its two parts, whatever row the page measures meanwhile (a value tried may hide one of that row's parts, and the
      // first row showing both moves), or none.
      const heldShare = drag.current?.grip.id === id ? drag.current.grip.share : undefined;
      const heldRow = everyRow ? heldShare?.row : undefined;
      const inRow = everyRow ? splitRowMeasured(h, handleRows, asked) : null;
      const measured = everyRow
        ? (inRow ??
          (heldRow ? { a: { box: heldRow.boxes[0], rtl: false }, b: { box: heldRow.boxes[1], rtl: false }, holder: undefined } : null))
        : handleParts
          ? splitMeasured(h, handleParts)
          : null;
      const plan = measured ? planVariableHandle(sel.def, sel.inst, selection.owner, h, scope, shown, inRow?.row) : null;
      if (!plan || !measured) return;
      const { a, b, holder } = measured;
      const row = holder?.inner ? { ...holder.inner, gap: holder.gap } : null;
      const held = heldShare?.line;
      const cols = heldRow ? heldRow.cols : (holder?.cols ?? null);
      const boxes: [FrameRect, FrameRect] = heldRow?.boxes ?? [a.box, b.box];
      const found = held ? null : splitLine(a.box, b.box, row);
      const restX = found ? splitXFor(found, plan.value, h, cols) : null;
      const line = held ?? (found && restX !== null ? { ...found, x: restX } : null);
      if (!line) return;
      const { spec } = plan;
      const values = splitValues(spec);
      const screen = (r: FrameRect): Rect => ({ left: r.x * z, top: r.y * z, width: r.width * z, height: r.height * z });
      // Held, it stands where the value it shows puts the line between the two, not where it was pressed.
      const shownValue = held && typeof drag.current?.value?.value === 'number' ? drag.current.value.value : null;
      const x = (shownValue === null ? null : splitXFor(line, shownValue, h, cols)) ?? line.x;
      const name = (partId: string) => sel.def.parts[partId]?.label.toLowerCase() ?? partId;
      const label = (partId: string) => sel.def.parts[partId]?.label ?? partId;
      const names: [string, string] = [label(h.between[0]), label(h.between[1])];
      const said = (v: number) => splitText(v, h.of, spec, line.dir, names, everyRow);
      out.push({
        id,
        kind: 'split',
        label: h.label,
        where: `between ${name(h.between[0])} and ${name(h.between[1])}`,
        property: plan.key,
        axis: 'x',
        at: { x: x * z, y: (line.top + line.height / 2) * z },
        bands: [screen(boxes[0]), screen(boxes[1])],
        scale: null,
        start: 0,
        rest: said(plan.value),
        dir: line.dir,
        now: plan.value,
        // The highest value its steps reach, which a max off them is not.
        least: spec.min,
        most: snapVariable(spec, spec.max),
        amount: plan.value,
        stopsAt: () => values,
        travelFor: (v) => ((splitXFor(line, v, h, cols) ?? line.x) - line.x) * z,
        // The pointer goes to the value its place reads back as (the grid line nearest it, for a split of tracks, keeping
        // the value it had while that is still the line); the keyboard steps by value (see step).
        reach: (travel, zm) => {
          const v = splitValueAt(line, line.x + travel / (zm > 0 ? zm : 1), h, spec, cols, plan.value) ?? plan.value;
          return { value: v, px: v };
        },
        // Shown under the CSS name the part's stylesheet reads.
        decls: (v) => [[spec.css, String(v.value)]],
        media: previewMedia(scope),
        unchanged: (v) => v.value === plan.value,
        text: (v) => said(Number(v.value)),
        share: { handle: h, line, ...(everyRow ? { row: heldRow ?? { cols, boxes } } : {}) },
        target: plan.target,
        // Shown on the part the variable is set on (never the root: see handlesProblems), wherever the selection is
        // within the placement.
        desc: { ...desc, part: h.part, partItem: '', items: '' }
      });
    });
    return out;
  };

  /** What the page has said of each edge handle's side, by handle, kept while it holds (see EdgeTries.key). */
  const edgeTried = useRef(new Map<string, EdgeTries>());
  /** The last tries the page answered, by handle: what decides whether it is drawn while newer ones wait their answer,
   *  so a handle (and the keyboard focus on it) never goes away only to be asked about again. */
  const edgeSettled = useRef(new Map<string, EdgeTries>());
  const [, retried] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** Re-solve the edge being dragged once the page has said more of where its side goes: that drag's own edge only. */
  const edgeAnswered = useRef<(grip: EdgeGrip) => void>(() => undefined);
  // The state the Inspector shows on the page (Canvas's syncForcedState), a hover that may pin a side among them.
  const forced = useStore((s) =>
    s.styleState && s.mode === 'edit' && s.dockOpen && s.rightTab === 'inspect' ? `${s.styleState}|${s.styleStatePart ?? ''}` : ''
  );

  /**
   * The edges of the selected placement (shared/part-variables.ts): a grip on one side of a part, a third of the way
   * along it, clear of the middle and the corners where the part's own handles sit. Each sets its variable on the part
   * it names, by the variable's own steps, and is drawn only once the page has shown that some value it takes moves the
   * side: where the placement's own styles (or the component's) pin it, nothing a drag reached would show.
   */
  const edgeGrips = (): Grip[] => {
    const st = getState().snapshot?.state;
    const sel = st && handleParts && tryEdge ? selectedHandles(st, selection) : null;
    if (!sel || !handleParts || !tryEdge) return [];
    const out: Grip[] = [];
    sel.handles.forEach((h) => {
      if (h.kind !== 'edge') return;
      const plan = planVariableHandle(sel.def, sel.inst, selection.owner, h, scope, shown);
      const part = plan ? edgeMeasured(h, handleParts) : null;
      if (!plan || !part) return;
      // By its place among all the component declares, so a layout showing another edge never takes this one's tries.
      const id = `edge-variable-${sel.def.handles?.indexOf(h) ?? 0}`;
      const { spec } = plan;
      // A variable whose steps are too many to count takes none a handle can reach.
      if (edgeSteps(spec) === 0) return;
      const { side, axis, grows } = shownSide(h, part.rtl);
      const held = drag.current?.grip.id === id ? drag.current.grip.edge : undefined;
      // Tried again for each revision the page shows, each width and each value shown, on this selection, and for a
      // state the Inspector shows on it (a hover may pin the side).
      // And wherever the part is drawn: a state of the page's own (a disclosure opened) may move the side, or put it back.
      const drawn = [part.box.x, part.box.y, part.box.width, part.box.height].map(Math.round).join();
      const key = `${applied}|${viewport}|${plan.value}|${JSON.stringify(desc)}|${forced}|${drawn}`;
      let tries = held?.tries ?? edgeTried.current.get(id);
      if (!tries || (!held && tries.key !== key)) {
        // First asked a moment after the key changes, once the Inspector's state for it is on the page (Canvas posts it
        // after this draws).
        const fresh: EdgeTries = {
          key,
          samples: new Map(),
          busy: null,
          ready: false,
          failed: 0,
          retryAt: Date.now() + 150,
          elsewhere: false
        };
        tries = fresh;
        edgeTried.current.set(id, fresh);
        setTimeout(() => mounted.current && edgeTried.current.get(id) === fresh && retried((n) => n + 1), 150);
      }
      const t = tries;
      // Each value tried as strong as the placement's saved rule, so where a stronger style holds the variable (one
      // marked important) the side stays put, as it would for a save, and a drag shows that rather than a value lost.
      const weight = overrideWeight(st!, sel.def, h.part);
      // Each value as far from where the value shown puts the side, read within one task, so a page scrolled since
      // reads them the same. One ask at a time, the first posted at once.
      const askInto = (tt: EdgeTries, values: number[], first: boolean): Promise<boolean> => {
        const run = async (): Promise<boolean> => {
          const want = values.filter((v) => !tt.samples.has(v) && v !== plan.value).slice(0, 63);
          if (!want.length && tt.samples.has(plan.value) && !first) return false;
          const asked = [plan.value, ...want];
          const reply = await tryEdge({ ...desc, partItem: '' }, h.part, h.edgePart ?? h.part, spec.css, asked, weight);
          // The side as the page showed it, then at each value asked.
          const [now, ...rects] = reply ?? [];
          const at = rects[0] ? sideAt(rects[0], side) : null;
          // Unanswered: nothing learned, so nothing is asked again on the strength of it.
          if (!reply || at === null) return false;
          // Read before a session shows its own value there.
          if (first && now) tt.elsewhere = Math.abs(at - sideAt(now, side)) > 0.5;
          tt.samples.set(plan.value, 0);
          want.forEach((v, n) => tt.samples.set(v, rects[n + 1] ? sideAt(rects[n + 1]!, side) - at : null));
          return true;
        };
        const next = tt.busy ? tt.busy.then(run, run) : run();
        tt.busy = next;
        void next.then(() => {
          if (tt.busy === next) tt.busy = null;
        });
        return next;
      };
      // The first ask of some tries: ready once answered; asked again half a second later while the page leaves it
      // unanswered (a transition under way, a frame still loading), for a few seconds at most.
      // `shown`: also read where the page shows the side, which only an ask made before a session shows its own value can.
      const firstAsk = (tt: EdgeTries, shown = true): Promise<boolean> =>
        askInto(tt, firstTries(spec, plan.value), shown).then((learned) => {
          const again = () => mounted.current && edgeTried.current.get(id) === tt && retried((n) => n + 1);
          if (learned) {
            tt.ready = true;
            if (edgeTried.current.get(id) === tt) edgeSettled.current.set(id, tt);
            again();
          } else {
            tt.retryAt = Date.now() + 500;
            if (++tt.failed < 10) setTimeout(again, 500);
          }
          return learned;
        });
      // Held, a session asks for itself (fresh, then as it goes).
      if (!held && !t.ready && !t.busy && t.failed < 10 && Date.now() >= t.retryAt) void firstAsk(t);
      // Not drawn until the page has shown its side moves, unless held.
      // Only while the newer tries wait their first answer: once the page refuses them, what it said before no longer holds.
      const settled = t.ready ? t : t.failed === 0 ? edgeSettled.current.get(id) : undefined;
      if (!held && (!settled || !settled.ready || settled.elsewhere || !edgeMoves(settled.samples))) return;
      const live = sideAt(part.box, side);
      const base = held?.base ?? live;
      // Held, it stands where the page says the value it shows puts the side; else where the page measures it now.
      const shownValue = held && typeof drag.current?.value?.value === 'number' ? drag.current.value.value : null;
      const tried = shownValue === null ? undefined : t.samples.get(shownValue);
      const pos = typeof tried === 'number' ? base + tried : live;
      const { box } = part;
      const across = axis === 'y' ? box.x + box.width / 3 : box.y + box.height / 3;
      // Held, it keeps its place along the side where it was pressed.
      const along = drag.current?.grip.id === id ? (axis === 'y' ? drag.current.grip.at.x : drag.current.grip.at.y) : across * z;
      const line =
        axis === 'y'
          ? { left: box.x * z, top: pos * z, width: box.width * z, height: 0 }
          : { left: pos * z, top: box.y * z, width: 0, height: box.height * z };
      const name = sel.def.parts[h.edgePart ?? h.part]?.label.toLowerCase() ?? h.edgePart ?? h.part;
      const most = edgeValueAt(spec, edgeSteps(spec));
      const grip: EdgeGrip = held ?? {
        handle: h,
        spec,
        side,
        base,
        tries: t,
        ask: (values, first = false) => askInto(grip.tries, values, first),
        fresh: () => {
          const tt: EdgeTries = { key: t.key, samples: new Map(), busy: null, ready: false, failed: 0, retryAt: 0, elsewhere: false };
          grip.tries = tt;
          edgeTried.current.set(id, tt);
          void firstAsk(tt).then(answered);
        },
        retry: () => firstAsk(grip.tries)
      };
      const answered = (learned: boolean) => learned && edgeAnswered.current(grip);
      // What the page has said for this grip now: a session's own once it begins.
      const said = () => grip.tries;
      out.push({
        id,
        kind: 'edge',
        label: h.label,
        where: `the ${side} edge of ${name}`,
        property: plan.key,
        axis,
        at: axis === 'y' ? { x: along, y: pos * z } : { x: pos * z, y: along },
        bands: [line],
        scale: null,
        start: 0,
        rest: edgeText(plan.value, spec),
        dir: grows,
        now: plan.value,
        least: spec.min,
        most,
        amount: plan.value,
        stopsAt: () => [],
        travelFor: (v) => (said().samples.get(v) ?? 0) * z,
        // The pointer goes to the value tried whose side stands nearest it, and asks the page about the values between
        // as it closes in; the keyboard steps by value (see step).
        reach: (travel, zm) => {
          const tt = said();
          // Its first ask unanswered (a transition under way), it asks again as the pointer moves, every half second:
          // still before it shows anything, so where the page shows the side is read too.
          if (!tt.ready) {
            if (!tt.busy && Date.now() >= tt.retryAt) void firstAsk(tt).then(answered);
            return null;
          }
          // The page shows the side elsewhere than the value shown puts it (since the handle was drawn): a drag could
          // not say where it goes.
          if (tt.elsewhere) return null;
          const target = travel / (zm > 0 ? zm : 1);
          if (!grip.spread) {
            grip.spread = true;
            void grip.ask(spreadTries(spec)).then(answered);
          }
          // Of values that put the side as near, the one it started on, then the nearest to it: a drag past a bound the
          // side stops at keeps the value where it stopped.
          const v = nearestEdgeValue(tt.samples, target, plan.value);
          if (v === null) return null;
          const more = tt.busy ? [] : closerTries(spec, tt.samples, v, target, 8, plan.value);
          if (more.length) void grip.ask(more).then(answered);
          return { value: v, px: v };
        },
        // Shown under the CSS name the part's stylesheet reads.
        decls: (v) => [[spec.css, String(v.value)]],
        media: previewMedia(scope),
        unchanged: (v) => v.value === plan.value,
        text: (v) => edgeText(Number(v.value), spec),
        edge: grip,
        weight,
        target: plan.target,
        // Shown on the part the variable is set on (never the root: see handlesProblems), wherever the selection is.
        desc: { ...desc, part: h.part, partItem: '', items: '' }
      });
    });
    return out;
  };

  /** Every handle this selection has now: its splits' dividers, then what its own box takes (none without a target). */
  const allGrips = (t: SpacingTarget | null): Grip[] => {
    const splits = splitGrips();
    const edges = edgeGrips();
    return t ? gripsFor(t, splits, edges) : clearOf(splits, edges);
  };

  /**
   * `taken` and then each of a component's `edges` where those drawn before leave it room along its side (one held stays
   * where it is): one with no room is not drawn.
   */
  const clearOf = (taken: Grip[], edges: Grip[]): Grip[] => {
    const spots: Spot[] = taken.map((g) => ({ ...g.at, axis: g.axis, kind: g.kind }));
    const held = (g: Grip) => drag.current?.grip.id === g.id;
    const placed = new Map<string, Spot>();
    for (const g of [...edges.filter(held), ...edges.filter((g) => !held(g))]) {
      const want: Spot = { ...g.at, axis: g.axis, kind: g.kind };
      const at = held(g) ? want : freeSpot(spots, want, edgeSlide(g));
      if (!at) continue;
      spots.push(at);
      placed.set(g.id, at);
    }
    // In their own order, so Tab goes from one to the next whichever is held.
    return [
      ...taken,
      ...edges.flatMap((g) => (placed.has(g.id) ? [{ ...g, at: { x: placed.get(g.id)!.x, y: placed.get(g.id)!.y } }] : []))
    ];
  };

  /** The handles this selection has now, with where each sits on screen, after `lead` (which the rest keep clear of). */
  /** `trail`: a component's edges, placed after every other layout handle, each along its side where there is room. */
  const gripsFor = (t: SpacingTarget, lead: Grip[] = [], trail: Grip[] = []): Grip[] => {
    const out: Grip[] = [...lead];
    // `start` is the size the handle's own side showed; it stands for the edit only when every side the edit sets showed it.
    const stored = (property: string, start: number, alike: boolean) => (v: DragValue) =>
      spacingUnchanged(storedSpacing(t, scope, property), v.value, v.px, alike ? start : null);
    const st = getState().snapshot?.state;
    /** A value in words: its site style (as measured, or by name until it is) and size. */
    const said = (properties: string[], px: number, scale: Scale) =>
      restLabel(st ? shownSpacing(st, t, shown, properties) : undefined, px, current(scale) ?? [], st ? hintNames(st) : []);
    /** A spacing scale's stops as amounts, from none up. */
    const spaceStops = (stops: SpaceStop[]) => [0, ...spaceScale(stops).map((x) => x.px)];
    /** The largest a slider goes: the scale's largest stop, or the value now if that is larger. */
    const top = (px: number, scale: Scale) => Math.round(Math.max(px, ...(current(scale) ?? []).map((x) => x.px)));
    const { padding: pd, border: bd, margin: mg } = spacing;
    const midX = box.left + box.width / 2;
    const dragged = drag.current?.grip;
    // Kept inside the page only where the box's own edge is on it, as padding handles are (see paddingGripAt).
    const inside = (v: number, edge: number, size: number | undefined) =>
      size === undefined || edge < 0 || edge > size ? v : Math.max(GRIP_HALF, Math.min(v, size - GRIP_HALF));
    const padAt: Partial<Record<SpacingHandle['side'], { x: number; y: number }>> = {};
    const spaceAt = (h: SpacingHandle) => {
      if (h.box === 'margin') {
        // On the margin's outer edge, in line with the padding handle on that side, and always outside it: margin is
        // drawn outside padding, as the box model has it, however thin either is.
        const pad = padAt[h.side];
        const edge = h.side === 'top' ? box.top : box.top + box.height;
        const outer = h.side === 'top' ? box.top - mg.top * z : edge + mg.bottom * z;
        const y = pad ? (h.side === 'top' ? Math.min(outer, pad.y - STACK) : Math.max(outer, pad.y + STACK)) : outer;
        return { x: midX, y: inside(y, edge, frame?.height) };
      }
      // The padding being dragged keeps its grip by its content's edge, as the pointer moves it, rather than in the
      // middle of the new band, which would leave the pointer behind.
      const at = paddingGripAt(
        box,
        bd,
        pd,
        h.side,
        z,
        dragged?.id === `spacing-padding-${h.side}` ? dragged.start : undefined,
        frame,
        paddingFollow(h.side, spacing.layout?.size?.padGrow, (planHandle(h, t, scope, shown, rtl)?.sides.length ?? 1) > 1).outer
      );
      padAt[h.side] = at;
      return at;
    };
    const band = (b: SpacingHandle['box'], side: SpacingHandle['side']): Rect => {
      const innerW = box.width - (bd.left + bd.right) * z;
      const innerH = box.height - (bd.top + bd.bottom) * z;
      if (b === 'margin') {
        const m = (side === 'top' ? mg.top : mg.bottom) * z;
        return {
          left: box.left,
          width: box.width,
          top: side === 'top' ? box.top - Math.max(0, m) : box.top + box.height + Math.min(0, m),
          height: Math.abs(m)
        };
      }
      if (side === 'top') return { left: box.left + bd.left * z, top: box.top + bd.top * z, width: innerW, height: pd.top * z };
      if (side === 'bottom')
        return {
          left: box.left + bd.left * z,
          top: box.top + box.height - (bd.bottom + pd.bottom) * z,
          width: innerW,
          height: pd.bottom * z
        };
      if (side === 'left') return { left: box.left + bd.left * z, top: box.top + bd.top * z, width: pd.left * z, height: innerH };
      return { left: box.left + box.width - (bd.right + pd.right) * z, top: box.top + bd.top * z, width: pd.right * z, height: innerH };
    };
    // Padding and margin, placed clear of `reserved` (the layout handle being dragged, which keeps its place) and of
    // each other, in order. The padding being dragged keeps its place too, so it goes first and the rest go round it:
    // across its edge where the pointer or the keyboard has it, along it where it was pressed. One being dragged that
    // its plan no longer offers is drawn where it was (see shownDragged), and the rest go round that.
    const placeSpacing = (reserved: Spot[]) => {
      const heldH = SPACING_HANDLES.find((h) => dragged?.id === `spacing-${h.box}-${h.side}`);
      let pinned: { x: number; y: number } | null = null;
      let ahead = reserved;
      if (heldH && dragged) {
        if (!planHandle(heldH, t, scope, shown, rtl)) ahead = [...reserved, { ...dragged.at, axis: dragged.axis, kind: dragged.kind }];
        else if (heldH.box === 'padding') {
          const at = spaceAt(heldH);
          pinned = heldH.axis === 'y' ? { ...at, x: dragged.at.x } : { ...at, y: dragged.at.y };
          padAt[heldH.side] = pinned;
          ahead = [...reserved, { ...pinned, axis: heldH.axis, kind: heldH.box }];
        }
      }
      for (const h of SPACING_HANDLES) {
        const plan = planHandle(h, t, scope, shown, rtl);
        if (!plan) continue;
        const signed = h.box === 'margin';
        const start = h.box === 'padding' ? pd[h.side] : mg[h.side];
        // A box as wide as what it holds grows with its side padding: the grip goes by whichever edge moves with it.
        const follow =
          h.box === 'padding' ? paddingFollow(h.side, spacing.layout?.size?.padGrow, plan.sides.length > 1) : { rate: 1, inward: true };
        const dir = follow.inward ? h.grow : (-h.grow as 1 | -1);
        // Padding handles on a box smaller than two of them, and a margin handle that would touch one already drawn (a
        // box shorter than two handles), slide along their edge to the nearest clear place (see edgeSpot). One with no
        // room anywhere is not drawn.
        // A margin being dragged stays along its edge where it was pressed, which may have slid off the page's words
        // (#6725), and follows its outer edge across it.
        if (h === heldH && dragged && h.box === 'margin') {
          const at = spaceAt(h);
          pinned = h.axis === 'y' ? { ...at, x: dragged.at.x } : { ...at, y: dragged.at.y };
        }
        const isPinned = h === heldH && pinned !== null;
        let at = isPinned && pinned ? pinned : spaceAt(h);
        if (!isPinned) {
          const alongX = h.axis === 'y';
          const got = edgeSpot(
            [...ahead, ...out.map((g): Spot => ({ ...g.at, axis: g.axis, kind: g.kind }))],
            { ...at, axis: h.axis, kind: h.box },
            {
              lo: alongX ? box.left : box.top,
              hi: alongX ? box.left + box.width : box.top + box.height,
              reach: h.box === 'padding' ? 60 : 40,
              size: alongX ? frame?.width : frame?.height
            }
          );
          if (got) at = { x: got.x, y: got.y };
          else if (dragged?.id !== `spacing-${h.box}-${h.side}`) continue;
        }
        if (h.box === 'padding') padAt[h.side] = at;
        out.push({
          id: `spacing-${h.box}-${h.side}`,
          kind: h.box,
          label: plan.label,
          where: h.side,
          property: plan.property,
          axis: h.axis,
          at,
          bands: plan.sides.map((side) => band(h.box, side)),
          scale: 'space',
          start,
          rest: said([plan.property, ...(h.pair ? [h.pair] : [])], start, 'space'),
          dir,
          now: Math.round(start),
          least: Math.min(0, Math.round(start)),
          most: top(start, 'space'),
          amount: start,
          stopsAt: spaceStops,
          travelFor: (px) => (px - start) * z * dir * follow.rate,
          reach: (travel, zm, stops, exact) =>
            dragValue(
              draggedSize(h.box === 'padding' ? pd[h.side] : mg[h.side], travel / follow.rate, zm, dir, signed),
              stops,
              exact,
              signed
            ),
          decls: (v) => previewDecls(plan, v.value, rtl),
          media: previewMedia(scope),
          unchanged: stored(
            plan.property,
            start,
            plan.sides.every((side) => (h.box === 'padding' ? pd[side] : mg[side]) === start)
          ),
          text: dragLabel
        });
      }
    };
    /** The layout handle being dragged, where it is shown (`at`), or failing that where it was drawn. */
    const heldLayout = (at: { x: number; y: number } | null): Spot[] =>
      dragged && dragged.kind !== 'padding' && dragged.kind !== 'margin'
        ? [{ ...(at ?? dragged.at), axis: dragged.axis, kind: dragged.kind }]
        : [];
    const layout = spacing.layout;
    if (!layout) {
      placeSpacing(heldLayout(null));
      return clearOf(out, trail);
    }
    // The page's boxes on screen: frame pixels from the selected box's corner, at the zoom.
    const sx = (x: number) => box.left + (x - layout.box.x) * z;
    const sy = (y: number) => box.top + (y - layout.box.y) * z;
    const onScreen = (r: FrameRect): Rect => ({ left: sx(r.x), top: sy(r.y), width: r.width * z, height: r.height * z });
    const edges = { padding: pd, border: bd };
    const all = gutters(layout, edges, rtl);
    // The selected box's border box across the page, in frame pixels: what lines up with the column grid (#4901).
    const border = { left: layout.box.x, right: layout.box.x + layout.box.width };
    // A width that takes in its padding and border is never narrower than they are: no grid span below that.
    const floor = layout.width && !layout.width.content ? pd.left + pd.right + bd.left + bd.right : 0;
    // Each layout handle takes the nearest place along its gutter or edge that leaves every handle already drawn
    // reachable: the one being dragged first, then padding and margin, then dividers, gaps and widths. One with no
    // room left is not drawn.
    // Layout handles are gathered first and placed once all are known (see `place` below).
    type Slide = { along: 'x' | 'y'; from: number; to: number };
    // `also`: other places it may go where the first has no room (the other stretches of a gutter items interrupt).
    const wanted: Array<{
      grip: Omit<Grip, 'at'>;
      prefer: { x: number; y: number };
      slide: Slide;
      also?: Array<{ prefer: { x: number; y: number }; slide: Slide }>;
    }> = [];
    const put = (
      grip: Omit<Grip, 'at'>,
      prefer: { x: number; y: number },
      slide: Slide,
      also?: Array<{ prefer: { x: number; y: number }; slide: Slide }>
    ) => void wanted.push({ grip, prefer, slide, also });
    // A divider being dragged keeps its columns while its own preview resizes them (the page no longer shows the split
    // they say), so it is drawn where its gutter has moved to.
    const split = planSplit(state, t, scope, shown, layout, edges) ?? drag.current?.grip.split ?? null;
    const cols = split && columnBoxes(layout, edges, rtl);
    if (split && cols) {
      for (const g of all.filter((x) => x.axis === 'x')) {
        const i = g.index;
        const r = onScreen(g.rect);
        const [a, b] = [layout.cols[i], layout.cols[i + 1]];
        // Near the top of its gutter, below the top padding's handle where that is in the way.
        const first = split.shares[i] / (split.shares[i] + split.shares[i + 1]);
        put(
          {
            id: `layout-split-${i}`,
            kind: 'split',
            label: split.label,
            where: `between columns ${i + 1} and ${i + 2}`,
            property: split.property,
            axis: 'x',
            bands: [onScreen(cols[i]), onScreen(cols[i + 1])],
            scale: null,
            start: 0,
            rest: sharesPercent(split.shares),
            dir: 1,
            now: Math.round(first * 100),
            least: Math.round(MIN_SPLIT * 100),
            most: Math.round((1 - MIN_SPLIT) * 100),
            amount: first,
            stopsAt: () => [MIN_SPLIT, ...RATIO_STOPS, 1 - MIN_SPLIT],
            // The first column's share of the pair, as the pointer would set it: its edge, moved across.
            travelFor: (f) => (f * (a + b) - a) * z * (rtl ? -1 : 1),
            reach: (travel, zm, _stops, exact, grid) => {
              const t = travel / (zm > 0 ? zm : 1);
              // On the column grid's gutter centres where one is near (#4901), from the first column's start edge.
              const on =
                grid && !exact && layout.columnGap !== null
                  ? splitGridValue(
                      grid,
                      split.shares,
                      i,
                      { from: rtl ? cols[i].x + cols[i].width : cols[i].x, a, b, gap: layout.columnGap },
                      t,
                      rtl
                    )
                  : null;
              if (on) return { value: on.value, px: 0, grid: on.grid };
              const v = splitDragValue(split.shares, i, a, b, t, exact, rtl);
              return v && { value: v.value, px: 0 };
            },
            decls: (v) => splitDecls(String(v.value)),
            media: splitMedia(scope),
            // A divider snapped onto the grid's line saves the shares that put it there, however near the ones it had.
            unchanged: (v) =>
              v.grid ? String(v.value) === sharesText(split.shares) : sameSplit(gridTemplateShares(v.value), split.shares),
            text: (v) => splitLabel(gridTemplateShares(v.value) ?? [], v.grid),
            split
          },
          { x: r.left + r.width / 2, y: r.top + 12 },
          // Above the grid when its gutter has no room; on the stretch it sits on where items span the rest.
          { along: 'y', from: r.top - (g.pieces ? 0 : 24), to: r.top + r.height }
        );
      }
    }
    for (const axis of ['x', 'y'] as const) {
      const plan = planGap(axis, t, scope, shown);
      const start = axis === 'x' ? layout.columnGap : layout.rowGap;
      const mine = all.filter((g) => g.axis === axis);
      if (!plan || start === null || !mine.length) continue;
      // Every gutter the edit moves: Gap moves the other axis's too, where nothing keeps that one.
      const bands = all.filter((g) => plan.axes.includes(g.axis)).flatMap((g) => (g.pieces ?? [g.rect]).map(onScreen));
      const scale = axis === 'x' ? 'gapX' : 'gapY';
      // A stretch's middle, and the length of it a gap handle may slide along.
      const spotOn = (r: Rect) => ({
        prefer: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
        slide:
          axis === 'x'
            ? { along: 'y' as const, from: r.top, to: r.top + r.height }
            : { along: 'x' as const, from: r.left, to: r.left + r.width }
      });
      for (const g of mine) {
        const r = onScreen(g.rect);
        // A gutter a component's split divider stands in is the divider's: its gap is not offered there as well.
        if (axis === 'x' && lead.some((s) => splitOwns(s, r, z))) continue;
        // Far enough past either end to clear a padding bar across it: half the padding bar's thickness and half this
        // bar's length.
        const past = g.pieces ? 0 : GRIP_HALF + LONG_HALF;
        put(
          {
            id: `layout-gap-${axis}-${g.index}`,
            kind: 'gap',
            label: plan.label,
            where: axis === 'x' ? 'between columns' : 'between rows',
            property: plan.property,
            axis,
            bands,
            scale,
            start,
            rest: said([plan.property, 'gap'], start, scale),
            dir: 1,
            now: Math.round(start),
            least: 0,
            most: top(start, scale),
            amount: start,
            stopsAt: spaceStops,
            travelFor: (px) => (px - start) * z,
            reach: (travel, zm, stops, exact) => dragValue(draggedSize(start, travel, zm, 1), stops, exact),
            decls: (v) => gapDecls(plan, v.value),
            media: previewMedia(scope),
            unchanged: stored(
              plan.property,
              start,
              plan.axes.every((a) => (a === 'x' ? layout.columnGap : layout.rowGap) === start)
            ),
            text: dragLabel
          },
          { x: r.left + r.width / 2, y: r.top + r.height / 2 },
          // Just past either end of a gutter with no room in it (a short row whose padding handles fill its height), but
          // never past the stretch it sits on onto an item spanning the rest.
          axis === 'x'
            ? { along: 'y', from: r.top - past, to: r.top + r.height + past }
            : { along: 'x', from: r.left - past, to: r.left + r.width + past },
          g.pieces?.filter((p) => p !== g.rect).map((p) => spotOn(onScreen(p)))
        );
      }
    }
    const width = planWidth(t, scope, shown, layout);
    const wr = width && widthReach(layout, edges);
    if (width && wr) {
      // Its min width holds it wider than a grid span below it (one the page cannot say, no narrower than it is).
      const minWidth = Math.min(wr.start, Math.max(floor, layout.width?.min ?? wr.start));
      // Both edges move: each is marked, so the one not held is seen to move too.
      const edgeMarks = [box.left, box.left + box.width].map((x) => ({ left: x, top: box.top, width: 0, height: box.height }));
      for (const side of ['left', 'right'] as const) {
        const grow = side === 'right' ? 1 : -1;
        put(
          {
            id: `layout-width-${side}`,
            kind: 'width',
            label: width.label,
            where: `${side} edge`,
            property: width.property,
            axis: 'x',
            bands: edgeMarks,
            scale: 'width',
            start: wr.start,
            rest: said([width.property], wr.start, 'width'),
            dir: grow,
            now: Math.round(wr.start),
            least: 0,
            most: Math.round(wr.most),
            amount: wr.start,
            // Page-width styles and the width steps between them, up to the container's width.
            stopsAt: (stops) =>
              [
                ...new Set([
                  ...spaceScale(stops).map((x) => x.px),
                  ...Array.from({ length: Math.floor(wr.most / WIDTH_STEP) + 1 }, (_, k) => k * WIDTH_STEP),
                  wr.most
                ])
              ]
                .filter((v) => v <= wr.most)
                .sort((m, n) => m - n),
            // Centred: both edges move, so the pointer goes half as far as the width changes.
            travelFor: (px) => ((px - wr.start) * z * grow) / 2,
            // Centred: both edges move, so the width changes twice as far as the pointer goes.
            reach: (travel, zm, stops, exact, grid) => {
              const px = draggedSize(wr.start, travel * 2, zm, grow);
              // Both edges move, so only an even span about its centre lands both on the column grid (#4901).
              const on =
                grid && !exact
                  ? widthGridValue(grid, border, wr.start, side, 2, px, {
                      least: minWidth,
                      most: wr.most,
                      full: (at) => widthDragValue(at, stops, exact, wr)
                    })
                  : null;
              return on ?? widthDragValue(px, stops, exact, wr);
            },
            decls: (v) => widthDecls(v.value),
            media: previewMedia(scope),
            unchanged: (v) => sameStyleValue(storedSpacing(t, scope, width.property), v.value),
            text: (v) => gridWidthLabel(v, dragLabel)
          },
          // On its edge, kept on the page so the whole target can be reached.
          {
            x: frame
              ? Math.max(GRIP_HALF, Math.min(side === 'left' ? box.left : box.left + box.width, frame.width - GRIP_HALF))
              : side === 'left'
                ? box.left
                : box.left + box.width,
            y: box.top + Math.min(box.height / 4, 40)
          },
          { along: 'y', from: box.top, to: box.top + box.height }
        );
      }
    }
    // A grid item's edges: its columns' start and end, and its bottom, each snapping to the grid's track lines.
    const cell = layout.cell;
    for (const edge of ['start', 'end', 'bottom'] as const) {
      const plan = planSpan(state, selection, t, scope, shown, cell, edge);
      if (!plan || !cell) continue;
      const rows = edge === 'bottom';
      const side = rows ? 'bottom' : (edge === 'start') !== cell.rtl ? 'left' : 'right';
      const keepX = (x: number) => (frame ? Math.max(GRIP_HALF, Math.min(x, frame.width - GRIP_HALF)) : x);
      const placeOf = spanPlaceOf;
      // A start edge is a slider of the line the item starts on; the others, of how many tracks it covers.
      const start = edge === 'start';
      const last = plan.place.first + plan.place.count - 1;
      const amount = start ? plan.place.first : plan.place.count;
      put(
        {
          id: `layout-span-${edge}`,
          kind: 'span',
          label: plan.label,
          where: `${side} edge`,
          property: plan.property,
          axis: rows ? 'y' : 'x',
          bands: trackBoxes(cell, rows).map(onScreen),
          scale: null,
          start: 0,
          rest: spanText(plan, plan.place),
          // Larger toward the end of the row for a start line, outward for a span.
          dir: rows ? 1 : start ? (side === 'left' ? 1 : -1) : side === 'right' ? 1 : -1,
          now: amount,
          least: 1,
          most: plan.most,
          amount,
          stopsAt: () => Array.from({ length: plan.most }, (_, k) => k + 1),
          travelFor: (n) => spanTravel(plan, start ? last - n + 1 : n, cell.rtl) * z,
          reach: (travel, zm) => {
            const place = spanReach(plan, travel / (zm > 0 ? zm : 1), cell.rtl);
            return { value: spanValue(place), px: start ? place.first : place.count };
          },
          decls: (v) => {
            const place = placeOf(v.value);
            return place ? spanDecls(plan, place) : [];
          },
          media: spanMedia(scope),
          unchanged: (v) => spanUnchanged(plan, placeOf(v.value)),
          text: (v) => {
            const place = placeOf(v.value);
            return place ? spanText(plan, place) : plan.label;
          },
          ops: (v) => {
            const place = placeOf(v);
            return place ? spanWrites(plan, place) : [];
          },
          // Only where the item stays put: one the grid places may move as its span changes, and the page shows where.
          ...(plan.anchored
            ? {
                area: (v: StyleValue) => {
                  const place = placeOf(v);
                  return place ? onScreen(spanArea(cell, plan, place)) : null;
                }
              }
            : {})
        },
        rows
          ? { x: box.left + box.width / 2, y: box.top + box.height }
          : { x: keepX(side === 'left' ? box.left : box.left + box.width), y: box.top + box.height / 2 },
        // Along its edge, or a grip's length past either corner: a short or narrow item's padding handles can take its
        // whole edge.
        rows
          ? { along: 'x', from: box.left - 2 * GRIP_HALF, to: box.left + box.width + 2 * GRIP_HALF }
          : { along: 'y', from: box.top - 2 * GRIP_HALF, to: box.top + box.height + 2 * GRIP_HALF }
      );
    }
    // Sizes (#4896): the width by the edge that moves, the height by the bottom edge, and an image's size by its
    // bottom corner on the side that moves. Each slides along its edge past what is in its way, an edge's out past the
    // box's corners where the box is too short (or narrow) for it beside the padding handles, its whole target on the
    // page. A centred box's width is the centred handles', but its corner is its own.
    const kind = sizeKind(state, t);
    const sizeW = planSizeWidth(state, t, scope, shown, layout, edges, kind);
    const sizeH = planSizeHeight(state, t, scope, shown, layout, edges);
    // A box whose height its width and a shape of its own give it (a code component's picture, #4900): its bottom edge
    // sets that shape, where nothing else has that edge.
    const ratio = sizeH ? null : planRatio(t, scope, shown, layout, edges);
    const corner = planCorner(
      state,
      t,
      scope,
      shown,
      layout,
      edges,
      kind,
      planSizeWidth(state, t, scope, shown, layout, edges, kind, { corner: true })
    );
    const onPageX = (x: number) => (frame ? Math.max(GRIP_HALF, Math.min(x, frame.width - GRIP_HALF)) : x);
    const onPage = (along: 'x' | 'y', from: number, to: number, half: number) => {
      const size = along === 'x' ? frame?.width : frame?.height;
      return size === undefined ? { along, from, to } : { along, from: Math.max(from, half), to: Math.min(to, size - half) };
    };
    const bottom = box.top + box.height;
    /** Whole-pixel steps up to `most`, and `most` itself: where the keyboard steps a size. */
    const sizeStops = (most: number, from = 0) => [
      ...new Set([...Array.from({ length: Math.floor(most / WIDTH_STEP) + 1 }, (_, k) => k * WIDTH_STEP), most].filter((v) => v >= from))
    ];
    if (sizeW) {
      const grow = sizeW.side === 'right' ? 1 : -1;
      const edgeX = sizeW.side === 'right' ? box.left + box.width : box.left;
      const measure = sizeW.property === 'maxWidth';
      put(
        {
          id: `layout-size-width-${sizeW.side}`,
          kind: 'size',
          label: sizeW.label,
          where: `${sizeW.side} edge`,
          property: sizeW.property,
          axis: 'x',
          // A box its container centres moves both edges: each is marked.
          bands: (sizeW.factor === 2 ? [box.left, box.left + box.width] : [edgeX]).map((x) => ({
            left: x,
            top: box.top,
            width: 0,
            height: box.height
          })),
          scale: measure ? 'width' : null,
          start: sizeW.start,
          rest: said([sizeW.property], sizeW.start, 'width'),
          dir: grow,
          now: Math.round(sizeW.start),
          least: sizeW.least,
          most: Math.round(sizeW.most),
          amount: sizeW.start,
          // A max width's page-width styles too, as the centred handles step through them, from its min width up.
          stopsAt: (stops) =>
            [...new Set([...(measure ? spaceScale(stops).map((x) => x.px) : []), sizeW.least, ...sizeStops(sizeW.most, sizeW.least)])]
              .filter((v) => v >= sizeW.least && v <= sizeW.most)
              .sort((m, n) => m - n),
          travelFor: (px) => ((px - sizeW.start) * z * grow) / sizeW.factor,
          reach: (travel, zm, stops, exact, grid) => {
            const px = draggedSize(sizeW.start, travel * sizeW.factor, zm, grow);
            // Already as narrow as its min width lets it be, a drag inward leaves it as it is, grid or no grid.
            const own = widthSizeValue(sizeW, px, stops, exact);
            if (own.keep) return own;
            // Its moving edge on a column's edge where one is near (#4901); a max width out at its container's width as
            // the drag's own rules leave it there.
            const on =
              grid && !exact
                ? widthGridValue(grid, border, sizeW.start, sizeW.side, sizeW.factor, px, {
                    least: Math.min(sizeW.start, Math.max(sizeW.least, floor)),
                    most: sizeW.most,
                    ...(sizeW.property === 'maxWidth' ? { full: (at: number) => widthSizeValue(sizeW, at, stops, exact) } : {})
                  })
                : null;
            return on ?? own;
          },
          decls: (v) => sizeDecls(sizeW.property, v),
          media: previewMedia(scope),
          unchanged: stored(sizeW.property, sizeW.start, true),
          text: (v) => gridWidthLabel(v, dragLabel)
        },
        { x: onPageX(edgeX), y: box.top + Math.min(box.height / 4, 40) },
        onPage('y', box.top - 2 * LONG_HALF, bottom + 2 * LONG_HALF, LONG_HALF)
      );
    }
    if (sizeH) {
      put(
        {
          id: 'layout-size-height-bottom',
          kind: 'size',
          label: sizeH.label,
          where: 'bottom edge',
          property: sizeH.property,
          axis: 'y',
          bands: [{ left: box.left, top: bottom, width: box.width, height: 0 }],
          scale: null,
          start: sizeH.start,
          rest: said([sizeH.property], sizeH.start, 'space'),
          dir: 1,
          now: Math.round(sizeH.start),
          least: Math.round(sizeH.floor ?? (sizeH.property === 'height' ? 1 : 0)),
          most: Math.round(Math.max(sizeH.start, HEIGHT_MOST)),
          amount: sizeH.start,
          stopsAt: () => sizeStops(Math.max(sizeH.start, HEIGHT_MOST), sizeH.floor ?? (sizeH.property === 'height' ? 1 : 0)),
          // A box its container centres top to bottom moves both edges: the bottom half as far as it grows.
          // ...until it is the tallest of a row that grows with it, from where its bottom follows the pointer.
          travelFor: (px) => heightTravel(sizeH, px) * z,
          reach: (travel, zm, _stops, exact) =>
            heightSizeValue(sizeH, Math.max(0, heightAtTravel(sizeH, travel / (zm > 0 ? zm : 1))), exact),
          decls: (v) => sizeDecls(sizeH.property, v),
          media: previewMedia(scope),
          unchanged: stored(sizeH.property, sizeH.start, true),
          text: dragLabel
        },
        // A quarter along from its left, clear of a corner and of an Add button three quarters along.
        { x: box.left + box.width / 4, y: inside(bottom, bottom, frame?.height) },
        onPage('x', box.left - 2 * LONG_HALF, box.left + box.width + 2 * LONG_HALF, LONG_HALF)
      );
    }
    if (ratio) {
      const { w: w0, h: h0 } = ratio.start;
      const most = Math.max(h0, Math.min(ratio.tall.most, HEIGHT_MOST));
      const least = Math.max(1, Math.min(h0, Math.ceil(ratio.tall.least)));
      const text = ratioLabel(ratio);
      put(
        {
          id: 'layout-size-ratio-bottom',
          kind: 'size',
          label: ratio.label,
          where: 'bottom edge',
          property: ratio.property,
          axis: 'y',
          bands: [{ left: box.left, top: bottom, width: box.width, height: 0 }],
          scale: null,
          start: h0,
          rest: text({ value: '', px: h0, height: h0 }),
          dir: 1,
          now: Math.round(h0),
          least,
          most: Math.round(most),
          amount: h0,
          // The common shapes' heights at its width, and whole steps between.
          stopsAt: () =>
            [...new Set([...SHAPES.map((x) => Math.round(w0 / x.ratio)), ...sizeStops(most, least)])]
              .filter((v) => v >= least && v <= most)
              .sort((m, n) => m - n),
          travelFor: (px) => ((px - h0) * z) / ratio.factor,
          reach: (travel, zm, _stops, exact) => ratioDragValue(ratio, draggedSize(h0, travel * ratio.factor, zm, 1), exact),
          decls: (v) => sizeDecls(ratio.property, v),
          media: previewMedia(scope),
          // Unchanged where it shows as tall as it was, or writes the shape stored (4/3 for 400/300).
          unchanged: (v) => Math.abs(v.px - h0) < 0.5 || sameShape(v.value, shownSpacing(state, t, shown, [ratio.property]), NaN),
          text
        },
        // A quarter along from its left, as a height's edge is.
        { x: box.left + box.width / 4, y: inside(bottom, bottom, frame?.height) },
        onPage('x', box.left - 2 * LONG_HALF, box.left + box.width + 2 * LONG_HALF, LONG_HALF)
      );
    }
    if (corner) {
      const { side, factor, property } = corner.width;
      const grow = side === 'right' ? 1 : -1;
      const { w: w0, h: h0 } = corner.start;
      const cx = side === 'right' ? box.left + box.width : box.left;
      const at = { x: onPageX(cx), y: inside(bottom, bottom, frame?.height) };
      const same = (prop: string, value: StyleValue, px: number, from: number) =>
        spacingUnchanged(storedSpacing(t, scope, prop), value, px, from);
      put(
        {
          id: `layout-size-corner-${side}`,
          kind: 'corner',
          label: 'Size',
          where: `bottom ${side} corner`,
          property,
          axis: 'x',
          bands: [
            { left: cx, top: box.top, width: 0, height: box.height },
            { left: box.left, top: bottom, width: box.width, height: 0 }
          ],
          scale: null,
          start: w0,
          rest: cornerLabel({ value: '', px: w0, height: h0 }),
          dir: grow,
          now: Math.round(w0),
          least: corner.least,
          most: corner.most,
          amount: w0,
          stopsAt: () => [...new Set([corner.least, ...sizeStops(corner.most, corner.least)])].sort((m, n) => m - n),
          travelFor: (px) => ((px - w0) * z * grow) / factor,
          // From the keyboard its shape is kept: the width steps, and the height follows.
          reach: (travel, zm, _stops, exact) => {
            const w = draggedSize(w0, travel * factor, zm, grow);
            return cornerDragValue(corner, w, (w * h0) / w0, exact, false);
          },
          reach2: (dx, dy, zm, exact, free) => {
            const r = cornerReach(corner, dx, dy, zm, free);
            return cornerDragValue(corner, r.w, r.h, exact, free);
          },
          decls: (v) => sizeDecls(property, v),
          media: previewMedia(scope),
          // A shape left unset is unchanged where the size keeps the shape it showed.
          unchanged: (v) =>
            same(property, v.value, v.px, w0) &&
            (v.also ?? []).every((a) => {
              if (a.property === 'height') return same('height', a.value, v.height ?? 0, h0);
              return sameShape(a.value, shownSpacing(state, t, shown, [a.property]), w0 / h0);
            }),
          text: cornerLabel,
          free: corner.free !== null
        },
        at,
        // On the corner; failing that, just along either edge from it.
        onPage('y', bottom - 2 * GRIP_HALF, bottom + 2 * GRIP_HALF, GRIP_HALF),
        [{ prefer: at, slide: onPage('x', cx - 2 * GRIP_HALF, cx + 2 * GRIP_HALF, GRIP_HALF) }]
      );
    }
    // A component's edges last, so the part's own handles on the same side keep their places: each slides along its side
    // (its band) to where it is clear of them, and is not drawn where there is no room.
    for (const g of trail) put(g, g.at, edgeSlide(g));
    // The handle being dragged goes first, where it is shown: across its drag where it was pressed, along it where its
    // gutter or edge is now (a divider stepped from the keyboard moves along the box's top). Padding and margin keep
    // clear of it, then the rest, in order (dividers, gaps, widths).
    const held = dragged;
    const mine = held ? wanted.find((w) => w.grip.id === held.id) : undefined;
    let heldAt: { x: number; y: number } | null = null;
    if (held && mine) {
      // Kept on its gutter's stretch, which an item spanning the rest may move as the drag resizes it.
      const was = held.axis === 'x' ? held.at.y : held.at.x;
      const { slide } = [mine, ...(mine.also ?? [])].find((o) => was >= o.slide.from && was <= o.slide.to) ?? mine;
      const keep = (v: number) => Math.max(slide.from, Math.min(v, slide.to));
      // A corner goes with its corner, both ways.
      heldAt =
        held.kind === 'corner'
          ? { ...mine.prefer }
          : held.axis === 'x'
            ? { x: mine.prefer.x, y: keep(held.at.y) }
            : { x: keep(held.at.x), y: mine.prefer.y };
    }
    const reserved = heldLayout(heldAt);
    placeSpacing(reserved);
    const placed: Spot[] = [
      ...reserved,
      ...avoid.map((a): Spot => ({ ...a, axis: 'x', kind: 'add' })),
      ...out.map((g): Spot => ({ ...g.at, axis: g.axis, kind: g.kind }))
    ];
    if (mine && heldAt) out.push({ ...mine.grip, at: heldAt });
    // The canvas's Add buttons are drawn over the handles, so a size handle keeps clear of them too.
    const addSpots = adds.map((a): Spot => ({ x: a.left, y: a.top, axis: 'x', kind: 'add' }));
    for (const w of wanted) {
      if (w === mine) continue;
      const options = [{ prefer: w.prefer, slide: w.slide }, ...(w.also ?? [])];
      const first = (taken: Spot[]) =>
        options.reduce<Spot | null>(
          (got, o) => got ?? freeSpot(taken, { ...o.prefer, axis: w.grip.axis, kind: w.grip.kind }, o.slide),
          null
        );
      // A size handle keeps clear of every Add button the canvas draws over it; the rest keep clear of the selection's
      // own where there is room, and sit under one rather than not at all.
      const at =
        w.grip.kind === 'size' || w.grip.kind === 'corner'
          ? first([...placed, ...addSpots])
          : (first(placed) ?? first(placed.filter((p) => p.kind !== 'add')));
      if (!at) continue;
      placed.push(at);
      out.push({ ...w.grip, at: { x: at.x, y: at.y } });
    }
    // From the keyboard the held handle is placed first but listed in its own place, so Tab order never changes.
    if (drag.current?.keyboard) {
      const rank = new Map(
        [...out.filter((g) => g.kind === 'padding' || g.kind === 'margin'), ...wanted.map((w) => w.grip)].map((g, i) => [g.id, i])
      );
      out.sort((m, n) => (rank.get(m.id) ?? 0) - (rank.get(n.id) ?? 0));
    }
    return out;
  };
  const grips = allGrips(target);

  // Measured as the handles appear, and again each time the page shows a new revision while no drag is held (a change
  // to the site styles a scale is made of shows on the page only then: a page still behind it would answer with the
  // old sizes), and once a drag ends, so the handles' ranges follow the styles while idle. A drag measures again as it
  // starts, in case the box's size changed since.
  const scales = [...new Set(grips.flatMap((g) => (g.scale ? [g.scale] : [])))];
  const scaleKey = scales.map((s) => `${s}:${groupSignature(state, SCALE_GROUP[s])}`).join('\n');
  const holding = live !== null;
  const [, remeasured] = useState(0);
  useEffect(() => {
    if (holding || drag.current || pageBehind()) return;
    let on = true;
    void Promise.all(scales.map(measure)).then(() => on && !drag.current && remeasured((n) => n + 1));
    return () => {
      on = false;
    };
  }, [scaleKey, applied, holding]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Note whether the pointer has gone far enough to be a drag; its travel along the handle's axis. */
  const advance = (d: Drag): number => {
    const travel = d.grip.axis === 'y' ? d.at.y - d.y : d.at.x - d.x;
    // A corner moves either way.
    const far = d.grip.reach2 && !d.keyboard ? Math.max(Math.abs(d.at.x - d.x), Math.abs(d.at.y - d.y)) : Math.abs(travel);
    if (far >= DRAG_START) d.moved = true;
    return travel;
  };

  /** Work out where a drag has got to and show it on the page. False while there is nothing to show yet. */
  const place = (d: Drag): boolean => {
    const travel = advance(d);
    // Snapped values wait for the page to say how large its site styles are.
    if (!d.moved || (!d.stops && !d.at.exact)) return false;
    // A corner dragged by the pointer follows it both ways; from the keyboard it steps along its axis.
    const v =
      d.grip.reach2 && !d.keyboard
        ? d.grip.reach2(d.at.x - d.x, d.at.y - d.y, d.zoom, d.at.exact, d.at.free)
        : (d.grip.share || d.grip.edge) && d.at.share !== undefined
          ? { value: d.at.share, px: d.at.share }
          : d.grip.reach(travel, d.zoom, d.stops ?? [], d.at.exact, d.keyboard ? null : gridNow.current);
    if (!v) {
      // Nowhere this drag can go (a column with no share left): the page goes back, and a release saves nothing.
      if (d.value && !d.value.keep) post('spacingPreview', { drag: d.id, clear: true });
      d.value = null;
      return false;
    }
    // Preview shows the page as saved: a drag let go just before it shows nothing there.
    if ((!d.value || !!d.value.keep !== !!v.keep || !sameWrites(d.value, v)) && getState().mode === 'edit')
      post(
        'spacingPreview',
        v.keep
          ? { drag: d.id, clear: true }
          : { drag: d.id, desc: d.desc, media: d.grip.media, decls: d.grip.decls(v), weight: d.grip.weight }
      );
    d.value = v;
    return true;
  };

  /** Show where the drag in progress has got to, on the page and in the HUD. */
  const update = () => {
    const d = drag.current;
    if (!d) return;
    // "Was" is the value when the drag began: the handles' own words follow the page as the preview changes it.
    const say = (text: string) =>
      setLive({ id: d.grip.id, text, was: d.grip.rest, exact: d.at.exact, free: d.at.free && !!d.grip.free, keyboard: d.keyboard });
    // A value that leaves the box as it is (a max width dragged out past its container) reads as what it shows.
    if (place(d)) say(d.value!.keep ? d.grip.rest : d.grip.text(d.value!));
    // Somewhere it cannot go: the HUD says nothing will be saved, as the page shows.
    else if (d.moved && !d.value && (d.stops || d.at.exact)) say('No change');
    else say(d.grip.rest);
  };

  edgeAnswered.current = (grip: EdgeGrip) => {
    if (drag.current?.grip.edge === grip && !drag.current.keyboard) update();
  };

  /** End the drag: listeners off, the pointer let go. What the page shows is the caller's to keep or put back. */
  const release = (): Drag | null => {
    const d = drag.current;
    if (!d) return null;
    drag.current = null;
    d.stop();
    if (d.raf) cancelAnimationFrame(d.raf);
    if (d.el.isConnected && d.el.hasPointerCapture(d.pointer)) d.el.releasePointerCapture(d.pointer);
    onDragging(false);
    setLive(null);
    return d;
  };

  /** Put the page back as it was and save nothing. */
  const cancel = () => {
    const d = release();
    if (d) post('spacingPreview', { drag: d.id, clear: true });
  };

  /**
   * Save the drag as one edit, and hand what the page shows over to it once the page has it. A release before the
   * page has said how large its site styles are waits for that, so the edit is where the pointer let go.
   */
  const finish = async (d: Drag) => {
    const clear = () => post('spacingPreview', { drag: d.id, clear: true });
    advance(d);
    if (d.moved && !d.stops && !d.at.exact) await d.measured;
    place(d);
    // An edge let go while the page is still saying where its side goes finishes closing in on the pointer first, so
    // what is saved is what the pointer reached: two seconds at most, and no longer than the page says something new.
    // No other drag begins meanwhile (from there the save is any handle's).
    const edge = d.grip.edge;
    if (edge && !d.keyboard && d.moved) {
      edgeSettling = true;
      try {
        // Let go while its first tries went unanswered: asked again at once, not when the pointer next moves.
        if (!edge.tries.ready && edge.tries.busy === null) void edge.retry();
        const until = Date.now() + 2000;
        while (edge.tries.busy !== null && Date.now() < until) {
          const busy = edge.tries.busy;
          const learned = await Promise.race([
            busy,
            new Promise<boolean>((r) => setTimeout(() => r(false), Math.max(0, until - Date.now())))
          ]);
          // Solved again on what has been said, a reply queued behind one that learned nothing included.
          place(d);
          if (!learned) break;
        }
      } finally {
        edgeSettling = false;
      }
    }
    // From the keyboard, a step goes by value: once the session's own tries show nothing moves the side (a style that
    // pins it came since the handle was drawn), there is nothing to save.
    // No other drag begins meanwhile.
    if (edge && d.keyboard && d.moved) {
      edgeSettling = true;
      try {
        if (edge.tries.busy !== null) await Promise.race([edge.tries.busy, new Promise((r) => setTimeout(r, 2000))]);
      } finally {
        edgeSettling = false;
      }
      if (edge.tries.ready && (edge.tries.elsewhere || !edgeMoves(edge.tries.samples))) return clear();
    }
    const { property } = d.grip;
    const v = d.value;
    // A click, or a drag that ends on what is saved already, changes nothing.
    if (!d.moved || !v || v.keep || d.grip.unchanged(v) || getState().snapshot?.workspaceKey !== d.opening) return clear();
    // Dragged from spacing the page measured before a save it had not shown yet: the value was read from the old page.
    if (d.behind || pageBehind()) return clear();
    try {
      const st = getState().snapshot?.state;
      const { owner, nodeId, partId } = d.target;
      // The part dragged, when it is not the placement itself: "Set vertical padding for Panel in Call to action on Home".
      const label = st
        ? forLabel(st, `Set ${d.grip.label.toLowerCase()}`, refTo(owner, nodeId), partName(st, owner, nodeId, partId))
        : `Set ${d.grip.label.toLowerCase()}`;
      // A grid item's start edge sets its start and span, and a corner's other style (a height or a shape) goes with
      // it: one edit, which one Undo takes back.
      const writes = d.grip.ops ? d.grip.ops(v.value) : [{ property, value: v.value }, ...(v.also ?? [])];
      if (!writes.length) return clear();
      const r = await commitOps(
        writes.map((w) => spacingOp(d.target, d.scope, w.property, w.value)),
        label,
        undefined,
        d.revision
      );
      if (r?.ok) post('spacingPreview', { drag: d.id, handoff: r.revision });
      else clear();
    } catch {
      clear();
    }
  };

  const begin = (e: React.PointerEvent<HTMLDivElement>, drawn: Grip) => {
    if (e.button !== 0 || drag.current || edgeSettling) return;
    e.preventDefault();
    e.stopPropagation();
    const s = getState();
    const st = s.snapshot?.state;
    // Read again now: the card's reach may have been chosen in the inspector since this was drawn.
    const own = st ? ownTarget(st) : null;
    const found = st ? allGrips(own).find((g) => g.id === drawn.id) : undefined;
    // Held where it was drawn, which may have slid along its edge into view, so it stays under the pointer.
    const grip = found && { ...found, at: drawn.at };
    const t = grip?.target ?? own;
    if (!st || !t || !grip || !s.snapshot) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    // Escape reaches the editor, not a page that had the keyboard.
    focusCanvas();
    const id = Math.random().toString(36).slice(2);
    const move = (ev: PointerEvent) => {
      const d = drag.current;
      if (d?.pointer !== ev.pointerId) return;
      d.at = { x: ev.clientX, y: ev.clientY, exact: ev.altKey, free: ev.shiftKey };
      if (!d.raf)
        d.raf = requestAnimationFrame(() => {
          d.raf = 0;
          update();
        });
    };
    const up = (ev: PointerEvent) => {
      const d = drag.current;
      if (d?.pointer !== ev.pointerId) return;
      d.at = { x: ev.clientX, y: ev.clientY, exact: ev.altKey, free: ev.shiftKey };
      release();
      // Followed as a save from here, so closing the project or saving waits for it.
      trackApply(finish(d).then(() => ({ ok: true })));
    };
    const lost = (ev: PointerEvent) => {
      if (drag.current?.pointer === ev.pointerId) cancel();
    };
    const key = (ev: KeyboardEvent) => {
      const d = drag.current;
      if (!d) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        cancel();
      } else if (ev.key === 'Alt' && d.at.exact !== (ev.type === 'keydown')) {
        // Holding or letting go of Alt switches between exact values and the snapped ones where the pointer is.
        d.at = { ...d.at, exact: ev.type === 'keydown' };
        update();
      } else if (ev.key === 'Shift' && d.at.free !== ev.shiftKey) {
        // Holding or letting go of Shift frees a corner's shape, or locks it again, where the pointer is (held while
        // either Shift key is).
        d.at = { ...d.at, free: ev.shiftKey };
        update();
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', lost);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', key, true);
    el.addEventListener('lostpointercapture', lost);
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', lost);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('keyup', key, true);
      el.removeEventListener('lostpointercapture', lost);
    };
    const d: Drag = {
      id,
      pointer: e.pointerId,
      el,
      grip,
      target: t,
      scope,
      x: e.clientX,
      y: e.clientY,
      zoom,
      stops: grip.scale ? current(grip.scale) : [],
      at: { x: e.clientX, y: e.clientY, exact: e.altKey, free: e.shiftKey },
      moved: false,
      value: null,
      raf: 0,
      // A change for every card shows on every card (a code placement's part on every item it is shown for).
      desc: grip.desc ?? everyDesc(t),
      measured: Promise.resolve(),
      revision: s.snapshot.revision,
      opening: s.snapshot.workspaceKey,
      behind: pageBehind(),
      keyboard: false,
      stop
    };
    drag.current = d;
    // Asked before the drag's preview is posted (at once), so the page answers for itself as it is.
    grip.edge?.fresh();
    if (grip.scale)
      d.measured = measure(grip.scale).then((stops) => {
        d.stops = stops;
        if (drag.current === d) update();
      });
    onDragging(true);
    // Until it moves, the readout says what the box has now, by its site style's name where it has one.
    setLive({ id: grip.id, text: grip.rest, was: grip.rest, exact: e.altKey, free: e.shiftKey && !!grip.free, keyboard: false });
  };

  /**
   * Begin adjusting a focused handle from the keyboard: a drag with no pointer, moved by the arrow keys. It previews
   * on the page as a drag does, and is saved as one edit on Enter or when focus leaves the handle; Escape puts the
   * page back.
   */
  const beginKeys = (el: HTMLElement, drawn: Grip): Drag | null => {
    if (drag.current || edgeSettling) return null;
    const s = getState();
    const st = s.snapshot?.state;
    const own = st ? ownTarget(st) : null;
    const found = st ? allGrips(own).find((g) => g.id === drawn.id) : undefined;
    // Stepped from where it was drawn, which may have slid along its edge into view, not from where the box alone
    // would put it (perhaps off the canvas).
    const grip = found && { ...found, at: drawn.at };
    const t = grip?.target ?? own;
    if (!st || !t || !grip || !s.snapshot) return null;
    const d: Drag = {
      id: Math.random().toString(36).slice(2),
      pointer: -1,
      el,
      grip,
      target: t,
      scope,
      x: grip.at.x,
      y: grip.at.y,
      zoom,
      stops: grip.scale ? current(grip.scale) : [],
      at: { x: grip.at.x, y: grip.at.y, exact: false, free: false },
      // Changed only once a key has moved it: a key that goes nowhere leaves nothing to save.
      moved: false,
      value: null,
      raf: 0,
      desc: grip.desc ?? everyDesc(t),
      measured: Promise.resolve(),
      revision: s.snapshot.revision,
      opening: s.snapshot.workspaceKey,
      behind: pageBehind(),
      keyboard: true,
      stop: () => undefined
    };
    drag.current = d;
    // Asked before the first step shows anything.
    grip.edge?.fresh();
    if (grip.scale)
      d.measured = measure(grip.scale).then((stops) => {
        d.stops = stops;
      });
    onDragging(true);
    return d;
  };

  /** Where a value sits along its scale: pixels, or a divider's first column's share of its pair. */
  const amountOf = (g: Grip, v: DragValue | null): number | null => {
    if (!v) return null;
    if (g.kind !== 'split' || !g.split || g.share) return v.px;
    const shares = gridTemplateShares(v.value);
    const i = Number(g.id.slice('layout-split-'.length));
    return shares && shares[i] + shares[i + 1] > 0 ? shares[i] / (shares[i] + shares[i + 1]) : null;
  };

  /**
   * Step a keyboard adjustment `times` stops in `way` (1 larger, -1 smaller; for a divider, its first column), or to
   * the end that way (`times` Infinity): to the next site style, width step or clean split, or with `exact` the next
   * whole pixel (or percent). The value is placed where the pointer would put it, so the drag's own rules (a width's
   * magnet, a split's rounding) decide what is shown and saved, as they do for a drag.
   */
  const step = async (el: HTMLElement, drawn: Grip, way: 1 | -1, times: number, exact: boolean) => {
    const d = drag.current ?? beginKeys(el, drawn);
    if (!d || !d.keyboard) return;
    if (!d.stops && d.grip.scale) await d.measured;
    if (drag.current !== d) return;
    const g = d.grip;
    const stops = d.stops ?? [];
    // A code component's split steps by whole shares, within its variable's bounds (shared/part-variables.ts).
    const split = g.kind === 'split' && !g.share;
    const unit = split ? 0.01 : 1;
    // Where it can go: a divider keeps each column a share; a max width stays within its container; padding and gaps
    // stop at none; a margin can go below none in exact pixels, as a drag can. Exact steps go past the largest style.
    // A width, and a size, keep within what their container gives them (a height within a tall screen's).
    const bounded = g.kind === 'width' || g.kind === 'size' || g.kind === 'corner' || !!g.share || !!g.edge;
    const lo = split ? MIN_SPLIT : bounded ? g.least : g.kind === 'margin' && exact ? -Infinity : 0;
    const hi = split ? 1 - MIN_SPLIT : bounded ? g.most : exact ? Infinity : Math.max(g.most, g.amount);
    const ends = times === Infinity;
    // A step is placed where the pointer would put it, so the drag's own rules (a width's magnet, a split's rounding)
    // decide what is shown and saved, as they do for a drag. An end goes straight there, whichever way the value is
    // now: none, or the largest site style (kept as that style); a divider's ends exactly; a width its container's.
    // A split's divider steps share by share (Home and End to its bounds), by value: its place on the page only shows it.
    // An edge steps by its variable's own steps (Home and End to its ends), by value: the page then shows where it puts
    // the side, which the handle follows.
    if (g.share || g.edge) {
      const from = typeof d.value?.value === 'number' ? d.value.value : g.now;
      const to = g.edge
        ? stepEdgeValue(g.edge.spec, from, way, times)
        : ends
          ? way > 0
            ? g.most
            : g.least
          : Math.min(g.most, Math.max(g.least, from + way * times));
      if (to === from) {
        if (!d.moved) release();
        return;
      }
      d.moved = true;
      const travel = g.travelFor(to);
      d.at =
        g.axis === 'y'
          ? { x: d.x, y: d.y + travel, exact: true, free: false, share: to }
          : { x: d.x + travel, y: d.y, exact: true, free: false, share: to };
      update();
      return;
    }
    const exactly = ends ? split : exact;
    const reached = (amount: number) => amountOf(g, g.reach(g.travelFor(amount), d.zoom, stops, exactly));
    const past = (a: number | null, from: number) => a !== null && (way > 0 ? a > from + 1e-6 : a < from - 1e-6);
    const list = g.stopsAt(stops);
    let now = amountOf(g, d.value) ?? g.amount;
    let target: number | null = ends
      ? way > 0
        ? split
          ? 1 - MIN_SPLIT
          : bounded
            ? g.most
            : Math.max(...list)
        : split
          ? MIN_SPLIT
          : bounded
            ? g.least
            : 0
      : null;
    for (let n = 0; n < (ends ? 0 : times); n++) {
      // The candidates that way, nearest first; the first the drag's rules do not pull back is taken.
      const ahead = exact
        ? [Math.round(now / unit) * unit + way * unit]
        : way > 0
          ? list.filter((v) => v > now + 1e-6)
          : list.filter((v) => v < now - 1e-6).reverse();
      const next = ahead.map((v) => Math.min(hi, Math.max(lo, v))).find((v) => past(reached(v), now));
      if (next === undefined) break;
      target = next;
      now = reached(next)!;
    }
    // A width's end is its container's width: a page-width style where one fills it, else that many whole pixels
    // (not rounded to a width step).
    const endExact = ends && bounded && target !== null ? !g.reach(g.travelFor(target), d.zoom, stops, false)?.stop : exactly;
    // An end that would save what is set already (compared as a setting, so a pixel size the largest style matches
    // is still bound to that style) changes nothing. One that leaves the box as it is goes there only to take back a
    // change still pending.
    const ended = ends && target !== null ? g.reach(g.travelFor(target), d.zoom, stops, endExact) : null;
    const same =
      !!ended &&
      (ended.keep
        ? !d.value || !!d.value.keep
        : d.value
          ? sameStyleValue(d.value.value, ended.value) && !!d.value.keep === !!ended.keep
          : g.unchanged(ended));
    // Nowhere to go: a session this key began is let go at once, so the pointer can still take the handle.
    if (target === null || same) {
      if (!d.moved) release();
      return;
    }
    const travel = g.travelFor(target);
    d.moved = true;
    const ex = ends ? endExact : exactly;
    d.at = g.axis === 'y' ? { x: d.x, y: d.y + travel, exact: ex, free: false } : { x: d.x + travel, y: d.y, exact: ex, free: false };
    update();
  };

  /** Save a keyboard adjustment, as a drag released. */
  const saveKeys = () => {
    if (!drag.current?.keyboard) return;
    const d = release();
    if (d) trackApply(finish(d).then(() => ({ ok: true })));
  };

  const keyDown = (e: React.KeyboardEvent<HTMLDivElement>, g: Grip) => {
    const k = e.key;
    const keying = !!drag.current?.keyboard;
    const done = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (k === 'Escape' && keying) return (done(), cancel());
    // A focused handle's readout goes with the first Escape, focus staying; the next reaches the editor.
    if (k === 'Escape' && !drag.current && focused === g.id && !quiet) return (done(), setQuiet(true));
    if (k === 'Enter' && keying) return (done(), saveKeys());
    // A divider moves the way the arrow points; a value grows with Up or Right, as a slider does.
    const way: Record<string, [1 | -1, number]> = {
      ArrowUp: [1, 1],
      ArrowRight: [1, 1],
      ArrowDown: [-1, 1],
      ArrowLeft: [-1, 1],
      PageUp: [1, 3],
      PageDown: [-1, 3],
      End: [1, Infinity],
      Home: [-1, Infinity]
    };
    const w = way[k];
    if (!w || e.metaKey || e.ctrlKey || (drag.current && !keying)) return;
    done();
    // A divider moves the way the arrow points: on a right-to-left page its first column is on the right.
    // A code component's split, by its first part's side: the part on the left grows as the divider goes right.
    if (g.kind === 'split' && (k === 'ArrowLeft' || k === 'ArrowRight'))
      return void step(e.currentTarget, g, (w[0] * (g.share ? g.dir : rtl ? -1 : 1)) as 1 | -1, 1, e.altKey);
    if (g.kind === 'split' && (k === 'ArrowUp' || k === 'ArrowDown')) return;
    // An edge moves the way the arrow points across its side, the value growing the way its component says; the arrows
    // along the side do nothing. Page Up and Down, Home and End go by value, as on a slider.
    if (g.edge && k.startsWith('Arrow')) {
      const arrows: Record<string, 1 | -1> = g.axis === 'x' ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 };
      const across = arrows[k];
      if (across) void step(e.currentTarget, g, (across * g.dir) as 1 | -1, 1, false);
      return;
    }
    // A grid item's edge moves the way the arrow points along it, a track at a time; the arrows across it do nothing.
    if (g.kind === 'span' && k.startsWith('Arrow')) {
      const arrows: Record<string, 1 | -1> = g.axis === 'x' ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 };
      const along = arrows[k];
      if (along) void step(e.currentTarget, g, (along * g.dir) as 1 | -1, 1, false);
      return;
    }
    void step(e.currentTarget, g, w[0], w[1], e.altKey);
  };

  // Whatever takes the handles away (another selection, size, zoom or page; the frame restarting) ends the drag.
  useEffect(() => () => cancel(), []); // eslint-disable-line react-hooks/exhaustive-deps
  // The grid shown or hidden, or Snap turned on or off, while the pointer holds a handle still: the page, the readout
  // and what a release saves follow it at once (#4901).
  // Keyed by the grid's lines, as the canvas lays it out again on each render.
  const gridKey = snapGrid ? [snapGrid.left, snapGrid.width, snapGrid.gutter, snapGrid.columns.length].join() : '';
  useEffect(() => {
    if (drag.current && !drag.current.keyboard) update();
  }, [gridKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // The handle being dragged stays while its own preview moves things about (a stack wrapping onto another line can
  // take its gutter away), so the pointer it holds is not lost.
  // It is drawn first, so React never moves its element (a moved element loses the pointer it holds), whatever the
  // others do.
  const dragged = drag.current?.grip;
  // Each handle where it can be pressed, in the part of the page the canvas shows and off a header over the selection,
  // as the selection's outline is: slid along its own edge to where its whole target shows, or left out where none of
  // that edge does, so no handle floats on something it doesn't belong to. The one the pointer holds stays where it is,
  // so the pointer is not dropped; one stepped from the keyboard slides with the rest, so it never steps out of sight
  // while part of its edge shows. One with keyboard
  // focus whose edge has gone out of sight (scrolled under the header or off the canvas) stays only until focus is
  // handed to the selection's toolbar (below), never left focused where it can't be seen. Slid along its edge, a handle
  // also keeps clear of the canvas's Add buttons, which are drawn over it and would take its press, and of the handles
  // already placed; where its edge has no such place in sight, it keeps clear of the header alone, as before.
  const focusedGrip =
    typeof document === 'undefined' ? null : document.activeElement?.closest('.ov-space-handle')?.getAttribute('data-testid');
  let focusLost = false;
  const targetOf = (g: { at: { x: number; y: number }; kind: HandleKind; axis: 'x' | 'y' }) => {
    const { hx, hy } = hitHalves(g);
    return { left: g.at.x - hx, top: g.at.y - hy, width: hx * 2, height: hy * 2 };
  };
  const addCovers = adds.map((a) => targetOf({ at: { x: a.left, y: a.top }, kind: 'add', axis: 'x' }));
  // The one the pointer holds stays where it is, so the rest keep off it from the start.
  const taken = dragged && !drag.current?.keyboard ? grips.filter((g) => g.id === dragged.id).map(targetOf) : [];
  const reachable = !view
    ? grips
    : grips.flatMap((g) => {
        if (g.id === dragged?.id && !drag.current?.keyboard) return [g];
        const ys = g.bands.length ? g.bands : [box];
        const slide =
          g.kind === 'corner'
            ? null
            : g.axis === 'x'
              ? { along: 'y' as const, from: Math.min(...ys.map((r) => r.top)), to: Math.max(...ys.map((r) => r.top + r.height)) }
              : { along: 'x' as const, from: Math.min(...ys.map((r) => r.left)), to: Math.max(...ys.map((r) => r.left + r.width)) };
        let at = reachableClearOf(g.at, hitHalves(g), view, slide, [...addCovers, ...taken], g.kind);
        // A margin handle also keeps off the words beside the selection, where it would otherwise stand on the next
        // element's text (#6725); with nowhere clear of them it is left out, unless it is held or has keyboard focus,
        // which keep it where it would be without them, so a change is never cut short.
        if (at && g.kind === 'margin' && nearbyText.length) {
          const clear = clearOfText(at, hitHalves(g), view, slide, [...addCovers, ...taken], nearbyText);
          if (clear) at = clear;
          else if (g.id !== focusedGrip && g.id !== dragged?.id) return [];
        }
        // An edge with no clear place in sight is left out rather than drawn over another handle's target.
        // Within half a pixel, as the placement allows.
        const covers = (r: Rect) =>
          [...addCovers, ...taken].some(
            (o) =>
              r.left + 0.5 < o.left + o.width &&
              o.left + 0.5 < r.left + r.width &&
              r.top + 0.5 < o.top + o.height &&
              o.top + 0.5 < r.top + r.height
          );
        if (at && g.kind === 'edge' && g.id !== focusedGrip && covers(targetOf({ ...g, at }))) return [];
        if (at) {
          const shown = at === g.at ? g : { ...g, at };
          taken.push(targetOf(shown));
          return [shown];
        }
        if (g.id !== focusedGrip && g.id !== dragged?.id) return [];
        if (g.id === focusedGrip) focusLost = true;
        return [g];
      });
  const shownDragged = dragged ? (reachable.find((g) => g.id === dragged.id) ?? dragged) : null;
  // From the keyboard the handles keep their order, so Tab goes on from the one adjusted; a pointer holds no capture there.
  const held = !shownDragged
    ? reachable
    : drag.current?.keyboard
      ? reachable.some((g) => g.id === shownDragged.id)
        ? reachable
        : [...reachable, shownDragged]
      : [shownDragged, ...reachable.filter((g) => g.id !== shownDragged.id)];
  // A focused handle whose edge went out of sight hands the keyboard to the selection's toolbar, which always shows
  // beside the selection (or, without one, to the canvas, which draws its own focus): leaving the handle saves a step
  // from the keyboard as it always does, and the handle then goes with the rest of its edge.
  useLayoutEffect(() => {
    if (!focusLost) return;
    const canvas = document.querySelector<HTMLElement>(CANVAS_KEYS) ?? document.querySelector<HTMLElement>('main.canvas');
    (selectionToolbarStop(canvas ?? document) ?? canvas)?.focus({ preventScroll: true });
  });
  // A handle pointed at is described over one with keyboard focus (whose ring stays); a readout put away with Escape
  // stays away for that handle, pointed at or focused, until focus moves.
  const hotShown = hot && !(quiet && hot === focused) ? hot : null;
  const activeId = live?.id ?? hotShown ?? (quiet ? null : focused);
  const active = held.find((g) => g.id === activeId);

  // The readout's size, measured once drawn, places it: beside its handle on whichever side keeps it on the page and
  // clear of the box a divider or max width measures.
  useLayoutEffect(() => {
    const el = hudRef.current;
    // From its parts, on one line or two, so either size is known whichever it is drawn as: the value line and the
    // hint (its text, without the rule that divides it from the value on one line).
    if (!el) return;
    const main = el.querySelector<HTMLElement>('.main');
    const hintEl = el.querySelector<HTMLElement>('.hint');
    if (!main) return;
    const stacked = el.classList.contains('stacked');
    const hint = hintEl ? hintEl.offsetWidth - (stacked ? 0 : HINT_RULE) : 0;
    const size = { w: 16 + main.offsetWidth + (hint ? HINT_GAP + hint : 0), h: main.offsetHeight + 4, hint };
    if (size.w !== hudSize.w || size.h !== hudSize.h || size.hint !== hudSize.hint) setHudSize(size);
  });
  // A pointed-at readout goes with Escape, as the page's other hover labels do, without moving the pointer.
  const hovering = !live && !!hotShown && hotShown !== focused;
  useEffect(() => {
    if (!hovering) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setHot(null);
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [hovering]);
  useEffect(() => () => clearTimeout(leaving.current), []);
  const stay = () => clearTimeout(leaving.current);
  const leave = (id: string) => {
    clearTimeout(leaving.current);
    leaving.current = window.setTimeout(() => setHot((v) => (v === id ? null : v)), 600);
  };

  if (!held.length && !live) return null;
  const fw = frame?.width ?? Infinity;
  const fh = frame?.height ?? Infinity;
  // Across, the part of the page in view; or, for a readout wider than that (a phone at a small zoom), the part of the
  // canvas in view, pasteboard and all, so its value and its Enter and Escape are read in full beside the page rather
  // than wrapped over the handle being adjusted.
  const pageAcross = { left: Math.max(0, view?.left ?? 0), right: Math.min(fw, view?.right ?? fw) };
  const pageRoom = pageAcross.right - pageAcross.left;
  const across =
    pasteboard && hudSize.w + 2 * HUD_INSET > pageRoom && pasteboard.right - pasteboard.left > pageRoom ? pasteboard : pageAcross;
  const hudMaxW = across.right - across.left - 2 * HUD_INSET;
  /**
   * Where the readout goes: the first place, in the handle's own order, that is on the page and off what the handle
   * measures. A padding handle with room keeps it in its own band; otherwise it goes outside the selected box on the
   * handle's side, then beside the handle. A place along a row slides along it to stay on the page before it is given
   * up. Failing all, just under or over the handle, past its focus ring, so the readout never covers what it adjusts.
   * "On the page" is the part the canvas shows (`view`), off a header that stays in view there, as for the handles
   * themselves: a handle slid into sight at the canvas's edge keeps its value and its Enter and Escape in sight too.
   */
  const hudAt = (g: Grip): { left: number; top: number; stacked: boolean } => {
    const { w: wide, h: high, hint } = hudSize;
    // Two lines, the hint under the value: narrower, for a place that is deep enough but not wide enough. Wider than
    // the room across even so, every place takes it on two lines, as it is then drawn.
    const tall = { w: Math.max(wide - HINT_GAP - hint, hint + 16), h: high + 22 };
    const cramped = !!hint && wide > hudMaxW;
    let w = wide;
    let h = high;
    const { x, y } = g.at;
    type Spot = { left: number; top: number; slide: 'x' | 'y'; stacked?: boolean };
    // Overlay pixels between the handle's centre and the readout beside it: past its target and focus ring each way.
    const { hx, hy } = hitHalves(g);
    const offX = hx + 10;
    const offY = hy + 6;
    const right: Spot = { left: x + offX, top: y - h / 2, slide: 'y' };
    const left: Spot = { left: x - offX - w, top: y - h / 2, slide: 'y' };
    const below: Spot = { left: x - w / 2, top: y + offY, slide: 'x' };
    const above: Spot = { left: x - w / 2, top: y - offY - h, slide: 'x' };
    const overBox: Spot = { left: x - w / 2, top: box.top - 8 - h, slide: 'x' };
    const underBox: Spot = { left: x - w / 2, top: box.top + box.height + 8, slide: 'x' };
    const leftOfBox: Spot = { left: box.left - 8 - w, top: y - h / 2, slide: 'y' };
    const rightOfBox: Spot = { left: box.left + box.width + 8, top: y - h / 2, slide: 'y' };
    // Inside its own band, beside the handle on the side away from the box's edge, where the band is deep enough.
    const band =
      g.kind === 'padding'
        ? g.bands.find((r) => (g.axis === 'y' ? r.top <= y && y <= r.top + r.height : r.left <= x && x <= r.left + r.width))
        : undefined;
    const inBand: Spot[] = !band
      ? []
      : g.axis === 'y'
        ? [
            ...(band.top + band.height - y >= offY + h + 4 ? [below] : []),
            ...(y - band.top >= offY + h + 4 ? [above] : []),
            // In the band's own row, beside the handle, where the band is at least the readout's height: on one line,
            // or on two where only that fits beside it.
            ...(band.height >= h + 8
              ? [right, left].map((p) => ({ ...p, top: Math.max(band.top + 4, Math.min(p.top, band.top + band.height - 4 - h)) }))
              : []),
            ...(hint && band.height >= tall.h + 8
              ? [
                  {
                    left: x + offX,
                    top: Math.max(band.top + 4, Math.min(y - tall.h / 2, band.top + band.height - 4 - tall.h)),
                    slide: 'y' as const,
                    stacked: true
                  },
                  {
                    left: x - offX - tall.w,
                    top: Math.max(band.top + 4, Math.min(y - tall.h / 2, band.top + band.height - 4 - tall.h)),
                    slide: 'y' as const,
                    stacked: true
                  }
                ]
              : [])
          ]
        : band.width >= w + 16
          ? [{ left: band.left + band.width / 2 - w / 2, top: y + offY, slide: 'y' as const }]
          : [];
    // Just past its own focus ring on the box's outer side: where a keyboard adjustment's readout stays near the
    // focus readout it replaces, rather than crossing to the far side of the box.
    const RING_OFF = hy + 9;
    const pastRing: Spot = { left: x - w / 2, top: y - RING_OFF - h, slide: 'x' };
    const pastRingBelow: Spot = { left: x - w / 2, top: y + RING_OFF, slide: 'x' };
    // Side padding: inside the box's own top padding, which holds no content, when it is deep enough.
    const { padding: pd, border: bd } = spacing;
    const strip: Spot[] =
      pd.top * z >= high + 8
        ? [
            {
              left: g.where === 'left' ? box.left + bd.left * z + 8 : box.left + box.width - bd.right * z - 8 - w,
              top: box.top + bd.top * z + (pd.top * z - high) / 2,
              slide: 'x'
            }
          ]
        : [];
    const order: Record<string, Spot[]> = {
      'padding top': [...inBand, ...(live?.keyboard ? [pastRing] : []), overBox, right, left, underBox],
      'padding bottom': [...inBand, ...(live?.keyboard ? [pastRingBelow] : []), underBox, right, left, overBox],
      'padding left': [...inBand, ...strip, leftOfBox, overBox, underBox, below],
      'padding right': [...inBand, ...strip, rightOfBox, overBox, underBox, below],
      // Beside the handle, drawn toward the box, so it sits in the space the margin makes rather than on what follows.
      'margin top': [{ ...right, top: y - 4 }, { ...left, top: y - 4 }, right, left, above],
      'margin bottom': [{ ...right, top: y - h + 4 }, { ...left, top: y - h + 4 }, right, left, below],
      'gap x': [underBox, overBox, below, above],
      'gap y': [rightOfBox, leftOfBox, overBox, underBox, right, left],
      'width left': [leftOfBox, overBox, underBox, below],
      'width right': [rightOfBox, overBox, underBox, below],
      'size left': [leftOfBox, overBox, underBox, below],
      'size right': [rightOfBox, overBox, underBox, below],
      'size bottom': [underBox, right, left, overBox],
      'corner bottom': [underBox, below, right, left, overBox],
      split: [overBox, underBox, below],
      'span left': [leftOfBox, overBox, underBox, below],
      'span right': [rightOfBox, overBox, underBox, below],
      'span bottom': [underBox, rightOfBox, leftOfBox, below]
    };
    const key = g.kind === 'split' ? 'split' : g.kind === 'gap' ? `gap ${g.axis}` : `${g.kind} ${g.where.split(' ')[0]}`;
    const spots = order[key] ?? [right, left, below, above];
    const shown = {
      left: across.left,
      top: Math.max(0, view?.top ?? 0),
      right: across.right,
      bottom: Math.min(fh, view?.bottom ?? fh)
    };
    const covers = view?.covers ?? [];
    const clampX = (l: number) => Math.max(shown.left + HUD_INSET, Math.min(l, shown.right - HUD_INSET - w));
    const clampY = (t: number) => Math.max(shown.top + HUD_INSET, Math.min(t, shown.bottom - HUD_INSET - h));
    // Never over its own handle and focus ring. At rest, never over another handle either: the readout would hide
    // it, and a pointed-at one (which takes the pointer) would block it. During a drag the others cannot be used.
    const keep = [
      { at: g.at, rx: hx + 5, ry: hy + 5 },
      ...(live
        ? []
        : held
            .filter((o) => o.id !== g.id)
            .map((o) => {
              const { hx: rx, hy: ry } = hitHalves(o);
              return { at: o.at, rx, ry };
            }))
    ];
    const clear = (at: { left: number; top: number }) =>
      keep.every(({ at: o, rx, ry }) => o.x + rx <= at.left || o.x - rx >= at.left + w || o.y + ry <= at.top || o.y - ry >= at.top + h);
    const covered = (at: { left: number; top: number }) =>
      covers.some((c) => c.left < at.left + w && c.left + c.width > at.left && c.top < at.top + h && c.top + c.height > at.top);
    const onPage = (at: { left: number; top: number }) =>
      at.left >= shown.left + HUD_INSET &&
      at.top >= shown.top + HUD_INSET &&
      at.left + w <= shown.right - HUD_INSET &&
      at.top + h <= shown.bottom - HUD_INSET &&
      !covered(at);
    // A place along a row slides along it, to stay on the page and then to step round a handle or a header in the way.
    const along = (p: Spot) => {
      const base = p.slide === 'x' ? clampX(p.left) : clampY(p.top);
      const steps = [
        ...keep.flatMap(({ at: o, rx, ry }) => (p.slide === 'x' ? [o.x + rx + 4, o.x - rx - 4 - w] : [o.y + ry + 4, o.y - ry - 4 - h])),
        ...covers.flatMap((c) => (p.slide === 'x' ? [c.left + c.width + 4, c.left - 4 - w] : [c.top + c.height + 4, c.top - 4 - h]))
      ];
      return [base, ...steps.sort((m, n) => Math.abs(m - base) - Math.abs(n - base))].map((v) =>
        p.slide === 'x' ? { left: v, top: p.top } : { left: p.left, top: v }
      );
    };
    for (const p of spots) {
      const stacked = !!p.stacked || cramped;
      w = stacked ? tall.w : wide;
      h = stacked ? tall.h : high;
      for (const at of along(p)) if (onPage(at) && clear(at)) return { ...at, stacked };
    }
    w = cramped ? tall.w : wide;
    h = cramped ? tall.h : high;
    // Nowhere off the content: by the handle, kept on the page and clear of the handles.
    for (const p of [below, above, right, left])
      for (const at of along({ ...p, left: clampX(p.left), top: clampY(p.top) }))
        if (onPage(at) && clear(at)) return { ...at, stacked: cramped };
    // Nowhere on the page clear of everything: just under its handle or just over it, past its focus ring, so the
    // handle being adjusted always shows. Off a header where either is; else on whichever side has more of the page.
    const under = { left: clampX(x - w / 2), top: y + offY };
    const over = { left: clampX(x - w / 2), top: y - offY - h };
    const fits = (at: { top: number }) => at.top >= shown.top + HUD_INSET && at.top + h <= shown.bottom - HUD_INSET;
    const pick =
      [under, over].find((at) => fits(at) && !covered(at)) ??
      [under, over].find((at) => !covered(at)) ??
      (shown.bottom - y >= y - shown.top ? under : over);
    return { ...pick, stacked: cramped };
  };
  // While dragging: the value it has got to, what it was, and how to get exact values. At rest, pointed at or
  // focused: its name and value now, and how to change it.
  const peek = !live && active ? (focused === active.id && !quiet ? 'focus' : 'hover') : null;
  const moved = !!live && live.text !== live.was;
  const hudPlace = active && (live || peek) ? hudAt(active) : null;
  const exactKey = active?.kind === 'split' ? 'any split' : 'exact pixels';
  return (
    <>
      {live &&
        active?.area &&
        drag.current?.value &&
        (() => {
          const r = active.area(drag.current.value.value);
          return r && <div className="ov-space-band span-area" style={r} aria-hidden="true" data-testid="span-area" />;
        })()}
      {/* The column grid line a width or divider snapped to (#4901), the height of the page, in frame pixels at the zoom
          as the grid is drawn. */}
      {live &&
        frame &&
        drag.current?.value?.grid?.lines.map((x, i) => (
          <div
            key={`guide-${i}`}
            className="ov-grid-guide"
            style={{ left: x * z - 1, height: frame.height }}
            aria-hidden="true"
            data-testid="grid-guide"
          />
        ))}
      {active?.bands.map((b, i) => {
        // A side with no space (padding of 0, or a moving edge) is drawn as a line along that edge.
        const edge = b.width < 2 ? { ...b, left: b.left - 1, width: 2 } : b.height < 2 ? { ...b, top: b.top - 1, height: 2 } : null;
        return (
          <div key={`band-${i}`} className={`ov-space-band ${active.kind}${edge ? ' edge' : ''}`} style={edge ?? b} aria-hidden="true" />
        );
      })}
      <div ref={groupRef} className="ov-space-group" role="group" aria-label="Spacing handles">
        {held.map((g) => {
          const keyed = live?.keyboard && live.id === g.id;
          return (
            <div
              key={g.id}
              className={`ov-space-handle ${g.kind} ${g.axis}${g.id === live?.id ? ' active' : ''}`}
              // A split's divider can be taken anywhere along the two parts' height, its grip drawn at the middle.
              style={{ left: g.at.x, top: g.at.y, ...(g.share ? { height: Math.max(24, g.share.line.height * z) } : {}) }}
              data-testid={g.id}
              tabIndex={0}
              role={g.kind === 'split' ? 'separator' : 'slider'}
              aria-label={`${g.label}, ${g.where}`}
              aria-orientation={g.kind === 'split' ? 'vertical' : g.axis === 'y' ? 'vertical' : 'horizontal'}
              aria-valuemin={
                g.kind === 'margin' && keyed && drag.current?.value ? Math.min(g.least, Math.round(drag.current.value.px)) : g.least
              }
              aria-valuemax={g.edge ? g.most : Math.max(g.most, keyed && drag.current?.value ? Math.round(drag.current.value.px) : g.now)}
              aria-valuenow={
                keyed && drag.current?.value
                  ? g.edge
                    ? drag.current.value.px
                    : Math.round(g.kind === 'split' && !g.share ? (amountOf(g, drag.current.value) ?? 0) * 100 : drag.current.value.px)
                  : g.now
              }
              aria-valuetext={keyed ? live!.text : g.rest}
              onPointerDown={(e) => begin(e, g)}
              aria-describedby={
                descId +
                (g.share
                  ? 'share'
                  : g.edge
                    ? 'edge'
                    : g.kind === 'split' || g.kind === 'span'
                      ? g.kind
                      : g.kind === 'corner'
                        ? 'corner'
                        : g.kind === 'size' && !g.scale
                          ? 'size'
                          : 'value')
              }
              onPointerEnter={() => {
                stay();
                setHot(g.id);
              }}
              onPointerLeave={() => leave(g.id)}
              onKeyDown={(e) => keyDown(e, g)}
              onFocus={(e) => {
                setQuiet(false);
                if (e.currentTarget.matches(':focus-visible')) setFocused(g.id);
              }}
              onBlur={() => {
                if (drag.current?.keyboard && drag.current.grip.id === g.id) saveKeys();
                setFocused((v) => (v === g.id ? null : v));
              }}
            />
          );
        })}
        <span id={`${descId}value`} hidden>
          Arrow keys step through the site's styles, {altName} with an arrow by one pixel. Enter saves, Escape cancels.
        </span>
        <span id={`${descId}span`} hidden>
          Arrow keys move the edge to the next grid line. Enter saves, Escape cancels.
        </span>
        <span id={`${descId}split`} hidden>
          Left and right arrow keys move the divider to the next clean split, {altName} with an arrow by one percent. Enter saves, Escape
          cancels.
        </span>
        <span id={`${descId}share`} hidden>
          Left and right arrow keys move the divider a share. Enter saves, Escape cancels.
        </span>
        <span id={`${descId}edge`} hidden>
          Arrow keys move the edge a step. Enter saves, Escape cancels.
        </span>
        <span id={`${descId}size`} hidden>
          Arrow keys step by {WIDTH_STEP} pixels, {altName} with an arrow by one pixel. Enter saves, Escape cancels.
        </span>
        <span id={`${descId}corner`} hidden>
          Arrow keys step the width by {WIDTH_STEP} pixels and keep the shape, {altName} with an arrow by one pixel. Enter saves, Escape
          cancels.
        </span>
      </div>
      {active &&
        hudPlace &&
        // Drawn in the canvas's overlay, outside the page's clip, so a readout placed beside a narrow page still shows.
        portalTo(
          layer,
          <div
            ref={hudRef}
            className={`ov-space-hud${peek ? ` peek ${peek}` : ''}${hudPlace.stacked ? ' stacked' : ''}`}
            // No wider than the room it is placed in (the page, or the canvas beside a narrow one): a long readout wraps
            // rather than running off it. Its own width otherwise, not what is left of the overlay to its right: placed
            // on the pasteboard past a narrow page's edge, it would wrap to a height its place was not chosen for.
            style={{ left: hudPlace.left, top: hudPlace.top, ...(frame ? { width: 'max-content', maxWidth: hudMaxW } : {}) }}
            // Pointed at, it can be moved onto and read; it goes when the pointer leaves both it and its handle.
            {...(peek === 'hover' ? { onPointerEnter: stay, onPointerLeave: () => leave(active.id) } : {})}
            // A pointer drag is announced as it goes; a focused handle announces its own value.
            {...(live && !live.keyboard ? { role: 'status' } : { 'aria-hidden': true })}
            data-testid="spacing-hud"
          >
            <span className="main">
              <span className="what">{active.label}</span>
              <span className="val">{live ? live.text : active.rest}</span>
              {moved && <span className="was">was {live!.was}</span>}
            </span>
            {live && !live.keyboard && !active.share && !active.edge && (
              <span className={`hint${live.exact || live.free ? ' on' : ''}`}>
                {/* A corner whose shape Shift frees says so first. */}
                {active.free &&
                  (live.free ? (
                    'Any shape, '
                  ) : (
                    <>
                      <kbd>Shift</kbd> for any shape,{' '}
                    </>
                  ))}
                {live.exact ? (
                  active.kind === 'split' ? (
                    'Any split'
                  ) : active.free ? (
                    'exact pixels'
                  ) : (
                    'Exact pixels'
                  )
                ) : (
                  <>
                    <kbd>{altName}</kbd> for {exactKey}
                  </>
                )}
              </span>
            )}
            {live?.keyboard && <span className="hint">Enter to save, Esc to cancel</span>}
            {peek === 'focus' && active.kind === 'span' && <span className="hint">Arrow keys move the edge a track</span>}
            {peek === 'focus' && active.share && <span className="hint">Arrow keys move the divider a share</span>}
            {peek === 'focus' && active.edge && <span className="hint">Arrow keys move the edge a step</span>}
            {peek === 'focus' && active.kind !== 'span' && !active.share && !active.edge && (
              <span className="hint">
                Arrow keys, <kbd>{altName}</kbd>+arrow for 1{active.kind === 'split' ? '%' : 'px'}
              </span>
            )}
            {peek === 'hover' && <span className="hint">Drag to change</span>}
          </div>
        )}
    </>
  );
}

/** `node` drawn in `into` where there is one, else where it stands. */
function portalTo(into: HTMLElement | null, node: React.ReactElement) {
  return into ? createPortal(node, into) : node;
}
