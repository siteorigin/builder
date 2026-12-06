// ---------------------------------------------------------------------------
// A hover, focus or pressed state shown on the selected element
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { findAll } from './dom.js';

/** The elements marked now. */
const forcedEls = new Set();
const FORCE_ATTR = 'data-so-force-state';
export const FORCE_STATES = ['hover', 'selected', 'focus', 'active', 'groupHover', 'groupFocus'];
/**
 * The marks the pseudo-classes a mark stands in for take. `:focus-within` stands for an interaction group with focus
 * inside it (its own mark, `within`), so showing an element focused never shows the groups around it as holding focus.
 */
const FORCE_OF = { hover: 'hover', 'focus-visible': 'focus', 'focus-within': 'within', focus: 'focus', active: 'active' };
/**
 * A group state is shown on the interaction groups around the selected element (`.so-group`), not on it: each is
 * marked hovered, or as holding focus, as a real pointer or focus inside the nearest one would make it and every
 * group around that one, up to a modal dialog, over the page, beyond which nothing counts as hovered.
 */
const GROUP_MARK = { groupHover: 'hover', groupFocus: 'within' };
/**
 * What a selector is read for, in one pass so text between quotes is never taken for a state: a quoted string (text,
 * `[title=":hover"]`), the attribute selectors a chosen tab, an on toggle or an open disclosure matches
 * (`[aria-selected="true"]`, written so by the CSSOM), and the pseudo-classes of FORCE_OF.
 */
const FORCE_TOKEN =
  /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\[(aria-(?:selected|pressed|expanded))=(?:"true"|'true'|true)\]|(?<!\\):(hover|focus-visible|focus-within|focus|active)(?![\w-])/g;

/**
 * A selector whose interactive pseudo-classes an element marked as in that state also matches, or null when it has
 * none, or is already rewritten. `:is()` takes the weight of its heaviest argument, so the rule keeps its weight. An
 * element marked as selected matches the attribute its own control carries, whatever its value now, so showing a tab
 * selected never shows a disclosure's or a toggle's theme rules for the other two attributes.
 */
function forcedSelector(sel) {
  if (!sel || sel.includes(FORCE_ATTR)) return null;
  let found = false;
  const out = sel.replace(FORCE_TOKEN, (m, quoted, attr, pseudo) => {
    if (quoted) return m;
    found = true;
    return attr ? `:is(${m}, [${attr}]:where([${FORCE_ATTR}="selected"]))` : `:is(${m}, [${FORCE_ATTR}="${FORCE_OF[pseudo]}"])`;
  });
  return found ? out : null;
}
function forceRules(rules) {
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule) {
      const next = forcedSelector(rule.selectorText);
      // A selector the browser cannot take (a state after a pseudo-element) is ignored, leaving the rule as it was.
      if (next) rule.selectorText = next;
    }
    // Rules inside @media, @supports, @layer, or nested in a rule.
    if (rule.cssRules) forceRules(rule.cssRules);
  }
}
/** One stylesheet rewritten for forced states. One from another origin (a web font's), or still loading, is not readable. */
function forceSheet(sheet) {
  let rules;
  try {
    rules = sheet && sheet.cssRules;
  } catch {
    return;
  }
  if (rules) forceRules(rules);
}
/** Every stylesheet of the page, those a script adopted included, rewritten for forced states. */
function forceSheets() {
  for (const sheet of document.styleSheets) forceSheet(sheet);
  for (const sheet of document.adoptedStyleSheets || []) forceSheet(sheet);
}
/**
 * The elements to show in the state: the selection's own, or the part of it being styled. A code component's part is
 * found as a picked one is, by its author's marker or the class the editor's preview gives it (`so-part--title`),
 * from the start, so it shows in a state before it has any change of its own. A code component's wrapper lays
 * nothing out, so its own root stands in for it. A card wrapped in an action's link shows focus and pressing through
 * the link, so the link is marked too.
 */
function forcedTargets() {
  if (!bridge.forced) return [];
  const out = [];
  const group = Object.hasOwn(GROUP_MARK, bridge.forced.state);
  for (const el of findAll(bridge.forced.part ? { ...bridge.forced.desc, part: bridge.forced.part } : bridge.forced.desc)) {
    const own =
      !bridge.forced.part && el.hasAttribute('data-so-code')
        ? [...el.children].filter((c) => c.tagName !== 'STYLE' && c.tagName !== 'SCRIPT')
        : [el];
    for (const t of own) {
      if (group) {
        // A dialog over the page is the top of what can be hovered: nothing around it is.
        if (isModal(t)) continue;
        for (let a = t.parentElement; a; a = a.parentElement) {
          if (a.classList.contains('so-group')) out.push(a);
          if (isModal(a)) break;
        }
        continue;
      }
      out.push(t);
      if (t.parentElement && t.parentElement.classList.contains('so-action')) out.push(t.parentElement);
    }
  }
  return out;
}
/** Whether an element is a modal dialog shown over the page (an engine without `:modal` has none). */
function isModal(el) {
  try {
    return el.matches(':modal');
  } catch {
    return false;
  }
}
/** Marks the elements to show in the state, and unmarks any that no longer are (re-rendered, or another selection). */
export function markForced() {
  const want = new Set(forcedTargets());
  for (const el of forcedEls) if (!want.has(el)) el.removeAttribute(FORCE_ATTR);
  // A copy of a marked element the page made (re-rendering it, say) is no longer what is shown in the state.
  for (const el of document.querySelectorAll(`[${FORCE_ATTR}]`)) if (!want.has(el)) el.removeAttribute(FORCE_ATTR);
  forcedEls.clear();
  if (!bridge.forced) return;
  const mark = Object.hasOwn(GROUP_MARK, bridge.forced.state) ? GROUP_MARK[bridge.forced.state] : bridge.forced.state;
  for (const el of want) {
    if (el.getAttribute(FORCE_ATTR) !== mark) el.setAttribute(FORCE_ATTR, mark);
    forcedEls.add(el);
  }
}
/**
 * A stylesheet arriving or changing (Vite replaces a <style>'s text, or adds one) is rewritten before it is painted:
 * that one alone, so a style the page keeps changing (a drag's preview) costs one sheet each time.
 */
let sheetWatch;
/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installForcedStates() {
  // Made here, in the bridge's startup order: mutation observers are told of a change in the order they were made.
  sheetWatch = new MutationObserver((records) => {
    if (!bridge.forced) return;
    const isSheet = (n) => !!n && (n.nodeName === 'STYLE' || (n.nodeName === 'LINK' && /\bstylesheet\b/i.test(n.rel || '')));
    const owners = new Set();
    for (const r of records) {
      const at = r.target.nodeType === 1 ? r.target : r.target.parentNode;
      if (isSheet(at)) owners.add(at);
      for (const n of r.addedNodes) {
        if (isSheet(n)) owners.add(n);
        else if (n.nodeType === 1) for (const inner of n.querySelectorAll('style, link')) if (isSheet(inner)) owners.add(inner);
      }
    }
    for (const n of owners) forceSheet(n.sheet);
    // A sheet a script adopts is not in the document: checked again with any change (each one is rewritten once).
    if (owners.size && document.adoptedStyleSheets && document.adoptedStyleSheets.length)
      for (const sheet of document.adoptedStyleSheets) forceSheet(sheet);
  });
  // A linked stylesheet is readable once it has loaded.
  document.addEventListener(
    'load',
    (e) => {
      if (bridge.forced && e.target instanceof HTMLLinkElement) forceSheet(e.target.sheet);
    },
    true
  );
}
export function setForced(next) {
  bridge.forced = next;
  if (bridge.forced) {
    forceSheets();
    sheetWatch.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  } else sheetWatch.disconnect();
  markForced();
}
