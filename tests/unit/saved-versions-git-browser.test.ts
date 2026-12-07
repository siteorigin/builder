/**
 * Saved versions says whether versions go into Git (#4218): silent while Git snapshots are off and none is in Git
 * (#1153), and otherwise where new saves go, a way to the setting, and which listed versions are in Git. The real
 * panel and the app's own styles, in a real browser.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
// The panel is bundled from a string below, which Vitest's import graph can't see: this lets a change pick this test.
import '../../src/renderer/src/panels/SavedVersions.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://saved-versions-git.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  `import ${renderer('panels/Dialogs.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SavedVersionsPanel } from ${renderer('panels/SavedVersions')};`,
  `import { useStore } from ${renderer('store')};`,
  "flushSync(() => useStore.setState({ screen: 'editor', settings: window.__settings, modal: { kind: 'history', tab: 'versions' }, snapshot: { workspaceKey: 'w1', revision: 1, state: { manifest: {}, site: {} }, conflicts: [], diagnostics: [], versions: window.__versions } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(SavedVersionsPanel, { active: true, foot: null, onBusy: () => {} })));",
  'window.__modal = () => useStore.getState().modal;'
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
        name: 'saved-versions-git',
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

const version = (id: string, name: string, bytes: number | null) => ({
  id,
  name,
  time: '2026-11-20T09:00:00.000Z',
  auto: false,
  pages: 1,
  bytes,
  missing: []
});
const PLAIN = version('v1', 'Plain copy', 1000);
const IN_GIT = version('v2', 'Git copy', null);
const SETTING = { kind: 'settings', tab: 'general', focus: 'git-snapshots' };

describe.skipIf(!browserInstalled)('Saved versions and Git (#4218)', { timeout: 60_000 }, () => {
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
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  async function open(gitSnapshots: boolean, list: object[], problem?: string) {
    const context = await browser.newContext({ viewport: { width: 640, height: 800 }, reducedMotion: 'reduce' });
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
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__settings = ${json({ gitSnapshots })}; window.__versions = ${json({ list, bytes: 1000, problem })};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByText('Save version', { exact: false }).first().waitFor({ state: 'attached' });
  }

  const note = () => page.getByTestId('versions-git');
  const details = (id: string) => page.locator(`li[data-version="${id}"] small`).innerText();

  it('says nothing about Git while snapshots are off and no version is in Git', async () => {
    await open(false, [PLAIN]);
    expect(await page.locator('body').innerText()).not.toMatch(/\bGit\b/);
  });

  it('says where new saves go while snapshots are on, and leads to the setting', async () => {
    await open(true, []);
    expect(await note().innerText()).toContain(
      'Git snapshots is on: versions you save go into SiteOrigin Builder’s own Git history inside this project, not the project’s .git.'
    );
    await note().getByRole('button', { name: 'Git snapshots setting' }).click();
    expect(await page.evaluate('window.__modal()')).toEqual(SETTING);
  });

  it('keeps a plain version unmarked while snapshots are on', async () => {
    await open(true, [IN_GIT, PLAIN]);
    expect(await details('v2')).toContain('In Git');
    expect(await details('v1')).not.toContain('In Git');
  });

  it('tells the versions in Git apart, and says new saves skip Git once snapshots are off', async () => {
    // The version in Git sits under a newer plain one.
    await open(false, [PLAIN, IN_GIT]);
    expect(await note().innerText()).toContain('Git snapshots is off: versions you save stay inside this project, without Git.');
    expect(await note().innerText()).toContain('not the project’s .git');
    expect(await details('v2')).toContain('In Git');
    expect(await details('v1')).not.toContain('In Git');
    await note().getByRole('button', { name: 'Git snapshots setting' }).click();
    expect(await page.evaluate('window.__modal()')).toEqual(SETTING);
  });

  it('says nothing about new saves when the list could not be read', async () => {
    await open(true, [], 'The saved versions could not be read.');
    expect(await note().count()).toBe(0);
  });
});
