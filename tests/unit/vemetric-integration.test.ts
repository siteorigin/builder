/**
 * Vemetric (#5763): added with its project token. What `site.update` keeps and refuses, the tags the published website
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

const TOKEN = 'AbCdEf0123456789';
const SCRIPT = 'https://cdn.vemetric.com/main.js';
const TAG = `<script defer src="${SCRIPT}" data-token="${TOKEN}" data-host="https://hub.vemetric.com" data-allow-cookies="false"></script>`;
const QUEUE = 'window.vmtrcq = window.vmtrcq || [];';
const LAYOUT = 'src/routes/+layout.svelte';

const fresh = () => createStarterState('blank', 'Riverside Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const vemetric = (token: string): EditOperation => ({ type: 'site.update', integrations: { vemetric: { token } } }) as EditOperation;
const field = integration('vemetric').fields[0];

/** The snippet as Vemetric's docs give it. */
const snippet = (attributes = '') => `<script>
  window.vmtrcq = window.vmtrcq || [];
  window.vmtrc = window.vmtrc || function (){window.vmtrcq.push(Array.prototype.slice.call(arguments))};
</script>
<script defer src="${SCRIPT}" id="vmtrc-scr" data-token="${TOKEN}"${attributes}></script>`;

describe('Vemetric', () => {
  it('is added with its token, without cookies', () => {
    const s = run(fresh(), vemetric(` ${TOKEN} `));
    expect(s.site.integrations).toEqual({ vemetric: { token: TOKEN } });
    const i = integration('vemetric');
    expect([i.name, i.category, setsCookies(i, integrationSettings(s.site, 'vemetric')!)]).toEqual(['Vemetric', 'cookieless', false]);
  });

  it('takes the token out of its snippet, its tag or its attribute', () => {
    for (const paste of [snippet(), `<!-- Vemetric -->\n${snippet()}`, TAG, snippet(' data-allow-cookies="true"'), `data-token="${TOKEN}"`])
      expect(run(fresh(), vemetric(paste)).site.integrations, paste).toEqual({ vemetric: { token: TOKEN } });
  });

  it('refuses what is no token, and a snippet the website could not honour', () => {
    for (const bad of [
      'short',
      'YOUR_PROJECT_TOKEN',
      'has a space',
      snippet(' data-host="https://hub.riverside.test"'),
      snippet(` data-mask-paths='["/project/*"]'`),
      snippet().replace('</script>', `window.vmtrcOptions = { token: '', maskPaths: ['/project/*'] };\n</script>`),
      snippet().replace('</script>', `<!--\nwindow.vmtrcOptions = { token: '', maskPaths: ['/project/*'] };\n-->\n</script>`),
      TAG.replace('cdn.vemetric.com', 'cdn.riverside.test'),
      `${TAG}\n${TAG}`
    ])
      expect(field.problem(field.text(bad)), bad).not.toBeNull();
    expect(validateOperation({ type: 'site.update', integrations: { vemetric: { token: TOKEN, host: 'x' } } } as never).ok).toBe(false);
  });

  it('puts its queue and script on the published website alone, without cookies, once a visitor accepts where the site asks', () => {
    const s = run(fresh(), vemetric(TOKEN));
    const head = integrationHead(s.site);
    expect(head).toContain(QUEUE);
    expect(head.endsWith(TAG)).toBe(true);
    expect(publishedHead(s)).toContain(head);
    expect(generateProject(s).get(LAYOUT)).toContain(SCRIPT);
    expect(generateProject(s, { instrument: true }).get(LAYOUT)).not.toContain('vemetric');

    const asking = run(s, { type: 'site.update', privacyConsent: true } as EditOperation);
    const parts = publishedHeadParts(asking.site);
    expect(parts.waits.analytics).toContain(TAG);
    expect([parts.now, parts.waits.marketing].join('')).not.toContain('vemetric');
  });

  it('queues what comes before its script, and hands a sent form the promise of its report', () => {
    const s = run(fresh(), vemetric(TOKEN));
    const window: { vmtrcq?: unknown[]; vmtrc?: (...args: unknown[]) => unknown } = {};
    const queue = /<script>([\s\S]*?)<\/script>/.exec(integrationHead(s.site))![1];
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    new Function('window', queue)(window);
    window.vmtrc!('trackEvent', 'Book');
    expect(window.vmtrcq).toEqual([['trackEvent', 'Book']]);
    const report = Promise.resolve();
    window.vmtrc = () => report;
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    const send = new Function('window', `return ${integration('vemetric').formEvent!({})!.send};`)(window);
    expect(send('contact')).toBe(report);
  });

  it('is never loaded or reported to by SiteOrigin Studio’s hidden windows', () => {
    for (const url of [SCRIPT, 'https://hub.vemetric.com/e', 'https://hub.vemetric.com/l'])
      for (const type of ['script', 'xhr']) expect(quietRequest(url, type), url).toBe(true);
  });

  it('sends nothing more to its hub once a yes is taken back, by beacon or XHR, and leaves other requests alone', () => {
    const s = run(fresh(), vemetric(TOKEN), { type: 'site.update', privacyConsent: true } as EditOperation);
    const sent: string[] = [];
    class Xhr {
      url = '';
      open(_method: string, url: string) {
        this.url = url;
      }
      send() {
        sent.push(`xhr ${this.url}`);
      }
    }
    const navigator = { sendBeacon: (url: string) => (sent.push(`beacon ${url}`), true) };
    const window = { vmtrcq: [['trackEvent', 'Book']] };
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    new Function('window', 'navigator', 'XMLHttpRequest', consentDenials(s.site, 'analytics').join('\n'))(window, navigator, Xhr);
    const post = (url: string) => {
      const xhr = new Xhr();
      xhr.open('POST', url);
      xhr.send();
    };
    post('https://hub.vemetric.com/e');
    post('https://forms.riverside.test/send');
    expect(navigator.sendBeacon('https://hub.vemetric.com/l')).toBe(true);
    navigator.sendBeacon('https://forms.riverside.test/beacon');
    expect(sent).toEqual(['xhr https://forms.riverside.test/send', 'beacon https://forms.riverside.test/beacon']);
    expect(window.vmtrcq).toEqual([]);
  });
});
