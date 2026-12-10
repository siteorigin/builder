/**
 * Foundation's heroes revealing their heading word by word (#3503) in real headless browsers: each hero as the exported
 * site prerenders it, with Svelte's comments kept as a browser meets them, its scoped styles, the theme's styles and the
 * generated observer. Each heading's words come in one after another while the heading keeps one accessible name, its
 * size and its place, and the hero its layout; the page's own text is back once they are in. Without JavaScript, with
 * reduced motion and in print, the heading simply shows.
 */
import { existsSync } from 'node:fs';
import { chromium, webkit, type Browser, type BrowserContextOptions, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { appearJs } from '@generator/appear';
import { renderRoute } from './fixtures/render-route';
import { withoutThemeMotion } from './fixtures/packs';
import { routeCss } from './fixtures/route-css';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const ENGINES = (
  [
    ['chromium', chromium],
    ['webkit', webkit]
  ] as Array<[string, BrowserType]>
).filter(([, engine]) => existsSync(engine.executablePath()));

if (!ENGINES.length) describe.skip('hero word reveals in a browser (needs Chromium or WebKit)', () => it('runs in a browser', () => {}));

const HEROES = ['hero.centered', 'hero.split', 'hero.screenshot'] as const;
const SPACER = '<div style="height: 1400px"></div>';

/** A blank site whose Home places each hero, each revealing its heading's words, below the screen and apart. */
function site(): { s: ProjectState; headings: string[] } {
  let s = createStarterState('blank', 'Hero Studio', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  s = applyOperations(
    s,
    HEROES.map((componentId): EditOperation => ({ type: 'node.insert', owner, componentId }))
  ).state;
  const home = s.pages[s.site.homePageId];
  const placed = home.rootIds
    .map((id) => home.nodes[id] as InstanceNode)
    .filter((n) => s.components[n.definitionId]?.componentId.startsWith('hero.'));
  expect(placed.map((n) => s.components[n.definitionId].componentId)).toEqual([...HEROES]);
  s = applyOperations(
    s,
    placed.map((n): EditOperation => ({ type: 'instance.setProp', owner, nodeId: n.id, prop: 'headingEntrance', value: 'words' }))
  ).state;
  return { s, headings: placed.map((n) => String(s.components[n.definitionId].properties.heading.default)) };
}

let html = '';
let css = '';
let headings: string[] = [];

beforeAll(async () => {
  const built = site();
  headings = built.headings;
  const files = generateProject(built.s);
  const scoped: string[] = [];
  const body = await renderRoute(files, pageFile(built.s.pages[built.s.site.homePageId]), { comments: true, css: scoped });
  // Apart, so each hero enters alone.
  html = body.replace(/<section\b/g, `${SPACER}<section`);
  css = [
    ...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''),
    routeCss(files),
    ...scoped
  ].join('\n');
}, 60_000);

const nth = (i: number) => `document.querySelectorAll('[data-appear="words"]')[${i}]`;
type Read = {
  state: string | null;
  words: string[];
  split: boolean;
  text: string;
  opacity: string;
  animation: string;
  tag: string;
  nodes: string[];
  heading: number[];
  hero: number[];
};
const READ = (i: number) =>
  `(() => { const el = ${nth(i)}; const cs = getComputedStyle(el); const box = (r) => [r.left, r.top + scrollY, r.width, r.height].map((n) => Math.round(n)); return { state: el.getAttribute('data-appear-state'), words: [...el.querySelectorAll('[data-so-word]')].map((s) => s.textContent), split: el.hasAttribute('data-appear-words'), text: el.textContent, opacity: cs.opacity, animation: cs.animationName, tag: el.localName, nodes: [...el.childNodes].map((n) => n.nodeType === 8 ? '#comment:' + n.nodeValue : n.nodeName), heading: box(el.getBoundingClientRect()), hero: box(el.closest('section').getBoundingClientRect()) }; })()`;
const SLOW = '[data-so-word], [data-appear-state="running"] { animation-duration: 20s !important; }';

describe.each(ENGINES)('hero word reveals in %s', { timeout: 30_000 }, (_name, engine) => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await engine.launch({ headless: true, executablePath: engine.executablePath(), timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  async function open(
    options: BrowserContextOptions & { extraCss?: string; script?: boolean; body?: string } = {}
  ): Promise<{ page: Page; close: () => Promise<void> }> {
    const { extraCss = '', script: run = true, body = html, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...contextOptions });
    const page = await context.newPage();
    const script = run ? `<script type="module">${appearJs()}\nwindow.__stop = observeAppear();\nwindow.__ready = true;</script>` : '';
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}\n${extraCss}</style></head><body><main>${body}${SPACER}</main>${script}</body></html>`,
      { waitUntil: 'domcontentloaded' }
    );
    if (run) await page.waitForFunction('window.__ready === true');
    return { page, close: () => context.close() };
  }
  const read = (page: Page, i: number) => page.evaluate<Read>(READ(i));
  const enter = async (page: Page, i: number) => {
    await page.evaluate(`${nth(i)}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
    await page.waitForFunction(`${nth(i)}.getAttribute('data-appear-state') === 'running'`);
  };
  const named = (page: Page, text: string) => page.getByRole('heading', { name: text, exact: true }).count();

  it('shows each hero’s heading as written without JavaScript', async () => {
    const { page, close } = await open({ script: false, ...(_name === 'webkit' ? {} : { javaScriptEnabled: false }) });
    try {
      for (const [i, text] of headings.entries()) {
        expect(await read(page, i), HEROES[i]).toMatchObject({
          state: null,
          words: [],
          split: false,
          text,
          opacity: '1',
          animation: 'none',
          tag: 'h1'
        });
        expect(await named(page, text)).toBe(1);
      }
    } finally {
      await close();
    }
  });

  it('brings each hero’s heading in word by word, keeping its name, its size, its place and the hero’s layout', async () => {
    const plain = await open({ script: false });
    const still = await Promise.all(headings.map((_, i) => read(plain.page, i)));
    await plain.close();
    const { page, close } = await open({ extraCss: SLOW });
    try {
      for (const [i, text] of headings.entries()) {
        const waiting = await read(page, i);
        // Below the screen, unseen and whole: Svelte's empty comment closes what the heading holds.
        expect(waiting, HEROES[i]).toMatchObject({ state: 'waiting', words: [], text, opacity: '0', nodes: ['#text', '#comment:'] });
        expect(waiting.heading).toEqual(still[i].heading);
        expect(waiting.hero).toEqual(still[i].hero);
        await enter(page, i);
        const now = await read(page, i);
        expect(now, HEROES[i]).toMatchObject({
          state: 'running',
          split: true,
          words: text.split(' '),
          text,
          opacity: '1',
          animation: 'none'
        });
        // The comment stays where it was, after the words.
        expect(now.nodes.at(-1)).toBe('#comment:');
        expect(now.heading).toEqual(still[i].heading);
        expect(now.hero).toEqual(still[i].hero);
        expect(await named(page, text)).toBe(1);
      }
    } finally {
      await close();
    }
  });

  it('puts the page’s own text back once the words are in', async () => {
    const { page, close } = await open();
    try {
      for (const [i, text] of headings.entries()) {
        await page.evaluate(`window.__text = ${nth(i)}.firstChild`);
        await enter(page, i);
        // Split, one word after another, then whole again.
        const split = await read(page, i);
        expect(split.split, HEROES[i]).toBe(true);
        const delays = await page.evaluate<number[]>(
          `[...${nth(i)}.querySelectorAll('[data-so-word]')].map((s) => parseFloat(getComputedStyle(s).animationDelay))`
        );
        expect(delays.every((d, k) => !k || d > delays[k - 1])).toBe(true);
        await page.waitForFunction(`${nth(i)}.getAttribute('data-appear-state') === null`, undefined, { timeout: 3_000 });
        expect(await read(page, i), HEROES[i]).toMatchObject({
          words: [],
          split: false,
          text,
          opacity: '1',
          animation: 'none',
          nodes: ['#text', '#comment:']
        });
        expect(await page.evaluate<boolean>(`${nth(i)}.firstChild === window.__text`)).toBe(true);
      }
    } finally {
      await close();
    }
  });

  it('brings in whole a heading built in the browser that ends in an empty comment, which anchors a block there', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      // As Svelte builds an {#if} in the browser (a page reached by navigation): the branch's text, then its anchor.
      await page.evaluate(
        `(() => { const h = document.createElement('h2'); h.id = 'built'; h.setAttribute('data-appear', 'words'); h.append('Built in the browser here', document.createComment('')); const box = document.createElement('div'); box.style.marginTop = '1400px'; box.append(h); document.querySelector('main').append(box); })()`
      );
      await page.waitForFunction(`document.querySelector('#built').getAttribute('data-appear-state') === 'waiting'`);
      await page.evaluate(`document.querySelector('#built').scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await page.waitForFunction(`document.querySelector('#built').getAttribute('data-appear-state') === 'running'`);
      expect(await page.evaluate<boolean>(`document.querySelector('#built').hasAttribute('data-appear-words')`)).toBe(false);
      expect(await page.evaluate<number>(`document.querySelectorAll('#built [data-so-word]').length`)).toBe(0);
    } finally {
      await close();
    }
  });

  it('splits a served heading that takes its word reveal only after the page has started', async () => {
    // The last hero served with its Heading entrance off: its heading has no mark, only Svelte's closing comment.
    const at = html.lastIndexOf(' data-appear="words"');
    const { page, close } = await open({ extraCss: SLOW, body: html.slice(0, at) + html.slice(at + ' data-appear="words"'.length) });
    try {
      // As a placement's script turns Words on.
      await page.evaluate(`window.__late = document.querySelectorAll('.hero__heading')[2]`);
      expect(await page.evaluate<boolean>('window.__late.hasAttribute("data-appear")')).toBe(false);
      await page.evaluate(`window.__late.setAttribute('data-appear', 'words')`);
      await page.waitForFunction('window.__late.getAttribute("data-appear-state") === "waiting"');
      await page.evaluate(`window.__late.scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await page.waitForFunction('window.__late.getAttribute("data-appear-state") === "running"');
      expect(await page.evaluate<boolean>('window.__late.hasAttribute("data-appear-words")')).toBe(true);
      expect(await page.evaluate<string>('window.__late.textContent')).toBe(headings[2]);
    } finally {
      await close();
    }
  });

  it('shows the heading at once for a visitor who asks for reduced motion, and in print', async () => {
    const reduced = await open({ reducedMotion: 'reduce' });
    try {
      for (const [i, text] of headings.entries()) {
        await reduced.page.evaluate(`${nth(i)}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
        await reduced.page.waitForTimeout(100);
        expect(await read(reduced.page, i), HEROES[i]).toMatchObject({
          state: null,
          words: [],
          split: false,
          text,
          opacity: '1',
          animation: 'none'
        });
      }
    } finally {
      await reduced.close();
    }
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await enter(page, 0);
      expect((await read(page, 0)).split).toBe(true);
      await page.emulateMedia({ media: 'print' });
      // Printed at once: every word that is still split shows, or the heading is already whole again.
      const printed = await page.evaluate<Array<{ opacity: string; animation: string }>>(
        `[...${nth(0)}.querySelectorAll('[data-so-word]')].map((s) => { const cs = getComputedStyle(s); return { opacity: cs.opacity, animation: cs.animationName }; })`
      );
      expect(printed.every((w) => w.opacity === '1' && w.animation === 'none')).toBe(true);
      expect(await read(page, 0)).toMatchObject({ text: headings[0], opacity: '1' });
    } finally {
      await close();
    }
  });
});
