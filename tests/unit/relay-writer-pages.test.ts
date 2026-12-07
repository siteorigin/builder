import { describe, expect, it } from 'vitest';
import {
  COPY_FIELD_SCHEMA,
  issueBrief,
  type CopyField,
  type DocumentPageBrief,
  type DocumentPageDraft,
  type PageCopyBrief
} from '../../src/shared/editorial/briefs';
import { newId } from '../../src/shared/editorial/bytes';
import type { EditorialRichText } from '../../src/shared/editorial/content';
import { draftIssues, submissionBody, submissionTitle, type DraftContent } from '../../relay/writer/drafts';
import {
  changedRegions,
  copyChanges,
  copyProblem,
  copyStart,
  copyTables,
  documentIssues,
  documentStart,
  pageTextProblem,
  regionStart,
  routeProblem,
  suggestedRoute
} from '../../relay/writer/page-rules';

/**
 * The browser writer's prose pages and page-copy worksheets, apart from the page (relay-writer-browser.test.ts drives
 * them in a browser): what a draft changes, what the owner's Builder would refuse of it before it is sealed, how a
 * worksheet's tables are put together again, and the submission each draft makes for its brief.
 */

const p = (text: string, link?: string): EditorialRichText[number] => ({
  type: 'p',
  spans: link ? [{ text, link: { type: 'url', target: link } }] : [{ text }]
});

const proseBrief = async (mode: 'create' | 'assigned'): Promise<DocumentPageBrief> =>
  (await issueBrief({
    v: 1,
    assignmentId: newId(),
    target: 'document-page',
    title: 'Privacy policy',
    instructions: '',
    mode,
    pageId: mode === 'create' ? null : 'pg_privacy',
    snapshot: {
      title: mode === 'create' ? '' : 'Privacy',
      routeHint: mode === 'create' ? '/' : '/privacy-policy',
      seo: { title: '', description: '' },
      regions: [
        { regionId: 'intro', label: 'Introduction', blocks: [p('We keep little.')] },
        { regionId: 'body', label: 'Policy', blocks: [p('Ask us.'), { type: 'ul', items: [[{ text: 'Names' }], [{ text: 'Emails' }]] }] }
      ]
    }
  })) as DocumentPageBrief;

const cellLink = { type: 'url' as const, target: 'https://example.com/menu' };

/** A worksheet: a heading, linked rich text and a picture, a list item, a table split over two sections, and search text. */
const copyBrief = async (): Promise<PageCopyBrief> =>
  (await issueBrief({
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
          {
            fieldId: 'heading',
            kind: 'text',
            label: 'Heading',
            maxLength: 80,
            value: 'Welcome',
            locator: { at: 'prop', nodeId: 'n1', prop: 'heading' }
          },
          {
            fieldId: 'intro',
            kind: 'richtext',
            label: 'Introduction',
            value: [{ type: 'h3', spans: [{ text: 'Hello' }] }, p('See the menu', 'https://example.com/menu')],
            locator: { at: 'prop', nodeId: 'n1', prop: 'body' }
          },
          {
            fieldId: 'photo',
            kind: 'image',
            label: 'Photo',
            value: { source: { assetId: 'a1' }, alt: 'The dining room' },
            locator: { at: 'prop', nodeId: 'n1', prop: 'image' }
          },
          {
            fieldId: 'item',
            kind: 'text',
            label: 'Card 1: Title',
            multiline: true,
            value: 'First\nline',
            locator: { at: 'list-item', nodeId: 'n2', prop: 'cards', itemId: 'i1', field: 'title' }
          },
          {
            fieldId: 'email',
            kind: 'text',
            label: 'Detail 1: Value',
            opens: 'hello@example.com',
            value: 'hello@example.com',
            locator: { at: 'list-item', nodeId: 'n3', prop: 'items', itemId: 'i9', field: 'value' }
          },
          {
            fieldId: 'col-b',
            kind: 'text',
            label: 'Prices: column Price',
            value: 'Price',
            locator: { at: 'table-column', nodeId: 't', prop: 'rows', columnId: 'b' }
          },
          {
            fieldId: 'col-a',
            kind: 'text',
            label: 'Prices: column Dish',
            value: 'Dish',
            locator: { at: 'table-column', nodeId: 't', prop: 'rows', columnId: 'a' }
          },
          {
            fieldId: 'r1a',
            kind: 'cell',
            label: 'Prices: row 1, Dish',
            value: [{ text: 'Soup ' }, { text: 'menu', link: cellLink }],
            locator: { at: 'table-cell', nodeId: 't', prop: 'rows', rowId: 'r1', columnId: 'a' }
          }
        ]
      },
      {
        sectionId: 'hero:2',
        label: 'Hero',
        fields: [
          {
            fieldId: 'r1b',
            kind: 'cell',
            label: 'Prices: row 1, Price',
            value: [{ text: '$4' }],
            locator: { at: 'table-cell', nodeId: 't', prop: 'rows', rowId: 'r1', columnId: 'b' }
          },
          {
            fieldId: 'r2a',
            kind: 'cell',
            label: 'Prices: row 2, Dish',
            value: [{ text: 'Bread' }],
            locator: { at: 'table-cell', nodeId: 't', prop: 'rows', rowId: 'r2', columnId: 'a' }
          }
        ]
      },
      {
        sectionId: 'search',
        label: 'Search results',
        fields: [
          {
            fieldId: 'seo',
            kind: 'text',
            label: 'Search description',
            maxLength: 320,
            value: 'Our place',
            locator: { at: 'page', field: 'description' }
          }
        ]
      }
    ]
  })) as PageCopyBrief;

const fieldOf = (brief: PageCopyBrief, id: string): CopyField => brief.sections.flatMap((s) => s.fields).find((f) => f.fieldId === id)!;

const record = (draft: DraftContent['draft']): DraftContent => ({ draft, note: '', attachments: [] });

describe('a prose page draft', () => {
  it('changes only the parts the writer changed, a cleared part included, and none put back as it was', async () => {
    const brief = await proseBrief('assigned');
    const start = documentStart(brief);
    expect(start).toEqual({ title: 'Privacy', routeHint: '/privacy-policy', seo: { title: '', description: '' }, regions: [] });
    const written = regionStart(brief, start);
    // Untouched, and touched without change (an empty paragraph the editor drops), are no change.
    expect(changedRegions(brief, written)).toEqual([]);
    expect(changedRegions(brief, new Map([...written, ['intro', [p('We keep little.'), { type: 'p', spans: [] }]]]))).toEqual([]);
    const edited = new Map([...written, ['body', [p('Write to us.')]]]);
    expect(changedRegions(brief, edited)).toEqual([{ regionId: 'body', blocks: [p('Write to us.')] }]);
    expect(changedRegions(brief, new Map([...written, ['intro', []]]))).toEqual([{ regionId: 'intro', blocks: [] }]);
    // Both changed: in the brief's order, whatever order they were written in.
    const both = new Map<string, EditorialRichText>([
      ['body', [p('Write to us.')]],
      ['intro', [p('We keep less.')]]
    ]);
    expect(changedRegions(brief, both).map((r) => r.regionId)).toEqual(['intro', 'body']);
    // A saved part is where the writer starts it again.
    const saved: DocumentPageDraft = { ...start, regions: [{ regionId: 'body', blocks: [p('Write to us.')] }] };
    expect(regionStart(brief, saved).get('body')).toEqual([p('Write to us.')]);
    expect(regionStart(brief, saved).get('intro')).toEqual([p('We keep little.')]);
  });

  it('holds its text to what a page’s text takes: section headings only on a new page, and no tables, photos or code', () => {
    const heading: EditorialRichText = [{ type: 'h2', spans: [{ text: 'Cookies' }] }, p('Few.')];
    expect(pageTextProblem(heading, { sectionHeadings: true, limits: false })).toBeNull();
    expect(pageTextProblem(heading, { sectionHeadings: false, limits: true })).toMatch(/subheading/);
    expect(pageTextProblem([{ type: 'table', rows: [[[{ text: 'a' }]]] }], { sectionHeadings: true, limits: false })).toMatch(/tables/);
    expect(pageTextProblem([{ type: 'hr' }], { sectionHeadings: true, limits: false })).toMatch(/dividers/);
    expect(pageTextProblem([{ type: 'p', spans: [{ text: 'x', code: true }] }], { sectionHeadings: true, limits: false })).toMatch(/code/);
    expect(pageTextProblem([{ type: 'ul', items: [[{ text: 'x' }]], depth: 2 }], { sectionHeadings: true, limits: false })).toMatch(
      /lists inside lists/
    );
    expect(
      pageTextProblem([{ type: 'image', image: { source: { assetId: 'a1' }, alt: 'x' } }] as EditorialRichText, {
        sectionHeadings: true,
        limits: false
      })
    ).toMatch(/photos/);
    // A new page's section heading becomes a section's heading: plain words, as long as a line of text may be.
    const linked: EditorialRichText = [
      { type: 'h2', spans: [{ text: 'Cookie ' }, { text: 'settings', link: { type: 'url', target: '/c/' } }] }
    ];
    expect(pageTextProblem(linked, { sectionHeadings: true, limits: false })).toMatch(/plain words/);
    expect(pageTextProblem([{ type: 'h2', spans: [{ text: 'Cookies', strong: true }] }], { sectionHeadings: true, limits: false })).toMatch(
      /plain words/
    );
    expect(pageTextProblem([{ type: 'h2', spans: [{ text: 'Cookies', em: true }] }], { sectionHeadings: true, limits: false })).toMatch(
      /plain words/
    );
    // A link on nothing but a space is no link once cleaned.
    expect(
      pageTextProblem([{ type: 'h2', spans: [{ text: 'Cookies' }, { text: ' ', link: { type: 'url', target: '/c/' } }] }], {
        sectionHeadings: true,
        limits: false
      })
    ).toBeNull();
    expect(pageTextProblem([{ type: 'h2', spans: [{ text: 'h'.repeat(2001) }] }], { sectionHeadings: true, limits: false })).toMatch(
      /2,000/
    );
    // A new page's prose goes on in another section between blocks, never inside one: one paragraph must fit.
    const paragraph = (n: number) => [{ type: 'p', spans: [{ text: 'x'.repeat(n) }] }] as EditorialRichText;
    expect(pageTextProblem(paragraph(20_000), { sectionHeadings: true, limits: false })).toBeNull();
    expect(pageTextProblem(paragraph(20_001), { sectionHeadings: true, limits: false })).toMatch(/paragraph or list holds at most 20,000/);
    expect(pageTextProblem([p('x'.repeat(15_000)), p('x'.repeat(15_000))], { sectionHeadings: true, limits: false })).toBeNull();
    expect(pageTextProblem([p('x'.repeat(15_000)), p('x'.repeat(15_000))], { sectionHeadings: false, limits: true })).toMatch(/20,000/);
    const long = Array.from({ length: 501 }, () => p('x'));
    expect(pageTextProblem(long, { sectionHeadings: true, limits: false })).toBeNull();
    expect(pageTextProblem(long, { sectionHeadings: true, limits: true })).toMatch(/at most 500/);
  });

  it('suggests a new page’s address as the owner’s Builder writes one, and refuses one it would not take', () => {
    expect(suggestedRoute('')).toBe('/');
    expect(suggestedRoute('  Privacy Policy ')).toBe('/privacy-policy/');
    expect(suggestedRoute('/legal/terms')).toBe('/legal/terms/');
    expect(routeProblem('/')).toBeNull();
    expect(routeProblem('/legal/terms/')).toBeNull();
    expect(routeProblem('/a/b/c/d/e/')).toMatch(/four levels/);
    expect(routeProblem('/assets/')).toMatch(/kept for the website/);
    expect(routeProblem('/café/')).toMatch(/letters a to z/);
    expect(routeProblem('/legal/con/')).not.toBeNull();
  });

  it('says which field stops it: the address of a new page, a title or search text too long, a part’s heading', async () => {
    const create = await proseBrief('create');
    const draft: DocumentPageDraft = {
      title: 'x'.repeat(81),
      routeHint: '/a/b/c/d/e/',
      seo: { title: 'y'.repeat(121), description: '' },
      regions: [{ regionId: 'body', blocks: [{ type: 'h2', spans: [{ text: 'Cookies' }] }] }]
    };
    expect(documentIssues(create, draft).map((i) => i.at)).toEqual(['title', 'route', 'seoTitle']);
    expect(
      documentIssues(create, { ...draft, title: 'Privacy', routeHint: '/', seo: { title: '', description: 'd'.repeat(321) } })
    ).toEqual([{ at: 'description', message: 'At most 320 characters.' }]);
    const assigned = await proseBrief('assigned');
    // A revision's address is the page's own, and its blank title leaves the page's as it is.
    expect(documentIssues(assigned, { ...draft, title: '', seo: { title: '', description: '' } })).toEqual([
      { at: 'body', message: expect.stringMatching(/subheading/) }
    ]);
  });

  it('makes a document-page submission against the brief’s base, titled as the page', async () => {
    const brief = await proseBrief('create');
    const draft: DocumentPageDraft = { ...documentStart(brief), title: 'Privacy', routeHint: '/privacy/', regions: [] };
    const body = submissionBody(brief, record(draft));
    expect(body).toMatchObject({ target: 'document-page', assignmentId: brief.assignmentId, baseDigest: brief.baseDigest, draft });
    expect(draftIssues(brief, body)).toEqual([]);
    expect(submissionTitle(brief, draft)).toBe('Privacy');
    expect(submissionTitle(brief, { ...draft, title: ' ' })).toBe('Privacy policy');
    // A revision left untitled is called what the page is.
    const assigned = await proseBrief('assigned');
    expect(submissionTitle(assigned, { ...documentStart(assigned), title: ' ' })).toBe('Privacy');
    // A part the brief does not offer is the protocol's to refuse.
    expect(draftIssues(brief, submissionBody(brief, record({ ...draft, regions: [{ regionId: 'other', blocks: [] }] })))).toEqual([
      { path: [], message: 'A region is not one the brief offers.' }
    ]);
  });
});

describe('a page-copy worksheet', () => {
  it('sends only the fields changed, by field ID in the page’s order, and none put back as it was', async () => {
    const brief = await copyBrief();
    const start = copyStart(brief, { changes: [] });
    expect(copyChanges(brief, start)).toEqual([]);
    const values = new Map(start);
    values.set('seo', 'Our place, by the sea');
    values.set('heading', 'Hello there');
    // Rich text cleaned as the editor hands it over is no change.
    values.set('intro', [...(start.get('intro') as EditorialRichText), { type: 'p', spans: [] }]);
    values.set('r1a', [{ text: 'Soup ' }, { text: 'menu', link: cellLink }]);
    values.set('item', 'First\nand last');
    expect(copyChanges(brief, values)).toEqual([
      { fieldId: 'heading', value: 'Hello there' },
      { fieldId: 'item', value: 'First\nand last' },
      { fieldId: 'seo', value: 'Our place, by the sea' }
    ]);
    values.set('item', 'First\nline');
    values.set('heading', 'Welcome');
    expect(copyChanges(brief, values)).toEqual([{ fieldId: 'seo', value: 'Our place, by the sea' }]);
    // A saved change is where the writer starts the field again.
    expect(copyStart(brief, { changes: [{ fieldId: 'heading', value: 'Hi' }] }).get('heading')).toBe('Hi');
  });

  it('rewords the page’s copy but never clears it, keeps rich text’s links and headings, and a cell’s links', async () => {
    const brief = await copyBrief();
    const f = (id: string) => fieldOf(brief, id);
    expect(copyProblem(f('heading'), '  ')).toMatch(/not removed/);
    expect(copyProblem(f('heading'), 'x'.repeat(81))).toMatch(/80/);
    expect(copyProblem(f('heading'), 'Hello')).toBeNull();
    // The page's search text may be left blank; a column keeps a name.
    expect(copyProblem(f('seo'), '')).toBeNull();
    expect(copyProblem(f('col-a'), '')).toMatch(/name/);
    expect(copyProblem(f('intro'), [{ type: 'h3', spans: [{ text: 'Hi' }] }, p('Read the menu', 'https://example.com/menu')])).toBeNull();
    expect(copyProblem(f('intro'), [{ type: 'h3', spans: [{ text: 'Hi' }] }, p('Read the menu')])).toMatch(/links/);
    expect(copyProblem(f('intro'), [p('Hi'), p('See the menu', 'https://example.com/menu')])).toMatch(/headings/);
    expect(copyProblem(f('intro'), [])).toMatch(/not removed/);
    expect(copyProblem(f('r1a'), [{ text: 'Stew ' }, { text: 'today', link: cellLink }])).toBeNull();
    expect(copyProblem(f('r1a'), [{ text: 'Stew today' }])).toMatch(/links/);
    // A link left on nothing but a space is gone once the owner's Builder cleans the cell, and so is rich text's.
    expect(copyProblem(f('r1a'), [{ text: 'Soup ' }, { text: ' ', link: cellLink }])).toMatch(/links/);
    expect(
      copyProblem(f('intro'), [
        { type: 'h3', spans: [{ text: 'Hi' }] },
        { type: 'p', spans: [{ text: 'Read the' }, { text: ' ', link: { type: 'url', target: 'https://example.com/menu' } }] }
      ])
    ).toMatch(/links/);
    // Words beside a contact link show where it goes, or say something else.
    expect(copyProblem(f('email'), 'support@example.com')).toMatch(/address or number/);
    expect(copyProblem(f('email'), 'HELLO@example.com')).toBeNull();
    expect(copyProblem(f('email'), 'Write to us')).toBeNull();
    expect(copyProblem(f('heading'), 'support@example.com')).toBeNull();
    expect(copyProblem(f('r1b'), [{ text: 'x'.repeat(301) }])).toMatch(/300/);
    expect(copyProblem(f('photo'), { source: { attachmentId: newId() }, alt: 'A new room' })).toBeNull();
    expect(copyProblem(f('photo'), { source: null, alt: '' })).toMatch(/replaced, not removed/);
    expect(copyProblem(f('photo'), { source: { assetId: 'a1' }, alt: '' })).toMatch(/Describe/);
    expect(copyProblem(f('photo'), { source: { assetId: 'a1' }, alt: '', decorative: true })).toMatch(/decorative/);
    expect(copyProblem(f('photo'), { source: { assetId: 'a1' }, alt: 'a'.repeat(301) })).toMatch(/300/);
  });

  it('puts each table together again from wherever the brief carries it, in its own column and row order', async () => {
    const brief = await copyBrief();
    const tables = copyTables(brief);
    const table = tables.get('r2a')!;
    // One table for every part of it, shown where its first part comes.
    expect(new Set(tables.values()).size).toBe(1);
    expect(['col-b', 'col-a', 'r1a', 'r1b'].every((id) => tables.get(id) === table)).toBe(true);
    expect(table.first).toBe('col-b');
    expect(table.columns.map((c) => [c.columnId, c.field?.fieldId])).toEqual([
      ['b', 'col-b'],
      ['a', 'col-a']
    ]);
    expect(table.rows.map((r) => [r.rowId, [...r.cells.keys()]])).toEqual([
      ['r1', ['a', 'b']],
      ['r2', ['a']]
    ]);
    expect(tables.has('heading')).toBe(false);
  });

  it('makes a page-copy submission the protocol takes, and says which change it does not', async () => {
    const brief = await copyBrief();
    const changes = [{ fieldId: 'heading', value: 'Hello' }];
    const body = submissionBody(brief, record({ changes }));
    expect(body).toMatchObject({ target: 'page-copy', baseDigest: brief.baseDigest, draft: { changes } });
    // The photos attached go with it, as the protocol lists them.
    const photo = { attachmentId: newId(), mediaType: 'image/jpeg' as const, name: 'room.jpg', bytes: 1200 };
    const withPhoto = submissionBody(brief, {
      draft: { changes },
      note: ' Thanks ',
      attachments: [{ ...photo, width: 10, height: 10 } as typeof photo]
    });
    expect(withPhoto.attachments).toEqual([photo]);
    expect(withPhoto.note).toBe(' Thanks ');
    expect(draftIssues(brief, body)).toEqual([]);
    expect(submissionTitle(brief, { changes })).toBe('Home');
    const wrong = draftIssues(brief, submissionBody(brief, record({ changes: [{ fieldId: 'heading', value: 4 }] })));
    expect(wrong).toEqual([{ path: [], message: expect.stringMatching(/^Field “heading”/) }]);
  });

  it('takes line breaks only in a text field, and a link’s contact only beside a list item’s words', () => {
    const base = { fieldId: 'f', label: 'F', locator: { at: 'prop', nodeId: 'n', prop: 'p' } };
    expect(COPY_FIELD_SCHEMA.safeParse({ ...base, kind: 'text', multiline: true, value: 'a\nb' }).success).toBe(true);
    expect(COPY_FIELD_SCHEMA.safeParse({ ...base, kind: 'richtext', multiline: true, value: [] }).success).toBe(false);
    expect(COPY_FIELD_SCHEMA.safeParse({ ...base, kind: 'image', multiline: true, value: { source: null, alt: '' } }).success).toBe(false);
    // Only a list item's words show where a link beside them goes.
    expect(COPY_FIELD_SCHEMA.safeParse({ ...base, kind: 'text', opens: 'a@b.co', value: 'a' }).success).toBe(false);
    const item = { ...base, locator: { at: 'list-item', nodeId: 'n', prop: 'p', itemId: 'i', field: 'f' } };
    expect(COPY_FIELD_SCHEMA.safeParse({ ...item, kind: 'text', opens: 'a@b.co', value: 'a' }).success).toBe(true);
  });
});
