// ---------------------------------------------------------------------------
// What the browser computes for an element (#4605): the last row of the Style provenance popover
// ---------------------------------------------------------------------------

import { findAll, rectOf } from './dom.js';

/** The most properties read for one request, and the longest value taken. */
const MAX_NAMES = 12;
const MAX_VALUE = 2000;
const NAME = /^[a-z][a-z-]{0,62}$/;

/** The first element inside `box` that lays out a box of its own (positioned or not), through any that are display: contents. */
function boxInside(box) {
  for (const c of Object.getOwnPropertyDescriptor(Element.prototype, 'children').get.call(box)) {
    const display = getComputedStyle(c).display;
    // A hidden sibling (a portal's anchor, a template) is not the component's box.
    if (display === 'none') continue;
    if (display !== 'contents') return c;
    const inner = boxInside(c);
    if (inner) return inner;
  }
  return null;
}

/**
 * The element a code placement's own styles land on: the one inside its wrapper carrying the placement's node class (a
 * page's `so-n-…` or root override `so-o-…-root`, or a design's `so-…__{node}`), hidden or not.
 */
function styledRoot(wrapper) {
  const id = wrapper.getAttribute('data-so-node') ?? '';
  if (!id) return null;
  const safe = (name) => name.replace(/[^a-zA-Z0-9_-]/g, '-');
  const named = new Set([safe(`so-n-${id}`), safe(`so-o-${id}-root`)]);
  for (const c of wrapper.querySelectorAll('[class]'))
    for (const name of c.classList) if (named.has(name) || (name.startsWith('so-') && name.endsWith(`__${id}`))) return c;
  return null;
}

/**
 * The computed value of each CSS property named, on the element `desc` finds where it first shows (one hidden at this
 * width is still read), or null when the page has no such element. A name that is not a plain CSS property is skipped,
 * and a value too long to show is left out.
 */
export function computedOf(desc, names) {
  const all = findAll(desc);
  let el = all.find((e) => rectOf(e)) ?? all[0];
  if (!el) return null;
  // A code placement's wrapper (the generator's display: contents box around it) draws nothing: its styles show on the
  // box the component lays out as. Any other element is read as it is, display: contents included.
  if (el.getAttribute('data-so-code') === 'true') el = styledRoot(el) ?? boxInside(el) ?? el;
  const cs = getComputedStyle(el);
  const out = {};
  for (const name of (Array.isArray(names) ? names : []).slice(0, MAX_NAMES)) {
    if (typeof name !== 'string' || !NAME.test(name)) continue;
    const value = cs.getPropertyValue(name).trim();
    if (value.length <= MAX_VALUE) out[name] = value;
  }
  return out;
}
