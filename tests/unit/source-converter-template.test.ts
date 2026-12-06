/**
 * The converter.mjs a new script starts from (#3049): it names the collection's own fields under `values` by their
 * exact keys, with each kind read the way it is synced, its groupings under `terms`, and its text under `body` only
 * while its entries have text of their own. It runs as it is, and every line it leaves commented out runs too.
 */
import { describe, expect, it } from 'vitest';
import type { CollectionDoc } from '@shared/types';
import { converterFields, converterGroupings, converterTemplate, namesFetchAll } from '../../src/renderer/src/lib/sources';
import { converterProblems, runConverter } from '../../src/main/sources/converter';
import { shapeConverted } from '../../src/main/sources/mapping';
import { recordProblem } from '../../src/main/sources/protocol';

const FIELDS = {
  treatmentId: { type: 'string', label: 'Treatment ID', default: '' },
  prepNotes: { type: 'richtext', label: 'Prep notes', default: [] },
  photo: { type: 'image', label: 'Photo', default: null },
  startsOn: { type: 'date', label: 'Starts on', default: '' },
  level: {
    type: 'enum',
    label: 'Level',
    default: 'easy',
    options: [
      { value: 'easy', label: 'Easy' },
      { value: 'hard', label: 'Hard' }
    ]
  },
  // A key a converter may not name as a property: still given, as data.
  process: { type: 'string', label: 'Process\nsteps', default: '' },
  steps: {
    type: 'list',
    label: 'Steps',
    itemLabel: 'Step',
    default: [],
    fields: { label: { type: 'string', label: 'Label', default: '' }, picture: { type: 'image', label: 'Picture', default: null } }
  },
  related: { type: 'reference', label: 'Related', collection: 'team', default: [] },
  photos: { type: 'gallery', label: 'Photos', default: [] },
  // A list and a cell named by keys a converter may not name as properties.
  exports: {
    type: 'list',
    label: 'Exports',
    itemLabel: 'Export',
    default: [],
    fields: { constructor: { type: 'string', label: 'Maker', default: '' } }
  }
};

const collection = (over: Partial<CollectionDoc>): CollectionDoc =>
  ({ id: 'treatments', name: 'Treatments', kind: 'structured', taxonomies: {}, fields: FIELDS, ...over }) as unknown as CollectionDoc;

const editorial = collection({
  kind: 'editorial',
  taxonomies: { 'service-type': { label: 'Service type', terms: { facial: { label: 'Facial' } } } } as CollectionDoc['taxonomies']
});
const structured = collection({ hasBody: false });

/** The starter with every line it leaves commented out written in: the script an author gets by uncommenting it all. */
const uncommented = (code: string) => code.replace(/^( {4})\/\/ (?!The key that names)/gm, '$1');

const RECORD = {
  id: 7,
  title: 'Peel',
  slug: 'peel',
  createdAt: '2026-11-02T10:00:00Z',
  image: { url: 'https://cdn.example/peel.jpg', alt: 'A peel' },
  treatmentId: 'T-7',
  prepNotes: '<p>Arrive early.</p>',
  // A picture given as its address alone.
  photo: 'https://cdn.example/photo.jpg',
  startsOn: '2026-12-01',
  level: 'hard',
  process: 'Three steps',
  // A cell the record has nothing for is left to its default.
  steps: [
    { label: 'Cleanse', picture: { url: 'https://cdn.example/s1.jpg' } },
    { label: null, picture: 'https://cdn.example/s2.jpg' }
  ],
  exports: [{ constructor: 'Acme' }],
  'service-type': ['facial'],
  content: '<p>The treatment.</p>'
};

const kinds = {
  treatmentId: 'string',
  prepNotes: 'richtext',
  photo: 'image',
  startsOn: 'date',
  level: 'enum',
  process: 'string',
  steps: { type: 'list', cells: { label: 'string', picture: 'image' } },
  exports: { type: 'list', cells: { constructor: 'string' } },
  related: 'reference',
  photos: 'gallery'
} as const;

/** What the converter gives for RECORD, shaped and checked as a sync does. */
async function converted(code: string, record: Record<string, unknown> = RECORD): Promise<Record<string, unknown>> {
  // Every text read as a section heading: one a rich text field cannot hold.
  const out = await runConverter(code, { richText: (_kind, text) => [{ type: 'h2', spans: [{ text }] }] }, async () => [record]);
  const [r] = (out.records as unknown[]).map((x) => shapeConverted(x, kinds as never)) as Array<Record<string, unknown>>;
  expect(recordProblem(r, kinds as never)).toBeNull();
  return r;
}

describe('a new converter’s starter script (#3049)', () => {
  it('names an editorial collection’s fields, groupings and text, and runs as it is and uncommented', async () => {
    const code = converterTemplate(editorial);
    expect(code).toContain('    // body: helpers.richText.fromHtml(item.content),');
    expect(code).toContain('    //   treatmentId: item.treatmentId, // Treatment ID (text)');
    expect(code).toContain('    //   prepNotes: helpers.richText.fromHtml(item.prepNotes), // Prep notes (rich text)');
    expect(code).toContain('    //   photo: helpers.image(item.photo?.url ?? item.photo, { alt: item.photo?.alt }), // Photo (picture)');
    expect(code).toContain('    //   startsOn: helpers.date(item.startsOn), // Starts on (date)');
    expect(code).toContain('    //   level: item.level, // Level (choice: "easy", "hard")');
    expect(code).toContain(
      '    //     picture: helpers.image(row.picture?.url ?? row.picture, { alt: row.picture?.alt }), // Picture (picture)'
    );
    expect(code).toContain('    //   "service-type": item["service-type"], // Service type: a list of term IDs');
    // A label's line break never ends its comment.
    expect(code).toContain('// Process steps (text)');
    // A field a sync never fills is not offered.
    expect(code).not.toMatch(/related|photos:/);
    expect(code).toMatch(/fetchAll\(helpers\)/);
    expect(converterProblems(code)).toEqual([]);
    expect(await converted(code)).toEqual({ externalId: '7', title: 'Peel' });

    const all = uncommented(code);
    expect(all).not.toMatch(/^ {4}\/\/ (values|terms|body|slug)/m);
    expect(converterProblems(all)).toEqual([]);
    const r = await converted(all);
    expect(r).toMatchObject({
      externalId: '7',
      title: 'Peel',
      slug: 'peel',
      publishedAt: '2026-11-02',
      featuredImage: { $image: { url: 'https://cdn.example/peel.jpg', alt: 'A peel' } },
      terms: { 'service-type': ['facial'] },
      body: [{ type: 'h2', spans: [{ text: '<p>The treatment.</p>' }] }],
      values: {
        treatmentId: 'T-7',
        // A field's text steps its section heading down, as a mapping's does; the entry's own text keeps it.
        prepNotes: [{ type: 'h3', spans: [{ text: '<p>Arrive early.</p>' }] }],
        photo: { $image: { url: 'https://cdn.example/photo.jpg' } },
        startsOn: '2026-12-01',
        level: 'hard',
        process: 'Three steps',
        steps: [
          expect.objectContaining({ label: 'Cleanse', picture: { $image: { url: 'https://cdn.example/s1.jpg' } } }),
          expect.objectContaining({ picture: { $image: { url: 'https://cdn.example/s2.jpg' } } })
        ],
        exports: [expect.objectContaining({ constructor: 'Acme' })]
      }
    });
  });

  it('gives a structured collection whose entries have no text no body, and no terms without groupings', async () => {
    const code = converterTemplate(structured);
    expect(code).not.toMatch(/body:/);
    expect(code).not.toMatch(/terms:/);
    expect(code).toContain('    //   treatmentId: item.treatmentId, // Treatment ID (text)');
    const all = uncommented(code);
    expect(converterProblems(all)).toEqual([]);
    const r = await converted(all);
    expect(r).not.toHaveProperty('body');
    expect(r).toMatchObject({ values: { treatmentId: 'T-7', process: 'Three steps' } });
    expect((r.values as { steps: unknown[] }).steps[1]).not.toHaveProperty('label');
    // No list there (the false WordPress gives a repeater with no rows) is no rows, never a script that stops.
    expect(await converted(all, { ...RECORD, steps: false, exports: null })).toMatchObject({ values: { steps: [], exports: [] } });
  });

  it('names a choice’s options exactly, and only the first few of a long list', () => {
    const options = Array.from({ length: 50 }, (_, i) => ({ value: i === 0 ? 'needs  review' : `option ${i}`, label: `Option ${i}` }));
    const code = converterTemplate(
      collection({ fields: { state: { type: 'enum', label: 'State', default: 'option 1', options } } as never })
    );
    expect(code).toContain(
      '    //   state: item.state, // State (choice: "needs  review", "option 1", "option 2", "option 3", "option 4", "option 5", "option 6", "option 7", and 42 more)'
    );
  });

  it('gives a collection with no fields no values', () => {
    const code = converterTemplate(collection({ fields: {} }));
    expect(code).not.toMatch(/values:/);
    expect(converterProblems(code)).toEqual([]);
  });

  it('lists the fields and groupings by the keys a script names them by', () => {
    expect(converterFields(editorial).map((f) => [f.key, f.label, f.type, f.unsynced ?? ''])).toEqual([
      ['treatmentId', 'Treatment ID', 'string', ''],
      ['prepNotes', 'Prep notes', 'richtext', ''],
      ['photo', 'Photo', 'image', ''],
      ['startsOn', 'Starts on', 'date', ''],
      ['level', 'Level', 'enum', ''],
      ['process', 'Process\nsteps', 'string', ''],
      ['steps', 'Steps', 'list', ''],
      ['related', 'Related', 'reference', 'A sync doesn’t fill in links to other entries.'],
      ['photos', 'Photos', 'gallery', 'A sync doesn’t bring a gallery’s photos in.'],
      ['exports', 'Exports', 'list', '']
    ]);
    expect(converterFields(editorial).find((f) => f.key === 'steps')?.cells).toEqual([
      { key: 'label', label: 'Label', type: 'string' },
      { key: 'picture', label: 'Picture', type: 'image' }
    ]);
    expect(converterGroupings(editorial)).toEqual([{ key: 'service-type', label: 'Service type', termIds: ['facial'] }]);
  });
});

describe('whether a script reads its own records', () => {
  it('counts fetchAll in its code, never in its comments', () => {
    expect(namesFetchAll(converterTemplate(editorial))).toBe(false);
    expect(namesFetchAll('/* fetchAll */\nexport function convert(items) { return items; }')).toBe(false);
    expect(
      namesFetchAll(
        'export async function fetchAll(helpers) { return helpers.fetchJson("https://api.example/a"); } // fetchAll\nexport function convert(items) { return items; }'
      )
    ).toBe(true);
    expect(namesFetchAll('const u = "https://api.example"; export async function fetchAll() { return []; }')).toBe(true);
  });
});
