import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, promises as fsp, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashFileAt, readTextAt } from '../../src/main/project/stable-read';
import { sameStamp, stampOf } from '@shared/file-stamp';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('hashing a file through one handle', () => {
  it('hashes every byte of files smaller than, as large as and larger than the pieces it reads in', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stable-read-'));
    dirs.push(dir);
    const MiB = 1 << 20;
    for (const size of [0, 1, 1023, 1024, 1025, 5000, MiB - 1, MiB, MiB + 17, 3 * MiB + 5]) {
      const bytes = randomBytes(size);
      const file = join(dir, `f-${size}`);
      writeFileSync(file, bytes);
      let counted = 0;
      const got = await hashFileAt(file, (n) => (counted += n));
      expect(typeof got === 'object' && got.hash, `a file of ${size} bytes`).toBe(createHash('sha256').update(bytes).digest('hex'));
      expect(counted, `a file of ${size} bytes`).toBe(size);
    }
  });

  it('reads into a piece the size of the file, at least 1 KiB and at most 1 MiB, never a fresh 1 MiB for a small file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stable-read-'));
    dirs.push(dir);
    const pieces: number[] = [];
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
      const handle = await open(...args);
      const read = handle.read.bind(handle) as (buffer: Buffer, ...rest: unknown[]) => Promise<unknown>;
      (handle as unknown as { read: typeof read }).read = (buffer: Buffer, ...rest: unknown[]) => {
        pieces.push(buffer.length);
        return read(buffer, ...rest);
      };
      return handle;
    });
    const MiB = 1 << 20;
    const sizes: Array<[number, number]> = [
      [0, 1024],
      [100, 1024],
      [5000, 5000],
      [3 * MiB + 5, MiB]
    ];
    for (const [size, piece] of sizes) {
      writeFileSync(join(dir, `p-${size}`), randomBytes(size));
      pieces.length = 0;
      expect(typeof (await hashFileAt(join(dir, `p-${size}`), () => undefined))).toBe('object');
      expect(new Set(pieces), `a file of ${size} bytes`).toEqual(new Set([piece]));
    }
  });
});

describe('reading a document with the size its handle already reported', () => {
  async function openDoc(input: string) {
    const dir = mkdtempSync(join(tmpdir(), 'stable-read-'));
    dirs.push(dir);
    const path = join(dir, 'page.json');
    writeFileSync(path, input);
    const handle = await fsp.open(path, 'r');
    vi.spyOn(fsp, 'open').mockResolvedValueOnce(handle);
    const readFile = vi.spyOn(handle, 'readFile');
    return { path, handle, readFile };
  }
  it.each([0, 1, 2 ** 16, 2 ** 16 + 1])('returns all %i bytes and keeps a stable stamp', async (size) => {
    const value = size >= 3 ? '☀' + 'q'.repeat(size - 3) : 'q'.repeat(size);
    const { path, handle, readFile } = await openDoc(value);
    const result = await readTextAt(path);
    expect(result?.text).toBe(value);
    expect(result?.st?.size).toBe(BigInt(size));
    if (size && size <= 2 ** 16) expect(readFile).not.toHaveBeenCalled();
    expect(handle.fd).toBe(-1);
  });
  it('starts from the beginning of the same handle after a short read', async () => {
    const { path, handle, readFile } = await openDoc('before');
    const read = handle.read.bind(handle);
    const first = vi.spyOn(handle, 'read').mockImplementationOnce(((buffer: Buffer) => read(buffer, 0, 2, 0)) as typeof handle.read);
    const result = await readTextAt(path);
    expect(result?.text).toBe('before');
    expect(result?.st?.size).toBe(6n);
    expect(first).toHaveBeenCalled();
    expect(readFile).toHaveBeenCalledTimes(1);
  });
  it('reads a file that grew after its stat without giving it the earlier stamp', async () => {
    const { path, handle } = await openDoc('before');
    const read = handle.read.bind(handle);
    vi.spyOn(handle, 'read').mockImplementationOnce(((buffer: Buffer) => {
      writeFileSync(path, 'before and after');
      return read(buffer, 0, buffer.length, 0);
    }) as typeof handle.read);
    expect(await readTextAt(path)).toEqual({ text: 'before and after', st: null });
  });
});

it('compares exactly the five file stamp fields without losing a nanosecond', () => {
  const first = { dev: 11n, ino: 12n, size: 13n, mtimeNs: 1700000000000000000n, ctimeNs: 1800000000000000000n };
  expect(sameStamp(first, { ...first })).toBe(true);
  for (const field of ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'] as const) {
    const next = { ...first, [field]: first[field] + 1n };
    expect(stampOf(next)).not.toBe(stampOf(first));
    expect(sameStamp(first, next), field).toBe(false);
  }
});
