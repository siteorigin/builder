/**
 * Saved versions names the design branch on the canvas (#5438): the save form says a version saved now holds that
 * branch's design, and a version's review says restoring it changes that branch in place, without switching
 * conversations. Both follow whose design the site holds as main says it (#5406), not the conversation the chat has
 * open, so a switch held up while the chat shows another conversation, and a switch's Undo and Redo, name the right
 * one. The real panel, store and styles in a real browser; the main process is a stand-in.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { VersionReview } from '@shared/api';
// The panel is bundled from a string below, which Vitest's import graph can't see: this lets a change pick this test.
import '../../src/renderer/src/panels/SavedVersions.tsx?raw';
import '../../src/renderer/src/panels/CanvasBranchStatus.tsx?raw';
import '../../src/renderer/src/lib/canvas-branch.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://saved-versions-branch.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  `import ${renderer('panels/Dialogs.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SavedVersionsPanel } from ${renderer('panels/SavedVersions')};`,
  `import { useStore } from ${renderer('store')};`,
  "const snapshot = (revision, extra) => ({ workspaceKey: 'w1', revision, state: { manifest: {}, site: {} }, conflicts: [], diagnostics: [], versions: window.__versions, ...extra });",
  // The chat has the main conversation open, while the canvas holds the fork's design: a switch held up, say.
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(1, window.__canvas), conversation: window.__open, canvasConversations: { opening: 'w1', list: window.__list } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(SavedVersionsPanel, { active: true, foot: document.getElementById('foot'), onBusy: () => {} })));",
  'window.canvas = (revision, extra) => flushSync(() => useStore.setState({ snapshot: snapshot(revision, extra) }));',
  "window.listed = (list) => flushSync(() => useStore.setState({ canvasConversations: { opening: 'w1', list } }));"
].join('\n');

const BRIDGE = `
  window.saves = [];
  const project = {
    reviewVersion: async () => ({ ok: true, review: { ...window.review, revision: window.reviewAt ?? 1 } }),
    saveVersion: async (...args) => (window.saves.push(args), { ok: true, id: 'v2' }),
    restoreVersion: async (...args) => (window.saves.push(['restore', ...args]), { ok: true, revision: 2 })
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
        name: 'saved-versions-branch',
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

const lineage = { rootId: 'c_root', parentId: 'c_root', parentTitle: 'Homepage', throughMessageId: 'm1', turnNumber: 1 };
const ROOT = { id: 'c_root', title: 'Homepage' };
const FORK = { id: 'c_fork', title: 'Coastal', lineage };
const none = { back: [], gone: [], changed: [] };
const review: VersionReview = {
  revision: 1,
  pages: { ...none, changed: ['About'] },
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
  items: [],
  restorable: []
};
const versions = {
  list: [{ id: 'v1', name: 'Before launch', time: '2026-11-20T09:00:00.000Z', auto: false, pages: 1, bytes: 1000, missing: [] }],
  bytes: 1000
};

describe.skipIf(!browserInstalled)('Saved versions names the design branch on the canvas (#5438)', { timeout: 60_000 }, () => {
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

  async function open(canvas: object, chat: object | null = ROOT, list: object[] = [ROOT, FORK]) {
    const context = await browser.newContext({ viewport: { width: 900, height: 800 }, reducedMotion: 'reduce' });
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
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><div id="foot"></div><script>${BRIDGE}window.__versions = ${json(versions)}; window.__canvas = ${json(canvas)}; window.__open = ${json(chat)}; window.__list = ${json(list)}; window.review = ${json(review)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByRole('button', { name: 'Save version' }).waitFor();
  }

  const saving = () => page.getByTestId('version-save-branch');
  const restoring = () => page.getByTestId('version-review-branch');
  const reviewV1 = async () => {
    await page.locator('li[data-version="v1"] [data-row-action="restore"]').click();
    await page.getByTestId('restore-version').waitFor();
    await page.getByText('Restoring it:').waitFor();
  };

  it('names the branch on the canvas, not the conversation the chat has open, when saving and restoring', async () => {
    await open({ designOwner: 'c_fork' });
    expect(await saving().textContent()).toBe('A version saved now holds the design branch “Coastal”, which the canvas shows.');
    // The Save button is described by it, so the branch is said as it is pressed.
    expect(await page.getByRole('button', { name: 'Save version' }).getAttribute('aria-describedby')).toBe('version-save-branch');
    // And the name field, from which Enter saves.
    expect(await page.getByRole('textbox', { name: 'Version name' }).getAttribute('aria-describedby')).toBe('version-save-branch');

    await reviewV1();
    expect(await restoring().textContent()).toBe(
      'Restoring it changes the design branch “Coastal”, which the canvas shows, without switching conversations.'
    );
    expect(await page.getByTestId('restore-version').getAttribute('aria-describedby')).toBe('version-review-branch');
    expect(await page.locator('.version-review h3').getAttribute('aria-describedby')).toBe('version-review-when version-review-branch');
    // The review replaced the list and its form.
    expect(await saving().count()).toBe(0);
  });

  it('saves only the design it named: Save sends how many designs had been put on the site as it was pressed', async () => {
    await open({ designOwner: 'c_fork', designPuts: 4 });
    await page.getByRole('textbox', { name: 'Version name' }).fill('Coastal draft');
    await page.getByRole('button', { name: 'Save version' }).click();
    await expect.poll(() => page.evaluate('window.saves')).toEqual([['Coastal draft', 'w1', 4]]);
  });

  it('restores into the branch it named: Restore sends whose design the canvas showed as it was pressed', async () => {
    await open({ designOwner: 'c_fork' });
    await reviewV1();
    await page.getByTestId('restore-version').click();
    await expect
      .poll(() => page.evaluate('window.saves'))
      .toEqual([['restore', 'v1', 1, { files: [], replaced: [], others: [], designOwner: 'c_fork' }, 'w1']]);
  });

  it('follows a switch’s Undo and Redo while a review is open', async () => {
    await open({ designOwner: 'c_fork' });
    await reviewV1();
    expect(await restoring().textContent()).toContain('“Coastal”');

    // Undo of the switch gives the site back to the main conversation's design: nothing is said of a branch.
    await page.evaluate('window.reviewAt = 2; window.canvas(2, { designOwner: "c_root" })');
    await expect.poll(() => restoring().count()).toBe(0);
    await page.getByText('Restoring it:').waitFor();

    // Redo puts the branch back on the canvas: the review names it again.
    await page.evaluate('window.reviewAt = 3; window.canvas(3, { designOwner: "c_fork" })');
    await expect.poll(() => restoring().textContent()).toContain('the design branch “Coastal”');
  });

  it('says the design may be a branch’s while whose it is isn’t known, and names it once it is', async () => {
    // A switch that couldn't read its design kept the one there: no conversation is known to have it.
    await open({ designUnknown: true });
    expect(await saving().textContent()).toBe('A version saved now holds the design on the canvas, which may be a design branch’s.');
    await reviewV1();
    expect(await restoring().textContent()).toBe(
      'Restoring it changes the design on the canvas, which may be a design branch’s, without switching conversations.'
    );
  });

  it('says the design may be a branch’s while the conversations aren’t listed yet, and names the branch once they are', async () => {
    // Listed before the fork was made: whose design it is can't be told yet.
    await open({ designOwner: 'c_fork' }, ROOT, [ROOT]);
    expect(await saving().textContent()).toContain('which may be a design branch’s');
    await page.evaluate(`window.listed(${json([ROOT, FORK])})`);
    await expect.poll(() => saving().textContent()).toContain('the design branch “Coastal”');
  });

  it('says nothing of a branch while the canvas shows the main design', async () => {
    await open({ designOwner: 'c_root' });
    expect(await saving().count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Save version' }).getAttribute('aria-describedby')).toBeNull();
    await reviewV1();
    expect(await restoring().count()).toBe(0);
    expect(await page.locator('.version-review h3').getAttribute('aria-describedby')).toBe('version-review-when');
    expect(await page.getByTestId('restore-version').getAttribute('aria-describedby')).toBeNull();
  });

  it('says nothing of what restoring changes once the site already matches the version', async () => {
    await open({ designOwner: 'c_fork' });
    await page.evaluate('window.review = { ...window.review, unchanged: true }');
    await page.locator('li[data-version="v1"] [data-row-action="restore"]').click();
    await page.getByText('Your site already matches this version.').waitFor();
    expect(await restoring().count()).toBe(0);
    expect(await page.locator('.version-review h3').getAttribute('aria-describedby')).toBe('version-review-when');
  });
});
