/**
 * The Meta Pixel (#5787): added from its numeric pixel ID, typed alone or read out of its pasted base code. What
 * `site.update` keeps and refuses, the tags the published website gets (once a visitor accepts Marketing, on a site that
 * asks), and what a withdrawal tells it and clears. Its script in a real browser (consent, page views, leads and
 * withdrawal) is meta-pixel-browser.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, publishedHead } from '@generator/index';
import { CONSENT_TEMPLATE_IDS, publishedHeadParts } from '@generator/privacy-consent';
import {
  consentDenials,
  consentPurposes,
  integration,
  integrationCookies,
  integrationHead,
  integrationPurpose,
  META_SCRIPT,
  quietRequest,
  setsCookies
} from '@shared/integrations';
import { projectSummary } from '../../src/agent/context';

const ID = '1234567890123456';
const OTHER = '987654321098765';
/** Meta's base code as Events Manager gives it. */
const BASE_CODE = `<!-- Meta Pixel Code -->
<script>
!function(f,b,e,v,n,t,s)
{if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};
if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];
s.parentNode.insertBefore(t,s)}(window, document,'script',
'https://connect.facebook.net/en_US/fbevents.js');
fbq('init', '${ID}');
fbq('track', 'PageView');
</script>
<noscript><img height="1" width="1" style="display:none"
src="https://www.facebook.com/tr?id=${ID}&ev=PageView&noscript=1"
/></noscript>
<!-- End Meta Pixel Code -->`;
const LAYOUT = 'src/routes/+layout.svelte';
const REFUSED = /A Meta pixel ID is a number of 14 to 18 digits/;

const fresh = () => createStarterState('blank', 'Riverside Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const meta = (settings: Record<string, unknown> | null): EditOperation =>
  ({ type: 'site.update', integrations: { metaPixel: settings } }) as EditOperation;
const kept = (pixelId: string) => run(fresh(), meta({ pixelId })).site.integrations?.metaPixel?.pixelId;

describe('the Meta Pixel', () => {
  it('keeps the pixel ID alone, out of the base code or its image pasted for it', () => {
    for (const pasted of [
      ` ${ID} `,
      BASE_CODE,
      `fbq("init","${ID}");`,
      `fbq('init', ${ID})`,
      `window['fbq']('init', '${ID}');`,
      `fbq('init', '${ID}', { em: 'insert_email_variable' });`,
      `<img src="https://www.facebook.com/tr?id=${ID}&amp;ev=PageView&amp;noscript=1">`,
      `https://www.facebook.com/tr/?ev=PageView&id=${ID}`,
      // The one ID a paste names, wherever it is: a pixel ID's field holding one is no guess.
      `<!-- ${BASE_CODE} -->`
    ]) {
      expect(validateOperation(meta({ pixelId: pasted })).ok, pasted).toBe(true);
      expect(kept(pasted), pasted).toBe(ID);
    }
    const s = run(fresh(), meta({ pixelId: OTHER }));
    expect(projectSummary(s, 1).site).toHaveProperty('integrations', { metaPixel: { pixelId: OTHER } });
    expect(run(s, meta(null)).site.integrations).toBeUndefined();
  });

  it('refuses what is no pixel ID, or a paste that names two, saying why', () => {
    for (const [pixelId, message] of [
      ['1234567890', REFUSED],
      ['1234567890123456789', REFUSED],
      ['0123456789012345', REFUSED],
      ['YOUR_PIXEL_ID', REFUSED],
      [`${ID}');alert(1);//`, REFUSED],
      [`fbq('init', '${ID}x')`, REFUSED],
      [`fbq('track', 'Purchase', { value: ${ID} })`, REFUSED],
      // An id outside the pixel's own image address is another service's.
      [`https://other.example/?id=${ID}`, REFUSED],
      [`https://www.facebook.com/profile.php?id=${ID}`, REFUSED],
      [`https://www.facebook.com/tr?hid=${ID}`, REFUSED],
      // An init call naming its pixel by a variable leaves the live ID out: another in the paste is no stand-in.
      ...['{{Pixel ID}}', 'pixelId', `"${ID}" + suffix`, `/* live */ '${ID}'`].map(
        (named) => [`// was fbq('init', '${OTHER}');\nfbq('init', ${named});`, REFUSED] as const
      ),
      [`window['fbq']('init', pixelId);\n<img src="https://www.facebook.com/tr?id=${OTHER}">`, REFUSED],
      [`window['fbq']('init', '${ID}');\n<img src="https://www.facebook.com/tr?id=${OTHER}">`, REFUSED],
      // A comment inside a call, or another script's init, is not read for an ID.
      [`fbq('init', '${ID}'); fbq('init' /* second */, '${OTHER}');`, REFUSED],
      [`logger('init', '${ID}'); fbq('track', 'PageView');`, REFUSED],
      // One address naming two pixels, and a host that only ends like Meta's.
      [`https://www.facebook.com/tr?id=${ID}&id=${OTHER}`, REFUSED],
      [`https://not-facebook.com/tr?id=${ID}`, REFUSED],
      [`https://example.com/facebook.com/tr?id=${ID}`, REFUSED],
      [`fbq('track', 'PageView'); https://example.com/?id=${ID}`, REFUSED],
      [`window['other-fbq']('init', '${ID}');`, REFUSED],
      // An escape could spell another ID beside the one shown.
      ...['%31', '&#49;', '\\x31', '\\u0031'].map(
        (one) => [`<img src="https://www.facebook.com/tr?id=${one}234567890123457">\n// fbq('init', '${ID}');`, REFUSED] as const
      ),
      // Two pixels, one of them commented out or only in the image: which is meant is never guessed.
      [`fbq('init', '${ID}');\nfbq('init', '${OTHER}');`, REFUSED],
      [`// fbq('init', '${OTHER}');\n${BASE_CODE}`, REFUSED],
      [`fbq('init', '${ID}');<img src="https://www.facebook.com/tr?ev=PageView&id=${OTHER}">`, REFUSED],
      [ID.repeat(400), /Pixel ID is at most/]
    ] as const)
      expect(() => run(fresh(), meta({ pixelId })), pixelId.slice(0, 80)).toThrow(message);
    expect(() => run(fresh(), meta({}))).toThrow(/^Meta Pixel: Enter the pixel ID/);
  });

  it('is advertising: listed with Google’s, setting cookies, and waiting for Marketing', () => {
    const i = integration('metaPixel');
    expect([i.category, i.advertising, integrationPurpose(i), setsCookies(i, { pixelId: ID })]).toEqual([
      'advertising',
      true,
      'marketing',
      true
    ]);
    expect(i.setup).toContain('automatic advanced matching off');
    expect(consentPurposes(run(fresh(), meta({ pixelId: ID })).site)).toEqual(['analytics', 'marketing']);
  });

  it('puts its tag in the published website’s head, without the image beacon, never in the editor’s preview', () => {
    const s = run(fresh(), meta({ pixelId: ID }));
    const head = integrationHead(s.site);
    // Meta's own counting of address changes is off, a PageView after the first is let through, and the events and
    // matching that read buttons and form fields are off before the pixel starts.
    expect(head).toContain(
      [
        'window.fbq.disablePushState = true;',
        'window.fbq.allowDuplicatePageViews = true;',
        `window.fbq('set', 'autoConfig', false, '${ID}');`,
        `window.fbq('optOut', '${ID}', 'AutomaticMatching');`,
        `window.fbq('init', '${ID}');`,
        "window.fbq('track', 'PageView');</script>",
        `<script async src="${META_SCRIPT}"></script>`
      ].join('\n')
    );
    expect(META_SCRIPT).toBe('https://connect.facebook.net/en_US/fbevents.js');
    expect(head).not.toContain('noscript');
    expect(head).not.toContain('facebook.com/tr');
    const files = generateProject(s);
    expect(files.get(LAYOUT)).toContain(META_SCRIPT);
    // It hears of each page after the first from the published layout.
    expect(files.get(LAYOUT)).toContain('\n\tif (!dev) tellPageChanges();\n');
    for (const [path, text] of generateProject(s, { instrument: true }))
      if (path.startsWith('src/')) expect(String(text), path).not.toMatch(/connect\.facebook\.net|\bfbq\b/);
  });

  it('waits for the visitor’s Marketing yes on a site that asks, with all it adds, and nothing for Analytics', () => {
    const s = run(fresh(), meta({ pixelId: ID }), { type: 'site.update', privacyConsent: true });
    const { now, waits, body } = publishedHeadParts(s.site);
    expect(waits.marketing).toContain(META_SCRIPT);
    expect(waits.marketing).toContain(`window.fbq('init', '${ID}');`);
    expect(waits.marketing).toContain('so-page-changes:metaPixel');
    expect(waits.marketing).toContain("window.fbq('track', 'Lead', { content_name: form })");
    for (const text of [now, waits.analytics, body]) expect(text).not.toMatch(/facebook|fbq/);
    const head = publishedHead(s);
    const held = head.indexOf(`<template id="${CONSENT_TEMPLATE_IDS.marketing}">`);
    expect(held).toBeGreaterThan(-1);
    expect(head.indexOf(META_SCRIPT)).toBeGreaterThan(held);
    expect(head.lastIndexOf(META_SCRIPT)).toBeLessThan(head.indexOf('</template>', held));
    expect(head).not.toContain('<noscript><img');
  });

  it('records a sent form as a Lead named by the form alone', () => {
    const { ready, send } = integration('metaPixel').formEvent!({ pixelId: ID })!;
    expect(ready).toBe('window.fbq?.callMethod');
    expect(send).toContain("(form) => { window.fbq('track', 'Lead', { content_name: form });");
    expect(integration('metaPixel').event).toBeUndefined();
  });

  it('is revoked on a withdrawal of Marketing, what it had waiting dropped first, and its own cookies expire', () => {
    const site = run(fresh(), meta({ pixelId: ID }), { type: 'site.update', privacyConsent: true }).site;
    expect(consentDenials(site, 'analytics')).toEqual([]);
    const [denial] = consentDenials(site, 'marketing');
    expect(denial.indexOf('fbq.queue.length = 0')).toBeGreaterThan(-1);
    expect(denial.indexOf('fbq.queue.length = 0')).toBeLessThan(denial.indexOf("fbq('consent', 'revoke')"));
    for (const key of ['multiFbc', 'fbcEbpOrigin', 'lastExternalReferrer', 'lastExternalReferrerTime', `_fbq_rc_${ID}`])
      expect(denial).toContain(key);
    const cookies = new RegExp(`^(?:${integrationCookies(site)})$`);
    for (const name of ['_fbp', '_fbc', '_fbleid']) expect(cookies.test(name), name).toBe(true);
    for (const name of ['_fb', '_fbpx', 'x_fbp', 'fbsr_123', '_ga']) expect(cookies.test(name), name).toBe(false);
  });

  it('is never loaded or reported to from SiteOrigin Studio’s hidden windows, where Facebook’s pages and embeds still load', () => {
    expect(integration('metaPixel').origins).toEqual([
      'https://connect.facebook.net',
      'https://www.facebook.com',
      'https://www.instagram.com'
    ]);
    for (const url of [
      META_SCRIPT,
      'https://connect.facebook.net/de_DE/fbevents.js',
      `https://connect.facebook.net/signals/config/${ID}?v=2.9.447&r=stable`,
      'https://connect.facebook.net/log/fbevents_telemetry/',
      `https://www.facebook.com/tr/?id=${ID}&ev=PageView`,
      `https://www.facebook.com/tr?id=${ID}&ev=PageView&noscript=1`,
      'https://www.facebook.com/privacy_sandbox/topics/registration/',
      'https://www.instagram.com/tr/'
    ])
      expect(quietRequest(url, 'script'), url).toBe(true);
    for (const url of [
      'https://www.facebook.com/siteorigin',
      'https://www.facebook.com/travel',
      'https://www.facebook.com/plugins/page.php?href=x',
      'https://connect.facebook.net/en_US/sdk.js',
      'https://www.instagram.com/embed.js'
    ])
      expect(quietRequest(url, 'subFrame'), url).toBe(false);
  });
});
