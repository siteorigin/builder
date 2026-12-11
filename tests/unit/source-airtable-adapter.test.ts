/**
 * An Airtable table as a source (#5365), read from a server of the test's own standing in for Airtable's Web API: its
 * records read page after page by the opaque `offset` each reply gives, with the personal access token, keyed by their
 * `rec…` IDs, each field under `fields` by its name; a field Airtable leaves out read as nothing, or as false for a
 * true-or-false field, and a row nobody filled in left out. An attachment field is read as a picture by its first image,
 * known by its attachment ID, so its address signed anew on every read fetches and changes nothing; the address itself
 * never reaches a Test. A token refused, a table not found and a later page that will not load fail the read whole.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { runSync } from '../../src/main/sources/run';
import { ADAPTERS } from '../../src/main/sources/adapters';
import { airtableFieldKey, airtableView } from '../../src/main/sources/airtable';
import { recordHash } from '../../src/main/sources/hash';
import { mapRecord } from '../../src/main/sources/mapping';
import {
  PATH_SIGNED_STAND_IN,
  namesPathSignedHost,
  unsignedText,
  withoutSignedUrls,
  withoutTextSignatures
} from '../../src/main/sources/protocol';
import type { NormalizedRecord, SyncReply, SyncRequest } from '../../src/main/sources/protocol';
import { AdapterError } from '../../src/main/sources/registry';
import { airtableBaseId, airtableLink, airtableSettings, airtableTable } from '@shared/airtable-source';
import { effectiveMapping, sourceDocProblem, sourceEndpoint } from '@shared/sources';
import type { SourceMapping } from '@shared/types';

const SECRET = 'patA1b2C3d4E5f6G7h8.0123456789abcdef';
const BASE = 'appQ4rT9xLm2KdP7v';
const TABLE = 'Team members';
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
  raw: string;
  headers: IncomingMessage['headers'];
  at: number;
}

async function server(answer: (req: Seen, res: ServerResponse) => void) {
  const seen: Seen[] = [];
  let origin = '';
  const s = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const r = {
        method: req.method ?? 'GET',
        url: new URL(req.url ?? '/', origin),
        raw: req.url ?? '',
        headers: req.headers,
        at: Date.now()
      };
      seen.push(r);
      answer(r, res);
    });
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const addr = s.address();
  origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  return { origin, seen };
}

const send = (res: ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const recId = (n: number) => `rec${String(n).padStart(14, '0')}`;
const attId = (n: number) => `att${String(n).padStart(14, 'A')}`;

/** An Airtable attachment, at the address Airtable signs in its path at `read`: a new one on every read. */
const attachment = (n: number, read: number, type = 'image/png', more: Record<string, unknown> = {}) => {
  const at = (size: string) =>
    `https://v5.airtableusercontent.com/v3/u/4${read}/4${read}/17330${read}00000/SiGnAtUrE${read}${size}/${attId(n)}${size}/hHaSh${read}`;
  return {
    id: attId(n),
    width: 800,
    height: 600,
    url: at('full'),
    filename: `photo-${n}.${type === 'application/pdf' ? 'pdf' : 'png'}`,
    size: 1000 + n,
    type,
    thumbnails: { small: { url: at('s'), width: 36, height: 36 }, large: { url: at('l'), width: 512, height: 512 } },
    ...more
  };
};

/**
 * A record as Airtable sends it: a field left empty, and a checkbox not ticked, are not there at all. Record 2 has no
 * photo and no tick; a PDF comes before record 1's picture.
 */
const record = (n: number, read = 1, fields: Record<string, unknown> = {}) => ({
  id: recId(n),
  createdTime: `2026-03-0${n}T09:00:00.000Z`,
  fields: {
    Name: `Person ${n}`,
    Role: n === 2 ? undefined : 'Architect',
    'Price.USD': n * 10,
    ...(n === 2
      ? {}
      : { Featured: true, Photo: [attachment(90 + n, read, 'application/pdf'), attachment(n, read), attachment(80 + n, read)] }),
    ...fields
  }
});

/** Airtable's records endpoint: replies of `per` records, each but the last with an offset of its own for the next. */
function airtableApi(records: () => unknown[], per = 2, fail?: (at: number, req: Seen, res: ServerResponse) => boolean) {
  return server((req, res) => {
    if (req.headers.authorization !== `Bearer ${SECRET}`)
      return send(res, { error: { type: 'AUTHENTICATION_REQUIRED', message: 'Authentication required' } }, 401);
    const offset = req.url.searchParams.get('offset');
    const at = offset ? Number(/^itr[A-Za-z0-9]+\/rec(\d+)$/.exec(offset)?.[1] ?? NaN) : 0;
    if (fail?.(at, req, res)) return;
    const all = records();
    const next = at + per < all.length ? `itrZ9yX8w/rec${String(at + per).padStart(14, '0')}` : undefined;
    send(res, { records: all.slice(at, at + per), ...(next ? { offset: next } : {}) });
  });
}

const MAPPING: SourceMapping = effectiveMapping('airtable', {
  featuredImageUrl: 'fields.Photo',
  values: { role: 'fields.Role', usd: 'fields.Price%2EUSD', featured: 'fields.Featured' }
});

const request = (more: Partial<SyncRequest> = {}): SyncRequest => ({
  id: 1,
  adapter: 'airtable',
  config: { baseId: BASE, table: TABLE, credentials: { token: { $secret: 'airtable-token' } } },
  mapping: MAPPING,
  fields: { role: 'string', usd: 'number', featured: 'boolean' },
  secrets: { 'airtable-token': SECRET },
  known: {},
  ...more
});

const run = (origin: string, more: Partial<SyncRequest> = {}, fetched: string[] = []): Promise<SyncReply> =>
  runSync(request(more), {
    adapters: ADAPTERS,
    env: { endpoints: { airtable: origin } },
    fetchImage: async (url) => (fetched.push(url), { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' })
  });

const recordsOf = (reply: SyncReply): NormalizedRecord[] => {
  if (!reply.ok) throw new Error(`the read failed: ${reply.code} ${reply.detail ?? ''}`);
  return reply.records;
};

describe('an Airtable table', () => {
  it('reads its records page after page by the offset each reply gives, with the token, keyed by record ID', async () => {
    const blank = { id: recId(9), createdTime: '2026-03-01T08:00:00.000Z', fields: {} };
    // Out of order, and a row nobody filled in among them.
    const api = await airtableApi(() => [record(3), record(1), blank, record(2), record(4)]);
    const reply = await run(api.origin);
    const records = recordsOf(reply);
    expect(api.seen).toHaveLength(3);
    for (const r of api.seen) {
      expect(r.method).toBe('GET');
      expect(r.headers.authorization).toBe(`Bearer ${SECRET}`);
      // The table's name is one part of the address, whatever it holds.
      expect(r.raw.startsWith(`/v0/${BASE}/Team%20members?`)).toBe(true);
      expect(r.url.searchParams.get('pageSize')).toBe('100');
    }
    // The offset sent back exactly as Airtable gave it, and none on the first request.
    expect(api.seen[0].url.searchParams.has('offset')).toBe(false);
    expect(api.seen.map((r) => r.url.searchParams.get('offset'))).toEqual([
      null,
      'itrZ9yX8w/rec00000000000002',
      'itrZ9yX8w/rec00000000000004'
    ]);
    // Oldest first, keyed by record ID, the blank row left out.
    expect(records.map((r) => [r.externalId, r.title, r.publishedAt])).toEqual([
      [recId(1), 'Person 1', '2026-03-01'],
      [recId(2), 'Person 2', '2026-03-02'],
      [recId(3), 'Person 3', '2026-03-03'],
      [recId(4), 'Person 4', '2026-03-04']
    ]);
    // A field it leaves out is nothing, and a checkbox it leaves out is not ticked, whatever the field's default.
    expect(records.map((r) => r.values)).toEqual([
      { role: 'Architect', usd: 10, featured: true },
      { usd: 20, featured: false },
      { role: 'Architect', usd: 30, featured: true },
      { role: 'Architect', usd: 40, featured: true }
    ]);
    // Only a field of its own says a checkbox: a path into another field's value that reads nothing is nothing.
    const nested = recordsOf(await run(api.origin, { mapping: { ...MAPPING, values: { featured: 'fields.Photo[0].ticked' } } }));
    expect(nested.map((r) => r.values)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('reads an attachment field as its first picture, known by its attachment ID and named by its file', async () => {
    const api = await airtableApi(() => [record(1), record(2)]);
    const fetched: string[] = [];
    const records = recordsOf(await run(api.origin, {}, fetched));
    const pic = records[0].featuredImage!.$image;
    // The picture after the PDF, at its address as read, fetched once.
    expect(pic.url).toBe(attachment(1, 1).url);
    expect(pic.name).toBe('photo-1');
    expect(pic.id).toMatch(/^file:[0-9a-f]{64}$/);
    expect(fetched).toEqual([attachment(1, 1).url]);
    // No photo, no picture.
    expect(records[1].featuredImage).toBeUndefined();
    // Read by its first item, as before.
    const byIndex = recordsOf(await run(api.origin, { mapping: { ...MAPPING, featuredImageUrl: 'fields.Photo[1]' } }));
    expect(byIndex[0].featuredImage!.$image.id).toBe(pic.id);
    // An ID read from an address Airtable signs anew is no ID.
    const refs = await airtableApi(() => [record(1, 1, { Ref: 'A1' }), record(3, 1, { Ref: attachment(3, 1).url })]);
    expect(await run(refs.origin, { mapping: { ...MAPPING, externalId: 'fields.Ref' } })).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: expect.stringMatching(/^record 2’s ID names Airtable’s attachment host/)
    });
  });

  it('reads a list like an attachment field only from Airtable, and pictures named by signed addresses as distinct', () => {
    // Another kind of source's list is read as it always was: no picture's web address.
    const list = [attachment(1, 1, 'application/pdf'), attachment(2, 1)];
    expect(() => mapRecord({ id: '1', name: 'A', img: list }, { externalId: 'id', title: 'name', featuredImageUrl: 'img' }, {}, 0)).toThrow(
      /featured image/
    );
    // Two pictures whose IDs are addresses Airtable signs are two pictures, never one stand-in.
    const ids = [1, 2].map(
      (n) =>
        mapRecord(
          { id: '1', name: 'A', img: { id: attachment(n, 1).url, url: attachment(n, 1).url, size: 1 } },
          { externalId: 'id', title: 'name', featuredImageUrl: 'img' },
          {},
          0
        ).featuredImage!.$image.id
    );
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('reads an attachment field holding no picture the library takes as no picture, and one it cannot fetch as wrong', async () => {
    const api = await airtableApi(() => [
      record(1, 1, { Photo: [attachment(5, 1, 'application/pdf'), attachment(6, 1, 'image/svg+xml')] })
    ]);
    const records = recordsOf(await run(api.origin));
    expect(records[0].featuredImage).toBeUndefined();
    // So in a picture field too.
    const inField = recordsOf(
      await run(api.origin, { mapping: { ...MAPPING, values: { pic: 'fields.Photo' } }, fields: { pic: 'image' } })
    );
    expect(inField[0].values).toBeUndefined();
    // A picture whose address is none is said, never cleared from the entry.
    const broken = await airtableApi(() => [record(1, 1, { Photo: [attachment(7, 1, 'image/png', { url: 'not an address' })] })]);
    expect(await run(broken.origin)).toMatchObject({ ok: false, code: 'invalid', detail: expect.stringContaining('featured image') });
  });

  it('fetches and writes nothing again for its records read at addresses signed anew, and fetches a picture replaced', async () => {
    const world = { read: 1, replaced: false };
    const api = await airtableApi(() => [
      record(1, world.read),
      record(2, world.read),
      record(3, world.read, world.replaced ? { Photo: [attachment(33, world.read)] } : {})
    ]);
    const first: string[] = [];
    const records = recordsOf(await run(api.origin, {}, first));
    expect(first).toHaveLength(2);
    const known = Object.fromEntries(records.map((r) => [r.externalId, recordHash(r)]));
    // Read again later: every attachment's address is new, and nothing is fetched or changed.
    world.read = 2;
    const again: string[] = [];
    const reread = recordsOf(await run(api.origin, { known }, again));
    expect(again).toEqual([]);
    expect(reread.map((r) => recordHash(r))).toEqual(records.map((r) => recordHash(r)));
    expect(reread[0].featuredImage!.$image.url).not.toBe(records[0].featuredImage!.$image.url);
    // Another picture put in record 3's place: only it is fetched, at its address as read now.
    world.read = 3;
    world.replaced = true;
    const replaced: string[] = [];
    const third = recordsOf(await run(api.origin, { known }, replaced));
    expect(replaced).toEqual([attachment(33, 3).url]);
    expect(recordHash(third[2])).not.toBe(known[recId(3)]);
    expect(third.slice(0, 2).map((r) => recordHash(r))).toEqual(records.slice(0, 2).map((r) => recordHash(r)));
  });

  it('fails the sync whole when a picture’s address has expired by the time it is fetched', async () => {
    const api = await airtableApi(() => [record(1), record(3)]);
    const reply = await runSync(request(), {
      adapters: ADAPTERS,
      env: { endpoints: { airtable: api.origin } },
      fetchImage: async (url) => {
        if (url.includes(attId(3))) throw new AdapterError('image', 'a picture could not be fetched (410)');
        return { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' };
      }
    });
    expect(reply).toMatchObject({ ok: false, code: 'image' });
  });

  it('shows a Test no address Airtable signs, in the records as entries or as Airtable sent them', async () => {
    const api = await airtableApi(() => [record(1, 1, { Notes: `See ${attachment(4, 1).url}.` }), record(2)]);
    const reply = await run(api.origin, { mode: 'sample' });
    expect(reply.ok).toBe(true);
    const shown = JSON.stringify(withoutSignedUrls(reply));
    expect(JSON.stringify(reply)).toContain('SiGnAtUrE');
    expect(shown).not.toMatch(/SiGnAtUrE|airtableusercontent\.com\/v3/);
    expect(shown).toContain(PATH_SIGNED_STAND_IN);
    // Its attachment's ID, file name and kind are its own, and shown.
    expect(shown).toContain(attId(1));
    expect(shown).toContain('photo-1.png');
    // What an entry's text keeps of one: the stand-in, the same on every read.
    const r: NormalizedRecord = { externalId: recId(1), title: 'A', values: { notes: `See ${attachment(4, 1).url}.` } };
    const rotated: NormalizedRecord = { ...r, values: { notes: `See ${attachment(4, 2).url}.` } };
    expect(withoutTextSignatures(r).values).toEqual({ notes: `See ${PATH_SIGNED_STAND_IN}.` });
    expect(recordHash(withoutTextSignatures(rotated))).toBe(recordHash(withoutTextSignatures(r)));
    // A picture's own reference keeps its address, to fetch it.
    const ref = { externalId: recId(1), title: 'A', featuredImage: { $image: { url: attachment(1, 1).url, id: 'file:x' } } };
    expect(withoutTextSignatures(ref).featuredImage!.$image.url).toBe(attachment(1, 1).url);
    // Given whole inside another address, encoded, it goes too.
    const signed = attachment(1, 1).url;
    expect(unsignedText(`https://img.example/fit?url=${encodeURIComponent(signed)}&w=200`)).toBe(
      `https://img.example/fit?url=${encodeURIComponent(PATH_SIGNED_STAND_IN)}&w=200`
    );
    const enc = encodeURIComponent;
    const twice = (u: string) => enc(enc(u));
    const S = PATH_SIGNED_STAND_IN;
    // Wherever it is written, as it is or encoded once or twice, to its own end: what follows it stays as written.
    for (const [text, hidden] of [
      [`https://img.example/fit?url=${signed}&w=200`, `https://img.example/fit?url=${S}&w=200`],
      [
        `see https://img.example/fit?w=1&url=${enc(signed.replace('.com/', '.com:443/'))}!`,
        `see https://img.example/fit?w=1&url=${enc(S)}!`
      ],
      [`See ${signed}!.`, `See ${S}!.`],
      [`https://img.example/fit?u=${twice(signed)}%26w%3D1&h=2`, `https://img.example/fit?u=${twice(S)}%26w%3D1&h=2`],
      [`https://img.example/fit?u=${enc(signed)}%26w%3D1`, `https://img.example/fit?u=${enc(S)}%26w%3D1`],
      [`https://preview.example/#/image?url=${enc(signed)}`, `https://preview.example/#/image?url=${enc(S)}`],
      [`https://preview.example/#url=${enc(signed)}&label=what?x=1`, `https://preview.example/#url=${enc(S)}&label=what?x=1`],
      [`https://img.example/?u=+${enc(signed)}&w=1`, `https://img.example/?u=+${enc(S)}&w=1`],
      [
        `https://a.example/?u=${enc(`https://b.example/?v=${enc(signed)}`)}`,
        `https://a.example/?u=${enc(`https://b.example/?v=`)}${twice(S)}`
      ],
      [`https://example.com/help,${signed}`, `https://example.com/help,${S}`],
      [`~~${signed.slice(6)}~~`, `~~${S}~~`],
      [`file=${enc(signed)}`, `file=${enc(S)}`],
      [signed.replace(/\//g, '\\').replace('https:\\\\', 'https://'), S]
    ]) {
      expect(unsignedText(text), text).toBe(hidden);
      expect(namesPathSignedHost(text), text).toBe(true);
    }
    // Text naming no Airtable host is as it was, a query signature aside.
    const plain = `https://img.example/fit?url=${enc('https://public.example/p.png')}&w=1#top`;
    expect(unsignedText(plain)).toBe(plain);
    expect(namesPathSignedHost(plain)).toBe(false);
    // A picture's own ID keeps its address, so two are never one.
    expect(unsignedText(signed, false)).toBe(signed);
    // An ID naming the host in any spelling is refused; one naming another host is an ID.
    expect(
      [
        `https://cdn.%61irtableusercontent.com/v3/x`,
        `https://cdn.%2561irtableusercontent.com/v3/x`,
        `https://proxy.example/?label=50%&u=https://v5.%61irtableusercontent.com/v3/x`,
        'recAirtable',
        'https://airtable.com/app/tbl/rec'
      ].map(namesPathSignedHost)
    ).toEqual([true, true, true, false, false]);
    // A host that only begins with Airtable's is another's.
    for (const other of [
      'https://airtableusercontent.com.example.org/docs?lang=en',
      'https://airtableusercontent.com@example.org/docs',
      `u=${enc('https://airtableusercontent.com@example.org/docs')}`,
      `u=${twice('https://airtableusercontent.com@example.org/docs')}`
    ])
      expect(unsignedText(other)).toBe(other);
    // Encoded once, though its file's name holds an escape.
    expect(unsignedText(`u=${enc(`${signed}?label=100%`)}`)).toBe(`u=${enc(S)}`);
    // Each thumbnail's address is the stand-in in what Airtable sent.
    const raw = (withoutSignedUrls(reply) as { raw?: Array<{ fields: { Photo: Array<{ thumbnails: Record<string, { url: string }> }> } }> })
      .raw!;
    expect(Object.values(raw[0].fields.Photo[1].thumbnails).map((t) => t.url)).toEqual([PATH_SIGNED_STAND_IN, PATH_SIGNED_STAND_IN]);
  });

  it('says a token refused, a table not found and a page that would not load in its own words', async () => {
    const refused = await airtableApi(() => [record(1)]);
    const wrongToken = await run(refused.origin, { secrets: { 'airtable-token': 'patWrong' } });
    expect(wrongToken).toMatchObject({ ok: false, code: 'auth', detail: expect.stringContaining('personal access token') });
    const missing = await server((_req, res) => send(res, { error: 'NOT_FOUND' }, 404));
    expect(await run(missing.origin)).toMatchObject({
      ok: false,
      code: 'failed',
      detail: expect.stringContaining('no table by that ID or name')
    });
    // A table gone, or the token's access to it, part way through.
    for (const [status, code, words] of [
      [404, 'failed', 'stopped finding the table'],
      [403, 'auth', 'stopped letting the token read'],
      [401, 'auth', 'did not accept the personal access token']
    ] as const) {
      const gone = await airtableApi(
        () => [record(1), record(2), record(3)],
        2,
        (at, _req, res) => at > 0 && (send(res, { error: 'NOT_FOUND' }, status), true)
      );
      expect(await run(gone.origin)).toMatchObject({ ok: false, code, detail: expect.stringContaining(words) });
    }
    const forbidden = await server((_req, res) => send(res, { error: { type: 'INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND' } }, 403));
    expect(await run(forbidden.origin)).toMatchObject({ ok: false, code: 'auth', detail: expect.stringContaining('data.records:read') });
    // An offset that ran out between pages.
    const lapsed = await airtableApi(
      () => [record(1), record(2), record(3)],
      2,
      (at, _req, res) => at > 0 && (send(res, { error: { type: 'LIST_RECORDS_ITERATOR_NOT_AVAILABLE' } }, 422), true)
    );
    expect(await run(lapsed.origin)).toMatchObject({ ok: false, code: 'failed', detail: expect.stringContaining('Sync again') });
    // Busy: try again later.
    const busy = await airtableApi(
      () => [record(1), record(2), record(3)],
      2,
      (at, _req, res) => at > 0 && (send(res, { errors: [{ error: 'RATE_LIMIT_REACHED' }] }, 429), true)
    );
    expect(await run(busy.origin)).toMatchObject({ ok: false, code: 'network' });
    // A request Airtable could not read, said by its type and never its message.
    const unknown = await server((_req, res) => send(res, { error: { type: 'INVALID_REQUEST_UNKNOWN', message: `echo ${SECRET}` } }, 400));
    const said = await run(unknown.origin);
    expect(said).toMatchObject({ ok: false, code: 'invalid', detail: 'Airtable could not read the request (INVALID_REQUEST_UNKNOWN)' });
    // No secret saved by that name.
    expect(await run(refused.origin, { secrets: {} })).toMatchObject({ ok: false, code: 'auth' });
  });

  it('refuses pages that go round in a circle, a record read twice and a record that is no record', async () => {
    const circle = await server((req, res) =>
      send(res, { records: [record(req.url.searchParams.has('offset') ? 2 : 1)], offset: 'itrSame/rec1' })
    );
    expect(await run(circle.origin)).toMatchObject({ ok: false, code: 'invalid', detail: expect.stringContaining('circle') });
    const twice = await server((req, res) =>
      send(res, { records: [record(1)], ...(req.url.searchParams.has('offset') ? {} : { offset: 'itrA/rec1' }) })
    );
    expect(await run(twice.origin)).toMatchObject({ ok: false, code: 'failed', detail: expect.stringContaining('changed while') });
    for (const bad of [
      { id: 'nope', createdTime: '2026-03-01T09:00:00.000Z', fields: {} },
      { id: recId(1), createdTime: '2026-03-01T09:00:00.000Z', fields: [] },
      { id: recId(1), fields: { Name: 'A' } },
      { id: recId(1), createdTime: '2026-02-31T09:00:00.000Z', fields: { Name: 'A' } },
      { id: recId(1), createdTime: '2026-03-01T24:00:00.000Z', fields: { Name: 'A' } }
    ]) {
      const odd = await server((_req, res) => send(res, { records: [bad] }));
      expect(await run(odd.origin), JSON.stringify(bad)).toMatchObject({
        ok: false,
        code: 'invalid',
        detail: expect.stringContaining('a record')
      });
    }
    // An offset given as nothing is not the last page.
    const unsaid = await server((_req, res) => send(res, { records: [record(1)], offset: null }));
    expect(await run(unsaid.origin)).toMatchObject({ ok: false, code: 'invalid', detail: expect.stringContaining('next page') });
    const none = await server((_req, res) => send(res, { rows: [] }));
    expect(await run(none.origin)).toMatchObject({ ok: false, code: 'invalid', detail: expect.stringContaining('no list of records') });
  });

  it('paces its requests, never more than five a second', async () => {
    const api = await airtableApi(() => [1, 2, 3, 4, 5, 6].map((n) => record(n)), 1);
    recordsOf(await run(api.origin));
    expect(api.seen).toHaveLength(6);
    for (let i = 1; i < api.seen.length; i++) expect(api.seen[i].at - api.seen[i - 1].at).toBeGreaterThanOrEqual(240);
  });
});

describe('an Airtable record as a mapping reads it', () => {
  it('puts each field under fields by a name a path can read', () => {
    expect(airtableFieldKey('Release date')).toBe('Release date');
    expect(airtableFieldKey('Price.USD')).toBe('Price%2EUSD');
    expect(airtableFieldKey('2026')).toBe('%32026');
    // A % of its own is written too, so no two names read as one.
    expect(airtableFieldKey('Price%2EUSD')).toBe('Price%252EUSD');
    const view = airtableView({ id: recId(1), createdTime: 'x', fields: { __proto__: 'own', 'a[0]': 1 } as never });
    expect(Object.hasOwn(view.fields as object, '__proto__')).toBe(false);
    expect(view.fields).toEqual({ 'a%5B0%5D': 1 });
    const own = airtableView({ id: recId(1), createdTime: 'x', fields: JSON.parse('{"__proto__": "own"}') });
    expect(Object.getOwnPropertyDescriptor(own.fields, '__proto__')?.value).toBe('own');
  });
});

describe('an Airtable source’s settings', () => {
  it('names its base and table from their IDs, a table’s name, or the link Airtable shows', () => {
    const link = `https://airtable.com/${BASE}/tblA1b2C3d4E5f6G7/viwZzzzzzzzzzzzzz?blocks=hide`;
    expect(airtableBaseId(BASE)).toBe(BASE);
    expect(airtableBaseId(` ${link} `)).toBe(BASE);
    expect(airtableBaseId('app123')).toBeNull();
    expect(airtableTable(link)).toBe('tblA1b2C3d4E5f6G7');
    expect(airtableTable(' Team members ')).toBe('Team members');
    expect(airtableTable('..')).toBeNull();
    expect(airtableTable('a‮b')).toBeNull();
    expect(airtableLink(`https://airtable.com/${BASE}`)).toEqual({ baseId: BASE });
    expect(airtableLink('https://evil.example/appQ4rT9xLm2KdP7v/tblA1b2C3d4E5f6G7')).toBeNull();
    expect(airtableLink(`http://airtable.com/${BASE}/tblA1b2C3d4E5f6G7`)).toBeNull();
    // A table's name that would hide what it names, or no name at all.
    for (const name of ['a\u061cb', 'a\ud800b', 'https://airtable.com/x']) expect(airtableTable(name), name).toBeNull();
  });

  it('takes a base and a table together, a link in either naming both, and two that disagree as neither', () => {
    const table = 'tblA1b2C3d4E5f6G7';
    const link = `https://airtable.com/${BASE}/${table}`;
    const other = `https://airtable.com/appOtherBase00000/${table}`;
    expect(airtableSettings(BASE, 'Team')).toEqual({ baseId: BASE, table: 'Team' });
    expect(airtableSettings(link, undefined)).toEqual({ baseId: BASE, table });
    expect(airtableSettings(link, 'Team')).toEqual({ baseId: BASE, table: 'Team' });
    expect(airtableSettings(undefined, link)).toEqual({ baseId: BASE, table });
    expect(airtableSettings(undefined, 'Team')).toEqual({ table: 'Team' });
    expect(airtableSettings(BASE, other)).toEqual({ problem: 'conflict' });
    expect(airtableSettings(link, other)).toEqual({ problem: 'conflict' });
    expect(airtableSettings('app1', 'Team')).toEqual({ problem: 'base' });
    expect(airtableSettings(BASE, `https://airtable.com/${BASE}`)).toEqual({ problem: 'table' });
    expect(airtableSettings(link, link)).toEqual({ baseId: BASE, table });
    expect(airtableTable('https:example.com/table')).toBeNull();
    expect(airtableTable('http:example.com/table')).toBeNull();
  });

  it('is a source the project keeps, shown as the base and table it reads', () => {
    const doc = {
      schemaVersion: 1,
      id: 'people',
      name: 'Team in Airtable',
      adapter: 'airtable',
      collectionId: 'team',
      config: { baseId: BASE, table: TABLE, credentials: { token: { $secret: 'airtable-token' } } }
    };
    expect(sourceDocProblem(doc)).toBeNull();
    expect(sourceEndpoint(doc as never)).toEqual({ host: 'api.airtable.com', where: `api.airtable.com, base ${BASE}, table ${TABLE}` });
    expect(sourceDocProblem({ ...doc, config: { ...doc.config, baseId: 'nope' } })).toMatch(/base ID/);
    expect(sourceDocProblem({ ...doc, config: { ...doc.config, table: '.' } })).toMatch(/table/);
    expect(sourceDocProblem({ ...doc, config: { baseId: BASE, table: TABLE } })).toMatch(/secret/);
    expect(sourceDocProblem({ ...doc, config: { ...doc.config, url: 'https://x.example' } })).toMatch(/does not take/);
    expect(effectiveMapping('airtable', undefined)).toMatchObject({ externalId: 'id', title: 'fields.Name', publishedAt: 'createdTime' });
  });
});
