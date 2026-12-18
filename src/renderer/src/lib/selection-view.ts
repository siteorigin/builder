/**
 * How much of the selection the canvas shows across, and how far to scroll the canvas sideways to show it again. A
 * frame wider than the canvas (a zoom past Fit) scrolls sideways, and the selection can go out of sight that way while
 * its toolbar, which keeps to the part of the frame in view (chip-place.ts), stays. Pure, for the canvas to drive and
 * the tests to check: boxes and views are in screen pixels from the frame's left.
 */

/** The room kept between a selection brought back sideways and the canvas's edge, where the canvas has it to spare. */
export const REVEAL_GAP = 16;

import type { AddBox } from './add-place';
import { shownTop } from './header-clip';

type Across = { left: number; width: number };
type View = { left: number; right: number };

/**
 * Whether a selection with no height, marked by its hairline `line`, shows down the page: its line in the room the
 * canvas shows (`top` to `bottom`, from the frame's top) and clear of every header that stays in view across it, where
 * the hairline is cut away. One under the header, or scrolled past the room, has no mark to see. A line right at a
 * header's lower edge shows.
 */
export function lineShown(line: AddBox, view: { top: number; bottom: number }, headers: AddBox[]): boolean {
  const at = line.top + line.height / 2;
  if (at < view.top || at > view.bottom) return false;
  return shownTop({ left: line.left, top: at, width: line.width, height: 0 }, headers) <= at;
}

/**
 * Whether the selection shows enough of itself across to be worked on: at least three quarters of what it could fill
 * of the view (all of a narrow one, most of the view for one wider than it), as the canvas asks of it down the page.
 */
export function seenAcross(box: Across, view: View): boolean {
  const seen = Math.min(box.left + box.width, view.right) - Math.max(box.left, view.left);
  return seen >= 0.75 * Math.min(box.width, view.right - view.left);
}

/**
 * How far to scroll the canvas sideways (added to its scrollLeft) to show the selection again: nothing while it shows
 * whole, else the least that brings it whole into view with a small gap. One wider than the view is brought as far as
 * puts its start edge (the right one in a right-to-left page) at the view's, and left where it is while it fills the view.
 */
export function sidewaysReveal(box: Across, view: View, rtl = false): number {
  const room = view.right - view.left;
  const right = box.left + box.width;
  if (box.width >= room) {
    if (box.left <= view.left && right >= view.right) return 0;
    return rtl ? right - view.right : box.left - view.left;
  }
  const gap = Math.min(REVEAL_GAP, (room - box.width) / 2);
  if (box.left < view.left) return box.left - gap - view.left;
  if (right > view.right) return right + gap - view.right;
  return 0;
}

/**
 * How far to scroll the page down (in the same pixels as the boxes) to show again a selection a zoom cut off at the
 * foot of the frame (#6978): zooming in draws the page larger, so the frame shows less of it down the page, from the
 * same place. Nothing while its foot still shows; else the least that shows it whole with a small gap, never taking its
 * top above the top of the room it shows in (`view.top`, below a header that stays in view), so one taller than that
 * room is brought only as far as puts its top there.
 */
export function downReveal(box: { top: number; height: number }, view: { top: number; bottom: number }): number {
  const bottom = box.top + box.height;
  if (bottom <= view.bottom) return 0;
  const gap = Math.max(0, Math.min(REVEAL_GAP, (view.bottom - view.top - box.height) / 2));
  return Math.max(0, Math.min(bottom + gap - view.bottom, box.top - view.top));
}
