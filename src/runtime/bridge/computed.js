// ---------------------------------------------------------------------------
// What the browser computes for an element (#4605): the last row of the Style provenance popover
// ---------------------------------------------------------------------------

import { findAll, rectOf } from './dom.js';

/** The most properties read for one request, and the longest value taken. */
const MAX_NAMES = 12;
const MAX_VALUE = 400;
const NAME = /^[a-z][a-z-]{0,62}$/;

/**
 * The computed value of each CSS property named, on the element `desc` finds where it first shows (one hidden at this
 * width is still read), or null when the page has no such element. A name that is not a plain CSS property is skipped,
 * and a value too long to show is left out.
 */
export function computedOf(desc, names) {
  const all = findAll(desc);
  let el = all.find((e) => rectOf(e)) ?? all[0];
  if (!el) return null;
  // A wrapper that draws no box of its own (a code component's root, display: contents) passes its styles to the element
  // inside it, which is what shows them.
  for (let steps = 0; steps < 4 && el.firstElementChild && getComputedStyle(el).display === 'contents'; steps++) el = el.firstElementChild;
  const cs = getComputedStyle(el);
  const out = {};
  for (const name of (Array.isArray(names) ? names : []).slice(0, MAX_NAMES)) {
    if (typeof name !== 'string' || !NAME.test(name)) continue;
    const value = cs.getPropertyValue(name).trim();
    if (value.length <= MAX_VALUE) out[name] = value;
  }
  return out;
}
