/**
 * Merging a file conflict difference by difference in Project health, in a real browser (#4624, #6862): compared, a
 * project document whose two versions are text offers each difference as the cards that keep its sides, none chosen
 * until the author chooses, and Both only where each side sets something the other doesn't. It shows the page after
 * the merge with each difference's surviving words and where they came from, holds a merge it couldn't read or that
 * sets a field twice, saying so at the difference, and asks main to write exactly what it shows over the file
 * compared. A file that is not text is settled whole, as before.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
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
  `const conflicts = [{ path: ${JSON.stringify(PATH)}, reason: 'Changed outside SiteOrigin Studio.', kind: 'canonical' }];`,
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
  '  "description": "From SiteOrigin Studio",',
  '  "a": 1,',
  '  "b": 2,',
  '  "c": 3,',
  '  "tagline": "Old",',
  '  "end": true',
  '}'
);
const DISK = lines(
  '{',
  '  "name": "Studio",',
  '  "description": "From disk",',
  '  "a": 1,',
  '  "b": 2,',
  '  "c": 3,',
  '  "motto": "New",',
  '  "end": true',
  '}'
);
const MERGE = 'Merge the two versions of Site settings, difference by difference';
const text = (t: string) => ({ state: 'text', text: t });

describe.skipIf(!browserInstalled)('merging a file conflict difference by difference (#4624, #6862)', { timeout: 60_000 }, () => {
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
  const texts = async (l: Locator) => (await l.allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim());

  it('offers each difference as the cards that keep its sides, none chosen, and sends exactly the page it shows', async () => {
    const row = await open({ builder: text(BUILDER), disk: text(DISK) });
    // The whole-file choices are still there, the merge under them, named for the file.
    await expect.poll(() => row.getByRole('button', { name: 'Use SiteOrigin Studio’s version' }).count()).toBe(1);
    await expect.poll(() => row.getByRole('button', { name: 'Keep the file on disk' }).count()).toBe(1);
    await row.getByText(MERGE).click();
    await expect.poll(() => row.getByRole('group', { name: /^Difference \d of 2/ }).count()).toBe(2);
    const first = row.getByRole('group', { name: /^Difference 1 of 2/ });
    const second = row.getByRole('group', { name: /^Difference 2 of 2/ });
    // Named by what they set, with the state in the legend; each side's words on its card, not the file's syntax.
    expect(await texts(first.locator('legend'))).toEqual(['Difference 1 of 2 Description Not chosen yet']);
    expect(await texts(second.locator('legend'))).toEqual(['Difference 2 of 2 Tagline and motto Not chosen yet']);
    expect(await texts(first.locator('.merge-option-value'))).toEqual(['From SiteOrigin Studio', 'From disk']);
    expect(await texts(second.locator('.merge-field'))).toEqual(['Tagline Old', 'Motto New']);
    // Nothing is chosen until the author chooses; Both only where each side sets something the other doesn't.
    expect(await row.getByRole('radio', { checked: true }).count()).toBe(0);
    expect(await first.getByRole('radio', { name: /^Both/ }).count()).toBe(0);
    expect(await second.getByRole('radio', { name: /^Both/ }).count()).toBe(1);
    const tally = row.locator('.merge-tally');
    expect(await tally.textContent()).toBe(
      'Choose which version to keep for each difference. Where you leave the choice open, SiteOrigin Studio’s version is used.'
    );
    expect(await texts(row.locator('.merge-outcome-source'))).toEqual([
      'SiteOrigin Studio’s version by default',
      'SiteOrigin Studio’s version by default'
    ]);
    await first.getByRole('radio', { name: 'The file on disk' }).check();
    await second.getByRole('radio', { name: /^Both/ }).check();
    await expect.poll(() => tally.textContent()).toBe('All 2 chosen: 1 from the file on disk and 1 with both.');
    // The page after the merge: each difference's surviving words beside where they came from.
    expect(await texts(row.locator('.merge-outcome-words'))).toEqual(['From disk', 'Tagline OldMotto New']);
    expect(await texts(row.locator('.merge-outcome-source'))).toEqual(['From the file on disk', 'Both, SiteOrigin Studio’s first']);
    expect(await texts(row.locator('.merge-commit > span'))).toEqual([
      'Writes Site settings with 1 difference from the file on disk and 1 with both versions. Both whole versions are kept under Saved copies.'
    ]);
    // The merged file itself, each difference marked with where its lines came from, Both's second side included.
    await row.getByRole('button', { name: 'Merged file text' }).click();
    expect(await texts(row.locator('.merge-file-marker'))).toEqual([
      'Difference 1, from the file on disk',
      'Difference 2, both, SiteOrigin Studio’s first',
      'Difference 2 continues with the file on disk’s lines'
    ]);
    const merged = lines(
      '{',
      '  "name": "Studio",',
      '  "description": "From disk",',
      '  "a": 1,',
      '  "b": 2,',
      '  "c": 3,',
      '  "tagline": "Old",',
      '  "motto": "New",',
      '  "end": true',
      '}'
    );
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
          .getByText('Site settings now uses the merged version. The edited file and SiteOrigin Studio’s version are under Saved copies.')
          .count()
      )
      .toBeGreaterThan(0);
  });

  it('holds a merge that is not a file it can read, and says so at the difference kept both ways', async () => {
    const row = await open({
      builder: text(lines('{', '  "name": "Studio",', '  "tagline": "Old"', '}')),
      disk: text(lines('{', '  "name": "Studio",', '  "motto": "New"', '}'))
    });
    await row.getByText(MERGE).click();
    // One difference: headed by what it sets alone.
    const only = row.getByRole('group', { name: /^Tagline and motto/ });
    await only.getByRole('radio', { name: /^Both/ }).check();
    await expect
      .poll(() => only.getByRole('alert').textContent())
      .toBe('Both together don’t make a file SiteOrigin Studio can read. Choose one version.');
    const use = row.getByRole('button', { name: 'Use the merged version' });
    expect(await use.getAttribute('aria-disabled')).toBe('true');
    // Held, not disabled: it stays focusable and says why, and a press does nothing.
    await use.click({ force: true });
    expect(await page.evaluate('window.__resolved.length')).toBe(0);
    // One version chosen instead: the error goes, and the merge can be used.
    await only.getByRole('radio', { name: 'The file on disk' }).check();
    await expect.poll(() => only.getByRole('alert').count()).toBe(0);
    expect(await use.getAttribute('aria-disabled')).toBeNull();
  });

  it('holds a merge that sets a field twice, at both differences that set it, but never a version’s own', async () => {
    // The title moved down and changed on disk: kept where it was from Studio and where it went from disk, the file
    // would set it twice and keep the last, whatever the merge said it kept.
    const builder = lines('{', '  "title": "About",', '  "route": "/a",', '  "x": 1', '}');
    const disk = lines('{', '  "route": "/a",', '  "x": 1,', '  "title": "About the studio"', '}');
    const row = await open({ builder: text(builder), disk: text(disk) });
    await row.getByText(MERGE).click();
    await row
      .getByRole('group', { name: /^Difference 2 of 2/ })
      .getByRole('radio', { name: 'The file on disk' })
      .check();
    await expect
      .poll(() => texts(row.getByRole('alert')))
      .toEqual([
        'Difference 2 also sets the title here, and the file keeps only one. Choose so just one of them does.',
        'Difference 1 also sets the title here, and the file keeps only one. Choose so just one of them does.'
      ]);
    expect(await texts(row.locator('.merge-commit > span'))).toEqual([
      'Differences 1 and 2 each set the title, and the file keeps only one. Keep it in just one of them.'
    ]);
    expect(await row.getByRole('button', { name: 'Use the merged version' }).getAttribute('aria-disabled')).toBe('true');
    // Both from disk is the file on disk whole: never held.
    await row
      .getByRole('group', { name: /^Difference 1 of 2/ })
      .getByRole('radio', { name: 'The file on disk' })
      .check();
    await expect.poll(() => row.getByRole('alert').count()).toBe(0);
    expect(await row.getByRole('button', { name: 'Use the merged version' }).getAttribute('aria-disabled')).toBeNull();
  });

  it('keeps the picks when the versions are hidden and compared again', async () => {
    const row = await open({ builder: text(BUILDER), disk: text(DISK) });
    await row.getByText(MERGE).click();
    await row
      .getByRole('group', { name: /^Difference 1 of 2/ })
      .getByRole('radio', { name: 'The file on disk' })
      .check();
    await row.getByRole('button', { name: 'Hide versions' }).click();
    await row.getByRole('button', { name: 'Compare versions' }).click();
    // Closed again, the merge says how far it got.
    await expect.poll(() => row.getByText(`${MERGE} (1 of 2 chosen)`).count()).toBe(1);
    await row.getByText(MERGE).click();
    expect(
      await row
        .getByRole('group', { name: /^Difference 1 of 2/ })
        .getByRole('radio', { name: 'The file on disk' })
        .isChecked()
    ).toBe(true);
  });

  it('says beside the merge why it was refused, and reads the versions again when the file changed', async () => {
    const newer = DISK.replace('"b": 2', '"b": 20');
    const row = await open(
      { builder: text(BUILDER), disk: text(DISK) },
      { ok: false, changed: true, message: 'The file changed since you compared the versions. Look again, then choose.' },
      { builder: text(BUILDER), disk: text(newer) }
    );
    await row.getByText(MERGE).click();
    await row
      .getByRole('group', { name: /^Difference 2 of 2/ })
      .getByRole('radio', { name: 'The file on disk' })
      .check();
    await row.getByRole('button', { name: 'Use the merged version' }).click();
    await expect
      .poll(() => row.getByRole('alert').textContent())
      .toBe('The file changed since you compared the versions. Look again, then choose.');
    // Read on comparing, again just before the merge, and once more after it was refused for a changed file.
    await expect.poll(() => page.evaluate('window.__compares')).toBe(3);
    // Focus carries on from the row's Compare control, as the merge it was in goes while the versions are read.
    expect(await page.evaluate('document.activeElement?.textContent')).toMatch(/versions/);
    // The newer file's differences, none chosen: no pick made for the older one is kept.
    await row.getByText(MERGE).click();
    await expect.poll(() => row.getByRole('group', { name: /^Difference \d of 3/ }).count()).toBe(3);
    expect(await row.getByRole('radio', { checked: true }).count()).toBe(0);
    // Hidden, the versions take the refusal with them.
    await row.getByRole('button', { name: 'Hide versions' }).click();
    expect(await row.getByRole('alert').count()).toBe(0);
  });

  it('settles a file that is not text whole, with no merge offered', async () => {
    for (const disk of [{ state: 'binary', size: 10 }, { state: 'missing' }, { state: 'too-large' }]) {
      const row = await open({ builder: text(BUILDER), disk });
      await row.getByRole('button', { name: 'Use SiteOrigin Studio’s version' }).waitFor();
      expect(await row.getByText(MERGE).count()).toBe(0);
      await page.context().close();
    }
    // The last context is closed in afterEach: open one more so it has one to close.
    await open({ builder: text(BUILDER), disk: text(BUILDER) });
    expect(await page.getByText(MERGE).count()).toBe(0);
  });
});
