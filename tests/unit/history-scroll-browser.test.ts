/**
 * Back and Forward put an exported site's page back where the visitor left it at once, even though its theme scrolls
 * smoothly (#1542). Runs the generated runtime/history-scroll.js in real Chromium, on a page with the Foundation
 * theme's `html { scroll-behavior: smooth }`, beside a stand-in for SvelteKit 3.4.0's router that restores the way
 * the real one does: it turns the browser's restoration off, keeps each history entry's position, and puts it back
 * with a plain scrollTo(x, y): within the page from its popstate listener after a microtask, for another page once
 * that page is put in place after onNavigate (before `complete` settles), and from its pageshow listener for a page
 * back from the back/forward cache. Like SvelteKit's, its listeners are added once the layout has mounted.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HISTORY_SCROLL_JS, PAGE_FADE_ATTR, PAGE_TRANSITION_CSS, PAGE_TRANSITION_FILE, PAGE_TRANSITION_JS } from '@generator/runtime-files';
import { RUNTIME_DIR, STYLES_DIR, generateProject } from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { applyOperations } from '@pipeline/apply';
import { createStarterState } from '@catalogue/starters';
import type { ProjectState, SiteMotion } from '@shared/types';

const ORIGIN = 'https://site.test';
const browserInstalled = existsSync(chromium.executablePath());

// Svelte's onMount, outside a component: the layout has mounted.
const SVELTE = 'export function onMount(fn) { window.unmounts.push(fn()); }';
const NAVIGATION = 'export function onNavigate(fn) { window.onNavigates.push(fn); }';
/**
 * The router. A link to a section of the page is left to the browser, which follows it (smoothly); the entry it
 * makes is then stamped with an index. A move to the other page is a pushState, every onNavigate callback, the page
 * put in place, and a plain scrollTo(0, 0), or scrollIntoView() of the section its address names, as SvelteKit's
 * restore_scroll does, logged with the page's position and scroll-behavior just after, before `complete` settles. A traversal to the other page waits
 * for window.release(ok) before the page is put in place, as a page loading would; release(false) cancels it before
 * onNavigate, release('abort') ends it after onNavigate, as a newer navigation would, and release('strand') stops
 * after onNavigate without settling, as SvelteKit does when another onNavigate callback throws.
 * Every scrollTo the router makes to restore is logged with the page's position and scroll-behavior just after.
 */
const ROUTER = `
const KEY = 'sveltekit:metadata';
const positions = {};
let index = 1;
history.scrollRestoration = 'manual';
history.replaceState({ [KEY]: { historyIndex: index } }, '', location.href);
window.restores = [];
window.links = [];
window.onNavigates = [];
window.unmounts = [];
const draw = () => (document.getElementById('page').dataset.page = location.pathname);
const restore = (scroll) => {
  // Code that keeps the window's scrollTo while the page is put back.
  window.keptScrollTo = window.scrollTo;
  scrollTo(scroll.x, scroll.y);
  window.restores.push({ to: scroll.y, at: Math.round(scrollY), behavior: getComputedStyle(document.documentElement).scrollBehavior });
};
document.addEventListener('click', (event) => {
  const a = event.target.closest('a');
  if (!a) return;
  positions[index] = { x: scrollX, y: scrollY };
  if (a.getAttribute('href').startsWith('#')) {
    addEventListener('hashchange', () => history.replaceState({ [KEY]: { historyIndex: ++index } }, '', location.href), { once: true });
    return;
  }
  event.preventDefault();
  window.navigate(a.href);
});
// A move to another page; with reset off it keeps the page where it is.
window.navigate = (href, { type = 'link', reset = true } = {}) => {
  positions[index] = { x: scrollX, y: scrollY };
  const from = new URL(location.href);
  const to = new URL(href, location.href);
  let fulfil;
  const complete = new Promise((f) => (fulfil = f));
  history.pushState({ [KEY]: { historyIndex: ++index } }, '', to.href);
  for (const fn of window.onNavigates) fn({ type, from: { url: from }, to: { url: to }, willUnload: false, complete });
  draw();
  // What the new page does as it is put in place, before SvelteKit scrolls.
  window.mounting?.();
  // As SvelteKit's restore_scroll: the section the address names, else the top, with the page's own scroll-behavior.
  const section = to.hash && document.getElementById(to.hash.slice(1));
  if (reset) {
    if (section) section.scrollIntoView();
    else scrollTo(0, 0);
  }
  // SvelteKit resets the focus here, which can move the page.
  window.focusing?.();
  window.links.push({ to: to.pathname + to.hash, at: Math.round(scrollY), behavior: getComputedStyle(document.documentElement).scrollBehavior });
  fulfil();
};
window.frames = async () => {
  const out = [];
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => requestAnimationFrame(r));
    out.push(Math.round(scrollY));
  }
  return out;
};
window.startRouter = () => {
  addEventListener('popstate', async (event) => {
    const to = event.state?.[KEY]?.historyIndex;
    if (!to || to === index) return;
    positions[index] = { x: scrollX, y: scrollY };
    index = to;
    const scroll = positions[to] ?? { x: 0, y: 0 };
    if (document.getElementById('page').dataset.page === location.pathname) {
      await undefined;
      restore(scroll);
      return;
    }
    let fulfil, reject;
    const complete = new Promise((f, r) => ((fulfil = f), (reject = r)));
    complete.catch(() => {});
    const navigation = { type: 'popstate', complete };
    const ok = await new Promise((r) => (window.release = r));
    if (!ok) return reject(new Error('navigation cancelled'));
    for (const fn of window.onNavigates) fn(navigation);
    await undefined;
    if (ok === 'abort') return reject(new Error('navigation aborted'));
    // Another onNavigate callback threw: SvelteKit stops, and the navigation never settles.
    if (ok === 'strand') return;
    draw();
    // A page that turned SvelteKit's scroll handling off (disableScrollHandling) is left where it is.
    if (window.scrollHandlingOff) window.restores.push({ to: scroll.y, at: Math.round(scrollY), behavior: 'off' });
    else restore(scroll);
    fulfil();
  });
  addEventListener('pagehide', () => (positions[index] = { x: scrollX, y: scrollY }));
  addEventListener('pageshow', (event) => {
    if (event.persisted) restore(positions[index] ?? { x: 0, y: 0 });
  });
};
`;
const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width">
<style>html { scroll-behavior: smooth; } body { margin: 0; } .tall { height: 6000px; }</style>
<script type="importmap">{"imports":{"svelte":"/svelte.js","$app/navigation":"/navigation.js"}}</script>
<script>${ROUTER}</script>
<script type="module">import { keepHistoryScroll } from '/history-scroll.js'; keepHistoryScroll(); startRouter(); window.started = true;</script>
</head><body><main id="page" data-page="/">
<div style="height: 400px"><a id="to-section" href="#hours">Opening hours</a> <a id="to-other" href="/other/">Another page</a> <a id="to-other-section" href="/other/#hours">Hours on another page</a> <a id="to-third-section" href="/third/#hours">Hours on a third page</a></div>
<div class="tall"></div><h2 id="hours">Opening hours</h2><div class="tall"></div>
</main></body></html>`;

let browser: Browser;
let page: Page;

const scrollY = () => page.evaluate<number>('Math.round(scrollY)');
const restores = () => page.evaluate<Array<{ to: number; at: number; behavior: string }>>('window.restores');
/** Where the page is over the next few frames. */
const frames = () => page.evaluate<number[]>('window.frames()');
const scrollBehavior = () => page.evaluate<string>('getComputedStyle(document.documentElement).scrollBehavior');
const inlineStyle = () => page.evaluate<string>('document.documentElement.style.cssText');
const scrollTo = (y: number) => page.evaluate(`scrollTo({ top: ${y}, behavior: 'instant' })`);
/** Follows the link to the section and waits for the smooth jump to come to rest there. */
async function jump() {
  const target = await page.evaluate<number>(`(async () => {
    // The scroll that ends at the section, not one before it.
    const ended = new Promise((r) => {
      const on = () => scrollY > 6000 && (removeEventListener('scrollend', on), r());
      addEventListener('scrollend', on);
    });
    document.getElementById('to-section').click();
    await ended;
    return Math.round(scrollY);
  })()`);
  expect(target).toBeGreaterThan(6000);
  return target;
}
async function traverse(how: 'back' | 'forward') {
  const count = (await restores()).length;
  await page.evaluate(`history.${how}()`);
  await page.waitForFunction(`window.restores.length > ${count}`);
  return (await restores())[count];
}

describe.skipIf(!browserInstalled)('Back and Forward on a smoothly scrolling site, in Chromium', () => {
  beforeAll(async () => {
    browser = await chromium.launch({
      headless: true,
      executablePath: chromium.executablePath()
    });
    page = await browser.newPage({
      viewport: { width: 390, height: 800 },
      reducedMotion: 'no-preference'
    });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === '/history-scroll.js')
        return route.fulfill({
          contentType: 'text/javascript',
          body: HISTORY_SCROLL_JS
        });
      if (url.pathname === '/svelte.js')
        return route.fulfill({
          contentType: 'text/javascript',
          body: SVELTE
        });
      if (url.pathname === '/navigation.js')
        return route.fulfill({
          contentType: 'text/javascript',
          body: NAVIGATION
        });
      return route.fulfill({ contentType: 'text/html', body: PAGE });
    });
  }, 30000);
  beforeEach(async () => {
    await page.goto(`${ORIGIN}/`);
    await page.waitForFunction('window.started === true');
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('puts the page back where the visitor left it at once on Back from a section, and Forward', async () => {
    await scrollTo(120);
    const at = await jump();
    expect(await traverse('back')).toEqual({
      to: 120,
      at: 120,
      behavior: 'auto'
    });
    expect(await frames()).toEqual([120, 120, 120, 120]);
    expect(await traverse('forward')).toEqual({
      to: at,
      at,
      behavior: 'auto'
    });
    expect(await frames()).toEqual([at, at, at, at]);
  });

  it('puts the page back on Back pressed while the jump is still scrolling', async () => {
    // Back from the page itself, part of the way down, so the jump is certainly still under way.
    const midway = await page.evaluate<number>(`new Promise((resolve) => {
      const on = () => {
        if (scrollY < 1500) return;
        removeEventListener('scroll', on);
        resolve(Math.round(scrollY));
        history.back();
      };
      addEventListener('scroll', on);
      document.getElementById('to-section').click();
    })`);
    expect(midway).toBeLessThan(5000);
    await page.waitForFunction('window.restores.length > 0');
    expect((await restores())[0]).toEqual({ to: 0, at: 0, behavior: 'auto' });
    // The stopped jump's last step, in the next frame, is put back.
    expect(await frames()).toEqual([0, 0, 0, 0]);
  });

  it('keeps jumps from links smooth after Back, and the page root’s own scroll-behavior', async () => {
    await page.evaluate(`document.documentElement.style.setProperty('scroll-behavior', 'smooth', 'important')`);
    await jump();
    await traverse('back');
    await frames();
    expect(await inlineStyle()).toBe('scroll-behavior: smooth !important;');
    expect(await page.evaluate<boolean>('window.scrollTo.toString().includes("[native code]")')).toBe(true);
    // A smooth jump goes by the positions in between.
    const first = await page.evaluate<number>(`new Promise((resolve) => {
      addEventListener('scroll', () => resolve(Math.round(scrollY)), { once: true });
      document.getElementById('to-section').click();
    })`);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(6000);
  });

  it('leaves a popstate SvelteKit keeps no position for alone', async () => {
    // Read in the same task, while a hold would still stand.
    expect(
      await page.evaluate<string>(`dispatchEvent(new PopStateEvent('popstate', { state: null })), document.documentElement.style.cssText`)
    ).toBe('');
    expect(
      await page.evaluate<string>(
        `dispatchEvent(new PopStateEvent('popstate', { state: { other: 1 } })), document.documentElement.style.cssText`
      )
    ).toBe('');
  });

  it('puts the page back at once on Back to another page, as that page is put in place', async () => {
    await scrollTo(2500);
    await page.evaluate("document.getElementById('to-other').click()");
    await scrollTo(4000);
    await page.evaluate('history.back()');
    await page.waitForFunction('typeof window.release === "function"');
    // While the page loads, nothing is held: the brief hold for the popstate has ended.
    await page.evaluate('new Promise((r) => setTimeout(r, 50))');
    expect(await scrollBehavior()).toBe('smooth');
    await page.evaluate('window.release(true)');
    await page.waitForFunction('window.restores.length > 0');
    expect((await restores())[0]).toEqual({
      to: 2500,
      at: 2500,
      behavior: 'auto'
    });
    expect(await frames()).toEqual([2500, 2500, 2500, 2500]);
    expect(await scrollBehavior()).toBe('smooth');
    expect(await inlineStyle()).toBe('');
  });

  it('puts the page back where the visitor left it on Back once content that loads after it has grown the page', async () => {
    await scrollTo(2500);
    await page.evaluate("document.getElementById('to-other').click()");
    await page.evaluate('history.back()');
    await page.waitForFunction('typeof window.release === "function"');
    // The page comes back short, as a list whose expanded results load after the page is put in place (#6431), its
    // root a fixed height as some themes have it.
    await page.evaluate(`document.documentElement.style.height = document.body.style.height = '100%'`);
    await page.evaluate(`for (const tall of document.querySelectorAll('.tall')) tall.style.height = '100px'`);
    await page.evaluate('window.release(true)');
    await page.waitForFunction('window.restores.length > 0');
    expect((await restores())[0]).toMatchObject({ to: 2500, at: 0 });
    await page.evaluate(`new Promise((r) => setTimeout(r, 100))`);
    await page.evaluate(`for (const tall of document.querySelectorAll('.tall')) tall.style.height = ''`);
    await expect.poll(scrollY).toBe(2500);
    expect(await frames()).toEqual([2500, 2500, 2500, 2500]);
    // The wait is over: the page growing again leaves it where the visitor is.
    await scrollTo(300);
    await page.evaluate(`document.getElementById('page').append(Object.assign(document.createElement('div'), { className: 'tall' }))`);
    expect(await frames()).toEqual([300, 300, 300, 300]);
  });

  /** Back to the other page, which comes back short and is put in place, where it stops at its end. */
  async function backShort(before = '') {
    await scrollTo(2500);
    await page.evaluate("document.getElementById('to-other').click()");
    await page.evaluate('history.back()');
    await page.waitForFunction('typeof window.release === "function"');
    await page.evaluate(`${before}; for (const tall of document.querySelectorAll('.tall')) tall.style.height = '100px'`);
    await page.evaluate('window.release(true)');
    await page.waitForFunction('window.restores.length > 0');
  }
  const grow = () => page.evaluate(`for (const tall of document.querySelectorAll('.tall')) tall.style.height = ''`);

  it.each([
    ['scrolls it with the wheel', () => page.mouse.wheel(0, -50)],
    ['moves through it with Tab', () => page.keyboard.press('Tab')]
  ])('leaves the page where the visitor has it once the visitor %s', async (_how, move) => {
    await backShort();
    await page.mouse.move(100, 100);
    await move();
    await page.evaluate('new Promise((r) => setTimeout(r, 100))');
    const at = await scrollY();
    await grow();
    expect(await frames()).toEqual([at, at, at, at]);
  });

  it('stops waiting for the position at the next Back or Forward', async () => {
    await backShort();
    await page.evaluate('window.release = null; history.forward()');
    await page.waitForFunction('typeof window.release === "function"');
    await page.evaluate('window.release(false)');
    await grow();
    expect(await frames()).toEqual([0, 0, 0, 0]);
  });

  it('stops waiting for the position when a link leads to a section of the page', async () => {
    await backShort();
    // The browser's own popstate, which SvelteKit keeps no position for; the page is too short to move.
    await page.evaluate("document.getElementById('to-section').click()");
    await page.waitForFunction('location.hash === "#hours"');
    const at = await scrollY();
    await grow();
    expect(await frames()).toEqual([at, at, at, at]);
  });

  it('leaves a page whose scroll handling was turned off where it is, though it ends there', async () => {
    await backShort('window.scrollHandlingOff = true');
    expect((await restores())[0]).toEqual({ to: 2500, at: 0, behavior: 'off' });
    await grow();
    expect(await frames()).toEqual([0, 0, 0, 0]);
  });

  it('leaves the page where the site itself scrolls it once SvelteKit has put it back', async () => {
    // Asked for right after the router's restore, before the navigation has settled.
    await backShort(
      `window.restores.push = function (one) { Array.prototype.push.call(this, one); scrollTo({ top: 0, behavior: 'instant' }); }`
    );
    await grow();
    expect(await frames()).toEqual([0, 0, 0, 0]);
  });

  it('leaves a page that reached the position as it is when it grows later', async () => {
    await scrollTo(2500);
    await page.evaluate("document.getElementById('to-other').click()");
    await page.evaluate('history.back()');
    await page.waitForFunction('typeof window.release === "function"');
    await page.evaluate('window.release(true)');
    await page.waitForFunction('window.restores.length > 0');
    await scrollTo(1000);
    await page.evaluate(`document.getElementById('page').append(Object.assign(document.createElement('div'), { className: 'tall' }))`);
    expect(await frames()).toEqual([1000, 1000, 1000, 1000]);
  });

  it.each([
    ['cancelled before it is put in place', 'false'],
    ['aborted as it is put in place', "'abort'"]
  ])('holds nothing after a Back to another page is %s', async (_how, ok) => {
    await page.evaluate("document.getElementById('to-other').click()");
    await page.evaluate('history.back()');
    await page.waitForFunction('typeof window.release === "function"');
    await page.evaluate(`window.release(${ok})`);
    await page.evaluate('new Promise((r) => setTimeout(r, 50))');
    expect(await inlineStyle()).toBe('');
    expect(await page.evaluate<boolean>('window.scrollTo.toString().includes("[native code]")')).toBe(true);
  });

  it('leaves the window’s scrollTo working for code that kept it during a Back', async () => {
    await scrollTo(120);
    await jump();
    await traverse('back');
    await frames();
    // The window's own again: instant when asked, and as the page's smooth scrolling has it otherwise.
    expect(await page.evaluate<number>(`window.keptScrollTo({ top: 70, behavior: 'instant' }), Math.round(scrollY)`)).toBe(70);
    await page.evaluate('window.keptScrollTo(0, 2000)');
    await expect.poll(scrollY).toBe(2000);
  });

  it('lets a scroll asked for after Back win over putting back a stopped jump', async () => {
    await page.evaluate(
      `addEventListener('popstate', async (event) => { if (!event.state) return; await undefined; await undefined; scrollTo({ top: 330, behavior: 'instant' }); })`
    );
    await page.evaluate(`new Promise((resolve) => {
      const on = () => {
        if (scrollY < 1500) return;
        removeEventListener('scroll', on);
        resolve();
        history.back();
      };
      addEventListener('scroll', on);
      document.getElementById('to-section').click();
    })`);
    await page.waitForFunction('window.restores.length > 0');
    expect(await frames()).toEqual([330, 330, 330, 330]);
  });

  it('lets a scroll asked for just after Back’s hold has ended win too', async () => {
    await page.evaluate(
      `addEventListener('popstate', (event) => event.state && setTimeout(() => scrollTo({ top: 330, behavior: 'instant' }), 0))`
    );
    await page.evaluate(`new Promise((resolve) => {
      const on = () => {
        if (scrollY < 1500) return;
        removeEventListener('scroll', on);
        resolve();
        history.back();
      };
      addEventListener('scroll', on);
      document.getElementById('to-section').click();
    })`);
    await page.waitForFunction('window.restores.length > 0');
    expect(await frames()).toEqual([330, 330, 330, 330]);
    expect(await page.evaluate<boolean>('window.scrollTo.toString().includes("[native code]")')).toBe(true);
  });

  it('ends a hold for a Back to another page that never settles at the next navigation', async () => {
    await page.evaluate("document.getElementById('to-other').click()");
    await page.evaluate('history.back()');
    await page.waitForFunction('typeof window.release === "function"');
    await page.evaluate(`window.release('strand')`);
    await page.evaluate('new Promise((r) => setTimeout(r, 50))');
    expect(await inlineStyle()).toBe('scroll-behavior: auto !important;');
    await page.evaluate("document.getElementById('to-other').click()");
    expect(await inlineStyle()).toBe('');
  });

  it('ends a hold for a Back to another page that never settles at the next Back or Forward', async () => {
    await page.evaluate("document.getElementById('to-other').click()");
    await page.evaluate('history.back()');
    await page.waitForFunction('typeof window.release === "function"');
    await page.evaluate(`window.release('strand')`);
    await page.evaluate('new Promise((r) => setTimeout(r, 50))');
    expect(await inlineStyle()).toBe('scroll-behavior: auto !important;');
    await page.evaluate('history.forward()');
    await page.waitForFunction('typeof window.release === "function"');
    await page.evaluate(`window.release(false)`);
    await page.evaluate('new Promise((r) => setTimeout(r, 50))');
    expect(await inlineStyle()).toBe('');
  });

  it('shows another page a link leads to at its top at once, not sliding up from where the old one was left', async () => {
    await scrollTo(3000);
    await page.evaluate("document.getElementById('to-other').click()");
    expect(await page.evaluate('window.links')).toEqual([{ to: '/other/', at: 0, behavior: 'auto' }]);
    expect(await frames()).toEqual([0, 0, 0, 0]);
    // Nothing is held once the page is in place: jumps to a section are smooth again.
    expect(await inlineStyle()).toBe('');
    expect(await scrollBehavior()).toBe('smooth');
    expect(await page.evaluate<boolean>('window.scrollTo.toString().includes("[native code]")')).toBe(true);
  });

  it('lands a link to a section of another page on that section at once', async () => {
    await scrollTo(200);
    await page.evaluate("document.getElementById('to-other-section').click()");
    const hours = await page.evaluate<number>("Math.round(document.getElementById('hours').getBoundingClientRect().top + scrollY)");
    expect(hours).toBeGreaterThan(6000);
    expect(await page.evaluate('window.links')).toEqual([{ to: '/other/#hours', at: hours, behavior: 'auto' }]);
    expect(await frames()).toEqual([hours, hours, hours, hours]);
    expect(await inlineStyle()).toBe('');
    expect(await page.evaluate<boolean>('window.scrollTo.toString().includes("[native code]")')).toBe(true);
  });

  it('shows another page at its top at once when a link is followed while a jump is still scrolling', async () => {
    await page.evaluate(`new Promise((resolve) => {
      const on = () => {
        if (scrollY < 1500) return;
        removeEventListener('scroll', on);
        document.getElementById('to-other').click();
        resolve();
      };
      addEventListener('scroll', on);
      document.getElementById('to-section').click();
    })`);
    expect((await page.evaluate<Array<{ at: number }>>('window.links'))[0].at).toBe(0);
    // The stopped jump's last step, in the next frame, is put back.
    expect(await frames()).toEqual([0, 0, 0, 0]);
  });

  it('lands a link to a section of another page on that section when it is followed while a jump is still scrolling', async () => {
    await page.evaluate(`new Promise((resolve) => {
      const on = () => {
        if (scrollY < 1500) return;
        removeEventListener('scroll', on);
        document.getElementById('to-other-section').click();
        resolve();
      };
      addEventListener('scroll', on);
      document.getElementById('to-section').click();
    })`);
    const hours = await page.evaluate<number>("Math.round(document.getElementById('hours').getBoundingClientRect().top + scrollY)");
    expect((await page.evaluate<Array<{ at: number }>>('window.links'))[0].at).toBe(hours);
    expect(await frames()).toEqual([hours, hours, hours, hours]);
  });

  it('lands a link to a section of another page there when it follows one to another page before the next frame', async () => {
    // The first link stops a jump, so the frame after it puts its top back; the second, in the same task, owns the page.
    await page.evaluate(`new Promise((resolve) => {
      const on = () => {
        if (scrollY < 1500) return;
        removeEventListener('scroll', on);
        document.getElementById('to-other').click();
        document.getElementById('to-third-section').click();
        resolve();
      };
      addEventListener('scroll', on);
      document.getElementById('to-section').click();
    })`);
    const hours = await page.evaluate<number>("Math.round(document.getElementById('hours').getBoundingClientRect().top + scrollY)");
    expect((await page.evaluate<Array<{ to: string; at: number; behavior: string }>>('window.links'))[1]).toEqual({
      to: '/third/#hours',
      at: hours,
      behavior: 'auto'
    });
    expect(await frames()).toEqual([hours, hours, hours, hours]);
  });

  it.each([
    ['a goto to the page’s own address with another query (a filter)', "'/?q=rooms', {}", ''],
    ['a goto to a section of the page', "'/#hours', {}", ''],
    ['a shallow goto, which keeps the page', "'/other/', { shallow: true }", ''],
    ['a link that leaves the site', "'https://elsewhere.test/', { type: 'link', willUnload: true }", ''],
    ['a goto to another page, which it holds', "'/other/', {}", 'scroll-behavior: auto !important;']
  ])('holds the page’s scrolling only for a move to another page: %s', async (_what, args, held) => {
    // Heard, never settled: a hold would still stand.
    const style = await page.evaluate<string>(`((href, extra) => {
      const url = new URL(location.href);
      const to = new URL(href, location.href);
      for (const fn of window.onNavigates) fn({ type: 'goto', from: { url }, to: { url: to }, willUnload: false, shallow: false, ...extra, complete: new Promise(() => {}) });
      return document.documentElement.style.cssText;
    })(${args})`);
    expect(style).toBe(held);
  });

  /**
   * Starts the smooth jump to the section and, part of the way there, runs the script in a task after a frame, as
   * SvelteKit follows a link: only then does Chromium take the stopped jump's last step after the new position is set.
   */
  const midJump = (script: string) =>
    page.evaluate<number[]>(`new Promise((resolve, reject) => {
      const on = () => {
        if (scrollY < 1500) return;
        removeEventListener('scroll', on);
        requestAnimationFrame(() => setTimeout(() => (async () => {
          if (scrollY > 5000) throw new Error('The jump was over before the link was followed.');
          ${script}
        })().then(resolve, reject)));
      };
      addEventListener('scroll', on);
      document.getElementById('to-section').click();
    })`);
  const section = () => page.evaluate<number>("Math.round(document.getElementById('hours').getBoundingClientRect().top + scrollY)");
  /** A section near the top of the page, which a jump under way has passed. */
  const addNear = () =>
    page.evaluate(
      `document.getElementById('page').insertAdjacentHTML('afterbegin', '<h2 id="near" style="position: absolute; top: 700px; margin: 0">Near</h2>')`
    );
  /** A panel of its own scrolling, whose item far down `window.reveal()` brings into view there. */
  const addPanel = () =>
    page.evaluate(`document.body.insertAdjacentHTML('beforeend', '<div style="position: fixed; top: 0; height: 100px; overflow: auto"><div style="height: 900px"></div><p id="item">Item</p></div>');
      window.reveal = () => document.getElementById('item').scrollIntoView({ block: 'nearest' });`);

  it('stays on a section of another page once a jump stopped by the link has taken its last step', async () => {
    await addNear();
    expect(await midJump(`window.navigate('/other/#near'); await null; return window.frames();`)).toEqual([700, 700, 700, 700]);
    expect(await inlineStyle()).toBe('');
    expect(await page.evaluate<boolean>('Element.prototype.scrollIntoView.toString().includes("[native code]")')).toBe(true);
  });

  it('stays on the section though the new page scrolled itself first', async () => {
    await addNear();
    expect(
      await midJump(`window.mounting = () => scrollTo(0, 0); window.navigate('/other/#near'); await null; return window.frames();`)
    ).toEqual([700, 700, 700, 700]);
  });

  it.each([
    ['the next move keeps the page where it is', `window.navigate('/third/', { type: 'goto', reset: false });`],
    [
      'the new page scrolls a panel within it smoothly',
      `document.getElementById('item').scrollIntoView({ behavior: 'smooth', block: 'nearest' });`
    ]
  ])('stays on the section when, before the next frame, %s', async (_what, then) => {
    await addNear();
    await addPanel();
    expect(await midJump(`window.navigate('/other/#near'); ${then} await null; return window.frames();`)).toEqual([700, 700, 700, 700]);
  });

  it('stays where the new page’s own focus moves it', async () => {
    await page.evaluate(
      `document.getElementById('page').insertAdjacentHTML('afterbegin', '<input id="field" style="position: absolute; top: 2000px">')`
    );
    const [at, ...next] = await midJump(`let at;
      window.focusing = () => { document.getElementById('field').focus(); at = Math.round(scrollY); };
      window.navigate('/other/');
      await new Promise((r) => setTimeout(r, 0));
      return [at, ...(await window.frames())];`);
    expect(at).toBeGreaterThan(1000);
    expect(next).toEqual([at, at, at, at]);
  });

  it('stays where the site itself moves the page after Back', async () => {
    await page.evaluate("document.getElementById('to-other').click()");
    await page.evaluate('history.back()');
    await page.waitForFunction('typeof window.release === "function"');
    await page.evaluate('new Promise((r) => setTimeout(r, 50))');
    await addNear();
    await page.evaluate(
      `window.restores.push = function (one) { Array.prototype.push.call(this, one); document.getElementById('near').scrollIntoView(); }`
    );
    expect(await midJump(`window.release(true); await new Promise((r) => setTimeout(r, 0)); return window.frames();`)).toEqual([
      700, 700, 700, 700
    ]);
  });

  it('stops a jump begun while a page loads after Back, as that page is put in place', async () => {
    await page.evaluate("document.getElementById('to-other').click()");
    await page.evaluate('history.back()');
    await page.waitForFunction('typeof window.release === "function"');
    await page.evaluate('new Promise((r) => setTimeout(r, 50))');
    await page.evaluate('window.scrollHandlingOff = true');
    await midJump('window.release(true); return [];');
    await page.waitForFunction('window.restores.length > 0');
    const [first, , , last] = await frames();
    expect(last).toBe(first);
    expect(last).toBeLessThan(6000);
  });

  it.each(['/other/', '/other/#hours'])('leaves a jump under way alone on a goto to %s that keeps the page where it is', async (href) => {
    const at = await section();
    const seen = await midJump(`window.navigate('${href}', { type: 'goto', reset: false }); return window.frames();`);
    expect(seen[3]).toBeGreaterThan(seen[0]);
    await expect.poll(scrollY, { timeout: 5000 }).toBe(at);
  });

  it('leaves a jump under way alone when the new page scrolls only a panel within it', async () => {
    await addPanel();
    const at = await section();
    await midJump(`window.mounting = window.reveal; window.navigate('/other/', { type: 'goto', reset: false }); return [];`);
    await expect.poll(scrollY, { timeout: 5000 }).toBe(at);
  });

  it('puts a page back from the back/forward cache at once', async () => {
    await scrollTo(1800);
    await jump();
    // The page is shown again where its entry was left, from wherever it had got to.
    await page.evaluate(
      `window.restores = []; dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })); scrollTo({ top: 300, behavior: 'instant' }); dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`
    );
    const shown = (await restores())[0];
    expect(shown.to).toBeGreaterThan(6000);
    expect(shown).toEqual({ to: shown.to, at: shown.to, behavior: 'auto' });
    expect(await frames()).toEqual([shown.to, shown.to, shown.to, shown.to]);
    expect(await inlineStyle()).toBe('');
    // A first showing holds nothing.
    expect(
      await page.evaluate<string>(
        `dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })), document.documentElement.style.cssText`
      )
    ).toBe('');
  });

  it('leaves the page alone once the layout has gone', async () => {
    await page.evaluate('for (const stop of window.unmounts) stop?.()');
    await scrollTo(120);
    await jump();
    // The router's restore glides again: under way, not there.
    expect((await traverse('back')).behavior).toBe('smooth');
    await page.evaluate(`window.restores = []; dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`);
    expect((await restores())[0].behavior).toBe('smooth');
  });
});

/**
 * Pages cross-fade into one another (#3511): runtime/page-transition.js beside runtime/history-scroll.js, with the CSS
 * site.css carries, in real Chromium and its View Transitions. The stand-in router follows SvelteKit 3.4.0's order for
 * a move to another page: the history entry first, then every onNavigate callback, awaited together, then the next
 * page put in place and scrolled to the top, then `complete` settled, or rejected when a newer move has overtaken it.
 */
const FADE_ROUTER = `
const KEY = 'sveltekit:metadata';
const positions = {};
let index = 1;
let latest = null;
history.scrollRestoration = 'manual';
history.replaceState({ [KEY]: { historyIndex: index } }, '', location.href);
window.onNavigates = [];
window.unmounts = [];
window.restores = [];
window.moves = [];
window.problems = [];
addEventListener('unhandledrejection', (event) => window.problems.push(String(event.reason)));
addEventListener('error', (event) => window.problems.push(String(event.message)));
// Every view transition the page starts.
const start = document.startViewTransition.bind(document);
window.transitions = 0;
document.startViewTransition = (update) => (window.transitions++, start(update));
const draw = (path) => {
  document.getElementById('page').dataset.page = path;
  document.getElementById('title').textContent = path;
  document.body.style.background = path === '/' ? 'rgb(255, 255, 255)' : 'rgb(20, 20, 20)';
};
/** A move SvelteKit makes in the document: hold, a promise the next page waits for once it is in place. */
window.navigate = async (href, { type = 'link', shallow = false, hold } = {}) => {
  const from = new URL(location.href);
  const to = new URL(href, location.href);
  const mine = (latest = {});
  let fulfil, reject;
  const complete = new Promise((f, r) => ((fulfil = f), (reject = r)));
  complete.catch(() => {});
  positions[index] = { x: scrollX, y: scrollY };
  history.pushState({ [KEY]: { historyIndex: ++index } }, '', to.href);
  const began = performance.now();
  await Promise.all(window.onNavigates.map((fn) => fn({ type, from: { url: from }, to: { url: to }, willUnload: false, shallow, complete })));
  const move = { to: to.pathname, held: Math.round(performance.now() - began) };
  window.moves.push(move);
  if (!shallow) draw(to.pathname);
  if (latest !== mine) return reject(new Error('navigation aborted'));
  // As SvelteKit's restore_scroll, once this is still the latest move, with the page's own scroll-behavior.
  if (!shallow) scrollTo(0, 0);
  if (hold) await hold;
  fulfil();
};
document.addEventListener('click', (event) => {
  const a = event.target.closest('a[data-route]');
  if (!a) return;
  event.preventDefault();
  window.navigate(a.getAttribute('href'));
});
window.startRouter = () => {
  addEventListener('popstate', async (event) => {
    const to = event.state?.[KEY]?.historyIndex;
    if (!to || to === index) return;
    const from = new URL(document.getElementById('page').dataset.page, location.href);
    positions[index] = { x: scrollX, y: scrollY };
    index = to;
    const scroll = positions[to] ?? { x: 0, y: 0 };
    let fulfil;
    const complete = new Promise((f) => (fulfil = f));
    await Promise.all(window.onNavigates.map((fn) => fn({ type: 'popstate', from: { url: from }, to: { url: new URL(location.href) }, willUnload: false, shallow: false, complete })));
    draw(location.pathname);
    scrollTo(scroll.x, scroll.y);
    window.restores.push({ to: scroll.y, at: Math.round(scrollY) });
    fulfil();
  });
};
`;
const FADE_PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width">
<style>html { scroll-behavior: smooth; } body { margin: 0; } .tall { height: 6000px; } a { display: block; height: 120px; }
${PAGE_TRANSITION_CSS}</style>
<script type="importmap">{"imports":{"svelte":"/svelte.js","$app/navigation":"/navigation.js"}}</script>
<script>${FADE_ROUTER}</script>
<script type="module">import { keepHistoryScroll } from '/history-scroll.js'; import { crossFadePages } from '/${PAGE_TRANSITION_FILE}'; keepHistoryScroll(); crossFadePages(); startRouter(); window.started = true;</script>
</head><body><main id="page" data-page="/">
<h1 id="title">/</h1>
<a id="to-other" data-route href="/other/">Another page</a><a id="to-third" data-route href="/third/">A third page</a><a id="to-end" href="#end">To the end</a>
<div class="tall"></div><h2 id="end">The end</h2>
</main></body></html>`;

describe.skipIf(!browserInstalled)('pages that cross-fade into one another, in Chromium (#3511)', () => {
  let fadeBrowser: Browser;
  let tab: Page;

  /** Waits until no fade is under way: the page root's marker is gone and no transition is running. */
  const settled = () =>
    tab.waitForFunction(`!document.documentElement.hasAttribute('${PAGE_FADE_ATTR}') && !document.activeViewTransition`);
  const transitions = () => tab.evaluate<number>('window.transitions');
  const moves = () => tab.evaluate<Array<{ to: string; held: number }>>('window.moves');
  const shown = () => tab.evaluate<string>("document.getElementById('page').dataset.page");
  /** The page's animations while the fade runs: the pseudo-element each animates, by name and length. */
  const animations = () =>
    tab.evaluate<Array<{ on: string; name: string; duration: number }>>(
      `document.getAnimations().map((a) => ({ on: a.effect.pseudoElement, name: a.animationName, duration: a.effect.getTiming().duration }))`
    );

  beforeAll(async () => {
    fadeBrowser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    tab = await fadeBrowser.newPage({ viewport: { width: 390, height: 800 }, reducedMotion: 'no-preference' });
    await tab.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      const body: Record<string, string> = {
        '/history-scroll.js': HISTORY_SCROLL_JS,
        [`/${PAGE_TRANSITION_FILE}`]: PAGE_TRANSITION_JS,
        '/svelte.js': SVELTE,
        '/navigation.js': NAVIGATION
      };
      if (Object.hasOwn(body, url.pathname)) return route.fulfill({ contentType: 'text/javascript', body: body[url.pathname] });
      return route.fulfill({ contentType: 'text/html', body: FADE_PAGE });
    });
  }, 30000);
  beforeEach(async () => {
    await tab.emulateMedia({ reducedMotion: 'no-preference' });
    await tab.goto(`${ORIGIN}/`);
    await tab.waitForFunction('window.started === true');
  });
  afterEach(async () => {
    expect(await tab.evaluate<string[]>('window.problems')).toEqual([]);
  });
  afterAll(async () => {
    await fadeBrowser?.close();
  });

  it('fades the page left behind out over the next, which is in place at the top and answers clicks at once', async () => {
    await tab.evaluate(`scrollTo({ top: 900, behavior: 'instant' })`);
    // Read as the fade starts, in the same task.
    const during = await tab.evaluate<{
      marker: string | null;
      hit: string | undefined;
      top: number;
      running: Array<{ on: string; name: string; duration: number; to: string }>;
    }>(`(async () => {
      await window.navigate('/other/');
      await document.activeViewTransition.ready;
      const r = document.getElementById('title').getBoundingClientRect();
      return {
        marker: document.documentElement.getAttribute('${PAGE_FADE_ATTR}'),
        hit: document.elementFromPoint(r.x + 5, r.y + 5)?.id,
        top: Math.round(scrollY),
        running: document.getAnimations().map((a) => ({ on: a.effect.pseudoElement, name: a.animationName, duration: a.effect.getTiming().duration, to: a.effect.getKeyframes().at(-1).opacity }))
      };
    })()`);
    expect(await transitions()).toBe(1);
    expect(during).toEqual({
      marker: 'arrived',
      hit: 'title',
      top: 0,
      // Only the page left behind is a picture, fading out at the site's ease over a quarter of a second.
      running: [{ on: '::view-transition-old(root)', name: 'so-page-fade', duration: 250, to: '0' }]
    });
    expect(await shown()).toBe('/other/');
    // SvelteKit was held only until the browser had its picture of the page.
    expect((await moves())[0].held).toBeLessThan(100);
    await settled();
    expect(await animations()).toEqual([]);
    expect(await shown()).toBe('/other/');
  });

  it('lets a real click mid-fade reach the next page, whose move changes at once', async () => {
    // A slower fade than the site's, so the click certainly lands while it runs.
    await tab.addStyleTag({ content: `html[${PAGE_FADE_ATTR}]::view-transition-old(root) { animation-duration: 5s !important; }` });
    await tab.evaluate(`window.navigate('/other/').then(() => document.activeViewTransition.ready)`);
    const third = await tab.evaluate<{ x: number; y: number }>(
      `(() => { const r = document.getElementById('to-third').getBoundingClientRect(); return { x: r.x + 20, y: r.y + 20 }; })()`
    );
    expect(await tab.evaluate('!!document.activeViewTransition')).toBe(true);
    await tab.mouse.click(third.x, third.y);
    await tab.waitForFunction("document.getElementById('page').dataset.page === '/third/'");
    expect(await transitions()).toBe(1);
    await settled();
    expect(await moves()).toEqual([expect.objectContaining({ to: '/other/' }), expect.objectContaining({ to: '/third/' })]);
  });

  it('ends a fade at once when the visitor follows a link to a section mid-fade', async () => {
    await tab.addStyleTag({ content: `html[${PAGE_FADE_ATTR}]::view-transition-old(root) { animation-duration: 5s !important; }` });
    await tab.evaluate(`window.navigate('/other/').then(() => document.activeViewTransition.ready)`);
    expect(await tab.evaluate('!!document.activeViewTransition')).toBe(true);
    // The browser's own move to the section, which SvelteKit leaves alone: no onNavigate, only its popstate.
    const section = await tab.evaluate<{ x: number; y: number }>(
      `(() => { const r = document.getElementById('to-end').getBoundingClientRect(); return { x: r.x + 20, y: r.y + 20 }; })()`
    );
    await tab.mouse.click(section.x, section.y);
    await tab.waitForFunction(
      `location.hash === '#end' && !document.activeViewTransition && !document.documentElement.hasAttribute('${PAGE_FADE_ATTR}')`,
      undefined,
      { timeout: 1000 }
    );
    expect(await transitions()).toBe(1);
  });

  it('fades the page as one picture, whatever names the site gives its own parts', async () => {
    await tab.addStyleTag({
      content: '#to-other, #to-third { view-transition-name: so-own-part; } #to-third { view-transition-name: so-other-part; }'
    });
    const running = await tab.evaluate<string[]>(`(async () => {
      await window.navigate('/other/');
      await document.activeViewTransition.ready;
      return document.getAnimations().map((a) => a.effect.pseudoElement);
    })()`);
    expect(running).toEqual(['::view-transition-old(root)']);
    // The next page's named link is live under the fade.
    const third = await tab.evaluate<string | undefined>(
      `(() => { const r = document.getElementById('to-third').getBoundingClientRect(); return document.elementFromPoint(r.x + 5, r.y + 5)?.id; })()`
    );
    expect(third).toBe('to-third');
    await settled();
  });

  it('puts the page back at once on Back and Forward, without a fade', async () => {
    await tab.evaluate(`scrollTo({ top: 2500, behavior: 'instant' })`);
    await tab.evaluate(`window.navigate('/other/')`);
    await settled();
    await tab.evaluate(`scrollTo({ top: 1200, behavior: 'instant' })`);
    await tab.evaluate('history.back()');
    await tab.waitForFunction('window.restores.length === 1');
    expect(await tab.evaluate('window.restores[0]')).toEqual({ to: 2500, at: 2500 });
    await tab.evaluate('history.forward()');
    await tab.waitForFunction('window.restores.length === 2');
    expect(await tab.evaluate('window.restores[1]')).toEqual({ to: 1200, at: 1200 });
    expect(await transitions()).toBe(1);
    expect(await tab.evaluate(`document.documentElement.hasAttribute('${PAGE_FADE_ATTR}')`)).toBe(false);
  });

  it.each([
    ['a link within the page', "window.navigate('#hours')"],
    ['a change of the page’s own address (a search, a filter)', "window.navigate('/?q=rooms', { type: 'goto' })"],
    ['a shallow move that keeps the page', "window.navigate('/other/', { type: 'goto', shallow: true })"],
    ['a browser without View Transitions', "document.startViewTransition = undefined, window.navigate('/other/')"],
    [
      'a tab out of sight',
      "Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true }), window.navigate('/other/')"
    ]
  ])('changes at once for %s', async (_what, how) => {
    await tab.evaluate(how);
    expect(await transitions()).toBe(0);
    expect(await tab.evaluate(`document.documentElement.hasAttribute('${PAGE_FADE_ATTR}')`)).toBe(false);
    expect((await moves())[0].held).toBeLessThan(20);
  });

  it('changes at once for a visitor who asks for reduced motion', async () => {
    await tab.emulateMedia({ reducedMotion: 'reduce' });
    await tab.evaluate(`window.navigate('/other/')`);
    expect(await transitions()).toBe(0);
    expect(await shown()).toBe('/other/');
  });

  it('ends a fade that is still running at the next move, which changes at once', async () => {
    await tab.evaluate(`window.navigate('/other/')`);
    await tab.waitForFunction(`document.documentElement.getAttribute('${PAGE_FADE_ATTR}') === 'arrived'`);
    await tab.evaluate(`window.navigate('/third/')`);
    expect(await transitions()).toBe(1);
    expect(await tab.evaluate(`document.documentElement.hasAttribute('${PAGE_FADE_ATTR}')`)).toBe(false);
    expect(await shown()).toBe('/third/');
    await settled();
  });

  it('lets a move that overtakes one still waiting for its picture through, the newer page shown', async () => {
    // Both in one task: the first fade has not had its frame yet when the second move reaches onNavigate.
    await tab.evaluate(`Promise.all([window.navigate('/other/'), window.navigate('/third/')])`);
    expect(await transitions()).toBe(1);
    expect(await shown()).toBe('/third/');
    expect(await tab.evaluate('location.pathname')).toBe('/third/');
    await settled();
    expect(await shown()).toBe('/third/');
  });

  it('never holds the move when the fade cannot start', async () => {
    await tab.evaluate(`document.startViewTransition = () => { throw new DOMException('Not now', 'InvalidStateError'); }`);
    await tab.evaluate(`window.navigate('/other/')`);
    expect(await shown()).toBe('/other/');
    expect((await moves())[0].held).toBeLessThan(20);
    expect(await tab.evaluate(`document.documentElement.hasAttribute('${PAGE_FADE_ATTR}')`)).toBe(false);
  });

  it('lets the move go after a moment when the browser never asks for the next page', async () => {
    // A transition whose update the browser never calls, as with a frame that never comes.
    await tab.evaluate(`document.startViewTransition = () => {
      const never = new Promise(() => {});
      return { ready: never, finished: never, updateCallbackDone: never, skipTransition: () => (window.skipped = true) };
    }`);
    await tab.evaluate(`window.navigate('/other/')`);
    const held = (await moves())[0].held;
    expect(held).toBeGreaterThanOrEqual(90);
    expect(held).toBeLessThan(400);
    expect(await shown()).toBe('/other/');
    expect(await tab.evaluate('window.skipped')).toBe(true);
    expect(await tab.evaluate(`document.documentElement.hasAttribute('${PAGE_FADE_ATTR}')`)).toBe(false);
  });

  it('lets the fade go when the next page never settles, so the page is never frozen for long', async () => {
    await tab.evaluate(`void window.navigate('/other/', { hold: new Promise(() => {}) })`);
    await tab.waitForFunction("document.getElementById('page').dataset.page === '/other/'");
    expect((await moves())[0].held).toBeLessThan(100);
    // The fade waits a second at most for the page to settle, then the page shows as it is.
    await tab.waitForFunction(`!document.documentElement.hasAttribute('${PAGE_FADE_ATTR}') && !document.activeViewTransition`, undefined, {
      timeout: 2500
    });
    expect(await shown()).toBe('/other/');
  });
});

describe('the generated root layout', () => {
  const crossFade = (s: ProjectState, motion: SiteMotion | null) => applyOperations(s, [{ type: 'token.setMotion', motion }]).state;
  const runtime = `${RUNTIME_DIR}/${PAGE_TRANSITION_FILE}`;
  /** Whether the layout starts the cross-fade, its file is there and site.css carries its rules: all or none. */
  const fades = (files: Map<string, string>) => {
    const layout = files.get('src/routes/+layout.svelte') ?? '';
    const parts = [
      files.has(runtime),
      layout.includes(`import { crossFadePages } from '../lib/siteorigin/runtime/${PAGE_TRANSITION_FILE}';`),
      /^\tcrossFadePages\(\);$/m.test(layout)
    ];
    expect(new Set(parts).size, 'the file and its start go together').toBe(1);
    return parts[0];
  };
  const fadeCss = (files: Map<string, string>) => (files.get(`${STYLES_DIR}/site.css`) ?? '').includes(PAGE_TRANSITION_CSS);

  it('keeps Back and Forward instant on every site', () => {
    const files = generateProject(createStarterState('business', 'Studio', false));
    expect(files.get('src/lib/siteorigin/runtime/history-scroll.js')).toBe(HISTORY_SCROLL_JS);
    const layout = files.get('src/routes/+layout.svelte') ?? '';
    expect(layout).toContain("import { keepHistoryScroll } from '../lib/siteorigin/runtime/history-scroll.js';");
    expect(layout).toMatch(/^\tkeepHistoryScroll\(\);$/m);
  });

  it('cross-fades the website’s pages only while the site’s motion style asks, never in the editor’s preview', () => {
    const start = createStarterState('business', 'Studio', false);
    expect(fades(generateProject(start))).toBe(false);
    expect(fadeCss(generateProject(start))).toBe(false);
    // An entrance style alone changes no page transition.
    expect(fades(generateProject(crossFade(start, { entrance: 'lift', speed: 'standard' })))).toBe(false);
    const on = crossFade(start, { entrance: 'none', speed: 'standard', pageTransition: 'cross-fade' });
    const site = generateProject(on);
    expect(fades(site)).toBe(true);
    expect(site.get(runtime)).toBe(PAGE_TRANSITION_JS);
    expect(fadeCss(site)).toBe(true);
    // After the history keeper, so Back and Forward are held at once whatever the fade does.
    const layout = site.get('src/routes/+layout.svelte') ?? '';
    expect(layout).toMatch(/^\tkeepHistoryScroll\(\);$/m);
    expect(layout.indexOf('crossFadePages();')).toBeGreaterThan(layout.indexOf('keepHistoryScroll();'));
    const preview = generateProject(on, { instrument: true });
    expect(fades(preview)).toBe(false);
    // The rules are inert there: nothing marks the page root.
    expect(fadeCss(preview)).toBe(true);
  });

  it('follows the page transition through cached runs', () => {
    const cache = new GenerationCache();
    const start = createStarterState('business', 'Studio', false);
    const run = (s: ProjectState, on: boolean) => {
      for (const opts of [{}, { instrument: true }]) {
        const files = generateProject(s, opts, cache);
        expect([...files]).toEqual([...generateProject(s, opts)]);
        expect(fades(files)).toBe(on && !('instrument' in opts));
        expect(fadeCss(files)).toBe(on);
      }
    };
    run(start, false);
    const on = crossFade(start, { entrance: 'fade', speed: 'brisk', pageTransition: 'cross-fade' });
    run(on, true);
    run(crossFade(on, { entrance: 'fade', speed: 'brisk', pageTransition: 'none' }), false);
    run(crossFade(on, null), false);
    run(on, true);
  });
});
