/**
 * Reading members out of large and ZIP64 archives in place, for imports (#3693). Archives past 4 GiB are laid out
 * virtually (a few real bytes at chosen offsets, zeros between) and read through a stand-in source, so no test needs a
 * 4 GiB file.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { zipEntries } from '../../src/main/zip';
import { ZipError } from '../../src/main/unzip';
import { MAX_MEMBERS, openZipArchive, readZipArchive, type ZipArchive, type ZipSource } from '../../src/main/zip-members';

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
function layout(specs: Spec[], opts: { zip64End?: boolean; comment?: Buffer; classic?: { count?: number; size?: number; offset?: number } } = {}): Layout {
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
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(s.zip64 ? 45 : 20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(s.localMethod ?? method, 8);
    if (!s.descriptor) {
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(s.zip64 ? SENTINEL32 : csize, 18);
      local.writeUInt32LE(s.zip64 ? SENTINEL32 : size, 22);
    }
    const localExtra = s.zip64 ? field(1, Buffer.concat([u64(size), u64(csize)])) : Buffer.alloc(0);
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
    header.writeUInt16LE(s.zip64 || s.zip64Offset ? 45 : 20, 6);
    header.writeUInt16LE(flags, 8);
    header.writeUInt16LE(method, 10);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(s.zip64 ? SENTINEL32 : csize, 20);
    header.writeUInt32LE(s.zip64 ? SENTINEL32 : size, 24);
    header.writeUInt16LE(name.length, 28);
    const zip64 = s.zip64 ? field(1, Buffer.concat([u64(size), u64(csize), u64(at)])) : s.zip64Offset ? field(1, u64(at)) : Buffer.alloc(0);
    const extra = Buffer.concat([zip64, s.extra ?? Buffer.alloc(0)]);
    header.writeUInt16LE(extra.length, 30);
    const isDir = name.toString('latin1').endsWith('/');
    header.writeUInt32LE(((s.mode ?? (isDir ? 0o40755 : 0o100644)) << 16) >>> 0, 38);
    header.writeUInt32LE(s.zip64 || s.zip64Offset ? SENTINEL32 : at, 42);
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
    locator.writeUInt32LE(1, 16);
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
function virtual(l: Layout) {
  const reads: Array<{ at: number; length: number }> = [];
  const state = { closed: false, reads };
  const source: ZipSource = {
    size: l.size,
    async read(buffer, position) {
      if (state.closed) throw new Error('read after close');
      // A file's reads finish on a later turn of the event loop, never in the same one.
      await new Promise((r) => setImmediate(r));
      reads.push({ at: position, length: buffer.length });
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
    }
  };
  return { source, state };
}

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
      expect(await texts(archive)).toEqual({ 'dup-installer/dup-archive__abc.txt': '{"wp_tableprefix":"wp_"}', 'dup-installer/dup-database__abc.sql': longText });
      const dump = archive.get('dup-installer/dup-database__abc.sql')!;
      expect(dump.size).toBe(longText.length);
      expect(dump.compressedSize).toBeLessThan(dump.size);
      expect(archive.unreadable(archive.get('dup-installer')!)).toMatch(/is a folder/);
      expect(archive.get('nothing.txt')).toBeUndefined();
    } finally {
      await archive.close();
    }
  });

  it('reads the ZIP files Builder itself writes', async () => {
    const archive = await openZipArchive(tempFile(await zipEntries([{ name: 'a/b.txt', data: Buffer.from('bee') }, { name: 'c.txt', data: Buffer.from(longText) }])));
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
    const archive = await open([{ name: 'a.txt', data: 'alpha', zip64: true }, { name: 'b.sql', data: longText, deflate: true, zip64: true }, { name: 'c.txt', data: 'gamma', zip64Offset: true }], { zip64End: true });
    try {
      expect(await texts(archive)).toEqual({ 'a.txt': 'alpha', 'b.sql': longText, 'c.txt': 'gamma' });
    } finally {
      await archive.close();
    }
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
    const at = 5 * GiB + 123;
    const l = layout([{ name: 'early.txt', data: 'first' }, { name: 'wp-content/uploads/2024/05/late.jpg', data: 'JPEG bytes', at, zip64Offset: true }], { zip64End: true });
    const { source, state } = virtual(l);
    const archive = await readZipArchive(source);
    try {
      const late = archive.get('wp-content/uploads/2024/05/late.jpg')!;
      expect(late.offset).toBe(at);
      expect(l.size).toBeGreaterThan(5 * GiB);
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
    const l = layout([{ name: 'database.sql', data: head, size, csize: size, crc: 0x12345678, zip64: true }, { name: 'after.txt', data: 'after', zip64Offset: true }], { zip64End: true });
    const { source, state } = virtual(l);
    const archive = await readZipArchive(source);
    try {
      const dump = archive.get('database.sql')!;
      expect(dump.size).toBe(size);
      expect(dump.compressedSize).toBe(size);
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
      expect(await refusal(archive.readBuffer(dump, { maxBytes: GiB }))).toMatch(/too large/);
    } finally {
      await archive.close();
    }
  });

  it('indexes an archive with the same reads whatever the size of its members', async () => {
    const readsFor = async (size: number) => {
      const { source, state } = virtual(layout([{ name: 'a.sql', data: 'x', size, csize: size, zip64: true }, { name: 'b.txt', data: 'b', zip64Offset: true }], { zip64End: true }));
      const archive = await readZipArchive(source);
      await archive.close();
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
    const good = bytesOf(layout([{ name: 'a.txt', data: 'alpha' }, { name: 'b.txt', data: 'beta' }]));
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
    const short = bytesOf(layout([{ name: 'a.txt', data: 'alpha', zip64Offset: true }]));
    short.writeUInt32LE(SENTINEL32, short.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24);
    expect(await refusal(openZipArchive(tempFile(short)))).toMatch(/damaged/);
  });

  it('refuses members that share or overlap their bytes', async () => {
    const l = layout([{ name: 'a.txt', data: 'alpha' }, { name: 'b.txt', data: 'beta' }]);
    const v = bytesOf(l);
    const second = v.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    v.writeUInt32LE(0, second + 42);
    expect(await refusal(openZipArchive(tempFile(v)))).toMatch(/damaged/);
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
        expect(await refusal(archive.readBuffer(archive.get(path)!, { maxBytes: 1024 ** 2 }))).toMatch(new RegExp(`"${path.replace('.', '\\.')}" in that ZIP file is damaged`));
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
      { name: 'readme.txt', data: 'not secret' }
    ]);
    try {
      expect(archive.members.map((m) => [m.path, m.encrypted, m.aesBits, m.method])).toEqual([
        ['dup-installer/dup-database__x.sql', 'zipcrypto', null, 0],
        ['wp-content/uploads/a.jpg', 'aes', 256, 8],
        ['strong.bin', 'strong', null, 0],
        ['readme.txt', null, null, 0]
      ]);
      for (const m of archive.members.slice(0, 3)) {
        expect(archive.unreadable(m)).toMatch(/is encrypted/);
        expect(() => archive.open(m)).toThrow(/is encrypted/);
      }
      expect(await archive.readText(archive.get('readme.txt')!, { maxBytes: 100 })).toBe('not secret');
    } finally {
      await archive.close();
    }
  });

  it('lists members compressed in ways it cannot read, and refuses reading them', async () => {
    const archive = await open([{ name: 'a.bz2', data: 'BZh', method: 12 }, { name: 'b.txt', data: 'b' }]);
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
    expect(await refusal(open([{ name: 'wp-content/plugins/x/Logo.png', data: 'a' }, { name: 'wp-content/plugins/x/logo.png', data: 'b' }]))).toMatch(/two files named/);
    expect(await refusal(open([{ name: 'caf\u00e9.txt', data: 'a' }, { name: 'cafe\u0301.txt', data: 'b' }]))).toMatch(/two files named/);
    expect(await refusal(open([{ name: 'a', data: 'file' }, { name: 'a/b.txt', data: 'x' }]))).toMatch(/both as a file and as a folder/);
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
  });

  it('stops a read in progress when the archive closes, then refuses new ones', async () => {
    const size = 2 * GiB;
    const { source, state } = virtual(layout([{ name: 'database.sql', data: 'x', size, csize: size, zip64: true }], { zip64End: true }));
    const archive = await readZipArchive(source);
    const stream = archive.open(archive.members[0]);
    const failed = stream.toArray().then(
      () => null,
      (e: Error) => e
    );
    await new Promise((r) => setTimeout(r, 10));
    await archive.close();
    expect((await failed)?.message).toMatch(/closed/);
    expect(state.closed).toBe(true);
    expect(() => archive.open(archive.members[0])).toThrow(/closed/);
    await archive.close();
  });
});
