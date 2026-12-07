/**
 * Reading a reply's body (#4573): no further than its cap, both as sent and once unpacked, and never past what a real
 * file unpacks to: a body that grows more than 200 times its compressed size once past 1 MB is a decompression bomb,
 * stopped as soon as it shows. Its first bytes say what it is, whatever its server calls it, before any of it reaches
 * the caller.
 */
import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Sniffed } from './types';

/** How far a body may unpack before its ratio is held to RATIO, and that ratio. */
export const RATIO_FREE_BYTES = 1024 * 1024;
export const RATIO = 200;
/** How much of a body is looked at to say what it is. */
const SNIFF_BYTES = 4096;

/** A body that cannot be read, by why. */
export class BodyError extends Error {
  constructor(
    readonly code:
      'too-large' | 'unsupported-encoding' | 'invalid-compression' | 'compression-ratio' | 'unsupported-content' | 'sink-failed'
  ) {
    super(code);
  }
}

/** What unpacks a body sent with `encoding`, or null for one sent as it is. */
function decoderFor(encoding: string): NodeJS.ReadWriteStream | null {
  switch (encoding) {
    case '':
    case 'identity':
      return null;
    case 'gzip':
    case 'x-gzip':
      return createGunzip();
    case 'deflate':
      return createInflate();
    case 'br':
      return createBrotliDecompress();
    default:
      // Another, or two at once ("gzip, br").
      throw new BodyError('unsupported-encoding');
  }
}

/** Bytes counted as they pass, and refused past `max`. */
function counted(counter: { n: number }, max: number) {
  return async function* (source: AsyncIterable<Buffer>) {
    for await (const c of source) {
      if ((counter.n += c.length) > max) throw new BodyError('too-large');
      yield c;
    }
  };
}

/** What comes out of an unpacking, held to `max` and to RATIO times what went in (`input`), and to it of `wire`. */
function unpacked(out: { n: number }, input: { n: number }, wire: { n: number }, max: number) {
  return async function* (source: AsyncIterable<Buffer>) {
    for await (const c of source) {
      if ((out.n += c.length) > max) throw new BodyError('too-large');
      if (out.n > RATIO_FREE_BYTES && (out.n > RATIO * input.n || out.n > RATIO * wire.n)) throw new BodyError('compression-ratio');
      yield c;
    }
  };
}

/** A decoder's failure as the body's: zlib's own errors are a body that cannot be unpacked. */
const asBodyError = (e: unknown): unknown =>
  e instanceof BodyError || (e as Error | null)?.name === 'AbortError'
    ? e
    : typeof (e as NodeJS.ErrnoException | null)?.code === 'string' &&
        /^(?:Z_|ERR__|ERR_ZLIB|ERR_BROTLI)/.test((e as NodeJS.ErrnoException).code!)
      ? new BodyError('invalid-compression')
      : e;

/** What a body is by its first bytes. */
export function sniff(bytes: Buffer): Sniffed {
  if (!bytes.length) return 'empty';
  const at = (i: number, ...v: number[]) => v.every((b, j) => bytes[i + j] === b);
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  const head = bytes.toString('latin1', 0, 32);
  if (/^GIF8[79]a/.test(head)) return 'gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'webp';
  if (head.startsWith('wOF2')) return 'woff2';
  if (at(0, 0x1f, 0x8b)) return 'gzip';
  if (head.slice(4, 8) === 'ftyp') {
    const box = Math.min(bytes.readUInt32BE(0), bytes.length, 64);
    const brands = bytes.toString('latin1', 8, Math.max(box, 12));
    if (/avi[fs]/.test(brands)) return 'avif';
    if (/he(?:ic|ix|vc|im|is|vm|vs)|mif1|msf1/.test(brands)) return 'heic';
  }
  // Text has no zeros, but text in UTF-16, which says so with its byte order mark.
  const utf16 = (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe);
  if (!utf16 && bytes.subarray(0, 1024).includes(0)) return 'binary';
  const text = (utf16 ? bytes.toString(bytes[0] === 0xff ? 'utf16le' : 'latin1', 2, SNIFF_BYTES) : bytes.toString('utf8', 0, SNIFF_BYTES))
    .replace(/^﻿/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trimStart();
  if (/^(?:<[?!][^>]*>\s*)*<svg[\s/>]/i.test(text)) return 'svg';
  if (/^(?:<!doctype\s+html|<(?:html|head|body|script|iframe|h1|div|font|table|a|style|title|b|p|br)[\s>/])/i.test(text)) return 'html';
  if (/^<(?:\?xml|[a-z_][\w.:-]*[\s>/])/i.test(text)) return 'xml';
  return 'text';
}

export interface ReadOptions {
  max: number;
  signal: AbortSignal;
  expect?: readonly Sniffed[];
  unpackGzip?: boolean;
  sink?: (chunk: Uint8Array) => Promise<void>;
}

/** Kinds a body's first bytes show for certain, once there are enough of them to read its header. */
const SIGNED: ReadonlySet<Sniffed> = new Set(['jpeg', 'png', 'gif', 'webp', 'avif', 'heic', 'woff2', 'gzip']);
const SIGNATURE_BYTES = 32;

/**
 * Read `res`'s body: its bytes (or their count, when they went to `sink`) and what they are. Its length as said is
 * believed only to refuse it early. When the caller says what it must be (`expect`), its first bytes are held until
 * they show what it is, and only then handed on; otherwise each piece goes on as it comes, its first bytes noted.
 */
export async function readBody(res: IncomingMessage, opts: ReadOptions): Promise<{ bytes?: Buffer; size: number; sniffed: Sniffed }> {
  const { max, signal } = opts;
  if (Number(res.headers['content-length']) > max) throw new BodyError('too-large');
  const decoder = decoderFor((res.headers['content-encoding'] ?? '').trim().toLowerCase());
  const wire = { n: 0 };
  const out = { n: 0 };
  const chunks: Buffer[] = [];
  /** The first bytes, as they came: held back from the caller only while `expect` waits on them. */
  let head = Buffer.alloc(0);
  let settled = !opts.expect;
  const hand = async (c: Buffer) => {
    if (!opts.sink) return void chunks.push(c);
    try {
      await opts.sink(c);
    } catch {
      throw new BodyError('sink-failed');
    }
  };
  /** Whether what is held says enough: all a sniff reads, the whole body, or a signature already plain. */
  const decide = async (ended: boolean) => {
    if (!ended && head.length < SNIFF_BYTES && !(head.length >= SIGNATURE_BYTES && SIGNED.has(sniff(head)))) return;
    settled = true;
    if (!opts.expect!.includes(sniff(head))) throw new BodyError('unsupported-content');
    if (head.length) await hand(head);
  };
  const keep = async (source: AsyncIterable<Buffer>) => {
    for await (const c of source) {
      if (settled) {
        if (head.length < SNIFF_BYTES) head = Buffer.concat([head, c.subarray(0, SNIFF_BYTES - head.length)]);
        await hand(c);
        continue;
      }
      head = Buffer.concat([head, c]);
      await decide(false);
    }
    if (!settled) await decide(true);
  };
  try {
    if (decoder) await pipeline(res, counted(wire, max), decoder, unpacked(out, wire, wire, max), keep, { signal });
    else await pipeline(res, counted(wire, max), keep, { signal });
  } catch (e) {
    throw asBodyError(e);
  }
  const size = decoder ? out.n : wire.n;
  const sniffed = sniff(head.subarray(0, SNIFF_BYTES));
  if (opts.sink) return { size, sniffed };
  const bytes = Buffer.concat(chunks);
  if (!opts.unpackGzip || sniffed !== 'gzip') return { bytes, size, sniffed };
  // A file that is itself a gzip file: unpacked as a body sent compressed is, held to the same cap and ratio, both to
  // what it was and to what was sent.
  const inner = { n: 0 };
  const innerOut = { n: 0 };
  const unpackedChunks: Buffer[] = [];
  try {
    await pipeline(
      Readable.from([bytes]),
      counted(inner, max),
      createGunzip(),
      unpacked(innerOut, inner, wire, max),
      async (source: AsyncIterable<Buffer>) => {
        for await (const c of source) unpackedChunks.push(c);
      },
      { signal }
    );
  } catch (e) {
    throw asBodyError(e);
  }
  const whole = Buffer.concat(unpackedChunks);
  return { bytes: whole, size: whole.length, sniffed: sniff(whole.subarray(0, SNIFF_BYTES)) };
}
