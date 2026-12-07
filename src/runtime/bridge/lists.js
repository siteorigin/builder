// ---------------------------------------------------------------------------
// Lists in text being edited: the classes the site draws them by, and their items added, removed and moved
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { currentItem, elementOf, siblingItem } from './toolbar.js';

const NEW_ITEM = 'New item';
/**
 * Lists the browser's commands make have no class, and the site draws list markers from the class (its reset
 * takes the browser's own away): give each the class its kind has, so it shows as a list while it is edited.
 */
export function markLists() {
  if (!bridge.editing) return;
  for (const list of bridge.editing.el.querySelectorAll('ul, ol')) {
    if (/\bso-rich--/.test(list.className)) continue;
    list.classList.add(list.tagName === 'OL' ? 'so-rich--number' : 'so-rich--bullet');
  }
}
/**
 * The browser's own list commands, which are one Undo step each. With the selection inside one list of the other
 * kind, the whole list changes kind, as in a word processor, and the selection stays on the same words. A check
 * list becomes a bulleted one the same way.
 */
export function toggleList(cmd) {
  const tag = cmd === 'ol' ? 'OL' : 'UL';
  const command = cmd === 'ol' ? 'insertOrderedList' : 'insertUnorderedList';
  const r = bridge.toolbar.range;
  const li = currentItem();
  const list = li && li.parentElement;
  const endLi = r && elementOf(r.endContainer) && elementOf(r.endContainer).closest('li');
  const check = !!list && list.tagName === 'UL' && list.classList.contains('so-rich--check');
  if (!li || (list.tagName === tag && !(check && cmd === 'ul')) || !endLi || endLi.parentElement !== list)
    return document.execCommand(command);
  const items = [...list.children].filter((c) => c.tagName === 'LI');
  const point = (node, offset) => {
    const at = elementOf(node).closest('li');
    return { i: items.indexOf(at), n: offsetIn(at, node, offset) };
  };
  const from = point(r.startContainer, r.startOffset);
  const to = point(r.endContainer, r.endOffset);
  const backward = bridge.toolbar.backward;
  const s = getSelection();
  let first;
  if (check && cmd === 'ul') {
    // No command turns a check list into a bulleted one, and replacing only the list joins it to the block after
    // it: the whole text is put back with that one list changed, still one Undo step.
    const at = [...bridge.editing.el.querySelectorAll('ul, ol')].indexOf(list);
    const copy = bridge.editing.el.cloneNode(true);
    const twin = copy.querySelectorAll('ul, ol')[at];
    twin.classList.remove('so-rich--check');
    twin.classList.add('so-rich--bullet');
    const all = document.createRange();
    all.selectNodeContents(bridge.editing.el);
    s.removeAllRanges();
    s.addRange(all);
    document.execCommand('insertHTML', false, copy.innerHTML);
    const now = bridge.editing.el.querySelectorAll('ul, ol')[at];
    first = now && [...now.children].find((c) => c.tagName === 'LI');
  } else {
    const whole = document.createRange();
    whole.setStart(items[0], 0);
    whole.setEnd(items[items.length - 1], items[items.length - 1].childNodes.length);
    s.removeAllRanges();
    s.addRange(whole);
    document.execCommand(command);
    // The changed items are selected; a list of the new kind next to them may have joined them, so they are
    // found from where the selection starts, not from the start of their list.
    first = s.rangeCount ? elementOf(s.getRangeAt(0).startContainer).closest('li') : null;
  }
  if (!first || !bridge.editing.el.contains(first)) return;
  const next = [...first.parentElement.children].filter((c) => c.tagName === 'LI');
  const base = next.indexOf(first);
  const a = next[base + from.i];
  const b = next[base + to.i];
  if (!a || !b) return;
  caretAt(a, from.n);
  const start = s.getRangeAt(0);
  caretAt(b, to.n);
  const end = s.getRangeAt(0);
  // The selection keeps its direction, so Shift and an arrow key go on moving the same end.
  if (backward) s.setBaseAndExtent(end.startContainer, end.startOffset, start.startContainer, start.startOffset);
  else s.setBaseAndExtent(start.startContainer, start.startOffset, end.startContainer, end.startOffset);
}
/** Characters from the start of `el` to a point inside it. */
export function offsetIn(el, node, offset) {
  const r = document.createRange();
  r.selectNodeContents(el);
  r.setEnd(node, offset);
  // A line break counts as a character, so a caret just after one is told from a caret just before it.
  const part = r.cloneContents();
  return part.textContent.length + part.querySelectorAll('br').length;
}
/** A caret `n` characters into `el` (a line break counting as one, as offsetIn counts them), or at its end. */
export function caretAt(el, n) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (x) => (x.nodeType === 3 || x.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP)
  });
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(false);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    if (t.nodeType === 1) {
      if (n === 0) {
        r.setStartBefore(t);
        r.collapse(true);
        break;
      }
      n--;
      continue;
    }
    if (n <= t.nodeValue.length) {
      r.setStart(t, n);
      r.collapse(true);
      break;
    }
    n -= t.nodeValue.length;
  }
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}
function selectRange(start, end) {
  const r = document.createRange();
  r.setStartBefore(start);
  r.setEndAfter(end);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}
const itemIndex = (li) => [...li.parentElement.children].indexOf(li);
/** Items are replaced as items, inside their list, so the list itself (and its kind) stays as it is. */
function replaceItems(first, last, html) {
  selectRange(first, last);
  document.execCommand('insertHTML', false, html);
}
export function addItem(li) {
  const list = li.parentElement;
  const at = itemIndex(li) + 1;
  replaceItems(li, li, `${li.outerHTML}<li>${NEW_ITEM}</li>`);
  const added = list.children[at];
  if (!added) return;
  // The new item's words are selected, so typing replaces them.
  const r = document.createRange();
  r.selectNodeContents(added);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}
export function removeItem(li) {
  const list = li.parentElement;
  const prev = siblingItem(li, -1);
  const next = siblingItem(li, 1);
  if (!prev && !next) {
    // The only item: its words go and the caret stays in it, ready for new ones. An item left empty is dropped
    // when the edit is saved.
    const r = document.createRange();
    r.selectNodeContents(li);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
    if (!r.collapsed) document.execCommand('delete');
    // A selection set again closes the browser's typing step, so typing after this is an Undo step of its own.
    const caret = s.rangeCount ? s.getRangeAt(0).cloneRange() : null;
    if (caret) {
      s.removeAllRanges();
      s.addRange(caret);
    }
    return;
  }
  const keep = prev ? itemIndex(prev) : itemIndex(li);
  selectRange(li, li);
  document.execCommand('delete');
  const target = list.children[keep];
  if (target) caretAt(target, prev ? Infinity : 0);
}
export function moveItem(li, dir) {
  const other = siblingItem(li, dir);
  if (!other) return;
  const list = li.parentElement;
  const r = bridge.toolbar.range;
  const caret = r && li.contains(r.startContainer) ? offsetIn(li, r.startContainer, r.startOffset) : 0;
  const to = itemIndex(other);
  if (dir < 0) replaceItems(other, li, li.outerHTML + other.outerHTML);
  else replaceItems(li, other, other.outerHTML + li.outerHTML);
  const moved = list.children[to];
  if (moved) caretAt(moved, caret);
}
