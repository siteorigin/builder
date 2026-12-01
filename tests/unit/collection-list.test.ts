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
import { applyOperations } from '@engine/apply';
import { validateState } from '@engine/validate';
import { generateProject, publishedState } from '@generator/index';
import { entryComparisonProblem, entryFieldPresent, entryFieldSchema, entryFieldSchemas, entryFieldValue } from '@shared/entry-fields';
import { toolsForRun } from '@agent/tools';
import { DEFINE_COLLECTION_ARGS } from '@agent/collection-tools';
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
  ...(kind === 'image' ? { width: 1200, height: 800 } : {}),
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
  { id: 'i_cost', question: 'What does it cost?', answer: 'It depends on the size.', minutes: 0, level: 'basic', free: true, photo: 'a_room', guide: 'document:d_guide', clip: { url: 'https://example.com/a.mp3' } },
  { id: 'i_time', question: 'How long does it take?' }
];

/** A structured collection of services with a list of questions, one service answering two and one answering none. */
function studio() {
  return run(
    createStarterState('business', 'Harbour Studio', false),
    { type: 'asset.add', asset: asset('a_room', 'image') },
    { type: 'asset.add', asset: asset('d_guide', 'document') },
    { type: 'collection.create', collectionId: 'services', kind: 'structured', singularName: 'Service', route: '/services/', fields: { faqs: FAQ } } as unknown as EditOperation,
    { type: 'entry.create', collectionId: 'services', entryId: 'en_paint', title: 'Painting', draft: false, values: { faqs: ROWS } },
    { type: 'entry.create', collectionId: 'services', entryId: 'en_plaster', title: 'Plastering', draft: false }
  );
}

const rows = (s: ProjectState, entryId = 'en_paint') => s.collections.services.entries[entryId].values.faqs as ListItem[];
const setRows = (s: ProjectState, value: unknown, entryId = 'en_paint') => refusal(s, { type: 'entry.update', collectionId: 'services', entryId, values: { faqs: value } });
const setFields = (fields: Record<string, unknown>): EditOperation => ({ type: 'collection.update', collectionId: 'services', fields }) as unknown as EditOperation;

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
    const made = run(s, setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, photo: { type: 'image', label: 'Photo', required: true } } } }));
    expect(made.collections.services.settings.fields.faqs).toMatchObject({ fields: { photo: { required: true, default: { assetId: null, alt: '' } } } });
    expect(Object.hasOwn(s.collections.services.entries.en_plaster.values, 'faqs')).toBe(false);
    expect(errors(s)).toEqual([]);
  });

  it('works in an editorial collection too', () => {
    const s = run(
      createStarterState('business', 'Harbour Studio', false),
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'collection.update', collectionId: 'posts', fields: { steps: { type: 'list', label: 'Steps', fields: { step: { type: 'string', label: 'Step' } } } } } as unknown as EditOperation
    );
    const r = applyOperations(s, [{ type: 'entry.create', collectionId: 'posts', title: 'How to paint', values: { steps: [{ step: 'Sand' }, { step: 'Prime' }] } }]);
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
    expect(cells({ inner: { type: 'list', label: 'Inner', fields: { a: { type: 'string' } } } })).toMatch(/cannot hold a list \(no lists inside a list\)/);
    expect(cells({ pics: { type: 'gallery', label: 'Pics' } })).toMatch(/cannot hold a gallery/);
    expect(cells({ when: { type: 'date', label: 'When' } })).toMatch(/needs a type of string, number, boolean, enum, image, link, richtext, audio/);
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
    const moved = run(restored, { type: 'entry.update', collectionId: 'services', entryId: 'en_paint', values: { faqs: [rows(restored)[1], rows(restored)[0]] } });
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
      photo: { assetId: 'a_room', alt: '' },
      guide: { type: 'document', target: 'd_guide' },
      clip: { url: 'https://example.com/a.mp3' }
    });
    expect(time).toEqual({ id: 'i_time', question: 'How long does it take?', answer: [], minutes: 0, level: 'basic', free: false, photo: { assetId: null, alt: '' }, guide: { type: 'none', target: '' }, clip: { url: '' } });
  });

  it('refuses row IDs that are malformed or used twice, and more rows than the field holds', () => {
    const s = studio();
    expect(setRows(s, [{ id: 'front door', question: 'Q' }])).toMatch(/Question 1: "front door" is not a row ID/);
    expect(setRows(s, [{ id: 7, question: 'Q' }])).toMatch(/7 is not a row ID/);
    expect(setRows(s, [{ id: 'i_a', question: 'Q' }, { id: 'i_a', question: 'R' }])).toMatch(/Question 2: the row "i_a" is in the list twice/);
    expect(setRows(s, Array.from({ length: 5 }, (_, i) => ({ question: `Q${i}` })))).toMatch(/at most 4 rows/);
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
    expect(setRows(s, [{ question: 'Q', guide: 'document:d_gone' }])).toMatch(/document "d_gone" is not in the library/);
    expect(setRows(s, [{ question: 'Q', answer: { text: 'Not blocks' } }])).toMatch(/Answer: expected rich text/);
    // A required cell left out, or emptied, is refused.
    expect(setRows(s, [{ answer: 'No question' }])).toMatch(/Question 1 → Question/);
    expect(setRows(s, [{ question: '   ' }])).toMatch(/Question 1 → Question/);
  });

  it('keeps a cell whose picture has since gone from the library while its row is otherwise edited', () => {
    const s = studio();
    const gone = structuredClone(s);
    delete gone.assets.assets.a_room;
    const edited = run(gone, { type: 'entry.update', collectionId: 'services', entryId: 'en_paint', values: { faqs: [{ ...rows(gone)[0], question: 'What will it cost?' }, rows(gone)[1]] } });
    expect(rows(edited)[0]).toMatchObject({ question: 'What will it cost?', photo: { assetId: 'a_room', alt: '' } });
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

  it('adds a required cell empty in the rows that have one, which each row then fills in', () => {
    const s = run(studio(), setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, owner: { type: 'string', label: 'Owner', required: true } } } }));
    expect(rows(s).map((r) => r.owner)).toEqual(['', '']);
    // Editing another cell of the row keeps it empty; a new row must give it.
    expect(setRows(s, [{ ...rows(s)[0], question: 'Still?' }, rows(s)[1]])).toBe('');
    expect(setRows(s, [...rows(s), { question: 'New' }])).toMatch(/Question 3 → Owner/);
  });

  it('refuses a change that would read a kept cell differently, all of it, rather than settle some rows', () => {
    const multiline = run(
      studio(),
      setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, notes: { type: 'string', label: 'Notes', multiline: true } } } }),
      { type: 'entry.update', collectionId: 'services', entryId: 'en_paint', values: { faqs: [{ id: 'i_cost', question: 'Cost?', notes: 'Line one\nLine two' }, { id: 'i_time', question: 'Time?', notes: 'A\nB' }] } }
    );
    const { clip: _clip, ...rest } = FAQ.fields;
    // Removing a cell, adding one and running the notes onto one line at once: the notes would change, so none of it happens.
    const combined = { ...FAQ, fields: { ...rest, caption: { type: 'string', label: 'Caption' }, notes: { type: 'string', label: 'Notes' } } };
    expect(refusal(multiline, setFields({ faqs: combined }))).toMatch(/“Painting” → Questions → Question 1 has a value that the changed field would not keep as it is/);
    // Without the notes change, the rows keep their IDs, their order and their notes.
    const after = run(multiline, setFields({ faqs: { ...combined, fields: { ...combined.fields, notes: { type: 'string', label: 'Notes', multiline: true } } } }));
    expect(rows(after).map((r) => [r.id, r.notes, r.caption, Object.hasOwn(r, 'clip')])).toEqual([
      ['i_cost', 'Line one\nLine two', '', false],
      ['i_time', 'A\nB', '', false]
    ]);
  });

  it('refuses a choice removed while a row has it, a narrower number, and counts the rows no longer fit', () => {
    const s = run(studio(), { type: 'entry.update', collectionId: 'services', entryId: 'en_paint', values: { faqs: [...ROWS.slice(0, 1), { id: 'i_time', question: 'Time?', level: 'advanced', minutes: 30 }] } });
    expect(refusal(s, setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, level: { type: 'enum', label: 'Level', options: ['basic'] } } } }))).toMatch(/Level: must be one of basic.*Change that entry's rows first/);
    expect(refusal(s, setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, minutes: { type: 'number', label: 'Minutes', max: 10 } } } }))).toMatch(/Minutes: must be at most 10/);
    expect(refusal(s, setFields({ faqs: { ...FAQ, max: 1 } }))).toMatch(/at most 1 row\./);
    expect(refusal(s, setFields({ faqs: { ...FAQ, min: 3 } }))).toMatch(/at least 3 rows/);
    // A cell changing kind is read again, and refused while a row's value would not stay.
    expect(refusal(s, setFields({ faqs: { ...FAQ, fields: { ...FAQ.fields, minutes: { type: 'string', label: 'Minutes' } } } }))).toMatch(/Minutes: expected text/);
  });

  it('keeps rows stored with their keys in another order through a change elsewhere in the collection', () => {
    const s = studio();
    const hand = structuredClone(s);
    hand.collections.services.entries.en_paint.values.faqs = rows(s).map((r) => Object.fromEntries(Object.entries(r).reverse())) as never;
    const after = run(hand, setFields({ faqs: FAQ, rate: { type: 'number', label: 'Rate' } }));
    expect(rows(after)).toEqual(rows(s));
  });

  it('does not turn a filled list into another kind of field, or another kind into a list', () => {
    const s = run(studio(), setFields({ faqs: FAQ, tagline: { type: 'string', label: 'Tagline' } }), { type: 'entry.update', collectionId: 'services', entryId: 'en_paint', values: { tagline: 'Fresh walls' } });
    expect(refusal(s, setFields({ faqs: { type: 'string', label: 'Questions' }, tagline: { type: 'string', label: 'Tagline' } }))).toMatch(/would not keep as it is/);
    expect(refusal(s, setFields({ faqs: FAQ, tagline: { type: 'list', label: 'Tagline', fields: { text: { type: 'string' } } } }))).toMatch(/would not keep as it is/);
  });

  it('reports rows damaged on disk without hiding the rows that still read', () => {
    const hand = structuredClone(studio());
    hand.collections.services.entries.en_paint.values.faqs = [...rows(hand), { id: 'bad id', question: 'Lost' }, { id: 'i_extra', question: 'Extra', price: 3 }] as never;
    const found = validateState(hand).filter((d) => d.owner?.kind === 'entry' && d.owner.id === 'en_paint');
    expect(found.map((d) => d.code)).toEqual(['FIELD_VALUE_INVALID']);
    const read = { state: hand, collection: hand.collections.services, entry: hand.collections.services.entries.en_paint, neighbours: {} };
    expect((entryFieldValue(read, 'field.faqs', 'raw') as ListItem[]).map((r) => r.id)).toEqual(['i_cost', 'i_time', 'i_extra']);
    expect((entryFieldValue(read, 'field.faqs', 'raw') as ListItem[])[2]).not.toHaveProperty('price');
  });
});

describe('a layout reading a list field', () => {
  const SERVICES: OwnerRef = { kind: 'template', id: 'services' };
  const read = (s: ProjectState, entryId: string) => ({ state: s, collection: s.collections.services, entry: s.collections.services.entries[entryId], neighbours: {} });

  it('reads it as a list property of the same rows and cells', () => {
    const s = studio();
    const prop = entryFieldSchema(s.collections.services, 'field.faqs');
    expect(prop).toMatchObject({ type: 'list', label: 'Questions', itemLabel: 'Question', titleField: 'question', max: 4, default: [] });
    expect(prop?.type === 'list' && Object.keys(prop.fields)).toEqual(Object.keys(FAQ.fields));
    expect(entryFieldSchemas(s.collections.services)['field.faqs']).toEqual(prop);
  });

  it('reads the rows an entry holds, numbers and choices as stored, pictures as a picture field shows them', () => {
    const s = studio();
    const raw = entryFieldValue(read(s, 'en_paint'), 'field.faqs', 'raw') as ListItem[];
    expect(raw).toEqual(rows(s));
    const shown = entryFieldValue(read(s, 'en_paint'), 'field.faqs') as ListItem[];
    expect(shown.map((r) => [r.id, r.minutes, r.level])).toEqual([
      ['i_cost', 0, 'basic'],
      ['i_time', 0, 'basic']
    ]);
    expect(shown[0].photo).toEqual({ assetId: 'a_room', alt: '' });
    // A picture gone from the library shows nothing; its row stays.
    const gone = structuredClone(s);
    delete gone.assets.assets.a_room;
    expect((entryFieldValue(read(gone, 'en_paint'), 'field.faqs') as ListItem[])[0].photo).toEqual({ assetId: null, alt: '' });
    expect(entryFieldValue(read(s, 'en_plaster'), 'field.faqs')).toEqual([]);
  });

  it('counts a list as there while it has a row, and refuses comparing it with one value', () => {
    const s = studio();
    const present = (entryId: string) => entryFieldPresent({ collection: s.collections.services, entry: s.collections.services.entries[entryId] }, 'field.faqs', entryFieldValue(read(s, entryId), 'field.faqs', 'raw'));
    expect(present('en_paint')).toBe(true);
    expect(present('en_plaster')).toBe(false);
    expect(entryComparisonProblem(s.collections.services, 'field.faqs')).toMatch(/"Questions" is a list of rows, so it equals no single value: test whether it has any instead/);
    const node = Object.values(s.collections.services.settings.template.nodes).find((n) => n.kind === 'element') as ElementNode;
    expect(refusal(s, { type: 'node.setBinding', owner: SERVICES, nodeId: node.id, field: 'when', binding: { $entry: 'field.faqs' }, eq: 'x' })).toMatch(/is a list of rows, so it equals no single value/);
    expect(refusal(s, { type: 'node.setBinding', owner: SERVICES, nodeId: node.id, field: 'unless', binding: { $entry: 'field.faqs' }, ne: 'x' })).toMatch(/is a list of rows/);
    expect(refusal(s, { type: 'node.setBinding', owner: SERVICES, nodeId: node.id, field: 'when', binding: { $entry: 'field.faqs' } })).toBe('');
  });

  it('shows what a condition on it guards only on entries with rows', async () => {
    let s = studio();
    const nodes = s.collections.services.settings.template.nodes;
    const title = Object.values(nodes).find((n) => n.kind === 'text' && (n as { text?: unknown }).text && JSON.stringify((n as { text?: unknown }).text).includes('$entry')) ?? Object.values(nodes).find((n) => n.kind === 'text');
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

  it('is not bound to a placed section to show until one can (#2936), even one whose cells fit a list of photos', () => {
    let s = run(studio(), setFields({ faqs: FAQ, slides: { type: 'list', label: 'Slides', fields: { image: { type: 'image', label: 'Image' }, caption: { type: 'string', label: 'Caption' } } } }));
    const r = applyOperations(s, [{ type: 'node.insert', owner: SERVICES, parentId: null, componentId: 'media.carousel' }]);
    s = r.state;
    const carousel = r.results[0].nodeId as string;
    expect(refusal(s, { type: 'node.setBinding', owner: SERVICES, nodeId: carousel, field: 'prop', prop: 'slides', binding: { $entry: 'field.slides' } })).toMatch(/“Slides” is a list of rows, which no placed section shows yet/);
    // Written by hand, the binding is reported.
    const hand = structuredClone(s);
    (hand.collections.services.settings.template.nodes[carousel] as InstanceNode).props.slides = { $entry: 'field.slides' };
    expect(validateState(hand).some((d) => d.message.includes('is a list of rows, which no placed section shows yet'))).toBe(true);
  });
});

describe('the assistant and a list field', () => {
  it('is not offered a list field to define until its tools can write one (#2941)', () => {
    const s = studio();
    const tools = toolsForRun({ state: s, selection: null, capabilities: { toolCalling: 'native', contextWindowTokens: 100000 }, codeEnabled: false, definitionOps: true }).tools;
    const define = JSON.stringify(tools.find((t) => t.name === 'define_collection')!.parameters);
    const kinds = /"type":\{"type":"string","enum":(\[[^\]]*\])/.exec(define)?.[1];
    expect(kinds && JSON.parse(kinds)).toEqual(['string', 'number', 'boolean', 'enum', 'image', 'link', 'richtext', 'date', 'reference', 'gallery', 'audio']);
    expect(DEFINE_COLLECTION_ARGS.safeParse({ action: 'create', collectionId: 'faqs', fields: [{ name: 'steps', type: 'list' }] }).success).toBe(false);
    expect(DEFINE_COLLECTION_ARGS.safeParse({ action: 'create', collectionId: 'faqs', fields: [{ name: 'photos', type: 'gallery' }] }).success).toBe(true);
  });
});
