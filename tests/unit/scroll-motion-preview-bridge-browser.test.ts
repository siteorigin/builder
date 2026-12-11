/**
 * Jumping to a scroll motion's start, midpoint and end (#5056, #5203): the real preview bridge, in a real browser frame on another
 * origin as the editor's preview is, with the site's own scroll motion CSS, scrolls the page in Preview to that point
 * of the selected container's rise, as the browser's view timeline places it (the site's scroll padding, a container
 * taller than the screen, and the author's own shift included), and says what the page's CSS shows there. Another jump,
 * selection, mode, revision or the visitor going elsewhere on the page lets go of one on its way: it moves nothing and
 * says nothing. Nothing of it is left on the page.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { scrollMotionCss } from '@generator/scroll-motion';
import { pageNodeClass } from '@shared/component-names';
// Imported, not read from disk, so a change to the bridge alone still selects this test on a pull request. The
// site's hot updates are played by the test: `window.applyRevision(n)` is a batch's revision arriving.
import { bridge as bridgeSource } from './bridge-script';

const bridge = bridgeSource.replaceAll('import.meta.hot', 'window.__hot');
const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const RISES = [
  // Above the fold: its start and its end are both above the page's top.
  { nodeId: 'top', motion: { preset: 'rise' as const, distance: 24, start: 0, end: 80 } },
  // A range of its own, under a shift of the author's.
  { nodeId: 'mid', motion: { preset: 'rise' as const, distance: 40, start: 20, end: 60 } },
  // Taller than the screen: its entry ends once it fills the screen, less the site's scroll padding.
  { nodeId: 'tall', motion: { preset: 'rise' as const, distance: 24, start: 0, end: 100 } },
  // The other presets (#5203): one that fades and one that slides, each over the whole of its entry.
  { nodeId: 'fade', motion: { preset: 'fade' as const, start: 0, end: 100 } },
  { nodeId: 'slide', motion: { preset: 'slide-left' as const, distance: 24, start: 0, end: 100 } }
];
const box = (id: string, style: string, inner = '') =>
  `<section id="${id}" class="${pageNodeClass(id)}" data-so-ctx="page:p" data-so-node="${id}" style="${style}">${inner}</section>`;
// 500px high, with 60px of scroll padding at its top: the view timeline's scrollport is 440px high.
const FRAME = `<!doctype html><html style="scroll-padding-top: 60px"><head><style>${scrollMotionCss(RISES, true)} body { margin: 0 } section { margin: 0 }</style></head><body>
<script>
  const handlers = {};
  window.__hot = { on: (name, fn) => (handlers[name] = fn), send: () => undefined };
  window.applyRevision = (revision) => handlers['siteorigin:revision']({ revision, batch: 'b' + revision });
  // The page's frames, held while the test changes something under a jump on its way, then let go.
  const raf = window.requestAnimationFrame.bind(window);
  let held = null;
  window.requestAnimationFrame = (fn) => (held ? (held.push(fn), 0) : raf(fn));
  window.holdFrames = () => (held = held || []);
  window.releaseFrames = () => {
    const fns = held || [];
    held = null;
    for (const fn of fns) raf(fn);
  };
</script>
<main>
  ${box('top', 'height: 100px')}
  <div style="height: 900px"></div>
  ${box('mid', 'height: 200px; translate: 10px 5px', '<button id="inside">Inside</button>')}
  <div style="height: 600px"></div>
  ${box('tall', 'height: 800px')}
  <div style="height: 1200px" id="after"></div>
  ${box('fade', 'height: 200px')}
  <div style="height: 600px"></div>
  ${box('slide', 'height: 200px')}
  <div style="height: 1200px"></div>
</main>
<script type="module" src="/bridge.js"></script>
</body></html>`;

let browser: Browser;
let page: Page;
let frame: Frame;

const desc = (node: string) => ({ ctx: 'page:p', node, items: '' });
// Page code goes in as text: this test project's types have no DOM.
const message = (type: string, payload: unknown) =>
  `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*');`;
const post = (type: string, payload: unknown) => page.evaluate(message(type, payload));
/** Several messages, sent one after another before the page has drawn again. */
const together = (...ms: Array<[string, unknown]>) => page.evaluate(ms.map(([t, p]) => message(t, p)).join('\n'));
const select = (node: string | null) => post('track', { selected: node ? desc(node) : null });
const ask = (id: string, node: string, point: string): [string, unknown] => ['scrollMotionPreview', { id, desc: desc(node), point }];
/** What the editor heard the page say about jumps. */
const answers = () =>
  page.evaluate(`window.seen.filter((m) => m.type === 'scrollMotionPreviewResult').map((m) => m.payload)`) as Promise<
    Array<{ id: string; point: string; status: string; progress?: number; rtl?: boolean }>
  >;
const answerTo = async (id: string) => {
  await expect.poll(async () => (await answers()).filter((a) => a.id === id).length, { timeout: 3000 }).toBe(1);
  return (await answers()).find((a) => a.id === id)!;
};
const scrollY = () => frame.evaluate<number>(`scrollY`);
/** How far below the author's place the container sits now, in pixels (the author's own 5px shift taken off). */
const below = (id: string, own = 0) =>
  frame
    .evaluate<number>(
      `(() => { const t = getComputedStyle(document.getElementById(${JSON.stringify(id)})).translate; const m = /^(-?[\\d.]+)px(?: (-?[\\d.]+)px)?$/.exec(t); return t === 'none' || !m ? 0 : Number(m[2] ?? 0); })()`
    )
    .then((y) => y - own);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const nextId = () => `j${++n}`;

describe.skipIf(!browserInstalled)('jumping to a point of the selected container’s rise in Preview (#5056)', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE && url.pathname === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><script>window.seen = []; addEventListener('message', (e) => window.seen.push(e.data));</script><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:500px"></iframe></body>`
        });
      return route.abort();
    });
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await post('mode', { mode: 'preview' });
    await select('mid');
    await frame.evaluate(
      `document.activeElement?.blur(); history.replaceState(null, '', '/frame'); window.scrollTo({ top: 0, behavior: 'instant' })`
    );
    await expect.poll(() => frame.evaluate(`document.documentElement.hasAttribute('data-so-editing')`)).toBe(false);
  });

  it('scrolls to the start, midpoint and end of a rise over part of its entry, under the author’s own shift', async () => {
    // Its top 1000px down a 500px screen: its entry starts 500px down the page and lasts its 200px height.
    for (const [point, at, risen] of [
      ['start', 540, 0],
      ['midpoint', 580, 0.5],
      ['end', 620, 1]
    ] as const) {
      const id = nextId();
      await together(ask(id, 'mid', point));
      const said = await answerTo(id);
      expect(said).toMatchObject({ id, point, status: 'reached' });
      expect(said.progress).toBeCloseTo(risen, 2);
      expect(Math.abs((await scrollY()) - at)).toBeLessThanOrEqual(1);
      // What the site's own CSS shows there: its 40px rise, that far gone, on top of the author's shift.
      expect(Math.abs((await below('mid', 5)) - 40 * (1 - risen))).toBeLessThan(1);
    }
    // Nothing of the jump is left on the page.
    expect(await frame.evaluate(`document.getElementById('mid').getAttributeNames().sort().join(' ')`)).toBe(
      'class data-so-ctx data-so-node id style'
    );
  });

  it('jumps through a fade and a slide as through a rise, and says how far through each the page is', async () => {
    for (const node of ['fade', 'slide']) {
      await select(node);
      for (const [point, progress] of [
        ['start', 0],
        ['midpoint', 0.5],
        ['end', 1]
      ] as const) {
        const id = nextId();
        await together(ask(id, node, point));
        const said = await answerTo(id);
        expect(said).toMatchObject({ id, point, status: 'reached', rtl: false });
        expect(said.progress).toBeCloseTo(progress, 2);
        // What the site's own CSS shows there: the fade that far in, the slide that far from 24px to the right.
        const shown = await frame.evaluate<{ opacity: number; x: number }>(
          `(() => { const cs = getComputedStyle(document.getElementById(${JSON.stringify(node)})); return { opacity: Number(cs.opacity), x: cs.translate === 'none' ? 0 : parseFloat(cs.translate) }; })()`
        );
        if (node === 'fade') expect(shown.opacity).toBeCloseTo(progress, 1);
        else expect(Math.abs(shown.x - 24 * (1 - progress))).toBeLessThan(1);
      }
    }
  });

  it('places a container taller than the screen as the view timeline does, with the site’s scroll padding', async () => {
    await select('tall');
    // Its top 1800px down: its entry starts at 1300 and ends once it fills the 440px the scroll padding leaves.
    for (const [point, at, risen] of [
      ['start', 1300, 0],
      ['midpoint', 1520, 0.5],
      ['end', 1740, 1]
    ] as const) {
      const id = nextId();
      await together(ask(id, 'tall', point));
      const said = await answerTo(id);
      expect(said).toMatchObject({ status: 'reached' });
      expect(said.progress).toBeCloseTo(risen, 2);
      expect(Math.abs((await scrollY()) - at)).toBeLessThanOrEqual(1);
    }
  });

  it('says when the page can’t scroll far enough, and shows it as near as the page gets', async () => {
    await select('top');
    await frame.evaluate(`window.scrollTo({ top: 300, behavior: 'instant' })`);
    const id = nextId();
    await together(ask(id, 'top', 'start'));
    expect(await answerTo(id)).toMatchObject({ status: 'clamped', progress: 1 });
    expect(await scrollY()).toBe(0);
  });

  it('says why it holds still while part of it has the keyboard’s focus, or the canvas asks for reduced motion', async () => {
    await frame.evaluate(`document.getElementById('inside').focus({ preventScroll: true })`);
    const id = nextId();
    await together(ask(id, 'mid', 'midpoint'));
    expect(await answerTo(id)).toMatchObject({ status: 'focus' });
    expect(await scrollY()).toBe(0);
    await frame.evaluate(`document.activeElement?.blur()`);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reduced = nextId();
    await together(ask(reduced, 'mid', 'midpoint'));
    expect(await answerTo(reduced)).toMatchObject({ status: 'reduced' });
    expect(await scrollY()).toBe(0);
  });

  it('moves nothing in Edit, nor for a container that isn’t the selection', async () => {
    const other = nextId();
    await together(ask(other, 'tall', 'end'));
    await post('mode', { mode: 'edit' });
    const editing = nextId();
    await together(ask(editing, 'mid', 'end'));
    await sleep(300);
    expect((await answers()).filter((a) => a.id === other || a.id === editing)).toEqual([]);
    expect(await scrollY()).toBe(0);
  });

  /**
   * Asks for a jump with the page's frames held, so it is still on its way while `meanwhile` changes something, then lets
   * the frames go.
   */
  const underway = async (id: string, node: string, point: string, meanwhile: () => Promise<unknown>) => {
    await frame.evaluate(`window.holdFrames()`);
    try {
      await together(ask(id, node, point));
      // The ask has reached the page: it is waiting on a frame.
      await sleep(50);
      await meanwhile();
    } finally {
      await frame.evaluate(`window.releaseFrames()`);
    }
  };

  it('lets go of a jump on its way when another jump, selection, mode, revision or visitor’s jump comes first', async () => {
    const changes: Array<() => Promise<unknown>> = [
      () => select('tall'),
      // Away and straight back: the page is about the same element and mode again, but this jump was asked before.
      async () => {
        await select('tall');
        await select('mid');
      },
      () => post('mode', { mode: 'edit' }),
      async () => {
        await post('mode', { mode: 'edit' });
        await post('mode', { mode: 'preview' });
      },
      // A scroll the editor asks for has the last word.
      () => post('scrollTo', { desc: desc('tall') }),
      // The visitor reaching for the page.
      () => frame.evaluate(`window.dispatchEvent(new WheelEvent('wheel', { deltaY: 10 }))`),
      () => post('revision', { revision: 1 }),
      // A revision the site's own update brings.
      () => frame.evaluate(`window.applyRevision(2)`)
    ];
    for (const change of changes) {
      await post('mode', { mode: 'preview' });
      await select('mid');
      const id = nextId();
      await underway(id, 'mid', 'end', change);
      await sleep(300);
      expect((await answers()).filter((a) => a.id === id)).toEqual([]);
      expect(Math.abs((await scrollY()) - 620)).toBeGreaterThan(1);
      await frame.evaluate(`window.scrollTo({ top: 0, behavior: 'instant' })`);
    }

    // The visitor following a link to a part of the page: where it took them stays.
    await post('mode', { mode: 'preview' });
    await select('mid');
    const visited = nextId();
    await underway(visited, 'mid', 'end', () => frame.evaluate(`location.hash = '#after'`));
    await sleep(300);
    expect((await answers()).filter((a) => a.id === visited)).toEqual([]);
    expect(Math.abs((await scrollY()) - 620)).toBeGreaterThan(1);

    // A site rewriting its #fragment in place as the page scrolls is no move: the jump still answers.
    await frame.evaluate(`history.replaceState(null, '', '/frame'); window.scrollTo({ top: 0, behavior: 'instant' })`);
    const rewritten = nextId();
    await underway(rewritten, 'mid', 'end', () => frame.evaluate(`history.replaceState(null, '', '#mid')`));
    expect(await answerTo(rewritten)).toMatchObject({ status: 'reached' });

    // A newer jump: only it moves the page, and only it is answered.
    await frame.evaluate(`history.replaceState(null, '', '/frame'); window.scrollTo({ top: 0, behavior: 'instant' })`);
    const first = nextId();
    const second = nextId();
    await underway(first, 'mid', 'end', () => together(ask(second, 'mid', 'start')));
    expect(await answerTo(second)).toMatchObject({ status: 'reached' });
    expect((await answers()).filter((a) => a.id === first)).toEqual([]);
    expect(Math.abs((await scrollY()) - 540)).toBeLessThanOrEqual(1);
  });

  it('says when the page doesn’t stay where it was put, and jumps only through a page that scrolls down', async () => {
    // A page whose scroll snaps to the container's top: the jump to its start lands there instead.
    await frame.evaluate(
      `document.documentElement.style.scrollSnapType = 'y mandatory'; document.getElementById('mid').style.scrollSnapAlign = 'start'`
    );
    try {
      const id = nextId();
      await together(ask(id, 'mid', 'start'));
      expect(await answerTo(id)).toMatchObject({ status: 'moved', progress: 1 });
    } finally {
      await frame.evaluate(
        `document.documentElement.style.scrollSnapType = ''; document.getElementById('mid').style.scrollSnapAlign = ''; window.scrollTo({ top: 0, behavior: 'instant' })`
      );
    }
    await frame.evaluate(`document.documentElement.style.writingMode = 'vertical-rl'`);
    try {
      const id = nextId();
      await together(ask(id, 'mid', 'start'));
      expect(await answerTo(id)).toMatchObject({ status: 'unavailable' });
    } finally {
      await frame.evaluate(`document.documentElement.style.writingMode = ''; window.scrollTo({ top: 0, left: 0, behavior: 'instant' })`);
    }
  });
});
