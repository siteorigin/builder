/**
 * Merging a file conflict difference by difference in Project health, in a real browser (#4624): compared, a project
 * document whose two versions are text offers each difference with both sides and a choice of either or both, shows the
 * merged file as it will be, and asks main to write exactly that over the file compared. A file that is not text is
 * settled whole, as before.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
// Served as a secure origin, as the app is: the digest of the file compared is made with crypto.subtle.
const SITE = 'https://conflict-merge-health.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const PATH = 'siteorigin/site.json';

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { useStore } from ${renderer('store')};`,
  `const conflicts = [{ path: ${JSON.stringify(PATH)}, reason: 'Changed outside SiteOrigin Builder.', kind: 'canonical' }];`,
  'const snapshot = () => ({ state: window.__project, revision: 1, workspaceKey: "w1", conflicts, recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [] });',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'health' }, keptSampleContent: [], heldEdits: [], snapshot: snapshot() }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(HealthModal)));"
].join('\n');

/**
 * The preload bridge: compareConflict answers the versions on window.__versions, and resolveConflict is recorded on
 * window.__resolved and answers window.__answer. Every other call answers nothing.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__resolved = [];
  window.__compares = 0;
  const project = new Proxy({}, {
    get: (_, key) =>
      key === 'compareConflict'
        ? async () => (window.__compares++, { ok: true, ...window.__versions })
        : key === 'resolveConflict'
          ? async (...args) => {
              window.__resolved.push(args);
              // Saved again meanwhile, when the test says so: Compare reads the newer file from now on.
              if (window.__after) window.__versions = window.__after;
              return window.__answer;
            }
          : key === 'snapshot'
            ? async () => null
            : any('project.' + String(key))
  });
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
        name: 'conflict-merge-health',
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

const lines = (...l: string[]) => l.join('\n') + '\n';
const BUILDER = lines(
  '{',
  '  "name": "Studio",',
  '  "description": "From Builder",',
  '  "a": 1,',
  '  "b": 2,',
  '  "c": 3,',
  '  "tagline": "Old"',
  '}'
);
const DISK = lines(
  '{',
  '  "name": "Studio",',
  '  "description": "From disk",',
  '  "a": 1,',
  '  "b": 2,',
  '  "c": 3,',
  '  "tagline": "New"',
  '}'
);
const text = (t: string) => ({ state: 'text', text: t });

describe.skipIf(!browserInstalled)('merging a file conflict difference by difference (#4624)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Test Studio', false);
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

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

  const open = async (versions: object, answer: object = { ok: true, saved: ['external', 'builder'] }, after?: object) => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__versions = ${json(versions)}; window.__answer = ${json(answer)}; window.__after = ${json(after ?? null)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    const row = page.locator('.health-row', { hasText: PATH });
    await row.waitFor();
    await row.getByRole('button', { name: 'Compare versions' }).click();
    await row.getByRole('button', { name: 'Hide versions' }).waitFor();
    return row;
  };

  it('offers each difference with both sides, shows the merged file, and sends exactly that with the digest compared', async () => {
    const row = await open({ builder: text(BUILDER), disk: text(DISK) });
    // The whole-file choices are still there, the merge under them.
    await expect.poll(() => row.getByRole('button', { name: 'Use SiteOrigin Builder’s version' }).count()).toBe(1);
    await expect.poll(() => row.getByRole('button', { name: 'Keep the file on disk' }).count()).toBe(1);
    await row.getByText('Merge the two, difference by difference').click();
    const hunks = row.getByRole('group', { name: /Difference \d of 2/ });
    await expect.poll(() => hunks.count()).toBe(2);
    const first = row.getByRole('group', { name: 'Difference 1 of 2' });
    const second = row.getByRole('group', { name: 'Difference 2 of 2' });
    expect(await first.locator('pre').allTextContents()).toEqual(['  "description": "From Builder",', '  "description": "From disk",']);
    // Each difference starts as SiteOrigin Builder's, so the merged file starts as Builder's version.
    expect(await first.getByRole('radio', { name: 'SiteOrigin Builder’s' }).isChecked()).toBe(true);
    const preview = row.getByRole('figure', { name: 'The merged version' });
    const previewText = async () => (await preview.locator('pre .version-line').allTextContents()).join('\n');
    await first.getByRole('radio', { name: 'The file on disk’s' }).check();
    await second.getByRole('radio', { name: 'Both' }).check();
    const merged = lines(
      '{',
      '  "name": "Studio",',
      '  "description": "From disk",',
      '  "a": 1,',
      '  "b": 2,',
      '  "c": 3,',
      '  "tagline": "Old"',
      '  "tagline": "New"',
      '}'
    );
    // Compared with the file on disk, the merged file differs only where both taglines are kept.
    await expect.poll(() => previewText()).toContain('  "tagline": "Old"\n  "tagline": "New"');
    expect(await preview.locator('figcaption').textContent()).toContain('Differs from the file on disk in one place');
    await row.getByRole('button', { name: 'Use the merged version' }).click();
    await expect.poll(() => page.evaluate('window.__resolved.length')).toBe(1);
    expect(await page.evaluate('window.__resolved[0]')).toEqual([
      PATH,
      'merge',
      { opening: 'w1', expect: createHash('sha256').update(DISK).digest('hex'), content: merged }
    ]);
    await expect
      .poll(() =>
        page
          .getByText('Site settings now uses the merged version. The edited file and SiteOrigin Builder’s version are under Saved copies.')
          .count()
      )
      .toBeGreaterThan(0);
  });

  it('says beside the merge why it was refused, and reads the versions again when the file changed', async () => {
    const newer = DISK.replace('"b": 2', '"b": 20');
    const row = await open(
      { builder: text(BUILDER), disk: text(DISK) },
      { ok: false, changed: true, message: 'The file changed since you compared the versions. Look again, then choose.' },
      { builder: text(BUILDER), disk: text(newer) }
    );
    await row.getByText('Merge the two, difference by difference').click();
    await row.getByRole('group', { name: 'Difference 2 of 2' }).getByRole('radio', { name: 'Both' }).check();
    await row.getByRole('button', { name: 'Use the merged version' }).click();
    await expect
      .poll(() => row.getByRole('alert').textContent())
      .toBe('The file changed since you compared the versions. Look again, then choose.');
    // Read on comparing, again just before the merge, and once more after it was refused for a changed file.
    await expect.poll(() => page.evaluate('window.__compares')).toBe(3);
    // Focus carries on from the row's Compare control, as the merge it was in goes while the versions are read.
    expect(await page.evaluate(() => document.activeElement?.textContent)).toMatch(/versions/);
    // The newer file's differences, each starting afresh as SiteOrigin Builder's: no pick made for the older one is kept.
    await row.getByText('Merge the two, difference by difference').click();
    const hunks = row.getByRole('group', { name: /Difference \d of 3/ });
    await expect.poll(() => hunks.count()).toBe(3);
    for (const k of [1, 2, 3])
      expect(
        await row
          .getByRole('group', { name: `Difference ${k} of 3` })
          .getByRole('radio', { name: 'SiteOrigin Builder’s' })
          .isChecked()
      ).toBe(true);
    // Hidden, the versions take the refusal with them.
    await row.getByRole('button', { name: 'Hide versions' }).click();
    expect(await row.getByRole('alert').count()).toBe(0);
  });

  it('settles a file that is not text whole, with no merge offered', async () => {
    for (const disk of [{ state: 'binary', size: 10 }, { state: 'missing' }, { state: 'too-large' }]) {
      const row = await open({ builder: text(BUILDER), disk });
      await row.getByRole('button', { name: 'Use SiteOrigin Builder’s version' }).waitFor();
      expect(await row.getByText('Merge the two, difference by difference').count()).toBe(0);
      await page.context().close();
    }
    // The last context is closed in afterEach: open one more so it has one to close.
    await open({ builder: text(BUILDER), disk: text(BUILDER) });
    expect(await page.getByText('Merge the two, difference by difference').count()).toBe(0);
  });
});
