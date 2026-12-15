/**
 * A picture in the layout (a shared header or footer) that loads lazily, after the visitor has moved on (#6527). The
 * server writes a site file's address relative to the page it rendered ("./assets/logo.svg" on Home), Svelte keeps
 * that address when the page starts, and a lazy picture resolves it only once it nears the screen. The layout is never
 * drawn again, so a visitor who follows a link to a nested page before scrolling down would ask for the file under that
 * page ("/planning/fees/assets/logo.svg"). The image helper writes the address again in full once the page has started.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { chromium, type Browser } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IMAGE_SVELTE } from '@generator/runtime-files';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://site.test';
const LOGO = 'assets/fold-field-courtyard-138a31b3.svg';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="128"><rect width="512" height="128" fill="teal"/></svg>';

const IMAGE = JSON.stringify('\0image');

const CASES = {
  img: { src: `/${LOGO}`, alt: 'Fold & Field', width: 512, height: 128 },
  picture: {
    src: `/${LOGO}`,
    alt: 'Fold & Field',
    width: 512,
    height: 128,
    srcset: `/${LOGO} 512w`,
    sources: [{ type: 'image/svg+xml', srcset: `/${LOGO} 512w` }]
  }
} as const;
type Case = keyof typeof CASES;

/** The image helper as a site has it: on the server asset() is relative to the page, in the browser from the root. */
async function bundle(generate: 'server' | 'client'): Promise<string> {
  const paths =
    generate === 'server'
      ? "export const asset = (p) => './' + p; export const base = '';"
      : "export const asset = (p) => '/' + p; export const base = '';";
  const entry =
    generate === 'server'
      ? "import { render } from 'svelte/server'; import Image from " +
        IMAGE +
        '; export const renderImage = (image) => render(Image, { props: { image } });'
      : "import { hydrate } from 'svelte'; import Image from " +
        IMAGE +
        "; window.start = (image) => hydrate(Image, { target: document.getElementById('footer'), props: { image }, recover: false });";
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ...(generate === 'server' ? { ssr: { noExternal: true } } : {}),
    plugins: [
      {
        name: 'image',
        enforce: 'pre',
        resolveId(id) {
          if (id === '\0entry' || id === '\0image') return id;
          if (id === '$app/paths') return '\0$app/paths';
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0$app/paths') return paths;
          if (id === '\0image')
            return {
              code: compile(IMAGE_SVELTE, { filename: 'Image.svelte', generate, runes: true, css: 'injected' }).js.code,
              moduleType: 'js'
            };
          return null;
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The image helper did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('a lazy picture in the layout, after the visitor has moved to a nested page', () => {
  let browser: Browser;
  let script: string;
  let dir: string;
  const markup = {} as Record<Case, string>;

  beforeAll(async () => {
    const [client, server] = await Promise.all([bundle('client'), bundle('server')]);
    script = client;
    dir = mkdtempSync(join(tmpdir(), 'so-image-layout-'));
    const file = join(dir, 'server.mjs');
    writeFileSync(file, server);
    const { renderImage } = (await import(pathToFileURL(file).href)) as {
      renderImage: (image: (typeof CASES)[Case]) => { body: string };
    };
    for (const name of Object.keys(CASES) as Case[]) markup[name] = renderImage(CASES[name]).body;
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  for (const name of Object.keys(CASES) as Case[]) {
    it(`loads the site's file from the root, not from under the page moved to (${name})`, async () => {
      // The server's address is relative to Home, as SvelteKit writes it.
      expect(markup[name]).toContain(`./${LOGO}`);
      const context = await browser.newContext({ viewport: { width: 375, height: 700 } });
      context.setDefaultTimeout(10_000);
      try {
        const page = await context.newPage();
        const asked: string[] = [];
        const html = `<!doctype html><html><head></head><body><main style="height: 5000px">Home</main><footer id="footer">${markup[name]}</footer></body></html>`;
        await page.route('**/*', (route) => {
          const url = route.request().url();
          if (url === `${ORIGIN}/`) return route.fulfill({ contentType: 'text/html', body: html });
          asked.push(url);
          if (url === `${ORIGIN}/${LOGO}`) return route.fulfill({ contentType: 'image/svg+xml', body: SVG });
          return route.fulfill({ status: 404, body: '' });
        });
        await page.goto(`${ORIGIN}/`);
        await page.addScriptTag({ content: script });
        await page.evaluate('window.start(' + JSON.stringify(CASES[name]) + ')');
        // Let the started page write its addresses, then follow a link to a nested page as the client router does,
        // leaving the layout's footer where it was, still below the screen.
        await page.evaluate('new Promise((done) => requestAnimationFrame(() => setTimeout(done)))');
        expect(asked).toEqual([]);
        await page.evaluate("history.pushState({}, '', '/planning/fees/')");
        await page.locator('footer img').scrollIntoViewIfNeeded();
        await expect.poll(() => page.evaluate("document.querySelector('footer img').complete")).toBe(true);
        expect(await page.evaluate("document.querySelector('footer img').naturalWidth")).toBe(512);
        expect(await page.evaluate("document.querySelector('footer img').currentSrc")).toBe(`${ORIGIN}/${LOGO}`);
        expect(asked).toEqual([`${ORIGIN}/${LOGO}`]);
      } finally {
        await context.close();
      }
    });
  }
});
