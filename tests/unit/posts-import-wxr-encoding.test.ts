/**
 * A WordPress export is read in the encoding its byte order mark or XML declaration names (#5582): UTF-8, UTF-16 and
 * the single-byte charsets old WordPress sites write, from a file or from a ZIP file alike. An encoding the reader
 * doesn't know, or bytes that aren't what the export says, are named in the review rather than letters going missing.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { zipEntries } from '../../src/main/zip';
import { readWordPress } from '../../src/main/posts-import/wxr';
import { decodeXml } from '../../src/main/posts-import/xml-encoding';
import { identifyImport } from '../../src/main/import-kind';
import { wordpressStart } from '../../src/main/wordpress-start';
import { planPostImport } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tempDir = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-wxr-encoding-')));
  dirs.push(d);
  return d;
};

const TITLE = 'Café crème, déjà vu';
/** An export of one published post titled `title`, its declaration naming `encoding` (none when left out). */
const exportXml = (encoding?: string, title = TITLE) =>
  `<?xml version="1.0"${encoding ? ` encoding="${encoding}"` : ''}?>\n<rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><title>Studio</title><link>https://old.example</link><wp:base_blog_url>https://old.example</wp:base_blog_url><wp:wxr_version>1.2</wp:wxr_version><item><title>${title}</title><wp:post_id>7</wp:post_id><wp:post_type>post</wp:post_type><wp:status>publish</wp:status><wp:post_name>cafe</wp:post_name><wp:post_date>2019-03-01 10:00:00</wp:post_date><content:encoded><![CDATA[<p>${title}</p>]]></content:encoded></item></channel></rss>`;

const utf16be = (text: string) => {
  const le = Buffer.from(text, 'utf16le');
  return le.swap16();
};

const readFile = async (bytes: Buffer) => {
  const file = join(tempDir(), 'export.xml');
  writeFileSync(file, bytes);
  return readWordPress(file, {});
};
const readZip = async (bytes: Buffer) => {
  const file = join(tempDir(), 'site.zip');
  writeFileSync(file, await zipEntries([{ name: 'export.xml', data: bytes }]));
  return readWordPress(file, {}, undefined, undefined, false, undefined, undefined, undefined, { member: 'export.xml' });
};

describe.each([
  ['a file', readFile],
  ['a ZIP file', readZip]
])('a WordPress export read from %s (#5582)', (_, read) => {
  it('is read in the single-byte charset its declaration names', async () => {
    const source = await read(Buffer.from(exportXml('ISO-8859-1'), 'latin1'));
    expect(source.posts.map((p) => p.title)).toEqual([TITLE]);
    expect(source.readNote).toBeUndefined();
    // Each charset by its own table, not one for them all.
    // Byte 0xC6, written here as the Latin-1 letter it would be there.
    const cyrillic = await read(Buffer.from(exportXml('windows-1251', '\u00c6'), 'latin1'));
    expect(cyrillic.posts.map((p) => p.title)).toEqual(['Ж']);
  });

  it('is read as UTF-16 by its byte order mark, little- or big-endian', async () => {
    for (const bytes of [
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(exportXml('UTF-16'), 'utf16le')]),
      Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be(exportXml('UTF-16'))])
    ]) {
      const source = await read(bytes);
      expect(source.posts.map((p) => p.title)).toEqual([TITLE]);
      expect(source.readNote).toBeUndefined();
    }
  });

  it('is read as UTF-16 with no byte order mark, by how its declaration begins', async () => {
    for (const bytes of [Buffer.from(exportXml('UTF-16'), 'utf16le'), utf16be(exportXml('UTF-16'))]) {
      expect([bytes[0], bytes[1]]).not.toEqual([0xff, 0xfe]);
      const source = await read(bytes);
      expect(source.posts.map((p) => p.title)).toEqual([TITLE]);
      expect(source.readNote).toBeUndefined();
    }
  });

  it('is read as UTF-8 with its byte order mark, or with no declaration of its encoding', async () => {
    for (const bytes of [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(exportXml('UTF-8'))]), Buffer.from(exportXml())]) {
      const source = await read(bytes);
      expect(source.posts.map((p) => p.title)).toEqual([TITLE]);
      expect(source.readNote).toBeUndefined();
    }
  });

  it('says so when it is not UTF-8 as it says, rather than losing letters without a word', async () => {
    const source = await read(Buffer.from(exportXml('UTF-8'), 'latin1'));
    expect(source.posts.map((p) => p.title)).toEqual(['Caf\ufffd cr\ufffdme, d\ufffdj\ufffd vu']);
    expect(source.readNote).toBe(
      'Some of the export’s text isn’t written in UTF-8 as it says, so some of its letters may have come out wrong. Check the imported text.'
    );
  });

  it('says so when its declaration names an encoding no reader knows', async () => {
    const note =
      'The export says its text is written in “x-made-up-8”, an encoding SiteOrigin Builder can’t read, so it was read as UTF-8 and some of its letters may have come out wrong. Check the imported text, or export the site again from WordPress.';
    // Named whether its bytes happen to be UTF-8 or not: either way, they may not be what it says.
    for (const encoding of ['latin1', 'utf8', 'ascii'] as const) {
      const source = await read(Buffer.from(exportXml('x-made-up-8', encoding === 'ascii' ? 'Cafe' : TITLE), encoding));
      // Read as UTF-8: its letters whole when they are UTF-8's.
      expect(source.posts.map((p) => p.title)).toEqual([
        encoding === 'ascii' ? 'Cafe' : encoding === 'utf8' ? TITLE : 'Caf\ufffd cr\ufffdme, d\ufffdj\ufffd vu'
      ]);
      expect(source.readNote).toBe(note);
    }
  });

  it('says how its text was read when, read that way, it can’t be read at all', async () => {
    const broken = Buffer.from(exportXml('UTF-8').replace('</channel>', '</chanel>'), 'latin1');
    await expect(read(broken)).rejects.toThrow(
      /is not a WordPress export that can be read: .+ Some of the export’s text isn’t written in UTF-8 as it says/
    );
  });
});

describe('an XML document’s text, in the encoding it says it is written in (#5582)', () => {
  const xml = (decl: string, body: string, encoding: BufferEncoding = 'utf8') =>
    Buffer.from(`<?xml version="1.0"${decl}?><a>${body}</a>`, encoding);

  it('takes the byte order mark over the declaration, and says when they disagree', () => {
    // Latin-1's “Ä²” is UTF-8's “Ĳ” too: read as the mark says, it comes out whole but wrong, so it is named.
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), xml(' encoding="ISO-8859-1"', 'Volume \xc4\xb2', 'latin1')]);
    expect(decodeXml(bytes)).toEqual({
      text: '<?xml version="1.0" encoding="ISO-8859-1"?><a>Volume Ĳ</a>',
      note: 'The export says its text is written in “ISO-8859-1”, but it starts as text in UTF-8 does, so it was read as UTF-8 and some of its letters may have come out wrong. Check the imported text.'
    });
    // A UTF-16 document's declaration is read as UTF-16: one naming UTF-16 in either byte order agrees.
    for (const name of ['UTF-16', 'UTF-16BE'])
      expect(decodeXml(Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be(`<?xml version="1.0" encoding="${name}"?><a>Café</a>`)]))).toEqual(
        {
          text: `<?xml version="1.0" encoding="${name}"?><a>Café</a>`
        }
      );
    expect(decodeXml(Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>Café</a>', 'utf16le')).note).toMatch(
      /says its text is written in “ISO-8859-1”, but it starts as text in UTF-16 does/
    );
    // A name of UTF-16 in the other byte order disagrees.
    expect(decodeXml(Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be('<?xml version="1.0" encoding="UTF-16LE"?><a>Café</a>')]))).toEqual({
      text: '<?xml version="1.0" encoding="UTF-16LE"?><a>Café</a>',
      note: 'The export says its text is written in “UTF-16LE”, but it starts as text in UTF-16 does, so it was read as UTF-16 and some of its letters may have come out wrong. Check the imported text.'
    });
    // A name no decoder knows, under a byte order mark, is named too.
    expect(decodeXml(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), xml(' encoding="x-made-up-8"', 'Café')])).note).toMatch(
      /“x-made-up-8”, an encoding SiteOrigin Builder can’t read, so it was read as UTF-8/
    );
  });

  it('reads a declaration in single quotes, and any case of the name', () => {
    expect(decodeXml(xml(" encoding='iso-8859-1'", 'Café', 'latin1')).text).toContain('Café');
    expect(decodeXml(xml('\n\tencoding = "Windows-1252"\tstandalone="yes"', 'Caf\xe9 \x80', 'latin1')).text).toContain('Café €');
    // Its encoding however far the declaration's spaces push it, and never from inside another attribute's value.
    expect(decodeXml(xml(`${' '.repeat(600)} encoding="ISO-8859-1"`, 'Volume \xc4\xb2', 'latin1')).text).toContain('Volume Ä²');
    expect(decodeXml(xml(` bogus=" encoding='ISO-8859-1'" encoding="UTF-8"`, 'Café'))).toEqual({
      text: `<?xml version="1.0" bogus=" encoding='ISO-8859-1'" encoding="UTF-8"?><a>Café</a>`
    });
    // Only the declaration that starts the document: one in a comment after it says nothing.
    expect(
      decodeXml(Buffer.from('<?xml version="1.0"?><!-- <?xml version="1.0" encoding="ISO-8859-1"?> --><a>Café</a>', 'latin1')).note
    ).toMatch(/isn’t written in UTF-8,/);
  });

  it('reads bytes that plainly are not UTF-16 as UTF-8, whatever the declaration says, and says so', () => {
    for (const name of ['UTF-16', 'UTF-16LE', 'utf-16be', 'ucs-2'])
      expect(decodeXml(xml(` encoding="${name}"`, 'Café'))).toEqual({
        text: `<?xml version="1.0" encoding="${name}"?><a>Café</a>`,
        note: `The export says its text is written in “${name}”, but it starts as text in UTF-8 does, so it was read as UTF-8 and some of its letters may have come out wrong. Check the imported text.`
      });
  });

  it('names bytes that don’t fit the UTF-8 its byte order mark says, whatever the declaration says', () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), xml(' encoding="ISO-8859-1"', 'Café', 'latin1')]);
    const { text, note } = decodeXml(bytes);
    expect(text).toBe('<?xml version="1.0" encoding="ISO-8859-1"?><a>Caf\ufffd</a>');
    // Once, for what it says: its bytes then not fitting what they were read as follows from it.
    expect(note).toBe(
      'The export says its text is written in “ISO-8859-1”, but it starts as text in UTF-8 does, so it was read as UTF-8 and some of its letters may have come out wrong. Check the imported text.'
    );
    expect(decodeXml(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), xml('', 'Café', 'latin1')])).note).toMatch(
      /isn’t written in UTF-8 as it says/
    );
  });

  it('names bytes past ASCII in a document that says it is ASCII', () => {
    expect(decodeXml(xml(' encoding="US-ASCII"', 'Cafe'))).toEqual({ text: '<?xml version="1.0" encoding="US-ASCII"?><a>Cafe</a>' });
    expect(decodeXml(xml(' encoding="us-ascii"', 'Caf\x80', 'latin1'))).toEqual({
      text: '<?xml version="1.0" encoding="us-ascii"?><a>Caf€</a>',
      note: 'Some of the export’s text isn’t written in “us-ascii” as it says, so some of its letters may have come out wrong. Check the imported text.'
    });
  });

  it('names bytes that aren’t UTF-8 when no declaration says what they are', () => {
    const { text, note } = decodeXml(xml('', 'Café', 'latin1'));
    expect(text).toContain('Caf\ufffd');
    expect(note).toBe(
      'Some of the export’s text isn’t written in UTF-8, so some of its letters may have come out wrong. Check the imported text.'
    );
  });

  it('names UTF-16 cut off in the middle of a character', () => {
    const bytes = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('<?xml version="1.0"?><a>Café</a>', 'utf16le'),
      Buffer.from([0x41])
    ]);
    const { text, note } = decodeXml(bytes);
    expect(text).toBe('<?xml version="1.0"?><a>Café</a>\ufffd');
    expect(note).toMatch(/isn’t written in UTF-16 as it says/);
    // Half of a pair, in either byte order, with nothing cut off.
    for (const [bom, encode] of [
      [[0xff, 0xfe], (t: string) => Buffer.from(t, 'utf16le')],
      [[0xfe, 0xff], utf16be]
    ] as const) {
      const half = decodeXml(Buffer.concat([Buffer.from(bom), encode('<?xml version="1.0"?><a>\ud83d</a>')]));
      expect(half.text).toBe('<?xml version="1.0"?><a>\ufffd</a>');
      expect(half.note).toMatch(/isn’t written in UTF-16 as it says/);
    }
  });

  it('reads an unknown encoding’s bytes as UTF-8, and names it', () => {
    const { text, note } = decodeXml(xml(' encoding="x-mac-klingon"', 'Café'));
    expect(text).toContain('Café');
    expect(note).toMatch(/^The export says its text is written in “x-mac-klingon”, an encoding SiteOrigin Builder can’t read/);
  });
});

describe('a WordPress export not in UTF-8, before and after its review (#5582)', () => {
  it('keeps what the review says of its text when the review chooses again from the site it kept', async () => {
    const dir = tempDir();
    const file = join(dir, 'export.xml');
    writeFileSync(file, Buffer.from(exportXml('x-made-up-8'), 'latin1'));
    const keep = join(dir, 'site.bin');
    const first = await readWordPress(file, {}, undefined, undefined, false, undefined, undefined, { keep });
    rmSync(file);
    const again = await readWordPress(file, {}, undefined, undefined, false, undefined, undefined, {
      from: { file: keep, ...first.kept! }
    });
    expect(again.readNote).toBe(first.readNote);
    expect(again.readNote).toMatch(/x-made-up-8/);
  });

  it('gives it to the review, with where the posts come from', async () => {
    const state = createStarterState('business', 'Riverside Bakery', false);
    const source = await readFile(Buffer.from(exportXml('UTF-8'), 'latin1'));
    expect(source.readNote).toMatch(/isn’t written in UTF-8 as it says/);
    const preview = postImportPreview('r1', planPostImport(state, source, '2026-12-12'));
    expect(preview.readNote).toBe(source.readNote);
    const clean = await readFile(Buffer.from(exportXml('ISO-8859-1'), 'latin1'));
    expect(postImportPreview('r2', planPostImport(state, clean, '2026-12-12')).readNote).toBeUndefined();
  });

  it('is told for a WordPress export in UTF-16 with no byte order mark, loose or in a ZIP file', async () => {
    const dir = tempDir();
    const file = join(dir, 'export.xml');
    for (const bytes of [Buffer.from(exportXml('UTF-16'), 'utf16le'), utf16be(exportXml('UTF-16'))]) {
      writeFileSync(file, bytes);
      expect(await identifyImport(file)).toEqual({ kind: 'wordpress' });
      const zip = join(dir, 'site.zip');
      writeFileSync(zip, await zipEntries([{ name: 'export.xml', data: bytes }]));
      expect(await identifyImport(zip)).toMatchObject({ kind: 'wordpress', zip: { member: 'export.xml' } });
    }
  });

  it('reads no other file as UTF-16 with no byte order mark', async () => {
    const dir = tempDir();
    const feed = join(dir, 'feed.xml');
    writeFileSync(feed, Buffer.from('<?xml version="1.0"?><rss><channel><title>News</title></channel></rss>', 'utf16le'));
    expect(await identifyImport(feed)).toMatchObject({ kind: 'other', looks: expect.stringContaining('can’t be told') });
    const zip = join(dir, 'site.zip');
    const page = Buffer.from('<?xml version="1.0"?><html><body><h1>Home</h1></body></html>', 'utf16le');
    writeFileSync(
      zip,
      await zipEntries([
        { name: 'index.html', data: page },
        { name: 'about.html', data: page }
      ])
    );
    expect(await identifyImport(zip)).not.toMatchObject({ kind: 'static-site' });
  });

  it('names a new project after the site in the encoding its export says it is written in', async () => {
    const dir = tempDir();
    const file = join(dir, 'export.xml');
    writeFileSync(
      file,
      Buffer.from(exportXml('ISO-8859-1').replace('<title>Studio</title>', '<title>Pâtisserie Hélène</title>'), 'latin1')
    );
    expect((await wordpressStart(file))?.siteName).toBe('Pâtisserie Hélène');
    writeFileSync(file, Buffer.from(exportXml('UTF-16').replace('<title>Studio</title>', '<title>Pâtisserie Hélène</title>'), 'utf16le'));
    expect((await wordpressStart(file))?.siteName).toBe('Pâtisserie Hélène');
  });
});
