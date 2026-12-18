/**
 * A hosted preview's QR code (#6990), in a real browser: shown on request for the preview's exact address, path included,
 * drawn on this computer (no request leaves the page), the address and its copy and open buttons still there, hidden again
 * on a replaced preview and gone with a discarded one, and never the live address.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { qrPath } from '../../src/renderer/src/lib/qr';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://preview-qr.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PublishPreview } from ${src('renderer/src/panels/PublishPreview')};`,
  'let root;',
  'window.show = (preview, provider) => {',
  "  root ??= createRoot(document.getElementById('root'));",
  "  const binding = { provider: provider ?? 'netlify', ...(preview ? { preview } : {}) };",
  "  flushSync(() => root.render(h(PublishPreview, { binding, host: 'Netlify', disabled: false, discardDisabled: false, protectedSite: false, discarding: false, onPreview() {}, onPromote() {}, onDiscard() {} })));",
  '};'
].join('\n');

const BRIDGE = `
  window.requests = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => Promise.resolve(undefined)
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: {
        ...Object.fromEntries(
          ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
        ),
        '@renderer': resolve('src/renderer/src')
      }
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'publish-preview-qr',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry'
            ? id
            : /\.(css|svg|png|woff2?)(\?.*)?$/.test(id) && importer && existsSync(resolve(dirname(importer), id.replace(/\?.*$/, '')))
              ? '\0empty'
              : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? 'export default ""' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('PublishPreview did not bundle');
  return chunk.code;
}

const preview = (deployId: string, url: string) => ({
  deployId,
  url,
  digest: 'd',
  revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z'
});

describe.skipIf(!browserInstalled)('Hosted preview QR code (#6990)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  const outside: string[] = [];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    page = await (await browser.newContext()).newPage();
    page.on('request', (r) => {
      if (!r.url().startsWith(SITE)) outside.push(r.url());
    });
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const show = (p: unknown) => page.evaluate((x) => (globalThis as unknown as { show(p: unknown): void }).show(x), p);

  it('reveals a local code for the exact preview address, and hides it on a replaced or discarded preview', async () => {
    const a = 'https://abc123--site.netlify.app/blog/first/';
    await show(preview('a', a));
    const toggle = page.getByTestId('publish-preview-qr-toggle');
    expect(await toggle.getAttribute('aria-expanded')).toBe('false');
    expect(await page.getByTestId('publish-preview-qr').count()).toBe(0);
    await toggle.click();
    const code = page.getByRole('img', { name: `QR code for the preview at ${a}` });
    expect(await code.isVisible()).toBe(true);
    expect(await toggle.getAttribute('aria-expanded')).toBe('true');
    // The address stays readable and its buttons stay.
    // It encodes the preview's exact address, path included, and nothing else.
    expect(await page.getByTestId('publish-preview-qr').locator('path').getAttribute('d')).toBe(qrPath(a).d);
    expect(await page.getByTestId('publish-preview-url').innerText()).toBe(a);
    expect(await page.getByRole('button', { name: 'Copy address' }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Open preview' }).count()).toBe(1);
    expect(await page.getByText('Opens this preview, not the live site.').count()).toBe(1);

    // A replaced preview starts hidden, and its code is of its own address.
    const b = 'https://def456--site.netlify.app/blog/first/';
    await show(preview('b', b));
    expect(await page.getByTestId('publish-preview-qr').count()).toBe(0);
    expect(await toggle.getAttribute('aria-expanded')).toBe('false');
    await toggle.click();
    expect(await page.getByRole('img', { name: `QR code for the preview at ${b}` }).isVisible()).toBe(true);
    expect(await page.getByTestId('publish-preview-qr').locator('path').getAttribute('d')).toBe(qrPath(b).d);
    await toggle.click();
    expect(await page.getByTestId('publish-preview-qr').count()).toBe(0);

    // A discarded preview takes the code with it, and a later one doesn't inherit it.
    await toggle.click();
    await show(undefined);
    expect(await page.getByTestId('publish-preview-qr').count()).toBe(0);
    expect(await page.getByTestId('publish-preview-qr-toggle').count()).toBe(0);
    await show(preview('b', b));
    expect(await page.getByTestId('publish-preview-qr').count()).toBe(1);
    await show(undefined);
    await show(preview('c', 'https://ghi789--site.netlify.app/'));
    expect(await page.getByTestId('publish-preview-qr').count()).toBe(0);

    // Drawing it asked nothing of any other site.
    expect(outside).toEqual([]);
  });
});
