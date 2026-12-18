/**
 * What inspect_layout says sizes and spaces an element it is asked about (#6938): the real preview bridge measures pages
 * in a frame set up as the measuring frame is. The pages of the first tests are the generated Svelte, rendered on the
 * server in the generated layout's markup with the generated stylesheets; the rest are shapes built for one case each.
 */
import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { compile } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { InspectionDesc, InspectionLayout, InspectionNeighbour } from '@shared/inspection';
import type { NodeTree, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, LAYOUT_FILL_CSS } from '@generator/index';
import { bridge } from './bridge-script';

const ORIGIN = 'http://inspect.test';
const HEIGHT = 900;

interface Report {
  viewportHeight: number;
  documentHeight: number;
  targets: Array<{
    elements: Array<{ box: { y: number; height: number } | null; layout?: InspectionLayout }>;
    omittedLayouts?: number;
  }>;
  /** What the browser computes for each element asked for, read by the test. */
  computed: Array<Record<string, string>>;
}

let browser: Browser;

/** The page `html` measured for `targets` at `width`, by the bridge, in a frame as tall as the measuring window. */
async function inspect(html: string, targets: InspectionDesc[], width = 1280): Promise<Report> {
  const page = await browser.newPage();
  try {
    await page.route(`${ORIGIN}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: html });
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>editor</title>' });
    });
    await page.goto(`${ORIGIN}/`);
    // Runs in the browser, so it is passed as text (the Node project has no DOM types).
    return await page.evaluate<Report>(`new Promise((done, fail) => {
      const frame = document.createElement('iframe');
      frame.name = 'so-test';
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '${width}px', height: '${HEIGHT}px', border: '0', visibility: 'hidden' });
      const targets = ${JSON.stringify(targets)};
      window.addEventListener('message', (e) => {
        if (e.data?.sessionId !== 'so-test') return;
        if (e.data.type === 'ready')
          frame.contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'inspect', payload: { requestId: 'r', targets } }, '*');
        if (e.data.type === 'inspectResult') {
          const computed = targets.map((t) => {
            const el = frame.contentDocument.querySelector('[data-so-ctx="' + t.ctx + '"][data-so-node="' + t.node + '"]');
            const s = frame.contentWindow.getComputedStyle(el);
            return { paddingTop: s.paddingTop, paddingBottom: s.paddingBottom, marginTop: s.marginTop, marginBottom: s.marginBottom };
          });
          done({ ...e.data.payload.report, computed });
        }
      });
      setTimeout(() => fail(new Error('No inspection result.')), 15000);
      frame.src = '/frame';
      document.body.appendChild(frame);
    })`);
  } finally {
    await page.close();
  }
}

/** A route of the preview the editor generates for `state`, rendered on the server, with its stylesheets. */
async function render(state: ProjectState, routeFile: string): Promise<{ body: string; css: string }> {
  const files = generateProject(state, { instrument: true });
  const src = new Map<string, string>([...files].map(([p, text]) => [`\0site/${p}`, String(text)]));
  expect([...files.keys()]).toContain(routeFile);
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ssr: { noExternal: true },
    plugins: [
      {
        name: 'preview-site',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith('$app/')) return id.startsWith('\0') ? id : `\0${id}`;
          if (importer?.startsWith('\0site/') && id.startsWith('.')) {
            const path = `\0${posix.join(posix.dirname(importer.slice(1)), id)}`;
            if (src.has(path)) return path;
          }
          return src.has(id) ? id : null;
        },
        load(id) {
          if (id === '\0entry')
            return `import { render } from 'svelte/server'; import Page from ${JSON.stringify(`\0site/${routeFile}`)}; export const page = () => render(Page);`;
          if (id === '\0$app/paths') return 'export const base = ""; export const resolve = (p) => p; export const asset = (p) => "/" + p;';
          if (id === '\0$app/state')
            return 'export const page = { url: new URL("http://inspect.test/"), params: {}, route: { id: "/" }, data: {} };';
          if (id === '\0$app/environment') return 'export const browser = false; export const dev = true; export const building = false;';
          const text = src.get(id);
          if (text === undefined) return null;
          if (id.endsWith('.css')) return { code: '', moduleType: 'js' };
          return {
            code: id.endsWith('.svelte') ? compile(text, { filename: id.slice(1), generate: 'server', css: 'injected' }).js.code : text,
            moduleType: 'js'
          };
        }
      }
    ],
    build: {
      write: false,
      ssr: true,
      minify: false,
      rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The page did not bundle');
  const { page } = (await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(chunk.code).toString('base64')}`)) as {
    page: () => { body: string };
  };
  return {
    body: page().body,
    css: [...files]
      .filter(([p]) => p.endsWith('.css'))
      .map(([, text]) => String(text))
      .join('\n')
  };
}

const so = (node: string, ctx = 'page:p') => `data-so-ctx="${ctx}" data-so-node="${node}"`;
const at = (node: string, ctx = 'page:p'): InspectionDesc => ({ ctx, node, items: '' });
const FOOTER = at('foot', 'shell:footer');

/** A page in the generated layout's markup: SvelteKit's wrapper, a header of 80px, <main> and a footer of 120px. */
const shell = (
  main: string,
  css = '',
  footer = true
) => `<!doctype html><html><head><meta charset="utf-8"><style>${LAYOUT_FILL_CSS}</style><style>${css}</style><style>body{margin:0}</style></head><body>
<div style="display: contents"><a class="so-skip-link" href="#main" style="position:absolute;top:-99px">Skip to content</a><header ${so('head', 'shell:header')} style="height:80px">Header</header>
<main id="main">${main}</main>${footer ? `<div style="display: contents"><footer ${so('foot', 'shell:footer')} style="box-sizing:border-box;height:120px;padding-top:24px">Footer</footer></div>` : ''}</div>
<script type="module" src="/bridge.js"></script></body></html>`;

const layoutOf = (r: Report, i: number): InspectionLayout => {
  const l = r.targets[i].elements[0].layout;
  if (!l) throw new Error(`No layout for target ${i}: ${JSON.stringify(r.targets[i])}`);
  return l;
};
/** The reasons for a space, which must add up to it. */
const reasons = (n: InspectionNeighbour | undefined) => {
  if (!n) throw new Error('No neighbour');
  const sum = (n.from ?? []).reduce((t, f) => t + f.px, 0);
  expect(Math.abs(sum - n.space), JSON.stringify(n)).toBeLessThan(0.1 * ((n.from?.length ?? 0) + 1));
  return (n.from ?? []).map((f) => [f.cause, f.by, f.px]);
};

describe.skipIf(!existsSync(chromium.executablePath()))('what sizes and spaces an element', { timeout: 60_000 }, () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it('lays the space above the footer of a short page to the page filling the window, from either side of it', async () => {
    const r = await inspect(shell(`<section ${so('last')} style="height:200px;margin-bottom:16px">Last</section>`), [at('last'), FOOTER]);
    expect(r.viewportHeight).toBe(HEIGHT);
    expect(r.documentHeight).toBe(HEIGHT);
    const below = layoutOf(r, 0).below!;
    expect(below).toMatchObject({ element: 'footer', desc: FOOTER, space: 500, paddingTop: 24 });
    expect(reasons(below)).toEqual([
      ['margin-bottom', 'this', 16],
      ['page-fills-window', 'main#main', 484]
    ]);
    const above = layoutOf(r, 1).above!;
    expect(above).toMatchObject({ element: 'section', desc: at('last'), space: 500 });
    expect(reasons(above)).toEqual([
      ['page-fills-window', 'main#main', 484],
      ['margin-bottom', 'neighbor', 16]
    ]);
    // The page's own boxes around it say how: <main> grows in a body at least as tall as the window.
    expect(layoutOf(r, 0).within).toEqual([
      { element: 'main#main', stretches: ['width'], grows: 'height' },
      { element: 'body', minHeight: `${HEIGHT}px` }
    ]);
  });

  it('never blames the window on a longer page, one without a footer, or for a section’s own minimum height', async () => {
    const long = await inspect(shell(`<section ${so('last')} style="height:1200px;margin-bottom:40px">Last</section>`), [at('last')]);
    expect(reasons(layoutOf(long, 0).below)).toEqual([['margin-bottom', 'this', 40]]);
    const alone = await inspect(shell(`<section ${so('last')} style="height:200px">Last</section>`, '', false), [at('last')]);
    expect(layoutOf(alone, 0).below).toBeUndefined();
    // The text of a section held open by its own minimum: part of the space is the section's, the rest the window's.
    const held = await inspect(
      shell(
        `<section ${so('last')} style="min-height:300px;padding-bottom:30px"><p ${so('text')} style="margin:0;height:50px">Text</p></section>`
      ),
      [at('text'), at('last')]
    );
    expect(reasons(layoutOf(held, 0).below)).toEqual([
      ['min-height', 'section', 250],
      ['padding-bottom', 'section', 30],
      ['page-fills-window', 'main#main', 370]
    ]);
    expect(layoutOf(held, 1)).toMatchObject({ minHeight: '300px', padding: { bottom: 30 } });
  });

  it('reports the padding a section takes from a style preset, as the browser computes it', async () => {
    const start = createStarterState('blank', 'Preset Studio', false);
    const id = start.site.homePageId;
    const home = start.pages[id];
    home.nodes.n_band = {
      id: 'n_band',
      kind: 'element',
      tag: 'section',
      children: ['n_text'],
      stylePresets: ['sp_roomyroom']
    } as NodeTree['nodes'][string];
    home.nodes.n_text = { id: 'n_text', kind: 'text', tag: 'p', text: 'Opening hours' } as NodeTree['nodes'][string];
    home.rootIds = ['n_band'];
    start.tokens.stylePresets = { sp_roomyroom: { name: 'Roomy', styles: { paddingBlockEnd: '72px' } } };
    const { body, css } = await render(start, 'src/routes/+page.svelte');
    const r = await inspect(shell(body, css), [at('n_band', `page:${id}`)]);
    expect(r.computed[0].paddingBottom).toBe('72px');
    expect(layoutOf(r, 0).padding?.bottom).toBe(72);
  });

  it('says which spacing lies between the list and the closing band of a collection index with its own layout', async () => {
    const ctx = 'archive:studies';
    const el = (id: string, tag: string, children: string[], base: Record<string, string>) => ({
      id,
      kind: 'element',
      tag,
      children,
      styles: { base }
    });
    const text = (id: string, value: string) => ({ id, kind: 'text', tag: 'p', text: value });
    const { state } = applyOperations(createStarterState('blank', 'Riverside Studio', false), [
      {
        type: 'collection.create',
        collectionId: 'studies',
        name: 'Studies',
        kind: 'structured',
        hasBody: false,
        route: '/studies/',
        pages: { detail: true, archive: true }
      },
      {
        type: 'entry.create',
        collectionId: 'studies',
        entryId: 'en_one',
        title: 'Study One',
        slug: 'study-01',
        publishedAt: '2026-01-02',
        draft: false
      },
      {
        type: 'collection.update',
        collectionId: 'studies',
        archiveTemplate: {
          rootIds: ['n_list', 'n_band'],
          nodes: {
            n_list: el('n_list', 'section', ['n_item'], { paddingBlockEnd: '40px', marginBlockEnd: '24px' }),
            n_item: text('n_item', 'Study One'),
            n_band: el('n_band', 'section', ['n_close'], { paddingBlockStart: '56px', marginBlockStart: '64px' }),
            n_close: text('n_close', 'Talk to us')
          }
        }
      }
    ] as EditOperation[]);
    const { body, css } = await render(state, 'src/routes/studies/+page.svelte');
    const r = await inspect(shell(body, css), [at('n_list', ctx), at('n_band', ctx)]);
    const below = layoutOf(r, 0).below!;
    expect(below).toMatchObject({ desc: at('n_band', ctx), space: 64, paddingTop: 56 });
    // The band's margin holds them apart; the list's own, smaller, collapses into it.
    expect(below.from).toEqual([{ px: 64, cause: 'margin-top', over: 24, by: 'neighbor' }]);
    expect(layoutOf(r, 0)).toMatchObject({ margin: { bottom: 24 }, padding: { bottom: 40 } });
    expect(layoutOf(r, 1).above).toMatchObject({ desc: at('n_list', ctx), space: 64, paddingBottom: 40 });
    expect(layoutOf(r, 1).above!.from).toEqual([{ px: 64, cause: 'margin-top', over: 24, by: 'this' }]);
  });

  it('finds a margin that collapses out of the boxes it is in, and names the element it belongs to', async () => {
    const r = await inspect(
      shell(
        `<section ${so('a')}><p ${so('end')} style="margin:0 0 50px">End</p></section><section ${so('b')} style="margin-top:20px"><h2 ${so('title')} style="margin:30px 0 0">Title</h2></section>`
      ),
      [at('a'), at('title')]
    );
    expect(layoutOf(r, 0).below!.from).toEqual([{ px: 50, cause: 'margin-bottom', over: 30, by: 'p', desc: at('end') }]);
    expect(layoutOf(r, 1).above).toMatchObject({ desc: at('a'), space: 50 });
    expect(layoutOf(r, 1).above!.from).toEqual([{ px: 50, cause: 'margin-bottom', over: 30, by: 'p', desc: at('end') }]);
  });

  it('tells a container’s gap, alignment, stretch and growth apart, beside an element and under it', async () => {
    const r = await inspect(
      shell(`
      <div ${so('row')} style="display:flex;gap:20px;height:300px;padding:10px">
        <div ${so('one')} style="width:200px">One</div>
        <div ${so('two')} style="flex:1;margin-left:12px">Two</div>
        <div ${so('three')} style="width:100px;height:60px">Three</div>
      </div>
      <div ${so('col')} style="display:flex;flex-direction:column;justify-content:space-between;row-gap:16px;height:400px">
        <div ${so('top')} style="height:50px">Top</div><div ${so('bottom')} style="height:50px">Bottom</div>
      </div>
      <div ${so('grid')} style="display:grid;grid-template-columns:1fr 1fr;gap:30px"><div ${so('g1')} style="height:100px;align-self:start">1</div><div ${so('g2')} style="height:200px">2</div><div ${so('g3')}>3</div></div>`),
      ['one', 'two', 'three', 'top', 'g1', 'g3'].map((n) => at(n))
    );
    const [one, two, three, top, g1, g3] = r.targets.map((_, i) => layoutOf(r, i));
    expect(one.stretches).toEqual(['height']);
    expect(one.left).toBeUndefined();
    expect(one.right).toMatchObject({ desc: at('two'), space: 32 });
    expect(reasons(one.right)).toEqual([
      ['margin-left', 'neighbor', 12],
      ['column-gap', 'div', 20]
    ]);
    expect(two).toMatchObject({ grows: 'width', margin: { left: 12 } });
    expect(reasons(three.below)).toEqual([
      ['taller-sibling', 'div', 240],
      ['padding-bottom', 'div', 10]
    ]);
    expect(three.stretches).toBeUndefined();
    expect(reasons(top.below)).toEqual([
      ['row-gap', 'div', 16],
      ['alignment', 'div', 284]
    ]);
    expect(reasons(g1.below)).toEqual([
      ['row-gap', 'div', 30],
      ['alignment', 'div', 100]
    ]);
    expect(g3.stretches).toEqual(['width', 'height']);
    expect(g3.above).toMatchObject({ desc: at('g1'), space: 130 });
  });

  it('measures a code component by the box inside its wrapper, and leaves out what is out of the flow', async () => {
    const r = await inspect(
      shell(`
      <div ${so('code')} data-so-code="true" style="display:contents"><style>.hero{padding:33px 0 44px}</style><section class="hero so-code-root"><p>Hero</p></section></div>
      <div ${so('badge')} style="position:absolute;top:300px;margin:5px">Badge</div>
      <section ${so('next')} style="margin-top:18px">Next</section>`),
      [at('code'), at('badge')]
    );
    expect(layoutOf(r, 0)).toMatchObject({ padding: { top: 33, bottom: 44 }, below: { desc: at('next'), space: 18 } });
    expect(layoutOf(r, 0).above).toMatchObject({ element: 'header', space: 0 });
    expect(layoutOf(r, 0).above).not.toHaveProperty('from');
    const badge = layoutOf(r, 1);
    expect(badge).toMatchObject({ position: 'absolute', margin: { top: 5, bottom: 5 } });
    expect(badge.above ?? badge.below).toBeUndefined();
  });

  it('says why boxes overlap, and never invents a reason it cannot tell', async () => {
    const r = await inspect(
      shell(
        `<section ${so('a')} style="height:200px">A</section><section ${so('b')} style="height:200px;margin-top:-30px">B</section><section ${so('c')} style="height:100px;position:relative;top:25px">C</section>`
      ),
      [at('a'), at('b')]
    );
    expect(reasons(layoutOf(r, 0).below)).toEqual([['margin-top', 'neighbor', -30]]);
    expect(reasons(layoutOf(r, 1).below)).toEqual([['other', 'main#main', 25]]);
  });

  it('spaces the first few items of a list, saying how many more it left out', async () => {
    const items = Array.from({ length: 6 }, (_, i) => `<li ${so('item')} data-so-items="i${i}">Item</li>`).join('');
    const r = await inspect(shell(`<ul ${so('list')}>${items}</ul>`), [at('item')]);
    expect(r.targets[0].elements.map((e) => !!e.layout)).toEqual([true, true, true, false, false, false]);
    expect(r.targets[0].omittedLayouts).toBe(3);
  });
});
