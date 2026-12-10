/**
 * Where a floating picker goes inside the room it may cover (#5221), as plain geometry: `popover-room` measures the room
 * in the editor.
 */

export interface Room {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

type Box = { top: number; right: number; bottom: number; left: number; width: number; height: number };

/** The room inside `view` (the window's size), the workspace box and the rails' boxes, kept `edge` inside them. */
export function roomWithin(view: { width: number; height: number }, workspace: Box | null, rails: Box[], edge = 8): Room {
  let top = 0;
  let bottom = view.height;
  let left = 0;
  let right = view.width;
  if (workspace) {
    top = Math.max(top, workspace.top);
    bottom = Math.min(bottom, workspace.bottom);
    left = Math.max(left, workspace.left);
    right = Math.min(right, workspace.right);
    const middle = (workspace.left + workspace.right) / 2;
    for (const r of rails) {
      // A hidden rail (focus writing, a closed side) takes no room.
      if (!r.width || !r.height) continue;
      // A rail on the workspace's left (the left rail, or the right rail in a right-to-left editor) bounds the left side.
      if ((r.left + r.right) / 2 < middle) left = Math.max(left, r.right);
      else right = Math.min(right, r.left);
    }
  }
  return { top: top + edge, right: right - edge, bottom: bottom - edge, left: left + edge };
}

type Anchor = { top: number; right: number; bottom: number; left: number };
type Size = { w: number; h: number };

/** Kept inside the room, its top-left corner winning when the room is smaller than it. */
const inside = (left: number, top: number, { w, h }: Size, room: Room) => ({
  left: Math.max(room.left, Math.min(left, room.right - w)),
  top: Math.max(room.top, Math.min(top, room.bottom - h))
});

/**
 * The colour picker's place: under its swatch, flipped above when the room has no space below, and beside it (to its left
 * in the right-hand dock) when neither fits, so the swatch stays in sight; always inside the room, even with its swatch
 * scrolled partly out of it. `h` is its height as bounded to the room.
 */
export function placeColorPop(a: Anchor, size: Size, room: Room, gap = 6): { left: number; top: number } {
  const { w, h } = size;
  const below = a.bottom + gap;
  const above = a.top - gap - h;
  if (below + h <= room.bottom) return inside(a.left, below, size, room);
  if (above >= room.top) return inside(a.left, above, size, room);
  if (a.left - 8 - w >= room.left) return inside(a.left - 8 - w, a.top - 12, size, room);
  if (a.right + 8 + w <= room.right) return inside(a.right + 8, a.top - 12, size, room);
  return inside(a.left, below, size, room);
}

/** A style picker's place: under what it opens from, else above it, else as far down as the room lets it; inside the room. */
export function placeTokenPicker(a: Anchor, size: Size, room: Room, gap = 4): { left: number; top: number } {
  const below = a.bottom + gap;
  const above = a.top - gap - size.h;
  return inside(a.left, below + size.h <= room.bottom || above < room.top ? below : above, size, room);
}
