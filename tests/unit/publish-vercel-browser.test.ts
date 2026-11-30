/**
 * Vercel's card on Publish to web (#2501) in a real browser, with the app's own styles: its mark in both appearances,
 * connecting a token, choosing a team and a project or making one, disconnecting, and Publish held back while the
 * target is being changed.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://publish-vercel.test';
const TOKEN = 'vercel-test-token-0123456789';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ExportModal } from ${renderer('panels/ExportModal')};`,
  `import { useStore } from ${renderer('store')};`,
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'export' }, keptSamples: [], snapshot: { state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(ExportModal)));"
].join('\n');

/**
 * The preload bridge with Vercel's calls answered as the main process answers them, each recorded on window.__calls. A
 * call named in window.__hold waits until the test calls window.__release(name).
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__calls = [];
  window.__connected = [];
  window.__binding = null;
  window.__hold = [];
  const held = {};
  window.__release = (name) => held[name]?.();
  const answer = async (name, args, f) => {
    window.__calls.push([name, ...args]);
    if (window.__hold.includes(name)) await new Promise((resolve) => (held[name] = resolve));
    return f();
  };
  window.__accounts = [{ id: 'user-1', name: 'ada' }, { id: 'team_harbour', name: 'Harbour Team' }];
  window.__sites = [
    { id: 'prj_notes', name: 'ada-notes', accountId: 'user-1', kind: 'site', url: null },
    { id: 'prj_harbour', name: 'harbour-lane', accountId: 'team_harbour', kind: 'site', url: 'https://harbour-lane.vercel.app/' }
  ];
  const connections = () => ['vercel', 'netlify', 'cloudflare'].map((provider) => ({ provider, available: true, connected: window.__connected.includes(provider), capabilities: { targets: provider === 'cloudflare' ? { pages: { modes: ['static'], env: false } } : { site: { modes: ['static'], env: false } } } }));
  let bindings = 0;
  const calls = {
    hostingStatus: async () => ({ ok: true, connections: connections() }),
    hostingBinding: async () => ({ ok: true, binding: window.__binding }),
    hostingConnect: (...a) => answer('connect', a, () => window.__connectFails ?? (window.__connected.push('vercel'), { ok: true, connection: connections()[0], accounts: window.__accounts })),
    hostingDisconnect: (...a) => answer('disconnect', a, () => (window.__connected = window.__connected.filter((p) => p !== a[0]), { ok: true, connection: connections()[0], accounts: [] })),
    hostingListSites: (...a) => answer('list', a, () => window.__listFails ?? { ok: true, accounts: window.__accounts, sites: window.__sites }),
    // As main/controller.ts answers: the new site is in the account it was asked for.
    hostingCreateSite: (provider, accountId, name, kind) => answer('create', [provider, accountId, name, kind], () => window.__createFails ?? { ok: true, site: { id: 'prj_new', name, accountId, kind: 'site', url: null } }),
    hostingSetBinding: (...a) => answer('bind', a, () => ({ ok: true, binding: (window.__binding = { ...a[0], id: 'hb_00000000000000000000000' + ++bindings, receipt: null }) })),
    hostingPublish: (...a) => answer('publish', a, () => ({ ok: false, code: 'failed', message: 'Not now.', warnings: [] })),
    staticExportEndpoints: async () => ({ ok: true, routes: [] }),
    reviewEditions: async () => []
  };
  const project = new Proxy({}, { get: (_, key) => calls[key] ?? any('project.' + String(key)) });
  const app = new Proxy({}, { get: (_, key) => (key === 'openExternal' ? async (url) => void window.__calls.push(['open', url]) : any('app.' + String(key))) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'app' ? app : key === 'on' ? () => () => {} : key === 'then' ? undefined : any(String(key))) });
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'publish-vercel', enforce: 'pre', resolveId: (id) => (id === '\0entry' ? id : null), load: (id) => (id === '\0entry' ? ENTRY : null) }],
    build: { write: false, minify: false, cssCodeSplit: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Publish dialog did not bundle');
  return { script: chunk.code, styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n') };
}

describe.skipIf(!browserInstalled)('Vercel on Publish to web (#2501)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const project = JSON.stringify(createStarterState('blank', 'Harbour Lane Studio', false)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const open = async (setup = '') => {
    page = await (await browser.newContext({ viewport: { width: 1100, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}${setup}window.__project = ${project};</script><script src="/app.js"></script>` });
    });
    await page.goto(`${SITE}/`);
    await card().waitFor();
  };
  const card = () => page.getByTestId('vercel-host');
  const account = () => page.getByTestId('vercel-account').innerText();
  const button = (name: string) => card().getByRole('button', { name, exact: true });
  const calls = (name: string) => page.evaluate<unknown[][], string>((n) => (window as never as { __calls: unknown[][] }).__calls.filter((c) => c[0] === n).map((c) => c.slice(1)), name);
  const focused = () => page.evaluate('document.activeElement?.labels?.[0]?.textContent ?? document.activeElement?.textContent');
  const publish = () => page.getByTestId('publish-target').getByRole('button', { name: 'Publish' });
  const CONNECTED = "window.__connected = ['vercel'];";
  const BOUND = "window.__binding = { id: 'hb_0123456789abcdef01234567', provider: 'vercel', accountId: 'team_harbour', kind: 'site', siteId: 'prj_harbour', siteName: 'harbour-lane', mode: 'static', receipt: null };";

  it('draws the Vercel mark in the text’s colour, light and dark, beside its name', async () => {
    await open();
    const mark = card().locator('svg.vercel-mark');
    expect(await mark.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(await mark.getAttribute('aria-hidden')).toBe('true');
    expect(await page.getByRole('group', { name: 'Vercel' }).count()).toBe(1);
    const colours: string[] = [];
    for (const scheme of ['light', 'dark']) {
      await page.evaluate((s) => void (document.documentElement.dataset.appearance = s), scheme);
      const [fill, text] = await mark.evaluate((el) => [getComputedStyle(el.querySelector('path')!).fill, getComputedStyle(document.documentElement).getPropertyValue('--text')]);
      expect(text).not.toBe('');
      colours.push(fill);
      const box = (await mark.boundingBox())!;
      expect([box.width, box.height]).toEqual([20, 20]);
    }
    expect(colours[0]).not.toBe(colours[1]);
  });

  it('connects a token with Enter, links to Vercel’s token settings, and says who is connected', async () => {
    await open();
    expect(await account()).toBe('Not connected.');
    await button('Open Vercel’s token settings').click();
    expect(await calls('open')).toEqual([['https://vercel.com/account/tokens']]);
    await button('Connect').click();
    expect(await card().getByRole('alert').innerText()).toContain('Paste your Vercel access token first.');
    expect(await calls('connect')).toEqual([]);
    const token = card().getByLabel('Access token');
    expect(await token.getAttribute('type')).toBe('password');
    await token.fill(TOKEN);
    await token.press('Enter');
    await expect.poll(account).toBe('Connected as ada.');
    expect(await calls('connect')).toEqual([['vercel', TOKEN]]);
    // The token field is gone, and the focus is on the account to publish for.
    await expect.poll(focused).toBe('Account or team');
    expect(await page.locator('body').innerHTML()).not.toContain(TOKEN);
  });

  it('keeps a refused token in the field and says why', async () => {
    await open("window.__connectFails = { ok: false, code: 'auth-rejected', message: 'Vercel refused the token: it may have expired or been revoked.' };");
    await card().getByLabel('Access token').fill(TOKEN);
    await button('Connect').click();
    await expect.poll(() => card().getByRole('alert').innerText()).toContain('Vercel refused the token');
    expect(await card().getByLabel('Access token').inputValue()).toBe(TOKEN);
    expect(await account()).toBe('Not connected.');
  });

  it('lists each account’s own projects, and publishes to the one chosen', async () => {
    await open(CONNECTED);
    const scope = card().getByLabel('Account or team');
    await scope.waitFor();
    const projects = card().getByLabel('Project', { exact: true });
    expect(await projects.locator('option').allInnerTexts()).toEqual(['Choose a project', 'ada-notes']);
    await scope.selectOption('team_harbour');
    expect(await projects.locator('option').allInnerTexts()).toEqual(['Choose a project', 'harbour-lane']);
    await projects.selectOption('prj_harbour');
    // Picking it in the list chooses nothing yet.
    expect(await calls('bind')).toEqual([]);
    await button('Use this project').click();
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to harbour-lane on Vercel');
    expect(await calls('bind')).toEqual([[{ provider: 'vercel', accountId: 'team_harbour', kind: 'site', siteId: 'prj_harbour', siteName: 'harbour-lane', mode: 'static' }]]);
    await expect.poll(() => button('In use').getAttribute('aria-disabled')).toBe('true');
  });

  it('opens on the account of the project in use, and says when the token no longer reaches it', async () => {
    await open(CONNECTED + BOUND);
    await expect.poll(() => card().getByLabel('Account or team').inputValue()).toBe('team_harbour');
    expect(await card().getByLabel('Project', { exact: true }).inputValue()).toBe('prj_harbour');
    expect(await page.getByTestId('vercel-missing').count()).toBe(0);
    await page.context().close();
    await open(CONNECTED + BOUND + 'window.__sites = window.__sites.slice(0, 1);');
    await expect.poll(() => page.getByTestId('vercel-missing').innerText()).toContain('harbour-lane');
  });

  it('makes a project named from the website and publishes to it', async () => {
    await open(CONNECTED);
    const name = card().getByLabel('New project name');
    expect(await name.inputValue()).toBe('harbour-lane-studio');
    await name.press('Enter');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to harbour-lane-studio on Vercel');
    expect(await calls('create')).toEqual([['vercel', 'user-1', 'harbour-lane-studio', 'site']]);
    expect(await card().getByLabel('Project', { exact: true }).inputValue()).toBe('prj_new');
  });

  it('says when a project’s name is taken, choosing nothing', async () => {
    await open(CONNECTED + "window.__createFails = { ok: false, code: 'invalid', message: 'This Vercel team already has a project named harbour-lane-studio.' };");
    await button('Create project').click();
    await expect.poll(() => card().getByRole('alert').innerText()).toContain('already has a project named');
    expect(await calls('bind')).toEqual([]);
  });

  it('says why the projects could not be listed, and tries again', async () => {
    await open(CONNECTED + "window.__listFails = { ok: false, code: 'auth-rejected', message: 'Vercel did not let this token do that.' };");
    await expect.poll(() => card().getByRole('alert').innerText()).toContain('did not let this token');
    expect(await button('Disconnect').count()).toBe(1);
    await page.evaluate('window.__listFails = undefined');
    await button('Try again').click();
    await card().getByLabel('Account or team').waitFor();
    expect(await card().getByRole('alert').count()).toBe(0);
  });

  it('holds Publish back while the project is being chosen', async () => {
    await open(CONNECTED + BOUND + "window.__hold = ['create'];");
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBeNull();
    await card().getByLabel('New project name').fill('harbour-two');
    await button('Create project').click();
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBe('true');
    await publish().click({ force: true });
    expect(await calls('publish')).toEqual([]);
    await page.evaluate("window.__release('create')");
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBeNull();
    expect(await page.getByTestId('publish-target').innerText()).toContain('harbour-two');
  });

  it('chooses nothing once another host is shown while a project is being made', async () => {
    await open(CONNECTED + "window.__hold = ['create'];");
    await button('Create project').click();
    await page.getByTestId('publish-hosts').getByRole('radio', { name: 'Netlify' }).click();
    await page.evaluate("window.__release('create')");
    await page.waitForTimeout(100);
    expect(await calls('bind')).toEqual([]);
  });

  it('disconnects, keeping Vercel shown, and drops a listing still on its way', async () => {
    await open("window.__connected = ['vercel', 'netlify'];" + BOUND + "window.__hold = ['list'];");
    await button('Disconnect').click();
    await expect.poll(account).toBe('Not connected.');
    await page.evaluate("window.__release('list')");
    await page.waitForTimeout(100);
    expect(await card().getByLabel('Account or team').count()).toBe(0);
    expect(await calls('disconnect')).toEqual([['vercel']]);
    await expect.poll(focused).toBe('Access token');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Connect Vercel below');
    expect(await publish().getAttribute('aria-disabled')).toBe('true');
  });
});
