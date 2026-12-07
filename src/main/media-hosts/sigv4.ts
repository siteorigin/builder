/**
 * AWS Signature Version 4 for S3 requests (#4643), as R2 and every S3-compatible host accept it: the request's method,
 * path, query and signed headers, hashed and signed with a key derived from the secret, the day, the region and the
 * service. Written here rather than taken from the AWS SDK, which the app does not carry: S3's header-signed requests
 * are all a media host needs. Nothing here depends on Electron or the network.
 */
import { createHash, createHmac } from 'node:crypto';

export interface SigV4Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

/** The payload hash of a request with no body. */
export const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
/** What a request signs in place of a body it streams without hashing first: every S3 host this app talks to accepts it over https. */
export const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';

export const sha256Hex = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string): Buffer => createHmac('sha256', key).update(data, 'utf8').digest();

/** RFC 3986 encoding, as SigV4 wants it: everything but the unreserved characters, in upper-case hex. */
export const uriEncode = (s: string): string =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** An object key as a URL path: each segment encoded, the slashes between them kept. */
export const encodeKeyPath = (key: string): string => key.split('/').map(uriEncode).join('/');

export interface SigV4Request {
  method: string;
  /** The host the request goes to (with its port when not the default one). */
  host: string;
  /** The path as sent, already encoded (encodeKeyPath), starting with "/". */
  path: string;
  /** The query parameters, unencoded; sorted and encoded here, the same way for the signature and the address. */
  query?: ReadonlyArray<readonly [string, string]>;
  /** Headers to sign and send, besides host, x-amz-date and x-amz-content-sha256, which are added. */
  headers?: Readonly<Record<string, string>>;
  /** The body's SHA-256 in hex, EMPTY_SHA256 for none, or UNSIGNED_PAYLOAD. */
  payloadHash: string;
  region: string;
  credentials: SigV4Credentials;
  /** When it is signed: the signature holds for 15 minutes either side of it. */
  now?: Date;
  service?: string;
}

/** The query string as both the signature and the address carry it: sorted by name, then value, each encoded. */
export function canonicalQuery(query: ReadonlyArray<readonly [string, string]> = []): string {
  return query
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

/** The header values a request is sent with once signed (lower-case names), and the query string to send. */
export function signS3Request(r: SigV4Request): { headers: Record<string, string>; query: string } {
  const service = r.service ?? 's3';
  const amzDate = (r.now ?? new Date())
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.headers ?? {})) headers[k.toLowerCase()] = String(v);
  headers.host = r.host;
  headers['x-amz-date'] = amzDate;
  headers['x-amz-content-sha256'] = r.payloadHash;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n].trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const query = canonicalQuery(r.query);
  const canonicalRequest = [r.method.toUpperCase(), r.path || '/', query, canonicalHeaders, signedHeaders, r.payloadHash].join('\n');
  const scope = `${day}/${r.region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${r.credentials.secretAccessKey}`, day), r.region), service), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign, 'utf8').digest('hex');
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${r.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { headers, query };
}
