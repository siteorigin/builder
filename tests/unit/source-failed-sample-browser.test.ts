/**
 * A first Test of a source that fails once the source has answered (keys that are not id and title, say) shows the
 * records it sent, whether its details are read one by one or by a script (#2247): what the author writes the mapping
 * or the script against, without reading the API somewhere else. The real dialog runs in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://source-failed-sample.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SourceDialog } from ${renderer('panels/SourceDialog')};`,
  `import { useStore } from ${renderer('store')};`,
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { dir: '/projects/site', state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(SourceDialog, { collectionId: 'team', onClose: () => {} })));"
].join('\n');

/** The preload bridge: a Test answers with `window.__results`, one per Test, and every other call answers nothing. */
const BRIDGE = `
  window.__results = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => Promise.resolve(path === 'project.sourceSecretNames' ? [] : path === 'project.testSource' ? window.__results.shift() : path === 'on' ? () => {} : undefined)
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'source-failed-sample',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The source dialog did not bundle');
  return chunk.code;
}

const VENDORS = [
  { vendor_uuid: 'v-1', company_title: 'Acme' },
  { vendor_uuid: 'v-2', company_title: 'Globex' }
];
const refused = (raw?: unknown[]) => ({ ok: false, code: 'invalid', message: '“Vendors” could not be tested: a record has no ID (record 1).', ...(raw ? { raw } : {}) });
const passed = (raw: unknown[]) => ({ ok: true, raw, records: [], total: raw.length, created: raw.length, updated: 0, unchanged: 0, unpublished: 0, removed: 0, kept: 0 });

describe.skipIf(!browserInstalled)('the records a failed first Test of a source read (#2247)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  let script = '';
  const errors: string[] = [];
  const state = run(createStarterState('blank', 'Test Studio', false), { type: 'collection.create', collectionId: 'team', name: 'Team', kind: 'structured' });
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    const [bundled, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    script = bundled;
    browser = launched;
  }, 120_000);
  beforeEach(async () => {
    await page?.close();
    page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__project=${json(state)};${BRIDGE}</script><script src="/app.js"></script>` })
    );
    await page.goto(`${SITE}/`);
    await page.getByLabel('Address', { exact: true }).fill('https://api.example.com/vendors');
  });
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const answer = (...results: unknown[]) => page.evaluate((r) => ((window as unknown as { __results: unknown[] }).__results = r), results);
  const testOnce = async () => {
    await page.getByTestId('source-test').click();
    await expect.poll(() => page.getByTestId('source-test').isEnabled()).toBe(true);
  };
  const records = () => page.getByTestId('source-sample-last');

  it('shows them for a mapping, with the keys the details can be read from', async () => {
    await answer(refused(VENDORS));
    await testOnce();
    expect(await page.getByTestId('source-status').textContent()).toContain('a record has no ID');
    await expect.poll(() => records().isVisible()).toBe(true);
    expect(await records().getByRole('heading').textContent()).toBe('Records the source sent');
    const text = (await records().textContent()) ?? '';
    for (const word of ['The first 2 records the source sent at this test', 'Record 1', 'Record 2', 'vendor_uuid', 'company_title', 'Globex']) expect(text).toContain(word);
    expect(await page.getByRole('button', { name: 'See the records the source sent' }).isVisible()).toBe(true);
    expect(errors).toEqual([]);
  });

  it('shows them for a script, and those of a later failed Test in place of a passing one’s', async () => {
    await page.getByRole('radio', { name: 'By a script you write' }).check();
    await answer(passed([{ id: 1 }]), refused(VENDORS));
    await testOnce();
    expect(await records().count()).toBe(0);
    await testOnce();
    await expect.poll(() => records().isVisible()).toBe(true);
    expect(await records().getByRole('heading').textContent()).toBe('Records to check the script against');
    expect(await records().textContent()).toContain('company_title');
    expect(await records().textContent()).not.toContain('"id"');
    expect(errors).toEqual([]);
  });

  it('shows nothing when the Test failed before the source answered, and nothing of an empty answer', async () => {
    await answer(refused(), refused([]));
    await testOnce();
    expect(await page.getByTestId('source-status').textContent()).toContain('a record has no ID');
    expect(await records().count()).toBe(0);
    await testOnce();
    expect(await records().count()).toBe(0);
    expect(errors).toEqual([]);
  });
});
