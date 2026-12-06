/**
 * Matomo (#3622): added from its site ID and the address of a Matomo Cloud or a self-hosted Matomo (which may be under a
 * path), with or without cookies. What `site.update` keeps and refuses, the tags the published website gets and the
 * page changes it hands on, the cookies a withdrawal expires, what Builder's hidden windows leave out, and when the
 * assistant needs the author's say.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject, publishedHead } from '@generator/index';
import { headCodeChange } from '@engine/head-code-review';
import {
  forgetOwnIntegrations,
  integration,
  integrationCookies,
  setsCookies,
  integrationHead,
  integrationSettings,
  PAGE_CHANGE_EVENT,
  quietRequest,
  rememberOwnIntegrations,
  tellsPageChanges
} from '@shared/integrations';
import { projectSummary } from '../../src/agent/context';

const fresh = () => createStarterState('blank', 'Riverside Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const matomo = (settings: Record<string, unknown> | null): EditOperation =>
  ({ type: 'site.update', integrations: { matomo: settings } }) as EditOperation;
const refusal = (s: ProjectState, op: EditOperation) => {
  try {
    applyOperations(s, [op]);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('The operation was not refused.');
};
const kept = (host: string) => run(fresh(), matomo({ siteId: '7', host })).site.integrations?.matomo?.host;

describe('Matomo’s settings', () => {
  it('keeps the address of a Matomo Cloud or a self-hosted Matomo, with its path, however it was pasted', () => {
    for (const [typed, host] of [
      ['https://example.matomo.cloud', 'https://example.matomo.cloud'],
      ['Example.Matomo.Cloud/', 'https://example.matomo.cloud'],
      ['https://example.innocraft.cloud/', 'https://example.innocraft.cloud'],
      ['https://Stats.Example.com/matomo/', 'https://stats.example.com/matomo'],
      ['stats.example.com:8443/Matomo', 'https://stats.example.com:8443/Matomo'],
      ['https://stats.example.com:443/analytics/matomo/', 'https://stats.example.com/analytics/matomo'],
      // The tracker's own files, pasted from its tracking code or the address bar.
      ['https://stats.example.com/matomo/matomo.js', 'https://stats.example.com/matomo'],
      ['https://stats.example.com/matomo.php', 'https://stats.example.com'],
      ['https://stats.example.com/piwik/index.php', 'https://stats.example.com/piwik'],
      ['https://cdn.example.com/', 'https://cdn.example.com']
    ])
      expect(kept(typed), typed).toBe(host);
    const s = run(fresh(), matomo({ siteId: ' 42 ', host: 'https://example.matomo.cloud/', cookies: 'On' }));
    expect(s.site.integrations).toEqual({ matomo: { siteId: '42', host: 'https://example.matomo.cloud', cookies: 'on' } });
    // Without cookies unless chosen.
    expect(integrationSettings(run(fresh(), matomo({ siteId: '1', host: 'https://example.matomo.cloud' })).site, 'matomo')).toEqual({
      siteId: '1',
      host: 'https://example.matomo.cloud',
      cookies: 'off'
    });
    expect(validateState(s).filter((d) => d.code === 'INTEGRATION_INVALID')).toEqual([]);
  });

  it('refuses what it cannot use, saying why', () => {
    const s = fresh();
    for (const [settings, message] of [
      [{ siteId: 'abc', host: 'https://example.matomo.cloud' }, /^Matomo: A Matomo site ID is a number/],
      [{ siteId: '0', host: 'https://example.matomo.cloud' }, /is a number/],
      [{ siteId: '007', host: 'https://example.matomo.cloud' }, /is a number/],
      [{ siteId: '4294967296', host: 'https://example.matomo.cloud' }, /is a number/],
      // Longer than the longest ID: what the field keeps of one pasted is never another site's ID.
      [{ siteId: '1000000000000000', host: 'https://example.matomo.cloud' }, /is a number/],
      [{ siteId: '1' }, /^Matomo: Enter the address of your Matomo/],
      [{ host: 'https://example.matomo.cloud' }, /^Matomo: Enter the site ID/],
      [{ siteId: '1', host: 'http://stats.example.com/matomo' }, /^Matomo: Enter the https:\/\/ address of your Matomo/],
      [{ siteId: '1', host: 'https://stats.example.com/matomo?x=1' }, /Enter the https:\/\/ address/],
      [{ siteId: '1', host: 'https://stats.example.com/matomo#x' }, /Enter the https:\/\/ address/],
      [{ siteId: '1', host: 'https://me:secret@stats.example.com/' }, /Enter the https:\/\/ address/],
      [{ siteId: '1', host: 'https://stats.example.com//matomo' }, /Enter the https:\/\/ address/],
      [{ siteId: '1', host: 'https://stats.example.com/a/../matomo' }, /Enter the https:\/\/ address/],
      [{ siteId: '1', host: 'https://stats.example.com/a/%2e%2e/matomo' }, /Enter the https:\/\/ address/],
      [{ siteId: '1', host: 'https://stats.example.com/a%2fb' }, /Enter the https:\/\/ address/],
      [{ siteId: '1', host: 'https://stats.example.com/a"b' }, /Enter the https:\/\/ address/],
      [{ siteId: '1', host: '/matomo' }, /Enter the https:\/\/ address/],
      [{ siteId: '1', host: 'https://localhost/matomo' }, /Enter the https:\/\/ address/],
      [{ siteId: '1', host: 'https://example.matomo.cloud/matomo' }, /^Matomo: A Matomo Cloud address is its name alone/],
      [{ siteId: '1', host: 'https://example.matomo.cloud:8443' }, /A Matomo Cloud address is its name alone/],
      [{ siteId: '1', host: 'https://cdn.matomo.cloud/example.matomo.cloud/matomo.js' }, /^Matomo: That is Matomo Cloud’s script server/],
      [{ siteId: '1', host: 'https://example.matomo.cloud', cookies: 'yes' }, /^Matomo: Choose Without cookies or With cookies\./]
    ] as const)
      expect(refusal(s, matomo(settings)), JSON.stringify(settings)).toMatch(message);
    // The assistant's schema offers the choice's values alone.
    expect(
      validateOperation({
        type: 'site.update',
        integrations: { matomo: { siteId: '1', host: 'https://example.matomo.cloud', cookies: 'on' } }
      }).ok
    ).toBe(true);
    expect(validateOperation({ type: 'site.update', integrations: { matomo: { cookies: 'off' } } }).ok).toBe(true);
    for (const cookies of ['yes', 'no', '', ' on'])
      expect(
        validateOperation({ type: 'site.update', integrations: { matomo: { siteId: '1', host: 'https://example.matomo.cloud', cookies } } })
          .ok,
        cookies
      ).toBe(false);
    expect(
      validateOperation({
        type: 'site.update',
        integrations: { matomo: { siteId: '1', host: 'https://example.matomo.cloud', cookies: true } }
      }).ok
    ).toBe(false);
  });

  it('is edited a setting at a time, its cookies turned off, and removed', () => {
    const s = run(fresh(), matomo({ siteId: '1', host: 'https://example.matomo.cloud', cookies: 'on' }));
    const moved = run(s, matomo({ host: 'https://stats.example.com/matomo/' }));
    expect(moved.site.integrations?.matomo).toEqual({ siteId: '1', host: 'https://stats.example.com/matomo', cookies: 'on' });
    expect(run(moved, matomo({ cookies: 'off' })).site.integrations?.matomo).toEqual({
      siteId: '1',
      host: 'https://stats.example.com/matomo',
      cookies: 'off'
    });
    expect(run(moved, matomo(null)).site.integrations).toBeUndefined();
    // A hand edit's choice that is none of them leaves it out of the website until it is corrected.
    const hand = structuredClone(s);
    (hand.site.integrations as Record<string, Record<string, string>>).matomo.cookies = 'yes';
    expect(integrationSettings(hand.site, 'matomo')).toBeNull();
    expect(validateState(hand).find((d) => d.code === 'INTEGRATION_INVALID')?.message).toMatch(
      /Cookie use: Choose Without cookies or With cookies/
    );
    expect(integrationSettings(run(hand, matomo({ cookies: 'on' })).site, 'matomo')).toEqual({
      siteId: '1',
      host: 'https://example.matomo.cloud',
      cookies: 'on'
    });
  });

  it('tells the assistant its settings', () => {
    const s = run(fresh(), matomo({ siteId: '3', host: 'https://stats.example.com/matomo' }));
    expect(projectSummary(s, 1).site).toMatchObject({
      integrations: { matomo: { siteId: '3', host: 'https://stats.example.com/matomo' } }
    });
  });
});

describe('Matomo on the published website', () => {
  const head = (settings: Record<string, string>, ...ops: EditOperation[]) => integrationHead(run(fresh(), matomo(settings), ...ops).site);

  it('loads Matomo Cloud’s tracker from its CDN and reports to the instance, without cookies unless chosen', () => {
    const cloud = head({ siteId: '42', host: 'https://example.matomo.cloud' });
    expect(cloud).toContain(`\n\t_paq.push(['disableCookies']);`);
    expect(cloud).toContain(`_paq.push(['setTrackerUrl', "https://example.matomo.cloud/matomo.php"]);`);
    expect(cloud).toContain(`_paq.push(['setSiteId', "42"]);`);
    expect(cloud.endsWith('<script async src="https://cdn.matomo.cloud/example.matomo.cloud/matomo.js"></script>')).toBe(true);
    // The first page is counted by the tags, every page after it by the listener that comes first.
    expect(cloud.indexOf(PAGE_CHANGE_EVENT)).toBeLessThan(cloud.indexOf('setTrackerUrl'));
    expect(cloud.split('this.trackPageView();')).toHaveLength(3);
    expect(head({ siteId: '42', host: 'https://example.matomo.cloud', cookies: 'on' })).not.toContain(`\n\t_paq.push(['disableCookies']);`);
    // Matomo Cloud's earlier name has no CDN of its own here: its instance serves its tracker.
    expect(head({ siteId: '1', host: 'https://example.innocraft.cloud' })).toContain(
      '<script async src="https://example.innocraft.cloud/matomo.js"></script>'
    );
  });

  it('loads a self-hosted Matomo’s tracker from under its path', () => {
    const own = head({ siteId: '5', host: 'https://stats.example.com/matomo' });
    expect(own).toContain(`_paq.push(['setTrackerUrl', "https://stats.example.com/matomo/matomo.php"]);`);
    expect(own).toContain('<script async src="https://stats.example.com/matomo/matomo.js"></script>');
    // A server of its own under matomo.cloud's name, but not a Matomo Cloud instance, serves its own tracker.
    const named = head({ siteId: '5', host: 'https://stats.eu.matomo.cloud:8443/matomo' });
    expect(named).toContain('<script async src="https://stats.eu.matomo.cloud:8443/matomo/matomo.js"></script>');
    expect(named).toContain(`_paq.push(['setTrackerUrl', "https://stats.eu.matomo.cloud:8443/matomo/matomo.php"]);`);
  });

  it('hands each page change on from the published layout alone', () => {
    const s = run(fresh(), matomo({ siteId: '5', host: 'https://stats.example.com/matomo' }));
    expect(tellsPageChanges(s.site)).toBe(true);
    const files = generateProject(s);
    expect(files.get('src/lib/siteorigin/runtime/page-changes.js')).toBeDefined();
    expect(files.get('src/routes/+layout.svelte')).toContain('tellPageChanges();');
    expect(generateProject(s, { instrument: true }).get('src/routes/+layout.svelte')).not.toContain('tellPageChanges');
  });

  it('expires on withdrawal its own site’s cookies alone, whether or not it sets them now', () => {
    const asking = { type: 'site.update', privacyConsent: true } as EditOperation;
    const cookieless = run(fresh(), matomo({ siteId: '5', host: 'https://example.matomo.cloud' }), asking);
    const withCookies = run(cookieless, matomo({ cookies: 'on' }));
    // Set before, while the author had chosen them, they still go.
    expect(integrationCookies(cookieless.site)).toBe(integrationCookies(withCookies.site));
    expect(setsCookies(integration('matomo'), integrationSettings(cookieless.site, 'matomo')!)).toBe(false);
    expect(setsCookies(integration('matomo'), integrationSettings(withCookies.site, 'matomo')!)).toBe(true);
    const names = new RegExp(`^(?:${integrationCookies(withCookies.site)})$`);
    expect(
      [
        '_pk_id.5.1fff',
        '_pk_ses.5.1fff',
        '_pk_ref.5.ab09',
        '_pk_cvar.5.1fff',
        '_pk_hsr.5.1fff',
        '_pk_testcookie',
        '_pk_testcookie.5.1fff'
      ].filter((n) => !names.test(n))
    ).toEqual([]);
    // Another Matomo site's on the same host, and the cookies of Matomo's own consent API, are not this site's.
    expect(
      [
        '_pk_id.12.1fff',
        '_pk_ses.55.1fff',
        '_pk_id',
        '_pk_idx.5.1fff',
        '_pk_id.5.1fff.x',
        'mtm_consent',
        'mtm_consent_removed',
        '_ga',
        'session',
        'x_pk_id.5.1fff'
      ].filter((n) => names.test(n))
    ).toEqual([]);
    expect(publishedHead(withCookies)).toContain(
      `const TRACKED = new RegExp(${JSON.stringify(`^(?:${integrationCookies(withCookies.site)})$`)});`
    );
    // Its tags wait for the visitor's yes either way, and choosing cookies asks again.
    for (const s of [cookieless, withCookies]) expect(publishedHead(s).split('<template')[0]).not.toContain('_paq');
  });
});

describe('Matomo and Builder’s hidden windows', () => {
  beforeEach(forgetOwnIntegrations);
  afterEach(forgetOwnIntegrations);

  it('send nothing to its tracker or collector, and still load the rest of its host', () => {
    rememberOwnIntegrations(run(fresh(), matomo({ siteId: '5', host: 'https://stats.quiet-matomo.example/matomo' })).site);
    expect(quietRequest('https://stats.quiet-matomo.example/matomo/matomo.js', 'script')).toBe(true);
    expect(quietRequest('https://stats.quiet-matomo.example/matomo/matomo.php?idsite=5&rec=1', 'ping')).toBe(true);
    expect(quietRequest('https://stats.quiet-matomo.example/matomo/matomo.php?idsite=5&rec=1', 'xhr')).toBe(true);
    for (const url of [
      'https://stats.quiet-matomo.example/matomo/',
      'https://stats.quiet-matomo.example/matomo.js',
      'https://stats.quiet-matomo.example/matomo/matomo.js.map',
      'https://stats.quiet-matomo.example/matomo/matomo.php.bak',
      'https://stats.quiet-matomo.example/logo.png'
    ])
      expect(quietRequest(url, 'image'), url).toBe(false);
  });

  it('send nothing to a Matomo Cloud instance’s tracker or collector, and nothing else of Matomo Cloud is left out', () => {
    expect(quietRequest('https://cdn.matomo.cloud/quiet.matomo.cloud/matomo.js', 'script')).toBe(false);
    rememberOwnIntegrations(run(fresh(), matomo({ siteId: '5', host: 'https://quiet.matomo.cloud' })).site);
    expect(quietRequest('https://cdn.matomo.cloud/quiet.matomo.cloud/matomo.js', 'script')).toBe(true);
    expect(quietRequest('https://quiet.matomo.cloud/matomo.php?idsite=5', 'xhr')).toBe(true);
    expect(quietRequest('https://cdn.matomo.cloud/other.matomo.cloud/matomo.js', 'script')).toBe(false);
    expect(quietRequest('https://quiet.matomo.cloud/index.php', 'mainFrame')).toBe(false);
    forgetOwnIntegrations();
    expect(quietRequest('https://quiet.matomo.cloud/matomo.php?idsite=5', 'xhr')).toBe(false);
  });
});

describe('the assistant and Matomo’s address', () => {
  const s = () => run(fresh(), matomo({ siteId: '5', host: 'https://example.matomo.cloud' }));

  it('asks the author before it loads Matomo from a self-hosted address, as it does for head code', () => {
    const own = run(fresh(), matomo({ siteId: '5', host: 'https://stats.example.com/matomo' }));
    expect(headCodeChange(fresh(), own)?.after).toContain('<script async src="https://stats.example.com/matomo/matomo.js"></script>');
    expect(headCodeChange(s(), run(s(), matomo({ host: 'https://stats.example.com/matomo' })))?.after).toContain(
      'https://stats.example.com/matomo/matomo.php'
    );
    // A new path on the same server is a new address.
    expect(headCodeChange(own, run(own, matomo({ host: 'https://stats.example.com/other' })))).not.toBeNull();
    // Its cookies changed at an address already allowed are its code changing too.
    expect(headCodeChange(own, run(own, matomo({ cookies: 'on' })))).not.toBeNull();
    expect(headCodeChange(own, run(own, matomo(null)))).toBeNull();
  });

  it('needs no say for Matomo Cloud, its own service', () => {
    expect(headCodeChange(fresh(), s())).toBeNull();
    expect(headCodeChange(s(), run(s(), matomo({ host: 'https://other.matomo.cloud', cookies: 'on' })))).toBeNull();
    // A name that only looks like Matomo Cloud's is the author's own, and so is a server of their own under it.
    expect(headCodeChange(s(), run(s(), matomo({ host: 'https://example.matomo.cloud.example.net' })))).not.toBeNull();
    expect(headCodeChange(s(), run(s(), matomo({ host: 'https://stats.eu.matomo.cloud/matomo' })))?.after).toContain(
      'src="https://stats.eu.matomo.cloud/matomo/matomo.js"'
    );
  });
});
