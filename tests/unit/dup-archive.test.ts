/**
 * Reading members out of a DupArchive (`.daf`, #3707) in place: indexed by walking its headers, never inflating a file
 * to find another, each member read only when asked for and checked glob by glob, in both versions of the format.
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DupArchiveLocked, dupArchiveHeader, isDupArchive, readDupArchive } from '../../src/main/dup-archive';
import { shaCrypt } from '../../src/main/sha-crypt';
import { ZipError } from '../../src/main/unzip';
import { ArchivePasswordWrong, type ZipArchive, type ZipSource } from '../../src/main/zip-members';
import { dupArchive, type DafOptions } from './duplicator-fixture';

/** A source over `bytes` that counts what is read of it, and whether it was closed. */
function source(bytes: Buffer) {
  const src: ZipSource & { bytesRead: number; closed: boolean } = {
    size: bytes.length,
    bytesRead: 0,
    closed: false,
    async read(buffer, position) {
      const n = bytes.copy(buffer, 0, position, Math.min(bytes.length, position + buffer.length));
      src.bytesRead += n;
      return n;
    },
    async close() {
      src.closed = true;
    }
  };
  return src;
}

const BIG = randomBytes(300 * 1024);
const FILES = [
  { name: 'index.php', data: Buffer.from('<?php // Silence is golden.\n') },
  { name: 'wp-content/uploads/empty.txt', data: Buffer.alloc(0) },
  { name: 'wp-content/uploads/2026/03/big.jpg', data: BIG },
  { name: 'dup-installer/dup-archive__abc.txt', data: Buffer.from('{"wp_tableprefix":"wp_"}') }
];

async function open(bytes: Buffer): Promise<ZipArchive> {
  return readDupArchive(source(bytes));
}

const text = (archive: ZipArchive, path: string) => archive.readBuffer(archive.get(path)!, { maxBytes: 1024 ** 2 });
/** The password a protected archive (#3711) was made with. */
const PASSWORD = 'Rye-sentinel-pässword✓';

describe('reading a DupArchive', () => {
  it('tells a DupArchive by its start', () => {
    expect(isDupArchive(dupArchive(FILES))).toBe(true);
    expect(isDupArchive(dupArchive(FILES, { version: '4.0.0' }))).toBe(true);
    expect(isDupArchive(Buffer.from('<A><B>'))).toBe(false);
  });

  for (const o of [
    {},
    { version: '4.0.0' },
    { compress: false },
    { version: '4.0.0', compress: false },
    { version: '1.0.0' }
  ] as DafOptions[]) {
    it(`lists and reads every file, empty and in many globs, in version ${o.version ?? '5.0.1'}${o.compress === false ? ', stored' : ''}`, async () => {
      // Globs of 64 KB: the large file is in five.
      const bytes = dupArchive(FILES, { ...o, globSize: 64 * 1024 });
      const archive = await open(bytes);
      try {
        const files = archive.members.filter((m) => !m.directory).map((m) => m.path);
        expect(files).toEqual([...(o.version && o.version < '5' ? [] : ['__dup__archive__index.json']), ...FILES.map((f) => f.name)]);
        expect(archive.members.filter((m) => m.directory).map((m) => m.path)).toEqual([
          'dup-installer',
          'wp-content',
          'wp-content/uploads',
          'wp-content/uploads/2026',
          'wp-content/uploads/2026/03'
        ]);
        const big = archive.get('wp-content/uploads/2026/03/big.jpg')!;
        expect(big).toMatchObject({ size: BIG.length, method: o.compress === false ? 0 : 8, encrypted: null, directory: false });
        for (const f of FILES) expect(await text(archive, f.name), f.name).toEqual(f.data);
        expect(archive.unreadable(archive.get('wp-content')!)).toBe('"wp-content" in the backup is a folder, not a file.');
      } finally {
        await archive.close();
      }
    });
  }

  it('finds its members by their headers, passing over every glob unread', async () => {
    // A file of 8 MB in 1 MB globs, stored: indexing reads its headers, not the 8 MB between them.
    const large = randomBytes(8 * 1024 ** 2);
    const src = source(
      dupArchive(
        [
          { name: 'wp-content/uploads/large.bin', data: large },
          { name: 'dup-installer/archive.txt', data: Buffer.from('{}') }
        ],
        { compress: false }
      )
    );
    const archive = await readDupArchive(src);
    expect(src.bytesRead).toBeLessThan(3 * 1024 ** 2);
    expect(archive.get('wp-content/uploads/large.bin')?.compressedSize).toBe(large.length);
    expect((await text(archive, 'dup-installer/archive.txt')).toString()).toBe('{}');
    await archive.close();
    expect(src.closed).toBe(true);
  });

  it('says how far indexing has got, only ever forward, to the end of the archive', async () => {
    const bytes = dupArchive(
      [
        { name: 'a.bin', data: randomBytes(3 * 1024 ** 2) },
        { name: 'b.txt', data: Buffer.from('b') }
      ],
      { compress: false }
    );
    const seen: Array<[number, number]> = [];
    const archive = await readDupArchive(source(bytes), { onIndex: (done, total) => seen.push([done, total]) });
    await archive.close();
    expect(seen.length).toBeGreaterThan(1);
    for (let i = 1; i < seen.length; i++) expect(seen[i][0]).toBeGreaterThan(seen[i - 1][0]);
    expect(seen.at(-1)).toEqual([bytes.length, bytes.length]);
  });

  for (const version of ['5.0.1', '4.0.0']) {
    it(`refuses a damaged glob, or a file whose globs don’t add up, only when that file is read (version ${version})`, async () => {
      const flip = (b: Buffer) => {
        const c = Buffer.from(b);
        c[c.length >> 1] ^= 0xff;
        return c;
      };
      for (const damage of [
        // Its bytes changed: deflated, they don't inflate or don't match the glob's hash.
        (g: { stored: Buffer }[]) => void (g[1].stored = flip(g[1].stored)),
        // Its hash changed.
        (g: { hash: string }[]) => void (g[0].hash = '00000000'),
        // It says it holds less than it does.
        (g: { originalSize: number }[]) => void (g[2].originalSize -= 1),
        // Bytes after its deflated data, which its hash (from version 5, of what it holds) would not notice.
        (g: { stored: Buffer }[]) => void (g[1].stored = Buffer.concat([g[1].stored, Buffer.from('junk')]))
      ]) {
        for (const compress of [true, false]) {
          const bytes = dupArchive(FILES, {
            version,
            compress,
            globSize: 64 * 1024,
            damage: (path, globs) => path.endsWith('big.jpg') && damage(globs as never)
          });
          // A glob that holds less than its file needs makes its file's globs end short of it: the next header is a glob's bytes.
          const archive = await open(bytes).catch((e: Error) => e);
          if (archive instanceof Error) {
            expect(archive.message).toMatch(/^That backup is damaged or incomplete/);
            continue;
          }
          try {
            await expect(text(archive, 'wp-content/uploads/2026/03/big.jpg')).rejects.toThrow(
              '"wp-content/uploads/2026/03/big.jpg" in the backup is damaged, so it could not be read. Download or copy the backup again, then try again.'
            );
            // Every other file reads as it is.
            expect(await text(archive, 'index.php')).toEqual(FILES[0].data);
          } finally {
            await archive.close();
          }
        }
      }
    });
  }

  it('reads a name by its length in bytes, whatever characters it holds', async () => {
    const odd = [{ name: 'wp-content/uploads/ünïcødé <tag>/☃ </RP></F>.jpg', data: Buffer.from('snow') }];
    const archive = await open(dupArchive(odd));
    expect(archive.members.filter((m) => !m.directory).map((m) => m.path)).toEqual(['__dup__archive__index.json', odd[0].name]);
    expect(await text(archive, odd[0].name)).toEqual(odd[0].data);
    await archive.close();
  });

  it('finds a file where a review found it, reading its header and its globs and nothing else', async () => {
    const bytes = dupArchive([...FILES, { name: 'wp-content/uploads/large.bin', data: randomBytes(4 * 1024 ** 2) }], { compress: false });
    const indexed = await open(bytes);
    const big = indexed.get('wp-content/uploads/2026/03/big.jpg')!;
    await indexed.close();
    const src = source(bytes);
    const archive = await readDupArchive(src, { locate: true });
    try {
      expect(archive.members).toEqual([]);
      expect(src.bytesRead).toBeLessThan(5000);
      const found = await archive.locate!(big.path, big.offset);
      expect(found).toMatchObject({ path: big.path, size: big.size, crc: big.crc, offset: big.offset });
      expect(await archive.readBuffer(found!, { maxBytes: 1024 ** 2 })).toEqual(BIG);
      expect(src.bytesRead).toBeLessThan(BIG.length + 20_000);
      // Found again at once; another name, or a place no header starts, is no file.
      expect(await archive.locate!(big.path, big.offset)).toBe(found);
      expect(await archive.locate!('index.php', big.offset)).toBeUndefined();
      expect(await archive.locate!(big.path, big.offset + 1)).toBeUndefined();
      expect(await archive.locate!(big.path, Number.NaN)).toBeUndefined();
      expect(await archive.locate!(big.path, bytes.length + 10)).toBeUndefined();
    } finally {
      await archive.close();
    }
    // Only an archive opened to locate members has it.
    const walked = await open(bytes);
    expect(walked.locate).toBeUndefined();
    await walked.close();
  });

  it('checks the whole file against its header’s hash, unless the file was too large to hash', async () => {
    const wrong = await open(dupArchive(FILES, { fileHash: (p) => (p === 'index.php' ? 'deadbeef' : undefined) }));
    await expect(text(wrong, 'index.php')).rejects.toThrow(/in the backup is damaged/);
    await wrong.close();
    const unhashed = await open(dupArchive(FILES, { fileHash: (p) => (p === 'index.php' ? '0'.repeat(32) : undefined) }));
    expect(await text(unhashed, 'index.php')).toEqual(FILES[0].data);
    await unhashed.close();
    // A hash that is neither is not one Duplicator writes.
    for (const hash of ['', 'not-a-hash', '0'.repeat(16)])
      await expect(open(dupArchive(FILES, { fileHash: (p) => (p === 'index.php' ? hash : undefined) })), hash).rejects.toThrow(
        /^That backup is damaged or incomplete/
      );
  });

  it('refuses an archive protected by a password before indexing it, opened without its password', async () => {
    const src = source(dupArchive(FILES, { password: PASSWORD }));
    await expect(readDupArchive(src)).rejects.toBeInstanceOf(DupArchiveLocked);
    expect(src.closed).toBe(true);
    // Its header alone was read.
    expect(src.bytesRead).toBeLessThan(64 * 1024 + 1);
    // By its password's hash alone, its flags saying nothing of it.
    const hashOnly = Buffer.from(
      dupArchive(FILES, { password: PASSWORD }).toString('latin1').replace('<X>\u0003\u0000</X>', '<X>\u0001\u0000</X>'),
      'latin1'
    );
    await expect(open(hashOnly)).rejects.toBeInstanceOf(DupArchiveLocked);
    // Encrypted by its flags alone, with no hash to tell its password, or with a hash Duplicator never writes: damaged.
    const flagged = Buffer.from(
      dupArchive(FILES).toString('latin1').replace('<X>\u0001\u0000</X><P></P>', '<X>\u0003\u0000</X><P></P>'),
      'latin1'
    );
    for (const o of [
      { passwordHash: '$6$rounds=50000$salt$hash' },
      { passwordHash: shaCrypt(PASSWORD, 'abcdefghijklmnop', 1000) },
      { passwordHash: shaCrypt(PASSWORD, 'abcdefgh', 50000) }
    ]) {
      await expect(open(dupArchive(FILES, o)), o.passwordHash).rejects.toThrow(/^That backup is damaged or incomplete/);
      await expect(readDupArchive(source(dupArchive(FILES, o)), { password: PASSWORD })).rejects.toThrow(
        /^That backup is damaged or incomplete/
      );
    }
    await expect(open(flagged)).rejects.toThrow(/^That backup is damaged or incomplete/);
    // Import tells which from the header alone.
    expect(await dupArchiveHeader(dupArchive(FILES, { password: PASSWORD }).subarray(0, 8192))).toBe('locked');
    expect(await dupArchiveHeader(dupArchive(FILES, { passwordHash: '$6$rounds=50000$salt$hash' }).subarray(0, 8192))).toBe('damaged');
    expect(await dupArchiveHeader(dupArchive(FILES).subarray(0, 8192))).toBe('readable');
  });

  it('opens an archive protected by a password with it, glob by glob, compressed or not, in either version of its key (#3711)', async () => {
    for (const o of [{}, { compress: false }, { version: '5.0.0' }, { version: '5.0.0', compress: false }] as DafOptions[]) {
      const src = source(dupArchive(FILES, { ...o, password: PASSWORD, globSize: 64 * 1024 }));
      const archive = await readDupArchive(src, { password: PASSWORD });
      expect(archive.sealed).toBe(true);
      for (const f of FILES) expect(await text(archive, f.name), `${f.name} ${JSON.stringify(o)}`).toEqual(f.data);
      expect(archive.get('wp-content/uploads/2026/03/big.jpg')).toMatchObject({ size: BIG.length, encrypted: 'aes' });
      await archive.close();
    }
    // One with no password is opened as before, whatever password is given.
    const plain = await readDupArchive(source(dupArchive(FILES)), { password: PASSWORD });
    expect(plain.sealed).toBe(false);
    expect(await text(plain, 'index.php')).toEqual(FILES[0].data);
    await plain.close();
  });

  it('refuses another password before indexing anything, by its header’s hash alone', async () => {
    const bytes = dupArchive(FILES, { password: PASSWORD, globSize: 64 * 1024 });
    for (const wrong of ['wrong', `${PASSWORD} `, PASSWORD.toUpperCase()]) {
      const src = source(bytes);
      await expect(readDupArchive(src, { password: wrong })).rejects.toBeInstanceOf(ArchivePasswordWrong);
      expect(src.closed).toBe(true);
      expect(src.bytesRead).toBeLessThan(64 * 1024 + 1);
    }
    // Where a review found a file, too: the password is checked before any file is looked for.
    await expect(readDupArchive(source(bytes), { password: 'wrong', locate: true })).rejects.toBeInstanceOf(ArchivePasswordWrong);
    await expect(readDupArchive(source(bytes), { locate: true })).rejects.toBeInstanceOf(DupArchiveLocked);
    // A digest whose last character carries more than its two bits is no hash crypt() makes: damaged, not locked.
    const impossible = Buffer.from(
      bytes.toString('latin1').replace(/(\$6\$rounds=50000\$[./0-9A-Za-z]{16}\$[./0-9A-Za-z]{85})[./0-9A-Za-z]/, '$1x'),
      'latin1'
    );
    expect(impossible.equals(bytes)).toBe(false);
    expect(await dupArchiveHeader(impossible)).toBe('damaged');
    for (const password of [PASSWORD, undefined])
      await expect(readDupArchive(source(impossible), { password })).rejects.toThrow(/^That backup is damaged or incomplete/);
    // Nothing it says carries the password tried.
    const said = await readDupArchive(source(bytes), { password: 'Sentinel-Wrong-✓' }).catch((e: Error) => e);
    expect(said).toBeInstanceOf(ArchivePasswordWrong);
    expect(`${(said as Error).message} ${JSON.stringify(said)}`).not.toContain('Sentinel-Wrong');
    // Told before any member's header: one that is no header, straight after the archive's, is not what refuses it.
    const header = bytes.toString('latin1').indexOf('</A>') + 4;
    const garbled = Buffer.concat([bytes.subarray(0, header), Buffer.from('<Q>junk')]);
    await expect(readDupArchive(source(garbled), { password: 'wrong' })).rejects.toBeInstanceOf(ArchivePasswordWrong);
    await expect(readDupArchive(source(garbled))).rejects.toBeInstanceOf(DupArchiveLocked);
    // A header that doesn't end as one is damaged, whatever password is given.
    const unended = Buffer.from(bytes.toString('latin1').replace('</A>', '</B>'), 'latin1');
    for (const password of [PASSWORD, 'wrong', undefined])
      await expect(readDupArchive(source(unended), { password })).rejects.toThrow(/^That backup is damaged or incomplete/);
  });

  it('finds a file of a protected archive where a review found it, and reads it with the password', async () => {
    const bytes = dupArchive(FILES, { password: PASSWORD, globSize: 64 * 1024 });
    const indexed = await readDupArchive(source(bytes), { password: PASSWORD });
    const big = indexed.get('wp-content/uploads/2026/03/big.jpg')!;
    await indexed.close();
    const src = source(bytes);
    const archive = await readDupArchive(src, { password: PASSWORD, locate: true });
    // Its own header alone is read: none of its files is listed.
    expect(archive.members).toEqual([]);
    expect(src.bytesRead).toBeLessThanOrEqual(4096);
    const found = await archive.locate!(big.path, big.offset);
    expect(await archive.readBuffer(found!, { maxBytes: 1024 ** 2 })).toEqual(BIG);
    await archive.close();
  });

  it('names a glob of a protected archive that was changed as damaged, by its hash or its padding, and reads the rest', async () => {
    // A bit of an uncompressed glob's IV changed: it still decrypts, to a first block that is not what was written.
    const iv = (path: string, globs: Array<{ stored: Buffer }>) => {
      if (path !== 'wp-content/uploads/2026/03/big.jpg') return;
      globs[1].stored = Buffer.from(globs[1].stored);
      globs[1].stored[3] ^= 0x01;
    };
    // Its last block changed: its padding is no longer padding.
    const tail = (path: string, globs: Array<{ stored: Buffer }>) => {
      if (path !== 'wp-content/uploads/2026/03/big.jpg') return;
      const last = globs[globs.length - 1];
      last.stored = Buffer.from(last.stored);
      last.stored[last.stored.length - 1] ^= 0xff;
    };
    for (const [damage, compress] of [
      [iv, false],
      [tail, false],
      [iv, true],
      [tail, true]
    ] as const) {
      // The whole file's hash left out, so only the glob's own tells.
      const fileHash = (p: string) => (p === 'wp-content/uploads/2026/03/big.jpg' ? '0'.repeat(32) : undefined);
      const archive = await readDupArchive(
        source(dupArchive(FILES, { password: PASSWORD, globSize: 64 * 1024, compress, damage, fileHash })),
        { password: PASSWORD }
      );
      await expect(text(archive, 'wp-content/uploads/2026/03/big.jpg')).rejects.toThrow(
        /^"wp-content\/uploads\/2026\/03\/big\.jpg" in the backup is damaged/
      );
      expect(await text(archive, 'index.php')).toEqual(FILES[0].data);
      await archive.close();
    }
    // A glob that isn't an IV and whole blocks is no glob Duplicator writes.
    const short = (path: string, globs: Array<{ stored: Buffer }>) => {
      if (path === 'index.php') globs[0].stored = globs[0].stored.subarray(0, globs[0].stored.length - 1);
    };
    await expect(
      readDupArchive(source(dupArchive(FILES, { password: PASSWORD, compress: false, damage: short })), { password: PASSWORD })
    ).rejects.toThrow(/^That backup is damaged or incomplete/);
  });

  it('passes over a file or folder whose name can’t be used safely on this computer, walking its globs to the next (#4105)', async () => {
    const dotted = 'wp-includes/php-ai-client/src/Providers/Http/Contracts/WithRequestAuthenticationInterface.';
    const files = [
      { name: 'index.php', data: Buffer.from('silence') },
      { name: dotted, data: BIG },
      { name: 'odd. /inside.bin', data: BIG },
      { name: 'wp-admin/includes/aux.php', data: Buffer.from('x') },
      { name: 'wp-content/after.txt', data: Buffer.from('after') }
    ];
    for (const o of [{ compress: false }, {}, { version: '4.0.0' }] as DafOptions[]) {
      const what = JSON.stringify(o);
      const bytes = dupArchive(files, { ...o, globSize: 64 * 1024 });
      const archive = await open(bytes);
      let after;
      try {
        expect(
          archive.members.map((m) => m.path).filter((p) => p !== '__dup__archive__index.json'),
          what
        ).toEqual([
          'wp-admin',
          'wp-admin/includes',
          'wp-content',
          'wp-includes',
          'wp-includes/php-ai-client',
          'wp-includes/php-ai-client/src',
          'wp-includes/php-ai-client/src/Providers',
          'wp-includes/php-ai-client/src/Providers/Http',
          'wp-includes/php-ai-client/src/Providers/Http/Contracts',
          'index.php',
          'wp-content/after.txt'
        ]);
        expect(archive.get(dotted), what).toBeUndefined();
        expect((await text(archive, 'index.php')).toString(), what).toBe('silence');
        expect((await text(archive, 'wp-content/after.txt')).toString(), what).toBe('after');
        after = archive.get('wp-content/after.txt')!;
      } finally {
        await archive.close();
      }
      // Where a review found a file, one passed over is never found, and the one after it is.
      const located = await readDupArchive(source(bytes), { locate: true });
      try {
        const at = bytes.lastIndexOf(Buffer.from('<F>'), bytes.indexOf(Buffer.from(`<RP>${dotted}</RP>`)));
        expect(at, what).toBeGreaterThan(0);
        expect(await located.locate!(dotted, at), what).toBeUndefined();
        const found = await located.locate!(after.path, after.offset);
        expect(found, what).toMatchObject({ path: after.path, size: 5 });
        expect(await located.readBuffer(found!, { maxBytes: 100 }), what).toEqual(Buffer.from('after'));
      } finally {
        await located.close();
      }
    }
    // A glob of one passed over that is not one Duplicator writes is damage all the same.
    const damagedSkip = dupArchive(files, {
      compress: false,
      globSize: 64 * 1024,
      damage: (p, globs) => void (p === dotted && (globs[0].stored = globs[0].stored.subarray(0, 5)))
    });
    const failed = await open(damagedSkip).then(
      () => null,
      (e: Error) => e
    );
    expect(failed).toBeInstanceOf(ZipError);
    expect(failed!.message).toMatch(/^That backup is damaged or incomplete/);
    // One that would leave its folder still refuses the backup, whatever else is wrong with its name.
    const outside = await open(dupArchive([{ name: '../aux.php.', data: Buffer.from('x') }])).then(
      () => null,
      (e: Error) => e
    );
    expect(outside?.message).toMatch(/^That backup contains a file that would be saved outside its folder/);
    // A file's own header too, with no folder before it.
    const drive = await open(dupArchive([{ name: 'C:aux.php.', data: Buffer.from('x') }])).then(
      () => null,
      (e: Error) => e
    );
    expect(drive?.message).toMatch(/^That backup contains a file that would be saved outside its folder/);
  });

  it('refuses one that is cut short, has a header that is not one, or a name that can’t be used', async () => {
    const whole = dupArchive(FILES, { globSize: 64 * 1024 });
    const latin = whole.toString('latin1');
    const cases: Array<[Buffer, RegExp]> = [
      [whole.subarray(0, whole.length - 10), /^That backup is damaged or incomplete/],
      [whole.subarray(0, 40), /^That backup is damaged or incomplete/],
      [Buffer.concat([whole, Buffer.from('<Q>')]), /^That backup is damaged or incomplete/],
      [Buffer.from(latin.replace('<V>5.0.1</V>', '<V>five</V>'), 'latin1'), /^That backup is damaged or incomplete/],
      [Buffer.from(latin.replace('<FS>28</FS>', '<FS>-1</FS>'), 'latin1'), /^That backup is damaged or incomplete/],
      [
        Buffer.from(latin.replace('<RPL>9</RPL><RP>index.php', '<RPL>9</RPL><RP>../ab.php'), 'latin1'),
        /^That backup contains a file that would be saved outside its folder/
      ],
      [dupArchive([...FILES, { name: 'INDEX.php', data: Buffer.from('x') }]), /^That backup contains two files named "INDEX.php"/],
      // A glob said to hold far more than Duplicator's ever do, which reading would have to hold whole.
      [
        Buffer.from(
          dupArchive([{ name: 'a.txt', data: Buffer.from('abc') }])
            .toString('latin1')
            .replace('<FS>3</FS>', '<FS>104857600</FS>')
            .replace('<OS>3</OS>', '<OS>104857600</OS>'),
          'latin1'
        ),
        /^That backup is damaged or incomplete/
      ],
      // A glob kept as it is that stores other than it holds.
      [
        dupArchive([{ name: 'a.txt', data: Buffer.from('abcdef') }], {
          compress: false,
          damage: (_p, globs) => void (globs[0].stored = globs[0].stored.subarray(0, 5))
        }),
        /^That backup is damaged or incomplete/
      ],
      // A field that never ends within the length Duplicator's own reader allows.
      [Buffer.from(latin.replace('<MT>1764583200</MT>', `<MT>${'1'.repeat(2000)}</MT>`), 'latin1'), /^That backup is damaged or incomplete/]
    ];
    for (const [bytes, message] of cases) {
      const src = source(bytes);
      const failed = await readDupArchive(src).then(
        () => null,
        (e: Error) => e
      );
      expect(failed, String(message)).toBeInstanceOf(ZipError);
      expect(failed!.message).toMatch(message);
      expect(src.closed).toBe(true);
    }
  });

  it('stops every read still running when it is closed, and reads nothing after', async () => {
    const archive = await open(dupArchive(FILES, { globSize: 64 * 1024 }));
    const big = archive.get('wp-content/uploads/2026/03/big.jpg')!;
    const stream = archive.open(big);
    const first = await new Promise<Buffer>((resolve) => stream.once('data', resolve));
    expect(first.length).toBe(64 * 1024);
    await archive.close();
    expect(stream.destroyed).toBe(true);
    expect(() => archive.open(big)).toThrow('That backup has been closed.');
    // A read too large for the caller is refused before anything is read.
    const again = await open(dupArchive(FILES));
    expect(() => again.open(again.get('wp-content/uploads/2026/03/big.jpg')!, { maxBytes: 1024 })).toThrow(
      '"wp-content/uploads/2026/03/big.jpg" in the backup is too large to read here.'
    );
    await again.close();
  });

  /** A source whose reads, once `gated` is set, wait until it is released. */
  function gated(bytes: Buffer) {
    const src = source(bytes);
    let release!: () => void;
    const open = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inFlight = new Promise<void>((r) => (entered = r));
    const state = { gated: false, closes: 0 };
    const read = src.read.bind(src);
    src.read = async (buffer, position) => {
      if (state.gated) {
        entered();
        await open;
      }
      return read(buffer, position);
    };
    src.close = async () => {
      state.closes++;
      src.closed = true;
    };
    return { src, state, release, inFlight };
  }

  it('waits for a read in flight before closing the file, stops its stream, then refuses new reads', async () => {
    const { src, state, release, inFlight } = gated(dupArchive(FILES));
    const archive = await readDupArchive(src);
    state.gated = true;
    const stream = archive.open(archive.get('wp-content/uploads/2026/03/big.jpg')!);
    const failed = stream.toArray().then(
      () => null,
      (e: Error) => e
    );
    await inFlight;
    const closing = archive.close();
    await new Promise((r) => setTimeout(r, 20));
    // The read in flight still holds the file.
    expect(src.closed).toBe(false);
    release();
    await closing;
    expect((await failed)?.message).toMatch(/closed/);
    expect(state.closes).toBe(1);
    expect(() => archive.open(archive.get('index.php')!)).toThrow(/closed/);
    await archive.close();
    expect(state.closes).toBe(1);
  });

  it('waits for the read of a stream already called off before closing the file', async () => {
    const { src, state, release, inFlight } = gated(dupArchive(FILES));
    const archive = await readDupArchive(src);
    state.gated = true;
    const stream = archive.open(archive.get('wp-content/uploads/2026/03/big.jpg')!);
    stream.on('data', () => {});
    await inFlight;
    stream.destroy();
    const closing = archive.close();
    await new Promise((r) => setTimeout(r, 20));
    expect(src.closed).toBe(false);
    release();
    await closing;
    expect(state.closes).toBe(1);
  });

  it('waits for a file still being looked for before closing the file, and looks for each once', async () => {
    const bytes = dupArchive(FILES);
    const indexed = await open(bytes);
    const big = indexed.get('wp-content/uploads/2026/03/big.jpg')!;
    await indexed.close();
    const { src, state, release, inFlight } = gated(bytes);
    const archive = await readDupArchive(src, { locate: true });
    state.gated = true;
    const first = archive.locate!(big.path, big.offset);
    const second = archive.locate!(big.path, big.offset);
    await inFlight;
    const closing = archive.close();
    await new Promise((r) => setTimeout(r, 20));
    expect(src.closed).toBe(false);
    release();
    await closing;
    expect(state.closes).toBe(1);
    expect(await first).toBe(await second);
    await expect(archive.locate!(big.path, big.offset)).rejects.toThrow('That backup has been closed.');
  });

  it('reads nothing for a stream opened and never read', async () => {
    const src = source(dupArchive(FILES));
    const archive = await readDupArchive(src);
    const before = src.bytesRead;
    archive.open(archive.get('wp-content/uploads/2026/03/big.jpg')!);
    await new Promise((r) => setTimeout(r, 20));
    expect(src.bytesRead).toBe(before);
    await archive.close();
    expect(src.closed).toBe(true);
  });
});
