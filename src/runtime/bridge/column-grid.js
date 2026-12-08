// ---------------------------------------------------------------------------
// The editor's column grid (#4514): the site's container and grid sizes as this page works them out at its width
// ---------------------------------------------------------------------------

import { send } from './dom.js';

/**
 * The custom properties the grid follows, each with the size it is reported as and how it is measured: the widest the
 * content gets and its space to the window's edge, across the window; and the site's grid (#4899), its column count (a
 * bare number, measured as that many pixels) and the space between its columns, inside the content's box, where a
 * percentage of it resolves as it does in a section's grid.
 */
const SIZES = [
  ['content', '--so-container-content', 'window'],
  ['margin', '--so-container-gutter', 'window'],
  ['columns', '--so-grid-columns', 'count'],
  ['gutter', '--so-grid-gutter', 'content']
];
/** The content's box as the page lays it out: as wide as it gets within its margins (the editor's fallbacks where the
 *  site has none, column-grid.ts SITE_GRID_FALLBACK). */
const CONTENT_BOX = 'max(0px, min(var(--so-container-content, 1200px), 100% - 2 * var(--so-container-gutter, 24px)))';
const HIDDEN = 'display:block;margin:0;border:0;box-sizing:content-box;visibility:hidden;pointer-events:none;';
/**
 * What a probe takes for a property the site leaves out: far past any real size, so a property set or taken away
 * always moves its probe (from none to 0px included), and the observer hears of it.
 */
const NONE = 100000;

/**
 * The watch while the editor draws the grid: the editor's number for it (`id`), the boxes it measures with (one per
 * size, by its name), their observer, and the last sizes sent (`last`). Null while the grid is off.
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
  // No content of its own: each box is its padding, as wide as its size. One box per size, so a property the site
  // leaves out or gets wrong zeroes only its own, and two sizes changing at once can never cancel out in one box.
  const observer = new ResizeObserver(() => sample());
  const box = (width) =>
    `position:absolute;left:0;top:0;width:${width};height:0;min-width:0;min-height:0;max-width:none;max-height:none;padding:0;`;
  const content = document.createElement('so-measure');
  content.style.cssText = `${box(CONTENT_BOX)}${HIDDEN}`;
  host.appendChild(content);
  const probes = {};
  for (const [key, name, within] of SIZES) {
    const probe = document.createElement('so-measure');
    const size = within === 'count' ? `calc(var(${name},${NONE}) * 1px)` : `var(${name},${NONE}px)`;
    probe.style.cssText = `${box('0')}padding-left:${size};${HIDDEN}`;
    (within === 'content' ? content : host).appendChild(probe);
    probes[key] = probe;
  }
  document.documentElement.appendChild(host);
  // The window changing size moves the host; a site style changing (shown before its save, or saved) moves a probe,
  // whose content box is always empty: it is its border box that changes.
  observer.observe(host);
  for (const probe of Object.values(probes)) observer.observe(probe, { box: 'border-box' });
  // A root that is transformed and sized holds the fixed host still as the window changes width: the window says so.
  addEventListener('resize', sample);
  return { id: 0, host, probes, observer, last: null };
}

/** The sizes now, sent when they differ from the last sent for the editor's current number. */
function sample() {
  if (!grid) return;
  // The page could have taken the boxes off with its own root's children: they go back.
  if (!grid.host.isConnected) document.documentElement.appendChild(grid.host);
  const root = getComputedStyle(document.documentElement);
  const sizes = { watch: grid.id, width: document.documentElement.clientWidth };
  for (const [key, name] of SIZES) {
    // A property the site doesn't declare is none, not zero.
    const v = root.getPropertyValue(name).trim() ? Number.parseFloat(getComputedStyle(grid.probes[key]).paddingLeft) : NaN;
    sizes[key] = Number.isFinite(v) ? v : null;
  }
  const key = JSON.stringify(sizes);
  if (key === grid.last) return;
  grid.last = key;
  send('columnGridMeasured', sizes);
}
