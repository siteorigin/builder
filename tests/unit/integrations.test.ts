/**
 * The analytics services Site settings sets up (#1946) beside Fathom: Plausible (by domain or script ID, on
 * plausible.io or the author's own address), Umami, Cloudflare Web Analytics and Google Analytics. What `site.update`
 * keeps and refuses, the tags the published website gets, what Builder's hidden windows leave out, and the consent
 * banner a site can ask with: what waits for it, and where the layout puts it.
 */
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { validateState } from '@engine/validate';
import { generateProject, publishedHead, STYLES_DIR } from '@generator/index';
import { CONSENT_CSS, CONSENT_TEMPLATE_ID, publishedHeadParts } from '@generator/privacy-consent';
import { addedIntegrations, integrationHead, integrationProblem, integrationSettings, quietRequest, rememberOwnIntegrations } from '@shared/integrations';
import { headCodeByConsent } from '@shared/site-code';
import { projectSummary } from '../../src/agent/context';
import { fieldKey, readField, shownField, typedText } from '../../src/renderer/src/lib/held';

const LAYOUT = 'src/routes/+layout.svelte';
const SITE_CSS = `${STYLES_DIR}/site.css`;
const VISITOR_TEXT = 'src/lib/siteorigin/runtime/visitor-text.js';

const fresh = () => createStarterState('blank', 'Riverside Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const integrations = (patch: Record<string, unknown>): EditOperation => ({ type: 'site.update', integrations: patch }) as EditOperation;
const refusal = (s: ProjectState, op: EditOperation) => {
  try {
    applyOperations(s, [op]);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('The operation was not refused.');
};

const UUID = '94db1cb1-74f4-4a40-ad6c-962362670409';
const TOKEN = '0123456789abcdef0123456789abcdef';

describe('the analytics services', () => {
  it('keeps each one’s settings in the form its service uses, from what an author pastes', () => {
    const s = run(
      fresh(),
      integrations({
        plausible: { site: ' https://Example.com/ ', host: 'Stats.Example.com/' },
        umami: { websiteId: UUID.toUpperCase() },
        cloudflare: { token: TOKEN.toUpperCase() },
        googleAnalytics: { measurementId: ' g-ab12cd34ef ' }
      })
    );
    expect(s.site.integrations).toEqual({ plausible: { site: 'example.com', host: 'https://stats.example.com' }, umami: { websiteId: UUID }, cloudflare: { token: TOKEN }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } });
    expect(addedIntegrations(s.site)).toEqual(['plausible', 'umami', 'cloudflare', 'googleAnalytics']);
    // A Plausible script ID keeps its case, pasted alone or as its script's address; a domain that starts pa- is a domain.
    for (const [typed, kept] of [
      ['pa-AbC123xyz_9', 'pa-AbC123xyz_9'],
      ['https://plausible.io/js/pa-AbC123xyz_9.js', 'pa-AbC123xyz_9'],
      ['pa-shop.example.com', 'pa-shop.example.com']
    ])
      expect(run(fresh(), integrations({ plausible: { site: typed } })).site.integrations?.plausible?.site, typed).toBe(kept);
  });

  it('writes each service’s own tags into the published head, in the order Site settings lists them', () => {
    const s = run(fresh(), integrations({ googleAnalytics: { measurementId: 'G-AB12CD34EF' }, cloudflare: { token: TOKEN }, umami: { websiteId: UUID }, plausible: { site: 'example.com' }, fathom: { siteId: 'ABCDEFGH' } }));
    expect(integrationHead(s.site).split('\n')).toEqual([
      '<script src="https://cdn.usefathom.com/script.js" data-site="ABCDEFGH" data-spa="auto" defer></script>',
      '<script defer data-domain="example.com" src="https://plausible.io/js/script.js"></script>',
      `<script defer src="https://cloud.umami.is/script.js" data-website-id="${UUID}"></script>`,
      `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${TOKEN}"}'></script>`,
      '<script async src="https://www.googletagmanager.com/gtag/js?id=G-AB12CD34EF"></script>',
      '<script>window.dataLayer = window.dataLayer || [];',
      'function gtag() { dataLayer.push(arguments); }',
      "gtag('js', new Date());",
      "gtag('config', 'G-AB12CD34EF');</script>"
    ]);
    // Plausible's own snippet for a script ID, reporting to the author's own address when it has one.
    const own = (settings: Record<string, string>) => integrationHead(run(fresh(), integrations({ plausible: settings })).site);
    expect(own({ site: 'pa-AbC123xyz' })).toBe(
      '<script async src="https://plausible.io/js/pa-AbC123xyz.js"></script>\n<script>window.plausible = window.plausible || function () { (plausible.q = plausible.q || []).push(arguments); };\nplausible.init = plausible.init || function (i) { plausible.o = i || {}; };\nplausible.init();</script>'
    );
    expect(own({ site: 'pa-AbC123xyz', host: 'https://stats.example.com' })).toContain('<script async src="https://stats.example.com/js/pa-AbC123xyz.js"></script>');
    expect(own({ site: 'pa-AbC123xyz', host: 'https://stats.example.com' })).toContain('plausible.init({ endpoint: "https://stats.example.com/api/event" });');
    expect(own({ site: 'example.com', host: 'https://stats.example.com' })).toBe('<script defer data-domain="example.com" src="https://stats.example.com/js/script.js"></script>');
    expect(integrationHead(run(fresh(), integrations({ umami: { websiteId: UUID, host: 'https://umami.example.com:8443' } })).site)).toBe(`<script defer src="https://umami.example.com:8443/script.js" data-website-id="${UUID}"></script>`);
  });

  it('refuses settings a service cannot use, saying which and why, and changes nothing in the batch', () => {
    const s = fresh();
    for (const [patch, message] of [
      [{ plausible: { site: 'not a domain' } }, /^Plausible Analytics: Enter the domain as Plausible knows the site/],
      [{ plausible: { site: 'example.com', host: 'http://stats.example.com' } }, /^Plausible Analytics: Enter the https:\/\/ address your own Plausible is served from/],
      [{ plausible: { site: 'example.com', host: 'https://stats.example.com/plausible' } }, /without a path/],
      [{ plausible: { site: 'example.com', host: 'https://user:secret@stats.example.com' } }, /without a path/],
      [{ plausible: { site: 'example.com', host: 'https://stats.example.com:99999' } }, /Enter the https:\/\/ address/],
      [{ umami: { websiteId: 'abc' } }, /^Umami: An Umami website ID looks like/],
      [{ cloudflare: { token: 'abc' } }, /^Cloudflare Web Analytics: A Cloudflare Web Analytics token is 32/],
      [{ googleAnalytics: { measurementId: 'GTM-ABC123' } }, /^Google Analytics: A Google Analytics measurement ID starts G-/],
      [{ googleAnalytics: { measurementId: 'UA-1234-1' } }, /starts G-/],
      [{ umami: { host: 'https://umami.example.com' } }, /^Umami: Enter the website ID/]
    ] as const)
      expect(refusal(s, integrations(patch)), JSON.stringify(patch)).toMatch(message);
    // One that cannot be used refuses the whole operation: the other is not added either.
    refusal(s, integrations({ fathom: { siteId: 'ABCDEFGH' }, umami: { websiteId: 'bad' } }));
    expect(s.site.integrations).toBeUndefined();
    expect(validateOperation({ type: 'site.update', integrations: { plausible: { site: 'example.com', host: '' }, googleAnalytics: null }, privacyConsent: true }).ok).toBe(true);
    for (const bad of [{ plausible: { domain: 'example.com' } }, { umami: { websiteId: UUID, extra: 1 } }, { googleAnalytics: { measurementId: 'G-'.padEnd(25, 'A') } }])
      expect(validateOperation({ type: 'site.update', integrations: bad }).ok, JSON.stringify(bad)).toBe(false);
  });

  it('changes only the settings given, removes an optional one given empty, and lets a hand edit be corrected one setting at a time', () => {
    let s = run(fresh(), integrations({ plausible: { site: 'example.com', host: 'https://stats.example.com' } }));
    s = run(s, integrations({ plausible: { site: 'pa-AbC123xyz' } }));
    expect(s.site.integrations?.plausible).toEqual({ site: 'pa-AbC123xyz', host: 'https://stats.example.com' });
    s = run(s, integrations({ plausible: { host: '' } }));
    expect(s.site.integrations?.plausible).toEqual({ site: 'pa-AbC123xyz' });
    s = run(s, integrations({ plausible: null }));
    expect(s.site.integrations).toBeUndefined();
    // Both settings of a hand-edited Umami are wrong: each is corrected on its own, and it runs once both are.
    s = fresh();
    s.site.integrations = { umami: { websiteId: 'bad', host: 'http://umami.example.com' } };
    expect(integrationProblem(s.site, 'umami')).toMatch(/^Website ID: /);
    s = run(s, integrations({ umami: { websiteId: UUID } }));
    expect(integrationSettings(s.site, 'umami')).toBeNull();
    expect(integrationProblem(s.site, 'umami')).toMatch(/^Custom domain: /);
    s = run(s, integrations({ umami: { host: 'https://umami.example.com' } }));
    expect(integrationSettings(s.site, 'umami')).toEqual({ websiteId: UUID, host: 'https://umami.example.com' });
  });

  it('reports each service a hand edit left unusable, and builds the website without it', () => {
    const s = fresh();
    s.site.integrations = { plausible: { site: 'example.com', host: 'ftp://x' }, cloudflare: { token: TOKEN }, googleAnalytics: { measurementId: 5 } } as never;
    const found = validateState(s).filter((d) => d.code === 'INTEGRATION_INVALID');
    expect(found.map((d) => d.site)).toEqual(['integrations.plausible', 'integrations.googleAnalytics']);
    expect(found[1].message).toBe('Google Analytics has settings it cannot use, so the website is built without it. Measurement ID: it is not text. Correct it in Site settings.');
    expect(integrationHead(s.site)).toBe(`<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${TOKEN}"}'></script>`);
  });

  it('holds a setting typed while the AI changes the same service, showing the one setting typed', () => {
    const s = run(fresh(), integrations({ plausible: { site: 'example.com', host: 'https://stats.example.com' } }));
    const host = integrations({ plausible: { host: 'https://plausible.example.org' } });
    expect(typedText(host)).toBe('https://plausible.example.org');
    const now = readField(run(s, integrations({ plausible: { host: 'https://a.example.net' } })), host)!;
    expect(now.found && shownField(host, now.value)).toBe('https://a.example.net');
    expect(typedText(integrations({ plausible: null }))).toBe('');
    // Each service's setting is its own field: a newer edit of one never replaces a held edit of another.
    const key = (patch: Record<string, unknown>) => fieldKey([integrations(patch)]);
    expect(key({ plausible: { host: 'https://a.example.net' } })).toBe(key({ plausible: { host: 'https://b.example.net' } }));
    expect(new Set([key({ plausible: { host: 'x' } }), key({ plausible: { site: 'x' } }), key({ fathom: { siteId: 'x' } }), key({ plausible: null })]).size).toBe(4);
  });

  it('tells the AI each service’s settings and whether visitors are asked first', () => {
    const s = run(fresh(), integrations({ umami: { websiteId: UUID }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }), { type: 'site.update', privacyConsent: true });
    expect(projectSummary(s, 1).site.siteCode).toEqual({ integrations: { umami: { websiteId: UUID }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }, privacyConsent: true });
  });
});

describe('Builder’s hidden windows', () => {
  it('send nothing to any service’s own servers', () => {
    for (const url of [
      'https://plausible.io/js/pa-AbC123xyz.js',
      'https://plausible.io/api/event',
      'https://cloud.umami.is/script.js',
      'https://gateway.umami.is/api/send',
      'https://static.cloudflareinsights.com/beacon.min.js',
      'https://cloudflareinsights.com/cdn-cgi/rum',
      'https://www.googletagmanager.com/gtag/js?id=G-AB12CD34EF',
      'https://region1.google-analytics.com/g/collect?v=2'
    ])
      expect(quietRequest(url, 'xhr'), url).toBe(true);
    expect(quietRequest('https://www.google.com/maps/embed', 'subFrame')).toBe(false);
  });

  it('send nothing to a self-hosted service of a site built in this run, and still load the rest of its host', () => {
    const s = run(fresh(), integrations({ plausible: { site: 'example.com', host: 'https://stats.quiet-test.example' }, umami: { websiteId: UUID, host: 'https://umami.quiet-test.example' } }));
    expect(quietRequest('https://stats.quiet-test.example/js/script.js', 'script')).toBe(false);
    rememberOwnIntegrations(s.site);
    expect(quietRequest('https://stats.quiet-test.example/js/script.js?v=2', 'script')).toBe(true);
    expect(quietRequest('https://stats.quiet-test.example/api/event', 'xhr')).toBe(true);
    expect(quietRequest('https://umami.quiet-test.example/script.js', 'script')).toBe(true);
    expect(quietRequest('https://umami.quiet-test.example/api/send', 'fetch')).toBe(true);
    expect(quietRequest('https://stats.quiet-test.example/logo.png', 'image')).toBe(false);
  });
});

describe('asking visitors for consent', () => {
  const VERIFY = '<meta name="google-site-verification" content="abc">';
  const LD = '<script type="application/ld+json">{"@type":"Organization"}</script>';
  const GTM = '<script>(function(w,d){w.dataLayer=w.dataLayer||[];})(window,document);</script>';

  it('holds back the head code’s scripts and early connections, and loads the rest at once', () => {
    const code = [
      VERIFY,
      LD,
      '<script type="importmap">{"imports":{}}</script>',
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">',
      `<link rel="preload" as="style" href="/a.css" onload="this.rel='stylesheet'">`,
      '<style>body{margin:0}</style>',
      GTM,
      '<script type="module" src="/m.js"></script>',
      '<script type="speculationrules">{"prerender":[]}</script>',
      '<link rel="preconnect" href="https://www.googletagmanager.com">',
      '<link rel="dns-prefetch" href="//connect.facebook.net">',
      '<link rel="preload" as="script" href="https://www.googletagmanager.com/gtm.js">',
      `<link rel="stylesheet" href="/b.css" onload="navigator.sendBeacon('/hit')">`,
      '<!-- a note -->'
    ].join('\n');
    const { now, waits } = headCodeByConsent(code);
    expect(now.split('\n')).toEqual([VERIFY, LD, '<script type="importmap">{"imports":{}}</script>', '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">', `<link rel="preload" as="style" href="/a.css" onload="this.rel='stylesheet'">`, '<style>body{margin:0}</style>']);
    expect(waits.split('\n')).toEqual([
      GTM,
      '<script type="module" src="/m.js"></script>',
      '<script type="speculationrules">{"prerender":[]}</script>',
      '<link rel="preconnect" href="https://www.googletagmanager.com">',
      '<link rel="dns-prefetch" href="//connect.facebook.net">',
      '<link rel="preload" as="script" href="https://www.googletagmanager.com/gtm.js">',
      `<link rel="stylesheet" href="/b.css" onload="navigator.sendBeacon('/hit')">`
    ]);
    expect(headCodeByConsent('<div>')).toEqual({ now: '', waits: '' });
  });

  it('puts what waits in an inert template, every integration in it, with the script that adds it once the visitor accepts', () => {
    const s = run(fresh(), integrations({ fathom: { siteId: 'ABCDEFGH' }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }), { type: 'site.update', headCode: `${VERIFY}\n${GTM}`, privacyConsent: true });
    const head = publishedHead(s);
    expect(head.startsWith(`${VERIFY}\n<template id="${CONSENT_TEMPLATE_ID}">\n<script src="https://cdn.usefathom.com/script.js"`)).toBe(true);
    expect(head).toContain(`${GTM}\n</template>\n<script>(() => {`);
    expect(head).toContain(`KEY = "so-consent:${s.manifest.projectId}"`);
    // Nothing outside the template loads a tracker before the choice.
    expect(head.slice(0, head.indexOf('<template')).match(/<script/g)).toBeNull();
    // What waits is fingerprinted: a new service asks again, a verification tag does not.
    const policy = (state: ProjectState) => /POLICY = "([0-9a-f]+)"/.exec(publishedHead(state))![1];
    expect(policy(run(s, { type: 'site.update', headCode: GTM }))).toBe(policy(s));
    expect(policy(run(s, integrations({ umami: { websiteId: UUID } })))).not.toBe(policy(s));
    // Without the setting, everything loads at once as before.
    expect(publishedHead(run(s, { type: 'site.update', privacyConsent: false }))).not.toContain('<template');
  });

  it('shows the banner after the skip link and its button after the footer, on the published website alone', () => {
    const s = run(fresh(), integrations({ googleAnalytics: { measurementId: 'G-AB12CD34EF' } }), { type: 'site.update', privacyConsent: true });
    const files = generateProject(s);
    const layout = files.get(LAYOUT)!;
    const skip = layout.indexOf('class="so-skip-link"');
    const banner = layout.indexOf('<section class="so-consent"');
    expect(skip).toBeGreaterThan(0);
    expect(banner).toBeGreaterThan(skip);
    expect(banner).toBeLessThan(layout.indexOf('{#if showHeader}'));
    expect(layout.slice(layout.lastIndexOf('{#if showFooter}'))).toMatch(/\{\/if\}\n\{#if !dev\}\n<div class="so-consent-settings" data-search-ignore>[\s\S]*data-so-consent="settings"[\s\S]*\{\/if\}\n$/);
    expect(layout).toContain(`<button type="button" class="so-consent__choice" data-so-consent="accept" lang={textLang('consentAccept')}>{text().consentAccept}</button>`);
    for (const generate of ['server', 'client'] as const) expect(() => compile(layout, { generate, filename: '+layout.svelte' })).not.toThrow();
    expect(files.get(SITE_CSS)).toContain(CONSENT_CSS);
    expect(files.get(VISITOR_TEXT)).toContain('"consentAccept": "Accept"');
    // The editor's preview has none of it.
    const dev = generateProject(s, { instrument: true }).get(LAYOUT)!;
    expect(dev).not.toContain('so-consent');
    expect(dev).not.toContain('googletagmanager');
  });

  it('asks nothing while nothing waits, and leaves the banner’s words and styles out of a site that never shows it', () => {
    const quiet = run(fresh(), { type: 'site.update', headCode: VERIFY, privacyConsent: true });
    expect(publishedHeadParts(quiet.site)).toEqual({ now: VERIFY, waits: '' });
    for (const s of [quiet, fresh()]) {
      const files = generateProject(s);
      expect(files.get(LAYOUT)).not.toContain('so-consent');
      expect(files.get(SITE_CSS)).not.toContain('.so-consent');
      expect(files.get(VISITOR_TEXT)).not.toContain('consentAccept');
    }
  });

  it('turns on and off, and asks while a hand edit leaves it anything but off', () => {
    let s = run(fresh(), { type: 'site.update', privacyConsent: true });
    expect(s.site.privacyConsent).toBe(true);
    s = run(s, { type: 'site.update', privacyConsent: false });
    expect(Object.hasOwn(s.site, 'privacyConsent')).toBe(false);
    s = run(s, integrations({ googleAnalytics: { measurementId: 'G-AB12CD34EF' } }));
    (s.site as { privacyConsent?: unknown }).privacyConsent = 'yes';
    expect(validateState(s).filter((d) => d.site === 'privacyConsent').map((d) => d.code)).toEqual(['INTEGRATION_INVALID']);
    expect(publishedHead(s)).toContain(`<template id="${CONSENT_TEMPLATE_ID}">`);
  });
});
