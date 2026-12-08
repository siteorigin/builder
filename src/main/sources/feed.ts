/**
 * A blog or news feed as a source (#4557), read in the sync worker: an RSS or Atom feed's address. It signs in with
 * nothing, so like a sheet (csv.ts) it reads through safe-fetch, every address on the way checked as public by what its
 * name resolves to and connected to only where it was checked: a link never has the app read this computer or the local
 * network. A redirect may lead to another server (FeedBurner, a blog moved to its own name), but never from https to
 * http. A website's address is no feed: a Test of one tells the feeds its page names, for the author to choose one,
 * which is then saved in its place; a sync of one stops before any entry is touched.
 */
import type { SafeFetch, SafeFetchFailure, SafeFetchSuccess } from '../safe-fetch';
import { FEED_ITEMS, type FeedSlugFrom } from '@shared/feed-source';
import { AdapterError, type SourceAdapter } from './registry';
import { discoverFeeds, FeedError, looksLikeFeed, readFeed } from './feed-read';
import { linkBase } from './richtext';
import { readPath } from '@shared/source-paths';

/** The most a feed (or a website's page) may be, as sent and once unpacked. */
export const MAX_FEED_BYTES = 8 * 1024 * 1024;
/** The longest a feed takes to arrive, its redirects included. */
export const FEED_TIMEOUT_MS = 45_000;

const ACCEPT =
  'application/rss+xml,application/atom+xml,application/rdf+xml;q=0.9,application/xml;q=0.8,text/xml;q=0.8,text/html;q=0.5,*/*;q=0.3';

/** What a redirect from https to http is refused with: what was read privately is never read in the open. */
const DOWNGRADE = 'downgrade';

/** Why a feed did not arrive, as a reader's error. */
function fetchError(f: SafeFetchFailure): AdapterError {
  switch (f.code) {
    case 'blocked-address':
      return new AdapterError('failed', 'its address leads to this computer or a private network, which a sync never reads');
    case 'blocked-port':
      return new AdapterError('failed', 'its address names a port a sync never reads from');
    case 'refused':
      return new AdapterError(
        'failed',
        f.message === DOWNGRADE ? 'its address redirects from https to http, which a sync never follows' : 'its address cannot be read'
      );
    case 'invalid-url':
    case 'credentials':
      return new AdapterError('failed', 'its address cannot be read');
    case 'unverifiable':
      return new AdapterError('network', 'its server could not be checked as public from this network');
    case 'not-found':
      return new AdapterError('network', 'its server could not be found');
    case 'too-many-redirects':
      return new AdapterError('failed', 'its address redirects too often');
    case 'http-status': {
      const status = f.status ?? 0;
      if (status === 401 || status === 403) return new AdapterError('failed', `the server answered ${status}, so the feed isn’t public`);
      if (status === 404) return new AdapterError('failed', 'the server has nothing at that address');
      if (status === 429 || status >= 500) return new AdapterError('network', `the server answered ${status}; try again later`);
      return new AdapterError('failed', `the server answered ${status}`);
    }
    case 'too-large':
    case 'compression-ratio':
      return new AdapterError('too-large', 'its feed is larger than a sync reads');
    case 'unsupported-content':
    case 'unsupported-encoding':
    case 'invalid-compression':
      return new AdapterError('failed', 'the address sent something that is neither a feed nor a web page');
    case 'tls':
      return new AdapterError('network', 'its server’s security certificate could not be verified');
    case 'timeout':
      return new AdapterError('network', 'it took too long to arrive');
    case 'cancelled':
      return new AdapterError('failed', 'the sync was stopped');
    default:
      return new AdapterError('network');
  }
}

/** A reply's text: in the encoding its BOM, its type or its XML declaration names, else UTF-8. */
function decode(bytes: Buffer, contentType: string): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  const head = bytes.subarray(0, 4096).toString('latin1');
  // A page's <meta charset> says nothing of a feed, where it can only be text inside a comment or a post: it is read
  // only from what is sent as no XML and is no feed by its root, however long its prolog.
  const page = () => !/xml/i.test(contentType.split(';')[0]) && !/^\s*<\?xml\b/i.test(head) && !looksLikeFeed(bytes.toString('latin1'));
  const declared =
    /;\s*charset\s*=\s*"?([\w.:-]+)"?/i.exec(contentType)?.[1] ??
    /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/i.exec(head)?.[1] ??
    (page() ? /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1] : undefined);
  let decoder: InstanceType<typeof TextDecoder>;
  try {
    decoder = new TextDecoder(declared ?? 'utf-8');
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  return decoder.decode(bytes);
}

/** Whether a reply says, by its type or its first bytes, that it is a web page rather than a feed. */
const isPage = (got: SafeFetchSuccess, text: string) =>
  /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(got.contentType)
    ? !looksLikeFeed(text)
    : got.sniffed === 'html' && !looksLikeFeed(text);

async function fetchText(
  safeFetch: SafeFetch,
  url: string,
  signal: AbortSignal | undefined
): Promise<{ got: SafeFetchSuccess; text: string }> {
  const got = await safeFetch(url, {
    maxBytes: MAX_FEED_BYTES,
    timeoutMs: FEED_TIMEOUT_MS,
    signal,
    maxUrlLength: 2048,
    ports: 'web',
    accept: ACCEPT,
    checkHop: (to, from) => (from?.protocol === 'https:' && to.protocol === 'http:' ? DOWNGRADE : null),
    expect: ['text', 'html', 'xml']
  });
  if (!got.ok) throw fetchError(got);
  // Part of a feed is never the whole of one: items it leaves out would read as removed.
  if (got.status !== 200) throw new AdapterError('failed', `the server answered ${got.status}, not with the whole feed`);
  return { got, text: decode(got.bytes ?? Buffer.alloc(0), got.contentType) };
}

/** The settings' count of items kept, held to what a feed keeps. */
const itemsKept = (n: unknown) =>
  typeof n === 'number' && Number.isInteger(n) ? Math.min(Math.max(n, FEED_ITEMS.min), FEED_ITEMS.max) : FEED_ITEMS.default;

export const feed: SourceAdapter = {
  origin: (config) => {
    try {
      return new URL(config.url ?? '').origin;
    } catch {
      throw new AdapterError('invalid', 'its address cannot be read');
    }
  },
  // It asks nothing through the transport: a converter of its items may convert them, never ask the server for more.
  ownFetch: true,
  pageOf: (item) => linkBase(readPath(item, 'link')),
  async items({ config, signal, safeFetch, feeds }) {
    if (!safeFetch) throw new AdapterError('adapter-unavailable');
    const read = await fetchText(safeFetch, config.url ?? '', signal);
    if (isPage(read.got, read.text)) {
      // A website: the feeds its page names, for a Test to offer. None is read until one is chosen and saved.
      const found = discoverFeeds(read.text, read.got.url);
      if (!found.length)
        throw new AdapterError(
          'invalid',
          'the address is a web page that names no RSS or Atom feed: use the feed’s own address, which a blog usually links as RSS or Feed'
        );
      feeds?.({ page: read.got.url, feeds: found });
      throw new AdapterError(
        'invalid',
        `the address is a website, not a feed: its page names ${found.length === 1 ? 'a feed' : `${found.length} feeds`}. Choose one in the source’s settings`
      );
    }
    try {
      return readFeed(read.text, read.got.url, {
        maxItems: itemsKept(config.maxItems),
        slugFrom: (config.slugFrom as FeedSlugFrom | undefined) ?? 'link'
      }).records;
    } catch (e) {
      if (e instanceof FeedError) throw new AdapterError('invalid', e.message);
      throw e;
    }
  }
};
