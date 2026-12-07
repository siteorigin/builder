/**
 * The Inspector leaves out the settings that change nothing as the others stand (#2176): an Embed's height while its
 * shape keeps an aspect ratio, a Video's playback unless the video is a file, and a Gallery image's Link unless clicking it
 * follows the link (#4093). Each comes back with the value it had.
 * The real Inspector and store run in a real browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-inactive-fields.test';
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
      {
        name: 'inspector-inactive-fields',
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

/** The business starter with an Embed and a Video on top of the home page, and a video file in Assets. */
function project() {
  const s0 = createStarterState('business', 'Test Studio', false);
  const home = s0.site.homePageId;
  const r = applyOperations(s0, [
    { type: 'node.insert', owner: { kind: 'page', id: home }, parentId: null, index: 0, componentId: 'media.embed' },
    { type: 'node.insert', owner: { kind: 'page', id: home }, parentId: null, index: 0, componentId: 'media.video' },
    { type: 'node.insert', owner: { kind: 'page', id: home }, parentId: null, index: 0, componentId: 'media.gallery' }
  ]);
  const s: ProjectState = r.state;
  s.assets.assets.v_tour = {
    id: 'v_tour',
    name: 'tour.mp4',
    file: 'static/assets/tour.mp4',
    mime: 'video/mp4',
    bytes: 1,
    hash: 'h',
    kind: 'video',
    createdAt: '2026-01-01T00:00:00Z'
  };
  return { s, home, embed: r.results[0].nodeId as string, video: r.results[1].nodeId as string, gallery: r.results[2].nodeId as string };
}

describe.skipIf(!browserInstalled)('inactive Embed and Video settings (#2176)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, home, embed, video, gallery } = project();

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

  /** The Inspector's field labels for the node, with its props set as given. */
  const labels = async (nodeId: string, props: Record<string, unknown>, ready: string) => {
    const state = structuredClone(s);
    Object.assign((state.pages[home].nodes[nodeId] as InstanceNode).props, props);
    const selection = { owner: { kind: 'page', id: home }, instancePath: [], nodeId };
    await page.evaluate(
      ([st, sel]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, { leftTab: null, selection: sel }),
      [state, selection] as const
    );
    await page.getByLabel(ready, { exact: true }).first().waitFor();
    return page.locator('#dock-panel-inspect label').allInnerTexts();
  };

  it('shows an Embed’s height only for a fixed height, with the height it had', async () => {
    for (const size of ['16:9', '4:3', '1:1']) {
      const shown = await labels(embed, { url: 'https://cal.com/studio', size, height: 800 }, 'Shape');
      expect(shown).toContain('Shape');
      expect(shown).not.toContain('Height (px)');
    }
    expect(await labels(embed, { url: 'https://cal.com/studio', size: 'fixed', height: 800 }, 'Height (px)')).toContain('Height (px)');
    expect(await page.getByLabel('Height (px)', { exact: true }).inputValue()).toBe('800');
  });

  it('shows a Video’s playback only for a video file, with the playback it had', async () => {
    for (const url of [{ url: '' }, { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }, { url: 'https://vimeo.com/76979871' }]) {
      const shown = await labels(video, { url, playback: 'loop' }, 'Video title');
      expect(shown).toContain('Video title');
      expect(shown).not.toContain('File playback');
    }
    for (const url of [{ assetId: 'v_tour' }, { url: 'https://media.example.com/tour.mp4' }])
      expect(await labels(video, { url, playback: 'loop' }, 'Video title')).toContain('File playback');
  });

  it('shows a Gallery image’s Link only while clicking it follows the link, with the link it had (#4093)', async () => {
    const row = (id: string, caption: string, action?: string) => ({
      id,
      image: { assetId: null, alt: '' },
      caption,
      link: { type: 'url', target: `https://example.com/${id}` },
      ...(action ? { action } : {})
    });
    /** The labels and the Link field's text in each item's open row, every row opened. */
    const rows = async (images: unknown[]) => {
      await labels(gallery, { images }, 'Heading');
      const out: Record<string, { labels: string[]; field: boolean; link: string | null }> = {};
      for (const it of images as Array<{ id: string }>) {
        const head = page.locator(`#list-head-${it.id}`);
        if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
        const body = page.locator(`#list-item-${it.id}`);
        await body.getByText('When clicked', { exact: true }).first().waitFor();
        const address = body.getByRole('textbox', { name: /Web address/ });
        out[it.id] = {
          labels: (await body.locator('label').allInnerTexts()).map((l) => l.trim()),
          field: (await body.getByText('Link', { exact: true }).count()) > 0,
          link: (await address.count()) ? await address.first().inputValue() : null
        };
      }
      return out;
    };
    // Show full image (the default, set or not) and Nothing leave the link out; Follow link shows it, kept as it was.
    // Each row by its own action, whichever comes first.
    for (const action of [undefined, 'image', 'none']) {
      const shown = await rows([row('b', 'Loft', 'link'), row('a', 'Kitchen', action), row('c', 'Porch', 'link')]);
      expect(shown.a.labels).toContain('When clicked');
      expect(shown.a).toMatchObject({ field: false, link: null });
      expect(shown.b).toMatchObject({ field: true, link: 'https://example.com/b' });
      expect(shown.c).toMatchObject({ field: true, link: 'https://example.com/c' });
    }
    const back = await rows([row('a', 'Kitchen', 'link'), row('d', 'Garden', 'image')]);
    expect(back.a).toMatchObject({ field: true, link: 'https://example.com/a' });
    expect(back.d).toMatchObject({ field: false, link: null });
  });
});
