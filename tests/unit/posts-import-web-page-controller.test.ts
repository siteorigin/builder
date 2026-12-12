/**
 * A published web page imported by its address through the controller (#5395): Import in Pages' options fetches it once,
 * reads it in the import reader, downloads its pictures for the review, and importing makes one new draft page with
 * those pictures in Assets, its text and links as they were. A page a script draws, an error, a file that isn't a page
 * or an address on this computer is refused with why; a fetch cancelled says nothing and leaves nothing behind.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebPageRead } from '../../src/main/posts-import/client';
import { fetchImportPage } from '../../src/main/posts-import/web-page-fetch';
import { MAX_LINKED_STYLES } from '../../src/main/posts-import/web-page';
import type { SafeFetch } from '../../src/main/safe-fetch/types';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', async () => {
  const { InlineMediaWorker } = await import('./inline-media-worker');
  return {
    app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
    BrowserWindow: class {},
    shell: { showItemInFolder: () => undefined },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
    utilityProcess: { fork: (path: string) => (/media-worker/.test(path) ? new InlineMediaWorker() : undefined) }
  };
});
// The import reader, read here rather than in its own process.
vi.mock('../../src/main/posts-import/process', async () => {
  const { readWebPage } = await import('../../src/main/posts-import/web-page');
  const read = async (kind: string, _file: string, pages: never, ...rest: unknown[]) => {
    const opts = rest[3] as { page?: WebPageRead } | undefined;
    if (kind !== 'web-page' || !opts?.page) throw new Error(`Not a web page: ${kind}`);
    // As the worker is sent it: cloned, as a message.
    const page = structuredClone(opts.page);
    return structuredClone(await readWebPage(page.html, page.url, pages, undefined, page.styles));
  };
  return {
    postReader: { read, stop: () => undefined },
    archivePictures: { open: async () => undefined, stop: () => undefined },
    stopPostReads: () => undefined
  };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const sharp = (await import('sharp')).default;

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-webpage-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function open() {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('blank', 'Studio Nine', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'lifecycle').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return c;
}

interface Reply {
  body: string;
  status?: number;
  type?: string;
  /** Where it ended up, after a redirect. */
  url?: string;
}
/** A web of the test's: each address's reply, recording every address asked. `hold` keeps a fetch open until it is aborted. */
function web(replies: Record<string, Reply>, hold = false) {
  const asked: string[] = [];
  const fetch: SafeFetch = async (url, opts) => {
    asked.push(url);
    if (hold)
      await new Promise<void>((done) => {
        if (opts.signal?.aborted) return done();
        opts.signal?.addEventListener('abort', () => done(), { once: true });
      });
    if (opts.signal?.aborted) return { ok: false, code: 'cancelled', message: 'Canceled', host: '', redirected: false };
    const r = replies[url];
    const host = new URL(url).host;
    if (!r) return { ok: false, code: 'not-found', message: 'Not found', host, redirected: false };
    const type = r.type ?? 'text/html; charset=utf-8';
    const refused = opts.checkType?.(type);
    if (refused) return { ok: false, code: 'refused', message: refused, host, redirected: false };
    const bytes = Buffer.from(r.body);
    return {
      ok: true,
      url: r.url ?? url,
      status: r.status ?? 200,
      contentType: type,
      sniffed: 'html',
      size: bytes.length,
      bytes,
      redirected: !!r.url
    };
  };
  return { asked, fetch };
}

/** Pictures from the web, as the review downloads them: each address asked, recorded. */
/** `hold`: each picture but the lake's waits until its download is stopped. */
function pictures(hold = false) {
  const asked: string[] = [];
  const fetchImage: NonNullable<InstanceType<typeof Controller>['postMediaFetch']> = async (url, _max, signal, check) => {
    asked.push(url);
    const refused = check(url);
    if (refused) throw new Error(refused);
    if (hold && !url.includes('/lake.jpg'))
      await new Promise<void>((_, fail) => {
        const stop = () => fail(new Error('Canceled'));
        if (signal.aborted) return stop();
        signal.addEventListener('abort', stop, { once: true });
      });
    if (url.endsWith('/gone.jpg')) throw new Error('the server said it is not there (404)');
    const bytes = new Uint8Array(
      await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 30, g: 90, b: 160 } } })
        .jpeg()
        .toBuffer()
    );
    return { mime: 'image/jpeg', bytes, size: bytes.byteLength };
  };
  return { asked, fetchImage };
}

const ADDRESS = 'https://studionine.com/work/lake-house';
const FRAMER = `<!doctype html><html><head><title>The Lake House</title><script type="module" src="https://framerusercontent.com/sites/abc/script_main.mjs"></script></head>
<style>@media (min-width: 1200px) { .hidden-72rtr7 { display: none !important; } }</style>
<body><div id="main"><div class="ssr-variant hidden-abc">
<h1>The Lake House</h1><p>A cabin by the water. <a href="/contact">Get in touch</a>.</p>
<img src="https://framerusercontent.com/images/lake.jpg" srcset="https://framerusercontent.com/images/lake.jpg?scale-down-to=512 512w, https://framerusercontent.com/images/lake.jpg 1600w" alt="The cabin at dusk">
<img src="/assets/gone.jpg" alt="Gone">
</div><div class="ssr-variant hidden-72rtr7"><h2>The Lake House, on a phone</h2><p>A cabin by the water.</p></div></div></body></html>`;
const SHELL = `<!doctype html><html><head><title>Studio</title><script src="/app.js"></script></head><body><div id="root"></div><noscript>Enable JavaScript.</noscript></body></html>`;

const reviewsKept = (prefix: string) =>
  existsSync(join(env.userData, 'post-reviews')) ? readdirSync(join(env.userData, 'post-reviews')).filter((n) => n.startsWith(prefix)) : [];

describe('importing a published web page by its address (#5395)', { timeout: 60_000 }, () => {
  it('fetches it once, downloads its pictures for the review, and imports it as a new draft page with them in Assets', async () => {
    const c = await open();
    const w = web({ [ADDRESS]: { body: FRAMER } });
    const p = pictures();
    c.webPageFetch = w.fetch;
    c.postMediaFetch = p.fetchImage;
    const key = () => c.snapshot()!.workspaceKey;
    const before = c.snapshot()!.state;
    const pagesBefore = Object.keys(before.pages).length;
    const assetsBefore = Object.keys(before.assets.assets).length;
    const revision = c.snapshot()!.revision;

    // A collection takes no web page: it is the site's.
    const refused = await c.reviewContentImport(key(), { collectionId: null }, { url: ADDRESS });
    expect(refused).toMatchObject({ ok: false, message: expect.stringMatching(/Import… in Pages’ options/) });
    expect(w.asked).toEqual([]);

    const r = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { url: ADDRESS });
    if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
    expect(w.asked).toEqual([ADDRESS]);
    expect(r.preview.kind).toBe('web-page');
    expect(r.preview.source).toBe('studionine.com/work/lake-house');
    expect(r.preview.pages?.map((x) => x.title)).toEqual(['The Lake House']);
    // Its pictures were downloaded for the review, at the address a browser shows each from: one could not be.
    expect(p.asked.sort()).toEqual(['https://framerusercontent.com/images/lake.jpg', 'https://studionine.com/assets/gone.jpg']);
    expect(r.preview.downloads).toMatchObject({ downloaded: 1, failed: 1, offered: 0 });
    expect(reviewsKept('media-')).toHaveLength(1);
    // Nothing changed yet.
    expect(c.snapshot()!.revision).toBe(revision);
    expect(Object.keys(c.snapshot()!.state.assets.assets)).toHaveLength(assetsBefore);

    // Read again (as a choice in the review does), it reads the page it fetched: never fetches it again.
    const again = await c.refreshPostImport(r.preview.id, key(), []);
    if (!again.ok) throw new Error(again.message);
    expect(w.asked).toHaveLength(1);
    expect(p.asked).toHaveLength(2);

    const done = await c.commitPostImport(again.preview.id, key(), false);
    expect(done).toMatchObject({ ok: true, importedPages: 1 });
    const state = c.snapshot()!.state;
    expect(Object.keys(state.pages)).toHaveLength(pagesBefore + 1);
    const page = Object.values(state.pages).find((x) => x.title === 'The Lake House')!;
    // A new draft, beside the site's own pages, never Home.
    expect(page.draft).toBe(true);
    expect(page.route).toBe('/lake-house/');
    expect(state.site.homePageId).toBe(before.site.homePageId);
    // The picture downloaded is in Assets, and the page shows it.
    const added = Object.values(state.assets.assets).filter((a) => !Object.hasOwn(before.assets.assets, a.id));
    expect(added).toHaveLength(1);
    const json = JSON.stringify(page);
    expect(json).toContain(added[0].id);
    // Its text once, and its link to the old site where it went.
    expect(json.match(/A cabin by the water/g)).toHaveLength(1);
    expect(json).not.toContain('on a phone');
    expect(json).toContain('https://studionine.com/contact');
    // The review's downloads go once it is imported.
    await vi.waitFor(() => expect(reviewsKept('media-')).toEqual([]));
  });

  it('knows a page it brought again by the address it ended up at, moved or renamed, skipping it or updating it (#5617)', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const FINAL = 'https://studionine.com/work/lake-house/';
    const page = (words: string) => `<html><head><title>The Lake House</title></head><body><main><p>${words}</p></main></body></html>`;
    // The address asked redirects to the page's own.
    c.webPageFetch = web({ [ADDRESS]: { body: page('A cabin by the water.'), url: FINAL } }).fetch;
    c.postMediaFetch = pictures().fetchImage;
    const first = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { url: ADDRESS });
    if (!first.ok || first.kind !== 'posts') throw new Error(JSON.stringify(first));
    expect(first.preview.pages?.map((x) => !!x.existing)).toEqual([false]);
    expect(await c.commitPostImport(first.preview.id, key(), false)).toMatchObject({ ok: true, importedPages: 1 });
    const added = Object.values(c.snapshot()!.state.pages).find((x) => x.title === 'The Lake House')!;
    const moved = await c.apply(
      { operations: [{ type: 'page.update', pageId: added.id, title: 'Lakeside', route: '/projects/lakeside/' }] },
      { label: 'Move', opening: key() }
    );
    expect(moved.ok).toBe(true);
    const here = structuredClone(c.snapshot()!.state);
    const pagesHere = Object.keys(here.pages).length;

    // Read again from the address it ended up at, it is the page already here, where it now is.
    c.webPageFetch = web({ [FINAL]: { body: page('A cabin by the lake.') } }).fetch;
    const again = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { url: FINAL });
    if (!again.ok || again.kind !== 'posts') throw new Error(JSON.stringify(again));
    expect(again.preview.pages?.map((x) => !!x.existing)).toEqual([true]);
    // Skipped, nothing changes.
    expect(await c.commitPostImport(again.preview.id, key(), false, 'skip')).toMatchObject({ ok: true, importedPages: 0 });
    expect(c.snapshot()!.state.pages).toEqual(here.pages);

    // Updated, the same page takes the new text, at the address it was moved to, and no second one comes.
    const update = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { url: FINAL });
    if (!update.ok || update.kind !== 'posts') throw new Error(JSON.stringify(update));
    expect(await c.commitPostImport(update.preview.id, key(), false, 'update')).toMatchObject({ ok: true });
    const state = c.snapshot()!.state;
    expect(Object.keys(state.pages)).toHaveLength(pagesHere);
    expect(state.pages[added.id].route).toBe('/projects/lakeside/');
    const json = JSON.stringify(state.pages[added.id]);
    expect(json).toContain('A cabin by the lake.');
    expect(json).not.toContain('A cabin by the water.');

    // Published and made Home, it stays as it is, and the review says why: the page is always read as a draft.
    const home = await c.apply(
      {
        operations: [
          { type: 'page.update', pageId: added.id, draft: false },
          { type: 'page.setHome', pageId: added.id }
        ]
      },
      { label: 'Make Home', opening: key() }
    );
    expect(home.ok).toBe(true);
    const asHome = structuredClone(c.snapshot()!.state.pages[added.id]);
    c.webPageFetch = web({ [FINAL]: { body: page('A cabin by the sea.') } }).fetch;
    const kept = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { url: FINAL });
    if (!kept.ok || kept.kind !== 'posts') throw new Error(JSON.stringify(kept));
    expect(kept.preview.pages?.[0]).toMatchObject({ existing: true, kept: true });
    expect(kept.preview.pages?.[0]?.notes).toEqual([
      'It is the website’s Home page, which can’t be a draft, and a page read by its address always arrives as one, for you to look over: updating leaves it as it is.'
    ]);
    expect(await c.commitPostImport(kept.preview.id, key(), false, 'update')).toMatchObject({ ok: true });
    expect(c.snapshot()!.state.pages[added.id]).toEqual(asHome);

    // Another page of the same site, or the same path elsewhere, is a page of its own.
    c.webPageFetch = web({ 'https://studionine.com/work/lake-house/?view=plans': { body: page('Plans.') } }).fetch;
    const other = await c.reviewContentImport(
      key(),
      { collectionId: null, pages: true },
      { url: 'https://studionine.com/work/lake-house/?view=plans' }
    );
    if (!other.ok || other.kind !== 'posts') throw new Error(JSON.stringify(other));
    expect(other.preview.pages?.map((x) => !!x.existing)).toEqual([false]);
  });

  it('reads which copy of a design a large screen shows from the stylesheets the page links to, fetching each once', async () => {
    const c = await open();
    const siteCss = {
      body: '@media screen and (min-width: 992px) { .w-hidden-main { display: none !important } } @media (max-width: 479px) { .w-hidden-small { display: none !important } }',
      type: 'text/css'
    };
    const page = `<!doctype html><html><head><title>Harbour Bakery</title>
<link rel="stylesheet" href="/css/site.css"><link rel="stylesheet" href="/css/print.css" media="print">
<link rel="alternate stylesheet" href="/css/contrast.css">
</head><body><main><div class="w-hidden-main"><p>Tap to call us.</p></div><div class="w-hidden-small"><p>Visit the harbour shop.</p></div></main></body></html>`;
    const w = web({
      'https://studionine.com/bakery': { body: page },
      'https://studionine.com/css/site.css': siteCss
    });
    c.webPageFetch = w.fetch;
    c.postMediaFetch = pictures().fetchImage;
    const r = await c.reviewContentImport(
      c.snapshot()!.workspaceKey,
      { collectionId: null, pages: true },
      { url: 'https://studionine.com/bakery' }
    );
    if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
    // The page, then the stylesheets a screen reads: never a printer's or an alternate one.
    expect(w.asked.sort()).toEqual(['https://studionine.com/bakery', 'https://studionine.com/css/site.css']);
    const done = await c.commitPostImport(r.preview.id, c.snapshot()!.workspaceKey, false);
    expect(done).toMatchObject({ ok: true, importedPages: 1 });
    const json = JSON.stringify(Object.values(c.snapshot()!.state.pages).find((x) => x.title === 'Harbour Bakery'));
    // The large screen's copy alone.
    expect(json).toContain('Visit the harbour shop.');
    expect(json).not.toContain('Tap to call us.');
    // One that can't be fetched might show what the others hide: then nothing is hidden, every copy kept.
    const lost = web({
      'https://studionine.com/bakery': {
        body: page.replace('</head>', '<link rel="stylesheet" href="https://cdn.studionine.com/missing.css"></head>')
      },
      'https://studionine.com/css/site.css': siteCss
    });
    const partly = await fetchImportPage('https://studionine.com/bakery', new AbortController().signal, lost.fetch);
    expect(lost.asked).toContain('https://cdn.studionine.com/missing.css');
    expect(Object.keys(partly.styles ?? {})).toEqual(['https://studionine.com/css/site.css']);
    // Of a page that links to more stylesheets than are fetched, none is.
    const many = web({
      'https://studionine.com/many': {
        body: `<html><head>${Array.from({ length: MAX_LINKED_STYLES + 1 }, (_, i) => `<link rel="stylesheet" href="/${i}.css">`).join('')}</head><body><p>Words.</p></body></html>`
      }
    });
    const read = await fetchImportPage('https://studionine.com/many', new AbortController().signal, many.fetch);
    expect(many.asked).toEqual(['https://studionine.com/many']);
    expect(read.styles).toBeUndefined();
  });

  it('says why a page can’t be imported: a page a script draws, an error, a file that isn’t a page, an address on this computer', async () => {
    const c = await open();
    const w = web({
      'https://app.studionine.com/': { body: SHELL },
      'https://studionine.com/private': { body: '<html><body><h1>Sign in</h1></body></html>', status: 403 },
      'https://studionine.com/moved-away': { body: '<html><body><h1>Not found</h1><p>Try the home page.</p></body></html>', status: 404 },
      'https://studionine.com/notes.txt': { body: 'Just words.', type: 'text/plain' },
      'https://studionine.com/logo.png': { body: 'PNG', type: 'image/png' }
    });
    c.webPageFetch = w.fetch;
    c.postMediaFetch = pictures().fetchImage;
    const key = () => c.snapshot()!.workspaceKey;
    const pagesBefore = Object.keys(c.snapshot()!.state.pages);
    const pages = { collectionId: null, pages: true };
    const message = async (url: string) => {
      const r = await c.reviewContentImport(key(), pages, { url });
      expect(r.ok).toBe(false);
      return (r as { message?: string }).message;
    };
    expect(await message('https://app.studionine.com/')).toMatch(
      /^app\.studionine\.com has no text or pictures in its HTML that Import can bring\. Its content is likely drawn by JavaScript in the browser, which Import doesn’t run\./
    );
    expect(await message('https://studionine.com/private')).toMatch(/answered with an error \(HTTP 403\), so there is no page to import/);
    // A site's own page saying a page isn't there is never imported as the page.
    expect(await message('https://studionine.com/moved-away')).toMatch(/answered with an error \(HTTP 404\)/);
    expect(await message('https://studionine.com/notes.txt')).toMatch(/isn’t a web page: it is plain text/);
    expect(await message('https://studionine.com/logo.png')).toMatch(/not a web page: it is image\/png/);
    expect(await message('https://missing-studio.com/')).toMatch(/^The site missing-studio\.com couldn’t be found\./);
    // Never fetched: this computer, a private network, or anything but the web.
    const asked = w.asked.length;
    expect(await message('http://localhost:3000/')).toMatch(/./);
    expect(await message('http://192.168.1.10/')).toMatch(/./);
    expect(await message('file:///etc/hosts')).toMatch(/./);
    expect(w.asked).toHaveLength(asked);
    expect(reviewsKept('media-')).toEqual([]);
    expect(Object.keys(c.snapshot()!.state.pages)).toEqual(pagesBefore);
  });

  it('stops fetching when the read is cancelled, saying nothing and keeping nothing', async () => {
    const c = await open();
    const w = web({ [ADDRESS]: { body: FRAMER } }, true);
    c.webPageFetch = w.fetch;
    c.postMediaFetch = pictures().fetchImage;
    const key = () => c.snapshot()!.workspaceKey;
    const reading = c.reviewContentImport(key(), { collectionId: null, pages: true }, { url: ADDRESS }, 'read-1');
    await vi.waitFor(() => expect(w.asked).toEqual([ADDRESS]));
    c.stopPostRead('read-1');
    expect(await reading).toEqual({ ok: false });
    expect(reviewsKept('media-')).toEqual([]);
  });

  it('stops downloading its pictures when the read is cancelled, and removes what it downloaded', async () => {
    const c = await open();
    const w = web({ [ADDRESS]: { body: FRAMER } });
    const p = pictures(true);
    c.webPageFetch = w.fetch;
    c.postMediaFetch = p.fetchImage;
    const key = () => c.snapshot()!.workspaceKey;
    const reading = c.reviewContentImport(key(), { collectionId: null, pages: true }, { url: ADDRESS }, 'read-2');
    await vi.waitFor(() => expect(p.asked).toHaveLength(2));
    // Downloading into a folder of the read's own, one picture already in it.
    expect(reviewsKept('media-')).toHaveLength(1);
    const folder = join(env.userData, 'post-reviews', reviewsKept('media-')[0]);
    // The lake's bytes written whole, not just the folder they go in.
    await vi.waitFor(() => {
      const kept = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
      expect(kept.map((f) => readFileSync(join(f.parentPath, f.name)).length)).toEqual([expect.any(Number)]);
      expect(readFileSync(join(kept[0].parentPath, kept[0].name)).length).toBeGreaterThan(0);
    });
    c.stopPostRead('read-2');
    expect(await reading).toEqual({ ok: false });
    await vi.waitFor(() => expect(reviewsKept('media-')).toEqual([]));
  });
});
