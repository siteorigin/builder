/**
 * A page shorter than the window fills it in a real browser (#3768): a Blank site's empty home page used to leave its
 * footer halfway up the window with empty page under it. The page is laid out as the generated layout lays it out
 * (SvelteKit's display: contents wrapper, the skip link, the shared header, <main id="main">, the shared footer), with
 * the site.css the generator writes and Foundation's base stylesheet.
 */
import { existsSync, readFileSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { generateSiteCss, LAYOUT_FILL_CSS } from '@generator/index';

const browserInstalled = existsSync(chromium.executablePath());
const baseCss = (JSON.parse(readFileSync('resources/packs/foundation/pack.json', 'utf8')) as { baseCss: string }).baseCss;

const W = 900;
const H = 700;

let browser: Browser;
let page: Page;

/** The layout's markup around `main`, with a header and footer of fixed height, and `after` following the footer. */
async function show(main: string, opts: { footer?: boolean; after?: string } = {}) {
  const siteCss = generateSiteCss(createStarterState('blank', 'Fill', false));
  await page.setContent(`<!doctype html><html><head><style>${baseCss}</style><style>${siteCss}</style><style>header{height:80px;background:#eee}footer{height:120px;background:#123}</style></head><body>
    <div style="display: contents"><a class="so-skip-link" href="#main">Skip to content</a><header>Header</header><main id="main">${main}</main>${opts.footer === false ? '' : '<footer>Footer</footer>'}${opts.after ?? ''}</div>
  </body></html>`);
}
const box = (sel: string) => page.evaluate((s) => document.querySelector(s)!.getBoundingClientRect().toJSON() as DOMRect, sel);

describe.skipIf(!browserInstalled)('a short page fills the window (#3768)', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage({ viewport: { width: W, height: H } });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });

  it('is written into every site’s site.css', () => {
    expect(generateSiteCss(createStarterState('blank', 'Fill', false))).toContain(LAYOUT_FILL_CSS);
    expect(generateSiteCss(createStarterState('business', 'Fill', false))).toContain(LAYOUT_FILL_CSS);
  });

  it('puts the footer of an empty page at the foot of the window, with the header and main above it', async () => {
    await show('');
    const footer = await box('footer');
    expect(footer.bottom).toBe(H);
    expect(footer.width).toBe(W);
    const header = await box('header');
    expect(header.top).toBe(0);
    expect(header.width).toBe(W);
    const main = await box('main');
    expect(main.top).toBe(header.bottom);
    expect(main.bottom).toBe(footer.top);
    // Nothing scrolls: the page is exactly the window.
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(H);
  });

  it('lets a page taller than the window flow as before, the footer after its content', async () => {
    await show('<section style="height:1500px">Long</section>');
    const main = await box('main');
    const footer = await box('footer');
    expect(main.height).toBe(1500);
    expect(footer.top).toBe(main.bottom);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(80 + 1500 + 120);
  });

  it('keeps what follows the footer in view at the foot of the window, and a page without a footer fills the same way', async () => {
    await show('', { after: '<div id="after" style="height:40px">After</div>' });
    expect((await box('#after')).bottom).toBe(H);
    expect((await box('footer')).bottom).toBe(H - 40);
    await show('', { footer: false });
    expect((await box('main')).bottom).toBe(H);
  });

  it('leaves a printed page as it flows', async () => {
    await page.emulateMedia({ media: 'print' });
    try {
      await show('');
      expect(await page.evaluate(() => getComputedStyle(document.body).display)).toBe('block');
    } finally {
      await page.emulateMedia({ media: 'screen' });
    }
  });
});
