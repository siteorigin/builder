/**
 * The zoom keys while a board is open over the canvas, Component Studio's (#4534) or Design Variations (#5175): the
 * board has a zoom of its own, so Zoom in, Zoom out, Fit and 100% scale its frames rather than the canvas hidden under
 * it. The board holds the handler while it shows; the one opened last has the keys, and the one under it gets them
 * back as it closes, unless the caller names the board that shows.
 */
export type BoardZoomCommand = 'zoom-in' | 'zoom-out' | 'zoom-fit' | 'zoom-100';

/** The scales a board's zoom bar steps through. */
export const BOARD_ZOOM_LEVELS = [0.25, 0.5, 0.75, 1, 1.25, 1.5] as const;
/** A board's zoom: every frame fitted to it, or drawn at a scale the author set. */
export type BoardZoom = number | 'fit';

/**
 * The scale a step in (`1`) or out (`-1`) of a board's zoom goes to: the nearest of BOARD_ZOOM_LEVELS past the scale
 * the frames are drawn at now (`scale`, Fit's included). Null where there is none further that way.
 */
export function boardZoomStep(scale: number, dir: 1 | -1): number | null {
  const levels: readonly number[] = BOARD_ZOOM_LEVELS;
  // A hair of slack, so a fitted scale a rounding away from a level steps past it rather than to it.
  const next = dir > 0 ? levels.find((z) => z > scale + 0.005) : levels.findLast((z) => z < scale - 0.005);
  return next ?? null;
}

/** Which board holds the zoom: Component Studio's, or Design Variations'. */
export type BoardZoomOwner = 'studio' | 'variations';

const handlers: Array<{ owner: BoardZoomOwner; h: (command: BoardZoomCommand) => void }> = [];

/** The board takes the zoom keys until the function returned is called (as it closes). */
export function holdBoardZoom(owner: BoardZoomOwner, h: (command: BoardZoomCommand) => void): () => void {
  const held = { owner, h };
  handlers.push(held);
  return () => {
    const at = handlers.lastIndexOf(held);
    if (at >= 0) handlers.splice(at, 1);
  };
}

/**
 * A zoom key for the board: true when an open board took it. `owner` names the board that shows, where more than one
 * is mounted (Component Studio's board under Design Variations): the keys go to that one, never to one out of sight.
 */
export function boardZoom(command: BoardZoomCommand, owner?: BoardZoomOwner): boolean {
  const held = owner ? handlers.findLast((x) => x.owner === owner) : handlers.at(-1);
  if (!held) return false;
  held.h(command);
  return true;
}
