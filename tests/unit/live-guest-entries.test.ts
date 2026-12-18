/**
 * A live session's guests write a page's search text and a collection's entries (#2187): Copy Editors the words and
 * search text, Collaborators the pictures, groupings and fields too, both adding entries only as drafts. Publishing,
 * dates, addresses, search engines' treatment and the collections themselves stay with the host.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';
import { checkEditBatch } from '@shared/live/capabilities';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { copyEditorBatchProblem } from '@engine/copy-editor';
import { guestEditProblem } from '@engine/guest-edits';
import { copyBatchProblem } from '../../src/renderer/src/lib/copy-only';

const asset = (id: string): AssetRecord => ({
  id,
  name: id,
  file: `${id}.png`,
  mime: 'image/png',
  bytes: 1,
  hash: id,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
});

/** A blank site with a blog holding a published post and a draft, both pictured, and a structured collection of services with fields. */
function project(): ProjectState {
  let state = createStarterState('blank', 'Guests', false);
  state = { ...state, assets: { ...state.assets, assets: { ...state.assets.assets, pic1: asset('pic1'), pic2: asset('pic2') } } };
  const r = applyOperations(state, [
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_live01',
      title: 'Spring opening',
      body: 'We open in spring.',
      featuredImage: 'pic1'
    },
    { type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', draft: false, publishedAt: '2026-03-01' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_draft1', title: 'Summer plans', featuredImage: 'pic1' },
    {
      type: 'collection.create',
      collectionId: 'services',
      kind: 'structured',
      singularName: 'Service',
      fields: {
        summary: { type: 'string', label: 'Summary', default: '' },
        details: { type: 'richtext', label: 'Details', default: [] },
        ends: { type: 'date', label: 'Ends' },
        price: { type: 'number', label: 'Price', default: 0 }
      }
    },
    { type: 'entry.create', collectionId: 'services', entryId: 'en_serv01', title: 'Repairs', values: { summary: 'We fix things.' } }
  ]);
  return r.state;
}

const home = (state: ProjectState) => state.site.homePageId;

/** Why a copy editor's batch is refused by the host, applied to the project as it is; null when it is allowed. */
function copyEdit(state: ProjectState, ops: EditOperation[]) {
  const r = applyOperations(state, ops, { guest: true });
  return guestEditProblem(state, r.state) ?? copyEditorBatchProblem(state, r.state, ops)?.message ?? null;
}

describe('what each role may send (#2187)', () => {
  it('lets both editing roles write a page’s search title and description, and a copy editor nothing else of the page', () => {
    for (const role of ['collaborator', 'copy-editor'] as const)
      expect(
        checkEditBatch(role, { operations: [{ type: 'page.update', pageId: 'pg_home', seoTitle: 'Welcome', description: 'What we do.' }] }),
        role
      ).toMatchObject({ ok: true });
    for (const field of [{ title: 'Home' }, { route: '/start/' }, { noindex: true }, { socialImage: 'pic1' }])
      expect(
        checkEditBatch('copy-editor', { operations: [{ type: 'page.update', pageId: 'pg_home', seoTitle: 'Welcome', ...field }] }),
        Object.keys(field)[0]
      ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
    expect(checkEditBatch('viewer', { operations: [{ type: 'page.update', pageId: 'pg_home', seoTitle: 'Welcome' }] })).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED' }
    });
  });

  it('lets a collaborator write an entry and add drafts, but never publish, date, move or hide one', () => {
    const write = {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_live01',
      title: 'Spring',
      authors: [{ credit: 'Ana' }],
      excerpt: 'Soon.',
      body: 'Text',
      featuredImage: 'pic1',
      featuredImageAlt: 'The door',
      featuredImageDecorative: true,
      terms: {},
      values: {},
      seoTitle: 'Spring',
      description: 'Soon.',
      socialImage: 'pic1'
    };
    // A picture's words in the text, alone (#2786), are a collaborator's too.
    expect(
      checkEditBatch('collaborator', {
        operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', bodyPicture: { block: 0, decorative: true } }]
      })
    ).toMatchObject({ ok: true });
    expect(
      checkEditBatch('collaborator', {
        operations: [
          write,
          { type: 'entry.create', collectionId: 'posts', entryId: 'en_new001', title: 'New', draft: true },
          { type: 'entry.create', collectionId: 'posts', title: 'Another' }
        ]
      })
    ).toMatchObject({ ok: true });
    for (const field of [
      { draft: false },
      { draft: true },
      { slug: 'moved' },
      { publishedAt: '2020-01-01' },
      { updatedAt: '2026-01-01' },
      { updatedAt: null },
      { noindex: true },
      { searchHidden: true },
      { canonical: 'https://example.com/' },
      { structuredType: null }
    ])
      expect(
        checkEditBatch('collaborator', { operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', ...field }] }),
        JSON.stringify(field)
      ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
    for (const field of [
      { draft: false },
      { slug: 'new' },
      { publishedAt: '2020-01-01' },
      { redirectFrom: '/old/' },
      { noindex: true },
      { imported: { kind: 'wordpress', site: 'https://x.test', postId: '1' } }
    ])
      expect(
        checkEditBatch('collaborator', { operations: [{ type: 'entry.create', collectionId: 'posts', title: 'New', ...field }] }),
        JSON.stringify(field)
      ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
    for (const op of [
      { type: 'entry.remove', collectionId: 'posts', entryId: 'en_live01' },
      { type: 'entry.reorder', collectionId: 'posts', entryIds: null },
      { type: 'collection.update', collectionId: 'posts', name: 'News' },
      { type: 'collection.create', collectionId: 'news' }
    ])
      expect(checkEditBatch('collaborator', { operations: [op] }), op.type).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED' }
      });
  });

  it('lets a copy editor write an entry’s words and search text, and add a draft under the ID it names', () => {
    expect(
      checkEditBatch('copy-editor', {
        operations: [
          {
            type: 'entry.update',
            collectionId: 'posts',
            entryId: 'en_live01',
            title: 'Spring',
            authors: [{ credit: 'Ana' }],
            excerpt: 'Soon.',
            body: 'Text',
            featuredImageAlt: 'The door',
            values: { summary: 'x' },
            seoTitle: 'Spring',
            description: 'Soon.'
          },
          { type: 'entry.create', collectionId: 'posts', entryId: 'en_new001', title: 'New', draft: true }
        ]
      })
    ).toMatchObject({ ok: true });
    // Whether a picture is decorative is the host's and a collaborator's to say, as the picture itself is (#2786).
    for (const field of [
      { featuredImage: 'pic1' },
      { socialImage: 'pic1' },
      { terms: {} },
      { draft: false },
      { slug: 'x' },
      { noindex: true },
      { featuredImageDecorative: true },
      { bodyPicture: { block: 0, decorative: true } }
    ])
      expect(
        checkEditBatch('copy-editor', { operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', ...field }] }),
        JSON.stringify(field)
      ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
    expect(checkEditBatch('copy-editor', { operations: [{ type: 'entry.create', collectionId: 'posts', title: 'No ID' }] })).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED' }
    });
    expect(
      checkEditBatch('copy-editor', {
        operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', values: { summary: { $entry: 'title' } } }]
      })
    ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
  });
});

describe('what the host lets a copy editor save (#2187)', () => {
  it('saves a page’s search title and description, set and cleared', () => {
    const state = project();
    expect(copyEdit(state, [{ type: 'page.update', pageId: home(state), seoTitle: 'Welcome', description: 'What we do.' }])).toBeNull();
    const titled = applyOperations(state, [{ type: 'page.update', pageId: home(state), seoTitle: 'Welcome' }]).state;
    expect(copyEdit(titled, [{ type: 'page.update', pageId: home(titled), seoTitle: '' }])).toBeNull();
  });

  it('refuses a page left changed beyond its search title and description', () => {
    const state = project();
    const ops: EditOperation[] = [{ type: 'page.update', pageId: home(state), seoTitle: 'Welcome' }];
    const after = applyOperations(state, ops).state;
    const forged = (change: (s: ProjectState) => void) => {
      const s = structuredClone(after);
      change(s);
      return copyEditorBatchProblem(state, s, ops);
    };
    expect(forged(() => undefined)).toBeNull();
    expect(forged((s) => (s.pages[home(s)].seo.noindex = true))).not.toBeNull();
    expect(forged((s) => (s.pages[home(s)].seo.description = 'Not asked for'))).not.toBeNull();
    expect(forged((s) => (s.pages[home(s)].title = 'Renamed'))).not.toBeNull();
  });

  it('saves a draft’s words and search text, and a field of words, and leaves it a draft', () => {
    const state = project();
    expect(
      copyEdit(state, [
        {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_draft1',
          title: 'Spring is here',
          body: 'We open in **April**.',
          excerpt: 'April.',
          seoTitle: 'Open in April',
          description: 'Doors open.',
          featuredImageAlt: 'The front door'
        }
      ])
    ).toBeNull();
    expect(
      copyEdit(state, [
        {
          type: 'entry.update',
          collectionId: 'services',
          entryId: 'en_serv01',
          values: { summary: 'We mend things.', details: 'All **kinds**.' }
        }
      ])
    ).toBeNull();
  });

  it('refuses a field that is not words, and an entry left changed beyond what was named', () => {
    const state = project();
    const date: EditOperation[] = [
      { type: 'entry.update', collectionId: 'services', entryId: 'en_serv01', values: { ends: '2026-12-01' } }
    ];
    expect(copyEditorBatchProblem(state, applyOperations(state, date).state, date)?.message).toMatch(/Only the host can change “Ends”/);
    const ops: EditOperation[] = [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', seoTitle: 'Open' }];
    const after = applyOperations(state, ops).state;
    const forged = (change: (s: ProjectState) => void) => {
      const s = structuredClone(after);
      change(s);
      return copyEditorBatchProblem(state, s, ops);
    };
    expect(forged(() => undefined)).toBeNull();
    expect(
      forged((s) => (s.collections.posts.entries.en_live01.seo = { ...s.collections.posts.entries.en_live01.seo, noindex: true }))
    ).not.toBeNull();
    expect(forged((s) => (s.collections.posts.entries.en_live01.title = 'Not asked for'))).not.toBeNull();
    expect(forged((s) => (s.collections.posts.entries.en_draft1.title = 'Another entry'))).not.toBeNull();
    expect(forged((s) => (s.collections.posts.settings.name = 'News'))).not.toBeNull();
    expect(forged((s) => delete s.collections.posts.entries.en_draft1)).not.toBeNull();
  });

  it('saves a new draft with its words, put at the end of a hand-made order, and nothing more', () => {
    const state = applyOperations(project(), [
      { type: 'entry.reorder', collectionId: 'posts', entryIds: ['en_draft1', 'en_live01'] }
    ]).state;
    const ops: EditOperation[] = [
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_new001', title: 'Autumn' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_new001', body: 'Leaves fall.', seoTitle: 'Autumn at the studio' }
    ];
    expect(copyEdit(state, ops)).toBeNull();
    const after = applyOperations(state, ops).state;
    expect(after.collections.posts.settings.entryOrder).toEqual(['en_draft1', 'en_live01', 'en_new001']);
    expect(after.collections.posts.entries.en_new001).toMatchObject({ draft: true, seo: { title: 'Autumn at the studio' } });
    const forged = (change: (s: ProjectState) => void) => {
      const s = structuredClone(after);
      change(s);
      return copyEditorBatchProblem(state, s, ops);
    };
    expect(forged((s) => (s.collections.posts.entries.en_new001.draft = false))).not.toBeNull();
    expect(forged((s) => (s.collections.posts.entries.en_new001.featuredImage = 'pic1'))).not.toBeNull();
    expect(forged((s) => (s.collections.posts.settings.entryOrder = ['en_new001', 'en_draft1', 'en_live01']))).not.toBeNull();
    expect(
      forged((s) => (s.collections.posts.entries.en_other = { ...s.collections.posts.entries.en_new001, id: 'en_other' }))
    ).not.toBeNull();
  });

  it('refuses an entry of a collection synced from elsewhere before sending it', () => {
    const state = project();
    const synced = structuredClone(state);
    synced.collections.posts.settings.sourceId = 'src_sheet';
    const grant = { props: {}, paused: false };
    const ops: EditOperation[] = [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', title: 'X' }];
    expect(copyBatchProblem(state, grant, ops)).toBeNull();
    expect(copyBatchProblem(synced, grant, ops)).toMatchObject({ operationIndex: 0 });
    expect(
      copyBatchProblem(state, grant, [{ type: 'entry.update', collectionId: 'services', entryId: 'en_serv01', values: { price: 3 } }])
    ).toMatchObject({ message: expect.stringMatching(/Price/) });
    expect(
      copyBatchProblem(state, grant, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_nope01', title: 'X' }])
    ).toMatchObject({ operationIndex: 0 });
    expect(copyBatchProblem(state, grant, [{ type: 'page.update', pageId: home(state), seoTitle: 'Welcome' }])).toBeNull();
  });
});

describe('what the host lets any guest save of an entry (#2187)', () => {
  it('lets a guest write a draft and add one', () => {
    const state = project();
    const ops: EditOperation[] = [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_draft1', title: 'Summer', featuredImage: 'pic2', seoTitle: 'Summer' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_new001', title: 'Autumn' }
    ];
    const r = applyOperations(state, ops, { guest: true });
    expect(guestEditProblem(state, r.state)).toBeNull();
    // A guest's new title leaves the address where it is: an entry's address is the host's (#6936).
    expect(r.state.collections.posts.entries.en_draft1).toMatchObject({
      title: 'Summer',
      slug: state.collections.posts.entries.en_draft1.slug,
      featuredImage: 'pic2',
      draft: true
    });
    // The host's own rename moves it, since no export has delivered it.
    expect(applyOperations(state, ops).state.collections.posts.entries.en_draft1.slug).toBe('summer');
  });

  it('refuses a published entry, an entry unpublished, redated, moved or deleted, and a new collection', () => {
    const state = project();
    const forged = (change: (s: ProjectState) => void) => {
      const s = structuredClone(state);
      change(s);
      return guestEditProblem(state, s);
    };
    expect(forged((s) => (s.collections.posts.entries.en_draft1.draft = false))).toMatch(/publish/);
    expect(forged((s) => (s.collections.posts.entries.en_live01.draft = true))).toMatch(/publish/);
    expect(forged((s) => (s.collections.posts.entries.en_live01.publishedAt = '2020-01-01'))).not.toBeNull();
    expect(forged((s) => (s.collections.posts.entries.en_live01.slug = 'elsewhere'))).not.toBeNull();
    expect(forged((s) => (s.collections.posts.entries.en_live01.seo = { canonical: 'https://example.com/' }))).not.toBeNull();
    expect(forged((s) => delete s.collections.posts.entries.en_draft1)).toMatch(/delete/);
    expect(forged((s) => (s.collections.news = structuredClone(s.collections.posts)))).toMatch(/collection/);
    const r = applyOperations(state, [{ type: 'entry.create', collectionId: 'posts', entryId: 'en_new001', title: 'Autumn' }]);
    const published = structuredClone(r.state);
    published.collections.posts.entries.en_new001.draft = false;
    expect(guestEditProblem(state, published)).toMatch(/publish/);
  });

  it('refuses a new entry under an ID an old address is kept working for, which would take that address over', () => {
    const state = project();
    const kept = structuredClone(state);
    kept.site.redirects = [{ from: '/blog/old-post/', entryId: 'en_gone01' }];
    // Under another title, at another address: the ID alone is what the kept address follows.
    const r = applyOperations(kept, [{ type: 'entry.create', collectionId: 'posts', entryId: 'en_gone01', title: 'Something new' }]);
    expect(guestEditProblem(kept, r.state)).toMatch(/taken/);
    const delivered = structuredClone(state);
    delivered.published = { pages: {}, entries: { '/blog/old-post/': 'en_gone01' } };
    expect(
      guestEditProblem(
        delivered,
        applyOperations(delivered, [{ type: 'entry.create', collectionId: 'posts', entryId: 'en_gone01', title: 'Old post' }]).state
      )
    ).toMatch(/taken/);
  });
});

describe('a published entry is the host’s alone (#4323)', () => {
  /** Why the host refuses a guest's batch, applied to the project as it is now, for either writing role; null when it is allowed. */
  const refused = (state: ProjectState, ops: EditOperation[]) =>
    guestEditProblem(state, applyOperations(state, ops, { guest: true }).state);

  it('refuses any change to a published entry’s words, pictures, fields or search text', () => {
    const state = project();
    for (const field of [
      { title: 'Spring is here' },
      { body: 'We open in **April**.' },
      { excerpt: 'April.' },
      { authors: [{ credit: 'Ana' }] },
      { seoTitle: 'Open in April' },
      { description: 'Doors open.' },
      { featuredImageAlt: 'The front door' },
      { featuredImageDecorative: true },
      { featuredImage: null },
      { socialImage: 'pic1' }
    ] as const)
      expect(
        refused(state, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', ...field } as EditOperation]),
        JSON.stringify(field)
      ).toMatch(/published/);
    // The copy editor's own check never lets it through either.
    expect(copyEdit(state, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', title: 'Spring is here' }])).toMatch(
      /published/
    );
    // A record published in a collection of records is as much the host's.
    const record = applyOperations(state, [{ type: 'entry.update', collectionId: 'services', entryId: 'en_serv01', draft: false }]).state;
    expect(
      refused(record, [{ type: 'entry.update', collectionId: 'services', entryId: 'en_serv01', values: { summary: 'Mended.' } }])
    ).toMatch(/published/);
  });

  it('refuses a batch that writes a draft and a published entry whole', () => {
    const state = project();
    const draft: EditOperation = { type: 'entry.update', collectionId: 'posts', entryId: 'en_draft1', title: 'Summer plans, revised' };
    const live: EditOperation = { type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', body: 'Rewritten.' };
    expect(refused(state, [draft])).toBeNull();
    expect(refused(state, [draft, live])).toMatch(/published/);
    expect(refused(state, [live, draft])).toMatch(/published/);
    // A new draft beside it does not carry the published entry's change either.
    expect(refused(state, [{ type: 'entry.create', collectionId: 'posts', entryId: 'en_new001', title: 'Autumn' }, live])).toMatch(
      /published/
    );
    // Nor a draft in one collection the published record of another.
    const record = applyOperations(state, [{ type: 'entry.update', collectionId: 'services', entryId: 'en_serv01', draft: false }]).state;
    const mended: EditOperation = { type: 'entry.update', collectionId: 'services', entryId: 'en_serv01', values: { summary: 'Mended.' } };
    expect(refused(record, [draft])).toBeNull();
    expect(refused(record, [draft, mended])).toMatch(/published/);
  });

  it('refuses an edit written against a draft the host has published since', () => {
    const state = project();
    const ops: EditOperation[] = [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_draft1', title: 'Summer plans', body: 'Late changes.' }
    ];
    expect(refused(state, ops)).toBeNull();
    // The host publishes the draft before the guest's edit is saved: the edit lands on a published entry, and is refused.
    const published = applyOperations(state, [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_draft1', draft: false, publishedAt: '2026-06-01' }
    ]).state;
    expect(refused(published, ops)).toMatch(/published/);
    expect(copyEdit(published, ops)).toMatch(/published/);
  });

  it('still lets either role write a draft and add one, and leaves a published entry nobody touched alone', () => {
    const state = project();
    const ops: EditOperation[] = [
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_draft1',
        title: 'Summer plans',
        body: 'We open in **June**.',
        excerpt: 'June.',
        seoTitle: 'Open in June',
        description: 'Doors open.'
      },
      { type: 'entry.update', collectionId: 'services', entryId: 'en_serv01', values: { summary: 'We mend things.' } },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_new001', title: 'Autumn', draft: true },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_new001', body: 'Leaves fall.' }
    ];
    expect(refused(state, ops)).toBeNull();
    expect(copyEdit(state, ops)).toBeNull();
    expect(applyOperations(state, ops).state.collections.posts.entries.en_live01).toBe(state.collections.posts.entries.en_live01);
    // A published entry the batch leaves as it was, though not the very same object, is not changed by it.
    expect(guestEditProblem(state, structuredClone(state))).toBeNull();
  });
});
