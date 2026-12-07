import { fromBase64Url, toBase64Url } from '../base64url';

export { fromBase64Url, toBase64Url };

/**
 * Byte helpers for the editorial protocol's cryptography. Web Crypto only, so the Electron main process, the relay
 * Worker and the browser writer run the same code; nothing here may import `node:*` or a DOM-only type.
 */

// CryptoKey is a global type in the DOM library but only a value in Node's types; all of them name it through
// `crypto`. The bare global, never `globalThis.crypto`: Cloudflare's Worker types declare it as a constant, which
// is not a property of globalThis.
export type EditorialCryptoKey = Parameters<typeof crypto.subtle.sign>[1];

export type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();

/** UTF-8 bytes of `text`, on an ArrayBuffer of their own so Web Crypto takes them on every platform. */
export function utf8(text: string): Bytes {
  return copy(encoder.encode(text));
}

/** A copy of `bytes` on a fresh ArrayBuffer. */
export function copy(bytes: Uint8Array): Bytes {
  const out = new Uint8Array(bytes.length);
  out.set(bytes);
  return out;
}

/** The parts one after another. */
export function concat(...parts: readonly Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** `value` as `length` big-endian bytes (RFC 8017's I2OSP). Refuses a value that does not fit. */
export function i2osp(value: number, length: number): Bytes {
  if (!Number.isSafeInteger(value) || value < 0 || (length < 7 && value >= 2 ** (8 * length)))
    throw new RangeError('Integer does not fit.');
  const out = new Uint8Array(length);
  let v = value;
  for (let i = length - 1; i >= 0 && v > 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  return out;
}

/** Whether two byte strings are equal, comparing every byte whatever the first difference. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Whether every byte is zero. */
export function isAllZero(bytes: Uint8Array): boolean {
  let acc = 0;
  for (const b of bytes) acc |= b;
  return acc === 0;
}

/** `length` bytes from the platform's secure random source. */
export function randomBytes(length: number): Bytes {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

/** SHA-256 of `bytes`. */
export async function sha256(bytes: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', copy(bytes)));
}

/** Lowercase hex, for test vectors and digests written as text. */
export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Lowercase or uppercase hex as bytes, or null when it is not an even run of hex digits. */
export function fromHex(text: string): Bytes | null {
  if (typeof text !== 'string' || text.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(text)) return null;
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** HMAC-SHA256 of `data` under `key`. A zero-length key is the same HMAC key as 32 zero bytes, which Web Crypto takes. */
export async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Bytes> {
  const k = await crypto.subtle.importKey('raw', key.length ? copy(key) : new Uint8Array(32), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign'
  ]);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, copy(data)));
}

/** HKDF-Extract (RFC 5869) with SHA-256. */
export function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Bytes> {
  return hmacSha256(salt, ikm);
}

/** HKDF-Expand (RFC 5869) with SHA-256: `length` bytes, at most 255 blocks. */
export async function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Promise<Bytes> {
  if (!Number.isInteger(length) || length < 0 || length > 255 * 32) throw new RangeError('HKDF-Expand length out of range.');
  const out = new Uint8Array(length);
  let previous: Uint8Array = new Uint8Array(0);
  for (let i = 1, at = 0; at < length; i++) {
    previous = await hmacSha256(prk, concat(previous, info, Uint8Array.of(i)));
    out.set(previous.subarray(0, Math.min(32, length - at)), at);
    at += 32;
  }
  return out;
}

/** The unpadded base64url length of `bytes` bytes. */
export const b64Length = (bytes: number): number => Math.ceil((bytes * 4) / 3);

/** Canonical base64url of exactly `length` bytes as those bytes, or null for any other text. */
export function fixedBytes(text: unknown, length: number): Bytes | null {
  if (typeof text !== 'string' || text.length !== b64Length(length)) return null;
  const bytes = fromBase64Url(text);
  return bytes && bytes.length === length ? bytes : null;
}

/** Bytes of an opaque protocol ID: mailboxes, grants, assignments, submissions, decisions and attachments. */
export const ID_BYTES = 16;
/** A fresh opaque protocol ID: 16 random bytes, 22 characters of base64url. */
export const newId = (): string => toBase64Url(randomBytes(ID_BYTES));

/** SHA-256 of `bytes` as base64url (43 characters): key IDs, digests of ciphertext and of signed transcripts. */
export async function digest64(bytes: Uint8Array): Promise<string> {
  return toBase64Url(await sha256(bytes));
}

/** How deep a canonical JSON value may nest. */
const MAX_JSON_DEPTH = 32;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * `value` as RFC 8785 canonical JSON (JCS), for the values this protocol signs and seals: null, booleans, finite
 * numbers, strings with no lone surrogate, arrays with no holes and plain objects, each object's members sorted by
 * their names' UTF-16 code units. A member whose value is undefined is left out, as JSON.stringify leaves it out. A
 * member named `__proto__` is refused: JSON.parse makes it an own member, which a schema's record would then drop
 * unseen. Throws on anything else, so two parties that hold the same value always write the same bytes.
 */
export function canonicalJson(value: unknown, depth = 0): string {
  if (depth > MAX_JSON_DEPTH) throw new Error('Value nests too deeply.');
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Not a finite number.');
    return JSON.stringify(value);
  }
  if (typeof value === 'string') {
    if (LONE_SURROGATE.test(value)) throw new Error('Text holds a lone surrogate.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i)) throw new Error('An array has a hole.');
      items.push(canonicalJson(value[i], depth + 1));
    }
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const record = value as Record<string, unknown>;
    if (Object.hasOwn(record, '__proto__')) throw new Error('A member is named __proto__.');
    const members = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort()
      .map((k) => `${canonicalJson(k, depth + 1)}:${canonicalJson(record[k], depth + 1)}`);
    return `{${members.join(',')}}`;
  }
  throw new Error('Not a JSON value.');
}

/** `value` as canonical JSON in UTF-8. */
export const canonicalBytes = (value: unknown): Bytes => utf8(canonicalJson(value));

/**
 * The parsed value of canonical JSON bytes, or null unless they are exactly that: at most `maxBytes`, valid UTF-8,
 * JSON, and written as canonicalJson writes it (which also refuses a member named twice, which JSON.parse would let
 * the last one win). What a reader then checks with a schema is what the sender sealed, and nothing else reads it.
 */
export function readCanonicalJson(bytes: Uint8Array, maxBytes: number): unknown {
  if (!(bytes instanceof Uint8Array) || bytes.length > maxBytes) return null;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  try {
    const value: unknown = JSON.parse(text);
    return canonicalJson(value) === text ? value : null;
  } catch {
    return null;
  }
}

/** The fixed start of every label the protocol hashes, signs or binds, so none is ever valid for anything else. */
export const TRANSCRIPT_PREFIX = 'siteorigin-editorial/v1/';

/**
 * The exact bytes the protocol signs or binds for one purpose: its label, a zero byte, then the value as canonical
 * JSON. Labels never hold a zero byte, so no transcript for one label is ever one for another.
 */
export function transcript(label: string, value: unknown): Bytes {
  if (!/^[a-z][a-z0-9-]*$/.test(label)) throw new Error('Not a transcript label.');
  return concat(utf8(TRANSCRIPT_PREFIX + label), Uint8Array.of(0), canonicalBytes(value));
}
