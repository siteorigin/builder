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

  it('shows the header and footer each only on a page that shows it', () => {
    const state = business();
    const page = state.site.pageOrder.find((id) => id !== state.site.homePageId)!;
    const route = pageFile(state.pages[page]).replace(/^src\//, '');
    for (const [showHeader, showFooter] of [
      [false, false],
      [true, false],
      [false, true]
    ]) {
      state.pages[page] = { ...state.pages[page], showHeader, showFooter };
      const view = saved(state, page).files.get(PREVIEW_MODULE)!;
      expect([view.includes('shell:header'), view.includes('shell:footer')], `${showHeader}/${showFooter}`).toEqual([
        showHeader,
        showFooter
      ]);
      expect(view).toContain('<main id="main">');
      expect(view).toContain(`import SoSavedPage from "../../../${route}";`);
    }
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
    // The components the page places, and the rest of the library its modules import: the view's own copies.
    const copied = [...files.keys()].filter((f) => library.has(f) && !SAVED_PAGE_STYLES.includes(f));
    expect(copied.some((f) => f.startsWith('src/lib/siteorigin/generated/'))).toBe(true);
    expect(copied.some((f) => f.startsWith('src/lib/siteorigin/runtime/'))).toBe(true);
    for (const f of copied) expect(files.get(f), f).toBe(library.get(f));
    for (const [path, text] of files)
      for (const imported of relativeImports(path, text)) {
        const own = library.has(imported) ? imported : library.has(`${imported}.ts`) ? `${imported}.ts` : null;
        if (own) expect(files.get(own), `${path} → ${own}`).toBe(library.get(own));
      }
  });

  it('is laid out in the page’s own language and direction, its header and footer speaking it', () => {
    const state = business();
    const home = state.site.homePageId;
    // One language: the header and footer speak the site's, as the layout leaves them.
    expect(saved(state, home).files.get(PREVIEW_MODULE)).not.toContain('speak(');
    const page = state.site.pageOrder.find((id) => id !== home)!;
    state.pages[page] = { ...state.pages[page], language: 'ar' };
    const ar = saved(state, page).files;
    expect(JSON.parse(ar.get(PREVIEW_META)!)).toEqual({ lang: 'ar', dir: 'rtl' });
    expect(ar.get(PREVIEW_MODULE)).toContain(`\timport { speak } from "../runtime/visitor-text.js";\n\tspeak(() => "ar");`);
    expect(ar.has('src/lib/siteorigin/runtime/visitor-text.js')).toBe(true);
    const en = saved(state, home).files;
    expect(JSON.parse(en.get(PREVIEW_META)!)).toEqual({ lang: 'en', dir: 'ltr' });
    expect(en.get(PREVIEW_MODULE)).toContain('speak(() => "en");');
    expect(() => compile(ar.get(PREVIEW_MODULE)!, { generate: 'client', filename: 'Preview.svelte' })).not.toThrow();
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
      // Ordered by title, not by ID or address, which run the other way.
      p_a: { title: 'Zebra', route: '/a/' },
      p_z: { title: 'Apple', route: '/z/' }
    } as unknown as ProjectState['pages'];
    const site = { pageOrder: ['p_b', 'p_home', 'p_gone', 'p_c', 'p_b'] } as unknown as ProjectState['site'];
    const listed = savedVersionPages({ pages, site });
    expect(listed).toEqual([
      { id: 'p_b', title: 'About', route: '/about/' },
      { id: 'p_home', title: 'Home', route: '/' },
      { id: 'p_c', title: 'Untitled page', route: '/contact/' },
      { id: 'p_z', title: 'Apple', route: '/z/' },
      { id: 'p_a', title: 'Zebra', route: '/a/' }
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
      ['c.js', `const a = "/assets/caf%C3%A9-12345678.jpg"; const off = "https://example.com/assets/elsewhere-11111111.png";`],
      // A name written as it is, ended by a typographic quote; and the one missing when it was saved, named all the same.
      [
        'd.css',
        `.y { background: url(/brand/été.png); } .j { background: url(/brand/人々.png); } .k { background: url('/brand/東京・ロゴ.svg'); } /* “/brand/logo.svg” */ .z { background: url(/assets/gone-22222222.png); }`
      ]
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
      'static/assets/elsewhere-11111111.png': 'h7',
      'static/brand/été.png': 'h8',
      'static/brand/人々.png': 'h10',
      'static/brand/東京・ロゴ.svg': 'h11',
      'static/brand/logo.svg': 'h9'
    };
    expect(referencedMedia(files, media)).toEqual([
      'static/assets/café-12345678.jpg',
      'static/assets/hero-1a2b3c4d-480w.webp',
      'static/assets/hero-1a2b3c4d.webp',
      'static/assets/paper-0f0f0f0f.png',
      'static/brand/logo.svg',
      'static/brand/été.png',
      'static/brand/人々.png',
      'static/brand/東京・ロゴ.svg',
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
      new Promise<Res | 'next'>((resolve, reject) => {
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
        // Passed on as a request for the project to answer: never as an error.
        middleware!({ url, method, headers: referer ? { referer } : {} }, res, (e) => (e ? reject(e) : resolve('next')));
      });
    const page = `http://127.0.0.1:5173${path}`;
    const got = await request('/assets/hero-1a2b3c4d.png', page);
    if (got === 'next') throw new Error('passed on');
    expect([got.statusCode, got.headers['content-type'], got.headers['cache-control']]).toEqual([200, 'image/png', 'no-store']);
    expect(Buffer.from(got.body as Buffer)).toEqual(bytes);
    const head = await request('/assets/hero-1a2b3c4d.png', page, 'HEAD');
    if (head === 'next') throw new Error('passed on');
    expect([head.statusCode, head.body, head.headers['content-length']]).toEqual([200, undefined, String(bytes.length)]);
    // A file the view keeps none of is the project's, and so is a folder of them.
    expect(await request('/assets/other-1a2b3c4d.png', page)).toBe('next');
    expect(await request('/assets', page)).toBe('next');
    // The project has a file of its own at that address now: the canvas, and a request saying nothing of where it is
    // from, get it; another saved version's view, its own bytes; a preview keeping none, the project's.
    mkdirSync(join(dir, 'static/assets'), { recursive: true });
    writeFileSync(join(dir, 'static/assets/hero-1a2b3c4d.png'), Buffer.from('the project’s own'));
    expect(await request('/assets/hero-1a2b3c4d.png', 'http://127.0.0.1:5173/')).toBe('next');
    expect(await request('/assets/hero-1a2b3c4d.png')).toBe('next');
    const otherBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]);
    const other = await writeComponentPreview(
      dir,
      new Map<string, string | Uint8Array>([...made.files, [`${PREVIEW_MEDIA_DIR}/static/assets/hero-1a2b3c4d.png`, otherBytes]])
    );
    const fromOther = await request('/assets/hero-1a2b3c4d.png', `http://127.0.0.1:5173${other.path}`);
    if (fromOther === 'next') throw new Error('passed on');
    expect(Buffer.from(fromOther.body as Buffer)).toEqual(otherBytes);
    const again = await request('/assets/hero-1a2b3c4d.png', page);
    if (again === 'next') throw new Error('passed on');
    expect(Buffer.from(again.body as Buffer)).toEqual(bytes);
    const component = generateComponentPreview(state, { definitionId: Object.keys(state.components)[0] });
    if ('error' in component) throw new Error(component.error);
    const plain = await writeComponentPreview(dir, component.files);
    expect(await request('/assets/hero-1a2b3c4d.png', `http://127.0.0.1:5173${plain.path}`)).toBe('next');
    // A component's own preview loads no page styles.
    const plainEntry = plugin.load(`\0virtual:siteorigin-component-preview/${plain.key}.js`) as string;
    expect(plainEntry).toContain(PREVIEW_COMPONENT_STYLES);
    expect(plainEntry).not.toContain(PREVIEW_PAGE_STYLES);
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

  it('serves a page in another language than the site’s in that language and direction', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-saved-view-')));
    dirs.push(dir);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src/app.html'), '<!doctype html>\n<html lang="en">\n</html>\n');
    const state = business();
    const id = state.site.pageOrder.find((p) => p !== state.site.homePageId)!;
    state.pages[id] = { ...state.pages[id], language: 'ar' };
    const { path } = await writeComponentPreview(dir, saved(state, id).files);
    let middleware: ((req: object, res: object, next: () => void) => void) | null = null;
    devPlugin(dir).configureServer({
      middlewares: { use: (fn) => (middleware = fn as never) },
      transformIndexHtml: async (_url, html) => html
    });
    const body = await new Promise<string>((resolve, reject) =>
      middleware!(
        { url: path, method: 'GET', headers: {} },
        { statusCode: 0, setHeader: () => undefined, end: (b?: string) => resolve(b ?? '') },
        () => reject(new Error('passed on'))
      )
    );
    expect(body).toContain('<html lang="ar" dir="rtl" class="so-js">');
  });
});
