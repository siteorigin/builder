/**
 * A button beside a field is as tall as the field, and a row's buttons share one height (#2986, #3389), in rows no
 * other browser test draws: a collection's groupings and comments, a component's choices, options, properties and UI states, and a
 * saved version. The real panels and the app's own styles, in a real browser.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { listThemes } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import type { ProjectState } from '@shared/types';
import { controlHeights } from './control-heights';
// The panels are bundled from a string below, which Vitest's import graph can't see: these let a change pick this test.
import '../../src/renderer/src/panels/CollectionSchemaDialog.tsx?raw';
import '../../src/renderer/src/panels/ContractControls.tsx?raw';
import '../../src/renderer/src/panels/InteractionControls.tsx?raw';
import '../../src/renderer/src/panels/SavedVersions.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://field-row-heights.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  `import ${renderer('panels/Dialogs.css')};`,
  `import ${renderer('panels/Inspector.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { CollectionSchemaDialog } from ${renderer('panels/CollectionSchemaDialog')};`,
  `import { PropertiesSection, VariantsSection } from ${renderer('panels/ContractControls')};`,
  `import { UiStateSection } from ${renderer('panels/InteractionControls')};`,
  `import { SavedVersionsPanel } from ${renderer('panels/SavedVersions')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { workspaceKey: 'w1', revision: 1, state: window.__project, conflicts: [], diagnostics: [], versions: window.__versions, ...window.__extra } }));",
  'const def = window.__project.components[window.__definition];',
  'const panels = {',
  "  schema: () => h(CollectionSchemaDialog, { collectionId: 'posts', onClose: () => {} }),",
  "  contract: () => h('div', { className: 'insp', style: { width: 320 } }, h(PropertiesSection, { def, level: 3 }), h(VariantsSection, { def, level: 3, onStyle: () => {} }), h(UiStateSection, { def, level: 3 })),",
  "  versions: () => h('div', { style: { width: 560 } }, h(SavedVersionsPanel, { active: true, foot: document.getElementById('foot'), onBusy: () => {} }))",
  '};',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(panels[window.__panel])));"
].join('\n');

const BRIDGE = `
  const any = () => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any()),
    apply: () => Promise.resolve(undefined)
  });
  window.builder = any();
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
        name: 'field-row-heights',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panels did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

/** A posts collection (with its Categories grouping) and a component with a property, a choice and two UI states. */
function project(): { state: ProjectState; definition: string } {
  let state = createStarterState('blank', 'Rows', false);
  const owner = { kind: 'page' as const, id: state.site.homePageId };
  let r = applyOperations(state, [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }
  ]);
  r = applyOperations(r.state, [{ type: 'component.createFromNode', owner, nodeId: r.results[1].nodeId as string, name: 'Promo' }]);
  const definition = r.results[0].definitionId as string;
  state = structuredClone(r.state);
  const def = state.components[definition];
  def.properties = { heading: { type: 'string', label: 'Heading', default: 'Hello' } };
  def.variantAxes = { tone: { label: 'Tone', default: 'light', options: { light: { label: 'Light' }, dark: { label: 'Dark' } } } };
  def.state = {
    plan: {
      type: 'enum',
      label: 'Plan',
      options: [
        { value: 'monthly', label: 'Monthly' },
        { value: 'yearly', label: 'Yearly' }
      ],
      initial: 'monthly'
    },
    open: { type: 'boolean', label: 'Open', initial: false }
  } as typeof def.state;
  return { state, definition };
}

describe.skipIf(!browserInstalled)('rows of fields and buttons share one height (#3389)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const { state, definition } = project();
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const versions = {
    list: [
      { id: 'v1', name: 'Before launch', time: '2026-11-20T09:00:00.000Z', auto: false, pages: 1, bytes: 1000, missing: [] },
      { id: 'v2', name: 'First draft', time: '2026-11-19T09:00:00.000Z', auto: false, pages: 1, bytes: 1000, missing: [] }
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

  async function open(panel: 'schema' | 'contract' | 'versions', extra: object = {}) {
    const context = await browser.newContext({ viewport: { width: 900, height: 1400 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><footer id="foot"></footer><script>${BRIDGE}window.__panel = ${json(panel)}; window.__project = ${json(state)}; window.__definition = ${json(definition)}; window.__versions = ${json(versions)}; window.__extra = ${json(extra)}; window.__packs = ${json(listThemes())};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  }

  /** Opens an Inspector section if it is folded. */
  const unfold = async (title: string) => {
    const head = page.locator('.section-head', { hasText: title });
    if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  };

  it('draws a grouping’s Remove as tall as its name', async () => {
    await open('schema');
    expect(await controlHeights(page.locator('.cs-group').first())).toEqual([30, 30]);
  });

  it('draws a comment provider’s settings at one height, a closed list of values as a menu that starts at the first (#5802)', async () => {
    await open('schema');
    const part = page.locator('[data-comments]');
    await part.getByRole('switch', { name: /^Comments under each entry/ }).click();
    await part.getByLabel('Provider').selectOption('cusdis');
    const [appId, host, theme] = ['App ID', 'Server address', 'Theme'].map((label) => part.getByLabel(label, { exact: true }));
    const height = async (l: typeof theme) => Math.round((await l.boundingBox())!.height);
    expect(await Promise.all([part.getByLabel('Provider'), appId, host, theme].map(height))).toEqual([30, 30, 30, 30]);
    expect(await theme.inputValue()).toBe('auto');
    expect(await theme.locator('option').allInnerTexts()).toEqual(['Match the page', 'Light', 'Dark']);
    await theme.selectOption('dark');
    expect(await theme.inputValue()).toBe('dark');
    // The rest is kept, and each problem is said at its own control.
    await appId.fill('my-blog');
    expect(await appId.getAttribute('aria-invalid')).toBe('true');
    await appId.fill('0f2b9a4e-5c1d-4e8a-9b37-6d1f2a3c4b5e');
    expect(await appId.getAttribute('aria-invalid')).toBeNull();
    await host.fill('http://cusdis.example.org');
    expect(await host.getAttribute('aria-invalid')).toBe('true');
    await host.fill('https://cusdis.example.org');
    expect(await host.getAttribute('aria-invalid')).toBeNull();
    expect(await theme.inputValue()).toBe('dark');
  });

  it('fills every comment setting from pasted embed code, and warns of a thread a rename would lose (#5798)', async () => {
    await open('schema');
    const part = page.locator('[data-comments]');
    await part.getByRole('switch', { name: /^Comments under each entry/ }).click();
    await part.getByLabel('Provider').selectOption('giscus');
    const at = (label: string) => part.getByLabel(label, { exact: true });
    const mapping = at('Find each entry’s thread by');
    const warning = part.locator('[data-comments-warning]');
    expect(await mapping.inputValue()).toBe('specific');
    expect(await warning.count()).toBe(0);
    await at('Discussion category').fill('Old');
    await at('Repository').fill(
      '<script src="https://giscus.app/client.js"\n data-repo="octo/blog"\n data-repo-id="R_kgDOAbc"\n data-category-id="DIC_kwDOAbc"\n data-mapping="pathname"\n data-theme="cobalt"\n async></script>'
    );
    const values = ['Repository', 'Repository ID', 'Discussion category', 'Category ID', 'Theme'].map((label) => at(label).inputValue());
    expect(await Promise.all(values)).toEqual(['octo/blog', 'R_kgDOAbc', '', 'DIC_kwDOAbc', 'cobalt']);
    expect(await part.locator('[aria-invalid="true"]').count()).toBe(0);
    expect(await mapping.inputValue()).toBe('pathname');
    expect(await warning.innerText()).toContain('slug');
    expect(await mapping.getAttribute('aria-describedby')).toContain(await warning.getAttribute('id'));
    // The menu stays as the warning goes, with focus on it.
    await mapping.focus();
    await mapping.selectOption('specific');
    expect(await warning.count()).toBe(0);
    expect(
      await mapping.evaluate((el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement)
    ).toBe(true);
  });

  it('draws a component’s property, choice, option and state buttons as tall as the names beside them', async () => {
    await open('contract');
    for (const title of ['Properties', 'Variants', 'UI state']) await unfold(title);
    // A property's name, then Move up, Move down and Remove.
    expect(await controlHeights(page.locator('[data-prop="heading"] > .contract-row'))).toEqual([26, 26, 26, 26]);
    // The choice's own name is a full field; each option's is a small one.
    expect(await controlHeights(page.locator('[data-axis="tone"] > .field > .contract-row'))).toEqual([30, 30]);
    expect(await controlHeights(page.locator('[data-variant="dark"]'))).toEqual([26, 26, 26]);
    expect(await controlHeights(page.locator('[data-state="plan"] > .field > .contract-row'))).toEqual([30, 30]);
    expect(await controlHeights(page.locator('[data-option="yearly"]'))).toEqual([26, 26]);
  });

  it('draws a saved version’s View, Restore, tools and name field at one height', async () => {
    await open('versions');
    const row = page.locator('.versions-list li').first();
    await row.waitFor();
    // View, Restore, Rename, Pin and Delete.
    expect(await controlHeights(row)).toEqual([26, 26, 26, 26, 26]);
    const before = (await row.boundingBox())!.height;
    await row.getByRole('button', { name: /^Rename / }).click();
    await row.locator('.version-rename').waitFor();
    // The field, View, Restore, Save name, Pin and Delete.
    expect(await controlHeights(row)).toEqual([26, 26, 26, 26, 26, 26]);
    // Renaming keeps the row its height.
    expect((await row.boundingBox())!.height).toBe(before);
  });

  it('says in words which version the site matches and which one is live, as part of the row (#4216)', async () => {
    const live = { id: 'v2', by: 'host', site: 'books.example' };
    await open('versions', {
      matchingVersions: ['v1'],
      publishStatus: {
        state: 'live',
        by: 'host',
        host: 'Netlify',
        site: 'books.example',
        address: 'https://books.example/',
        liveVersion: live
      }
    });
    const [first, second] = [page.locator('li[data-version="v1"]'), page.locator('li[data-version="v2"]')];
    await first.waitFor();
    // The site is the first; the host has the second. Each row says only its own.
    expect(await first.locator('.version-marks').innerText()).toBe('Matches your site');
    expect(await second.locator('.version-marks').innerText()).toBe('Live on books.example');
    // Nothing to restore: its review is what the button offers, described by its mark.
    const review = first.getByRole('button', { name: 'Review “Before launch”…' });
    expect(await review.innerText()).toBe('Review…');
    expect(await review.getAttribute('aria-describedby')).toBe('version-marks-v1');
    // The live one can still be restored, and its button is described by its mark.
    const restore = second.getByRole('button', { name: 'Restore “First draft”…' });
    expect(await restore.innerText()).toBe('Restore…');
    expect(await restore.getAttribute('aria-describedby')).toBe('version-marks-v2');
    expect(await controlHeights(first)).toEqual([26, 26, 26, 26, 26]);
    expect(await page.locator('.history-intro').innerText()).not.toContain('No saved version');
  });

  it('says when the site has moved on from every saved version, and claims no match while that isn’t known (#4216)', async () => {
    await open('versions', { matchingVersions: [] });
    await page.locator('.versions-list li').first().waitFor();
    expect(await page.locator('.history-intro').innerText()).toContain('No saved version holds it as it is now.');
    expect(await page.locator('.version-marks').count()).toBe(0);
    await page.context().close();
    await open('versions');
    await page.locator('.versions-list li').first().waitFor();
    expect(await page.locator('.history-intro').innerText()).not.toContain('No saved version');
    expect(await page.getByRole('button', { name: /^Review / }).count()).toBe(0);
  });

  it('offers the review, not a restore, from the view of the version the site matches (#4216)', async () => {
    await open('versions', { matchingVersions: ['v1'] });
    const footerButton = page.getByTestId('view-restore');
    await page.locator('li[data-version="v1"]').getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    expect(await footerButton.innerText()).toBe('Review…');
    await page.getByRole('button', { name: 'All saved versions' }).click();
    await page.locator('li[data-version="v2"]').getByRole('button', { name: 'View “First draft” as it was saved' }).click();
    expect(await footerButton.innerText()).toBe('Restore…');
  });
});
