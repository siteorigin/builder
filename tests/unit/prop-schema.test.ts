import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { normalizeProperties } from '@engine/schema';
import {
  addItemField,
  hiddenEdits,
  propertiesFromRows,
  removeItemField,
  renameNote,
  renamesFromRows,
  retype,
  rowsFromProperties,
  schemaProblems,
  setItemField,
  itemFieldNote,
  typeOptions,
  codePropsSync,
  declareFromCode,
  labelFromCodeName,
  removeProperties,
  starterUntouched,
  defaultsForCode,
  previewDefaults,
  unsavedDefaults,
  writeDefaultsToCode,
  writePropsToCode,
  type SchemaRow,
  newOption,
  optionProblem,
  optionRows,
  optionText,
  optionValueFrom,
  withOptions,
  type OptionRow
} from '../../src/renderer/src/lib/prop-schema';
import { movedList } from '../../src/renderer/src/lib/reorder';
import { codePropsTaken } from '../../src/main/codecheck';
import type { CodePropsTaken } from '@shared/api';
import { CODE_STARTER_PROPERTIES } from '@shared/code-starter';

const cards = {
  type: 'list',
  label: 'Cards',
  itemLabel: 'Card',
  titleField: 'title',
  fields: { title: { type: 'string', label: 'Title', default: '' }, count: { type: 'number', label: 'Count', default: 0 } },
  default: [{ id: 'i_one', title: 'First', count: 2 }]
};
const stored = { heading: { type: 'string', label: 'Heading', default: 'Hi' }, cards };
const named = (rows: SchemaRow[], name: string) => rows.find((r) => r.name === name)!;
const rename = (row: SchemaRow, name: string): SchemaRow => ({ ...row, name });

describe('property schema rows', () => {
  it('round-trips a schema, holding a list’s item fields as rows of their own', () => {
    const rows = rowsFromProperties(stored);
    // Exactly, key order included: the editor compares this text to tell an edited schema from the saved one.
    expect(JSON.stringify(propertiesFromRows(rows))).toBe(JSON.stringify(stored));
    const list = named(rows, 'cards');
    expect(list.fields!.map((f) => [f.name, f.orig])).toEqual([
      ['title', 'title'],
      ['count', 'count']
    ]);
    // Default items as written, not as the engine would write them, are kept exactly while the fields are unedited.
    const odd = { cards: { ...cards, default: [{ count: 2, id: 'i_one', title: 'First', note: 'extra' }] } };
    expect(JSON.stringify(propertiesFromRows(rowsFromProperties(odd)))).toBe(JSON.stringify(odd));
    // A schema that was never saved has nothing to rename.
    expect(
      rowsFromProperties(stored, false).every((r) => r.orig === undefined && r.fields?.every((f) => f.orig === undefined) !== false)
    ).toBe(true);
  });

  it('names every stored property saved under a new name, including swaps and a new property reusing a name', () => {
    const rows = rowsFromProperties({ a: stored.heading, b: stored.heading, c: stored.heading });
    expect(renamesFromRows(rows)).toEqual([]);
    const edited = [rename(rows[0], 'b'), rename(rows[1], 'a'), rename(rows[2], ' d ')];
    // A property added in the editor has no stored name, so it is never a rename, even under a vacated name.
    const added: SchemaRow = { key: 'added', name: 'c', schema: { ...stored.heading } };
    expect(renamesFromRows([...edited, added])).toEqual([
      { from: 'a', to: 'b' },
      { from: 'b', to: 'a' },
      { from: 'c', to: 'd' }
    ]);
    expect(renameNote(edited[2])).toContain('update the source to read d');
    expect(renameNote(rows[0])).toBeNull();
    expect(renamesFromRows(rowsFromProperties({ a: stored.heading }, false).map((r) => rename(r, 'z')))).toEqual([]);
  });

  it('carries the content of placements through an edited schema with a rename', () => {
    let s: ProjectState = createStarterState('business', 'Test Studio', false);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const c = applyOperations(s, [{ type: 'component.createCode', name: 'Note', source: '<p>x</p>\n', properties: stored }]);
    s = c.state;
    const id = c.results[0].definitionId as string;
    const ins = applyOperations(s, [
      { type: 'node.insert', owner, definitionId: id, props: { heading: 'Authored', cards: [{ id: 'i_mine', title: 'Mine', count: 7 }] } }
    ]);
    s = ins.state;
    const rows = rowsFromProperties(s.components[id].properties);
    const edited = rows.map((r) => (r.name === 'heading' ? rename(r, 'title') : rename(r, 'items')));
    s = applyOperations(s, [
      {
        type: 'component.updateSource',
        definitionId: id,
        source: '<p>y</p>\n',
        properties: propertiesFromRows(edited),
        renames: renamesFromRows(edited)
      }
    ]).state;
    const props = (s.pages[s.site.homePageId].nodes[ins.results[0].nodeId as string] as InstanceNode).props;
    expect(props).toEqual({ title: 'Authored', items: [{ id: 'i_mine', title: 'Mine', count: 7 }] });
  });
});

describe('list item fields', () => {
  const state = () => createStarterState('blank', 'Blank', false);
  const listRow = () => named(rowsFromProperties(stored), 'cards');

  it('starts a new list with one text field and adds fields with unused names', () => {
    let row = retype(rowsFromProperties({ p: stored.heading })[0], 'list');
    expect(row.fields!.map((f) => [f.name, f.schema.type])).toEqual([['title', 'string']]);
    row = addItemField(addItemField(row));
    expect(row.fields!.map((f) => f.name)).toEqual(['title', 'field2', 'field3']);
    expect(normalizeProperties(propertiesFromRows([row]), state()).p).toMatchObject({
      type: 'list',
      itemLabel: 'Item',
      fields: { title: { type: 'string' }, field2: { type: 'string' }, field3: { type: 'string' } }
    });
    // Leaving the list type leaves its fields behind.
    expect(retype(row, 'string').fields).toBeUndefined();
  });

  /** The list as saving would send it, checked by the engine. */
  const saved = (row: SchemaRow) =>
    normalizeProperties(propertiesFromRows([row]), state())[row.name] as unknown as {
      titleField?: string;
      default: unknown[];
      fields: Record<string, unknown>;
      pageTeaser?: unknown;
    };

  it('keeps the title field and default items with a renamed field', () => {
    const row = listRow();
    const renamed = setItemField(row, 0, rename(row.fields![0], 'heading'));
    expect(itemFieldNote(renamed.fields![0])).toContain('“title”');
    expect(itemFieldNote(renamed.fields![1])).toBeNull();
    const out = saved(renamed);
    expect(Object.keys(out.fields)).toEqual(['heading', 'count']);
    expect(out.titleField).toBe('heading');
    expect(out.default).toEqual([{ id: 'i_one', heading: 'First', count: 2 }]);
    // A label change keeps the default items as they are.
    const relabelled = setItemField(row, 1, { ...row.fields![1], schema: { ...row.fields![1].schema, label: 'How many' } });
    expect((propertiesFromRows([relabelled]).cards as { default: unknown }).default).toEqual(cards.default);
  });

  it('moves values by the name each field was stored under, whatever names were typed in between', () => {
    const row = listRow();
    // count is renamed to title while title is still there, then corrected to total: title keeps its value.
    const typo = setItemField(row, 1, rename(row.fields![1], 'title'));
    const corrected = setItemField(typo, 1, rename(typo.fields![1], 'total'));
    expect(saved(corrected).default).toEqual([{ id: 'i_one', title: 'First', total: 2 }]);
    // A blank name on the way loses nothing either.
    const blank = setItemField(row, 0, rename(row.fields![0], ''));
    expect(saved(setItemField(blank, 0, rename(blank.fields![0], 'name'))).default).toEqual([{ id: 'i_one', name: 'First', count: 2 }]);
    // The same two fields swapped with their types: both values follow.
    const swapped = setItemField(setItemField(row, 0, rename(row.fields![0], 'count')), 1, rename(row.fields![1], 'title'));
    expect(swapped.fields!.map((f) => [f.name, f.schema.type])).toEqual([
      ['count', 'string'],
      ['title', 'number']
    ]);
    expect(saved(swapped).default).toEqual([{ id: 'i_one', count: 'First', title: 2 }]);
    expect(saved(swapped).titleField).toBe('count');
    // Renamed back again, the schema reads exactly as stored.
    const back = setItemField(swapped, 0, rename(swapped.fields![0], 'title'));
    expect(JSON.stringify(propertiesFromRows([setItemField(back, 1, rename(back.fields![1], 'count'))]))).toBe(JSON.stringify({ cards }));
  });

  it('drops a retyped or removed field, and a default value its field no longer offers', () => {
    const row = listRow();
    const retyped = setItemField(row, 1, retype(row.fields![1], 'boolean'));
    expect(retyped.fields![1].schema).toEqual({ type: 'boolean', label: 'Count' });
    expect(saved(retyped).default).toEqual([{ id: 'i_one', title: 'First', count: false }]);
    // Any field can title an item, so the title follows its field through a retype.
    expect(saved(setItemField(row, 0, retype(row.fields![0], 'icon'))).titleField).toBe('title');
    const removed = removeItemField(row, 0);
    expect(removed.fields!.map((f) => f.name)).toEqual(['count']);
    expect(saved(removed).titleField).toBeUndefined();
    expect(saved(removed).default).toEqual([{ id: 'i_one', count: 2 }]);
    // A new field with a removed field's name starts from its own default.
    const readded = setItemField(addItemField(removed), 1, rename(addItemField(removed).fields![1], 'title'));
    expect(saved(readded).default).toEqual([{ id: 'i_one', count: 2, title: '' }]);
    const tones = rowsFromProperties({
      tones: {
        type: 'list',
        label: 'Tones',
        fields: {
          tone: {
            type: 'enum',
            label: 'Tone',
            options: [
              { value: 'old', label: 'Old' },
              { value: 'new', label: 'New' }
            ],
            default: 'new'
          },
          size: { type: 'number', label: 'Size', default: 1 }
        },
        default: [{ id: 'i_t', tone: 'old', size: 9 }]
      }
    })[0];
    const narrowed = setItemField(
      setItemField(tones, 0, { ...tones.fields![0], schema: { ...tones.fields![0].schema, options: [{ value: 'new', label: 'New' }] } }),
      1,
      { ...tones.fields![1], schema: { ...tones.fields![1].schema, max: 5 } }
    );
    expect(saved(narrowed).default).toEqual([{ id: 'i_t', tone: 'new', size: 1 }]);
  });

  it('keeps a page list’s mapping with its fields, and explains one it can no longer keep', () => {
    const pages = rowsFromProperties({
      pages: {
        type: 'list',
        label: 'Pages',
        fields: {
          url: { type: 'link', label: 'Link' },
          name: { type: 'string', label: 'Name', default: '' },
          photo: { type: 'image', label: 'Photo' }
        },
        pageTeaser: { link: 'url', title: 'name', image: 'photo' }
      }
    })[0];
    expect(saved(setItemField(pages, 1, rename(pages.fields![1], 'heading'))).pageTeaser).toEqual({
      link: 'url',
      title: 'heading',
      image: 'photo'
    });
    // An optional mapping to a removed or retyped field is dropped; a required one is explained.
    expect(saved(removeItemField(pages, 2)).pageTeaser).toEqual({ link: 'url', title: 'name' });
    expect(saved(setItemField(pages, 2, retype(pages.fields![2], 'string'))).pageTeaser).toEqual({ link: 'url', title: 'name' });
    expect(schemaProblems([removeItemField(pages, 0)])).toEqual([
      'pages: its items show pages, using the field “url” as the link. Keep that field as it was, or revert.'
    ]);
  });
});

describe('schema problems', () => {
  it('reports what a row would otherwise lose before it is saved', () => {
    const row = named(rowsFromProperties(stored), 'cards');
    expect(schemaProblems([row])).toEqual([]);
    // Two fields with one name would collapse into one when the schema is built.
    const twice = setItemField(row, 1, rename(row.fields![1], 'title'));
    expect(Object.keys((propertiesFromRows([twice]).cards as { fields: object }).fields)).toEqual(['title']);
    expect(schemaProblems([twice])).toEqual(['cards: the field name “title” is used twice.']);
    expect(schemaProblems([removeItemField(removeItemField(row, 0), 0)])).toEqual(['cards: add at least one item field.']);
    let many = row;
    for (let i = 0; i < 19; i++) many = addItemField(many);
    expect(many.fields).toHaveLength(21);
    expect(schemaProblems([many])).toEqual(['cards: a list can have up to 20 item fields.']);
    expect(schemaProblems([setItemField(row, 0, rename(row.fields![0], 'Bad name'))])[0]).toMatch(/^cards: Field names must be camelCase/);
    expect(schemaProblems([setItemField(row, 0, rename(row.fields![0], 'item2'))])[0]).toMatch(/reserved/);
    const number = { key: 'n', name: 'size', schema: { type: 'number', label: 'Size', default: 0, min: 5, max: 1 } };
    expect(schemaProblems([number])).toEqual(['size: Maximum must be at least the minimum.']);
    const same = [rowsFromProperties({ a: stored.heading })[0], rowsFromProperties({ a: stored.heading })[0]];
    expect(schemaProblems(same)).toEqual(['The property name “a” is used twice.']);
    // The built schema keeps one of the two, so the edit is one it cannot show: it counts as unsaved.
    expect(JSON.stringify(propertiesFromRows(same))).toBe(JSON.stringify({ a: stored.heading }));
    expect(hiddenEdits(same)).toBe(true);
    expect(hiddenEdits([twice])).toBe(true);
    expect(hiddenEdits(rowsFromProperties(stored))).toBe(false);
  });

  it('holds text an item field refused, as for a property, so it is unsaved and blocks saving', () => {
    const list = named(rowsFromProperties(stored), 'cards');
    const refused = { default: { text: 'x', message: 'Default must be a number.' } };
    const bad = setItemField(list, 1, { ...list.fields![1], drafts: refused });
    expect(schemaProblems([bad])).toEqual(['cards → count: Default must be a number.']);
    // The marker makes the built schema differ from the stored one, so the edit reads as unsaved.
    expect(JSON.stringify(propertiesFromRows([bad]))).not.toBe(JSON.stringify({ cards }));
    expect(
      schemaProblems([{ ...list, drafts: { max: { text: 'lots', message: 'Most items must be a whole number from 0 to 1000.' } } }])
    ).toEqual(['cards: Most items must be a whole number from 0 to 1000.']);
  });

  it('shows a stored type the editor does not offer, so it is not mistaken for another', () => {
    // An item field can be several choices; a property shows it only when it already is one.
    expect(typeOptions('string', true)).toContainEqual(['choices', 'Multiple choice']);
    expect(typeOptions('string', false).map(([t]) => t)).not.toContain('choices');
    expect(typeOptions('choices', false)[0]).toEqual(['choices', 'Multiple choice']);
    expect(typeOptions('string', true).map(([t]) => t)).not.toContain('list');
    expect(typeOptions('list', false).map(([t]) => t)).toContain('table');
  });

  it('starts several choices with options to edit, as a choice starts', () => {
    // An item field turned into several choices once had no options and nothing to add them with.
    const field = rowsFromProperties({ p: stored.heading })[0];
    // Several choices hold theirs as the default, which is the only place a saved schema keeps them.
    expect(retype(field, 'choices').schema).toEqual({
      type: 'choices',
      label: field.schema.label,
      default: [
        { value: 'one', label: 'One' },
        { value: 'two', label: 'Two' }
      ]
    });
    expect(retype(field, 'choices').schema).not.toHaveProperty('options');
  });
});

describe('properties from the props the code takes (#1527)', () => {
  const taken = (props: CodePropsTaken['props'], handed = false, axes: string[] = []): CodePropsTaken => ({ props, handed, axes });
  const none = { add: [], defaults: [], manual: [], invalid: [], unread: [], ambiguous: false };

  it('types each new property from the default the code writes, falsy ones included, and text for none', () => {
    const sync = codePropsSync(
      [],
      taken([
        { name: 'count', default: { value: 0 } },
        { name: 'open', default: { value: false } },
        { name: 'shown', default: { value: true } },
        { name: 'note', default: { value: '' } },
        { name: 'lead', default: { value: 'Hi there' } },
        { name: 'ctaURL' }
      ])
    );
    expect(sync.add).toEqual([
      { name: 'count', schema: { type: 'number', label: 'Count', default: 0 } },
      { name: 'open', schema: { type: 'boolean', label: 'Open', default: false } },
      { name: 'shown', schema: { type: 'boolean', label: 'Shown', default: true } },
      { name: 'note', schema: { type: 'string', label: 'Note', default: '' } },
      { name: 'lead', schema: { type: 'string', label: 'Lead', default: 'Hi there' } },
      { name: 'ctaURL', schema: { type: 'string', label: 'Cta url', default: '' } }
    ]);
    expect(sync.manual).toEqual([]);
  });

  it('makes text with a line break multiline, so the code is handed it as written', () => {
    expect(codePropsSync([], taken([{ name: 'body', default: { value: 'One\nTwo' } }])).add).toEqual([
      { name: 'body', schema: { type: 'string', label: 'Body', default: 'One\nTwo', multiline: true } }
    ]);
  });

  it('leaves to declare by hand a default no property would hand the code as written, and names a code name none can have', () => {
    const sync = codePropsSync(
      [],
      taken([
        { name: 'tiers', default: { value: [] } },
        { name: 'meta', default: { value: { a: 1 } } },
        { name: 'image', default: { value: null } },
        { name: 'total', computed: true },
        { name: 'essay', default: { value: 'x'.repeat(2001) } },
        { name: 'snake_case', default: { value: 'x' } },
        { name: 'hero-title' }
      ])
    );
    expect(sync.add).toEqual([]);
    expect(sync.manual).toEqual(['tiers', 'meta', 'image', 'total', 'essay']);
    expect(sync.invalid).toEqual(['snake_case', 'hero-title']);
  });

  it('takes the code’s default only where the property takes it as it is', () => {
    const rows = rowsFromProperties({
      title: { type: 'string', label: 'Title', default: 'Hi' },
      price: { type: 'number', label: 'Price', default: 5, min: 2, max: 10 },
      low: { type: 'number', label: 'Low', default: 5, min: 2, max: 10 },
      fine: { type: 'number', label: 'Fine', default: 5, min: 2, max: 10 },
      body: { type: 'richtext', label: 'Body', default: '' },
      shown: { type: 'boolean', label: 'Shown', default: true },
      short: { type: 'string', label: 'Short', default: 'a', maxLength: 3 },
      needed: { type: 'string', label: 'Needed', default: 'a', required: true },
      line: { type: 'string', label: 'Line', default: 'a' }
    });
    const sync = codePropsSync(
      rows,
      taken([
        { name: 'title', default: { value: 'Hello' } },
        { name: 'price', default: { value: 50 } },
        { name: 'low', default: { value: 1 } },
        { name: 'fine', default: { value: 7 } },
        { name: 'body', default: { value: 'x' } },
        { name: 'shown', default: { value: false } },
        { name: 'short', default: { value: 'abcd' } },
        { name: 'needed', default: { value: '' } },
        { name: 'line', default: { value: 'a\nb' } }
      ])
    );
    expect(sync.defaults).toEqual([
      { name: 'title', was: 'Hi', value: 'Hello' },
      { name: 'fine', was: 5, value: 7 },
      { name: 'shown', was: true, value: false }
    ]);
    const next = declareFromCode(rows, sync);
    expect(next.map((r) => r.key)).toEqual(rows.map((r) => r.key));
    const props = propertiesFromRows(next) as Record<string, { default: unknown }>;
    expect([props.title.default, props.fine.default, props.shown.default, props.low.default]).toEqual(['Hello', 7, false, 5]);
  });

  it('matches a renamed row by its code name now, keeping it a rename with the default it takes', () => {
    const rows = rowsFromProperties({ title: { type: 'string', label: 'Title', default: 'Hi' } }).map((r) => ({ ...r, name: 'heading' }));
    const sync = codePropsSync(rows, taken([{ name: 'heading', default: { value: 'Hello' } }]));
    expect(sync).toEqual({ ...none, defaults: [{ name: 'heading', was: 'Hi', value: 'Hello' }] });
    const next = declareFromCode(rows, sync);
    expect(renamesFromRows(next)).toEqual([{ from: 'title', to: 'heading' }]);
    expect((propertiesFromRows(next).heading as { default: unknown }).default).toBe('Hello');
  });

  it('lists the properties the code never reads, by trimmed name, but not its axes’ or any while it hands its props on', () => {
    const rows = rowsFromProperties({
      a: { type: 'string', label: 'A', default: '' },
      tone: { type: 'string', label: 'Tone', default: '' }
    });
    expect(codePropsSync(rows, taken([])).unread).toEqual(['a', 'tone']);
    expect(codePropsSync(rows, taken([], false, ['tone'])).unread).toEqual(['a']);
    expect(codePropsSync(rows, taken([], true)).unread).toEqual([]);
    const padded = [
      { ...rows[0], name: ' a ' },
      { ...rows[1], name: '' }
    ];
    expect(codePropsSync(padded, taken([{ name: 'a' }])).unread).toEqual([]);
    expect(removeProperties(rows, ['a']).map((r) => r.name)).toEqual(['tone']);
  });

  it('works nothing out while two rows share a code name', () => {
    const rows = rowsFromProperties({ a: { type: 'string', label: 'A', default: '' }, b: { type: 'string', label: 'B', default: '' } }).map(
      (r) => ({ ...r, name: 'a' })
    );
    expect(codePropsSync(rows, taken([{ name: 'a', default: { value: 'x' } }, { name: 'c' }]))).toEqual({ ...none, ambiguous: true });
  });

  it('drops only the rows it is given the keys of', () => {
    const rows = rowsFromProperties({ a: { type: 'string', label: 'A', default: '' }, b: { type: 'string', label: 'B', default: '' } });
    expect(declareFromCode(rows, none, [rows[0].key]).map((r) => r.name)).toEqual(['b']);
  });

  it('tells an untouched starter property from one that was edited or saved', () => {
    const starter = rowsFromProperties(structuredClone(CODE_STARTER_PROPERTIES) as Record<string, unknown>, false);
    expect(starter.map(starterUntouched)).toEqual([true, true]);
    expect(starterUntouched({ ...starter[0], schema: { ...starter[0].schema, label: 'Title' } })).toBe(false);
    expect(starterUntouched({ ...starter[0], name: 'text' })).toBe(false);
    expect(rowsFromProperties(structuredClone(CODE_STARTER_PROPERTIES) as Record<string, unknown>).map(starterUntouched)).toEqual([
      false,
      false
    ]);
  });

  it('labels a code name in words', () => {
    expect(labelFromCodeName('monthlyPrice')).toBe('Monthly price');
    expect(labelFromCodeName('heroCTALabel')).toBe('Hero cta label');
  });
});

describe('theme token properties', () => {
  const tokens = [
    { id: 'color.brand', group: 'color' as const },
    { id: 'color.accent', group: 'color' as const },
    { id: 'space.md', group: 'space' as const }
  ];
  const groups = new Set(tokens.map((t) => t.group));

  it('offers a type for each token group the site has, in a list’s items too, and keeps a row’s own', () => {
    for (const inList of [false, true]) {
      const options = typeOptions('string', inList, groups);
      expect(options).toContainEqual(['token:color', 'Theme color']);
      expect(options).toContainEqual(['token:space', 'Spacing']);
      expect(options.map(([t]) => t).filter((t) => t.startsWith('token:'))).toEqual(['token:color', 'token:space']);
    }
    expect(
      typeOptions('string', false, new Set(['radius', 'font'] as const))
        .slice(-2)
        .map(([t]) => t)
    ).toEqual(['token:font', 'token:radius']);
    // A group with no tokens left is still named on the row that takes it.
    expect(typeOptions('token:shadow', false, groups)).toContainEqual(['token:shadow', 'Shadow']);
  });

  it('retypes to a token of the group, starting on its first, which the engine accepts as it is', () => {
    const s = createStarterState('business', 'Test Studio', false);
    // The group's first token: not the first of all, and not the group's last.
    const row = retype(rowsFromProperties({ p: stored.heading })[0], 'token:color', [tokens[2], tokens[0], tokens[1]]);
    expect(row.schema).toEqual({ type: 'token', label: 'Heading', tokenGroup: 'color', default: { token: 'color.brand' } });
    expect(normalizeProperties(propertiesFromRows([row]), s).p).toEqual(row.schema);
    expect(retype(row, 'string').schema).toEqual({ type: 'string', label: 'Heading' });
  });

  it('drops the default items’ values of an item field that takes another token group', () => {
    const list = {
      type: 'list',
      label: 'Cards',
      itemLabel: 'Card',
      fields: { tone: { type: 'token', label: 'Tone', tokenGroup: 'color', default: { token: 'color.brand' } } },
      default: [{ id: 'i_one', tone: { token: 'color.accent' } }]
    };
    const row = rowsFromProperties({ cards: list })[0];
    const saved = (r: SchemaRow) => propertiesFromRows([r]).cards as { default: unknown };
    expect(saved(row).default).toEqual(list.default);
    const regrouped = setItemField(row, 0, retype(row.fields![0], 'token:space', tokens));
    expect(regrouped.fields![0].schema).toMatchObject({ type: 'token', tokenGroup: 'space' });
    expect(saved(regrouped).default).toEqual([{ id: 'i_one' }]);
  });
});

describe('writing the properties’ defaults into the code (#3152)', () => {
  const script = (props: string) => `<script>\n\tlet { ${props} } = $props();\n</script>\n<p>{title}</p>\n`;
  const write = async (source: string, properties: Record<string, unknown>) => {
    const taken = (await codePropsTaken(source))!;
    return writeDefaultsToCode(source, defaultsForCode(rowsFromProperties(properties), taken, source));
  };

  it('writes an edited default over the literal the code writes, which the code then reads back', async () => {
    const source = script(`title = 'Hi', minutes = 5, open = $bindable(false), 'hero': lead = "Lead", tag = \`T\``);
    const properties = {
      title: { type: 'string', label: 'Title', default: 'It’s "new" </script> \\ ok' },
      minutes: { type: 'number', label: 'Minutes', default: 8 },
      open: { type: 'boolean', label: 'Open', default: true },
      hero: { type: 'string', label: 'Hero', multiline: true, default: 'Big\nlead' },
      tag: { type: 'string', label: 'Tag', default: 'a\r`b` ${x}' }
    };
    const next = (await write(source, properties))!;
    expect(next).toContain('open = $bindable(true)');
    expect(next).toContain('minutes = 8');
    expect(next).not.toMatch(/<\/script> \\/);
    // Each default reads back as the property has it, and nothing else in the code moved.
    const back = (await codePropsTaken(next))!.props.map((p) => [p.name, p.default?.value]);
    expect(back).toEqual(Object.entries(properties).map(([name, p]) => [name, p.default]));
    expect(next.endsWith('</script>\n<p>{title}</p>\n')).toBe(true);
  });

  it('writes a default the property could not take from the code, such as one past its range or a choice', async () => {
    const source = script(`minutes = 50, tone = 'light', title`);
    const properties = {
      minutes: { type: 'number', label: 'Minutes', default: 8, min: 1, max: 10 },
      tone: {
        type: 'enum',
        label: 'Tone',
        default: 'dark',
        options: [
          { value: 'light', label: 'Light' },
          { value: 'dark', label: 'Dark' }
        ]
      },
      title: { type: 'string', label: 'Title', default: 'Hi' }
    };
    // Declaring from the code can take neither default, so it has nothing to say of them.
    expect(codePropsSync(rowsFromProperties(properties), (await codePropsTaken(source))!).defaults).toEqual([]);
    expect(await write(source, properties)).toBe(script(`minutes = 8, tone = 'dark', title`));
  });

  it('writes a negative number, and a number in place of one written negative', async () => {
    expect(
      await write(script('a = -5, b = - 2, title'), {
        a: { type: 'number', label: 'A', default: 3 },
        b: { type: 'number', label: 'B', default: -0.5 }
      })
    ).toBe(script('a = 3, b = -0.5, title'));
  });

  it('leaves what it cannot write as it is: another kind of value, one worked out, none written, or one with a comment inside', async () => {
    const source = script('a = 5, b = count * 2, c, d = - /* keep */ 2, e = [1], title = "x"');
    const properties = {
      a: { type: 'string', label: 'A', default: 'five' },
      b: { type: 'number', label: 'B', default: 3 },
      c: { type: 'number', label: 'C', default: 3 },
      d: { type: 'number', label: 'D', default: 3 },
      e: { type: 'list', label: 'E', fields: { x: { type: 'string', label: 'X' } }, default: [] },
      title: { type: 'string', label: 'Title', default: 'y' }
    };
    expect(await write(source, properties)).toBe(script('a = 5, b = count * 2, c, d = - /* keep */ 2, e = [1], title = "y"'));
    // Nothing to write at all.
    expect(await write(script('title = "y"'), { title: { type: 'string', label: 'Title', default: 'y' } })).toBeNull();
    // Only what it can write is offered, so the action never says it writes a default it leaves.
    const mixed = script("mode = 'light', limit = - /* keep */ 2, title");
    const rows = rowsFromProperties({
      mode: { type: 'string', label: 'Mode', default: 'dark' },
      limit: { type: 'number', label: 'Limit', default: 1 },
      title: { type: 'string', label: 'Title' }
    });
    expect(defaultsForCode(rows, (await codePropsTaken(mixed))!, mixed).map((d) => d.name)).toEqual(['mode']);
  });

  it('never writes a default the property itself refuses: past its range, not one of its choices, not a date', async () => {
    const source = script(`count = $bindable(5), tone = 'light', day = '2026-01-01', title`);
    const properties = {
      count: { type: 'number', label: 'Count', default: -1, min: 1, max: 10 },
      tone: {
        type: 'enum',
        label: 'Tone',
        default: 'loud',
        options: [
          { value: 'light', label: 'Light' },
          { value: 'dark', label: 'Dark' }
        ]
      },
      day: { type: 'string', label: 'Day', format: 'date', default: 'soon' },
      title: { type: 'string', label: 'Title' }
    };
    expect(await write(source, properties)).toBeNull();
    expect(await write(source, { ...properties, count: { ...properties.count, default: 10 } })).toBe(
      script(`count = $bindable(10), tone = 'light', day = '2026-01-01', title`)
    );
    // An icon's default is its name, written as text.
    expect(await write(script(`icon = 'star', title`), { icon: { type: 'icon', label: 'Icon', default: 'heart' } })).toBe(
      script(`icon = 'heart', title`)
    );
  });

  it('writes nothing while two properties share a code name, and keeps offsets apart from line endings', async () => {
    const source = script(`title = 'Hi'`);
    const rows = rowsFromProperties({ title: { type: 'string', label: 'Title', default: 'A' } });
    const taken = (await codePropsTaken(source))!;
    expect(defaultsForCode([...rows, { ...rows[0], key: 'other' }], taken, source)).toEqual([]);
    // Offsets are in the code the check read: with Windows line endings and a wide character before the literal.
    const crlf = `<script>\r\n\t// 😀\r\n\tlet { title = 'Hi' } = $props();\r\n</script>\r\n<p>{title}</p>\r\n`;
    const at = (await codePropsTaken(crlf))!.props[0].default!.at!;
    expect(crlf.slice(...at)).toBe("'Hi'");
    expect(writeDefaultsToCode(crlf, defaultsForCode(rows, (await codePropsTaken(crlf))!, crlf))).toBe(crlf.replace("'Hi'", "'A'"));
  });
});

describe('writing the properties the code never reads into its $props() (#5239)', () => {
  const write = async (source: string, properties: Record<string, unknown>) => {
    const taken = (await codePropsTaken(source))!;
    const rows = rowsFromProperties(properties);
    return writePropsToCode(source, rows, taken, codePropsSync(rows, taken).unread);
  };
  const page = (script: string) => `<script>\n${script}\n</script>\n<p>{title}</p>\n`;

  it('writes each unread property with its default, after the props taken, so the code then reads all of them', async () => {
    const source = page(`\tlet { title = 'Hi' } = $props();`);
    const properties = {
      title: { type: 'string', label: 'Title', default: 'Hi' },
      lead: { type: 'string', label: 'Lead', default: 'It’s "new" </script>' },
      count: { type: 'number', label: 'Count', default: 3 },
      open: { type: 'boolean', label: 'Open', default: true },
      tone: {
        type: 'enum',
        label: 'Tone',
        default: 'dark',
        options: [
          { value: 'light', label: 'Light' },
          { value: 'dark', label: 'Dark' }
        ]
      },
      photo: { type: 'image', label: 'Photo' }
    };
    const out = (await write(source, properties))!;
    expect(out.names).toEqual(['lead', 'count', 'open', 'tone', 'photo']);
    expect(out.code).toContain(
      `let { title = 'Hi', lead = 'It’s "new" <\\/script>', count = 3, open = true, tone = 'dark', photo } = $props();`
    );
    const taken = (await codePropsTaken(out.code))!;
    expect(codePropsSync(rowsFromProperties(properties), taken)).toMatchObject({ unread: [], add: [], defaults: [], manual: [] });
    expect(taken.props.map((p) => [p.name, p.default?.value])).toEqual(
      Object.entries(properties).map(([name, p]) => [name, (p as { default?: unknown }).default])
    );
  });

  it('writes one to a line in a destructuring that takes several, before any rest, and into an empty one', async () => {
    const props = { title: { type: 'string', label: 'Title' }, lead: { type: 'string', label: 'Lead', default: 'x' } };
    expect((await write(page(`\tlet {\n\t\ttitle,\n\t} = $props();`), props))!.code).toBe(
      page(`\tlet {\n\t\ttitle,\n\t\tlead = 'x',\n\t} = $props();`)
    );
    expect((await write(page(`\tlet {\n\t\ttitle,\n\t\t...rest\n\t} = $props();`), props))!.code).toBe(
      page(`\tlet {\n\t\ttitle,\n\t\tlead = 'x',\n\t\t...rest\n\t} = $props();`)
    );
    const two = { ...props, off: { type: 'boolean', label: 'Off', default: false } };
    expect((await write(page(`\tlet { title, ...rest } = $props();\n\tconsole.log(rest.x);`), two))!.code).toContain(
      `let { title, lead = 'x', off = false, ...rest } = $props();`
    );
    expect((await write(page(`\tlet {\n\t\ttitle,\n\t\t...rest\n\t} = $props();`), two))!.code).toBe(
      page(`\tlet {\n\t\ttitle,\n\t\tlead = 'x',\n\t\toff = false,\n\t\t...rest\n\t} = $props();`)
    );
    expect((await write(page(`\tlet {} = $props();`), props))!.code).toContain(`let { title, lead = 'x' } = $props();`);
    // Text defaults are quoted as the code quotes its own.
    expect((await write(page(`\tlet { title = "Hi" } = $props();`), props))!.code).toContain(
      `let { title = "Hi", lead = "x" } = $props();`
    );
  });

  it('keeps a comment with the prop it follows, and a trailing comma where the code writes one', async () => {
    const props = {
      title: { type: 'string', label: 'Title' },
      lead: { type: 'string', label: 'Lead', default: 'x' },
      n: { type: 'number', label: 'N', default: 2 }
    };
    expect((await write(page(`\tlet {\n\t\ttitle // the heading\n\t} = $props();`), props))!.code).toBe(
      page(`\tlet {\n\t\ttitle, // the heading\n\t\tlead = 'x',\n\t\tn = 2\n\t} = $props();`)
    );
    expect((await write(page(`\tlet {\n\t\ttitle /* heading */, /* end */\n\t} = $props();`), props))!.code).toBe(
      page(`\tlet {\n\t\ttitle /* heading */, /* end */\n\t\tlead = 'x',\n\t\tn = 2,\n\t} = $props();`)
    );
    expect((await write(page(`\tlet {\r\n\t\ttitle, /* the heading */\r\n\t} = $props();`), props))!.code).toBe(
      page(`\tlet {\r\n\t\ttitle, /* the heading */\r\n\t\tlead = 'x',\r\n\t\tn = 2,\r\n\t} = $props();`)
    );
  });

  it('writes a default the property refuses, or one that is not one plain value, as no default', async () => {
    const out = await write(page(`\tlet { title } = $props();`), {
      title: { type: 'string', label: 'Title' },
      count: { type: 'number', label: 'Count', default: 50, min: 1, max: 10 },
      day: { type: 'string', label: 'Day', format: 'date', default: 'soon' },
      icon: { type: 'icon', label: 'Icon', default: 'star' }
    });
    expect(out!.code).toContain(`let { title, count, day, icon = 'star' } = $props();`);
  });

  it('writes a name the markup reads that nothing declares, never one that would take a global’s place', async () => {
    const props = {
      title: { type: 'string', label: 'Title' },
      lead: { type: 'string', label: 'Lead' },
      fetch: { type: 'string', label: 'Fetch' }
    };
    const out = await write(`<script>\n\tlet { title } = $props();\n\tfetch('/x');\n</script>\n<p>{title}{lead}</p>\n`, props);
    expect(out!.names).toEqual(['lead']);
    expect(
      await write(`<script lang="ts">\n\tlet { title } = $props<{ title: string }>();\n</script>\n<p>{title}</p>\n`, props)
    ).toBeNull();
  });

  it('never writes a name that would change what the code already does (#5239 review)', async () => {
    const one = { title: { type: 'string', label: 'Title' } };
    const names = async (script: string, markup: string, props: Record<string, unknown>) =>
      (await write(`<script>\n${script}\n</script>\n${markup}\n`, { ...one, ...props }))?.names ?? [];
    // A rune or store read under the name: `$state` would become a store of the new prop.
    expect(
      await names(`\tlet { title } = $props();\n\tlet n = $state(0);`, '{title}{n}', { state: { type: 'string', label: 'State' } })
    ).toEqual([]);
    // A read before $props() that would fall in the new prop's dead zone.
    expect(
      await names(`\tconst had = typeof count !== 'undefined';\n\tlet { title } = $props();`, '{title}{had}', {
        count: { type: 'number', label: 'Count' }
      })
    ).toEqual([]);
    // A browser global the markup calls into, and names the markup binds.
    expect(
      await names(
        `\tlet { title } = $props();\n\tlet p = Promise.resolve(1);`,
        '<button onclick={() => location.reload()}>{title}</button>{#await p then got}{got}{/await}',
        {
          location: { type: 'string', label: 'Location' },
          got: { type: 'string', label: 'Got' }
        }
      )
    ).toEqual([]);
    // A global the markup hands on, a rune read only in the markup, and a name a let: directive binds.
    expect(
      await names(
        `\tlet { title } = $props();`,
        '{["1.5"].map(parseFloat).join(", ")}{$state.snapshot(title)}<Child let:got>{got}</Child>',
        {
          parseFloat: { type: 'string', label: 'Parse' },
          state: { type: 'string', label: 'State' },
          got: { type: 'string', label: 'Got' }
        }
      )
    ).toEqual([]);
    // A name the markup calls or reads into, global or not.
    expect(
      await names(`\tlet { title } = $props();`, '<button onclick={() => open("/help")}>{title}</button>{helper.x}{(shout)("x")}', {
        shout: { type: 'string', label: 'Shout' },
        open: { type: 'boolean', label: 'Open' },
        helper: { type: 'string', label: 'Helper' }
      })
    ).toEqual([]);
    // Through a cast around it.
    expect(
      (
        await write(
          `<script lang="ts">\n\tlet { title } = $props();\n</script>\n<button onclick={() => (open as any)('/help')}>{title}</button>\n`,
          { ...one, open: { type: 'boolean', label: 'Open' } }
        )
      )?.names ?? []
    ).toEqual([]);
    // A name handed to a function of the code's own is a plain value read, which a prop can give it.
    expect(
      await names(`\tlet { title } = $props();\n\tconst format = (v) => v;`, '{format(lead)}{title}', {
        lead: { type: 'string', label: 'Lead' }
      })
    ).toEqual(['lead']);
    // An import's exported name binds nothing, so a prop may have it.
    expect(
      await names(
        `\timport { writable as makeStore } from 'svelte/store';\n\tlet { title } = $props();\n\tconst s = makeStore(1);`,
        '{title}{$s}',
        {
          writable: { type: 'string', label: 'Writable' }
        }
      )
    ).toEqual(['writable']);
    // A module script's names.
    expect(
      (
        await write(`<script module>\n\tconst lead = 1;\n</script>\n<script>\n\tlet { title } = $props();\n</script>\n{title}{lead}\n`, {
          ...one,
          lead: { type: 'string', label: 'Lead' }
        })
      )?.names ?? []
    ).toEqual([]);
  });

  it('writes nothing where $props() is a store of the code’s own, or its type is given in a comment', async () => {
    const props = { title: { type: 'string', label: 'Title' }, lead: { type: 'string', label: 'Lead' } };
    expect(
      await write(
        page(`\timport { writable } from 'svelte/store';\n\tconst props = writable(() => ({ title: 'x' }));\n\tlet { title } = $props();`),
        props
      )
    ).toBeNull();
    expect(await write(page(`\t/** @type {{ title: string }} */\n\tlet { title } = $props();`), props)).toBeNull();
    expect(
      await write(
        page(`\t/**\n\t * @type {{ title: string }}\n\t */\n\t/* inputs */\n\t// more\n\t/* again */\n\tlet { title } = $props();`),
        props
      )
    ).toBeNull();
    // JSDoc quoted in a line comment types nothing.
    expect((await write(page(`\t// Example: /** @type {string} */\n\t/* inputs */\n\tlet { title } = $props();`), props))?.names).toEqual([
      'lead'
    ]);
    // A prop taken under the name `props` is no store, and a JSDoc type on another declaration is not this one's.
    expect((await write(page(`\tlet { title, data: props } = $props();\n\tconsole.log(props);`), props))?.names).toEqual(['lead']);
    expect(
      (
        await write(
          page(`\t/** @type {string} */\n\tconst a = 'x';\n\t/* the inputs */\n\tlet { title } = $props();\n\tconsole.log(a);`),
          props
        )
      )?.names
    ).toEqual(['lead']);
  });

  it('writes nothing where the props are not taken once by destructuring, or a name is already declared', async () => {
    const props = { title: { type: 'string', label: 'Title' }, lead: { type: 'string', label: 'Lead' } };
    expect(await write(page(`\tlet props = $props();\n\tconst title = props.title;`), props)).toBeNull();
    expect(await write(page(`\tlet { title } = $props();\n\tlet { lead } = $props();\n\tconsole.log(lead);`), props)).toBeNull();
    expect(
      await write(`<script lang="ts">\n\tlet { title }: { title: string } = $props();\n</script>\n<p>{title}</p>\n`, props)
    ).toBeNull();
    expect(await write(page(`\tlet { title } = $props();\n\tconst lead = 'mine';`), props)).toBeNull();
    // Only the names it can write are written.
    const out = await write(page(`\tlet { title } = $props();\n\tfunction lead() {}`), {
      ...props,
      body: { type: 'string', label: 'Body' }
    });
    expect(out?.names).toEqual(['body']);
    // Nothing while two properties share a code name.
    const taken = (await codePropsTaken(page(`\tlet { title } = $props();`)))!;
    const rows = rowsFromProperties(props);
    expect(writePropsToCode(page(`\tlet { title } = $props();`), [...rows, { ...rows[1], key: 'other' }], taken, ['lead'])).toBeNull();
  });
});

describe('the defaults edited and not saved yet, for the preview (#3152)', () => {
  const saved = {
    minutes: { type: 'number', label: 'Minutes', default: 5 },
    title: { type: 'string', label: 'Title', default: 'Hi' },
    tone: { type: 'string', label: 'Tone' }
  };
  const edit = (rows: SchemaRow[], name: string, change: Partial<SchemaRow>) =>
    rows.map((r) => (r.name === name ? { ...r, ...change } : r));

  it('lists the defaults edited of the properties saved, by name', () => {
    let rows = rowsFromProperties(saved);
    expect(unsavedDefaults(rows, saved)).toEqual({});
    rows = edit(rows, 'minutes', { schema: { ...saved.minutes, default: 8 } });
    rows = edit(rows, 'tone', { schema: { ...saved.tone, default: 'dark' } });
    expect(unsavedDefaults(rows, saved)).toEqual({ minutes: 8, tone: 'dark' });
  });

  it('leaves out a property renamed, retyped, new, or with its default cleared', () => {
    let rows = rowsFromProperties(saved);
    rows = edit(rows, 'minutes', { name: 'mins', schema: { ...saved.minutes, default: 8 } });
    rows = edit(rows, 'title', { schema: { type: 'number', label: 'Title', default: 3 } });
    rows = [
      ...rows.map((r) => (r.name === 'tone' ? { ...r, schema: { type: 'string', label: 'Tone', default: undefined } } : r)),
      { key: 'new', name: 'extra', schema: { type: 'string', label: 'Extra', default: 'x' } }
    ];
    expect(unsavedDefaults(rows, saved)).toEqual({});
    // A list's default, laid out against fields that may be renamed, and rich text's, wait for the save.
    const lists = {
      cards: { type: 'list', label: 'Cards', fields: { title: { type: 'string', label: 'Title' } }, default: [{ title: 'A' }] },
      body: { type: 'richtext', label: 'Body', default: 'Old' }
    };
    const listRows = rowsFromProperties(lists).map((r) =>
      r.name === 'body'
        ? { ...r, schema: { ...r.schema, default: 'New' } }
        : { ...r, fields: r.fields!.map((f) => ({ ...f, name: 'heading' })) }
    );
    expect(unsavedDefaults(listRows, lists)).toEqual({});
  });

  it('keeps a default edited together with the property’s label or range', () => {
    const ranged = {
      minutes: { type: 'number', label: 'Minutes', default: 5, max: 10 },
      title: { type: 'string', label: 'Title', default: 'Old' }
    };
    let rows = rowsFromProperties(ranged);
    rows = edit(rows, 'minutes', { schema: { ...ranged.minutes, max: 60, default: 50 } });
    rows = edit(rows, 'title', { schema: { ...ranged.title, label: 'Heading', default: 'New' } });
    expect(unsavedDefaults(rows, ranged)).toEqual({ minutes: 50, title: 'New' });
  });

  it('previews only the defaults the saved properties take, each on its own', () => {
    const { state } = applyOperations(createStarterState('blank', 'Test', false), [
      { type: 'component.createCode', name: 'Timer', source: '<p>Hi</p>\n' }
    ]);
    const def = Object.values(state.components).find((d) => d.name === 'Timer')!;
    def.properties = normalizeProperties(
      {
        minutes: { type: 'number', label: 'Minutes', default: 5, max: 10 },
        title: { type: 'string', label: 'Title', default: 'Old' },
        tone: { type: 'enum', label: 'Tone', default: 'light', options: [{ value: 'light', label: 'Light' }] }
      },
      state
    );
    // A number past the saved range and a choice the saved property lacks wait for the save; the title shows now.
    expect(previewDefaults(def, state, { minutes: 50, title: 'New', tone: 'dark', gone: 1 })).toEqual({ title: 'New' });
    expect(previewDefaults(def, state, { minutes: 8, title: 'Old' })).toEqual({ minutes: 8 });
    expect(previewDefaults(def, state, { title: 'Old' })).toBeNull();
    expect(previewDefaults(def, state, undefined)).toBeNull();
  });
});

describe('a choice’s options as rows (#4532)', () => {
  const choice = () =>
    rowsFromProperties({
      size: {
        type: 'enum',
        label: 'Size',
        options: [
          { value: 's', label: 'Small' },
          { value: '', label: 'None' },
          { value: 'a|b', label: 'Either' }
        ],
        default: 's'
      }
    })[0];
  const edit = (row: SchemaRow, i: number, patch: Partial<OptionRow>) =>
    withOptions(
      row,
      optionRows(row).map((o, j) => (j === i ? { ...o, ...patch } : o))
    );

  it('keeps every value while labels change, an empty one and one with a bar included', () => {
    const row = edit(edit(edit(choice(), 0, { label: 'Tiny' }), 1, { label: 'Nothing' }), 2, { label: 'Both' });
    expect(row.drafts).toBeUndefined();
    expect(row.schema.options).toEqual([
      { value: 's', label: 'Tiny' },
      { value: '', label: 'Nothing' },
      { value: 'a|b', label: 'Both' }
    ]);
    expect(row.schema.default).toBe('s');
  });

  it('keeps the default on its option through a move and a new value, and takes the first when it goes', () => {
    let row = withOptions(choice(), movedList(optionRows(choice()), 0, 2));
    expect(row.schema.default).toBe('s');
    row = edit(row, 2, { value: 'small' });
    expect(row.schema.default).toBe('small');
    row = withOptions(row, optionRows(row).slice(0, 2));
    expect(row.schema.default).toBe('');
  });

  it('keeps a newly made choice’s default on its option when the options move', () => {
    const made = retype(rowsFromProperties({ p: { type: 'string', label: 'P' } })[0], 'enum');
    const moved = withOptions(made, movedList(optionRows(made), 1, 0));
    expect((moved.schema.options as Array<{ value: string }>).map((o) => o.value)).toEqual(['two', 'one']);
    expect(moved.schema.default).toBe('one');
  });

  it('judges several choices by the spacing and case the engine saves them with', () => {
    expect(optionText('choices', '  New   York ')).toBe('New York');
    expect(optionText('enum', ' a  b ')).toBe('a  b');
    const two = [
      { key: 'a', label: 'Gold', value: 'Gold' },
      { key: 'b', label: 'Silver', value: 'gold' }
    ];
    expect(optionProblem('choices', two)).toMatchObject({ index: 1, field: 'value' });
    expect(optionProblem('enum', two)).toBeNull();
  });

  it('never cuts a value through a character that takes two units', () => {
    expect(optionValueFrom('enum', `${'a'.repeat(59)}𝒳`, [])).toBe('a'.repeat(59));
  });

  it('holds a set the schema cannot take, and follows the default through it once it is fixed', () => {
    const held = edit(choice(), 0, { value: 'a|b' });
    expect(held.drafts?.options.message).toBe('“a|b” is used twice. Each option needs its own value.');
    expect(held.schema).toEqual(choice().schema);
    expect(schemaProblems([held])).toHaveLength(1);
    expect(propertiesFromRows([held])).not.toEqual(propertiesFromRows([choice()]));
    const fixed = edit(held, 0, { value: 'mini' });
    expect(fixed.drafts).toBeUndefined();
    expect(fixed.schema.default).toBe('mini');
  });

  it('is unchanged once a moved option is moved back', () => {
    const row = choice();
    const there = withOptions(row, movedList(optionRows(row), 0, 1));
    const back = withOptions(there, movedList(optionRows(there), 1, 0));
    expect(JSON.stringify(propertiesFromRows([back]))).toBe(JSON.stringify(propertiesFromRows([row])));
  });

  it('keeps several choices, and their ids, where the engine saves them', () => {
    const state = createStarterState('blank', 'Blank', false);
    const list = retype(rowsFromProperties({ items: { type: 'string', label: 'Items' } })[0], 'list');
    const several = retype(list.fields![0], 'choices');
    const added = withOptions(several, [...optionRows(several), newOption('choices', optionRows(several))]);
    const saved = normalizeProperties(propertiesFromRows([setItemField(list, 0, added)]), state);
    const row = rowsFromProperties(saved)[0].fields![0];
    const ids = (row.schema.default as Array<{ id: string }>).map((o) => o.id);
    expect(new Set(ids.filter(Boolean)).size).toBe(3);
    expect(optionRows(row).map((o) => o.value)).toEqual(['one', 'two', 'Choice 3']);
    const moved = withOptions(row, movedList(optionRows(row), 2, 0));
    expect((moved.schema.default as Array<{ id: string }>).map((o) => o.id)).toEqual([ids[2], ids[0], ids[1]]);
    expect(optionProblem('choices', [{ key: 'a', label: '', value: 'x' }])?.message).toBe('Each choice needs a label.');
  });

  it('names a new option apart from the others, and makes values from labels', () => {
    const rows = optionRows(choice());
    expect(newOption('enum', rows)).toMatchObject({ label: 'Option 4', value: 'option-4' });
    expect(newOption('enum', [{ key: 'a', label: 'Option 2', value: 'x' }])).toMatchObject({ label: 'Option 3', value: 'option-3' });
    expect(optionValueFrom('enum', 'Extra large!', [])).toBe('extra-large');
    expect(optionValueFrom('enum', 'Small', ['small'])).toBe('small-2');
    expect(optionValueFrom('enum', '—', [])).toBeNull();
    expect(optionValueFrom('enum', 'Small', ['small', 'small-2'])).toBe('small-3');
    // Several choices' values are one whatever their case, so neither a new one nor a renamed one repeats it so.
    const shouted = [{ key: 'a', label: 'Loud', value: 'CHOICE 2' }];
    expect(newOption('choices', shouted)).toMatchObject({ label: 'Choice 3', value: 'Choice 3' });
    expect(optionValueFrom('choices', 'Gold', ['GOLD'])).toBe('Gold-2');
  });
});
