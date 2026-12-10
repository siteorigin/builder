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
import { publishedHead } from '@generator/index';
import { CONSENT_BANNER, CONSENT_CSS, CONSENT_SETTINGS, consentStorageKey, publishedHeadParts } from '@generator/privacy-consent';
import { builtInVisitorText } from '@shared/visitor-text';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://consent.test';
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

/** The page: the website's own head, the published head and then the page's own description, as SvelteKit writes them. */
const page = (head: string, body = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title><style>${CONSENT_CSS}</style><script>window.order = [];</script>\n${head}\n<meta name="description" content="Riverside"></head><body>${body}<a class="so-skip-link" href="#main">Skip</a>\n${plain(CONSENT_BANNER)}\n<header><a href="/">Home</a></header><main id="main"><h1>Riverside</h1><p>Content</p></main><footer>Footer</footer>\n${plain(CONSENT_SETTINGS)}</body></html>`;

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
      routes?: (context: BrowserContext) => Promise<unknown>;
    } = {}
  ) => {
    context = await browser.newContext({ viewport: { width: 800, height: 600 }, javaScriptEnabled: options.javaScriptEnabled ?? true });
    context.setDefaultTimeout(5_000);
    if (options.init) await context.addInitScript(options.init);
    await options.routes?.(context);
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(`${SITE}/**`, (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: page(options.head ?? publishedHead(state), options.body) })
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
    await tab.goto(`${SITE}/`, { waitUntil: 'load' });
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
    await tab.getByRole('button', { name: 'Accept' }).click();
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
    await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: 'Reject' }).click()]);
    await settle();
    expect(await commands()).toEqual([...accepted, ['consent', 'update', denied]]);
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
    const record = JSON.stringify({
      choice: 'accept',
      policy: /POLICY = "([0-9a-f]+)"/.exec(publishedHead(state))![1],
      expires: Date.now() + 864e5
    });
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

  it('asks again when what waits has changed since the choice, or the choice has run out', async () => {
    const key = consentStorageKey(state);
    for (const record of [
      { choice: 'accept', policy: 'another', expires: Date.now() + 864e5 },
      { choice: 'accept', policy: /POLICY = "([0-9a-f]+)"/.exec(publishedHead(state))![1], expires: Date.now() - 1 }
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
    // One who accepts runs the script, and never the fallbacks, which add nothing to the page.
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
    requests = [];
    await open({ javaScriptEnabled: false });
    expect(await tab.getByRole('region', { name: 'Privacy choices' }).isVisible()).toBe(false);
    expect(await tab.getByRole('button', { name: 'Privacy settings' }).isVisible()).toBe(false);
    expect(requests).toEqual([]);
  });
});
