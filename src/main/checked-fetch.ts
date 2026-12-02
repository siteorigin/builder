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
import { isPublicAddress, NAT64_PROBE, onOwnNetwork, translatedBy } from './web-page/address';
import { systemLookup, type Lookup } from './sources/fetch-image';

const DECODERS: Readonly<Record<string, () => NodeJS.ReadWriteStream>> = { gzip: createGunzip, 'x-gzip': createGunzip, deflate: createInflate, br: createBrotliDecompress };

/**
 * Whether a picture may be asked for at `port`: the web's own, and any other past the system's, except the ones browsers
 * refuse because another service listens there, which a request could be made to speak to.
 */
const OTHER_SERVICES = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
const webPort = (port: string) => !port || port === '80' || port === '443' || (Number(port) >= 1024 && !OTHER_SERVICES.has(Number(port)));

export const createCheckedFetch =
  (resolve: Lookup = systemLookup, isLocal: (ip: string) => boolean = (ip) => !isPublicAddress(ip) || onOwnNetwork(ip)): typeof fetch =>
  (input, init) =>
    new Promise<Response>((done, fail) => {
      const url = new URL(String(input));
      if (!webPort(url.port)) return fail(new Error('not a port the web uses'));
      // An address written as numbers is connected to without a lookup.
      const literal = url.hostname.replace(/^\[|\]$/g, '');
      // One in IPv6 could be this network's translation of a private IPv4 one, and no picture's address is written so.
      if (isIP(literal) && (isIP(literal) === 6 || isLocal(literal))) return fail(new Error('not a public address'));
      const lookup: LookupFunction = (host, opts, cb) => {
        resolve(host).then(
          async (found) => {
            const each = found.map((a) => ({ address: a.address, family: isIP(a.address) }));
            // As the web page reader does: an IPv6 address is dialled only once this network's own translator is known.
            const probed = each.some((a) => a.family === 6) ? await Promise.race([resolve(NAT64_PROBE).catch(() => []), new Promise<never[]>((r) => setTimeout(() => r([]), 3000))]) : [];
            const known = probed.map((a) => a.address);
            const all = known.length ? each : each.filter((a) => a.family === 4);
            if (!all.length || each.some((a) => !a.family || [a.address, ...translatedBy(a.address, known)].some(isLocal))) return cb(new Error('not a public address'), '', 4);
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
      // A server that answers by changing the protocol sends no picture, and no response either.
      req.on('upgrade', (_res, socket) => {
        socket.destroy();
        fail(new Error('the connection was upgraded'));
      });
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
        // Compressed more than once, it is unpacked in the reverse order; an encoding not known here leaves no picture to find.
        const decoders = encoding.split(',').map((e) => e.trim()).slice(0, 3).reverse().flatMap((e) => (Object.hasOwn(DECODERS, e) ? [DECODERS[e]()] : []));
        if (decoders.length) headers.delete('content-length');
        const body = decoders.length ? (pipeline([res, ...decoders], () => undefined) as unknown as Readable) : res;
        done(new Response(Readable.toWeb(body) as unknown as ReadableStream<Uint8Array>, { status, headers }));
      });
      req.end();
    });
