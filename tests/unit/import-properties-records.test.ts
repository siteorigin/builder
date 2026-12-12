/**
 * Properties of the readers of records (#5558), checked by fast-check at a fixed seed: a CSV or JSON file of records
 * given to Import, and a sheet a CSV source reads. Whatever they are given, each reads records or refuses with its own
 * error; what a spreadsheet writes reads back exactly, whichever separator it writes with.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { csvText } from '@shared/csv';
import { readCsvTable, readJsonTable, readRecordTable, RecordFileError } from '@shared/record-table';
import { readSourceTable, TableError, type TableDelimiter } from '@shared/csv-source';
import { anyText, check } from './helpers/properties';

/** A column's name as a spreadsheet's header gives it: no space at either end, which the reader trims. */
const columnName = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 _-]{0,12}[A-Za-z0-9]$/);
const cell = fc.string({ maxLength: 30 });

/** A table: unique column names and rows of exactly that many cells. */
const table = fc.uniqueArray(columnName, { minLength: 1, maxLength: 6, selector: (c) => c.toLowerCase() }).chain((columns) =>
  fc.record({
    columns: fc.constant(columns),
    rows: fc.array(fc.array(cell, { minLength: columns.length, maxLength: columns.length }), { minLength: 1, maxLength: 8 })
  })
);

const csvSpecials = [',', ';', '\t', '"', '""', '\n', '\r\n', '\r', ' ', 'a', 'title', '﻿'];

describe('a CSV or JSON file of records', () => {
  it('reads any text as records or refuses it with a RecordFileError', () => {
    check(
      fc.property(
        anyText([...csvSpecials, '{', '}', '[', ']', ':', 'null', '1e999']),
        fc.constantFrom('csv' as const, 'json' as const, undefined),
        (text, format) => {
          try {
            readRecordTable('file', text, format);
          } catch (e) {
            if (!(e instanceof RecordFileError)) throw e;
          }
        }
      ),
      200
    );
  });

  it('reads back every cell a spreadsheet writes as CSV', () => {
    check(
      fc.property(table, ({ columns, rows }) => {
        const read = readCsvTable('file.csv', csvText([columns, ...rows]));
        expect(read.columns).toEqual(columns);
        expect(read.rows).toEqual(rows);
      })
    );
  });

  it('reads a list of records the same as an object holding only that list, cells left out as left out', () => {
    const value = fc.oneof(fc.string({ maxLength: 10 }), fc.integer(), fc.boolean(), fc.constant(null));
    const records = fc.array(fc.dictionary(fc.stringMatching(/^[a-z]{1,6}$/), value, { minKeys: 1, maxKeys: 4 }), {
      minLength: 1,
      maxLength: 6
    });
    check(
      fc.property(records, fc.stringMatching(/^[a-z]{1,8}$/), (list, key) => {
        const bare = readJsonTable('file.json', JSON.stringify(list));
        expect(readJsonTable('file.json', JSON.stringify({ [key]: list }))).toEqual(bare);
        // Every name any record gives is a column, and every record a row.
        expect(new Set(bare.columns)).toEqual(new Set(list.flatMap((r) => Object.keys(r))));
        expect(bare.columns).toHaveLength(new Set(bare.columns).size);
        expect(bare.rows).toHaveLength(list.length);
        list.forEach((r, i) =>
          bare.columns.forEach((c, n) => expect(bare.rows[i]![n], `record ${i + 1}, ${c}`).toEqual(Object.hasOwn(r, c) ? r[c] : undefined))
        );
      })
    );
  });
});

/** A sheet as a spreadsheet saves it with `separator` between its cells. */
function sheet(rows: string[][], separator: TableDelimiter): string {
  const field = (v: string) => (/[",;\t\r\n]|^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return rows.map((r) => r.map(field).join(separator)).join('\r\n');
}

describe('a sheet a CSV source reads', () => {
  it('reads any text as a table or refuses it with a TableError', () => {
    check(
      fc.property(anyText(csvSpecials), fc.constantFrom<TableDelimiter | undefined>(',', ';', '\t', undefined), (text, separator) => {
        try {
          readSourceTable(text, { separator, maxRows: 50 });
        } catch (e) {
          if (!(e instanceof TableError)) throw e;
        }
      }),
      200
    );
  });

  it('reads the same records whichever separator the sheet is saved with', () => {
    check(
      fc.property(
        table.filter(({ rows }) => rows.every((r) => r.some((c) => c.trim()))),
        fc.constantFrom<TableDelimiter>(',', ';', '\t'),
        ({ columns, rows }, separator) => {
          const want = readSourceTable(sheet([columns, ...rows], ','), { separator: ',', maxRows: 50 });
          expect(readSourceTable(sheet([columns, ...rows], separator), { separator, maxRows: 50 })).toEqual({
            ...want,
            table: { ...want.table, delimiter: separator }
          });
          expect(want.records).toHaveLength(rows.length);
          rows.forEach((r, i) => expect(Object.values(want.records[i]!)).toEqual(r));
        }
      )
    );
  });
});
