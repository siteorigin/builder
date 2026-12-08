/**
 * An S3 bucket as a media host (#4643): Cloudflare R2 and any S3-compatible host, through S3's REST API signed with
 * Signature Version 4 (sigv4.ts). Folders are what S3 lists them as, common prefixes under a "/" delimiter, and a new
 * one is a zero-byte object named after it. A rename is a copy and then a delete, as S3 has no other.
 */
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import { EMPTY_SHA256, encodeKeyPath, signS3Request, uriEncode, type SigV4Credentials } from './sigv4';
import { discard, readReply, type MediaRequest, type MediaResponse, type MediaTransport } from './net';
import { MediaHostError, statusProblem, type AdapterListing, type MediaHostAdapter, type UploadBody } from './adapter';
import { MEDIA_HOST_LIST_MAX, type S3Addressing } from '@shared/media-hosts';

export interface S3Location {
  /** The host's address: https, a host and maybe a port, nothing else. */
  endpoint: string;
  region: string;
  bucket: string;
  addressing: S3Addressing;
  /**
   * How the host refuses to write over a file that appeared since it was looked for: R2's and AWS's own conditional
   * headers, or null for a host not known to honour them, where only the lookup before the write guards it.
   */
  preconditions?: 'r2' | 'aws' | null;
}

/** R2's S3 endpoint for an account, in its jurisdiction. */
export const r2Endpoint = (accountId: string, jurisdiction: 'default' | 'eu' | 'fedramp' = 'default'): string =>
  `https://${accountId}.${jurisdiction === 'default' ? '' : `${jurisdiction}.`}r2.cloudflarestorage.com`;

/** A bucket name S3 takes in the path. */
export const S3_BUCKET_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,254}$/;
/** A bucket name that can lead a host name (virtual-hosted addressing): one DNS label, so the TLS certificate of the host still covers it. */
export const S3_VIRTUAL_BUCKET_RE = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;
export const S3_REGION_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** The address a request for `key` ("" for the bucket) goes to. */
export function s3Url(loc: S3Location, key: string): { host: string; path: string; origin: string } {
  const base = new URL(loc.endpoint);
  if (loc.addressing === 'virtual') {
    const host = `${loc.bucket}.${base.host}`;
    return { host, path: `/${encodeKeyPath(key)}`, origin: `${base.protocol}//${host}` };
  }
  return { host: base.host, path: `/${uriEncode(loc.bucket)}${key ? `/${encodeKeyPath(key)}` : ''}`, origin: base.origin };
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(Number(e[1] === 'x' || e[1] === 'X' ? `0x${e.slice(2)}` : e.slice(1))) : (XML_ENTITIES[e] ?? m)
  );
/** An element's text: CDATA as it is written, everything else unescaped. */
const text = (inner: string): string =>
  inner
    .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
    .map((part) => (part.startsWith('<![CDATA[') ? part.slice(9, -3) : unxml(part)))
    .join('');
const tag = (xml: string, name: string): string | null => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? text(m[1]) : null;
};
const blocks = (xml: string, name: string): string[] =>
  [...xml.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => m[1]);

/** An S3 error's code (`AccessDenied`, `NoSuchBucket`), from its XML. */
export const s3ErrorCode = (xml: string): string | null => (/<Error[\s>]/.test(xml) ? tag(xml, 'Code') : null);

const WHAT = 'The bucket';
/** What a write refused by its precondition says: another file took the name meanwhile. */
export const ALREADY_THERE = 'A file of that name appeared in the bucket meanwhile, so it was left as it is. Look again.';

function problemOf(status: number, code: string | null): string {
  switch (code) {
    case 'PreconditionFailed':
    case 'ConditionalRequestConflict':
      return ALREADY_THERE;
    case 'NoSuchBucket':
      return 'The bucket was not found. Check its name, and the endpoint and region it is in.';
    case 'InvalidAccessKeyId':
      return 'The bucket does not know that access key ID.';
    case 'SignatureDoesNotMatch':
      return 'The bucket refused the secret access key.';
    case 'AccessDenied':
      return 'The keys may not do that in this bucket. Check that they may read and write it.';
    case 'AuthorizationHeaderMalformed':
    case 'PermanentRedirect':
    case 'IllegalLocationConstraintException':
      return 'The bucket is in another region, or needs another endpoint. Check its region and endpoint.';
    default:
      if (status === 412 || status === 409) return ALREADY_THERE;
      return status === 301 || status === 307
        ? 'The bucket is at another endpoint. Check its region and endpoint.'
        : statusProblem(status, WHAT);
  }
}

export function createS3Adapter(loc: S3Location, credentials: SigV4Credentials, transport: MediaTransport): MediaHostAdapter {
  async function send(
    method: MediaRequest['method'],
    key: string,
    opts: {
      query?: Array<[string, string]>;
      headers?: Record<string, string>;
      body?: MediaRequest['body'];
      payloadHash?: string;
      signal?: AbortSignal;
      kind?: MediaRequest['kind'];
    } = {}
  ): Promise<MediaResponse> {
    const at = s3Url(loc, key);
    const signed = signS3Request({
      method,
      host: at.host,
      path: at.path,
      query: opts.query,
      headers: opts.headers,
      payloadHash: opts.payloadHash ?? EMPTY_SHA256,
      region: loc.region,
      credentials
    });
    // Node sets Host from the address; the signature already holds it.
    const { host: _host, ...headers } = signed.headers;
    return transport({
      method,
      url: `${at.origin}${at.path}${signed.query ? `?${signed.query}` : ''}`,
      headers,
      body: opts.body,
      signal: opts.signal,
      kind: opts.kind
    });
  }

  /** Fail with what the host said, unless it answered `ok`. */
  async function expect(res: MediaResponse, ok: (status: number) => boolean): Promise<string> {
    if (ok(res.status)) return readReply(res);
    const text = await readReply(res, 64 * 1024).catch(() => '');
    throw new MediaHostError(problemOf(res.status, s3ErrorCode(text)));
  }

  async function listing(prefix: string, max: number, signal?: AbortSignal): Promise<AdapterListing> {
    const res = await send('GET', '', {
      query: [
        ['list-type', '2'],
        ['prefix', prefix],
        ['delimiter', '/'],
        ['max-keys', String(max)]
      ],
      signal
    });
    const xml = await expect(res, (s) => s === 200);
    if (!/<ListBucketResult[\s>]/.test(xml))
      throw new MediaHostError('The bucket answered with something other than a listing. Check the endpoint.');
    const folders = blocks(xml, 'CommonPrefixes')
      .map((b) => tag(b, 'Prefix'))
      .filter((p): p is string => !!p && p !== prefix && p.startsWith(prefix));
    const files = blocks(xml, 'Contents').flatMap((b) => {
      const key = tag(b, 'Key');
      // The folder's own marker is the folder, not a file in it.
      if (!key || key === prefix || key.endsWith('/') || !key.startsWith(prefix)) return [];
      const modified = Date.parse(tag(b, 'LastModified') ?? '');
      return [{ key, size: Number(tag(b, 'Size')) || 0, modified: Number.isFinite(modified) ? modified : null }];
    });
    return { folders, files, truncated: tag(xml, 'IsTruncated') === 'true' };
  }

  /** A body's SHA-256, read once through before it is sent. */
  async function hashOf(body: UploadBody, signal?: AbortSignal): Promise<string> {
    if (body.sha256) return body.sha256;
    const hash = createHash('sha256');
    await pipeline(
      body.open(),
      new Writable({
        write(chunk: Buffer, _enc, cb) {
          hash.update(chunk);
          cb();
        }
      }),
      { signal }
    );
    return hash.digest('hex');
  }

  return {
    async probe(signal) {
      await listing('', 1, signal);
    },
    list(folder, signal) {
      return listing(folder, MEDIA_HOST_LIST_MAX, signal);
    },
    async stat(key, signal) {
      const res = await send('HEAD', key, { signal });
      discard(res);
      if (res.status === 404) return null;
      if (res.status !== 200) throw new MediaHostError(problemOf(res.status, null));
      return { size: Number(res.headers['content-length']) || 0 };
    },
    async put(key, body, contentType, signal, opts) {
      const payloadHash = await hashOf(body, signal);
      const res = await send('PUT', key, {
        headers: { 'content-type': contentType, ...(opts?.create && loc.preconditions ? { 'if-none-match': '*' } : {}) },
        body: { stream: body.open(), length: body.length },
        payloadHash,
        signal,
        kind: 'transfer'
      });
      await expect(res, (s) => s === 200);
    },
    async folderExists(folder, signal) {
      const res = await send('GET', '', {
        query: [
          ['list-type', '2'],
          ['prefix', folder],
          ['max-keys', '1']
        ],
        signal
      });
      const xml = await expect(res, (s) => s === 200);
      if (!/<ListBucketResult[\s>]/.test(xml))
        throw new MediaHostError('The bucket answered with something other than a listing. Check the endpoint.');
      return blocks(xml, 'Contents').length > 0;
    },
    async createFolder(folder, signal) {
      const res = await send('PUT', folder, { headers: { 'content-type': 'application/x-directory' }, body: Buffer.alloc(0), signal });
      await expect(res, (s) => s === 200);
    },
    async copy(from, to, _size, _contentType, signal) {
      // The copy keeps the file's own type, encoding and metadata: a rename changes its name alone.
      const res = await send('PUT', to, {
        headers: {
          'x-amz-copy-source': `/${uriEncode(loc.bucket)}/${encodeKeyPath(from)}`,
          ...(loc.preconditions === 'r2' ? { 'cf-copy-destination-if-none-match': '*' } : {})
        },
        signal,
        kind: 'transfer'
      });
      const xml = await expect(res, (s) => s === 200);
      // A copy can fail after S3 has answered 200, with the error as the reply's body: only a reply that is a copy's own
      // result, with the new file's ETag, confirms it, never a page that merely holds one.
      const doc = xml
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/^\uFEFF?\s*<\?xml[^>]*\?>/, '')
        .trim();
      // One root element whose children are plain elements of text alone: no CDATA, nothing nested, nothing after it.
      const result = /^<CopyObjectResult(?:\s[^>]*)?>((?:\s*<([A-Za-z]+)>[^<]*<\/\2>)*\s*)<\/CopyObjectResult>$/.exec(doc);
      if (!result || !tag(result[1], 'ETag')?.trim())
        throw new MediaHostError(
          s3ErrorCode(doc) ? problemOf(500, s3ErrorCode(doc)) : 'The bucket did not confirm the copy, so the file was left as it was.'
        );
    },
    async remove(key, signal) {
      const res = await send('DELETE', key, { signal });
      await expect(res, (s) => s === 204 || s === 200);
    },
    read(key, range, signal) {
      return send('GET', key, { headers: range ? { range } : undefined, signal, kind: 'transfer' });
    }
  };
}
