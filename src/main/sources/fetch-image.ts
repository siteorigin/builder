/** Fetching a record's picture, in the sync worker. */
import { lookup } from 'node:dns/promises';
import { AdapterError } from './registry';
import { imageAddressProblem, isLocalAddress, isLoopbackAddress, ownLoopbackOrigin } from './protocol';
import type { ImageFetcher } from './run';

const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** What a host name resolves to, as the system says: every address. */
export type Lookup = (host: string) => Promise<Array<{ address: string }>>;
export const systemLookup: Lookup = (host) => lookup(host, { all: true });

const LOCAL = 'a picture is on this computer or the local network, which a sync never reads';

/**
 * What `address`'s host resolves to, as a sync judges it: `unknown` when it resolves to nothing, `local` when to this
 * computer or the local network. At `own`, a source on this computer's own origin, every address must be loopback
 * instead: a name there that leads anywhere else is local.
 */
async function resolveHost(resolve: Lookup, address: string, own: string | undefined): Promise<'ok' | 'local' | 'unknown'> {
  const u = new URL(address);
  const found = await resolve(u.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '')).catch(() => null);
  if (!found?.length) return 'unknown';
  if (own !== undefined && u.origin === own) return found.every((a) => isLoopbackAddress(a.address)) ? 'ok' : 'local';
  return found.some((a) => isLocalAddress(a.address)) ? 'local' : 'ok';
}

/**
 * A picture from the web, read no further than `maxBytes`. It is fetched without the source's credentials, so none
 * goes to another server; each address on the way, redirects included, is checked by `check` before it is asked, and
 * by what its name resolves to: a name that leads to this computer or the local network, or that cannot be found, is
 * refused. (A name that resolves differently by the time it is asked is not caught.) With a `sink`, each piece is
 * handed to it as it arrives, in order, and none is kept: the result has its size and no bytes. With `own`, a source on
 * this computer's origin (loopbackOrigin), a picture there is read from it while every hop stays there: once a redirect
 * leads elsewhere, the rest of the way is checked as any picture's is, so it never comes back to this computer.
 */
export const createFetchImage =
  (resolve: Lookup = systemLookup, platformFetch: typeof fetch = (input, init) => fetch(input, init)): ImageFetcher =>
  async (url, maxBytes, signal, check, sink, own) => {
    let allowed = ownLoopbackOrigin(own);
    let left = false;
    let address = url;
    let res: Response | null = null;
    for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
      const problem = check(address);
      if (problem) throw new AdapterError('image', problem);
      if (allowed !== undefined && new URL(address).origin !== allowed) {
        allowed = undefined;
        left = true;
      }
      // Once the way has left the source's origin, an address back on it is this computer's like any other.
      const local = left ? imageAddressProblem(address) : null;
      if (local) throw new AdapterError('image', local);
      const host = await resolveHost(resolve, address, allowed);
      if (host === 'unknown') throw new AdapterError('network', 'a picture’s address could not be found');
      if (host === 'local') throw new AdapterError('image', LOCAL);
      res = await platformFetch(address, { signal, redirect: 'manual', credentials: 'omit' }).catch(() => {
        throw new AdapterError('network');
      });
      const next = REDIRECTS.has(res.status) ? res.headers.get('location') : null;
      if (!next) break;
      await res.body?.cancel().catch(() => undefined);
      address = new URL(next, address).href;
      res = null;
    }
    if (!res) throw new AdapterError('image', 'a picture’s address redirects too often');
    const refuse = async (e: AdapterError) => {
      await res!.body?.cancel().catch(() => undefined);
      throw e;
    };
    if (!res.ok || !res.body) return refuse(new AdapterError('image', `a picture could not be loaded (${res.status})`));
    const length = Number(res.headers.get('content-length'));
    if (Number.isFinite(length) && length > maxBytes) return refuse(new AdapterError('too-large', 'its pictures are too large to sync'));
    const chunks: Uint8Array[] = [];
    let read = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.byteLength;
      if (read > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AdapterError('too-large', 'its pictures are too large to sync');
      }
      if (!sink) chunks.push(value);
      else
        await sink(value).catch(async (e: unknown) => {
          await reader.cancel().catch(() => undefined);
          throw e;
        });
    }
    const mime = res.headers.get('content-type') ?? '';
    if (sink) return { size: read, mime };
    const bytes = new Uint8Array(read);
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.byteLength;
    }
    return { bytes, size: read, mime };
  };

/**
 * Why a picture's host is not one a sync fetches from, or null: a name that resolves to this computer or the local
 * network, or to nothing. What a sample checks without fetching, as a sync checks it before it asks; at `own`, a source
 * on this computer's origin, a name that resolves only to loopback is its own.
 */
export const createHostCheck =
  (resolve: Lookup = systemLookup) =>
  async (url: string, own?: string): Promise<string | null> => {
    try {
      new URL(url);
    } catch {
      return 'a picture’s address cannot be read';
    }
    const host = await resolveHost(resolve, url, ownLoopbackOrigin(own));
    return host === 'unknown' ? 'a picture’s address could not be found' : host === 'local' ? LOCAL : null;
  };

export const fetchImage = createFetchImage();
export const checkHost = createHostCheck();
