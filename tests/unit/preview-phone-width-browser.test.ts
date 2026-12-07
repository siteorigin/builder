/**
 * The canvas's page is laid out at the width the editor gives its frame, as on a phone of that width (#4138). Where the
 * computer shows classic scrollbars, the page's own scrollbar took its width from the page: at Phone (390px) the page was
 * laid out at 375px. In the editor's frames the page's scrollbar now takes no room, as a phone's overlay one takes none,
 * from the page's head before anything is drawn and again as the preview bridge starts, and the page still scrolls. Runs
 * the real bridge in real Chromium frames with classic scrollbars.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { generateProject } from '@generator/index';
import { HIDE_FRAME_SCROLLBAR_JS } from '@shared/preview-frame';
import { previewDocument } from '../../src/runtime/dev-plugin';
import { bridge } from './bridge-script';

const installed = existsSync(chromium.executablePath());
const origin = 'http://phone-width.test';

/** A site's own scrollbar styles, each through its own path in the cascade. */
const SITE_BARS: Record<string, string> = {
  thin: 'html { overflow-y: scroll; scrollbar-width: thin !important; scrollbar-gutter: stable; }',
  webkit: 'html { overflow-y: scroll; } ::-webkit-scrollbar { width: 20px; } ::-webkit-scrollbar-thumb { background: #888; }'
};

/**
 * A tall page with a full-width box that names the site's Phone, Tablet and Desktop styles by media query and by
 * container query. With `head`, the editor's head script; with `bridge`, the preview bridge, as the canvas's page has
 * both. `parsed` is the page's width as its own first script, before the bridge, measured it.
 */
function frameHtml(opts: { bridge: boolean; head: boolean; site?: string }): string {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
  ${opts.head ? `<script>${HIDE_FRAME_SCROLLBAR_JS}</script>` : ''}
  <style>
    body { margin: 0; }
    .box { container-type: inline-size; }
    #m::after, #c::after { content: "phone"; }
    @media (min-width: 768px) { #m::after { content: "tablet"; } }
    @media (min-width: 1024px) { #m::after { content: "desktop"; } }
    @container (min-width: 768px) { #c::after { content: "tablet"; } }
    @container (min-width: 1024px) { #c::after { content: "desktop"; } }
    ${(opts.site && SITE_BARS[opts.site]) ?? ''}
  </style></head><body>
    <main data-so-node="n" data-so-ctx="page:p" style="height: 6000px"><div class="box"><p id="m"></p><p id="c"></p></div></main>
    <script>window.parsed = document.documentElement.clientWidth;</script>
    ${opts.bridge ? '<script type="module" src="/bridge.js"></script>' : ''}
  </body></html>`;
}

type Report = { parsed: number; clientWidth: number; innerWidth: number; box: number; media: string; container: string };

describe.skipIf(!installed)('phone preview width (#4138)', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    // Classic scrollbars that take room from the page, as on Windows and Linux, whatever this machine's own setting.
    browser = await chromium.launch({
      ignoreDefaultArgs: ['--hide-scrollbars'],
      args: ['--disable-features=OverlayScrollbar']
    });
    page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.route(`${origin}/**`, (route) => {
      const url = new URL(route.request().url());
      const q = url.searchParams;
      if (url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.pathname === '/frame')
        return route.fulfill({
          contentType: 'text/html',
          body: frameHtml({ bridge: q.get('bridge') !== '0', head: q.get('head') !== '0', site: q.get('site') ?? undefined })
        });
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>canvas</title><body style="margin:0">' });
    });
    await page.goto(`${origin}/`);
  });
  afterAll(async () => {
    await browser?.close();
  });

  /**
   * Opens the frame at `width` under `name` (the editor names its frames `so-…`; a live guest's viewer and a page opened
   * on its own have no such name), drawn at `zoom` as the canvas draws it: a scaled box around a frame at the width
   * field's size. Once its bridge is ready (or, without one, it has loaded) reports how its page is laid out.
   */
  async function open(query: string, width: number, opts: { zoom?: number; name?: string } = {}): Promise<Report> {
    const { zoom = 1, name = 'so-canvas-test' } = opts;
    const bridged = !query.includes('bridge=0');
    // Runs in the browser, so it is passed as text (the Node project has no DOM types).
    return page.evaluate<Report>(`new Promise((done, fail) => {
      document.body.replaceChildren();
      const box = document.createElement('div');
      Object.assign(box.style, { position: 'absolute', left: '0', top: '0', width: '${width}px', height: '700px', transform: 'scale(${zoom})', transformOrigin: '0 0' });
      const frame = document.createElement('iframe');
      if (${JSON.stringify(name)}) frame.name = ${JSON.stringify(name)};
      Object.assign(frame.style, { display: 'block', width: '100%', height: '100%', border: '0' });
      const label = (id) => frame.contentWindow.getComputedStyle(frame.contentDocument.getElementById(id), '::after').content.replace(/"/g, '');
      const report = () => {
        const w = frame.contentWindow;
        const d = frame.contentDocument;
        done({
          parsed: w.parsed,
          clientWidth: d.documentElement.clientWidth,
          innerWidth: w.innerWidth,
          box: d.querySelector('.box').getBoundingClientRect().width,
          media: label('m'),
          container: label('c')
        });
      };
      const settle = () => requestAnimationFrame(() => requestAnimationFrame(report));
      addEventListener('message', function ready(e) {
        if (e.source !== frame.contentWindow || e.data?.type !== 'ready') return;
        removeEventListener('message', ready);
        settle();
      });
      frame.onload = () => { if (!${bridged}) settle(); };
      setTimeout(() => fail(new Error('The frame never said it was ready.')), 8000);
      frame.src = '/frame?' + ${JSON.stringify(query)};
      box.appendChild(frame);
      document.body.appendChild(box);
    })`);
  }

  const phone = (width: number, style = 'phone') => ({ clientWidth: width, innerWidth: width, box: width, media: style, container: style });

  it('lays the page out at the full width of its frame, at every zoom', async () => {
    // The fixture really does lose width to a classic scrollbar outside the editor's rules.
    const bare = await open('bridge=0&head=0', 390);
    expect(bare.clientWidth).toBeLessThan(390);
    for (const zoom of [1, 0.5, 0.75, 2]) {
      expect(await open('', 390, { zoom }), `at ${zoom * 100}%`).toMatchObject({ parsed: 390, ...phone(390) });
    }
    expect(await open('', 320)).toMatchObject(phone(320));
  });

  it('switches Phone, Tablet and Desktop styles at the width the frame is given, by media and container query', async () => {
    // Without the editor's rules a container a page wide was 768px and less at Tablet's edge, and still a phone's.
    expect(await open('bridge=0&head=0', 768)).toMatchObject({ media: 'tablet', container: 'phone' });
    expect(await open('', 767)).toMatchObject(phone(767));
    expect(await open('', 768)).toMatchObject(phone(768, 'tablet'));
    expect(await open('', 1023)).toMatchObject(phone(1023, 'tablet'));
    expect(await open('', 1024)).toMatchObject(phone(1024, 'desktop'));
  });

  it("keeps the full width over a site's own scrollbar styles", async () => {
    for (const site of Object.keys(SITE_BARS)) {
      const bare = await open(`bridge=0&head=0&site=${site}`, 390);
      expect(bare.clientWidth, site).toBeLessThan(390);
      expect(await open(`bridge=0&site=${site}`, 390), `${site}, head`).toMatchObject({ parsed: 390, ...phone(390) });
      expect(await open(`head=0&site=${site}`, 390), `${site}, bridge`).toMatchObject(phone(390));
    }
  });

  it("lays the page out at the frame's width before the bridge starts, and the bridge does so without the head", async () => {
    // The head's script alone: the page's own first script already measures it at the full width.
    expect(await open('bridge=0', 390)).toMatchObject({ parsed: 390, ...phone(390) });
    // The bridge alone, for a page whose head did not say so: full width by the time the editor hears it is ready.
    const late = await open('head=0', 390);
    expect(late.parsed).toBeLessThan(390);
    expect(late).toMatchObject(phone(390));
  });

  it('leaves the scrollbar to a page in a frame the editor did not name (a live guest’s viewer)', async () => {
    const guest = await open('bridge=0', 390, { name: '' });
    expect(guest.parsed).toBeLessThan(390);
    expect(guest.clientWidth).toBeLessThan(390);
    expect((await open('bridge=0', 390, { name: 'preview' })).clientWidth).toBeLessThan(390);
  });

  it('still scrolls by wheel and keyboard', async () => {
    await open('', 390);
    const scrollY = () => page.evaluate<number>(`document.querySelector('iframe').contentWindow.scrollY`);
    await page.mouse.move(200, 300);
    await page.mouse.wheel(0, 400);
    await expect.poll(scrollY).toBeGreaterThan(0);
    await page.evaluate(`document.querySelector('iframe').contentWindow.scrollTo(0, 0)`);
    await expect.poll(scrollY).toBe(0);
    await page.evaluate(`document.querySelector('iframe').contentWindow.focus()`);
    await page.keyboard.press('PageDown');
    await expect.poll(scrollY).toBeGreaterThan(0);
  });
});

describe('where the head script goes (#4138)', () => {
  it("is in the head of the editor's preview pages, and nowhere in the website", () => {
    const state = createStarterState('business', 'Width Studio', false);
    const dev = generateProject(state, { instrument: true });
    expect(dev.get('src/routes/+layout.svelte')).toMatch(
      new RegExp(`<svelte:head>[^]*<script>${HIDE_FRAME_SCROLLBAR_JS.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}</script>[^]*</svelte:head>`)
    );
    const site = generateProject(state);
    expect([...site].filter(([, text]) => text.includes(HIDE_FRAME_SCROLLBAR_JS) || text.includes('scrollbar-width'))).toEqual([]);
    const component = previewDocument('k', 'en');
    expect(component.indexOf(`<script>${HIDE_FRAME_SCROLLBAR_JS}</script>`)).toBeGreaterThan(-1);
    expect(component.indexOf(`<script>${HIDE_FRAME_SCROLLBAR_JS}</script>`)).toBeLessThan(component.indexOf('</head>'));
  });
});
