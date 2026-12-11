/**
 * Restoring one page, entry or media file from a saved version's review (#4619), in History's Saved versions: each
 * item the review lists has its own Restore beside Restore this version, says what it is, where it is and what became
 * of it since, and waits while the project is held or the review is out of date. A file there now is replaced only once
 * the author agrees. The real panel, store and styles in a real browser; the main process is a stand-in.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { listThemes } from '@catalogue/index';
import type { VersionRestoreItem, VersionReview } from '@shared/api';
// The panel is bundled from a string below, which Vitest's import graph can't see: this lets a change pick this test.
import '../../src/renderer/src/panels/SavedVersions.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://saved-version-items.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  `import ${renderer('panels/Dialogs.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SavedVersionsPanel } from ${renderer('panels/SavedVersions')};`,
  `import { getConfirm, useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  "const snapshot = (revision, extra) => ({ workspaceKey: 'w1', revision, state: window.__project, conflicts: [], diagnostics: [], versions: window.__versions, ...extra });",
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(1), viewport: 1280 }));",
  "const root = createRoot(document.getElementById('root'));",
  "flushSync(() => root.render(h('div', { style: { width: 900, height: 760, display: 'flex', flexDirection: 'column' } }, h(SavedVersionsPanel, { active: true, foot: document.getElementById('foot'), onBusy: () => {} }))));",
  'window.bump = (revision, extra) => flushSync(() => useStore.setState({ snapshot: snapshot(revision, extra) }));',
  'window.question = () => getConfirm()?.title ?? null;',
  'window.answer = (ok) => getConfirm()?.resolve(ok);',
  'window.toasts = () => useStore.getState().toasts.map((t) => [t.kind, t.text, !!t.action]);',
  // Another version's review asked for from elsewhere (Site settings' "Restore original handover…"), over the one shown.
  "window.reviewOf = (id) => flushSync(() => useStore.setState({ modal: { kind: 'history', tab: 'versions', versionId: id, opening: 'w1' } }));"
].join('\n');

/** The main process: the review the test sets (window.review), and each item restore recorded and answered as set. */
const BRIDGE = `
  window.calls = [];
  const project = {
    reviewVersion: async (id) => {
      window.calls.push(['review', id]);
      if (window.holdReview) await new Promise((r) => (window.releaseReview = r));
      return { ok: true, review: window.review };
    },
    restoreVersionItem: async (id, revision, target, key) => {
      window.calls.push(['restore', id, revision, target, key]);
      if (window.hold) await new Promise((r) => (window.release = r));
      return window.restored;
    }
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
        name: 'saved-version-items',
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

const none = { back: [], gone: [], changed: [] };
const HASH = 'b'.repeat(64);
const items: VersionRestoreItem[] = [
  {
    kind: 'page',
    path: 'siteorigin/pages/pg_about.json',
    title: 'About',
    detail: '/about/',
    status: 'changed',
    current: 'a'.repeat(64),
    design: true
  },
  {
    kind: 'entry',
    path: 'siteorigin/collections/posts/entries/en_winter.json',
    title: 'Winter workshop',
    detail: 'Posts',
    status: 'back',
    current: null,
    design: false
  },
  {
    kind: 'entry',
    path: 'siteorigin/collections/news/entries/en_oldnews.json',
    title: 'Old news',
    detail: 'News',
    status: 'back',
    current: null,
    problem: 'Its collection, “News”, is no longer in the site. Restore the whole version to bring it back.',
    design: false
  },
  {
    kind: 'media',
    path: 'static/assets/logo.png',
    title: 'logo.png',
    detail: 'static/assets',
    status: 'changed',
    current: HASH,
    design: false
  },
  {
    kind: 'media',
    path: 'static/fonts/brand.woff2',
    title: 'brand.woff2',
    detail: 'static/fonts',
    status: 'back',
    current: null,
    design: true
  }
];
const review: VersionReview = {
  revision: 1,
  pages: { ...none, changed: ['About'] },
  entries: { ...none, back: ['Winter workshop', 'Old news'] },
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
  files: ['static/assets/logo.png', 'static/fonts/brand.woff2'],
  replaced: ['static/assets/logo.png'],
  left: [],
  others: [],
  missing: [],
  unchanged: false,
  items: [],
  restorable: items
};

describe.skipIf(!browserInstalled)('restoring one item from a saved version’s review (#4619)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = createStarterState('blank', 'Saved items', false);
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const versions = {
    list: [
      { id: 'v1', name: 'Before launch', time: '2026-11-20T09:00:00.000Z', auto: false, pages: 2, bytes: 1000, missing: [] },
      { id: 'v2', name: 'First draft', time: '2026-11-10T09:00:00.000Z', auto: false, pages: 2, bytes: 1000, missing: [] }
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
    const context = await browser.newContext({ viewport: { width: 1000, height: 900 }, reducedMotion: 'reduce' });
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
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><div id="foot"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__versions = ${json(versions)}; window.__packs = ${json(listThemes())}; window.review = ${json(review)}; window.restored = { ok: true, revision: 2, entryId: 'e1' };</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('li[data-version="v1"] [data-row-action="restore"]').click();
    await rows().first().waitFor();
  }

  const calls = () => page.evaluate<unknown[][]>('window.calls');
  const run = (script: string) => page.evaluate(script);
  const section = () => page.getByTestId('version-items');
  const rows = () => section().locator('li');
  const button = (name: string) => section().getByRole('button', { name });
  const restores = async () => (await calls()).filter((c) => c[0] === 'restore');

  it('lists each item with what became of it and where it is, each with a Restore of its own', async () => {
    await open();
    expect(await section().getByRole('heading').textContent()).toBe('Restore one at a time');
    const text = await rows().evaluateAll((li) =>
      li.map((el) => {
        const l = el as unknown as { querySelector(selector: string): { textContent: string | null } | null };
        return [
          l.querySelector('.badge')?.textContent,
          l.querySelector('.version-item-title')?.textContent,
          l.querySelector('.version-item-place')?.textContent,
          l.querySelector('.version-item-why')?.textContent ?? null
        ];
      })
    );
    expect(text).toEqual([
      ['Changed', 'About', 'Page at /about/', null],
      ['Deleted', 'Winter workshop', 'Entry in Posts', null],
      ['Deleted', 'Old news', 'Entry in News', items[2].problem],
      ['Changed', 'logo.png', 'File in static/assets', null],
      ['Missing', 'brand.woff2', 'File in static/fonts', null]
    ]);
    // Each Restore names its item; one that can't go back on its own offers nothing.
    expect(await button('Restore page “About”').isEnabled()).toBe(true);
    expect(await button('Restore entry “Winter workshop”').isEnabled()).toBe(true);
    expect(await button('Restore entry “Old news”').isDisabled()).toBe(true);
    expect(await button('Restore file logo.png').isEnabled()).toBe(true);
    // Where it is is read with its button.
    expect(await button('Restore file logo.png').getAttribute('aria-describedby')).toBe('version-item-3-place');
    expect(await button('Restore entry “Old news”').getAttribute('aria-describedby')).toBe('version-item-2-place version-item-2-why');
    // Restore this version is still the whole site's.
    expect(await page.getByTestId('restore-version').isEnabled()).toBe(true);
  });

  it('puts back a page as the review saw it, with Undo, and stays on the review', async () => {
    await open();
    await button('Restore page “About”').click();
    await expect
      .poll(restores)
      .toEqual([['restore', 'v1', 1, { path: items[0].path, current: items[0].current, designOwner: null }, 'w1']]);
    await expect.poll(() => run('window.toasts()')).toEqual([['success', 'Restored “About” from “Before launch”.', true]]);
    expect(await page.getByTestId('version-review').count()).toBe(1);
    // The new revision brings the review up to date by itself.
    await run('window.bump(2)');
    await expect.poll(async () => (await calls()).filter((c) => c[0] === 'review').length).toBe(2);
  });

  it('replaces a file there now only once the author agrees', async () => {
    await open();
    await button('Restore file logo.png').click();
    await expect.poll(() => run('window.question()')).toBe('Replace this file?');
    await run('window.answer(false)');
    await page.waitForTimeout(100);
    expect(await restores()).toEqual([]);

    await run('window.restored = { ok: true, revision: 1, backup: { id: "b1", name: "Before restoring “logo.png”" } }');
    await button('Restore file logo.png').click();
    await expect.poll(() => run('window.question()')).toBe('Replace this file?');
    await run('window.answer(true)');
    await expect
      .poll(restores)
      .toEqual([['restore', 'v1', 1, { path: 'static/assets/logo.png', current: HASH, replace: true, designOwner: null }, 'w1']]);
    await expect
      .poll(() => run('window.toasts()'))
      .toEqual([['success', 'Restored logo.png from “Before launch”. The file it replaced is kept in Saved versions.', false]]);
    // A file put back changes no document: the review is worked out again for it.
    await expect.poll(async () => (await calls()).filter((c) => c[0] === 'review').length).toBe(2);
  });

  it('puts back a missing file without asking, and holds Restore until the review has caught up', async () => {
    await open();
    await run('window.holdReview = true');
    await run('window.restored = { ok: true, revision: 1 }');
    await button('Restore file brand.woff2').click();
    await expect
      .poll(restores)
      .toEqual([['restore', 'v1', 1, { path: 'static/fonts/brand.woff2', current: null, designOwner: null }, 'w1']]);
    expect(await run('window.question()')).toBeNull();
    await expect.poll(async () => (await calls()).filter((c) => c[0] === 'review').length).toBe(2);
    // The rows shown are from before the restore until the review lands: nothing can be restored from them meanwhile.
    expect(await button('Restore page “About”').isDisabled()).toBe(true);
    expect(await page.getByTestId('restore-version').isDisabled()).toBe(true);
    await run('window.review = { ...window.review, restorable: window.review.restorable.slice(0, 4) }');
    await run('window.releaseReview()');
    await expect.poll(() => button('Restore page “About”').isEnabled()).toBe(true);
    expect(await rows().count()).toBe(4);
  });

  it('still replaces the file once agreed when the review was brought up to date while it asked', async () => {
    await open();
    await button('Restore file logo.png').click();
    await expect.poll(() => run('window.question()')).toBe('Replace this file?');
    // The site moved on while the question was open: the review is brought up to date in place.
    await run('window.review = { ...window.review, revision: 2 }');
    await run('window.bump(2)');
    await expect.poll(async () => (await calls()).filter((c) => c[0] === 'review').length).toBe(2);
    expect(await run('window.question()')).toBe('Replace this file?');
    await run('window.restored = { ok: true, revision: 2 }');
    await run('window.answer(true)');
    // Sent as the review it was asked from saw it: the main process says if that has changed since.
    await expect
      .poll(restores)
      .toEqual([['restore', 'v1', 1, { path: 'static/assets/logo.png', current: HASH, replace: true, designOwner: null }, 'w1']]);
  });

  it('takes the question back when another version’s review takes its place', async () => {
    await open();
    await button('Restore file logo.png').click();
    await expect.poll(() => run('window.question()')).toBe('Replace this file?');
    await run("window.reviewOf('v2')");
    await expect.poll(async () => (await calls()).filter((c) => c[0] === 'review').map((c) => c[1])).toEqual(['v1', 'v2']);
    await expect.poll(() => run('window.question()')).toBeNull();
    expect(await restores()).toEqual([]);
  });

  it('offers its items beside a problem that keeps the whole version from going back', async () => {
    await open();
    await run(
      `window.review = { ...window.review, problem: 'The code for “Hero” in “Before launch” has problems, so it can’t be restored.' }`
    );
    await page.getByRole('button', { name: 'All saved versions' }).click();
    await page.locator('li[data-version="v1"] [data-row-action="restore"]').click();
    await rows().first().waitFor();
    await expect(page.getByTestId('version-review').textContent()).resolves.toContain('has problems, so it can’t be restored');
    expect(await page.getByTestId('restore-version').isDisabled()).toBe(true);
    expect(await button('Restore page “About”').isEnabled()).toBe(true);
  });

  it('reviews again when the item changed since, and holds every Restore while one runs or the AI works', async () => {
    await open();
    await run('window.hold = true');
    await button('Restore entry “Winter workshop”').click();
    await expect.poll(restores).toHaveLength(1);
    for (const name of ['Restore page “About”', 'Restore entry “Winter workshop”', 'Restore file logo.png'])
      expect(await button(name).isDisabled()).toBe(true);
    await run(
      'window.restored = { ok: false, stale: true, message: "That changed since this version was reviewed. Check the review again before restoring it." }'
    );
    await run('window.release()');
    await expect.poll(async () => (await calls()).filter((c) => c[0] === 'review').length).toBe(2);
    await expect(page.getByTestId('version-review').textContent()).resolves.toContain('That changed since this version was reviewed.');
    expect(await run('window.toasts()')).toEqual([]);

    // While the AI works, every Restore waits.
    await rows().first().waitFor();
    await run('window.bump(1, { aiBusy: true })');
    for (const name of ['Restore page “About”', 'Restore entry “Winter workshop”', 'Restore file logo.png'])
      await expect.poll(() => button(name).isDisabled()).toBe(true);
  });

  it('keeps a page’s Restore from Content mode, which protects its design, while an entry’s stays', async () => {
    await open();
    await run("window.bump(1, { state: { ...window.__project, manifest: { ...window.__project.manifest, editingMode: 'content' } } })");
    await expect.poll(() => button('Restore page “About”').isDisabled()).toBe(true);
    expect(await rows().first().locator('.version-item-why').textContent()).toMatch(/^Part of the site’s design\. Content mode protects/);
    expect(await button('Restore entry “Winter workshop”').isEnabled()).toBe(true);
    // A file is held for what it is, not for being a file: the font is the design's, the picture isn't.
    expect(await button('Restore file brand.woff2').isDisabled()).toBe(true);
    expect(await button('Restore file logo.png').isEnabled()).toBe(true);
  });
});
