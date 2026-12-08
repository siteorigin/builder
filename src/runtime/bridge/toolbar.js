// ---------------------------------------------------------------------------
// Formatting toolbar: visible link and list controls while rich text is edited
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { scheduleRects } from './rects.js';
import { commitEdit, endEditByKey, noteChanged } from './inline-text.js';
import { coveredTop, screenFixed } from './header.js';
import { CHROME_CSS, CHROME_EDGE, CHROME_GAP, editorHost, glyph, keyName, placeChrome } from './chrome.js';
import { closeLinkEditor, coveredText, linkAt, openLinkEditor } from './link-editor.js';
import { addItem, caretAt, markLists, moveItem, offsetIn, removeItem, toggleList } from './lists.js';

/**
 * The toolbar's groups, in the Inspector's order (RichTextField GROUPS): marks, the link, subheadings and quotes, the
 * kinds of list, then the list item commands, which show only while the caret is in a list.
 */
const TOOLBAR_GROUPS = [
  [
    { cmd: 'bold', label: 'Bold', key: 'B' },
    { cmd: 'italic', label: 'Italic', key: 'I' }
  ],
  [{ cmd: 'link', label: 'Link', key: 'K' }],
  [
    { cmd: 'h3', label: 'Heading 3' },
    { cmd: 'h4', label: 'Heading 4' },
    { cmd: 'blockquote', label: 'Quote' }
  ],
  [
    { cmd: 'ul', label: 'Bulleted list' },
    { cmd: 'ol', label: 'Numbered list' }
  ],
  [
    { cmd: 'add', label: 'Add item' },
    { cmd: 'remove', label: 'Remove item' },
    { cmd: 'up', label: 'Move item up' },
    { cmd: 'down', label: 'Move item down' }
  ]
];
const ITEM_COMMANDS = new Set(['add', 'remove', 'up', 'down']);
const BLOCK_COMMANDS = new Set(['h3', 'h4', 'blockquote']);
/** The page's block elements as the editor reads them back (blocksFromDom): the innermost one a word is in wins. */
const TEXT_BLOCKS = { H1: 'h3', H2: 'h3', H3: 'h3', H4: 'h4', H5: 'h4', H6: 'h4', BLOCKQUOTE: 'blockquote' };
/** Elements that can hold paragraphs, subheadings and quotes. */
const FLOW_ROOT = /^(DIV|SECTION|ARTICLE|ASIDE|MAIN|HEADER|FOOTER|NAV|TD|TH|DD|FIGCAPTION)$/;
/** Elements the browser's block commands treat as a paragraph of their own. */
const PARAGRAPH = /^(P|DIV|LI|H[1-6]|BLOCKQUOTE|PRE)$/;

/** Shown while rich text is edited: marks, link and list commands, reached with a press or with Tab from the text. */
export function openToolbar() {
  closeToolbar();
  const host = editorHost();
  host.style.cssText = 'position: fixed; z-index: 2147483646; left: 0; top: 0;';
  const root = host.attachShadow({ mode: 'open' });
  let first = true;
  // Subheadings and quotes are blocks of their own: only text whose element holds blocks (RichText's <div>) can take
  // them, never text whose own element is a list, a paragraph or a line.
  const blocks = FLOW_ROOT.test(bridge.editing.el.tagName) && getComputedStyle(bridge.editing.el).display !== 'inline';
  const groups = TOOLBAR_GROUPS.filter((g) => blocks || !BLOCK_COMMANDS.has(g[0].cmd));
  root.innerHTML = `<style>${CHROME_CSS}</style><div class="wrap"><div class="bar row" role="toolbar" aria-label="Text formatting">${groups
    .map(
      (g, gi) =>
        `${gi ? `<i aria-hidden="true"${ITEM_COMMANDS.has(g[0].cmd) ? ' data-items' : ''}></i>` : ''}${g
          .map((b) => {
            const html = `<button type="button" data-cmd="${b.cmd}" aria-label="${b.label}" title="${b.key ? `${b.label} (${keyName(b.key)})` : b.label}" tabindex="${first ? 0 : -1}">${glyph(b.cmd)}</button>`;
            first = false;
            return html;
          })
          .join('')}`
    )
    .join('')}</div><div class="tip" aria-hidden="true" hidden></div><span class="sr" role="status"></span></div>`;
  const buttons = [...root.querySelectorAll('button')];
  // Keyboard focus shows what the button does (and why it is unavailable), as hovering does.
  root.addEventListener('focusin', (e) => {
    const b = e.target.closest && e.target.closest('button');
    if (b && b.matches(':focus-visible')) showTip(b, b.title);
  });
  root.addEventListener('focusout', () => hideTip());
  root.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('button');
    if (b && bridge.toolbar && bridge.toolbar.root === root) runToolbarCommand(b.dataset.cmd);
  });
  root.addEventListener('keydown', onToolbarKey);
  root.addEventListener('focusout', (e) => {
    if (!bridge.editing || !bridge.toolbar || bridge.toolbar.root !== root) return;
    const to = e.relatedTarget;
    // Within the toolbar, back to the text, or into the link field: still the same edit.
    if (to && (root.contains(to) || to === bridge.editing.el || (bridge.linkEditor && to === bridge.linkEditor.host))) return;
    commitEdit();
  });
  bridge.toolbar = {
    host,
    root,
    buttons,
    items: root.querySelector('[data-items]'),
    tip: root.querySelector('.tip'),
    status: root.querySelector('[role="status"]'),
    tipTimer: 0,
    range: null,
    backward: false
  };
  document.documentElement.appendChild(host);
  addEventListener('scroll', placeChrome, { capture: true, passive: true });
  addEventListener('resize', placeChrome);
  bridge.editing.el.addEventListener('input', onToolbarInput);
  rememberRange();
  updateToolbar();
}
export function closeToolbar() {
  if (!bridge.toolbar) return;
  const { host } = bridge.toolbar;
  bridge.toolbar = null;
  removeEventListener('scroll', placeChrome, { capture: true });
  removeEventListener('resize', placeChrome);
  if (bridge.editing) bridge.editing.el.removeEventListener('input', onToolbarInput);
  host.remove();
}
function onToolbarInput() {
  rememberRange();
  updateToolbar();
}
/** The author's selection in the text, kept while the toolbar or the link field has focus. */
export function rememberRange() {
  if (!bridge.toolbar || !bridge.editing) return;
  const s = getSelection();
  if (!s.rangeCount) return;
  const r = s.getRangeAt(0);
  if (!bridge.editing.el.contains(r.startContainer) || !bridge.editing.el.contains(r.endContainer)) return;
  bridge.toolbar.range = r.cloneRange();
  bridge.toolbar.backward = !r.collapsed && s.anchorNode === r.endContainer && s.anchorOffset === r.endOffset;
}
/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installToolbar() {
  document.addEventListener('selectionchange', () => {
    if (!bridge.toolbar || !bridge.editing || bridge.linkEditor) return;
    rememberRange();
    updateToolbar();
  });
}
export const elementOf = (n) => (n && n.nodeType === 1 ? n : n ? n.parentElement : null);
/** The list item the selection starts in, inside the text being edited. */
export function currentItem() {
  const r = bridge.toolbar && bridge.toolbar.range;
  const at = r && elementOf(r.startContainer);
  const li = at && at.closest('li');
  return li && bridge.editing && bridge.editing.el.contains(li) ? li : null;
}
export const siblingItem = (li, dir) => {
  const n = dir < 0 ? li.previousElementSibling : li.nextElementSibling;
  return n && n.tagName === 'LI' ? n : null;
};
/**
 * Whether a mark (`strong, b` or `em, i`) is on: on every word the selection covers, or, at a caret, where it is (or
 * what the browser will type next, which ⌘B with nothing selected changes).
 */
function markOn(r, sel, command) {
  if (!r) return false;
  const on = (n) => {
    const m = elementOf(n) && elementOf(n).closest(sel);
    return !!m && bridge.editing.el.contains(m);
  };
  if (r.collapsed) {
    const live = bridge.editing.el.contains(getSelection().focusNode);
    return live ? document.queryCommandState(command) : on(r.startContainer);
  }
  let any = false;
  const walker = document.createTreeWalker(bridge.editing.el, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    if (!coveredText(r, t).trim()) continue;
    if (!on(t)) return false;
    any = true;
  }
  return any;
}
/**
 * Each block the selection covers (at a caret, the one it is in), as the editor reads it back: its kind ('h3', 'h4',
 * 'blockquote', 'p', or 'li' for words in a list), the element that makes it a subheading or quote (if any), and a
 * text node in it.
 */
function coveredBlocks(r) {
  const el = bridge.editing.el;
  const blockOf = (n) => {
    let holder = null;
    let block = null;
    for (let at = elementOf(n); at && at !== el && el.contains(at); at = at.parentElement) {
      if (at.tagName === 'LI' || at.tagName === 'UL' || at.tagName === 'OL') return { kind: 'li', holder: null, block: at, node: n };
      if (!holder && Object.hasOwn(TEXT_BLOCKS, at.tagName)) holder = at;
      if (!block && PARAGRAPH.test(at.tagName)) block = at;
    }
    return { kind: holder ? TEXT_BLOCKS[holder.tagName] : 'p', holder, block: block || n, node: n };
  };
  if (!r) return [];
  if (r.collapsed) {
    // A caret between the text's own children (at its end, as Edit text puts it) is in the block beside it, past the
    // page's own comments and spacing there.
    let n = r.startContainer;
    if (n.nodeType === 1 && n.childNodes.length) {
      const kids = n.childNodes;
      const shows = (c) => c.nodeType === 1 || (c.nodeType === 3 && c.nodeValue.trim());
      let near = null;
      for (let i = r.startOffset - 1; i >= 0 && !near; i--) if (shows(kids[i])) near = kids[i];
      for (let i = r.startOffset; i < kids.length && !near; i++) if (shows(kids[i])) near = kids[i];
      n = near || n;
    }
    return [blockOf(n)];
  }
  const out = [];
  const seen = new Set();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    if (!coveredText(r, t).trim()) continue;
    const b = blockOf(t);
    if (seen.has(b.block)) continue;
    seen.add(b.block);
    out.push(b);
  }
  // An empty list item inside the selection is a list it covers, though it has no words.
  for (const li of el.querySelectorAll('li'))
    if (!li.textContent.trim() && r.intersectsNode(li)) out.push({ kind: 'li', holder: null, block: li, node: li });
  return out.length ? out : [blockOf(r.startContainer)];
}
/** A subheading or quote button's state: pressed when every block the selection covers is one; unavailable in a list. */
function blockButton(kinds, cmd, label) {
  const inList = kinds.includes('li');
  return {
    pressed: !inList && kinds.length > 0 && kinds.every((k) => k === cmd),
    disabled: inList,
    title: inList ? `${label}: take the words out of the list first` : label
  };
}
function toolbarState() {
  const r = bridge.toolbar.range;
  const kinds = coveredBlocks(r).map((b) => b.kind);
  const inLink = !!r && !!linkAt(r);
  const li = currentItem();
  const list = li && li.parentElement;
  // Text whose own element is the list (an older code component's) is always that list.
  const rootList = bridge.editing.el.tagName === 'UL' || bridge.editing.el.tagName === 'OL';
  const first = !!li && !siblingItem(li, -1);
  const last = !!li && !siblingItem(li, 1);
  return {
    bold: { pressed: markOn(r, 'strong, b', 'bold') },
    italic: { pressed: markOn(r, 'em, i', 'italic') },
    // In a link, the button edits it and wears the chosen face; with nothing selected there is nothing to link.
    link: {
      disabled: !inLink && (!r || r.collapsed),
      on: inLink,
      label: inLink ? 'Edit link' : 'Link',
      title: inLink
        ? `Edit link (${keyName('K')})`
        : !r || r.collapsed
          ? `Select words to add a link (${keyName('K')})`
          : `Link (${keyName('K')})`
    },
    h3: blockButton(kinds, 'h3', 'Heading 3'),
    h4: blockButton(kinds, 'h4', 'Heading 4'),
    blockquote: blockButton(kinds, 'blockquote', 'Quote'),
    // A check list shows check marks, not bullets: Bulleted list turns it into one.
    ul: { disabled: rootList, pressed: !!list && list.tagName === 'UL' && !list.classList.contains('so-rich--check') },
    ol: { disabled: rootList, pressed: !!list && list.tagName === 'OL' },
    add: { hidden: !li },
    remove: { hidden: !li },
    up: { hidden: !li, disabled: first, title: first ? 'Move item up: it is the first item' : 'Move item up' },
    down: { hidden: !li, disabled: last, title: last ? 'Move item down: it is the last item' : 'Move item down' }
  };
}
export function updateToolbar() {
  if (!bridge.toolbar || !bridge.editing) return;
  const state = toolbarState();
  for (const b of bridge.toolbar.buttons) {
    const st = state[b.dataset.cmd];
    if (st.label) b.setAttribute('aria-label', st.label);
    if (st.title) b.title = st.title;
    if (st.pressed !== undefined) b.setAttribute('aria-pressed', String(st.pressed));
    b.classList.toggle('on', !!st.on);
    b.hidden = !!st.hidden;
    if (st.disabled) b.setAttribute('aria-disabled', 'true');
    else b.removeAttribute('aria-disabled');
  }
  if (bridge.toolbar.items) bridge.toolbar.items.hidden = !currentItem();
  const focused = bridge.toolbar.root.activeElement;
  if (focused && !bridge.toolbar.tip.hidden && focused.matches(':focus-visible')) showTip(focused, focused.title);
  // The one Tab stop moves to the list's kind when the button that held it is no longer shown.
  const stop = bridge.toolbar.buttons.find((x) => x.tabIndex === 0);
  if (!stop || stop.hidden) {
    const to =
      bridge.toolbar.buttons.find((x) => (x.dataset.cmd === 'ul' || x.dataset.cmd === 'ol') && x.getAttribute('aria-pressed') === 'true') ||
      bridge.toolbar.buttons[0];
    for (const x of bridge.toolbar.buttons) x.tabIndex = x === to ? 0 : -1;
  }
  placeChrome();
}
/** Where the caret, or the selection's end, is on screen, inside the text being edited; null when it has no box. */
export function caretRect() {
  if (!bridge.editing) return null;
  const s = getSelection();
  if (!s.rangeCount || !bridge.editing.el.contains(s.getRangeAt(0).startContainer)) return null;
  const range = s.getRangeAt(0);
  const rects = range.getClientRects();
  const r = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
  // A caret at a line's end, or in an empty line, can have no box at all.
  return r && (r.width || r.height) ? r : null;
}
/**
 * Bring the words being edited into sight, clear of the site's header, with room under them for controls `h` screen
 * pixels tall, before the controls take the keyboard: the whole text when it fits, else the caret's line.
 */
export function revealEdit(h, range) {
  if (!bridge.editing || screenFixed(bridge.editing.el)) return;
  const k = 1 / bridge.chromeScale;
  const roof = coveredTop() + 16 * k;
  const floor = document.documentElement.clientHeight - CHROME_EDGE * k;
  const need = (h || 30) * k + CHROME_GAP * k;
  const el = bridge.editing.el.getBoundingClientRect();
  const words = range && range.getClientRects();
  const target = words && words.length ? words[words.length - 1] : caretRect();
  const at = el.height + need <= floor - roof ? el : target || el;
  if (at.top < roof) window.scrollBy({ top: at.top - roof, behavior: 'instant' });
  else if (at.bottom + need > floor) window.scrollBy({ top: Math.min(at.bottom + need - floor, at.top - roof), behavior: 'instant' });
}
/** The tip under a button of the toolbar or the link field (over it, at the frame's foot). */
export function showTip(button, text) {
  const tip = button.getRootNode().querySelector('.tip');
  if (!tip || !text) return;
  if (bridge.toolbar) clearTimeout(bridge.toolbar.tipTimer);
  tip.textContent = text;
  tip.hidden = false;
  const wrap = tip.parentElement;
  const offset = (el) => {
    let x = 0;
    let y = 0;
    for (let n = el; n && n !== wrap; n = n.offsetParent) {
      x += n.offsetLeft;
      y += n.offsetTop;
    }
    return { x, y };
  };
  const at = offset(button);
  tip.style.left = `${Math.max(0, Math.min(at.x, wrap.offsetWidth - tip.offsetWidth))}px`;
  // Clear of everything the controls show: under the whole link field (its refusal and pages included), else above it.
  const whole = !!wrap.querySelector('form');
  tip.style.top = `${(whole ? wrap.offsetHeight : at.y + button.offsetHeight) + 6}px`;
  if (tip.getBoundingClientRect().bottom > document.documentElement.clientHeight)
    tip.style.top = `${(whole ? 0 : at.y) - tip.offsetHeight - 6}px`;
}
export function hideTip(root) {
  if (bridge.toolbar) clearTimeout(bridge.toolbar.tipTimer);
  const tip = (root || (bridge.toolbar && bridge.toolbar.root))?.querySelector('.tip');
  if (tip) tip.hidden = true;
}
/** Say briefly why a command did nothing (⌘K with no words selected): under its button, and to a screen reader. */
export function say(message, cmd) {
  if (!bridge.toolbar) return;
  const b = bridge.toolbar.buttons.find((x) => x.dataset.cmd === cmd);
  if (b && !b.hidden) showTip(b, message);
  bridge.toolbar.status.textContent = '';
  setTimeout(() => bridge.toolbar && (bridge.toolbar.status.textContent = message), 50);
  bridge.toolbar.tipTimer = setTimeout(hideTip, 2500);
}
export function focusToolbar() {
  if (!bridge.toolbar) return;
  revealEdit(bridge.toolbar.host.getBoundingClientRect().height * bridge.chromeScale);
  rememberRange();
  updateToolbar();
  const b = bridge.toolbar.buttons.find((x) => x.tabIndex === 0 && !x.hidden) || bridge.toolbar.buttons[0];
  b.focus();
}
/** Focus back in the text, with the selection it had. */
function restoreText() {
  if (!bridge.editing) return;
  const range = bridge.toolbar && bridge.toolbar.range;
  if (bridge.editing.el !== document.activeElement) bridge.editing.el.focus();
  if (!range || !bridge.editing.el.contains(range.startContainer)) return;
  const s = getSelection();
  if (bridge.toolbar.backward) s.setBaseAndExtent(range.endContainer, range.endOffset, range.startContainer, range.startOffset);
  else {
    s.removeAllRanges();
    s.addRange(range);
  }
}
/** One Tab stop: the arrow keys, Home and End move between the buttons shown; Escape and Shift+Tab go back to the text. */
function onToolbarKey(e) {
  e.stopPropagation();
  if (e.isComposing || e.keyCode === 229 || !bridge.toolbar) return;
  const list = bridge.toolbar.buttons.filter((b) => !b.hidden);
  const from = list.indexOf(bridge.toolbar.root.activeElement);
  const to =
    e.key === 'ArrowRight' ? from + 1 : e.key === 'ArrowLeft' ? from - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : null;
  if (to !== null) {
    e.preventDefault();
    const next = list[(to + list.length) % list.length];
    for (const b of bridge.toolbar.buttons) b.tabIndex = b === next ? 0 : -1;
    next.focus();
  } else if (e.key === 'Escape' || (e.key === 'Tab' && e.shiftKey)) {
    e.preventDefault();
    restoreText();
  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    endEditByKey(commitEdit);
  }
}
const BLOCK_CHILD = /^(P|DIV|H[1-6]|BLOCKQUOTE|UL|OL|PRE|FIGURE|TABLE)$/;
/**
 * The block the selection is in, its lines included, becomes a subheading or quote of `cmd`, or a paragraph again (`on`),
 * with the browser's own command: one Undo step. A quote around paragraphs is one formatBlock leaves in place, changing
 * only the paragraph inside: Outdent takes it off instead. Quotes inside quotes are taken off one by one, until the
 * words are no longer quoted.
 */
function formatBlockHere(cmd, on) {
  const el = bridge.editing.el;
  for (let i = 0; i < 8; i++) {
    const s = getSelection();
    const b = s.rangeCount ? coveredBlocks(s.getRangeAt(0))[0] : null;
    if (!b || b.kind === 'li' || (on ? b.kind !== cmd : b.kind === cmd)) return;
    // The whole block: from a caret the browser would change only its line, a line break ending the rest. Not one that
    // holds blocks of its own (a list in a quote), which the command would reach too.
    if (b.block.nodeType === 1 && ![...b.block.querySelectorAll('*')].some((c) => BLOCK_CHILD.test(c.tagName) || c.tagName === 'LI')) {
      const whole = document.createRange();
      whole.selectNodeContents(b.block);
      s.removeAllRanges();
      s.addRange(whole);
    }
    const before = el.innerHTML;
    const h = b.holder;
    if (on && h && h.tagName === 'BLOCKQUOTE' && [...h.children].some((c) => BLOCK_CHILD.test(c.tagName))) document.execCommand('outdent');
    else document.execCommand('formatBlock', false, on ? 'p' : cmd);
    if (!on || cmd !== 'blockquote' || el.innerHTML === before) return;
  }
}
/** A point `n` characters into `el` (a line break counting as one), on the side of a boundary `after` says. */
function pointAt(el, n, after) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (x) => (x.nodeType === 3 || x.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP)
  });
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    if (t.nodeType === 1) {
      if (n === 0) return [t.parentNode, [...t.parentNode.childNodes].indexOf(t)];
      n--;
    } else if (after ? n < t.nodeValue.length : n <= t.nodeValue.length) return [t, n];
    else n -= t.nodeValue.length;
  }
  return [el, el.childNodes.length];
}
/**
 * The blocks the selection covers become subheadings or quotes of `cmd`, or paragraphs again when they already are (`on`).
 * The browser's command joins several blocks into one (lines of one heading), so each block is changed on its own: one
 * Undo step for each block that changes. The selection is then put back on the same words.
 */
function toggleBlock(cmd, on) {
  const el = bridge.editing.el;
  const r = bridge.toolbar.range;
  if (!r) return;
  // Where the selection's ends are, in characters, and on which side of a boundary between two blocks' words.
  const ends = [
    [r.startContainer, r.startOffset],
    [r.endContainer, r.endOffset]
  ].map(([node, offset], i) => ({
    n: offsetIn(el, node, offset),
    // A caret keeps to the words before it; a selection's start between two blocks is in the block after.
    after: offset === 0 || (node.nodeType !== 3 && i === 0 && !r.collapsed)
  }));
  const backward = bridge.toolbar.backward;
  if (r.collapsed) formatBlockHere(cmd, on);
  else {
    // A point one character into each block's first covered words: the blocks change, their words don't.
    for (const at of coveredBlocks(r).map((b) => (b.kind === 'li' || b.node.nodeType !== 3 ? null : offsetIn(el, b.node, 1)))) {
      if (at === null) continue;
      caretAt(el, at);
      formatBlockHere(cmd, on);
    }
  }
  const [a, b] = ends.map((e) => pointAt(el, e.n, e.after));
  const s = getSelection();
  if (backward) s.setBaseAndExtent(b[0], b[1], a[0], a[1]);
  else s.setBaseAndExtent(a[0], a[1], b[0], b[1]);
}
/** Each command is one step of the text's own Undo while editing; the whole edit is one step once it is done. */
function runToolbarCommand(cmd) {
  if (!bridge.editing || !bridge.toolbar) return;
  const b = bridge.toolbar.buttons.find((x) => x.dataset.cmd === cmd);
  if (!b || b.hidden || b.getAttribute('aria-disabled') === 'true') return;
  for (const x of bridge.toolbar.buttons) x.tabIndex = x === b ? 0 : -1;
  if (bridge.linkEditor) {
    const open = cmd === 'link';
    closeLinkEditor(true);
    if (open) return;
  }
  restoreText();
  if (cmd === 'link') return openLinkEditor();
  if (cmd === 'bold' || cmd === 'italic') document.execCommand(cmd);
  else if (BLOCK_COMMANDS.has(cmd)) toggleBlock(cmd, b.getAttribute('aria-pressed') === 'true');
  else if (cmd === 'ul' || cmd === 'ol') toggleList(cmd);
  else {
    const li = currentItem();
    if (!li) return;
    if (cmd === 'add') addItem(li);
    else if (cmd === 'remove') removeItem(li);
    else moveItem(li, cmd === 'up' ? -1 : 1);
  }
  markLists();
  // The class a list is given here comes after the browser's input.
  noteChanged();
  rememberRange();
  updateToolbar();
  scheduleRects();
}
