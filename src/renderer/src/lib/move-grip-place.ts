/**
 * Where the canvas draws the grip on the selection's outline (#4074), the one that picks the selected element up where
 * it is, as the toolbar's grip parked in the strip above the page does. Pure, for the canvas to drive and the tests to
 * check. Screen pixels from the page's top left, as the overlay's boxes are.
 */
import type { AddBox } from './add-place';

/** The grip's side, in screen pixels: a 24px square target (WCAG 2.5.8). */
export const MOVE_GRIP = 24;

/** Where the grip is on the outline: standing on its top edge, hanging inside from it, beside its leading or trailing
 *  edge, off its top or bottom corner on either side, or hanging from its bottom edge. Leading is the right in a
 *  right-to-left box. */
export type MoveGripSide = 'above' | 'inside' | 'start' | 'end' | 'corner' | 'below';

export type MoveGripAt = { left: number; top: number; side: MoveGripSide };

/** The part of the page in view, in the overlay. */
export type GripView = { left: number; top: number; right: number; bottom: number };

/** How narrow a box can be and still have the grip on its top or bottom edge: the margin handle (and a padding one
 *  of no padding) sits in the middle of those edges (see SpacingHandles), 12px either side, and the grip keeps a few
 *  pixels clear of it. */
const EDGE_ROOM = 80;

/** Half a spacing or width handle's reach along a side edge, from the middle of the side (see .ov-space-handle). */
const SIDE_HANDLE = 16;

const overlaps = (a: AddBox, b: AddBox) =>
  a.left < b.left + b.width && a.left + a.width > b.left && a.top < b.top + b.height && a.top + a.height > b.top;

/**
 * The grip's top left, at the leading top corner of the selection's outline `b` (the box as outlined, room included),
 * where it covers none of the controls drawn on the box's edges, which sit in the middle of each (the spacing and
 * width handles) or three quarters along (an edge's Add button): standing on the top edge, outside, as a tab of the
 * outline; else, where that is off the page in view (a section at the top of the page) or the box is too narrow,
 * hanging inside from the top edge of a box big enough to hold it clear of the middle of its side; beside the leading
 * edge, then the trailing one, at the top of what shows of a box tall enough; off the box's top corners, then its
 * bottom ones; or under its bottom edge. Each place is taken only wholly within the page in view (`view`) and clear of
 * `avoid` (the site's header where it covers the page, the spacing handles as drawn, the selection's Add buttons); one
 * on the top or bottom edge moves along it past what is in its way, and one inside or beside the box down it. `words`
 * are the page's lines of text in and around the box: a place on any of them is not taken at all, where moving it on
 * would only take it onto the next line (and past what the page measured of them). Null when no place has room, or
 * the box has no size: the toolbar's own grip still moves it.
 */
export function placeMoveGrip(b: AddBox, view: GripView, rtl = false, avoid: AddBox[] = [], words: AddBox[] = []): MoveGripAt | null {
  const S = MOVE_GRIP;
  const right = b.left + b.width;
  const bottom = b.top + b.height;
  // Nothing of the box in view, or nothing to it: nothing to pick it up by.
  if (b.width < 1 || b.height < 1) return null;
  if (right <= view.left || b.left >= view.right || bottom <= view.top || b.top >= view.bottom) return null;
  // On the top or bottom edge, at the leading end of what shows of it (a section wider than the canvas shows).
  const shownLeft = Math.max(b.left, view.left);
  const shownRight = Math.min(right, view.right);
  const lead = rtl ? shownRight - S : shownLeft;
  const before = rtl ? right : b.left - S;
  const after = rtl ? b.left - S : right;
  // Inside or beside the box: at the top of what shows of it, clear of the handles in the middle of its sides.
  const shownTop = Math.max(b.top, view.top);
  const midY = b.top + b.height / 2;
  // The handles in the middle of the top and bottom edges (the margin's, and the padding's where there is none), out to
  // a grip's height past each edge: on a section wider than the canvas shows, its edge in view can be there. The
  // handles as drawn come in `avoid` too; these hold before they are.
  const midX = b.left + b.width / 2 - SIDE_HANDLE;
  const edgeMids = [
    { left: midX, top: b.top - S, width: SIDE_HANDLE * 2, height: S + SIDE_HANDLE },
    { left: midX, top: bottom - SIDE_HANDLE, width: SIDE_HANDLE * 2, height: S + SIDE_HANDLE }
  ];
  const wide = b.width >= EDGE_ROOM && shownRight - shownLeft >= S;
  const spots: Array<MoveGripAt | null> = [
    wide ? { left: lead, top: b.top - S, side: 'above' } : null,
    b.width >= S * 3 ? { left: lead, top: shownTop, side: 'inside' } : null,
    { left: before, top: shownTop, side: 'start' },
    { left: after, top: shownTop, side: 'end' },
    { left: before, top: b.top - S, side: 'corner' },
    { left: after, top: b.top - S, side: 'corner' },
    wide ? { left: lead, top: bottom, side: 'below' } : null,
    { left: before, top: bottom, side: 'corner' },
    { left: after, top: bottom, side: 'corner' }
  ];
  const hit = (at: MoveGripAt, obstacles: AddBox[]) =>
    obstacles.filter((a) => overlaps({ left: at.left, top: at.top, width: S, height: S }, a));
  const inView = (at: MoveGripAt) => at.left >= view.left && at.left + S <= view.right && at.top >= view.top && at.top + S <= view.bottom;
  /** What is in its way moves it on: along the edge in reading order on the top or bottom edge, while it is still on
   *  what shows of that edge; down the box inside or beside it, the handles in the middle of the side among what is in
   *  its way, while it is still by the box. Off a corner it stays where it is, or is not taken. */
  const clear = (at: MoveGripAt | null): MoveGripAt | null => {
    if (!at) return null;
    const along = at.side === 'above' || at.side === 'below';
    const down = at.side === 'inside' || at.side === 'start' || at.side === 'end';
    const obstacles = down
      ? [...avoid, ...edgeMids, { left: at.left, top: midY - SIDE_HANDLE, width: S, height: SIDE_HANDLE * 2 }]
      : [...avoid, ...edgeMids];
    let spot = at;
    for (let i = 0; i <= obstacles.length; i++) {
      if (hit(spot, words).length) return null;
      const over = hit(spot, obstacles);
      if (!over.length) return inView(spot) && (!down || spot.top + S <= bottom) ? spot : null;
      if (along) {
        spot = { ...spot, left: rtl ? Math.min(...over.map((a) => a.left)) - S : Math.max(...over.map((a) => a.left + a.width)) };
        // Slid off the end of what shows of the edge.
        if (spot.left < shownLeft || spot.left + S > shownRight) return null;
      } else if (down) {
        spot = { ...spot, top: Math.max(...over.map((a) => a.top + a.height)) };
        // Slid off the foot of the box, it is no longer by it.
        if (spot.top + S > bottom) return null;
      } else return null;
    }
    return null;
  };
  for (const at of spots) {
    const spot = clear(at);
    if (spot) return spot;
  }
  return null;
}

/** The name the editor writes in an empty container's frame (the bridge's `[data-so-empty-layout]::before`), in page
 *  pixels: its font, and its padding inside the frame's leading top corner. */
export const EMPTY_LABEL = { font: '600 12px system-ui, -apple-system, sans-serif', padX: 10 } as const;

/**
 * What keeps the grip off the name written in an empty container's frame (#4942), for `avoid`: the frame itself, so the
 * grip never hangs inside it over the name (or a long name's second line), and the stretch of its top edge above the
 * name, so a grip standing on that edge moves along it past the name rather than sitting on top of it. `textWidth` is
 * the name's width in page pixels, `z` the canvas's scale; the name is at the leading edge, the right in a
 * right-to-left box.
 */
export function emptyLabelAvoid(b: AddBox, textWidth: number, z: number, rtl = false): AddBox[] {
  const width = Math.min(b.width, (EMPTY_LABEL.padX * 2 + textWidth) * z);
  return [b, { left: rtl ? b.left + b.width - width : b.left, top: b.top - MOVE_GRIP, width, height: MOVE_GRIP }];
}
