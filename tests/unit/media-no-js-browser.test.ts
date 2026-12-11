/**
 * The video player and the embed frame before the page's script runs, or without it (#2257): their server-rendered
 * HTML in a real browser offers no button that cannot act and no empty frame, and hydration puts the working
 * controls in their place.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMBED_FRAME_FILE, EMBED_HELPER_FILE, embedFrameSvelte, embedJs } from '@generator/embed';
import { VIDEO_HELPER_FILE, VIDEO_JS, VIDEO_PLAYER_FILE, videoPlayerSvelte } from '@generator/video';
import { generateVisitorTextJs } from '@generator/index';
import { IMAGE_SVELTE } from '@generator/runtime-files';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://site.test';
const GEN = '\0gen:';
const YT = 'dQw4w9WgXcQ';
const WATCH = `https://www.youtube.com/watch?v=${YT}&t=90s`;
const PLAYER = `https://www.youtube-nocookie.com/embed/${YT}?autoplay=1&start=90`;
const BOOKING = 'https://cal.com/harbour-studio/consultation';
const APP_PATHS = "export const asset = (p) => '/' + p; export const resolve = (p) => p; export const base = '';";

const CASES = {
  video: { kind: 'video', props: { url: `https://youtu.be/${YT}?t=90`, title: 'Tour' } },
  pressed: { kind: 'embed', props: { url: BOOKING, title: 'Book a consultation' } },
  atOnce: { kind: 'embed', props: { url: BOOKING, title: 'Book a consultation', clickToLoad: false } },
  short: {
    kind: 'embed',
    props: { url: BOOKING, title: 'Book a free consultation with the harbour studio', clickToLoad: false, size: 'fixed', height: 100 }
  }
} as const;
type Case = keyof typeof CASES;

/** Both helpers as a visitor's site has them, bundled to render on the server or to hydrate in the browser. */
async function bundle(generate: 'server' | 'client'): Promise<string> {
  const text = generateVisitorTextJs(createStarterState('business', 'Test Studio', false));
  const files = new Map<string, string>([
    [VIDEO_PLAYER_FILE, videoPlayerSvelte()],
    [VIDEO_HELPER_FILE, VIDEO_JS],
    [EMBED_FRAME_FILE, embedFrameSvelte()],
    [EMBED_HELPER_FILE, embedJs()],
    ['visitor-text.js', text],
    ['Image.svelte', IMAGE_SVELTE]
  ]);
  const imports = [
    `import Video from ${JSON.stringify(GEN + VIDEO_PLAYER_FILE)};`,
    `import Embed from ${JSON.stringify(GEN + EMBED_FRAME_FILE)};`,
    'const kinds = { video: Video, embed: Embed };'
  ];
  const entry =
    generate === 'server'
      ? [
          "import { render } from 'svelte/server';",
          ...imports,
          'export const renderCase = ({ kind, props }) => render(kinds[kind], { props });'
        ].join('\n')
      : [
          "import { hydrate } from 'svelte';",
          ...imports,
          "window.start = ({ kind, props }) => hydrate(kinds[kind], { target: document.getElementById('app'), props, recover: false });"
        ].join('\n');
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ...(generate === 'server' ? { ssr: { noExternal: true } } : {}),
    plugins: [
      {
        name: 'media',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths') return '\0$app/paths';
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (files.has(path)) return GEN + path;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0$app/paths') return APP_PATHS;
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          const code = path.endsWith('.svelte')
            ? compile(source, { filename: path, generate, runes: true, css: 'injected' }).js.code
            : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: {
      write: false,
      ...(generate === 'server' ? { ssr: true } : {}),
      minify: false,
      rolldownOptions: { input: '\0entry', output: { format: generate === 'server' ? 'esm' : 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The helpers did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the video player and the embed before the page’s script runs', () => {
  let browser: Browser;
  let script: string;
  let dir: string;
  const markup = {} as Record<Case, { head: string; body: string }>;

  beforeAll(async () => {
    const [client, server] = await Promise.all([bundle('client'), bundle('server')]);
    script = client;
    dir = mkdtempSync(join(tmpdir(), 'so-media-no-js-'));
    const file = join(dir, 'server.mjs');
    writeFileSync(file, server);
    const { renderCase } = (await import(pathToFileURL(file).href)) as {
      renderCase: (c: (typeof CASES)[Case]) => { head: string; body: string };
    };
    for (const name of Object.keys(CASES) as Case[]) markup[name] = renderCase(CASES[name]);
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /** A case's server HTML, under a theme that styles links and padding, with every other site's request recorded. */
  async function serve(name: Case, javaScriptEnabled: boolean, body: (page: Page, hosts: string[]) => Promise<void>) {
    const context = await browser.newContext({ javaScriptEnabled, viewport: { width: 800, height: 700 } });
    context.setDefaultTimeout(10_000);
    try {
      const page = await context.newPage();
      const hosts: string[] = [];
      const theme = '<style>a { color: rgb(200, 0, 0); } a:hover { text-decoration: underline; }</style>';
      const html = `<!doctype html><html class="so-js"><head>${theme}${markup[name].head}</head><body><div id="app">${markup[name].body}</div></body></html>`;
      await page.route('**/*', (route) => {
        const url = route.request().url();
        if (url.startsWith(ORIGIN)) return route.fulfill({ contentType: 'text/html', body: html });
        hosts.push(url);
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Elsewhere</title>' });
      });
      await page.goto(`${ORIGIN}/`);
      await body(page, hosts);
    } finally {
      await context.close();
    }
  }

  /** The page's script arrives and hydrates the server HTML. */
  async function start(page: Page, name: Case) {
    await page.addScriptTag({ content: script });
    await page.evaluate(`window.start(${JSON.stringify(CASES[name])})`);
  }

  const videoName = /Play video\s*Tour\s*Loads the player from YouTube/;

  it('links to the video on its host instead of showing a button that does nothing', async () => {
    await serve('video', false, async (page, hosts) => {
      const link = page.getByRole('link', { name: videoName });
      expect(await link.getAttribute('href')).toBe(WATCH);
      expect(await page.getByRole('button').count()).toBe(0);
      expect(await page.locator('iframe').count()).toBe(0);
      // It fills the frame exactly as the button does, in the frame's own colors rather than the theme's links'.
      const frame = (await page.locator('.so-video').boundingBox())!;
      expect(await link.boundingBox()).toEqual(frame);
      await link.hover();
      expect(
        await page.evaluate(
          `(() => { const s = getComputedStyle(document.querySelector('a.so-video__play')); return [s.color, s.textDecorationLine]; })()`
        )
      ).toEqual(['rgb(255, 255, 255)', 'none']);
      expect(hosts).toEqual([]);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await page.waitForURL(WATCH);
      expect(hosts).toEqual([WATCH]);
    });
  });

  it('hands a visitor’s focus from the link to the Play button, which plays in the page', async () => {
    await serve('video', true, async (page, hosts) => {
      await page.keyboard.press('Tab');
      expect(await page.evaluate('document.activeElement?.tagName')).toBe('A');
      await start(page, 'video');
      const button = page.getByRole('button', { name: videoName });
      await expect.poll(() => page.evaluate('document.activeElement?.matches("button.so-video__play")')).toBe(true);
      expect(await button.count()).toBe(1);
      expect(await page.getByRole('link').count()).toBe(0);
      expect(hosts).toEqual([]);
      await page.keyboard.press('Enter');
      await expect.poll(() => page.locator('iframe').getAttribute('src')).toBe(PLAYER);
    });
  });

  it('takes no focus when the visitor is on another link', async () => {
    await serve('video', true, async (page) => {
      await page.evaluate(
        `document.body.insertAdjacentHTML('beforeend', '<a id="other" href="#other">Other</a>'); document.getElementById('other').focus();`
      );
      await start(page, 'video');
      await expect.poll(() => page.getByRole('button').count()).toBe(1);
      await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      expect(await page.evaluate('document.activeElement?.id')).toBe('other');
    });
  });

  it('shows the whole name in the shortest frame on a phone', async () => {
    await serve('short', false, async (page) => {
      await page.setViewportSize({ width: 320, height: 640 });
      const frame = (await page.locator('.so-embed__frame').boundingBox())!;
      const name = (await page.getByText(CASES.short.props.title).boundingBox())!;
      expect(Math.round(frame.height)).toBeLessThanOrEqual(102);
      expect(name.y).toBeGreaterThanOrEqual(frame.y);
      expect(name.y + name.height).toBeLessThanOrEqual(frame.y + frame.height);
    });
  });

  it.each(['pressed', 'short'] as const)('prints the name as tall as its words, over the address of the content (%s)', async (name) => {
    await serve(name, false, async (page) => {
      await page.emulateMedia({ media: 'print' });
      await page.setViewportSize({ width: 320, height: 640 });
      const frame = (await page.locator('.so-embed__frame').boundingBox())!;
      const title = (await page.getByText(CASES[name].props.title).boundingBox())!;
      // As tall as the name itself, whether the placement gives the frame a 16:9 shape or a fixed height.
      expect(Math.abs(frame.height - title.height)).toBeLessThan(2);
      expect(title.y).toBeGreaterThanOrEqual(frame.y);
      expect(title.y + title.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
      expect(
        await page.evaluate(
          `(() => { const s = getComputedStyle(document.querySelector('.so-embed__open'), '::after'); return [s.content, s.display]; })()`
        )
      ).toEqual([`"${BOOKING}"`, 'block']);
    });
  });

  it.each(['pressed', 'atOnce'] as const)('names the embedded content in its frame, over the link to it (%s)', async (name) => {
    await serve(name, false, async (page, hosts) => {
      const frame = page.locator('.so-embed__frame');
      expect(await frame.getByText('Book a consultation').isVisible()).toBe(true);
      expect(await page.getByRole('button').count()).toBe(0);
      expect(await page.locator('iframe').count()).toBe(0);
      expect(await page.getByRole('link').count()).toBe(1);
      expect(await page.getByRole('link', { name: 'Open on cal.com' }).getAttribute('href')).toBe(BOOKING);
      expect(hosts).toEqual([]);
    });
  });

  it('shows the Show button once the page runs', async () => {
    await serve('pressed', true, async (page, hosts) => {
      await start(page, 'pressed');
      await expect.poll(() => page.getByRole('button', { name: /Show content\s*Book a consultation/ }).count()).toBe(1);
      expect(await page.locator('.so-embed__show--waiting').count()).toBe(0);
      expect(hosts).toEqual([]);
    });
  });

  it('frames content that loads at once as soon as the page runs', async () => {
    await serve('atOnce', true, async (page, hosts) => {
      await start(page, 'atOnce');
      await expect.poll(() => page.locator('iframe').getAttribute('src')).toBe(BOOKING);
      expect(await page.locator('.so-embed__show').count()).toBe(0);
      await expect.poll(() => hosts).toEqual([BOOKING]);
    });
  });
});
