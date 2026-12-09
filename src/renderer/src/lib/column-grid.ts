// The canvas’s column grid (#4514): columns drawn over the page to check what lines up with what at each preview
// width. The editor's own view, never part of the site. Pure and DOM-free, so the unit tests compile it as it is.

import { scopeForWidth } from '@shared/styles';
import { siteGridColumnsAt } from '@shared/site-grid';
import { readNumberDraft } from './number-draft';

/**
 * How the grid is drawn. A null size follows the site, as the page works it out at the width it is previewed at: its
 * widest content (`container.content`) for the max width, the space it keeps between the content and the window's edge
 * (`container.gutter`) for the margin, and its grid (`grid.columns`, `grid.gutter`, #4899) for the count and the
 * gutter between columns. The site's count is its desktop one, so a narrower width takes no more than autoColumns gives it.
 */
export interface ColumnGridSettings {
  columns: number | null;
  gutter: number | null;
  margin: number | null;
  maxWidth: number | null;
  /** A colour as `#rrggbb`. */
  color: string;
  /** How strongly the columns are tinted, in percent. */
  opacity: number;
  /** Each column's number at its top. */
  numbers: boolean;
  /** Whether the canvas's resize and split handles snap to the columns (#4895): kept here for them to read. */
  snap: boolean;
}

export const COLUMN_GRID_DEFAULTS: ColumnGridSettings = {
  columns: null,
  gutter: null,
  margin: null,
  maxWidth: null,
  color: '#ff4d6d',
  opacity: 12,
  numbers: false,
  snap: false
};

/** What each setting may be. A size is in CSS pixels at the page's own scale, whatever the zoom. */
export const COLUMN_GRID_LIMITS = {
  columns: { min: 1, max: 24 },
  gutter: { min: 0, max: 200 },
  margin: { min: 0, max: 400 },
  maxWidth: { min: 200, max: 4000 },
  opacity: { min: 5, max: 100 }
} as const;

type Sized = 'columns' | 'gutter' | 'margin' | 'maxWidth';

/** The most columns a width gets when none is set: 12 on a desktop, 8 on a tablet and 4 on a phone. */
export function autoColumns(width: number): number {
  const size = scopeForWidth(width);
  return size === 'desktop' ? 12 : size === 'tablet' ? 8 : 4;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** One size as kept: a whole number in its range, or null (from the site) for anything else. */
function sizeOf(key: Sized, value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const { min, max } = COLUMN_GRID_LIMITS[key];
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Settings read back from storage, or from a hand edit: whatever is missing or malformed takes its default. */
export function parseColumnGridSettings(raw: unknown): ColumnGridSettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const { min, max } = COLUMN_GRID_LIMITS.opacity;
  return {
    columns: sizeOf('columns', o.columns),
    gutter: sizeOf('gutter', o.gutter),
    margin: sizeOf('margin', o.margin),
    maxWidth: sizeOf('maxWidth', o.maxWidth),
    color: typeof o.color === 'string' && HEX.test(o.color) ? o.color.toLowerCase() : COLUMN_GRID_DEFAULTS.color,
    opacity:
      typeof o.opacity === 'number' && Number.isFinite(o.opacity)
        ? Math.min(max, Math.max(min, Math.round(o.opacity)))
        : COLUMN_GRID_DEFAULTS.opacity,
    numbers: typeof o.numbers === 'boolean' ? o.numbers : COLUMN_GRID_DEFAULTS.numbers,
    snap: typeof o.snap === 'boolean' ? o.snap : COLUMN_GRID_DEFAULTS.snap
  };
}

/** The site's own sizes as the page works them out at the width it is previewed at, in CSS pixels (the count is a
 *  count); null where the page has none (or has not said yet). */
export interface SiteGrid {
  /** `--so-container-content`: the widest the content gets. */
  content: number | null;
  /** `--so-container-gutter`: the space between the content and the window's edge. */
  margin: number | null;
  /** `--so-grid-columns`: how many columns the site lays its sections out on at desktop width. */
  columns: number | null;
  /** `--so-grid-gutter`: the space between two of those columns. */
  gutter: number | null;
}

/** What the grid uses where the site has said nothing: Foundation's content width, and a common margin and gutter. A
 *  theme without a grid of its own gets this gutter, never its page margin: the two are different spaces. */
export const SITE_GRID_FALLBACK = { content: 1200, margin: 24, gutter: 24 } as const;

/**
 * The site's count at `width`: its own, when it has a whole one in range, at desktop widths, and on a tablet or phone
 * no more than autoColumns gives the width, as sections narrow the site's grid there themselves.
 */
export function siteColumns(width: number, own: number | null): number {
  const auto = autoColumns(width);
  const { min, max } = COLUMN_GRID_LIMITS.columns;
  if (own === null || !Number.isInteger(own) || own < min || own > max) return auto;
  // The same caps Match site grid lays a Grid or Section out with (#4902), so the two line up at every width.
  return siteGridColumnsAt(scopeForWidth(width), own);
}

export interface ColumnGridLayout {
  /** The content box the columns fill: from the page's left edge, and its width. */
  left: number;
  width: number;
  /** The space between columns, and each column's left edge and width, from the page's left edge. */
  gutter: number;
  columns: Array<{ left: number; width: number }>;
}

/**
 * Where the columns fall on a page `width` CSS pixels wide, as a site's container lays its content out: centred, as
 * wide as the max width allows within the margins on either side, and shared between the columns with a gutter between
 * each two. A gutter too wide for the columns to show is narrowed until each keeps a pixel; a page narrower than its
 * margins has none.
 */
export function columnGridLayout(width: number, settings: ColumnGridSettings, site: SiteGrid): ColumnGridLayout | null {
  if (!Number.isFinite(width) || width <= 0) return null;
  const fromSite = (v: number | null, fallback: number) => (v !== null && Number.isFinite(v) && v >= 0 ? v : fallback);
  const margin = settings.margin ?? fromSite(site.margin, SITE_GRID_FALLBACK.margin);
  const maxWidth = settings.maxWidth ?? fromSite(site.content, SITE_GRID_FALLBACK.content);
  const count = settings.columns ?? siteColumns(width, site.columns);
  const inner = Math.min(maxWidth, width - 2 * margin);
  if (!(inner > 0) || count < 1) return null;
  const left = (width - inner) / 2;
  const asked = settings.gutter ?? fromSite(site.gutter, SITE_GRID_FALLBACK.gutter);
  const gutter = count > 1 ? Math.max(0, Math.min(asked, (inner - count) / (count - 1))) : 0;
  const col = (inner - gutter * (count - 1)) / count;
  return {
    left,
    width: inner,
    gutter,
    columns: Array.from({ length: count }, (_, i) => ({ left: left + i * (col + gutter), width: col }))
  };
}

/** `#rrggbb` at `alpha` (0 to 1), as `rgb(r g b / a)`: the tint each column is drawn in. */
export function gridFill(color: string, alpha: number): string {
  const n = Number.parseInt(color.slice(1), 16);
  return `rgb(${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255} / ${Math.round(alpha * 1000) / 1000})`;
}

/** The relative luminance of `#rrggbb` (WCAG 2.2), 0 for black to 1 for white. */
function luminance(color: string): number {
  const n = Number.parseInt(color.slice(1), 16);
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => lin(c / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** What the column numbers are written in on a badge of the grid's colour: white, or the editor's near-black ink where
 *  white falls under 4.5:1 and that ink holds it, or else whichever of white and black reads better (a mid grey).
 *  Fixed colours, as everything drawn on the page is. */
export function gridNumberInk(color: string): string {
  const l = luminance(color);
  const white = 1.05 / (l + 0.05);
  if (white >= 4.5) return '#ffffff';
  if ((l + 0.05) / (luminance(GRID_NUMBER_DARK) + 0.05) >= 4.5) return GRID_NUMBER_DARK;
  return white >= (l + 0.05) / 0.05 ? '#ffffff' : '#000000';
}
const GRID_NUMBER_DARK = '#141b2d';

/**
 * What a field's text sets: a whole number in range, null (an empty size follows the site), or why it sets nothing.
 * Opacity always has a value, so an emptied opacity is refused rather than taken as none.
 */
export function readGridField(key: Sized | 'opacity', text: string): { value: number | null } | { problem: string } {
  const { min, max } = COLUMN_GRID_LIMITS[key];
  const r = readNumberDraft(text, { min, max });
  if ('problem' in r) return r;
  if ('empty' in r) return key === 'opacity' ? { problem: `Type a number from ${min} to ${max}.` } : { value: null };
  // Every field keeps a whole number (a count, CSS pixels, a percent): a fraction is refused rather than rounded away.
  if (!Number.isInteger(r.value)) return { problem: `Use a whole number from ${min} to ${max}.` };
  return { value: r.value };
}

/** A colour typed as hex, with or without its `#`: kept as `#rrggbb`, or why it sets nothing. */
export function readGridColor(text: string): { value: string } | { problem: string } {
  const hex = text.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return { problem: 'Use six hex digits, like FF4D6D.' };
  return { value: `#${hex.toLowerCase()}` };
}

/**
 * The site's own values for the grid at the width the page was measured at, as whole numbers: what an empty count or
 * size draws (columnGridLayout), shown in those fields while they are empty. Null while the page has not measured them
 * (the grid is hidden).
 */
export function siteGridValues(
  site: (SiteGrid & { width: number }) | null
): { columns: number; maxWidth: number; margin: number; gutter: number } | null {
  if (!site || !(site.width > 0)) return null;
  const fromSite = (v: number | null, fallback: number) => Math.round(v !== null && Number.isFinite(v) && v >= 0 ? v : fallback);
  return {
    columns: siteColumns(site.width, site.columns),
    maxWidth: fromSite(site.content, SITE_GRID_FALLBACK.content),
    margin: fromSite(site.margin, SITE_GRID_FALLBACK.margin),
    gutter: fromSite(site.gutter, SITE_GRID_FALLBACK.gutter)
  };
}

/**
 * Where the grid's settings popover goes (#4895): under its anchor, kept 8px inside the window, and clear of what it
 * draws over where it can be. Beside the page when the window has room right of it (over the Inspector, never the
 * columns being tuned), or left of it; else beside the canvas's middle rather than over it: right of the middle when there is room
 * there, else left of it, else as near its anchor as the window allows.
 */
export function placeColumnGridPopover(
  anchor: { left: number; right: number; bottom: number },
  width: number,
  windowWidth: number,
  canvas: { left: number; right: number } | null,
  page: { left: number; right: number } | null = null
): { left: number; top: number } {
  const top = anchor.bottom + 6;
  const clamp = (left: number) => Math.max(8, Math.min(left, windowWidth - width - 8));
  const near = clamp(anchor.right - width);
  if (page) {
    const gap = 12;
    if (near >= page.right + gap || near + width <= page.left - gap) return { left: near, top };
    const right = page.right + gap;
    if (right + width <= windowWidth - 8) return { left: right, top };
    const left = page.left - gap - width;
    if (left >= 8) return { left, top };
  }
  if (!canvas) return { left: near, top };
  const middle = (canvas.left + canvas.right) / 2;
  const clear = 24;
  if (near >= middle + clear || near + width <= middle - clear) return { left: near, top };
  const right = Math.max(near, middle + clear);
  if (right + width <= windowWidth - 8) return { left: right, top };
  const left = Math.min(near, middle - clear - width);
  if (left >= 8) return { left, top };
  return { left: near, top };
}

/** What onColumnNumber reads the drawn numbers from: the document, in the editor. */
export interface NumberedRoot {
  querySelectorAll(selector: string): Iterable<{ getBoundingClientRect(): { left: number; right: number; top: number; bottom: number } }>;
}

/** Whether a point in the window falls on one of the column grid's numbers (#4895), as drawn over the canvas. */
export function onColumnNumber(x: number, y: number, root: NumberedRoot): boolean {
  for (const el of root.querySelectorAll('[data-testid="column-grid"] .ov-grid-num')) {
    const r = el.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
  }
  return false;
}
