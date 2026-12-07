// ---------------------------------------------------------------------------
// The editor's column grid (#4514): the site's container sizes as this page works them out at its width
// ---------------------------------------------------------------------------

import { send } from './dom.js';

/** The custom properties the grid follows: the widest the content gets, and its space to the window's edge. */
const CONTENT = '--so-container-content';
const GUTTER = '--so-container-gutter';
const HIDDEN = 'display:block;margin:0;border:0;box-sizing:content-box;visibility:hidden;pointer-events:none;';
/**
 * What the probe takes for a property the site leaves out: far past any real size, so a property set or taken away
 * always moves the probe (from none to 0px included), and its observer hears of it.
 */
const NONE = '100000px';

/**
 * The watch while the editor draws the grid: the editor's number for it (`id`), the boxes it measures with, their
 * observer, and the last sizes sent (`last`). Null while the grid is off.
 */
let grid = null;

/**
 * The editor's `columnGrid` command: `{ on: true, watch }` starts the watch, or gives a running one the editor's new
 * number, and sends the sizes now; anything else stops it. The editor draws only what its latest number was sent.
 */
export function columnGridMessage(p) {
  const id = p && p.on === true && Number.isSafeInteger(p.watch) ? p.watch : null;
  if (id === null) return stopColumnGrid();
  if (!grid) grid = startWatch();
  grid.id = id;
  grid.last = null;
  sample();
}

/** Stops the watch and takes its boxes off the page. */
export function stopColumnGrid() {
  if (!grid) return;
  grid.observer.disconnect();
  removeEventListener('resize', sample);
  grid.host.remove();
  grid = null;
}

function startWatch() {
  // As wide and tall as the window, whatever the page does with its own root: a percentage and the window's units
  // resolve in it as they do for the page's own top-level boxes. Outside <body>, so nothing the page renders moves.
  const host = document.createElement('so-measure');
  host.style.cssText = `position:fixed;left:0;top:0;width:100%;height:100%;padding:0;overflow:hidden;z-index:-1;${HIDDEN}`;
  // No content of its own: its box is its padding, as wide as the content's widest and as tall as its margin. Each
  // side on its own, so a property the site leaves out zeroes only its own side.
  const probe = document.createElement('so-measure');
  probe.style.cssText = `position:absolute;left:0;top:0;width:0;height:0;min-width:0;min-height:0;max-width:none;max-height:none;padding:0;padding-top:var(${GUTTER},${NONE});padding-left:var(${CONTENT},${NONE});${HIDDEN}`;
  host.appendChild(probe);
  document.documentElement.appendChild(host);
  // The window changing size moves the host; a site style changing (shown before its save, or saved) moves the probe,
  // whose content box is always empty: it is its border box that changes.
  const observer = new ResizeObserver(() => sample());
  observer.observe(host);
  observer.observe(probe, { box: 'border-box' });
  // A root that is transformed and sized holds the fixed host still as the window changes width: the window says so.
  addEventListener('resize', sample);
  return { id: 0, host, probe, observer, last: null };
}

/** The sizes now, sent when they differ from the last sent for the editor's current number. */
function sample() {
  if (!grid) return;
  // The page could have taken the boxes off with its own root's children: they go back.
  if (!grid.host.isConnected) document.documentElement.appendChild(grid.host);
  const root = getComputedStyle(document.documentElement);
  const box = getComputedStyle(grid.probe);
  // A property the site doesn't declare is none, not zero.
  const px = (name, side) => {
    if (!root.getPropertyValue(name).trim()) return null;
    const v = Number.parseFloat(box[side]);
    return Number.isFinite(v) ? v : null;
  };
  const sizes = {
    watch: grid.id,
    width: document.documentElement.clientWidth,
    content: px(CONTENT, 'paddingLeft'),
    gutter: px(GUTTER, 'paddingTop')
  };
  const key = JSON.stringify(sizes);
  if (key === grid.last) return;
  grid.last = key;
  send('columnGridMeasured', sizes);
}
