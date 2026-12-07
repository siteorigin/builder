import { promisify } from 'node:util';
import { brotliCompress, brotliDecompress, gunzip, gzip } from 'node:zlib';

/**
 * The precompressed copies a build can write beside a file (`app.js.br`, `app.js.gz`), packed and unpacked on libuv's
 * thread pool instead of the main process's event loop (#4278): Brotli at its default quality packs a large bundle for
 * hundreds of milliseconds, and every IPC reply would wait for it.
 */
export const PRECOMPRESSED = ['.br', '.gz'] as const;
export type PrecompressedExt = (typeof PRECOMPRESSED)[number];

/** Run jobs at most `slots` at a time, each when the one before it in line has started. */
export function limiter(slots: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    // A slot handed over by a job that finished is still counted as running.
    if (running < slots) running++;
    else await new Promise<void>((start) => waiting.push(start));
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

/**
 * Two at a time across the whole main process, whatever is exporting or publishing: libuv's pool has four threads,
 * and every file read and write the main process makes shares them.
 */
const codec = limiter(2);

const pack = { '.br': promisify(brotliCompress), '.gz': promisify(gzip) };
const unpack = { '.br': promisify(brotliDecompress), '.gz': promisify(gunzip) };

/** `bytes` as the copy with extension `ext` holds them: Brotli and gzip at their defaults, the same bytes on every export. */
export function precompress(ext: PrecompressedExt, bytes: Buffer): Promise<Buffer> {
  return codec(() => pack[ext](bytes));
}

/**
 * What a copy with extension `ext` holds, unpacked no further than `max` bytes (at least one, the least zlib takes):
 * one that would hold more rejects with ERR_BUFFER_TOO_LARGE, without ever holding it all.
 */
export function unpackWithin(ext: PrecompressedExt, packed: Buffer, max: number): Promise<Buffer> {
  return codec(() => unpack[ext](packed, { maxOutputLength: Math.max(1, max) }));
}
