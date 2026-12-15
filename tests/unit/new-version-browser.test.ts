/**
 * A page a visitor moves to loads again once a newer build of the website is published (#6452). Runs the generated
 * runtime/new-version.js in each browser engine installed, beside a stand-in for SvelteKit 3.5.0's router, which shows
 * a page it already has from what it has: it loads the page (at once, as for a page visited or loaded ahead on hover),
 * drops a move a newer one has overtaken, puts the address in the browser's history, waits for every onNavigate
 * callback, puts the page in place, scrolls it as the theme scrolls (smoothly here), and settles the move just before
 * `navigating` empties. Like SvelteKit, it keeps where each history entry was scrolled in the tab's storage, the
 * current entry's as the document unloads, and puts that back on Back and Forward and as a document starts on an entry
 * carrying its state. The stand-in for `updated` from $app/state asks _app/version.json as SvelteKit 3.5.0's does.
 *
 * The website serves one build at a time, and the test switches it from the old to the new, as publishing does.
 */
import { existsSync } from 'node:fs';
import { chromium, firefox, webkit, type Browser, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NEW_VERSION_JS, NEW_VERSION_LATE_MS } from '@generator/runtime-files';

const ORIGIN = 'https://site.test';

const OLD = { version: 'a1', fee: 'R2,350' };
const NEW = { version: 'b2', fee: 'R2,575' };

const NAVIGATION = 'export function onNavigate(fn) { window.onNavigates.push(fn); }';

/** SvelteKit 3.5.0's updated (src/runtime/app/state/client.svelte.js), with the build the page was loaded from. */
const STATE = `
export const navigating = { get complete() { return window.under_way?.complete ?? null; } };
let checking;
let current = false;
export const updated = {
  get current() { return current; },
  async check() {
    if (current) return true;
    return (checking ??= (async () => {
      try {
        const res = await fetch('/_app/version.json', { headers: { 'cache-control': 'no-cache' } });
        if (!res.ok) return false;
        const data = await res.json();
        return (current ||= data.version !== window.BUILD.version);
      } catch {
        return false;
      } finally {
        checking = undefined;
      }
    })());
  }
};
window.check = () => updated.check();
`;

/**
 * The router, as above. Every page it puts in place is logged in window.shown. window.loading names how long a page
 * takes to load by its path (none: at once).
 */
const ROUTER = `
const KEY = 'sveltekit:metadata';
window.onNavigates = [];
window.shown = [];
window.loading = {};
window.under_way = null;
window.document_id = Math.random();
history.scrollRestoration = 'manual';
const kept = (index) => Number(sessionStorage.getItem('scroll:' + index) ?? 0);
const keep = (index) => sessionStorage.setItem('scroll:' + index, String(scrollY));
let index = history.state?.[KEY]?.historyIndex;
if (index) addEventListener('DOMContentLoaded', () => scrollTo({ top: kept(index), behavior: 'instant' }));
else {
  index = Date.now();
  history.replaceState({ [KEY]: { historyIndex: index } }, '', location.href);
}
let current = new URL(location.href);
addEventListener('beforeunload', () => keep(index));
async function navigate(type, url, replace = false) {
  // SvelteKit works out which route an address is before navigating says a move is under way.
  await new Promise((r) => setTimeout(r, window.resolving ?? 0));
  let fulfil, reject;
  const complete = new Promise((f, r) => ((fulfil = f), (reject = r)));
  complete.catch(() => {});
  const navigation = { type, from: { url: current }, to: { url }, willUnload: false, shallow: false, complete };
  window.under_way = navigation;
  const popped = type === 'popstate' ? kept(index) : null;
  await new Promise((r) => setTimeout(r, window.loading[url.pathname] ?? 0));
  if (window.under_way !== navigation) return reject(new Error('navigation aborted'));
  if (type !== 'popstate') {
    keep(index);
    index = replace ? index : index + 1;
    history[replace ? 'replaceState' : 'pushState']({ [KEY]: { historyIndex: index } }, '', url);
  }
  await Promise.all(window.onNavigates.map((fn) => fn(navigation)));
  current = url;
  document.getElementById('page').dataset.page = url.pathname;
  document.getElementById('fee').textContent = window.BUILD.fee;
  window.shown.push(url.pathname + url.search);
  if (popped !== null) scrollTo({ top: popped, behavior: 'instant' });
  else if (url.hash) document.querySelector(url.hash).scrollIntoView();
  else scrollTo(0, 0);
  fulfil();
  await undefined;
  await undefined;
  await undefined;
  window.under_way = null;
}
document.addEventListener('click', (event) => {
  const a = event.target.closest('a');
  if (!a) return;
  event.preventDefault();
  navigate('link', new URL(a.href));
});
addEventListener('popstate', (event) => {
  keep(index);
  index = event.state[KEY].historyIndex;
  navigate('popstate', new URL(location.href));
});
window.goto = (href, replace) => void navigate('goto', new URL(href, location.href), replace);
`;

const pageHtml = (build: typeof OLD) => `<!doctype html><html><head><meta name="viewport" content="width=device-width">
<style>html { scroll-behavior: smooth; } body { margin: 0; } .tall { height: 3000px; }</style>
<script>window.BUILD = ${JSON.stringify(build)};</script>
<script type="importmap">{"imports":{"$app/navigation":"/navigation.js","$app/state":"/state.js"}}</script>
<script>${ROUTER}</script>
<script type="module">import { loadNewVersion } from '/new-version.js'; loadNewVersion(); window.started = true;</script>
</head><body><main id="page">
<p>Home consultation <span id="fee">${build.fee}</span></p>
<a id="to-fees" href="/fees/">See fees</a> <a id="to-book" href="/book/">Book a consultation</a>
<a id="to-visits" href="/planning/fees/#visits">Visits</a>
<input id="name" aria-label="Name">
<div class="tall"></div><h2 id="visits">Visits</h2><div class="tall"></div>
</main></body></html>`;

let browser: Browser;
let page: Page;
/** The build the website serves. */
let serving = OLD;
/** How the website answers _app/version.json: after so many milliseconds, or not at all. */
let answer: number | 'never' = 0;
let asked = 0;

const documentId = () => page.evaluate<number>('window.document_id');
const shown = () => page.evaluate<string[]>('window.shown');
const fee = () => page.evaluate<string>("document.getElementById('fee').textContent");
const scrolled = () => page.evaluate<number>('Math.round(scrollY)');
const scrollTo = (top: number) => page.evaluate(`scrollTo({ top: ${top}, behavior: 'instant' })`);
const started = () => page.waitForFunction('window.started === true');
/** Clicks the link where it is: Playwright's own click would scroll to it first. */
const click = (id: string) => page.evaluate(`document.getElementById('${id}').click()`);
/** Runs `act`, and waits for the router to put a page in place from what the browser has. */
async function inPlace(act: () => Promise<unknown>) {
  const count = (await shown()).length;
  await act();
  await page.waitForFunction(`window.shown.length > ${count}`);
}
/** Runs `act`, and waits for the page to load again from the website. */
async function loadedAgain(act: () => Promise<unknown>) {
  const loaded = page.waitForEvent('load');
  await act();
  await loaded;
  await started();
}
/** The page stays the document it was, well past the moment a newer build would have replaced it. */
async function stays(id: number) {
  await page.waitForTimeout(600);
  expect(await documentId()).toBe(id);
}

const ENGINES: Array<[string, BrowserType]> = [
  ['Chromium', chromium],
  ['WebKit', webkit],
  ['Firefox', firefox]
];

for (const [name, engine] of ENGINES)
  describe.skipIf(!existsSync(engine.executablePath()))(`a page moved to once a newer build is published, in ${name}`, () => {
    beforeAll(async () => {
      browser = await engine.launch({ headless: true });
      page = await browser.newPage({ viewport: { width: 390, height: 800 } });
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== ORIGIN) return route.abort();
        const script = (body: string) => route.fulfill({ contentType: 'text/javascript', body });
        if (url.pathname === '/new-version.js') return script(NEW_VERSION_JS);
        if (url.pathname === '/navigation.js') return script(NAVIGATION);
        if (url.pathname === '/state.js') return script(STATE);
        if (url.pathname === '/_app/version.json') {
          asked++;
          const { version } = serving;
          if (answer === 'never') return route.abort('internetdisconnected');
          await new Promise((r) => setTimeout(r, answer as number));
          // A reload can overtake the answer, which then has nowhere to go.
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ version }) }).catch(() => {});
        }
        return route.fulfill({ contentType: 'text/html', body: pageHtml(serving) });
      });
    }, 30000);
    beforeEach(async () => {
      serving = OLD;
      answer = 0;
      await page.goto(`${ORIGIN}/`);
      await started();
      // The visitor has seen the fees and come back, as in the report.
      await inPlace(() => click('to-fees'));
      await inPlace(() => page.evaluate('history.back()'));
      await page.waitForTimeout(200);
      asked = 0;
    });
    afterAll(async () => {
      await browser?.close();
    });

    it('stays as it is while the website serves the same build, asked once for each move', async () => {
      const id = await documentId();
      await inPlace(() => click('to-fees'));
      await stays(id);
      expect(asked).toBe(1);
      await inPlace(() => click('to-book'));
      await stays(id);
      expect(asked).toBe(2);
      expect(await fee()).toBe(OLD.fee);
    });

    it('loads again from the newer build, at its top, and every page after agrees', async () => {
      await scrollTo(2500);
      const length = await page.evaluate<number>('history.length');
      serving = NEW;
      await loadedAgain(() => click('to-fees'));
      expect(page.url()).toBe(`${ORIGIN}/fees/`);
      expect(await fee()).toBe(NEW.fee);
      expect(await scrolled()).toBe(0);
      expect(await page.evaluate<number>('history.length')).toBe(length);
      const id = await documentId();
      await inPlace(() => click('to-book'));
      await stays(id);
      expect(await fee()).toBe(NEW.fee);
    });

    it('loads again at the section its address names', async () => {
      serving = NEW;
      await loadedAgain(() => click('to-visits'));
      expect(page.url()).toBe(`${ORIGIN}/planning/fees/#visits`);
      expect(await fee()).toBe(NEW.fee);
      expect(Math.abs(await page.evaluate<number>("document.getElementById('visits').getBoundingClientRect().top"))).toBeLessThan(2);
    });

    it('loads again on Back, where the visitor left it', async () => {
      await scrollTo(900);
      await inPlace(() => click('to-fees'));
      await page.waitForTimeout(1200);
      serving = NEW;
      await loadedAgain(() => page.evaluate('history.back()'));
      expect(page.url()).toBe(`${ORIGIN}/`);
      expect(await fee()).toBe(NEW.fee);
      expect(await scrolled()).toBe(900);
    });

    it('loads again when the site’s own code moves to it', async () => {
      serving = NEW;
      await loadedAgain(() => page.evaluate("window.goto('/book/')"));
      expect(page.url()).toBe(`${ORIGIN}/book/`);
      expect(await fee()).toBe(NEW.fee);
    });

    it('asks nothing of a change of the page’s own address', async () => {
      serving = NEW;
      const id = await documentId();
      await inPlace(() => page.evaluate("window.goto('/?q=visit', true)"));
      await stays(id);
      expect(asked).toBe(0);
    });

    it('is put in place without waiting for the answer', async () => {
      answer = 1500;
      const start = Date.now();
      await inPlace(() => click('to-fees'));
      expect(Date.now() - start).toBeLessThan(1000);
    });

    it('leaves the page the visitor moves on to, when the answer comes while they do, to its own move', async () => {
      serving = NEW;
      answer = 200;
      await page.evaluate("window.loading['/book/'] = 900");
      await loadedAgain(async () => {
        await inPlace(() => click('to-fees'));
        await click('to-book');
      });
      expect(page.url()).toBe(`${ORIGIN}/book/`);
      expect(await fee()).toBe(NEW.fee);
    });

    it('stays as it is when no answer comes, and the next move asks again', async () => {
      serving = NEW;
      answer = 'never';
      const id = await documentId();
      await inPlace(() => click('to-fees'));
      await stays(id);
      answer = 0;
      await loadedAgain(() => click('to-book'));
      expect(await fee()).toBe(NEW.fee);
    });

    it('stays as it is once the visitor types in it or changes its own address, and the next move loads again', async () => {
      serving = NEW;
      answer = 300;
      const id = await documentId();
      await inPlace(() => click('to-fees'));
      await page.focus('#name');
      await page.keyboard.type('Thandi');
      await stays(id);
      expect(await page.inputValue('#name')).toBe('Thandi');
      await loadedAgain(() => click('to-book'));

      await inPlace(() => page.evaluate("window.goto('/')"));
      // That move's own answer is in, so the next one asks afresh.
      await page.waitForTimeout(500);
      serving = OLD;
      const now = await documentId();
      await inPlace(() => click('to-fees'));
      await inPlace(() => page.evaluate("window.goto('/fees/?q=visit', true)"));
      await stays(now);
    });

    it('loads again though a script on the page fills in a field', async () => {
      serving = NEW;
      answer = 300;
      await loadedAgain(async () => {
        await inPlace(() => click('to-fees'));
        await page.evaluate("document.getElementById('name').dispatchEvent(new Event('input', { bubbles: true }))");
      });
      expect(await fee()).toBe(NEW.fee);
    });

    it('keeps the place Back leads to, when the answer comes before Back is under way', async () => {
      await scrollTo(900);
      serving = NEW;
      answer = 300;
      await inPlace(() => click('to-fees'));
      await loadedAgain(async () => {
        await page.evaluate('window.resolving = 900; history.back()');
      });
      expect(page.url()).toBe(`${ORIGIN}/`);
      expect(await scrolled()).toBe(900);
      expect(await fee()).toBe(NEW.fee);
    });

    it('stays as it is when the visitor is still scrolling it after a while', async () => {
      serving = NEW;
      const id = await documentId();
      await inPlace(() => click('to-fees'));
      await page.evaluate(`(() => {
        const until = performance.now() + ${NEW_VERSION_LATE_MS + 500};
        const step = () => { scrollBy({ top: 5, behavior: 'instant' }); if (performance.now() < until) setTimeout(step, 20); };
        step();
      })()`);
      await page.waitForTimeout(NEW_VERSION_LATE_MS + 500);
      await stays(id);
    });

    it('stays readable offline, though a newer build is known', async () => {
      serving = NEW;
      expect(await page.evaluate('window.check()')).toBe(true);
      const id = await documentId();
      await page.context().setOffline(true);
      try {
        await inPlace(() => click('to-fees'));
        await stays(id);
      } finally {
        await page.context().setOffline(false);
      }
    });

    it('stays as it is once the visitor has had it a while, and the next move loads again', async () => {
      serving = NEW;
      answer = NEW_VERSION_LATE_MS + 500;
      const id = await documentId();
      await inPlace(() => click('to-fees'));
      await page.waitForTimeout(NEW_VERSION_LATE_MS + 500);
      await stays(id);
      await loadedAgain(() => click('to-book'));
      expect(await fee()).toBe(NEW.fee);
      expect(asked).toBe(1);
    });
  });
