// ---------------------------------------------------------------------------
// A file dragged from the desktop straight onto the page on the canvas (#4563): the editor never hears drags over
// another document, so the page says so, at most every FILE_DRAG_MS, and the editor lets the pointer through its frame
// from then on (lib/window-drop.ts), taking the drop as the window's own. Nothing on the page takes a file.
// ---------------------------------------------------------------------------

import { measuring } from './state.js';
import { send } from './dom.js';

/** The least time between two reports of the same drag. */
const FILE_DRAG_MS = 100;
let sentAt = -Infinity;

export function installFileDrag() {
  // A frame the editor measures in is never one a person drags onto.
  if (measuring) return;
  const heard = (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
    const now = performance.now();
    if (now - sentAt < FILE_DRAG_MS) return;
    sentAt = now;
    send('fileDrag');
  };
  addEventListener('dragenter', heard, { capture: true, passive: true });
  addEventListener('dragover', heard, { capture: true, passive: true });
}
