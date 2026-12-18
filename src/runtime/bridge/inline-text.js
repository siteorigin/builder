// ---------------------------------------------------------------------------
// Inline text editing
// ---------------------------------------------------------------------------

import { listStart, settleListStarts } from '../../shared/list-starts';
import { typedText } from '../../shared/typed-text';
import { bridge, MAX_COMMIT_CHARS, RICH_COPY_NODES } from './state.js';
import {
  commandHeld,
  coveredText,
  descOf,
  findAll,
  keepTyped,
  lettersAt,
  markMoved,
  marksText,
  plainText,
  sameDesc,
  send,
  shownText,
  TEXT_ATTR,
  typeableText
} from './dom.js';
import { scheduleRects } from './rects.js';
import { stopKeeping } from './keep-in-view.js';
import { endScrolling, stopShowing } from './scroll-to.js';
import { restoreDraft } from './reveal.js';
import { editOver, holdEdited } from './hidden-reveal.js';
import { reportTextFocus } from './text-focus.js';
import { coveredTop, heldInFrame } from './header.js';
import { closeLinkEditor, openLinkEditor } from './link-editor.js';
import { closeToolbar, focusToolbar, openToolbar, rememberRange, updateToolbar } from './toolbar.js';
import { authoredRels, LINK_EVENT_ATTR, matchStyleKey, onEditDrop, onEditPaste } from './paste.js';

/** The outline of marked text edited inside the selection: the editor's selection blue. */
const EDITED_OUTLINE = '#1766c0';

/**
 * The text under a point: the text node, the caret position nearest the point, and the character the pointer is on
 * (the caret can fall on either side of it). Null off text. `target` is what the press is on (eventTarget): its letters
 * are read where other text is laid over them, which the browser's own caret would land in (#6849).
 */
export function textAt(x, y, target = null) {
  const r = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
  const found = r && r.startContainer.nodeType === Node.TEXT_NODE ? r.startContainer : null;
  const under = target instanceof Element && !(found && Node.prototype.contains.call(target, found)) ? lettersAt(target, x, y) : null;
  const node = under || found;
  if (!node) return null;
  const box = (i) => {
    if (i < 0 || i >= node.length) return null;
    const c = document.createRange();
    c.setStart(node, i);
    c.setEnd(node, i + 1);
    return c.getBoundingClientRect();
  };
  const holds = (b) => !!b && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
  if (under) {
    let char = 0;
    while (char < node.length && !holds(box(char))) char++;
    if (char === node.length) return null;
    const b = box(char);
    const rtl = getComputedStyle(node.parentElement).direction === 'rtl';
    const past = x > b.left + b.width / 2 !== rtl;
    return { node: new WeakRef(node), text: node.nodeValue, caret: past ? char + 1 : char, char };
  }
  // Off the characters (blank space beside a line): the nearest caret, and no word.
  const char = holds(box(r.startOffset)) ? r.startOffset : holds(box(r.startOffset - 1)) ? r.startOffset - 1 : -1;
  return { node: new WeakRef(node), text: node.nodeValue, caret: r.startOffset, char };
}

const isInline = (el) => getComputedStyle(el).display.startsWith('inline');

/** The longest run of words a place in the text is named by (textAt's `text`): a longer one is not passed on. */
export const PLACE_TEXT_MAX = 2000;

/** A place in the text named by its words, as textAt names one (`text`, `caret`, `char`), when it is well formed. */
function placeOf(p) {
  if (!p || typeof p !== 'object' || typeof p.text !== 'string' || !p.text || p.text.length > PLACE_TEXT_MAX) return null;
  const { text, caret, char } = p;
  if (!Number.isInteger(caret) || caret < 0 || caret > text.length) return null;
  if (!Number.isInteger(char) || char < -1 || char >= text.length) return null;
  return { text, caret, char, nth: Number.isInteger(p.nth) && p.nth >= 0 ? p.nth : 0 };
}

/** The text nodes inside `root` holding exactly `text`, in order. */
function sameText(root, text) {
  const found = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue === text) found.push(n);
  return found;
}

/** Which of the text nodes inside `root` holding the same words `node` is (-1: not inside it), for textNodeIn. */
export const textNodeNth = (root, node) => (root && node ? sameText(root, node.nodeValue).indexOf(node) : -1);

/** The `nth` text node inside `el` holding exactly `text`, or the first when it has fewer. */
function textNodeIn(el, text, nth) {
  const found = sameText(el, text);
  return found[nth] || found[0] || null;
}

/**
 * The word at a text position inside `el`, as a double-click selects it: the word may run across marks
 * (`co<strong>oper</strong>ate`), but not across a line break or another block. A caret where the position is not
 * on a word (a space, punctuation).
 */
function wordRange(el, node, at) {
  const range = document.createRange();
  range.setStart(node, Math.min(at.caret, node.length));
  let block = node.parentElement;
  while (block && block !== el && isInline(block)) block = block.parentElement;
  if (!block || typeof Intl.Segmenter !== 'function') return range;
  // The text nodes of the line the position is on, in order.
  let line = [];
  let found = false;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) {
      line.push(n);
      if (n === node) found = true;
    } else if (n.tagName === 'BR' || !isInline(n)) {
      if (found) break;
      line = [];
    }
  }
  const starts = [];
  let text = '';
  let pos = -1;
  for (const t of line) {
    if (t === node && at.char >= 0 && at.char < node.length) pos = text.length + at.char;
    starts.push(text.length);
    text += t.nodeValue;
  }
  if (pos < 0) return range;
  const seg = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text).containing(pos);
  if (!seg || !seg.isWordLike) return range;
  // Where a position falls on the edge between two text nodes, the word starts in the later one and ends in the
  // earlier one.
  const point = (p, end) => {
    for (let i = 0; i < line.length; i++) {
      const a = starts[i];
      const b = a + line[i].nodeValue.length;
      if (end ? p > a && p <= b : p < b) return [line[i], p - a];
    }
    return null;
  };
  const from = point(seg.index, false);
  const to = point(seg.index + seg.segment.length, true);
  if (!from || !to) return range;
  range.setStart(from[0], from[1]);
  range.setEnd(to[0], to[1]);
  return range;
}

/**
 * Begins editing the text of the element `desc` names, after the editor checked it can be edited there. `hitId` is
 * the double-click that asked for it: the edit is of the copy the author clicked, and starts with the word clicked
 * selected (or a caret, off a word), as a double-click does in any text. Whole text is for Select All. An answer to
 * an earlier double-click than the last one starts nothing: the author has double-clicked something else since.
 */
/**
 * `copyOnly`: a live session's copy editor (#1318), who rewords text but never adds, retargets or removes its links or
 * lists. `keep`: what is typed is reported as it is typed, for the editor to keep through a crash (#3839). `seed`: text
 * kept from an edit a crash ended, put back in the element to carry on with: `{ text }`, or `{ rich }` as richCopy made
 * it. The element's own text is what the edit goes back to (Escape) and was typed over. `from`: an edit asked for by a
 * double-click in another frame of the same page (Compare sizes, #5506), with no double-click of this page's to answer:
 * which copy of the text it was (`nth`, as findAll lists them), while that copy shows here, and the word to begin on,
 * named by its words as textAt names one, with which of the text nodes holding those words it is in (`place`).
 * `report`: the start of the edit says what the element showed as it began (its words, or rich text's copy), for an
 * editor that checks the page showed the text it holds now before anything typed over it is taken (the Posts writer's
 * Live writing, #5505).
 */
export function beginTextEdit(desc, editId, hitId, wantRich, copyOnly, within, keep, seed, selectAll, from, report, multiline) {
  // An answer to an older double-click leaves the newer one waiting for its own answer. A press (clickHit) is answered
  // the same way: a later press has moved on from it.
  const hit = !hitId
    ? null
    : bridge.pendingHit && bridge.pendingHit.id === hitId
      ? bridge.pendingHit
      : bridge.clickHit && bridge.clickHit.id === hitId
        ? bridge.clickHit
        : null;
  if (hit && hit === bridge.pendingHit) bridge.pendingHit = null;
  if (hit && hit === bridge.clickHit) bridge.clickHit = null;
  if (bridge.mode !== 'edit' || (hitId && !hit)) return send('textCancel', { desc, editId });
  let clicked = null;
  if (hit) {
    const target = hit.target.deref();
    clicked = target && target.isConnected ? (target instanceof Element ? target : target.parentElement) : null;
    // Text a code placement's author marked is the marked element; anything else, the editor's own element.
    const named = desc && desc.bind ? (el) => marksText(el, desc) : (el) => el.hasAttribute('data-so-node') && sameDesc(descOf(el), desc);
    while (clicked && !named(clicked)) clicked = clicked.parentElement;
    // The text double-clicked has been replaced since (the page updated): what the author meant to edit is gone.
    if (!clicked) return send('textCancel', { desc, editId });
    // A press answered late (the editor held it while the page caught up) after the author took the keyboard to a link,
    // a button or a field on the page, the pressed text's own links included: the keyboard stays there. A press never
    // moves the keyboard, so where it was at the press (a link Tabbed to before it, or the text whose edit the press
    // ended) is no move of the author's.
    const at = document.activeElement;
    const was = hit.focusAt && hit.focusAt.deref();
    if (hit.click && at && at !== was && at !== document.body && at !== document.documentElement)
      return send('textCancel', { desc, editId, reason: 'keyboard' });
  }
  // Begun from the editor's controls (Edit text): the copy the selection offered it as (selectedTexts), a heading
  // before an eyebrow above it (#4948), while it still is that text inside the selection; else the first copy that
  // shows, not one hidden at this width, and inside the selection it was begun from (`within`), where the editor found
  // it (#2263).
  const all = clicked ? [] : findAll(desc);
  const scope = !clicked && within && typeof within === 'object' ? findAll(within) : [];
  const inScope = all.filter((e) => scope.some((s) => s === e || Node.prototype.contains.call(s, e)));
  const ok = desc && desc.bind ? typeableText : shownText;
  const offered =
    desc && desc.bind && typeof wantRich === 'boolean' && bridge.offeredTexts ? bridge.offeredTexts.get(`${desc.bind} ${wantRich}`) : null;
  const nth = !clicked && from && Number.isInteger(from.nth) && from.nth >= 0 ? all[from.nth] : null;
  const el =
    clicked ||
    (nth && ok(nth) ? nth : null) ||
    (offered && inScope.includes(offered) && ok(offered) && offered.classList.contains('so-rich') === wantRich ? offered : null) ||
    inScope.find(ok) ||
    all.find(ok) ||
    all[0];
  // The editor is waiting for this edit to end: tell it there is nothing to edit. Nor is there for an edit begun to type
  // over (`selectAll`) whose text does not show at this width: the editor goes to its field instead (#4994).
  // The same goes for marked text Edit text names (`within`), which the editor then passes over (#6360); kept text put
  // back (`seed`) still goes where it was.
  if (!el || ((selectAll || (desc.bind && within && !seed)) && !ok(el))) return send('textCancel', { desc, editId });
  // Marked text is typed over only where it is the text alone, shown as its property is: rich text through RichText,
  // a line of text otherwise. An element holding the editor's own (content placed in a slot) or other marked text,
  // or one that is not HTML (an SVG's text), would store more, or other, than the property's words.
  if (
    desc.bind &&
    (!(el instanceof HTMLElement) ||
      Element.prototype.querySelector.call(el, `[data-so-node], [data-so-slot-empty], [${TEXT_ATTR}]`) ||
      (typeof wantRich === 'boolean' && el.classList.contains('so-rich') !== wantRich))
  )
    return send('textCancel', { desc, editId });
  if (bridge.editing) commitEdit();
  // Typed text shown there from the inspector gives way to the page's own text, which the edit then works on.
  restoreDraft(el);
  // The page's own text can have replaced typed text shown there: the word is found again in the same words, and
  // otherwise the edit starts with a caret at the end.
  let node = hit && hit.at && hit.at.node.deref();
  // The words under the pointer changed before the editor answered: the word clicked is no longer there.
  if (node && el.contains(node) && node.nodeValue !== hit.at.text) return send('textCancel', { desc, editId });
  if (node && !el.contains(node)) node = [...el.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue === hit.at.text);
  const rich = el.classList.contains('so-rich');
  if (rich) settleListStarts(el);
  // A field that declares its lines (#6329): its line breaks and blank lines are part of what is typed and saved.
  const lines = !rich && multiline === true;
  // before: the plain text shown as the edit began, so the editor can tell what the author typed over.
  bridge.editing = {
    el,
    desc,
    editId,
    original: el.innerHTML,
    rich,
    copyOnly: !!copyOnly,
    multiline: lines,
    before: rich ? null : typedText(plainText(el), lines),
    base: editedForm(el, rich, lines),
    // Its words exactly as the page shows them, which a carried edit's caret is measured in (carryEdit).
    raw: el.textContent,
    keep: !!keep,
    composing: false,
    // Asked to be handed back once a composition open as it was asked ends (commitTextEdit's afterComposition).
    commitAfter: false,
    // The page shows this text once, as the only copy of it: an edit carries on through an update that renders it again
    // only then (carriable), where which copy is which cannot be mistaken.
    single: findAll(desc).length === 1 && findAll(desc)[0] === el,
    caret: null
  };
  // Kept text put back is the element's text from here, typed over the element's own as before. Kept text the element
  // cannot take (rich text where it now shows a line of text, say) begins no edit: the editor keeps offering it.
  const seeded = seedEdit(el, rich, seed);
  if (seed && !seeded) {
    bridge.editing = null;
    return send('textCancel', { desc, editId, reason: 'seed' });
  }
  if (seeded) node = null;
  // Kept shown where it is while it stays selected, through the save that renders it again (#6423).
  holdEdited(el, desc);
  takeTyping(el);
  // Nothing asked for before the edit moves the page under it, a scroll still on its way included.
  stopKeeping();
  stopShowing();
  endScrolling();
  // Focus alone would scroll the text under a sticky header: showEdited does the scrolling.
  el.focus({ preventScroll: true });
  let range;
  // The word double-clicked in another frame of the page (Compare sizes, #5506): the same words here, in the same one
  // of the text nodes that hold them (the first, where this text has fewer).
  const told = !hit && from ? placeOf(from.place) : null;
  const placed = told ? textNodeIn(el, told.text, told.nth) : null;
  if (node && el.contains(node) && hit.click) {
    // A press puts the caret where it landed, as a click in any text does.
    range = document.createRange();
    range.setStart(node, Math.min(hit.at.caret, node.length));
    range.collapse(true);
  } else if (node && el.contains(node)) range = wordRange(el, node, hit.at);
  else if (placed) range = wordRange(el, placed, told);
  else {
    // `selectAll`: the whole text selected, to type over (Get started's Rewrite the main heading, #4994); else a caret
    // at its end.
    range = selectAll ? wordsRange(el) : document.createRange();
    if (!selectAll) {
      range.selectNodeContents(el);
      range.collapse(false);
    }
  }
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(range);
  showEdited(el);
  raiseCovered(el);
  if (bridge.editing.keep) checkpointAt = 0;
  listen(el, true);
  noteCaret();
  document.addEventListener('selectionchange', noteCaret);
  if (rich && !copyOnly) openToolbar();
  send('textEditStarted', {
    desc,
    editId,
    ...(report ? (rich ? { shown: richCopy(el) } : { shown: typedText(plainText(el), lines) }) : {})
  });
  // Text put back is kept again at once, under this edit, and differs from what the page saved (#3768).
  if (seeded) {
    keepTyped();
    noteChanged();
    scheduleCheckpoint();
    scheduleRects();
  }
}
/**
 * Make `el`, the element being edited, take typing: rich text keeps its bold, italic (⌘B, ⌘I) and links (⌘K); everything
 * else is plain text. Marked text is edited inside the selection the editor outlines (a section, say): its own outline
 * shows which of the selection's texts takes the typing (#4948). Text that is the selection itself has the selection's
 * outline. The element's own outline comes back when the edit ends.
 */
function takeTyping(el) {
  const { desc, rich } = bridge.editing;
  el.setAttribute('contenteditable', rich ? 'true' : 'plaintext-only');
  el.setAttribute('spellcheck', 'true');
  // Live writing's page asks for the ring on every text it types in (bridge.ringEdits): nothing else outlines it there.
  const inside = bridge.ringEdits || (!!desc.bind && !(bridge.selected && findAll(bridge.selected).includes(el)));
  bridge.editing.outline = ['outline', 'outline-offset', 'position', 'z-index'].map((p) => [
    p,
    el.style.getPropertyValue(p),
    el.style.getPropertyPriority(p)
  ]);
  // Above the page's own focus styles only where the outline is the editor's: plain text keeps what the page shows.
  el.style.setProperty('outline', inside ? `2px solid ${EDITED_OUTLINE}` : 'none', inside ? 'important' : '');
  el.style.setProperty('outline-offset', inside ? '2px' : '', inside ? 'important' : '');
  el.style.cursor = 'text';
}
/**
 * Text being edited that other text's link is laid over (coveredText, dom.js) comes to the front until the edit ends
 * (endEdit puts its styles back), so the presses and drags in it are its own and not a press on that link, which ends
 * the edit (#6849). Only where its own letters, as they show, are found under other text of its code placement, and
 * only just in front of that.
 */
function raiseCovered(el) {
  if (!bridge.editing.desc.bind) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  let z = 0;
  for (const r of range.getClientRects()) {
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || el.contains(hit) || !el.contains(coveredText(hit, x, y))) continue;
    z = Math.max(z, 1);
    for (let over = hit; over && !over.contains(el); over = over.parentElement)
      z = Math.max(z, (Number.parseInt(getComputedStyle(over).zIndex, 10) || 0) + 1);
  }
  if (!z) return;
  if (getComputedStyle(el).position === 'static') el.style.setProperty('position', 'relative', 'important');
  el.style.setProperty('z-index', String(z), 'important');
}
/** The edit's own listeners on `el`, added (`on`) or taken off. */
function listen(el, on) {
  const { desc, keep } = bridge.editing;
  const set = (type, fn) => (on ? el.addEventListener(type, fn) : el.removeEventListener(type, fn));
  set('keydown', onEditKey);
  set('input', onEditInput);
  set('blur', onEditBlur);
  set('input', scheduleRects);
  set('paste', onEditPaste);
  set('drop', onEditDrop);
  // The caret moved by a key: selectionchange can still be on its way when an update re-renders the text.
  set('keyup', noteCaret);
  if (desc.bind || !on) set('input', keepTyped);
  if (keep || !on) {
    set('input', scheduleCheckpoint);
    set('compositionstart', onEditCompositionStart);
    set('compositionend', onEditCompositionEnd);
  }
}
/** Whether the page shows something beside `el`'s words. Through the prototype, as typeableText asks (dom.js). */
const hasAside = (el) => !!Element.prototype.querySelector.call(el, '[data-so-aside]');
/**
 * All of `el`'s words, as a range: its whole contents, or where the page shows something beside the words (a payment
 * link's price, `data-so-aside`, #6481), the words from the first to the last, leaving that and the space before it out.
 */
function wordsRange(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  if (!hasAside(el)) return range;
  const aside = (n) => {
    const at = n.parentElement?.closest('[data-so-aside]');
    return !!at && el.contains(at);
  };
  const words = textNodes(el).filter((n) => !aside(n) && /\S/.test(n.data));
  // No words to select: a caret where they would go, before what the page shows beside them.
  if (!words.length) {
    range.collapse(true);
    return range;
  }
  const last = words[words.length - 1];
  range.setStart(words[0], words[0].data.search(/\S/));
  range.setEnd(last, last.data.trimEnd().length);
  return range;
}
/** The text nodes inside `el`, in order. */
function textNodes(el) {
  const out = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n);
  return out;
}
/** Whether `el` holds words alone: text, and the comments a framework marks its place with. */
const wordsOnly = (el) => [...el.childNodes].every((n) => n.nodeType === Node.TEXT_NODE || n.nodeType === Node.COMMENT_NODE);
/**
 * Whether an edit can carry on through an update that renders its text again (carryEdit): a line of plain text, words
 * alone, that the page shows once. Anything else ends as the update takes it away.
 */
const carriable = (e) => !e.rich && e.single && wordsOnly(e.el);
/** How many characters into the words of `el` `node` and `offset` are. */
function charsTo(el, node, offset) {
  const r = document.createRange();
  r.setStart(el, 0);
  r.setEnd(node, offset);
  return r.toString().length;
}
/**
 * Where the caret and the selection in the text being edited are, kept for carryEdit: the page forgets them with the
 * element. Noted as they change, as typing changes them and as the text is blurred.
 */
function noteCaret() {
  const e = bridge.editing;
  const s = getSelection();
  if (!e || !s || !s.anchorNode || !e.el.contains(s.anchorNode) || !e.el.contains(s.focusNode)) return;
  e.caret = [charsTo(e.el, s.anchorNode, s.anchorOffset), charsTo(e.el, s.focusNode, s.focusOffset)];
}
/**
 * The page re-rendered the element being edited for an update that left its text as the edit began on it: the save of
 * the text edited just before it, reaching the page as the author types on in the next (#5297). The edit carries on in
 * the element the page shows in its place, with what was typed in it and the caret and the keyboard where they were.
 * Only a line of plain text the page shows once carries on (carriable), into the same words exactly, one text node of
 * the page's. False when it cannot carry on, and the edit ends as it did: the keyboard was elsewhere (a field, another
 * window), the update changed this text too (what was typed is checked against it), the page shows it otherwise now, or
 * a composition or the link field is open.
 */
export function carryEdit() {
  const e = bridge.editing;
  if (!e || e.el.isConnected || !carriable(e) || markMoved(e) || e.composing || bridge.linkEditor || bridge.toolbar) return false;
  const at = document.activeElement;
  if (!document.hasFocus() || (at && at !== document.body && at !== document.documentElement)) return false;
  const all = findAll(e.desc);
  const next = all.length === 1 ? all[0] : null;
  if (!next || next.tagName !== e.el.tagName || next.classList.contains('so-rich') || next.hasAttribute('contenteditable')) return false;
  if (!(e.desc.bind ? typeableText : shownText)(next)) return false;
  // The one text node of the page's that holds the words (Svelte marks its place with an empty one beside it).
  const words = textNodes(next).filter((n) => n.length);
  if (!wordsOnly(next) || words.length !== 1 || next.textContent !== e.raw || editedForm(next, false, e.multiline) !== e.base) return false;
  // The page's own markup, which Escape and an unchanged edit leave it showing.
  const own = next.innerHTML;
  const outline = e.outline;
  const spellcheck = next.getAttribute('spellcheck');
  const cursor = [next.style.getPropertyValue('cursor'), next.style.getPropertyPriority('cursor')];
  takeTyping(next);
  next.focus({ preventScroll: true });
  // Shown where it cannot take the keyboard (inside something the page made inert), or changed by the page as it took
  // it (its markup or its marker; not how a focus style shows it): the edit ends as it would have without carrying on,
  // and the element is as the page made it.
  if (
    bridge.editing !== e ||
    document.activeElement !== next ||
    !next.isConnected ||
    next.innerHTML !== own ||
    (!!e.desc.bind && next.getAttribute(TEXT_ATTR) !== e.desc.bind)
  ) {
    next.removeAttribute('contenteditable');
    if (spellcheck === null) next.removeAttribute('spellcheck');
    else next.setAttribute('spellcheck', spellcheck);
    for (const [p, value, priority] of e.outline)
      if (value) next.style.setProperty(p, value, priority);
      else next.style.removeProperty(p);
    next.style.setProperty('cursor', ...cursor);
    e.outline = outline;
    return false;
  }
  const old = e.el;
  listen(old, false);
  // What was typed goes with it, into the page's own text node, which Svelte still owns and writes the next update into.
  if (old.textContent !== e.raw) words[0].nodeValue = old.textContent;
  e.el = next;
  e.original = own;
  listen(next, true);
  raiseCovered(next);
  if (e.caret) {
    const [anchor, focus] = e.caret.map((c) => Math.min(c, words[0].length));
    getSelection().setBaseAndExtent(words[0], anchor, words[0], focus);
  }
  scheduleRects();
  return true;
}
/**
 * Put text kept from an edit a crash ended (see beginTextEdit's `seed`) into `el`: plain text as its words, rich text
 * rebuilt from its copy. Whether anything was put there.
 */
function seedEdit(el, rich, seed) {
  if (!seed || typeof seed !== 'object') return false;
  if (!rich && typeof seed.text === 'string' && seed.text.length <= MAX_COMMIT_CHARS) {
    el.textContent = seed.text;
    return true;
  }
  if (rich && Array.isArray(seed.rich)) {
    const nodes = richBuild(seed.rich);
    if (!nodes) return false;
    el.replaceChildren(...nodes);
    settleListStarts(el);
    return true;
  }
  return false;
}
/** Elements rich text is rebuilt with: any other is rebuilt as a span holding its words. */
const RICH_TAGS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'a',
  'span',
  'blockquote',
  'code',
  'sub',
  'sup'
]);
/**
 * The elements rich text gives an ID of their own, and the IDs it gives: its headings (#6258, RichTextBlock.id), and a
 * place within a line of an article that links go to (#6187, RichSpan.id).
 */
const HEADING_ID_TAGS = new Set(['h2', 'h3', 'h4', 'span']);
const HEADING_ID = /^[A-Za-z][\w-]{0,60}$/;
/** Rich text rebuilt from what richCopy made of it, as elements of this page: null when it is not such a copy. */
function richBuild(copy) {
  let budget = 4000;
  const build = (n, depth) => {
    if (budget-- <= 0 || depth > 16) throw new Error('too large');
    if (typeof n === 'string') return document.createTextNode(n);
    if (!n || typeof n !== 'object' || Array.isArray(n)) throw new Error('not a copy');
    const tag = typeof n.tag === 'string' && RICH_TAGS.has(n.tag) ? n.tag : 'span';
    const el = document.createElement(tag);
    if (typeof n.b === 'boolean') el.style.fontWeight = n.b ? 'bold' : 'normal';
    if (typeof n.i === 'boolean') el.style.fontStyle = n.i ? 'italic' : 'normal';
    if (tag === 'ul' && n.check === true) el.classList.add('so-rich--check');
    if (tag === 'ol' && Number.isInteger(n.start)) el.setAttribute('start', n.start);
    // A heading keeps the ID links to it name (#6258).
    if (HEADING_ID_TAGS.has(tag) && typeof n.id === 'string' && HEADING_ID.test(n.id)) el.id = n.id;
    // A link keeps where it goes, as the browser reads it: a page or web address, an email or a phone number, never a script.
    if (tag === 'a' && typeof n.href === 'string' && n.href.length <= 2100 && linkable(n.href)) {
      el.setAttribute('href', n.href);
      if (n.newTab === true) el.setAttribute('target', '_blank');
      if (n.open === true && typeof n.mime === 'string') el.setAttribute('type', n.mime.slice(0, 100));
      if (Array.isArray(n.rel)) {
        const rel = n.rel.filter((r) => typeof r === 'string' && /^[a-z]{1,20}$/.test(r));
        if (rel.length) el.setAttribute('rel', rel.join(' '));
      }
      // Empty counts clicks under the link's words.
      if (typeof n.event === 'string') el.setAttribute(LINK_EVENT_ATTR, n.event.slice(0, 200));
      if (n.download === true) el.setAttribute('download', '');
    }
    for (const c of Array.isArray(n.children) ? n.children : []) el.appendChild(build(c, depth + 1));
    return el;
  };
  try {
    return copy.map((c) => build(c, 0));
  } catch {
    return null;
  }
}
/** Whether a kept link's destination, as the browser reads it, is one rich text links to. */
function linkable(href) {
  try {
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(new URL(href, location.href).protocol);
  } catch {
    return false;
  }
}
/**
 * What is typed in an edit the editor keeps (see beginTextEdit's `keep`) is reported to it as it is typed (#3839): the
 * first change at once, then at most every CHECKPOINT_MS while typing goes on, so a crash loses no more than that. Never
 * in the middle of a composition (an accent, an IME's), whose text is not the author's yet: its end reports it.
 */
const CHECKPOINT_MS = 750;
let checkpointTimer = 0;
let checkpointAt = 0;
export function scheduleCheckpoint(e) {
  // Typing outside a composition while one is thought open: its end was never heard, and it is over, as is a hand-back
  // that waited for it. Handed back once what made the input is done with it (the link field sets the link's other
  // attributes after its createLink), never inside it.
  if (bridge.editing && bridge.editing.composing && e && e.type === 'input' && e.isComposing === false) {
    const editing = bridge.editing;
    editing.composing = false;
    if (editing.commitAfter)
      return void setTimeout(() => {
        if (bridge.editing === editing && !editing.composing) commitEdit();
      });
  }
  if (!bridge.editing || !bridge.editing.keep || checkpointTimer) return;
  checkpointTimer = setTimeout(sendCheckpoint, Math.max(0, checkpointAt + CHECKPOINT_MS - Date.now()));
}
function sendCheckpoint() {
  checkpointTimer = 0;
  if (!bridge.editing || !bridge.editing.keep || bridge.editing.composing) return;
  checkpointAt = Date.now();
  const { desc, editId, rich, original } = bridge.editing;
  const moved = markMoved(bridge.editing);
  const left = moved ? bridge.editing.typed && bridge.editing.typed.el : bridge.editing.el;
  if (!left) return;
  // Typed back to what it was: nothing is left to keep.
  if (left.innerHTML === original) return send('textDraft', { desc, editId, unchanged: true });
  const copy = rich ? richCopy(left) : null;
  // Rich text too large to copy whole is kept as its words, to be copied (the commit says why it can't be saved).
  if (rich && copy && JSON.stringify(copy).length <= MAX_COMMIT_CHARS) return send('textDraft', { desc, editId, rich: copy });
  // Plain text longer than a commit takes is kept as far as it goes (its quotes and backslashes counted as sent), to be
  // copied likewise.
  const text = typedText(moved ? bridge.editing.typed.text : plainText(left), bridge.editing.multiline);
  let kept = text.slice(0, MAX_COMMIT_CHARS);
  while (JSON.stringify(kept).length > MAX_COMMIT_CHARS) kept = kept.slice(0, Math.floor(kept.length * 0.9));
  send('textDraft', { desc, editId, text: kept, ...(rich || kept !== text ? { wordsOnly: true } : {}) });
}
function onEditCompositionStart() {
  if (bridge.editing) bridge.editing.composing = true;
}
function onEditCompositionEnd() {
  if (!bridge.editing) return;
  bridge.editing.composing = false;
  if (bridge.editing.commitAfter) return void commitEdit();
  scheduleCheckpoint();
}
/** Space left between the text being edited and what covers the top of the frame, or the frame's edge. */
const EDIT_CLEAR = 8;
/** The box of the line the caret (or the moving end of the selection) is on, or null. */
function caretBox() {
  const s = getSelection();
  const node = s.focusNode;
  if (!node) return null;
  const at = document.createRange();
  at.setStart(node, s.focusOffset);
  const box = at.getClientRects()[0];
  if (box) return box;
  // A place between elements (the end of the whole text) or an empty line has no box of its own: the nearest
  // character or line break beside it does. The page's own markers (comments, empty text) are passed over.
  const shows = (n) => n.nodeType === 1 || (n.nodeType === 3 && n.length > 0);
  const after = [...node.childNodes].slice(s.focusOffset).find(shows);
  const forward = !!after;
  let near = after || [...node.childNodes].slice(0, s.focusOffset).reverse().find(shows) || node;
  for (let kids = [...near.childNodes].filter(shows); kids.length; kids = [...near.childNodes].filter(shows))
    near = kids[forward ? 0 : kids.length - 1];
  if (near.nodeType === 1) return near.getBoundingClientRect();
  const from = forward ? 0 : near.length - 1;
  at.setStart(near, from);
  at.setEnd(near, from + 1);
  const boxes = at.getClientRects();
  return boxes[forward ? 0 : boxes.length - 1] || near.parentElement.getBoundingClientRect();
}
/**
 * As an edit begins, all of its text shows below the site's sticky header and inside the frame (issue #1109), scrolled
 * no further than that takes. Text too tall for the space shows the caret's line there.
 */
function showEdited(el) {
  if (heldInFrame(el)) return;
  const min = coveredTop() + EDIT_CLEAR;
  const max = innerHeight - EDIT_CLEAR;
  let r = el.getBoundingClientRect();
  if (r.height <= max - min) {
    // Into view in whatever scrolls around it (a carousel, a box with its own scrollbar), which knows no header.
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    r = el.getBoundingClientRect();
  } else r = caretBox() || r;
  const by = r.top < min ? r.top - min : r.bottom > max ? Math.min(r.bottom - max, r.top - min) : 0;
  if (by) window.scrollBy({ top: by, behavior: 'instant' });
}
/** The browser keeps the caret in the frame as it moves, but knows nothing of a header over the top of it. */
function keepCaretClear() {
  if (!bridge.editing || heldInFrame(bridge.editing.el)) return;
  const top = coveredTop();
  const box = top && bridge.editing.el.contains(getSelection().focusNode) ? caretBox() : null;
  if (box && box.top < top + EDIT_CLEAR) window.scrollBy({ top: box.top - top - EDIT_CLEAR, behavior: 'instant' });
}
/** After the browser's own scroll to the caret, which for typing comes after the input event. */
function onEditInput() {
  if (bridge.editing?.rich) settleListStarts(bridge.editing.el);
  noteChanged();
  noteCaret();
  requestAnimationFrame(keepCaretClear);
}
/**
 * What an edit's text is, as a commit hands it over: plain text as its words with the spacing evened out (its lines
 * kept, for a `multiline` field: shared/typed-text), both as
 * commitEdit reads them and as typed (a change of case under a site's uppercase style is still a change to what is
 * saved), rich text as the copy of its structure (marks, lists and links, not the comments Svelte leaves); null when
 * that is too large to copy.
 */
export function editedForm(el, rich, multiline = false) {
  if (!rich) return [plainText(el), el.textContent].map((t) => typedText(t, multiline)).join('\u0000');
  const copy = richCopy(el);
  return copy ? JSON.stringify(copy) : null;
}
/**
 * Tell the editor whether the text being edited differs from what it began as, each time that changes (#3768): the
 * editor says "Unsaved change" only once something is typed, and again "Saved" when the typing is taken back. Read as a
 * commit reads it, so a stray space or a comment Svelte left is no change; with no copy of how it began to compare
 * (too large, or rebased onto saved text it no longer shows), any change to its markup is one.
 */
export function noteChanged() {
  if (!bridge.editing) return;
  const now = bridge.editing.base == null ? null : editedForm(bridge.editing.el, bridge.editing.rich, bridge.editing.multiline);
  const changed = now === null ? bridge.editing.el.innerHTML !== bridge.editing.original : now !== bridge.editing.base;
  if (changed === !!bridge.editing.changed) return;
  bridge.editing.changed = changed;
  send('textEditChanged', { desc: bridge.editing.desc, editId: bridge.editing.editId, changed });
}
/** Only keys that move the caret: another leaves the page where the author has scrolled it. */
const CARET_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);
function onEditKey(e) {
  e.stopPropagation();
  // Keys that compose a character (an IME, a dead key for an accent) belong to the composition.
  if (e.isComposing || e.keyCode === 229) return;
  matchStyleKey(e);
  // Each repeat of a held key too, once the browser has moved the caret.
  if (CARET_KEYS.has(e.key)) requestAnimationFrame(keepCaretClear);
  const mod = commandHeld(e);
  // Either modifier, for the keys that act only without one, and for Control+Enter, which finishes an edit everywhere.
  const held = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (mod && !e.altKey && !e.shiftKey && (k === 'b' || k === 'i' || k === 'u')) {
    e.preventDefault();
    if (bridge.editing.rich && k !== 'u') {
      document.execCommand(k === 'b' ? 'bold' : 'italic');
      rememberRange();
      updateToolbar();
    }
    return;
  }
  // Select All takes the words alone where the page shows something beside them (a payment link's price, #6481): the
  // browser's own would reach past them into what is not editable, and typing would then keep the old words, or take
  // the price with them.
  if (mod && !e.altKey && !e.shiftKey && (k === 'a' || e.keyCode === 65) && hasAside(bridge.editing.el)) {
    e.preventDefault();
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(wordsRange(bridge.editing.el));
    return;
  }
  if (mod && !e.altKey && !e.shiftKey && k === 'k') {
    e.preventDefault();
    if (bridge.editing.copyOnly) return;
    openLinkEditor();
    return;
  }
  // The formatting toolbar is the next stop after the text; Tab from there leaves the edit.
  if (e.key === 'Tab' && !e.shiftKey && !held && !e.altKey && bridge.toolbar) {
    e.preventDefault();
    focusToolbar();
    return;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    endEditByKey(cancelEdit);
  } else if (e.key === 'Enter' && !bridge.editing.rich) {
    // Shift+Enter starts a new line in a field that keeps its lines, as the browser types one. Otherwise, with Shift
    // too, Enter ends the edit: a one-line field is saved as one line, so no line break goes into it.
    if (e.shiftKey && bridge.editing.multiline && !held && !e.altKey) return;
    e.preventDefault();
    endEditByKey(commitEdit);
  } else if (e.key === 'Enter' && held) {
    e.preventDefault();
    endEditByKey(commitEdit);
  }
}
/**
 * End the edit with a key the author pressed in it (in its text or its toolbar), where the keyboard stays: the editor
 * takes it back for the selection (#1361). Said after the commit or cancel, so the editor has closed the edit by then.
 */
export function endEditByKey(end) {
  const { editId } = bridge.editing;
  end();
  if (!bridge.editing) send('editLeftByKey', { editId });
}
function onEditBlur(e) {
  // Moving into the link editor or the toolbar is still the same edit.
  const edit = bridge.editing;
  if (!edit || bridge.linkEditor || (bridge.toolbar && e.relatedTarget === bridge.toolbar.host)) return;
  // Text that cannot carry on through an update ends here, read as the page still lays it out.
  if (!carriable(edit)) return commitEdit();
  // Where the caret was, while the text still holds it: an element being re-rendered away is blurred before it goes.
  noteCaret();
  // Nor is a line of plain text over when the page re-renders it away, which Chromium blurs as it starts to remove it:
  // once the removal is done, the page's watch carries the edit on in the element shown in its place, or ends it
  // (carryEdit, #5297). Either may have happened first.
  const { el } = edit;
  queueMicrotask(() => {
    if (bridge.editing === edit && edit.el === el && el.isConnected) commitEdit();
  });
}

function endEdit() {
  closeLinkEditor(false);
  closeToolbar();
  const { el } = bridge.editing;
  // Listeners go first: the element stops taking typing below, which blurs it, and that blur must not commit the
  // edit a second time.
  listen(el, false);
  document.removeEventListener('selectionchange', noteCaret);
  clearTimeout(checkpointTimer);
  checkpointTimer = 0;
  el.removeAttribute('contenteditable');
  el.removeAttribute('spellcheck');
  for (const [p, value, priority] of bridge.editing.outline || [])
    if (value) el.style.setProperty(p, value, priority);
    else el.style.removeProperty(p);
  el.style.cursor = '';
  bridge.editing = null;
  // What is shown for the edited text is held for the selection from here, or let go (hidden-reveal.js).
  editOver();
  getSelection()?.removeAllRanges();
  // The edited element no longer takes typing, but keeps focus without a focus event.
  reportTextFocus();
}
/** The last edit handed to the editor, so text the editor did not keep can be put back. */
export const committed = new Map();
/** `detached`: an update re-rendered the element away while it was edited, so the page may now show other text. */
export function commitEdit(detached = false) {
  if (!bridge.editing) return;
  // Its element already gone (an update took it away, and nothing carried the edit on): handed back as such.
  if (!bridge.editing.el.isConnected) detached = true;
  const { el, desc, editId, rich, original, before } = bridge.editing;
  // Marked text whose element now shows another item is handed over as text the update took away, typed as the last
  // input left it: the editor checks it against the item it was typed over. The element is that other item's now, so
  // nothing is put back into it.
  const moved = markMoved(bridge.editing);
  if (moved) detached = true;
  const left = moved ? bridge.editing.typed && bridge.editing.typed.el : el;
  // A destination still being checked in the link field is not applied: the editor is told, as saving does.
  if (bridge.linkEditor && bridge.linkEditor.check) send('linkDropped', { desc, editId });
  // Nothing changed: end the edit without a commit, so no history entry or rebuild follows.
  if (!left || left.innerHTML === original) {
    endEdit();
    return send('textCancel', { desc, editId });
  }
  // Rich text goes back as a small copy of its structure (blocks, lists, breaks, marks, links) for the editor
  // to turn into its stored form; plain text as its words.
  const payload = rich
    ? { desc, editId, rich: richCopy(left) }
    : { desc, editId, text: typedText(moved ? bridge.editing.typed.text : plainText(el), bridge.editing.multiline) };
  if (detached) Object.assign(payload, { detached: true }, typeof before === 'string' ? { before } : {});
  // Too much to send: put the text back and say why, rather than lose the edit on the way. Anything less goes to the
  // editor, which holds it to its field's own limit and offers back text the field refuses (#1447).
  if ((rich && !payload.rich) || JSON.stringify(payload).length > MAX_COMMIT_CHARS) {
    // Measured before the saved text is put back. Rich text whose structure could not be copied is too intricate,
    // not too long: the editor says which.
    const length = (rich ? plainText(left) : payload.text).length;
    // What was typed since the last report is reported first, kept as its words for the author to copy.
    if (bridge.editing.keep) {
      clearTimeout(checkpointTimer);
      sendCheckpoint();
    }
    if (!moved) el.innerHTML = original;
    endEdit();
    return send('textCancel', { desc, editId, reason: 'too-large', length, ...(rich && !payload.rich ? { structure: true } : {}) });
  }
  // A row the page gave another item without writing over what was typed (that item's words are the same as the
  // ones it showed) still shows the typing: it shows the words the page last wrote there again.
  if (moved && el.innerHTML === left.innerHTML) el.innerHTML = original;
  endEdit();
  if (!moved) committed.set(editId, { el, original, left: el.innerHTML, bind: desc.bind });
  // Only the last few can still be answered: older ones are let go.
  while (committed.size > 8) committed.delete(committed.keys().next().value);
  send('textCommit', payload);
}
/** Text, element names, inline marks, list kinds and links of what an edit left, as plain data; null when too large. */
function richCopy(root) {
  let budget = RICH_COPY_NODES;
  const copy = (n, depth) => {
    // Only what goes in the copy counts: a page has a comment for every piece of text Svelte renders.
    if (n.nodeType !== 1 && n.nodeType !== 3) return null;
    if (budget-- <= 0 || depth > 16) throw new Error('too large');
    if (n.nodeType === 3) return n.nodeValue;
    const out = { tag: n.tagName.toLowerCase(), children: [] };
    const w = n.style && n.style.fontWeight;
    if (w) out.b = w === 'bold' || w === 'bolder' || Number(w) >= 600;
    const st = n.style && n.style.fontStyle;
    if (st) out.i = st === 'italic' || st === 'oblique';
    if (out.tag === 'ul' && n.classList.contains('so-rich--check')) out.check = true;
    const start = out.tag === 'ol' ? listStart(n) : undefined;
    if (start !== undefined) out.start = start;
    if (HEADING_ID_TAGS.has(out.tag) && n.id && HEADING_ID.test(n.id)) out.id = n.id;
    if (out.tag === 'a' && n.hasAttribute('href')) {
      out.href = n.getAttribute('href');
      if (out.href.length > 2100) throw new Error('too large');
      if (n.getAttribute('target') === '_blank') out.newTab = true;
      // A link that opens a library file rather than downloading it names the file's type.
      if (n.hasAttribute('type') && !n.hasAttribute('download')) {
        out.open = true;
        out.mime = n.getAttribute('type').slice(0, 100);
      }
      const rel = authoredRels(n);
      if (rel.length) out.rel = rel;
      if (n.hasAttribute(LINK_EVENT_ATTR)) out.event = n.getAttribute(LINK_EVENT_ATTR).slice(0, 200);
      // A link to a file of the site's downloads it, or opens it in the browser without the attribute (#6192).
      out.download = n.hasAttribute('download');
    }
    for (const c of n.childNodes) {
      const v = copy(c, depth + 1);
      if (v !== null) out.children.push(v);
    }
    return out;
  };
  try {
    return [...root.childNodes].map((c) => copy(c, 0)).filter((v) => v !== null);
  } catch {
    return null;
  }
}
function cancelEdit() {
  if (!bridge.editing) return;
  const { el, original, desc, editId } = bridge.editing;
  // Untouched text keeps its live nodes, which Svelte still owns; marked text the page gave another item is its now.
  if (el.innerHTML !== original && !markMoved(bridge.editing)) el.innerHTML = original;
  endEdit();
  send('textCancel', { desc, editId });
}
