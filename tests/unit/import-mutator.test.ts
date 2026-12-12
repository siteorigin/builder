/**
 * The import fuzzer's mutator (#5558): the same seed makes the same mutant every time, a seed file is never changed in
 * place, every mutation takes an empty or one-byte file, its oversized fields and deep nests stay within their bounds,
 * and the ZIP files it writes are read by the app's own ZIP reader as what they were made to be.
 */
import { text } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import { readZipArchive, type ZipSource } from '../../src/main/zip-members';
import {
  caseSeed,
  HOSTILE_NAMES,
  MAX_NEST,
  MAX_OVERSIZE,
  mutate,
  mutateZip,
  MUTATIONS,
  seededRandom,
  writeZip,
  ZIP_MUTATIONS,
  type MutantFormat
} from './helpers/import-mutator';

const SEEDS: Record<MutantFormat, string> = {
  xml: '<?xml version="1.0"?><rss><channel><item><title>A</title><wp:post_id>1</wp:post_id></item><item><title>B</title></item></channel></rss>',
  html: '<!DOCTYPE html><html><body><h1>Title</h1><p>Words <a href="/x">here</a>.</p><ul><li>one</li></ul></body></html>',
  json: '[{"title":"A","tags":["x","y"]},{"title":"B","nested":{"list":[1,2]}}]',
  csv: 'title,body\r\nA,"one, two"\r\nB,three\r\n',
  markdown: '---\ntitle: A post\ndraft: false\n---\n\n# Heading\n\nBody text.\n',
  sql: "INSERT INTO `wp_posts` VALUES (1,'Title','Body'),(2,'Two','It''s');\n",
  binary: '\u0000\u0001PK\u0003\u0004 bytes'
};

/** The names a ZIP file's central directory gives, in order. */
function directoryNames(zip: Buffer): string[] {
  const out: string[] = [];
  for (let i = zip.readUInt32LE(zip.length - 6); zip.readUInt32LE(i) === 0x02014b50;) {
    const n = zip.readUInt16LE(i + 28);
    out.push(zip.subarray(i + 46, i + 46 + n).toString('utf8'));
    i += 46 + n + zip.readUInt16LE(i + 30) + zip.readUInt16LE(i + 32);
  }
  return out;
}

/** A ZIP file's bytes, as the app's reader takes them. */
const source = (zip: Buffer): ZipSource => ({
  size: zip.length,
  read: async (buffer, position) => zip.copy(buffer, 0, position, Math.min(zip.length, position + buffer.length)),
  close: async () => undefined
});

describe('the import mutator', () => {
  it('makes the same numbers from the same seed, and different ones from another', () => {
    const run = (seed: number) =>
      Array.from(
        { length: 5 },
        (
          (r) => () =>
            r.int(1_000_000)
        )(seededRandom(seed))
      );
    expect(run(5558)).toEqual(run(5558));
    expect(run(5558)).not.toEqual(run(5559));
    // Pinned, so a change to the generator, which would change every mutant a recorded seed names, is noticed.
    expect(run(5558)).toEqual([577099, 488400, 684573, 594361, 453765]);
    expect(caseSeed(5558, 'case', 1)).toBe(caseSeed(5558, 'case', 1));
    expect(caseSeed(5558, 'case', 1)).not.toBe(caseSeed(5558, 'case', 2));
    expect(caseSeed(5558, 'case', 1)).not.toBe(caseSeed(5558, 'other', 1));
    expect(caseSeed(5558, 'case', 1)).not.toBe(caseSeed(5559, 'case', 1));
  });

  for (const [format, seedText] of Object.entries(SEEDS) as Array<[MutantFormat, string]>)
    it(`makes the same ${format} mutant from the same seed, leaving the seed file as it was`, () => {
      const seed = Buffer.from(seedText);
      const copy = Buffer.from(seed);
      for (const mutation of MUTATIONS[format]) {
        const a = mutate(seed, format, seededRandom(caseSeed(1, format, mutation)), mutation);
        const b = mutate(seed, format, seededRandom(caseSeed(1, format, mutation)), mutation);
        expect(a.mutation).toBe(mutation);
        expect(a.bytes.equals(b.bytes), `${format} ${mutation}`).toBe(true);
        expect(seed.equals(copy), `${format} ${mutation} left its seed file as it was`).toBe(true);
      }
    });

  it('takes an empty or one-byte file with every mutation', () => {
    for (const format of Object.keys(SEEDS) as MutantFormat[])
      for (const mutation of MUTATIONS[format])
        for (const seed of [Buffer.alloc(0), Buffer.from('x')])
          for (let n = 0; n < 5; n++) expect(() => mutate(seed, format, seededRandom(n), mutation), `${format} ${mutation}`).not.toThrow();
  });

  it('changes the file each way it says', () => {
    const xml = Buffer.from(SEEDS.xml);
    const at = (mutation: Parameters<typeof mutate>[3], n = 3) => mutate(xml, 'xml', seededRandom(n), mutation).bytes;
    expect(at('truncate').length).toBeLessThan(xml.length);
    expect(at('flip').length).toBe(xml.length);
    expect(at('flip').equals(xml)).toBe(false);
    expect(at('latin1').equals(xml)).toBe(true); // Nothing outside ASCII to re-encode.
    expect(at('utf16le').toString('utf16le')).toMatch(/<rss>/);
    expect(
      at('repeat')
        .toString()
        .match(/<item>/g)
    ).toHaveLength(3);
    expect(at('bom').includes(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
    const repeated = mutate(Buffer.from(SEEDS.json), 'json', seededRandom(1), 'repeat').bytes.toString();
    expect(JSON.parse(repeated)).toHaveLength(3);
  });

  it('keeps an oversized field and a deep nest within their bounds', () => {
    for (const format of ['xml', 'html', 'json', 'csv', 'markdown', 'sql'] as const)
      for (let n = 0; n < 20; n++) {
        const seed = Buffer.from(SEEDS[format]);
        const big = mutate(seed, format, seededRandom(n), 'oversize').bytes.toString();
        expect(big.length - seed.toString().length).toBeLessThanOrEqual(MAX_OVERSIZE);
        expect(big.length).toBeGreaterThan(seed.length);
      }
    for (let n = 0; n < 20; n++) {
      const deep = mutate(Buffer.from(SEEDS.json), 'json', seededRandom(n), 'nest').bytes.toString();
      let depth = 0;
      let most = 0;
      for (const c of deep) {
        if (c === '[' || c === '{') most = Math.max(most, ++depth);
        if (c === ']' || c === '}') depth--;
      }
      expect(most).toBeGreaterThan(50);
      expect(most).toBeLessThanOrEqual(MAX_NEST + 3);
    }
  });

  it('writes a ZIP file the app reads, its links and high-ratio members as written', async () => {
    const zip = writeZip([
      { name: 'index.html', data: Buffer.from('<h1>Home</h1>') },
      { name: 'link.html', data: Buffer.from('/etc/passwd'), mode: 0o120777 },
      { name: 'big.html', data: Buffer.alloc(1024 * 1024) }
    ]);
    const archive = await readZipArchive(source(zip));
    expect(archive.members.map((m) => m.path)).toEqual(['index.html', 'link.html', 'big.html']);
    expect(archive.members.find((m) => m.path === 'link.html')!.special).toBe(true);
    const big = archive.members.find((m) => m.path === 'big.html')!;
    expect(big.size).toBe(1024 * 1024);
    expect(big.compressedSize).toBeLessThan(big.size / 100);
    await archive.close();
  });

  it('writes a name twice, as `zipEntries` never would, which the app refuses to open', async () => {
    const zip = writeZip([
      { name: 'index.html', data: Buffer.from('<h1>Home</h1>') },
      { name: 'index.html', data: Buffer.from('<h1>Again</h1>') }
    ]);
    const outcome = await readZipArchive(source(zip)).then(
      async (a) => {
        const paths = a.members.map((m) => m.path);
        await a.close();
        return paths;
      },
      (e: Error) => e.message
    );
    expect(outcome).toMatch(/two files named "index\.html"/);
  });

  it('writes a plain ZIP file the app reads whole, member by member', async () => {
    const entries = [
      { name: 'site/index.html', data: Buffer.from('<h1>Home</h1>') },
      { name: 'site/about.html', data: Buffer.from('<h1>About</h1>'.repeat(50)) }
    ];
    const archive = await readZipArchive(source(writeZip(entries)));
    expect(archive.members.map((m) => m.path)).toEqual(entries.map((e) => e.name));
    for (const e of entries) expect(await text(archive.open(archive.get(e.name)!))).toBe(e.data.toString());
    await archive.close();
  });

  it('breaks a ZIP file each way, the same way for the same seed, always changing it', async () => {
    const entries = [
      { name: 'site/index.html', data: Buffer.from('<h1>Home</h1>') },
      { name: 'site/about.html', data: Buffer.from('<h1>About</h1>') }
    ];
    const whole = writeZip(entries);
    for (const mutation of ZIP_MUTATIONS)
      // A high-ratio member is megabytes to compress: two of those are enough here, the slow suite makes the rest.
      for (let n = 0; n < (mutation === 'ratio' ? 2 : 12); n++) {
        const a = mutateZip(entries, seededRandom(n), mutation);
        expect(a.zipMutation).toBe(mutation);
        expect(a.bytes.equals(whole), `${mutation} ${n} changed the ZIP file`).toBe(false);
        expect(a.bytes.equals(mutateZip(entries, seededRandom(n), mutation).bytes), `${mutation} ${n}`).toBe(true);
      }
    // What each way of building one leaves, read by the app's reader.
    const read = async (zip: Buffer) => (await readZipArchive(source(zip))).members;
    const link = await read(mutateZip(entries, seededRandom(1), 'link').bytes);
    expect(link.some((m) => m.special)).toBe(true);
    const big = (await read(mutateZip(entries, seededRandom(1), 'ratio').bytes)).find((m) => /big-\d+\.html$/.test(m.path))!;
    expect(big.path.startsWith('site/')).toBe(true);
    expect(big.size / big.compressedSize).toBeGreaterThan(500);
    // A hostile name, written in the central directory in a member's place.
    for (let n = 0; n < 6; n++) {
      const names = directoryNames(mutateZip(entries, seededRandom(n), 'names').bytes);
      expect(
        names.filter((name) => !entries.some((e) => e.name === name)),
        `names ${n}`
      ).toHaveLength(1);
      expect(
        names.filter((name) => !entries.some((e) => e.name === name)).every((name) => HOSTILE_NAMES.some((h) => name.endsWith(h)))
      ).toBe(true);
    }
  });
});
