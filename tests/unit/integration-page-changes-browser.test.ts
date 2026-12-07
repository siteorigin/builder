/**
 * A service that counts only the first page a visitor opens hears of each page after it (#3607), in a real headless
 * Chromium: the published head of a site with a stub integration that asks (Integration.pageChanges, standing in for
 * GoatCounter or Matomo), the generated runtime/page-changes.js the published layout calls, and a stand-in for
 * SvelteKit 3.4's router. Like the real one, the stand-in puts the new page in place and sets its title before it calls
 * afterNavigate (its `finish_navigation` waits for Svelte to settle), calls afterNavigate once with type 'enter' as the
 * layout mounts, leaves a jump within the page to the browser, and navigates again to the address it is on.
 *
 * The stub's own script counts the page its tags start on; every page after it is one notice, Back and Forward
 * included. A page served without SvelteKit's client (`csr = false`) loads whole and is counted by that script. On a
 * site that asks for consent nothing is heard or loaded before the visitor accepts, the pages seen before are never
 * sent, a page moved to while the service's script is still loading is heard all the same, and nothing is heard once
 * a yes is taken back.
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
import { GOATCOUNTER_SCRIPT, integration, integrationHead } from '@shared/integrations';
import { builtInVisitorText } from '@shared/visitor-text';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://pages.test';
const STATS = 'https://stats.test';
const TITLES: Record<string, string> = { '/': 'Home', '/about/': 'About', '/contact/': 'Contact', '/plain/': 'Plain' };
/** The page served as plain HTML, without SvelteKit's client. */
const PLAIN = '/plain/';

/**
 * The stub service. Its tags note the page they start on and load its script, which counts that page; its page changes
 * are kept as they are heard. The script blocks, so on a site that asks for consent what follows it waits for it.
 */
const stub = integration('fathom');
const ownTags = stub.tags;
const STUB_TAGS = `<script>window.started = { url: location.href, title: document.title };</script>\n<script src="${STATS}/count.js"></script>`;

/** `$app/navigation` as the stand-in router gives it. */
const NAVIGATION = 'export function afterNavigate(fn) { window.afterNavigates.push(fn); }';
/**
 * The router: takes a link to another address (or to the one it is on) and Back and Forward, loading the page for a
 * moment, then drawing it and setting its title, then calling afterNavigate; `navigations` counts the navigations it
 * has finished. A jump to a section is the browser's, unless the link says the router takes it (as a `goto` would).
 * A link marked `data-whole` loads its page whole.
 */
const ROUTER = `
window.afterNavigates = [];
window.navigations = 0;
let current = new URL(location.href);
const draw = () => {
  document.title = ${JSON.stringify(TITLES)}[location.pathname];
  document.getElementById('page').textContent = document.title;
};
const arrive = async (type, from) => {
  await new Promise((r) => setTimeout(r, 30));
  draw();
  await undefined;
  for (const fn of window.afterNavigates) fn({ type, from: from && { url: from }, to: { url: new URL(location.href) } });
  window.navigations++;
};
window.startRouter = () => {
  for (const fn of window.afterNavigates) fn({ type: 'enter', from: null, to: { url: current } });
  document.addEventListener('click', (event) => {
    const a = event.target.closest('a');
    if (!a || a.hasAttribute('data-whole') || (a.getAttribute('href').startsWith('#') && !a.hasAttribute('data-routed'))) return;
    event.preventDefault();
    const from = current;
    history[a.href === location.href ? 'replaceState' : 'pushState']({}, '', a.href);
    current = new URL(location.href);
    arrive('link', from);
  });
  addEventListener('popstate', () => {
    const to = new URL(location.href);
    const from = current;
    current = to;
    // Between a page and a section of it: SvelteKit only notes the address.
    if (to.pathname === from.pathname && to.search === from.search) return;
    arrive('popstate', from);
  });
};
`;

const words = builtInVisitorText('en') as Record<string, string>;
const plain = (svelte: string) =>
  svelte.replace(/ lang=\{textLang\('\w+'\)\}/g, '').replace(/\{text\(\)\.(\w+)\}/g, (_, k: string) => words[k]);

/** A page of the site: with SvelteKit's client (the stand-in router and page-changes.js), but for the plain one. */
const html = (head: string, path: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${TITLES[path]}</title><style>${CONSENT_CSS}</style>
<script>window.counts = []; window.views = [];</script>
${path === PLAIN ? '' : `<script>${ROUTER}</script>\n<script type="importmap">{"imports":{"$app/navigation":"/navigation.js"}}</script>`}
${head}
${path === PLAIN ? '' : `<script type="module">import { tellPageChanges } from '/page-changes.js'; tellPageChanges(); startRouter(); window.routed = true;</script>`}
</head><body>${plain(CONSENT_BANNER)}
<main id="main"><h1 id="page">${TITLES[path]}</h1>
<a id="home" href="/">Home</a> <a id="about" href="/about/">About</a> <a id="contact" href="/contact/">Contact</a> <a id="same" href=".">This page</a> <a id="query" href="?page=2">Page 2</a>
<a id="jump" href="#more">More</a> <a id="routed-jump" href="#more" data-routed>More, by the router</a> <a id="plain" href="${PLAIN}" data-whole>Plain</a>
<div style="height: 2000px"></div><h2 id="more">More</h2></main>
${plain(CONSENT_SETTINGS)}</body></html>`;

function site(...ops: EditOperation[]): ProjectState {
  return applyOperations(createStarterState('blank', 'Riverside Studio', false), [
    { type: 'site.update', integrations: { fathom: { siteId: 'ABCDEFGH' } } },
    ...ops
  ]).state;
}

/**
 * A stand-in for GoatCounter's count.js (https://github.com/arp242/goatcounter/blob/master/public/count.js) as far as
 * what it counts goes: a count's path and title are those given, else the settings', a setting that is a function being
 * handed what would have been sent (the canonical link's path, else the address's); it keeps what it was told nowhere
 * before it has run, and counts the page it finds once the body is there.
 */
const COUNT_JS = `
const gc = (window.goatcounter = window.goatcounter || {});
gc.count = (vars = {}) => {
  let title = vars.title === undefined ? gc.title : vars.title;
  let path = vars.path === undefined ? gc.path : vars.path;
  const titled = typeof title === 'function' && title, pathed = typeof path === 'function' && path;
  if (title == null || titled) title = document.title;
  if (path == null || pathed) {
    const link = document.querySelector('link[rel="canonical"][href]');
    const at = link ? new URL(link.href) : location;
    path = at.pathname + at.search;
  }
  if (titled) title = titled(title);
  if (pathed) path = pathed(path);
  window.counts.push({ path, title, referrer: vars.referrer });
};
const settings = JSON.parse(document.querySelector('script[data-goatcounter]').dataset.goatcounterSettings || '{}');
// A click event counts through goatcounter.count() itself.
gc.bind_events = () => {
  window.bound = (window.bound || 0) + 1;
  document.getElementById('more').addEventListener('click', () => gc.count({ path: 'event', title: 'event' }));
};
if (!settings.no_onload) gc.count();
`;

type View = { url: string; title: string };
const at = (path: string): View => ({ url: `${SITE}${path}`, title: TITLES[new URL(path, SITE).pathname] });

describe.skipIf(!browserInstalled)('telling a service of each page a visitor moves to', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  let requests: string[];
  let errors: string[];
  /** Holds the service's script until released, as a slow network would; `reached` is called once one is held. */
  let hold: Promise<void> | null;
  let release: (() => void) | null;
  let reached: () => void = () => {};
  /** Holds a deferred script of the site's own, and with it DOMContentLoaded. */
  let slow: Promise<void> = Promise.resolve();

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    stub.tags = () => STUB_TAGS;
    stub.pageChanges = () => '(view) => window.views.push(view)';
    requests = [];
    errors = [];
    hold = null;
    release = null;
    slow = Promise.resolve();
  });
  afterEach(async () => {
    stub.tags = ownTags;
    delete stub.pageChanges;
    release?.();
    await context?.close();
    expect(errors).toEqual([]);
  });

  const open = async (head: string, path = '/') => {
    context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    context.setDefaultTimeout(5_000);
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(`${SITE}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/navigation.js') return route.fulfill({ contentType: 'text/javascript', body: NAVIGATION });
      if (pathname === '/slow.js') return slow.then(() => route.fulfill({ contentType: 'text/javascript', body: '' }));
      if (pathname === '/page-changes.js') return route.fulfill({ contentType: 'text/javascript', body: PAGE_CHANGES_JS });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html(head, pathname) });
    });
    await context.route(`${STATS}/**`, async (route) => {
      requests.push(route.request().url());
      if (hold) {
        reached();
        await hold;
      }
      await route.fulfill({ contentType: 'text/javascript', body: 'window.counts.push(window.started);' });
    });
    await context.route(GOATCOUNTER_SCRIPT, async (route) => {
      requests.push(route.request().url());
      if (hold) {
        reached();
        await hold;
      }
      await route.fulfill({ contentType: 'text/javascript', body: COUNT_JS });
    });
    await tab.goto(`${SITE}${path}`, { waitUntil: 'load' });
    if (path !== PLAIN) await tab.waitForFunction('window.routed === true');
  };
  const counts = () => tab.evaluate<View[]>('window.counts');
  const views = () => tab.evaluate<View[]>('window.views');
  /** Moves on in a way the router takes, and waits until it has finished that navigation (afterNavigate called). */
  const route = async (how: () => Promise<unknown>) => {
    const before = await tab.evaluate<number>('window.navigations');
    await how();
    await tab.waitForFunction(`window.navigations > ${before}`);
  };
  const follow = (id: string) => route(() => tab.click(`#${id}`));

  it('hears each page after the first once, Back and Forward included, with its address and title', async () => {
    await open(publishedHead(site()));
    await tab.waitForFunction('window.counts.length === 1');
    await follow('about');
    await follow('contact');
    await follow('query');
    await route(() => tab.goBack());
    await route(() => tab.goBack());
    await route(() => tab.goBack());
    await route(() => tab.goForward());
    expect(await views()).toEqual([
      at('/about/'),
      at('/contact/'),
      at('/contact/?page=2'),
      at('/contact/'),
      at('/about/'),
      at('/'),
      at('/about/')
    ]);
    // The first page is the service's own script's alone.
    expect(await counts()).toEqual([at('/')]);
    expect(requests).toEqual([`${STATS}/count.js`]);
  });

  it('hears nothing of a navigation that ends where it began, or of a jump within the page', async () => {
    await open(publishedHead(site()), '/about/');
    await follow('same');
    // A section of the page, as the router or the browser follows it, and Back from it.
    await follow('routed-jump');
    expect(new URL(tab.url()).hash).toBe('#more');
    await tab.evaluate('history.back()');
    await tab.waitForFunction('location.hash === ""');
    await tab.click('#jump');
    await tab.waitForFunction('location.hash === "#more"');
    await tab.evaluate('history.back()');
    await tab.waitForFunction('location.hash === ""');
    expect(await views()).toEqual([]);
    await follow('home');
    expect(await views()).toEqual([at('/')]);
  });

  it('leaves a page served without SvelteKit’s client (csr = false) to the service’s own script', async () => {
    await open(publishedHead(site()));
    await follow('about');
    await Promise.all([tab.waitForURL(`${SITE}${PLAIN}`, { waitUntil: 'load' }), tab.click('#plain')]);
    await tab.waitForFunction('window.counts.length === 1');
    expect(await counts()).toEqual([at(PLAIN)]);
    expect(await views()).toEqual([]);
    expect(await tab.evaluate('typeof window.routed')).toBe('undefined');
  });

  it('hears each page once however often its listener runs', async () => {
    const listener = integrationHead(site().site).split('\n<script>window.started')[0];
    expect(listener).toMatch(/^<script>\(\(\) => \{[\s\S]*siteorigin:pageview[\s\S]*\}\)\(\);<\/script>$/);
    await open(`${publishedHead(site())}\n${listener}`);
    await follow('about');
    await follow('contact');
    expect(await views()).toEqual([at('/about/'), at('/contact/')]);
  });

  describe('GoatCounter (#3621)', () => {
    const counted = (...ops: EditOperation[]) =>
      publishedHead(
        applyOperations(createStarterState('blank', 'Riverside Studio', false), [
          { type: 'site.update', integrations: { goatcounter: { site: 'riverside' } } },
          ...ops
        ]).state
      );
    const view = (path: string) => ({ path, title: TITLES[new URL(path, SITE).pathname] });
    const sent = () => tab.evaluate<Array<{ path: string; title: string }>>('window.counts');

    it('counts each page seen once: the first, those moved to, Back and Forward', async () => {
      await open(counted());
      await tab.waitForFunction('window.counts.length === 1');
      await follow('about');
      await follow('query');
      await route(() => tab.goBack());
      await route(() => tab.goForward());
      expect(await sent()).toMatchObject([view('/'), view('/about/'), view('/about/?page=2'), view('/about/'), view('/about/?page=2')]);
      // No page moved to is credited to where the visitor first came from.
      expect((await tab.evaluate<Array<{ referrer?: string }>>('window.counts')).map((c) => c.referrer)).toEqual([
        undefined,
        '',
        '',
        '',
        ''
      ]);
    });

    it('counts a page served without SvelteKit’s client once', async () => {
      await open(counted(), PLAIN);
      await tab.waitForFunction('window.counts.length > 0');
      expect(await sent()).toMatchObject([view(PLAIN)]);
    });

    it('sends nothing before the visitor accepts, and counts both pages when they move on before count.js has loaded', async () => {
      await open(counted({ type: 'site.update', privacyConsent: true }));
      await follow('about');
      expect(requests).toEqual([]);
      const held = new Promise<void>((done) => (reached = done));
      hold = new Promise((done) => (release = done));
      await tab.click('[data-so-consent="accept"]');
      await held;
      await follow('contact');
      await follow('home');
      release!();
      await tab.waitForFunction('window.counts.length === 3');
      // The page accepted on first, as it was then, then each after it.
      expect(await sent()).toMatchObject([view('/about/'), view('/contact/'), view('/')]);
      await follow('about');
      expect(await sent()).toHaveLength(4);
      expect(await tab.evaluate('window.bound')).toBe(1);
    });

    it('drops what waits when the yes is taken back before count.js has loaded', async () => {
      await open(
        `<script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>\n${counted({ type: 'site.update', privacyConsent: true })}`
      );
      const held = new Promise<void>((done) => (reached = done));
      hold = new Promise((done) => (release = done));
      await tab.click('[data-so-consent="accept"]');
      await held;
      await follow('about');
      const stayed = tab.waitForEvent('dialog').then((dialog) => dialog.dismiss());
      await tab.click('[data-so-consent="settings"]');
      await tab.click('[data-so-consent="reject"]');
      await stayed;
      release!();
      await tab.waitForFunction('typeof window.goatcounter?.count === "function"');
      await tab.waitForTimeout(100);
      expect(await sent()).toEqual([]);
    });

    it('counts no click once the yes is taken back, though the page stays', async () => {
      await open(
        `<script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>\n${counted({ type: 'site.update', privacyConsent: true })}`
      );
      await tab.click('[data-so-consent="accept"]');
      await tab.waitForFunction('window.counts.length === 1');
      await tab.click('#more');
      await tab.waitForFunction('window.counts.length === 2');
      const stayed = tab.waitForEvent('dialog').then((dialog) => dialog.dismiss());
      await tab.click('[data-so-consent="settings"]');
      await tab.click('[data-so-consent="reject"]');
      await stayed;
      await tab.click('#more');
      expect(await sent()).toHaveLength(2);
    });

    it('takes a page’s path from its canonical link on the same host, and its title from after the tags', async () => {
      await open(`${counted()}\n<link rel="canonical" href="${SITE}/canonical/"><title>Later</title>`, PLAIN);
      await tab.waitForFunction('window.counts.length > 0');
      expect(await sent()).toMatchObject([{ path: '/canonical/' }]);
    });

    it('keeps the first page as it was when the visitor moves on before the page has been read', async () => {
      let done!: () => void;
      slow = new Promise((resolve) => (done = resolve));
      const opened = open(`${counted()}\n<script defer src="/slow.js"></script>`, PLAIN);
      await expect.poll(() => tab?.evaluate('typeof window.goatcounter?.count').catch(() => '')).toBe('function');
      await tab.evaluate(
        `history.pushState({}, '', '/about/'); dispatchEvent(new CustomEvent('siteorigin:pageview', { detail: { url: location.href, title: 'About' } }))`
      );
      done();
      await opened;
      await tab.waitForFunction('window.counts.length === 2');
      expect(await sent()).toMatchObject([{ path: PLAIN }, { path: '/about/' }]);
    });

    it('sends nothing held once another tab has said no, before this one hears of it', async () => {
      await open(
        `<script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>\n${counted({ type: 'site.update', privacyConsent: true })}`
      );
      const held = new Promise<void>((done) => (reached = done));
      hold = new Promise((done) => (release = done));
      await tab.click('[data-so-consent="accept"]');
      await held;
      const stayed = tab.waitForEvent('dialog').then((dialog) => dialog.dismiss());
      // As another tab saves it: this document hears no storage event for its own write.
      await tab.evaluate(`for (const key of Object.keys(localStorage)) localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), choice: 'reject' }));
        setTimeout(() => document.dispatchEvent(new Event('visibilitychange')));`);
      await stayed;
      release!();
      await tab.waitForFunction('typeof window.goatcounter?.count === "function"');
      await tab.waitForTimeout(100);
      expect(await sent()).toEqual([]);
    });

    it('counts a whole page Back or Forward brings out of the back-forward cache', async () => {
      await open(counted(), PLAIN);
      await tab.waitForFunction('window.counts.length === 1');
      await tab.evaluate('dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))');
      expect(await sent()).toMatchObject([view(PLAIN), view(PLAIN)]);
    });
  });

  describe('on a site that asks for consent', () => {
    const asking = () => publishedHead(site({ type: 'site.update', privacyConsent: true }));

    it('hears nothing before the visitor accepts, never the pages before, and each page after', async () => {
      await open(asking());
      await follow('about');
      await follow('contact');
      expect(await views()).toEqual([]);
      expect(requests).toEqual([]);
      await tab.click('[data-so-consent="accept"]');
      await tab.waitForFunction('window.counts.length === 1');
      // The service's own script counts the page the visitor accepted on; nothing before it is sent.
      expect(await counts()).toEqual([at('/contact/')]);
      expect(await views()).toEqual([]);
      await follow('home');
      await route(() => tab.goBack());
      expect(await views()).toEqual([at('/'), at('/contact/')]);
      expect(await counts()).toEqual([at('/contact/')]);
    });

    it('hears a page moved to while the service’s script is still loading', async () => {
      await open(asking());
      const held = new Promise<void>((done) => (reached = done));
      hold = new Promise((done) => (release = done));
      await tab.click('[data-so-consent="accept"]');
      await held;
      await follow('about');
      expect(await views()).toEqual([at('/about/')]);
      expect(await counts()).toEqual([]);
      release!();
      await tab.waitForFunction('window.counts.length === 1');
      // The page its tags started on, where the visitor accepted.
      expect(await counts()).toEqual([at('/')]);
      expect(await views()).toEqual([at('/about/')]);
    });

    it('hears nothing once the visitor refuses, or takes a yes back', async () => {
      await open(asking());
      await tab.click('[data-so-consent="reject"]');
      await follow('about');
      expect(await views()).toEqual([]);
      expect(requests).toEqual([]);
      // A yes, then taken back from the Privacy settings button: the page reloads without what loaded.
      await tab.click('[data-so-consent="settings"]');
      await tab.click('[data-so-consent="accept"]');
      await tab.waitForFunction('window.counts.length === 1');
      await tab.click('[data-so-consent="settings"]');
      await Promise.all([tab.waitForEvent('load'), tab.click('[data-so-consent="reject"]')]);
      await tab.waitForFunction('window.routed === true');
      await follow('contact');
      expect(await views()).toEqual([]);
      expect(await counts()).toEqual([]);
      expect(requests).toEqual([`${STATS}/count.js`]);
    });

    it('hears nothing once a yes is taken back, though the page’s own code holds up its reload', async () => {
      // A page that keeps the visitor (an unsent form, say) when the withdrawal reloads it: its listener stays.
      await open(`<script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>\n${asking()}`);
      await tab.click('[data-so-consent="accept"]');
      await tab.waitForFunction('window.counts.length === 1');
      await follow('about');
      expect(await views()).toEqual([at('/about/')]);
      const stayed = tab.waitForEvent('dialog').then((dialog) => dialog.dismiss());
      await tab.click('[data-so-consent="settings"]');
      await tab.click('[data-so-consent="reject"]');
      await stayed;
      await tab.waitForFunction('document.documentElement.getAttribute("data-so-consent-choice") === "reject"');
      await follow('contact');
      expect(await tab.evaluate<string>('location.pathname')).toBe('/contact/');
      expect(await views()).toEqual([at('/about/')]);
    });
  });
});
