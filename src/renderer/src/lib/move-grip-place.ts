/**
 * Where the canvas draws the grip on the selection's outline (#4074), the one that picks the selected element up where
 * it is, as the toolbar's grip parked in the strip above the page does. Pure, for the canvas to drive and the tests to
 * check. Screen pixels from the page's top left, as the overlay's boxes are.
 */
import type { AddBox } from './add-place';

/** The grip's side, in screen pixels: a 24px square target (WCAG 2.5.8). */
export const MOVE_GRIP = 24;

/** Which side of the outline the grip is on: standing on its top edge, hanging inside from it, beside its leading or
 *  trailing edge, or hanging from its bottom edge. Leading is the right in a right-to-left box. */
export type MoveGripSide = 'above' | 'inside' | 'start' | 'end' | 'below';

export type MoveGripAt = { left: number; top: number; side: MoveGripSide };

/** The part of the page in view, in the overlay (see Canvas's hintClip). */
export type GripView = { left: number; top: number; right: number; bottom: number };

/** How narrow a box can be and still have the grip on its top or bottom edge: the margin handle sits in the middle of
 *  those edges (see SpacingHandles), 12px either side, and the grip keeps a few pixels clear of it. */
const EDGE_ROOM = 80;

const overlaps = (a: AddBox, b: AddBox) =>
  a.left < b.left + b.width && a.left + a.width > b.left && a.top < b.top + b.height && a.top + a.height > b.top;

/**
 * The grip's top left, at the leading top corner of the selection's outline `b` (the box as outlined, room included):
 * first standing on the top edge, outside, as a tab of the outline; where that is off the page in view (a section at
 * the top of the page) or the box is too narrow to keep it clear of the margin handle, hanging inside from the top edge
 * when the box is big enough to hold it without covering much; else beside the leading edge, then the trailing one, at
 * the top of what shows of the box; else under the bottom edge. Each place is taken only wholly within the page in view
 * (`view`) and clear of `avoid` (the site's header where it covers the page, the Add buttons' targets). Null when no
 * place has room: the toolbar's own grip still moves it.
 */
export function placeMoveGrip(b: AddBox, view: GripView, rtl = false, avoid: AddBox[] = []): MoveGripAt | null {
  const S = MOVE_GRIP;
  const right = b.left + b.width;
  const bottom = b.top + b.height;
  // Nothing of the box in view: nothing to pick it up by.
  if (right <= view.left || b.left >= view.right || bottom <= view.top || b.top >= view.bottom) return null;
  const lead = rtl ? right - S : b.left;
  // Beside an edge, at the top of what shows of the box (under a header that stays in view, below it: see `avoid`).
  const shownTop = Math.max(b.top, view.top);
  const sideTop = b.height < S ? b.top + (b.height - S) / 2 : shownTop;
  const wide = b.width >= EDGE_ROOM;
  const spots: Array<MoveGripAt | null> = [
    wide ? { left: lead, top: b.top - S, side: 'above' } : null,
    b.width >= S * 3 && b.height >= S * 2 ? { left: lead, top: shownTop, side: 'inside' } : null,
    { left: rtl ? right : b.left - S, top: sideTop, side: 'start' },
    { left: rtl ? b.left - S : right, top: sideTop, side: 'end' },
    wide ? { left: lead, top: bottom, side: 'below' } : null
  ];
  const hit = (at: MoveGripAt) => avoid.filter((a) => overlaps({ left: at.left, top: at.top, width: S, height: S }, a));
  const inView = (at: MoveGripAt) => at.left >= view.left && at.left + S <= view.right && at.top >= view.top && at.top + S <= view.bottom;
  /** A place on or beside an edge slides down that edge past what is in its way (a header that stays in view, an Add
   *  button), while it is still beside the box; one on the top or bottom edge stays where it is or is not taken. */
  const clear = (at: MoveGripAt | null): MoveGripAt | null => {
    if (!at) return null;
    let spot = at;
    for (let i = 0; i <= avoid.length; i++) {
      const over = hit(spot);
      if (!over.length) return inView(spot) && (spot.side !== 'inside' || spot.top + S <= bottom) ? spot : null;
      if (spot.side === 'above' || spot.side === 'below') return null;
      spot = { ...spot, top: Math.max(...over.map((a) => a.top + a.height)) };
      // Slid off the foot of the box, it is no longer beside it.
      if (spot.top + S > bottom) return null;
    }
    return null;
  };
  for (const at of spots) {
    const spot = clear(at);
    if (spot) return spot;
  }
  return null;
}
