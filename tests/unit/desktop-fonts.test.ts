/**
 * Desktop fonts (#1460): a TrueType or OpenType file chosen for a font is taken, and the library stores the WOFF2 web
 * font made of it; a file that can't be taken says why, instead of calling a font "not a font".
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', async () => {
  const { InlineMediaWorker } = await import('./inline-media-worker');
  return {
    app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
    utilityProcess: { fork: () => new InlineMediaWorker() }
  };
});

const { FONT_EXTENSIONS, importAsset, isAssetOfKind, locateAssetFile, stopMediaWorker } = await import('../../src/main/project/assets');
const { sfntToWoff2, DesktopFontError } = await import('../../src/main/project/woff2');
const { fontInfo } = await import('../../src/main/project/media');
const { inlineMedia } = await import('./inline-media-worker');

const FIXTURES = join(__dirname, 'fixtures/fonts');
const TTF = readFileSync(join(FIXTURES, 'fixture-sans-bold.ttf'));
const OTF = readFileSync(join(FIXTURES, 'fixture-sans-bold.otf'));

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-desktop-fonts-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
afterAll(() => stopMediaWorker());

const fence = async (write: () => Promise<void>) => (await write(), true);
const write = (name: string, data: Buffer) => {
  const p = join(temp(), name);
  writeFileSync(p, data);
  return p;
};

/** The sfnt tables of a font file, by tag. */
function sfntTables(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (let k = 0; k < buf.readUInt16BE(4); k++) {
    const r = 12 + k * 16;
    out.set(buf.toString('latin1', r, r + 4), buf.subarray(buf.readUInt32BE(r + 8), buf.readUInt32BE(r + 8) + buf.readUInt32BE(r + 12)));
  }
  return out;
}

/** The tables a null-transformed WOFF2 file holds, read back by its directory: what a browser's decoder does first. */
function woff2Tables(buf: Buffer): { flavor: number; tags: string[]; tables: Map<string, Buffer>; flags: number[]; totalSfntSize: number } {
  const n = buf.readUInt16BE(12);
  let p = 48;
  const tags: string[] = [];
  const lengths: number[] = [];
  const flags: number[] = [];
  const base128 = () => {
    let v = 0;
    for (;;) {
      const b = buf[p++];
      v = v * 128 + (b & 0x7f);
      if (!(b & 0x80)) return v;
    }
  };
  const known = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF '];
  for (let k = 0; k < n; k++) {
    const f = buf[p++];
    flags.push(f);
    let tag = known[f & 0x3f];
    if ((f & 0x3f) === 63) {
      tag = buf.toString('latin1', p, p + 4);
      p += 4;
    }
    tags.push(tag);
    lengths.push(base128());
  }
  const data = brotliDecompressSync(buf.subarray(p, p + buf.readUInt32BE(20)));
  const tables = new Map<string, Buffer>();
  let at = 0;
  tags.forEach((t, k) => {
    tables.set(t, data.subarray(at, at + lengths[k]));
    at += lengths[k];
  });
  expect(at).toBe(data.length);
  return { flavor: buf.readUInt32BE(4), tags, tables, flags, totalSfntSize: buf.readUInt32BE(16) };
}

/** `font` with one more table, `tag`, at the end of its file. */
function withTable(font: Buffer, tag: string, data: Buffer): Buffer {
  const n = font.readUInt16BE(4);
  const head = Buffer.from(font.subarray(0, 12));
  head.writeUInt16BE(n + 1, 4);
  const records = Buffer.from(font.subarray(12, 12 + n * 16));
  for (let k = 0; k < n; k++) records.writeUInt32BE(records.readUInt32BE(k * 16 + 8) + 16, k * 16 + 8);
  const record = Buffer.alloc(16);
  record.write(tag, 0, 'latin1');
  record.writeUInt32BE(font.length + 16, 8);
  record.writeUInt32BE(data.length, 12);
  return Buffer.concat([head, records, record, font.subarray(12 + n * 16), data]);
}

/** `font` with its table records rewritten by `edit`, which may reorder, drop or change them (offsets stay absolute). */
function withRecords(
  font: Buffer,
  edit: (records: Array<{ tag: string; offset: number; length: number }>) => Array<{ tag: string; offset: number; length: number }>
): Buffer {
  const n = font.readUInt16BE(4);
  const records = edit(
    Array.from({ length: n }, (_, k) => ({
      tag: font.toString('latin1', 12 + k * 16, 16 + k * 16),
      offset: font.readUInt32BE(20 + k * 16),
      length: font.readUInt32BE(24 + k * 16)
    }))
  );
  // The directory keeps its size, so every offset still points where it did.
  const out = Buffer.from(font);
  out.writeUInt16BE(records.length, 4);
  out.fill(0, 12, 12 + n * 16);
  records.forEach((r, k) => {
    out.write(r.tag, 12 + k * 16, 'latin1');
    out.writeUInt32BE(r.offset, 20 + k * 16);
    out.writeUInt32BE(r.length, 24 + k * 16);
  });
  return out;
}

describe('sfntToWoff2', () => {
  it('keeps every table of a TrueType font as it is, glyf and loca null-transformed, in a file of the length it declares', async () => {
    // Taken before the conversion, and with the records listed backwards, so the tables are put in order by tag.
    const original = new Map([...sfntTables(TTF)].map(([tag, t]) => [tag, Buffer.from(t)]));
    const web = await sfntToWoff2(withRecords(TTF, (r) => r.reverse()));
    expect(web.toString('latin1', 0, 4)).toBe('wOF2');
    expect(web.readUInt32BE(8)).toBe(web.length);
    expect(web.length % 4).toBe(0);
    const { flavor, tags, tables, flags, totalSfntSize } = woff2Tables(web);
    expect(flavor).toBe(0x00010000);
    expect(tags).toEqual([...original.keys()].sort());
    for (const [tag, table] of original) if (tag !== 'head') expect(tables.get(tag)!.equals(table), tag).toBe(true);
    // The head table says the font went through a lossless conversion (bit 11), its stale checksum zeroed for the
    // browser to work out again, and is otherwise as it was.
    const head = tables.get('head')!;
    const was = original.get('head')!;
    expect(head.readUInt16BE(16)).toBe(was.readUInt16BE(16) | 0x0800);
    expect(head.readUInt32BE(8)).toBe(0);
    expect(
      Buffer.concat([head.subarray(0, 8), head.subarray(12, 16), head.subarray(18)]).equals(
        Buffer.concat([was.subarray(0, 8), was.subarray(12, 16), was.subarray(18)])
      )
    ).toBe(true);
    // Transform version 3 on glyf and loca (their null transform), 0 on the rest.
    tags.forEach((t, k) => expect(flags[k] >> 6, t).toBe(t === 'glyf' || t === 'loca' ? 3 : 0));
    expect(tags.indexOf('loca')).toBeGreaterThan(tags.indexOf('glyf'));
    expect(totalSfntSize).toBe(12 + 16 * tags.length + [...original.values()].reduce((s, t) => s + ((t.length + 3) & ~3), 0));
  });

  it('makes an OpenType (CFF) font a WOFF2 font of that flavour, and the same bytes each time', async () => {
    const web = await sfntToWoff2(OTF);
    expect(woff2Tables(web).flavor).toBe(0x4f54544f);
    expect(woff2Tables(web).tables.get('CFF ')!.equals(sfntTables(OTF).get('CFF ')!)).toBe(true);
    expect((await sfntToWoff2(OTF)).equals(web)).toBe(true);
  });

  it('reads back as the face the desktop file declares', async () => {
    await expect(fontInfo(await sfntToWoff2(TTF))).resolves.toEqual({
      family: 'Fixture Sans',
      weight: '700',
      style: 'normal',
      category: 'sans-serif'
    });
    await expect(fontInfo(await sfntToWoff2(OTF))).resolves.toEqual({
      family: 'Fixture Sans',
      weight: '700',
      style: 'normal',
      category: 'sans-serif'
    });
  });

  it('leaves out a digital signature, which would no longer match', async () => {
    const signed = withTable(TTF, 'DSIG', Buffer.from([0, 0, 0, 1, 0, 0, 0, 0]));
    const { tags } = woff2Tables(await sfntToWoff2(signed));
    expect(tags).not.toContain('DSIG');
    expect(tags).toEqual([...sfntTables(TTF).keys()].sort());
  });

  it('names a table WOFF2 has no index for by its own tag', async () => {
    const { tags, tables } = woff2Tables(await sfntToWoff2(withTable(TTF, 'ZZZZ', Buffer.from('custom table'))));
    expect(tags).toContain('ZZZZ');
    expect(tables.get('ZZZZ')!.toString()).toBe('custom table');
    const two = woff2Tables(await sfntToWoff2(withTable(withTable(TTF, 'ZZZZ', Buffer.from('one')), 'Zabc', Buffer.from('two'))));
    expect([two.tables.get('ZZZZ')!.toString(), two.tables.get('Zabc')!.toString()]).toEqual(['one', 'two']);
  });

  it('refuses a font that unpacks to over 100 times its web font version, which browsers would not load', async () => {
    await expect(sfntToWoff2(withTable(TTF, 'ZZZZ', Buffer.alloc(2 * 1024 * 1024)))).rejects.toThrow(
      /^it compresses so far that browsers would refuse its web font version/
    );
    // Well under the limit, a large blank table is no reason to refuse it.
    await expect(sfntToWoff2(withTable(TTF, 'ZZZZ', Buffer.alloc(8 * 1024)))).resolves.toBeInstanceOf(Buffer);
  });

  it('refuses a collection, a file that is no font, and one whose tables run past its end, saying which', async () => {
    const reason = (buf: Buffer) =>
      sfntToWoff2(buf).then(
        () => '',
        (e: Error) => (expect(e).toBeInstanceOf(DesktopFontError), e.message)
      );
    expect(await reason(Buffer.concat([Buffer.from('ttcf'), Buffer.alloc(40)]))).toMatch(/^it is a font collection/);
    expect(await reason(Buffer.from('just some text, not a font at all'))).toMatch(
      /^it is not a TrueType or OpenType font, although its name says it is/
    );
    expect(await reason(Buffer.alloc(0))).toMatch(/^the file is empty/);
    expect(await reason(TTF.subarray(0, 200))).toMatch(/^it is damaged/);
    const at = (tag: string) => sfntTables(TTF).get(tag)!;
    const offsetOf = (tag: string) => at(tag).byteOffset - TTF.byteOffset;
    // One table running past the end of the file, the rest whole.
    expect(await reason(withRecords(TTF, (r) => r.map((x) => (x.tag === 'post' ? { ...x, length: TTF.length } : x))))).toMatch(
      /^it is damaged/
    );
    // Two tables claiming the same bytes: copied out, they would be more than the file.
    expect(await reason(withRecords(TTF, (r) => r.map((x) => (x.tag === 'post' ? { ...x, offset: offsetOf('name') } : x))))).toMatch(
      /^it is damaged/
    );
    // A table inside the header and directory, an empty table, and the same table twice.
    expect(await reason(withRecords(TTF, (r) => r.map((x) => (x.tag === 'post' ? { ...x, offset: 4 } : x))))).toMatch(/^it is damaged/);
    expect(await reason(withRecords(TTF, (r) => r.map((x) => (x.tag === 'post' ? { ...x, length: 0 } : x))))).toMatch(/^it is damaged/);
    expect(await reason(withRecords(TTF, (r) => r.map((x) => (x.tag === 'post' ? { ...r.find((y) => y.tag === 'name')! } : x))))).toMatch(
      /^it is damaged/
    );
    // Without the head table, or with only half of a TrueType font's outlines.
    expect(await reason(withRecords(TTF, (r) => r.filter((x) => x.tag !== 'head')))).toMatch(
      /^it is missing font data browsers need \(head\)/
    );
    expect(await reason(withRecords(TTF, (r) => r.filter((x) => x.tag !== 'loca')))).toMatch(/^it is damaged/);
  });

  it('refuses a font missing data browsers require, naming it', async () => {
    const reason = (buf: Buffer) =>
      sfntToWoff2(buf).then(
        () => '',
        (e: Error) => e.message
      );
    expect(await reason(withRecords(TTF, (r) => r.filter((x) => x.tag !== 'maxp')))).toBe(
      'it is missing font data browsers need (maxp). Use a WOFF2 or WOFF version of it from the font’s maker.'
    );
    expect(await reason(withRecords(OTF, (r) => r.filter((x) => x.tag !== 'CFF ' && x.tag !== 'cmap')))).toBe(
      'it is missing font data browsers need (cmap, CFF). Use a WOFF2 or WOFF version of it from the font’s maker.'
    );
  });
});

describe('adding a TTF or OTF font (#1460)', () => {
  it('is offered by the font chooser and counted as a font', () => {
    // Collections are counted as fonts, to say why they can't be taken, but never offered.
    expect(FONT_EXTENSIONS).toEqual(['woff2', 'woff', 'ttf', 'otf']);
    for (const name of ['Brand.ttf', 'Brand.OTF', 'Family.ttc', 'Family.otc']) {
      expect(isAssetOfKind(name, 'font')).toBe(true);
      expect(isAssetOfKind(name, 'image')).toBe(false);
      expect(isAssetOfKind(name, 'document')).toBe(false);
    }
  });

  it('stores the WOFF2 web font made of the file, named for it, with the face it declares', async () => {
    for (const [name, data] of [
      ['Fixture Sans Bold.ttf', TTF],
      ['FixtureSans-Bold.otf', OTF]
    ] as const) {
      const project = temp();
      const { record, existing } = await importAsset(project, write(name, data), [], fence);
      expect(existing).toBe(false);
      expect(record).toMatchObject({
        kind: 'font',
        mime: 'font/woff2',
        originalName: name,
        font: { family: 'Fixture Sans', weight: '700', style: 'normal' }
      });
      expect(record.file).toMatch(/^static\/assets\/fixture-?sans-bold-[a-f0-9]{8}\.woff2$/);
      const stored = readFileSync(join(project, record.file));
      expect(stored.equals(await sfntToWoff2(data))).toBe(true);
      expect(record.bytes).toBe(stored.length);
      const hash = createHash('sha256').update(stored).digest('hex');
      expect(record.hash).toBe(hash);
      expect(record.file.endsWith(`-${hash.slice(0, 8)}.woff2`)).toBe(true);
    }
  });

  it('finds the same font already in the library when the same file is added again, and puts its file back from it', async () => {
    const project = temp();
    const source = write('Brand.ttf', TTF);
    const { record } = await importAsset(project, source, [], fence);
    const first = readFileSync(join(project, record.file));
    // The same font under another name is the same font; another face under the same name is not.
    expect(await importAsset(project, write('Copy of brand.ttf', TTF), [record], fence)).toMatchObject({
      existing: true,
      record: { id: record.id }
    });
    expect(await importAsset(project, write('Brand.ttf', OTF), [record], fence)).toMatchObject({ existing: false });
    rmSync(join(project, record.file));
    const located = await locateAssetFile(project, record, source, fence);
    expect(located).toEqual({ same: true, written: [record.file], failed: [] });
    expect(readFileSync(join(project, record.file)).equals(first)).toBe(true);
    await expect(locateAssetFile(project, record, write('Other.otf', OTF), fence)).rejects.toThrow(
      /^Other\.otf can't be used because it is not the file of /
    );
  });

  it('names what is wrong with a file it cannot take, never calling it not a font', async () => {
    const refused = (name: string, data: Buffer) =>
      importAsset(temp(), write(name, data), [], fence).then(
        () => '',
        (e: Error) => e.message
      );
    expect(await refused('Brand.ttf', Buffer.from('not really a font'))).toBe(
      'Brand.ttf was not imported because it is not a TrueType or OpenType font, although its name says it is. Choose the font file from the font’s download again.'
    );
    expect(await refused('Family.ttf', Buffer.concat([Buffer.from('ttcf'), Buffer.alloc(40)]))).toMatch(
      /^Family\.ttf was not imported because it is a font collection/
    );
    // A collection by its own name is a font too, and says what it is.
    for (const name of ['Family.ttc', 'Family.otc'])
      expect(await refused(name, Buffer.concat([Buffer.from('ttcf'), Buffer.alloc(40)]))).toMatch(
        new RegExp(`^${name.replace('.', '\\.')} was not imported because it is a font collection`)
      );
  });

  it('converts the very bytes a review held it to, and refuses a file that changed since', async () => {
    const source = write('Brand.otf', OTF);
    const fingerprint = createHash('sha256').update(OTF).digest('hex');
    const { record } = await importAsset(temp(), source, [], fence, { fingerprint });
    expect(record).toMatchObject({ mime: 'font/woff2', font: { family: 'Fixture Sans' } });
    writeFileSync(source, TTF);
    await expect(importAsset(temp(), source, [], fence, { fingerprint })).rejects.toThrow(
      'Brand.otf was not imported because it changed while it was being reviewed. Add it again.'
    );
  });

  it('takes a web font that was given a desktop font’s name as the web font it is', async () => {
    // Not one this app made: its own bytes are kept, not converted again.
    const web = Buffer.concat([await sfntToWoff2(withTable(TTF, 'ZZZZ', Buffer.from('renamed')))]);
    const project = temp();
    const { record } = await importAsset(project, write('Renamed.ttf', web), [], fence);
    expect(record).toMatchObject({ mime: 'font/woff2', hash: createHash('sha256').update(web).digest('hex') });
    expect(record.file).toMatch(/\.woff2$/);
    expect(readFileSync(join(project, record.file)).equals(web)).toBe(true);
  });
});

describe('converting and reading a desktop font in the media worker (#4282)', () => {
  afterEach(() => {
    inlineMedia.fail = false;
  });

  it('asks the worker for the web font and its face, and stores the bytes the conversion makes', async () => {
    inlineMedia.kinds.length = 0;
    const project = temp();
    const { record } = await importAsset(project, write('Brand.ttf', TTF), [], fence);
    expect(inlineMedia.kinds).toEqual(['woff2', 'font']);
    expect(readFileSync(join(project, record.file)).equals(await sfntToWoff2(TTF))).toBe(true);
    expect(record.font).toMatchObject({ family: 'Fixture Sans', weight: '700', style: 'normal' });
  });

  it('keeps the conversion’s own reasons word for word', async () => {
    const refused = (name: string, data: Buffer) =>
      importAsset(temp(), write(name, data), [], fence).then(
        () => '',
        (e: Error) => e.message
      );
    const reasonOf = (data: Buffer) =>
      sfntToWoff2(data).then(
        () => '',
        (e: Error) => e.message
      );
    for (const data of [
      Buffer.concat([Buffer.from('ttcf'), Buffer.alloc(40)]),
      TTF.subarray(0, 200),
      withRecords(TTF, (r) => r.filter((x) => x.tag !== 'maxp')),
      withTable(TTF, 'ZZZZ', Buffer.alloc(2 * 1024 * 1024))
    ])
      expect(await refused('Brand.ttf', data)).toBe(`Brand.ttf was not imported because ${await reasonOf(data)}`);
  });

  it('never converts or reads the font in the editor’s main process: a worker that fails refuses it, saying so', async () => {
    inlineMedia.fail = true;
    await expect(importAsset(temp(), write('Brand.ttf', TTF), [], fence)).rejects.toThrow(
      'Brand.ttf was not imported because it could not be converted to a web font. Try again.'
    );
    const web = await sfntToWoff2(TTF);
    await expect(importAsset(temp(), write('Brand.woff2', web), [], fence)).rejects.toThrow(
      /^Brand\.woff2 was not imported because it could not be read\. Try again\. Use a WOFF2 or WOFF web font\.$/
    );
  });
});
