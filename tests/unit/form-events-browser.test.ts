/**
 * Counting sent forms in the site's analytics (#3613), in a real headless Chromium: the published head of a site with
 * every integration, its services' scripts answered by stand-ins that record each call, and a form's signal
 * (FORM_SUBMITTED_EVENT) raised as the theme's forms raise it once their service took a message. Each service that
 * takes events records one, with the form's name; Cloudflare, which takes none, is left alone; and on a site that asks,
 * nothing is recorded until the visitor accepts, or once they withdraw, each service by the answer for its own purpose.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { publishedHead } from '@generator/index';
import {
  CONSENT_BANNER,
  CONSENT_CSS,
  CONSENT_PURPOSES_BANNER,
  CONSENT_PURPOSES_CSS,
  CONSENT_SETTINGS,
  publishedHeadParts
} from '@generator/privacy-consent';
import { formEventsScript } from '@generator/form-events';
import { FORM_SUBMITTED_EVENT, type IntegrationId } from '@shared/integrations';
import { builtInVisitorText } from '@shared/visitor-text';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://form-events.test';
const UUID = '94db1cb1-74f4-4a40-ad6c-962362670409';
const ALL = {
  fathom: { siteId: 'ABCDEFGH' },
  plausible: { site: 'example.com' },
  simpleAnalytics: {},
  pirsch: { code: 'zddEQ4e6QGDno9GCe6dofGgWARPEyJWt' },
  umami: { websiteId: UUID },
  rybbit: { siteId: 'a1b2c3d4e5f6' },
  goatcounter: { site: 'riverside' },
  cloudflare: { token: '0123456789abcdef0123456789abcdef' },
  cabin: {},
  openpanel: { clientId: UUID },
  swetrix: { projectId: 'WvZCYTrOPzSK' },
  vemetric: { token: 'AbCdEf0123456789' },
  seline: { token: '0a1b2c3d4e5f6a7' },
  clicky: { siteId: '101234567' },
  googleAnalytics: { measurementId: 'G-TEST1234' }
};

function site(integrations: Partial<Record<IntegrationId, Record<string, string>>>, privacyConsent = false): ProjectState {
  return applyOperations(createStarterState('blank', 'Riverside Studio', false), [
    { type: 'site.update', integrations, ...(privacyConsent ? { privacyConsent: true } : {}) }
  ]).state;
}

/** The layout's banner markup, in English, as the consent test draws it. */
const words = builtInVisitorText('en') as Record<string, string>;
const plain = (svelte: string) =>
  svelte.replace(/ lang=\{textLang\('\w+'\)\}/g, '').replace(/\{text\(\)\.(\w+)\}/g, (_, k: string) => words[k]);
/** The banner the site shows: a box for each purpose where its consent script asks about Marketing (#5766). */
const purposes = (head: string) => /POLICY = \{[^}]*"marketing"/.test(head);
const page = (head: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title><style>${CONSENT_CSS}${purposes(head) ? CONSENT_PURPOSES_CSS : ''}</style><script>window.calls = [];</script>\n${head}</head><body>\n${plain(purposes(head) ? CONSENT_PURPOSES_BANNER : CONSENT_BANNER)}\n<main id="main"><h1>Riverside</h1></main>\n${plain(CONSENT_SETTINGS)}</body></html>`;

/** gtag.js, loaded from whichever Google service's ID comes first. */
const GTAG = `const run = (a) => { if (a[0] !== 'event') return; const { event_callback, ...params } = a[2]; calls.push(['ga', a[1], params]); setTimeout(event_callback, 10); };
for (const a of dataLayer) run(a);
dataLayer.push = (a) => run(a);`;
const ADS = { conversionId: 'AW-123456789', label: 'AbC-D_efG123' };

/**
 * Each service's script, standing in for the real one: its call records what it was given. Google's processes the
 * commands gtag() queued in dataLayer, and the ones after, calling an event's callback as gtag.js does once it has sent.
 */
const SCRIPTS: Record<string, string> = {
  'https://cdn.usefathom.com/script.js': `window.fathom = { trackEvent: (name, options) => calls.push(['fathom', name, options ?? null]) };`,
  'https://plausible.io/js/script.js': `window.plausible = (name, options) => { calls.push(['plausible', name, options.props]); setTimeout(options.callback, 10); };`,
  'https://scripts.simpleanalyticscdn.com/latest.js': `window.sa_event = (name, metadata, callback) => { calls.push(['simpleAnalytics', name, metadata]); setTimeout(callback, 10); };`,
  'https://api.pirsch.io/pa.js': `window.pirsch = (name, options) => (calls.push(['pirsch', name, options.meta]), Promise.resolve());`,
  'https://cloud.umami.is/script.js': `window.umami = { track: (name, data) => (calls.push(['umami', name, data]), Promise.resolve({ ok: true })) };`,
  'https://app.rybbit.io/api/script.js': `window.rybbit = { event: (name, properties) => { calls.push(['rybbit', name, properties]); } };`,
  // Its pageviews are counted by the same call; only events are kept here.
  'https://gc.zgo.at/count.js': `window.goatcounter = window.goatcounter || {}; window.goatcounter.count = (v) => { if (v.event) calls.push(['goatcounter', v.path, v.title]); };`,
  'https://static.cloudflareinsights.com/beacon.min.js': `window.cloudflareLoaded = true;`,
  'https://scripts.withcabin.com/hello.js': `window.cabin = { event: (name) => { calls.push(['cabin', name]); } };`,
  'https://cdn.seline.com/seline.js': `window.seline = { track: (...a) => { calls.push(['seline', ...a]); } };`,
  'https://static.getclicky.com/101234567.js': `window.clicky = { log: () => {}, goal: (name) => { calls.push(['clicky', name]); } };`,
  // op1.js takes over the queue its snippet set up, and says it has run (window.openpanel).
  'https://openpanel.dev/op1.js': `window.openpanel = { track: () => {} }; window.op = (method, ...a) => { if (method === 'track') calls.push(['openpanel', ...a]); };`,
  // It takes events only once its first view has been let through.
  'https://swetrix.org/swetrix.js': `window.swetrix = { init: () => {}, trackViews: async ({ callback }) => { callback(); }, pageview: () => {}, track: async (e) => { calls.push(['swetrix', e.ev, e.meta]); } };`,
  // Vemetric's script replaces the queue's function, then runs what was queued.
  'https://cdn.vemetric.com/main.js': `window.vmtrc = (method, name, o) => { calls.push(['vemetric', method, name, o.eventData]); };`,
  // Clarity's tag takes over the queue its snippet set up, then hears each call made after it.
  'https://www.clarity.ms/tag/abcde12345': `const queued = window.clarity.q || [];
window.clarity = (...a) => { if (a[0] === 'event') calls.push(['clarity', a[1]]); };
for (const a of queued) window.clarity(...a);`,
  // PostHog's code takes over the queue its snippet set up (each call a method's name and its arguments).
  'https://us-assets.i.posthog.com/static/array.js': `const queued = [...window.posthog];
window.posthog = { capture: (name, properties) => calls.push(['posthog', name, properties]) };
for (const [method, ...a] of queued) if (method === 'capture') window.posthog.capture(...a);`,
  // Ahrefs' script listens to each form on the page itself, and counts a submit not cancelled by then.
  'https://analytics.ahrefs.com/analytics.js': `window.AhrefsAnalytics = { sendEvent: (name, options) => { calls.push(['ahrefs', name, options.props]); setTimeout(options.callback, 10); } };
for (const form of document.forms) form.addEventListener('submit', (e) => { if (!e.defaultPrevented) calls.push(['ahrefs', 'x-form-submit', form.id]); });`,
  // DataFast's script replaces the queue its snippet sets up, and takes what waits in it.
  'https://datafa.st/js/script.cookieless.js': `const queued = [...(window.datafast.q ?? [])];
window.datafast = (name, props) => calls.push(['datafast', name, props]);
for (const a of queued) window.datafast(...a);`,
  'https://www.googletagmanager.com/gtag/js?id=G-TEST1234': GTAG,
  'https://www.googletagmanager.com/gtag/js?id=AW-123456789': GTAG
};

describe.skipIf(!browserInstalled)('counting sent forms in the site’s analytics', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  let errors: string[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  /** Opens the home page with this head, the services' scripts each arriving after `delay` ms. */
  const open = async (head: string, delay = 0, waitUntil: 'load' | 'commit' = 'load') => {
    context = await browser.newContext();
    context.setDefaultTimeout(5_000);
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(`${SITE}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: page(head) }));
    await context.route(
      /^https:\/\/(?:cdn\.usefathom\.com|plausible\.io|scripts\.simpleanalyticscdn\.com|api\.pirsch\.io|cloud\.umami\.is|app\.rybbit\.io|gc\.zgo\.at|static\.cloudflareinsights\.com|www\.googletagmanager\.com|www\.clarity\.ms|us-assets\.i\.posthog\.com|analytics\.ahrefs\.com|datafa\.st|scripts\.withcabin\.com|openpanel\.dev|swetrix\.org|cdn\.vemetric\.com|cdn\.seline\.com|static\.getclicky\.com)\//,
      async (route) => {
        if (delay) await new Promise((done) => setTimeout(done, delay));
        const body = SCRIPTS[route.request().url()];
        await (body === undefined ? route.abort() : route.fulfill({ contentType: 'text/javascript', body }));
      }
    );
    // Anything the stand-ins do not answer (a report) never leaves.
    await context.route(
      /^https:\/\/(?!cdn\.usefathom\.com|plausible\.io|scripts\.simpleanalyticscdn\.com|api\.pirsch\.io|cloud\.umami\.is|app\.rybbit\.io|gc\.zgo\.at|static\.cloudflareinsights\.com|www\.googletagmanager\.com|www\.clarity\.ms|us-assets\.i\.posthog\.com|analytics\.ahrefs\.com|datafa\.st|scripts\.withcabin\.com|openpanel\.dev|swetrix\.org|cdn\.vemetric\.com|cdn\.seline\.com|static\.getclicky\.com)/,
      (route) => route.abort()
    );
    await tab.goto(`${SITE}/`, { waitUntil });
  };

  /** Says a form went, as the theme's forms do, and waits for the reports it is handed (as the page after sending does). */
  const sent = (form: unknown) =>
    tab.evaluate(`(async () => {
      const reports = [];
      document.dispatchEvent(new CustomEvent(${JSON.stringify(FORM_SUBMITTED_EVENT)}, { detail: { form: ${JSON.stringify(form)}, waitUntil: (r) => reports.push(r) } }));
      await Promise.all(reports);
      return reports.length;
    })()`);
  const calls = () => tab.evaluate<unknown[]>('window.calls');

  it('records one event in each service that takes them, by the form’s name, and leaves Cloudflare alone', async () => {
    await open(publishedHead(site(ALL)));
    await expect.poll(() => tab.evaluate('typeof window.umami?.track')).toBe('function');
    expect(await sent('contact')).toBe(14);
    expect(await calls()).toEqual(
      expect.arrayContaining([
        ['fathom', 'Form submitted: contact', null],
        ['plausible', 'Form submitted', { form: 'contact' }],
        // Simple Analytics' event names are letters, digits and underscores.
        ['simpleAnalytics', 'form_submitted', { form: 'contact' }],
        ['pirsch', 'Form submitted', { form: 'contact' }],
        ['umami', 'Form submitted', { form: 'contact' }],
        ['rybbit', 'Form submitted', { form: 'contact' }],
        ['goatcounter', 'Form submitted: contact', 'Form submitted'],
        ['cabin', 'Form submitted: contact'],
        ['openpanel', 'Form submitted', { form: 'contact' }],
        ['swetrix', 'Form submitted', { form: 'contact' }],
        ['vemetric', 'trackEvent', 'Form submitted', { form: 'contact' }],
        ['seline', 'Form submitted', { form: 'contact' }],
        ['clicky', 'Form submitted: contact'],
        ['ga', 'form_submitted', { form_id: 'contact', send_to: 'G-TEST1234', event_timeout: 1000 }]
      ])
    );
    expect(await calls()).toHaveLength(14);
    expect(await tab.evaluate('window.cloudflareLoaded')).toBe(true);
    // Every send counts, and nothing else does: a signal without a form's name is no form.
    await sent('newsletter');
    await sent('');
    await sent({ name: 'Ada' });
    expect(((await calls()) as unknown[][]).filter((c) => JSON.stringify(c).includes('newsletter'))).toHaveLength(14);
    expect(await calls()).toHaveLength(28);
  });

  it('records a sent form as a Clarity event named for it, queued until its tag has loaded (#3610)', async () => {
    await open(publishedHead(site({ clarity: { projectId: 'abcde12345' } })), 300);
    expect(await sent('contact')).toBe(1);
    await expect.poll(calls).toEqual([['clarity', 'Form submitted: contact']]);
  });

  it('records a sent form as a PostHog event with the form’s name, queued until its code has loaded (#3611)', async () => {
    await open(publishedHead(site({ posthog: { apiKey: 'phc_AbCdEf0123456789' } })), 300);
    expect(await sent('contact')).toBe(1);
    await expect.poll(calls).toEqual([['posthog', 'Form submitted', { form: 'contact' }]]);
  });

  it('records a sent form in Vemetric once its script has loaded, never left in its queue (#5763)', async () => {
    await open(publishedHead(site({ vemetric: { token: 'AbCdEf0123456789' } })), 1_000, 'commit');
    await tab.locator('#main').waitFor();
    expect(await tab.evaluate('window.vmtrc.soQueue')).toBe(true);
    expect(await sent('contact')).toBe(1);
    expect(await calls()).toEqual([['vemetric', 'trackEvent', 'Form submitted', { form: 'contact' }]]);
    expect(await tab.evaluate('window.vmtrcq')).toEqual([]);
  });

  it('records a sent form as a DataFast goal once its script has loaded, never left in its queue (#5759)', async () => {
    await open(publishedHead(site({ datafast: { websiteId: 'dfid_AbC123', domain: 'riverside.test' } })), 1_000, 'commit');
    await tab.locator('#main').waitFor();
    expect(await tab.evaluate('window.datafast.soQueue')).toBe(true);
    // The report handed to the form, which the page after sending waits for, ends only once the goal has been given to
    // the script itself.
    expect(await sent('contact')).toBe(1);
    expect(await calls()).toEqual([['datafast', 'form_submitted', { form: 'contact' }]]);
  });

  it('records a sent form once in Ahrefs, whose script counts submits itself, and never cancels one (#5757)', async () => {
    await open(publishedHead(site({ ahrefs: { dataKey: '1Dzcrz0P33jiAmdWB+YnVg' } })));
    // The theme's form, whose code starts after Ahrefs' listener is on it; a project's own form marked the same way, which
    // the browser sends; the theme's before its code starts; and a form the theme's marks are not all on. Each has a field
    // named as the method that reads its marks.
    await tab.evaluate(`(() => {
      for (const [id, marks] of [['theme', 'data-keep-draft aria-busy="false"'], ['starting', 'data-keep-draft aria-busy="false"'], ['own', 'data-keep-draft aria-busy="false" novalidate'], ['other', 'data-keep-draft novalidate']])
        document.body.insertAdjacentHTML('beforeend', '<form id="' + id + '" ' + marks + '><input type="hidden" name="matches"><button>' + id + '</button></form>');
      const script = document.createElement('script');
      script.src = 'https://analytics.ahrefs.com/analytics.js';
      return new Promise((done) => { script.onload = done; document.head.append(script); });
    })()`);
    await tab.evaluate(`(() => {
      const form = document.getElementById('theme');
      form.addEventListener('submit', (e) => e.preventDefault());
      form.noValidate = true;
      window.sent = [];
      // Once every listener has run: whether the browser would send the form. None is sent here.
      window.addEventListener('submit', (e) => { if (!e.defaultPrevented) { sent.push(e.target.id); e.preventDefault(); } });
    })()`);
    for (const name of ['theme', 'starting', 'own', 'other']) await tab.getByRole('button', { name, exact: true }).click();
    expect(await tab.evaluate('window.sent')).toEqual(['starting', 'own', 'other']);
    expect(await calls()).toEqual([
      ['ahrefs', 'x-form-submit', 'starting'],
      ['ahrefs', 'x-form-submit', 'other']
    ]);
    expect(await sent('contact')).toBe(1);
    expect(((await calls()) as unknown[]).slice(2)).toEqual([['ahrefs', 'Form submitted', { form: 'contact' }]]);
  });

  it('records a sent form as the Google Ads conversion, beside Google Analytics’ event, each sent to its own ID alone (#3623)', async () => {
    await open(publishedHead(site({ googleAnalytics: ALL.googleAnalytics, googleAds: ADS })));
    expect(await sent('contact')).toBe(2);
    // The conversion carries nothing of the form, its name included.
    expect(await calls()).toEqual([
      ['ga', 'form_submitted', { form_id: 'contact', send_to: 'G-TEST1234', event_timeout: 1000 }],
      ['ga', 'conversion', { send_to: 'AW-123456789/AbC-D_efG123', event_timeout: 1000 }]
    ]);
    await context.close();
    // Without a label the tag is there, and no form is recorded in Ads.
    await open(publishedHead(site({ googleAnalytics: ALL.googleAnalytics, googleAds: { conversionId: ADS.conversionId } })));
    expect(await sent('contact')).toBe(1);
    expect(await calls()).toEqual([['ga', 'form_submitted', { form_id: 'contact', send_to: 'G-TEST1234', event_timeout: 1000 }]]);
    await context.close();
    // Alone, on a site that asks, nothing is recorded until the visitor accepts Marketing, whatever they say to Analytics.
    await open(publishedHead(site({ googleAds: ADS }, true)));
    expect(await sent('contact')).toBe(0);
    await tab.getByRole('checkbox', { name: words.consentAnalytics }).check();
    await tab.getByRole('button', { name: words.consentSave }).click();
    expect(await sent('contact')).toBe(0);
    expect(await tab.evaluate('typeof window.gtag')).toBe('undefined');
    await tab.getByRole('button', { name: words.consentSettings }).click();
    await tab.getByRole('checkbox', { name: words.consentAnalytics }).uncheck();
    await tab.getByRole('checkbox', { name: words.consentMarketing }).check();
    await tab.getByRole('button', { name: words.consentSave }).click();
    await expect.poll(() => tab.evaluate('typeof window.gtag')).toBe('function');
    expect(await sent('contact')).toBe(1);
    expect(await calls()).toEqual([['ga', 'conversion', { send_to: 'AW-123456789/AbC-D_efG123', event_timeout: 1000 }]]);
  });

  it('records a sent form with each service by the answer for its own purpose, and stops with it (#5774)', async () => {
    const event = ['ga', 'form_submitted', { form_id: 'contact', send_to: 'G-TEST1234', event_timeout: 1000 }];
    const conversion = ['ga', 'conversion', { send_to: 'AW-123456789/AbC-D_efG123', event_timeout: 1000 }];
    const umami = ['umami', 'Form submitted', { form: 'contact' }];
    const head = publishedHead(site({ umami: ALL.umami, googleAnalytics: ALL.googleAnalytics, googleAds: ADS }, true));
    const save = async (analytics: boolean, marketing: boolean) => {
      await tab.getByRole('checkbox', { name: words.consentAnalytics }).setChecked(analytics);
      await tab.getByRole('checkbox', { name: words.consentMarketing }).setChecked(marketing);
      await tab.getByRole('button', { name: words.consentSave }).click();
    };
    const ready = () => expect.poll(() => tab.evaluate('typeof window.gtag')).toBe('function');
    /** What one form sent now records, in any order. */
    const records = async (count: number) => {
      const before = (await calls()).length;
      expect(await sent('contact')).toBe(count);
      return ((await calls()) as unknown[][])
        .slice(before)
        .map((c) => JSON.stringify(c))
        .sort();
    };
    const each = (...rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();
    const inAnalytics = [umami, event];
    for (const [analytics, marketing, expected] of [
      [true, false, inAnalytics],
      [false, true, [conversion]],
      [true, true, [...inAnalytics, conversion]]
    ] as const) {
      await open(head);
      await save(analytics, marketing);
      await ready();
      if (analytics) await expect.poll(() => tab.evaluate('typeof window.umami?.track')).toBe('function');
      expect(await records(expected.length)).toEqual(each(...expected));
      await context.close();
    }
    // Both accepted, then one taken back: the page it reloads records with the other's alone.
    for (const [analytics, marketing, expected] of [
      [true, false, inAnalytics],
      [false, true, [conversion]]
    ] as const) {
      await open(head);
      await save(true, true);
      await ready();
      await tab.getByRole('button', { name: words.consentSettings }).click();
      await Promise.all([tab.waitForEvent('load'), save(analytics, marketing)]);
      await ready();
      if (analytics) await expect.poll(() => tab.evaluate('typeof window.umami?.track')).toBe('function');
      expect(await records(expected.length)).toEqual(each(...expected));
      await context.close();
    }
    // The answer gone before the page reloads, nothing more is recorded for it, though gtag() is still there.
    await open(head);
    await save(true, true);
    await ready();
    await tab.evaluate(`document.documentElement.setAttribute('data-so-consent-marketing', 'reject')`);
    await expect.poll(() => tab.evaluate('typeof window.umami?.track')).toBe('function');
    expect(await records(2)).toEqual(each(...inAnalytics));
  });

  it('waits for a service whose script is still loading, and calls nothing once consent is withdrawn meanwhile', async () => {
    // Accepted, the services' scripts load after the page: a form sent at once waits for them.
    await open(publishedHead(site(ALL, true)), 600);
    await tab.getByRole('button', { name: 'Accept' }).click();
    expect(await tab.evaluate('typeof window.umami')).toBe('undefined');
    expect(await sent('contact')).toBe(14);
    expect(await calls()).toHaveLength(14);
    await context.close();
    // Withdrawn while they load (the choice cleared before the reload): the services still loading call nothing. Google's
    // gtag() is written inline, so it took the event at once, while the visitor still agreed.
    await open(publishedHead(site(ALL, true)), 600);
    await tab.getByRole('button', { name: 'Accept' }).click();
    const pending = sent('contact');
    await tab.evaluate(`document.documentElement.removeAttribute('data-so-consent-analytics')`);
    expect(await pending).toBe(14);
    await tab.waitForTimeout(100);
    expect(await calls()).toEqual([['ga', 'form_submitted', { form_id: 'contact', send_to: 'G-TEST1234', event_timeout: 1000 }]]);
  });

  it('installs its listener once however often it runs', async () => {
    const head = publishedHead(site({ umami: ALL.umami }));
    await open(head);
    // Run again, as a second copy of the head would: still one listener.
    await tab.evaluate(
      `(() => { const s = document.createElement('script'); s.textContent = ${JSON.stringify(formEventsScript(site({ umami: ALL.umami }).site).replace(/^<script>|<\/script>$/g, ''))}; document.head.append(s); })()`
    );
    expect(await sent('contact')).toBe(1);
    expect(await calls()).toEqual([['umami', 'Form submitted', { form: 'contact' }]]);
  });

  it('writes nothing for a site whose services take no events, and one listener after the services’ tags otherwise', () => {
    expect(formEventsScript(site({ cloudflare: ALL.cloudflare }).site)).toBe('');
    expect(publishedHead(site({ cloudflare: ALL.cloudflare }))).not.toContain(FORM_SUBMITTED_EVENT);
    expect(publishedHead(site({}))).not.toContain(FORM_SUBMITTED_EVENT);
    const head = publishedHead(site(ALL));
    expect(head.split(FORM_SUBMITTED_EVENT)).toHaveLength(2);
    expect(head.indexOf(FORM_SUBMITTED_EVENT)).toBeGreaterThan(head.indexOf('googletagmanager'));
    // On a site that asks, it waits with them.
    const parts = publishedHeadParts(site(ALL, true).site);
    expect(parts.now).not.toContain(FORM_SUBMITTED_EVENT);
    expect(parts.waits.analytics).toContain(FORM_SUBMITTED_EVENT);
    expect(parts.waits.marketing).toBe('');
  });

  it('records nothing before the visitor accepts, or once they reject or withdraw', async () => {
    await open(publishedHead(site(ALL, true)));
    expect(await sent('contact')).toBe(0);
    await tab.getByRole('button', { name: 'Reject' }).click();
    expect(await sent('contact')).toBe(0);
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await tab.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(() => tab.evaluate('typeof window.umami?.track')).toBe('function');
    expect(await sent('contact')).toBe(14);
    expect(await calls()).toHaveLength(14);
    // The choice cleared, as a withdrawal does before the page reloads: nothing more is recorded.
    await tab.evaluate(`document.documentElement.removeAttribute('data-so-consent-analytics')`);
    await sent('contact');
    expect(await calls()).toHaveLength(14);
  });
});
