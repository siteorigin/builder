/**
 * Opening a theme component from the Components tab (#3470), in a real browser with the editor's stylesheets: it is
 * shown on its own (read-only) with Insert here and where it goes. With the right panel hidden, as here, its bar holds
 * its variants and, in one menu, Make an editable copy, which says it needs Developer mode without it (#6838). Each
 * preview prepared is let go of as another card opens, a variant is chosen, the preview closes, the tab closes or the
 * project changes, including one that arrives after its project has gone.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { OwnerRef, ProjectState } from '@shared/types';
import { getTheme, listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { axesOf } from '@shared/variants';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://component-preview.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

// The tab beside a canvas, which shows the preview as the editor's canvas does (componentPreviewShown).
const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ComponentsPanel } from ${renderer('panels/ComponentsPanel')};`,
  `import { ComponentPreviewPane } from ${renderer('panels/ComponentPreviewPane')};`,
  `import { componentPreviewShown } from ${renderer('lib/component-open')};`,
  `import { setState, useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  "const snapshot = { state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], readOnly: null };",
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot, pageId: window.__project.site.homePageId, leftTab: 'components', modal: null, selection: null, dockOpen: false, runtime: { state: 'ready', url: location.origin }, viewport: 1280, settings: { ...(useStore.getState().settings ?? {}), developerMode: window.__dev, ai: { enabled: true } } }));",
  'window.store = useStore;',
  // The editor's own writes, which let the preview go as the tab closes or the project changes.
  'window.setAppState = setState;',
  'function Canvas() { const shown = useStore(componentPreviewShown); return shown ? h(ComponentPreviewPane, { url: location.origin, viewport: 1280 }) : null; }',
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { style: { display: 'flex', height: '100vh' } }, h('div', { className: 'side-panel', style: { width: '320px', display: 'flex' } }, h('div', { className: 'side-panel-view', style: { display: 'flex', flex: 1 } }, h(ComponentsPanel))), h('div', { className: 'canvas', style: { position: 'relative', flex: 1 } }, h(Canvas)))));"
].join('\n');

/**
 * The preload bridge: every call answers nothing, except the personal library (empty) and the component previews,
 * which are numbered and recorded, as are those let go of, and thumbnails, which are unavailable. With `window.__hold` set, a preview is prepared only once
 * the test calls `window.__finish()`.
 */
const BRIDGE = `
  let n = 0;
  window.__prepared = [];
  window.__released = [];
  window.__held = [];
  window.__finish = () => window.__held.splice(0).forEach((f) => f());
  const answer = (path, args) => {
    if (path === 'project.savedComponents') return [];
    // The tab's own thumbnails, which the preview running lets it ask for: none in this harness.
    if (path === 'project.componentThumb') return { state: 'unavailable' };
    if (path === 'project.prepareComponentPreview') {
      const key = 'k' + ++n;
      window.__prepared.push({ key, spec: args[0] });
      const ok = { ok: true, key, path: '/isolated/' + key + '/', definitionId: 'x' };
      return window.__hold ? new Promise((done) => window.__held.push(() => done(ok))) : ok;
    }
    if (path === 'project.releaseComponentPreview') return void window.__released.push(args[0]);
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
        name: 'component-preview',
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

const page$ = (id: string): OwnerRef => ({ kind: 'page', id });

/** A business site with a Promo design of its own placed on Home. */
function site(): ProjectState {
  const s0 = createStarterState('business', 'Acme', false);
  const home = page$(s0.site.homePageId);
  let r = applyOperations(s0, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
  r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: r.results[0].nodeId as string, name: 'Promo' }]);
  return r.state;
}

describe.skipIf(!browserInstalled)('a theme component opened from the Components tab (#3470)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const state = site();
  const theme = getTheme(state.site.themeId).components;
  // A theme component the starter placed, one the site hasn't installed (with variants to try, if the theme has one), and a code one.
  const installed = Object.values(state.components).find((d) => d.owner === 'theme' && d.category !== 'shell')!;
  const catalogue =
    theme.find(
      (d) =>
        d.category !== 'shell' && !Object.hasOwn(state.components, d.id) && axesOf(d).some(([, a]) => Object.keys(a.options).length > 1)
    ) ?? theme.find((d) => d.category !== 'shell' && !Object.hasOwn(state.components, d.id))!;
  const code = theme.find((d) => d.category !== 'shell' && d.kind === 'code' && !Object.hasOwn(state.components, d.id));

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

  const load = async ({ dev = false }: { dev?: boolean } = {}) => {
    page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      if (path.startsWith('/isolated/'))
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><p>preview</p>' });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__packs = ${json(listThemes())}; window.__dev = ${json(dev)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page
      .getByRole('heading', { name: 'Components', exact: true })
      .waitFor({ timeout: 15_000 })
      .catch((e: Error) => {
        throw new Error(`${e.message}\n${errors.join('\n')}`);
      });
    // The theme's catalogue lists a category at a time, closed until opened: open them all, so every card is there.
    const closed = page.locator('.cmp-section-toggle[aria-expanded="false"]');
    while ((await closed.count()) > 0) await closed.first().click();
  };

  const card = (key: string) => page.locator(`.cmp-card[data-key="${key}"]`);
  const pane = () => page.getByTestId('component-preview');
  const prepared = () => page.evaluate<Array<{ key: string; spec: Record<string, unknown> }>>('window.__prepared');
  const released = () => page.evaluate<string[]>('window.__released');

  it('shows an installed theme component with where Insert here puts it, then a catalogue one in its place', async () => {
    await load();
    await card(`def:${installed.id}`).click();
    await pane().waitFor();
    expect(await pane().getByRole('heading', { level: 2 }).textContent()).toBe(installed.name);
    expect(await pane().locator('.cmp-preview-kind').textContent()).toBe(
      'Read-only preview of a theme component. Choosing its options changes only this preview.'
    );
    // The region it takes focus as says so too.
    expect(await pane().getAttribute('aria-describedby')).toBe(await pane().locator('.cmp-preview-kind').getAttribute('id'));
    // Where Insert here puts it, the page first.
    expect(await pane().locator('.cmp-preview-landing').textContent()).toMatch(/^Goes /);
    expect(await pane().locator('[data-preview-insert]').isEnabled()).toBe(true);
    expect(await card(`def:${installed.id}`).getAttribute('aria-pressed')).toBe('true');
    await expect.poll(prepared).toEqual([{ key: 'k1', spec: { definitionId: installed.id } }]);
    // The frame is drawn at the editor's width, scaled to the room there is.
    await expect.poll(() => pane().locator('iframe').getAttribute('src')).toBe(`${SITE}/isolated/k1/`);
    expect(await pane().locator('iframe').getAttribute('style')).toContain('width: 1280px');

    // Another card: the first preview is let go of, and the catalogue's is prepared by its component ID.
    await card(`theme:${catalogue.id}`).click();
    await expect.poll(() => pane().getByRole('heading', { level: 2 }).textContent()).toBe(catalogue.name);
    await expect.poll(released).toEqual(['k1']);
    expect((await prepared()).at(-1)).toEqual({ key: 'k2', spec: { componentId: catalogue.componentId } });
    expect(await page.locator('.cmp-card[aria-pressed="true"]').count()).toBe(1);

    // A variant chosen is prepared with it, and the one before let go of.
    const axes = axesOf(catalogue).filter(([, a]) => Object.keys(a.options).length > 1);
    expect(axes.length, 'the theme has a component with variants to try').toBeGreaterThan(0);
    {
      const [axis, a] = axes[0];
      const other = Object.keys(a.options).find((o) => o !== a.default)!;
      await pane().locator(`select[data-preview-axis="${axis}"]`).selectOption(other);
      await expect
        .poll(async () => (await prepared()).at(-1)?.spec)
        .toEqual({ componentId: catalogue.componentId, variants: { [axis]: other } });
      expect(await page.evaluate('window.store.getState().componentPreview.variants')).toEqual({ [axis]: other });
      await expect.poll(released).toContain('k2');
    }

    // Closed: what it showed is let go of, and focus goes back to its card.
    const last = (await prepared()).at(-1)!.key;
    await pane().getByRole('button', { name: 'Back to page', exact: true }).click();
    await expect.poll(() => pane().count()).toBe(0);
    await expect.poll(released).toContain(last);
    await expect
      .poll(() => page.evaluate<string | null>("document.activeElement?.getAttribute('data-key') ?? null"))
      .toBe(`theme:${catalogue.id}`);
  });

  it('says a code component’s editable copy needs Developer mode, and opens the copy’s dialog either way', async () => {
    expect(code, 'the theme has a code component').toBeTruthy();
    if (!code) return;
    await load();
    await card(`theme:${code.id}`).click();
    await pane().waitFor();
    // The menu's item says it leads to how, not to a copy made at once, and what it needs.
    await pane().getByRole('button', { name: 'Your own version' }).click();
    const make = page.getByRole('menuitem', { name: /^How to make an editable copy…/ });
    expect(await make.textContent()).toContain('Needs Developer mode');
    await make.click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({
      kind: 'duplicate-component',
      definitionId: code.id,
      workspaceKey: 'w1'
    });
    // In Developer mode it says nothing more.
    await load({ dev: true });
    await card(`theme:${code.id}`).click();
    await pane().waitFor();
    await pane().getByRole('button', { name: 'Your own version' }).click();
    const copy = page.getByRole('menuitem', { name: /^Make an editable copy…/ });
    expect(await copy.isVisible()).toBe(true);
    expect(await copy.textContent()).not.toContain('Developer mode');
  });

  it('goes, and lets its preview go, as a project card opens, the tab closes or the project changes', async () => {
    await load();
    // Opening one of the author's own: the preview goes, and Component Studio opens.
    await card(`def:${installed.id}`).click();
    await expect.poll(prepared).toHaveLength(1);
    const promo = page.locator('.cmp-card[data-source="own"]', { hasText: 'Promo' });
    await promo.click();
    await expect.poll(() => pane().count()).toBe(0);
    await expect.poll(released).toEqual(['k1']);
    expect(await page.evaluate('!!window.store.getState().definitionMode?.studio')).toBe(true);
    // The tab closing.
    await card(`def:${installed.id}`).click();
    await expect.poll(prepared).toHaveLength(2);
    await page.evaluate("window.setAppState({ leftTab: 'layers' })");
    await expect.poll(() => pane().count()).toBe(0);
    await expect.poll(released).toEqual(['k1', 'k2']);
    expect(await page.evaluate('window.store.getState().componentPreview')).toBeNull();
  });

  it('lets the last component’s preview go as soon as another card opens, before the new one arrives', async () => {
    await load();
    await card(`def:${installed.id}`).click();
    await expect.poll(() => pane().locator('iframe').getAttribute('src')).toBe(`${SITE}/isolated/k1/`);
    await page.evaluate('window.__hold = true');
    await card(`theme:${catalogue.id}`).click();
    await expect.poll(() => pane().getByRole('heading', { level: 2 }).textContent()).toBe(catalogue.name);
    // The first one is gone at once: nothing of it stays under the new one's name while that is prepared.
    await expect.poll(released).toEqual(['k1']);
    expect(await pane().locator('iframe').count()).toBe(0);
    await page.evaluate('window.__finish()');
    await expect.poll(() => pane().locator('iframe').getAttribute('src')).toBe(`${SITE}/isolated/k2/`);
    // The live frame is the author's to try: named, and reachable from the keyboard.
    expect(await pane().locator('iframe').getAttribute('aria-hidden')).toBeNull();
    expect(await pane().locator('iframe').getAttribute('title')).toBe(`${catalogue.name}, live preview`);
  });

  it('lets go of a preview prepared after its project has gone, without showing it', async () => {
    await load();
    await page.evaluate('window.__hold = true');
    await card(`theme:${catalogue.id}`).click();
    await pane().waitFor();
    await expect.poll(prepared).toHaveLength(1);
    // Another project opens while the preview is still being prepared.
    await page.evaluate("window.setAppState({ snapshot: { ...window.store.getState().snapshot, workspaceKey: 'w2' } })");
    await expect.poll(() => pane().count()).toBe(0);
    await page.evaluate('window.__finish()');
    await expect.poll(released).toEqual(['k1']);
    expect(await page.locator('iframe').count()).toBe(0);
  });
});
