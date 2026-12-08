/**
 * The key Cloudflare keeps a file's bytes under, as wrangler names it for a Pages project and a Worker's assets alike:
 * BLAKE3 of the bytes written in base64, then of the file's extension, its first 32 hex characters. Imports only the
 * hash, so it runs in a task thread (thread-tasks/cloudflare-asset-key.ts, #4286) as well as in the main process.
 */
import { posix } from 'node:path';
import { blake3 } from '@noble/hashes/blake3.js';
import { bytesToHex } from '@noble/hashes/utils.js';

/** A file's extension, without its dot and as written (as wrangler takes it, `.htaccess` has none): its key and type come from it. */
export const extensionOf = (path: string): string => posix.extname(path).slice(1);

/**
 * The bytes hashed at a time: a multiple of 3, so each piece's base64 has no padding and the pieces' base64 run together
 * is the whole file's. The file is never written out in base64 whole, nor copied.
 */
const PIECE = 3 * 64 * 1024;

/** The key of `bytes` with the extension `ext` (extensionOf). */
export function assetKeyOf(bytes: Uint8Array, ext: string): string {
  const hash = blake3.create();
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // base64 is ASCII: its UTF-8 bytes are its characters' codes.
  for (let at = 0; at < view.length; at += PIECE) hash.update(Buffer.from(view.subarray(at, at + PIECE).toString('base64'), 'latin1'));
  hash.update(Buffer.from(ext, 'utf8'));
  return bytesToHex(hash.digest()).slice(0, 32);
}

/** The key of `bytes`, the file at `path`. */
export const assetKey = (bytes: Uint8Array, path: string): string => assetKeyOf(bytes, extensionOf(path));
