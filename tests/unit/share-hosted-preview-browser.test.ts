/**
 * Share offers the preview the project's host keeps (#6991): when it was made and its exact address, to copy, set apart
 * from the published website's own address and from a live session, with Vercel's sign-in warning kept. It shows before
 * any publish live, beside a different live address, follows a preview replaced or discarded while Share is open, and
 * opening Share publishes nothing. The real Share control and the app's own styles run in a real browser.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://share-hosted-preview.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ShareControl } from ${renderer('panels/SharePopover')};`,
  `import { useStore } from ${renderer('store')};`,
  'window.__store = useStore;',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', pageId: state.site.homePageId, live: { phase: 'idle', lastError: null }, liveClock: null, shareOpen: true, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], history: { canUndo: false, canRedo: false }, publishStatus: window.__status }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(ShareControl)));"
].join('\n');

/** The preload bridge: every call answers nothing, and is noted by its path. Copies are noted too. */
const BRIDGE = `
  window.__calls = [];
  window.__copied = [];
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => (window.__copied.push(t), Promise.resolve()) } });
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (window.__calls.push(path), any(''))
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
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
        name: 'share-hosted-preview',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Share did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const PREVIEW = 'https://dpl_2--bookshop.netlify.app/';
const LIVE = 'https://books.example/';
const MADE = '2026-11-27T15:30:00.000Z';

type HostTarget = Record<string, unknown>;
const statusOf = (hostTarget: HostTarget | null) =>
  hostTarget
    ? { state: hostTarget.state, by: 'host', host: 'Netlify', site: 'bookshop', address: hostTarget.url ?? 'bookshop', hostTarget }
    : null;
const target = (over: HostTarget = {}): HostTarget => ({
  bindingId: 'hb_1',
  host: 'Netlify',
  site: 'bookshop',
  provider: 'netlify',
  state: 'never',
  preview: { url: PREVIEW, createdAt: MADE },
  ...over
});

describe.skipIf(!browserInstalled)('the hosted preview in Share (#6991)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  const project = createStarterState('business', 'Bookshop', false);
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    built = await bundle();
    browser = await chromium.launch({ headless: true });
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    page = null;
    expect(errors).toEqual([]);
  });

  const open = async (hostTarget: HostTarget | null): Promise<Page> => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 1000 },
      reducedMotion: 'reduce',
      timezoneId: 'UTC',
      locale: 'en-US'
    });
    const p = await context.newPage();
    page = p;
    errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__status = ${json(statusOf(hostTarget))};</script><script src="/app.js"></script></body>`
      });
    });
    await p.goto(`${SITE}/`);
    await p.locator('.share-popover').waitFor();
    return p;
  };
  const setTarget = (p: Page, hostTarget: HostTarget | null) =>
    p.evaluate(`window.__store.setState((s) => ({ snapshot: { ...s.snapshot, publishStatus: ${json(statusOf(hostTarget))} } }))`);
  const section = (p: Page) => p.getByTestId('share-hosted-preview');

  it('offers a preview alone, before anything is live, with its date and exact address to copy, and publishes nothing', async () => {
    const p = await open(target());
    const shown = section(p);
    expect(await shown.getByRole('heading').textContent()).toBe('Website preview');
    expect(await p.getByTestId('share-hosted-preview-url').innerText()).toBe(PREVIEW);
    const said = await shown.innerText();
    expect(said).toMatch(/Published as a preview Nov 27, 2026, 3:30\s?PM\./u);
    expect(said).toContain('It has an address of its own, apart from your live site, which doesn’t show it.');
    expect(said).not.toContain('Vercel');
    // The published website still offers to publish: the preview is no live address.
    expect(await p.getByTestId('share-published').innerText()).toContain('publish your website');
    await shown.getByRole('button', { name: 'Copy preview address' }).click();
    await expect.poll(() => p.evaluate('window.__copied')).toEqual([PREVIEW]);
    // Closed and opened again from the toolbar: still offered. Opening Share and copying asked the host for nothing,
    // no publish, no preview made or published live.
    await p.keyboard.press('Escape');
    await shown.waitFor({ state: 'detached' });
    await p.locator('.share-btn').click();
    await shown.waitFor();
    const calls = (await p.evaluate('window.__calls')) as string[];
    expect(calls.filter((c) => /hosting|publish|deploy|preview/i.test(c))).toEqual([]);
  });

  it('sets the preview apart from a live site at another address', async () => {
    const p = await open(target({ state: 'live', url: LIVE, publishedAt: '2026-11-20T10:00:00.000Z' }));
    const published = p.getByTestId('share-published');
    expect(await published.innerText()).toContain(LIVE);
    expect(await published.innerText()).not.toContain(PREVIEW);
    const shown = section(p);
    expect(await p.getByTestId('share-hosted-preview-url').innerText()).toBe(PREVIEW);
    expect(await shown.innerText()).toContain('apart from your live site');
    expect(await shown.innerText()).not.toContain(LIVE);
    await published.getByRole('button', { name: 'Copy published address' }).click();
    await shown.getByRole('button', { name: 'Copy preview address' }).click();
    await expect.poll(() => p.evaluate('window.__copied')).toEqual([LIVE, PREVIEW]);
  });

  it('keeps Vercel’s warning that visitors may have to sign in, said with Copy too, and only for Vercel', async () => {
    const p = await open(target({ provider: 'vercel', host: 'Vercel' }));
    const warning = p.getByTestId('share-hosted-preview-vercel');
    expect(await warning.innerText()).toContain('Vercel may ask visitors to sign in');
    expect(await warning.innerText()).toContain('someone without a Vercel account');
    const described = await section(p).getByRole('button', { name: 'Copy preview address' }).getAttribute('aria-describedby');
    expect(described?.split(' ')).toContain(await warning.getAttribute('id'));
    await setTarget(p, target({ provider: 'cloudflare', host: 'Cloudflare' }));
    expect(await warning.count()).toBe(0);
  });

  it('follows a preview replaced, published live or discarded while Share is open, and says one on its way', async () => {
    const p = await open(target());
    // A publish to the live site is no new preview.
    await p.evaluate(`window.__store.setState({ hostingRun: { id: 'r0', opening: 'w1', busy: true } })`);
    expect(await section(p).innerText()).not.toContain('A new preview is being published');
    // A new preview being published: the one kept is still offered, its replacement said.
    await p.evaluate(`window.__store.setState({ hostingRun: { id: 'r1', opening: 'w1', busy: true, preview: true } })`);
    expect(await section(p).innerText()).toContain('A new preview is being published');
    await section(p).getByRole('button', { name: 'Copy preview address' }).click();
    await section(p).getByRole('button', { name: 'Copied' }).waitFor();
    const next = 'https://dpl_3--bookshop.netlify.app/';
    await p.evaluate(`window.__store.setState({ hostingRun: { id: 'r1', opening: 'w1', busy: false, preview: true } })`);
    await setTarget(p, target({ preview: { url: next, createdAt: '2026-11-28T09:00:00.000Z' } }));
    expect(await p.getByTestId('share-hosted-preview-url').innerText()).toBe(next);
    expect(await section(p).innerText()).toMatch(/Published as a preview Nov 28, 2026, 9:00\s?AM\./u);
    expect(await section(p).innerText()).not.toContain('A new preview is being published');
    // The new address isn't said to be copied already, and Copy copies it.
    await section(p).getByRole('button', { name: 'Copy preview address' }).click();
    await expect.poll(() => p.evaluate('window.__copied')).toEqual([PREVIEW, next]);
    // Discarded before anything went live: offered no more.
    await setTarget(p, target({ preview: undefined }));
    await section(p).waitFor({ state: 'detached' });
    await setTarget(p, target({ preview: { url: next, createdAt: '2026-11-28T09:00:00.000Z' } }));
    await section(p).waitFor();
    // Another destination chosen, with none of its own: the old one isn't offered.
    await setTarget(p, target({ bindingId: 'hb_2', site: 'bookshop-two', preview: undefined }));
    await section(p).waitFor({ state: 'detached' });
    await setTarget(p, target({ preview: { url: next, createdAt: '2026-11-28T09:00:00.000Z' } }));
    await section(p).waitFor();
    // Published live: the live site has the address, the preview is gone.
    await setTarget(p, target({ state: 'live', url: LIVE, publishedAt: '2026-11-28T09:30:00.000Z', preview: undefined }));
    await section(p).waitFor({ state: 'detached' });
    expect(await p.getByTestId('share-published').innerText()).toContain(LIVE);
    // A target without one, or none at all: nothing offered.
    await setTarget(p, null);
    expect(await section(p).count()).toBe(0);
  });
});
