/**
 * Project health after a theme was updated in App settings › Themes (#4997), in a real browser: a project made with
 * the older release keeps its sections, which match the release installed no longer, so they offer no copy editing or
 * outlines. The Updates group says so beside the theme update that brings them onto the release installed, and names
 * the sections it can't, with why, so none loses those features without a word.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getTheme, registerPacks, type ThemePack } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { themeUpdates, type ThemeUpdates } from '@engine/theme-updates';
import { applyOperations } from '@pipeline/apply';
import type { ProjectState } from '@shared/types';
import { restorePacks } from './fixtures/packs';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://theme-update-health.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { useStore } from ${renderer('store')};`,
  // The themes as the editor has them registered, the updated release among them.
  'registerPacks(window.__packs);',
  'const snapshot = { state: window.__project, revision: 1, workspaceKey: "w1", conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], themeUpdates: window.__updates };',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: window.__modal, keptSampleContent: [], heldEdits: [], packs: { ready: true, refused: [], userDir: '', devDirs: [] }, snapshot }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(HealthModal)));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  const project = new Proxy({}, { get: (_, key) => (key === 'snapshot' ? async () => null : any('project.' + String(key))) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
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
        name: 'theme-update-health',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Project health did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

describe.skipIf(!browserInstalled)('Project health after a theme update (#4997)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
    await restorePacks();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const open = async (project: ProjectState, packs: ThemePack[], updates: ThemeUpdates, modal: object = { kind: 'health' }) => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__packs = ${json(packs)}; window.__updates = ${json(updates)}; window.__modal = ${json(modal)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.health-row').first().waitFor();
  };

  /**
   * A business site made with Foundation as committed, and Foundation 9.0.0 installed in its place: the same sections
   * but for `gone`, which it no longer has, and each carrying the new release's version. Its theme updates are worked out
   * as the main process would, under the new release, and again once Update components (theme.refresh) has run.
   */
  async function updated(gone: string) {
    const project = createStarterState('business', 'Test Studio', false);
    const committed = getTheme('foundation');
    const newer: ThemePack = {
      ...committed,
      version: '9.0.0',
      components: committed.components
        .filter((c) => c.id !== gone)
        .map((c) => ({ ...c, provenance: { ...c.provenance!, packVersion: '9.0.0' } }))
    };
    const others = (await restorePacks()).filter((p) => p.id !== 'foundation');
    const packs = [newer, ...others];
    registerPacks(packs);
    try {
      const refreshed = applyOperations(project, [{ type: 'theme.refresh' }]).state;
      return { project, packs, updates: themeUpdates(project), refreshed, after: themeUpdates(refreshed) };
    } finally {
      await restorePacks();
    }
  }

  it('says which sections lack copy editing and outlines until the update, and names those it can’t update, with why', async () => {
    const project = createStarterState('business', 'Test Studio', false);
    // A code section the site uses, which Foundation 9.0.0 no longer has.
    const gone = Object.values(project.components).find(
      (d) => d.kind === 'code' && d.owner === 'theme' && d.provenance?.pack === 'foundation'
    )!;
    const { packs, updates } = await updated(gone.id);
    expect(updates.available.length).toBeGreaterThan(1);
    await open(project, packs, updates);
    const group = page.locator('[data-group="updates"]');
    await group.waitFor();
    const offered = group.locator('.health-row', { hasText: 'an update.' });
    expect(await offered.innerText()).toContain(
      'Until then, their sections don’t offer copy editing or outlines, since they come from another release of their theme than the one installed.'
    );
    const held = group.locator('.health-row', { hasText: 'can’t be updated' });
    expect(await held.innerText()).toContain(
      `${gone.name} comes from another release of its theme than the one installed, and can’t be updated.`
    );
    expect(await held.innerText()).toContain('Its sections don’t offer copy editing or outlines.');
    await held.getByText(`Why ${gone.name} can’t be updated`).click();
    await held.getByText('Foundation 9.0.0 has no section to update it to.').waitFor();
    // Counted with the updates, so the summary leads there.
    expect(await group.locator('h3').innerText()).toContain(String(updates.available.length + 1));
    expect(await group.innerText()).not.toMatch(/[·•|]/);
  });

  it('lists the sections the update left on their release once it has run, opened at them from the Components tab', async () => {
    const project = createStarterState('business', 'Test Studio', false);
    const gone = Object.values(project.components).find(
      (d) => d.kind === 'code' && d.owner === 'theme' && d.provenance?.pack === 'foundation'
    )!;
    const { packs, refreshed, after } = await updated(gone.id);
    // Update components brought every other section onto 9.0.0: none is due, and the one it couldn't stays listed.
    expect(after.available).toEqual([]);
    await open(refreshed, packs, after, { kind: 'health', section: 'updates' });
    const group = page.locator('[data-group="updates"]');
    await group.waitFor();
    expect(await group.locator('h3').innerText()).toContain('1');
    expect(await group.locator('.health-row', { hasText: 'an update.' }).count()).toBe(0);
    expect(await group.locator('.health-row', { hasText: 'can’t be updated' }).innerText()).toContain(
      `${gone.name} comes from another release of its theme than the one installed, and can’t be updated.`
    );
    // Opened at the Updates group (the Components tab's link), though it lists no update.
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-group="updates"]'))).toBe(true);
  });

  it('says nothing of it for a project whose sections match the release installed', async () => {
    const project = createStarterState('business', 'Test Studio', false);
    await open(project, await restorePacks(), themeUpdates(project));
    expect(await page.locator('[data-group="updates"]').count()).toBe(0);
    expect(await page.getByText('copy editing or outlines').count()).toBe(0);
  });
});
