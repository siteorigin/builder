/**
 * The toolbar's page switcher names what the canvas shows (#1110): while a collection's entry layout or index layout
 * is open it names the layout, with no home glyph and no page checked in its menu, and names the page again once the
 * layout is left. Its Mode switch offers Edit and Preview only, and the canvas's controls show only while the canvas
 * does (#2887). Its left end reads App › Project › Page, each its own menu, and the SEO view and Content name
 * themselves where the page list was (#2888). The real toolbar and store run in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { hoverTip } from './app-tip';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://toolbar-place.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Toolbar } from ${renderer('panels/Toolbar')};`,
  `import { setState, useStore } from ${renderer('store')};`,
  `import { setShownPageReturn } from ${renderer('lib/actions')};`,
  `import { followEditorLocale, setEditorLocale } from ${renderer('lib/i18n')};`,
  'followEditorLocale();',
  'window.setLocale = setEditorLocale;',
  // The canvas's part, which takes the frame back to the page the editor shows.
  'window.returns = 0;',
  'setShownPageReturn(() => { window.returns++; useStore.setState({ sitePreviewAt: null }); });',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], history: { canUndo: false, canRedo: false } }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Toolbar)));",
  'window.__store = useStore;',
  // As the editor's own panels change it, so the panel before the SEO view is remembered.
  'window.storeSet = (patch) => flushSync(() => setState(patch));',
  'window.set = (patch) => flushSync(() => useStore.setState(patch));',
  'window.current = () => useStore.getState().snapshot;'
].join('\n');

/** The preload bridge: every call answers nothing, and is recorded. */
const BRIDGE = `
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (window.calls.push([path, ...args]), any(''))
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
        name: 'toolbar-place',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The toolbar did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Toolbar place name (#1110)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = applyOperations(createStarterState('business', 'Test Studio', false), [
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_one',
      title: 'First post',
      publishedAt: '2026-01-12',
      draft: false,
      body: ['Hello.']
    },
    { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' }
  ]).state;
  const home = state.pages[state.site.homePageId].title;
  const name = state.collections.posts.settings.name;
  const project = JSON.stringify(state).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 1440, height: 800 } })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.toolbar-page').waitFor();
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const set = (patch: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as unknown as { set: (p: unknown) => void }).set(p), patch);
  const place = () => page.locator('.toolbar-page .page').innerText();
  const homeGlyphs = () => page.locator('.toolbar-page .page .lucide-house').count();

  it.each([
    ['entry layout', { collectionId: 'posts', entryId: 'en_one' }, `${name} layout`],
    ['entry layout shown on no entry', { collectionId: 'posts', entryId: null }, `${name} layout`],
    ['index layout', { collectionId: 'posts', entryId: null, archive: true }, `${name} index layout`]
  ])('names the open %s, then the page again on leaving it', async (_, templateMode, title) => {
    expect(await place()).toBe(home);
    expect(await homeGlyphs()).toBe(1);
    await set({ templateMode });
    expect(await place()).toBe(title);
    expect(await homeGlyphs()).toBe(0);
    expect(await page.locator('.toolbar-page').getAttribute('title')).toBeNull();
    // The name shows in the bar whole, so the tooltip says what the control does rather than repeat it.
    expect(await hoverTip(page, page.locator('.toolbar-page'))).toEqual({ name: null, keys: [], state: 'Switch page' });
    expect(await page.getByRole('button', { name: new RegExp(`${title}$`) }).count()).toBe(1);
    await set({ templateMode: null });
    expect(await place()).toBe(home);
    expect(await homeGlyphs()).toBe(1);
  });

  it('marks Publish by the last publish to the bound target once there is one, else by the last export (#2649)', async () => {
    const button = page.locator('.toolbar .export-btn');
    const patch = (fields: Record<string, unknown>) =>
      page.evaluate((f) => {
        const w = globalThis as unknown as { set: (p: unknown) => void; current: () => Record<string, unknown> };
        w.set({ snapshot: { ...w.current(), ...f } });
      }, fields);
    const status = (state: string, publishedAt?: string) => ({
      state,
      by: 'host',
      host: 'Netlify',
      site: 'books.example',
      address: 'https://books.example/',
      ...(publishedAt ? { publishedAt } : {})
    });
    const exported = {
      exportedAt: '2026-09-14T10:42:00.000Z',
      path: '/exports/site',
      format: 'folder',
      pages: [],
      entries: [],
      shared: [{ kind: 'header' }]
    };
    const AT = '2026-09-15T09:00:00.000Z';
    expect(await page.getByTestId('publish-state').count()).toBe(0);

    // Nothing published to it yet: the export is still the measure.
    await patch({ publishStatus: status('never'), unexported: exported });
    expect(await page.getByTestId('publish-state').getAttribute('data-state')).toBe('never');
    expect(await page.getByTestId('publish-state').getAttribute('title')).toBeNull();
    expect(await page.getByTestId('publish-state').getAttribute('aria-label')).toContain(
      'Not published yet. Netlify: https://books.example/.'
    );
    expect((await hoverTip(page, page.getByTestId('publish-state'))).name).toContain('Not published yet. Netlify: https://books.example/.');
    // The state beside it says where the site stands: the button doesn't say it again, in words or with a dot.
    expect(await button.getAttribute('aria-description')).toBe('Publish your website');

    // Published since: what the export left out no longer counts.
    await patch({ publishStatus: status('live', AT) });
    expect(await page.getByTestId('publish-state').getAttribute('aria-label')).toMatch(
      /^Live\. Netlify: https:\/\/books\.example\/\. Last published /
    );
    expect(await button.getAttribute('data-unexported')).toBeNull();

    await patch({ publishStatus: status('changes', AT), unexported: null });
    expect(await button.getAttribute('aria-description')).toBe('Publish your website');

    await patch({
      publishStatus: { ...status('changes', AT), by: 'git', host: 'Git', branch: 'main', address: 'https://git.example/site.git' },
      unexported: null
    });
    expect(await page.getByTestId('publish-state').getAttribute('aria-label')).toContain(
      'Git repository https://git.example/site.git, branch main, which your host builds from.'
    );
    expect(await button.getAttribute('aria-description')).toBe('Publish your website');
    expect(await button.locator('.export-unexported-dot').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Publish', exact: true }).count()).toBe(1);
  });

  it('marks Publish while the website has changes its last export left out, keeping its name (#2137, #2497)', async () => {
    const button = page.locator('.toolbar .export-btn');
    expect(await button.getAttribute('data-unexported')).toBeNull();
    expect(await button.locator('.export-unexported-dot').count()).toBe(0);
    await page.evaluate(() => {
      const w = globalThis as unknown as { set: (p: unknown) => void; current: () => Record<string, unknown> };
      w.set({
        snapshot: {
          ...w.current(),
          unexported: {
            exportedAt: '2026-09-14T10:42:00.000Z',
            path: '/exports/site',
            format: 'folder',
            pages: [{ id: 'pg_home', title: 'Home' }],
            entries: [],
            shared: []
          }
        }
      });
    });
    expect(await button.getAttribute('data-unexported')).toBe('true');
    expect(await button.locator('.export-unexported-dot').count()).toBe(1);
    expect(await button.getAttribute('title')).toBeNull();
    expect(await hoverTip(page, button)).toEqual({
      name: null,
      keys: ['⌘E'],
      state: 'Publish your website\nWebsite changes not exported yet'
    });
    expect(await button.getAttribute('aria-description')).toBe('Publish your website\nWebsite changes not exported yet');
    expect(await page.getByRole('button', { name: 'Publish', exact: true }).count()).toBe(1);
    await page.evaluate(() => {
      const w = globalThis as unknown as { set: (p: unknown) => void; current: () => Record<string, unknown> };
      w.set({ snapshot: { ...w.current(), unexported: null } });
    });
    expect(await button.locator('.export-unexported-dot').count()).toBe(0);
    expect(await button.getAttribute('data-unexported')).toBeNull();
    expect(await hoverTip(page, button)).toEqual({ name: null, keys: ['⌘E'], state: 'Publish your website' });
    expect(await button.getAttribute('aria-description')).toBe('Publish your website');
  });

  it('names what covers a layout: the SEO view, a post previewed, or a component edited everywhere', async () => {
    await set({ templateMode: { collectionId: 'posts', entryId: 'en_one' } });
    await set({ leftTab: 'seo' });
    expect(await place()).toBe('SEO');
    await set({
      leftTab: 'posts',
      postView: 'preview',
      mode: 'preview',
      post: { collectionId: 'posts', entryId: 'en_one' },
      postPreviewAt: null
    });
    expect(await place()).toBe('First post');
    const [definitionId, definition] = Object.entries(state.components)[0];
    await set({ leftTab: 'layers', mode: 'edit', definitionMode: { definitionId, returnPageId: state.site.homePageId } });
    expect(await place()).toBe(definition.name);
    // Preview alone, as a visitor following a link to an entry sees it, names the layout.
    await set({ definitionMode: null, mode: 'preview', postView: 'write', post: null });
    expect(await place()).toBe(`${name} layout`);
  });

  // The canvas's own controls (#2887): the width presets and field, preview colors, zoom and the Mode switch.
  const mode = () => page.getByRole('radiogroup', { name: 'Mode', exact: true });
  const modeNames = async () => Promise.all((await mode().getByRole('radio').all()).map((r) => r.getAttribute('aria-label')));
  const canvasControls = async () => ({
    mode: await mode().count(),
    presets: await page.getByRole('radiogroup', { name: 'Preview width' }).count(),
    width: await page.getByLabel('Preview width in pixels').count(),
    zoom: await page.locator('.toolbar .zoom-btn').count(),
    colors: await page.locator('.toolbar .scheme-btn').count()
  });
  // Two palettes, so the toolbar offers Preview colors too.
  const dualPalette = () =>
    set({
      snapshot: {
        state: { ...state, tokens: { ...state.tokens, colorSchemeMode: 'toggle' } },
        revision: 1,
        workspaceKey: 'w1',
        conflicts: [],
        history: { canUndo: false, canRedo: false }
      }
    });
  const guest = (role: 'collaborator' | 'copy-editor' | 'viewer') =>
    set({
      remote: {
        phase: 'admitted',
        joinId: 'j1',
        relayUrl: 'https://relay.test',
        roomId: 'r1',
        displayName: 'Guest',
        hostConnected: true,
        reconnecting: false,
        guestId: 'g1',
        role,
        projectName: 'Host project',
        guestExpiresAt: null,
        sessionExpiresAt: null,
        relayClockOffsetMs: 0,
        hostRuntime: 'ready',
        previewRevision: 1,
        previewUrl: null,
        previewProblem: null,
        tooLarge: false,
        participants: []
      },
      snapshot: { state, revision: 1, workspaceKey: 'remote:j1', conflicts: [], history: { canUndo: false, canRedo: false } }
    });

  it('offers Edit and Preview as the only modes, at every width and for every guest role (#2887)', async () => {
    const radio = (name: string) => mode().getByRole('radio', { name, exact: true });
    const checked = () => mode().locator('[aria-checked="true"]').getAttribute('aria-label');
    const store = () =>
      page.evaluate(() =>
        (globalThis as unknown as { __store: { getState: () => { leftTab: string | null; mode: string } } }).__store.getState()
      );
    for (const width of [1440, 1200, 1000]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await modeNames(), `at ${width}px`).toEqual(['Edit', 'Preview']);
    }
    await page.setViewportSize({ width: 1440, height: 800 });
    expect(await checked()).toBe('Edit');
    await radio('Preview').click();
    // Preview puts the sidebar away for the canvas, and Edit gives it back (#4051).
    expect(await store()).toMatchObject({ leftTab: null, mode: 'preview' });
    expect(await checked()).toBe('Preview');
    // One radio group: one tab stop, and the arrow keys step between the two and wrap.
    await radio('Preview').focus();
    await page.keyboard.press('ArrowRight');
    expect(await store()).toMatchObject({ leftTab: 'layers', mode: 'edit' });
    await page.keyboard.press('ArrowLeft');
    expect(await store()).toMatchObject({ leftTab: null, mode: 'preview' });
    for (const role of ['collaborator', 'copy-editor', 'viewer'] as const) {
      await guest(role);
      for (const width of [1600, 1200, 1000]) {
        await page.setViewportSize({ width, height: 800 });
        expect(await modeNames(), `${role} at ${width}px`).toEqual(['Edit', 'Preview']);
      }
    }
  });

  it('takes the canvas’s controls away while the SEO view or the post writer covers it, and back for an entry previewed (#2887)', async () => {
    await dualPalette();
    const all = { mode: 1, presets: 1, width: 1, zoom: 1, colors: 1 };
    const none = { mode: 0, presets: 0, width: 0, zoom: 0, colors: 0 };
    expect(await canvasControls()).toEqual(all);
    await set({ leftTab: 'seo' });
    expect(await canvasControls(), 'the SEO view').toEqual(none);
    await set({ leftTab: 'layers' });
    expect(await canvasControls(), 'the canvas again').toEqual(all);
    const post = { collectionId: 'posts', entryId: 'en_one' };
    await set({ leftTab: 'posts', post, postView: 'write', mode: 'edit' });
    expect(await canvasControls(), 'the post writer').toEqual(none);
    // A Preview already chosen on another panel changes nothing while the writer is in front.
    await set({ mode: 'preview' });
    expect(await canvasControls(), 'the post writer, in Preview').toEqual(none);
    await set({ postView: 'preview', postPreviewAt: null });
    expect(await canvasControls(), 'the entry previewed in the site').toEqual(all);
    expect(await mode().locator('[aria-checked="true"]').getAttribute('aria-label')).toBe('Preview');
    // The SEO view over the entry's preview covers it too.
    await set({ leftTab: 'seo' });
    expect(await canvasControls(), 'the SEO view over the preview').toEqual(none);
  });

  it('takes the canvas’s controls away while Assets is widened over it, and back as Assets goes back to the sidebar (#5228)', async () => {
    await dualPalette();
    const all = { mode: 1, presets: 1, width: 1, zoom: 1, colors: 1 };
    const none = { mode: 0, presets: 0, width: 0, zoom: 0, colors: 0 };
    await set({ leftTab: 'assets', assetsExpanded: 'w1' });
    expect(await canvasControls(), 'Assets widened').toEqual(none);
    // The page switcher stays: choosing a page puts Assets back and shows it.
    expect(await page.locator('.toolbar-page .page').count()).toBe(1);
    await set({ assetsExpanded: null });
    expect(await canvasControls(), 'Assets in the sidebar').toEqual(all);
    // Widened in another project's opening, it covers nothing here.
    await set({ assetsExpanded: 'w2' });
    expect(await canvasControls(), 'another opening').toEqual(all);
  });

  it('drops the combined Zoom menu from a narrow window while the canvas is covered, App settings being in the App menu (#2887, #2888)', async () => {
    await dualPalette();
    await page.setViewportSize({ width: 1000, height: 800 });
    // A narrow window puts Preview colors into Zoom's menu.
    const more = page.getByRole('button', { name: /^Zoom: .*; preview colors: / });
    const rows = () => page.locator('[role="menu"]').innerText();
    await more.click();
    expect(await rows()).toMatch(/Zoom[\s\S]*Fit to window[\s\S]*Preview colors[\s\S]*Dark colors/);
    expect(await rows()).not.toMatch(/Settings/);
    await page.keyboard.press('Escape');
    const post = { collectionId: 'posts', entryId: 'en_one' };
    for (const [cover, patch] of [
      ['the SEO view', { leftTab: 'seo' }],
      ['the post writer', { leftTab: 'posts', post, postView: 'write', mode: 'edit' }]
    ] as const) {
      await set(patch);
      expect(await more.count(), cover).toBe(0);
      await set({ leftTab: 'layers' });
    }
    // An entry previewed in the site shows the canvas, and Zoom's menu has its zoom and colors again.
    await set({ leftTab: 'posts', post, postView: 'preview', mode: 'preview', postPreviewAt: null });
    await more.click();
    expect(await rows()).toMatch(/Fit to window[\s\S]*Dark colors/);
  });

  it('closes an open Zoom menu and moves focus to the crumbs when the canvas is covered under it (#2887)', async () => {
    const zoom = page.locator('.toolbar .zoom-btn');
    await zoom.click();
    await page.locator('[role="menu"]').waitFor();
    await set({ leftTab: 'seo' });
    await page.locator('[role="menu"]').waitFor({ state: 'detached' });
    await set({ leftTab: 'layers' });
    // A keyboard user in the width field lands on the Project menu when the field goes (the SEO view's name is text),
    // not on the page's body.
    await page.getByLabel('Preview width in pixels').focus();
    await set({ leftTab: 'seo' });
    expect(await page.evaluate('document.activeElement?.className')).toContain('toolbar-project');
  });

  it('follows the collection being renamed, and goes back to the page when the collection is gone', async () => {
    await set({ templateMode: { collectionId: 'posts', entryId: 'en_one' } });
    const snapshot = (next: typeof state) =>
      set({ snapshot: { state: next, revision: 2, workspaceKey: 'w1', conflicts: [], history: { canUndo: false, canRedo: false } } });
    await snapshot({
      ...state,
      collections: { posts: { ...state.collections.posts, settings: { ...state.collections.posts.settings, name: 'Journal' } } }
    });
    expect(await place()).toBe('Journal layout');
    await snapshot({ ...state, collections: {} });
    expect(await place()).toBe(home);
    expect(await homeGlyphs()).toBe(1);
  });

  // Whether the first run of text is drawn left of the second, inside the element the selector names.
  const drawnBefore = (selector: string, first: string, second: string) =>
    page.evaluate<boolean>(`(() => {
      const box = document.querySelector(${JSON.stringify(selector)});
      const left = (run) => {
        const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          const at = node.textContent.indexOf(run);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + run.length);
          return range.getBoundingClientRect().left;
        }
        throw new Error(run + ' is not there');
      };
      return left(${JSON.stringify(first)}) < left(${JSON.stringify(second)});
    })()`);

  it.each(['en', 'ar'])('reads a page title its own way and its address left to right in the %s editor (#6082)', async (locale) => {
    const [, dated, arabic] = state.site.pageOrder;
    const next = structuredClone(state);
    next.pages[dated].title = 'Write for us!';
    next.pages[dated].route = '/2027/submissions/writing/';
    next.pages[arabic].title = 'زوروا A2!';
    next.pages[arabic].language = 'ar-EG';
    // Two neighbouring right-to-left segments, which one left-to-right run alone would swap.
    next.pages[arabic].route = '/مدونة/اخبار/';
    await set({
      pageId: arabic,
      snapshot: { state: next, revision: 2, workspaceKey: 'w1', conflicts: [], history: { canUndo: false, canRedo: false } }
    });
    await page.evaluate((l) => (globalThis as unknown as { setLocale: (l: string) => Promise<void> }).setLocale(l), locale);
    await page.waitForFunction(`document.documentElement.dir === '${locale === 'ar' ? 'rtl' : 'ltr'}'`);
    const name = page.locator('.toolbar-page .page .ellipsis');
    expect([await name.getAttribute('lang'), await name.getAttribute('dir')]).toEqual(['ar-EG', 'rtl']);
    // Right to left: the exclamation mark ends the title on its left.
    expect(await drawnBefore('.toolbar-page .page .ellipsis', '!', 'A2')).toBe(true);
    await page.locator('.toolbar-page').click();
    await page.locator('[role="menu"]').waitFor();
    expect(await drawnBefore('[role="menu"] [aria-checked="true"] .grow', '!', 'A2')).toBe(true);
    expect(await page.locator('[role="menu"] [aria-checked="true"] .grow bdi').getAttribute('lang')).toBe('ar-EG');
    // Left to right in either editor: the exclamation mark ends the English title on its right.
    expect(await drawnBefore('[role="menu"]', 'Write', '!')).toBe(true);
    expect(await drawnBefore('[role="menu"]', '2027', 'submissions')).toBe(true);
    expect(await drawnBefore('[role="menu"]', 'مدونة', 'اخبار')).toBe(true);
  });

  it('checks no page in the menu while a layout is open', async () => {
    const checked = page.locator('[role="menu"] [role="menuitemradio"][aria-checked="true"]');
    await set({ templateMode: { collectionId: 'posts', entryId: 'en_one' } });
    await page.locator('.toolbar-page').click();
    await page.locator('[role="menu"]').waitFor();
    expect(await checked.count()).toBe(0);
    // The open menu follows the layout being left.
    await set({ templateMode: null });
    expect(await checked.count()).toBe(1);
  });
  // ---- App › Project › Page (#2888) ----
  // Each row's label, without the line under it that says what it means.
  const menuRows = async () =>
    (await page.locator('[role="menu"] [role^="menuitem"] :is(.grow:not(.menu-text), .menu-text > :first-child)').allInnerTexts()).map(
      (t) => t.trim()
    );
  const openMenu = async (trigger: ReturnType<Page['locator']>) => {
    await trigger.click();
    await page.locator('[role="menu"]').waitFor();
    return menuRows();
  };
  const closeMenu = async () => {
    await page.keyboard.press('Escape');
    await page.locator('[role="menu"]').waitFor({ state: 'detached' });
  };
  const focusedClass = () => page.evaluate<string>("document.activeElement?.className ?? ''");
  const guestShell = (role: 'collaborator' | 'copy-editor' | 'viewer', readOnly = false) =>
    set({
      remote: {
        phase: 'admitted',
        joinId: 'j1',
        relayUrl: 'https://relay.test',
        roomId: 'r1',
        displayName: 'Guest',
        hostConnected: true,
        reconnecting: false,
        guestId: 'g1',
        role,
        projectName: 'Host project',
        guestExpiresAt: null,
        sessionExpiresAt: null,
        relayClockOffsetMs: 0,
        hostRuntime: 'ready',
        previewRevision: 1,
        previewUrl: null,
        previewProblem: null,
        tooLarge: false,
        participants: []
      },
      snapshot: {
        state,
        revision: 1,
        workspaceKey: 'remote:j1',
        conflicts: [],
        history: { canUndo: false, canRedo: false },
        ...(readOnly ? { readOnly: { reason: 'The host paused editing.' } } : {})
      }
    });
  const mark = () => page.locator('.toolbar-mark');
  const projectMenu = () => page.locator('button.toolbar-project');
  const pageMenu = () => page.locator('button.toolbar-page');
  const pages = [...state.site.pageOrder.map((id) => state.pages[id].title), 'Posts'];

  it('reads App › Project › Page, each its own menu with its own items, and no Settings gear (#2888)', async () => {
    expect(await mark().getAttribute('aria-label')).toBe('App');
    // The project's full name is in its tooltip only when the trigger shortens it; shown whole, the tooltip says what it holds.
    expect(await hoverTip(page, projectMenu())).toEqual({
      name: null,
      keys: [],
      state: 'Home page, project folder, versions and Close project'
    });
    expect(await openMenu(mark())).toEqual([
      'All projects',
      'New project…',
      'Browse themes',
      'Open project…',
      'Import…',
      'Join live session…',
      'App settings…',
      'Keyboard shortcuts'
    ]);
    await closeMenu();
    expect(await openMenu(projectMenu())).toEqual([
      'Home',
      'Show project folder',
      'Duplicate project…',
      'Rename project…',
      'Version history…',
      'Save version…',
      'View as: Author',
      'Lock design…',
      'Close project'
    ]);
    // It opens on Home with its house (#3313), not on the name its trigger shows, and every row is one line with no
    // heading (#6138): View as's roles open beside their row.
    expect(await page.locator('[role="menu"] .menu-label').count()).toBe(0);
    expect(await page.locator('[role="menu"] .menu-desc').count()).toBe(0);
    expect(await page.locator('[role="menu"] [role^="menuitem"]').first().locator('.lucide-house').count()).toBe(1);
    await closeMenu();
    expect(await openMenu(pageMenu())).toEqual([...pages, 'Add page…']);
    expect(await page.locator('[role="menu"] [role="menuitemradio"][aria-checked="true"] .grow').innerText()).toBe(home);
    await closeMenu();
    expect(await page.getByRole('button', { name: 'Settings', exact: true }).count()).toBe(0);
    expect(await page.locator('.toolbar-settings').count()).toBe(0);
  });

  it('goes to the home page from Home in the Project menu, wherever the author is (#3313)', async () => {
    const homeId = state.site.homePageId;
    const other = state.site.pageOrder.find((id) => id !== homeId)!;
    const [definitionId] = Object.keys(state.components);
    const post = { collectionId: 'posts', entryId: 'en_one' };
    const at = () =>
      page.evaluate(() => {
        const s = (globalThis as unknown as { __store: { getState: () => Record<string, unknown> } }).__store.getState();
        return {
          pageId: s.pageId,
          definitionMode: s.definitionMode,
          templateMode: s.templateMode,
          workspace: s.workspace,
          postView: s.postView,
          mode: s.mode
        };
      });
    // As the editor's own controls change it, so a workspace in front is held as it is in the app.
    const go = (patch: Record<string, unknown>) =>
      page.evaluate((p) => (globalThis as unknown as { storeSet: (p: unknown) => void }).storeSet(p), patch);
    const row = () => page.locator('[role="menu"] [role="menuitem"]').filter({ has: page.locator('.lucide-house') });
    const clear = {
      leftTab: 'layers',
      postView: 'write',
      post: null,
      mode: 'edit',
      pageId: other,
      definitionMode: null,
      templateMode: null
    };
    const title = state.pages[other].title;
    for (const [where, starts, patch] of [
      ['another page', title, {}],
      ['a component edited everywhere', state.components[definitionId].name, { definitionMode: { definitionId, returnPageId: other } }],
      ['an entry layout', `${name} layout`, { templateMode: post }],
      ['an index layout', `${name} index layout`, { templateMode: { collectionId: 'posts', entryId: null, archive: true } }],
      ['the SEO view', 'SEO', { leftTab: 'seo' }],
      ['Site settings', 'Site settings', { leftTab: 'site' }],
      ['Content', name, { leftTab: 'posts' }],
      ['the post writer', 'First post', { leftTab: 'posts', post }],
      ['Preview', title, { mode: 'preview' }]
    ] as [string, string, Record<string, unknown>][]) {
      await go(clear);
      await go(patch);
      // Somewhere else to begin with, or on the other page itself.
      expect(await place(), where).toBe(starts);
      await projectMenu().click();
      await row().click();
      // Preview goes on previewing, on the home page, as choosing it in the Page menu does.
      expect(await at(), where).toEqual({
        pageId: homeId,
        definitionMode: null,
        templateMode: null,
        workspace: null,
        postView: 'write',
        mode: where === 'Preview' ? 'preview' : 'edit'
      });
      expect(await place(), where).toBe(home);
      expect(await homeGlyphs(), where).toBe(1);
    }
    // An entry previewed in the site ends there (the editor then goes back to Edit, see Editor).
    await go({ ...clear, leftTab: 'posts', post, postView: 'preview', mode: 'preview' });
    expect(await place()).toBe('First post');
    await projectMenu().click();
    await row().click();
    expect(await at()).toMatchObject({ pageId: homeId, workspace: null, postView: 'write' });
    expect(await place()).toBe(home);
    // Previewing a collection's index over the home page: the frame is asked back to it, still in Preview.
    await go({ ...clear, pageId: homeId, mode: 'preview', sitePreviewAt: state.collections.posts.settings.route });
    expect(await place()).toBe(`${name} index`);
    await page.evaluate('window.returns = 0');
    await projectMenu().click();
    await row().click();
    expect(await page.evaluate('window.returns')).toBe(1);
    expect(await at()).toMatchObject({ pageId: homeId, mode: 'preview' });
    expect(await place()).toBe(home);
    // The home page can change while the menu is open: the row goes to the one the site has now.
    await go(clear);
    await projectMenu().click();
    await row().waitFor();
    await page.evaluate((id) => {
      const store = (
        globalThis as unknown as { __store: { getState: () => { snapshot: { state: typeof state } }; setState: (p: unknown) => void } }
      ).__store;
      const { snapshot } = store.getState();
      store.setState({
        pageId: snapshot.state.site.homePageId,
        snapshot: { ...snapshot, revision: 2, state: { ...snapshot.state, site: { ...snapshot.state.site, homePageId: id } } }
      });
    }, other);
    await row().click();
    expect((await at()).pageId).toBe(other);
  });

  it('opens App settings, Version history and Save version from their menus', async () => {
    const modal = () =>
      page.evaluate(() => (globalThis as unknown as { __store: { getState: () => { modal: unknown } } }).__store.getState().modal);
    for (const [trigger, row, expected] of [
      [mark, 'App settings…', { kind: 'settings' }],
      [mark, 'Keyboard shortcuts', { kind: 'settings', tab: 'shortcuts', focus: 'keyboard-shortcuts' }],
      [projectMenu, 'Version history…', { kind: 'history', tab: 'versions' }],
      [projectMenu, 'Save version…', { kind: 'history', tab: 'versions' }]
    ] as const) {
      await set({ modal: null });
      await trigger().click();
      await page.locator('[role="menu"] [role^="menuitem"]', { hasText: row }).click();
      expect(await modal(), row).toEqual(expected);
    }
  });

  it('reaches the three menus in order by keyboard, and gives focus back to each one’s trigger on close', async () => {
    await mark().focus();
    expect(await focusedClass()).toContain('toolbar-mark');
    await page.keyboard.press('Tab');
    expect(await focusedClass()).toContain('toolbar-project');
    await page.keyboard.press('Tab');
    expect(await focusedClass()).toContain('toolbar-page');
    for (const [trigger, cls] of [
      [mark, 'toolbar-mark'],
      [projectMenu, 'toolbar-project'],
      [pageMenu, 'toolbar-page']
    ] as const) {
      await trigger().focus();
      await page.keyboard.press('Enter');
      await page.locator('[role="menu"]').waitFor();
      expect(await trigger().getAttribute('aria-expanded'), cls).toBe('true');
      await closeMenu();
      await expect.poll(focusedClass, { message: cls }).toContain(cls);
      expect(await trigger().getAttribute('aria-expanded'), cls).toBe('false');
    }
  });

  it('names the SEO view and Content in the Page menu’s place, with no page list', async () => {
    await set({ leftTab: 'seo' });
    expect(await place()).toBe('SEO');
    expect(await pageMenu().count()).toBe(0);
    expect(await page.locator('span.toolbar-page').count()).toBe(1);
    // The Content workspace, its writer over the canvas: the collection it lists, or the post open in it.
    await set({ leftTab: 'posts', postView: 'write', post: null });
    expect(await place()).toBe(name);
    expect(await pageMenu().count()).toBe(0);
    await set({ post: { collectionId: 'posts', entryId: 'en_one' } });
    expect(await place()).toBe('First post');
    expect(await pageMenu().count()).toBe(0);
    // A post's preview that has gone on to one of the site's pages names that page, and lists the pages again.
    await set({ postView: 'preview', mode: 'preview', postPreviewAt: '/' });
    expect(await place()).toBe(home);
    expect(await openMenu(pageMenu())).toEqual([...pages, 'Add page…']);
    await closeMenu();
    // Back on the page: the Project and App menus were there throughout.
    await set({ leftTab: 'layers', postView: 'write', mode: 'edit', post: null, postPreviewAt: null });
    expect(await place()).toBe(home);
    expect(await pageMenu().count()).toBe(1);
    expect(await projectMenu().count()).toBe(1);
  });

  it('lands a keyboard user on the Project menu when the SEO view takes the Page menu’s place', async () => {
    await pageMenu().focus();
    await set({ leftTab: 'seo' });
    await expect.poll(focusedClass).toContain('toolbar-project');
  });

  it('offers a guest Leave live session in the App menu, names the host’s project without a menu, and Add page by role', async () => {
    await guestShell('collaborator');
    expect(await openMenu(mark())).toEqual(['Leave live session…', 'App settings…', 'Keyboard shortcuts']);
    await closeMenu();
    expect(await projectMenu().count()).toBe(0);
    expect(await page.locator('span.toolbar-project').innerText()).toBe('Test Studio');
    expect(await openMenu(pageMenu())).toEqual([...pages, 'Add page…']);
    await closeMenu();
    // A copy editor (who inserts nothing), a viewer, and a collaborator while the host has paused editing, switch pages
    // but add none.
    await guestShell('copy-editor');
    expect(await openMenu(pageMenu())).toEqual(pages);
    await closeMenu();
    await guestShell('viewer', true);
    expect(await openMenu(pageMenu())).toEqual(pages);
    await closeMenu();
    await guestShell('collaborator', true);
    expect(await openMenu(pageMenu())).toEqual(pages);
    await closeMenu();
  });

  it('shows Add page unavailable over a read-only project, saying why, as the command menu does (#2723)', async () => {
    await set({
      snapshot: {
        state,
        revision: 1,
        workspaceKey: 'w1',
        conflicts: [],
        history: { canUndo: false, canRedo: false },
        readOnly: { reason: 'Opened read-only.' }
      }
    });
    expect(await openMenu(pageMenu())).toEqual([...pages, 'Add page…']);
    const row = page.locator('[role="menu"] [role="menuitem"]', { hasText: 'Add page…' });
    expect(await row.getAttribute('aria-disabled')).toBe('true');
    expect(await row.innerText()).toContain('Read-only');
  });

  it('opens the code workspace from the Project menu in Developer mode, and not in a live session (#4120)', async () => {
    const project = () => page.locator('.toolbar-project');
    expect(await openMenu(project())).not.toContain('Code workspace…');
    await page.keyboard.press('Escape');
    await set({ settings: { developerMode: true } });
    expect(await openMenu(project())).toContain('Code workspace…');
    await page.getByRole('menuitem', { name: 'Code workspace…' }).click();
    expect(
      await page.evaluate(() => (globalThis as unknown as { __store: { getState: () => { modal: unknown } } }).__store.getState().modal)
    ).toEqual({
      kind: 'code-workspace'
    });
    // A narrow window's App menu carries it with the project's other actions.
    await page.addStyleTag({ content: '.toolbar-crumbs > :is(.toolbar-project, .sep) { display: none; }' });
    await expect.poll(() => project().isVisible()).toBe(false);
    // The App menu takes the rows on once the layout has been observed.
    await expect
      .poll(async () => {
        const rows = await openMenu(mark());
        await page.keyboard.press('Escape');
        return rows;
      })
      .toContain('Code workspace…');
    await set({ remote: { phase: 'joining' } });
    expect(await openMenu(mark())).not.toContain('Code workspace…');
  });

  it('carries the project’s actions in the App menu while a narrow window lets the Project menu go', async () => {
    await page.addStyleTag({ content: '.toolbar-crumbs > :is(.toolbar-project, .sep) { display: none; }' });
    expect(await openMenu(mark())).toEqual([
      'All projects',
      'New project…',
      'Browse themes',
      'Open project…',
      'Import…',
      'Join live session…',
      'App settings…',
      'Keyboard shortcuts',
      'Home',
      'Show project folder',
      'Duplicate project…',
      'Rename project…',
      'Version history…',
      'Save version…',
      'View as: Author',
      'Lock design…',
      'Close project'
    ]);
    // Under the project's name, so they don't read as the app's.
    expect(await page.locator('[role="menu"] .menu-label').allInnerTexts()).toEqual([expect.stringContaining('Test Studio')]);
    const first = page.locator('[role="menu"] .menu-label + [role="menuitem"]');
    expect(await first.innerText()).toBe('Home');
    // Heard with the project's name too, as the arrow keys pass the heading over.
    expect(await first.getAttribute('aria-label')).toBe('Home, Test Studio');
    await set({ pageId: state.site.pageOrder.find((id) => id !== state.site.homePageId) });
    await first.click();
    expect(await place()).toBe(home);
  });

  it('marks the Project menu with a quiet dot while work no saved version holds, accented once one is due (#4621)', async () => {
    const dot = () => page.locator('.toolbar .version-reminder');
    const withWork = (unversioned: { since: string; edits: number } | null, extra: Record<string, unknown> = {}) =>
      page.evaluate(
        ([u, x]) => {
          const g = globalThis as unknown as { set: (p: unknown) => void; current: () => Record<string, unknown> };
          g.set({ snapshot: { ...g.current(), unversioned: u, ...x } });
        },
        [unversioned, extra] as const
      );
    const tip = 'Home page, project folder, versions and Close project';
    // The toolbar's own styles, which draw the dot (the harness leaves stylesheets out), so its size can be measured.
    await page.addStyleTag({ path: resolve('src/renderer/src/panels/Toolbar.css') });
    expect(await dot().count()).toBe(0);
    expect((await hoverTip(page, projectMenu())).state).toBe(tip);

    await withWork({ since: new Date().toISOString(), edits: 1 });
    expect(await projectMenu().locator('.version-reminder.pending').count()).toBe(1);
    expect(await hoverTip(page, projectMenu())).toEqual({ name: null, keys: [], state: `Edits not in a saved version yet. ${tip}` });
    // Its accessible name stays the project's; the reminder is its description, heard on focus too.
    expect(await projectMenu().getAttribute('aria-label')).toBeNull();
    expect(await projectMenu().getAttribute('aria-description')).toBe(`Edits not in a saved version yet. ${tip}`);
    const small = (await dot().boundingBox())!;

    // Enough steps make one due at once; so does the clock, without another change to the project.
    await withWork({ since: new Date().toISOString(), edits: 40 });
    expect(await projectMenu().locator('.version-reminder.due').count()).toBe(1);
    expect((await hoverTip(page, projectMenu())).state).toBe(`A saved version is due. ${tip}`);
    await withWork({ since: new Date(Date.now() - 60 * 60 * 1000 + 1500).toISOString(), edits: 2 });
    expect(await projectMenu().locator('.version-reminder.pending').count()).toBe(1);
    await projectMenu().locator('.version-reminder.due').waitFor({ timeout: 10_000 });
    // Larger as well as in the accent, so it does not rest on colour alone.
    expect((await dot().boundingBox())!.width).toBeGreaterThan(small.width);

    // Saving a version (or Undo back to one) clears it at once.
    await withWork(null);
    expect(await dot().count()).toBe(0);
    // A project open read-only never shows it.
    await withWork({ since: new Date(0).toISOString(), edits: 50 }, { readOnly: { reason: 'Opened read-only.', canUnlock: true } });
    expect(await dot().count()).toBe(0);
    await withWork({ since: new Date(0).toISOString(), edits: 50 }, { readOnly: null });
    expect(await dot().count()).toBe(1);
    // A narrow window lets the Project menu go: the App mark carries the dot, as its menu carries Save version….
    await page.addStyleTag({ content: '.toolbar-crumbs > :is(.toolbar-project, .sep) { display: none; }' });
    await mark().locator('.version-reminder.due').waitFor();
    expect((await hoverTip(page, mark())).state).toBe('A saved version is due. Your projects, live sessions and App settings');
    // A guest is never reminded: the host alone versions the project.
    await guestShell('collaborator');
    await withWork({ since: new Date(0).toISOString(), edits: 50 });
    expect(await dot().count()).toBe(0);
  });

  it('leads from Lock design… to the lock in Project settings, and says Locked when it is on (#2897, #6138)', async () => {
    const lock = () => page.locator('[role="menu"] [role="menuitem"]', { hasText: 'Lock design…' });
    const where = () =>
      page.evaluate(() => {
        const st = (
          globalThis as unknown as { __store: { getState: () => { leftTab: string; siteSettingsGroup: string } } }
        ).__store.getState();
        return [st.leftTab, st.siteSettingsGroup];
      });
    await openMenu(projectMenu());
    // A command, not a switch: choosing it changes nothing but where the author is.
    expect(await page.locator('[role="menu"] [role="menuitemcheckbox"]').count()).toBe(0);
    expect(await lock().locator('.hint').count()).toBe(0);
    await page.evaluate('window.calls.length = 0');
    await lock().click();
    await expect.poll(where).toEqual(['site', 'project']);
    expect(await page.evaluate("window.calls.filter(([p]) => p === 'project.setEditingMode').length")).toBe(0);
    // Locked, the row says so, and is heard saying so.
    await set({
      leftTab: 'pages',
      snapshot: {
        state: { ...state, manifest: { ...state.manifest, editingMode: 'content' } },
        revision: 2,
        workspaceKey: 'w1',
        conflicts: [],
        history: { canUndo: false, canRedo: false }
      }
    });
    await openMenu(projectMenu());
    expect(await lock().locator('.hint').innerText()).toBe('Locked');
    expect(await lock().getAttribute('aria-label')).toBe('Lock design…, locked');
    await closeMenu();
  });

  it('opens View as’s roles beside its row, one line each, with the role shown checked (#5206, #6138)', async () => {
    await openMenu(projectMenu());
    const row = page.locator('[role="menu"] [role="menuitem"][aria-haspopup="menu"]', { hasText: 'View as' });
    expect(await row.innerText()).toContain('View as: Author');
    await row.focus();
    await page.keyboard.press('ArrowRight');
    const roles = page.locator('[role="menu"][aria-label="View as: Author"] [role="menuitemradio"]');
    await roles.first().waitFor();
    expect((await roles.allInnerTexts()).map((t) => t.trim())).toEqual(['Author', 'Client', 'Copy editor']);
    expect(
      await page.locator('[role="menu"][aria-label="View as: Author"] [role="menuitemradio"][aria-checked="true"]').innerText()
    ).toContain('Author');
    expect(await page.locator('[role="menu"][aria-label="View as: Author"] .menu-desc').count()).toBe(0);
    await page.keyboard.press('Escape');
  });

  it('opens the Pages list and its Add page form from Add page…, and leaves it out in Content mode', async () => {
    await page.evaluate("window.__asked = 0; window.addEventListener('builder-add-page', () => window.__asked++)");
    await set({ leftTab: 'layers' });
    await pageMenu().click();
    await page.locator('[role="menu"] [role="menuitem"]', { hasText: 'Add page…' }).click();
    await expect.poll(() => page.evaluate('window.__asked')).toBe(1);
    expect(
      await page.evaluate(() => (globalThis as unknown as { __store: { getState: () => { leftTab: string } } }).__store.getState().leftTab)
    ).toBe('pages');
    // Content mode (#2403) adds no pages, as the command menu offers none.
    await set({
      snapshot: {
        state: { ...state, manifest: { ...state.manifest, editingMode: 'content' } },
        revision: 2,
        workspaceKey: 'w1',
        conflicts: [],
        history: { canUndo: false, canRedo: false }
      }
    });
    expect(await openMenu(pageMenu())).toEqual(pages);
  });

  it('names a previewed post or an unknown address as text, and checks the page a preview went on to', async () => {
    const [aboutId, contactId] = state.site.pageOrder.filter((id) => id !== state.site.homePageId);
    const about = state.pages[aboutId];
    // Another page open underneath, so the checked row is the one the preview shows.
    await set({
      pageId: contactId,
      leftTab: 'posts',
      postView: 'preview',
      mode: 'preview',
      post: { collectionId: 'posts', entryId: 'en_one' },
      postPreviewAt: null
    });
    expect(await place()).toBe('First post');
    expect(await pageMenu().count()).toBe(0);
    await set({ postPreviewAt: '/nowhere/' });
    expect(await place()).toBe('/nowhere/');
    expect(await pageMenu().count()).toBe(0);
    await set({ postPreviewAt: about.route });
    expect(await place()).toBe(about.title);
    await pageMenu().click();
    await page.locator('[role="menu"]').waitFor();
    expect(await page.locator('[role="menu"] [role="menuitemradio"][aria-checked="true"] .grow').innerText()).toBe(about.title);
    await closeMenu();
  });

  it('moves a keyboard user off the Project menu once the layout stops drawing it, with no window resize', async () => {
    await projectMenu().focus();
    await page.addStyleTag({ content: '.toolbar-crumbs > :is(.toolbar-project, .sep) { display: none; }' });
    await expect.poll(focusedClass).toContain('toolbar-page');
  });

  it('brings focus back to the crumbs when the browser already dropped it from a Project menu that stopped drawing', async () => {
    await projectMenu().focus();
    // As Chromium does with a focused control that stops rendering: focus goes to the page before anything else runs.
    await page.evaluate(
      "document.activeElement.blur(); const s = document.createElement('style'); s.textContent = '.toolbar-crumbs > :is(.toolbar-project, .sep) { display: none; }'; document.head.append(s)"
    );
    await expect.poll(focusedClass).toContain('toolbar-page');
  });
  it('closes the Project menu when its button stops drawing, and lands on the Page menu', async () => {
    await projectMenu().focus();
    await page.keyboard.press('Enter');
    await page.locator('[role="menu"]').waitFor();
    await page.addStyleTag({ content: '.toolbar-crumbs > :is(.toolbar-project, .sep) { display: none; }' });
    await page.locator('[role="menu"]').waitFor({ state: 'detached' });
    await expect.poll(focusedClass).toContain('toolbar-page');
  });

  it('gives an App menu already open the project’s rows once the Project menu stops drawing', async () => {
    await openMenu(mark());
    expect(await menuRows()).not.toContain('Version history…');
    await page.addStyleTag({ content: '.toolbar-crumbs > :is(.toolbar-project, .sep) { display: none; }' });
    await expect
      .poll(menuRows)
      .toEqual([
        'All projects',
        'New project…',
        'Browse themes',
        'Open project…',
        'Import…',
        'Join live session…',
        'App settings…',
        'Keyboard shortcuts',
        'Home',
        'Show project folder',
        'Duplicate project…',
        'Rename project…',
        'Version history…',
        'Save version…',
        'View as: Author',
        'Lock design…',
        'Close project'
      ]);
  });
});
