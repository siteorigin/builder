/**
 * The LinkedIn Insight Tag (#5788) on the published website, in a real headless Chromium: the published head of a site that
 * asks for consent, its banner as the layout writes it, and a stand-in for LinkedIn's code that does what a trace of the
 * real one (insight.min.js, December 2026) showed: it takes the calls waiting on lintrk.q, reports the page load to
 * /collect itself, and once that report settles follows history, reporting a page visit to /wa/ for the page it is on and
 * for each new address after it, with the time spent on the last. What is checked is what would reach LinkedIn. Nothing
 * loads before the visitor accepts Marketing, Analytics alone included; then each page is reported once (the layout's
 * page-change event adds none), a sent form is its conversion alone, and a withdrawal drops what waits, keeps the tag from
 * sending more wherever it had got to, and clears its cookies and storage before the page reloads without it.
 */
import { existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { publishedHead } from '@generator/index';
import { CONSENT_CSS, CONSENT_PURPOSES_BANNER, CONSENT_PURPOSES_CSS, CONSENT_SETTINGS } from '@generator/privacy-consent';
import { FORM_SUBMITTED_EVENT, LINKEDIN_SCRIPT, PAGE_CHANGE_EVENT } from '@shared/integrations';
import { builtInVisitorText } from '@shared/visitor-text';

const browserInstalled = existsSync(chromium.executablePath());
/** A www host, as LinkedIn's code sets its cookies on the domain above it. */
const SITE = 'http://www.li.test';
const ID = '1234567';
const CONVERSION = 87654321;

/**
 * LinkedIn's code, as far as the website meets it: see above. `ORIBILI` is where the real one keeps its state, and reads
 * whether it has started and whether to report the time spent.
 */
const CODE = `(() => {
  const ids = () => [...new Set(window._linkedin_data_partner_ids || [])];
  const query = new URLSearchParams(location.search);
  for (const name of ['li_fat_id', 'li_giant']) if (query.get(name)) document.cookie = name + '=' + query.get(name) + '; path=/; domain=li.test; max-age=3600';
  if (!localStorage.getItem('li_adsId')) localStorage.setItem('li_adsId', 'browser-id');
  const waiting = window.lintrk?.q || [];
  window.lintrk = (command = 'track', params = {}) => {
    const image = new Image();
    image.onload = () => params.commandCallback?.(true);
    image.onerror = () => params.commandCallback?.(false);
    image.src = 'https://px.ads.linkedin.com/collect?pid=' + ids().join(',') + (params.conversion_id ? '&conversionId=' + params.conversion_id : '') + '&url=' + encodeURIComponent(location.href);
  };
  waiting.forEach((call) => window.lintrk(...call));
  const start = () => {
    const own = (window.ORIBILI = window.ORIBILI || {});
    if (own.scriptInitialized) return;
    let on = true, last = null;
    Object.assign(own, { scriptInitialized: true, enableDwellTracking: true, _DEBUG: { disableScript: () => { on = false; } } });
    const post = (body) => fetch('https://px.ads.linkedin.com/wa/', { method: 'POST', body: JSON.stringify({ pids: ids().map(Number), ...body }), keepalive: true }).catch(() => {});
    const visit = () => {
      if (location.href === last) return;
      if (last && own.enableDwellTracking) post({ signalType: 'PAGE_VISIT', signalSubType: 'DWELL', url: '' });
      last = location.href;
      if (on) post({ signalType: 'PAGE_VISIT', url: last });
    };
    for (const method of ['pushState', 'replaceState']) {
      const before = history[method];
      history[method] = function (...args) { before.apply(this, args); visit(); };
    }
    addEventListener('popstate', visit);
    visit();
  };
  window.lintrk('track', { commandCallback: start });
})();`;

function site(conversion = true): ProjectState {
  return applyOperations(createStarterState('blank', 'Riverside Studio', false), [
    {
      type: 'site.update',
      privacyConsent: true,
      integrations: { linkedinInsight: { partnerId: ID, ...(conversion && { conversionId: String(CONVERSION) }) } }
    }
  ]).state;
}

const words = builtInVisitorText('en') as Record<string, string>;
const plain = (svelte: string) =>
  svelte.replace(/ lang=\{textLang\('\w+'\)\}/g, '').replace(/\{text\(\)\.(\w+)\}/g, (_, k: string) => words[k]);
/** A page that keeps the visitor (an unsent form, say) when a withdrawal reloads it. */
const STAYS = `<script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>`;
const page = (head: string, body = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title><style>${CONSENT_CSS}${CONSENT_PURPOSES_CSS}</style>\n${head}\n</head><body>${body}\n${plain(CONSENT_PURPOSES_BANNER)}\n<main id="main"><h1>Riverside</h1></main>\n${plain(CONSENT_SETTINGS)}</body></html>`;
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

describe.skipIf(!browserInstalled)('the LinkedIn Insight Tag on the published website', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  let head: string;
  let tagOnly: string;
  let loads: number;
  /** What reached LinkedIn, in order: page loads and conversions (`load`, `conversion`), page visits and time spent. */
  let sent: string[];
  /** Everything sent, as it was sent. */
  let raw: string[];
  let errors: string[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    head = publishedHead(site());
    tagOnly = publishedHead(site(false));
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    loads = 0;
    sent = [];
    raw = [];
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const wait = (ms?: number) => new Promise((done) => setTimeout(done, ms ?? 0));
  /** Opens the home page; LinkedIn's code arrives `delay` ms after it is asked for, and its page load report settles after `collect` ms. */
  const open = async (options: { delay?: number; collect?: number; body?: string; head?: string; path?: string } = {}) => {
    context = await browser.newContext();
    context.setDefaultTimeout(5_000);
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(`${SITE}/**`, (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: page(options.head ?? head, options.body) })
    );
    // Nothing reaches LinkedIn: its code is the stand-in, and each report is noted and answered here.
    await context.route(/^https:\/\//, async (route) => {
      const url = new URL(route.request().url());
      if (url.href === LINKEDIN_SCRIPT) {
        loads++;
        await wait(options.delay);
        return route.fulfill({ contentType: 'text/javascript', body: CODE }).catch(() => {});
      }
      if (url.origin !== 'https://px.ads.linkedin.com') return route.abort();
      if (url.pathname === '/collect') {
        raw.push(url.href);
        const conversion = url.searchParams.get('conversionId');
        sent.push(`${conversion ? `conversion ${conversion}` : 'load'} ${new URL(url.searchParams.get('url')!).pathname}`);
        await wait(options.collect);
        return route.fulfill({ contentType: 'image/gif', body: GIF }).catch(() => {});
      }
      const body = route.request().postData();
      if (body) {
        const signal = JSON.parse(body.startsWith('{') ? body : gunzipSync(Buffer.from(body, 'base64')).toString());
        raw.push(JSON.stringify(signal));
        sent.push(signal.signalSubType === 'DWELL' ? 'time' : `visit ${new URL(signal.url).pathname}`);
      }
      return route
        .fulfill({
          headers: {
            'access-control-allow-origin': SITE,
            'access-control-allow-credentials': 'true',
            'access-control-allow-headers': 'accept, content-type'
          },
          body: ''
        })
        .catch(() => {});
    });
    await tab.goto(`${SITE}${options.path ?? '/'}`, { waitUntil: 'load' });
  };
  const visits = () => sent.filter((s) => s.startsWith('visit'));
  const settle = () => tab.waitForTimeout(400);
  const answer = async (boxes: { Analytics?: boolean; Marketing?: boolean }) => {
    if ((await tab.getByRole('button', { name: 'Save choices' }).isVisible()) === false)
      await tab.getByRole('button', { name: 'Privacy settings' }).click();
    for (const [name, on] of Object.entries(boxes)) await tab.getByRole('checkbox', { name, exact: true }).setChecked(on);
    await tab.getByRole('button', { name: 'Save choices' }).click();
  };
  const accept = () => tab.getByRole('button', { name: 'Accept all' }).click();
  /** Withdraws Marketing in a page that stays. */
  const withdrawAndStay = async () => {
    const stayed = tab.waitForEvent('dialog').then((dialog) => dialog.dismiss());
    await answer({ Marketing: false });
    await stayed;
  };
  /** Moves to another page without a reload, as SvelteKit's router does, and tells of it as the layout does. */
  const move = async (path: string) => {
    await tab.evaluate(`(() => {
      history.pushState({}, '', ${JSON.stringify(path)});
      history.replaceState({ scroll: 0 }, '', location.href);
      dispatchEvent(new CustomEvent(${JSON.stringify(PAGE_CHANGE_EVENT)}, { detail: { url: location.href, title: document.title } }));
    })()`);
    await tab.waitForTimeout(100);
  };
  /** Sends a form as a theme's form says it was sent, and how many reports the page after it would wait for. */
  const sendForm = () =>
    tab.evaluate(`new Promise((done) => {
      const waits = [];
      document.dispatchEvent(new CustomEvent(${JSON.stringify(FORM_SUBMITTED_EVENT)}, {
        detail: { form: 'contact', email: 'visitor@example.com', fields: { message: 'Hello' }, waitUntil: (p) => waits.push(p) }
      }));
      Promise.all(waits).then(() => done(waits.length));
    })`);
  const cookies = () => tab.evaluate<string[]>(`document.cookie.split('; ').filter(Boolean).map((c) => c.split('=')[0]).sort()`);

  it('loads nothing before Marketing is accepted, Analytics alone included, then reports the page in view once', async () => {
    await open();
    await settle();
    expect([loads, sent, await tab.evaluate('typeof window.lintrk')]).toEqual([0, [], 'undefined']);
    await answer({ Analytics: true });
    await move('/about/');
    expect(await sendForm()).toBe(0);
    await settle();
    expect([loads, sent, await tab.evaluate('typeof window.lintrk')]).toEqual([0, [], 'undefined']);
    await answer({ Marketing: true });
    await expect.poll(() => sent).toEqual(['load /about/', 'visit /about/']);
    await settle();
    expect([loads, sent.length]).toEqual([1, 2]);
    expect(await tab.evaluate('window._linkedin_data_partner_ids')).toEqual([ID]);
  });

  it('has each page moved to without a reload reported exactly once, by its own code', async () => {
    await open();
    await accept();
    await expect.poll(visits).toEqual(['visit /']);
    await move('/about/');
    await move('/contact/');
    await move('/');
    await tab.goBack();
    await expect.poll(visits).toHaveLength(5);
    await settle();
    expect(visits()).toEqual(['visit /', 'visit /about/', 'visit /contact/', 'visit /', 'visit /contact/']);
    // The page load is reported once, by the tag as it starts.
    expect(sent.filter((s) => s.startsWith('load'))).toEqual(['load /']);
  });

  it('records a sent form as its conversion, never with the form’s name or what the visitor typed', async () => {
    await open();
    await accept();
    await expect.poll(visits).toHaveLength(1);
    const started = Date.now();
    expect(await sendForm()).toBe(1);
    // It waits for the tag to say the conversion went, not for its own second to run out.
    expect(Date.now() - started).toBeLessThan(900);
    expect(sent).toEqual(['load /', 'visit /', `conversion ${CONVERSION} /`]);
    expect(raw.join()).not.toMatch(/visitor@example\.com|Hello|contact/);
  });

  it('keeps a conversion for its code while that loads, holding the form up a second at most', async () => {
    await open({ delay: 1500 });
    await accept();
    const started = Date.now();
    expect(await sendForm()).toBe(1);
    expect(Date.now() - started).toBeLessThan(1450);
    expect(sent).toEqual([]);
    await expect.poll(() => sent, { timeout: 3_000 }).toEqual([`conversion ${CONVERSION} /`, 'load /', 'visit /']);
  });

  it('records no form without a conversion ID', async () => {
    await open({ head: tagOnly });
    await accept();
    await expect.poll(visits).toHaveLength(1);
    expect(await sendForm()).toBe(0);
    await settle();
    expect(sent).toEqual(['load /', 'visit /']);
  });

  it('clears its cookies and storage on a withdrawal, and reloads without it', async () => {
    await open({ path: '/?li_fat_id=click&li_giant=group' });
    await accept();
    await expect.poll(visits).toHaveLength(1);
    await tab.evaluate(`(() => {
      document.cookie = 'ln_or=1; path=/; max-age=3600';
      document.cookie = 'keep=1; path=/; max-age=3600';
      for (const key of ['li_hem', 'keep']) localStorage.setItem(key, '1');
    })()`);
    // Withdrawn on another page than the one it started on.
    await move('/about/');
    expect(await cookies()).toEqual(['keep', 'li_fat_id', 'li_giant', 'ln_or']);
    expect(await tab.evaluate(`!!localStorage.getItem('li_adsId')`)).toBe(true);
    const before = sent.length;
    await Promise.all([tab.waitForEvent('load'), answer({ Marketing: false })]);
    await settle();
    expect(await cookies()).toEqual(['keep']);
    expect(await tab.evaluate(`['li_adsId', 'li_hem', 'keep'].map((key) => localStorage.getItem(key))`)).toEqual([null, null, '1']);
    await move('/contact/');
    expect(await sendForm()).toBe(0);
    await settle();
    expect([loads, sent.length - before, await tab.evaluate('typeof window.lintrk')]).toEqual([1, 0, 'undefined']);
  });

  it('never runs its code when that arrives after a withdrawal in a page that stays', async () => {
    await open({ delay: 1000, body: STAYS });
    await accept();
    void sendForm();
    await expect.poll(() => tab.evaluate('window.lintrk?.q?.length')).toBe(1);
    await withdrawAndStay();
    await move('/about/');
    expect(await sendForm()).toBe(0);
    await tab.waitForTimeout(1300);
    expect([loads, sent, await cookies()]).toEqual([1, [], []]);
    expect(await tab.evaluate(`[typeof window.lintrk.q, localStorage.getItem('li_adsId')]`)).toEqual(['undefined', null]);
  });

  it('sends no page visit after a withdrawal made while its first report is under way, in a page that stays', async () => {
    await open({ collect: 1000, body: STAYS });
    await accept();
    await expect.poll(() => sent).toEqual(['load /']);
    await withdrawAndStay();
    await tab.waitForTimeout(1200);
    await move('/about/');
    await settle();
    expect(sent).toEqual(['load /']);
  });

  it('sends nothing more after a withdrawal in a page that stays, though its code is running', async () => {
    await open({ body: STAYS });
    await accept();
    await expect.poll(visits).toHaveLength(1);
    await withdrawAndStay();
    await move('/about/');
    expect(await sendForm()).toBe(0);
    await tab.goBack();
    // Nor for a script of the author's own that calls the tag.
    await tab.evaluate(`window.lintrk('track', { conversion_id: 1 })`);
    await settle();
    expect(sent).toEqual(['load /', 'visit /']);
    expect(await tab.evaluate(`localStorage.getItem('li_adsId')`)).toBeNull();
  });
});
