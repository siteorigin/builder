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
import { CONSENT_CSS, CONSENT_KEYS, CONSENT_TEMPLATE_ID, consentStorageKey, publishedHeadParts, showsConsent } from '@generator/privacy-consent';
import { addedIntegrations, forgetOwnIntegrations, integration, integrationHead, integrationProblem, integrationSettings, quietRequest, rememberOwnIntegrations } from '@shared/integrations';
import { headCodeChange } from '@engine/head-code-review';
import { headCodeByConsent } from '@shared/site-code';
import { projectSummary } from '../../src/agent/context';
import { checkHeld, fieldKey, readField, readFields, shownField, typedText } from '../../src/renderer/src/lib/held';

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
const PIRSCH = 'zddEQ4e6QGDno9GCe6dofGgWARPEyJWt';
const RYBBIT = 'a1b2c3d4e5f6';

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
    // An address with a port and no scheme is still an address.
    expect(run(fresh(), integrations({ umami: { websiteId: UUID, host: 'stats.example.com:8443' } })).site.integrations?.umami?.host).toBe('https://stats.example.com:8443');
    // A Plausible script ID keeps its case, pasted alone or as its script's address; a domain that starts pa- is a domain.
    for (const [typed, kept] of [
      ['pa-AbC123xyz_9', 'pa-AbC123xyz_9'],
      ['https://plausible.io/js/pa-AbC123xyz_9.js', 'pa-AbC123xyz_9'],
      ['pa-shop.example.com', 'pa-shop.example.com'],
      // An ID in an address's query is not its script's.
      ['https://example.com/?next=/js/pa-AbC123xyz.js', 'example.com'],
      ['https://plausible.io/js/pa-AbC123xyz', 'pa-AbC123xyz'],
      ['https://Example.com./landing?q=1', 'example.com'],
      ['bücher.example', 'xn--bcher-kva.example']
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
      [{ plausible: { site: 'example.com', host: 'https://stats.example.com/?x=1' } }, /without a path/],
      [{ plausible: { site: 'example.com', host: 'https://stats.example.com#x' } }, /without a path/],
      [{ fathom: { siteId: 'ABC' } }, /^Fathom Analytics: A Fathom site ID is a short code/],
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
    // Removing one leaves the others.
    s = run(s, integrations({ fathom: { siteId: 'ABCD' } }), integrations({ plausible: null }));
    expect(s.site.integrations).toEqual({ fathom: { siteId: 'ABCD' } });
    s = run(s, integrations({ fathom: null }));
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
    // In any order: one left without its website ID takes its address first.
    s = fresh();
    s.site.integrations = { umami: { host: 'http://umami.example.com' } } as never;
    s = run(s, integrations({ umami: { host: 'https://umami.example.com' } }));
    expect(integrationProblem(s.site, 'umami')).toMatch(/^Website ID: Enter the website ID/);
    s = run(s, integrations({ umami: { websiteId: UUID } }));
    expect(integrationSettings(s.site, 'umami')).toEqual({ websiteId: UUID, host: 'https://umami.example.com' });
    // A misspelt setting goes once the service is corrected in Site settings.
    s = fresh();
    s.site.integrations = { umami: { websiteId: UUID, hots: 'https://umami.example.com' } } as never;
    s = run(s, integrations({ umami: { host: 'https://umami.example.com' } }));
    expect(s.site.integrations?.umami).toEqual({ websiteId: UUID, host: 'https://umami.example.com' });
    expect(integrationSettings(s.site, 'umami')).not.toBeNull();
  });

  it('reports each service a hand edit left unusable, and builds the website without it', () => {
    const s = fresh();
    s.site.integrations = { plausible: { site: 'example.com', host: 'ftp://x' }, cloudflare: { token: TOKEN }, googleAnalytics: { measurementId: 5 } } as never;
    const found = validateState(s).filter((d) => d.code === 'INTEGRATION_INVALID');
    expect(found.map((d) => d.site)).toEqual(['integrations.plausible', 'integrations.googleAnalytics']);
    expect(found[1].message).toBe('Google Analytics has settings it cannot use, so the website is built without it. Measurement ID: it is not text. Correct it in Site settings.');
    expect(integrationHead(s.site)).toBe(`<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${TOKEN}"}'></script>`);
    expect(found.map((d) => d.severity)).toEqual(['warning', 'warning']);
    // A misspelt setting is never guessed at, nor an integration Builder does not have.
    const typo = fresh();
    typo.site.integrations = { umami: { websiteId: UUID, hots: 'https://umami.example.com' }, ummami: { websiteId: UUID } } as never;
    expect(integrationSettings(typo.site, 'umami')).toBeNull();
    expect(validateState(typo).filter((d) => d.code === 'INTEGRATION_INVALID').map((d) => [d.site, d.message])).toEqual([
      ['integrations.ummami', expect.stringMatching(/^“ummami” is not an integration Builder has/)],
      ['integrations.umami', expect.stringMatching(/“hots” is not one of its settings \(websiteId, host\)/)]
    ]);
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
    // A setting typed waits only on that setting: another service's change, or another setting of its own, is not one.
    const both = run(s, integrations({ umami: { websiteId: UUID } }));
    const base = readFields(both, [host])!.map((r) => (r.found ? r.value : undefined));
    expect(checkHeld(run(both, integrations({ umami: null })), [host], base).kind).toBe('apply');
    expect(checkHeld(run(both, integrations({ plausible: { site: 'pa-AbC123xyz' } })), [host], base).kind).toBe('apply');
    expect(checkHeld(run(both, integrations({ plausible: { host: 'https://a.example.net' } })), [host], base).kind).toBe('changed');
    expect(checkHeld(run(both, integrations({ plausible: null })), [host], base).kind).toBe('changed');
  });

  it('tells the AI each service’s settings and whether visitors are asked first', () => {
    const s = run(fresh(), integrations({ umami: { websiteId: UUID }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }), { type: 'site.update', privacyConsent: true });
    // Settings, not code: beside the site's code rather than in it, as they need no Developer mode.
    expect(projectSummary(s, 1).site).toMatchObject({ integrations: { umami: { websiteId: UUID }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }, privacyConsent: true });
    expect(projectSummary(s, 1).site).not.toHaveProperty('siteCode');
    // Off by a hand edit is off, as the website builds it.
    (s.site as { privacyConsent?: unknown }).privacyConsent = false;
    expect(projectSummary(s, 1).site).not.toHaveProperty('privacyConsent');
  });

  it('asks the author before the AI loads code from an address of its own choosing, as it does for head code', () => {
    const s = run(fresh(), integrations({ plausible: { site: 'example.com', host: 'https://stats.example.com' } }));
    const moved = run(s, integrations({ plausible: { host: 'https://elsewhere.example.net' } }));
    expect(headCodeChange(s, moved)).toMatchObject({ before: '<script defer data-domain="example.com" src="https://stats.example.com/js/script.js"></script>', after: '<script defer data-domain="example.com" src="https://elsewhere.example.net/js/script.js"></script>' });
    expect(headCodeChange(s, run(s, integrations({ umami: { websiteId: UUID, host: 'https://umami.example.net' } })))?.after).toContain('src="https://umami.example.net/script.js"');
    // A service's own address is no such change, nor a removal, nor clearing head code beside one.
    expect(headCodeChange(s, run(s, integrations({ googleAnalytics: { measurementId: 'G-AB12CD34EF' } })))).toBeNull();
    expect(headCodeChange(s, run(s, integrations({ plausible: { host: '' } })))).toBeNull();
    const coded = run(s, { type: 'site.update', headCode: '<meta name="a" content="b">' });
    expect(headCodeChange(coded, run(coded, { type: 'site.update', headCode: '' }))).toBeNull();
    expect(headCodeChange(coded, run(coded, integrations({ plausible: null })))).toBeNull();
  });
});

describe('Simple Analytics, Pirsch and Rybbit (#3609)', () => {
  it('adds each from what an author pastes, keeping it in the form its service uses', () => {
    const s = run(fresh(), integrations({ simpleAnalytics: { hostname: ' https://Staging.Example.com/ ' }, pirsch: { code: ` ${PIRSCH} ` }, rybbit: { siteId: RYBBIT.toUpperCase(), host: 'Rybbit.Example.com/' } }));
    expect(s.site.integrations).toEqual({ simpleAnalytics: { hostname: 'staging.example.com' }, pirsch: { code: PIRSCH }, rybbit: { siteId: RYBBIT, host: 'https://rybbit.example.com' } });
    // Simple Analytics needs nothing: it counts each visit under the hostname it is made on.
    const plain = run(fresh(), integrations({ simpleAnalytics: {} }));
    expect(plain.site.integrations).toEqual({ simpleAnalytics: {} });
    expect(addedIntegrations(plain.site)).toEqual(['simpleAnalytics']);
    expect(integrationSettings(plain.site, 'simpleAnalytics')).toEqual({});
    // Its hostname given empty goes, and it stays added.
    expect(run(s, integrations({ simpleAnalytics: { hostname: '' } })).site.integrations?.simpleAnalytics).toEqual({});
    // An older Rybbit site's number is its ID too.
    expect(run(fresh(), integrations({ rybbit: { siteId: '42' } })).site.integrations?.rybbit).toEqual({ siteId: '42' });
    // Listed where Site settings lists them, beside the other cookieless services.
    expect(addedIntegrations(run(s, integrations({ fathom: { siteId: 'ABCDEFGH' }, umami: { websiteId: UUID }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } })).site)).toEqual([
      'fathom',
      'simpleAnalytics',
      'pirsch',
      'umami',
      'rybbit',
      'googleAnalytics'
    ]);
    for (const id of ['simpleAnalytics', 'pirsch', 'rybbit'] as const) expect(integration(id).cookies, id).toBeUndefined();
  });

  it('writes each one’s tag into the published head', () => {
    const s = run(fresh(), integrations({ rybbit: { siteId: RYBBIT }, pirsch: { code: PIRSCH }, simpleAnalytics: {} }));
    expect(integrationHead(s.site).split('\n')).toEqual([
      '<script async src="https://scripts.simpleanalyticscdn.com/latest.js"></script>',
      `<script defer src="https://api.pirsch.io/pa.js" id="pianjs" data-code="${PIRSCH}"></script>`,
      `<script defer src="https://app.rybbit.io/api/script.js" data-site-id="${RYBBIT}"></script>`
    ]);
    const head = (patch: Record<string, unknown>) => integrationHead(run(fresh(), integrations(patch)).site);
    expect(head({ simpleAnalytics: { hostname: 'example.com' } })).toBe('<script async src="https://scripts.simpleanalyticscdn.com/latest.js" data-hostname="example.com"></script>');
    expect(head({ rybbit: { siteId: '42', host: 'https://rybbit.example.com:8443' } })).toBe('<script defer src="https://rybbit.example.com:8443/api/script.js" data-site-id="42"></script>');
    // The published website carries them; the editor's preview never does.
    const built = run(fresh(), integrations({ simpleAnalytics: {}, pirsch: { code: PIRSCH }, rybbit: { siteId: RYBBIT } }));
    const published = generateProject(built).get(LAYOUT)!;
    const preview = generateProject(built, { instrument: true }).get(LAYOUT)!;
    for (const src of ['scripts.simpleanalyticscdn.com/latest.js', 'api.pirsch.io/pa.js', 'app.rybbit.io/api/script.js']) {
      expect(published, src).toContain(src);
      expect(preview, src).not.toContain(src);
    }
  });

  it('refuses a value its service cannot use, saying which and why', () => {
    const s = fresh();
    for (const [patch, message] of [
      [{ simpleAnalytics: { hostname: 'not a domain' } }, /^Simple Analytics: Enter the domain of the website in Simple Analytics/],
      [{ simpleAnalytics: { hostname: 'localhost' } }, /^Simple Analytics: Enter the domain/],
      [{ pirsch: { code: 'abc' } }, /^Pirsch: A Pirsch identification code is 32 letters and digits/],
      [{ pirsch: { code: `${PIRSCH.slice(1)}-` } }, /^Pirsch: A Pirsch identification code/],
      [{ pirsch: {} }, /^Pirsch: Enter the identification code/],
      [{ rybbit: { siteId: 'a1b2c3' } }, /^Rybbit: A Rybbit site ID is 12 letters and digits/],
      [{ rybbit: { siteId: '0' } }, /^Rybbit: A Rybbit site ID/],
      [{ rybbit: { siteId: '2147483648' } }, /^Rybbit: A Rybbit site ID/],
      // An address with no host is no hostname: it is refused, never taken for an empty one.
      [{ simpleAnalytics: { hostname: 'file:///tmp' } }, /^Simple Analytics: Enter the domain/],
      [{ rybbit: { siteId: 'g1b2c3d4e5f6' } }, /^Rybbit: A Rybbit site ID/],
      [{ rybbit: { host: 'https://rybbit.example.com' } }, /^Rybbit: Enter the site ID/],
      [{ rybbit: { siteId: RYBBIT, host: 'http://rybbit.example.com' } }, /^Rybbit: Enter the https:\/\/ address your own Rybbit is served from/],
      [{ rybbit: { siteId: RYBBIT, host: 'https://rybbit.example.com/api' } }, /without a path/]
    ] as const)
      expect(refusal(s, integrations(patch)), JSON.stringify(patch)).toMatch(message);
    expect(validateOperation({ type: 'site.update', integrations: { simpleAnalytics: {}, pirsch: { code: PIRSCH }, rybbit: { siteId: RYBBIT, host: '' } } }).ok).toBe(true);
    for (const bad of [{ simpleAnalytics: { domain: 'example.com' } }, { pirsch: { code: 'A'.repeat(33) } }, { rybbit: { websiteId: RYBBIT } }])
      expect(validateOperation({ type: 'site.update', integrations: bad }).ok, JSON.stringify(bad)).toBe(false);
  });

  it('reports one a hand edit left unusable, and builds the website without it', () => {
    const s = fresh();
    s.site.integrations = { simpleAnalytics: { hostname: 'bad host' }, pirsch: { code: PIRSCH }, rybbit: { siteId: RYBBIT, hots: 'https://rybbit.example.com' } } as never;
    const found = validateState(s).filter((d) => d.code === 'INTEGRATION_INVALID');
    expect(found.map((d) => [d.site, d.message])).toEqual([
      ['integrations.simpleAnalytics', expect.stringMatching(/^Simple Analytics has settings it cannot use, so the website is built without it\. Hostname: /)],
      ['integrations.rybbit', expect.stringMatching(/“hots” is not one of its settings \(siteId, host\)/)]
    ]);
    expect(integrationHead(s.site)).toBe(`<script defer src="https://api.pirsch.io/pa.js" id="pianjs" data-code="${PIRSCH}"></script>`);
    // Nor is a hostname with no host taken for none, or a setting with an empty name for no setting at all.
    for (const settings of [{ hostname: 'file:///tmp' }, { '': 'typo' }]) {
      const odd = fresh();
      odd.site.integrations = { simpleAnalytics: settings } as never;
      expect(integrationSettings(odd.site, 'simpleAnalytics'), JSON.stringify(settings)).toBeNull();
      expect(validateState(odd).filter((d) => d.code === 'INTEGRATION_INVALID').map((d) => d.site), JSON.stringify(settings)).toEqual(['integrations.simpleAnalytics']);
    }
    expect(run(fresh(), integrations({ rybbit: { siteId: '2147483647' } })).site.integrations?.rybbit).toEqual({ siteId: '2147483647' });
  });

  it('asks the author before the AI points Rybbit at an address of its own choosing', () => {
    const s = run(fresh(), integrations({ rybbit: { siteId: RYBBIT } }));
    expect(headCodeChange(s, run(s, integrations({ rybbit: { host: 'https://rybbit.example.net' } })))?.after).toContain('src="https://rybbit.example.net/api/script.js"');
    expect(headCodeChange(s, run(s, integrations({ pirsch: { code: PIRSCH }, simpleAnalytics: { hostname: 'example.com' } })))).toBeNull();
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
      'https://region1.google-analytics.com/g/collect?v=2',
      'https://scripts.simpleanalyticscdn.com/latest.js',
      'https://queue.simpleanalyticscdn.com/events',
      'https://api.pirsch.io/pa.js',
      'https://api.pirsch.io/hit?code=x',
      `https://app.rybbit.io/api/script.js`,
      `https://app.rybbit.io/api/site/tracking-config/${RYBBIT}`,
      'https://app.rybbit.io/api/track'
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
    // A self-hosted Rybbit's script, the tracking settings it fetches as it loads, and its reports.
    const rybbit = run(fresh(), integrations({ rybbit: { siteId: RYBBIT, host: 'https://rybbit.quiet-test.example' } }));
    const at = (path: string) => `https://rybbit.quiet-test.example${path}`;
    expect(quietRequest(at(`/api/site/tracking-config/${RYBBIT}`), 'fetch')).toBe(false);
    rememberOwnIntegrations(rybbit.site);
    for (const path of ['/api/script.js', `/api/site/tracking-config/${RYBBIT}`, '/api/track', '/api/identify', '/api/replay.js', `/api/session-replay/record/${RYBBIT}`, `/api/site/${RYBBIT}/feature-flags/evaluate`])
      expect(quietRequest(at(path), 'fetch'), path).toBe(true);
    expect(quietRequest(at('/'), 'mainFrame')).toBe(false);
    // A script ID's own script, and none of it once the project closes.
    rememberOwnIntegrations(run(fresh(), integrations({ plausible: { site: 'pa-AbC123xyz', host: 'https://stats.quiet-test.example' } })).site);
    expect(quietRequest('https://stats.quiet-test.example/js/pa-AbC123xyz.js', 'script')).toBe(true);
    forgetOwnIntegrations();
    expect(quietRequest('https://stats.quiet-test.example/js/script.js', 'script')).toBe(false);
    expect(quietRequest('https://cdn.usefathom.com/script.js', 'script')).toBe(true);
  });
});

describe('asking visitors for consent', () => {
  const VERIFY = '<meta name="google-site-verification" content="abc">';
  const LD = '<script type="application/ld+json">{"@type":"Organization"}</script>';
  const slot = (n: number) => `<meta name="so-consent-slot" content="${n}">`;
  const GTM = '<script>(function(w,d){w.dataLayer=w.dataLayer||[];})(window,document);</script>';

  it('holds back the head code’s scripts, early connections and outside stylesheets, and loads the rest at once', () => {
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
      '<link rel="preload" as="image" href="/hero.png" imagesrcset="https://px.example.net/i.gif 1x">',
      '<script type="text&sol;javascript">track()</script>',
      `<link rel="stylesheet" href="/c.css" media="print" onload="this.onload=null; this.media='all'">`,
      '<link rel="preload" as="font" href="/f.woff2" crossorigin>',
      '<link rel="preload" as="fetch" href="https://px.example.net/hit" crossorigin>',
      '<link rel="&Tab;preload" as="style" href="https://px.example.net/a.css">',
      '<script type="webbundle">{"source":"https://px.example.net/b.wbn","resources":[]}</script>',
      '<script language="vbscript" src="/old.vbs"></script>',
      '<!-- a note -->'
    ].join('\n');
    const { now, waits } = headCodeByConsent(code);
    expect(now.split('\n')).toEqual([
      VERIFY,
      LD,
      '<script type="importmap">{"imports":{}}</script>',
      slot(0),
      `<link rel="preload" as="style" href="/a.css" onload="this.rel='stylesheet'">`,
      '<style>body{margin:0}</style>',
      slot(1),
      `<link rel="stylesheet" href="/c.css" media="print" onload="this.onload=null; this.media='all'">`,
      '<link rel="preload" as="font" href="/f.woff2" crossorigin>',
      slot(2)
    ]);
    expect(waits.split('\n')).toEqual([
      '<link data-so-consent-slot="0" rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">',
      GTM,
      '<script type="module" src="/m.js"></script>',
      '<script type="speculationrules">{"prerender":[]}</script>',
      '<link rel="preconnect" href="https://www.googletagmanager.com">',
      '<link rel="dns-prefetch" href="//connect.facebook.net">',
      '<link rel="preload" as="script" href="https://www.googletagmanager.com/gtm.js">',
      `<link data-so-consent-slot="1" rel="stylesheet" href="/b.css" onload="navigator.sendBeacon('/hit')">`,
      '<link rel="preload" as="image" href="/hero.png" imagesrcset="https://px.example.net/i.gif 1x">',
      '<script type="text&sol;javascript">track()</script>',
      '<link rel="preload" as="fetch" href="https://px.example.net/hit" crossorigin>',
      '<link data-so-consent-slot="2" rel="&Tab;preload" as="style" href="https://px.example.net/a.css">',
      '<script type="webbundle">{"source":"https://px.example.net/b.wbn","resources":[]}</script>',
      '<script language="vbscript" src="/old.vbs"></script>'
    ]);
    expect(headCodeByConsent('<div>')).toEqual({ now: '', waits: '' });
  });

  it('holds back every stylesheet and style or font preload from another server, however its address is written', () => {
    const outside = [
      'href="https://fonts.googleapis.com/css2?family=Inter&display=swap"',
      'href="http://cdn.example.net/a.css"',
      'href="//fonts.gstatic.com/a.css"',
      'href=" HTTPS://cdn.example.net/a.css "',
      'href="\\\\cdn.example.net\\a.css"',
      'href="/\\cdn.example.net/a.css"',
      'href="ht&#9;tps://cdn.example.net/a.css"',
      'href="&#104;ttps://cdn.example.net/a.css"',
      'href="https&colon;//cdn.example.net/a.css"',
      'href="&sol;&sol;cdn.example.net/a.css"',
      // Another server on a page served over HTTP, or over HTTPS, alone.
      'href="https:cdn.example.net/a.css"',
      'href="https:/cdn.example.net/a.css"',
      'href="http:cdn.example.net/a.css"',
      // A reference the browser reads as another character (an em dash) than its number says.
      'href="https://cdn&#151;example.net/a.css"'
    ];
    for (const href of outside) {
      for (const rel of ['rel="stylesheet"', 'rel="alternate STYLESHEET"', 'rel="preload" as="style"', 'rel="preload" as="font" crossorigin']) {
        const link = `<link ${rel} ${href}>`;
        expect(headCodeByConsent(link).waits, link).toContain(href);
        expect(headCodeByConsent(link).now, link).toBe(rel.includes('font') ? '' : slot(0));
      }
    }
    // The site's own files, and addresses that ask no server for anything, load at once.
    for (const href of ['href="/a.css"', 'href="a.css"', 'href="../fonts/a.woff2"', 'href="/a.css?family=A&b;=1"', 'href="data:text/css,body{}"', 'href=""', 'href="?v=1"', 'media="print"']) {
      for (const rel of ['rel="stylesheet"', 'rel="preload" as="font"']) {
        const link = `<link ${rel} ${href}>`;
        expect(headCodeByConsent(link), link).toEqual({ now: link, waits: '' });
      }
    }
    // What may style the page keeps its place: a <style> with a handler, and a preload its handler makes a stylesheet.
    for (const held of ['<style onload="this.onload=null">a{}</style>', `<link rel="preload" as="fetch" href="/a.css" onload="this.rel='stylesheet'">`]) expect(headCodeByConsent(held).now, held).toBe(slot(0));
    // A link that fetches nothing early stays, wherever it points.
    const canonical = '<link rel="canonical" href="https://example.com/">';
    expect(headCodeByConsent(canonical)).toEqual({ now: canonical, waits: '' });
  });

  it('asks a site whose only third-party request is a font stylesheet', () => {
    const s = run(fresh(), { type: 'site.update', headCode: '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">', privacyConsent: true });
    expect(showsConsent(s)).toBe(true);
    const head = publishedHead(s);
    expect(head.indexOf('<template')).toBeGreaterThan(0);
    expect(head.slice(0, head.indexOf('<template'))).not.toContain('fonts.googleapis.com');
    expect(head.slice(head.indexOf('<template'), head.indexOf('</template>'))).toContain('fonts.googleapis.com');
    // Without the setting it loads where it stands, with no slot.
    expect(publishedHead(run(s, { type: 'site.update', privacyConsent: false }))).toBe('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">');
  });

  it('puts what waits in an inert template, every integration in it, with the script that adds it once the visitor accepts', () => {
    const s = run(fresh(), integrations({ fathom: { siteId: 'ABCDEFGH' }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }), { type: 'site.update', headCode: `${VERIFY}\n${GTM}`, privacyConsent: true });
    const head = publishedHead(s);
    expect(head.startsWith(`${VERIFY}\n<template id="${CONSENT_TEMPLATE_ID}">\n<script src="https://cdn.usefathom.com/script.js"`)).toBe(true);
    expect(head).toContain(`${GTM}\n</template>\n<script>(() => {`);
    expect(head).toContain(`KEY = "so-consent:${s.manifest.projectId}:"`);
    // Nothing outside the template loads a tracker before the choice.
    expect(head.slice(0, head.indexOf('<template')).match(/<script/g)).toBeNull();
    // What waits is fingerprinted: a new service asks again, a verification tag does not.
    const policy = (state: ProjectState) => /POLICY = "([0-9a-f]+)"/.exec(publishedHead(state))![1];
    expect(policy(run(s, { type: 'site.update', headCode: GTM }))).toBe(policy(s));
    expect(policy(run(s, integrations({ umami: { websiteId: UUID } })))).not.toBe(policy(s));
    expect(policy(run(s, integrations({ googleAnalytics: { measurementId: 'G-AB12CD34EG' } })))).not.toBe(policy(s));
    // Remembered per project and the path it is published under.
    expect(consentStorageKey(s)).toBe(`so-consent:${s.manifest.projectId}:`);
    expect(consentStorageKey(run(s, { type: 'site.update', baseUrl: 'https://example.com/studio/' }))).toBe(`so-consent:${s.manifest.projectId}:/studio`);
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
      for (const key of CONSENT_KEYS) expect(files.get(VISITOR_TEXT)).not.toContain(key);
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
