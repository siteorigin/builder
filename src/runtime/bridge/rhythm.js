// ---------------------------------------------------------------------------
// Page rhythm: how the page's sections follow one another, from their rendered geometry, painted backgrounds,
// heading sizes and filled buttons. Advice on composition only, never a defect: three sections in a row with one
// layout on one background, an inner heading as large as the page's h1, filled buttons in section after section.
// ---------------------------------------------------------------------------

import { textPreview } from './dom.js';
import { backgroundOf, colorReader, contrastOf, hexOf, luminance, NONE, onCanvas, over, pm } from './colors.js';
import {
  boxChildren,
  boxed,
  boxOf,
  boxRect,
  CHILD_NODES,
  childrenOf,
  crossing,
  drawn,
  findingDesc,
  layerCache,
  parentOf,
  PHONE_MAX_WIDTH,
  visuallyHidden
} from './readability.js';

/** How many sections in a row make a run worth a note. */
const RHYTHM_RUN = 3;
/** How deep the walk into a section looks for the layout that sets its columns. */
const MAX_LAYOUT_DEPTH = 12;
/** How much of the page one rhythm measurement looks at: sections, controls and headings. */
const MAX_RHYTHM_SECTIONS = 200;
const MAX_RHYTHM_CONTROLS = 400;
const MAX_RHYTHM_HEADINGS = 300;
/** Two surfaces this close in luminance (0-1) are the same tone. */
const SAME_LUMINANCE = 0.001;
/** A filled button: at most this tall, with a fill this opaque and this far from what is around it. */
const BUTTON_MAX_HEIGHT = 96;
const BUTTON_MIN_ALPHA = 0.8;
const BUTTON_MIN_CONTRAST = 1.5;
/** Pictures in a peer or a section covering this share of it make it a picture rather than a text box. */
const MEDIA_SHARE = 0.4;
const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const countWord = (n) => NUMBER_WORDS[n] || String(n);
const PICTURES = 'img, video, canvas, iframe, object, embed, svg image, picture, .so-img';
const TEXT_BLOCKS = 'h1, h2, h3, h4, h5, h6, p';
const HEADINGS = 'h1, h2, h3';
const CONTROLS = 'a[href], button, input[type="submit"], input[type="button"], [role="button"]';
/** A level with more boxes than this is a list, not a layout of columns; the walk visits at most this many levels. */
const MAX_LEVEL_BOXES = 60;
const MAX_LAYOUT_VISITS = 40;
/** offsetWidth, offsetHeight, clientLeft, clientTop, clientWidth and clientHeight, read as the element's own. */
const METRICS = ['offsetWidth', 'offsetHeight', 'clientLeft', 'clientTop', 'clientWidth', 'clientHeight'].map(
  (k) => Object.getOwnPropertyDescriptor(k.startsWith('offset') ? HTMLElement.prototype : Element.prototype, k).get
);
/** The longest report that keeps its rhythm notes, well inside the longest message the editor accepts (200,000). */
export const MAX_REPORT_CHARS = 190_000;

/**
 * The page's top-level sections in the order the page lists them: the outermost elements rendered for each of
 * `rootIds`, as the generator marks the nodes of the tree the page shows (`own`: `page:<id>`, or a collection entry's
 * `template:<collection id>`) and what a placement in it renders (`<own>|<placement>|…`). Each keeps the boxes it lays out (looking through wrappers that make none) and the
 * address of its placement; a section that rendered nothing has no boxes. `others`: the page's own markup outside
 * every section listed (one the editor removed, on a load from before then), which still shows between them.
 */
function pageSections(own, rootIds, deadline) {
  const wanted = new Map(rootIds.map((id, i) => [id, i]));
  const found = rootIds.map(() => []);
  const strays = [];
  // Each element counts once, under the outermost element of its section: document order puts that one first.
  const outer = new Map();
  const within = (el, key) => {
    for (let e = parentOf(el); e; e = parentOf(e)) if (outer.get(e) === key) return true;
    return false;
  };
  for (const [i, el] of [...document.querySelectorAll(`[data-so-ctx^="${CSS.escape(own)}"]`)].entries()) {
    if (i % 200 === 0 && Date.now() > deadline) return null;
    const ctx = el.getAttribute('data-so-ctx');
    const key = ctx === own ? el.getAttribute('data-so-node') : ctx.startsWith(own + '|') ? ctx.slice(own.length + 1).split('|')[0] : null;
    if (!key) continue;
    if (!wanted.has(key)) {
      strays.push(el);
      continue;
    }
    if (within(el, key)) continue;
    outer.set(el, key);
    found[wanted.get(key)].push(el);
  }
  // At most one box more than a layout of columns has: a section of more (a long list a code component renders
  // directly) is not measured, and the first boxes still place it on the page.
  const boxesOf = (els) => {
    const boxes = [];
    let seen = 0;
    let late = false;
    const visit = (el) => {
      if (late || boxes.length > MAX_LEVEL_BOXES || (++seen % 200 === 0 && (late = Date.now() > deadline))) return;
      if (getComputedStyle(el).display !== 'contents') {
        if (drawn(el) && boxRect(el).height >= 1) boxes.push(el);
        return;
      }
      for (const c of childrenOf(el)) visit(c);
    };
    els.forEach(visit);
    return boxes;
  };
  const areaOf = (boxes) => {
    let a = null;
    for (const b of boxes) {
      const r = boxRect(b);
      a = a
        ? {
            left: Math.min(a.left, r.left),
            top: Math.min(a.top, r.top),
            right: Math.max(a.right, r.right),
            bottom: Math.max(a.bottom, r.bottom)
          }
        : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    }
    return a && { ...a, width: a.right - a.left, height: a.bottom - a.top };
  };
  const sections = rootIds.map((id, i) => {
    const boxes = boxesOf(found[i]);
    return { id, n: i + 1, boxes, desc: { ctx: own, node: id, items: '' }, area: areaOf(boxes) };
  });
  // Content placed inside a section (a slot's) is that section's; markup inside other markup counts once.
  const held = new Set(found.flat());
  const others = [];
  for (const [i, el] of strays.entries()) {
    if (i % 200 === 0 && Date.now() > deadline) return null;
    let inside = false;
    for (let e = parentOf(el); e && !inside; e = parentOf(e)) inside = held.has(e);
    held.add(el);
    if (inside) continue;
    const boxes = boxesOf([el]);
    if (!boxes.length) continue;
    // More than the page lists: not a page whose order can be told.
    if (others.length >= MAX_RHYTHM_SECTIONS) return null;
    others.push({ el, boxes, area: areaOf(boxes) });
  }
  return { sections, others };
}

/**
 * The colour painted behind everything inside `el`: every background from the canvas up to it, composited with their
 * alpha. Null when only pixels could say: an image or gradient shows, something on the way is faded, or a layer of
 * its own (a ::before tint) lies over it.
 */
function surfaceOf(el, layerOf) {
  const chain = [];
  for (let e = el; e && e.nodeType === 1; e = parentOf(e)) chain.unshift(e);
  const layers = chain.map(layerOf);
  let cover = -1;
  for (let i = layers.length - 1; i >= 0 && cover < 0; i--) if (layers[i].covers) cover = i;
  if (layers.some((l) => l.opacity < 1) || layers[layers.length - 1].overlays.length) return null;
  let p = NONE;
  for (let i = Math.max(cover, 0); i < layers.length; i++) {
    if (layers[i].image.kind !== 'none') return null;
    p = over(pm(layers[i].bg), p);
  }
  return onCanvas(p);
}

/** The share of `box` the pictures inside `el` cover, the largest one counted (a photo behind a hero, say). */
function pictureShare(el, box) {
  const area = box.width * box.height;
  if (!area) return 0;
  let most = 0;
  for (const p of [el, ...el.querySelectorAll(PICTURES)]) {
    if (p === el && !el.matches(PICTURES)) continue;
    if (!drawn(p)) continue;
    const c = crossing(boxOf(boxRect(p)), box);
    if (c.w > 0 && c.h > 0) most = Math.max(most, (c.w * c.h) / area);
  }
  return most;
}

/**
 * The boxes `el` lays out in the flow, side by side or stacked: shown, of a size, and not out of the flow or inline.
 * Null when it has more than a layout of columns has (a long list), which is not measured.
 */
function flowBoxes(el) {
  if (childrenOf(el).length > MAX_LEVEL_BOXES) return null;
  const kids = boxChildren(el);
  if (kids.length > MAX_LEVEL_BOXES) return null;
  const out = [];
  for (const c of kids) {
    const s = getComputedStyle(c);
    if (s.display === 'none' || s.display === 'inline' || s.position === 'absolute' || s.position === 'fixed') continue;
    if (!drawn(c) || visuallyHidden(c, s)) continue;
    const r = boxRect(c);
    if (r.width > 1 && r.height > 1) out.push({ el: c, r: boxOf(r) });
  }
  return out;
}

/** Whether `el` shows text a reader sees (text for screen readers only does not count), from its first text nodes. */
function showsText(el) {
  const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = tw.nextNode(), n = 0; t && n < 100; t = tw.nextNode(), n++)
    if (t.textContent.trim() && parentOf(t) && drawn(parentOf(t)) && !visuallyHidden(boxed(parentOf(t)))) return true;
  return false;
}

/** Whether text sits directly in `el` (a paragraph, a heading): the walk into a section stops there. */
function holdsText(el) {
  for (const c of CHILD_NODES.call(el)) if (c.nodeType === Node.TEXT_NODE && c.textContent.trim()) return true;
  return false;
}

/**
 * Boxes of one level that sit side by side across the section, grouped into columns: null when they are stacked, or
 * when the boxes beside each other span less than half the section (a row of buttons, a pair of badges);
 * `{ unknown: true }` when rows of them do not line up (two cards over three), which no one column count describes.
 */
function columnsOf(level, width) {
  const rows = [];
  for (const b of [...level].sort((a, c) => a.r.y - c.r.y)) {
    const row = rows.find((r) => {
      const c = crossing(r[0].r, b.r);
      return c.h >= Math.min(r[0].r.height, b.r.height) / 2;
    });
    if (row) row.push(b);
    else rows.push([b]);
  }
  const multi = rows.filter((r) => r.length > 1);
  const beside = multi.flat();
  if (!beside.length) return null;
  const left = Math.min(...beside.map((b) => b.r.x));
  const span = Math.max(...beside.map((b) => b.r.x + b.r.width)) - left;
  if (span < width / 2) return null;
  // Columns by where the fullest row's boxes start, allowing for rounding; a short last row still lines up with them.
  const fullest = multi.reduce((a, r) => (r.length > a.length ? r : a));
  const lanes = [...fullest].sort((a, c) => a.r.x - c.r.x).map((b) => ({ x: b.r.x, boxes: [] }));
  for (const b of beside) {
    const lane = lanes.find((l) => Math.abs(l.x - b.r.x) <= 2);
    if (!lane) return { unknown: true };
    lane.boxes.push(b);
  }
  return { lanes, span, peers: beside };
}

/** Whether boxes are the same kind of thing repeated (cards of a grid), by their tag and classes. */
const alike = (boxes) => boxes.every((b) => b.el.tagName === boxes[0].el.tagName && b.el.className === boxes[0].el.className);

/**
 * The layout that sets a section's columns: walking in from its box through the biggest box of each stacked level,
 * the first level whose boxes sit side by side across the section. A split (two different regions, the side its
 * picture is on, and their proportions), a grid of repeated peers (cards, pictures or a strip of small items), or one
 * column (centred or not). A box nearly as big as the biggest (a second grid under the first) is walked too, and
 * columns it finds that differ make the layout unknown (null), as do rows that do not line up, a level with more
 * boxes than columns have, and running out of time. On the way, each box of the walk that paints its own surface
 * over much of the section is one of its panels, outermost first.
 */
function layoutOf(section, layerOf, deadline) {
  const { area } = section;
  const sectionArea = area.width * area.height;
  const UNKNOWN = {};
  if (section.boxes.length > MAX_LEVEL_BOXES) return null;
  const panels = [];
  let visits = 0;
  // Columns found ({ key, words }), null for none (a column of text), or UNKNOWN.
  const walk = (level, depth, main) => {
    if (depth >= MAX_LAYOUT_DEPTH || ++visits > MAX_LAYOUT_VISITS || Date.now() > deadline) return UNKNOWN;
    const cols = level.length > 1 ? columnsOf(level, area.width) : null;
    if (cols) return cols.unknown ? UNKNOWN : describeColumns(cols);
    const byArea = [...level].sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height);
    const big = byArea[0].r.width * byArea[0].r.height;
    let found = null;
    for (const [i, box] of byArea.slice(0, 3).entries()) {
      if (i > 0 && box.r.width * box.r.height < big / 2) break;
      // A panel inside the band (a Call to action's brand box) is part of the section's look.
      if (main && i === 0 && depth > 0 && layerOf(box.el).covers && big >= sectionArea * 0.4) panels.push(surfaceOf(box.el, layerOf));
      const kids = holdsText(box.el) ? [] : flowBoxes(box.el);
      if (kids === null) return UNKNOWN;
      if (!kids.length) continue;
      const got = walk(kids, depth + 1, main && i === 0);
      if (got === UNKNOWN || (got && found && got.key !== found.key)) return UNKNOWN;
      found = found || got;
    }
    return found;
  };
  const got = walk(
    section.boxes.map((el) => ({ el, r: boxOf(boxRect(el)) })),
    0,
    true
  );
  if (got === UNKNOWN) return null;
  if (got) return { ...got, panels };
  const heading = section.boxes.map((b) => (b.matches(TEXT_BLOCKS) ? b : b.querySelector(TEXT_BLOCKS))).find(Boolean);
  const centered = !!heading && getComputedStyle(heading).textAlign === 'center';
  return { key: `column:${centered ? 'center' : 'start'}`, words: centered ? 'one centered column' : 'one column', panels };
}

/** What a level of boxes side by side is: its key (equal keys are the same layout) and the words for it. */
function describeColumns({ lanes, span, peers }) {
  const n = lanes.length;
  const shares = lanes.map((l) => Math.round((Math.max(...l.boxes.map((b) => b.r.width)) / span) * 20) * 5);
  const media = (b) => pictureShare(b.el, b.r) >= MEDIA_SHARE;
  // Two columns, one of them a picture: a split, and which side its picture is on. Where the two are wrapped alike, the
  // picture's column holds no text at all (two cards, one with a photo, are still two cards).
  const alikePeers = alike(peers);
  const picture = (b) => media(b) && (!alikePeers || !showsText(b.el));
  const side = n === 2 ? lanes.findIndex((l) => l.boxes.every(picture)) : -1;
  const pictured = side >= 0 && !lanes[1 - side].boxes.every(media);
  if (n === 2 && (pictured || !alikePeers)) {
    const where = pictured ? ` with the picture on the ${side === 0 ? 'left' : 'right'}` : '';
    return { key: `split:${pictured ? (side === 0 ? 'start' : 'end') : 'none'}:${shares.join('/')}`, words: `two columns${where}` };
  }
  const kind = peers.every(media)
    ? 'pictures'
    : peers.every((b) => b.r.height < 100 && !b.el.querySelector('p, h1, h2, h3, h4, h5, h6'))
      ? 'items'
      : 'cards';
  const even = Math.max(...shares) - Math.min(...shares) <= 5;
  const words =
    kind === 'items' ? `a row of ${countWord(n)} small items` : `${countWord(n)} ${kind === 'pictures' ? 'picture' : 'card'} columns`;
  return { key: `grid:${kind}:${n}:${even ? 'even' : shares.join('/')}`, words };
}

/**
 * Whether a box can be seen where it is laid out: in the viewport's width, and not scrolled or clipped out of a box
 * around it (on each axis the box clips, inside its padding edge).
 */
function inView(el, r, vw, stop) {
  if (r.right <= 0 || r.left >= vw) return false;
  for (let e = parentOf(el); e && e !== parentOf(stop); e = parentOf(e)) {
    const s = getComputedStyle(e);
    const clipsX = s.overflowX !== 'visible';
    const clipsY = s.overflowY !== 'visible';
    if (!clipsX && !clipsY) continue;
    // Its padding box where it is drawn: a scaled box draws its own sizes scaled.
    // Read through the prototypes: a form's control named "offsetWidth" would hide the form's own.
    const b = boxRect(e);
    const [ow, oh, cl, ct, cw, ch] = METRICS.map((get) => Number(get.call(e)));
    const sx = ow > 0 ? b.width / ow : 1;
    const sy = oh > 0 ? b.height / oh : 1;
    const pad = { x: b.left + cl * sx, y: b.top + ct * sy, width: cw * sx, height: ch * sy };
    const c = crossing(boxOf(r), pad);
    if ((clipsX && c.w <= 1) || (clipsY && c.h <= 1)) return false;
  }
  return true;
}

/**
 * The filled buttons in a section: controls with a name, padded like a button, filled with an opaque colour that
 * stands out from the surface around them, and in view (not on a slide waiting off screen). Links to nowhere, linked
 * cards and pictures, tabs, toggles and menus are left out, as are outlined and text-style buttons.
 */
function filledButtons(section, layerOf, read, budget, vw) {
  let n = 0;
  for (const b of section.boxes) {
    for (const el of [b, ...b.querySelectorAll(CONTROLS)]) {
      if (!el.matches(CONTROLS)) continue;
      if (budget.controls-- <= 0) return n;
      if (el.closest('nav, summary, [role="tablist"], [role="menu"], [role="menubar"], :disabled, [aria-disabled="true"]')) continue;
      // A button that opens a dialog (a booking form) is an action; one that opens a menu or a list is not.
      if (el.matches('[aria-expanded], [aria-haspopup]:not([aria-haspopup="dialog"]), [aria-controls], [aria-pressed], [role="tab"]'))
        continue;
      if (el.tagName === 'A' && /^#?$/.test((el.getAttribute('href') || '').trim())) continue;
      if (el.querySelector(`${PICTURES}, p, li, h1, h2, h3, h4, h5, h6, figure`)) continue;
      const name = ((el.tagName === 'INPUT' ? el.value : el.textContent) || el.getAttribute('aria-label') || '').trim();
      if (!name || name.length > 60 || !drawn(el)) continue;
      const s = getComputedStyle(el);
      const r = boxRect(el);
      if (visuallyHidden(el, s) || s.display === 'inline' || r.height > BUTTON_MAX_HEIGHT || !inView(el, r, vw, b)) continue;
      if (
        (parseFloat(s.paddingTop) + parseFloat(s.paddingBottom)) / 2 < 4 ||
        (parseFloat(s.paddingLeft) + parseFloat(s.paddingRight)) / 2 < 8
      )
        continue;
      const fill = read(s.backgroundColor);
      const image = backgroundOf(s.backgroundImage, read);
      const around = surfaceOf(parentOf(el), layerOf);
      if (!around) continue;
      // Filled all over (a gradient at every one of its colours) and standing out from the surface around it.
      const stands = (c) => c.a >= BUTTON_MIN_ALPHA && contrastOf(onCanvas(over(pm(c), pm(around))), around) >= BUTTON_MIN_CONTRAST;
      if (image.kind === 'gradient' ? image.stops.every(stands) : image.kind === 'none' && !!fill && stands(fill)) n++;
    }
  }
  return n;
}

/**
 * Notes on the page's rhythm (see the section above), for a page of two or more sections; null when the page cannot
 * be measured in time. At phone width, where sections stack into one column by design, only sections that still set
 * columns side by side compare layouts. Runs are of sections the page lists one after another that also show one
 * after another. Each rule gives at most one note: its longest run, or its largest heading.
 */
export function rhythm(vw, page, deadline) {
  const read = colorReader();
  try {
    const found = pageSections(page.ctx, page.rootIds.slice(0, MAX_RHYTHM_SECTIONS), deadline);
    if (!found) return null;
    const { sections, others } = found;
    if (sections.filter((s) => s.boxes.length).length < 2) return null;
    const layerOf = layerCache(read);
    const tone = (a, b) => !!a && !!b && Math.abs(luminance(a) - luminance(b)) <= SAME_LUMINANCE;
    const budget = { controls: MAX_RHYTHM_CONTROLS };
    for (const s of sections) {
      if (Date.now() > deadline) return null;
      if (!s.boxes.length) continue;
      // The surface behind the section: one band, or boxes that all sit on the same one.
      const surfaces =
        s.boxes.length > MAX_LEVEL_BOXES
          ? [null]
          : s.boxes.map((b) => (pictureShare(b, boxOf(boxRect(b))) < 0.5 ? surfaceOf(b, layerOf) : null));
      s.surface = surfaces.every((c) => tone(c, surfaces[0])) ? surfaces[0] : null;
      // At phone width most sections stack into one column by design: only columns still side by side compare.
      s.layout = layoutOf(s, layerOf, deadline);
      if (s.layout && vw < PHONE_MAX_WIDTH && s.layout.key.startsWith('column:')) s.layout = null;
      s.buttons = s.boxes.length > MAX_LEVEL_BOXES ? 0 : filledButtons(s, layerOf, read, budget, vw);
    }
    if (Date.now() > deadline) return null;
    const notes = [];
    // Where each section shows down the page (a page's styles can show them in another order than it lists them),
    // among the page's own markup that is in no section listed.
    [...sections.filter((s) => s.boxes.length), ...others]
      .sort((a, b) => a.area.top - b.area.top || (a.n ?? Infinity) - (b.n ?? Infinity))
      .forEach((s, i) => (s.shown = i));
    // Runs of sections in a row: shown one after another and below each other (not side by side in one band), and
    // unbroken by one that rendered nothing (a page the preview has not caught up with). Below means starting past
    // the middle of the one before: a section pulled up over its neighbour still follows it.
    const next = (prev, s) =>
      !!prev.boxes.length && !!s.boxes.length && s.shown === prev.shown + 1 && s.area.top > prev.area.top + prev.area.height / 2;
    const longest = (same) => {
      let best = null;
      let start = 0;
      for (let i = 1; i <= sections.length; i++) {
        if (i < sections.length && next(sections[i - 1], sections[i]) && same(sections[start], sections[i])) continue;
        if (sections[start].boxes.length && i - start >= RHYTHM_RUN && (!best || i - start > best.length)) best = sections.slice(start, i);
        start = i;
      }
      return best;
    };
    const samePanels = (a, b) => a.length === b.length && a.every((c, i) => tone(c, b[i]));
    const sameLook = (first, s) =>
      !!first.layout &&
      !!s.layout &&
      first.layout.key === s.layout.key &&
      tone(first.surface, s.surface) &&
      samePanels(first.layout.panels, s.layout.panels);
    const repeated = longest((first, s) => sameLook(first, s));
    const ends = (run) => ({
      sections: { first: run[0].n, last: run[run.length - 1].n },
      desc: run[0].desc,
      with: { desc: run[run.length - 1].desc }
    });
    if (repeated) {
      const bg = hexOf(repeated[0].surface);
      notes.push({
        kind: 'repeated-layout',
        ...ends(repeated),
        layout: repeated[0].layout.words,
        background: bg,
        message: `Sections ${repeated[0].n}–${repeated[repeated.length - 1].n} use the same layout (${repeated[0].layout.words}) on the same background (${bg}), ${countWord(repeated.length)} in a row. Change the layout or the background tone of one of them so the page has a rhythm.`
      });
    }
    const crowded = longest((first, s) => first.buttons > 0 && s.buttons > 0);
    if (crowded) {
      const total = crowded.reduce((n, s) => n + s.buttons, 0);
      notes.push({
        kind: 'crowded-actions',
        ...ends(crowded),
        buttons: total,
        message: `Sections ${crowded[0].n}–${crowded[crowded.length - 1].n} each have a filled button (${total} in all), ${countWord(crowded.length)} sections in a row. Keep filled buttons for the page's main actions and give the others a secondary or text style.`
      });
    }
    // Headings: inner headings as large as the page's one h1, which must be in a section it lists (any other h1 shown
    // anywhere makes two). A page with more headings than one inspection measures is left alone.
    if (Date.now() > deadline) return null;
    const seen = (h) => h.textContent.trim() && drawn(h) && !visuallyHidden(h);
    const allH1 = [...document.querySelectorAll('h1')];
    const heads = [];
    for (const s of sections)
      for (const b of s.boxes)
        for (const h of [b, ...b.querySelectorAll(HEADINGS)]) if (h.matches(HEADINGS) && heads.length <= MAX_RHYTHM_HEADINGS) heads.push(h);
    const listed = heads.length <= MAX_RHYTHM_HEADINGS && allH1.length <= MAX_RHYTHM_HEADINGS;
    const shown = listed ? heads.filter(seen) : [];
    const h1s = listed && allH1.filter(seen).length === 1 ? shown.filter((h) => h.tagName === 'H1') : [];
    if (h1s.length === 1) {
      const top = parseFloat(getComputedStyle(h1s[0]).fontSize);
      const big = shown
        .filter((h) => h.tagName !== 'H1')
        .map((h) => ({ h, size: parseFloat(getComputedStyle(h).fontSize) }))
        .filter((x) => x.size >= top - 0.01);
      if (big.length) {
        const worst = big.reduce((a, b) => (b.size > a.size ? b : a));
        const level = worst.h.tagName.toLowerCase();
        const px = (v) => `${Math.round(v * 10) / 10}px`;
        const others = big.length - 1;
        const desc = findingDesc(worst.h);
        const h1Desc = findingDesc(h1s[0]);
        notes.push({
          kind: 'heading-scale',
          ...(desc ? { desc } : {}),
          text: textPreview(worst.h),
          heading: level,
          size: Math.round(worst.size * 10) / 10,
          h1Size: Math.round(top * 10) / 10,
          ...(others ? { others } : {}),
          with: { ...(h1Desc ? { desc: h1Desc } : {}), text: textPreview(h1s[0]) },
          message: `This ${level} is ${px(worst.size)}, ${worst.size > top ? 'larger than' : 'as large as'} the page's h1 (${px(top)})${others ? `, as ${others === 1 ? 'is one other inner heading' : `are ${others} other inner headings`}` : ''}. Make inner headings smaller than the h1 so the page has one clear top level.`
        });
      }
    }
    return notes;
  } catch {
    // Markup the measurement cannot read leaves the rhythm out, never the report.
    return null;
  } finally {
    try {
      read.dispose();
    } catch {
      // A page's own element of the probe's name: the probe is left, never the report.
    }
  }
}
