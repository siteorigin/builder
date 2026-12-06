/**
 * An entry's list field in the Content writer (#2940): rows added, removed, moved and filled in cell by cell, each as the
 * list's whole new value; quick changes composing on one another; the words inside rows found by Content's search; and a
 * live session's copy editor never changing a list's rows.
 */
import { describe, expect, it } from 'vitest';
import type { AssetRecord, ListItem, ProjectState } from '@shared/types';
import { MAX_LIST_FIELD_ROWS } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { copyEditorBatchProblem } from '@engine/copy-editor';
import { copyEditableField } from '@shared/live/copy-editor';
import { listFieldRows } from '@shared/list-field';
import { changeList, editList, rowComplete } from '../../src/renderer/src/lib/list-value';
import { nextBase } from '../../src/renderer/src/lib/gallery-value';
import { postRows } from '../../src/renderer/src/lib/posts';
import { copyBatchProblem } from '../../src/renderer/src/lib/copy-only';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

const doc = (id: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}-1a2b3c4d.pdf`,
  mime: 'application/pdf',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'document',
  createdAt: '2026-01-01T00:00:00.000Z'
});

const FAQ = {
  type: 'list',
  label: 'Questions',
  itemLabel: 'Question',
  titleField: 'question',
  max: 4,
  min: 1,
  fields: {
    question: { type: 'string', label: 'Question' },
    answer: { type: 'richtext', label: 'Answer' },
    minutes: { type: 'number', label: 'Minutes', default: 5 },
    level: { type: 'enum', label: 'Level', options: ['basic', 'advanced'] },
    free: { type: 'boolean', label: 'Free' },
    guide: { type: 'link', label: 'Guide' }
  }
};
type Schema = Parameters<typeof editList>[2];
function studio() {
  return run(
    createStarterState('business', 'Harbour Studio', false),
    { type: 'asset.add', asset: doc('d_guide') },
    {
      type: 'collection.create',
      collectionId: 'services',
      kind: 'structured',
      singularName: 'Service',
      route: '/services/',
      fields: { faqs: FAQ, note: { type: 'string', label: 'Note' } }
    } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'services',
      entryId: 'en_paint',
      title: 'Painting',
      draft: false,
      values: {
        faqs: [
          {
            id: 'i_cost',
            question: 'What does it cost?',
            answer: 'Priced by the room.',
            level: 'basic'
          },
          {
            id: 'i_time',
            question: 'How long does it take?',
            guide: 'https://example.com/timing'
          }
        ]
      }
    } as unknown as EditOperation
  );
}

/** The field as the project holds it: each cell with its default settled. */
const schema = studio().collections.services.settings.fields!.faqs as unknown as Schema;
const stored = (s: ProjectState) => s.collections.services.entries.en_paint.values.faqs as ListItem[];
const rows = () => listFieldRows(schema, stored(studio()));
let n = 0;
const makeId = () => `i_new${n++}`;

describe("the Content writer's list edits", () => {
  it("adds a row at the end or a place, with each cell's default and a new ID", () => {
    const r = editList(rows(), { kind: 'insert' }, schema, makeId)!;
    expect(r.rows).toHaveLength(3);
    expect(r.added).toBe(r.rows[2].id);
    expect(r.rows[2]).toMatchObject({
      question: '',
      minutes: 5,
      free: false,
      guide: { type: 'none', target: '' }
    });
    // A row added with a cell of its own, never one the list lacks or of another kind; an ID already used is not reused.
    const given = editList(
      rows(),
      { kind: 'insert', item: { question: 'Why?', other: 1, minutes: 'ten' } },
      schema,
      (
        (ids) => () =>
          ids.shift() ?? 'i_fresh'
      )(['i_cost', 'i_cost', 'i_fresh'])
    )!;
    expect(given.rows[2]).toMatchObject({ question: 'Why?', minutes: 5 });
    expect(given.rows[2]).not.toHaveProperty('other');
    expect(given.rows[2].id).not.toBe('i_cost');
    // The list holds no more than its most.
    const four = [...rows(), ...Array.from({ length: 2 }, (_, i) => ({ ...rows()[0], id: `i_x${i}` }))];
    expect(editList(four, { kind: 'insert' }, schema, makeId)).toBeNull();
    expect(
      editList(
        Array.from({ length: MAX_LIST_FIELD_ROWS }, (_, i) => ({
          ...rows()[0],
          id: `i_y${i}`
        })),
        { kind: 'insert' },
        { ...schema, max: undefined },
        makeId
      )
    ).toBeNull();
  });

  it("removes, moves and edits the row it names, keeping each row's ID and words, and refuses what changes nothing", () => {
    expect(editList(rows(), { kind: 'move', itemId: 'i_time', index: 0 }, schema)?.rows.map((r) => r.id)).toEqual(['i_time', 'i_cost']);
    expect(editList(rows(), { kind: 'move', itemId: 'i_cost', index: 0 }, schema)).toBeNull();
    expect(editList(rows(), { kind: 'move', itemId: 'i_cost', index: 5 }, schema)).toBeNull();
    expect(editList(rows(), { kind: 'remove', itemId: 'i_cost' }, schema)?.rows.map((r) => r.id)).toEqual(['i_time']);
    expect(editList(rows(), { kind: 'remove', itemId: 'i_gone' }, schema)).toBeNull();
    // The most it can lose: a list that needs a row keeps its last.
    expect(editList([rows()[0]], { kind: 'remove', itemId: 'i_cost' }, schema)).toBeNull();
    expect(editList(rows(), { kind: 'field', itemId: 'i_time', field: 'minutes', value: 12 }, schema)?.rows[1]).toMatchObject({
      id: 'i_time',
      minutes: 12,
      question: 'How long does it take?'
    });
    expect(editList(rows(), { kind: 'field', itemId: 'i_time', field: 'minutes', value: 5 }, schema)).toBeNull();
    expect(editList(rows(), { kind: 'field', itemId: 'i_gone', field: 'minutes', value: 1 }, schema)).toBeNull();
    // A cell the list does not have, or a value of another kind, changes nothing.
    expect(editList(rows(), { kind: 'field', itemId: 'i_time', field: 'nope', value: 1 }, schema)).toBeNull();
    expect(editList(rows(), { kind: 'field', itemId: 'i_time', field: 'minutes', value: 'ten' }, schema)).toBeNull();
  });

  it('edits a link and a choice, which the engine then stores', () => {
    const link = { type: 'document', target: 'd_guide' };
    const next = editList(rows(), { kind: 'field', itemId: 'i_cost', field: 'guide', value: link }, schema)!.rows;
    const level = editList(next, { kind: 'field', itemId: 'i_cost', field: 'level', value: 'advanced' }, schema)!.rows;
    const saved = run(studio(), {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { faqs: level }
    } as unknown as EditOperation);
    expect(stored(saved)[0]).toMatchObject({
      id: 'i_cost',
      guide: link,
      level: 'advanced'
    });
  });

  it("builds each quick change on the one still to land, and on the project's list once another change is there", () => {
    const base = rows();
    const first = nextBase(null, base);
    const a = editList(first.base, { kind: 'remove', itemId: 'i_cost' }, { ...schema, min: 0 })!.rows;
    let sending = first.send(a);
    // Before the first lands, a second change (an edit of the row left) builds on it, and a third (an added row) on that.
    let step = nextBase(sending, base);
    const b = editList(step.base, { kind: 'field', itemId: 'i_time', field: 'minutes', value: 9 }, schema)!.rows;
    sending = step.send(b);
    step = nextBase(sending, a);
    expect(step.base).toEqual(b);
    const c = editList(step.base, { kind: 'insert' }, schema, makeId)!.rows;
    expect(c.map((r) => r.id)).toEqual(['i_time', expect.stringMatching(/^i_new/)]);
    expect(c[0]).toMatchObject({ minutes: 9 });
    sending = step.send(c);
    // A change made elsewhere meanwhile is the one to build on.
    const elsewhere = [{ ...base[1], question: 'Theirs' }];
    expect(nextBase(sending, elsewhere).base).toEqual(elsewhere);
  });
});

describe('a row that cannot be saved yet', () => {
  const required = {
    ...schema,
    min: 0,
    fields: {
      ...schema.fields,
      question: { ...schema.fields.question, required: true }
    }
  } as Schema;
  const base = () => listFieldRows(required, stored(studio()));

  it('waits after the others until its required cells are filled, then is saved with the list in one step', () => {
    const added = changeList(base(), [], { kind: 'insert' }, required, makeId)!;
    expect(added).toMatchObject({ save: null, kind: 'insert' });
    expect(added.staged).toHaveLength(1);
    expect(rowComplete(added.staged[0], required)).toBe(false);
    const id = added.staged[0].id;
    // It can be filled in a cell at a time, moved among those waiting, and still saves nothing.
    expect(changeList(base(), added.staged, { kind: 'field', itemId: id, field: 'minutes', value: 7 }, required)).toMatchObject({
      save: null,
      kind: 'field'
    });
    const filled = changeList(base(), added.staged, { kind: 'field', itemId: id, field: 'question', value: 'Do you travel?' }, required)!;
    expect(filled.staged).toEqual([]);
    expect(filled.save!.map((r) => r.id)).toEqual(['i_cost', 'i_time', id]);
    expect(filled.save![2]).toMatchObject({
      question: 'Do you travel?',
      minutes: 5
    });
    expect(filled.kind).toBe('insert');
    // The engine takes the whole list.
    const saved = run(studio(), {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { faqs: filled.save }
    } as unknown as EditOperation);
    expect(stored(saved)).toHaveLength(3);
  });

  it('is removed without saving, and an edit of a row already saved is never held back by one waiting', () => {
    const added = changeList(base(), [], { kind: 'insert' }, required, makeId)!;
    expect(changeList(base(), added.staged, { kind: 'remove', itemId: added.staged[0].id }, required)).toEqual({
      staged: [],
      save: null,
      kind: 'remove'
    });
    const edited = changeList(base(), added.staged, { kind: 'field', itemId: 'i_time', field: 'minutes', value: 3 }, required)!;
    expect(edited.save![1]).toMatchObject({ id: 'i_time', minutes: 3 });
    expect(edited.staged).toEqual(added.staged);
  });

  it('saves the row left once the one waiting with it is removed, and keeps a half-filled cell it was given', () => {
    const first = changeList(base(), [], { kind: 'insert' }, required, makeId)!;
    const both = changeList(base(), first.staged, { kind: 'insert' }, required, makeId)!;
    const [one, two] = both.staged;
    const half = changeList(base(), both.staged, { kind: 'field', itemId: one.id, field: 'minutes', value: 9 }, required)!;
    expect(half.save).toBeNull();
    expect(half.staged[0]).toMatchObject({ id: one.id, minutes: 9 });
    const filled = changeList(base(), half.staged, { kind: 'field', itemId: one.id, field: 'question', value: 'Ready' }, required)!;
    // The one filled in is saved with the others waiting (two is blank, so none is saved yet).
    expect(filled.save).toBeNull();
    // Removing the blank one lets the complete one go.
    const gone = changeList(base(), filled.staged, { kind: 'remove', itemId: two.id }, required)!;
    expect(gone.staged).toEqual([]);
    expect(gone.save!.map((r) => r.id)).toEqual(['i_cost', 'i_time', one.id]);
    expect(gone.save![2]).toMatchObject({ question: 'Ready', minutes: 9 });
  });

  it('holds the first row of a list that needs more than one until it has them, and saves them together', () => {
    const two = { ...schema, min: 2 } as Schema;
    const first = changeList([], [], { kind: 'insert' }, two, makeId)!;
    expect(first.save).toBeNull();
    const second = changeList([], first.staged, { kind: 'insert' }, two, makeId)!;
    expect(second.save).toHaveLength(2);
    expect(second.staged).toEqual([]);
  });
});

describe("Content search in a list's rows", () => {
  const search = (s: ProjectState, q: string) =>
    postRows(s.collections.services, q, 'newest', {}, s.collections).map((r) => ({
      id: r.id,
      field: r.matched,
      label: r.matchedLabel,
      text: r.matchedText
    }));

  it("finds the words of a row's text, rich text, choice, number and link, by the field's name, and not a switch", () => {
    const s = studio();
    expect(search(s, 'cost')).toEqual([
      expect.objectContaining({
        id: 'en_paint',
        field: 'values',
        label: 'Questions'
      })
    ]);
    expect(search(s, 'priced by')).toEqual([
      expect.objectContaining({
        id: 'en_paint',
        field: 'values',
        label: 'Questions'
      })
    ]);
    expect(search(s, 'example.com/timing')).toHaveLength(1);
    expect(search(s, 'basic')).toHaveLength(1);
    expect(search(s, 'false')).toHaveLength(0);
    // A number, a choice by its words, a link's email, and a picture's description are found too.
    const more = run(s, {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { faqs: [...stored(s), { id: 'i_more', question: 'Contact', minutes: 4567, guide: 'mailto:hello@example.com' }] }
    } as unknown as EditOperation);
    expect(search(more, '4567')).toHaveLength(1);
    expect(search(more, 'hello@example.com')).toHaveLength(1);
    expect(search(s, 'zzzz')).toHaveLength(0);
    // What an edit just added is found at once.
    const added = run(s, {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: {
        faqs: [...stored(s), { id: 'i_warranty', question: 'Is there a warranty?' }]
      }
    } as unknown as EditOperation);
    expect(search(added, 'warranty')).toHaveLength(1);
  });
});

describe("a live session's copy editor and a list's rows", () => {
  it('writes no list, so it cannot add, remove, reorder or change a row', () => {
    const s = studio();
    expect(copyEditableField(s.collections.services.settings.fields!.faqs)).toBe(false);
    expect(copyEditableField(s.collections.services.settings.fields!.note)).toBe(true);
    const grant = { props: {}, paused: false };
    const added = [...stored(s), { id: 'i_new', question: 'More?' }];
    for (const faqs of [
      added,
      stored(s).slice(1),
      [...stored(s)].reverse(),
      stored(s).map((r, i) => (i ? r : { ...r, question: 'Cost?' }))
    ]) {
      expect(
        copyBatchProblem(s, grant, [
          {
            type: 'entry.update',
            collectionId: 'services',
            entryId: 'en_paint',
            values: { faqs }
          } as unknown as EditOperation
        ])
      ).toMatchObject({
        message: expect.stringMatching(/Only the host can change “Questions”/)
      });
    }
    expect(
      copyBatchProblem(s, grant, [
        {
          type: 'entry.update',
          collectionId: 'services',
          entryId: 'en_paint',
          values: { note: 'Hi' }
        } as unknown as EditOperation
      ])
    ).toBeNull();
  });
});
