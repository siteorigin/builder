/**
 * The motion helpers for code components (#3508) in real headless browsers: the generated module and its site
 * stylesheet rules, each action called on a page as a component's `use:` calls it. Without JavaScript, with reduced
 * motion, in print and in the editor's Edit mode everything shows as written; otherwise what is below the screen comes
 * in as it scrolls into view (a list's items one after another, a heading word by word with one accessible name), an
 * element's scroll progress follows it, and a row wider than its strip moves past without a seam, pausing on request,
 * at the site's speed. A component's own update to the text or the row while a helper is at work wins.
 */
import { existsSync } from 'node:fs';
import { chromium, webkit, type Browser, type BrowserContextOptions, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MotionSpeed } from '@shared/types';
import { motionCss, motionJs } from '@generator/motion';

const ENGINES = ([['chromium', chromium], ['webkit', webkit]] as Array<[string, BrowserType]>).filter(([, engine]) => existsSync(engine.executablePath()));

const HEADING = 'Homes built around the way you live';
const LOGOS = Array.from({ length: 8 }, (_, i) => `<li>${i ? '' : '<canvas width="40" height="20"></canvas>'}<a href="#logo-${i}" id="logo-${i}">Logo ${i + 1}</a></li>`).join('');

/** A page taller than the screen, with something on screen at once and each helper's element below it. */
const BODY = `
<div id="seen" class="box">On screen at once</div>
<div style="height: 1400px"></div>
<div id="card" class="box">A card</div>
<ul id="list" class="list"><li>One</li><li>Two</li><li>Three</li></ul>
<h2 id="heading">${HEADING}</h2>
<div style="height: 900px"></div>
<div id="band" style="height: 200px"><span>Band</span></div>
<div id="ticker" style="width: 400px"><ul id="row" class="row">${LOGOS}</ul></div>
<div style="height: 1600px"></div>`;

const PAGE_CSS = `
body { margin: 0; font: 20px/1.4 sans-serif; }
.box { height: 120px; }
.list { list-style: none; margin: 0; padding: 0; }
.list li { height: 60px; }
h2 { font-size: 32px; margin: 0; }
.row { display: flex; flex-wrap: wrap; gap: 16px; list-style: none; margin: 0; padding: 0; }
.row li { flex: none; width: 100px; }`;

/** Calls each action as Svelte's `use:` does, keeping what each gives back, after a logo is drawn as a component's own action would. */
const START = `
const pen = document.querySelector('#row canvas').getContext('2d');
pen.fillStyle = '#cc0000';
pen.fillRect(0, 0, 40, 20);
const made = {
	seen: reveal(document.getElementById('seen')),
	card: reveal(document.getElementById('card'), { effect: 'lift' }),
	list: reveal(document.getElementById('list'), { stagger: true }),
	heading: revealWords(document.getElementById('heading')),
	band: scrollProgress(document.getElementById('band')),
	ticker: marquee(document.getElementById('ticker'), { paused: false })
};
window.__made = made;
// The heading's text node, as the component holds it to update it (Svelte's set_text).
window.__text = document.getElementById('heading').firstChild;
window.__ready = true;`;

type Read = { state: string | null; effect: string | null; step: string | null; opacity: string; animation: string; duration: string };
const READ = (sel: string) =>
  `(() => { const el = document.querySelector(${JSON.stringify(sel)}); const cs = getComputedStyle(el); return { state: el.getAttribute('data-so-reveal'), effect: el.getAttribute('data-so-reveal-effect'), step: el.getAttribute('data-so-reveal-step'), opacity: cs.opacity, animation: cs.animationName, duration: cs.animationDuration }; })()`;
/** Every attribute a helper sets on the page, and the inline styles of the elements it styles. */
const TRACES = `(() => ({
	attrs: [...document.querySelectorAll('*')].flatMap((el) => [...el.attributes].map((a) => a.name).filter((n) => /^data-so-(reveal|word|marquee)/.test(n))),
	words: document.querySelectorAll('[data-so-word]').length,
	rows: document.querySelectorAll('#ticker > ul').length,
	tickerStyle: document.getElementById('ticker').style.cssText,
	rowStyle: document.getElementById('row').getAttribute('style'),
	progress: document.getElementById('band').style.getPropertyValue('--so-scroll-progress')
}))()`;
const STILL = { attrs: [], words: 0, rows: 1, tickerStyle: 'width: 400px;', rowStyle: null, progress: '' };

describe.each(ENGINES)('the motion helpers in %s', { timeout: 20_000 }, (name, engine) => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await engine.launch({ headless: true, executablePath: engine.executablePath(), timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  /** The page with the helpers started, or without them (`script: false`). */
  async function open(options: BrowserContextOptions & { instrument?: boolean; before?: string; script?: boolean; speed?: MotionSpeed; rules?: boolean } = {}): Promise<{ page: Page; close: () => Promise<void> }> {
    const { instrument, before = '', script: run = true, speed = 'standard', rules = true, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...contextOptions });
    const page = await context.newPage();
    const script = run ? `<script type="module">${before}\n${motionJs(instrument)}\n${START}</script>` : '';
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${PAGE_CSS}\n${rules ? motionCss(speed) : ''}</style></head><body>${BODY}${script}</body></html>`, { waitUntil: 'domcontentloaded' });
    if (run) await page.waitForFunction('window.__ready === true');
    return { page, close: () => context.close() };
  }
  const read = (page: Page, sel: string) => page.evaluate<Read>(READ(sel));
  const traces = (page: Page) => page.evaluate<typeof STILL>(TRACES);
  /** Waits until the page has settled and the helpers have armed what is below the screen. */
  const armed = (page: Page) => page.waitForFunction(`document.getElementById('card').getAttribute('data-so-reveal') === 'waiting'`);
  /** Gives the helpers time to have armed anything they were going to (they wait for the page to settle). */
  const settled = (page: Page) => page.waitForTimeout(450);
  const scrollTo = (page: Page, sel: string, block = 'center') => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: ${JSON.stringify(block)} })`);
  const named = (page: Page, text: string) => page.getByRole('heading', { name: text, exact: true }).count();

  it('shows everything as written without JavaScript', async () => {
    // WebKit cannot open a page with JavaScript turned off here; leaving the helpers out is the same page to it.
    const { page, close } = await open({ script: false, ...(name === 'webkit' ? {} : { javaScriptEnabled: false }) });
    try {
      for (const sel of ['#seen', '#card', '#list li:nth-child(2)', '#heading']) expect(await read(page, sel), sel).toMatchObject({ state: null, opacity: '1', animation: 'none' });
      expect(await traces(page)).toEqual(STILL);
    } finally {
      await close();
    }
  });

  it('leaves what is on screen alone and brings the rest in once, as it scrolls into view', async () => {
    const { page, close } = await open();
    try {
      await armed(page);
      expect(await read(page, '#seen')).toMatchObject({ state: null, opacity: '1', animation: 'none' });
      expect(await read(page, '#card')).toMatchObject({ state: 'waiting', effect: 'lift', opacity: '0' });
      await scrollTo(page, '#card');
      await page.waitForFunction(`document.getElementById('card').getAttribute('data-so-reveal') === 'running'`);
      const running = await read(page, '#card');
      expect(running.animation).toBe('so-motion-fade, so-motion-lift');
      // At the site's speed.
      expect(running.duration.split(', ')[0]).toBe('0.6s');
      await page.waitForFunction(`!document.getElementById('card').hasAttribute('data-so-reveal')`, undefined, { timeout: 4000 });
      expect(await read(page, '#card')).toMatchObject({ opacity: '1', animation: 'none' });
      // Once: scrolled away and back, it simply stays.
      await page.evaluate('scrollTo(0, 0)');
      await settled(page);
      await scrollTo(page, '#card');
      await settled(page);
      expect(await read(page, '#card')).toMatchObject({ state: null, opacity: '1' });
    } finally {
      await close();
    }
  });

  it('brings a list’s items in one after another, each list counting its own', async () => {
    const { page, close } = await open();
    try {
      await armed(page);
      const items = ['#list li:nth-child(1)', '#list li:nth-child(2)', '#list li:nth-child(3)'];
      for (const sel of items) expect(await read(page, sel), sel).toMatchObject({ state: 'waiting', opacity: '0' });
      // The list itself is never hidden: its items are.
      expect(await read(page, '#list')).toMatchObject({ state: null, opacity: '1' });
      await scrollTo(page, '#list');
      await page.waitForFunction(`document.querySelector('#list li:nth-child(3)').getAttribute('data-so-reveal') === 'running'`);
      expect(await Promise.all(items.map(async (sel) => (await read(page, sel)).step))).toEqual([null, '1', '2']);
      // An item added later, once the page settles, waits for its turn too if it is below the screen.
      await page.evaluate(`document.getElementById('list').append(Object.assign(document.createElement('li'), { textContent: 'Four' }))`);
      await page.waitForFunction(`!document.querySelector('#list li:nth-child(3)').hasAttribute('data-so-reveal')`, undefined, { timeout: 4000 });
      await settled(page);
      // In view as it arrives, it shows at once.
      expect(await read(page, '#list li:nth-child(4)')).toMatchObject({ state: null, opacity: '1' });
    } finally {
      await close();
    }
  });

  it('brings a heading in word by word under one accessible name, and whole again after', async () => {
    const { page, close } = await open();
    try {
      await armed(page);
      expect(await read(page, '#heading')).toMatchObject({ state: 'waiting', opacity: '0' });
      expect(await named(page, HEADING)).toBe(1);
      await scrollTo(page, '#heading');
      await page.waitForFunction(`document.getElementById('heading').getAttribute('data-so-reveal') === 'running'`);
      expect((await traces(page)).words).toBe(HEADING.split(' ').length);
      // The words are the heading's own text: one heading, with its whole name.
      expect(await named(page, HEADING)).toBe(1);
      expect(await page.evaluate(`document.getElementById('heading').textContent`)).toBe(HEADING);
      await page.waitForFunction(`!document.getElementById('heading').hasAttribute('data-so-reveal')`, undefined, { timeout: 4000 });
      expect((await traces(page)).words).toBe(0);
      // The component's own text node is back in place, so its next update shows.
      expect(await page.evaluate(`document.getElementById('heading').firstChild === window.__text`)).toBe(true);
      await page.evaluate(`window.__text.nodeValue = 'Kitchens that work'`);
      expect(await named(page, 'Kitchens that work')).toBe(1);
    } finally {
      await close();
    }
  });

  it('lets the component change the heading while its words come in', async () => {
    const { page, close } = await open();
    try {
      await armed(page);
      await scrollTo(page, '#heading');
      await page.waitForFunction(`document.querySelectorAll('[data-so-word]').length > 0`);
      // As Svelte updates the text node it holds, mid-entrance.
      await page.evaluate(`window.__text.nodeValue = 'Kitchens that work'`);
      await page.waitForFunction(`!document.getElementById('heading').hasAttribute('data-so-reveal')`);
      expect(await page.evaluate(`document.getElementById('heading').textContent`)).toBe('Kitchens that work');
      expect(await named(page, 'Kitchens that work')).toBe(1);
      expect((await traces(page)).words).toBe(0);
      expect(await read(page, '#heading')).toMatchObject({ opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('follows an element’s progress through the screen', async () => {
    const { page, close } = await open();
    try {
      const top = await page.evaluate<number>(`document.getElementById('band').getBoundingClientRect().top + scrollY`);
      /** Where the band is once the page has scrolled to `y`: the progress it shows, and the one its place on screen gives. */
      const at = async (y: number) => {
        await page.evaluate(`scrollTo(0, ${y})`);
        await page.waitForFunction(`(() => { const box = document.getElementById('band').getBoundingClientRect(); const want = Math.min(1, Math.max(0, (innerHeight - box.top) / (innerHeight + box.height))); return Math.abs(Number(document.getElementById('band').style.getPropertyValue('--so-scroll-progress')) - want) < 0.001; })()`);
        return Number(await page.evaluate(`document.getElementById('band').style.getPropertyValue('--so-scroll-progress')`));
      };
      // From 0 as its top reaches the bottom of the screen, to 1 as its bottom leaves the top.
      expect(await at(Math.floor(top) - 800)).toBe(0);
      expect(await at(Math.round(top - 720 + 460))).toBeCloseTo(0.5, 2);
      expect(await at(Math.ceil(top) + 250)).toBe(1);
    } finally {
      await close();
    }
  });

  it('moves a row wider than its strip past without a seam, at the site’s speed, pausing on request', async () => {
    const { page, close } = await open({ speed: 'brisk' });
    try {
      await page.waitForFunction(`document.getElementById('ticker').getAttribute('data-so-marquee') === 'moving'`);
      const ticker = await page.evaluate(`(() => {
        const t = document.getElementById('ticker');
        const [row, copy] = t.children;
        return {
          rows: t.children.length,
          hidden: copy.getAttribute('aria-hidden'),
          inert: copy.inert,
          ids: copy.querySelectorAll('[id]').length,
          names: [...copy.querySelectorAll('a')].map((a) => a.textContent),
          shift: t.style.getPropertyValue('--so-marquee-shift'),
          duration: t.style.getPropertyValue('--so-marquee-duration'),
          animation: getComputedStyle(row).animationName,
          gap: Math.round((copy.getBoundingClientRect().left - row.getBoundingClientRect().right) * 100) / 100,
          drawn: [...copy.querySelector('canvas').getContext('2d').getImageData(10, 10, 1, 1).data]
        };
      })()`);
      // Eight logos of 100px and their 16px gaps, then one more gap before the copy: 928px, at the brisk pace of 60px/s.
      expect(ticker).toEqual({ rows: 2, hidden: 'true', inert: true, ids: 0, names: Array.from({ length: 8 }, (_, i) => `Logo ${i + 1}`), shift: '-928px', duration: '15.47s', animation: 'so-motion-marquee', gap: 16, drawn: [204, 0, 0, 255] });
      // Only the row is there for assistive technology.
      expect(await page.getByRole('link', { name: 'Logo 1', exact: true }).count()).toBe(1);
      const at = () => page.evaluate<number>(`document.getElementById('row').getAnimations()[0].currentTime`);
      const first = await at();
      await page.waitForTimeout(200);
      expect(await at()).toBeGreaterThan(first);
      await page.evaluate(`window.__made.ticker.update({ paused: true })`);
      expect(await page.evaluate(`getComputedStyle(document.getElementById('row')).animationPlayState`)).toBe('paused');
      await page.evaluate(`window.__made.ticker.update({ paused: false })`);
      expect(await page.evaluate(`getComputedStyle(document.getElementById('row')).animationPlayState`)).toBe('running');
    } finally {
      await close();
    }
  });

  it('copies the row afresh when the component changes it, holds still for the keyboard, and rests while it fits', async () => {
    const { page, close } = await open();
    try {
      await page.waitForFunction(`document.getElementById('ticker').getAttribute('data-so-marquee') === 'moving'`);
      // As Svelte adds an item to the list it renders.
      await page.evaluate(`document.getElementById('row').insertAdjacentHTML('beforeend', '<li><a href="#logo-8" id="logo-8">Logo 9</a></li>')`);
      await page.waitForFunction(`document.querySelector('#ticker > ul:last-child').children.length === 9`);
      expect(await page.evaluate(`document.getElementById('ticker').style.getPropertyValue('--so-marquee-shift')`)).toBe('-1044px');
      // The copy keeps step with the row it closes the loop for.
      expect(await page.evaluate<boolean>(`(() => { const [a, b] = [...document.getElementById('ticker').children].map((r) => r.getAnimations()[0]); return Math.abs(a.currentTime - b.currentTime) < 50; })()`)).toBe(true);
      // Keyboard focus inside: the row as written, every link in view; focus gone, it moves again.
      await page.focus('#logo-7');
      await page.waitForFunction(`!document.getElementById('ticker').hasAttribute('data-so-marquee')`);
      expect(await traces(page)).toMatchObject({ rows: 1, tickerStyle: 'width: 400px;', rowStyle: null });
      await page.evaluate(`document.activeElement.blur()`);
      await page.waitForFunction(`document.getElementById('ticker').getAttribute('data-so-marquee') === 'moving'`);
      // Wide enough to hold the row: it wraps as written, with no copy.
      await page.evaluate(`document.getElementById('ticker').style.width = '1240px'`);
      await page.waitForFunction(`!document.getElementById('ticker').hasAttribute('data-so-marquee')`);
      expect(await traces(page)).toMatchObject({ rows: 1, tickerStyle: 'width: 1240px;', rowStyle: null });
    } finally {
      await close();
    }
  });

  it('leaves a row as written on a page without the helpers’ rules', async () => {
    // A component previewed alone, without the site's stylesheet: nothing would move it, so nothing is copied or clipped.
    const { page, close } = await open({ rules: false });
    try {
      await settled(page);
      expect(await traces(page)).toMatchObject({ rows: 1, tickerStyle: 'width: 400px;', rowStyle: null });
      expect(await page.evaluate(`document.getElementById('ticker').hasAttribute('data-so-marquee')`)).toBe(false);
    } finally {
      await close();
    }
  });

  it('does nothing for a visitor who asks for reduced motion', async () => {
    const { page, close } = await open({ reducedMotion: 'reduce' });
    try {
      await settled(page);
      expect(await traces(page)).toEqual(STILL);
      for (const sel of ['#card', '#heading', '#band']) {
        await scrollTo(page, sel);
        await settled(page);
        expect(await traces(page), sel).toEqual(STILL);
      }
      expect(await read(page, '#card')).toMatchObject({ opacity: '1', animation: 'none' });
      expect(await named(page, HEADING)).toBe(1);
    } finally {
      await close();
    }
  });

  it('stops at once when the visitor asks for reduced motion meanwhile, and starts afresh when they no longer do', async () => {
    const { page, close } = await open();
    try {
      await armed(page);
      await page.waitForFunction(`document.getElementById('ticker').getAttribute('data-so-marquee') === 'moving'`);
      await scrollTo(page, '#heading');
      await page.waitForFunction(`document.querySelectorAll('[data-so-word]').length > 0`);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.waitForFunction(`!document.querySelector('[data-so-reveal], [data-so-marquee]')`);
      expect(await traces(page)).toEqual(STILL);
      expect(await named(page, HEADING)).toBe(1);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.waitForFunction(`document.getElementById('ticker').getAttribute('data-so-marquee') === 'moving'`);
    } finally {
      await close();
    }
  });

  it('prints everything as written', async () => {
    const { page, close } = await open();
    try {
      await armed(page);
      await page.emulateMedia({ media: 'print' });
      for (const sel of ['#card', '#list li:nth-child(2)', '#heading']) expect(await read(page, sel), sel).toMatchObject({ opacity: '1', animation: 'none' });
      // The marquee lets go once the browser says the page is printing: the row as written, no copy.
      await page.waitForFunction(`document.querySelectorAll('#ticker > ul').length === 1`);
      expect(await traces(page)).toMatchObject({ rows: 1, tickerStyle: 'width: 400px;', rowStyle: null });
    } finally {
      await close();
    }
  });

  it('holds still in the editor’s Edit mode and plays in Preview', async () => {
    const { page, close } = await open({ instrument: true, before: `window.__siteoriginBridge = true; document.documentElement.setAttribute('data-so-editing', '');` });
    try {
      await settled(page);
      expect(await traces(page)).toEqual(STILL);
      await page.evaluate(`document.documentElement.removeAttribute('data-so-editing')`);
      await armed(page);
      await page.waitForFunction(`document.getElementById('ticker').getAttribute('data-so-marquee') === 'moving'`);
      await page.evaluate(`document.documentElement.setAttribute('data-so-editing', '')`);
      await page.waitForFunction(`!document.querySelector('[data-so-reveal], [data-so-marquee]')`);
      expect(await traces(page)).toEqual(STILL);
    } finally {
      await close();
    }
  });

  it('leaves nothing behind once the component is gone', async () => {
    const { page, close } = await open();
    try {
      await armed(page);
      await page.waitForFunction(`document.getElementById('ticker').getAttribute('data-so-marquee') === 'moving'`);
      await scrollTo(page, '#heading');
      await page.waitForFunction(`document.querySelectorAll('[data-so-word]').length > 0`);
      await page.evaluate(`for (const made of Object.values(window.__made)) made.destroy?.()`);
      expect(await traces(page)).toEqual(STILL);
      expect(await page.evaluate(`document.getElementById('heading').firstChild === window.__text`)).toBe(true);
    } finally {
      await close();
    }
  });
});

if (!ENGINES.length) describe.skip('the motion helpers in a browser (needs Chromium or WebKit)', () => it('runs in a browser', () => {}));
