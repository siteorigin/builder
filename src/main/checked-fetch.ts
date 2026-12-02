/**
 * A `fetch` of one public address for the image fetcher (sources/fetch-image.ts), which checks a name before it asks for
 * it: a name can lead somewhere else a moment later, so here the name is looked up as the connection is made, and only a
 * connection whose every answer is public is made. Follows no redirect, and sends nothing of the app's.
 */
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { pipeline, Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { isLocalAddress } from './sources/protocol';
import { systemLookup, type Lookup } from './sources/fetch-image';

const DECODERS: Readonly<Record<string, () => NodeJS.ReadWriteStream>> = { gzip: createGunzip, deflate: createInflate, br: createBrotliDecompress };

export const createCheckedFetch =
  (resolve: Lookup = systemLookup, isLocal: (ip: string) => boolean = isLocalAddress): typeof fetch =>
  (input, init) =>
    new Promise<Response>((done, fail) => {
      const url = new URL(String(input));
      const lookup: LookupFunction = (host, opts, cb) => {
        resolve(host).then(
          (found) => {
            const all = found.map((a) => ({ address: a.address, family: isIP(a.address) }));
            if (!all.length || all.some((a) => !a.family || isLocal(a.address))) return cb(new Error('not a public address'), '', 4);
            if (opts.all) cb(null, all);
            else cb(null, all[0].address, all[0].family);
          },
          (e: NodeJS.ErrnoException) => cb(e, '', 4)
        );
      };
      const req = (url.protocol === 'https:' ? https : http).request(url, {
        agent: false,
        lookup,
        signal: init?.signal ?? undefined,
        headers: { accept: 'image/*,*/*;q=0.5', 'accept-encoding': 'identity', 'user-agent': 'Mozilla/5.0 (compatible; SiteOriginBuilder)' }
      });
      req.on('error', fail);
      req.on('response', (res) => {
        const status = res.statusCode ?? 0;
        // A reply with no body a Response can hold is no picture.
        if (status < 200 || status > 599 || [204, 205, 304].includes(status)) {
          res.destroy();
          return fail(new Error(`answered ${status}`));
        }
        const headers = new Headers();
        for (const name of ['content-type', 'location', 'content-length']) if (typeof res.headers[name] === 'string') headers.set(name, res.headers[name] as string);
        // Asked for as it is, but some servers compress an SVG all the same: its length is then not the picture's.
        const encoding = (res.headers['content-encoding'] ?? '').trim().toLowerCase();
        const decoder = Object.hasOwn(DECODERS, encoding) ? DECODERS[encoding]() : null;
        if (decoder) headers.delete('content-length');
        const body = decoder ? (pipeline(res, decoder, () => undefined) as unknown as Readable) : res;
        done(new Response(Readable.toWeb(body) as unknown as ReadableStream<Uint8Array>, { status, headers }));
      });
      req.end();
    });
