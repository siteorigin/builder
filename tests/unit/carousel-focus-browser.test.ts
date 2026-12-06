/**
 * The carousel helper in a real browser (issue #1918): Tab from one linked slide to the next brings the whole of the
 * focused slide, its focus ring and its caption, into view on a phone, where the next slide only peeks in at the edge
 * and the browser itself would leave it there. Shift+Tab brings the slide before back; a slide already in view, and a
 * click on the edge of one, leave the list where it is. With scripting turned off (#2613) the list does not scroll:
 * the slides wrap into rows, so every focused slide shows whole.
 */
import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import { compile } from 'svelte/compiler';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { generateVisitorTextJs } from '@generator/index';
import { CAROUSEL_JS, CAROUSEL_SVELTE } from '@generator/carousel';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://carousel.test';
const GEN = '\0gen:';

/** Three linked slides with captions, as Foundation's Carousel lays them out: 85% of the list, 24px apart. */
const HARNESS = `<script>
	import Carousel from './Carousel.svelte';
	const { dir = 'ltr' } = $props();
</script>

<a href="#top" id="before">Before</a>
<div {dir}>
	<Carousel class="track" aria-label="Featured">
		{#each [1, 2, 3] as n (n)}
			<li class="slide"><a href="#slide-{n}" class="card"><span class="picture"></span><span class="caption">Caption {n}</span></a></li>
		{/each}
	</Carousel>
</div>
`;

const CSS = `*, *::before, *::after { box-sizing: border-box; } body { margin: 0; padding: 24px; }
.track { gap: 24px; margin: 0; padding: 0; list-style: none; }
.slide { width: 85%; }
.card { display: flex; flex-direction: column; gap: 8px; }
.picture { display: block; aspect-ratio: 4 / 3; background: #ccc; }`;

/** The browser bundle, or with `server`, a module that renders the same page's HTML and CSS as the server writes it. */
async function bundle(server = false): Promise<string> {
  const files = new Map<string, string>([
    ['Carousel.svelte', CAROUSEL_SVELTE],
    ['carousel.js', CAROUSEL_JS],
    ['visitor-text.js', generateVisitorTextJs(createStarterState('business', 'Test Studio', false))],
    ['Harness.svelte', HARNESS]
  ]);
  const entry = [
    server ? "import { render } from 'svelte/server';" : "import { mount } from 'svelte';",
    `import Harness from ${JSON.stringify(GEN + 'Harness.svelte')};`,
    server
      ? 'export const page = (dir) => render(Harness, { props: { dir } });'
      : "window.start = (dir) => mount(Harness, { target: document.getElementById('app'), props: { dir } });"
  ].join('\n');
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'carousel',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (importer?.startsWith(GEN) && id.startsWith('./') && files.has(posix.basename(id))) return GEN + posix.basename(id);
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          const code = path.endsWith('.svelte')
            ? compile(source, { filename: path, generate: server ? 'server' : 'client', runes: true, css: 'injected' }).js.code
            : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    ssr: server ? { noExternal: true } : undefined,
    build: {
      write: false,
      minify: false,
      ssr: server,
      rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The carousel did not bundle');
  return chunk.code;
}

interface Focus {
  focused: string;
  /** How much of the focused element shows inside the list, and how wide it is. */
  shown: number;
  width: number;
  at: number;
  status: string;
}

describe.skipIf(!browserInstalled)('a carousel and the keyboard in a browser', () => {
  let browser: Browser;
  let script: string;
  let serverScript: Promise<string>;
  beforeAll(async () => {
    script = await bundle();
    serverScript = bundle(true);
    await serverScript;
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function open(width: number, { dir = 'ltr' } = {}): Promise<{ page: Page; problems: string[] }> {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const problems: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'warning' || m.type() === 'error') problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script });
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html lang="en"><head><style>${CSS}</style></head><body><div id="app"></div></body></html>`
        });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${ORIGIN}/`);
    await page.addScriptTag({ url: '/app.js', type: 'module' });
    await page.waitForFunction('typeof window.start === "function"');
    await page.evaluate(`window.start(${JSON.stringify(dir)})`);
    await page.waitForSelector('.so-carousel__status');
    return { page, problems };
  }

  /** Where focus is once the list has come to rest. */
  async function settled(page: Page): Promise<Focus> {
    let last = -1;
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(100);
      const at = (await page.evaluate(`Math.abs(document.querySelector('.so-carousel__list').scrollLeft)`)) as number;
      if (at === last) break;
      last = at;
    }
    // The count changes 150ms after the list stops.
    await page.waitForTimeout(250);
    return page.evaluate(`(() => {
      const list = document.querySelector('.so-carousel__list');
      const el = document.activeElement;
      const l = list.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return {
        focused: el === list ? 'UL' : (el.querySelector('.caption')?.textContent ?? el.id),
        shown: Math.round(Math.min(r.right, l.right) - Math.max(r.left, l.left)),
        width: Math.round(r.width),
        at: Math.round(Math.abs(list.scrollLeft)),
        status: document.querySelector('.so-carousel__status').textContent
      };
    })()`) as Promise<Focus>;
  }

  for (const width of [320, 390, 667]) {
    it(`brings the whole of each slide into view as Tab reaches it, and back with Shift+Tab, ${width}px wide`, async () => {
      const { page, problems } = await open(width);
      await page.focus('#before');
      await page.keyboard.press('Tab');
      // The list itself, which scrolls by the arrow keys, then the first slide.
      expect((await settled(page)).focused).toBe('UL');
      await page.keyboard.press('Tab');
      expect(await settled(page)).toMatchObject({ focused: 'Caption 1', at: 0, status: 'Slide 1 of 3' });
      await page.keyboard.press('Tab');
      const second = await settled(page);
      expect(second).toMatchObject({ focused: 'Caption 2', status: 'Slide 2 of 3' });
      expect(second.shown).toBeGreaterThanOrEqual(second.width - 1);
      await page.keyboard.press('Tab');
      const third = await settled(page);
      expect(third).toMatchObject({ focused: 'Caption 3', status: 'Slide 3 of 3' });
      expect(third.shown).toBeGreaterThanOrEqual(third.width - 1);
      await page.keyboard.press('Shift+Tab');
      const back = await settled(page);
      expect(back).toMatchObject({ focused: 'Caption 2', status: 'Slide 2 of 3' });
      expect(back.shown).toBeGreaterThanOrEqual(back.width - 1);
      await page.keyboard.press('Shift+Tab');
      expect(await settled(page)).toMatchObject({ focused: 'Caption 1', at: 0, status: 'Slide 1 of 3' });
      expect(problems).toEqual([]);
      await page.close();
    });
  }

  it('is a tab stop only while its script measures that it scrolls (#2334)', async () => {
    const { page, problems } = await open(1000);
    try {
      const tabindex = () => page.$eval('.so-carousel__list', (ul) => ul.getAttribute('tabindex'));
      await expect.poll(tabindex).toBe('0');
      // Narrow slides fit the list: nothing to scroll, so no tab stop.
      const narrow = await page.addStyleTag({ content: '.slide { width: 20%; }' });
      await expect.poll(() => page.$eval('.so-carousel__list', (ul) => ul.scrollWidth - ul.clientWidth)).toBeLessThanOrEqual(1);
      await expect.poll(tabindex).toBe(null);
      // Wide again, and it scrolls again.
      await narrow.evaluate((style) => style.remove());
      await expect.poll(tabindex).toBe('0');
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('brings the slide into view at once, as the browser’s own focus scroll does, and right to left', async () => {
    for (const dir of ['ltr', 'rtl']) {
      const { page, problems } = await open(390, { dir });
      await page.focus('a[href="#slide-1"]');
      await page.keyboard.press('Tab');
      // No smooth scroll to wait for: the list is there two frames later, once the browser has had its turn.
      await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      expect((await page.evaluate(`Math.abs(document.querySelector('.so-carousel__list').scrollLeft)`)) as number, dir).toBeGreaterThan(
        300
      );
      expect(await page.evaluate(`getComputedStyle(document.querySelector('.so-carousel__list')).direction`), dir).toBe(dir);
      const second = await settled(page);
      expect(second, dir).toMatchObject({ focused: 'Caption 2', status: 'Slide 2 of 3' });
      expect(second.shown, dir).toBeGreaterThanOrEqual(second.width - 1);
      expect(problems, dir).toEqual([]);
      await page.close();
    }
  });

  it('keeps the slide focus goes back to in view while a step away from it is still under way', async () => {
    const { page } = await open(390);
    await page.focus('a[href="#slide-1"]');
    await page.keyboard.press('Tab');
    expect(await settled(page)).toMatchObject({ focused: 'Caption 2', status: 'Slide 2 of 3' });
    // Previous starts a smooth step back to the first slide, held where it is so it cannot move before focus returns to
    // the second slide, which still shows whole until the step goes on.
    const moves = (await page.evaluate(`new Promise((done) => {
      const list = document.querySelector('.so-carousel__list');
      const moves = [];
      const scrollTo = list.scrollTo.bind(list);
      list.scrollTo = (o) => {
        moves.push([o.behavior, Math.round(Math.abs(o.left))]);
        if (o.behavior !== 'smooth') scrollTo(o);
      };
      document.querySelectorAll('.so-carousel__step')[0].click();
      const card = document.querySelector('a[href="#slide-2"]');
      card.blur();
      card.focus({ preventScroll: true });
      requestAnimationFrame(() => requestAnimationFrame(() => done(moves)));
    })`)) as Array<[string, number]>;
    expect(moves[0]).toEqual(['smooth', 0]);
    // Focus wins: the list goes back to the second slide's stop at once.
    expect(moves.slice(1)).toEqual([['instant', 315]]);
    const back = await settled(page);
    expect(back).toMatchObject({ focused: 'Caption 2', status: 'Slide 2 of 3' });
    expect(back.shown).toBeGreaterThanOrEqual(back.width - 1);
    await page.close();
  });

  it('leaves the list where it is for a slide already in view, and for a click on the edge of the next one', async () => {
    const { page } = await open(1280);
    // Four slides a third as wide as the list: the third shows whole, beside the edge of the fourth.
    await page.addStyleTag({ content: '.slide { width: calc((100% - 48px) / 3.2); }' });
    await page.evaluate(
      `document.querySelector('.so-carousel__list').insertAdjacentHTML('beforeend', '<li class="slide"><a href="#slide-4" class="card"><span class="picture"></span><span class="caption">Caption 4</span></a></li>')`
    );
    await page.focus('a[href="#slide-1"]');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    expect(await settled(page)).toMatchObject({ focused: 'Caption 3', at: 0 });
    await page.close();

    const phone = (await open(390)).page;
    // Clicking the edge that peeks in focuses the link without a focus ring; the link, not the list, decides what happens.
    await phone.evaluate(`document.querySelector('a[href="#slide-2"]').addEventListener('click', (e) => e.preventDefault())`);
    const edge = (await phone.evaluate(
      `(() => { const l = document.querySelector('.so-carousel__list').getBoundingClientRect(); return { x: l.right - 6, y: l.top + 40 }; })()`
    )) as { x: number; y: number };
    await phone.mouse.click(edge.x, edge.y);
    expect(await settled(phone)).toMatchObject({ focused: 'Caption 2', at: 0 });
    await phone.close();
  });

  /** The server's page, opened with scripting turned off. */
  async function scriptless(width: number, dir: string, css = ''): Promise<Page> {
    const server = (await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(await serverScript)}`)) as {
      page: (dir: string) => { head: string; body: string };
    };
    const { head, body } = server.page(dir);
    const page = await browser.newPage({ viewport: { width, height: 800 }, javaScriptEnabled: false });
    await page.setContent(`<!doctype html><html lang="en"><head><style>${CSS}${css}</style>${head}</head><body>${body}</body></html>`);
    return page;
  }

  /** The focused slide's link, whether it shows whole, how the slides are laid out and whether anything scrolls sideways. */
  const focusedSlide = (page: Page) =>
    page.evaluate(`(() => {
      const list = document.querySelector('.so-carousel__list');
      const el = document.activeElement;
      const l = list.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(list);
      return {
        focused: el.querySelector('.caption')?.textContent,
        whole: r.left >= Math.max(l.left, 0) - 1 && r.right <= Math.min(l.right, innerWidth) + 1 && r.top >= Math.max(l.top, 0) - 1 && r.bottom <= Math.min(l.bottom, innerHeight) + 1,
        sideways: list.scrollWidth - list.clientWidth > 1 || document.documentElement.scrollWidth > innerWidth,
        rows: new Set([...list.children].map((li) => Math.round(li.getBoundingClientRect().top))).size,
        overflow: s.overflow,
        direction: s.direction
      };
    })()`);

  /**
   * The designs: Foundation's widths (three in a row on a desktop), a list made a grid in one row, slides wider than a
   * phone, and a list held to a height.
   */
  const thirds = '@media (min-width: 1024px) { .slide { width: calc((100% - 48px) / 3); } }';
  const designs = [
    { design: 'Foundation’s widths', css: thirds, desktopRows: 1 },
    {
      design: 'a grid in one row',
      css: '.track { display: grid; grid-auto-flow: column; grid-auto-columns: 80%; } .slide { width: auto; }',
      desktopRows: 3
    },
    { design: 'slides wider than a phone', css: '.slide { width: 800px; min-width: 500px; }', desktopRows: 3 },
    { design: 'a list of a set height', css: `.track { height: 100px; } ${thirds}`, desktopRows: 1 },
    { design: 'a list of a limited height', css: `.track { max-height: 100px; } ${thirds}`, desktopRows: 1 }
  ];

  for (const { design, css, desktopRows } of designs) {
    it(`shows each focused slide whole with scripting turned off, ${design}, both ways`, async () => {
      for (const direction of ['ltr', 'rtl']) {
        for (const width of [320, 390, 667, 1280]) {
          const at = `${direction} at ${width}px`;
          const page = await scriptless(width, direction, css);
          const shows = (n: number) => ({
            focused: `Caption ${n}`,
            whole: true,
            sideways: false,
            rows: width === 1280 ? desktopRows : 3,
            overflow: 'visible',
            direction
          });
          await page.focus('#before');
          for (const n of [1, 2, 3]) {
            await page.keyboard.press('Tab');
            expect(await focusedSlide(page), at).toEqual(shows(n));
          }
          for (const n of [2, 1]) {
            await page.keyboard.press('Shift+Tab');
            expect(await focusedSlide(page), at).toEqual(shows(n));
          }
          await page.close();
        }
      }
    });
  }

  it('leaves print to its own rules with scripting turned off', async () => {
    const page = await scriptless(390, 'ltr', '.track { height: 100px; }');
    const height = () => page.evaluate(`getComputedStyle(document.querySelector('.so-carousel__list')).height`);
    expect(await height()).not.toBe('100px');
    await page.emulateMedia({ media: 'print' });
    expect(await height()).toBe('100px');
    await page.close();
  });
});
