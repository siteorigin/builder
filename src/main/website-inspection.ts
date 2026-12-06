/**
 * A public website's page as the AI assistant inspects its design (#3273): opened at a laptop's width, scrolled through
 * a screen at a time so what waits to come into view (lazy images, sections revealed as they scroll in) appears, then
 * read for the colours, fonts, type scale and surfaces it computes, and pictured from the top as a small JPEG for a model
 * that can see one. Unlike a review page (main/review-shot), a reference page that is slow, tall or missing an image
 * still gives what it can, with notes saying what is missing.
 *
 * It speaks to the page through the Chrome DevTools Protocol only, so the app's hidden window
 * (main/website-inspection-window) and a test's headless Chromium run exactly the same steps. The design is read in a
 * world of its own (Page.createIsolatedWorld), where the page's own scripts can't change what reading it finds.
 */
import type { CdpPage } from './review-shot';
import { readWebsiteDesign, type WebsiteInspectionFailure, type WebsitePageResult, type WebsitePicture } from '@shared/website-design';

export type { WebsitePageResult, WebsitePicture } from '@shared/website-design';

/** The page's width and height while it is laid out, as a laptop's, at one device pixel per CSS pixel. */
export const VIEW_WIDTH = 1280;
const VIEW_HEIGHT = 900;
/** How long the whole inspection may take. */
const INSPECT_MS = 25000;
/** How long the page gets to finish loading once its document has arrived; past it, it is read as it is. */
const LOAD_MS = 8000;
/** How long the page is left after scrolling for what it asked for to arrive, at most, and how long it must be quiet. */
const SETTLE_MS = 2500;
const QUIET_MS = 300;
/** The scroll through the page: steps of most of a screen, each held briefly, for at most this many steps or this long. */
const SCROLL_STEPS = 24;
const SCROLL_MS = 4000;
const STEP_MS = 90;
/** How long fonts get to settle once the page has been scrolled through. */
const FONT_MS = 1500;
/** How much of the page the picture shows from the top, in CSS pixels, and the most it may be in pixels and bytes. */
export const PICTURE_PAGE_HEIGHT = 3600;
export const PICTURE_MAX_HEIGHT = 1560;
export const PICTURE_MAX_WIDTH = 768;
export const PICTURE_MAX_BYTES = 256 * 1024;

export interface WebsiteInspectionOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Whether to picture the page: a model that can't see pictures needs none. */
  picture?: boolean;
  /** How long the page gets to finish loading once its document has arrived (LOAD_MS). */
  loadMs?: number;
}

/** Every animation and transition at its end at once, so a section revealed as it scrolls in shows as it ends. */
const STILL_CSS =
  'html { scroll-behavior: auto !important; } *, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; animation-iteration-count: 1 !important; transition: none !important; }';
/** Run before the page's own scripts: it opens no print dialog and asks nothing of anyone. */
const NO_DIALOGS = 'window.print = () => {}; window.alert = () => {}; window.confirm = () => false; window.prompt = () => null;';

/**
 * Run in the page once it has loaded: freezes motion, loads lazy images now, walks down the page most of a screen at
 * a time (so anything waiting to come into view starts), comes back to the top and lets fonts settle. Returns how far
 * down it saw, in CSS pixels.
 */
const SETTLE = `(async () => {
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const style = document.createElement('style');
  style.textContent = ${JSON.stringify(STILL_CSS)};
  (document.head || document.documentElement).append(style);
  for (const img of document.querySelectorAll('img[loading="lazy"]')) img.loading = 'eager';
  const started = Date.now();
  const step = Math.max(200, Math.round(innerHeight * 0.8));
  let y = 0;
  let seen = innerHeight;
  for (let i = 0; i < ${SCROLL_STEPS} && Date.now() - started < ${SCROLL_MS}; i++) {
    const at = Math.min(y, Math.max(0, document.documentElement.scrollHeight - innerHeight));
    scrollTo(0, at);
    await frame();
    await frame();
    await pause(${STEP_MS});
    seen = Math.min(document.documentElement.scrollHeight, at + innerHeight);
    // At the end, unless reaching it made the page longer (more loaded as it is scrolled to).
    if (at >= document.documentElement.scrollHeight - innerHeight) break;
    y = at + step;
  }
  scrollTo(0, 0);
  await frame();
  await frame();
  await Promise.race([document.fonts.ready, pause(${FONT_MS})]);
  return Math.round(seen);
})()`;

/**
 * Run in the page once it has settled (in its own world): the design it computes. Colours are read as the browser
 * paints them, whatever space they were written in, through a canvas; a surface's background is what shows through
 * it from the nearest box that paints one.
 */
export const DESIGN = String.raw`(() => {
  const vw = innerWidth;
  const vh = innerHeight;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const parsed = new Map();
  const parse = (c) => {
    if (!c) return null;
    if (parsed.has(c)) return parsed.get(c);
    let out = null;
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(c);
    if (m) out = { r: Math.round(+m[1]), g: Math.round(+m[2]), b: Math.round(+m[3]), a: m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]) };
    else if (ctx) {
      const sentinel = 'rgba(1, 2, 3, 0.5)';
      ctx.fillStyle = sentinel;
      ctx.fillStyle = c;
      if (ctx.fillStyle !== sentinel) {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        out = { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
      }
    }
    parsed.set(c, out);
    return out;
  };
  const hex = (p) => '#' + [p.r, p.g, p.b].map((n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0')).join('');
  const solid = (c, min = 0.5) => {
    const p = parse(c);
    return p && p.a >= min ? p : null;
  };
  const channel = (n) => {
    const s = n / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const luminance = (p) => 0.2126 * channel(p.r) + 0.7152 * channel(p.g) + 0.0722 * channel(p.b);
  const chroma = (p) => (Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b)) / 255;
  const fromHex = (h) => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16), a: 1 });
  const distance = (a, b) => Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
  const text = (el, n) => (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const px = (v) => parseFloat(v) || 0;
  const first = (stack) => (stack || '').split(',')[0].trim().replace(/^["']|["']$/g, '');
  const style = (el, pseudo) => getComputedStyle(el, pseudo || null);
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top + scrollY), left: r.left, width: r.width, height: r.height };
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = style(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) > 0.05;
  };
  const GRADIENT = /(repeating-)?(linear|radial|conic)-gradient/;
  const STOPS = /(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\([^()]*\)|#[0-9a-fA-F]{3,8}\b/g;
  const gradientOf = (bg) => {
    const kind = GRADIENT.exec(bg || '');
    if (!kind) return null;
    const colors = [];
    for (const m of (bg.match(STOPS) || []).slice(0, 8)) {
      const p = parse(m);
      if (p && p.a > 0.05) colors.push(hex(p));
    }
    return colors.length ? { kind: kind[2], colors } : null;
  };
  const hasPicture = (bg) => /url\(/.test(bg || '');
  /** What paints behind an element: its own background, or the nearest box's behind it. */
  const backdrop = (el) => {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const s = style(e);
      const g = gradientOf(s.backgroundImage);
      if (g) {
        const avg = g.colors.map(fromHex).reduce((a, p) => ({ r: a.r + p.r / g.colors.length, g: a.g + p.g / g.colors.length, b: a.b + p.b / g.colors.length, a: 1 }), { r: 0, g: 0, b: 0, a: 1 });
        return { color: hex({ r: Math.round(avg.r), g: Math.round(avg.g), b: Math.round(avg.b) }), p: avg, el: e };
      }
      const p = solid(s.backgroundColor);
      if (p) return { color: hex(p), p, el: e };
    }
    return { color: '#ffffff', p: { r: 255, g: 255, b: 255, a: 1 }, el: null };
  };
  const palette = new Map();
  const note = (color, role, weight) => {
    if (!color) return;
    const e = palette.get(color) || { color, weight: 0, roles: new Set() };
    e.weight += weight;
    e.roles.add(role);
    palette.set(color, e);
  };
  const setIn = (el) => {
    const s = style(el);
    const size = px(s.fontSize);
    const line = s.lineHeight === 'normal' ? 'normal' : size ? (px(s.lineHeight) / size).toFixed(2) : s.lineHeight;
    const c = parse(s.color);
    const out = { family: first(s.fontFamily), stack: s.fontFamily.slice(0, 160), size: Math.round(size * 10) / 10, weight: parseInt(s.fontWeight, 10) || 400, lineHeight: line, color: c ? hex(c) : '#000000' };
    if (s.letterSpacing && s.letterSpacing !== 'normal' && px(s.letterSpacing) !== 0) out.letterSpacing = s.letterSpacing;
    if (s.textTransform && s.textTransform !== 'none') out.transform = s.textTransform;
    return out;
  };

  // The header and footer: the page's own landmarks, or a bar pinned to the top.
  const landmark = (selector, pick) => {
    const all = [...document.querySelectorAll(selector)].filter((el) => visible(el) && el.getBoundingClientRect().width >= vw * 0.5);
    return all.length ? pick(all) : null;
  };
  let header = landmark('header, [role="banner"]', (all) => all.find((el) => box(el).top < 240) || null);
  if (!header) {
    for (const el of document.body ? document.body.querySelectorAll('body > *, body > * > *, body > * > * > *') : []) {
      const s = style(el);
      if ((s.position === 'fixed' || s.position === 'sticky') && visible(el)) {
        const b = box(el);
        if (b.top < 60 && b.height < 240 && b.width >= vw * 0.6) {
          header = el;
          break;
        }
      }
    }
  }
  const footer = landmark('footer, [role="contentinfo"]', (all) => all.filter((el) => !header || !header.contains(el)).pop() || null);

  // The sections: the main content's bands, found by stepping into a wrapper that holds just one.
  const SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'NOSCRIPT', 'TEMPLATE', 'META']);
  const kids = (el) => [...el.children].filter((e) => !SKIP.has(e.tagName) && e !== header && e !== footer && !(header && e.contains(header) && e.contains(footer)) && visible(e));
  let root = document.querySelector('main') || document.body;
  // A wrapper is stepped into, never a band of its own (a section, or a box that paints its own background), unless
  // that band holds bands of its own, as a painted layout around the page's sections does.
  const sized = (e) => {
    const b = box(e);
    return b.height >= 60 && b.width >= vw * 0.5;
  };
  const painted = (el) => el.tagName === 'SECTION' || backdrop(el).el === el || hasPicture(style(el).backgroundImage);
  const within = (el) => {
    let e = el;
    for (let i = 0; i < 8; i++) {
      const k = kids(e);
      if (k.length === 1 && k[0].children.length) e = k[0];
      else return k;
    }
    return kids(e);
  };
  // Whether two of the list are bands one above the other, never side by side (two columns of one hero are one band),
  // whatever else overlaps them (a decoration laid over the whole layout, say).
  const stacked = (list) => {
    let bottom = Infinity;
    for (const b of list.map(box).sort((x, y) => x.top - y.top)) {
      if (b.top >= bottom - 1) return true;
      bottom = Math.min(bottom, b.top + b.height);
    }
    return false;
  };
  for (let i = 0; root && i < 8; i++) {
    const k = kids(root);
    if (k.length === 1 && k[0].children.length && (!painted(k[0]) || stacked(within(k[0]).filter(sized)))) root = k[0];
    else break;
  }
  const bands = root ? kids(root).filter((e) => {
    const b = box(e);
    return b.height >= 60 && b.width >= vw * 0.5 && !(header && (e === header || e.contains(header) || header.contains(e))) && !(footer && (e === footer || footer.contains(e)));
  }).slice(0, 12) : [];

  const surface = (el, role) => {
    const b = box(el);
    const s = style(el);
    const own = gradientOf(s.backgroundImage);
    let back = backdrop(el);
    // A header that paints nothing of its own shows what is under it at the top of the page (a hero, often).
    if (role === 'header' && back.el !== el) {
      const r = el.getBoundingClientRect();
      const under = document.elementsFromPoint(vw / 2, Math.max(0, Math.min(vh - 1, r.top + r.height / 2))).find((e) => !el.contains(e) && !e.contains(el));
      if (under) back = backdrop(under);
    }
    const out = { role, top: b.top, height: Math.round(b.height), background: back.color, dark: luminance(back.p) < 0.2 };
    if (own) out.gradient = own;
    let picture = hasPicture(s.backgroundImage);
    for (const pseudo of ['::before', '::after']) {
      const ps = style(el, pseudo);
      if (ps.content === 'none' || ps.content === 'normal') continue;
      if (hasPicture(ps.backgroundImage)) picture = true;
      const g = gradientOf(ps.backgroundImage);
      const c = solid(ps.backgroundColor, 0.15);
      if ((g || c) && (ps.position === 'absolute' || ps.position === 'fixed')) out.overlay = g ? g.colors.join(' > ') : hex(c) + (c.a < 1 ? ' at ' + Math.round(c.a * 100) + '%' : '');
    }
    if (!picture) {
      const area = b.width * b.height;
      for (const m of [...el.querySelectorAll('img, video, picture, canvas')].slice(0, 24)) {
        const r = m.getBoundingClientRect();
        if (r.width * r.height >= area * 0.4 && visible(m)) {
          picture = true;
          break;
        }
      }
    }
    if (picture) out.image = true;
    const words = [...el.querySelectorAll('h1, h2, h3, p, li, a')].find((t) => visible(t) && text(t, 1));
    if (words) {
      const c = parse(style(words).color);
      if (c) out.text = hex(c);
    }
    const heading = [...el.querySelectorAll('h1, h2, h3')].find((t) => visible(t) && text(t, 1));
    if (heading) out.heading = text(heading, 80);
    if (role === 'header') {
      if (s.position === 'fixed' || s.position === 'sticky') out.pinned = true;
      if (!own && !picture && !solid(s.backgroundColor, 0.1)) out.transparent = true;
    }
    const area = b.width * b.height;
    if (own) own.colors.forEach((c) => note(c, 'gradient', area / own.colors.length));
    else note(back.color, role === 'section' ? 'surface' : role, area);
    if (out.text) note(out.text, 'text on ' + role, 1);
    return out;
  };
  const surfaces = [];
  if (header) surfaces.push(surface(header, 'header'));
  bands.forEach((el, i) => surfaces.push(surface(el, i === 0 && box(el).top < vh * 1.2 ? 'hero' : 'section')));
  if (footer) surfaces.push(surface(footer, 'footer'));

  // Type: the running text most of the page's words are set in (by their colour), and the first of each heading level.
  const paragraphs = [...document.querySelectorAll('p, li')].slice(0, 400).filter((p) => visible(p) && text(p, 200).length >= 20);
  const inks = new Map();
  for (const p of paragraphs) {
    const c = parse(style(p).color);
    if (c) inks.set(hex(c), (inks.get(hex(c)) || 0) + text(p, 400).length);
  }
  const ink = [...inks.entries()].sort((a, b) => b[1] - a[1])[0];
  const bodyEl = (ink && paragraphs.find((p) => { const c = parse(style(p).color); return c && hex(c) === ink[0]; })) || document.body;
  const body = bodyEl ? setIn(bodyEl) : null;
  const headings = {};
  for (const level of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) {
    const all = [...document.querySelectorAll(level)].filter(visible);
    if (!all.length) continue;
    headings[level] = Object.assign(setIn(all[0]), { count: all.length, sample: text(all[0], 60) });
    note(headings[level].color, 'heading', 2000 * all.length);
  }
  const loaded = [...new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/^["']|["']$/g, '')))].slice(0, 12);

  // Filled buttons and calls to action, by the area they cover; and the colour of other links.
  const buttons = new Map();
  const links = new Map();
  for (const el of [...document.querySelectorAll('a, button, input[type="submit"], input[type="button"], [role="button"]')].slice(0, 600)) {
    if (!visible(el)) continue;
    const s = style(el);
    const r = el.getBoundingClientRect();
    const fill = solid(s.backgroundColor, 0.6);
    const under = el.parentElement ? backdrop(el.parentElement).color : '#ffffff';
    if (fill && hex(fill) !== under && r.width >= 40 && r.height >= 24 && r.height <= 140 && r.width <= vw * 0.6) {
      const key = hex(fill);
      const b = buttons.get(key) || { background: key, text: hex(parse(s.color) || { r: 0, g: 0, b: 0 }), radius: s.borderRadius, weight: 0, sample: text(el, 40) };
      if (s.borderStyle !== 'none' && px(s.borderWidth) > 0 && parse(s.borderColor)) b.border = s.borderWidth + ' ' + hex(parse(s.borderColor));
      b.weight += r.width * r.height;
      buttons.set(key, b);
      note(key, 'button', r.width * r.height * 4);
      continue;
    }
    // A link in the words of the page, not in its menus.
    if (el.tagName === 'A' && el.closest('p, li, dd, td, blockquote') && !el.closest('nav') && !(header && header.contains(el)) && !(footer && footer.contains(el))) {
      const c = parse(s.color);
      if (c) links.set(hex(c), (links.get(hex(c)) || 0) + 1);
    }
  }
  const page = backdrop(document.body || document.documentElement);
  note(page.color, 'page background', vw * vh);
  if (body) note(body.color, 'text', 20000);
  const byWeight = (m) => [...m.values()].sort((a, b) => b.weight - a.weight);
  const topLink = [...links.entries()].sort((a, b) => b[1] - a[1])[0];
  if (topLink) note(topLink[0], 'link', 4000 * topLink[1]);
  const chromatic = (h) => chroma(fromHex(h)) > 0.16;
  const buttonList = byWeight(buttons);
  const ranked = byWeight(palette);
  const primary = (buttonList.find((b) => chromatic(b.background)) || {}).background || [...links.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]).find(chromatic) || Object.values(headings).map((h) => h.color).find(chromatic) || (ranked.find((e) => chromatic(e.color)) || {}).color || null;
  const accent = primary ? (ranked.find((e) => chromatic(e.color) && distance(fromHex(e.color), fromHex(primary)) > 60) || {}).color || null : null;
  // Bounded here, before the browser hands it over: no text of the page's crosses longer than 200 characters.
  const bound = (v, depth) => {
    if (typeof v === 'string') return v.slice(0, 200);
    if (typeof v !== 'object' || v === null) return v;
    if (depth <= 0) return undefined;
    if (Array.isArray(v)) return v.slice(0, 16).map((x) => bound(x, depth - 1));
    const out = {};
    for (const k of Object.keys(v).slice(0, 24)) out[k] = bound(v[k], depth - 1);
    return out;
  };
  return bound({
    title: (document.title || '').trim().slice(0, 120),
    lang: document.documentElement.lang || undefined,
    page: { width: vw, height: document.documentElement.scrollHeight, revealed: 0 },
    colors: { background: page.color, text: body ? body.color : '#000000', primary, accent, links: topLink ? topLink[0] : null, palette: ranked.slice(0, 10).map((e) => ({ color: e.color, roles: [...e.roles].slice(0, 4) })) },
    fonts: { loaded, body: body ? body.family : '', headings: (headings.h1 || headings.h2 || headings.h3 || {}).family || '' },
    type: { body, headings },
    surfaces,
    buttons: buttonList.slice(0, 4).map(({ weight, ...b }) => b)
  }, 6);
})()`;

class Stop extends Error {
  constructor(
    readonly reason: WebsiteInspectionFailure,
    message: string
  ) {
    super(message);
  }
}

/** Requests the page waits on before it is read: what a stream holds open (video, a socket) never settles. */
const AWAITED = new Set(['Document', 'Stylesheet', 'Image', 'Font', 'Script', 'XHR', 'Fetch']);

/** The width and height of a baseline or progressive JPEG, from its first frame header, or null. */
export function jpegSize(b: Buffer): { width: number; height: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    // The image data, or its end, comes before any frame header.
    if (marker === 0xda || marker === 0xd9) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      i += 2;
      continue;
    }
    const length = b.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > b.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 8) return null;
      const size = { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      return size.width > 0 && size.height > 0 ? size : null;
    }
    i += 2 + length;
  }
  return null;
}

/** Why a document that never arrived did not, from the browser's error. */
function failedOpening(errorText: string, url: string): Stop {
  if (/ERR_BLOCKED_BY_CLIENT|ERR_SOCKS|ERR_PROXY|ERR_TUNNEL|ERR_ACCESS_DENIED|ERR_UNSAFE_PORT|ERR_DISALLOWED_URL_SCHEME/.test(errorText))
    return new Stop('blocked', `The page at ${url} was refused (${errorText}).`);
  if (/ERR_TIMED_OUT/.test(errorText)) return new Stop('timeout', `The site took too long to answer (${errorText}).`);
  return new Stop('unreachable', `The page could not be opened (${errorText}).`);
}

/** Inspect the page at `url` through the DevTools session `page`: its design, and a picture of it unless told not to. */
export async function inspectWebsitePage(page: CdpPage, url: string, opts: WebsiteInspectionOptions = {}): Promise<WebsitePageResult> {
  const pending = new Set<string>();
  let lastActivity = Date.now();
  let mainFrame = '';
  let docRequest = '';
  let doc: { status: number; url: string; mimeType: string } | null = null;
  let docFailed: string | null = null;
  /** When the document's answer arrived, and whether it then stopped part way. */
  let docAt = 0;
  let docCut = false;
  let ready = false;
  let loaded = false;
  let failedAssets = 0;
  let wake: (() => void) | null = null;
  const poke = () => {
    lastActivity = Date.now();
    wake?.();
  };
  const stopListening = page.listen((method, p) => {
    const id = String(p.requestId ?? '');
    switch (method) {
      case 'Network.requestWillBeSent': {
        if (p.type === 'Document' && p.frameId === mainFrame && !docRequest) docRequest = id;
        if (AWAITED.has(String(p.type))) pending.add(id);
        break;
      }
      case 'Network.responseReceived': {
        const r = p.response as { status: number; url: string; mimeType?: string };
        if (id === docRequest) {
          doc = { status: r.status, url: r.url, mimeType: String(r.mimeType ?? '') };
          docAt = Date.now();
        } else if (r.status >= 400) failedAssets++;
        break;
      }
      case 'Network.loadingFinished':
        pending.delete(id);
        break;
      case 'Network.loadingFailed':
        pending.delete(id);
        if (id === docRequest && !doc) docFailed = String(p.errorText ?? 'net::ERR_FAILED');
        else if (id === docRequest) docCut = true;
        else if (p.canceled !== true) failedAssets++;
        break;
      case 'Page.domContentEventFired':
        if (doc) ready = true;
        break;
      case 'Page.loadEventFired':
        if (doc) ready = loaded = true;
        break;
      default:
        return;
    }
    poke();
  });

  const started = Date.now();
  const deadline = started + (opts.timeoutMs ?? INSPECT_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const ended = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Stop('timeout', 'The page took too long to load.')), Math.max(0, deadline - Date.now()));
    onAbort = () => reject(new Stop('stopped', 'The inspection was stopped.'));
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener('abort', onAbort, { once: true });
  });
  ended.catch(() => undefined);
  const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, ended]);
  /** Wait until `done` holds or `ms` pass, looking again on every event of the page and every 50 ms. */
  const until = async (done: () => boolean, ms = Infinity) => {
    let tick: ReturnType<typeof setInterval> | undefined;
    const by = Date.now() + ms;
    try {
      await race(
        new Promise<void>((resolve) => {
          const look = () => void ((done() || Date.now() >= by) && resolve());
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
  let world = 0;
  const evaluate = async <T>(expression: string): Promise<T> => {
    const r = (await race(
      page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...(world ? { contextId: world } : {}) })
    )) as { result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    if (r.exceptionDetails)
      throw new Stop(
        'failed',
        `The page could not be read: ${r.exceptionDetails.exception?.description?.split('\n')[0] ?? r.exceptionDetails.text ?? 'it threw an error'}.`
      );
    return r.result?.value as T;
  };

  try {
    await race(page.send('Page.enable'));
    await race(page.send('Network.enable'));
    await race(page.send('Network.setCacheDisabled', { cacheDisabled: true }));
    await race(
      page.send('Emulation.setDeviceMetricsOverride', { width: VIEW_WIDTH, height: VIEW_HEIGHT, deviceScaleFactor: 1, mobile: false })
    );
    await race(page.send('Emulation.setScrollbarsHidden', { hidden: true }));
    await race(page.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_DIALOGS }));
    const tree = (await race(page.send('Page.getFrameTree'))) as { frameTree: { frame: { id: string } } };
    mainFrame = tree.frameTree.frame.id;
    const nav = (await race(page.send('Page.navigate', { url }))) as { errorText?: string };
    if (nav.errorText) throw failedOpening(nav.errorText, url);
    // The document's answer first, which a slow site may take the whole allowance to give.
    await until(() => !!doc || !!docFailed);
    if (docFailed) throw failedOpening(docFailed, url);
    const d = doc as { status: number; url: string; mimeType: string } | null;
    if (!d) throw new Stop('unreachable', 'The site sent no page.');
    if (d.status < 200 || d.status >= 300) throw new Stop('status', `The site answered ${d.status} for ${d.url}.`);
    if (!/^(text\/html|application\/xhtml\+xml)$/i.test(d.mimeType))
      throw new Stop('not-html', `${d.url} is not a web page (${d.mimeType || 'unknown type'}).`);
    const notes: string[] = [];
    // Then, from its arrival, the page's own loading: a script that holds the rest of it back is waited for only so long.
    const arrived = docAt || Date.now();
    const loadMs = opts.loadMs ?? LOAD_MS;
    await until(() => ready || docCut, Math.max(0, loadMs - (Date.now() - arrived)));
    await until(() => loaded || docCut, Math.max(0, loadMs - (Date.now() - arrived)));
    const isolated = (await race(
      page.send('Page.createIsolatedWorld', { frameId: mainFrame, worldName: 'siteorigin-inspect', grantUniveralAccess: false })
    )) as { executionContextId: number };
    world = isolated.executionContextId;
    const revealed = await evaluate<number>(SETTLE);
    await until(() => pending.size === 0 && Date.now() - lastActivity >= QUIET_MS, SETTLE_MS);
    // Said as the page stands once settled, as it is read.
    if (docCut) notes.push('The page stopped arriving part way; it was read as far as it came.');
    else if (!loaded) notes.push('The page had not finished loading; it was read as it stood.');
    if (failedAssets) notes.push(`${failedAssets} of the page’s files could not be loaded or were refused.`);
    const design = readWebsiteDesign(await evaluate<unknown>(DESIGN));
    if (!design) throw new Stop('failed', 'The page’s design could not be read.');
    design.page.revealed = Math.round(Number(revealed) || 0);
    if (design.page.revealed < design.page.height)
      notes.push(`The page is ${design.page.height} px tall; it was scrolled through to ${design.page.revealed} px.`);
    let picture: WebsitePicture | null = null;
    if (opts.picture !== false) {
      try {
        picture = await pictureOf(page, race, design.page.height);
        if (!picture) notes.push('The picture of the page came out too large to attach.');
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        notes.push(
          e instanceof Stop && e.reason === 'timeout' ? 'There was no time left to picture the page.' : 'The page could not be pictured.'
        );
      }
    }
    return { ok: true, url: d.url, status: d.status, design, picture, notes };
  } catch (e) {
    if (e instanceof Stop)
      return { ok: false, reason: e.reason, message: e.message, ...(doc ? { url: (doc as { url: string }).url } : {}) };
    return { ok: false, reason: 'failed', message: `The page could not be inspected: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    clearTimeout(timer);
    if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
    wake = null;
    stopListening();
  }
}

/**
 * The page from the top, as far as PICTURE_PAGE_HEIGHT, as a JPEG no larger than PICTURE_MAX_WIDTH by
 * PICTURE_MAX_HEIGHT pixels and PICTURE_MAX_BYTES: taken again smaller and coarser once when the first is too large,
 * and null when that is too.
 */
async function pictureOf(page: CdpPage, race: <T>(p: Promise<T>) => Promise<T>, height: number): Promise<WebsitePicture | null> {
  const shows = Math.max(1, Math.min(Math.ceil(height), PICTURE_PAGE_HEIGHT));
  // A hair under the limits, so rounding the picture's size never takes it a pixel past them.
  const fit = Math.min(PICTURE_MAX_WIDTH / VIEW_WIDTH, PICTURE_MAX_HEIGHT / shows) * 0.998;
  for (const [scale, quality] of [
    [fit, 65],
    [fit * 0.75, 45]
  ]) {
    const shot = (await race(
      page.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality,
        captureBeyondViewport: true,
        fromSurface: true,
        clip: { x: 0, y: 0, width: VIEW_WIDTH, height: shows, scale }
      })
    )) as { data: string };
    const jpeg = Buffer.from(shot.data, 'base64');
    const size = jpegSize(jpeg);
    if (!size) throw new Stop('failed', 'The picture could not be read.');
    if (jpeg.length <= PICTURE_MAX_BYTES && size.width <= PICTURE_MAX_WIDTH && size.height <= PICTURE_MAX_HEIGHT)
      return { mediaType: 'image/jpeg', data: shot.data, width: size.width, height: size.height, bytes: jpeg.length, shows };
  }
  return null;
}
