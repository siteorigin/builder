// ---------------------------------------------------------------------------
// Layout inspection (no screenshots; structural and geometric evidence only)
// ---------------------------------------------------------------------------

import { findingDesc } from './readability.js';
import { scopeTag } from './inspect.js';

/** Waits for `promise`, or until `deadline` (a Date.now() time), whichever comes first. */
function until(deadline, promise) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    promise.then(done, done);
  });
}

/** Resolves when the image has loaded or failed, removing both of its listeners. */
function imageDone(img) {
  return new Promise((resolve) => {
    const end = () => {
      img.removeEventListener('load', end);
      img.removeEventListener('error', end);
      resolve();
    };
    img.addEventListener('load', end);
    img.addEventListener('error', end);
    if (img.complete) end();
  });
}

/** Resolves when fonts are ready and images have loaded (or failed), or at `deadline` at the latest. */
/**
 * Resolves once the page is as wide as the editor made its frame, `width` CSS pixels, or at `deadline`. The frame's new
 * width reaches the page a moment after it is set (half a second on a busy Windows machine): measured before then, the
 * page would be measured at the width it had. The frame is drawn in whole device pixels, so at a fractional scale
 * (125%: 437 CSS pixels are 546.25) the page is the width either side of the one asked for.
 */
export function atWidth(width, deadline) {
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) return Promise.resolve();
  const scale = window.devicePixelRatio || 1;
  const near = new Set([Math.floor(width * scale), Math.ceil(width * scale)].map((d) => Math.round(d / scale)));
  return new Promise((resolve) => {
    const check = () => {
      if (!near.has(window.innerWidth) && Date.now() < deadline) return;
      clearInterval(timer);
      window.removeEventListener('resize', check);
      resolve();
    };
    const timer = setInterval(check, 50);
    window.addEventListener('resize', check);
    check();
  });
}

/**
 * Waits for the page's images, then its web fonts, then a frame (and, with `animations`, any finite animation under
 * way); says how long each took (ms: `frame` is the last), for the editor's timing marks.
 */
/**
 * The first screen as it shows once it is drawn (#1766): each image in view, and each background an element in view
 * paints, loaded (or failed) and decoded, each font being loaded settled, and two frames painted, or `deadline` passed.
 * The editor waits for it before this page takes the place of the picture kept of it, so nothing on the picture goes
 * missing for a moment as the page takes over. Unlike `settled`, it changes nothing about how the page loads, and waits
 * on nothing below the screen: an image there is left waiting, and so are the fonts' `ready`, which waits for the whole
 * document to load.
 */
export async function firstScreenShown(deadline) {
  const inView = (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  // A frame first, so what the editor's commands just changed (Edit, the revealed item) is laid out.
  await until(deadline, new Promise((r) => requestAnimationFrame(r)));
  const shown = [...document.images].filter((i) => inView(i.getBoundingClientRect()));
  const backgrounds = new Set();
  // Of the pictures an image-set() offers, the one the page fetched, which is the one it paints.
  const fetched = new Set(performance.getEntriesByType('resource').map((e) => e.name));
  // The root and the body paint the whole screen's background.
  for (const el of document.querySelectorAll('*')) {
    if (el !== document.documentElement && el !== document.body && ![...el.getClientRects()].some(inView)) continue;
    for (const pseudo of [null, '::before', '::after']) {
      const style = getComputedStyle(el, pseudo);
      if (pseudo && (style.content === 'none' || style.content === 'normal')) continue;
      const bg = style.backgroundImage;
      if (!bg || bg === 'none') continue;
      const urls = [...bg.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)\s*(?:([\d.]+)x)?/g)].map((m) => ({
        src: new URL(m[2], document.baseURI).href,
        x: Number(m[3] || 1)
      }));
      if (!bg.includes('image-set(')) for (const u of urls) backgrounds.add(u.src);
      else {
        // The one fetched, or, still on its way, the one this screen's ratio picks: the smallest at least as sharp,
        // or the sharpest there is.
        const done = urls.filter((u) => fetched.has(u.src));
        const sharp = urls.filter((u) => u.x >= devicePixelRatio).sort((a, b) => a.x - b.x);
        const pick = done.length ? done : sharp.length ? [sharp[0]] : urls.sort((a, b) => b.x - a.x).slice(0, 1);
        for (const u of pick) backgrounds.add(u.src);
      }
    }
  }
  const decodes = (img) => (img.currentSrc || img.src ? img.decode().catch(() => undefined) : undefined);
  await until(deadline, Promise.all(shown.filter((i) => !i.complete).map(imageDone)));
  await until(
    deadline,
    Promise.all([
      ...shown.map(decodes),
      ...[...backgrounds].map((src) => {
        const img = new Image();
        img.src = src;
        return decodes(img);
      }),
      ...(document.fonts ? [...document.fonts].filter((f) => f.status === 'loading').map((f) => f.loaded.catch(() => undefined)) : [])
    ])
  );
  await until(deadline, new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}
export async function settled(deadline, animations = false) {
  const t0 = performance.now();
  // Asked for first: the browser can hold this until the page has loaded, which waits for its images.
  const fonts = document.fonts ? document.fonts.ready : Promise.resolve();
  // Hydration or an update can replace images while earlier ones load, so look again until none is pending.
  for (let round = 0; round < 3 && Date.now() < deadline; round++) {
    // The inspection frame is never scrolled, so lazy images would otherwise never start loading.
    for (const img of document.images) if (img.loading === 'lazy') img.loading = 'eager';
    // The switch starts each request on a later task; until then a deferred image can look finished.
    await new Promise((r) => setTimeout(r, 0));
    const pending = [...document.images].filter((i) => !i.complete);
    if (!pending.length) break;
    await until(deadline, Promise.all(pending.map(imageDone)));
  }
  const t1 = performance.now();
  await until(deadline, fonts);
  const t2 = performance.now();
  // The final layout, once what changes it has arrived: two frames. A page check (`animations`) also lets any entrance
  // or transition under way end where the page comes to rest (measured part way, a box sliding in would read as
  // overflow), and waits two frames more, in which a step one sets off as it ends has started, and so on. One that never
  // ends (a spinner) or waits to be started (an entrance below the screen) is not waited for. A preview sized as it
  // shows (Insert, the Inspector) asks again every moment and takes only the latest answer, so it is not held up.
  const frames = () => until(deadline, new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  for (let round = 0; round < 4; round++) {
    await frames();
    if (!animations) break;
    const ending =
      typeof document.getAnimations === 'function'
        ? document.getAnimations().filter((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming?.().endTime))
        : [];
    if (!ending.length || Date.now() >= deadline) break;
    await until(deadline, Promise.all(ending.map((a) => a.finished.catch(() => undefined))));
  }
  const t3 = performance.now();
  return { images: Math.round(t1 - t0), fonts: Math.round(t2 - t1), frame: Math.round(t3 - t2) };
}

/**
 * The pictures the page holds loaded, and the pixels of the files it chose for them, for the editor's timing marks
 * (scripts/perf). A picture offered at several widths (a srcset of width descriptors, its own or a <picture>'s
 * sources) is as wide as the candidate it chose says; any other is its natural size.
 */
export function picturesHeld() {
  let pictures = 0;
  let pixels = 0;
  for (const img of document.images) {
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) continue;
    let width = img.naturalWidth;
    const sets = [img.getAttribute('srcset')];
    if (img.parentElement && img.parentElement.tagName === 'PICTURE')
      for (const s of img.parentElement.querySelectorAll('source')) sets.push(s.getAttribute('srcset'));
    for (const set of sets)
      for (const candidate of String(set || '').split(',')) {
        const [url, descriptor] = candidate.trim().split(/\s+/);
        if (!url || !/^\d+w$/.test(descriptor || '')) continue;
        try {
          if (new URL(url, location.href).href === img.currentSrc) width = parseInt(descriptor, 10);
        } catch {
          // An address that cannot be read names no file this picture chose.
        }
      }
    // Its shape from its width and height when it has them (as a library picture does): the natural size of a copy
    // chosen by width is rounded to whole CSS pixels.
    const w = Number(img.getAttribute('width'));
    const h = Number(img.getAttribute('height'));
    const ratio = w > 0 && h > 0 ? h / w : img.naturalHeight / img.naturalWidth;
    pictures++;
    pixels += width * Math.round(width * ratio);
  }
  return { pictures, pixels };
}

/**
 * The image's address as an author would recognise it: the path on this site, or the address elsewhere. An
 * inline image's address is its whole content, so it is named, never sent (it could exceed a message's size).
 */
export function imagePath(url) {
  if (/^(data|blob):/i.test(url)) return 'an inline image';
  try {
    const u = new URL(url, location.href);
    return (u.origin === location.origin ? decodeURI(u.pathname) : u.href).slice(0, 300);
  } catch {
    return String(url).slice(0, 300);
  }
}

/**
 * Requests the image again in a fresh element: true when it loads, false when the request fails or the file is
 * not an image, null when it is still loading at `deadline`. (Load events, not decode(): a hidden measuring frame
 * does not render, so decode() may never settle there.)
 */
function probe(url, deadline) {
  return new Promise((resolve) => {
    const img = new Image();
    const finish = (v) => {
      clearTimeout(timer);
      img.onload = img.onerror = null;
      if (v === null) img.removeAttribute('src');
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), Math.max(0, deadline - Date.now()));
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = url;
  });
}

/**
 * Every image on the page, each with an outcome: loaded; failed (its file could not be loaded, confirmed by
 * requesting it again); or unverified (still loading when the check ran out of time, which says nothing about
 * the site). An image whose element shows nothing but whose file loads when requested again counts as loaded:
 * the measuring frame missed it, not the site.
 */
export async function imageReport(deadline, within = null) {
  // sources: the address each image was given (not the variant chosen), so the editor can tell a load that
  // shows an image the page no longer has. They cover the whole page even when only some elements are measured
  // (`within`), whose images alone are counted and checked.
  const summary = { total: 0, loaded: 0, failed: 0, unverified: 0, failedFiles: [], sources: [] };
  const issues = [];
  const checks = [];
  for (const img of document.querySelectorAll('img')) {
    const url = img.currentSrc || img.getAttribute('src') || '';
    if (!url) continue;
    if (summary.sources.length < 200) summary.sources.push(imagePath(img.getAttribute('src') || url));
    if (within && !within(img)) continue;
    summary.total++;
    if (img.complete && img.naturalWidth > 0) {
      summary.loaded++;
      continue;
    }
    // Which elements asked for it is in, as the page was when it was asked for.
    const tag = scopeTag(img, within);
    checks.push(
      probe(url, deadline).then((ok) => {
        const path = imagePath(url);
        if (ok === true) summary.loaded++;
        else if (ok === false) {
          summary.failed++;
          if (summary.failedFiles.length < 10) summary.failedFiles.push(path.slice(path.lastIndexOf('/') + 1) || path);
          const d = findingDesc(img);
          issues.push({ kind: 'broken-image', ...(d ? { desc: d } : {}), ...tag, message: `Image ${path} failed to load.` });
        } else {
          summary.unverified++;
          issues.push({
            kind: 'image-unverified',
            message: `Image ${path} was still loading when the check ran out of time, so it could not be checked. This is not a problem with the site.`
          });
        }
      })
    );
  }
  await Promise.all(checks);
  return { summary, issues };
}

/**
 * In an isolated component preview (one component on a page of its own, see @shared/component-preview): whether it
 * rendered, why not, the box it fills and the text it shows; undefined on a page of the site.
 */
export function previewState() {
  const p = window.__siteoriginPreview;
  if (!p || typeof p !== 'object') return undefined;
  const out = { key: String(p.key || ''), mounted: p.mounted === true };
  if (p.error) out.error = String(p.error).slice(0, 2000);
  // A part that threw, the rest on the page around it.
  if (p.noted === true) out.noted = true;
  // Everything the component puts on the page: its boxes, and text with no box of its own, looking through wrappers
  // that take no box (a code component's, and any it has inside).
  let bounds = null;
  const add = (r) => {
    if (!r || (!r.width && !r.height)) return;
    if (!bounds) bounds = { x: r.x, y: r.y, width: r.width, height: r.height };
    else {
      const x2 = Math.max(bounds.x + bounds.width, r.x + r.width);
      const y2 = Math.max(bounds.y + bounds.height, r.y + r.height);
      bounds.x = Math.min(bounds.x, r.x);
      bounds.y = Math.min(bounds.y, r.y);
      bounds.width = x2 - bounds.x;
      bounds.height = y2 - bounds.y;
    }
  };
  const visit = (node) => {
    for (const child of Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes').get.call(node)) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (!child.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(child);
        add(range.getBoundingClientRect());
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (getComputedStyle(child).display === 'contents') visit(child);
        else add(Element.prototype.getBoundingClientRect.call(child));
      }
    }
  };
  const main = document.getElementById('main');
  // Markup whose own properties are hidden (a form's named controls) leaves the bounds or text unknown, never the
  // preview unreported.
  try {
    if (main) visit(main);
  } catch {
    bounds = null;
  }
  out.bounds = bounds;
  // What it says, as a reader would read it: evidence of the sample values without a picture of them.
  let text = '';
  try {
    text = main
      ? String(main.innerText || '')
          .trim()
          .replace(/\s+/g, ' ')
      : '';
  } catch {
    text = '';
  }
  out.text = text.length > 1000 ? text.slice(0, 999) + '…' : text;
  return out;
}
