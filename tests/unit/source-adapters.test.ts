/**
 * The built-in kinds of source (#678), each read from a server of the test's own, as the sync worker reads it: a REST
 * API page by page in each way it can be paged, GraphQL, Contentful's Delivery API with its linked assets and rich
 * text, Sanity, Strapi 4 and 5, and WordPress; each record put in shape by the source's mapping over the kind's own
 * reading. Credentials go only where the settings say, and only to the source's own server: a next page, a redirect
 * or a converter's request to another server is refused before it is asked.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { runSync } from '../../src/main/sources/run';
import { ADAPTERS } from '../../src/main/sources/adapters';
import { syncFailureMessage } from '../../src/main/sources/client';
import { contentfulRichText, markdownRichText, type LinkRead } from '../../src/main/sources/richtext';
import type { SyncReply, SyncRequest } from '../../src/main/sources/protocol';
import { graphqlReadProblem, sourceDocProblem, sourceSecretNames } from '@shared/sources';
import { pathSteps, readPath } from '@shared/source-paths';

const SECRET = 'tok-5d4c3b2a1f0e9d8c';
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
}

/** A server of the test's own on this computer, answering with `answer`; every request it was sent is in `seen`. */
async function server(answer: (req: Seen, res: ServerResponse, origin: string) => void) {
  const seen: Seen[] = [];
  let origin = '';
  const s = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      const r = { method: req.method ?? 'GET', url: new URL(req.url ?? '/', origin), headers: req.headers, body };
      seen.push(r);
      answer(r, res, origin);
    });
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const addr = s.address();
  origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  return { origin, seen };
}

const send = (res: ServerResponse, body: unknown, headers: Record<string, string> = {}, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

/** Run one sync (or sample) the way the worker does, with pictures fetched by the test. */
async function run(
  req: Partial<SyncRequest> & Pick<SyncRequest, 'adapter' | 'config'>,
  env: { contentful?: string; sanity?: string } = {}
): Promise<SyncReply & { fetched: string[] }> {
  const fetched: string[] = [];
  const reply = await runSync(
    { id: 1, secrets: {}, known: {}, ...req },
    {
      adapters: ADAPTERS,
      env: { endpoints: env },
      fetchImage: async (url) => (fetched.push(url), { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' })
    }
  );
  return Object.assign(reply, { fetched });
}

const people = (n: number, from = 1) =>
  Array.from({ length: n }, (_, i) => ({
    id: from + i,
    fields: { fullName: `Person ${from + i}`, jobTitle: 'Maker', avatar: { url: `https://cdn.example/p${from + i}.png` } }
  }));

describe('a REST source', () => {
  const mapping = { title: 'fields.fullName', featuredImageUrl: 'fields.avatar.url', values: { role: 'fields.jobTitle' } };

  it('reads every page by number, signs in only as its headers say, and maps each record', async () => {
    const api = await server((req, res) => {
      const page = Number(req.url.searchParams.get('page'));
      send(res, { data: { items: page === 1 ? people(2) : page === 2 ? people(1, 3) : [] } });
    });
    const reply = await run({
      adapter: 'rest',
      config: {
        url: `${api.origin}/team`,
        headers: { Authorization: 'Bearer ${secret:team-token}' },
        query: { status: 'published' },
        itemsPath: 'data.items',
        pagination: { type: 'page', param: 'page', sizeParam: 'per_page', size: 2 }
      },
      mapping,
      fields: { role: 'string' },
      secrets: { 'team-token': SECRET }
    });
    expect(reply).toMatchObject({ ok: true });
    if (!reply.ok) return;
    expect(reply.records.map((r) => r.title)).toEqual(['Person 1', 'Person 2', 'Person 3']);
    expect(reply.records[0]).toEqual({
      externalId: '1',
      title: 'Person 1',
      featuredImage: { $image: { url: 'https://cdn.example/p1.png' } },
      values: { role: 'Maker' }
    });
    // Read until a page brings nothing (a short page may not be the last); each asked with the secret, the query kept.
    expect(api.seen.map((r) => r.url.search)).toEqual([
      '?status=published&page=1&per_page=2',
      '?status=published&page=2&per_page=2',
      '?status=published&page=3&per_page=2'
    ]);
    expect(api.seen.every((r) => r.headers.authorization === `Bearer ${SECRET}`)).toBe(true);
    expect(reply.images).toHaveLength(3);
  });

  it('pages by offset, by cursor and by the next page’s address, in the body or a Link header', async () => {
    const all = people(5);
    const byOffset = await server((req, res) => {
      const at = Number(req.url.searchParams.get('offset'));
      send(res, all.slice(at, at + 2));
    });
    const offset = await run({
      adapter: 'rest',
      config: { url: byOffset.origin, pagination: { type: 'offset', param: 'offset', limitParam: 'limit', limit: 2 } },
      mapping,
      fields: { role: 'string' }
    });
    expect(offset.ok && offset.records.map((r) => r.externalId)).toEqual(['1', '2', '3', '4', '5']);
    expect(byOffset.seen.map((r) => [r.url.searchParams.get('offset'), r.url.searchParams.get('limit')])).toEqual([
      ['0', '2'],
      ['2', '2'],
      ['4', '2'],
      ['5', '2']
    ]);

    const byCursor = await server((req, res) => {
      const c = req.url.searchParams.get('after');
      const at = c ? Number(c) : 0;
      send(res, { items: all.slice(at, at + 2), next: at + 2 < all.length ? String(at + 2) : null });
    });
    const cursor = await run({
      adapter: 'rest',
      config: { url: byCursor.origin, itemsPath: 'items', pagination: { type: 'cursor', param: 'after', cursorPath: 'next' } },
      mapping,
      fields: { role: 'string' }
    });
    expect(cursor.ok && cursor.records.map((r) => r.externalId)).toEqual(['1', '2', '3', '4', '5']);
    expect(byCursor.seen.map((r) => r.url.searchParams.get('after'))).toEqual([null, '2', '4']);

    const byLink = await server((req, res, origin) => {
      const at = Number(req.url.searchParams.get('at') ?? 0);
      const next = at + 2 < all.length ? `${origin}/?at=${at + 2}` : null;
      // A previous page listed first, and an address with a comma in it.
      send(
        res,
        { results: all.slice(at, at + 2), links: { next } },
        next && req.url.searchParams.has('header')
          ? { link: `<${origin}/?at=0&header=1>; rel="prev", <${next}&header=1&tags=a,b>; rel="next"` }
          : {}
      );
    });
    const link = await run({
      adapter: 'rest',
      config: { url: byLink.origin, itemsPath: 'results', pagination: { type: 'nextLink', path: 'links.next' } },
      mapping,
      fields: { role: 'string' }
    });
    expect(link.ok && link.records.map((r) => r.externalId)).toEqual(['1', '2', '3', '4', '5']);
    const header = await run({
      adapter: 'rest',
      config: { url: byLink.origin, query: { header: '1' }, itemsPath: 'results', pagination: { type: 'nextLink' } },
      mapping,
      fields: { role: 'string' }
    });
    expect(header.ok && header.records.map((r) => r.externalId)).toEqual(['1', '2', '3', '4', '5']);
    expect(byLink.seen.at(-1)?.url.searchParams.get('tags')).toBe('a,b');
  });

  it('never sends its credentials to another server: a next page or a redirect elsewhere stops the read before it is asked', async () => {
    const elsewhere = await server((_req, res) => send(res, people(3)));
    const api = await server((req, res) => {
      if (req.url.pathname === '/moved') {
        res.writeHead(302, { location: `${elsewhere.origin}/team` });
        return res.end();
      }
      send(res, { items: people(2), next: `${elsewhere.origin}/team?page=2` });
    });
    const config = {
      url: `${api.origin}/team`,
      headers: { Authorization: 'Bearer ${secret:t}' },
      itemsPath: 'items',
      pagination: { type: 'nextLink' as const, path: 'next' }
    };
    const next = await run({ adapter: 'rest', config, mapping, fields: { role: 'string' }, secrets: { t: SECRET } });
    expect(next).toMatchObject({ ok: false, code: 'failed', detail: 'it was sent to another server, which a sync never asks' });
    const moved = await run({
      adapter: 'rest',
      config: { url: `${api.origin}/moved`, headers: { Authorization: 'Bearer ${secret:t}' } },
      mapping,
      fields: { role: 'string' },
      secrets: { t: SECRET }
    });
    expect(moved).toMatchObject({ ok: false, code: 'failed' });
    expect(elsewhere.seen).toHaveLength(0);
  });

  it('fails the whole read, never part of it: a refused sign-in, a reply with no list, pages that go round, a record with no title', async () => {
    const api = await server((req, res) => {
      if (req.url.pathname === '/locked') return send(res, { error: `bad token ${SECRET}` }, {}, 401);
      if (req.url.pathname === '/circle') return send(res, { items: people(1), next: 'same' });
      if (req.url.pathname === '/untitled') return send(res, [{ id: 1, fields: {} }]);
      send(res, { nothing: true });
    });
    expect(await run({ adapter: 'rest', config: { url: `${api.origin}/locked` }, mapping, fields: { role: 'string' } })).toMatchObject({
      ok: false,
      code: 'auth'
    });
    expect(
      await run({ adapter: 'rest', config: { url: `${api.origin}/empty`, itemsPath: 'data.items' }, mapping, fields: { role: 'string' } })
    ).toMatchObject({ ok: false, code: 'invalid', detail: 'there is no list of records at data.items' });
    expect(
      await run({
        adapter: 'rest',
        config: { url: `${api.origin}/circle`, itemsPath: 'items', pagination: { type: 'cursor', param: 'c', cursorPath: 'next' } },
        mapping,
        fields: { role: 'string' }
      })
    ).toMatchObject({ ok: false, code: 'invalid', detail: 'its pages go round in a circle' });
    expect(await run({ adapter: 'rest', config: { url: `${api.origin}/untitled` }, mapping, fields: { role: 'string' } })).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: 'record 1 has no title at fields.fullName'
    });
    // A field the collection does not have is said, not dropped.
    expect(
      await run({
        adapter: 'rest',
        config: { url: `${api.origin}/circle`, itemsPath: 'items' },
        mapping: { ...mapping, values: { rank: 'fields.jobTitle' } },
        fields: { role: 'string' }
      })
    ).toMatchObject({ ok: false, code: 'invalid' });
  });

  it('reads past a server that sends fewer than it was asked for on every page, and ends at a page that is not there', async () => {
    // Asked for 100 a page, it sends 2: the short first page is not the last.
    const capped = await server((req, res) => {
      const page = Number(req.url.searchParams.get('page'));
      if (page > 3) return send(res, { detail: 'Invalid page.' }, {}, 404);
      send(res, people(2, page * 2 - 1));
    });
    const reply = await run({
      adapter: 'rest',
      config: { url: capped.origin, pagination: { type: 'page', param: 'page', sizeParam: 'size', size: 100 } },
      mapping,
      fields: { role: 'string' }
    });
    expect(reply.ok && reply.records.map((r) => r.externalId)).toEqual(['1', '2', '3', '4', '5', '6']);
    // A page that is not there on the first request is a failure, not an empty source.
    const gone = await server((_req, res) => send(res, {}, {}, 404));
    expect(
      await run({
        adapter: 'rest',
        config: { url: gone.origin, pagination: { type: 'page', param: 'page', size: 10 } },
        mapping,
        fields: { role: 'string' }
      })
    ).toMatchObject({ ok: false, code: 'failed' });
    // A server that sends a page again (its last, for any page past it, or one that ignores the page asked) cannot say
    // where its records end: the read fails rather than guess.
    const clamped = await server((req, res) => send(res, people(2, Math.min(Number(req.url.searchParams.get('page')), 2) * 2 - 1)));
    expect(
      await run({
        adapter: 'rest',
        config: { url: clamped.origin, pagination: { type: 'page', param: 'page', size: 2 } },
        mapping,
        fields: { role: 'string' }
      })
    ).toMatchObject({ ok: false, code: 'invalid', detail: expect.stringContaining('its pages repeat') });
    // Part of a reply is never the whole of one.
    const partial = await server((_req, res) => send(res, people(1), {}, 206));
    expect(await run({ adapter: 'rest', config: { url: partial.origin }, mapping, fields: { role: 'string' } })).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'the server sent only part of a reply'
    });
  });

  it('says what cannot be read as its field, rather than clearing it, and keeps drafts drafts however they are written', async () => {
    const api = await server((req, res) =>
      send(
        res,
        req.url.pathname === '/bad'
          ? [{ id: 1, name: 'A', age: 'N/A' }]
          : [
              { id: 1, name: 'A', age: '41', hidden: 1 },
              { id: 2, name: 'B', age: 7, hidden: '1' },
              { id: 3, name: 'C', hidden: 0 }
            ]
      )
    );
    const ok = await run({
      adapter: 'rest',
      config: { url: `${api.origin}/good` },
      mapping: { title: 'name', draft: 'hidden', values: { age: 'age' } },
      fields: { age: 'number' }
    });
    expect(ok.ok && ok.records.map((r) => [r.draft, r.values?.age])).toEqual([
      [true, 41],
      [true, 7],
      [false, undefined]
    ]);
    expect(
      await run({
        adapter: 'rest',
        config: { url: `${api.origin}/bad` },
        mapping: { title: 'name', values: { age: 'age' } },
        fields: { age: 'number' }
      })
    ).toMatchObject({ ok: false, code: 'invalid', detail: 'record 1’s age at age is not a number' });
    expect(
      await run({
        adapter: 'rest',
        config: { url: `${api.origin}/good` },
        mapping: { title: 'name', values: { lead: 'id' } },
        fields: { lead: 'reference' }
      })
    ).toMatchObject({ ok: false, code: 'invalid', detail: 'the lead field names other entries, which a sync does not fill in' });
  });

  it('samples: the first records as sent and as entries, with no picture fetched', async () => {
    const api = await server((_req, res) => send(res, people(5)));
    const reply = (await run({
      adapter: 'rest',
      config: { url: api.origin },
      mapping,
      fields: { role: 'string' },
      mode: 'sample'
    })) as SyncReply & { fetched: string[] };
    expect(reply.ok && reply.raw).toEqual(people(3));
    expect(reply.ok && reply.records.map((r) => [r.externalId, r.title])).toEqual(people(5).map((p) => [String(p.id), p.fields.fullName]));
    expect(reply.ok && reply.images).toEqual([]);
    expect(reply.fetched).toEqual([]);
    // A picture a sync would refuse to fetch is said at once: one on this computer but not at the source's own origin.
    const local = await server((_req, res, origin) =>
      send(res, [{ id: 1, fields: { fullName: 'Ana', avatar: { url: `${origin.replace('127.0.0.1', 'localhost')}/me.png` } } }])
    );
    expect(
      await run({ adapter: 'rest', config: { url: local.origin }, mapping, fields: { role: 'string' }, mode: 'sample' })
    ).toMatchObject({ ok: false, code: 'image', detail: 'a picture is on this computer or the local network, which a sync never reads' });
    // One at the source's own origin, on this computer, is its own server's (#3059).
    const own = await server((_req, res, origin) =>
      send(res, [{ id: 1, fields: { fullName: 'Ana', avatar: { url: `${origin}/me.png` } } }])
    );
    expect(await run({ adapter: 'rest', config: { url: own.origin }, mapping, fields: { role: 'string' }, mode: 'sample' })).toMatchObject({
      ok: true,
      images: [],
      fetched: []
    });
  });
});

describe('a GraphQL source', () => {
  it('posts its query with its variables, reads the list it names, and fails on any error in the reply', async () => {
    const api = await server((req, res) => {
      const { query, variables } = JSON.parse(req.body) as { query: string; variables: Record<string, unknown> };
      if (query.includes('broken')) return send(res, { data: { people: [] }, errors: [{ message: 'Cannot query field broken' }] });
      send(res, { data: { team: { nodes: [{ id: 'a', name: `First of ${String(variables.first)}` }] } } });
    });
    const ok = await run({
      adapter: 'graphql',
      config: {
        url: api.origin,
        graphql: 'query People($first: Int) { team { nodes { id name } } }',
        variables: { first: 10 },
        itemsPath: 'data.team.nodes'
      },
      mapping: { title: 'name' }
    });
    expect(ok.ok && ok.records).toEqual([{ externalId: 'a', title: 'First of 10' }]);
    expect(api.seen[0].method).toBe('POST');
    const failed = await run({ adapter: 'graphql', config: { url: api.origin, graphql: '{ broken }' } });
    expect(failed).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'the GraphQL server answered with an error: Cannot query field broken'
    });
  });

  it('names the operation it runs in a document with several, and sends no operationName without one', async () => {
    const bodies: Record<string, unknown>[] = [];
    const api = await server((req, res) => {
      const body = JSON.parse(req.body) as Record<string, unknown>;
      bodies.push(body);
      send(res, { data: { people: [{ id: 'a', title: String(body.operationName ?? 'none') }] } });
    });
    const graphql = 'query Drafts { drafts { id } }\nquery People { people { id title } }';
    const named = await run({
      adapter: 'graphql',
      config: { url: api.origin, graphql, operationName: 'People', itemsPath: 'data.people' }
    });
    expect(named.ok && named.records).toEqual([{ externalId: 'a', title: 'People' }]);
    expect(bodies[0]).toEqual({ query: graphql, variables: {}, operationName: 'People' });
    await run({ adapter: 'graphql', config: { url: api.origin, graphql: '{ people { id title } }' } });
    expect(bodies[1]).not.toHaveProperty('operationName');
  });

  it('reports errors[0].message from an HTTP 400 JSON reply, and keeps a bare 400 or a non-JSON one as the status', async () => {
    const api = await server((req, res) => {
      const { query } = JSON.parse(req.body) as { query: string };
      if (query.includes('invalid'))
        return send(
          res,
          { errors: [{ message: 'Syntax Error: Expected Name' }] },
          { 'content-type': 'application/graphql-response+json; charset=utf-8' },
          400
        );
      if (query.includes('empty')) return send(res, { data: null }, {}, 400);
      if (query.includes('seq')) return send(res, { errors: [{ message: 'nope' }] }, { 'content-type': 'application/json-seq' }, 400);
      if (query.includes('html')) {
        res.writeHead(400, { 'content-type': 'text/html' });
        return res.end('<p>bad</p>');
      }
      send(res, { errors: [{ message: 'Not allowed' }] }, {}, 403);
    });
    const ask = (graphql: string) => run({ adapter: 'graphql', config: { url: api.origin, graphql } });
    expect(await ask('{ invalid }')).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'the GraphQL server answered with an error: Syntax Error: Expected Name'
    });
    expect(await ask('{ empty }')).toMatchObject({ ok: false, code: 'failed', detail: 'the server answered 400' });
    expect(await ask('{ html }')).toMatchObject({ ok: false, code: 'failed', detail: 'the server answered 400' });
    expect(await ask('{ seq }')).toMatchObject({ ok: false, code: 'failed', detail: 'the server answered 400' });
    expect(await ask('{ other }')).toMatchObject({ ok: false, code: 'auth', detail: 'the server answered 403' });
  });

  it('reads the first list under data when it is not told where, and never takes one page of a connection for all of it', async () => {
    const api = await server((req, res) => {
      const { query } = JSON.parse(req.body) as { query: string };
      if (query.includes('paged'))
        return send(res, { data: { posts: { nodes: [{ id: 'p1', title: 'One' }], pageInfo: { hasNextPage: true, endCursor: 'x' } } } });
      send(res, { data: { people: [{ id: 'a', title: 'Ana' }] } });
    });
    const plain = await run({ adapter: 'graphql', config: { url: api.origin, graphql: '{ people { id title } }' } });
    expect(plain.ok && plain.records).toEqual([{ externalId: 'a', title: 'Ana' }]);
    expect(
      await run({
        adapter: 'graphql',
        config: {
          url: api.origin,
          graphql: '{ paged: posts { nodes { id title } pageInfo { hasNextPage } } }',
          itemsPath: 'data.posts.nodes'
        }
      })
    ).toMatchObject({ ok: false, code: 'too-large' });
  });

  describe('paged by cursor (#2168)', () => {
    const query =
      'query Posts($first: Int, $after: String) { posts(first: $first, after: $after) { nodes { id title } pageInfo { hasNextPage endCursor } } }';
    const paged = { type: 'cursor' as const, param: 'after', cursorPath: 'data.posts.pageInfo.endCursor' };
    /** A Relay connection of `pages`, each page's end cursor `c<n>`, and `edit` to change a reply before it is sent. */
    const relay = (pages: string[][], edit: (reply: Record<string, any>, n: number) => unknown = (x) => x, param = 'after') =>
      server((req, res) => {
        const { variables } = JSON.parse(req.body) as { variables: Record<string, unknown> };
        const n = variables[param] === undefined || variables[param] === null ? 0 : Number(String(variables[param]).slice(1));
        const reply = {
          data: {
            posts: {
              nodes: (pages[n] ?? []).map((id) => ({ id, title: id.toUpperCase() })),
              pageInfo: { hasNextPage: n < pages.length - 1, endCursor: `c${n + 1}` }
            }
          }
        };
        send(res, edit(reply, n));
      });
    const sent = (api: { seen: { body: string }[] }) =>
      api.seen.map((r) => (JSON.parse(r.body) as { variables: Record<string, unknown> }).variables);

    it('reads every page, sending each end cursor in its variable, until hasNextPage is false', async () => {
      const api = await relay([['p1', 'p2'], ['p3'], ['p4']]);
      const reply = await run({
        adapter: 'graphql',
        config: { url: api.origin, graphql: query, variables: { first: 2, after: null }, itemsPath: 'data.posts.nodes', pagination: paged }
      });
      expect(reply.ok && reply.records.map((r) => r.externalId)).toEqual(['p1', 'p2', 'p3', 'p4']);
      // The last page still names its end cursor (c3); its hasNextPage ends the read.
      expect(sent(api)).toEqual([
        { first: 2, after: null },
        { first: 2, after: 'c1' },
        { first: 2, after: 'c2' }
      ]);
      // Any variable, and a connection further down, read the same way.
      const site = await relay([['q1'], ['q2']], (reply) => ({ data: { site: { posts: reply.data.posts } } }), 'from');
      const deep = await run({
        adapter: 'graphql',
        config: {
          url: site.origin,
          graphql: 'query($from: String) { site { posts(after: $from) { nodes { id } pageInfo { hasNextPage endCursor } } } }',
          itemsPath: 'data.site.posts.nodes',
          pagination: { type: 'cursor', param: 'from', cursorPath: 'data.site.posts.pageInfo.endCursor' }
        }
      });
      expect(deep.ok && deep.records.map((r) => r.externalId)).toEqual(['q1', 'q2']);
      expect(sent(site)).toEqual([{}, { from: 'c1' }]);
    });

    it('reads only forwards: a connection read backwards, or one around it with pages before, is no whole read', async () => {
      // Newest first (last, before): its first page has no next page, only pages before it.
      const back = await relay(
        [['p3'], ['p2'], ['p1']],
        (reply, n) => ({
          data: {
            posts: { nodes: reply.data.posts.nodes, pageInfo: { hasNextPage: false, hasPreviousPage: n < 2, startCursor: `c${n + 1}` } }
          }
        }),
        'before'
      );
      expect(
        await run({
          adapter: 'graphql',
          config: {
            url: back.origin,
            graphql: 'query($before: String) { posts(last: 1, before: $before) { nodes { id } pageInfo { hasPreviousPage startCursor } } }',
            itemsPath: 'data.posts.nodes',
            pagination: { type: 'cursor', param: 'before', cursorPath: 'data.posts.pageInfo.startCursor' }
          }
        })
      ).toMatchObject({ ok: false, code: 'too-large' });
      expect(back.seen).toHaveLength(1);
      // A page after the first may say it has pages before it, as a forward read's do.
      const forward = await relay([['p1'], ['p2']], (reply, n) => ((reply.data.posts.pageInfo.hasPreviousPage = n > 0), reply));
      const read = await run({
        adapter: 'graphql',
        config: { url: forward.origin, graphql: query, itemsPath: 'data.posts.nodes', pagination: paged }
      });
      expect(read.ok && read.records.map((r) => r.externalId)).toEqual(['p1', 'p2']);
      // The last group's posts are not all the posts.
      const groups = await relay([['p1']], (reply) => ({
        data: { group: { pageInfo: { hasNextPage: false, hasPreviousPage: true }, posts: reply.data.posts } }
      }));
      expect(
        await run({
          adapter: 'graphql',
          config: {
            url: groups.origin,
            graphql: query,
            itemsPath: 'data.group.posts.nodes',
            pagination: { ...paged, cursorPath: 'data.group.posts.pageInfo.endCursor' }
          }
        })
      ).toMatchObject({ ok: false, code: 'too-large' });
      // Read from a cursor the settings give, the records before it are not read either.
      const from = await relay([['p1'], ['p2']], (reply) => ((reply.data.posts.pageInfo.hasPreviousPage = true), reply));
      expect(
        await run({
          adapter: 'graphql',
          config: { url: from.origin, graphql: query, variables: { after: 'c0' }, itemsPath: 'data.posts.nodes', pagination: paged }
        })
      ).toMatchObject({ ok: false, code: 'too-large' });
    });

    it('ends when the cursor does, for a server that gives no hasNextPage', async () => {
      for (const last of ['', null]) {
        const api = await relay([['p1'], ['p2']], (reply, n) => ({
          data: { posts: { nodes: reply.data.posts.nodes, pageInfo: { endCursor: n === 0 ? 'c1' : last } } }
        }));
        const reply = await run({
          adapter: 'graphql',
          config: { url: api.origin, graphql: query, itemsPath: 'data.posts.nodes', pagination: paged }
        });
        expect(reply.ok && reply.records.map((r) => r.externalId)).toEqual(['p1', 'p2']);
        expect(api.seen).toHaveLength(2);
      }
    });

    it('reads a cursor wherever its connection gives it: beside the records, in a list, on the last edge', async () => {
      const custom = await relay([['p1'], ['p2']], (reply, n) => ({
        data: {
          posts: { items: reply.data.posts.nodes, meta: { pagination: { next: n === 0 ? 'c1' : null } }, ends: [n === 0 ? 'c1' : null] }
        }
      }));
      const meta = await run({
        adapter: 'graphql',
        config: {
          url: custom.origin,
          graphql: query,
          itemsPath: 'data.posts.items',
          pagination: { ...paged, cursorPath: 'data.posts.meta.pagination.next' }
        }
      });
      expect(meta.ok && meta.records.map((r) => r.externalId)).toEqual(['p1', 'p2']);
      const listed = await run({
        adapter: 'graphql',
        config: {
          url: custom.origin,
          graphql: query,
          itemsPath: 'data.posts.items',
          pagination: { ...paged, cursorPath: 'data.posts.ends[0]' }
        }
      });
      expect(listed.ok && listed.records.map((r) => r.externalId)).toEqual(['p1', 'p2']);
      // An edge's own cursor, until a page has no edges to give one.
      const edges = await relay([['p1'], ['p2']], (reply, n) => ({
        data: { tx: { edges: reply.data.posts.nodes.map((node: unknown) => ({ cursor: `c${n + 1}`, node })) } }
      }));
      const edged = await run({
        adapter: 'graphql',
        config: {
          url: edges.origin,
          graphql: query,
          itemsPath: 'data.tx.edges',
          pagination: { ...paged, cursorPath: 'data.tx.edges[0].cursor' }
        },
        mapping: { externalId: 'node.id', title: 'node.title' }
      });
      expect(edged.ok && edged.records.map((r) => r.externalId)).toEqual(['p1', 'p2']);
      expect(edges.seen).toHaveLength(3);
    });
    it('never takes part of a read for all of it', async () => {
      const config = { graphql: query, itemsPath: 'data.posts.nodes', pagination: paged };
      const failure = async (api: { origin: string }, more: Record<string, unknown> = {}) =>
        run({ adapter: 'graphql', config: { ...config, url: api.origin, ...more } });
      // A next page with no cursor to ask for it by.
      const noCursor = await relay([['p1'], ['p2']], (reply) => ((reply.data.posts.pageInfo.endCursor = null), reply));
      expect(await failure(noCursor)).toMatchObject({
        ok: false,
        code: 'invalid',
        detail: 'the GraphQL reply says it has more pages but gives no cursor at data.posts.pageInfo.endCursor'
      });
      // A cursor and a hasNextPage asked for by other names (aliases) are not there at all.
      const aliased = await relay([['p1'], ['p2']], (reply) => ({
        data: { posts: { nodes: reply.data.posts.nodes, pageInfo: { more: true, cursor: 'c1' } } }
      }));
      expect(await failure(aliased)).toMatchObject({
        ok: false,
        code: 'invalid',
        detail: 'the GraphQL reply has no cursor at data.posts.pageInfo.endCursor'
      });
      const circle = await relay([['p1'], ['p2'], ['p3']], (reply) => ((reply.data.posts.pageInfo.endCursor = 'c1'), reply));
      expect(await failure(circle)).toMatchObject({ ok: false, code: 'invalid', detail: 'its pages go round in a circle' });
      // A cursor the settings start from that the server gives back is a circle at once.
      const back = await relay([['p1'], ['p2']], (reply) => ((reply.data.posts.pageInfo.endCursor = 'c0'), reply));
      expect(await failure(back, { variables: { after: 'c0' } })).toMatchObject({
        ok: false,
        code: 'invalid',
        detail: 'its pages go round in a circle'
      });
      expect(back.seen).toHaveLength(1);
      // A circle back to any cursor read before, not only the last.
      const loop = await relay(
        [['p1'], ['p2'], ['p3']],
        (reply, n) => ((reply.data.posts.pageInfo = { hasNextPage: true, endCursor: n === 2 ? 'c1' : `c${n + 1}` }), reply)
      );
      expect(await failure(loop)).toMatchObject({ ok: false, code: 'invalid', detail: 'its pages go round in a circle' });
      expect(loop.seen).toHaveLength(3);
      // An error on a later page, whatever data comes with it.
      const broken = await relay([['p1'], ['p2']], (reply, n) => (n === 1 ? { ...reply, errors: [{ message: 'Rate limited' }] } : reply));
      expect(await failure(broken)).toMatchObject({
        ok: false,
        code: 'failed',
        detail: 'the GraphQL server answered with an error: Rate limited'
      });
      // A connection around the paged one that has more is still a part left unread.
      const nested = await relay([['p1']], (reply) => ({ data: { feed: { pageInfo: { hasNextPage: true }, posts: reply.data.posts } } }));
      expect(
        await failure(nested, {
          itemsPath: 'data.feed.posts.nodes',
          pagination: { ...paged, cursorPath: 'data.feed.posts.pageInfo.endCursor' }
        })
      ).toMatchObject({ ok: false, code: 'too-large' });
      // A page with no records and no cursor, whose pageInfo says there is more.
      const emptied = await relay([['p1'], ['p2']], (reply, n) =>
        n === 1 ? { data: { posts: { nodes: [], pageInfo: { hasNextPage: true } } } } : reply
      );
      expect(await failure(emptied)).toMatchObject({
        ok: false,
        code: 'invalid',
        detail: 'the GraphQL reply has no cursor at data.posts.pageInfo.endCursor'
      });
      // A sibling connection's cursor ends with that connection, not the records' (GitHub's issues beside its pull requests).
      const sibling = await relay([['p1'], ['p2']], (reply) => ({
        data: {
          repo: {
            issues: { nodes: reply.data.posts.nodes, pageInfo: { more: true } },
            pulls: { paging: { hasNextPage: false, endCursor: 'x' } }
          }
        }
      }));
      expect(
        await failure(sibling, {
          itemsPath: 'data.repo.issues.nodes',
          pagination: { ...paged, cursorPath: 'data.repo.pulls.paging.endCursor' }
        })
      ).toMatchObject({
        ok: false,
        code: 'invalid',
        detail: 'the cursor at data.repo.pulls.paging.endCursor pages a connection the records at data.repo.issues.nodes are not in'
      });
      // A cursor of a connection the records are not in, its pageInfo by any name, would read the same records again.
      const other = await relay([['p1'], ['p2']], (reply) => ({
        data: { ...reply.data, tags: { paging: { hasNextPage: false, endCursor: 't1' } } }
      }));
      expect(await failure(other, { pagination: { ...paged, cursorPath: 'data.tags.paging.endCursor' } })).toMatchObject({
        ok: false,
        code: 'invalid',
        detail: 'the cursor at data.tags.paging.endCursor pages a connection the records at data.posts.nodes are not in'
      });
      // With no itemsPath, every page is read from the list the first had first.
      const shifting = await server((req, res) => {
        const { variables } = JSON.parse(req.body) as { variables: Record<string, unknown> };
        send(
          res,
          variables.after
            ? { data: { posts: null, tags: [{ id: 't1' }], next: null } }
            : { data: { posts: [{ id: 'p1' }], tags: [{ id: 't1' }], next: 'c1' } }
        );
      });
      expect(
        await run({
          adapter: 'graphql',
          config: { url: shifting.origin, graphql: query, pagination: { ...paged, cursorPath: 'data.next' } }
        })
      ).toMatchObject({ ok: false, code: 'invalid', detail: 'there is no list of records at data.posts' });
    });

    it('stops at the most records a sync reads, as soon as it has more', async () => {
      const big = (n: number) => Array.from({ length: 1000 }, (_, i) => `p${n}-${i}`);
      const api = await relay(Array.from({ length: 7 }, (_, n) => big(n)));
      expect(
        await run({ adapter: 'graphql', config: { url: api.origin, graphql: query, itemsPath: 'data.posts.nodes', pagination: paged } })
      ).toMatchObject({ ok: false, code: 'too-large' });
      expect(api.seen).toHaveLength(6);
      const all = await relay(Array.from({ length: 5 }, (_, n) => big(n)));
      const most = await run({
        adapter: 'graphql',
        config: { url: all.origin, graphql: query, itemsPath: 'data.posts.nodes', pagination: paged }
      });
      expect(most.ok && most.records).toHaveLength(5000);
    });

    it('is taken only by cursor, in a variable its query declares', () => {
      const doc = (config: Record<string, unknown>) => ({
        schemaVersion: 1,
        id: 's',
        name: 'S',
        adapter: 'graphql',
        collectionId: 'posts',
        config: { url: 'https://api.example/graphql', graphql: query, ...config }
      });
      expect(sourceDocProblem(doc({ pagination: paged }))).toBeNull();
      expect(sourceDocProblem(doc({ pagination: { type: 'none' } }))).toBeNull();
      expect(
        sourceDocProblem(
          doc({ graphql: 'query($ , from , : String) { posts(after: $from) { nodes { id } } }', pagination: { ...paged, param: 'from' } })
        )
      ).toBeNull();
      expect(sourceDocProblem(doc({ pagination: { type: 'page', param: 'page', size: 10 } }))).toMatch(/not none or cursor/);
      expect(sourceDocProblem(doc({ pagination: { ...paged, param: '$after' } }))).toMatch(/not a GraphQL name/);
      expect(sourceDocProblem(doc({ pagination: { ...paged, param: 'cursor' } }))).toMatch(/never declares the cursor variable \$cursor/);
      // A longer name that starts with it, a comment or a string declares nothing.
      expect(sourceDocProblem(doc({ graphql: 'query($afterAll: String) { posts { nodes { id } } }', pagination: paged }))).toMatch(
        /never declares the cursor variable \$after/
      );
      expect(
        sourceDocProblem(
          doc({
            graphql: '# $cursor: String\nquery { posts(where: "$cursor: x") { nodes { id } } }',
            pagination: { ...paged, param: 'cursor' }
          })
        )
      ).toMatch(/never declares/);
    });
  });
});

/** A Contentful Delivery API reply: two team members, each photo an asset the reply includes. */
const cda = {
  sys: { type: 'Array' },
  total: 2,
  skip: 0,
  limit: 100,
  items: [
    {
      sys: { id: 'ana', type: 'Entry', createdAt: '2026-03-04T10:00:00.000Z', updatedAt: '2026-03-05T10:00:00.000Z' },
      fields: {
        title: 'Ana Ruiz',
        slug: 'ana-ruiz',
        role: 'Architect',
        photo: { sys: { type: 'Link', linkType: 'Asset', id: 'photo-ana' } },
        mentor: { sys: { type: 'Link', linkType: 'Entry', id: 'ben' } },
        body: {
          nodeType: 'document',
          data: {},
          content: [
            { nodeType: 'heading-2', data: {}, content: [{ nodeType: 'text', value: 'About', marks: [], data: {} }] },
            {
              nodeType: 'paragraph',
              data: {},
              content: [
                { nodeType: 'text', value: 'Designs ', marks: [], data: {} },
                { nodeType: 'text', value: 'libraries', marks: [{ type: 'bold' }], data: {} },
                { nodeType: 'text', value: ' — see ', marks: [], data: {} },
                {
                  nodeType: 'hyperlink',
                  data: { uri: 'https://example.com/work' },
                  content: [{ nodeType: 'text', value: 'her work', marks: [], data: {} }]
                }
              ]
            },
            {
              nodeType: 'unordered-list',
              data: {},
              content: [
                {
                  nodeType: 'list-item',
                  data: {},
                  content: [{ nodeType: 'paragraph', data: {}, content: [{ nodeType: 'text', value: 'Leeds', marks: [], data: {} }] }]
                }
              ]
            },
            {
              nodeType: 'embedded-asset-block',
              data: { target: { sys: { type: 'Link', linkType: 'Asset', id: 'photo-ana' } } },
              content: []
            }
          ]
        }
      }
    },
    {
      sys: { id: 'ben', type: 'Entry', createdAt: '2026-03-01T10:00:00.000Z' },
      fields: { title: 'Ben Okafor', role: 'Engineer', mentor: { sys: { type: 'Link', linkType: 'Entry', id: 'ana' } } }
    }
  ],
  includes: {
    Asset: [
      {
        sys: { id: 'photo-ana', type: 'Asset' },
        fields: { title: 'Ana at the studio', file: { url: '//images.ctfassets.net/space/photo-ana/ana.png', contentType: 'image/png' } }
      }
    ]
  }
};

describe('a reply with no list of records where the settings say (#3048)', () => {
  const mapping = { title: 'fields.fullName' };
  const query = 'query Clinic { clinic { team { nodes { id } } } }';
  type Shown = { reply?: { value: Record<string, unknown>; paths: string[]; clipped: boolean } };

  it('is shown to a REST sample, shortened, with where its lists are, whether the path is empty or wrong', async () => {
    const departments = people(40);
    const api = await server((_req, res) =>
      send(res, { clinic: { name: 'North', wards: { open: people(2) } }, departments, note: 'x'.repeat(2000) })
    );
    for (const itemsPath of [undefined, 'clinic.departments']) {
      const sample = await run({
        adapter: 'rest',
        mode: 'sample',
        config: { url: api.origin, ...(itemsPath ? { itemsPath } : {}) },
        mapping
      });
      expect(sample).toMatchObject({ ok: false, code: 'invalid', detail: `there is no list of records at ${itemsPath ?? 'the reply'}` });
      const { reply } = sample as Shown;
      expect(reply?.paths).toEqual(['departments', 'clinic.wards.open']);
      expect(reply?.clipped).toBe(true);
      // A few of each list, and no long text cut where a secret could be left half shown.
      expect(reply?.value.departments).toEqual([...departments.slice(0, 3), '(37 more not shown here.)']);
      expect(reply?.value.note).toBe('(Text of 2000 characters, not shown here.)');
      expect(reply?.value.clinic).toEqual({ name: 'North', wards: { open: people(2) } });
    }
    // A sync is never sent it, and records read are shown as records, not as a reply.
    expect(await run({ adapter: 'rest', config: { url: api.origin }, mapping })).not.toHaveProperty('reply');
    const unmapped = await run({
      adapter: 'rest',
      mode: 'sample',
      config: { url: api.origin, itemsPath: 'departments' },
      mapping: { title: 'missing' }
    });
    expect(unmapped).toMatchObject({ ok: false, code: 'invalid', raw: departments.slice(0, 3) });
    expect(unmapped).not.toHaveProperty('reply');
  });

  it('is not shown for a later page, whose path the first already read records at', async () => {
    const api = await server((req, res) =>
      send(res, ['0', '1'].includes(req.url.searchParams.get('page') ?? '') ? { items: people(2) } : { error: 'gone', other: [{ id: 9 }] })
    );
    for (const pagination of [
      { type: 'page' as const, param: 'page', size: 2 },
      { type: 'offset' as const, param: 'page', limit: 2 }
    ]) {
      const later = await run({ adapter: 'rest', mode: 'sample', config: { url: api.origin, itemsPath: 'items', pagination }, mapping });
      expect(later).toMatchObject({ ok: false, code: 'invalid', detail: 'there is no list of records at items' });
      expect(later).not.toHaveProperty('reply');
    }
  });

  it('is shown to a GraphQL sample, its data read for lists with no path, and before its cursor is checked', async () => {
    const api = await server((_req, res) =>
      send(res, { data: { clinic: { team: { nodes: [{ id: 'n1' }], pageInfo: { endCursor: null } } } } })
    );
    const inferred = await run({ adapter: 'graphql', mode: 'sample', config: { url: api.origin, graphql: query }, mapping });
    expect(inferred).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: 'the reply’s data holds no list of records; say where it is (itemsPath)'
    });
    expect((inferred as Shown).reply?.paths).toEqual(['data.clinic.team.nodes']);
    // A wrong path with the cursor of the connection the records are really in says the path is wrong, with the reply.
    const wrong = await run({
      adapter: 'graphql',
      mode: 'sample',
      config: {
        url: api.origin,
        graphql: query,
        itemsPath: 'data.posts.nodes',
        pagination: { type: 'cursor', param: 'after', cursorPath: 'data.clinic.team.pageInfo.endCursor' }
      },
      mapping
    });
    expect(wrong).toMatchObject({ ok: false, code: 'invalid', detail: 'there is no list of records at data.posts.nodes' });
    expect((wrong as Shown).reply?.paths).toEqual(['data.clinic.team.nodes']);
    // An answer with errors is no reply to read records from.
    const errored = await server((_req, res) => send(res, { errors: [{ message: 'Nope' }], data: { clinic: {} } }));
    expect(await run({ adapter: 'graphql', mode: 'sample', config: { url: errored.origin, graphql: query }, mapping })).not.toHaveProperty(
      'reply'
    );
  });

  it('is not shown for a kind of source whose records are always in the same place', async () => {
    const api = await server((_req, res) => send(res, { posts: [] }));
    const fixed = await run({ adapter: 'wordpress', mode: 'sample', config: { url: api.origin } });
    expect(fixed).toMatchObject({ ok: false, code: 'invalid', detail: 'there is no list of records at the reply' });
    expect(fixed).not.toHaveProperty('reply');
  });
});

describe('a Contentful source', () => {
  it('reads every entry of its content type with its token, resolves linked assets and entries, and turns Rich Text into entry text', async () => {
    const api = await server((req, res) =>
      send(
        res,
        req.headers.authorization === `Bearer ${SECRET}` ? cda : { sys: { type: 'Error', id: 'AccessTokenInvalid' } },
        {},
        req.headers.authorization === `Bearer ${SECRET}` ? 200 : 401
      )
    );
    const reply = await run(
      {
        adapter: 'contentful',
        config: { spaceId: 'space1', contentType: 'teamMember', credentials: { token: { $secret: 'cda' } } },
        mapping: {
          featuredImageUrl: 'fields.photo.fields.file.url',
          featuredImageAlt: 'fields.photo.fields.title',
          values: { role: 'fields.role', mentor: 'fields.mentor.fields.title' }
        },
        fields: { role: 'string', mentor: 'string' },
        secrets: { cda: SECRET }
      },
      { contentful: api.origin }
    );
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(api.seen[0].url.pathname).toBe('/spaces/space1/environments/master/entries');
    expect(Object.fromEntries(api.seen[0].url.searchParams)).toMatchObject({ content_type: 'teamMember', include: '2', skip: '0' });
    const [ana, ben] = reply.records;
    expect(ana).toMatchObject({
      externalId: 'ana',
      title: 'Ana Ruiz',
      slug: 'ana-ruiz',
      publishedAt: '2026-03-04',
      updatedAt: '2026-03-05',
      featuredImage: { $image: { url: 'https://images.ctfassets.net/space/photo-ana/ana.png', alt: 'Ana at the studio' } },
      values: { role: 'Architect', mentor: 'Ben Okafor' }
    });
    expect(ana.body).toEqual([
      { type: 'h2', spans: [{ text: 'About' }] },
      {
        type: 'p',
        spans: [
          { text: 'Designs ' },
          { text: 'libraries', strong: true },
          { text: ' — see ' },
          { text: 'her work', link: { type: 'url', target: 'https://example.com/work' } }
        ]
      },
      { type: 'ul', items: [[{ text: 'Leeds' }]] },
      // The picture in its text, at its place, brought into the library as the sync goes.
      { type: 'image', assetId: '$image:https://images.ctfassets.net/space/photo-ana/ana.png', alt: 'Ana at the studio' }
    ]);
    // Links that go round (Ben's mentor is Ana, whose mentor is Ben) end where they would repeat.
    expect(ben.values).toEqual({ role: 'Engineer', mentor: 'Ana Ruiz' });
    expect(reply.images.map((i) => i.key)).toEqual(['url:https://images.ctfassets.net/space/photo-ana/ana.png']);
    // Every entry read, a page at a time, each from where the last ended.
    expect(api.seen.map((r) => r.url.searchParams.get('skip'))).toEqual(['0']);
    // Its token, refused: the author is told to check it.
    const refused = await run(
      {
        adapter: 'contentful',
        config: { spaceId: 'space1', contentType: 'teamMember', credentials: { token: { $secret: 'cda' } } },
        secrets: { cda: 'wrong-token' }
      },
      { contentful: api.origin }
    );
    expect(refused).toMatchObject({ ok: false, code: 'auth' });
  });

  it('counts each link in Rich Text it cannot keep once, however many runs its words are (#1426)', () => {
    const text = (value: string, marks: string[] = []) => ({ nodeType: 'text', value, marks: marks.map((type) => ({ type })) });
    const doc = {
      nodeType: 'document',
      content: [
        {
          nodeType: 'paragraph',
          content: [
            { nodeType: 'hyperlink', data: { uri: '/about/' }, content: [text('our '), text('studio', ['bold'])] },
            text(' and '),
            { nodeType: 'entry-hyperlink', data: { target: { sys: { id: 'x' } } }, content: [text('Ben')] }
          ]
        },
        {
          nodeType: 'unordered-list',
          content: [
            {
              nodeType: 'list-item',
              content: [
                {
                  nodeType: 'paragraph',
                  content: [{ nodeType: 'hyperlink', data: { uri: 'https://example.com/' }, content: [text('kept')] }]
                }
              ]
            }
          ]
        }
      ]
    };
    const read: LinkRead = { dropped: 0 };
    const blocks = contentfulRichText(doc, read);
    expect(read.dropped).toBe(2);
    expect(blocks[0]).toEqual({ type: 'p', spans: [{ text: 'our ' }, { text: 'studio', strong: true }, { text: ' and Ben' }] });
    expect(blocks[1]).toEqual({ type: 'ul', items: [[{ text: 'kept', link: { type: 'url', target: 'https://example.com/' } }]] });
    // Read from a page it was shown on, a relative one goes where it went there.
    const based: LinkRead = { base: 'https://old.example/posts/a/', dropped: 0 };
    expect(JSON.stringify(contentfulRichText(doc, based))).toContain('https://old.example/about/');
    expect(based.dropped).toBe(1);
    // Markdown's links are read as HTML's are.
    const md: LinkRead = { dropped: 0 };
    expect(markdownRichText('[home](/) and [mail](mailto:a@example.org)', md)).toEqual([
      { type: 'p', spans: [{ text: 'home and ' }, { text: 'mail', link: { type: 'email', target: 'a@example.org' } }] }
    ]);
    expect(md.dropped).toBe(1);
  });
});

describe('a Contentful source read page by page', () => {
  it('reads until it has as many entries as the space says, and fails when a reply does not say', async () => {
    const one = (id: string) => ({ sys: { id, createdAt: '2026-01-01T00:00:00Z' }, fields: { title: id } });
    const api = await server((req, res) => {
      const skip = Number(req.url.searchParams.get('skip'));
      if (req.url.pathname.includes('/broken/')) return send(res, { items: [one('x')], skip });
      if (req.url.pathname.includes('/short/')) return send(res, { items: skip ? [] : [one('a')], total: 3, skip });
      send(res, { items: [one(`e${skip}`)], total: 2, skip });
    });
    const env = { contentful: api.origin };
    const config = (space: string) => ({ spaceId: space, contentType: 't', credentials: { token: { $secret: 'c' } } });
    const paged = await run({ adapter: 'contentful', config: config('s'), secrets: { c: SECRET } }, env);
    expect(paged.ok && paged.records.map((r) => r.externalId)).toEqual(['e0', 'e1']);
    expect(await run({ adapter: 'contentful', config: config('broken'), secrets: { c: SECRET } }, env)).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await run({ adapter: 'contentful', config: config('short'), secrets: { c: SECRET } }, env)).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'Contentful stopped before its last entry'
    });
  });
});

describe('Sanity, Strapi and WordPress sources', () => {
  it('Sanity: runs its GROQ query, with its token when it has one', async () => {
    const api = await server((req, res) =>
      send(res, { result: [{ _id: 'p1', _createdAt: '2026-01-02T00:00:00Z', title: 'First', slug: { current: 'first' } }] })
    );
    const reply = await run(
      {
        adapter: 'sanity',
        config: { projectId: 'abc123', dataset: 'production', groq: '*[_type == "post"]', credentials: { token: { $secret: 's' } } },
        secrets: { s: SECRET }
      },
      { sanity: api.origin }
    );
    expect(reply.ok && reply.records).toEqual([{ externalId: 'p1', title: 'First', slug: 'first', publishedAt: '2026-01-02' }]);
    expect(api.seen[0].url.pathname).toBe('/v2021-10-21/data/query/production');
    expect(api.seen[0].url.searchParams.get('query')).toBe('*[_type == "post"]');
    // Published documents only, before the query's own slices, whatever the token may read (#4651).
    expect(api.seen[0].url.searchParams.get('perspective')).toBe('published');
    expect(api.seen[0].headers.authorization).toBe(`Bearer ${SECRET}`);
    // Without a token, none is sent; a draft (or a release's version) a token could read is never a record.
    const open = await server((_req, res) =>
      send(res, {
        result: [
          { _id: 'p1', title: 'Live' },
          { _id: 'drafts.p1', title: 'Unpublished' },
          { _id: 'versions.r1.p1', title: 'Planned' }
        ]
      })
    );
    const unsigned = await run(
      { adapter: 'sanity', config: { projectId: 'abc123', dataset: 'production', groq: '*' } },
      { sanity: open.origin }
    );
    expect(unsigned.ok && unsigned.records.map((r) => r.title)).toEqual(['Live']);
    expect(open.seen[0].headers.authorization).toBeUndefined();
  });

  it('Strapi: reads 4’s attributes and 5’s flat documents alike, page by page, with media on the server made whole', async () => {
    const v4 = await server((req, res) => {
      const page = Number(req.url.searchParams.get('pagination[page]'));
      send(res, {
        data: [
          {
            id: page,
            attributes: {
              title: `Post ${page}`,
              slug: `post-${page}`,
              publishedAt: '2026-02-0' + page + 'T00:00:00.000Z',
              cover: { data: { id: 9, attributes: { url: `/uploads/p${page}.png` } } }
            }
          }
        ],
        meta: { pagination: { page, pageCount: 2 } }
      });
    });
    const four = await run({ adapter: 'strapi', config: { url: v4.origin, resource: 'articles' }, mode: 'sample' });
    expect(four.ok && four.records.map((r) => [r.externalId, r.title, r.publishedAt])).toEqual([
      ['1', 'Post 1', '2026-02-01'],
      ['2', 'Post 2', '2026-02-02']
    ]);
    // A picture on the CMS's own server is read at its whole address, and fetched there when the CMS is on this computer (#3059).
    expect(four.ok && (four.raw as Array<{ cover: { url: string } }>).map((r) => r.cover.url)).toEqual([
      `${v4.origin}/uploads/p1.png`,
      `${v4.origin}/uploads/p2.png`
    ]);
    expect(
      await run({ adapter: 'strapi', config: { url: v4.origin, resource: 'articles' }, mapping: { featuredImageUrl: 'cover.url' } })
    ).toMatchObject({ ok: true, fetched: [`${v4.origin}/uploads/p1.png`, `${v4.origin}/uploads/p2.png`] });
    // A field of its own called key never stands in for who a record is.
    const v5 = await server((_req, res) =>
      send(res, {
        data: [{ id: 4, documentId: 'doc-abc', key: 'its-own', title: 'Hello', cover: { url: 'https://cdn.example/hello.png' } }],
        meta: { pagination: { page: 1, pageCount: 1 } }
      })
    );
    const five = await run({
      adapter: 'strapi',
      config: { url: `${v5.origin}/`, resource: 'articles' },
      mapping: { featuredImageUrl: 'cover.url' }
    });
    expect(five.ok && five.records).toEqual([
      { externalId: 'doc-abc', title: 'Hello', featuredImage: { $image: { url: 'https://cdn.example/hello.png' } } }
    ]);
    expect(v5.seen[0].url.pathname).toBe('/api/articles');
  });

  it('Strapi: asks for the count of pages, which a server with counts off by default gives only when asked', async () => {
    // Strapi 5 with rest.withCount off: page and pageSize always, pageCount only for pagination[withCount]=true.
    const counting = await server((req, res) => {
      const page = Number(req.url.searchParams.get('pagination[page]'));
      const counted = req.url.searchParams.get('pagination[withCount]') === 'true';
      send(res, {
        data: page <= 2 ? [{ id: page, documentId: `doc-${page}`, title: `Post ${page}` }] : [],
        meta: { pagination: { page, pageSize: 100, ...(counted ? { pageCount: 2, total: 150 } : {}) } }
      });
    });
    // A Site address that turns the count off is overruled: without it no read can be known whole.
    const read = await run({
      adapter: 'strapi',
      config: { url: `${counting.origin}/?pagination[withCount]=false&locale=en`, resource: 'articles' }
    });
    expect(read.ok && read.records.map((r) => r.externalId)).toEqual(['doc-1', 'doc-2']);
    expect(counting.seen.map((r) => r.url.searchParams.getAll('pagination[withCount]'))).toEqual([['true'], ['true']]);
    expect(counting.seen[0].url.searchParams.get('locale')).toBe('en');
    // A server that still gives no count is refused rather than read in part.
    const silent = await server((req, res) =>
      send(res, {
        data: [{ id: 1, title: 'One' }],
        meta: { pagination: { page: Number(req.url.searchParams.get('pagination[page]')), pageSize: 100 } }
      })
    );
    expect(await run({ adapter: 'strapi', config: { url: silent.origin, resource: 'articles' } })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
  });

  it('Directus: reads a public collection in order of its id, with no token, by the kind’s own reading of a record', async () => {
    const records = [
      { id: 1, title: 'First', slug: 'first', date_updated: '2026-04-02T10:00:00Z', status: 'published' },
      { id: 2, title: 'Second', slug: 'second', date_updated: null, status: 'published' }
    ];
    const api = await server((req, res) => {
      const offset = Number(req.url.searchParams.get('offset'));
      send(res, { data: records.slice(offset, offset + 100), meta: { filter_count: 2 } });
    });
    const reply = await run({ adapter: 'directus', config: { url: api.origin, resource: 'articles' } });
    expect(reply.ok && reply.records).toEqual([
      { externalId: '1', title: 'First', slug: 'first', updatedAt: '2026-04-02' },
      { externalId: '2', title: 'Second', slug: 'second' }
    ]);
    expect(api.seen.map((r) => r.url.pathname)).toEqual(['/items/articles', '/items/articles']);
    expect(Object.fromEntries(api.seen[0].url.searchParams)).toEqual({
      fields: '*',
      sort: 'id',
      limit: '100',
      offset: '0',
      meta: 'filter_count'
    });
    // A short page is never taken for the last: the next is asked from the last record read, and only one with nothing
    // after it ends the read.
    expect(api.seen[1].url.searchParams.get('offset')).toBe('1');
    expect(
      api.seen.every(
        (r) =>
          r.headers.authorization === undefined &&
          r.method === 'GET' &&
          r.url.searchParams.get('meta') === 'filter_count' &&
          r.url.searchParams.get('sort') === 'id'
      )
    ).toBe(true);
  });

  it('Directus: downloads a mapped file field from its public asset address under its path prefix, as an ID or an expanded file', async () => {
    const A = '3f1c9a52-7b1e-4a58-9d3c-0a1b2c3d4e5f';
    const B = '9a8b7c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d';
    const C = '11111111-2222-4333-8444-555555555555';
    const meta = (id: string, modified: string) => ({
      id,
      type: 'image/png',
      filename_download: `${id.slice(0, 4)}.png`,
      description: 'A bee',
      filesize: '10',
      modified_on: modified,
      uploaded_on: uploaded
    });
    let modified = '2026-01-01T00:00:00Z';
    let uploaded = '2026-01-01T00:00:00Z';
    const records = [
      { id: 1, title: 'ID', cover: A, other: null, ref: C },
      { id: 2, title: 'Expanded', cover: null, other: { ...meta(B, modified), description: 'A cow' }, ref: null },
      { id: 3, title: 'None', cover: null, other: null, ref: null }
    ];
    const api = await server((req, res) => {
      if (req.url.pathname.endsWith('/files')) {
        // Only A is a file; C is another collection's UUID.
        const wanted = (req.url.searchParams.get('filter[id][_in]') ?? '').split(',');
        return send(res, { data: wanted.includes(A) ? [meta(A, modified)] : [] });
      }
      const offset = Number(req.url.searchParams.get('offset'));
      send(res, { data: records.slice(offset, offset + 100), meta: { filter_count: 3 } });
    });
    const cms = `${api.origin}/team/cms/`;
    const at = (id: string) => `${api.origin}/team/cms/assets/${id}`;
    const sync = (featuredImageUrl: string) =>
      run({
        adapter: 'directus',
        config: { url: cms, resource: 'articles' },
        mapping: { externalId: 'id', title: 'title', featuredImageUrl }
      });

    // A file's ID is read where it is (Directus named it a file), with its description as the alt text.
    const byId = await sync('cover');
    expect(byId.ok).toBe(true);
    if (!byId.ok) return;
    expect(byId.fetched).toEqual([at(A)]);
    expect(byId.records.map((r) => r.featuredImage?.$image.url)).toEqual([at(A), undefined, undefined]);
    expect(byId.records[0].featuredImage?.$image.alt).toBe('A bee');
    // The picture arrives as bytes, so the entry needs the server no more; none was asked with a token.
    expect(byId.images).toHaveLength(1);
    expect(byId.images[0].bytes?.length).toBe(3);
    expect(api.seen.every((r) => r.headers.authorization === undefined)).toBe(true);
    expect(api.seen.filter((r) => r.url.pathname.endsWith('/files')).map((r) => r.url.pathname)).toEqual(['/team/cms/files']);
    // An expanded file, and the same one by `$files`, are read the same way.
    expect(((await sync('other')) as { fetched: string[] }).fetched).toEqual([at(B)]);
    expect(((await sync('$files.other')) as { fetched: string[] }).fetched).toEqual([at(B)]);
    // A UUID Directus did not name a file is none.
    expect((await sync('ref')).ok).toBe(false);
    // Replacing the file under the same ID changes what the picture is known by.
    const before = byId.records[0].featuredImage?.$image.id;
    modified = '2026-02-02T00:00:00Z';
    const after = await sync('cover');
    expect(after.ok).toBe(true);
    expect(after.ok && after.records[0].featuredImage?.$image.id).not.toBe(before);
    // So does a new upload alone, and a lookup Directus fails stops the read rather than clearing the picture.
    const mid = after.ok ? after.records[0].featuredImage?.$image.id : undefined;
    uploaded = '2026-03-03T00:00:00Z';
    const reuploaded = await sync('cover');
    expect(reuploaded.ok && reuploaded.records[0].featuredImage?.$image.id).not.toBe(mid);
  });

  it('Directus: fails the read when what it says of its files cannot be had, and never takes a primary key for a file', async () => {
    const A = '3f1c9a52-7b1e-4a58-9d3c-0a1b2c3d4e5f';
    let status = 200;
    const api = await server((req, res) => {
      if (req.url.pathname.endsWith('/files')) {
        // The record's own key is also a file, which it still never is.
        return send(
          res,
          status === 200 ? { data: [{ id: A, type: 'image/png', filename_download: 'a.png' }] } : { errors: [] },
          {},
          status
        );
      }
      send(res, { data: [{ id: A, title: 'Self', cover: A }], meta: { filter_count: 1 } });
    });
    const sync = () =>
      run({
        adapter: 'directus',
        config: { url: api.origin, resource: 'articles', sortField: 'id' },
        mapping: { externalId: 'id', title: 'title', featuredImageUrl: 'cover.url' }
      });
    const ok = await sync();
    expect(ok.ok && ok.records[0].externalId).toBe(A);
    expect(ok.ok && ok.records[0].featuredImage?.$image.url).toBe(`${api.origin}/assets/${A}`);
    status = 500;
    expect((await sync()).ok).toBe(false);
  });

  it('Directus: reads a file ID through $files when files cannot be read, and leaves an object that is no file alone', async () => {
    const A = '3f1c9a52-7b1e-4a58-9d3c-0a1b2c3d4e5f';
    const api = await server((req, res) => {
      if (req.url.pathname.endsWith('/files')) return send(res, { errors: [{ message: 'no' }] }, {}, 403);
      send(res, {
        data: [
          {
            id: '5f8c1a52-7b1e-4a58-9d3c-0a1b2c3d4e5f',
            title: 'Own',
            cover: A,
            portrait: { id: A, type: 'external', url: 'https://cdn.example/p.jpg' },
            $files: { caption: 'Kept' }
          }
        ],
        meta: { filter_count: 1 }
      });
    });
    const sync = (featuredImageUrl: string, title = 'title') =>
      run({
        adapter: 'directus',
        config: { url: api.origin, resource: 'articles' },
        mapping: { externalId: 'id', title, featuredImageUrl }
      });
    const viaFiles = await sync('$files.cover');
    expect(viaFiles.ok && viaFiles.fetched).toEqual([`${api.origin}/assets/${A}`]);
    // An object with an ID and a `type` that holds its own address is no Directus file: its address stays.
    const portrait = await sync('portrait.url');
    expect(portrait.ok && portrait.fetched).toEqual(['https://cdn.example/p.jpg']);
    // A field the record already has under `$files` is kept.
    const own = await sync('$files.cover', '$files.caption');
    expect(own.ok && own.records[0].title).toBe('Kept');
  });

  it('Directus: signs in with its token, keeps the path it is served under, and asks again from where a capped page ended', async () => {
    // A server that sends at most two records a page, whatever it is asked for, under a path of its own.
    const all = Array.from({ length: 5 }, (_, i) => ({ uuid: `u-${i + 1}`, headline: `Story ${i + 1}`, title: 'not this' }));
    const api = await server((req, res) => {
      if (req.headers.authorization !== `Bearer ${SECRET}`) return send(res, { errors: [{ message: 'Forbidden' }] }, {}, 403);
      const offset = Number(req.url.searchParams.get('offset'));
      send(res, { data: all.slice(offset, offset + 2), meta: { filter_count: all.length } });
    });
    const reply = await run({
      adapter: 'directus',
      config: { url: `${api.origin}/team/cms/`, resource: 'news_stories', sortField: 'uuid', credentials: { token: { $secret: 'd' } } },
      mapping: { externalId: 'uuid', title: 'headline' },
      secrets: { d: SECRET }
    });
    expect(reply.ok && reply.records.map((r) => [r.externalId, r.title])).toEqual(all.map((x) => [x.uuid, x.headline]));
    expect(api.seen.map((r) => [r.url.pathname, r.url.searchParams.get('offset'), r.url.searchParams.get('limit')])).toEqual([
      ['/team/cms/items/news_stories', '0', '100'],
      ['/team/cms/items/news_stories', '1', '100'],
      ['/team/cms/items/news_stories', '2', '100'],
      ['/team/cms/items/news_stories', '3', '100'],
      ['/team/cms/items/news_stories', '4', '100']
    ]);
    expect(
      api.seen.every(
        (r) =>
          r.url.searchParams.get('sort') === 'uuid' &&
          r.url.searchParams.get('fields') === '*' &&
          r.url.searchParams.get('meta') === 'filter_count'
      )
    ).toBe(true);
    expect(api.seen.every((r) => r.headers.authorization === `Bearer ${SECRET}`)).toBe(true);
    // Without the token it is refused, said as Directus means it: the collection may not exist, or may not be read.
    const refused = await run({ adapter: 'directus', config: { url: `${api.origin}/team/cms`, resource: 'news_stories' } });
    expect(refused).toMatchObject({ ok: false, code: 'auth' });
    expect(!refused.ok && refused.detail).toMatch(/^Directus refused to read the collection “news_stories”/);
    // A token named that is not saved stops the read before anything is asked.
    const asked = api.seen.length;
    expect(
      await run({ adapter: 'directus', config: { url: api.origin, resource: 'news_stories', credentials: { token: { $secret: 'gone' } } } })
    ).toMatchObject({ ok: false, code: 'auth' });
    expect(api.seen).toHaveLength(asked);
  });

  it('Directus: fails the whole read when a later page fails, sends no list, or repeats a record, so none looks removed', async () => {
    const page = (offset: number) => (offset < 4 ? [{ id: offset + 1 }, { id: offset + 2 }] : []);
    const later = await server((req, res) => {
      const offset = Number(req.url.searchParams.get('offset'));
      if (offset >= 1) return send(res, { errors: [{ message: 'Service Unavailable' }] }, {}, 503);
      send(res, { data: page(offset), meta: { filter_count: 4 } });
    });
    expect(await run({ adapter: 'directus', config: { url: later.origin, resource: 'posts' } })).toMatchObject({
      ok: false,
      code: 'network'
    });
    const noList = await server((req, res) => {
      const offset = Number(req.url.searchParams.get('offset'));
      send(res, offset === 0 ? { data: page(0), meta: { filter_count: 4 } } : { data: null, meta: { filter_count: 4 } });
    });
    expect(await run({ adapter: 'directus', config: { url: noList.origin, resource: 'posts' } })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    // A reply that is a bare list after a first page is no reply Directus sends: it never ends the read as empty.
    const bare = await server((req, res) =>
      send(res, req.url.searchParams.get('offset') === '0' ? { data: page(0), meta: { filter_count: 4 } } : [])
    );
    expect(await run({ adapter: 'directus', config: { url: bare.origin, resource: 'posts' } })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    // A server that ignores where it is asked from would send its first page for ever.
    const stuck = await server((_req, res) => send(res, { data: page(0), meta: { filter_count: 4 } }));
    expect(await run({ adapter: 'directus', config: { url: stuck.origin, resource: 'posts' } })).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'Directus’s records changed while they were read. Sync again'
    });
    expect(stuck.seen).toHaveLength(2);
    // Records that share the field they are read in order of cannot be told apart.
    const shared = await server((_req, res) => send(res, { data: [{ id: 1 }, { id: 1 }], meta: { filter_count: 2 } }));
    expect(await run({ adapter: 'directus', config: { url: shared.origin, resource: 'posts' } })).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'Directus sent a record twice, so its pages cannot be told apart: check that id is the collection’s primary key'
    });
    // A record without the field it is read in order of cannot be told from the next.
    const unkeyed = await server((_req, res) => send(res, { data: [{ title: 'No id' }], meta: { filter_count: 1 } }));
    expect(await run({ adapter: 'directus', config: { url: unkeyed.origin, resource: 'posts' } })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    // Nothing at the address: the address with its path is named, never the collection's records' paging.
    const missing = await server((_req, res) => send(res, { errors: [{ message: 'Route doesn’t exist' }] }, {}, 404));
    const nowhere = await run({ adapter: 'directus', config: { url: `${missing.origin}/cms`, resource: 'posts' } });
    expect(nowhere).toMatchObject({ ok: false, code: 'failed' });
    expect(!nowhere.ok && nowhere.detail).toBe(
      'nothing was found at /items/posts under the Directus address: check it, with any path Directus is served under'
    );
  });

  it('Directus: asks a server whose most per page is lower again with no limit, and reads each of its pages from there', async () => {
    // QUERY_LIMIT_MAX=2: a limit above it is refused, none is read as the server's own two.
    const all = Array.from({ length: 3 }, (_, i) => ({ id: i + 1, title: `Post ${i + 1}` }));
    const api = await server((req, res) => {
      const limit = req.url.searchParams.get('limit');
      if (limit !== null && Number(limit) > 2)
        return send(res, { errors: [{ message: 'limit exceeds max', extensions: { code: 'INVALID_QUERY' } }] }, {}, 400);
      const offset = Number(req.url.searchParams.get('offset'));
      send(res, { data: all.slice(offset, offset + 2), meta: { filter_count: String(all.length) } });
    });
    const reply = await run({ adapter: 'directus', config: { url: api.origin, resource: 'posts' } });
    expect(reply.ok && reply.records.map((r) => r.title)).toEqual(['Post 1', 'Post 2', 'Post 3']);
    expect(api.seen.map((r) => [r.url.searchParams.get('offset'), r.url.searchParams.get('limit')])).toEqual([
      ['0', '100'],
      ['0', null],
      ['1', null],
      ['2', null]
    ]);
    // A server that sends one record a page is read a record at a time, never asked again for the one before.
    const single = await server((req, res) => {
      const offset = Number(req.url.searchParams.get('offset'));
      send(res, { data: all.slice(offset, offset + 1), meta: { filter_count: all.length } });
    });
    const one = await run({ adapter: 'directus', config: { url: single.origin, resource: 'posts' } });
    expect(one.ok && one.records.map((r) => r.title)).toEqual(['Post 1', 'Post 2', 'Post 3']);
    expect(single.seen.map((r) => r.url.searchParams.get('offset'))).toEqual(['0', '1', '2', '3']);
    // A request refused for something else is refused again, and said as the field it is read in order of.
    const sorted = await server((_req, res) => send(res, { errors: [{ message: 'no such field' }] }, {}, 400));
    const refused = await run({ adapter: 'directus', config: { url: sorted.origin, resource: 'posts', sortField: 'uuid' } });
    expect(refused).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'Directus would not read the collection in order of uuid: check that it is the collection’s primary key'
    });
    expect(sorted.seen).toHaveLength(2);
  });

  it('Directus: reads whole only what it counts the same on every page, so a record removed meanwhile never hides the next', async () => {
    // Records 1 to 5, two a page; record 1 is removed once the first page is read, so 3 moves back past where it is read.
    let ids = [1, 2, 3, 4, 5];
    const shifting = await server((req, res) => {
      const offset = Number(req.url.searchParams.get('offset'));
      const data = ids.slice(offset, offset + 2).map((id) => ({ id }));
      send(res, { data, meta: { filter_count: ids.length } });
      if (offset === 0) ids = ids.slice(1);
    });
    expect(await run({ adapter: 'directus', config: { url: shifting.origin, resource: 'posts' } })).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'Directus’s records changed while they were read. Sync again'
    });
    // Stopped at the page whose count changed, never read on to an empty one.
    expect(shifting.seen.map((r) => r.url.searchParams.get('offset'))).toEqual(['0', '1']);
    // One removed before where it is read and one added after, so the count never changes: the record the next page
    // starts from is no longer the last one read, and the record that moved back is never taken for removed.
    let replaced = [1, 2, 3, 4, 5];
    const balanced = await server((req, res) => {
      const offset = Number(req.url.searchParams.get('offset'));
      send(res, { data: replaced.slice(offset, offset + 2).map((id) => ({ id })), meta: { filter_count: replaced.length } });
      if (offset === 0) replaced = [2, 3, 4, 5, 6];
    });
    expect(await run({ adapter: 'directus', config: { url: balanced.origin, resource: 'posts' } })).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'Directus’s records changed while they were read. Sync again'
    });
    // And one added before it: the record before where it is read is an earlier one now.
    let added = [2, 3, 4, 5];
    const grown = await server((req, res) => {
      const offset = Number(req.url.searchParams.get('offset'));
      send(res, { data: added.slice(offset, offset + 2).map((id) => ({ id })), meta: { filter_count: 4 } });
      if (offset === 0) added = [1, 2, 3, 4];
    });
    expect(await run({ adapter: 'directus', config: { url: grown.origin, resource: 'posts' } })).toMatchObject({
      ok: false,
      code: 'failed'
    });
    // A first page with none of the records it counts (a page size of none, a page asked past them) is no empty collection.
    const none = await server((_req, res) => send(res, { data: [], meta: { filter_count: 3 } }));
    expect(await run({ adapter: 'directus', config: { url: none.origin, resource: 'posts' } })).toMatchObject({
      ok: false,
      code: 'failed'
    });
    // An empty collection, said so, is read as one.
    const empty = await server((_req, res) => send(res, { data: [], meta: { filter_count: 0 } }));
    expect(await run({ adapter: 'directus', config: { url: empty.origin, resource: 'posts' }, mode: 'sample' })).toMatchObject({
      ok: true,
      records: []
    });
    // A reply with no count cannot be known whole.
    const uncounted = await server((_req, res) => send(res, { data: [{ id: 1 }] }));
    expect(await run({ adapter: 'directus', config: { url: uncounted.origin, resource: 'posts' } })).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: 'Directus did not say how many records the collection has'
    });
  });

  it('Directus: takes one collection and one field by name, never a path or a sort written another way', () => {
    const doc = (config: Record<string, unknown>) => ({
      schemaVersion: 1,
      id: 'cms',
      name: 'CMS',
      adapter: 'directus',
      collectionId: 'news',
      config: { url: 'https://cms.example/directus', resource: 'articles', ...config }
    });
    expect(sourceDocProblem(doc({}))).toBeNull();
    expect(sourceDocProblem(doc({ sortField: 'article_uuid', credentials: { token: { $secret: 'cms' } } }))).toBeNull();
    for (const resource of ['..', '.', 'a/b', 'a b', 'articles?x=1'])
      expect(sourceDocProblem(doc({ resource }))).toMatch(/collection’s name/);
    for (const sortField of ['-id', 'id,title', 'author.name', ''])
      expect(sourceDocProblem(doc({ sortField }))).toMatch(/read in order of/);
    expect(sourceDocProblem(doc({ resource: undefined }))).toMatch(/need resource/);
    expect(sourceDocProblem(doc({ url: undefined }))).toMatch(/need url/);
    // Its own query is what it reads with: one in its address (a page, a filter) would read other records.
    for (const url of ['https://cms.example/directus?page=2', 'https://cms.example/?filter[status][_eq]=published'])
      expect(sourceDocProblem(doc({ url }))).toMatch(/\? part/);
  });

  it('WordPress: reads every page its headers count, with each post’s featured image, author and words as text', async () => {
    const api = await server((req, res) => {
      const page = Number(req.url.searchParams.get('page'));
      send(
        res,
        [
          {
            id: page * 10,
            slug: `post-${page}`,
            status: page === 2 ? 'draft' : 'publish',
            date_gmt: '2026-04-0' + page + 'T09:00:00',
            title: { rendered: `Caf&eacute; &#8217;${page}&#8217;` },
            excerpt: { rendered: '<p>A short <em>excerpt</em>.</p>' },
            content: { rendered: '<h2>Hello</h2><p>The <strong>first</strong> words.</p>' },
            _embedded: {
              author: [{ name: 'Ana' }],
              'wp:featuredmedia': [{ source_url: `https://cdn.example/wp${page}.jpg`, alt_text: 'A café' }]
            }
          }
        ],
        { 'x-wp-totalpages': '2' }
      );
    });
    const reply = await run({ adapter: 'wordpress', config: { url: `${api.origin}/blog` } });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(api.seen.map((r) => r.url.pathname)).toEqual(['/blog/wp-json/wp/v2/posts', '/blog/wp-json/wp/v2/posts']);
    expect(reply.records[0]).toMatchObject({
      externalId: '10',
      slug: 'post-1',
      publishedAt: '2026-04-01',
      draft: false,
      author: 'Ana',
      excerpt: 'A short excerpt .',
      featuredImage: { $image: { url: 'https://cdn.example/wp1.jpg', alt: 'A café' } }
    });
    expect(reply.records[0].title).toBe('Café ’1’');
    expect(reply.records[0].body).toEqual([
      { type: 'h2', spans: [{ text: 'Hello' }] },
      { type: 'p', spans: [{ text: 'The ' }, { text: 'first', strong: true }, { text: ' words.' }] }
    ]);
    expect(reply.records[1]).toMatchObject({
      externalId: '20',
      draft: true,
      author: 'Ana',
      featuredImage: { $image: { url: 'https://cdn.example/wp2.jpg' } }
    });
    expect(api.seen.every((r) => r.url.searchParams.get('_embed') === '1')).toBe(true);
    // Its words read as text once: markup the post shows as words stays words.
    const shown = await server((_req, res) =>
      send(res, [{ id: 1, title: { rendered: 'Using &lt;em&gt; well' } }], { 'x-wp-totalpages': '1' })
    );
    const once = await run({ adapter: 'wordpress', config: { url: shown.origin } });
    expect(once.ok && once.records[0].title).toBe('Using <em> well');
    // A full page with no count of pages beside it may not be the last.
    const uncounted = await server((_req, res) =>
      send(
        res,
        Array.from({ length: 100 }, (_, i) => ({ id: i + 1, title: { rendered: `P${i}` } }))
      )
    );
    expect(await run({ adapter: 'wordpress', config: { url: uncounted.origin } })).toMatchObject({ ok: false, code: 'invalid' });
  });

  it('WordPress: a site with nothing where its posts are asked says that address, and that it may not be WordPress (#4202)', async () => {
    const none = await server((_req, res) => send(res, { code: 'rest_no_route' }, {}, 404));
    const reply = await run({ adapter: 'wordpress', mode: 'sample', config: { url: `${none.origin}/blog?lang=fr` } });
    // The address asked, with the site's own query and without the paging the adapter adds.
    const detail = `nothing was found at ${none.origin}/blog/wp-json/wp/v2/posts?lang=fr, so the site may not be a WordPress site, or may not offer its posts through its REST API`;
    expect(reply).toMatchObject({ ok: false, code: 'failed', detail });
    expect(none.seen[0].url.searchParams.get('page')).toBe('1');
    // Said as a Test says it: one sentence, with no parentheses inside its own.
    const message = syncFailureMessage('Posts source', 'failed', !reply.ok ? reply.detail : undefined).replace(
      'was not synced',
      'could not be tested'
    );
    expect(message).toBe(`“Posts source” could not be tested: the source could not be read (${detail}).`);
    expect(message.match(/[()]/g)).toEqual(['(', ')']);
    // A custom type of post is named; a long address is cut, never the reason.
    const custom = await run({ adapter: 'wordpress', config: { url: `${none.origin}/${'a'.repeat(400)}`, resource: 'event' } });
    expect(custom).toMatchObject({ ok: false, code: 'failed' });
    const cut = !custom.ok ? custom.detail! : '';
    expect(cut).toMatch(
      /^nothing was found at http:\/\/127\.0\.0\.1:\d+\/a+…, so the site may not be a WordPress site, or may not offer the type of post “event” through its REST API$/
    );
    // The address as asked: parentheses written as an address may write them, and a page of the site's own never shown,
    // since the first page was what was asked.
    const odd = await run({ adapter: 'wordpress', config: { url: `${none.origin}/blog(v2)?page=8&lang=fr` } });
    expect(odd).toMatchObject({
      ok: false,
      detail: expect.stringMatching(/^nothing was found at http:\/\/127\.0\.0\.1:\d+\/blog%28v2%29\/wp-json\/wp\/v2\/posts\?lang=fr, so /)
    });
    // Refused for another reason, the first page is not said to be missing.
    const locked = await server((_req, res) => send(res, {}, {}, 401));
    expect(await run({ adapter: 'wordpress', config: { url: locked.origin } })).toMatchObject({
      ok: false,
      code: 'auth',
      detail: 'the server answered 401'
    });
    // A site whose first page was there, and whose next is not, is a read cut short, not a site without WordPress.
    const short = await server((req, res) =>
      req.url.searchParams.get('page') === '1'
        ? send(
            res,
            Array.from({ length: 100 }, (_, i) => ({ id: i + 1, title: { rendered: `P${i}` } })),
            { 'x-wp-totalpages': '2' }
          )
        : send(res, {}, {}, 404)
    );
    expect(await run({ adapter: 'wordpress', config: { url: short.origin } })).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'the server answered 404: it has nothing at that address'
    });
  });

  it('WordPress: a post is dated by its site’s own day, never moved across midnight by GMT (#1428)', async () => {
    const posts = [
      // UTC+2: just after local midnight is the evening before in GMT.
      {
        id: 1,
        title: { rendered: 'East' },
        date: '2026-11-25T00:15:00',
        date_gmt: '2026-11-24T22:15:00',
        modified: '2026-11-26T00:30:00',
        modified_gmt: '2026-11-25T22:30:00'
      },
      // UTC−8: a local evening is the next morning in GMT.
      {
        id: 2,
        title: { rendered: 'West' },
        date: '2026-11-25T21:30:00',
        date_gmt: '2026-11-26T05:30:00',
        modified: '2026-11-25T22:00:00',
        modified_gmt: '2026-11-26T06:00:00'
      },
      // A post whose local times are null is still dated by its GMT ones.
      {
        id: 3,
        title: { rendered: 'Only GMT' },
        date: null,
        date_gmt: '2026-11-20T09:00:00',
        modified: null,
        modified_gmt: '2026-11-21T09:00:00'
      }
    ];
    const api = await server((_req, res) => send(res, posts, { 'x-wp-totalpages': '1' }));
    const reply = await run({ adapter: 'wordpress', config: { url: api.origin } });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.records.map((r) => [r.publishedAt, r.updatedAt])).toEqual([
      ['2026-11-25', '2026-11-26'],
      ['2026-11-25', '2026-11-25'],
      ['2026-11-20', '2026-11-21']
    ]);
    // The sample shows what WordPress sent under its own names, so a mapping can choose the GMT time instead.
    const sample = await run({ adapter: 'wordpress', config: { url: api.origin }, mode: 'sample' });
    expect(sample.ok && sample.raw?.[0]).toMatchObject({
      date: '2026-11-25T00:15:00',
      date_gmt: '2026-11-24T22:15:00',
      modified: '2026-11-26T00:30:00',
      modified_gmt: '2026-11-25T22:30:00'
    });
    expect(sample.ok && sample.raw?.[2]).toMatchObject({
      date: '2026-11-20T09:00:00',
      date_gmt: '2026-11-20T09:00:00',
      modified: '2026-11-21T09:00:00'
    });
    const gmt = await run({
      adapter: 'wordpress',
      config: { url: api.origin },
      mapping: { publishedAt: 'date_gmt', updatedAt: 'modified_gmt' }
    });
    expect(gmt.ok && gmt.records.map((r) => [r.publishedAt, r.updatedAt])).toEqual([
      ['2026-11-24', '2026-11-25'],
      ['2026-11-26', '2026-11-26'],
      ['2026-11-20', '2026-11-21']
    ]);
  });

  it('WordPress: a post’s relative links go where they went on its own page (#1426)', async () => {
    const linksOf = (body: unknown) =>
      (body as Array<{ spans?: Array<{ text: string; link?: { type: string; target: string } }> }>).flatMap((b) =>
        (b.spans ?? []).filter((s) => s.link).map((s) => [s.text, s.link!.type, s.link!.target])
      );
    const content =
      '<p><a href="/visit/access/?from=notice">Access</a>, <a href="../calendar/">the calendar</a>, <a href="#quiet-hours">quiet hours</a> and <a href="https://example.org/map">the map</a>.</p>';
    const api = await server((_req, res) =>
      send(res, [{ id: 7, title: { rendered: 'Visiting' }, link: 'https://old.example/news/visiting/', content: { rendered: content } }], {
        'x-wp-totalpages': '1'
      })
    );
    const reply = await run({ adapter: 'wordpress', config: { url: api.origin } });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    // Its own page has no sections an entry can name, so a section goes to its place on that page.
    expect(linksOf(reply.records[0].body)).toEqual([
      ['Access', 'url', 'https://old.example/visit/access/?from=notice'],
      ['the calendar', 'url', 'https://old.example/news/calendar/'],
      ['quiet hours', 'url', 'https://old.example/news/visiting/#quiet-hours'],
      ['the map', 'url', 'https://example.org/map']
    ]);
    expect(reply.droppedLinks).toBeUndefined();

    // Each post from its own page, never another's: one with a query on its address, one with no web address at all.
    const posts = [
      {
        id: 1,
        title: { rendered: 'Edition' },
        link: 'https://old.example/news/visiting/?edition=2',
        content: {
          rendered:
            '<p><a href="../calendar/">a</a> <a href="?p=12">b</a> <a href="#quiet-hours">c</a> <a href="//media.example/x">d</a> <a href=" /a?x=1&amp;y=2 ">e</a> <a href="javascript:alert(1)">f</a> <a href="data:text/html,hi">g</a> <a href="https://[">h</a> <a href="">i</a> <a href="mailto:hi@example.org">j</a></p>'
        }
      },
      {
        id: 2,
        title: { rendered: 'No page' },
        link: 'file:///etc/passwd',
        content: { rendered: '<p><a href="/visit/">k</a> <a href="https://example.org/ok">l</a></p>' }
      },
      { id: 3, title: { rendered: 'Missing' }, content: { rendered: '<p><a href="../x/">m</a></p>' } },
      // Another site's post, deeper: never read from the first post's page. Its name and password are never passed on.
      {
        id: 4,
        title: { rendered: 'Clean' },
        link: 'https://editor:pw@other.example/deep/clean/',
        content: { rendered: '<p><a href="../ok/">n</a> <a href="tel:+44 20 7946 0000">o</a></p>' }
      },
      // Addresses a link cannot hold as they are, which would stop the whole sync: a quote in a host, mail and a number that are neither.
      {
        id: 5,
        title: { rendered: 'Odd' },
        link: 'https://old.example/odd/',
        content: { rendered: '<p><a href="//a%22b.example/p">p</a> <a href="mailto:nobody">q</a> <a href="tel:abc">r</a></p>' }
      },
      // A page address so long that its sections are not read from it, though its site's other pages are.
      {
        id: 6,
        title: { rendered: 'Long' },
        link: `https://old.example/${'a'.repeat(3000)}/`,
        content: { rendered: '<p><a href="#x">s</a> <a href="/short/">t</a></p>' }
      }
    ];
    const many = await server((_req, res) => send(res, posts, { 'x-wp-totalpages': '1' }));
    const two = await run({ adapter: 'wordpress', config: { url: many.origin } });
    expect(two.ok).toBe(true);
    if (!two.ok) return;
    expect(linksOf(two.records[0].body)).toEqual([
      ['a', 'url', 'https://old.example/news/calendar/'],
      ['b', 'url', 'https://old.example/news/visiting/?p=12'],
      ['c', 'url', 'https://old.example/news/visiting/?edition=2#quiet-hours'],
      ['d', 'url', 'https://media.example/x'],
      ['e', 'url', 'https://old.example/a?x=1&y=2'],
      ['j', 'email', 'hi@example.org']
    ]);
    // A post whose address is not a page on the web reads none of its relative links, and keeps its whole ones.
    expect(linksOf(two.records[1].body)).toEqual([['l', 'url', 'https://example.org/ok']]);
    expect(linksOf(two.records[2].body)).toEqual([]);
    expect(linksOf(two.records[3].body)).toEqual([
      ['n', 'url', 'https://other.example/deep/ok/'],
      ['o', 'tel', '+44 20 7946 0000']
    ]);
    expect(linksOf(two.records[4].body)).toEqual([]);
    expect(linksOf(two.records[5].body)).toEqual([['t', 'url', 'https://old.example/short/']]);
    // Every link it could not keep keeps its words.
    const words = (body: unknown) =>
      (body as Array<{ spans: Array<{ text: string }> }>).map((b) => b.spans.map((x) => x.text).join('')).join('|');
    expect(words(two.records[0].body)).toBe('a b c d e f g h i j');
    expect(words(two.records[4].body)).toBe('p q r');
    expect(words(two.records[5].body)).toBe('s t');
    // Script, data, a broken address and a link to nowhere keep their words, and are said, by the records they are in.
    expect(two.droppedLinks).toEqual({ count: 10, records: 5, first: [0, 1, 2] });
  });

  it('WordPress: never reads links from a post address that holds a secret the source was sent, however it is spelled (#1426)', async () => {
    const encoded = SECRET.replace(/^t/, '%74');
    const api = await server((_req, res) =>
      send(
        res,
        [
          {
            id: 1,
            title: { rendered: 'Shared' },
            link: `https://old.example/post/?share=${encoded}`,
            content: { rendered: '<p><a href="#part">part</a> <a href="https://example.org/">kept</a></p>' }
          }
        ],
        { 'x-wp-totalpages': '1' }
      )
    );
    const reply = await run({ adapter: 'wordpress', config: { url: api.origin }, secrets: { wp: SECRET } });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(JSON.stringify(reply.records)).not.toContain(encoded);
    expect(reply.records[0].body).toEqual([
      { type: 'p', spans: [{ text: 'part ' }, { text: 'kept', link: { type: 'url', target: 'https://example.org/' } }] }
    ]);
    expect(reply.droppedLinks).toEqual({ count: 1, records: 1, first: [0] });
  });

  it('A source with no page to read its text from says the relative links it could not keep (#1426)', async () => {
    const rest = await server((_req, res) =>
      send(res, [
        { id: 'a', title: 'A', body: '<p><a href="/about/">About</a> and <a href="https://example.org/">us</a></p>' },
        { id: 'b', title: 'B', body: '<p>None</p>' }
      ])
    );
    const reply = await run({ adapter: 'rest', config: { url: rest.origin }, mapping: { body: 'body', bodyFormat: 'html' } });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    // Its API's address is not where its text was shown, so it is never read from.
    expect(reply.records[0].body).toEqual([
      { type: 'p', spans: [{ text: 'About and ' }, { text: 'us', link: { type: 'url', target: 'https://example.org/' } }] }
    ]);
    expect(reply.droppedLinks).toEqual({ count: 1, records: 1, first: [0] });
  });
});

describe('a Ghost source (#5361)', () => {
  /** A Ghost post or page as its Content API sends it with its tags and authors included. */
  const ghostPost = (n: number, extra: Record<string, unknown> = {}) => ({
    id: `6a${n}`,
    uuid: `u-${n}`,
    title: `Post ${n}`,
    slug: `post-${n}`,
    url: `https://blog.example/news/post-${n}/`,
    html: `<h2>Part ${n}</h2><p>See <a href="../post-${n + 1}/">the next</a> and <a href="/about/">us</a>.</p>`,
    feature_image: `https://blog.example/content/images/p${n}.jpg`,
    feature_image_alt: `Picture ${n}`,
    custom_excerpt: null,
    excerpt: `Part ${n} in short`,
    published_at: `2026-04-0${n}T09:00:00.000+00:00`,
    updated_at: `2026-04-1${n}T09:00:00.000+00:00`,
    visibility: 'public',
    primary_author: { name: 'Ana Ruiz' },
    authors: [{ name: 'Ben Okafor' }, { name: 'Ana Ruiz' }],
    tags: [
      { name: 'Travel', slug: 'travel', visibility: 'public' },
      { name: '#hidden', slug: 'hash-hidden', visibility: 'internal' },
      { name: 'Food', slug: 'food', visibility: 'public' }
    ],
    primary_tag: { name: 'Travel', visibility: 'public' },
    ...extra
  });
  const meta = (page: number, pages: number, total: number) => ({ pagination: { page, limit: 100, pages, total } });
  const ghostConfig = (url: string, resource?: string) => ({
    url,
    ...(resource ? { resource } : {}),
    credentials: { token: { $secret: resource === 'pages' ? 'cms-key' : 'ghost-key' } }
  });

  it('reads every page meta.pagination counts, with its HTML, featured image, primary author and public tags', async () => {
    const api = await server((req, res) => {
      const page = Number(req.url.searchParams.get('page'));
      send(res, { posts: [ghostPost(page)], meta: meta(page, 2, 2) });
    });
    const reply = await run({
      adapter: 'ghost',
      config: ghostConfig(`${api.origin}/blog`),
      secrets: { 'ghost-key': SECRET }
    });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(api.seen.map((r) => r.url.pathname)).toEqual(['/blog/ghost/api/content/posts/', '/blog/ghost/api/content/posts/']);
    for (const [i, r] of api.seen.entries()) {
      expect(Object.fromEntries(r.url.searchParams)).toEqual({
        include: 'tags,authors',
        formats: 'html',
        filter: 'visibility:public',
        limit: '100',
        page: String(i + 1),
        key: SECRET
      });
      expect(r.headers['accept-version']).toBe('v5.0');
    }
    expect(reply.records).toHaveLength(2);
    expect(reply.records[0]).toMatchObject({
      externalId: '6a1',
      title: 'Post 1',
      slug: 'post-1',
      publishedAt: '2026-04-01',
      author: 'Ana Ruiz',
      excerpt: 'Part 1 in short',
      featuredImage: { $image: { url: 'https://blog.example/content/images/p1.jpg', alt: 'Picture 1' } }
    });
    // Its relative links read from the post's own page on the site.
    expect(reply.records[0].body).toEqual([
      { type: 'h2', spans: [{ text: 'Part 1' }] },
      {
        type: 'p',
        spans: [
          { text: 'See ' },
          { text: 'the next', link: { type: 'url', target: 'https://blog.example/news/post-2/' } },
          { text: ' and ' },
          { text: 'us', link: { type: 'url', target: 'https://blog.example/about/' } },
          { text: '.' }
        ]
      }
    ]);
    expect(reply.records[1]).toMatchObject({ externalId: '6a2', title: 'Post 2' });
    expect(reply).not.toHaveProperty('droppedLinks');
  });

  it('reads a Ghost record as a mapping does: its own excerpt first, the first author without a primary one, never an internal tag', async () => {
    const { ghostView } = await import('../../src/main/sources/adapters');
    const view = ghostView(
      ghostPost(1, {
        custom_excerpt: 'Written by hand',
        primary_author: null,
        authors: [{ name: 'Ben Okafor' }],
        feature_image: null,
        primary_tag: { name: '#hidden', visibility: 'internal' }
      })
    );
    expect(view).toMatchObject({ excerpt: 'Written by hand', author: 'Ben Okafor', authors: ['Ben Okafor'], tags: ['Travel', 'Food'] });
    expect(view).not.toHaveProperty('featuredImage');
    expect(view).not.toHaveProperty('primaryTag');
    expect(ghostView(ghostPost(1))).toMatchObject({ author: 'Ana Ruiz', primaryTag: 'Travel' });
    expect(ghostView({ id: 'x' })).toMatchObject({ id: 'x', title: '', content: '', tags: [], authors: [] });
  });

  it('reads its pages instead of its posts when the settings choose them', async () => {
    const api = await server((req, res) => {
      const page = Number(req.url.searchParams.get('page'));
      send(res, { pages: [ghostPost(page, { title: page === 1 ? 'About' : 'Contact' })], meta: meta(page, 2, 2) });
    });
    const reply = await run({ adapter: 'ghost', config: ghostConfig(api.origin, 'pages'), secrets: { 'cms-key': SECRET } });
    expect(reply.ok && reply.records.map((r) => r.title)).toEqual(['About', 'Contact']);
    expect(api.seen.map((r) => r.url.pathname)).toEqual(['/ghost/api/content/pages/', '/ghost/api/content/pages/']);
    expect(api.seen.every((r) => r.url.searchParams.get('key') === SECRET)).toBe(true);
    // A site with none has one empty page.
    const none = await server((_req, res) => send(res, { posts: [], meta: meta(1, 1, 0) }));
    expect(await run({ adapter: 'ghost', config: ghostConfig(none.origin), secrets: { 'ghost-key': SECRET } })).toMatchObject({
      ok: true,
      records: []
    });
  });

  it('never takes part of a read for all of it: a later page that fails, or pages and counts that disagree', async () => {
    const read = async (answer: (page: number, res: ServerResponse) => void) => {
      const api = await server((req, res) => answer(Number(req.url.searchParams.get('page')), res));
      const reply = await run({ adapter: 'ghost', config: ghostConfig(api.origin), secrets: { 'ghost-key': SECRET } });
      expect(JSON.stringify(reply)).not.toContain(SECRET);
      return reply;
    };
    // The second page would not load.
    expect(
      await read((page, res) => (page === 1 ? send(res, { posts: [ghostPost(1)], meta: meta(1, 2, 2) }) : send(res, {}, {}, 500)))
    ).toMatchObject({ ok: false, code: 'network' });
    expect(
      await read((page, res) => (page === 1 ? send(res, { posts: [ghostPost(1)], meta: meta(1, 2, 2) }) : send(res, {}, {}, 404)))
    ).toMatchObject({ ok: false, code: 'failed' });
    // No count of pages, or the page asked for not the one sent.
    expect(await read((_p, res) => send(res, { posts: [ghostPost(1)] }))).toMatchObject({ ok: false, code: 'invalid' });
    expect(await read((_p, res) => send(res, { posts: [ghostPost(1)], meta: meta(1, 2, 2) }))).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    // The count changed between pages, a page came back empty before the last, or fewer came than it counted.
    expect(
      await read((page, res) => send(res, { posts: [ghostPost(page)], meta: meta(page, page === 1 ? 2 : 3, page === 1 ? 2 : 3) }))
    ).toMatchObject({ ok: false, code: 'failed' });
    expect(await read((page, res) => send(res, { posts: page === 1 ? [ghostPost(1)] : [], meta: meta(page, 2, 2) }))).toMatchObject({
      ok: false,
      code: 'failed'
    });
    expect(await read((_p, res) => send(res, { posts: [ghostPost(1)], meta: meta(1, 1, 2) }))).toMatchObject({
      ok: false,
      code: 'failed'
    });
    // The same record on two pages, or only the count of records changed while its pages did not.
    expect(await read((page, res) => send(res, { posts: [ghostPost(1)], meta: meta(page, 2, 2) }))).toMatchObject({
      ok: false,
      code: 'failed'
    });
    expect(await read((page, res) => send(res, { posts: [ghostPost(page)], meta: meta(page, 2, page === 1 ? 2 : 3) }))).toMatchObject({
      ok: false,
      code: 'failed'
    });
    // A list that isn't where the settings' kind of record is.
    expect(await read((_p, res) => send(res, { pages: [ghostPost(1)], meta: meta(1, 1, 1) }))).toMatchObject({
      ok: false,
      code: 'invalid'
    });
  });

  it('says where nothing was found without its key, and that a refused key is the credentials', async () => {
    const none = await server((_req, res) => send(res, { errors: [{ message: 'Resource not found' }] }, {}, 404));
    const reply = await run({ adapter: 'ghost', config: ghostConfig(`${none.origin}/blog`), secrets: { 'ghost-key': SECRET } });
    expect(reply).toMatchObject({ ok: false, code: 'failed' });
    const detail = reply.ok ? '' : String(reply.detail);
    expect(detail).toContain(`nothing was found at ${none.origin}/blog/ghost/api/content/posts/, so the site may not be a Ghost site`);
    expect(detail).not.toContain(SECRET);
    const locked = await server((_req, res) => send(res, { errors: [{ message: 'Unknown Content API Key' }] }, {}, 401));
    expect(await run({ adapter: 'ghost', config: ghostConfig(locked.origin), secrets: { 'ghost-key': SECRET } })).toMatchObject({
      ok: false,
      code: 'auth'
    });
    // A key not saved on this computer stops the read before anything is asked.
    const unasked = await server((_req, res) => send(res, { posts: [], meta: meta(1, 1, 0) }));
    expect(await run({ adapter: 'ghost', config: ghostConfig(unasked.origin) })).toMatchObject({ ok: false, code: 'auth' });
    expect(unasked.seen).toEqual([]);
  });

  it('checks a Ghost source’s settings: its key named, and its posts or its pages', () => {
    const doc = (config: Record<string, unknown>) =>
      ({ schemaVersion: 1, id: 'g', name: 'Ghost', adapter: 'ghost', collectionId: 'news', config }) as never;
    expect(sourceDocProblem(doc(ghostConfig('https://blog.example')))).toBeNull();
    expect(sourceDocProblem(doc(ghostConfig('https://blog.example', 'pages')))).toBeNull();
    expect(sourceDocProblem(doc(ghostConfig('https://blog.example', 'posts')))).toBeNull();
    expect(sourceDocProblem(doc(ghostConfig('https://blog.example/?fields=id,title')))).toMatch(/has a query/);
    expect(sourceDocProblem(doc(ghostConfig('https://blog.example', 'tags')))).toMatch(/posts or its pages/);
    expect(sourceDocProblem(doc({ url: 'https://blog.example' }))).toMatch(/needs a secret/);
    expect(sourceSecretNames(doc(ghostConfig('https://blog.example')))).toEqual(['ghost-key']);
  });
});

describe('what a source sends, checked as hard as what it is sent', () => {
  it('never takes part of a read for all of it, however a server pages', async () => {
    const one = (id: string) => ({ sys: { id }, fields: { title: id } });
    const api = await server((req, res) => {
      const p = req.url.pathname;
      if (p.includes('/noskip/')) return send(res, { items: [one('a')], total: 1 });
      if (p === '/api/articles') return send(res, { data: [{ id: 1, documentId: 'd1', title: 'One' }] });
      if (p === '/wp-json/wp/v2/posts')
        return send(res, Number(req.url.searchParams.get('page')) === 1 ? [{ id: 1, title: { rendered: 'One' } }] : [], {
          'x-wp-totalpages': '3'
        });
      if (p === '/gql') return send(res, { data: { nodes: [{ id: 'x', title: 'X' }], pageInfo: { hasNextPage: true } } });
      // A Link header whose quoted title holds a comma before its rel.
      const at = Number(req.url.searchParams.get('at') ?? 0);
      send(
        res,
        people(1, at + 1),
        at < 2 ? { link: `<${'http://' + req.headers.host}/?at=${at + 1}>; title="Page ${at + 2}, continued"; rel=next` } : {}
      );
    });
    expect(
      await run(
        {
          adapter: 'contentful',
          config: { spaceId: 'noskip', contentType: 't', credentials: { token: { $secret: 'c' } } },
          secrets: { c: SECRET }
        },
        { contentful: api.origin }
      )
    ).toMatchObject({ ok: false, code: 'invalid' });
    expect(await run({ adapter: 'strapi', config: { url: api.origin, resource: 'articles' } })).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: 'Strapi did not say how many pages there are'
    });
    expect(await run({ adapter: 'wordpress', config: { url: api.origin } })).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'the site stopped before its last page of posts'
    });
    expect(
      await run({ adapter: 'graphql', config: { url: `${api.origin}/gql`, graphql: '{ nodes { id title } pageInfo { hasNextPage } }' } })
    ).toMatchObject({ ok: false, code: 'too-large' });
    const linked = await run({
      adapter: 'rest',
      config: { url: api.origin, pagination: { type: 'nextLink' } },
      mapping: { title: 'fields.fullName' }
    });
    expect(linked.ok && linked.records.map((r) => r.externalId)).toEqual(['1', '2', '3']);
  });

  it('fills a secret into JSON as JSON writes it, and reads what its mapping names before anything else', async () => {
    const api = await server((req, res) =>
      send(
        res,
        req.url.pathname === '/empty'
          ? []
          : req.url.pathname === '/pics'
            ? [{ id: 1, title: 'A', img: 'file:///etc/photo.png', bio: '<p>Hi</p><img src="https://cdn.example/a.png">' }]
            : [{ id: 1, title: JSON.parse(req.body).token }]
      )
    );
    const quoted = 'tok"with\\quote-123';
    const posted = await run({
      adapter: 'rest',
      config: { url: `${api.origin}/echo`, method: 'POST', body: '{"token":"${secret:t}"}' },
      secrets: { t: quoted },
      mode: 'sample'
    });
    expect(posted.ok && posted.records[0].title).toBe(quoted);
    // A mapping to a field it cannot fill is said with no record to read, so an empty source never looks right.
    expect(
      await run({
        adapter: 'rest',
        config: { url: `${api.origin}/empty` },
        mapping: { values: { lead: 'id' } },
        fields: { lead: 'reference' }
      })
    ).toMatchObject({ ok: false, code: 'invalid' });
    expect(api.seen.filter((r) => r.url.pathname === '/empty')).toHaveLength(0);
    // A picture address that is not on the web is said; a rich text field keeps words, not pictures.
    expect(await run({ adapter: 'rest', config: { url: `${api.origin}/pics` }, mapping: { featuredImageUrl: 'img' } })).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: 'record 1’s featured image at img is not a picture’s web address'
    });
    const words = await run({
      adapter: 'rest',
      config: { url: `${api.origin}/pics` },
      mapping: { values: { bio: 'bio' } },
      fields: { bio: 'richtext' },
      mode: 'sample'
    });
    expect(words.ok && words.records[0].values).toEqual({ bio: [{ type: 'p', spans: [{ text: 'Hi' }] }] });
  });

  // A date there that cannot be read is said, by record and the format it takes, never published as the sync's day (#1498).
  it('refuses a source date it cannot read, where a missing one is left to the fallback', async () => {
    const dates: Record<string, unknown> = {
      slashed: '18/11/2026',
      http: 'Wed, 18 Nov 2026 13:30:00 GMT',
      rolled: '2026-02-30',
      listed: ['2026-11-18'],
      trailing: '2026-11-18garbage',
      iso: '2026-11-18T13:30:00Z',
      local: '2026-11-18 13:30:00',
      lower: '2026-11-18t13:30:00z',
      day: '2026-11-18',
      blank: '  ',
      none: null
    };
    const api = await server((req, res) =>
      send(res, [
        { id: 1, title: 'A' },
        { id: 2, title: 'B', timestamp: dates[req.url.pathname.slice(1)] }
      ])
    );
    const at = (name: string, mapping: Partial<SyncRequest['mapping']> = { publishedAt: 'timestamp' }) =>
      run({ adapter: 'rest', config: { url: `${api.origin}/${name}` }, mapping });
    for (const name of ['slashed', 'http', 'rolled', 'listed', 'trailing'])
      expect(await at(name), name).toMatchObject({
        ok: false,
        code: 'invalid',
        detail: 'record 2’s published date at timestamp is not a date written YYYY-MM-DD, such as 2026-11-18'
      });
    expect(await at('slashed', { updatedAt: 'timestamp' })).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: 'record 2’s updated date at timestamp is not a date written YYYY-MM-DD, such as 2026-11-18'
    });
    // The value itself is never repeated: what a source sends may hold what it was sent.
    const shown = await at('slashed');
    expect(!shown.ok && shown.detail).not.toContain('18/11');
    const iso = await at('iso');
    expect(iso.ok && iso.records.map((r) => r.publishedAt)).toEqual([undefined, '2026-11-18']);
    for (const name of ['local', 'lower', 'day']) {
      const read = await at(name);
      expect(read.ok && read.records.map((r) => r.publishedAt), name).toEqual([undefined, '2026-11-18']);
    }
    for (const name of ['blank', 'none']) {
      const empty = await at(name);
      expect(empty.ok && empty.records.map((r) => r.publishedAt), name).toEqual([undefined, undefined]);
    }
    // A date field names the format it takes too.
    expect(
      await run({
        adapter: 'rest',
        config: { url: `${api.origin}/slashed` },
        mapping: { values: { when: 'timestamp' } },
        fields: { when: 'date' }
      })
    ).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: 'record 2’s when at timestamp is not a date written YYYY-MM-DD, such as 2026-11-18'
    });
  });

  // A literal backslash is two on the wire (a quoted pair), so the quote after them closes the title (#1530).
  it.each([
    ['an ordinary quoted title', String.raw`title="Winter and spring, programme"`],
    ['a title ending in a backslash', String.raw`title="Archive folder \\"`],
    ['a title with several backslashes, the last at its end', String.raw`title="Port route folder R:\\winter\\"`],
    ['a title ending in two backslashes', String.raw`title="Share \\\\"`]
  ])('reads every page a Link header leads to, past %s', async (_name, title) => {
    const api = await server((req, res) => {
      const at = Number({ second: 1, third: 2 }[req.url.searchParams.get('page') ?? ''] ?? 0);
      const next = ['second', 'third'][at];
      send(
        res,
        { reply: { entries: people(2, at * 2 + 1) } },
        next ? { link: `</api/timetable>; rel="first"; ${title}, <?page=${next}>; rel="next"; title="More, winter programmes"` } : {}
      );
    });
    const linked = await run({
      adapter: 'rest',
      config: { url: `${api.origin}/api/timetable`, itemsPath: 'reply.entries', pagination: { type: 'nextLink' } },
      mapping: { title: 'fields.fullName' }
    });
    expect(linked.ok && linked.records.map((r) => r.externalId)).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(api.seen.map((r) => r.url.pathname + r.url.search)).toEqual([
      '/api/timetable',
      '/api/timetable?page=second',
      '/api/timetable?page=third'
    ]);
  });

  /** Two pages: the first sends `link` as its Link header (one field each, if several), and `?page=second` ends the list. */
  const readLinked = async (link: string | string[]) => {
    const api = await server((req, res) => {
      if (req.url.searchParams.get('page') === 'second') return send(res, people(1, 2));
      res.setHeader('link', link);
      send(res, people(1));
    });
    const reply = await run({
      adapter: 'rest',
      config: { url: `${api.origin}/list`, pagination: { type: 'nextLink' } },
      mapping: { title: 'fields.fullName' }
    });
    return { reply, asked: api.seen.map((r) => r.url.pathname + r.url.search) };
  };

  it.each([
    ['a parameter whose name begins with rel', '<?page=second>; rel_1=ignored; rel=next'],
    [
      'a quoted value that mentions a next link, under any parameter name',
      '</wrong>; x_meta="see; rel=next"; rel=prev, <?page=second>; rel=next'
    ],
    ['a quoted pair in the relation itself', String.raw`<?page=second>; rel="ne\xt"`],
    ['an escaped quote inside a title', String.raw`</wrong>; rel=prev; title="a \", </wrong>; rel=next", <?page=second>; rel=next`],
    [
      'a title ending in a backslash in an earlier field',
      [String.raw`</wrong>; rel=first; title="Archive \\"`, '<?page=second>; rel=next']
    ],
    ['a relation given twice, the first counting', '</wrong>; rel=prev; rel=next, <?page=second>; rel=next; rel=prev; rel=next/'],
    ['a link with no relation, before the next', '</wrong>, <?page=second>; rel=next'],
    ['a relation that only starts like next', '</wrong>; rel=next-archive, <?page=second>; rel=next'],
    ['an unquoted value outside the token grammar', '</wrong>; rel=alternate; type=text/html, <?page=second>; rel=next'],
    [
      'empty list elements, empty parameters and one with no value',
      ' , </wrong>; crossorigin; rel=preload;, , <?page=second> ; ; REL = "last NEXT" ;'
    ]
  ])('follows a Link header past %s', async (_name, link) => {
    const { reply, asked } = await readLinked(link);
    expect(reply.ok && reply.records.map((r) => r.externalId)).toEqual(['1', '2']);
    expect(asked).toEqual(['/list', '/list?page=second']);
  });

  it.each([
    ['an unterminated quoted value', '</wrong>; rel=prev; title="cut, <?page=second>; rel=next'],
    ['an address that never closes', '<?page=second; rel=next'],
    ['text between two links', '</wrong>; rel=prev "see <?page=second>; rel=next'],
    ['a link with no address', '; rel=next'],
    ['text after a comma', '</wrong>; rel=prev, junk, <?page=second>; rel=next'],
    ['an empty relation', '<?page=second>; rel='],
    ['a blank quoted relation', '<?page=second>; rel=" "'],
    ['a relation with no value', '<?page=second>; rel'],
    ['no relation', '<?page=second>'],
    ['an unquoted anchor that is no token', String.raw`</wrong>; rel=next; anchor=\list, <?page=second>; rel=next`],
    ['two links with no comma between them', '</wrong>; rel=prev <?page=second>; rel=next'],
    ['an unquoted relation that is no token', '<?page=second>; rel=next/']
  ])('fails the read, never taking its first page for all of it, on a Link header with %s', async (_name, link) => {
    const { reply, asked } = await readLinked(link);
    expect(reply).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: 'the server sent a Link header that cannot be read, so its next page cannot be told'
    });
    expect(asked).toEqual(['/list']);
  });

  it.each([
    ['skips a next link anchored to another address', '</wrong>; rel=next; anchor="/news?page=1", <?page=second>; rel=next'],
    ['skips a next link anchored to its path with another query', '</wrong>; rel=next; anchor="/list?page=9", <?page=second>; rel=next'],
    ['skips a next link whose anchor is no address', '</wrong>; rel=next; anchor="http://[", <?page=second>; rel=next'],
    ['follows a next link anchored to its own page', '<?page=second>; rel=next; anchor="/list"']
  ])('%s', async (_name, link) => {
    const { reply, asked } = await readLinked(link);
    expect(reply.ok && reply.records.map((r) => r.externalId)).toEqual(['1', '2']);
    expect(asked).toEqual(['/list', '/list?page=second']);
  });

  it('knows its own page in an anchor however the address is escaped', async () => {
    const api = await server((req, res) => {
      if (req.url.searchParams.get('page') === 'second') return send(res, people(1, 2));
      send(res, people(1), { link: '<?page=second>; rel=next; anchor="/list?tag=~news"' });
    });
    const reply = await run({
      adapter: 'rest',
      config: { url: `${api.origin}/list`, query: { tag: '~news' }, pagination: { type: 'nextLink' } },
      mapping: { title: 'fields.fullName' }
    });
    expect(reply.ok && reply.records.map((r) => r.externalId)).toEqual(['1', '2']);
    expect(api.seen[0].url.search).toBe('?tag=%7Enews');
  });

  it('fails the whole read when a later page’s Link header cannot be read', async () => {
    const cut = await server((req, res) => {
      const second = req.url.searchParams.get('page') === 'second';
      send(res, people(1, second ? 2 : 1), {
        link: second ? '</old>; rel=prev; title="cut, <?page=third>; rel=next' : '<?page=second>; rel=next'
      });
    });
    const reply = await run({
      adapter: 'rest',
      config: { url: `${cut.origin}/list`, pagination: { type: 'nextLink' } },
      mapping: { title: 'fields.fullName' }
    });
    expect(reply).toMatchObject({ ok: false, code: 'invalid' });
    expect(cut.seen).toHaveLength(2);
  });

  it('ends the list at an empty next address in the body', async () => {
    const api = await server((_req, res) => send(res, { items: people(1), next: '' }));
    const reply = await run({
      adapter: 'rest',
      config: { url: api.origin, itemsPath: 'items', pagination: { type: 'nextLink', path: 'next' } },
      mapping: { title: 'fields.fullName' }
    });
    expect(reply.ok && reply.records.map((r) => r.externalId)).toEqual(['1']);
    expect(api.seen).toHaveLength(1);
  });

  it('fails the read when the only next link is anchored to another address', async () => {
    const { reply, asked } = await readLinked('</wrong>; rel=next; anchor="/news?page=1"');
    expect(reply).toMatchObject({ ok: false, code: 'invalid', detail: expect.stringContaining('anchored to another address') });
    expect(asked).toEqual(['/list']);
  });

  it.each([
    ['no Link header', []],
    ['links to other pages only', '<?page=first>; rel="first", <?page=last>; rel=last']
  ])('ends the list at %s', async (_name, link) => {
    const { reply, asked } = await readLinked(link);
    expect(reply.ok && reply.records.map((r) => r.externalId)).toEqual(['1']);
    expect(asked).toEqual(['/list']);
  });

  it('takes a next link that leads back to its own page for a circle, not the end', async () => {
    const { reply, asked } = await readLinked('<>; rel=next');
    expect(reply).toMatchObject({ ok: false, code: 'invalid', detail: 'its pages go round in a circle' });
    expect(asked).toEqual(['/list']);
  });

  it('remembers the count a read began with, follows only the link a Link header calls next, and never sends a post on', async () => {
    const one = (id: string) => ({ sys: { id }, fields: { title: id } });
    const api = await server((req, res, origin) => {
      const p = req.url.pathname;
      const skip = Number(req.url.searchParams.get('skip') ?? 0);
      if (p.includes('/shrinking/')) return send(res, { items: skip ? [] : [one('a')], total: skip ? 1 : 3, skip });
      if (p === '/api/articles') {
        const page = Number(req.url.searchParams.get('pagination[page]'));
        return send(res, page === 1 ? { data: [{ id: 1, title: 'One' }], meta: { pagination: { pageCount: 3 } } } : { data: [] });
      }
      if (p === '/moved') {
        res.writeHead(307, { location: '/other' });
        return res.end();
      }
      if (p === '/next') return send(res, people(1, 9));
      // A previous page whose quoted title mentions rel=next.
      send(res, people(1), { link: `<${origin}/prev>; title="see; rel=next page"; rel=prev, <${origin}/next>; rel="next"` });
    });
    expect(
      await run(
        {
          adapter: 'contentful',
          config: { spaceId: 'shrinking', contentType: 't', credentials: { token: { $secret: 'c' } } },
          secrets: { c: SECRET }
        },
        { contentful: api.origin }
      )
    ).toMatchObject({ ok: false, code: 'failed' });
    expect(await run({ adapter: 'strapi', config: { url: api.origin, resource: 'articles' } })).toMatchObject({
      ok: false,
      code: 'failed'
    });
    const linked = await run({
      adapter: 'rest',
      config: { url: `${api.origin}/start`, pagination: { type: 'nextLink' } },
      mapping: { title: 'fields.fullName' }
    });
    expect(linked.ok && linked.records.map((r) => r.externalId)).toEqual(['1', '9']);
    expect(api.seen.some((r) => r.url.pathname === '/prev')).toBe(false);
    expect(
      await run({
        adapter: 'rest',
        config: { url: `${api.origin}/moved`, method: 'POST', body: '{"q":1}' },
        mapping: { title: 'fields.fullName' }
      })
    ).toMatchObject({ ok: false, code: 'failed', detail: 'the server redirected what was posted to it, which a sync never follows' });
    expect(api.seen.some((r) => r.url.pathname === '/other')).toBe(false);
  });

  it('checks a sample’s pictures by where their hosts lead, as a sync does', async () => {
    const api = await server((_req, res) => send(res, [{ id: 1, title: 'A', img: 'https://looks-public.example/a.png' }]));
    const reply = await runSync(
      { id: 1, adapter: 'rest', config: { url: api.origin }, mapping: { featuredImageUrl: 'img' }, mode: 'sample', secrets: {}, known: {} },
      {
        adapters: ADAPTERS,
        fetchImage: async () => ({ bytes: new Uint8Array(), mime: 'image/png' }),
        checkHost: async () => 'a picture is on this computer or the local network, which a sync never reads'
      }
    );
    expect(reply).toMatchObject({ ok: false, code: 'image' });
  });
});

describe('a source’s settings', () => {
  const doc = (adapter: string, config: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    schemaVersion: 1,
    id: 'team-api',
    name: 'Team API',
    adapter,
    collectionId: 'team',
    config,
    ...extra
  });

  it('name every credential, never hold one, in any header, query value or address', () => {
    expect(
      sourceDocProblem(
        doc('rest', {
          url: 'https://api.example/team',
          headers: { Authorization: 'Bearer ${secret:team-token}', 'X-Client': 'site' },
          query: { api_key: '${secret:key}' }
        })
      )
    ).toBeNull();
    expect(sourceDocProblem(doc('rest', { url: 'https://api.example/team', headers: { Authorization: `Bearer ${SECRET}` } }))).toMatch(
      /must name a secret/
    );
    expect(
      sourceDocProblem(doc('rest', { url: 'https://api.example/team', headers: { Authorization: `Bearer ${SECRET} \${secret:x}` } }))
    ).toMatch(/must name a secret/);
    expect(sourceDocProblem(doc('rest', { url: 'https://api.example/team', query: { access_token: SECRET } }))).toMatch(
      /must name a secret/
    );
    expect(sourceDocProblem(doc('rest', { url: `https://api.example/team?token=${SECRET}` }))).toMatch(/carries a credential/);
    expect(sourceDocProblem(doc('rest', { url: 'https://user:pass@api.example/team' }))).toMatch(/signs in/);
    expect(sourceDocProblem(doc('rest', { url: 'https://api.example/team', headers: { 'X-Thing': '${secret:}' } }))).toMatch(
      /cannot be read/
    );
    expect(sourceDocProblem(doc('rest', { url: 'https://api.example/team', headers: { Authorization: 'Bearer ' } }))).toMatch(
      /must name a secret/
    );
    // In what it sends as JSON too, at any depth.
    expect(sourceDocProblem(doc('rest', { url: 'https://a.example', method: 'POST', body: '{"auth":{"password":"hunter22"}}' }))).toMatch(
      /must name a secret/
    );
    expect(
      sourceDocProblem(doc('rest', { url: 'https://a.example', method: 'POST', body: '{"auth":{"password":"${secret:pw}"}}' }))
    ).toBeNull();
    expect(
      sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: '{ a }', variables: { accessToken: 'abc123def' } }))
    ).toMatch(/must name a secret/);
    expect(sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: 'mutation { a }' }))).toMatch(/only ask a query/);
    // An operation name is a GraphQL name the document defines as a query, never one a comment or string mentions.
    const two = 'query Drafts { drafts { id } } query People { people { id } }';
    expect(sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: two, operationName: 'People' }))).toBeNull();
    expect(
      sourceDocProblem(
        doc('graphql', { url: 'https://a.example', graphql: 'query People($first: Int) { people { id } }', operationName: 'People' })
      )
    ).toBeNull();
    expect(sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: two, operationName: 'Peop' }))).toMatch(
      /no operation named Peop/
    );
    expect(
      sourceDocProblem(
        doc('graphql', { url: 'https://a.example', graphql: '# query Ghost\n{ a(note: "query Ghost") }', operationName: 'Ghost' })
      )
    ).toMatch(/no operation named Ghost/);
    expect(sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: two, operationName: 'two words' }))).toMatch(
      /not a GraphQL name/
    );
    expect(sourceDocProblem(doc('rest', { url: 'https://a.example', operationName: 'People' }))).toMatch(/does not take \(operationName\)/);
    // Fields named query are no operation, and fragments are none to choose between.
    expect(
      sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: 'query Real { query Ghost }', operationName: 'Ghost' }))
    ).toMatch(/no operation named Ghost/);
    expect(
      sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: '{ people { ...P } } fragment P on Person { id }' }))
    ).toBeNull();
    expect(
      sourceDocProblem(
        doc('graphql', {
          url: 'https://a.example',
          graphql: 'query($f: In = { a: [1] }) { people(f: $f) { ...P } }\nfragment P on Person { id }'
        })
      )
    ).toBeNull();
    // Several operations need the one run named: the server would refuse to choose.
    expect(sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: two }))).toMatch(/several operations/);
    expect(sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: '{ a } query B { b }', operationName: 'B' }))).toMatch(
      /nameless operation beside others/
    );
    // A description is no operation of its own; names are matched as written.
    expect(
      sourceDocProblem(
        doc('graphql', { url: 'https://a.example', graphql: '{ people { ...P } } "The fields" fragment P on Person { id }' })
      )
    ).toBeNull();
    expect(
      sourceDocProblem(
        doc('graphql', {
          url: 'https://a.example',
          graphql: 'query Drafts { drafts { id } } """People""" query People { people { id } }',
          operationName: 'People'
        })
      )
    ).toBeNull();
    expect(sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: two, operationName: 'people' }))).toMatch(
      /no operation named people/
    );
    // The operation run declares the cursor, whatever another declares.
    const paged = { type: 'cursor', param: 'after', cursorPath: 'data.posts.pageInfo.endCursor' };
    const mixed = 'query A($after: String) { posts(after: $after) { nodes { id } } }\nquery B { posts { nodes { id } } }';
    expect(
      sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: mixed, operationName: 'A', pagination: paged }))
    ).toBeNull();
    expect(sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: mixed, operationName: 'B', pagination: paged }))).toMatch(
      /never declares the cursor variable \$after/
    );
    // Credentials by the words a name is made of, in lists and as numbers too; an ordinary word that holds one is none.
    expect(
      sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: '{ a }', variables: { keyword: 'garden', monkey: 'x' } }))
    ).toBeNull();
    expect(sourceDocProblem(doc('graphql', { url: 'https://a.example', graphql: '{ a }', variables: { password: ['hunter22'] } }))).toMatch(
      /must name a secret/
    );
    expect(sourceDocProblem(doc('rest', { url: 'https://a.example', method: 'POST', body: '{"token":123456}' }))).toMatch(
      /must name a secret/
    );
    expect(sourceDocProblem(doc('rest', { url: 'https://a.example', headers: { 'X-Api-Key': 'abc123' } }))).toMatch(/must name a secret/);
    // Only an Authorization header takes a scheme word, so only it is told to write one: an API key header takes the bare key.
    for (const name of ['Authorization', 'authorization', 'Proxy-Authorization', 'Proxy-AuthoriZation']) {
      expect(sourceDocProblem(doc('rest', { url: 'https://a.example', headers: { [name]: 'abc123' } }))).toContain(
        '"Bearer ${secret:NAME}" or "${secret:NAME}"'
      );
    }
    const bare = (problem: string | null) => {
      expect(problem).toContain('must name a secret: "${secret:NAME}"');
      expect(problem).not.toContain('Bearer');
    };
    for (const name of ['X-API-Key', 'X-Auth-Token', 'API-Key', 'X-Authorization', 'X-aPi-kEy'])
      bare(sourceDocProblem(doc('rest', { url: 'https://a.example', headers: { [name]: 'abc123' } })));
    // A query value takes no scheme word, whatever its name.
    bare(sourceDocProblem(doc('rest', { url: 'https://a.example', query: { Authorization: 'abc123' } })));
    // Everything under a name that carries one does, however deep.
    expect(
      sourceDocProblem(doc('rest', { url: 'https://a.example', method: 'POST', body: '{"credentials":{"value":"unsaved-example-token"}}' }))
    ).toMatch(/must name a secret/);
    // And a secret named deep in what it sends is one it sends.
    const deep = { a: { b: { c: { d: { e: { f: { g: { h: { i: '${secret:deep}' } } } } } } } } };
    expect(sourceSecretNames(doc('graphql', { url: 'https://a.example', graphql: '{ a }', variables: deep }) as never)).toEqual(['deep']);
    expect(sourceDocProblem(doc('contentful', { spaceId: 's', contentType: 't' }))).toMatch(/needs a secret/);
    expect(sourceDocProblem(doc('wordpress', { url: 'https://blog.example', spaceId: 'x' }))).toMatch(/does not take/);
    expect(
      sourceSecretNames(
        doc('rest', { url: 'https://a.example', headers: { Authorization: 'Bearer ${secret:b}' }, query: { key: '${secret:a}' } }) as never
      )
    ).toEqual(['a', 'b']);
  });

  it('only read: a GraphQL mutation or subscription, a converter beside a mapping, a mapping to no detail are refused', () => {
    expect(graphqlReadProblem('query { people { id } }')).toBeNull();
    expect(graphqlReadProblem('# mutation in a comment\n{ people(note: "mutation") { id } }')).toBeNull();
    expect(graphqlReadProblem('mutation { deletePeople }')).toMatch(/only ask a query/);
    expect(graphqlReadProblem('query Q { a } subscription S { b }')).toMatch(/only ask a query/);
    // A comment ends at a carriage return as at a line feed, and a comment's quotes hide nothing.
    expect(graphqlReadProblem('# comment\rmutation { deletePeople }')).toMatch(/only ask a query/);
    expect(graphqlReadProblem('# """\nmutation { wipe }\n# """\n{ a }')).toMatch(/only ask a query/);
    expect(graphqlReadProblem('{ a(note: """mutation""") }')).toBeNull();
    expect(graphqlReadProblem('{ a(note: "never ends) }')).toMatch(/never ends/);
    expect(
      sourceDocProblem(doc('rest', { url: 'https://a.example' }, { mapping: { title: 'name' }, converter: { file: 'converter.mjs' } }))
    ).toMatch(/both a converter and a mapping/);
    expect(sourceDocProblem(doc('rest', { url: 'https://a.example' }, { mapping: { headline: 'name' } }))).toMatch(
      /names one no entry has/
    );
    expect(sourceDocProblem(doc('rest', { url: 'https://a.example' }, { converter: { file: '../../evil.mjs' } }))).toMatch(
      /converter is not converter.mjs/
    );
  });

  it('read paths only through a record’s own details', () => {
    expect(pathSteps('fields.avatar.url')).toEqual(['fields', 'avatar', 'url']);
    expect(pathSteps('items[0].tags[2]')).toEqual(['items', 0, 'tags', 2]);
    expect(pathSteps('a..b')).toBeNull();
    expect(readPath({ a: [{ b: 'x' }] }, 'a[0].b')).toBe('x');
    expect(readPath({}, '__proto__.polluted')).toBeUndefined();
    expect(readPath(Object.create({ inherited: 'sentinel' }), 'inherited')).toBeUndefined();
    expect(readPath({ a: 'text' }, 'a.length')).toBeUndefined();
  });
});
