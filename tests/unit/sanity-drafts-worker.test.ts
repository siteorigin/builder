/**
 * Editing a Sanity source's drafts (#4651), as the sync worker does it, against a stand-in Sanity API of the test's own:
 * each change is one transaction, sent only while the document is still as the author was shown it, guarded again by
 * the revisions Sanity checks; edits write only the draft, and the published document changes only by Publish and
 * Unpublish. The editing token goes only to the project's API, and never comes back in a reply.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { detailsPatch, publishedCopy, runDraftRequest, SANITY_DRAFT_API, type DraftAction } from '../../src/main/sources/sanity-drafts';
import type { DraftReply } from '../../src/main/sources/protocol';
import { MAX_DETAIL_TEXT, type DraftField, type DraftRichText } from '@shared/sanity-drafts';

const TOKEN = 'sk-editor-7f6e5d4c3b2a1908';
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

interface Seen {
  method: string;
  url: URL;
  headers: IncomingMessage['headers'];
  body: string;
  /** The body as it was sent, byte for byte. */
  raw: Buffer;
}

type Doc = Record<string, unknown> & { _id: string; _rev: string };

/**
 * A stand-in Sanity API holding `docs`: it reads documents by ID, and answers a change with a transaction, or with 409
 * when `refuse` says so. Every request is in `seen`.
 */
async function sanity(
  docs: Doc[],
  opts: {
    refuse?: boolean;
    dropPost?: boolean;
    omitted?: unknown[];
    queries?: Record<string, unknown[]>;
    after?: Doc[];
    /** The draft as it was at a revision, beyond its own ID and revision. */
    was?: Record<string, unknown>;
    /** Once a change was made, reading documents never answers. */
    hangAfter?: boolean;
    /** The dataset is not there: reading documents and querying answer 404. */
    noDataset?: boolean;
    /** What an upload to the assets is answered with, and its status. */
    asset?: { body: unknown; status?: number; redirect?: boolean };
  } = {}
) {
  const seen: Seen[] = [];
  /** What it holds now: `after` once a change was made. */
  let held = docs;
  let changed = false;
  let origin = '';
  const s = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', origin);
      const raw = Buffer.concat(chunks);
      const body = raw.toString('utf8');
      seen.push({ method: req.method ?? 'GET', url, headers: req.headers, body, raw });
      answer(req.method ?? 'GET', url, body, res);
    });
  });
  const send = (res: ServerResponse, b: unknown, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(b));
  };
  const answer = (method: string, url: URL, body: string, res: ServerResponse) => {
    const path = url.pathname.replace(`/${SANITY_DRAFT_API}/`, '');
    if (method === 'POST' && opts.dropPost) return void res.destroy();
    if (path.startsWith('assets/')) {
      if (opts.asset?.redirect) {
        res.writeHead(307, { location: `${origin}/elsewhere` });
        return void res.end();
      }
      return send(res, opts.asset?.body ?? { error: 'no' }, opts.asset?.status ?? 200);
    }
    if (opts.noDataset && (path.startsWith('data/doc/') || path.startsWith('data/query/'))) return send(res, { error: 'not found' }, 404);
    if (path.startsWith('data/doc/production/')) {
      if (opts.hangAfter && changed) return;
      const ids = decodeURIComponent(path.slice('data/doc/production/'.length)).split(',');
      return send(res, { documents: held.filter((d) => ids.includes(d._id)), omitted: opts.omitted ?? [] });
    }
    if (path === 'data/mutate/production' || path === 'data/actions/production') {
      if (opts.refuse) return send(res, { error: { description: `Document revision mismatch; token ${TOKEN}` } }, 409);
      if (opts.after) held = opts.after;
      changed = true;
      return send(res, { transactionId: 'tx-after', results: [] });
    }
    if (path === 'data/query/production') {
      const perspective = url.searchParams.get('perspective') ?? '';
      if (method === 'POST') {
        const { params } = JSON.parse(body) as { params: { ids: string[] } };
        return send(res, { result: docs.filter((d) => params.ids.includes(d._id)).map((d) => ({ _id: d._id })) });
      }
      return send(res, { result: opts.queries?.[perspective] ?? [] });
    }
    if (path.startsWith('data/history/production/transactions/')) {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      return void res.end(
        [
          { id: 'rev-3', timestamp: '2026-11-30T10:00:00Z', author: 'p1', documentIDs: ['drafts.post-1'] },
          { id: 'rev-2', timestamp: '2026-11-29T10:00:00Z', author: 'p1', documentIDs: ['post-1', 'drafts.post-1'] },
          { id: 'rev-x', timestamp: '2026-11-28T10:00:00Z', author: 'p1', documentIDs: ['other'] }
        ]
          .map((l) => JSON.stringify(l))
          .join('\n') + '\n'
      );
    }
    if (path === 'data/history/production/documents/drafts.post-1')
      return send(res, {
        documents: [{ _id: 'drafts.post-1', _rev: url.searchParams.get('revision'), ...(opts.was ?? { title: 'Older title', rating: 3 }) }]
      });
    send(res, { error: 'not found' }, 404);
  };
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const addr = s.address();
  origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  return { origin, seen, posts: () => seen.filter((r) => r.method === 'POST' && !r.url.pathname.includes('/query/')) };
}

const FIELDS: DraftField[] = [
  { key: 'title', label: 'Title', kind: 'text', path: 'title', required: true },
  { key: 'slug', label: 'Address (slug)', kind: 'slug', path: 'slug.current', required: false },
  { key: 'value:rating', label: 'Rating', kind: 'number', path: 'rating', required: false },
  { key: 'description', label: 'Search description', kind: 'paragraph', path: 'seo.description', required: false }
];

const run = (origin: string, action: DraftAction, fields = FIELDS, deps: { rereadMs?: number } = {}): Promise<DraftReply> =>
  runDraftRequest(
    {
      id: 1,
      mode: 'draft',
      config: {
        projectId: 'abc123',
        dataset: 'production',
        groq: '*[_type == "post"]',
        editing: 'drafts',
        credentials: { writeToken: { $secret: 'editor' } }
      },
      secrets: { editor: TOKEN },
      fields,
      titlePath: 'title',
      action
    },
    { env: { endpoints: { sanity: origin } }, ...deps }
  );

const body = (r: Seen) => JSON.parse(r.body) as Record<string, unknown>;
const published: Doc = {
  _id: 'post-1',
  _rev: 'p1',
  _type: 'post',
  title: 'Live title',
  slug: { _type: 'slug', current: 'live' },
  rating: 4
};
const draft: Doc = {
  _id: 'drafts.post-1',
  _rev: 'd1',
  _type: 'post',
  title: 'Draft title',
  slug: { _type: 'slug', current: 'live' },
  rating: 5
};

describe('saving a draft', () => {
  it('patches an existing draft, guarded by the revision shown, with only what changed, signed in with the editing token', async () => {
    const api = await sanity([published, draft]);
    const r = await run(api.origin, {
      kind: 'save',
      id: 'post-1',
      base: { published: 'p1', draft: 'd1' },
      values: { title: 'New title', 'value:rating': 5, slug: 'live', description: 'About it' }
    });
    expect(r.ok).toBe(true);
    const [post] = api.posts();
    expect(post.url.pathname).toBe(`/${SANITY_DRAFT_API}/data/mutate/production`);
    expect(post.url.searchParams.get('visibility')).toBe('sync');
    expect(body(post)).toEqual({
      mutations: [{ patch: { id: 'drafts.post-1', ifRevisionID: 'd1', set: { title: 'New title', seo: { description: 'About it' } } } }]
    });
    expect(api.seen.every((s) => s.headers.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(r.ok && r.draft.kind).toBe('committed');
  });

  it('makes the draft from the published document as shown, in one transaction with the edit, when it has none', async () => {
    const api = await sanity([published]);
    await run(api.origin, { kind: 'save', id: 'post-1', base: { published: 'p1', draft: null }, values: { title: 'Edited' } });
    const [post] = api.posts();
    expect(post.url.pathname).toBe(`/${SANITY_DRAFT_API}/data/actions/production`);
    expect(body(post)).toEqual({
      actions: [
        {
          actionType: 'sanity.action.document.version.create',
          publishedId: 'post-1',
          baseId: 'post-1',
          versionId: 'drafts.post-1',
          ifBaseRevisionId: 'p1'
        },
        {
          actionType: 'sanity.action.document.edit',
          publishedId: 'post-1',
          versionId: 'drafts.post-1',
          patch: { set: { title: 'Edited' } }
        }
      ],
      visibility: 'sync'
    });
  });

  it('refuses as a conflict, sending nothing, when the document changed since it was shown', async () => {
    const api = await sanity([published, { ...draft, _rev: 'd2' }]);
    const r = await run(api.origin, { kind: 'save', id: 'post-1', base: { published: 'p1', draft: 'd1' }, values: { title: 'Mine' } });
    expect(r).toEqual({ id: 1, ok: false, code: 'conflict' });
    expect(api.posts()).toEqual([]);
  });

  it('says conflict when Sanity refuses the guard itself (409), and never passes on what Sanity said', async () => {
    const api = await sanity([published, draft], { refuse: true });
    const r = await run(api.origin, { kind: 'save', id: 'post-1', base: { published: 'p1', draft: 'd1' }, values: { title: 'Mine' } });
    expect(r).toEqual({ id: 1, ok: false, code: 'conflict' });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it('says it does not know when a change was sent and no answer came', async () => {
    const api = await sanity([published, draft], { dropPost: true });
    const r = await run(api.origin, { kind: 'save', id: 'post-1', base: { published: 'p1', draft: 'd1' }, values: { title: 'Mine' } });
    expect(r).toMatchObject({ ok: false, code: 'unknown' });
  });

  it('treats a document the token may not read as refused, never as missing (its draft could be written over)', async () => {
    const api = await sanity([published], { omitted: [{ id: 'drafts.post-1', reason: 'permission' }] });
    const r = await run(api.origin, { kind: 'save', id: 'post-1', base: { published: 'p1', draft: null }, values: { title: 'x' } });
    expect(r).toMatchObject({ ok: false, code: 'auth' });
    expect(api.seen.map((x) => x.method)).toEqual(['GET']);
  });

  it('refuses an ID that is no published document’s, before anything is asked', async () => {
    const api = await sanity([]);
    for (const id of ['drafts.post-1', 'versions.r1.post-1', '../x'])
      expect(await run(api.origin, { kind: 'read', id })).toMatchObject({ ok: false, code: 'invalid' });
    expect(api.seen).toEqual([]);
  });
});

describe('a change Sanity confirmed', () => {
  it('is answered as made when reading the document again never answers, before the request’s own deadline', async () => {
    const api = await sanity([published, draft], { hangAfter: true });
    const r = await run(
      api.origin,
      { kind: 'save', id: 'post-1', base: { published: 'p1', draft: 'd1' }, values: { title: 'New' } },
      FIELDS,
      {
        rereadMs: 200
      }
    );
    expect(r).toEqual({ id: 1, ok: true, draft: { kind: 'committed', document: null } });
  });
});

describe('publishing, discarding and unpublishing', () => {
  it('publishes with Sanity’s own Publish, guarded by both revisions', async () => {
    const api = await sanity([published, draft]);
    const r = await run(api.origin, { kind: 'publish', id: 'post-1', base: { published: 'p1', draft: 'd1' } });
    expect(r.ok).toBe(true);
    expect(body(api.posts()[0])).toEqual({
      actions: [
        {
          actionType: 'sanity.action.document.publish',
          publishedId: 'post-1',
          versionId: 'drafts.post-1',
          ifVersionRevisionId: 'd1',
          ifPublishedRevisionId: 'p1'
        }
      ],
      visibility: 'sync'
    });
  });

  it('publishes a never-published draft by creating it (which a published copy made meanwhile refuses) and deleting the draft read', async () => {
    const api = await sanity([
      { ...draft, _updatedAt: '2026-11-30', ref: { _type: 'reference', _ref: 'a', _weak: true, _strengthenOnPublish: { type: 'author' } } }
    ]);
    await run(api.origin, { kind: 'publish', id: 'post-1', base: { published: null, draft: 'd1' } });
    expect(body(api.posts()[0])).toEqual({
      mutations: [
        {
          create: {
            _id: 'post-1',
            _type: 'post',
            title: 'Draft title',
            slug: { _type: 'slug', current: 'live' },
            rating: 5,
            ref: { _type: 'reference', _ref: 'a' }
          }
        },
        { delete: { id: 'drafts.post-1', ifRevisionID: 'd1' } }
      ]
    });
  });

  it('refuses to publish, detail by detail, a draft missing what its collection needs, sending nothing', async () => {
    const api = await sanity([published, { ...draft, title: '  ' }]);
    const r = await run(api.origin, { kind: 'publish', id: 'post-1', base: { published: 'p1', draft: 'd1' } });
    expect(r).toEqual({
      id: 1,
      ok: false,
      code: 'incomplete',
      errors: [{ key: 'title', message: 'Title is needed before it can be published.' }]
    });
    expect(api.posts()).toEqual([]);
  });

  it('discards only the draft read, while the published document is still the one read', async () => {
    const api = await sanity([published, draft], { after: [published] });
    const r = await run(api.origin, { kind: 'discard', id: 'post-1', base: { published: 'p1', draft: 'd1' } });
    // Unpublished meanwhile, the draft would be the document's last copy: the guard refuses, and nothing is deleted.
    expect(body(api.posts()[0])).toEqual({
      mutations: [
        { patch: { id: 'post-1', ifRevisionID: 'p1', unset: ['_revision_lock_pseudo_field_'] } },
        { delete: { id: 'drafts.post-1', ifRevisionID: 'd1' } }
      ]
    });
    expect(r.ok && r.draft).toMatchObject({ kind: 'committed', document: { revisions: { published: 'p1', draft: null } } });
  });

  it('never calls a document gone after Publish or Unpublish: one changed again meanwhile is shown as not read', async () => {
    const api = await sanity([published, draft], { after: [] });
    const r = await run(api.origin, { kind: 'publish', id: 'post-1', base: { published: 'p1', draft: 'd1' } });
    expect(r.ok && r.draft).toEqual({ kind: 'committed', document: null });
  });

  it('deletes a never-published document by discarding its draft, and says it is gone', async () => {
    const api = await sanity([draft], { after: [] });
    const r = await run(api.origin, { kind: 'discard', id: 'post-1', base: { published: null, draft: 'd1' } });
    expect(body(api.posts()[0])).toEqual({ mutations: [{ delete: { id: 'drafts.post-1', ifRevisionID: 'd1' } }] });
    expect(r.ok && r.draft).toEqual({ kind: 'committed', document: null, gone: true });
  });

  it('refuses to discard, sending nothing, once the document was published or unpublished since it was read', async () => {
    const api = await sanity([published, draft]);
    const r = await run(api.origin, { kind: 'discard', id: 'post-1', base: { published: null, draft: 'd1' } });
    expect(r).toMatchObject({ ok: false, code: 'conflict' });
    expect(api.posts()).toEqual([]);
  });

  it('unpublishes with Sanity’s own Unpublish, keeping the document as a draft', async () => {
    const api = await sanity([published]);
    await run(api.origin, { kind: 'unpublish', id: 'post-1', base: { published: 'p1', draft: null } });
    expect(body(api.posts()[0])).toEqual({
      actions: [
        {
          actionType: 'sanity.action.document.version.create',
          publishedId: 'post-1',
          baseId: 'post-1',
          versionId: 'drafts.post-1',
          ifBaseRevisionId: 'p1'
        },
        { actionType: 'sanity.action.document.unpublish', publishedId: 'post-1', versionId: 'drafts.post-1' }
      ],
      visibility: 'sync'
    });
  });

  it('unpublishes a document with a draft only while that draft is still the one read', async () => {
    const api = await sanity([published, draft]);
    await run(api.origin, { kind: 'unpublish', id: 'post-1', base: { published: 'p1', draft: 'd1' } });
    expect(body(api.posts()[0])).toEqual({
      mutations: [
        { patch: { id: 'drafts.post-1', ifRevisionID: 'd1', unset: ['_revision_lock_pseudo_field_'] } },
        { delete: { id: 'post-1', ifRevisionID: 'p1' } }
      ]
    });
  });
});

describe('reading', () => {
  it('lists the query’s documents once each, by published ID, with which versions each has', async () => {
    const api = await sanity([published, draft, { _id: 'drafts.post-2', _rev: 'x', title: 'Fresh' }], {
      queries: {
        drafts: [
          { _id: 'drafts.post-1', title: 'Draft title' },
          { _id: 'drafts.post-2', title: 'Fresh' }
        ],
        published: [{ _id: 'post-1', title: 'Live title' }]
      }
    });
    const r = await run(api.origin, { kind: 'list' });
    expect(r.ok && r.draft).toEqual({
      kind: 'list',
      rows: [
        { id: 'post-1', title: 'Draft title', published: true, draft: true },
        { id: 'post-2', title: 'Fresh', published: false, draft: true }
      ],
      total: 2
    });
  });

  it('never takes a dataset that is not there (404) for a document gone', async () => {
    const api = await sanity([published, draft], { noDataset: true });
    expect(await run(api.origin, { kind: 'read', id: 'post-1' })).toEqual({ id: 1, ok: false, code: 'failed' });
    expect(await run(api.origin, { kind: 'list' })).toEqual({ id: 1, ok: false, code: 'failed' });
  });

  it('leaves out a title too long to show rather than cutting it, so no part of a longer text is shown', async () => {
    const fits = 'y'.repeat(200);
    const api = await sanity([published, { ...published, _id: 'post-2' }], {
      queries: {
        drafts: [],
        published: [
          { _id: 'post-1', title: 'x'.repeat(201) },
          { _id: 'post-2', title: fits }
        ]
      }
    });
    const r = await run(api.origin, { kind: 'list' });
    expect(r.ok && r.draft.kind === 'list' && r.draft.rows.map((x) => x.title)).toEqual(['', fits]);
  });

  it('reads a document’s versions, keeping a detail it holds in a shape it cannot edit as shown only', async () => {
    const api = await sanity([published, { ...draft, rating: 'five' }]);
    const r = await run(api.origin, { kind: 'read', id: 'post-1' });
    expect(r.ok && r.draft).toEqual({
      kind: 'read',
      document: {
        id: 'post-1',
        revisions: { published: 'p1', draft: 'd1' },
        published: { title: 'Live title', slug: 'live', 'value:rating': 4 },
        draft: { title: 'Draft title', slug: 'live' },
        locked: ['value:rating']
      }
    });
  });

  it('lists the document’s own changes, newest first, and reads a version as it was at one', async () => {
    const api = await sanity([published, draft]);
    const h = await run(api.origin, { kind: 'history', id: 'post-1' });
    expect(h.ok && h.draft).toEqual({
      kind: 'history',
      rows: [
        { revision: 'rev-3', at: '2026-11-30T10:00:00.000Z', variant: 'draft' },
        { revision: 'rev-2', at: '2026-11-29T10:00:00.000Z', variant: 'published' },
        { revision: 'rev-2', at: '2026-11-29T10:00:00.000Z', variant: 'draft' }
      ]
    });
    const v = await run(api.origin, { kind: 'revision', id: 'post-1', variant: 'draft', revision: 'rev-3' });
    expect(v.ok && v.draft).toEqual({ kind: 'revision', details: { title: 'Older title', 'value:rating': 3 }, locked: [] });
  });

  it('shows text longer than the editor shows as edited in Sanity Studio only', async () => {
    const api = await sanity([published, { ...draft, title: 'x'.repeat(MAX_DETAIL_TEXT + 1) }]);
    const r = await run(api.origin, { kind: 'read', id: 'post-1' });
    expect(r.ok && r.draft).toMatchObject({ kind: 'read', document: { locked: ['title'] } });
  });

  it('says which details a version held in a shape it cannot show, so a restore leaves them as they are', async () => {
    const api = await sanity([published, draft], { was: { title: 'Older title', rating: { score: 3 }, seo: 'flat' } });
    const v = await run(api.origin, { kind: 'revision', id: 'post-1', variant: 'draft', revision: 'rev-3' });
    expect(v.ok && v.draft).toEqual({ kind: 'revision', details: { title: 'Older title' }, locked: ['value:rating', 'description'] });
  });
});

describe('the patch a save sends', () => {
  it('sets a detail under an object the document lacks with that object, a slug’s with its type, and merges two under one', () => {
    const fields: DraftField[] = [
      { key: 'slug', label: 'Slug', kind: 'slug', path: 'slug.current', required: false },
      { key: 'seoTitle', label: 'Search title', kind: 'text', path: 'seo.title', required: false },
      { key: 'description', label: 'Search description', kind: 'paragraph', path: 'seo.description', required: false }
    ];
    expect(detailsPatch({ _id: 'x' }, fields, { slug: ' new-one ', seoTitle: 'T', description: 'D' })).toEqual({
      set: { slug: { _type: 'slug', current: 'new-one' }, seo: { title: 'T', description: 'D' } }
    });
  });

  it('unsets a detail emptied, and sends nothing when nothing changed', () => {
    expect(detailsPatch({ _id: 'x', title: 'A', rating: 2 }, FIELDS, { title: 'A', 'value:rating': null })).toEqual({ unset: ['rating'] });
    expect(detailsPatch({ _id: 'x', title: 'A' }, FIELDS, { title: 'A' })).toBeNull();
  });

  it('refuses a value for a detail it does not edit, or one its kind cannot hold', () => {
    expect(() => detailsPatch({ _id: 'x' }, FIELDS, { body: 'x' })).toThrow();
    expect(() => detailsPatch({ _id: 'x' }, FIELDS, { 'value:rating': 'many' as never })).toThrow();
    expect(() => detailsPatch({ _id: 'x', rating: [1] }, FIELDS, { 'value:rating': 3 })).toThrow();
  });

  it('copies a draft to publish without Sanity’s bookkeeping, strengthening references as Studio does', () => {
    expect(
      publishedCopy(
        {
          _id: 'drafts.a',
          _rev: 'r',
          _updatedAt: 'u',
          _type: 't',
          list: [{ _ref: 'b', _weak: true, _strengthenOnPublish: { type: 'x', weak: true } }]
        },
        'a'
      )
    ).toEqual({ _id: 'a', _type: 't', list: [{ _ref: 'b', _weak: true }] });
  });
});

describe('a document’s text (#4652)', () => {
  const TEXT: DraftField = { key: 'body', label: 'Text', kind: 'richtext', path: 'body', required: false };
  const WITH_TEXT = [...FIELDS, TEXT];
  const words = (key: string, text: string, marks: string[] = []) => ({
    _type: 'block',
    _key: key,
    style: 'normal',
    markDefs: marks.includes('h') ? [{ _type: 'highlight', _key: 'h' }] : [],
    children: [{ _type: 'span', _key: `${key}s`, text, marks }]
  });
  const picture = { _type: 'image', _key: 'img', asset: { _ref: 'image-a-1x1-png', _type: 'reference' }, alt: 'A heron' };
  const text = [words('a', 'Opening words', ['h']), picture, words('b', 'Closing words')];
  const shown: DraftRichText = {
    runs: [[{ type: 'p', spans: [{ text: 'Opening words' }] }], [{ type: 'p', spans: [{ text: 'Closing words' }] }]],
    kept: [{ key: 'img', label: 'Picture: A heron' }]
  };

  it('reads it as runs of words with the blocks it keeps between them, and a damaged one as shown only', async () => {
    const api = await sanity([
      { ...published, body: text },
      { ...draft, body: [{ _type: 'block', _key: 'x', children: 'damaged' }] }
    ]);
    const r = await run(api.origin, { kind: 'read', id: 'post-1' }, WITH_TEXT);
    expect(r.ok && r.draft.kind === 'read' && r.draft.document.published?.body).toEqual(shown);
    expect(r.ok && r.draft.kind === 'read' && r.draft.document.draft && 'body' in r.draft.document.draft).toBe(false);
    expect(r.ok && r.draft.kind === 'read' && r.draft.document.locked).toEqual(['body']);
    const fine = await sanity([
      { ...published, body: text },
      { ...draft, body: text }
    ]);
    const ok = await run(fine.origin, { kind: 'read', id: 'post-1' }, WITH_TEXT);
    expect(ok.ok && ok.draft.kind === 'read' && ok.draft.document.draft?.body).toEqual(shown);
    expect(ok.ok && ok.draft.kind === 'read' && ok.draft.document.locked).toEqual([]);
    // A text the draft holds is edited, whatever the published document holds there.
    const older = await sanity([
      { ...published, body: 'Old words' },
      { ...draft, body: text }
    ]);
    const mixed = await run(older.origin, { kind: 'read', id: 'post-1' }, WITH_TEXT);
    expect(mixed.ok && mixed.draft.kind === 'read' && mixed.draft.document.locked).toEqual([]);
  });

  it('starts a text where there is none only when the source says its text is Portable Text', async () => {
    const none = await sanity([published, { ...draft, body: [] }]);
    const absent = await run(none.origin, { kind: 'read', id: 'post-1' }, WITH_TEXT);
    expect(absent.ok && absent.draft.kind === 'read' && absent.draft.document.locked).toEqual(['body']);
    const started = { body: { runs: [[{ type: 'p' as const, spans: [{ text: 'New words' }] }]], kept: [] } };
    expect(() => detailsPatch(draft, WITH_TEXT, started)).toThrow('invalid');
    const said = [...FIELDS, { ...TEXT, startable: true }];
    const open = await run(none.origin, { kind: 'read', id: 'post-1' }, said);
    expect(open.ok && open.draft.kind === 'read' && open.draft.document.locked).toEqual([]);
    expect(detailsPatch(draft, said, started)).toEqual({
      set: { body: [expect.objectContaining({ _type: 'block', children: [expect.objectContaining({ text: 'New words' })] })] }
    });
  });

  it('saves an edit into the draft as Portable Text, keeping the picture and the marks it does not edit', async () => {
    const api = await sanity([published, { ...draft, body: text }]);
    const r = await run(
      api.origin,
      {
        kind: 'save',
        id: 'post-1',
        base: { published: 'p1', draft: 'd1' },
        values: {
          body: {
            runs: [
              [{ type: 'p', spans: [{ text: 'Opening words, longer' }] }],
              [
                { type: 'p', spans: [{ text: 'Closing words' }] },
                { type: 'ul', items: [[{ text: 'A new item' }]] }
              ]
            ],
            kept: shown.kept
          }
        }
      },
      WITH_TEXT
    );
    expect(r.ok).toBe(true);
    expect(api.posts()).toHaveLength(1);
    const sent = body(api.posts()[0]) as {
      mutations: Array<{ patch: { id: string; ifRevisionID: string; set: { body: Array<Record<string, unknown>> } } }>;
    };
    const patch = sent.mutations[0].patch;
    expect(patch.id).toBe('drafts.post-1');
    expect(patch.ifRevisionID).toBe('d1');
    expect(Object.keys(patch.set)).toEqual(['body']);
    const written = patch.set.body;
    expect(written.map((b) => b._key)).toEqual(['a', 'img', 'b', expect.stringMatching(/^[0-9a-f]{12}$/)]);
    expect(written[0]).toMatchObject({
      markDefs: [{ _type: 'highlight', _key: 'h' }],
      children: [
        { _key: 'as', text: 'Opening words', marks: ['h'] },
        { text: ', longer', marks: [] }
      ]
    });
    expect(written[1]).toEqual(picture);
    expect(written[2]).toEqual(text[2]);
    expect(written[3]).toMatchObject({
      _type: 'block',
      style: 'normal',
      listItem: 'bullet',
      level: 1,
      markDefs: [],
      children: [{ _type: 'span', marks: [], text: 'A new item' }]
    });
  });

  it('makes the draft from the published document with its text written in, in one transaction', async () => {
    const api = await sanity([{ ...published, body: text }]);
    await run(
      api.origin,
      {
        kind: 'save',
        id: 'post-1',
        base: { published: 'p1', draft: null },
        values: { body: { ...shown, runs: [[], shown.runs[1]] } }
      },
      WITH_TEXT
    );
    const sent = body(api.posts()[0]) as { actions: Array<{ actionType: string; patch?: { set: { body: unknown } } }> };
    expect(sent.actions.map((a) => a.actionType)).toEqual(['sanity.action.document.version.create', 'sanity.action.document.edit']);
    expect(sent.actions[1].patch?.set.body).toEqual([picture, text[2]]);
  });

  it('sends nothing when the text is as it was, or when only another detail changed', async () => {
    const api = await sanity([published, { ...draft, body: text }]);
    const same = await run(
      api.origin,
      { kind: 'save', id: 'post-1', base: { published: 'p1', draft: 'd1' }, values: { body: shown } },
      WITH_TEXT
    );
    expect(same.ok && same.draft.kind).toBe('committed');
    expect(api.posts()).toEqual([]);
    expect(detailsPatch({ ...draft, body: text }, WITH_TEXT, { title: 'Other' })).toEqual({ set: { title: 'Other' } });
  });

  it('refuses an edit of another layout of kept blocks, or of a text it shows only, sending nothing', async () => {
    const api = await sanity([published, { ...draft, body: text }]);
    const other = await run(
      api.origin,
      {
        kind: 'save',
        id: 'post-1',
        base: { published: 'p1', draft: 'd1' },
        values: { body: { runs: shown.runs, kept: [{ key: 'gone', label: 'Picture' }] } }
      },
      WITH_TEXT
    );
    expect(other).toMatchObject({ ok: false, code: 'invalid' });
    expect(api.posts()).toEqual([]);
    expect(() => detailsPatch({ ...draft, body: 'a string' }, WITH_TEXT, { body: { runs: [[]], kept: [] } })).toThrow('invalid');
    expect(() => detailsPatch({ ...draft, body: text }, WITH_TEXT, { body: 'words' })).toThrow('invalid');
  });

  it('refuses a text it could not write as written beside the text, sending nothing', async () => {
    const api = await sanity([published, { ...draft, body: text }]);
    const r = await run(
      api.origin,
      {
        kind: 'save',
        id: 'post-1',
        base: { published: 'p1', draft: 'd1' },
        values: {
          body: {
            runs: [[{ type: 'p', spans: [{ text: 'x', link: { type: 'url', target: 'https://%20' } }] }], shown.runs[1]],
            kept: shown.kept
          }
        }
      },
      WITH_TEXT
    );
    expect(r).toMatchObject({
      ok: false,
      code: 'incomplete',
      errors: [{ key: 'body', message: expect.stringContaining('would not read back') }]
    });
    expect(api.posts()).toEqual([]);
  });

  it('clears the text when every word is taken out and it keeps no block, and keeps the blocks it does', () => {
    expect(detailsPatch({ ...draft, body: [words('a', 'Only')] }, WITH_TEXT, { body: { runs: [[]], kept: [] } })).toEqual({
      unset: ['body']
    });
    expect(detailsPatch({ ...draft, body: text }, WITH_TEXT, { body: { runs: [[], []], kept: shown.kept } })).toEqual({
      set: { body: [picture] }
    });
  });
});

describe('pictures and files (#4653)', () => {
  const MEDIA: DraftField[] = [
    { key: 'title', label: 'Title', kind: 'text', path: 'title', required: true },
    { key: 'featuredImage', label: 'Featured image', kind: 'image', path: 'mainImage', required: false },
    { key: 'value:episode', label: 'Episode', kind: 'file', path: 'episode', required: false }
  ];
  const IMG = 'image-abc123-800x600-jpg';
  const NEXT = 'image-def456-1200x800-png';
  const picture = (extra: Record<string, unknown> = {}) => ({
    _type: 'image',
    asset: { _type: 'reference', _ref: IMG },
    alt: 'A raised bed',
    caption: 'Spring',
    crop: { top: 0.1, bottom: 0, left: 0, right: 0 },
    hotspot: { x: 0.5, y: 0.5, width: 0.3, height: 0.3 },
    ...extra
  });

  it('reads a picture and a file by their assets, and one it cannot edit as shown only', async () => {
    const api = await sanity([
      { ...published, mainImage: picture(), episode: { _type: 'file', asset: { _ref: 'file-f00d-mp3' } } },
      { ...draft, mainImage: { _upload: { progress: 10 }, alt: 'x' }, episode: 'https://cdn.example/a.mp3' }
    ]);
    const r = await run(api.origin, { kind: 'read', id: 'post-1' }, MEDIA);
    expect(r.ok && r.draft.kind === 'read' && r.draft.document).toMatchObject({
      published: { title: 'Live title', featuredImage: { ref: IMG }, 'value:episode': { ref: 'file-f00d-mp3' } },
      draft: { title: 'Draft title' },
      locked: ['featuredImage', 'value:episode']
    });
  });

  it('treats a picture with a description and no asset as none yet, and one of the wrong kind as shown only', async () => {
    const api = await sanity([
      {
        ...published,
        mainImage: { _type: 'image', alt: 'Waiting', asset: null },
        episode: { _upload: true, asset: { _ref: 'file-f00d-mp3' } }
      },
      { ...draft, mainImage: { _type: 'image', alt: 'Waiting' }, episode: { asset: { _ref: IMG } } }
    ]);
    const r = await run(api.origin, { kind: 'read', id: 'post-1' }, MEDIA);
    const d = r.ok && r.draft.kind === 'read' ? r.draft.document : null;
    expect(d?.draft).toEqual({ title: 'Draft title' });
    expect(d?.published).toEqual({ title: 'Live title' });
    expect(d?.locked).toEqual(['value:episode']);
  });

  it('replaces a picture’s asset keeping its description and caption, and clears its crop and hotspot', () => {
    const doc = { _id: 'drafts.post-1', mainImage: picture() };
    expect(detailsPatch(doc, MEDIA, { featuredImage: { ref: NEXT } })).toEqual({
      set: { 'mainImage.asset': { _type: 'reference', _ref: NEXT } },
      unset: ['mainImage.crop', 'mainImage.hotspot']
    });
    // The same asset again changes nothing: its crop and hotspot stay.
    expect(detailsPatch(doc, MEDIA, { featuredImage: { ref: IMG } })).toBeNull();
    // A hotspot alone is cleared alone.
    expect(
      detailsPatch({ _id: 'x', mainImage: { asset: { _ref: IMG }, hotspot: { x: 0.5 } } }, MEDIA, { featuredImage: { ref: NEXT } })
    ).toMatchObject({
      unset: ['mainImage.hotspot']
    });
    // A picture with no crop drawn has none to clear.
    expect(
      detailsPatch({ _id: 'x', mainImage: { _type: 'image', asset: { _ref: IMG }, alt: 'A' } }, MEDIA, { featuredImage: { ref: NEXT } })
    ).toEqual({
      set: { 'mainImage.asset': { _type: 'reference', _ref: NEXT } }
    });
  });

  it('makes the picture or file where there is none, and takes it out whole when removed', () => {
    expect(detailsPatch({ _id: 'x' }, MEDIA, { featuredImage: { ref: NEXT }, 'value:episode': { ref: 'file-f00d-mp3' } })).toEqual({
      set: {
        mainImage: { _type: 'image', asset: { _type: 'reference', _ref: NEXT } },
        episode: { _type: 'file', asset: { _type: 'reference', _ref: 'file-f00d-mp3' } }
      }
    });
    // Removed: its asset goes, with the crop and hotspot drawn on it; its description, caption and the rest stay.
    expect(detailsPatch({ _id: 'x', mainImage: { ...picture(), credit: 'Ann' } }, MEDIA, { featuredImage: null })).toEqual({
      unset: ['mainImage.asset', 'mainImage.crop', 'mainImage.hotspot']
    });
    expect(
      detailsPatch({ _id: 'x', episode: { _type: 'file', asset: { _ref: 'file-f00d-mp3' }, crop: 1 } }, MEDIA, { 'value:episode': null })
    ).toEqual({
      unset: ['episode.asset']
    });
  });

  it('refuses an asset of the other kind, or one for a picture it shows only', () => {
    expect(() => detailsPatch({ _id: 'x' }, MEDIA, { featuredImage: { ref: 'file-f00d-mp3' } })).toThrow();
    expect(() => detailsPatch({ _id: 'x' }, MEDIA, { 'value:episode': { ref: NEXT } })).toThrow();
    expect(() => detailsPatch({ _id: 'x', mainImage: 'https://cdn.example/a.jpg' }, MEDIA, { featuredImage: { ref: NEXT } })).toThrow();
  });

  it('saves a replaced picture into the draft guarded by its revision', async () => {
    const api = await sanity([published, { ...draft, mainImage: picture() }]);
    const r = await run(
      api.origin,
      { kind: 'save', id: 'post-1', base: { published: 'p1', draft: 'd1' }, values: { featuredImage: { ref: NEXT } } },
      MEDIA
    );
    expect(r.ok).toBe(true);
    expect(body(api.posts()[0])).toEqual({
      mutations: [
        {
          patch: {
            id: 'drafts.post-1',
            ifRevisionID: 'd1',
            set: { 'mainImage.asset': { _type: 'reference', _ref: NEXT } },
            unset: ['mainImage.crop', 'mainImage.hotspot']
          }
        }
      ]
    });
  });

  it('uploads a file’s bytes as they are to the dataset’s assets, signed in, and answers the asset made', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 255]);
    const api = await sanity([], {
      asset: { body: { document: { _id: NEXT, _type: 'sanity.imageAsset', url: 'https://cdn.sanity.io/x.png' } } }
    });
    const r = await run(
      api.origin,
      { kind: 'upload', id: 'post-1', asset: 'image', name: 'bed photo.png', type: 'image/png', bytes },
      MEDIA
    );
    expect(r).toEqual({ id: 1, ok: true, draft: { kind: 'uploaded', ref: NEXT } });
    const [post] = api.posts();
    expect(post.url.pathname).toBe(`/${SANITY_DRAFT_API}/assets/images/production`);
    expect(post.url.searchParams.get('filename')).toBe('bed photo.png');
    expect(post.headers['content-type']).toBe('image/png');
    expect(post.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(post.raw.equals(Buffer.from(bytes))).toBe(true);
    // Only the upload: no document is read or changed.
    expect(api.seen).toHaveLength(1);
  });

  it('uploads a recording to the files, and refuses an answer naming an asset of another kind', async () => {
    const bytes = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);
    const files = await sanity([], { asset: { body: { document: { _id: 'file-f00d-mp3' } } } });
    expect(
      await run(files.origin, { kind: 'upload', id: 'post-1', asset: 'file', name: 'ep.mp3', type: 'audio/mpeg', bytes }, MEDIA)
    ).toMatchObject({
      ok: true,
      draft: { kind: 'uploaded', ref: 'file-f00d-mp3' }
    });
    expect(files.posts()[0].url.pathname).toBe(`/${SANITY_DRAFT_API}/assets/files/production`);
    const wrong = await sanity([], { asset: { body: { document: { _id: NEXT } } } });
    expect(
      await run(wrong.origin, { kind: 'upload', id: 'post-1', asset: 'file', name: 'ep.mp3', type: 'audio/mpeg', bytes }, MEDIA)
    ).toMatchObject({
      ok: false,
      code: 'invalid'
    });
  });

  it('never follows a redirect of an upload, and says a refused one failed without Sanity’s words', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const moved = await sanity([], { asset: { body: {}, redirect: true } });
    expect(
      await run(moved.origin, { kind: 'upload', id: 'post-1', asset: 'image', name: 'a.png', type: 'image/png', bytes }, MEDIA)
    ).toMatchObject({
      ok: false,
      code: 'failed'
    });
    expect(moved.seen).toHaveLength(1);
    const refused = await sanity([], { asset: { body: { error: `Unsupported, token ${TOKEN}` }, status: 415 } });
    const r = await run(refused.origin, { kind: 'upload', id: 'post-1', asset: 'image', name: 'a.png', type: 'image/png', bytes }, MEDIA);
    expect(r).toEqual({ id: 1, ok: false, code: 'failed' });
  });
});
