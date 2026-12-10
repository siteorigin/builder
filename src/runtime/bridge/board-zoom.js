// ---------------------------------------------------------------------------
// A pinch or Ctrl/Cmd+wheel over a page on Design Variations' stage (#5408): the stage's zoom, never the page's scroll
// ---------------------------------------------------------------------------

import { onBoard } from './state.js';
import { send } from './dom.js';

/** Adds this module's listener. Run once, at startup (bridge.client.js). */
export function installBoardZoom() {
  // Only an artboard's page: the canvas and every other measuring frame keep the wheel as it is. Over the page the
  // wheel reaches its document and never the editor's, so the page says how far it went and the stage zooms.
  if (!onBoard) return;
  addEventListener(
    'wheel',
    (e) => {
      // A trackpad's pinch arrives as a wheel with Ctrl held. One the site's own code took (a map's zoom) stays the site's.
      if (!(e.ctrlKey || e.metaKey) || e.defaultPrevented) return;
      // Nor does it scroll the page, as Cmd+wheel or Ctrl with a trackpad's scroll otherwise would.
      if (e.cancelable) e.preventDefault();
      send('zoomWheel', { deltaY: e.deltaY, deltaMode: e.deltaMode });
    },
    { passive: false }
  );
}
