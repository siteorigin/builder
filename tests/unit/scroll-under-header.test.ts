/**
 * An element the editor asks the page to show lands clear of the site's header that stays at the top (issue #4173):
 * its top edge, its outline and the Add button on that edge below the header, with a little room, wherever the page
 * can scroll that far. The real preview bridge, in a real browser frame with smooth scrolling, on a page taller than
 * the frame, with the header published (`--so-header-offset`, as Foundation's does), only styled sticky or fixed, or
 * not there at all, which scrolls as it always has.
 */
import { existsSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HEADER = 72;
type Kind = 'published' | 'sticky' | 'fixed' | 'none';
/** How far down the frame each kind of header reaches: one published past its own box (a shadow under it), one only
 *  styled sticky at the top, and one fixed a little below the frame's top edge. */
const REACH: Record<Kind, number> = { published: 84, sticky: HEADER, fixed: HEADER + 6, none: 0 };
const FRAME_H = 600;
/** The Add button on an edge keeps its centre this far from a header, in the editor's pixels (lib/add-place's CLEAR). */
const ADD_CLEAR = 19;
/** "A little space": no more than this past the header, in the editor's pixels, so the element's top stays near it. */
const ROOM = 48;
/** The room the bridge keeps under a header, in the editor's pixels. */
const KEPT = 24;

// `story` fits the frame but not the part of it below the header.
const HEIGHTS: Record<string, number> = { hero: 500, about: 450, clients: 900, faq: 500, story: 580, contact: 450, footer: 300 };
const section = (node: string) =>
  node === 'clients'
    ? `<section id="clients" data-so-ctx="page:p" data-so-node="clients" style="height:${HEIGHTS.clients}px">Client notes` +
      `<article id="card" data-so-ctx="page:p|clients" data-so-node="card" data-so-items="c1" style="height:520px;margin-top:200px">Card</article></section>`
    : `<section id="${node}" data-so-ctx="page:p" data-so-node="${node}" style="height:${HEIGHTS[node]}px">${node}</section>`;
const frameFor = (kind: Kind) => {
  const published = kind === 'published' ? ` style="--so-header-offset:${REACH.published}px"` : '';
  const position = kind === 'fixed' ? 'position:fixed;top:6px;left:0;right:0' : 'position:sticky;top:0';
  const header = kind === 'none' ? '' : `<header id="bar" style="${position};z-index:5;height:${HEADER}px;background:#fff">Studio</header>`;
  // The browser's own scroll anchoring is off, so what moves the page is the bridge (or the test) alone.
  return `<!doctype html><html${published}><head><style>
html{overflow-anchor:none}body{margin:0;font:16px/20px sans-serif${kind === 'fixed' ? `;padding-top:${REACH.fixed}px` : ''}}
section,article{box-sizing:border-box;margin:0;display:block}
</style></head><body>${header}<main id="main">${Object.keys(HEIGHTS).map(section).join('')}</main>
<script type="module" src="/bridge.js"></script></body></html>`;
};

const HOST = `<!doctype html><title>host</title><body style="margin:0">
<iframe name="so-test" src="/frame/published" style="width:900px;height:${FRAME_H}px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload) => frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type, payload }, '*');
</script>`;

const sel = (node: string) => ({ ctx: 'page:p', node, items: '' });
/** Longer than a smooth scroll of the frame takes, and the bridge's wait for the page to stop scrolling. */
const SCROLLED_MS = 1200;

describe.skipIf(!browserInstalled)('showing an element clear of the header that stays at the top', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;
  let kind: Kind = 'published';

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage({ reducedMotion: 'no-preference' });
    const origin = 'http://header.test';
    await page.route(`${origin}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (path.startsWith('/frame/')) return route.fulfill({ contentType: 'text/html', body: frameFor(path.slice(7) as Kind) });
      return route.fulfill({ contentType: 'text/html', body: HOST });
    });
    await page.goto(`${origin}/`);
    await page.waitForFunction(`window.replies.some((m) => m.type === 'ready')`);
  }, 20000);

  afterAll(async () => {
    await browser?.close();
  });

  /** Waits two frames in the page, so a command's effects and the next outline report have landed. */
  const settle = () =>
    page.frames()[1].evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))))`);
  const send = async (type: string, payload: unknown) => {
    await page.evaluate(`window.post(${JSON.stringify(type)}, ${JSON.stringify(payload)})`);
    await settle();
  };
  const inFrame = <T>(code: string) => page.evaluate<T>(`(() => { const win = frames[0]; const doc = win.document; ${code} })()`);
  const scrollY = () => inFrame<number>(`return win.scrollY;`);
  const scrolled = async () => {
    await page.waitForTimeout(SCROLLED_MS);
    await settle();
  };
  /** Where the element `id` is in the frame. */
  const box = (id: string) =>
    inFrame<{ top: number; bottom: number }>(
      `const r = doc.getElementById('${id}').getBoundingClientRect(); return { top: r.top, bottom: r.bottom };`
    );
  /** Puts the element's top `at` pixels down the frame, at once. */
  const placeAt = (id: string, at: number) =>
    inFrame(`win.scrollTo({ top: doc.getElementById('${id}').getBoundingClientRect().top + win.scrollY - ${at}, behavior: 'instant' });`);
  /** Loads the frame with the header `next`, waiting for its bridge to be ready. */
  const load = async (next: Kind) => {
    kind = next;
    await page.evaluate(`window.replies = []; document.querySelector('iframe').src = '/frame/${next}';`);
    await page.waitForFunction(`window.replies.some((m) => m.type === 'ready')`);
  };
  /** The element's top is past the header, by room for the Add button on its edge and not much more, at zoom `scale`. */
  const clearOfHeader = async (id: string, scale = 1) => {
    const { top } = await box(id);
    expect(top).toBeGreaterThanOrEqual(REACH[kind] + ADD_CLEAR / scale);
    expect(top).toBeLessThanOrEqual(REACH[kind] + ROOM / scale);
  };
  /** Notes where the page is each time it scrolls, until `scrolls` reads them back. */
  const noteScrolls = () => inFrame(`win.__ys = []; win.onscroll = () => win.__ys.push(win.scrollY);`);
  const scrolls = () => inFrame<number[]>(`win.onscroll = null; return win.__ys;`);

  const use = async (next: Kind) => {
    if (kind !== next) await load(next);
  };

  beforeEach(async () => {
    // Ends any hold from the test before, as the author scrolling would.
    await inFrame(`win.dispatchEvent(new win.WheelEvent('wheel', { deltaY: 1 })); win.scrollTo({ top: 0, behavior: 'instant' });`);
    await send('mode', { mode: 'edit' });
    await send('chromeScale', { scale: 1 });
    await send('reveal', { target: null });
    await send('track', { selected: null, hovered: null });
    await settle();
  });

  it('shows a section taller than the frame from Layers with its top below a published header', async () => {
    await use('published');
    await send('track', { selected: sel('clients'), hovered: null });
    await noteScrolls();
    await send('scrollTo', { desc: sel('clients'), show: true });
    await scrolled();
    await clearOfHeader('clients');
    // Kept there while the page settles, not put back under the header.
    const at = await scrollY();
    await page.waitForTimeout(600);
    expect(await scrollY()).toBe(at);
    // The browser's own smooth scroll took it there, never put right afterwards, and the padding it scrolled with is gone.
    const ys = await scrolls();
    expect(ys.length).toBeGreaterThan(3);
    expect(ys.every((y, i) => i === 0 || y >= ys[i - 1])).toBe(true);
    expect(await inFrame<number>(`return doc.adoptedStyleSheets.length;`)).toBe(0);
  });

  it('lands it there with the browser’s own scroll alone, nothing put right afterwards', async () => {
    await use('published');
    // Centred in the room below the header, and from its top, one too tall for it. The author's wheel ends the hold
    // as the scroll starts: where the page ends up is where the browser's own scroll took it.
    for (const [node, top] of [
      ['about', (REACH.published + KEPT + FRAME_H - HEIGHTS.about) / 2],
      ['clients', REACH.published + KEPT]
    ] as const) {
      await inFrame(`win.scrollTo({ top: 0, behavior: 'instant' });`);
      await send('track', { selected: sel(node), hovered: null });
      await send('scrollTo', { desc: sel(node), show: true });
      await inFrame(`win.dispatchEvent(new win.WheelEvent('wheel', { deltaY: 1 }));`);
      await scrolled();
      expect(Math.round((await box(node)).top)).toBe(Math.round(top));
    }
  });

  it('leaves a shown section where it shows once the header has gone, without keeping room for it', async () => {
    await use('published');
    await send('track', { selected: sel('about'), hovered: null });
    await send('scrollTo', { desc: sel('about'), show: true });
    await scrolled();
    try {
      // The header hides as the page settles, and an image above shrinks: the section rises to where nothing covers it.
      await inFrame(
        `doc.documentElement.style.setProperty('--so-header-offset', '0px'); doc.getElementById('bar').style.visibility = 'hidden';
         doc.getElementById('hero').style.height = '${HEIGHTS.hero - 40}px';`
      );
      const at = await scrollY();
      const top = (await box('about')).top;
      await page.waitForTimeout(600);
      await settle();
      expect(await scrollY()).toBe(at);
      expect((await box('about')).top).toBe(top);
    } finally {
      await inFrame(
        `doc.documentElement.style.setProperty('--so-header-offset', '${REACH.published}px'); doc.getElementById('bar').style.visibility = '';
         doc.getElementById('hero').style.height = '${HEIGHTS.hero}px';`
      );
    }
  });

  it('puts a shown section back clear of the header when the page above it changes', async () => {
    await use('published');
    await send('track', { selected: sel('clients'), hovered: null });
    await send('scrollTo', { desc: sel('clients'), show: true });
    await scrolled();
    // An image above it turns out smaller than its space: the section rises under the header.
    await inFrame(`doc.getElementById('about').style.height = '250px';`);
    await expect.poll(async () => (await box('clients')).top, { timeout: 2000 }).toBeGreaterThanOrEqual(REACH.published + ADD_CLEAR);
    await clearOfHeader('clients');
    await inFrame(`doc.getElementById('about').style.height = '${HEIGHTS.about}px';`);
  });

  it('settles on one place under a header that shows only once the page is scrolled down', async () => {
    await use('published');
    // The site's header publishes what it covers only past 1000px down the page, as one that slides in might.
    await inFrame(
      `win.__offset = () => doc.documentElement.style.setProperty('--so-header-offset', win.scrollY >= 1000 ? '${REACH.published}px' : '0px');
       win.addEventListener('scroll', win.__offset); win.__offset();`
    );
    try {
      await send('track', { selected: sel('clients'), hovered: null });
      await send('scrollTo', { desc: sel('clients'), show: true });
      await scrolled();
      const at = await scrollY();
      for (let i = 0; i < 3; i++) {
        await page.waitForTimeout(200);
        expect(await scrollY()).toBe(at);
      }
      expect((await box('clients')).top).toBeGreaterThanOrEqual(REACH.published + ADD_CLEAR);
    } finally {
      await inFrame(
        `win.removeEventListener('scroll', win.__offset); doc.documentElement.style.setProperty('--so-header-offset', '${REACH.published}px');`
      );
    }
  });

  it('says a section right under the header shows on the first screen, and one further down does not', async () => {
    await use('published');
    await inFrame(`win.scrollTo({ top: 400, behavior: 'instant' });`);
    for (const node of ['hero', 'clients']) await send('placeAtTop', { key: node, desc: sel(node) });
    const fits = (key: string) =>
      page.evaluate<boolean | undefined>(`window.replies.find((m) => m.type === 'placeAtTop' && m.payload.key === '${key}')?.payload.fits`);
    await expect.poll(() => fits('hero')).toBe(true);
    await expect.poll(() => fits('clients')).toBe(false);
  });

  it('keeps the room below the header at the editor’s size when the canvas is zoomed out', async () => {
    await use('published');
    await send('chromeScale', { scale: 0.55 });
    await send('track', { selected: sel('clients'), hovered: null });
    await send('scrollTo', { desc: sel('clients'), show: true });
    await scrolled();
    await clearOfHeader('clients', 0.55);
  });

  it('centres a section that fits below the header in the part of the frame the header leaves', async () => {
    await use('published');
    await send('track', { selected: sel('about'), hovered: null });
    await send('scrollTo', { desc: sel('about') });
    await scrolled();
    const { top, bottom } = await box('about');
    expect(bottom).toBeLessThanOrEqual(FRAME_H);
    // Centred there: as much room under it as over it, past the header and the room kept under the header.
    const over = top - REACH.published - (FRAME_H - bottom);
    expect(over).toBeGreaterThanOrEqual(ADD_CLEAR - 1);
    expect(over).toBeLessThanOrEqual(ROOM + 1);
  });

  it('scrolls a section whose top is under the header, though the rest of it shows', async () => {
    await use('published');
    await placeAt('about', 65);
    await settle();
    await send('track', { selected: sel('about'), hovered: null });
    await send('scrollTo', { desc: sel('about') });
    await scrolled();
    expect((await box('about')).top).toBeGreaterThanOrEqual(REACH.published + ADD_CLEAR);
  });

  it('leaves a section that shows clear of the header where it is', async () => {
    await use('published');
    await placeAt('about', 120);
    await settle();
    const before = await scrollY();
    await send('track', { selected: sel('about'), hovered: null });
    await send('scrollTo', { desc: sel('about'), show: true });
    await scrolled();
    expect(await scrollY()).toBe(before);
  });

  it('takes the page to its top for its first section, right under the header', async () => {
    await use('published');
    await inFrame(`win.scrollTo({ top: 300, behavior: 'instant' });`);
    await send('track', { selected: sel('hero'), hovered: null });
    await send('scrollTo', { desc: sel('hero'), show: true });
    await scrolled();
    expect(await scrollY()).toBe(0);
  });

  it('shows a section too tall for the part of the frame below the header from its top, even unasked from Layers', async () => {
    // The selection chip's Reveal asks without `show`: centred, its top would land under the header.
    await use('published');
    await send('track', { selected: sel('story'), hovered: null });
    await send('scrollTo', { desc: sel('story') });
    await scrolled();
    await clearOfHeader('story');
  });

  /** Gives the page the site's own CSS `css` while `run` runs. */
  const withCss = async (css: string, run: () => Promise<void>) => {
    await inFrame(
      `const s = doc.createElement('style'); s.id = 'site-scroll'; s.textContent = ${JSON.stringify(css)}; doc.head.append(s);`
    );
    try {
      await run();
    } finally {
      await inFrame(`doc.getElementById('site-scroll').remove();`);
    }
  };
  const paddingTop = () => inFrame<string>(`return win.getComputedStyle(doc.documentElement).scrollPaddingTop;`);

  it('lands where the site’s own scroll padding and margin put it when they leave more room, and keeps them as they were', async () => {
    await use('published');
    // Foundation's jump-link room under its header, larger here than the bridge's, and a padding of the site's own.
    await withCss('html{scroll-padding-top:30px}#clients{scroll-margin-top:calc(var(--so-header-offset) + 2.5rem)}', async () => {
      await send('track', { selected: sel('clients'), hovered: null });
      await send('scrollTo', { desc: sel('clients'), show: true });
      await scrolled();
      expect(Math.round((await box('clients')).top)).toBe(30 + REACH.published + 40);
      const at = await scrollY();
      await page.waitForTimeout(600);
      expect(await scrollY()).toBe(at);
      expect(await paddingTop()).toBe('30px');
    });
  });

  it('keeps the larger room a site’s own scroll padding leaves, from Layers and from the inspector', async () => {
    await use('published');
    // A bar of the site's own fixed under its header, which the site's padding clears and the bridge knows nothing of.
    await withCss('html{scroll-padding-top:152px}', async () => {
      await send('track', { selected: sel('clients'), hovered: null });
      await send('scrollTo', { desc: sel('clients'), show: true });
      await scrolled();
      expect(Math.round((await box('clients')).top)).toBe(152);
      const at = await scrollY();
      await page.waitForTimeout(600);
      expect(await scrollY()).toBe(at);
      await send('reveal', { target: { ctx: 'page:p|clients', list: 'cards', items: 'c1', nodes: ['card'], within: { card: 0 } } });
      await scrolled();
      expect(Math.round((await box('card')).top)).toBe(152);
      expect(await paddingTop()).toBe('152px');
    });
  });

  it('works out a site’s own scroll padding given as a calculation', async () => {
    await use('published');
    for (const [padding, top] of [
      ['calc(25% + 12px)', FRAME_H / 4 + 12],
      ['clamp(0px, 20%, 150px)', FRAME_H / 5]
    ] as const) {
      await inFrame(`win.scrollTo({ top: 0, behavior: 'instant' });`);
      await withCss(`html{scroll-padding-top:${padding}}`, async () => {
        await send('track', { selected: sel('clients'), hovered: null });
        await send('scrollTo', { desc: sel('clients'), show: true });
        await scrolled();
        expect(Math.round((await box('clients')).top)).toBe(top);
      });
    }
  });

  it('shows from its top a section the site’s own padding at the foot leaves too little room to centre', async () => {
    await use('published');
    await withCss('html{scroll-padding-bottom:120px}', async () => {
      await send('track', { selected: sel('about'), hovered: null });
      await send('scrollTo', { desc: sel('about'), show: true });
      await scrolled();
      await clearOfHeader('about');
    });
  });

  it('shows an item opened in the inspector below the header', async () => {
    await use('published');
    await send('reveal', { target: { ctx: 'page:p|clients', list: 'cards', items: 'c1', nodes: ['card'], within: { card: 0 } } });
    await scrolled();
    await clearOfHeader('card');
  });

  it('measures a sticky header that publishes nothing', async () => {
    await use('sticky');
    await send('track', { selected: sel('clients'), hovered: null });
    await send('scrollTo', { desc: sel('clients'), show: true });
    await scrolled();
    await clearOfHeader('clients');
  });

  it('measures a fixed header', async () => {
    await use('fixed');
    await send('track', { selected: sel('clients'), hovered: null });
    await send('scrollTo', { desc: sel('clients'), show: true });
    await scrolled();
    await clearOfHeader('clients');
  });

  it('scrolls a slide into view inside its carousel too', async () => {
    await use('published');
    await inFrame(
      `const s = doc.createElement('div'); s.id = 'track'; s.style.cssText = 'display:flex;overflow-x:auto;width:400px;height:200px';
       s.innerHTML = '<div style="flex:0 0 400px">One</div><div id="slide" data-so-ctx="page:p" data-so-node="slide" style="flex:0 0 400px">Two</div>';
       doc.getElementById('faq').append(s);`
    );
    try {
      await send('track', { selected: sel('slide'), hovered: null });
      await send('scrollTo', { desc: sel('slide'), show: true });
      await scrolled();
      expect(await inFrame<number>(`return doc.getElementById('track').scrollLeft;`)).toBe(400);
      expect((await box('slide')).top).toBeGreaterThanOrEqual(REACH.published + ADD_CLEAR);
    } finally {
      await inFrame(`doc.getElementById('track').remove();`);
    }
  });

  it('shows a tall section at the frame’s top on a page without such a header, as before', async () => {
    await use('none');
    await send('track', { selected: sel('clients'), hovered: null });
    await send('scrollTo', { desc: sel('clients'), show: true });
    await scrolled();
    expect(Math.abs((await box('clients')).top)).toBeLessThanOrEqual(1);
  });
});
