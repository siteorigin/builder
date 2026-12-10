/**
 * A live session that fails to start says why inside Share, where Start live session was pressed (#4207): the
 * popover goes back to its start view with the reason beside the button, ready to try again, and no toast follows the
 * author elsewhere. The real Share control and the app's own styles run in a real browser.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://share-start-failure.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const MISMATCH =
  'The live session relay runs an older version of live sessions than this copy of SiteOrigin Builder. Try again later, once the relay has been updated.';

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ShareControl } from ${renderer('panels/SharePopover')};`,
  `import { useStore } from ${renderer('store')};`,
  'window.__store = useStore;',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', pageId: state.site.homePageId, live: { phase: 'idle', lastError: null }, liveClock: null, shareOpen: true, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], history: { canUndo: false, canRedo: false } }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(ShareControl)));"
].join('\n');

/** The preload bridge: every call answers nothing, except a start, which waits for the test to answer it. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__starts = [];
  const live = new Proxy({}, {
    get: (_, key) => key === 'start' ? (opts) => new Promise((answer) => window.__starts.push({ opts, answer })) : any('live.' + String(key))
  });
  const base = any('');
  window.builder = new Proxy({}, { get: (_, key) => (key === 'live' ? live : key === 'platform' ? 'darwin' : base[key]) });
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
        name: 'share-start-failure',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: {
        input: '\0entry',
        output: { format: 'iife', codeSplitting: false }
      }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Share did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

describe.skipIf(!browserInstalled)('a live session that fails to start (#4207)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  const project = createStarterState('business', 'Test Studio', false);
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

  const open = async (): Promise<Page> => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, reducedMotion: 'reduce' });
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
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(project)};</script><script src="/app.js"></script></body>`
      });
    });
    await p.goto(`${SITE}/`);
    await p.locator('.share-popover').waitFor();
    return p;
  };
  const setLive = (p: Page, live: unknown) => p.evaluate(`window.__store.setState({ live: ${json(live)} })`);
  const starting = { phase: 'starting', workspaceKey: 'w1', runId: 'run-1' };
  const idle = { phase: 'idle', lastError: MISMATCH };
  const starts = (p: Page) => p.evaluate<number>('window.__starts.length');
  const answer = (p: Page, result: unknown) => p.evaluate(`window.__starts.at(-1).answer(${json(result)})`);
  const toasts = (p: Page) => p.evaluate<unknown[]>('window.__store.getState().toasts');
  const start = (p: Page) => p.getByRole('button', { name: 'Start live session' });

  it('says why in Share, beside Start, and stays ready to try again', async () => {
    const p = await open();
    await start(p).click();
    await expect.poll(() => starts(p)).toBe(1);
    expect(await start(p).isDisabled()).toBe(true);
    // The main process says the run is starting, then that it ended, then answers the start.
    await setLive(p, starting);
    await p.getByRole('button', { name: 'Cancel' }).waitFor();
    await setLive(p, idle);
    await answer(p, { ok: false, message: MISMATCH });
    // Said in Share's start view, below the button that was pressed.
    const alert = p.locator('.share-popover .share-mode > .share-start ~ .share-error[role="alert"]');
    await expect.poll(() => alert.innerText()).toBe(MISMATCH);
    expect(await start(p).isEnabled()).toBe(true);
    expect(await toasts(p)).toEqual([]);

    // Trying again clears it while the next start runs, and a failure answered before the run's end is said too.
    await start(p).click();
    await expect.poll(() => starts(p)).toBe(2);
    expect(await alert.count()).toBe(0);
    await setLive(p, starting);
    await answer(p, { ok: false, message: 'The relay could not read a message from SiteOrigin Builder.' });
    await setLive(p, idle);
    await expect.poll(() => alert.innerText()).toBe('The relay could not read a message from SiteOrigin Builder.');
    expect(await start(p).isEnabled()).toBe(true);
    expect(await toasts(p)).toEqual([]);
  });

  it('keeps a start under way, and comes back to Live session to say it failed, when another way to share is looked at (#5313)', async () => {
    const p = await open();
    const tab = (name: string) => p.getByRole('tab', { name, exact: true });
    await start(p).click();
    await expect.poll(() => starts(p)).toBe(1);
    // Looked away and back before main says it is starting: Start is still the start under way, not a second one.
    await tab('Client review').click();
    await tab('Live session').click();
    expect(await start(p).isDisabled()).toBe(true);
    // Looked away when it fails, focus on that way's action: Live session comes back, the failure beside Start, and the
    // keyboard on its tab.
    await tab('Contributors').click();
    await p.getByRole('button', { name: 'Contributor links…' }).focus();
    await answer(p, { ok: false, message: MISMATCH });
    await expect.poll(() => tab('Live session').getAttribute('aria-selected')).toBe('true');
    await expect.poll(() => p.evaluate('document.activeElement?.textContent?.trim()')).toBe('Live session');
    await expect
      .poll(() => p.locator('.share-popover [role="tabpanel"]:not([hidden]) .share-error[role="alert"]').innerText())
      .toBe(MISMATCH);
    await expect.poll(() => start(p).isEnabled()).toBe(true);
    expect(await toasts(p)).toEqual([]);
  });

  it('lets the failure go with Share, and says one that comes after Share has closed as a toast', async () => {
    const p = await open();
    await start(p).click();
    await expect.poll(() => starts(p)).toBe(1);
    await answer(p, { ok: false, message: MISMATCH });
    await p.locator('.share-popover [role="alert"]').waitFor();
    await p.evaluate(`window.__store.setState({ shareOpen: false })`);
    await p.locator('.share-popover').waitFor({ state: 'detached' });
    await p.evaluate(`window.__store.setState({ shareOpen: true })`);
    await p.locator('.share-popover').waitFor();
    expect(await p.locator('.share-popover [role="alert"]').count()).toBe(0);

    await start(p).click();
    await expect.poll(() => starts(p)).toBe(2);
    await p.evaluate(`window.__store.setState({ shareOpen: false })`);
    await p.locator('.share-popover').waitFor({ state: 'detached' });
    await answer(p, { ok: false, message: MISMATCH });
    await expect.poll(() => toasts(p)).toEqual([expect.objectContaining({ kind: 'error', text: MISMATCH })]);
    expect(await p.evaluate('window.__store.getState().shareStartFailure')).toBeNull();
  });
});
