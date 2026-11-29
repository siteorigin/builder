/**
 * Records from a spreadsheet or JSON file into a structured collection, and its entries out to a spreadsheet (#1917):
 * the file read as a table, its columns suggested for the collection's title, slug, excerpt and fields, each cell
 * checked as its field holds it, records naming entries already here by slug alone, and the whole import one batch the
 * engine accepts.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { orderedEntries } from '@shared/collections';
import { applyOperations } from '@engine/apply';
import { csvText } from '@shared/csv';
import { MAX_RECORD_ROWS, RecordFileError, readCsvTable, readJsonTable, readRecordTable } from '@shared/record-table';
import { collectionSheet, fieldsLeftOut, planRecordImport, recordTargets, suggestMapping, type RecordMapping } from '@engine/record-import';

/** A Business site with Courses: records at /courses/, with a code, a duration, tuition, a level, a start date, a page and a summary. */
function courses(): ProjectState {
  const s = createStarterState('business', 'Riverside College', false);
  const text = (label: string, extra: object = {}) => ({ type: 'string', label, default: '', ...extra });
  return applyOperations(s, [
    {
      type: 'collection.create',
      collectionId: 'courses',
      name: 'Courses',
      kind: 'structured',
      hasBody: false,
      pages: { detail: true, archive: true },
      route: '/courses/',
      fields: {
        code: text('Course code'),
        duration: { type: 'number', label: 'Duration', default: 0, min: 0 },
        tuition: { type: 'number', label: 'Tuition', default: 0 },
        online: { type: 'boolean', label: 'Online', default: false },
        level: { type: 'enum', label: 'Level', default: 'intro', options: [{ value: 'intro', label: 'Introductory' }, { value: 'adv', label: 'Advanced' }] },
        starts: { type: 'date', label: 'Starts', default: '' },
        site: { type: 'link', label: 'Course site', default: { type: 'none', target: '' } },
        summary: { type: 'richtext', label: 'Summary', default: [] },
        room: text('Room', { default: 'TBA' }),
        photo: { type: 'image', label: 'Photo', default: { src: '', alt: '' } }
      }
    },
    { type: 'entry.create', collectionId: 'courses', entryId: 'en_summer01', title: 'Summer', slug: 'summer', draft: false, values: { tuition: 900, room: '' } },
    { type: 'redirect.add', from: '/courses/old-soils/', pageId: s.site.homePageId }
  ] as EditOperation[]).state;
}

const csv = (rows: string[][]) => readCsvTable('courses.csv', csvText(rows));
const plan = (s: ProjectState, rows: string[][], existing: 'skip' | 'update' = 'skip', mapping?: RecordMapping) => {
  const table = csv(rows);
  return planRecordImport(s, 'courses', table, mapping ?? suggestMapping(s.collections.courses, table.columns), existing);
};
const apply = (s: ProjectState, p: ReturnType<typeof plan>) => applyOperations(s, p.records.map((r) => r.op)).state;
const bySlug = (s: ProjectState, slug: string) => Object.values(s.collections.courses.entries).find((e) => e.slug === slug)!;

describe('reading a file of records', () => {
  it('reads a CSV file’s header as its columns, and a short row’s missing cells as left out', () => {
    const t = readCsvTable('c.csv', 'title,code,,code\nSoils,S1,x,y\nBotany,B2\n');
    expect(t.columns).toEqual(['title', 'code', '', 'code']);
    expect(t.rows).toEqual([
      ['Soils', 'S1', 'x', 'y'],
      ['Botany', 'B2']
    ]);
    expect(t.rows[1][2]).toBeUndefined();
  });

  it('refuses a row with more cells than columns, an empty file, and one with more rows than an import takes', () => {
    expect(() => readCsvTable('c.csv', 'title\nSoils,extra\n')).toThrow(/Row 2 of c.csv has more cells/);
    // An empty cell past the last column is a separator a spreadsheet left, not a value.
    expect(readCsvTable('c.csv', 'title,code\nSoils,S1,\n').rows).toEqual([['Soils', 'S1']]);
    expect(() => readCsvTable('c.csv', '')).toThrow(RecordFileError);
    expect(() => readCsvTable('c.csv', 'title\n')).toThrow(/no rows under its header/);
    expect(() => readCsvTable('c.csv', `title\n${'x\n'.repeat(MAX_RECORD_ROWS + 1)}`)).toThrow(/at most 1,000/);
    expect(readCsvTable('c.csv', `title\n${'x\n'.repeat(MAX_RECORD_ROWS)}`).rows).toHaveLength(MAX_RECORD_ROWS);
  });

  it('reads a JSON list of objects, or the one list an object holds, with every key as a column', () => {
    const t = readJsonTable('c.json', JSON.stringify({ total: 2, items: [{ title: 'Soils', tuition: 1200 }, { title: 'Botany', online: true, tuition: null }] }));
    expect(t.columns).toEqual(['title', 'tuition', 'online']);
    expect(t.rows).toEqual([
      ['Soils', 1200, undefined],
      ['Botany', null, true]
    ]);
    expect(readRecordTable('c.JSON', '[{"title":"A"}]').format).toBe('json');
    expect(() => readJsonTable('c.json', '{"a":[{"x":1}],"b":[{"y":2}]}')).toThrow(/several lists of records/);
    expect(() => readJsonTable('c.json', '[{"title":"A"},3]')).toThrow(/Record 2 of c.json is not an object/);
    expect(() => readJsonTable('c.json', '{"title":"A"}')).toThrow(/no list of records/);
    expect(() => readJsonTable('c.json', '[{"title":')).toThrow(/isn’t JSON/);
  });
});

describe('mapping a file’s columns', () => {
  it('offers the title, slug, excerpt and every field a file can fill, and names those it can’t', () => {
    const c = courses().collections.courses;
    expect(recordTargets(c)).toEqual(['title', 'slug', 'excerpt', 'field:code', 'field:duration', 'field:tuition', 'field:online', 'field:level', 'field:starts', 'field:site', 'field:summary', 'field:room']);
    expect(fieldsLeftOut(c)).toEqual(['Photo']);
  });

  it('suggests a target a column names exactly or in other words, and leaves one two columns would take', () => {
    const c = courses().collections.courses;
    expect(suggestMapping(c, ['Title', 'Course code', 'TUITION', 'Notes', 'field.level', 'Starts'])).toEqual(['title', 'field:code', 'field:tuition', null, 'field:level', 'field:starts']);
    expect(suggestMapping(c, ['title', 'Title', 'code'])).toEqual([null, null, 'field:code']);
  });
});

describe('planning an import into a structured collection', () => {
  it('makes each record a draft entry with its fields, at its slug or one made from its title', () => {
    const s = courses();
    const p = plan(s, [
      ['title', 'slug', 'code', 'duration', 'tuition', 'online', 'level', 'starts', 'site', 'summary'],
      ['Soil science', '', 'SOIL-101', '12', '1200', 'yes', 'Advanced', '2027-01-10', 'https://example.com/soil', 'Learn **soils**.\n\n- Loam\n- Clay'],
      ['Botany', 'plants', '0012', '', '-12.5', 'false', 'intro', '2027-02-01T09:00:00Z', '', '']
    ]);
    expect(p.problems).toEqual([]);
    expect([p.creates, p.updates, p.existing]).toEqual([2, 0, 0]);
    const after = apply(s, p);
    const soil = bySlug(after, 'soil-science');
    expect(soil).toMatchObject({ title: 'Soil science', draft: true, values: { code: 'SOIL-101', duration: 12, tuition: 1200, online: true, level: 'adv', starts: '2027-01-10', site: { type: 'url', target: 'https://example.com/soil' } } });
    expect(soil.values.summary).toEqual([
      { type: 'p', spans: [{ text: 'Learn ' }, { text: 'soils', strong: true }, { text: '.' }] },
      { type: 'ul', items: [[{ text: 'Loam' }], [{ text: 'Clay' }]] }
    ]);
    // A code keeps its leading zeros: it is text, not a number.
    expect(bySlug(after, 'plants').values).toEqual({ code: '0012', tuition: -12.5, online: false, level: 'intro', starts: '2027-02-01' });
  });

  it('never updates an entry a record names only by title: it is a new draft at a free slug (the counterexample)', () => {
    const s = courses();
    const p = plan(s, [['title', 'tuition'], ['Summer', '1200']], 'update');
    expect(p.problems).toEqual([]);
    expect([p.creates, p.updates, p.existing]).toEqual([1, 0, 0]);
    const after = apply(s, p);
    expect(bySlug(after, 'summer')).toMatchObject({ draft: false, values: { tuition: 900 } });
    expect(bySlug(after, 'summer-2')).toMatchObject({ title: 'Summer', draft: true, values: { tuition: 1200 } });
  });

  it('skips the entries a record’s slug names, or updates only the cells it maps, leaving what it leaves out', () => {
    const s = courses();
    const rows = [['slug', 'title', 'tuition', 'room'], ['summer', 'Summer school', '1500'], ['winter', 'Winter', '800', 'B2']];
    const skipping = plan(s, rows, 'skip');
    expect([skipping.creates, skipping.updates, skipping.existing]).toEqual([1, 0, 1]);
    expect(apply(s, skipping).collections.courses.entries.en_summer01.title).toBe('Summer');
    const updating = plan(s, rows, 'update');
    expect(updating.problems).toEqual([]);
    expect([updating.creates, updating.updates]).toEqual([1, 1]);
    const after = apply(s, updating);
    // Its room cell is left out of the short row: its own blank room stays, and it stays published.
    expect(after.collections.courses.entries.en_summer01).toMatchObject({ title: 'Summer school', draft: false, values: { tuition: 1500, room: '' } });
  });

  it('clears what a blank cell maps to, and changes nothing a cell already holds', () => {
    const s = applyOperations(courses(), [{ type: 'entry.update', collectionId: 'courses', entryId: 'en_summer01', excerpt: 'Long days.', values: { code: 'S-1' } }] as EditOperation[]).state;
    const p = plan(s, [['slug', 'title', 'excerpt', 'code', 'tuition'], ['summer', 'Summer', '', '', '900']], 'update');
    expect(p.records.map((r) => r.op)).toEqual([{ type: 'entry.update', collectionId: 'courses', entryId: 'en_summer01', excerpt: null, values: { code: null } }]);
    const after = apply(s, p);
    expect(after.collections.courses.entries.en_summer01.excerpt).toBeUndefined();
    expect(after.collections.courses.entries.en_summer01.values).toEqual({ tuition: 900, room: '' });
    const again = plan(after, [['slug', 'title', 'excerpt', 'code', 'tuition'], ['summer', 'Summer', '', '', '900']], 'update');
    expect([again.updates, again.unchanged, again.records.length]).toEqual([0, 1, 0]);
  });

  it('names each cell its field can’t hold, by row and column, and plans nothing then', () => {
    const p = plan(courses(), [
      ['title', 'tuition', 'starts', 'level', 'online', 'duration'],
      ['Soils', '1,200', '11/18/2026', 'Expert', 'maybe', '-3'],
      ['', '5', '', '', '', '']
    ]);
    expect(p.problems).toEqual([
      'Row 2, tuition: “1,200” is not a number written with digits and a point, such as 1200 or 12.5.',
      'Row 2, starts: “11/18/2026” is not a date written YYYY-MM-DD, such as 2026-11-18.',
      'Row 2, level: “Expert” is not one of its choices (Introductory, Advanced).',
      'Row 2, online: “maybe” is not yes or no (true or false).',
      'Row 2, duration: must be at least 0.',
      'Row 3, title: the title is blank, and an entry needs one.'
    ]);
  });

  it('refuses a slug that is no slug, one two records share, and one another address has', () => {
    const p = plan(courses(), [['title', 'slug'], ['A', 'not/a slug'], ['B', 'same'], ['C', 'Same'], ['D', 'old-soils']]);
    expect(p.problems).toEqual([
      'Row 2, slug: “not/a slug” is not a slug. Use up to 60 lowercase letters, numbers and hyphens, starting with a letter or number.',
      'Row 3 and row 4 both have the slug “same”: give each its own.',
      'Row 5, slug: /courses/old-soils/ is already the address of the old address of “Home”. Give the entry another slug.'
    ]);
  });

  it('gives a record its slug before any slug made from a title can take it', () => {
    const s = courses();
    const p = plan(s, [['title', 'slug'], ['Soils', ''], ['Clay', 'soils']]);
    expect(p.problems).toEqual([]);
    const after = apply(s, p);
    expect(bySlug(after, 'soils').title).toBe('Clay');
    expect(bySlug(after, 'soils-2').title).toBe('Soils');
  });

  it('says once that new entries need a title when no column holds it', () => {
    const p = plan(courses(), [['code'], ['A'], ['B']]);
    expect(p.problems).toEqual(['All 2 records would be new entries, which need a title: choose the column with each entry’s title.']);
    expect(plan(courses(), [['slug', 'tuition'], ['summer', '1']], 'update').problems).toEqual([]);
  });

  it('refuses a collection synced from a source, and one no longer in the project', () => {
    const s = courses();
    s.collections.courses.settings.sourceId = 'feed';
    const table = csv([['title'], ['A']]);
    expect(planRecordImport(s, 'courses', table, ['title'], 'skip').problems).toEqual(['The Courses collection is synced from an external source, which writes its entries. Detach it to a local collection, then import again.']);
    expect(planRecordImport(courses(), 'gone', table, ['title'], 'skip').problems).toEqual(['That collection is no longer in the project.']);
  });

  it('reads a JSON file’s values as they are, and a null as a blank', () => {
    const s = courses();
    const table = readJsonTable('c.json', JSON.stringify([{ slug: 'summer', title: 'Summer', tuition: 1000, room: null, online: true }, { title: 'Clay', tuition: 7, code: 12 }]));
    const p = planRecordImport(s, 'courses', table, suggestMapping(s.collections.courses, table.columns), 'update');
    expect(p.problems).toEqual([]);
    const after = apply(s, p);
    // Its room was its own blank, which a null leaves as it is.
    expect(after.collections.courses.entries.en_summer01.values).toEqual({ tuition: 1000, room: '', online: true });
    expect(bySlug(after, 'clay').values).toEqual({ tuition: 7, code: '12' });
  });

  it('names the record the engine refuses', () => {
    const s = courses();
    const table = csv([['title', 'site'], ['A', 'https://example.com'], ['B', 'nowhere']]);
    const p = planRecordImport(s, 'courses', table, ['title', 'field:site'], 'skip');
    expect(p.problems).toHaveLength(1);
    expect(p.problems[0]).toMatch(/^Row 3, site: "nowhere" is not a page ID/);
  });
});

describe('a collection as a spreadsheet', () => {
  it('writes every entry, drafts too, and imports back changing nothing', () => {
    let s = courses();
    s = apply(s, plan(s, [
      ['title', 'slug', 'excerpt', 'code', 'tuition', 'online', 'level', 'starts', 'site', 'summary'],
      ['Soil science', 'soil', 'Dig in, "deeply"', 'SOIL-101', '1200', 'yes', 'adv', '2027-01-10', 'https://example.com/soil', 'Learn **soils**.\n\n- Loam\n- Clay'],
      ['Botany', '', '', '0012', '', '', '', '', '', '']
    ]));
    s = applyOperations(s, [{ type: 'entry.update', collectionId: 'courses', entryId: Object.values(s.collections.courses.entries).find((e) => e.slug === 'botany')!.id, values: { site: { type: 'page', target: s.site.homePageId } } }] as EditOperation[]).state;
    const sheet = collectionSheet(s, 'courses');
    expect(sheet[0]).toEqual(['slug', 'title', 'excerpt', 'code', 'duration', 'tuition', 'online', 'level', 'starts', 'site', 'summary', 'room']);
    // In the collection's own order: newest first, here.
    expect(sheet.slice(1).map((r) => r[0])).toEqual(orderedEntries(s.collections.courses).map((e) => e.slug));
    expect(sheet.slice(1).map((r) => r[0]).sort()).toEqual(['botany', 'soil', 'summer']);
    expect(sheet.find((r) => r[0] === 'soil')).toEqual(['soil', 'Soil science', 'Dig in, "deeply"', 'SOIL-101', '', '1200', 'true', 'adv', '2027-01-10', 'https://example.com/soil', 'Learn **soils**.\n\n- Loam\n- Clay', '']);
    expect(sheet.find((r) => r[0] === 'botany')![9]).toBe('/');
    // Summer's own blank room is written blank, as its other fields with no value of their own are.
    expect(sheet.find((r) => r[0] === 'summer')).toEqual(['summer', 'Summer', '', '', '', '900', '', '', '', '', '', '']);
    const back = plan(s, sheet.map((r) => [...r]), 'update');
    expect(back.problems).toEqual([]);
    expect([back.creates, back.updates, back.unchanged, back.existing]).toEqual([0, 0, 3, 3]);
  });

  it('names a field called as a built-in one apart from it', () => {
    const s = applyOperations(courses(), [{ type: 'collection.update', collectionId: 'courses', fields: { ...courses().collections.courses.settings.fields, title: { type: 'string', label: 'Job title', default: '' } } }] as EditOperation[]).state;
    const header = collectionSheet(s, 'courses')[0];
    expect(header).toContain('field.title');
    expect(suggestMapping(s.collections.courses, header)[header.indexOf('field.title')]).toBe('field:title');
    expect(suggestMapping(s.collections.courses, header)[header.indexOf('title')]).toBe('title');
  });
});
