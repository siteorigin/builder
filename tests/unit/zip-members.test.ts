/**
 * Reading members out of large and ZIP64 archives in place, for imports (#3693). Archives past 4 GiB are laid out
 * virtually (a few real bytes at chosen offsets, zeros between) and read through a stand-in source, so no test needs a
 * 4 GiB file.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { zipEntries } from '../../src/main/zip';
import { ZipError } from '../../src/main/unzip';
import {
  ArchivePasswordWrong,
  MAX_MEMBERS,
  openZipArchive,
  readZipArchive,
  type ZipArchive,
  type ZipSource
} from '../../src/main/zip-members';
import { aesZip } from './duplicator-fixture';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tempFile = (bytes: Buffer) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-zip-members-')));
  dirs.push(d);
  const f = join(d, 'backup.zip');
  writeFileSync(f, bytes);
  return f;
};

const GiB = 1024 ** 3;
const SENTINEL32 = 0xffffffff;

interface Spec {
  name: string | Buffer;
  data?: Buffer | string;
  deflate?: boolean;
  flags?: number;
  method?: number;
  /** The method the local header gives, when it should disagree with the directory. */
  localMethod?: number;
  /** The system the archive says made it: 3 Unix (the default), 0 MS-DOS. */
  host?: number;
  mode?: number;
  /** More central extra fields, after any ZIP64 one. */
  extra?: Buffer;
  /** Sizes and CRC left out of the local header and written after the data: with or without a signature, or 64-bit. */
  descriptor?: 'signed' | 'unsigned' | 'zip64';
  /** Write the sizes and the offset in the ZIP64 extra field, whatever their size. */
  zip64?: boolean;
  /** Write only the offset there (the sizes fit), so the extra field holds that alone. */
  zip64Offset?: boolean;
  /** Write just these in the ZIP64 extra field, each one's 32-bit field full: any of the sizes, offset and disk. */
  zip64Fields?: Array<'size' | 'csize' | 'offset' | 'disk'>;
  /** The disk the member starts on, as the ZIP64 extra field gives it. */
  disk?: number;
  /** An unrelated extra field before the ZIP64 one. */
  extraFirst?: Buffer;
  /** Where the local header goes, leaving zeros before it. */
  at?: number;
  /** Recorded values that differ from the data; `csize` also sets how much room the stored bytes take. */
  size?: number;
  csize?: number;
  crc?: number;
}

interface Layout {
  size: number;
  pieces: Array<{ at: number; bytes: Buffer }>;
}

const u64 = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const field = (id: number, body: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt16LE(id, 0);
  head.writeUInt16LE(body.length, 2);
  return Buffer.concat([head, body]);
};

/**
 * Lay an archive out member by member, so tests can make archives far larger than their bytes (members placed past
 * 4 GiB, sizes no data fills), and ones no well-behaved tool would.
 */
function layout(
  specs: Spec[],
  opts: { zip64End?: boolean; comment?: Buffer; classic?: { count?: number; size?: number; offset?: number }; disks?: number } = {}
): Layout {
  const pieces: Layout['pieces'] = [];
  const central: Buffer[] = [];
  let cursor = 0;
  for (const s of specs) {
    const data = Buffer.from(s.data ?? '');
    const body = s.deflate ? deflateRawSync(data) : data;
    const method = s.method ?? (s.deflate ? 8 : 0);
    const name = Buffer.isBuffer(s.name) ? s.name : Buffer.from(s.name, 'utf8');
    const flags = (s.flags ?? 0) | 0x800 | (s.descriptor ? 0x08 : 0);
    const crc = s.crc ?? crc32(data);
    const size = s.size ?? data.length;
    const csize = s.csize ?? body.length;
    const at = s.at ?? cursor;
    const wide = new Set(s.zip64Fields ?? (s.zip64 ? ['size', 'csize', 'offset'] : s.zip64Offset ? ['offset'] : []));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(s.zip64 ? 45 : 20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(s.localMethod ?? method, 8);
    if (!s.descriptor) local.writeUInt32LE(crc, 14);
    // A streamed ZIP64 member (descriptor and ZIP64) gives full sizes with zeros in its extra field, as writers do.
    if (s.zip64) {
      local.writeUInt32LE(SENTINEL32, 18);
      local.writeUInt32LE(SENTINEL32, 22);
    } else if (!s.descriptor) {
      local.writeUInt32LE(csize, 18);
      local.writeUInt32LE(size, 22);
    }
    const localExtra = s.zip64 ? field(1, s.descriptor ? Buffer.alloc(16) : Buffer.concat([u64(size), u64(csize)])) : Buffer.alloc(0);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(localExtra.length, 28);
    pieces.push({ at, bytes: Buffer.concat([local, name, localExtra, body]) });
    let end = at + 30 + name.length + localExtra.length + csize;
    if (s.descriptor) {
      const sizes = s.descriptor === 'zip64' ? Buffer.concat([u64(csize), u64(size)]) : Buffer.alloc(8);
      if (s.descriptor !== 'zip64') {
        sizes.writeUInt32LE(csize, 0);
        sizes.writeUInt32LE(size, 4);
      }
      const head = Buffer.alloc(s.descriptor === 'unsigned' ? 4 : 8);
      if (s.descriptor === 'unsigned') head.writeUInt32LE(crc, 0);
      else {
        head.writeUInt32LE(0x08074b50, 0);
        head.writeUInt32LE(crc, 4);
      }
      pieces.push({ at: end, bytes: Buffer.concat([head, sizes]) });
      end += head.length + sizes.length;
    }
    cursor = end;
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(((s.host ?? 3) << 8) | 45, 4);
    header.writeUInt16LE(wide.size ? 45 : 20, 6);
    header.writeUInt16LE(flags, 8);
    header.writeUInt16LE(method, 10);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(wide.has('csize') ? SENTINEL32 : csize, 20);
    header.writeUInt32LE(wide.has('size') ? SENTINEL32 : size, 24);
    header.writeUInt16LE(name.length, 28);
    if (wide.has('disk')) header.writeUInt16LE(0xffff, 34);
    // In the order the format gives: size, compressed size, offset, disk.
    const values: Array<Buffer | null> = [
      wide.has('size') ? u64(size) : null,
      wide.has('csize') ? u64(csize) : null,
      wide.has('offset') ? u64(at) : null
    ];
    if (wide.has('disk')) {
      const disk = Buffer.alloc(4);
      disk.writeUInt32LE(s.disk ?? 0);
      values.push(disk);
    }
    const zip64 = wide.size ? field(1, Buffer.concat(values.filter((v): v is Buffer => v !== null))) : Buffer.alloc(0);
    const extra = Buffer.concat([s.extraFirst ?? Buffer.alloc(0), zip64, s.extra ?? Buffer.alloc(0)]);
    header.writeUInt16LE(extra.length, 30);
    const isDir = name.toString('latin1').endsWith('/');
    header.writeUInt32LE(((s.mode ?? (isDir ? 0o40755 : 0o100644)) << 16) >>> 0, 38);
    header.writeUInt32LE(wide.has('offset') ? SENTINEL32 : at, 42);
    central.push(header, name, extra);
  }
  const cd = Buffer.concat(central);
  const cdAt = cursor;
  pieces.push({ at: cdAt, bytes: cd });
  let tailAt = cdAt + cd.length;
  const count = specs.length;
  if (opts.zip64End) {
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE(45, 12);
    record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(count), 24);
    record.writeBigUInt64LE(BigInt(count), 32);
    record.writeBigUInt64LE(BigInt(cd.length), 40);
    record.writeBigUInt64LE(BigInt(cdAt), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(tailAt), 8);
    locator.writeUInt32LE(opts.disks ?? 1, 16);
    pieces.push({ at: tailAt, bytes: Buffer.concat([record, locator]) });
    tailAt += 76;
  }
  const comment = opts.comment ?? Buffer.alloc(0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  const classicCount = opts.classic?.count ?? (opts.zip64End ? 0xffff : count);
  end.writeUInt16LE(classicCount, 8);
  end.writeUInt16LE(classicCount, 10);
  end.writeUInt32LE(opts.classic?.size ?? (opts.zip64End ? SENTINEL32 : cd.length), 12);
  end.writeUInt32LE(opts.classic?.offset ?? (opts.zip64End ? SENTINEL32 : cdAt), 16);
  end.writeUInt16LE(comment.length, 20);
  pieces.push({ at: tailAt, bytes: Buffer.concat([end, comment]) });
  return { size: tailAt + 22 + comment.length, pieces };
}

/** The archive as real bytes, for one small enough to hold. */
function bytesOf(l: Layout): Buffer {
  const out = Buffer.alloc(l.size);
  for (const p of l.pieces) p.bytes.copy(out, p.at);
  return out;
}

/** A source that reads `l` virtually (zeros where nothing was laid out), recording every read. */
function virtual(l: Layout, gate?: { from: number; to: number; entered: () => void; open: Promise<void> }) {
  const reads: Array<{ at: number; length: number }> = [];
  const state = { closed: false, closes: 0, reads };
  const source: ZipSource = {
    size: l.size,
    async read(buffer, position) {
      if (state.closed) throw new Error('read after close');
      reads.push({ at: position, length: buffer.length });
      // A file's reads finish on a later turn of the event loop, never in the same one.
      await new Promise((r) => setImmediate(r));
      if (gate && position >= gate.from && position < gate.to) {
        gate.entered();
        await gate.open;
      }
      const n = Math.max(0, Math.min(buffer.length, l.size - position));
      buffer.fill(0, 0, n);
      for (const p of l.pieces) {
        const from = Math.max(p.at, position);
        const to = Math.min(p.at + p.bytes.length, position + n);
        if (from < to) p.bytes.copy(buffer, from - position, from - p.at, to - p.at);
      }
      return n;
    },
    async close() {
      state.closed = true;
      state.closes++;
    }
  };
  return { source, state };
}

/** Where the central directory starts in `l`. */
const directoryAt = (l: Layout) => l.pieces.find((p) => p.bytes.length >= 4 && p.bytes.readUInt32LE(0) === 0x02014b50)!.at;

const open = (specs: Spec[], opts?: Parameters<typeof layout>[1]) => openZipArchive(tempFile(bytesOf(layout(specs, opts))));
const texts = async (archive: ZipArchive) => {
  const out: Record<string, string> = {};
  for (const m of archive.members) if (!archive.unreadable(m)) out[m.path] = await archive.readText(m, { maxBytes: 1024 ** 2 });
  return out;
};
const refusal = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(ZipError);
  return (err as Error).message;
};

const longText = 'The database dump, line after line. '.repeat(2000);

describe('reading members of a ZIP file in place', () => {
  it('lists stored and deflated members and reads each one back, folders included in the list', async () => {
    const archive = await open([
      { name: 'dup-installer/' },
      { name: 'dup-installer/dup-archive__abc.txt', data: '{"wp_tableprefix":"wp_"}' },
      { name: 'dup-installer/dup-database__abc.sql', data: longText, deflate: true }
    ]);
    try {
      expect(archive.members.map((m) => [m.path, m.directory, m.method])).toEqual([
        ['dup-installer', true, 0],
        ['dup-installer/dup-archive__abc.txt', false, 0],
        ['dup-installer/dup-database__abc.sql', false, 8]
      ]);
      expect(await texts(archive)).toEqual({
        'dup-installer/dup-archive__abc.txt': '{"wp_tableprefix":"wp_"}',
        'dup-installer/dup-database__abc.sql': longText
      });
      const dump = archive.get('dup-installer/dup-database__abc.sql')!;
      expect(dump.size).toBe(longText.length);
      expect(dump.compressedSize).toBeLessThan(dump.size);
      expect(archive.unreadable(archive.get('dup-installer')!)).toMatch(/is a folder/);
      expect(archive.get('nothing.txt')).toBeUndefined();
    } finally {
      await archive.close();
    }
  });

  it('reads empty members, stored and deflated', async () => {
    const archive = await open([{ name: 'empty.txt' }, { name: 'empty.sql', deflate: true }]);
    try {
      expect(await texts(archive)).toEqual({ 'empty.txt': '', 'empty.sql': '' });
    } finally {
      await archive.close();
    }
  });

  it('reads the ZIP files Builder itself writes', async () => {
    const archive = await openZipArchive(
      tempFile(
        await zipEntries([
          { name: 'a/b.txt', data: Buffer.from('bee') },
          { name: 'c.txt', data: Buffer.from(longText) }
        ])
      )
    );
    try {
      expect(await texts(archive)).toEqual({ 'a/b.txt': 'bee', 'c.txt': longText });
    } finally {
      await archive.close();
    }
  });

  it('reads members whose sizes and CRC follow their data in a descriptor, signed, unsigned or 64-bit', async () => {
    const archive = await open([
      { name: 'signed.sql', data: longText, deflate: true, descriptor: 'signed' },
      { name: 'unsigned.txt', data: 'plain', descriptor: 'unsigned' },
      { name: 'wide.sql', data: longText, deflate: true, descriptor: 'zip64', zip64: true }
    ]);
    try {
      expect(await texts(archive)).toEqual({ 'signed.sql': longText, 'unsigned.txt': 'plain', 'wide.sql': longText });
    } finally {
      await archive.close();
    }
  });

  it('refuses a member longer than it may be up front, and a stream can be called off', async () => {
    const archive = await open([{ name: 'big.sql', data: longText, deflate: true }]);
    try {
      const dump = archive.members[0];
      expect(await refusal(archive.readBuffer(dump, { maxBytes: 10 }))).toMatch(/too large/);
      const controller = new AbortController();
      const stream = archive.open(dump, { signal: controller.signal });
      controller.abort();
      await expect(stream.toArray()).rejects.toThrow(/abort/i);
      // The archive is still open for other reads.
      expect(await archive.readText(dump, { maxBytes: 1024 ** 2 })).toBe(longText);
    } finally {
      await archive.close();
    }
  });
});

describe('ZIP64', () => {
  it('finds the directory through the ZIP64 end record and reads sizes and offsets from the ZIP64 extra field', async () => {
    const archive = await open(
      [
        { name: 'a.txt', data: 'alpha', zip64: true },
        { name: 'b.sql', data: longText, deflate: true, zip64: true },
        { name: 'c.txt', data: 'gamma', zip64Offset: true }
      ],
      { zip64End: true }
    );
    try {
      expect(await texts(archive)).toEqual({ 'a.txt': 'alpha', 'b.sql': longText, 'c.txt': 'gamma' });
    } finally {
      await archive.close();
    }
  });

  it('reads each 64-bit value from the ZIP64 extra field only when its 32-bit field is full, past other extra fields', async () => {
    const unrelated = field(0x5455, Buffer.from([1, 0, 0, 0, 0]));
    const archive = await open([
      { name: 'size-only.txt', data: 'one', zip64Fields: ['size'], extraFirst: unrelated },
      { name: 'csize-only.sql', data: longText, deflate: true, zip64Fields: ['csize'] },
      { name: 'size-and-disk.txt', data: 'three', zip64Fields: ['size', 'disk'], extraFirst: unrelated }
    ]);
    try {
      expect(archive.members.map((m) => [m.path, m.size, m.compressedSize])).toEqual([
        ['size-only.txt', 3, 3],
        ['csize-only.sql', longText.length, deflateRawSync(longText).length],
        ['size-and-disk.txt', 5, 5]
      ]);
      expect(await texts(archive)).toEqual({ 'size-only.txt': 'one', 'csize-only.sql': longText, 'size-and-disk.txt': 'three' });
    } finally {
      await archive.close();
    }
    // A size past what can be counted exactly, and an extra field longer than the space it is in.
    const huge = bytesOf(layout([{ name: 'a.sql', data: 'x', deflate: true, zip64Fields: ['size'] }]));
    const zip64At = huge.indexOf(Buffer.from([0x01, 0x00, 0x08, 0x00]), huge.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])));
    huge.writeBigUInt64LE(2n ** 53n + 1n, zip64At + 4);
    expect(await refusal(openZipArchive(tempFile(huge)))).toMatch(/damaged/);
    const overlong = bytesOf(layout([{ name: 'a.txt', data: 'x', zip64Fields: ['size'] }]));
    overlong.writeUInt16LE(
      9,
      overlong.indexOf(Buffer.from([0x01, 0x00, 0x08, 0x00]), overlong.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))) + 2
    );
    expect(await refusal(openZipArchive(tempFile(overlong)))).toMatch(/damaged/);
    // A full disk field the extra field leaves out is damage, even when the values before it are there.
    const missing = bytesOf(layout([{ name: 'a.txt', data: 'alpha', zip64Fields: ['size'] }]));
    missing.writeUInt16LE(0xffff, missing.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 34);
    expect(await refusal(openZipArchive(tempFile(missing)))).toMatch(/damaged/);
  });

  it('takes the ZIP64 end record even when the classic one holds the values in full, or truncated', async () => {
    const specs: Spec[] = [{ name: 'a.txt', data: 'alpha' }];
    const plain = layout(specs);
    const cd = plain.pieces[plain.pieces.length - 2];
    for (const classic of [{ count: 1, size: cd.bytes.length, offset: cd.at }, { count: 1 }, { count: 1, size: SENTINEL32 }]) {
      const archive = await open(specs, { zip64End: true, classic });
      expect(await texts(archive)).toEqual({ 'a.txt': 'alpha' });
      await archive.close();
    }
  });

  it('reads a member that starts past 4 GiB, after a directory that starts there too', async () => {
    const at = 7 * GiB + 123;
    const specs: Spec[] = [
      { name: 'early.txt', data: 'first' },
      { name: 'wp-content/uploads/2024/05/late.jpg', data: 'JPEG bytes', at, zip64Offset: true }
    ];
    // The classic record may hold the directory's offset cut to its low 32 bits, but not some other value.
    const cdAt = directoryAt(layout(specs, { zip64End: true }));
    expect(cdAt).toBeGreaterThan(2 ** 32);
    expect(
      await refusal(readZipArchive(virtual(layout(specs, { zip64End: true, classic: { offset: (cdAt + 1) % 2 ** 32 } })).source))
    ).toMatch(/damaged/);
    const l = layout(specs, { zip64End: true, classic: { offset: cdAt % 2 ** 32 } });
    const { source, state } = virtual(l);
    const archive = await readZipArchive(source);
    try {
      const late = archive.get('wp-content/uploads/2024/05/late.jpg')!;
      expect(late.offset).toBe(at);
      expect(l.size).toBeGreaterThan(7 * GiB);
      // Its low 32 bits have the top bit set, so they are no small signed number either.
      expect(cdAt % 2 ** 32).toBeGreaterThanOrEqual(2 ** 31);
      expect(await archive.readText(late, { maxBytes: 100 })).toBe('JPEG bytes');
      expect(await archive.readText(archive.get('early.txt')!, { maxBytes: 100 })).toBe('first');
    } finally {
      await archive.close();
    }
    expect(state.closed).toBe(true);
  });

  it('lists a member larger than 4 GiB and streams it a piece at a time, never reading far ahead of the consumer', async () => {
    const size = 6 * GiB + 7;
    const head = Buffer.from('-- MySQL dump\n');
    const l = layout(
      [
        { name: 'database.sql', data: head, size, csize: size, crc: 0x12345678, zip64: true },
        { name: 'after.txt', data: 'after', zip64Offset: true }
      ],
      { zip64End: true }
    );
    const { source, state } = virtual(l);
    const archive = await readZipArchive(source);
    try {
      const dump = archive.get('database.sql')!;
      expect(dump.size).toBe(size);
      expect(dump.compressedSize).toBe(size);
      const indexed = state.reads.length;
      expect(await refusal(archive.readBuffer(dump, { maxBytes: GiB }))).toMatch(/too large/);
      expect(state.reads.length).toBe(indexed);
      expect(await archive.readText(archive.get('after.txt')!, { maxBytes: 100 })).toBe('after');
      const before = state.reads.length;
      const stream = archive.open(dump);
      const first: Buffer = await new Promise((resolve, reject) => {
        stream.once('data', (chunk: Buffer) => {
          stream.pause();
          resolve(chunk);
        });
        stream.once('error', reject);
      });
      expect(first.subarray(0, head.length)).toEqual(head);
      await new Promise((r) => setTimeout(r, 50));
      // A paused consumer holds reading to a few pieces, however large the member.
      const read = state.reads.slice(before).reduce((n, r) => n + r.length, 0);
      expect(read).toBeLessThan(4 * 1024 ** 2);
      expect(Math.max(...state.reads.map((r) => r.length))).toBeLessThanOrEqual(1024 ** 2);
      stream.destroy();
    } finally {
      await archive.close();
    }
  });

  it('indexes an archive by reading only its directory and end records, the same whatever the size of its members', async () => {
    // A full-length comment puts the whole first read of the tail inside the end records.
    const comment = Buffer.alloc(0xffff, 0x20);
    const readsFor = async (size: number) => {
      const l = layout(
        [
          { name: 'a.sql', data: 'x', size, csize: size, zip64: true },
          { name: 'b.txt', data: 'b', zip64Offset: true }
        ],
        { zip64End: true, comment }
      );
      const { source, state } = virtual(l);
      const archive = await readZipArchive(source);
      await archive.close();
      for (const r of state.reads) expect(r.at).toBeGreaterThanOrEqual(directoryAt(l));
      return state.reads.map((r) => r.length);
    };
    const small = await readsFor(GiB);
    expect(await readsFor(9 * GiB)).toEqual(small);
    expect(small.reduce((a, b) => a + b, 0)).toBeLessThan(70 * 1024);
  });

  it('lists more than 65,535 members', async () => {
    const count = 65_600;
    const specs: Spec[] = Array.from({ length: count }, (_, i) => ({ name: `wp-includes/f${i}.php`, data: i === 65_599 ? 'last' : '' }));
    const archive = await open(specs, { zip64End: true });
    try {
      expect(archive.members).toHaveLength(count);
      // Some writers leave the classic count cut to its low 16 bits rather than full.
      const truncated = await open(specs, { zip64End: true, classic: { count: count % 0x10000 } });
      expect(truncated.members).toHaveLength(count);
      await truncated.close();
      expect(count).toBeLessThan(MAX_MEMBERS);
      expect(await archive.readText(archive.get('wp-includes/f65599.php')!, { maxBytes: 10 })).toBe('last');
    } finally {
      await archive.close();
    }
    // Its directory of several MB is read a window at a time, never whole.
    const l = layout(specs, { zip64End: true });
    const { source, state } = virtual(l);
    expect((await readZipArchive(source)).members).toHaveLength(count);
    expect(l.size - directoryAt(l)).toBeGreaterThan(4 * 1024 ** 2);
    expect(Math.max(...state.reads.map((r) => r.length))).toBeLessThanOrEqual(1024 ** 2);
    const windows = state.reads.filter((r) => r.at >= directoryAt(l) && r.at < l.size - (20 + 22 + 0xffff));
    expect(windows.length).toBeGreaterThan(4);
    // Each window starts past the last, so the directory is read once, in order (a window starts at the header the last
    // one cut through).
    for (let i = 1; i < windows.length; i++) expect(windows[i].at).toBeGreaterThan(windows[i - 1].at);
    expect(windows.reduce((n, r) => n + r.length, 0)).toBeLessThan((l.size - directoryAt(l)) * 1.01);
  });

  it('reads a classic archive of exactly 65,535 members, whose count looks full', async () => {
    const specs: Spec[] = Array.from({ length: 0xffff }, (_, i) => ({ name: `f${i}` }));
    const archive = await open(specs);
    try {
      expect(archive.members).toHaveLength(0xffff);
    } finally {
      await archive.close();
    }
  });

  it('takes the archive’s own end record over ones in its comment that would fit, or that point at nonsense', async () => {
    const real = layout([{ name: 'real.txt', data: 'real' }]);
    const realEnd = real.size - 22;
    // An end record for an empty archive, whose (empty) directory ends right where it starts.
    const empty = Buffer.alloc(22);
    empty.writeUInt32LE(0x06054b50, 0);
    empty.writeUInt32LE(realEnd + 22, 16);
    // A ZIP64 record, locator and end record, where the record fits its locator but counts past what can be counted.
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeBigUInt64LE(2n ** 60n, 24);
    record.writeBigUInt64LE(2n ** 60n, 32);
    const recordAt = realEnd + 22 + 22;
    // Its (empty) directory ends right where it starts, so only the count gives it away.
    record.writeBigUInt64LE(BigInt(recordAt), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(recordAt), 8);
    locator.writeUInt32LE(1, 16);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0xffff, 8);
    end.writeUInt16LE(0xffff, 10);
    end.writeUInt32LE(SENTINEL32, 12);
    end.writeUInt32LE(SENTINEL32, 16);
    // In the second, the empty archive's own comment runs over the ZIP64 decoy to the end, so both fit as end records.
    const emptyBefore = Buffer.from(empty);
    emptyBefore.writeUInt16LE(56 + 20 + 22, 20);
    for (const comment of [empty, Buffer.concat([emptyBefore, record, locator, end])]) {
      const archive = await open([{ name: 'real.txt', data: 'real' }], { comment });
      try {
        expect(archive.members.map((m) => m.path)).toEqual(['real.txt']);
        expect(await archive.readText(archive.members[0], { maxBytes: 10 })).toBe('real');
      } finally {
        await archive.close();
      }
    }
    // A member whose data ends with what looks like an end record of an empty archive, its "comment" running over the
    // real directory and end record to the end of the file.
    const decoyAt = 30 + 'data.bin'.length + 10;
    const sized = layout([{ name: 'data.bin', data: Buffer.alloc(32) }]);
    const decoy = Buffer.alloc(32);
    decoy.write('\0'.repeat(10), 0, 'latin1');
    decoy.writeUInt32LE(0x06054b50, 10);
    decoy.writeUInt32LE(decoyAt, 10 + 16);
    decoy.writeUInt16LE(sized.size - (decoyAt + 22), 10 + 20);
    const archive = await open([{ name: 'data.bin', data: decoy }]);
    try {
      expect(archive.members.map((m) => m.path)).toEqual(['data.bin']);
      expect(await archive.readBuffer(archive.members[0], { maxBytes: 100 })).toEqual(decoy);
    } finally {
      await archive.close();
    }
  });

  it('reads an empty archive whose comment holds an end record listing nothing from a directory that is not there', async () => {
    const real = layout([]);
    const decoy = Buffer.alloc(22);
    decoy.writeUInt32LE(0x06054b50, 0);
    decoy.writeUInt32LE(10, 12);
    // It sits right after the real end record, where its 10-byte directory would have to end.
    decoy.writeUInt32LE(real.size - 10, 16);
    const archive = await open([], { comment: decoy });
    try {
      expect(archive.members).toEqual([]);
    } finally {
      await archive.close();
    }
  });

  it('passes over an end record and ZIP64 locator quoted in the comment', async () => {
    const quoted = layout([{ name: 'fake.txt', data: 'fake' }], { zip64End: true });
    const fakeTail = bytesOf(quoted).subarray(-98);
    const archive = await open([{ name: 'real.txt', data: 'real' }], { comment: fakeTail });
    try {
      expect(archive.members.map((m) => m.path)).toEqual(['real.txt']);
    } finally {
      await archive.close();
    }
  });
});

describe('damage and refusals', () => {
  it('refuses a damaged central directory, closing the file', async () => {
    const good = bytesOf(
      layout([
        { name: 'a.txt', data: 'alpha' },
        { name: 'b.txt', data: 'beta' }
      ])
    );
    const cdAt = good.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const variants: Buffer[] = [];
    // A header whose signature is wrong.
    variants.push(Buffer.from(good));
    variants[0].writeUInt32LE(0xdeadbeef, cdAt);
    // A name that runs past the directory's end.
    variants.push(Buffer.from(good));
    variants[1].writeUInt16LE(0x7fff, cdAt + 28);
    // An end record that counts more members than the directory holds, or fewer.
    for (const count of [3, 1]) {
      const v = Buffer.from(good);
      v.writeUInt16LE(count, v.length - 22 + 8);
      v.writeUInt16LE(count, v.length - 22 + 10);
      variants.push(v);
    }
    // Cut short.
    variants.push(good.subarray(0, good.length - 30));
    variants.push(Buffer.from('not a zip file at all, just some words'));
    for (const v of variants) {
      const { source, state } = virtual({ size: v.length, pieces: [{ at: 0, bytes: v }] });
      expect(await refusal(readZipArchive(source))).toMatch(/damaged or incomplete/);
      expect(state.closed).toBe(true);
    }
    // A full field with no ZIP64 extra field to hold its value, or one too short.
    const missing = bytesOf(layout([{ name: 'a.txt', data: 'alpha' }]));
    missing.writeUInt32LE(SENTINEL32, missing.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 42);
    expect(await refusal(openZipArchive(tempFile(missing)))).toMatch(/damaged/);
    // The extra field holds the size, rightly, but not the offset whose field is full as well.
    const short = bytesOf(layout([{ name: 'a.txt', data: 'alpha', zip64Fields: ['size'] }]));
    short.writeUInt32LE(SENTINEL32, short.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 42);
    expect(await refusal(openZipArchive(tempFile(short)))).toMatch(/damaged/);
  });

  // Either member may be one passed over for its name (#4105) too: its bytes still count.
  it.each([
    ['a.txt', 'b.txt'],
    ['a.txt', 'b.'],
    ['a.', 'b.txt']
  ])('refuses members that share or overlap their bytes (named %j and %j)', async (a, b) => {
    const l = layout([
      { name: a, data: 'alpha' },
      { name: b, data: 'beta' }
    ]);
    const v = bytesOf(l);
    const second = v.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    v.writeUInt32LE(0, second + 42);
    expect(await refusal(openZipArchive(tempFile(v)))).toMatch(/damaged/);
    // A first member whose recorded bytes run on into the second's header, at a different offset.
    const crossing = bytesOf(
      layout([
        { name: a, data: 'alpha' },
        { name: b, data: 'beta' }
      ])
    );
    const first = crossing.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    crossing.writeUInt32LE(9, first + 20);
    crossing.writeUInt32LE(9, first + 24);
    expect(await refusal(openZipArchive(tempFile(crossing)))).toMatch(/damaged/);
  });

  it.each(['b.txt', 'b.'])(
    'names a member whose local header pushes its bytes into the next member as damaged, and reads the next (named %j)',
    async (b) => {
      const v = bytesOf(
        layout([
          { name: 'a.txt', data: 'alpha' },
          { name: b, data: 'beta' }
        ])
      );
      // One byte of extra field: what a.txt then holds runs one byte into the next member's header, and its CRC-32 is
      // made to match, so only where the next member starts tells it is damaged.
      v.writeUInt16LE(1, 28);
      const crc = crc32(v.subarray(36, 41)) >>> 0;
      v.writeUInt32LE(crc, 14);
      v.writeUInt32LE(crc, v.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 16);
      const archive = await openZipArchive(tempFile(v));
      try {
        expect(await refusal(archive.readBuffer(archive.members[0], { maxBytes: 100 }))).toMatch(/"a\.txt" in that ZIP file is damaged/);
        if (b === 'b.txt') expect(await archive.readText(archive.members[1], { maxBytes: 100 })).toBe('beta');
        else expect(archive.members.map((m) => m.path)).toEqual(['a.txt']);
      } finally {
        await archive.close();
      }
    }
  );

  it('names a deflated member cut short as damaged, even when what it gave matches its size and CRC', async () => {
    for (const data of [Buffer.alloc(1024, 97), Buffer.alloc(0)]) {
      const whole = deflateRawSync(data);
      const archive = await open([
        { name: 'cut.sql', data, deflate: true, csize: whole.length - 1 },
        { name: 'next.txt', data: 'next' }
      ]);
      try {
        expect(await refusal(archive.readBuffer(archive.members[0], { maxBytes: 4096 }))).toMatch(/"cut\.sql" in that ZIP file is damaged/);
        expect(await archive.readText(archive.members[1], { maxBytes: 10 })).toBe('next');
      } finally {
        await archive.close();
      }
    }
  });

  it('names a deflated member with bytes left over after its compressed data as damaged', async () => {
    const data = Buffer.from(longText);
    const body = Buffer.concat([deflateRawSync(data), Buffer.from('left over')]);
    const l = layout([{ name: 'extra.sql', data, deflate: true, csize: body.length }]);
    const member = l.pieces[0];
    const withRest: Layout = {
      size: l.size,
      pieces: [
        { at: member.at, bytes: Buffer.concat([member.bytes.subarray(0, member.bytes.length - deflateRawSync(data).length), body]) },
        ...l.pieces.slice(1)
      ]
    };
    const archive = await readZipArchive(virtual(withRest).source);
    try {
      expect(await refusal(archive.readBuffer(archive.members[0], { maxBytes: 1024 ** 2 }))).toMatch(
        /"extra\.sql" in that ZIP file is damaged/
      );
    } finally {
      await archive.close();
    }
  });

  it('names a member whose bytes do not match its size or CRC as damaged when it is read, and reads the rest', async () => {
    const archive = await open([
      { name: 'bad-crc.txt', data: 'hello', crc: 1 },
      { name: 'bad-size.sql', data: longText, deflate: true, size: 10 },
      { name: 'bad-method.txt', data: 'x', localMethod: 8 },
      { name: 'good.txt', data: 'fine' }
    ]);
    try {
      for (const path of ['bad-crc.txt', 'bad-size.sql', 'bad-method.txt']) {
        expect(await refusal(archive.readBuffer(archive.get(path)!, { maxBytes: 1024 ** 2 }))).toMatch(
          new RegExp(`"${path.replace('.', '\\.')}" in that ZIP file is damaged`)
        );
      }
      expect(await archive.readText(archive.get('good.txt')!, { maxBytes: 10 })).toBe('fine');
    } finally {
      await archive.close();
    }
  });

  it('lists encrypted members as encrypted beside readable ones, and refuses only reading them', async () => {
    const aes = field(0x9901, Buffer.from([2, 0, 0x41, 0x45, 3, 8, 0]));
    const archive = await open([
      { name: 'dup-installer/dup-database__x.sql', data: Buffer.alloc(40, 1), flags: 0x01, csize: 52 },
      { name: 'wp-content/uploads/a.jpg', data: Buffer.alloc(40, 2), method: 99, flags: 0x01, extra: aes },
      { name: 'strong.bin', data: 'x', flags: 0x41 },
      {
        name: 'small-key.txt',
        data: Buffer.alloc(20, 3),
        method: 99,
        flags: 0x01,
        extra: field(0x9901, Buffer.from([1, 0, 0x41, 0x45, 1, 0, 0]))
      },
      {
        name: 'mid-key.txt',
        data: Buffer.alloc(20, 4),
        method: 99,
        flags: 0x01,
        extra: field(0x9901, Buffer.from([2, 0, 0x41, 0x45, 2, 8, 0]))
      },
      { name: 'readme.txt', data: 'not secret' }
    ]);
    try {
      expect(archive.members.map((m) => [m.path, m.encrypted, m.aesBits, m.method])).toEqual([
        ['dup-installer/dup-database__x.sql', 'zipcrypto', null, 0],
        ['wp-content/uploads/a.jpg', 'aes', 256, 8],
        ['strong.bin', 'strong', null, 0],
        ['small-key.txt', 'aes', 128, 0],
        ['mid-key.txt', 'aes', 192, 8],
        ['readme.txt', null, null, 0]
      ]);
      for (const m of archive.members.slice(0, 5)) {
        expect(archive.unreadable(m)).toMatch(/is encrypted/);
        expect(() => archive.open(m)).toThrow(/is encrypted/);
      }
      expect(await archive.readText(archive.get('readme.txt')!, { maxBytes: 100 })).toBe('not secret');
    } finally {
      await archive.close();
    }
  });

  it('lists members compressed in ways it cannot read, and refuses reading them', async () => {
    const archive = await open([
      { name: 'a.bz2', data: 'BZh', method: 12 },
      { name: 'b.txt', data: 'b' }
    ]);
    try {
      expect(() => archive.open(archive.members[0])).toThrow(/compression SiteOrigin Builder cannot read/);
      expect(await archive.readText(archive.members[1], { maxBytes: 10 })).toBe('b');
    } finally {
      await archive.close();
    }
  });

  it('refuses names that would leave the archive’s folder, or collide once normalised, as the project reader does', async () => {
    for (const name of ['../wp-config.php', '/etc/passwd', 'C:/Windows/x', 'a/../../b']) {
      expect(await refusal(open([{ name, data: 'x' }]))).toMatch(/outside its folder/);
    }
    // The cost of matching the project reader: two files a case-insensitive disk could not tell apart refuse the backup.
    expect(
      await refusal(
        open([
          { name: 'wp-content/plugins/x/Logo.png', data: 'a' },
          { name: 'wp-content/plugins/x/logo.png', data: 'b' }
        ])
      )
    ).toMatch(/two files named/);
    expect(
      await refusal(
        open([
          { name: 'caf\u00e9.txt', data: 'a' },
          { name: 'cafe\u0301.txt', data: 'b' }
        ])
      )
    ).toMatch(/two files named/);
    expect(
      await refusal(
        open([
          { name: 'a', data: 'file' },
          { name: 'a/b.txt', data: 'x' }
        ])
      )
    ).toMatch(/both as a file and as a folder/);
  });

  it('passes over a member whose name can’t be used safely on this computer, and reads the rest (#4105)', async () => {
    // As a WordPress installed with `wp core download` keeps one of its files, its name cut to end in a dot.
    const dotted = 'wp-includes/php-ai-client/src/Providers/Http/Contracts/WithRequestAuthenticationInterface.';
    const archive = await open([
      { name: 'index.php', data: 'silence' },
      { name: dotted, data: '<?php' },
      { name: 'wp-admin/includes/aux.php', data: 'x' },
      { name: 'wp-content/plugins/a:b.php', data: 'x' },
      { name: 'wp-content/plugins/tab\tname.php', data: 'x' },
      { name: 'odd. /', data: '' },
      { name: 'odd. /inside.php', data: 'x' },
      { name: 'wp-content/uploads/2026/03/loaf.jpg', data: 'loaf' }
    ]);
    try {
      expect(archive.members.map((m) => m.path)).toEqual(['index.php', 'wp-content/uploads/2026/03/loaf.jpg']);
      expect(archive.get(dotted)).toBeUndefined();
      expect(archive.get('wp-includes/php-ai-client/src/Providers/Http/Contracts/WithRequestAuthenticationInterface')).toBeUndefined();
      expect(await texts(archive)).toEqual({ 'index.php': 'silence', 'wp-content/uploads/2026/03/loaf.jpg': 'loaf' });
    } finally {
      await archive.close();
    }
    // Passed over, its directory entry is still held to what one says: a stored member whose two sizes differ is damage.
    const unequal = bytesOf(
      layout([
        { name: 'a.', data: 'alpha' },
        { name: 'b.txt', data: 'beta' }
      ])
    );
    unequal.writeUInt32LE(4, unequal.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 20);
    expect(await refusal(openZipArchive(tempFile(unequal)))).toMatch(/damaged/);
    // Passed over, it is not one of two files a disk can't tell apart.
    const beside = await open([
      { name: 'Aux.php', data: 'a' },
      { name: 'aux.php', data: 'b' },
      { name: 'x.txt', data: 'x' }
    ]);
    try {
      expect(beside.members.map((m) => m.path)).toEqual(['x.txt']);
    } finally {
      await beside.close();
    }
  });

  it('still refuses a name that would leave its folder, whatever else is wrong with it', async () => {
    for (const name of ['../wp-config.php.', '../aux.php', '/etc/passwd.', 'C:/x:y', 'a/../../b\u0001', `../${'x'.repeat(5000)}`]) {
      expect(await refusal(open([{ name, data: 'x' }])), name).toMatch(/outside its folder/);
    }
  });

  it('lists links but never reads them', async () => {
    const archive = await open([{ name: 'wp-content/link', data: '/etc/passwd', mode: 0o120777 }]);
    try {
      expect(archive.members[0].special).toBe(true);
      expect(() => archive.open(archive.members[0])).toThrow(/is a link/);
    } finally {
      await archive.close();
    }
  });

  it('refuses an archive split into parts', async () => {
    const v = bytesOf(layout([{ name: 'a.txt', data: 'a' }]));
    v.writeUInt16LE(1, v.length - 22 + 4);
    expect(await refusal(openZipArchive(tempFile(v)))).toMatch(/split into several parts/);
    // A ZIP64 locator counting several disks, and a member starting on another disk.
    expect(await refusal(open([{ name: 'a.txt', data: 'a' }], { zip64End: true, disks: 2 }))).toMatch(/split into several parts/);
    expect(await refusal(open([{ name: 'a.txt', data: 'a', zip64Fields: ['disk'], disk: 1 }]))).toMatch(/split into several parts/);
    expect(await refusal(open([{ name: 'a.txt', data: 'a', zip64Fields: ['disk'], disk: 0x10000 }]))).toMatch(/split into several parts/);
    const onDisk = bytesOf(layout([{ name: 'a.txt', data: 'a' }], { zip64End: true }));
    onDisk.writeUInt32LE(1, onDisk.length - 22 - 20 + 4);
    expect(await refusal(openZipArchive(tempFile(onDisk)))).toMatch(/split into several parts/);
  });

  it('waits for a read in flight before closing the file, stops its stream, then refuses new reads', async () => {
    const size = 2 * GiB;
    const l = layout([{ name: 'database.sql', data: 'x', size, csize: size, zip64: true }], { zip64End: true });
    let entered!: () => void;
    const inFlight = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = { from: 64 * 1024, to: GiB, entered: () => entered(), open: new Promise<void>((r) => (release = r)) };
    const { source, state } = virtual(l, gate);
    const archive = await readZipArchive(source);
    const stream = archive.open(archive.members[0]);
    const failed = stream.toArray().then(
      () => null,
      (e: Error) => e
    );
    await inFlight;
    const closing = archive.close();
    expect((await failed)?.message).toMatch(/closed/);
    await new Promise((r) => setTimeout(r, 20));
    // The read in flight still holds the file.
    expect(state.closed).toBe(false);
    const reads = state.reads.length;
    release();
    await closing;
    expect(state.closes).toBe(1);
    expect(state.reads.length).toBe(reads);
    expect(() => archive.open(archive.members[0])).toThrow(/closed/);
    await archive.close();
    expect(state.closes).toBe(1);
  });

  it('waits for the read of a stream already called off before closing the file', async () => {
    const size = 2 * GiB;
    const l = layout([{ name: 'database.sql', data: 'x', size, csize: size, zip64: true }], { zip64End: true });
    let entered!: () => void;
    const inFlight = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const { source, state } = virtual(l, {
      from: 64 * 1024,
      to: GiB,
      entered: () => entered(),
      open: new Promise<void>((r) => (release = r))
    });
    const archive = await readZipArchive(source);
    const stream = archive.open(archive.members[0]);
    stream.on('data', () => {});
    await inFlight;
    stream.destroy();
    await new Promise((r) => stream.once('close', r));
    const closing = archive.close();
    await new Promise((r) => setTimeout(r, 20));
    expect(state.closed).toBe(false);
    release();
    await closing;
    expect(state.closes).toBe(1);
  });

  it('reads nothing for a stream nobody has read, and closes it with the archive without an unheard error', async () => {
    for (const deflate of [false, true]) {
      const { source, state } = virtual(layout([{ name: 'a.sql', data: longText, deflate }]));
      const archive = await readZipArchive(source);
      const indexed = state.reads.length;
      const stream = archive.open(archive.members[0]);
      await new Promise((r) => setTimeout(r, 20));
      expect(state.reads.length).toBe(indexed);
      await archive.close();
      expect(stream.destroyed).toBe(true);
      expect(state.closes).toBe(1);
    }
    // Nor does one that fails, or is called off, before anyone listens.
    const archive = await open([{ name: 'bad.txt', data: 'hello', crc: 1 }]);
    const controller = new AbortController();
    const unheard = archive.open(archive.members[0], { signal: controller.signal });
    controller.abort();
    await new Promise((r) => unheard.once('close', r));
    await archive.close();
  });

  it('stops reading at once when a stream is called off while decompressing gives nothing yet', async () => {
    // Deflate data that is nothing but empty stored blocks: megabytes in, nothing out.
    const empty = Buffer.from([0x00, 0x00, 0x00, 0xff, 0xff]);
    const blocks = Buffer.concat([Buffer.alloc(8 * 1024 ** 2 - ((8 * 1024 ** 2) % 5), 0).fill(empty), Buffer.from([0x03, 0x00])]);
    const l = layout([{ name: 'slow.sql', data: '', method: 8, csize: blocks.length, crc: 0 }]);
    const member = l.pieces[0];
    const withBlocks: Layout = { size: l.size, pieces: [member, { at: member.bytes.length, bytes: blocks }, ...l.pieces.slice(1)] };
    const { source, state } = virtual(withBlocks);
    const archive = await readZipArchive(source);
    try {
      const controller = new AbortController();
      const stream = archive.open(archive.members[0], { signal: controller.signal });
      const failed = stream.toArray().then(
        () => null,
        (e: Error) => e
      );
      while (state.reads.length < 6) await new Promise((r) => setImmediate(r));
      controller.abort();
      expect((await failed)?.name).toBe('AbortError');
      const reads = state.reads.length;
      await new Promise((r) => setTimeout(r, 50));
      expect(state.reads.length - reads).toBeLessThanOrEqual(1);
      expect(state.reads.reduce((n, r) => n + r.length, 0)).toBeLessThan(4 * 1024 ** 2);
    } finally {
      await archive.close();
    }
  });
});

describe('members encrypted with WinZip AES, opened with the archive’s password (#3711)', () => {
  const PASSWORD = 'Rye-sentinel-pässword✓';
  const TEXT = Buffer.from('Fresh bread every morning. '.repeat(400));
  const NOISE = randomBytes(5000);
  const FILES = [
    { name: 'dup-installer/archive.txt', data: TEXT },
    { name: 'wp-content/uploads/noise.bin', data: NOISE },
    { name: 'wp-content/uploads/empty.txt', data: Buffer.alloc(0) },
    { name: 'readme.txt', data: Buffer.from('not secret') }
  ];

  /** A source over `bytes` that hands back at most `most` bytes a read, and keeps where each read started and ended. */
  function source(bytes: Buffer, most = Infinity) {
    const src: ZipSource & { reads: Array<[number, number]>; closed: boolean } = {
      size: bytes.length,
      reads: [],
      closed: false,
      async read(buffer, position) {
        const n = bytes.copy(buffer, 0, position, Math.min(bytes.length, position + Math.min(buffer.length, most)));
        src.reads.push([position, position + n]);
        return n;
      },
      async close() {
        src.closed = true;
      }
    };
    return src;
  }
  const read = (archive: ZipArchive, path: string) => archive.readBuffer(archive.get(path)!, { maxBytes: 1024 ** 2 });

  it('reads each member, deflated or stored, in AE-1 and AE-2 and every key strength, a few bytes a read', async () => {
    for (const aes of [{}, { version: 1 as const }, { bits: 128 as const }, { bits: 192 as const, version: 1 as const }]) {
      const zip = aesZip(FILES, PASSWORD, { ...aes, plain: (p) => p === 'readme.txt' });
      // Reads that stop inside a block of the cipher, and inside its salt, verifier and code.
      const archive = await readZipArchive(source(zip, 7), { password: PASSWORD });
      try {
        expect(archive.sealed).toBe(true);
        expect(archive.get('dup-installer/archive.txt')).toMatchObject({
          encrypted: 'aes',
          aesBits: aes.bits ?? 256,
          method: 8,
          size: TEXT.length
        });
        expect(archive.get('wp-content/uploads/noise.bin')).toMatchObject({ encrypted: 'aes', method: 0 });
        for (const f of FILES) {
          expect(archive.unreadable(archive.get(f.name)!), f.name).toBeNull();
          expect(await read(archive, f.name), `${f.name} ${JSON.stringify(aes)}`).toEqual(f.data);
        }
        expect(await archive.unlocks!(archive.get('dup-installer/archive.txt')!)).toBe(true);
      } finally {
        await archive.close();
      }
    }
  });

  it('leaves them unreadable without the password, as it did', async () => {
    const archive = await readZipArchive(source(aesZip(FILES, PASSWORD)));
    try {
      expect(archive.sealed).toBe(false);
      expect(archive.unlocks).toBeUndefined();
      expect(archive.unreadable(archive.get('readme.txt')!)).toMatch(/is encrypted/);
      expect(() => archive.open(archive.get('readme.txt')!)).toThrow(/is encrypted/);
    } finally {
      await archive.close();
    }
  });

  it('refuses another password by the member’s verifier, reading nothing of what it protects', async () => {
    // A salt of its own, so the wrong password's verifier is known not to match by chance.
    const zip = aesZip(FILES, PASSWORD, { salt: Buffer.alloc(16, 7) });
    const src = source(zip);
    const archive = await readZipArchive(src, { password: 'Sentinel-wrong' });
    try {
      const m = archive.get('dup-installer/archive.txt')!;
      // Its data starts after its local header, name and extra field; its salt and verifier are all that is read of it.
      const start = m.offset + 30 + Buffer.byteLength(m.path) + 11;
      const furthest = () => Math.max(...src.reads.map(([, end]) => end));
      src.reads.length = 0;
      expect(await archive.unlocks!(m)).toBe(false);
      expect(furthest()).toBe(start + 16 + 2);
      src.reads.length = 0;
      const said = await read(archive, m.path).catch((e: Error) => e);
      expect(said).toBeInstanceOf(ArchivePasswordWrong);
      expect(furthest()).toBe(start + 16 + 2);
      expect(`${(said as Error).message} ${JSON.stringify(said)}`).not.toContain('Sentinel');
    } finally {
      await archive.close();
    }
  });

  it('checks an AE-1 member’s CRC-32 as well as its authentication code, and not an AE-2 member’s', async () => {
    const wrongCrc = (p: string) => (p === 'wp-content/uploads/noise.bin' ? 0x12345678 : undefined);
    const ae1 = await readZipArchive(source(aesZip(FILES, PASSWORD, { version: 1, crc: wrongCrc })), { password: PASSWORD });
    try {
      await expect(read(ae1, 'wp-content/uploads/noise.bin')).rejects.toThrow(/in that ZIP file is damaged/);
      expect(await read(ae1, 'readme.txt')).toEqual(FILES[3].data);
    } finally {
      await ae1.close();
    }
    const ae2 = await readZipArchive(source(aesZip(FILES, PASSWORD, { version: 2, crc: wrongCrc })), { password: PASSWORD });
    try {
      expect(await read(ae2, 'wp-content/uploads/noise.bin')).toEqual(NOISE);
    } finally {
      await ae2.close();
    }
  });

  it('names a member whose authentication code or data was changed as damaged, and reads the rest', async () => {
    const flip = (at: (stored: Buffer) => number) => (path: string, stored: Buffer) => {
      if (path !== 'dup-installer/archive.txt' && path !== 'wp-content/uploads/noise.bin') return stored;
      const out = Buffer.from(stored);
      out[at(out)] ^= 0x01;
      return out;
    };
    // The last byte of its code, and a byte of what it encrypts: both whole, neither what was protected.
    for (const damage of [flip((b) => b.length - 1), flip((b) => 16 + 2 + 5)]) {
      const archive = await readZipArchive(source(aesZip(FILES, PASSWORD, { damage })), { password: PASSWORD });
      try {
        for (const path of ['dup-installer/archive.txt', 'wp-content/uploads/noise.bin'])
          await expect(read(archive, path), path).rejects.toThrow(/in that ZIP file is damaged/);
        expect(await read(archive, 'readme.txt')).toEqual(FILES[3].data);
      } finally {
        await archive.close();
      }
    }
  });

  it('names a member whose local header says other than its directory entry as damaged', async () => {
    const zip = aesZip(FILES, PASSWORD);
    const archive = await readZipArchive(source(zip), { password: PASSWORD });
    const m = archive.get('readme.txt')!;
    await archive.close();
    const extra = m.offset + 30 + Buffer.byteLength(m.path);
    // Its local AES extra field naming another version, vendor, key strength or method; its local flags another scheme.
    const changes: Array<[string, (b: Buffer) => void]> = [
      ['version', (b) => b.writeUInt16LE(1, extra + 4)],
      ['vendor', (b) => b.write('XY', extra + 6, 'latin1')],
      ['strength', (b) => (b[extra + 8] = 1)],
      ['method', (b) => b.writeUInt16LE(8, extra + 9)],
      ['unflagged', (b) => b.writeUInt16LE(b.readUInt16LE(m.offset + 6) & ~1, m.offset + 6)],
      ['strong', (b) => b.writeUInt16LE(b.readUInt16LE(m.offset + 6) | 0x40, m.offset + 6)]
    ];
    for (const [what, change] of changes) {
      const changed = Buffer.from(zip);
      change(changed);
      const again = await readZipArchive(source(changed), { password: PASSWORD });
      try {
        await expect(read(again, 'readme.txt'), what).rejects.toThrow(/"readme\.txt" in that ZIP file is damaged/);
        expect(await read(again, 'dup-installer/archive.txt')).toEqual(TEXT);
      } finally {
        await again.close();
      }
    }
  });

  it('takes a member as WinZip AES only when its directory entry flags it as encrypted the original way', async () => {
    const zip = aesZip(FILES, PASSWORD);
    const directory = zip.readUInt32LE(zip.length - 22 + 16);
    for (const flags of [0x800, 0x841]) {
      const changed = Buffer.from(zip);
      // The first entry of the directory (the files are sorted, so dup-installer/archive.txt).
      changed.writeUInt16LE(flags, directory + 8);
      const archive = await readZipArchive(source(changed), { password: PASSWORD });
      try {
        const m = archive.get('dup-installer/archive.txt')!;
        expect(m.aesBits).toBeNull();
        expect(archive.unreadable(m)).toMatch(/is encrypted/);
      } finally {
        await archive.close();
      }
    }
  });

  it('waits for a password check in flight before closing the file', async () => {
    const zip = aesZip(FILES, PASSWORD);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const src = source(zip);
    const base = src.read.bind(src);
    let hold = false;
    src.read = async (buffer, position) => {
      if (hold) await held;
      return base(buffer, position);
    };
    const archive = await readZipArchive(src, { password: PASSWORD });
    hold = true;
    const checking = archive.unlocks!(archive.get('readme.txt')!);
    const closing = archive.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(src.closed).toBe(false);
    release();
    expect(await checking).toBe(true);
    await closing;
    expect(src.closed).toBe(true);
  });
});
