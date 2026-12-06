/**
 * A source's records read into a collection's list field (#2942): the list at a path in each record (a REST array,
 * WordPress's `acf.<repeater>`) becomes the entry's rows, each cell read at its own path in an item and made a value of
 * its kind, each row given an ID that stays the same through the source's edits and moves. Pictures in the rows are
 * brought into the library like any other a record shows, and a sync of the same records changes nothing.
 */
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectState, SourceListMapping, SourceMapping } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { cleanMapping, mappingProblem, sourceDocProblem } from '@shared/sources';
import { mapRecord, MappingError, mappingFieldsProblem, shapeConverted } from '../../src/main/sources/mapping';
import { recordImages, recordProblem, type FieldKinds, type ListKind, type NormalizedRecord } from '../../src/main/sources/protocol';
import { planIsEmpty, planSourceSync, syncOperations } from '../../src/main/sources/reconcile';
import { recordHash } from '../../src/main/sources/hash';
import { fieldKinds } from '../../src/main/sources/sync';
import { runSync } from '../../src/main/sources/run';
import { ADAPTERS } from '../../src/main/sources/adapters';
import { WRITE_SOURCE_ARGS } from '../../src/agent/source-tools';
import { sourceDraft, sourceForm, sourceOfCollection } from '../../src/renderer/src/lib/sources';

const AT = '2026-11-20T10:00:00.000Z';
const LATER = '2026-11-21T10:00:00.000Z';

/** A project with a team collection whose entries list their members, and a source for it. */
function project(mapping?: SourceMapping): ProjectState {
  let s = createStarterState('business', 'Lists', false);
  s = applyOperations(s, [
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      pages: { detail: true, archive: false },
      route: '/team/',
      fields: {
        lead: { type: 'string', label: 'Lead', default: '' },
        members: {
          type: 'list',
          label: 'Members',
          itemLabel: 'Member',
          fields: {
            name: { type: 'string', label: 'Name', default: '' },
            years: { type: 'number', label: 'Years', default: 0 },
            active: { type: 'boolean', label: 'Active', default: false },
            photo: { type: 'image', label: 'Photo', default: { assetId: null, alt: '' } },
            website: { type: 'link', label: 'Website', default: { type: 'none', target: '' } }
          }
        },
        notes: { type: 'list', label: 'Notes', itemLabel: 'Note', fields: { text: { type: 'string', label: 'Text', default: '' } } }
      }
    },
    {
      type: 'source.upsert',
      sourceId: 'people',
      name: 'People API',
      adapter: 'fixture',
      collectionId: 'team',
      config: {},
      ...(mapping ? { mapping } : {})
    }
  ] as EditOperation[]).state;
  for (const id of ['img_ada', 'img_grace'])
    s.assets.assets[id] = {
      id,
      name: id,
      file: `static/assets/${id}-1a2b3c4d.png`,
      mime: 'image/png',
      bytes: 10,
      width: 8,
      height: 8,
      hash: id,
      kind: 'image',
      createdAt: AT
    };
  return s;
}

const MEMBERS: SourceListMapping = {
  path: 'acf.team_members',
  rowId: 'member_key',
  fields: { name: 'full_name', years: 'years', active: 'active', photo: 'headshot', website: 'website' }
};
const MAPPING: SourceMapping = { externalId: 'id', title: 'title.rendered', values: { lead: 'acf.lead', members: MEMBERS } };

const ada = {
  member_key: 'k-ada',
  full_name: 'Ada Lovelace',
  years: '12',
  active: true,
  headshot: { url: 'https://cdn.example/ada.png', alt: 'Ada at her desk' },
  website: { url: 'https://ada.example' }
};
const grace = {
  member_key: 7,
  full_name: 'Grace Hopper',
  years: 30,
  active: 'false',
  headshot: 'https://cdn.example/grace.png',
  website: false
};
const post = (members: unknown, extra: Record<string, unknown> = {}) => ({
  id: 1,
  title: { rendered: 'Design team' },
  acf: { lead: 'Ada', team_members: members },
  ...extra
});

const kinds = () => fieldKinds(project(), 'team');
const map = (item: unknown, mapping: SourceMapping = MAPPING, fields: FieldKinds = kinds()) => mapRecord(item, mapping, fields, 0);

describe('reading a list field’s rows from a record', () => {
  it('reads each item of the array as a row, each cell as a value of its kind, keyed by the item’s own key', () => {
    const r = map(post([ada, grace]));
    const rows = r.values!.members as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      id: expect.stringMatching(/^i_[0-9a-f]{16}$/),
      name: 'Ada Lovelace',
      years: 12,
      active: true,
      photo: { $image: { url: 'https://cdn.example/ada.png', alt: 'Ada at her desk' } },
      website: { type: 'url', target: 'https://ada.example' }
    });
    // A cell WordPress leaves empty (`false`) is the cell's default, never a value read wrong.
    expect(rows[1]).toEqual({
      id: expect.stringMatching(/^i_/),
      name: 'Grace Hopper',
      years: 30,
      active: false,
      photo: { $image: { url: 'https://cdn.example/grace.png' } }
    });
    expect(rows[0].id).not.toBe(rows[1].id);
    expect(r.values!.lead).toBe('Ada');
    expect(recordProblem(r, kinds())).toBeNull();
    // A picture or a link WordPress left blank is the cell's default too; a number left blank is said.
    expect((map(post([{ ...ada, headshot: '', website: '' }])).values!.members as Array<Record<string, unknown>>)[0]).not.toHaveProperty(
      'photo'
    );
    expect(() => map(post([{ ...ada, years: '' }]))).toThrow('record 1’s members row 1’s years at years is not a number');
  });

  it('keeps a row whose cell is called type, and says image, a row and never a block of text', () => {
    const fields: FieldKinds = { members: { type: 'list', cells: { type: 'string', caption: 'string', assetId: 'string' }, max: 50 } };
    const r = mapRecord(
      post([{ type: 'image', caption: 'Front view', asset: 'as_front' }]),
      { ...MAPPING, values: { members: { path: 'acf.team_members', fields: { type: 'type', caption: 'caption', assetId: 'asset' } } } },
      fields,
      0
    );
    expect(recordProblem(r, fields)).toBeNull();
    expect(
      recordImages({ ...r, values: { members: [{ id: 'i_1', type: 'image', assetId: '$image:https://cdn.example/x.png' }] } }, fields)
    ).toEqual([]);
    // Read as text, the same row would be a picture by its library ID: the collection's field says which it is.
    expect(recordProblem(r, {})).toMatch(/library ID/);
    // A block of text a converter gives its own ID stays a block, its picture brought in.
    expect(
      recordImages(
        {
          externalId: '1',
          title: 'x',
          body: [{ id: 'blk1', type: 'image', assetId: '$image:https://cdn.example/b.png', alt: '' } as never]
        },
        fields
      )
    ).toEqual([{ url: 'https://cdn.example/b.png' }]);
  });

  it('gives a keyed row the same ID wherever it is and whatever else it holds', () => {
    const before = map(post([ada, grace])).values!.members as Array<{ id: string }>;
    const after = map(post([{ ...grace, full_name: 'Rear Admiral Grace Hopper' }, ada])).values!.members as Array<{
      id: string;
      name: string;
    }>;
    expect(after.map((r) => r.id)).toEqual([before[1].id, before[0].id]);
    expect(after[0].name).toBe('Rear Admiral Grace Hopper');
    // A new key is a new row, whatever it holds.
    expect((map(post([{ ...ada, member_key: 'k-ada-2' }])).values!.members as Array<{ id: string }>)[0].id).not.toBe(before[0].id);
  });

  it('without a key, knows a row by what it holds: the same rows the same IDs in any order, two alike told apart', () => {
    const anon: SourceMapping = {
      ...MAPPING,
      values: { members: { path: 'acf.team_members', fields: { name: 'full_name', years: 'years' } } }
    };
    const ids = (members: unknown[]) => (map(post(members), anon).values!.members as Array<{ id: string }>).map((r) => r.id);
    const [a, g] = ids([ada, grace]);
    expect(ids([grace, ada])).toEqual([g, a]);
    const twins = ids([ada, ada, grace]);
    expect(new Set(twins).size).toBe(3);
    expect(twins[0]).toBe(a);
    expect(ids([ada, ada, grace])).toEqual(twins);
    // Told apart by every cell read, not only the first.
    expect(new Set(ids([ada, { ...ada, years: 13 }])).size).toBe(2);
  });

  it('reads no rows where the record has no list (nothing there, or the false of a repeater with none)', () => {
    for (const none of [undefined, null, false, '', []]) expect(map(post(none)).values!.members).toEqual([]);
  });

  it('says what cannot be read, by record, row and cell, never by what it holds', () => {
    const fails = (members: unknown, mapping?: SourceMapping) => {
      try {
        map(post(members), mapping);
      } catch (e) {
        expect(e).toBeInstanceOf(MappingError);
        return (e as Error).message;
      }
      return expect.unreachable('the record was refused');
    };
    expect(fails({ name: 'Ada' })).toBe('record 1’s members at acf.team_members is not a list of rows');
    expect(fails([ada, 'Grace'])).toBe('record 1’s members row 2 at acf.team_members is not an object of cells');
    expect(fails([{ ...ada, headshot: 42 }])).toBe('record 1’s members row 1’s photo at headshot is not a picture’s web address');
    expect(fails([{ ...ada, years: 'twelve' }])).toBe('record 1’s members row 1’s years at years is not a number');
    expect(fails([{ ...ada, member_key: '' }])).toBe('record 1’s members row 1 has no key at member_key');
    expect(fails([ada, { ...grace, member_key: 'k-ada' }])).toBe('record 1’s members has two rows with the same key at member_key');
    expect(fails(Array.from({ length: 51 }, (_, i) => ({ ...ada, member_key: i })))).toBe(
      'record 1’s members at acf.team_members has more than 50 rows, the most the field holds'
    );
    expect(map(post(Array.from({ length: 50 }, (_, i) => ({ ...ada, member_key: i })))).values!.members).toHaveLength(50);
    // The field's own most, where it holds fewer.
    const three: FieldKinds = { ...kinds(), members: { ...(kinds().members as ListKind), max: 3 } };
    expect(() => map(post([1, 2, 3, 4].map((i) => ({ ...ada, member_key: i }))), MAPPING, three)).toThrow('has more than 3 rows');
    expect(fails([{ ...ada, headshot: `https://cdn.example/${'a'.repeat(4100)}.png` }])).toBe(
      'record 1’s members row 1’s photo at headshot is not a picture’s web address'
    );
  });

  it('refuses a list read as one value, one value read as a list, and a cell the list does not have', () => {
    const fields = kinds();
    expect(mappingFieldsProblem({ values: { members: 'acf.team_members' } }, fields)).toBe(
      'the members field is a list of rows: its mapping says where the rows are and where each cell is read in a row'
    );
    expect(mappingFieldsProblem({ values: { lead: { path: 'acf.team', fields: { name: 'n' } } } }, fields)).toBe(
      'the lead field is not a list, so a mapping reads no rows into it'
    );
    expect(mappingFieldsProblem({ values: { members: { path: 'acf.team', fields: { nickname: 'n' } } } }, fields)).toBe(
      'the members field’s rows have no cell “nickname”, which its mapping reads'
    );
    expect(mappingFieldsProblem(MAPPING, fields)).toBeNull();
    expect(() => map(post([ada]), { ...MAPPING, values: { members: 'acf.team_members' } })).toThrow(
      'the members field is a list of rows: its mapping says where the rows are'
    );
  });

  it('gives a converter’s rows IDs by what they hold, and their picture addresses as pictures', () => {
    const shape = (members: unknown[]) =>
      (shapeConverted({ externalId: 1, title: 'Design team', values: { members } }, kinds()) as NormalizedRecord).values!.members as Array<
        Record<string, unknown>
      >;
    const rows = shape([{ name: 'Ada', photo: 'https://cdn.example/ada.png' }, { id: 'i_own', name: 'Grace' }, { name: 'Ada' }]);
    expect(rows[0]).toEqual({
      id: expect.stringMatching(/^i_[0-9a-f]{16}$/),
      name: 'Ada',
      photo: { $image: { url: 'https://cdn.example/ada.png' } }
    });
    expect(rows[1]).toEqual({ id: 'i_own', name: 'Grace' });
    expect(new Set(rows.map((r) => r.id)).size).toBe(3);
    expect(recordImages({ externalId: '1', title: 'x', values: { members: rows } }, kinds())).toEqual([
      { url: 'https://cdn.example/ada.png' }
    ]);
    // The same rows in another order keep their IDs; a row given the ID another would have been made never shares it.
    expect(shape([{ name: 'Ada' }, { name: 'Ada', photo: 'https://cdn.example/ada.png' }]).map((r) => r.id)).toEqual([
      rows[2].id,
      rows[0].id
    ]);
    const taken = shape([{ id: rows[2].id, name: 'Ada Sr.' }, { name: 'Ada' }]);
    expect(new Set(taken.map((r) => r.id)).size).toBe(2);
  });
});

describe('reading a list of words or numbers into a list field (#3046)', () => {
  const WORDS: SourceMapping = {
    externalId: 'id',
    title: 'title.rendered',
    values: { notes: { path: 'allergens', fields: { text: '.' } } }
  };
  const dish = (allergens: unknown) => ({ id: 1, title: { rendered: 'Halloumi' }, allergens });
  const rows = (allergens: unknown, mapping: SourceMapping = WORDS) =>
    map(dish(allergens), mapping).values!.notes as Array<{ id: string; text: string }>;
  const fails = (allergens: unknown, mapping: SourceMapping = WORDS) => {
    try {
      map(dish(allergens), mapping);
    } catch (e) {
      expect(e).toBeInstanceOf(MappingError);
      return (e as Error).message;
    }
    return expect.unreachable('the record was refused');
  };

  it('reads each word, or number, as a row whose cell at . is the item itself', () => {
    expect(rows(['dairy', 'sesame'])).toEqual([
      { id: expect.stringMatching(/^i_[0-9a-f]{16}$/), text: 'dairy' },
      { id: expect.stringMatching(/^i_[0-9a-f]{16}$/), text: 'sesame' }
    ]);
    expect(rows([12, 3.5]).map((r) => r.text)).toEqual(['12', '3.5']);
    const years: SourceMapping = { ...WORDS, values: { members: { path: 'allergens', fields: { years: '.' } } } };
    expect((map(dish([12, '30']), years).values!.members as Array<{ years: number }>).map((r) => r.years)).toEqual([12, 30]);
    for (const none of [undefined, null, false, '', []]) expect(rows(none)).toEqual([]);
  });

  it('gives the same words the same IDs on every sync, in any order, two alike told apart', () => {
    const [d, s] = rows(['dairy', 'sesame']).map((r) => r.id);
    expect(rows(['sesame', 'dairy']).map((r) => r.id)).toEqual([s, d]);
    expect(
      rows(['dairy', 'sesame', 'gluten'])
        .slice(0, 2)
        .map((r) => r.id)
    ).toEqual([d, s]);
    const twins = rows(['dairy', 'dairy']).map((r) => r.id);
    expect(twins[0]).toBe(d);
    expect(new Set(twins).size).toBe(2);
    // Keyed by the item itself: the same word is the same row wherever it is, and said twice is refused.
    const keyed: SourceMapping = { ...WORDS, values: { notes: { path: 'allergens', rowId: '.', fields: { text: '.' } } } };
    const [kd, ks] = rows(['dairy', 'sesame'], keyed).map((r) => r.id);
    expect(rows(['sesame', 'dairy'], keyed).map((r) => r.id)).toEqual([ks, kd]);
    expect(fails(['dairy', 'dairy'], keyed)).toBe('record 1’s notes has two rows with the same key at .');
  });

  it('still says what cannot be read, by record, row and cell', () => {
    expect(fails('dairy')).toBe('record 1’s notes at allergens is not a list of rows');
    expect(fails(['dairy', { name: 'sesame' }])).toBe('record 1’s notes row 2’s text at . is not text');
    expect(fails(['dairy', ['sesame']])).toBe('record 1’s notes row 2’s text at . is not text');
    expect(fails(['dairy', null])).toBe('record 1’s notes row 2’s text at . is not text');
    // A blank or false picture or link is the cell's default, as at any other path; nothing at all is still said.
    const photos: SourceMapping = { ...WORDS, values: { members: { path: 'allergens', fields: { photo: '.' } } } };
    expect(
      (map(dish(['https://cdn.example/a.png', '', false]), photos).values!.members as Array<Record<string, unknown>>).map((r) => r.photo)
    ).toEqual([{ $image: { url: 'https://cdn.example/a.png' } }, undefined, undefined]);
    expect(fails(['https://cdn.example/a.png', null], photos)).toBe('record 1’s members row 2’s photo at . is not a picture’s web address');
    expect(fails([' dairy', 'dairy '], { ...WORDS, values: { notes: { path: 'allergens', rowId: '.', fields: { text: '.' } } } })).toBe(
      'record 1’s notes has two rows with the same key at .'
    );
    // A word and a number that read alike are one key.
    expect(fails([1, '1'], { ...WORDS, values: { notes: { path: 'allergens', rowId: '.', fields: { text: '.' } } } })).toBe(
      'record 1’s notes has two rows with the same key at .'
    );
    // A mapping that reads inside an item still needs it to be an object.
    const mixed: SourceMapping = { ...WORDS, values: { members: { path: 'allergens', fields: { name: '.', years: 'years' } } } };
    expect(fails(['dairy'], mixed)).toBe('record 1’s members row 1 at allergens is not an object of cells');
  });

  it('is kept, checked and written by the dialog and the assistant like any other path', () => {
    expect(mappingProblem(WORDS)).toBeNull();
    expect(mappingProblem({ values: { notes: { path: 'allergens', rowId: '.', fields: { text: '.' } } } })).toBeNull();
    expect(cleanMapping({ values: { notes: { path: 'allergens', rowId: ' . ', fields: { text: ' . ' } } } })).toEqual({
      values: { notes: { path: 'allergens', rowId: '.', fields: { text: '.' } } }
    });
    // The item itself is a cell's or a key's path, never where a list or a field is.
    expect(mappingProblem({ values: { notes: { path: '.', fields: { text: '.' } } } })).toMatch(/rows are read from is not a path/);
    expect(mappingProblem({ values: { lead: '.' } })).toMatch(/lead field is read from is not a path/);
    expect(mappingProblem({ values: { notes: { path: 'allergens', fields: { text: '..' } } } })).toMatch(
      /notes field’s text is read from is not a path/
    );
    // Keyed by the item itself, a row has nothing else to read inside it; the other way round, an object's cell can be the item.
    expect(mappingProblem({ values: { members: { path: 'team', rowId: '.', fields: { name: '.', years: 'years' } } } })).toMatch(
      /keyed by the item itself, so each cell is read at \. too/
    );
    expect(mappingProblem({ values: { members: { path: 'team', rowId: 'id', fields: { photo: '.' } } } })).toBeNull();
    const state = project(WORDS);
    const form = sourceForm(state, state.collections.team.settings, sourceOfCollection(state, 'team'));
    expect(form.mapping).toMatchObject({ 'values.notes': 'allergens', 'cells.notes.text': '.' });
    const draft = sourceDraft(form, 'team');
    expect(typeof draft !== 'string' && draft.mapping).toEqual(WORDS);
    const args = WRITE_SOURCE_ARGS.parse({
      sourceId: 'people',
      mapping: { values: [{ field: 'notes', path: 'allergens', cells: [{ cell: 'text', path: '.' }] }] }
    });
    expect(args.mapping!.values![0].cells).toEqual([{ cell: 'text', path: '.' }]);
  });
});

describe('a list mapping as a source keeps it', () => {
  it('is checked and trimmed, and a list read from nowhere is not read', () => {
    expect(mappingProblem(MAPPING)).toBeNull();
    expect(mappingProblem({ values: { members: { path: 'acf.team', fields: {} } } })).toMatch(/name one to 20 cells/);
    expect(mappingProblem({ values: { members: { path: 'acf..team', fields: { name: 'n' } } } })).toMatch(
      /rows are read from is not a path/
    );
    expect(mappingProblem({ values: { members: { path: 'acf.team', rowID: 'id', fields: { name: 'n' } } } })).toMatch(
      /names one no list has \(rowID\)/
    );
    expect(mappingProblem({ values: { members: { path: 'acf.team', fields: { id: 'n' } } } })).toMatch(/a name no cell can have/);
    expect(cleanMapping({ values: { members: { path: ' acf.team ', rowId: ' ', fields: { name: ' n ', years: '' } } } })).toEqual({
      values: { members: { path: 'acf.team', fields: { name: 'n' } } }
    });
    expect(cleanMapping({ values: { members: { path: ' ', fields: { name: 'n' } } } })).toEqual({});
    expect(cleanMapping({ values: { members: { path: 'acf.team', fields: { name: ' ' } } } })).toEqual({});
    expect(mappingProblem({ values: { members: { path: 'acf.team', rowId: 'a..b', fields: { name: 'n' } } } })).toMatch(
      /keys are read from is not a path/
    );
    expect(mappingProblem({ values: { members: { path: 'acf.team', fields: { name: 'a..b' } } } })).toMatch(
      /members field’s name is read from is not a path/
    );
    // What is no path where one goes is kept for the check to say, never dropped unsaid.
    for (const junk of [
      { path: 42, fields: {} },
      { path: ' ', fields: [] },
      { path: 'acf.team', fields: { name: 7 } }
    ]) {
      const kept = cleanMapping({ values: { members: junk as never } });
      expect(kept.values?.members).toEqual(junk);
      expect(mappingProblem(kept)).not.toBeNull();
    }
    // A key it does not take is kept to be refused, never dropped unsaid.
    expect(() =>
      applyOperations(project(), [
        {
          type: 'source.upsert',
          sourceId: 'people',
          name: 'People API',
          adapter: 'fixture',
          collectionId: 'team',
          config: {},
          mapping: { values: { members: { path: 'a', rowID: 'id', fields: { name: 'n' } } } }
        } as EditOperation
      ])
    ).toThrow(/rowID/);
    const saved = project(MAPPING);
    expect(saved.sources!.people.mapping).toEqual(MAPPING);
    expect(sourceDocProblem(saved.sources!.people, 'people')).toBeNull();
  });

  it('is written by the Connect dialog, cell by cell, and read back into the same form', () => {
    const state = project(MAPPING);
    const form = sourceForm(state, state.collections.team.settings, sourceOfCollection(state, 'team'));
    expect(form.mapping).toMatchObject({
      'values.lead': 'acf.lead',
      'values.members': 'acf.team_members',
      'rowId.members': 'member_key',
      'cells.members.name': 'full_name',
      'cells.members.website': 'website'
    });
    const draft = sourceDraft(form, 'team');
    expect(typeof draft !== 'string' && draft.mapping).toEqual(MAPPING);
    // Cells typed, but no list to read them from: no rows are read.
    const half = sourceDraft({ ...form, mapping: { ...form.mapping, 'values.members': '' } }, 'team');
    expect(typeof half !== 'string' && half.mapping?.values).toEqual({ lead: 'acf.lead' });
  });

  it('is written by the assistant, each cell named', () => {
    const args = WRITE_SOURCE_ARGS.parse({
      sourceId: 'people',
      mapping: {
        values: [{ field: 'members', path: 'acf.team_members', rowId: 'member_key', cells: [{ cell: 'name', path: 'full_name' }] }]
      }
    });
    expect(args.mapping!.values![0]).toEqual({
      field: 'members',
      path: 'acf.team_members',
      rowId: 'member_key',
      cells: [{ cell: 'name', path: 'full_name' }]
    });
    expect(() =>
      WRITE_SOURCE_ARGS.parse({ sourceId: 'people', mapping: { values: [{ field: 'members', path: 'acf.team', cells: [] }] } })
    ).toThrow();
  });
});

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

/** A WordPress site of the test's own, answering every request for posts with `posts`. */
async function wordpress(posts: unknown[]): Promise<string> {
  const s = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'x-wp-totalpages': '1' });
    res.end(JSON.stringify(posts));
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const addr = s.address();
  return `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}

describe('syncing a WordPress repeater into a list field', () => {
  it('reads acf.<repeater> rows and fetches each picture in them once, with the featured image', async () => {
    const shared = 'https://cdn.example/ada.png';
    const origin = await wordpress([
      {
        id: 10,
        title: { rendered: 'Design' },
        acf: { lead: 'Ada', team_members: [ada, grace] },
        _embedded: { 'wp:featuredmedia': [{ source_url: shared }] }
      },
      { id: 20, title: { rendered: 'Research' }, acf: { lead: 'Grace', team_members: false } }
    ]);
    const fetched: string[] = [];
    const reply = await runSync(
      {
        id: 1,
        adapter: 'wordpress',
        config: { url: origin },
        mapping: { values: { lead: 'acf.lead', members: MEMBERS } },
        fields: kinds(),
        secrets: {},
        known: {}
      },
      { adapters: ADAPTERS, fetchImage: async (url) => (fetched.push(url), { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' }) }
    );
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.records[0].values!.members).toHaveLength(2);
    expect(reply.records[0].featuredImage).toEqual({ $image: { url: shared } });
    expect(reply.records[1].values!.members).toEqual([]);
    expect(fetched.sort()).toEqual(['https://cdn.example/ada.png', 'https://cdn.example/grace.png']);
    // A record whose hash is known fetches no picture of its rows again.
    const again = await runSync(
      {
        id: 2,
        adapter: 'wordpress',
        config: { url: origin },
        mapping: { values: { lead: 'acf.lead', members: MEMBERS } },
        fields: kinds(),
        secrets: {},
        known: Object.fromEntries(reply.records.map((r) => [r.externalId, recordHash(r)]))
      },
      { adapters: ADAPTERS, fetchImage: async (url) => expect.unreachable(`fetched ${url} again`) }
    );
    expect(again.ok && again.images).toEqual([]);
  });

  it('reads a list of words as rows through the worker a sample and a sync run in, and says a record it cannot read (#3046)', async () => {
    const origin = await wordpress([
      { id: 10, title: { rendered: 'Halloumi' }, acf: { allergens: ['dairy', 'sesame'] } },
      { id: 20, title: { rendered: 'Bread' }, acf: { allergens: [] } }
    ]);
    const words = { values: { notes: { path: 'acf.allergens', fields: { text: '.' } } } };
    const reply = await runSync(
      { id: 1, adapter: 'wordpress', config: { url: origin }, mapping: words, fields: kinds(), secrets: {}, known: {} },
      { adapters: ADAPTERS, fetchImage: async (url) => expect.unreachable(`fetched ${url}`) }
    );
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.records.map((r) => (r.values!.notes as Array<{ text: string }>).map((n) => n.text))).toEqual([['dairy', 'sesame'], []]);
    const bad = await wordpress([{ id: 30, title: { rendered: 'Soup' }, acf: { allergens: ['celery', { name: 'mustard' }] } }]);
    const refused = await runSync(
      { id: 2, adapter: 'wordpress', config: { url: bad }, mapping: words, fields: kinds(), secrets: {}, known: {} },
      { adapters: ADAPTERS, fetchImage: async (url) => expect.unreachable(`fetched ${url}`) }
    );
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused)).toContain('record 1’s notes row 2’s text at . is not text');
  });
});

describe('reconciling a list field’s rows', () => {
  const assets = new Map([
    ['url:https://cdn.example/ada.png', 'img_ada'],
    ['url:https://cdn.example/grace.png', 'img_grace']
  ]);
  const record = (members: unknown[]) => map(post(members));
  function sync(s: ProjectState, records: NormalizedRecord[], at = AT) {
    const source = s.sources!.people;
    const plan = planSourceSync(s, source, records, at);
    const next = applyOperations(s, syncOperations(plan, s, assets), {
      sourceSync: { sourceId: source.id, collectionId: plan.collectionId, provenance: plan.provenance }
    }).state;
    return { plan, next };
  }
  const entryOf = (s: ProjectState) => Object.values(s.collections.team.entries)[0];

  it('writes the rows with their pictures by asset ID, and an unchanged record again changes nothing', () => {
    const { plan, next } = sync(project(MAPPING), [record([ada, grace])]);
    expect([...plan.images.keys()].sort()).toEqual([...assets.keys()]);
    const rows = entryOf(next).values.members as Array<Record<string, unknown>>;
    expect(rows.map((r) => [r.name, r.photo])).toEqual([
      ['Ada Lovelace', { assetId: 'img_ada', alt: 'Ada at her desk' }],
      ['Grace Hopper', { assetId: 'img_grace', alt: '' }]
    ]);
    expect(rows[1].website).toEqual({ type: 'none', target: '' });
    // The IDs the mapping made are the ones written.
    expect(rows.map((r) => r.id)).toEqual((record([ada, grace]).values!.members as Array<{ id: string }>).map((r) => r.id));
    const again = planSourceSync(next, next.sources!.people, [record([ada, grace])], LATER);
    expect(planIsEmpty(again)).toBe(true);
    expect(again.unchanged).toBe(1);
    expect(again.images.size).toBe(0);
  });

  it('keeps a list of words’ row IDs through syncs, and an unchanged list changes nothing (#3046)', () => {
    const words: SourceMapping = { ...MAPPING, values: { notes: { path: 'acf.allergens', fields: { text: '.' } } } };
    const dish = (allergens: string[]) => map(post([], { acf: { allergens } }), words);
    let s = sync(project(words), [dish(['dairy', 'sesame'])]).next;
    const id = entryOf(s).id;
    const before = s.collections.team.entries[id].values.notes as Array<{ id: string; text: string }>;
    expect(before.map((r) => r.text)).toEqual(['dairy', 'sesame']);
    expect(planIsEmpty(planSourceSync(s, s.sources!.people, [dish(['dairy', 'sesame'])], LATER))).toBe(true);
    s = sync(s, [dish(['sesame', 'gluten', 'dairy'])], LATER).next;
    const after = s.collections.team.entries[id].values.notes as Array<{ id: string; text: string }>;
    expect(after.map((r) => r.text)).toEqual(['sesame', 'gluten', 'dairy']);
    expect([after[0].id, after[2].id]).toEqual([before[1].id, before[0].id]);
    // The same words in another order are an update: the rows move.
    const moved = planSourceSync(s, s.sources!.people, [dish(['dairy', 'sesame', 'gluten'])], LATER);
    expect(moved.updates).toHaveLength(1);
  });

  it('moves and edits rows in place when the source does, their IDs kept, and leaves a list it does not read alone', () => {
    let s = sync(project(MAPPING), [record([ada, grace])]).next;
    const id = entryOf(s).id;
    const before = entryOf(s).values.members as Array<{ id: string }>;
    // A list the mapping does not read: its rows are the author's, kept through every sync.
    s = structuredClone(s);
    s.collections.team.entries[id].values.notes = [{ id: 'i_mine', text: 'Written by hand' }] as never;
    const { plan, next } = sync(s, [record([{ ...grace, full_name: 'Grace B. Hopper' }, ada])], LATER);
    expect(plan.updates).toHaveLength(1);
    const after = next.collections.team.entries[id].values.members as Array<{ id: string; name: string }>;
    expect(after.map((r) => r.id)).toEqual([before[1].id, before[0].id]);
    expect(after[0].name).toBe('Grace B. Hopper');
    expect(next.collections.team.entries[id].values.notes).toEqual([{ id: 'i_mine', text: 'Written by hand' }]);
    // A record whose list is now empty clears the rows: the list is the source's.
    const emptied = sync(next, [record([])], LATER).next;
    expect(emptied.collections.team.entries[id].values.members).toEqual([]);
  });
});
