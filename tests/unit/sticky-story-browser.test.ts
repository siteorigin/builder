/**
 * The sticky storytelling recipe (#5052) in a real headless Chromium: its source compiled and rendered with no script,
 * as the exported site ships a code component. The visual column stays pinned beside the panels as the page scrolls;
 * with reduced motion, in print, without scroll timelines and with JavaScript off every panel is readable, in order, at
 * full strength; and in the editor's Edit mode the animations rest.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STICKY_STORY_SOURCE } from '../../src/catalogue/recipes/sticky-story';

const VIEW = { width: 1280, height: 720 };
let body = '';
let css = '';

beforeAll(async () => {
  const root = join(process.cwd(), '.tmp');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'sticky-story-'));
  try {
    const server = compile(STICKY_STORY_SOURCE, { filename: 'StickyStory.svelte', generate: 'server', runes: true });
    css = compile(STICKY_STORY_SOURCE, { filename: 'StickyStory.svelte', generate: 'client', runes: true }).css?.code ?? '';
    const file = join(dir, 'story.mjs');
    writeFileSync(file, server.js.code);
    const mod = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as { default: unknown };
    const { render } = (await import('svelte/server')) as { render: (c: unknown, o: { props: object }) => { body: string } };
    body = render(mod.default, { props: {} }).body.replace(/<!--[\s\S]*?-->/g, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

const ready = existsSync(chromium.executablePath());
if (!ready) describe.skip('the sticky storytelling recipe (needs Chromium)', () => it('runs in a browser', () => {}));

interface Panel {
  text: string;
  opacity: number;
  top: number;
  height: number;
  visibility: string;
  clipped: boolean;
  /** The narrative paragraph's own box and words: a shown panel has both. */
  bodyHeight: number;
  bodyText: string;
  bodyDisplay: string;
}
const READ = `(() => {
  const v = document.querySelector('.sticky-story__visual').getBoundingClientRect();
  const panels = [...document.querySelectorAll('.sticky-story__panel')].map((p) => {
    const r = p.getBoundingClientRect(), cs = getComputedStyle(p), body = p.querySelector('.sticky-story__body');
    return { text: p.querySelector('.sticky-story__title').textContent, opacity: Number(cs.opacity), top: r.top + scrollY, height: r.height, visibility: cs.visibility, clipped: body.scrollHeight > body.clientHeight + 1 || cs.overflow !== 'visible', bodyHeight: body.getBoundingClientRect().height, bodyText: body.textContent.trim(), bodyDisplay: getComputedStyle(body).display };
  });
  const bar = getComputedStyle(document.querySelector('.sticky-story__bar'));
  return { scroll: scrollY, visual: { top: v.top, docTop: v.top + scrollY, height: v.height }, position: getComputedStyle(document.querySelector('.sticky-story__visual')).position, panels, bar: bar.transform, barAnimation: bar.animationName, scrollWidth: document.documentElement.scrollWidth };
})()`;
interface Read {
  scroll: number;
  visual: { top: number; docTop: number; height: number };
  position: string;
  panels: Panel[];
  bar: string;
  barAnimation: string;
  scrollWidth: number;
}

describe.runIf(ready)('the sticky storytelling recipe in Chromium', { timeout: 30_000 }, () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  async function open(
    options: BrowserContextOptions & { sheet?: string; editing?: boolean; print?: boolean } = {}
  ): Promise<{ page: Page; close: () => Promise<void> }> {
    const { sheet = css, editing = false, print = false, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: VIEW, ...contextOptions });
    const page = await context.newPage();
    if (print) await page.emulateMedia({ media: 'print' });
    await page.setContent(
      `<!doctype html><html${editing ? ' data-so-editing=""' : ''}><head><meta charset="utf-8"><style>${sheet}</style></head><body style="margin:0"><main>${body}<div style="height:1200px"></div></main></body></html>`,
      { waitUntil: 'domcontentloaded' }
    );
    return { page, close: () => context.close() };
  }
  const settle = (page: Page) => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
  async function at(page: Page, y: number): Promise<Read> {
    await page.evaluate(`window.scrollTo(0, ${y})`);
    await settle(page);
    return page.evaluate<Read>(READ);
  }
  const TITLES = ['Measure', 'Sketch', 'Build', 'Hand over'];

  it('renders static HTML with no script, the panels as an ordered list', () => {
    expect(body).not.toContain('<script');
    expect(body.match(/<li class="sticky-story__panel/g)).toHaveLength(4);
    expect(body).toMatch(/<ol class="sticky-story__panels/);
  });

  it('keeps the visual pinned beside the panels while the page scrolls normally, then lets it go at the end', async () => {
    const { page, close } = await open();
    try {
      const first = await at(page, 0);
      expect(first.position).toBe('sticky');
      const startTop = first.visual.top;
      const panelsEnd = first.panels[3].top + first.panels[3].height;
      // Document scrolling is intact: the scroll position is exactly what was asked for.
      for (const y of [200, 600, 1200]) {
        const r = await at(page, y);
        expect(r.scroll).toBe(y);
        // Pinned: the visual stays at the same place on screen (its sticky top) while its column is in range.
        expect(r.visual.top).toBeCloseTo(32, 0);
        expect(r.visual.docTop).toBeGreaterThan(startTop);
      }
      // Each panel in turn crosses the screen's middle while the visual stays put.
      const mid = await at(page, first.panels[2].top - VIEW.height / 2 + first.panels[2].height / 2);
      expect(mid.visual.top).toBeCloseTo(32, 0);
      // Past the last panel the pinned column ends with its container instead of floating over what follows.
      const end = await at(page, panelsEnd + 400);
      expect(end.visual.top).toBeLessThan(32);
      expect(end.visual.docTop + end.visual.height).toBeLessThanOrEqual(panelsEnd + 1);
    } finally {
      await close();
    }
  });

  it('dims panels away from the middle without ever hiding one, and fills the bar as the panels scroll past', async () => {
    const { page, close } = await open();
    try {
      expect(await page.evaluate<boolean>(`CSS.supports('animation-timeline: view()')`)).toBe(true);
      const first = await at(page, 0);
      const target = first.panels[1];
      const centred = await at(page, target.top - VIEW.height / 2 + target.height / 2);
      expect(centred.panels[1].opacity).toBeGreaterThan(0.95);
      expect(centred.panels[1].opacity).toBeGreaterThanOrEqual(Math.max(...centred.panels.filter((_, i) => i !== 1).map((p) => p.opacity)));
      // The same panel is dimmer well off the middle than at it: the focus animation is really running.
      const off = await at(page, target.top - VIEW.height + 40);
      expect(off.panels[1].opacity).toBeLessThan(centred.panels[1].opacity - 0.05);
      for (const y of [0, 300, 900, 1500, 2200]) {
        const r = await at(page, y);
        for (const p of r.panels) {
          expect(p.opacity, `${p.text} at ${y}`).toBeGreaterThanOrEqual(0.75);
          expect(p.visibility).toBe('visible');
        }
      }
      const start = await at(page, 0);
      const late = await at(page, first.panels[3].top - 100);
      const scale = (t: string) => (t === 'none' ? 1 : Number(t.slice(t.indexOf('(') + 1, -1).split(',')[0]));
      expect(scale(late.bar)).toBeGreaterThan(scale(start.bar));
    } finally {
      await close();
    }
  });

  const still = [
    ['for a visitor who asks for reduced motion', { reducedMotion: 'reduce' }],
    ['in print', { print: true }],
    ['in a browser without scroll timelines', { unsupported: true }]
  ] as const;
  for (const [label, options] of still) {
    it(`reads in document order at full strength, none clipped or hidden, ${label}`, async () => {
      const unsupported = 'unsupported' in options;
      const sheet = unsupported
        ? css.replaceAll('@supports (animation-timeline: view())', '@supports (animation-timeline: no-such-timeline())')
        : css;
      const { reducedMotion, print, javaScriptEnabled } = options as {
        reducedMotion?: 'reduce';
        print?: boolean;
        javaScriptEnabled?: boolean;
      };
      const { page, close } = await open({
        sheet,
        ...(reducedMotion ? { reducedMotion } : {}),
        ...(print ? { print } : {}),
        ...(javaScriptEnabled === false ? { javaScriptEnabled } : {})
      });
      try {
        for (const y of [0, 800]) {
          await page.evaluate(`window.scrollTo(0, ${y})`);
          const r = await page.evaluate<Read>(READ);
          expect(r.panels.map((p) => p.text)).toEqual(TITLES);
          const tops = r.panels.map((p) => p.top);
          expect(tops).toEqual([...tops].sort((a, b) => a - b));
          for (const p of r.panels) {
            expect(p.opacity, p.text).toBe(1);
            expect(p.visibility).toBe('visible');
            expect(p.clipped, p.text).toBe(false);
            expect(p.bodyText.length, p.text).toBeGreaterThan(30);
            expect(p.bodyHeight, p.text).toBeGreaterThan(10);
            expect(p.bodyDisplay).not.toBe('none');
            expect(p.height).toBeGreaterThan(40);
          }
          expect(r.barAnimation).toBe('none');
          expect(r.scrollWidth).toBeLessThanOrEqual(VIEW.width);
        }
        const r = await page.evaluate<Read>(READ);
        if (print) {
          expect(r.position).toBe('static');
          // The visual comes before the panels in print, and no panel keeps a screen-tall minimum.
          expect(r.visual.docTop + r.visual.height).toBeLessThanOrEqual(r.panels[0].top + 1);
          expect(Math.max(...r.panels.map((p) => p.height))).toBeLessThan(VIEW.height * 0.5);
        }
        // The words are in the page's text whatever the browser can do.
        const text = await page.evaluate<string>('document.body.innerText');
        for (const word of ['Measure', 'Sketch', 'Build', 'Hand over']) expect(text).toContain(word);
      } finally {
        await close();
      }
    });
  }

  it('stays readable and in order with JavaScript turned off, the dimming being CSS alone', async () => {
    const { page, close } = await open({ javaScriptEnabled: false });
    try {
      for (const y of [0, 800, 1600]) {
        await page.evaluate(`window.scrollTo(0, ${y})`);
        const r = await page.evaluate<Read>(READ);
        expect(r.position).toBe('sticky');
        expect(r.panels.map((p) => p.text)).toEqual(TITLES);
        for (const p of r.panels) {
          expect(p.opacity, p.text).toBeGreaterThanOrEqual(0.75);
          expect(p.visibility).toBe('visible');
          expect(p.clipped).toBe(false);
          expect(p.bodyText.length).toBeGreaterThan(30);
          expect(p.bodyHeight).toBeGreaterThan(10);
        }
      }
      expect(await page.evaluate<string>('document.body.innerText')).toContain('Hand over');
    } finally {
      await close();
    }
  });

  it('rests in Edit mode: every panel at full strength, the bar full, no animation running', async () => {
    const { page, close } = await open({ editing: true });
    try {
      for (const y of [0, 700, 1600]) {
        const r = await at(page, y);
        for (const p of r.panels) expect(p.opacity, `${p.text} at ${y}`).toBe(1);
        expect(r.barAnimation).toBe('none');
        expect(r.bar === 'none' || /^matrix\(1, 0, 0, 1, 0, 0\)$/.test(r.bar)).toBe(true);
      }
      expect(await page.evaluate<number>('document.getAnimations().length')).toBe(0);
    } finally {
      await close();
    }
  });

  it('stacks, unpinned and whole, in a short wide window, and breaks a long unbroken word', async () => {
    const { page, close } = await open({ viewport: { width: 1280, height: 350 } });
    try {
      await page.evaluate(`document.querySelector('.sticky-story__body').textContent = 'https://example.com/' + 'a'.repeat(300)`);
      const r = await at(page, 0);
      expect(r.position).toBe('static');
      expect(r.scrollWidth).toBeLessThanOrEqual(1280);
    } finally {
      await close();
    }
  });

  it('names its region by a per-instance heading id, never a fixed one', () => {
    const id = /aria-labelledby="([^"]+)"/.exec(body)?.[1] ?? '';
    expect(id).toMatch(/-heading$/);
    expect(id).not.toBe('sticky-story-heading');
    expect(body).toContain(`id="${id}"`);
  });

  it('stacks on a phone: nothing pinned, panels in order, no sideways scroll', async () => {
    const { page, close } = await open({ viewport: { width: 390, height: 800 } });
    try {
      const r = await at(page, 0);
      expect(r.position).toBe('static');
      expect(r.panels.map((p) => p.text)).toEqual(TITLES);
      expect(r.scrollWidth).toBeLessThanOrEqual(390);
    } finally {
      await close();
    }
  });
});
