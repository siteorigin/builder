/**
 * Clicky (#5764): what `site.update` keeps and refuses, its site ID out of a pasted tracking code, the tags the
 * published website gets, at once or once a visitor accepts, and the cookies a withdrawal expires. What reaches Clicky
 * from a page is clicky-browser.test.ts, and from its real script on a built site tests/e2e/published-analytics.ts.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, publishedHead } from '@generator/index';
import { publishedHeadParts } from '@generator/privacy-consent';
import {
  integration,
  integrationCookies,
  integrationFieldProblem,
  integrationProblem,
  integrationPurpose,
  quietRequest,
  setsCookies,
  tellsPageChanges
} from '@shared/integrations';

const ID = '101234567';
const SCRIPT = `https://static.getclicky.com/${ID}.js`;
const LAYOUT = 'src/routes/+layout.svelte';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const clicky = (settings: Record<string, unknown> | null): EditOperation =>
  ({ type: 'site.update', integrations: { clicky: settings } }) as EditOperation;
const added = (siteId = ID) => run(createStarterState('blank', 'Riverside Studio', false), clicky({ siteId }));
const kept = (siteId: string) => added(siteId).site.integrations?.clicky?.siteId;

describe('Clicky', () => {
  it('is added by its site ID, as a service that sets cookies, and refuses what is no ID', () => {
    const i = integration('clicky');
    expect(kept(`  ${ID} `)).toBe(ID);
    expect([i.name, i.category, setsCookies(i, { siteId: ID }), integrationPurpose(i)]).toEqual(['Clicky', 'behavior', true, 'analytics']);
    for (const siteId of ['', '0', '0123', '12a', '-5', '1.5', '1234567890123', '1"};alert(1)', 'clicky'])
      expect(() => added(siteId), siteId).toThrow();
    expect(validateOperation(clicky({ siteId: ID, host: 'x' })).ok).toBe(false);
    const s = added();
    s.site.integrations = { clicky: {} } as never;
    expect(integrationProblem(s.site, 'clicky')).toContain('Site ID');
    expect(run(added(), clicky(null)).site.integrations).toBeUndefined();
  });

  it('takes its ID out of the tracking code pasted whole, in each form Clicky has given it', () => {
    for (const code of [
      `<script async data-id="${ID}" src="//static.getclicky.com/js"></script>`,
      `<!-- Clicky -->\n<script async src="https://static.getclicky.com/js" data-id='${ID}'></script>\n<noscript><p><img alt="Clicky" width="1" height="1" src="//in.getclicky.com/${ID}ns.gif" /></p></noscript>`,
      `<script data-id=${ID} async src=//static.getclicky.com/js></script>`,
      `<script src="//static.getclicky.com/${ID}.js"></script>`,
      `static.getclicky.com/${ID}.js`,
      `<script>var clicky_site_ids = clicky_site_ids || []; clicky_site_ids.push(${ID});</script>\n<script async src="//static.getclicky.com/js"></script>`,
      `<script src="//static.getclicky.com/js"></script><script>try{ clicky.init(${ID}); }catch(e){}</script>`,
      `https://clicky.com/stats/?site_id=${ID}`,
      `<div data-id="7654321"></div>\n<script src="//static.getclicky.com/${ID}.js"></script>`
    ])
      expect(kept(code), code).toBe(ID);
  });

  it('guesses no ID a paste leaves unclear', () => {
    const field = integration('clicky').fields[0];
    for (const code of [
      `<script data-id="${ID}" src="//static.getclicky.com/js"></script><noscript><img src="//in.getclicky.com/7654321ns.gif"></noscript>`,
      `<script data-id="{{Clicky ID}}" src="//static.getclicky.com/js"></script><noscript><img src="//in.getclicky.com/${ID}ns.gif"></noscript>`,
      `<script>clicky_site_ids.push(${ID}, 7654321);</script><script src="//static.getclicky.com/js"></script>`,
      `<script>clicky.init(SITE);</script><img src="//in.getclicky.com/${ID}ns.gif">`,
      `https://example.test/static.getclicky.com/${ID}.js`,
      `<script data-id="${ID}x" src="//static.getclicky.com/js"></script>`,
      `<script data-id="${ID}" src="https://example.test/js"></script>`,
      '<script async src="//static.getclicky.com/js"></script>',
      '<script async src="//static.getclicky.com/js"></script><div data-id="7654321"></div>',
      '<script async src="//static.getclicky.com/js"></script><img src="https://stats.test/p.gif?site_id=7654321">'
    ]) {
      expect(integrationFieldProblem(field, code), code).toContain('A Clicky site ID is a number');
      expect(() => added(code), code).toThrow();
    }
  });

  it('is on the published website alone, without Clicky’s image, and waits for a visitor’s yes where the site asks', () => {
    const s = added();
    const head = publishedHead(s);
    expect(head.split(`<script defer src="${SCRIPT}"></script>`)).toHaveLength(2);
    expect(head).not.toMatch(/<noscript|ns\.gif/);
    expect(tellsPageChanges(s.site)).toBe(true);
    expect(generateProject(s).get(LAYOUT)).toContain(SCRIPT);
    expect(generateProject(s, { instrument: true }).get(LAYOUT)).not.toContain('clicky');

    const parts = publishedHeadParts(run(s, { type: 'site.update', privacyConsent: true } as EditOperation).site);
    expect(parts.waits.analytics).toContain(SCRIPT);
    expect(parts.waits.marketing ?? '').not.toContain('clicky');
    expect(parts.now).not.toContain(SCRIPT);
  });

  it('names its own cookies alone, never a visitor’s opt-out or another site’s', () => {
    const own = new RegExp(`^(?:${integrationCookies(added().site)})$`);
    for (const name of [
      '_jsuid',
      '_first_pageview',
      '_referrer_og',
      '_utm_og',
      '_custom_data_username',
      '_custom_data_email',
      `_heatmaps_g2g_${ID}`
    ])
      expect(own.test(name), name).toBe(true);
    for (const name of [`_no_tracky_${ID}`, '_heatmaps_g2g_7654321', 'jsuid', '_jsuid2', 'my_first_pageview', '_custom_data_', '_utm'])
      expect(own.test(name), name).toBe(false);
  });

  it('is never loaded or reported to by SiteOrigin Studio’s hidden windows', () => {
    expect(quietRequest(SCRIPT, 'script')).toBe(true);
    expect(quietRequest(`https://in.getclicky.com/in.php?site_id=${ID}`, 'fetch')).toBe(true);
    expect(quietRequest('https://clicky.com/help/custom', 'document')).toBe(false);
  });

  it('tells a counted link named with digits alone from one of Clicky’s own goal IDs', () => {
    const goals: string[] = [];
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    const record = new Function('window', `return ${integration('clicky').event!({ siteId: ID })};`)({
      clicky: { goal: (name: string) => goals.push(name) }
    }) as (name: string) => void;
    for (const name of ['2026', 'Book 2026']) record(name);
    expect(goals).toEqual(['link 2026', 'Book 2026']);
  });
});
