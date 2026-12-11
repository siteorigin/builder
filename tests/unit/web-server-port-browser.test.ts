/**
 * The real web server form in a real browser (#3288): a saved SFTP server on port 22, opened with Change and switched to
 * FTPS, reads port 21 rather than keeping SSH's 22, while a port the author chose stays as typed; and its saved password
 * stays saved through that change (#3294).
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { HostingBinding, WebServerFolder } from '@shared/hosting';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://web-server-port.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { WebServerPanel } from ${src('renderer/src/panels/WebServerPanel')};`,
  "const root = createRoot(document.getElementById('root')); let opening = 0;",
  "window.panel = (binding, extra) => flushSync(() => root.render(h(WebServerPanel, { key: ++opening, binding, bindings: { static: binding, full: null }, mode: 'static', disabled: false, refresh: async () => {}, hold: () => () => {}, setWorking: () => {}, ...extra })));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => ((window.__calls ||= []).push(path), path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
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
        name: 'web-server-port',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The web server panel did not bundle');
  return chunk.code;
}

const binding = (server: Partial<WebServerFolder>): HostingBinding =>
  ({
    provider: 'web-server',
    kind: 'folder',
    id: 'b1',
    connectionId: 'c1',
    receipt: null,
    replaces: null,
    server: {
      protocol: 'sftp',
      host: 'example.com',
      port: 22,
      username: 'me',
      folder: 'public_html',
      publicUrl: 'https://example.com',
      auth: 'password',
      trustedFingerprint: null,
      ...server
    }
  }) as unknown as HostingBinding;

describe.skipIf(!browserInstalled)('the web server form’s Port follows the protocol (#3288)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await page?.close();
    expect(errors).toEqual([]);
  });

  /** Open the saved server with Change, and the Port field. */
  const change = async (server: Partial<WebServerFolder>) => {
    await page.evaluate((b) => (globalThis as unknown as { panel(b: unknown): void }).panel(b), binding(server) as unknown);
    await page.getByRole('button', { name: 'Change', exact: true }).click();
    // Change gives the Server field focus on the next frame. Let that happen before typing into Port.
    const focusedHost = page.getByLabel('Server', { exact: true }).and(page.locator(':focus'));
    await focusedHost.waitFor();
    return page.getByLabel('Port', { exact: true });
  };
  const shown = async (port: ReturnType<Page['getByLabel']>) => ({
    value: await port.inputValue(),
    placeholder: await port.getAttribute('placeholder')
  });

  it('pairs User name and Password for a password sign-in, and not for a key (#3778)', async () => {
    await change({ protocol: 'ftps', port: 21 });
    const group = page.locator('.web-server-group.is-paired');
    expect(await group.locator('.web-server-half').count()).toBe(2);
    expect(await group.getByLabel('User name', { exact: true }).count()).toBe(1);
    expect(await group.getByLabel('Password', { exact: true }).count()).toBe(1);
    await page.getByRole('radio', { name: 'SFTP', exact: true }).click();
    await page.getByRole('radio', { name: 'Private key', exact: true }).click();
    expect(await page.locator('.web-server-group.is-paired').count()).toBe(0);
    expect(await page.getByLabel('Private key', { exact: true }).count()).toBe(1);
  });

  it('moves a saved SFTP server on 22 to 21 when FTPS is chosen, and back', async () => {
    const port = await change({ protocol: 'sftp', port: 22 });
    expect(await shown(port)).toEqual({ value: '', placeholder: '22' });
    await page.getByRole('radio', { name: 'FTPS', exact: true }).click();
    expect(await shown(port)).toEqual({ value: '', placeholder: '21' });
    await page.getByRole('radio', { name: 'SFTP', exact: true }).click();
    expect(await shown(port)).toEqual({ value: '', placeholder: '22' });
  });

  it("clears SFTP's 22 typed by hand when FTPS is chosen", async () => {
    const port = await change({ protocol: 'sftp', port: 2222 });
    await port.fill('22');
    await page.getByRole('radio', { name: 'FTPS', exact: true }).click();
    expect(await shown(port)).toEqual({ value: '', placeholder: '21' });
  });

  it('keeps a port the author chose through a change of protocol', async () => {
    const port = await change({ protocol: 'sftp', port: 2222 });
    expect(await shown(port)).toEqual({ value: '2222', placeholder: '22' });
    await page.getByRole('radio', { name: 'FTPS', exact: true }).click();
    expect(await shown(port)).toEqual({ value: '2222', placeholder: '21' });
  });

  it('keeps the saved password through a change of protocol or port, but not for another user (#3294)', async () => {
    const port = await change({ protocol: 'sftp', port: 22 });
    const password = page.getByLabel('Password', { exact: true });
    const kept = 'Saved: leave empty to keep it';
    expect(await password.getAttribute('placeholder')).toBe(kept);
    await port.fill('2222');
    expect(await password.getAttribute('placeholder')).toBe(kept);
    await page.getByRole('radio', { name: 'FTPS', exact: true }).click();
    await port.fill('2121');
    expect(await password.getAttribute('placeholder')).toBe(kept);
    // The same user and server, typed another way.
    await page.getByLabel('User name', { exact: true }).fill(' me ');
    await page.getByLabel('Server', { exact: true }).fill(' Example.COM ');
    expect(await password.getAttribute('placeholder')).toBe(kept);
    await page.getByLabel('User name', { exact: true }).fill('someone-else');
    expect(await password.getAttribute('placeholder')).toBe('');
    await page.getByLabel('User name', { exact: true }).fill('me');
    await page.getByLabel('Server', { exact: true }).fill('other.example.com');
    expect(await password.getAttribute('placeholder')).toBe('');
  });

  it('keeps a saved IPv6 server’s password typed with brackets, and a key only for a key (#3294)', async () => {
    await change({ host: '2001:db8::1' });
    await page.getByLabel('Server', { exact: true }).fill('[2001:db8::1]');
    expect(await page.locator('input[type="password"]').getAttribute('placeholder')).toBe('Saved: leave empty to keep it');
    await page.evaluate((b) => (globalThis as unknown as { panel(b: unknown): void }).panel(b), binding({ auth: 'key' }) as unknown);
    await page.getByRole('button', { name: 'Change', exact: true }).click();
    expect(await page.locator('textarea').getAttribute('placeholder')).toBe('Saved: leave empty to keep it');
    await page.getByRole('radio', { name: 'Password', exact: true }).click();
    expect(await page.locator('input[type="password"]').getAttribute('placeholder')).toBe('');
  });
});

describe.skipIf(!browserInstalled)('the web server form refuses a stand-in Website address (#4728)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await page?.close();
    expect(errors).toEqual([]);
  });

  const render = (server: Partial<WebServerFolder>, extra: Record<string, unknown> = {}) =>
    page.evaluate(([b, x]) => (globalThis as unknown as { panel(b: unknown, x: unknown): void }).panel(b, x), [
      binding({ publicUrl: 'https://books.co.za', ...server }),
      extra
    ] as const);
  const calls = () =>
    page.evaluate(() => ((globalThis as unknown as { __calls?: string[] }).__calls ?? []).filter((c) => c.includes('hosting')));
  const address = () => page.getByLabel('Website address', { exact: true });
  const focused = () =>
    address().evaluate((el) => el === (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement);
  const problem = () => page.locator('[id$="-url-problem"]');

  it('says why under Website address, focuses it, and asks the server nothing', async () => {
    for (const [url, said] of [
      ['https://example.com', 'example.com is a placeholder address that is nobody’s website'],
      ['https://studio.test/', 'studio.test is a placeholder address'],
      ['https://books.invalid', 'books.invalid is a placeholder address'],
      ['https://localhost', 'localhost is this computer']
    ] as const) {
      await render({});
      await page.getByRole('button', { name: 'Change', exact: true }).click();
      await page.getByLabel('Password', { exact: true }).fill('secret');
      await address().fill(url);
      await page.locator('button[type="submit"]').click();
      await expect.poll(() => problem().innerText()).toContain(said);
      expect(await problem().innerText()).toContain('Enter the address visitors reach the folder at');
      expect(await address().getAttribute('aria-invalid')).toBe('true');
      await expect.poll(() => focused()).toBe(true);
      expect(await calls()).toEqual([]);
    }
    // Its own hint names no address that would be refused.
    expect(await address().getAttribute('placeholder')).toBe('https://www.yourbusiness.com');
  });

  it('opens on Website address when Publish asks for it, saying why a saved stand-in can’t be published', async () => {
    await render({ publicUrl: 'https://example.com' }, { changeAddress: 1 });
    await expect.poll(() => focused()).toBe(true);
    expect(await address().inputValue()).toBe('https://example.com');
    expect(await problem().innerText()).toContain('example.com is a placeholder address that is nobody’s website');
  });
});
