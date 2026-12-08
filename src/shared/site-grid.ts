/**
 * The site grid (#4899): the column count sections lay out on at desktop width and the space between those columns,
 * two core tokens every theme defines (CORE_TOKEN_IDS). Neither has a group of its own: a theme files the count with
 * the page widths (`container`) and the gutter with the spacing sizes (`space`). The gutter is a spacing size like any
 * other, offered wherever one is; the count is no length, so it is never offered or taken as one, and its value is a
 * whole number in range. Pure, so the engine, the pack loader and the editor share it.
 */

/** The site's column count, as `--so-grid-columns`. */
export const GRID_COLUMNS = 'grid.columns';
/** The space between the site's columns, as `--so-grid-gutter`. */
export const GRID_GUTTER = 'grid.gutter';
/** The counts a site's grid may have. */
export const GRID_COLUMNS_RANGE = { min: 1, max: 24 } as const;

/** A column count as stored: digits alone, or a whole number, in range; null for anything else. */
export function gridColumnsValue(v: unknown): string | null {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  if (!/^\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  return n >= GRID_COLUMNS_RANGE.min && n <= GRID_COLUMNS_RANGE.max ? String(n) : null;
}

/** Why a value is no column count, for `label`; null when it is one. */
export function gridColumnsError(v: unknown, label = 'Grid columns'): string | null {
  if (gridColumnsValue(v) !== null) return null;
  const shown = typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, 60) : '';
  const { min, max } = GRID_COLUMNS_RANGE;
  return `${shown ? `"${shown}" is not a column count for ${label}.` : `${label} needs a column count.`} Use a whole number from ${min} to ${max}, such as 12.`;
}

/**
 * Whether a site style of `group` can stand for that group's values: in a menu, a property's choices, a drag's scale
 * or a link. The site's column count is filed with the page widths but is no width.
 */
export const isGroupValue = (t: { id: string; group: string }, group: string): boolean => t.group === group && t.id !== GRID_COLUMNS;

/**
 * Whether a style named `id` can be one of `group`'s by its name alone, where no table of the site's styles says what
 * it is: a name starting with the group's (`space.lg`), or the grid gutter as a spacing size.
 */
export const namedInGroup = (id: string, group: string): boolean => id.startsWith(`${group}.`) || (id === GRID_GUTTER && group === 'space');

/**
 * Match site grid (#4902): the Column sizes preset that lays a Grid or Section out on the site's own columns, so its
 * tracks and gutter follow `grid.columns` and `grid.gutter` wherever they change.
 */
export const SITE_GRID_PRESET = 'site';

/**
 * The most of the site's columns each screen size lays out, as the canvas's column grid draws them: all of them on a
 * desktop, no more than 8 on a tablet and 4 on a phone.
 */
export const SITE_GRID_SIZE_CAPS = { phone: 4, tablet: 8, desktop: GRID_COLUMNS_RANGE.max } as const;

/** The site's count at one screen size: its own, capped for that size. */
export const siteGridColumnsAt = (size: keyof typeof SITE_GRID_SIZE_CAPS, own: number): number => Math.min(own, SITE_GRID_SIZE_CAPS[size]);

/**
 * The count at the width a page shows at: tokens.css sets it on a tablet and a phone from the integers it derives for
 * them (`--so-grid-columns-tablet`, `--so-grid-columns-phone`), so the stylesheet needs no math in a repeat() count.
 * Unset on a desktop, where the site's own count applies.
 */
export const GRID_COLUMNS_AT_WIDTH = '--so-grid-columns-at-width';

/** The site's count at the width shown, with the fallbacks an exported page needs without tokens.css. */
export const SITE_GRID_COUNT = `var(${GRID_COLUMNS_AT_WIDTH}, var(--so-grid-columns, 12))`;
/** The column tracks Match site grid writes: as many equal columns as that count. */
export const SITE_GRID_TRACKS = `repeat(${SITE_GRID_COUNT}, minmax(0, 1fr))`;
/**
 * The space between those columns: the site's grid gutter, or its large spacing size, narrowed as the canvas's column
 * grid narrows it when the columns would otherwise have no width left (columnGridLayout): each keeps a pixel.
 */
export const SITE_GRID_GAP = `min(var(--so-grid-gutter, var(--so-space-lg)), calc((100% - ${SITE_GRID_COUNT} * 1px) / max(${SITE_GRID_COUNT} - 1, 1)))`;
