/**
 * Matomo on the published website (#3622), in a real headless Chromium: the published head of a site with Matomo
 * added (its own tags, and the listener that hands it page changes, #3607), the generated runtime/page-changes.js, a
 * stand-in for SvelteKit's router (as in integration-page-changes-browser.test.ts), and a stand-in for matomo.js that
 * applies the `_paq` queue as Matomo's tracker does (its setup commands first, then the rest in order, a function called
 * with the tracker as `this`) and sends each pageview to the collector with its address, title and referrer.
 *
 * The page's <title> comes after the integration's tags, as Svelte writes a page's head, so the first page's title is
 * one the tags read only once the page has been read.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { publishedHead } from '@generator/index';
import { PAGE_CHANGES_JS } from '@generator/runtime-files';
import { CONSENT_BANNER, CONSENT_CSS, CONSENT_SETTINGS } from '@generator/privacy-consent';
import { builtInVisitorText } from '@shared/visitor-text';
import { FORM_EVENT_NAME, FORM_SUBMITTED_EVENT } from '@shared/integrations';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://pages.test';
const MATOMO = 'https://stats.test/matomo';
const TITLES: Record<string, string> = { '/': 'Home', '/about/': 'About', '/contact/': 'Contact' };

/**
 * matomo.js, standing in: Matomo's commands the tags and page changes use, each pageview sent to the collector (a
 * cookie set first, unless cookies are off) and counted at once in `window.tracked`, and any other command an error.
 * `window.leaving()` is its unload hook, which writes the visitor cookie again unless cookies are off.
 */
const TRACKER = `(() => {
  const state = { cookies: true, collector: null, site: null, url: null, title: null, referrer: document.referrer };
  const tracker = {
    disableCookies() { state.cookies = false; },
    setTrackerUrl(u) { state.collector = u; },
    setSiteId(id) { state.site = id; },
    setCustomUrl(u) { state.url = u; },
    setDocumentTitle(t) { state.title = t; },
    setReferrerUrl(r) { state.referrer = r; },
    trackEvent(category, action, name, value, data, callback) {
      fetch(state.collector + '?' + new URLSearchParams({ idsite: state.site, e_c: category, e_a: action, e_n: name }), { mode: 'no-cors' }).then(() => callback?.());
    },
    trackPageView() {
      window.tracked = (window.tracked || 0) + 1;
      if (state.cookies) document.cookie = '_pk_id.' + state.site + '.1fff=visitor; path=/';
      const hit = new URLSearchParams({ idsite: state.site, url: state.url ?? location.href, action_name: state.title ?? document.title, urlref: state.referrer, cookie: String(state.cookies) });
      fetch(state.collector + '?' + hit, { mode: 'no-cors' });
    }
  };
  const apply = ([command, ...args]) => {
    if (typeof command === 'function') return command.apply(tracker, args);
    if (!tracker[command]) throw new Error('Not a command the stand-in knows: ' + command);
    tracker[command](...args);
  };
  const SETUP = ['disableCookies', 'setTrackerUrl', 'setSiteId'];
  const queue = Array.isArray(window._paq) ? window._paq : [];
  queue.filter((c) => SETUP.includes(c[0])).forEach(apply);
  queue.filter((c) => !SETUP.includes(c[0])).forEach(apply);
  window._paq = { push: (...commands) => commands.forEach(apply) };
  window.Matomo = { getAsyncTracker: () => tracker };
  window.leaving = () => state.cookies && (document.cookie = '_pk_id.' + state.site + '.1fff=visitor; path=/');
})();`;

const NAVIGATION = 'export function afterNavigate(fn) { window.afterNavigates.push(fn); }';
/** The router, as integration-page-changes-browser.test.ts stands it in: links and Back and Forward. */
const ROUTER = `
window.afterNavigates = [];
window.navigations = 0;
let current = new URL(location.href);
const arrive = async (type, from) => {
  await new Promise((r) => setTimeout(r, 30));
  document.title = ${JSON.stringify(TITLES)}[location.pathname];
  document.getElementById('page').textContent = document.title;
  await undefined;
  for (const fn of window.afterNavigates) fn({ type, from: from && { url: from }, to: { url: new URL(location.href) } });
  window.navigations++;
};
window.startRouter = () => {
  for (const fn of window.afterNavigates) fn({ type: 'enter', from: null, to: { url: current } });
  document.addEventListener('click', (event) => {
    const a = event.target.closest('a');
    if (!a) return;
    event.preventDefault();
    const from = current;
    history.pushState({}, '', a.href);
    current = new URL(location.href);
    arrive('link', from);
  });
  addEventListener('popstate', () => {
    const from = current;
    current = new URL(location.href);
    arrive('popstate', from);
  });
};
`;

const words = builtInVisitorText('en') as Record<string, string>;
const plain = (svelte: string) =>
  svelte.replace(/ lang=\{textLang\('\w+'\)\}/g, '').replace(/\{text\(\)\.(\w+)\}/g, (_, k: string) => words[k]);

const html = (head: string, path: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${CONSENT_CSS}</style>
<script>${ROUTER}</script>
<script type="importmap">{"imports":{"$app/navigation":"/navigation.js"}}</script>
${head}
<title>${TITLES[path]}</title>
<script type="module">import { tellPageChanges } from '/page-changes.js'; tellPageChanges(); startRouter(); window.routed = true;</script>
</head><body>${plain(CONSENT_BANNER)}
<main id="main"><h1 id="page">${TITLES[path]}</h1>
<a id="home" href="/">Home</a> <a id="about" href="/about/">About</a> <a id="contact" href="/contact/">Contact</a></main>
${plain(CONSENT_SETTINGS)}</body></html>`;

function site(settings: Record<string, string>, ...ops: EditOperation[]): ProjectState {
  return applyOperations(createStarterState('blank', 'Riverside Studio', false), [
    { type: 'site.update', integrations: { matomo: { siteId: '7', host: MATOMO, ...settings } } } as EditOperation,
    ...ops
  ]).state;
}

type Hit = { url: string; title: string; referrer: string };
const hit = (path: string, referrer: string): Hit => ({
  url: `${SITE}${path}`,
  title: TITLES[path],
  referrer: referrer && (referrer.startsWith('http') ? referrer : `${SITE}${referrer}`)
});

describe.skipIf(!browserInstalled)('Matomo on the published website', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  let hits: Array<Hit & { idsite: string; cookie: string }>;
  let events: string[][];
  let scripts: string[];
  let errors: string[];
  /** Holds matomo.js until released, as a slow network would; `reached` is called once it is held. */
  let hold: Promise<void> | null;
  let release: (() => void) | null;
  let reached: () => void;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    hits = [];
    events = [];
    scripts = [];
    errors = [];
    hold = null;
    release = null;
    reached = () => {};
  });
  afterEach(async () => {
    release?.();
    await context?.close();
    expect(errors).toEqual([]);
  });

  const open = async (head: string, path = '/', waitUntil: 'load' | 'domcontentloaded' = 'load') => {
    context = await browser.newContext();
    context.setDefaultTimeout(5_000);
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(`${SITE}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/navigation.js') return route.fulfill({ contentType: 'text/javascript', body: NAVIGATION });
      if (pathname === '/page-changes.js') return route.fulfill({ contentType: 'text/javascript', body: PAGE_CHANGES_JS });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html(head, pathname) });
    });
    await context.route(`${MATOMO}/**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/matomo/matomo.php') {
        const q = url.searchParams;
        if (q.has('e_c')) events.push([q.get('e_c')!, q.get('e_a')!, q.get('e_n')!]);
        else
          hits.push({
            idsite: q.get('idsite')!,
            url: q.get('url')!,
            title: q.get('action_name')!,
            referrer: q.get('urlref')!,
            cookie: q.get('cookie')!
          });
        return route.fulfill({ status: 204 });
      }
      scripts.push(url.href);
      if (hold) {
        reached();
        await hold;
      }
      await route.fulfill({ contentType: 'text/javascript', body: TRACKER });
    });
    await tab.goto(`${SITE}${path}`, { waitUntil });
    await tab.waitForFunction('window.routed === true');
  };
  const follow = async (how: () => Promise<unknown>) => {
    const before = await tab.evaluate<number>('window.navigations');
    await how();
    await tab.waitForFunction(`window.navigations > ${before}`);
  };
  const go = (id: string) => follow(() => tab.click(`#${id}`));
  /** The pageviews sent, once `n` have reached the collector: as many as the tracker made, so none is still on its way. */
  const seen = async (n: number) => {
    await expect.poll(() => hits.length).toBe(n);
    expect(await tab.evaluate('window.tracked ?? 0')).toBe(n);
    return hits.map(({ url, title, referrer }) => ({ url, title, referrer }));
  };
  const pkCookies = () => tab.evaluate<string[]>(`document.cookie.split('; ').filter((c) => c.startsWith('_pk_'))`);

  it('counts each page seen once, with its address, title and the page before it, without cookies', async () => {
    await open(publishedHead(site({})));
    expect(await seen(1)).toEqual([hit('/', '')]);
    await go('about');
    await go('contact');
    await follow(() => tab.goBack());
    expect(await seen(4)).toEqual([hit('/', ''), hit('/about/', '/'), hit('/contact/', '/about/'), hit('/about/', '/contact/')]);
    expect(new Set(hits.map((h) => `${h.idsite} ${h.cookie}`))).toEqual(new Set(['7 false']));
    expect(scripts).toEqual([`${MATOMO}/matomo.js`]);
    expect(await pkCookies()).toEqual([]);
  });

  it('sets its cookies only when the author chooses them', async () => {
    await open(publishedHead(site({ cookies: 'on' })));
    await seen(1);
    expect(hits[0].cookie).toBe('true');
    expect(await pkCookies()).toEqual(['_pk_id.7.1fff=visitor']);
  });

  it('counts the page it started on, and each page after, when the visitor moves on before its tracker loads', async () => {
    const held = new Promise<void>((done) => (reached = done));
    hold = new Promise((done) => (release = done));
    await open(publishedHead(site({})), '/', 'domcontentloaded');
    await held;
    await go('about');
    await go('contact');
    expect(hits).toEqual([]);
    release!();
    expect(await seen(3)).toEqual([hit('/', ''), hit('/about/', '/'), hit('/contact/', '/about/')]);
  });

  it('records a form the website sent as an event, and the page waits for it to be sent', async () => {
    await open(publishedHead(site({})));
    await seen(1);
    const waited = await tab.evaluate(`new Promise((done) => {
      const reports = [];
      document.dispatchEvent(new CustomEvent(${JSON.stringify(FORM_SUBMITTED_EVENT)}, { detail: { form: 'Contact', waitUntil: (p) => reports.push(p) } }));
      Promise.all(reports).then(() => done(reports.length));
    })`);
    expect(waited).toBe(1);
    expect(events).toEqual([['Forms', FORM_EVENT_NAME, 'Contact']]);
  });

  describe('on a site that asks for consent', () => {
    const asking = (settings: Record<string, string>) => publishedHead(site(settings, { type: 'site.update', privacyConsent: true }));

    it('counts nothing before the visitor accepts, then the page they accepted on and each one after', async () => {
      await open(asking({ cookies: 'on' }));
      await go('about');
      await go('contact');
      expect(scripts).toEqual([]);
      await tab.click('[data-so-consent="accept"]');
      expect(await seen(1)).toEqual([hit('/contact/', '')]);
      await go('home');
      expect(await seen(2)).toEqual([hit('/contact/', ''), hit('/', '/contact/')]);
      expect(await pkCookies()).toEqual(['_pk_id.7.1fff=visitor']);
    });

    it('clears its cookies when a yes is taken back, and counts nothing more', async () => {
      await open(asking({ cookies: 'on' }));
      await tab.click('[data-so-consent="accept"]');
      await seen(1);
      expect(await pkCookies()).toHaveLength(1);
      await tab.click('[data-so-consent="settings"]');
      await Promise.all([tab.waitForEvent('load'), tab.click('[data-so-consent="reject"]')]);
      await tab.waitForFunction('window.routed === true');
      expect(await pkCookies()).toEqual([]);
      await go('about');
      // The reloaded page never loads the tracker: it sends nothing more.
      expect(scripts).toEqual([`${MATOMO}/matomo.js`]);
      expect(await tab.evaluate('typeof window.leaving')).toBe('undefined');
      expect(hits).toHaveLength(1);
    });

    it('writes no cookie again once a yes is taken back, though the page holds up its reload', async () => {
      await open(
        `<script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>\n${asking({ cookies: 'on' })}`
      );
      await tab.click('[data-so-consent="accept"]');
      await seen(1);
      const stayed = tab.waitForEvent('dialog').then((dialog) => dialog.dismiss());
      await tab.click('[data-so-consent="settings"]');
      await tab.click('[data-so-consent="reject"]');
      await stayed;
      expect(await pkCookies()).toEqual([]);
      // The tracker's unload hook, as the visitor leaves or hides the page.
      await tab.evaluate('window.leaving()');
      expect(await pkCookies()).toEqual([]);
      await go('about');
      expect(await tab.evaluate('window.tracked')).toBe(1);
    });

    it('sends nothing its tracker queued if the yes is taken back before it loads, though the page holds up its reload', async () => {
      await open(
        `<script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>\n${asking({ cookies: 'on' })}`
      );
      const held = new Promise<void>((done) => (reached = done));
      hold = new Promise((done) => (release = done));
      await tab.click('[data-so-consent="accept"]');
      await held;
      await go('about');
      const stayed = tab.waitForEvent('dialog').then((dialog) => dialog.dismiss());
      await tab.click('[data-so-consent="settings"]');
      await tab.click('[data-so-consent="reject"]');
      await stayed;
      await tab.waitForFunction('document.documentElement.getAttribute("data-so-consent-choice") === "reject"');
      release!();
      await tab.waitForFunction('!Array.isArray(window._paq)');
      await go('contact');
      // The tracker has run the whole queue (it does so as it loads): it made no pageview, and leaving writes no cookie.
      expect(await tab.evaluate('window.tracked ?? 0')).toBe(0);
      await tab.evaluate('window.leaving()');
      expect(hits).toEqual([]);
      expect(await pkCookies()).toEqual([]);
    });
  });
});
