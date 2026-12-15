/**
 * Cabin Analytics (#5758): added with no setting. What `site.update` keeps and refuses, the script the published website
 * gets, at once or once a visitor accepts, and how a yes taken back silences it. What its real script records on a built
 * site is tests/e2e/published-analytics.ts; its event calls are link-count.test.ts and form-events-browser.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, publishedHead } from '@generator/index';
import { publishedHeadParts } from '@generator/privacy-consent';
import { shownField } from '@shared/held';
import {
  addedIntegrations,
  consentDenials,
  integration,
  integrationHead,
  integrationProblem,
  integrationSettings,
  quietRequest,
  setsCookies
} from '@shared/integrations';
import { projectSummary } from '../../src/agent/context';

const SCRIPT = 'https://scripts.withcabin.com/hello.js';
const TAG = `<script async defer src="${SCRIPT}"></script>`;
const LAYOUT = 'src/routes/+layout.svelte';

const fresh = () => createStarterState('blank', 'Riverside Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const cabin = (settings: Record<string, unknown> | null): EditOperation =>
  ({ type: 'site.update', integrations: { cabin: settings } }) as EditOperation;

describe('Cabin Analytics', () => {
  it('is added with no setting, without cookies, and takes none', () => {
    const s = run(fresh(), cabin({}));
    expect(s.site.integrations).toEqual({ cabin: {} });
    expect([addedIntegrations(s.site), integrationSettings(s.site, 'cabin')]).toEqual([['cabin'], {}]);
    expect(projectSummary(s, 1).site).toHaveProperty('integrations', { cabin: {} });
    const i = integration('cabin');
    expect([i.name, i.category, setsCookies(i, {}), i.fields, i.pageChanges]).toEqual([
      'Cabin Analytics',
      'cookieless',
      false,
      [],
      undefined
    ]);
    expect(run(s, cabin(null)).site.integrations).toBeUndefined();
    expect(validateOperation(cabin({ domain: 'riverside.test' })).ok).toBe(false);
    s.site.integrations = { cabin: { domain: 'riverside.test' } } as never;
    expect(integrationProblem(s.site, 'cabin')).toBe('It has no settings, so “domain” cannot be used: remove it and add it again.');
    expect(integrationHead(s.site)).toBe('');
  });

  it('puts its script on the published website alone, once a visitor accepts where the site asks', () => {
    const s = run(fresh(), cabin({}));
    expect(integrationHead(s.site)).toBe(TAG);
    expect(publishedHead(s)).toContain(TAG);
    expect(generateProject(s).get(LAYOUT)).toContain(SCRIPT);
    expect(generateProject(s, { instrument: true }).get(LAYOUT)).not.toContain('withcabin');

    const asking = run(s, { type: 'site.update', privacyConsent: true } as EditOperation);
    const parts = publishedHeadParts(asking.site);
    // Held in what waits for Analytics, never a tag the page runs by itself.
    expect(parts.waits.analytics).toContain(SCRIPT);
    expect([parts.now, parts.waits.marketing].join('')).not.toContain('withcabin');
  });

  it('is never loaded or reported to by SiteOrigin Studio’s hidden windows', () => {
    for (const url of [SCRIPT, 'https://ping.withcabin.com/cache?riverside.test', 'https://ping.withcabin.com/hello?r=&w=1280'])
      for (const type of ['script', 'xhr']) expect(quietRequest(url, type), url).toBe(true);
    expect(quietRequest('https://ping.withcabin.com/duration', 'other')).toBe(true);
  });

  it('reports nothing more once a yes is taken back, though its script stays running', () => {
    const s = run(fresh(), cabin({}), { type: 'site.update', privacyConsent: true } as EditOperation);
    const sent: string[] = [];
    const script = () => ({ event: async (name: string) => void sent.push(name), blockMe: () => {} });
    const denied = consentDenials(s.site, 'analytics').join('\n');
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    const withdraw = new Function('window', denied) as (w: unknown) => void;
    // Its script loaded or still loading, with or without a switch the page's own code set.
    for (const window of [{ cabin: script() }, { disableCabin: true }, { disableCabin: false }] as Array<Record<string, unknown>>) {
      withdraw(window);
      // As its script does, on loading and on each page: it sets window.cabin, and reads the switch then deletes it.
      Reflect.set(window, 'cabin', script());
      for (let page = 0; page < 2; page++) {
        Reflect.deleteProperty(window, 'disableCabin');
        expect(window.disableCabin).toBe(true);
      }
      expect(() => withdraw(window)).not.toThrow();
      void (window.cabin as ReturnType<typeof script>).event('Book');
    }
    expect(sent).toEqual([]);
  });

  it('shows a held removal or addition without a setting to name', () => {
    for (const settings of [null, {}]) expect(() => shownField(cabin(settings), { integrations: { cabin: {} } })).not.toThrow();
  });
});
