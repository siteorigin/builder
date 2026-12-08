/**
 * A folder or file dragged onto the editor's window from the desktop (#4563), anywhere no part of the editor takes it
 * itself: Assets, the AI's composer, an image field and the rest take their own drops, and the window takes what they
 * leave. Whether a part took the drag is told by the drag itself: a part that takes it cancels the event (as every drop
 * target must, for the browser to let it drop there), or stops it before it reaches the window, and the window then
 * takes neither the drag nor the drop, and shows no cue. The cue lets the pointer through, so a part under it still
 * hears the drag.
 *
 * The page on the canvas is a document of its own, whose drags the window never hears: while a file is dragged over
 * the window the page's frame lets the pointer through to the editor's own canvas behind it (the `file-dragging`
 * class), and the page says when a drag comes straight onto it from outside the window (the bridge's `fileDrag`), so
 * the window takes it from there.
 */
import { droppedProject, isFileDrag } from './welcome-drop';

/** On the body while a file is dragged over the window: the page's frame lets the pointer through to the canvas. */
export const FILE_DRAGGING = 'file-dragging';
/** The page on the canvas says a file is dragged over it (the bridge's `fileDrag`), heard by the window as this event. */
export const PAGE_FILE_DRAG = 'builder-file-drag';
/**
 * How long after the drag seems to leave the window the cue goes, unless the drag is heard again: Chromium says the
 * drag left as the pointer moves between some elements, and onto the page's frame before it lets the pointer through.
 */
export const LEAVE_MS = 80;
/**
 * How long a drag may go unheard before it is taken to have ended: Chromium sends `dragover` again and again while a
 * file is over the window, even with the pointer still, but says nothing when a drag ends over a part of the editor
 * that has since gone.
 */
export const IDLE_MS = 2000;

export interface WindowDropOptions {
  /** Whether the window takes a drop now: no project on its way, no dialog up. */
  takes: () => boolean;
  /** Show or take away the cue over the window. */
  cue: (shown: boolean) => void;
  /** A dropped file's path on disk; '' for one that has none (a picture dragged out of a browser). */
  pathOf: (file: File) => string;
  /** What a drop the window takes asks for: the one path to open, or why nothing is opened. */
  dropped: (what: { path: string } | { message: string }) => void;
}

/** Listen on `win` for desktop drags no part of the editor takes; returns what stops listening and takes the cue away. */
export function watchWindowDrops(win: Window, opts: WindowDropOptions): () => void {
  const body = win.document.body;
  let shown = false;
  let leaving: ReturnType<typeof setTimeout> | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let claimCheck: ReturnType<typeof setTimeout> | null = null;
  /** The latest drag event heard on its way down, and the latest heard back at the window. */
  let down: Event | null = null;
  let up: Event | null = null;

  const show = (on: boolean) => {
    if (on === shown) return;
    shown = on;
    opts.cue(on);
  };
  const stopLeaving = () => {
    if (leaving !== null) clearTimeout(leaving);
    leaving = null;
  };
  const end = () => {
    stopLeaving();
    if (idle !== null) clearTimeout(idle);
    idle = null;
    if (claimCheck !== null) clearTimeout(claimCheck);
    claimCheck = null;
    down = up = null;
    body.classList.remove(FILE_DRAGGING);
    show(false);
  };
  const files = (e: DragEvent) => !!e.dataTransfer && isFileDrag(e.dataTransfer.types);

  // On the way down: a file is over the window. A part that stops the drag before it is back at the window took it.
  const onDown = (e: DragEvent) => {
    if (!files(e)) return;
    stopLeaving();
    body.classList.add(FILE_DRAGGING);
    if (idle !== null) clearTimeout(idle);
    idle = setTimeout(end, IDLE_MS);
    down = e;
    if (claimCheck !== null) clearTimeout(claimCheck);
    claimCheck = setTimeout(() => {
      claimCheck = null;
      if (down === e && up !== e) show(false);
    }, 0);
  };
  // Back at the window: taken by a part (cancelled), or the window's to take.
  const onUp = (e: DragEvent) => {
    if (!files(e)) return;
    up = e;
    if (e.defaultPrevented) return show(false);
    // Never the browser's own drop, which would try to show the file in the window.
    e.preventDefault();
    const takes = opts.takes();
    if (e.dataTransfer) e.dataTransfer.dropEffect = takes ? 'copy' : 'none';
    show(takes);
  };
  // Out of the window, or the drag called off (Escape): heard with nothing it moves into.
  const onLeave = (e: DragEvent) => {
    if (e.relatedTarget) return;
    stopLeaving();
    leaving = setTimeout(end, LEAVE_MS);
  };
  // Every drop ends the drag, whoever takes it, and a part that took it may stop it before the window hears it back.
  const onDropDown = (e: DragEvent) => {
    if (files(e)) setTimeout(end, 0);
  };
  // One no part took is the window's: one dropped where the window took the drag, too, though a part there cancels every
  // drop whatever it carries (a row that takes only its own list's moves).
  const onDrop = (e: DragEvent) => {
    const took = shown;
    end();
    if (!files(e) || (e.defaultPrevented && !took)) return;
    e.preventDefault();
    if (!opts.takes()) return;
    const what = droppedProject([...(e.dataTransfer?.files ?? [])].map((f) => opts.pathOf(f)));
    if (what) opts.dropped(what);
  };
  // The page on the canvas has a file dragged straight onto it: its frame lets the pointer through from here on.
  const onPage = () => {
    stopLeaving();
    body.classList.add(FILE_DRAGGING);
    show(opts.takes());
    // Nothing more heard from the window soon after (the drag went back out the way it came): the cue goes.
    leaving = setTimeout(end, LEAVE_MS * 4);
  };

  win.addEventListener('dragenter', onDown, true);
  win.addEventListener('dragover', onDown, true);
  win.addEventListener('dragenter', onUp);
  win.addEventListener('dragover', onUp);
  win.addEventListener('dragleave', onLeave);
  win.addEventListener('drop', onDropDown, true);
  win.addEventListener('drop', onDrop);
  win.addEventListener('dragend', end);
  // The pointer moving again, or pressed: no drag goes on, whatever was missed.
  const onPointer = () => (shown || body.classList.contains(FILE_DRAGGING)) && end();
  win.addEventListener('pointermove', onPointer);
  win.addEventListener('pointerdown', onPointer);
  win.addEventListener(PAGE_FILE_DRAG, onPage);
  return () => {
    win.removeEventListener('dragenter', onDown, true);
    win.removeEventListener('dragover', onDown, true);
    win.removeEventListener('dragenter', onUp);
    win.removeEventListener('dragover', onUp);
    win.removeEventListener('dragleave', onLeave);
    win.removeEventListener('drop', onDropDown, true);
    win.removeEventListener('drop', onDrop);
    win.removeEventListener('dragend', end);
    win.removeEventListener('pointermove', onPointer);
    win.removeEventListener('pointerdown', onPointer);
    win.removeEventListener(PAGE_FILE_DRAG, onPage);
    end();
  };
}
