/**
 * The consent banner (#1946) in a real headless Chromium: a page with the published head of a site that asks
 * (generator/privacy-consent.ts), its banner and Privacy settings button as the layout writes them, in English, and
 * its trackers answered locally. Nothing reaches a tracker before the visitor accepts; Accept loads what waits in
 * order (each blocking script, then the deferred ones) and is remembered; Reject loads nothing; withdrawing, in this
 * tab or another, reloads the page without them, even where the browser will not store the withdrawal; a choice made
 * for other services, or storage the browser refuses, asks again. Google's tag hears each choice in Consent Mode v2.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { installComponent, makeInstance } from '@engine/install';
import { publishedHead } from '@generator/index';
import {
  CONSENT_BANNER,
  CONSENT_CSS,
  CONSENT_PURPOSES_BANNER,
  CONSENT_PURPOSES_CSS,
  CONSENT_SETTINGS,
  consentPolicies,
  consentStorageKey,
  publishedHeadParts
} from '@generator/privacy-consent';
import { builtInVisitorText } from '@shared/visitor-text';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://consent.test';
/** The same site as it is published, on https. */
const SECURE = 'https://consent.test';
const TRACKER = 'https://tracker.test';

/** A site asking for consent, with Fathom and head code whose inline script needs the slow script before it. */
function site(): ProjectState {
  const ops: EditOperation[] = [
    {
      type: 'site.update',
      privacyConsent: true,
      integrations: { fathom: { siteId: 'ABCDEFGH' } },
      headCode: `<meta name="google-site-verification" content="abc">\n<script src="${TRACKER}/slow.js"></script>\n<script>window.order.push(typeof slow === 'function' ? 'inline after slow' : 'inline too early');</script>`
    }
  ];
  return applyOperations(createStarterState('blank', 'Riverside Studio', false), ops).state;
}

/** The same site with Google Analytics, which sets cookies, beside Fathom. */
const withAnalytics = (state: ProjectState): ProjectState =>
  applyOperations(state, [{ type: 'site.update', integrations: { googleAnalytics: { measurementId: 'G-ABC123' } } }]).state;

/** The same site with the theme's contact form behind Cloudflare Turnstile, a check that goes by Analytics alone. */
function withFormCheck(state: ProjectState): ProjectState {
  const s = structuredClone(state);
  const def = s.components[installComponent(s, 'contact.form')];
  const node = makeInstance(def, {
    provider: 'endpoint',
    endpoint: 'https://formspree.io/f/abc123',
    turnstileSiteKey: '0x4AAAAAAADnPIDROrmt1Wwj'
  });
  const home = s.pages[s.site.homePageId];
  home.nodes[node.id] = node;
  home.rootIds.push(node.id);
  return s;
}

/** The layout's Svelte markup as a page in English shows it. */
const words = builtInVisitorText('en') as Record<string, string>;
const plain = (svelte: string) =>
  svelte.replace(/ lang=\{textLang\('\w+'\)\}/g, '').replace(/\{text\(\)\.(\w+)\}/g, (_, k: string) => words[k]);

/**
 * gtag.js as it reads Google's queue: every command already there, then that it has loaded, then each command pushed,
 * kept in the tab's session so a command pushed just before the page reloads is still there after it. A command is a
 * call's arguments, as gtag() pushes them.
 */
const GTAG = `(() => {
  const plain = (a) => (Object.prototype.toString.call(a) === '[object Arguments]' ? Array.from(a, (v) => (v instanceof Date ? 'date' : v)) : ['not a command', a]);
  const log = () => JSON.parse(sessionStorage.getItem('gtag') || '[]');
  const record = (a) => sessionStorage.setItem('gtag', JSON.stringify([...log(), a]));
  const queue = (window.dataLayer = window.dataLayer || []);
  queue.forEach((a) => record(plain(a)));
  record(['gtag.js loaded']);
  const push = queue.push;
  queue.push = function (...a) { a.forEach((c) => record(plain(c))); return push.apply(this, a); };
})();`;

/** The same site with Google Ads beside Google Analytics: its visitors answer Analytics and Marketing apart (#5766). */
const withAds = (state: ProjectState): ProjectState =>
  applyOperations(withAnalytics(state), [
    { type: 'site.update', integrations: { googleAds: { conversionId: 'AW-123456789', label: 'AbC-D_efG123' } } }
  ]).state;

/** Whether the head's consent script asks about Marketing, so the layout shows the banner with a box for each purpose. */
const purposes = (head: string) => /POLICY = \{[^}]*"marketing"/.test(head);

/**
 * The page: the website's own head, the published head and then the page's own description, as SvelteKit writes them,
 * with the banner the site shows.
 */
const page = (head: string, body = '', after = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title><style>${CONSENT_CSS}${purposes(head) ? CONSENT_PURPOSES_CSS : ''}</style><script>window.order = [];</script>\n${head}\n<meta name="description" content="Riverside"></head><body><a class="so-skip-link" href="#main">Skip</a>${body}\n${plain(purposes(head) ? CONSENT_PURPOSES_BANNER : CONSENT_BANNER)}\n${after}<header><a href="/">Home</a></header><main id="main"><h1>Riverside</h1><p>Content</p></main><footer>Footer</footer>\n${plain(CONSENT_SETTINGS)}</body></html>`;

describe.skipIf(!browserInstalled)('the consent banner on the published website', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  let state: ProjectState;
  let requests: string[];
  let errors: string[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    state = site();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const open = async (
    options: {
      javaScriptEnabled?: boolean;
      init?: string;
      head?: string;
      body?: string;
      /** Markup right after the banner. */
      after?: string;
      routes?: (context: BrowserContext) => Promise<unknown>;
      at?: string;
    } = {}
  ) => {
    const at = options.at ?? SITE;
    context = await browser.newContext({ viewport: { width: 800, height: 600 }, javaScriptEnabled: options.javaScriptEnabled ?? true });
    context.setDefaultTimeout(5_000);
    if (options.init) await context.addInitScript(options.init);
    await options.routes?.(context);
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(`${at}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: page(options.head ?? publishedHead(state), options.body, options.after)
      })
    );
    await context.route(`${TRACKER}/**`, async (route) => {
      const url = route.request().url();
      requests.push(url);
      if (url.endsWith('/slow.css')) await new Promise((done) => setTimeout(done, 300));
      if (url.endsWith('.css'))
        return route.fulfill({
          contentType: 'text/css',
          body: url.endsWith('/brand.css')
            ? 'h1, main, footer { color: rgb(255, 0, 0) }'
            : url.endsWith('/swap.css')
              ? 'main { color: rgb(255, 0, 0); text-transform: uppercase }'
              : url.endsWith('/slow.css')
                ? ':root { --brand: ready }'
                : ''
        });
      if (url.endsWith('.woff2'))
        return route.fulfill({ contentType: 'font/woff2', headers: { 'access-control-allow-origin': '*' }, body: '' });
      // A deferred initialiser arrives at once; everything else is slow, so a script after it that needs it would run
      // first if it were not waited for.
      if (url.endsWith('/init.js'))
        return route.fulfill({
          contentType: 'text/javascript',
          body: `window.order.push(window.lib ? 'init after lib' : 'init too early');`
        });
      await new Promise((done) => setTimeout(done, 300));
      await route.fulfill({
        contentType: 'text/javascript',
        body: url.endsWith('/lib.js')
          ? `window.lib = true; window.order.push('lib');`
          : `window.slow = () => {}; window.order.push('slow');`
      });
    });
    await context.route(
      'https://www.googletagmanager.com/**',
      (route) => (requests.push(route.request().url()), route.fulfill({ contentType: 'text/javascript', body: GTAG }))
    );
    await context.route(
      'https://cdn.usefathom.com/**',
      (route) => (
        requests.push(route.request().url()),
        route.fulfill({ contentType: 'text/javascript', body: `window.order.push('fathom');` })
      )
    );
    await tab.goto(`${at}/`, { waitUntil: 'load' });
  };
  // expect.poll calls with arguments of its own: these read the tab given, or the first.
  const uiIn = (on: Page) => on.evaluate<string | null>(`document.documentElement.getAttribute('data-so-consent-ui')`);
  const orderIn = (on: Page) => on.evaluate<string[]>('window.order');
  const ui = () => uiIn(tab);
  const order = () => orderIn(tab);
  const focused = () =>
    tab.evaluate<string | undefined>(
      `document.activeElement?.id || document.activeElement?.getAttribute('data-so-consent') || document.activeElement?.tagName`
    );
  const settle = () => tab.waitForTimeout(400);

  beforeEach(() => {
    requests = [];
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('asks before anything reaches a tracker, with Accept and Reject alike', async () => {
    await open();
    await settle();
    expect(requests).toEqual([]);
    expect(await order()).toEqual([]);
    expect(await ui()).toBe('choose');
    const region = tab.getByRole('region', { name: 'Privacy choices' });
    expect(await region.isVisible()).toBe(true);
    expect(await tab.getByRole('button', { name: 'Privacy settings' }).isVisible()).toBe(false);
    const accept = await tab.getByRole('button', { name: 'Accept' }).boundingBox();
    const reject = await tab.getByRole('button', { name: 'Reject' }).boundingBox();
    expect([accept?.width, accept?.height]).toEqual([reject?.width, reject?.height]);
    // The skip link stays the first thing a keyboard reaches; the banner's controls come next.
    await tab.keyboard.press('Tab');
    expect(await tab.evaluate<string | undefined>('document.activeElement?.className')).toBe('so-skip-link');
    await tab.keyboard.press('Tab');
    expect(await focused()).toBe('accept');
  });

  it('loads what waits once accepted, each script after the one before it, and remembers the choice', async () => {
    await open();
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    expect((await order()).filter((o) => o !== 'fathom')).toEqual(['slow', 'inline after slow']);
    expect(requests.sort()).toEqual(['https://cdn.usefathom.com/script.js', `${TRACKER}/slow.js`]);
    expect(await ui()).toBe('saved');
    expect(await tab.getByRole('region', { name: 'Privacy choices' }).isVisible()).toBe(false);
    expect(await tab.getByRole('button', { name: 'Privacy settings' }).isVisible()).toBe(true);
    expect(await focused()).toBe('main');
    // The next page asks nothing and loads them at once.
    requests = [];
    await tab.reload({ waitUntil: 'load' });
    expect(await ui()).toBe('saved');
    await expect.poll(order).toContain('inline after slow');
    expect(requests).toHaveLength(2);
  });

  it('loads nothing once rejected, and stops what loaded when consent is withdrawn', async () => {
    await open();
    await tab.getByRole('button', { name: 'Reject' }).click();
    await settle();
    expect(requests).toEqual([]);
    expect(await ui()).toBe('saved');
    // The next page remembers the answer.
    await tab.reload({ waitUntil: 'load' });
    await settle();
    expect([await ui(), await order(), requests]).toEqual(['saved', [], []]);
    // Opened again from its button, the banner takes focus; a choice made there gives it back.
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    expect(await ui()).toBe('choose');
    expect(await focused()).toBe('so-consent-title');
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    expect(await focused()).toBe('settings');
    // Withdrawn, the page reloads without them, and the next pages load none.
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    requests = [];
    await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Reject' }).click()]);
    await settle();
    expect(await order()).toEqual([]);
    expect(requests).toEqual([]);
    expect(await ui()).toBe('saved');
    // Back on the button it was withdrawn from.
    await expect.poll(focused).toBe('settings');
  });

  it('shows the choice in force when opened again, and closes on Close or Escape without changing it', async () => {
    await open();
    // Asked for the first time, neither answer is pressed, and there is nothing to close.
    expect(await tab.getByRole('button', { name: 'Accept' }).getAttribute('aria-pressed')).toBeNull();
    expect(await tab.getByRole('button', { name: 'Reject' }).getAttribute('aria-pressed')).toBeNull();
    expect(await tab.getByRole('button', { name: 'Close' }).isVisible()).toBe(false);
    // Nor does Escape put it away: there is no answer yet to keep.
    await tab.getByRole('button', { name: 'Accept' }).focus();
    await tab.keyboard.press('Escape');
    expect(await ui()).toBe('choose');
    await tab.getByRole('button', { name: 'Reject' }).click();
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    expect(await tab.getByRole('button', { name: 'Reject', pressed: true }).isVisible()).toBe(true);
    expect(await tab.getByRole('button', { name: 'Accept', pressed: false }).isVisible()).toBe(true);
    // Seen as well as announced.
    const underline = (name: string) =>
      tab
        .getByRole('button', { name })
        .evaluate(
          (b) =>
            (globalThis as unknown as { getComputedStyle(e: unknown): { textDecorationLine: string } }).getComputedStyle(b)
              .textDecorationLine
        );
    expect([await underline('Reject'), await underline('Accept')]).toEqual(['underline', 'none']);
    // Escape from elsewhere on the page belongs to whatever has focus there.
    await tab
      .locator('main h1')
      .evaluate((h: { setAttribute(name: string, value: string): void; focus(): void }) => (h.setAttribute('tabindex', '-1'), h.focus()));
    await tab.keyboard.press('Escape');
    expect(await ui()).toBe('choose');
    // Close puts the button back, with the choice as it was.
    await tab.getByRole('button', { name: 'Close' }).click();
    expect(await ui()).toBe('saved');
    expect(await focused()).toBe('settings');
    await settle();
    expect([await order(), requests]).toEqual([[], []]);
    // So does Escape, from inside the banner.
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await tab.keyboard.press('Escape');
    expect(await ui()).toBe('saved');
    expect(await focused()).toBe('settings');
    await tab.reload({ waitUntil: 'load' });
    await settle();
    expect([await ui(), await order(), requests]).toEqual(['saved', [], []]);
    // Accepted, the banner opened again says so.
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    expect(await tab.getByRole('button', { name: 'Accept', pressed: true }).isVisible()).toBe(true);
    expect(await tab.getByRole('button', { name: 'Reject', pressed: false }).isVisible()).toBe(true);
    await tab.keyboard.press('Escape');
    expect(await ui()).toBe('saved');
  });

  it('expires the cookies Google Analytics sets when consent is withdrawn, and keeps the site’s own', async () => {
    await open({ head: publishedHead(withAnalytics(state)) });
    await tab.goto(`${SITE}/blog/post`, { waitUntil: 'load' });
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    // As Google's tag sets them: on the site's domain and on the host, at the root and on the page's own path.
    await context.addCookies([
      { name: '_ga', value: 'GA1.1.1', domain: '.consent.test', path: '/' },
      { name: '_ga_ABC123', value: 'GS1.1', domain: '.consent.test', path: '/' },
      { name: '_gid', value: 'GA1.1.2', domain: 'consent.test', path: '/' },
      { name: '_gat', value: '1', domain: 'consent.test', path: '/blog/post' },
      { name: '_gat_gtag_UA_1', value: '1', domain: 'consent.test', path: '/blog' },
      { name: '_gat_checkout', value: 'cart42', domain: 'consent.test', path: '/' },
      { name: 'session', value: 'keep', domain: 'consent.test', path: '/' }
    ]);
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Reject' }).click()]);
    expect((await context.cookies()).map((c) => c.name).sort()).toEqual(['_gat_checkout', 'session']);
  });

  it('stops the site’s PostHog and forgets the ID it kept, in PostHog’s cookies and its own storage, keeps the rest, and starts it again on a yes (#3611)', async () => {
    const PH = 'phc_AbCdEf0123456789';
    const withPosthog = applyOperations(state, [{ type: 'site.update', integrations: { posthog: { apiKey: PH } } } as EditOperation]).state;
    await open({ head: publishedHead(withPosthog) });
    // PostHog's own code never arrives here: a stand-in that says what it was told, and whether the ID was still kept then.
    await context.route('https://us-assets.i.posthog.com/**', (route) => route.abort());
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    const ID = `ph_${PH}_posthog`;
    const OTHER = 'ph_phc_OtherProject0123_posthog';
    await context.addCookies([
      { name: ID, value: '%7B%22distinct_id%22%3A%221%22%7D', domain: '.consent.test', path: '/' },
      { name: OTHER, value: 'other', domain: 'consent.test', path: '/' },
      { name: 'session', value: 'keep', domain: 'consent.test', path: '/' }
    ]);
    await tab.evaluate(
      ([id, other, ph]) => {
        localStorage.setItem(id, '{"distinct_id":"1"}');
        localStorage.setItem(other, 'other');
        localStorage.setItem('cart', 'keep');
        sessionStorage.setItem(`ph_${ph}_window_id`, 'w1');
        sessionStorage.setItem('step', 'keep');
        const told: string[] = [];
        (globalThis as unknown as { posthog: unknown }).posthog = {
          opt_out_capturing: () => (
            told.push(`opt out, ID ${localStorage.getItem(id) ? 'kept' : 'gone'}`),
            localStorage.setItem(`__ph_opt_in_out_${ph}`, '0')
          ),
          set_config: (c: unknown) => told.push(`${JSON.stringify(c)}, ID ${localStorage.getItem(id) ? 'kept' : 'gone'}`)
        };
        (globalThis as unknown as { addEventListener(type: string, listener: () => void): void }).addEventListener('pagehide', () =>
          sessionStorage.setItem('told', JSON.stringify(told))
        );
      },
      [ID, OTHER, PH]
    );
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Reject' }).click()]);
    // Its cookies are named by pattern (Integration.cookies), so another PostHog project's on the host goes too; its
    // storage is cleared by its own project key alone.
    expect((await context.cookies()).map((c) => c.name).sort()).toEqual(['session']);
    const [local, session, told] = await tab.evaluate(() => [
      Object.keys(localStorage)
        .filter((k) => !k.startsWith('so-consent'))
        .sort(),
      Object.keys(sessionStorage).sort(),
      JSON.parse(sessionStorage.getItem('told') ?? '[]')
    ]);
    // Told to stop, it stays stopped while the page goes: PostHog captures whenever that is absent.
    expect(local).toEqual([`__ph_opt_in_out_${PH}`, 'cart', OTHER]);
    expect(session).toEqual(['step', 'told']);
    expect(told).toEqual(['opt out, ID kept', '{"disable_persistence":true}, ID kept']);
    // A yes again starts it free of that.
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    expect(
      await tab.evaluate(() =>
        Object.keys(localStorage)
          .filter((k) => !k.startsWith('so-consent'))
          .sort()
      )
    ).toEqual(['cart', OTHER]);
    expect((await context.cookies()).map((c) => c.name).sort()).toEqual(['session']);
  });

  it('expires them too in another tab that a withdrawal reloads, on its own path', async () => {
    await open({ head: publishedHead(withAnalytics(state)) });
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    const other = await context.newPage();
    other.on('pageerror', (e) => errors.push(e.message));
    await other.goto(`${SITE}/studio/`, { waitUntil: 'load' });
    await expect.poll(() => orderIn(other)).toContain('inline after slow');
    // Only the tab on /studio/ can see this one.
    await context.addCookies([{ name: '_ga_STUDIO', value: 'GS1.1', domain: 'consent.test', path: '/studio' }]);
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await Promise.all([tab.waitForEvent('load'), other.waitForEvent('load'), tab.getByRole('button', { name: 'Reject' }).click()]);
    expect(await context.cookies()).toEqual([]);
  });

  it('loads Microsoft Clarity only once accepted, tells it yes, and tells it no before a withdrawal reloads the page (#3610)', async () => {
    const clarity = applyOperations(createStarterState('blank', 'Riverside Studio', false), [
      { type: 'site.update', privacyConsent: true, integrations: { clarity: { projectId: 'abcde12345' } } }
    ]).state;
    const calls = () => tab.evaluate<unknown[][]>(`JSON.parse(localStorage.getItem('clarity-calls') || '[]')`);
    // Clarity's tag as far as the page sees it: it takes over the queue, keeps each call where a reload leaves it, and
    // sets its cookies once analytics storage is granted.
    const fake = `(() => {
      const log = (args) => localStorage.setItem('clarity-calls', JSON.stringify([...JSON.parse(localStorage.getItem('clarity-calls') || '[]'), args]));
      const queued = (window.clarity && window.clarity.q) || [];
      window.clarity = function () {
        const args = [...arguments];
        log(args);
        if (args[0] === 'consentv2' && args[1].analytics_Storage === 'granted') document.cookie = '_clck=abc; path=/', document.cookie = '_clsk=def; path=/';
      };
      for (const args of queued) window.clarity(...args);
      window.order.push('clarity');
    })();`;
    // Clarity's hosts are answered from the first page on, so nothing could reach Microsoft before the choice.
    await open({
      head: publishedHead(clarity),
      routes: (c) =>
        c.route(
          /^https:\/\/[^/]*clarity\.ms\//,
          (route) => (requests.push(route.request().url()), route.fulfill({ contentType: 'text/javascript', body: fake }))
        )
    });
    await tab.goto(`${SITE}/blog/post`, { waitUntil: 'load' });
    await settle();
    expect(requests).toEqual([]);
    expect(await calls()).toEqual([]);
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('clarity');
    expect(requests).toEqual(['https://www.clarity.ms/tag/abcde12345']);
    await expect.poll(calls).toEqual([['consentv2', { ad_Storage: 'denied', analytics_Storage: 'granted' }]]);
    expect((await context.cookies()).map((c) => c.name).sort()).toEqual(['_clck', '_clsk']);
    // As Clarity may set them too: on the site's domain, and along the page's path; the site's own cookie stays.
    await context.addCookies([
      { name: '_clck', value: 'up', domain: '.consent.test', path: '/' },
      { name: '_clsk', value: 'along', domain: 'consent.test', path: '/blog' },
      { name: 'session', value: 'keep', domain: 'consent.test', path: '/' }
    ]);
    // Withdrawn: Clarity hears no before the page reloads, its cookies go, and the reloaded page loads it no more.
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    requests = [];
    await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Reject' }).click()]);
    await settle();
    expect(await calls()).toEqual([
      ['consentv2', { ad_Storage: 'denied', analytics_Storage: 'granted' }],
      ['consentv2', { ad_Storage: 'denied', analytics_Storage: 'denied' }]
    ]);
    expect((await context.cookies()).map((c) => c.name)).toEqual(['session']);
    expect(requests).toEqual([]);
    expect(await order()).toEqual([]);
  });

  it('leaves Google Analytics’ cookies alone on a site without it, as another app set them, in every tab', async () => {
    await open();
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    const other = await context.newPage();
    other.on('pageerror', (e) => errors.push(e.message));
    await other.goto(`${SITE}/studio/`, { waitUntil: 'load' });
    await expect.poll(() => orderIn(other)).toContain('inline after slow');
    // The last only the tab on /studio/, which hears of the withdrawal from storage, can see.
    await context.addCookies([
      { name: '_ga', value: 'GA1.1.1', domain: '.consent.test', path: '/' },
      { name: '_gid', value: 'GA1.1.2', domain: 'consent.test', path: '/' },
      { name: '_ga_STUDIO', value: 'GS1.1', domain: 'consent.test', path: '/studio' }
    ]);
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await Promise.all([tab.waitForEvent('load'), other.waitForEvent('load'), tab.getByRole('button', { name: 'Reject' }).click()]);
    expect((await context.cookies()).map((c) => c.name).sort()).toEqual(['_ga', '_ga_STUDIO', '_gid']);
  });

  it('leaves cookies alone on a first no, as nothing was accepted to take back', async () => {
    await open({ head: publishedHead(withAnalytics(state)) });
    await context.addCookies([{ name: '_ga', value: 'GA1.1.1', domain: '.consent.test', path: '/' }]);
    await tab.getByRole('button', { name: 'Reject' }).click();
    await settle();
    expect((await context.cookies()).map((c) => c.name)).toEqual(['_ga']);
  });

  it('runs deferred scripts after the page’s blocking ones, in their order, as the page itself would', async () => {
    const deferred = applyOperations(state, [
      { type: 'site.update', headCode: `<script defer src="${TRACKER}/lib.js"></script>\n<script defer src="${TRACKER}/init.js"></script>` }
    ]).state;
    await open({ head: publishedHead(deferred) });
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('init after lib');
    expect((await order()).filter((o) => o !== 'fathom')).toEqual(['lib', 'init after lib']);
  });

  it('never holds the rest up for a script the browser ignores, and runs an inline module after the scripts before it', async () => {
    const odd = applyOperations(state, [
      {
        type: 'site.update',
        headCode: `<script type=" " src="${TRACKER}/ignored.js"></script>\n<script src="${TRACKER}/slow.js" onload="event.stopImmediatePropagation()"></script>\n<script type="module">window.order.push(window.slow ? 'module after slow' : 'module too early');</script>\n<link rel="modulepreload" href="${TRACKER}/m.js">`
      }
    ]).state;
    await open({ head: publishedHead(odd) });
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('module after slow');
    expect((await order()).filter((o) => o !== 'fathom')).toEqual(['slow', 'module after slow']);
    // Nothing after the slow script, whose own handler stops its load event, was held up for good.
    await expect.poll(() => requests.some((r) => r.endsWith('/m.js'))).toBe(true);
  });

  it('asks before a stylesheet or font from elsewhere loads, and puts the stylesheet where it stood', async () => {
    const styled = applyOperations(state, [
      {
        type: 'site.update',
        integrations: { fathom: null },
        headCode: `<link rel="stylesheet" href="${TRACKER}/brand.css">\n<style>h1 { color: rgb(0, 128, 0) }</style>\n<link rel="preload" as="style" href="${TRACKER}/swap.css" onload="this.onload=null;this.rel='stylesheet'">\n<link rel="preload" as="font" href="${TRACKER}/f.woff2" crossorigin>`
      }
    ]).state;
    // The site's own stylesheet comes after the head code, as the website's build writes it.
    await open({ head: `${publishedHead(styled)}\n<style>main { color: rgb(0, 0, 255) }</style>` });
    await settle();
    expect(requests).toEqual([]);
    expect(await ui()).toBe('choose');
    const styles = () =>
      tab.evaluate<string[]>(
        `['h1', 'main'].map((s) => getComputedStyle(document.querySelector(s)).color).concat(getComputedStyle(document.querySelector('footer')).color)`
      );
    await tab.getByRole('button', { name: 'Accept' }).click();
    // The later head-code style and the site's own still win over the stylesheet; what only it sets applies.
    await expect.poll(styles).toEqual(['rgb(0, 128, 0)', 'rgb(0, 0, 255)', 'rgb(255, 0, 0)']);
    await expect.poll(() => [...new Set(requests)].sort()).toEqual([`${TRACKER}/brand.css`, `${TRACKER}/f.woff2`, `${TRACKER}/swap.css`]);
    await expect.poll(() => tab.evaluate<number>(`document.querySelectorAll('link[rel="stylesheet"]').length`)).toBe(2);
    // The swapped one applied, still under the site's own.
    await expect.poll(() => tab.evaluate<string>(`getComputedStyle(document.querySelector('main')).textTransform`)).toBe('uppercase');
    expect(await styles()).toEqual(['rgb(0, 128, 0)', 'rgb(0, 0, 255)', 'rgb(255, 0, 0)']);
  });

  it('runs a script only once the stylesheets above it have loaded, and keeps a held style’s rules', async () => {
    const read = `window.order.push(getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() || 'too early');`;
    const styled = applyOperations(state, [
      {
        type: 'site.update',
        integrations: { fathom: null },
        headCode: `<link rel="STYLESHEET" href="${TRACKER}/slow.css">\n<link rel="stylesheet" type="text/plain" href="${TRACKER}/plain.css">\n<link rel="stylesheet" href="${TRACKER}/off.css" disabled>\n<link rel="stylesheet" href="${TRACKER}/print.css" media="print">\n<script>${read}</script>\n<style onload="this.onload=null">footer { color: rgb(0, 128, 0) }</style>`
      }
    ]).state;
    await open({ head: publishedHead(styled) });
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toEqual(['ready']);
    await expect.poll(() => tab.evaluate<string>(`getComputedStyle(document.querySelector('footer')).color`)).toBe('rgb(0, 128, 0)');
  });

  it('tells Google the consent state: all denied by default, analytics alone granted once accepted, and denied again before a withdrawal reloads', async () => {
    // The page's own code may take gtag() over: the withdrawal reaches Google's queue all the same.
    const google = applyOperations(state, [
      {
        type: 'site.update',
        integrations: { fathom: null, googleAnalytics: { measurementId: 'G-AB12CD34EF' } },
        headCode: `<script>window.gtag = () => {};</script>`
      }
    ]).state;
    await open({ head: publishedHead(google) });
    const commands = (on: Page) => on.evaluate<unknown[][]>(`JSON.parse(sessionStorage.getItem('gtag') || '[]')`);
    await settle();
    expect([requests, await commands(tab)]).toEqual([[], []]);
    const denied = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' };
    // All of it queued before gtag.js reads the queue.
    const accepted = [
      ['consent', 'default', denied],
      ['consent', 'update', { analytics_storage: 'granted' }],
      ['js', 'date'],
      ['config', 'G-AB12CD34EF'],
      ['gtag.js loaded']
    ];
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(() => commands(tab)).toEqual(accepted);
    expect(requests).toEqual(['https://www.googletagmanager.com/gtag/js?id=G-AB12CD34EF']);
    // Another tab of the site loads it as the choice holds, and hears of the withdrawal before it reloads too.
    const other = await context.newPage();
    other.on('pageerror', (e) => errors.push(e.message));
    await other.goto(`${SITE}/`, { waitUntil: 'load' });
    await expect.poll(() => commands(other)).toEqual(accepted);
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    requests = [];
    await Promise.all([tab.waitForEvent('load'), other.waitForEvent('load'), tab.getByRole('button', { name: 'Reject' }).click()]);
    await settle();
    for (const on of [tab, other]) expect(await commands(on)).toEqual([...accepted, ['consent', 'update', denied]]);
    expect(requests).toEqual([]);
    // A yes cleared in another tab no longer holds either: Google hears so before the page reloads to ask again.
    await other.close();
    await tab.evaluate(`sessionStorage.clear()`);
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(() => commands(tab)).toEqual(accepted);
    const clearing = await context.newPage();
    clearing.on('pageerror', (e) => errors.push(e.message));
    await clearing.goto(`${SITE}/`, { waitUntil: 'load' });
    requests = [];
    await Promise.all([tab.waitForEvent('load'), clearing.evaluate('localStorage.clear()')]);
    await settle();
    expect([await ui(), await commands(tab), requests]).toEqual(['choose', [...accepted, ['consent', 'update', denied]], []]);
  });

  it('grants Google Ads the advertising signals a conversion needs beside Google Analytics’, on one gtag.js, and takes them back with its cookies (#3623)', async () => {
    const ads = applyOperations(state, [
      {
        type: 'site.update',
        integrations: {
          fathom: null,
          googleAnalytics: { measurementId: 'G-AB12CD34EF' },
          googleAds: { conversionId: 'AW-123456789', label: 'AbC-D_efG123' }
        }
      }
    ]).state;
    await open({ head: publishedHead(ads) });
    const commands = () => tab.evaluate<unknown[][]>(`JSON.parse(sessionStorage.getItem('gtag') || '[]')`);
    await settle();
    // Before the visitor's yes, Google has nothing: no request, not even a queue.
    expect([requests, await commands(), await tab.evaluate('typeof window.dataLayer + typeof window.gtag')]).toEqual([
      [],
      [],
      'undefinedundefined'
    ]);
    const denied = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' };
    // Personalised ads stay denied: nothing on the site is for them.
    const accepted = [
      ['consent', 'default', denied],
      ['consent', 'update', { ad_storage: 'granted', ad_user_data: 'granted', analytics_storage: 'granted' }],
      ['js', 'date'],
      ['config', 'G-AB12CD34EF'],
      ['config', 'AW-123456789'],
      ['gtag.js loaded']
    ];
    await tab.getByRole('button', { name: 'Accept all' }).click();
    await expect.poll(commands).toEqual(accepted);
    // Beside the head code's own script, which waited with it.
    expect(requests.filter((r) => r.startsWith('https://www.googletagmanager.com/'))).toEqual([
      'https://www.googletagmanager.com/gtag/js?id=G-AB12CD34EF'
    ]);
    // As its conversion linker sets them: on the site's domain and on the host.
    await context.addCookies([
      { name: '_gcl_au', value: '1.1.1', domain: '.consent.test', path: '/' },
      { name: '_gcl_aw', value: 'GCL.1.x', domain: 'consent.test', path: '/' },
      { name: '_ga', value: 'GA1.1.1', domain: '.consent.test', path: '/' },
      { name: 'session', value: 'keep', domain: 'consent.test', path: '/' }
    ]);
    await tab.evaluate(`localStorage.setItem('_gcl_ls', 'click'), localStorage.setItem('mine', 'keep')`);
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    requests = [];
    await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Reject all' }).click()]);
    await settle();
    // Each purpose's signals, told no apart.
    const { analytics_storage, ...advertising } = denied;
    expect(await commands()).toEqual([...accepted, ['consent', 'update', { analytics_storage }], ['consent', 'update', advertising]]);
    expect(requests.filter((r) => r.startsWith('https://www.googletagmanager.com/'))).toEqual([]);
    expect((await context.cookies()).map((c) => c.name)).toEqual(['session']);
    expect(await tab.evaluate(`[localStorage.getItem('_gcl_ls'), localStorage.getItem('mine')]`)).toEqual([null, 'keep']);
  });

  it('gives Google nothing on a first no, not even a queue', async () => {
    await open({
      head: publishedHead(
        applyOperations(state, [
          { type: 'site.update', integrations: { fathom: null, googleAnalytics: { measurementId: 'G-AB12CD34EF' } } }
        ]).state
      )
    });
    await tab.getByRole('button', { name: 'Reject' }).click();
    await settle();
    expect([await ui(), await tab.evaluate<string>('typeof window.dataLayer'), requests]).toEqual(['saved', 'undefined', []]);
  });

  it('follows a choice made in another tab, and asks again when it is cleared there', async () => {
    await open({ head: publishedHead(withAnalytics(state)) });
    const other = await context.newPage();
    other.on('pageerror', (e) => errors.push(e.message));
    await other.goto(`${SITE}/`, { waitUntil: 'load' });
    await other.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(ui).toBe('saved');
    await expect.poll(order).toContain('inline after slow');
    await context.addCookies([{ name: '_ga', value: 'GA1.1.1', domain: '.consent.test', path: '/' }]);
    await Promise.all([tab.waitForEvent('load'), other.evaluate('localStorage.clear()')]);
    await settle();
    expect([await ui(), await order()]).toEqual(['choose', []]);
    // Asked again is not a no: nothing was taken back.
    expect((await context.cookies()).map((c) => c.name)).toEqual(['_ga']);
  });

  it('forgets what a service kept in another tab’s storage when consent is withdrawn before anything started there (#6518)', async () => {
    const withBetterloop = applyOperations(state, [
      { type: 'site.update', integrations: { betterloop: { writeKey: 'bl_0123456789abcdefghijklmn' } } } as EditOperation
    ]).state;
    const head = publishedHead(withBetterloop);
    await open({ head });
    // Betterloop's own script never arrives here; what it keeps is set by hand below.
    await context.route('https://betterloopai.com/**', (route) => route.abort());
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    // Another tab whose page is still being read, held on a script in its body: its consent script has run, with the
    // yes, but nothing waiting for it has started, so there is nothing of Betterloop's there to tell no.
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    await context.route('https://held.test/**', async (route) => {
      await held;
      await route.fulfill({ contentType: 'text/javascript', body: '' });
    });
    await context.route(`${SITE}/held/`, (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: page(head, '<script src="https://held.test/body.js"></script>') })
    );
    const other = await context.newPage();
    other.on('pageerror', (e) => errors.push(e.message));
    const loaded = other.goto(`${SITE}/held/`, { waitUntil: 'load' });
    await expect.poll(() => other.evaluate<string>('document.readyState').catch(() => null)).toBe('loading');
    // The session ID Betterloop's script kept in that tab on an earlier page, beside the visitor's own, and another
    // app's value of the same name in the host's lasting storage, which is not Betterloop's.
    await other.evaluate(`sessionStorage.setItem('_fp_sid', 'a1b2c3d4e5f60718');
      sessionStorage.setItem('step', 'keep');
      localStorage.setItem('_fp_sid', 'another app');`);
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Reject' }).click()]);
    await expect.poll(() => other.evaluate<string[]>('Object.keys(sessionStorage).sort()')).toEqual(['step']);
    expect(await other.evaluate<string | null>("localStorage.getItem('_fp_sid')")).toBe('another app');
    expect(await other.evaluate<string>('document.readyState')).toBe('loading');
    release();
    await loaded;
  });

  it('stops trackers in every tab when consent is withdrawn in one', async () => {
    await open();
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    const other = await context.newPage();
    other.on('pageerror', (e) => errors.push(e.message));
    await other.goto(`${SITE}/`, { waitUntil: 'load' });
    await expect.poll(() => orderIn(other)).toContain('inline after slow');
    await other.getByRole('button', { name: 'Privacy settings' }).click();
    await Promise.all([tab.waitForEvent('load'), other.waitForEvent('load'), other.getByRole('button', { name: 'Reject' }).click()]);
    await settle();
    expect([await ui(), await order(), await uiIn(other), await orderIn(other)]).toEqual(['saved', [], 'saved', []]);
  });

  it('never takes an earlier yes back after a withdrawal the browser would not store', async () => {
    const record = JSON.stringify({ analytics: true, policy: consentPolicies(state), expires: Date.now() + 864e5 });
    // The yes is stored; from then on the browser reads storage but changes nothing in it.
    await open({
      init: `localStorage.setItem(${JSON.stringify(consentStorageKey(state))}, ${JSON.stringify(record)}); Storage.prototype.setItem = Storage.prototype.removeItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };`
    });
    await expect.poll(order).toContain('inline after slow');
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    requests = [];
    await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Reject' }).click()]);
    await settle();
    expect([await ui(), await order(), requests]).toEqual(['saved', [], []]);
    // Reloaded again, or any page of the site opened, the visitor's no holds.
    await tab.reload({ waitUntil: 'load' });
    await settle();
    expect([await order(), requests]).toEqual([[], []]);
    const other = await context.newPage();
    other.on('pageerror', (e) => errors.push(e.message));
    await other.goto(`${SITE}/`, { waitUntil: 'load' });
    await other.waitForTimeout(400);
    expect([await uiIn(other), await orderIn(other), requests]).toEqual(['saved', [], []]);
  });

  it('takes a no given again in another tab over a yes the browser would not store, though it reads as the earlier one', async () => {
    // Local storage neither writes nor removes for this tab once its session says so.
    const init = `for (const name of ['setItem', 'removeItem']) { const own = Storage.prototype[name]; Storage.prototype[name] = function (...a) { if (this === localStorage && sessionStorage.getItem('full')) throw new DOMException('Full', 'QuotaExceededError'); return own.apply(this, a); }; }`;
    await open({ init });
    await tab.getByRole('button', { name: 'Reject' }).click();
    await tab.evaluate(`sessionStorage.setItem('full', '1')`);
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    // Rejected again in another tab, which the browser stores.
    const second = await context.newPage();
    second.on('pageerror', (e) => errors.push(e.message));
    await second.goto(`${SITE}/`, { waitUntil: 'load' });
    await second.getByRole('button', { name: 'Privacy settings' }).click();
    await Promise.all([tab.waitForEvent('load'), second.getByRole('button', { name: 'Reject' }).click()]);
    await settle();
    expect([await order(), await ui()]).toEqual([[], 'saved']);
  });

  it('keeps a yes the browser will not store over the earlier no it still holds', async () => {
    const record = JSON.stringify({ analytics: false, policy: consentPolicies(state), expires: Date.now() + 864e5 });
    // The no is stored; from then on the browser reads storage but changes nothing in it.
    await open({
      init: `localStorage.setItem(${JSON.stringify(consentStorageKey(state))}, ${JSON.stringify(record)}); Storage.prototype.setItem = Storage.prototype.removeItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };`
    });
    expect(await ui()).toBe('saved');
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    // Shown again, the page reads the same old no, which is no new answer.
    await tab.evaluate('window.stayed = true');
    await tab.evaluate(`dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`);
    await settle();
    expect([await tab.evaluate('window.stayed'), await ui()]).toEqual([true, 'saved']);
  });

  it('keeps a Reject given just as the yes it takes back runs out, stops what loaded and expires its cookies', async () => {
    const analytics = withAnalytics(state);
    const key = JSON.stringify(consentStorageKey(analytics));
    await open({ head: publishedHead(analytics) });
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    await context.addCookies([{ name: '_ga', value: 'GA1.1.1', domain: '.consent.test', path: '/' }]);
    // The yes runs out while the banner is open again.
    await tab.evaluate(
      `{ const r = JSON.parse(localStorage.getItem(${key})); r.expires = Date.now() + 200; localStorage.setItem(${key}, JSON.stringify(r)); }`
    );
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await tab.waitForTimeout(300);
    await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Reject' }).click()]);
    await settle();
    expect([await ui(), await order(), await tab.evaluate(`JSON.parse(localStorage.getItem(${key})).analytics`)]).toEqual([
      'saved',
      [],
      false
    ]);
    expect((await context.cookies()).map((c) => c.name)).not.toContain('_ga');
    await expect.poll(focused).toBe('settings');
  });

  it('asks again when what waits has changed since the choice, or the choice has run out', async () => {
    const key = consentStorageKey(state);
    for (const record of [
      { analytics: true, policy: { analytics: 'another' }, expires: Date.now() + 864e5 },
      { analytics: true, policy: consentPolicies(state), expires: Date.now() - 1 },
      // A record of another shape (an earlier build's) is no answer.
      { choice: 'accept', policy: consentPolicies(state).analytics, expires: Date.now() + 864e5 }
    ]) {
      await open({ init: `localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(JSON.stringify(record))})` });
      await settle();
      expect(await ui()).toBe('choose');
      expect(requests).toEqual([]);
      await context.close();
    }
  });

  it('loads a tracking snippet’s fallback without JavaScript only from the body, keeping the head whole, and never while the site asks (#5208)', async () => {
    const snippet = `<script src="${TRACKER}/pixel.js"></script>\n<noscript><img height="1" width="1" style="display:none" src="${TRACKER}/tr?id=1&ev=PageView&noscript=1"/></noscript>\n<noscript><iframe src="${TRACKER}/ns.html?id=GTM-ABC" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`;
    const asked = applyOperations(state, [{ type: 'site.update', headCode: snippet }]).state;
    const free = applyOperations(asked, [{ type: 'site.update', privacyConsent: false }]).state;
    const fallbacks = () => requests.filter((r) => r.includes('/tr?') || r.includes('/ns.html'));
    const description = () => tab.locator('head > meta[name="description"]').count();
    // Not asked: a visitor without JavaScript loads the image and the frame from the body, and the head keeps the
    // page's own description after the head code.
    await open({ javaScriptEnabled: false, head: publishedHead(free), body: publishedHeadParts(free.site).body });
    await expect.poll(() => fallbacks().length).toBe(2);
    expect(await description()).toBe(1);
    expect(requests).not.toContain(`${TRACKER}/pixel.js`);
    await context.close();
    // In the head, the image would have ended it there, and the description would be the body's.
    requests = [];
    await open({ javaScriptEnabled: false, head: `${publishedHead(free)}\n${publishedHeadParts(free.site).body}` });
    expect(await description()).toBe(0);
    await context.close();
    // Asked: a visitor without JavaScript loads neither.
    requests = [];
    await open({ javaScriptEnabled: false, head: publishedHead(asked) });
    await settle();
    expect(requests).toEqual([]);
    expect(await description()).toBe(1);
    await context.close();
    // One who accepts runs the script, and never the fallbacks, which the page does not hold.
    requests = [];
    await open({ head: publishedHead(asked) });
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(() => requests).toContain(`${TRACKER}/pixel.js`);
    await settle();
    expect(fallbacks()).toEqual([]);
    expect(await tab.locator('head > noscript').count()).toBe(0);
  });

  it('works for the page it is on when the browser refuses storage, and shows nothing without JavaScript', async () => {
    await open({
      init: `Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Refused', 'SecurityError'); } });`
    });
    expect(await ui()).toBe('choose');
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(order).toContain('inline after slow');
    await context.close();
    // Nor cookies (a sandboxed frame): a Reject holds for the page.
    await open({
      init: `Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Refused', 'SecurityError'); } }); Object.defineProperty(Document.prototype, 'cookie', { get() { throw new DOMException('Refused', 'SecurityError'); }, set() { throw new DOMException('Refused', 'SecurityError'); } });`
    });
    await tab.getByRole('button', { name: 'Reject' }).click();
    await settle();
    expect([await ui(), await order()]).toEqual(['saved', []]);
    await context.close();
    requests = [];
    await open({ javaScriptEnabled: false });
    expect(await tab.getByRole('region', { name: 'Privacy choices' }).isVisible()).toBe(false);
    expect(await tab.getByRole('button', { name: 'Privacy settings' }).isVisible()).toBe(false);
    expect(requests).toEqual([]);
  });

  describe('on a site with an advertising service, which asks about Analytics and Marketing apart (#5766), and runs each one’s services by its own answer (#5774)', () => {
    let ads: ProjectState;
    let checked: ProjectState;
    beforeAll(() => {
      ads = withAds(state);
      checked = withFormCheck(ads);
    });
    const ATTRS = ['data-so-consent-analytics', 'data-so-consent-marketing'];
    /** What <html> says: the answer for Analytics and for Marketing. */
    const saysIn = (on: Page) =>
      on.evaluate<Array<string | null>>(`${JSON.stringify(ATTRS)}.map((a) => document.documentElement.getAttribute(a))`);
    const says = () => saysIn(tab);
    const boxesIn = (on: Page) =>
      Promise.all(['Analytics', 'Marketing'].map((name) => on.getByRole('checkbox', { name, exact: true }).isChecked()));
    const boxes = () => boxesIn(tab);
    const stored = (on: Page = tab) =>
      on.evaluate<Record<string, unknown> | null>(`JSON.parse(localStorage.getItem(${JSON.stringify(consentStorageKey(ads))}) || 'null')`);
    const commands = (on: Page = tab) => on.evaluate<unknown[][]>(`JSON.parse(sessionStorage.getItem('gtag') || '[]')`);
    /** Whether what waits for Analytics (the head code's last script), and for Marketing (Google Ads), runs in this page. */
    const runningIn = (on: Page) =>
      on.evaluate<boolean[]>(
        `[window.order.includes('inline after slow'), Array.from(window.dataLayer || []).some((c) => c[0] === 'config' && c[1] === 'AW-123456789')]`
      );
    const running = () => runningIn(tab);
    const GA = 'https://www.googletagmanager.com/gtag/js?id=G-ABC123';
    const ADS = 'https://www.googletagmanager.com/gtag/js?id=AW-123456789';
    const FATHOM = 'https://cdn.usefathom.com/script.js';
    const SLOW = `${TRACKER}/slow.js`;
    const noAds = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
    const denied = { ...noAds, analytics_storage: 'denied' };
    const answer = async (boxes: { Analytics?: boolean; Marketing?: boolean }) => {
      for (const [name, on] of Object.entries(boxes)) await tab.getByRole('checkbox', { name, exact: true }).setChecked(on);
      await tab.getByRole('button', { name: 'Save choices' }).click();
    };
    const reopen = () => tab.getByRole('button', { name: 'Privacy settings' }).click();
    /** A page that keeps the visitor (an unsent form, say) when a withdrawal reloads it. */
    const STAYS = `<script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>`;
    /** Gives answers in such a page, whose reload the visitor cancels: the banner stays open, as it was. */
    const answerAndStay = async (boxes: { Analytics?: boolean; Marketing?: boolean }) => {
      const stayed = tab.waitForEvent('dialog').then((dialog) => dialog.dismiss());
      if ((await ui()) === 'saved') await reopen();
      await answer(boxes);
      await stayed;
    };
    /** Puts this page in view again, as returning to its tab does. */
    const returnToTab = () => tab.evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
    /** The browser refuses every write to local storage. */
    const FULL = `{ const own = Storage.prototype.setItem; Storage.prototype.setItem = function (...a) { if (this === localStorage) throw new DOMException('Full', 'QuotaExceededError'); return own.apply(this, a); }; }`;
    const openAds = (options: Parameters<typeof open>[0] = {}) => open({ head: publishedHead(ads), ...options });
    const other = async (path = '/', at = SITE) => {
      const page = await context.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${at}${path}`, { waitUntil: 'load' });
      return page;
    };

    it('asks with a box for each, neither ticked, and Accept all, Reject all and Save choices alike', async () => {
      await openAds();
      await settle();
      expect([requests, await order(), await ui(), await says()]).toEqual([[], [], 'choose', [null, null]]);
      expect(await boxes()).toEqual([false, false]);
      // Each box says what it covers.
      for (const purpose of ['analytics', 'marketing'])
        expect(await tab.locator(`#so-consent-${purpose}`).getAttribute('aria-describedby')).toBe(`so-consent-${purpose}-info`);
      const sizes = await Promise.all(
        ['Accept all', 'Reject all', 'Save choices'].map((name) => tab.getByRole('button', { name }).boundingBox())
      );
      expect(new Set(sizes.map((b) => b?.height)).size).toBe(1);
      for (const name of ['Accept all', 'Reject all', 'Save choices'])
        expect(await tab.getByRole('button', { name }).getAttribute('aria-pressed')).toBeNull();
      // The skip link first, then the boxes, then the answers, all by keyboard.
      await tab.keyboard.press('Tab');
      await tab.keyboard.press('Tab');
      expect(await focused()).toBe('so-consent-analytics');
      await tab.keyboard.press('Space');
      await tab.keyboard.press('Tab');
      expect(await focused()).toBe('so-consent-marketing');
      await tab.keyboard.press('Tab');
      await tab.keyboard.press('Tab');
      await tab.keyboard.press('Tab');
      expect(await focused()).toBe('save');
      await tab.keyboard.press('Enter');
      expect([await ui(), await says()]).toEqual(['saved', ['accept', 'reject']]);
      expect(await focused()).toBe('main');
    });

    it('loads what waits for Analytics alone, remembers each answer, and shows them when opened again', async () => {
      await openAds();
      await answer({ Analytics: true });
      await expect.poll(running).toEqual([true, false]);
      await settle();
      expect([requests.sort(), await ui(), await says()]).toEqual([[FATHOM, SLOW, GA].sort(), 'saved', ['accept', 'reject']]);
      expect(await stored()).toEqual({ analytics: true, marketing: false, policy: consentPolicies(ads), expires: expect.any(Number) });
      // The next page remembers both answers.
      await tab.reload({ waitUntil: 'load' });
      await expect.poll(running).toEqual([true, false]);
      expect([await ui(), await says()]).toEqual(['saved', ['accept', 'reject']]);
      // Opened again, the boxes show them; a box ticked and the banner closed with Escape, or with Close, changes nothing.
      for (const leave of [() => tab.keyboard.press('Escape'), () => tab.getByRole('button', { name: 'Close' }).click()]) {
        await reopen();
        expect(await focused()).toBe('so-consent-title');
        expect(await boxes()).toEqual([true, false]);
        expect(await tab.getByRole('button', { name: 'Close' }).isVisible()).toBe(true);
        await tab.getByRole('checkbox', { name: 'Marketing', exact: true }).check();
        await leave();
        expect([await ui(), await says(), await focused()]).toEqual(['saved', ['accept', 'reject'], 'settings']);
      }
      await reopen();
      expect([await boxes(), await running()]).toEqual([
        [true, false],
        [true, false]
      ]);
    });

    it('runs each purpose’s services on its own yes, in either order or together, on one Google tag', async () => {
      const defaults = ['consent', 'default', denied];
      const granted = { Analytics: { analytics_storage: 'granted' }, Marketing: { ad_storage: 'granted', ad_user_data: 'granted' } };
      const id = { Analytics: 'G-ABC123', Marketing: 'AW-123456789' };
      const loader = { Analytics: GA, Marketing: ADS };
      for (const [first, second] of [
        ['Analytics', 'Marketing'],
        ['Marketing', 'Analytics']
      ] as const) {
        requests = [];
        await openAds();
        await answer({ [first]: true });
        const alone = [defaults, ['consent', 'update', granted[first]], ['js', 'date'], ['config', id[first]], ['gtag.js loaded']];
        await expect.poll(() => commands()).toEqual(alone);
        await settle();
        // gtag.js loads for the ID of the purpose accepted, and nothing else of the other's does.
        expect(await running()).toEqual([first === 'Analytics', first === 'Marketing']);
        expect(requests.sort()).toEqual((first === 'Analytics' ? [FATHOM, SLOW, GA] : [ADS]).sort());
        // The other accepted later joins the tag already there, with no reload and no second gtag.js.
        await tab.evaluate('window.stayed = true');
        await reopen();
        await answer({ [second]: true });
        await expect.poll(running).toEqual([true, true]);
        expect(await commands()).toEqual([
          ...alone,
          ['consent', 'update', { ...granted.Analytics, ...granted.Marketing }],
          ['config', id[second]]
        ]);
        await settle();
        expect(requests.sort()).toEqual([FATHOM, SLOW, loader[first]].sort());
        expect([await tab.evaluate('window.stayed'), await says(), await focused()]).toEqual([true, ['accept', 'accept'], 'settings']);
        await context.close();
      }
      // Both at once, as on the next page of a site a visitor accepted both on: every signal before either is configured.
      const both = [
        defaults,
        ['consent', 'update', { ...granted.Analytics, ...granted.Marketing }],
        ['js', 'date'],
        ['config', id.Analytics],
        ['config', id.Marketing],
        ['gtag.js loaded']
      ];
      requests = [];
      await openAds();
      await tab.getByRole('button', { name: 'Accept all' }).click();
      await expect.poll(() => commands()).toEqual(both);
      await tab.evaluate(`sessionStorage.removeItem('gtag')`);
      await tab.reload({ waitUntil: 'load' });
      await expect.poll(() => commands()).toEqual(both);
      expect(requests.filter((r) => r.includes('googletagmanager'))).toEqual([GA, GA]);
    });

    it('takes back one purpose alone: its services stop and its cookies go, and the other’s keep theirs and run on', async () => {
      for (const [taken, kept, say, run, signal] of [
        ['Marketing', ['_ga', '_ga_ABC123', 'session'], ['accept', 'reject'], [true, false], noAds],
        ['Analytics', ['_gcl_au', '_gcl_aw', 'session'], ['reject', 'accept'], [false, true], { analytics_storage: 'denied' }]
      ] as const) {
        await openAds();
        await tab.getByRole('button', { name: 'Accept all' }).click();
        await expect.poll(running).toEqual([true, true]);
        await expect.poll(() => commands()).toContainEqual(['gtag.js loaded']);
        await context.addCookies([
          { name: '_ga', value: 'GA1.1.1', domain: '.consent.test', path: '/' },
          { name: '_ga_ABC123', value: 'GS1.1', domain: '.consent.test', path: '/' },
          { name: '_gcl_au', value: '1.1.1', domain: '.consent.test', path: '/' },
          { name: '_gcl_aw', value: 'GCL.1.x', domain: 'consent.test', path: '/' },
          { name: 'session', value: 'keep', domain: 'consent.test', path: '/' }
        ]);
        await tab.evaluate(`localStorage.setItem('_gcl_ls', 'click')`);
        await reopen();
        expect(await boxes()).toEqual([true, true]);
        const heard = (await commands()).length;
        requests = [];
        await Promise.all([tab.waitForEvent('load'), answer({ [taken]: false })]);
        await expect.poll(running).toEqual(run);
        await settle();
        expect((await context.cookies()).map((c) => c.name).sort()).toEqual([...kept]);
        expect(await tab.evaluate(`localStorage.getItem('_gcl_ls')`)).toBe(taken === 'Marketing' ? null : 'click');
        // Google hears no for that purpose's signals alone, before the page reloads; the page after it starts afresh,
        // with only the other's granted and configured.
        const id = taken === 'Marketing' ? 'G-ABC123' : 'AW-123456789';
        await expect
          .poll(async () => (await commands()).slice(heard))
          .toEqual([
            ['consent', 'update', signal],
            ['consent', 'default', denied],
            [
              'consent',
              'update',
              taken === 'Marketing' ? { analytics_storage: 'granted' } : { ad_storage: 'granted', ad_user_data: 'granted' }
            ],
            ['js', 'date'],
            ['config', id],
            ['gtag.js loaded']
          ]);
        expect(requests.sort()).toEqual((taken === 'Marketing' ? [FATHOM, SLOW, GA] : [ADS]).sort());
        expect([await ui(), await says()]).toEqual(['saved', say]);
        expect(await stored()).toMatchObject({ analytics: taken !== 'Analytics', marketing: taken !== 'Marketing' });
        await expect.poll(focused).toBe('settings');
        await reopen();
        expect(await boxes()).toEqual(run);
        await context.close();
      }
    });

    it('gives a purpose taken back nothing Google had not read yet, though the page holds up its reload', async () => {
      // The page's own code may wrap the queue's push, to log what goes by: what waits on the queue goes all the same.
      const wrap = `<script>window.dataLayer = []; { const own = dataLayer.push; dataLayer.push = function (...a) { return own.apply(this, a); }; }</script>`;
      for (const [taken, dropped, left, wrapped] of [
        ['Marketing', 'AW-123456789', 'G-ABC123', false],
        ['Analytics', 'G-ABC123', 'AW-123456789', false],
        ['Marketing', 'AW-123456789', 'G-ABC123', true]
      ] as const) {
        let release!: () => void;
        const held = new Promise<void>((done) => (release = done));
        await openAds({ body: STAYS + (wrapped ? wrap : '') });
        // Last added, first asked: gtag.js is still on its way when the yes is taken back.
        await context.route('https://www.googletagmanager.com/**', async (route) => {
          await held;
          await route.fulfill({ contentType: 'text/javascript', body: GTAG });
        });
        await tab.getByRole('button', { name: 'Accept all' }).click();
        await expect.poll(running).toEqual([true, true]);
        // A form sent meanwhile is on the queue for each.
        await tab.evaluate(
          `gtag('event', 'form_submitted', { send_to: 'G-ABC123' }), gtag('event', 'conversion', { send_to: 'AW-123456789/AbC-D_efG123' })`
        );
        expect(await commands()).toEqual([]);
        await answerAndStay({ [taken]: false });
        release();
        await expect.poll(() => commands()).toContainEqual(['gtag.js loaded']);
        const read = await commands();
        expect(read).toContainEqual(['config', left]);
        expect(read.filter((c) => c[0] === 'event')).toHaveLength(1);
        expect(JSON.stringify(read)).not.toContain(dropped);
        expect(read.at(-2)).toEqual(['consent', 'update', taken === 'Marketing' ? noAds : { analytics_storage: 'denied' }]);
        // Nor does the grant both were given reach it before that: the hits of the one still accepted carry it.
        const granted = read.filter((c) => c[0] === 'consent' && c[1] === 'update').map((c) => c[2]);
        expect(granted).toHaveLength(2);
        expect(granted[0]).toMatchObject(
          taken === 'Marketing' ? { ...noAds, analytics_storage: 'granted' } : { ad_storage: 'granted', analytics_storage: 'denied' }
        );
        // Google Analytics' own switch, which a tag it has already started goes by too.
        expect(await tab.evaluate(`window['ga-disable-G-ABC123']`)).toBe(taken === 'Analytics' ? true : undefined);
        await context.close();
      }
    });

    it('runs nothing more that waited behind a script still loading once its purpose is taken back, and the other’s runs on', async () => {
      let release!: () => void;
      const held = new Promise<void>((done) => (release = done));
      await openAds({ body: STAYS });
      await context.route(SLOW, async (route) => {
        await held;
        await route.fulfill({ contentType: 'text/javascript', body: `window.slow = () => {}; window.order.push('slow');` });
      });
      await tab.getByRole('button', { name: 'Accept all' }).click();
      await expect.poll(running).toEqual([false, true]);
      await answerAndStay({ Analytics: false });
      release();
      // The script already asked for arrives; the inline one behind it is never added.
      await expect.poll(order).toContain('slow');
      await settle();
      expect(await running()).toEqual([false, true]);
      expect(await order()).not.toContain('inline after slow');
    });

    it('grants Google nothing for a purpose taken back as the other starts in the page that stayed', async () => {
      await openAds({ body: STAYS });
      await answer({ Marketing: true });
      await expect.poll(() => commands()).toContainEqual(['gtag.js loaded']);
      const heard = (await commands()).length;
      await answerAndStay({ Analytics: true, Marketing: false });
      await returnToTab();
      // Google Ads' config, read before, is off the queue.
      await expect.poll(running).toEqual([true, false]);
      expect((await commands()).slice(heard)).toEqual([
        ['consent', 'update', noAds],
        ['consent', 'update', { analytics_storage: 'granted' }],
        ['config', 'G-ABC123']
      ]);
      expect(await says()).toEqual(['accept', 'reject']);
    });

    it('starts a purpose accepted again after its withdrawal’s reload was cancelled on a fresh page, asked for once', async () => {
      await openAds({ body: STAYS });
      await answer({ Analytics: true });
      await expect.poll(running).toEqual([true, false]);
      await answerAndStay({ Analytics: false });
      expect(await tab.evaluate(`window['ga-disable-G-ABC123']`)).toBe(true);
      // Accepted again, and the reload cancelled again: the yes is kept, and returning to the tab asks no more.
      await answerAndStay({ Analytics: true });
      let asked = 0;
      tab.on('dialog', (dialog) => (asked++, void dialog.accept().catch(() => {})));
      await returnToTab();
      await settle();
      expect([asked, await says()]).toEqual([0, ['accept', 'reject']]);
      // Taken back and accepted once more, the reload goes ahead and the page after it runs.
      await Promise.all([tab.waitForEvent('load'), answer({ Analytics: false })]);
      await reopen();
      await answer({ Analytics: true });
      await expect.poll(running).toEqual([true, false]);
      expect(await tab.evaluate(`window['ga-disable-G-ABC123']`)).toBe(undefined);
      await context.close();
      // Both taken back and one accepted again, with each reload cancelled: that is asked for once too.
      await openAds({ body: STAYS });
      await tab.getByRole('button', { name: 'Accept all' }).click();
      await expect.poll(running).toEqual([true, true]);
      await answerAndStay({ Analytics: false, Marketing: false });
      await answerAndStay({ Analytics: true });
      asked = 0;
      tab.on('dialog', (dialog) => (asked++, void dialog.accept().catch(() => {})));
      await returnToTab();
      await settle();
      expect([asked, await says()]).toEqual([0, ['accept', 'reject']]);
    });

    it('reloads by itself for a purpose accepted again in a page that stayed', async () => {
      await openAds({ body: STAYS });
      await answer({ Analytics: true });
      await expect.poll(running).toEqual([true, false]);
      await answerAndStay({ Analytics: false });
      tab.on('dialog', (dialog) => void dialog.accept());
      await Promise.all([tab.waitForEvent('load'), answer({ Analytics: true })]);
      await expect.poll(running).toEqual([true, false]);
      expect([await tab.evaluate(`window['ga-disable-G-ABC123']`), await says()]).toEqual([undefined, ['accept', 'reject']]);
      await expect.poll(focused).toBe('settings');
    });

    it('never puts a yes it carried over a cancelled reload above a no given in another tab since', async () => {
      await openAds({ init: FULL, body: STAYS });
      await tab.getByRole('button', { name: 'Accept all' }).click();
      await expect.poll(running).toEqual([true, true]);
      await answerAndStay({ Marketing: false });
      // Another tab, whose answers the browser refuses to store too, says no to both: cookies hold it.
      const second = await other();
      await second.getByRole('button', { name: 'Reject all' }).click();
      tab.on('dialog', (dialog) => void dialog.accept());
      requests = [];
      await tab.reload({ waitUntil: 'load' });
      await settle();
      expect([await ui(), await says(), await running(), requests]).toEqual(['saved', ['reject', 'reject'], [false, false], []]);
    });

    it('follows a no the browser would not store for another window, beside this one, and keeps the other purpose’s yes', async () => {
      // On https, where the browser says when a cookie changes; neither window leaves view.
      await openAds({ init: FULL, at: SECURE });
      await tab.getByRole('button', { name: 'Accept all' }).click();
      await expect.poll(running).toEqual([true, true]);
      const second = await other('/', SECURE);
      await second.getByRole('button', { name: 'Accept all' }).click();
      await second.getByRole('button', { name: 'Privacy settings' }).click();
      await second.getByRole('checkbox', { name: 'Marketing', exact: true }).uncheck();
      await Promise.all([tab.waitForEvent('load'), second.getByRole('button', { name: 'Save choices' }).click()]);
      await expect.poll(running).toEqual([true, false]);
      expect([await says(), await ui(), await stored()]).toEqual([['accept', 'reject'], 'saved', null]);
      // A cookie that changes no answer (a service's own) is nothing to follow.
      await tab.evaluate(`window.stayed = true; document.cookie = '_ga=GA1.1.1; path=/'`);
      await settle();
      expect([await tab.evaluate('window.stayed'), await running()]).toEqual([true, [true, false]]);
    });

    it('ends a yes that runs out while the page is in view there, under a visitor filling in a form, and asks again', async () => {
      // A wait longer than a timer holds would end at once, again and again: each is cut to the longest it can be.
      const waits = `{ const own = window.setTimeout; window.waits = []; window.setTimeout = (f, ms, ...a) => (ms > 1e9 && window.waits.push(ms), own(f, ms, ...a)); }`;
      const DAY = 864e5;
      for (const next of ['accepts again', 'comes back to the tab'] as const) {
        await openAds({
          body: '<p><input id="note"></p>',
          routes: async (c) => {
            await c.clock.install();
            await c.addInitScript(waits);
          }
        });
        await tab.getByRole('button', { name: 'Accept all' }).click();
        await expect.poll(running).toEqual([true, true]);
        await tab.locator('#note').fill('Half a message');
        // The timer's first end comes long before the yes's: it holds, and the wait goes on.
        await tab.clock.fastForward(25 * DAY);
        expect([await says(), await tab.evaluate(`window['ga-disable-G-ABC123']`)]).toEqual([['accept', 'accept'], undefined]);
        const longest = await tab.evaluate<number[]>('window.waits');
        expect([longest.length > 1, longest.every((ms) => ms === 2 ** 31 - 1)]).toEqual([true, true]);
        const heard = (await commands()).length;
        const left = Number((await stored())?.expires) - (await tab.evaluate<number>('Date.now()'));
        for (let gone = 0; gone < left + 1_000; gone += 20 * DAY) await tab.clock.fastForward(Math.min(20 * DAY, left + 1_000 - gone));
        await expect.poll(says).toEqual([null, null]);
        expect([await ui(), await tab.locator('#note').inputValue()]).toEqual(['choose', 'Half a message']);
        expect(await tab.evaluate(`window['ga-disable-G-ABC123']`)).toBe(true);
        expect((await commands()).slice(heard).map((c) => c.slice(0, 2))).toEqual([
          ['consent', 'update'],
          ['consent', 'update']
        ]);
        await Promise.all([
          tab.waitForEvent('load'),
          next === 'accepts again' ? tab.getByRole('button', { name: 'Accept all' }).click() : returnToTab()
        ]);
        await settle();
        const on = next === 'accepts again';
        expect([await running(), await says(), await ui()], next).toEqual(
          on ? [[true, true], ['accept', 'accept'], 'saved'] : [[false, false], [null, null], 'choose']
        );
        await context.close();
      }
    });

    it('keeps the boxes a visitor changed in the open banner as a yes runs out, in view or out of it', async () => {
      for (const visibility of ['visible', 'hidden']) {
        await openAds({ routes: (c) => c.clock.install() });
        await answer({ Analytics: true });
        await expect.poll(running).toEqual([true, false]);
        await reopen();
        await tab.getByRole('checkbox', { name: 'Marketing', exact: true }).check();
        await tab.evaluate(
          `Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => ${JSON.stringify(visibility)} })`
        );
        const left = Number((await stored())?.expires) - (await tab.evaluate<number>('Date.now()')) + 1_000;
        // Twenty days at a time, as a timer wakes late only once.
        for (let gone = 0; gone < left; gone += 20 * 864e5) await tab.clock.fastForward(Math.min(20 * 864e5, left - gone));
        await expect.poll(says).toEqual([null, null]);
        expect([await ui(), await boxes()], visibility).toEqual(['choose', [false, true]]);
        await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Save choices' }).click()]);
        await expect.poll(running).toEqual([false, true]);
        expect(await says()).toEqual(['reject', 'accept']);
        await context.close();
      }
    });

    it('never takes a yes over a no another tab gives as the browser refuses to store it, whenever that comes', async () => {
      const name = encodeURIComponent(`${consentStorageKey(ads)}:analytics`);
      const no = `${name}=${consentPolicies(ads).analytics}; path=/`;
      for (const read of [1, 2, 3, 4]) {
        // The other tab's cookie arrives just before this page's nth look at the cookies after it has kept its own no.
        const race = `{ const own = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie'); let reads = null;
          Object.defineProperty(Document.prototype, 'cookie', { configurable: true,
            get() { if (reads !== null && ++reads === ${read}) own.set.call(this, ${JSON.stringify(no)}); return own.get.call(this); },
            set(v) { own.set.call(this, v); if (/marketing=[^;]/.test(v)) reads ??= 0; } }); }`;
        await openAds({ init: FULL + race });
        await answer({ Analytics: true });
        await settle();
        expect((await context.cookies()).map((c) => c.name)).toContain(name);
        await returnToTab();
        await expect.poll(says, { message: `read ${read}` }).toEqual(['reject', 'reject']);
        await context.close();
      }
    });

    it('reloads only where something ran for the purpose taken back, and leaves cookies of a like name alone on a first no', async () => {
      // Google Ads alone, with no head code: nothing on the site goes by Analytics, so taking it back stays on the page.
      const alone = applyOperations(ads, [
        { type: 'site.update', headCode: '', integrations: { fathom: null, googleAnalytics: null } }
      ]).state;
      await openAds({ head: publishedHead(alone) });
      await answer({ Analytics: true });
      await tab.evaluate('window.stayed = true');
      await reopen();
      await answer({ Analytics: false });
      await settle();
      expect([await tab.evaluate('window.stayed'), await says(), requests]).toEqual([true, ['reject', 'reject'], []]);
      await context.close();
      // With a form's Turnstile check, which reads the Analytics answer itself, it reloads.
      await openAds({ head: publishedHead(withFormCheck(alone)) });
      // Another app's cookies, of Google's names.
      await tab.evaluate(`document.cookie = '_gcl_au=other; path=/'; document.cookie = '_ga=other; path=/'`);
      await answer({ Analytics: true });
      await reopen();
      await Promise.all([tab.waitForEvent('load'), answer({ Analytics: false })]);
      expect([await ui(), await says(), requests]).toEqual(['saved', ['reject', 'reject'], []]);
      expect((await context.cookies()).map((c) => c.name).sort()).toEqual(['_ga', '_gcl_au']);
    });

    it('follows each answer given in another tab, or while the page waited in the back-forward cache', async () => {
      await openAds();
      await tab.getByRole('button', { name: 'Accept all' }).click();
      await tab.goto(`${SITE}/blog/post`, { waitUntil: 'load' });
      await expect.poll(running).toEqual([true, true]);
      const second = await other();
      await expect.poll(() => orderIn(second)).toContain('inline after slow');
      // Marketing taken back in the second tab: this one hears it (storage), tells Google no for Marketing alone, expires
      // the cookies of its services alone, on its own path, and reloads without them.
      await expect.poll(() => commands()).toContainEqual(['gtag.js loaded']);
      const heard = (await commands()).length;
      await context.addCookies([
        { name: '_ga', value: 'GA1.1.1', domain: 'consent.test', path: '/' },
        { name: '_gcl_au', value: '1.1.1', domain: 'consent.test', path: '/blog' }
      ]);
      await second.getByRole('button', { name: 'Privacy settings' }).click();
      await second.getByRole('checkbox', { name: 'Marketing', exact: true }).uncheck();
      await Promise.all([
        tab.waitForEvent('load'),
        second.waitForEvent('load'),
        second.getByRole('button', { name: 'Save choices' }).click()
      ]);
      await expect.poll(running).toEqual([true, false]);
      await expect.poll(() => runningIn(second)).toEqual([true, false]);
      expect((await commands())[heard]).toEqual(['consent', 'update', noAds]);
      expect((await context.cookies([`${SITE}/blog/post`])).map((c) => c.name)).toEqual(['_ga']);
      expect([await says(), await saysIn(second)]).toEqual([
        ['accept', 'reject'],
        ['accept', 'reject']
      ]);
      // Given again there, this tab starts what waits with no reload.
      await tab.evaluate('window.stayed = true');
      await second.getByRole('button', { name: 'Privacy settings' }).click();
      await second.getByRole('button', { name: 'Accept all' }).click();
      await expect.poll(running).toEqual([true, true]);
      expect([await tab.evaluate('window.stayed'), await says()]).toEqual([true, ['accept', 'accept']]);
      // A change this page never heard of (made while it waited in the back-forward cache) holds once it shows again.
      const record = { ...(await stored()), marketing: false };
      await Promise.all([
        tab.waitForEvent('load'),
        tab.evaluate(
          `localStorage.setItem(${JSON.stringify(consentStorageKey(ads))}, ${JSON.stringify(JSON.stringify(record))}); dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));`
        )
      ]);
      await expect.poll(running).toEqual([true, false]);
      expect(await says()).toEqual(['accept', 'reject']);
    });

    it('keeps a no the browser will not store in a cookie of its purpose, which every page of the site goes by', async () => {
      const key = consentStorageKey(ads);
      // Both answers were stored as yes; from then on the browser reads storage but changes nothing in it.
      const record = JSON.stringify({ analytics: true, marketing: true, policy: consentPolicies(ads), expires: Date.now() + 864e5 });
      // Only local storage refuses: the stand-in for gtag.js keeps its log in the tab's session.
      const init = `localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(record)}); for (const name of ['setItem', 'removeItem']) { const own = Storage.prototype[name]; Storage.prototype[name] = function (...a) { if (this === localStorage) throw new DOMException('Full', 'QuotaExceededError'); return own.apply(this, a); }; }`;
      await openAds({ init });
      await expect.poll(order).toContain('inline after slow');
      const second = await other();
      await expect.poll(() => orderIn(second)).toContain('inline after slow');
      // Marketing taken back in the second tab: storage keeps the yes, so the no goes in Marketing's own cookie, and
      // no storage event tells this tab.
      await second.getByRole('button', { name: 'Privacy settings' }).click();
      await second.getByRole('checkbox', { name: 'Marketing', exact: true }).uncheck();
      await Promise.all([second.waitForEvent('load'), second.getByRole('button', { name: 'Save choices' }).click()]);
      const cookies = (await context.cookies()).filter((c) => c.name.startsWith(encodeURIComponent(key)));
      expect(cookies.map((c) => [decodeURIComponent(c.name), c.value])).toEqual([[`${key}:marketing`, consentPolicies(ads).marketing]]);
      expect(await saysIn(second)).toEqual(['accept', 'reject']);
      await expect.poll(() => runningIn(second)).toEqual([true, false]);
      // This tab, shown again from the back-forward cache, reads the cookie and reloads without Marketing's.
      expect(await says()).toEqual(['accept', 'accept']);
      await Promise.all([
        tab.waitForEvent('load'),
        tab.evaluate(`dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`)
      ]);
      await expect.poll(running).toEqual([true, false]);
      expect(await says()).toEqual(['accept', 'reject']);
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
      expect(await boxes()).toEqual([true, false]);
    });

    it('asks again about the purpose whose services changed, with the other’s answer still ticked and in force', async () => {
      const key = consentStorageKey(ads);
      const policies = consentPolicies(ads);
      for (const [record, ticked, said, runs, asks] of [
        // Marketing's services changed since: Analytics's yes holds and shows.
        [
          { analytics: true, marketing: true, policy: { ...policies, marketing: 'another' } },
          [true, false],
          ['accept', null],
          [true, false],
          [FATHOM, SLOW, GA]
        ],
        // Analytics's did: Marketing's no holds.
        [
          { analytics: true, marketing: false, policy: { ...policies, analytics: 'another' } },
          [false, false],
          [null, 'reject'],
          [false, false],
          []
        ],
        // And Marketing's yes: its services run while Analytics is asked about.
        [
          { analytics: true, marketing: true, policy: { ...policies, analytics: 'another' } },
          [false, true],
          [null, 'accept'],
          [false, true],
          [ADS]
        ],
        // An answer for Analytics alone, given before the site added its advertising service.
        [{ analytics: true, policy: { analytics: policies.analytics } }, [true, false], ['accept', null], [true, false], [FATHOM, SLOW, GA]]
      ] as const) {
        const seeded = JSON.stringify({ ...record, expires: Date.now() + 864e5 });
        requests = [];
        await openAds({ init: `localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(seeded)})` });
        await expect.poll(running).toEqual(runs);
        await settle();
        expect([await ui(), await boxes(), await says(), await running()]).toEqual(['choose', ticked, said, runs]);
        expect(requests.sort()).toEqual([...asks].sort());
        await context.close();
      }
    });

    it('saves each box the visitor changed as ticked and each left alone with any answer given in another tab since, and Accept all whatever was said', async () => {
      const key = JSON.stringify(consentStorageKey(ads));
      const write = (record: unknown) => tab.evaluate(`localStorage.setItem(${key}, ${JSON.stringify(JSON.stringify(record))})`);
      await openAds();
      await tab.getByRole('checkbox', { name: 'Marketing', exact: true }).check();
      await tab.getByRole('button', { name: 'Save choices' }).click();
      expect(await says()).toEqual(['reject', 'accept']);
      // Analytics ticked while Marketing is taken back in another tab, unheard here: Marketing's box, left alone, gives
      // no yes back, and Analytics's yes is saved beside that no.
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
      await tab.getByRole('checkbox', { name: 'Analytics', exact: true }).check();
      const record = { ...(await stored()), marketing: false };
      await write(record);
      await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Save choices' }).click()]);
      await expect.poll(running).toEqual([true, false]);
      expect([await ui(), await says()]).toEqual(['saved', ['accept', 'reject']]);
      expect(await stored()).toMatchObject({ analytics: true, marketing: false });
      // Analytics unticked while both are given in another tab: the visitor's no stands beside the Marketing yes given
      // there, which loads.
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
      await tab.getByRole('checkbox', { name: 'Analytics', exact: true }).uncheck();
      await write({ ...record, analytics: true, marketing: true });
      await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Save choices' }).click()]);
      await expect.poll(running).toEqual([false, true]);
      expect([await ui(), await says()]).toEqual(['saved', ['reject', 'accept']]);
      expect(await stored()).toMatchObject({ analytics: false, marketing: true });
      // Analytics given in another tab, with both boxes left alone: saved with it, running out when it would have there,
      // and what waits for it loads beside Marketing's.
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
      const expires = Date.now() + 864e5;
      await write({ ...record, analytics: true, marketing: true, expires });
      await tab.getByRole('button', { name: 'Save choices' }).click();
      await expect.poll(running).toEqual([true, true]);
      expect([await says(), (await stored())?.expires]).toEqual([['accept', 'accept'], expires]);
      // Accept all answers both, whatever was said elsewhere, and what runs goes on.
      await tab.evaluate('window.stayed = true');
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
      await write({ ...record, analytics: false });
      await tab.getByRole('button', { name: 'Accept all' }).click();
      await settle();
      expect([await tab.evaluate('window.stayed'), await says(), await stored()]).toEqual([
        true,
        ['accept', 'accept'],
        expect.objectContaining({ analytics: true, marketing: true })
      ]);
      // Reject all says no to both.
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
      await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Reject all' }).click()]);
      expect(await stored()).toMatchObject({ analytics: false, marketing: false });
    });

    it('keeps a withdrawal saved while another tab took the other purpose back, and stops what loaded', async () => {
      await openAds();
      await tab.getByRole('button', { name: 'Accept all' }).click();
      await expect.poll(order).toContain('inline after slow');
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
      await tab.getByRole('checkbox', { name: 'Analytics', exact: true }).uncheck();
      // Marketing is taken back in another tab whose browser would not store it: its no is in Marketing's cookie, unheard
      // here.
      const no = `${encodeURIComponent(`${consentStorageKey(ads)}:marketing`)}=${consentPolicies(ads).marketing}`;
      await tab.evaluate(`document.cookie = ${JSON.stringify(`${no}; path=/`)}`);
      await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Save choices' }).click()]);
      await settle();
      expect([await order(), await ui(), await says()]).toEqual([[], 'saved', ['reject', 'reject']]);
      expect(await stored()).toMatchObject({ analytics: false, marketing: false });
      // Each purpose's signals, told no apart.
      expect((await commands()).slice(-2)).toEqual([
        ['consent', 'update', { analytics_storage: 'denied' }],
        ['consent', 'update', noAds]
      ]);
      await expect.poll(focused).toBe('settings');
    });

    it('saves what the visitor changed and asks again for an answer left alone that was cleared or ran out since', async () => {
      const key = JSON.stringify(consentStorageKey(ads));
      const answered = async () => {
        const record = await stored();
        return record && [record.analytics, record.marketing];
      };
      // Marketing ticked as Analytics's yes is cleared in another tab: the page reloads without what ran for Analytics,
      // Marketing's yes is kept and runs, and the banner asks about Analytics.
      await openAds();
      await tab.getByRole('checkbox', { name: 'Analytics', exact: true }).check();
      await tab.getByRole('button', { name: 'Save choices' }).click();
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
      await tab.evaluate(`localStorage.removeItem(${key})`);
      await tab.getByRole('checkbox', { name: 'Marketing', exact: true }).check();
      await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Save choices' }).click()]);
      await expect.poll(running).toEqual([false, true]);
      await settle();
      expect([await ui(), await boxes(), await says(), await answered(), await running()]).toEqual([
        'choose',
        [false, true],
        [null, 'accept'],
        [undefined, true],
        [false, true]
      ]);
      await tab.getByRole('checkbox', { name: 'Analytics', exact: true }).check();
      await tab.getByRole('button', { name: 'Save choices' }).click();
      await expect.poll(running).toEqual([true, true]);
      await context.close();
      // Analytics's yes cleared with nothing said meanwhile: the page reloads first, on Save or once it hears.
      for (const hear of [
        () => tab.getByRole('button', { name: 'Save choices' }).click(),
        () => tab.evaluate(`dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`)
      ]) {
        await openAds({ head: publishedHead(checked) });
        await tab.getByRole('checkbox', { name: 'Analytics', exact: true }).check();
        await tab.getByRole('button', { name: 'Save choices' }).click();
        await tab.getByRole('button', { name: 'Privacy settings' }).click();
        await expect.poll(running).toEqual([true, false]);
        await tab.evaluate(`localStorage.removeItem(${key})`);
        requests = [];
        await Promise.all([tab.waitForEvent('load'), hear()]);
        await settle();
        expect([await ui(), await boxes(), requests]).toEqual(['choose', [false, false], []]);
        await context.close();
      }
    });

    it('asks again for an answer left alone that has run out, though its record is still there, and saves only what changed', async () => {
      await openAds();
      await answer({ Analytics: true });
      await expect.poll(running).toEqual([true, false]);
      const expires = Number((await stored())?.expires);
      await reopen();
      await context.clock.setFixedTime(expires + 1000);
      await Promise.all([tab.waitForEvent('load'), answer({ Marketing: true })]);
      await expect.poll(running).toEqual([false, true]);
      expect([await ui(), await says()]).toEqual(['choose', [null, 'accept']]);
      const policy = { marketing: consentPolicies(ads).marketing };
      expect(await stored()).toEqual({ marketing: true, policy, expires: expect.any(Number) });
      expect(Number((await stored())?.expires)).toBeGreaterThan(expires + 1000);
    });

    it('adds what waits for a purpose once, however often it is saved', async () => {
      const tags = () =>
        tab.evaluate<number>(
          `[...document.querySelectorAll('head > script')].filter((s) => s.textContent.includes('so-google-tag')).length`
        );
      await openAds();
      await answer({ Marketing: true });
      await expect.poll(running).toEqual([false, true]);
      expect(await tags()).toBe(1);
      await reopen();
      await answer({});
      await returnToTab();
      await settle();
      expect([await tags(), await says()]).toEqual([1, ['reject', 'accept']]);
    });

    it('takes a yes given in another tab on Save while the browser will not store it, for as long as that tab’s record holds', async () => {
      const key = consentStorageKey(ads);
      // Local storage refuses this tab's writes alone (its session says so), as when the browser's storage is full.
      const init = `{ const own = Storage.prototype.setItem; Storage.prototype.setItem = function (...a) { if (this === localStorage && sessionStorage.getItem('full')) throw new DOMException('Full', 'QuotaExceededError'); return own.apply(this, a); }; }`;
      await openAds({ init });
      await tab.evaluate(`sessionStorage.setItem('full', '1')`);
      await tab.getByRole('checkbox', { name: 'Analytics', exact: true }).check();
      await tab.getByRole('button', { name: 'Save choices' }).click();
      expect([await says(), await stored()]).toEqual([['accept', 'reject'], null]);
      // Both given in another tab whose answers the browser keeps, unheard here.
      const record = { analytics: true, marketing: true, policy: consentPolicies(ads), expires: Date.now() + 864e5 };
      await tab.evaluate(
        `sessionStorage.removeItem('full'); document.cookie = ${JSON.stringify(`${encodeURIComponent(`${key}:marketing`)}=; path=/; max-age=0`)}; localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(JSON.stringify(record))}); sessionStorage.setItem('full', '1');`
      );
      // Saved here, the write fails but takes nothing from that tab's record: Marketing's loads.
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
      await tab.getByRole('button', { name: 'Save choices' }).click();
      await expect.poll(running).toEqual([true, true]);
      expect([await says(), await stored()]).toEqual([['accept', 'accept'], expect.objectContaining({ marketing: true })]);
      // Once that record runs out, so does the Marketing yes; this page's own Analytics yes holds, over the reload too.
      await context.clock.setFixedTime(record.expires + 1000);
      await Promise.all([
        tab.waitForEvent('load'),
        tab.evaluate(`dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`)
      ]);
      await expect.poll(running).toEqual([true, false]);
      expect([await ui(), await says()]).toEqual(['choose', ['accept', null]]);
    });

    it('leaves behind a yes a refusal cookie contradicts when a Save leaves that purpose unanswered', async () => {
      const key = JSON.stringify(consentStorageKey(ads));
      await openAds();
      await tab.getByRole('button', { name: 'Accept all' }).click();
      await expect.poll(order).toContain('inline after slow');
      // Another version of the site, whose Marketing services changed, is told yes in another tab, unheard here, and a
      // third's no to Marketing is in its cookie.
      const policy = consentPolicies(ads);
      const other = { analytics: true, marketing: true, policy: { ...policy, marketing: 'newer' }, expires: Date.now() + 864e5 };
      await tab.evaluate(`localStorage.setItem(${key}, ${JSON.stringify(JSON.stringify(other))})`);
      await tab.evaluate(
        `document.cookie = ${JSON.stringify(`${encodeURIComponent(`${consentStorageKey(ads)}:marketing`)}=third; path=/`)}`
      );
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
      await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Save choices' }).click()]);
      await expect.poll(running).toEqual([true, false]);
      // Marketing, unanswered here, is asked about, and the yes that cookie took back goes.
      expect([await ui(), await says()]).toEqual(['choose', ['accept', null]]);
      expect(await stored()).toEqual({ analytics: true, policy: { analytics: policy.analytics }, expires: expect.any(Number) });
    });

    it('never keeps a yes as its own once another tab’s no is refused in a cookie as its own write fails', async () => {
      const no = `${encodeURIComponent(`${consentStorageKey(ads)}:marketing`)}=${consentPolicies(ads).marketing}; path=/`;
      // As this tab's write fails, the browser has just refused another tab's write of a no to Marketing, kept in its
      // cookie.
      const init = `{ const own = Storage.prototype.setItem; Storage.prototype.setItem = function (...a) { if (this === localStorage && sessionStorage.getItem('full')) { document.cookie = ${JSON.stringify(no)}; throw new DOMException('Full', 'QuotaExceededError'); } return own.apply(this, a); }; }`;
      await openAds({ init });
      await tab.evaluate(`sessionStorage.setItem('full', '1')`);
      await tab.getByRole('button', { name: 'Accept all' }).click();
      await expect.poll(running).toEqual([true, false]);
      await settle();
      expect([await running(), await says()]).toEqual([
        [true, false],
        ['accept', 'reject']
      ]);
    });

    it('keeps what another version of the site was told when a Save leaves that purpose unanswered', async () => {
      const key = JSON.stringify(consentStorageKey(ads));
      await openAds();
      await tab.getByRole('checkbox', { name: 'Analytics', exact: true }).check();
      await tab.getByRole('button', { name: 'Save choices' }).click();
      // A newer version of the site, whose Analytics services changed, is told no to both in another tab, unheard here;
      // and a third's no to Analytics is in its cookie.
      const newer = {
        analytics: false,
        marketing: false,
        policy: { ...consentPolicies(ads), analytics: 'newer' },
        expires: Date.now() + 864e5
      };
      await tab.evaluate(`localStorage.setItem(${key}, ${JSON.stringify(JSON.stringify(newer))})`);
      await tab.evaluate(
        `document.cookie = ${JSON.stringify(`${encodeURIComponent(`${consentStorageKey(ads)}:analytics`)}=third; path=/`)}`
      );
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
      await tab.getByRole('checkbox', { name: 'Marketing', exact: true }).check();
      await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Save choices' }).click()]);
      await expect.poll(running).toEqual([false, true]);
      // Marketing's yes is saved; Analytics, unanswered here, is asked about, and the newer version's no stays for it,
      // without cutting short the yes saved beside it.
      expect([await ui(), await boxes(), await says()]).toEqual(['choose', [false, true], [null, 'accept']]);
      expect(await stored()).toEqual({
        analytics: false,
        marketing: true,
        policy: { analytics: 'newer', marketing: consentPolicies(ads).marketing },
        expires: expect.any(Number)
      });
      expect((await stored())?.expires).toBeGreaterThan(newer.expires);
      // The newer version, its Marketing services changed too, is told no to Marketing as well, with no cookie for it:
      // saved here, the Analytics box left unticked says no, and that Marketing no stays.
      const newest = { ...newer, policy: { analytics: 'newer', marketing: 'newer too' } };
      await tab.evaluate(`localStorage.setItem(${key}, ${JSON.stringify(JSON.stringify(newest))})`);
      await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Save choices' }).click()]);
      await settle();
      expect([await ui(), await says()]).toEqual(['choose', ['reject', null]]);
      expect(await stored()).toEqual({
        analytics: false,
        marketing: false,
        policy: { analytics: consentPolicies(ads).analytics, marketing: 'newer too' },
        expires: expect.any(Number)
      });
      expect((await stored())?.expires).toBeGreaterThan(newest.expires);
    });

    it('keeps another version’s yes a Save leaves unanswered for no longer than it had', async () => {
      const key = JSON.stringify(consentStorageKey(ads));
      await openAds();
      await tab.getByRole('checkbox', { name: 'Marketing', exact: true }).check();
      await tab.getByRole('button', { name: 'Save choices' }).click();
      // A newer version of the site, whose Analytics services changed, is told yes to Analytics and no to Marketing in
      // another tab, unheard here, a day before those answers run out.
      const policy = consentPolicies(ads);
      const newer = { analytics: true, marketing: false, policy: { ...policy, analytics: 'newer' }, expires: Date.now() + 864e5 };
      await tab.evaluate(`localStorage.setItem(${key}, ${JSON.stringify(JSON.stringify(newer))})`);
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
      await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Save choices' }).click()]);
      await settle();
      // Saved here with both boxes left alone, Marketing takes that no, and the newer version's yes stays as it was.
      expect([await ui(), await says()]).toEqual(['choose', [null, 'reject']]);
      expect(await stored()).toEqual(newer);
    });

    it('takes a yes from another tab for a purpose it said no to while the browser would not store its answers, for as long as it holds', async () => {
      // Local storage refuses this tab's writes alone (its session says so), as when the browser's storage is full.
      const init = `{ const own = Storage.prototype.setItem; Storage.prototype.setItem = function (...a) { if (this === localStorage && sessionStorage.getItem('full')) throw new DOMException('Full', 'QuotaExceededError'); return own.apply(this, a); }; }`;
      await openAds({ init });
      await tab.evaluate(`sessionStorage.setItem('full', '1')`);
      await tab.getByRole('checkbox', { name: 'Analytics', exact: true }).check();
      await tab.getByRole('button', { name: 'Save choices' }).click();
      expect([await says(), await stored()]).toEqual([['accept', 'reject'], null]);
      // Another tab, whose answers the browser keeps, accepts both: this one hears it, and starts Marketing's.
      const second = await other();
      await second.getByRole('button', { name: 'Accept all' }).click();
      await expect.poll(running).toEqual([true, true]);
      expect(await says()).toEqual(['accept', 'accept']);
      // Once that record goes, both answers go with it: what this page gave was replaced by what that tab said.
      await Promise.all([
        tab.waitForEvent('load'),
        tab.evaluate(
          `localStorage.removeItem(${JSON.stringify(consentStorageKey(ads))}); dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`
        )
      ]);
      await settle();
      expect([await running(), await ui(), await says()]).toEqual([[false, false], 'choose', [null, null]]);
    });

    it('shows the answers in force as soon as the page has the boxes, and keeps a box the visitor changed before it was read to its end', async () => {
      // Analytics's yes holds; Marketing's services changed since, so the banner asks about it again.
      const seeded = JSON.stringify({
        analytics: true,
        marketing: true,
        policy: { ...consentPolicies(ads), marketing: 'another' },
        expires: Date.now() + 864e5
      });
      const tick = (purpose: string, on: boolean) =>
        `{ const box = document.querySelector('[data-so-consent-purpose="${purpose}"]'); box.checked = ${on}; box.dispatchEvent(new Event('change', { bubbles: true })); }`;
      for (const [visitor, saved] of [
        // Analytics unticked and Marketing ticked while the rest of the page is on its way: both stay as the visitor left them.
        [`${tick('analytics', false)} ${tick('marketing', true)}`, false],
        // Saved then: Analytics's box, left alone, says the yes in force.
        [`${tick('marketing', true)} document.querySelector('[data-so-consent="save"]').click();`, true]
      ] as const) {
        let reached!: () => void;
        let release!: () => void;
        const parsing = new Promise<void>((done) => (reached = done));
        const held = new Promise<void>((done) => (release = done));
        // A script right after the banner that the page waits for: the page has the banner but is not yet read to its end.
        const opening = openAds({
          init: `localStorage.setItem(${JSON.stringify(consentStorageKey(ads))}, ${JSON.stringify(seeded)})`,
          after: `<script src="https://stall.example/wait.js"></script>`,
          routes: (c) =>
            c.route('https://stall.example/**', async (route) => {
              reached();
              await held;
              await route.fulfill({ contentType: 'text/javascript', body: '' });
            })
        });
        await parsing;
        expect(await tab.evaluate('document.readyState')).toBe('loading');
        // The yes in force already shows.
        expect(await tab.evaluate(`document.querySelector('[data-so-consent-purpose="analytics"]').checked`)).toBe(true);
        await tab.evaluate(visitor);
        release();
        await opening;
        await settle();
        if (saved) {
          expect([await ui(), await stored()]).toEqual(['saved', expect.objectContaining({ analytics: true, marketing: true })]);
          await expect.poll(order).toContain('inline after slow');
        } else expect([await ui(), await boxes()]).toEqual(['choose', [false, true]]);
        await context.close();
      }
    });

    it('keeps a mixed answer for the page when the browser keeps neither storage nor cookies', async () => {
      await openAds({
        init: `Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Refused', 'SecurityError'); } }); Object.defineProperty(Document.prototype, 'cookie', { get() { throw new DOMException('Refused', 'SecurityError'); }, set() { throw new DOMException('Refused', 'SecurityError'); } });`
      });
      await tab.getByRole('checkbox', { name: 'Analytics', exact: true }).check();
      await tab.getByRole('button', { name: 'Save choices' }).click();
      await settle();
      expect([await ui(), await says()]).toEqual(['saved', ['accept', 'reject']]);
      await expect.poll(running).toEqual([true, false]);
      // A purpose accepted and taken back there reloads the page, and the other's yes holds over that reload alone.
      await reopen();
      await answer({ Marketing: true });
      await expect.poll(running).toEqual([true, true]);
      await reopen();
      await Promise.all([tab.waitForEvent('load'), answer({ Marketing: false })]);
      await expect.poll(running).toEqual([true, false]);
      expect([await ui(), await says()]).toEqual(['saved', ['accept', 'reject']]);
      await expect.poll(focused).toBe('settings');
      await tab.reload({ waitUntil: 'load' });
      await settle();
      expect([await ui(), await says(), await running()]).toEqual(['choose', [null, null], [false, false]]);
    });

    it('keeps the other purpose’s yes when a full browser takes the new answers only once the old ones go', async () => {
      const key = consentStorageKey(ads);
      // Writing over the record is refused (the storage is full) until it is taken out.
      const init = `{ const own = Storage.prototype.setItem; Storage.prototype.setItem = function (...a) { if (this === localStorage && sessionStorage.getItem('full') && this.getItem(a[0]) !== null) throw new DOMException('Full', 'QuotaExceededError'); return own.apply(this, a); }; }`;
      await openAds({ init });
      await tab.getByRole('button', { name: 'Accept all' }).click();
      await expect.poll(running).toEqual([true, true]);
      await tab.evaluate(`sessionStorage.setItem('full', '1')`);
      await reopen();
      await Promise.all([tab.waitForEvent('load'), answer({ Marketing: false })]);
      await expect.poll(running).toEqual([true, false]);
      expect([await says(), await stored()]).toEqual([
        ['accept', 'reject'],
        { analytics: true, marketing: false, policy: consentPolicies(ads), expires: expect.any(Number) }
      ]);
      // Kept in storage, the no needs no cookie.
      expect((await context.cookies()).filter((c) => c.name.startsWith(encodeURIComponent(key)))).toEqual([]);
    });
  });
});
