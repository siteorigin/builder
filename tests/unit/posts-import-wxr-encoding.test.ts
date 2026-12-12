/**
 * A WordPress export is read in the encoding its byte order mark or XML declaration names (#5582): UTF-8, UTF-16 and
 * the single-byte charsets old WordPress sites write, from a file or from a ZIP file alike. An encoding the reader
 * doesn't know, or bytes that aren't what the export says, are named in the review rather than letters going missing.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { zipEntries } from '../../src/main/zip';
import { readWordPress } from '../../src/main/posts-import/wxr';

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
const encodingNote = (skipped: readonly string[]) => skipped.filter((s) => /encoding|UTF-8|letters/i.test(s));

describe.each([
  ['a file', readFile],
  ['a ZIP file', readZip]
])('a WordPress export read from %s (#5582)', (_, read) => {
  it('is read in the single-byte charset its declaration names', async () => {
    const source = await read(Buffer.from(exportXml('ISO-8859-1'), 'latin1'));
    expect(source.posts.map((p) => p.title)).toEqual([TITLE]);
    expect(encodingNote(source.skipped)).toEqual([]);
  });

  it('is read as UTF-16 by its byte order mark, little- or big-endian', async () => {
    for (const bytes of [
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(exportXml('UTF-16'), 'utf16le')]),
      Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be(exportXml('UTF-16'))])
    ]) {
      const source = await read(bytes);
      expect(source.posts.map((p) => p.title)).toEqual([TITLE]);
      expect(encodingNote(source.skipped)).toEqual([]);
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
      expect(encodingNote(source.skipped)).toEqual([]);
    }
  });

  it('says so when it is not UTF-8 as it says, rather than losing letters without a word', async () => {
    const source = await read(Buffer.from(exportXml('UTF-8'), 'latin1'));
    expect(source.posts).toHaveLength(1);
    expect(encodingNote(source.skipped)).toHaveLength(1);
  });

  it('says so when its declaration names an encoding no reader knows', async () => {
    const source = await read(Buffer.from(exportXml('x-made-up-8'), 'latin1'));
    expect(source.posts).toHaveLength(1);
    expect(encodingNote(source.skipped)).toEqual([expect.stringContaining('x-made-up-8')]);
  });
});
