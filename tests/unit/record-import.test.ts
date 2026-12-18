/**
 * Records from a spreadsheet or JSON file into a structured collection, and its entries out to a spreadsheet (#1917):
 * the file read as a table, its columns suggested for the collection's title, slug, excerpt and fields, each cell
 * checked as its field holds it, records naming entries already here by slug alone, and the whole import one batch the
 * engine accepts.
 */
import { describe, expect, it } from 'vitest';
import webflowPosts from './fixtures/webflow/blog-posts.csv?raw';
import notionPosts from './fixtures/notion/posts.csv?raw';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { deliveredEntries, orderedEntries, routeOwners } from '@shared/collections';
import { withPublished } from '@shared/published';
import { publishedState } from '@engine/published-state';
import { applyOperations } from '@pipeline/apply';
import { csvText } from '@shared/csv';
import { MAX_RECORD_COLUMNS, MAX_RECORD_ROWS, RecordFileError, readCsvTable, readJsonTable, readRecordTable } from '@shared/record-table';
import {
  collectionSheet,
  fieldsLeftOut,
  isWebflowExport,
  planRecordImport,
  recordTargets,
  suggestMapping,
  type RecordMapping
} from '@pipeline/record-import';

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
        level: {
          type: 'enum',
          label: 'Level',
          default: 'intro',
          options: [
            { value: 'intro', label: 'Introductory' },
            { value: 'adv', label: 'Advanced' }
          ]
        },
        starts: { type: 'date', label: 'Starts', default: '' },
        site: { type: 'link', label: 'Course site', default: { type: 'none', target: '' } },
        summary: { type: 'richtext', label: 'Summary', default: [] },
        room: text('Room', { default: 'TBA' }),
        photo: { type: 'image', label: 'Photo', default: { src: '', alt: '' } }
      }
    },
    {
      type: 'entry.create',
      collectionId: 'courses',
      entryId: 'en_summer01',
      title: 'Summer',
      slug: 'summer',
      draft: false,
      values: { tuition: 900, room: '' }
    },
    { type: 'redirect.add', from: '/courses/old-soils/', pageId: s.site.homePageId }
  ] as EditOperation[]).state;
}

const csv = (rows: string[][]) => readCsvTable('courses.csv', csvText(rows));
const plan = (s: ProjectState, rows: string[][], existing: 'skip' | 'update' = 'skip', mapping?: RecordMapping) => {
  const table = csv(rows);
  return planRecordImport(s, 'courses', table, mapping ?? suggestMapping(s.collections.courses, table.columns), existing);
};
const apply = (s: ProjectState, p: ReturnType<typeof plan>) =>
  applyOperations(
    s,
    p.records.map((r) => r.op)
  ).state;
const bySlug = (s: ProjectState, slug: string) => Object.values(s.collections.courses.entries).find((e) => e.slug === slug)!;

describe('reading a file of records', () => {
  it('reads a CSV file’s header as its columns, and a short row’s missing cells as left out', () => {
    const t = readCsvTable('c.csv', 'title, code ,,code\nSoils,S1,x,y\nBotany,B2\n');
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
    const columns = (n: number) => `${Array.from({ length: n }, (_, i) => `c${i}`).join(',')}\n${','.repeat(n - 1)}x\n`;
    expect(readCsvTable('c.csv', columns(MAX_RECORD_COLUMNS)).columns).toHaveLength(MAX_RECORD_COLUMNS);
    expect(() => readCsvTable('c.csv', columns(MAX_RECORD_COLUMNS + 1))).toThrow(/129 columns: a collection imports at most 128/);
  });

  it('numbers records as a spreadsheet numbers its rows, blank rows counted, and refuses a blank first row', () => {
    const t = readCsvTable('c.csv', 'title,tuition\n\nSoils,"12,34"\n\n\nClay,"a ""b"" c"\n');
    expect(t.rows).toEqual([
      ['Soils', '12,34'],
      ['Clay', 'a "b" c']
    ]);
    expect(t.rowNumbers).toEqual([3, 6]);
    const p = planRecordImport(courses(), 'courses', t, ['title', 'field:tuition'], 'skip');
    expect(p.problems[0]).toMatch(/^Row 3, tuition: /);
    // A blank first row would leave Alice to name the column, and her record lost.
    expect(() => readCsvTable('c.csv', '\r\nAlice\r\nBob\r\n')).toThrow(/starts with an empty row/);
    expect(() => readCsvTable('c.csv', 'title\n"North"West\n')).toThrow(/row 2 has text after a quoted field’s closing quote/);
  });

  it('reads a JSON list of objects, or the one list an object holds, with every key as a column', () => {
    const t = readJsonTable(
      'c.json',
      JSON.stringify({
        total: 2,
        items: [
          { title: 'Soils', tuition: 1200 },
          { title: 'Botany', online: true, tuition: null }
        ]
      })
    );
    expect(t.columns).toEqual(['title', 'tuition', 'online']);
    expect(t.rows).toEqual([
      ['Soils', 1200, undefined],
      ['Botany', null, true]
    ]);
    expect(readRecordTable('c.JSON', '[{"title":"A"}]').format).toBe('json');
    expect(readJsonTable('c.json', '﻿[{"title":"A"}]').rows).toEqual([['A']]);
    expect(() => readJsonTable('c.json', '{"a":[{"x":1}],"b":[{"y":2}]}')).toThrow(/several lists of records/);
    expect(() => readJsonTable('c.json', '[{"title":"A"},3]')).toThrow(/Record 2 of c.json is not an object/);
    expect(() => readJsonTable('c.json', '{"title":"A"}')).toThrow(/no list of records/);
    expect(() => readJsonTable('c.json', '[{"title":')).toThrow(/isn’t JSON/);
  });
});

describe('mapping a file’s columns', () => {
  it('offers the title, slug, excerpt and every field a file can fill, and names those it can’t', () => {
    const c = courses().collections.courses;
    expect(recordTargets(c)).toEqual([
      'title',
      'slug',
      'excerpt',
      'status',
      'archived',
      'publishedAt',
      'updatedAt',
      'author',
      'field:code',
      'field:duration',
      'field:tuition',
      'field:online',
      'field:level',
      'field:starts',
      'field:site',
      'field:summary',
      'field:room',
      'field:photo'
    ]);
    // A picture is filled from its web address (#5394); a gallery is still chosen in the editor.
    expect(fieldsLeftOut(c)).toEqual([]);
    const more = applyOperations(courses(), [
      {
        type: 'collection.update',
        collectionId: 'courses',
        fields: {
          ...c.settings.fields,
          lead: { type: 'reference', label: 'Lead', collection: 'courses', default: '' },
          shots: { type: 'gallery', label: 'Shots', default: [] }
        }
      }
    ] as EditOperation[]).state.collections.courses;
    expect(fieldsLeftOut(more)).toEqual(['Shots']);
    expect(recordTargets(more)).toContain('field:lead');
    expect(recordTargets(more)).not.toContain('field:shots');
  });

  it('matches a field’s name as it is spelled before matching it in any case', () => {
    const s = applyOperations(courses(), [
      {
        type: 'collection.update',
        collectionId: 'courses',
        fields: {
          courseID: { type: 'string', label: 'Course ID', default: '' },
          courseId: { type: 'string', label: 'Course number', default: '' }
        }
      }
    ] as EditOperation[]).state;
    expect(suggestMapping(s.collections.courses, ['courseID', 'courseId'])).toEqual(['field:courseID', 'field:courseId']);
    expect(suggestMapping(s.collections.courses, ['COURSEID'])).toEqual([null]);
  });

  it('suggests a target a column names exactly or in other words, and leaves one two columns would take', () => {
    const c = courses().collections.courses;
    expect(suggestMapping(c, ['Title', 'Course code', 'TUITION', 'Notes', 'field.level', 'Starts'])).toEqual([
      'title',
      'field:code',
      'field:tuition',
      null,
      'field:level',
      'field:starts'
    ]);
    expect(suggestMapping(c, ['title', 'Title', 'code'])).toEqual([null, null, 'field:code']);
  });
});

describe('planning an import into a structured collection', () => {
  it('makes each record a draft entry with its fields, at its slug or one made from its title', () => {
    const s = courses();
    const p = plan(s, [
      ['title', 'slug', 'code', 'duration', 'tuition', 'online', 'level', 'starts', 'site', 'summary'],
      [
        'Soil science',
        '',
        'SOIL-101',
        '12',
        '1200',
        'yes',
        'Advanced',
        '2027-01-10',
        'https://example.com/soil',
        'Learn **soils**.\n\n- Loam\n- Clay'
      ],
      ['Botany', 'plants', '0012', '', '-12.5', 'false', 'intro', '2027-02-01T09:00:00Z', '', '']
    ]);
    expect(p.problems).toEqual([]);
    expect([p.creates, p.updates, p.existing]).toEqual([2, 0, 0]);
    const after = apply(s, p);
    const soil = bySlug(after, 'soil-science');
    expect(soil).toMatchObject({
      title: 'Soil science',
      draft: true,
      values: {
        code: 'SOIL-101',
        duration: 12,
        tuition: 1200,
        online: true,
        level: 'adv',
        starts: '2027-01-10',
        site: { type: 'url', target: 'https://example.com/soil' }
      }
    });
    expect(soil.values.summary).toEqual([
      { type: 'p', spans: [{ text: 'Learn ' }, { text: 'soils', strong: true }, { text: '.' }] },
      { type: 'ul', items: [[{ text: 'Loam' }], [{ text: 'Clay' }]] }
    ]);
    // A code keeps its leading zeros: it is text, not a number. A record giving its slug is a draft too.
    expect(bySlug(after, 'plants')).toMatchObject({ draft: true });
    expect(bySlug(after, 'plants').values).toEqual({ code: '0012', tuition: -12.5, online: false, level: 'intro', starts: '2027-02-01' });
  });

  it('never updates an entry a record names only by title: it is a new draft at a free slug (the counterexample)', () => {
    const s = courses();
    const p = plan(
      s,
      [
        ['title', 'tuition'],
        ['Summer', '1200']
      ],
      'update'
    );
    expect(p.problems).toEqual([]);
    expect([p.creates, p.updates, p.existing]).toEqual([1, 0, 0]);
    const after = apply(s, p);
    expect(bySlug(after, 'summer')).toMatchObject({ draft: false, values: { tuition: 900 } });
    expect(bySlug(after, 'summer-2')).toMatchObject({ title: 'Summer', draft: true, values: { tuition: 1200 } });
  });

  it('shortens a title longer than an entry’s at a word, as a WordPress post’s, naming its record, rather than stopping the import (#5634)', () => {
    const s = courses();
    const long =
      'What we learned from a whole year of keeping a notebook in the shed: the weather, the sowing dates, the slugs, the harvests, the volunteers who came and went, and the one week in August when absolutely everything seemed to ripen at once';
    expect(long.length).toBeGreaterThan(200);
    // No space to cut at: cut at the most, never between the two halves of an emoji.
    const unbroken = `${'x'.repeat(198)}😀${'y'.repeat(10)}`;
    // Its whole title would make the slug garden-notebook: the title it has makes garden.
    const garden = `Garden${'!'.repeat(192)} notebook`;
    const p = plan(s, [
      ['title', 'slug'],
      ['Soils', ''],
      [long, ''],
      [unbroken, 'unbroken'],
      [garden, '']
    ]);
    expect(p.problems).toEqual([]);
    expect(p.creates).toBe(4);
    expect(p.shortened).toEqual([1, 2, 3]);
    const after = apply(s, p);
    const shed = Object.values(after.collections.courses.entries).find((e) => e.title.startsWith('What we learned'))!;
    expect(shed.title).toBe(
      'What we learned from a whole year of keeping a notebook in the shed: the weather, the sowing dates, the slugs, the harvests, the volunteers who came and went, and the one week in August when…'
    );
    expect(shed.title.length).toBeLessThanOrEqual(200);
    // Its slug is made from the title it has.
    expect(shed.slug).toMatch(/^what-we-learned-from-a-whole-year/);
    expect(bySlug(after, 'unbroken').title).toBe(`${'x'.repeat(198)}…`);
    expect(bySlug(after, 'soils').title).toBe('Soils');
    expect(bySlug(after, 'garden').title).toBe(`Garden${'!'.repeat(192)}…`);

    // Imported again to update them, the titles they have already are the shortened ones: nothing to shorten or change.
    const again = plan(
      after,
      [
        ['title', 'slug'],
        [long, shed.slug!],
        [unbroken, 'unbroken']
      ],
      'update'
    );
    expect(again.problems).toEqual([]);
    expect(again.shortened).toEqual([]);
    expect([again.updates, again.unchanged]).toEqual([0, 2]);
    // A title changed here, at the address the file names it by, is shortened again from the file's, and said.
    const renamed = applyOperations(after, [
      { type: 'entry.update', collectionId: 'courses', entryId: shed.id, title: 'The shed notebook', slug: shed.slug! }
    ] as EditOperation[]).state;
    const back = plan(
      renamed,
      [
        ['title', 'slug'],
        [long, shed.slug!]
      ],
      'update'
    );
    expect(back.problems).toEqual([]);
    expect(back.shortened).toEqual([0]);
    expect(apply(renamed, back).collections.courses.entries[shed.id].title).toBe(shed.title);
  });

  it('numbers a slug made from a title that is a name Windows keeps for a device, as it numbers one already held', () => {
    const s = courses();
    const p = plan(s, [['title'], ['Aux'], ['Con']]);
    expect(p.problems).toEqual([]);
    const after = apply(s, p);
    expect([bySlug(after, 'aux-2')?.title, bySlug(after, 'con-2')?.title]).toEqual(['Aux', 'Con']);
  });

  it('skips the entries a record’s slug names, or updates only the cells it maps, leaving what it leaves out', () => {
    const s = courses();
    // Its slug the one its title made, as an entry added in the editor has (#6936).
    delete s.collections.courses.entries.en_summer01.slugSet;
    const rows = [
      ['slug', 'title', 'tuition', 'room'],
      ['summer', 'Summer school', '1500'],
      ['winter', 'Winter', '800', 'B2']
    ];
    const skipping = plan(s, rows, 'skip');
    expect([skipping.creates, skipping.updates, skipping.existing]).toEqual([1, 0, 1]);
    expect(apply(s, skipping).collections.courses.entries.en_summer01.title).toBe('Summer');
    const updating = plan(s, rows, 'update');
    expect(updating.problems).toEqual([]);
    expect([updating.creates, updating.updates, updating.existing]).toEqual([1, 1, 1]);
    const after = apply(s, updating);
    // Its room cell is left out of the short row: its own blank room stays, and it stays published. Its new title leaves
    // it at the slug the record names it by, for the next import to find it there (#6936).
    expect(after.collections.courses.entries.en_summer01).toMatchObject({
      title: 'Summer school',
      slug: 'summer',
      draft: false,
      values: { tuition: 1500, room: '' }
    });
    // Named by its slug, it stays at it when renamed here too, and the file updates it again rather than adding one.
    const renamed = applyOperations(after, [
      { type: 'entry.update', collectionId: 'courses', entryId: 'en_summer01', title: 'Summer term' }
    ] as EditOperation[]).state;
    expect(renamed.collections.courses.entries.en_summer01.slug).toBe('summer');
    const again = plan(renamed, rows, 'update');
    expect([again.creates, again.updates]).toEqual([0, 1]);
    expect(again.records.find((r) => r.op.type === 'entry.update')?.op).toMatchObject({ entryId: 'en_summer01', slug: 'summer' });
    // A record changing only a field names it by its slug too, which a rename here then leaves.
    const fieldOnly = apply(
      s,
      plan(
        s,
        [
          ['slug', 'room'],
          ['summer', 'B3']
        ],
        'update'
      )
    );
    const retitled = applyOperations(fieldOnly, [
      { type: 'entry.update', collectionId: 'courses', entryId: 'en_summer01', title: 'Summer term' }
    ] as EditOperation[]).state;
    expect(retitled.collections.courses.entries.en_summer01.slug).toBe('summer');
  });

  it('clears what a blank cell maps to, and changes nothing a cell already holds', () => {
    const s = applyOperations(courses(), [
      { type: 'entry.update', collectionId: 'courses', entryId: 'en_summer01', excerpt: 'Long days.', values: { code: 'S-1' } }
    ] as EditOperation[]).state;
    const p = plan(
      s,
      [
        ['slug', 'title', 'excerpt', 'code', 'tuition'],
        ['summer', 'Summer', '', '', '900']
      ],
      'update'
    );
    expect(p.records.map((r) => r.op)).toEqual([
      { type: 'entry.update', collectionId: 'courses', entryId: 'en_summer01', excerpt: null, values: { code: null }, slug: 'summer' }
    ]);
    const after = apply(s, p);
    expect(after.collections.courses.entries.en_summer01.excerpt).toBeUndefined();
    expect(after.collections.courses.entries.en_summer01.values).toEqual({ tuition: 900, room: '' });
    const again = plan(
      after,
      [
        ['slug', 'title', 'excerpt', 'code', 'tuition'],
        ['summer', 'Summer', '', '', '900']
      ],
      'update'
    );
    expect([again.updates, again.unchanged, again.records.length]).toEqual([0, 1, 0]);
  });

  it('names each cell its field can’t hold, by row and column, and plans nothing then', () => {
    const p = plan(courses(), [
      ['title', 'tuition', 'starts', 'level', 'online', 'duration'],
      ['Soils', '12,34', '11/18/2026', 'Expert', 'maybe', '-3'],
      ['', '5', '', '', '', '']
    ]);
    expect(p.problems).toEqual([
      'Row 2, tuition: “12,34” is not a number written with digits and a point, such as 1200, 12.5 or $1,200.',
      'Row 2, starts: “11/18/2026” is not a date written YYYY-MM-DD, such as 2026-11-18.',
      'Row 2, level: “Expert” is not one of its choices (Introductory, Advanced).',
      'Row 2, online: “maybe” is not yes or no (true or false).',
      'Row 2, duration: “-3” can’t be used: it must be at least 0.',
      'Row 3, title: the title is blank, and an entry needs one.'
    ]);
    expect(p.records).toEqual([]);
    // Each problem is counted at its column, for the review to mark beside it.
    expect(p.columnProblems).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it('refuses a slug that is no slug, one two records share, and one another address has', () => {
    const s = applyOperations(courses(), [{ type: 'page.create', title: 'Intro', route: '/courses/intro/' }] as EditOperation[]).state;
    const p = plan(s, [
      ['title', 'slug'],
      ['A', 'not/a slug'],
      ['B', 'same'],
      ['C', 'Same'],
      ['D', 'old-soils'],
      ['E', 'intro']
    ]);
    expect(p.problems).toEqual([
      'Row 2, slug: “not/a slug” is not a slug. Use up to 60 lowercase letters, numbers and hyphens, starting with a letter or number.',
      'Row 3 and row 4 both have the slug “same”: give each its own.',
      'Row 5, slug: /courses/old-soils/ is already the address of the old address of “Home”. Give the entry another slug.',
      'Row 6, slug: /courses/intro/ is already the address of the page “Intro”. Give the entry another slug.'
    ]);
    // A slug made from a title passes over a page's address too.
    expect(bySlug(apply(s, plan(s, [['title'], ['Intro']])), 'intro-2').title).toBe('Intro');
  });

  it('gives a record its slug before any slug made from a title can take it', () => {
    const s = courses();
    const p = plan(s, [
      ['title', 'slug', 'code'],
      ['Soils', '', 'first'],
      ['Clay', 'soils', ''],
      ['Soils', '', 'third']
    ]);
    expect(p.problems).toEqual([]);
    const after = apply(s, p);
    expect(bySlug(after, 'soils').title).toBe('Clay');
    expect(bySlug(after, 'soils-2').values.code).toBe('first');
    expect(bySlug(after, 'soils-3').values.code).toBe('third');
  });

  it('says once that new entries need a title when no column holds it', () => {
    const p = plan(courses(), [['code'], ['A'], ['B']]);
    expect(p.problems).toEqual(['All 2 records would be new entries, which need a title: choose the column with each entry’s title.']);
    expect(
      plan(
        courses(),
        [
          ['slug', 'tuition'],
          ['summer', '1']
        ],
        'update'
      ).problems
    ).toEqual([]);
    expect(
      plan(
        courses(),
        [
          ['slug', 'tuition'],
          ['summer', '1'],
          ['a', '2'],
          ['b', '3']
        ],
        'update'
      ).problems
    ).toEqual(['2 of the records would be new entries, which need a title: choose the column with each entry’s title.']);
  });

  it('refuses a collection synced from a source, and one no longer in the project', () => {
    const s = courses();
    s.collections.courses.settings.sourceId = 'feed';
    const table = csv([['title'], ['A']]);
    expect(planRecordImport(s, 'courses', table, ['title'], 'skip').problems).toEqual([
      'The Courses collection is synced from an external source, which writes its entries. Detach it to a local collection, then import again.'
    ]);
    expect(planRecordImport(courses(), 'gone', table, ['title'], 'skip').problems).toEqual([
      'That collection is no longer in the project.'
    ]);
    expect(planRecordImport(courses(), 'constructor', table, ['title'], 'skip').problems).toEqual([
      'That collection is no longer in the project.'
    ]);
  });

  it('reads a JSON file’s values as they are: a null clears an own value, even a blank one, and "" is one', () => {
    const s = courses();
    const table = readJsonTable(
      'c.json',
      JSON.stringify([
        { slug: 'summer', title: 'Summer', tuition: 1000, room: null, online: true },
        { title: 'Clay', tuition: 7, code: 12, room: '' }
      ])
    );
    const p = planRecordImport(s, 'courses', table, suggestMapping(s.collections.courses, table.columns), 'update');
    expect(p.problems).toEqual([]);
    const after = apply(s, p);
    // Its own blank room is cleared: it shows the field's default again.
    expect(after.collections.courses.entries.en_summer01.values).toEqual({ tuition: 1000, online: true });
    expect(bySlug(after, 'clay').values).toEqual({ tuition: 7, code: '12', room: '' });
    // A key left out leaves the value as it is.
    const kept = planRecordImport(
      after,
      'courses',
      readJsonTable('c.json', '[{"slug":"clay","title":"Clay"}]'),
      ['slug', 'title'],
      'update'
    );
    expect([kept.unchanged, kept.records.length]).toEqual([1, 0]);
  });

  it('keeps an own blank value a CSV file leaves blank, and clears one it had', () => {
    const s = applyOperations(courses(), [
      { type: 'entry.update', collectionId: 'courses', entryId: 'en_summer01', values: { code: 'S-1' } }
    ] as EditOperation[]).state;
    const p = plan(
      s,
      [
        ['slug', 'title', 'room', 'code'],
        ['summer', 'Summer', '', '']
      ],
      'update'
    );
    expect(p.records.map((r) => r.op)).toEqual([
      { type: 'entry.update', collectionId: 'courses', entryId: 'en_summer01', values: { code: null }, slug: 'summer' }
    ]);
    expect(apply(s, p).collections.courses.entries.en_summer01.values).toEqual({ tuition: 900, room: '' });
  });

  it('names the record the engine refuses, and takes a link to an entry the import itself makes', () => {
    const s = courses();
    const table = csv([
      ['title', 'site'],
      ['A', 'https://example.com'],
      ['B', 'nowhere']
    ]);
    const p = planRecordImport(s, 'courses', table, ['title', 'field:site'], 'skip');
    expect(p.problems).toHaveLength(1);
    expect(p.problems[0]).toMatch(/^Row 3: “B” → Course site: "nowhere" is not a page ID/);
    // Formatted text linking to an entry an earlier record makes, or to its own, is checked once that entry is there.
    const linking = plan(s, [
      ['title', 'slug', 'summary'],
      ['Clay', 'clay', ''],
      ['Soils', 'soils', 'See [the clay course](/courses/clay/) and [this one](/courses/soils/).']
    ]);
    expect(linking.problems).toEqual([]);
    const after = apply(s, linking);
    expect(JSON.stringify(bySlug(after, 'soils').values.summary)).toContain(
      JSON.stringify({ type: 'entry', target: bySlug(after, 'clay').id })
    );
  });

  it('refuses a JSON link it can’t read rather than clearing the field, and keeps a link’s settings when only its address changes', () => {
    const s = applyOperations(courses(), [
      {
        type: 'entry.update',
        collectionId: 'courses',
        entryId: 'en_summer01',
        values: { site: { type: 'url', target: 'https://old.example/', newTab: true, rel: ['sponsored'] } }
      }
    ] as EditOperation[]).state;
    const bad = planRecordImport(
      s,
      'courses',
      readJsonTable('c.json', '[{"slug":"summer","site":{"url":"https://new.example/"}},{"slug":"x","title":"X","site":[]}]'),
      ['slug', 'field:site', 'title'],
      'update'
    );
    expect(bad.problems).toEqual([
      'Record 1, site: it is not a link the project can read: write the link’s address as text.',
      'Record 2, site: it holds a list or an object, where Course site takes one value.'
    ]);
    const moved = apply(
      s,
      plan(
        s,
        [
          ['slug', 'site'],
          ['summer', 'https://new.example/']
        ],
        'update'
      )
    );
    expect(moved.collections.courses.entries.en_summer01.values.site).toEqual({
      type: 'url',
      target: 'https://new.example/',
      newTab: true,
      rel: ['sponsored']
    });
    // Moved to another entry by its `entry:` address, it still opens in a new tab; `rel` is a web address's alone.
    const toEntry = apply(
      s,
      plan(
        s,
        [
          ['slug', 'site'],
          ['summer', 'entry:en_summer01']
        ],
        'update'
      )
    );
    expect(toEntry.collections.courses.entries.en_summer01.values.site).toEqual({ type: 'entry', target: 'en_summer01', newTab: true });
  });

  it('keeps a link counted when only its address changes, while it is still a link that can be (#3614)', () => {
    const s = applyOperations(courses(), [
      {
        type: 'entry.update',
        collectionId: 'courses',
        entryId: 'en_summer01',
        values: { site: { type: 'url', target: 'https://old.example/', count: { event: 'Course site' } } }
      }
    ] as EditOperation[]).state;
    const moved = apply(
      s,
      plan(
        s,
        [
          ['slug', 'site'],
          ['summer', 'https://new.example/']
        ],
        'update'
      )
    );
    expect(moved.collections.courses.entries.en_summer01.values.site).toEqual({
      type: 'url',
      target: 'https://new.example/',
      count: { event: 'Course site' }
    });
    // A post of the site is never counted.
    const toEntry = apply(
      s,
      plan(
        s,
        [
          ['slug', 'site'],
          ['summer', 'entry:en_summer01']
        ],
        'update'
      )
    );
    expect(toEntry.collections.courses.entries.en_summer01.values.site).toEqual({ type: 'entry', target: 'en_summer01' });
  });

  it('names an entry by a slug written as text alone, exactly as the file has it', () => {
    const s = applyOperations(courses(), [
      { type: 'entry.create', collectionId: 'courses', entryId: 'en_one00001', title: 'One', slug: '1' },
      { type: 'entry.create', collectionId: 'courses', entryId: 'en_true0001', title: 'True', slug: 'true' }
    ] as EditOperation[]).state;
    // 1.0000000000000001 is read as 1, another entry's slug: no number, nor yes-or-no, names an entry.
    const table = readJsonTable(
      'c.json',
      '[{"slug":1.0000000000000001,"title":"A"},{"title":"B","code":12345678901234567890,"excerpt":9007199254740993},{"slug":true,"title":"C"}]'
    );
    const p = planRecordImport(s, 'courses', table, ['slug', 'title', 'field:code', 'excerpt'], 'update');
    expect(p.problems).toEqual([
      'Record 1, slug: a slug is text: write it in quotes.',
      'Record 3, slug: a slug is text: write it in quotes.',
      'Record 2, excerpt: it is a number too long to read exactly: write it in quotes, as text.',
      'Record 2, code: it is a number too long to read exactly: write it in quotes, as text.'
    ]);
    // A refused slug's record is planned no further: not as a new entry, nor as the entry it might have meant.
    expect(p.records).toEqual([]);
    // A spreadsheet's apostrophe is part of a slug cell: it names no entry, and the slug is refused.
    expect(
      plan(
        courses(),
        [
          ['slug', 'title'],
          ["'\tsummer", 'X']
        ],
        'update'
      ).problems
    ).toEqual([
      "Row 2, slug: “'\tsummer” is not a slug. Use up to 60 lowercase letters, numbers and hyphens, starting with a letter or number."
    ]);
  });

  it('reads a long cell that is no number at once', () => {
    const started = Date.now();
    const p = plan(courses(), [
      ['title', 'tuition'],
      ['A', `${'1'.repeat(32 * 1024)}a`]
    ]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(p.problems[0]).toMatch(/^Row 2, tuition: “1{40}” is not a number/);
  });

  it('says how to write a web address given without https://, at its column, and keeps it blocked (#5725)', () => {
    const p = plan(courses(), [
      ['title', 'site'],
      ['Harbour', 'https://city.example.org'],
      ['Cafe East', 'example.org']
    ]);
    expect(p.problems).toEqual([
      'Row 3, site: “example.org” has no https:// in front of it. In the file, write it as https://example.org.'
    ]);
    expect(p.columnProblems).toEqual([0, 1]);
    expect(p.problemColumn[p.problems[0]]).toBe(1);

    // With its path, query and section, and a host in another script.
    for (const address of [
      'www.example.org/courses?term=2#fees',
      'bücher.example/kurse',
      'example.org:8443',
      'example.org?term=2',
      'example.org#fees',
      'example.xn--p1ai'
    ])
      expect(
        plan(courses(), [
          ['title', 'site'],
          ['A', address]
        ]).problems[0]
      ).toContain(`write it as https://${address}`);
    // A long one is not written out again.
    expect(
      plan(courses(), [
        ['title', 'site'],
        ['A', `example.org/${'a'.repeat(80)}`]
      ]).problems
    ).toEqual(['Row 2, site: the web address has no https:// in front of it. In the file, add https:// to its start.']);
  });

  it('keeps the detailed refusal for a link that is not a web address missing its https:// (#5725)', () => {
    // A file's name, a number, plain words, and addresses https:// alone would not mend.
    const values = ['nowhere', 'about.html', 'brochure.PDF', 'archive.tar.gz', 'styles.css?v=2', '1.5', 'our website'];
    for (const value of [...values, 'example.org/<id>', 'example.org:65536']) {
      const p = plan(courses(), [
        ['title', 'site'],
        ['A', value]
      ]);
      expect(p.problems).toHaveLength(1);
      expect(p.problems[0]).toContain('is not a page ID');
    }
    // Written as the hint says, the address is taken.
    const fixed = plan(courses(), [
      ['title', 'site'],
      ['Cafe East', 'https://example.org']
    ]);
    expect(fixed.problems).toEqual([]);
    expect(bySlug(apply(courses(), fixed), 'cafe-east').values.site).toEqual({ type: 'url', target: 'https://example.org' });
  });

  it('says a link the engine refuses beside the other problems, keeps a link turned off, and an own value of spaces', () => {
    const s = courses();
    // Checked beside another problem, a link would be checked against an import missing that problem's record: it waits, and says so.
    const both = plan(s, [
      ['title', 'site', 'tuition'],
      ['A', 'nowhere', '1'],
      ['B', '', '12,34']
    ]);
    expect(both.problems).toEqual([
      'Row 3, tuition: “12,34” is not a number written with digits and a point, such as 1200, 12.5 or $1,200.'
    ]);
    expect(both.deferred).toBe(true);
    expect(
      plan(s, [
        ['title', 'site', 'tuition'],
        ['A', 'nowhere', '1'],
        ['B', '', '1200']
      ]).problems[0]
    ).toMatch(/^Row 2: “A” → Course site: "nowhere"/);
    const off = planRecordImport(
      s,
      'courses',
      readJsonTable('c.json', '[{"title":"A","site":{"type":"none","target":""}}]'),
      ['title', 'field:site'],
      'skip'
    );
    expect(off.problems).toEqual([]);
    const lines = applyOperations(courses(), [
      {
        type: 'collection.update',
        collectionId: 'courses',
        fields: { notes: { type: 'string', label: 'Notes', default: 'None yet', multiline: true } }
      },
      { type: 'entry.update', collectionId: 'courses', entryId: 'en_summer01', values: { notes: '\n' } }
    ] as EditOperation[]).state;
    const sheet = collectionSheet(lines, 'courses');
    expect(
      plan(
        lines,
        sheet.map((r) => [...r]),
        'update'
      ).unchanged
    ).toBe(1);
  });

  it('reads a date with a time of day, and refuses one whose time is no time', () => {
    const s = courses();
    expect(
      bySlug(
        apply(
          s,
          plan(s, [
            ['title', 'starts'],
            ['A', '2027-01-10 09:30+13:00']
          ])
        ),
        'a'
      ).values.starts
    ).toBe('2027-01-10');
    expect(
      plan(s, [
        ['title', 'starts'],
        ['A', '2026-11-18T99:99junk']
      ]).problems
    ).toEqual(['Row 2, starts: “2026-11-18T99:99junk” is not a date written YYYY-MM-DD, such as 2026-11-18.']);
  });
});

describe('a collection as a spreadsheet', () => {
  it('writes every entry, drafts too, and imports back changing nothing', () => {
    let s = courses();
    s = apply(
      s,
      plan(s, [
        ['title', 'slug', 'excerpt', 'code', 'tuition', 'online', 'level', 'starts', 'site', 'summary'],
        [
          'Soil science',
          'soil',
          'Dig in, "deeply"',
          'SOIL-101',
          '1200',
          'yes',
          'adv',
          '2027-01-10',
          'https://example.com/soil',
          'Learn **soils**.\n\n- Loam\n- Clay'
        ],
        ['Botany', '', '', '0012', '', '', '', '', '', '']
      ])
    );
    s = applyOperations(s, [
      {
        type: 'entry.update',
        collectionId: 'courses',
        entryId: Object.values(s.collections.courses.entries).find((e) => e.slug === 'botany')!.id,
        values: { site: { type: 'page', target: s.site.homePageId } }
      }
    ] as EditOperation[]).state;
    const sheet = collectionSheet(s, 'courses');
    expect(sheet[0]).toEqual([
      'slug',
      'title',
      'excerpt',
      'status',
      'publishedAt',
      'updatedAt',
      'author',
      'code',
      'duration',
      'tuition',
      'online',
      'level',
      'starts',
      'site',
      'summary',
      'room'
    ]);
    const day = (slug: string) => bySlug(s, slug).publishedAt;
    // In the collection's own order: newest first, here.
    expect(sheet.slice(1).map((r) => r[0])).toEqual(orderedEntries(s.collections.courses).map((e) => e.slug));
    expect(
      sheet
        .slice(1)
        .map((r) => r[0])
        .sort()
    ).toEqual(['botany', 'soil', 'summer']);
    expect(sheet.find((r) => r[0] === 'soil')).toEqual([
      'soil',
      'Soil science',
      'Dig in, "deeply"',
      'draft',
      day('soil'),
      '',
      '',
      'SOIL-101',
      '',
      '1200',
      'true',
      'adv',
      '2027-01-10',
      'https://example.com/soil',
      'Learn **soils**.\n\n- Loam\n- Clay',
      ''
    ]);
    expect(sheet.find((r) => r[0] === 'botany')![13]).toBe('/');
    // Summer's own blank room is written blank, as its other fields with no value of their own are.
    expect(sheet.find((r) => r[0] === 'summer')).toEqual([
      'summer',
      'Summer',
      '',
      'published',
      day('summer'),
      '',
      '',
      '',
      '',
      '900',
      '',
      '',
      '',
      '',
      '',
      ''
    ]);
    const back = plan(
      s,
      sheet.map((r) => [...r]),
      'update'
    );
    expect(back.problems).toEqual([]);
    expect([back.creates, back.updates, back.unchanged, back.existing]).toEqual([0, 0, 3, 3]);
  });

  it('writes text a spreadsheet would run as a formula as text, and reads it back as it was, spacing and all', () => {
    const s = applyOperations(courses(), [
      {
        type: 'entry.update',
        collectionId: 'courses',
        entryId: 'en_summer01',
        title: 'Studio  A',
        slug: 'summer',
        excerpt: '=HYPERLINK("x")',
        values: { code: '-5', online: false, tuition: -3 }
      },
      { type: 'entry.create', collectionId: 'courses', title: '@home', slug: 'home-study' }
    ] as EditOperation[]).state;
    const sheet = collectionSheet(s, 'courses');
    const row = sheet.find((r) => r[0] === 'summer')!;
    expect([row[1], row[2], row[7], row[9], row[10]]).toEqual(['Studio  A', `'=HYPERLINK("x")`, "'-5", '-3', 'false']);
    expect(sheet.find((r) => r[0] === 'home-study')![1]).toBe("'@home");
    const back = plan(
      s,
      sheet.map((r) => [...r]),
      'update'
    );
    expect([back.problems, back.unchanged, back.records.length]).toEqual([[], 2, 0]);
    // A value starting with that apostrophe itself reads back with it.
    const quoted = applyOperations(s, [
      { type: 'entry.update', collectionId: 'courses', entryId: 'en_summer01', values: { code: "'=x" } }
    ] as EditOperation[]).state;
    const sheetQuoted = collectionSheet(quoted, 'courses');
    expect(sheetQuoted.find((r) => r[0] === 'summer')![7]).toBe("''=x");
    expect(
      plan(
        quoted,
        sheetQuoted.map((r) => [...r]),
        'update'
      )
    ).toMatchObject({ unchanged: 2, records: [] });
    // Changed in the spreadsheet, the apostrophe is still not part of the value.
    const edited = apply(
      s,
      plan(
        s,
        [
          ['slug', 'code'],
          ['summer', "'+64 9 555"]
        ],
        'update'
      )
    );
    expect(edited.collections.courses.entries.en_summer01.values.code).toBe('+64 9 555');
  });

  it('names a field called as a built-in one apart from it', () => {
    const s = applyOperations(courses(), [
      {
        type: 'collection.update',
        collectionId: 'courses',
        fields: { ...courses().collections.courses.settings.fields, title: { type: 'string', label: 'Job title', default: '' } }
      }
    ] as EditOperation[]).state;
    const header = collectionSheet(s, 'courses')[0];
    expect(header).toContain('field.title');
    expect(suggestMapping(s.collections.courses, header)[header.indexOf('field.title')]).toBe('field:title');
    expect(suggestMapping(s.collections.courses, header)[header.indexOf('title')]).toBe('title');
    const all = applyOperations(courses(), [
      {
        type: 'collection.update',
        collectionId: 'courses',
        fields: { slug: { type: 'string', label: 'Old slug', default: '' }, excerpt: { type: 'string', label: 'Blurb', default: '' } }
      }
    ] as EditOperation[]).state;
    const named = collectionSheet(all, 'courses')[0];
    expect(named).toEqual(['slug', 'title', 'excerpt', 'status', 'publishedAt', 'updatedAt', 'author', 'field.slug', 'field.excerpt']);
    expect(suggestMapping(all.collections.courses, named)).toEqual([
      'slug',
      'title',
      'excerpt',
      'status',
      'publishedAt',
      'updatedAt',
      'author',
      'field:slug',
      'field:excerpt'
    ]);
  });
});

describe('groupings, dates, authors and status (#2129)', () => {
  /** Courses filed under categories (Pottery at "clay", Clay at "ceramics", a name with a comma, one written as a formula) and tags. */
  function filed(): ProjectState {
    const s = applyOperations(courses(), [
      { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'categories', label: 'Pottery', termId: 'clay' },
      { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'categories', label: 'Clay', termId: 'ceramics' },
      { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'categories', label: 'Arts', termId: 'arts' },
      { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'categories', label: '-Featured', termId: 'featured' },
      { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'categories', label: 'Other', termId: 'new-work' },
      { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'tags', label: 'Evening' }
    ] as EditOperation[]).state;
    // A name with a comma of its own, as a grouping's settings may still hold one, and another term named as its ID.
    s.collections.courses.settings.taxonomies.categories.terms.arts.label = 'Art, Design';
    s.collections.courses.settings.taxonomies.categories.terms.hobby = { label: 'arts' };
    // A grouping of the collection's own.
    s.collections.courses.settings.taxonomies.audience = { label: 'Audience', terms: { adults: { label: 'Adults' } } };
    return s;
  }
  const json = (s: ProjectState, text: string, mapping: RecordMapping, existing: 'skip' | 'update' = 'skip') =>
    planRecordImport(s, 'courses', readJsonTable('c.json', text), mapping, existing);

  it('offers each grouping and the publishing details, and suggests them by the names other spreadsheets use', () => {
    const c = filed().collections.courses;
    expect(recordTargets(c).slice(0, 11)).toEqual([
      'title',
      'slug',
      'excerpt',
      'status',
      'archived',
      'publishedAt',
      'updatedAt',
      'author',
      'terms:categories',
      'terms:tags',
      'terms:audience'
    ]);
    expect(suggestMapping(c, ['Category', 'Tags', 'Published', 'Date', 'Last updated', 'Author', 'audience'])).toEqual([
      'terms:categories',
      'terms:tags',
      'status',
      'publishedAt',
      'updatedAt',
      'author',
      'terms:audience'
    ]);
    expect(suggestMapping(c, ['terms.categories', 'Publication date', 'Revision date', 'terms.audience'])).toEqual([
      'terms:categories',
      'publishedAt',
      'updatedAt',
      'terms:audience'
    ]);
    expect(suggestMapping(c, ['title', 'isPublished'])).toEqual(['title', 'status']);
    expect(suggestMapping(c, ['title', 'is_draft'])).toEqual(['title', 'status']);
  });

  it('names a grouping of the collection’s own apart from every other column, even one called as a status', () => {
    const s = filed();
    s.collections.courses.settings.taxonomies.draft = { label: 'Draft stage', terms: {} };
    s.collections.courses.settings.fields = {
      ...s.collections.courses.settings.fields,
      categories: { type: 'string', label: 'Old categories', default: '' }
    };
    const header = collectionSheet(s, 'courses')[0];
    expect(header.slice(7, 11)).toEqual(['categories', 'tags', 'terms.audience', 'terms.draft']);
    expect(header).toContain('field.categories');
    // The status column stays the status, with the grouping's column beside it.
    const mapped = suggestMapping(s.collections.courses, header);
    expect([mapped[header.indexOf('status')], mapped[header.indexOf('terms.draft')], mapped[header.indexOf('field.categories')]]).toEqual([
      'status',
      'terms:draft',
      'field:categories'
    ]);
    // Once the grouping is gone, its column is no one's, and the status column still is.
    delete s.collections.courses.settings.taxonomies.draft;
    const without = suggestMapping(s.collections.courses, header);
    expect([without[header.indexOf('status')], without[header.indexOf('terms.draft')]]).toEqual(['status', null]);
    // Nor is it taken for a field whose name reads alike.
    s.collections.courses.settings.fields = {
      ...s.collections.courses.settings.fields,
      termsDraft: { type: 'string', label: 'Terms draft', default: '' }
    };
    expect(suggestMapping(s.collections.courses, ['terms.draft', 'termsDraft'])).toEqual([null, 'field:termsDraft']);
    // Another tool's file names a grouping by its bare ID.
    s.collections.courses.settings.taxonomies.workflow = { label: 'Stage', terms: {} };
    s.collections.courses.settings.taxonomies['work-flow'] = { label: 'Flow', terms: {} };
    expect(suggestMapping(s.collections.courses, ['workflow', 'work-flow'])).toEqual(['terms:workflow', 'terms:work-flow']);
  });

  it('reads a quoted name whole only when its quote closes it, and every other name as written', () => {
    const s = filed();
    const terms = (cell: string) => {
      const p = plan(
        s,
        [
          ['slug', 'categories'],
          ['summer', cell]
        ],
        'update'
      );
      expect(p.problems).toEqual([]);
      return [
        (p.records.at(-1)?.op as { terms?: Record<string, string[]> } | undefined)?.terms?.categories,
        p.records.filter((r) => r.op.type === 'collection.createTerm').map((r) => (r.op as { label: string }).label)
      ];
    };
    // Any space before a quoted name, a no-break space too, and a quote of its own doubled.
    expect(terms('Clay,\u00a0"Art, Design" , "He said ""hi"""')).toEqual([['ceramics', 'arts', 'he-said-hi'], ['He said "hi"']]);
    // An unclosed quote, or text after the closing one, is part of the name: never a different term, nor none.
    expect(terms('"Clay')[1]).toEqual(['"Clay']);
    expect(terms('"Clay"ware')[1]).toEqual(['"Clay"ware']);
    expect(terms('"')[1]).toEqual(['"']);
  });

  it('counts a term named twice once, and refuses more new terms than a grouping can hold', () => {
    const s = filed();
    const many = Array.from({ length: 26 }, (_, i) => `Topic ${i}`);
    const named = applyOperations(
      s,
      many.map((label) => ({ type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'tags', label })) as EditOperation[]
    ).state;
    const both = plan(named, [
      ['title', 'tags'],
      ['A', [...many, ...many.map((_, i) => `topic-${i}`)].join(', ')]
    ]);
    expect(both.problems).toEqual([]);
    expect((both.records[0].op as { terms: Record<string, string[]> }).terms.tags).toHaveLength(26);
    // Two hundred terms is the most a grouping has (Tags has one): a file naming more new ones is refused at each record's first too many.
    const rows = [
      ['title', 'tags'],
      ...Array.from({ length: 6 }, (_, r) => [`R${r}`, Array.from({ length: 50 }, (_, i) => `n${r * 50 + i}`).join(', ')])
    ];
    const started = Date.now();
    const p = plan(s, rows);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(p.problems).toEqual([
      'Row 5, tags: “n199” would be a new term, and Tags can have at most 200 terms.',
      'Row 6, tags: “n200” would be a new term, and Tags can have at most 200 terms.',
      'Row 7, tags: “n250” would be a new term, and Tags can have at most 200 terms.'
    ]);
    // Across groupings too, one import adds two hundred new terms at most, and the same name in other cases counts once.
    const spread = plan(s, [
      ['title', 'categories', 'tags'],
      ...Array.from({ length: 3 }, (_, r) => [
        `S${r}`,
        Array.from({ length: 40 }, (_, i) => `c${r * 40 + i}`).join(', '),
        Array.from({ length: 40 }, (_, i) => `t${r * 40 + i}`).join(', ')
      ])
    ]);
    expect(spread.problems).toEqual([
      'Row 4, tags: “t80” would be a new term, and one import can add at most 200: import the rest in another file.'
    ]);
    const cases = Array.from({ length: 101 }, (_, i) => [...'abcdefg'].map((ch, k) => ((i >> k) & 1 ? ch.toUpperCase() : ch)).join(''));
    const once = json(s, JSON.stringify([{ title: 'A', tags: cases }]), ['title', 'terms:tags']);
    expect(once.problems).toEqual([]);
    expect(once.newTerms).toBe(1);
  });

  it('writes the groupings and publishing details, and reads them back changing nothing (the counterexample)', () => {
    let s = filed();
    s = applyOperations(s, [
      {
        type: 'entry.update',
        collectionId: 'courses',
        entryId: 'en_summer01',
        publishedAt: '2025-06-01',
        updatedAt: '2025-07-02',
        authors: [{ credit: '=Ana' }],
        terms: { categories: ['featured', 'ceramics', 'arts', 'hobby'], tags: ['evening'], audience: ['adults'] }
      }
    ] as EditOperation[]).state;
    const sheet = collectionSheet(s, 'courses');
    expect(sheet[0].slice(0, 10)).toEqual([
      'slug',
      'title',
      'excerpt',
      'status',
      'publishedAt',
      'updatedAt',
      'author',
      'categories',
      'tags',
      'terms.audience'
    ]);
    // Clay by its name (never the term at "clay"), a name with a comma in quotes, and the whole cell kept from running as a formula.
    expect(sheet[1].slice(3, 10)).toEqual([
      'published',
      '2025-06-01',
      '2025-07-02',
      "'=Ana",
      `'-Featured, Clay, "Art, Design", arts`,
      'Evening',
      'Adults'
    ]);
    const back = plan(
      s,
      sheet.map((r) => [...r]),
      'update'
    );
    expect([back.problems, back.unchanged, back.records]).toEqual([[], 1, []]);
  });

  it('matches terms by name then ID in any case, and adds a name no term has once, at a free ID, before the entries', () => {
    const s = filed();
    const p = plan(s, [
      ['title', 'categories', 'tags'],
      ['A', 'New Work, pottery, CLAY, Weekend', ''],
      // The new term again in other cases and by the ID it is made with, and a quoted name.
      ['B', ' new work ,FEATURED, NEW WORK, new-work-2, " Art, Design"', 'evening, Weekend']
    ]);
    expect(p.problems).toEqual([]);
    expect([p.creates, p.newTerms]).toEqual([2, 3]);
    expect(p.records.slice(0, 3).map((r) => r.op)).toEqual([
      { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'categories', label: 'New Work', termId: 'new-work-2' },
      { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'categories', label: 'Weekend', termId: 'weekend' },
      { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'tags', label: 'Weekend', termId: 'weekend' }
    ]);
    const after = apply(s, p);
    expect(bySlug(after, 'a').terms).toEqual({ categories: ['new-work-2', 'clay', 'ceramics', 'weekend'] });
    expect(bySlug(after, 'b').terms).toEqual({ categories: ['new-work-2', 'featured', 'arts'], tags: ['evening', 'weekend'] });
    expect(after.collections.courses.settings.taxonomies.categories.terms['new-work-2']).toEqual({ label: 'New Work' });
  });

  it('imports new records as drafts or published, as their status says or else as chosen', () => {
    const s = filed();
    const rows = [
      ['title', 'status', 'publishedAt', 'updatedAt', 'author'],
      ['A', 'Published', '2025-02-03T10:00:00Z', '2025-03-04', ' Ana '],
      ['B', 'draft', '', '', ''],
      ['C', '', '', '', '']
    ];
    const drafts = plan(s, rows);
    expect([drafts.problems, drafts.creates, drafts.published]).toEqual([[], 3, 1]);
    const t = csv(rows);
    const published = planRecordImport(s, 'courses', t, suggestMapping(s.collections.courses, t.columns), 'skip', {
      newStatus: 'published'
    });
    expect([published.problems, published.creates, published.published]).toEqual([[], 3, 2]);
    const after = apply(s, published);
    expect(bySlug(after, 'a')).toMatchObject({
      draft: false,
      publishedAt: '2025-02-03',
      updatedAt: '2025-03-04',
      authors: [{ credit: 'Ana' }]
    });
    expect(bySlug(after, 'b').draft).toBe(true);
    expect(bySlug(after, 'c').draft).toBe(false);
    expect(bySlug(after, 'c').authors).toBeUndefined();
    // A yes or no says as much under a column named for what it says.
    expect(
      apply(
        s,
        plan(s, [
          ['title', 'Draft'],
          ['D', 'yes'],
          ['E', 'no']
        ])
      ).collections.courses.entries
    ).toSatisfy((e: object) => {
      const all = Object.values(e) as Array<{ slug: string; draft: boolean }>;
      return all.find((x) => x.slug === 'd')!.draft && !all.find((x) => x.slug === 'e')!.draft;
    });
    expect(
      bySlug(
        apply(
          s,
          plan(s, [
            ['title', 'Published'],
            ['F', 'no']
          ])
        ),
        'f'
      ).draft
    ).toBe(true);
    expect(
      bySlug(
        apply(
          s,
          plan(s, [
            ['title', 'isDraft'],
            ['G', 'true']
          ])
        ),
        'g'
      ).draft
    ).toBe(true);
  });

  it('imports records published when chosen with no status column at all', () => {
    const s = filed();
    const t = csv([['title'], ['G'], ['H']]);
    const p = planRecordImport(s, 'courses', t, ['title'], 'skip', { newStatus: 'published' });
    expect([p.problems, p.creates, p.published, p.defaulted]).toEqual([[], 2, 2, 2]);
    expect(p.records.map((r) => (r.op as { draft?: boolean }).draft)).toEqual([false, false]);
    expect(planRecordImport(s, 'courses', t, ['title'], 'skip').records.map((r) => (r.op as { draft?: boolean }).draft)).toEqual([
      undefined,
      undefined
    ]);
    // A record whose status says it takes nothing from the choice.
    expect(
      plan(s, [
        ['title', 'status'],
        ['I', 'draft']
      ]).defaulted
    ).toBe(0);
  });

  it('refuses a cell naming more terms than an entry can have, before looking any up', () => {
    const s = filed();
    const names = Array.from({ length: 5000 }, (_, i) => `t${i}`);
    const started = Date.now();
    const p = json(s, JSON.stringify([{ title: 'A', categories: names }]), ['title', 'terms:categories']);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(p.problems).toEqual(['Record 1, categories: it names more than 50 terms, the most an entry can have in Categories.']);
    expect(p.newTerms).toBe(0);
  });

  it('names a status, date, author or term it can’t take, by row and column', () => {
    const s = filed();
    const p = plan(s, [
      ['title', 'status', 'publishedAt', 'updatedAt', 'author', 'categories'],
      ['A', 'maybe', '03/02/2025', '2025-02-30', 'x'.repeat(81), 'y'.repeat(81)],
      ['B', 'yes', '', '', '', '']
    ]);
    // “maybe” is a status the import doesn't know: a draft (#5641), never a problem of its own.
    expect(p.problems).toEqual([
      'Row 2, publishedAt: “03/02/2025” is not a date written YYYY-MM-DD, such as 2026-11-18.',
      'Row 2, updatedAt: “2025-02-30” is not a date written YYYY-MM-DD, such as 2026-11-18.',
      `Row 2, author: the author “${'x'.repeat(40)}…” is longer than 80 characters.`,
      `Row 2, categories: “${'y'.repeat(40)}…” is longer than 80 characters, the most a term’s name can have.`,
      'Row 3, status: “yes” is not published or draft.'
    ]);
    expect(p.records).toEqual([]);
  });

  it('leaves an entry’s status and date for a blank cell, and clears its author, revision date and terms', () => {
    const s = applyOperations(filed(), [
      {
        type: 'entry.update',
        collectionId: 'courses',
        entryId: 'en_summer01',
        publishedAt: '2025-06-01',
        updatedAt: '2025-07-02',
        authors: [{ credit: 'Ana' }],
        terms: { categories: ['clay'] }
      }
    ] as EditOperation[]).state;
    const p = plan(
      s,
      [
        ['slug', 'status', 'publishedAt', 'updatedAt', 'author', 'categories'],
        ['summer', '', '', '', '', '']
      ],
      'update'
    );
    expect(p.records.map((r) => r.op)).toEqual([
      {
        type: 'entry.update',
        collectionId: 'courses',
        entryId: 'en_summer01',
        updatedAt: null,
        authors: null,
        terms: { categories: [] },
        slug: 'summer'
      }
    ]);
    const after = apply(s, p).collections.courses.entries.en_summer01;
    expect(after).toMatchObject({ draft: false, publishedAt: '2025-06-01' });
    expect([after.updatedAt, after.authors, after.terms]).toEqual([undefined, undefined, {}]);
    const unpublish = plan(
      s,
      [
        ['slug', 'status'],
        ['summer', 'draft']
      ],
      'update'
    );
    expect(unpublish.records.map((r) => r.op)).toEqual([
      { type: 'entry.update', collectionId: 'courses', entryId: 'en_summer01', draft: true, slug: 'summer' }
    ]);
    expect([unpublish.publishing, unpublish.unpublishing]).toEqual([0, 1]);
  });

  it('publishes a draft here and changes its date, author and terms as its record says', () => {
    const s = applyOperations(filed(), [
      {
        type: 'entry.create',
        collectionId: 'courses',
        entryId: 'en_autumn01',
        title: 'Autumn',
        slug: 'autumn',
        publishedAt: '2020-01-01',
        authors: [{ credit: 'Ana' }],
        terms: { categories: ['clay'] }
      }
    ] as EditOperation[]).state;
    const p = plan(
      s,
      [
        ['slug', 'status', 'publishedAt', 'updatedAt', 'author', 'categories'],
        ['autumn', 'published', '2024-01-02', '2024-02-03', 'Bo', 'Clay, arts']
      ],
      'update'
    );
    expect([p.problems, p.updates, p.publishing, p.unpublishing]).toEqual([[], 1, 1, 0]);
    expect(p.records.map((r) => r.op)).toEqual([
      {
        type: 'entry.update',
        collectionId: 'courses',
        entryId: 'en_autumn01',
        draft: false,
        publishedAt: '2024-01-02',
        updatedAt: '2024-02-03',
        authors: [{ credit: 'Bo' }],
        terms: { categories: ['ceramics', 'hobby'] },
        slug: 'autumn'
      }
    ]);
    // An entry still filed under an ID no term has any more is cleared of it by a blank cell.
    const stale = applyOperations(s, [] as EditOperation[]).state;
    stale.collections.courses.entries.en_autumn01.terms = { categories: ['gone'] };
    expect(
      plan(
        stale,
        [
          ['slug', 'categories'],
          ['autumn', '']
        ],
        'update'
      ).records.map((r) => r.op)
    ).toEqual([{ type: 'entry.update', collectionId: 'courses', entryId: 'en_autumn01', terms: { categories: [] }, slug: 'autumn' }]);
  });

  it('reads a JSON file’s terms as a list of names, and refuses one that lists anything else', () => {
    const s = filed();
    const p = json(
      s,
      '[{"title":"A","categories":["Clay","Glaze"],"published":true},{"title":"B","categories":[1]},{"title":"C","categories":["a, b"]}]',
      ['title', 'terms:categories', 'status']
    );
    expect(p.problems).toEqual([
      'Record 2, categories: it lists something other than names, where Categories takes the names of its terms.',
      'Record 3, categories: “a, b” has a comma in it, which a term’s name can’t have.'
    ]);
    const ok = json(
      s,
      '[{"title":"A","categories":["Clay","Glaze"],"published":true,"date":"2024-05-06","updated":"2024-06-07","author":"Bo"}]',
      ['title', 'terms:categories', 'status', 'publishedAt', 'updatedAt', 'author']
    );
    expect(ok.problems).toEqual([]);
    expect(bySlug(apply(s, ok), 'a')).toMatchObject({
      draft: false,
      publishedAt: '2024-05-06',
      updatedAt: '2024-06-07',
      authors: [{ credit: 'Bo' }],
      terms: { categories: ['ceramics', 'glaze'] }
    });
    expect(apply(s, ok).collections.courses.settings.taxonomies.categories.terms.glaze).toEqual({ label: 'Glaze' });
  });

  it('names the record a new term is for when Content mode keeps the groupings as they are', () => {
    const s = filed();
    s.manifest.editingMode = 'content';
    const existing = plan(s, [
      ['title', 'categories'],
      ['A', 'Clay']
    ]);
    expect(existing.problems).toEqual([]);
    expect(existing.records.map((r) => r.op)).toMatchObject([{ type: 'entry.create', terms: { categories: ['ceramics'] } }]);
    const p = plan(s, [
      ['title', 'categories'],
      ['A', 'Clay'],
      ['B', 'Glaze']
    ]);
    expect(p.problems).toHaveLength(1);
    expect(p.problems[0]).toMatch(/^Row 3: “Glaze” is no term of Categories yet\. .*unlock design editing/);
  });
});

describe('formatted numbers and reference fields (#2324)', () => {
  const withStaff = (): ProjectState =>
    applyOperations(courses(), [
      {
        type: 'collection.create',
        collectionId: 'staff',
        name: 'Staff',
        kind: 'structured',
        hasBody: false,
        pages: { detail: false, archive: false },
        fields: {}
      },
      { type: 'entry.create', collectionId: 'staff', entryId: 'en_ada00001', title: 'Ada', slug: 'ada', draft: false },
      { type: 'entry.create', collectionId: 'staff', entryId: 'en_bo000001', title: 'Bo', slug: 'bo', draft: false },
      {
        type: 'collection.update',
        collectionId: 'courses',
        fields: {
          lead: { type: 'reference', label: 'Lead', collection: 'staff', default: '' },
          team: { type: 'reference', label: 'Team', collection: 'staff', multiple: true, default: [] }
        }
      }
    ] as EditOperation[]).state;
  const tuitions = (s: ProjectState, slugs: string[]) =>
    slugs.map((k) => Object.values(s.collections.courses.entries).find((e) => e.slug === k)?.values?.tuition);

  it('reads currency marks and thousands separators as the number they hold', () => {
    const s = courses();
    const p = plan(s, [
      ['title', 'tuition'],
      ['A', '$240,000'],
      ['B', '185,000'],
      ['C', '€1,200.50'],
      ['D', '(1,200)'],
      ['E', '-$3,000'],
      ['F', '1 200 USD'],
      ['G', '1\u00a0200'],
      ['H', '(1200)'],
      ['I', '₱1,200'],
      ['J', '1,200 VED']
    ]);
    expect(p.problems).toEqual([]);
    expect(tuitions(apply(s, p), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'])).toEqual([
      240000, 185000, 1200.5, -1200, -3000, 1200, 1200, -1200, 1200, 1200
    ]);
  });

  it('refuses a number that could be read two ways, or a unit that is no currency', () => {
    const p = plan(courses(), [
      ['title', 'tuition'],
      ['A', '1.234,56'],
      ['B', '12,34'],
      ['C', 'abc'],
      ['D', '1 200 RPM'],
      ['E', '(-1,200)']
    ]);
    expect(p.problems.length).toBe(5);
  });

  it('reads a long run of spaces in a cell quickly', () => {
    const t = Date.now();
    const p = plan(courses(), [
      ['title', 'tuition'],
      ['A', `1${' '.repeat(40000)}x`]
    ]);
    expect(p.problems.length).toBe(1);
    expect(Date.now() - t).toBeLessThan(500);
  });

  it('imports reference fields by slug or ID, and writes them back as slugs', () => {
    const s = withStaff();
    expect(fieldsLeftOut(s.collections.courses)).toEqual([]);
    const p = plan(s, [
      ['title', 'lead', 'team'],
      ['A', 'ada', 'ada; Bo'],
      ['B', 'en_bo000001', 'en_ada00001,bo'],
      ['C', '', '']
    ]);
    expect(p.problems).toEqual([]);
    const t = apply(s, p);
    const a = Object.values(t.collections.courses.entries).find((e) => e.slug === 'a')!;
    expect(a.values?.lead).toBe('en_ada00001');
    expect(a.values?.team).toEqual(['en_ada00001', 'en_bo000001']);
    const sheet = collectionSheet(t, 'courses');
    const row = sheet.find((r) => r[0] === 'b')!;
    expect(row[sheet[0].indexOf('lead')]).toBe('bo');
    expect(row[sheet[0].indexOf('team')]).toBe('ada; bo');
    const again = plan(t, sheet, 'update');
    expect(again.problems).toEqual([]);
    expect(again.updates).toBe(0);
  });

  it('names a reference that matches no entry, names several for one, or is only separators', () => {
    const p = plan(withStaff(), [
      ['title', 'lead'],
      ['A', 'nobody'],
      ['B', 'ada; bo'],
      ['C', ';']
    ]);
    expect(p.problems.length).toBe(3);
    expect(
      planRecordImport(
        withStaff(),
        'courses',
        readJsonTable('c.json', JSON.stringify([{ title: 'A', team: [' ', ''] }])),
        ['title', 'field:team'],
        'skip'
      ).problems.length
    ).toBe(1);
    expect(p.problems.join(' ')).toContain('nobody');
  });
});

describe('a Webflow CMS export (#5393)', () => {
  /** A Business site with a Journal of records: a summary, a featured flag and an event date, at /journal/. */
  function journal(): ProjectState {
    const s = createStarterState('business', 'Riverside Gardens', false);
    return applyOperations(s, [
      {
        type: 'collection.create',
        collectionId: 'journal',
        name: 'Journal',
        kind: 'structured',
        hasBody: false,
        pages: { detail: true, archive: true },
        route: '/journal/',
        fields: {
          summary: { type: 'string', label: 'Post Summary', default: '' },
          featured: { type: 'boolean', label: 'Featured', default: false },
          held: { type: 'date', label: 'Held on', default: '', time: true }
        }
      }
    ] as EditOperation[]).state;
  }
  const table = () => readCsvTable('Riverside Gardens - Blog Posts.csv', webflowPosts);
  const planned = (s: ProjectState, existing: 'skip' | 'update' = 'skip', t = table()) =>
    planRecordImport(s, 'journal', t, suggestMapping(s.collections.journal, t.columns), existing);
  const entry = (s: ProjectState, slug: string) => Object.values(s.collections.journal.entries).find((e) => e.slug === slug)!;
  const landed = (s: ProjectState, p: ReturnType<typeof planned>) =>
    applyOperations(
      s,
      p.records.map((r) => r.op)
    ).state;

  it('maps Webflow’s own columns to the name, slug, flags and publication date, and its custom fields by their names', () => {
    const t = table();
    expect(isWebflowExport(t.columns)).toBe(true);
    expect(suggestMapping(journal().collections.journal, t.columns)).toEqual([
      'title',
      'slug',
      null,
      null,
      null,
      'archived',
      'status',
      null,
      null,
      'publishedAt',
      null,
      'field:summary',
      null,
      'field:featured'
    ]);
    // Only Webflow's own header names its items' titles "Name": any other file's Name column is the author's to choose.
    expect(suggestMapping(journal().collections.journal, ['Name', 'Slug', 'Draft'])).toEqual([null, 'slug', 'status']);
  });

  it('keeps Webflow’s columns for its details when the collection has fields or other columns of those names', () => {
    const s = journal();
    s.collections.journal.settings.fields.date = { type: 'date', label: 'Event date', default: '' };
    const columns = [...table().columns, 'Title', 'Status', 'Date'];
    const mapped = suggestMapping(s.collections.journal, columns);
    expect(mapped.slice(0, 10)).toEqual(['title', 'slug', null, null, null, 'archived', 'status', null, null, 'publishedAt']);
    // A column only like a detail Webflow's columns fill is left out; a field of the collection's own keeps its name's column.
    expect(mapped.slice(-3)).toEqual([null, null, 'field:date']);
  });

  it('imports published items published, and drafts, archived items and items never yet published as drafts', () => {
    const s = journal();
    const p = planned(s);
    expect(p.problems).toEqual([]);
    expect(p.creates).toBe(5);
    // Only the queued item (not a draft, never published) takes the import's choice for a record with no status.
    expect(p.defaulted).toBe(0);
    const after = landed(s, p);
    const status = (slug: string) => entry(after, slug).draft;
    expect(status('planting-a-winter-garden')).toBe(false);
    expect(status('tomatoes-on-a-balcony')).toBe(false);
    expect(status('soil-compost-and-you')).toBe(true);
    // Archived in Webflow: off the website, whatever its Draft column says.
    expect(status('our-2023-seed-swap')).toBe(true);
    expect(status('pruning-roses-old-notes')).toBe(true);
    expect(entry(after, 'planting-a-winter-garden')).toMatchObject({
      title: 'Planting a winter garden',
      publishedAt: '2024-03-15',
      values: { summary: 'What to sow before the first frost.', featured: true }
    });
    expect(entry(after, 'our-2023-seed-swap').publishedAt).toBe('2023-09-10');
    expect(entry(after, 'soil-compost-and-you').title).toBe('Soil, compost and you');
  });

  it('matches every item by its slug on a repeat import, and changes nothing', () => {
    const s = landed(journal(), planned(journal()));
    const count = Object.keys(s.collections.journal.entries).length;
    const again = planned(s, 'update');
    expect(again.problems).toEqual([]);
    expect([again.creates, again.updates, again.existing, again.unchanged, again.records.length]).toEqual([0, 0, 5, 5, 0]);
    expect(Object.keys(landed(s, again).collections.journal.entries)).toHaveLength(count);
  });

  it('publishes a draft Webflow has since published, and takes one it has archived off the website, on a repeat import', () => {
    const s = landed(journal(), planned(journal()));
    const rows = parseRows();
    const at = (slug: string) => rows.findIndex((r) => r[1] === slug);
    rows[at('soil-compost-and-you')][6] = 'false';
    rows[at('soil-compost-and-you')][9] = 'Mon Apr 15 2024 10:00:00 GMT+0000 (Coordinated Universal Time)';
    rows[at('tomatoes-on-a-balcony')][5] = 'true';
    const p = planned(s, 'update', readCsvTable('posts.csv', csvText([table().columns, ...rows])));
    expect(p.problems).toEqual([]);
    expect([p.updates, p.publishing, p.unpublishing]).toEqual([2, 1, 1]);
    const after = landed(s, p);
    expect(entry(after, 'soil-compost-and-you')).toMatchObject({ draft: false, publishedAt: '2024-04-15' });
    expect(entry(after, 'tomatoes-on-a-balcony').draft).toBe(true);
  });

  it('gives an item queued for its first publish no status: a draft unless the import publishes such items, and left as it is once here', () => {
    const rows = parseRows();
    const queued = rows.findIndex((r) => r[1] === 'tomatoes-on-a-balcony');
    rows[queued][9] = '';
    const t = readCsvTable('posts.csv', csvText([table().columns, ...rows]));
    const s = journal();
    const p = planned(s, 'skip', t);
    expect([p.defaulted, p.published]).toEqual([1, 1]);
    expect(entry(landed(s, p), 'tomatoes-on-a-balcony').draft).toBe(true);
    const published = planRecordImport(s, 'journal', t, suggestMapping(s.collections.journal, t.columns), 'skip', {
      newStatus: 'published'
    });
    expect(entry(landed(s, published), 'tomatoes-on-a-balcony').draft).toBe(false);
    // Already here and published, it stays published.
    const here = landed(s, planned(s));
    expect(planned(here, 'update', t).unchanged).toBe(5);
  });

  it('refuses an archived cell that is not yes or no, by its row and column', () => {
    const rows = parseRows();
    rows[0][5] = 'maybe';
    const p = planned(journal(), 'skip', readCsvTable('posts.csv', csvText([table().columns, ...rows])));
    expect(p.problems).toEqual(['Row 2, Archived: “maybe” is not yes or no (true or false).']);
  });

  it('reads the dates JavaScript writes out as the day and time written, in their own offset', () => {
    const s = journal();
    const t = readCsvTable(
      'events.csv',
      csvText([
        ['Name', 'Published On', 'Held on'],
        [
          'Late',
          'Sun Dec 31 2023 23:30:00 GMT-0500 (Eastern Standard Time)',
          'Sat Mar 09 2024 19:30:00 GMT+1300 (New Zealand Daylight Time)'
        ],
        ['Bad', 'Sun Dec 32 2023 10:00:00 GMT+0000', ''],
        ['Offset', 'Sun Dec 31 2023 10:00:00 GMT+2969', ''],
        ['Weekday', 'Sunday Dec 31 2023 10:00:00 GMT+0000', '']
      ])
    );
    const p = planRecordImport(s, 'journal', t, ['title', 'publishedAt', 'field:held'], 'skip');
    expect(p.problems).toEqual([
      'Row 3, Published On: “Sun Dec 32 2023 10:00:00 GMT+0000” is not a date written YYYY-MM-DD, such as 2026-11-18.',
      'Row 4, Published On: “Sun Dec 31 2023 10:00:00 GMT+2969” is not a date written YYYY-MM-DD, such as 2026-11-18.',
      'Row 5, Published On: “Sunday Dec 31 2023 10:00:00 GMT+0000” is not a date written YYYY-MM-DD, such as 2026-11-18.'
    ]);
    const ok = planRecordImport(s, 'journal', { ...t, rows: t.rows.slice(0, 1) }, ['title', 'publishedAt', 'field:held'], 'skip');
    expect(ok.problems).toEqual([]);
    expect(ok.records[0].op).toMatchObject({ publishedAt: '2023-12-31', values: { held: '2024-03-09T19:30' } });
  });

  it('keeps a Webflow column’s detail for its first column of that name, so a second can’t publish an archived item', () => {
    const t = table();
    const columns = [...t.columns, 'Archived'];
    const rows = parseRows().map((r) => [...r, 'false']);
    const mapped = suggestMapping(journal().collections.journal, columns);
    expect([mapped[5], mapped[columns.length - 1]]).toEqual(['archived', null]);
    const s = journal();
    const p = planRecordImport(s, 'journal', readCsvTable('posts.csv', csvText([columns, ...rows])), mapped, 'skip');
    expect(entry(landed(s, p), 'our-2023-seed-swap').draft).toBe(true);
  });

  it('reads a Published On that is not a date as never published, even with the column left out', () => {
    const rows = parseRows();
    rows[rows.findIndex((r) => r[1] === 'tomatoes-on-a-balcony')][9] = 'N/A';
    const t = readCsvTable('posts.csv', csvText([table().columns, ...rows]));
    const s = journal();
    const mapping = suggestMapping(s.collections.journal, t.columns).map((m) => (m === 'publishedAt' ? null : m));
    const p = planRecordImport(s, 'journal', t, mapping, 'skip');
    expect(p.problems).toEqual([]);
    expect(entry(landed(s, p), 'tomatoes-on-a-balcony').draft).toBe(true);
  });

  it('reads a Published On written as Notion writes a date as published, read or not, as its day (#5641)', () => {
    const rows = parseRows();
    rows[rows.findIndex((r) => r[1] === 'tomatoes-on-a-balcony')][9] = 'March 3, 2026';
    const t = readCsvTable('posts.csv', csvText([table().columns, ...rows]));
    const s = journal();
    const read = planned(s, 'skip', t);
    expect([read.problems, read.defaulted]).toEqual([[], 0]);
    expect(entry(landed(s, read), 'tomatoes-on-a-balcony')).toMatchObject({ draft: false, publishedAt: '2026-03-03' });
    const mapping = suggestMapping(s.collections.journal, t.columns).map((m) => (m === 'publishedAt' ? null : m));
    const left = planRecordImport(s, 'journal', t, mapping, 'skip');
    expect([left.problems, left.defaulted]).toEqual([[], 0]);
    const tomatoes = left.records.find((r) => (r.op as { slug?: string }).slug === 'tomatoes-on-a-balcony')!.op;
    // Left out, the column says only that the item was published: it gives no date.
    expect(tomatoes).not.toHaveProperty('publishedAt');
    expect(entry(landed(s, left), 'tomatoes-on-a-balcony').draft).toBe(false);
  });

  it('leaves a draft already here a draft when Webflow has only queued it', () => {
    const s = landed(journal(), planned(journal()));
    const rows = parseRows();
    const soil = rows.findIndex((r) => r[1] === 'soil-compost-and-you');
    rows[soil][6] = 'false';
    const p = planned(s, 'update', readCsvTable('posts.csv', csvText([table().columns, ...rows])));
    expect([p.updates, p.unchanged, p.publishing]).toEqual([0, 5, 0]);
  });

  it('writes a field named archived with its prefix, so the collection’s own file reads back into it', () => {
    const s = journal();
    s.collections.journal.settings.fields.archived = { type: 'boolean', label: 'Old archive flag', default: false };
    const header = collectionSheet(s, 'journal')[0];
    expect(header).toContain('field.archived');
    expect(header).not.toContain('archived');
    expect(suggestMapping(s.collections.journal, header)[header.indexOf('field.archived')]).toBe('field:archived');
  });

  /** The fixture's records, as rows of cells to change. */
  function parseRows(): string[][] {
    return table().rows.map((r) => r.map((c) => String(c ?? '')));
  }

  describe('an item whose slug changed in Webflow (#6271)', () => {
    const COLLECTION = '6571d2a0e4b0c1a2f3d4e5f6';
    const LOCALE = '6571d2a0e4b0c1a2f3d4e500';
    /** The project once the website has been exported as it is now: only an address it delivered is kept when it moves. */
    const exported = (s: ProjectState): ProjectState => {
      const live = publishedState(s);
      return { ...s, published: withPublished(s.published, live, deliveredEntries(live)) ?? s.published };
    };
    const file = (rows: string[][]) => readCsvTable('posts.csv', csvText([table().columns, ...rows]));
    const plannedWith = (s: ProjectState, t: ReturnType<typeof file>, existing: 'skip' | 'update', matchItems?: boolean) =>
      planRecordImport(s, 'journal', t, suggestMapping(s.collections.journal, t.columns), existing, {
        ...(matchItems !== undefined ? { matchItems } : {})
      });
    /** The fixture's items imported, its first one published, then the website exported. */
    const imported = () => exported(landed(journal(), planned(journal())));
    /** The fixture's rows with the first item's slug corrected in Webflow, and another item's summary edited. */
    const corrected = () => {
      const rows = parseRows();
      rows[0][1] = 'winter-garden';
      rows[1][11] = 'Notes on soil, finished.';
      return rows;
    };

    it('remembers the Webflow item each entry was imported as, by its collection, locale and item IDs', () => {
      const s = landed(journal(), planned(journal()));
      expect(entry(s, 'planting-a-winter-garden').imported).toEqual({
        kind: 'webflow',
        collection: COLLECTION,
        locale: LOCALE,
        item: '6571d2b8e4b0c1a2f3d4e601'
      });
    });

    it('moves the entry to the item’s new slug, keeping it and its old address, rather than adding the item twice', () => {
      const s = imported();
      const id = entry(s, 'planting-a-winter-garden').id;
      const p = plannedWith(s, file(corrected()), 'update');
      expect(p.problems).toEqual([]);
      expect([p.creates, p.updates, p.existing, p.itemMoves, p.itemConflicts]).toEqual([0, 2, 5, 1, 0]);
      expect(p.moved).toEqual([
        {
          row: 0,
          entryId: id,
          title: 'Planting a winter garden',
          from: 'planting-a-winter-garden',
          to: 'winter-garden',
          fromRoute: '/journal/planting-a-winter-garden/',
          toRoute: '/journal/winter-garden/',
          kept: true
        }
      ]);
      const after = landed(s, p);
      expect(Object.keys(after.collections.journal.entries)).toHaveLength(5);
      expect(after.collections.journal.entries[id].slug).toBe('winter-garden');
      expect(entry(after, 'soil-compost-and-you').values.summary).toBe('Notes on soil, finished.');
      // The old address leads to the same entry at its new one.
      expect(routeOwners(after)).toContainEqual(
        expect.objectContaining({ kind: 'redirect', route: '/journal/planting-a-winter-garden/', entryId: id })
      );
      // Imported again, the file changes nothing.
      expect(plannedWith(after, file(corrected()), 'update').records).toEqual([]);
    });

    it('says an address the website was never exported with leads nowhere once the entry moves', () => {
      const s = landed(journal(), planned(journal()));
      const p = plannedWith(s, file(corrected()), 'update');
      expect(p.moved.map((m) => [m.to, m.kept])).toEqual([['winter-garden', false]]);
    });

    it('imports the item as a new entry when matching by slug alone, and leaves the entry here while skipping', () => {
      const s = imported();
      const bySlug = plannedWith(s, file(corrected()), 'update', false);
      expect(bySlug.problems).toEqual([]);
      expect([bySlug.creates, bySlug.updates, bySlug.moved.length, bySlug.itemMoves]).toEqual([1, 1, 0, 1]);
      // The new entry is no second copy of the item: it remembers none, so the entry here stays the item's.
      const made = bySlug.records.find((r) => r.op.type === 'entry.create')!.op as { slug?: string; imported?: unknown };
      expect(made).toMatchObject({ slug: 'winter-garden' });
      expect(made.imported).toBeUndefined();
      const skipping = plannedWith(s, file(corrected()), 'skip');
      expect([skipping.creates, skipping.existing, skipping.records.length, skipping.itemMoves]).toEqual([0, 5, 0, 1]);
    });

    it('stops at a new slug another entry has, naming both addresses, and updates that entry by slug alone if chosen', () => {
      const s = imported();
      const rows = parseRows();
      rows[0][1] = 'soil-compost-and-you';
      rows[1][1] = 'soil';
      const p = plannedWith(s, file(rows), 'update');
      expect(p.problems).toEqual([
        'Row 2, Slug: Webflow item 6571d2b8e4b0c1a2f3d4e601 is “Planting a winter garden” at /journal/planting-a-winter-garden/, but its slug “soil-compost-and-you” is the address of “Soil, compost and you” at /journal/soil-compost-and-you/. Compare the two, then correct the file or match by slug alone.'
      ]);
      expect(p.itemConflicts).toBe(1);
      const bySlug = plannedWith(s, file(rows), 'update', false);
      expect(bySlug.problems).toEqual([]);
      expect(bySlug.itemConflicts).toBe(1);
    });

    it('stops at an old slug another record’s item moves away from', () => {
      const s = imported();
      const rows = corrected();
      const other = [...rows[1]];
      other[0] = 'A new winter piece';
      other[1] = 'planting-a-winter-garden';
      other[4] = '6571d2b8e4b0c1a2f3d4e699';
      const p = plannedWith(s, file([...rows, other]), 'update');
      expect(p.problems).toEqual([
        'Row 7, Slug: “planting-a-winter-garden” is the slug of “Planting a winter garden” at /journal/planting-a-winter-garden/, which row 2 already names by its Webflow item. Compare the two, then correct the file or match by slug alone.'
      ]);
    });

    it('stops at two records of one item, and at an item two entries here came from', () => {
      const s = imported();
      const rows = corrected();
      const twice = [...rows[0]];
      twice[1] = 'winter-garden-again';
      expect(plannedWith(s, file([...rows, twice]), 'update').problems).toEqual([
        'Row 2 and row 7 are the same Webflow item (Item ID 6571d2b8e4b0c1a2f3d4e601): keep one of them in the file, or match by slug alone.'
      ]);
      const copied = structuredClone(s);
      copied.collections.journal.entries[entry(s, 'soil-compost-and-you').id].imported = entry(s, 'planting-a-winter-garden').imported;
      const p = plannedWith(copied, file(corrected()), 'update');
      expect(p.problems).toEqual([
        'Row 2 is Webflow item 6571d2b8e4b0c1a2f3d4e601, which 2 entries here came from: “Planting a winter garden” at /journal/planting-a-winter-garden/ and “Soil, compost and you” at /journal/soil-compost-and-you/. Compare them and delete the copy, or match by slug alone.',
        // The copy at row 3's slug says it is the other item, so the slug alone doesn't make it row 3's.
        'Row 3, Slug: “soil-compost-and-you” is the slug of “Soil, compost and you” at /journal/soil-compost-and-you/, which came from another Webflow item (Item ID 6571d2b8e4b0c1a2f3d4e601). Compare the two, then correct the file or match by slug alone.'
      ]);
    });

    it('keeps an item of another locale, and a file that is no Webflow export, apart from the entries here', () => {
      const s = imported();
      const rows = corrected();
      rows[0][3] = '6571d2a0e4b0c1a2f3d4e5ff';
      const p = plannedWith(s, file(rows), 'update');
      expect(p.problems).toEqual([]);
      expect([p.creates, p.moved.length, p.itemMoves]).toEqual([1, 0, 0]);
      expect((p.records.find((r) => r.op.type === 'entry.create')!.op as { imported?: unknown }).imported).toMatchObject({
        locale: '6571d2a0e4b0c1a2f3d4e5ff'
      });
      // The same IDs in a file without Webflow's own columns name nothing: its records are matched by slug alone.
      const plain = readCsvTable(
        'printers.csv',
        csvText([
          ['Name', 'Slug', 'Collection ID', 'Item ID'],
          ['Planting a winter garden', 'winter-garden', COLLECTION, '6571d2b8e4b0c1a2f3d4e601']
        ])
      );
      const q = planRecordImport(s, 'journal', plain, ['title', 'slug', null, null], 'update');
      expect([q.creates, q.updates, q.itemMoves]).toEqual([1, 0, 0]);
      expect((q.records[0].op as { imported?: unknown }).imported).toBeUndefined();
    });

    it('stops at a slug an entry from another Webflow item has, and leaves that entry’s origin as it is by slug alone', () => {
      const s = imported();
      const rows = parseRows();
      rows[0][4] = '6571d2b8e4b0c1a2f3d4e6aa';
      rows[0][11] = 'Someone else’s winter garden.';
      const p = plannedWith(s, file(rows), 'update');
      expect(p.problems).toEqual([
        'Row 2, Slug: “planting-a-winter-garden” is the slug of “Planting a winter garden” at /journal/planting-a-winter-garden/, which came from another Webflow item (Item ID 6571d2b8e4b0c1a2f3d4e601). Compare the two, then correct the file or match by slug alone.'
      ]);
      const bySlug = plannedWith(s, file(rows), 'update', false);
      expect(bySlug.problems).toEqual([]);
      const op = bySlug.records.find((r) => r.row === 0)!.op as { imported?: unknown; values?: unknown };
      expect(op.values).toEqual({ summary: 'Someone else’s winter garden.' });
      expect(op.imported).toBeUndefined();
    });

    it('tells another item at an entry’s slug by its Item ID alone when its other IDs can’t be read', () => {
      const rows = parseRows();
      rows[0][3] = 'not-a-locale';
      rows[0][4] = '6571d2b8e4b0c1a2f3d4e6aa';
      expect(plannedWith(imported(), file(rows), 'update').problems).toEqual([
        'Row 2, Slug: “planting-a-winter-garden” is the slug of “Planting a winter garden” at /journal/planting-a-winter-garden/, which came from another Webflow item (Item ID 6571d2b8e4b0c1a2f3d4e601). Compare the two, then correct the file or match by slug alone.'
      ]);
    });

    it('never replaces where an entry came from, by the import or by hand', () => {
      const s = imported();
      const soil = entry(s, 'soil-compost-and-you').id;
      s.collections.journal.entries[soil].imported = { kind: 'wordpress', site: 'https://example.com', postId: '12' };
      const rows = parseRows();
      rows[1][11] = 'Notes on soil, finished.';
      const op = plannedWith(s, file(rows), 'update').records.find((r) => r.row === 1)!.op as { imported?: unknown };
      expect(op.imported).toBeUndefined();
      expect(() =>
        applyOperations(s, [
          {
            type: 'entry.update',
            collectionId: 'journal',
            entryId: soil,
            imported: { kind: 'webflow', collection: COLLECTION, item: '6571d2b8e4b0c1a2f3d4e602' }
          }
        ] as EditOperation[])
      ).toThrow(/already remembers where it was imported from/);
    });

    it('keeps a skipped item’s new slug from a new entry’s title', () => {
      const rows = corrected();
      const fresh = [...rows[1]];
      fresh[0] = 'Winter garden';
      fresh[1] = '';
      fresh[4] = '6571d2b8e4b0c1a2f3d4e6bb';
      const p = plannedWith(imported(), file([fresh, ...rows]), 'skip');
      expect(p.problems).toEqual([]);
      expect(p.records.map((r) => (r.op as { slug?: string }).slug)).toEqual(['winter-garden-2']);
    });

    it('takes no new slug while skipping, so a page there stops nothing', () => {
      const s = applyOperations(imported(), [
        { type: 'page.create', title: 'Winter garden', route: '/journal/winter-garden/' }
      ] as EditOperation[]).state;
      expect(plannedWith(s, file(corrected()), 'skip').problems).toEqual([]);
      expect(plannedWith(s, file(corrected()), 'update').problems).toEqual([
        'Row 2, Slug: /journal/winter-garden/ is already the address of the page “Winter garden”. Give the entry another slug.'
      ]);
    });

    it('moves the entries first, so a record before one links to it at its new address', () => {
      const base = journal();
      base.collections.journal.settings.fields.body = { type: 'richtext', label: 'Post Body', default: [] };
      const s = exported(landed(base, planned(base)));
      const moved = entry(s, 'our-2023-seed-swap').id;
      const rows = parseRows();
      rows[2][1] = 'seed-swap-2023';
      rows[0][10] = '<p>See <a href="/journal/seed-swap-2023/">the swap</a>.</p>';
      const p = plannedWith(s, file(rows), 'update');
      expect(p.problems).toEqual([]);
      expect(p.records.filter((r) => r.move).map((r) => r.op)).toEqual([
        { type: 'entry.update', collectionId: 'journal', entryId: moved, slug: 'seed-swap-2023' }
      ]);
      const after = landed(s, p);
      expect(JSON.stringify(entry(after, 'planting-a-winter-garden').values.body)).toContain(
        JSON.stringify({ type: 'entry', target: moved })
      );
      expect(after.collections.journal.entries[moved].slug).toBe('seed-swap-2023');
    });

    it('says the old address of an entry the import makes a draft leads nowhere', () => {
      const rows = corrected();
      rows[0][6] = 'true';
      const p = plannedWith(imported(), file(rows), 'update');
      expect(p.moved.map((m) => [m.to, m.kept])).toEqual([['winter-garden', false]]);
    });

    it('imports a Webflow export in Content mode, its items remembered', () => {
      const s = journal();
      s.manifest.editingMode = 'content';
      const p = planned(s);
      expect(p.problems).toEqual([]);
      expect(entry(landed(s, p), 'planting-a-winter-garden').imported).toMatchObject({ kind: 'webflow' });
    });

    it('remembers the item of an entry here it updates by slug, once the record changes it', () => {
      const s = imported();
      const id = entry(s, 'soil-compost-and-you').id;
      delete s.collections.journal.entries[id].imported;
      const unchanged = plannedWith(s, file(parseRows()), 'update');
      expect(unchanged.records).toEqual([]);
      const rows = parseRows();
      rows[1][11] = 'Notes on soil, finished.';
      const p = plannedWith(s, file(rows), 'update');
      expect(p.records[0].op).toMatchObject({ entryId: id, imported: { kind: 'webflow', item: '6571d2b8e4b0c1a2f3d4e602' } });
      expect(landed(s, p).collections.journal.entries[id].imported).toMatchObject({ item: '6571d2b8e4b0c1a2f3d4e602' });
    });
  });
});

describe('HTML cells and pictures by their web addresses (#5394)', () => {
  const header = ['title', 'slug', 'summary', 'photo'];
  const summaryOf = (s: ProjectState, p: ReturnType<typeof plan>, slug: string) =>
    Object.values(apply(s, p).collections.courses.entries).find((e) => e.slug === slug)!.values?.summary;

  it('reads a Webflow rich text cell as formatted text, its headings, lists, links and emphasis kept and anything active left out', () => {
    const s = courses();
    const html =
      '<h2>Before the frost</h2><p>Cold frames, <strong>cloches</strong> and a <em>little</em> patience. ' +
      'Read <a href="https://example.com/guide" target="_blank">the guide</a>.</p>' +
      '<ul><li>Garlic</li><li>Broad <strong>beans</strong></li></ul>' +
      '<script>alert("x")</script><figure class="w-richtext-figure-type-image"><div><img src="https://cdn.prod.website-files.com/a/b.jpg" alt=""></div></figure>' +
      '<h4>Further reading</h4><blockquote>Sow little and often.</blockquote>';
    const p = plan(s, [header, ['Winter sowing', 'winter', html, '']]);
    expect(p.problems).toEqual([]);
    expect(p.pictureLinks).toEqual([{ row: 0, column: 2, pictures: 1 }]);
    expect(summaryOf(s, p, 'winter')).toEqual([
      // A field's text has no section headings: the first heading is the next level down.
      { type: 'h3', spans: [{ text: 'Before the frost' }] },
      {
        type: 'p',
        spans: [
          { text: 'Cold frames, ' },
          { text: 'cloches', strong: true },
          { text: ' and a ' },
          { text: 'little', em: true },
          { text: ' patience. Read ' },
          { text: 'the guide', link: { type: 'url', target: 'https://example.com/guide', newTab: true } },
          { text: '.' }
        ]
      },
      { type: 'ul', items: [[{ text: 'Garlic' }], [{ text: 'Broad ' }, { text: 'beans', strong: true }]] },
      // A picture with no description or caption is still a way to it (#6272).
      { type: 'p', spans: [{ text: 'Picture', link: { type: 'url', target: 'https://cdn.prod.website-files.com/a/b.jpg' } }] },
      { type: 'h4', spans: [{ text: 'Further reading' }] },
      { type: 'blockquote', spans: [{ text: 'Sow little and often.' }] }
    ]);
    // The same file again changes nothing: the text read from the HTML is the entry's, and nothing is said again.
    const again = plan(apply(s, p), [header, ['Winter sowing', 'winter', html, '']], 'update');
    expect([again.problems, again.unchanged, again.updates, again.pictureLinks]).toEqual([[], 1, 0, []]);
  });

  it('keeps each picture of an HTML cell as a link to it, with its description and caption, in its place, and names its cell (#6272)', () => {
    const s = courses();
    const photo = 'https://images.example.com/proof-4.jpg';
    const figure =
      `<p>Proofs follow.</p><figure><img src='${photo}' alt='Proof 4'><figcaption>Compare the two editions.</figcaption></figure>` +
      '<p>Made on Monday.</p>';
    const inline = `<p>Close up</p><p><img src='${photo}' alt='Last print'></p><p>End of run.</p>`;
    const captioned = `<figure><img src="data:image/png;base64,AAAA" alt=""><figcaption>The <em>first</em> state.</figcaption></figure>`;
    const p = plan(s, [
      header,
      ['Zola Page', 'zola-page', figure, ''],
      ['Remy Pine', 'remy-pine', inline, ''],
      ['Plain', 'plain', '<p>No pictures here.</p>', ''],
      ['Embedded', 'embedded', captioned, '']
    ]);
    expect(p.problems).toEqual([]);
    const link = { type: 'url', target: photo };
    expect(summaryOf(s, p, 'zola-page')).toEqual([
      { type: 'p', spans: [{ text: 'Proofs follow.' }] },
      { type: 'p', spans: [{ text: 'Proof 4', link }] },
      { type: 'p', spans: [{ text: 'Compare the two editions.' }] },
      { type: 'p', spans: [{ text: 'Made on Monday.' }] }
    ]);
    expect(summaryOf(s, p, 'remy-pine')).toEqual([
      { type: 'p', spans: [{ text: 'Close up' }] },
      { type: 'p', spans: [{ text: 'Last print', link }] },
      { type: 'p', spans: [{ text: 'End of run.' }] }
    ]);
    // A picture held in the page itself has no address to link to: its caption alone is kept.
    expect(summaryOf(s, p, 'embedded')).toEqual([{ type: 'p', spans: [{ text: 'The first state.' }] }]);
    // Each cell named by its record and column, for the review to say: the plain one is not.
    expect(p.pictureLinks).toEqual([
      { row: 0, column: 2, pictures: 1 },
      { row: 1, column: 2, pictures: 1 },
      { row: 3, column: 2, pictures: 1 }
    ]);
  });

  it('links each of a cell’s pictures to its own address, a lazy one’s real address, and never one on the old site’s own (#6272)', () => {
    const s = courses();
    // An earlier row makes /courses/clay/: a picture's address of the old site's is still no link to it.
    const html =
      `<p><img src='https://cdn.example.com/blank.gif' data-src='https://cdn.example.com/front.jpg' alt='Front'></p>` +
      `<p>Between them.</p><p><img src='https://cdn.example.com/back.jpg' alt='Back'></p><p><img src='/courses/clay' alt='Clay'></p>`;
    const p = plan(s, [header, ['Clay', 'clay', '', ''], ['Plates', 'plates', html, '']]);
    expect(p.problems).toEqual([]);
    expect(summaryOf(s, p, 'plates')).toEqual([
      { type: 'p', spans: [{ text: 'Front', link: { type: 'url', target: 'https://cdn.example.com/front.jpg' } }] },
      { type: 'p', spans: [{ text: 'Between them.' }] },
      { type: 'p', spans: [{ text: 'Back', link: { type: 'url', target: 'https://cdn.example.com/back.jpg' } }] },
      { type: 'p', spans: [{ text: 'Clay' }] }
    ]);
    expect(p.pictureLinks).toEqual([{ row: 1, column: 2, pictures: 3 }]);
  });

  it('never stops an import for its pictures’ links: past their own limit, a picture takes a shorter address or keeps its words (#6272)', () => {
    const s = courses();
    const long = (i: number) => `https://cdn.example.com/${String(i).padStart(2, '0')}/${'a'.repeat(4000)}.jpg`;
    const html =
      Array.from(
        { length: 30 },
        (_, i) => `<p><img src='https://cdn.example.com/${i}.jpg' data-src='${long(i)}' alt='Plate ${i}'></p>`
      ).join('') +
      // The text's own link counts apart: with the pictures', the cell's links go past what the text's may add up to.
      `<p><a href='https://example.com/${'b'.repeat(9000)}'>Notes</a></p>`;
    const p = plan(s, [header, ['Plates', 'plates', html, '']]);
    expect(p.problems).toEqual([]);
    const targets = (summaryOf(s, p, 'plates') as Array<{ spans: Array<{ link?: { target: string } }> }>).map(
      (b) => b.spans[0].link?.target
    );
    // The long addresses while they fit, then each picture's short one.
    expect(targets.slice(0, 30).filter((t) => t?.length && t.length > 4000)).toHaveLength(24);
    expect(targets.slice(24, 30)).toEqual(Array.from({ length: 6 }, (_, i) => `https://cdn.example.com/${i + 24}.jpg`));
    expect(targets[30]).toBe(`https://example.com/${'b'.repeat(9000)}`);
    expect(p.pictureLinks).toEqual([{ row: 0, column: 2, pictures: 30 }]);
  });

  it('reads a Framer cell after a comment, keeps a link to a page of the site, and keeps the words of a link it can’t', () => {
    const s = courses();
    const about = Object.values(s.pages).find((p) => p.route === '/about/')!.id;
    const html =
      '<!-- framer-rich-text --><h1>Our story</h1><ol><li><p>Founded in 1902</p></li><li><p>Moved in 1950</p></li></ol>' +
      '<p><a href="javascript:alert(1)">Click</a>, <a href="/about/">about us</a>, <a href="/old-site/nowhere">gone</a> and ' +
      '<a href="mailto:hello@example.com">email</a>.</p>';
    const p = plan(s, [header, ['History', 'history', html, '']]);
    expect(p.problems).toEqual([]);
    expect(summaryOf(s, p, 'history')).toEqual([
      { type: 'h3', spans: [{ text: 'Our story' }] },
      { type: 'ol', items: [[{ text: 'Founded in 1902' }], [{ text: 'Moved in 1950' }]] },
      {
        type: 'p',
        spans: [
          { text: 'Click, ' },
          { text: 'about us', link: { type: 'page', target: about } },
          { text: ', gone and ' },
          { text: 'email', link: { type: 'email', target: 'hello@example.com' } },
          { text: '.' }
        ]
      }
    ]);
  });

  it('reads Markdown with a tag further in as Markdown, and a cell starting with an inline element as HTML', () => {
    const s = courses();
    const p = plan(s, [
      header,
      ['Markdown', 'markdown', '**Bold** and <em>tagged</em>', ''],
      ['Inline', 'inline', '<strong>Only</strong> this', '']
    ]);
    expect(p.problems).toEqual([]);
    // The text form keeps a tag as its words, as it always has.
    expect(summaryOf(s, p, 'markdown')).toEqual([{ type: 'p', spans: [{ text: 'Bold', strong: true }, { text: ' and <em>tagged</em>' }] }]);
    expect(summaryOf(s, p, 'inline')).toEqual([{ type: 'p', spans: [{ text: 'Only', strong: true }, { text: ' this' }] }]);
  });

  it('reads a cell that only starts like a tag as its words, and a whole HTML document as HTML', () => {
    const s = courses();
    const p = plan(s, [
      header,
      ['Tag', 'tag', '<p is the opening tag of a paragraph', ''],
      ['Page', 'page', '<!DOCTYPE html>\n<html><body><p>From a <em>whole</em> page</p></body></html>', ''],
      ['Quoted', 'quoted', '<p title="2 < 3">Less</p>', ''],
      ['Open', 'open', '<p title="2 > 1, and the rest', '']
    ]);
    expect(p.problems).toEqual([]);
    expect(summaryOf(s, p, 'tag')).toEqual([{ type: 'p', spans: [{ text: '<p is the opening tag of a paragraph' }] }]);
    expect(summaryOf(s, p, 'page')).toEqual([{ type: 'p', spans: [{ text: 'From a ' }, { text: 'whole', em: true }, { text: ' page' }] }]);
    // An attribute's quotes hold what they hold: a tag ends at its own angle bracket.
    expect(summaryOf(s, p, 'quoted')).toEqual([{ type: 'p', spans: [{ text: 'Less' }] }]);
    expect(summaryOf(s, p, 'open')).toEqual([{ type: 'p', spans: [{ text: '<p title="2 > 1, and the rest' }] }]);
  });

  it('writes text that starts as a tag into the collection’s file so that it reads back as words', () => {
    const s = courses();
    const made = apply(s, plan(s, [header, ['Tags', 'tags', '<p>&lt;em&gt;Example&lt;/em&gt; in a sentence</p>', '']]));
    const words = [{ type: 'p', spans: [{ text: '<em>Example</em> in a sentence' }] }];
    expect(Object.values(made.collections.courses.entries).find((e) => e.slug === 'tags')!.values?.summary).toEqual(words);
    // Into an empty collection, as another project would take it.
    const sheet = collectionSheet(made, 'courses');
    const back = planRecordImport(
      s,
      'courses',
      readCsvTable('c.csv', csvText(sheet)),
      suggestMapping(s.collections.courses, sheet[0]),
      'skip'
    );
    expect(back.problems).toEqual([]);
    expect(Object.values(apply(s, back).collections.courses.entries).find((e) => e.slug === 'tags')!.values?.summary).toEqual(words);
  });

  it('links an HTML cell to an entry a row before it makes, and keeps the words of a link to one a later row makes', () => {
    const s = courses();
    const p = plan(s, [
      header,
      ['Clay', 'clay', '<p>Then <a href="/courses/soil/">the soil course</a>.</p>', ''],
      ['Soil', 'soil', '<p>Read <a href="/courses/clay">the clay course</a> first.</p>', ''],
      // Read as the engine reads an address: escaped as a browser copies it. A section of an entry's page is no link an
      // entry keeps, and an address that differs is no entry's.
      [
        'Silt',
        'silt',
        '<p><a href="/courses/clay#beds">Beds</a>, <a href="/courses/clay?ref=silt">soil</a>, <a href="/courses/clay-pots/">pots</a> and <a href="/courses/cl%61y/">clay</a>.</p>',
        ''
      ]
    ]);
    expect(p.problems).toEqual([]);
    const after = apply(s, p);
    const made = (slug: string) => Object.values(after.collections.courses.entries).find((e) => e.slug === slug)!;
    expect(made('soil').values?.summary).toEqual([
      {
        type: 'p',
        spans: [{ text: 'Read ' }, { text: 'the clay course', link: { type: 'entry', target: made('clay').id } }, { text: ' first.' }]
      }
    ]);
    // The engine makes the entries in the file's order: Soil is not there yet as Clay is made.
    expect(made('clay').values?.summary).toEqual([{ type: 'p', spans: [{ text: 'Then the soil course.' }] }]);
    expect(made('silt').values?.summary).toEqual([
      {
        type: 'p',
        spans: [{ text: 'Beds, soil, pots and ' }, { text: 'clay', link: { type: 'entry', target: made('clay').id } }, { text: '.' }]
      }
    ]);
  });

  it('says an HTML cell too long to read at its column, and reads cells that would be slow to read at once', () => {
    const s = courses();
    const long = plan(s, [header, ['Long', 'long', `<p>${'<br>'.repeat(200_001)}</p>`, '']]);
    expect(long.problems).toEqual(['Row 2, summary: it is too long to read.']);
    expect(long.columnProblems[2]).toBe(1);
    // A link kept by each run of formatting inside it is stored as often: its address counts each time.
    const wide = plan(s, [
      header,
      ['Wide', 'wide', `<p><a href="https://example.com/${'a'.repeat(5000)}">${'<b>x</b><i>y</i>'.repeat(30)}</a></p>`, '']
    ]);
    expect(wide.problems).toEqual([
      'Row 2, summary: its links’ addresses add up to more than 100,000 characters, the most one cell’s links can have: shorten or remove some.'
    ]);
    // Each read in one pass: a long email address, a long run of spaces in code, and many lists one after another.
    const timed = (cell: string) => {
      const started = Date.now();
      const p = plan(s, [header, ['Slow', 'slow', cell, '']]);
      expect(Date.now() - started).toBeLessThan(2000);
      return (
        p.records[0].op as unknown as { values: { summary: Array<{ type: string; items?: unknown[]; spans?: Array<{ link?: unknown }> }> } }
      ).values.summary;
    };
    expect(timed(`<p><a href="mailto:a@b${'.b'.repeat(50_000)}@">mail</a></p>`)).toEqual([{ type: 'p', spans: [{ text: 'mail' }] }]);
    expect(timed(`<pre>${' '.repeat(200_000)}x</pre>`).length).toBe(1);
    // Runs inside one long link, joined without writing the link out for each.
    const address = `https://example.com/${'a'.repeat(90_000)}`;
    expect(timed(`<p><a href="${address}">${'<b>x</b>'.repeat(10_000)}</a></p>`)).toEqual([
      { type: 'p', spans: [{ text: 'x'.repeat(10_000), strong: true, link: { type: 'url', target: address } }] }
    ]);
    const lists = timed('<ul><li>a</li></ul>'.repeat(50_000));
    expect([lists.length, lists[0].items?.length]).toEqual([1, 50_000]);
  });

  it('holds a picture’s address beside its record, out of the entry’s values, and counts each address once', () => {
    const s = courses();
    const url = 'https://cdn.prod.website-files.com/6571d2a0/65f0-soil.jpg';
    const p = plan(s, [
      header,
      ['Soil', 'soil', '', url],
      ['Clay', 'clay', '', ` ${url} `],
      ['Sand', 'sand', '', 'http://framerusercontent.com/images/sand.png']
    ]);
    expect(p.problems).toEqual([]);
    expect(p.pictures).toBe(2);
    expect(p.records.map((r) => r.pictures)).toEqual([
      [{ field: 'photo', column: 3, url }],
      [{ field: 'photo', column: 3, url }],
      [{ field: 'photo', column: 3, url: 'http://framerusercontent.com/images/sand.png' }]
    ]);
    expect(p.records.every((r) => !('photo' in ((r.op as { values?: object }).values ?? {})))).toBe(true);
    // The rest of the import is checked as the engine applies it, the pictures waiting for their files.
    expect(Object.keys(apply(s, p).collections.courses.entries)).toHaveLength(4);
  });

  it('names a picture address it can’t download from, by row and column, before anything is downloaded', () => {
    const s = courses();
    const p = plan(s, [
      header,
      ['A', 'a', '', 'not an address'],
      ['B', 'b', '', 'ftp://example.com/b.png'],
      ['C', 'c', '', 'https://ana:secret@example.com/c.png'],
      ['D', 'd', '', 'http://localhost:8080/d.png'],
      ['E', 'e', '', 'http://192.168.1.20/e.png'],
      ['F', 'f', '', 'https://example.com/f.jpg; https://example.com/g.jpg'],
      ['G', 'g', '', 'https://nas/g.png'],
      ['H', 'h', '', 'https://images.example.com/fit?src=https://cdn.example.com/h.jpg'],
      ['I', 'i', '', 'https://res.example.com/w_400,h_300/fallback=one,https://cdn.example.com/i.jpg']
    ]);
    expect(p.problems).toEqual([
      'Row 2, photo: “not an address” is not a web address: it has spaces in it.',
      'Row 3, photo: “ftp://example.com/b.png” is not a web address starting with https:// or http://.',
      // Its password never shown again.
      'Row 4, photo: its address on example.com holds a user name or password: give the picture’s public address.',
      'Row 5, photo: “http://localhost:8080/d.png” is on this computer or a private network, which pictures are never downloaded from.',
      'Row 6, photo: “http://192.168.1.20/e.png” is on this computer or a private network, which pictures are never downloaded from.',
      'Row 7, photo: it gives more than one address, and the field holds one picture.',
      'Row 8, photo: “https://nas/g.png” is on this computer or a private network, which pictures are never downloaded from.'
    ]);
    expect(p.columnProblems[3]).toBe(7);
    // An address inside another's query is one address, as is one with commas in it.
    expect(p.records.flatMap((r) => r.pictures ?? []).map((x) => x.url)).toEqual([
      'https://images.example.com/fit?src=https://cdn.example.com/h.jpg',
      'https://res.example.com/w_400,h_300/fallback=one,https://cdn.example.com/i.jpg'
    ]);
    const json = planRecordImport(
      s,
      'courses',
      readJsonTable('c.json', JSON.stringify([{ title: 'J', photo: 12 }])),
      ['title', 'field:photo'],
      'skip'
    );
    expect(json.problems).toEqual(['Record 1, photo: a picture is given by its web address, written as text.']);
  });

  it('clears an entry’s own picture for a blank cell, keeps one a CSV file leaves blank that shows none, and leaves out the collection’s file', () => {
    let s = courses();
    s = applyOperations(s, [
      {
        type: 'asset.add',
        asset: {
          id: 'a_soil',
          name: 'Soil',
          file: 'static/assets/soil.jpg',
          mime: 'image/jpeg',
          bytes: 10,
          hash: 'h1',
          kind: 'image',
          createdAt: '2026-01-01T00:00:00.000Z'
        }
      },
      {
        type: 'entry.create',
        collectionId: 'courses',
        entryId: 'en_soil0001',
        title: 'Soil',
        slug: 'soil',
        values: { photo: { assetId: 'a_soil', alt: 'Dark soil' } }
      },
      {
        type: 'entry.create',
        collectionId: 'courses',
        entryId: 'en_clay0001',
        title: 'Clay',
        slug: 'clay',
        values: { photo: { assetId: null, alt: '' } }
      }
    ] as EditOperation[]).state;
    const p = plan(
      s,
      [
        ['slug', 'photo'],
        ['soil', ''],
        ['clay', ''],
        ['summer', '']
      ],
      'update'
    );
    expect(p.problems).toEqual([]);
    expect(p.records.map((r) => r.op)).toEqual([
      { type: 'entry.update', collectionId: 'courses', entryId: 'en_soil0001', values: { photo: null }, slug: 'soil' }
    ]);
    expect(p.unchanged).toBe(2);
    // A picture is a file of the library, which no cell holds: the collection's own file leaves it out, and imports back changing nothing.
    const sheet = collectionSheet(s, 'courses');
    expect(sheet[0]).not.toContain('photo');
    const back = planRecordImport(
      s,
      'courses',
      readCsvTable('c.csv', csvText(sheet)),
      suggestMapping(s.collections.courses, sheet[0]),
      'update'
    );
    expect([back.problems, back.updates]).toEqual([[], 0]);
  });

  it('counts an entry whose only change is another picture as updated', () => {
    const s = apply(courses(), plan(courses(), [header, ['Soil', 'soil', '', '']]));
    const p = plan(s, [header, ['Soil', 'soil', '', 'https://example.com/new-soil.jpg']], 'update');
    expect([p.problems, p.updates, p.unchanged, p.pictures]).toEqual([[], 1, 0, 1]);
    expect(p.records[0].pictures).toEqual([{ field: 'photo', column: 3, url: 'https://example.com/new-soil.jpg' }]);
  });

  it('refuses a file giving more pictures than one import downloads', () => {
    const s = courses();
    const rows = (n: number) => Array.from({ length: n }, (_, i) => [`Course ${i}`, `course-${i}`, '', `https://example.com/${i}.jpg`]);
    const most = plan(s, [header, ...rows(500)]);
    expect([most.pictures, most.problems]).toEqual([500, []]);
    const p = plan(s, [header, ...rows(501)]);
    expect(p.pictures).toBe(501);
    expect(p.problems).toEqual([
      'The file gives 501 pictures to download, and one import downloads at most 500: split it into smaller files.'
    ]);
  });
});

describe('a Notion database export (#5641)', () => {
  /** A Business site with Posts: records filed under categories and tags, with a date field with a time of day and one without, at /posts/. */
  function posts(): ProjectState {
    const s = createStarterState('business', 'Hillside Notes', false);
    return applyOperations(s, [
      {
        type: 'collection.create',
        collectionId: 'posts',
        name: 'Posts',
        kind: 'structured',
        hasBody: false,
        pages: { detail: true, archive: true },
        route: '/posts/',
        fields: {
          held: { type: 'date', label: 'Held on', default: '', time: true },
          day: { type: 'date', label: 'Day', default: '' }
        }
      }
    ] as EditOperation[]).state;
  }
  /** Notion's own export of every row of the reference posts' database, as it comes (#5642): a byte order mark, its dates spelled out. */
  const table = () => readCsvTable('Posts 434e45048dd081c3ae46f7b80f92585b_all.csv', notionPosts);
  const planned = (s: ProjectState, existing: 'skip' | 'update' = 'skip', t = table()) =>
    planRecordImport(s, 'posts', t, suggestMapping(s.collections.posts, t.columns), existing);
  const entry = (s: ProjectState, slug: string) => Object.values(s.collections.posts.entries).find((e) => e.slug === slug)!;
  const landed = (s: ProjectState, p: ReturnType<typeof planned>) =>
    applyOperations(
      s,
      p.records.map((r) => r.op)
    ).state;

  it('imports every row as it comes, dated as Notion dates it, its long title shortened', () => {
    const s = posts();
    const t = table();
    expect(suggestMapping(s.collections.posts, t.columns)).toEqual([
      'title',
      null,
      'terms:categories',
      'publishedAt',
      'excerpt',
      'slug',
      'status',
      'terms:tags'
    ]);
    const p = planned(s);
    expect(p.problems).toEqual([]);
    expect([p.creates, p.published, p.defaulted]).toEqual([15, 12, 0]);
    expect(p.shortened).toEqual([5]);
    const after = landed(s, p);
    expect(entry(after, 'compost-heap')).toMatchObject({ title: 'Starting a compost heap', publishedAt: '2026-03-03', draft: false });
    expect(entry(after, 'harvest-supper').publishedAt).toBe('2025-09-27');
    expect(entry(after, 'winter-plans')).toMatchObject({ publishedAt: '2026-11-30', draft: true });
    expect(entry(after, 'members-shed-key')).toMatchObject({ publishedAt: '2026-08-09', draft: true });
  });

  it('imports a status other than published or draft as a draft, whatever new entries are imported as, and names its rows', () => {
    const s = posts();
    const t = table();
    const p = planRecordImport(s, 'posts', t, suggestMapping(s.collections.posts, t.columns), 'skip', { newStatus: 'published' });
    expect(p.problems).toEqual([]);
    // Private and Scheduled: off the website until their author publishes them.
    expect(p.otherStatus).toEqual([6, 12]);
    const after = landed(s, p);
    expect(entry(after, 'members-shed-key').draft).toBe(true);
    expect(entry(after, 'spring-fair-2027')).toMatchObject({ draft: true, publishedAt: '2027-03-01' });
    // Read again to update, a published entry the file now gives another status is taken off the website, and said.
    const here = landed(s, planned(s));
    const rows = table().rows.map((r) => [...r]);
    rows[0][6] = 'In progress';
    const again = planned(here, 'update', { ...t, rows });
    expect([again.problems, again.unpublishing, again.otherStatus]).toEqual([[], 1, [0]]);
    expect(entry(landed(here, again), 'compost-heap').draft).toBe(true);
    // A draft already here that the file updates otherwise stays a draft: its status changes nothing, and is not named.
    rows[0][6] = 'Published';
    rows[6][0] = 'Members’ notes on the shed key, again';
    const edited = planned(here, 'update', { ...t, rows });
    expect([edited.problems, edited.updates, edited.unpublishing, edited.otherStatus]).toEqual([[], 1, 0, []]);
    expect(entry(landed(here, edited), 'members-shed-key')).toMatchObject({ title: 'Members’ notes on the shed key, again', draft: true });
  });

  it('gives a record with a blank status the import’s choice beside one whose status it doesn’t know', () => {
    const s = posts();
    const t = readCsvTable(
      'mixed.csv',
      csvText([
        ['Title', 'Status'],
        ['Blank', ''],
        ['Private', 'Private'],
        ['Archived', 'Not started']
      ])
    );
    const p = planRecordImport(s, 'posts', t, ['title', 'status'], 'skip', { newStatus: 'published' });
    expect([p.problems, p.defaulted, p.published, p.otherStatus]).toEqual([[], 1, 1, [1, 2]]);
    expect(p.records.map((r) => (r.op as { draft?: boolean }).draft)).toEqual([false, undefined, undefined]);
    // Archived, a record is a draft whatever its status says: its status is not what made it one. Not archived, it is.
    const archived = readCsvTable(
      'archived.csv',
      csvText([
        ['Title', 'Status', 'Archived'],
        ['Kept', 'Private', 'true'],
        ['Shown', 'Private', 'false']
      ])
    );
    expect(planRecordImport(s, 'posts', archived, ['title', 'status', 'archived'], 'skip').otherStatus).toEqual([1]);
  });

  it('still refuses a yes or no that says nothing, and anything but published or draft under a column named for one', () => {
    const s = posts();
    const t = readCsvTable(
      'flags.csv',
      csvText([
        ['Title', 'Status', 'Draft', 'Published', 'Is Draft', 'is_published'],
        ['Yes', 'yes', '', '', '', ''],
        ['Flase', '', 'flase', '', '', ''],
        ['Private', '', '', 'Private', '', ''],
        ['Scheduled', '', '', '', 'Scheduled', ''],
        ['Hidden', '', '', '', '', 'Hidden']
      ])
    );
    for (const [i, column] of [
      [1, 'Status'],
      [2, 'Draft'],
      [3, 'Published'],
      [4, 'Is Draft'],
      [5, 'is_published']
    ] as const) {
      const mapping: RecordMapping = ['title', null, null, null, null, null];
      mapping[i] = 'status';
      expect(planRecordImport(s, 'posts', t, mapping, 'skip').problems).toEqual([
        `Row ${i + 1}, ${column}: “${t.rows[i - 1][i]}” is not published or draft.`
      ]);
    }
    // A status that is not text is no status's words.
    const p = planRecordImport(
      s,
      'posts',
      readJsonTable('p.json', '[{"title": "A", "status": 42}, {"title": "B", "status": "Private"}]'),
      ['title', 'status'],
      'skip'
    );
    expect([p.problems, p.otherStatus]).toEqual([['Record 1, status: “42” is not published or draft.'], [1]]);
  });

  it('reads the dates and times Notion writes, a range by its start', () => {
    const s = posts();
    const cases: Array<[string, string, string]> = [
      ['March 3, 2026', '2026-03-03', '2026-03-03'],
      ['February 01, 2024', '2024-02-01', '2024-02-01'],
      ['Sep 26, 2024 12:51 AM', '2024-09-26', '2024-09-26T00:51'],
      ['February 1, 2024 7:00 PM (GMT+1)', '2024-02-01', '2024-02-01T19:00'],
      ['March 3, 2026 09:41', '2026-03-03', '2026-03-03T09:41'],
      ['December 31, 2025 12:00 PM (GMT-5:30)', '2025-12-31', '2025-12-31T12:00'],
      ['March 3, 2026 → March 5, 2026', '2026-03-03', '2026-03-03'],
      ['February 1, 2024 7:00 AM (GMT+1) → 8 AM', '2024-02-01', '2024-02-01T07:00'],
      ['March 3, 2026 8 AM', '2026-03-03', '2026-03-03T08:00'],
      // The day and time as written, never moved across midnight by the offset.
      ['March 3, 2026 11:30 PM (GMT-8)', '2026-03-03', '2026-03-03T23:30']
    ];
    const t = readCsvTable(
      'dates.csv',
      csvText([['Title', 'Date', 'Last edited', 'Held on', 'Day'], ...cases.map(([cell], i) => [`Post ${i}`, cell, cell, cell, cell])])
    );
    const p = planRecordImport(s, 'posts', t, ['title', 'publishedAt', 'updatedAt', 'field:held', 'field:day'], 'skip');
    expect(p.problems).toEqual([]);
    expect(p.records.map((r) => r.op)).toEqual(
      cases.map(([, day, held]) => expect.objectContaining({ publishedAt: day, updatedAt: day, values: { held, day } }))
    );
  });

  it('refuses a spelled date that is no day, or a time that is no time', () => {
    const s = posts();
    const bad = [
      'February 30, 2026',
      'Marchy 3, 2026',
      'March 3, 26',
      'March 3, 2026 13:00 PM',
      'March 3, 2026 0:30 AM',
      'March 3, 2026 9:61 AM',
      'March 3, 2026 24:00',
      'March 3, 2026 9',
      'March 3, 2026 9:00 AM (GMT+99:99)',
      'March 3, 2026 9:00 AM (GMT+15)',
      'March 3, 2026 → ',
      'March 3, 2026 → garbage',
      // A range's end is a day there is, and is only a time of day after a start with one.
      'March 3, 2026 → February 30, 2026',
      'March 3, 2026 → 8 AM',
      'March 3, 2026 7:00 AM → garbage',
      'March 3, 2026 7:00 AM → 8 AM → 9 AM'
    ];
    const t = readCsvTable('dates.csv', csvText([['Title', 'Date'], ...bad.map((cell, i) => [`Post ${i}`, cell])]));
    const p = planRecordImport(s, 'posts', t, ['title', 'publishedAt'], 'skip');
    expect(p.problems).toEqual(
      bad.map((cell, i) => `Row ${i + 2}, Date: “${cell.trim()}” is not a date written YYYY-MM-DD, such as 2026-11-18.`)
    );
  });
});
