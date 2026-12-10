/**
 * Stock photo search (#5205): only Openverse is asked, over HTTPS, for photos under licences that ask nothing of a site;
 * a result is offered only with an HTTPS file and page; a photo chosen is downloaded from the address the search gave,
 * named by its title, with its credit kept here for the import; and a failure says what the author can do.
 */
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { SafeFetch, SafeFetchOptions, SafeFetchResult } from '../../src/main/safe-fetch';
import type { ImageFetcher } from '../../src/main/sources/run';
import { STOCK_PAGE_SIZE, stockCredit, stockLicenseName, stockSourceName } from '@shared/stock-photos';

// What happens as a downloaded photo is renamed: the moment between its download and its credit being kept.
const renaming = vi.hoisted(() => ({ hook: null as null | (() => void) }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const rename: typeof real.rename = async (from, to) => {
    renaming.hook?.();
    return real.rename(from, to);
  };
  return { ...real, default: { ...real, rename }, rename };
});

// The importer's checks load the media worker's module, which this process stands in for.
vi.mock('electron', async () => {
  const { InlineMediaWorker } = await import('./inline-media-worker');
  return { utilityProcess: { fork: () => new InlineMediaWorker() } };
});

const { StockPhotos, altFromTitle, readStockQuery, readStockResult, stockFileName, stockSearchUrl } =
  await import('../../src/main/stock-photos');
const { stopMediaWorker } = await import('../../src/main/project/assets');
afterAll(() => stopMediaWorker());

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-stock-')));
  dirs.push(d);
  return d;
};
afterEach(() => void dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const ID = '63807d59-9355-4ee8-b10f-7cc9d230597c';
const ID2 = '0b6b0a52-1111-4ee8-b10f-7cc9d230597c';
const ID3 = '5d2f8c1e-2222-4ee8-b10f-7cc9d230597c';
/** One result as Openverse gives it. */
const result = (over: Record<string, unknown> = {}) => ({
  id: ID,
  title: 'A cup of coffee on a wooden table',
  foreign_landing_url: 'https://stocksnap.io/photo/coffee-ABC123',
  url: 'https://cdn.stocksnap.io/img-thumbs/960w/coffee_ABC123.jpg',
  creator: 'Ana Ruiz',
  creator_url: 'https://stocksnap.io/author/ana',
  license: 'cc0',
  license_version: '1.0',
  license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
  provider: 'stocksnap',
  source: 'stocksnap',
  width: 960,
  height: 640,
  mature: false,
  thumbnail: `https://api.openverse.org/v1/images/${ID}/thumb/`,
  ...over
});
const page = (results: unknown[], count = results.length) => ({ result_count: count, page_count: 3, page_size: 20, page: 1, results });

const ok = (body: Buffer, over: Partial<Extract<SafeFetchResult, { ok: true }>> = {}): SafeFetchResult => ({
  ok: true,
  url: '',
  status: 200,
  contentType: 'application/json',
  sniffed: 'text',
  size: body.length,
  bytes: body,
  redirected: false,
  ...over
});
const json = (v: unknown) => ok(Buffer.from(JSON.stringify(v)));
/** A network that answers each address from `answers`, recording what was asked and how. */
function network(answer: (url: string, o: SafeFetchOptions) => SafeFetchResult | Promise<SafeFetchResult>) {
  const asked: Array<{ url: string; o: SafeFetchOptions }> = [];
  const fetch = vi.fn<SafeFetch>(async (url, o) => {
    asked.push({ url, o });
    return answer(url, o);
  });
  return { fetch, asked };
}

const jpeg = async () =>
  new Uint8Array(
    await sharp({ create: { width: 12, height: 8, channels: 3, background: '#8a5a3c' } })
      .jpeg()
      .toBuffer()
  );

describe('a stock photo search', () => {
  it('asks Openverse alone, over HTTPS, for photographs under CC0 or the Public Domain Mark', async () => {
    const url = new URL(stockSearchUrl({ q: 'coffee shop', orientation: 'wide', page: 2 }));
    expect(url.origin + url.pathname).toBe('https://api.openverse.org/v1/images/');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: 'coffee shop',
      license: 'cc0,pdm',
      category: 'photograph',
      aspect_ratio: 'wide',
      mature: 'false',
      page: '2',
      page_size: String(STOCK_PAGE_SIZE)
    });
    // Any shape asks for every shape.
    expect(new URL(stockSearchUrl({ q: 'tea', orientation: 'any', page: 1 })).searchParams.has('aspect_ratio')).toBe(false);

    const net = network(() => json(page([result()])));
    const stock = new StockPhotos({ fetch: net.fetch });
    const got = await stock.search({ q: '  coffee   shop ', orientation: 'tall', page: 1 });
    expect(got).toMatchObject({ ok: true, total: 1, page: 1, pages: 3 });
    expect(net.asked).toHaveLength(1);
    const { url: asked, o } = net.asked[0];
    expect(new URL(asked).searchParams.get('q')).toBe('coffee shop');
    expect(o).toMatchObject({ httpsOnly: true, redirects: 'refuse' });
    expect(o.checkHop!(new URL('https://api.openverse.org/v1/images/'), null)).toBeNull();
    expect(o.checkHop!(new URL('https://elsewhere.example/v1/images/'), null)).toMatch(/only on Openverse/);
  });

  it('takes only a search it can send', () => {
    expect(readStockQuery({ q: 'dogs', orientation: 'square', page: 3 })).toEqual({ q: 'dogs', orientation: 'square', page: 3 });
    expect(readStockQuery({ q: 'dogs', orientation: 'sideways' })).toEqual({ q: 'dogs', orientation: 'any', page: 1 });
    for (const bad of [
      null,
      'dogs',
      { q: '' },
      { q: '   ' },
      { q: 'x'.repeat(201) },
      { q: 'dogs', page: 0 },
      { q: 'dogs', page: 13 },
      { q: 'dogs', page: 1.5 }
    ])
      expect(readStockQuery(bad), JSON.stringify(bad)).toBeNull();
  });

  it('offers a photo only under a licence that asks nothing, with an HTTPS file and page, never one marked mature', () => {
    const photo = readStockResult(result())!.photo;
    expect(photo).toEqual({
      id: ID,
      title: 'A cup of coffee on a wooden table',
      creator: 'Ana Ruiz',
      creatorUrl: 'https://stocksnap.io/author/ana',
      license: 'cc0',
      licenseVersion: '1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      landingUrl: 'https://stocksnap.io/photo/coffee-ABC123',
      source: 'stocksnap',
      sourceName: 'StockSnap',
      width: 960,
      height: 640
    });
    // The file's own address never leaves the main process.
    expect(JSON.stringify(photo)).not.toContain('cdn.stocksnap.io');
    // The licence's own deed, whatever address the result gives: the Public Domain Mark never links to CC0's.
    expect(readStockResult(result({ license: 'pdm' }))?.photo).toMatchObject({
      license: 'pdm',
      licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/'
    });
    expect(readStockResult(result({ license_url: 'https://example.com/anything' }))?.photo.licenseUrl).toBe(
      'https://creativecommons.org/publicdomain/zero/1.0/'
    );
    // A collection's name is the result's own, never something every object has.
    expect(readStockResult(result({ source: 'constructor', provider: 'constructor' }))?.photo.sourceName).toBe('Constructor');
    // A collection named by its provider alone, when its source says nothing.
    expect(readStockResult(result({ source: '---', provider: 'flickr' }))?.photo.sourceName).toBe('Flickr');
    expect(readStockResult(result({ source: '', provider: 'flickr' }))?.photo.sourceName).toBe('Flickr');
    // Its source first, when both name one.
    expect(readStockResult(result({ source: 'wikimedia', provider: 'flickr' }))?.photo.sourceName).toBe('Wikimedia Commons');
    for (const bad of [
      { license: 'by' },
      { license: 'by-sa' },
      { license: 'by-nc' },
      { url: 'http://cdn.stocksnap.io/a.jpg' },
      { url: 'ftp://cdn.stocksnap.io/a.jpg' },
      { url: undefined },
      { foreign_landing_url: 'http://stocksnap.io/photo/1' },
      { id: '../../etc' },
      { mature: true },
      // No collection to credit it to.
      { source: '', provider: '' },
      { source: ' - ', provider: undefined },
      { source: '---', provider: '...' }
    ])
      expect(readStockResult(result(bad)), JSON.stringify(bad)).toBeNull();
    // A creator's page that isn't HTTPS is left out, and the credit still names them.
    const plain = readStockResult(result({ creator_url: 'http://example.com/ana' }))!.photo;
    expect(plain.creatorUrl).toBeUndefined();
    expect(plain.creator).toBe('Ana Ruiz');
  });

  it('keeps each photo once, and the results’ order', async () => {
    const net = network(() => json(page([result(), result({ id: ID2, title: 'Latte art' }), result(), result({ license: 'by' })])));
    const got = await new StockPhotos({ fetch: net.fetch }).search({ q: 'coffee', orientation: 'any', page: 1 });
    expect(got.ok && got.photos.map((p) => p.id)).toEqual([ID, ID2]);
  });

  it('says when Openverse can’t be reached, is busy or sends nonsense, without throwing', async () => {
    const say = async (answer: SafeFetchResult) =>
      new StockPhotos({ fetch: network(() => answer).fetch }).search({ q: 'coffee', orientation: 'any', page: 1 });
    const fail = (code: Extract<SafeFetchResult, { ok: false }>['code'], status?: number): SafeFetchResult => ({
      ok: false,
      code,
      message: 'x',
      host: 'api.openverse.org',
      redirected: false,
      ...(status ? { status } : {})
    });
    expect(await say(fail('network'))).toEqual({ ok: false, message: expect.stringMatching(/can’t be reached/), offline: true });
    expect(await say(fail('not-found'))).toMatchObject({ ok: false, offline: true });
    expect(await say(fail('timeout'))).toMatchObject({ ok: false, offline: true });
    expect(await say(fail('http-status', 429))).toEqual({ ok: false, message: expect.stringMatching(/too many searches/) });
    expect(await say(fail('http-status', 503))).toMatchObject({ ok: false, offline: true });
    expect(await say(ok(Buffer.from('<html>')))).toMatchObject({ ok: false, message: expect.stringMatching(/couldn’t be read/) });
    expect(await say(json({ results: 'none' }))).toMatchObject({ ok: false });
  });

  it('asks nothing more for a minute once Openverse says this computer has asked too often', async () => {
    let now = 1_000;
    let busy = true;
    const net = network((url) =>
      busy && !url.includes('/thumb/')
        ? { ok: false, code: 'http-status', status: 429, message: 'x', host: 'api.openverse.org', redirected: false }
        : json(page([result()]))
    );
    const stock = new StockPhotos({ fetch: net.fetch, now: () => now });
    const query = { q: 'coffee', orientation: 'any', page: 1 } as const;
    expect(await stock.search(query)).toMatchObject({ ok: false, message: expect.stringMatching(/too many searches/) });
    busy = false;
    now += 30_000;
    expect(await stock.search(query)).toMatchObject({ ok: false, message: expect.stringMatching(/too many searches/) });
    expect(net.asked).toHaveLength(1);
    now += 31_000;
    expect(await stock.search(query)).toMatchObject({ ok: true });
    expect(net.asked).toHaveLength(2);
  });

  it('waits after too many thumbnails only for thumbnails, and after too many searches only for searches', async () => {
    let now = 1_000;
    let busy: 'search' | 'thumb' | null = 'thumb';
    const tooMany: SafeFetchResult = {
      ok: false,
      code: 'http-status',
      status: 429,
      message: 'x',
      host: 'api.openverse.org',
      redirected: false
    };
    const net = network((url) => {
      const thumb = url.includes('/thumb/');
      if (busy === (thumb ? 'thumb' : 'search')) return tooMany;
      return thumb ? ok(Buffer.from([0xff, 0xd8, 0xff]), { sniffed: 'jpeg' }) : json(page([result()]));
    });
    const stock = new StockPhotos({ fetch: net.fetch, now: () => now });
    const query = { q: 'coffee', orientation: 'any', page: 1 } as const;
    expect(await stock.search(query)).toMatchObject({ ok: true });
    expect(await stock.thumbnail(ID)).toBeNull();
    busy = null;
    // Thumbnails wait their minute; searches go on.
    expect(await stock.thumbnail(ID)).toBeNull();
    expect(await stock.search(query)).toMatchObject({ ok: true });
    now += 61_000;
    expect(await stock.thumbnail(ID)).toMatch(/^data:image\/jpeg;base64,/);
    // And the other way about.
    busy = 'search';
    expect(await stock.search(query)).toMatchObject({ ok: false, message: expect.stringMatching(/too many searches/) });
    busy = null;
    expect(await stock.search(query)).toMatchObject({ ok: false, message: expect.stringMatching(/too many searches/) });
    expect(await stock.thumbnail(ID)).toMatch(/^data:image\/jpeg;base64,/);
    expect(net.asked.map((a) => (a.url.includes('/thumb/') ? 'thumb' : 'search'))).toEqual([
      'search',
      'thumb',
      'search',
      'thumb',
      'search',
      'thumb'
    ]);
  });

  it('calls off a search and thumbnails under way once it is canceled', async () => {
    const signals: AbortSignal[] = [];
    const net = network(
      (_url, o) =>
        new Promise((resolve) => {
          signals.push(o.signal!);
          o.signal!.addEventListener('abort', () =>
            resolve({ ok: false, code: 'cancelled', message: 'Canceled.', host: '', redirected: false })
          );
        })
    );
    const stock = new StockPhotos({ fetch: net.fetch });
    const going = stock.search({ q: 'coffee', orientation: 'any', page: 1 });
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    stock.cancel();
    expect(await going).toEqual({ ok: false, message: 'Canceled.' });
    // A new search after it is not called off.
    expect(stock['session'].signal.aborted).toBe(false);
  });
});

describe('a found photo’s thumbnail', () => {
  it('comes from Openverse as a data URL, a few at a time, and only for a photo the search found', async () => {
    const thumb = Buffer.from(await jpeg());
    let running = 0;
    let most = 0;
    const net = network(async (url) => {
      if (url.includes('/thumb/')) {
        running++;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        return ok(thumb, { contentType: 'image/jpeg', sniffed: 'jpeg' });
      }
      const ids = Array.from({ length: 10 }, (_, i) => `${String(i).padStart(8, '0')}-9355-4ee8-b10f-7cc9d230597c`);
      return json(page(ids.map((id) => result({ id }))));
    });
    const stock = new StockPhotos({ fetch: net.fetch });
    const found = await stock.search({ q: 'coffee', orientation: 'any', page: 1 });
    if (!found.ok) throw new Error(found.message);
    const thumbs = await Promise.all(found.photos.map((p) => stock.thumbnail(p.id)));
    expect(thumbs.every((t) => t?.startsWith('data:image/jpeg;base64,'))).toBe(true);
    expect(most).toBeLessThanOrEqual(4);
    const asked = net.asked.filter((a) => a.url.includes('/thumb/'));
    expect(asked[0].url).toBe(`https://api.openverse.org/v1/images/${found.photos[0].id}/thumb/`);
    // Asking for a JPEG: Openverse answers 406 to image/* or WebP first for a thumbnail it makes on request.
    expect(asked[0].o).toMatchObject({
      httpsOnly: true,
      redirects: 'refuse',
      accept: 'image/jpeg,*/*;q=0.8',
      expect: expect.arrayContaining(['jpeg'])
    });
    // An ID no search found is never asked for.
    const before = net.asked.length;
    expect(await stock.thumbnail(ID2)).toBeNull();
    expect(await stock.thumbnail('../../admin')).toBeNull();
    expect(net.asked).toHaveLength(before);
  });
});

describe('downloading a stock photo', () => {
  it('fetches the file the search found, names it by its title and keeps its credit for the import', async () => {
    const body = await jpeg();
    const fetched: string[] = [];
    const fetchImage: ImageFetcher = async (url, _max, _signal, check) => {
      fetched.push(url);
      expect(check(url)).toBeNull();
      return { bytes: body, size: body.length, mime: 'image/jpeg' };
    };
    const stock = new StockPhotos({ fetch: network(() => json(page([result()]))).fetch, download: { fetchImage } });
    await stock.search({ q: 'coffee', orientation: 'any', page: 1 });
    const dir = temp();
    const got = await stock.download('batch-1', ID, dir, new AbortController().signal);
    expect(fetched).toEqual(['https://cdn.stocksnap.io/img-thumbs/960w/coffee_ABC123.jpg']);
    if (!('path' in got)) throw new Error(got.problem);
    expect(basename(got.path)).toBe('A cup of coffee on a wooden table.jpg');
    expect(readdirSync(join(dir, '1'))).toEqual(['A cup of coffee on a wooden table.jpg']);
    const credits = stock.creditsFor([got.path, join(dir, 'other.jpg')]);
    expect([...credits!.keys()]).toEqual([got.path]);
    expect(credits!.get(got.path)).toEqual({
      alt: 'A cup of coffee on a wooden table',
      source: {
        provider: 'openverse',
        id: ID,
        title: 'A cup of coffee on a wooden table',
        creator: 'Ana Ruiz',
        creatorUrl: 'https://stocksnap.io/author/ana',
        license: 'cc0',
        licenseVersion: '1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        landingUrl: 'https://stocksnap.io/photo/coffee-ABC123',
        source: 'stocksnap'
      }
    });
    // Released with its batch, the credit goes.
    stock.release('batch-1');
    expect(stock.creditsFor([got.path])).toBeUndefined();
  });

  it('downloads nothing for a photo no search found, and keeps no credit for one that failed', async () => {
    const fetchImage = vi.fn<ImageFetcher>(async () => ({ bytes: new TextEncoder().encode('<html></html>'), mime: 'text/html' }));
    const stock = new StockPhotos({ fetch: network(() => json(page([result()]))).fetch, download: { fetchImage } });
    const unknown = await stock.download('b', ID, temp(), new AbortController().signal);
    expect(unknown).toMatchObject({ problem: expect.stringMatching(/Search again/) });
    expect(fetchImage).not.toHaveBeenCalled();
    await stock.search({ q: 'coffee', orientation: 'any', page: 1 });
    const page2 = await stock.download('b', ID, temp(), new AbortController().signal);
    expect(page2).toMatchObject({ problem: expect.stringMatching(/web page/) });
    expect(stock.creditsFor(['anything'])).toBeUndefined();
  });

  it('keeps no credit for a photo whose batch was released as it arrived', async () => {
    const body = await jpeg();
    const released = new AbortController();
    const stock = new StockPhotos({
      fetch: network(() => json(page([result()]))).fetch,
      download: { fetchImage: async () => ({ bytes: body, mime: 'image/jpeg' }) }
    });
    await stock.search({ q: 'coffee', orientation: 'any', page: 1 });
    // Released once the file is down, as it is given its name.
    renaming.hook = () => released.abort();
    try {
      expect(await stock.download('b', ID, temp(), released.signal)).toMatchObject({ problem: 'Canceled.' });
    } finally {
      renaming.hook = null;
    }
    expect(stock['credits'].size).toBe(0);
  });

  it('forgets a batch’s credit when that batch is released, and keeps the others’', async () => {
    const body = await jpeg();
    const stock = new StockPhotos({
      fetch: network(() =>
        json(
          page([
            result(),
            result({ id: ID2, title: 'Latte art on a flat white' }),
            result({ id: ID3, title: 'An espresso in a glass cup' })
          ])
        )
      ).fetch,
      download: { fetchImage: async () => ({ bytes: body, mime: 'image/jpeg' }) }
    });
    await stock.search({ q: 'coffee', orientation: 'any', page: 1 });
    const one = await stock.download('one', ID, temp(), new AbortController().signal);
    const two = await stock.download('two', ID2, temp(), new AbortController().signal);
    const three = await stock.download('three', ID3, temp(), new AbortController().signal);
    const [a, b, c] = [one, two, three].map((g) => ('path' in g ? g.path : ''));
    // The one between: neither the first kept nor the last.
    stock.release('two');
    expect([...stock.creditsFor([a, b, c])!.keys()]).toEqual([a, c]);
  });

  it('forgets everything once the editor that searched is gone', async () => {
    const body = await jpeg();
    const stock = new StockPhotos({
      fetch: network(() => json(page([result()]))).fetch,
      download: { fetchImage: async () => ({ bytes: body, mime: 'image/jpeg' }) }
    });
    await stock.search({ q: 'coffee', orientation: 'any', page: 1 });
    const got = await stock.download('b', ID, temp(), new AbortController().signal);
    stock.releaseAll();
    expect(stock.creditsFor(['path' in got ? got.path : ''])).toBeUndefined();
    expect(await stock.download('b2', ID, temp(), new AbortController().signal)).toMatchObject({ problem: expect.any(String) });
  });
});

describe('a stock photo’s words', () => {
  it('suggests alt text from a title that says what the photo shows, and none from a file’s name or a code', () => {
    expect(altFromTitle('A cup of coffee on a wooden table')).toBe('A cup of coffee on a wooden table');
    expect(altFromTitle('  woman   reading in a café ')).toBe('Woman reading in a café');
    expect(altFromTitle('File:Golden_Gate_Bridge_at_sunset.jpg')).toBe('Golden Gate Bridge at sunset');
    expect(altFromTitle('mountain-lake-reflection')).toBe('Mountain lake reflection');
    expect(altFromTitle('Whiteface Mountain - Lake Placid - New York -')).toBe('Whiteface Mountain - Lake Placid - New York');
    expect(altFromTitle(' – Harbour at dawn: ')).toBe('Harbour at dawn');
    for (const none of [
      '',
      'IMG_4821',
      'DSC01234.JPG',
      'P1020304',
      'Q0TZQ2G7VE',
      'coffee',
      '2019-05-04 12:33:10',
      'Untitled 3',
      'x'.repeat(400)
    ])
      expect(altFromTitle(none), none).toBe('');
  });

  it('names the file by the title, else by its collection, with nothing a file system refuses', () => {
    const photo = readStockResult(result())!.photo;
    expect(stockFileName(photo, '.jpg')).toBe('A cup of coffee on a wooden table.jpg');
    expect(stockFileName({ ...photo, title: 'IMG_2231' }, '.jpg')).toBe('StockSnap photo.jpg');
    expect(stockFileName({ ...photo, title: 'Coffee: a / love story?' }, '.png')).toBe('Coffee a love story.png');
    // Never a name Windows keeps for a device, whatever follows its first dot.
    expect(stockFileName({ ...photo, title: 'CON. Mountain lake' }, '.jpg')).toBe('Stock photo CON. Mountain lake.jpg');
    expect(stockFileName({ ...photo, title: 'Aux cables on a desk' }, '.jpg')).toBe('Aux cables on a desk.jpg');
  });

  it('credits a photo by its creator, its collection and its licence', () => {
    expect(stockSourceName('wikimedia')).toBe('Wikimedia Commons');
    expect(stockSourceName('some_museum')).toBe('Some museum');
    expect(stockLicenseName('cc0', '1.0')).toBe('CC0 1.0');
    expect(stockLicenseName('pdm', '1.0')).toBe('Public Domain Mark 1.0');
    expect(stockCredit({ creator: 'Ana Ruiz', source: 'stocksnap', license: 'cc0', licenseVersion: '1.0' })).toBe(
      'Photo by Ana Ruiz on StockSnap (CC0 1.0)'
    );
    expect(stockCredit({ source: 'flickr', license: 'pdm' })).toBe('Photo from Flickr (Public Domain Mark)');
  });
});
