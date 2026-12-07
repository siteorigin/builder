/**
 * What the assistant fetches of the web is read off the main process (#4290). Pages and sitemaps are read on real task
 * threads (the app's pool and memory limits, running the app's own tasks from source) exactly as on the main process,
 * even a hostile page as large as a fetch reads; a run or map stopped while one is being read stops waiting for it,
 * and a map out of time while reading a sitemap says so rather than calling it failed; a thread that fails fails only
 * that page; and a gzip sitemap is unpacked on zlib's own threads, within the same limit.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createThreadPool,
  spawnThread,
  THREAD_BYTE_BUDGET,
  ThreadTaskError,
  type ThreadPool,
  type ThreadRun
} from '../../src/main/thread-pool';
import extractTask from '../../src/main/thread-tasks/extract-web-page';
import parseTask from '../../src/main/thread-tasks/parse-sitemap';
import { extractText, extractWebPage } from '../../src/main/web-page/extract';
import { fetchPage, MAX_PAGE_BYTES, WebPageError, type FetchedPage } from '../../src/main/web-page/fetch';
import { createWebPageHost } from '../../src/main/web-page/host';
import { threadParser, type WebPageParser } from '../../src/main/web-page/parse';
import { mapSite } from '../../src/main/web-page/sitemap';
import { MAX_SITEMAP_LOCS, parseSitemap } from '../../src/main/web-page/sitemap-parse';
import { inProcessParser } from './web-page-parser';

/** zlib's gunzip, held before it answers while `hold` is set, counting the times it is asked; `onStart` runs as it starts. */
const gate = vi.hoisted(() => ({ started: 0, hold: null as Promise<void> | null, onStart: null as (() => void) | null }));
vi.mock('node:zlib', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:zlib')>();
  const gunzip = (bytes: Buffer, opts: object, done: (e: Error | null, out: Buffer) => void) => {
    gate.started++;
    gate.onStart?.();
    const held = gate.hold;
    real.gunzip(bytes, opts, (e, out) => void (held ?? Promise.resolve()).then(() => done(e, out)));
  };
  return { ...real, gunzip };
});

const FIXTURE = resolve('tests/unit/fixtures/thread-tasks-worker.ts');

let pool: ThreadPool | null = null;
const exits: Array<Promise<unknown>> = [];
const servers: Server[] = [];
afterEach(async () => {
  pool?.stop();
  pool = null;
  await Promise.all(exits.splice(0));
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  gate.started = 0;
  gate.hold = null;
  gate.onStart = null;
});

/** A parser on real task threads with the app's own options, its memory limit included, and the tasks it sent. */
function threads(size = 2) {
  const p = createThreadPool(
    () => {
      const t = spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'], env: { TSX_TSCONFIG_PATH: resolve('tsconfig.node.json') } });
      exits.push(new Promise((done) => (t as Worker).once('exit', done)));
      return t;
    },
    { size }
  );
  pool = p;
  const ran: string[] = [];
  const run = ((task: string, job: ThreadRun<never>) => (ran.push(task), p.run(task, job))) as ThreadPool['run'];
  return { parser: threadParser(run), ran };
}

const PAGE = `<!doctype html><html lang="en"><head><title>Acme &amp; Co</title><base href="https://a.test/d/">
  <meta name="description" content="We make   things"><meta property="og:image" content="/og.png"><link rel="canonical" href="/home">
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter"><style>body{font-family:Inter,sans-serif}</style></head>
  <body><nav><a href="/">Home</a><a href="about">About</a></nav><h1>Hello <img src="/w.png" alt="world"></h1>
  <p>Caf&eacute; &copy 2026 &#x1F600; a&#0;b</p><ul><li>One<li>Two</ul><table><tr><td>a<td>b</table><pre>  keep
    this</pre><template><a href="/t">t</a></template><svg><a href="/s">s</a></svg><a href="mailto:x@a.test">Mail</a></body></html>`;
/** Pages of nothing but one piece, as large as a fetch reads, with a picture at the very end. */
const hostile = (piece: string) => `${piece.repeat(Math.floor((MAX_PAGE_BYTES - 30) / piece.length))}<img src="/last.jpg">`;
const SITEMAPS = [
  `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "]>">]><s:urlset xmlns:s="http://www.sitemaps.org/schemas/sitemap/0.9">
    <s:url><s:loc> https://a.test/?a=1&amp;b=2 </s:loc><image:loc>https://a.test/i.png</image:loc></s:url>
    <s:url><s:loc><![CDATA[https://a.test/c&amp;d]]></s:loc></s:url></s:urlset>`,
  '<sitemapindex><sitemap><loc>https://a.test/one.xml</loc></sitemap><!-- <sitemap><loc>https://a.test/no.xml</loc></sitemap> --></sitemapindex>',
  'https://a.test/x\r\nnot an address\nhttps://a.test/y',
  '<html><body>Not found</body></html>',
  `<urlset>${'<url><loc>https://a.test/p</loc></url>'.repeat(MAX_SITEMAP_LOCS + 1)}</urlset>`
];

describe('reading on the task threads', () => {
  it('has each task answer with what its function reads', async () => {
    expect(await extractTask({ body: PAGE, address: 'https://a.test/x', type: 'html' })).toEqual({
      value: extractWebPage(PAGE, 'https://a.test/x')
    });
    expect(await extractTask({ body: 'a\r\nb', address: 'https://a.test/a.txt', type: 'text' })).toEqual({ value: extractText('a\r\nb') });
    expect(await parseTask({ body: SITEMAPS[0] })).toEqual({ value: parseSitemap(SITEMAPS[0]) });
  });

  it('reads pages, text files and sitemaps exactly as the main process would', async () => {
    const { parser, ran } = threads();
    const signal = new AbortController().signal;
    expect(await parser.page({ body: PAGE, address: 'https://a.test/x', type: 'html' }, signal)).toEqual(
      extractWebPage(PAGE, 'https://a.test/x')
    );
    const text = `Line one\r\nLine\u0001 two\r${'x'.repeat(200_100)}`;
    const plain = await parser.page({ body: text, address: 'https://a.test/notes.txt', type: 'text' }, signal);
    expect(plain).toEqual(extractText(text));
    expect(plain).toMatchObject({ plain: true, cutShort: true });
    for (const body of SITEMAPS) expect(await parser.sitemap(body, signal)).toEqual(parseSitemap(body));
    expect((await parser.sitemap(SITEMAPS[4], signal)).cutShort).toBe(true);
    expect(new Set(ran)).toEqual(new Set(['extract-web-page', 'parse-sitemap']));
  }, 60_000);

  it.each([
    ['lone brackets', '< '],
    ['character references', '&amp;'],
    ['words', 'word '],
    ['cells', '<td>x']
  ])(
    'reads a page of nothing but %s, as large as a fetch reads, within a thread’s memory',
    async (_what, piece) => {
      const { parser } = threads(1);
      const html = hostile(piece);
      const page = await parser.page({ body: html, address: 'https://a.test/', type: 'html' }, new AbortController().signal);
      expect(page.images).toEqual([{ src: 'https://a.test/last.jpg', alt: '' }]);
      expect(page.text).toHaveLength(200_000);
      expect(page.cutShort).toBe(true);
      expect(page).toEqual(extractWebPage(html, 'https://a.test/'));
    },
    60_000
  );

  it('asks no more of the threads than they have for the largest page a fetch reads', async () => {
    const asked: number[] = [];
    const run = ((_task: string, job: ThreadRun<never>) => (asked.push(job.bytes), Promise.resolve(null))) as ThreadPool['run'];
    const parser = threadParser(run);
    const signal = new AbortController().signal;
    const largest = 'x'.repeat(MAX_PAGE_BYTES);
    await parser.page({ body: largest, address: `https://a.test/${'p'.repeat(2000)}`, type: 'html' }, signal);
    await parser.sitemap(largest, signal);
    expect(asked).toHaveLength(2);
    // At least the text itself, two bytes a character, and never more than the threads have.
    for (const bytes of asked) expect(bytes > 2 * MAX_PAGE_BYTES && bytes <= THREAD_BYTE_BUDGET, String(bytes)).toBe(true);
  });

  it('stops waiting for a page when it is stopped, and reads the next one', async () => {
    const { parser } = threads(1);
    const stop = new AbortController();
    const reading = parser.page({ body: hostile('< '), address: 'https://a.test/', type: 'html' }, stop.signal);
    stop.abort(new Error('the run stopped'));
    await expect(reading).rejects.toBe(stop.signal.reason);
    const next = await parser.page({ body: '<h1>Next</h1>', address: 'https://a.test/', type: 'html' }, new AbortController().signal);
    expect(next.headings).toEqual([{ level: 1, text: 'Next' }]);
  }, 60_000);

  it('fails only the page whose thread failed, in words for the model', async () => {
    const run = (() => Promise.reject(new ThreadTaskError('worker-failed', 'The thread failed.'))) as unknown as ThreadPool['run'];
    const parser = threadParser(run);
    const signal = new AbortController().signal;
    await expect(parser.page({ body: '<p>x', address: 'https://a.test/', type: 'html' }, signal)).rejects.toEqual(
      new WebPageError('failed', 'The page could not be read. Try again later, or ask the author for the page’s text.')
    );
    await expect(parser.sitemap('<urlset>', signal)).rejects.toMatchObject({
      kind: 'failed',
      message: 'The sitemap could not be read. Try again later.'
    });
  });
});

type Reply = { status?: number; type?: string; body: string | Buffer };
/** A site on this computer, read as though it were public, answering by path. */
async function site(routes: Record<string, Reply>) {
  const server = createServer((req, res) => {
    const r = routes[req.url!];
    if (!r) return res.writeHead(404, { 'content-type': 'text/html' }).end('<h1>Not found</h1>');
    res.writeHead(r.status ?? 200, { 'content-type': r.type ?? 'text/html; charset=utf-8' }).end(r.body);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: (server.address() as AddressInfo).port,
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    isPublic: () => true
  };
}

describe('the assistant’s reads, on the threads', () => {
  const ROUTES: Record<string, Reply> = {
    '/': { body: '<title>Acme</title><nav><a href="/about">About</a></nav><a href="/contact">Contact</a>' },
    '/robots.txt': { type: 'text/plain', body: 'Sitemap: http://acme.com/sitemap.xml.gz' },
    '/sitemap.xml.gz': {
      type: 'application/gzip',
      body: gzipSync('<urlset><url><loc>http://acme.com/blog/one</loc></url><url><loc>http://acme.com/about</loc></url></urlset>')
    },
    '/notes.txt': { type: 'text/plain', body: 'Plain\r\nwords' }
  };

  it('reads and maps a site as the main process would, each page and sitemap on a thread', async () => {
    const env = await site(ROUTES);
    const { parser, ran } = threads();
    const read = async (p: WebPageParser) => {
      const host = createWebPageHost(new AbortController().signal, { ...env, parser: p });
      host.name('See http://acme.com/ and http://acme.com/notes.txt');
      return {
        page: await host.read('http://acme.com/'),
        text: await host.read('http://acme.com/notes.txt'),
        map: await host.map('http://acme.com/')
      };
    };
    const threaded = await read(parser);
    expect(threaded).toEqual(await read(inProcessParser));
    expect(threaded.page).toMatchObject({ ok: true, page: { title: 'Acme' } });
    expect(threaded.text).toMatchObject({ ok: true, page: { plain: true, text: 'Plain\nwords' } });
    expect(threaded.map).toMatchObject({ ok: true, site: { sitemaps: ['http://acme.com/sitemap.xml.gz'], partial: null } });
    expect(threaded.map.ok && threaded.map.site.pages.map((p) => [p.path, p.source])).toContainEqual(['/blog/one', 'sitemap']);
    expect(ran).toEqual(['extract-web-page', 'extract-web-page', 'extract-web-page', 'parse-sitemap']);
  }, 60_000);

  it.each([
    ['the thread’s answer arrives as it stops', 'answer'],
    ['it stops while the thread reads', 'abort']
  ])('gives a page whose run stopped as stopped, and keeps nothing of it, when %s', async (_when, how) => {
    const env = await site(ROUTES);
    const stop = new AbortController();
    let reading = 0;
    const parser: WebPageParser = {
      ...inProcessParser,
      page: (page, signal) => {
        reading++;
        stop.abort();
        return how === 'answer' ? Promise.resolve(extractWebPage(page.body, page.address)) : Promise.reject(signal.reason);
      }
    };
    const host = createWebPageHost(stop.signal, { ...env, parser });
    host.name('http://acme.com/');
    expect(await host.read('http://acme.com/')).toEqual({ ok: false, kind: 'cancelled', message: 'Canceled' });
    expect(reading).toBe(1);
    // None of its links was allowed.
    expect(host.allows('http://acme.com/contact')).toBeNull();
    // Nothing of the page was kept: the stopped run reads nothing more.
    expect(await host.read('http://acme.com/')).toMatchObject({ ok: false, kind: 'cancelled' });
    expect(reading).toBe(1);
  });

  it('fails a read or map whose page a thread could not read, and notes a sitemap it could not', async () => {
    const env = await site(ROUTES);
    const broken = new WebPageError('failed', 'The page could not be read. Try again later, or ask the author for the page’s text.');
    const host = createWebPageHost(new AbortController().signal, {
      ...env,
      parser: { ...inProcessParser, page: () => Promise.reject(broken) }
    });
    host.name('http://acme.com/');
    expect(await host.read('http://acme.com/')).toEqual({ ok: false, kind: 'failed', message: broken.message });
    expect(await host.map('http://acme.com/')).toEqual({ ok: false, kind: 'failed', message: broken.message });

    const sitemapless = createWebPageHost(new AbortController().signal, {
      ...env,
      parser: {
        ...inProcessParser,
        sitemap: () => Promise.reject(new WebPageError('failed', 'The sitemap could not be read. Try again later.'))
      }
    });
    sitemapless.name('http://acme.com/');
    const map = await sitemapless.map('http://acme.com/');
    if (!map.ok) throw new Error(map.message);
    // The usual addresses are tried after it, and answer that they are not there.
    expect(map.site.failed).toEqual([
      { url: 'http://acme.com/sitemap.xml.gz', reason: 'The sitemap could not be read. Try again later.' },
      { url: 'http://acme.com/sitemap.xml', reason: 'It answered 404.' },
      { url: 'http://acme.com/sitemap_index.xml', reason: 'It answered 404.' }
    ]);
    expect(map.site.partial).toBe('A sitemap the site lists could not be read.');
  });
});

describe('a map stopped while a sitemap is being read', () => {
  /** A site that answers every address with `bodies`' own, read through a stand-in for fetchPage. */
  const answering = (bodies: Record<string, string>) => {
    const asked: string[] = [];
    const fetch = (async (address: string) => {
      asked.push(new URL(address).pathname);
      const body = bodies[new URL(address).pathname] ?? '';
      return { url: address, status: body ? 200 : 404, type: 'html', body } satisfies FetchedPage;
    }) as typeof fetchPage;
    return { fetch, asked };
  };
  // As many sitemaps as a map reads, all of them listed by the site.
  const LISTED = Array.from({ length: 12 }, (_, i) => `/s${i}.xml`);
  const BODIES = {
    '/': '<title>Acme</title><nav><a href="/about">About</a></nav>',
    '/robots.txt': LISTED.map((p) => `Sitemap: https://acme.com${p}`).join('\n'),
    ...Object.fromEntries(LISTED.map((p) => [p, `<urlset><url><loc>https://acme.com/page${p}</loc></url></urlset>`]))
  };
  /**
   * Reads pages at once, and a sitemap only once the map has been stopped: then the thread's answer either is no
   * longer waited for (`abort`), or arrives just as it stops (`answer`).
   */
  const slowSitemaps = (how: 'abort' | 'answer') => {
    const started: string[] = [];
    const parser: WebPageParser = {
      page: inProcessParser.page,
      sitemap: (body, signal) => (
        started.push(body),
        new Promise((done, fail) =>
          signal.addEventListener('abort', () => (how === 'answer' ? done(parseSitemap(body)) : fail(signal.reason)))
        )
      )
    };
    return { parser, started };
  };

  it.each(['abort', 'answer'] as const)(
    'says it ran out of time, keeps what it found, calls no sitemap failed and reads no more (%s)',
    async (how) => {
      const { fetch, asked } = answering(BODIES);
      const { parser, started } = slowSitemaps(how);
      const site = await mapSite(new URL('https://acme.com/'), { signal: new AbortController().signal, parser, fetch, mapMs: 100 });
      expect(started).toHaveLength(1);
      expect(site.partial).toBe('The map ran out of time before it read every sitemap.');
      expect(site.failed).toEqual([]);
      expect(site.sitemaps).toEqual([]);
      expect(site.pages.map((p) => p.path)).toEqual(['/', '/about']);
      expect(asked).toEqual(['/', '/robots.txt', '/s0.xml']);
    }
  );

  it.each(['abort', 'answer'] as const)('stops with the run while a sitemap is being read (%s)', async (how) => {
    const { fetch } = answering(BODIES);
    const { parser, started } = slowSitemaps(how);
    const stop = new AbortController();
    const mapping = mapSite(new URL('https://acme.com/'), { signal: stop.signal, parser, fetch });
    await vi.waitFor(() => expect(started).toHaveLength(1));
    stop.abort();
    await expect(mapping).rejects.toEqual(new WebPageError('cancelled', 'Canceled'));
  });
});

describe('a gzip sitemap', () => {
  const sitemapAt = async (body: Buffer) => {
    const env = await site({ '/s.xml.gz': { type: 'application/gzip', body } });
    return (opts: { maxBytes?: number; signal?: AbortSignal } = {}) =>
      fetchPage('http://acme.com/s.xml.gz', { ...env, kind: 'sitemap', ...opts });
  };

  it('is unpacked up to the limit, and no further', async () => {
    const exact = await sitemapAt(gzipSync(' '.repeat(5000)));
    expect((await exact({ maxBytes: 5000 })).body).toHaveLength(5000);
    const over = await sitemapAt(gzipSync(' '.repeat(5001)));
    await expect(over({ maxBytes: 5000 })).rejects.toMatchObject({ kind: 'failed', message: expect.stringMatching(/larger than/) });
    const damaged = await sitemapAt(Buffer.from([0x1f, 0x8b, 8, 0, 1, 2, 3, 4, 5, 6]));
    await expect(damaged()).rejects.toEqual(new WebPageError('failed', 'The site sent a gzip file that could not be unpacked.'));
    expect(gate.started).toBe(3);
  });

  it('is unpacked off the main thread, and no longer waited for once its run stops', async () => {
    let release!: () => void;
    gate.hold = new Promise((r) => (release = r));
    const fetch = await sitemapAt(gzipSync('<urlset><url><loc>http://acme.com/a</loc></url></urlset>'));
    const stop = new AbortController();
    const reading = fetch({ signal: stop.signal });
    let settled = false;
    reading.catch(() => undefined).finally(() => (settled = true));
    // Still unpacking, on zlib's threads, while this one goes on.
    await vi.waitFor(() => expect(gate.started).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    stop.abort();
    await expect(reading).rejects.toEqual(new WebPageError('cancelled', 'Canceled'));
    release();
  });

  it('leaves no failure unheard when its run stops just as unpacking starts', async () => {
    const unheard: unknown[] = [];
    const hear = (e: unknown) => unheard.push(e);
    process.on('unhandledRejection', hear);
    try {
      const fetch = await sitemapAt(Buffer.from([0x1f, 0x8b, 8, 0, 1, 2, 3, 4, 5, 6]));
      const stop = new AbortController();
      gate.onStart = () => stop.abort();
      await expect(fetch({ signal: stop.signal })).rejects.toEqual(new WebPageError('cancelled', 'Canceled'));
      expect(gate.started).toBe(1);
      // The damaged file's own failure comes after, and is heard.
      await new Promise((r) => setTimeout(r, 50));
      expect(unheard).toEqual([]);
    } finally {
      process.off('unhandledRejection', hear);
    }
  });
});
