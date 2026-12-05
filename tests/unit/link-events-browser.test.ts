/**
 * Counting clicks on chosen links (#3614) in a real headless Chromium. The page is the published head of a site that
 * added Fathom, Plausible, Umami and Google Analytics, over plain HTML with no SvelteKit script at all, as a page
 * served with `csr = false` is; each service's own script is answered locally with one that reports what it is asked
 * to record. A click on a counted link records one event in each service, named by the author or by the link's words,
 * and the browser follows the link as ever: a new tab, the middle button, Enter, a click something on the page stops or
 * takes over, and services whose scripts are slow or blocked included. A site that asks for consent records nothing
 * before the visitor accepts. The Posts writer keeps the mark on its anchors through an edit.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState, RichText } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { publishedHead } from '@generator/index';
import { linkEventsScript } from '@generator/link-events';
import { CONSENT_BANNER, CONSENT_CSS, CONSENT_SETTINGS } from '@generator/privacy-consent';
import { builtInVisitorText } from '@shared/visitor-text';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://events.test';
const AWAY = 'https://away.test';
const GA_ID = 'G-AB12CD34EF';

/** A site with every service that records events, asking visitors first when `consent`. */
function site(consent = false): ProjectState {
  const op = { type: 'site.update', integrations: { fathom: { siteId: 'ABCDEFGH' }, plausible: { site: 'events.test' }, umami: { websiteId: '6f2b8c1e-3d4a-4b5c-9e7f-0a1b2c3d4e5f' }, googleAnalytics: { measurementId: GA_ID } }, ...(consent ? { privacyConsent: true } : {}) };
  return applyOperations(createStarterState('blank', 'Riverside Studio', false), [op as EditOperation]).state;
}

const words = builtInVisitorText('en') as Record<string, string>;
const plain = (svelte: string) => svelte.replace(/ lang=\{textLang\('\w+'\)\}/g, '').replace(/\{text\(\)\.(\w+)\}/g, (_, k: string) => words[k]);
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/** The links a page has: counted under a name, under their words in every form they come in, and not at all. */
const LINKS = `<p><a id="named" href="${AWAY}/book" data-click-event="Book a call">Book now</a></p>
<p><a id="words" href="${AWAY}/guide" data-click-event="">Read   the
 guide</a></p>
<p><a id="split-a" href="${AWAY}/deal" data-click-event=""><strong>Big</strong></a><a href="${AWAY}/deal" data-click-event=""> </a><a id="split-b" href="${AWAY}/deal" data-click-event=""><em>deal</em></a> <a id="other" href="${AWAY}/deal" data-click-event="Other">x</a></p>
<p><a id="spaced-a" href="${AWAY}/menu" data-click-event="">Lunch</a> <!-- a marker --> <a id="spaced-b" href="${AWAY}/menu" data-click-event=""><b>menu</b></a></p>
<p><a id="picture" href="${AWAY}/pic" data-click-event=""><img alt="Our menu" src="${PIXEL}" width="20" height="20"></a>
<a id="file" href="${AWAY}/files/menu.pdf" download="menu.pdf" data-click-event=""><img alt="" src="${PIXEL}" width="20" height="20"></a>
<a id="host" href="${AWAY}/x" data-click-event=""><img alt="" src="${PIXEL}" width="20" height="20"></a>
<a id="aria" href="${AWAY}/y" data-click-event="" aria-label="Instagram"><svg width="20" height="20"><rect width="20" height="20"/></svg></a></p>
<p><a id="plain" href="${AWAY}/plain">Plain</a> <a id="tab" href="${AWAY}/tab" target="_blank" data-click-event="New tab">Tab</a></p>
<div onclick="event.stopPropagation()"><a id="stopped" href="${AWAY}/stopped" data-click-event="Stopped">Stopped</a></div>
<p><a id="routed" href="${AWAY}/routed" data-click-event="Routed">Routed</a></p>
<script>document.getElementById('routed').addEventListener('click', (e) => e.preventDefault());</script>`;

const page = (head: string, consent: boolean) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title>${consent ? `<style>${CONSENT_CSS}</style>` : ''}\n${head}</head><body>${consent ? plain(CONSENT_BANNER) : ''}<main id="main">${LINKS}</main>${consent ? plain(CONSENT_SETTINGS) : ''}</body></html>`;

/** Each service's script, as the page loads it, reporting what it is asked to record (and counting itself ready). */
const STUBS: Record<string, string> = {
  'https://cdn.usefathom.com/': `window.fathom = { trackEvent: (name) => window.soSent('fathom', name) }; window.ready = (window.ready || 0) + 1;`,
  'https://plausible.io/': `(() => { const q = (window.plausible && window.plausible.q) || []; window.plausible = (name, o) => window.soSent('plausible', name, o && o.props && o.props.url); q.forEach((a) => window.plausible(...a)); window.ready = (window.ready || 0) + 1; })();`,
  'https://cloud.umami.is/': `window.umami = { track: (name, data) => window.soSent('umami', name, data && data.url) }; window.ready = (window.ready || 0) + 1;`,
  'https://www.googletagmanager.com/': `(() => { const push = dataLayer.push.bind(dataLayer); dataLayer.push = (a) => { if (a && a[0] === 'event') window.soSent('ga', a[1], a[2] && a[2].link_url, a[2] && a[2].send_to); return push(a); }; window.ready = (window.ready || 0) + 1; })();`
};

describe.skipIf(!browserInstalled)('counted links on the published website', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  let sent: unknown[][];
  let errors: string[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    sent = [];
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  /**
   * The page of `state`'s site. `away` answers the links' own site: a page to go to, or nothing (204, so the tab stays
   * where it is). `scripts` answers the services': at once, slowly, or not at all.
   */
  const open = async (state: ProjectState, options: { away?: 'page' | 'stay'; scripts?: 'ready' | 'slow' | 'blocked'; head?: string } = {}) => {
    context = await browser.newContext({ viewport: { width: 800, height: 900 } });
    context.setDefaultTimeout(5_000);
    await context.exposeBinding('soSent', (_source, ...args: unknown[]) => void sent.push(args));
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(`${SITE}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: page(options.head ?? publishedHead(state), !!state.site.privacyConsent) }));
    await context.route(`${AWAY}/**`, (route) => (options.away === 'page' ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Away</title><p>Away</p>' }) : route.fulfill({ status: 204 })));
    for (const [origin, body] of Object.entries(STUBS))
      await context.route(`${origin}**`, async (route) => {
        if (options.scripts === 'blocked') return route.abort();
        if (options.scripts === 'slow') await new Promise((done) => setTimeout(done, 4_000));
        await route.fulfill({ contentType: 'text/javascript', body }).catch(() => {});
      });
    // A deferred script holds the page's load events back while it loads, never what a visitor can click.
    if (options.scripts) await tab.goto(`${SITE}/`, { waitUntil: 'commit' }), await tab.waitForSelector('#named');
    else await tab.goto(`${SITE}/`, { waitUntil: 'load' });
  };
  const ready = () => tab.waitForFunction(() => (window as { ready?: number }).ready === 4);
  const named = (service = 'fathom') => sent.filter((s) => s[0] === service).map((s) => s[1]);
  /** What a click on `selector` records in Fathom, once it has. */
  const clicked = async (selector: string, how: Parameters<Page['click']>[1] = {}) => {
    const before = named().length;
    await tab.click(selector, how);
    await expect.poll(() => named().length).toBeGreaterThan(before);
    return named().slice(before);
  };

  it('records one event in each added service for a click on a counted link, under its name, and the browser still follows it', async () => {
    await open(site(), { away: 'page' });
    await ready();
    await Promise.all([tab.waitForURL(`${AWAY}/book`), tab.click('#named')]);
    await expect.poll(() => sent.length).toBe(4);
    expect(sent.sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
      ['fathom', 'Book a call'],
      ['ga', 'Book_a_call', `${AWAY}/book`, GA_ID],
      ['plausible', 'Book a call', `${AWAY}/book`],
      ['umami', 'Book a call', `${AWAY}/book`]
    ]);
  });

  it('names a link with no name of its own by its words as a visitor reads them, all of them when bold or italic split it', async () => {
    await open(site());
    await ready();
    expect(await clicked('#words')).toEqual(['Read the guide']);
    expect(await clicked('#split-b')).toEqual(['Big deal']);
    expect(await clicked('#split-a')).toEqual(['Big deal']);
    expect(await clicked('#spaced-b')).toEqual(['Lunch menu']);
    expect(await clicked('#other')).toEqual(['Other']);
    // A link with no words: what names it, its picture's description, the file it downloads, the site it goes to.
    expect(await clicked('#aria')).toEqual(['Instagram']);
    expect(await clicked('#picture')).toEqual(['Our menu']);
    expect(await clicked('#file')).toEqual(['menu.pdf']);
    expect(await clicked('#host')).toEqual(['away.test']);
    // Google Analytics takes a name of its own kind.
    expect(named('ga')).toEqual(['Read_the_guide', 'Big_deal', 'Big_deal', 'Lunch_menu', 'Other', 'Instagram', 'Our_menu', 'menu_pdf', 'away_test']);
  });

  it('counts the middle button, Enter, a held key, a new tab and a click the page stops or takes over, and nothing else, once however often it is in the page', async () => {
    const state = site();
    await open(state, { head: `${publishedHead(state)}\n${linkEventsScript(state.site)}` });
    await ready();
    expect(await clicked('#named', { button: 'middle' })).toEqual(['Book a call']);
    expect(await clicked('#named', { modifiers: ['ControlOrMeta'] })).toEqual(['Book a call']);
    expect(await clicked('#tab')).toEqual(['New tab']);
    expect(await clicked('#stopped')).toEqual(['Stopped']);
    expect(await clicked('#routed')).toEqual(['Routed']);
    const before = named().length;
    await tab.focus('#named');
    await tab.keyboard.press('Enter');
    await expect.poll(() => named().length).toBe(before + 1);
    // Neither a link that is not counted nor the right button records anything.
    await tab.click('#plain');
    await tab.click('#named', { button: 'right' });
    await tab.waitForTimeout(300);
    expect(named().length).toBe(before + 1);
    // Every service, once each time.
    expect([named('plausible').length, named('umami').length, named('ga').length]).toEqual([before + 1, before + 1, before + 1]);
  });

  it('follows the link at once when the services’ scripts are slow or never load, and nothing fails', async () => {
    for (const scripts of ['slow', 'blocked'] as const) {
      await open(site(), { away: 'page', scripts });
      const at = Date.now();
      await Promise.all([tab.waitForURL(`${AWAY}/book`), tab.click('#named')]);
      expect(Date.now() - at, scripts).toBeLessThan(2_000);
      expect(sent, scripts).toEqual([]);
      await context.close();
    }
  });

  it('records nothing on a site that asks until the visitor accepts, and nothing waits to be sent', async () => {
    const state = site(true);
    await open(state);
    const quiet = async () => {
      await tab.click('#named');
      await tab.waitForTimeout(300);
      expect(sent).toEqual([]);
      // No service's queue was started for it, to send once it loads.
      expect(await tab.evaluate(() => [typeof (window as { plausible?: unknown }).plausible, typeof (window as { dataLayer?: unknown }).dataLayer])).toEqual(['undefined', 'undefined']);
    };
    await quiet();
    await tab.getByRole('button', { name: 'Reject' }).click();
    await quiet();
    await context.close();
    await open(state);
    await tab.getByRole('button', { name: 'Accept' }).click();
    await ready();
    expect(await clicked('#named')).toEqual(['Book a call']);
    await expect.poll(() => sent.length).toBe(4);
  });
});

describe.skipIf(!browserInstalled)('counted links in the Posts writer', { timeout: 30_000 }, () => {
  let browser: Browser;
  let tab: Page;
  let script = '';
  const state = {
    pages: { about: { id: 'about', route: '/about/' } },
    collections: { posts: { settings: { id: 'posts', name: 'Posts', route: '/posts/' }, entries: {} } },
    assets: { assets: {} },
    site: { pageOrder: ['about'] }
  };

  beforeAll(async () => {
    const out = (await build({
      configFile: false,
      logLevel: 'silent',
      resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'runtime'].map((d) => [`@${d}`, resolve(`src/${d}`)])) },
      build: { write: false, minify: false, lib: { entry: resolve('src/renderer/src/lib/post-dom.ts'), formats: ['iife'], name: 'postDom' } }
    })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
    script = (Array.isArray(out) ? out[0] : out).output[0].code;
    browser = await chromium.launch({ headless: true });
    tab = await browser.newPage();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it('shows the mark on each anchor, reads it back, and reads whatever the link dialog leaves on the anchor', async () => {
    const shop = { type: 'url' as const, target: 'https://shop.example/', count: { event: 'Shop' } };
    const guide = { type: 'url' as const, target: 'https://guide.example/', count: {} };
    const body: RichText = [{ type: 'p', spans: [{ text: 'See ' }, { text: 'the shop', link: shop }, { text: ', ' }, { text: 'Read', strong: true, link: guide }, { text: 'me', em: true, link: guide }, { text: ' or ' }, { text: 'about', link: { type: 'page', target: 'about' } }] }];
    await tab.setContent(`<!doctype html><div id="body" contenteditable="true"></div><script>${script}</script><script>window.state = ${JSON.stringify(state)}; postDom.renderArticle(document.getElementById('body'), ${JSON.stringify(body)}, window.state, null);</script>`);
    const read = () => tab.evaluate<RichText>(`postDom.readArticle(document.getElementById('body'), window.state)`);
    expect(await tab.evaluate(() => [...document.querySelectorAll('#body a')].map((a) => a.getAttribute('data-click-event')))).toEqual(['Shop', '', '', null]);
    expect(await read()).toEqual(body);
    // The dialog takes the count off one, and names another.
    await tab.evaluate(() => {
      const [a, b, c] = document.querySelectorAll('#body a');
      a.removeAttribute('data-click-event');
      b.setAttribute('data-click-event', ' Guide ');
      c.setAttribute('data-click-event', ' Guide ');
    });
    const named = { ...guide, count: { event: 'Guide' } };
    expect(await read()).toEqual([{ type: 'p', spans: [{ text: 'See ' }, { text: 'the shop', link: { type: 'url', target: 'https://shop.example/' } }, { text: ', ' }, { text: 'Read', strong: true, link: named }, { text: 'me', em: true, link: named }, { text: ' or ' }, { text: 'about', link: { type: 'page', target: 'about' } }] }]);
  });
});
