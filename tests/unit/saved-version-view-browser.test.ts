/**
 * Looking at a saved version's pages before restoring it (#4062), in History's Saved versions: from a version's row or
 * its review, a page of the version as it was saved, in a live frame of the preview server, with a choice of its pages,
 * a note that it is not the site as it is now, and the way on to Restore or back to the list. Each page shown is let go
 * of once it no longer is, and nothing is prepared while the tab is put away or because the project moved on. The real
 * panel, store and styles in a real browser; the main process and the preview server are stand-ins.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { listThemes } from '@catalogue/index';
// The panels are bundled from a string below, which Vitest's import graph can't see: these let a change pick this test.
import '../../src/renderer/src/panels/SavedVersions.tsx?raw';
import '../../src/renderer/src/panels/SavedVersionView.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://saved-version-view.test';
const DEV = 'http://preview.saved-version-view.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  `import ${renderer('panels/Dialogs.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SavedVersionsPanel } from ${renderer('panels/SavedVersions')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  "const snapshot = (revision) => ({ workspaceKey: 'w1', revision, state: window.__project, conflicts: [], diagnostics: [], versions: window.__versions });",
  `flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(1), runtime: { state: 'ready', url: ${JSON.stringify(DEV)} }, viewport: 1280 }));`,
  "const root = createRoot(document.getElementById('root'));",
  "window.show = (active) => flushSync(() => root.render(h('div', { style: { width: 1000, height: 760, display: 'flex', flexDirection: 'column' } }, h(SavedVersionsPanel, { active, foot: document.getElementById('foot'), onBusy: () => {} }))));",
  'window.bump = (revision) => flushSync(() => useStore.setState({ snapshot: snapshot(revision) }));',
  'window.show(true);'
].join('\n');

/** The main process: saved versions' pages prepared under keys of their own, every call recorded. */
const BRIDGE = `
  window.calls = [];
  window.answer = null;
  const pages = [{ id: 'p_home', title: 'Home', route: '/' }, { id: 'p_about', title: 'About', route: '/about/' }];
  let made = 0;
  const project = {
    prepareSavedVersionPage: async (id, pageId, key) => {
      window.calls.push(['prepare', id, pageId, key]);
      if (window.hold) await new Promise((r) => (window.release = r));
      if (window.answer) return window.answer;
      const k = 'k' + String(++made).padStart(23, '0');
      return { ok: true, key: k, path: '/__siteorigin/component/' + k + '/', pageId: pageId ?? 'p_home', pages };
    },
    releaseComponentPreview: async (key) => void window.calls.push(['release', key]),
    reviewVersion: (id) => (window.calls.push(['review', id]), new Promise(() => {}))
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) =>
      key === 'then' || typeof key === 'symbol'
        ? undefined
        : path === 'project' && key in project
          ? project[key]
          : any(path ? path + '.' + key : key),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

/** A prepared page on the preview server: it says it is ready as the bridge does, and shows the mode it is put in. */
const FRAME = `<!doctype html><meta charset="utf-8"><body><h1>Saved page</h1><script>
  addEventListener('message', (e) => { if (e.data && e.data.type === 'mode') document.body.dataset.mode = e.data.payload.mode; });
  parent.postMessage({ protocolVersion: 1, sessionId: window.name, type: 'ready', navigationId: 'doc.0', revision: 0,
    payload: { path: location.pathname, preview: { key: location.pathname.split('/')[3], mounted: true } } }, '*');
</script></body>`;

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
        name: 'saved-version-view',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panel did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

describe.skipIf(!browserInstalled)('looking at a saved version’s pages (#4062)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = createStarterState('blank', 'Saved views', false);
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const versions = {
    list: [
      { id: 'v1', name: 'Before launch', time: '2026-11-20T09:00:00.000Z', auto: false, pages: 2, bytes: 1000, missing: [] },
      { id: 'v2', name: 'Starting version', time: '2026-11-18T09:00:00.000Z', auto: true, pages: 1, bytes: 900, missing: [] }
    ]
  };

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  async function open() {
    const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${DEV}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: FRAME }));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><div id="foot"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__versions = ${json(versions)}; window.__packs = ${json(listThemes())};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.versions-list li').first().waitFor();
  }

  const calls = () => page.evaluate(() => (window as unknown as { calls: unknown[][] }).calls);
  const view = () => page.getByTestId('version-view');
  const frame = () => view().locator('.version-view-frame');
  const foot = () => page.locator('#foot');
  const key = (n: number) => `k${String(n).padStart(23, '0')}`;
  const focused = () => page.evaluate(() => document.activeElement?.textContent ?? document.activeElement?.getAttribute('aria-label'));

  it('shows a version’s Home as it was saved from its row, says it isn’t the site now, and changes nothing', async () => {
    await open();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    // Its heading takes focus, so what is shown is read out; the note says it is not the site as it is now.
    await expect.poll(focused).toBe('Before launch');
    await expect(view().textContent()).resolves.toContain('This is the site as this version saved it, not as it is now.');
    expect(await calls()).toEqual([['prepare', 'v1', null, 'w1']]);
    const iframe = frame().locator('iframe');
    expect(await iframe.getAttribute('src')).toBe(`${DEV}/__siteorigin/component/${key(1)}/`);
    expect(await iframe.getAttribute('title')).toBe('“Home” as saved in “Before launch”');
    expect(await iframe.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    // Shown as visitors see it, at the canvas's width scaled to fit.
    const inside = page.frameLocator('.version-view-frame iframe');
    await expect.poll(() => inside.locator('body').getAttribute('data-mode')).toBe('preview');
    expect(await iframe.evaluate((el) => (el as HTMLElement).style.width)).toBe('1280px');
    expect(await iframe.evaluate((el) => (el as HTMLElement).style.transform)).toMatch(/^scale\(0\.\d+\)$/);
    // Its pages to choose from, Home first.
    const pick = view().getByRole('combobox', { name: 'Page' });
    expect(await pick.inputValue()).toBe('p_home');
    expect(await pick.locator('option').allTextContents()).toEqual(['Home (/)', 'About (/about/)']);
    // Edits made meanwhile change nothing of a saved version: nothing is prepared again.
    await page.evaluate(() => (window as unknown as { bump: (r: number) => void }).bump(7));
    await page.waitForTimeout(200);
    expect(await calls()).toEqual([['prepare', 'v1', null, 'w1']]);
    // The way on: to the list, or to Restore (its review).
    expect((await foot().getByRole('button').allTextContents()).map((t) => t.trim())).toEqual(['All saved versions', 'Restore…']);
  });

  it('shows another of its pages, letting go of the one shown before', async () => {
    await open();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await page.evaluate(() => ((window as unknown as { hold: boolean }).hold = true));
    await view().getByRole('combobox', { name: 'Page' }).selectOption('p_about');
    // While About is prepared, Home is no longer shown as the page the list names.
    expect(await frame().getAttribute('data-state')).toBe('loading');
    expect(
      await frame()
        .locator('iframe')
        .evaluate((el) => getComputedStyle(el).visibility)
    ).toBe('hidden');
    await expect(view().locator('.version-view-state').textContent()).resolves.toContain('Preparing the page as it was saved…');
    await page.evaluate(() => (window as unknown as { release: () => void }).release());
    await expect.poll(() => frame().locator('iframe').getAttribute('src')).toBe(`${DEV}/__siteorigin/component/${key(2)}/`);
    expect(await calls()).toEqual([
      ['prepare', 'v1', null, 'w1'],
      ['prepare', 'v1', 'p_about', 'w1'],
      ['release', key(1)]
    ]);
    expect(await frame().locator('iframe').getAttribute('title')).toBe('“About” as saved in “Before launch”');
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
  });

  it('leads on to Restore’s review, back to the pages from there, and back to the list, letting go of each page', async () => {
    await open();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await foot().getByRole('button', { name: 'Restore…' }).click();
    await page.getByTestId('version-review').waitFor();
    expect(await view().count()).toBe(0);
    // The page shown is let go of as the review opens (in either order with the review's own call).
    const reviewed = async () => [
      (await calls())[0],
      ...(await calls())
        .slice(1, 3)
        .map((c) => JSON.stringify(c))
        .sort(),
      ...(await calls()).slice(3)
    ];
    await expect
      .poll(reviewed)
      .toEqual([['prepare', 'v1', null, 'w1'], JSON.stringify(['release', key(1)]), JSON.stringify(['review', 'v1'])]);
    // From the review, its pages again; and from them, the list, with focus on the View that opened them.
    await foot().getByRole('button', { name: 'View pages' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await expect.poll(focused).toBe('Before launch');
    await foot().getByRole('button', { name: 'All saved versions' }).click();
    await page.locator('.versions-list').waitFor();
    await expect.poll(focused).toBe('View');
    await expect
      .poll(reviewed)
      .toEqual([
        ['prepare', 'v1', null, 'w1'],
        JSON.stringify(['release', key(1)]),
        JSON.stringify(['review', 'v1']),
        ['prepare', 'v1', null, 'w1'],
        ['release', key(2)]
      ]);
  });

  it('says why a page can’t be shown', async () => {
    await open();
    await page.evaluate(() => {
      (window as unknown as { answer: unknown }).answer = { ok: false, message: '“Starting version” can’t be shown: it is damaged.' };
    });
    await page.getByRole('button', { name: 'View “Starting version” as it was saved' }).click();
    await expect(view().getByRole('alert').textContent()).resolves.toContain('“Starting version” can’t be shown: it is damaged.');
    expect(await frame().locator('iframe').count()).toBe(0);
  });

  it('prepares nothing while its tab is put away, and shows the page again when it is back', async () => {
    await open();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await page.evaluate(() => (window as unknown as { show: (a: boolean) => void }).show(false));
    await expect.poll(calls).toEqual([
      ['prepare', 'v1', null, 'w1'],
      ['release', key(1)]
    ]);
    expect(await frame().locator('iframe').count()).toBe(0);
    await page.evaluate(() => (window as unknown as { show: (a: boolean) => void }).show(true));
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    expect((await calls()).at(-1)).toEqual(['prepare', 'v1', null, 'w1']);
  });
});
