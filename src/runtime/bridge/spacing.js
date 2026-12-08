// ---------------------------------------------------------------------------
// Spacing dragged on the canvas
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { cssEscape, findAll, rectOf } from './dom.js';
import { scheduleRects } from './rects.js';
import { childrenOf } from './readability.js';

/** Whether a transform scales, rotates or skews: one that only moves a box keeps its padding where it is drawn. */
function distorts(s) {
  if (s.scale && s.scale !== 'none' && s.scale.split(/\s+/).some((v) => Math.abs(Number.parseFloat(v) - 1) > 1e-3)) return true;
  if (s.rotate && s.rotate !== 'none' && Number.parseFloat(s.rotate.trim().split(/\s+/).pop()) !== 0) return true;
  if (!s.transform || s.transform === 'none') return false;
  const m = /^matrix\(([^)]+)\)$/.exec(s.transform);
  if (!m) return true;
  const [a, b, c, d] = m[1].split(',').map(Number);
  return Math.abs(a - 1) > 1e-3 || Math.abs(b) > 1e-3 || Math.abs(c) > 1e-3 || Math.abs(d - 1) > 1e-3;
}

/**
 * An element's padding, border widths and margin in CSS pixels, by physical side. Null for a box with no padding
 * of its own to drag (laid out as its children, or an inline run of text), and for one whose sides are not where
 * the editor would draw them: set in vertical writing, or scaled, rotated or skewed by itself or what holds it.
 */
export function spacingOf(el) {
  const s = getComputedStyle(el);
  if (s.display === 'contents' || s.display === 'inline' || s.display === 'none' || s.writingMode !== 'horizontal-tb') return null;
  for (let e = el; e && e.nodeType === 1; e = e.parentElement) if (distorts(e === el ? s : getComputedStyle(e))) return null;
  const n = (v) => {
    const x = Number.parseFloat(v);
    return Number.isFinite(x) ? x : 0;
  };
  const sides = (k, suffix = '') => ({
    top: n(s[`${k}Top${suffix}`]),
    right: n(s[`${k}Right${suffix}`]),
    bottom: n(s[`${k}Bottom${suffix}`]),
    left: n(s[`${k}Left${suffix}`])
  });
  return { padding: sides('padding'), border: sides('border', 'Width'), margin: sides('margin'), rtl: s.direction === 'rtl' };
}

const LAYOUT_ITEMS = 50;
const pxOf = (v) => {
  const x = Number.parseFloat(v);
  return Number.isFinite(x) ? x : 0;
};
const PX = /^\d+(\.\d+)?px$/;
const PCT = /^(\d+(\.\d+)?)%$/;
const isGrid = (display) => /(^|\s|-)grid$/.test(display);
/** The element that lays a box out, past any laid out as its children. */
function layoutParent(el) {
  let p = el.parentElement;
  while (p && getComputedStyle(p).display === 'contents') p = p.parentElement;
  return p;
}
/** A box's content width and height: inside its padding, border and scrollbar. */
const contentWidth = (el, s = getComputedStyle(el)) => Math.max(0, el.clientWidth - pxOf(s.paddingLeft) - pxOf(s.paddingRight));
const contentHeight = (el, s = getComputedStyle(el)) => Math.max(0, el.clientHeight - pxOf(s.paddingTop) - pxOf(s.paddingBottom));
/**
 * A computed gap in pixels: `normal` is none, a percentage is of the content box along it where that is set (a box as
 * tall as its content takes a percentage row gap as nothing while it works out its height); null for anything else.
 */
function usedGap(v, along) {
  if (v === 'normal') return 0;
  if (PX.test(v)) return pxOf(v);
  const m = PCT.exec(v);
  return m && along !== null ? (Number.parseFloat(m[1]) / 100) * along : null;
}
/**
 * Whether a box's height is set to a length rather than taken from its content, as a percentage row gap needs. A
 * percentage height counts as unset: it is one only where its container's height is set, which is not checked here.
 */
function setHeight(el) {
  try {
    const v = el.computedStyleMap && el.computedStyleMap().get('height');
    return !!v && PX.test(String(v));
  } catch {
    return false;
  }
}
/**
 * A grid's resolved track sizes, in order, without the empty tracks as many as fit leaves at the end (they and their
 * gaps take no room); null for anything but a plain list of pixel sizes (line names left out), one too long to read,
 * or one with an empty track between others, whose gaps may or may not have collapsed with it.
 */
function trackSizes(text, max, keepEmpty = false) {
  const t = String(text);
  if (t.length > 4000) return null;
  const out = [];
  for (const part of t
    .replace(/\[[^\]]*\]/g, ' ')
    .trim()
    .split(/\s+/)) {
    if (!part) continue;
    if (!PX.test(part)) return null;
    out.push(Number.parseFloat(part));
    if (out.length > max * 2) return null;
  }
  // A grid's rows keep their empty tracks: a row a span adds can be as short as nothing, and no row gap collapses with it.
  if (keepEmpty) return out.length <= max ? out : null;
  while (out.length && out[out.length - 1] === 0) out.pop();
  return out.length <= max && !out.includes(0) ? out : null;
}
/**
 * A box's children as it lays them out, in the page's order, past any laid out as their own children, leaving out
 * those taken out of the flow (which take no gap): at most `max`, looking at no more than four times that many
 * elements. Null for a box that holds more.
 */
function flowChildren(el, max) {
  const out = [];
  let looked = 0;
  const walk = (p) => {
    for (const c of childrenOf(p)) {
      if (++looked > max * 4) return false;
      const cs = getComputedStyle(c);
      if (cs.display === 'contents') {
        if (!walk(c)) return false;
      } else if (cs.display !== 'none' && !/^(absolute|fixed)$/.test(cs.position)) {
        out.push(c);
        if (out.length > max) return false;
      }
    }
    return true;
  };
  return walk(el) ? out : null;
}
/** Whether a computed margin is `auto`, as authored, rather than the length the page worked out for it. */
function autoMargin(el, prop) {
  try {
    const v = el.computedStyleMap && el.computedStyleMap().get(prop);
    return !!v && String(v) === 'auto';
  } catch {
    return false;
  }
}

/**
 * A grid's tracks along one axis as boxes along it, `[from, size]` in frame pixels in track order (the first on the
 * right of a right-to-left grid's columns), from the content box's `start` to `end`. Null where they cannot be placed
 * for certain: a gap worked out with calc(), or spare room that alignment spreads or centres.
 */
function placeTracks(sizes, gap, start, end, packed, reverse) {
  if (!sizes || !sizes.length || gap === null) return null;
  const total = sizes.reduce((a, b) => a + b, 0) + gap * (sizes.length - 1);
  if (!packed && Math.abs(total - (end - start)) > 1) return null;
  let at = 0;
  return sizes.map((size) => {
    const from = reverse ? end - at - size : start + at;
    at += size + gap;
    return [from, size];
  });
}
/** A grid item's placement value as computed: a line number, `span N`, or nothing either says (auto, an area's name). */
function placeValue(v) {
  const t = String(v).trim();
  const span = /^span (\d+)$/.exec(t);
  if (span) return { span: Number(span[1]) };
  return /^-?\d+$/.test(t) ? { line: Number(t) } : {};
}
/**
 * The tracks an item covers along one axis, `[first, count]` with tracks counted from 1. Its own lines say where they
 * can (a line to start or end on, with a span or the other line): a line counted from the end is not read, as the
 * tracks measured here may include implicit ones past the explicit grid's last line. Otherwise its span (the start's
 * where both give one, as CSS takes it) is placed where its box sits: the one run of that many tracks that its box
 * fills exactly, or failing that the one run that holds its box. Null where none or several do.
 */
function coveredTracks(tracks, lo, hi, startValue, endValue) {
  const n = tracks.length;
  const s = placeValue(startValue);
  const e = placeValue(endValue);
  const edge = (i) => ({ lo: tracks[i - 1][0], hi: tracks[i - 1][0] + tracks[i - 1][1] });
  const run = (first, count) => {
    const a = edge(first);
    const b = edge(first + count - 1);
    return { from: Math.min(a.lo, b.lo), to: Math.max(a.hi, b.hi) };
  };
  // A run its lines give meets its box (which may overflow it), or the tracks measured are not the ones its lines
  // count (implicit ones before them).
  const ok = (first, count) => {
    if (!(first >= 1 && count >= 1 && first + count - 1 <= n)) return null;
    const { from, to } = run(first, count);
    return Math.min(to, hi) - Math.max(from, lo) > (hi - lo > 1 ? 0.5 : -1) ? [first, count] : null;
  };
  const fills = (first, count) => {
    const { from, to } = run(first, count);
    return Math.abs(from - lo) <= 1 && Math.abs(to - hi) <= 1;
  };
  if (s.line > 0 && e.span) return ok(s.line, e.span);
  if (s.line > 0 && e.line > 0) return ok(Math.min(s.line, e.line), Math.max(1, Math.abs(e.line - s.line)));
  // Full width's last line, counted from the end of the explicit grid, which implicit columns may follow: the tracks
  // measured where its box fills them or no fewer, none where a shorter run fits its box as well.
  if (s.line > 0 && e.line < 0) {
    const all = n + 2 + e.line - s.line;
    if (all >= 1 && s.line + all - 1 <= n && fills(s.line, all)) return [s.line, all];
    for (let count = 1; count < all; count++) if (fills(s.line, count)) return null;
    return ok(s.line, all);
  }
  if (s.line > 0 && !e.line) return ok(s.line, 1);
  if (s.span && e.line > 0) return ok(e.line - s.span, s.span);
  if (!s.line && !s.span && e.line > 0) return ok(e.line - 1, 1);
  const runs = (count) => {
    const filled = [];
    const holds = [];
    for (let f = 1; f + count - 1 <= n; f++) {
      const { from, to } = run(f, count);
      if (fills(f, count)) filled.push(f);
      if (from <= lo + 1 && to >= hi - 1) holds.push(f);
    }
    return filled.length === 1 ? filled[0] : holds.length === 1 ? holds[0] : null;
  };
  // A span both ways, or a line counted from the end (Full width's): the span is the run its box fills.
  const count = s.span ?? e.span ?? (s.line < 0 || e.line < 0 ? null : 1);
  if (count !== null) {
    const first = runs(count);
    return first === null ? null : ok(first, count);
  }
  const covers = tracks.flatMap(([from, size], i) => (Math.min(hi, from + size) - Math.max(lo, from) > 1 ? [i + 1] : []));
  if (!covers.length) return null;
  const first = Math.min(...covers);
  const last = Math.max(...covers);
  return runs(last - first + 1) === first ? ok(first, last - first + 1) : null;
}

/**
 * What the span handles need of a grid item, in CSS pixels: the grid's columns and rows as they are laid out now, and
 * the ones the item covers. Null for a grid whose tracks cannot be placed for certain (see `placeTracks`, `trackSizes`).
 */
function gridCell(el, s, box, parent, ps) {
  // Taken out of the flow, it is no grid's item: its lines are not where the grid's would place it.
  if (ps.contentVisibility === 'hidden' || /^(absolute|fixed)$/.test(s.position)) return null;
  const pr = rectOf(parent);
  if (!pr) return null;
  // Tracks scroll with what the grid holds: its scrolled origin, as the item's box is measured.
  const x = pr.x + parent.clientLeft + pxOf(ps.paddingLeft) - parent.scrollLeft;
  const y = pr.y + parent.clientTop + pxOf(ps.paddingTop) - parent.scrollTop;
  const w = contentWidth(parent, ps);
  const h = contentHeight(parent, ps);
  const packed = (v) =>
    /^((un)?safe )?(normal|stretch|start|flex-start)$/.test(v) ||
    (v === 'left' && ps.direction !== 'rtl') ||
    (v === 'right' && ps.direction === 'rtl');
  const rtl = ps.direction === 'rtl';
  const cols = placeTracks(trackSizes(ps.gridTemplateColumns, 12), usedGap(ps.columnGap, w), x, x + w, packed(ps.justifyContent), rtl);
  const rowGap = usedGap(ps.rowGap, setHeight(parent) ? h : null);
  const rows = placeTracks(trackSizes(ps.gridTemplateRows, LAYOUT_ITEMS, true), rowGap, y, y + h, packed(ps.alignContent), false);
  if (!cols || !rows) return null;
  const col = coveredTracks(cols, box.x, box.x + box.width, s.gridColumnStart, s.gridColumnEnd);
  // Empty rows at the end may be an auto-fit grid's collapsed ones, gutters and all: its rows are read without them
  // first, then with them where it covers one. Rows a span would add are placed from the grid's own size and gap.
  let last = rows.length;
  while (last > 1 && rows[last - 1][1] === 0) last--;
  const row = (rowsOf) => coveredTracks(rowsOf, box.y, box.y + box.height, s.gridRowStart, s.gridRowEnd);
  const placed = row(rows.slice(0, last)) ?? (last < rows.length ? row(rows) : null);
  if (!col || !placed) return null;
  rows.length = Math.max(last, placed[0] + placed[1] - 1);
  // The size of a row a span adds past the last, where the grid gives its added rows one size in pixels.
  const autoRow = PX.test(String(ps.gridAutoRows).trim()) ? pxOf(ps.gridAutoRows) : null;
  return { cols, rows, col, row: placed, rtl, rowGap, autoRow };
}

/**
 * What the gap, max width and column handles need of the selected box, in CSS pixels: how it lays out what it holds
 * (a stack's items, a grid's tracks, its gaps) and how wide it may be in its container. Only the selected box and a
 * bounded number of its own children are read, in the pass that has just measured it. Nothing inside a box whose
 * contents the page skips (content-visibility: hidden) is read, since reading it would lay it out.
 */
export function layoutReport(el) {
  const s = getComputedStyle(el);
  const box = rectOf(el);
  if (!box) return null;
  const flex = /(^|\s|-)flex$/.test(s.display);
  const grid = isGrid(s.display);
  // The content box: inside the border (and a scrollbar on either side), and the padding.
  const inner = {
    x: box.x + el.clientLeft + pxOf(s.paddingLeft),
    y: box.y + el.clientTop + pxOf(s.paddingTop),
    width: contentWidth(el, s),
    height: contentHeight(el, s)
  };
  const out = {
    box,
    inner,
    kind: flex ? 'flex' : grid ? 'grid' : 'block',
    rowGap: usedGap(s.rowGap, setHeight(el) ? inner.height : null),
    columnGap: usedGap(s.columnGap, inner.width)
  };
  const open = s.contentVisibility !== 'hidden';
  if (flex) {
    out.column = s.flexDirection.startsWith('column');
    out.wrap = s.flexWrap !== 'nowrap';
    out.spread = /^space-/.test(s.justifyContent);
    const kids = open ? flowChildren(el, LAYOUT_ITEMS) : null;
    out.items = kids ? kids.map(rectOf).filter(Boolean) : [];
  } else if (grid) {
    out.cols = (open && trackSizes(s.gridTemplateColumns, 12)) || [];
    out.rows = (open && trackSizes(s.gridTemplateRows, LAYOUT_ITEMS)) || [];
    const packed = (v) =>
      /^((un)?safe )?(normal|stretch|start|flex-start)$/.test(v) ||
      (v === 'left' && s.direction !== 'rtl') ||
      (v === 'right' && s.direction === 'rtl');
    out.packedCols = packed(s.justifyContent);
    out.packedRows = packed(s.alignContent);
    // Its items, which break the gutters they span across.
    const kids = open ? flowChildren(el, LAYOUT_ITEMS) : null;
    out.items = kids ? kids.map(rectOf).filter(Boolean) : [];
  }
  const parent = layoutParent(el);
  const ps = parent && getComputedStyle(parent);
  // A grid item: the tracks of the grid it sits in, and the ones it covers, for its span handles.
  if (parent && isGrid(ps.display)) {
    const cell = gridCell(el, s, box, parent, ps);
    if (cell) out.cell = cell;
  }
  // A grid item's container is its grid area, whose width the page does not report: no width for it.
  if (parent && !isGrid(ps.display)) {
    const basis = contentWidth(parent, ps);
    const pct = PCT.exec(s.maxWidth);
    const max = PX.test(s.maxWidth) ? pxOf(s.maxWidth) : pct ? (Number.parseFloat(pct[1]) / 100) * basis : null;
    out.width = {
      centered: autoMargin(el, 'margin-left') && autoMargin(el, 'margin-right'),
      max,
      content: s.boxSizing === 'content-box',
      basis
    };
  }
  return out;
}

/**
 * Each site style's size as padding on the dragged box, in CSS pixels, or null where it has none. Measured on a probe
 * outside the page's body (so its layout and observers never see it), in the box's font, so lengths in em, ch or lh
 * come out as they would on the box. A percentage is taken of the page's width; or, with `basis` 'box' or 'boxHeight'
 * (a gap), of the box's own content width or height, or with 'parent' (a max width), of the width its container
 * gives it. A box as tall as its content takes a percentage row gap as nothing, so that is what one measures there.
 * Probe and host are elements of the bridge's own, sized inline, so the page's rules for divs leave them be.
 */
export function measureSpace(vars, desc, basis) {
  // The box the editor outlines: the first copy that shows, as the spacing report takes it.
  const el = desc && typeof desc.ctx === 'string' && typeof desc.node === 'string' ? findAll(desc).find((e) => rectOf(e)) : null;
  const fixed =
    'display:block;margin:0;border:0;box-sizing:content-box;min-width:0;max-width:none;min-height:0;max-height:none;visibility:hidden;pointer-events:none;';
  const probe = document.createElement('so-measure');
  probe.style.cssText = `position:absolute;left:0;top:0;width:0;height:0;${fixed}`;
  let host = probe;
  if (el) {
    const s = getComputedStyle(el);
    probe.style.font = s.font;
    probe.style.lineHeight = s.lineHeight;
    const parent = basis === 'parent' ? layoutParent(el) : null;
    const width =
      basis === 'box'
        ? contentWidth(el, s)
        : basis === 'boxHeight'
          ? setHeight(el)
            ? contentHeight(el, s)
            : 0
          : parent
            ? contentWidth(parent)
            : null;
    if (width !== null) {
      // A box as wide as the one a percentage is taken of, holding the probe.
      host = document.createElement('so-measure');
      host.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:0;padding:0;${fixed}`;
      probe.style.position = 'static';
      host.appendChild(probe);
    }
  }
  document.documentElement.appendChild(host);
  try {
    return vars.map((v) => {
      if (typeof v !== 'string' || !/^--so-[a-zA-Z0-9-]+$/.test(v)) return null;
      probe.style.paddingTop = `var(${v})`;
      const px = Number.parseFloat(getComputedStyle(probe).paddingTop);
      return Number.isFinite(px) ? px : null;
    });
  } finally {
    host.remove();
  }
}

/**
 * The drags being shown, by drag: each one rule giving the dragged element(s) the dragged value until the page's
 * own stylesheet shows the saved change. { el (a <style>), desc, props, text, still, until, deadline, raf }
 */
export const spacingShown = new Map();
/** What a drag can show, by property: margins may pull in (below zero), padding, gaps and widths may not, column
 *  sizes are only the fr shares a column drag writes, and a grid item's lines only those a span drag writes, as the
 *  stylesheet writes them. */
const LENGTH_VALUE = /^(var\(--so-[a-zA-Z0-9-]+\)|\d+(\.\d+)?px|0)$/;
const SIGNED_VALUE = /^(var\(--so-[a-zA-Z0-9-]+\)|-?\d+(\.\d+)?px|0)$/;
const TRACKS_VALUE = /^minmax\(0, \d+(\.\d+)?fr\)( minmax\(0, \d+(\.\d+)?fr\)){1,11}$/;
/** A grid item's placement as a span drag writes it: a start line, and a span along either axis. */
const LINE_VALUE = /^(auto|[1-9]|1[0-2])$/;
const SPAN_VALUE = /^span ([1-9]|1[0-2])$/;
const SPACING_PROPS = new Map([
  ...['padding-block-start', 'padding-block-end', 'padding-inline-start', 'padding-inline-end', 'row-gap', 'column-gap', 'max-width'].map(
    (p) => [p, LENGTH_VALUE]
  ),
  ['margin-block-start', SIGNED_VALUE],
  ['margin-block-end', SIGNED_VALUE],
  ['grid-template-columns', TRACKS_VALUE],
  ['grid-column-start', LINE_VALUE],
  ['grid-column-end', SPAN_VALUE],
  ['grid-row-start', SPAN_VALUE],
  ['grid-row-end', SPAN_VALUE]
]);
export const SPACING_MEDIA = /^\((min|max)-width: \d+(\.\d+)?px\)( and \((min|max)-width: \d+(\.\d+)?px\))?$/;
/**
 * Whether two computed values show the same: the same words and units, each pixel length within half a pixel and every
 * other number exactly. Every number counts, so a column list whose first column matches but whose second does not
 * differs, `none` never matches a length, and 5% is not 5.4%.
 */
function sameShown(a, b) {
  const NUM = /(-?\d*\.?\d+(?:e[+-]?\d+)?)(px)?/gi;
  const parts = (v) => [...v.matchAll(NUM)].map((m) => ({ n: Number(m[1]), px: !!m[2] }));
  const words = (v) =>
    v
      .replace(NUM, (_, n, px) => (px ? '#px' : '#'))
      .replace(/\s+/g, ' ')
      .trim();
  const x = parts(a);
  const y = parts(b);
  return words(a) === words(b) && x.length === y.length && x.every((p, i) => Math.abs(p.n - y[i].n) < (p.px ? 0.5 : 1e-6));
}

function selectorOf(desc) {
  const items = desc.items ? `[data-so-items="${cssEscape(desc.items)}"]` : '';
  return `[data-so-ctx="${cssEscape(desc.ctx)}"][data-so-node="${cssEscape(desc.node)}"]${items}`;
}

/** Put the page back for one drag, or for every drag. */
export function clearSpacing(drag) {
  for (const [id, p] of spacingShown) {
    if (drag !== undefined && id !== drag) continue;
    if (p.raf) cancelAnimationFrame(p.raf);
    p.el.remove();
    spacingShown.delete(id);
  }
  scheduleRects();
}

export function showSpacing(drag, desc, decls, media) {
  const list = Array.isArray(decls)
    ? decls.filter((d) => Array.isArray(d) && SPACING_PROPS.has(d[0]) && typeof d[1] === 'string' && SPACING_PROPS.get(d[0]).test(d[1]))
    : [];
  if (
    !desc ||
    typeof desc.ctx !== 'string' ||
    typeof desc.node !== 'string' ||
    !list.length ||
    (media !== null && media !== undefined && !(typeof media === 'string' && SPACING_MEDIA.test(media)))
  )
    return clearSpacing(drag);
  let p = spacingShown.get(drag);
  if (p?.raf) cancelAnimationFrame(p.raf);
  if (!p) {
    const el = document.createElement('style');
    el.setAttribute('data-so-spacing', '');
    document.head.appendChild(el);
    p = { el };
    spacingShown.set(drag, p);
  }
  const target = { ctx: desc.ctx, node: desc.node, items: typeof desc.items === 'string' ? desc.items : '' };
  const wrap = (rule) => (media ? `@media ${media}{${rule}}` : rule);
  const sel = selectorOf(target);
  // Transitions stay off while it shows, so the page's own value can be read the moment the rule steps aside.
  Object.assign(p, {
    desc: target,
    props: list.map((d) => d[0]),
    text: wrap(`${sel}{${list.map(([k, v]) => `${k}:${v} !important`).join(';')};transition:none !important}`),
    still: wrap(`${sel}{transition:none !important}`),
    until: null,
    deadline: 0,
    raf: 0
  });
  p.el.textContent = p.text;
  scheduleRects();
}

/**
 * Hand a drag over to the saved change: once the page has the revision the save made, the rule is taken away
 * whenever the page shows the same spacing without it. Checked within one task, so a page still waiting for its
 * new stylesheet never paints without the rule. A later revision (an Undo, another edit) or a page that never
 * matches ends it, showing the page as it is.
 */
export function settleSpacing(drag) {
  const p = spacingShown.get(drag);
  if (!p || p.until === null) return;
  p.raf = 0;
  if (bridge.revision > p.until || Date.now() > p.deadline) return clearSpacing(drag);
  if (bridge.revision === p.until) {
    const els = findAll(p.desc);
    const read = () =>
      els.flatMap((el) => {
        const s = getComputedStyle(el);
        return p.props.map((k) => s.getPropertyValue(k));
      });
    const shown = read();
    p.el.textContent = p.still;
    const own = read();
    if (own.every((v, i) => sameShown(v, shown[i]))) return clearSpacing(drag);
    p.el.textContent = p.text;
  }
  p.raf = requestAnimationFrame(() => settleSpacing(drag));
}
