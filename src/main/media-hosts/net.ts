/**
 * How the main process talks to external media hosts (#4643): every request over https to a public address, checked
 * twice. The address is checked as it is written (https only, no user name, no local or private host: addressProblem),
 * and its name is looked up as the connection is made, which goes ahead only when every answer is a public address
 * (public-address.ts): what is connected to is what was checked, so a name that changes its answer a moment later
 * (DNS rebinding) never leads to this computer or the local network. Redirects are never followed: a request carries
 * credentials, and none may go to another address. Every request has a deadline, and every transfer an idle timeout.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { Readable, Transform } from 'node:stream';
import { imageAddressProblem } from '../sources/protocol';
import { mayConnect } from '../public-address';

/** What a name resolves to. */
export type Lookup = (host: string) => Promise<Array<{ address: string; family?: number }>>;

/** The system's own lookup, every answer, in the order given. */
export const systemLookup: Lookup = (host) => dnsLookup(host, { all: true, verbatim: true });

/** How long a request that sends or lists little may take, from its lookup to its last byte. */
export const MEDIA_HOST_REQUEST_MS = 15_000;
/** How long a transfer may go without a byte moving either way. */
export const MEDIA_HOST_IDLE_MS = 30_000;
/** How long one file's transfer may take in all. */
export const MEDIA_HOST_TRANSFER_MS = 30 * 60_000;
/** The most a reply that is read (a listing, an error, an API answer) may hold. */
export const MEDIA_HOST_REPLY_MAX = 8 * 1024 * 1024;

export interface MediaRequest {
  method: 'GET' | 'HEAD' | 'PUT' | 'POST' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  /** The body: bytes, or a stream of `length` bytes (Content-Length is sent for both). */
  body?: Buffer | { stream: Readable; length: number };
  signal?: AbortSignal;
  /**
   * `request` (the default): the whole exchange within MEDIA_HOST_REQUEST_MS. `transfer`: within MEDIA_HOST_TRANSFER_MS,
   * and never MEDIA_HOST_IDLE_MS without a byte moving.
   */
  kind?: 'request' | 'transfer';
}

export interface MediaResponse {
  status: number;
  /** Lower-case names. */
  headers: Record<string, string>;
  body: Readable;
}

export type MediaTransport = (req: MediaRequest) => Promise<MediaResponse>;

export class MediaHostNetError extends Error {}

/**
 * Why `url` is not an address a media host may be reached or served at, or null: https only, with no user name or
 * password, and never this computer or the local network by name or number. `what` names it in the reason.
 */
export function mediaAddressProblem(url: string, what = 'The address'): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return `${what} is not a web address.`;
  }
  if (u.protocol !== 'https:') return `${what} must start with https://.`;
  if (u.username || u.password) return `${what} cannot hold a user name or password.`;
  const literal = u.hostname.replace(/^\[|\]$/g, '');
  if (imageAddressProblem(u.href) || (isIP(literal) && !mayConnect(literal, { interfaces: false })))
    return `${what} leads to this computer or the local network, which media is never sent to.`;
  return null;
}

/**
 * The transport media hosts are reached with: an https request (http only where `allowed` is a test's) whose name is
 * looked up as it connects, connecting only where every answer is `allowed`, following no redirect.
 */
export function createMediaTransport(
  resolve: Lookup = systemLookup,
  allowed: (address: string) => boolean = mayConnect,
  opts: { allowHttp?: boolean } = {}
): MediaTransport {
  return (req) =>
    new Promise<MediaResponse>((done, fail) => {
      let url: URL;
      try {
        url = new URL(req.url);
      } catch {
        return fail(new MediaHostNetError('The address is not a web address.'));
      }
      if (url.protocol !== 'https:' && !(opts.allowHttp && url.protocol === 'http:'))
        return fail(new MediaHostNetError('Media hosts are reached over https only.'));
      const transfer = req.kind === 'transfer';
      const deadline = AbortSignal.timeout(transfer ? MEDIA_HOST_TRANSFER_MS : MEDIA_HOST_REQUEST_MS);
      const signal = req.signal ? AbortSignal.any([req.signal, deadline]) : deadline;
      if (signal.aborted) return fail(signal.reason);
      const literal = url.hostname.replace(/^\[|\]$/g, '');
      if (isIP(literal) && !allowed(literal)) return fail(new MediaHostNetError(LOCAL));
      const lookup: LookupFunction = (host, o, cb) => {
        resolve(host).then(
          (found) => {
            const all = found.map((a) => ({ address: a.address, family: isIP(a.address) }));
            const usable = o.family === 4 || o.family === 6 ? all.filter((a) => a.family === o.family) : all;
            if (!usable.length || !all.every((a) => a.family && allowed(a.address))) return cb(new MediaHostNetError(LOCAL), '', 4);
            if (o.all) cb(null, usable);
            else cb(null, usable[0].address, usable[0].family);
          },
          (e: NodeJS.ErrnoException) => cb(e, '', 4)
        );
      };
      const headers: Record<string, string> = { 'user-agent': 'SiteOriginBuilder', ...(req.headers ?? {}) };
      for (const [k, v] of Object.entries(headers))
        if (/[\r\n\0]/.test(k) || /[\r\n\0]/.test(v)) return fail(new MediaHostNetError('A request header holds a line break.'));
      const length = req.body
        ? Buffer.isBuffer(req.body)
          ? req.body.length
          : req.body.length
        : req.method === 'PUT' || req.method === 'POST'
          ? 0
          : null;
      if (length !== null) headers['content-length'] = String(length);
      let settled = false;
      const settle = (f: () => void) => {
        if (settled) return;
        settled = true;
        f();
      };
      const r = (url.protocol === 'https:' ? https : http).request(url, { method: req.method, agent: false, lookup, signal, headers });
      const source = req.body && !Buffer.isBuffer(req.body) ? req.body.stream : null;
      /** The host refused the request: its reply is the caller's to read, whatever happens to the body now. */
      let refused = false;
      /** What the body passes through on its way, counted: a stream's only. */
      let counter: Transform | null = null;
      // The request is whole once every byte of its body has gone: a host that answers 2xx earlier has not seen it all.
      const sent = new Promise<void>((ok, no) => {
        r.on('finish', ok);
        r.on('error', no);
        r.on('close', () => {
          // A connection that ends before the whole body went stops the file being read too.
          if (!r.writableFinished) source?.destroy();
          no(new MediaHostNetError('The connection closed before the file was sent.'));
        });
      });
      sent.catch(() => undefined);
      if (transfer) r.setTimeout(MEDIA_HOST_IDLE_MS, () => r.destroy(new MediaHostNetError('The host stopped answering.')));
      r.on('error', (e) => {
        source?.destroy();
        settle(() => fail(signal.aborted && signal.reason ? signal.reason : e));
      });
      r.on('upgrade', (_res, socket) => {
        socket.destroy();
        settle(() => fail(new MediaHostNetError('The host changed the protocol.')));
      });
      r.on('response', (res) => {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out[k] = Array.isArray(v) ? v.join(', ') : v;
        const status = res.statusCode ?? 0;
        const reply = { status, headers: out, body: res };
        if (status < 200 || status > 299) {
          // A refusal stops the upload: nothing more of the file is read.
          refused = true;
          source?.unpipe();
          counter?.unpipe();
          source?.destroy();
          counter?.destroy();
          return settle(() => done(reply));
        }
        sent.then(
          () => settle(() => done(reply)),
          (e: unknown) => {
            res.destroy();
            settle(() => fail(signal.aborted && signal.reason ? signal.reason : e));
          }
        );
      });
      if (!req.body) r.end();
      else if (Buffer.isBuffer(req.body)) r.end(req.body);
      else {
        const declared = req.body.length;
        const changed = () => new MediaHostNetError('The file changed while it was being sent.');
        let count = 0;
        let ended = false;
        // Counted before it is passed on: a byte past the length declared never goes.
        counter = new Transform({
          transform(c: Buffer, _enc, cb) {
            count += c.length;
            if (count > declared) return cb(changed());
            cb(null, c);
          },
          flush(cb) {
            cb(count === declared ? null : changed());
          }
        });
        source!.on('error', (e) => !refused && r.destroy(e));
        source!.on('end', () => (ended = true));
        // A file that stops without an end or an error has not all been sent.
        source!.on('close', () => {
          if (!ended && !refused) r.destroy(new MediaHostNetError('The file stopped before it was all read.'));
        });
        counter.on('error', (e) => !refused && r.destroy(e));
        source!.pipe(counter).pipe(r);
      }
    });
}

const LOCAL = 'The host’s address leads to this computer or the local network, which media is never sent to.';

/** A reply's body as text, refused past `max` bytes. */
export async function readReply(res: MediaResponse, max = MEDIA_HOST_REPLY_MAX): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of res.body) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array);
    size += b.length;
    if (size > max) {
      res.body.destroy();
      throw new MediaHostNetError('The host’s answer was too large.');
    }
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Let a reply go unread. */
export function discard(res: MediaResponse): void {
  res.body.resume();
  res.body.on('error', () => undefined);
}

/** A reply made of `text`, for tests and fakes. */
export const replyOf = (status: number, text = '', headers: Record<string, string> = {}): MediaResponse => ({
  status,
  headers,
  body: Readable.from(text ? [Buffer.from(text)] : [])
});
