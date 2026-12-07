/**
 * Looking at a saved version's pages before restoring it (#4062), in History's Saved versions: from a version's row or
 * its review, a page of the version as it was saved, in a live frame of the preview server, with a choice of its pages,
 * a note that these are its pages as saved, not as they are now, and the way on to Restore or back to the list. Each page shown is let go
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

  const calls = () => page.evaluate<unknown[][]>('window.calls');
  /** Runs `script` in the editor's page: the fakes' switches (window.answer, hold, release, show, bump). */
  const run = (script: string) => page.evaluate(script);
  const view = () => page.getByTestId('version-view');
  const frame = () => view().locator('.version-view-frame');
  const foot = () => page.locator('#foot');
  const key = (n: number) => `k${String(n).padStart(23, '0')}`;
  const focused = () => page.evaluate<string | null>('document.activeElement?.textContent ?? null');
  /** The row and control that has focus in the list: `{version}:{action}`. */
  const focusedRow = () =>
    page.evaluate<string | null>(
      "(() => { const el = document.activeElement; const li = el?.closest('li[data-version]'); return li ? li.dataset.version + ':' + el.dataset.rowAction : null; })()"
    );

  it('shows a version’s Home as it was saved from its row, says it isn’t the site now, and changes nothing', async () => {
    await open();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    // Its heading takes focus, so what is shown is read out; the note says it is not the site as it is now.
    await expect.poll(focused).toBe('Before launch');
    await expect(view().textContent()).resolves.toContain(
      'These are this version’s pages as it saved them, not as they are now. Looking at them changes nothing.'
    );
    expect(await view().getByRole('heading', { name: 'Before launch' }).getAttribute('aria-describedby')).toBe(
      'version-view-when version-view-note'
    );
    expect(await calls()).toEqual([['prepare', 'v1', null, 'w1']]);
    const iframe = frame().locator('iframe');
    expect(await iframe.getAttribute('src')).toBe(`${DEV}/__siteorigin/component/${key(1)}/`);
    expect(await iframe.getAttribute('title')).toBe('“Home” as saved in “Before launch”');
    expect(await iframe.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    // Shown as visitors see it, at the canvas's width scaled to fit.
    const inside = page.frameLocator('.version-view-frame iframe');
    await expect.poll(() => inside.locator('body').getAttribute('data-mode')).toBe('preview');
    expect(await iframe.getAttribute('style')).toMatch(/width: 1280px;.*transform: scale\(0\.\d+\)/);
    // Its pages to choose from, Home first.
    const pick = view().getByRole('combobox', { name: 'Page' });
    expect(await pick.inputValue()).toBe('p_home');
    expect(await pick.locator('option').allTextContents()).toEqual(['Home (/)', 'About (/about/)']);
    // Edits made meanwhile change nothing of a saved version: nothing is prepared again.
    await run('window.bump(7)');
    await page.waitForTimeout(200);
    expect(await calls()).toEqual([['prepare', 'v1', null, 'w1']]);
    // The way on: to the list, or to Restore (its review).
    expect((await foot().getByRole('button').allTextContents()).map((t) => t.trim())).toEqual(['All saved versions', 'Restore…']);
  });

  it('shows another of its pages, letting go of the one shown before', async () => {
    await open();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await run('window.hold = true');
    await view().getByRole('combobox', { name: 'Page' }).selectOption('p_about');
    // While About is prepared, Home is gone, its frame first and then its files: nothing of it can come back under About.
    expect(await frame().getAttribute('data-state')).toBe('loading');
    expect(await frame().locator('iframe').count()).toBe(0);
    await expect(view().locator('.version-view-state').textContent()).resolves.toContain('Preparing the page as it was saved…');
    await expect.poll(calls).toEqual([
      ['prepare', 'v1', null, 'w1'],
      ['release', key(1)],
      ['prepare', 'v1', 'p_about', 'w1']
    ]);
    await run('window.release()');
    await expect.poll(() => frame().locator('iframe').getAttribute('src')).toBe(`${DEV}/__siteorigin/component/${key(2)}/`);
    expect((await calls()).length).toBe(3);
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
    await expect.poll(focusedRow).toBe('v1:view');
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

  it('says why a page can’t be shown, keeps the version’s other pages to choose from, and tries again', async () => {
    await open();
    await run(
      "window.answer = { ok: false, message: '“Starting version” can’t be shown: it is damaged.', pages: [{ id: 'p_home', title: 'Home', route: '/' }, { id: 'p_about', title: 'About', route: '/about/' }], pageId: 'p_home' }"
    );
    await page.getByRole('button', { name: 'View “Starting version” as it was saved' }).click();
    await expect(view().getByRole('alert').textContent()).resolves.toContain('“Starting version” can’t be shown: it is damaged.');
    expect(await frame().getAttribute('data-state')).toBe('problem');
    expect(await frame().locator('iframe').count()).toBe(0);
    expect(await calls()).toEqual([['prepare', 'v2', null, 'w1']]);
    // Its pages are offered all the same.
    const pick = view().getByRole('combobox', { name: 'Page' });
    expect(await pick.isEnabled()).toBe(true);
    expect(await pick.inputValue()).toBe('p_home');
    // Asked again, the same page is prepared afresh, and shown once it can be.
    await run('window.answer = null');
    await view().getByRole('button', { name: 'Try again' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    expect(await calls()).toEqual([
      ['prepare', 'v2', null, 'w1'],
      ['prepare', 'v2', null, 'w1']
    ]);
    expect(await view().getByRole('alert').count()).toBe(0);
  });

  it('shows the page with a note when a part of it couldn’t be shown, and nothing when the page couldn’t', async () => {
    await open();
    const frameSaying = (preview: string) =>
      page.route(`${DEV}/**`, (route) =>
        route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: FRAME.replace("{ key: location.pathname.split('/')[3], mounted: true }", preview)
        })
      );
    await frameSaying("{ key: location.pathname.split('/')[3], mounted: false, noted: true, error: 'Invalid URL' }");
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await expect(view().locator('.version-view-partial').textContent()).resolves.toContain(
      'Part of this page couldn’t be shown as it was saved, and shows a note in its place: Invalid URL'
    );
    // A page that never got on the frame is said, and not shown.
    await frameSaying("{ key: location.pathname.split('/')[3], mounted: false, error: 'Boom' }");
    await view().getByRole('combobox', { name: 'Page' }).selectOption('p_about');
    await expect(view().getByRole('alert').textContent()).resolves.toContain('The page could not be shown: Boom');
    expect(await frame().locator('iframe').getAttribute('style')).toContain('visibility: hidden');
    expect(await view().locator('.version-view-partial').count()).toBe(0);
  });

  it('shows nothing a frame says is ready for another preview than the page prepared for it', async () => {
    await open();
    await page.route(`${DEV}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: FRAME.replace("key: location.pathname.split('/')[3]", "key: 'k" + '9'.repeat(23) + "'")
      })
    );
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().locator('iframe').waitFor({ state: 'attached' });
    await page.waitForTimeout(400);
    expect(await frame().getAttribute('data-state')).toBe('loading');
    expect(await frame().locator('iframe').getAttribute('style')).toContain('visibility: hidden');
  });

  it('prepares nothing while its tab is put away, and shows the page again when it is back', async () => {
    await open();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await run('window.show(false)');
    await expect.poll(calls).toEqual([
      ['prepare', 'v1', null, 'w1'],
      ['release', key(1)]
    ]);
    expect(await frame().locator('iframe').count()).toBe(0);
    await run('window.show(true)');
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    expect((await calls()).at(-1)).toEqual(['prepare', 'v1', null, 'w1']);
  });

  it('lets go of a page prepared after its tab was put away, and shows nothing of it', async () => {
    await open();
    await run('window.hold = true');
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await expect.poll(calls).toEqual([['prepare', 'v1', null, 'w1']]);
    await run('window.show(false)');
    await run('window.release()');
    await expect.poll(calls).toEqual([
      ['prepare', 'v1', null, 'w1'],
      ['release', key(1)]
    ]);
    expect(await frame().locator('iframe').count()).toBe(0);
  });
});
