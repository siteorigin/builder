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
import { starterDocument } from '../../src/main/starter-page';
import { bridge } from './bridge-script';

const installed = existsSync(chromium.executablePath());
const origin = 'http://phone-width.test';
/** A name the canvas gives its frame (newSessionId in the editor). */
const CANVAS = 'so-1-2-3';

/** A site's own styles that would give its page a scrollbar, each through its own path in the cascade. */
const SITE: Record<string, string> = {
  // An important rule of the site's own for the root's scrollbar.
  thin: 'html { overflow-y: scroll; scrollbar-width: thin !important; scrollbar-gutter: stable; }',
  // A scrollbar the site draws itself, 20px wide.
  webkit: 'html { overflow-y: scroll; } ::-webkit-scrollbar { width: 20px; } ::-webkit-scrollbar-thumb { background: #888; }',
  // A page whose body scrolls on its own, inside a root that does not.
  body: 'html { overflow: hidden; } body { height: 100vh; overflow-y: auto; }'
};

/**
 * A tall page with a full-width box that names the site's Phone, Tablet and Desktop styles by media query and by
 * container query. With `head`, the editor's head script; with `bridge`, the preview bridge, as the canvas's page has
 * both; with `preview`, it is a component preview, whose bounds the bridge reports as it says it is ready. `parsed` is
 * the page's width as its own first script, before the bridge, measured it.
 */
function frameHtml(opts: { bridge: boolean; head: boolean; preview: boolean; site?: string }): string {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
  ${opts.head ? `<script>${HIDE_FRAME_SCROLLBAR_JS}</script>` : ''}
  ${opts.preview ? `<script>window.__siteoriginPreview = { key: 'k', mounted: true };</script>` : ''}
  <style>
    body { margin: 0; }
    .box { container-type: inline-size; }
    #m::after, #c::after { content: "phone"; }
    @media (min-width: 768px) { #m::after { content: "tablet"; } }
    @media (min-width: 1024px) { #m::after { content: "desktop"; } }
    @container (min-width: 768px) { #c::after { content: "tablet"; } }
    @container (min-width: 1024px) { #c::after { content: "desktop"; } }
    ${(opts.site && SITE[opts.site]) ?? ''}
  </style></head><body>
    <main id="main" data-so-node="n" data-so-ctx="page:p"><div class="box"><p id="m"></p><p id="c"></p></div><div style="height: 6000px"></div></main>
    <script>window.parsed = document.documentElement.clientWidth;</script>
    ${opts.bridge ? '<script type="module" src="/bridge.js"></script>' : ''}
  </body></html>`;
}

type Report = {
  parsed: number;
  clientWidth: number;
  innerWidth: number;
  box: number;
  media: string;
  container: string;
  outer: number;
  bar: string;
  bridged: boolean;
  atReady: number | null;
};

describe.skipIf(!installed)('phone preview width (#4138)', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    // Classic scrollbars that take room from the page, as on Windows and Linux, whatever this machine's own setting.
    browser = await chromium.launch({
      executablePath: chromium.executablePath(),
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
          body: frameHtml({
            bridge: q.get('bridge') !== '0',
            head: q.get('head') !== '0',
            preview: q.has('preview'),
            site: q.get('site') ?? undefined
          })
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
   * field's size. Once its bridge is ready (or, where it says nothing to this page, the frame has loaded) reports how
   * its page is laid out, after `then` (page code run in the frame) when given.
   */
  async function open(query: string, width: number, opts: { zoom?: number; name?: string; then?: string } = {}): Promise<Report> {
    const { zoom = 1, name = CANVAS, then = '' } = opts;
    // The bridge speaks only for a named frame: an unnamed one is reported once it has loaded, the bridge having run.
    const speaks = !query.includes('bridge=0') && !!name;
    // Runs in the browser, so it is passed as text (the Node project has no DOM types).
    return page.evaluate<Report>(`new Promise((done, fail) => {
      document.body.replaceChildren();
      const box = document.createElement('div');
      Object.assign(box.style, { position: 'absolute', left: '0', top: '0', width: '${width}px', height: '700px', transform: 'scale(${zoom})', transformOrigin: '0 0' });
      const frame = document.createElement('iframe');
      if (${JSON.stringify(name)}) frame.name = ${JSON.stringify(name)};
      Object.assign(frame.style, { display: 'block', width: '100%', height: '100%', border: '0' });
      let atReady = null;
      let timer;
      const end = (fn) => {
        clearTimeout(timer);
        removeEventListener('message', ready);
        frame.onload = null;
        fn();
      };
      const report = () => {
        try {
          const w = frame.contentWindow;
          const d = frame.contentDocument;
          ${then}
          const label = (id) => w.getComputedStyle(d.getElementById(id), '::after').content.replace(/"/g, '');
          const result = {
            parsed: w.parsed,
            clientWidth: d.documentElement.clientWidth,
            innerWidth: w.innerWidth,
            box: d.querySelector('.box').getBoundingClientRect().width,
            media: label('m'),
            container: label('c'),
            outer: frame.getBoundingClientRect().width,
            bar: w.getComputedStyle(d.documentElement).scrollbarWidth,
            bridged: w.__siteoriginBridge === true,
            atReady
          };
          end(() => done(result));
        } catch (e) {
          end(() => fail(e));
        }
      };
      const settle = () => requestAnimationFrame(() => requestAnimationFrame(report));
      function ready(e) {
        if (e.source !== frame.contentWindow || e.data?.type !== 'ready') return;
        // The component's bounds as the bridge measured them just before it said it was ready.
        atReady = e.data.payload?.preview?.bounds?.width ?? null;
        settle();
      }
      addEventListener('message', ready);
      frame.onload = () => { if (!${speaks}) settle(); };
      timer = setTimeout(() => end(() => fail(new Error('The frame never said it was ready.'))), 8000);
      frame.src = '/frame?' + ${JSON.stringify(query)};
      box.appendChild(frame);
      document.body.appendChild(box);
    })`);
  }

  /** The page at `width`, laid out at all of it, with the styles of `style`. */
  const full = (width: number, style = 'phone') => ({ clientWidth: width, innerWidth: width, box: width, media: style, container: style });

  it('lays the page out at the full width of its frame, at every zoom', async () => {
    // The fixture really does lose width to a classic scrollbar outside the editor's rules.
    const bare = await open('bridge=0&head=0', 390);
    expect(bare.innerWidth).toBe(390);
    expect(bare.clientWidth).toBeGreaterThan(0);
    expect(bare.clientWidth).toBeLessThan(390);
    for (const zoom of [1, 0.5, 0.75, 2]) {
      const shown = await open('', 390, { zoom });
      expect(shown, `at ${zoom * 100}%`).toMatchObject({ parsed: 390, ...full(390), bar: 'none', bridged: true });
      // The frame is drawn at the zoom, its page laid out at the width field's width all the same.
      expect(shown.outer, `at ${zoom * 100}%`).toBeCloseTo(390 * zoom, 3);
    }
    expect(await open('', 320)).toMatchObject(full(320));
  });

  it('switches Phone, Tablet and Desktop styles at the width the frame is given, by media and container query', async () => {
    // Without the editor's rules a container a page wide was less than 768px at Tablet's edge, and still a phone's.
    expect(await open('bridge=0&head=0', 768)).toMatchObject({ innerWidth: 768, media: 'tablet', container: 'phone' });
    expect(await open('', 767)).toMatchObject(full(767));
    expect(await open('', 768)).toMatchObject(full(768, 'tablet'));
    expect(await open('', 1023)).toMatchObject(full(1023, 'tablet'));
    expect(await open('', 1024)).toMatchObject(full(1024, 'desktop'));
  });

  it("keeps the full width over a site's own important scrollbar rule", async () => {
    const bare = await open('bridge=0&head=0&site=thin', 390);
    expect(bare.bar).toBe('thin');
    expect(bare.clientWidth).toBeLessThan(390);
    expect(await open('bridge=0&site=thin', 390), 'head').toMatchObject({ parsed: 390, ...full(390), bar: 'none' });
    expect(await open('head=0&site=thin', 390), 'bridge').toMatchObject({ ...full(390), bar: 'none' });
  });

  it('keeps the full width over a scrollbar the site draws itself', async () => {
    const bare = await open('bridge=0&head=0&site=webkit', 390);
    expect(bare.clientWidth).toBe(370);
    expect(await open('bridge=0&site=webkit', 390), 'head').toMatchObject({ parsed: 390, ...full(390) });
    expect(await open('head=0&site=webkit', 390), 'bridge').toMatchObject(full(390));
  });

  it('keeps the full width of a page whose body scrolls on its own', async () => {
    expect((await open('bridge=0&head=0&site=body', 390)).box).toBeLessThan(390);
    expect(await open('site=body', 390)).toMatchObject(full(390));
  });

  it("keeps the full width when the site's own code replaces the root's style", async () => {
    // Over the site's own important rule for the root's scrollbar too, with the editor's inline rule gone.
    const replaced = await open('site=thin', 390, { then: "d.documentElement.style.cssText = 'color: red';" });
    expect(replaced).toMatchObject({ ...full(390), bar: 'none' });
  });

  it("lays the page out at the frame's width before the bridge starts, and the bridge does so before it says it is ready", async () => {
    // The head's script alone: the page's own first script already measures it at the full width.
    expect(await open('bridge=0', 390)).toMatchObject({ parsed: 390, ...full(390) });
    // The bridge alone, for a page whose head did not say so: the page it measures as it says it is ready is full width.
    const late = await open('head=0&preview', 390);
    expect(late.parsed).toBeLessThan(390);
    expect(late).toMatchObject({ ...full(390), atReady: 390 });
  });

  it('leaves the scrollbar to a page in a frame the editor did not name (a live guest’s viewer, a site’s own name)', async () => {
    for (const name of ['', 'preview', 'x-so-guest']) {
      const guest = await open('', 390, { name });
      expect(guest.bridged, `named ${JSON.stringify(name)}`).toBe(true);
      expect(guest.parsed, `named ${JSON.stringify(name)}`).toBeLessThan(390);
      expect(guest.clientWidth, `named ${JSON.stringify(name)}`).toBeLessThan(390);
      expect(guest.bar, `named ${JSON.stringify(name)}`).toBe('auto');
    }
  });

  it('still scrolls by wheel', async () => {
    await open('', 390);
    const scrollY = () => page.evaluate<number>(`document.querySelector('iframe').contentWindow.scrollY`);
    expect(await scrollY()).toBe(0);
    const at = await page.evaluate<{ x: number; y: number }>(
      `(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`
    );
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, 400);
    await expect.poll(scrollY).toBeGreaterThan(0);
  });

  it('still scrolls by keyboard', async () => {
    await open('', 390);
    const scrollY = () => page.evaluate<number>(`document.querySelector('iframe').contentWindow.scrollY`);
    expect(await scrollY()).toBe(0);
    await page.evaluate(`document.querySelector('iframe').contentWindow.focus()`);
    expect(await page.evaluate<boolean>(`document.querySelector('iframe').contentDocument.hasFocus()`)).toBe(true);
    await page.keyboard.press('PageDown');
    await expect.poll(scrollY).toBeGreaterThan(0);
  });
});

describe('where the head script goes (#4138)', () => {
  /** Where the script stands in a document, and where its head ends. */
  const placed = (html: string) => ({ at: html.indexOf(`<script>${HIDE_FRAME_SCROLLBAR_JS}</script>`), head: html.indexOf('</head>') });

  it("is in the head of the editor's preview pages, and nowhere in the website", () => {
    const state = createStarterState('business', 'Width Studio', false);
    const layout = generateProject(state, { instrument: true }).get('src/routes/+layout.svelte') ?? '';
    const head = layout.slice(layout.indexOf('<svelte:head>'), layout.indexOf('</svelte:head>'));
    expect(head).toContain(`\n\t<script>${HIDE_FRAME_SCROLLBAR_JS}</script>\n`);
    const site = generateProject(state);
    expect(
      [...site].filter(([, text]) => text.includes(HIDE_FRAME_SCROLLBAR_JS) || text.includes('setProperty("scrollbar-width"'))
    ).toEqual([]);
    for (const doc of [
      previewDocument('k', 'en'),
      starterDocument('<html><head>%sveltekit.head%</head><body>%sveltekit.body%</body></html>', {})
    ]) {
      const { at, head: end } = placed(doc);
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(end);
    }
  });
});
