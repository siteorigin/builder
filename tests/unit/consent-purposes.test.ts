/**
 * Separate Analytics and Marketing consent (#5766): which purposes a site that asks for consent asks about (Marketing
 * only beside an advertising service), the banner, styles and visitor text each site gets, the fingerprint of what
 * waits for each purpose, so a change asks again about its own purpose alone, what Turnstile's check and embedded
 * widgets go by, and what the head holds, dispatches and takes back for each purpose (#5774). The banner at work in a browser is privacy-consent-browser.test.ts's.
 */
import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { generateProject, publishedHead, STYLES_DIR } from '@generator/index';
import {
  CONSENT_BANNER,
  CONSENT_CSS,
  CONSENT_KEYS,
  CONSENT_PURPOSE_KEYS,
  CONSENT_PURPOSES_BANNER,
  CONSENT_PURPOSES_CSS,
  CONSENT_TEMPLATE_IDS,
  asksPurposes,
  consentBanner,
  consentKeys,
  consentPolicies,
  consentPolicy,
  publishedHeadParts,
  showsConsent,
  widgetHosts
} from '@generator/privacy-consent';
import { embedFrameSvelte } from '@generator/embed';
import { showsTurnstile, turnstileJs } from '@generator/turnstile';
import {
  CONSENT_PURPOSE_ATTRS,
  consentDenials,
  consentPurposes,
  integration,
  integrationCookies,
  integrationHead,
  purposeIntegrations,
  runsAdvertising
} from '@shared/integrations';
import { formEventsScript } from '@generator/form-events';
import { VISITOR_TEXT_GROUPS, VISITOR_TEXT_KEYS, builtInVisitorText } from '@shared/visitor-text';
import { BUILT_IN_LANGUAGES } from '@shared/built-in-language';

const LAYOUT = 'src/routes/+layout.svelte';
const SITE_CSS = `${STYLES_DIR}/site.css`;
const VISITOR_TEXT = 'src/lib/siteorigin/runtime/visitor-text.js';
const GA = { measurementId: 'G-AB12CD34EF' };
const ADS = { conversionId: 'AW-123456789', label: 'AbC-D_efG123' };

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const integrations = (patch: Record<string, unknown>): EditOperation => ({ type: 'site.update', integrations: patch }) as EditOperation;
/** A site that asks for consent, with these integrations. */
const asking = (patch: Record<string, unknown>) =>
  run(createStarterState('blank', 'Riverside Studio', false), integrations(patch), { type: 'site.update', privacyConsent: true });
/** The consent script's body, after the template it adds. */
const script = (s: ProjectState) => /<\/template>\n<script>([\s\S]*?)<\/script>/.exec(publishedHead(s))![1];
/** The fingerprints the script carries. */
const carried = (s: ProjectState) => JSON.parse(/POLICY = (\{[^}]*\})/.exec(publishedHead(s))![1]) as Record<string, string>;

describe('the purposes a site asks visitors about', () => {
  it('asks about Marketing only beside an advertising service the website runs', () => {
    expect(consentPurposes(asking({ googleAnalytics: GA }).site)).toEqual(['analytics']);
    // Google Analytics is listed with the advertising services but is not one.
    expect(runsAdvertising(asking({ googleAnalytics: GA }).site)).toBe(false);
    expect(consentPurposes(asking({ googleAnalytics: GA, googleAds: ADS }).site)).toEqual(['analytics', 'marketing']);
    // Google Ads without a conversion label still sets its cookies; one whose ID cannot be used is not loaded at all.
    expect(consentPurposes(asking({ googleAds: { conversionId: ADS.conversionId } }).site)).toEqual(['analytics', 'marketing']);
    const unusable = asking({ googleAnalytics: GA });
    unusable.site.integrations = { ...unusable.site.integrations, googleAds: { conversionId: 'nope' } } as never;
    expect(consentPurposes(unusable.site)).toEqual(['analytics']);
  });

  it('keeps each purpose’s integrations apart, and leaves out keys that are no integration', () => {
    const s = asking({ googleAnalytics: GA, googleAds: ADS, fathom: { siteId: 'ABCDEFGH' } });
    s.site.integrations = { ...s.site.integrations, typo: { id: 1 } } as never;
    expect(Object.keys(purposeIntegrations(s.site, 'analytics').integrations!)).toEqual(['googleAnalytics', 'fathom']);
    expect(Object.keys(purposeIntegrations(s.site, 'marketing').integrations!)).toEqual(['googleAds']);
    expect(s.site.integrations).toHaveProperty('typo');
  });
});

describe('the banner each site shows', () => {
  it('asks about each purpose with a box for it on a site with an advertising service, and what waits for each in its own template', () => {
    const s = asking({ googleAnalytics: GA, googleAds: ADS });
    expect(showsConsent(s)).toBe(true);
    expect(asksPurposes(s)).toBe(true);
    expect(consentBanner(s)).toBe(CONSENT_PURPOSES_BANNER);
    const files = generateProject(s);
    const layout = files.get(LAYOUT)!;
    expect(layout).toContain(CONSENT_PURPOSES_BANNER);
    expect(layout).not.toContain(CONSENT_BANNER);
    for (const purpose of ['analytics', 'marketing'])
      expect(layout).toContain(
        `<input type="checkbox" class="so-consent__check" id="so-consent-${purpose}" data-so-consent-purpose="${purpose}" aria-describedby="so-consent-${purpose}-info" />`
      );
    for (const answer of ['accept', 'reject', 'save']) expect(layout).toContain(`data-so-consent="${answer}"`);
    for (const generate of ['server', 'client'] as const)
      expect(() => compile(layout, { generate, filename: '+layout.svelte' })).not.toThrow();
    expect(files.get(SITE_CSS)).toContain(`${CONSENT_CSS}${CONSENT_PURPOSES_CSS}`);
    expect(publishedHead(s).match(/<template id="[^"]+">/g)).toEqual(
      [CONSENT_TEMPLATE_IDS.analytics, CONSENT_TEMPLATE_IDS.marketing].map((id) => `<template id="${id}">`)
    );
  });

  it('keeps one answer, and only its words and rules, on a site without an advertising service', () => {
    const s = asking({ googleAnalytics: GA });
    expect(asksPurposes(s)).toBe(false);
    expect(consentBanner(s)).toBe(CONSENT_BANNER);
    const files = generateProject(s);
    expect(files.get(LAYOUT)).toContain(CONSENT_BANNER);
    expect(files.get(LAYOUT)).not.toContain('class="so-consent__check"');
    expect(files.get(SITE_CSS)).toContain(CONSENT_CSS);
    expect(files.get(SITE_CSS)).not.toContain('.so-consent__purposes');
  });

  it('gives each site the words of its own banner alone', () => {
    const words = (s: ProjectState) => generateProject(s).get(VISITOR_TEXT)!;
    const one = asking({ googleAnalytics: GA });
    const both = asking({ googleAnalytics: GA, googleAds: ADS });
    expect(consentKeys(one)).toEqual([
      'consentTitle',
      'consentMessage',
      'consentSettings',
      'consentClose',
      'consentAccept',
      'consentReject'
    ]);
    expect(consentKeys(both)).toEqual(['consentTitle', 'consentMessage', 'consentSettings', 'consentClose', ...CONSENT_PURPOSE_KEYS]);
    for (const key of CONSENT_PURPOSE_KEYS) expect(words(one)).not.toContain(`"${key}"`);
    for (const key of ['consentAccept', 'consentReject']) expect(words(both)).not.toContain(`"${key}"`);
    const english = builtInVisitorText('en') as Record<string, string>;
    for (const key of CONSENT_PURPOSE_KEYS) expect(words(both)).toContain(`"${key}": ${JSON.stringify(english[key])}`);
    expect(words(both)).toContain('"consentAcceptAll": "Accept all"');
    expect(words(both)).toContain('"consentSave": "Save choices"');
    expect(consentKeys(run(both, { type: 'site.update', privacyConsent: false }))).toEqual([]);
  });

  it('has every word the banners say in every built-in language, and in Site settings', () => {
    expect(CONSENT_KEYS.every((k) => (VISITOR_TEXT_KEYS as readonly string[]).includes(k))).toBe(true);
    const fields = VISITOR_TEXT_GROUPS.find((g) => g.label === 'Privacy')!.fields.map((f) => f.key as string);
    expect(fields).toEqual(expect.arrayContaining(CONSENT_KEYS));
    const english = builtInVisitorText('en') as Record<string, string>;
    // A form's Turnstile check goes by Analytics: its description says so.
    expect(english.consentAnalyticsInfo).toContain('security checks on forms');
    for (const language of BUILT_IN_LANGUAGES) {
      const text = builtInVisitorText(language) as Record<string, string>;
      for (const key of CONSENT_PURPOSE_KEYS) expect(text[key]?.trim(), `${language} ${key}`).toBeTruthy();
      // Each description is the language's own.
      if (language !== 'en')
        for (const key of ['consentAnalyticsInfo', 'consentMarketingInfo']) expect(text[key], `${language} ${key}`).not.toBe(english[key]);
    }
  });
});

describe('the fingerprint of what waits for each purpose', () => {
  it('fingerprints Analytics as before on a site without an advertising service', () => {
    const s = asking({ googleAnalytics: GA });
    expect(consentPolicies(s)).toEqual({
      analytics: consentPolicy(publishedHeadParts(s.site).waits.analytics, showsTurnstile(s), widgetHosts(s))
    });
    expect(carried(s)).toEqual(consentPolicies(s));
  });

  it('asks again only about the purpose whose services changed', () => {
    const ga = asking({ googleAnalytics: GA });
    const both = run(ga, integrations({ googleAds: ADS }));
    expect(carried(both)).toEqual(consentPolicies(both));
    // Adding Google Ads beside Google Analytics, on the Google tag they share, asks about Marketing alone.
    expect(consentPolicies(both).analytics).toBe(consentPolicies(ga).analytics);
    expect(consentPolicies(both).marketing).toMatch(/^[0-9a-f]{16}$/);
    // A new conversion label is Marketing's change.
    const relabelled = run(both, integrations({ googleAds: { ...ADS, label: 'ZyX-W_vuT987' } }));
    expect(consentPolicies(relabelled).analytics).toBe(consentPolicies(both).analytics);
    expect(consentPolicies(relabelled).marketing).not.toBe(consentPolicies(both).marketing);
    // Another analytics service, or the head code's scripts, are Analytics's.
    for (const changed of [
      run(both, integrations({ googleAnalytics: { measurementId: 'G-ZZ12CD34EF' } })),
      run(both, integrations({ fathom: { siteId: 'ABCDEFGH' } })),
      run(both, { type: 'site.update', headCode: '<script src="https://cdn.example.com/chat.js"></script>' })
    ]) {
      expect(consentPolicies(changed).analytics).not.toBe(consentPolicies(both).analytics);
      expect(consentPolicies(changed).marketing).toBe(consentPolicies(both).marketing);
    }
  });

  it('counts a form’s Turnstile check as Analytics’s, with or without an advertising service', () => {
    for (const patch of [{ googleAnalytics: GA }, { googleAnalytics: GA, googleAds: ADS }]) {
      const site = () =>
        run(createStarterState('business', 'Riverside Studio', false), integrations(patch), { type: 'site.update', privacyConsent: true });
      const without = site();
      const checked = site();
      const def = checked.components[installComponent(checked, 'contact.form')];
      expect(def).toBeDefined();
      const node = makeInstance(def, {
        provider: 'endpoint',
        endpoint: 'https://formspree.io/f/mknqwzrb',
        turnstileSiteKey: '0x4AAAAAAADnPIDROrmt1Wwj'
      });
      const home = checked.pages[checked.site.homePageId];
      home.nodes[node.id] = node;
      home.rootIds.push(node.id);
      expect([showsTurnstile(without), showsTurnstile(checked)]).toEqual([false, true]);
      // Only a page that may have loaded the check reloads once Analytics is taken back.
      expect([script(without), script(checked)].map((body) => /const ALONE = (true|false);/.exec(body)?.[1])).toEqual(['false', 'true']);
      expect(consentPolicies(checked).analytics).not.toBe(consentPolicies(without).analytics);
      expect(consentPolicies(checked).marketing).toBe(consentPolicies(without).marketing);
    }
  });
});

describe('the consent script', () => {
  it('parses for a banner of one answer and one with a box for each purpose', () => {
    for (const s of [asking({ googleAnalytics: GA }), asking({ googleAnalytics: GA, googleAds: ADS })])
      expect(() => new Script(script(s))).not.toThrow();
  });

  it('says each purpose’s answer on <html>', () => {
    const both = script(asking({ googleAnalytics: GA, googleAds: ADS }));
    expect(both).toContain(`const SAYS = ${JSON.stringify(CONSENT_PURPOSE_ATTRS)};`);
    expect(script(asking({ googleAnalytics: GA }))).toContain(
      `const SAYS = ${JSON.stringify({ analytics: CONSENT_PURPOSE_ATTRS.analytics })};`
    );
  });
});

describe('what goes by Analytics alone', () => {
  it('loads Turnstile’s check and an embedded widget once the visitor accepts Analytics, whatever they say to Marketing', () => {
    const s = asking({ googleAnalytics: GA, googleAds: ADS });
    expect(turnstileJs(s)).toContain(`document.documentElement.getAttribute('${CONSENT_PURPOSE_ATTRS.analytics}') === 'accept'`);
    expect(turnstileJs(s)).not.toContain(CONSENT_PURPOSE_ATTRS.marketing);
    expect(embedFrameSvelte()).toContain(`document.documentElement.getAttribute('${CONSENT_PURPOSE_ATTRS.analytics}') === 'accept'`);
    expect(embedFrameSvelte()).not.toContain(CONSENT_PURPOSE_ATTRS.marketing);
  });
});

describe('what the head holds for each purpose (#5774)', () => {
  const HEAD_CODE = '<script src="https://cdn.example.com/chat.js"></script>';
  const both = () =>
    run(asking({ googleAnalytics: GA, googleAds: ADS, fathom: { siteId: 'ABCDEFGH' } }), { type: 'site.update', headCode: HEAD_CODE });
  /** An inline script's code. */
  const code = (tag: string) => tag.replace(/^<script>|<\/script>$/g, '');

  it('keeps the advertising integrations’ tags and conversion apart from everything else that waits', () => {
    const { now, waits, body } = publishedHeadParts(both().site);
    expect([now, body]).toEqual(['', '']);
    expect(waits.analytics).toContain('cdn.usefathom.com');
    expect(waits.analytics).toContain(HEAD_CODE);
    expect(waits.analytics).toContain(`send_to: "${GA.measurementId}"`);
    expect(waits.analytics).not.toContain(`${ADS.conversionId}/${ADS.label}`);
    expect(waits.marketing).toContain(`send_to: "${ADS.conversionId}/${ADS.label}"`);
    // Both, and the script that reads them, are in the website's layout (a string in its {@html}), and neither in the
    // editor's preview.
    const layouts = [false, true].map((instrument) => generateProject(both(), { instrument }).get(LAYOUT)!);
    for (const part of [...Object.values(CONSENT_TEMPLATE_IDS).map((id) => `template id=\\"${id}\\"`), 'const HELD = '])
      expect(
        layouts.map((l) => l.includes(part)),
        part
      ).toEqual([true, false]);
    for (const other of ['usefathom', HEAD_CODE, 'form_submitted']) expect(waits.marketing).not.toContain(other);
    // Each purpose's form listener goes by its own answer, and by a mark of its own, so one never stands in for the other.
    for (const [purpose, other] of [
      ['analytics', 'marketing'],
      ['marketing', 'analytics']
    ] as const) {
      const listener = formEventsScript(both().site, purpose);
      expect(waits[purpose]).toContain(listener);
      expect(listener).toContain(`Symbol.for('so-form-events:${purpose}')`);
      expect(listener).toContain(JSON.stringify(CONSENT_PURPOSE_ATTRS[purpose]));
      expect(listener).not.toContain(CONSENT_PURPOSE_ATTRS[other]);
    }
  });

  it('holds nothing for Analytics, and no empty template, on a site with Google Ads alone', () => {
    const s = asking({ googleAds: ADS });
    expect(publishedHeadParts(s.site).waits.analytics).toBe('');
    expect(publishedHead(s).match(/<template id="[^"]+">/g)).toEqual([`<template id="${CONSENT_TEMPLATE_IDS.marketing}">`]);
    expect(script(s)).toContain(`const HELD = ${JSON.stringify({ marketing: CONSENT_TEMPLATE_IDS.marketing })}`);
    // The Google tag is Marketing's alone: Google's own snippet, and a withdrawal denies every signal.
    expect(publishedHeadParts(s.site).waits.marketing).toContain(`gtag('config', '${ADS.conversionId}');</script>`);
    expect(consentDenials(s.site, 'marketing')[0]).toContain("analytics_storage: 'denied'");
    expect(consentDenials(s.site, 'analytics')).toEqual([]);
  });

  it('leaves a site that does not ask with one Google tag and one form listener, going by no answer', () => {
    const s = run(both(), { type: 'site.update', privacyConsent: false });
    const { now, waits } = publishedHeadParts(s.site);
    expect(waits).toEqual({ analytics: '', marketing: '' });
    expect(now).toContain(`gtag('config', '${GA.measurementId}');\ngtag('config', '${ADS.conversionId}');`);
    expect(now).not.toContain('data-so-consent');
    expect(now.match(/so-form-events/g)).toHaveLength(1);
  });

  /**
   * Runs the Google tag both purposes share as the page would, its run for each step's answers: what the queue holds
   * and what loaders it adds.
   */
  const google = (...steps: Array<Array<'analytics' | 'marketing'>>) => googleOn({}, ...steps);
  const OFF = `ga-disable-${GA.measurementId}`;
  const googleOn = (own: Record<string, unknown>, ...steps: Array<Array<'analytics' | 'marketing'>>) => {
    const site = asking({ googleAnalytics: GA, googleAds: ADS }).site;
    // The same script waits for either answer.
    const tag = integrationHead(site, 'analytics');
    expect(integrationHead(site, 'marketing')).toBe(tag);
    const answers = new Set<string>();
    const loaders: string[] = [];
    const off: unknown[] = [];
    const page: Record<string | symbol, unknown> = {
      ...own,
      document: {
        documentElement: { getAttribute: (name: string) => (answers.has(name) ? 'accept' : 'reject') },
        createElement: () => ({}),
        head: { append: (el: { src: string; async: boolean }) => loaders.push(`${el.async ? 'async ' : ''}${el.src}`) }
      }
    };
    page.window = page;
    for (const accepted of steps) {
      answers.clear();
      for (const p of accepted) answers.add(CONSENT_PURPOSE_ATTRS[p]);
      new Script(code(tag)).runInNewContext(page);
      off.push(page[OFF]);
    }
    const queue = (page.dataLayer ?? []) as ArrayLike<unknown>[];
    const commands = Array.from(queue, (c) => Array.from(c, (v) => (Object.prototype.toString.call(v) === '[object Date]' ? 'date' : v)));
    return { commands: JSON.parse(JSON.stringify(commands)) as unknown[][], loaders, off };
  };
  const DENIED = [
    'consent',
    'default',
    { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' }
  ];
  const ANALYTICS = { analytics_storage: 'granted' };
  const MARKETING = { ad_storage: 'granted', ad_user_data: 'granted' };
  const loader = (id: string) => `async https://www.googletagmanager.com/gtag/js?id=${id}`;

  it('grants every signal accepted before either Google service is configured, when both are accepted together', () => {
    const accepted = google(['analytics', 'marketing'], ['analytics', 'marketing']);
    expect(accepted).toEqual({
      commands: [
        DENIED,
        ['consent', 'update', { ...ANALYTICS, ...MARKETING }],
        ['js', 'date'],
        ['config', GA.measurementId],
        ['config', ADS.conversionId]
      ],
      loaders: [loader(GA.measurementId)],
      off: [undefined, undefined]
    });
  });

  it('keeps Google Analytics off until Analytics is accepted, where the author’s tag starts it with Google Ads', () => {
    expect(google(['marketing'], ['analytics', 'marketing']).off).toEqual([true, false]);
    expect(google(['analytics'], ['analytics', 'marketing']).off).toEqual([undefined, undefined]);
    // Analytics taken back in a page that stayed: its denial set it, and Marketing's yes leaves it so.
    expect(googleOn({ [OFF]: true }, ['marketing']).off).toEqual([true]);
    // An opt-out of the page's own is never undone.
    expect(googleOn({ [OFF]: true }, ['marketing'], ['analytics', 'marketing']).off).toEqual([true, true]);
  });

  it('grants only what is accepted as it runs, though a purpose taken back since was configured in the same page', () => {
    const { commands, loaders } = google(['marketing'], ['analytics']);
    expect(commands.slice(4)).toEqual([
      ['consent', 'update', ANALYTICS],
      ['config', GA.measurementId]
    ]);
    expect(loaders).toEqual([loader(ADS.conversionId)]);
  });

  it('configures only the service whose purpose was accepted, and adds the other to the one tag once its yes comes, in either order', () => {
    expect(google([])).toEqual({ commands: [], loaders: [], off: [undefined] });
    for (const [first, second, id, other, granted] of [
      ['analytics', 'marketing', GA.measurementId, ADS.conversionId, ANALYTICS],
      ['marketing', 'analytics', ADS.conversionId, GA.measurementId, MARKETING]
    ] as const) {
      const alone = [DENIED, ['consent', 'update', granted], ['js', 'date'], ['config', id]];
      // gtag.js loads from the ID of what the visitor agreed to, never the other's.
      expect(google([first])).toMatchObject({ commands: alone, loaders: [loader(id)] });
      expect(google([first], [first, second])).toMatchObject({
        commands: [...alone, ['consent', 'update', { ...ANALYTICS, ...MARKETING }], ['config', other]],
        loaders: [loader(id)]
      });
    }
  });

  it('tells each purpose’s services alone no, and drops what Google has not read yet for its ID', () => {
    const s = asking({ googleAnalytics: GA, googleAds: ADS, clarity: { projectId: 'abcde12345' } });
    const after = (purpose: 'analytics' | 'marketing', wrapped = false) => {
      // A command is a call's arguments, as gtag() pushes them.
      const send = function (..._: unknown[]) {
        return arguments;
      };
      const queue: unknown[] = [
        // The page's own code's may be frozen: none is changed itself.
        send('consent', 'update', Object.freeze({ ad_storage: 'granted', ad_user_data: 'granted', analytics_storage: 'granted' })),
        send('config', GA.measurementId),
        send('config', ADS.conversionId),
        send('event', 'form_submitted', { send_to: GA.measurementId }),
        send('event', 'conversion', { send_to: `${ADS.conversionId}/${ADS.label}` }),
        // The page's own code's, on the same queue.
        { event: 'own' },
        send('config', `${ADS.conversionId}0`)
      ];
      // The page's own code may wrap the queue's push, to log what goes by; gtag.js does once it has loaded.
      if (wrapped) queue.push = (...a) => Array.prototype.push.apply(queue, a);
      const said: unknown[] = [];
      const page: Record<string, unknown> = {
        dataLayer: queue,
        clarity: (...a: unknown[]) => said.push(a[0]),
        localStorage: { removeItem: (key: string) => said.push(key) },
        Array,
        Object
      };
      page.window = page;
      for (const denial of consentDenials(s.site, purpose)) new Script(`{ ${denial} }`).runInNewContext(page);
      return {
        queue: JSON.parse(JSON.stringify(queue.map((c) => ('length' in (c as object) ? Array.from(c as ArrayLike<unknown>) : c)))),
        said,
        disabled: page[`ga-disable-${GA.measurementId}`]
      };
    };
    const own = [{ event: 'own' }, ['config', `${ADS.conversionId}0`]];
    expect(after('marketing')).toEqual({
      // Each in its place: a grant still waiting is a denial of this purpose's signals, and its commands are emptied.
      queue: [
        ['consent', 'update', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'granted' }],
        ['config', GA.measurementId],
        {},
        ['event', 'form_submitted', { send_to: GA.measurementId }],
        {},
        ...own,
        ['consent', 'update', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' }]
      ],
      said: ['_gcl_ls'],
      disabled: undefined
    });
    expect(after('analytics')).toEqual({
      queue: [
        ['consent', 'update', { ad_storage: 'granted', ad_user_data: 'granted', analytics_storage: 'denied' }],
        {},
        ['config', ADS.conversionId],
        {},
        ['event', 'conversion', { send_to: `${ADS.conversionId}/${ADS.label}` }],
        ...own,
        ['consent', 'update', { analytics_storage: 'denied' }]
      ],
      said: ['consentv2'],
      disabled: true
    });
    for (const purpose of ['analytics', 'marketing'] as const) expect(after(purpose, true)).toEqual(after(purpose));
  });

  it('drops the events Plausible’s queue still holds once Analytics is taken back, its script yet to read them', () => {
    const s = asking({ plausible: { site: 'example.com' }, googleAds: ADS });
    const page: { window?: unknown; plausible?: { q: ArrayLike<unknown>[] } } = {};
    page.window = page;
    const record = integration('plausible').event!({ site: 'example.com' });
    new Script(`(${record})('Book', '/book')`).runInNewContext(page);
    expect(page.plausible?.q.map((c) => c[0])).toEqual(['Book']);
    expect(consentDenials(s.site, 'marketing').join()).not.toContain('plausible');
    for (const denial of consentDenials(s.site, 'analytics')) new Script(`{ ${denial} }`).runInNewContext(page);
    expect(page.plausible?.q).toHaveLength(0);
    // One whose script never came has no queue to empty.
    for (const denial of consentDenials(s.site, 'analytics')) new Script(`{ ${denial} }`).runInNewContext({ window: {} });
  });

  it('expires each purpose’s own cookies alone', () => {
    const s = both();
    const tracked = (purpose: 'analytics' | 'marketing') => `^(?:${integrationCookies(purposeIntegrations(s.site, purpose))})$`;
    expect(script(s)).toContain(
      `const TRACKED = { analytics: new RegExp(${JSON.stringify(tracked('analytics'))}), marketing: new RegExp(${JSON.stringify(tracked('marketing'))}) };`
    );
    expect(['_ga', '_gcl_au'].map((n) => new RegExp(tracked('analytics')).test(n))).toEqual([true, false]);
    expect(['_ga', '_gcl_au'].map((n) => new RegExp(tracked('marketing')).test(n))).toEqual([false, true]);
  });
});
