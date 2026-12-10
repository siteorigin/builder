/**
 * A sequenced entrance in real headless browsers (#3509): a hero of the project's own whose heading comes in first,
 * its text one step later and its buttons two steps later, coming down from above, prerendered as an exported site
 * renders it, with its generated stylesheets and observer. Checks the order and the way each part travels, that a
 * delay adds to a staggered item's step up to the cap, and that nothing waits without JavaScript, in print, for a
 * visitor who asks for reduced motion, or once keyboard focus moves inside.
 */
import { existsSync } from 'node:fs';
import { chromium, webkit, type Browser, type BrowserContextOptions, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { makeInstance } from '@engine/install';
import { projectDesign, withoutThemeMotion } from './fixtures/packs';
import { SEQUENCE } from './fixtures/sequence-design';
import { STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { appearJs } from '@generator/appear';
import { renderRoute } from './fixtures/render-route';
import { routeCss } from './fixtures/route-css';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const ENGINES = (
  [
    ['chromium', chromium],
    ['webkit', webkit]
  ] as Array<[string, BrowserType]>
).filter(([, engine]) => existsSync(engine.executablePath()));

/** Home holding only the sequenced hero, its heading's words, then its text, then its buttons from above. */
function site(): ProjectState {
  const s = createStarterState('business', 'Sequence Studio', false);
  const home = s.pages[s.site.homePageId];
  const def = projectDesign(s, SEQUENCE);
  const placed = makeInstance(def, {});
  home.nodes = { [placed.id]: placed };
  home.rootIds = [placed.id];
  const d: OwnerRef = { kind: 'component', id: def.id };
  const set = (nodeId: string, field: 'appear' | 'appearFrom' | 'appearDelay', value: unknown): EditOperation => ({
    type: 'node.setContent',
    owner: d,
    nodeId,
    field,
    value
  });
  return applyOperations(s, [
    set('heading', 'appear', 'words'),
    set('copy', 'appear', 'fade'),
    set('copy', 'appearDelay', 1),
    set('actions', 'appear', 'lift'),
    set('actions', 'appearFrom', 'above'),
    set('actions', 'appearDelay', 2)
  ]).state;
}

let body = '';
let css = '';

beforeAll(async () => {
  const s = site();
  const files = generateProject(s);
  css = [...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), routeCss(files)].join('\n');
  body = await renderRoute(files, pageFile(s.pages[s.site.homePageId]));
}, 60_000);

it('renders each part’s wait and direction beside its entrance', () => {
  expect(body).toMatch(/<h1 [^>]*data-appear="words"/);
  expect(body).toMatch(/data-appear="fade" data-appear-delay="1"/);
  expect(body).toMatch(/data-appear="lift" data-appear-from="above" data-appear-delay="2"/);
});

if (!ENGINES.length) describe.skip('sequenced entrances in a browser (needs Chromium or WebKit)', () => it('runs in a browser', () => {}));

type Read = { state: string | null; step: string | null; opacity: string; animation: string; delay: string; transform: string };
const q = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;
const READ = (sel: string) =>
  `(() => { const el = ${q(sel)}; const cs = getComputedStyle(el); return { state: el.getAttribute('data-appear-state'), step: el.getAttribute('data-appear-step'), opacity: cs.opacity, animation: cs.animationName, delay: cs.animationDelay, transform: cs.transform }; })()`;
const HEADING = '[data-appear="words"]';
const COPY = '[data-appear="fade"]';
const ACTIONS = '[data-appear="lift"]';
const ALL = [HEADING, COPY, ACTIONS];
/** Below a screen's height of empty page, so it all waits, then comes into view together. */
const SPACER = '<div style="height: 1600px"></div>';

describe.each(ENGINES)('sequenced entrances in %s', { timeout: 20_000 }, (name, engine) => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await engine.launch({ headless: true, executablePath: engine.executablePath(), timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  async function open(
    options: BrowserContextOptions & { before?: string; extraCss?: string; script?: boolean; html?: string; styles?: string } = {}
  ): Promise<{ page: Page; close: () => Promise<void> }> {
    const { before = '', extraCss = '', script: run = true, html = `${SPACER}${body}`, styles = css, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...contextOptions });
    const page = await context.newPage();
    const script = run
      ? `<script type="module">${before}\n${appearJs()}\nwindow.__stop = observeAppear();\nwindow.__ready = true;</script>`
      : '';
    await page.setContent(
      `<!doctype html><html><head><meta charset="utf-8"><style>${styles}\n${extraCss}</style></head><body><main id="main">${html}</main>${script}</body></html>`,
      { waitUntil: 'domcontentloaded' }
    );
    if (run) await page.waitForFunction('window.__ready === true');
    return { page, close: () => context.close() };
  }
  const read = (page: Page, sel: string) => page.evaluate<Read>(READ(sel));
  const scrollIn = (page: Page) => page.evaluate(`window.scrollTo({ top: 1600, behavior: 'instant' })`);
  const allRunning = `${JSON.stringify(ALL)}.every((sel) => ${'document.querySelector(sel)'}.getAttribute('data-appear-state') === 'running')`;

  it('brings the heading in first, then the text a step later, then the buttons down from above two steps later', async () => {
    // Slowed down, so every part is caught while it comes in.
    const { page, close } = await open({
      extraCss: '[data-appear-state="running"], [data-appear-state="running"] [data-so-word] { animation-duration: 20s !important; }'
    });
    try {
      for (const sel of ALL) expect((await read(page, sel)).state).toBe('waiting');
      await scrollIn(page);
      await page.waitForFunction(allRunning);
      const [heading, copy, actions] = await Promise.all(ALL.map((sel) => read(page, sel)));
      expect([heading.step, copy.step, actions.step]).toEqual([null, '1', '2']);
      expect(copy).toMatchObject({ animation: 'so-appear-fade', delay: '0.09s' });
      expect(actions.animation).toBe('so-appear-fade, so-appear-drop');
      // One delay for both animations (Chromium lists it once).
      expect(actions.delay).toMatch(/^0\.18s(, 0\.18s)?$/);
      // Waiting out its delay, the buttons sit unseen above where they land: they come down.
      expect(parseFloat(actions.opacity)).toBeLessThan(0.1);
      expect(Number(/^matrix\(([^)]+)\)$/.exec(actions.transform)![1].split(',')[5])).toBeLessThan(-10);
      // Past both delays, both are still on their way in, none cut short.
      await page.waitForTimeout(400);
      const later = await Promise.all([COPY, ACTIONS].map((sel) => read(page, sel)));
      expect(later.map((r) => r.state)).toEqual(['running', 'running']);
      expect(later.every((r) => parseFloat(r.opacity) > 0 && parseFloat(r.opacity) < 1)).toBe(true);
    } finally {
      await close();
    }
  });

  it('plays once, leaving nothing behind', async () => {
    const { page, close } = await open();
    try {
      await scrollIn(page);
      await page.waitForFunction(
        `${q(ACTIONS)}.getAttribute('data-appear-state') === null && ${q(ACTIONS)}.getAttribute('data-appear-step') === null`,
        undefined,
        { timeout: 5_000 }
      );
      expect(await read(page, ACTIONS)).toMatchObject({ opacity: '1', animation: 'none', transform: 'none' });
      // Scrolled away and back, it stays.
      await page.evaluate('window.scrollTo({ top: 0, behavior: "instant" })');
      await scrollIn(page);
      await page.waitForTimeout(100);
      expect((await read(page, ACTIONS)).state).toBe(null);
    } finally {
      await close();
    }
  });

  it('adds a wait to a staggered item’s step, the total capped', async () => {
    // The observer is driven by hand, so which items enter together is certain.
    const rows = [0, 1, 2, 3, 4, 5]
      .map((n) => `<div id="r${n}" data-appear="fade" data-appear-delay="3" data-appear-stagger="s.rows ${n}">${n}</div>`)
      .join('');
    const html = `${SPACER}${rows}<div id="alone" data-appear="fade" data-appear-delay="2">alone</div><div id="odd" data-appear="fade" data-appear-delay="nine">odd</div>`;
    const fake = `window.__io = []; window.IntersectionObserver = class { constructor(cb) { this.cb = cb; window.__io.push(this); } observe() {} unobserve() {} disconnect() {} };`;
    const { page, close } = await open({ html, styles: '', before: fake });
    try {
      const ids = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'alone', 'odd'];
      await page.evaluate(
        `window.__io[0].cb(${JSON.stringify(ids)}.map((id) => ({ isIntersecting: true, target: document.getElementById(id) })))`
      );
      const steps = await page.evaluate<Array<string | null>>(
        `${JSON.stringify(ids)}.map((id) => document.getElementById(id).getAttribute('data-appear-step'))`
      );
      expect(steps).toEqual(['3', '4', '5', '6', '6', '6', '2', null]);
    } finally {
      await close();
    }
  });

  it('waits for nothing without JavaScript, in print, or for a visitor who asks for reduced motion', async () => {
    // WebKit cannot open a page with JavaScript turned off here; leaving the observer out is the same page to it.
    const plain = await open({ script: false, ...(name === 'webkit' ? {} : { javaScriptEnabled: false }) });
    try {
      for (const sel of ALL) expect(await read(plain.page, sel)).toMatchObject({ state: null, opacity: '1', animation: 'none' });
    } finally {
      await plain.close();
    }
    const reduced = await open({ reducedMotion: 'reduce' });
    try {
      for (const sel of ALL) expect(await read(reduced.page, sel)).toMatchObject({ state: null, opacity: '1', animation: 'none' });
    } finally {
      await reduced.close();
    }
    const { page, close } = await open({ extraCss: '[data-appear-state="running"] { animation-duration: 20s !important; }' });
    try {
      await scrollIn(page);
      await page.waitForFunction(allRunning);
      await page.emulateMedia({ media: 'print' });
      for (const sel of ALL) expect(await read(page, sel)).toMatchObject({ opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('shows the buttons at once when keyboard focus moves inside them while they wait', async () => {
    const { page, close } = await open({ extraCss: '[data-appear-state="running"] { animation-duration: 20s !important; }' });
    try {
      await scrollIn(page);
      await page.waitForFunction(allRunning);
      // Something focusable inside, as a linked button is.
      await page.evaluate(
        `(() => { const b = document.createElement('button'); b.id = 'inside'; b.textContent = 'Go'; ${q(ACTIONS)}.append(b); })()`
      );
      await page.focus('#inside');
      await page.waitForFunction(`${q(ACTIONS)}.getAttribute('data-appear-state') === null`);
      expect(await read(page, ACTIONS)).toMatchObject({ opacity: '1', animation: 'none', transform: 'none' });
    } finally {
      await close();
    }
  });
});
