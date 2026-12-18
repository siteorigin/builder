/**
 * Insert's components from every installed theme (#3797), in the real Insert panel and store in a real browser: the
 * site's theme browsed by default, another theme chosen or every theme at once, search across them all with each
 * theme's design named by its theme, and a click placing another theme's design from that theme.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { findTheme, listThemes } from '@catalogue/index';
import type { ThemePack } from '@catalogue/pack';
import { createStarterState } from '@catalogue/starters';
// Bundled from a string below, which Vitest's import graph can't see: these let a change to them pick this test.
import '../../src/renderer/src/panels/InsertPanel.tsx?raw';
import '../../src/renderer/src/lib/insert-themes.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://insert-themes.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const ALT = 'foundation-alt';

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { InsertPanel, LivePreview } from ${renderer('panels/InsertPanel')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { setStandInSink, standInReport } from ${renderer('lib/stand-ins')};`,
  `import { keepViewValid } from ${JSON.stringify(resolve('src/shared/model'))};`,
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  'window.view = () => useStore.getState().snapshot.state;',
  'window.store = useStore;',
  'window.showEarly = () => setStandInSink({',
  '  show(id, entries) { queueMicrotask(() => standInReport(id, entries.map((_, i) => i))); return true; },',
  '  clear() {}, handoff() {}',
  '});',
  'window.live = () => {',
  "  flushSync(() => useStore.setState({runtime:{state:'ready',url:'http://preview.insert.test'},viewport:1280}));",
  "  flushSync(() => root.render(h(LivePreview,{spec:{definitionId:'photo'},fallback:h('span',null,'Picture')})));",
  '};',
  'window.stopLive = () => flushSync(() => root.unmount());',
  'window.sent = [];',
  'window.engineApply = async ({ operations }) => {',
  '  window.sent.push(...operations);',
  '  const r = applyOperations(useStore.getState().snapshot.state, operations);',
  '  const s = useStore.getState();',
  '  const revision = s.snapshot.revision + 1;',
  '  flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision, state: r.state }, ...keepViewValid(r.state, s) }));',
  '  return { ok: true, revision, results: r.results };',
  '};',
  'window.show = (state) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: 'insert', mode: 'edit' }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-insert' }, h(InsertPanel))));",
  '};'
].join('\n');

/** The preload bridge: an edit goes to the engine, and every other call is a promise that never settles. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? window.engineApply(args[0])
    : path === 'project.prepareComponentPreview' ? Promise.resolve({ok:true, key:'photo', path:'/photo'})
    : path === 'project.releaseComponentPreview' ? Promise.resolve(window.released = args[0]) : new Promise(() => {}))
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
        name: 'insert-themes',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The editor did not bundle');
  return chunk.code;
}

/** The development fixture as an installed theme of its own ("Aurora"), offered as any installed theme is. */
const packs = (installed: boolean): ThemePack[] =>
  listThemes().map((p) => (p.id === ALT && installed ? { ...p, name: 'Aurora', devOnly: false } : p));

describe.skipIf(!browserInstalled)('components from every installed theme in Insert (#3797)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const s: ProjectState = createStarterState('blank', 'Kowhai Studio', false, 'foundation');
  const hero = findTheme('foundation')!.components.find((c) => c.componentId === 'hero.split')!.name;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 900, height: 1000 } });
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

  const show = async (installed = true) => {
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), packs(installed) as unknown);
    await page.evaluate((state) => (globalThis as unknown as { show: (s: unknown) => void }).show(state), s as unknown);
  };
  const panel = () => page.locator('#dock-panel-insert');
  const category = () => panel().getByRole('combobox', { name: 'Category' });
  const heads = () => panel().locator('.insert-head').allTextContents();
  const elementsTab = () => panel().getByRole('tab', { name: 'Elements' }).click();
  const state = () => page.evaluate(() => (globalThis as unknown as { view: () => ProjectState }).view());

  const tile = (name: string) =>
    panel()
      .locator('.insert-tile.basic')
      .filter({ has: page.locator('strong', { hasText: name }) });
  /** A click on a Stack and one on a Button before the new Stack, shown selected on the page, has finished saving. */
  const buttonInNewStack = async () => {
    await show();
    await page.evaluate(`(() => {
      window.showEarly();
      const apply = window.engineApply;
      window.engineApply = async (batch) => {
        window.engineApply = apply;
        await new Promise(resolve => window.finishStack = resolve);
        return apply(batch);
      };
    })()`);
    await elementsTab();
    await tile('Stack').click();
    await page.waitForFunction('!!window.finishStack && !!window.store.getState().selection');
    const stack = await page.evaluate<string>('window.store.getState().selection.nodeId');
    expect((await state()).pages[s.site.homePageId].nodes[stack]).toBeUndefined();
    await tile('Button').click();
    return stack;
  };

  it('adds a Button inside the Stack selected on the page while its save was on the way', async () => {
    const stack = await buttonInNewStack();
    // A repeated press while both are still on the way must not add a second button.
    await tile('Button').click();
    await page.evaluate('window.finishStack()');
    // Wait in the page. Repeatedly serializing the whole project while both saves render can take longer
    // than the two inserts together on Windows.
    await page.waitForFunction(`Object.values(window.view().pages[window.view().site.homePageId].nodes).some(n => n.kind === 'link')`);
    const pageState = (await state()).pages[s.site.homePageId];
    const inner = pageState.nodes[stack];
    expect(inner.kind).toBe('element');
    expect(inner.kind === 'element' && inner.children.map((id) => pageState.nodes[id].kind)).toEqual(['link']);
    expect(inner.kind === 'element' && inner.children[0]).toBe(await page.evaluate('window.store.getState().selection.nodeId'));
  });

  it('drops the waiting Button when the author moves on before the Stack is saved', async () => {
    const stack = await buttonInNewStack();
    await page.evaluate('window.store.setState({ selection: null }); window.finishStack()');
    await page.waitForFunction('(id) => !!window.view().pages[window.view().site.homePageId].nodes[id]', stack);
    await page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))');
    expect(Object.values((await state()).pages[s.site.homePageId].nodes).filter((n) => n.kind === 'link')).toEqual([]);
  });

  const showLive = async () => {
    await page.addStyleTag({
      content:
        readFileSync('src/renderer/src/panels/InsertPanel.css', 'utf8') +
        '\n:root { --panel-2:#eceff4; --r-sm:6px; } * {transition:none!important}'
    });
    await page.route('http://preview.insert.test/**', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><style>html{background:#f00}</style>
      <script>
        window.issue=(type,payload)=>parent.postMessage({ type,payload,protocolVersion:1,sessionId:window.name,navigationId:'live.0',revision:0 },'*')
        window.ids=[]
        window.addEventListener('message',e=>{
          if(e.data.type==='inspect')window.ids.push(e.data.payload.requestId)
        });
        window.reply=(id,height=500)=>issue('inspectResult',{requestId:id,report:{preview:{bounds:{y:0,height}}}});
        issue('ready',{path:'/photo',preview:{mounted:true}})
      </script>`
      })
    );
    await page.evaluate('window.live()');
    const preview = page.locator('.insert-live');
    const iframe = preview.locator('iframe');
    const content = await (await iframe.elementHandle())!.contentFrame();
    await content!.waitForFunction('window.ids?.length > 0');
    return { preview, iframe, content: content! };
  };

  it('keeps a live preview drawing behind its sketch until the current measurement arrives', async () => {
    const { preview, iframe, content } = await showLive();
    // A hidden iframe can lose the animation frames needed to finish measuring it.
    expect(await page.evaluate("getComputedStyle(document.querySelector('.insert-live iframe')).visibility")).toBe('visible');
    expect(await iframe.getAttribute('tabindex')).toBe('-1');
    expect(await page.evaluate("getComputedStyle(document.querySelector('.insert-live iframe')).pointerEvents")).toBe('none');
    const drawing = async () => (await preview.screenshot()).toString('base64');
    const sketch = await drawing();
    await content.evaluate("document.documentElement.style.background='#0f0';reply('earlier')");
    expect(await preview.getAttribute('data-preview-state')).toBe('loading');
    expect((await drawing()) === sketch).toBe(true);
    await content.evaluate('reply(window.ids.at(-1))');
    await page.waitForSelector('.insert-live[data-preview-state="ready"]');
    expect(await preview.locator('.insert-live-wait').count()).toBe(0);
    expect((await drawing()) === sketch).toBe(false);
    await page.evaluate('window.stopLive()');
    await expect.poll(() => page.evaluate('window.released')).toBe('photo');
  });

  it('finishes a slow live measurement even when more measurements came due', async () => {
    await page.clock.install();
    const { preview, content } = await showLive();
    const requests = () => content.evaluate('window.ids.length');
    await page.clock.runFor(2400);
    // All four polls and both later sizes came due during the one request.
    expect(await requests()).toBe(1);
    await content.evaluate('reply(window.ids[0])');
    await expect.poll(() => preview.getAttribute('data-preview-state')).toBe('ready');
    await expect.poll(requests).toBe(2);
    await content.evaluate('reply(window.ids[1])');
    await page.clock.runFor(2500);
    expect(await requests()).toBe(2);
  });

  it('retries a lost measurement and still ignores that request’s late reply', async () => {
    await page.clock.install();
    const { preview, content } = await showLive();
    await page.clock.runFor(9200);
    await expect.poll(() => content.evaluate('window.ids.length')).toBe(2);
    await content.evaluate('reply(window.ids[0])');
    await page.clock.runFor(300);
    expect(await preview.getAttribute('data-preview-state')).toBe('loading');
    await content.evaluate('reply(window.ids[1])');
    await expect.poll(() => preview.getAttribute('data-preview-state')).toBe('ready');
  });

  it('still takes the final size when an earlier follow-up never answered and polling has stopped', async () => {
    await page.clock.install();
    const { preview, content } = await showLive();
    const requests = () => content.evaluate('window.ids.length');
    const height = () => page.evaluate<string>('document.querySelector(".insert-live").style.height');
    await content.evaluate('reply(window.ids[0])');
    await expect.poll(() => preview.getAttribute('data-preview-state')).toBe('ready');
    expect(await height()).toBe('129px');
    // The first size stopped the poll. The 700 ms request is lost and the 1800 ms one has to wait for it.
    await page.clock.runFor(2400);
    await expect.poll(requests).toBe(2);
    await page.clock.runFor(6800);
    await expect.poll(requests).toBe(3);
    await content.evaluate('reply(window.ids[2], 100)');
    await expect.poll(height).toBe('56px');
    await content.evaluate('reply(window.ids[1])');
    await page.clock.runFor(10_000);
    expect(await height()).toBe('56px');
    expect(await requests()).toBe(3);
  });

  it('offers only the site’s theme’s categories while it is the only theme, and leaves development fixtures out', async () => {
    await show(false);
    await expect.poll(() => panel().locator('.insert-head').count()).toBeGreaterThan(0);
    expect(await category().locator('option').first().textContent()).toBe('All sections');
    expect((await category().locator('option').allTextContents()).some((h) => / from /.test(h) && !/^Patterns/.test(h))).toBe(false);
    expect((await heads()).some((h) => / from /.test(h) && !/^Patterns/.test(h))).toBe(false);
  });

  it('lists every installed theme’s categories in the one menu, the site’s first, and shows one chosen alone (#6828)', async () => {
    await show();
    await expect.poll(heads).toEqual(expect.arrayContaining(['Heroes & intros', 'Heroes & intros from Aurora']));
    const all = await heads();
    expect(all.indexOf('Heroes & intros')).toBeLessThan(all.indexOf('Heroes & intros from Aurora'));
    expect(await category().inputValue()).toBe('');
    await category().selectOption({ label: 'Heroes & intros from Aurora' });
    // The menu names the category, so its heading is left to screen readers.
    await expect.poll(() => panel().locator('.insert-body .insert-group').count()).toBe(1);
    expect(await heads()).toEqual([]);
    expect(await panel().locator('.insert-body .insert-group h4.sr-only').textContent()).toBe('Heroes & intros from Aurora');
    await category().selectOption({ label: 'All sections' });
    await expect.poll(heads).toEqual(expect.arrayContaining(['Heroes & intros', 'Heroes & intros from Aurora']));
  });

  it('lists the ready-made sections under Sections and the themes’ blocks under Elements (#4046, #6828)', async () => {
    await show();
    await expect.poll(() => panel().locator('.insert-group').count()).toBeGreaterThan(0);
    const order = () =>
      panel()
        .locator('.insert-group')
        .evaluateAll((els) =>
          els.map((g) => {
            const d = (g as unknown as { dataset: Record<string, string> }).dataset;
            return d.group ?? d.kind;
          })
        );
    expect((await order()).every((g) => g === 'section')).toBe(true);
    await elementsTab();
    await expect.poll(order).toContain('blocks');
    const groups = await order();
    expect(groups.indexOf('blocks')).toBeGreaterThan(groups.indexOf('basics'));
    expect(groups).not.toContain('section');
    expect(await heads()).toContain('Blocks');
  });

  it('opens a block’s Manage menu on a right-click under Elements, as a section picture’s does', async () => {
    await show();
    await elementsTab();
    const block = panel().locator('.insert-group[data-group="blocks"] .insert-tile').first();
    await block.waitFor();
    await block.click({ button: 'right' });
    await expect.poll(() => page.getByRole('menu').count()).toBe(1);
    expect(await page.getByRole('menu').getAttribute('aria-label')).toMatch(/^Manage /);
  });

  it('finds both themes’ designs of one name in search, each named by its theme, and places the other theme’s from it', async () => {
    await show();
    await panel().getByRole('combobox', { name: 'Search sections and elements' }).fill(hero);
    const rows = panel().locator('[role="option"]', { hasText: hero });
    // Each named by its theme: the other's in its group, the site's beside its group.
    await expect
      .poll(() => rows.allTextContents())
      .toEqual(
        expect.arrayContaining([
          expect.stringContaining('Heroes & intros from Aurora'),
          expect.stringContaining('Heroes & intros from Foundation')
        ])
      );
    // The tabs and the category menu give way to search, which reaches every theme and both tabs.
    expect(await category().count()).toBe(0);
    expect(await panel().getByRole('tab').count()).toBe(0);
    await rows.filter({ hasText: 'from Aurora' }).first().click();
    await expect.poll(async () => Object.keys((await state()).components)).toContain(`${ALT}.hero.split`);
    const sent = await page.evaluate(() => (globalThis as unknown as { sent: Array<Record<string, unknown>> }).sent);
    expect(sent).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'node.insert', componentId: 'hero.split', packId: ALT })])
    );
    const st = await state();
    const home = st.pages[st.site.homePageId];
    expect(home.rootIds.map((id) => (home.nodes[id] as InstanceNode).definitionId)).toContain(`${ALT}.hero.split`);
  });

  const search = () => panel().getByRole('combobox', { name: 'Search sections and elements' });

  it('offers a Shop section first for "shop", and Enter adds the highlighted result, shown first when scrolled out of view (#5303)', async () => {
    await show();
    await search().fill('shop');
    const first = panel().locator('[role="option"]').first();
    await expect.poll(() => first.getAttribute('aria-selected')).toBe('true');
    expect(await first.innerText()).not.toMatch(/Schedule|Map/);
    const key = (await first.getAttribute('data-key'))!;
    const componentId = key.replace(/^s:(?:[^:]+:)?/, '');
    expect(componentId).toMatch(/^shop\./);
    const sent = () => page.evaluate(() => (globalThis as unknown as { sent: Array<Record<string, unknown>> }).sent);
    // Scrolled out of view, the highlighted result is shown first, and the next Enter adds it.
    await page.evaluate(`(() => {
      const body = document.querySelector('#dock-panel-insert .insert-body');
      body.style.height = '120px';
      body.style.overflow = 'auto';
      body.scrollTop = body.scrollHeight;
    })()`);
    const outOfView = `(() => {
      const row = document.querySelector('#dock-panel-insert [role="option"]');
      const body = document.querySelector('#dock-panel-insert .insert-body').getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return box.top < body.top - 1 || box.bottom > body.bottom + 1;
    })()`;
    expect(await page.evaluate(outOfView)).toBe(true);
    await search().press('Enter');
    await expect.poll(() => page.evaluate(outOfView)).toBe(false);
    expect(await sent()).toEqual([]);
    await search().press('Enter');
    await expect.poll(sent).toEqual([expect.objectContaining({ type: 'node.insert', componentId })]);
    // The cursor stays in search, so typing carries on.
    expect(
      await search().evaluate((el) => el === (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement)
    ).toBe(true);
  });

  // A narrow sidebar (#5226): two-up section tiles left a name 66-74px, so "Testimonials" broke to "Testimonial / s" and
  // "Page introduction" to "Page / introduc-…". Section tiles list one to a row there, as element tiles do.
  describe('in a narrow sidebar (#5226)', () => {
    // The test's tsconfig has no DOM library: what runs in the page is written as source.
    const inPage = <T>(src: string) => page.evaluate<T>(src);
    const sectionGrids = `[...document.querySelectorAll('#dock-panel-insert .insert-group[data-kind="section"] .insert-grid')]`;
    const grids = () =>
      inPage<Array<{ tracks: number; cells: number[] }>>(
        `${sectionGrids}.map((g) => ({
          tracks: getComputedStyle(g).gridTemplateColumns.split(' ').length,
          cells: [...g.querySelectorAll('[role="row"]')]
            .map((r) => r.querySelectorAll('[role="gridcell"]').length)
            .filter((n) => n > 0)
        }))`
      );
    // Each word of every section name that is drawn on more than one line.
    const split = () =>
      inPage<string[]>(
        `[...document.querySelectorAll('#dock-panel-insert .insert-tile.section .insert-label strong')].flatMap((el) => {
          const text = el.firstChild;
          if (!text || text.nodeType !== Node.TEXT_NODE) return [];
          return [...text.textContent.matchAll(/\\S+/g)].flatMap((m) => {
            const range = document.createRange();
            range.setStart(text, m.index);
            range.setEnd(text, m.index + m[0].length);
            const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
            return lines.size > 1 ? [m[0]] : [];
          });
        })`
      );
    const width = (w: number) => inPage<void>(`document.getElementById('root').style.setProperty('--w', '${w}px')`);
    const narrow = () => panel().locator('.insert-panel.narrow').count();
    const tiles = () => panel().locator('.insert-group[data-kind="section"] .insert-tile.section');

    beforeEach(async () => {
      const styles = ['tokens', 'reset', 'primitives', 'layout'].map((n) =>
        readFileSync(resolve(`src/renderer/src/styles/${n}.css`), 'utf8')
      );
      await page.addStyleTag({
        content: [
          '@layer tokens, reset, base, primitives, layout, components;',
          ...styles,
          readFileSync(resolve('src/renderer/src/panels/InsertPanel.css'), 'utf8'),
          '#dock-panel-insert { display: flex; flex-direction: column; width: var(--w); height: 1000px; }'
        ].join('\n')
      });
    });

    it('lists section pictures one to a row at any width, each name on one line', async () => {
      await width(200);
      await show();
      await expect.poll(() => tiles().count()).toBeGreaterThan(0);
      await expect.poll(narrow).toBe(1);
      for (const w of [200, 320]) {
        await width(w);
        const shown = await grids();
        expect(shown.length).toBeGreaterThan(0);
        for (const g of shown) {
          expect(g.tracks).toBe(1);
          expect(g.cells.every((n) => n === 1)).toBe(true);
        }
        expect(await split()).toEqual([]);
      }
    });

    it('keeps focus on the element it was on, in view, as the sidebar narrows and widens again', async () => {
      await width(320);
      await show();
      await elementsTab();
      const basics = '.insert-group[data-group="basics"]';
      await expect.poll(() => panel().locator(`${basics} .insert-tile.basic`).count()).toBeGreaterThan(1);
      // The last tile in a row's second column: one tile to a row moves it furthest down the list.
      const second = panel().locator(`${basics} [role="gridcell"]:nth-child(2) > .insert-tile.basic`).last();
      const key = await second.getAttribute('data-key');
      await second.focus();
      const focusedKey = () => inPage<string | null>(`document.activeElement?.getAttribute('data-key') ?? null`);
      const inView = () =>
        inPage<boolean>(
          `(() => {
            const body = document.querySelector('#dock-panel-insert .insert-body').getBoundingClientRect();
            const tile = document.activeElement.getBoundingClientRect();
            return tile.top >= body.top - 0.5 && tile.bottom <= body.bottom + 0.5;
          })()`
        );
      expect(await focusedKey()).toBe(key);
      await width(200);
      await expect.poll(narrow).toBe(1);
      await expect.poll(focusedKey).toBe(key);
      await expect.poll(inView).toBe(true);
      await width(320);
      await expect.poll(narrow).toBe(0);
      await expect.poll(focusedKey).toBe(key);
    });

    it.each(['light', 'dark'] as const)('cuts nothing off at 200px, on either tab, in %s (#6828)', async (appearance) => {
      await width(200);
      await inPage<void>(`document.documentElement.dataset.appearance = '${appearance}'`);
      await show();
      await expect.poll(() => tiles().count()).toBeGreaterThan(0);
      // What reaches past the panel's edge, and the words of the title, tabs and menu cut short.
      const over = () =>
        inPage<string[]>(
          `(() => {
            const right = document.querySelector('#dock-panel-insert').getBoundingClientRect().right;
            const parts = '.insert-title h3, .insert-search, .insert-tabs .tab, .insert-category, .insert-tile, .insert-head';
            return [...document.querySelectorAll('#dock-panel-insert :is(' + parts + ')')]
              .filter((el) => el.getBoundingClientRect().right > right + 0.5 || (!el.matches('.insert-tile, .insert-search') && el.scrollWidth > el.clientWidth + 1))
              .map((el) => el.className + ': ' + (el.textContent ?? '').trim().slice(0, 30));
          })()`
        );
      expect(await over()).toEqual([]);
      await elementsTab();
      await expect.poll(() => panel().locator('.insert-tile.basic').count()).toBeGreaterThan(0);
      expect(await over()).toEqual([]);
    });

    // One 14px edge on both sides: search, the category menu and the tiles end together, whether scrollbars overlay
    // the list (macOS) or take room beside it.
    it.each(['overlay', 'classic'] as const)(
      'lines search and the category menu up with the tiles, with %s scrollbars (#6828)',
      async (bars) => {
        await width(280);
        if (bars === 'classic')
          await page.addStyleTag({
            content:
              '#dock-panel-insert :is(.insert-body, .insert-edge) { scrollbar-width: auto !important; scrollbar-color: auto !important; } #dock-panel-insert ::-webkit-scrollbar { width: 11px; } #dock-panel-insert ::-webkit-scrollbar-thumb { background: #888; }'
          });
        await show();
        await expect.poll(() => tiles().count()).toBeGreaterThan(0);
        const rights = () =>
          inPage<number[]>(
            `['.insert-search', '.insert-category', '.insert-tile.section'].map((s) =>
            Math.round(document.querySelector('#dock-panel-insert ' + s).getBoundingClientRect().right))`
          );
        const lefts = () =>
          inPage<number[]>(
            `['.insert-search', '.insert-category', '.insert-tile.section'].map((s) =>
            Math.round(document.querySelector('#dock-panel-insert ' + s).getBoundingClientRect().left - document.querySelector('#dock-panel-insert').getBoundingClientRect().left))`
          );
        const [search, menu, tile] = await rights();
        expect(menu).toBe(search);
        expect(tile).toBe(search);
        expect(await lefts()).toEqual([14, 14, 14]);
        const gutter = await inPage<number>(
          `(() => { const b = document.querySelector('#dock-panel-insert .insert-body'); return b.offsetWidth - b.clientWidth; })()`
        );
        if (bars === 'classic') expect(gutter).toBeGreaterThan(0);
        const panelRight = await inPage<number>(`Math.round(document.querySelector('#dock-panel-insert').getBoundingClientRect().right)`);
        expect(panelRight - tile).toBe(14 + gutter);
      }
    );
  });
});
