/**
 * Seline (#5762): added with its project token. What `site.update` keeps and refuses, the tag the published website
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
import { consentDenials, integration, integrationHead, integrationSettings, quietRequest, setsCookies } from '@shared/integrations';

const TOKEN = '0a1b2c3d4e5f6a7';
const SCRIPT = 'https://cdn.seline.com/seline.js';
const TAG = `<script async src="${SCRIPT}" data-token="${TOKEN}"></script>`;
const LAYOUT = 'src/routes/+layout.svelte';

const fresh = () => createStarterState('blank', 'Riverside Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const seline = (token: string): EditOperation => ({ type: 'site.update', integrations: { seline: { token } } }) as EditOperation;
const field = integration('seline').fields[0];

/** The snippet as Seline's docs give it, with more attributes on it. */
const snippet = (attributes = '') => `<script\n  data-token="${TOKEN}"${attributes}\n  src="${SCRIPT}"\n  async\n></script>`;

describe('Seline', () => {
  it('is added with its token, without cookies', () => {
    const s = run(fresh(), seline(` ${TOKEN} `));
    expect(s.site.integrations).toEqual({ seline: { token: TOKEN } });
    const i = integration('seline');
    expect([i.name, i.category, setsCookies(i, integrationSettings(s.site, 'seline')!)]).toEqual(['Seline', 'cookieless', false]);
  });

  it('takes the token out of its snippet or its attribute, leaving its cookie settings out', () => {
    for (const paste of [
      snippet(),
      `<!-- Seline -->\n${snippet()}`,
      TAG,
      snippet(' data-cookie="true" data-cookie-on-identify="true"'),
      snippet(' data-auto-page-view="true" data-outbound="false"'),
      `data-token="${TOKEN}"`,
      `data-token='${TOKEN}'`
    ]) {
      const s = run(fresh(), seline(paste));
      expect(s.site.integrations, paste).toEqual({ seline: { token: TOKEN } });
      expect(integrationHead(s.site), paste).toBe(TAG);
    }
  });

  it('refuses what is no token, and a snippet the website could not honour', () => {
    for (const bad of [
      'short',
      'PROJECT_TOKEN',
      'has a space',
      'quoted"token',
      snippet().replace(TOKEN, 'PROJECT_TOKEN'),
      snippet(' data-api-host="https://stats.riverside.test"'),
      snippet(' data-api-host=""'),
      snippet(' data-skip-patterns="/admin/*"'),
      snippet(' data-mask-patterns="/project/*"'),
      snippet(' data-outbound="true"'),
      snippet(' data-auto-page-view="false"'),
      snippet(' data-auto-page-view="fal&#115;e"'),
      snippet(' data-token="another0123456"'),
      TAG.replace('cdn.seline.com', 'cdn.riverside.test'),
      `${TAG}\n${TAG}`
    ])
      expect(field.problem(field.text(bad)), bad).not.toBeNull();
    expect(validateOperation({ type: 'site.update', integrations: { seline: { token: TOKEN, host: 'x' } } } as never).ok).toBe(false);
  });

  it('puts its script on the published website alone, once a visitor accepts where the site asks', () => {
    const s = run(fresh(), seline(TOKEN));
    expect(integrationHead(s.site)).toBe(TAG);
    expect(publishedHead(s)).toContain(TAG);
    expect(generateProject(s).get(LAYOUT)).toContain(SCRIPT);
    expect(generateProject(s, { instrument: true }).get(LAYOUT)).not.toContain('seline');

    const asking = run(s, { type: 'site.update', privacyConsent: true } as EditOperation);
    const parts = publishedHeadParts(asking.site);
    expect(parts.waits.analytics).toContain(TAG);
    expect([parts.now, parts.waits.marketing].join('')).not.toContain('seline');
  });

  it('is never loaded or reported to by SiteOrigin Studio’s hidden windows', () => {
    for (const url of [SCRIPT, 'https://api.seline.com/s/e', 'https://api.seline.com/s/su'])
      for (const type of ['script', 'fetch']) expect(quietRequest(url, type), url).toBe(true);
  });

  it('reads as opted out once a yes is taken back, storing nothing, and leaves other storage alone', () => {
    const s = run(fresh(), seline(TOKEN), { type: 'site.update', privacyConsent: true } as EditOperation);
    class Storage {
      constructor(readonly kept: Map<string, string>) {}
      getItem(key: string): string | null {
        return this.kept.get(key) ?? null;
      }
      setItem(key: string, value: string) {
        this.kept.set(key, value);
      }
      removeItem(key: string) {
        this.kept.delete(key);
      }
    }
    const localStorage = new Storage(new Map([['theme', 'dark']]));
    const sessionStorage = new Storage(new Map([['seline:referrer', 'set']]));
    expect(localStorage.getItem('seline-do-not-track')).toBeNull();
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    new Function('Storage', 'sessionStorage', consentDenials(s.site, 'analytics').join('\n'))(Storage, sessionStorage);
    expect(localStorage.getItem('seline-do-not-track')).toBe('1');
    // Written by its script in a tab shown for the first time after the withdrawal, or one that arrives late.
    sessionStorage.setItem('seline:referrer', 'set');
    localStorage.setItem('cart', '2');
    expect([...localStorage.kept, ...sessionStorage.kept]).toEqual([
      ['theme', 'dark'],
      ['cart', '2']
    ]);
  });
});
