/**
 * Spreadsheet files (#1917): rows read as spreadsheets write them, with quotes, line breaks inside fields, any line
 * ending, a byte order mark and the separator the first line uses; and written back so a spreadsheet reads every field
 * exactly.
 */
import { describe, expect, it } from 'vitest';
import { csvSeparator, csvText, parseCsv } from '@shared/csv';

describe('reading a CSV file', () => {
  it('reads quoted fields with separators, quotes and line breaks in them, by any line ending', () => {
    const text =
      '﻿code,title,notes\r\nSOIL-101,"Soils, an introduction","Two lines:\r\nthe ""first"" and the second"\nBIO-2,Botany,\rCHEM,"",x\n';
    expect(parseCsv(text)).toEqual([
      ['code', 'title', 'notes'],
      ['SOIL-101', 'Soils, an introduction', 'Two lines:\r\nthe "first" and the second'],
      ['BIO-2', 'Botany', ''],
      ['CHEM', '', 'x']
    ]);
  });

  it('skips blank lines but keeps a row of empty fields, and reads a last line with no line end', () => {
    expect(parseCsv('a,b\n\n,\n\n1,2')).toEqual([
      ['a', 'b'],
      ['', ''],
      ['1', '2']
    ]);
    expect(parseCsv('a\n""\n')).toEqual([['a'], ['']]);
  });

  it('reads a quote inside unquoted text as part of it', () => {
    expect(parseCsv('size,name\n5" tall,Pot')).toEqual([
      ['size', 'name'],
      ['5" tall', 'Pot']
    ]);
  });

  it('reads by the separator the first line uses most, outside quotes', () => {
    expect(csvSeparator('a;b;c\n1,5;2;3')).toBe(';');
    expect(csvSeparator('a\tb\n')).toBe('\t');
    expect(csvSeparator('"a;b",c\n')).toBe(',');
    expect(csvSeparator('title\n')).toBe(',');
    expect(parseCsv('name;price\nLoaf;"3,50"')).toEqual([
      ['name', 'price'],
      ['Loaf', '3,50']
    ]);
    // A quote inside unquoted text opens nothing, there as in the rows; separators in a quoted name are not counted.
    expect(csvSeparator('5" size;title\n')).toBe(';');
    expect(csvSeparator('"a;b;c ""x"" d",e\n')).toBe(',');
    expect(csvSeparator('title;5,"wide;duration\nA;1;2\n')).toBe(';');
    // A quoted field holding semicolons is one field: a comma file, though semicolons would cut it into more.
    expect(csvSeparator('slug,title,"S;M;L;XL"\n')).toBe(',');
    // Told from the first row alone, however long the file.
    expect(csvSeparator(`a;b\n"${'x'.repeat(5_000_000)}`)).toBe(';');
    expect(parseCsv('title;5,"wide;duration\nA;1;2\n')).toEqual([
      ['title', '5,"wide', 'duration'],
      ['A', '1', '2']
    ]);
  });

  it('keeps a byte order mark inside a field, edge spaces around unquoted text, and an empty last field', () => {
    expect(parseCsv('\ufeffa,b\nx\ufeffy, 5" tall \n')).toEqual([
      ['a', 'b'],
      ['x\ufeffy', ' 5" tall ']
    ]);
    expect(parseCsv('a\n""')).toEqual([['a'], ['']]);
  });

  it('numbers each row as a spreadsheet does, blank rows counted, and refuses text after a closing quote', () => {
    const at: number[] = [];
    expect(parseCsv('a\r\n\r\nb\n"two\nlines"\n\nc', { at })).toEqual([['a'], ['b'], ['two\nlines'], ['c']]);
    expect(at).toEqual([1, 3, 4, 6]);
    expect(() => parseCsv('a\n"North"West\n')).toThrow(/row 2 has text after a quoted field’s closing quote/);
  });

  it('refuses a quote never closed, and stops at the most rows asked for', () => {
    expect(() => parseCsv('a,b\n"open,1\n2,3\n')).toThrow(/never closed/);
    expect(parseCsv('a\n1\n2\n3\n', { max: 2 })).toEqual([['a'], ['1']]);
    // Past the most asked for, nothing more is read: not even a quote left open there.
    expect(parseCsv('a\n1\n"open\n', { max: 2 })).toEqual([['a'], ['1']]);
  });
});

describe('writing a CSV file', () => {
  it('writes fields a spreadsheet reads back exactly, with a byte order mark and CRLF line ends', () => {
    const rows = [
      ['title', 'notes', 'price'],
      ['Soils, an introduction', 'He said "dig"\nthen left', '1200'],
      [' edge ', 'semi;colon', 'tab\there'],
      ['', '', '']
    ];
    const text = csvText(rows);
    expect(text.startsWith('﻿title,notes,price\r\n')).toBe(true);
    expect(text.endsWith('\r\n')).toBe(true);
    expect(text).toContain('"Soils, an introduction","He said ""dig""\nthen left",1200\r\n');
    expect(text).toContain('" edge ","semi;colon","tab\there"\r\n');
    expect(parseCsv(text)).toEqual(rows);
    expect(parseCsv(csvText([['a'], [''], ['b']]))).toEqual([['a'], [''], ['b']]);
  });
});
