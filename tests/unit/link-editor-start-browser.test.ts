/**
 * A link that opens as a web address (#4049): a footer social link's Profile, while it goes nowhere, shows its Web
 * address field ready to type in, saves nothing until an address is typed, and keeps No link when that is chosen.
 * The real editor runs in a real browser, under a parent that applies each change as the project does.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { linkableIndexes } from '@shared/archives';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import type { LinkValue } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://link-editor-start.test';
const DEV = 'http://preview.link-editor-start.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', 'panels/Inspector.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { LinkEditor } from ${src('renderer/src/panels/PropEditors')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  "const snapshot = (state) => ({ workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } });',
  'window.writes = [];',
  'window.edits = [];',
  'function Host({ state, start, startAs, words }) {',
  '  const [value, setValue] = useState(start);',
  // A change to the saved link made elsewhere (an undo, a change on disk), heard while the editor is open.
  '  window.resave = (v) => flushSync(() => setValue(v));',
  '  return h(LinkEditor, { value, state, label: "Profile", startAs, words, onChange: (v, edit) => { window.writes.push(v); window.edits.push(edit); setValue(v); } });',
  '}',
  'window.link = (state, start, startAs, words) => {',
  "  flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state), runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Host, { state, start, startAs, words })));",
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'link-editor-start',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The link editor did not bundle');
  return chunk.code;
}

const none: LinkValue = { type: 'none', target: '' };

describe.skipIf(!browserInstalled)('A link that opens as a web address (#4049)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const open = async (start: LinkValue, startAs?: 'url', state = createStarterState('business', 'Studio', false), words?: string) => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="dock" style="width: 340px; height: 760px; overflow: auto"><div id="dock-panel-inspect"><div id="root"></div></div></aside><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(
      ([s, v, as, w]) => (globalThis as unknown as { link(s: unknown, v: unknown, as: unknown, w: unknown): void }).link(s, v, as, w),
      [state as unknown, start as unknown, (startAs ?? null) as unknown, words as unknown] as const
    );
  };
  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const writes = () => page.evaluate<LinkValue[]>('window.writes');
  const kind = () => page.locator('select').first();
  const address = () => page.getByRole('textbox', { name: 'Profile web address' });
  /** Whether the focus is in the address field. */
  const focused = () => page.evaluate<boolean>(`document.activeElement?.getAttribute('aria-label') === 'Profile web address'`);

  it('opens a link that goes nowhere as a web address, ready to type in, and saves it once typed', async () => {
    await open(none, 'url');
    await expect.poll(() => kind().inputValue()).toBe('url');
    expect(await address().isVisible()).toBe(true);
    expect(await address().inputValue()).toBe('');
    // Opening the field moves nothing: focus stays where the author was.
    expect(await focused()).toBe(false);
    // Nothing is saved until there is an address.
    expect(await writes()).toEqual([]);
    await address().fill('https://instagram.com/studio');
    await address().press('Enter');
    await expect.poll(writes).toEqual([{ type: 'url', target: 'https://instagram.com/studio' }]);
    expect(await kind().inputValue()).toBe('url');
  });

  it('keeps No link when it is chosen, and a link with somewhere to go as it is', async () => {
    await open(none, 'url');
    expect(await address().count()).toBe(1);
    await kind().selectOption('none');
    await expect.poll(() => address().count()).toBe(0);
    expect(await kind().inputValue()).toBe('none');
    expect(await writes()).toEqual([]);
    // Choosing Web address again opens its field, with the focus in it.
    await kind().selectOption('url');
    await expect.poll(focused).toBe(true);
    await context.close();
    await open({ type: 'email', target: 'hello@example.com' }, 'url');
    expect(await kind().inputValue()).toBe('email');
  });

  it('keeps No link when a saved address is cleared with it', async () => {
    await open({ type: 'url', target: 'https://instagram.com/studio' }, 'url');
    expect(await address().inputValue()).toBe('https://instagram.com/studio');
    await kind().selectOption('none');
    await expect.poll(writes).toEqual([none]);
    expect(await kind().inputValue()).toBe('none');
    expect(await address().count()).toBe(0);
  });

  it('keeps its address field, focus and all, while the saved address is cleared under it', async () => {
    await open({ type: 'url', target: 'https://instagram.com/studio' }, 'url');
    await address().focus();
    await page.evaluate((v) => (globalThis as unknown as { resave(v: unknown): void }).resave(v), none as unknown);
    await expect.poll(() => address().inputValue()).toBe('');
    expect(await kind().inputValue()).toBe('url');
    expect(await focused()).toBe(true);
    expect(await writes()).toEqual([]);
  });

  it('opens a link that goes nowhere as No link when nothing asks otherwise', async () => {
    await open(none);
    expect(await kind().inputValue()).toBe('none');
    expect(await address().count()).toBe(0);
  });

  it('finds a collection’s index in the page search, and links it as Collection index does (#6930)', async () => {
    const state = applyOperations(createStarterState('business', 'Studio', false), [
      { type: 'collection.create', collectionId: 'posts' } as EditOperation,
      { type: 'collection.create', collectionId: 'work' } as EditOperation
    ]).state;
    const home = state.site.homePageId;
    const [other, index] = linkableIndexes(state);
    await open({ type: 'page', target: home, newTab: true }, undefined, state);
    await page.locator('.insp-page-btn').click();
    const search = page.getByRole('combobox', { name: 'Search pages' });
    // Home and the index both have an address the search matches.
    await search.fill('/');
    await expect.poll(() => page.getByRole('option', { name: `${state.pages[home].title} /` }).count()).toBeGreaterThan(0);
    const option = page.getByRole('option', { name: `${index.name} Collection index ${index.route}` });
    expect(await option.count()).toBe(1);
    await search.fill(index.name);
    const rows = page.locator('.insp-page-pick [role="option"]');
    await expect.poll(() => rows.count()).toBe(1);
    expect(await rows.filter({ hasText: other.route }).count()).toBe(0);
    await option.click();
    await expect.poll(writes).toEqual([{ type: 'collection', target: index.id, newTab: true }]);
    await expect.poll(() => kind().inputValue()).toBe('collection');
    await expect.poll(() => page.evaluate<string>('document.activeElement?.getAttribute("aria-label")')).toBe('Profile collection');
  });

  it('names a draft page as one in the page list, and on the button once it is chosen (#5849)', async () => {
    const state = createStarterState('business', 'Studio', false);
    const [home, draft] = state.site.pageOrder;
    state.pages[draft].draft = true;
    const { title, route } = state.pages[draft];
    await open({ type: 'page', target: home }, undefined, state);
    const button = page.locator('.insp-page-btn');
    await button.click();
    const option = page.getByRole('option', { name: `${title} Draft ${route}` });
    expect(await option.isVisible()).toBe(true);
    expect(await page.getByRole('option').filter({ hasText: 'Draft' }).count()).toBe(1);
    await option.click();
    await expect.poll(writes).toEqual([{ type: 'page', target: draft }]);
    expect(await button.getAttribute('aria-label')).toBe(`Profile page: ${title}, Draft, ${route}`);
  });

  it('offers the sections of an entry and of its page’s layout, keeps the query, and says when one is gone (#6187)', async () => {
    const post = (entryId: string, title: string, body: unknown) => ({
      type: 'entry.create',
      collectionId: 'news',
      entryId,
      title,
      draft: false,
      body
    });
    const state = applyOperations(createStarterState('blank', 'Studio', false), [
      { type: 'collection.create', collectionId: 'news', name: 'News', route: '/news/' },
      post('en_first', 'First', [
        { type: 'h2', id: 'plans', spans: [{ text: 'Plans' }] },
        { type: 'p', spans: [{ text: 'Said ' }, { text: 'a note', id: 'fn-1' }] }
      ]),
      post('en_second', 'Second', [])
    ] as EditOperation[]).state;
    Object.values(state.collections.news.settings.template!.nodes)[0].anchor = 'contact';
    const saved: LinkValue = { type: 'entry', target: 'en_first', anchor: 'gone', query: '?x=1' };
    await open(saved, undefined, state);
    const section = page.getByRole('combobox', { name: 'Profile section of the entry' });
    expect(await section.locator('option').allInnerTexts()).toEqual(['Top of page', '#gone (not found)', 'Plans', 'a note', '#contact']);
    expect(await page.locator('.field-error').innerText()).toContain('“#gone” isn’t in the text of “First”');
    await section.selectOption('contact');
    await expect.poll(writes).toEqual([{ ...saved, anchor: 'contact' }]);
    expect(await page.locator('.field-error').count()).toBe(0);
    await section.selectOption('');
    await expect.poll(async () => (await writes()).at(-1)).toEqual({ type: 'entry', target: 'en_first', query: '?x=1' });
    await section.selectOption('fn-1');
    // Another entry is another page: the section and the query were the old one's.
    await page.getByRole('combobox', { name: 'Profile entry' }).selectOption('en_second');
    await expect.poll(async () => (await writes()).at(-1)).toEqual({ type: 'entry', target: 'en_second' });
  });

  it('offers the site’s own email and phone for words that are them, in one click (#6868)', async () => {
    const state = createStarterState('business', 'Studio', false);
    state.site.identity = { kind: 'Organization', email: 'ann@shop.test', telephone: '+44 20 7946 0018' };
    const emailButton = () => page.getByRole('button', { name: 'Use email from Site details' });
    await open(none, undefined, state, 'ann@shop.test');
    expect(await emailButton().count()).toBe(0);
    await kind().selectOption('email');
    expect(await page.getByText('ann@shop.test').isVisible()).toBe(true);
    expect(await writes()).toEqual([]);
    // Nothing offered goes over an address being typed; emptied, it is offered again.
    const field = page.getByRole('textbox', { name: 'Profile email address' });
    await field.fill('sales@shop');
    await expect.poll(() => emailButton().count()).toBe(0);
    await field.fill('');
    await emailButton().click();
    await expect.poll(writes).toEqual([{ type: 'email', target: 'ann@shop.test' }]);
    // Sent for the project it was shown on alone, so a destination saved meanwhile is never written over.
    expect(await page.evaluate('window.edits')).toEqual([{ operations: [], separate: true, expectedRevision: 1 }]);
    await expect.poll(() => field.inputValue()).toBe('ann@shop.test');
    expect(await page.evaluate<string>(`document.activeElement?.getAttribute('aria-label')`)).toBe('Profile email address');
    expect(await emailButton().count()).toBe(0);
    expect(await page.locator('.field-error').count()).toBe(0);
    await context.close();

    await open(none, undefined, state, '+44 (20) 7946-0018');
    await kind().selectOption('tel');
    await page.getByRole('button', { name: 'Use phone from Site details' }).click();
    await expect.poll(writes).toEqual([{ type: 'tel', target: '+442079460018' }]);
  });

  it('offers nothing over a link that already goes somewhere, or for other words (#6868)', async () => {
    const state = createStarterState('business', 'Studio', false);
    state.site.identity = { kind: 'Organization', email: 'ann@shop.test' };
    const offer = () => page.getByRole('button', { name: /from Site details/ });
    await open({ type: 'url', target: 'https://example.com' }, undefined, state, 'ann@shop.test');
    await kind().selectOption('email');
    expect(await offer().count()).toBe(0);
    await context.close();
    await open(none, undefined, state, 'Email us');
    await kind().selectOption('email');
    expect(await offer().count()).toBe(0);
  });
});
