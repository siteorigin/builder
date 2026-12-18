// ---------------------------------------------------------------------------
// What the editor outlines, measured at most once a frame and reported: the selection, the element hovered, the item
// revealed, spacing, empty slots, others' marks, and the outline the page draws while it scrolls
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { inFront } from './header.js';
import { anchorOf, ownBoxOf, emptyArea, findAll, headerBoxes, rectOf, sameDesc, selectedTexts, send } from './dom.js';
import { placeGhost } from './ghost.js';
import { handlePartsReport, handleRowsReport, layoutReport, spacingOf } from './spacing.js';
import { marginCollapse } from './collapse.js';
import { keepInView, sampleSelection } from './keep-in-view.js';
import { marginNearby, nearbyBoxes, ownBoxes } from './nearby.js';
import { retryScroll, settleShown } from './scroll-to.js';
import { placeReveal, reconcileReveal, revealRoots } from './reveal.js';
import { reconcileHidden } from './hidden-reveal.js';
import { motionRestBox } from './scroll-motion-preview.js';

let raf = 0;
export function scheduleRects() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    if (bridge.revealDirty) reconcileReveal();
    else if (bridge.revealPlace) placeReveal();
    // What the selection needs shown where the page hides it, once the page has changed (#4516).
    if (bridge.hiddenDirty) reconcileHidden();
    retryScroll();
    settleShown();
    keepInView();
    sendRects();
    // Checked again every frame while a change of width settles, or a scroll the editor asked for settles, whatever
    // moves the page meanwhile.
    if (bridge.keepHold || bridge.shownHold) scheduleRects();
  });
}
let measuringMs = 0;
/** The most selected elements with no size reported where they sit (#4515). */
const MAX_ANCHORS = 40;
/** Where a point given as shares of the page's whole width and height is in the frame now: a box of no size. */
function pointBox(point) {
  const root = document.documentElement;
  const width = Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0);
  const height = Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0);
  return { x: point.x * width - scrollX, y: point.y * height - scrollY, width: 0, height: 0 };
}
/**
 * The marks a `track` names, as far as they are well formed: at most 80 (the others' outlines and pointers, then up to
 * 30 comment pins, #4547), each keyed, an element or a point, and for an element the page shows several copies of, the
 * one it is (`nth`, in the page's order).
 */
export function marksOf(list) {
  if (!Array.isArray(list)) return [];
  const share = (n) => typeof n === 'number' && n >= 0 && n <= 1;
  return list
    .flatMap((m) => {
      if (!m || typeof m.key !== 'string' || m.key.length > 8192) return [];
      const desc = m.desc && typeof m.desc.ctx === 'string' && typeof m.desc.node === 'string' ? m.desc : null;
      const point = m.point && share(m.point.x) && share(m.point.y) ? { x: m.point.x, y: m.point.y } : null;
      const nth = desc && Number.isInteger(m.nth) && m.nth >= 0 && m.nth < 10000 ? m.nth : null;
      // A container a scroll motion jump was made to (#5936): measured where it rests as well.
      const motion = desc && m.motion === true;
      return desc || point ? [{ key: m.key, desc, point, ...(nth !== null ? { nth } : {}), ...(motion ? { motion } : {}) }] : [];
    })
    .slice(0, 80);
}
export const sameMarks = (a, b) =>
  a.length === b.length &&
  a.every(
    (m, i) =>
      m.key === b[i].key &&
      sameDesc(m.desc, b[i].desc) &&
      m.nth === b[i].nth &&
      m.motion === b[i].motion &&
      m.point?.x === b[i].point?.x &&
      m.point?.y === b[i].point?.y
  );
/** A divider the page renders: a plain rule, or one of the decorative rules drawn in its place. */
export function isSeparator(el) {
  return el.tagName === 'HR' || el.classList.contains('so-band') || el.classList.contains('so-band-icon');
}
/**
 * How wide the nearest query container around an element is (its content box, which its container queries measure),
 * or null with none around it: whether the Style section's container widths reach the element at this preview width
 * (#4139). A theme's own CSS can make a box a query container as well as the element's styles can, so only the page
 * can say.
 */
function queryWidthOf(el) {
  const px = (v) => Number.parseFloat(v) || 0;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const s = getComputedStyle(p);
    const type = ` ${s.containerType} `;
    // The nearest container that can answer a width query: one sized both ways, or by its inline size where that runs
    // across the page. One in vertical writing cannot say how wide it is, and the query looks past it.
    const answers = type.includes(' size ') || (type.includes(' inline-size ') && s.writingMode === 'horizontal-tb');
    if (s.display === 'contents' || !answers) continue;
    const width = Number.parseFloat(s.width);
    if (!Number.isFinite(width)) continue;
    // Its content box, from the used width (fractional, as the queries compare it, where clientWidth is rounded):
    // `width` is that box already, or under border-box that box with its padding and borders; less a classic
    // scrollbar's gutter either way, which the query does not count.
    const borders = px(s.borderLeftWidth) + px(s.borderRightWidth);
    const gutter = p.offsetWidth - p.clientWidth - borders;
    const sides =
      (s.boxSizing === 'border-box' ? px(s.paddingLeft) + px(s.paddingRight) + borders : 0) + (gutter >= 2 ? Math.round(gutter) : 0);
    return Math.max(0, Math.round((width - sides) * 100) / 100);
  }
  return null;
}
/** Which of a box's margins collapse into a larger one: a page the reading trips on (odd markup) still gets its report. */
function collapseOf(el) {
  try {
    return marginCollapse(el);
  } catch {
    return null;
  }
}

/** On a button with no link while it is selected itself: the editor's rings are drawn around it, not its dashes. */
export const UNLINKED_SELECTED = 'data-so-unlinked-selected';
/**
 * Marks the buttons with no link that the selection's rings are drawn around: one selected itself, or one that is all a
 * code placement shows. One inside a larger selection keeps its dashes. `els` are the selected elements, `boxes` theirs.
 */
function markUnlinked(els, boxes) {
  const want = new Set();
  els.forEach((el, i) => {
    const own = ownBoxOf(el);
    // Through the prototype: a form's control named "hasAttribute" would hide the form's own.
    if (!Element.prototype.hasAttribute.call(own, 'data-so-unlinked')) return;
    if (own !== el) {
      // A code placement showing more beside the button: its rings are around all of it.
      const a = boxes[i];
      const b = rectOf(own, true);
      if (!a || !b || a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height) return;
    }
    want.add(own);
  });
  // Any other element with the mark: the last selection's, or a copy made of a marked one (a duplicate's stand-in).
  for (const el of document.querySelectorAll(`[${UNLINKED_SELECTED}]`)) if (!want.has(el)) el.removeAttribute(UNLINKED_SELECTED);
  for (const el of want) if (!el.hasAttribute(UNLINKED_SELECTED)) el.setAttribute(UNLINKED_SELECTED, '');
}

export function sendRects() {
  const t0 = bridge.timeRects ? performance.now() : 0;
  const selEls = bridge.selected ? findAll(bridge.selected) : [];
  // Only what the page shows: a selection in a closed disclosure's body has no box, rather than one over what follows
  // the disclosure (#6423).
  const selBoxes = selEls.map((el) => rectOf(el, true));
  markUnlinked(selEls, selBoxes);
  sampleSelection(selEls, selBoxes);
  const sel = selBoxes.filter(Boolean);
  // Each selected element with no size (an empty container, a wrapper with nothing in it) is reported where it sits,
  // after those with a box, marked as such (#4515): the editor draws a hairline there, and its chip on the first when
  // nothing selected has a box. Nothing else is measured on one: it has no box to keep in view, outline while scrolling,
  // space or add around. At most a few dozen, since each looks around it on every frame; one hidden at this width is
  // passed over at little cost and counts for none.
  const anchors = [];
  for (let i = 0; i < selEls.length && anchors.length < MAX_ANCHORS; i++) {
    const at = selBoxes[i] ? null : anchorOf(selEls[i]);
    if (at) anchors.push({ ...at, anchor: true });
  }
  const headers = headerBoxes();
  placeGhost(sel, headers);
  // A slot's placeholder is outlined where it first shows: a copy hidden at this width (a layout's mobile copy on
  // desktop) has no box to outline.
  const hovEls = bridge.hovered && bridge.mode === 'edit' ? findAll(bridge.hovered) : [];
  // A part shown more than once (a header's menu links) is outlined where the pointer is on it, else where it first
  // shows. Called from Node: a form's control named "contains" shadows the method.
  const under =
    typeof bridge.hovered?.slot === 'string' || !bridge.pointerEl?.isConnected
      ? null
      : hovEls.find((el) => el === bridge.pointerEl || Node.prototype.contains.call(el, bridge.pointerEl));
  const underBox = under ? rectOf(under) : null;
  // The one showing outlined, with its box: what is around it is measured beside the same element.
  let shown = underBox ? { el: under, box: underBox } : null;
  for (const el of shown ? [] : typeof bridge.hovered?.slot === 'string' ? hovEls : hovEls.slice(0, 1)) {
    const box = rectOf(el);
    if (!box) continue;
    shown = { el, box };
    break;
  }
  const hov = shown ? [shown.box] : [];
  // What the element's name would cover, above or below it: none for a placement's empty slot, whose name is inside it.
  const nearby = shown && typeof bridge.hovered.slot !== 'string' ? nearbyBoxes(shown.el, shown.box) : [];
  // What the name would cover inside it, where a tall container carries it.
  const within = shown && typeof bridge.hovered.slot !== 'string' ? ownBoxes(shown.el, shown.box) : [];
  // A divider between items is not part of the item it follows.
  const rev = revealRoots()
    .filter((el) => !isSeparator(el))
    .map(rectOf)
    .filter(Boolean);
  // The padding, border and margin of the first selected box the editor outlines, for its spacing handles, with
  // what it measured so a report from before a new selection is never taken for it.
  const first = selBoxes.findIndex(Boolean);
  // A code component's marked part is measured only where its component lets its size or spacing be dragged (#4900):
  // otherwise its author's code lays it out. A placement's empty slot never is: its placeholder is the editor's own.
  const part = bridge.selected?.part || '';
  // A code placement's own box is its root element, inside its wrapper (ownBoxOf).
  const boxEl = first >= 0 ? ownBoxOf(selEls[first]) : null;
  const box =
    bridge.mode === 'edit' && boxEl && (!part || bridge.handlesPart) && bridge.selected.slot === undefined
      ? spacingOf(boxEl, !!part)
      : null;
  // Read in the same pass, after the boxes above have brought the page's layout up to date: no further reflow.
  const collapse = box ? collapseOf(boxEl) : null;
  const spacing = box && {
    ...box,
    layout: layoutReport(boxEl, bridge.selected),
    ...(collapse ? { collapse } : {}),
    ctx: bridge.selected.ctx,
    node: bridge.selected.node,
    items: bridge.selected.items || '',
    ...(part ? { part } : {}),
    ...(part && bridge.selected.partItem ? { partItem: bridge.selected.partItem } : {})
  };
  // Each tracked slot's placeholder where it first shows, with what it was measured for.
  const slots =
    bridge.mode === 'edit'
      ? bridge.trackedSlots.flatMap((desc) => {
          const box = findAll(desc).map(rectOf).find(Boolean);
          return box ? [{ desc, box }] : [];
        })
      : [];
  const marks = bridge.trackedMarks.flatMap((m) => {
    const els = m.desc ? findAll(m.desc) : [];
    // The copy it names (a comment pin's, #4547), only while that copy is there and shows; otherwise the first copy that
    // shows. An element that shows nowhere at this width (a spotlight on a copy hidden here) falls back to its point.
    const shows = (r) => r && (r.width || r.height);
    const own = m.nth !== undefined ? (els[m.nth] ? rectOf(els[m.nth]) : null) : els.map(rectOf).find(shows);
    const box = (shows(own) ? own : null) ?? (m.point ? pointBox(m.point) : null);
    if (!box) return [];
    // Where a container moving with the scroll rests, under its own key beside it.
    const el = m.motion && shows(own) ? (m.nth !== undefined ? els[m.nth] : els.find((e) => shows(rectOf(e)))) : null;
    const rest = el ? motionRestBox(el, box) : null;
    return rest
      ? [
          { key: m.key, box },
          { key: `${m.key}:rest`, box: rest }
        ]
      : [{ key: m.key, box }];
  });
  // Every element of the part the Inspector's Style edits, each copy a repeated part shows included (#4179), in every
  // row a collection loop shows the placement in, since its style reaches them all. A copy hidden at this width has no box.
  const stylePart =
    bridge.mode === 'edit' && bridge.selected && bridge.selectedPart
      ? {
          part: bridge.selectedPart,
          boxes: findAll({ ...bridge.selected, part: bridge.selectedPart, partItem: '', items: '' })
            .map(rectOf)
            .filter(Boolean)
        }
      : null;
  // The parts a split handle of the selected placement names, for its divider: only while editing.
  const handleParts =
    bridge.mode === 'edit' && bridge.selected && bridge.handleParts.length && bridge.selected.slot === undefined
      ? handlePartsReport(bridge.selected, bridge.handleParts)
      : null;
  // The rows the selected placement's splits between two repeated parts stand in, one item's each.
  const handleRows =
    bridge.mode === 'edit' && bridge.selected && bridge.handleRows.length && bridge.selected.slot === undefined
      ? handleRowsReport(bridge.selected, bridge.handleRows)
      : null;
  // The query container around the selection, for the Style section's container widths: while editing, for an element
  // (not a placement's empty slot).
  const queryWidth = bridge.mode === 'edit' && first >= 0 && bridge.selected.slot === undefined ? queryWidthOf(selEls[first]) : undefined;
  // The marked text an Edit text from the editor's controls begins on (selectedTexts), when there is any.
  const texts = first >= 0 && bridge.selected.slot === undefined ? selectedTexts(selEls[first]) : [];
  // The lines of text around the selection and inside it, near its top and foot, while editing: the grip on its outline
  // keeps off them, and so does the outline of a design's root no taller than a line or two. Text alone: a grip over a
  // picture still leaves it seen. Measured on its first box, as the grip and the spacing handles are.
  const selWords = bridge.mode === 'edit' && first >= 0 && bridge.selected.slot === undefined;
  const selNearby = selWords ? nearbyBoxes(selEls[first], selBoxes[first], false) : [];
  // The lines its margin handles keep off (#6725): as far out as they reach, around the box they are drawn on (a code
  // placement's root, from which its other roots are beside it too).
  const rootBox = boxEl && boxEl !== selEls[first] ? rectOf(boxEl, true) : null;
  const marginNear = selWords && box ? marginNearby(rootBox ? boxEl : selEls[first], rootBox || selBoxes[first], box.margin) : [];
  const selWithin = selWords ? ownBoxes(selEls[first], selBoxes[first], false) : [];
  const report = {
    selected: [...sel, ...anchors],
    selectedDesc: bridge.selected,
    ...(texts.length ? { selectedTexts: texts } : {}),
    hovered: hov,
    hoveredDesc: bridge.hovered,
    ...(nearby.length ? { nearby } : {}),
    ...(within.length ? { within } : {}),
    ...(selNearby.length ? { selNearby } : {}),
    ...(marginNear.length ? { marginNearby: marginNear } : {}),
    ...(selWithin.length ? { selWithin } : {}),
    revealed: rev,
    spacing,
    ...(queryWidth !== undefined ? { queryWidth } : {}),
    slots,
    marks,
    ...(stylePart ? { stylePart } : {}),
    ...(handleParts ? { handleParts } : {}),
    ...(handleRows ? { handleRows } : {}),
    empty: emptyArea(),
    headers,
    ...(first >= 0 && inFront(selEls[first], headers) ? { front: true } : {}),
    // Whether a placement's note shows: the editor keeps no place of a page it has shortened (#4511).
    viewport: {
      width: innerWidth,
      height: innerHeight,
      scrollY,
      // How far down the page goes: a comparison of two pages follows one by how far through it is (#6763).
      docHeight: document.documentElement.scrollHeight,
      ...(bridge.renderBroken ? { broken: true } : {}),
      // Where Design Variations put it to follow another artboard (#5175), not scrolled by the author here.
      ...(bridge.followedTo !== null && scrollY === bridge.followedTo ? { followed: true } : {})
    },
    ...(bridge.ghost && bridge.ghost.shown && bridge.ghostSpec ? { ghost: bridge.ghostSpec.key } : {})
  };
  // Scrolled anywhere else since, the page is the author's to scroll again.
  if (bridge.followedTo !== null && scrollY !== bridge.followedTo) bridge.followedTo = null;
  const seen = JSON.stringify([bridge.navigationId, bridge.revision, report]);
  if (bridge.timeRects) measuringMs += performance.now() - t0;
  if (seen === bridge.rectsPosted) return;
  bridge.rectsPosted = seen;
  if (!bridge.timeRects) return send('rects', report);
  send('rects', { ...report, measureMs: measuringMs });
  measuringMs = 0;
}
