import { useEffect, useMemo, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { Tooltip } from '../components/Tooltip';
import { gridHintHandlers } from '../lib/grid-hint';
import { readTrackList, trackShares } from '@shared/grid-tracks';
import { MAX_AREA_TRACKS, gridAreaRects, type GridAreaRect } from '@shared/grid-areas';

/** Where something sits in a grid: its first column and row (from 1) and how many of each it covers. */
export interface GridCover {
  col: [first: number, count: number];
  row: [first: number, count: number];
}

/** The columns a diagram draws, each as its share of the width: from track text, or a count of equal columns. */
export function diagramColumns(text: unknown, count?: unknown): number[] {
  if (typeof text === 'string' && text.trim()) {
    const list = readTrackList(text, 'columns');
    // As many as fit has no count until the page lays it out: drawn as the one track it repeats.
    if (list?.tracks.length) return trackShares(list);
  }
  const n = typeof count === 'number' ? count : typeof count === 'string' ? Number(count) : NaN;
  return Array.from({ length: Number.isInteger(n) && n >= 1 && n <= 24 ? n : 1 }, () => 1);
}

/** How many rows a diagram draws: the template's, at least as many as its areas reach, and at least one. */
export function diagramRows(rows: unknown, areas: GridAreaRect[], measured = 0): number {
  const listed = typeof rows === 'string' && rows.trim() ? (readTrackList(rows, 'rows')?.tracks.length ?? 0) : 0;
  return Math.max(1, listed, measured, ...areas.map((a) => a.rowEnd));
}

/** Where an area sits, in words: "Column 1, row 1", "Columns 1 to 2, rows 1 to 2". */
export function areaPlace(r: { columnStart: number; columnEnd: number; rowStart: number; rowEnd: number }): string {
  const span = (a: number, b: number) => (a === b ? `${a}` : `${a} to ${b}`);
  return `${r.columnStart === r.columnEnd ? 'Column' : 'Columns'} ${span(r.columnStart, r.columnEnd)}, ${r.rowStart === r.rowEnd ? 'row' : 'rows'} ${span(r.rowStart, r.rowEnd)}`;
}

export const coverPlace = (c: GridCover) =>
  areaPlace({ columnStart: c.col[0], columnEnd: c.col[0] + c.col[1] - 1, rowStart: c.row[0], rowEnd: c.row[0] + c.row[1] - 1 });

export const areasOf = (value: unknown): GridAreaRect[] => gridAreaRects(value);

/**
 * A grid drawn small (#5940): its columns in proportion, numbered across the top, its rows numbered down the side, each
 * named area as one labelled region over the cells it covers, and the cells no area takes outlined. The grid's own
 * Inspector opens an area from it; a grid item's assigns one, and outlines the cells the item covers. Areas are
 * ordinary buttons in reading order (one tab stop each); a name is always written, so no area is told apart by colour.
 */
export function GridDiagram({
  label,
  columns,
  rows,
  rowSizes,
  areas,
  active,
  cover,
  inherited,
  areaAction,
  onArea,
  onCell,
  onAim,
  hint,
  footer
}: {
  label: string;
  columns: number[];
  rows: number;
  /** The rows' heights as the page lays them out, where it measured them: drawn in proportion, within limits. */
  rowSizes?: number[];
  areas: GridAreaRect[];
  /** The area that is open (the grid's) or chosen (an item's). */
  active?: string | null;
  /** The cells a selected item covers, outlined over the areas. */
  cover?: GridCover | null;
  /** Showing what comes through from elsewhere: drawn quieter. */
  inherited?: boolean;
  /** What pressing an area does, for its accessible name: "Edit" opens it, "Place in" assigns it. */
  areaAction?: 'open' | 'assign';
  onArea?: (name: string) => void;
  /** The area pointed at or focused, or null as it is left: for saying what pressing it will do. */
  onAim?: (name: string | null) => void;
  /** Pressing a cell no area takes (a pointer shortcut for Add area, which stays the keyboard's way in). */
  onCell?: (row: number, column: number) => void;
  /** The map is the page's layout at the previewed size: pointing at an area outlines it on the canvas, in the selected
   *  grid itself (`self`) or the grid around the selected item (`parent`). */
  hint?: 'self' | 'parent' | false;
  footer?: ReactNode;
}) {
  const hints = useMemo(() => gridHintHandlers(hint || 'self'), [hint]);
  useEffect(() => hints.clear, [hints]);
  useEffect(() => {
    if (!hint) hints.clear();
  }, [hint, hints]);
  // The canvas hint and the aim, on pointer and focus alike.
  const aimed = (a: GridAreaRect) => {
    const h = hint ? hints.on(a) : null;
    return {
      onPointerEnter: () => (h?.onPointerEnter(), onAim?.(a.name)),
      onPointerLeave: () => (h?.onPointerLeave(), onAim?.(null)),
      onFocus: () => (h?.onFocus(), onAim?.(a.name)),
      onBlur: () => (h?.onBlur(), onAim?.(null))
    };
  };
  useEffect(() => () => onAim?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  const cols = columns.length ? columns : [1];
  const taken = new Set<string>();
  for (const a of areas)
    for (let r = a.rowStart; r <= a.rowEnd; r++) for (let c = a.columnStart; c <= a.columnEnd; c++) taken.add(`${r}:${c}`);
  const width = Math.max(cols.length, ...areas.map((a) => a.columnEnd), cover ? cover.col[0] + cover.col[1] - 1 : 0);
  rows = Math.max(rows, cover ? cover.row[0] + cover.row[1] - 1 : 0);
  const shares = Array.from({ length: width }, (_, i) => cols[i] ?? 1);
  // Never narrower than a target: a dense grid scrolls sideways rather than shrinking its cells past use.
  const template = shares.map((s) => `minmax(24px, ${Math.round(s * 1000) / 1000}fr)`).join(' ');
  // Rows as tall as the page makes them relative to the shortest, from 32px up to twice that.
  const least = rowSizes?.length === rows ? Math.min(...rowSizes.filter((h) => h > 0)) : 0;
  const rowTemplate =
    least > 0 && rowSizes
      ? rowSizes.map((h) => `minmax(${Math.round(Math.min(64, Math.max(32, (32 * h) / least)))}px, auto)`).join(' ')
      : `repeat(${rows}, minmax(32px, auto))`;
  const empty: Array<[number, number]> = [];
  for (let r = 1; r <= rows; r++) for (let c = 1; c <= width; c++) if (!taken.has(`${r}:${c}`)) empty.push([r, c]);
  const coverMatches =
    !!cover &&
    areas.some(
      (a) =>
        a.name === active &&
        a.columnStart === cover.col[0] &&
        a.columnEnd === cover.col[0] + cover.col[1] - 1 &&
        a.rowStart === cover.row[0] &&
        a.rowEnd === cover.row[0] + cover.row[1] - 1
    );
  return (
    <div className={`grid-diagram${inherited ? ' is-inherited' : ''}`} role="group" aria-label={label}>
      <div className="grid-diagram-cols" style={{ gridTemplateColumns: template }} aria-hidden="true">
        {shares.map((_, i) => (
          <span key={i}>{i + 1}</span>
        ))}
      </div>
      <div className="grid-diagram-rows" style={{ gridTemplateRows: rowTemplate }} aria-hidden="true">
        {Array.from({ length: rows }, (_, i) => (
          <span key={i}>{i + 1}</span>
        ))}
      </div>
      <div className="grid-diagram-grid" style={{ gridTemplateColumns: template, gridTemplateRows: rowTemplate }}>
        {empty.map(([r, c]) => {
          const key = `${r}:${c}`;
          const style = { gridColumn: c, gridRow: r };
          if (!onCell || r > MAX_AREA_TRACKS || c > MAX_AREA_TRACKS)
            return <span key={key} className="grid-diagram-cell" style={style} aria-hidden="true" />;
          const add = `Add an area at column ${c}, row ${r}`;
          // On a dense map Add area is the keyboard's way in, so the cells add no run of tab stops.
          return (
            <Tooltip key={key} label={add}>
              <button
                type="button"
                tabIndex={empty.length <= 8 ? 0 : -1}
                className="grid-diagram-cell is-open"
                style={style}
                aria-label={add}
                onClick={() => onCell(r, c)}
              >
                <Plus aria-hidden="true" />
              </button>
            </Tooltip>
          );
        })}
        {areas.map((a) => {
          const on = a.name === active;
          const place = areaPlace(a);
          const style = { gridColumn: `${a.columnStart} / ${a.columnEnd + 1}`, gridRow: `${a.rowStart} / ${a.rowEnd + 1}` };
          const body = <span className="grid-diagram-name">{a.name}</span>;
          const className = `grid-diagram-area${on ? ' is-active' : ''}`;
          const where = `${a.name}, ${place.charAt(0).toLowerCase()}${place.slice(1)}`;
          const action = onArea ? `${areaAction === 'assign' ? 'Place in' : 'Edit area'} ${where}` : where;
          return (
            <Tooltip key={a.name} label={action}>
              {onArea ? (
                <button
                  type="button"
                  className={className}
                  style={style}
                  aria-label={action}
                  aria-pressed={areaAction === 'assign' ? on : undefined}
                  aria-expanded={areaAction === 'open' ? on : undefined}
                  data-diagram-area={a.name}
                  {...aimed(a)}
                  onClick={() => onArea(a.name)}
                >
                  {body}
                </button>
              ) : (
                <span className={className} style={style}>
                  {body}
                </span>
              )}
            </Tooltip>
          );
        })}
        {cover && !coverMatches && (
          <span
            className="grid-diagram-cover"
            style={{ gridColumn: `${cover.col[0]} / span ${cover.col[1]}`, gridRow: `${cover.row[0]} / span ${cover.row[1]}` }}
            aria-hidden="true"
          />
        )}
      </div>
      {footer}
    </div>
  );
}
