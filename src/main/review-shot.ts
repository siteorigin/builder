/**
 * One page of a review build photographed at one viewport width (#1133), whole: the page is laid out at the width, every
 * image, stylesheet, script and font it asks for must arrive and every font must settle, and the picture is taken of
 * its full height at one CSS pixel per pixel. A page that cannot be pictured faithfully is reported unavailable, with
 * why, rather than photographed blank or half drawn.
 *
 * It speaks to the page through the Chrome DevTools Protocol only (a session on one page), so the app's hidden window
 * (main/review-capture) and a test's headless Chromium run exactly the same steps.
 */
import {
  MAX_REVIEW_COPY_BLOCKS,
  MAX_REVIEW_COPY_CHARS,
  isReviewCopy,
  type ReviewCaptureReason,
  type ReviewCopy
} from '@shared/review-edition';
import { integrationRequest, posthogScript } from '@shared/integrations';

/**
 * A DevTools Protocol session attached to one page. `sessionId`: a session the page's own session attached to (one of
 * its frames in a process of its own, Target.setAutoAttach with `flatten`), where a session can reach them; without
 * it, the page's.
 */
export interface CdpPage {
  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>;
  /** Listen to every event of the session; returns the way to stop. */
  listen(listener: (method: string, params: Record<string, unknown>, sessionId?: string) => void): () => void;
}

export type ReviewShot =
  { ok: true; png: Buffer; height: number; copy: ReviewCopy | null } | { ok: false; reason: ReviewCaptureReason; detail: string };

export interface ShotOptions {
  /** Ends the photograph under way (the project closed). */
  signal?: AbortSignal;
  /** How long the whole photograph may take. */
  timeoutMs?: number;
  /** How long fonts get to settle once the page has loaded. */
  fontMs?: number;
}

/** The tallest page pictured, in CSS pixels; a taller one is unavailable rather than cut short. */
export const MAX_SHOT_HEIGHT = 16384;
/** The viewport's height while the page is laid out (vh units and the first screen), as a laptop's. */
const VIEW_HEIGHT = 900;
const SHOT_MS = 30000;
const FONT_MS = 10000;
/** How long the page is left quiet after its last request, so a request one starts in response is seen. */
const QUIET_MS = 150;

/** The requests a picture depends on: a missing one leaves a hole, an unstyled page or a fallback font. */
const NEEDED = new Set(['Document', 'Stylesheet', 'Image', 'Media', 'Font', 'Script']);
/**
 * Those the picture waits for. Video and audio are watched for failing but not waited for: a stream stays open as long
 * as it plays, and the picture shows its poster or first frame.
 */
const AWAITED = new Set(['Document', 'Stylesheet', 'Image', 'Font', 'Script']);

/** Every animation and transition at its end at once, as Insert's thumbnails are taken (main/thumb-capture). */
const STILL_CSS =
  'html { scroll-behavior: auto !important; } *, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; animation-iteration-count: 1 !important; transition: none !important; }';

/**
 * Run in the page once it has loaded: freezes motion, loads lazy images now, walks down the page a screen at a time
 * so anything waiting to come into view asks for what it needs, comes back to the top, and waits for the fonts.
 */
const SETTLE = (fontMs: number) => `(async () => {
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const style = document.createElement('style');
  style.textContent = ${JSON.stringify(STILL_CSS)};
  document.head.append(style);
  for (const img of document.querySelectorAll('img[loading="lazy"]')) img.loading = 'eager';
  const step = Math.max(200, innerHeight);
  for (let y = 0, i = 0; y < document.documentElement.scrollHeight && i < 200; y += step, i++) {
    scrollTo(0, y);
    await frame();
  }
  scrollTo(0, 0);
  await frame();
  await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, ${fontMs}))]);
  return true;
})()`;

/**
 * Run in the page just before the picture, and again after it: the images it shows that cannot be drawn (a picture
 * element's chosen source, and every background a shown element or its ::before or ::after paints, which never
 * appear among the page's images), the fonts that failed, and whether every font has settled.
 */
const CHECK = `(async () => {
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const broken = [];
  const decodes = (img) => img.decode().then(() => true, () => false);
  for (const img of document.images) {
    const src = img.currentSrc;
    if (!src) continue;
    // A source changed while it was decoded (a carousel moving on) is decoded again as it is now.
    if (!(await decodes(img)) && (img.currentSrc === src || !(await decodes(img)))) broken.push(img.currentSrc || src);
  }
  const backgrounds = new Set();
  // What the page fetched: of the pictures an image-set() offers, the one it paints.
  const fetched = new Set(performance.getEntriesByType('resource').map((e) => e.name));
  for (const el of document.querySelectorAll('*')) {
    if (!el.getClientRects().length) continue;
    for (const pseudo of [null, '::before', '::after']) {
      const style = getComputedStyle(el, pseudo);
      // A ::before or ::after with no content is not drawn, nor is its background.
      if (pseudo && (style.content === 'none' || style.content === 'normal')) continue;
      const bg = style.backgroundImage;
      if (!bg || bg === 'none') continue;
      const offered = bg.includes('image-set(');
      for (const m of bg.matchAll(/url\\(\\s*(['"]?)(.*?)\\1\\s*\\)/g)) {
        const src = new URL(m[2], document.baseURI).href;
        if (!offered || fetched.has(src)) backgrounds.add(src);
      }
    }
  }
  await Promise.all([...backgrounds].map(async (src) => {
    const img = new Image();
    img.src = src;
    if (!(await decodes(img))) broken.push(src);
  }));
  const fontErrors = [...document.fonts].filter((f) => f.status === 'error').map((f) => f.family);
  await frame();
  await frame();
  return { broken, fontErrors, fonts: document.fonts.status };
})()`;

/**
 * Run in the page as soon as it has been pictured (#1863): the text it shows, in its order, as blocks a reader can
 * take in without the picture. It reads the page's main landmark (every page of a generated site has one; the whole
 * body when a page has none), and only what is laid out: nothing hidden or transparent, nothing marked hidden from
 * assistive technology, no script, style or form control's options. A heading, paragraph, list item or other block
 * of text the page marks as one is read as the browser renders it (innerText: its line breaks, and the words of its
 * links, buttons and boxes as they sit in it); any other run of text is grouped by the box it sits in. Past the
 * limits it keeps the first blocks and says it stopped.
 */
const COPY = `(() => {
  const main = document.querySelector('main#main') || document.querySelector('main');
  const none = { blocks: [], complete: true };
  const hiddenUp = (el) => {
    for (let e = el; e; e = e.parentElement) if (e.getAttribute('aria-hidden') === 'true') return true;
    return false;
  };
  // A box-less main still lays its children out.
  const laidOut = (el) => getComputedStyle(el).display === 'contents' || !el.checkVisibility || el.checkVisibility({ opacityProperty: true });
  // The text the picture cannot show (#2139): what a closed details holds, and what an inactive tab's panel holds, is
  // laid out here so it can be read, once the picture is taken. Panels print as groups under their tab's label.
  // (A named group of them keeps one open, so each is let out of its group first.)
  for (const d of document.querySelectorAll('details')) {
    d.removeAttribute('name');
    d.open = true;
  }
  for (const p of document.querySelectorAll('[role="tabpanel"]')) {
    p.removeAttribute('hidden');
    p.classList.remove('so-state-off');
  }
  const disclose = document.createElement('style');
  disclose.textContent = '[role="tabpanel"]:not(#so-print):not(#so-read){display:block!important;visibility:visible!important;content-visibility:visible!important;opacity:1!important}';
  document.head.append(disclose);
  // The page's own shell (#2139): the banner and footer landmarks outside the main one, read around it as groups of
  // their own (a header's menu labels and notice, a footer's address and legal text).
  const SECTIONED = 'main, article, section, aside, nav, [role="main"]';
  const shell = !main
    ? []
    : [...document.querySelectorAll('header, footer, [role="banner"], [role="contentinfo"]')].filter((el) => !el.parentElement.closest(SECTIONED) && !main.contains(el) && !el.contains(main) && !el.parentElement.closest('header, footer, [role="banner"], [role="contentinfo"]') && !hiddenUp(el) && laidOut(el)).slice(0, 8);
  const roots = (main ? [...shell, main] : [document.body]).filter((r) => r && !hiddenUp(r) && laidOut(r));
  if (!roots.length) return none;
  if (main) roots.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const groupOf = (r) => (r === main ? 'Page content' : r.localName === 'footer' || r.getAttribute('role') === 'contentinfo' ? 'Footer' : 'Header');
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'embed', 'select', 'textarea', 'datalist', 'option', 'audio', 'video', 'math']);
  const TEXT = new Set(['p', 'blockquote', 'pre', 'dt', 'dd', 'figcaption', 'caption', 'th', 'td', 'address', 'summary', 'legend']);
  const styles = new Map();
  const style = (el) => {
    let s = styles.get(el);
    if (!s) styles.set(el, (s = getComputedStyle(el)));
    return s;
  };
  // Laid out within a line: an inline-block (a button, a badge) too, whose words are set apart instead.
  const inline = (el) => {
    const d = style(el).display;
    return d.startsWith('inline') || d === 'contents' || d.startsWith('ruby');
  };
  const lists = new Map();
  const blocks = [];
  let chars = 0;
  let complete = true;
  // Where a box laid out within the line (a button, a badge) meets the words beside it: a space between words, none
  // before a stop, and one only where there is no space already.
  const EDGE = '\\u0001';
  const add = (block, raw) => {
    const text = raw
      .replace(/\\s+/g, ' ')
      .replace(/ ?\\u0001[\\u0001 ]*/g, EDGE)
      .replace(/^\\u0001|\\u0001(?=[.,;:!?)]|$)/g, '')
      .replace(/\\u0001/g, ' ')
      .trim();
    if (!text || !complete) return;
    if (blocks.length >= ${MAX_REVIEW_COPY_BLOCKS - 16} || chars + text.length > ${MAX_REVIEW_COPY_CHARS - 200}) return void (complete = false);
    chars += text.length;
    blocks.push({ ...block, text });
  };
  let run = null;
  const flush = () => {
    if (run) add({ type: 'text' }, run.parts.join(''));
    run = null;
  };
  const range = document.createRange();
  const accept = (n) => {
    if (n.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
    if (SKIP.has(n.localName) || n.getAttribute('aria-hidden') === 'true') return NodeFilter.FILTER_REJECT;
    // A box-less wrapper's children are laid out as its parent's.
    if (style(n).display === 'contents') return NodeFilter.FILTER_SKIP;
    // Not laid out at all (display: none, content-visibility: hidden) or see-through: nothing of it is in the picture.
    if (n.checkVisibility && !n.checkVisibility({ opacityProperty: true })) return NodeFilter.FILTER_REJECT;
    return NodeFilter.FILTER_ACCEPT;
  };
  /**
   * The words of a block the page marks as one, as innerText puts them (a box of its own on a line of its own, except
   * inside a box laid out within the line, such as a flex link), but leaving out what the walk below leaves out, and
   * a list item's own lists when noLists says so (they are items of their own).
   */
  const LISTS = new Set(['ul', 'ol', 'menu']);
  const textOf = (el, inLine, noLists) => {
    let out = '';
    for (const c of el.childNodes) {
      if (c.nodeType === Node.TEXT_NODE) {
        if (style(el).visibility === 'visible' && !(el.localName === 'details' && !el.open)) out += c.data;
        continue;
      }
      if (c.nodeType !== Node.ELEMENT_NODE) continue;
      // A list item's own list still ends the line it is on.
      if (noLists && LISTS.has(c.localName)) {
        out += '\\n';
        continue;
      }
      const how = accept(c);
      if (how === NodeFilter.FILTER_REJECT) continue;
      if (how === NodeFilter.FILTER_SKIP) {
        out += textOf(c, inLine, noLists);
        continue;
      }
      if (c.localName === 'br') {
        out += '\\n';
        continue;
      }
      const own = !inLine && !inline(c);
      const atom = !inLine && style(c).display.startsWith('inline-');
      const edge = own ? '\\n' : atom ? EDGE : '';
      out += edge + textOf(c, inLine || atom, noLists) + edge;
    }
    return out;
  };
  const readRoot = (root) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, { acceptNode: accept });
  /** On past everything inside the node the walker is at. */
  const past = () => {
    for (;;) {
      const next = walker.nextSibling();
      if (next) return next;
      if (!walker.parentNode()) return null;
    }
  };
  /** Whether el holds a heading that is shown (a card of an archive's grid, a summary titled by one), or a list item. */
  const holds = (el, sel) => [...el.querySelectorAll(sel)].some((h) => (!h.checkVisibility || h.checkVisibility({ opacityProperty: true })) && !h.closest('[aria-hidden="true"]'));
  /** List items read already, whose own lists are still to be walked. */
  const read = new Set();
  /** Whether node is a part of a list item read already, outside the lists inside it. */
  const readAlready = (node) => {
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const li = el && el.closest('li');
    // What holds one of its lists (a wrapper around it) is walked for that list.
    if (!li || (li === node && node.nodeType === Node.ELEMENT_NODE) || !read.has(li) || (node.nodeType === Node.ELEMENT_NODE && node.querySelector('ul, ol, menu'))) return false;
    const list = el.closest('ul, ol, menu');
    return !(list && li.contains(list));
  };
  for (let n = walker.nextNode(); n && complete; ) {
    if (readAlready(n)) {
      n = n.nodeType === Node.ELEMENT_NODE ? past() : walker.nextNode();
      continue;
    }
    if (n.nodeType === Node.ELEMENT_NODE) {
      const tag = n.localName;
      if (n.getAttribute('role') === 'tabpanel') {
        flush();
        const by = n.getAttribute('aria-labelledby');
        const named = (by || '').split(/\\s+/).map((id) => document.getElementById(id)).filter((e) => e && !hiddenUp(e)).map((e) => e.innerText).join(' ');
        const label = n.getAttribute('data-tab-label') || n.getAttribute('aria-label') || named || '';
        add({ type: 'group' }, 'Tab: ' + label.trim());
      }
      const heading = /^h[1-6]$/.test(tag);
      // A block holding a heading, or a list (a card of an archive's grid, a summary titled by a heading) is walked
      // into instead, so its headings and items stay so.
      const whole = heading || (tag === 'li' ? !holds(n, 'h1, h2, h3, h4, h5, h6') : TEXT.has(tag) && !holds(n, 'h1, h2, h3, h4, h5, h6, li'));
      if (whole) {
        flush();
        if (heading) add({ type: 'heading', level: Number(tag[1]) }, textOf(n, false, false));
        else if (tag === 'li') {
          const list = n.parentElement && LISTS.has(n.parentElement.localName) ? n.parentElement : n;
          if (!lists.has(list)) lists.set(list, lists.size);
          add({ type: 'item', list: lists.get(list), ordered: list.localName === 'ol' }, textOf(n, false, true));
          // Its own lists are walked for their items.
          if (n.querySelector('ul, ol, menu')) {
            read.add(n);
            n = walker.nextNode();
            continue;
          }
        } else add({ type: 'text' }, textOf(n, false, false));
        n = past();
        continue;
      }
      // A box of its own ends the run of text before it; a line break inside a run is a space.
      if (!inline(n)) flush();
      else if (tag === 'br' && run) run.parts.push(' ');
      n = walker.nextNode();
      continue;
    }
    const parent = n.parentElement;
    // Visibility is inherited and can be undone below, so it is asked of each piece of text; text that is laid out
    // nowhere has no boxes, and a closed details shows only its summary.
    range.selectNodeContents(n);
    const shown = parent && style(parent).visibility === 'visible' && !(parent.localName === 'details' && !parent.open);
    if (shown && (run || n.data.trim()) && range.getClientRects().length) {
      // The box it sits in, and the innermost box of its own inside that (a button, a badge), set apart from the words beside it.
      let block = parent;
      while (block !== root && inline(block)) block = block.parentElement;
      let atom = null;
      for (let el = parent; el !== block && !atom; el = el.parentElement) if (style(el).display.startsWith('inline-')) atom = el;
      if (run && run.block !== block) flush();
      if (!run) run = { block, atom, parts: [] };
      else if (run.atom !== atom) run.parts.push(EDGE);
      run.atom = atom;
      run.parts.push(n.data);
    }
    n = walker.nextNode();
  }
  flush();
  };
  const marks = [];
  for (const r of roots) {
    const start = blocks.length;
    readRoot(r);
    if (blocks.length > start) marks.push({ at: start, label: groupOf(r) });
  }
  // A page with a shell says where each part is from; one without reads as it always did.
  if (main && marks.some((m) => m.label !== 'Page content')) for (const m of marks.reverse()) blocks.splice(m.at, 0, { type: 'group', text: m.label });
  return { blocks, complete };
})()`;

/** An address as a note names it: the path on the review server, the whole address elsewhere. */
function shortUrl(url: string, origin: string): string {
  try {
    const u = new URL(url);
    return (u.origin === origin ? u.pathname : `${u.origin}${u.pathname}`).slice(0, 300);
  } catch {
    return url.slice(0, 300);
  }
}

/** A PNG's width and height from its header, or null when the bytes are not a PNG. */
export function pngSize(png: Buffer): { width: number; height: number } | null {
  if (png.length < 24 || png.toString('latin1', 1, 4) !== 'PNG' || png.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

class Stop extends Error {
  constructor(
    readonly reason: ReviewCaptureReason,
    message: string
  ) {
    super(message);
  }
}

/** Photograph the page at `url` laid out `width` CSS pixels wide, through the DevTools session `page`. */
export async function shootReviewPage(page: CdpPage, url: string, width: number, opts: ShotOptions = {}): Promise<ReviewShot> {
  const origin = new URL(url).origin;
  /** The requests under way, by ID, with their addresses. */
  const pending = new Map<string, string>();
  /** The video and audio requests watched for failing, by ID, with their addresses. */
  const streams = new Map<string, string>();
  /** What failed to arrive, as the notes name it, in order. */
  const failed: string[] = [];
  let lastActivity = Date.now();
  let mainFrame = '';
  let document: { status: number; url: string } | null = null;
  let documentFailed: string | null = null;
  let loaded = false;
  /**
   * Set while the picture is taken: Chromium lays the page out again for a picture beyond the first screen (at a
   * moment's size of its own), and what that layout asks for is not what the picture shows.
   */
  let capturing = false;
  const ignored = new Set<string>();
  let wake: (() => void) | null = null;
  const poke = () => {
    lastActivity = Date.now();
    wake?.();
  };

  const stopListening = page.listen((method, p) => {
    const id = String(p.requestId);
    const needed = NEEDED.has(String(p.type));
    switch (method) {
      case 'Network.requestWillBeSent': {
        // A redirect is the same request going on: one under way before the picture stays watched.
        if (pending.has(id)) {
          pending.set(id, String((p.request as { url?: string })?.url ?? ''));
          break;
        }
        if (streams.has(id)) return void streams.set(id, String((p.request as { url?: string })?.url ?? ''));
        if (capturing) ignored.add(id);
        if (!needed || capturing) return;
        if (!AWAITED.has(String(p.type))) {
          streams.set(id, String((p.request as { url?: string })?.url ?? ''));
          return;
        }
        pending.set(id, String((p.request as { url?: string })?.url ?? ''));
        break;
      }
      case 'Network.responseReceived': {
        if (ignored.has(id) || !needed) return;
        const response = p.response as { status: number; url: string };
        if (p.type === 'Document' && p.frameId === mainFrame) document = { status: response.status, url: response.url };
        else if (response.status >= 400) failed.push(`${shortUrl(response.url, origin)} (${response.status})`);
        break;
      }
      case 'Network.loadingFinished':
        if (!pending.delete(id)) return void streams.delete(id);
        break;
      case 'Network.loadingFailed': {
        const at = pending.get(id) ?? streams.get(id);
        if (!pending.delete(id) && !streams.delete(id)) return;
        // A request the page called off itself (a responsive image it chose another size of) took nothing away, nor did
        // an integration's the window left out itself (quietRequest in shared/integrations.ts).
        if (
          p.canceled === true ||
          (String(p.errorText ?? '').startsWith('net::ERR_BLOCKED_BY_CLIENT') &&
            (integrationRequest(at ?? '') || (p.type === 'Script' && posthogScript(at ?? '', 'script'))))
        )
          break;
        const what = `${shortUrl(at ?? '', origin)} (${String(p.errorText ?? 'failed')})`;
        if (p.type === 'Document' && !document) documentFailed = what;
        else failed.push(what);
        break;
      }
      case 'Page.loadEventFired':
        loaded = true;
        break;
      default:
        return;
    }
    // Only what the picture waits for moves its clock: a page polling for something else still settles.
    poke();
  });

  const deadline = Date.now() + (opts.timeoutMs ?? SHOT_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const ended = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Stop('timeout', 'The page took too long to load and settle.')), Math.max(0, deadline - Date.now()));
    onAbort = () => reject(new Stop('failed', 'The capture was stopped.'));
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener('abort', onAbort, { once: true });
  });
  ended.catch(() => undefined);
  const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, ended]);
  /** Wait until `ready` holds, looking again on every event of the page and every 50 ms. */
  const until = async (ready: () => boolean) => {
    let tick: ReturnType<typeof setInterval> | undefined;
    try {
      await race(
        new Promise<void>((resolve) => {
          const look = () => void (ready() && resolve());
          tick = setInterval(look, 50);
          wake = look;
          look();
        })
      );
    } finally {
      clearInterval(tick);
      wake = null;
    }
  };
  const evaluate = async <T>(expression: string): Promise<T> => {
    const r = (await race(page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }))) as {
      result?: { value?: T };
      exceptionDetails?: { text?: string };
    };
    if (r.exceptionDetails) throw new Stop('failed', `The page could not be measured: ${r.exceptionDetails.text ?? 'it threw an error'}.`);
    return r.result?.value as T;
  };
  /** Whether everything the page shows can be drawn and its fonts have settled (CHECK). */
  const shown = async () => {
    const check = await evaluate<{ broken: string[]; fontErrors: string[]; fonts: string }>(CHECK);
    if (check.broken.length)
      throw new Stop(
        'assets',
        `Some images could not be shown: ${check.broken
          .slice(0, 5)
          .map((u) => shortUrl(u, origin))
          .join(', ')}.`
      );
    if (check.fontErrors.length) throw new Stop('fonts', `Some fonts failed to load: ${[...new Set(check.fontErrors)].join(', ')}.`);
    if (check.fonts !== 'loaded') throw new Stop('fonts', 'The page’s fonts had not finished loading.');
  };
  const assetsOk = () => {
    if (failed.length)
      throw new Stop(
        'assets',
        `Not everything on the page loaded: ${failed.slice(0, 5).join(', ')}${failed.length > 5 ? ` and ${failed.length - 5} more` : ''}.`
      );
  };

  try {
    await race(page.send('Page.enable'));
    await race(page.send('Network.enable'));
    await race(page.send('Network.setCacheDisabled', { cacheDisabled: true }));
    await race(page.send('Emulation.setDeviceMetricsOverride', { width, height: VIEW_HEIGHT, deviceScaleFactor: 1, mobile: false }));
    await race(page.send('Emulation.setScrollbarsHidden', { hidden: true }));
    const tree = (await race(page.send('Page.getFrameTree'))) as { frameTree: { frame: { id: string } } };
    mainFrame = tree.frameTree.frame.id;
    const nav = (await race(page.send('Page.navigate', { url }))) as { errorText?: string };
    if (nav.errorText) throw new Stop('navigation', `The page could not be opened (${nav.errorText}).`);
    await until(() => loaded || !!documentFailed);
    if (documentFailed) throw new Stop('navigation', `The page could not be opened: ${documentFailed}.`);
    const doc = document as { status: number; url: string } | null;
    if (!doc || doc.status < 200 || doc.status >= 300)
      throw new Stop('navigation', `The review server answered ${doc ? doc.status : 'nothing'} for this page.`);
    // A redirect to another page would picture that page under this one's name.
    if (doc.url !== url) throw new Stop('navigation', `The page led to ${shortUrl(doc.url, origin)} instead.`);
    await evaluate<boolean>(SETTLE(opts.fontMs ?? FONT_MS));
    await until(() => pending.size === 0 && Date.now() - lastActivity >= QUIET_MS);
    assetsOk();
    await shown();
    assetsOk();
    const metrics = (await race(page.send('Page.getLayoutMetrics'))) as {
      cssContentSize?: { height: number };
      contentSize: { height: number };
    };
    const height = Math.ceil((metrics.cssContentSize ?? metrics.contentSize).height);
    if (height > MAX_SHOT_HEIGHT)
      throw new Stop('too-tall', `The page is ${height} px tall at this width, more than the ${MAX_SHOT_HEIGHT} px a capture can hold.`);
    if (height < 1) throw new Stop('failed', 'The page shows nothing to capture.');
    capturing = true;
    const shot = (await race(
      page.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        fromSurface: true,
        clip: { x: 0, y: 0, width, height, scale: 1 }
      })
    )) as { data: string };
    const png = Buffer.from(shot.data, 'base64');
    const size = pngSize(png);
    if (!size || size.width !== width || size.height !== height)
      throw new Stop(
        'failed',
        `The picture came out ${size ? `${size.width} × ${size.height}` : 'unreadable'} instead of ${width} × ${height}.`
      );
    // A request of the page's own that failed while the picture was being taken is missing from it, and so is an
    // image the page put in place meanwhile (a timer of its own) that cannot be drawn.
    assetsOk();
    await shown();
    assetsOk();
    // Something the page asked for before the picture and is still waiting for may be missing from it.
    if (pending.size)
      throw new Stop(
        'assets',
        `The page was still loading: ${[...pending.values()]
          .slice(0, 5)
          .map((u) => shortUrl(u, origin))
          .join(', ')}.`
      );
    // The words the picture shows, as text, read once the picture is known to be whole (so a page whose text cannot
    // be read in the time left keeps its picture all the same, unless the capture was stopped).
    let copy: ReviewCopy | null = null;
    try {
      const read = await evaluate<unknown>(COPY);
      if (isReviewCopy(read)) copy = read;
    } catch (e) {
      if (opts.signal?.aborted) throw e;
    }
    if (opts.signal?.aborted) throw new Stop('failed', 'The capture was stopped.');
    return { ok: true, png, height, copy };
  } catch (e) {
    if (e instanceof Stop) return { ok: false, reason: e.reason, detail: e.message };
    return { ok: false, reason: 'failed', detail: `The page could not be captured: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    clearTimeout(timer);
    if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
    wake = null;
    stopListening();
  }
}
