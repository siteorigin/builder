/**
 * The LinkedIn Insight Tag (#5788): added from its numeric partner ID and, if the author chooses, the ID of the conversion
 * each form sent counts as, each typed alone or read out of LinkedIn's pasted code. What `site.update` keeps and refuses,
 * the tags the published website gets (once a visitor accepts Marketing, on a site that asks), and what a withdrawal stops
 * and clears. Its script in a real browser (consent, page visits, forms and withdrawal) is linkedin-insight-browser.test.ts.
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
  integrationFacts,
  integrationHead,
  integrationPurpose,
  LINKEDIN_SCRIPT,
  quietRequest,
  setsCookies
} from '@shared/integrations';
import { projectSummary } from '../../src/agent/context';

const ID = '1234567';
const OTHER = '7654321';
const CONVERSION = '87654321';
/** LinkedIn's base code as Campaign Manager gives it. */
const BASE_CODE = `<script type="text/javascript">
_linkedin_partner_id = "${ID}";
window._linkedin_data_partner_ids = window._linkedin_data_partner_ids || [];
window._linkedin_data_partner_ids.push(_linkedin_partner_id);
</script><script type="text/javascript">
(function(l) {
if (!l){window.lintrk = function(a,b){window.lintrk.q.push([a,b])};
window.lintrk.q=[]}
var s = document.getElementsByTagName("script")[0];
var b = document.createElement("script");
b.type = "text/javascript";b.async = true;
b.src = "https://snap.licdn.com/li.lms-analytics/insight.min.js";
s.parentNode.insertBefore(b, s);})(window.lintrk);
</script>
<noscript>
<img height="1" width="1" style="display:none;" alt="" src="https://px.ads.linkedin.com/collect/?pid=${ID}&fmt=gif" />
</noscript>`;
/** A conversion's event-specific code as Campaign Manager gives it. */
const EVENT_CODE = `<script>\n  window.lintrk('track', { conversion_id: ${CONVERSION} });\n</script>`;
const LAYOUT = 'src/routes/+layout.svelte';

const fresh = () => createStarterState('blank', 'Riverside Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const linkedin = (settings: Record<string, unknown> | null): EditOperation =>
  ({ type: 'site.update', integrations: { linkedinInsight: settings } }) as EditOperation;
const kept = (settings: Record<string, unknown>, s = fresh()) => run(s, linkedin(settings)).site.integrations?.linkedinInsight;

describe('the LinkedIn Insight Tag', () => {
  it('keeps the partner ID alone, out of the tag’s code pasted for it', () => {
    for (const pasted of [
      ` ${ID} `,
      BASE_CODE,
      // As a one-line field takes it, its line breaks gone.
      BASE_CODE.replaceAll('\n', ''),
      `_linkedin_partner_id = "${ID}"`,
      `window._linkedin_data_partner_ids.push('${ID}');`,
      `<img src="https://px.ads.linkedin.com/collect/?pid=${ID}&amp;fmt=gif" />`
    ]) {
      expect(validateOperation(linkedin({ partnerId: pasted })).ok, pasted).toBe(true);
      expect(kept({ partnerId: pasted }), pasted).toEqual({ partnerId: ID });
    }
    const s = run(fresh(), linkedin({ partnerId: ID, conversionId: CONVERSION }));
    expect(projectSummary(s, 1).site).toHaveProperty('integrations', { linkedinInsight: { partnerId: ID, conversionId: CONVERSION } });
    expect(run(s, linkedin(null)).site.integrations).toBeUndefined();
  });

  it('keeps the conversion ID alone, out of its event code, and takes both IDs from the two pasted together', () => {
    for (const pasted of [` ${CONVERSION} `, EVENT_CODE, `lintrk('track', { "conversion_id": "${CONVERSION}", event_id: 'x' });`])
      expect(kept({ partnerId: ID, conversionId: pasted }), pasted).toEqual({ partnerId: ID, conversionId: CONVERSION });
    const both = { partnerId: ID, conversionId: CONVERSION };
    expect(kept({ partnerId: `${BASE_CODE}\n${EVENT_CODE}` })).toEqual(both);
    expect(kept({ conversionId: `${BASE_CODE}\n${EVENT_CODE}` }, run(fresh(), linkedin({ partnerId: OTHER })))).toEqual(both);
    expect(() => kept({ partnerId: `${BASE_CODE}\n${EVENT_CODE}`, conversionId: '999' })).toThrow(
      'LinkedIn Insight Tag: the pasted snippet gives another Conversion ID.'
    );
    // Site settings fills the other field from the same reading.
    const [partner, conversion] = integration('linkedinInsight').fields;
    expect(partner.fills!(`${BASE_CODE}${EVENT_CODE}`)).toEqual({ conversionId: CONVERSION });
    expect(conversion.fills!(`${BASE_CODE}${EVENT_CODE}`)).toEqual({ partnerId: ID });
    for (const field of [partner, conversion]) for (const one of [ID, BASE_CODE, EVENT_CODE]) expect(field.fills!(one)).toBeNull();
  });

  it('forgets the conversion with the partner ID it belonged to, and clears it alone', () => {
    const s = run(fresh(), linkedin({ partnerId: ID, conversionId: CONVERSION }));
    expect(kept({ partnerId: BASE_CODE }, s)).toEqual({ partnerId: ID, conversionId: CONVERSION });
    expect(kept({ partnerId: OTHER }, s)).toEqual({ partnerId: OTHER });
    expect(kept({ partnerId: OTHER, conversionId: '42' }, s)).toEqual({ partnerId: OTHER, conversionId: '42' });
    expect(kept({ conversionId: '' }, s)).toEqual({ partnerId: ID });
  });

  it('refuses what is no ID, or a paste that leaves which is meant unclear, saying why', () => {
    const PARTNER = /^LinkedIn Insight Tag: A LinkedIn partner ID is a number/;
    const CONVERSION_REFUSED = /^LinkedIn Insight Tag: A LinkedIn conversion ID is a number/;
    for (const [settings, message] of [
      [{}, /^LinkedIn Insight Tag: Enter the partner ID/],
      [{ conversionId: CONVERSION }, /^LinkedIn Insight Tag: Enter the partner ID/],
      [{ partnerId: 'abc' }, PARTNER],
      [{ partnerId: '0123456' }, PARTNER],
      [{ partnerId: '1234567890123' }, PARTNER],
      [{ partnerId: `${ID}';alert(1);//` }, PARTNER],
      [{ partnerId: '12 34567' }, PARTNER],
      // A conversion's code alone names no tag.
      [{ partnerId: EVENT_CODE }, PARTNER],
      // An ID a tag manager or script gives leaves the live one out: one beside it is no stand-in.
      [{ partnerId: `// was _linkedin_partner_id = "${ID}";\n_linkedin_partner_id = {{Partner ID}};` }, PARTNER],
      [{ partnerId: `// _linkedin_partner_id = "${OTHER}";\n_linkedin_partner_id /* live */ = "${ID}";` }, PARTNER],
      [{ partnerId: `// _linkedin_partner_id = "${OTHER}";\n_linkedin_partner_id = /* live */ "${ID}";` }, PARTNER],
      [{ partnerId: `_linkedin_partner_id = "${ID}" + suffix;` }, PARTNER],
      [{ partnerId: `${BASE_CODE}\nwindow._linkedin_data_partner_ids.push(other);` }, PARTNER],
      [{ partnerId: BASE_CODE.replace(`pid=${ID}`, 'pid={{id}}') }, PARTNER],
      // Two IDs, one left in a comment alike, or one an escape could spell.
      [{ partnerId: `${BASE_CODE}\n${BASE_CODE.replaceAll(ID, OTHER)}` }, PARTNER],
      [{ partnerId: `/* ${OTHER} */ ${BASE_CODE}` }, PARTNER],
      [{ partnerId: `${BASE_CODE} // \\x37654321` }, PARTNER],
      // Two conversions beside the tag's code: neither is dropped in silence.
      [{ partnerId: `${BASE_CODE}${EVENT_CODE}${EVENT_CODE.replace(CONVERSION, '999')}` }, PARTNER],
      [{ partnerId: ID.repeat(700) }, /Partner ID is at most/],
      [{ partnerId: ID, conversionId: 'AbC' }, CONVERSION_REFUSED],
      [{ partnerId: ID, conversionId: '1234567890123456' }, CONVERSION_REFUSED],
      [{ partnerId: ID, conversionId: BASE_CODE }, CONVERSION_REFUSED],
      [{ partnerId: ID, conversionId: `lintrk('track', { conversion_id: id }); // ${CONVERSION}` }, CONVERSION_REFUSED],
      [{ partnerId: ID, conversionId: `// ${EVENT_CODE}\nlintrk('track', conversion);` }, CONVERSION_REFUSED],
      [{ partnerId: ID, conversionId: `${EVENT_CODE}${EVENT_CODE.replace(CONVERSION, '999')}` }, CONVERSION_REFUSED]
    ] as const)
      expect(() => run(fresh(), linkedin(settings)), JSON.stringify(settings).slice(0, 120)).toThrow(message);
  });

  it('is advertising: listed with Google’s, setting cookies, and waiting for Marketing', () => {
    const i = integration('linkedinInsight');
    expect([i.category, i.advertising, integrationPurpose(i), setsCookies(i, { partnerId: ID })]).toEqual([
      'advertising',
      true,
      'marketing',
      true
    ]);
    expect(consentPurposes(run(fresh(), linkedin({ partnerId: ID })).site)).toEqual(['analytics', 'marketing']);
    expect(integrationFacts(i, { partnerId: ID })).toEqual([{ value: ID, name: 'Partner ID' }, { text: 'Tag only, no form conversions' }]);
    expect(integrationFacts(i, { partnerId: ID, conversionId: CONVERSION })[1]).toEqual({ text: 'Form conversion', value: CONVERSION });
  });

  it('puts its base code in the published website’s head, without its <noscript> image, never in the editor’s preview', () => {
    const s = run(fresh(), linkedin({ partnerId: ID }));
    const head = integrationHead(s.site);
    expect(head).toContain(`window._linkedin_partner_id = '${ID}';`);
    expect(head).toContain('window._linkedin_data_partner_ids.push(window._linkedin_partner_id);');
    expect(head).toContain('window.lintrk.q = [];');
    expect(head).toContain(`<script async src="${LINKEDIN_SCRIPT}"></script>`);
    expect(head).not.toMatch(/noscript|px\.ads\.linkedin\.com/);
    // Its own code reports each page moved to: a call of SiteOrigin Studio's would report it twice.
    expect(integration('linkedinInsight').pageChanges).toBeUndefined();
    expect(head).not.toContain("lintrk('track'");
    const files = generateProject(s);
    expect(files.get(LAYOUT)).toContain(LINKEDIN_SCRIPT);
    expect(files.has('src/lib/siteorigin/runtime/page-changes.js')).toBe(false);
    for (const [path, text] of generateProject(s, { instrument: true }))
      if (path.startsWith('src/')) expect(String(text), path).not.toMatch(/licdn|lintrk/);
  });

  it('waits for the visitor’s Marketing yes on a site that asks, with nothing for Analytics', () => {
    const s = run(fresh(), linkedin({ partnerId: ID, conversionId: CONVERSION }), { type: 'site.update', privacyConsent: true });
    const { now, waits } = publishedHeadParts(s.site);
    expect(waits.marketing).toContain(LINKEDIN_SCRIPT);
    expect(waits.marketing).toContain(`conversion_id: ${CONVERSION}`);
    expect(waits.analytics).not.toMatch(/linkedin|licdn|lintrk/i);
    // What runs before any answer holds the tag's withdrawal alone, never the tag.
    expect(now).not.toMatch(/_linkedin_partner_id|<script[^>]*licdn/);
    const head = publishedHead(s);
    const start = head.indexOf(`<template id="${CONSENT_TEMPLATE_IDS.marketing}">`);
    const tag = head.indexOf(`<script async src="${LINKEDIN_SCRIPT}">`);
    expect(tag).toBeGreaterThan(start);
    expect(tag).toBeLessThan(head.indexOf('</template>', start));
  });

  it('records a sent form as its conversion alone, and no form without one', () => {
    const i = integration('linkedinInsight');
    expect(i.formEvent!({ partnerId: ID })).toBeNull();
    expect(i.formEvent!({ partnerId: ID, conversionId: CONVERSION })).toEqual({
      ready: 'window.lintrk',
      send: `() => new Promise((done) => { const timer = setTimeout(done, 1000); window.lintrk('track', { conversion_id: ${CONVERSION}, commandCallback: () => (clearTimeout(timer), done()) }); })`
    });
    expect(i.event).toBeUndefined();
  });

  it('is stopped on a withdrawal of Marketing without a call LinkedIn does not have, and its own cookies expire', () => {
    const site = run(fresh(), linkedin({ partnerId: ID }), { type: 'site.update', privacyConsent: true }).site;
    expect(consentDenials(site, 'analytics')).toEqual([]);
    const [denial] = consentDenials(site, 'marketing');
    expect(denial).toContain('window.lintrk = () => {};');
    for (const key of ['li_adsId', 'li_hem']) expect(denial).toContain(key);
    expect(denial).not.toMatch(/revoke|lintrk\(|_linkedin_data_partner_ids/);
    const cookies = new RegExp(`^(?:${integrationCookies(site)})$`);
    for (const name of ['li_fat_id', 'li_giant', 'li_adsId', 'ln_or', 'oribi_cookie_test', 'oribili_user_guid'])
      expect(cookies.test(name), name).toBe(true);
    for (const name of ['li_fat_idx', 'xli_giant', '_guid', 'ar_debug', '_ga']) expect(cookies.test(name), name).toBe(false);
  });

  it('is never loaded or reported to from SiteOrigin Studio’s hidden windows', () => {
    for (const url of [LINKEDIN_SCRIPT, 'https://px.ads.linkedin.com/collect?v=2', 'https://px.ads.linkedin.com/wa/?medium=fetch'])
      expect(quietRequest(url, 'script'), url).toBe(true);
    expect(quietRequest('https://www.linkedin.com/embed/feed/update/1', 'subFrame')).toBe(false);
  });
});
