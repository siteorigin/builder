/**
 * A project's first page as it last rendered (#1766): a picture of the canvas's frame, kept on this computer when the
 * page settles, so the next opening of the project shows it in the outline's place while the preview starts. The
 * picture is of the first screen of the page at the top, in the frame's own layout size, pixel ratio and colour
 * scheme, so the live page takes its place without anything moving. One that would have to be stretched, squeezed or
 * cut to fit the frame as it is drawn now is not shown: the outline is, as for a first opening.
 */

/** The canvas's frame as a picture of it is taken, or would be shown. */
export interface KeptFrame {
  /** The page the frame shows, and its address. */
  pageId: string;
  route: string;
  /** The page's layout size in the frame, in CSS pixels: the canvas's screen width and the frame's height, whole. */
  width: number;
  height: number;
  /** Device pixels per CSS pixel the page is drawn at on screen: the canvas's zoom times the screen's pixel ratio. */
  scale: number;
  /**
   * The screen's own pixel ratio, which the page itself sees (its resolution queries, the image sizes it picks): the
   * canvas's zoom scales the frame from outside, unseen by the page.
   */
  dpr: number;
  /** The colour scheme the page is shown in. */
  scheme: 'light' | 'dark';
}

/**
 * The element of the page the next opening selects again and brings into view (lib/page-place), by its reference's key
 * ('' for none), and whether it shows on the first screen with the page at its top, so bringing it into view moves
 * nothing. A picture is of the page at its top: an opening that would scroll it to its element shows the outline.
 */
export interface KeptPlace {
  key: string;
  fits: boolean;
}

/** A kept picture the opening may show: the frame it was taken of, and the picture itself, by its hash and size. */
export interface KeptPageInfo extends KeptFrame {
  /** The SHA-256 of the picture's bytes, which names it. */
  token: string;
  pixelWidth: number;
  pixelHeight: number;
  /** The page's remembered element when the project closed, when it is known. */
  place?: KeptPlace;
}

/** The largest picture kept: in pixels (a 2560 × 3125 screen), and as a file. */
export const KEPT_MAX_PIXELS = 8_000_000;
export const KEPT_MAX_BYTES = 8 * 1024 * 1024;

const finite = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/** `v` as a frame, when it is one: a page, a whole layout size of a screen, a pixel ratio and a scheme. */
export function readKeptFrame(v: unknown): KeptFrame | null {
  if (!v || typeof v !== 'object') return null;
  const f = v as Record<string, unknown>;
  if (typeof f.pageId !== 'string' || !f.pageId || f.pageId.length > 200) return null;
  if (typeof f.route !== 'string' || !f.route.startsWith('/') || f.route.startsWith('//') || f.route.length > 2000) return null;
  if (!finite(f.width, 200, 4000) || !Number.isInteger(f.width) || !finite(f.height, 100, 8000) || !Number.isInteger(f.height)) return null;
  if (
    !finite(f.scale, 0.1, 8) ||
    !finite(f.dpr, 0.5, 8) ||
    !finite(f.scale / f.dpr, 0.05, 4) ||
    (f.scheme !== 'light' && f.scheme !== 'dark')
  )
    return null;
  if (Math.round(f.width * f.scale) * Math.round(f.height * f.scale) > KEPT_MAX_PIXELS) return null;
  return { pageId: f.pageId, route: f.route, width: f.width, height: f.height, scale: f.scale, dpr: f.dpr, scheme: f.scheme };
}

/** `v` as a kept picture's description, when it is one. */
export function readKeptPageInfo(v: unknown): KeptPageInfo | null {
  const frame = readKeptFrame(v);
  if (!frame) return null;
  const k = v as Record<string, unknown>;
  if (typeof k.token !== 'string' || !/^[0-9a-f]{64}$/.test(k.token)) return null;
  if (
    !finite(k.pixelWidth, 1, 32768) ||
    !Number.isInteger(k.pixelWidth) ||
    !finite(k.pixelHeight, 1, 32768) ||
    !Number.isInteger(k.pixelHeight)
  )
    return null;
  if (k.pixelWidth * k.pixelHeight > KEPT_MAX_PIXELS) return null;
  const place = readKeptPlace(k.place);
  return { ...frame, token: k.token, pixelWidth: k.pixelWidth, pixelHeight: k.pixelHeight, ...(place ? { place } : {}) };
}

/** `v` as a page's remembered element, when it is one. */
export function readKeptPlace(v: unknown): KeptPlace | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  return typeof p.key === 'string' && p.key.length <= 2000 && typeof p.fits === 'boolean' ? { key: p.key, fits: p.fits } : null;
}

/** Whether two frames are the same frame: the same page, at the same address, size, pixel ratio and scheme. */
export function sameKeptFrame(a: KeptFrame, b: KeptFrame): boolean {
  return (
    a.pageId === b.pageId &&
    a.route === b.route &&
    a.width === b.width &&
    a.height === b.height &&
    Math.abs(a.scale / b.scale - 1) < 0.001 &&
    Math.abs(a.dpr / b.dpr - 1) < 0.001 &&
    a.scheme === b.scheme
  );
}

/**
 * Whether the kept picture can stand in for the page in the frame as the canvas draws it now: taken of the same page at
 * the same address, laid out at the same width and height (a height of its own lays out a page's screen-tall parts
 * differently), drawn at the same pixel ratio (any other is a picture stretched or squeezed), in the same scheme, and
 * of the size that frame comes to in pixels.
 */
export function keptPageFits(kept: KeptPageInfo, now: KeptFrame): boolean {
  if (!sameKeptFrame(kept, now)) return false;
  return Math.abs(kept.pixelWidth - kept.width * kept.scale) <= 1 && Math.abs(kept.pixelHeight - kept.height * kept.scale) <= 1;
}

/**
 * Whether the opening, which selects `place` again on the page (its key, '' for none), brings it into view without
 * moving the page from its top, as the picture shows it: the place the picture's record names, shown on its first screen.
 */
export function keptPlaceFits(kept: KeptPageInfo, place: string): boolean {
  const known = kept.place ?? { key: '', fits: true };
  return known.key === place && (place === '' || known.fits);
}
