/**
 * Where the canvas's selection chip (the toolbar of the selection's name and actions) is drawn. Pure, for the canvas
 * to drive and the tests to check.
 */

/** The chip's height, in screen pixels. */
export const CHIP_H = 28;

/**
 * Where the chip starts along the strip above the page frame, in screen pixels from the frame's left. The chip is
 * always parked in that strip, never on the page, so it covers neither what is around the selection (the Button just
 * above a second one) nor what the selection shows (#905). It lines up with the selection and stays inside its stretch
 * of the strip (`frameWidth`: the frame's, or the longer one the canvas lends it beside a frame too narrow for it), which
 * it may be as wide as, and within the part of it in view (`view`, from the frame's left): the strip is the chip's alone, since a collection layout's band has a row of its own
 * above it (Canvas.tsx, TEMPLATE_BAND_ROOM).
 */
export function chipLeft(
  selectionLeft: number,
  chipWidth: number,
  frameWidth: number,
  view?: { left: number; right: number } | null,
  from = 0
): number {
  const max = Math.max(from, frameWidth - chipWidth);
  // A frame wider than the canvas scrolls sideways (#2741): the chip stays within the part of the frame in view, so its
  // grip, name and actions are never carried off the canvas's edge. `from` is where its stretch starts: the frame's
  // left, or before it on the pasteboard the canvas lends a frame too narrow for the chip.
  const lo = view ? Math.min(max, Math.max(from, view.left)) : from;
  const hi = view ? Math.min(max, Math.max(lo, view.right - chipWidth)) : max;
  return Math.max(lo, Math.min(selectionLeft, hi));
}

/** The width the chip can take from `from` to the end of its stretch (`frameWidth`), within the part in view. */
export function chipRoom(frameWidth: number, view?: { left: number; right: number } | null, from = 0): number {
  return view ? Math.min(frameWidth, view.right) - Math.max(from, view.left) : frameWidth - from;
}

/** The chip's controls in its most compact form, as its stylesheet draws them (Canvas.css, .ov-chip): its padding and
 *  the gap between controls, a 24px target, a rule between groups, the room its name keeps (the name's padding, its
 *  icon and the label's least, which shows the start of the name), and the gap inside the name before what is said
 *  beside it. */
const CHIP_PAD = 4;
const CHIP_GAP = 1;
const CHIP_TARGET = 24;
const CHIP_RULE = 7;
const CHIP_NAME_LEAST = 56;
const CHIP_NAME_GAP = 6;

/**
 * The least the chip takes in its most compact form, in screen pixels: every control that stays there at its compact
 * size, and the room its name keeps. `step`: the width of the repeated item's Previous, "2 of 3" and Next (0 without
 * one); `lock`: Unlock, or the locked mark; `reveal` and `inspect`: Show and Inspect, the ways back to the selection;
 * `moves`: the structural actions that stay on the chip (none where they fold into More actions); `scope`: the width of
 * what the name keeps beside it in that form, which never shrinks ("and 1 more" for layers selected together, "all 3"
 * for a part in every card; 0 without). The canvas keeps the chip at least this much of the strip before the size
 * styled alone takes the rest, so the name, how much of the page the selection takes, the item's steps and the ways
 * back are never what gives way.
 */
export function chipLeast(c: {
  grip: boolean;
  step: number;
  lock: boolean;
  reveal: boolean;
  inspect: boolean;
  moves: number;
  scope?: number;
}): number {
  const parts = [
    ...(c.grip ? [CHIP_TARGET] : []),
    CHIP_NAME_LEAST + (c.scope ? CHIP_NAME_GAP + Math.ceil(c.scope) : 0),
    ...(c.step ? [CHIP_RULE, c.step] : []),
    ...(c.lock ? [CHIP_RULE, CHIP_TARGET] : []),
    ...(c.reveal || c.inspect ? [CHIP_RULE] : []),
    ...(c.reveal ? [CHIP_TARGET] : []),
    ...(c.inspect ? [CHIP_TARGET] : []),
    ...(c.moves ? [CHIP_RULE, ...Array<number>(c.moves).fill(CHIP_TARGET)] : []),
    CHIP_RULE,
    CHIP_TARGET
  ];
  return CHIP_PAD + parts.reduce((a, b) => a + b, 0) + CHIP_GAP * (parts.length - 1);
}
