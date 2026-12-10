/**
 * Scroll motion (#5051, #5203) in a real headless browser: a page with a container that rises into place with the scroll,
 * prerendered as the exported site renders it, with its generated stylesheets and no script at all. Checks where the
 * container is drawn at points of its entry into view, scrolling down and back up again (it starts its distance below
 * its place and rises into it, the author's own shift added, its opacity untouched, and nothing around it moving), and
 * that it holds still where the author put it with reduced motion, in print, in a browser without scroll timelines,
 * while the keyboard's focus is inside it, and in the editor's preview in Edit.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ElementNode, ProjectState, TextNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { routeCss } from './fixtures/route-css';

const GEN = '\0gen:';
const VIEW = { width: 1280, height: 720 };
/** How far the container starts below its place, and how tall it is. */
const DISTANCE = 48;
const HEIGHT = 300;
/** The author's own shift, which the rise adds to. */
const SHIFT = { x: 12, y: 6 };

/**
 * A home page with only these: a tall spacer, a container 300px tall shifted by the author, rising 48px over the whole
 * of its entry, with a heading and a link inside it, then a section after it and another tall spacer.
 */
function site(): ProjectState {
  const s = createStarterState('business', 'Rise Studio', false);
  const home = s.pages[s.site.homePageId];
  for (const id of home.rootIds) delete home.nodes[id];
  const spacer = (id: string): ElementNode =>
    ({ id, kind: 'element', tag: 'div', children: [], styles: { base: { minHeight: '1200px' } } }) as ElementNode;
  home.nodes.n_top = spacer('n_top');
  home.nodes.n_end = spacer('n_end');
  home.nodes.n_title = { id: 'n_title', kind: 'text', tag: 'h2', text: 'Rising' } as TextNode;
  home.nodes.n_go = { id: 'n_go', kind: 'link', link: { type: 'url', target: 'https://example.com/' }, label: 'Go', appearance: 'primary' };
  home.nodes.n_rise = {
    id: 'n_rise',
    kind: 'element',
    tag: 'section',
    children: ['n_title', 'n_go'],
    styles: { base: { height: `${HEIGHT}px`, translateX: `${SHIFT.x}px`, translateY: `${SHIFT.y}px` } },
    scrollMotion: { preset: 'rise', distance: DISTANCE, start: 0, end: 100 }
  } as ElementNode;
  home.nodes.n_after = {
    id: 'n_after',
    kind: 'element',
    tag: 'section',
    children: [],
    styles: { base: { minHeight: '200px' } }
  } as ElementNode;
  // A card that links somewhere, with a container inside it that rises: the card's link takes the keyboard's focus.
  home.nodes.n_inner = {
    id: 'n_inner',
    kind: 'element',
    tag: 'div',
    children: [],
    styles: { base: { height: `${HEIGHT}px` } },
    scrollMotion: { preset: 'rise', distance: DISTANCE, start: 0, end: 100 }
  } as ElementNode;
  // A wrapper between the card and the container, so the card's link is no direct parent of what rises.
  home.nodes.n_wrap = { id: 'n_wrap', kind: 'element', tag: 'div', children: ['n_inner'] } as ElementNode;
  home.nodes.n_card = {
    id: 'n_card',
    kind: 'element',
    tag: 'div',
    children: ['n_wrap'],
    link: { type: 'url', target: 'https://example.com/card' }
  } as ElementNode;
  home.nodes.n_tail = spacer('n_tail');
  home.rootIds = ['n_top', 'n_rise', 'n_after', 'n_end', 'n_card', 'n_tail'];
  return s;
}

/**
 * A home page with a container of each other preset (#5203), each 300px tall between tall spacers: a full-width section
 * that slides left, one that slides right, one that fades in to the author's own opacity and one that grows in to the
 * author's own size, each over the whole of its entry.
 */
function presetSite(): ProjectState {
  const s = createStarterState('business', 'Rise Studio', false);
  const home = s.pages[s.site.homePageId];
  for (const id of home.rootIds) delete home.nodes[id];
  const ids: string[] = [];
  const add = (id: string, scrollMotion: unknown, styles: Record<string, string> = {}) => {
    const gap = `${id}_gap`;
    home.nodes[gap] = { id: gap, kind: 'element', tag: 'div', children: [], styles: { base: { minHeight: '1200px' } } } as ElementNode;
    home.nodes[id] = {
      id,
      kind: 'element',
      tag: 'section',
      children: [],
      styles: { base: { height: `${HEIGHT}px`, ...styles } },
      scrollMotion
    } as ElementNode;
    ids.push(gap, id);
  };
  add('n_left', { preset: 'slide-left', distance: DISTANCE, start: 0, end: 100 });
  add('n_right', { preset: 'slide-right', distance: DISTANCE, start: 0, end: 100 });
  add('n_fade', { preset: 'fade', start: 0, end: 100 }, { opacity: '0.8' });
  add('n_scale', { preset: 'scale', start: 0, end: 100 });
  // Placed outside the page's flow, against the page itself rather than its main: it holds still, never sliding past
  // the clip.
  add(
    'n_abs',
    { preset: 'slide-left', distance: DISTANCE, start: 0, end: 100 },
    { position: 'absolute', top: '3000px', left: '0px', width: '100%' }
  );
  home.nodes.n_tail = { id: 'n_tail', kind: 'element', tag: 'div', children: [], styles: { base: { minHeight: '1200px' } } } as ElementNode;
  home.rootIds = [...ids, 'n_tail'];
  return s;
}

/**
 * A design of the project's own (#5379) whose inner container fades in over its whole entry, with a list of its
 * placement's items, each a container that fades in too, placed twice on the home page with tall spacers around each.
 */
function designSite(): ProjectState {
  const s = createStarterState('business', 'Rise Studio', false);
  const fade = { preset: 'fade', start: 0, end: 100 };
  const box = (id: string, children: string[] = [], scrollMotion?: unknown): ElementNode =>
    ({
      id,
      kind: 'element',
      tag: 'div',
      children,
      styles: { base: { height: `${HEIGHT}px` } },
      ...(scrollMotion ? { scrollMotion } : {})
    }) as ElementNode;
  const nodes = [
    { id: 'c_root', kind: 'element', tag: 'section', children: ['c_body', 'c_list'] } as ElementNode,
    box('c_body', [], fade),
    { id: 'c_list', kind: 'repeat', list: { $prop: 'items' }, children: ['c_item'] },
    box('c_item', [], fade)
  ];
  s.components.cmp_card = {
    schemaVersion: 1,
    id: 'cmp_card',
    componentId: 'cmp_card',
    contractVersion: 1,
    kind: 'managed',
    owner: 'project',
    name: 'Card',
    description: '',
    category: 'content',
    tags: [],
    properties: { items: { type: 'list', label: 'Items', itemLabel: 'Item', fields: {}, default: [] } },
    parts: { root: { nodeId: 'c_root', label: 'Card' } },
    tree: { rootIds: ['c_root'], nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) }
  } as unknown as ProjectState['components'][string];
  const home = s.pages[s.site.homePageId];
  for (const id of home.rootIds) delete home.nodes[id];
  const gap = (id: string): ElementNode =>
    ({ id, kind: 'element', tag: 'div', children: [], styles: { base: { minHeight: '1200px' } } }) as ElementNode;
  const place = (id: string) => ({
    id,
    kind: 'instance',
    definitionId: 'cmp_card',
    props: { items: [{ id: `${id}_1` }, { id: `${id}_2` }] }
  });
  for (const n of [gap('n_g1'), place('n_one'), gap('n_g2'), place('n_two'), gap('n_g3')]) home.nodes[n.id] = n as never;
  home.rootIds = ['n_g1', 'n_one', 'n_g2', 'n_two', 'n_g3'];
  return s;
}

/** The page's body HTML as the exported site prerenders it, without hydration comments. */
async function renderRoute(files: Map<string, string>, route: string): Promise<string> {
  const entry = `export { render } from 'svelte/server';\nexport { default as Page } from ${JSON.stringify(GEN + route)};`;
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ssr: { noExternal: true },
    plugins: [
      {
        name: 'generated-route',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths' || id === '$app/state' || id === '$app/navigation') return `\0${id}`;
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (files.has(path)) return GEN + path;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0$app/paths') return "export const resolve = (p) => p; export const asset = (p) => '/' + p; export const base = '';";
          if (id === '\0$app/state') return "export const page = { route: { id: '/' }, url: new URL('https://site.test/') };";
          if (id === '\0$app/navigation')
            return 'export const afterNavigate = () => {}; export const onNavigate = () => {}; export const beforeNavigate = () => {};';
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
          return { code, moduleType: 'js' };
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The route did not bundle');
  const dir = mkdtempSync(join(tmpdir(), 'so-rise-route-'));
  try {
    const file = join(dir, 'route.mjs');
    writeFileSync(file, chunk.code);
    const mod = (await import(pathToFileURL(file).href)) as {
      render: (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
      Page: unknown;
    };
    return mod.render(mod.Page, { props: {} }).body.replace(/<!--[\s\S]*?-->/g, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let body = '';
let css = '';
let editorCss = '';
let presetBody = '';
let presetCss = '';
let designBody = '';
let designCss = '';

/** The site's stylesheets, then each component's own styles, as the built site (or the editor's preview) ships them. */
function sheets(files: Map<string, string>): string {
  const scoped = [...files]
    .filter(([path]) => path.endsWith('.svelte'))
    .map(([path, source]) => compile(source, { filename: path, generate: 'client', runes: true }).css?.code ?? '');
  // Each page's own rules follow site.css, as the website's page loads its own stylesheet after it (#5314).
  return [
    ...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''),
    routeCss(files),
    ...scoped
  ].join('\n');
}

beforeAll(async () => {
  const s = site();
  const files = generateProject(s);
  css = sheets(files);
  editorCss = sheets(generateProject(s, { instrument: true }));
  body = await renderRoute(files, pageFile(s.pages[s.site.homePageId]));
  const p = presetSite();
  const presetFiles = generateProject(p);
  presetCss = sheets(presetFiles);
  presetBody = await renderRoute(presetFiles, pageFile(p.pages[p.site.homePageId]));
  const d = designSite();
  const designFiles = generateProject(d);
  designCss = sheets(designFiles);
  designBody = await renderRoute(designFiles, pageFile(d.pages[d.site.homePageId]));
}, 60_000);

const ready = existsSync(chromium.executablePath());
if (!ready) describe.skip('scroll motion in a browser (needs Chromium)', () => it('runs in a browser', () => {}));

/*
 * What runs in the page is written as source, as in parallax-browser.test.ts: these tests compile without the DOM's types.
 */
interface Read {
  /** How far the container is drawn from its place in the layout, in px. */
  dx: number;
  dy: number;
  /** Its top in the document's layout, and the next section's, which must never change. */
  layoutDoc: number;
  afterDoc: number;
  opacity: string;
  animation: string;
}
const reader = (id: string) => `(() => {
  const el = document.querySelector('.so-n-${id}');
  const r = el.getBoundingClientRect();
  let x = 0, y = 0;
  for (let n = el; n; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
  return { dx: r.left + scrollX - x, dy: r.top + scrollY - y, layoutDoc: y, afterDoc: el.nextElementSibling?.offsetTop ?? 0, opacity: getComputedStyle(el).opacity, animation: getComputedStyle(el).animationName };
})()`;
const READ = reader('n_rise');

describe.runIf(ready)('scroll motion in Chromium', { timeout: 30_000 }, () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  /** The page, without any script of its own (as a page served as plain HTML is), with the stylesheet as given. */
  async function open(
    options: BrowserContextOptions & { sheet?: string; editing?: boolean; markup?: string; dir?: 'rtl' } = {}
  ): Promise<{ page: Page; close: () => Promise<void> }> {
    const { sheet = css, editing = false, markup = body, dir, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: VIEW, ...contextOptions });
    const page = await context.newPage();
    await page.setContent(
      `<!doctype html><html${editing ? ' data-so-editing' : ''}${dir ? ` dir="${dir}"` : ''}><head><meta charset="utf-8"><style>${sheet}</style></head><body style="margin:0"><main id="main">${markup}</main></body></html>`,
      { waitUntil: 'domcontentloaded' }
    );
    return { page, close: () => context.close() };
  }

  /** Scrolls so the container is `progress` of its way through its entry (0 its top at the screen's bottom edge, 1 its bottom), then reads it. */
  async function at(page: Page, progress: number, read = READ): Promise<Read> {
    const first = await page.evaluate<Read>(read);
    await page.evaluate(`window.scrollTo(0, ${first.layoutDoc - VIEW.height + progress * HEIGHT})`);
    await frames(page);
    return page.evaluate<Read>(read);
  }

  /** Two frames, so the scroll timeline has ticked. */
  const frames = (page: Page) => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');

  /** Focuses what `selector` names without scrolling to it, and says whether it took focus and the page stayed put. */
  async function focusInPlace(page: Page, selector: string): Promise<{ focused: boolean; scroll: number }> {
    const scroll = await page.evaluate<number>('scrollY');
    const focused = await page.evaluate<boolean>(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus({ preventScroll: true }); return document.activeElement === el; })()`
    );
    await frames(page);
    return { focused, scroll: (await page.evaluate<number>('scrollY')) - scroll };
  }

  it('renders the container with its own class and no script or wrapper of its own', () => {
    expect(body).toMatch(/<section class="so-n-n_rise">\s*<h2 class="so-n-n_title">/);
    expect(body).not.toContain('<script');
    expect(body).not.toMatch(/scroll|rise-/i);
  });

  it('rises into place as it scrolls into view and sinks back as it scrolls out, the author’s shift kept and nothing else moving', async () => {
    const { page, close } = await open();
    try {
      expect(await page.evaluate<boolean>(`CSS.supports('animation-timeline: view()')`)).toBe(true);
      const down: Read[] = [];
      for (const progress of [0.1, 0.5, 0.9]) {
        const r = await at(page, progress);
        down.push(r);
        expect(r.dx, `x at ${progress}`).toBeCloseTo(SHIFT.x, 0);
        expect(r.dy, `y at ${progress}`).toBeCloseTo(SHIFT.y + (1 - progress) * DISTANCE, 0);
        expect(r.opacity).toBe('1');
      }
      // Past its entry it sits where the author put it.
      const done = await at(page, 1.5);
      expect(done.dy).toBeCloseTo(SHIFT.y, 1);
      // Before its entry starts it waits its whole distance down, out of sight.
      const before = await at(page, -0.5);
      expect(before.dy).toBeCloseTo(SHIFT.y + DISTANCE, 0);
      // Back up the page, it follows the scroll the other way.
      for (const [i, progress] of [0.9, 0.5, 0.1].entries()) expect((await at(page, progress)).dy).toBeCloseTo(down[2 - i].dy, 0);
      for (const r of [...down, done, before]) {
        expect(r.layoutDoc).toBe(down[0].layoutDoc);
        expect(r.afterDoc).toBe(down[0].afterDoc);
      }
    } finally {
      await close();
    }
  });

  for (const [still, options] of [
    ['for a visitor who asks for reduced motion', { reducedMotion: 'reduce' }],
    ['in print', { media: 'print' }],
    ['in a browser without scroll timelines', { sheet: 'unsupported' }],
    ['in the editor’s preview in Edit', { sheet: 'editor', editing: true }]
  ] as const) {
    it(`holds still where the author put it ${still}`, async () => {
      const sheet =
        'sheet' in options
          ? options.sheet === 'editor'
            ? editorCss
            : css.replaceAll('@supports (animation-timeline: view())', '@supports (animation-timeline: no-such-timeline())')
          : css;
      const { page, close } = await open({
        ...('reducedMotion' in options ? { reducedMotion: options.reducedMotion } : {}),
        ...('editing' in options ? { editing: options.editing } : {}),
        sheet
      });
      try {
        if ('media' in options) await page.emulateMedia({ media: 'print' });
        for (const progress of [0.1, 0.5]) {
          const r = await at(page, progress);
          expect(r.dx).toBeCloseTo(SHIFT.x, 1);
          expect(r.dy, `y at ${progress}`).toBeCloseTo(SHIFT.y, 1);
          expect(r.animation).toBe('none');
        }
      } finally {
        await close();
      }
    });
  }

  it('rises in the editor’s preview in Preview, where Edit’s mark is gone', async () => {
    const { page, close } = await open({ sheet: editorCss });
    try {
      expect((await at(page, 0.5)).dy).toBeCloseTo(SHIFT.y + DISTANCE / 2, 0);
    } finally {
      await close();
    }
  });

  it('holds still while the keyboard’s focus is inside it, and rises again once focus leaves', async () => {
    const { page, close } = await open();
    try {
      expect((await at(page, 0.5)).dy).toBeCloseTo(SHIFT.y + DISTANCE / 2, 0);
      expect(await focusInPlace(page, '.so-n-n_go')).toEqual({ focused: true, scroll: 0 });
      const focused = await page.evaluate<Read>(READ);
      expect(focused.dy).toBeCloseTo(SHIFT.y, 1);
      expect(focused.dx).toBeCloseTo(SHIFT.x, 1);
      await page.evaluate('document.activeElement.blur()');
      expect((await at(page, 0.5)).dy).toBeCloseTo(SHIFT.y + DISTANCE / 2, 0);
    } finally {
      await close();
    }
  });

  it('holds a container still while the link of the card it sits in has the keyboard’s focus', async () => {
    const { page, close } = await open();
    const inner = reader('n_inner');
    try {
      expect(body).toMatch(/<a [^>]*class="[^"]*\bso-n-n_card\b[^"]*"[^>]*>\s*<div class="so-n-n_wrap">\s*<div class="so-n-n_inner">/);
      expect((await at(page, 0.5, inner)).dy).toBeCloseTo(DISTANCE / 2, 0);
      expect(await focusInPlace(page, '.so-n-n_card')).toEqual({ focused: true, scroll: 0 });
      expect((await page.evaluate<Read>(inner)).dy).toBeCloseTo(0, 1);
      await page.evaluate('document.activeElement.blur()');
      expect((await at(page, 0.5, inner)).dy).toBeCloseTo(DISTANCE / 2, 0);
    } finally {
      await close();
    }
  });
  /** How wide the container is drawn against its laid-out width. */
  const extra = (id: string) => `(() => {
    const el = document.querySelector('.so-n-${id}');
    return { ratio: el.getBoundingClientRect().width / el.offsetWidth };
  })()`;
  /** How far a visitor's sideways scroll (a wheel, then the arrow key) moves the page, put back after. */
  async function sideways(page: Page): Promise<number> {
    await page.mouse.move(VIEW.width / 2, VIEW.height / 2);
    await page.mouse.wheel(400, 0);
    await page.keyboard.press('ArrowRight');
    await frames(page);
    const x = await page.evaluate<number>('scrollX');
    await page.evaluate('window.scrollTo({ left: 0, behavior: "instant" })');
    return x;
  }

  for (const dir of [undefined, 'rtl'] as const) {
    it(`slides into place ${dir ? 'mirrored on a right-to-left page' : 'sideways'}, never giving the page a sideways scroll`, async () => {
      const { page, close } = await open({ sheet: presetCss, markup: presetBody, dir });
      const flip = dir ? -1 : 1;
      try {
        for (const [id, from] of [
          ['n_left', DISTANCE * flip],
          ['n_right', -DISTANCE * flip],
          ['n_abs', 0]
        ] as const) {
          for (const progress of [-0.5, 0, 0.5, 1.5]) {
            const r = await at(page, progress, reader(id));
            const left = progress <= 0 ? 1 : progress >= 1 ? 0 : 1 - progress;
            expect(r.dx, `${id} x at ${progress}`).toBeCloseTo(from * left, 0);
            expect(r.dy, `${id} y at ${progress}`).toBeCloseTo(0, 1);
            expect(await sideways(page), `${id} sideways scroll at ${progress}`).toBe(0);
          }
        }
      } finally {
        await close();
      }
    });
  }

  it('would scroll sideways without the page’s clip, so the check above can fail', async () => {
    const { page, close } = await open({ sheet: presetCss.replace(/overflow-x: clip;/, ''), markup: presetBody });
    try {
      await at(page, -0.5, reader('n_left'));
      expect(await sideways(page)).toBeGreaterThan(0);
    } finally {
      await close();
    }
  });

  it('fades in to the author’s own opacity, and back out as it scrolls away', async () => {
    const { page, close } = await open({ sheet: presetCss, markup: presetBody });
    try {
      for (const [progress, opacity] of [
        [-0.5, 0],
        [0.5, 0.4],
        [1.5, 0.8],
        [0.25, 0.2]
      ] as const) {
        const r = await at(page, progress, reader('n_fade'));
        expect(Number(r.opacity), `opacity at ${progress}`).toBeCloseTo(opacity, 1);
        expect(r.dx).toBeCloseTo(0, 1);
        expect(r.dy).toBeCloseTo(0, 1);
      }
    } finally {
      await close();
    }
  });

  it('grows in from a little smaller, its place in the page unmoved', async () => {
    const { page, close } = await open({ sheet: presetCss, markup: presetBody });
    try {
      for (const [progress, ratio] of [
        [-0.5, 0.92],
        [0.5, 0.96],
        [1.5, 1]
      ] as const) {
        const r = await at(page, progress, reader('n_scale'));
        const { ratio: drawn } = await page.evaluate<{ ratio: number }>(extra('n_scale'));
        expect(drawn, `size at ${progress}`).toBeCloseTo(ratio, 2);
        expect(r.opacity).toBe('1');
        expect(r.afterDoc - r.layoutDoc).toBe(HEIGHT);
      }
    } finally {
      await close();
    }
  });

  it('holds every preset still for a visitor who asks for reduced motion', async () => {
    const { page, close } = await open({ sheet: presetCss, markup: presetBody, reducedMotion: 'reduce' });
    try {
      for (const id of ['n_left', 'n_right', 'n_fade', 'n_scale']) {
        const r = await at(page, 0.5, reader(id));
        expect(r.animation, id).toBe('none');
        expect(r.dx).toBeCloseTo(0, 1);
        expect((await page.evaluate<{ ratio: number }>(extra(id))).ratio).toBeCloseTo(1, 3);
      }
      expect(Number((await at(page, 0.5, reader('n_fade'))).opacity)).toBeCloseTo(0.8, 2);
    } finally {
      await close();
    }
  });
  it('moves each placement of a design, and each item of its list, as it alone scrolls into view (#5379)', async () => {
    const { page, close } = await open({ sheet: designCss, markup: designBody });
    try {
      // Every copy shares one class and one rule, and each has a view timeline of its own.
      const read = (cls: string) => `(() => [...document.querySelectorAll('[class*="${cls}"]')].map((el) => {
        let y = 0;
        for (let n = el; n; n = n.offsetParent) y += n.offsetTop;
        return { top: y, opacity: Number(getComputedStyle(el).opacity) };
      }))()`;
      const bodies = await page.evaluate<Array<{ top: number }>>(read('__c_body'));
      const items = await page.evaluate<Array<{ top: number }>>(read('__c_item'));
      expect(bodies).toHaveLength(2);
      expect(items).toHaveLength(4);
      // Halfway through the first placement's entry: its body half faded in, the second placement's still transparent.
      await page.evaluate(`window.scrollTo(0, ${bodies[0].top - VIEW.height + HEIGHT / 2})`);
      await frames(page);
      let b = await page.evaluate<Array<{ opacity: number }>>(read('__c_body'));
      let i = await page.evaluate<Array<{ opacity: number }>>(read('__c_item'));
      expect(b[0].opacity).toBeCloseTo(0.5, 1);
      expect(b[1].opacity).toBeCloseTo(0, 2);
      // The first placement's items, below its body, have not started; neither has the second's.
      expect(i.map((x) => x.opacity)).toEqual([0, 0, 0, 0]);
      // Halfway through its first item's entry: the body has finished, the first item is halfway, the second not yet.
      await page.evaluate(`window.scrollTo(0, ${items[0].top - VIEW.height + HEIGHT / 2})`);
      await frames(page);
      b = await page.evaluate<Array<{ opacity: number }>>(read('__c_body'));
      i = await page.evaluate<Array<{ opacity: number }>>(read('__c_item'));
      expect(b[0].opacity).toBeCloseTo(1, 2);
      expect(i[0].opacity).toBeCloseTo(0.5, 1);
      expect(i[1].opacity).toBeCloseTo(0, 2);
      // Halfway through the second placement's entry: it moves on its own, the first sits in place.
      await page.evaluate(`window.scrollTo(0, ${bodies[1].top - VIEW.height + HEIGHT / 2})`);
      await frames(page);
      b = await page.evaluate<Array<{ opacity: number }>>(read('__c_body'));
      expect(b[0].opacity).toBeCloseTo(1, 2);
      expect(b[1].opacity).toBeCloseTo(0.5, 1);
    } finally {
      await close();
    }
  });

  it('holds a design’s containers still in Edit and for reduced motion (#5379)', async () => {
    for (const options of [
      { editing: true, sheet: sheets(generateProject(designSite(), { instrument: true })) },
      { reducedMotion: 'reduce' as const }
    ]) {
      const { page, close } = await open({ sheet: designCss, markup: designBody, ...options });
      try {
        const first = await page.evaluate<number>(`document.querySelector('[class*="__c_body"]').getBoundingClientRect().top + scrollY`);
        await page.evaluate(`window.scrollTo(0, ${first - VIEW.height + HEIGHT / 2})`);
        await frames(page);
        const opacities = await page.evaluate<number[]>(
          `[...document.querySelectorAll('[class*="__c_body"], [class*="__c_item"]')].map((el) => Number(getComputedStyle(el).opacity))`
        );
        expect(
          opacities.every((o) => o === 1),
          JSON.stringify(options)
        ).toBe(true);
      } finally {
        await close();
      }
    }
  });
});
