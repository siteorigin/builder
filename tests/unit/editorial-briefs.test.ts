import { describe, expect, it } from 'vitest';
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
import { newId } from '@shared/editorial/bytes';
import { RICH_TEXT_SCHEMA, PROJECT_KEY_SCHEMA } from '@shared/editorial/content';
import { isRichBlock } from '@shared/richtext';
import { entryBody, entryBrief, makeWorld } from './editorial-fixtures';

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
    expect(await checkBriefDigest({ ...brief, snapshot: { ...brief.snapshot, title: 'Changed' } })).toBe(false);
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
              locator: { at: 'table-cell', nodeId: 'n2', rowId: 'r1', columnId: 'c2' }
            },
            { fieldId: 'f4', kind: 'text', label: 'Column', value: 'Price', locator: { at: 'table-column', nodeId: 'n2', columnId: 'c2' } },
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
    ).toMatch(/offers/);
    expect(() => body({ changes: [changes[0], changes[0]] }, copy)).toThrow();
  });
});

describe('page-copy fields', () => {
  it('hold only the kinds their place holds, and a current value of their kind', () => {
    const field = { fieldId: 'f', label: 'L', value: 'x' };
    expect(
      COPY_FIELD_SCHEMA.safeParse({ ...field, kind: 'text', locator: { at: 'table-column', nodeId: 'n', columnId: 'c' } }).success
    ).toBe(true);
    expect(
      COPY_FIELD_SCHEMA.safeParse({ ...field, kind: 'image', locator: { at: 'table-cell', nodeId: 'n', rowId: 'r', columnId: 'c' } })
        .success
    ).toBe(false);
    expect(COPY_FIELD_SCHEMA.safeParse({ ...field, kind: 'richtext', locator: { at: 'page', field: 'description' } }).success).toBe(false);
    expect(
      COPY_FIELD_SCHEMA.safeParse({
        ...field,
        kind: 'cell',
        value: 'x',
        locator: { at: 'table-cell', nodeId: 'n', rowId: 'r', columnId: 'c' }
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
    const cases: Array<[string, (b: EntrySubmission) => void, RegExp]> = [
      ['an unoffered author', (b) => (b.draft.credits = [{ authorId: 'mallory' }]), /credit/],
      ['an unoffered literal credit', (b) => (b.draft.credits = [{ credit: 'Someone Else' }]), /credit/],
      ['a credit twice', (b) => (b.draft.credits = [{ authorId: 'jane' }, { authorId: 'jane' }]), /twice/],
      ['a term of another taxonomy', (b) => (b.draft.terms = { categories: ['spring'] }), /term/],
      ['an unoffered taxonomy', (b) => (b.draft.terms = { formats: ['video'] }), /taxonomy/],
      ['an unoffered field', (b) => (b.draft.values = { secret: 'x' }), /no field/],
      ['a number out of range', (b) => (b.draft.values = { rating: 9 }), /rating/],
      ['a fraction where whole numbers are asked', (b) => (b.draft.values = { rating: 2.5 }), /rating/],
      ['an unoffered option', (b) => (b.draft.values = { tone: 'shouty' }), /tone/],
      ['an unoffered reference', (b) => (b.draft.values = { related: ['en_zzzz9999'] }), /related/],
      ['a line break in a one-line field', (b) => (b.draft.values = { subtitle: 'a\nb' }), /subtitle/],
      ['a list row with an unknown cell', (b) => (b.draft.values = { facts: [{ id: 'r', values: { other: 'x' } }] }), /facts/],
      ['a picture attached nowhere', (b) => (b.draft.featuredImage = { source: { attachmentId: newId() }, alt: '' }), /attachment/],
      [
        'a library picture the brief never showed',
        (b) => (b.draft.featuredImage = { source: { assetId: 'as_private' }, alt: '' }),
        /offers/
      ],
      ['another assignment', (b) => (b.assignmentId = newId()), /assignment/],
      ['another base', (b) => (b.baseDigest = world.brief.baseSalt), /base/],
      ['attachments not the envelope’s', (b) => (b.attachments[0].bytes = 11), /attachments/]
    ];
    for (const [what, change, problem] of cases) {
      const body = structuredClone(valid);
      change(body);
      const parsed = SUBMISSION_BODY_SCHEMA.safeParse(body);
      const result = parsed.success ? submissionProblem(world.brief, parsed.data, manifestFor(valid)) : parsed.error.issues[0].message;
      expect(result, what).toMatch(problem);
    }
  });

  it('keep the byline’s order exactly', async () => {
    const world = await makeWorld();
    const body = entryBody(world, []) as EntrySubmission;
    body.draft.credits = [{ authorId: 'jane' }, { credit: 'Guest Writer' }];
    const parsed = SUBMISSION_BODY_SCHEMA.parse(body) as EntrySubmission;
    expect(parsed.draft.credits).toEqual([{ authorId: 'jane' }, { credit: 'Guest Writer' }]);
    expect(submissionProblem(world.brief, parsed, [])).toBeNull();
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
      [{ type: 'p', spans: [{ text: 'x' }], extra: 1 }]
    ];
    for (const blocks of bad) expect(RICH_TEXT_SCHEMA.safeParse(blocks).success, JSON.stringify(blocks)).toBe(false);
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
});
