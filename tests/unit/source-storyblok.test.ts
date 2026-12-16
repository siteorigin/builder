/**
 * A Storyblok space's published stories as a source (#5366), read from a server of the test's own as the sync worker
 * reads them: the space's cache version asked once, every page of stories read at it, and the read refused whenever its
 * pages disagree (the `total` header, the version, a short or repeated page, a redirect elsewhere), so no entry is ever
 * changed by a read that was not whole. A story's own details, its content's fields and its pictures (an asset's
 * `filename`) are mapped as any source's are.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { runSync } from '../../src/main/sources/run';
import { ADAPTERS } from '../../src/main/sources/adapters';
import type { AdapterEnv } from '../../src/main/sources/registry';
import type { SyncReply, SyncRequest } from '../../src/main/sources/protocol';
import { sourceDocProblem, sourceEndpoint, sourceRequestChanges, storyblokRelations } from '@shared/sources';
import type { SourceConfig, SourceDoc } from '@shared/types';
import { CONNECT_SOURCE_ARGS } from '../../src/agent/source-tools';
import { asksForSource } from '../../src/agent/tools';

const SECRET = 'sb-5d4c3b2a1f0e9d8c&x=1';
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

/** A Storyblok of the test's own: `stories(url)` answers each page; every address asked is in `seen`. */
async function storyblok(stories: (url: URL, origin: string) => { status?: number; body?: unknown; headers?: Record<string, string> }) {
  const seen: URL[] = [];
  let origin = '';
  const s = createServer((req, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', origin);
    seen.push(url);
    if (req.headers.authorization) throw new Error('Storyblok is never sent an Authorization header');
    const reply =
      url.pathname === '/v2/cdn/spaces/me' ? { body: { space: { id: 1, name: 'Space', version: 1700000000 } } } : stories(url, origin);
    res.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...(reply.headers ?? {}) });
    res.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const addr = s.address();
  origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  return { origin, seen, stories: () => seen.filter((u) => u.pathname === '/v2/cdn/stories') };
}

const story = (n: number) => ({
  id: n,
  uuid: `uuid-${n}`,
  name: `Story ${n}`,
  slug: `story-${n}`,
  full_slug: `blog/story-${n}`,
  first_published_at: '2026-01-02T10:00:00.000Z',
  published_at: '2026-03-04T10:00:00.000Z',
  content: {
    _uid: `c${n}`,
    component: 'article',
    summary: `About ${n}`,
    hero: { id: n, fieldtype: 'asset', filename: `https://a.storyblok.com/f/1/${n}.png`, alt: `Picture ${n}` },
    thumb: { id: null, fieldtype: 'asset', filename: '' }
  }
});

/** Pages of `count` stories, 100 a page, each with its `total` header and cv, as Storyblok sends them. */
const pages =
  (count: number, cv = 1700000000) =>
  (url: URL) => {
    const page = Number(url.searchParams.get('page'));
    const from = (page - 1) * 100;
    const n = Math.max(0, Math.min(100, count - from));
    return { body: { stories: Array.from({ length: n }, (_, i) => story(from + i + 1)), cv }, headers: { total: String(count) } };
  };

const config = (extra: SourceConfig = {}): SourceConfig => ({ credentials: { token: { $secret: 'sb' } }, ...extra });

async function run(origin: string, req: Partial<SyncRequest> = {}): Promise<SyncReply> {
  const env: AdapterEnv = { endpoints: { storyblok: origin } };
  return runSync(
    { id: 1, adapter: 'storyblok', config: config(), secrets: { sb: SECRET }, known: {}, ...req },
    { adapters: ADAPTERS, env, fetchImage: async () => ({ bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' }) }
  );
}

describe('a Storyblok source read page by page', () => {
  it('asks the space version once and reads every page at it, with the token as a query value and the filters it has', async () => {
    const api = await storyblok(pages(101));
    const reply = await run(api.origin, { config: config({ contentType: 'article', startsWith: 'blog/' }) });
    expect(reply).toMatchObject({ ok: true });
    if (!reply.ok) return;
    expect(reply.records).toHaveLength(101);
    expect(api.seen.filter((u) => u.pathname === '/v2/cdn/spaces/me')).toHaveLength(1);
    expect(api.seen[0].searchParams.get('token')).toBe(SECRET);
    expect(api.stories().map((u) => Object.fromEntries(u.searchParams))).toEqual(
      [1, 2].map((page) => ({
        token: SECRET,
        version: 'published',
        cv: '1700000000',
        page: String(page),
        per_page: '100',
        content_type: 'article',
        starts_with: 'blog/'
      }))
    );
  });

  it('maps uuid, name, dates and content fields, a picture from its asset filename, and an empty asset as none', async () => {
    const api = await storyblok(pages(1));
    const reply = await run(api.origin, {
      mapping: {
        excerpt: 'content.summary',
        featuredImageUrl: 'content.hero',
        values: { thumb: 'content.thumb', leaf: 'content.thumb.filename' }
      },
      fields: { thumb: 'image', leaf: 'image' }
    });
    expect(reply).toMatchObject({ ok: true });
    if (!reply.ok) return;
    expect(reply.records[0]).toEqual({
      externalId: 'uuid-1',
      title: 'Story 1',
      slug: 'story-1',
      publishedAt: '2026-01-02',
      updatedAt: '2026-03-04',
      excerpt: 'About 1',
      // A mapped picture goes through the shared stable-id handling (#5364), so it carries a derived id and name.
      featuredImage: {
        $image: {
          url: 'https://a.storyblok.com/f/1/1.png',
          alt: 'Picture 1',
          id: 'file:93e87cc67378a2e20f198b2dd9d69d8c4ccedd0af63ee37056ae542e8e464af0',
          name: 'https://a.storyblok.com/f/1/1'
        }
      }
    });
    // An asset with no file chosen is no featured image either, never a failed sync.
    const empty = await run(api.origin, { mapping: { featuredImageUrl: 'content.thumb' } });
    expect(empty).toMatchObject({ ok: true });
    expect(empty.ok && empty.records[0]).not.toHaveProperty('featuredImage');
  });

  it('reads a space with no stories, and stops at exactly the total on a full last page', async () => {
    const none = await storyblok(pages(0));
    expect(await run(none.origin)).toMatchObject({ ok: true, records: [] });
    const extra = await storyblok(() => ({ body: { stories: [story(1)], cv: 1700000000 }, headers: { total: '0' } }));
    expect(await run(extra.origin)).toMatchObject({ ok: false, code: 'invalid' });
    const hundred = await storyblok(pages(100));
    const reply = await run(hundred.origin);
    expect(reply.ok && reply.records.length).toBe(100);
    expect(hundred.stories()).toHaveLength(1);
  });

  it('reads from the region its settings name, Europe when they name none', () => {
    const origin = (region?: SourceConfig['region']) => ADAPTERS.storyblok.origin!(config(region ? { region } : {}), {});
    expect(origin()).toBe('https://api.storyblok.com');
    expect(origin('us')).toBe('https://api-us.storyblok.com');
    expect(origin('ca')).toBe('https://api-ca.storyblok.com');
    expect(origin('ap')).toBe('https://api-ap.storyblok.com');
    expect(origin('cn')).toBe('https://app.storyblokchina.cn');
  });
});

describe('a Storyblok read whose pages disagree', () => {
  const failing = async (answer: Parameters<typeof storyblok>[0], code: string, detail: RegExp) => {
    const api = await storyblok(answer);
    const reply = await run(api.origin);
    expect(reply).toMatchObject({ ok: false, code });
    expect(!reply.ok && reply.detail).toMatch(detail);
    expect(JSON.stringify(reply)).not.toContain(SECRET);
    return api;
  };

  it('fails with no total header, or one that is not a whole number', async () => {
    for (const total of [undefined, '', '-1', '+3', '1.5', '1e3', '3, 3'])
      await failing(
        (url) => {
          const r = pages(3)(url);
          const headers: Record<string, string> = total === undefined ? {} : { total };
          return { ...r, headers };
        },
        'invalid',
        /did not say how many stories/
      );
  });

  it('fails when a later page gives another total, either way, or none', async () => {
    for (const [at, later, code] of [
      ['2', '150', 'failed'],
      ['3', '350', 'failed'],
      ['2', 'x', 'invalid']
    ] as const)
      await failing(
        (url) => {
          const r = pages(300)(url);
          return url.searchParams.get('page') === at ? { ...r, headers: { total: later } } : r;
        },
        code,
        code === 'failed' ? /changed while they were read/ : /did not say how many/
      );
  });

  it('fails when a later page is of another space version, even with the same total', async () => {
    for (const later of [1700000099, 1699999999])
      await failing((url) => pages(150, url.searchParams.get('page') === '2' ? later : 1700000000)(url), 'failed', /changed while/);
  });

  it('fails on a short page before the last, an empty one before the total, more than the total, or a story twice', async () => {
    await failing(
      (url) => {
        const r = pages(150)(url);
        return url.searchParams.get('page') === '1'
          ? { ...r, body: { stories: (r.body.stories as unknown[]).slice(1), cv: 1700000000 } }
          : r;
      },
      'failed',
      /stopped before its last story/
    );
    await failing(() => ({ body: { stories: [], cv: 1700000000 }, headers: { total: '2' } }), 'failed', /stopped before/);
    // A short page between two full ones leaves the stories after it unread.
    await failing(
      (url) => {
        const r = pages(250)(url);
        return url.searchParams.get('page') === '2'
          ? { ...r, body: { stories: (r.body.stories as unknown[]).slice(1), cv: 1700000000 } }
          : r;
      },
      'failed',
      /stopped before its last story/
    );
    await failing(() => ({ body: { stories: [story(1), story(2)], cv: 1700000000 }, headers: { total: '1' } }), 'invalid', /more stories/);
    await failing(
      (url) => {
        const r = pages(150)(url);
        return url.searchParams.get('page') === '2'
          ? { ...r, body: { stories: [story(1), ...(r.body.stories as unknown[]).slice(1)], cv: 1700000000 } }
          : r;
      },
      'failed',
      /changed while/
    );
  });

  it('fails with no stories list or no cv, and refuses a total past what a sync takes', async () => {
    await failing(() => ({ body: { cv: 1700000000 }, headers: { total: '1' } }), 'invalid', /no list of records at stories/);
    await failing(() => ({ body: { stories: [story(1)] }, headers: { total: '1' } }), 'invalid', /which version/);
    await failing(() => ({ body: { stories: [], cv: 1700000000 }, headers: { total: '5001' } }), 'too-large', /more than 5000/);
  });

  it('follows a redirect that moves only the cache version, and refuses one to other stories', async () => {
    const moved = await storyblok((url, origin) => {
      if (url.searchParams.get('cv') === '1700000000') {
        const to = new URL(url.href.replace(url.origin, origin));
        to.searchParams.set('cv', '1700000001');
        return { status: 301, headers: { location: to.href } };
      }
      return pages(150, 1700000001)(url);
    });
    const reply = await run(moved.origin);
    expect(reply).toMatchObject({ ok: true });
    expect(reply.ok && reply.records.length).toBe(150);
    // Page two is asked at the version page one was read at, never redirected again.
    expect(moved.stories().map((u) => [u.searchParams.get('page'), u.searchParams.get('cv')])).toEqual([
      ['1', '1700000000'],
      ['1', '1700000001'],
      ['2', '1700000001']
    ]);
    // A redirect that changes a value it was asked with is not followed as the page asked for.
    await failing(
      (url, origin) => {
        if (url.searchParams.get('page') === '1' && url.searchParams.get('per_page') === '100') {
          const to = new URL(url.href.replace(url.origin, origin));
          to.searchParams.set('page', '2');
          to.searchParams.set('per_page', '10');
          return { status: 302, headers: { location: to.href } };
        }
        return pages(150)(url);
      },
      'failed',
      /other than the one asked for/
    );
    await failing(
      (url, origin) => {
        if (url.searchParams.get('starts_with') === null) {
          const to = new URL(url.href.replace(url.origin, origin));
          to.searchParams.set('starts_with', 'news/');
          return { status: 302, headers: { location: to.href } };
        }
        return pages(2)(url);
      },
      'failed',
      /other than the one asked for/
    );
  });

  it('keeps an error the server echoes the token in out of what it says', async () => {
    const api = await storyblok(() => ({ status: 401, body: { error: `Unauthorized token ${SECRET}` } }));
    const reply = await run(api.origin);
    expect(reply).toMatchObject({ ok: false, code: 'auth' });
    expect(JSON.stringify(reply)).not.toContain(SECRET);
  });
});

describe('a Storyblok source’s settings', () => {
  const doc = (config: SourceConfig | Record<string, unknown>): SourceDoc =>
    ({ schemaVersion: 1, id: 'stories', name: 'Stories', adapter: 'storyblok', collectionId: 'posts', config }) as unknown as SourceDoc;

  it('needs a named token, and takes a region, a content type and a folder', () => {
    expect(sourceDocProblem(doc({}))).toMatch(/needs a secret/);
    expect(sourceDocProblem(doc(config({ region: 'us', contentType: 'article', startsWith: 'blog/' })))).toBeNull();
    expect(sourceDocProblem(doc(config({ region: 'mars' as never })))).toMatch(/region is not one of eu, us, ca, ap, cn/);
    expect(sourceDocProblem(doc(config({ startsWith: '/blog' })))).toMatch(/folder/);
    expect(sourceDocProblem(doc(config({ startsWith: ' blog/' })))).toMatch(/folder/);
    expect(sourceDocProblem(doc(config({ startsWith: `${'a'.repeat(200)}/` })))).toMatch(/folder/);
    expect(sourceDocProblem(doc(config({ url: 'https://api.storyblok.com' })))).toMatch(/does not take \(url\)/);
  });

  it('says where it is read, and which part changed, never the token', () => {
    expect(sourceEndpoint(doc(config({ region: 'us', contentType: 'article', startsWith: 'blog/' })))).toEqual({
      host: 'api-us.storyblok.com',
      where: 'api-us.storyblok.com, published stories, content type article, stories under blog/'
    });
    expect(sourceEndpoint(doc(config()))).toEqual({ host: 'api.storyblok.com', where: 'api.storyblok.com, published stories' });
    expect(sourceEndpoint(doc(config({ startsWith: 'news/' }))).where).toBe('api.storyblok.com, published stories, stories under news/');
    expect(sourceRequestChanges(doc(config()), doc(config({ region: 'ca', startsWith: 'news/' })))).toEqual([
      'its region',
      'which folder its stories are read from'
    ]);
  });

  it('is offered to the assistant, with its region, filters and named token', () => {
    const args = {
      collectionId: 'posts',
      adapter: 'storyblok',
      settings: { region: 'us', contentType: 'article', startsWith: 'blog/' },
      token: 'storyblok-token'
    };
    expect(CONNECT_SOURCE_ARGS.safeParse(args).success).toBe(true);
    expect(CONNECT_SOURCE_ARGS.safeParse({ ...args, settings: { contentType: '', startsWith: '' } }).success).toBe(true);
    expect(CONNECT_SOURCE_ARGS.safeParse({ ...args, settings: { region: 'mars' } }).success).toBe(false);
    expect(asksForSource('Connect Storyblok to Articles')).toBe(true);
  });
});

describe('a Storyblok source that reads the stories its references name (#5682)', () => {
  const person = (uuid: string, name: string) => ({
    uuid,
    name,
    slug: name.toLowerCase().replace(/ /g, '-'),
    full_slug: `authors/${name.toLowerCase().replace(/ /g, '-')}`,
    content: { _uid: `u-${uuid}`, component: 'author', name, photo: { id: null, fieldtype: 'asset', filename: '' } }
  });
  const topic = (uuid: string, name: string) => ({
    uuid,
    name,
    slug: name.toLowerCase().replace(/ /g, '-'),
    full_slug: `categories/${name.toLowerCase().replace(/ /g, '-')}`,
    content: { _uid: `u-${uuid}`, component: 'category', title: name }
  });
  const ANA = person('a-1', 'Ana Diaz');
  const BEN = person('a-2', 'Ben Okafor');
  const COMPOST = topic('c-1', 'Compost');
  const SEEDS = topic('c-2', 'Seed saving');
  const post = (n: number, authors: string[], categories: string[]) => ({
    ...story(n),
    content: {
      _uid: `c${n}`,
      component: 'post',
      authors,
      categories,
      // A teaser block's author is resolved too; a quote's field of the same name is not one its settings name.
      body: [
        { _uid: `t${n}`, component: 'teaser', author: authors[0] },
        { _uid: `q${n}`, component: 'quote', author: authors[0] }
      ]
    }
  });
  const RELATIONS = 'post.authors, post.categories,teaser.author';
  const TAXONOMIES = { categories: { compost: 'Compost', 'seed-saving': 'Seed saving' } };
  const byline = { author: 'content.authors.0.content.name', terms: { categories: 'content.categories' } };

  it('asks for them, and reads each reference as the story the page sent, at any depth of its blocks', async () => {
    const api = await storyblok(() => ({
      body: {
        stories: [post(1, ['a-1', 'a-2'], ['c-1', 'c-2']), post(2, ['a-2'], ['c-2'])],
        cv: 1700000000,
        rels: [ANA, BEN, COMPOST, SEEDS]
      },
      headers: { total: '2' }
    }));
    const reply = await run(api.origin, {
      config: config({ resolveRelations: RELATIONS }),
      mapping: byline,
      taxonomies: TAXONOMIES,
      mode: 'sample'
    });
    expect(reply).toMatchObject({ ok: true });
    if (!reply.ok) return;
    expect(api.stories().map((u) => u.searchParams.get('resolve_relations'))).toEqual(['post.authors,post.categories,teaser.author']);
    expect(reply.records.map((r) => [r.authors, r.terms])).toEqual([
      [['Ana Diaz'], { categories: ['compost', 'seed-saving'] }],
      [['Ben Okafor'], { categories: ['seed-saving'] }]
    ]);
    const raw = (reply as unknown as { raw: Array<{ content: Record<string, unknown> }> }).raw[0].content;
    // A related story's empty picture is no picture, as a story's own is.
    expect(raw.authors).toEqual([
      { ...ANA, content: { ...ANA.content, photo: { id: null, fieldtype: 'asset', filename: null } } },
      { ...BEN, content: { ...BEN.content, photo: { id: null, fieldtype: 'asset', filename: null } } }
    ]);
    expect(raw.body).toEqual([
      { _uid: 't1', component: 'teaser', author: expect.objectContaining({ uuid: 'a-1', name: 'Ana Diaz' }) },
      { _uid: 'q1', component: 'quote', author: 'a-1' }
    ]);
  });

  it('reads the references as UUIDs, and asks for none, when its settings name no relations', async () => {
    const api = await storyblok(() => ({
      body: { stories: [post(1, ['a-1'], ['c-1'])], cv: 1700000000, rels: [ANA, COMPOST] },
      headers: { total: '1' }
    }));
    const reply = await run(api.origin, { mapping: { author: 'content.authors.0' } });
    expect(reply).toMatchObject({ ok: true });
    expect(reply.ok && reply.records[0].authors).toEqual(['a-1']);
    expect(api.stories()[0].searchParams.has('resolve_relations')).toBe(false);
  });

  /** The version a page is read at: a newer one than the space said it had, as a redirect leaves it. */
  const PAGE_CV = 1700000005;
  /** A space whose page names its related stories by UUID only, past the 50 Storyblok sends, each then read by UUID. */
  const overflow = (lookup?: (url: URL, found: unknown[]) => { status?: number; body?: unknown; headers?: Record<string, string> }) => {
    const people = Array.from({ length: 120 }, (_, i) => person(`p-${i}`, `Person ${i}`));
    const known = new Map(people.map((p) => [p.uuid, p]));
    return {
      people,
      answer: (url: URL) => {
        const uuids = url.searchParams.get('by_uuids');
        if (uuids === null)
          return {
            body: {
              stories: [post(1, ['p-0', 'p-1', 'gone'], []), post(2, ['p-1'], [])],
              cv: PAGE_CV,
              // The reply names each once, and the post's other references too: every one is read once.
              rel_uuids: [...people.map((p) => p.uuid), 'p-0', 'gone']
            },
            headers: { total: '2' }
          };
        const found = uuids
          .split(',')
          .map((u) => known.get(u))
          .filter(Boolean);
        return lookup ? lookup(url, found) : { body: { stories: found, cv: PAGE_CV }, headers: { total: String(found.length) } };
      }
    };
  };

  it('reads the stories a page names past those it sends by UUID, 50 at a time at the page’s version, leaving an unpublished one a UUID', async () => {
    const space = overflow();
    const api = await storyblok(space.answer);
    const reply = await run(api.origin, {
      config: config({ resolveRelations: 'post.authors', contentType: 'post', startsWith: 'blog/' }),
      mode: 'sample'
    });
    expect(reply).toMatchObject({ ok: true });
    if (!reply.ok) return;
    const lookups = api.stories().filter((u) => u.searchParams.has('by_uuids'));
    expect(lookups.map((u) => u.searchParams.get('by_uuids')!.split(',').length)).toEqual([50, 50, 21]);
    expect(lookups.flatMap((u) => u.searchParams.get('by_uuids')!.split(','))).toEqual([...space.people.map((p) => p.uuid), 'gone']);
    for (const u of lookups)
      expect(Object.fromEntries([...u.searchParams].filter(([k]) => k !== 'by_uuids'))).toEqual({
        token: SECRET,
        version: 'published',
        cv: String(PAGE_CV),
        page: '1',
        per_page: '50'
      });
    const raw = (reply as unknown as { raw: Array<{ content: { authors: unknown[] } }> }).raw;
    expect(raw[0].content.authors.map((a) => (typeof a === 'string' ? a : (a as { name: string }).name))).toEqual([
      'Person 0',
      'Person 1',
      'gone'
    ]);
    expect(raw[1].content.authors).toEqual([expect.objectContaining({ uuid: 'p-1', name: 'Person 1' })]);
    // A story read by UUID is in shape as one the page sent: its empty picture is no picture.
    expect(raw[0].content.authors[0]).toMatchObject({ content: { photo: { filename: null } } });
  });

  it('reads each related story once for the whole read, however many pages name it, and never asks again for one not published', async () => {
    const people = Array.from({ length: 60 }, (_, i) => person(`p-${i}`, `Person ${i}`));
    const known = new Map(people.map((p) => [p.uuid, p]));
    const api = await storyblok((url) => {
      const uuids = url.searchParams.get('by_uuids');
      if (uuids !== null) {
        const found = uuids
          .split(',')
          .map((u) => known.get(u))
          .filter(Boolean);
        return { body: { stories: found, cv: 1700000000 }, headers: { total: String(found.length) } };
      }
      const page = Number(url.searchParams.get('page'));
      const n = page === 1 ? 100 : 1;
      const from = (page - 1) * 100;
      return {
        body: {
          stories: Array.from({ length: n }, (_, i) => post(from + i + 1, [`p-${(from + i) % 60}`, 'gone'], [])),
          cv: 1700000000,
          rel_uuids: [...people.map((p) => p.uuid), 'gone']
        },
        headers: { total: '101' }
      };
    });
    const reply = await run(api.origin, {
      config: config({ resolveRelations: 'post.authors' }),
      mapping: { author: 'content.authors.0.content.name' }
    });
    expect(reply).toMatchObject({ ok: true });
    if (!reply.ok) return;
    expect(reply.records.map((r) => r.authors?.[0])).toEqual(Array.from({ length: 101 }, (_, i) => `Person ${i % 60}`));
    expect(
      api
        .stories()
        .filter((u) => u.searchParams.has('by_uuids'))
        .map((u) => u.searchParams.get('by_uuids')!.split(',').length)
    ).toEqual([50, 11]);
  });

  it('refuses a read of the related stories that is not whole, of another version, or of other stories', async () => {
    const failing = async (lookup: Parameters<typeof overflow>[0], code: string, detail: RegExp) => {
      const api = await storyblok(overflow(lookup).answer);
      const reply = await run(api.origin, { config: config({ resolveRelations: 'post.authors' }) });
      expect(reply).toMatchObject({ ok: false, code });
      expect(!reply.ok && reply.detail).toMatch(detail);
      expect(JSON.stringify(reply)).not.toContain(SECRET);
    };
    await failing(
      (_, found) => ({ body: { stories: found, cv: 1700000001 }, headers: { total: String(found.length) } }),
      'failed',
      /changed while/
    );
    await failing((_, found) => ({ body: { stories: found }, headers: { total: String(found.length) } }), 'invalid', /which version/);
    await failing((_, found) => ({ body: { stories: found, cv: PAGE_CV } }), 'invalid', /how many stories/);
    await failing(
      (_, found) => ({ body: { stories: found.slice(1), cv: PAGE_CV }, headers: { total: String(found.length) } }),
      'failed',
      /stopped before/
    );
    await failing((_, found) => ({ body: { stories: found, cv: PAGE_CV }, headers: { total: '51' } }), 'invalid', /more stories/);
    // The last read asks for 21 and is sent 20 (one is not published): a total of 21 says one is missing, and one past
    // the 21 asked is more than it can have.
    await failing(
      (url, found) => {
        const n = url.searchParams.get('by_uuids')!.split(',').length;
        return { body: { stories: found, cv: PAGE_CV }, headers: { total: String(n < 50 ? n : found.length) } };
      },
      'failed',
      /stopped before/
    );
    await failing(
      (url, found) => {
        const n = url.searchParams.get('by_uuids')!.split(',').length;
        return { body: { stories: found, cv: PAGE_CV }, headers: { total: String(n < 50 ? n + 1 : found.length) } };
      },
      'invalid',
      /more stories/
    );
    await failing(
      (_, found) => ({ body: { stories: found, cv: PAGE_CV }, headers: { total: String(found.length - 1) } }),
      'invalid',
      /more stories/
    );
    // The version the space said it had is not the one the page was read at.
    await failing(
      (_, found) => ({ body: { stories: found, cv: 1700000000 }, headers: { total: String(found.length) } }),
      'failed',
      /changed while/
    );
    await failing(
      (_, found) => ({ body: { stories: [...found.slice(1), story(9)], cv: PAGE_CV }, headers: { total: String(found.length) } }),
      'failed',
      /other than the ones asked for/
    );
    await failing(
      (_, found) => ({ body: { stories: [found[0], ...found.slice(0, -1)], cv: PAGE_CV }, headers: { total: String(found.length) } }),
      'failed',
      /other than the ones asked for/
    );
    await failing(() => ({ body: { cv: PAGE_CV }, headers: { total: '0' } }), 'invalid', /no list of records at stories/);
  });

  it('follows the read of related stories to the version its page was read at, never a newer one', async () => {
    const api = await storyblok((url, origin) => {
      if (url.searchParams.has('by_uuids') && url.searchParams.get('cv') === String(PAGE_CV)) {
        const to = new URL(url.href.replace(url.origin, origin));
        to.searchParams.set('cv', '1700000006');
        return { status: 301, headers: { location: to.href } };
      }
      return overflow((_, found) => ({ body: { stories: found, cv: 1700000006 }, headers: { total: String(found.length) } })).answer(url);
    });
    const reply = await run(api.origin, { config: config({ resolveRelations: 'post.authors' }) });
    expect(reply).toMatchObject({ ok: false, code: 'failed' });
    expect(!reply.ok && reply.detail).toMatch(/changed while/);
  });

  it('stops a read put in no mapping when the stories its references name, written out in every record, are more than a sync takes', async () => {
    const big = { ...person('big', 'Big Author'), content: { ...person('big', 'Big Author').content, bio: '\u00e9'.repeat(100_000) } };
    /** 200 posts on two pages, each naming the one story of 200 KB of UTF-8: past the 32 MiB only together. */
    const api = await storyblok((url) => {
      const from = (Number(url.searchParams.get('page')) - 1) * 100;
      return {
        body: { stories: Array.from({ length: 100 }, (_, i) => post(from + i + 1, ['big'], [])), cv: 1700000000, rels: [big] },
        headers: { total: '200' }
      };
    });
    // A converter's read, or one the assistant inspects, writes out each record with the story in it.
    const inspected = await run(api.origin, { config: config({ resolveRelations: 'post.authors' }), mode: 'inspect' });
    expect(inspected).toMatchObject({ ok: false, code: 'too-large' });
    expect(!inspected.ok && inspected.detail).toMatch(/resolve fewer relations/);
    expect(api.stories().filter((u) => u.searchParams.get('page') === '2')).toHaveLength(1);
    // A mapping reads the one story where it is, however many records name it.
    const mapped = await run(api.origin, {
      config: config({ resolveRelations: 'post.authors' }),
      mapping: { author: 'content.authors.0.content.name' }
    });
    expect(mapped).toMatchObject({ ok: true });
    expect(mapped.ok && mapped.records.map((r) => r.authors)).toEqual(Array.from({ length: 200 }, () => ['Big Author']));
  });

  it('refuses related stories sent as something other than a list of stories', async () => {
    for (const extra of [
      { rels: { a: ANA } },
      { rels: [{ name: 'x' }] },
      { rel_uuids: 'a-1' },
      { rel_uuids: [7] },
      { rel_uuids: [''] },
      { rels: null },
      { rel_uuids: null }
    ]) {
      const api = await storyblok(() => ({ body: { stories: [post(1, ['a-1'], [])], cv: 1700000000, ...extra }, headers: { total: '1' } }));
      expect(await run(api.origin, { config: config({ resolveRelations: 'post.authors' }) })).toMatchObject({ ok: false, code: 'invalid' });
    }
  });

  it('takes the relations as block.field names, says them where it is read, and offers them to the assistant', () => {
    const doc = (c: SourceConfig): SourceDoc =>
      ({
        schemaVersion: 1,
        id: 'stories',
        name: 'Stories',
        adapter: 'storyblok',
        collectionId: 'posts',
        config: c
      }) as unknown as SourceDoc;
    for (const ok of ['post.authors', 'post.authors,post.categories', ' post.authors , article-2.related_posts '])
      expect(sourceDocProblem(doc(config({ resolveRelations: ok })))).toBeNull();
    for (const bad of [
      '',
      ' ',
      'authors',
      'post.',
      '.authors',
      'post.authors.name',
      'post.*',
      'post.authors,,post.tags',
      'post .authors',
      Array.from({ length: 80 }, (_, i) => `post.field_${i}`).join(',')
    ])
      expect(sourceDocProblem(doc(config({ resolveRelations: bad })))).toMatch(/relations it resolves/);
    expect(storyblokRelations(' post.authors,post.authors , post.categories')).toEqual(['post.authors', 'post.categories']);
    expect(sourceEndpoint(doc(config({ resolveRelations: 'post.authors,post.categories' }))).where).toBe(
      'api.storyblok.com, published stories, resolving post.authors, post.categories'
    );
    expect(sourceRequestChanges(doc(config()), doc(config({ resolveRelations: 'post.authors' })))).toEqual([
      'which references to other stories it reads as those stories'
    ]);
    const args = { collectionId: 'posts', adapter: 'storyblok', token: 'storyblok-token' };
    expect(CONNECT_SOURCE_ARGS.safeParse({ ...args, settings: { resolveRelations: 'post.authors,post.categories' } }).success).toBe(true);
    expect(CONNECT_SOURCE_ARGS.safeParse({ ...args, settings: { resolveRelations: 'a.b,'.repeat(300) } }).success).toBe(false);
    expect(CONNECT_SOURCE_ARGS.safeParse({ ...args, settings: { resolveRelations: '' } }).success).toBe(true);
    // Another kind of source takes no relations.
    expect(sourceDocProblem({ ...doc(config({ resolveRelations: 'post.authors' })), adapter: 'contentful' } as SourceDoc)).toMatch(
      /does not take \(resolveRelations\)/
    );
  });
});
