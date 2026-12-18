/**
 * Make it my own (#3478) in a real browser with the editor's stylesheets: a theme section's preview offers it in the
 * Inspector beside it (#6838), its dialog opens and hands the request to the chat, a section a design of one's own can't
 * reproduce says why, the dialog says when the AI isn't there, and Compare with shows the design made from the original
 * beside it, with the options chosen for the original where it has the same ones.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ComponentDefinition } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { catalogueComponent, listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { installComponent } from '@engine/install';
import { axesOf } from '@shared/variants';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://theme-rebuild.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

// The preview beside the dialog, each mounted as the editor mounts it.
const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ComponentPreviewPane } from ${renderer('panels/ComponentPreviewPane')};`,
  `import { RebuildComponentModal } from ${renderer('panels/Dialogs')};`,
  `import { ResultCard } from ${renderer('panels/chat/ResultCard')};`,
  `import { ComponentPreviewOverview } from ${renderer('panels/inspector/component-preview')};`,
  `import { componentPreviewShown } from ${renderer('lib/component-open')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  "const snapshot = { state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], readOnly: null };",
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot, pageId: window.__project.site.homePageId, leftTab: 'components', modal: null, selection: null, runtime: { state: 'ready', url: location.origin }, viewport: 1280, settings: { ...(useStore.getState().settings ?? {}), ai: { enabled: window.__ai } } }));",
  'window.store = useStore;',
  'function Canvas() { const shown = useStore(componentPreviewShown); return shown ? h(ComponentPreviewPane, { url: location.origin, viewport: 1280 }) : null; }',
  // The Inspector beside the preview, which holds its options and the ways to a version of one's own.
  'function Overview() { const shown = useStore(componentPreviewShown); const st = useStore((s) => s.snapshot?.state); return shown && st ? h(ComponentPreviewOverview, { state: st }) : null; }',
  "function Dialog() { const m = useStore((s) => s.modal); return m?.kind === 'rebuild-component' ? h(RebuildComponentModal, { definitionId: m.definitionId, openedIn: m.workspaceKey, change: m.change }) : null; }",
  // A request's card, as the chat shows it, for the message the test puts in window.__card.
  "function Card() { const m = useStore((s) => s.testCard); return m ? h('div', { className: 'chat-thread' }, h(ResultCard, { m, undoable: false, latest: true, canCompose: true, onUndo: () => {}, onReview: () => {} })) : null; }",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { style: { display: 'flex', height: '100vh' } }, h('div', { style: { width: '360px' } }, h(Card)), h('div', { className: 'canvas', style: { position: 'relative', flex: 1 } }, h(Canvas)), h('div', { style: { width: '320px', display: 'flex' } }, h(Overview)), h(Dialog))));"
].join('\n');

/** The preload bridge: every call answers nothing, except the component previews, which are numbered and recorded. */
const BRIDGE = `
  let n = 0;
  window.__prepared = [];
  const answer = (path, args) => {
    if (path === 'project.savedComponents') return [];
    if (path === 'project.componentThumb') return { state: 'unavailable' };
    if (path === 'project.prepareComponentPreview') {
      const key = 'k' + ++n;
      window.__prepared.push({ key, spec: args[0] });
      return { ok: true, key, path: '/isolated/' + key + '/', definitionId: 'x' };
    }
    return null;
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => { const p = Promise.resolve(answer(path, args)); const r = () => undefined; r.then = p.then.bind(p); r.catch = p.catch.bind(p); r.finally = p.finally.bind(p); return r; }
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
        name: 'theme-rebuild',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the preview did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

/** A business site with the centred hero installed, and a design of the author's own made from it, with its options. */
function site() {
  const s = createStarterState('business', 'Acme', false);
  const heroId = Object.values(s.components).find((d) => d.componentId === 'hero.centered')?.id ?? installComponent(s, 'hero.centered');
  const hero = s.components[heroId];
  const r = applyOperations(s, [
    {
      type: 'component.upsert',
      name: 'Centered hero, dark',
      insertAs: 'section',
      rebuiltFrom: heroId,
      properties: { heading: { type: 'string', label: 'Heading', default: 'Hello' } },
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['heading'] },
        { kind: 'text', id: 'heading', tag: 'h1', text: { $prop: 'heading' } }
      ]
    } as unknown as EditOperation
  ]);
  const madeId = r.results[0].definitionId as string;
  // The same options as the original, with another default on the first it can choose: the comparison still shows
  // what the original shows.
  const made = r.state.components[madeId] as ComponentDefinition;
  const variantAxes = structuredClone(hero.variantAxes) ?? {};
  const axis = axesOf(hero).find(([, a]) => Object.keys(a.options).length > 1);
  if (axis) variantAxes[axis[0]] = { ...variantAxes[axis[0]], default: Object.keys(axis[1].options).find((o) => o !== axis[1].default)! };
  r.state.components[madeId] = { ...made, variantAxes };
  return { state: r.state, hero, madeId, axis: axis ? { id: axis[0], original: axis[1].default } : null };
}

describe.skipIf(!browserInstalled)('Make it my own in the editor (#3478)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const { state, hero, madeId, axis } = site();
  const logos = catalogueComponent(state.site.themeId, 'logos.strip')!;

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

  const load = async ({ ai = true }: { ai?: boolean } = {}) => {
    page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on(
      'console',
      (m) => void (m.type() === 'error' && /Maximum update depth|getSnapshot should be cached/.test(m.text()) && errors.push(m.text()))
    );
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      if (path.startsWith('/isolated/'))
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><p>preview</p>' });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__packs = ${json(listThemes())}; window.__ai = ${json(ai)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.waitForFunction('!!window.store');
  };
  /** The editor's store, in the page. */
  type Store = { store: { setState: (p: unknown) => void; getState: () => Record<string, unknown> } };
  const write = (patch: Record<string, unknown>) => page.evaluate((p) => (globalThis as unknown as Store).store.setState(p), patch);
  const show = (id: string, extra: Record<string, unknown> = {}) => write({ componentPreview: { opening: 'w1', id, ...extra } });
  const pane = () => page.getByTestId('component-preview');
  /** The Inspector's Your own version, opened (it starts folded): the copy, Make it my own and Compare with. */
  const own = async () => {
    const section = page.locator('.insp-component-preview [data-section="preview-own"]');
    const head = section.locator('.section-head');
    await head.waitFor();
    if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
    return section;
  };
  const prepared = () => page.evaluate<Array<{ key: string; spec: Record<string, unknown> }>>('window.__prepared');
  const stored = <T>(key: string) => page.evaluate((k) => (globalThis as unknown as Store).store.getState()[k], key) as Promise<T>;

  it('opens its dialog from the section’s preview and hands the request, in the author’s words, to the chat', async () => {
    await load();
    await show(hero.id);
    await pane().waitFor();
    const button = (await own()).locator('[data-preview-rebuild]');
    expect(await button.getAttribute('aria-disabled')).toBeNull();
    await button.click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    expect(await dialog.textContent()).toContain(hero.name);
    await dialog.locator('textarea').fill('A dark background');
    // Cmd/Ctrl+Enter sends, and types no new line into the field it is sent from.
    const prevented = await dialog.locator('textarea').evaluate((el) => {
      type Ev = { defaultPrevented: boolean };
      const { KeyboardEvent } = globalThis as unknown as { KeyboardEvent: new (type: string, init: Record<string, unknown>) => Ev };
      const ev = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, metaKey: true, bubbles: true, cancelable: true });
      (el as unknown as { dispatchEvent: (e: Ev) => boolean }).dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    expect(prevented).toBe(true);
    await expect.poll(() => stored<unknown>('modal')).toBeNull();
    const request = await stored<{ text: string; context: Record<string, unknown> }>('chatRequest');
    expect(request.text).toBe(`Make “${hero.name}” my own: A dark background`);
    expect(request.context).toMatchObject({
      task: 'rebuild',
      rebuild: { definitionId: hero.id, name: hero.name },
      mode: 'edit',
      selection: null
    });
    expect(await stored<boolean>('aiOpen')).toBe(true);
  });

  it('puts back the change asked for when opened again from its request', async () => {
    await load();
    await write({ modal: { kind: 'rebuild-component', definitionId: hero.id, workspaceKey: 'w1', change: 'Stack the buttons' } });
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    expect(await dialog.locator('textarea').inputValue()).toBe('Stack the buttons');
  });

  it('says why a section a design of one’s own can’t reproduce is held, and opens no dialog for it', async () => {
    await load();
    await show(logos.id);
    await pane().waitFor();
    const button = (await own()).locator('[data-preview-rebuild]');
    expect(await button.getAttribute('aria-disabled')).toBe('true');
    const described = await button.getAttribute('aria-describedby');
    expect(described).toBeTruthy();
    expect(await page.locator(`[id="${described}"]`).textContent()).toContain('ticker');
    // Still reachable (aria-disabled, not disabled): a click says why rather than doing nothing.
    await button.click({ force: true });
    await expect.poll(async () => (await stored<Array<{ text: string }>>('toasts')).map((t) => t.text).join('\n')).toContain('ticker');
    expect(await stored<unknown>('modal')).toBeNull();
  });

  it('says the AI isn’t there, rather than that the section has gone, when the dialog is open without it', async () => {
    await load({ ai: false });
    await write({ modal: { kind: 'rebuild-component', definitionId: hero.id, workspaceKey: 'w1' } });
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    expect(await dialog.textContent()).toContain('only where the AI is available');
    expect(await dialog.textContent()).not.toContain('no longer in this project');
  });

  it('says a section that has gone is no longer there, rather than that the AI isn’t', async () => {
    await load();
    await write({ modal: { kind: 'rebuild-component', definitionId: 'theme.gone', workspaceKey: 'w1' } });
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    expect(await dialog.textContent()).toContain('no longer in this project or its theme');
    expect(await dialog.textContent()).not.toContain('only where the AI is available');
  });

  it('compares the design a request kept with the original from its card, while it is still made from it', async () => {
    await load();
    const card = (rebuilt: Record<string, string>) => ({
      id: 'm1',
      role: 'assistant',
      text: 'Built it.',
      time: new Date(0).toISOString(),
      runId: 'r1',
      result: { status: 'completed', summary: 'Built it.', changes: [], validation: [], canUndo: true, rebuilt }
    });
    await write({ testCard: card({ from: hero.id, definitionId: madeId }), leftTab: 'pages', componentPreview: null });
    const button = page.locator('[data-compare-rebuilt]');
    await button.click();
    await expect.poll(() => stored<string>('leftTab')).toBe('components');
    expect(await stored<unknown>('componentPreview')).toEqual({ opening: 'w1', id: hero.id, compare: madeId });
    await expect.poll(() => pane().locator('[data-preview-sheet]').count()).toBe(2);
    // A design not made from it, or gone: nothing to compare.
    await write({ testCard: card({ from: hero.id, definitionId: 'proj.gone' }) });
    await expect.poll(() => button.count()).toBe(0);
    // Nor once the design is no longer recorded as made from it (replaced from a component file, say).
    await write({ testCard: card({ from: hero.id, definitionId: madeId }) });
    await expect.poll(() => button.count()).toBe(1);
    const unlinked = {
      ...state,
      components: { ...state.components, [madeId]: { ...state.components[madeId], provenance: { createdBy: 'user' } } }
    };
    await page.evaluate((st) => {
      const store = (globalThis as unknown as Store).store;
      store.setState({ snapshot: { ...(store.getState().snapshot as object), state: st, revision: 2 } });
    }, unlinked);
    await expect.poll(() => button.count()).toBe(0);
  });

  it('shows the design made from it beside the original, with the options the original shows', async () => {
    expect(axis, 'the centred hero offers a choice of options').not.toBeNull();
    await load();
    await show(hero.id);
    await pane().waitFor();
    await (await own()).locator('[data-preview-compare]').selectOption({ label: 'Your design: Centered hero, dark' });
    await expect.poll(() => pane().locator('[data-preview-sheet]').count()).toBe(2);
    expect(await pane().locator('[data-preview-sheet="original"] .cmp-preview-caption').textContent()).toContain(hero.name);
    expect(await pane().locator('[data-preview-sheet="compare"] .cmp-preview-caption').textContent()).toContain('Centered hero, dark');
    await expect.poll(async () => (await prepared()).some((p) => p.spec.definitionId === madeId)).toBe(true);
    const compared = (await prepared()).find((p) => p.spec.definitionId === madeId)!;
    // Its own default differs from the original's: it is shown with the original's.
    expect(compared.spec).toEqual({ definitionId: madeId, ...(axis ? { variants: { [axis.id]: axis.original } } : {}) });
  });
});
