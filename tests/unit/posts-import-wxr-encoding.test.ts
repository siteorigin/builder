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
      const source = await read(bytes);
      expect(source.posts.map((p) => p.title)).toEqual([TITLE]);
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
    expect(source.posts).toHaveLength(1);
    expect(source.readNote).toMatch(/isn’t written in UTF-8 as it says/);
  });

  it('says so when its declaration names an encoding no reader knows', async () => {
    const source = await read(Buffer.from(exportXml('x-made-up-8'), 'latin1'));
    expect(source.posts).toHaveLength(1);
    expect(source.readNote).toMatch(/“x-made-up-8”, an encoding SiteOrigin Builder can’t read/);
  });
});

describe('an XML document’s text, in the encoding it says it is written in (#5582)', () => {
  const xml = (decl: string, body: string, encoding: BufferEncoding = 'utf8') =>
    Buffer.from(`<?xml version="1.0"${decl}?><a>${body}</a>`, encoding);

  it('takes the byte order mark over the declaration', () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), xml(' encoding="ISO-8859-1"', 'Café')]);
    expect(decodeXml(bytes)).toEqual({ text: '<?xml version="1.0" encoding="ISO-8859-1"?><a>Café</a>' });
  });

  it('reads a declaration in single quotes, and any case of the name', () => {
    expect(decodeXml(xml(" encoding='iso-8859-1'", 'Café', 'latin1')).text).toContain('Café');
    expect(decodeXml(xml(' standalone="yes" encoding = "Windows-1252"', 'Caf\xe9 \x80', 'latin1')).text).toContain('Café €');
  });

  it('reads bytes that plainly are not UTF-16 as UTF-8, whatever the declaration says', () => {
    expect(decodeXml(xml(' encoding="UTF-16"', 'Café'))).toEqual({ text: '<?xml version="1.0" encoding="UTF-16"?><a>Café</a>' });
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

  it('shows it in the review, with where the posts come from', async () => {
    const state = createStarterState('business', 'Riverside Bakery', false);
    const source = await readFile(Buffer.from(exportXml('UTF-8'), 'latin1'));
    const preview = postImportPreview('r1', planPostImport(state, source, '2026-12-12'));
    expect(preview.readNote).toBe(source.readNote);
    const clean = await readFile(Buffer.from(exportXml('ISO-8859-1'), 'latin1'));
    expect(postImportPreview('r2', planPostImport(state, clean, '2026-12-12')).readNote).toBeUndefined();
  });

  it('is told for a WordPress export in UTF-16 with no byte order mark, loose or in a ZIP file', async () => {
    const dir = tempDir();
    const file = join(dir, 'export.xml');
    writeFileSync(file, Buffer.from(exportXml('UTF-16'), 'utf16le'));
    expect(await identifyImport(file)).toEqual({ kind: 'wordpress' });
    const zip = join(dir, 'site.zip');
    writeFileSync(zip, await zipEntries([{ name: 'export.xml', data: utf16be(exportXml('UTF-16')) }]));
    expect(await identifyImport(zip)).toMatchObject({ kind: 'wordpress', zip: { member: 'export.xml' } });
  });

  it('names a new project after the site in the encoding its export says it is written in', async () => {
    const dir = tempDir();
    const file = join(dir, 'export.xml');
    writeFileSync(
      file,
      Buffer.from(exportXml('ISO-8859-1').replace('<title>Studio</title>', '<title>Pâtisserie Hélène</title>'), 'latin1')
    );
    expect((await wordpressStart(file))?.siteName).toBe('Pâtisserie Hélène');
  });
});
