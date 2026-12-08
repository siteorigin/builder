import { describe, expect, it } from 'vitest';
import { calibratedMs } from './helpers/calibrated-ms';
import {
  BRIEF_SCHEMA,
  briefProjection,
  checkBriefDigest,
  computeBaseDigest,
  COPY_FIELD_SCHEMA,
  issueBrief,
  submissionProblem,
  SUBMISSION_BODY_SCHEMA,
  type Brief,
  type SubmissionBody
} from '@shared/editorial/briefs';
import { canonicalJson, newId, readCanonicalJson, utf8 } from '@shared/editorial/bytes';
import {
  FIELD_DESCRIPTOR_SCHEMA,
  fieldEmpty,
  fieldValueSchema,
  LINK_SCHEMA,
  PROJECT_KEY_SCHEMA,
  RICH_TEXT_SCHEMA
} from '@shared/editorial/content';
import { isRichBlock } from '@shared/richtext';
import { emptyDraft, entryBody, entryBrief, makeWorld } from './editorial-fixtures';

type EntrySubmission = Extract<SubmissionBody, { target: 'entry' }>;
const manifestFor = (body: SubmissionBody) =>
  body.attachments.map((a) => ({
    attachmentId: a.attachmentId,
    plainBytes: a.bytes,
    totalChunks: 1,
    cipherBytes: a.bytes + 16,
    cipherDigest: ''
  }));

describe('base digests', () => {
  it('cover what the writer starts from, salted per brief, and not the brief’s wording', async () => {
    const brief = await entryBrief();
    expect(await checkBriefDigest(brief)).toBe(true);
    expect(await checkBriefDigest({ ...brief, instructions: 'Other words' })).toBe(true);
    if (brief.target !== 'entry') throw new Error('entry brief');
    // The offers are not what the writer starts from: offering another credit or field leaves the base as it was.
    expect(await checkBriefDigest({ ...brief, credits: [{ credit: 'Someone' }], fields: brief.fields.slice(1) })).toBe(true);
    expect(await checkBriefDigest({ ...brief, snapshot: { ...brief.snapshot, title: 'Changed' } })).toBe(false);
    expect(await checkBriefDigest({ ...brief, snapshot: { ...brief.snapshot, values: { rating: 3 } } })).toBe(false);
    expect(await checkBriefDigest({ ...brief, mode: 'assigned', entryId: 'en_abcd1234' })).toBe(false);
    // The same content issued twice has two digests.
    const again = await entryBrief(brief.assignmentId);
    expect(again.baseDigest).not.toBe(brief.baseDigest);
    expect(await computeBaseDigest(brief.baseSalt, 'entry', briefProjection(brief))).toBe(brief.baseDigest);
    expect(await computeBaseDigest(brief.baseSalt, 'document-page', briefProjection(brief))).not.toBe(brief.baseDigest);
  });

  it('are issued for prose pages and page-copy worksheets alike', async () => {
    const page = await issueBrief({
      v: 1,
      assignmentId: newId(),
      target: 'document-page',
      title: 'Privacy policy',
      instructions: 'Plain English.',
      mode: 'assigned',
      pageId: 'pg_privacy',
      snapshot: {
        title: 'Privacy',
        routeHint: '/privacy-policy',
        seo: { title: 'Privacy', description: '' },
        regions: [{ regionId: 'body', label: 'Policy text', blocks: [{ type: 'p', spans: [{ text: 'We keep little.' }] }] }]
      }
    });
    const copy = await issueBrief({
      v: 1,
      assignmentId: newId(),
      target: 'page-copy',
      title: 'Home page copy',
      instructions: '',
      pageId: 'pg_home',
      pageTitle: 'Home',
      sections: [
        {
          sectionId: 'hero',
          label: 'Hero',
          fields: [
            { fieldId: 'f1', kind: 'text', label: 'Heading', value: 'Welcome', locator: { at: 'prop', nodeId: 'n1', prop: 'heading' } },
            {
              fieldId: 'f2',
              kind: 'image',
              label: 'Photo',
              value: { source: { assetId: 'as_hero' }, alt: 'Hall' },
              locator: { at: 'prop', nodeId: 'n1', prop: 'image' }
            }
          ]
        },
        {
          sectionId: 'prices',
          label: 'Prices',
          fields: [
            {
              fieldId: 'f3',
              kind: 'cell',
              label: 'Adult',
              value: [{ text: '$10' }],
              locator: { at: 'table-cell', nodeId: 'n2', prop: 'table', rowId: 'r1', columnId: 'c2' }
            },
            {
              fieldId: 'f4',
              kind: 'text',
              label: 'Column',
              value: 'Price',
              locator: { at: 'table-column', nodeId: 'n2', prop: 'table', columnId: 'c2' }
            },
            {
              fieldId: 'f5',
              kind: 'text',
              label: 'Item',
              value: 'Tour',
              locator: { at: 'list-item', nodeId: 'n3', prop: 'items', itemId: 'i1', field: 'title' }
            },
            { fieldId: 'f6', kind: 'text', label: 'Search title', value: '', locator: { at: 'page', field: 'seoTitle' } }
          ]
        }
      ]
    });
    expect(await checkBriefDigest(page)).toBe(true);
    expect(await checkBriefDigest(copy)).toBe(true);
    // Each digest covers its page's content and places, not the labels the brief shows them under.
    if (page.target !== 'document-page' || copy.target !== 'page-copy') throw new Error('targets');
    const region = page.snapshot.regions[0];
    const withRegion = (r: typeof region) => ({ ...page, snapshot: { ...page.snapshot, regions: [r] } });
    expect(await checkBriefDigest(withRegion({ ...region, label: 'Renamed' }))).toBe(true);
    expect(await checkBriefDigest(withRegion({ ...region, blocks: [] }))).toBe(false);
    expect(await checkBriefDigest({ ...page, snapshot: { ...page.snapshot, routeHint: '/privacy' } })).toBe(false);
    const [hero, prices] = copy.sections;
    const withField = (f: (typeof hero.fields)[number]) => ({ ...copy, sections: [{ ...hero, fields: [f, hero.fields[1]] }, prices] });
    expect(await checkBriefDigest(withField({ ...hero.fields[0], label: 'Title' }))).toBe(true);
    expect(await checkBriefDigest(withField({ ...hero.fields[0], value: 'Hello' }))).toBe(false);
    expect(await checkBriefDigest(withField({ ...hero.fields[0], locator: { at: 'prop', nodeId: 'n1', prop: 'title' } }))).toBe(false);
    const body = (draft: unknown, brief: Brief) =>
      SUBMISSION_BODY_SCHEMA.parse({
        v: 1,
        target: brief.target,
        assignmentId: brief.assignmentId,
        baseDigest: brief.baseDigest,
        attachments: [],
        draft
      });
    const pageDraft = {
      title: 'Privacy',
      routeHint: '/privacy',
      seo: { title: 'Privacy', description: 'How we use data' },
      regions: [{ regionId: 'body', blocks: [] }]
    };
    expect(submissionProblem(page, body(pageDraft, page), [])).toBeNull();
    expect(submissionProblem(page, body({ ...pageDraft, regions: [{ regionId: 'sidebar', blocks: [] }] }, page), [])).toMatch(/region/);
    const changes = [
      { fieldId: 'f1', value: 'Hello' },
      { fieldId: 'f3', value: [{ text: '$12', strong: true }] },
      { fieldId: 'f2', value: { source: { assetId: 'as_hero' }, alt: 'The hall' } }
    ];
    expect(submissionProblem(copy, body({ changes }, copy), [])).toBeNull();
    expect(submissionProblem(copy, body({ changes: [{ fieldId: 'f9', value: 'x' }] }, copy), [])).toMatch(/no field/);
    expect(submissionProblem(copy, body({ changes: [{ fieldId: 'f3', value: 'plain text for a cell' }] }, copy), [])).toMatch(/f3/);
    expect(
      submissionProblem(copy, body({ changes: [{ fieldId: 'f2', value: { source: { assetId: 'as_other' }, alt: '' } }] }, copy), [])
    ).toMatch(/shows/);
    expect(() => body({ changes: [changes[0], changes[0]] }, copy)).toThrow();
    // A page's prose may place only pictures the brief shows, and the regions it names.
    const placed = (assetId: string) => ({
      ...pageDraft,
      regions: [{ regionId: 'body', blocks: [{ type: 'image', image: { source: { assetId }, alt: 'A' } }] }]
    });
    expect(submissionProblem(page, body(placed('as_hero'), page), [])).toMatch(/shows/);
    // Two fields of a worksheet never name one place.
    const sameplace = structuredClone(copy);
    sameplace.sections[1].fields[2].locator = sameplace.sections[1].fields[1].locator;
    expect(BRIEF_SCHEMA.safeParse(sameplace).success).toBe(false);
  });

  it('take the digest over the brief as parsed, and refuse a starting entry its own brief would not accept', async () => {
    const base = await entryBrief();
    if (base.target !== 'entry') throw new Error('entry brief');
    const { baseSalt: _salt, baseDigest: _digest, ...input } = base;
    // A member named __proto__ is never part of what is signed or sealed: read, it is refused; in a brief being issued,
    // the schema drops it before the digest is taken, so the brief still checks against its own digest.
    const poisoned = { ...input, snapshot: { ...input.snapshot, values: JSON.parse('{"__proto__":{"x":1},"rating":3}') } };
    const issued = await issueBrief(poisoned);
    if (issued.target !== 'entry') throw new Error('entry brief');
    expect(Object.keys(issued.snapshot.values)).toEqual(['rating']);
    expect(await checkBriefDigest(issued)).toBe(true);
    expect(readCanonicalJson(utf8('{"__proto__":{"x":1}}'), 100)).toBeNull();
    expect(() => canonicalJson(JSON.parse('{"__proto__":1}'))).toThrow();
    // The starting entry is a draft of its own brief, but for required fields left empty.
    const starting = (values: Record<string, unknown>) => issueBrief({ ...input, snapshot: { ...emptyDraft(), values } });
    expect(await starting({ rating: 3 })).toBeTruthy();
    await expect(starting({ rating: 9 })).rejects.toThrow(/rating/);
    await expect(starting({ secret: 'x' })).rejects.toThrow(/no field/);
    await expect(issueBrief({ ...input, snapshot: { ...emptyDraft(), credits: [{ credit: 'Nobody offered' }] } })).rejects.toThrow(
      /credit/
    );
    await expect(
      issueBrief({ ...input, snapshot: { ...emptyDraft(), featuredImage: { source: { attachmentId: newId() }, alt: '' } } })
    ).rejects.toThrow(/library pictures/);
  });
});

describe('page-copy fields', () => {
  it('hold only the kinds their place holds, and a current value of their kind', () => {
    const field = { fieldId: 'f', label: 'L', value: 'x' };
    expect(
      COPY_FIELD_SCHEMA.safeParse({ ...field, kind: 'text', locator: { at: 'table-column', nodeId: 'n', prop: 't', columnId: 'c' } })
        .success
    ).toBe(true);
    // Each value here is a good one of its kind: only the place refuses the kind.
    const cell = { at: 'table-cell', nodeId: 'n', prop: 't', rowId: 'r', columnId: 'c' };
    const image = { source: null, alt: '' };
    expect(
      COPY_FIELD_SCHEMA.safeParse({ ...field, kind: 'image', value: image, locator: { at: 'prop', nodeId: 'n', prop: 'p' } }).success
    ).toBe(true);
    expect(COPY_FIELD_SCHEMA.safeParse({ ...field, kind: 'image', value: image, locator: cell }).success).toBe(false);
    expect(COPY_FIELD_SCHEMA.safeParse({ ...field, kind: 'richtext', value: [], locator: { at: 'node', nodeId: 'n' } }).success).toBe(true);
    expect(
      COPY_FIELD_SCHEMA.safeParse({ ...field, kind: 'richtext', value: [], locator: { at: 'page', field: 'description' } }).success
    ).toBe(false);
    expect(
      COPY_FIELD_SCHEMA.safeParse({
        ...field,
        kind: 'cell',
        value: 'x',
        locator: { at: 'table-cell', nodeId: 'n', prop: 't', rowId: 'r', columnId: 'c' }
      }).success
    ).toBe(false);
    expect(COPY_FIELD_SCHEMA.safeParse({ ...field, kind: 'text', locator: { at: 'page', field: 'slug' } }).success).toBe(false);
  });
});

describe('entry submissions against their brief', () => {
  it('pass when every value is one the brief offered', async () => {
    const world = await makeWorld();
    const body = entryBody(world, [{ attachmentId: newId(), kind: 'png', bytes: 10 }]);
    expect(submissionProblem(world.brief, body, manifestFor(body))).toBeNull();
  });

  it('refuse what the brief did not offer, field by field', async () => {
    const world = await makeWorld();
    const id = newId();
    const valid = entryBody(world, [{ attachmentId: id, kind: 'png', bytes: 10 }]) as EntrySubmission;
    const values = (b: EntrySubmission) => b.draft.values as Record<string, unknown>;
    // Each case changes one thing. Most are the brief's to refuse (the body parses); a few, the schema's.
    const cases: Array<[string, (b: EntrySubmission) => void, RegExp, 'schema'?]> = [
      ['an unoffered author', (b) => (b.draft.credits = [{ authorId: 'mallory' }]), /credit/],
      ['an unoffered literal credit', (b) => (b.draft.credits = [{ credit: 'Someone Else' }]), /credit/],
      ['a credit twice', (b) => (b.draft.credits = [{ authorId: 'jane' }, { authorId: 'jane' }]), /twice/],
      ['a term of another taxonomy', (b) => (b.draft.terms = { categories: ['spring'] }), /term/],
      ['a term twice', (b) => (b.draft.terms = { categories: ['news', 'news'] }), /twice/],
      ['an unoffered taxonomy', (b) => (b.draft.terms = { ...b.draft.terms, formats: ['video'] }), /taxonomy/],
      ['an unoffered field', (b) => (values(b).secret = 'x'), /no field/],
      ['a required field left out', (b) => delete values(b).subtitle, /subtitle.*required/],
      ['a required field left blank', (b) => (values(b).subtitle = '   '), /subtitle.*required/],
      ['a number out of range', (b) => (values(b).rating = 9), /rating/],
      ['a fraction where whole numbers are asked', (b) => (values(b).rating = 2.5), /rating/],
      ['an unoffered option', (b) => (values(b).tone = 'shouty'), /tone/],
      ['a day no calendar has', (b) => (values(b).eventDate = '2026-02-30'), /eventDate/],
      ['an unoffered reference', (b) => (values(b).related = ['en_zzzz9999']), /related/],
      ['a reference twice', (b) => (values(b).related = ['en_abcd1234', 'en_abcd1234']), /related/],
      ['a line break in a one-line field', (b) => (values(b).subtitle = 'a\nb'), /subtitle/],
      ['a list row with an unknown cell', (b) => (values(b).facts = [{ id: 'f1', values: { text: 'x', other: 'x' } }]), /facts/],
      ['a list row missing a required cell', (b) => (values(b).facts = [{ id: 'f1', values: {} }]), /facts.*required/],
      ['a list row ID the engine would not take', (b) => (values(b).facts = [{ id: 'a.b', values: { text: 'x' } }]), /facts/],
      ['two rows with one ID', (b) => (values(b).facts = [0, 1].map(() => ({ id: 'f1', values: { text: 'x' } }))), /facts/],
      ['a picture attached nowhere', (b) => (b.draft.featuredImage = { source: { attachmentId: newId() }, alt: '' }), /attachment/],
      [
        'a picture attached nowhere, in a list row',
        (b) => (values(b).facts = [{ id: 'f1', values: { text: 'x', photo: { source: { attachmentId: newId() }, alt: '' } } }]),
        /attachment/
      ],
      [
        'a library picture the brief never showed',
        (b) => (b.draft.featuredImage = { source: { assetId: 'as_private' }, alt: '' }),
        /shows/
      ],
      ['another assignment', (b) => (b.assignmentId = newId()), /assignment/],
      ['another base', (b) => (b.baseDigest = world.brief.baseSalt), /base/],
      ['attachments not the envelope’s', (b) => (b.attachments[0].bytes = 11), /attachments/],
      [
        'an address no link may take',
        (b) => (b.draft.body = [{ type: 'p', spans: [{ text: 'x', link: { type: 'url', target: 'javascript:alert(1)' } }] }]),
        /address/,
        'schema'
      ],
      ['one attachment named twice', (b) => b.attachments.push({ ...b.attachments[0] }), /twice/, 'schema']
    ];
    for (const [what, change, problem, stage] of cases) {
      const body = structuredClone(valid);
      change(body);
      const parsed = SUBMISSION_BODY_SCHEMA.safeParse(body);
      if (stage === 'schema') {
        expect(parsed.success, what).toBe(false);
        expect(parsed.error?.issues[0].message, what).toMatch(problem);
      } else {
        expect(parsed.success, what).toBe(true);
        expect(submissionProblem(world.brief, parsed.data!, manifestFor(valid)), what).toMatch(problem);
      }
    }
  });

  it('read pictures by each field’s kind, never by a member’s name', async () => {
    const brief = await issueBrief({
      v: 1,
      assignmentId: newId(),
      target: 'entry',
      title: 'Notes',
      instructions: '',
      collection: { id: 'notes', name: 'Notes' },
      fields: [
        { name: 'assetId', label: 'Asset note', kind: 'string' },
        { name: 'attachmentId', label: 'Attachment note', kind: 'string' },
        { name: 'theme', label: 'Theme tune', kind: 'audio', choices: [{ assetId: 'as_recording', label: 'Tune' }] }
      ],
      taxonomies: [],
      credits: [],
      mode: 'create',
      entryId: null,
      snapshot: emptyDraft()
    });
    const draft = (change: Partial<ReturnType<typeof emptyDraft>>) =>
      SUBMISSION_BODY_SCHEMA.parse({
        v: 1,
        target: 'entry',
        assignmentId: brief.assignmentId,
        baseDigest: brief.baseDigest,
        attachments: [],
        draft: { ...emptyDraft(), ...change }
      });
    // Text fields named like a picture's members are text.
    expect(submissionProblem(brief, draft({ values: { assetId: 'as_private' } }), [])).toBeNull();
    expect(submissionProblem(brief, draft({ values: { attachmentId: 'a note' } }), [])).toBeNull();
    // A recording the brief offers is a recording, not a picture it showed.
    expect(submissionProblem(brief, draft({ values: { theme: { assetId: 'as_recording' } } }), [])).toBeNull();
    expect(submissionProblem(brief, draft({ featuredImage: { source: { assetId: 'as_recording' }, alt: '' } }), [])).toMatch(/shows/);
  });

  it('keep the byline’s order exactly, whichever order the brief offers it in', async () => {
    const world = await makeWorld();
    // The brief offers Jane first; each order is the writer's to choose, and each is kept.
    for (const credits of [
      [{ authorId: 'jane' }, { credit: 'Guest Writer' }],
      [{ credit: 'Guest Writer' }, { authorId: 'jane' }]
    ]) {
      const body = entryBody(world, []) as EntrySubmission;
      body.draft.credits = credits;
      const parsed = SUBMISSION_BODY_SCHEMA.parse(body) as EntrySubmission;
      expect(parsed.draft.credits).toEqual(credits);
      expect(submissionProblem(world.brief, parsed, [])).toBeNull();
    }
  });

  it('take required cells as the engine does: false and zero are values, blank text and no picture are not', () => {
    const list = FIELD_DESCRIPTOR_SCHEMA.parse({
      name: 'rows',
      label: 'Rows',
      kind: 'list',
      itemLabel: 'Row',
      fields: [
        { name: 'flag', label: 'Flag', kind: 'boolean', required: true },
        { name: 'count', label: 'Count', kind: 'number', required: true },
        { name: 'note', label: 'Note', kind: 'string', required: true },
        { name: 'photo', label: 'Photo', kind: 'image', required: true },
        {
          name: 'size',
          label: 'Size',
          kind: 'enum',
          required: true,
          options: [
            { value: '', label: 'None' },
            { value: 'l', label: 'Large' }
          ]
        }
      ]
    });
    const full = { flag: false, count: 0, note: 'n', photo: { source: { assetId: 'as_x' }, alt: '' }, size: 'l' };
    const rows = (values: object) => fieldValueSchema(list).safeParse([{ id: 'r', values }]).success;
    expect(rows(full)).toBe(true);
    for (const [cell, empty] of [
      ['note', ' '],
      ['photo', { source: null, alt: '' }],
      ['size', ''],
      ['count', undefined]
    ] as const)
      expect(rows({ ...full, [cell]: empty }), cell).toBe(false);
    // A brief's starting content may leave them empty.
    expect(fieldValueSchema(list, false).safeParse([{ id: 'r', values: {} }]).success).toBe(true);
  });

  it('read a row’s cells as its own members, and hold references, photos and attachments to the engine’s numbers', () => {
    // A cell named like an object's method, left out of a row, is absent, not the inherited function.
    const methods = FIELD_DESCRIPTOR_SCHEMA.parse({
      name: 'rows',
      label: 'Rows',
      kind: 'list',
      itemLabel: 'Row',
      fields: [{ name: 'toString', label: 'Odd name', kind: 'string' }]
    });
    expect(fieldValueSchema(methods).safeParse([{ id: 'r', values: {} }]).success).toBe(true);
    expect(fieldValueSchema(methods).safeParse([{ id: 'r', values: { toString: 'x' } }]).success).toBe(true);
    // Fifty entries in a reference field, of more offered.
    const ids = Array.from({ length: 60 }, (_, i) => `en_${String(i).padStart(4, '0')}`);
    const related = FIELD_DESCRIPTOR_SCHEMA.parse({
      name: 'related',
      label: 'Related',
      kind: 'reference',
      collectionId: 'posts',
      multiple: true,
      choices: ids.map((entryId) => ({ entryId, label: entryId }))
    });
    expect(fieldValueSchema(related).safeParse(ids.slice(0, 50)).success).toBe(true);
    expect(fieldValueSchema(related).safeParse(ids.slice(0, 51)).success).toBe(false);
    // A photo's ID and caption, as the gallery field keeps them.
    const gallery = FIELD_DESCRIPTOR_SCHEMA.parse({ name: 'photos', label: 'Photos', kind: 'gallery' });
    const photo = (id: string, caption: string) => [{ id, image: { source: { assetId: 'as_x' }, alt: '' }, caption }];
    expect(fieldValueSchema(gallery).safeParse(photo('i_k3j9x2ab', 'c'.repeat(300))).success).toBe(true);
    expect(fieldValueSchema(gallery).safeParse(photo('i_k3j9x2ab', 'c'.repeat(301))).success).toBe(false);
    // Counted in UTF-16 units, as the engine counts: 151 emoji are 302 of them.
    expect(fieldValueSchema(gallery).safeParse(photo('i_k3j9x2ab', '😀'.repeat(151))).success).toBe(false);
    expect(fieldValueSchema(gallery).safeParse(photo('a.b', '')).success).toBe(false);
    expect(fieldValueSchema(gallery).safeParse(photo('', '')).success).toBe(false);
    expect(fieldValueSchema(gallery).safeParse(photo('x'.repeat(65), '')).success).toBe(false);
    // A body's attachments: 24 MiB together, and not one byte more.
    const MiB = 1024 * 1024;
    const body = (sizes: number[]) =>
      SUBMISSION_BODY_SCHEMA.safeParse({
        v: 1,
        target: 'page-copy',
        assignmentId: newId(),
        baseDigest: 'A'.repeat(43),
        attachments: sizes.map((bytes, i) => ({ attachmentId: newId(), mediaType: 'image/png', name: `p${i}.png`, bytes })),
        draft: { changes: [] }
      }).success;
    expect(body([8 * MiB, 8 * MiB, 8 * MiB])).toBe(true);
    expect(body([8 * MiB, 8 * MiB, 8 * MiB - 1, 1])).toBe(true);
    expect(body([8 * MiB, 8 * MiB, 8 * MiB - 1, 2])).toBe(false);
  });
});

describe('editorial rich text', () => {
  it('takes the project’s own blocks (pictures aside), and each passes the project’s check', () => {
    const blocks = [
      { type: 'h2', spans: [{ text: 'Heading' }] },
      {
        type: 'p',
        spans: [
          { text: 'A ', em: true },
          { text: 'link', link: { type: 'url', target: 'https://example.com', rel: ['nofollow'] } }
        ]
      },
      { type: 'pre', spans: [{ text: 'npm ci' }], lang: 'bash' },
      { type: 'ul', items: [[{ text: 'one' }], [{ text: 'two' }]] },
      { type: 'ol', items: [[{ text: 'nested' }]], depth: 1 },
      {
        type: 'table',
        rows: [
          [[{ text: 'a' }], [{ text: 'b' }]],
          [[{ text: 'c' }], []]
        ],
        head: true
      },
      { type: 'hr' }
    ];
    expect(RICH_TEXT_SCHEMA.safeParse(blocks).success).toBe(true);
    for (const block of blocks) expect(isRichBlock(block), block.type).toBe(true);
  });

  it('refuses unknown blocks and marks, ragged tables, deep lists and unknown link kinds', () => {
    const bad = [
      [{ type: 'h1', spans: [] }],
      [{ type: 'p', spans: [{ text: 'x', underline: true }] }],
      [{ type: 'table', rows: [[[{ text: 'a' }], [{ text: 'b' }]], [[{ text: 'c' }]]] }],
      [{ type: 'ul', items: [[{ text: 'x' }]], depth: 8 }],
      [{ type: 'p', spans: [{ text: 'x', link: { type: 'javascript', target: 'alert(1)' } }] }],
      [{ type: 'image', image: { source: null, alt: '' } }],
      [{ type: 'p', spans: [{ text: 'x' }], extra: 1 }],
      // Only a block of code names a language, as the project's own check has it.
      [{ type: 'p', spans: [{ text: 'x' }], lang: 'bash' }],
      // Rectangular, but more cells than a table holds.
      [{ type: 'table', rows: Array.from({ length: 168 }, () => Array.from({ length: 30 }, () => [])) }]
    ];
    for (const blocks of bad) expect(RICH_TEXT_SCHEMA.safeParse(blocks).success, JSON.stringify(blocks).slice(0, 80)).toBe(false);
    expect(isRichBlock({ type: 'p', spans: [{ text: 'x' }], lang: 'bash' })).toBe(false);
    // An empty table is refused, not thrown on.
    expect(RICH_TEXT_SCHEMA.safeParse([{ type: 'table', rows: [] }]).success).toBe(false);
  });

  it('links only to addresses the engine takes for their kind', () => {
    const ok = (type: string, target: string) => LINK_SCHEMA.safeParse({ type, target }).success;
    expect([ok('url', 'https://example.com/a?b=1'), ok('url', '/about/'), ok('url', '#team'), ok('email', 'a@b.co')]).toEqual([
      true,
      true,
      true,
      true
    ]);
    for (const target of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '//evil.example', 'https://a b'])
      expect(ok('url', target), target).toBe(false);
    expect(ok('email', 'not an address')).toBe(false);
    expect(ok('anchor', '#1st')).toBe(false);
    // The engine's own email rule, neither narrower nor wider.
    expect([ok('email', 'a@b..example'), ok('email', 'a@b.example.'), ok('email', 'a@.b'), ok('email', 'a@b.')]).toEqual([
      true,
      true,
      false,
      false
    ]);
    expect([ok('email', 'alice@.b'), ok('email', 'alice@b.c')]).toEqual([false, true]);
    // A blank address goes nowhere; a phone number has digits.
    expect([ok('page', ' '), ok('tel', 'abc'), ok('tel', '+1 (555) 010-0000')]).toEqual([false, false, true]);
    // Too few digits, and a letter among enough of them.
    expect([ok('tel', '12-'), ok('tel', '123abc')]).toEqual([false, false]);
    // A required link is empty when it goes nowhere, as shared/required.ts reads one.
    const linkField = FIELD_DESCRIPTOR_SCHEMA.parse({ name: 'cta', label: 'Button', kind: 'link' });
    expect(fieldEmpty(linkField, { type: 'page', target: ' ' })).toBe(true);
    expect(fieldEmpty(linkField, { type: 'page', target: 'pg_home' })).toBe(false);
    // Bounded in the code units the engine counts, before any pattern runs: 2,206 of them, in 1,106 code points.
    expect(ok('email', `a@${'😀'.repeat(1100)}.com`)).toBe(false);
    expect(ok('email', `a@${'😀'.repeat(900)}.com`)).toBe(true);
    // Far past its length limit, an address is refused at once: its pattern never runs over the whole of it.
    const started = performance.now();
    expect(ok('email', `a@${'a.'.repeat(32_000)}a `)).toBe(false);
    expect(ok('email', `a@${'a.'.repeat(1000)}a `)).toBe(false);
    expect(performance.now() - started).toBeLessThan(calibratedMs(100));
  });
});

describe('briefs', () => {
  it('refuse members they do not name, ids that reach a prototype, and a create that names its entry', async () => {
    const brief = await entryBrief();
    expect(BRIEF_SCHEMA.safeParse({ ...brief, extra: true }).success).toBe(false);
    expect(BRIEF_SCHEMA.safeParse({ ...brief, entryId: 'en_abcd1234' }).success).toBe(false);
    expect(BRIEF_SCHEMA.safeParse({ ...brief, mode: 'assigned', entryId: 'en_abcd1234' }).success).toBe(true);
    for (const key of ['__proto__', 'constructor', 'prototype', '', '-x', 'a b'])
      expect(PROJECT_KEY_SCHEMA.safeParse(key).success, key).toBe(false);
  });

  it('refuse a malformed brief, never throw on one', async () => {
    const copy = await issueBrief({
      v: 1,
      assignmentId: newId(),
      target: 'page-copy',
      title: 'Copy',
      instructions: '',
      pageId: 'pg',
      pageTitle: 'Page',
      sections: [
        {
          sectionId: 's',
          label: 'Section',
          fields: [
            { fieldId: 'f', kind: 'text', label: 'Text', value: '', locator: { at: 'node', nodeId: 'n' } },
            { fieldId: 'g', kind: 'richtext', label: 'Body', value: [], locator: { at: 'node', nodeId: 'm' } }
          ]
        }
      ]
    });
    if (copy.target !== 'page-copy') throw new Error('page-copy brief');
    // Values that fail their own checks still reach the brief's refinements, which zod runs all the same.
    const surrogate = structuredClone(copy);
    surrogate.sections[0].fields[0].locator = { at: 'node', nodeId: String.fromCharCode(0xd800) };
    const notRichText = structuredClone(copy);
    notRichText.sections[0].fields[1].value = 'plain text, not blocks';
    const strayPicture = structuredClone(copy);
    strayPicture.sections[0].fields[1].value = [{ type: 'image', image: null }];
    for (const brief of [surrogate, notRichText, strayPicture]) {
      expect(() => BRIEF_SCHEMA.safeParse(brief)).not.toThrow();
      expect(BRIEF_SCHEMA.safeParse(brief).success).toBe(false);
    }
  });

  it('read a page’s suggested address in one pass, however long a wrong one is', async () => {
    const page = (routeHint: string) =>
      issueBrief({
        v: 1,
        assignmentId: newId(),
        target: 'document-page',
        title: 'Terms',
        instructions: '',
        mode: 'create',
        pageId: null,
        snapshot: {
          title: 'Terms',
          routeHint,
          seo: { title: '', description: '' },
          regions: [{ regionId: 'body', label: 'Body', blocks: [] }]
        }
      });
    for (const route of ['/', '/terms', '/terms/', '/legal/terms-of-use', '/a/b/c/'])
      expect(BRIEF_SCHEMA.safeParse(await page(route)).success, route).toBe(true);
    for (const route of ['', 'terms', '//', '/a//b', '/Terms', '/a-', '/-a', '/a b']) await expect(page(route), route).rejects.toThrow();
    // A long run that fails only at its last character: a backtracking pattern takes seconds over it.
    const started = performance.now();
    await expect(page(`/${'a1'.repeat(90)}!`)).rejects.toThrow();
    expect(performance.now() - started).toBeLessThan(calibratedMs(200));
  });
});
