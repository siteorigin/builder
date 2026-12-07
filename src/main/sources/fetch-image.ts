/** Fetching a record's picture, in the sync worker, and any picture another import fetches the same way. */
import {
  checkFetchTarget,
  safeFetch as systemFetch,
  type SafeFetch,
  type SafeFetchCheck,
  type SafeFetchFailure,
  type Sniffed
} from '../safe-fetch';
import { AdapterError } from './registry';
import { ownLoopbackOrigin } from './protocol';
import type { ImageFetcher } from './run';

/** The longest one picture may take, its redirects included, where its caller sets no shorter deadline of its own. */
export const PICTURE_TIMEOUT_MS = 5 * 60_000;
/** What a sync's picture may be by its bytes: a JPEG, PNG, WebP, GIF or AVIF image, as run.ts takes by its type. */
export const SYNC_PICTURES: readonly Sniffed[] = ['jpeg', 'png', 'webp', 'gif', 'avif'];

const LOCAL = 'a picture is on this computer or the local network, which a sync never reads';

/** What a failed fetch is as an adapter's error: its detail in the words the importers read it by (url-images.ts, remote-image.ts). */
function adapterError(f: SafeFetchFailure): AdapterError {
  switch (f.code) {
    case 'refused':
      return new AdapterError('image', f.message);
    case 'blocked-address':
      return new AdapterError('image', LOCAL);
    case 'not-found':
      return new AdapterError('network', 'a picture’s address could not be found');
    case 'too-many-redirects':
      return new AdapterError('image', 'a picture’s address redirects too often');
    case 'http-status':
      return new AdapterError('image', `a picture could not be loaded (${f.status})`);
    case 'too-large':
    case 'compression-ratio':
      return new AdapterError('too-large', 'its pictures are too large to sync');
    case 'unsupported-content':
      return new AdapterError('image', 'a picture is not a JPEG, PNG, WebP, GIF or AVIF image');
    case 'invalid-url':
    case 'credentials':
      return new AdapterError('image', 'a picture’s address cannot be read');
    case 'blocked-port':
      return new AdapterError('image', 'a picture’s address names a port pictures are never fetched from');
    case 'unverifiable':
      return new AdapterError('image', 'a picture’s host could not be checked as public from this network');
    case 'timeout':
      return new AdapterError('network', 'a picture took too long to arrive');
    case 'headers-too-large':
    case 'unsupported-encoding':
    case 'invalid-compression':
      return new AdapterError('image', 'a picture could not be loaded');
    default:
      return new AdapterError('network');
  }
}

/**
 * A picture from the web, read no further than `maxBytes`, through safeFetch: without the source's credentials, so
 * none goes to another server, each address on the way, redirects included, checked by `check` and by what its name
 * resolves to, and connected to only where it was checked. With a `sink`, each piece is handed to it as it arrives, in
 * order, and none is kept: the result has its size and no bytes. With `own`, a source on this computer's origin
 * (loopbackOrigin), a picture there is read from it while every hop stays there: once a redirect leads elsewhere, the
 * rest of the way is checked as any picture's is, so it never comes back to this computer. With `expect`, a picture
 * whose first bytes are none of those is refused before any of it reaches the sink.
 */
export const createFetchImage =
  (fetcher: SafeFetch = systemFetch, opts: { expect?: readonly Sniffed[] } = {}): ImageFetcher =>
  async (url, maxBytes, signal, check, sink, own) => {
    // The sink's own error is the fetch's: a write that failed is said as the writer says it.
    let sinkError: { e: unknown } | undefined;
    const got = await fetcher(url, {
      maxBytes,
      timeoutMs: PICTURE_TIMEOUT_MS,
      signal,
      ports: 'web',
      maxUrlLength: 8192,
      accept: 'image/avif,image/webp,image/svg+xml,image/*;q=0.9,*/*;q=0.5',
      loopbackOrigin: ownLoopbackOrigin(own),
      checkHop: (u) => check(u.href),
      expect: opts.expect,
      sink:
        sink &&
        (async (chunk) => {
          try {
            await sink(chunk);
          } catch (e) {
            sinkError = { e };
            throw e;
          }
        })
    });
    if (!got.ok) {
      if (got.code === 'sink-failed' && sinkError) throw sinkError.e;
      throw adapterError(got);
    }
    // A reply with no content is no picture, whatever its status says.
    if (got.status === 204 || got.status === 205) throw new AdapterError('image', `a picture could not be loaded (${got.status})`);
    if (sink) return { size: got.size, mime: got.contentType };
    const bytes = got.bytes ?? Buffer.alloc(0);
    return { bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), size: got.size, mime: got.contentType };
  };

/**
 * Why a picture's host is not one a sync fetches from, or null: a name that resolves to this computer or the local
 * network, or to nothing. What a sample checks without fetching, as a sync checks it before it asks; at `own`, a source
 * on this computer's origin, a name that resolves only to loopback is its own.
 */
export const createHostCheck =
  (checkTarget: SafeFetchCheck = checkFetchTarget) =>
  async (url: string, own?: string): Promise<string | null> => {
    if (!URL.canParse(url)) return 'a picture’s address cannot be read';
    const refused = await checkTarget(url, { ports: 'web', maxUrlLength: 8192, loopbackOrigin: ownLoopbackOrigin(own) });
    if (!refused) return null;
    // A host that could not be checked (its name slow to resolve, the app busy) is no host checked.
    return adapterError(refused).detail ?? 'a picture’s host could not be checked';
  };

/** Any picture an import fetches: posts' pictures and linked files, and the importers by address. */
export const fetchImage = createFetchImage();
/** A source's pictures, as a sync takes them. */
export const fetchSyncImage = createFetchImage(systemFetch, { expect: SYNC_PICTURES });
export const checkHost = createHostCheck();
