/**
 * Where a floating picker opened in the editor may go (#5221): inside the workspace, between the toolbar and the status
 * bar, and clear of the rails at its sides, so the shell's own chrome is never covered. Outside the editor shell (a
 * dialog, a test page) it is the window.
 */
import { roomWithin, type Room } from './popover-place';

export { placeColorPop, placeTokenPicker, type Room } from './popover-place';

/** The room for a picker opened from `anchor`: the editor's workspace when the anchor is in it, else the window. */
export function popoverRoom(anchor: Element | null | undefined, edge = 8): Room {
  const view = { width: window.innerWidth, height: window.innerHeight };
  const workspace = anchor?.closest('.workspace') ?? null;
  if (!workspace) return roomWithin(view, null, [], edge);
  const rails = [...workspace.querySelectorAll(':scope > .rail')].filter((r) => !r.contains(anchor!)).map((r) => r.getBoundingClientRect());
  return roomWithin(view, workspace.getBoundingClientRect(), rails, edge);
}
