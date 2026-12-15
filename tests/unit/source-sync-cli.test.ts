/**
 * `npm run sync` in an exported project (#680): the project's external sources synced into its entry files and
 * library images by the app's own sync, built into one script that needs only Node, signed in with secrets from the
 * environment. Every file lands or none does, a sync cut short is finished by the next, an unchanged source writes
 * nothing, and the exported project's generated pages and build settings are left as they were.
 */
import { createServer, type Server } from 'node:http';
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  utilityProcess: { fork: () => new EventEmitter() }
}));

const { ProjectSession } = await import('../../src/main/project/session');
const { readState } = await import('../../src/main/project/documents');
const { createStarterState } = await import('@catalogue/starters');
const { createSyncRunner } = await import('../../src/main/sources/client');
const { runSync } = await import('../../src/main/sources/run');
const { ADAPTERS } = await import('../../src/main/sources/adapters');
const { PictureError } = await import('../../src/main/sources/registry');
const {
  commitWrites,
  finishPending,
  PENDING_DIR,
  readSyncFile,
  readSyncTheme,
  readSyncThemes,
  secretEnvName,
  secretsFromEnv,
  syncProject,
  SyncCliError
} = await import('../../src/main/sources/standalone');
const { holdDraftAssets } = await import('../../src/main/project/draft-assets');
const {
  copyProjectSource,
  editedGeneratedFile,
  finishExportedSource,
  isGeneratedReadme,
  leaveOutDrafts,
  projectReadme,
  SYNC_COMMAND,
  SYNC_SCRIPT,
  SYNC_THEME,
  writeExportedSources,
  writeSyncScript
} = await import('../../src/main/export');
const { generateProject } = await import('@generator/index');
const { publishedState } = await import('@engine/published-state');
const { buildSyncCli } = await import('../../scripts/sync-cli');
const { getTheme, listThemes, registerPacks } = await import('@catalogue/index');
const { shippedReleases } = await import('@engine/shipped-copy');
const { foundationAs } = await import('./fixtures/packs');
import type { SyncHandle } from '../../src/main/sources/client';
import type { SyncReply, SyncRequest } from '../../src/main/sources/protocol';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';

vi.setConfig({ testTimeout: 60_000 });
const SECRET = 'tok-0a1b2c3d4e5f6a7b';
const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const temp = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), name));
  dirs.push(d);
  return d;
};

/** A custom API on this computer: its team, behind a bearer token, as `people()` says it is now. */
async function api(people: () => unknown[]) {
  const seen: string[] = [];
  const s = createServer((req, res) => {
    seen.push(req.url ?? '');
    const ok = req.headers.authorization === `Bearer ${SECRET}`;
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ok ? { data: people() } : {}));
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${(s.address() as { port: number }).port}`, seen };
}

const person = (id: string, name: string, role: string, photo?: string) => ({
  id,
  name,
  role,
  joined: '2026-03-04',
  ...(photo ? { photo } : {})
});

/** A project with a Team collection synced from the API by a mapping that names its token, written and closed. */
async function project(
  origin: string,
  removal?: 'remove',
  mapping: Record<string, unknown> = {},
  site: Record<string, unknown> = {},
  first: EditOperation[] = []
): Promise<string> {
  const dir = temp('so-sync-cli-');
  const s = await ProjectSession.create(dir, createStarterState('business', 'Crew', false));
  const r = await s.apply(
    {
      operations: [
        ...first,
        {
          type: 'collection.create',
          collectionId: 'team',
          name: 'Team',
          kind: 'structured',
          pages: { detail: true, archive: true },
          route: '/team/',
          fields: { role: { type: 'string', label: 'Role', default: '' } }
        },
        {
          type: 'source.upsert',
          sourceId: 'crew',
          name: 'Crew API',
          adapter: 'rest',
          collectionId: 'team',
          config: { url: `${origin}/v1/people`, itemsPath: 'data', headers: { Authorization: 'Bearer ${secret:crew-token}' } },
          mapping: {
            externalId: 'id',
            title: 'name',
            publishedAt: 'joined',
            featuredImageUrl: 'photo',
            values: { role: 'role' },
            ...mapping
          },
          ...(removal ? { removal } : {})
        },
        ...(Object.keys(site).length ? [{ type: 'site.update', ...site }] : [])
      ] as EditOperation[]
    },
    { label: 'Connect' }
  );
  expect(r.error?.message).toBeUndefined();
  await s.close();
  return dir;
}

/** The sync worker, run in this process, with every picture the same small PNG, but those at `lost`, which answer 404. */
async function inline() {
  const png = await sharp({ create: { width: 6, height: 4, channels: 3, background: { r: 10, g: 120, b: 200 } } })
    .png()
    .toBuffer();
  const fetched: string[] = [];
  const lost: string[] = [];
  const spawn = (): SyncHandle => {
    const e = new EventEmitter();
    return {
      postMessage: (m: SyncRequest) =>
        void runSync(m, {
          adapters: ADAPTERS,
          fetchImage: async (url) => {
            fetched.push(url);
            if (lost.includes(url)) throw new PictureError('image', 'a picture could not be loaded (404)');
            return { bytes: new Uint8Array(png), mime: 'image/png' };
          }
        }).then((reply: SyncReply) => e.emit('message', reply)),
      on: (ev: string, l: (x: never) => void) => (e.on(ev, l as (x: unknown) => void), undefined),
      kill: () => true
    } as unknown as SyncHandle;
  };
  return { runner: createSyncRunner(spawn), fetched, lost };
}

/** Every file under `root` but the editor's own folder, with when it was last written. */
const fileTimes = (root: string, under = '') =>
  readdirSync(join(root, under), { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && !d.parentPath.includes('.siteorigin'))
    .map((d) => `${join(d.parentPath, d.name).slice(root.length)}@${statSync(join(d.parentPath, d.name)).mtimeMs}`)
    .sort();
const env = { CREW_TOKEN: SECRET };
const now = () => new Date('2026-11-26T09:00:00Z');

describe('syncing a project without the app', () => {
  it('keeps the last good entries and fails when the source sends none, until it is told that is meant (#6231)', async () => {
    let people = [person('1', 'Ana Ruiz', 'Architect'), person('2', 'Ben Okafor', 'Engineer'), person('3', 'Cy Ito', 'Planner')];
    const server = await api(() => people);
    const dir = await project(server.origin, 'remove');
    const { runner } = await inline();
    // A first sync that finds nothing has nothing to lose.
    const team = people;
    people = [];
    expect(await syncProject(dir, { env, runner, now })).toMatchObject([{ created: 0, removed: 0 }]);
    people = team;
    expect(await syncProject(dir, { env, runner, now })).toMatchObject([{ created: 3 }]);
    const files = fileTimes(dir);
    people = [];
    const lines: string[] = [];
    const run = (allowEmpty?: ReadonlySet<string>) => syncProject(dir, { env, runner, now, allowEmpty, log: (l) => lines.push(l) });
    await expect(run()).rejects.toThrow(
      '“Crew API” was not synced: it sent no records, which would delete all 3 entries of Team. The collection was left as it is. If its records are gone on purpose, run it again with --allow-empty=crew (npm run sync -- --allow-empty=crew).'
    );
    // Told of another source, not this one.
    await expect(run(new Set(['zoo']))).rejects.toThrow(SyncCliError);
    expect(fileTimes(dir)).toEqual(files);
    expect(lines).toEqual([]);
    expect(await run(new Set(['crew']))).toMatchObject([{ sourceId: 'crew', removed: 3 }]);
    expect(Object.keys((await readState(dir)).collections.team.entries)).toEqual([]);
  });

  it('writes the entries, their collection and their pictures, then nothing more while the source is unchanged', async () => {
    // Two addresses, the same picture: the library takes it once.
    let people = [
      person('1', 'Ana Ruiz', 'Architect', 'https://images.example.test/ana.png'),
      person('2', 'Ben Okafor', 'Engineer', 'https://cdn.example.test/ben.png')
    ];
    const server = await api(() => people);
    const dir = await project(server.origin);
    const generated = fileTimes(dir, 'src');
    const { runner, fetched } = await inline();
    const lines: string[] = [];
    expect(await syncProject(dir, { env, runner, now, log: (l) => lines.push(l) })).toEqual([
      { sourceId: 'crew', created: 2, updated: 0, removed: 0, unpublished: 0, images: 1 }
    ]);
    expect(lines).toEqual(['Crew API: 2 added, 0 updated, 0 made drafts, 0 removed, 0 unchanged, 1 new pictures.']);
    expect(fetched.sort()).toEqual(['https://cdn.example.test/ben.png', 'https://images.example.test/ana.png']);
    // Read back as the app reads the project: attached, each entry saying where it came from, the picture in the library.
    const state = await readState(dir);
    expect(state.collections.team.settings.sourceId).toBe('crew');
    const ana = Object.values(state.collections.team.entries).find((e) => e.title === 'Ana Ruiz')!;
    expect(ana).toMatchObject({
      slug: 'ana-ruiz',
      publishedAt: '2026-03-04',
      draft: false,
      values: { role: 'Architect' },
      source: { sourceId: 'crew', externalId: '1', syncedAt: now().toISOString() }
    });
    const picture = state.assets.assets[ana.featuredImage!];
    expect(picture).toMatchObject({ kind: 'image', mime: 'image/png', width: 6, height: 4, copiesPending: true });
    expect(picture.file).toMatch(/^static\/assets\/ana-[0-9a-f]{8}\.png$/);
    expect(existsSync(join(dir, picture.file))).toBe(true);
    const ben = Object.values(state.collections.team.entries).find((e) => e.title === 'Ben Okafor')!;
    expect(ben.featuredImage).toBe(ana.featuredImage);
    expect(Object.values(state.assets.assets).filter((a) => a.mime === 'image/png' && a.hash === picture.hash)).toHaveLength(1);
    // No secret anywhere in the project, and the generated site written again for the entries it now has (#2125): their
    // pages added, nothing else of it touched.
    for (const f of readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()))
      expect(readFileSync(join(f.parentPath, f.name)).includes(SECRET), f.name).toBe(false);
    const regenerated = fileTimes(dir, 'src');
    expect(regenerated.filter((f) => !generated.includes(f)).map((f) => f.split('@')[0].replace(/\\/g, '/'))).toEqual(
      expect.arrayContaining(['/src/routes/team/ana-ruiz/+page.svelte', '/src/routes/team/ben-okafor/+page.svelte'])
    );
    expect(
      generated.filter((f) => !regenerated.includes(f)).every((f) => regenerated.some((g) => g.split('@')[0] === f.split('@')[0]))
    ).toBe(true);
    expect(existsSync(join(dir, PENDING_DIR))).toBe(false);
    // Unchanged: no file is written again.
    const synced = fileTimes(dir);
    expect(await syncProject(dir, { env, runner, now: () => new Date('2026-11-27T09:00:00Z') })).toEqual([
      { sourceId: 'crew', created: 0, updated: 0, removed: 0, unpublished: 0, images: 0 }
    ]);
    expect(fileTimes(dir)).toEqual(synced);
    // A record gone and one renamed: the gone one is made a draft (the source's removal setting), the renamed one keeps its file name and ID.
    people = [person('2', 'Ben O.', 'Engineer', 'https://cdn.example.test/ben.png')];
    expect(await syncProject(dir, { env, runner, now })).toEqual([
      { sourceId: 'crew', created: 0, updated: 1, removed: 0, unpublished: 1, images: 0 }
    ]);
    const after = await readState(dir);
    expect(
      Object.values(after.collections.team.entries)
        .map((e) => [e.title, e.draft])
        .sort()
    ).toEqual([
      ['Ana Ruiz', true],
      ['Ben O.', false]
    ]);
  });

  it('reads a list field’s rows by its mapping, their pictures into the library, then nothing more while unchanged (#2942)', async () => {
    const people = [
      {
        id: '1',
        name: 'Ana Ruiz',
        joined: '2026-03-04',
        skills: [
          { key: 's1', label: 'Drawing', icon: { url: 'https://cdn.example.test/pen.png' } },
          { key: 's2', label: 'Models' }
        ]
      }
    ];
    const server = await api(() => people);
    const dir = temp('so-sync-cli-list-');
    const s = await ProjectSession.create(dir, createStarterState('business', 'Crew', false));
    const r = await s.apply(
      {
        operations: [
          {
            type: 'collection.create',
            collectionId: 'team',
            name: 'Team',
            kind: 'structured',
            pages: { detail: true, archive: true },
            route: '/team/',
            fields: {
              skills: {
                type: 'list',
                label: 'Skills',
                itemLabel: 'Skill',
                fields: {
                  label: { type: 'string', label: 'Label', default: '' },
                  icon: { type: 'image', label: 'Icon', default: { assetId: null, alt: '' } }
                }
              }
            }
          },
          {
            type: 'source.upsert',
            sourceId: 'crew',
            name: 'Crew API',
            adapter: 'rest',
            collectionId: 'team',
            config: { url: `${server.origin}/v1/people`, itemsPath: 'data', headers: { Authorization: 'Bearer ${secret:crew-token}' } },
            mapping: {
              externalId: 'id',
              title: 'name',
              publishedAt: 'joined',
              values: { skills: { path: 'skills', rowId: 'key', fields: { label: 'label', icon: 'icon' } } }
            }
          }
        ] as EditOperation[]
      },
      { label: 'Connect' }
    );
    expect(r.error?.message).toBeUndefined();
    await s.close();
    const { runner, fetched } = await inline();
    expect(await syncProject(dir, { env, runner, now })).toEqual([
      { sourceId: 'crew', created: 1, updated: 0, removed: 0, unpublished: 0, images: 1 }
    ]);
    expect(fetched).toEqual(['https://cdn.example.test/pen.png']);
    const state = await readState(dir);
    const ana = Object.values(state.collections.team.entries)[0];
    const skills = ana.values.skills as Array<{ id: string; label: string; icon: { assetId: string | null } }>;
    expect(skills.map((k) => k.label)).toEqual(['Drawing', 'Models']);
    expect(skills[0].icon.assetId && state.assets.assets[skills[0].icon.assetId].file).toMatch(/^static\/assets\/pen-[0-9a-f]{8}\.png$/);
    expect(skills[1].icon.assetId).toBeNull();
    expect(existsSync(join(dir, state.assets.assets[skills[0].icon.assetId!].file))).toBe(true);
    const synced = fileTimes(dir);
    expect(await syncProject(dir, { env, runner, now: () => new Date('2026-11-27T09:00:00Z') })).toEqual([
      { sourceId: 'crew', created: 0, updated: 0, removed: 0, unpublished: 0, images: 0 }
    ]);
    expect(fileTimes(dir)).toEqual(synced);
    expect(fetched).toEqual(['https://cdn.example.test/pen.png']);
    // The rows moved in the source: the same rows, by their keys, in the new order.
    people[0].skills.reverse();
    expect(await syncProject(dir, { env, runner, now })).toEqual([
      { sourceId: 'crew', created: 0, updated: 1, removed: 0, unpublished: 0, images: 0 }
    ]);
    const moved = Object.values((await readState(dir)).collections.team.entries)[0].values.skills as Array<{ id: string }>;
    expect(moved.map((k) => k.id)).toEqual([skills[1].id, skills[0].id]);
  });

  it('syncs a record whose picture will not load without it, says so, and tries it again on every sync until it does (#5636)', async () => {
    const server = await api(() => [
      person('1', 'Ana Ruiz', 'Architect', 'https://images.example.test/ana.png'),
      person('2', 'Ben Okafor', 'Engineer', 'https://cdn.example.test/gone.png')
    ]);
    const dir = await project(server.origin);
    const { runner, fetched, lost } = await inline();
    lost.push('https://cdn.example.test/gone.png');
    const said =
      'Crew API: A picture in “Ben Okafor” could not be brought in, so its entry was synced without it. Each sync tries again: if it is still left out, check it loads at the source and is a JPEG, PNG, WebP, GIF or AVIF image.';
    const lines: string[] = [];
    expect(await syncProject(dir, { env, runner, now, log: (l) => lines.push(l) })).toEqual([
      { sourceId: 'crew', created: 2, updated: 0, removed: 0, unpublished: 0, images: 1 }
    ]);
    expect(lines).toEqual([said, 'Crew API: 2 added, 0 updated, 0 made drafts, 0 removed, 0 unchanged, 1 new pictures.']);
    const ben = async () => Object.values((await readState(dir)).collections.team.entries).find((e) => e.title === 'Ben Okafor')!;
    expect((await ben()).featuredImage).toBeUndefined();
    expect((await ben()).source?.contentHash).toMatch(/^incomplete:[0-9a-f]{16}:sha256:/);
    // Still not there: Ben alone is tried again, and it is said again, but nothing is written.
    lines.length = 0;
    fetched.length = 0;
    expect(await syncProject(dir, { env, runner, now, log: (l) => lines.push(l) })).toEqual([
      { sourceId: 'crew', created: 0, updated: 0, removed: 0, unpublished: 0, images: 0 }
    ]);
    expect(fetched).toEqual(['https://cdn.example.test/gone.png']);
    expect(lines).toEqual([said, 'Crew API: up to date (2 unchanged).']);
    // Back at the source: Ben is written whole, the picture the library's already, and said no more.
    lost.length = 0;
    lines.length = 0;
    await syncProject(dir, { env, runner, now, log: (l) => lines.push(l) });
    expect(lines).toEqual(['Crew API: 0 added, 1 updated, 0 made drafts, 0 removed, 1 unchanged, 0 new pictures.']);
    const state = await readState(dir);
    const ana = Object.values(state.collections.team.entries).find((e) => e.title === 'Ana Ruiz')!;
    expect((await ben()).featuredImage).toBe(ana.featuredImage);
    expect((await ben()).source?.contentHash).toMatch(/^sha256:/);
  });

  it('says which records have links that kept only their words, on every sync until the source puts them right (#1426)', async () => {
    let href = '/work/';
    const server = await api(() => [
      { ...person('1', 'Ana Ruiz', 'Architect'), bio: `<p>See <a href="${href}">her work</a>.</p>` },
      person('2', 'Ben Okafor', 'Engineer')
    ]);
    const dir = await project(server.origin, undefined, { body: 'bio', bodyFormat: 'html' });
    const { runner } = await inline();
    const dropped =
      'Crew API: A link keeps only its words, with no address an entry can keep (in “Ana Ruiz”). Change it at the source if it should go somewhere.';
    const lines: string[] = [];
    await syncProject(dir, { env, runner, now, log: (l) => lines.push(l) });
    expect(lines).toEqual([dropped, 'Crew API: 2 added, 0 updated, 0 made drafts, 0 removed, 0 unchanged, 0 new pictures.']);
    lines.length = 0;
    await syncProject(dir, { env, runner, now, log: (l) => lines.push(l) });
    expect(lines).toEqual([dropped, 'Crew API: up to date (2 unchanged).']);
    // Put right at the source: said no more.
    href = 'https://example.org/work/';
    lines.length = 0;
    await syncProject(dir, { env, runner, now, log: (l) => lines.push(l) });
    expect(lines).toEqual(['Crew API: 0 added, 1 updated, 0 made drafts, 0 removed, 1 unchanged, 0 new pictures.']);
  });

  it('syncs a Ghost site’s posts page by page with its key from the environment, and writes nothing when a later page fails (#5361)', async () => {
    let failing = false;
    const seen: string[] = [];
    const s0 = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      seen.push(url.pathname);
      const page = Number(url.searchParams.get('page'));
      const ok = url.searchParams.get('key') === SECRET && !(failing && page === 2);
      const first = failing ? 'Lisbon again' : 'Lisbon';
      res.writeHead(ok ? 200 : url.searchParams.get('key') === SECRET ? 500 : 401, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          ok
            ? {
                posts: [
                  {
                    id: `g${page}`,
                    title: page === 1 ? first : 'Soup',
                    slug: page === 1 ? 'lisbon' : 'soup',
                    url: `https://ghost.example/news/${page}/`,
                    html: '<p>Hello <a href="/about/">us</a>.</p>',
                    published_at: '2026-05-01T09:00:00.000Z',
                    primary_author: { name: 'Ana Ruiz' },
                    authors: [{ name: 'Ana Ruiz' }],
                    tags: [{ name: 'Travel', visibility: 'public' }]
                  }
                ],
                meta: { pagination: { page, limit: 100, pages: 2, total: 2 } }
              }
            : {}
        )
      );
    });
    servers.push(s0);
    await new Promise<void>((r) => s0.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${(s0.address() as { port: number }).port}`;
    const dir = temp('so-sync-cli-ghost-');
    const s = await ProjectSession.create(dir, createStarterState('business', 'Ghost', false));
    const r = await s.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'news', name: 'News', route: '/news/' },
          { type: 'collection.createTerm', collectionId: 'news', taxonomyId: 'tags', label: 'Travel', termId: 'travel' },
          {
            type: 'source.upsert',
            sourceId: 'ghost',
            name: 'Ghost blog',
            adapter: 'ghost',
            collectionId: 'news',
            config: { url: origin, credentials: { token: { $secret: 'ghost-key' } } },
            mapping: { terms: { tags: 'tags' } }
          }
        ] as EditOperation[]
      },
      { label: 'Connect' }
    );
    expect(r.error?.message).toBeUndefined();
    await s.close();
    const { runner } = await inline();
    expect(await syncProject(dir, { env: { GHOST_KEY: SECRET }, runner, now })).toEqual([
      { sourceId: 'ghost', created: 2, updated: 0, removed: 0, unpublished: 0, images: 0 }
    ]);
    expect(seen).toEqual(['/ghost/api/content/posts/', '/ghost/api/content/posts/']);
    const state = await readState(dir);
    const lisbon = Object.values(state.collections.news.entries).find((e) => e.title === 'Lisbon')!;
    expect(lisbon).toMatchObject({ authors: [{ credit: 'Ana Ruiz' }], terms: { tags: ['travel'] }, source: { externalId: 'g1' } });
    expect(JSON.stringify(lisbon.body)).toContain('https://ghost.example/about/');
    for (const f of readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()))
      expect(readFileSync(join(f.parentPath, f.name)).includes(SECRET), f.name).toBe(false);
    // Its first page changes and its second will not load: no file is written, its entries kept as the last whole read left them.
    failing = true;
    const before = fileTimes(dir);
    await expect(syncProject(dir, { env: { GHOST_KEY: SECRET }, runner, now })).rejects.toThrow(/“Ghost blog” was not synced/);
    expect(fileTimes(dir)).toEqual(before);
    expect(existsSync(join(dir, PENDING_DIR))).toBe(false);
  });

  it('writes nothing when a source cannot be read, or its secret is not set', async () => {
    const server = await api(() => [person('1', 'Ana Ruiz', 'Architect')]);
    const dir = await project(server.origin);
    const { runner } = await inline();
    const before = fileTimes(dir);
    await expect(syncProject(dir, { env: {}, runner, now })).rejects.toThrow(
      "Set CREW_TOKEN to the secret the project's sources sign in with, then sync again."
    );
    expect(server.seen).toEqual([]);
    await expect(syncProject(dir, { env: { CREW_TOKEN: 'tok-wrong-0000' }, runner, now })).rejects.toThrow(
      /“Crew API” was not synced: the source refused its credentials/
    );
    expect(fileTimes(dir)).toEqual(before);
    expect(secretEnvName('contentful-token')).toBe('CONTENTFUL_TOKEN');
    const named = (n: string) => ({ config: { headers: { Authorization: `Bearer \${secret:${n}}` } } }) as never;
    expect(() => secretsFromEnv([named('crew-token')], { CREW_TOKEN: 'ab' })).toThrow('CREW_TOKEN is shorter than any secret can be.');
    expect(() => secretsFromEnv([named('crew-token'), named('CREW_TOKEN')], { CREW_TOKEN: SECRET })).toThrow(
      /are both read from CREW_TOKEN/
    );
    // A Sanity source's editing token is never read, by its variable or by its value (#4651).
    const editing = (read: string, write: string) =>
      ({
        adapter: 'sanity',
        config: {
          projectId: 'abc123',
          dataset: 'production',
          groq: '*',
          editing: 'drafts',
          credentials: { token: { $secret: read }, writeToken: { $secret: write } }
        }
      }) as never;
    const WRITE = 'tok-write-0a1b2c3d4e5f';
    expect(secretsFromEnv([editing('cms-read', 'cms-write')], { CMS_READ: SECRET, CMS_WRITE: WRITE })).toEqual({ 'cms-read': SECRET });
    expect(() =>
      secretsFromEnv([editing('cms-read', 'cms-write'), editing('CMS_WRITE', 'other')], { CMS_READ: SECRET, CMS_WRITE: WRITE })
    ).toThrow(/edits its drafts with, which a sync never sends/);
    expect(() => secretsFromEnv([editing('cms-read', 'cms-write')], { CMS_READ: WRITE, CMS_WRITE: WRITE })).toThrow(
      /CMS_READ holds the token a Sanity source edits its drafts with/
    );
  });

  it('writes nothing, documents or pages, when a later source fails after an earlier one was read (#2125)', async () => {
    const server = await api(() => [person('1', 'Ana Ruiz', 'Architect')]);
    const dir = await project(server.origin, undefined, {}, { baseUrl: 'https://crew.example' });
    const s = await ProjectSession.open(dir, 'test');
    const r = await s.apply(
      {
        operations: [
          {
            type: 'collection.create',
            collectionId: 'zoo',
            name: 'Zoo',
            kind: 'structured',
            pages: { detail: true, archive: true },
            route: '/zoo/',
            fields: {}
          },
          {
            type: 'source.upsert',
            sourceId: 'zoo',
            name: 'Zoo API',
            adapter: 'rest',
            collectionId: 'zoo',
            config: { url: 'http://127.0.0.1:1/v1/animals', itemsPath: 'data', headers: { Authorization: 'Bearer ${secret:crew-token}' } },
            mapping: { externalId: 'id', title: 'name' }
          }
        ] as EditOperation[]
      },
      { label: 'Connect' }
    );
    expect(r.error?.message).toBeUndefined();
    await s.close();
    // The first source ("crew") reads fine; the second cannot be reached.
    const { runner } = await inline();
    const before = fileTimes(dir);
    const lines: string[] = [];
    await expect(syncProject(dir, { env, runner, now, log: (l) => lines.push(l) })).rejects.toThrow(/“Zoo API” was not synced/);
    expect(server.seen).toContain('/v1/people');
    expect(fileTimes(dir)).toEqual(before);
    expect(lines).toEqual([]);
    expect(existsSync(join(dir, PENDING_DIR))).toBe(false);
  });

  it('never writes a record that holds the secret it was sent', async () => {
    const server = await api(() => [person('1', `Ana ${SECRET}`, 'Architect')]);
    const dir = await project(server.origin);
    const { runner } = await inline();
    const before = fileTimes(dir);
    await expect(syncProject(dir, { env, runner, now })).rejects.toBeInstanceOf(SyncCliError);
    expect(fileTimes(dir)).toEqual(before);
  });

  it('finishes a first sync cut short before its collection was attached, then syncs on', async () => {
    const server = await api(() => [person('1', 'Ana Ruiz', 'Architect'), person('2', 'Ben Okafor', 'Engineer')]);
    const dir = await project(server.origin);
    const { runner } = await inline();
    // What the first sync writes, staged; it was cut short after the first entry was moved into place, before the
    // collection's settings (which attach it to the source) were.
    const scratch = temp('so-sync-plan-');
    cpSync(dir, scratch, { recursive: true });
    await syncProject(scratch, { env, runner, now });
    const entries = readdirSync(join(scratch, 'siteorigin/collections/team/entries')).map(
      (f) => `siteorigin/collections/team/entries/${f}`
    );
    const writes = [...entries, 'siteorigin/collections/team/collection.json'].map((rel) => ({
      rel,
      data: readFileSync(join(scratch, rel), 'utf8')
    }));
    const pending = join(dir, PENDING_DIR);
    mkdirSync(pending, { recursive: true });
    writes.forEach((w, i) => i > 0 && writeFileSync(join(pending, String(i)), w.data));
    writeFileSync(
      join(pending, 'plan.json'),
      JSON.stringify(writes.map((w, i) => ({ rel: w.rel, staged: String(i), sha: createHash('sha256').update(w.data).digest('hex') })))
    );
    mkdirSync(join(dir, 'siteorigin/collections/team/entries'), { recursive: true });
    writeFileSync(join(dir, writes[0].rel), writes[0].data);
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin/collections/team/collection.json'), 'utf8')).sourceId).toBeUndefined();
    // The next sync puts the rest in place first, so the collection is the source's again and nothing is refused.
    const lines: string[] = [];
    expect(await syncProject(dir, { env, runner, now, log: (l) => lines.push(l) })).toEqual([
      { sourceId: 'crew', created: 0, updated: 0, removed: 0, unpublished: 0, images: 0 }
    ]);
    expect(lines[0]).toBe('Finished the files of a sync that was cut short.');
    expect((await readState(dir)).collections.team.settings.sourceId).toBe('crew');
    expect(await finishPending(dir)).toBe(false);
  });

  it('takes away the entry of a record the source no longer has, when its settings say so', async () => {
    let people = [person('1', 'Ana Ruiz', 'Architect'), person('2', 'Ben Okafor', 'Engineer')];
    const server = await api(() => people);
    const dir = await project(server.origin, 'remove');
    const { runner } = await inline();
    await syncProject(dir, { env, runner, now });
    const files = () => readdirSync(join(dir, 'siteorigin/collections/team/entries')).sort();
    expect(files()).toHaveLength(2);
    people = [person('2', 'Ben Okafor', 'Engineer')];
    expect(await syncProject(dir, { env, runner, now })).toEqual([
      { sourceId: 'crew', created: 0, updated: 0, removed: 1, unpublished: 0, images: 0 }
    ]);
    expect(files()).toHaveLength(1);
    expect(Object.values((await readState(dir)).collections.team.entries).map((e) => e.title)).toEqual(['Ben Okafor']);
  });

  it('brings a picture two sources show into the library once', async () => {
    const shared = 'https://images.example.test/studio.png';
    const server = await api(() => [person('1', 'Ana Ruiz', 'Architect', shared)]);
    const dir = await project(server.origin);
    // A second collection synced from a second source, showing the very same picture.
    const s = await ProjectSession.open(dir, 'second');
    const r = await s.apply(
      {
        operations: [
          {
            type: 'collection.create',
            collectionId: 'guests',
            name: 'Guests',
            kind: 'structured',
            pages: { detail: false, archive: false },
            fields: { role: { type: 'string', label: 'Role', default: '' } }
          },
          {
            type: 'source.upsert',
            sourceId: 'guests',
            name: 'Guests API',
            adapter: 'rest',
            collectionId: 'guests',
            config: { url: `${server.origin}/v1/guests`, itemsPath: 'data', headers: { Authorization: 'Bearer ${secret:crew-token}' } },
            mapping: { externalId: 'id', title: 'name', featuredImageUrl: 'photo', values: { role: 'role' } }
          }
        ] as EditOperation[]
      },
      { label: 'Guests' }
    );
    expect(r.error?.message).toBeUndefined();
    await s.close();
    const { runner } = await inline();
    expect((await syncProject(dir, { env, runner, now })).map((x) => [x.sourceId, x.created, x.images])).toEqual([
      ['crew', 1, 1],
      ['guests', 1, 0]
    ]);
    const state = await readState(dir);
    const [crew] = Object.values(state.collections.team.entries);
    const [guest] = Object.values(state.collections.guests.entries);
    expect(guest.featuredImage).toBe(crew.featuredImage);
  });

  it('never brings in a picture whose compressed text holds the secret it was sent', async () => {
    const server = await api(() => [person('1', 'Ana Ruiz', 'Architect', 'https://images.example.test/ana.png')]);
    const dir = await project(server.origin);
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .png()
      .toBuffer();
    // A zTXt chunk (keyword, NUL, method 0, deflated text) just before IEND.
    const body = Buffer.concat([Buffer.from('Comment\0\0', 'latin1'), deflateSync(Buffer.from(`token=${SECRET}`))]);
    const type = Buffer.from('zTXt', 'latin1');
    const chunk = Buffer.concat([Buffer.alloc(4), type, body, Buffer.alloc(4)]);
    chunk.writeUInt32BE(body.length, 0);
    chunk.writeUInt32BE(crc32(Buffer.concat([type, body])), 8 + body.length);
    const marked = Buffer.concat([png.subarray(0, png.length - 12), chunk, png.subarray(png.length - 12)]);
    const spawn = (): SyncHandle => {
      const e = new EventEmitter();
      return {
        postMessage: (m: SyncRequest) =>
          void runSync(m, { adapters: ADAPTERS, fetchImage: async () => ({ bytes: new Uint8Array(marked), mime: 'image/png' }) }).then(
            (reply: SyncReply) => e.emit('message', reply)
          ),
        on: (ev: string, l: (x: never) => void) => (e.on(ev, l as (x: unknown) => void), undefined),
        kill: () => true
      } as unknown as SyncHandle;
    };
    const before = fileTimes(dir);
    await expect(syncProject(dir, { env, runner: createSyncRunner(spawn), now })).rejects.toThrow(/holds one of your secrets/);
    expect(fileTimes(dir)).toEqual(before);
  });

  it('changes nothing when the plan of a sync cut short is damaged, or a file it names was lost', async () => {
    const dir = temp('so-sync-damaged-');
    mkdirSync(join(dir, 'siteorigin'), { recursive: true });
    writeFileSync(join(dir, 'siteorigin/site.json'), '{"keep":true}');
    const pending = join(dir, PENDING_DIR);
    mkdirSync(pending, { recursive: true });
    // A step that would take a required document away, or move a file from outside the staging folder.
    writeFileSync(join(pending, 'plan.json'), JSON.stringify([{ rel: 'siteorigin/site.json', staged: null }]));
    await expect(finishPending(dir)).rejects.toThrow(/are damaged/);
    writeFileSync(
      join(pending, 'plan.json'),
      JSON.stringify([{ rel: 'siteorigin/site.json', staged: '../../../elsewhere', sha: 'a'.repeat(64) }])
    );
    await expect(finishPending(dir)).rejects.toThrow(/are damaged/);
    // Neither staged nor in place: the sync is not called finished.
    writeFileSync(join(pending, 'plan.json'), JSON.stringify([{ rel: 'siteorigin/assets.json', staged: '0', sha: 'b'.repeat(64) }]));
    await expect(finishPending(dir)).rejects.toThrow(/missing/);
    // In place, but not the file the plan names: not finished either, and nothing before it moved.
    writeFileSync(join(dir, 'siteorigin/assets.json'), '{"other":true}');
    writeFileSync(join(pending, '0'), '{"staged":true}');
    writeFileSync(
      join(pending, 'plan.json'),
      JSON.stringify([
        { rel: 'siteorigin/site.json', staged: '0', sha: createHash('sha256').update('{"staged":true}').digest('hex') },
        { rel: 'siteorigin/assets.json', staged: '1', sha: 'c'.repeat(64) }
      ])
    );
    await expect(finishPending(dir)).rejects.toThrow(/damaged/);
    // A staged copy that is not the file the plan names, or a place that is a folder: refused before anything moves.
    writeFileSync(join(pending, '1'), '{"assets":"other"}');
    await expect(finishPending(dir)).rejects.toThrow(/damaged/);
    rmSync(join(dir, 'siteorigin/assets.json'));
    mkdirSync(join(dir, 'siteorigin/assets.json'));
    await expect(finishPending(dir)).rejects.toThrow(/is not a file/);
    expect(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8')).toBe('{"keep":true}');
    expect(existsSync(join(pending, 'plan.json'))).toBe(true);
  });

  it('refuses to write outside the documents and the library', async () => {
    const dir = temp('so-sync-paths-');
    await expect(commitWrites(dir, [{ rel: 'package.json', data: '{}' }])).rejects.toThrow('A sync never writes package.json.');
    await expect(commitWrites(dir, [{ rel: 'siteorigin/collections/team/entries/../../../../x.json', data: '{}' }])).rejects.toThrow(
      /never writes/
    );
    await expect(commitWrites(dir, [{ rel: 'siteorigin/site.json', data: null }])).rejects.toThrow(
      'A sync never takes away siteorigin/site.json.'
    );
    // The website's generated files, by plain paths only, and never the library's pictures as one of them (#2125).
    await expect(commitWrites(dir, [{ rel: 'src/routes/../../package.json', data: '{}' }])).rejects.toThrow(/never writes/);
    await expect(commitWrites(dir, [{ rel: 'static/assets/ana-01234567.png', data: null }])).rejects.toThrow(
      'A sync never takes away static/assets/ana-01234567.png.'
    );
    await expect(commitWrites(dir, [{ rel: 'src/routes\\x.svelte', data: '' }])).rejects.toThrow(/never writes/);
    await commitWrites(dir, [
      { rel: 'src/routes/team/ana/+page.svelte', data: '<h1>Ana</h1>' },
      { rel: 'siteorigin/generated-manifest.json', data: '{}' }
    ]);
    expect(readFileSync(join(dir, 'src/routes/team/ana/+page.svelte'), 'utf8')).toBe('<h1>Ana</h1>');
    // Taken away with its route's folder, as far as the folders it leaves empty.
    await commitWrites(dir, [{ rel: 'src/routes/team/ana/+page.svelte', data: null }]);
    expect(existsSync(join(dir, 'src/routes'))).toBe(false);
    // A folder on the way that is a link out of the project.
    const outside = temp('so-sync-outside-');
    mkdirSync(join(dir, 'siteorigin/collections/team'), { recursive: true });
    symlinkSync(outside, join(dir, 'siteorigin/collections/team/entries'));
    await expect(commitWrites(dir, [{ rel: 'siteorigin/collections/team/entries/en_x.json', data: '{}' }])).rejects.toThrow(
      /link that leads out of the project/
    );
    expect(readdirSync(outside)).toEqual([]);
    // Nor a file that is itself a link.
    writeFileSync(join(outside, 'site.json'), 'theirs');
    symlinkSync(join(outside, 'site.json'), join(dir, 'siteorigin/site.json'));
    await expect(commitWrites(dir, [{ rel: 'siteorigin/site.json', data: '{}' }])).rejects.toThrow(/is a link/);
    expect(readFileSync(join(outside, 'site.json'), 'utf8')).toBe('theirs');
  });
});

describe('an exported project with sources', () => {
  /** The project exported as its source, as the app writes it: its files, its sources' settings, README and sync script. */
  async function exported(dir: string, cli: string | null) {
    const dest = temp('so-sync-export-');
    await copyProjectSource(dir, dest);
    copyFileSync(join(process.cwd(), 'templates/sveltekit-brochure/files/package.json'), join(dest, 'package.json'));
    const state: ProjectState = await readState(dir);
    await writeExportedSources(dest, state, { keep: true });
    // The generated files of the published site, as both exports carry them.
    await leaveOutDrafts(dest, state);
    await finishExportedSource(dest, state, cli);
    return { dest, state };
  }

  /** Every generated file the published site has, against what the folder holds and its manifest lists. */
  function expectPublished(dest: string, state: ProjectState) {
    const want = generateProject(publishedState(state), { instrument: false });
    const manifest = JSON.parse(readFileSync(join(dest, 'siteorigin/generated-manifest.json'), 'utf8')) as {
      files: Record<string, string>;
    };
    for (const [rel, text] of want) {
      expect(readFileSync(join(dest, rel), 'utf8'), rel).toBe(text);
      expect(manifest.files[rel], rel).toBe(createHash('sha256').update(text).digest('hex'));
    }
    // Nothing listed that the site no longer makes, beyond the theme's font copies.
    expect(
      Object.keys(manifest.files).filter(
        (rel) =>
          !want.has(rel) &&
          !rel.startsWith('src/lib/siteorigin/fonts/') &&
          !rel.startsWith('static/icons/') &&
          !/^static\/[^/]+\.(?:png|ico)$/.test(rel)
      )
    ).toEqual([]);
  }

  it('writes the pages, archives, sitemap and agent files of the synced entries, as the app would (#2125)', async () => {
    let people = [person('1', 'Ana Ruiz', 'Architect'), person('2', 'Ben Okafor', 'Engineer'), person('3', 'Cy Lee', 'Designer')];
    const server = await api(() => people);
    const dir = await project(server.origin, undefined, {}, { baseUrl: 'https://crew.example', llmsFull: true, markdownMirrors: true });
    const { dest } = await exported(dir, null);
    const { runner } = await inline();
    expect(existsSync(join(dest, 'src/routes/team/ana-ruiz/+page.svelte'))).toBe(false);
    await syncProject(dest, { env, runner, now });
    let state = await readState(dest);
    expectPublished(dest, state);
    expect(readFileSync(join(dest, 'src/routes/team/ana-ruiz/+page.svelte'), 'utf8')).toContain('Architect');
    expect(readFileSync(join(dest, 'static/sitemap.xml'), 'utf8')).toContain('https://crew.example/team/ana-ruiz/');
    expect(readFileSync(join(dest, 'static/llms-full.txt'), 'utf8')).toContain('Ben Okafor');
    expect(readFileSync(join(dest, 'static/llms.txt'), 'utf8')).toContain('Cy Lee');
    expect(readFileSync(join(dest, 'src/routes/team/+page.svelte'), 'utf8')).toContain('Cy Lee');
    expect(existsSync(join(dest, 'static/team/ben-okafor/index.html.md'))).toBe(true);
    // The copy reopens without conflicts: every file the manifest lists is as it says.
    expect(await editedGeneratedFile(dest)).toBeNull();
    // One record changed, one gone (made a draft, the source's removal setting), one new: their pages follow.
    people = [person('1', 'Ana Ruiz', 'Principal'), person('2', 'Ben Okafor', 'Engineer'), person('4', 'Dee Moss', 'Writer')];
    await syncProject(dest, { env, runner, now: () => new Date('2026-11-27T09:00:00Z') });
    state = await readState(dest);
    expectPublished(dest, state);
    expect(readFileSync(join(dest, 'src/routes/team/ana-ruiz/+page.svelte'), 'utf8')).toContain('Principal');
    expect(existsSync(join(dest, 'src/routes/team/cy-lee'))).toBe(false);
    expect(existsSync(join(dest, 'static/team/cy-lee/index.html.md'))).toBe(false);
    expect(readFileSync(join(dest, 'static/sitemap.xml'), 'utf8')).not.toContain('cy-lee');
    expect(readFileSync(join(dest, 'static/sitemap.xml'), 'utf8')).toContain('https://crew.example/team/dee-moss/');
    expect(readFileSync(join(dest, 'src/routes/team/+page.svelte'), 'utf8')).not.toContain('Cy Lee');
    expect(await editedGeneratedFile(dest)).toBeNull();
    // Unchanged: nothing is written again, generated files included.
    const synced = fileTimes(dest);
    await syncProject(dest, { env, runner, now: () => new Date('2026-11-28T09:00:00Z') });
    expect(fileTimes(dest)).toEqual(synced);
  });

  it('changes nothing when a generated file it would replace was edited outside the app (#2125)', async () => {
    const server = await api(() => [person('1', 'Ana Ruiz', 'Architect')]);
    const dir = await project(server.origin, undefined, {}, { baseUrl: 'https://crew.example' });
    const { dest } = await exported(dir, null);
    const { runner } = await inline();
    writeFileSync(join(dest, 'static/sitemap.xml'), '<!-- mine -->');
    const before = fileTimes(dest);
    await expect(syncProject(dest, { env, runner, now })).rejects.toThrow(/static\/sitemap\.xml was changed outside SiteOrigin Studio/);
    expect(fileTimes(dest)).toEqual(before);
    expect(existsSync(join(dest, PENDING_DIR))).toBe(false);
  });

  it('keeps a file of the author’s own where a generated one goes, and says so (#2125)', async () => {
    const server = await api(() => [person('1', 'Ana Ruiz', 'Architect')]);
    const dir = await project(server.origin);
    const { dest } = await exported(dir, null);
    // The author's own llms.txt, which SiteOrigin Studio never wrote.
    const manifestPath = join(dest, 'siteorigin/generated-manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    delete manifest.files['static/llms.txt'];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(dest, 'static/llms.txt'), '# Mine\n');
    const { runner } = await inline();
    const lines: string[] = [];
    await syncProject(dest, { env, runner, now, log: (l) => lines.push(l) });
    expect(readFileSync(join(dest, 'static/llms.txt'), 'utf8')).toBe('# Mine\n');
    expect(lines).toContain(
      'static/llms.txt is a file of your own, so it was kept as it is in place of the one SiteOrigin Studio writes there.'
    );
    expect(existsSync(join(dest, 'src/routes/team/ana-ruiz/+page.svelte'))).toBe(true);
    expect(JSON.parse(readFileSync(manifestPath, 'utf8')).files['static/llms.txt']).toBeUndefined();
  });

  it('changes nothing when a file is where a generated file’s folder goes (#2125)', async () => {
    const server = await api(() => [person('1', 'Ana Ruiz', 'Architect')]);
    const dir = await project(server.origin, undefined, {}, { markdownMirrors: true });
    const { dest } = await exported(dir, null);
    mkdirSync(join(dest, 'static/team'), { recursive: true });
    writeFileSync(join(dest, 'static/team/ana-ruiz'), 'mine');
    const { runner } = await inline();
    const before = fileTimes(dest);
    await expect(syncProject(dest, { env, runner, now })).rejects.toThrow(
      'static/team/ana-ruiz/index.html.md cannot be written (a file is where one of its folders goes), so nothing was synced.'
    );
    expect(fileTimes(dest)).toEqual(before);
    expect(existsSync(join(dest, PENDING_DIR))).toBe(false);
  });

  it('refuses to sync a project whose theme it was not given, writing nothing (#2125, #5059)', async () => {
    const server = await api(() => [person('1', 'Ana Ruiz', 'Architect')]);
    const dir = await project(server.origin);
    const { dest } = await exported(dir, null);
    const sitePath = join(dest, 'siteorigin/site.json');
    writeFileSync(sitePath, JSON.stringify({ ...JSON.parse(readFileSync(sitePath, 'utf8')), themeId: 'acme' }));
    const { runner } = await inline();
    const before = fileTimes(dest);
    await expect(syncProject(dest, { env, runner, now })).rejects.toThrow(
      "Nothing was synced: scripts/sync-theme.json does not hold the project's theme (acme), which the sync needs to check the entries and make the website's pages. Export the project from SiteOrigin Studio again, which writes it there (first moving a file of your own at that name out of the way)."
    );
    expect(fileTimes(dest)).toEqual(before);
  });

  it("gives the sync the project's theme beside its script, a shipped one too, and takes it away again (#2125, #5059)", async () => {
    const shipped = listThemes();
    const foundation = getTheme('foundation');
    const acme = { ...foundation, id: 'acme', name: 'Acme', source: 'user' as const, installOrigin: 'catalog' as const };
    registerPacks([...shipped, acme]);
    try {
      const dest = temp('so-sync-theme-');
      copyFileSync(join(process.cwd(), 'templates/sveltekit-brochure/files/package.json'), join(dest, 'package.json'));
      const on = (themeId: string) => ({ sources: { crew: {} }, site: { themeId } }) as unknown as ProjectState;
      expect(await writeSyncScript(dest, on('acme'), '// Generated by SiteOrigin Studio. x\n')).toBe(true);
      const theme = await readSyncTheme(dest);
      expect(theme).toMatchObject({ id: 'acme', name: 'Acme', components: foundation.components, fonts: foundation.fonts });
      expect(theme!.previews).toBeUndefined();
      // How it was installed on this computer stays out of the project (#4989).
      expect(theme!.installOrigin).toBeUndefined();
      // A shipped theme is written there too, since the script carries none (#5059); one that is not loaded is not, and
      // with no sources the file goes. One of the author's own at that name stays.
      await writeSyncScript(dest, on('foundation'), '// Generated by SiteOrigin Studio. x\n');
      expect(await readSyncTheme(dest)).toMatchObject({ id: 'foundation', source: 'bundled', components: foundation.components });
      await writeSyncScript(dest, on('nowhere'), '// Generated by SiteOrigin Studio. x\n');
      expect(existsSync(join(dest, SYNC_THEME))).toBe(false);
      expect(await readSyncTheme(dest)).toBeUndefined();
      // Written again, then the project has no sources: this app's goes with its script.
      await writeSyncScript(dest, on('acme'), '// Generated by SiteOrigin Studio. x\n');
      expect(existsSync(join(dest, SYNC_THEME))).toBe(true);
      await writeSyncScript(dest, {} as ProjectState, null);
      expect(existsSync(join(dest, SYNC_THEME))).toBe(false);
      // One of the author's own at that name is theirs: never replaced, and no theme to the sync.
      mkdirSync(join(dest, 'scripts'), { recursive: true });
      writeFileSync(join(dest, SYNC_THEME), '{"theme":{}}');
      // Without its theme the script syncs nothing, so the export does not offer npm run sync.
      expect(await writeSyncScript(dest, on('acme'), '// Generated by SiteOrigin Studio. x\n')).toBe(false);
      await writeSyncScript(dest, {} as ProjectState, null);
      expect(readFileSync(join(dest, SYNC_THEME), 'utf8')).toBe('{"theme":{}}');
      expect(await readSyncTheme(dest)).toBeUndefined();
      writeFileSync(
        join(dest, SYNC_THEME),
        JSON.stringify({ about: 'Generated by SiteOrigin Studio. Do not edit: exporting the project again writes it again.' })
      );
      expect(await readSyncTheme(dest)).toBeUndefined();
      writeFileSync(join(dest, SYNC_THEME), '');
      expect(await readSyncTheme(dest)).toBeUndefined();
      // This app's, damaged.
      writeFileSync(
        join(dest, SYNC_THEME),
        JSON.stringify({
          note: 'Generated by SiteOrigin Studio. Do not edit: exporting the project again writes it again.',
          theme: { id: 'acme' }
        })
      );
      await expect(readSyncTheme(dest)).rejects.toThrow(
        'scripts/sync-theme.json is damaged, so nothing was synced. Export the project from SiteOrigin Studio again.'
      );
      // With the other themes its sections come from, after its own; those that are not loaded are left out.
      rmSync(join(dest, SYNC_THEME));
      const mixed = {
        ...on('acme'),
        components: {
          [foundation.components[0].id]: { id: foundation.components[0].id, provenance: { pack: 'foundation' } },
          b: { provenance: { pack: 'acme' } },
          c: { provenance: { pack: 'nowhere' } },
          d: {}
        }
      } as unknown as ProjectState;
      expect(await writeSyncScript(dest, mixed, '// Generated by SiteOrigin Studio. x\n')).toBe(true);
      expect((await readSyncThemes(dest)).map((t) => [t.id, t.components.length])).toEqual([
        ['acme', foundation.components.length],
        // Of another theme, only the sections the project uses.
        ['foundation', 1]
      ]);
      expect(await readSyncTheme(dest)).toMatchObject({ id: 'acme' });
      // Two of one theme, or another that is not a theme, is a damaged file.
      const written = JSON.parse(readFileSync(join(dest, SYNC_THEME), 'utf8'));
      writeFileSync(join(dest, SYNC_THEME), JSON.stringify({ ...written, others: [written.theme] }));
      await expect(readSyncThemes(dest)).rejects.toThrow(/is damaged/);
      writeFileSync(join(dest, SYNC_THEME), JSON.stringify({ ...written, others: [{ id: 'x' }] }));
      await expect(readSyncThemes(dest)).rejects.toThrow(/is damaged/);
      writeFileSync(join(dest, SYNC_THEME), JSON.stringify({ ...written, others: {} }));
      await expect(readSyncThemes(dest)).rejects.toThrow(/is damaged/);
      // A development release (#3781) is written as any other theme is, one of Foundation's included.
      rmSync(join(dest, SYNC_THEME));
      registerPacks([...shipped, { ...acme, source: 'dev' as const }]);
      await writeSyncScript(dest, on('acme'), '// Generated by SiteOrigin Studio. x\n');
      expect(await readSyncTheme(dest)).toMatchObject({ id: 'acme', name: 'Acme' });
      registerPacks(shipped.map((t) => (t.id === 'foundation' ? { ...t, source: 'dev' as const } : t)));
      await writeSyncScript(dest, on('foundation'), '// Generated by SiteOrigin Studio. x\n');
      expect(await readSyncTheme(dest)).toMatchObject({ id: 'foundation', source: 'dev' });
      // The release the project adopted is the one the pages are made with (#5351), whatever newer release of its theme
      // is installed, so the sync makes them as the app does and checks the project's theme lock against it.
      rmSync(join(dest, SYNC_THEME));
      const [D0, D1, D9] = ['0', '1', '9'].map((c) => c.repeat(64));
      const older = { ...acme, version: '1.0.0', digest: D0, baseCss: 'body { color: teal; }' };
      registerPacks([...shipped, { ...acme, version: '1.1.0', digest: D1 }], [older]);
      const pinned = (digest: string, version: string) =>
        ({ ...on('acme'), themeLock: { theme: { id: 'acme', version, digest } } }) as unknown as ProjectState;
      await writeSyncScript(dest, pinned(D0, '1.0.0'), '// Generated by SiteOrigin Studio. x\n');
      const adopted = await readSyncFile(dest);
      expect(adopted.themes.map((t) => [t.id, t.version, t.digest, t.baseCss])).toEqual([['acme', '1.0.0', D0, 'body { color: teal; }']]);
      expect(adopted.themes[0].installOrigin).toBeUndefined();
      expect(adopted.kept).toEqual([]);
      // On the newer release, or one not on this computer, which only the newer one stands in for: the newer one.
      for (const pin of [pinned(D1, '1.1.0'), pinned(D9, '0.9.0')]) {
        await writeSyncScript(dest, pin, '// Generated by SiteOrigin Studio. x\n');
        expect(await readSyncFile(dest)).toMatchObject({ themes: [{ id: 'acme', digest: D1 }], kept: [] });
        expect(JSON.parse(readFileSync(join(dest, SYNC_THEME), 'utf8'))).not.toHaveProperty('adopted');
      }
      // The release kept beside a newer one that a section the project mixes in is exactly from rides along too
      // (#5352), with only the sections the project uses, so the sync reads that section against it as the app does.
      rmSync(join(dest, SYNC_THEME));
      const [H0, H1] = ['4', '5'].map((c) => c.repeat(64));
      const [hero, other] = foundation.components.filter((c) => c.kind === 'code');
      const of = (c: (typeof foundation.components)[number], version: string) => ({
        ...c,
        id: `harbour.${c.componentId}`,
        provenance: { ...c.provenance, pack: 'harbour', packVersion: version }
      });
      const harbour = (version: string, digest: string) => ({
        ...foundation,
        id: 'harbour',
        name: 'Harbour',
        version,
        digest,
        source: 'user' as const,
        signed: true,
        firstParty: true,
        components: [of(hero, version), of(other, version)]
      });
      const mixedIn = of(hero, '1.0.0');
      registerPacks([...shipped, { ...acme, version: '1.1.0', digest: D1 }, harbour('2.0.0', H1)], [older, harbour('1.0.0', H0)]);
      expect(shippedReleases(mixedIn).map((t) => [t.id, t.version, t.digest])).toEqual([['harbour', '1.0.0', H0]]);
      const mixing = { ...pinned(D0, '1.0.0'), components: { [mixedIn.id]: mixedIn } } as unknown as ProjectState;
      await writeSyncScript(dest, mixing, '// Generated by SiteOrigin Studio. x\n');
      const sections = await readSyncFile(dest);
      expect(sections.themes.map((t) => [t.id, t.version, t.components.map((c) => c.id)])).toEqual([
        ['acme', '1.0.0', foundation.components.map((c) => c.id)],
        ['harbour', '2.0.0', [mixedIn.id]]
      ]);
      expect(sections.kept.map((t) => [t.id, t.version, t.digest, t.components.map((c) => c.id)])).toEqual([
        ['harbour', '1.0.0', H0, [mixedIn.id]]
      ]);
      // Registered as the sync registers them, the section is read against its own release.
      registerPacks(sections.themes, sections.kept);
      expect(shippedReleases(mixedIn).map((t) => [t.id, t.version, t.digest])).toEqual([['harbour', '1.0.0', H0]]);
      // Its theme's newer release not loaded this time: the kept one rides along all the same.
      registerPacks([...shipped, { ...acme, version: '1.1.0', digest: D1 }], [older, harbour('1.0.0', H0)]);
      await writeSyncScript(dest, mixing, '// Generated by SiteOrigin Studio. x\n');
      const alone = await readSyncFile(dest);
      expect(alone.themes.map((t) => [t.id, t.digest])).toEqual([['acme', D0]]);
      expect(alone.kept.map((t) => [t.id, t.digest])).toEqual([['harbour', H0]]);
      // Without a digest or a version, given twice, the release the pages are made with again, not a whole release, or not
      // a list, is a damaged file.
      const withKept = JSON.parse(readFileSync(join(dest, SYNC_THEME), 'utf8'));
      const keptHarbour = withKept.kept[0];
      for (const kept of [
        [{ ...keptHarbour, digest: 'd0' }],
        [{ ...keptHarbour, digest: undefined }],
        [{ ...keptHarbour, version: 1 }],
        [keptHarbour, keptHarbour],
        [{ ...keptHarbour, id: 'acme', digest: D0 }],
        [{ ...keptHarbour, digest: 'A'.repeat(64) }],
        [{ id: 'harbour', version: '1.0.0', digest: H0 }],
        keptHarbour
      ]) {
        writeFileSync(join(dest, SYNC_THEME), JSON.stringify({ ...withKept, kept }));
        await expect(readSyncFile(dest)).rejects.toThrow(/is damaged/);
      }
    } finally {
      registerPacks(shipped);
    }
  });

  it('puts back the pictures an export held for drafts when a synced entry shows them again (#2125)', async () => {
    let people = [person('1', 'Ana Ruiz', 'Architect', 'https://images.example.test/ana.png'), person('2', 'Ben Okafor', 'Engineer')];
    const server = await api(() => people);
    const dir = await project(server.origin);
    const { runner } = await inline();
    await syncProject(dir, { env, runner, now });
    // Ana gone at the source: her entry is a draft when the project is exported, and her picture is held with it.
    people = [person('2', 'Ben Okafor', 'Engineer')];
    await syncProject(dir, { env, runner, now });
    const { dest, state } = await exported(dir, null);
    const picture = Object.values(state.assets.assets).find((a) => a.mime === 'image/png' && a.name.startsWith('ana'))!;
    await holdDraftAssets(dest, [picture.file]);
    expect(existsSync(join(dest, picture.file))).toBe(false);
    // Back at the source, unchanged: her page shows the picture, which is back in the library's folder.
    people = [person('1', 'Ana Ruiz', 'Architect', 'https://images.example.test/ana.png'), person('2', 'Ben Okafor', 'Engineer')];
    await syncProject(dest, { env, runner, now: () => new Date('2026-11-27T09:00:00Z') });
    expect(readFileSync(join(dest, 'src/routes/team/ana-ruiz/+page.svelte'), 'utf8')).toContain(`/${picture.file.slice('static/'.length)}`);
    expect(readFileSync(join(dest, picture.file))).toEqual(readFileSync(join(dir, picture.file)));
    // The library's own record of it, not a second one.
    const after = await readState(dest);
    expect(Object.values(after.assets.assets).filter((a) => a.hash === picture.hash)).toEqual([after.assets.assets[picture.id]]);
    expect(Object.values(after.collections.team.entries).find((e) => e.title === 'Ana Ruiz')!.featuredImage).toBe(picture.id);
  });

  it('never replaces or takes away a generated file that was changed after its sync decided to (#2125)', async () => {
    const dir = temp('so-sync-replay-');
    const page = 'src/routes/team/cy-lee/+page.svelte';
    mkdirSync(join(dir, 'src/routes/team/cy-lee'), { recursive: true });
    writeFileSync(join(dir, page), 'generated');
    const hash = (t: string) => createHash('sha256').update(t).digest('hex');
    const cutShort = () => {
      mkdirSync(join(dir, PENDING_DIR), { recursive: true });
      writeFileSync(join(dir, PENDING_DIR, 'plan.json'), JSON.stringify([{ rel: page, staged: null, was: hash('generated') }]));
    };
    // Edited meanwhile: kept as it is, and named; the plan is finished.
    cutShort();
    writeFileSync(join(dir, page), 'edited');
    const named: string[] = [];
    expect(await finishPending(dir, (rel) => named.push(rel))).toBe(true);
    expect(readFileSync(join(dir, page), 'utf8')).toBe('edited');
    expect(named).toEqual([page]);
    // As the plan found it: taken away, with its route's folder.
    writeFileSync(join(dir, page), 'generated');
    cutShort();
    expect(await finishPending(dir)).toBe(true);
    expect(existsSync(join(dir, 'src/routes/team'))).toBe(false);
    // What the sync decided on is what a step replaces, never what is there by the time it is written: an edit made
    // since is kept, and named, while the rest of the plan lands.
    mkdirSync(join(dir, 'src/routes'), { recursive: true });
    writeFileSync(join(dir, 'src/routes/x.svelte'), 'edited since');
    named.length = 0;
    await commitWrites(
      dir,
      [
        { rel: 'src/routes/x.svelte', data: 'new', was: hash('generated') },
        { rel: 'src/routes/y.svelte', data: 'y', was: null }
      ],
      (rel) => named.push(rel)
    );
    expect(readFileSync(join(dir, 'src/routes/x.svelte'), 'utf8')).toBe('edited since');
    expect(readFileSync(join(dir, 'src/routes/y.svelte'), 'utf8')).toBe('y');
    expect(named).toEqual(['src/routes/x.svelte']);
    expect(existsSync(join(dir, PENDING_DIR))).toBe(false);
    // A removal kept for an edit leaves the file as it is.
    mkdirSync(join(dir, 'src/routes/team/cy-lee'), { recursive: true });
    writeFileSync(join(dir, page), 'edited');
    await commitWrites(dir, [{ rel: page, data: null, was: hash('generated') }]);
    expect(readFileSync(join(dir, page), 'utf8')).toBe('edited');
    // One that landed and was then taken away before the plan was finished is left for the app; the rest lands.
    mkdirSync(join(dir, PENDING_DIR), { recursive: true });
    writeFileSync(join(dir, PENDING_DIR, '1'), 'z');
    writeFileSync(
      join(dir, PENDING_DIR, 'plan.json'),
      JSON.stringify([
        { rel: 'src/routes/gone.svelte', staged: '0', sha: hash('g'), was: null },
        { rel: 'src/routes/z.svelte', staged: '1', sha: hash('z'), was: null }
      ])
    );
    named.length = 0;
    expect(await finishPending(dir, (rel) => named.push(rel))).toBe(true);
    expect(named).toEqual(['src/routes/gone.svelte']);
    expect(readFileSync(join(dir, 'src/routes/z.svelte'), 'utf8')).toBe('z');
    expect(existsSync(join(dir, PENDING_DIR))).toBe(false);
    // A generated file's step that does not say what it replaces is no plan of this script's.
    mkdirSync(join(dir, PENDING_DIR), { recursive: true });
    writeFileSync(join(dir, PENDING_DIR, 'plan.json'), JSON.stringify([{ rel: page, staged: null }]));
    await expect(finishPending(dir)).rejects.toThrow(/are damaged/);
  });

  it("carries no theme of its own: the export gives it the project's, without its files (#5059)", async () => {
    const shipped = getTheme('foundation');
    const cli = await buildSyncCli();
    // (The generator's record of the committed releases' digests is in it, as in the app, but no release's text is.)
    expect(cli).not.toContain(shipped.description!);
    expect(cli).not.toContain(shipped.components.find((c) => c.componentId === 'shell.header')!.description!);
    // The script is the size of its code (about 4 MB, the visitor text of every language included), with no theme's text
    // in it, which would put it near 6 MB.
    expect(cli.length).toBeLessThan(4_500_000);
    const dest = temp('so-sync-shipped-');
    copyFileSync(join(process.cwd(), 'templates/sveltekit-brochure/files/package.json'), join(dest, 'package.json'));
    await writeSyncScript(dest, { sources: { crew: {} }, site: { themeId: 'foundation' } } as unknown as ProjectState, cli);
    const theme = (await readSyncTheme(dest))!;
    expect([theme.id, theme.digest, theme.devOnly]).toEqual(['foundation', shipped.digest, undefined]);
    expect(theme.components).toEqual(shipped.components);
    expect(theme.tokens).toEqual(shipped.tokens);
    // Its fonts as the generator reads them, their faces and notices (#2125), with none of their files or previews.
    expect(theme.fonts).toEqual(shipped.fonts);
    expect(theme.previews).toBeUndefined();
    expect(Object.hasOwn(theme, 'files')).toBe(false);
    expect(readFileSync(join(dest, SYNC_THEME), 'utf8')).not.toMatch(/previews\/[\w.-]+\.webp/);
  });

  it('syncs a project on an installed theme offline, with only the theme the export put beside the script (#5059)', async () => {
    const shipped = listThemes();
    const foundation = getTheme('foundation');
    const acme = {
      ...foundationAs(
        'acme',
        foundation.components.map((c) => c.componentId),
        (c) => c,
        'unsigned'
      ),
      name: 'Acme',
      digest: 'a'.repeat(64)
    };
    registerPacks([...shipped, acme]);
    try {
      const server = await api(() => [person('1', 'Ana Ruiz', 'Architect'), person('2', 'Ben Okafor', 'Engineer')]);
      const dir = await project(server.origin, undefined, {}, {}, [{ type: 'theme.apply', themeId: 'acme' }]);
      const cli = await buildSyncCli();
      const { dest } = await exported(dir, cli);
      expect(await readSyncTheme(dest)).toMatchObject({ id: 'acme', source: 'user', digest: acme.digest });
      // Run by Node alone, with nothing installed and nothing but its own folder and the API on this computer.
      const run = () =>
        new Promise<{ code: number; out: string }>((done) =>
          execFile(
            process.execPath,
            [SYNC_SCRIPT],
            { cwd: dest, env: { PATH: process.env.PATH ?? '', CREW_TOKEN: SECRET } },
            (e, stdout, stderr) => done({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` })
          )
        );
      const ok = await run();
      expect(ok, ok.out).toMatchObject({ code: 0 });
      expect(ok.out).toContain('Crew API: 2 added');
      const state = await readState(dest);
      expect(state.site.themeId).toBe('acme');
      // The pages made again with the installed theme, as the app makes them.
      expectPublished(dest, state);
      expect(readFileSync(join(dest, 'src/routes/team/ben-okafor/+page.svelte'), 'utf8')).toContain('Engineer');
      expect(await editedGeneratedFile(dest)).toBeNull();
      // Another release of the theme than the project's lock pins is not used; nor, without the theme beside it, is
      // any: nothing is synced, the API is never asked, and the script says how to put the theme there.
      const asked = server.seen.length;
      const sidecar = JSON.parse(readFileSync(join(dest, SYNC_THEME), 'utf8'));
      writeFileSync(join(dest, SYNC_THEME), JSON.stringify({ ...sidecar, theme: { ...sidecar.theme, digest: 'b'.repeat(64) } }));
      const before = fileTimes(dest);
      const other = await run();
      expect(other.code).toBe(1);
      expect(other.out).toContain(
        "scripts/sync-theme.json holds a release of the project's theme (acme) that its theme lock does not take"
      );
      rmSync(join(dest, SYNC_THEME));
      const missing = await run();
      expect(missing.code).toBe(1);
      expect(missing.out).toContain("scripts/sync-theme.json does not hold the project's theme (acme)");
      expect(server.seen.length).toBe(asked);
      const others = (times: string[]) => times.filter((t) => !t.includes('sync-theme.json'));
      expect(others(fileTimes(dest))).toEqual(others(before));
    } finally {
      registerPacks(shipped);
    }
  });

  it('syncs with npm run sync, needing nothing installed, and says so in its README', async () => {
    let people = [person('1', 'Ana Ruiz', 'Architect'), person('2', 'Ben Okafor', 'Engineer')];
    const server = await api(() => people);
    const dir = await project(server.origin);
    const cli = await buildSyncCli();
    const { dest } = await exported(dir, cli);
    expect(readFileSync(join(dest, SYNC_SCRIPT), 'utf8')).toBe(cli);
    // The script and its theme file say whose they are, and the sync below knows the theme by that note.
    expect(cli.startsWith('// Generated by SiteOrigin Studio. Do not edit')).toBe(true);
    expect(JSON.parse(readFileSync(join(dest, SYNC_THEME), 'utf8')).note).toBe(
      'Generated by SiteOrigin Studio. Do not edit: exporting the project again writes it again.'
    );
    // With the notices of what it bundles.
    expect(cli).toMatch(/\nacorn \d+\.\d+\.\d+\n\nMIT License/);
    expect(cli).toMatch(/\nzod \d+\.\d+\.\d+\n/);
    const pkg = JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8'));
    expect(pkg.scripts).toMatchObject({ build: 'vite build', sync: SYNC_COMMAND });
    const readme = readFileSync(join(dest, 'README.md'), 'utf8');
    expect(readme).toContain('## External sources');
    expect(readme).toContain('`CONTENTFUL_TOKEN`');
    expect(readme).toContain('`npm run sync && npm run build` builds the synced site');
    expect(readme).toContain('`npm run sync -- --allow-empty=posts`');
    expect(isGeneratedReadme(readme)).toBe(true);
    expect(existsSync(join(dest, 'node_modules'))).toBe(false);
    // No source or build file of the export names the app by its old name (the README and the script's own messages
    // are the app's copy, not notes).
    const notes = fileTimes(dest)
      // Slashes on every system, as the paths here are written.
      .map((t) => t.slice(1, t.lastIndexOf('@')).replaceAll('\\', '/'))
      .filter((rel) => /\.(svelte|js|ts|css)$/.test(rel) && !/^(node_modules|siteorigin)\//.test(rel));
    expect(notes).toContain('src/routes/+layout.js');
    expect(notes.filter((rel) => /SiteOrigin(?:\s|\/\/|\*|#)+Builder/.test(readFileSync(join(dest, rel), 'utf8')))).toEqual([]);
    const generated = fileTimes(dest, 'src');
    const run = (vars: Record<string, string>, ...args: string[]) =>
      new Promise<{ code: number; out: string }>((done) =>
        execFile(
          process.platform === 'win32' ? 'npm.cmd' : 'npm',
          ['run', '--silent', 'sync', ...(args.length ? ['--', ...args] : [])],
          { cwd: dest, env: { ...process.env, ...vars }, shell: process.platform === 'win32' },
          (e, stdout, stderr) => done({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` })
        )
      );
    const missing = await run({ CREW_TOKEN: '' });
    expect(missing.code).not.toBe(0);
    expect(missing.out).toContain('Set CREW_TOKEN');
    const ok = await run({ CREW_TOKEN: SECRET });
    expect(ok, ok.out).toMatchObject({ code: 0 });
    expect(ok.out).toContain('Crew API: 2 added');
    const state = await readState(dest);
    expect(
      Object.values(state.collections.team.entries)
        .map((e) => [e.title, e.values.role])
        .sort()
    ).toEqual([
      ['Ana Ruiz', 'Architect'],
      ['Ben Okafor', 'Engineer']
    ]);
    // The pages a build makes are written again for the synced entries (#2125), as the app would write them, so the
    // copy reopens without conflicts; the build settings are untouched.
    expect(fileTimes(dest, 'src')).not.toEqual(generated);
    expectPublished(dest, state);
    expect(readFileSync(join(dest, 'src/routes/team/ben-okafor/+page.svelte'), 'utf8')).toContain('Engineer');
    expect(await editedGeneratedFile(dest)).toBeNull();
    expect(JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8'))).toEqual(pkg);
    // A source that sends nothing stops it, so a build chained after it never runs, until it is told that is meant (#6231).
    people = [];
    const empty = await run({ CREW_TOKEN: SECRET });
    expect(empty.code).toBe(1);
    expect(empty.out).toContain('it sent no records, which would make both published entries of Team drafts');
    expectPublished(dest, await readState(dest));
    expect(existsSync(join(dest, 'src/routes/team/ben-okafor/+page.svelte'))).toBe(true);
    const meant = await run({ CREW_TOKEN: SECRET }, '--allow-empty=crew');
    expect(meant, meant.out).toMatchObject({ code: 0 });
    expect(meant.out).toContain('2 made drafts');
    // The real script's first line says it is the app's, so with the sources gone it is taken away.
    expect(await writeSyncScript(dest, {} as ProjectState, null)).toBe(false);
    expect(existsSync(join(dest, SYNC_SCRIPT))).toBe(false);
  });

  it('takes the script away again once the project has no sources, keeping one of the author’s own', async () => {
    const dest = temp('so-sync-own-');
    copyFileSync(join(process.cwd(), 'templates/sveltekit-brochure/files/package.json'), join(dest, 'package.json'));
    const withSources = { sources: { crew: {} }, site: { themeId: 'foundation' } } as unknown as ProjectState;
    const none = {} as ProjectState;
    expect(await writeSyncScript(dest, withSources, '// Generated by SiteOrigin Studio. x\n')).toBe(true);
    expect(await writeSyncScript(dest, none, null)).toBe(false);
    expect(existsSync(join(dest, SYNC_SCRIPT))).toBe(false);
    expect(JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8')).scripts.sync).toBeUndefined();
    expect(readFileSync(join(dest, 'package.json'), 'utf8')).toBe(
      readFileSync(join(process.cwd(), 'templates/sveltekit-brochure/files/package.json'), 'utf8')
    );
    mkdirSync(join(dest, 'scripts'));
    writeFileSync(join(dest, SYNC_SCRIPT), 'console.log("mine")\n');
    expect(await writeSyncScript(dest, withSources, '// Generated by SiteOrigin Studio. x\n')).toBe(false);
    expect(await writeSyncScript(dest, none, null)).toBe(false);
    expect(readFileSync(join(dest, SYNC_SCRIPT), 'utf8')).toBe('console.log("mine")\n');
    // The author's own script, run by the same command: both stay when the sources go.
    const pkg = JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8'));
    writeFileSync(join(dest, 'package.json'), JSON.stringify({ ...pkg, scripts: { ...pkg.scripts, sync: SYNC_COMMAND } }, null, '\t'));
    expect(await writeSyncScript(dest, none, null)).toBe(false);
    expect(JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8')).scripts.sync).toBe(SYNC_COMMAND);
    // A build without the script never takes away the one a copy has.
    rmSync(join(dest, SYNC_SCRIPT));
    expect(await writeSyncScript(dest, withSources, '// Generated by SiteOrigin Studio. x\n')).toBe(true);
    expect(await writeSyncScript(dest, withSources, null)).toBe(true);
    expect(readFileSync(join(dest, SYNC_SCRIPT), 'utf8')).toBe('// Generated by SiteOrigin Studio. x\n');
    expect(projectReadme('Crew', false, undefined, false, false)).not.toContain('External sources');
  });
});
