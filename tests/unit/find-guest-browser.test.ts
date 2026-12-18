/**
 * Find and replace for a live session's guests (#2189), in a real browser over the real dialog and store: a copy
 * editor can replace the words it may change, a collaborator's host-only matches start held and unticked, and an Open
 * that would lead nowhere a guest can go is turned off.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { GuestRole } from '@shared/live/limits';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { copyEditableProps } from '@engine/copy-editor';
import { inlineProjectWorker } from './fixtures/inline-project-worker';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://find-guest.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { FindReplaceModal } from ${renderer('panels/FindReplace')};`,
  `import { useStore } from ${renderer('store')};`,
  'window.__store = useStore;',
  `import { remoteOpening, COPY_ONLY_REASON } from ${JSON.stringify(resolve('src/shared/remote-snapshot'))};`,
  // The editor as a guest admitted to the host's project shows it: the join's opening, and a copy editor's grant.
  'const { state, role, paused } = window.project;',
  "const readOnly = role === 'copy-editor' ? { reason: paused ? 'The host is reconnecting.' : COPY_ONLY_REASON, canUnlock: false, copyOnly: { props: window.grant, paused } } : undefined;",
  "flushSync(() => useStore.setState({ screen: 'editor', remote: { ...useStore.getState().remote, phase: 'admitted', joinId: 'j1', role }, snapshot: { workspaceKey: remoteOpening('j1'), revision: 1, state, ...(readOnly ? { readOnly } : {}) }, modal: { kind: 'find' } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(FindReplaceModal, window.project.props ?? { initial: 'Acme' })));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
      inlineProjectWorker(),
      {
        name: 'find-guest',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Find and replace did not bundle');
  return chunk.code;
}

/** The business starter named for Acme, with a published post and a draft naming it, and a paragraph of the home page's own that does. */
function site(): ProjectState {
  let s = applyOperations(createStarterState('business', 'Acme Kilns', false), [
    { type: 'collection.create', collectionId: 'posts', name: 'Posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_launch',
      title: 'Launching Acme Kilns',
      draft: false,
      publishedAt: '2026-01-02'
    },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_plans', title: 'Planning at Acme Kilns' }
  ]).state;
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  s = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, primitive: 'paragraph', text: 'Acme fires on Fridays.' }]).state;
  return s;
}

describe.skipIf(!browserInstalled)('Find and replace for a live session’s guests (#2189)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    script = await bundle();
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const open = async (role: GuestRole, paused = false, props?: object) => {
    const state = site();
    const data = JSON.stringify({ state, role, paused, props }).replace(/</g, '\\u003c');
    const grant = JSON.stringify(copyEditableProps(state));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE};window.project=${data};window.grant=${grant}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByRole('dialog').waitFor();
  };
  const replaceWith = async (text: string) => {
    await page.getByRole('button', { name: 'Replace…' }).click();
    await page.getByLabel('Replace with').fill(text);
  };
  const replaceButton = () => page.getByRole('dialog').locator('.btn-primary');
  const groupOf = (name: RegExp) => page.locator('[data-group]').filter({ has: page.locator('.find-group-head', { hasText: name }) });

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('opens a sample contact’s Replace everywhere ready to type the replacement, and its Find on pages in find mode (#4113)', async () => {
    await open('collaborator', false, { initial: 'hello@example.com', sample: 'email', replace: true });
    await expect.poll(() => page.getByLabel('Replace with').count()).toBe(1);
    await expect.poll(() => page.locator(':focus').getAttribute('placeholder')).toBe('The new email address');
    await page.close();
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await open('collaborator', false, { initial: 'hello@example.com', sample: 'email' });
    expect(await page.getByLabel('Replace with').count()).toBe(0);
    await expect.poll(() => page.locator(':focus').getAttribute('placeholder')).toBe('Words or an address, such as books@example.org');
  });

  it('lets a copy editor replace the words of a page’s own text, and holds the rest for the host', async () => {
    await open('copy-editor');
    await replaceWith('Birch');
    await expect.poll(() => replaceButton().isEnabled()).toBe(true);
    expect(await replaceButton().innerText()).toMatch(/^Replace \d+ match/);
    // No hold on the whole dialog: the copy editor's role note is not a reason it can't replace.
    expect(await page.locator('.foot-blocked').count()).toBe(0);
    // The paragraph's words are chosen; the site's details are held, unticked, with why.
    const home = page.locator('li.find-match:not(.blocked)', { hasText: 'fires on Fridays' });
    expect(await home.getByRole('checkbox').isChecked()).toBe(true);
    const details = groupOf(/Site details/);
    expect(await details.locator('li.find-match.blocked').count()).toBeGreaterThan(0);
    expect(await details.locator('li input:checked').count()).toBe(0);
    expect(await details.innerText()).toContain('Only the host can change the site’s details.');
    expect(await details.innerText()).toContain('for the host only');
  });

  it('offers Whole word beside Match case: a short search stops matching inside longer words (#4142)', async () => {
    await open('copy-editor', false, { initial: 'Fri' });
    const inFridays = page.locator('li.find-match', { hasText: 'fires on Fridays' });
    await expect.poll(() => inFridays.count()).toBeGreaterThan(0);
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Whole word').check();
    await expect.poll(() => inFridays.count()).toBe(0);
    // It combines with Match case, and both can be turned off again.
    await dialog.getByLabel('Match case').check();
    expect(await dialog.getByLabel('Whole word').isChecked()).toBe(true);
    await dialog.getByLabel('Whole word').uncheck();
    await expect.poll(() => inFridays.count()).toBeGreaterThan(0);
  });

  it('holds a paused copy editor’s Replace, keeping its choices', async () => {
    await open('copy-editor', true);
    await replaceWith('Birch');
    expect(await page.locator('li.find-match:not(.blocked)', { hasText: 'fires on Fridays' }).getByRole('checkbox').isChecked()).toBe(true);
    expect(await replaceButton().isEnabled()).toBe(false);
    expect(await page.locator('.foot-blocked').innerText()).toContain('The host is reconnecting.');
  });

  it('starts a collaborator’s host-only matches held and unticked, and turns off an Open that leads nowhere it can go, but not an entry’s (#2187, #4323)', async () => {
    await open('collaborator');
    await replaceWith('Birch');
    await expect.poll(() => replaceButton().isEnabled()).toBe(true);
    const details = groupOf(/Site details/);
    expect(await details.locator('li.find-match').count()).toBeGreaterThan(0);
    expect(await details.locator('li.find-match:not(.blocked)').count()).toBe(0);
    expect(await details.locator('li input:checked').count()).toBe(0);
    // A draft's words are a collaborator's (#2187), and open in the post writer.
    expect(
      await groupOf(/Planning/)
        .locator('li.find-match:not(.blocked)')
        .count()
    ).toBeGreaterThan(0);
    // A published post's are the host's (#4323): held, unticked, with why, and still open in the post writer to read.
    const live = groupOf(/Launching/);
    expect(await live.locator('li.find-match').count()).toBeGreaterThan(0);
    expect(await live.locator('li.find-match:not(.blocked)').count()).toBe(0);
    expect(await live.locator('li input:checked').count()).toBe(0);
    expect(await live.innerText()).toContain('Only the host can change a published entry.');
    const openLive = live.getByRole('button', { name: /^Open .* in the post writer$/ }).first();
    expect(await openLive.isEnabled()).toBe(true);
    // Nor are the site's details, whose fields in Site styles would only fail to save.
    expect(
      await groupOf(/Site details/)
        .getByRole('button', { name: /^Open / })
        .first()
        .isDisabled()
    ).toBe(true);
    // A page's own words are the collaborator's, and open in its Inspector.
    expect(
      await page
        .locator('li.find-match', { hasText: 'fires on Fridays' })
        .getByRole('button', { name: /^Open / })
        .isEnabled()
    ).toBe(true);
    expect(await page.getByRole('dialog').innerText()).toMatch(/\d+ for the host only/);
    // The published post opens, to read.
    await openLive.click();
    await expect
      .poll(() =>
        page.evaluate(() => (globalThis as unknown as { __store: { getState: () => { post: unknown } } }).__store.getState().post)
      )
      .toEqual({ collectionId: 'posts', entryId: 'en_launch' });
  });
});
