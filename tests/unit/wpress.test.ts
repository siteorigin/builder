/**
 * Reading an All-in-One WP Migration backup (`.wpress`, #3703) in place: its members are walked header by header,
 * their bytes read only when asked for and checked against their CRC-32, and an archive that is damaged or cut short
 * is refused, whichever version of the plugin wrote it.
 */
import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  MAX_CHUNK,
  SEALED_CHUNK,
  WPRESS_HEADER,
  WpressError,
  WpressKey,
  isWpressHead,
  readWpressMember,
  scanWpress,
  wpressMemberAt,
  wpressMemberBytes,
  wpressMemberSize,
  type WpressMember,
  type WpressSource
} from '../../src/main/wpress';
import { bzcompress, encryptString, encryptedPackage, gzcompress, wpress, type WpressFile } from './fixtures/wpress';

const source = (bytes: Buffer): WpressSource & { reads: number } => {
  const s = {
    size: bytes.length,
    reads: 0,
    read: async (buffer: Buffer, position: number) => {
      s.reads++;
      return bytes.copy(buffer, 0, position, Math.min(bytes.length, position + buffer.length));
    }
  };
  return s;
};

const FILES: WpressFile[] = [
  { name: 'package.json', bytes: '{"SiteURL":"https://example.test"}' },
  { name: 'uploads/2019/03/loaf.jpg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) },
  { name: 'uploads/2019/03/empty.txt', bytes: '' },
  { name: 'database.sql', bytes: 'CREATE TABLE `SERVMASK_PREFIX_options` (`option_name` text);\n' }
];

async function members(bytes: Buffer, opts: Parameters<typeof scanWpress>[1] = {}): Promise<WpressMember[]> {
  const out: WpressMember[] = [];
  for await (const m of scanWpress(source(bytes), opts)) out.push(m);
  return out;
}

describe('a .wpress backup, read in place (#3703)', () => {
  it('walks every member in order, by its path, without reading what any member holds', async () => {
    const bytes = wpress(FILES);
    const src = source(bytes);
    const progress: Array<[number, number]> = [];
    const found: WpressMember[] = [];
    for await (const m of scanWpress(src, { onProgress: (done, total) => progress.push([done, total]) })) found.push(m);
    expect(found.map((m) => [m.name, m.size])).toEqual(FILES.map((f) => [f.name, Buffer.byteLength(f.bytes)]));
    // A header read for each member, and one for the end-of-file block: never the members' bytes.
    expect(src.reads).toBe(FILES.length + 1);
    expect(found[0].offset).toBe(0);
    expect(found[1].offset).toBe(WPRESS_HEADER + found[0].size);
    expect(progress.at(-1)).toEqual([bytes.length, bytes.length]);
    expect(progress.every(([d], i) => i === 0 || d >= progress[i - 1][0])).toBe(true);
  });

  it('reads a member’s bytes, checked against the CRC-32 its header gives, in older backups with no CRC too', async () => {
    for (const version of ['v2', 'v1'] as const) {
      const bytes = wpress(FILES, { version });
      const found = await members(bytes);
      expect(found[1].crc === null).toBe(version === 'v1');
      for (const [i, f] of FILES.entries())
        expect((await readWpressMember(source(bytes), found[i], { maxBytes: 1024 })).toString('latin1')).toBe(
          Buffer.from(f.bytes).toString('latin1')
        );
    }
  });

  it('refuses a member whose bytes are not those its CRC-32 names, only once they have all been read', async () => {
    const bytes = wpress(FILES);
    const [, loaf] = await members(bytes);
    bytes[loaf.offset + WPRESS_HEADER + 2] ^= 0xff;
    await expect(readWpressMember(source(bytes), loaf, { maxBytes: 1024 })).rejects.toThrow(
      new WpressError('"uploads/2019/03/loaf.jpg" in it is damaged. Download or copy the backup again, then try again.')
    );
  });

  it('refuses a member larger than the read takes, before reading it', async () => {
    const bytes = wpress(FILES);
    const [, loaf] = await members(bytes);
    const src = source(bytes);
    await expect(readWpressMember(src, loaf, { maxBytes: 3 })).rejects.toThrow(WpressError);
    expect(src.reads).toBe(0);
  });

  it('finds a member again by where its header is, and nothing where there is none', async () => {
    const bytes = wpress(FILES);
    const found = await members(bytes);
    expect(await wpressMemberAt(source(bytes), found[3].offset)).toEqual(found[3]);
    await expect(wpressMemberAt(source(bytes), found[3].offset + 1)).rejects.toThrow(WpressError);
    await expect(wpressMemberAt(source(bytes), bytes.length - WPRESS_HEADER)).rejects.toThrow(WpressError);
  });

  it('refuses a backup cut short, with no end-of-file block, or whose end-of-file block says otherwise', async () => {
    const damaged = 'it is damaged or incomplete. Download or copy it again, then try again.';
    const whole = wpress(FILES);
    await expect(members(wpress(FILES, { noEnd: true }))).rejects.toThrow(damaged);
    await expect(members(whole.subarray(0, whole.length - 10))).rejects.toThrow(damaged);
    // A member running past the end, and a header that is not one.
    await expect(members(whole.subarray(0, WPRESS_HEADER + 5))).rejects.toThrow(damaged);
    const garbage = Buffer.from(whole);
    garbage.write('x', 260, 'latin1');
    await expect(members(garbage)).rejects.toThrow(damaged);
    // The end-of-file block's size names where it is.
    const moved = Buffer.from(whole);
    moved.write(String(whole.length - WPRESS_HEADER + 1), moved.length - WPRESS_HEADER + 255, 'latin1');
    await expect(members(moved)).rejects.toThrow(damaged);
  });

  it('stops walking and reading once aborted', async () => {
    const bytes = wpress(FILES);
    const abort = new AbortController();
    const seen: string[] = [];
    const walked = (async () => {
      for await (const m of scanWpress(source(bytes), { signal: abort.signal })) {
        seen.push(m.name);
        abort.abort();
      }
    })();
    await expect(walked).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));
    expect(seen).toEqual(['package.json']);
    const [, loaf] = await members(bytes);
    await expect(
      (async () => {
        for await (const _ of wpressMemberBytes(source(bytes), loaf, { signal: abort.signal })) void _;
      })()
    ).rejects.toBe(abort.signal.reason);
  });

  it('tells a backup by its first header, its package.json, cut short or not, and nothing else for one', () => {
    const bytes = wpress(FILES);
    expect(isWpressHead(bytes.subarray(0, 256 * 1024))).toBe(true);
    expect(isWpressHead(wpress(FILES, { version: 'v1' }))).toBe(true);
    // Its reader says it is cut short.
    expect(isWpressHead(bytes.subarray(0, WPRESS_HEADER))).toBe(true);
    // A first member other than package.json, an end-of-file block alone, and anything that is not a header.
    expect(isWpressHead(wpress(FILES.slice(1)))).toBe(false);
    expect(isWpressHead(wpress([]))).toBe(false);
    expect(isWpressHead(wpress([{ name: 'nested/package.json', bytes: '{}' }]))).toBe(false);
    expect(isWpressHead(bytes.subarray(0, WPRESS_HEADER - 1))).toBe(false);
    expect(isWpressHead(Buffer.from('PK\u0003\u0004'.padEnd(5000, '\0')))).toBe(false);
    expect(isWpressHead(Buffer.alloc(5000, 'a'))).toBe(false);
    expect(isWpressHead(Buffer.alloc(5000))).toBe(false);
  });

  describe('compressed (#3708)', () => {
    /** Text that compresses well, and bytes that don't: a database and a picture. */
    const DUMP = Buffer.from("INSERT INTO `SERVMASK_PREFIX_posts` VALUES (10,'Winter workshop');\n".repeat(20000));
    const PHOTO = randomBytes(300_000);
    const COMPRESSED: WpressFile[] = [
      { name: 'package.json', bytes: '{"Compression":{"Enabled":true,"Type":"gzip"}}' },
      { name: 'multisite.json', bytes: '{"Network":true}' },
      { name: 'uploads/package.json', bytes: '{"a":1}' },
      { name: 'uploads/2019/03/loaf.jpg', bytes: PHOTO },
      { name: 'uploads/2019/03/empty.txt', bytes: '' },
      { name: 'database.sql', bytes: DUMP }
    ];
    const read = async (bytes: Buffer, m: WpressMember, compression: 'gzip' | 'bzip2' | null, onRead?: (n: number) => void) => {
      const out: Buffer[] = [];
      for await (const c of wpressMemberBytes(source(bytes), m, { compression, onRead })) out.push(c);
      return out;
    };

    it.each(['gzip', 'bzip2'] as const)(
      'reads each member of a %s backup decompressed, in several chunks, its package.json and multisite.json as they are',
      async (compression) => {
        // Chunks of 100000 bytes: the database takes 14, the picture 3.
        const bytes = wpress(COMPRESSED, { compression, chunk: 100_000 });
        const found = await members(bytes);
        expect(found.map((m) => m.name)).toEqual(COMPRESSED.map((f) => f.name));
        // Only the archive's own package.json and multisite.json are stored as they are: one under uploads/ is compressed.
        expect(found.map((m, i) => m.size === Buffer.byteLength(COMPRESSED[i].bytes))).toEqual([true, true, false, false, true, false]);
        expect(found[5].size).toBeLessThan(DUMP.length / 10);
        for (const [i, f] of COMPRESSED.entries())
          expect(
            (await readWpressMember(source(bytes), found[i], { maxBytes: DUMP.length, compression })).equals(Buffer.from(f.bytes))
          ).toBe(true);
        // A chunk at a time, each as it was compressed, telling how far into the member's stored bytes it has read.
        const told: number[] = [];
        const chunks = await read(bytes, found[5], compression, (n) => told.push(n));
        expect(chunks.map((c) => c.length)).toEqual([...Array(13).fill(100_000), DUMP.length - 1_300_000]);
        expect(told).toEqual([...told].sort((a, b) => a - b));
        expect(told.at(-1)).toBe(found[5].size);
        // Read as if it weren't compressed, its CRC-32 is not its own.
        await expect(readWpressMember(source(bytes), found[5], { maxBytes: DUMP.length })).rejects.toThrow(WpressError);
      }
    );

    it('refuses a member whose chunk is damaged, cut short, followed by anything, or says it is larger than a chunk may be', async () => {
      const damaged = new WpressError('"database.sql" in it is damaged. Download or copy the backup again, then try again.');
      const files: WpressFile[] = [
        { name: 'package.json', bytes: '{}' },
        { name: 'database.sql', bytes: DUMP }
      ];
      for (const compression of ['gzip', 'bzip2'] as const) {
        const bytes = wpress(files, { compression, chunk: 100_000 });
        const [, db] = await members(bytes);
        const start = db.offset + WPRESS_HEADER;
        const first = bytes.readUInt32BE(start);
        // A byte of its second chunk changed: refused there, after the first chunk was read.
        const flipped = Buffer.from(bytes);
        flipped[start + 4 + first + 4 + 20] ^= 0xff;
        const got: Buffer[] = [];
        await expect(
          (async () => {
            for await (const c of wpressMemberBytes(source(flipped), db, { compression })) got.push(c);
          })()
        ).rejects.toThrow(damaged);
        expect(got.map((c) => c.length)).toEqual([100_000]);
        // A length that runs past the member, and one of nothing.
        for (const length of [db.size, 0]) {
          const bad = Buffer.from(bytes);
          bad.writeUInt32BE(length, start);
          await expect(readWpressMember(source(bad), db, { maxBytes: DUMP.length, compression })).rejects.toThrow(damaged);
        }
        // One larger than any chunk may be, in a member that holds that much: refused before it is read.
        const huge = Buffer.alloc(4 + MAX_CHUNK + 1);
        huge.writeUInt32BE(MAX_CHUNK + 1);
        const hugeBytes = wpress([files[0], { name: 'database.sql', bytes: huge }], { version: 'v1' });
        const [, hugeDb] = await members(hugeBytes);
        const src = source(hugeBytes);
        await expect(readWpressMember(src, hugeDb, { maxBytes: 4 * MAX_CHUNK, compression })).rejects.toThrow(damaged);
        expect(src.reads).toBe(1);
        // Each chunk read whole and decompressed whole: what isn't one is damaged, and so is a chunk with more after its
        // stream. Older backups' headers give no CRC-32, so nothing but the chunk itself can say so.
        const zlib = compression === 'gzip' ? gzcompress : bzcompress;
        const framed = (body: Buffer) => {
          const head = Buffer.alloc(4);
          head.writeUInt32BE(body.length);
          return wpress([files[0], { name: 'database.sql', bytes: Buffer.concat([head, body]) }], { version: 'v1' });
        };
        const whole = framed(zlib(DUMP.subarray(0, 1000)));
        const [, ok] = await members(whole);
        expect((await readWpressMember(source(whole), ok, { maxBytes: DUMP.length, compression })).equals(DUMP.subarray(0, 1000))).toBe(
          true
        );
        for (const body of [
          zlib(DUMP.subarray(0, 1000)).subarray(0, 10),
          Buffer.concat([zlib(DUMP.subarray(0, 1000)), Buffer.from('extra')]),
          Buffer.from('not compressed')
        ]) {
          const raw = framed(body);
          const [, m] = await members(raw);
          await expect(readWpressMember(source(raw), m, { maxBytes: DUMP.length, compression })).rejects.toThrow(damaged);
        }
        // Its last chunk's length cut off.
        const [, again] = await members(bytes);
        const short = wpress([
          files[0],
          { name: 'database.sql', bytes: Buffer.concat([bytes.subarray(start, start + db.size), Buffer.from([0, 0])]) }
        ]);
        await expect(
          readWpressMember(source(short), { ...again, size: db.size + 2, crc: null }, { maxBytes: DUMP.length * 2, compression })
        ).rejects.toThrow(damaged);
      }
    });

    it('never decompresses a chunk into more than a chunk may hold, or a member into more than the read takes', async () => {
      // A chunk of zeros the plugin would never write: two megabytes from a few kilobytes.
      const bomb = gzcompress(Buffer.alloc(2 * MAX_CHUNK));
      const head = Buffer.alloc(4);
      head.writeUInt32BE(bomb.length);
      const bytes = wpress([
        { name: 'package.json', bytes: '{}' },
        { name: 'uploads/huge.bmp', bytes: Buffer.concat([head, bomb]) }
      ]);
      const [, m] = await members(bytes);
      await expect(readWpressMember(source(bytes), { ...m, crc: null }, { maxBytes: 64 * MAX_CHUNK, compression: 'gzip' })).rejects.toThrow(
        '"uploads/huge.bmp" in it is damaged.'
      );
      const fine = wpress(
        [
          { name: 'package.json', bytes: '{}' },
          { name: 'database.sql', bytes: DUMP }
        ],
        { compression: 'gzip' }
      );
      const [, db] = await members(fine);
      await expect(readWpressMember(source(fine), db, { maxBytes: DUMP.length - 1, compression: 'gzip' })).rejects.toThrow(
        '"database.sql" in it is too large to read.'
      );
    });

    it('tells how large a compressed member is once read, decompressing it only when its chunks could hold more than the read takes', async () => {
      const big = Buffer.alloc(3 * 512000, 'a');
      const bytes = wpress(
        [
          { name: 'package.json', bytes: '{}' },
          { name: 'uploads/flat.bmp', bytes: big },
          { name: 'uploads/photo.jpg', bytes: PHOTO }
        ],
        { compression: 'gzip' }
      );
      const [, flat, photo] = await members(bytes);
      // A few kilobytes in the backup, three chunks of the plugin's once read.
      expect(flat.size).toBeLessThan(10_000);
      const src = source(bytes);
      // Three chunks can't give more than three times a chunk's most: only their headers are read.
      expect(await wpressMemberSize(src, flat, 3 * MAX_CHUNK, { compression: 'gzip' })).toBeLessThanOrEqual(3 * MAX_CHUNK);
      expect(src.reads).toBe(3);
      expect(await wpressMemberSize(source(bytes), flat, big.length, { compression: 'gzip' })).toBe(big.length);
      expect(await wpressMemberSize(source(bytes), flat, big.length - 1, { compression: 'gzip' })).toBeGreaterThan(big.length - 1);
      expect(await wpressMemberSize(source(bytes), flat, 1000, { compression: 'gzip' })).toBeGreaterThan(1000);
      // One chunk can give more than a small limit: it is decompressed to tell.
      expect(await wpressMemberSize(source(bytes), photo, 1000, { compression: 'gzip' })).toBeGreaterThan(1000);
      // Not compressed: its size in the archive.
      expect(await wpressMemberSize(source(bytes), photo, 1000)).toBe(photo.size);
      expect(await wpressMemberSize(source(bytes), photo, PHOTO.length, { compression: 'gzip' })).toBeLessThanOrEqual(PHOTO.length);
    });
  });

  describe('encrypted (#3709)', () => {
    const PASSWORD = 'correct horse – battery';
    const DUMP = Buffer.from("INSERT INTO `SERVMASK_PREFIX_posts` VALUES (10,'Winter workshop');\n".repeat(20000));
    const PHOTO = randomBytes(300_000);
    const FILES_ENC: WpressFile[] = [
      { name: 'package.json', bytes: JSON.stringify(encryptedPackage(PASSWORD)) },
      { name: 'multisite.json', bytes: '{"Network":true}' },
      { name: 'uploads/2019/03/loaf.jpg', bytes: PHOTO },
      { name: 'uploads/2019/03/empty.txt', bytes: '' },
      { name: 'database.sql', bytes: DUMP }
    ];
    const key = new WpressKey(PASSWORD);

    it('tells the backup’s password from any other by its signature, before anything else is read', () => {
      const { EncryptedSignature } = encryptedPackage(PASSWORD);
      expect(key.signs(EncryptedSignature)).toBe(true);
      // Another IV, the same password: still its signature.
      expect(key.signs(encryptedPackage(PASSWORD).EncryptedSignature)).toBe(true);
      for (const wrong of ['', 'correct horse – battery ', 'Correct horse – battery', 'wrong'])
        expect(new WpressKey(wrong).signs(EncryptedSignature)).toBe(false);
      // Anything else encrypted with it is not its signature, and nothing that isn't one is.
      expect(key.signs(encryptString('something else', PASSWORD).toString('base64'))).toBe(false);
      for (const junk of [undefined, null, 42, '', 'not base64!', Buffer.alloc(40).toString('base64'), 'A'.repeat(10_000)])
        expect(key.signs(junk)).toBe(false);
      // The key never prints: it holds no trace of the password, and shows none of itself.
      expect(JSON.stringify({ key })).toBe('{"key":"[key]"}');
      expect(String(Object.keys(key))).toBe('');
    });

    it.each([
      ['not compressed', undefined],
      ['gzip compressed', 'gzip'],
      ['bzip2 compressed', 'bzip2']
    ] as const)('reads each member of an encrypted backup, %s, its package.json and multisite.json as they are', async (_, compression) => {
      const bytes = wpress(FILES_ENC, { compression, password: PASSWORD, chunk: compression ? 100_000 : undefined });
      const found = await members(bytes);
      expect(found.map((m) => m.name)).toEqual(FILES_ENC.map((f) => f.name));
      expect(found.map((m, i) => m.size === Buffer.byteLength(FILES_ENC[i].bytes))).toEqual([true, true, false, true, false]);
      for (const [i, f] of FILES_ENC.entries())
        expect(
          (await readWpressMember(source(bytes), found[i], { maxBytes: DUMP.length, compression, key })).equals(Buffer.from(f.bytes))
        ).toBe(true);
      // Read without its key, or with another password's, it is damaged.
      await expect(readWpressMember(source(bytes), found[4], { maxBytes: DUMP.length * 2, compression })).rejects.toThrow(WpressError);
      await expect(
        readWpressMember(source(bytes), found[4], { maxBytes: DUMP.length * 2, compression, key: new WpressKey('wrong') })
      ).rejects.toThrow('"database.sql" in it is damaged.');
      // Telling its size: never under what it gives.
      expect(await wpressMemberSize(source(bytes), found[2], PHOTO.length, { compression, key })).toBeLessThanOrEqual(PHOTO.length);
      if (!compression)
        for (const limit of [PHOTO.length, PHOTO.length + 5, PHOTO.length + 15])
          expect(await wpressMemberSize(source(bytes), found[2], limit, { key })).toBe(PHOTO.length);
      expect(await wpressMemberSize(source(bytes), found[2], PHOTO.length - 1, { compression, key })).toBeGreaterThan(PHOTO.length - 1);
    });

    it('reads an uncompressed member chunk by chunk as the plugin wrote it, whatever its last chunk holds', async () => {
      // Its last chunk empty, a byte, a block short of a whole chunk, and whole: 512000 bytes take SEALED_CHUNK encrypted.
      for (const length of [0, 1, 512000, 512001, 2 * 512000 - 16, 2 * 512000 - 1, 2 * 512000, 2 * 512000 + 15]) {
        const body = randomBytes(length);
        const bytes = wpress(
          [
            { name: 'package.json', bytes: '{}' },
            { name: 'database.sql', bytes: body }
          ],
          { password: PASSWORD }
        );
        const [, db] = await members(bytes);
        const chunks: Buffer[] = [];
        const told: number[] = [];
        for await (const c of wpressMemberBytes(source(bytes), db, { key, onRead: (n) => told.push(n) })) chunks.push(c);
        expect(Buffer.concat(chunks).equals(body)).toBe(true);
        expect(chunks.slice(0, -1).every((c) => c.length === 512000)).toBe(true);
        expect(told.at(-1) ?? 0).toBe(db.size);
        const rest = length % 512000;
        expect(db.size).toBe(Math.floor(length / 512000) * SEALED_CHUNK + (rest ? 16 + (Math.floor(rest / 16) + 1) * 16 : 0));
        expect(await readWpressMember(source(bytes), db, { maxBytes: length, key })).toEqual(body);
        if (length) await expect(readWpressMember(source(bytes), db, { maxBytes: length - 1, key })).rejects.toThrow('too large');
      }
    });

    it('says a member whose last encrypted chunk isn’t an IV and whole blocks is damaged, rather than telling its size', async () => {
      for (const length of [16, 17, 31, 33, 47, SEALED_CHUNK + 16, SEALED_CHUNK + 20, SEALED_CHUNK + 40]) {
        const bytes = wpress([
          { name: 'package.json', bytes: '{}' },
          { name: 'uploads/2019/03/loaf.jpg', bytes: randomBytes(length) }
        ]);
        const [, m] = await members(bytes);
        await expect(wpressMemberSize(source(bytes), m, 10_000_000, { key }), String(length)).rejects.toThrow(
          '"uploads/2019/03/loaf.jpg" in it is damaged.'
        );
      }
      // Whole, it is sized without being opened, and only past the limit.
      const whole = wpress([
        { name: 'package.json', bytes: '{}' },
        { name: 'uploads/2019/03/loaf.jpg', bytes: randomBytes(48) }
      ]);
      const [, m] = await members(whole);
      expect(await wpressMemberSize(source(whole), m, 10_000_000, { key })).toBe(16);
    });

    it.each([undefined, 'gzip'] as const)('refuses a member whose encrypted chunk is damaged or cut short (%s)', async (compression) => {
      const damaged = new WpressError('"database.sql" in it is damaged. Download or copy the backup again, then try again.');
      const files: WpressFile[] = [
        { name: 'package.json', bytes: '{}' },
        { name: 'database.sql', bytes: randomBytes(1_200_000) }
      ];
      const bytes = wpress(files, { compression, password: PASSWORD });
      for (const version of ['v2', 'v1'] as const) {
        const built = version === 'v2' ? bytes : wpress(files, { compression, password: PASSWORD, version });
        const [, db] = await members(built);
        const start = db.offset + WPRESS_HEADER;
        const second = compression ? start + 4 + built.readUInt32BE(start) : start + SEALED_CHUNK;
        // A byte of the second chunk's next-to-last block changed, which changes the same byte of its last once opened:
        // its padding no longer holds (or, compressed, what it pads), refused there after the first.
        const flipped = Buffer.from(built);
        const secondLength = compression ? built.readUInt32BE(second) + 4 : SEALED_CHUNK;
        flipped[second + secondLength - 21] ^= 0xff;
        const got: Buffer[] = [];
        await expect(
          (async () => {
            for await (const c of wpressMemberBytes(source(flipped), db, { compression, key })) got.push(c);
          })()
        ).rejects.toThrow(damaged);
        expect(got).toHaveLength(1);
        // A byte of its first block changed: it opens, to the wrong bytes, which the CRC-32 (where the header gives one) or the decompression refuses.
        const early = Buffer.from(built);
        early[second + (compression ? 4 : 0) + 20] ^= 0x01;
        if (version === 'v2' || compression)
          await expect(readWpressMember(source(early), db, { maxBytes: 2_000_000, compression, key })).rejects.toThrow(damaged);
        // Cut a byte short: not a whole encrypted chunk.
        const short = wpress([files[0], { name: 'database.sql', bytes: built.subarray(start, start + db.size - 1) }], { version: 'v1' });
        const [, cut] = await members(short);
        if (!compression) await expect(readWpressMember(source(short), cut, { maxBytes: 2_000_000, key })).rejects.toThrow(damaged);
      }
    });
  });
});
