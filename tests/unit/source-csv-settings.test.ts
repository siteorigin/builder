/**
 * A Google Sheet or CSV link's settings (#4556): its table read as records by its columns' names, the link saved as the
 * address it is read at and checked as a source's settings are, and the columns the dialog suggests for its ID, title
 * and address.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import { columnPath, columnType, isSourceTable, readSourceTable, type SourceTable } from '@shared/csv-source';
import { readPath } from '@shared/source-paths';
import { sourceDocProblem, sourceEndpoint } from '@shared/sources';
import { addressProblem, sheetColumnSuggestions, sourceDraft, sourceForm, sourceOfCollection } from '../../src/renderer/src/lib/sources';

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
const EXPORT = `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=5`;

function project() {
  return applyOperations(createStarterState('blank', 'Stores', false), [
    {
      type: 'collection.create',
      collectionId: 'stores',
      name: 'Stores',
      kind: 'structured',
      pages: { detail: false, archive: false },
      fields: { phone: { type: 'string', label: 'Phone', default: '' } }
    } as EditOperation
  ]).state;
}

const table = (labels: string[]): SourceTable => ({
  delimiter: ',',
  headerRow: 1,
  rows: 1,
  columns: labels.map((label) => ({ label, path: columnPath(label), type: 'text' }))
});

describe('a sheet’s table (#4556)', () => {
  it('reads each row by its columns’ names, as a path reads them, wherever the columns are', () => {
    const { table: t, records } = readSourceTable('\n\nStore.ID,007,[Name],__proto__,50% off\r\nS1,a,b,c,e\r\nS2,d\r\n', { maxRows: 10 });
    expect(t.headerRow).toBe(3);
    expect(t.columns.map((c) => c.path)).toEqual(['Store%2EID', '%007', '%5BName%5D', '__proto__', '50%25 off']);
    // Each column is read where its path says, and a short row leaves the cells it lacks out.
    expect(t.columns.map((c) => readPath(records[0], c.path))).toEqual(['S1', 'a', 'b', 'c', 'e']);
    expect(records[1]).toEqual({ 'Store%2EID': 'S2', '%007': 'd' });
    expect(Object.getPrototypeOf(records[0])).toBe(Object.prototype);
    // Moved around, a column is read where it was.
    const moved = readSourceTable('007,Store.ID\r\na,S1\r\n', { maxRows: 10 });
    expect([readPath(moved.records[0], 'Store%2EID'), readPath(moved.records[0], '%007')]).toEqual(['S1', 'a']);
    // No two names make one path: a column renamed is never read in place of another.
    const names = ['Store.ID', 'Store_ID', 'Store%2EID', '007', '_007', '%007', '7', 'Stock\nCount', 'Stock%0ACount'];
    expect(new Set(names.map(columnPath)).size).toBe(names.length);
    // A header wrapped onto two lines is typed on one.
    expect(columnPath('Stock\nCount')).toBe('Stock%0ACount');
    // A path stays within what a mapping may hold, its characters written out.
    expect(() => readSourceTable(`${'%'.repeat(67)}\r\n1\r\n`, { maxRows: 10 })).toThrow(/column 1 is too long/);
  });

  it('leaves out the empty columns a spreadsheet leaves at the end, and refuses any other it can’t name', () => {
    expect(readSourceTable('id,title,,\r\n1,a,,\r\n', { maxRows: 10 }).table.columns.map((c) => c.label)).toEqual(['id', 'title']);
    expect(() => readSourceTable('id,,title\r\n1,x,a\r\n', { maxRows: 10 })).toThrow(/column 2 has no name/);
    expect(() => readSourceTable('id,title\r\n1,a,extra\r\n', { maxRows: 10 })).toThrow(/more cells/);
    expect(() => readSourceTable('id,title,id\r\n1,a,2\r\n', { maxRows: 10 })).toThrow('two columns are named alike, columns 1 and 3');
    expect(() => readSourceTable(`${'x'.repeat(101)}\r\n1\r\n`, { maxRows: 10 })).toThrow(/100 characters at most/);
    expect(() => readSourceTable('', { maxRows: 10 })).toThrow(/empty/);
    expect(() => readSourceTable('"open\r\n', { maxRows: 10 })).toThrow(/quoted field is never closed/);
    expect(() => readSourceTable('id\r\n1\r\n2\r\n', { maxRows: 2 })).not.toThrow();
    const big = ((): { tooLarge?: boolean } | undefined => {
      try {
        readSourceTable('id\r\n1\r\n2\r\n3\r\n', { maxRows: 2 });
      } catch (e) {
        return e as { tooLarge?: boolean };
      }
    })();
    expect(big?.tooLarge).toBe(true);
  });

  it('tells what a column holds by every cell that isn’t blank', () => {
    expect(columnType(['1', ' 2.5 ', '', undefined, '-3e2'])).toBe('number');
    expect(columnType(['TRUE', 'false'])).toBe('boolean');
    expect(columnType(['2026-12-08', '2026-12-09 10:30'])).toBe('date');
    expect(columnType(['https://a.example', 'http://b.example/x'])).toBe('url');
    expect(columnType(['a@b.example'])).toBe('email');
    expect(columnType(['1', '2', 'two'])).toBe('text');
    expect(columnType(['', ' '])).toBe('empty');
  });

  it('takes a table from the worker only as a table is', () => {
    const t = readSourceTable('id,title\r\n1,a\r\n', { maxRows: 10 }).table;
    expect(isSourceTable(t, 10)).toBe(true);
    expect(isSourceTable({ ...t, delimiter: '|' }, 10)).toBe(false);
    expect(isSourceTable({ ...t, rows: 11 }, 10)).toBe(false);
    expect(isSourceTable({ ...t, columns: [] }, 10)).toBe(false);
    expect(isSourceTable({ ...t, columns: [{ label: 'x', path: 'a..b', type: 'text' }] }, 10)).toBe(false);
    expect(isSourceTable({ ...t, columns: [{ label: 'x', path: 'x', type: 'colour' }] }, 10)).toBe(false);
    for (const headerRow of [0, 1.5]) expect(isSourceTable({ ...t, headerRow }, 10)).toBe(false);
    // Each path is its name's own, and no two are one.
    expect(isSourceTable({ ...t, columns: [{ label: 'a.b', path: 'a_b', type: 'text' }] }, 10)).toBe(false);
    expect(isSourceTable({ ...t, columns: [t.columns[0], { ...t.columns[0], label: 'ID' }] }, 10)).toBe(false);
  });
});

describe('a sheet’s settings (#4556)', () => {
  it('save the link as the address it is read at, and read back into the same form', () => {
    const state = project();
    const form = sourceForm(state, state.collections.stores.settings, undefined);
    const draft = sourceDraft(
      {
        ...form,
        adapter: 'csv',
        url: ` https://docs.google.com/spreadsheets/d/${ID}/edit#gid=5 `,
        mapping: { externalId: 'Store_ID', title: 'Name', 'values.phone': 'Phone' }
      },
      'stores'
    );
    expect(draft).toMatchObject({
      adapter: 'csv',
      config: { url: EXPORT },
      mapping: { externalId: 'Store_ID', title: 'Name', values: { phone: 'Phone' } }
    });
    if (typeof draft === 'string') return;
    const saved = applyOperations(state, [{ ...draft, type: 'source.upsert' } as EditOperation]).state;
    expect(sourceDocProblem(saved.sources!.stores, 'stores')).toBeNull();
    expect(sourceEndpoint(saved.sources!.stores)).toEqual({ host: 'docs.google.com', where: EXPORT });
    const again = sourceForm(saved, saved.collections.stores.settings, sourceOfCollection(saved, 'stores'));
    expect(sourceDraft(again, 'stores')).toEqual(draft);
  });

  it('say what is wrong with a link that can’t be read, at its field and as the form’s problem', () => {
    const state = project();
    const form = { ...sourceForm(state, state.collections.stores.settings, undefined), adapter: 'csv' as const };
    expect(addressProblem({ ...form, url: '' })).toBeNull();
    expect(addressProblem({ ...form, url: 'docs dot google' })).toMatch(/can’t be read/);
    expect(addressProblem({ ...form, url: 'http://data.example.org/a.csv' })).toMatch(/https:\/\//);
    expect(addressProblem({ ...form, url: 'https://localhost:3000/a.csv' })).toMatch(/this computer or a private network/);
    expect(sourceDraft({ ...form, url: 'https://10.0.0.4/a.csv' }, 'stores')).toMatch(/private network/);
  });

  it('are refused as saved settings unless the address is the one its link is read at', () => {
    const doc = (url: string) => ({
      schemaVersion: 1,
      id: 'stores',
      name: 'Stores',
      adapter: 'csv',
      collectionId: 'stores',
      config: { url }
    });
    expect(sourceDocProblem(doc(EXPORT), 'stores')).toBeNull();
    expect(sourceDocProblem(doc('https://data.example.org/stores.tsv'), 'stores')).toBeNull();
    expect(sourceDocProblem(doc(`https://docs.google.com/spreadsheets/d/${ID}/edit`), 'stores')).toMatch(/the one its link is read at/);
    expect(sourceDocProblem(doc(`https://docs.google.com/spreadsheets/d/${ID}/pubhtml`), 'stores')).toMatch(/the one its link is read at/);
    expect(sourceDocProblem(doc('http://data.example.org/stores.csv'), 'stores')).not.toBeNull();
    expect(sourceDocProblem(doc('https://192.168.0.2/stores.csv'), 'stores')).toMatch(/private network/);
    expect(sourceDocProblem({ ...doc(EXPORT), config: { url: EXPORT, method: 'POST' } }, 'stores')).toMatch(/does not take/);
  });
});

describe('the columns the dialog suggests for a sheet (#4556)', () => {
  it('suggests a column named as the default is in another case, or by the next name, only where none is chosen', () => {
    expect(sheetColumnSuggestions(table(['ID', 'Name', 'Slug']), {})).toEqual({ externalId: 'ID', title: 'Name', slug: 'Slug' });
    // A default the sheet has is read without a suggestion; a choice already made stands. An address has no default: a
    // slug column is only ever read once it is chosen.
    expect(sheetColumnSuggestions(table(['id', 'Title', 'name']), { title: 'name' })).toEqual({});
    expect(sheetColumnSuggestions(table(['id', 'title', 'slug']), {})).toEqual({ slug: 'slug' });
    expect(sheetColumnSuggestions(table(['Id', 'Store']), { externalId: ' ' })).toEqual({ externalId: 'Id' });
  });

  it('suggests nothing for a detail two columns could be', () => {
    expect(sheetColumnSuggestions(table(['ID', 'iD ', 'Name']), {})).toEqual({ title: 'Name' });
    expect(sheetColumnSuggestions(table(['Title ', 'TITLE', 'Name']), {})).toEqual({});
    expect(sheetColumnSuggestions(table(['id', 'title', 'Slug', 'SLUG']), {})).toEqual({});
  });
});
