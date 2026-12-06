/**
 * Going back to the shared header or footer on a language's pages keeps the Inspector on that part (#2219): the
 * selection moves to the shared node its pages show again, as giving a language its own version selects the copy.
 * The real Inspector and store run in a real browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { ShellPart } from '@shared/page-shell';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-shell-language.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { keepViewValid } from ${JSON.stringify(resolve('src/shared/model'))};`,
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // As the editor does before it first renders.
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  // An edit as the editor sees it: the project that changed arrives first, with the view kept to what it still has
  // (App.tsx, project:changed), and then the answer.
  // `window.delivery` turns the two around, or holds the answer back until `window.answer()`.
  'window.engineApply = async ({ operations }) => {',
  '  const r = applyOperations(useStore.getState().snapshot.state, operations);',
  '  const publish = () => { const s = useStore.getState(); flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision: 2, state: r.state }, ...keepViewValid(r.state, s) })); };',
  "  if (window.delivery === 'reply-first') setTimeout(publish, 50);",
  '  else publish();',
  "  if (window.delivery === 'held') await new Promise((done) => { window.answer = done; });",
  '  return { ok: true, revision: 2, results: r.results };',
  '};',
  'window.select = (selection) => flushSync(() => useStore.setState({ selection }));',
  'window.pickSlot = (slotTarget) => flushSync(() => useStore.setState({ slotTarget }));',
  'window.slot = () => useStore.getState().slotTarget;',
  // A later change arriving before the answer does, as an Undo can.
  'window.change = (operations) => { const s = useStore.getState(); const r = applyOperations(s.snapshot.state, operations); flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision: 3, state: r.state }, ...keepViewValid(r.state, s) })); };',
  'window.selection = () => useStore.getState().selection;',
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: an edit goes to the engine, and every other call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? window.engineApply(args[0]) : any(''))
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
        name: 'inspector-shell-language',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Inspector did not bundle');
  return chunk.code;
}

/** The business starter with About in Spanish, and a Spanish header and footer of their own. */
function project() {
  let s: ProjectState = createStarterState('business', 'Test Studio', false);
  const about = Object.values(s.pages).find((p) => p.title === 'About')!.id;
  const dup = applyOperations(s, [{ type: 'page.duplicate', pageId: about, title: 'Sobre nosotros' }]);
  const es = dup.results[0].pageId as string;
  s = applyOperations(dup.state, [
    { type: 'page.update', pageId: es, route: '/es/sobre/', language: 'es', linkTranslationTo: about }
  ]).state;
  const r = applyOperations(s, [
    { type: 'shell.localize', part: 'header', language: 'es' },
    { type: 'shell.localize', part: 'footer', language: 'es' }
  ]);
  const own = { header: (r.results[0].nodeIds as string[])[0], footer: (r.results[1].nodeIds as string[])[0] };
  return { s: r.state, es, own, shared: { header: s.site.shell.header.rootIds[0], footer: s.site.shell.footer.rootIds[0] } };
}

describe.skipIf(!browserInstalled)('going back to the shared header or footer (#2219)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, es, own, shared } = project();

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 800, height: 900 } });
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
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  type Editor = {
    show: (s: unknown, p: unknown) => void;
    select: (r: unknown) => void;
    pickSlot: (t: unknown) => void;
    slot: () => unknown;
    change: (ops: unknown) => void;
    selection: () => unknown;
    delivery?: string;
    answer?: () => void;
  };
  const refTo = (part: ShellPart, nodeId: string) => ({ owner: { kind: 'shell', id: part }, instancePath: [], nodeId });
  const selected = () => page.evaluate(() => (globalThis as unknown as Editor).selection());
  /** The Spanish page with the part's Spanish version selected, and its button back to the shared one pressed. */
  const useShared = async (part: ShellPart, delivery?: string) => {
    await page.evaluate(
      ([st, patch, how]) => {
        const editor = globalThis as unknown as Editor;
        editor.delivery = how ?? undefined;
        editor.show(st, patch);
      },
      [s, { leftTab: null, pageId: es, selection: refTo(part, own[part]) }, delivery ?? null] as const
    );
    await page.getByRole('button', { name: `Use the shared ${part} on Spanish pages` }).click();
  };

  for (const part of ['header', 'footer'] satisfies ShellPart[]) {
    for (const delivery of [undefined, 'reply-first']) {
      it(`keeps the Inspector on the ${part}, with the shared one selected${delivery ? ' when the answer comes first' : ''}`, async () => {
        await useShared(part, delivery);
        // The version's button goes with it, once the changed project is on screen.
        await page.getByRole('button', { name: `Use the shared ${part} on Spanish pages` }).waitFor({ state: 'detached' });
        await page.getByText(`Shared ${part}.`).waitFor();
        await expect.poll(selected).toEqual(refTo(part, shared[part]));
      });
    }
  }

  it('isolates each page name in the shared-part banner, so an RTL title cannot reorder its neighbours (#3124)', async () => {
    const [first, second] = ['الصفحة الرئيسية!', 'اتصل بنا؟'];
    const about = Object.values(s.pages).find((p) => p.title === 'About')!.id;
    const contact = Object.values(s.pages).find((p) => p.title === 'Contact')!.id;
    const named = applyOperations(s, [
      { type: 'page.update', pageId: about, title: first },
      { type: 'page.update', pageId: contact, title: second }
    ]).state;
    await page.evaluate(([st, patch]) => (globalThis as unknown as Editor).show(st, patch), [
      named,
      { leftTab: null, pageId: es, selection: refTo('header', shared.header) }
    ] as const);
    const banner = page.locator('.insp-scope-pages');
    await banner.locator('bdi').first().waitFor();
    // Every name sits in its own isolate, in site order, with the joining words outside them.
    expect(await banner.locator('bdi').allTextContents()).toEqual(['Home', first, second]);
    expect(await banner.textContent()).toBe(`Home, ${first} and ${second}`);
  });

  /** Mexican Spanish given a header of its own beside the Spanish one, and its button back to the shared one pressed. */
  const useSharedFromMexican = async (delivery?: string) => {
    const localized = applyOperations(applyOperations(s, [{ type: 'page.update', pageId: es, language: 'es-MX' }]).state, [
      { type: 'shell.localize', part: 'header', language: 'es-MX' }
    ]);
    const mexican = (localized.results[0].nodeIds as string[])[0];
    await page.evaluate(
      ([st, patch, how]) => {
        const editor = globalThis as unknown as Editor;
        editor.delivery = how ?? undefined;
        editor.show(st, patch);
      },
      [localized.state, { leftTab: null, pageId: es, selection: refTo('header', mexican) }, delivery ?? null] as const
    );
    await page.getByRole('button', { name: 'Use the shared header on Mexican Spanish pages' }).click();
  };
  /** Releases a held answer, and gives the tasks that take it up their turn. */
  const answer = () =>
    page.evaluate(async () => {
      (globalThis as unknown as Editor).answer!();
      await new Promise((done) => setTimeout(done, 100));
    });

  it('selects the Spanish header on a Mexican Spanish page that gives up its own', async () => {
    await useSharedFromMexican();
    await expect.poll(selected).toEqual(refTo('header', own.header));
  });

  it('selects what the pages show when the answer lands, if the Spanish header went meanwhile', async () => {
    await useSharedFromMexican('held');
    await expect.poll(selected).toBeNull();
    await page.evaluate(() => (globalThis as unknown as Editor).change([{ type: 'shell.unlocalize', part: 'header', language: 'es' }]));
    await answer();
    expect(await selected()).toEqual(refTo('header', shared.header));
  });

  it('leaves the selection alone when the author has picked and let go of something else meanwhile', async () => {
    await useShared('header', 'held');
    await expect.poll(selected).toBeNull();
    await page.evaluate(
      (ref) => {
        const editor = globalThis as unknown as Editor;
        editor.select(ref);
        editor.select(null);
      },
      refTo('footer', own.footer)
    );
    await answer();
    expect(await selected()).toBeNull();
  });

  it('keeps a slot the author picked for Insert meanwhile', async () => {
    await useShared('header', 'held');
    await expect.poll(selected).toBeNull();
    const slot = { owner: { kind: 'shell', id: 'footer' }, nodeId: own.footer, slot: 'children' };
    await page.evaluate((target) => (globalThis as unknown as Editor).pickSlot(target), slot);
    await answer();
    expect(await selected()).toBeNull();
    expect(await page.evaluate(() => (globalThis as unknown as Editor).slot())).toEqual(slot);
  });
});
