/**
 * Import tells what it was given from what it holds (#3695), never its name: a WordPress export saved under any name, a
 * folder of Markdown posts, a spreadsheet or JSON file of records, and, for anything else, what it looks like and what
 * to do with it instead (a project's ZIP file or folder is opened with Open Project).
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { zipDirectory } from '../../src/main/zip';
import { identifyImport, SNIFF_BYTES } from '../../src/main/import-kind';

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
    expect(await identifyImport(write('cut.xml', '<rss><channel><wp:wxr_version>1.2</wp:wxr_version><item><title>Cut off'))).toEqual({ kind: 'wordpress' });
    expect(await identifyImport(write('lol.xml', '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">]><rss><channel><wp:wxr_version>1.2</wp:wxr_version></channel></rss>'))).toEqual({ kind: 'wordpress' });
    // By its namespace alone, with a byte order mark and comments before it.
    expect(await identifyImport(write('ns.xml', '﻿<?xml version="1.0"?>\n<!-- generator="WordPress/6.5" -->\n<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/"><channel>'))).toEqual({ kind: 'wordpress' });
  });

  it('reads any other folder for Markdown posts, but sends a project’s folder to Open Project', async () => {
    expect(await identifyImport(join(FIXTURES, 'markdown'))).toEqual({ kind: 'markdown' });
    mkdirSync(at('project'));
    writeFileSync(at('project', 'siteorigin.project.json'), '{"name":"Bakery"}');
    writeFileSync(at('project', 'notes.md'), '# Notes');
    expect(await identifyImport(at('project'), 'darwin')).toEqual({ kind: 'other', looks: '“project” is a SiteOrigin Builder project folder.', instead: 'To open it, choose File › Open Project…' });
    expect(await identifyImport(at('project'), 'win32')).toMatchObject({ instead: 'To open it, choose File › Open Project Folder…' });
  });

  it('knows a spreadsheet and a JSON file of records by their contents', async () => {
    expect(await identifyImport(write('courses.csv', 'title,code\nBotany,B-1\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('courses.txt', 'title;code\nBotany;B-1\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('courses.tsv', 'title\tcode\nBotany\tB-1\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('titles.csv', 'Title\nBotany\n'))).toEqual({ kind: 'records', format: 'csv' });
    // A spreadsheet's Unicode text: UTF-16, as its byte order mark says.
    expect(await identifyImport(write('unicode.csv', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('title\tcode\nKōwhai\tK-1\n', 'utf16le')])))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('courses.json', '[{"title":"Clay"}]'))).toEqual({ kind: 'records', format: 'json' });
    // Named as something else, it is still what it holds.
    expect(await identifyImport(write('records.csv', ' {"courses":[{"title":"Clay"}]}'))).toEqual({ kind: 'records', format: 'json' });
    // Prose is not a spreadsheet, though a later line of it has a comma.
    expect(await identifyImport(write('readme.txt', 'Read me first\nThis folder, and all in it, holds the site.\n'))).toEqual({ kind: 'other', looks: '“readme.txt” looks like a file of plain text.' });
    // Nor is a first line with a comma in it, when the next line is not a row of as many.
    expect(await identifyImport(write('note.txt', 'Hello, this is a note.\nPlease read it before continuing.\n'))).toEqual({ kind: 'other', looks: '“note.txt” looks like a file of plain text.' });
    // A row that starts as SQL does is still a spreadsheet's row.
    expect(await identifyImport(write('exercises.csv', 'title,notes\nCreate table,Workshop exercise\n'))).toEqual({ kind: 'records', format: 'csv' });
    // A row with its last cells left off, under a header naming a title.
    expect(await identifyImport(write('ragged.txt', 'title,code\r\nBotany\r\n'))).toEqual({ kind: 'records', format: 'csv' });
    // Prose that opens with a column's word is still prose.
    expect(await identifyImport(write('name.txt', 'Name, if you have one\nWrite it here\n'))).toMatchObject({ looks: '“name.txt” looks like a file of plain text.' });
    expect(await identifyImport(write('reply.txt', 'Name, is that right?\nPlease reply.\n'))).toMatchObject({ looks: '“reply.txt” looks like a file of plain text.' });
    // A spreadsheet's first column may be named as a database setting or statement is, and a column may name a currency.
    expect(await identifyImport(write('settings.csv', 'SET client_encoding,Notes\nUTF-8,Default\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('pragmatics.csv', 'Pragmatics,Notes\nSyntax,Introductory\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('pragma.csv', 'Pragma,Notes\nCache,Enabled\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('prices.txt', 'Title,Price ($)\nBotany\n'))).toEqual({ kind: 'records', format: 'csv' });
    // One column its contents can't tell from text: a spreadsheet's name says so, and the records import reads it.
    expect(await identifyImport(write('emails.csv', 'Email\nada@example.test\n'))).toEqual({ kind: 'records', format: 'csv' });
    expect(await identifyImport(write('emails.txt', 'Email\nada@example.test\n'))).toEqual({ kind: 'other', looks: '“emails.txt” looks like a file of plain text.' });
    // Brackets that start text are not JSON.
    expect(await identifyImport(write('intro.txt', '[Introduction]\nWelcome to the site.\n'))).toMatchObject({ kind: 'other', looks: '“intro.txt” looks like a file of plain text.' });
    // An array of records is records, whatever it is called.
    expect(await identifyImport(write('siteorigin.project.json', '[{"title":"Clay"}]'))).toEqual({ kind: 'records', format: 'json' });
  });

  it('names a project’s ZIP file and points to Open Project, and tells other archives apart', async () => {
    mkdirSync(at('zips', 'project'), { recursive: true });
    writeFileSync(at('zips', 'project', 'siteorigin.project.json'), '{"name":"Bakery"}');
    await zipDirectory(at('zips', 'project'), at('bakery.zip'));
    expect(await identifyImport(at('bakery.zip'))).toEqual({ kind: 'other', looks: '“bakery.zip” is a SiteOrigin Builder project ZIP file.', instead: 'To open it, choose File › Open Project….' });
    copyFileSync(at('bakery.zip'), at('bakery.bin'));
    expect(await identifyImport(at('bakery.bin'))).toMatchObject({ instead: 'To open it, choose File › Open Project…. Rename it to end in .zip first.' });
    mkdirSync(at('zips', 'site', '_app'), { recursive: true });
    writeFileSync(at('zips', 'site', 'index.html'), '<!doctype html>');
    writeFileSync(at('zips', 'site', '_app', 'app.js'), '');
    await zipDirectory(at('zips', 'site'), at('site.zip'));
    expect(await identifyImport(at('site.zip'))).toMatchObject({ looks: '“site.zip” holds a finished website, which can’t be edited or imported.' });
    mkdirSync(at('zips', 'book', 'xl'), { recursive: true });
    writeFileSync(at('zips', 'book', '[Content_Types].xml'), '<Types/>');
    writeFileSync(at('zips', 'book', 'xl', 'workbook.xml'), '<workbook/>');
    await zipDirectory(at('zips', 'book'), at('courses.xlsx'));
    expect(await identifyImport(at('courses.xlsx'))).toEqual({ kind: 'other', looks: '“courses.xlsx” looks like an Excel workbook.', instead: 'In the spreadsheet, save it as “CSV UTF-8”, then import that file.' });
    mkdirSync(at('zips', 'misc'));
    writeFileSync(at('zips', 'misc', 'export.xml'), '<rss/>');
    await zipDirectory(at('zips', 'misc'), at('misc.zip'));
    expect(await identifyImport(at('misc.zip'))).toEqual({ kind: 'other', looks: '“misc.zip” is a ZIP file.', instead: 'Extract it with your computer’s own tools, then import the export or folder it holds.' });
    expect(await identifyImport(write('broken.zip', Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(40)])))).toEqual({ kind: 'other', looks: '“broken.zip” is a ZIP file that is damaged or incomplete.' });
    // An archive listed by its ZIP64 end record is whole, though not one a project opens from: it is extracted first.
    expect(await identifyImport(write('large.zip', asZip64(readFileSync(at('misc.zip')))))).toEqual({ kind: 'other', looks: '“large.zip” is a ZIP file.', instead: 'Extract it with your computer’s own tools, then import the export or folder it holds.' });
  });

  it('says what anything else looks like', async () => {
    expect(await identifyImport(write('photo.xml', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])))).toEqual({ kind: 'other', looks: '“photo.xml” looks like a picture.', instead: 'Pictures are added in Assets.' });
    expect(await identifyImport(write('menu.pdf', '%PDF-1.7\n%âãÏÓ\n'))).toMatchObject({ looks: '“menu.pdf” looks like a PDF document.' });
    expect(await identifyImport(write('dump.sql', '-- MySQL dump 10.13  Distrib 8.0.36\n--\n-- Host: localhost\n'))).toEqual({
      kind: 'other',
      looks: '“dump.sql” looks like a database dump (SQL).',
      instead: 'Import can’t read one. To import a WordPress site, choose Tools → Export in WordPress and import the file it saves.'
    });
    expect(await identifyImport(write('wp.sql', 'SET NAMES utf8mb4;\nCREATE TABLE `wp_posts` (\n'))).toMatchObject({ looks: '“wp.sql” looks like a database dump (SQL).' });
    expect(await identifyImport(write('pg.txt', '/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;\nSET statement_timeout = 0;\nCREATE TABLE posts (\n'))).toMatchObject({ looks: '“pg.txt” looks like a database dump (SQL).' });
    expect(await identifyImport(write('sqlite.txt', 'PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCREATE TABLE posts (\n'))).toMatchObject({ looks: '“sqlite.txt” looks like a database dump (SQL).' });
    expect(await identifyImport(write('feed.xml', '<?xml version="1.0"?><rss version="2.0"><channel><title>News</title>'))).toMatchObject({ looks: '“feed.xml” looks like a news feed, not a WordPress export.' });
    expect(await identifyImport(write('sitemap.xml', '<?xml version="1.0"?><urlset></urlset>'))).toMatchObject({ looks: '“sitemap.xml” looks like an XML file, but not a WordPress export.' });
    expect(await identifyImport(write('index.html', '<!DOCTYPE html><html><body>Hi</body></html>'))).toEqual({ kind: 'other', looks: '“index.html” looks like a web page (HTML).' });
    expect(await identifyImport(join(FIXTURES, 'markdown', '2019-05-01-open-day.md'))).toEqual({ kind: 'other', looks: '“2019-05-01-open-day.md” looks like a single Markdown post.', instead: 'Markdown posts come in as a folder: choose the folder that holds it.' });
    expect(await identifyImport(write('post.txt', '---\ntitle: Hello\n---\nBody'))).toMatchObject({ looks: '“post.txt” looks like a single Markdown post.' });
    // Empty settings, settings closed by ..., and Eleventy's JavaScript settings.
    expect(await identifyImport(write('blank.txt', '---\r\n---\r\nBody'))).toMatchObject({ looks: '“blank.txt” looks like a single Markdown post.' });
    expect(await identifyImport(write('dots.txt', '---\ntitle: Hello\n...\nBody'))).toMatchObject({ looks: '“dots.txt” looks like a single Markdown post.' });
    expect(await identifyImport(write('eleventy.txt', '---js\n{ title: "Hello" }\n---\nBody'))).toMatchObject({ looks: '“eleventy.txt” looks like a single Markdown post.' });
    // A long padded rule at the top, never closed, is read quickly and is no post's settings.
    const padded = write('padded.txt', `---${' '.repeat(100_000)}\n${'words '.repeat(20_000)}`);
    const started = Date.now();
    expect(await identifyImport(padded)).toMatchObject({ looks: '“padded.txt” looks like a file of plain text.' });
    expect(Date.now() - started).toBeLessThan(1000);
    // A rule at the top, never closed, is no post's settings.
    expect(await identifyImport(write('rule.txt', '---\nA line under a rule.\n'))).toMatchObject({ looks: '“rule.txt” looks like a file of plain text.' });
    expect(await identifyImport(write('empty.csv', ''))).toEqual({ kind: 'other', looks: '“empty.csv” is empty.' });
    expect(await identifyImport(write('data.bin', Buffer.from([1, 2, 0, 4, 5, 0, 7])))).toEqual({ kind: 'other', looks: 'What “data.bin” holds can’t be told: it isn’t a file Import reads.' });
    expect(await identifyImport(write('siteorigin.project.json', '{"name":"Bakery"}'))).toMatchObject({ looks: '“siteorigin.project.json” belongs to a SiteOrigin Builder project.' });
    await expect(identifyImport(at('gone.xml'))).rejects.toThrow(/ENOENT/);
    // A link is not followed, as the imports themselves follow none.
    symlinkSync(join(FIXTURES, 'wordpress', 'export.xml'), at('linked.xml'));
    await expect(identifyImport(at('linked.xml'))).rejects.toThrow('it is a link, not a file.');
  });

  it('reads only the start of a file', async () => {
    // An export whose header comes after more than is read is not taken for one: the start says what a file is.
    const late = write('late.xml', `<?xml version="1.0"?><!-- ${'x'.repeat(SNIFF_BYTES)} --><rss xmlns:wp="http://wordpress.org/export/1.2/"><channel>`);
    expect(await identifyImport(late)).toMatchObject({ kind: 'other', looks: '“late.xml” looks like an XML file, but not a WordPress export.' });
  });
});
