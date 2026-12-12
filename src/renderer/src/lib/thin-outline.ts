/**
 * Where the canvas draws the outline of a design's root no taller than a line or two of text (a note, a caption) while
 * its component is edited everywhere. Its ring is drawn inside the box it is given, as every selection's is, so a box
 * that low is drawn a few pixels out, and each edge on its own: across, past the words on the page's pasteboard where
 * the root starts at the page's edge; up and down, between its own words and the words of what is above and below it.
 * Pure, for the canvas (and the page's outline while it scrolls) to share and the tests to check. Screen pixels from
 * the page's top left, as the overlay's boxes are.
 */
import type { AddBox } from './add-place';

/** The selection's ring, drawn inside its box: an ink keyline, the selection colour and a white keyline
 *  (.ov-selected in Canvas.css), 4px in all. */
export const SELECT_RING = 4;
/** A design's root shorter than this on screen is outlined outside its box. */
export const THIN_ROOT_H = 40;
/** How far out each edge is drawn where nothing is in the way. */
export const THIN_ROOT_PAD = 6;
/** How far past the page's side edges the canvas draws its outlines, on the pasteboard (.overlay-clip in Canvas.css): as
 *  far as a part's room, so an outline round something flush with the page's edge keeps its whole ring. */
export const PAGE_GUTTER = 6;

/** How far out from the box each edge of the outline is drawn (in, where negative). */
export type OutlineEdges = { top: number; right: number; bottom: number; left: number };

const overlapsAcross = (a: AddBox, left: number, right: number) => a.left < right && a.left + a.width > left;

/**
 * The outline of the thin root `b`: `own` are the boxes of its lines of text (and pictures), `near` those of the text and
 * pictures just above and below it, `frameW` the page's width. Its sides go THIN_ROOT_PAD out, onto the pasteboard as
 * far as PAGE_GUTTER at the page's edges, which is always past its words. Its top and foot go THIN_ROOT_PAD out where that
 * keeps the ring off both its own words and those above or below; where the words beside are nearer, the ring goes no
 * further than their edge, and where the gap between the two is narrower than the ring, the ring sits in the middle of
 * it, so it touches each as little as the gap allows. A root as tall as THIN_ROOT_H keeps its ring inside, as a
 * placement does.
 */
export function thinOutline(
  b: AddBox,
  own: AddBox[],
  near: AddBox[],
  frameW: number,
  snap: (v: number) => number = (v) => v
): { box: AddBox; edges: OutlineEdges } {
  const bRight = b.left + b.width;
  const bBottom = b.top + b.height;
  if (b.height >= THIN_ROOT_H) return { box: b, edges: { top: 0, right: 0, bottom: 0, left: 0 } };
  const R = SELECT_RING;
  const left = Math.max(-PAGE_GUTTER, b.left - THIN_ROOT_PAD);
  const right = Math.min(frameW + PAGE_GUTTER, bRight + THIN_ROOT_PAD);
  // Its own words, as far as they show in its box: the whole box where the page has said nothing of them yet.
  const words = own.filter(
    (w) => w.width > 0 && w.height > 0 && overlapsAcross(w, b.left, bRight) && w.top < bBottom && w.top + w.height > b.top
  );
  const wordsTop = words.length ? Math.min(...words.map((w) => w.top)) : b.top;
  const wordsBottom = words.length ? Math.max(...words.map((w) => w.top + w.height)) : bBottom;
  // What is above and below it, across the width the outline runs: never what only sits beside it.
  const across = near.filter((n) => n.width > 0 && n.height > 0 && overlapsAcross(n, left, right));
  const above = Math.max(-Infinity, ...across.filter((n) => n.top + n.height <= wordsTop + 1).map((n) => n.top + n.height));
  const below = Math.min(Infinity, ...across.filter((n) => n.top >= wordsBottom - 1).map((n) => n.top));
  /** The edge wanted, kept between `lo` and `hi`; in the middle of the two where they cross. */
  const between = (want: number, lo: number, hi: number) => (lo <= hi ? Math.min(Math.max(want, lo), hi) : (lo + hi) / 2);
  // The ring runs down from the top edge, and up from the foot.
  const top = snap(between(b.top - THIN_ROOT_PAD, above, wordsTop - R));
  const bottom = Math.max(top + R * 2, snap(between(bBottom + THIN_ROOT_PAD, wordsBottom + R, below)));
  return {
    box: { left, top, width: Math.max(right - left, 0), height: bottom - top },
    edges: { top: b.top - top, right: right - bRight, bottom: bottom - bBottom, left: b.left - left }
  };
}

/**
 * Whether the outline of box `b`, drawn `edges` out, reaches past either side of the page (`frameW` wide) onto the
 * pasteboard. The page's own document ends at its edges, so an outline it draws there while it scrolls would lose that
 * part: the canvas keeps drawing such an outline itself.
 */
export function pastPageSides(b: AddBox, edges: OutlineEdges, frameW: number): boolean {
  return b.left - edges.left < 0 || b.left + b.width + edges.right > frameW;
}
