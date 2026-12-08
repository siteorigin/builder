/**
 * `resolveCssColor` asks the browser about the colours the pure parser leaves alone, which costs a style flush (#4305).
 * An answer that can only depend on the text is kept; one that depends on the page is asked for each time. The real
 * module runs in a real browser, with `getComputedStyle` counted.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import { resolveCssColor } from ${renderer('lib/color')};`,
  'window.resolveCssColor = resolveCssColor;',
  'window.reads = 0;',
  'const read = window.getComputedStyle.bind(window);',
  'window.getComputedStyle = (...args) => (window.reads++, read(...args));'
].join('\n');

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: { '@shared': resolve('src/shared') } },
    plugins: [
      {
        name: 'css-color',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The colour module did not bundle');
  return chunk.code;
}

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

describe.skipIf(!browserInstalled)('colours the browser resolves are kept', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    page = await browser.newPage();
    await page.setContent('<!doctype html><body></body>');
    await page.addScriptTag({ content: script });
  });
  afterEach(async () => {
    await page?.close();
  });

  const resolveColor = (value: string) => page.evaluate<Rgba | null>(`window.resolveCssColor(${JSON.stringify(value)})`);
  const reads = () => page.evaluate<number>('window.reads');
  /** The browser reads that resolving `value` once more makes. */
  const readsFor = async (value: string) => {
    const before = await reads();
    await resolveColor(value);
    return (await reads()) - before;
  };

  it.each([
    'color-mix(in srgb, #ff0000 25%, #0000ff)',
    'color-mix(in oklch longer hue, oklch(70% 0.2 30deg), rebeccapurple 40%)',
    'color-mix(in srgb, color-mix(in lab, hsl(120 50% 50%), white), transparent 50%)',
    'color(display-p3 1 0.5 0 / 50%)',
    'hwb(0.25turn 10% 20%)',
    'color-mix(in srgb, red 5e1%, blue)',
    'rgb(from #336699 r g b / 4e-7)',
    'rgb(from #336699 calc(r * 0.5) g b / alpha)'
  ])('asks about %s once', async (value) => {
    const first = await resolveColor(value);
    expect(first).not.toBeNull();
    expect(await readsFor(value)).toBe(0);
    expect(await resolveColor(value)).toEqual(first);
    expect(await reads()).toBe(1);
  });

  it("gives the browser's own conversion, from the first answer and from the kept one", async () => {
    const half = { r: expect.closeTo(127.5, 3), g: 0, b: expect.closeTo(127.5, 3), a: 1 };
    expect(await resolveColor('color-mix(in srgb, #ff0000, #0000ff)')).toEqual(half);
    expect(await resolveColor('color-mix(in srgb, #ff0000, #0000ff)')).toEqual(half);
  });

  it('keeps the opacity', async () => {
    expect((await resolveColor('color(display-p3 1 0.5 0 / 50%)'))?.a).toBe(0.5);
    expect((await resolveColor('color(display-p3 1 0.5 0 / 50%)'))?.a).toBe(0.5);
  });

  it('hands out copies, so a caller cannot change the kept answer', async () => {
    const value = 'color-mix(in srgb, #ff0000, #0000ff)';
    const kept = await page.evaluate(`(() => {
      const first = window.resolveCssColor(${JSON.stringify(value)});
      first.r = 1;
      const second = window.resolveCssColor(${JSON.stringify(value)});
      second.g = 2;
      return window.resolveCssColor(${JSON.stringify(value)});
    })()`);
    expect(kept).toEqual({ r: expect.closeTo(127.5, 3), g: 0, b: expect.closeTo(127.5, 3), a: 1 });
  });

  it('keeps that the browser cannot read a value, without touching the probe again', async () => {
    const value = 'color-mix(in srgb, red 5deg)';
    expect(await resolveColor(value)).toBeNull();
    await page.evaluate(`(() => {
      const probe = document.querySelector('body > span[aria-hidden]');
      const style = probe.style;
      window.styled = 0;
      Object.defineProperty(probe, 'style', { get: () => (window.styled++, style) });
    })()`);
    expect(await resolveColor(value)).toBeNull();
    expect(await page.evaluate('window.styled')).toBe(0);
  });

  it.each([
    'light-dark(#ff0000, #0000ff)',
    'color-mix(in srgb, light-dark(red, blue), white)',
    'color-mix(in srgb, Canvas 50%, red)',
    'rgb(calc(1em / 1px) 0 0)'
  ])('asks again for %s, which depends on the page', async (value) => {
    expect(await resolveColor(value)).not.toBeNull();
    expect(await readsFor(value)).toBe(1);
  });

  it('follows the page when the answer depends on it', async () => {
    const value = 'light-dark(#ff0000, #0000ff)';
    await page.evaluate("document.documentElement.style.colorScheme = 'light'");
    expect(await resolveColor(value)).toMatchObject({ r: 255, b: 0 });
    await page.evaluate("document.documentElement.style.colorScheme = 'dark'");
    expect(await resolveColor(value)).toMatchObject({ r: 0, b: 255 });
  });

  it.each(['color-mix(in srgb, #ff0000, #ff0000)', 'color-mix(in srgb, light-dark(#ff0000, #ff0000), #ff0000)'])(
    'gives %s its own colour while the system forces colours, and after',
    async (value) => {
      const red = { r: 255, g: 0, b: 0, a: 1 };
      await page.emulateMedia({ forcedColors: 'active' });
      expect(await resolveColor(value)).toEqual(red);
      await page.emulateMedia({ forcedColors: 'none' });
      expect(await resolveColor(value)).toEqual(red);
    }
  );

  it('holds a bounded number of answers, dropping the least recently used', async () => {
    const fill = (from: number, to: number) =>
      page.evaluate(`(() => {
        for (let i = ${from}; i < ${to}; i++) window.resolveCssColor('color-mix(in srgb, red ' + i / 100 + '%, blue)');
      })()`);
    const nth = (i: number) => `color-mix(in srgb, red ${i / 100}%, blue)`;
    await fill(0, 500);
    // Using the oldest keeps it, so the next one in is the one to go.
    expect(await readsFor(nth(0))).toBe(0);
    await fill(500, 501);
    expect(await readsFor(nth(0))).toBe(0);
    expect(await readsFor(nth(1))).toBe(1);
  });
});
