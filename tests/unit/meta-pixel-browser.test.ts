/**
 * The Meta Pixel (#5787) on the published website, in a real headless Chromium: the published head of a site that asks
 * for consent, its banner as the layout writes it, and a stand-in for Meta's code that reads the pixel's queue, its
 * switches and its consent as the real one does (checked against fbevents.js 2.9.447). Nothing loads before the visitor
 * accepts Marketing, Analytics alone included; then the page they are on is counted once, each page moved to without a
 * reload once more, a sent form is a Lead named by the form alone, and a withdrawal revokes it, drops what still waits
 * for it, and clears its cookies and storage before the page reloads without it.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { publishedHead } from '@generator/index';
import { CONSENT_CSS, CONSENT_PURPOSES_BANNER, CONSENT_PURPOSES_CSS, CONSENT_SETTINGS } from '@generator/privacy-consent';
import { FORM_SUBMITTED_EVENT, META_SCRIPT, PAGE_CHANGE_EVENT } from '@shared/integrations';
import { builtInVisitorText } from '@shared/visitor-text';

const browserInstalled = existsSync(chromium.executablePath());
/** A www host, as Meta's code sets its cookies on the domain above it. */
const SITE = 'http://www.meta.test';
const ID = '1234567890123456';

/**
 * Meta's code as its own behaves (connect.facebook.net/en_US/fbevents.js, 2.9.447). It takes each call waiting on the
 * queue, then each as it is made, but while the pixel's settings load (`SETTINGS` ms after init) or consent is revoked
 * it puts every call but a `consent` back on the queue. Unless the page turns it off, it counts each change of address
 * itself; a PageView after the first is dropped unless the page allows it; a page brought back whole it counts whatever
 * the page says; and, unless the page opts out, it sends what the visitor typed, hashed, with each event. What it sends
 * is noted with the page it was sent from, in the tab's session, so it is still there after a reload.
 */
const CODE = `(() => {
  const SETTINGS = 300;
  const note = (c) => sessionStorage.setItem('meta', JSON.stringify([...JSON.parse(sessionStorage.getItem('meta') || '[]'), c]));
  const fbq = window.fbq, locks = new Set(), out = new Set();
  let pixel = null, seen = false;
  const send = (name, data) => {
    const typed = out.has('AutomaticMatching') ? '' : [...document.querySelectorAll('input')].map((i) => i.value).join('');
    note([name, location.pathname, ...(data ? [data] : []), ...(typed ? ['typed: ' + typed] : [])]);
  };
  const drain = () => { if (!locks.size) for (const c of fbq.queue.splice(0)) take(...c); };
  const take = (...args) => {
    const [command, a, b, c] = args;
    if (command === 'consent') {
      note(['consent', a]);
      if (a === 'revoke') locks.add('consent'); else locks.delete('consent'), drain();
      return;
    }
    if (locks.size) return void fbq.queue.push(args);
    if (command === 'set' && a === 'autoConfig' && b === false) out.add('AutomaticSetup');
    if (command === 'optOut') out.add(b);
    if (command === 'init') {
      pixel = a;
      for (const name of ['_fbp', '_fbc']) document.cookie = name + '=fb.1.1; path=/; domain=.meta.test; max-age=3600';
      localStorage.setItem('multiFbc', '1');
      localStorage.setItem('lastExternalReferrer', 'empty');
      locks.add('settings');
      setTimeout(() => (locks.delete('settings'), drain()), SETTINGS);
    }
    if (command !== 'track' || !pixel) return;
    if (a === 'PageView') {
      if (seen && !fbq.allowDuplicatePageViews) return;
      seen = true;
    }
    send(a, b);
  };
  fbq.callMethod = take;
  const automatic = () => (locks.size ? fbq.queue.push(['track', 'PageView']) : pixel && send('PageView'));
  if (fbq.disablePushState !== true)
    for (const method of ['pushState', 'replaceState']) {
      const own = history[method];
      history[method] = function (...args) { own.apply(this, args); automatic(); };
    }
  addEventListener('pageshow', (e) => e.persisted && automatic());
  addEventListener('click', (e) => e.target.closest?.('button') && !out.has('AutomaticSetup') && pixel && send('SubscribedButtonClick'));
  drain();
})();`;

function site(): ProjectState {
  return applyOperations(createStarterState('blank', 'Riverside Studio', false), [
    { type: 'site.update', privacyConsent: true, integrations: { metaPixel: { pixelId: ID } } }
  ]).state;
}

const words = builtInVisitorText('en') as Record<string, string>;
const plain = (svelte: string) =>
  svelte.replace(/ lang=\{textLang\('\w+'\)\}/g, '').replace(/\{text\(\)\.(\w+)\}/g, (_, k: string) => words[k]);
/** A page that keeps the visitor (an unsent form, say) when a withdrawal reloads it. */
const STAYS = `<script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>`;
const page = (head: string, body = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title><style>${CONSENT_CSS}${CONSENT_PURPOSES_CSS}</style>\n${head}\n</head><body>${body}\n${plain(CONSENT_PURPOSES_BANNER)}\n<main id="main"><h1>Riverside</h1></main>\n${plain(CONSENT_SETTINGS)}</body></html>`;

describe.skipIf(!browserInstalled)('the Meta Pixel on the published website', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  let head: string;
  let loads: number;
  let errors: string[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    head = publishedHead(site());
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    loads = 0;
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  /** Opens the home page; Meta's code arrives `delay` ms after it is asked for. */
  const open = async (options: { delay?: number; body?: string } = {}) => {
    context = await browser.newContext();
    context.setDefaultTimeout(5_000);
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(`${SITE}/**`, (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: page(head, options.body) })
    );
    await context.route(META_SCRIPT, async (route) => {
      loads++;
      if (options.delay) await new Promise((done) => setTimeout(done, options.delay));
      await route.fulfill({ contentType: 'text/javascript', body: CODE }).catch(() => {});
    });
    // Nothing else reaches Meta.
    await context.route(/^https:\/\/(?!connect\.facebook\.net\/en_US\/fbevents\.js$)/, (route) => route.abort());
    await tab.goto(`${SITE}/`, { waitUntil: 'load' });
  };
  const calls = () => tab.evaluate<unknown[][]>(`JSON.parse(sessionStorage.getItem('meta') || '[]')`);
  const settle = () => tab.waitForTimeout(400);
  const answer = async (boxes: { Analytics?: boolean; Marketing?: boolean }) => {
    if ((await tab.getByRole('button', { name: 'Save choices' }).isVisible()) === false)
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
    for (const [name, on] of Object.entries(boxes)) await tab.getByRole('checkbox', { name, exact: true }).setChecked(on);
    await tab.getByRole('button', { name: 'Save choices' }).click();
  };
  /** Moves to another page without a reload, as SvelteKit's router does, and tells of it as the layout does. */
  const move = (path: string) =>
    tab.evaluate(`(() => {
      history.pushState({}, '', ${JSON.stringify(path)});
      dispatchEvent(new CustomEvent(${JSON.stringify(PAGE_CHANGE_EVENT)}, { detail: { url: location.href, title: document.title } }));
    })()`);
  const cookies = () => tab.evaluate<string[]>(`document.cookie.split('; ').filter(Boolean).map((c) => c.split('=')[0]).sort()`);

  const lead = (form: string) =>
    tab.evaluate(
      `document.dispatchEvent(new CustomEvent(${JSON.stringify(FORM_SUBMITTED_EVENT)}, { detail: { form: ${JSON.stringify(form)} } }))`
    );

  it('loads nothing before Marketing is accepted, Analytics alone included, then counts the page in view once', async () => {
    await open();
    await settle();
    expect([loads, await calls(), await tab.evaluate('typeof window.fbq')]).toEqual([0, [], 'undefined']);
    await answer({ Analytics: true });
    await settle();
    expect([loads, await calls(), await tab.evaluate('typeof window.fbq')]).toEqual([0, [], 'undefined']);
    // A page moved to and a form sent before then tell it nothing either.
    await move('/about/');
    await lead('contact');
    await answer({ Marketing: true });
    await expect.poll(calls).toEqual([['PageView', '/about/']]);
    await settle();
    expect([loads, (await calls()).length]).toEqual([1, 1]);
    expect(await tab.locator('noscript').count()).toBe(0);
  });

  it('counts each page moved to without a reload once, one moved to while its code loads included, and a page brought back whole', async () => {
    await open({ delay: 600 });
    await tab.getByRole('button', { name: 'Accept all' }).click();
    // Moved on while Meta's code is still loading: the PageView waiting on the queue counts the page then in view, once.
    await move('/about/');
    await expect.poll(calls).toEqual([['PageView', '/about/']]);
    await move('/contact/');
    // An address rewritten in place, as SvelteKit's router does, is no new page.
    await tab.evaluate(`history.replaceState({}, '', '/contact/#map')`);
    await move('/');
    await expect.poll(calls).toEqual([
      ['PageView', '/about/'],
      ['PageView', '/contact/'],
      ['PageView', '/']
    ]);
    // Shown again from the back-forward cache: Meta's code counts it, and nothing else does.
    await tab.evaluate(`dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`);
    await settle();
    expect((await calls()).slice(3)).toEqual([['PageView', '/']]);
  });

  it('records a sent form as a Lead named by the form, never with what the visitor typed', async () => {
    await open({ body: '<form><input name="email" value="visitor@example.com"></form>' });
    await tab.getByRole('button', { name: 'Accept all' }).click();
    await expect.poll(calls).toHaveLength(1);
    const reported = await tab.evaluate(`new Promise((done) => {
      const waits = [];
      document.dispatchEvent(new CustomEvent(${JSON.stringify(FORM_SUBMITTED_EVENT)}, {
        detail: { form: 'contact', email: 'visitor@example.com', fields: { message: 'Hello' }, waitUntil: (p) => waits.push(p) }
      }));
      Promise.all(waits).then(() => done(waits.length));
    })`);
    expect(reported).toBe(1);
    expect(await calls()).toEqual([
      ['PageView', '/'],
      ['Lead', '/', { content_name: 'contact' }]
    ]);
  });

  it('holds a form going on to another page until its Lead has left, while the pixel’s settings still load', async () => {
    await open();
    await tab.getByRole('button', { name: 'Accept all' }).click();
    await tab.waitForFunction('window.fbq?.callMethod && window.fbq.queue.length > 0', undefined, { polling: 10 });
    const sent = await tab.evaluate(`new Promise((done) => {
      const waits = [];
      document.dispatchEvent(new CustomEvent(${JSON.stringify(FORM_SUBMITTED_EVENT)}, { detail: { form: 'contact', waitUntil: (p) => waits.push(p) } }));
      Promise.all(waits).then(() => done(JSON.parse(sessionStorage.getItem('meta') || '[]')));
    })`);
    expect(sent).toEqual([
      ['PageView', '/'],
      ['Lead', '/', { content_name: 'contact' }]
    ]);
  });

  it('revokes it on a withdrawal, clears its cookies and storage, and reloads without it', async () => {
    await open();
    await tab.getByRole('button', { name: 'Accept all' }).click();
    await expect.poll(calls).toHaveLength(1);
    // Its cookies as its code sets them, another it names, and another app's.
    await tab.evaluate(`(() => {
      document.cookie = '_fbleid=1; path=/; domain=.meta.test; max-age=3600';
      document.cookie = 'keep=1; path=/; max-age=3600';
      for (const key of ['fbcEbpOrigin', 'lastExternalReferrerTime', 'keep']) localStorage.setItem(key, '1');
      sessionStorage.setItem('_fbq_rc_${ID}', '1');
    })()`);
    await move('/about/');
    await expect.poll(calls).toHaveLength(2);
    expect(await cookies()).toEqual(['_fbc', '_fbleid', '_fbp', 'keep']);
    await Promise.all([tab.waitForEvent('load'), answer({ Marketing: false })]);
    await settle();
    expect((await calls()).slice(2)).toEqual([['consent', 'revoke']]);
    expect(await cookies()).toEqual(['keep']);
    expect(
      await tab.evaluate(
        `['multiFbc', 'fbcEbpOrigin', 'lastExternalReferrer', 'lastExternalReferrerTime'].map((key) => localStorage.getItem(key)).concat(sessionStorage.getItem('_fbq_rc_${ID}'), localStorage.getItem('keep'))`
      )
    ).toEqual([null, null, null, null, null, '1']);
    expect([loads, await tab.evaluate('typeof window.fbq')]).toEqual([1, 'undefined']);
  });

  it('sends nothing after a withdrawal in a page that stays, whether its code had loaded or not', async () => {
    for (const delay of [0, 1000]) {
      await open({ delay, body: STAYS });
      await tab.getByRole('button', { name: 'Accept all' }).click();
      if (delay) await expect.poll(() => tab.evaluate('window.fbq?.queue?.length')).toBeGreaterThan(0);
      else await expect.poll(calls).toHaveLength(1);
      const stayed = tab.waitForEvent('dialog').then((dialog) => dialog.dismiss());
      await answer({ Marketing: false });
      await stayed;
      const before = delay ? 0 : 1;
      await move('/about/');
      await tab.evaluate(`dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`);
      await lead('contact');
      await expect.poll(async () => (await calls()).slice(before), { timeout: 3_000 }).toEqual([['consent', 'revoke']]);
      await settle();
      expect((await calls()).slice(before), `delay ${delay}`).toEqual([['consent', 'revoke']]);
      expect(await cookies()).toEqual([]);
      if (!delay) await context.close();
    }
  });
});
