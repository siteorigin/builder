/**
 * A grid item's column start, column span and row span dragged on the canvas (#4897): its start and end edges across
 * the grid's columns, its bottom edge down its rows. Which styles each edge writes, the track line a drag snaps to, and
 * what the page shows meanwhile. Pure, for the canvas overlay to drive.
 */
import type { ElementRef, ProjectState, ResponsiveScope, ResponsiveStyles, StyleScope, StyleValue } from '@shared/types';
import { CONTAINER_SCOPES } from '@shared/types';
import { MAX_GRID_TRACKS, MAX_ROW_SPAN, STYLE_PROP_MAP, cascadeStyles } from '@shared/styles';
import type { FrameCell, FrameRect, FrameTrack } from './payload';
import { isGridChild, withChildProps } from './grid-child';
import { beaten, customSets, rulesAt, setsSide, type SpacingTarget } from './spacing-drag';
import { splitMedia, targetLayers } from './layout-drag';

type Size = Exclude<ResponsiveScope, 'base'>;

/** Which edge of the item: where its columns start or end (left and right on a left-to-right page), or its bottom. */
/** The least distance between a bottom edge's stops, in frame pixels, so a row with no height is a stop of its own. */
const ROW_STOP = 16;

export type SpanEdge = 'start' | 'end' | 'bottom';

/** Where the item sits in its grid: the first track it covers (counted from 1) and how many, along one axis. */
export interface SpanPlace {
  first: number;
  count: number;
}

/** What one edge does for a selection: the styles it writes, its name, and where the item sits now. */
export interface SpanPlan {
  edge: SpanEdge;
  /** The style the edge is named after, and every style a drag of it writes. */
  property: 'columnStart' | 'columnSpan' | 'rowSpan';
  writes: Array<'columnStart' | 'columnSpan' | 'rowSpan'>;
  label: string;
  place: SpanPlace;
  /** The tracks along the edge's axis, in track order. */
  tracks: FrameTrack[];
  /** The most tracks the item can cover from the edge that stays. */
  most: number;
  /** Its first track is set, so it stays there as the span changes: an item placed by the grid may move instead. */
  anchored: boolean;
  /** The row gap and the height of a row a span adds, as the page gives them. */
  rowGap: number | null;
  autoRow: number | null;
}

/** The CSS Custom CSS can set each style's line with: a value there beats the named style. A span writes its start
 *  line too (the one Column start gives, or auto), so a start set there is beaten by it in turn. */
const CSS_NAMES: Record<SpanPlan['property'], string[]> = {
  columnStart: ['grid-column', 'grid-column-start', 'grid-area'],
  columnSpan: ['grid-column', 'grid-column-start', 'grid-column-end', 'grid-area'],
  rowSpan: ['grid-row', 'grid-row-start', 'grid-row-end', 'grid-area']
};

/**
 * What dragging one edge of a grid item writes, or null where a drag could not show what it saves: no grid measured
 * around it, a grid of one column (a phone's stacked layout) for the side edges, an edit for another size than the
 * canvas shows (All sizes on a phone, where spans wider or taller than one track do not apply), a grid area placing it,
 * or a value set elsewhere that would keep the edge where it is (one of the size shown under a change for All sizes,
 * a container width's, Custom CSS, or a card's own for a change to every card).
 */
export function planSpan(
  state: ProjectState,
  selection: ElementRef,
  target: SpacingTarget,
  scope: ResponsiveScope,
  shown: Size,
  cell: FrameCell | undefined,
  edge: SpanEdge
): SpanPlan | null {
  if (!cell) return null;
  if (scope === 'base' ? shown === 'phone' : scope !== shown) return null;
  const rows = edge === 'bottom';
  const tracks = rows ? cell.rows : cell.cols;
  if (!rows && tracks.length < 2) return null;
  const layers = targetLayers(state, target);
  const shownStyles = cascadeStyles(layers)[shown] ?? {};
  // Rules the cascade of the size shown leaves out, though the page may apply them: every layer's container widths
  // (which win wherever they hold), and each card's own rules when every card is edited.
  const ruleOf = (styles: ResponsiveStyles | undefined, key: StyleScope): Record<string, StyleValue> =>
    (styles && Object.hasOwn(styles, key) ? styles[key] : undefined) ?? {};
  const cards = target.everyItem && target.items ? Object.values(target.items) : [];
  const unseen = [
    ...[...layers.map((l) => l.styles), ...cards].flatMap((styles) => CONTAINER_SCOPES.map((c) => ruleOf(styles, c))),
    ...cards.flatMap((own) => [ruleOf(own, 'base'), ruleOf(own, shown)])
  ];
  // A grid area places it, there or at the size shown.
  const area = (r: Record<string, StyleValue>) => r.gridArea !== undefined || customSets(r.customCss, ['grid-area']);
  if (shownStyles.gridArea !== undefined || unseen.some(area)) return null;
  // A column start set there is one the saved span keeps but a preview cannot know.
  const startsIt = (r: Record<string, StyleValue>) =>
    r.columnStart !== undefined || customSets(r.customCss, ['grid-column', 'grid-column-start']);
  if (!rows && unseen.some(startsIt)) return null;
  // Full width starts on line 1 whatever start is set: a count in its place lets that start back, so the end edge sets
  // the start it shows too.
  const pinStart = edge === 'start' || (edge === 'end' && shownStyles.columnSpan === 'full');
  const writes: SpanPlan['writes'] = rows ? ['rowSpan'] : pinStart ? ['columnStart', 'columnSpan'] : ['columnSpan'];
  // The inspector offers a grid item's placement even where its design's list leaves it out (withChildProps).
  const offered = withChildProps(target.offered, isGridChild(state, selection, scope), false) ?? [];
  if (!writes.every((p) => offered.includes(p))) return null;
  // Only what the edge writes can keep it where it is: a start of the size shown leaves an end edge's span for All
  // sizes to apply beside it.
  if (writes.some((p) => beaten(target.styles, scope, shown, p, null, p, CSS_NAMES[p]))) return null;
  const cardKeeps = (own: SpacingTarget['styles']) =>
    [rulesAt(own, 'base'), rulesAt(own, shown)].some((r) => writes.some((p) => setsSide(r, p, null, CSS_NAMES[p])));
  if (target.everyItem && target.items && Object.values(target.items).some(cardKeeps)) return null;
  const [first, count] = rows ? cell.row : cell.col;
  // A grid that matches the site's can have more columns than a start or span can name (#4902): an item past them
  // has no edge to drag, and a span stops at the most there can be.
  if (!rows && first + count - 1 > MAX_GRID_TRACKS) return null;
  const most = edge === 'start' ? first + count - 1 : rows ? MAX_ROW_SPAN : Math.min(MAX_GRID_TRACKS, tracks.length - first + 1);
  const property = edge === 'start' ? 'columnStart' : rows ? 'rowSpan' : 'columnSpan';
  // Rows are always placed by the grid (a row span writes no start); columns stay where a start line is set.
  const line = Number(shownStyles.columnStart);
  const lined = shownStyles.columnSpan !== 'full' && Number.isInteger(line) && line >= 1;
  // Not on the line its start sets (an end line in Custom CSS reverses it): a span from there is not one the page shows.
  // A grid that matches the site's holds a start past its columns to its last (#4902): the item shows there.
  const held = line > first && first + count - 1 === tracks.length;
  if (!rows && lined && line !== first && !held) return null;
  const anchored = !rows && (pinStart || lined);
  return {
    edge,
    property,
    writes,
    label: STYLE_PROP_MAP[property]?.label ?? property,
    place: { first, count },
    tracks,
    most,
    anchored,
    rowGap: rows ? cell.rowGap : null,
    autoRow: rows ? cell.autoRow : null
  };
}

/**
 * Where track `i` (from 1) starts and ends along its axis, in frame pixels. Past the last, the rows a span adds: as tall
 * as the grid makes added rows where it says, else as the last row, each a row gap below the one before.
 */
function trackAt(tracks: FrameTrack[], i: number, gap: number | null = null, added: number | null = null): { lo: number; hi: number } {
  if (i <= tracks.length) {
    const [from, size] = tracks[i - 1];
    return { lo: from, hi: from + size };
  }
  const [from, size] = tracks[tracks.length - 1];
  const g = gap ?? (tracks.length > 1 ? Math.max(0, from - (tracks[tracks.length - 2][0] + tracks[tracks.length - 2][1])) : 0);
  const h = added ?? size;
  const lo = from + size + g + (i - tracks.length - 1) * (h + g);
  return { lo, hi: lo + h };
}

/**
 * Where the dragged edge sits along its axis for an item covering `place`, in frame pixels: a column edge on the side
 * of the page it is on (a right-to-left grid's columns start on the right), the bottom of its last row.
 */
export function edgeAt(plan: SpanPlan, place: SpanPlace, rtl: boolean): number {
  const last = trackAt(plan.tracks, place.first + place.count - 1, plan.rowGap, plan.autoRow);
  const first = trackAt(plan.tracks, place.first, plan.rowGap, plan.autoRow);
  if (plan.edge === 'bottom') {
    // Each row a stop of its own: at its bottom, or ROW_STOP below the last where it meets it (a row of no height with
    // no gap above). The preview shows its real size.
    let bottom = first.hi;
    for (let i = place.first + 1; i < place.first + place.count; i++) {
      const hi = trackAt(plan.tracks, i, plan.rowGap, plan.autoRow).hi;
      bottom = hi > bottom + 0.5 ? hi : bottom + ROW_STOP;
    }
    return bottom;
  }
  if (plan.edge === 'end') return rtl ? last.lo : last.hi;
  return rtl ? first.hi : first.lo;
}

/** Where the item sits once the dragged edge covers `count` tracks, the other edge staying where it is. */
export function placeFor(plan: SpanPlan, count: number): SpanPlace {
  const n = Math.max(1, Math.min(plan.most, Math.round(count)));
  const { first, count: was } = plan.place;
  return plan.edge === 'start' ? { first: first + was - n, count: n } : { first, count: n };
}

/**
 * Where a drag of the edge by `travel` frame pixels gets to: the track line nearest the point it was dragged to, of
 * those the edge can reach.
 */
export function spanReach(plan: SpanPlan, travel: number, rtl: boolean): SpanPlace {
  const at = edgeAt(plan, plan.place, rtl) + (Number.isFinite(travel) ? travel : 0);
  // Where edges meet (rows with no height and no gap between), the place it has wins: a step never shrinks it there.
  let best = plan.place;
  let gap = Math.abs(edgeAt(plan, best, rtl) - at);
  for (let n = 1; n <= plan.most; n++) {
    const place = placeFor(plan, n);
    const d = Math.abs(edgeAt(plan, place, rtl) - at);
    if (d < gap - 0.5) {
      best = place;
      gap = d;
    }
  }
  return best;
}

/** The pointer travel along the edge's axis, in frame pixels, that takes the edge to cover `count` tracks. */
export const spanTravel = (plan: SpanPlan, count: number, rtl: boolean): number =>
  edgeAt(plan, placeFor(plan, count), rtl) - edgeAt(plan, plan.place, rtl);

/** A place as a drag's value: its first track and how many it covers. */
export const spanValue = (place: SpanPlace): string => `${place.first} ${place.count}`;

/** The place a drag's value holds; null for anything else. */
export function spanPlaceOf(value: StyleValue): SpanPlace | null {
  const m = typeof value === 'string' ? /^(\d+) (\d+)$/.exec(value) : null;
  return m ? { first: Number(m[1]), count: Number(m[2]) } : null;
}

/** The edits a drag to `place` saves, each a style and its value. */
export function spanWrites(plan: SpanPlan, place: SpanPlace): Array<{ property: string; value: StyleValue }> {
  return plan.writes.map((property) => ({
    property,
    value: String(property === 'columnStart' ? place.first : place.count)
  }));
}

/** Whether a drag to `place` saves nothing: the item covers the tracks it did. */
export const spanUnchanged = (plan: SpanPlan, place: SpanPlace | null): boolean =>
  !!place && place.first === plan.place.first && place.count === plan.place.count;

/**
 * The CSS a preview gives the item: its start line and span as the stylesheet writes them (`grid-column-start`,
 * `grid-column-end: span N`, `grid-row: span N / span N`), so the page's own stylesheet shows the same once saved.
 */
export function spanDecls(plan: SpanPlan, place: SpanPlace): Array<[string, string]> {
  if (plan.edge === 'bottom')
    return [
      ['grid-row-start', `span ${place.count}`],
      ['grid-row-end', `span ${place.count}`]
    ];
  // The start the saved span writes beside it: the line given, or auto (Column start's, as the stylesheet composes it).
  const start = plan.writes.includes('columnStart') || plan.anchored ? String(place.first) : 'auto';
  return [
    ['grid-column-start', start],
    ['grid-column-end', `span ${place.count}`]
  ];
}

/** The media query a preview applies under: for All sizes, tablet up, where a span of more than one track applies. */
export const spanMedia = splitMedia;

/**
 * The readout's words for a place: "Columns 2–5 (4 columns)", "Column 3 (1 column)"; or, for an item the grid places
 * (its rows, or columns with no start set), only how many it covers ("2 rows"), since a longer span may move it.
 */
export function spanText(plan: SpanPlan, place: SpanPlace): string {
  const [one, many] = plan.edge === 'bottom' ? ['Row', 'Rows'] : ['Column', 'Columns'];
  const count = `${place.count} ${(place.count === 1 ? one : many).toLowerCase()}`;
  if (!plan.anchored) return count;
  const last = place.first + place.count - 1;
  const where = place.count === 1 ? `${one} ${place.first}` : `${many} ${place.first}–${last}`;
  return `${where} (${count})`;
}

/**
 * The grid's tracks along the edge's axis as boxes, across the grid's extent the other way, for the drag to show where
 * its lines are; and the area a place covers.
 */
export function trackBoxes(cell: FrameCell, rows: boolean): FrameRect[] {
  const across = rows ? cell.cols : cell.rows;
  const lo = Math.min(...across.map(([f]) => f));
  const hi = Math.max(...across.map(([f, s]) => f + s));
  return (rows ? cell.rows : cell.cols).map(([from, size]) =>
    rows ? { x: lo, y: from, width: hi - lo, height: size } : { x: from, y: lo, width: size, height: hi - lo }
  );
}

/** The box a place covers in the grid, along the edge's axis, as tall or wide as the item's other placement. */
export function spanArea(cell: FrameCell, plan: SpanPlan, place: SpanPlace): FrameRect {
  const span = (tracks: FrameTrack[], first: number, count: number) => {
    const a = trackAt(tracks, first, plan.rowGap, plan.autoRow);
    const b = trackAt(tracks, first + count - 1, plan.rowGap, plan.autoRow);
    return { lo: Math.min(a.lo, b.lo), hi: Math.max(a.hi, b.hi) };
  };
  const rows = plan.edge === 'bottom';
  const c = rows ? span(cell.cols, cell.col[0], cell.col[1]) : span(cell.cols, place.first, place.count);
  const r = rows ? span(cell.rows, place.first, place.count) : span(cell.rows, cell.row[0], cell.row[1]);
  return { x: c.lo, y: r.lo, width: c.hi - c.lo, height: r.hi - r.lo };
}
