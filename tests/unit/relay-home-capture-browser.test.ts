/**
 * Design captures of the relay's home page (relay/src/home.ts), the page at the relay's bare address. The whole page
 * on desktop and laptop screens down to 1280×720 and on a 768×1024 tablet, where it must fit with no scrolling, and on
 * a phone and at 320px (reflow), where it may scroll; each in light and dark. Opt-in: it runs only with
 * DESIGN_CAPTURE_DIR set, and writes one PNG per width and theme there (`home--<width>--<theme>.png`). It never runs in
 * CI.
 *
 *   DESIGN_CAPTURE_DIR=/abs/dir npx vitest run tests/unit/relay-home-capture-browser.test.ts
 *
 * The page is the relay's own, served by the relay in Cloudflare's local simulator with its Content Security Policy.
 */
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startRelay, type Relay } from './relay-harness';

const OUT = process.env.DESIGN_CAPTURE_DIR ?? '';
const browserInstalled = existsSync(chromium.executablePath());

/** The screens the page must fit on whole, with no scrolling, and the small ones it may scroll on. */
const WIDTHS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, fits: true },
  laptop: { viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, fits: true },
  small: { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, fits: true },
  tablet: { viewport: { width: 768, height: 1024 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, fits: true },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, fits: false },
  narrow: { viewport: { width: 320, height: 640 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, fits: false }
} as const;
const THEMES = ['light', 'dark'] as const;

/** The page's own globals, as the callbacks run in it see them (this file is typed without the DOM). */
type InPage = {
  document: {
    images: Iterable<{ complete: boolean; naturalWidth: number }>;
    documentElement: { scrollWidth: number; scrollHeight: number };
  };
  innerWidth: number;
  innerHeight: number;
};

let relay: Relay;
let browser: Browser;
let origin: string;

describe.skipIf(!OUT || !browserInstalled)('design captures of the relay’s home page', { timeout: 300_000 }, () => {
  beforeAll(async () => {
    mkdirSync(OUT, { recursive: true });
    relay = await startRelay();
    origin = await relay.browserOrigin();
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await relay?.dispose();
  }, 60_000);

  it('captures the page at each width and theme', async () => {
    const written: string[] = [];
    for (const [width, { fits, ...device }] of Object.entries(WIDTHS)) {
      for (const theme of THEMES) {
        const context = await browser.newContext({ ...device, colorScheme: theme, reducedMotion: 'reduce' });
        const page = await context.newPage();
        const problems: string[] = [];
        page.on('pageerror', (error) => problems.push(error.message));
        page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
        const response = await page.goto(`${origin}/`);
        expect(response?.status()).toBe(200);
        await page.waitForSelector('h1');
        await page.waitForFunction(() =>
          [...(globalThis as unknown as InPage).document.images].every((img) => img.complete && img.naturalWidth > 0)
        );
        // Verify after the settle: the page is the home page, its mark loaded, nothing was refused, and nothing scrolls sideways.
        expect(await page.locator('main.page > h1').count()).toBe(1);
        expect(await page.locator('.flow .step').count()).toBe(4);
        expect(problems, `${width} ${theme} drew without errors`).toEqual([]);
        expect(
          await page.evaluate(
            () => (globalThis as unknown as InPage).document.documentElement.scrollWidth <= (globalThis as unknown as InPage).innerWidth
          ),
          `${width} has no sideways scroll`
        ).toBe(true);
        if (fits)
          expect(
            await page.evaluate(
              () => (globalThis as unknown as InPage).document.documentElement.scrollHeight <= (globalThis as unknown as InPage).innerHeight
            ),
            `${width} fits on one screen`
          ).toBe(true);
        const file = join(OUT, `home--${width}--${theme}.png`);
        await page.screenshot({ path: file, fullPage: true });
        written.push(file);
        await context.close();
      }
    }
    const onDisk = readdirSync(OUT).filter((f) => f.endsWith('.png'));
    for (const file of written) expect(onDisk).toContain(file.split('/').pop());
    expect(written.length).toBe(Object.keys(WIDTHS).length * THEMES.length);
  });
});
