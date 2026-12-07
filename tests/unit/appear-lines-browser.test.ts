/**
 * A heading's line reveal (issue #3505) in real headless browsers: headings marked as the generator marks them
 * (appear-words.test.ts checks that markup), the generated entrance rules and the generated observer, on a page served
 * with a real web font whose arrival the tests control. Checks that lines are found only once the font is in, from
 * the heading as drawn and without rewrapping it (a long heading on four lines, a right-to-left one, one line), each
 * rising out of its own line in turn while the heading keeps one accessible name and every word where it was written;
 * that the window's width before the entrance regroups the lines, a width change during it shows the heading whole
 * and one after it changes nothing; and that a heading whose lines cannot be set apart without moving a word brings its
 * words in instead, or fades in whole.
 */
import { existsSync, readFileSync } from 'node:fs';
import { chromium, webkit, type Browser, type BrowserContextOptions, type BrowserType, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appearCss, appearJs } from '@generator/appear';

const ENGINES = (
  [
    ['chromium', chromium],
    ['webkit', webkit]
  ] as Array<[string, BrowserType]>
).filter(([, engine]) => existsSync(engine.executablePath()));

if (!ENGINES.length) describe.skip('line reveals in a browser (needs Chromium or WebKit)', () => it('runs in a browser', () => {}));

const FONT = readFileSync(
  new URL('../../node_modules/@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2', import.meta.url)
);
const SITE = 'https://site.test/';

const LONG =
  'Homes built around the way you live, with light in every room, space for the things that matter most to your family, and a garden to grow into together';
const SIZED = 'Rooms with light from morning until evening, a kitchen at the heart of it and quiet corners for reading late into the night';
const ARABIC = 'منازل مبنية حول طريقة عيشك مع ضوء في كل غرفة';
const WIDE = 'A calm studio for homes and the people who live in them';
const JUSTIFIED = 'Homes built around the way you live, with light in every room and a garden';
const HEBREW = 'Homes built around שלום and the way you live';
const SPACER = '<div style="height: 1400px"></div>';
/** Each heading below the screen, far enough from the next that each enters alone. */
const BODY = [
  `<h2 id="long" data-appear="lines">${LONG}</h2>`,
  `<h2 id="rtl" dir="rtl" data-appear="lines" style="width: 320px">${ARABIC}</h2>`,
  '<h2 id="short" data-appear="lines">Welcome home</h2>',
  `<h2 id="wide" data-appear="lines" style="width: auto">${WIDE}</h2>`,
  `<h2 id="justified" data-appear="lines" style="text-align: justify">${JUSTIFIED}</h2>`,
  '<h2 id="linked" data-appear="lines">Read <a href="#guide">the guide</a> first</h2>',
  `<h2 id="hebrew" data-appear="lines">${HEBREW}</h2>`,
  // Lines set far tighter than the font: each row's words reach well into the next.
  `<h2 id="tight" data-appear="lines" style="line-height: 12px">${JUSTIFIED}</h2>`,
  `<h2 id="sized" data-appear="lines">${SIZED}</h2>`
]
  .map((h) => SPACER + h)
  .join('\n');
/** The headings set in the served font, falling back to a much wider one while it loads, so the lines differ. */
const BASE_CSS = `@font-face { font-family: 'Jakarta'; src: url(/jakarta.woff2) format('woff2'); font-weight: 200 800; font-display: swap; }
body { margin: 0; font: 16px/1.5 sans-serif; }
h2 { font: 600 32px/1.2 'Jakarta', monospace; margin: 0; width: 640px; }`;

/*
 * What runs in the page is written as source, as in appear-words-browser.test.ts: these tests compile without the
 * DOM's types.
 */
const q = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;
type Read = {
  state: string | null;
  lines: string[];
  words: number;
  split: boolean;
  text: string;
  opacity: string;
  animation: string;
  delays: string[];
  height: number;
};
const READ = (sel: string) =>
  `(() => { const el = ${q(sel)}; const cs = getComputedStyle(el); const masks = [...el.querySelectorAll('[data-so-line]')]; return { state: el.getAttribute('data-appear-state'), lines: masks.map((m) => m.textContent.trim()), words: el.querySelectorAll('[data-so-word]').length, split: el.hasAttribute('data-appear-lines'), text: el.textContent, opacity: cs.opacity, animation: cs.animationName, delays: masks.map((m) => getComputedStyle(m.firstChild).animationDelay), height: el.getBoundingClientRect().height }; })()`;
/** The rows a whole heading's words sit on, as drawn now, each as its words: words in one font on one row share a top. */
const ROWS = (sel: string) =>
  `(() => { const t = ${q(sel)}.firstChild; const r = document.createRange(); const rows = []; let row = null;
    for (const m of t.nodeValue.matchAll(/\\S+/g)) { r.setStart(t, m.index); r.setEnd(t, m.index + m[0].length); const b = r.getBoundingClientRect();
      if (row && Math.abs(b.top - row.top) < 0.5) row.words.push(m[0]); else { row = { words: [m[0]], top: b.top }; rows.push(row); } }
    return rows.map((x) => x.words.join(' ')); })()`;
/** The rows a copy of a heading's text would sit on in the given font, beside it and unseen. */
const ROWS_IN = (sel: string, family: string) =>
  `(() => { const el = ${q(sel)}; const c = document.createElement('h2'); c.id = 'probe'; c.textContent = el.textContent; c.style.cssText = ${JSON.stringify(`position: absolute; top: 0; left: 0; visibility: hidden; font-family: ${family}`)};
    document.body.append(c); const out = ${ROWS('#probe')}; c.remove(); return out; })()`;
/**
 * Each word's place on the page: in the whole heading, or once split, inside its line less the line's rise so far
 * (read from its transform, so the animation is left running).
 */
const PLACES = (sel: string) =>
  `(() => { const el = ${q(sel)}; const r = document.createRange(); const out = [];
    const rise = (s) => { const t = getComputedStyle(s).transform; return t === 'none' ? 0 : new DOMMatrix(t).m42; };
    const texts = el.querySelector('[data-so-line]') ? [...el.querySelectorAll('[data-so-line] > span')].map((s) => [s.firstChild, rise(s)]) : [[el.firstChild, 0]];
    for (const [t, dy] of texts) for (const m of t.nodeValue.matchAll(/\\S+/g)) { r.setStart(t, m.index); r.setEnd(t, m.index + m[0].length); const b = r.getBoundingClientRect(); out.push({ left: b.left, top: b.top - dy + scrollY }); }
    return out; })()`;
const stateOf = (sel: string) => `${q(sel)}.getAttribute('data-appear-state')`;
const SLOW = '[data-so-line] > span, [data-so-word], [data-appear-state="running"] { animation-duration: 20s !important; }';
/** A computed animation delay ("0.11s", or "110ms") in milliseconds. */
const ms = (d: string) => Math.round(parseFloat(d) * (d.endsWith('ms') ? 1 : 1000));
const normal = (s: string) => s.replace(/\s+/g, ' ').trim();

describe.each(ENGINES)('line reveals in %s', { timeout: 20_000 }, (name, engine) => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await engine.launch({ headless: true, executablePath: engine.executablePath(), timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  /**
   * The page, served with its font: at once, or (`hold`) only when the test releases it. The page has the observer
   * running unless `script` is false.
   */
  async function open(
    options: BrowserContextOptions & { extraCss?: string; script?: boolean; hold?: boolean } = {}
  ): Promise<{ page: Page; release: (settle?: boolean) => Promise<void>; close: () => Promise<void> }> {
    const { extraCss = '', script: run = true, hold = false, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...contextOptions });
    const page = await context.newPage();
    const script = run ? `<script type="module">${appearJs()}\nwindow.__stop = observeAppear();\nwindow.__ready = true;</script>` : '';
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${BASE_CSS}\n${appearCss()}\n${extraCss}</style></head><body><main>${BODY}${SPACER}</main>${script}</body></html>`;
    let held: Route | null = null;
    let released = !hold;
    const serve = (route: Route) => route.fulfill({ status: 200, contentType: 'font/woff2', body: FONT });
    await page.route(`${SITE}**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/jakarta.woff2') return released ? serve(route) : void (held = route);
      // A font that never comes.
      if (url.pathname === '/never.woff2') return;
      return route.fulfill({ status: 200, contentType: 'text/html', body: html });
    });
    await page.goto(SITE, { waitUntil: 'domcontentloaded' });
    if (run) await page.waitForFunction('window.__ready === true');
    // Asked from here: with JavaScript off the page runs no animation frames or timers, which waitForFunction polls
    // with, so a font not ready at its first look would never be asked about again.
    if (!hold)
      await expect
        .poll(() => page.evaluate(`document.fonts.check("600 32px Jakarta") && document.fonts.status === 'loaded'`), { timeout: 15_000 })
        .toBe(true);
    else await page.waitForFunction(`document.fonts.status === 'loading'`);
    const release = async (settle = true) => {
      released = true;
      if (held) await serve(held);
      held = null;
      if (settle) await page.waitForFunction(`document.fonts.status === 'loaded'`);
    };
    return { page, release, close: () => context.close() };
  }
  const read = (page: Page, sel: string) => page.evaluate<Read>(READ(sel));
  const rows = (page: Page, sel: string) => page.evaluate<string[]>(ROWS(sel));
  const places = (page: Page, sel: string) => page.evaluate<Array<{ left: number; top: number }>>(PLACES(sel));
  const scrollTo = (page: Page, sel: string) => page.evaluate(`${q(sel)}.scrollIntoView({ block: 'center' })`);
  const enter = async (page: Page, sel: string) => {
    await scrollTo(page, sel);
    await page.waitForFunction(`${stateOf(sel)} === 'running'`);
  };
  /** The headings named exactly so, as assistive technology finds them. */
  const named = (page: Page, text: string) => page.getByRole('heading', { name: text, exact: true }).count();

  it('shows the heading as written without JavaScript', async () => {
    const { page, close } = await open({ script: false, ...(name === 'webkit' ? {} : { javaScriptEnabled: false }) });
    try {
      expect(await read(page, '#long')).toMatchObject({ state: null, lines: [], text: LONG, opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('brings a long heading’s four lines up one after another, each out of its own line, keeping one heading and every word where it was', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      const waiting = await read(page, '#long');
      expect(waiting).toMatchObject({ state: 'waiting', lines: [], text: LONG, opacity: '0' });
      const drawn = await rows(page, '#long');
      expect(drawn).toHaveLength(4);
      const before = await places(page, '#long');
      await enter(page, '#long');
      const now = await read(page, '#long');
      // The lines as the heading was drawn, the heading the same size, read as one heading with its words.
      expect(now).toMatchObject({
        state: 'running',
        split: true,
        lines: drawn,
        words: 0,
        text: LONG,
        opacity: '1',
        animation: 'none',
        height: waiting.height
      });
      expect(await named(page, LONG)).toBe(1);
      expect(await page.getByRole('heading', { level: 2 }).count()).toBe(9);
      // Every word sits where it was written (its line's rise is held still to measure it).
      const after = await places(page, '#long');
      expect(after).toHaveLength(before.length);
      expect(after.every((a, i) => Math.abs(a.left - before[i].left) <= 0.5 && Math.abs(a.top - before[i].top) <= 0.5)).toBe(true);
      // One after another, the last no later than the cap.
      const delays = now.delays.map(ms);
      expect(delays[0]).toBe(0);
      expect(delays.every((d, i) => !i || d > delays[i - 1])).toBe(true);
      expect(delays.at(-1)).toBeLessThanOrEqual(350);
      // Each line is clipped by its own line: the first is on its way up, the last waits wholly below its line.
      const looks = await page.evaluate<Array<{ clip: string; transform: string; top: number; lineBottom: number }>>(
        `[...${q('#long')}.querySelectorAll('[data-so-line]')].map((m) => { const s = m.firstChild; return { clip: getComputedStyle(m).clipPath, transform: getComputedStyle(s).transform, top: s.getBoundingClientRect().top, lineBottom: m.getBoundingClientRect().bottom }; })`
      );
      expect(looks.every((l) => l.clip.startsWith('inset('))).toBe(true);
      expect(looks[0].transform).not.toBe('none');
      expect(looks.at(-1)!.top).toBeGreaterThanOrEqual(looks.at(-1)!.lineBottom);
      // Nothing of the waiting line can be found below its own line: its mask clips it away (and without the mask, it
      // would be there).
      const hit = (unclipped: boolean) =>
        page.evaluate<boolean>(
          `(() => { const m = [...${q('#long')}.querySelectorAll('[data-so-line]')].at(-1); const s = m.firstChild; m.style.clipPath = ${unclipped ? "'none'" : "''"}; const b = s.getBoundingClientRect(); const at = document.elementFromPoint(b.left + 24, (b.top + b.bottom) / 2); m.style.clipPath = ''; return !!at && s.contains(at); })()`
        );
      expect(await hit(false)).toBe(false);
      expect(await hit(true)).toBe(true);
    } finally {
      await close();
    }
  });

  it('puts the page’s own text back once the last line is up', async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(`window.__text = ${q('#long')}.firstChild`);
      await enter(page, '#long');
      expect((await read(page, '#long')).split).toBe(true);
      await page.waitForFunction(`${stateOf('#long')} === null`, undefined, { timeout: 3_000 });
      expect(await read(page, '#long')).toMatchObject({ lines: [], split: false, text: LONG, opacity: '1', animation: 'none' });
      expect(await page.evaluate<boolean>(`${q('#long')}.firstChild === window.__text && ${q('#long')}.childNodes.length === 1`)).toBe(
        true
      );
      expect(await named(page, LONG)).toBe(1);
    } finally {
      await close();
    }
  });

  it('finds the lines only once the heading’s font is in, as that font draws them', async () => {
    const { page, release, close } = await open({ extraCss: SLOW, hold: true });
    try {
      // In view while its font is still coming: it waits, unseen and whole.
      await scrollTo(page, '#long');
      await page.waitForTimeout(300);
      expect(await read(page, '#long')).toMatchObject({ state: 'waiting', split: false, lines: [], text: LONG, opacity: '0' });
      await release();
      await page.waitForFunction(`${stateOf('#long')} === 'running'`);
      // The lines the font draws, not those the fallback drew while it loaded.
      const inFont = await page.evaluate<string[]>(ROWS_IN('#long', "'Jakarta', monospace"));
      const inFallback = await page.evaluate<string[]>(ROWS_IN('#long', 'monospace'));
      expect(inFont).not.toEqual(inFallback);
      expect(await read(page, '#long')).toMatchObject({ split: true, lines: inFont });
      expect(ms((await read(page, '#long')).delays[0])).toBe(0);
    } finally {
      await close();
    }
  });

  it('shows the heading whole when its font never comes', async () => {
    const { page, close } = await open({ hold: true });
    try {
      await scrollTo(page, '#long');
      await page.waitForTimeout(300);
      expect(await read(page, '#long')).toMatchObject({ state: 'waiting', opacity: '0' });
      // Past the wait (2.5s), it simply shows.
      await page.waitForFunction(`${stateOf('#long')} === null`, undefined, { timeout: 4_000 });
      expect(await read(page, '#long')).toMatchObject({ split: false, lines: [], text: LONG, opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('shows a heading whole when its first wait runs out, even if another round of fonts begins as the first ends', async () => {
    const { page, release, close } = await open({ hold: true });
    try {
      await scrollTo(page, '#long');
      const t0 = Date.now();
      await page.waitForTimeout(300);
      expect(await read(page, '#long')).toMatchObject({ state: 'waiting', opacity: '0' });
      // Once its font is in, the next frame (before the heading is looked at again) sends for a font that never comes.
      await page.evaluate(
        `void document.fonts.ready.then(() => requestAnimationFrame(() => { const face = new FontFace('Never', 'url(/never.woff2)'); document.fonts.add(face); face.load().catch(() => {}); }))`
      );
      await page.waitForTimeout(1_600 - (Date.now() - t0));
      await release(false);
      await page.waitForTimeout(2_150 - (Date.now() - t0));
      // Held again for the new round...
      expect(await page.evaluate<string>('document.fonts.status')).toBe('loading');
      expect(await read(page, '#long')).toMatchObject({ state: 'waiting', split: false });
      // ...but only until its first wait (2.5s) is up, not 2.5s from the new round.
      await page.waitForFunction(`${stateOf('#long')} === null`, undefined, { timeout: 3_200 - (Date.now() - t0) });
      expect(await read(page, '#long')).toMatchObject({ split: false, lines: [], text: LONG, opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('starts a heading whose font came while it was off screen the next time it scrolls into view', async () => {
    const { page, release, close } = await open({ extraCss: SLOW, hold: true });
    try {
      await scrollTo(page, '#long');
      await page.waitForTimeout(300);
      expect(await read(page, '#long')).toMatchObject({ state: 'waiting', split: false });
      await page.evaluate('scrollTo(0, 0)');
      await page.waitForTimeout(100);
      await release();
      await page.waitForTimeout(300);
      // Not spent unseen: still waiting, whole.
      expect(await read(page, '#long')).toMatchObject({ state: 'waiting', split: false, lines: [], text: LONG });
      await enter(page, '#long');
      expect(await read(page, '#long')).toMatchObject({
        split: true,
        lines: await page.evaluate<string[]>(ROWS_IN('#long', "'Jakarta', monospace"))
      });
    } finally {
      await close();
    }
  });

  it('starts a heading that waited for its font at the very foot of the screen once the font is in', async () => {
    const { page, release, close } = await open({ extraCss: SLOW, hold: true });
    try {
      // Its top exactly at the screen's foot: just touching the view, as the observer counts it.
      await page.evaluate(`scrollTo(0, ${q('#long')}.getBoundingClientRect().top + scrollY - innerHeight)`);
      await page.waitForTimeout(300);
      expect(await page.evaluate<number>(`${q('#long')}.getBoundingClientRect().top - innerHeight`)).toBe(0);
      expect(await read(page, '#long')).toMatchObject({ state: 'waiting', split: false });
      await release();
      await page.evaluate('scrollBy(0, 200)');
      await page.waitForFunction(`${stateOf('#long')} === 'running'`, undefined, { timeout: 2_000 });
      expect((await read(page, '#long')).split).toBe(true);
    } finally {
      await close();
    }
  });

  it('lets go of a heading waiting for its font when stopped, and does nothing when the font comes after', async () => {
    const { page, release, close } = await open({ hold: true });
    try {
      await page.evaluate(`window.__text = ${q('#long')}.firstChild`);
      await scrollTo(page, '#long');
      await page.waitForTimeout(200);
      await page.evaluate('window.__stop()');
      await release();
      await page.waitForTimeout(200);
      expect(await read(page, '#long')).toMatchObject({ state: null, split: false, lines: [], text: LONG, opacity: '1' });
      expect(await page.evaluate<boolean>(`${q('#long')}.firstChild === window.__text`)).toBe(true);
      expect(await page.evaluate<number>(`document.querySelectorAll('[data-so-line], [data-appear-state]').length`)).toBe(0);
    } finally {
      await close();
    }
  });

  it('groups the lines as the heading is drawn when it enters, after the window changed width', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      const wide = await rows(page, '#wide');
      await page.setViewportSize({ width: 560, height: 720 });
      await page.waitForTimeout(100);
      // Still waiting below, and now wrapped onto more lines.
      expect(await page.evaluate<string | null>(stateOf('#wide'))).toBe('waiting');
      const narrow = await rows(page, '#wide');
      expect(narrow.length).toBeGreaterThan(wide.length);
      await enter(page, '#wide');
      expect(await read(page, '#wide')).toMatchObject({ split: true, lines: narrow });
    } finally {
      await close();
    }
  });

  it('shows a heading whole when the window or the heading gets narrower or wider while its lines rise, but not when only the height changes', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await enter(page, '#wide');
      await page.setViewportSize({ width: 1280, height: 640 });
      await page.waitForTimeout(100);
      expect((await read(page, '#wide')).split).toBe(true);
      await page.setViewportSize({ width: 1000, height: 640 });
      await page.waitForFunction(`${stateOf('#wide')} === null`, undefined, { timeout: 2_000 });
      expect(await read(page, '#wide')).toMatchObject({ lines: [], split: false, text: WIDE });
      // The heading's own width, with the window as it was.
      await enter(page, '#sized');
      await page.waitForTimeout(100);
      expect((await read(page, '#sized')).split).toBe(true);
      await page.evaluate(`${q('#sized')}.style.width = '520px'`);
      await page.waitForFunction(`${stateOf('#sized')} === null`, undefined, { timeout: 2_000 });
      expect(await read(page, '#sized')).toMatchObject({ lines: [], split: false, text: SIZED });
    } finally {
      await close();
    }
  });

  it('changes nothing when the window changes width after the lines are up', async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(`window.__text = ${q('#wide')}.firstChild`);
      await enter(page, '#wide');
      await page.waitForFunction(`${stateOf('#wide')} === null`, undefined, { timeout: 3_000 });
      await page.setViewportSize({ width: 560, height: 720 });
      await page.waitForTimeout(200);
      // Nor when it scrolls away and back: its entrance is spent.
      await page.evaluate('scrollTo(0, 0)');
      await page.waitForTimeout(100);
      await scrollTo(page, '#wide');
      await page.waitForTimeout(200);
      expect(await read(page, '#wide')).toMatchObject({
        state: null,
        lines: [],
        split: false,
        text: WIDE,
        opacity: '1',
        animation: 'none'
      });
      expect(await page.evaluate<boolean>(`${q('#wide')}.firstChild === window.__text && ${q('#wide')}.childNodes.length === 1`)).toBe(
        true
      );
    } finally {
      await close();
    }
  });

  it('brings a right-to-left heading’s lines up in reading order, a one-line heading as one line, and lines set tighter than the font', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      const drawn = await rows(page, '#rtl');
      expect(drawn.length).toBeGreaterThan(1);
      await enter(page, '#rtl');
      const rtl = await read(page, '#rtl');
      expect(rtl).toMatchObject({ split: true, lines: drawn, text: ARABIC });
      expect(rtl.delays.map(ms).every((d, i, all) => (i ? d > all[i - 1] : d === 0))).toBe(true);
      expect(await named(page, ARABIC)).toBe(1);
      await enter(page, '#short');
      expect(await read(page, '#short')).toMatchObject({ split: true, lines: ['Welcome home'] });
      // Lines set tighter than the font still come apart as drawn, each word where it was.
      const tight = await rows(page, '#tight');
      expect(tight).toHaveLength(2);
      const before = await places(page, '#tight');
      await enter(page, '#tight');
      expect(await read(page, '#tight')).toMatchObject({ split: true, lines: tight });
      const after = await places(page, '#tight');
      expect(after.every((a, i) => Math.abs(a.left - before[i].left) <= 0.5 && Math.abs(a.top - before[i].top) <= 0.5)).toBe(true);
    } finally {
      await close();
    }
  });

  it('brings the words in instead where setting lines apart would move them, and fades a heading with a link in whole', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      expect((await rows(page, '#justified')).length).toBeGreaterThan(1);
      await enter(page, '#justified');
      // Its first line is justified: each line on its own would be its last, and not.
      expect(await read(page, '#justified')).toMatchObject({
        split: false,
        lines: [],
        words: JUSTIFIED.split(' ').length,
        text: JUSTIFIED,
        animation: 'none'
      });
      expect(await page.evaluate<boolean>(`${q('#justified')}.hasAttribute('data-appear-words')`)).toBe(true);
      await enter(page, '#linked');
      expect(await read(page, '#linked')).toMatchObject({ split: false, lines: [], words: 0, animation: 'so-appear-fade' });
      expect(await named(page, 'Read the guide first')).toBe(1);
      // Right-to-left words in a left-to-right heading: a line on its own could order them differently.
      await enter(page, '#hebrew');
      expect(await read(page, '#hebrew')).toMatchObject({ split: false, lines: [], words: HEBREW.split(' ').length, text: HEBREW });
    } finally {
      await close();
    }
  });

  it('splits nothing for a visitor who asks for reduced motion, and shows every line in place in print', async () => {
    const reduced = await open({ reducedMotion: 'reduce' });
    try {
      await scrollTo(reduced.page, '#long');
      await reduced.page.waitForTimeout(100);
      expect(await read(reduced.page, '#long')).toMatchObject({ state: null, lines: [], opacity: '1', animation: 'none' });
    } finally {
      await reduced.close();
    }
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await enter(page, '#long');
      // Lines held as they rise, built by hand so nothing ends them when print lays the page out anew (a heading whose
      // size changes mid-run is shown whole, as the observer does for #long below).
      await page.evaluate(
        `document.querySelector('main').insertAdjacentHTML('afterbegin', '<h2 id="held" data-appear-lines data-appear-state="running"><span data-so-line><span>Homes built around </span></span><span data-so-line><span>the way you live</span></span></h2>')`
      );
      const looks = () =>
        page.evaluate<Array<{ animation: string; display: string; clip: string }>>(
          `[...${q('#held')}.querySelectorAll('[data-so-line], [data-so-line] > span')].map((s) => { const cs = getComputedStyle(s); return { animation: cs.animationName, display: cs.display, clip: cs.clipPath }; })`
        );
      const onScreen = await looks();
      expect(onScreen).toHaveLength(4);
      expect(onScreen.every((s) => s.display === 'block')).toBe(true);
      expect(onScreen.some((s) => s.animation === 'so-appear-line')).toBe(true);
      await page.emulateMedia({ media: 'print' });
      const printed = await looks();
      expect(printed).toHaveLength(4);
      expect(printed.every((s) => s.animation === 'none' && s.display === 'inline' && s.clip === 'none')).toBe(true);
      // The real heading reads in full and shows, split or whole.
      await page.waitForTimeout(150);
      expect(normal(await page.evaluate<string>(`${q('#long')}.textContent`))).toBe(LONG);
      expect((await read(page, '#long')).opacity).toBe('1');
    } finally {
      await close();
    }
  });

  it('puts every heading’s own text back when stopped while its lines rise', async () => {
    const { page, close } = await open({ extraCss: SLOW });
    try {
      await page.evaluate(`window.__texts = [${q('#long')}.firstChild, ${q('#rtl')}.firstChild]`);
      await enter(page, '#long');
      await enter(page, '#rtl');
      expect(await page.evaluate<number>(`document.querySelectorAll('[data-appear-lines]').length`)).toBe(2);
      await page.evaluate('window.__stop()');
      expect(await read(page, '#long')).toMatchObject({ state: null, lines: [], split: false, text: LONG });
      expect(await read(page, '#rtl')).toMatchObject({ state: null, lines: [], split: false, text: ARABIC });
      expect(
        await page.evaluate<boolean>(`${q('#long')}.firstChild === window.__texts[0] && ${q('#rtl')}.firstChild === window.__texts[1]`)
      ).toBe(true);
      expect(await page.evaluate<number>(`document.querySelectorAll('[data-so-line], [data-appear-state]').length`)).toBe(0);
    } finally {
      await close();
    }
  });
});
