/**
 * A service that counts only the first page a visitor opens hears of each page after it (#3607), in a real headless
 * Chromium: the published head of a site with a stub integration that asks (Integration.pageChanges, standing in for
 * GoatCounter or Matomo), the generated runtime/page-changes.js the published layout calls, and a stand-in for
 * SvelteKit 3.4's router. Like the real one, the stand-in puts the new page in place and sets its title before it calls
 * afterNavigate (its `finish_navigation` waits for Svelte to settle), calls afterNavigate once with type 'enter' as the
 * layout mounts, leaves a jump within the page to the browser, and navigates again to the address it is on.
 *
 * The stub's own script counts the page its tags start on; every page after it is one notice, Back and Forward
 * included. A page loaded whole (a link the router does not take, as to a page with `csr = false`) is counted by its
 * script again. On a site that asks for consent nothing is heard or loaded before the visitor accepts, the pages seen
 * before are never sent, and a page moved to while the service's script is still loading is heard all the same.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { publishedHead } from '@generator/index';
import { PAGE_CHANGES_JS } from '@generator/runtime-files';
import { CONSENT_BANNER, CONSENT_CSS, CONSENT_SETTINGS } from '@generator/privacy-consent';
import { integration, integrationHead } from '@shared/integrations';
import { builtInVisitorText } from '@shared/visitor-text';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://pages.test';
const STATS = 'https://stats.test';
const TITLES: Record<string, string> = { '/': 'Home', '/about/': 'About', '/contact/': 'Contact' };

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
 * moment, then drawing it and setting its title, then calling afterNavigate. A jump to a section is the browser's.
 */
const ROUTER = `
window.afterNavigates = [];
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
};
window.startRouter = () => {
  for (const fn of window.afterNavigates) fn({ type: 'enter', from: null, to: { url: current } });
  document.addEventListener('click', (event) => {
    const a = event.target.closest('a');
    if (!a || a.hasAttribute('data-whole') || a.getAttribute('href').startsWith('#')) return;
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
const plain = (svelte: string) => svelte.replace(/ lang=\{textLang\('\w+'\)\}/g, '').replace(/\{text\(\)\.(\w+)\}/g, (_, k: string) => words[k]);

const html = (head: string, path: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${TITLES[path]}</title><style>${CONSENT_CSS}</style>
<script>window.counts = []; window.views = [];${ROUTER}</script>
<script type="importmap">{"imports":{"$app/navigation":"/navigation.js"}}</script>
${head}
<script type="module">import { tellPageChanges } from '/page-changes.js'; tellPageChanges(); startRouter(); window.routed = true;</script>
</head><body>${plain(CONSENT_BANNER)}
<main id="main"><h1 id="page">${TITLES[path]}</h1>
<a id="home" href="/">Home</a> <a id="about" href="/about/">About</a> <a id="contact" href="/contact/">Contact</a> <a id="same" href=".">This page</a> <a id="jump" href="#more">More</a> <a id="whole" href="/contact/" data-whole>Contact, loaded whole</a>
<div style="height: 2000px"></div><h2 id="more">More</h2></main>
${plain(CONSENT_SETTINGS)}</body></html>`;

function site(...ops: EditOperation[]): ProjectState {
  return applyOperations(createStarterState('blank', 'Riverside Studio', false), [{ type: 'site.update', integrations: { fathom: { siteId: 'ABCDEFGH' } } }, ...ops]).state;
}

type View = { url: string; title: string };
const at = (path: string, title = TITLES[path]): View => ({ url: `${SITE}${path}`, title });

describe.skipIf(!browserInstalled)('telling a service of each page a visitor moves to', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  let requests: string[];
  let errors: string[];
  /** Holds the service's script until released, as a slow network would. */
  let hold: Promise<void> | null;
  let release: () => void;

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
  });
  afterEach(async () => {
    stub.tags = ownTags;
    delete stub.pageChanges;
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
      if (pathname === '/page-changes.js') return route.fulfill({ contentType: 'text/javascript', body: PAGE_CHANGES_JS });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html(head, pathname) });
    });
    await context.route(`${STATS}/**`, async (route) => {
      requests.push(route.request().url());
      await hold;
      await route.fulfill({ contentType: 'text/javascript', body: 'window.counts.push(window.started);' });
    });
    await tab.goto(`${SITE}${path}`, { waitUntil: 'load' });
    await tab.waitForFunction('window.routed === true');
  };
  const counts = () => tab.evaluate<View[]>('window.counts');
  const views = () => tab.evaluate<View[]>('window.views');
  /** Moves on and waits for the page to be in place, and a moment more for any notice that should not come. */
  const go = async (how: () => Promise<unknown>, path: string) => {
    await how();
    await tab.waitForFunction((title) => document.title === title && document.getElementById('page')?.textContent === title, TITLES[path]);
    await tab.waitForTimeout(120);
  };
  const follow = (id: string, path: string) => go(() => tab.click(`#${id}`), path);

  it('hears each page after the first once, Back and Forward included, with its address and title', async () => {
    await open(publishedHead(site()));
    await tab.waitForFunction('window.counts.length === 1');
    await follow('about', '/about/');
    await follow('contact', '/contact/');
    await go(() => tab.goBack(), '/about/');
    await go(() => tab.goBack(), '/');
    await go(() => tab.goForward(), '/about/');
    expect(await views()).toEqual([at('/about/'), at('/contact/'), at('/about/'), at('/'), at('/about/')]);
    // The first page is the service's own script's alone.
    expect(await counts()).toEqual([at('/')]);
    expect(requests).toEqual([`${STATS}/count.js`]);
  });

  it('hears nothing of a navigation that ends where it began, or of a jump within the page', async () => {
    await open(publishedHead(site()), '/about/');
    await follow('same', '/about/');
    await tab.click('#jump');
    await tab.waitForFunction(() => location.hash === '#more');
    await go(() => tab.goBack(), '/about/');
    expect(new URL(tab.url()).hash).toBe('');
    expect(await views()).toEqual([]);
    await follow('home', '/');
    expect(await views()).toEqual([at('/')]);
  });

  it('leaves a page loaded whole to the service’s own script, as one served without the router is', async () => {
    await open(publishedHead(site()));
    await follow('about', '/about/');
    await tab.click('#whole');
    await tab.waitForURL(`${SITE}/contact/`);
    await tab.waitForFunction('window.routed === true && window.counts.length === 1');
    await tab.waitForTimeout(120);
    expect(await counts()).toEqual([at('/contact/')]);
    expect(await views()).toEqual([]);
  });

  it('hears each page once however often its listener runs', async () => {
    const listener = integrationHead(site().site).split('\n<script>window.started')[0];
    expect(listener).toMatch(/^<script>\(\(\) => \{[\s\S]*siteorigin:pageview[\s\S]*\}\)\(\);<\/script>$/);
    await open(`${publishedHead(site())}\n${listener}`);
    await follow('about', '/about/');
    await follow('contact', '/contact/');
    expect(await views()).toEqual([at('/about/'), at('/contact/')]);
  });

  describe('on a site that asks for consent', () => {
    const asking = () => publishedHead(site({ type: 'site.update', privacyConsent: true }));

    it('hears nothing before the visitor accepts, never the pages before, and each page after', async () => {
      await open(asking());
      await follow('about', '/about/');
      await follow('contact', '/contact/');
      expect(await views()).toEqual([]);
      expect(requests).toEqual([]);
      await tab.click('[data-so-consent="accept"]');
      await tab.waitForFunction('window.counts.length === 1');
      // The service's own script counts the page the visitor accepted on; nothing before it is sent.
      expect(await counts()).toEqual([at('/contact/')]);
      expect(await views()).toEqual([]);
      await follow('home', '/');
      await go(() => tab.goBack(), '/contact/');
      expect(await views()).toEqual([at('/'), at('/contact/')]);
      expect(await counts()).toEqual([at('/contact/')]);
    });

    it('hears a page moved to while the service’s script is still loading', async () => {
      await open(asking());
      hold = new Promise((done) => (release = done));
      await tab.click('[data-so-consent="accept"]');
      await follow('about', '/about/');
      expect(await views()).toEqual([at('/about/')]);
      expect(await counts()).toEqual([]);
      release();
      await tab.waitForFunction('window.counts.length === 1');
      // The page its tags started on, where the visitor accepted.
      expect(await counts()).toEqual([at('/')]);
    });

    it('hears nothing once the visitor refuses, or takes a yes back', async () => {
      await open(asking());
      await tab.click('[data-so-consent="reject"]');
      await follow('about', '/about/');
      expect(await views()).toEqual([]);
      expect(requests).toEqual([]);
      // A yes, then taken back from the Privacy settings button: the page reloads without what loaded.
      await tab.click('[data-so-consent="settings"]');
      await tab.click('[data-so-consent="accept"]');
      await tab.waitForFunction('window.counts.length === 1');
      await tab.click('[data-so-consent="settings"]');
      await Promise.all([tab.waitForEvent('load'), tab.click('[data-so-consent="reject"]')]);
      await tab.waitForFunction('window.routed === true');
      await follow('contact', '/contact/');
      expect(await views()).toEqual([]);
      expect(await counts()).toEqual([]);
      expect(requests).toEqual([`${STATS}/count.js`]);
    });
  });
});
