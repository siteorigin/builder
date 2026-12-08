/**
 * The zoom keys while Component Studio's board is open (#4534): the board has a zoom of its own, so Zoom in, Zoom out,
 * Fit and 100% scale its frames rather than the canvas hidden under it. The board holds the handler while it shows.
 */
export type BoardZoomCommand = 'zoom-in' | 'zoom-out' | 'zoom-fit' | 'zoom-100';

let handler: ((command: BoardZoomCommand) => void) | null = null;

/** The board takes the zoom keys until the function returned is called (as it closes). */
export function holdBoardZoom(h: (command: BoardZoomCommand) => void): () => void {
  handler = h;
  return () => {
    if (handler === h) handler = null;
  };
}

/** A zoom key for the board: true when an open board took it. */
export function boardZoom(command: BoardZoomCommand): boolean {
  if (!handler) return false;
  handler(command);
  return true;
}
