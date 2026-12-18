// ---------------------------------------------------------------------------
// The editor's own controls on the page (the link field and the formatting toolbar): their styles, glyphs,
// size and place
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { coveredTop, screenFixed } from './header.js';
import { caretRect } from './toolbar.js';

/** The editor's own controls on the page (the link field, the formatting toolbar): presses there are for them. */
export const ownUi = (t) => !!t && ((bridge.linkEditor && t === bridge.linkEditor.host) || (bridge.toolbar && t === bridge.toolbar.host));
/**
 * The editor's controls drawn on the page (the formatting toolbar, and the link field it turns into) are the editor's
 * chrome over the author's site, drawn as its selection chip is (Canvas.css .ov-chip): the selection blue with white
 * ink, a 28px row of 24px targets, 4px corners inside 6px, a white rim and a soft shade. The colours are fixed: they sit
 * on the author's website, not on the app, so they do not follow the app's theme (tokens.css). States are drawn, never
 * faded: a pressed or chosen control takes the white face, an unavailable one draws its glyph in white mixed into the
 * blue. The host is scaled by the inverse of the canvas zoom (chromeScale), so all of it keeps the size of the editor's
 * own chrome whatever the zoom, and `--room` keeps it inside the frame.
 */
export const CHROME_CSS = `
  :host { all: initial; display: block; }
  .bar { --ink: #fff; --select: #1766c0; --hover: color-mix(in srgb, #fff 10%, #1766c0); --rule: color-mix(in srgb, #fff 45%, #1766c0); --off: color-mix(in srgb, #fff 55%, #1766c0); --raised-hover: color-mix(in srgb, #1766c0 10%, #fff); --refuse: #b02e28;
    box-sizing: border-box; width: max-content; max-width: var(--room, 100vw); margin: 0; padding: 2px; border-radius: 6px; background: var(--select); color: var(--ink);
    box-shadow: 0 0 0 1px rgb(255 255 255 / 0.65), 0 2px 6px -2px rgb(16 24 40 / 0.35), 0 10px 24px -10px rgb(16 24 40 / 0.35);
    font: 12px/16px -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif; letter-spacing: 0.005em; -webkit-font-smoothing: antialiased; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 1px; }
  /* The link field: one width whatever it holds, so a refusal or the page list wraps inside it rather than widening
     it; Remove link keeps only its glyph (and its name) where the frame is narrow. */
  form.bar { width: min(var(--room, 100vw), 420px); container-type: inline-size; }
  form .row { flex-wrap: nowrap; }
  .actions { display: flex; align-items: center; gap: 1px; flex: none; }
  .sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  button { display: inline-flex; align-items: center; justify-content: center; gap: 5px; flex: none; box-sizing: border-box; height: 24px; min-width: 24px; margin: 0; padding: 0; border: 0; border-radius: 4px; background: none; color: var(--ink); font: inherit; font-weight: 600; cursor: default; }
  button.text { padding: 0 8px; }
  button.text svg { margin-left: -2px; width: 14px; height: 14px; }
  button:hover:not([aria-disabled='true']) { background: var(--hover); }
  button:focus-visible { outline: 2px solid var(--ink); outline-offset: -2px; }
  button[aria-pressed='true'], button.on, button.raised { background: var(--ink); color: var(--select); }
  :is(button[aria-pressed='true'], button.on, button.raised):hover:not([aria-disabled='true']) { background: var(--raised-hover); }
  :is(button[aria-pressed='true'], button.on, button.raised):focus-visible { outline-color: var(--select); outline-offset: -3px; }
  button[aria-disabled='true'] { color: var(--off); cursor: default; }
  [hidden] { display: none !important; }
  svg { width: 15px; height: 15px; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
  i { flex: none; width: 1px; height: 14px; margin: 0 3px; background: var(--rule); }
  .glyph { display: grid; place-items: center; width: 24px; height: 24px; flex: none; }
  input { flex: 1 1 auto; width: 0; min-width: 0; box-sizing: border-box; height: 24px; margin: 0 3px 0 0; padding: 0 8px; border: 0; border-radius: 4px; background: #fff; color: #1c2742; font: inherit; font-size: 13px; line-height: 24px; font-weight: 400; outline: none; }
  input::placeholder { color: #5c677d; }
  /* The field's focus is the chip's ring on a raised face: a 2px ring a pixel inside its white edge, so it shows
     against the blue round it. A refused destination keeps a red edge, drawn as that ring while it is typed in. */
  input:focus-visible { box-shadow: inset 0 0 0 1px #fff, inset 0 0 0 3px var(--select); }
  input[aria-invalid='true'] { box-shadow: inset 0 0 0 2px var(--refuse); }
  input[aria-invalid='true']:focus-visible { box-shadow: inset 0 0 0 1px #fff, inset 0 0 0 3px var(--refuse); }
  /* The refusal's glyph sits under the link glyph, and its words, like the pages' names, start where the typed
     destination does: one left edge down the field. */
  .error { display: flex; align-items: flex-start; gap: 14px; max-width: 100%; box-sizing: border-box; margin: 2px 0 0; padding: 4px 8px 4px 5px; border-radius: 4px; background: var(--refuse); color: #fff; font-weight: 500; }
  .error svg { width: 14px; height: 14px; margin-top: 1px; }
  [role='listbox'] { display: flex; flex-direction: column; gap: 1px; margin: 2px 0 0; }
  [role='option'] { display: flex; align-items: center; gap: 12px; height: 24px; padding: 0 8px 0 33px; border-radius: 4px; cursor: default; white-space: nowrap; }
  [role='option'] b { flex: 0 1 auto; min-width: 3em; overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
  [role='option'] small { flex: 0 1 auto; min-width: 2em; overflow: hidden; text-overflow: ellipsis; font-size: inherit; font-weight: 400; opacity: 0.75; }
  [role='option'] span { flex: 0 1 auto; min-width: 0; margin-left: auto; overflow: hidden; text-overflow: ellipsis; font-weight: 400; }
  [role='option']:hover { background: var(--hover); }
  [role='option'][aria-selected='true'] { background: var(--ink); color: var(--select); }
  /* What a button does, and why it is unavailable, shown under it while it has keyboard focus (pointer users get the
     same words on hover): the chip's ink on the chip's blue. */
  .tip { position: absolute; top: 0; left: 0; z-index: 1; max-width: 280px; width: max-content; box-sizing: border-box; padding: 3px 8px; border-radius: 4px; background: #0f2a4f; color: #fff; font: 500 12px/16px -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif; letter-spacing: 0.005em; -webkit-font-smoothing: antialiased; white-space: normal; pointer-events: none; box-shadow: 0 0 0 1px rgb(255 255 255 / 0.65), 0 2px 6px -2px rgb(16 24 40 / 0.35); }
  .wrap { position: relative; width: max-content; max-width: var(--room, 100vw); }
  /* Narrow frames (these come last, to win over the rules above). Below 340px Remove link keeps only its glyph (and
     its name); below 250px the destination takes its own row, readable, and the actions the next. */
  @container (max-width: 340px) { button.text[data-act='remove'] { padding: 0; width: 24px; } button.text[data-act='remove'] .label { display: none; } button.text[data-act='remove'] svg { margin: 0; } }
  @container (max-width: 250px) { form .row { flex-wrap: wrap; row-gap: 2px; } form .row input { flex: 1 1 calc(100% - 28px); margin: 0; } form .row .actions { margin-left: auto; } }
`;
/** Screen pixels between the text's box and the controls under it: clear of the editor's outline round the text. */
export const CHROME_GAP = 10;
/** Screen pixels the controls keep from the frame's edges and from the site's header that stays at the top. */
export const CHROME_EDGE = 4;
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
/** A shortcut as the editor writes it on this computer. */
export const keyName = (k) => (MAC ? `⌘${k}` : `Ctrl+${k}`);
/** Lucide glyphs, the app's icon set. */
const ICONS = {
  bold: '<path d="M6 12h9a4 4 0 010 8H7a1 1 0 01-1-1V5a1 1 0 011-1h7a4 4 0 010 8"/>',
  italic: '<line x1="19" x2="10" y1="4" y2="4"/><line x1="14" x2="5" y1="20" y2="20"/><line x1="15" x2="9" y1="4" y2="20"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  unlink:
    '<path d="m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"/><path d="m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71"/><line x1="8" x2="8" y1="2" y2="5"/><line x1="2" x2="5" y1="8" y2="8"/><line x1="16" x2="16" y1="19" y2="22"/><line x1="19" x2="22" y1="16" y2="16"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  alert: '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
  h3: '<path d="M4 12h8M4 18V6M12 18V6"/><path d="M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2"/><path d="M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2"/>',
  h4: '<path d="M12 18V6M4 12h8M4 18V6M21 10v8"/><path d="M17 10v3a1 1 0 0 0 1 1h3"/>',
  blockquote:
    '<path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/>',
  ul: '<path d="M3 6h.01M3 12h.01M3 18h.01M8 6h13M8 12h13M8 18h13"/>',
  ol: '<path d="M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>',
  add: '<path d="M5 12h14M12 5v14"/>',
  remove: '<path d="M5 12h14"/>',
  up: '<path d="m5 12 7-7 7 7M12 19V5"/>',
  down: '<path d="M12 5v14m7-7-7 7-7-7"/>'
};
export const glyph = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
/** What the editor says about how to draw its controls here: the canvas zoom, and the site's pages for the link field. */
export function setChrome(p) {
  if (!p || typeof p !== 'object') return;
  if (typeof p.scale === 'number' && Number.isFinite(p.scale) && p.scale > 0.05 && p.scale < 8) bridge.chromeScale = p.scale;
  if (Array.isArray(p.pages))
    bridge.sitePages = p.pages.filter((x) => x && typeof x.title === 'string' && typeof x.route === 'string').slice(0, 1000);
  placeChrome();
}
/** Draw a control host at the editor's size, whatever the zoom, no wider than the frame. */
function scaleHost(host) {
  const k = 1 / bridge.chromeScale;
  host.style.transformOrigin = '0 0';
  host.style.transform = Math.abs(k - 1) < 1e-3 ? '' : `scale(${k})`;
  host.style.setProperty(
    '--room',
    `${Math.max(160, Math.floor(document.documentElement.clientWidth * bridge.chromeScale - 2 * CHROME_EDGE))}px`
  );
}
/**
 * The toolbar, or the link field while it is open in the toolbar's place: under the text, lined up with where the text
 * starts (its right edge in text running right to left), clear of the editor's outline round it. With no room below,
 * at the end of the frame away from the text's top, where the editor's chip is. Never above the text, where the chip
 * sits and would take the presses, and never over the site's header that stays at the top (#1109's measure), so text
 * scrolled up under it keeps its controls just below it. Always inside the frame, its scrollbar left clear.
 */
export function placeChrome() {
  if (!bridge.editing) return;
  const host = bridge.linkEditor ? bridge.linkEditor.host : bridge.toolbar ? bridge.toolbar.host : null;
  if (!host) return;
  scaleHost(host);
  const k = 1 / bridge.chromeScale;
  const r = bridge.editing.el.getBoundingClientRect();
  const edge = CHROME_EDGE * k;
  const doc = document.documentElement;
  // Text held on the screen never scrolls under the header, so it keeps its controls.
  const roof = (screenFixed(bridge.editing.el) ? 0 : coveredTop()) + edge;
  const floor = doc.clientHeight - edge;
  // Text scrolled wholly out of sight (under the site's header, or past the frame's foot) takes its controls with it,
  // rather than leaving them over other words, unless they have the keyboard; reaching them brings the text back.
  const held = host.shadowRoot && host.shadowRoot.activeElement;
  if ((r.bottom <= roof || r.top >= floor) && !held) {
    host.style.display = 'none';
    return;
  }
  host.style.display = '';
  const box = host.getBoundingClientRect();
  const w = box.width || 260 * k;
  const h = box.height || 28 * k;
  const below = r.bottom + CHROME_GAP * k;
  // No room under the text (it runs past the frame's foot): at the foot, over the text's later lines, while that
  // leaves the caret's line and the text's top in sight; else at the frame's top, away from the chip over the text.
  const foot = floor - h;
  const caret = caretRect();
  const top =
    below + h <= floor
      ? Math.max(roof, below)
      : foot >= r.top && (!caret || caret.bottom + CHROME_GAP * k <= foot)
        ? Math.max(roof, foot)
        : roof;
  const x = getComputedStyle(bridge.editing.el).direction === 'rtl' ? r.right - w : r.left;
  host.style.top = `${Math.round(top)}px`;
  host.style.left = `${Math.round(Math.max(edge, Math.min(x, doc.clientWidth - w - edge)))}px`;
}

/**
 * A box for the editor's own controls drawn in the page. They are the editor's, in its language and direction: a page
 * that runs right to left would otherwise turn their rows around, against the arrow keys that move along them.
 */
export function editorHost() {
  const host = document.createElement('div');
  host.lang = 'en';
  host.dir = 'ltr';
  return host;
}
