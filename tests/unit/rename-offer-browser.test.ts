/**
 * The labels a page rename leaves behind wait for the page editor (#4085): the card shows only there (a post's preview
 * counts, Site settings, the SEO view and a post being written do not), is out of sight elsewhere keeping what the
 * author ticked, comes back with what the project then still says and updates it against the project as it is then,
 * and goes by itself, out of sight too, once there is nothing left to offer: the labels changed another way, the page
 * renamed again or the rename undone. The real card and store run in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { renameLabels } from '../../src/renderer/src/lib/page-navigation';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://rename-offer.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

/** The page editor, with nothing over its canvas. */
const PAGE_EDITOR = { workspace: null, post: null, postView: 'write', mode: 'edit' };

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { RenameOffer } from ${src('renderer/src/components/RenameOffer')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'let revision = 1;',
  'window.so = {',
  // The project as a rename left it, in the page editor, and the rename's offer, made at that revision.
  `  reset: (state, offer) => flushSync(() => useStore.setState({ screen: 'editor', ...${JSON.stringify(PAGE_EDITOR)}, snapshot: { workspaceKey: 'w', dir: '/project', state, revision: ++revision, history: { canUndo: false, canRedo: false, entries: [] } }, renameOffer: { opening: 'w', revision, ...offer } })),`,
  // A save landing: the project as it is after it.
  '  save: (state) => flushSync(() => useStore.setState({ snapshot: { ...useStore.getState().snapshot, state, revision: ++revision } })),',
  // Where the editor is: the page editor, a workspace over its canvas, or a post's preview.
  '  view: (patch) => flushSync(() => useStore.setState(patch)),',
  '  offer: () => useStore.getState().renameOffer,',
  '  revision: () => useStore.getState().snapshot.revision,',
  '  applied: () => window.applied,',
  '};',
  // The card among the notices, with another notice after it to hand focus on to.
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'toasts' }, h(RenameOffer), h('div', { className: 'toast held' }, h('button', { id: 'next', className: 'btn btn-primary' }, 'Next')))));"
].join('\n');

/** The preload bridge: every call answers a promise of nothing, but for an edit, which is kept and saved. */
const BRIDGE = `
  window.applied = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) =>
      path === 'on'
        ? () => {}
        : path === 'project.apply'
          ? (window.applied.push(args[0]), Promise.resolve({ ok: true, revision: 1000 }))
          : Promise.resolve(undefined)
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
        name: 'rename-offer',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The card did not bundle');
  return chunk.code;
}

/** The business starter with About renamed Our story: its header and footer links still say About. */
const starter = createStarterState('business', 'Test', false);
const about = Object.values(starter.pages).find((p) => p.title === 'About')!.id;
const edit = (state: ProjectState, operations: Parameters<typeof applyOperations>[1]) => applyOperations(state, operations).state;
const renamed = edit(starter, [{ type: 'page.update', pageId: about, title: 'Our story' }]);
const OFFER = { pageId: about, from: 'About', to: 'Our story', route: starter.pages[about].route };
/** The project with the labels that still say About in `where` updated another way. */
const relabelled = (state: ProjectState, where: string) =>
  edit(
    state,
    renameLabels(state, about, 'About')
      .filter((l) => l.where === where)
      .map((l) => l.op)
  );

describe.skipIf(!browserInstalled)('the offer of a rename while the author is out of the page editor (#4085)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    await so('reset', renamed, OFFER);
  });
  afterEach(async () => {
    await page.context().close();
  });

  const card = () => page.locator('.toast.rename-offer');
  /** Calls the page's hooks (ENTRY's window.so). */
  const so = (name: 'reset' | 'save' | 'view' | 'offer' | 'revision' | 'applied', ...args: unknown[]) =>
    page.evaluate(([name, args]) => (globalThis as unknown as { so: Record<string, (...a: unknown[]) => unknown> }).so[name](...args), [
      name,
      args
    ] as const);

  it('shows only in the page editor: out of sight over Site settings, the SEO view and a post being written', async () => {
    await card().waitFor();
    for (const away of [{ workspace: 'site' }, { workspace: 'seo' }, { workspace: 'posts', postView: 'write' }]) {
      await so('view', away);
      expect(await card().count(), JSON.stringify(away)).toBe(0);
      expect(await so('offer')).toMatchObject(OFFER);
      await so('view', PAGE_EDITOR);
      await card().waitFor();
    }
    // A post's preview is on the canvas, with the Pages list beside it: the page editor still, whether it was opened
    // from the Posts workspace or from the page.
    for (const workspace of ['posts', null]) {
      await so('view', { workspace, post: { collectionId: 'posts', entryId: 'p1' }, postView: 'preview', mode: 'preview' });
      await card().waitFor();
    }
  });

  it('keeps what the author ticked across a visit to Site settings', async () => {
    await expect.poll(() => card().getByRole('checkbox').count()).toBe(2);
    await card().getByRole('checkbox', { name: 'Footer link' }).uncheck();
    await so('view', { workspace: 'site' });
    expect(await card().count()).toBe(0);
    expect(await so('offer')).toMatchObject(OFFER);
    await so('view', PAGE_EDITOR);
    await card().waitFor();
    expect(await card().getByRole('checkbox', { name: 'Header menu link' }).isChecked()).toBe(true);
    expect(await card().getByRole('checkbox', { name: 'Footer link' }).isChecked()).toBe(false);
    expect(await card().getByRole('button', { name: 'Update label', exact: true }).isEnabled()).toBe(true);
  });

  it('comes back with only the labels that still say the old name, and updates them against the project as it is then', async () => {
    await card().waitFor();
    await so('view', { workspace: 'site' });
    const now = relabelled(renamed, 'Footer link');
    await so('save', now);
    await so('view', PAGE_EDITOR);
    await card().waitFor();
    expect(await card().getByRole('checkbox').count()).toBe(1);
    expect(await card().getByRole('checkbox', { name: 'Header menu link' }).count()).toBe(1);
    const revision = await so('revision');
    await card().getByRole('button', { name: 'Update label', exact: true }).click();
    await expect.poll(() => so('offer')).toBeNull();
    expect(await so('applied')).toEqual([{ operations: renameLabels(now, about, 'About').map((l) => l.op), expectedRevision: revision }]);
  });

  it('goes by itself while out of sight once nothing is left to offer, and does not come back', async () => {
    const changes = [
      // Every label changed another way.
      relabelled(relabelled(renamed, 'Footer link'), 'Header menu link'),
      // The page renamed again.
      edit(renamed, [{ type: 'page.update', pageId: about, title: 'Team' }]),
      // The rename undone.
      starter
    ];
    for (const state of changes) {
      await so('reset', renamed, OFFER);
      await card().waitFor();
      await so('view', { workspace: 'seo' });
      expect(await card().count()).toBe(0);
      expect(await so('offer')).toMatchObject(OFFER);
      await so('save', state);
      await expect.poll(() => so('offer')).toBeNull();
      await so('view', PAGE_EDITOR);
      expect(await card().count()).toBe(0);
      expect(await so('offer')).toBeNull();
    }
  });

  it('hands focus on to the next notice when the author leaves the page editor from inside the card', async () => {
    await card().getByRole('checkbox', { name: 'Header menu link' }).focus();
    // As a keyboard shortcut does: the workspace changes with focus still in the card.
    await so('view', { workspace: 'site' });
    expect(await card().count()).toBe(0);
    await expect.poll(() => page.evaluate<string | undefined>('document.activeElement?.id')).toBe('next');
  });
});
