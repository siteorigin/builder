/**
 * OpenPanel (#5761): what `site.update` keeps and refuses, the tags the published website gets, at once or once a visitor
 * accepts, the addresses of an OpenPanel of the author's own, and how a yes taken back silences it. What its real script
 * records on a built site is tests/e2e/published-analytics.ts; its link calls are link-count.test.ts.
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
  CONSENT_PURPOSE_ATTRS,
  consentDenials,
  forgetOwnIntegrations,
  integration,
  integrationHead,
  integrationProblem,
  integrationSettings,
  ownAddressTags,
  quietRequest,
  rememberOwnIntegrations,
  setsCookies
} from '@shared/integrations';
import { formEventsScript } from '@generator/form-events';

const SCRIPT = 'https://openpanel.dev/op1.js';
const ID = '3f2a9c1e-7b4d-4e8a-9c2f-1a5d6e8b0c47';
const LAYOUT = 'src/routes/+layout.svelte';

const fresh = () => createStarterState('blank', 'Riverside Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const openpanel = (settings: Record<string, unknown> | null): EditOperation =>
  ({ type: 'site.update', integrations: { openpanel: settings } }) as EditOperation;
const added = (settings: Record<string, unknown> = {}) => run(fresh(), openpanel({ clientId: ID, ...settings }));

/** Runs the tags' inline script against a page whose consent answer is `answer`, and returns the options `init` got. */
function init(head: string, answer: { value: string | null }) {
  const source = /<script>([\s\S]*?)<\/script>/.exec(head)![1];
  const window: { op?: ((...args: unknown[]) => void) & { q?: unknown[][] } } = {};
  const document = {
    documentElement: { getAttribute: (name: string) => (name === CONSENT_PURPOSE_ATTRS.analytics ? answer.value : null) }
  };
  // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
  new Function('window', 'document', source)(window, document);
  const [first] = window.op!.q!;
  expect(first[0]).toBe('init');
  return { options: first[1] as Record<string, unknown> & { filter(): boolean }, op: window.op! };
}

describe('OpenPanel', () => {
  it('is added by its client ID, without cookies, and refuses what cannot be used', () => {
    const s = added({ clientId: `  ${ID} `, apiUrl: 'https://api.openpanel.dev/' });
    expect(s.site.integrations).toEqual({ openpanel: { clientId: ID } });
    const i = integration('openpanel');
    expect([i.name, i.category, setsCookies(i, { clientId: ID })]).toEqual(['OpenPanel', 'cookieless', false]);
    expect(added({ apiUrl: 'openpanel.example.com/api/' }).site.integrations).toEqual({
      openpanel: { clientId: ID, apiUrl: 'https://openpanel.example.com/api' }
    });
    for (const settings of [
      { clientId: 'sec_0123456789abcdef' },
      { clientId: 'x"};alert(1)' },
      { clientId: ID, apiUrl: 'http://openpanel.example.com/api' },
      { clientId: ID, apiUrl: 'https://openpanel.example.com/api?a=1' },
      { clientId: ID, apiUrl: 'https://user@openpanel.example.com/api' },
      { clientId: ID, apiUrl: '/api' },
      { clientId: ID, apiUrl: '//openpanel.example.com/api' },
      { clientId: ID, apiUrl: 'https://openpanel.example.com/a/%2e%2e/api' },
      { clientId: ID, script: 'http://openpanel.example.com/op1.js' }
    ])
      expect(() => run(fresh(), openpanel(settings)), JSON.stringify(settings)).toThrow();
    expect(validateOperation(openpanel({ clientId: ID, sessionReplay: 'on' })).ok).toBe(false);
    s.site.integrations = { openpanel: {} } as never;
    expect(integrationProblem(s.site, 'openpanel')).toContain('Client ID');
    expect(run(added(), openpanel(null)).site.integrations).toBeUndefined();
  });

  it('counts screen views alone, with no click recording, replay or device ID', () => {
    const head = integrationHead(added().site);
    expect(head).toContain(`<script async src="${SCRIPT}"></script>`);
    for (const off of ['trackOutgoingLinks', 'trackAttributes', 'sessionReplay', 'deviceId', 'apiUrl']) expect(head).not.toContain(off);
    const { options } = init(head, { value: null });
    expect(options).toEqual({ clientId: ID, trackScreenViews: true, filter: expect.any(Function) });
    expect(options.filter()).toBe(true);
  });

  it('is on the published website alone, waits for a visitor’s yes, and drops everything once that is taken back', () => {
    const s = added();
    expect(publishedHead(s)).toContain(SCRIPT);
    expect(generateProject(s).get(LAYOUT)).toContain(SCRIPT);
    expect(generateProject(s, { instrument: true }).get(LAYOUT)).not.toContain('openpanel');

    const asking = run(s, { type: 'site.update', privacyConsent: true } as EditOperation);
    const parts = publishedHeadParts(asking.site);
    expect(parts.waits.analytics).toContain(SCRIPT);
    expect([parts.now, parts.waits.marketing].join('')).not.toContain('openpanel');

    const answer: { value: string | null } = { value: 'accept' };
    const { options } = init(integrationHead(asking.site), answer);
    expect(options.filter()).toBe(true);
    for (const value of ['reject', null]) {
      answer.value = value;
      expect(options.filter()).toBe(false);
    }
  });

  it('sends no report it had yet to retry once a yes is taken back', async () => {
    const s = run(added(), { type: 'site.update', privacyConsent: true } as EditOperation);
    const api = { post: async () => 'sent' };
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    const withdraw = new Function('window', consentDenials(s.site, 'analytics').join('\n')) as (w: unknown) => void;
    expect(() => withdraw({})).not.toThrow();
    withdraw({ openpanel: { api } });
    expect(await api.post()).toBeNull();
  });

  it('records a link named as one of OpenPanel’s own events apart from them', () => {
    const { op } = init(integrationHead(added().site), { value: null });
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    new Function('window', `(${integration('openpanel').event!({ clientId: ID })})('screen_view', 'https://away.test/');`)({ op });
    expect(op.q!.at(-1)).toEqual(['track', 'link screen_view', { url: 'https://away.test/' }]);
  });

  it('records forms only once its script has run, and clicks through its queue', () => {
    const s = added();
    const { op } = init(integrationHead(s.site), { value: null });
    const i = integration('openpanel');
    const event = i.formEvent!({ clientId: ID })!;
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    const ready = new Function('window', `return ${event.ready};`) as (w: unknown) => unknown;
    expect(ready({ op })).toBeUndefined();
    // An element with the ID "openpanel" is not the SDK.
    expect(ready({ op, openpanel: {} })).toBeUndefined();
    expect(ready({ op, openpanel: { track: () => {} } })).toBe(op);
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    new Function('window', `(${event.send})('contact'); (${i.event!({ clientId: ID })})('Book', 'https://away.test/');`)({ op });
    expect(op.q!.slice(1)).toEqual([
      ['track', 'Form submitted', { form: 'contact' }],
      ['track', 'Book', { url: 'https://away.test/' }]
    ]);
    expect(formEventsScript(s.site)).toContain('window.openpanel?.track && window.op');
  });

  it('is never loaded or reported to by SiteOrigin Studio’s hidden windows, at its own addresses or the author’s', () => {
    for (const url of [SCRIPT, 'https://api.openpanel.dev/track']) expect(quietRequest(url, 'fetch'), url).toBe(true);
    expect(ownAddressTags(added().site)).toEqual([]);

    const own = added({ apiUrl: 'https://stats.example.com/api', script: '/stats/op1.js' });
    expect(ownAddressTags(own.site)).toEqual([integration('openpanel').tags!(integrationSettings(own.site, 'openpanel')!)]);
    rememberOwnIntegrations({ ...own.site, baseUrl: 'https://riverside.test' });
    try {
      expect(quietRequest('https://stats.example.com/api/track', 'fetch')).toBe(true);
      expect(quietRequest('http://127.0.0.1:4000/stats/op1.js', 'script')).toBe(true);
      expect(quietRequest('https://riverside.test/stats/op1.js', 'script')).toBe(true);
      expect(quietRequest('https://stats.example.com/blog', 'document')).toBe(false);
    } finally {
      forgetOwnIntegrations();
    }
  });
});
