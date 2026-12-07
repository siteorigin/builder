/** Rows pasted or read from a file for a table to import (issue #2193). */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { csvFileFormat, MAX_PASTE_CHARS, MAX_TABLE_FILE_BYTES, pasteFormat, readPastedBlock, readPastedRows } from '@shared/table-paste';
import { readTableFile } from '../../src/main/text-file';

const rows = (text: string, format?: Parameters<typeof readPastedRows>[1]) => {
  const r = readPastedRows(text, format);
  if (!r.ok) throw new Error(r.message);
  return r.rows;
};

describe('reading pasted rows', () => {
  it('reads spreadsheet cells by their tabs, quoted ones whole, and drops empty trailing cells', () => {
    expect(pasteFormat('a\tb\n')).toBe('tab');
    expect(rows('Dish\tPrice\tNote\r\n"Soup\nof the day"\t£5, or £7 large\t\r\n\r\n\t\t\r\n')).toEqual([
      ['Dish', 'Price', 'Note'],
      ['Soup of the day', '£5, or £7 large']
    ]);
    expect(rows('"Say ""hi"""\tx')).toEqual([['Say "hi"', 'x']]);
    // A quote a spreadsheet copied as it is never stops the rest being read.
    expect(rows('"Best" seller\t£5')).toEqual([['"Best" seller', '£5']]);
  });

  it('takes commas or semicolons only when every row splits alike, so prose stays one column', () => {
    expect(pasteFormat('Day,Time\nMonday,10:00')).toBe('comma');
    expect(pasteFormat('Day;Price\nMonday;1,50')).toBe('semicolon');
    expect(rows('Day,"Time, local"\nMonday,10:00')).toEqual([
      ['Day', 'Time, local'],
      ['Monday', '10:00']
    ]);
    expect(rows('Bread, butter and jam\nTea\nCoffee')).toEqual([['Bread, butter and jam'], ['Tea'], ['Coffee']]);
    expect(rows('One, two')).toEqual([['One, two']]);
    expect(rows('One, two', 'comma')).toEqual([['One', 'two']]);
  });

  it('keeps a tab inside a quoted CSV field, and drops the empty cells past a row’s last', () => {
    expect(rows('Name,Note\nBook,"one\ttwo"')).toEqual([
      ['Name', 'Note'],
      ['Book', 'one\ttwo']
    ]);
    expect(rows('"a\tb",C\nD,E')).toEqual([
      ['a\tb', 'C'],
      ['D', 'E']
    ]);
    // Quotes in the middle of a spreadsheet's cell never hide the tabs that part it from the next.
    expect(rows('Stock,"large\t100"; per box\nOther,"small\t200"; per box')).toEqual([
      ['Stock,"large', '100"; per box'],
      ['Other,"small', '200"; per box']
    ]);
    expect(rows(`x${'\t'.repeat(70)}\n\ty`)).toEqual([['x'], ['', 'y']]);
    expect(rows(`a${' '.repeat(100_000)}b`, 'lines')).toEqual([[`a${' '.repeat(100_000)}b`]]);
  });

  it('ends a Markdown table at a blank line, keeping a row written without pipes', () => {
    expect(rows('| a | b |\n|---|---|\n| 1 | 2 |\n\nPrices include tax.')).toEqual([
      ['a', 'b'],
      ['1', '2']
    ]);
    expect(rows('| Item |\n| --- |\n| Apple |\nPear\n| Orange |')).toEqual([['Item'], ['Apple'], ['Pear'], ['Orange']]);
  });

  it('ends a Markdown table at a heading or quote written straight under it', () => {
    for (const next of ['# Notes', '> Notes']) expect(rows(`| a |\n|---|\n| 1 |\n${next}`)).toEqual([['a'], ['1']]);
  });

  it('is not put off by empty cells past the header’s last name', () => {
    expect(rows('Name,Note,\nBook,"one\ttwo"\nTea,')).toEqual([['Name', 'Note'], ['Book', 'one\ttwo'], ['Tea']]);
    expect(csvFileFormat('Product; description,Price\nShirt; small,12\nHat; medium,8,')).toBe('comma');
  });

  it('reads a long line without stalling', () => {
    const started = Date.now();
    expect(pasteFormat(`a|b\n${' '.repeat(100_000)}x|`)).not.toBe('markdown');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('reads a Markdown table without its delimiter line, keeping escaped pipes and marks as words', () => {
    const table = '| Plan | Price |\n| :--- | ---: |\n| **Basic** | £5 \\| month |\n| Pro |  |';
    expect(pasteFormat(table)).toBe('markdown');
    expect(rows(table)).toEqual([['Plan', 'Price'], ['**Basic**', '£5 | month'], ['Pro']]);
  });

  it('says why a file’s rows can’t be read, and stops at the number asked for', () => {
    expect(readPastedRows('a,"b\nc,d', 'comma')).toMatchObject({ ok: false });
    expect(readPastedRows('x'.repeat(MAX_PASTE_CHARS + 1))).toMatchObject({ ok: false });
    const r = readPastedRows('1\n2\n3\n4', 'lines', 2);
    expect(r.ok && r.rows).toEqual([['1'], ['2']]);
  });

  it('reads a .csv by the separator its first row shows', () => {
    expect(csvFileFormat('a;b\n1;2')).toBe('semicolon');
    expect(csvFileFormat('a,b')).toBe('comma');
    expect(csvFileFormat('a\tb\n1\t2')).toBe('tab');
    expect(csvFileFormat('Name; category; size,Price\nBook,5\nTea,3')).toBe('comma');
    expect(csvFileFormat('Day;Price\nMonday;1,50')).toBe('semicolon');
    // Both split every row alike: the one the header splits furthest is the file's.
    expect(csvFileFormat('Day;Time;Price, incl. VAT\nMon;09:00;1,50\nTue;10:00;2,50')).toBe('semicolon');
    expect(pasteFormat('Day;Time;Price, incl. VAT\nMon;09:00;1,50\nTue;10:00;2,50')).toBe('semicolon');
  });

  it('reads a chosen file as UTF-8 or UTF-16, and says why another can’t be read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'table-file-'));
    try {
      const file = (name: string, bytes: string | Buffer) => {
        writeFileSync(join(dir, name), bytes);
        return join(dir, name);
      };
      expect(await readTableFile(file('a.csv', '﻿Day,Price\n'))).toEqual({ ok: true, name: 'a.csv', text: 'Day,Price\n' });
      expect(await readTableFile(file('b.txt', Buffer.from('﻿é\tb', 'utf16le')))).toEqual({ ok: true, name: 'b.txt', text: 'é\tb' });
      expect(await readTableFile(file('be.txt', Buffer.from('﻿é\tb', 'utf16le').swap16()))).toEqual({
        ok: true,
        name: 'be.txt',
        text: 'é\tb'
      });
      // A full table in a script of three bytes a character is not too large a file.
      expect(await readTableFile(file('wide.csv', '茶'.repeat(220_000)))).toMatchObject({ ok: true });
      expect(await readTableFile(file('c.csv', Buffer.from([0x63, 0xe9, 0x0a])))).toMatchObject({
        ok: false,
        message: expect.stringContaining('UTF-8')
      });
      expect(await readTableFile(file('d.csv', 'x'.repeat(MAX_TABLE_FILE_BYTES + 1)))).toMatchObject({
        ok: false,
        message: expect.stringContaining('larger than')
      });
      expect(await readTableFile(join(dir, 'gone.csv'))).toMatchObject({ ok: false, message: expect.stringContaining('no longer there') });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('cells pasted into one cell of a table (#4127)', () => {
  it('reads one value, with or without the line break a spreadsheet adds, as no block', () => {
    expect(readPastedBlock('Raku')).toBeNull();
    expect(readPastedBlock('Raku\r\n')).toBeNull();
    expect(readPastedBlock('  Raku firing  \n\n')).toBeNull();
    // One cell from a sheet with a line break in it comes quoted: still one value.
    expect(readPastedBlock('"Raku\nfiring"')).toBeNull();
  });

  it('reads tabs and lines as a block, keeping empty cells and rows in their places', () => {
    expect(readPastedBlock('a\tb')).toEqual([['a', 'b']]);
    expect(readPastedBlock('a\nb\n')).toEqual([['a'], ['b']]);
    expect(readPastedBlock('Mon\t10:00\r\n\t\r\nWed\t"18:30\nlate"\r\n')).toEqual([
      ['Mon', '10:00'],
      ['', ''],
      ['Wed', '18:30 late']
    ]);
    // A trailing tab is an empty cell to clear.
    expect(readPastedBlock('a\t\nb\tc')).toEqual([
      ['a', ''],
      ['b', 'c']
    ]);
    expect(readPastedBlock('a\n\nb')).toEqual([['a'], [''], ['b']]);
    expect(readPastedBlock('\na\tb\n  ')).toEqual([['a', 'b']]);
    // A quote a spreadsheet didn't put there is part of the words, beside a cell it did quote.
    expect(readPastedBlock('"Best" seller\t£5\nx\ty')).toEqual([
      ['"Best" seller', '£5'],
      ['x', 'y']
    ]);
    expect(readPastedBlock('"Best" seller\t"Line one\r\nLine two"\r\nC\tD\r\n')).toEqual([
      ['"Best" seller', 'Line one Line two'],
      ['C', 'D']
    ]);
    expect(readPastedBlock('"Say ""hi"""\tx\n"open\ty')).toEqual([
      ['Say "hi"', 'x'],
      ['"open', 'y']
    ]);
    // Rows of empty cells at either end are still rows when tabs mark their cells.
    expect(readPastedBlock('\t\r\nA\tB\r\n\t\r\n')).toEqual([
      ['', ''],
      ['A', 'B'],
      ['', '']
    ]);
    expect(readPastedBlock('\t')).toEqual([['', '']]);
    // Blank lines inside a column whose quote closes nothing.
    expect(readPastedBlock('"a\n\nb')).toEqual([['"a'], [''], ['b']]);
  });

  it('reads a huge paste quickly, as cells for the table to refuse', () => {
    const started = Date.now();
    expect(readPastedBlock(`A${'\n'.repeat(200_000)}B`)).toHaveLength(200_001);
    expect(readPastedBlock('A\n'.repeat(150_000))).toHaveLength(150_000);
    expect(readPastedBlock(`"${'x\t'.repeat(100_000)}`)?.[0]).toHaveLength(100_001);
    // Blank lines around one value, however many, leave it one value.
    expect(readPastedBlock(`${'\n'.repeat(500_000)}A${'\r\n'.repeat(500_000)}`)).toBeNull();
    expect(readPastedBlock(`${'\n'.repeat(100_000)}A\tB\n  \n`)).toEqual([['A', 'B']]);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
