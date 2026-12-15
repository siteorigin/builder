/**
 * Conditional syncs (#4558): a source read with one GET request keeps the `ETag` and `Last-Modified` its reply came
 * with, sends them back as `If-None-Match` and `If-Modified-Since` while the project holds what that sync made of it,
 * and takes a `304 Not Modified` as a sync that changed nothing, with nothing read or written. A source read page by
 * page, a redirect, a converter or a sample never asks conditionally, and a `304` nobody asked for is a failure.
 */
import { EventEmitter } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  utilityProcess: { fork: () => new EventEmitter() }
}));

const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { createSyncRunner } = await import('../../src/main/sources/client');
const { runSync } = await import('../../src/main/sources/run');
const { ADAPTERS } = await import('../../src/main/sources/adapters');
const { createSecretStore } = await import('../../src/main/sources/secrets');
const { syncSource } = await import('../../src/main/sources/sync');
const { validators } = await import('../../src/main/sources/transport');
import type { SourceSyncCache } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { SyncHandle, SyncResult, SyncRunner } from '../../src/main/sources/client';
import type { NormalizedRecord, SyncRequest } from '../../src/main/sources/protocol';

const SECRET = 'tok-7e6d5c4b3a2f1e0d';
const ETAG = '"v1-5f2b"';
const MODIFIED = 'Tue, 01 Dec 2026 10:00:00 GMT';

const dirs: string[] = [];
const servers: Server[] = [];
const open: Array<{ close: () => Promise<unknown> }> = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const temp = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), name));
  dirs.push(d);
  return d;
};

interface Seen {
  url: URL;
  headers: IncomingMessage['headers'];
}

/** A server of the test's own on this computer, answering with `answer`; every request it was sent is in `seen`. */
async function server(answer: (req: Seen, res: ServerResponse, origin: string) => void) {
  const seen: Seen[] = [];
  let origin = '';
  const s = createServer((req, res) => {
    const r = { url: new URL(req.url ?? '/', origin), headers: req.headers };
    seen.push(r);
    req.resume();
    req.on('end', () => answer(r, res, origin));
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

/** A server that answers `304` to a request whose `If-None-Match` is its ETag, and its people otherwise. */
const conditionalServer = () =>
  server((req, res) => {
    if (req.headers['if-none-match'] === ETAG) {
      res.writeHead(304, { etag: ETAG });
      return res.end();
    }
    send(res, { items: [{ id: 1, name: 'Ana' }] }, { etag: ETAG, 'last-modified': MODIFIED });
  });

const run = (req: Partial<SyncRequest> & Pick<SyncRequest, 'adapter' | 'config'>, sanity?: string) =>
  runSync(
    { id: 1, secrets: {}, known: {}, ...req },
    {
      adapters: ADAPTERS,
      env: { endpoints: sanity ? { sanity } : {} },
      fetchImage: async () => ({ bytes: new Uint8Array([1]), mime: 'image/png' })
    }
  );

const mapping = { title: 'name' };

describe('a conditional read, as the worker runs it', () => {
  it('keeps a one-request read’s validators, sends them back, and answers a 304 with no records', async () => {
    const api = await conditionalServer();
    const config = { url: `${api.origin}/people`, itemsPath: 'items' };
    const first = await run({ adapter: 'rest', config, mapping });
    expect(first).toMatchObject({ ok: true, validators: { etag: ETAG, lastModified: MODIFIED } });
    expect(api.seen[0].headers['if-none-match']).toBeUndefined();

    const again = await run({ adapter: 'rest', config, mapping, conditional: { etag: ETAG, lastModified: MODIFIED } });
    expect(again).toEqual({ id: 1, ok: true, records: [], images: [], notModified: true });
    expect(api.seen[1].headers['if-none-match']).toBe(ETAG);
    expect(api.seen[1].headers['if-modified-since']).toBe(MODIFIED);

    // A server that changed answers whole, with its new validators.
    const changed = await run({ adapter: 'rest', config, mapping, conditional: { etag: '"v0"' } });
    expect(changed).toMatchObject({ ok: true, validators: { etag: ETAG } });
    expect(changed.ok && changed.records.map((r) => r.title)).toEqual(['Ana']);
  });

  it('cuts a record’s text to what an entry holds before it is read out, and says so (#5577)', async () => {
    const para = (n: number) => `<p>${'x'.repeat(n)}</p>`;
    const api = await server((_req, res) =>
      send(res, {
        items: [
          { id: 1, name: 'Ana', text: para(100_000) + para(100_000) },
          { id: 2, name: 'Ben', text: para(10) }
        ]
      })
    );
    const config = { url: `${api.origin}/people`, itemsPath: 'items' };
    const r = await run({ adapter: 'rest', config, mapping: { ...mapping, body: 'text', bodyFormat: 'html' } });
    expect(r).toMatchObject({ ok: true, cutText: { records: 1, first: [0] } });
    expect(r.ok && r.records.map((x) => x.body?.length)).toEqual([1, 1]);
  });

  it('writes a record’s struck-through words out, and names the records that had any (#6241)', async () => {
    const api = await server((_req, res) =>
      send(res, {
        items: [
          { id: 1, name: 'Ana', text: '<p>A <del>£50</del> <ins>£30</ins> fee.</p>' },
          { id: 2, name: 'Ben', text: '<p>Plain.</p>' }
        ]
      })
    );
    const config = { url: `${api.origin}/people`, itemsPath: 'items' };
    const r = await run({ adapter: 'rest', config, mapping: { ...mapping, body: 'text', bodyFormat: 'html' } });
    expect(r).toMatchObject({ ok: true, struckText: { records: 1, first: [0] } });
    expect(r.ok && r.records[0].body).toEqual([{ type: 'p', spans: [{ text: 'A £30 (was £50) fee.' }] }]);
  });

  it('asks a Sanity query conditionally', async () => {
    const api = await server((req, res) =>
      req.headers['if-none-match'] === ETAG
        ? (res.writeHead(304), res.end())
        : send(res, { result: [{ _id: 'a', title: 'Ana' }] }, { etag: ETAG })
    );
    const config = { projectId: 'p1', dataset: 'production', groq: '*[_type == "person"]' };
    const first = await run({ adapter: 'sanity', config, mapping: { title: 'title' } }, api.origin);
    expect(first).toMatchObject({ ok: true, validators: { etag: ETAG } });
    const again = await run({ adapter: 'sanity', config, mapping: { title: 'title' }, conditional: { etag: ETAG } }, api.origin);
    expect(again).toMatchObject({ ok: true, notModified: true, records: [] });
  });

  it('never asks a source read page by page, a sample or a POST conditionally, nor keeps their validators', async () => {
    const api = await server((req, res) => {
      const page = Number(req.url.searchParams.get('page') ?? '1');
      send(res, { items: page === 1 ? [{ id: 1, name: 'Ana' }] : [] }, { etag: ETAG });
    });
    const paged = await run({
      adapter: 'rest',
      config: { url: `${api.origin}/people`, itemsPath: 'items', pagination: { type: 'page', param: 'page', size: 1 } },
      mapping,
      conditional: { etag: ETAG }
    });
    expect(paged).toMatchObject({ ok: true });
    expect(paged.ok && paged.validators).toBeUndefined();
    const config = { url: `${api.origin}/people`, itemsPath: 'items' };
    const sample = await run({ adapter: 'rest', config, mapping, mode: 'sample', conditional: { etag: ETAG } });
    expect(sample.ok && sample.validators).toBeUndefined();
    const posted = await run({ adapter: 'rest', config: { ...config, method: 'POST', body: '{}' }, mapping, conditional: { etag: ETAG } });
    expect(posted.ok && posted.validators).toBeUndefined();
    expect(api.seen.every((r) => r.headers['if-none-match'] === undefined)).toBe(true);
  });

  it('sends validators only to the address it asked first, never to a redirect’s, and keeps none after a redirect', async () => {
    const api = await server((req, res, origin) => {
      if (req.url.pathname === '/old') {
        res.writeHead(302, { location: `${origin}/people` });
        return res.end();
      }
      if (req.headers['if-none-match'] === ETAG) return (res.writeHead(304), res.end());
      send(res, { items: [{ id: 1, name: 'Ana' }] }, { etag: ETAG });
    });
    const r = await run({
      adapter: 'rest',
      config: { url: `${api.origin}/old`, itemsPath: 'items' },
      mapping,
      conditional: { etag: ETAG }
    });
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.notModified).toBeFalsy();
    expect(r.ok && r.validators).toBeUndefined();
    expect(api.seen.map((s) => [s.url.pathname, s.headers['if-none-match']])).toEqual([
      ['/old', ETAG],
      ['/people', undefined]
    ]);
  });

  it('asks with Last-Modified alone when that is all a reply came with', async () => {
    const api = await server((req, res) =>
      req.headers['if-modified-since'] === MODIFIED
        ? (res.writeHead(304), res.end())
        : send(res, { items: [{ id: 1, name: 'Ana' }] }, { 'last-modified': MODIFIED })
    );
    const config = { url: `${api.origin}/people`, itemsPath: 'items' };
    const first = await run({ adapter: 'rest', config, mapping });
    expect(first).toMatchObject({ ok: true, validators: { lastModified: MODIFIED } });
    expect(first.ok && first.validators?.etag).toBeUndefined();
    const again = await run({ adapter: 'rest', config, mapping, conditional: { lastModified: MODIFIED } });
    expect(again).toMatchObject({ ok: true, notModified: true });
    expect(api.seen[1].headers['if-none-match']).toBeUndefined();
  });

  it('never adds its own condition to settings that send one, nor keeps validators for them', async () => {
    const api = await conditionalServer();
    const config = { url: `${api.origin}/people`, itemsPath: 'items', headers: { 'If-None-Match': '"v2"' } };
    const r = await run({ adapter: 'rest', config, mapping, conditional: { etag: ETAG, lastModified: MODIFIED } });
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && (r.notModified || r.validators)).toBeFalsy();
    expect(api.seen[0].headers['if-none-match']).toBe('"v2"');
    expect(api.seen[0].headers['if-modified-since']).toBeUndefined();
  });

  it('fails a 304 nobody asked for', async () => {
    const api = await server((_req, res) => (res.writeHead(304), res.end()));
    const r = await run({ adapter: 'rest', config: { url: `${api.origin}/people`, itemsPath: 'items' }, mapping });
    expect(r).toMatchObject({ ok: false, code: 'failed' });
  });

  it('keeps only validators that read as such', () => {
    expect(validators({ etag: ETAG, lastModified: MODIFIED })).toEqual({ etag: ETAG, lastModified: MODIFIED });
    expect(validators({ etag: 'W/"abc"' })).toEqual({ etag: 'W/"abc"' });
    expect(validators({ etag: 'abc' })).toBeUndefined();
    expect(validators({ etag: `"${'a'.repeat(200)}"` })).toBeUndefined();
    expect(validators({ etag: '"a"\r\nx-evil: 1' })).toBeUndefined();
    expect(validators({ lastModified: 'yesterday' })).toBeUndefined();
    expect(validators({ lastModified: 'Tue, 01 Dec 2026 99:00:00 GMT' })).toBeUndefined();
    expect(validators({ etag: 'nope', lastModified: MODIFIED })).toEqual({ lastModified: MODIFIED });
    expect(validators(null)).toBeUndefined();
  });
});

describe('the sync worker client', () => {
  /** A runner whose worker answers every request with `reply`. */
  const answering = (reply: Record<string, unknown>) =>
    createSyncRunner((): SyncHandle => {
      const e = new EventEmitter();
      return {
        postMessage: (m: SyncRequest) => queueMicrotask(() => e.emit('message', { id: m.id, ...reply })),
        on: (ev: string, l: (x: never) => void) => (e.on(ev, l as (x: unknown) => void), undefined),
        kill: () => true
      } as unknown as SyncHandle;
    });
  const req = { adapter: 'rest', config: {}, secrets: {}, known: {} };

  it('takes not modified only from a sync it sent validators, with nothing in it', async () => {
    const notModified = { ok: true, records: [], images: [], notModified: true };
    await expect(answering(notModified).run('People', { ...req, conditional: { etag: ETAG } })).resolves.toEqual({
      records: [],
      images: [],
      notModified: true
    });
    await expect(answering(notModified).run('People', req)).rejects.toThrow();
    await expect(
      answering({ ...notModified, records: [{ externalId: '1', title: 'Ana' }] }).run('People', { ...req, conditional: { etag: ETAG } })
    ).rejects.toThrow();
  });

  it('passes on only validators that read as such', async () => {
    const r = await answering({ ok: true, records: [], images: [], validators: { etag: ETAG, lastModified: 'soon' } }).run('People', req);
    expect(r.validators).toEqual({ etag: ETAG });
    const bad = await answering({ ok: true, records: [], images: [], validators: { etag: 'x' } as never }).run('People', req);
    expect(bad.validators).toBeUndefined();
  });
});

describe('a conditional sync of a project', () => {
  /** A project with a team collection synced from a REST source, and a runner whose answers the test gives. */
  async function setup() {
    const dir = temp('so-cond-sync-');
    env.userData = temp('so-cond-userdata-');
    const s = await ProjectSession.create(dir, createStarterState('business', 'Sync', false));
    open.push(s);
    const r = await s.apply(
      {
        operations: [
          {
            type: 'collection.create',
            collectionId: 'team',
            name: 'Team',
            kind: 'structured',
            pages: { detail: true, archive: false },
            route: '/team/',
            fields: {}
          },
          {
            type: 'source.upsert',
            sourceId: 'people',
            name: 'People API',
            adapter: 'rest',
            collectionId: 'team',
            config: { url: 'https://api.example/people' }
          }
        ] as EditOperation[]
      },
      { label: 'Add the team source' }
    );
    expect(r.error?.message).toBeUndefined();
    const secrets = createSecretStore(() => join(env.userData, 'source-secrets.json')).in(dir);
    // A secret of the project's that this source never sends, which validators may still not hold.
    await secrets.set(s.state.manifest.projectId, 'other-token', SECRET);
    const asked: Array<Omit<SyncRequest, 'id'>> = [];
    const answers: Array<(req: Omit<SyncRequest, 'id'>) => Promise<SyncResult>> = [];
    const runner: SyncRunner = {
      run: async (_name, req) => {
        asked.push(req);
        return answers.shift()!(req);
      },
      runDraft: async () => {
        throw new Error('no drafts');
      },
      stop: () => undefined
    };
    const deps = {
      session: s,
      runner,
      secrets,
      approvals: { approved: async () => true },
      current: () => true,
      spoolRoot: join(env.userData, 'source-sync'),
      importImage: async () => {
        throw new Error('no pictures');
      }
    };
    return { s, deps, asked, answers };
  }
  const people: NormalizedRecord[] = [
    { externalId: '1', title: 'Ana' },
    { externalId: '2', title: 'Ben' }
  ];

  it('names the records whose text a read cut to fit an entry, never a secret, and syncs them all (#5577)', async () => {
    const { s, deps, answers } = await setup();
    answers.push(async () => ({
      records: [
        { externalId: '1', title: 'Ana', body: [{ type: 'p', spans: [{ text: 'x'.repeat(10) }] }] },
        { externalId: '2', title: 'Ben', body: [] }
      ] as NormalizedRecord[],
      images: [],
      cutText: { records: 1, first: [0] }
    }));
    const r = await syncSource(deps, 'people');
    expect(r).toMatchObject({ ok: true, created: 2, cutText: { records: 1, titles: ['Ana'] } });
    expect(Object.keys(s.state.collections.team.entries)).toHaveLength(2);
  });

  it('names the records whose text had words struck through, never a secret (#6241)', async () => {
    const { deps, answers } = await setup();
    answers.push(async () => ({
      records: [
        { externalId: '1', title: 'Ana', body: [{ type: 'p', spans: [{ text: 'A £30 (was £50) fee.' }] }] },
        { externalId: '2', title: 'Ben', body: [] }
      ] as NormalizedRecord[],
      images: [],
      struckText: { records: 1, first: [0] }
    }));
    const r = await syncSource(deps, 'people');
    expect(r).toMatchObject({ ok: true, created: 2, struckText: { records: 1, titles: ['Ana'] } });
  });

  it('keeps a read’s validators, asks with them next time, and lands a 304 as a sync that changed nothing', async () => {
    const { s, deps, asked, answers } = await setup();
    answers.push(async () => ({ records: people, images: [], validators: { etag: ETAG } }));
    const first = await syncSource(deps, 'people');
    expect(first).toMatchObject({ ok: true, created: 2, cache: { etag: ETAG, records: 2 } });
    expect(asked[0].conditional).toBeUndefined();
    const cache = (first.ok && first.cache) as SourceSyncCache;
    expect(cache.basis).toMatch(/^[0-9a-f]{64}$/);

    const revision = s.revision;
    const entries = structuredClone(s.state.collections.team.entries);
    answers.push(async () => ({ records: [], images: [], notModified: true }));
    const again = await syncSource({ ...deps, cache }, 'people');
    expect(asked[1].conditional).toEqual({ etag: ETAG });
    expect(again).toEqual({
      ok: true,
      revision,
      created: 0,
      updated: 0,
      unchanged: 2,
      unpublished: 0,
      removed: 0,
      kept: 0,
      images: 0,
      notModified: true,
      cache
    });
    // Nothing written: no change, no new revision.
    expect(s.revision).toBe(revision);
    expect(s.state.collections.team.entries).toEqual(entries);

    // A sync that finds nothing changed in what it read keeps validators for the same project.
    answers.push(async () => ({ records: people, images: [], validators: { etag: ETAG } }));
    const same = await syncSource(deps, 'people');
    expect(same).toMatchObject({ ok: true, unchanged: 2, cache: { etag: ETAG, basis: cache.basis } });
  });

  it('reads the source whole to confirm that it sent no records, and lands what it sends then (#6231)', async () => {
    const { s, deps, asked, answers } = await setup();
    answers.push(async () => ({ records: people, images: [], validators: { etag: ETAG } }));
    const first = await syncSource(deps, 'people');
    const cache = (first.ok && first.cache) as SourceSyncCache;
    answers.push(async () => ({ records: [], images: [] }));
    const held = await syncSource({ ...deps, cache }, 'people');
    expect(held).toMatchObject({ ok: false, code: 'no-records', withdrawal: { entries: 2 } });
    expect(asked[1].conditional).toEqual({ etag: ETAG });
    const allow = !held.ok ? held.withdrawal!.token : '';
    // Back by the time it is confirmed: synced as they are, none of them taken offline.
    answers.push(async () => ({ records: people, images: [] }));
    expect(await syncSource({ ...deps, cache, allow }, 'people')).toMatchObject({ ok: true, unchanged: 2, unpublished: 0 });
    answers.push(async () => ({ records: [], images: [] }));
    expect(await syncSource({ ...deps, cache, allow }, 'people')).toMatchObject({ ok: true, unpublished: 2 });
    expect(asked[2].conditional).toBeUndefined();
    expect(asked[3].conditional).toBeUndefined();
    expect(Object.values(s.state.collections.team.entries).every((e) => e.draft)).toBe(true);
  });

  it('keeps no validators after a sync that left a picture out, so the next reads the source whole and tries it again (#5636)', async () => {
    const { s, deps, asked, answers } = await setup();
    answers.push(async () => ({ records: people, images: [], validators: { etag: ETAG } }));
    const first = await syncSource(deps, 'people');
    const cache = (first.ok && first.cache) as SourceSyncCache;
    expect(cache).toMatchObject({ etag: ETAG });
    // Ben now shows a picture that will not load: he lands without it, and no validators are kept for this read.
    const shown = [people[0], { ...people[1], featuredImage: { $image: { url: 'https://cdn.example/ben.png' } } }];
    answers.push(async () => ({
      records: shown,
      images: [],
      missingImages: ['url:https://cdn.example/ben.png'],
      validators: { etag: ETAG }
    }));
    const partial = await syncSource({ ...deps, cache }, 'people');
    expect(asked[1].conditional).toEqual({ etag: ETAG });
    expect(partial).toMatchObject({ ok: true, updated: 1, unchanged: 1, missingPictures: { count: 1, records: 1, titles: ['Ben'] } });
    expect(partial).not.toHaveProperty('cache');
    const ben = Object.values(s.state.collections.team.entries).find((e) => e.title === 'Ben')!;
    expect(ben.featuredImage).toBeUndefined();
    expect(ben.source?.contentHash).toMatch(/^incomplete:/);
  });

  it('reads the source whole once the collection changed since, and lands no 304 over a project changed meanwhile', async () => {
    const { s, deps, asked, answers } = await setup();
    answers.push(async () => ({ records: people, images: [], validators: { etag: ETAG } }));
    const first = await syncSource(deps, 'people');
    const cache = (first.ok && first.cache) as SourceSyncCache;

    const changed = await s.apply({ operations: [{ type: 'collection.update', collectionId: 'team', name: 'Crew' }] }, { label: 'Rename' });
    expect(changed.error?.message).toBeUndefined();
    answers.push(async () => ({ records: people, images: [], validators: { etag: ETAG } }));
    const whole = await syncSource({ ...deps, cache }, 'people');
    expect(asked[1].conditional).toBeUndefined();
    expect(whole).toMatchObject({ ok: true, unchanged: 2 });
    const next = (whole.ok && whole.cache) as SourceSyncCache;
    expect(next.basis).not.toBe(cache.basis);

    // A 304 that comes back after the project changed under it lands nothing.
    answers.push(async () => {
      await s.apply({ operations: [{ type: 'collection.update', collectionId: 'team', name: 'Team' }] }, { label: 'Rename back' });
      return { records: [], images: [], notModified: true };
    });
    const late = await syncSource({ ...deps, cache: next }, 'people');
    expect(asked[2].conditional).toEqual({ etag: ETAG });
    expect(late).toMatchObject({ ok: false, code: 'stale' });
  });

  it('keeps no validators that hold one of the project’s secrets', async () => {
    const { deps, answers } = await setup();
    answers.push(async () => ({ records: people, images: [], validators: { etag: `"${SECRET}"` } }));
    const r = await syncSource(deps, 'people');
    expect(r).toMatchObject({ ok: true, created: 2 });
    expect(r.ok && r.cache).toBeUndefined();
  });
});
