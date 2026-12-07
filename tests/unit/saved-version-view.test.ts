/**
 * Looking at a saved version's pages before restoring it (#4062): a page of the version made, from the version's own
 * documents alone, into the files of an isolated preview (the page's own module, the header and footer it shows, the
 * library they import and every stylesheet of the saved site), the media it shows kept as saved, and the preview
 * server answering the page's requests for those media from the saved bytes, only for the preview that asks.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import {
  PREVIEW_COMPONENT_STYLES,
  PREVIEW_MEDIA_DIR,
  PREVIEW_META,
  PREVIEW_MODULE,
  PREVIEW_PAGE_STYLES,
  PREVIEW_SITE_STYLES,
  SAVED_PAGE_STYLES
} from '@shared/component-preview';
import { savedVersionFirstPage, savedVersionPages } from '@shared/version-review';
import { generateComponentPreview, generateSavedPagePreview, relativeImports, rootedUrls } from '@generator/preview';
import { generateLibrary, generatePage, generateSiteCss, pageFile } from '@generator/index';
import { devPlugin, savedMediaRequest } from '@runtime/dev-plugin';
import { referencedMedia, writeComponentPreview } from '../../src/main/runtime/component-preview';

const business = () => createStarterState('business', 'Saved Studio', false);

function saved(state: ProjectState, pageId: string) {
  const out = generateSavedPagePreview(state, pageId);
  if ('error' in out) throw new Error(out.error);
  return out;
}

describe('a saved version’s page as its view shows it', () => {
  it('places the page’s own module between the header and footer it shows, as the site’s layout does', () => {
    const state = business();
    const home = state.site.homePageId;
    const before = JSON.stringify(state);
    const { files, title } = saved(state, home);
    expect(title).toBe(state.pages[home].title);
    // The page's own module, made as the site makes it, at the page's own path so its imports resolve as there.
    expect(files.get(pageFile(state.pages[home]))).toBe(generatePage(state, state.pages[home], { instrument: true }));
    const view = files.get(PREVIEW_MODULE)!;
    expect(view).toContain(`import SoSavedPage from "../../../routes/+page.svelte";`);
    // In the structure the layout gives a page, so the site's styles find it: body > div > main#main, the footer after.
    expect(view).toMatch(
      /<div style="display: contents">[\s\S]*shell:header[\s\S]*<main id="main">\n\t<SoSavedPage \/>\n<\/main>[\s\S]*shell:footer[\s\S]*<\/div>/
    );
    for (const [path, text] of [
      [PREVIEW_MODULE, view],
      [pageFile(state.pages[home]), files.get(pageFile(state.pages[home]))!]
    ])
      expect(() => compile(text, { generate: 'client', filename: path.split('/').pop() })).not.toThrow();
    // The state it was made from is never changed.
    expect(JSON.stringify(state)).toBe(before);
  });

  it('shows no header or footer on a page that hides them', () => {
    const state = business();
    const page = state.site.pageOrder.find((id) => id !== state.site.homePageId)!;
    state.pages[page] = { ...state.pages[page], showHeader: false, showFooter: false };
    const view = saved(state, page).files.get(PREVIEW_MODULE)!;
    expect(view).not.toContain('shell:header');
    expect(view).not.toContain('shell:footer');
    expect(view).toContain('<main id="main">');
    const route = pageFile(state.pages[page]).replace(/^src\//, '');
    expect(view).toContain(`import SoSavedPage from "../../../${route}";`);
  });

  it('carries every stylesheet of the saved site, page styles included, and what the modules import of the library', () => {
    const state = business();
    const home = state.site.homePageId;
    const { files } = saved(state, home);
    expect(SAVED_PAGE_STYLES).toEqual([
      'src/lib/siteorigin/styles/tokens.css',
      'src/lib/siteorigin/styles/theme.css',
      PREVIEW_COMPONENT_STYLES,
      PREVIEW_PAGE_STYLES,
      PREVIEW_SITE_STYLES
    ]);
    const library = generateLibrary(state, { instrument: true });
    for (const path of SAVED_PAGE_STYLES) expect(files.get(path), path).toBe(rootedUrls(library.get(path)!, path));
    expect(files.get(PREVIEW_PAGE_STYLES)).toBe(rootedUrls(generateSiteCss(state), PREVIEW_PAGE_STYLES));
    // Every library file a module of the view imports is the view's own copy, as the library makes it.
    for (const [path, text] of files)
      for (const imported of relativeImports(path, text)) {
        const own = library.has(imported) ? imported : library.has(`${imported}.ts`) ? `${imported}.ts` : null;
        if (own) expect(files.get(own), `${path} → ${own}`).toBe(library.get(own));
      }
  });

  it('is laid out in the page’s own language and direction', () => {
    const state = business();
    const page = state.site.pageOrder.find((id) => id !== state.site.homePageId)!;
    state.pages[page] = { ...state.pages[page], language: 'ar' };
    expect(JSON.parse(saved(state, page).files.get(PREVIEW_META)!)).toEqual({ lang: 'ar', dir: 'rtl' });
    expect(JSON.parse(saved(state, state.site.homePageId).files.get(PREVIEW_META)!)).toEqual({ lang: 'en', dir: 'ltr' });
  });

  it('refuses a page the version doesn’t have', () => {
    expect(generateSavedPagePreview(business(), 'p_nope')).toEqual({ error: 'That page isn’t in this saved version.' });
  });

  it('leaves a component’s own preview as it was: no page styles of its own', () => {
    const state = business();
    const def = Object.keys(state.components)[0];
    const made = generateComponentPreview(state, { definitionId: def });
    if ('error' in made) throw new Error(made.error);
    expect(made.files.has(PREVIEW_PAGE_STYLES)).toBe(false);
  });
});

describe('the pages a saved version’s view offers', () => {
  it('lists them in the site’s order, then any the order leaves out by title, and opens on Home', () => {
    const pages = {
      p_home: { title: 'Home', route: '/' },
      p_b: { title: 'About', route: '/about/' },
      p_c: { title: '  ', route: '/contact/' },
      p_z: { title: 'Zebra', route: '/zebra/' },
      p_a: { title: 'Apple', route: '/apple/' }
    } as unknown as ProjectState['pages'];
    const site = { pageOrder: ['p_b', 'p_home', 'p_gone', 'p_c', 'p_b'] } as unknown as ProjectState['site'];
    const listed = savedVersionPages({ pages, site });
    expect(listed).toEqual([
      { id: 'p_b', title: 'About', route: '/about/' },
      { id: 'p_home', title: 'Home', route: '/' },
      { id: 'p_c', title: 'Untitled page', route: '/contact/' },
      { id: 'p_a', title: 'Apple', route: '/apple/' },
      { id: 'p_z', title: 'Zebra', route: '/zebra/' }
    ]);
    expect(savedVersionFirstPage(listed)).toBe('p_home');
    expect(savedVersionFirstPage(listed.filter((p) => p.id !== 'p_home'))).toBe('p_b');
    expect(savedVersionFirstPage([])).toBeNull();
  });
});

describe('the media a saved page shows', () => {
  it('are the files the version holds whose addresses the view’s files name', () => {
    const files = new Map([
      [
        'a.svelte',
        `<img src="/assets/hero-1a2b3c4d.webp" srcset="/assets/hero-1a2b3c4d-480w.webp 480w, /assets/hero-1a2b3c4d.webp 960w" />`
      ],
      ['b.css', `.x { background: url(/assets/paper-0f0f0f0f.png); } @font-face { src: url('/fonts/brand-9a9a9a9a.woff2'); }`],
      ['c.js', `const a = "/assets/caf%C3%A9-12345678.jpg"; const off = "https://example.com/assets/elsewhere-11111111.png";`]
    ]);
    const media = {
      'static/assets/hero-1a2b3c4d.webp': 'h1',
      'static/assets/hero-1a2b3c4d-480w.webp': 'h2',
      'static/assets/paper-0f0f0f0f.png': 'h3',
      'static/fonts/brand-9a9a9a9a.woff2': 'h4',
      'static/assets/café-12345678.jpg': 'h5',
      // Missing when the version was saved: nothing to show of it.
      'static/assets/gone-22222222.png': null,
      // Held, but no file of the view names it.
      'static/assets/unused-33333333.png': 'h6',
      'static/assets/elsewhere-11111111.png': 'h7'
    };
    expect(referencedMedia(files, media)).toEqual([
      'static/assets/café-12345678.jpg',
      'static/assets/hero-1a2b3c4d-480w.webp',
      'static/assets/hero-1a2b3c4d.webp',
      'static/assets/paper-0f0f0f0f.png',
      'static/fonts/brand-9a9a9a9a.woff2'
    ]);
    expect(referencedMedia(files, {})).toEqual([]);
  });
});

describe('serving a saved page’s media', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('knows a request for a file at the site’s root by the preview page or module it comes from', () => {
    const key = 'a1b2c3d4e5f6a1b2c3d4e5f6';
    const page = `http://127.0.0.1:5173/__siteorigin/component/${key}/`;
    expect(savedMediaRequest('/assets/hero-1a2b3c4d.webp', page)).toEqual({
      key,
      rel: `${PREVIEW_MEDIA_DIR}/static/assets/hero-1a2b3c4d.webp`
    });
    expect(savedMediaRequest('/assets/caf%C3%A9.jpg?w=1', page)).toEqual({ key, rel: `${PREVIEW_MEDIA_DIR}/static/assets/café.jpg` });
    // A stylesheet of the preview's own folder asks for its fonts.
    expect(
      savedMediaRequest(
        '/fonts/a.woff2',
        `http://127.0.0.1:5173/.siteorigin/cache/dev/isolated/${key}/src/lib/siteorigin/styles/tokens.css`
      )
    ).toEqual({ key, rel: `${PREVIEW_MEDIA_DIR}/static/fonts/a.woff2` });
    // The canvas, any other page, no Referer at all, and addresses that would leave the folder are none of its own.
    expect(savedMediaRequest('/assets/hero.webp', 'http://127.0.0.1:5173/about/')).toBeNull();
    expect(savedMediaRequest('/assets/hero.webp', undefined)).toBeNull();
    expect(savedMediaRequest('/assets/hero.webp', 'not a url')).toBeNull();
    expect(savedMediaRequest('/assets/hero.webp', 'http://127.0.0.1:5173/__siteorigin/component/short/')).toBeNull();
    for (const bad of ['/../secret', '/assets/%2E%2E/%2E%2E/secret', '/assets//x.png', '/', '/assets/%E0%A4%A.png', '/a\\b.png'])
      expect(savedMediaRequest(bad, page), bad).toBeNull();
  });

  it('answers the preview that asks with the saved bytes, never stored, and passes every other request on', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-saved-view-')));
    dirs.push(dir);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src/app.html'), '<!doctype html>\n<html lang="en">\n</html>\n');
    const state = business();
    const made = saved(state, state.site.homePageId);
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
    const { key, path } = await writeComponentPreview(
      dir,
      new Map<string, string | Uint8Array>([...made.files, [`${PREVIEW_MEDIA_DIR}/static/assets/hero-1a2b3c4d.png`, bytes]])
    );
    const plugin = devPlugin(dir);
    type Res = {
      statusCode: number;
      headers: Record<string, string>;
      body: string | Buffer | undefined;
      setHeader: (k: string, v: string) => void;
      end: (b?: string | Buffer) => void;
    };
    let middleware: ((req: object, res: Res, next: (e?: unknown) => void) => void) | null = null;
    plugin.configureServer({
      middlewares: { use: (fn) => (middleware = fn as never) },
      transformIndexHtml: async (_url, html) => html
    });
    const request = (url: string, referer?: string, method = 'GET') =>
      new Promise<Res | 'next'>((resolve) => {
        const res: Res = {
          statusCode: 0,
          headers: {},
          body: undefined,
          setHeader: (k, v) => void (res.headers[k.toLowerCase()] = v),
          end: (b) => {
            res.body = b;
            resolve(res);
          }
        };
        middleware!({ url, method, headers: referer ? { referer } : {} }, res, () => resolve('next'));
      });
    const page = `http://127.0.0.1:5173${path}`;
    const got = await request('/assets/hero-1a2b3c4d.png', page);
    if (got === 'next') throw new Error('passed on');
    expect([got.statusCode, got.headers['content-type'], got.headers['cache-control']]).toEqual([200, 'image/png', 'no-store']);
    expect(Buffer.from(got.body as Buffer)).toEqual(bytes);
    const head = await request('/assets/hero-1a2b3c4d.png', page, 'HEAD');
    if (head === 'next') throw new Error('passed on');
    expect([head.statusCode, head.body]).toEqual([200, undefined]);
    // A file the view keeps none of is the project's; the canvas asking for the same file gets the project's too.
    expect(await request('/assets/other-1a2b3c4d.png', page)).toBe('next');
    expect(await request('/assets/hero-1a2b3c4d.png', 'http://127.0.0.1:5173/')).toBe('next');
    expect(await request('/assets/hero-1a2b3c4d.png')).toBe('next');
    // Another preview asking is answered from its own folder alone.
    expect(await request('/assets/hero-1a2b3c4d.png', `http://127.0.0.1:5173/__siteorigin/component/${'f'.repeat(24)}/`)).toBe('next');
    // The view's entry loads the page styles it carries, after the component styles and before the Custom CSS.
    const entry = plugin.load(`\0virtual:siteorigin-component-preview/${key}.js`) as string;
    const base = `/.siteorigin/cache/dev/isolated/${key}`;
    const order = [
      `"${base}/src/lib/siteorigin/styles/tokens.css"`,
      `"${base}/src/lib/siteorigin/styles/theme.css"`,
      `"${base}/${PREVIEW_COMPONENT_STYLES}"`,
      `"${base}/${PREVIEW_PAGE_STYLES}"`,
      `"${base}/${PREVIEW_SITE_STYLES}"`,
      `import("${base}/${PREVIEW_MODULE}")`
    ].map((s) => entry.indexOf(s));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});
