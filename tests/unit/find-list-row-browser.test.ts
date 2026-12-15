/**
 * Find and replace's Open on a match in a row of an entry's list field (#6407): the row opens in the writer and its
 * field takes focus, in the column of a structured record and in the Inspector beside a post. The real writer and store
 * run in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://find-list-row.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { PostInspectorHost } from ${src('renderer/src/lib/post-inspector')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { openContentMatch } from ${src('renderer/src/panels/FindReplace')};`,
  `import { findContent } from ${src('shared/find-content')};`,
  'window.mount = (state, collectionId, entryId) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId, entryId }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h('div', { className: 'post-writer-holder' }, h(PostWriter, { hidden: false })), h(PostInspectorHost))));",
  '};',
  // Find and replace's Open, for the match of `query` in the entry's cell `cell`.
  'window.open_ = (query, entryId, cell) => {',
  '  const match = findContent(useStore.getState().snapshot.state, query).find((m) => m.field.entry?.entryId === entryId && m.field.entry.row?.cell === cell);',
  '  if (!match) throw new Error(`No match for ${query}`);',
  '  return openContentMatch(match.field);',
  '};'
].join('\n');

/** The preload bridge: every edit is taken, and kept. */
const BRIDGE = `
  window.applied = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? (window.applied.push(args), Promise.resolve({ ok: true })) : path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'find-list-row',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The writer did not bundle');
  return chunk.code;
}

const FIELDS = {
  // Another list, whose row has the ID of one of the card's.
  hours: { type: 'list', label: 'Hours', fields: { value: { type: 'string', label: 'Value' } } },
  card: {
    type: 'list',
    label: 'Card',
    itemLabel: 'Row',
    titleField: 'label',
    fields: {
      label: { type: 'string', label: 'Label' },
      value: { type: 'string', label: 'Value' },
      link: { type: 'link', label: 'Link' },
      note: { type: 'richtext', label: 'Note' }
    }
  }
};
const ROWS = [
  { id: 'i_mail', label: 'Email', value: 'jobs@harbour.example', link: { type: 'email', target: 'jobs@harbour.example' } },
  { id: 'i_call', label: 'Call', value: '(555) 010-0142', link: { type: 'tel', target: '+15550100142' }, note: 'Day and night.' }
];

/** One entry with the same rows in a structured collection, whose fields are in the writer, and in a collection of posts. */
function site(): ProjectState {
  return run(
    createStarterState('blank', 'Harbour Plumbing', false),
    ...(['structured', 'editorial'] as const).flatMap((kind) => [
      { type: 'collection.create', collectionId: kind, name: kind, kind, fields: FIELDS } as unknown as EditOperation,
      {
        type: 'entry.create',
        collectionId: kind,
        entryId: `en_${kind}`,
        title: 'Leaking taps and pipes',
        draft: false,
        values: { hours: [{ id: 'i_call', value: 'All day' }], card: ROWS }
      } as unknown as EditOperation
    ])
  );
}

describe.skipIf(!browserInstalled)('opening a match in a row of an entry’s list (#6407)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const start = site();

  const mount = async (state: ProjectState, kind: string) => {
    await page.evaluate(([s, k]) => (globalThis as unknown as { mount(s: unknown, c: string, id: string): void }).mount(s, k, `en_${k}`), [
      state,
      kind
    ] as const);
    await page.locator('[data-entry-value="card"] #list-head-i_call').waitFor({ state: 'attached' });
  };
  const open = (kind: string, query: string, cell: string) =>
    page.evaluate(
      ([q, id, c]) => (globalThis as unknown as { open_(q: string, id: string, c: string): unknown }).open_(q, id, c) as Promise<boolean>,
      [query, `en_${kind}`, cell] as const
    );
  /** The row and the field the focus is in, and what its control holds. */
  const focused = () =>
    page.evaluate(`(() => {
      const el = document.activeElement;
      return [el?.closest('.list-editor-body')?.id, el?.closest('[data-field]')?.dataset.field, el?.value ?? el?.textContent];
    })()`);

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  for (const [kind, where] of [
    ['structured', '.post-writer-holder'],
    ['editorial', '.post-inspector']
  ] as const)
    it(`opens the row and focuses the field the match is in (${kind})`, async () => {
      await mount(start, kind);
      const row = (id: string) => page.locator(`${where} [data-entry-value="card"] #list-head-${id}`);
      expect(await row('i_call').getAttribute('aria-expanded')).toBe('false');
      expect(await open(kind, '+15550100142', 'link')).toBe(true);
      await expect.poll(focused).toEqual(['list-item-i_call', 'link', '+15550100142']);
      expect(await row('i_call').getAttribute('aria-expanded')).toBe('true');
      // Another field of the row open now, then another row.
      await open(kind, '(555) 010-0142', 'value');
      await expect.poll(focused).toEqual(['list-item-i_call', 'value', '(555) 010-0142']);
      await open(kind, 'day and night', 'note');
      await expect.poll(focused).toEqual(['list-item-i_call', 'note', 'Day and night.']);
      await open(kind, 'jobs@harbour.example', 'link');
      await expect.poll(focused).toEqual(['list-item-i_mail', 'link', 'jobs@harbour.example']);
    });

  it('opens the row of a synced entry, to read', async () => {
    const synced = structuredClone(start);
    synced.collections.structured.settings.sourceId = 'airtable';
    await mount(synced, 'structured');
    expect(await open('structured', '+15550100142', 'link')).toBe(true);
    const number = page.locator('[data-entry-value="card"] #list-item-i_call [data-field="link"] input');
    await number.waitFor();
    expect([await number.inputValue(), await number.isDisabled()]).toEqual(['+15550100142', true]);
    expect(await page.locator('[data-entry-value="hours"] #list-item-i_call').isVisible()).toBe(false);
  });
});
