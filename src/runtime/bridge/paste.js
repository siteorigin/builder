// ---------------------------------------------------------------------------
// Paste and drop into text being edited
// ---------------------------------------------------------------------------

import { listStart } from '../../shared/list-starts';
import { pastedMarkdownHtml } from '../../shared/markdown-html';
import { pastedLines } from '../../shared/typed-text';
import { bridge, RICH_COPY_NODES } from './state.js';
import { commandHeld } from './dom.js';

/**
 * Paste. Into rich text, formatting copied from elsewhere comes in as far as the text can hold it: paragraphs,
 * headings, quotes, lists, bold, italic, links and line breaks, rebuilt from scratch so nothing else gets in
 * (styles, classes, images, scripts). A copy with no HTML whose plain text is written in Markdown (a note, a draft
 * from an AI tool) comes in as the formatting its marks stand for, rebuilt the same way; prose with only a lone mark
 * in it stays as written (@shared/markdown-html looksLikeMarkdown), and so does Markdown pasted into a copy editor's
 * text, which may reword but not add headings or links. Paste and Match Style pastes plain words: the browser's own
 * (Ctrl+Shift+V, see matchStyleKey) hands the page the plain text alone and is read as written, and the editor's menu
 * item sends the clipboard's words (pastePlain). Plain text takes the words alone, on one line, or with their own line
 * breaks in a field that keeps its lines (#6329). Either way it is one step of the text's own undo.
 */
export function onEditPaste(e) {
  e.preventDefault();
  if (!bridge.editing) return;
  const data = e.clipboardData;
  const text = (data && data.getData('text/plain')) || '';
  const { rich, copyOnly } = bridge.editing;
  // The key's paste is this one: a paste that follows before its task has ended (the timer below) is an ordinary one.
  const matchStyle = matchingStyle;
  matchingStyle = false;
  const copied = rich && data ? data.getData('text/html') : '';
  const html = copied
    ? pastedRich(copied)
    : rich && !copyOnly && !matchStyle
      ? // More marks than the edit can still hand back (richCopy) paste as written, where they would fail its commit.
        pastedRich(pastedMarkdownHtml(text), {
          loneParagraph: true,
          maxNodes: RICH_COPY_NODES - keptNodes(bridge.editing.el)
        })
      : '';
  if (html) {
    document.execCommand('insertHTML', false, html);
    return;
  }
  // Nothing to paste (an image alone): the selection stays as it is.
  if (!text) return;
  if (!rich && bridge.editing.multiline) return insertLines(text);
  document.execCommand('insertText', false, rich ? text : text.replace(/\s+/g, ' '));
}

/**
 * Plain text put in with its own lines, as a field that keeps its lines takes them (#6329): each break a line break, as
 * Shift+Enter types one. Inserted as written, the browser would make each line a paragraph of its own, and an empty one
 * would read back as two line breaks. One step of the text's undo, as typing is.
 */
function insertLines(text) {
  pastedLines(text)
    .split('\n')
    .forEach((line, i) => {
      if (i) document.execCommand('insertLineBreak');
      if (line) document.execCommand('insertText', false, line);
    });
}

/** Set from a Paste and Match Style key until the task it is pressed in ends: the paste the browser runs for it is in that task. */
let matchingStyle = false;

/**
 * A key pressed in the text being edited: when it is the browser's Paste and Match Style (Ctrl+Shift+V, or
 * Cmd+Shift+V; macOS's Option+Shift+Cmd+V is the editor's menu item, which sends pastePlain), the paste it runs
 * reads its plain text as written, never as Markdown.
 */
export function matchStyleKey(e) {
  // The key the browser binds is V by its key code, whatever the layout writes with it (a Cyrillic М).
  if (!commandHeld(e) || !e.shiftKey || e.altKey || (e.keyCode !== 86 && e.key.toLowerCase() !== 'v')) return;
  matchingStyle = true;
  setTimeout(() => (matchingStyle = false));
}

/** Where the caret is: the focused element (inside the link editor's shadow root too) and its selection. */
function caretAt() {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el) return null;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return [el, el.selectionStart, el.selectionEnd, el.value];
  const sel = getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  return [el, r.startContainer, r.startOffset, r.endContainer, r.endOffset];
}

/** The editor's Paste and Match Style on its way: { editId, ask, at } where the caret was when it was chosen. */
let plainAsked = null;

/**
 * The editor's Paste and Match Style (pastePlain), in two messages: the first, when it is chosen, notes where the caret
 * is; the second brings the clipboard's plain text, put in as written only where the caret still is, as the Posts
 * writer does. An edit that has ended or moved on meanwhile (another element, the caret moved, the link's address
 * opened or closed, a reload) takes none.
 */
export function pastePlain(editId, ask, text) {
  const editing = bridge.editing;
  if (text === undefined) {
    plainAsked = editing && editing.editId === editId ? { editId, ask, at: caretAt() } : null;
    return;
  }
  // Only its own note is taken: a later Paste and Match Style chosen meanwhile has replaced it, and is the one to paste.
  const asked = plainAsked;
  if (!asked || asked.ask !== ask) return;
  plainAsked = null;
  if (!editing || asked.editId !== editId || editing.editId !== editId) return;
  if (typeof text !== 'string' || !text || !document.hasFocus()) return;
  const at = caretAt();
  if (!at || !asked.at || at.length !== asked.at.length || at.some((v, i) => v !== asked.at[i])) return;
  const inText = at[0] === editing.el || editing.el.contains(at[0]);
  // Its link's address (the link editor) takes the words, on one line, as does a one-line field.
  if (inText && !editing.rich && editing.multiline) return insertLines(text);
  document.execCommand('insertText', false, inText && editing.rich ? text : text.replace(/\s+/g, ' '));
}

/** Pasted elements dropped with everything inside them. */
const PASTE_DROP = new Set([
  'HEAD',
  'TITLE',
  'META',
  'LINK',
  'BASE',
  'STYLE',
  'SCRIPT',
  'TEMPLATE',
  'NOSCRIPT',
  'IFRAME',
  'FRAME',
  'OBJECT',
  'EMBED',
  'APPLET',
  'SVG',
  'MATH',
  'CANVAS',
  'IMG',
  'PICTURE',
  'VIDEO',
  'AUDIO',
  'MAP',
  'AREA',
  'INPUT',
  'SELECT',
  'TEXTAREA',
  'BUTTON',
  'OPTION',
  'DIALOG'
]);
/** Pasted blocks, as the rich text holds them. Anything else is read for its text, marks and links. */
const PASTE_BLOCKS = {
  P: 'p',
  DIV: 'p',
  SECTION: 'p',
  ARTICLE: 'p',
  HEADER: 'p',
  FOOTER: 'p',
  MAIN: 'p',
  ASIDE: 'p',
  NAV: 'p',
  ADDRESS: 'p',
  PRE: 'p',
  FIGURE: 'p',
  FIGCAPTION: 'p',
  DL: 'p',
  DT: 'p',
  DD: 'p',
  TR: 'p',
  CAPTION: 'p',
  H1: 'h3',
  H2: 'h3',
  H3: 'h3',
  H4: 'h4',
  H5: 'h4',
  H6: 'h4',
  BLOCKQUOTE: 'blockquote',
  UL: 'ul',
  OL: 'ol',
  LI: 'li'
};
const HTML_NS = 'http://www.w3.org/1999/xhtml';

/**
 * A copied link's address as the rich text can store it, or '' when it cannot: its words are then pasted unlinked.
 * A link to one of this site's pages copied from the preview is a link to that page. The editor checks the address
 * again, and finds the page for a route, when the edit is committed.
 */
function pastedHref(raw) {
  let href = raw.trim();
  if (/^https?:\/\//i.test(href)) {
    try {
      const url = new URL(href);
      // A file of the site's keeps its query too, as its link does (#6192); a page's address is read by its path.
      if (url.origin === location.origin) {
        const query = /\.[a-z0-9]+$/i.test(url.pathname) ? url.search : '';
        // Without it rather than not at all when the whole address is longer than a link keeps.
        href = url.pathname + ((url.pathname + query + url.hash).length > 2000 ? '' : query) + url.hash;
      }
    } catch {
      return '';
    }
  }
  const storable =
    /^https?:\/\/[^\s<>"]+$/i.test(href) ||
    /^mailto:[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/i.test(href) ||
    (/^tel:[+0-9 ()./-]{3,30}$/i.test(href) && !/\s\/|\/\s/.test(href)) ||
    /^#[A-Za-z][\w-]*$/.test(href) ||
    /^\/(?!\/)[^\s<>"]*$/.test(href);
  return storable && href.length <= 2000 ? href : '';
}

/** The relationships an author can declare on a link (LINK_RELS in the editor), in their order. */
const LINK_RELS = ['nofollow', 'sponsored', 'ugc'];
/** What a link whose clicks are counted carries (LINK_EVENT_ATTR in the editor): the event's name, or empty for its words. */
export const LINK_EVENT_ATTR = 'data-siteorigin-event';
/** The authored relationships an anchor's rel holds: the security tokens a new tab adds are the site's, not the author's. */
export function authoredRels(a) {
  const has = new Set(
    String(a.getAttribute('rel') || '')
      .toLowerCase()
      .split(/[ \t\n\f\r]+/)
  );
  return LINK_RELS.filter((t) => has.has(t));
}

/**
 * Copied HTML as markup the rich text can hold, or '' when it holds no words. With `loneParagraph`, a copy that is one
 * paragraph alone is its words, pasted into the paragraph at the caret as words outside any block are (Markdown's
 * `Some **bold** words` is a paragraph of its own only as HTML). Markup of more than `maxNodes` elements and pieces of
 * text is ''. It is read in one pass, in reading
 * order, as lines: each block (a paragraph, heading, quote or list item) is a line of its own, a block inside a list item, quote or heading is another line of that kind, and the items
 * of a list inside a list join the outer one, as the rich text holds them. Every element written is a new one:
 * only these blocks, bold, italic, line breaks, and a link's address, new tab and relationships.
 */
function pastedRich(html, { loneParagraph = false, maxNodes = Infinity } = {}) {
  if (!html || html.length > 2000000) return '';
  // Parsed inert (nothing runs or loads), from inside a body: what comes before the copy's own body (comments, Word's
  // conditional blocks) lands there too, never in the document itself, which Chromium is slow to add many nodes to.
  const src = new DOMParser().parseFromString(`<body>${html}`, 'text/html').body;
  /** { kind: '' (words outside any block) | 'p' | 'h3' | 'h4' | 'blockquote' | 'li', list, from (the list copied, whose number it begins at is kept), runs: [{ text } | { br }] with marks } */
  const lines = [];
  let line = null;
  const add = (ctx, run) => {
    if (!line) {
      line = { kind: ctx.kind, list: ctx.list, from: ctx.from, runs: [] };
      lines.push(line);
    }
    line.runs.push(run);
  };
  const walk = (n, ctx, m) => {
    if (n.nodeType === Node.TEXT_NODE) {
      const parts = m.pre ? n.nodeValue.split(/\r?\n/) : [n.nodeValue.replace(/[ \t\r\n\f]+/g, ' ')];
      parts.forEach((text, i) => {
        if (i) add(ctx, { br: true, m });
        if (text) add(ctx, { text, m });
      });
      return;
    }
    // SVG and MathML (their titles and labels included) are not text.
    if (n.nodeType !== Node.ELEMENT_NODE || n.namespaceURI !== HTML_NS || PASTE_DROP.has(n.tagName)) return;
    if (n.tagName === 'BR') return add(ctx, { br: true, m });
    const inner = { ...m };
    const style = n.style || {};
    const weight = style.fontWeight;
    if (n.tagName === 'B' || n.tagName === 'STRONG' || n.tagName === 'TH') inner.strong = true;
    // Google Docs wraps a whole copy in <b style="font-weight:normal">, and marks bold words with a style instead.
    if (weight) inner.strong = weight === 'bold' || weight === 'bolder' || Number(weight) >= 600;
    if (n.tagName === 'I' || n.tagName === 'EM') inner.em = true;
    if (style.fontStyle) inner.em = style.fontStyle === 'italic' || style.fontStyle === 'oblique';
    if (n.tagName === 'A') {
      const href = pastedHref(n.getAttribute('href') || '');
      if (href) {
        inner.href = href;
        inner.newTab = n.getAttribute('target') === '_blank';
        // A copied link that opens a library file names the file's type, and stays one that opens it.
        inner.type = (!n.hasAttribute('download') && n.getAttribute('type')) || '';
        inner.rel = authoredRels(n).join(' ');
        // A file of the site's downloads, or opens in the browser without it (#6192).
        inner.download = n.hasAttribute('download');
      } else {
        delete inner.href;
        delete inner.rel;
        delete inner.type;
        delete inner.download;
      }
    }
    if (n.tagName === 'PRE') inner.pre = true;
    const kind = PASTE_BLOCKS[n.tagName];
    // A table cell's words stay apart from the next cell's.
    if ((n.tagName === 'TD' || n.tagName === 'TH') && line && line.runs.length) add(ctx, { text: ' ', m });
    let within = ctx;
    if (kind === 'ul' || kind === 'ol') within = { kind: 'li', list: ctx.list || kind, from: ctx.from || n };
    // A list item copied without its list is a paragraph.
    else if (kind === 'li') within = ctx.list ? { kind: 'li', list: ctx.list, from: ctx.from } : { kind: 'p', list: '' };
    else if (kind)
      within = ctx.kind === 'li' || ctx.kind === 'blockquote' || ctx.kind === 'h3' || ctx.kind === 'h4' ? ctx : { kind, list: '' };
    // A block starts a line of its own, and what follows it starts another.
    if (kind) line = null;
    for (const c of n.childNodes) walk(c, within, inner);
    if (kind) line = null;
  };
  for (const c of src.childNodes) walk(c, { kind: '', list: '' }, {});

  /** A line without the spacing a page collapses at its ends (a non-breaking space stays); null when it holds no words. */
  const trimmed = (l) => {
    const spacing = (r) => r.text !== undefined && !/[^ \t\r\n\f]/.test(r.text);
    let a = 0;
    let b = l.runs.length;
    while (a < b && spacing(l.runs[a])) a++;
    while (b > a && spacing(l.runs[b - 1])) b--;
    const runs = l.runs.slice(a, b);
    return runs.some((r) => r.text !== undefined && /\S/.test(r.text)) ? { ...l, runs } : null;
  };
  const kept = lines.map(trimmed).filter(Boolean);
  if (!kept.length) return '';
  /** Text or a break inside its marks and link, joining the run before it where that has the same ones. */
  const put = (parent, node, m) => {
    let host = parent;
    const wraps = [m.href !== undefined && 'A', m.strong && 'STRONG', m.em && 'EM'].filter(Boolean);
    for (const tag of wraps) {
      const last = host.lastChild;
      const same =
        last &&
        last.nodeType === Node.ELEMENT_NODE &&
        last.tagName === tag &&
        (tag !== 'A' ||
          (last.getAttribute('href') === m.href &&
            last.hasAttribute('target') === !!m.newTab &&
            (last.getAttribute('rel') || '') === (m.rel || '') &&
            (last.getAttribute('type') || '') === (m.type || '') &&
            last.hasAttribute('download') === !!m.download));
      if (same) host = last;
      else {
        const w = document.createElement(tag);
        if (tag === 'A') {
          w.setAttribute('href', m.href);
          if (m.newTab) w.setAttribute('target', '_blank');
          if (m.rel) w.setAttribute('rel', m.rel);
          if (m.type) w.setAttribute('type', m.type);
          if (m.download) w.setAttribute('download', '');
        }
        host.appendChild(w);
        host = w;
      }
    }
    host.appendChild(node);
  };
  const fill = (el, runs) => {
    for (const r of runs) put(el, r.br ? document.createElement('br') : document.createTextNode(r.text), r.m);
  };
  const out = document.createElement('div');
  // Words alone, outside any block, go into the paragraph at the caret; a <br> that ended them showed nothing.
  if (kept.length === 1 && (!kept[0].kind || (loneParagraph && kept[0].kind === 'p'))) {
    const runs = kept[0].runs;
    fill(out, runs[runs.length - 1].br ? runs.slice(0, -1) : runs);
    return withinNodes(out, maxNodes) ? out.innerHTML : '';
  }
  let list = null;
  let from = null;
  for (const l of kept) {
    if (l.kind === 'li') {
      const start = l.from !== from && l.list === 'ol' ? listStart(l.from) : undefined;
      if (!list || list.tagName.toLowerCase() !== l.list || start !== undefined) {
        list = document.createElement(l.list);
        if (start !== undefined) list.setAttribute('start', start);
        out.appendChild(list);
      }
      from = l.from;
      const item = document.createElement('li');
      list.appendChild(item);
      fill(item, l.runs);
    } else {
      list = null;
      const block = document.createElement(l.kind || 'p');
      out.appendChild(block);
      fill(block, l.runs);
    }
  }
  return withinNodes(out, maxNodes) ? out.innerHTML : '';
}
/** Whether markup holds at most `max` elements and pieces of text. */
function withinNodes(root, max) {
  return max === Infinity || nodeCount(root, max + 1) <= max;
}
/**
 * How many elements and pieces of text in the edited text a paste keeps: only those the selection it replaces holds
 * whole go (a word selected inside a piece of text leaves that piece).
 */
function keptNodes(root) {
  const sel = getSelection();
  const range = sel && sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null;
  const size = (n) => (n.nodeType === Node.TEXT_NODE ? n.length : n.childNodes.length);
  const replaced = (n) => !!range && range.comparePoint(n, 0) === 0 && range.comparePoint(n, size(n)) === 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let n = 0;
  while (n < RICH_COPY_NODES && walker.nextNode()) if (!replaced(walker.currentNode)) n++;
  return n;
}
/** How many elements and pieces of text are inside `root`, counted up to `cap`. */
function nodeCount(root, cap) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let n = 0;
  while (n < cap && walker.nextNode()) n++;
  return n;
}
export function onEditDrop(e) {
  e.preventDefault();
}
