// ---------------------------------------------------------------------------
// The link field: a link added to, changed in or removed from text being edited
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { keepTyped, send } from './dom.js';
import { commitEdit, endEditByKey, noteChanged, scheduleCheckpoint } from './inline-text.js';
import { CHROME_CSS, editorHost, glyph, placeChrome } from './chrome.js';
import { elementOf, hideTip, rememberRange, revealEdit, say, showTip, updateToolbar } from './toolbar.js';
import { authoredRels, LINK_EVENT_ATTR } from './paste.js';

/** Counts the link field's checks, so only the answer to the latest one is acted on. */
let linkChecks = 0;
/**
 * The anchors that make up one link: words with different marks are saved as one link each, shown as neighbouring
 * anchors to the same place, touching. Changing or removing the link takes all of them.
 */
function linkRun(anchor) {
  // Which marks an anchor's words carry: one link over words with the same marks is a single anchor, so two
  // neighbouring anchors with the same marks are two links.
  const marks = (a) => {
    const kinds = new Set();
    const walker = document.createTreeWalker(a, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.nodeValue.trim()) continue;
      const inside = (sel) => {
        const m = t.parentElement.closest(sel);
        return !!m && a.contains(m);
      };
      kinds.add(`${inside('strong, b') ? 'S' : ''}${inside('em, i') ? 'E' : ''}${inside('code') ? 'C' : ''}`);
    }
    return [...kinds].sort().join();
  };
  const same = (n, beside) =>
    n &&
    n.nodeType === 1 &&
    n.tagName === 'A' &&
    n.getAttribute('href') === anchor.getAttribute('href') &&
    n.getAttribute('target') === anchor.getAttribute('target') &&
    n.getAttribute('type') === anchor.getAttribute('type') &&
    authoredRels(n).join() === authoredRels(anchor).join() &&
    n.getAttribute(LINK_EVENT_ATTR) === anchor.getAttribute(LINK_EVENT_ATTR) &&
    n.hasAttribute('download') === anchor.hasAttribute('download') &&
    marks(n) !== marks(beside);
  const next = (n, dir) => {
    let m = dir < 0 ? n.previousSibling : n.nextSibling;
    // The page's own markers (comments) sit between the parts of one link; a space outside them parts two links.
    while (m && (m.nodeType === 8 || (m.nodeType === 3 && !m.nodeValue))) m = dir < 0 ? m.previousSibling : m.nextSibling;
    return same(m, n) ? m : null;
  };
  let first = anchor;
  let last = anchor;
  for (let m = next(first, -1); m; m = next(first, -1)) first = m;
  for (let m = next(last, 1); m; m = next(last, 1)) last = m;
  return [first, last];
}
/**
 * The link a range is in: the anchor round it, or, for words of one link with different marks (saved as neighbouring
 * anchors), the first of those anchors when the range's words are all in that one link.
 */
export function linkAt(range) {
  const at = elementOf(range.commonAncestorContainer);
  const a = at && at.closest('a');
  if (a && bridge.editing.el.contains(a)) return a;
  if (range.collapsed) return null;
  const { links, plain } = rangeLinks(range);
  if (plain || !links.length) return null;
  const [first] = linkRun(links[0]);
  return links.every((l) => linkRun(l)[0] === first) ? links[0] : null;
}
/**
 * The words being linked, marked while the link field has the keyboard (the page's own selection is not drawn then),
 * in the editor's selection tint. Drawn with the page's highlight registry, so the text itself is untouched.
 */
const LINK_WORDS = 'so-link-words';
function markLinkWords(range) {
  if (typeof Highlight !== 'function' || !window.CSS || !CSS.highlights) return;
  if (!document.getElementById('so-link-words-style')) {
    const style = document.createElement('style');
    style.id = 'so-link-words-style';
    // Opaque and with its own ink, so the words read the same on any page, light or dark (the selection blue, pale).
    style.textContent = `::highlight(${LINK_WORDS}) { background-color: #cfe0f5; color: #0f2a4f; }`;
    document.head.appendChild(style);
  }
  CSS.highlights.set(LINK_WORDS, new Highlight(range));
}
function unmarkLinkWords() {
  if (window.CSS && CSS.highlights) CSS.highlights.delete(LINK_WORDS);
}
/** The site's pages the link field suggests for what is typed: none once it reads as an address of another kind. */
function pagesFor(typed) {
  const q = typed.trim().toLowerCase();
  if (/[@:]|^www\.|^\+?[\d(]/.test(q)) return [];
  // A page's address typed in full needs no suggesting.
  if (q && bridge.sitePages.some((p) => p.route === typed.trim())) return [];
  const found = bridge.sitePages.filter((p) => {
    if (!q) return true;
    const title = p.title.toLowerCase();
    const route = p.route.toLowerCase();
    // A page's name typed with more words ("about us" for About) still finds it.
    return title.includes(q) || route.includes(q) || (title.length > 2 && q.includes(title));
  });
  // Pages, then collection indexes, each with what is typed in full first. Where both match more than the list holds,
  // indexes keep up to three places; either kind takes what the other leaves.
  const exact = (p) => p.title.toLowerCase() === q || p.route.toLowerCase() === q;
  const ranked = (index) => found.filter((p) => !!p.index === index).sort((a, b) => exact(b) - exact(a));
  const pages = ranked(false);
  const indexes = ranked(true);
  const room = Math.max(6 - pages.length, Math.min(indexes.length, 3));
  return [...pages.slice(0, 6 - Math.min(room, indexes.length)), ...indexes.slice(0, room)];
}
function showPages() {
  const ed = bridge.linkEditor;
  if (!ed) return;
  ed.pages = pagesFor(ed.input.value);
  ed.active = -1;
  ed.list.replaceChildren(
    ...ed.pages.map((p, i) => {
      const o = document.createElement('div');
      o.setAttribute('role', 'option');
      o.id = `so-link-page-${i}`;
      o.setAttribute('aria-selected', 'false');
      const title = document.createElement('b');
      title.textContent = p.title;
      const route = document.createElement('span');
      route.textContent = p.route;
      o.append(title, route);
      if (p.index) {
        const kind = document.createElement('small');
        kind.textContent = 'Collection index';
        title.after(kind);
      }
      o.addEventListener('click', () => choosePage(i));
      return o;
    })
  );
  ed.list.hidden = !ed.pages.length;
  ed.input.setAttribute('aria-expanded', String(ed.pages.length > 0));
  ed.input.removeAttribute('aria-activedescendant');
  keepLinkInSight();
}
/** After the field grows (its pages listed, a refusal shown): the words it links stay in sight with it. */
function keepLinkInSight() {
  const ed = bridge.linkEditor;
  if (!ed) return;
  placeChrome();
  // Where the destination has its own narrow row the full prompt would be cut off: a shorter one (the refusal and the
  // pages listed say the rest).
  const narrow = ed.input.closest('form').getBoundingClientRect().width * bridge.chromeScale < 250;
  ed.input.placeholder = narrow ? 'Page or address' : 'Page, web address, email or phone';
  revealEdit(ed.host.getBoundingClientRect().height * bridge.chromeScale, ed.range);
  placeChrome();
}
function activatePage(i) {
  const ed = bridge.linkEditor;
  if (!ed || !ed.pages.length) return;
  ed.active = (i + ed.pages.length) % ed.pages.length;
  ed.list.querySelectorAll('[role="option"]').forEach((o, n) => o.setAttribute('aria-selected', String(n === ed.active)));
  ed.input.setAttribute('aria-activedescendant', `so-link-page-${ed.active}`);
}
function choosePage(i) {
  const ed = bridge.linkEditor;
  if (!ed || !ed.pages[i]) return;
  ed.input.value = ed.pages[i].route;
  applyLink(ed.input.value);
}
/** What Apply, Enter and ⌘↩ all link to: the page picked in the list below the field, or else what is typed. */
function chosenDestination() {
  const ed = bridge.linkEditor;
  if (!ed) return '';
  if (ed.active >= 0 && ed.pages[ed.active]) ed.input.value = ed.pages[ed.active].route;
  return ed.input.value;
}
/** Remove link: the link the field was opened on comes off its words, which stay selected. */
function removeLink() {
  if (!bridge.linkEditor || !bridge.linkEditor.anchor) return;
  closeLinkEditor(true);
  document.execCommand('unlink');
  rememberRange();
  updateToolbar();
}
/**
 * ⌘K while editing rich text, or the toolbar's Link: the toolbar turns into a field for the selected words' link, or
 * the link under the caret, in the toolbar's place. It suggests the site's pages, and the words stay marked.
 */
export function openLinkEditor() {
  if (!bridge.editing || !bridge.editing.rich || bridge.linkEditor) return;
  const sel = getSelection();
  if (!sel.rangeCount) return;
  // The caret or selection as it was, which closing the field without a change puts back, its direction included.
  const before = sel.getRangeAt(0).cloneRange();
  const backward = !sel.isCollapsed && sel.anchorNode === before.endContainer && sel.anchorOffset === before.endOffset;
  const range = before.cloneRange();
  if (!bridge.editing.el.contains(range.commonAncestorContainer)) return;
  const anchor = linkAt(range);
  if (anchor) {
    const [first, last] = linkRun(anchor);
    range.setStart(first, 0);
    range.setEnd(last, last.childNodes.length);
  } else if (range.collapsed) return say('Select words to add a link', 'link');
  const host = editorHost();
  host.style.cssText = 'position: fixed; z-index: 2147483647; left: 0; top: 0;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${CHROME_CSS}</style><div class="wrap"><form class="bar" role="group" aria-label="${anchor ? 'Edit link' : 'Add link'}" novalidate><div class="row"><span class="glyph">${glyph('link')}</span><input role="combobox" aria-label="Link destination" aria-autocomplete="list" aria-expanded="false" aria-controls="so-link-pages" aria-describedby="so-link-words so-link-error" placeholder="Page, web address, email or phone" spellcheck="false" autocomplete="off"><span class="actions"><button type="submit" class="text raised" title="Apply (Enter)">Apply</button>${anchor ? `<button type="button" class="text" data-act="remove" aria-label="Remove link" title="Remove link">${glyph('unlink')}<span class="label">Remove link</span></button>` : ''}<button type="button" data-act="cancel" aria-label="Cancel" title="Cancel (Esc)">${glyph('close')}</button></span></div><p class="error" id="so-link-error" hidden>${glyph('alert')}<span></span></p><span class="sr" role="alert" aria-atomic="true"></span><span class="sr" id="so-link-words"></span><div role="listbox" id="so-link-pages" aria-label="Pages on this site" hidden></div></form><div class="tip" aria-hidden="true" hidden></div></div>`;
  const input = root.querySelector('input');
  const error = root.querySelector('.error');
  const list = root.querySelector('[role="listbox"]');
  // Present from the start, so the first refusal is announced as well as every one after it.
  const alert = root.querySelector('[role="alert"]');
  // The words being linked, said as well as marked (the mark is only seen).
  const words = range.toString().replace(/\s+/g, ' ').trim();
  root.getElementById('so-link-words').textContent =
    `${anchor ? 'Link on' : 'Linking'} “${words.length > 60 ? `${words.slice(0, 57)}…` : words}”`;
  root.addEventListener('focusin', (e) => {
    const b = e.target.closest && e.target.closest('button');
    if (b && b.matches(':focus-visible')) showTip(b, b.title);
    else hideTip(root);
  });
  input.value = anchor ? anchor.getAttribute('href') || '' : '';
  // Pressing a button or a page keeps focus in the field, so the edit does not end on the way to the click.
  root.addEventListener('mousedown', (e) => e.target !== input && e.preventDefault());
  root.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (bridge.linkEditor && bridge.linkEditor.input === input) applyLink(chosenDestination());
  });
  root.querySelector('[data-act="remove"]')?.addEventListener('click', removeLink);
  root.querySelector('[data-act="cancel"]').addEventListener('click', () => closeLinkEditor('cancel'));
  // Typing again clears what was said about the last destination, and any answer still on its way about it.
  input.addEventListener('input', () => {
    input.removeAttribute('aria-invalid');
    error.hidden = true;
    error.lastElementChild.textContent = '';
    alert.textContent = '';
    if (bridge.linkEditor && bridge.linkEditor.input === input) {
      clearTimeout(bridge.linkEditor.alertTimer);
      bridge.linkEditor.check = null;
      bridge.linkEditor.finish = false;
      showPages();
    }
  });
  root.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    const ed = bridge.linkEditor;
    if (!ed || ed.input !== input) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeLinkEditor('cancel');
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target === input && ed.pages.length) {
      e.preventDefault();
      activatePage(ed.active < 0 && e.key === 'ArrowUp' ? ed.pages.length - 1 : ed.active + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      // Done from the field: a changed destination (the page chosen below, when one is) is applied first, and the
      // edit ends once it is taken. Nothing typed, or the link's own destination, changes nothing.
      e.preventDefault();
      const to = chosenDestination().trim();
      const was = ed.anchor ? ed.anchor.getAttribute('href') || '' : '';
      if (!to || to === was.trim()) {
        closeLinkEditor(false);
        endEditByKey(commitEdit);
      } else {
        ed.finish = true;
        applyLink(to);
      }
    }
  });
  root.addEventListener('focusout', (e) => {
    if (!bridge.linkEditor || bridge.linkEditor.input !== input || root.contains(e.relatedTarget)) return;
    // Back to the text or on to the toolbar: the edit goes on without the link still being typed.
    if (bridge.editing && (e.relatedTarget === bridge.editing.el || (bridge.toolbar && e.relatedTarget === bridge.toolbar.host))) {
      closeLinkEditor(false);
      return updateToolbar();
    }
    // Leaving the field ends the edit (a destination still being checked is left out, and the editor told).
    commitEdit();
  });
  bridge.linkEditor = {
    host,
    input,
    error,
    alert,
    list,
    range,
    before,
    backward,
    anchor,
    check: null,
    finish: false,
    pages: [],
    active: -1
  };
  // The toolbar gives its place to the field, which comes back to the toolbar when it closes.
  if (bridge.toolbar) bridge.toolbar.host.style.visibility = 'hidden';
  document.documentElement.appendChild(host);
  markLinkWords(range);
  input.focus();
  input.select();
  // In sight with the words it links: the page scrolls if the field, its pages listed, would run past the frame.
  showPages();
}
/**
 * Close the link field, back to the toolbar. `restore` puts the keyboard back in the text: true selects the words the
 * link was for (after it is applied or removed), 'cancel' puts back the caret or selection the field opened on.
 */
export function closeLinkEditor(restore) {
  if (!bridge.linkEditor) return;
  const { host, range, before, backward } = bridge.linkEditor;
  bridge.linkEditor = null;
  host.remove();
  unmarkLinkWords();
  if (bridge.toolbar) bridge.toolbar.host.style.visibility = '';
  if (restore && bridge.editing) {
    bridge.editing.el.focus();
    const s = getSelection();
    if (restore === 'cancel' && backward)
      s.setBaseAndExtent(before.endContainer, before.endOffset, before.startContainer, before.startOffset);
    else {
      s.removeAllRanges();
      s.addRange(restore === 'cancel' ? before : range);
    }
  }
  updateToolbar();
}
/**
 * Only destinations the editor can store are written. The editor knows the site's pages, so it checks each one
 * (and again when the edit is committed); the field stays open, with what was typed and the link the words had,
 * until it says the destination is good, or says what is wrong with it.
 */
function applyLink(raw) {
  const text = raw.trim();
  // Nothing to link to: the field stays open and says what it needs (a link comes off only with Remove link, and
  // Escape leaves without a change).
  if (!text)
    return linkProblem(
      pagesFor('').length
        ? 'Enter a destination, or choose a page below.'
        : 'Enter a page address such as /about/, a web address, an email address or a phone number.'
    );
  const href = /^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(text)
    ? `mailto:${text}`
    : /^\+?\(?\d[\d ().-]{5,}$/.test(text) && !/^\d{1,3}(\.\d{1,3}){3}$/.test(text)
      ? `tel:${text}`
      : /^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#]\S*)?$/i.test(text)
        ? `https://${text}`
        : text;
  if (href.length > 2000 || !/^(https?:\/\/\S|mailto:\S|tel:\S|#\S|\/)/i.test(href)) {
    // A page's name, or part of one: the pages it could mean are listed under the refusal, so it points there first.
    const pages = pagesFor(text);
    return linkProblem(
      pages.length === 1
        ? `Choose ${pages[0].title} below to use its page address.`
        : pages.length
          ? 'Choose a page below, or enter a web address, email address or phone number.'
          : 'Use a page address such as /about/, a web address, an email address or a phone number.'
    );
  }
  if (!linkRangeLive()) return linkProblem('The words to link have changed. Close this and select them again.');
  bridge.linkEditor.check = { id: ++linkChecks, href };
  send('checkLink', { editId: bridge.editing.editId, check: bridge.linkEditor.check.id, href });
}
/** The editor's answer about the destination last submitted: link the words, or say what is wrong. */
export function linkChecked(payload) {
  const ed = bridge.linkEditor;
  if (!ed || !bridge.editing || !ed.check || ed.check.id !== payload.check) return;
  const { href } = ed.check;
  ed.check = null;
  if (typeof payload.problem === 'string') return linkProblem(payload.problem.slice(0, 300));
  if (!linkRangeLive()) return linkProblem('The words to link have changed. Close this and select them again.');
  // The browser replaces the link it re-points, attributes and all. When the words were one link (every link they
  // touch goes to the same place and says the same), the new one still opens a new tab if that one did, to a page
  // or a web address, and keeps what the author said about a web address, and whether its clicks are counted, while
  // it still goes to one.
  const { links, plain } = rangeLinks(ed.range);
  const was = links[0];
  const one =
    !!was &&
    !plain &&
    links.every(
      (a) =>
        a.getAttribute('href') === was.getAttribute('href') &&
        a.getAttribute('target') === was.getAttribute('target') &&
        a.getAttribute('type') === was.getAttribute('type') &&
        authoredRels(a).join() === authoredRels(was).join() &&
        a.getAttribute(LINK_EVENT_ATTR) === was.getAttribute(LINK_EVENT_ATTR) &&
        a.hasAttribute('download') === was.hasAttribute('download')
    );
  const newTab = one && was.getAttribute('target') === '_blank' && /^(https?:|\/)/i.test(href);
  const web = one && /^https?:/i.test(href) && /^https?:/i.test(was.getAttribute('href'));
  const rels = web ? authoredRels(was) : [];
  const event = web ? was.getAttribute(LINK_EVENT_ATTR) : null;
  // A link that opened a file still opens the one at its new address; an address that is no file ignores this.
  const type = one && href.startsWith('/') && !was.hasAttribute('download') ? was.getAttribute('type') : null;
  // A download of a file of the site's stays one while it still goes to that file, at any page of it (#6192).
  const fileOf = (h) => String(h ?? '').split(/[?#]/)[0];
  const download = one && was.hasAttribute('download') && href.startsWith('/') && fileOf(href) === fileOf(was.getAttribute('href'));
  closeLinkEditor(true);
  document.execCommand('createLink', false, href);
  const sel = getSelection();
  const now = (newTab || rels.length || event !== null || type !== null || download) && sel.rangeCount ? sel.getRangeAt(0) : null;
  if (now)
    for (const a of bridge.editing.el.querySelectorAll('a[href]')) {
      // A new link the browser joined to a neighbour going to the same place holds that neighbour's words too: it is
      // left as it is rather than changing them.
      if (a.getAttribute('href') !== href || !now.intersectsNode(a) || !coversAll(now, a)) continue;
      if (newTab) a.setAttribute('target', '_blank');
      if (type !== null) a.setAttribute('type', type);
      if (rels.length) a.setAttribute('rel', rels.join(' '));
      if (event !== null) a.setAttribute(LINK_EVENT_ATTR, event);
      if (download) a.setAttribute('download', '');
    }
  // The link's options are set after the browser's input: what is kept of the edit has them too.
  keepTyped();
  scheduleCheckpoint();
  noteChanged();
  // ⌘↩ in the field: the link is in, and the edit is done.
  if (ed.finish && bridge.editing) endEditByKey(commitEdit);
}
/** The part of a text node's words a range covers: a range that only reaches an element's edge covers none of it. */
export function coveredText(range, t) {
  if (!range.intersectsNode(t)) return '';
  return t.nodeValue.slice(
    t === range.startContainer ? range.startOffset : 0,
    t === range.endContainer ? range.endOffset : t.nodeValue.length
  );
}
/** The links whose words a range covers, and whether it covers words outside any link (which join no link's options). */
function rangeLinks(range) {
  const links = [];
  let plain = false;
  const walker = document.createTreeWalker(bridge.editing.el, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    if (!coveredText(range, t).trim()) continue;
    const a = t.parentElement.closest('a[href]');
    if (!a || !bridge.editing.el.contains(a)) plain = true;
    else if (!links.includes(a)) links.push(a);
  }
  return { links, plain };
}
/** Whether a range covers every word inside an element (spacing at a word's ends, which a page may collapse, aside). */
function coversAll(range, el) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode())
    if (t.nodeValue.trim() && coveredText(range, t).trim() !== t.nodeValue.trim()) return false;
  return true;
}
/** Whether the words the field links are still there to link (the text can change underneath the field). */
function linkRangeLive() {
  const { range } = bridge.linkEditor;
  return !range.collapsed && bridge.editing.el.contains(range.commonAncestorContainer);
}
function linkProblem(message) {
  if (!bridge.linkEditor) return;
  bridge.linkEditor.finish = false;
  bridge.linkEditor.input.setAttribute('aria-invalid', 'true');
  bridge.linkEditor.error.lastElementChild.textContent = message;
  bridge.linkEditor.error.hidden = false;
  // Said again even when it is the same refusal: the live region is emptied first, then given the words.
  const { alert } = bridge.linkEditor;
  alert.textContent = '';
  clearTimeout(bridge.linkEditor.alertTimer);
  bridge.linkEditor.alertTimer = setTimeout(() => {
    if (alert.isConnected && bridge.linkEditor && bridge.linkEditor.alert === alert) alert.textContent = message;
  }, 50);
  keepLinkInSight();
}
