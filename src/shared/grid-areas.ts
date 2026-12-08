/**
 * Named grid areas (#4599): a grid's `grid-template-areas`, stored as the CSS string itself (`"hero hero" "side main"`),
 * and the rectangles the Inspector edits it as. A grid item takes one of those names as its `grid-area`.
 */

/** The most columns or rows a matrix of areas can have, as many as Column start offers. */
export const MAX_AREA_TRACKS = 12;

/** One named area as 1-based cells, both ends included: column 1 to 2 covers the first two columns. */
export interface GridAreaRect {
  name: string;
  columnStart: number;
  columnEnd: number;
  rowStart: number;
  rowEnd: number;
}

/** The rows of a matrix, each cell an area's name or null for an empty cell (a dot). */
export type AreaMatrix = Array<Array<string | null>>;

/** Words CSS reads as keywords wherever a grid-area name could go, so none can name an area. */
const RESERVED_NAMES = new Set(['auto', 'span', 'none', 'inherit', 'initial', 'unset', 'revert', 'revert-layer', 'default']);
const NAME_RE = /^-?[_a-zA-Z][_a-zA-Z0-9-]*$/;

/** Why `name` cannot name a grid area, or null when it can. */
export function areaNameError(name: string): string | null {
  if (!name) return 'Give the area a name.';
  const shown = name.length > 40 ? `${name.slice(0, 40)}…` : name;
  if (name.includes('.')) return `"${shown}" has a dot, which marks an empty cell. Use letters, digits, hyphens or underscores.`;
  if (!NAME_RE.test(name))
    return `"${shown}" is not an area name. Start with a letter or underscore, then use letters, digits, hyphens or underscores.`;
  if (RESERVED_NAMES.has(name.toLowerCase())) return `"${shown}" is a CSS keyword, so it cannot name an area.`;
  return null;
}

/**
 * A `grid-template-areas` value read into its rows, or why it cannot be: one quoted row per line of the grid, every
 * row as many cells across, each cell a name or a run of dots, and each name's cells one rectangle. `none` has no rows.
 */
export function parseGridAreas(value: string): AreaMatrix | string {
  const s = value.trim();
  if (s === 'none') return [];
  const rows: AreaMatrix = [];
  let rest = s;
  while (rest) {
    const m = /^"([^"]*)"\s*/.exec(rest);
    if (!m) return 'Write each row of areas in double quotes, such as "hero hero" "side main".';
    const cells = m[1].trim().split(/\s+/).filter(Boolean);
    if (!cells.length) return 'A row of areas needs at least one cell.';
    const row: Array<string | null> = [];
    for (const cell of cells) {
      if (/^\.+$/.test(cell)) {
        row.push(null);
        continue;
      }
      const error = areaNameError(cell);
      if (error) return error;
      row.push(cell);
    }
    rows.push(row);
    rest = rest.slice(m[0].length);
  }
  if (!rows.length) return 'Write each row of areas in double quotes, such as "hero hero" "side main".';
  if (rows.length > MAX_AREA_TRACKS) return `Named areas can have at most ${MAX_AREA_TRACKS} rows.`;
  const width = rows[0].length;
  if (width > MAX_AREA_TRACKS) return `Named areas can have at most ${MAX_AREA_TRACKS} columns.`;
  if (rows.some((r) => r.length !== width)) return 'Every row of areas needs the same number of cells.';
  for (const rect of rectsOf(rows)) {
    for (let r = rect.rowStart; r <= rect.rowEnd; r++)
      for (let c = rect.columnStart; c <= rect.columnEnd; c++)
        if (rows[r - 1][c - 1] !== rect.name) return `The "${rect.name}" area is not a rectangle.`;
  }
  return rows;
}

/** Each name's bounding box, in the order the names first appear reading across then down. */
function rectsOf(rows: AreaMatrix): GridAreaRect[] {
  const byName = new Map<string, GridAreaRect>();
  rows.forEach((row, r) =>
    row.forEach((name, c) => {
      if (name === null) return;
      const at = byName.get(name);
      if (!at) byName.set(name, { name, columnStart: c + 1, columnEnd: c + 1, rowStart: r + 1, rowEnd: r + 1 });
      else {
        at.columnStart = Math.min(at.columnStart, c + 1);
        at.columnEnd = Math.max(at.columnEnd, c + 1);
        at.rowStart = Math.min(at.rowStart, r + 1);
        at.rowEnd = Math.max(at.rowEnd, r + 1);
      }
    })
  );
  return [...byName.values()];
}

/** The named areas a `grid-template-areas` value holds, or none when it is not one. */
export function gridAreaRects(value: unknown): GridAreaRect[] {
  if (typeof value !== 'string') return [];
  const rows = parseGridAreas(value);
  return typeof rows === 'string' ? [] : rectsOf(rows);
}

/** The names a `grid-template-areas` value gives its areas. */
export function gridAreaNames(value: unknown): string[] {
  return gridAreaRects(value).map((r) => r.name);
}

/** Whether two areas share a cell. */
const overlaps = (a: GridAreaRect, b: GridAreaRect) =>
  a.columnStart <= b.columnEnd && b.columnStart <= a.columnEnd && a.rowStart <= b.rowEnd && b.rowStart <= a.rowEnd;

/** Why one area cannot be placed among `others`, or null when it can. */
export function gridAreaRectError(rect: GridAreaRect, others: GridAreaRect[]): string | null {
  const name = areaNameError(rect.name);
  if (name) return name;
  if (others.some((o) => o.name === rect.name)) return `Another area is already called "${rect.name}".`;
  const edges: Array<[string, number]> = [
    ['Column start', rect.columnStart],
    ['Column end', rect.columnEnd],
    ['Row start', rect.rowStart],
    ['Row end', rect.rowEnd]
  ];
  for (const [label, n] of edges)
    if (!Number.isInteger(n) || n < 1 || n > MAX_AREA_TRACKS) return `${label} must be a whole number from 1 to ${MAX_AREA_TRACKS}.`;
  if (rect.columnEnd < rect.columnStart) return 'Column end cannot come before Column start.';
  if (rect.rowEnd < rect.rowStart) return 'Row end cannot come before Row start.';
  const hit = others.find((o) => overlaps(rect, o));
  return hit ? `It shares cells with the "${hit.name}" area.` : null;
}

/** Why a set of areas cannot be written, or null when it can. */
export function gridAreasError(rects: GridAreaRect[]): string | null {
  for (let i = 0; i < rects.length; i++) {
    const error = gridAreaRectError(rects[i], rects.slice(0, i));
    if (error) return `${rects[i].name || `Area ${i + 1}`}: ${error}`;
  }
  return null;
}

/**
 * Areas written as `grid-template-areas`: a matrix as wide and tall as the furthest area reaches, its other cells
 * empty. Null for no areas, and for areas that cannot be written (see `gridAreasError`).
 */
export function serializeGridAreas(rects: GridAreaRect[]): string | null {
  if (!rects.length || gridAreasError(rects)) return null;
  const width = Math.max(...rects.map((r) => r.columnEnd));
  const height = Math.max(...rects.map((r) => r.rowEnd));
  const rows: string[][] = Array.from({ length: height }, () => Array.from({ length: width }, () => '.'));
  for (const r of rects)
    for (let y = r.rowStart; y <= r.rowEnd; y++) for (let x = r.columnStart; x <= r.columnEnd; x++) rows[y - 1][x - 1] = r.name;
  return rows.map((row) => `"${row.join(' ')}"`).join(' ');
}

/** A `grid-template-areas` value in the one spelling the stylesheet writes, or null when it is not one. */
export function canonicalGridAreas(value: string): string | null {
  const rows = parseGridAreas(value);
  if (typeof rows === 'string') return null;
  if (!rows.length) return 'none';
  return rows.map((row) => `"${row.map((c) => c ?? '.').join(' ')}"`).join(' ');
}
