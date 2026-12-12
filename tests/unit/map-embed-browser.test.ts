/**
 * The map and the embed frame as a visitor uses them, in a real browser (#1933): nothing loads from the provider
 * until Show is pressed, unless an embed's placement loads it at once; the directions link is there before anything
 * loads; focus moves into the frame. The editor's map shows only in Preview and the way back to Edit closes it; the
 * editor's embed never loads.
 */
import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import { compile } from 'svelte/compiler';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAP_FRAME_FILE, MAP_HELPER_FILE, MAP_JS, mapFrameSvelte } from '@generator/map';
import { EMBED_FRAME_FILE, EMBED_HELPER_FILE, embedFrameSvelte, embedJs } from '@generator/embed';
import { generateVisitorTextJs } from '@generator/index';
import { createStarterState } from '@catalogue/starters';
import { EMBED_SANDBOX, EMBED_SANDBOX_OWN_SITE } from '@shared/embed';
import { mapDirectionsUrl, mapFrameUrl, readMap } from '@shared/map';
import { applyOperations } from '@pipeline/apply';
import { siteWidgets } from '@engine/widgets';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'https://map.test';
const SESSION = 'so-test';
const GEN = '\0gen:';
const PLACE = { provider: 'openstreetmap', latitude: '51.4545', longitude: '-2.5879', address: '12 Harbour Street' };
const MAP = mapFrameUrl(readMap(PLACE)!);
const BOOKING = 'https://cal.com/harbour-studio/consultation';
const WIDGET_SCRIPT = 'https://assets.calendly.com/assets/external/widget.js';
const WIDGET = `<div class="calendly-inline-widget" data-url="https://calendly.com/harbour-studio" style="min-width:320px;height:700px;"></div> <script type="text/javascript" src="${WIDGET_SCRIPT}" async></script>`;
/** A site that asks visitors for consent, with the widget placed on its home page (#5511). */
function widgetSite() {
  const s = createStarterState('business', 'Test Studio', false);
  return applyOperations(s, [
    { type: 'site.update', privacyConsent: true },
    {
      type: 'node.insert',
      owner: { kind: 'page', id: s.site.homePageId },
      parentId: null,
      componentId: 'block.embed',
      props: { url: WIDGET, title: 'Book a call' }
    }
  ]).state;
}

const HARNESS = `<script>
	import CleanMap from './clean/${MAP_FRAME_FILE}';
	import DevMap from './dev/${MAP_FRAME_FILE}';
	import CleanEmbed from './clean/${EMBED_FRAME_FILE}';
	import DevEmbed from './dev/${EMBED_FRAME_FILE}';
	let { kind = 'map', variant = 'clean', ...first } = $props();
	let props = $state(first);
	window.setProps = (next) => (props = { ...props, ...next });
</script>

{#if kind === 'map'}{#if variant === 'dev'}<DevMap {...props} />{:else}<CleanMap {...props} />{/if}
{:else if variant === 'dev'}<DevEmbed {...props} />{:else}<CleanEmbed {...props} />{/if}
`;

async function bundle(): Promise<string> {
  // The site's words, the consent banner's and a widget's waiting note among them, and its reader, which knows the widget.
  const site = widgetSite();
  const text = generateVisitorTextJs(site);
  const reader = embedJs(siteWidgets(site), true);
  const files = new Map<string, string>([['Harness.svelte', HARNESS]]);
  for (const v of ['clean', 'dev'] as const) {
    files.set(`${v}/${MAP_FRAME_FILE}`, mapFrameSvelte(v === 'dev'));
    files.set(`${v}/${MAP_HELPER_FILE}`, MAP_JS);
    files.set(`${v}/${EMBED_FRAME_FILE}`, embedFrameSvelte(v === 'dev'));
    files.set(`${v}/${EMBED_HELPER_FILE}`, reader);
    files.set(`${v}/visitor-text.js`, text);
  }
  const entry = [
    "import { mount } from 'svelte';",
    `import Harness from ${JSON.stringify(GEN + 'Harness.svelte')};`,
    "window.mountFrame = (props) => mount(Harness, { target: document.getElementById('app'), props });"
  ].join('\n');
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'frames',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (files.has(path)) return GEN + path;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          const code = path.endsWith('.svelte')
            ? compile(source, { filename: path, generate: 'client', runes: true, css: 'injected' }).js.code
            : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The frames did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the map and embed frames in a browser', () => {
  let browser: Browser;
  let script: string;
  beforeAll(async () => {
    script = await bundle();
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  interface Opened {
    page: Page;
    site: Frame;
    /** Every request made anywhere but the test's own origin. */
    hosts: string[];
  }

  async function open(props: Record<string, unknown>, opts: { editor?: boolean; before?: string } = {}): Promise<Opened> {
    const page = await browser.newPage();
    const hosts: string[] = [];
    const site = `<!doctype html><html><head></head><body><div id="app"></div></body></html>`;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === ORIGIN) {
        if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script });
        if (url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
        if (url.pathname === '/site') return route.fulfill({ contentType: 'text/html', body: site });
        return route.fulfill({
          contentType: 'text/html',
          body: opts.editor
            ? `<!doctype html><iframe name="${SESSION}" src="/site" style="width:800px;height:600px;border:0"></iframe>`
            : site
        });
      }
      hosts.push(route.request().url());
      // A widget's script says it ran; anything else is a provider's page.
      if (url.pathname.endsWith('.js'))
        return route.fulfill({ contentType: 'text/javascript', body: 'window.__widgetRan = (window.__widgetRan || 0) + 1;' });
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Provider</title><button>Inside</button>' });
    });
    await page.goto(`${ORIGIN}/`);
    let frame = page.mainFrame();
    if (opts.editor) {
      await expect.poll(() => page.frame({ name: SESSION })?.url()).toBe(`${ORIGIN}/site`);
      frame = page.frame({ name: SESSION })!;
      await frame.waitForLoadState();
    }
    await frame.addScriptTag({ url: '/app.js', type: 'module' });
    await frame.waitForFunction('typeof window.mountFrame === "function"');
    if (opts.before) await frame.evaluate(opts.before);
    await frame.evaluate(`window.mountFrame(${JSON.stringify(props)})`);
    if (opts.editor) {
      await frame.addScriptTag({ url: '/bridge.js', type: 'module' });
      await frame.waitForFunction('window.__siteoriginBridge === true && document.documentElement.hasAttribute("data-so-editing")');
    }
    return { page, site: frame, hosts };
  }

  async function mode({ page, site }: Opened, to: 'edit' | 'preview') {
    await page.evaluate(
      `document.querySelector('iframe').contentWindow.postMessage(${JSON.stringify({ protocolVersion: 1, sessionId: SESSION, type: 'mode', payload: { mode: to } })}, '*')`
    );
    await site.waitForFunction(`document.documentElement.hasAttribute('data-so-editing') === ${to === 'edit'}`);
  }

  const frames = (site: Frame) => site.locator('iframe').count();
  const settle = (site: Frame) => site.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');

  it('shows the map only on a press, with directions before it and focus moved into it', async () => {
    const { page, site, hosts } = await open({ kind: 'map', ...PLACE, title: 'Our studio' });
    try {
      const directions = site.getByRole('link', { name: 'Get directions' });
      expect(await directions.getAttribute('href')).toBe(mapDirectionsUrl(readMap(PLACE)!));
      expect(await site.getByText('12 Harbour Street').count()).toBe(1);
      const button = site.getByRole('button', { name: /Show map\s*Our studio\s*Loads the map from OpenStreetMap/ });
      await button.focus();
      await settle(site);
      expect(await frames(site)).toBe(0);
      expect(hosts).toEqual([]);
      await page.keyboard.press('Enter');
      await expect.poll(() => frames(site)).toBe(1);
      expect(await site.locator('iframe').getAttribute('src')).toBe(MAP);
      expect(await site.locator('iframe').getAttribute('title')).toBe('Our studio');
      await expect.poll(() => site.evaluate('document.activeElement?.tagName')).toBe('IFRAME');
      await expect.poll(() => hosts).toEqual([MAP]);
      // Another place shows its own button again, and going back never loads the first unasked.
      await site.evaluate(`window.setProps({ latitude: '48.8566', longitude: '2.3522' })`);
      await expect.poll(() => frames(site)).toBe(0);
      await site.evaluate(`window.setProps({ latitude: '51.4545', longitude: '-2.5879' })`);
      await settle(site);
      expect(await frames(site)).toBe(0);
      expect(hosts).toEqual([MAP]);
    } finally {
      await page.close();
    }
  });

  /** The address a link prints after itself: nothing on screen. */
  const printedAddress = (site: Frame, link: string) =>
    site.evaluate<Record<string, string>>(
      `(() => { const s = getComputedStyle(document.querySelector('${link}'), '::after'); return { content: s.content, display: s.display, textTransform: s.textTransform, whiteSpace: s.whiteSpace }; })()`
    );

  it('prints an unpressed button as the content’s name and address, and a shown frame at its own size', async () => {
    const cases = [
      {
        props: { kind: 'map', ...PLACE, title: 'Our studio' },
        root: 'map',
        link: '.so-map__directions',
        href: mapDirectionsUrl(readMap(PLACE)!)
      },
      { props: { kind: 'embed', url: BOOKING, title: 'Our studio' }, root: 'embed', link: '.so-embed__open', href: BOOKING },
      {
        props: { kind: 'embed', url: BOOKING, title: 'Our studio', size: 'fixed', height: 650 },
        root: 'embed',
        link: '.so-embed__open',
        href: BOOKING,
        fixed: 650
      }
    ];
    for (const { props, root, link, href, fixed } of cases) {
      const { page, site, hosts } = await open(props);
      try {
        const frame = site.locator(`.so-${root}__frame`);
        const height = async () => (await frame.boundingBox())!.height;
        const onScreen = await height();
        expect(onScreen).toBeGreaterThan(200);
        if (fixed) expect(Math.round(onScreen)).toBe(fixed);
        expect((await printedAddress(site, link)).content).toBe('none');
        // A theme's capitals and unbroken lines would spoil an address typed from paper.
        await site.addStyleTag({ content: '#app { text-transform: uppercase; white-space: nowrap; }' });
        await page.emulateMedia({ media: 'print' });
        const title = (await site.locator(`.so-${root}__title`).boundingBox())!;
        expect(Math.abs((await height()) - title.height)).toBeLessThan(2);
        expect(await site.locator(`.so-${root}__title`).isVisible()).toBe(true);
        for (const part of ['icon', 'label', 'note']) expect(await site.locator(`.so-${root}__${part}`).isVisible()).toBe(false);
        expect(await printedAddress(site, link)).toEqual({
          content: `"${href}"`,
          display: 'block',
          textTransform: 'none',
          whiteSpace: 'normal'
        });
        if (root === 'map') expect(await site.getByText(PLACE.address).isVisible()).toBe(true);
        expect(hosts).toEqual([]);
        // Content the visitor chose to show prints in its frame.
        await page.emulateMedia({ media: 'screen' });
        expect(await height()).toBe(onScreen);
        await site.getByRole('button').click();
        await expect.poll(() => frames(site)).toBe(1);
        await site.frameLocator('iframe').getByRole('button', { name: 'Inside' }).waitFor();
        const shown = await site.locator('iframe').boundingBox();
        await page.emulateMedia({ media: 'print' });
        expect(await site.locator('iframe').isVisible()).toBe(true);
        expect(await site.locator('iframe').boundingBox()).toEqual(shown);
        expect(await height()).toBe(onScreen);
      } finally {
        await page.close();
      }
    }
  });

  it('sizes the map and embed frames by the frame’s own class, before and after they load, else as the placement chose (#5626)', async () => {
    // A theme's rules on the class it passes (two classes, as its scoped styles weigh), and a placement's override (the
    // class three times, important, as the site stylesheet writes a code part's), loaded after the helpers' own styles.
    const CSS = `.t-ratio.t-ratio { aspect-ratio: 3 / 1; }
      .t-height.t-height.t-height { height: 300px !important; }
      .t-short.t-short { height: 60px; }
      .t-outer.t-outer { outline: 1px solid red; }
      .t-squeeze.t-squeeze { height: 100px; overflow: hidden; }`;
    const at = (width: number) =>
      `document.head.insertAdjacentHTML('beforeend', ${JSON.stringify(`<style>#app { width: ${width}px; }</style>`)});`;
    const MAP_480 = (478 * 10) / 16 + 2;
    const cases: Array<{ props: Record<string, unknown>; width: number; height: number; fallback?: number; dev?: boolean }> = [
      // Nothing on the frame: the map's 16:10 over its content width, never under 220px, and the embed's own size.
      { props: { kind: 'map', ...PLACE }, width: 480, height: MAP_480 },
      { props: { kind: 'map', ...PLACE }, width: 240, height: 222 },
      { props: { kind: 'embed', url: BOOKING }, width: 480, height: 270 },
      { props: { kind: 'embed', url: BOOKING, size: '4:3' }, width: 480, height: 360 },
      { props: { kind: 'embed', url: BOOKING, size: 'fixed', height: 650 }, width: 480, height: 650 },
      { props: { kind: 'embed', url: BOOKING, size: '16:9' }, width: 120, height: 100 },
      // A class that sizes nothing leaves the helper's size, and a short outer box never squeezes the frame.
      { props: { kind: 'map', ...PLACE, frameClass: 't-outer' }, width: 480, height: MAP_480, fallback: MAP_480 },
      { props: { kind: 'embed', url: BOOKING, size: 'fixed', height: 650, frameClass: 't-outer' }, width: 480, height: 650, fallback: 650 },
      { props: { kind: 'map', ...PLACE, class: 't-squeeze' }, width: 480, height: MAP_480 },
      { props: { kind: 'embed', url: BOOKING, size: 'fixed', height: 650, class: 't-squeeze' }, width: 480, height: 650 },
      // A shape or height on the frame wins over the helper's, under its floors too.
      { props: { kind: 'map', ...PLACE, frameClass: 't-ratio', class: 't-outer' }, width: 480, height: 160, fallback: MAP_480 },
      { props: { kind: 'map', ...PLACE, frameClass: 't-ratio' }, width: 240, height: 80, fallback: 222 },
      { props: { kind: 'map', ...PLACE, frameClass: 't-height' }, width: 240, height: 300, fallback: 222 },
      { props: { kind: 'map', ...PLACE, frameClass: 't-short' }, width: 480, height: 60, fallback: MAP_480 },
      { props: { kind: 'embed', url: BOOKING, size: 'fixed', height: 650, frameClass: 't-ratio' }, width: 240, height: 80, fallback: 650 },
      { props: { kind: 'embed', url: BOOKING, size: '4:3', frameClass: 't-ratio' }, width: 480, height: 160, fallback: 360 },
      { props: { kind: 'embed', url: BOOKING, size: '16:9', frameClass: 't-height' }, width: 480, height: 300, fallback: 270 },
      { props: { kind: 'embed', url: BOOKING, size: 'fixed', height: 650, frameClass: 't-short' }, width: 480, height: 60, fallback: 650 },
      { props: { kind: 'embed', url: BOOKING, size: 'fixed', height: 650, frameClass: 't-ratio' }, width: 480, height: 160, dev: true },
      { props: { kind: 'map', ...PLACE, frameClass: 't-ratio' }, width: 480, height: 160, dev: true }
    ];
    for (const { props, width, height, fallback, dev } of cases) {
      const label = `${JSON.stringify(props)} at ${width}px${dev ? ' in the editor' : ''}`;
      const { page, site } = await open({ ...props, ...(dev ? { variant: 'dev' } : {}) }, { before: at(width) });
      try {
        await site.addStyleTag({ content: CSS });
        const root = props.kind as string;
        const frame = site.locator(`.so-${root}__frame`);
        const box = async () => (await frame.boundingBox())!;
        await settle(site);
        expect(Math.abs((await box()).height - height), label).toBeLessThan(1);
        if (props.frameClass) expect((await frame.getAttribute('class'))!.split(/\s+/), label).toContain(props.frameClass as string);
        // The outer class stays on the box that holds the links too.
        if (props.class) expect(await site.locator(`.so-${root}.${props.class as string} > .so-${root}__frame`).count(), label).toBe(1);
        // What the frame shows fills it, its words in the middle where they fit, else from its top and scrolling.
        const shows = (await site.locator(`.so-${root}__show`).boundingBox())!;
        const outer = await box();
        expect(Math.abs(shows.height - (outer.height - 2)), label).toBeLessThan(1);
        const gaps = await site.evaluate<{ fits: boolean; above: number; below: number; overflow: string }>(
          `(() => { const b = document.querySelector('.so-${root}__show'); const r = b.getBoundingClientRect(); const shown = [...b.children].filter((c) => c.getClientRects().length); const first = shown[0].getBoundingClientRect(); const last = shown.at(-1).getBoundingClientRect(); return { fits: b.scrollHeight <= b.clientHeight, above: first.top - r.top, below: r.bottom - last.bottom, overflow: getComputedStyle(b).overflowY }; })()`
        );
        if (gaps.fits) expect(Math.abs(gaps.above - gaps.below), label).toBeLessThan(2);
        else {
          expect(gaps.above, label).toBeGreaterThanOrEqual(0);
          expect(gaps.above, label).toBeLessThan(20);
          expect(gaps.overflow, label).toBe('auto');
        }
        if (dev) continue;
        // Printed unpressed, a sized frame is only as tall as the content's name, as a frame of the helper's own size is.
        await page.emulateMedia({ media: 'print' });
        const title = (await site.locator(`.so-${root}__title`).boundingBox())!;
        expect(Math.abs((await box()).height - title.height), label).toBeLessThan(2);
        await page.emulateMedia({ media: 'screen' });
        // Loaded, the content fills the same frame, which keeps its size.
        await site.locator(`.so-${root}__show`).click();
        await expect.poll(() => frames(site), { message: label }).toBe(1);
        await site.frameLocator('iframe').getByRole('button', { name: 'Inside' }).waitFor();
        const fills = async (h: number) => {
          const f = await box();
          const loaded = (await site.locator('iframe').boundingBox())!;
          expect(Math.abs(f.height - h), label).toBeLessThan(1);
          for (const [a, b] of [
            [loaded.x, f.x + 1],
            [loaded.y, f.y + 1],
            [loaded.width, f.width - 2],
            [loaded.height, f.height - 2]
          ])
            expect(Math.abs(a - b), label).toBeLessThan(1);
        };
        await fills(height);
        // Taken off, the frame is the helper's size again, with the content still in it, and follows the placement.
        if (fallback !== undefined) {
          await site.evaluate(`window.setProps({ frameClass: '' })`);
          await settle(site);
          await fills(fallback);
          expect(await frames(site), label).toBe(1);
          if (root === 'embed') {
            await site.evaluate(`window.setProps({ size: '1:1' })`);
            await settle(site);
            await fills(width);
          }
        }
      } finally {
        await page.close();
      }
    }
  });

  it('lets the map grow taller for large text when nothing sizes its frame', async () => {
    const { page, site } = await open(
      { kind: 'map', ...PLACE, title: 'Our studio on Harbour Street, by the old swing bridge' },
      {
        before: `document.head.insertAdjacentHTML('beforeend', '<style>#app { width: 240px; font-size: 40px; }</style>')`
      }
    );
    try {
      await settle(site);
      const frame = (await site.locator('.so-map__frame').boundingBox())!;
      const scroll = await site.evaluate<{ client: number; scroll: number }>(
        `(() => { const b = document.querySelector('.so-map__show'); return { client: b.clientHeight, scroll: b.scrollHeight }; })()`
      );
      expect(frame.height).toBeGreaterThan(400);
      expect(scroll.scroll).toBeLessThanOrEqual(scroll.client);
    } finally {
      await page.close();
    }
  });

  it('keeps the Loads from line inside a short fixed-height embed, and the icon in a tall one', async () => {
    for (const [height, icon] of [
      [152, false],
      [100, false],
      [400, true]
    ] as const) {
      const { page, site } = await open({ kind: 'embed', url: BOOKING, title: 'Our studio', size: 'fixed', height });
      try {
        const frame = (await site.locator('.so-embed__frame').boundingBox())!;
        expect(Math.round(frame.height)).toBe(height);
        const note = (await site.locator('.so-embed__note').boundingBox())!;
        const label = (await site.locator('.so-embed__label').boundingBox())!;
        // The frame's border is inside its box: everything must sit within it.
        expect(label.y).toBeGreaterThanOrEqual(frame.y);
        expect(note.y + note.height).toBeLessThanOrEqual(frame.y + frame.height - 1);
        expect(await site.locator('.so-embed__icon').isVisible()).toBe(icon);
      } finally {
        await page.close();
      }
    }
  });

  it('loads a widget the author placed only once the visitor accepts, and on a press unless it loads at once (#5511)', async () => {
    for (const clickToLoad of [false, true]) {
      const { page, site, hosts } = await open({ kind: 'embed', url: WIDGET, title: 'Book a call', clickToLoad });
      try {
        await settle(site);
        expect(await site.locator('.so-embed__widget').count()).toBe(0);
        expect(await site.locator('button[data-so-consent="open"]').textContent()).toBe('Privacy settings');
        expect(await site.getByText('This content loads from assets.calendly.com.', { exact: false }).count()).toBe(1);
        // A widget has no page of its own to link to.
        expect(await site.locator('.so-embed__open').count()).toBe(0);
        expect(hosts).toEqual([]);
        await site.evaluate(
          `document.documentElement.setAttribute('data-so-consent-choice', 'accept'); document.dispatchEvent(new Event('so-consent-choice'))`
        );
        if (clickToLoad) {
          const show = site.getByRole('button', { name: /Show content\s*Book a call/ });
          await show.waitFor();
          await settle(site);
          expect(hosts).toEqual([]);
          await show.click();
        }
        const mount = site.locator('.so-embed__widget .calendly-inline-widget');
        await expect.poll(() => mount.count()).toBe(1);
        expect(await mount.getAttribute('data-url')).toBe('https://calendly.com/harbour-studio');
        expect(await mount.getAttribute('style')).toBe('min-width: 320px; height: 700px');
        expect(await site.locator('.so-embed__widget script').getAttribute('src')).toBe(WIDGET_SCRIPT);
        await expect.poll(() => hosts).toEqual([WIDGET_SCRIPT]);
        await expect.poll(() => site.evaluate('window.__widgetRan')).toBe(1);
        if (clickToLoad)
          await expect.poll(() => site.evaluate(`!!document.activeElement?.classList.contains('so-embed__widget')`)).toBe(true);
      } finally {
        await page.close();
      }
    }
    // A visitor who accepted on an earlier page gets the widget at once, with no banner in its place.
    const accepted = await open(
      { kind: 'embed', url: WIDGET, title: 'Book a call', clickToLoad: false },
      { before: `document.documentElement.setAttribute('data-so-consent-choice', 'accept')` }
    );
    try {
      await expect.poll(() => accepted.site.locator('.so-embed__widget .calendly-inline-widget').count()).toBe(1);
      expect(await accepted.site.locator('[data-so-consent="open"]').count()).toBe(0);
      await expect.poll(() => accepted.site.evaluate('window.__widgetRan')).toBe(1);
    } finally {
      await accepted.page.close();
    }
    // The editor's frame says where the widget's scripts load from, and runs none of them.
    const { page, site, hosts } = await open({ kind: 'embed', variant: 'dev', url: WIDGET, title: 'Book a call', clickToLoad: false });
    try {
      await site.evaluate(
        `document.documentElement.setAttribute('data-so-consent-choice', 'accept'); document.dispatchEvent(new Event('so-consent-choice'))`
      );
      await settle(site);
      expect(await site.getByText('A widget that loads from assets.calendly.com on your published site.', { exact: false }).count()).toBe(
        1
      );
      expect(await site.locator('.so-embed script, .calendly-inline-widget').count()).toBe(0);
      expect(hosts).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('frames embedded content sandboxed on a press, or at once when the placement says so', async () => {
    const pressed = await open({ kind: 'embed', url: BOOKING, title: 'Book a consultation' });
    try {
      await settle(pressed.site);
      expect(await frames(pressed.site)).toBe(0);
      expect(await pressed.site.getByRole('link', { name: 'Open on cal.com' }).getAttribute('href')).toBe(BOOKING);
      await pressed.site.getByRole('button', { name: /Show content\s*Book a consultation\s*Loads from cal\.com/ }).click();
      await expect.poll(() => frames(pressed.site)).toBe(1);
      const frame = pressed.site.locator('iframe');
      expect(await frame.getAttribute('src')).toBe(BOOKING);
      expect(await frame.getAttribute('sandbox')).toBe(EMBED_SANDBOX);
      await expect.poll(() => pressed.hosts).toEqual([BOOKING]);
    } finally {
      await pressed.page.close();
    }
    const atOnce = await open({ kind: 'embed', url: BOOKING, title: 'Book', clickToLoad: false, size: 'fixed', height: 650 });
    try {
      await expect.poll(() => frames(atOnce.site)).toBe(1);
      expect(await atOnce.site.getByRole('button').count()).toBe(0);
      expect(Math.round((await atOnce.site.locator('.so-embed__frame').boundingBox())!.height)).toBe(650);
    } finally {
      await atOnce.page.close();
    }
  });

  it('frames a pasted Spotify track page as Spotify’s player, which Spotify lets other sites frame', async () => {
    const player = 'https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC';
    const spotify = await open({ kind: 'embed', url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc123', title: 'Song' });
    try {
      await settle(spotify.site);
      await spotify.site.getByRole('button', { name: /Show content\s*Song\s*Loads from open\.spotify\.com/ }).click();
      await expect.poll(() => frames(spotify.site)).toBe(1);
      expect(await spotify.site.locator('iframe').getAttribute('src')).toBe(player);
      await expect.poll(() => spotify.hosts).toEqual([player]);
    } finally {
      await spotify.page.close();
    }
  });

  it('gives content from the page’s own site no origin of its own, so it cannot reach the page', async () => {
    const own = await open({ kind: 'embed', url: `${ORIGIN}/booking/`, title: 'Book', clickToLoad: false });
    try {
      await expect.poll(() => frames(own.site)).toBe(1);
      expect(await own.site.locator('iframe').getAttribute('sandbox')).toBe(EMBED_SANDBOX_OWN_SITE);
      expect(EMBED_SANDBOX_OWN_SITE.split(' ')).not.toContain('allow-same-origin');
    } finally {
      await own.page.close();
    }
  });

  it('in the editor, shows a map only in Preview and closes it in Edit, and never loads embedded content', async () => {
    const map = await open({ kind: 'map', variant: 'dev', ...PLACE }, { editor: true });
    try {
      const button = map.site.locator('.so-map__show');
      await button.click({ force: true });
      await settle(map.site);
      expect(await frames(map.site)).toBe(0);
      await mode(map, 'preview');
      await button.click();
      await expect.poll(() => frames(map.site)).toBe(1);
      await mode(map, 'edit');
      await expect.poll(() => frames(map.site)).toBe(0);
    } finally {
      await map.page.close();
    }
    const embed = await open({ kind: 'embed', variant: 'dev', url: BOOKING, title: 'Book', clickToLoad: false }, { editor: true });
    try {
      await mode(embed, 'preview');
      await settle(embed.site);
      expect(await frames(embed.site)).toBe(0);
      expect(await embed.site.getByText(/Loads from cal\.com on your published site/).count()).toBe(1);
      expect(embed.hosts).toEqual([]);
      // Printed from the editor, the label is the content's only name, so it stays.
      await embed.page.emulateMedia({ media: 'print' });
      const label = (await embed.site.locator('.so-embed__label').boundingBox())!;
      expect(Math.abs((await embed.site.locator('.so-embed__frame').boundingBox())!.height - label.height)).toBeLessThan(2);
      expect(await embed.site.locator('.so-embed__note').isVisible()).toBe(false);
    } finally {
      await embed.page.close();
    }
  });
});
