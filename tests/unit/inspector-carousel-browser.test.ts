/**
 * The Inspector shows a bulleted list's Carousel switch (#2333), on a page's own elements and in a component's design,
 * and sends the edit that turns it on or off; and it adds a slide to a content carousel, or another expandable section
 * after one (#4233). The real Inspector and store run in a real browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementNode, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { projectDesign } from './fixtures/packs';
import { CAROUSEL } from './fixtures/carousel-designs';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-carousel.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // As the editor does before it first renders.
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', state }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  window.sent = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => { if (path === 'project.apply') window.sent.push(JSON.stringify(args)); return any(''); }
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
        name: 'inspector-carousel',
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

/** A list on Home, a list that is a link, and the Carousel design placed there and detached into the page's own elements. */
function project() {
  const s0 = createStarterState('business', 'Test Studio', false);
  const design = projectDesign(s0, CAROUSEL);
  const home = s0.site.homePageId;
  const owner = { kind: 'page' as const, id: home };
  const r = applyOperations(s0, [
    { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' },
    {
      type: 'node.insert',
      owner,
      index: 1,
      definitionId: design.id,
      props: { slides: [{ caption: 'A', image: { assetId: null, alt: '' }, link: { type: 'none', target: '' } }] }
    }
  ]);
  const placed = r.results[1].nodeId as string;
  const section = r.results[0].nodeId as string;
  // A content carousel and an expandable section, as Insert's elements make them (#4233).
  const s: ProjectState = applyOperations(r.state, [
    { type: 'component.detachInstance', owner, nodeId: placed },
    { type: 'node.insert', newNodeId: 'n_content01', owner, parentId: section, slot: 'content', primitive: 'carousel' },
    { type: 'node.insert', newNodeId: 'n_details01', owner, parentId: section, slot: 'content', primitive: 'expandable' }
  ]).state;
  const nodes = s.pages[home].nodes;
  const track = Object.values(nodes).find((n) => n.kind === 'element' && n.carousel)!.id;
  nodes.n_plainlist = { id: 'n_plainlist', kind: 'element', tag: 'ul', children: [] } as ElementNode;
  nodes.n_linklist = {
    id: 'n_linklist',
    kind: 'element',
    tag: 'ul',
    children: [],
    link: { type: 'url', target: 'https://example.com' }
  } as ElementNode;
  nodes.n_box = { id: 'n_box', kind: 'element', tag: 'div', children: [] } as ElementNode;
  // Marks a hand edit can leave: on a container that is no list, and one that is not even `true`.
  nodes.n_stale = { id: 'n_stale', kind: 'element', tag: 'div', children: [], carousel: true } as ElementNode;
  nodes.n_damaged = { id: 'n_damaged', kind: 'element', tag: 'div', children: [], carousel: false } as unknown as ElementNode;
  s.pages[home].rootIds.push('n_plainlist', 'n_linklist', 'n_box', 'n_stale', 'n_damaged');
  return { s, home, track, design: design.id, section };
}

describe.skipIf(!browserInstalled)('the Carousel switch of a bulleted list (#2333)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, home, track, design, section } = project();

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

  const show = async (patch: Record<string, unknown>) => {
    await page.evaluate(([st, p]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, p), [
      s,
      { leftTab: null, ...patch }
    ] as const);
    await page.locator('#dock-panel-inspect .panel-body.insp').waitFor();
    return page.getByRole('switch', { name: 'Carousel', exact: true });
  };
  const onPage = (nodeId: string) => show({ selection: { owner: { kind: 'page', id: home }, instancePath: [], nodeId } });
  /** The operations of each edit the Inspector has asked the app to make. */
  const sent = () =>
    page.evaluate(() =>
      (globalThis as unknown as { sent: string[] }).sent.map((a) => (JSON.parse(a) as [{ operations: unknown[] }])[0].operations)
    );
  const toggled = (nodeId: string, value: boolean, owner: { kind: string; id: string } = { kind: 'page', id: home }) => [
    [{ type: 'node.setContent', owner, nodeId, field: 'carousel', value }]
  ];

  it('shows a detached carousel as on, and turns it off', async () => {
    const control = await onPage(track);
    expect(await control.isChecked()).toBe(true);
    await control.click();
    await expect.poll(sent).toEqual(toggled(track, false));
  });

  it('turns a plain list into one', async () => {
    const control = await onPage('n_plainlist');
    expect(await control.isChecked()).toBe(false);
    await control.click();
    await expect.poll(sent).toEqual(toggled('n_plainlist', true));
  });

  it('is locked on a list that is a link, saying why, and absent from other containers', async () => {
    expect(await (await onPage('n_linklist')).isDisabled()).toBe(true);
    expect(await page.locator('#dock-panel-inspect').innerText()).toContain('that is not itself a link');
    expect(await (await onPage('n_box')).count()).toBe(0);
  });

  it('stays open to take a mark off a container that can no longer be a carousel', async () => {
    for (const nodeId of ['n_stale', 'n_damaged']) {
      const control = await onPage(nodeId);
      expect(await control.isChecked(), nodeId).toBe(true);
      expect(await control.isDisabled(), nodeId).toBe(false);
    }
    await page.getByRole('switch', { name: 'Carousel', exact: true }).click();
    await expect.poll(sent).toEqual(toggled('n_damaged', false));
  });

  it('is on the list in the component’s own design too', async () => {
    const control = await show({
      definitionMode: { definitionId: design },
      selection: { owner: { kind: 'component', id: design }, instancePath: [], nodeId: 'track' }
    });
    expect(await control.isChecked()).toBe(true);
    await control.click();
    await expect.poll(sent).toEqual(toggled('track', false, { kind: 'component', id: design }));
  });

  describe('the content carousel and expandable section Insert makes (#4233)', () => {
    const owner = { kind: 'page', id: home };

    it('adds an empty slide to the end of a carousel, as a list item', async () => {
      await onPage('n_content01');
      await page.getByRole('button', { name: 'Add slide' }).click();
      const ops = (await expect.poll(sent).toHaveLength(1), (await sent())[0]) as Array<Record<string, unknown>>;
      const id = ops[0].newNodeId;
      expect(ops).toEqual([
        expect.objectContaining({ type: 'node.insert', owner, parentId: 'n_content01', primitive: 'stack', newNodeId: id }),
        { type: 'node.setContent', owner, nodeId: id, field: 'tag', value: 'li' },
        { type: 'node.rename', owner, nodeId: id, name: 'Slide 4' }
      ]);
    });

    it('adds no slide to a carousel whose slides come from a list, nor to another container', async () => {
      // The Carousel design repeats its slides from its Slides property.
      await show({
        definitionMode: { definitionId: design },
        selection: { owner: { kind: 'component', id: design }, instancePath: [], nodeId: 'track' }
      });
      expect(await page.getByRole('switch', { name: 'Carousel', exact: true }).count()).toBe(1);
      expect(await page.getByRole('button', { name: 'Add slide' }).count()).toBe(0);
      // Back on the page: a plain list and a plain container show their Inspector, with no Add slide.
      for (const nodeId of ['n_plainlist', 'n_box']) {
        await show({ definitionMode: null, selection: { owner: { kind: 'page', id: home }, instancePath: [], nodeId } });
        expect(await page.getByRole('button', { name: 'Add expandable section after' }).count(), nodeId).toBe(0);
        expect(await page.locator('#dock-panel-inspect').innerText(), nodeId).toContain('A container with');
        expect(await page.getByRole('button', { name: 'Add slide' }).count(), nodeId).toBe(0);
      }
    });

    it('adds another expandable section just after this one, beside it rather than inside', async () => {
      await onPage('n_details01');
      await page.getByRole('button', { name: 'Add expandable section after' }).click();
      await expect
        .poll(sent)
        .toEqual([
          [expect.objectContaining({ type: 'node.insert', owner, parentId: section, slot: 'content', index: 2, primitive: 'expandable' })]
        ]);
    });
  });
});
