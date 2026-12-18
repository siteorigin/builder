// ---------------------------------------------------------------------------
// An inspection the editor asks for: layout, readability, rhythm and the elements it names, in one report
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { shownPath } from './navigation.js';
import { descOf, findAll, rectOf, textPreview } from './dom.js';
import { imagePath, imageReport, previewState } from './layout.js';
import { childrenOf, drawn, findingDesc, MAX_ISSUES, pickIssues, readability, stackGaps } from './readability.js';
import { MAX_REPORT_CHARS, rhythm } from './rhythm.js';
import { errors } from './reporting.js';
import { spaceAround, spaceReader } from './space-around.js';
import { visibleGridColumns } from './spacing.js';

/**
 * Measure the page. Images get until `deadline` to be requested again; the readability checks stop at
 * `readableBy`, so the report always reaches the editor before it stops waiting. `opts.readability` measures a
 * component shown on its own as a page is measured; `opts.gaps` adds the space between stacked elements.
 * `opts.page` ({ ctx, rootIds }) names the page's sections (`ctx`: the tree they belong to, `page:<id>`, `template:<collection id>` or `archive:<collection id>`), for the notes on its rhythm. `opts.focus` (element IDs)
 * keeps only the findings on those elements, before the list is capped, so a finding asked about is never cut.
 */
export async function inspect(deadline, readableBy = deadline + 1500, opts = {}) {
  bridge.canvasMemo = null;
  // Narrowed to elements the editor names (`opts.targets`, descriptors in the order asked): every element each one
  // finds on the page, and only findings inside those. What belongs to the page as a whole (its width, its h1s, its
  // runtime errors) is still reported.
  let found = Array.isArray(opts.targets) ? opts.targets.map((d) => (d && typeof d === 'object' ? safeFindAll(d) : [])) : null;
  // Images first: one that arrives while they are requested again can still change the layout measured below.
  const images = await imageReport(deadline, found ? scopeOf(found) : null);
  // The elements are found again, and what is inside them worked out again: the page could change (a component
  // re-rendering one of them) while its images loaded.
  if (found) found = opts.targets.map((d) => (d && typeof d === 'object' ? safeFindAll(d) : []));
  const within = found ? scopeOf(found) : null;
  const vw = document.documentElement.clientWidth;
  const issues = [];
  const docWidth = document.documentElement.scrollWidth;
  if (docWidth > vw + 1) issues.push({ kind: 'horizontal-overflow', message: `The page is ${docWidth}px wide in a ${vw}px viewport.` });
  for (const el of document.querySelectorAll('[data-so-node]')) {
    if (within && !within(el)) continue;
    // An element whose own properties are hidden (a form's named controls) is left out rather than losing the report.
    try {
      const r = rectOf(el);
      if (!r) continue;
      if (r.x + r.width > vw + 2 || r.x < -2) {
        const d = descOf(el);
        // Narrowed, once for each element asked for (two items of one list asked for are two findings).
        const tag = scopeTag(el, within);
        if (!issues.some((i) => i.desc && i.desc.ctx === d.ctx && i.desc.node === d.node && String(i.targets) === String(tag.targets)))
          issues.push({
            kind: 'element-overflow',
            desc: d,
            ...tag,
            text: textPreview(el),
            message: `Extends beyond the viewport (${Math.round(r.x)}–${Math.round(r.x + r.width)}px of ${vw}px).`
          });
      }
      if (
        el.scrollWidth > el.clientWidth + 2 &&
        getComputedStyle(el).overflowX === 'visible' &&
        el.clientWidth > 0 &&
        el.children.length === 0
      )
        issues.push({
          kind: 'text-overflow',
          desc: descOf(el),
          ...scopeTag(el, within),
          text: textPreview(el),
          message: 'Text is wider than its box.'
        });
    } catch {
      continue;
    }
  }
  const at = (el) => {
    const d = findingDesc(el);
    return { ...(d ? { desc: d } : {}), ...scopeTag(el, within) };
  };
  for (const img of document.querySelectorAll('img'))
    if (!img.hasAttribute('alt') && (!within || within(img)))
      issues.push({ kind: 'missing-alt', ...at(img), message: `Image ${imagePath(img.getAttribute('src') || '')} has no alt attribute.` });
  // After the layout findings; the image counts in `images` are never capped.
  issues.push(...images.issues);
  const placeholders = [...document.querySelectorAll('.so-img--placeholder')].filter((el) => !within || within(el)).length;
  if (placeholders) issues.push({ kind: 'image-placeholder', message: `${placeholders} image placeholder(s) have no image chosen.` });
  const preview = previewState();
  // A page has one h1; a component shown on its own is not a page.
  const h1 = document.querySelectorAll('h1').length;
  if (h1 !== 1 && !preview) issues.push({ kind: 'heading-structure', message: `The page has ${h1} h1 headings (expected 1).` });
  // An <a> without href is a placeholder (a menu link with nowhere to go yet), not a link to name.
  // A link is named by its text, aria-label, aria-labelledby, title, or a descendant image alt or labelled svg;
  // content under aria-hidden gives no name.
  const hasName = (el, viaRef, seen) => {
    if (seen.has(el) || (!viaRef && el.getAttribute('aria-hidden') === 'true')) return false;
    seen.add(el);
    if ((el.getAttribute('aria-label') || '').trim()) return true;
    for (const id of (el.getAttribute('aria-labelledby') || '').split(/\s+/)) {
      const target = id && document.getElementById(id);
      if (target && hasName(target, true, seen)) return true;
    }
    if (el.tagName === 'IMG') return !!(el.getAttribute('alt') || '').trim();
    if (el.tagName === 'svg' && [...el.children].some((c) => c.tagName === 'title' && c.textContent.trim())) return true;
    for (const n of el.childNodes)
      if (n.nodeType === 3 ? n.nodeValue.trim() : n.nodeType === 1 && n.tagName !== 'title' && hasName(n, false, seen)) return true;
    return false;
  };
  const linkNamed = (a) => hasName(a, false, new Set()) || !!(a.getAttribute('title') || '').trim();
  for (const a of document.querySelectorAll('a[href]'))
    if ((!within || within(a)) && !linkNamed(a)) issues.push({ kind: 'empty-link', ...at(a), message: 'A link has no accessible name.' });
  // The readability checks measure pages of the site: a component shown on its own has sample content in a
  // made-up page, with nothing there an edit could address, unless the AI asks for it to check the design itself.
  const readable = preview && !opts.readability ? null : readability(vw, readableBy, within);
  // One list per kind, in the order found, so the cap keeps a finding of every kind.
  const byKind = new Map();
  for (const i of issues) {
    if (!byKind.has(i.kind)) byKind.set(i.kind, []);
    byKind.get(i.kind).push(i);
  }
  const focus = Array.isArray(opts.focus) ? new Set(opts.focus) : null;
  // An element is on a focused one when it is that element, or inside a focused placement, which its context names.
  const focused = (d) =>
    !!d &&
    (focus.has(d.node) ||
      String(d.ctx || '')
        .split('|')
        .some((id) => focus.has(id)));
  const onFocus = (i) => !!focus && (focused(i?.desc) || focused(i?.with?.desc));
  const lists = [...byKind.values(), ...(readable ? readable.findings : [])]
    .map((l) => (focus ? l.filter(onFocus) : l))
    .filter((l) => l.length);
  const listed = pickIssues(lists, MAX_ISSUES);
  // Advice on how the sections follow one another, for a page of the site with more than one; a component shown on
  // its own has no page around it.
  // Advice about the whole page, so never for chosen elements.
  const notes = !preview && opts.page && !found ? rhythm(vw, opts.page, readableBy + 500) : null;
  // Which top-level sections of the page's tree rendered ("page:<id>|<node>", "template:<collection id>|<node>" on a
  // collection entry's page, or "archive:<collection id>|<node>" on a collection's index), so the editor can tell a
  // stale page load.
  const sections = new Set();
  for (const el of document.querySelectorAll(
    '[data-so-ctx^="page:"][data-so-node], [data-so-ctx^="template:"][data-so-node], [data-so-ctx^="archive:"][data-so-node]'
  )) {
    const ctx = el.getAttribute('data-so-ctx');
    sections.add(ctx.includes('|') ? ctx.split('|').slice(0, 2).join('|') : `${ctx}|${el.getAttribute('data-so-node')}`);
  }
  const spacing = spaceReader(readableBy + 500);
  const report = {
    path: shownPath(),
    // Whether the page is a collection's index (its heading shows with its own layout or the ready-made cards), so the
    // editor can tell an index from the not-found page at the same address.
    archive: !!document.querySelector('section.so-archive > .so-archive__inner > header.so-archive__header > h1.so-archive__heading'),
    sections: [...sections].slice(0, 500),
    viewportWidth: vw,
    // The window the page was measured in: a short page with a footer is stretched to it.
    viewportHeight: window.innerHeight,
    documentWidth: docWidth,
    documentHeight: document.documentElement.scrollHeight,
    images: images.summary,
    ...(readable ? { checks: readable.checks } : {}),
    issues: listed,
    // How many findings there were in all, listed or not, so a reader knows what the cap left out.
    issueCount: lists.reduce((n, l) => n + l.length, 0),
    ...(notes ? { rhythm: notes } : {}),
    runtimeErrors: errors.slice(-10),
    runtimeErrorCount: errors.length,
    ...(found ? { targets: found.map((els) => targetReport(els, opts.markup === true, spacing)) } : {}),
    ...(preview ? { preview } : {}),
    ...(opts.gaps ? stackReport(readableBy + 500) : {})
  };
  // Optional evidence for inspect_component only, measured after all checks.
  if (preview?.mounted && opts.readability) {
    const sample = componentGrids(readableBy + 500);
    if (sample.length) report.gridColumns = sample;
  }
  // Advice never costs the report: the editor drops a message longer than it accepts (see the editor's bridge).
  // A page's own scripts can change how objects become text (a throwing toJSON): its length unknown, the notes go.
  try {
    if (report.gridColumns && JSON.stringify(report).length > MAX_REPORT_CHARS) delete report.gridColumns;
    if (report.rhythm && JSON.stringify(report).length > MAX_REPORT_CHARS) delete report.rhythm;
    if (found && JSON.stringify(report).length > MAX_REPORT_CHARS) withoutLayouts(report.targets);
  } catch {
    delete report.gridColumns;
    delete report.rhythm;
    if (found) withoutLayouts(report.targets);
  }
  return report;
}

/**
 * Whether a node is one of the elements found or inside one, answered once per node: a page's every element is asked
 * several times, and walking up from it stops at the first node already answered. `roots`: every element found.
 */
const PARENT_NODE = Object.getOwnPropertyDescriptor(Node.prototype, 'parentNode').get;
function scopeOf(found) {
  const roots = found.flat();
  const set = new Set(roots);
  const memo = new Map();
  const within = (el) => {
    const path = [];
    let inside = false;
    // Through the prototype: a form's control named "parentNode" would lead back into the form, round and round.
    for (let e = el; e; e = PARENT_NODE.call(e)) {
      if (memo.has(e)) {
        inside = memo.get(e);
        break;
      }
      path.push(e);
      if (set.has(e)) {
        inside = true;
        break;
      }
    }
    for (const p of path) memo.set(p, inside);
    return inside;
  };
  within.roots = roots;
  within.found = found;
  // The elements around those found (not themselves found), whose boxes can cut off what is inside them.
  within.ancestors = new Set();
  for (const r of roots)
    for (let e = PARENT_NODE.call(r); e && e.nodeType === 1 && !within.ancestors.has(e); e = PARENT_NODE.call(e)) within.ancestors.add(e);
  return within;
}

/**
 * Narrowed (`within`, see scopeOf), which of the elements asked for (by their place in the request) `el` is in:
 * `{ targets: [i, …] }`, or nothing.
 */
export function scopeTag(el, within, also = null) {
  if (!within || !el) return {};
  const targets = [];
  const of = also ? [el, also] : [el];
  within.found.forEach((els, i) => {
    if (els.some((r) => of.some((e) => r === e || Node.prototype.contains.call(r, e)))) targets.push(i);
  });
  return targets.length ? { targets } : {};
}

/** Every text node under each of `sources`, in order. */
export function* textsUnder(sources) {
  for (const src of sources) {
    const tw = document.createTreeWalker(src, NodeFilter.SHOW_TEXT);
    for (let t = tw.nextNode(); t; t = tw.nextNode()) yield t;
  }
}

/** The elements a descriptor finds, or none when it cannot be looked up (a malformed part or slot name). */
function safeFindAll(desc) {
  try {
    return findAll(desc);
  } catch {
    return [];
  }
}

/** How many of one element's occurrences (repeated items, a part shown twice) a narrowed report measures. */
const MAX_TARGET_ELEMENTS = 10;
/** How many of them are also given what sizes and spaces them: the items of a list are mostly laid out alike. */
const MAX_TARGET_LAYOUTS = 3;

/** Take what sizes and spaces each element out of a report too long for the editor to accept, saying how many. */
function withoutLayouts(targets) {
  for (const t of targets) {
    for (const e of t.elements) {
      if (!e.layout) continue;
      delete e.layout;
      t.omittedLayouts = (t.omittedLayouts || 0) + 1;
    }
  }
}

/**
 * What a narrowed inspection says about one element asked for: each place it rendered, with the box it fills (in
 * CSS pixels from the top left of the page, null when it lays out no box), the size of its content (scrollWidth and
 * scrollHeight) and whether it shows at this width. One that rendered nowhere has no elements and does not show. The
 * first few places also say what sizes the element and what makes the space around it (`layout`, see spaceAround),
 * until the reader's deadline (`spacing`); `omittedLayouts` counts the ones with a box that do not.
 */
const SCROLL_WIDTH = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollWidth').get;
const SCROLL_HEIGHT = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight').get;
function targetReport(els, markup, spacing) {
  let omittedLayouts = 0;
  const layoutOf = (el, i) => {
    if (i >= MAX_TARGET_LAYOUTS || Date.now() > spacing.deadline) {
      omittedLayouts++;
      return {};
    }
    try {
      const layout = spaceAround(el, spacing);
      if (layout) return { layout };
      omittedLayouts++;
      return {};
    } catch {
      // Markup whose own properties are hidden (a form's named controls): its box is still measured.
      omittedLayouts++;
      return {};
    }
  };
  // Whether it shows: a box with area, drawn (a wrapper that makes no box of its own, a code component's, through what it holds).
  const shows = (el, r) =>
    !!r &&
    r.width > 0 &&
    r.height > 0 &&
    (getComputedStyle(el).display === 'contents' ? [...childrenOf(el)].some((c) => drawn(c)) : drawn(el));
  const elements = els.slice(0, MAX_TARGET_ELEMENTS).map((el, i) => {
    try {
      const r = rectOf(el);
      const box = r
        ? {
            x: Math.round(r.x + window.scrollX),
            y: Math.round(r.y + window.scrollY),
            width: Math.round(r.width),
            height: Math.round(r.height)
          }
        : null;
      const contents = getComputedStyle(el).display === 'contents';
      const visible = shows(el, r);
      // Through the prototype: a form's control named "scrollWidth" would hide the form's own.
      return {
        box,
        scrollWidth: contents ? (box ? box.width : 0) : SCROLL_WIDTH.call(el),
        scrollHeight: contents ? (box ? box.height : 0) : SCROLL_HEIGHT.call(el),
        // A question about the page's content takes no spacing.
        ...(markup ? { markup: tagCounts(el) } : box ? layoutOf(el, i) : {}),
        visible
      };
    } catch {
      // Not measured: never read as an element that does not show (the editor fails the check).
      return { box: null, scrollWidth: 0, scrollHeight: 0, visible: false, measured: false };
    }
  });
  // Whether it shows anywhere, the occurrences not listed included.
  const showsAt = (el) => {
    try {
      return shows(el, rectOf(el));
    } catch {
      return false;
    }
  };
  const visible = elements.some((e) => e.visible) || els.slice(MAX_TARGET_ELEMENTS).some(showsAt);
  return {
    visible,
    elements,
    ...(omittedLayouts ? { omittedLayouts } : {}),
    ...(els.length > MAX_TARGET_ELEMENTS ? { omittedElements: els.length - MAX_TARGET_ELEMENTS } : {})
  };
}

/** Only a requested element's HTML. Count the root too, including when the heading itself is a link.
 * A first internal link is matched against the project before it can reach the assistant. */
function tagCounts(root) {
  const select = 'h1,h2,h3,h4,h5,h6,blockquote,cite,img,a[href]';
  const counts = { headings: {}, linkedHeadings: 0, blockquotes: 0, cites: 0, images: 0, links: 0 };
  const nodes = Element.prototype.querySelectorAll.call(root, select);
  // Only match short, complete labels. Studio compares them against saved list
  // titles and passes on the tag names alone, never text supplied by the preview.
  let matches = [];
  if (nodes.length > 4095) return null;
  const tally = (el) => {
    const name = el.localName;
    if (name === 'blockquote') counts.blockquotes++;
    else if (name === 'cite') counts.cites++;
    else if (name === 'img') counts.images++;
    else if (name === 'a') {
      counts.links++;
      if (counts.links === 1) {
        try {
          const href = el.getAttribute('href');
          const url = new URL(href, document.baseURI);
          if (href?.trim() && url.origin === location.origin && !url.search && !url.hash && url.pathname.length <= 512) {
            counts.firstLink = { path: url.pathname, text: el.textContent.trim().slice(0, 129), image: !!el.querySelector('img') };
          }
        } catch {
          /* An incomplete address is not a page destination. */
        }
      }
    } else if (/^h[1-6]$/.test(name)) {
      counts.headings[name] = (counts.headings[name] || 0) + 1;
      if (matches) {
        const text = el.textContent.trim();
        if (!text || text.length > 128 || matches.length >= 20) matches = null;
        else matches.push({ tag: name, text });
      }
      if (el.closest('a[href]') || el.querySelector('a[href]')) counts.linkedHeadings++;
    }
  };
  if (Element.prototype.matches.call(root, select)) tally(root);
  for (const n of nodes) tally(n);
  if (matches?.length) counts.headingMatches = matches;
  return counts;
}

/** Sample the component's own visible grids. A repeated row contributes once per distinct count. */
function componentGrids(deadline) {
  const sample = [];
  try {
    for (const el of document.querySelectorAll('#main [data-so-ctx^="preview:"][data-so-node]')) {
      if (Date.now() > deadline || sample.length >= 24) break;
      const { ctx, node } = descOf(el);
      if (!ctx.endsWith('|preview') || ctx.length > 256 || !node || node.length > 128) continue;
      const columns = visibleGridColumns(getComputedStyle(el));
      if (columns && drawn(el) && !sample.some((x) => x.ctx === ctx && x.node === node && x.columns === columns))
        sample.push({ ctx, node, columns });
    }
  } catch {
    // Page markup can hide its own DOM methods. Keep the checks and the samples that succeeded.
  }
  return sample;
}

/** The stacked gaps for a report, and whether they stop short. */
function stackReport(deadline) {
  const { gaps, incomplete } = stackGaps(deadline);
  return { gaps, ...(incomplete ? { gapsIncomplete: true } : {}) };
}
