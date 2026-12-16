/**
 * List fields (#2934): a collection's entries each hold an ordered list of rows, each row with its own stable ID and
 * one single value for each of the field's cells. The schema and every row are checked as they are written, a change
 * of cells settles the rows entries already hold, and a layout reads the field as a list property whose presence a
 * condition can test.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { AssetRecord, ElementNode, InstanceNode, ListItem, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { entryComparisonProblem, entryFieldPresent, entryFieldSchema, entryFieldSchemas, entryFieldValue } from '@shared/entry-fields';
import { executeTool, toolsForRun, type ToolHost } from '@agent/tools';
import { queryProblem } from '@engine/collection-sources';
import { planSourceSync, syncOperations } from '../../src/main/sources/reconcile';
import { DEFINE_COLLECTION_ARGS } from '@agent/collection-tools';
import { collectionGrantRefusal } from '@shared/collection-grant';
import { collectionsSummary } from '@agent/context';
import { collectionsFromDocs, stateToDocs } from '../../src/main/project/documents';
import { removeRendered, serverHtml } from './generated-site';

afterAll(removeRendered);

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const errors = (s: ProjectState) => validateState(s).filter((d) => d.severity === 'error');

function refusal(s: ProjectState, ...ops: EditOperation[]): string {
  try {
    applyOperations(s, ops);
  } catch (e) {
    return (e as Error).message;
  }
  return '';
}

const asset = (id: string, kind: 'image' | 'document'): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id.slice(2)}-1a2b3c4d.${kind === 'image' ? 'jpg' : 'pdf'}`,
  mime: kind === 'image' ? 'image/jpeg' : 'application/pdf',
  bytes: 10,
  hash: `hash-${id}`,
  kind,
  ...(kind === 'image' ? { width: 1200, height: 800, altSuggestion: 'A freshly painted room' } : {}),
  createdAt: '2026-01-01T00:00:00.000Z'
});

/** A service's questions: every kind of cell a row holds. */
const FAQ = {
  type: 'list',
  label: 'Questions',
  itemLabel: 'Question',
  titleField: 'question',
  max: 4,
  fields: {
    question: { type: 'string', label: 'Question', required: true },
    answer: { type: 'richtext', label: 'Answer' },
    minutes: { type: 'number', label: 'Minutes', min: 0 },
    level: { type: 'enum', label: 'Level', options: ['basic', 'advanced'] },
    free: { type: 'boolean', label: 'Free' },
    photo: { type: 'image', label: 'Photo' },
    guide: { type: 'link', label: 'Guide' },
    clip: { type: 'audio', label: 'Clip' }
  }
};

const ROWS = [
  {
    id: 'i_cost',
    question: 'What does it cost?',
    answer: 'It depends on the size.',
    minutes: 0,
    level: 'basic',
    free: true,
    photo: 'a_room',
    guide: 'document:d_guide',
    clip: { url: 'https://example.com/a.mp3' }
  },
  { id: 'i_time', question: 'How long does it take?' }
];

/** A structured collection of services with a list of questions, one service answering two and one answering none. */
function studio() {
  return run(
    createStarterState('business', 'Harbour Studio', false),
    { type: 'asset.add', asset: asset('a_room', 'image') },
    { type: 'asset.add', asset: asset('d_guide', 'document') },
    {
      type: 'collection.create',
      collectionId: 'services',
      kind: 'structured',
      singularName: 'Service',
      route: '/services/',
      fields: { faqs: FAQ }
    } as unknown as EditOperation,
    { type: 'entry.create', collectionId: 'services', entryId: 'en_paint', title: 'Painting', draft: false, values: { faqs: ROWS } },
    { type: 'entry.create', collectionId: 'services', entryId: 'en_plaster', title: 'Plastering', draft: false }
  );
}

const rows = (s: ProjectState, entryId = 'en_paint') => s.collections.services.entries[entryId].values.faqs as ListItem[];
const setRows = (s: ProjectState, value: unknown, entryId = 'en_paint') =>
  refusal(s, { type: 'entry.update', collectionId: 'services', entryId, values: { faqs: value } });
const setFields = (fields: Record<string, unknown>): EditOperation =>
  ({ type: 'collection.update', collectionId: 'services', fields }) as unknown as EditOperation;

describe('a list field', () => {
  it('is declared with its cells, their row title and counts, and holds no row until an entry adds one', () => {
    const s = studio();
    const f = s.collections.services.settings.fields.faqs;
    expect(f).toMatchObject({ type: 'list', label: 'Questions', itemLabel: 'Question', titleField: 'question', max: 4, default: [] });
    expect(f.type === 'list' && Object.fromEntries(Object.entries(f.fields).map(([k, c]) => [k, c.type]))).toEqual({
      question: 'string',
      answer: 'richtext',
      minutes: 'number',
      level: 'enum',
      free: 'boolean',
      photo: 'image',
      guide: 'link',
      clip: 'audio'
    });
    // A required picture starts empty, as each row must choose its own.
    const made = run(
      s,
      setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, photo: { type: 'image', label: 'Photo', required: true } } } })
    );
    expect(made.collections.services.settings.fields.faqs).toMatchObject({
      fields: { photo: { required: true, default: { assetId: null, alt: '' } } }
    });
    expect(Object.hasOwn(s.collections.services.entries.en_plaster.values, 'faqs')).toBe(false);
    expect(errors(s)).toEqual([]);
  });

  it('works in an editorial collection too', () => {
    const s = run(createStarterState('business', 'Harbour Studio', false), { type: 'collection.create', collectionId: 'posts' }, {
      type: 'collection.update',
      collectionId: 'posts',
      fields: { steps: { type: 'list', label: 'Steps', fields: { step: { type: 'string', label: 'Step' } } } }
    } as unknown as EditOperation);
    const r = applyOperations(s, [
      { type: 'entry.create', collectionId: 'posts', title: 'How to paint', values: { steps: [{ step: 'Sand' }, { step: 'Prime' }] } }
    ]);
    const { entryId } = r.results[0] as { entryId: string };
    const after = r.state;
    const steps = after.collections.posts.entries[entryId].values.steps as ListItem[];
    expect(steps.map((r) => r.step)).toEqual(['Sand', 'Prime']);
    // A row sent without an ID is a new row and gets its own.
    expect(steps.every((r) => /^i_[A-Za-z0-9]+$/.test(r.id))).toBe(true);
    expect(after.collections.posts.settings.fields.steps).toMatchObject({ itemLabel: 'Item', default: [] });
  });

  it('refuses a schema whose cells are not single values, or whose counts or title do not add up', () => {
    const s = studio();
    const make = (faqs: Record<string, unknown>) => refusal(s, setFields({ faqs }));
    const cells = (fields: unknown) => make({ type: 'list', label: 'Questions', fields });
    expect(cells({ inner: { type: 'list', label: 'Inner', fields: { a: { type: 'string' } } } })).toMatch(
      /cannot hold a list \(no lists inside a list\)/
    );
    expect(cells({ pics: { type: 'gallery', label: 'Pics' } })).toMatch(/cannot hold a gallery/);
    expect(cells({ when: { type: 'date', label: 'When' } })).toMatch(
      /needs a type of string, number, boolean, enum, image, link, richtext, audio/
    );
    expect(cells({ icon: { type: 'icon', label: 'Icon' } })).toMatch(/needs a type of/);
    expect(cells({})).toMatch(/1 to 20 fields/);
    expect(cells(Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`cell${i}`, { type: 'string' }])))).toMatch(/1 to 20 fields/);
    expect(cells({ id: { type: 'string' } })).toMatch(/reserved name/);
    expect(cells({ 'Bad name': { type: 'string' } })).toMatch(/camelCase/);
    expect(make({ type: 'list', label: 'Questions' })).toMatch(/a list needs "fields"/);
    expect(make({ ...FAQ, titleField: 'nope' })).toMatch(/titleField "nope" is not one of its fields/);
    expect(make({ ...FAQ, min: 3, max: 2 })).toMatch(/min is greater than max/);
    expect(make({ ...FAQ, max: 51 })).toMatch(/max must be a whole number from 0 to 50/);
    expect(make({ ...FAQ, min: 1.5 })).toMatch(/min must be a whole number/);
    expect(make({ ...FAQ, default: [{ question: 'Seeded?' }] })).toMatch(/its default is \[\]/);
  });

  it('keeps its rows through being written as documents and read back', () => {
    const s = studio();
    const docs = [...stateToDocs(s)].filter(([p]) => p.startsWith('siteorigin/collections/')).reverse();
    const back = collectionsFromDocs(docs.map(([p, text]) => [p, JSON.parse(text)]));
    expect(back.orphans).toEqual([]);
    expect(back.collections).toEqual(s.collections);
    // The rows read back are the ones an edit names by ID: a move keeps each row whole.
    const restored = structuredClone(s);
    restored.collections = back.collections;
    const moved = run(restored, {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { faqs: [rows(restored)[1], rows(restored)[0]] }
    });
    expect(rows(moved).map((r) => r.id)).toEqual(['i_time', 'i_cost']);
    expect(rows(moved)[1]).toEqual(rows(s)[0]);
  });
});

describe('an entry writing its rows', () => {
  it('stores each row with its ID and a value for every cell, a cell left out at its default', () => {
    const [cost, time] = rows(studio());
    expect(cost).toEqual({
      id: 'i_cost',
      question: 'What does it cost?',
      answer: [{ type: 'p', spans: [{ text: 'It depends on the size.' }] }],
      minutes: 0,
      level: 'basic',
      free: true,
      // A picture given by its ID takes the library's words for it, as a picture field's does.
      photo: { assetId: 'a_room', alt: 'A freshly painted room' },
      guide: { type: 'document', target: 'd_guide' },
      clip: { url: 'https://example.com/a.mp3' }
    });
    expect(time).toEqual({
      id: 'i_time',
      question: 'How long does it take?',
      answer: [],
      minutes: 0,
      level: 'basic',
      free: false,
      photo: { assetId: null, alt: '' },
      guide: { type: 'none', target: '' },
      clip: { url: '' }
    });
  });

  it('refuses row IDs that are malformed or used twice, and more rows than the field holds', () => {
    const s = studio();
    expect(setRows(s, [{ id: 'front door', question: 'Q' }])).toMatch(/Question 1: "front door" is not a row ID/);
    expect(setRows(s, [{ id: 7, question: 'Q' }])).toMatch(/7 is not a row ID/);
    expect(
      setRows(s, [
        { id: 'i_a', question: 'Q' },
        { id: 'i_a', question: 'R' }
      ])
    ).toMatch(/Question 2: the row "i_a" is in the list twice/);
    expect(
      setRows(
        s,
        Array.from({ length: 5 }, (_, i) => ({ question: `Q${i}` }))
      )
    ).toMatch(/at most 4 rows/);
    expect(setRows(s, 'What does it cost?')).toMatch(/expected a list of rows/);
    expect(setRows(s, ['What does it cost?'])).toMatch(/Question 1: expected a row/);
    const atLeast = run(s, setFields({ faqs: { ...FAQ, min: 2 } }));
    expect(setRows(atLeast, [{ question: 'Only one' }])).toMatch(/at least 2 rows/);
  });

  it('refuses a cell the list does not have, and a cell value of another kind, naming the row and cell', () => {
    const s = studio();
    expect(setRows(s, [{ question: 'Q', price: 10 }])).toMatch(/Question 1: a row has the fields question, answer, .*, not "price"/);
    expect(setRows(s, [{ question: 'Q', minutes: '5' }])).toMatch(/Question 1 → Minutes: expected a number/);
    expect(setRows(s, [{ question: 'Q', minutes: -1 }])).toMatch(/Minutes: must be at least 0/);
    expect(setRows(s, [{ question: 'Q', free: 'yes' }])).toMatch(/Free: expected true or false/);
    expect(setRows(s, [{ question: 'Q', level: 'expert' }])).toMatch(/Level: must be one of basic, advanced/);
    expect(setRows(s, [{ question: 5 }])).toMatch(/Question: expected text/);
    expect(setRows(s, [{ question: 'Q', minutes: null }])).toMatch(/Minutes: needs a value/);
    expect(setRows(s, [{ question: 'Q', photo: 'a_gone' }])).toMatch(/a_gone/);
    expect(setRows(s, [{ question: 'Q', photo: 'd_guide' }])).toMatch(/not an image/);
    expect(setRows(s, [{ question: 'Q', photo: { url: 'https://example.com/a.jpg' } }])).toMatch(/Photo: expected a picture/);
    expect(setRows(s, [{ question: 'Q', clip: 7 }])).toMatch(/Clip: expected a recording/);
    expect(setRows(s, [{ question: 'Q', photo: { assetId: 'a_room', decorative: 'false' } }])).toMatch(
      /Photo: whether a picture is decorative is true or false/
    );
    expect(setRows(s, [{ question: 'Q', guide: { href: '/' } }])).toMatch(/Guide: expected a link/);
    expect(setRows(s, [{ question: 'Q', guide: 'document:d_gone' }])).toMatch(/document "d_gone" is not in the library/);
    expect(setRows(s, [{ question: 'Q', answer: { text: 'Not blocks' } }])).toMatch(/Answer: expected rich text/);
    // A required cell left out, or emptied, is refused.
    expect(setRows(s, [{ answer: 'No question' }])).toMatch(/Question 1 → Question/);
    expect(setRows(s, [{ question: '   ' }])).toMatch(/Question 1 → Question/);
  });

  it('takes a recording by its address, as a converter may send one', () => {
    const s = run(studio(), {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_plaster',
      values: { faqs: [{ id: 'i_clip', question: 'Listen', clip: 'https://example.com/a.mp3' }] }
    });
    expect(rows(s, 'en_plaster')[0].clip).toEqual({ url: 'https://example.com/a.mp3' });
  });

  it('keeps a cell whose picture has since gone from the library while its row is otherwise edited', () => {
    const s = studio();
    const gone = structuredClone(s);
    delete gone.assets.assets.a_room;
    const edited = run(gone, {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { faqs: [{ ...rows(gone)[0], question: 'What will it cost?' }, rows(gone)[1]] }
    });
    expect(rows(edited)[0]).toMatchObject({ question: 'What will it cost?', photo: { assetId: 'a_room' } });
    // A new row cannot choose it.
    expect(setRows(gone, [...rows(gone), { question: 'New', photo: 'a_room' }])).toMatch(/a_room/);
  });

  it('goes back to no rows when the entry clears it', () => {
    const s = run(studio(), { type: 'entry.update', collectionId: 'services', entryId: 'en_paint', values: { faqs: null } });
    expect(Object.hasOwn(s.collections.services.entries.en_paint.values, 'faqs')).toBe(false);
  });
});

describe('a list field whose cells change', () => {
  it('adds an optional cell at its default in every row, and takes a removed cell from every row, keeping the rest', () => {
    const s = studio();
    const { free: _free, clip: _clip, ...kept } = FAQ.fields;
    const fields = { ...kept, note: { type: 'string', label: 'Note', multiline: true } };
    const after = run(s, setFields({ faqs: { ...FAQ, fields } }));
    expect(rows(after).map((r) => r.id)).toEqual(['i_cost', 'i_time']);
    for (const [i, row] of rows(after).entries()) {
      const was = rows(s)[i];
      expect(row).not.toHaveProperty('free');
      expect(row).not.toHaveProperty('clip');
      expect(row.note).toBe('');
      for (const k of Object.keys(kept)) expect(row[k], `${row.id}.${k}`).toEqual(was[k]);
    }
    expect(errors(after)).toEqual([]);
    // An entry without rows has nothing to settle.
    expect(Object.hasOwn(after.collections.services.entries.en_plaster.values, 'faqs')).toBe(false);
  });

  it('refuses adding a required cell while rows hold none, and takes one an entry without rows', () => {
    const s = studio();
    const owner = { ...FAQ, fields: { ...FAQ.fields, owner: { type: 'string', label: 'Owner', required: true } } };
    const before = structuredClone(s.collections);
    expect(refusal(s, setFields({ faqs: owner }))).toMatch(/“Painting” → Questions → Question 1 → Owner.*Change that entry's rows first/);
    // Refused whole: nothing of it is applied.
    expect(s.collections).toEqual(before);
    const emptied = run(s, { type: 'entry.update', collectionId: 'services', entryId: 'en_paint', values: { faqs: null } });
    expect(refusal(emptied, setFields({ faqs: owner }))).toBe('');
  });

  it('reads a cell that changes kind again, refusing the change while a row would lose its value', () => {
    const s = studio();
    expect(refusal(s, setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, photo: { type: 'link', label: 'Photo' } } } }))).toMatch(
      /Question 1 → Photo/
    );
    expect(refusal(s, setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, guide: { type: 'image', label: 'Guide' } } } }))).toMatch(
      /Question 1 → Guide/
    );
  });

  it('settles the rows of a synced collection without counting it as a change to what the source wrote', () => {
    const s = structuredClone(studio());
    s.collections.services.settings.sourceId = 'people';
    s.collections.services.entries.en_paint.source = {
      sourceId: 'people',
      externalId: '1',
      syncedAt: '2026-11-01T10:00:00.000Z',
      contentHash: 'abc'
    };
    const after = run(s, setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, note: { type: 'string', label: 'Note' } } } }));
    expect(rows(after).map((r) => r.note)).toEqual(['', '']);
    expect(rows(after).map((r) => r.question)).toEqual(rows(s).map((r) => r.question));
  });

  it('refuses a change that would read a kept cell differently, all of it, rather than settle some rows', () => {
    const multiline = run(
      studio(),
      setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, notes: { type: 'string', label: 'Notes', multiline: true } } } }),
      {
        type: 'entry.update',
        collectionId: 'services',
        entryId: 'en_paint',
        values: {
          faqs: [
            { id: 'i_cost', question: 'Cost?', notes: 'Line one\nLine two' },
            { id: 'i_time', question: 'Time?', notes: 'A\nB' }
          ]
        }
      }
    );
    const { clip: _clip, ...rest } = FAQ.fields;
    // Removing a cell, adding one and running the notes onto one line at once: the notes would change, so none of it happens.
    const combined = {
      ...FAQ,
      fields: { ...rest, caption: { type: 'string', label: 'Caption' }, notes: { type: 'string', label: 'Notes' } }
    };
    const snapshot = structuredClone(multiline.collections);
    expect(refusal(multiline, setFields({ faqs: combined }))).toMatch(
      /“Painting” → Questions → Question 1 has a value that the changed field would not keep as it is/
    );
    expect(multiline.collections).toEqual(snapshot);
    // Without the notes change, the rows keep their IDs, their order and their notes.
    const after = run(
      multiline,
      setFields({ faqs: { ...combined, fields: { ...combined.fields, notes: { type: 'string', label: 'Notes', multiline: true } } } })
    );
    expect(rows(after).map((r) => [r.id, r.notes, r.caption, Object.hasOwn(r, 'clip')])).toEqual([
      ['i_cost', 'Line one\nLine two', '', false],
      ['i_time', 'A\nB', '', false]
    ]);
  });

  it('refuses a choice removed while a row has it, a narrower number, and counts the rows no longer fit', () => {
    const s = run(studio(), {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { faqs: [...ROWS.slice(0, 1), { id: 'i_time', question: 'Time?', level: 'advanced', minutes: 30 }] }
    });
    expect(
      refusal(s, setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, level: { type: 'enum', label: 'Level', options: ['basic'] } } } }))
    ).toMatch(/Level: must be one of basic.*Change that entry's rows first/);
    expect(
      refusal(s, setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, minutes: { type: 'number', label: 'Minutes', max: 10 } } } }))
    ).toMatch(/Minutes: must be at most 10/);
    expect(refusal(s, setFields({ faqs: { ...FAQ, max: 1 } }))).toMatch(/at most 1 row\./);
    expect(refusal(s, setFields({ faqs: { ...FAQ, min: 3 } }))).toMatch(/at least 3 rows/);
    // A cell changing kind is read again, and refused while a row's value would not stay.
    expect(refusal(s, setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, minutes: { type: 'string', label: 'Minutes' } } } }))).toMatch(
      /Minutes: expected text/
    );
  });

  it('keeps rows stored with their keys in another order through a change elsewhere in the collection', () => {
    const s = studio();
    const hand = structuredClone(s);
    hand.collections.services.entries.en_paint.values.faqs = rows(s).map((r) => Object.fromEntries(Object.entries(r).reverse())) as never;
    const after = run(hand, setFields({ faqs: FAQ, rate: { type: 'number', label: 'Rate' } }));
    expect(rows(after)).toEqual(rows(s));
  });

  it('does not turn a filled list into another kind of field, or another kind into a list', () => {
    const s = run(studio(), setFields({ faqs: FAQ, tagline: { type: 'string', label: 'Tagline' } }), {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { tagline: 'Fresh walls' }
    });
    expect(refusal(s, setFields({ faqs: { type: 'string', label: 'Questions' }, tagline: { type: 'string', label: 'Tagline' } }))).toMatch(
      /would not keep as it is/
    );
    expect(refusal(s, setFields({ faqs: FAQ, tagline: { type: 'list', label: 'Tagline', fields: { text: { type: 'string' } } } }))).toMatch(
      /would not keep as it is/
    );
  });

  it('reports rows damaged on disk, each kind on its own, without hiding the rows that still read', () => {
    const base = studio();
    const damaged = (extra: unknown[]) => {
      const hand = structuredClone(base);
      hand.collections.services.entries.en_paint.values.faqs = [...rows(base), ...extra] as never;
      const read = {
        state: hand,
        collection: hand.collections.services,
        entry: hand.collections.services.entries.en_paint,
        neighbours: {}
      };
      return {
        codes: validateState(hand)
          .filter((d) => d.owner?.kind === 'entry' && d.owner.id === 'en_paint')
          .map((d) => d.code),
        rows: entryFieldValue(read, 'field.faqs', 'raw') as ListItem[]
      };
    };
    expect(damaged([])).toEqual({ codes: [], rows: rows(base) });
    const badId = damaged([{ id: 'bad id', question: 'Lost' }]);
    expect(badId.codes).toEqual(['FIELD_VALUE_INVALID']);
    expect(badId.rows.map((r) => r.id)).toEqual(['i_cost', 'i_time']);
    expect(damaged([{ id: 'i_cost', question: 'Again' }]).codes).toEqual(['FIELD_VALUE_INVALID']);
    const extraCell = damaged([{ id: 'i_extra', question: 'Extra', price: 3 }]);
    expect(extraCell.codes).toEqual(['FIELD_VALUE_INVALID']);
    expect(extraCell.rows[2]).not.toHaveProperty('price');
    const wrongKind = damaged([{ id: 'i_wrong', question: 'Wrong', minutes: 'ten' }]);
    expect(wrongKind.codes).toEqual(['FIELD_VALUE_INVALID']);
    expect(wrongKind.rows[2].minutes).toBe(0);
    expect(
      damaged([
        { id: 'i_3', question: 'Three' },
        { id: 'i_4', question: 'Four' },
        { id: 'i_5', question: 'Five' }
      ]).codes
    ).toEqual(['FIELD_VALUE_INVALID']);
  });

  it('reads a cell whose default is damaged on disk as empty, and reports the field', () => {
    const hand = structuredClone(studio());
    const f = hand.collections.services.settings.fields.faqs;
    if (f.type !== 'list') throw new Error('not a list');
    (f.fields.answer as { default: unknown }).default = 'broken';
    hand.collections.services.entries.en_paint.values.faqs = [{ id: 'i_bare', question: 'No answer' }] as never;
    const read = { state: hand, collection: hand.collections.services, entry: hand.collections.services.entries.en_paint, neighbours: {} };
    expect((entryFieldValue(read, 'field.faqs') as ListItem[])[0].answer).toEqual([]);
    expect(validateState(hand).some((d) => d.code === 'COLLECTION_INVALID' && /its custom fields are damaged/.test(d.message))).toBe(true);
    expect(validateState(studio()).some((d) => d.code === 'COLLECTION_INVALID')).toBe(false);
  });
});

describe('a layout reading a list field', () => {
  const SERVICES: OwnerRef = { kind: 'template', id: 'services' };
  const read = (s: ProjectState, entryId: string) => ({
    state: s,
    collection: s.collections.services,
    entry: s.collections.services.entries[entryId],
    neighbours: {}
  });

  it('reads it as a list property of the same rows and cells', () => {
    const s = studio();
    const s2 = run(s, setFields({ faqs: { ...FAQ, min: 1 } }));
    expect(entryFieldSchema(s2.collections.services, 'field.faqs')).toMatchObject({ min: 1, max: 4 });
    const prop = entryFieldSchema(s.collections.services, 'field.faqs');
    expect(prop).toMatchObject({ type: 'list', label: 'Questions', itemLabel: 'Question', titleField: 'question', max: 4, default: [] });
    expect(prop?.type === 'list' && prop.fields).toEqual(
      s.collections.services.settings.fields.faqs.type === 'list' && s.collections.services.settings.fields.faqs.fields
    );
    expect(entryFieldSchemas(s.collections.services)['field.faqs']).toEqual(prop);
  });

  it('reads the rows an entry holds, numbers and choices as stored, pictures as a picture field shows them', () => {
    const s = run(
      studio(),
      setFields({
        faqs: {
          ...FAQ,
          fields: {
            ...FAQ.fields,
            level: {
              type: 'enum',
              label: 'Level',
              options: [
                { value: 'basic', label: 'Basic' },
                { value: 'advanced', label: 'Advanced' }
              ]
            }
          }
        }
      }),
      {
        type: 'entry.update',
        collectionId: 'services',
        entryId: 'en_paint',
        values: {
          faqs: [
            ROWS[0],
            { id: 'i_time', question: 'How long?', minutes: 45, level: 'advanced', photo: { assetId: 'a_room', alt: 'Our own words' } }
          ]
        }
      }
    );
    const raw = entryFieldValue(read(s, 'en_paint'), 'field.faqs', 'raw') as ListItem[];
    expect(raw).toEqual(rows(s));
    const shown = entryFieldValue(read(s, 'en_paint'), 'field.faqs') as ListItem[];
    // Numbers and choices stay the values stored, so the rows are a list property's items.
    expect(shown.map((r) => [r.id, r.minutes, r.level])).toEqual([
      ['i_cost', 0, 'basic'],
      ['i_time', 45, 'advanced']
    ]);
    // A picture without its own words shows the library's; one with them keeps them.
    expect(shown[0].photo).toEqual({ assetId: 'a_room', alt: 'A freshly painted room' });
    expect(shown[1].photo).toEqual({ assetId: 'a_room', alt: 'Our own words' });
    // A picture gone from the library shows nothing; its row stays.
    const gone = structuredClone(s);
    delete gone.assets.assets.a_room;
    expect((entryFieldValue(read(gone, 'en_paint'), 'field.faqs') as ListItem[])[0].photo).toEqual({ assetId: null, alt: '' });
    expect(entryFieldValue(read(s, 'en_plaster'), 'field.faqs')).toEqual([]);
  });

  it('counts a list as there while it has a row, and refuses comparing it with one value', () => {
    const s = studio();
    const present = (entryId: string) =>
      entryFieldPresent(
        { collection: s.collections.services, entry: s.collections.services.entries[entryId] },
        'field.faqs',
        entryFieldValue(read(s, entryId), 'field.faqs', 'raw')
      );
    expect(present('en_paint')).toBe(true);
    expect(present('en_plaster')).toBe(false);
    expect(entryComparisonProblem(s.collections.services, 'field.faqs')).toMatch(
      /"Questions" is a list of rows, so it equals no single value: test whether it has any instead/
    );
    const node = Object.values(s.collections.services.settings.template.nodes).find((n) => n.kind === 'element') as ElementNode;
    expect(
      refusal(s, { type: 'node.setBinding', owner: SERVICES, nodeId: node.id, field: 'when', binding: { $entry: 'field.faqs' }, eq: 'x' })
    ).toMatch(/is a list of rows, so it equals no single value/);
    expect(
      refusal(s, { type: 'node.setBinding', owner: SERVICES, nodeId: node.id, field: 'unless', binding: { $entry: 'field.faqs' }, ne: 'x' })
    ).toMatch(/is a list of rows/);
    expect(
      refusal(s, { type: 'node.setBinding', owner: SERVICES, nodeId: node.id, field: 'when', binding: { $entry: 'field.faqs' } })
    ).toBe('');
  });

  it('shows what a condition on it guards only on entries with rows', async () => {
    let s = studio();
    const nodes = s.collections.services.settings.template.nodes;
    const title =
      Object.values(nodes).find(
        (n) => n.kind === 'text' && (n as { text?: unknown }).text && JSON.stringify((n as { text?: unknown }).text).includes('$entry')
      ) ?? Object.values(nodes).find((n) => n.kind === 'text');
    expect(title).toBeDefined();
    s = run(
      s,
      { type: 'node.setBinding', owner: SERVICES, nodeId: title!.id, field: 'text', binding: null },
      { type: 'node.setContent', owner: SERVICES, nodeId: title!.id, field: 'text', value: 'Questions answered here' },
      { type: 'node.setBinding', owner: SERVICES, nodeId: title!.id, field: 'when', binding: { $entry: 'field.faqs' } }
    );
    expect(errors(s)).toEqual([]);
    const files = generateProject(publishedState(s));
    expect(await serverHtml(files, 'entry-list-', 'src/routes/services/painting/+page.svelte')).toContain('Questions answered here');
    expect(await serverHtml(files, 'entry-list-', 'src/routes/services/plastering/+page.svelte')).not.toContain('Questions answered here');
  });

  it("is bound to a placed section's list in the entry layout (#2936), each item field from the cell of its name", () => {
    let s = run(
      studio(),
      setFields({
        faqs: FAQ,
        slides: {
          type: 'list',
          label: 'Slides',
          fields: { image: { type: 'image', label: 'Image' }, caption: { type: 'string', label: 'Caption' } }
        }
      })
    );
    const r = applyOperations(s, [{ type: 'node.insert', owner: SERVICES, parentId: null, componentId: 'media.carousel' }]);
    s = r.state;
    const carousel = r.results[0].nodeId as string;
    s = run(s, {
      type: 'node.setBinding',
      owner: SERVICES,
      nodeId: carousel,
      field: 'prop',
      prop: 'slides',
      binding: { $entry: 'field.slides' }
    });
    expect((s.collections.services.settings.template.nodes[carousel] as InstanceNode).props.slides).toEqual({
      $entry: 'field.slides',
      fields: { image: 'image', caption: 'caption' }
    });
    expect(errors(s)).toEqual([]);
  });

  it('is not shown by a section repeated in a collection loop, and one written by hand is reported', () => {
    const s = studio();
    const home = { kind: 'page' as const, id: s.site.homePageId };
    const box = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, primitive: 'container' }]);
    const r = applyOperations(box.state, [
      {
        type: 'node.insert',
        owner: home,
        parentId: box.results[0].nodeId as string,
        primitive: 'repeat',
        query: { collectionId: 'services' }
      }
    ]);
    const f = applyOperations(r.state, [
      { type: 'node.insert', owner: home, parentId: r.results[0].nodeId as string, componentId: 'faq.list' }
    ]);
    const faq = f.results[0].nodeId as string;
    expect(
      refusal(f.state, {
        type: 'node.setBinding',
        owner: home,
        nodeId: faq,
        field: 'prop',
        prop: 'items',
        binding: { $item: 'field.faqs' }
      })
    ).toMatch(/“Questions” is a list of rows, which a section shows only in the collection's entry layout/);
    const hand = structuredClone(f.state);
    (hand.pages[s.site.homePageId].nodes[faq] as InstanceNode).props.items = { $item: 'field.faqs' };
    expect(
      validateState(hand).some((d) => d.nodeId === faq && d.message.includes("which a section shows only in the collection's entry layout"))
    ).toBe(true);
  });
});

describe('the rest of the site and a list field, until each can use one', () => {
  it('filters and sorts no query by it', () => {
    const s = studio();
    const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
    expect(queryProblem(s, home, { collectionId: 'services', where: [{ field: 'field.faqs', op: 'exists' }] })).toMatch(
      /a list of rows, which a query does not filter by/
    );
    expect(queryProblem(s, home, { collectionId: 'services', sort: [{ field: 'field.faqs', dir: 'asc' }] })).toMatch(
      /a list of rows, which a query does not sort by/
    );
  });

  it("keeps an entry's rows through a sync whose records cannot say them", () => {
    let s = run(
      createStarterState('business', 'Harbour Studio', false),
      {
        type: 'collection.create',
        collectionId: 'services',
        kind: 'structured',
        route: '/services/',
        fields: { faqs: { type: 'list', label: 'Questions', fields: { question: { type: 'string', label: 'Question' } } } }
      } as unknown as EditOperation,
      {
        type: 'source.upsert',
        sourceId: 'people',
        name: 'People API',
        adapter: 'fixture',
        collectionId: 'services',
        config: {}
      } as unknown as EditOperation
    );
    const kept = [{ id: 'i_one', question: 'Who?' }];
    const sync = (title: string) => {
      const plan = planSourceSync(
        s,
        s.sources!.people,
        [{ externalId: '1', title, publishedAt: '2026-01-01' }],
        '2026-11-20T10:00:00.000Z'
      );
      return applyOperations(s, syncOperations(plan, s, new Map()), {
        sourceSync: { sourceId: 'people', collectionId: plan.collectionId, provenance: plan.provenance }
      }).state;
    };
    s = sync('Painting');
    const id = Object.keys(s.collections.services.entries).find((e) => s.collections.services.entries[e].source)!;
    // Rows a converter brought in, say, or written before: the next sync of a changed record leaves them.
    s = structuredClone(s);
    s.collections.services.entries[id].values.faqs = structuredClone(kept) as never;
    const after = sync('Painting and decorating');
    expect(after.collections.services.entries[id].title).toBe('Painting and decorating');
    expect(after.collections.services.entries[id].values.faqs).toEqual(kept);
  });
});

describe('the assistant and a list field', () => {
  /** A host that applies as the project does, holding every batch to its grant. */
  function host(start: ProjectState) {
    let state = start;
    let revision = 1;
    const h: ToolHost = {
      state: () => state,
      revision: () => revision,
      diagnostics: () => [],
      apply: async (ops, _rev, _label, _id, opts) => {
        try {
          const refused = opts?.collectionWrite ? collectionGrantRefusal(ops, opts.collectionWrite, state.collections) : null;
          if (refused) return { ok: false, revision, error: { code: 'SCOPE_MISMATCH', message: refused, recoverable: true } };
          const r = applyOperations(state, ops);
          state = r.state;
          revision++;
          return { ok: true, revision, results: r.results };
        } catch (e) {
          return { ok: false, revision, error: { code: 'VALIDATION_FAILED', message: (e as Error).message, recoverable: true } };
        }
      },
      compileAll: async () => [],
      inspectLayout: async () => ({}),
      ask: async () => '',
      entryLimit: () => null
    };
    return { h, now: () => state };
  }
  const tool = (h: ToolHost, name: string, args: unknown) => executeTool(name, JSON.stringify(args), h, `call_${name}`);
  type Cell = { field: string; value: unknown; clipped?: true; editorOnly?: true };
  type Shown = { id: string; cells: Cell[] };
  const cell = (r: Shown, field: string) => r.cells.find((c) => c.field === field)?.value;
  const upsert = (h: ToolHost, entryId: string, value: unknown) =>
    tool(h, 'upsert_collection_entry', { collectionId: 'services', entryId, values: [{ field: 'faqs', value }] });
  const read = async (h: ToolHost, args: Record<string, unknown> = {}) =>
    (await tool(h, 'read_collection_entry', { collectionId: 'services', entryId: 'en_paint', ...args })).content as unknown as Record<
      string,
      unknown
    >;
  const text = (r: unknown) => JSON.stringify(r).replace(/\\"/g, '"');

  describe('define_collection', () => {
    it('creates a list field with typed single-value cells, in the order sent', async () => {
      const { h, now } = host(createStarterState('business', 'Harbour Studio', false));
      const made = await tool(h, 'define_collection', {
        action: 'create',
        collectionId: 'products',
        kind: 'structured',
        fields: [
          {
            name: 'specs',
            type: 'list',
            label: 'Specifications',
            itemLabel: 'Specification',
            titleField: 'name',
            min: 0,
            max: 12,
            cells: [
              { name: 'name', type: 'string', label: 'Name', required: true },
              { name: 'value', type: 'string' },
              { name: 'unit', type: 'enum', options: ['mm', 'kg'] },
              { name: 'datasheet', type: 'link' }
            ]
          }
        ]
      });
      expect(made.ok, text(made)).toBe(true);
      const f = now().collections.products.settings.fields.specs;
      expect(f).toMatchObject({
        type: 'list',
        label: 'Specifications',
        itemLabel: 'Specification',
        titleField: 'name',
        max: 12,
        default: []
      });
      expect(f.type === 'list' && Object.keys(f.fields)).toEqual(['name', 'value', 'unit', 'datasheet']);
      expect(f.type === 'list' && f.fields.name).toMatchObject({ type: 'string', label: 'Name', required: true });
      expect(f.type === 'list' && f.fields.unit).toMatchObject({ type: 'enum', options: [{ value: 'mm' }, { value: 'kg' }] });
      expect(errors(now())).toEqual([]);
    });

    it('says what is wrong with a list field before anything is applied', async () => {
      const { h, now } = host(studio());
      const before = now();
      const define = (field: Record<string, unknown>) =>
        tool(h, 'define_collection', { action: 'update', collectionId: 'services', fields: [{ name: 'steps', type: 'list', ...field }] });
      for (const [field, message] of [
        [{}, /a list field needs its cells/],
        [{ cells: [{ name: 'a', type: 'enum' }] }, /an enum cell needs its options/],
        [{ cells: [{ name: 'a', type: 'string', options: ['x'] }] }, /only an enum cell has options/],
        [
          {
            cells: [
              { name: 'a', type: 'string' },
              { name: 'a', type: 'number' }
            ]
          },
          /“a” is listed twice/
        ]
      ] as const) {
        const r = await define(field);
        expect(r.ok, text(field)).toBe(false);
        expect(text(r), text(field)).toMatch(message);
      }
      // A cell is a single value: no list, gallery or reference inside a row.
      expect(
        DEFINE_COLLECTION_ARGS.safeParse({
          action: 'update',
          collectionId: 'services',
          fields: [{ name: 'steps', type: 'list', cells: [{ name: 'a', type: 'list' }] }]
        }).success
      ).toBe(false);
      // The engine's own checks come back as they are: a title that is not a cell, a row count past the field's.
      expect(text(await define({ titleField: 'nope', cells: [{ name: 'a', type: 'string' }] }))).toMatch(
        /titleField "nope" is not one of its fields/
      );
      const other = await tool(h, 'define_collection', {
        action: 'update',
        collectionId: 'services',
        fields: [{ name: 'note', type: 'string', cells: [{ name: 'a', type: 'string' }] }]
      });
      expect(text(other)).toMatch(/only a list field has itemLabel, titleField, min, max and cells/);
      expect(now()).toBe(before);
    });

    it('adds cells and relabels a list it has, keeping every row and its ID, and never retypes or removes a cell', async () => {
      const { h, now } = host(studio());
      const ids = rows(now()).map((r) => r.id);
      const r = await tool(h, 'define_collection', {
        action: 'update',
        collectionId: 'services',
        fields: [
          {
            name: 'faqs',
            type: 'list',
            label: 'Common questions',
            itemLabel: 'FAQ',
            max: 6,
            cells: [
              { name: 'question', type: 'string', label: 'The question' },
              { name: 'level', type: 'enum', options: ['expert'] },
              { name: 'source', type: 'string', label: 'Source' }
            ]
          }
        ]
      });
      expect(r.ok, text(r)).toBe(true);
      const f = now().collections.services.settings.fields.faqs;
      expect(f).toMatchObject({ label: 'Common questions', itemLabel: 'FAQ', max: 6, titleField: 'question' });
      expect(f.type === 'list' && Object.keys(f.fields)).toEqual([
        'question',
        'answer',
        'minutes',
        'level',
        'free',
        'photo',
        'guide',
        'clip',
        'source'
      ]);
      expect(f.type === 'list' && f.fields.question.label).toBe('The question');
      expect(f.type === 'list' && f.fields.level).toMatchObject({
        options: [{ value: 'basic' }, { value: 'advanced' }, { value: 'expert' }]
      });
      expect(rows(now()).map((x) => x.id)).toEqual(ids);
      expect(rows(now())[0]).toMatchObject({ question: 'What does it cost?', source: '' });
      const retype = await tool(h, 'define_collection', {
        action: 'update',
        collectionId: 'services',
        fields: [{ name: 'faqs', type: 'list', cells: [{ name: 'minutes', type: 'string' }] }]
      });
      expect(text(retype)).toMatch(/“minutes” is a number cell, and its type stays/);
      const required = await tool(h, 'define_collection', {
        action: 'update',
        collectionId: 'services',
        fields: [{ name: 'faqs', type: 'list', cells: [{ name: 'question', type: 'string', required: false }] }]
      });
      expect(text(required)).toMatch(/is required, and that stays/);
      const tooFew = await tool(h, 'define_collection', {
        action: 'update',
        collectionId: 'services',
        fields: [{ name: 'faqs', type: 'list', max: 1 }]
      });
      expect(tooFew.ok).toBe(false);
      expect(text(tooFew)).toMatch(/at most 1 row/);
    });

    it('holds a list to what a call may change of it: no cell goes, none changes kind, nothing else of the field moves', () => {
      const s = studio();
      const was = s.collections.services.settings.fields.faqs as unknown as Record<string, unknown> & {
        fields: Record<string, Record<string, unknown>>;
      };
      const grant = { kind: 'schema', action: 'update', collectionId: 'services' } as const;
      const refused = (faqs: unknown) => collectionGrantRefusal([setFields({ faqs })], grant, s.collections);
      const next = (change: (f: typeof was) => void) => {
        const f = structuredClone(was);
        change(f);
        return f;
      };
      expect(refused(next((f) => (f.fields.extra = { type: 'string', label: 'Extra', default: '' })))).toBeNull();
      expect(refused(next((f) => Object.assign(f, { label: 'Other', itemLabel: 'FAQ', max: 6, titleField: 'answer' })))).toBeNull();
      expect(refused(next((f) => delete f.fields.clip))).toMatch(/never removes a cell of a list: “faqs” would lose “clip”/);
      expect(refused(next((f) => (f.fields.minutes = { ...f.fields.minutes, type: 'string' })))).toMatch(/never changes a cell’s type/);
      expect(refused(next((f) => (f.fields.minutes = { ...f.fields.minutes, min: 5 })))).toMatch(
        /changes no more of “minutes” in “faqs” than its label and its choices/
      );
      expect(refused(next((f) => (f.description = 'x')))).toMatch(/changes no more of the list “faqs” than/);
      const [first, ...others] = Object.entries(was.fields);
      const added = { type: 'string', label: 'Extra', default: '' };
      // New cells go after those it has: not between them, and not with the ones it has in another order.
      expect(refused(next((f) => (f.fields = Object.fromEntries([first, ['extra', added], ...others]))))).toMatch(
        /only after those it has, which keep their order/
      );
      expect(refused(next((f) => (f.fields = Object.fromEntries([others[0], first, ...others.slice(1)]))))).toMatch(
        /only after those it has, which keep their order/
      );
      expect(refused(next((f) => (f.fields = Object.fromEntries([...Object.entries(was.fields), ['extra', added]]))))).toBeNull();
    });

    it('shows a list as its cells in read_project, with nothing marked for the editor only', () => {
      const f = collectionsSummary(studio())[0].fields!.find((x) => x.name === 'faqs')!;
      expect(f).toMatchObject({ type: 'list', itemLabel: 'Question', titleField: 'question', max: 4 });
      expect(f).not.toHaveProperty('editorOnly');
      expect(
        (f as unknown as { cells: Array<{ name: string; type: string; options?: string[] }> }).cells.map((c) => [c.name, c.type])
      ).toEqual([
        ['question', 'string'],
        ['answer', 'richtext'],
        ['minutes', 'number'],
        ['level', 'enum'],
        ['free', 'boolean'],
        ['photo', 'image'],
        ['guide', 'link'],
        ['clip', 'audio']
      ]);
      expect(
        (f as unknown as { cells: Array<{ name: string; options?: string[] }> }).cells.find((c) => c.name === 'level')!.options
      ).toEqual(['basic', 'advanced']);
    });

    it('offers a list field to define, and still no list inside a row', () => {
      const tools = toolsForRun({
        state: studio(),
        selection: null,
        capabilities: { toolCalling: 'native', contextWindowTokens: 100000 },
        codeEnabled: false,
        definitionOps: true
      }).tools;
      const define = JSON.stringify(tools.find((t) => t.name === 'define_collection')!.parameters);
      expect(define).toContain('"list"');
      expect(
        DEFINE_COLLECTION_ARGS.safeParse({
          action: 'create',
          collectionId: 'faqs',
          fields: [{ name: 'steps', type: 'list', cells: [{ name: 'step', type: 'string' }] }]
        }).success
      ).toBe(true);
    });
  });

  describe('read_collection_entry', () => {
    it("shows an entry's rows with their IDs and cells, and how many it has", async () => {
      const { h } = host(studio());
      const values = (await read(h)).values as Array<{ field: string; value: Shown[]; total?: number; clipped?: true }>;
      const faqs = values.find((v) => v.field === 'faqs')!;
      expect(faqs).toMatchObject({ total: 2 });
      expect(faqs.clipped).toBeUndefined();
      expect(faqs.value.map((r) => r.id)).toEqual(['i_cost', 'i_time']);
      const first = faqs.value[0];
      expect(cell(first, 'question')).toBe('What does it cost?');
      expect(cell(first, 'answer')).toBe('It depends on the size.');
      expect(cell(first, 'photo')).toBe('a_room');
      expect(cell(first, 'guide')).toBe('document:d_guide');
      expect(cell(first, 'free')).toBe(true);
      expect(cell(first, 'level')).toBe('basic');
      // A row that left cells out reads them at their defaults.
      expect(cell(faqs.value[1], 'minutes')).toBe(0);
      // An entry with no rows says so.
      const none = (((await read(h, { entryId: 'en_plaster' })).values ?? []) as Array<{ field: string }>).find((v) => v.field === 'faqs');
      expect(none).toBeUndefined();
    });

    it('reads a long list a part at a time, with its total and where to go on, as a gallery does', async () => {
      const long = Array.from({ length: 20 }, (_, i) => ({ id: `i_r${i}`, question: `Question ${i} ${'q'.repeat(400)}` }));
      const { h } = host(
        run(
          studio(),
          { type: 'entry.update', collectionId: 'services', entryId: 'en_paint', values: { faqs: long.slice(0, 4) } } as EditOperation,
          setFields({ faqs: { ...FAQ, max: 20 } })
        )
      );
      const { h: h2 } = host(
        run(studio(), setFields({ faqs: { ...FAQ, max: 20 } }), {
          type: 'entry.update',
          collectionId: 'services',
          entryId: 'en_paint',
          values: { faqs: long }
        } as EditOperation)
      );
      void h;
      const entry = (await read(h2)).values as Array<{ field: string; value: Shown[]; total: number; clipped?: true }>;
      const summary = entry.find((v) => v.field === 'faqs')!;
      expect(summary.total).toBe(20);
      expect(summary.clipped).toBe(true);
      expect(summary.value.length).toBeLessThan(20);
      expect(JSON.stringify(summary.value).length).toBeLessThanOrEqual(2000);
      const seen: string[] = [];
      let offset: number | null = 0;
      let parts = 0;
      while (offset !== null) {
        const part = (await read(h2, { field: 'faqs', offset })) as {
          total: number;
          offset: number;
          next: number | null;
          value: Shown[];
          type: string;
        };
        expect(part).toMatchObject({ type: 'list', total: 20, offset });
        expect(JSON.stringify(part.value).length).toBeLessThanOrEqual(8000);
        seen.push(...part.value.map((r) => r.id));
        offset = part.next;
        parts++;
      }
      expect(parts).toBeGreaterThan(1);
      expect(seen).toEqual(long.map((r) => r.id));
      // limit holds a part to that many rows, and a page past the end is empty.
      const two = (await read(h2, { field: 'faqs', offset: 3, limit: 2 })) as { next: number | null; value: Shown[] };
      expect(two.value.map((r) => r.id)).toEqual(['i_r3', 'i_r4']);
      expect(two.next).toBe(5);
      expect(await read(h2, { field: 'faqs', offset: 99 })).toMatchObject({ total: 20, offset: 20, next: null, value: [] });
    });

    it('gives a link to a section of an entry as a write takes it, and sent back it is the same link', async () => {
      const guide = { type: 'entry', target: 'en_plaster', query: '?from=list', anchor: 'top' };
      const s = structuredClone(
        run(studio(), {
          type: 'entry.update',
          collectionId: 'services',
          entryId: 'en_paint',
          values: { faqs: [{ id: 'i_cost', question: 'Q', answer: 'A' }] }
        } as EditOperation)
      );
      (s.collections.services.entries.en_paint.values.faqs as ListItem[])[0].guide = guide as never;
      const { h, now } = host(s);
      const part = (await read(h, { field: 'faqs' })) as { value: Shown[] };
      const value = part.value[0].cells.find((c) => c.field === 'guide')!.value;
      expect(value).toBe('entry:en_plaster?from=list#top');
      const w = await upsert(h, 'en_plaster', [
        {
          cells: [
            { field: 'question', value: 'Q' },
            { field: 'guide', value }
          ]
        }
      ]);
      expect(w.ok, text(w)).toBe(true);
      expect(rows(now(), 'en_plaster')[0].guide).toEqual(guide);
    });

    it('cuts a long text cell short and says so, and marks a link only the editor can write', async () => {
      const long = 'x'.repeat(3000);
      let s = run(studio(), {
        type: 'entry.update',
        collectionId: 'services',
        entryId: 'en_paint',
        values: { faqs: [{ id: 'i_cost', question: 'Q', answer: long }] }
      } as EditOperation);
      s = structuredClone(s);
      // A checkout link's price and kind are nothing its address alone says, so no write makes one.
      (s.collections.services.entries.en_paint.values.faqs as ListItem[])[0].guide = {
        type: 'payment',
        target: 'https://buy.stripe.com/abc123',
        price: 'USD 50'
      } as never;
      const { h } = host(s);
      const part = (await read(h, { field: 'faqs' })) as { value: Shown[] };
      const q = part.value[0].cells.find((c) => c.field === 'answer')!;
      expect(q.clipped).toBe(true);
      expect((q.value as string).length).toBeLessThan(1100);
      expect(part.value[0].cells.find((c) => c.field === 'guide')).toMatchObject({ value: null, editorOnly: true });
    });
  });

  describe('upsert_collection_entry', () => {
    it('writes rows in order with an ID for each new one, and keeps those it is sent by ID', async () => {
      const { h, now } = host(studio());
      const w = await upsert(h, 'en_plaster', [
        {
          cells: [
            { field: 'question', value: 'Do you plaster ceilings?' },
            { field: 'minutes', value: 90 },
            { field: 'level', value: 'advanced' },
            { field: 'free', value: true },
            { field: 'photo', value: 'a_room' },
            { field: 'guide', value: 'document:d_guide' },
            { field: 'answer', value: 'Yes, **all** of them.' }
          ]
        },
        { id: 'i_second', cells: [{ field: 'question', value: 'Second?' }] }
      ]);
      expect(w.ok, text(w)).toBe(true);
      const stored = rows(now(), 'en_plaster');
      expect(stored.map((r) => r.question)).toEqual(['Do you plaster ceilings?', 'Second?']);
      expect(stored[0].id).toMatch(/^i_[A-Za-z0-9]+$/);
      expect(stored[1].id).toBe('i_second');
      expect(stored[0]).toMatchObject({
        minutes: 90,
        level: 'advanced',
        free: true,
        photo: { assetId: 'a_room' },
        guide: { type: 'document', target: 'd_guide' }
      });
      expect(stored[1]).toMatchObject({ minutes: 0, level: 'basic', free: false });
      expect(errors(now())).toEqual([]);
    });

    it('edits one cell of a row without touching the others, and reorders by ID alone', async () => {
      const { h, now } = host(studio());
      const before = structuredClone(rows(now()));
      const edit = await upsert(h, 'en_paint', [
        { id: 'i_cost', cells: [{ field: 'question', value: 'What is the price?' }] },
        { id: 'i_time' }
      ]);
      expect(edit.ok, text(edit)).toBe(true);
      expect(rows(now())[0]).toEqual({ ...before[0], question: 'What is the price?' });
      expect(rows(now())[1]).toEqual(before[1]);
      // A picture sent as it was read keeps its description; a null cell stays as it is.
      const kept = structuredClone(now());
      const again = await upsert(h, 'en_paint', [
        { id: 'i_time' },
        {
          id: 'i_cost',
          cells: [
            { field: 'photo', value: 'a_room' },
            { field: 'answer', value: null }
          ]
        }
      ]);
      expect(again.ok, text(again)).toBe(true);
      expect(rows(now()).map((r) => r.id)).toEqual(['i_time', 'i_cost']);
      expect(rows(now())[1]).toEqual(rows(kept)[0]);
    });

    it('can write and read back the description of a picture in a new list row', async () => {
      const { h, now } = host(studio());
      const photo = { assetId: 'a_room', alt: 'Blue ceiling after the plaster dried' };
      const result = await upsert(h, 'en_paint', [
        {
          cells: [
            { field: 'question', value: 'What finish?' },
            { field: 'photo', value: photo }
          ]
        }
      ]);
      expect(result.ok, text(result)).toBe(true);
      expect(rows(now())[0].photo).toEqual(photo);
      const part = (await read(h, { field: 'faqs' })) as { value: Shown[] };
      expect(cell(part.value[0], 'photo')).toEqual(photo);
    });

    it('keeps a picture’s own description while it is the same picture', async () => {
      const s = run(studio(), {
        type: 'entry.update',
        collectionId: 'services',
        entryId: 'en_paint',
        values: { faqs: [{ id: 'i_cost', question: 'Q', photo: { assetId: 'a_room', alt: 'A fresh blue room' } }] }
      } as EditOperation);
      const { h, now } = host(s);
      expect(
        (
          await upsert(h, 'en_paint', [
            {
              id: 'i_cost',
              cells: [
                { field: 'photo', value: 'a_room' },
                { field: 'question', value: 'Q2' }
              ]
            }
          ])
        ).ok
      ).toBe(true);
      expect(rows(now())[0].photo).toMatchObject({ assetId: 'a_room', alt: 'A fresh blue room' });
    });

    it('clears the rows with [], goes back to none with null, and drops a row by leaving it out', async () => {
      const { h, now } = host(studio());
      expect((await upsert(h, 'en_paint', [{ id: 'i_time' }])).ok).toBe(true);
      expect(rows(now()).map((r) => r.id)).toEqual(['i_time']);
      expect((await upsert(h, 'en_paint', [])).ok).toBe(true);
      expect(rows(now())).toEqual([]);
      expect((await upsert(h, 'en_paint', [{ cells: [{ field: 'question', value: 'Q' }] }])).ok).toBe(true);
      expect((await upsert(h, 'en_paint', null)).ok).toBe(true);
      expect(rows(now()) ?? []).toEqual([]);
    });

    it('refuses what is wrong with a row, names it, and changes nothing', async () => {
      const { h, now } = host(studio());
      const before = now();
      const Q = { field: 'question', value: 'Q' };
      const bad: Array<[unknown, RegExp]> = [
        [
          [{ cells: [{ field: 'nope', value: 'x' }] }],
          /rows have the cells question, answer, minutes, level, free, photo, guide, clip, not "nope"/
        ],
        [[{ cells: [Q, { field: 'minutes', value: 'lots' }] }], /faqs\.minutes.*is a number field: send a number/],
        [[{ cells: [Q, { field: 'level', value: 'expert' }] }], /must be one of basic, advanced/],
        [[{ cells: [Q, { field: 'photo', value: 'a_missing' }] }], /a_missing/],
        [
          [
            {
              cells: [
                { field: 'question', value: 'a' },
                { field: 'question', value: 'b' }
              ]
            }
          ],
          /“question” is sent twice in one row/
        ],
        [[{ id: 'i_x' }, { id: 'i_x' }], /the row "i_x" is sent twice/],
        [[{ id: 'bad id!' }], /is not a row ID/],
        [[{ cells: [Q, { field: 'free', value: 'yes' }] }], /faqs\.free.*is a boolean field: send true or false/],
        [[{ cells: [Q, { field: 'guide', value: { link: ' ' } }] }], /send an address/],
        [Array.from({ length: 5 }, () => ({})), /at most 4 rows/],
        ['Q', /is a list field: send every row in order/],
        [[{ cells: [{ field: 'question', value: '' }] }], /Question 1 → Question is required/]
      ];
      for (const [value, message] of bad) {
        const r = await upsert(h, 'en_paint', value);
        expect(r.ok, text(value)).toBe(false);
        expect(text(r), text(value)).toMatch(message);
      }
      expect(now()).toBe(before);
    });

    it('keeps a long cell when it is sent back as it was read, and replaces it when it is sent whole', async () => {
      const long = 'x'.repeat(3000);
      const { h, now } = host(
        run(studio(), {
          type: 'entry.update',
          collectionId: 'services',
          entryId: 'en_paint',
          values: { faqs: [{ id: 'i_cost', question: 'Q', answer: long }] }
        } as EditOperation)
      );
      const cells = ((await read(h, { field: 'faqs' })) as unknown as { value: Shown[] }).value[0].cells;
      const preview = cells.find((c) => c.field === 'answer')!;
      expect(preview.clipped).toBe(true);
      const echoed = await upsert(h, 'en_paint', [
        {
          id: 'i_cost',
          cells: [
            { field: 'question', value: 'Q2' },
            { field: 'answer', value: preview.value }
          ]
        }
      ]);
      expect(echoed.ok, text(echoed)).toBe(true);
      expect(JSON.stringify(rows(now())[0].answer)).toContain(long);
      expect(rows(now())[0].question).toBe('Q2');
      expect((await upsert(h, 'en_paint', [{ id: 'i_cost', cells: [{ field: 'answer', value: 'Short now.' }] }])).ok).toBe(true);
      expect(JSON.stringify(rows(now())[0].answer)).not.toContain('xxx');
    });

    it('never takes a photo for a row, nor a row for a photo', async () => {
      const { h, now } = host(studio());
      const before = now();
      const photo = await upsert(h, 'en_paint', [{ assetId: 'a_room' }]);
      expect(photo.ok).toBe(false);
      expect(text(photo)).toMatch(/is a list field: send every row in order/);
      expect(now()).toBe(before);
    });

    it('refuses to go back to no rows while the list needs some', async () => {
      const { h, now } = host(run(studio(), setFields({ faqs: { ...FAQ, min: 1 } })));
      const r = await upsert(h, 'en_paint', null);
      expect(r.ok).toBe(false);
      expect(text(r)).toMatch(/needs at least 1 row/);
      const few = await upsert(h, 'en_paint', []);
      expect(few.ok).toBe(false);
      expect(text(few)).toMatch(/at least 1 row/);
      expect(rows(now()).length).toBe(2);
    });

    it('writes the rows of two entries in one turn, and one undo group holds both', async () => {
      const { h, now } = host(studio());
      const a = await upsert(h, 'en_plaster', [{ cells: [{ field: 'question', value: 'One' }] }]);
      const b = await upsert(h, 'en_paint', [{ id: 'i_time', cells: [{ field: 'question', value: 'Two' }] }, { id: 'i_cost' }]);
      expect(a.ok && b.ok).toBe(true);
      expect(rows(now(), 'en_plaster').map((r) => r.question)).toEqual(['One']);
      expect(rows(now()).map((r) => [r.id, r.question])).toEqual([
        ['i_time', 'Two'],
        ['i_cost', 'What does it cost?']
      ]);
      // Each call is one entry.update op, which a turn's history group takes as one step.
      expect((a as unknown as { ops: Array<{ type: string }> }).ops.map((o) => o.type)).toEqual(['entry.update']);
    });
  });
});
