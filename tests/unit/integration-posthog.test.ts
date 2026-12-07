/**
 * PostHog in Site settings' Integrations (#3611): the project API key, its region or the author's own proxy, and the
 * privacy choices (cookies, session recordings, autocapture), what `site.update` keeps and refuses, the snippet the
 * published website gets, what it tells the author and the handover, and what Builder's hidden windows leave out.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject, publishedHead } from '@generator/index';
import { publishedHeadParts } from '@generator/privacy-consent';
import {
  consentDenials,
  FORM_EVENT_NAME,
  forgetOwnIntegrations,
  integration,
  integrationCookies,
  integrationHead,
  integrationProblem,
  integrationSettings,
  quietRequest,
  rememberOwnIntegrations,
  setsCookies
} from '@shared/integrations';
import { formEventsScript } from '@generator/form-events';
import { headCodeChange } from '@engine/head-code-review';
import { projectSummary } from '../../src/agent/context';
import { projectHandover } from '../../src/main/handover';

const fresh = () => createStarterState('blank', 'Riverside Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const posthog = (patch: Record<string, unknown> | null): EditOperation =>
  ({ type: 'site.update', integrations: { posthog: patch } }) as EditOperation;
const refusal = (s: ProjectState, op: EditOperation) => {
  try {
    applyOperations(s, [op]);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('The operation was not refused.');
};

const KEY = 'phc_AbCdEf0123456789xYz_-AbCdEf0123456789xYz';
/** The options the published website's snippet starts PostHog with, and the key it gives. */
function init(s: ProjectState): { key: string; options: Record<string, unknown> } {
  const head = integrationHead(s.site);
  const m = /\nposthog\.init\(("[^"]+"), (\{.*\})\);<\/script>$/.exec(head);
  if (!m) throw new Error(`No posthog.init in ${head}`);
  return { key: JSON.parse(m[1]), options: JSON.parse(m[2]) };
}

describe('PostHog', () => {
  it('starts on PostHog Cloud US, keeping nothing in the browser and recording nothing until the author chooses', () => {
    const s = run(fresh(), posthog({ apiKey: ` ${KEY} ` }));
    expect(s.site.integrations).toEqual({ posthog: { apiKey: KEY } });
    // The choices it was never given read as their defaults, as the AI is told them.
    expect(integrationSettings(s.site, 'posthog')).toEqual({
      apiKey: KEY,
      region: 'us',
      storage: 'memory',
      recordings: 'off',
      autocapture: 'off'
    });
    expect(projectSummary(s, 1).site).toMatchObject({
      integrations: { posthog: { apiKey: KEY, region: 'us', storage: 'memory', recordings: 'off', autocapture: 'off' } }
    });
    const head = integrationHead(s.site);
    // PostHog's own snippet, loading its code from the region's asset host.
    expect(head.startsWith('<script>!function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,')).toBe(true);
    expect(head).toContain('p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js"');
    expect(init(s)).toEqual({
      key: KEY,
      options: {
        api_host: 'https://us.i.posthog.com',
        capture_pageview: 'history_change',
        person_profiles: 'identified_only',
        persistence: 'memory',
        disable_session_recording: true,
        autocapture: false,
        capture_dead_clicks: false,
        capture_heatmaps: false
      }
    });
    // Neither cookies nor recordings, and it says so.
    expect(setsCookies(integration('posthog'), integrationSettings(s.site, 'posthog')!)).toBe(false);
    expect(integration('posthog').status?.(integrationSettings(s.site, 'posthog')!)).toBe('Sets no cookies, and records no sessions.');
  });

  it('sends to the EU region, or through the author’s own proxy, and leaves the rest to the project when chosen', () => {
    let s = run(fresh(), posthog({ apiKey: KEY, region: 'eu', storage: 'cookies', recordings: 'on', autocapture: 'on' }));
    expect(init(s).options).toEqual({
      api_host: 'https://eu.i.posthog.com',
      capture_pageview: 'history_change',
      person_profiles: 'identified_only',
      persistence: 'localStorage+cookie'
    });
    expect(setsCookies(integration('posthog'), integrationSettings(s.site, 'posthog')!)).toBe(true);
    expect(integration('posthog').status?.(integrationSettings(s.site, 'posthog')!)).toBe(
      'Sets cookies, and records sessions where your PostHog project allows.'
    );
    // A proxy, pasted without its scheme and with a trailing slash, at a path on the site's own host: PostHog's own
    // links still go to the project's region.
    s = run(s, posthog({ host: 'WWW.Example.com/ingest/' }));
    expect(s.site.integrations?.posthog?.host).toBe('https://www.example.com/ingest');
    expect(init(s).options).toMatchObject({ api_host: 'https://www.example.com/ingest', ui_host: 'https://eu.posthog.com' });
    expect(run(s, posthog({ host: 'https://ph.example.com/' })).site.integrations?.posthog?.host).toBe('https://ph.example.com');
    // A proxy named for PostHog is still the author's own.
    expect(run(s, posthog({ host: 'https://posthog.company.example' })).site.integrations?.posthog?.host).toBe(
      'https://posthog.company.example'
    );
    // Cleared, it sends to PostHog Cloud again.
    const cloud = init(run(s, posthog({ host: '' }))).options;
    expect(cloud.api_host).toBe('https://eu.i.posthog.com');
    expect(cloud).not.toHaveProperty('ui_host');
    // Each choice on its own: recordings without autocapture, and autocapture without recordings.
    expect(init(run(fresh(), posthog({ apiKey: KEY, recordings: 'on' }))).options).toMatchObject({
      autocapture: false,
      capture_dead_clicks: false,
      capture_heatmaps: false
    });
    expect(init(run(fresh(), posthog({ apiKey: KEY, recordings: 'on' }))).options).not.toHaveProperty('disable_session_recording');
    expect(init(run(fresh(), posthog({ apiKey: KEY, autocapture: 'on' }))).options).toMatchObject({ disable_session_recording: true });
    expect(init(run(fresh(), posthog({ apiKey: KEY, autocapture: 'on' }))).options).not.toHaveProperty('autocapture');
  });

  it('changes only the setting given, and is removed alone', () => {
    let s = run(fresh(), posthog({ apiKey: KEY, region: 'eu', host: 'https://ph.example.com', storage: 'cookies' }));
    s = run(s, posthog({ recordings: 'on' }));
    expect(s.site.integrations?.posthog).toEqual({
      apiKey: KEY,
      region: 'eu',
      host: 'https://ph.example.com',
      storage: 'cookies',
      recordings: 'on'
    });
    s = run(s, { type: 'site.update', integrations: { fathom: { siteId: 'ABCDEFGH' } } } as EditOperation, posthog(null));
    expect(s.site.integrations).toEqual({ fathom: { siteId: 'ABCDEFGH' } });
  });

  it('refuses a key, proxy or choice PostHog cannot use, saying which and why', () => {
    const s = fresh();
    for (const [patch, message] of [
      [{ apiKey: 'phx_AbCdEf0123456789' }, /^PostHog: That is a personal API key/],
      [{ apiKey: 'AbCdEf0123456789' }, /^PostHog: A PostHog project API key starts phc_/],
      [{ apiKey: 'phc_<script>' }, /starts phc_/],
      [{ region: 'eu' }, /^PostHog: Enter the project API key/],
      [{ apiKey: KEY, host: 'http://ph.example.com' }, /^PostHog: Enter the https:\/\/ address your PostHog proxy answers at/],
      [{ apiKey: KEY, host: 'https://ph.example.com/?x=1' }, /answers at/],
      [{ apiKey: KEY, host: 'https://user:pw@ph.example.com' }, /answers at/],
      [{ apiKey: KEY, host: 'https://ph.example.com/a b' }, /answers at/],
      [{ apiKey: KEY, host: 'https://ph.example.com/%22' }, /answers at/],
      [{ apiKey: KEY, host: 'eu.i.posthog.com' }, /^PostHog: That is PostHog Cloud’s own address: choose its region/],
      // PostHog's snippet would rewrite the address to load its code from elsewhere, and its code would take it for the Cloud.
      [{ apiKey: KEY, host: 'https://us.i.posthog.com.example.org/ingest' }, /PostHog Cloud’s own address/],
      [{ apiKey: KEY, host: 'https://app.posthog.com' }, /PostHog Cloud’s own address/],
      [{ apiKey: KEY, host: 'https://eu.posthog.com' }, /PostHog Cloud’s own address/],
      [{ apiKey: KEY, host: 'https://ph.i.posthog.com-proxy.example' }, /PostHog Cloud’s own address/],
      [{ apiKey: KEY, host: 'https://ph.example.com/x.i.posthog.com' }, /PostHog Cloud’s own address/],
      [{ apiKey: KEY, host: 'https://us.posthog.com.example.org/ingest' }, /PostHog Cloud’s own address/],
      [{ apiKey: KEY, host: 'https://ph.example.com#x' }, /answers at/],
      [{ apiKey: KEY, host: 'https://' }, /answers at/]
    ] as const)
      expect(refusal(s, posthog(patch)), JSON.stringify(patch)).toMatch(message);
    // The choices are the schema's: the AI is offered nothing else.
    expect(validateOperation(posthog({ apiKey: KEY, region: 'eu', storage: 'cookies', recordings: 'on', autocapture: 'off' })).ok).toBe(
      true
    );
    for (const bad of [{ region: 'ap' }, { storage: 'disk' }, { recordings: true }, { autocapture: '' }, { apiKey: KEY, flags: 'on' }])
      expect(validateOperation(posthog(bad)).ok, JSON.stringify(bad)).toBe(false);
  });

  it('builds the website without it while a hand edit leaves a choice it does not have, and lets Site settings correct it', () => {
    let s = fresh();
    s.site.integrations = { posthog: { apiKey: KEY, storage: 'disk' } } as never;
    expect(integrationSettings(s.site, 'posthog')).toBeNull();
    expect(integrationProblem(s.site, 'posthog')).toBe('Storage: Choose Memory only or Cookies.');
    expect(
      validateState(s)
        .filter((d) => d.code === 'INTEGRATION_INVALID')
        .map((d) => d.site)
    ).toEqual(['integrations.posthog']);
    expect(integrationHead(s.site)).toBe('');
    s = run(s, posthog({ storage: 'memory' }));
    expect(init(s).options).toMatchObject({ persistence: 'memory' });
  });

  it('waits for consent while the site asks for it, whatever it stores, and says in the handover whether it sets cookies', () => {
    for (const storage of ['memory', 'cookies']) {
      const s = run(fresh(), posthog({ apiKey: KEY, storage }), { type: 'site.update', privacyConsent: true });
      const { now, waits } = publishedHeadParts(s.site);
      expect(now, storage).not.toContain('posthog');
      expect(waits, storage).toContain(`posthog.init(${JSON.stringify(KEY)}`);
    }
    // Not asked, it loads with the page.
    expect(publishedHeadParts(run(fresh(), posthog({ apiKey: KEY })).site).now).toContain('posthog.init(');
    const handover = (storage: string) =>
      projectHandover(run(fresh(), posthog({ apiKey: KEY, storage }), { type: 'site.update', privacyConsent: true }), []);
    expect(handover('cookies')).toContain(
      '- PostHog: the service’s own account holds the data; it sets cookies, and loads only after a visitor agrees\n'
    );
    expect(handover('memory')).toContain(
      '- PostHog: the service’s own account holds the data; it sets no cookies, and loads only after a visitor agrees\n'
    );
    // The key is the site's own business: the handover never repeats it.
    expect(handover('cookies')).not.toContain(KEY);
  });

  it('is in the published website alone, never the editor’s preview, and a withdrawal opts it out and forgets its own visitor ID', () => {
    const s = run(fresh(), posthog({ apiKey: KEY }), { type: 'site.update', privacyConsent: true });
    const layout = 'src/routes/+layout.svelte';
    expect(generateProject(s).get(layout)).toContain('posthog.init(');
    const dev = generateProject(s, { instrument: true }).get(layout)!;
    expect(dev).not.toContain('posthog');
    // Its cookies are what a withdrawal expires: ph_<project API key>_posthog, whatever the key, and nothing else.
    const cookies = new RegExp(`^(?:${integrationCookies(s.site)})$`);
    expect(cookies.test(`ph_${KEY}_posthog`)).toBe(true);
    for (const name of [`__ph_opt_in_out_${KEY}`, `ph_${KEY}_window_id`, 'ph_posthog', 'session'])
      expect(cookies.test(name), name).toBe(false);
    // Asked for consent, the yes clears its opt-out right after its tags, before its code loads; a withdrawal opts it
    // out and forgets what it kept under its own key.
    expect(integrationHead(s.site)).toMatch(
      /posthog\.init\([^\n]*\);<\/script>\n<script>try \{ localStorage\.removeItem\("__ph_opt_in_out_phc_[^"]+"\); \} catch \{\}<\/script>$/
    );
    const [denial] = consentDenials(s.site);
    expect(denial).toContain('ph.opt_out_capturing()');
    expect(denial).toContain(`key.startsWith(${JSON.stringify(`ph_${KEY}_`)})`);
    expect(publishedHead(s)).toContain('ph.opt_out_capturing()');
    // Not asked, it is PostHog's snippet alone.
    expect(integrationHead(run(fresh(), posthog({ apiKey: KEY })).site)).not.toContain('__ph_opt_in_out_');
  });

  it('counts the forms the website sends, as a PostHog event with the form’s name', () => {
    const s = run(fresh(), posthog({ apiKey: KEY }));
    const events = formEventsScript(s.site);
    expect(events).toContain(
      '[() => window.posthog?.capture, (form) => { window.posthog.capture(' + JSON.stringify(FORM_EVENT_NAME) + ', { form }); }]'
    );
    // It follows page changes itself: the website's layout tells it nothing.
    expect(integration('posthog').pageChanges).toBeUndefined();
  });

  it('asks the author before the AI sends it through a proxy of its own choosing, and not for a region', () => {
    const s = run(fresh(), posthog({ apiKey: KEY }));
    const proxied = run(s, posthog({ host: 'https://ph.example.net' }));
    expect(headCodeChange(s, proxied)?.after).toContain('"api_host":"https://ph.example.net"');
    expect(headCodeChange(s, run(s, posthog({ region: 'eu' })))).toBeNull();
    expect(headCodeChange(proxied, run(proxied, posthog({ host: 'https://ph.example.org' })))?.after).toContain(
      '"api_host":"https://ph.example.org"'
    );
  });
});

describe('PostHog in Builder’s hidden windows', () => {
  it('sends nothing to PostHog Cloud in either region', () => {
    for (const url of [
      'https://us-assets.i.posthog.com/static/array.js',
      'https://us.i.posthog.com/i/v0/e/?ip=0',
      'https://eu-assets.i.posthog.com/array/phc_x/config.js',
      'https://eu.i.posthog.com/flags/?v=2'
    ])
      expect(quietRequest(url, 'xhr'), url).toBe(true);
  });

  it('sends nothing through a proxy of a site built in this run, nor loads PostHog’s code from any proxy', () => {
    const s = run(fresh(), posthog({ apiKey: KEY, host: 'https://www.posthog-quiet.example/ingest' }));
    expect(quietRequest('https://www.posthog-quiet.example/ingest/i/v0/e/', 'xhr')).toBe(false);
    rememberOwnIntegrations(s.site);
    for (const path of [
      '/static/array.js',
      `/array/${KEY}/config.js`,
      `/array/${KEY}/config`,
      '/i/v0/e/',
      '/e/',
      '/flags/',
      '/decide/',
      '/s/'
    ])
      expect(quietRequest(`https://www.posthog-quiet.example/ingest${path}?v=1`, 'fetch'), path).toBe(true);
    // The rest of the host still loads.
    expect(quietRequest('https://www.posthog-quiet.example/logo.png', 'image')).toBe(false);
    expect(quietRequest('https://www.posthog-quiet.example/ingest/static/logo.png', 'image')).toBe(false);
    forgetOwnIntegrations();
    expect(quietRequest('https://www.posthog-quiet.example/ingest/i/v0/e/', 'xhr')).toBe(false);
    // PostHog's code at a proxy no build of this run knows (a site published before, opened by its address) is left
    // out all the same, so its snippet never starts; a page at that path is not a script, and loads.
    expect(quietRequest('https://elsewhere.example/a/b/static/array.js', 'script')).toBe(true);
    expect(quietRequest('https://elsewhere.example/static/array.js', 'mainFrame')).toBe(false);
  });
});
