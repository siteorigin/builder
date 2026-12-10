/**
 * A saved version's review, line by line (#4620): each file that differs is a row that opens on how it differs, read
 * only when opened, and a read that answers once its review has gone never shows under another. The real panel and the
 * app's own styles, in a real browser, with the project's answers held until the test gives them.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
// The panel is bundled from a string below, which Vitest's import graph can't see: these let a change pick this test.
import '../../src/renderer/src/panels/SavedVersions.tsx?raw';
import '../../src/renderer/src/panels/VersionDiffs.tsx?raw';
import '../../src/renderer/src/lib/version-diff.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://version-diffs.test';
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
  "flushSync(() => createRoot(document.getElementById('root')).render(h(SavedVersionsPanel, { active: true, foot: document.getElementById('foot'), onBusy: () => {} })));"
].join('\n');

// Every call answers nothing but the review, whose answers are given at once, and each diff, held until the test answers it.
const BRIDGE = `
  const any = () => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any()),
    apply: () => Promise.resolve(undefined)
  });
  window.__asked = [];
  window.__cancels = 0;
  window.__answer = (i, value) => window.__asked[i].answer(value);
  const project = {
    reviewVersion: (id) => Promise.resolve({ ok: true, review: window.__reviews[id] }),
    versionDiff: (id, path, key) =>
      new Promise((answer) => window.__asked.push({ id, path, key, answer })),
    cancelVersionDiffs: () => (window.__cancels++, Promise.resolve())
  };
  window.builder = new Proxy({}, {
    get: (_, key) => (key === 'project' ? new Proxy(project, { get: (t, k) => (k in t ? t[k] : any()) }) : key === 'then' || typeof key === 'symbol' ? undefined : any())
  });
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
        name: 'version-diffs',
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

const version = (id: string, name: string) => ({
  id,
  name,
  time: '2026-11-20T09:00:00.000Z',
  auto: false,
  pages: 1,
  bytes: 1000,
  missing: []
});
const none = { back: [], gone: [], changed: [] };
const review = (items: object[]) => ({
  revision: 1,
  pages: { back: [], gone: [], changed: ['Home'] },
  entries: none,
  collections: none,
  sources: none,
  site: false,
  styles: false,
  components: 0,
  library: false,
  tasks: false,
  authors: false,
  other: false,
  documents: true,
  files: [],
  replaced: [],
  left: [],
  others: [],
  missing: [],
  unchanged: false,
  items,
  restorable: []
});
const HOME = { path: 'siteorigin/pages/home.json', label: 'Page “Home”', change: 'changed' };
const LOGO = { path: 'static/assets/logo.png', label: 'static/assets/logo.png', change: 'changed' };
const text = (t: string) => ({ state: 'text', text: t });

describe.skipIf(!browserInstalled)('A saved version’s review, line by line (#4620)', { timeout: 60_000 }, () => {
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

  /** The panel as Developer mode shows it, unless `developer` is false: its default, folded away (#5246). */
  async function open(developer = true) {
    const context = await browser.newContext({ viewport: { width: 640, height: 900 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const list = [version('a', 'Launch'), version('b', 'Draft')];
    const reviews = { a: review([HOME, LOGO]), b: review([HOME]) };
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><div id="foot"></div><script>${BRIDGE}window.__versions = ${json({ list, bytes: 1000 })}; window.__reviews = ${json(reviews)}; window.__settings = ${json(developer ? { developerMode: true } : {})};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByText('Save version', { exact: false }).first().waitFor({ state: 'attached' });
  }

  const reviewOf = async (name: string) => {
    await page.getByRole('button', { name: `Restore “${name}”…` }).click();
    await page.getByTestId('version-diffs').waitFor();
  };
  const row = (path: string) => page.locator(`[data-testid="version-diffs"] li[data-path="${path}"]`);
  const asked = () => page.evaluate<string[]>('window.__asked.map((a) => `${a.id}:${a.path}`)');
  const answer = (i: number, value: object) => page.evaluate(`window.__answer(${i}, ${json(value)})`);
  const cancels = () => page.evaluate<number>('window.__cancels');

  it('reads a file only once its row is opened, then shows what restoring removes and adds', async () => {
    await open();
    await reviewOf('Launch');
    expect(await row(HOME.path).locator('summary').innerText()).toMatch(/Page “Home”\s+siteorigin\/pages\/home\.json\s+Changed/);
    expect(await asked()).toEqual([]);
    await row(HOME.path).locator('summary').click();
    await expect.poll(asked).toEqual([`a:${HOME.path}`]);
    await answer(0, { ok: true, now: text('{\n  "title": "Renamed"\n}\n'), saved: text('{\n  "title": "Home"\n}\n') });
    const lines = row(HOME.path).locator('ol.version-diff li');
    await expect.poll(() => lines.count()).toBe(4);
    const shown = await Promise.all(
      Array.from(
        { length: await lines.count() },
        async (_, k) => `${await lines.nth(k).getAttribute('class')}|${await lines.nth(k).locator('code').textContent()}`
      )
    );
    expect(shown).toEqual(['same|{', 'removed|  "title": "Renamed"', 'added|  "title": "Home"', 'same|}']);
    expect(await row(HOME.path).innerText()).toContain('Restoring removes 1 line (−) and adds 1 line (+).');
    // Closed and opened again: not read twice.
    await row(HOME.path).locator('summary').click();
    await row(HOME.path).locator('summary').click();
    expect(await asked()).toHaveLength(1);
  });

  it('folds the files and their lines under Technical details outside Developer mode, and reads nothing until a file opens (#5246)', async () => {
    await open(false);
    await reviewOf('Launch');
    // The plain summary leads; the safety note reads as a sentence.
    const panel = page.getByTestId('version-diffs').locator('..');
    expect(await panel.innerText()).toContain('Restoring it:');
    expect(await panel.innerText()).toContain(
      'Restoring this version saves your current work first as a version of its own, and Undo takes it back in one step.'
    );
    const fold = page.getByTestId('version-diffs').locator('details.version-diffs-details');
    expect(await fold.getAttribute('open')).toBeNull();
    // The fold is the house disclosure, not a file row: no row frame around it.
    expect(
      await fold.evaluate(
        (el) => (globalThis as unknown as { getComputedStyle(e: unknown): { boxShadow: string } }).getComputedStyle(el).boxShadow
      )
    ).toBe('none');
    expect(await row(HOME.path).isVisible()).toBe(false);
    expect(await page.getByText(HOME.path).isVisible()).toBe(false);
    expect(await page.getByText('The 2 files that differ, line by line:').isVisible()).toBe(false);
    // Opened: the files and their paths, still read only once a file opens.
    await page.getByTestId('version-diffs').getByText('Technical details').click();
    expect(await page.getByText('The 2 files that differ, line by line:').isVisible()).toBe(true);
    expect(await row(HOME.path).locator('summary').innerText()).toMatch(/Page “Home”\s+siteorigin\/pages\/home\.json\s+Changed/);
    await page.waitForTimeout(100);
    expect(await asked()).toEqual([]);
    await row(HOME.path).locator('summary').click();
    await expect.poll(asked).toEqual([`a:${HOME.path}`]);
    await answer(0, { ok: true, now: text('{\n  "title": "Renamed"\n}\n'), saved: text('{\n  "title": "Home"\n}\n') });
    await expect.poll(() => row(HOME.path).locator('ol.version-diff li').count()).toBe(4);
  });

  it('says what each side of a file that isn’t text holds, by its size', async () => {
    await open();
    await reviewOf('Launch');
    await row(LOGO.path).locator('summary').click();
    await expect.poll(asked).toHaveLength(1);
    await answer(0, { ok: true, now: { state: 'binary', size: 2048 }, saved: { state: 'missing' } });
    await expect
      .poll(() => row(LOGO.path).innerText())
      .toContain('It isn’t compared line by line. Your site now has a file that isn’t text, 2 KB, and this version has no file.');
    expect(await row(LOGO.path).locator('ol').count()).toBe(0);
  });

  it('drops a read that answers once its review has gone, even under the same version opened again', async () => {
    await open();
    await reviewOf('Launch');
    await row(HOME.path).locator('summary').click();
    await expect.poll(asked).toHaveLength(1);
    // Back to the list, another version, then the first again, its read still out.
    await page.getByRole('button', { name: 'All saved versions' }).click();
    expect(await cancels()).toBe(1);
    await reviewOf('Draft');
    await page.getByRole('button', { name: 'All saved versions' }).click();
    await reviewOf('Launch');
    await row(HOME.path).locator('summary').click();
    await expect.poll(asked).toEqual([`a:${HOME.path}`, `a:${HOME.path}`]);
    // The first read answers last but one: never shown.
    await answer(0, { ok: true, now: text('stale now'), saved: text('stale saved') });
    // The review opened again is still reading its own: nothing of the first shows meanwhile.
    await page.waitForTimeout(100);
    expect(await row(HOME.path).innerText()).toContain('Reading both versions of the file…');
    expect(await row(HOME.path).locator('ol').count()).toBe(0);
    await answer(1, { ok: true, now: text('fresh now'), saved: text('fresh saved') });
    await expect.poll(() => row(HOME.path).locator('ol.version-diff').innerText()).toContain('fresh saved');
    expect(await row(HOME.path).innerText()).not.toContain('stale');
  });
});
