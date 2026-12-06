/**
 * A heading's word reveal (issue #3495) in real headless browsers: headings marked as the generator marks them
 * (appear-words.test.ts checks that markup), the generated entrance rules and the generated observer. Checks what a
 * visitor sees and what assistive technology reads: the heading as written without JavaScript, with reduced motion and
 * in print; otherwise its words coming in one after another, the heading keeping one accessible name throughout and
 * every word where it was written, a right-to-left heading's words in reading order, and a heading that cannot be split
 * without changing how it wraps or reads (links, one word, a word broken across lines, mixed directions) fading in whole.
 */
import { existsSync } from 'node:fs';
import { chromium, webkit, type Browser, type BrowserContextOptions, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MotionSpeed } from '@shared/types';
import { appearCss, appearJs } from '@generator/appear';

const ENGINES = (
  [
    ['chromium', chromium],
    ['webkit', webkit]
  ] as Array<[string, BrowserType]>
).filter(([, engine]) => existsSync(engine.executablePath()));

if (!ENGINES.length) describe.skip('word reveals in a browser (needs Chromium or WebKit)', () => it('runs in a browser', () => {}));

const TITLE = 'Homes built around the way you live';
const ARABIC = 'منازل مبنية حول طريقة عيشك';
const SPACER = '<div style="height: 1400px"></div>';
/** Each heading below the screen, far enough from the next that each enters alone. */
const BODY = [
  `<h2 id="title" data-appear="words">${TITLE}</h2>`,
  `<h2 id="rtl" dir="rtl" data-appear="words">${ARABIC}</h2>`,
  '<h2 id="linked" data-appear="words">Read <a href="#guide">the guide</a> first</h2>',
  '<h2 id="one" data-appear="words">Welcome</h2>',
  '<h2 id="hyphen" data-appear="words" style="width: 5em">Design long-running projects</h2>',
  '<h2 id="mixed" dir="rtl" data-appear="words">منازل Hello World اليوم</h2>',
  '<h2 id="dated" data-appear="words"><time datetime="2026-12-05">Fifth of December</time></h2>',
  '<div id="pair"><h3 data-appear="words" data-appear-stagger=".pair a">One two</h3><h3 data-appear="words" data-appear-stagger=".pair b">Three four</h3></div>',
  // Text the page shows only while something holds, as Svelte renders a block: marked with comments around it.
  '<h2 id="block" data-appear="words"><!--[-1-->Shown while it holds<!--]--></h2>',
  '<div id="cards"><div data-appear="lift" data-appear-stagger=".cards c1">First card</div><div data-appear="lift" data-appear-stagger=".cards c2"><h3 id="carded" data-appear="words">Card heading here</h3></div></div>',
  // A tall card whose heading, at its foot, comes into view only after the card has started showing.
  '<div id="tall"><div data-appear="lift" data-appear-stagger=".tall t1">Short card</div><div id="tall-card" data-appear="lift" data-appear-stagger=".tall t2"><div style="height: 1000px"></div><h3 id="footed" data-appear="words">Late heading here</h3></div></div>'
]
  .map((h) => SPACER + h)
  .join('\n');
const BASE_CSS = 'body { margin: 0; font: 16px/1.5 sans-serif; } h2, h3 { font: 600 32px/1.2 sans-serif; margin: 0; width: 640px; }';

/*
 * What runs in the page is written as source, as in appear-browser.test.ts: these tests compile without the DOM's types.
 */
const q = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;
type Read = {
  state: string | null;
  words: string[];
  split: boolean;
  text: string;
  opacity: string;
  animation: string;
  delays: string[];
  height: number;
};
const READ = (sel: string) =>
  `(() => { const el = ${q(sel)}; const cs = getComputedStyle(el); const spans = [...el.querySelectorAll('[data-so-word]')]; return { state: el.getAttribute('data-appear-state'), words: spans.map((s) => s.textContent), split: el.hasAttribute('data-appear-words'), text: el.textContent, opacity: cs.opacity, animation: cs.animationName, delays: spans.map((s) => getComputedStyle(s).animationDelay), height: el.getBoundingClientRect().height }; })()`;
const stateOf = (sel: string) => `${q(sel)}.getAttribute('data-appear-state')`;
const SLOW = '[data-so-word], [data-appear-state="running"] { animation-duration: 20s !important; }';
/** A computed animation delay ("0.07s", or "70ms") in milliseconds. */
const ms = (d: string) => Math.round(parseFloat(d) * (d.endsWith('ms') ? 1 : 1000));

describe.each(ENGINES)('word reveals in %s', { timeout: 20_000 }, (name, engine) => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await engine.launch({ headless: true, executablePath: engine.executablePath(), timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  async function open(
    options: BrowserContextOptions & { extraCss?: string; script?: boolean; speed?: MotionSpeed } = {}
  ): Promise<{ page: Page; close: () => Promise<void> }> {
    const { extraCss = '', script: run = true, speed, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...contextOptions });
    const page = await context.newPage();
    const script = run ? `<script type="module">${appearJs()}\nwindow.__stop = observeAppear();\nwindow.__ready = true;</script>` : '';
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${BASE_CSS}\n${appearCss(speed)}\n${extraCss}</style></head><body><main>${BODY}${SPACER}</main>${script}</body></html>`,
      { waitUntil: 'domcontentloaded' }
    );
    if (run) await page.waitForFunction('window.__ready === true');
    return { page, close: () => context.close() };
  }
  const read = (page: Page, sel: string) => page.evaluate<Read>(READ(sel));
  const enter = async (page: Page, sel: string) => {
    await page.evaluate(`${q(sel)}.scrollIntoView({ block: 'center' })`);
    await page.waitForFunction(`${stateOf(sel)} === 'running'`);
  };
  /** The headings named exactly so, as assistive technology finds them. */
  const named = (page: Page, text: string) => page.getByRole('heading', { name: text, exact: true }).count();

  it('shows the heading as written without JavaScript', async () => {
    const { page, close } = await open({ script: false, ...(name === 'webkit' ? {} : { javaScriptEnabled: false }) });
    try {
      expect(await read(page, '#title')).toMatchObject({ state: null, words: [], text: TITLE, opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('brings the words in one after another, keeping one heading with the same name and every word where it was', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      const waiting = await read(page, '#title');
      // Waiting below the screen, unseen and still whole.
      expect(waiting).toMatchObject({ state: 'waiting', words: [], text: TITLE, opacity: '0' });
      const before = await page.evaluate<Array<{ left: number; top: number }>>(`(() => {
        const el = ${q('#title')}; window.__text = el.firstChild;
        const r = document.createRange(); const out = [];
        for (const m of el.textContent.matchAll(/\\S+/g)) { r.setStart(el.firstChild, m.index); r.setEnd(el.firstChild, m.index + m[0].length); const b = r.getBoundingClientRect(); out.push({ left: b.left, top: b.top + window.scrollY }); }
        return out; })()`);
      await enter(page, '#title');
      const now = await read(page, '#title');
      expect(now).toMatchObject({
        state: 'running',
        split: true,
        words: TITLE.split(' '),
        text: TITLE,
        opacity: '1',
        animation: 'none',
        height: waiting.height
      });
      // One after another, the last no later than the cap.
      const delays = now.delays.map(ms);
      expect(delays[0]).toBe(0);
      expect(delays.every((d, i) => !i || d > delays[i - 1])).toBe(true);
      expect(delays.at(-1)).toBeLessThanOrEqual(350);
      // Each word sits where it was written (its animation adds only a rise, measured here without it).
      const after = await page.evaluate<Array<{ left: number; top: number }>>(
        `[...${q('#title')}.querySelectorAll('[data-so-word]')].map((s) => { s.style.animation = 'none'; const b = s.getBoundingClientRect(); s.style.animation = ''; return { left: b.left, top: b.top + window.scrollY }; })`
      );
      expect(after).toHaveLength(before.length);
      expect(after.every((a, i) => Math.abs(a.left - before[i].left) <= 1 && Math.abs(a.top - before[i].top) < 20)).toBe(true);
      // The first word is on its way up; the last waits out its delay, unseen.
      const looks = await page.evaluate<Array<{ opacity: number; transform: string }>>(
        `[...${q('#title')}.querySelectorAll('[data-so-word]')].map((s) => { const cs = getComputedStyle(s); return { opacity: parseFloat(cs.opacity), transform: cs.transform }; })`
      );
      expect(looks[0].transform).not.toBe('none');
      expect(looks.at(-1)!.opacity).toBeLessThan(0.1);
      // One heading, read once, as its words.
      expect(await named(page, TITLE)).toBe(1);
      expect(await page.getByRole('heading', { level: 2 }).count()).toBe(8);
    } finally {
      await close();
    }
  });

  it('puts the page’s own text back once the words are in', async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(`window.__text = ${q('#title')}.firstChild`);
      await enter(page, '#title');
      // Split, then whole again once its last word is in (well before the fallback timer, 2.35s in).
      expect((await read(page, '#title')).split).toBe(true);
      await page.waitForFunction(`${stateOf('#title')} === null`, undefined, { timeout: 2_000 });
      expect(await read(page, '#title')).toMatchObject({ words: [], split: false, text: TITLE, opacity: '1', animation: 'none' });
      expect(await page.evaluate<boolean>(`${q('#title')}.firstChild === window.__text && ${q('#title')}.childNodes.length === 1`)).toBe(
        true
      );
      expect(await named(page, TITLE)).toBe(1);
    } finally {
      await close();
    }
  });

  it('brings a right-to-left heading’s words in reading order, from the right', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await enter(page, '#rtl');
      const now = await read(page, '#rtl');
      expect(now).toMatchObject({ split: true, words: ARABIC.split(' '), text: ARABIC });
      const rights = await page.evaluate<number[]>(
        `[...${q('#rtl')}.querySelectorAll('[data-so-word]')].map((s) => { s.style.animation = 'none'; return s.getBoundingClientRect().right; })`
      );
      // The first word read is the first to come in, at once, and the rightmost.
      expect(rights.every((r, i) => !i || r < rights[i - 1])).toBe(true);
      expect(ms(now.delays[0])).toBe(0);
      expect(now.delays.map(ms).every((d, i, all) => !i || d > all[i - 1])).toBe(true);
      expect(await named(page, ARABIC)).toBe(1);
    } finally {
      await close();
    }
  });

  it('fades in whole a heading with a link, a single word, a word broken across lines, mixed directions, or text in a block', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      for (const sel of ['#linked', '#one', '#hyphen', '#mixed', '#block']) {
        await enter(page, sel);
        expect(await read(page, sel), sel).toMatchObject({ split: false, words: [], animation: 'so-appear-fade' });
      }
      expect(await named(page, 'Read the guide first')).toBe(1);
    } finally {
      await close();
    }
  });

  it('splits the words of a date a heading states inside its <time>', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await enter(page, '#dated');
      expect(await read(page, '#dated')).toMatchObject({ split: true, words: ['Fifth', 'of', 'December'] });
      expect(await page.evaluate<number>(`${q('#dated')}.querySelectorAll('time [data-so-word]').length`)).toBe(3);
      expect(await page.evaluate<string | null>(`${q('#dated time')}.getAttribute('datetime')`)).toBe('2026-12-05');
    } finally {
      await close();
    }
  });

  it('starts a staggered list item’s words with its place in the list', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await page.evaluate(`${q('#pair')}.scrollIntoView({ block: 'center' })`);
      await page.waitForFunction(`[...${q('#pair')}.children].every((h) => h.getAttribute('data-appear-state') === 'running')`);
      const [first, second] = [await read(page, '#pair h3:nth-child(1)'), await read(page, '#pair h3:nth-child(2)')];
      expect([first.split, second.split]).toEqual([true, true]);
      expect(first.delays.map(ms)).toEqual([0, 70]);
      expect(second.delays.map(ms)).toEqual([90, 160]);
    } finally {
      await close();
    }
  });

  it('starts a staggered list item’s words with its place in the list at the site’s speed (#3497)', async () => {
    // The stylesheet's step at each speed: a brisk site's second item starts 60ms in, a leisurely one's 120ms.
    for (const [speed, step] of [
      ['brisk', 60],
      ['leisurely', 120]
    ] as const) {
      const { page, close } = await open({ extraCss: SLOW, speed });
      try {
        await page.evaluate(`${q('#pair')}.scrollIntoView({ block: 'center' })`);
        await page.waitForFunction(`[...${q('#pair')}.children].every((h) => h.getAttribute('data-appear-state') === 'running')`);
        const second = await read(page, '#pair h3:nth-child(2)');
        expect(second.split, speed).toBe(true);
        expect(second.delays.map(ms), speed).toEqual([step, step + 70]);
      } finally {
        await close();
      }
    }
  });

  it('starts the words of a heading inside a staggered list item with that item', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await page.evaluate(`${q('#cards')}.scrollIntoView({ block: 'center' })`);
      await page.waitForFunction(`${stateOf('#carded')} === 'running'`);
      const carded = await read(page, '#carded');
      expect(carded.split).toBe(true);
      // Its card, second in the list, starts 90ms in; the words follow from there.
      const delays = carded.delays.map(ms);
      expect(delays[0]).toBeGreaterThanOrEqual(80);
      expect(delays[0]).toBeLessThanOrEqual(90);
      expect(delays.map((d) => d - delays[0])).toEqual([0, 70, 140]);
    } finally {
      await close();
    }
  });

  it('starts a heading’s words at once when the item it is in is already showing', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await page.evaluate(`${q('#tall')}.scrollIntoView({ block: 'start' })`);
      await page.waitForFunction(`${stateOf('#tall-card')} === 'running'`);
      expect(await page.evaluate<string | null>(stateOf('#footed'))).toBe('waiting');
      await page.waitForTimeout(200);
      await enter(page, '#footed');
      const footed = await read(page, '#footed');
      expect(footed.split).toBe(true);
      expect(footed.delays.map(ms)).toEqual([0, 70, 140]);
    } finally {
      await close();
    }
  });

  it('shows the page’s change to the text at once when it changes while the words come in', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await page.evaluate(`window.__text = ${q('#title')}.firstChild`);
      await enter(page, '#title');
      expect((await read(page, '#title')).split).toBe(true);
      // As a page's own update does: the text it holds changes in place.
      await page.evaluate(`window.__text.nodeValue = 'Rooms with a view'`);
      await page.waitForFunction(`${stateOf('#title')} === null`, undefined, { timeout: 2_000 });
      expect(await read(page, '#title')).toMatchObject({ words: [], split: false, text: 'Rooms with a view', opacity: '1' });
      expect(await named(page, 'Rooms with a view')).toBe(1);
    } finally {
      await close();
    }
  });

  it('splits nothing for a visitor who asks for reduced motion, and puts the text back in print', async () => {
    const reduced = await open({ reducedMotion: 'reduce' });
    try {
      await reduced.page.evaluate(`${q('#title')}.scrollIntoView({ block: 'center' })`);
      await reduced.page.waitForTimeout(100);
      expect(await read(reduced.page, '#title')).toMatchObject({ state: null, words: [], opacity: '1', animation: 'none' });
    } finally {
      await reduced.close();
    }
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await enter(page, '#title');
      await page.emulateMedia({ media: 'print' });
      // Printed at once, every word as written, however soon the heading is whole again.
      const printed = await page.evaluate<Array<{ opacity: string; animation: string; display: string }>>(
        `[...${q('#title')}.querySelectorAll('[data-so-word]')].map((s) => { const cs = getComputedStyle(s); return { opacity: cs.opacity, animation: cs.animationName, display: cs.display }; })`
      );
      expect(printed.every((w) => w.opacity === '1' && w.animation === 'none' && w.display === 'inline')).toBe(true);
      expect((await read(page, '#title')).opacity).toBe('1');
      await page.waitForFunction(`!${q('#title')}.querySelector('[data-so-word]')`, undefined, { timeout: 5_000 });
      expect(await read(page, '#title')).toMatchObject({ text: TITLE, opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('puts every heading’s own text back when stopped', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await page.evaluate(`window.__texts = [${q('#title')}.firstChild, ${q('#rtl')}.firstChild]`);
      await enter(page, '#title');
      await enter(page, '#rtl');
      expect(await page.evaluate<number>(`document.querySelectorAll('[data-appear-words]').length`)).toBe(2);
      await page.evaluate('window.__stop()');
      expect(await read(page, '#title')).toMatchObject({ state: null, words: [], split: false, text: TITLE });
      expect(await read(page, '#rtl')).toMatchObject({ state: null, words: [], split: false, text: ARABIC });
      expect(
        await page.evaluate<boolean>(`${q('#title')}.firstChild === window.__texts[0] && ${q('#rtl')}.firstChild === window.__texts[1]`)
      ).toBe(true);
      expect(await page.evaluate<number>(`document.querySelectorAll('[data-so-word], [data-appear-state]').length`)).toBe(0);
    } finally {
      await close();
    }
  });

  it('shows a heading whole when the window gets narrower or wider while its words come in, but not when only its height changes', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await enter(page, '#title');
      await page.setViewportSize({ width: 1280, height: 640 });
      await page.waitForTimeout(100);
      expect((await read(page, '#title')).split).toBe(true);
      await page.setViewportSize({ width: 1000, height: 640 });
      await page.waitForFunction(`${stateOf('#title')} === null`, undefined, { timeout: 2_000 });
      expect(await read(page, '#title')).toMatchObject({ words: [], split: false, text: TITLE });
    } finally {
      await close();
    }
  });
});
