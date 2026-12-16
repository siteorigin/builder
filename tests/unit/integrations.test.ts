/**
 * The analytics services Site settings sets up (#1946) beside Fathom: Plausible (by domain or script ID, on
 * plausible.io or the author's own address), Umami, Cloudflare Web Analytics and Google Analytics. What `site.update`
 * keeps and refuses, the tags the published website gets, what SiteOrigin Studio's hidden windows leave out, and the consent
 * banner a site can ask with: what waits for it, and where the layout puts it.
 */
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { ProjectState, SiteDoc } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject, publishedHead, STYLES_DIR } from '@generator/index';
import { formEventsScript } from '@generator/form-events';
import {
  CONSENT_CSS,
  CONSENT_KEYS,
  CONSENT_TEMPLATE_IDS,
  consentStorageKey,
  publishedHeadParts,
  showsConsent
} from '@generator/privacy-consent';
import {
  addedIntegrations,
  BETTERLOOP_SCRIPT,
  consentDenials,
  forgetOwnIntegrations,
  googleTag,
  integration,
  INTEGRATION_CATEGORIES,
  integrationCookies,
  integrationFacts,
  INTEGRATIONS,
  integrationHead,
  integrationKeywords,
  integrationMatches,
  integrationProblem,
  integrationSettings,
  integrationsPlacement,
  integrationStatus,
  PAGE_CHANGE_EVENT,
  quietRequest,
  rememberOwnIntegrations,
  tellsPageChanges
} from '@shared/integrations';
import { PAGE_CHANGES_JS } from '@generator/runtime-files';
import { headCodeChange } from '@engine/head-code-review';
import { headCodeByConsent } from '@shared/site-code';
import { projectSummary } from '../../src/agent/context';
import { checkHeld, fieldKey, readField, readFields, shownField, typedText } from '@shared/held';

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
    expect(s.site.integrations).toEqual({
      plausible: { site: 'example.com', host: 'https://stats.example.com' },
      umami: { websiteId: UUID },
      cloudflare: { token: TOKEN },
      googleAnalytics: { measurementId: 'G-AB12CD34EF' }
    });
    expect(addedIntegrations(s.site)).toEqual(['plausible', 'umami', 'cloudflare', 'googleAnalytics']);
    // An address with a port and no scheme is still an address.
    expect(run(fresh(), integrations({ umami: { websiteId: UUID, host: 'stats.example.com:8443' } })).site.integrations?.umami?.host).toBe(
      'https://stats.example.com:8443'
    );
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

  it('reads the host of a pasted Plausible script address as the custom domain, none for plausible.io', () => {
    const site = integration('plausible').fields[0];
    const long = `https://stats.example.com/js/pa-AbC123xyz.js?${'a'.repeat(300)}`;
    for (const [typed, host, id = 'pa-AbC123xyz'] of [
      ['https://plausible.io/js/pa-AbC123xyz.js', ''],
      ['https://Stats.Example.com./js/pa-AbC123xyz.js', 'https://stats.example.com'],
      ['stats.example.com:8443/js/pa-AbC123xyz.js', 'https://stats.example.com:8443'],
      ['//stats.example.com/js/pa-AbC123xyz.js', 'https://stats.example.com'],
      // A domain as long as one may be: the setting's limit falls inside the ID, so only the whole address reads right.
      [`https://${`${'s'.repeat(60)}.`.repeat(3)}example/js/pa-AbC123xyz.js`, `https://${`${'s'.repeat(60)}.`.repeat(3)}example`],
      // And an ID the limit would cut short, leaving one that still reads as an ID.
      [
        `https://${`${'s'.repeat(60)}.`.repeat(3)}example/js/pa-AbC123xyz${'z'.repeat(50)}.js`,
        `https://${`${'s'.repeat(60)}.`.repeat(3)}example`,
        `pa-AbC123xyz${'z'.repeat(50)}`
      ],
      // Only plausible.io's https address needs no custom domain.
      ['http://plausible.io/js/pa-AbC123xyz.js', 'http://plausible.io'],
      ['https://plausible.io:8443/js/pa-AbC123xyz.js', 'https://plausible.io:8443'],
      ['https://me:secret@stats.example.com/js/pa-AbC123xyz.js', 'https://me:secret@stats.example.com'],
      // Kept as it is served, for the custom domain's check to refuse.
      ['http://stats.example.com/js/pa-AbC123xyz.js', 'http://stats.example.com'],
      [long, 'https://stats.example.com']
    ]) {
      expect(site.text(typed), typed).toBe(id);
      expect(site.fills!(typed), typed).toEqual({ host });
    }
    for (const typed of [
      'example.com',
      'pa-AbC123xyz',
      'https://example.com/?next=/js/pa-AbC123xyz.js',
      'https://stats.example.com/js/script.js'
    ])
      expect(site.fills!(typed), typed).toBeNull();
  });

  it('holds a pasted script address’s two settings together, showing both, whichever the AI changed', () => {
    const s = run(fresh(), integrations({ plausible: { site: 'pa-AbC123xyz', host: 'https://stats.example.com' } }));
    const pasted = integrations({ plausible: { site: 'pa-NeW456abc', host: 'https://stats.example.com' } });
    expect(typedText(pasted)).toBe('pa-NeW456abc, https://stats.example.com');
    const moved = run(s, integrations({ plausible: { host: 'https://other.example.net' } }));
    const base = readFields(s, [pasted])!;
    expect(checkHeld(moved, [pasted], base).kind).toBe('changed');
    expect(checkHeld(run(s, integrations({ plausible: { site: 'pa-OtHer789de' } })), [pasted], base).kind).toBe('changed');
    const now = readField(moved, pasted)!;
    expect(now.found && shownField(pasted, now.value)).toBe('pa-AbC123xyz, https://other.example.net');
    expect(typedText(integrations({ plausible: { site: 'pa-NeW456abc', host: '' } }))).toBe('pa-NeW456abc');
  });

  it('writes each service’s own tags into the published head, in the order Site settings lists them', () => {
    const s = run(
      fresh(),
      integrations({
        googleAnalytics: { measurementId: 'G-AB12CD34EF' },
        cloudflare: { token: TOKEN },
        umami: { websiteId: UUID },
        plausible: { site: 'example.com' },
        fathom: { siteId: 'ABCDEFGH' }
      })
    );
    // Fathom counts the browser's address, not the canonical link SvelteKit has yet to change as it pushes the next
    // page's; Umami leaves out a fragment, so a jump to an anchor is no new page (tests/e2e/published-analytics.ts).
    expect(integrationHead(s.site).split('\n')).toEqual([
      '<script src="https://cdn.usefathom.com/script.js" data-site="ABCDEFGH" data-spa="auto" data-canonical="false" defer></script>',
      '<script defer data-domain="example.com" src="https://plausible.io/js/script.js"></script>',
      `<script defer src="https://cloud.umami.is/script.js" data-website-id="${UUID}" data-exclude-hash="true"></script>`,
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
    expect(own({ site: 'pa-AbC123xyz', host: 'https://stats.example.com' })).toContain(
      '<script async src="https://stats.example.com/js/pa-AbC123xyz.js"></script>'
    );
    expect(own({ site: 'pa-AbC123xyz', host: 'https://stats.example.com' })).toContain(
      'plausible.init({ endpoint: "https://stats.example.com/api/event" });'
    );
    expect(own({ site: 'example.com', host: 'https://stats.example.com' })).toBe(
      '<script defer data-domain="example.com" src="https://stats.example.com/js/script.js"></script>'
    );
    expect(integrationHead(run(fresh(), integrations({ umami: { websiteId: UUID, host: 'https://umami.example.com:8443' } })).site)).toBe(
      `<script defer src="https://umami.example.com:8443/script.js" data-website-id="${UUID}" data-exclude-hash="true"></script>`
    );
  });

  it('tells a Google Analytics author to keep on the history setting it needs to count the pages after the first', () => {
    // The setting lives with Google's web stream, out of the page's reach (tests/e2e/published-analytics.ts): Site settings
    // says it once the service is added.
    expect(integration('googleAnalytics').setup).toContain('Page changes based on browser history events');
    // The services that follow the pages themselves ask for nothing of the kind.
    for (const other of INTEGRATIONS.filter((i) => i.id !== 'googleAnalytics'))
      expect(other.setup ?? '', other.id).not.toContain('browser history');
  });

  it('takes a proxied or renamed script and collector, written into the tag as each service reads them (#3618)', () => {
    const tag = (id: 'plausible' | 'umami', settings: Record<string, string>) =>
      integrationHead(run(fresh(), integrations({ [id]: settings })).site);
    // Kept as a path on the site's own domain, or an https address with its host as a browser reads it.
    const kept = run(
      fresh(),
      integrations({ plausible: { site: 'example.com', script: ' /stats/js/script.js ', collector: 'Stats.Example.com/p/api/event' } })
    ).site.integrations?.plausible;
    expect(kept).toEqual({ site: 'example.com', script: '/stats/js/script.js', collector: 'https://stats.example.com/p/api/event' });
    // Plausible's own proxy setup: the script and where it reports, both on the site's domain.
    expect(tag('plausible', { site: 'example.com', script: '/stats/js/script.js', collector: '/stats/api/event' })).toBe(
      '<script defer data-domain="example.com" data-api="/stats/api/event" src="/stats/js/script.js"></script>'
    );
    // A script given alone reports beside it, where Plausible's proxy guides put it; a renamed one from its folder.
    expect(tag('plausible', { site: 'example.com', script: '/stats/js/script.js' })).toContain('data-api="/stats/api/event"');
    expect(tag('plausible', { site: 'example.com', script: 'https://cdn.example.com/a/b.js' })).toContain(
      'data-api="https://cdn.example.com/a/api/event"'
    );
    // Beside the custom domain, either address replaces only its own part.
    expect(tag('plausible', { site: 'example.com', host: 'https://stats.example.com', collector: '/stats/api/event' })).toBe(
      '<script defer data-domain="example.com" data-api="/stats/api/event" src="https://stats.example.com/js/script.js"></script>'
    );
    expect(tag('plausible', { site: 'example.com', host: 'https://stats.example.com', script: '/s.js' })).toBe(
      '<script defer data-domain="example.com" data-api="https://stats.example.com/api/event" src="/s.js"></script>'
    );
    // A script ID's own snippet, served and reporting through the proxy.
    const pa = tag('plausible', { site: 'pa-AbC123xyz', script: '/stats/js/pa-AbC123xyz.js' });
    expect(pa).toContain('<script async src="/stats/js/pa-AbC123xyz.js"></script>');
    expect(pa).toContain('plausible.init({ endpoint: "/stats/api/event" });');
    // Umami's tracker adds /api/send to the host it is given.
    expect(tag('umami', { websiteId: UUID, script: '/stats/script.js', collector: '/stats/api/send' })).toBe(
      `<script defer src="/stats/script.js" data-website-id="${UUID}" data-host-url="/stats" data-exclude-hash="true"></script>`
    );
    expect(tag('umami', { websiteId: UUID, script: '/stats/script.js' })).toContain('data-host-url="/stats"');
    expect(tag('umami', { websiteId: UUID, script: '/u.js', collector: '/api/send' })).toContain('data-host-url="/"');
    // A collector given wins over the one beside the script, and a custom domain over the script's folder.
    expect(tag('umami', { websiteId: UUID, script: '/assets/u.js', collector: '/reports/api/send' })).toBe(
      `<script defer src="/assets/u.js" data-website-id="${UUID}" data-host-url="/reports" data-exclude-hash="true"></script>`
    );
    expect(tag('umami', { websiteId: UUID, script: '/assets/u.js', host: 'https://umami.example.com' })).toBe(
      `<script defer src="/assets/u.js" data-website-id="${UUID}" data-host-url="https://umami.example.com" data-exclude-hash="true"></script>`
    );
    // A percent escape is kept as typed.
    expect(tag('plausible', { site: 'example.com', script: '/stats/s%2D1.js' })).toContain('src="/stats/s%2D1.js"');
    expect(tag('umami', { websiteId: UUID, host: 'https://umami.example.com', collector: 'https://collect.example.com/api/send' })).toBe(
      `<script defer src="https://umami.example.com/script.js" data-website-id="${UUID}" data-host-url="https://collect.example.com" data-exclude-hash="true"></script>`
    );
    // An origin alone keeps the tag it always had.
    expect(tag('plausible', { site: 'example.com', host: 'https://stats.example.com' })).toBe(
      '<script defer data-domain="example.com" src="https://stats.example.com/js/script.js"></script>'
    );
    expect(tag('umami', { websiteId: UUID, host: 'https://umami.example.com' })).toBe(
      `<script defer src="https://umami.example.com/script.js" data-website-id="${UUID}" data-exclude-hash="true"></script>`
    );
    // Refused: anything but https, a query, credentials, a dot segment (plain or escaped), another host's path, and
    // anything a tag would need escaping for; Umami's collector must end where its tracker sends.
    for (const [patch, message] of [
      [
        { plausible: { site: 'example.com', script: 'http://stats.example.com/js/script.js' } },
        /^Plausible Analytics: Enter the script’s https:\/\/ address, or its path on the site’s own domain/
      ],
      [
        { plausible: { site: 'example.com', collector: '/stats/api/event?x=1' } },
        /^Plausible Analytics: Enter the collector’s https:\/\/ address/
      ],
      [{ plausible: { site: 'example.com', script: 'https://user:pw@stats.example.com/s.js' } }, /Enter the script’s https/],
      [{ plausible: { site: 'example.com', script: '/stats/../s.js' } }, /Enter the script’s https/],
      [{ plausible: { site: 'example.com', script: '/stats/%2E%2e/s.js' } }, /Enter the script’s https/],
      [{ plausible: { site: 'example.com', script: '/stats/./s.js' } }, /Enter the script’s https/],
      [{ plausible: { site: 'example.com', script: 'https://stats.example.com/a/%2e/s.js' } }, /Enter the script’s https/],
      [{ plausible: { site: 'example.com', script: '/stats/a%2Fb.js' } }, /Enter the script’s https/],
      [{ plausible: { site: 'example.com', script: '/stats/a%5cb.js' } }, /Enter the script’s https/],
      [{ plausible: { site: 'example.com', script: '//evil.example/s.js' } }, /Enter the script’s https/],
      [{ plausible: { site: 'example.com', script: 'https://stats.example.com' } }, /Enter the script’s https/],
      [{ plausible: { site: 'example.com', script: '/s.js" onload="x' } }, /Enter the script’s https/],
      [{ plausible: { site: 'pa-AbC123xyz', collector: '/a/</script><script>alert(1)</script>' } }, /Enter the collector’s https/],
      [{ umami: { websiteId: UUID, collector: '/stats/collect' } }, /^Umami: Umami’s script sends visits to an address ending \/api\/send/]
    ] as const)
      expect(refusal(fresh(), integrations(patch)), JSON.stringify(patch)).toMatch(message);
  });

  it('tells Google the visitor’s consent in Consent Mode v2 on a site that asks, and is Google’s own snippet on one that does not', () => {
    const s = run(fresh(), integrations({ googleAnalytics: { measurementId: 'G-AB12CD34EF' }, fathom: { siteId: 'ABCDEFGH' } }), {
      type: 'site.update',
      privacyConsent: true
    });
    // Every signal denied by default, then analytics storage alone granted, before the ID is configured and gtag.js loads.
    expect(integrationHead(s.site).split('\n')).toEqual([
      '<script src="https://cdn.usefathom.com/script.js" data-site="ABCDEFGH" data-spa="auto" data-canonical="false" defer></script>',
      '<script>window.dataLayer = window.dataLayer || [];',
      'function gtag() { dataLayer.push(arguments); }',
      "gtag('consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' });",
      "gtag('consent', 'update', { analytics_storage: 'granted' });",
      "gtag('js', new Date());",
      "gtag('config', 'G-AB12CD34EF');</script>",
      '<script async src="https://www.googletagmanager.com/gtag/js?id=G-AB12CD34EF"></script>'
    ]);
    // All of it waits for the visitor, and the consent script denies every signal again on a withdrawal.
    const head = publishedHead(s);
    const held = head.slice(head.indexOf('<template'), head.indexOf('</template>'));
    expect(held).toContain("gtag('consent', 'default'");
    const script = head.slice(head.indexOf('</template>'));
    expect(script).toContain(
      `const denied = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' }, command = function () { return arguments; };\n\t\t\t\tqueue.push(command('consent', 'update', denied));`
    );
    // A site without the Google tag has nothing to tell it.
    const fathom = publishedHead(run(s, integrations({ googleAnalytics: null })));
    expect(fathom).toContain('const DENY = {};');
    expect(fathom).not.toContain('dataLayer');
    // Not asked, nothing about consent: the tag as Google gives it.
    const open = publishedHead(run(s, { type: 'site.update', privacyConsent: false }));
    expect(open).not.toContain("'consent'");
    expect(open).toContain(
      `<script async src="https://www.googletagmanager.com/gtag/js?id=G-AB12CD34EF"></script>\n<script>window.dataLayer`
    );
  });

  it('loads gtag.js once for every Google service on the page, each configured in turn', () => {
    for (const granted of [null, ['analytics_storage', 'ad_storage', 'ad_user_data'] as const]) {
      const tag = googleTag(['G-AB12CD34EF', 'AW-123456789'], granted);
      expect(tag.match(/googletagmanager/g)).toHaveLength(1);
      expect(tag).toContain('gtag/js?id=G-AB12CD34EF"');
      expect(tag).toContain("gtag('config', 'G-AB12CD34EF');\ngtag('config', 'AW-123456789');</script>");
    }
    // The signals granted go in Google's own order, whatever order the services named them in.
    expect(googleTag(['AW-123456789'], ['ad_user_data', 'analytics_storage', 'ad_storage'])).toContain(
      "gtag('consent', 'update', { ad_storage: 'granted', ad_user_data: 'granted', analytics_storage: 'granted' });"
    );
  });

  it('knows which services count the forms the website sends, and says where Plausible needs a goal to show them (#3613)', () => {
    expect(INTEGRATIONS.filter((i) => i.formEvent).map((i) => i.id)).toEqual([
      'fathom',
      'plausible',
      'simpleAnalytics',
      'pirsch',
      'umami',
      'rybbit',
      'goatcounter',
      'clarity',
      'googleAnalytics',
      'googleAds',
      'posthog',
      'matomo',
      'ahrefs',
      'datafast',
      'cabin',
      'openpanel',
      'swetrix',
      'vemetric',
      'seline',
      'clicky',
      'betterloop',
      'pinterestTag',
      'tiktokPixel',
      'linkedinInsight',
      'metaPixel'
    ]);
    expect(integration('plausible').setup).toContain('To see the forms sent, add “Form submitted” as a custom event goal in Plausible.');
  });

  it('sets up Betterloop from a public write key and only loads it where site analytics can run', () => {
    const writeKey = 'bl_0123456789abcdefghijklmn';
    // Its script ignores clicks on the consent banner and its controls, so a Reject can never be the click that sends a
    // full queue.
    const tagFor = (key: string) =>
      `<script defer id="so-betterloop-sdk" src="${BETTERLOOP_SCRIPT}" data-key="${key}" data-exclude-selectors="[data-so-consent],.so-consent"></script>`;
    const tag = tagFor(writeKey);
    const s = run(fresh(), integrations({ betterloop: { writeKey: ` ${writeKey} ` } }));
    expect(s.site.integrations).toEqual({ betterloop: { writeKey } });
    expect(integration('betterloop').category).toBe('cookieless');
    expect(quietRequest(BETTERLOOP_SCRIPT, 'script')).toBe(true);
    expect(quietRequest('https://betterloopai.com/api/ingest', 'fetch')).toBe(true);
    expect(integrationHead(s.site)).toContain(tag);
    expect(generateProject(s, { instrument: true }).get(LAYOUT)).not.toContain(BETTERLOOP_SCRIPT);

    const withConsent = run(s, { type: 'site.update', privacyConsent: true });
    const { now, waits } = publishedHeadParts(withConsent.site);
    expect(now).not.toContain(BETTERLOOP_SCRIPT);
    expect(waits.analytics).toContain(tag);
    expect(waits.marketing).not.toContain(BETTERLOOP_SCRIPT);
    expect(publishedHead(withConsent)).toContain('window.Betterloop?.shutdown({ discard: true });');
    expect(integrationHead(run(s, integrations({ betterloop: null })).site)).toBe('');
  });

  it('stops Betterloop on withdrawal and forgets the session ID its script keeps', () => {
    const s = run(fresh(), integrations({ betterloop: { writeKey: 'bl_0123456789abcdefghijklmn' } }), {
      type: 'site.update',
      privacyConsent: true
    });
    const [denied] = consentDenials(s.site, 'analytics');
    const calls: string[] = [];
    const stored = new Map([
      ['_fp_sid', 'a1b2c3'],
      ['visitor-own', 'kept']
    ]);
    const script = { removeAttribute: (name: string) => calls.push(`removeAttribute ${name}`) };
    const document = { getElementById: (id: string) => (id === 'so-betterloop-sdk' ? script : null) };
    const sessionStorage = {
      removeItem: (key: string) => {
        calls.push(`removeItem ${key}`);
        stored.delete(key);
      }
    };
    const window = { Betterloop: { shutdown: (o: unknown) => calls.push(`shutdown ${JSON.stringify(o)}`) } };
    runInNewContext(denied, { window, document, sessionStorage });
    expect(calls).toEqual(['removeAttribute data-key', 'removeItem _fp_sid', 'shutdown {"discard":true}']);
    expect([...stored.keys()]).toEqual(['visitor-own']);
    // Storage that throws (blocked by the browser) stops nothing else.
    const throwing = {
      removeItem: (key: string) => {
        calls.push(`removeItem ${key}`);
        throw new Error('blocked');
      }
    };
    calls.length = 0;
    runInNewContext(denied, { window, document, sessionStorage: throwing });
    expect(calls).toEqual(['removeAttribute data-key', 'removeItem _fp_sid', 'shutdown {"discard":true}']);
    // Before its script has run there is nothing to shut down, and nothing fails.
    expect(() => runInNewContext(denied, { window: {}, document, sessionStorage })).not.toThrow();
  });

  it('keeps legacy Betterloop write keys and refuses API keys or pasted HTML', () => {
    for (const writeKey of ['fp_0123456789abcdefghijklmn', 'bl_' + 'a'.repeat(61)]) {
      const s = run(fresh(), integrations({ betterloop: { writeKey } }));
      expect(s.site.integrations, writeKey).toEqual({ betterloop: { writeKey } });
      // The key given, not another, is the one the published site reports with.
      expect(integrationHead(s.site), writeKey).toContain(`data-key="${writeKey}"`);
    }
    // As the assistant's and Site settings' edits are checked before they apply.
    expect(validateOperation(integrations({ betterloop: { writeKey: 'bl_' + 'a'.repeat(61) } })).ok).toBe(true);
    expect(validateOperation(integrations({ betterloop: null })).ok).toBe(true);
    for (const betterloop of [{ writeKey: 'bl_' + 'a'.repeat(62) }, { writeKey: 'bl_abc', apiKey: 'blk_secret' }, { writeKey: 7 }])
      expect(validateOperation(integrations({ betterloop })).ok, JSON.stringify(betterloop)).toBe(false);
    for (const writeKey of ['bl_', 'blk_0123456789abcdefghijklmn', 'bl_abc"><script>', 'bl_' + 'a'.repeat(62)]) {
      expect(() => run(fresh(), integrations({ betterloop: { writeKey } })), writeKey).toThrow();
    }
  });

  it('refuses settings a service cannot use, saying which and why, and changes nothing in the batch', () => {
    const s = fresh();
    for (const [patch, message] of [
      [{ plausible: { site: 'not a domain' } }, /^Plausible Analytics: Enter the domain as Plausible knows the site/],
      [
        { plausible: { site: 'example.com', host: 'http://stats.example.com' } },
        /^Plausible Analytics: Enter the https:\/\/ address your own Plausible is served from/
      ],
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
    expect(
      validateOperation({
        type: 'site.update',
        integrations: { plausible: { site: 'example.com', host: '' }, googleAnalytics: null },
        privacyConsent: true
      }).ok
    ).toBe(true);
    for (const bad of [
      { plausible: { domain: 'example.com' } },
      { umami: { websiteId: UUID, extra: 1 } },
      { googleAnalytics: { measurementId: 'G-'.padEnd(25, 'A') } }
    ])
      expect(validateOperation({ type: 'site.update', integrations: bad }).ok, JSON.stringify(bad)).toBe(false);
  });

  it('changes only the settings given, removes an optional one given empty, and lets a hand edit be corrected one setting at a time', () => {
    let s = run(fresh(), integrations({ plausible: { site: 'example.com', host: 'https://stats.example.com' } }));
    s = run(s, integrations({ plausible: { site: 'pa-AbC123xyz' } }));
    expect(s.site.integrations?.plausible).toEqual({ site: 'pa-AbC123xyz', host: 'https://stats.example.com' });
    s = run(s, integrations({ plausible: { host: '' } }));
    expect(s.site.integrations?.plausible).toEqual({ site: 'pa-AbC123xyz' });
    // Either proxied address clears on its own, and what it said falls back to the other's, or the service's own.
    const proxied = run(
      fresh(),
      integrations({ plausible: { site: 'example.com', script: '/stats/js/script.js', collector: '/reports/event' } })
    );
    const noCollector = run(proxied, integrations({ plausible: { collector: '' } }));
    expect(noCollector.site.integrations?.plausible).toEqual({ site: 'example.com', script: '/stats/js/script.js' });
    expect(integrationHead(noCollector.site)).toBe(
      '<script defer data-domain="example.com" data-api="/stats/api/event" src="/stats/js/script.js"></script>'
    );
    const noScript = run(proxied, integrations({ plausible: { script: '' } }));
    expect(noScript.site.integrations?.plausible).toEqual({ site: 'example.com', collector: '/reports/event' });
    expect(integrationHead(noScript.site)).toBe(
      '<script defer data-domain="example.com" data-api="/reports/event" src="https://plausible.io/js/script.js"></script>'
    );
    expect(integrationHead(run(noScript, integrations({ plausible: { collector: '' } })).site)).toBe(
      '<script defer data-domain="example.com" src="https://plausible.io/js/script.js"></script>'
    );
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
    s.site.integrations = {
      plausible: { site: 'example.com', host: 'ftp://x' },
      cloudflare: { token: TOKEN },
      googleAnalytics: { measurementId: 5 }
    } as never;
    const found = validateState(s).filter((d) => d.code === 'INTEGRATION_INVALID');
    expect(found.map((d) => d.site)).toEqual(['integrations.plausible', 'integrations.googleAnalytics']);
    expect(found[1].message).toBe(
      'Google Analytics has settings it cannot use, so the website is built without it. Measurement ID: it is not text. Correct it in Site settings.'
    );
    expect(integrationHead(s.site)).toBe(
      `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${TOKEN}"}'></script>`
    );
    expect(found.map((d) => d.severity)).toEqual(['warning', 'warning']);
    // A proxied address a hand edit left unusable is reported by its setting, and the service is left out.
    const proxied = fresh();
    proxied.site.integrations = {
      plausible: { site: 'example.com', script: 'http://stats.example.com/s.js' },
      umami: { websiteId: UUID, collector: '/stats/collect' }
    };
    expect(
      validateState(proxied)
        .filter((d) => d.code === 'INTEGRATION_INVALID')
        .map((d) => [d.site, d.message])
    ).toEqual([
      ['integrations.plausible', expect.stringContaining('Script address: Enter the script’s https://')],
      ['integrations.umami', expect.stringContaining('Collector address: Umami’s script sends visits to an address ending /api/send')]
    ]);
    expect(integrationHead(proxied.site)).toBe('');
    // A misspelt setting is never guessed at, nor an integration SiteOrigin Studio does not have.
    const typo = fresh();
    typo.site.integrations = { umami: { websiteId: UUID, hots: 'https://umami.example.com' }, ummami: { websiteId: UUID } } as never;
    expect(integrationSettings(typo.site, 'umami')).toBeNull();
    expect(
      validateState(typo)
        .filter((d) => d.code === 'INTEGRATION_INVALID')
        .map((d) => [d.site, d.message])
    ).toEqual([
      ['integrations.ummami', expect.stringMatching(/^“ummami” is not an integration SiteOrigin Studio has/)],
      ['integrations.umami', expect.stringMatching(/“hots” is not one of its settings \(websiteId, host, script, collector\)/)]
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
    expect(
      new Set([
        key({ plausible: { host: 'x' } }),
        key({ plausible: { site: 'x' } }),
        key({ fathom: { siteId: 'x' } }),
        key({ plausible: null })
      ]).size
    ).toBe(4);
    // A setting typed waits only on that setting: another service's change, or another setting of its own, is not one.
    const both = run(s, integrations({ umami: { websiteId: UUID } }));
    const base = readFields(both, [host])!.map((r) => (r.found ? r.value : undefined));
    expect(checkHeld(run(both, integrations({ umami: null })), [host], base).kind).toBe('apply');
    expect(checkHeld(run(both, integrations({ plausible: { site: 'pa-AbC123xyz' } })), [host], base).kind).toBe('apply');
    expect(checkHeld(run(both, integrations({ plausible: { host: 'https://a.example.net' } })), [host], base).kind).toBe('changed');
    expect(checkHeld(run(both, integrations({ plausible: null })), [host], base).kind).toBe('changed');
  });

  it('tells the AI each service’s settings and whether visitors are asked first', () => {
    const s = run(fresh(), integrations({ umami: { websiteId: UUID }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }), {
      type: 'site.update',
      privacyConsent: true
    });
    // Settings, not code: beside the site's code rather than in it, as they need no Developer mode.
    expect(projectSummary(s, 1).site).toMatchObject({
      integrations: { umami: { websiteId: UUID }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } },
      privacyConsent: true
    });
    expect(projectSummary(s, 1).site).not.toHaveProperty('siteCode');
    // Off by a hand edit is off, as the website builds it.
    (s.site as { privacyConsent?: unknown }).privacyConsent = false;
    expect(projectSummary(s, 1).site).not.toHaveProperty('privacyConsent');
  });

  it('asks the author before the AI loads code from an address of its own choosing, as it does for head code', () => {
    const s = run(fresh(), integrations({ plausible: { site: 'example.com', host: 'https://stats.example.com' } }));
    const moved = run(s, integrations({ plausible: { host: 'https://elsewhere.example.net' } }));
    expect(headCodeChange(s, moved)).toMatchObject({
      before: '<script defer data-domain="example.com" src="https://stats.example.com/js/script.js"></script>',
      after: '<script defer data-domain="example.com" src="https://elsewhere.example.net/js/script.js"></script>'
    });
    expect(headCodeChange(s, run(s, integrations({ umami: { websiteId: UUID, host: 'https://umami.example.net' } })))?.after).toContain(
      'src="https://umami.example.net/script.js"'
    );
    // A service's own address is no such change, nor a removal, nor clearing head code beside one.
    expect(headCodeChange(s, run(s, integrations({ googleAnalytics: { measurementId: 'G-AB12CD34EF' } })))).toBeNull();
    // A script or collector address of the author's own is asked about as a custom domain is, and so is a change to one.
    const proxied = run(s, integrations({ plausible: { host: '', script: '/stats/js/script.js' } }));
    expect(headCodeChange(s, proxied)?.after).toBe(
      '<script defer data-domain="example.com" data-api="/stats/api/event" src="/stats/js/script.js"></script>'
    );
    expect(headCodeChange(proxied, run(proxied, integrations({ plausible: { collector: '/elsewhere/api/event' } })))).toMatchObject({
      before: '<script defer data-domain="example.com" data-api="/stats/api/event" src="/stats/js/script.js"></script>',
      after: '<script defer data-domain="example.com" data-api="/elsewhere/api/event" src="/stats/js/script.js"></script>'
    });
    expect(headCodeChange(s, run(s, integrations({ umami: { websiteId: UUID, collector: '/stats/api/send' } })))?.after).toContain(
      'data-host-url="/stats"'
    );
    expect(headCodeChange(s, run(s, integrations({ umami: { websiteId: UUID, script: '/u/script.js' } })))?.after).toContain(
      `<script defer src="/u/script.js" data-website-id="${UUID}" data-host-url="/u" data-exclude-hash="true"></script>`
    );
    // A collector alone, with plausible.io's script, is the author's own address too.
    const cloud = run(fresh(), integrations({ plausible: { site: 'example.com' } }));
    expect(headCodeChange(cloud, run(cloud, integrations({ plausible: { collector: '/stats/api/event' } })))?.after).toBe(
      '<script defer data-domain="example.com" data-api="/stats/api/event" src="https://plausible.io/js/script.js"></script>'
    );
    expect(headCodeChange(s, run(s, integrations({ plausible: { host: '' } })))).toBeNull();
    const coded = run(s, { type: 'site.update', headCode: '<meta name="a" content="b">' });
    expect(headCodeChange(coded, run(coded, { type: 'site.update', headCode: '' }))).toBeNull();
    expect(headCodeChange(coded, run(coded, integrations({ plausible: null })))).toBeNull();
  });
});

describe('GoatCounter (#3621)', () => {
  const add = (site: string) => run(fresh(), integrations({ goatcounter: { site } }));

  it('keeps an account’s code, or a self-hosted instance’s full collector address, from what an author pastes', () => {
    for (const typed of [' MyCode ', 'mycode.goatcounter.com', 'https://mycode.goatcounter.com/', '//mycode.goatcounter.com/count'])
      expect(add(typed).site.integrations).toEqual({ goatcounter: { site: 'mycode' } });
    expect(add('river-side').site.integrations).toEqual({ goatcounter: { site: 'river-side' } });
    for (const typed of [
      'https://stats.example.com/count/',
      'https://stats.example.com/count',
      'stats.example.com/count',
      '//stats.example.com/count'
    ])
      expect(add(typed).site.integrations).toEqual({ goatcounter: { site: 'https://stats.example.com/count' } });
    for (const typed of [
      'stats.example.com',
      'https://stats.example.com',
      'http://stats.example.com/count',
      '/count',
      'a',
      'my code',
      'https://stats.example.com/count?x=1',
      'https://x.test/"><script>'
    ])
      expect(refusal(fresh(), integrations({ goatcounter: { site: typed } }))).toContain('GoatCounter');
    expect(add('mycode').site.integrations).toBeDefined();
    expect(run(add('mycode'), integrations({ goatcounter: null })).site.integrations).toBeUndefined();
  });

  it('writes count.js with the account’s or the instance’s collector, and hears of page changes', () => {
    const tag = (collector: string) =>
      `<script data-goatcounter="${collector}" data-goatcounter-settings='{"no_onload": true}' async src="https://gc.zgo.at/count.js"></script>`;
    expect(integrationHead(add('mycode').site)).toContain(tag('https://mycode.goatcounter.com/count'));
    expect(integrationHead(add('https://stats.example.com/count').site)).toContain(tag('https://stats.example.com/count'));
    expect(tellsPageChanges(add('mycode').site)).toBe(true);
    expect(projectSummary(add('mycode'), 1).site).toHaveProperty('integrations', { goatcounter: { site: 'mycode' } });
  });

  it('is left out of SiteOrigin Studio’s hidden windows, and asks the author before the AI sends visits to their own address', () => {
    expect(quietRequest('https://gc.zgo.at/count.js', 'script')).toBe(true);
    expect(quietRequest('https://mycode.goatcounter.com/count?p=/', 'image')).toBe(true);
    expect(quietRequest('https://stats.example.com/count?p=/', 'image')).toBe(false);
    expect(quietRequest('https://www.goatcounter.com/help/js', 'mainFrame')).toBe(false);
    const own = add('https://stats.example.com/count');
    rememberOwnIntegrations(own.site);
    expect(quietRequest('https://stats.example.com/count?p=/', 'image')).toBe(true);
    expect(quietRequest('https://stats.example.com/logo.png', 'image')).toBe(false);
    forgetOwnIntegrations();
    expect(headCodeChange(fresh(), add('mycode'))).toBeNull();
    expect(headCodeChange(fresh(), own)?.after).toContain('https://stats.example.com/count');
  });
});

describe('what Site settings says of an added service (#3616)', () => {
  it('says it is set up and loads on the published website, behind consent while the site asks, never that it counts visits', () => {
    const asking = 'Set up. Its code is on every page of the published website, run once a visitor accepts, never in the editor’s preview.';
    expect(integrationStatus({})).toBe('Set up. Its code is on every page of the published website, never in the editor’s preview.');
    expect(integrationStatus({ privacyConsent: true })).toBe(asking);
    // A hand edit's value other than off asks too, as the generator does, so the status says so.
    expect(integrationStatus({ privacyConsent: 'yes' } as unknown as Pick<SiteDoc, 'privacyConsent'>)).toBe(asking);
    for (const site of [{}, { privacyConsent: true }] as Array<Pick<SiteDoc, 'privacyConsent'>>)
      expect(integrationStatus(site)).not.toMatch(/count|loads/i);
  });

  it('links every service to its own site and to where its setting is found, and says what Plausible, Simple Analytics, Cloudflare and Google Analytics need set there', () => {
    expect(Object.fromEntries(INTEGRATIONS.map((i) => [i.id, i.links]))).toEqual({
      fathom: { service: 'https://app.usefathom.com/', setting: 'https://usefathom.com/docs/script/embed' },
      plausible: { service: 'https://plausible.io/sites', setting: 'https://plausible.io/docs/plausible-script' },
      simpleAnalytics: { service: 'https://dashboard.simpleanalytics.com/', setting: 'https://docs.simpleanalytics.com/script' },
      pirsch: { service: 'https://dashboard.pirsch.io/', setting: 'https://docs.pirsch.io/get-started/frontend-integration' },
      umami: { service: 'https://cloud.umami.is/', setting: 'https://docs.umami.is/docs/collect-data' },
      rybbit: { service: 'https://app.rybbit.io/', setting: 'https://rybbit.com/docs/script' },
      goatcounter: { service: 'https://www.goatcounter.com/', setting: 'https://www.goatcounter.com/help/js' },
      cloudflare: {
        service: 'https://dash.cloudflare.com/?to=/:account/web-analytics',
        setting: 'https://developers.cloudflare.com/web-analytics/get-started/'
      },
      clarity: {
        service: 'https://clarity.microsoft.com/projects',
        setting: 'https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-setup'
      },
      googleAnalytics: { service: 'https://analytics.google.com/', setting: 'https://support.google.com/analytics/answer/9539598' },
      googleAds: { service: 'https://ads.google.com/', setting: 'https://support.google.com/google-ads/answer/6331304' },
      posthog: { service: 'https://app.posthog.com/', setting: 'https://posthog.com/docs/libraries/js' },
      matomo: { service: 'https://matomo.org/login/', setting: 'https://matomo.org/faq/general/faq_19212/' },
      ahrefs: {
        service: 'https://app.ahrefs.com/web-analytics',
        setting: 'https://help.ahrefs.com/en/articles/10247870-about-ahrefs-web-analytics'
      },
      datafast: { service: 'https://datafa.st/dashboard', setting: 'https://datafa.st/docs/script-configuration' },
      cabin: { service: 'https://withcabin.com/', setting: 'https://docs.withcabin.com/install' },
      openpanel: { service: 'https://dashboard.openpanel.dev/', setting: 'https://openpanel.dev/docs/sdks/script' },
      swetrix: { service: 'https://swetrix.com/', setting: 'https://swetrix.com/docs/install-script' },
      vemetric: { service: 'https://app.vemetric.com/', setting: 'https://vemetric.com/docs/sdks/html-script' },
      seline: { service: 'https://seline.com/', setting: 'https://seline.com/docs/install-seline' },
      clicky: { service: 'https://clicky.com/user/', setting: 'https://clicky.com/help/custom' },
      betterloop: { service: 'https://betterloopai.com/', setting: 'https://betterloopai.com/docs/install#sveltekit' },
      pinterestTag: {
        service: 'https://ads.pinterest.com/',
        setting: 'https://help.pinterest.com/en/business/article/install-the-pinterest-tag'
      },
      tiktokPixel: {
        service: 'https://ads.tiktok.com/i18n/events_manager',
        setting: 'https://ads.tiktok.com/help/article/get-started-pixel'
      },
      linkedinInsight: {
        service: 'https://www.linkedin.com/campaignmanager/',
        setting: 'https://www.linkedin.com/help/lms/answer/a418880'
      },
      metaPixel: {
        service: 'https://business.facebook.com/events_manager2',
        setting: 'https://www.facebook.com/business/help/952192354843755'
      }
    });
    const setup = Object.fromEntries(INTEGRATIONS.map((i) => [i.id, i.setup]));
    expect(setup.plausible).toMatch(/domain in Plausible/);
    expect(setup.simpleAnalytics).toMatch(/domain in Simple Analytics/);
    expect(setup.googleAnalytics).toMatch(/Page changes based on browser history events/);
    // A site proxied through Cloudflare would get Cloudflare's own beacon, ahead of any consent.
    expect(setup.cloudflare).toMatch(/JS snippet, not automatic setup/);
    // Fathom (data-spa), Pirsch, Umami, Rybbit and PostHog follow page changes themselves, and their IDs come from the site added there.
    expect([setup.fathom, setup.pirsch, setup.umami, setup.rybbit, setup.posthog]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    ]);
  });
});

describe('Simple Analytics, Pirsch and Rybbit (#3609)', () => {
  it('adds each from what an author pastes, keeping it in the form its service uses', () => {
    const s = run(
      fresh(),
      integrations({
        simpleAnalytics: { hostname: ' https://Staging.Example.com/ ' },
        pirsch: { code: ` ${PIRSCH} ` },
        rybbit: { siteId: RYBBIT.toUpperCase(), host: 'Rybbit.Example.com/' }
      })
    );
    expect(s.site.integrations).toEqual({
      simpleAnalytics: { hostname: 'staging.example.com' },
      pirsch: { code: PIRSCH },
      rybbit: { siteId: RYBBIT, host: 'https://rybbit.example.com' }
    });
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
    expect(
      addedIntegrations(
        run(
          s,
          integrations({ fathom: { siteId: 'ABCDEFGH' }, umami: { websiteId: UUID }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } })
        ).site
      )
    ).toEqual(['fathom', 'simpleAnalytics', 'pirsch', 'umami', 'rybbit', 'googleAnalytics']);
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
    expect(head({ simpleAnalytics: { hostname: 'example.com' } })).toBe(
      '<script async src="https://scripts.simpleanalyticscdn.com/latest.js" data-hostname="example.com"></script>'
    );
    expect(head({ rybbit: { siteId: '42', host: 'https://rybbit.example.com:8443' } })).toBe(
      '<script defer src="https://rybbit.example.com:8443/api/script.js" data-site-id="42"></script>'
    );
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
      [
        { rybbit: { siteId: RYBBIT, host: 'http://rybbit.example.com' } },
        /^Rybbit: Enter the https:\/\/ address your own Rybbit is served from/
      ],
      [{ rybbit: { siteId: RYBBIT, host: 'https://rybbit.example.com/api' } }, /without a path/]
    ] as const)
      expect(refusal(s, integrations(patch)), JSON.stringify(patch)).toMatch(message);
    expect(
      validateOperation({
        type: 'site.update',
        integrations: { simpleAnalytics: {}, pirsch: { code: PIRSCH }, rybbit: { siteId: RYBBIT, host: '' } }
      }).ok
    ).toBe(true);
    for (const bad of [
      { simpleAnalytics: { domain: 'example.com' } },
      { pirsch: { code: 'A'.repeat(33) } },
      { rybbit: { websiteId: RYBBIT } }
    ])
      expect(validateOperation({ type: 'site.update', integrations: bad }).ok, JSON.stringify(bad)).toBe(false);
  });

  it('reports one a hand edit left unusable, and builds the website without it', () => {
    const s = fresh();
    s.site.integrations = {
      simpleAnalytics: { hostname: 'bad host' },
      pirsch: { code: PIRSCH },
      rybbit: { siteId: RYBBIT, hots: 'https://rybbit.example.com' }
    } as never;
    const found = validateState(s).filter((d) => d.code === 'INTEGRATION_INVALID');
    expect(found.map((d) => [d.site, d.message])).toEqual([
      [
        'integrations.simpleAnalytics',
        expect.stringMatching(/^Simple Analytics has settings it cannot use, so the website is built without it\. Hostname: /)
      ],
      ['integrations.rybbit', expect.stringMatching(/“hots” is not one of its settings \(siteId, host\)/)]
    ]);
    expect(integrationHead(s.site)).toBe(`<script defer src="https://api.pirsch.io/pa.js" id="pianjs" data-code="${PIRSCH}"></script>`);
    // Nor is a hostname with no host taken for none, or a setting with an empty name for no setting at all.
    for (const settings of [{ hostname: 'file:///tmp' }, { '': 'typo' }]) {
      const odd = fresh();
      odd.site.integrations = { simpleAnalytics: settings } as never;
      expect(integrationSettings(odd.site, 'simpleAnalytics'), JSON.stringify(settings)).toBeNull();
      expect(
        validateState(odd)
          .filter((d) => d.code === 'INTEGRATION_INVALID')
          .map((d) => d.site),
        JSON.stringify(settings)
      ).toEqual(['integrations.simpleAnalytics']);
    }
    expect(run(fresh(), integrations({ rybbit: { siteId: '2147483647' } })).site.integrations?.rybbit).toEqual({ siteId: '2147483647' });
  });

  it('asks the author before the AI points Rybbit at an address of its own choosing', () => {
    const s = run(fresh(), integrations({ rybbit: { siteId: RYBBIT } }));
    expect(headCodeChange(s, run(s, integrations({ rybbit: { host: 'https://rybbit.example.net' } })))?.after).toContain(
      'src="https://rybbit.example.net/api/script.js"'
    );
    expect(headCodeChange(s, run(s, integrations({ pirsch: { code: PIRSCH }, simpleAnalytics: { hostname: 'example.com' } })))).toBeNull();
  });
});

describe('Microsoft Clarity (#3610)', () => {
  const ID = 'abcde12345';
  const TAG = `<script>window.clarity = window.clarity || function () { (clarity.q = clarity.q || []).push(arguments); };</script>\n<script async src="https://www.clarity.ms/tag/${ID}"></script>`;
  const GRANTED = `<script>clarity('consentv2', { ad_Storage: 'denied', analytics_Storage: 'granted' });</script>`;

  it('keeps the project ID, from the ID or an address pasted for it, and refuses anything else', () => {
    for (const typed of [
      ` ${ID} `,
      `https://www.clarity.ms/tag/${ID}`,
      `WWW.Clarity.ms/tag/${ID}`,
      `https://clarity.microsoft.com/projects/view/${ID}/dashboard?date=Last%203%20days`
    ])
      expect(run(fresh(), integrations({ clarity: { projectId: typed } })).site.integrations, typed).toEqual({
        clarity: { projectId: ID }
      });
    // Its case is its own.
    expect(run(fresh(), integrations({ clarity: { projectId: 'AbCdE12345' } })).site.integrations).toEqual({
      clarity: { projectId: 'AbCdE12345' }
    });
    // An address pasted for it passes the operation's own check too, as Site settings and the assistant send it.
    expect(
      validateOperation({
        type: 'site.update',
        integrations: { clarity: { projectId: `https://clarity.microsoft.com/projects/view/${ID}/dashboard` } }
      }).ok
    ).toBe(true);
    for (const ok of ['abc123', 'a'.repeat(16)])
      expect(run(fresh(), integrations({ clarity: { projectId: ok } })).site.integrations, ok).toEqual({ clarity: { projectId: ok } });
    for (const bad of [
      'abc12',
      'abcde-12345',
      'G-AB12CD34EF',
      '<script>',
      'a'.repeat(17),
      'https://www.clarity.ms/tag/',
      `http://www.clarity.ms/tag/${ID}`,
      `https://evil.example/tag/${ID}`
    ])
      expect(refusal(fresh(), integrations({ clarity: { projectId: bad } })), bad).toMatch(
        /^Microsoft Clarity: A Clarity project ID is a short code/
      );
    expect(refusal(fresh(), integrations({ clarity: {} }))).toMatch(/^Microsoft Clarity: Enter the project ID/);
    expect(validateOperation({ type: 'site.update', integrations: { clarity: { projectId: ID, extra: '1' } } }).ok).toBe(false);
    // Edited, and removed, like any other.
    const added = run(fresh(), integrations({ clarity: { projectId: ID } }));
    expect(run(added, integrations({ clarity: { projectId: 'zyxwv98765' } })).site.integrations).toEqual({
      clarity: { projectId: 'zyxwv98765' }
    });
    expect(addedIntegrations(run(added, integrations({ clarity: null })).site)).toEqual([]);
  });

  it('loads its tag on every page at once while the site does not ask, with no consent signal', () => {
    const s = run(fresh(), integrations({ clarity: { projectId: ID }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }));
    const head = integrationHead(s.site);
    expect(head.startsWith(`${TAG}\n<script async src="https://www.googletagmanager.com/gtag/js`)).toBe(true);
    expect(head).not.toContain('consentv2');
    expect(publishedHead(s)).toContain(TAG);
    expect(publishedHead(s)).not.toContain('consentv2');
    expect(publishedHead(s)).not.toContain('<template');
  });

  it('waits for the visitor’s yes while the site asks, and tells Clarity the analytics yes once it is given', () => {
    const s = run(fresh(), integrations({ clarity: { projectId: ID } }), { type: 'site.update', privacyConsent: true });
    const { now, waits } = publishedHeadParts(s.site);
    expect(now).toBe('');
    expect(waits).toEqual({ analytics: `${TAG}\n${GRANTED}\n${formEventsScript(s.site, 'analytics')}`, marketing: '' });
    expect(showsConsent(s)).toBe(true);
    const head = publishedHead(s);
    expect(head.slice(0, head.indexOf('<template')).includes('clarity')).toBe(false);
    expect(head).toContain(`<template id="${CONSENT_TEMPLATE_IDS.analytics}">\n${TAG}\n${GRANTED}\n<script>`);
    // The script that runs the choice tells it no and expires its cookies, and only its own, on a withdrawal.
    expect(head).toContain(`window.clarity('consentv2', { ad_Storage: 'denied', analytics_Storage: 'denied' })`);
    expect(head).not.toContain('dataLayer.push');
    const names = new RegExp(`^(?:${integrationCookies(s.site)})$`);
    expect(['_clck', '_clsk'].filter((n) => names.test(n))).toHaveLength(2);
    expect(['_cl', '_clckx', '_ga', 'CLID', 'MUID'].filter((n) => names.test(n))).toEqual([]);
    expect(head).toContain(`const TRACKED = { analytics: new RegExp(${JSON.stringify(`^(?:${integrationCookies(s.site)})$`)}) };`);
  });

  it('tells Clarity and the Google tag no alike on a withdrawal, each on its own, beside Google Analytics', () => {
    const s = run(fresh(), integrations({ clarity: { projectId: ID }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }), {
      type: 'site.update',
      privacyConsent: true
    });
    const head = publishedHead(s);
    const deny = head.slice(head.indexOf('const DENY = '), head.indexOf('const HELD = '));
    // The Google tag's signals, Clarity, and Google Analytics' own opt-out.
    expect(deny.match(/try \{/g)).toHaveLength(3);
    expect(deny).toContain(`window['ga-disable-G-AB12CD34EF'] = true;`);
    expect(deny).toContain(
      `const denied = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' }, command = function () { return arguments; };\n\t\t\t\tqueue.push(command('consent', 'update', denied));`
    );
    expect(deny).toContain(`window.clarity('consentv2', { ad_Storage: 'denied', analytics_Storage: 'denied' });`);
    // Both say yes once the visitor accepts, from what waits: Clarity after its tag, Google before gtag.js loads.
    const waits = publishedHeadParts(s.site).waits.analytics;
    expect(waits).toContain(`${TAG}\n${GRANTED}\n<script>window.dataLayer`);
    expect(waits).toContain("gtag('consent', 'update', { analytics_storage: 'granted' });");
    // Their cookies both go on a withdrawal.
    const names = new RegExp(`^(?:${integrationCookies(s.site)})$`);
    expect(['_clck', '_clsk', '_ga', '_gid'].filter((n) => names.test(n))).toHaveLength(4);
  });

  it('counts a form sent as a Clarity custom event named for it', () => {
    const s = run(fresh(), integrations({ clarity: { projectId: ID } }));
    expect(integration('clarity').formEvent!({ projectId: ID })).toEqual({
      ready: 'window.clarity',
      send: `(form) => window.clarity('event', "Form submitted: " + form)`
    });
    expect(publishedHeadParts(s.site).now).toBe(`${TAG}\n${formEventsScript(s.site)}`);
  });

  it('says in Site settings’ text and the AI’s summary what it does', () => {
    const s = run(fresh(), integrations({ clarity: { projectId: ID } }));
    expect(projectSummary(s, 1).site).toMatchObject({ integrations: { clarity: { projectId: ID } } });
    expect(integrationProblem(s.site, 'clarity')).toBeNull();
    expect(integrationSettings(s.site, 'clarity')).toEqual({ projectId: ID });
    // A hand edit it cannot use is reported, and left out of the website and the AI's summary.
    s.site.integrations = { clarity: { projectId: 'not an id' } };
    expect(integrationProblem(s.site, 'clarity')).toMatch(/^Project ID: A Clarity project ID is a short code/);
    expect(integrationHead(s.site)).toBe('');
    expect(projectSummary(s, 1).site).not.toHaveProperty('integrations');
  });
});

describe('Google Ads (#3623)', () => {
  const AW = 'AW-123456789';
  const LABEL = 'AbC-D_efG123';
  const GA = 'G-AB12CD34EF';
  const ads = (settings: Record<string, string> = { conversionId: AW, label: LABEL }) => integrations({ googleAds: settings });

  it('keeps the conversion ID and label, splits a send_to pasted for the ID in Site settings, and refuses anything else', () => {
    expect(run(fresh(), ads({ conversionId: ' aw-123456789 ', label: ` ${LABEL} ` })).site.integrations).toEqual({
      googleAds: { conversionId: AW, label: LABEL }
    });
    // The label is optional: the tag alone records no conversion of its own.
    expect(run(fresh(), ads({ conversionId: AW })).site.integrations).toEqual({ googleAds: { conversionId: AW } });
    // A whole send_to pasted for the ID (quoted or not, from the event snippet) names both settings for Site settings
    // to fill in, the label in its own case.
    const id = integration('googleAds').fields.find((f) => f.key === 'conversionId')!;
    for (const pasted of [`${AW}/${LABEL}`, `'${AW}/${LABEL}'`, ` "aw-123456789/${LABEL}" `])
      expect(id.fills!(pasted), pasted).toEqual({ conversionId: AW, label: LABEL });
    for (const not of [AW, `'${AW}/${LABEL}"`, `${AW}/`, `${AW}/a b`]) expect(id.fills!(not), not).toBeNull();
    // Sent alone, as an edit does, it is refused rather than kept without its label, the label given or not.
    for (const settings of [{ conversionId: `${AW}/${LABEL}` }, { conversionId: `${AW}/${LABEL}`, label: LABEL }] as Record<
      string,
      string
    >[])
      expect(refusal(fresh(), ads(settings))).toMatch(
        /^Google Ads: Enter the conversion ID alone \(the part of send_to before the slash\)/
      );
    // Up to 20 digits.
    expect(run(fresh(), ads({ conversionId: `AW-${'1'.repeat(20)}` })).site.integrations).toEqual({
      googleAds: { conversionId: `AW-${'1'.repeat(20)}` }
    });
    for (const bad of ['G-AB12CD34EF', 'AW-', 'AW-ABC123456', '123456789', `${AW}x`, `AW-${'1'.repeat(21)}`, '<script>'])
      expect(refusal(fresh(), ads({ conversionId: bad })), bad).toMatch(
        /^Google Ads: (?:A Google Ads conversion ID starts AW-|Conversion ID is at most)/
      );
    for (const bad of ['Ab C123', 'AbC/D123', '<script>', 'a'.repeat(65)])
      expect(refusal(fresh(), ads({ conversionId: AW, label: bad })), bad).toMatch(
        /^Google Ads: (?:A conversion label|Conversion label is at most)/
      );
    expect(refusal(fresh(), ads({ label: LABEL }))).toMatch(/^Google Ads: Enter the conversion ID/);
    expect(validateOperation({ type: 'site.update', integrations: { googleAds: { conversionId: AW, extra: '1' } } }).ok).toBe(false);
    // Edited, and removed, like any other.
    const added = run(fresh(), ads());
    expect(run(added, ads({ conversionId: AW, label: '' })).site.integrations).toEqual({ googleAds: { conversionId: AW } });
    expect(addedIntegrations(run(added, integrations({ googleAds: null })).site)).toEqual([]);
  });

  it('forgets the label when the conversion ID moves to another account, unless the same change gives one', () => {
    const added = run(fresh(), ads());
    // A label is its own account's: kept, it would send conversions to AW-987654321/<the old account's label>.
    expect(run(added, ads({ conversionId: 'AW-987654321' })).site.integrations).toEqual({ googleAds: { conversionId: 'AW-987654321' } });
    expect(run(added, ads({ conversionId: 'AW-987654321', label: 'New_Label1' })).site.integrations).toEqual({
      googleAds: { conversionId: 'AW-987654321', label: 'New_Label1' }
    });
    // The same ID, however it is typed, keeps it; so does a change of the label alone.
    expect(run(added, ads({ conversionId: ' aw-123456789 ' })).site.integrations).toEqual({
      googleAds: { conversionId: AW, label: LABEL }
    });
    expect(run(added, ads({ label: 'Other_1' })).site.integrations).toEqual({ googleAds: { conversionId: AW, label: 'Other_1' } });
  });

  it('shares one Google tag with Google Analytics, loading gtag.js once and configuring both IDs', () => {
    const s = run(fresh(), integrations({ googleAds: { conversionId: AW, label: LABEL }, googleAnalytics: { measurementId: GA } }));
    expect(integrationHead(s.site).split('\n')).toEqual([
      `<script async src="https://www.googletagmanager.com/gtag/js?id=${GA}"></script>`,
      '<script>window.dataLayer = window.dataLayer || [];',
      'function gtag() { dataLayer.push(arguments); }',
      "gtag('js', new Date());",
      `gtag('config', '${GA}');`,
      `gtag('config', '${AW}');</script>`
    ]);
    const head = publishedHead(s);
    expect(head.match(/googletagmanager\.com\/gtag\/js/g)).toHaveLength(1);
    // Alone, the tag loads from its own ID.
    expect(integrationHead(run(fresh(), ads()).site)).toContain(`gtag/js?id=${AW}"`);
  });

  it('waits for the visitor’s yes while the site asks, then grants the advertising signals a conversion needs, beside Google Analytics’', () => {
    const update = (s: ProjectState) =>
      integrationHead(s.site)
        .split('\n')
        .filter((l) => l.startsWith("gtag('consent'"));
    const asking = run(fresh(), ads(), { type: 'site.update', privacyConsent: true });
    expect(update(asking)).toEqual([
      "gtag('consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' });",
      // Advertising storage and user data, which measuring a conversion needs; personalised ads are never asked about.
      "gtag('consent', 'update', { ad_storage: 'granted', ad_user_data: 'granted' });"
    ]);
    const both = run(asking, integrations({ googleAnalytics: { measurementId: GA } }));
    expect(update(both)[1]).toBe(
      "gtag('consent', 'update', { ad_storage: 'granted', ad_user_data: 'granted', analytics_storage: 'granted' });"
    );
    // Google Analytics alone grants analytics storage alone, as before.
    expect(update(run(both, integrations({ googleAds: null })))[1]).toBe("gtag('consent', 'update', { analytics_storage: 'granted' });");
    // All of it waits, the conversion's listener too, and a withdrawal denies every signal and expires its cookies.
    const { now, waits } = publishedHeadParts(asking.site);
    expect(now).toBe('');
    expect(waits.analytics).toBe('');
    expect(waits.marketing).toContain(`gtag('config', '${AW}')`);
    expect(waits.marketing).toContain(`send_to: "${AW}/${LABEL}"`);
    expect(showsConsent(asking)).toBe(true);
    const head = publishedHead(asking);
    expect(head.slice(0, head.indexOf('<template'))).not.toContain(AW);
    expect(head).toContain(
      `const denied = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' }, command = function () { return arguments; };\n\t\t\t\tqueue.push(command('consent', 'update', denied));`
    );
    const names = new RegExp(`^(?:${integrationCookies(asking.site)})$`);
    expect(['_gcl_au', '_gcl_aw', '_gcl_dc', '_gcl_gb', '_gcl_test'].filter((n) => names.test(n))).toHaveLength(5);
    expect(['_gcl', 'gcl_au', '_gcl_au_x', '_gcl_au1', '_ga', 'session'].filter((n) => names.test(n))).toEqual([]);
    // The ad click its conversion linker may keep in local storage goes too.
    expect(head).toContain(`try { localStorage.removeItem('_gcl_ls'); } catch {}`);
    // Not asked, it is Google's own snippet, with nothing about consent.
    const open = publishedHead(run(asking, { type: 'site.update', privacyConsent: false }));
    expect(open).not.toContain("'consent'");
    expect(open).toContain(`<script async src="https://www.googletagmanager.com/gtag/js?id=${AW}"></script>\n<script>window.dataLayer`);
  });

  it('records each form the website sends as the conversion its label names, and none without a label', () => {
    expect(integration('googleAds').formEvent!({ conversionId: AW, label: LABEL })).toEqual({
      ready: 'window.gtag',
      send: `() => new Promise((done) => window.gtag('event', 'conversion', { send_to: "${AW}/${LABEL}", event_callback: () => done(), event_timeout: 1000 }))`
    });
    const s = run(fresh(), ads());
    expect(formEventsScript(s.site)).toContain(`send_to: "${AW}/${LABEL}"`);
    // Each its own destination.
    expect(formEventsScript(run(s, ads({ conversionId: 'AW-555', label: 'Quote_Lead' })).site)).toContain(
      `'conversion', { send_to: "AW-555/Quote_Lead"`
    );
    // Without a label the tag is there, and no form is recorded.
    const bare = run(fresh(), ads({ conversionId: AW }));
    expect(integration('googleAds').formEvent!({ conversionId: AW })).toBeNull();
    expect(formEventsScript(bare.site)).toBe('');
    expect(integrationHead(bare.site)).toContain(`gtag('config', '${AW}')`);
    // Beside Google Analytics each goes to its own ID alone: GA's event never reaches Ads, nor the conversion GA.
    const both = formEventsScript(run(s, integrations({ googleAnalytics: { measurementId: GA } })).site);
    expect(both).toContain(`send_to: "${GA}"`);
    expect(both).toContain(`'conversion', { send_to: "${AW}/${LABEL}"`);
  });

  it('says in Site settings that it sets cookies for advertising, whether it sends form conversions, and tells the AI its settings', () => {
    const g = integration('googleAds');
    expect(g.summary).toMatch(/Sets cookies for advertising\.$/);
    expect(integrationFacts(g, { conversionId: AW, label: LABEL })).toEqual([
      { value: AW, name: 'Conversion ID' },
      { text: 'Form conversion', value: LABEL }
    ]);
    expect(integrationFacts(g, { conversionId: AW, label: '' })).toEqual([
      { value: AW, name: 'Conversion ID' },
      { text: 'Tag only, no form conversions' }
    ]);
    expect(g.setup).toMatch(/conversion ID and label from its event snippet’s send_to/);
    const s = run(fresh(), ads());
    expect(projectSummary(s, 1).site).toMatchObject({ integrations: { googleAds: { conversionId: AW, label: LABEL } } });
    expect(integrationSettings(s.site, 'googleAds')).toEqual({ conversionId: AW, label: LABEL });
  });

  it('is never in the editor’s preview, and SiteOrigin Studio’s hidden windows send nothing to it', () => {
    const s = run(fresh(), ads());
    expect(generateProject(s).get(LAYOUT)).toContain(AW);
    const preview = generateProject(s, { instrument: true }).get(LAYOUT)!;
    expect(preview).not.toContain(AW);
    expect(preview).not.toContain('googletagmanager');
    for (const url of [
      `https://www.googletagmanager.com/gtag/js?id=${AW}`,
      'https://googleads.g.doubleclick.net/pagead/viewthroughconversion/123456789/',
      'https://www.googleadservices.com/pagead/conversion/123456789/'
    ])
      expect(quietRequest(url, 'script'), url).toBe(true);
  });
});

describe('SiteOrigin Studio’s hidden windows', () => {
  beforeEach(forgetOwnIntegrations);
  afterEach(forgetOwnIntegrations);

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
      'https://app.rybbit.io/api/track',
      'https://www.clarity.ms/tag/abcde12345',
      'https://scripts.clarity.ms/0.8.9/clarity.js',
      ...'abcdefghijklmnopqrstuvwxyz'.split('').map((l) => `https://${l}.clarity.ms/collect`),
      'https://c.bing.com/c.gif',
      'https://scripts.withcabin.com/hello.js',
      'https://ping.withcabin.com/hello',
      'https://swetrix.org/swetrix.js',
      'https://api.swetrix.com/log/custom',
      'https://cdn.vemetric.com/main.js',
      'https://hub.vemetric.com/e',
      'https://hub.vemetric.com/l',
      'https://cdn.seline.com/seline.js',
      'https://api.seline.com/s/e',
      'https://analytics.ahrefs.com/analytics.js',
      'https://analytics.ahrefs.com/api/event',
      'https://analytics.ahrefs.com/api/error',
      'https://s.pinimg.com/ct/core.js',
      'https://ct.pinterest.com/v3/?event=init&tid=2612345678901',
      'https://a6.pinterest.com/pcv/v1/',
      'https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=C4A1B2C3D4E5F6G7H8I9&lib=ttq',
      'https://analytics.tiktok.com/api/v2/pixel',
      'https://analytics-ipv6.tiktokw.us/ipv6/enrich_ipv6',
      'https://snap.licdn.com/li.lms-analytics/insight.min.js',
      'https://px.ads.linkedin.com/collect?v=2&pid=1234567',
      'https://px.ads.linkedin.com/wa/?medium=fetch',
      'https://connect.facebook.net/en_US/fbevents.js',
      'https://www.facebook.com/tr/?id=1234567890123456&ev=PageView'
    ])
      expect(quietRequest(url, 'xhr'), url).toBe(true);
    expect(quietRequest('https://www.google.com/maps/embed', 'subFrame')).toBe(false);
  });

  it('send nothing to a self-hosted service of a site built in this run, and still load the rest of its host', () => {
    const s = run(
      fresh(),
      integrations({
        plausible: { site: 'example.com', host: 'https://stats.quiet-test.example' },
        umami: { websiteId: UUID, host: 'https://umami.quiet-test.example' }
      })
    );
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
    for (const path of [
      '/api/script.js',
      `/api/site/tracking-config/${RYBBIT}`,
      '/api/track',
      '/api/identify',
      '/api/replay.js',
      `/api/session-replay/record/${RYBBIT}`,
      `/api/site/${RYBBIT}/feature-flags/evaluate`
    ])
      expect(quietRequest(at(path), 'fetch'), path).toBe(true);
    expect(quietRequest(at('/'), 'mainFrame')).toBe(false);
    // A script ID's own script, and none of it once the project closes.
    rememberOwnIntegrations(
      run(fresh(), integrations({ plausible: { site: 'pa-AbC123xyz', host: 'https://stats.quiet-test.example' } })).site
    );
    expect(quietRequest('https://stats.quiet-test.example/js/pa-AbC123xyz.js', 'script')).toBe(true);
    forgetOwnIntegrations();
    expect(quietRequest('https://stats.quiet-test.example/js/script.js', 'script')).toBe(false);
    expect(quietRequest('https://cdn.usefathom.com/script.js', 'script')).toBe(true);
  });

  it('send nothing to a proxy on the site’s own domain, on this computer or at its Public URL, and leave other websites alone', () => {
    const s = run(
      fresh(),
      { type: 'site.update', baseUrl: 'https://riverside-proxy.example/studio/' } as EditOperation,
      integrations({
        plausible: { site: 'example.com', script: '/stats/js/script.js' },
        umami: { websiteId: UUID, script: 'https://u.quiet-proxy.example/u.js', collector: '/um/api/send' }
      })
    );
    expect(quietRequest('http://127.0.0.1:4173/stats/api/event', 'xhr')).toBe(false);
    rememberOwnIntegrations(s.site);
    for (const [url, type] of [
      ['http://127.0.0.1:4173/stats/js/script.js', 'script'],
      ['http://127.0.0.1:4173/stats/api/event', 'xhr'],
      ['http://localhost:5173/stats/api/event?x=1', 'fetch'],
      ['http://[::1]:4173/stats/api/event', 'xhr'],
      ['http://preview.localhost:8787/um/api/send', 'fetch'],
      // A path on the site's domain is from its root, wherever under it the site is published.
      ['https://riverside-proxy.example/stats/js/script.js', 'script'],
      ['https://u.quiet-proxy.example/u.js', 'script']
    ])
      expect(quietRequest(url, type), url).toBe(true);
    for (const [url, type] of [
      ['http://127.0.0.1:4173/stats/js/other.js', 'script'],
      ['https://another-site.example/stats/api/event', 'xhr'],
      ['https://riverside-proxy.example/studio/stats/js/script.js', 'script'],
      ['https://riverside-proxy.example/stats/', 'mainFrame']
    ])
      expect(quietRequest(url, type), url).toBe(false);
    // A site without a Public URL still has its paths left out on this computer, beside the ones remembered before.
    rememberOwnIntegrations(run(fresh(), integrations({ plausible: { site: 'example.com', collector: '/other/api/event' } })).site);
    expect(quietRequest('http://127.0.0.1:4173/other/api/event', 'xhr')).toBe(true);
    expect(quietRequest('http://127.0.0.1:4173/stats/js/script.js', 'script')).toBe(true);
    forgetOwnIntegrations();
    for (const url of [
      'http://127.0.0.1:4173/stats/js/script.js',
      'https://riverside-proxy.example/stats/js/script.js',
      'https://u.quiet-proxy.example/u.js'
    ])
      expect(quietRequest(url, 'script'), url).toBe(false);
  });
});

describe('asking visitors for consent', () => {
  /** Nothing waits, for either purpose. */
  const NONE = { analytics: '', marketing: '' };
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
      for (const rel of [
        'rel="stylesheet"',
        'rel="alternate STYLESHEET"',
        'rel="preload" as="style"',
        'rel="preload" as="font" crossorigin'
      ]) {
        const link = `<link ${rel} ${href}>`;
        expect(headCodeByConsent(link).waits, link).toContain(href);
        expect(headCodeByConsent(link).now, link).toBe(rel.includes('font') ? '' : slot(0));
      }
    }
    // The site's own files, and addresses that ask no server for anything, load at once.
    for (const href of [
      'href="/a.css"',
      'href="a.css"',
      'href="../fonts/a.woff2"',
      'href="/a.css?family=A&b;=1"',
      'href="data:text/css,body{}"',
      'href=""',
      'href="?v=1"',
      'media="print"'
    ]) {
      for (const rel of ['rel="stylesheet"', 'rel="preload" as="font"']) {
        const link = `<link ${rel} ${href}>`;
        expect(headCodeByConsent(link), link).toEqual({ now: link, waits: '' });
      }
    }
    // What may style the page keeps its place: a <style> with a handler, and a preload its handler makes a stylesheet.
    for (const held of [
      '<style onload="this.onload=null">a{}</style>',
      `<link rel="preload" as="fetch" href="/a.css" onload="this.rel='stylesheet'">`
    ])
      expect(headCodeByConsent(held).now, held).toBe(slot(0));
    // A link that fetches nothing early stays, wherever it points.
    const canonical = '<link rel="canonical" href="https://example.com/">';
    expect(headCodeByConsent(canonical)).toEqual({ now: canonical, waits: '' });
  });

  it('leaves out a <noscript> with more than <meta> in it, wherever it points, as a visitor without scripts cannot say yes (#5208)', () => {
    const pixel = '<noscript><img height="1" width="1" src="https://www.facebook.com/tr?id=1&ev=PageView&noscript=1"/></noscript>';
    // A pixel on the site's own server (a Matomo of its own) tracks as well as one elsewhere.
    const own = '<noscript><img src="/matomo.php?idsite=1&amp;rec=1" alt=""></noscript>';
    const frame = '<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-ABC" height="0" width="0"></iframe></noscript>';
    const outside = '<noscript><link rel="stylesheet" href="https://cdn.example.net/no-js.css"></noscript>';
    // A stylesheet of the site's own can still @import one from elsewhere.
    const styles = '<noscript><style>@import url(https://px.example.net/visit.css);</style></noscript>';
    const later = '<noscript><meta name="a" content="b"><link rel="stylesheet" href="/no-js.css"></noscript>';
    const meta = '<noscript><meta name="x" content="y"><meta name="z" content="w"></noscript>';
    const { now, waits } = headCodeByConsent([VERIFY, GTM, pixel, own, frame, outside, styles, later, meta].join('\n'));
    expect(now.split('\n')).toEqual([VERIFY, meta]);
    // Not even in the template, which nothing reads it from: a visitor who accepts runs the script beside it.
    expect(waits).toBe(GTM);
    // A site with nothing else that waits has nothing to ask about, and nothing goes in the body.
    const s = run(fresh(), { type: 'site.update', headCode: own, privacyConsent: true });
    expect(publishedHeadParts(s.site)).toEqual({ now: '', waits: NONE, body: '' });
    expect(showsConsent(s)).toBe(false);
    // Not asked, it goes at the start of the body.
    expect(publishedHeadParts(run(s, { type: 'site.update', privacyConsent: false }).site)).toEqual({
      now: '',
      waits: NONE,
      body: own
    });
  });

  it('asks a site whose only third-party request is a font stylesheet', () => {
    const s = run(fresh(), {
      type: 'site.update',
      headCode: '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">',
      privacyConsent: true
    });
    expect(showsConsent(s)).toBe(true);
    const head = publishedHead(s);
    expect(head.indexOf('<template')).toBeGreaterThan(0);
    expect(head.slice(0, head.indexOf('<template'))).not.toContain('fonts.googleapis.com');
    expect(head.slice(head.indexOf('<template'), head.indexOf('</template>'))).toContain('fonts.googleapis.com');
    // Without the setting it loads where it stands, with no slot.
    expect(publishedHead(run(s, { type: 'site.update', privacyConsent: false }))).toBe(
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">'
    );
  });

  it('puts what waits in an inert template, every integration in it, with the script that adds it once the visitor accepts', () => {
    const s = run(fresh(), integrations({ fathom: { siteId: 'ABCDEFGH' }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }), {
      type: 'site.update',
      headCode: `${VERIFY}\n${GTM}`,
      privacyConsent: true
    });
    const head = publishedHead(s);
    expect(
      head.startsWith(`${VERIFY}\n<template id="${CONSENT_TEMPLATE_IDS.analytics}">\n<script src="https://cdn.usefathom.com/script.js"`)
    ).toBe(true);
    expect(head).toContain(`${GTM}\n</template>\n<script>(() => {`);
    expect(head).toContain(`KEY = "so-consent:${s.manifest.projectId}:"`);
    // Nothing outside the template loads a tracker before the choice.
    expect(head.slice(0, head.indexOf('<template')).match(/<script/g)).toBeNull();
    // What waits is fingerprinted: a new service asks again, a verification tag does not.
    const policy = (state: ProjectState) => /POLICY = \{"analytics":"([0-9a-f]+)"/.exec(publishedHead(state))![1];
    expect(policy(run(s, { type: 'site.update', headCode: GTM }))).toBe(policy(s));
    expect(policy(run(s, integrations({ umami: { websiteId: UUID } })))).not.toBe(policy(s));
    expect(policy(run(s, integrations({ googleAnalytics: { measurementId: 'G-AB12CD34EG' } })))).not.toBe(policy(s));
    // Remembered per project and the path it is published under.
    expect(consentStorageKey(s)).toBe(`so-consent:${s.manifest.projectId}:`);
    expect(consentStorageKey(run(s, { type: 'site.update', baseUrl: 'https://example.com/studio/' }))).toBe(
      `so-consent:${s.manifest.projectId}:/studio`
    );
    // Without the setting, everything loads at once as before.
    expect(publishedHead(run(s, { type: 'site.update', privacyConsent: false }))).not.toContain('<template');
  });

  it('expires on withdrawal only the cookies of the services the site loads', () => {
    const fathom = run(fresh(), integrations({ fathom: { siteId: 'ABCDEFGH' } }), { type: 'site.update', privacyConsent: true });
    // Nothing the site loads sets a cookie: the script expires none.
    expect(integrationCookies(fathom.site)).toBe('');
    expect(publishedHead(fathom)).toContain('const TRACKED = {};');
    const ga = run(fathom, integrations({ googleAnalytics: { measurementId: 'G-AB12CD34EF' } }));
    const names = new RegExp(`^(?:${integrationCookies(ga.site)})$`);
    expect(['_ga', '_ga_AB12CD34EF', '_gid', '_gat', '_gat_gtag_G_AB12CD34EF'].filter((n) => names.test(n))).toHaveLength(5);
    expect(['_gat_checkout', 'session', 'x_ga', '_gax'].filter((n) => names.test(n))).toEqual([]);
    expect(publishedHead(ga)).toContain(
      `const TRACKED = { analytics: new RegExp(${JSON.stringify(`^(?:${integrationCookies(ga.site)})$`)}) };`
    );
    // One whose settings cannot be used is not loaded, so its cookies are not the site's either.
    expect(integrationCookies({ integrations: { ...fathom.site.integrations, googleAnalytics: { measurementId: 'nope' } } })).toBe('');
  });

  it('shows the banner after the skip link and its button after the footer, on the published website alone', () => {
    const s = run(fresh(), integrations({ googleAnalytics: { measurementId: 'G-AB12CD34EF' } }), {
      type: 'site.update',
      privacyConsent: true
    });
    const files = generateProject(s);
    const layout = files.get(LAYOUT)!;
    const skip = layout.indexOf('class="so-skip-link"');
    const banner = layout.indexOf('<section class="so-consent"');
    expect(skip).toBeGreaterThan(0);
    expect(banner).toBeGreaterThan(skip);
    expect(banner).toBeLessThan(layout.indexOf('{#if showHeader}'));
    expect(layout.slice(layout.lastIndexOf('{#if showFooter}'))).toMatch(
      /\{\/if\}\n\{#if !dev\}\n<div class="so-consent-settings" data-search-ignore>[\s\S]*data-so-consent="settings"[\s\S]*\{\/if\}\n$/
    );
    expect(layout).toContain(
      `<button type="button" class="so-consent__choice" data-so-consent="accept" lang={textLang('consentAccept')}>{text().consentAccept}</button>`
    );
    for (const generate of ['server', 'client'] as const)
      expect(() => compile(layout, { generate, filename: '+layout.svelte' })).not.toThrow();
    expect(files.get(SITE_CSS)).toContain(CONSENT_CSS);
    expect(files.get(VISITOR_TEXT)).toContain('"consentAccept": "Accept"');
    // The editor's preview has none of it.
    const dev = generateProject(s, { instrument: true }).get(LAYOUT)!;
    expect(dev).not.toContain('so-consent');
    expect(dev).not.toContain('googletagmanager');
  });

  it('holds back a proxied service’s tags with the rest while visitors are asked (#3618)', () => {
    const s = run(
      fresh(),
      integrations({
        plausible: { site: 'example.com', script: '/stats/js/script.js' },
        umami: { websiteId: UUID, script: '/u/script.js', collector: '/u/api/send' }
      }),
      { type: 'site.update', privacyConsent: true }
    );
    expect(publishedHeadParts(s.site)).toEqual({
      now: '',
      waits: {
        analytics: `<script defer data-domain="example.com" data-api="/stats/api/event" src="/stats/js/script.js"></script>\n<script defer src="/u/script.js" data-website-id="${UUID}" data-host-url="/u" data-exclude-hash="true"></script>\n${formEventsScript(s.site, 'analytics')}`,
        marketing: ''
      },
      body: ''
    });
  });

  it('asks nothing while nothing waits, and leaves the banner’s words and styles out of a site that never shows it', () => {
    const quiet = run(fresh(), { type: 'site.update', headCode: VERIFY, privacyConsent: true });
    expect(publishedHeadParts(quiet.site)).toEqual({ now: VERIFY, waits: NONE, body: '' });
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
    expect(
      validateState(s)
        .filter((d) => d.site === 'privacyConsent')
        .map((d) => d.code)
    ).toEqual(['INTEGRATION_INVALID']);
    expect(publishedHead(s)).toContain(`<template id="${CONSENT_TEMPLATE_IDS.analytics}">`);
  });
});

describe('telling a service of each page a visitor moves to (#3607)', () => {
  const PAGE_CHANGES = 'src/lib/siteorigin/runtime/page-changes.js';
  // Fathom and Google Analytics stand in for services that ask (GoatCounter and Matomo do).
  const stub = integration('fathom');
  const second = integration('googleAnalytics');
  const TELL = '(view) => window.views.push(view)';
  let code = TELL;
  beforeEach(() => {
    code = TELL;
    stub.pageChanges = () => code;
  });
  afterEach(() => {
    delete stub.pageChanges;
    delete second.pageChanges;
  });
  const withStub = (...ops: EditOperation[]) =>
    run(fresh(), integrations({ fathom: { siteId: 'ABCDEFGH' }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }), ...ops);
  const listener = (id: string, tell: string, held = false) =>
    `<script>(() => {\n\tconst mark = Symbol.for("so-page-changes:${id}");\n\tif (window[mark]) return;\n\twindow[mark] = true;\n\tconst tell = ${tell};\n\taddEventListener("${PAGE_CHANGE_EVENT}", (e) => {${held ? `\n\t\tif (document.documentElement.getAttribute("data-so-consent-analytics") !== 'accept') return;` : ''}\n\t\ttell({ url: e.detail.url, title: e.detail.title });\n\t});\n})();</script>`;

  it('adds nothing to a site whose services follow page changes themselves', () => {
    delete stub.pageChanges;
    const s = run(
      fresh(),
      integrations({
        fathom: { siteId: 'ABCDEFGH' },
        plausible: { site: 'example.com' },
        umami: { websiteId: UUID },
        cloudflare: { token: TOKEN },
        googleAnalytics: { measurementId: 'G-AB12CD34EF' }
      })
    );
    // GoatCounter, Matomo, Swetrix, Clicky, the Pinterest Tag and the Meta Pixel alone ask, and none is added here.
    expect(INTEGRATIONS.filter((i) => i.pageChanges).map((i) => i.id)).toEqual([
      'goatcounter',
      'matomo',
      'swetrix',
      'clicky',
      'pinterestTag',
      'metaPixel'
    ]);
    expect(tellsPageChanges(s.site)).toBe(false);
    const files = generateProject(s);
    expect(files.has(PAGE_CHANGES)).toBe(false);
    expect(files.get(LAYOUT)).not.toContain('tellPageChanges');
    expect(integrationHead(s.site)).not.toContain(PAGE_CHANGE_EVENT);
  });

  it('hands each page change to a service that asks, from the published layout alone', () => {
    const s = withStub();
    expect(tellsPageChanges(s.site)).toBe(true);
    // Its listener comes first, before any service's own tags, and once however many services there are.
    const head = integrationHead(s.site);
    expect(head.startsWith(`${listener('fathom', TELL)}\n<script src="https://cdn.usefathom.com/script.js"`)).toBe(true);
    expect(head.split(PAGE_CHANGE_EVENT)).toHaveLength(2);
    const files = generateProject(s);
    const layout = files.get(LAYOUT)!;
    // Called once, as the layout starts (its instance script's own statements), and never under `vite dev`.
    const script = layout.slice(layout.indexOf('<script>'), layout.indexOf('</script>'));
    expect(script).toContain(
      `\n\timport { dev } from '$app/env';\n\timport { tellPageChanges } from '../lib/siteorigin/runtime/page-changes.js';\n`
    );
    expect(script).toContain('\n\tif (!dev) tellPageChanges();\n');
    expect(layout.split('tellPageChanges();')).toHaveLength(2);
    for (const generate of ['server', 'client'] as const)
      expect(() => compile(layout, { generate, filename: '+layout.svelte' })).not.toThrow();
    expect(files.get(PAGE_CHANGES)).toBe(PAGE_CHANGES_JS);
    expect(PAGE_CHANGES_JS).toContain(`new CustomEvent("${PAGE_CHANGE_EVENT}", { detail: { url: location.href, title: document.title } })`);
    // The editor's preview has none of it, nor its tags.
    const preview = generateProject(s, { instrument: true });
    expect(preview.has(PAGE_CHANGES)).toBe(false);
    expect(preview.get(LAYOUT)).not.toContain('tellPageChanges');
    expect(preview.get(LAYOUT)).not.toContain(PAGE_CHANGE_EVENT);
  });

  it('puts every service’s listener before the first service’s own tags', () => {
    second.pageChanges = () => '(view) => window.later.push(view)';
    const head = integrationHead(withStub().site);
    expect(
      head.startsWith(
        `${listener('fathom', TELL)}\n${listener('googleAnalytics', '(view) => window.later.push(view)')}\n<script src="https://cdn.usefathom.com/script.js"`
      )
    ).toBe(true);
  });

  it('adds nothing for a service whose settings a hand edit left unusable, or that asks with nothing', () => {
    const s = withStub();
    (s.site.integrations as Record<string, unknown>).fathom = { siteId: '!' };
    expect(tellsPageChanges(s.site)).toBe(false);
    expect(generateProject(s).has(PAGE_CHANGES)).toBe(false);
    expect(integrationHead(s.site)).not.toContain(PAGE_CHANGE_EVENT);
    code = '';
    const empty = withStub();
    expect(tellsPageChanges(empty.site)).toBe(false);
    expect(generateProject(empty).has(PAGE_CHANGES)).toBe(false);
    expect(generateProject(empty).get(LAYOUT)).not.toContain('tellPageChanges');
    expect(integrationHead(empty.site)).not.toContain(PAGE_CHANGE_EVENT);
  });

  it('holds the listener for the visitor’s consent, first of what waits, hears nothing but a yes, and asks again when it changes', () => {
    const s = withStub({ type: 'site.update', privacyConsent: true });
    const head = publishedHead(s);
    expect(head.startsWith(`<template id="${CONSENT_TEMPLATE_IDS.analytics}">\n${listener('fathom', TELL, true)}\n`)).toBe(true);
    expect(head.slice(0, head.indexOf('<template')).match(/<script/g)).toBeNull();
    const policy = () => /POLICY = \{"analytics":"([0-9a-f]+)"/.exec(publishedHead(s))![1];
    const before = policy();
    code = '(view) => window.views.push(view.url)';
    expect(policy()).not.toBe(before);
  });
});

describe('finding a service', () => {
  const found = (query: string) => INTEGRATIONS.filter((i) => integrationMatches(i, query)).map((i) => i.id);

  it('matches the start of a word of its name or terms, in any case, every word typed', () => {
    expect(found('')).toHaveLength(INTEGRATIONS.length);
    expect(found('ga')).toEqual(['googleAnalytics']);
    expect(found('Self-Host')).toEqual(['plausible', 'umami', 'rybbit', 'goatcounter', 'matomo', 'openpanel', 'swetrix']);
    expect(found('heatmaps')).toEqual(['clarity', 'posthog', 'clicky']);
    expect(found('piwik')).toEqual(['matomo']);
    expect(found('adwords')).toEqual(['googleAds']);
    expect(found('web vitals cloud')).toEqual(['cloudflare']);
    expect(found('lytics')).toEqual([]);
    expect(found('---')).toEqual([]);
  });

  it('puts every service in a category, at its own place there', () => {
    const ids = INTEGRATION_CATEGORIES.map((c) => c.id) as readonly string[];
    for (const i of INTEGRATIONS) expect(ids).toContain(i.category);
    for (const c of ids) {
      const ranks = INTEGRATIONS.filter((i) => i.category === c).map((i) => i.rank);
      expect(new Set(ranks).size).toBe(ranks.length);
    }
  });

  it('gives the Command Menu every service’s name and terms', () => {
    for (const { name, terms } of INTEGRATIONS) for (const word of [name, ...terms]) expect(integrationKeywords()).toContain(word);
  });
});

describe('Site settings summaries of added integrations', () => {
  it('says a service by its first setting, an address by its host, and its own addresses without spelling them out', () => {
    expect(integrationFacts(integration('clarity'), { projectId: 'sample2026' })).toEqual([{ value: 'sample2026', name: 'Project ID' }]);
    // A GoatCounter of the author's own: its collector's host, never the whole address.
    expect(integrationFacts(integration('goatcounter'), { site: 'https://stats.example.com/count' })).toEqual([
      { value: 'stats.example.com', name: 'Code or collector address' }
    ]);
    expect(integrationFacts(integration('goatcounter'), { site: 'mycode' })).toEqual([
      { value: 'mycode', name: 'Code or collector address' }
    ]);
    expect(integrationFacts(integration('plausible'), { site: 'example.com', host: 'https://stats.example.com' })).toEqual([
      { value: 'example.com', name: 'Domain or script ID' },
      { text: 'Your own addresses' }
    ]);
  });

  it('says where the added ones run only for those set up, with or without consent', () => {
    expect(integrationsPlacement({})).toBe(
      'Each one set up puts its code on every page of the published website. None runs in the editor’s preview.'
    );
    expect(integrationsPlacement({ privacyConsent: true })).toMatch(/to run once a visitor accepts\. None runs in the editor’s preview\.$/);
    // Beside an advertising service visitors answer Analytics and Marketing apart, and each row says which it waits for (#5774).
    expect(integrationsPlacement({ privacyConsent: true, integrations: { googleAds: { conversionId: 'AW-123456789' } } })).toMatch(
      /to run once a visitor accepts what it waits for\. None runs/
    );
  });

  it('never asks to turn on consent in a category note once it is on', () => {
    for (const c of INTEGRATION_CATEGORIES) expect(c.asked).not.toMatch(/turn on Ask visitors for consent/);
  });
});
