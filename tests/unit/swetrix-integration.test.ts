/**
 * Swetrix (#5760): what `site.update` keeps and refuses, the tags the published website gets for its cloud and for the
 * author's own server, what SiteOrigin Studio's hidden windows leave out, and the queue its page views and events go
 * through, run here against a stand-in for its script. What the real script reports from a built site is
 * tests/e2e/published-analytics.ts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, publishedHead } from '@generator/index';
import { publishedHeadParts } from '@generator/privacy-consent';
import {
  consentDenials,
  forgetOwnIntegrations,
  integration,
  integrationHead,
  integrationProblem,
  ownAddressTags,
  quietRequest,
  rememberOwnIntegrations,
  setsCookies
} from '@shared/integrations';

const ID = 'WvZCYTrOPzSK';
const SCRIPT = 'https://swetrix.org/swetrix.js';
const CLOUD = 'https://api.swetrix.com/log';
const OWN_SCRIPT = 'https://stats.riverside.test/assets/swetrix.js';
const OWN_LOG = 'https://stats.riverside.test/backend/v1/log';
const LAYOUT = 'src/routes/+layout.svelte';
const load = (script = SCRIPT, collector = CLOUD) => `window.soSwetrix?.load("${script}", "${ID}", "${collector}");`;

const fresh = () => createStarterState('blank', 'Riverside Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const swetrix = (settings: Record<string, unknown> | null): EditOperation =>
  ({ type: 'site.update', integrations: { swetrix: settings } }) as EditOperation;

afterEach(() => forgetOwnIntegrations());

describe('Swetrix', () => {
  it('is added with a project ID, without cookies', () => {
    const s = run(fresh(), swetrix({ projectId: ` ${ID} ` }));
    expect(s.site.integrations).toEqual({ swetrix: { projectId: ID } });
    const i = integration('swetrix');
    expect([i.name, i.category, setsCookies(i, { projectId: ID })]).toEqual(['Swetrix', 'cookieless', false]);
    expect(run(s, swetrix(null)).site.integrations).toBeUndefined();
    for (const projectId of ['short', 'WvZCYTrOPzSK1', 'WvZC--rOPzSK', 'WvZCYTrOPz"K'])
      expect(() => run(fresh(), swetrix({ projectId })), projectId).toThrow();
    expect(validateOperation(swetrix({ projectId: ID, apiURL: OWN_LOG })).ok).toBe(false);
    s.site.integrations = { swetrix: { projectId: 'nope' } };
    expect(integrationProblem(s.site, 'swetrix')).toContain('Project ID');
    expect(integrationHead(s.site)).toBe('');
  });

  it('takes a self-hosted script and log endpoint over https or on the site’s own domain, and nothing else', () => {
    const own = run(fresh(), swetrix({ projectId: ID, script: OWN_SCRIPT, collector: `${OWN_LOG}/` }));
    expect(own.site.integrations).toEqual({ swetrix: { projectId: ID, script: OWN_SCRIPT, collector: OWN_LOG } });
    expect(integrationHead(own.site)).toContain(load(OWN_SCRIPT, OWN_LOG));
    const proxied = run(fresh(), swetrix({ projectId: ID, script: '/stats/swetrix.js', collector: '/stats/log' }));
    expect(integrationHead(proxied.site)).toContain(load('/stats/swetrix.js', '/stats/log'));
    for (const key of ['script', 'collector'])
      for (const value of ['http://stats.riverside.test/log', 'https://stats.riverside.test', `${OWN_LOG}?a=1`, 'javascript:alert(1)'])
        expect(() => run(fresh(), swetrix({ projectId: ID, [key]: value })), `${key} ${value}`).toThrow();
  });

  it('puts its tag on the published website alone, once a visitor accepts where the site asks', () => {
    const s = run(fresh(), swetrix({ projectId: ID }));
    expect(integrationHead(s.site)).toContain(load());
    expect(publishedHead(s)).toContain(load());
    expect(generateProject(s).get(LAYOUT)).toContain(SCRIPT);
    expect(generateProject(s, { instrument: true }).get(LAYOUT)).not.toContain('swetrix');
    const asking = run(s, { type: 'site.update', privacyConsent: true } as EditOperation);
    const parts = publishedHeadParts(asking.site);
    expect(parts.waits.analytics).toContain(SCRIPT);
    expect([parts.now, parts.waits.marketing].join('')).not.toContain('swetrix');
  });

  it('asks before the assistant changes where its code comes from or reports to', () => {
    expect(ownAddressTags(run(fresh(), swetrix({ projectId: ID })).site)).toEqual([]);
    for (const [settings, address] of [
      [{ script: OWN_SCRIPT }, OWN_SCRIPT],
      [{ collector: OWN_LOG }, OWN_LOG]
    ] as const) {
      const [tag, ...rest] = ownAddressTags(run(fresh(), swetrix({ projectId: ID, ...settings })).site);
      expect(tag).toContain(address);
      expect(rest).toEqual([]);
    }
  });

  it('is never loaded or reported to by SiteOrigin Studio’s hidden windows, self-hosted included', () => {
    for (const url of [SCRIPT, `${CLOUD}/`, `${CLOUD}/custom`, `${CLOUD}/hb`]) expect(quietRequest(url, 'fetch'), url).toBe(true);
    const requests = [OWN_SCRIPT, `${OWN_LOG}/`, `${OWN_LOG}/custom`, `${OWN_LOG}/hb`];
    for (const url of requests) expect(quietRequest(url, 'fetch'), url).toBe(false);
    rememberOwnIntegrations(run(fresh(), swetrix({ projectId: ID, script: OWN_SCRIPT, collector: OWN_LOG })).site);
    for (const url of requests) expect(quietRequest(url, 'fetch'), url).toBe(true);
  });
});

/** The website's tags run in a stand-in page, with a stand-in for Swetrix's script that keeps what it is told. */
function page({ counting = true, path = '/' } = {}) {
  const sent: unknown[][] = [];
  let options: Record<string, unknown> = {};
  let views_: { callback: () => unknown } | undefined;
  const location = { pathname: path };
  const scripts: Array<{ src: string; onload: () => void }> = [];
  const document = { createElement: () => ({}), head: { append: (s: (typeof scripts)[number]) => scripts.push(s) } };
  const window: Record<string, any> = {};
  const lib: { activePage?: string } = {};
  const sdk = {
    init: (id: string, given: Record<string, unknown>) => {
      options = given;
      sent.push(['init', id, given.apiURL]);
      return lib;
    },
    trackViews: async (views: { callback: () => unknown }) => {
      views_ = views;
      // As its own does: the callback hears the first view, and nothing at all where it counts nothing.
      if (counting) sent.push(['first', views.callback()]);
    },
    pageview: ({ payload }: { payload: unknown }) => sent.push(['view', payload]),
    // As its own files it: under the page the instance holds.
    track: async (event: unknown) => void sent.push(['event', event, lib.activePage])
  };
  const s = run(fresh(), swetrix({ projectId: ID }));
  const head = integrationHead(s.site);
  const [listener, tag] = [...head.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  let tell: (e: unknown) => void = () => {};
  const exec = (code: string) =>
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    new Function('window', 'document', 'location', 'addEventListener', code)(
      window,
      document,
      location,
      (_: string, heard: (e: unknown) => void) => (tell = heard)
    );
  exec(listener);
  exec(tag);
  return {
    sent,
    window,
    scripts,
    options: () => options,
    polled: () => views_!.callback(),
    go(to: string, title = to) {
      location.pathname = new URL(to, 'https://riverside.test').pathname;
      tell({ detail: { url: new URL(to, 'https://riverside.test').href, title } });
    },
    async arrive() {
      window.swetrix = sdk;
      scripts[0].onload();
      await Promise.resolve();
      await Promise.resolve();
    },
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    deny: () => new Function('window', consentDenials(s.site, 'analytics').join('\n'))(window)
  };
}

describe('Swetrix’s page views on the published website', () => {
  it('counts the opened page with its own view and each page after it once, in order, polled views dropped', async () => {
    const tab = page();
    expect(tab.scripts.map((s) => s.src)).toEqual([SCRIPT]);
    await tab.arrive();
    tab.go('/about/', 'About');
    tab.go('/about/?ref=x', 'About');
    tab.go('/about/#team', 'About');
    tab.go('/', 'Home');
    expect(tab.polled()).toBe(false);
    expect(tab.sent).toEqual([
      ['init', ID, CLOUD],
      ['first', true],
      ['view', { pg: '/about/', title: 'About' }],
      ['view', { pg: '/', title: 'Home' }]
    ]);
  });

  it('keeps the pages and clicks from before its script has run', async () => {
    const tab = page();
    tab.go('/about/', 'About');
    tab.window.soSwetrix.track({ ev: 'Book' });
    tab.go('/', 'Home');
    expect([tab.sent, tab.window.soSwetrix.report]).toEqual([[], undefined]);
    await tab.arrive();
    expect(tab.sent).toEqual([
      ['init', ID, CLOUD],
      // The callback's true: the tab is back on the page it opened.
      ['first', true],
      ['view', { pg: '/about/', title: 'About' }],
      // Under the page it was clicked on, not the one in view by the time it is sent.
      ['event', { ev: 'Book' }, '/about/'],
      ['view', { pg: '/', title: 'Home' }]
    ]);
  });

  it('files a click and a sent form under the page they happen on, ahead of its own look at the address', async () => {
    const tab = page();
    await tab.arrive();
    tab.go('/about/');
    tab.window.soSwetrix.track({ ev: 'Book' });
    tab.go('/');
    void tab.window.soSwetrix.report({ ev: 'Form' });
    expect(tab.sent.filter(([kind]) => kind === 'event')).toEqual([
      ['event', { ev: 'Book' }, '/about/'],
      ['event', { ev: 'Form' }, '/']
    ]);
  });

  it('files its first view under the page opened when the visitor has moved on before it ran', async () => {
    const tab = page();
    tab.go('/about/', 'About');
    await tab.arrive();
    expect(tab.sent.slice(1)).toEqual([
      ['first', { pg: '/', title: undefined }],
      ['view', { pg: '/about/', title: 'About' }]
    ]);
  });

  it('sends nothing where Swetrix itself counts nothing', async () => {
    const tab = page({ counting: false });
    tab.go('/about/');
    await tab.arrive();
    tab.go('/');
    tab.window.soSwetrix.track({ ev: 'Book' });
    expect(tab.sent).toEqual([['init', ID, CLOUD]]);
    expect(tab.window.soSwetrix.report).toBeUndefined();
  });

  it('reports nothing once a yes is taken back, loaded or still loading', async () => {
    const loading = page();
    loading.go('/about/');
    loading.deny();
    await loading.arrive();
    loading.go('/');
    expect(loading.sent).toEqual([]);

    const loaded = page();
    await loaded.arrive();
    loaded.deny();
    loaded.go('/about/');
    loaded.window.soSwetrix.track({ ev: 'Book' });
    void loaded.window.soSwetrix.report({ ev: 'Form' });
    expect(loaded.sent).toEqual([
      ['init', ID, CLOUD],
      ['first', true]
    ]);
    // Its heartbeat asks no one: what it reads at each send now goes nowhere.
    expect(loaded.options()).toEqual({ apiURL: 'data:,', disabled: true });
  });
});
