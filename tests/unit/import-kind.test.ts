/**
 * Import tells what it was given from what it holds (#3695), never its name: a WordPress export saved under any name, a
 * folder of Markdown posts, a spreadsheet or JSON file of records, and, for anything else, what it looks like and what
 * to do with it instead (a project's ZIP file or folder is opened with Open Project).
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { zipDirectory, zipEntries } from '../../src/main/zip';
import { identifyImport, SNIFF_BYTES } from '../../src/main/import-kind';
import { siteFiles, wpress } from './fixtures/wpress';
import { WPRESS_HEADER } from '../../src/main/wpress';
import { promises as fsp } from 'node:fs';

const FIXTURES = resolve('tests/unit/fixtures/posts-import');
let dir: string;
const at = (...p: string[]) => join(dir, ...p);
const write = (name: string, data: string | Buffer) => {
  writeFileSync(at(name), data);
  return at(name);
};

/** `zip` (with no comment) as a ZIP64 writer lists it: its end record full of markers, its real list in a ZIP64 end record. */
const asZip64 = (zip: Buffer): Buffer => {
  const end = zip.length - 22;
  const count = zip.readUInt16LE(end + 10);
  const size = zip.readUInt32LE(end + 12);
  const offset = zip.readUInt32LE(end + 16);
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(BigInt(count), 24);
  record.writeBigUInt64LE(BigInt(count), 32);
  record.writeBigUInt64LE(BigInt(size), 40);
  record.writeBigUInt64LE(BigInt(offset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(end), 8);
  locator.writeUInt32LE(1, 16);
  const classic = Buffer.alloc(22);
  classic.writeUInt32LE(0x06054b50, 0);
  classic.writeUInt16LE(0xffff, 8);
  classic.writeUInt16LE(0xffff, 10);
  classic.writeUInt32LE(0xffffffff, 12);
  classic.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([zip.subarray(0, end), record, locator, classic]);
};

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-import-kind-')));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('identifyImport (#3695)', () => {
  it('knows a WordPress export by its contents, whatever it is called', async () => {
    expect(await identifyImport(join(FIXTURES, 'wordpress', 'export.xml'))).toEqual({ kind: 'wordpress' });
    copyFileSync(join(FIXTURES, 'wordpress', 'export.xml'), at('export.txt'));
    expect(await identifyImport(at('export.txt'))).toEqual({ kind: 'wordpress' });
    // Damaged or hostile ones too: the export's own reader says what is wrong with them.
    expect(await identifyImport(write('cut.xml', '<rss><channel><wp:wxr_version>1.2</wp:wxr_version><item><title>Cut off'))).toEqual({
      kind: 'wordpress'
    });
    expect(
      await identifyImport(
        write(
          'lol.xml',
          '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">]><rss><channel><wp:wxr_version>1.2</wp:wxr_version></channel></rss>'
        )
      )
    ).toEqual({ kind: 'wordpress' });
    // By its namespace alone, with a byte order mark and comments before it.
    expect(
      await identifyImport(
        write(
          'ns.xml',
          '﻿<?xml version="1.0"?>\n<!-- generator="WordPress/6.5" -->\n<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/"><channel>'
        )
      )
    ).toEqual({ kind: 'wordpress' });
  });

  it('reads any other folder for Markdown posts, but sends a project’s folder to Open Project', async () => {
    expect(await identifyImport(join(FIXTURES, 'markdown'))).toEqual({ kind: 'markdown' });
    mkdirSync(at('project'));
    writeFileSync(at('project', 'siteorigin.project.json'), '{"name":"Bakery"}');
    writeFileSync(at('project', 'notes.md'), '# Notes');
    expect(await identifyImport(at('project'), 'darwin')).toEqual({
      kind: 'other',
      looks: '“project” is a SiteOrigin Builder project folder.',
      instead: 'To open it, choose File › Open Project…'
    });
    expect(await identifyImport(at('project'), 'win32')).toMatchObject({ instead: 'To open it, choose File › Open Project Folder…' });
  });

  it('knows a plain static HTML website folder by its index page, never as a Markdown folder (#4562)', async () => {
    mkdirSync(at('plain-site', 'css'), { recursive: true });
    mkdirSync(at('plain-site', 'images'), { recursive: true });
    writeFileSync(at('plain-site', 'index.html'), '<!DOCTYPE html><html><head><title>Bakery</title></head><body><h1>Hi</h1></body></html>');
    writeFileSync(at('plain-site', 'about.html'), '<!DOCTYPE html><html><body><p>About</p></body></html>');
    writeFileSync(at('plain-site', 'css', 'style.css'), 'body { color: red; }');
    writeFileSync(at('plain-site', 'images', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    // A README beside the pages is the site's notes, not a post.
    writeFileSync(at('plain-site', 'README.md'), '# Notes');
    expect(await identifyImport(at('plain-site'))).toEqual({ kind: 'static-site' });
    // An index page in any case, or as .htm.
    mkdirSync(at('htm-site'));
    writeFileSync(at('htm-site', 'INDEX.HTM'), '<html><body>Hi</body></html>');
    expect(await identifyImport(at('htm-site'))).toEqual({ kind: 'static-site' });
    // A site generator's source keeps its index page as a template beside its posts: still read for Markdown posts.
    mkdirSync(at('jekyll', '_posts'), { recursive: true });
    writeFileSync(at('jekyll', 'index.html'), '---\nlayout: home\n---\n');
    writeFileSync(at('jekyll', '_config.yml'), 'title: Blog\n');
    writeFileSync(at('jekyll', '_posts', '2020-01-01-hello.md'), '# Hello');
    expect(await identifyImport(at('jekyll'))).toEqual({ kind: 'markdown' });
    // Each sign apart: a home page written as a template (front matter) alone, a generator's settings alone, Markdown
    // posts at the top alone, and Hugo's older settings name, in JSON, beside its content folder.
    mkdirSync(at('front-matter'));
    writeFileSync(at('front-matter', 'index.html'), '\uFEFF+++\ntitle = "Home"\n+++\n<p>Hi</p>');
    expect(await identifyImport(at('front-matter'))).toEqual({ kind: 'markdown' });
    mkdirSync(at('eleventy'));
    writeFileSync(at('eleventy', 'index.html'), '<html><body>Hi</body></html>');
    writeFileSync(at('eleventy', 'eleventy.config.js'), 'export default {};');
    expect(await identifyImport(at('eleventy'))).toEqual({ kind: 'markdown' });
    mkdirSync(at('posts-beside'));
    writeFileSync(at('posts-beside', 'index.html'), '<html><body>Hi</body></html>');
    writeFileSync(at('posts-beside', 'hello.md'), '# Hello');
    expect(await identifyImport(at('posts-beside'))).toEqual({ kind: 'markdown' });
    mkdirSync(at('hugo-json', 'content', 'posts'), { recursive: true });
    writeFileSync(at('hugo-json', 'index.html'), '<html><body>Hi</body></html>');
    writeFileSync(at('hugo-json', 'config.json'), '{"title":"Blog"}');
    expect(await identifyImport(at('hugo-json'))).toEqual({ kind: 'markdown' });
    // Pages without an index page at the top are no site's home: read as before.
    mkdirSync(at('no-index'));
    writeFileSync(at('no-index', 'about.html'), '<html><body>About</body></html>');
    expect(await identifyImport(at('no-index'))).toEqual({ kind: 'markdown' });
  });

  it('knows a plain website packed in a ZIP file, a Webflow code export, at its top or in its one folder (#5391)', async () => {
    const page = (title: string) =>
      Buffer.from(`<!DOCTYPE html><html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`);
    const webflow = [
      { name: 'index.html', data: page('Bakery') },
      { name: 'about.html', data: page('About') },
      { name: 'css/normalize.css', data: Buffer.from('html{}') },
      { name: 'css/bakery.webflow.css', data: Buffer.from('body{}') },
      { name: 'js/webflow.js', data: Buffer.from('') },
      { name: 'images/logo.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }
    ];
    const top = write('bakery.webflow.zip', await zipEntries(webflow));
    const stamp = expect.any(String);
    expect(await identifyImport(top)).toEqual({ kind: 'static-site', zip: { root: '', stamp } });
    // Compressed as a folder, with the system's clutter beside it.
    const wrapped = write(
      'wrapped.zip',
      await zipEntries([
        ...webflow.map((f) => ({ ...f, name: `bakery/${f.name}` })),
        { name: '__MACOSX/bakery/._index.html', data: Buffer.from('x') }
      ])
    );
    expect(await identifyImport(wrapped)).toEqual({ kind: 'static-site', zip: { root: 'bakery/', stamp } });
    // A site generator's source, or a home page written as a template, is no website: named by what it holds.
    const jekyll = write(
      'jekyll.zip',
      await zipEntries([
        { name: 'index.html', data: Buffer.from('---\nlayout: home\n---\n') },
        { name: '_config.yml', data: Buffer.from('title: Blog\n') }
      ])
    );
    expect(await identifyImport(jekyll)).toMatchObject({ kind: 'other', looks: expect.stringMatching(/^“jekyll\.zip” is a ZIP file of/) });
    const template = write(
      'template.zip',
      await zipEntries([{ name: 'index.html', data: Buffer.from('---\ntitle: Home\n---\n<p>Hi</p>') }])
    );
    expect(await identifyImport(template)).toMatchObject({ kind: 'other' });
    // Pages with no home page at the top, or deeper than the one folder, are no website either.
    const deep = write('deep.zip', await zipEntries(webflow.map((f) => ({ ...f, name: `a/b/${f.name}` }))));
    expect(await identifyImport(deep)).toMatchObject({ kind: 'other' });
    // An empty folder beside its one folder holds nothing that is extracted.
    const beside = write('beside.zip', await zipEntries(webflow.map((f) => ({ ...f, name: `bakery/${f.name}` }))));
    const withEmpty = await zipEntries([
      ...webflow.map((f) => ({ ...f, name: `bakery/${f.name}` })),
      { name: 'empty/', data: Buffer.alloc(0) }
    ]);
    expect(await identifyImport(beside)).toEqual({ kind: 'static-site', zip: { root: 'bakery/', stamp } });
    expect(await identifyImport(write('with-empty.zip', withEmpty))).toEqual({ kind: 'static-site', zip: { root: 'bakery/', stamp } });
    // An empty home page is no website's.
    const blank = write(
      'blank.zip',
      await zipEntries([
        { name: 'index.html', data: Buffer.alloc(0) },
        { name: 'menu.pdf', data: Buffer.from('%PDF-1.4') }
      ])
    );
    expect(await identifyImport(blank)).toMatchObject({ kind: 'other' });
    // A WordPress export beside the pages is what the ZIP file was made for, and so are several, imported one at a time.
    const wxr = Buffer.from(
      '<?xml version="1.0"?><rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/"><channel><wp:wxr_version>1.2</wp:wxr_version></channel></rss>'
    );
    const oneExport = write('one-export.zip', await zipEntries([...webflow, { name: 'export.xml', data: wxr }]));
    expect(await identifyImport(oneExport)).toEqual({ kind: 'wordpress', zip: { member: 'export.xml', stamp } });
    const threeExports = write(
      'three-exports.zip',
      await zipEntries([...webflow, ...['a', 'b', 'c'].map((n) => ({ name: `${n}.xml`, data: wxr }))])
    );
    expect(await identifyImport(threeExports)).toMatchObject({ kind: 'other', looks: '“three-exports.zip” holds 3 WordPress exports.' });
    const twoExports = write(
      'two-exports.zip',
      await zipEntries([...webflow, ...['a', 'b'].map((n) => ({ name: `${n}.xml`, data: wxr }))])
    );
    expect(await identifyImport(twoExports)).toMatchObject({ kind: 'other', looks: '“two-exports.zip” holds 2 WordPress exports.' });
    // A folder or file named as Builder's scripts are, holding none, is a hand-made site's.
    const appless = write('appless.zip', await zipEntries([...webflow, { name: '_app/', data: Buffer.alloc(0) }]));
    expect(await identifyImport(appless)).toEqual({ kind: 'static-site', zip: { root: '', stamp } });
    const appFile = write('app-file.zip', await zipEntries([...webflow, { name: '_app', data: Buffer.from('notes') }]));
    expect(await identifyImport(appFile)).toEqual({ kind: 'static-site', zip: { root: '', stamp } });
    // A website SiteOrigin Builder exported, in its folder with an empty one beside it, is still no hand-made one.
    const builder = write(
      'builder.zip',
      await zipEntries([
        { name: 'site/index.html', data: page('Bakery') },
        { name: 'site/_app/immutable/start.js', data: Buffer.from('') },
        { name: 'empty/', data: Buffer.alloc(0) }
      ])
    );
    expect(await identifyImport(builder)).toMatchObject({ kind: 'other' });
    const loose = write('loose.zip', await zipEntries([{ name: 'about.html', data: page('About') }]));
    expect(await identifyImport(loose)).toMatchObject({
      kind: 'other',
      looks: '“loose.zip” is a ZIP file of 1 web page, with no WordPress export.'
    });
  });

  it('knows a spreadsheet and a JSON file of records by their contents', async () => {
    expect(await identifyImport(write('courses.csv', 'title,code\nBotany,B-1\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('courses.txt', 'title;code\nBotany;B-1\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('courses.tsv', 'title\tcode\nBotany\tB-1\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('titles.csv', 'Title\nBotany\n'))).toEqual({ kind: 'records', format: 'csv' });
    // A spreadsheet's Unicode text: UTF-16, as its byte order mark says.
    expect(
      await identifyImport(
        write('unicode.csv', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('title\tcode\nKōwhai\tK-1\n', 'utf16le')]))
      )
    ).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('courses.json', '[{"title":"Clay"}]'))).toEqual({ kind: 'records', format: 'json' });
    // Named as something else, it is still what it holds.
    expect(await identifyImport(write('records.csv', ' {"courses":[{"title":"Clay"}]}'))).toEqual({ kind: 'records', format: 'json' });
    // Prose is not a spreadsheet, though a later line of it has a comma.
    expect(await identifyImport(write('readme.txt', 'Read me first\nThis folder, and all in it, holds the site.\n'))).toEqual({
      kind: 'other',
      looks: '“readme.txt” looks like a file of plain text.'
    });
    // Nor is a first line with a comma in it, when the next line is not a row of as many.
    expect(await identifyImport(write('note.txt', 'Hello, this is a note.\nPlease read it before continuing.\n'))).toEqual({
      kind: 'other',
      looks: '“note.txt” looks like a file of plain text.'
    });
    // Nor is a single line with a comma in it: a header alone names its columns, which a sentence does not.
    expect(await identifyImport(write('hours.txt', 'Open Tuesday to Sunday, 7am to 3pm.\n'))).toEqual({
      kind: 'other',
      looks: '“hours.txt” looks like a file of plain text.'
    });
    expect(await identifyImport(write('header.txt', 'title,code\n'))).toEqual({ kind: 'records', format: 'csv' });
    // A row that starts as SQL does is still a spreadsheet's row.
    expect(await identifyImport(write('exercises.csv', 'title,notes\nCreate table,Workshop exercise\n'))).toEqual({
      kind: 'records',
      format: 'csv'
    });
    // A row with its last cells left off, under a header naming a title.
    expect(await identifyImport(write('ragged.txt', 'title,code\r\nBotany\r\n'))).toEqual({ kind: 'records', format: 'csv' });
    // Prose that opens with a column's word is still prose.
    expect(await identifyImport(write('name.txt', 'Name, if you have one\nWrite it here\n'))).toMatchObject({
      looks: '“name.txt” looks like a file of plain text.'
    });
    expect(await identifyImport(write('reply.txt', 'Name, is that right?\nPlease reply.\n'))).toMatchObject({
      looks: '“reply.txt” looks like a file of plain text.'
    });
    // A spreadsheet's first column may be named as a database setting or statement is, and a column may name a currency.
    expect(await identifyImport(write('settings.csv', 'SET client_encoding,Notes\nUTF-8,Default\n'))).toEqual({
      kind: 'records',
      format: 'csv'
    });
    expect(await identifyImport(write('pragmatics.csv', 'Pragmatics,Notes\nSyntax,Introductory\n'))).toEqual({
      kind: 'records',
      format: 'csv'
    });
    expect(await identifyImport(write('pragma.csv', 'Pragma,Notes\nCache,Enabled\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('prices.txt', 'Title,Price ($)\nBotany\n'))).toEqual({ kind: 'records', format: 'csv' });
    // One column its contents can't tell from text: a spreadsheet's name says so, and the records import reads it.
    expect(await identifyImport(write('emails.csv', 'Email\nada@example.test\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('emails.txt', 'Email\nada@example.test\n'))).toEqual({
      kind: 'other',
      looks: '“emails.txt” looks like a file of plain text.'
    });
    // Brackets that start text are not JSON.
    expect(await identifyImport(write('intro.txt', '[Introduction]\nWelcome to the site.\n'))).toMatchObject({
      kind: 'other',
      looks: '“intro.txt” looks like a file of plain text.'
    });
    // An array of records is records, whatever it is called.
    expect(await identifyImport(write('siteorigin.project.json', '[{"title":"Clay"}]'))).toEqual({ kind: 'records', format: 'json' });
  });

  it('names a project’s ZIP file and points to Open Project, and tells other archives apart', async () => {
    mkdirSync(at('zips', 'project'), { recursive: true });
    writeFileSync(at('zips', 'project', 'siteorigin.project.json'), '{"name":"Bakery"}');
    await zipDirectory(at('zips', 'project'), at('bakery.zip'));
    expect(await identifyImport(at('bakery.zip'))).toEqual({
      kind: 'other',
      looks: '“bakery.zip” is a SiteOrigin Builder project ZIP file.',
      instead: 'To open it, choose File › Open Project….'
    });
    copyFileSync(at('bakery.zip'), at('bakery.bin'));
    expect(await identifyImport(at('bakery.bin'))).toMatchObject({
      instead: 'To open it, choose File › Open Project…. Rename it to end in .zip first.'
    });
    mkdirSync(at('zips', 'site', '_app'), { recursive: true });
    writeFileSync(at('zips', 'site', 'index.html'), '<!doctype html>');
    writeFileSync(at('zips', 'site', '_app', 'app.js'), '');
    await zipDirectory(at('zips', 'site'), at('site.zip'));
    expect(await identifyImport(at('site.zip'))).toMatchObject({
      looks: '“site.zip” holds a finished website, which can’t be edited or imported.'
    });
    mkdirSync(at('zips', 'book', 'xl'), { recursive: true });
    writeFileSync(at('zips', 'book', '[Content_Types].xml'), '<Types/>');
    writeFileSync(at('zips', 'book', 'xl', 'workbook.xml'), '<workbook/>');
    await zipDirectory(at('zips', 'book'), at('courses.xlsx'));
    expect(await identifyImport(at('courses.xlsx'))).toEqual({
      kind: 'other',
      looks: '“courses.xlsx” looks like an Excel workbook.',
      instead: 'In the spreadsheet, save it as “CSV UTF-8”, then import that file.'
    });
    mkdirSync(at('zips', 'misc'));
    writeFileSync(at('zips', 'misc', 'export.xml'), '<rss/>');
    await zipDirectory(at('zips', 'misc'), at('misc.zip'));
    expect(await identifyImport(at('misc.zip'))).toEqual({
      kind: 'other',
      looks: '“misc.zip” is a ZIP file of 1 XML file, with no WordPress export.',
      instead: 'Import takes a ZIP file that holds a WordPress export (Tools → Export), with the site’s uploads folder for its pictures.'
    });
    expect(await identifyImport(write('broken.zip', Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(40)])))).toEqual({
      kind: 'other',
      looks: '“broken.zip” is a ZIP file that is damaged or incomplete.',
      instead: 'Download or copy it again, then try again.',
      damaged: true
    });
    // An archive listed by its ZIP64 end record is whole, though not one a project opens from: what it holds is named.
    expect(await identifyImport(write('large.zip', asZip64(readFileSync(at('misc.zip')))))).toEqual({
      kind: 'other',
      looks: '“large.zip” is a ZIP file of 1 XML file, with no WordPress export.',
      instead: 'Import takes a ZIP file that holds a WordPress export (Tools → Export), with the site’s uploads folder for its pictures.'
    });
  });

  describe('a WordPress export packed in a ZIP file with its uploads (#3702)', () => {
    const wxr = readFileSync(join(FIXTURES, 'wordpress', 'export.xml'));
    const zip = async (name: string, entries: Array<[string, string | Buffer]>) =>
      write(name, await zipEntries(entries.map(([n, d]) => ({ name: n, data: Buffer.from(d) }))));
    /** `zip` with its first member marked encrypted, in its local header and the central directory. */
    const encryptFirst = (z: Buffer) => {
      const central = z.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
      z.writeUInt16LE(z.readUInt16LE(central + 8) | 1, central + 8);
      z.writeUInt16LE(z.readUInt16LE(6) | 1, 6);
      return z;
    };
    const TAKES =
      'Import takes a ZIP file that holds a WordPress export (Tools → Export), with the site’s uploads folder for its pictures.';

    it('knows the export at its top or inside its one folder by its contents, whatever the ZIP file or the export is called', async () => {
      expect(
        await identifyImport(
          await zip('top.zip', [
            ['export.xml', wxr],
            ['uploads/2019/03/snow.jpg', 'jpg'],
            ['notes.xml', '<notes/>']
          ])
        )
      ).toEqual({ kind: 'wordpress', zip: { member: 'export.xml', stamp: expect.any(String) } });
      expect(
        await identifyImport(
          await zip('wrapped.bin', [
            ['riverside/riverside.WordPress.2024-01-01.xml', wxr],
            ['riverside/wp-content/uploads/2019/03/snow.jpg', 'jpg'],
            ['__MACOSX/riverside/._export.xml', wxr]
          ])
        )
      ).toEqual({
        kind: 'wordpress',
        zip: { member: 'riverside/riverside.WordPress.2024-01-01.xml', stamp: expect.any(String) }
      });
      // Listed by its ZIP64 end record, as a large archive is.
      expect(await identifyImport(write('large-wp.zip', asZip64(readFileSync(at('top.zip')))))).toEqual({
        kind: 'wordpress',
        zip: { member: 'export.xml', stamp: expect.any(String) }
      });
      // Renamed, it is still known by its start; deeper than one folder, it is not the site's export.
      expect(
        await identifyImport(
          await zip('renamed.zip', [
            ['backup/riverside.txt', wxr],
            ['backup/uploads/2019/03/snow.jpg', 'jpg']
          ])
        )
      ).toMatchObject({ kind: 'wordpress', zip: { member: 'backup/riverside.txt' } });
      expect(await identifyImport(await zip('deep.zip', [['a/b/export.xml', wxr]]))).toMatchObject({
        kind: 'other',
        looks: '“deep.zip” is a ZIP file of 1 XML file, with no WordPress export.'
      });
    });

    it('names a large project’s ZIP file, which only the reader of large archives lists, as a project', async () => {
      expect(
        await identifyImport(
          write(
            'project64.zip',
            asZip64(
              await zipEntries([
                { name: 'siteorigin.project.json', data: Buffer.from('{}') },
                { name: 'export.xml', data: wxr }
              ])
            )
          )
        )
      ).toMatchObject({
        looks: '“project64.zip” is a SiteOrigin Builder project ZIP file.'
      });
    });

    it('names a ZIP file of several exports, and one whose export can’t be read', async () => {
      expect(
        await identifyImport(
          await zip('parts.zip', [
            ['site-1.xml', wxr],
            ['site-2.xml', wxr]
          ])
        )
      ).toEqual({
        kind: 'other',
        looks: '“parts.zip” holds 2 WordPress exports.',
        instead:
          'Import them one at a time: put each in a ZIP file of its own with the site’s uploads folder, or extract the ZIP file and choose each export.'
      });
      const locked = await zipEntries([{ name: 'export.xml', data: wxr }]);
      // Its general purpose flag says it is encrypted, in the central directory and the local header.
      const central = locked.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
      locked.writeUInt16LE(locked.readUInt16LE(central + 8) | 1, central + 8);
      locked.writeUInt16LE(locked.readUInt16LE(6) | 1, 6);
      expect(await identifyImport(write('locked.zip', locked))).toEqual({
        kind: 'other',
        looks: '“locked.zip” holds “export.xml”, which is protected by a password, so it can’t be read.',
        instead: 'If it is a WordPress export, make the ZIP file again without a password, or extract it and import the export.'
      });
      // Compressed in a way that can't be read: method 14 (LZMA) in both headers.
      const lzma = await zipEntries([{ name: 'export.xml', data: wxr }]);
      lzma.writeUInt16LE(14, central + 10);
      lzma.writeUInt16LE(14, 8);
      expect(await identifyImport(write('lzma.zip', lzma))).toMatchObject({
        looks: '“lzma.zip” holds “export.xml”, which is compressed in a way SiteOrigin Builder can’t read.'
      });
      // Damaged: its bytes no longer what the ZIP file says they are.
      const damaged = await zipEntries([{ name: 'export.xml', data: Buffer.from(wxr.subarray(0, 4000)) }]);
      const at = damaged.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
      damaged.writeUInt32LE((damaged.readUInt32LE(at + 16) ^ 1) >>> 0, at + 16);
      damaged.writeUInt32LE((damaged.readUInt32LE(14) ^ 1) >>> 0, 14);
      expect(await identifyImport(write('damaged.zip', damaged))).toMatchObject({
        looks: '“damaged.zip” holds “export.xml”, which is damaged in the ZIP file, so it can’t be read.'
      });
      // An export past the most files read to find one is not said to be missing.
      // (The ZIP file lists its files by name: the notes come before the export.)
      const many = Array.from({ length: 51 }, (_, i): [string, string] => [`a-notes-${i}.xml`, '<notes/>']);
      expect(await identifyImport(await zip('many.zip', [...many, ['export.xml', wxr]]))).toMatchObject({
        looks: '“many.zip” holds too many XML files at its top for a WordPress export to be found among them.'
      });
      // Whatever the first of them are: an unreadable one is not taken for the reason.
      expect(
        await identifyImport(
          write(
            'many-locked.zip',
            encryptFirst(
              await zipEntries([...many.map(([n, d]) => ({ name: n, data: Buffer.from(d) })), { name: 'export.xml', data: wxr }])
            )
          )
        )
      ).toMatchObject({
        looks: '“many-locked.zip” holds too many XML files at its top for a WordPress export to be found among them.'
      });
      // Other files too many to read are not said to hold no export.
      const texts = Array.from({ length: 51 }, (_, i): [string, string] => [`note-${i}.txt`, 'x']);
      expect(await identifyImport(await zip('notes.zip', texts))).toMatchObject({ looks: '“notes.zip” is a ZIP file of 51 files.' });
      // A note that quotes an export's tags in a comment is not one either.
      expect(
        await identifyImport(
          await zip('note.zip', [
            ['export.txt', wxr],
            ['readme.txt', '<!-- <rss> <wp:wxr_version>1.2</wp:wxr_version> -->\n<p>Notes</p>']
          ])
        )
      ).toMatchObject({ kind: 'wordpress', zip: { member: 'export.txt' } });
      // A file that only quotes an export's tags is not one, and a renamed file is read only when no XML file is an export.
      expect(
        await identifyImport(
          await zip('readme.zip', [
            ['export.xml', wxr],
            ['readme.txt', 'Exports start with <rss> and <wp:wxr_version>1.2</wp:wxr_version>.'],
            ['copy.dat', wxr]
          ])
        )
      ).toMatchObject({ kind: 'wordpress', zip: { member: 'export.xml' } });
    });

    it('names what any other ZIP file holds', async () => {
      expect(
        await identifyImport(
          await zip('photos.zip', [
            ['a.jpg', 'x'],
            ['b.PNG', 'x'],
            ['c.webp', 'x'],
            ['menu.pdf', 'x'],
            ['readme.txt', 'x']
          ])
        )
      ).toEqual({
        kind: 'other',
        looks: '“photos.zip” is a ZIP file of 3 pictures, 1 PDF document and 1 other file, with no WordPress export.',
        instead: TAKES
      });
      expect(
        await identifyImport(
          await zip('blog.zip', [
            ['posts/one.md', '# One'],
            ['posts/two.md', '# Two'],
            ['posts/pic.jpg', 'x']
          ])
        )
      ).toEqual({
        kind: 'other',
        looks: '“blog.zip” is a ZIP file of 2 Markdown files and 1 picture, with no WordPress export.',
        instead: 'Markdown posts come in as a folder: extract the ZIP file, then choose the folder that holds them.'
      });
      expect(
        await identifyImport(
          await zip('dump.zip', [
            ['site.sql', 'x'],
            ['a', 'x'],
            ['b', 'x']
          ])
        )
      ).toMatchObject({ looks: '“dump.zip” is a ZIP file of 1 database dump and 2 other files, with no WordPress export.' });
      expect(await identifyImport(await zip('stuff.zip', [['a', 'x']]))).toMatchObject({
        looks: '“stuff.zip” is a ZIP file of 1 file, with no WordPress export.'
      });
      expect(
        await identifyImport(
          await zip('clutter.zip', [
            ['.DS_Store', 'x'],
            ['posts/', '']
          ])
        )
      ).toEqual({ kind: 'other', looks: '“clutter.zip” holds no files.', instead: TAKES });
      expect(await identifyImport(write('empty.zip', await zipEntries([])))).toEqual({
        kind: 'other',
        looks: '“empty.zip” is an empty ZIP file.',
        instead: TAKES
      });
    });
  });

  it('knows an All-in-One WP Migration backup by its first member, whatever it is called (#3703)', async () => {
    // What the very file was when it was looked at, for its reads to read only that one.
    const WPRESS = { kind: 'wordpress', backup: { format: 'wpress', stamp: expect.stringMatching(/^\d+:\d+:\d+:\d+:\d+$/) } };
    const backup = wpress(siteFiles({ '2019/03/loaf.jpg': Buffer.from('loaf') }));
    expect(await identifyImport(write('riverside-20240101-120000-abc123.wpress', backup))).toEqual(WPRESS);
    expect(await identifyImport(write('site-backup.bin', backup))).toEqual(WPRESS);
    // An older backup's end-of-file block, all NULs, closes it as well.
    expect(await identifyImport(write('older.wpress', wpress(siteFiles({}), { version: 'v1' })))).toEqual(WPRESS);
    // Cut short, it is refused here, before a project is made for it (#4106): it doesn't end in its end-of-file block.
    const DAMAGED = {
      kind: 'other',
      looks: '“cut.wpress” is an All-in-One WP Migration backup that is damaged or incomplete.',
      instead: 'Download or copy it again, then try again.',
      damaged: true
    };
    expect(await identifyImport(write('cut.wpress', backup.subarray(0, 5000)))).toEqual(DAMAGED);
    expect(await identifyImport(write('cut.wpress', backup.subarray(0, backup.length - 1)))).toEqual(DAMAGED);
    // Cut just after a member, with no end-of-file block after it.
    expect(await identifyImport(write('cut.wpress', backup.subarray(0, backup.length - WPRESS_HEADER)))).toEqual(DAMAGED);
    // With something after its end-of-file block, or an end-of-file block that says another size came before it.
    expect(await identifyImport(write('cut.wpress', Buffer.concat([backup, Buffer.from('x')])))).toEqual(DAMAGED);
    const wrongSize = Buffer.from(backup);
    const eof = wrongSize.length - WPRESS_HEADER;
    if (wrongSize[eof + 255] !== 0) {
      // A newer backup's end-of-file block says the size before it: one off, it is not this file's.
      const said = Number(
        wrongSize
          .subarray(eof + 255, eof + 269)
          .toString('latin1')
          .replace(/\0+$/, '')
      );
      wrongSize.fill(0, eof + 255, eof + 269).write(String(said - 1), eof + 255, 'latin1');
      expect(await identifyImport(write('cut.wpress', wrongSize))).toEqual(DAMAGED);
    }
    // Encrypted, it is still one: its reader says it can't be imported, and why.
    const encrypted = wpress(siteFiles({}, {}, { Encrypted: true, EncryptedSignature: 'x' }));
    expect(await identifyImport(write('locked.bin', encrypted))).toEqual(WPRESS);
    // Told by its first header and its end-of-file block alone: nothing in between is read.
    const probe = await fsp.open(at('locked.bin'));
    const proto = Object.getPrototypeOf(probe) as { read: (...a: unknown[]) => Promise<{ bytesRead: number }> };
    await probe.close();
    const real = proto.read;
    const reads: [number, number][] = [];
    const spy = vi.spyOn(proto, 'read').mockImplementation(async function (this: unknown, ...a: unknown[]) {
      const r = await real.apply(this, a);
      if (r.bytesRead) reads.push([Number(a[3] ?? 0), Number(a[3] ?? 0) + r.bytesRead]);
      return r;
    });
    try {
      expect(await identifyImport(at('locked.bin'))).toEqual(WPRESS);
    } finally {
      spy.mockRestore();
    }
    const size = encrypted.length;
    expect(reads.every(([from, to]) => to <= WPRESS_HEADER || from >= size - WPRESS_HEADER)).toBe(true);
    expect(Math.max(...reads.map(([, to]) => to))).toBe(size);
    // Not one: a backup's header that doesn't start with its package.json, or a file of NULs.
    expect((await identifyImport(write('other.wpress', wpress([{ name: 'index.php', bytes: '<?php' }])))).kind).toBe('other');
    expect((await identifyImport(write('zeros.wpress', Buffer.alloc(8192)))).kind).toBe('other');
  });

  it('says what anything else looks like', async () => {
    expect(await identifyImport(write('photo.xml', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])))).toEqual({
      kind: 'other',
      looks: '“photo.xml” looks like a picture.',
      instead: 'Pictures are added in Assets.'
    });
    expect(await identifyImport(write('menu.pdf', '%PDF-1.7\n%âãÏÓ\n'))).toMatchObject({ looks: '“menu.pdf” looks like a PDF document.' });
    // A database dump of another database than WordPress's (MySQL) is no WordPress site's (#3701).
    const otherDatabase = {
      kind: 'other',
      instead:
        'Import reads a WordPress site’s MySQL dump (.sql or .sql.gz). To import a WordPress site, choose Tools → Export in WordPress and import the file it saves.'
    };
    expect(
      await identifyImport(
        write(
          'pg.txt',
          '/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;\nSET statement_timeout = 0;\nCREATE TABLE posts (\n'
        )
      )
    ).toEqual({ ...otherDatabase, looks: '“pg.txt” looks like a database dump, but not one of MySQL, which WordPress uses.' });
    expect(await identifyImport(write('pg.sql', '--\n-- PostgreSQL database dump\n--\n\nCREATE TABLE public.wp_posts (\n'))).toMatchObject({
      kind: 'other',
      looks: '“pg.sql” looks like a database dump, but not one of MySQL, which WordPress uses.'
    });
    expect(
      await identifyImport(write('adminer-pg.sql', '-- Adminer 4.8.1 PostgreSQL 15.4 dump\n\nDROP TABLE IF EXISTS "wp_posts";\n'))
    ).toMatchObject({ kind: 'other', looks: '“adminer-pg.sql” looks like a database dump, but not one of MySQL, which WordPress uses.' });
    expect(await identifyImport(write('sqlite.txt', 'PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCREATE TABLE posts (\n'))).toMatchObject(
      { kind: 'other', looks: '“sqlite.txt” looks like a database dump, but not one of MySQL, which WordPress uses.' }
    );
    expect(await identifyImport(write('feed.xml', '<?xml version="1.0"?><rss version="2.0"><channel><title>News</title>'))).toMatchObject({
      looks: '“feed.xml” looks like a news feed, not a WordPress export.'
    });
    expect(await identifyImport(write('sitemap.xml', '<?xml version="1.0"?><urlset></urlset>'))).toMatchObject({
      looks: '“sitemap.xml” looks like an XML file, but not a WordPress export.'
    });
    // A web page, which Import reads from its site's folder or ZIP file, or by its address (#5458).
    expect(await identifyImport(write('index.html', '<!DOCTYPE html><html><body>Hi</body></html>'))).toEqual({
      kind: 'other',
      looks: '“index.html” looks like a web page (HTML).',
      page: true
    });
    expect(await identifyImport(join(FIXTURES, 'markdown', '2019-05-01-open-day.md'))).toEqual({
      kind: 'other',
      looks: '“2019-05-01-open-day.md” looks like a single Markdown post.',
      instead: 'Markdown posts come in as a folder: choose the folder that holds it.'
    });
    expect(await identifyImport(write('post.txt', '---\ntitle: Hello\n---\nBody'))).toMatchObject({
      looks: '“post.txt” looks like a single Markdown post.'
    });
    // Empty settings, settings closed by ..., and Eleventy's JavaScript settings.
    expect(await identifyImport(write('blank.txt', '---\r\n---\r\nBody'))).toMatchObject({
      looks: '“blank.txt” looks like a single Markdown post.'
    });
    expect(await identifyImport(write('dots.txt', '---\ntitle: Hello\n...\nBody'))).toMatchObject({
      looks: '“dots.txt” looks like a single Markdown post.'
    });
    expect(await identifyImport(write('eleventy.txt', '---js\n{ title: "Hello" }\n---\nBody'))).toMatchObject({
      looks: '“eleventy.txt” looks like a single Markdown post.'
    });
    // A long padded rule at the top, never closed, is read quickly and is no post's settings.
    const padded = write('padded.txt', `---${' '.repeat(100_000)}\n${'words '.repeat(20_000)}`);
    const started = Date.now();
    expect(await identifyImport(padded)).toMatchObject({ looks: '“padded.txt” looks like a file of plain text.' });
    expect(Date.now() - started).toBeLessThan(1000);
    // A rule at the top, never closed, is no post's settings.
    expect(await identifyImport(write('rule.txt', '---\nA line under a rule.\n'))).toMatchObject({
      looks: '“rule.txt” looks like a file of plain text.'
    });
    expect(await identifyImport(write('empty.csv', ''))).toEqual({ kind: 'other', looks: '“empty.csv” is empty.' });
    expect(await identifyImport(write('data.bin', Buffer.from([1, 2, 0, 4, 5, 0, 7])))).toEqual({
      kind: 'other',
      looks: 'What “data.bin” holds can’t be told: it isn’t a file Import reads.'
    });
    expect(await identifyImport(write('siteorigin.project.json', '{"name":"Bakery"}'))).toMatchObject({
      looks: '“siteorigin.project.json” belongs to a SiteOrigin Builder project.'
    });
    await expect(identifyImport(at('gone.xml'))).rejects.toThrow(/ENOENT/);
    // A link is not followed, as the imports themselves follow none.
    symlinkSync(join(FIXTURES, 'wordpress', 'export.xml'), at('linked.xml'));
    await expect(identifyImport(at('linked.xml'))).rejects.toThrow('it is a link, not a file.');
  });

  it('knows a MySQL database dump, gzipped or not, whatever it is called, for the reader to find its WordPress site in (#3701)', async () => {
    const dump =
      '-- MySQL dump 10.13  Distrib 8.0.36\n--\n-- Host: localhost    Database: wp\n\n/*!40101 SET NAMES utf8mb4 */;\n\nDROP TABLE IF EXISTS `wp_commentmeta`;\n';
    expect(await identifyImport(write('dump.sql', dump))).toEqual({ kind: 'wordpress', dump: true });
    // Its tool's banner alone says what it is, before any statement.
    expect(await identifyImport(write('banner.txt', '-- MySQL dump 10.13  Distrib 8.0.36\n--\n-- Host: localhost\n'))).toEqual({
      kind: 'wordpress',
      dump: true
    });
    expect(await identifyImport(write('phpmyadmin.sql', '-- phpMyAdmin SQL Dump\n-- version 5.2.1\n'))).toEqual({
      kind: 'wordpress',
      dump: true
    });
    // However its tool starts it: a GTID server's dump without comments, MariaDB's compact dump of named databases, or
    // a database named like another kind of dump under MariaDB's banner.
    expect(
      await identifyImport(write('gtid.sql', 'SET @MYSQLDUMP_TEMP_LOG_BIN = @@SESSION.SQL_LOG_BIN;\nSET @@SESSION.SQL_LOG_BIN= 0;\n'))
    ).toEqual({ kind: 'wordpress', dump: true });
    expect(
      await identifyImport(
        write(
          'compact.sql',
          '/*M!999999\\- enable the sandbox mode */ \nCREATE DATABASE /*!32312 IF NOT EXISTS*/ `wordpress`;\n\nUSE `wordpress`;\n'
        )
      )
    ).toEqual({ kind: 'wordpress', dump: true });
    expect(
      await identifyImport(
        write(
          'mariadb.sql',
          '-- MariaDB dump 10.19  Distrib 10.11.6-MariaDB\n--\n-- Host: localhost    Database: PostgreSQL database dump\n'
        )
      )
    ).toEqual({ kind: 'wordpress', dump: true });
    expect(await identifyImport(write('adminer.sql', '-- Adminer 4.8.1 MySQL 8.0.36 dump\n\nSET NAMES utf8;\n'))).toEqual({
      kind: 'wordpress',
      dump: true
    });
    // Text that only reads like SQL is not a dump: a spreadsheet whose first column is named like a statement is records.
    expect(await identifyImport(write('rules.csv', 'Create schema;Title\nAllowed;Example\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('use.csv', 'Use `x`;Title\nOne;Two\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('notes.txt', 'Create database backups weekly.\nUse the spare drive.\n'))).toMatchObject({
      kind: 'other',
      looks: '“notes.txt” looks like a file of plain text.'
    });
    // A gzipped file named as a dump that holds something else is extracted first.
    expect(await identifyImport(write('fake.sql.gz', gzipSync('Just some words.\n')))).toMatchObject({
      kind: 'other',
      looks: '“fake.sql.gz” is a compressed (gzip) file.'
    });
    expect(await identifyImport(write('backup.txt', 'SET NAMES utf8mb4;\nCREATE TABLE `wp_posts` (\n  `ID` bigint\n);\n'))).toEqual({
      kind: 'wordpress',
      dump: true
    });
    expect(await identifyImport(write('dump.sql.gz', gzipSync(dump)))).toEqual({ kind: 'wordpress', dump: true });
    // Its tables come long after its start: only that is read, gzipped or not.
    const long = `${dump}${`INSERT INTO \`wp_commentmeta\` VALUES (1,1,'k','${'v'.repeat(1000)}');\n`.repeat(2000)}`;
    expect(await identifyImport(write('site.gz', gzipSync(long)))).toEqual({ kind: 'wordpress', dump: true });
    // One that ends partway, gzipped or not, is refused before a project is made for it, in its reader's words (#4106).
    const cut = (name: string, why: string | RegExp) => ({
      kind: 'other',
      looks: expect.stringMatching(
        new RegExp(
          `^“${name.replace(/\./g, '\\.')}” is a database dump that is damaged or incomplete: ${typeof why === 'string' ? why : why.source}$`
        )
      ),
      instead: 'Download or copy it again, then try again.',
      damaged: true
    });
    const midRow = /it ends before the INSERT into `wp_commentmeta` on line \d+ is finished\./;
    expect(await identifyImport(write('cut.sql', long.slice(0, 600_000)))).toEqual(cut('cut.sql', midRow));
    expect(await identifyImport(write('cut.sql', long.slice(0, long.length - 3)))).toEqual(cut('cut.sql', midRow));
    // Cut inside a value that holds what ends a statement, or what starts a comment.
    expect(await identifyImport(write('cut.sql', `${dump}INSERT INTO \`wp_commentmeta\` VALUES (1,1,'k','Paragraph;`))).toEqual(
      cut('cut.sql', midRow)
    );
    expect(await identifyImport(write('cut.sql', `${dump}INSERT INTO \`wp_commentmeta\` VALUES (1,1,'k','headline; # Word`))).toEqual(
      cut('cut.sql', midRow)
    );
    expect(await identifyImport(write('cut.sql', `${long}/*!40101 SET NAMES utf8mb4;`))).toEqual(
      cut('cut.sql', /it ends inside a comment that is never closed \(line \d+\)\./)
    );
    expect(await identifyImport(write('cut.sql.gz', gzipSync(long).subarray(0, 4000)))).toEqual(
      cut('cut.sql.gz', /its compressed data is cut off or damaged, after [\d,]+ bytes of the dump\./)
    );
    // Whole, however it ends: after a statement, its tool's last comments, a comment after its last statement, a
    // closed comment, or a DELIMITER of its own.
    const completed = `${long}/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;\n\n-- Dump completed on 2024-01-01 12:00:00\n`;
    for (const whole of [
      long,
      completed,
      completed.replace(/\n/g, '\r\n'),
      `${long.trimEnd()}  -- the last row\n\n`,
      `${long}# done\n/* closed */\n`,
      `${long}/* exported */ # done`,
      `${long}/*!40101 SET NAMES utf8mb4 */ -- done`.replace(/\n/g, '\r\n'),
      `${long.trimEnd()} --\vcompleted`,
      `${long}# ${' '.repeat(40_000)}x`,
      `${long}/* see /* above */\n`,
      `${long}# ${'x'.repeat(2_200_000)}\n`,
      `${long}DELIMITER ;;\nCREATE TRIGGER t BEFORE INSERT ON x FOR EACH ROW BEGIN END ;;\nDELIMITER ;\n`,
      `${dump}DELIMITER !!END\n${'# comment\n'.repeat(250_000)}SET @a=1!!END\n`
    ])
      expect(await identifyImport(write('whole.sql', whole)), whole.slice(-40)).toEqual({ kind: 'wordpress', dump: true });
    // One too large to read as it is looked at is left to its import, which reads it with its progress shown.
    const large = Buffer.alloc(33 * 1024 * 1024, ' ');
    large.write(dump, 0);
    large.write('INSERT INTO `wp_commentmeta` VALUES (1,', large.length - 40);
    expect(await identifyImport(write('large.sql', large))).toEqual({ kind: 'wordpress', dump: true });
    // Any other file gzipped is extracted first, whatever it unpacks to.
    expect(await identifyImport(write('notes.gz', gzipSync('Some notes.\n')))).toEqual({
      kind: 'other',
      looks: '“notes.gz” is a compressed (gzip) file.',
      instead: 'Extract it with your computer’s own tools, then import what it holds.'
    });
    expect(await identifyImport(write('damaged.gz', Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3, 0xff, 0xff, 0xff])))).toMatchObject({
      kind: 'other',
      looks: '“damaged.gz” is a compressed (gzip) file.'
    });
    expect(await identifyImport(write('pg.sql.gz', gzipSync('-- PostgreSQL database dump\nSET statement_timeout = 0;\n')))).toMatchObject({
      kind: 'other',
      looks: '“pg.sql.gz” looks like a database dump, but not one of MySQL, which WordPress uses.'
    });
  });

  it('unpacks no more of a gzipped file than it looks at (#3701)', async () => {
    // A small file that unpacks to a great deal (1 GB of zeros) is told apart quickly, from its start alone.
    const zeros = gzipSync(Buffer.alloc(64 * 1024 * 1024), { level: 9 });
    const bomb = write('bomb.gz', Buffer.concat(Array.from({ length: 16 }, () => zeros)));
    const before = process.memoryUsage().arrayBuffers;
    const started = Date.now();
    expect(await identifyImport(bomb)).toMatchObject({ kind: 'other', looks: '“bomb.gz” is a compressed (gzip) file.' });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(64 * 1024 * 1024);
  });

  it('reads only the start of a file', async () => {
    // An export whose header comes after more than is read is not taken for one: the start says what a file is.
    const late = write(
      'late.xml',
      `<?xml version="1.0"?><!-- ${'x'.repeat(SNIFF_BYTES)} --><rss xmlns:wp="http://wordpress.org/export/1.2/"><channel>`
    );
    expect(await identifyImport(late)).toMatchObject({
      kind: 'other',
      looks: '“late.xml” looks like an XML file, but not a WordPress export.'
    });
  });
});
