/**
 * Clicky (#5764) on the published website, in a real headless Chromium: the published head, the consent banner as the
 * layout writes it, and a stand-in for Clicky's script that does what the real one (static.getclicky.com/101.js, December
 * 2026) does where the website meets it: it reports the page 200 ms after it has run, with `clicky_custom`'s address and
 * title ahead of the page's own; follows history.pushState and popstate unless told not to; asks for its heatmap files
 * at an address of Clicky's own; records clicks off the site once its server's answer says so; and keeps the cookies that
 * answer gives. The real one also drops a report that repeats the last one of its type within three seconds, which this one
 * sends, so a page told twice shows. What is checked is what would reach Clicky, and the cookies left behind. Its real script is walked by tests/e2e/published-analytics.ts.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { publishedHead } from '@generator/index';
import { CONSENT_BANNER, CONSENT_CSS, CONSENT_SETTINGS } from '@generator/privacy-consent';
import { FORM_SUBMITTED_EVENT, PAGE_CHANGE_EVENT } from '@shared/integrations';
import { builtInVisitorText } from '@shared/visitor-text';

const browserInstalled = existsSync(chromium.executablePath());
/** A www host, as Clicky's script sets its cookies on the domain above it. */
const SITE = 'http://www.clicky.test';
const ID = '101234567';
const SCRIPT = `https://static.getclicky.com/${ID}.js`;

const CODE = `var clicky = new (function () {
  const c = this, custom = window.clicky_custom || {};
  c.get_href = () => {
    const href = custom.href || location.pathname + location.search;
    return /utm_campaign/i.test(location.hash) ? href + (location.search ? '&' : '?') + location.hash.slice(1) : href;
  };
  c.inject = (src, type) => {
    if (type === 'beacon') return void fetch(src, { keepalive: true, credentials: 'include' }).then((r) => r.json()).then((r) => c.jsonfun(r)).catch(() => {});
    document.head.append(Object.assign(document.createElement('script'), { src }));
  };
  c.set_cookie = (name, value) => {
    if (!custom.cookies_disable) document.cookie = name + '=' + value + '; path=/; domain=.' + location.hostname.replace(/^www\\./, '') + '; max-age=3600';
  };
  c.jsonfun = (r) => {
    Object.entries(r.c || {}).forEach(([k, v]) => c.set_cookie(k, v));
    Object.keys(r.f || {}).forEach((k) => c[k]());
  };
  c.beacon = (type, q) => {
    c.inject('https://in.getclicky.com/in.php?site_id=${ID}&type=' + type + q, 'beacon');
  };
  const at = (href, title) => '&href=' + encodeURIComponent(href) + '&title=' + encodeURIComponent(title || '');
  c.pageview = () => c.beacon('pageview', at(c.get_href(), custom.title || document.title));
  c.log = (href, title, type) => c.beacon(type || 'click', at(type === 'pageview' ? href.replace(/^https?:\\/\\/[^/]+/, '') : href, title));
  c.goal = (name) => c.beacon('goal', '&goal[name]=' + encodeURIComponent(name));
  const outbound = (e) => c.log(e.target.href, e.target.text, 'outbound');
  c.advanced = () => document.querySelectorAll('a[href^="http"]').forEach((a) => a.host !== location.host && a.addEventListener('mousedown', outbound));
  setTimeout(() => {
    if (/^#_heatmap/.test(location.hash)) c.inject('//static.getclicky.com/inc/javascript/heatmap.js');
    if (!custom.pageview_disable) c.pageview();
    if (custom.history_disable) return;
    const push = history.pushState;
    history.pushState = function () { push.apply(history, arguments); setTimeout(c.pageview, 250); };
    addEventListener('popstate', (e) => e.state && setTimeout(c.pageview, 250));
  }, 200);
})();`;

const site = (consent: boolean): ProjectState =>
  applyOperations(createStarterState('blank', 'Riverside Studio', false), [
    { type: 'site.update', privacyConsent: consent, integrations: { clicky: { siteId: ID } } }
  ]).state;

const words = builtInVisitorText('en') as Record<string, string>;
const plain = (svelte: string) =>
  svelte.replace(/ lang=\{textLang\('\w+'\)\}/g, '').replace(/\{text\(\)\.(\w+)\}/g, (_, k: string) => words[k]);
/** A page that keeps the visitor (an unsent form, say) when a withdrawal reloads it. */
const STAYS = `<script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>`;
/** Its title comes after the head's tags, as Svelte writes it. */
const page = (head: string, body: string, banner: boolean) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${CONSENT_CSS}</style>\n${head}\n<title>Home</title></head><body>${body}\n${banner ? plain(CONSENT_BANNER) : ''}\n<main id="main"><h1>Riverside</h1><a href="https://away.test/book" target="_blank" data-siteorigin-event="Book">Book a table</a></main>\n${banner ? plain(CONSENT_SETTINGS) : ''}</body></html>`;

describe.skipIf(!browserInstalled)('Clicky on the published website', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  /** What reached Clicky, in order: each report's type and what it is about, and any other file asked for. */
  let sent: string[];
  let loads: number;
  let errors: string[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    sent = [];
    loads = 0;
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const wait = (ms = 0) => new Promise((done) => setTimeout(done, ms));
  /** Opens a page; Clicky's script arrives `delay` ms after it is asked for, and each report is answered after `answer` ms. */
  const open = async (options: { consent?: boolean; delay?: number; answer?: number; body?: string; path?: string } = {}) => {
    const consent = options.consent ?? false;
    const html = page(publishedHead(site(consent)), options.body ?? '', consent);
    context = await browser.newContext();
    context.setDefaultTimeout(5_000);
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(`${SITE}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
    await context.route(/^https:\/\//, async (route) => {
      const url = new URL(route.request().url());
      if (url.host === 'away.test') return route.fulfill({ contentType: 'text/html', body: 'Away' });
      if (url.href === SCRIPT) {
        loads++;
        await wait(options.delay);
        return route.fulfill({ contentType: 'text/javascript', body: CODE }).catch(() => {});
      }
      const p = url.searchParams;
      if (url.pathname !== '/in.php') {
        sent.push(url.href);
        return route.abort();
      }
      sent.push(`${p.get('type')} ${p.get('goal[name]') ?? `${p.get('href')} ${p.get('title')}`}`);
      await wait(options.answer);
      return route
        .fulfill({
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': SITE, 'access-control-allow-credentials': 'true' },
          body: JSON.stringify({ c: { _jsuid: '7', [`_heatmaps_g2g_${ID}`]: 'no' }, f: { advanced: 1 } })
        })
        .catch(() => {});
    });
    await tab.goto(`${SITE}${options.path ?? '/'}`, { waitUntil: options.delay ? 'commit' : 'load' });
    await tab.locator('h1').waitFor();
  };
  const settle = () => tab.waitForTimeout(700);
  const accept = () => tab.getByRole('button', { name: 'Accept' }).click();
  const reject = async () => {
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await tab.getByRole('button', { name: 'Reject' }).click();
  };
  /** Takes the visitor's yes back in a page that stays. */
  const rejectAndStay = async () => {
    const stayed = tab.waitForEvent('dialog').then((dialog) => dialog.dismiss());
    await reject();
    await stayed;
  };
  /** Says a page has changed, as the layout does once it is in place. */
  const tell = (title: string) =>
    tab.evaluate(`(() => {
      document.title = ${JSON.stringify(title)};
      dispatchEvent(new CustomEvent(${JSON.stringify(PAGE_CHANGE_EVENT)}, { detail: { url: location.href, title: document.title } }));
    })()`);
  /** Moves to another page without a reload, as SvelteKit's router does. */
  const move = async (path: string, title: string) => {
    await tab.evaluate(`history.pushState({ 'sveltekit:history': 1 }, '', ${JSON.stringify(path)})`);
    await tell(title);
  };
  /** Sends a form as a theme's form says it was sent, and how many reports the page after it would wait for. */
  const sendForm = () =>
    tab.evaluate(`new Promise((done) => {
      const waits = [];
      document.dispatchEvent(new CustomEvent(${JSON.stringify(FORM_SUBMITTED_EVENT)}, {
        detail: { form: 'contact', email: 'visitor@example.com', waitUntil: (p) => waits.push(p) }
      }));
      Promise.all(waits).then(() => done(waits.length));
    })`);
  const cookies = async () => (await context.cookies()).map((c) => c.name).sort();

  it('reports the first page, each page moved to and Back once, and an anchor never', async () => {
    await open({ path: '/?q=oak' });
    await expect.poll(() => sent).toEqual(['pageview /?q=oak Home']);
    await settle();
    await move('/about/', 'About');
    await move('/contact/?a=1#top', 'Contact');
    await tab.evaluate(`history.pushState({ 'sveltekit:history': 2 }, '', '#hours')`);
    await tab.goBack();
    await settle();
    await tab.goBack();
    await tell('About');
    await settle();
    expect(sent).toEqual(['pageview /?q=oak Home', 'pageview /about/ About', 'pageview /contact/?a=1 Contact', 'pageview /about/ About']);
  });

  it('reports the first page as it was when the visitor moves on before its script has loaded, then each page after it', async () => {
    await open({ delay: 800 });
    await move('/about/', 'About');
    await move('/contact/', 'Contact');
    await expect.poll(() => sent, { timeout: 5_000 }).toHaveLength(3);
    await settle();
    expect(sent).toEqual(['pageview / Home', 'pageview /about/ About', 'pageview /contact/ Contact']);
    // What held the first page's address no longer stands for a later one's.
    expect(await tab.evaluate('[window.clicky.get_href(), window.clicky_custom.title]')).toEqual(['/contact/', undefined]);
  });

  it('records a sent form as a goal, and a counted link off the site as a goal beside Clicky’s own one outbound click', async () => {
    await open();
    await expect.poll(() => sent).toHaveLength(1);
    await settle();
    expect(await sendForm()).toBe(1);
    const opened = context.waitForEvent('page');
    await tab.getByRole('link', { name: 'Book a table' }).click();
    await (await opened).close();
    await settle();
    expect(sent.slice(1).sort()).toEqual(['goal Book', 'goal Form submitted: contact', 'outbound https://away.test/book Book a table']);
  });

  it('loads nothing before the visitor accepts, then reports the page in view', async () => {
    await open({ consent: true });
    await move('/about/', 'About');
    expect(await sendForm()).toBe(0);
    await settle();
    expect([loads, sent, await cookies(), await tab.evaluate('typeof window.clicky_custom')]).toEqual([0, [], [], 'undefined']);
    await accept();
    await expect.poll(() => sent).toEqual(['pageview /about/ About']);
    await settle();
    await move('/contact/', 'Contact');
    await settle();
    expect([loads, sent]).toEqual([1, ['pageview /about/ About', 'pageview /contact/ Contact']]);
  });

  it('expires its cookies on a withdrawal, never a visitor’s opt-out, and reloads without it', async () => {
    await open({ consent: true });
    await accept();
    await expect.poll(cookies).toEqual([`_heatmaps_g2g_${ID}`, '_jsuid']);
    await tab.evaluate(`for (const name of ['_first_pageview', '_custom_data_email', '_no_tracky_${ID}', 'keep'])
      document.cookie = name + '=1; path=/; domain=.clicky.test; max-age=3600'`);
    await Promise.all([tab.waitForEvent('load'), reject()]);
    await settle();
    expect(await cookies()).toEqual([`_no_tracky_${ID}`, 'keep']);
    await move('/about/', 'About');
    await settle();
    expect([loads, sent]).toEqual([1, ['pageview / Home']]);
  });

  it('sends nothing more after a withdrawal in a page that stays, nor keeps a cookie its last answer brings', async () => {
    await open({ consent: true, body: STAYS, answer: 900 });
    await accept();
    await expect.poll(() => sent).toEqual(['pageview / Home']);
    await rejectAndStay();
    await move('/about/', 'About');
    expect(await sendForm()).toBe(0);
    await tab.evaluate(`window.clicky.goal('Own')`);
    await tab.waitForTimeout(1_200);
    expect([sent, await cookies()]).toEqual([['pageview / Home'], []]);
  });

  it('asks Clicky for nothing when its script arrives after a withdrawal in a page that stays', async () => {
    await open({ consent: true, body: STAYS, delay: 1_000, path: '/#_heatmap' });
    await accept();
    await expect.poll(() => loads).toBe(1);
    await move('/about/#_heatmap', 'About');
    await rejectAndStay();
    await expect.poll(() => tab.evaluate('typeof window.clicky?.log')).toBe('function');
    await settle();
    await move('/contact/', 'Contact');
    await settle();
    expect([loads, sent, await cookies()]).toEqual([1, [], []]);
  });
});
