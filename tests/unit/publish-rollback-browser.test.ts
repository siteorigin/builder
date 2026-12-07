/**
 * Earlier deployments on the Publish card (#3880): opened, the fold lists the target's deployments with the live one
 * marked and no Roll back on it; Roll back asks once, and only its confirmation starts the rollback, with what the
 * list said was live. A list the host refused says why, and Refresh asks again.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://publish-rollback.test';
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'panels/ExportModal.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PublishRollback } from ${JSON.stringify(resolve('src/renderer/src/panels/PublishRollback'))};`,
  "const binding = { id: 'hb_000000000000000000000001', provider: 'netlify', accountId: 'team', kind: 'site', siteId: 'site_1', siteName: 'bookshop', mode: 'static', connectionId: 'hc_000000000000000000000001', receipt: null, replaces: null };",
  'window.rolledBack = [];',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(PublishRollback, { binding, host: 'Netlify', disabled: false, onRollback: async (deployId, expectedLive) => void window.rolledBack.push([deployId, expectedLive]) })));"
].join('\n');

/** The preload bridge: the deployments the host lists (or its refusal, while window.refuse is set); anything else answers nothing. */
const BRIDGE = `
  window.asked = 0;
  window.live = 'dpl_3';
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  const project = new Proxy({}, {
    get: (_, key) => key === 'hostingDeployments'
      ? async (bindingId) => (window.asked++, window.refuse
        ? { ok: false, code: 'auth-rejected', message: 'Netlify refused the token.' }
        : { ok: true, bindingId, live: { deployId: window.live, deployedAt: null, url: 'https://books.example/' }, deployments: [
          { deployId: 'dpl_3', createdAt: '2026-11-12T10:00:00.000Z', url: 'https://dpl_3--bookshop.netlify.app/' },
          { deployId: 'dpl_2', createdAt: '2026-11-11T10:00:00.000Z', url: null },
          { deployId: 'dpl_1', createdAt: '2026-11-10T10:00:00.000Z', url: 'https://dpl_1--bookshop.netlify.app/' }
        ] })
      : any('project.' + String(key))
  });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' || typeof key === 'symbol' ? undefined : any(String(key))) });
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'publish-rollback',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The fold did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Earlier deployments on the Publish card', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 420, height: 700 } })).newPage();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await page.context().close();
  });

  it('lists the deployments once opened, the live one marked, and rolls back only once confirmed', async () => {
    expect(await page.evaluate('window.asked')).toBe(0);
    await page.getByText('Earlier deployments', { exact: true }).click();
    const rows = page.getByTestId('publish-rollback-list').locator('li');
    await expect.poll(() => rows.count()).toBe(3);
    expect(await rows.nth(0).getAttribute('data-live')).toBe('true');
    expect(await rows.nth(0).getByText('Live now').count()).toBe(1);
    expect(await rows.nth(0).getByRole('button', { name: 'Roll back' }).count()).toBe(0);
    expect(await rows.nth(1).getByRole('link').count()).toBe(0);

    await rows.nth(2).getByRole('button', { name: 'Roll back' }).click();
    // The question opens in the row it asks about, with the focus on it, and fits the narrowest dialog.
    const confirm = rows.nth(2).getByTestId('publish-rollback-confirm');
    await confirm.waitFor();
    expect(await confirm.textContent()).toContain('Roll bookshop back');
    expect(await page.evaluate('document.activeElement?.dataset.testid')).toBe('publish-rollback-confirm-go');
    expect(
      await rows
        .nth(2)
        .getByRole('button', { name: /^Roll back to the deployment from/ })
        .getAttribute('aria-expanded')
    ).toBe('true');
    expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true);
    expect(await page.evaluate('window.rolledBack')).toEqual([]);
    // Don't roll back puts the question away, and starts nothing.
    await confirm.getByRole('button', { name: 'Don’t roll back' }).click();
    expect(await confirm.count()).toBe(0);
    expect(await page.evaluate("document.activeElement?.getAttribute('aria-label')")).toMatch(/^Roll back to the deployment from/);
    await rows.nth(2).getByRole('button', { name: 'Roll back' }).click();
    await page.getByTestId('publish-rollback-confirm-go').click();
    expect(await page.evaluate('window.rolledBack')).toEqual([['dpl_1', 'dpl_3']]);
  });

  it('marks the deployment live as the host says, and hands that on with the rollback', async () => {
    await page.evaluate("window.live = 'dpl_2'");
    await page.getByText('Earlier deployments', { exact: true }).click();
    const rows = page.getByTestId('publish-rollback-list').locator('li');
    await expect.poll(() => rows.count()).toBe(3);
    expect(await page.evaluate("[...document.querySelectorAll('[data-live]')].map((r) => r.dataset.deploy)")).toEqual(['dpl_2']);
    await rows
      .nth(0)
      .getByRole('button', { name: /^Roll back/ })
      .click();
    await page.getByTestId('publish-rollback-confirm-go').click();
    expect(await page.evaluate('window.rolledBack')).toEqual([['dpl_3', 'dpl_2']]);
  });

  it('says a list the host refused, and asks again on Refresh', async () => {
    await page.evaluate('window.refuse = true');
    await page.getByText('Earlier deployments', { exact: true }).click();
    const problem = page.getByTestId('publish-rollback-problem');
    await problem.waitFor();
    expect(await problem.textContent()).toContain('Netlify refused the token.');
    await page.evaluate('window.refuse = false');
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect.poll(() => page.getByTestId('publish-rollback-list').locator('li').count()).toBe(3);
    expect(await page.evaluate('window.asked')).toBe(2);
  });
});
