/**
 * Compare sizes (#5380): the page on the canvas shown at the other screen sizes beside it, each in a passive frame of
 * its own, so a change that works at one width and breaks at another shows at once, without switching the canvas back
 * and forth. Plain functions over widths and room, so the pane, its tests and the toolbar ask the same questions.
 *
 * The frames are measuring frames (MEASURING_SESSION_PREFIX): the canvas's frame stays the only one that selects,
 * edits, keeps the history and speaks to the editor. Each shows the canvas's page as saved, kept up to date by the
 * preview server's own updates, as visitors see it.
 */
import { VIEWPORT_PRESETS, VIEWPORT_PRESET_NAMES } from '@shared/styles';
import { pageCanvasCovered } from './asset-view';
import { designVariationsShown } from './design-variations';
import { CANVAS_MIN } from './layout';

/** The sizes the pane can show, widest first. */
export const COMPARE_SIZES = ['desktop', 'tablet', 'phone'] as const;
export type CompareSize = (typeof COMPARE_SIZES)[number];

/** The room between the pane's cards, and the height of each card's name above its page. */
export const COMPARE_GAP = 12;
export const COMPARE_LABEL = 24;
/** The least height a card's page is drawn at, however many cards share a short pane. */
export const COMPARE_MIN_PAGE = 120;
/** How long a run of page changes settles before the frames follow the last one, so only that one loads. */
export const COMPARE_SETTLE_MS = 200;

/**
 * The sizes shown beside the canvas: Desktop, Tablet and Phone, but for the one the canvas itself shows at exactly
 * that width (the canvas is that size's preview). At Wide desktop or a width of the author's own, all three.
 */
export function comparedSizes(canvasWidth: number): CompareSize[] {
  return COMPARE_SIZES.filter((size) => VIEWPORT_PRESETS[size] !== canvasWidth);
}

/** One card of the pane: its size, the width the page is laid out at, the scale it is drawn at and its page's height. */
export interface CompareCard {
  size: CompareSize;
  name: string;
  /** The width the page is laid out at: the size's own. */
  width: number;
  /** The scale it is drawn at, to fit the pane's width; never above actual size. */
  scale: number;
  /** The frame's own height, in the page's pixels: the card's share of the pane, at that scale. */
  pageHeight: number;
  /** How tall the page is drawn, in the editor's pixels. */
  shownHeight: number;
}

/**
 * The pane's cards laid out in its room (`width` by `height`, inside its padding): each fitted to the width, stacked,
 * sharing the height evenly after their names and the gaps between them, never shorter than COMPARE_MIN_PAGE (the
 * pane scrolls then).
 */
export function compareLayout(sizes: readonly CompareSize[], width: number, height: number): CompareCard[] {
  if (!sizes.length) return [];
  const share = Math.max(COMPARE_MIN_PAGE, (height - COMPARE_GAP * (sizes.length - 1)) / sizes.length - COMPARE_LABEL);
  return sizes.map((size) => {
    const w = VIEWPORT_PRESETS[size];
    const scale = width > 0 ? Math.min(1, width / w) : 1;
    const shownHeight = Math.floor(share);
    return { size, name: VIEWPORT_PRESET_NAMES[size], width: w, scale, pageHeight: Math.ceil(shownHeight / scale), shownHeight };
  });
}

/** Where the canvas's frame says it arrived, as the store keeps it (State.canvasAt). */
export interface CanvasArrival {
  opening: string;
  url: string;
  /** The address as the browser has it: encoded, with any query. */
  path: string;
  /** Whether the page answered an error there: the same address working later is a new arrival, loaded again. */
  error: boolean;
}

/** A site address: one path from the site's root, never another host's (`//host`). */
const siteAddress = (a: unknown): a is string => typeof a === 'string' && a.startsWith('/') && !a.startsWith('//');

/**
 * Where the canvas is after its frame says it arrived at `path` (the readable path it reports), or at `address` (the
 * address as the browser has it, encoded and with its query, sent when it says more: a loader can show something else
 * for a query), and whether the page answered an `error` there, on the preview server at `url`, in the opening
 * `opening`: the same object when nothing changed, so the store is not written for a page reported again. Nothing new
 * is noted without an opening, a server or an address of the site.
 */
export function canvasArrival(
  was: CanvasArrival | null,
  opening: string | null,
  url: string | null,
  path: string,
  address?: unknown,
  error = false
): CanvasArrival | null {
  if (!opening || !url || !siteAddress(path)) return was;
  const at = siteAddress(address) ? address : path;
  if (was && was.opening === opening && was.url === url && was.path === at && was.error === error) return was;
  return { opening, url, path: at, error };
}

/**
 * The address the pane's frames load: where the canvas last arrived, while that was in this opening on the preview
 * server running now; else none, and the pane shows no page rather than one of another project or server. `reload`
 * counts the reloads a live session's host asked for, so the same address loads again after one.
 */
export function compareTarget(
  at: CanvasArrival | null,
  opening: string | null,
  url: string | null,
  reload = 0
): { key: string; src: string; url: string; opening: string; error: boolean } | null {
  if (!at || !opening || !url || at.opening !== opening || at.url !== url) return null;
  const error = !!at.error;
  return { key: JSON.stringify([opening, url, at.path, error, reload]), src: url + at.path, url, opening, error };
}

/**
 * Whether the pane can show beside the canvas now: in the editor, with the canvas in view showing the site's pages
 * (or a post previewed), never under a workspace or Assets widened over it, Design Variations, Component Studio or a
 * theme component opened over it. The author's choice (State.compareSizes) stands meanwhile, and the pane comes back
 * with the canvas.
 */
export function sizeCompareAllowed(
  s: Parameters<typeof pageCanvasCovered>[0] &
    Parameters<typeof designVariationsShown>[0] & {
      screen: string;
      leaving?: unknown;
      definitionMode: { studio?: unknown } | null;
      componentPreview: { opening: string } | null;
    }
): boolean {
  if (s.screen !== 'editor' || s.leaving || !s.snapshot) return false;
  if (pageCanvasCovered(s) || designVariationsShown(s) || s.definitionMode?.studio) return false;
  // A theme component opened from the Components tab, over the canvas (lib/component-open componentPreviewShown).
  return !(s.componentPreview && s.leftTab === 'components' && s.componentPreview.opening === s.snapshot.workspaceKey);
}

/** Whether the pane shows: asked for, and allowed now. */
export const sizeCompareShown = (s: Parameters<typeof sizeCompareAllowed>[0] & { compareSizes: boolean }): boolean =>
  s.compareSizes && sizeCompareAllowed(s);

/**
 * How wide the pane would be with `room` pixels between the rails: about a fifth of it, from 200 to 420px. The side
 * panels give way to it first (Editor hands fitPanels the window less this), as to a narrower window.
 */
export function comparePaneWidth(room: number): number {
  const r = Math.max(0, Math.floor(room));
  return Math.max(200, Math.min(420, Math.round(r * 0.22)));
}

/** The least the pane is drawn at, whatever the canvas is left with. */
export const COMPARE_MIN_PANE = 176;

/**
 * How wide the pane is drawn beside a centre `centre` pixels wide, wanting `want`: what it wants while the canvas keeps
 * CANVAS_MIN beside it; past that, where the side panels are already as narrow as they go, only the room left over,
 * never under COMPARE_MIN_PANE (the canvas gives that last bit), and never more than half the centre.
 */
export function comparePaneRoom(want: number, centre: number): number {
  const c = Math.max(0, Math.floor(centre));
  return Math.min(Math.floor(c / 2), Math.max(COMPARE_MIN_PANE, Math.min(want, c - CANVAS_MIN)));
}
