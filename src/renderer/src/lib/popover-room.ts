/**
 * Where a floating picker opened in the editor may go (#5221): inside the workspace, between the toolbar and the status
 * bar, and clear of the rails at its sides, so the shell's own chrome is never covered. Outside the editor shell (a
 * dialog, a test page) it is the window.
 */

export interface Room {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

type Box = Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left' | 'width' | 'height'>;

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

/** The room for a picker opened from `anchor`: the editor's workspace when the anchor is in it, else the window. */
export function popoverRoom(anchor: Element | null | undefined, edge = 8): Room {
  const view = { width: window.innerWidth, height: window.innerHeight };
  const workspace = anchor?.closest('.workspace') ?? null;
  if (!workspace) return roomWithin(view, null, [], edge);
  const rails = [...workspace.querySelectorAll(':scope > .rail')].filter((r) => !r.contains(anchor!)).map((r) => r.getBoundingClientRect());
  return roomWithin(view, workspace.getBoundingClientRect(), rails, edge);
}

type Anchor = Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>;

/**
 * The colour picker's place: under its swatch, flipped above when the room has no space below, and beside it (to its left
 * in the right-hand dock) when neither fits, so the swatch stays in sight; always inside the room. `h` is its height as
 * bounded to the room.
 */
export function placeColorPop(a: Anchor, size: { w: number; h: number }, room: Room, gap = 6): { left: number; top: number } {
  const { w, h } = size;
  const below = a.bottom + gap;
  const fitsBelow = below + h <= room.bottom;
  const fitsAbove = a.top - gap - h >= room.top;
  const clampTop = (t: number) => Math.max(room.top, Math.min(t, room.bottom - h));
  let top = fitsBelow ? below : fitsAbove ? a.top - gap - h : clampTop(a.top - 12);
  let left = Math.max(room.left, Math.min(a.left, room.right - w));
  if (!fitsBelow && !fitsAbove) {
    if (a.left - 8 - w >= room.left) left = a.left - 8 - w;
    else if (a.right + 8 + w <= room.right) left = a.right + 8;
    else top = clampTop(below);
  }
  return { left, top };
}

/** A style picker's place: under what it opens from, else above it, else as far down as the room lets it; inside the room. */
export function placeTokenPicker(a: Anchor, size: { w: number; h: number }, room: Room, gap = 4): { left: number; top: number } {
  const { w, h } = size;
  const left = Math.max(room.left, Math.min(a.left, room.right - w));
  const below = a.bottom + gap;
  const above = a.top - gap - h;
  const top = below + h <= room.bottom ? below : above >= room.top ? above : Math.max(room.top, Math.min(below, room.bottom - h));
  return { left, top };
}
