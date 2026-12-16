/**
 * The stock photo search, in a real browser (#5205): photos found show with their credit and licence before one is
 * added; Add downloads the chosen one and hands its file on; when Openverse can't be reached the dialog says so and
 * offers to try again; an answer to a search the author has moved on from is dropped; and closing calls off what it
 * waits for. The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://stock-photos.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StockPhotoDialog } from ${renderer('panels/StockPhotoDialog')};`,
  'window.downloaded = [];',
  'window.closed = 0;',
  'function Host() {',
  '  const [open, setOpen] = useState(true);',
  '  window.closeDialog = () => setOpen(false);',
  '  window.openDialog = () => setOpen(true);',
  '  return open ? h(StockPhotoDialog, { onClose: () => { window.closed++; setOpen(false); }, onDownloaded: (path, release) => { window.downloaded.push(path); window.releaseDownloaded = release; setOpen(false); } }) : null;',
  '}',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

/** A 1×1 picture, for every thumbnail. */
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** The bridge: the stock photo calls answered by the test, everything else inert. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.searches = [];
  window.cancels = 0;
  window.released = [];
  window.downloads = [];
  window.opened = [];
  window.offline = false;
  window.holds = [];
  window.thumbs = [];
  window.pictures = {};
  const photo = (id, title, creator, extra) => ({
    id, title, creator, creatorUrl: 'https://stocksnap.io/author/' + id, license: 'cc0', licenseVersion: '1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', landingUrl: 'https://stocksnap.io/photo/' + id,
    source: 'stocksnap', sourceName: 'StockSnap', width: 960, height: 640, ...(extra || {})
  });
  window.photo = photo;
  const project = {
    searchStockPhotos: async (query) => {
      window.searches.push(query);
      const held = window.holds.shift();
      if (held) await held;
      if (window.offline) return { ok: false, offline: true, message: 'Stock photos can’t be reached right now. Check your internet connection and try again.' };
      if (query.q === 'rare')
        return query.page === 1
          ? { ok: true, photos: [], total: 21, page: 1, pages: 2 }
          : { ok: true, photos: [photo('rare-1', 'A heron in the reeds', 'Jo')], total: 21, page: 2, pages: 2 };
      const photos = query.q === 'tea'
        ? [photo('tea-1', 'Green tea in a glass', 'Mei Lin')]
        : query.page === 1
          ? [photo('coffee-1', 'A cup of coffee on a wooden table', 'Ana Ruiz'), photo('coffee-2', '', '', { license: 'pdm', source: 'flickr', sourceName: 'Flickr', creatorUrl: undefined })]
          : [photo('coffee-3', 'Latte art', 'Sam')];
      return { ok: true, photos, total: 3, page: query.page, pages: query.q === 'tea' ? 1 : 2 };
    },
    // Each photo's own thumbnail, told apart by what follows the picture.
    stockPhotoThumbnail: async (id) => {
      window.thumbs.push(id);
      return window.pictures[id] || '${PIXEL}#' + id;
    },
    cancelStockPhotos: async () => void window.cancels++,
    downloadStockPhoto: async (batch, id) => {
      window.downloads.push([batch, id]);
      if (window.downloadHold) await window.downloadHold;
      if (id === 'coffee-2') return { url: 'https://live.staticflickr.com/x.jpg', problem: 'There is no image at this address (live.staticflickr.com answered 404). Check it was copied whole.' };
      return { url: 'https://cdn.stocksnap.io/' + id + '.jpg', path: '/tmp/siteorigin-download-1/1/' + id + '.jpg' };
    },
    releasePastedImages: async (batch) => void window.released.push(batch)
  };
  const app = { openExternal: async (url) => void window.opened.push(url) };
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? new Proxy(project, { get: (t, k) => (k in t ? t[k] : any('project.' + String(k))) }) : key === 'app' ? new Proxy(app, { get: (t, k) => (k in t ? t[k] : any('app.' + String(k))) }) : any(String(key))) });
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'stock-photos',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('StockPhotoDialog did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the stock photo search (#5205)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const open = async () => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByRole('dialog', { name: 'Stock photos' }).waitFor();
  };
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });
  const searchFor = async (q: string) => {
    await page.getByRole('searchbox', { name: 'Search stock photos' }).fill(q);
    await page.getByRole('searchbox', { name: 'Search stock photos' }).press('Enter');
  };
  const tiles = () =>
    page
      .locator('.stock-tile')
      .evaluateAll((els) => els.map((el) => (el as unknown as { getAttribute(n: string): string | null }).getAttribute('aria-label')));

  it('shows each photo’s credit and licence before it is added, and hands the chosen photo’s file on', async () => {
    await open();
    // Says where the photos come from, as Openverse asks, before anything is searched.
    await expect.poll(() => page.locator('.modal').textContent()).toContain('Openverse doesn’t endorse or certify SiteOrigin Studio');
    expect(await page.getByTestId('stock-add').isDisabled()).toBe(true);
    await searchFor('  coffee ');
    await expect.poll(tiles).toEqual(['A cup of coffee on a wooden table, by Ana Ruiz', 'Photo from Flickr']);
    expect(await page.evaluate('window.searches')).toEqual([{ q: 'coffee', orientation: 'any', page: 1 }]);
    // The first photo is chosen, with its credit and licence in view, and its thumbnail drawn.
    expect(await page.getByTestId('stock-credit').textContent()).toBe('Photo by Ana Ruiz on StockSnap ');
    expect(await page.getByTestId('stock-license').textContent()).toBe('CC0 1.0, dedicated to the public domain');
    await expect.poll(() => page.locator('.stock-tile img').count()).toBe(2);
    // Each tile shows its own photo's thumbnail.
    expect(
      await page.locator('.stock-tile img').evaluateAll((els) => els.map((el) => (el as unknown as { src: string }).src.split('#')[1]))
    ).toEqual(['coffee-1', 'coffee-2']);
    await page.getByTestId('stock-credit').getByRole('button', { name: 'Ana Ruiz' }).click();
    await page.getByTestId('stock-license').getByRole('button', { name: 'CC0 1.0' }).click();
    expect(await page.evaluate('window.opened')).toEqual([
      'https://stocksnap.io/author/coffee-1',
      'https://creativecommons.org/publicdomain/zero/1.0/'
    ]);
    // Another photo, with no creator, is credited to its collection.
    await page.getByRole('button', { name: 'Photo from Flickr' }).click();
    expect(await page.getByTestId('stock-credit').textContent()).toBe('Photo from Flickr ');
    expect(await page.getByTestId('stock-license').textContent()).toBe(
      'CC0 1.0, dedicated to the public domain'
        .replace('CC0', 'Public Domain Mark')
        .replace('dedicated to the public domain', 'marked as free of known copyright')
    );
    // Its file is gone: the dialog stays, says why, and releases what it held.
    await page.getByTestId('stock-add').click();
    await expect.poll(() => page.getByTestId('stock-problem').textContent()).toMatch(/answered 404/);
    const [[failedBatch]] = await page.evaluate<Array<[string, string]>>('window.downloads');
    expect(await page.evaluate('window.released')).toEqual([failedBatch]);
    // More photos come under the first ones.
    await page.getByRole('button', { name: 'Show more photos' }).click();
    await expect.poll(tiles).toEqual(['A cup of coffee on a wooden table, by Ana Ruiz', 'Photo from Flickr', 'Latte art, by Sam']);
    expect(await page.getByRole('button', { name: 'Show more photos' }).count()).toBe(0);
    // Added: the file goes on to the import, which releases it once done; the dialog has closed.
    await page.getByRole('button', { name: 'Latte art, by Sam' }).click();
    await page.getByTestId('stock-add').click();
    await expect.poll(() => page.evaluate('window.downloaded')).toEqual(['/tmp/siteorigin-download-1/1/coffee-3.jpg']);
    expect(await page.getByRole('dialog').count()).toBe(0);
    expect(await page.evaluate('window.released')).toEqual([failedBatch]);
    await page.evaluate('window.releaseDownloaded()');
    const downloads = await page.evaluate<Array<[string, string]>>('window.downloads');
    expect(await page.evaluate('window.released')).toEqual([failedBatch, downloads[1][0]]);
  });

  it('fits the whole of the chosen photo inside its preview, whatever its shape (#6780)', async () => {
    await open();
    await page.addStyleTag({ path: resolve('src/renderer/src/panels/StockPhotoDialog.css') });
    const preview = page.locator('.stock-preview');
    const shapes = [
      [600, 899],
      [600, 600],
      [900, 400]
    ];
    for (const [width, height] of shapes) {
      const picture = `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`;
      await page.evaluate(`window.pictures['coffee-1'] = ${JSON.stringify(picture)}`);
      // A new dialog for each, since a thumbnail is asked for once.
      await page.evaluate('window.closeDialog()');
      await page.getByRole('dialog').waitFor({ state: 'detached' });
      await page.evaluate('window.openDialog()');
      await searchFor('coffee');
      await expect
        .poll(() => preview.locator('img').evaluate((el) => (el as unknown as { naturalHeight: number }).naturalHeight))
        .toBe(height);
      // An ordinary window, then one narrow enough to put the preview under the results.
      for (const viewport of [
        { width: 1280, height: 800 },
        { width: 640, height: 600 }
      ]) {
        await page.setViewportSize(viewport);
        // The picture's box is the frame's own, and the whole photo is fitted inside that box.
        const frame = (await preview.boundingBox())!;
        const image = (await preview.locator('img').boundingBox())!;
        for (const side of ['x', 'y', 'width', 'height'] as const) expect(image[side]).toBeCloseTo(frame[side], 0);
        expect(frame.height).toBeCloseTo(frame.width * 0.75, 0);
        expect(await page.evaluate("getComputedStyle(document.querySelector('.stock-preview img')).objectFit")).toBe('contain');
      }
    }
  });

  it('says when Openverse can’t be reached, while the rest of the editor goes on, and tries again', async () => {
    await open();
    await page.evaluate('window.offline = true');
    await searchFor('coffee');
    const failure = page.getByTestId('stock-failure');
    await expect.poll(() => failure.textContent()).toMatch(/can’t be reached right now/);
    expect(await failure.textContent()).toContain('Images already in Assets keep working as usual.');
    await page.evaluate('window.offline = false');
    await failure.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(tiles).toHaveLength(2);
    expect(await page.getByTestId('stock-failure').count()).toBe(0);
    // A later page that fails is the page tried again, under the photos already shown.
    await page.evaluate('window.offline = true');
    await page.getByRole('button', { name: 'Show more photos' }).click();
    await expect.poll(() => failure.count()).toBe(1);
    await page.evaluate('window.offline = false');
    await failure.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(tiles).toHaveLength(3);
    expect(await page.evaluate('window.searches.at(-1)')).toEqual({ q: 'coffee', orientation: 'any', page: 2 });
  });

  it('looks further when the first page has nothing it can offer, and asks once for a thumbnail it has had', async () => {
    await open();
    await searchFor('rare');
    await expect.poll(() => page.getByTestId('stock-empty').textContent()).toContain('None of the photos found so far');
    // The next page failing is the one tried again, though nothing is shown yet.
    await page.evaluate('window.offline = true');
    await page.getByRole('button', { name: 'Show more photos' }).click();
    await expect.poll(() => page.getByTestId('stock-failure').count()).toBe(1);
    await page.evaluate('window.offline = false');
    await page.getByTestId('stock-failure').getByRole('button', { name: 'Try again' }).click();
    await expect.poll(tiles).toEqual(['A heron in the reeds, by Jo']);
    // The first photo there is to add is chosen, with its credit.
    expect(await page.getByTestId('stock-credit').textContent()).toBe('Photo by Jo on StockSnap ');
    await searchFor('coffee');
    await expect.poll(() => page.locator('.stock-tile img').count()).toBe(2);
    await searchFor('tea');
    await expect.poll(() => page.locator('.stock-tile img').count()).toBe(1);
    await searchFor('coffee');
    await expect.poll(() => page.locator('.stock-tile img').count()).toBe(2);
    expect(await page.evaluate('window.thumbs')).toEqual(['rare-1', 'coffee-1', 'coffee-2', 'tea-1']);
  });

  it('stops a download and stays on the photo, its shape kept as searched meanwhile', async () => {
    await open();
    await searchFor('coffee');
    await expect.poll(tiles).toHaveLength(2);
    await page.getByRole('combobox', { name: 'Shape' }).selectOption('wide');
    await expect.poll(() => page.evaluate('window.searches.at(-1)')).toEqual({ q: 'coffee', orientation: 'wide', page: 1 });
    await expect.poll(tiles).toHaveLength(2);
    await page.evaluate('void (window.downloadHold = new Promise((r) => (window.finishDownload = r)))');
    await page.getByTestId('stock-add').click();
    await expect.poll(() => page.evaluate('window.downloads.length')).toBe(1);
    // A shape can't be chosen while a photo is on its way: it would search again.
    expect(await page.getByRole('combobox', { name: 'Shape' }).isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'Stop' }).click();
    const [[batch]] = await page.evaluate<Array<[string, string]>>('window.downloads');
    expect(await page.evaluate('window.released')).toEqual([batch]);
    expect(await page.getByRole('dialog', { name: 'Stock photos' }).count()).toBe(1);
    expect(await page.getByTestId('stock-add').isDisabled()).toBe(false);
    expect(await page.getByRole('combobox', { name: 'Shape' }).isDisabled()).toBe(false);
    expect(await page.getByRole('combobox', { name: 'Shape' }).inputValue()).toBe('wide');
    // The download finishing after it was stopped hands nothing on.
    await page.evaluate('window.finishDownload()');
    await page.waitForTimeout(50);
    expect(await page.evaluate('window.downloaded')).toEqual([]);
    expect(await page.getByRole('dialog', { name: 'Stock photos' }).count()).toBe(1);
  });

  it('drops the answer to a search the author has moved on from, and narrows a search by shape at once', async () => {
    await open();
    await page.evaluate('window.holds.push(new Promise((r) => (window.releaseFirst = r)))');
    await searchFor('coffee');
    await expect.poll(() => page.evaluate('window.searches.length')).toBe(1);
    await searchFor('tea');
    await expect.poll(tiles).toEqual(['Green tea in a glass, by Mei Lin']);
    await page.evaluate('window.releaseFirst()');
    await page.waitForTimeout(50);
    expect(await tiles()).toEqual(['Green tea in a glass, by Mei Lin']);
    // Each new search called the last one's thumbnails off.
    expect(await page.evaluate('window.cancels')).toBeGreaterThanOrEqual(2);
    await page.getByRole('combobox', { name: 'Shape' }).selectOption('tall');
    await expect.poll(() => page.evaluate('window.searches.at(-1)')).toEqual({ q: 'tea', orientation: 'tall', page: 1 });
  });

  it('calls off a download under way, and every search, when it is closed', async () => {
    await open();
    await searchFor('coffee');
    await expect.poll(tiles).toHaveLength(2);
    await page.evaluate('void (window.downloadHold = new Promise((r) => (window.finishDownload = r)))');
    await page.getByTestId('stock-add').click();
    await expect.poll(() => page.evaluate('window.downloads.length')).toBe(1);
    expect(await page.locator('.stock-busy').textContent()).toContain('Downloading the photo');
    const cancels = await page.evaluate<number>('window.cancels');
    await page.keyboard.press('Escape');
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    const [[batch]] = await page.evaluate<Array<[string, string]>>('window.downloads');
    expect(await page.evaluate('window.released')).toEqual([batch]);
    expect(await page.evaluate<number>('window.cancels')).toBe(cancels + 1);
    // The download finishing after it closed imports nothing.
    await page.evaluate('window.finishDownload()');
    await page.waitForTimeout(50);
    expect(await page.evaluate('window.downloaded')).toEqual([]);
  });
});
