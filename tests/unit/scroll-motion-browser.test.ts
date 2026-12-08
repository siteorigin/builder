/**
 * Scroll motion (#5051) in a real headless browser: a page with a container that rises into place with the scroll,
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

/** The site's stylesheets, then each component's own styles, as the built site (or the editor's preview) ships them. */
function sheets(files: Map<string, string>): string {
  const scoped = [...files]
    .filter(([path]) => path.endsWith('.svelte'))
    .map(([path, source]) => compile(source, { filename: path, generate: 'client', runes: true }).css?.code ?? '');
  return [...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), ...scoped].join('\n');
}

beforeAll(async () => {
  const s = site();
  const files = generateProject(s);
  css = sheets(files);
  editorCss = sheets(generateProject(s, { instrument: true }));
  body = await renderRoute(files, pageFile(s.pages[s.site.homePageId]));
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
    options: BrowserContextOptions & { sheet?: string; editing?: boolean } = {}
  ): Promise<{ page: Page; close: () => Promise<void> }> {
    const { sheet = css, editing = false, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: VIEW, ...contextOptions });
    const page = await context.newPage();
    await page.setContent(
      `<!doctype html><html${editing ? ' data-so-editing' : ''}><head><meta charset="utf-8"><style>${sheet}</style></head><body style="margin:0"><main id="main">${body}</main></body></html>`,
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
});
