/**
 * Syncing an external source into a real project (#676): the records land as entry files under stable `en_` IDs, an
 * unchanged record's file is never rewritten, a record gone is drafted, pictures come into the library once however
 * often they are synced, and the secrets the source signs in with appear nowhere in the project or its exports. A
 * sync that finds the project changed under it, or a source echoing a secret back, writes nothing.
 */
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VariantRequest } from '../../src/main/project/media-client';

const env = vi.hoisted(() => ({ userData: '' }));

/** The media worker, run in this process by the code the real worker runs. */
class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest) {
    void import('../../src/main/project/image-variants')
      .then(({ handleVariantRequest }) => handleVariantRequest(m))
      .then((r) => this.emit('message', r));
  }
  kill() {
    return true;
  }
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  utilityProcess: { fork: () => new InlineMediaWorker() }
}));

const { ProjectSession } = await import('../../src/main/project/session');
const { readState, ProjectFormatError } = await import('../../src/main/project/documents');
const { importPackageImage } = await import('../../src/main/project/assets');
const { createStarterState } = await import('@catalogue/starters');
const { createSyncRunner } = await import('../../src/main/sources/client');
const { runSync } = await import('../../src/main/sources/run');
const { createSecretStore } = await import('../../src/main/sources/secrets');
const { sampleSource, syncSource } = await import('../../src/main/sources/sync');
const { syncedEntryId } = await import('../../src/main/sources/reconcile');
const { copyProjectSource, exportedSourcesProblem, inProjectSource, writeExportedSources } = await import('../../src/main/export');
const { isPrivateFileName } = await import('../../src/main/project/private-files');
const { foreignSyncedEntry } = await import('../../src/engine/collections');
const { PictureError } = await import('../../src/main/sources/registry');
import type { SyncHandle, SyncResult, SyncRunner } from '../../src/main/sources/client';
import { spoolFile, type NormalizedRecord, type SyncReply, type SyncRequest } from '../../src/main/sources/protocol';
import type { EditOperation } from '@shared/ops';
import { orderedEntries } from '@shared/collections';
import { syncedWithoutPicture } from '@shared/sources';

const SECRET = 'tok-0a1b2c3d4e5f6a7b';
let pictures: Record<string, Buffer> = {};
// Each test makes a project and brings pictures through the real media pipeline, as photo-import.test.ts does.
vi.setConfig({ testTimeout: 30_000 });
const dirs: string[] = [];
const open: Array<{ close: () => Promise<unknown> }> = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const temp = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), name));
  dirs.push(d);
  return d;
};

const png = (r: number) =>
  sharp({ create: { width: 8, height: 8, channels: 3, background: { r, g: 40, b: 90 } } })
    .png()
    .toBuffer();

/**
 * A project with a team collection (with `fields` besides its role) and a source syncing into it, the secret it names
 * saved for it, and a source whose records are whatever `world.records` holds when it is read.
 */
async function setup(fields: Record<string, unknown> = {}) {
  const dir = temp('so-sync-');
  env.userData = temp('so-userdata-');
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
          fields: { role: { type: 'string', label: 'Role', default: '' }, ...fields }
        },
        {
          type: 'source.upsert',
          sourceId: 'people',
          name: 'People API',
          adapter: 'fixture',
          collectionId: 'team',
          config: { credentials: { token: { $secret: 'people-token' } } }
        }
      ] as EditOperation[]
    },
    { label: 'Add the team source' }
  );
  expect(r.error?.message).toBeUndefined();
  const secrets = createSecretStore(() => join(env.userData, 'source-secrets.json')).in(dir);
  await secrets.set(s.state.manifest.projectId, 'people-token', SECRET);
  pictures = { 'https://cdn.example/ana.png': await png(10), 'https://cdn.example/ben.png': await png(200) };
  // Another address for Ana's very picture.
  pictures['https://cdn.example/cy.png'] = pictures['https://cdn.example/ana.png'];
  const world = {
    records: [] as NormalizedRecord[],
    reads: 0,
    fetched: [] as string[],
    /** Addresses whose fetch fails in a way no picture's own failure does: a fetcher's error it never says. */
    broken: [] as string[],
    /** Addresses whose server answers 404 (#5636). */
    missing: [] as string[],
    gate: null as Promise<void> | null,
    importGate: null as Promise<void> | null,
    imports: 0,
    signedWith: [] as string[]
  };
  // The sync worker, run in this process by the code the real worker runs, with a reader of fixture records.
  const spawn = (): SyncHandle => {
    const e = new EventEmitter();
    return {
      postMessage: (m: SyncRequest) =>
        void runSync(m, {
          adapters: {
            fixture: {
              read: async (_config, given) => {
                world.reads++;
                world.signedWith.push(given['people-token']);
                if (world.gate) await world.gate;
                return structuredClone(world.records);
              }
            }
          },
          fetchImage: async (url) => {
            world.fetched.push(url);
            if (world.broken.includes(url)) throw new Error('404');
            if (world.missing.includes(url)) throw new PictureError('image', 'a picture could not be loaded (404)');
            return { bytes: new Uint8Array(pictures[url]), mime: 'image/png' };
          }
        }).then((reply: SyncReply) => e.emit('message', reply)),
      on: (ev: string, l: (x: never) => void) => (e.on(ev, l as (x: unknown) => void), undefined),
      kill: () => true
    } as unknown as SyncHandle;
  };
  const deps = {
    session: s,
    runner: createSyncRunner(spawn),
    secrets,
    // Its settings saved here (see source-connect.test.ts for settings changed outside the app).
    approvals: { approved: async () => true },
    current: () => true,
    spoolRoot: join(env.userData, 'source-sync'),
    importImage: async (
      img: { name: string; mime: string; ext: string; bytes: Uint8Array },
      known: Parameters<typeof importPackageImage>[2],
      createdAt: string
    ) => {
      world.imports++;
      if (world.importGate) await world.importGate;
      return importPackageImage(
        dir,
        { name: img.name, mime: img.mime, ext: img.ext, bytes: Buffer.from(img.bytes) },
        known,
        undefined,
        createdAt
      );
    }
  };
  return { dir, s, world, deps };
}

const person = (id: string, name: string, extra: Partial<NormalizedRecord> = {}): NormalizedRecord => ({
  externalId: id,
  title: name,
  publishedAt: '2026-02-01',
  values: { role: 'Maker' },
  featuredImage: { $image: { url: `https://cdn.example/${name.toLowerCase()}.png`, name } },
  ...extra
});
const entryFile = (dir: string, externalId: string) =>
  join(dir, 'siteorigin/collections/team/entries', `${syncedEntryId('people', externalId, () => false)}.json`);
const files = (root: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => join(d.parentPath, d.name));

describe('syncing a source into a project', () => {
  it('re-syncs in place: changed records keep their IDs, unchanged files are untouched, gone records are drafted, pictures come in once', async () => {
    const { dir, s, world, deps } = await setup();
    world.records = [person('1', 'Ana'), person('2', 'Ben'), person('3', 'Cy')];
    const first = await syncSource(deps, 'people');
    expect(first).toMatchObject({ ok: true, created: 3, updated: 0, unchanged: 0, images: 2 });
    // The worker signed in with the secret the source names, which the project never holds.
    expect(world.signedWith).toEqual([SECRET]);
    expect(world.fetched.sort()).toEqual(['https://cdn.example/ana.png', 'https://cdn.example/ben.png', 'https://cdn.example/cy.png']);
    // Two addresses of one picture are one library image.
    const entries = s.state.collections.team.entries;
    expect(entries[syncedEntryId('people', '3', () => false)].featuredImage).toBe(
      entries[syncedEntryId('people', '1', () => false)].featuredImage
    );
    const team = s.state.collections.team;
    expect(team.settings.sourceId).toBe('people');
    const ana = team.entries[syncedEntryId('people', '1', () => false)];
    expect(ana).toMatchObject({ title: 'Ana', draft: false, source: { sourceId: 'people', externalId: '1' } });
    const assets = Object.keys(s.state.assets.assets).length;
    expect(s.state.assets.assets[ana.featuredImage!]).toMatchObject({ kind: 'image', mime: 'image/png' });
    // A sync is no step of History.
    const history = s.historyInfo().entries.length;
    // The unchanged file, dated in the past, so a rewrite would show.
    const benFile = entryFile(dir, '2');
    const old = new Date('2020-01-01T00:00:00Z');
    utimesSync(benFile, old, old);
    const benText = readFileSync(benFile, 'utf8');
    world.fetched = [];
    // Ben's record as the source lists it this time: the same, its keys in another order.
    const ben = person('2', 'Ben');
    const reordered = Object.fromEntries(Object.entries(ben).reverse()) as unknown as NormalizedRecord;
    world.records = [person('1', 'Ana', { title: 'Ana Ruiz' }), reordered];
    const second = await syncSource(deps, 'people');
    expect(second).toMatchObject({ ok: true, created: 0, updated: 1, unchanged: 1, unpublished: 1, images: 0 });
    // The changed record's picture was fetched again and found in the library already; the unchanged one's never.
    expect(world.fetched).toEqual(['https://cdn.example/ana.png']);
    expect(Object.keys(s.state.assets.assets)).toHaveLength(assets);
    expect(readdirSync(join(dir, 'static/assets')).length).toBeGreaterThan(0);
    const on = (await readState(dir)).collections.team.entries;
    expect(on[syncedEntryId('people', '1', () => false)]).toMatchObject({ title: 'Ana Ruiz', featuredImage: ana.featuredImage });
    expect(readFileSync(benFile, 'utf8')).toBe(benText);
    expect(statSync(benFile).mtime.getTime()).toBe(old.getTime());
    expect(on[syncedEntryId('people', '3', () => false)]).toMatchObject({ title: 'Cy', draft: true });
    expect(s.historyInfo().entries.length).toBe(history);
    // Nothing changed at the source: nothing is written, and the project's revision stays where it was.
    const revision = s.revision;
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true, unchanged: 2, revision });
    expect(s.revision).toBe(revision);
    expect(readFileSync(benFile, 'utf8')).toBe(benText);
    expect(statSync(benFile).mtime.getTime()).toBe(old.getTime());
    // The secret is nowhere in the project.
    for (const f of files(dir))
      if (!f.endsWith('.png') && !f.endsWith('.webp') && !f.endsWith('.jpg')) expect(readFileSync(f, 'utf8')).not.toContain(SECRET);
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin/sources/people/source.json'), 'utf8')).config).toEqual({
      credentials: { token: { $secret: 'people-token' } }
    });
  });

  it('lists the collection in the order the source gives its records, and follows the source when only that order changes (#2245)', async () => {
    const { dir, s, world, deps } = await setup();
    world.records = [
      person('kattegat', 'Kattegat', { featuredImage: undefined }),
      person('skagerak', 'Skagerak', { featuredImage: undefined }),
      person('vatten', 'Vatten', { featuredImage: undefined })
    ].reverse();
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true, created: 3 });
    expect(orderedEntries(s.state.collections.team).map((e) => e.title)).toEqual(['Vatten', 'Skagerak', 'Kattegat']);
    const history = s.historyInfo().entries.length;
    const revision = s.revision;
    const file = entryFile(dir, 'vatten');
    const text = readFileSync(file, 'utf8');
    world.records = [
      person('skagerak', 'Skagerak', { featuredImage: undefined }),
      person('vatten', 'Vatten', { featuredImage: undefined }),
      person('kattegat', 'Kattegat', { featuredImage: undefined })
    ];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true, created: 0, updated: 0, unchanged: 3, reordered: true });
    expect(s.revision).toBeGreaterThan(revision);
    expect(orderedEntries(s.state.collections.team).map((e) => e.title)).toEqual(['Skagerak', 'Vatten', 'Kattegat']);
    expect(orderedEntries((await readState(dir)).collections.team).map((e) => e.title)).toEqual(['Skagerak', 'Vatten', 'Kattegat']);
    // Only the collection's order is written: no entry's file, and no step of History.
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(s.historyInfo().entries.length).toBe(history);
    // In that order already: nothing to write.
    const now = s.revision;
    const same = await syncSource(deps, 'people');
    expect(same).toMatchObject({ ok: true, unchanged: 3, revision: now });
    expect(same).not.toHaveProperty('reordered');
  });

  it('writes nothing when the project changed while the source was read, or the source sent back a secret', async () => {
    const { dir, s, world, deps } = await setup();
    world.records = [person('1', 'Ana')];
    let release!: () => void;
    world.gate = new Promise((r) => (release = r));
    const sync = syncSource(deps, 'people');
    await vi.waitFor(() => expect(world.reads).toBe(1));
    const edit = await s.apply({ operations: [{ type: 'site.update', description: 'Changed meanwhile' }] }, { label: 'Describe' });
    expect(edit.ok).toBe(true);
    release();
    await expect(sync).resolves.toMatchObject({ ok: false, code: 'stale' });
    expect(Object.keys(s.state.collections.team.entries)).toEqual([]);
    expect(s.state.collections.team.settings.sourceId).toBeUndefined();
    world.gate = null;
    world.records = [person('1', 'Ana', { excerpt: `Ana ${SECRET}` })];
    const echoed = await syncSource(deps, 'people');
    expect(echoed).toMatchObject({ ok: false, code: 'secret' });
    expect(echoed.ok === false && echoed.message).not.toContain(SECRET);
    expect(existsSync(join(dir, 'siteorigin/collections/team/entries'))).toBe(false);
    // A saved secret the source does not even name, echoed back, is refused too.
    const other = 'tok-unasked-99887766';
    await deps.secrets.set(s.state.manifest.projectId, 'unasked', other);
    world.records = [person('1', 'Ana', { excerpt: `Ana ${other}` })];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: false, code: 'secret' });
    // So is one a picture's address carries in its file name, which the library would name it by.
    world.records = [person('1', 'Ana', { featuredImage: { $image: { url: `https://cdn.example/${encodeURIComponent(other)}.png` } } })];
    pictures[`https://cdn.example/${encodeURIComponent(other)}.png`] = pictures['https://cdn.example/ana.png'];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: false, code: 'secret' });
    expect(Object.keys(s.state.assets.assets).some((id) => s.state.assets.assets[id].name.includes(other))).toBe(false);
    // Or one a title would become as an address: accents off, words hyphenated.
    await deps.secrets.set(s.state.manifest.projectId, 'slugged', 'example-token');
    world.records = [person('1', 'Ana', { title: 'Éxample Token' })];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: false, code: 'secret' });
    await deps.secrets.set(s.state.manifest.projectId, 'slugged', null);
    // Or one only a picture's bytes carry (a text chunk), which the library would keep as they are.
    pictures['https://cdn.example/inked.png'] = Buffer.concat([pictures['https://cdn.example/ana.png'], Buffer.from(SECRET)]);
    world.records = [person('1', 'Ana', { featuredImage: { $image: { url: 'https://cdn.example/inked.png' } } })];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: false, code: 'secret' });
    // A project closed meanwhile: nothing lands.
    world.records = [person('1', 'Ana')];
    await expect(syncSource({ ...deps, current: () => false }, 'people')).resolves.toMatchObject({ ok: false, code: 'closed' });
    expect(Object.keys(s.state.collections.team.entries)).toEqual([]);
    // A project changed while its pictures were being brought in: nothing lands, and the change stays.
    let let_go!: () => void;
    world.importGate = new Promise((r) => (let_go = r));
    const late = syncSource(deps, 'people');
    await vi.waitFor(() => expect(world.imports).toBeGreaterThan(0));
    await s.apply({ operations: [{ type: 'site.update', description: 'Changed again' }] }, { label: 'Describe' });
    let_go();
    world.importGate = null;
    await expect(late).resolves.toMatchObject({ ok: false, code: 'stale' });
    expect(s.state.site.description).toBe('Changed again');
    expect(Object.keys(s.state.collections.team.entries)).toEqual([]);
    expect(s.state.collections.team.settings.sourceId).toBeUndefined();
  });

  it('keeps its pictures in a spool, not its reply, reads each as it imports it, and leaves no spool behind (#1045)', async () => {
    const { s, world, deps } = await setup();
    const spools = () => (existsSync(deps.spoolRoot) ? readdirSync(deps.spoolRoot) : []);
    // A folder a sync left when the app stopped is taken away by the next one.
    mkdirSync(join(deps.spoolRoot, 'sync-left'), { recursive: true });
    writeFileSync(join(deps.spoolRoot, 'sync-left', spoolFile(0)), 'old');
    const replies: SyncResult[] = [];
    const runner: SyncRunner = {
      run: async (...a) => {
        const r = await deps.runner.run(...a);
        replies.push(r);
        return r;
      },
      runDraft: (...a) => deps.runner.runDraft(...a),
      stop: () => deps.runner.stop()
    };
    const imported: string[] = [];
    const importImage: typeof deps.importImage = async (img, known, at) => (imported.push(img.name), deps.importImage(img, known, at));
    // Listed in another order than the one the sync imports them in (by external ID).
    world.records = [person('2', 'Ben'), person('1', 'Ana')];
    expect(await syncSource({ ...deps, runner, importImage }, 'people')).toMatchObject({ ok: true, created: 2, images: 2 });
    // The reply said each picture's size and carried none of its bytes.
    expect(replies[0].images).toEqual([
      { key: 'url:https://cdn.example/ben.png', mime: 'image/png', ext: '.png', size: pictures['https://cdn.example/ben.png'].length },
      { key: 'url:https://cdn.example/ana.png', mime: 'image/png', ext: '.png', size: pictures['https://cdn.example/ana.png'].length }
    ]);
    // Fetched in the source's order, imported in the sync's, and each entry shows its own picture.
    expect(world.fetched).toEqual(['https://cdn.example/ben.png', 'https://cdn.example/ana.png']);
    expect(imported).toEqual(['Ana', 'Ben']);
    const entries = s.state.collections.team.entries;
    for (const [id, name] of [
      ['1', 'ana'],
      ['2', 'ben']
    ])
      expect(s.state.assets.assets[entries[syncedEntryId('people', id, () => false)].featuredImage!].hash).toBe(
        createHash('sha256').update(pictures[`https://cdn.example/${name}.png`]).digest('hex')
      );
    expect(spools()).toEqual([]);
  });

  it('imports nothing when a picture fails in a way no picture’s own failure does, however many came first, nor when its spooled file is not what was fetched (#1045)', async () => {
    const { dir, s, world, deps } = await setup();
    const spools = () => (existsSync(deps.spoolRoot) ? readdirSync(deps.spoolRoot) : []);
    const assets = () => (existsSync(join(dir, 'static/assets')) ? readdirSync(join(dir, 'static/assets')).sort() : []);
    const before = assets();
    const library = Object.keys(s.state.assets.assets).length;
    world.records = [person('1', 'Ana'), person('2', 'Ben'), person('3', 'Cy')];
    world.broken = ['https://cdn.example/cy.png'];
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: false, code: 'image' });
    // Two pictures fetched and kept before the third failed: none of them reached the library or the project's folder.
    expect(world.fetched).toEqual(['https://cdn.example/ana.png', 'https://cdn.example/ben.png', 'https://cdn.example/cy.png']);
    expect([world.imports, assets(), Object.keys(s.state.assets.assets).length, Object.keys(s.state.collections.team.entries)]).toEqual([
      0,
      before,
      library,
      []
    ]);
    expect(spools()).toEqual([]);
    world.broken = [];
    // A picture's file cut short, or put in place as a link to the very bytes, or missing, after the worker said what
    // it fetched: found before the first picture is imported, so none is.
    const outside = join(temp('so-outside-'), 'ben.png');
    writeFileSync(outside, pictures['https://cdn.example/ben.png']);
    const spoils = [(f: string) => truncateSync(f, 3), (f: string) => (rmSync(f), symlinkSync(outside, f)), (f: string) => rmSync(f)];
    for (const spoil of spoils) {
      const runner: SyncRunner = {
        run: async (name, req, opts) => {
          const r = await deps.runner.run(name, req, opts);
          spoil(join(req.spool!, spoolFile(1)));
          return r;
        },
        runDraft: (...a) => deps.runner.runDraft(...a),
        stop: () => deps.runner.stop()
      };
      const r = await syncSource({ ...deps, runner }, 'people');
      expect(r).toMatchObject({ ok: false, code: 'image' });
      expect(r.ok === false && r.message).toBe('“People API” was not synced: a picture could not be fetched.');
      expect([world.imports, assets(), Object.keys(s.state.assets.assets).length, Object.keys(s.state.collections.team.entries)]).toEqual([
        0,
        before,
        library,
        []
      ]);
      expect(spools()).toEqual([]);
    }
    // A reply that leaves out one of the pictures its records show.
    const short: SyncRunner = {
      run: async (...a) => {
        const r = await deps.runner.run(...a);
        r.images.pop();
        return r;
      },
      runDraft: (...a) => deps.runner.runDraft(...a),
      stop: () => deps.runner.stop()
    };
    expect(await syncSource({ ...deps, runner: short }, 'people')).toMatchObject({ ok: false, code: 'image' });
    expect(world.imports).toBe(0);
    // A file lost once importing has begun, and a picture the library cannot take in.
    let read: string | undefined;
    const losing: SyncRunner = {
      run: async (name, req, opts) => ((read = req.spool), deps.runner.run(name, req, opts)),
      runDraft: (...a) => deps.runner.runDraft(...a),
      stop: () => deps.runner.stop()
    };
    const lost = await syncSource(
      { ...deps, runner: losing, importImage: async (...a) => (rmSync(join(read!, spoolFile(1))), deps.importImage(...a)) },
      'people'
    );
    expect(lost).toEqual({ ok: false, code: 'image', message: '“People API” was not synced: a picture could not be fetched.' });
    // The first picture was imported, so the check before importing had passed: reading the second is what failed.
    expect(world.imports).toBe(1);
    const undecodable = await syncSource(
      {
        ...deps,
        importImage: async () => {
          throw new Error('Unsupported image.');
        }
      },
      'people'
    );
    expect(undecodable).toEqual({
      ok: false,
      code: 'image',
      message: '“People API” was not synced: a picture could not be fetched (Unsupported image).'
    });
    expect(Object.keys(s.state.collections.team.entries)).toEqual([]);
    expect(spools()).toEqual([]);
    // Closed, or changed under it, while its pictures were being brought in: no spool is left either.
    await expect(syncSource({ ...deps, current: () => false }, 'people')).resolves.toMatchObject({ ok: false, code: 'closed' });
    expect(spools()).toEqual([]);
    let let_go!: () => void;
    world.importGate = new Promise((r) => (let_go = r));
    const imports = world.imports;
    const late = syncSource(deps, 'people');
    await vi.waitFor(() => expect(world.imports).toBeGreaterThan(imports));
    await s.apply({ operations: [{ type: 'site.update', description: 'Changed meanwhile' }] }, { label: 'Describe' });
    let_go();
    world.importGate = null;
    await expect(late).resolves.toMatchObject({ ok: false, code: 'stale' });
    expect(spools()).toEqual([]);
  });

  it('lands every record when a picture will not load, without it, names the records that lost one, and tries it again on the next sync (#5636)', async () => {
    const { dir, s, world, deps } = await setup({
      photo: { type: 'image', label: 'Photo', default: { assetId: null, alt: '' } },
      gallery: {
        type: 'list',
        label: 'Gallery',
        itemLabel: 'Picture',
        fields: {
          pic: { type: 'image', label: 'Picture', default: { assetId: null, alt: '' } },
          caption: { type: 'string', label: 'Caption', default: '' }
        }
      },
      // A row of this one is nothing without its picture.
      shots: {
        type: 'list',
        label: 'Shots',
        itemLabel: 'Shot',
        fields: { pic: { type: 'image', label: 'Picture', default: { assetId: null, alt: '' }, required: true } }
      }
    });
    const spools = () => (existsSync(deps.spoolRoot) ? readdirSync(deps.spoolRoot) : []);
    const ana = { $image: { url: 'https://cdn.example/ana.png', name: 'Ana' } };
    const entry = (id: string) => s.state.collections.team.entries[syncedEntryId('people', id, () => false)];
    world.records = [person('1', 'Ana')];
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, created: 1, images: 1 });
    const anaPicture = entry('1').featuredImage!;
    const anaFile = entryFile(dir, '1');
    const old = new Date('2020-01-01T00:00:00Z');
    utimesSync(anaFile, old, old);

    // Ana's picture now answers 404. Bo shows it as his featured picture, his photo, a gallery cell, a shot and a block
    // of his text, and is listed before Ben, whose own picture loads: Bo lands without it, Ben with his, Ana as she was.
    world.missing = ['https://cdn.example/ana.png'];
    world.fetched = [];
    const bo = person('2', 'Bo', {
      featuredImage: { $image: { ...ana.$image, alt: 'Ana in the beds' } },
      values: {
        role: 'Grower',
        photo: ana,
        gallery: [
          { id: 'r1', pic: ana, caption: 'The beds' },
          { id: 'r2', caption: 'No picture' }
        ],
        shots: [
          { id: 's1', pic: ana },
          { id: 's2', pic: { $image: { url: 'https://cdn.example/ben.png', name: 'Ben' } } }
        ]
      },
      body: [
        { type: 'p', spans: [{ text: 'Before.' }] },
        { type: 'image', assetId: '$image:https://cdn.example/ana.png', alt: 'The beds' },
        { type: 'p', spans: [{ text: 'After.' }] }
      ] as NormalizedRecord['body']
    });
    world.records = [person('1', 'Ana'), bo, person('3', 'Ben')];
    const partial = await syncSource(deps, 'people');
    expect(partial).toMatchObject({
      ok: true,
      created: 2,
      updated: 0,
      unchanged: 1,
      images: 1,
      missingPictures: { count: 1, records: 1, titles: ['Bo'] }
    });
    // Only the changed records' pictures were asked for, Bo's first.
    expect(world.fetched).toEqual(['https://cdn.example/ana.png', 'https://cdn.example/ben.png']);
    expect(entry('1').featuredImage).toBe(anaPicture);
    expect(statSync(anaFile).mtime.getTime()).toBe(old.getTime());
    const left = entry('2');
    expect(left).toMatchObject({ title: 'Bo', values: { role: 'Grower' } });
    expect(left.featuredImage).toBeUndefined();
    expect(left.featuredImageAlt).toBeUndefined();
    // No picture, never the field's default, which could be another.
    expect(left.values?.photo).toEqual({ assetId: null, alt: '' });
    expect(left.values?.gallery).toEqual([
      { id: 'r1', pic: { assetId: null, alt: '' }, caption: 'The beds' },
      { id: 'r2', pic: { assetId: null, alt: '' }, caption: 'No picture' }
    ]);
    const benPicture = entry('3').featuredImage!;
    expect(left.values?.shots).toEqual([{ id: 's2', pic: { assetId: benPicture, alt: '' } }]);
    expect(left.body).toEqual([
      { type: 'p', spans: [{ text: 'Before.' }] },
      { type: 'p', spans: [{ text: 'After.' }] }
    ]);
    expect(left.source?.contentHash).toMatch(/^incomplete:[0-9a-f]{16}:sha256:/);
    // The entry itself says it was synced without its picture (#6238), for the collection's note and list to read after
    // the notification has gone; Ana's and Ben's, written whole, do not.
    const team = () => s.state.collections.team;
    expect(syncedWithoutPicture(team(), left)).toBe(true);
    expect(syncedWithoutPicture(team(), entry('1'))).toBe(false);
    expect(syncedWithoutPicture(team(), entry('3'))).toBe(false);
    expect(s.state.assets.assets[benPicture].hash).toBe(createHash('sha256').update(pictures['https://cdn.example/ben.png']).digest('hex'));
    expect(spools()).toEqual([]);

    // Synced again while it still answers 404: Bo is tried again, every picture he shows, and said again, but his entry
    // is as the sync would write it, so nothing is written; Ana and Ben are left alone.
    world.fetched = [];
    const unwritten = s.revision;
    expect(await syncSource(deps, 'people')).toMatchObject({
      ok: true,
      created: 0,
      updated: 0,
      unchanged: 3,
      images: 0,
      missingPictures: { count: 1, records: 1, titles: ['Bo'] }
    });
    expect(world.fetched).toEqual(['https://cdn.example/ana.png', 'https://cdn.example/ben.png']);
    expect(s.revision).toBe(unwritten);
    // Still marked while it is still left out, though the sync changed nothing (#6238).
    expect(syncedWithoutPicture(team(), entry('2'))).toBe(true);

    // Once it loads, Bo is written whole, his pictures the library's own, and stamped as his record is.
    world.missing = [];
    const whole = await syncSource(deps, 'people');
    expect(whole).toMatchObject({ ok: true, created: 0, updated: 1, unchanged: 2, images: 0 });
    expect(whole).not.toHaveProperty('missingPictures');
    const back = entry('2');
    // Written whole once it loads: no longer marked (#6238).
    expect(syncedWithoutPicture(team(), back)).toBe(false);
    expect(back).toMatchObject({
      featuredImage: anaPicture,
      featuredImageAlt: 'Ana in the beds',
      values: { photo: { assetId: anaPicture } }
    });
    expect((back.values!.gallery as unknown as Array<{ pic: unknown }>)[0].pic).toEqual({ assetId: anaPicture, alt: '' });
    expect(back.values?.shots).toEqual([
      { id: 's1', pic: { assetId: anaPicture, alt: '' } },
      { id: 's2', pic: { assetId: benPicture, alt: '' } }
    ]);
    expect(back.body?.[1]).toMatchObject({ type: 'image', assetId: anaPicture, alt: 'The beds' });
    expect(back.source?.contentHash).toMatch(/^sha256:/);
    world.fetched = [];
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, updated: 0, unchanged: 3, images: 0 });
    expect(world.fetched).toEqual([]);
  });

  it('lands nothing, no library record and no entry, when its records cannot be written', async () => {
    const { s, world, deps } = await setup();
    const assets = Object.keys(s.state.assets.assets).length;
    world.records = [person('1', 'Ana', { values: { nope: 'x' } })];
    const r = await syncSource(deps, 'people');
    expect(r).toMatchObject({ ok: false });
    expect(r.ok === false && r.message).toMatch(/no field "nope"/);
    // Found before any picture is brought into the library (#678): its file is never written.
    expect(r).toMatchObject({ code: 'invalid' });
    expect(world.imports).toBe(0);
    expect(Object.keys(s.state.assets.assets)).toHaveLength(assets);
    expect(Object.keys(s.state.collections.team.entries)).toEqual([]);
    expect(s.state.collections.team.settings.sourceId).toBeUndefined();
  });

  it('never lets an undo take away a picture a synced entry found in the library', async () => {
    const { dir, s, world, deps } = await setup();
    // The author adds Ana's picture by hand first; the sync then finds the same bytes in the library.
    const { record } = await importPackageImage(
      dir,
      { name: 'Ana', mime: 'image/png', ext: '.png', bytes: await png(10) },
      Object.values(s.state.assets.assets)
    );
    const added = await s.apply({ operations: [{ type: 'asset.add', asset: record }] }, { label: 'Add Ana' });
    expect(added.ok).toBe(true);
    world.records = [person('1', 'Ana')];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true, created: 1, images: 0 });
    expect(s.state.collections.team.entries[syncedEntryId('people', '1', () => false)].featuredImage).toBe(record.id);
    const undo = await s.undo();
    expect(undo.ok).toBe(false);
    expect(undo.error?.message).toMatch(/“Ana” in the Team collection uses/);
    expect(s.state.assets.assets[record.id]).toBeDefined();
  });

  it('takes a removed field’s values from its synced entries, gives them back with Undo, and leaves the next sync nothing to put back (#2246)', async () => {
    const { s, world, deps } = await setup();
    const ana = syncedEntryId('people', '1', () => false);
    world.records = [person('1', 'Ana'), person('2', 'Ben')];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true, created: 2 });
    const synced = structuredClone(s.state.collections.team.entries);
    expect(synced[ana].values).toEqual({ role: 'Maker' });
    // As Collection settings saves it, once the author agrees to remove what the entries hold.
    const removed = await s.apply(
      { operations: [{ type: 'collection.update', collectionId: 'team', fields: {} }] },
      { label: 'Remove Role' }
    );
    expect(removed.error?.message).toBeUndefined();
    expect(s.state.collections.team.settings.sourceId).toBe('people');
    expect(s.state.collections.team.entries[ana]).toMatchObject({ values: {}, source: synced[ana].source });
    expect((await readState(s.dir)).collections.team.entries[ana].values).toEqual({});
    const undo = await s.undo();
    expect(undo.error?.message).toBeUndefined();
    expect(s.state.collections.team.entries).toEqual(synced);
    expect(s.state.collections.team.settings.fields).toHaveProperty('role');
    const redo = await s.redo();
    expect(redo.error?.message).toBeUndefined();
    expect(s.state.collections.team.entries[ana].values).toEqual({});
    // The source's records as they were: nothing to write.
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true, created: 0, updated: 0 });
    expect(s.state.collections.team.entries[ana].values).toEqual({});
  });

  it('takes back a restored version’s synced entries with Undo, and puts them back with Redo (#1474)', async () => {
    const { s, world, deps } = await setup();
    const ana = syncedEntryId('people', '1', () => false);
    const cy = syncedEntryId('people', '3', () => false);
    world.records = [person('1', 'Ana'), person('2', 'Ben')];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true, created: 2 });
    const saved = await s.saveVersion('Winter register');
    expect(saved.ok).toBe(true);
    const was = s.state.collections.team.entries[ana].slug;
    world.records = [person('1', 'Ana', { title: 'Ana Ruiz', slug: 'ana-ruiz' }), person('2', 'Ben'), person('3', 'Cy')];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true, updated: 1, created: 1 });
    const synced = structuredClone(s.state.collections.team.entries);
    expect(synced[ana].slug).toBe('ana-ruiz');
    const review = await s.reviewVersion(saved.id!);
    expect(review.review?.problem).toBeUndefined();
    const restored = await s.restoreVersion(saved.id!, review.review!.revision);
    expect(restored.ok).toBe(true);
    const older = structuredClone(s.state.collections.team.entries);
    expect(older[ana]).toMatchObject({ title: 'Ana', slug: was });
    expect(older[cy]).toBeUndefined();
    // The one step the review and the restore's notice offer to take it back, as the notice's Undo asks for it.
    const undo = await s.undoEntry(restored.entryId!);
    expect(undo.error?.message).toBeUndefined();
    expect(s.state.collections.team.entries).toEqual(synced);
    expect((await readState(s.dir)).collections.team.entries[ana].title).toBe('Ana Ruiz');
    const redo = await s.redo();
    expect(redo.error?.message).toBeUndefined();
    expect(s.state.collections.team.entries).toEqual(older);
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.collections.team.entries[cy]).toMatchObject({ title: 'Cy' });
  });

  it('never lets an undo of a restore leave a synced collection holding an entry another source wrote (#1474)', async () => {
    const { s, world, deps } = await setup();
    world.records = [person('1', 'Ana')];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true, created: 1 });
    const saved = await s.saveVersion('People');
    expect(saved.ok).toBe(true);
    // The collection moves to another source: detached, emptied, and synced from that one instead.
    const moved = await s.apply(
      {
        operations: [
          { type: 'collection.update', collectionId: 'team', sourceId: null },
          { type: 'entry.remove', collectionId: 'team', entryId: syncedEntryId('people', '1', () => false) },
          { type: 'source.remove', sourceId: 'people' },
          {
            type: 'source.upsert',
            sourceId: 'crew',
            name: 'Crew API',
            adapter: 'fixture',
            collectionId: 'team',
            config: { credentials: { token: { $secret: 'people-token' } } }
          }
        ] as EditOperation[]
      },
      { label: 'Move to Crew' }
    );
    expect(moved.error?.message).toBeUndefined();
    world.records = [person('9', 'Ben')];
    await expect(syncSource(deps, 'crew')).resolves.toMatchObject({ ok: true, created: 1 });
    const review = await s.reviewVersion(saved.id!);
    const restored = await s.restoreVersion(saved.id!, review.review!.revision);
    expect(restored.ok).toBe(true);
    expect(s.state.collections.team.settings.sourceId).toBe('people');
    // The source it went back to adds a record, which no step of History names.
    world.records = [person('1', 'Ana'), person('2', 'Cy')];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true, created: 1 });
    const kept = structuredClone(s.state.collections.team);
    const undo = await s.undoEntry(restored.entryId!);
    expect(undo.ok).toBe(false);
    // The sync wrote the collection's order with Cy in it (#2245), so the collection the restore wrote has changed since;
    // were it not, the undo would still be refused for leaving Cy (foreignSyncedEntry, the next test).
    expect(undo.error?.message).toMatch(/team\/collection\.json has changed since/);
    expect(s.state.collections.team).toEqual(kept);
  });

  it('finds a synced collection an undo of a restore would leave as its next sync could not read it (#1474)', async () => {
    const { s, world, deps } = await setup();
    world.records = [person('1', 'Ana')];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true, created: 1 });
    expect(foreignSyncedEntry(s.state, ['team'])).toBeNull();
    const ana = s.state.collections.team.entries[syncedEntryId('people', '1', () => false)];
    const withEntry = (e: typeof ana) => ({
      ...s.state,
      collections: {
        ...s.state.collections,
        team: { ...s.state.collections.team, entries: { ...s.state.collections.team.entries, [e.id]: e } }
      }
    });
    // The same record under a second ID (one synced since, where the first ID was taken).
    expect(foreignSyncedEntry(withEntry({ ...ana, id: 'en_0000000000000002' }), ['team'])).toMatch(
      /two entries of the Team collection from the same record/
    );
    expect(foreignSyncedEntry(withEntry({ ...ana, id: 'en_0000000000000003', source: { sourceId: 'people' } as never }), ['team'])).toMatch(
      /would leave “Ana”/
    );
    // Only the collections it is asked about.
    expect(foreignSyncedEntry(withEntry({ ...ana, id: 'en_0000000000000002' }), [])).toBeNull();
  });

  it('waits for an entry added on disk before a batch detaches the collection and gives one of its entries a title that moves it (#6936)', async () => {
    const { dir, s, world, deps } = await setup();
    world.records = [person('1', 'Ana')];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true, created: 1 });
    const id = syncedEntryId('people', '1', () => false);
    const ana = s.state.collections.team.entries[id];
    // Added on disk, not yet loaded, at the address Ana's new title would give her.
    const late = { ...ana, id: 'en_late000000001', slug: 'late', title: 'Late', source: undefined, values: { role: '' } };
    delete late.featuredImage;
    writeFileSync(join(dir, 'siteorigin/collections/team/entries/en_late000000001.json'), JSON.stringify(late));
    const r = await s.apply(
      {
        operations: [
          { type: 'collection.update', collectionId: 'team', sourceId: null },
          { type: 'entry.update', collectionId: 'team', entryId: id, title: 'Late' }
        ] as EditOperation[]
      },
      { label: 'Detach and rename' }
    );
    expect(r.error?.code).toBe('CONFLICT');
    expect(s.state.collections.team.entries[id].slug).toBe(ana.slug);
  });

  it('refuses a sync whose secret is not saved, before anything is read', async () => {
    const { s, world, deps } = await setup();
    await deps.secrets.set(s.state.manifest.projectId, 'people-token', null);
    const r = await syncSource(deps, 'people');
    expect(r).toMatchObject({ ok: false, code: 'secrets' });
    expect(world.reads).toBe(0);
  });
});

describe('a source’s settings in the project', () => {
  it('are changed only in the editor, kept while a collection syncs from them, and undone like any edit', async () => {
    const { dir, s, world, deps } = await setup();
    for (const op of [
      { type: 'source.remove', sourceId: 'people' },
      { type: 'source.upsert', sourceId: 'people', name: 'Renamed by the AI', adapter: 'fixture', collectionId: 'team', config: {} }
    ] as EditOperation[]) {
      const ai = await s.apply({ operations: [op] }, { label: 'Change', source: 'ai' });
      expect(ai.error?.code, op.type).toBe('SCOPE_MISMATCH');
    }
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin/sources/people/source.json'), 'utf8')).name).toBe('People API');
    // Nor may an edit pass the sync's grant to write a collection, synced or not.
    const local = await s.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'news', name: 'News', route: '/news/' },
          { type: 'entry.create', collectionId: 'news', entryId: 'en_news1', title: 'Hello' }
        ] as EditOperation[]
      },
      { label: 'News' }
    );
    expect(local.ok).toBe(true);
    const granted = await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'news', entryId: 'en_news1', title: 'Rewritten' }] },
      { label: 'Sync', source: 'system', history: false, sourceSync: { sourceId: 'people', collectionId: 'team', provenance: {} } }
    );
    expect(granted.error?.code).toBe('SCOPE_MISMATCH');
    expect(s.state.collections.news.entries.en_news1.title).toBe('Hello');
    world.records = [person('1', 'Ana')];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true });
    const attached = await s.apply({ operations: [{ type: 'source.remove', sourceId: 'people' }] }, { label: 'Remove' });
    expect(attached.error?.message).toMatch(/Detach it from the source first/);
    // Detached, its entries stay as local ones, and the source can go.
    const gone = await s.apply(
      {
        operations: [
          { type: 'collection.update', collectionId: 'team', sourceId: null },
          { type: 'source.remove', sourceId: 'people' }
        ]
      },
      { label: 'Detach and remove' }
    );
    expect(gone.error?.message).toBeUndefined();
    expect(existsSync(join(dir, 'siteorigin/sources/people'))).toBe(false);
    expect(Object.keys(s.state.collections.team.entries)).toHaveLength(1);
    await s.undo();
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin/sources/people/source.json'), 'utf8')).name).toBe('People API');
    // A credential given as a value, under any name, is never saved, and never repeated.
    for (const credentials of [{ token: SECRET }, { [SECRET.replace(/-/g, '_')]: { $secret: 'people-token', extra: SECRET } }]) {
      const leaked = await s.apply(
        {
          operations: [
            {
              type: 'source.upsert',
              sourceId: 'people',
              name: 'People API',
              adapter: 'fixture',
              collectionId: 'team',
              config: { credentials: credentials as never }
            }
          ]
        },
        { label: 'Change' }
      );
      expect(leaked.error?.code).toBe('INVALID_ARGUMENT');
      expect(JSON.stringify(leaked.error)).not.toContain(SECRET);
      expect(JSON.stringify(leaked.error)).not.toContain(SECRET.replace(/-/g, '_'));
    }
    expect(readFileSync(join(dir, 'siteorigin/sources/people/source.json'), 'utf8')).not.toContain(SECRET);
  });

  it('are never taken away by an undo while a collection syncs from them', async () => {
    const { s, world, deps } = await setup();
    // A second source, added on its own, synced into a collection of its own.
    const made = await s.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'crew', name: 'Crew', kind: 'structured', pages: { detail: false, archive: false } }
        ] as EditOperation[]
      },
      { label: 'Crew' }
    );
    expect(made.ok).toBe(true);
    const added = await s.apply(
      {
        operations: [
          {
            type: 'source.upsert',
            sourceId: 'crew-api',
            name: 'Crew API',
            adapter: 'fixture',
            collectionId: 'crew',
            config: { credentials: { token: { $secret: 'people-token' } } }
          }
        ]
      },
      { label: 'Add Crew API' }
    );
    expect(added.ok).toBe(true);
    world.records = [person('1', 'Ana', { values: {} })];
    await expect(syncSource(deps, 'crew-api')).resolves.toMatchObject({ ok: true, created: 1 });
    const undo = await s.undo();
    expect(undo.ok).toBe(false);
    expect(undo.error?.message).toMatch(/sources inconsistent/);
    expect(s.state.sources?.['crew-api']).toBeDefined();
  });

  it('keep a sync out of the step a coalesced edit merges into', async () => {
    const { s, world, deps } = await setup();
    const rename = (name: string) =>
      s.apply({ operations: [{ type: 'collection.update', collectionId: 'team', name }] }, { label: 'Rename', coalesceKey: 'rename-team' });
    expect((await rename('Team A')).ok).toBe(true);
    world.records = [person('1', 'Ana')];
    await expect(syncSource(deps, 'people')).resolves.toMatchObject({ ok: true });
    expect((await rename('Team B')).ok).toBe(true);
    const steps = s.historyInfo().entries.length;
    // Its own step: undoing it takes back the second rename, and leaves the sync's attachment.
    await s.undo();
    expect(s.historyInfo().entries.filter((e) => e.applied)).toHaveLength(steps - 1);
    expect(s.state.collections.team.settings).toMatchObject({ name: 'Team A', sourceId: 'people' });
  });

  it('stop the project opening when one holds a credential, without repeating it', async () => {
    const { dir, s } = await setup();
    await s.close();
    const file = join(dir, 'siteorigin/sources/people/source.json');
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...doc, config: { credentials: { token: SECRET } } }));
    const read = await readState(dir).catch((e: Error) => e);
    expect(read).toBeInstanceOf(ProjectFormatError);
    expect((read as Error).message).toMatch(
      /siteorigin\/sources\/people\/source\.json cannot be used: one of its credentials holds a value/
    );
    // Nor is the name of the slot it was written under repeated, which may itself be the credential.
    writeFileSync(file, JSON.stringify({ ...doc, config: { credentials: { [SECRET.replace(/-/g, '_')]: SECRET } } }));
    expect(((await readState(dir).catch((e: Error) => e)) as Error).message).not.toContain(SECRET.replace(/-/g, '_'));
    expect((read as Error).message).not.toContain(SECRET);
    // A credential under a setting no source takes yet is refused too.
    writeFileSync(file, JSON.stringify({ ...doc, config: { apiKey: SECRET } }));
    const unknown = await readState(dir).catch((e: Error) => e);
    expect(unknown).toBeInstanceOf(ProjectFormatError);
    expect((unknown as Error).message).not.toContain(SECRET);
    writeFileSync(file, `{"id": "people", "token": "${SECRET}"`);
    const broken = await readState(dir).catch((e: Error) => e);
    expect((broken as Error).message).toBe('Could not read siteorigin/sources/people/source.json: it is not valid JSON.');
  });

  it('go out with an exported project as the project holds them, and no credential file goes with them', async () => {
    const { dir, s } = await setup();
    // A refused hand edit still on disk, a copy an editor left, and credential files that should never be there.
    const file = join(dir, 'siteorigin/sources/people/source.json');
    writeFileSync(file, JSON.stringify({ id: 'people', token: SECRET }));
    writeFileSync(`${file}.bak`, SECRET);
    writeFileSync(join(dir, 'source-secrets.json'), SECRET);
    mkdirSync(join(dir, 'static/deep'), { recursive: true });
    writeFileSync(join(dir, 'static/deep/source-secrets.json~'), SECRET);
    writeFileSync(join(dir, 'static/deep/api-keys.json'), SECRET);
    writeFileSync(join(dir, 'static/deep/.API-KEYS.json.swp'), SECRET);
    writeFileSync(join(dir, 'static/deep/api-keys (1).json'), SECRET);
    writeFileSync(join(dir, 'static/deep/source-secrets copy.json'), SECRET);
    // An export stops rather than carry a source's settings other than the project holds them.
    expect(await exportedSourcesProblem(dir, s.state, [SECRET])).toMatch(/source\.json was changed outside SiteOrigin Studio/);
    const dest = join(temp('so-export-'), 'project');
    await copyProjectSource(dir, dest);
    await writeExportedSources(dest, s.state, { keep: true });
    for (const f of files(dest)) expect(readFileSync(f).includes(Buffer.from(SECRET)), relative(dest, f)).toBe(false);
    expect(readdirSync(join(dest, 'siteorigin/sources/people'))).toEqual(['source.json']);
    expect(JSON.parse(readFileSync(join(dest, 'siteorigin/sources/people/source.json'), 'utf8'))).toEqual(s.state.sources!.people);
    expect(inProjectSource(dir, join(dir, 'static/deep/source-secrets.json~'))).toBe(false);
    expect(inProjectSource(dir, join(dir, 'static/deep/.API-KEYS.json.swp'))).toBe(false);
    // A library image named after them is no credential file; every copy's spelling of one is, at once whatever its name.
    writeFileSync(join(dir, 'static/deep/api-keys-guide-1a2b3c4d.png'), 'png');
    expect(inProjectSource(dir, join(dir, 'static/deep/api-keys-guide-1a2b3c4d.png'))).toBe(true);
    for (const name of ['source-secrets (copy).json', 'Copy of api-keys.json', 'api-keys copy 2.json', '#source-secrets.json#'])
      expect(isPrivateFileName(name), name).toBe(true);
    for (const name of ['api-keys.jsonc', 'api-keys.json-diagram.png', 'api-keys-guide.json'])
      expect(isPrivateFileName(name), name).toBe(false);
    const started = Date.now();
    expect(isPrivateFileName(`api-keys${'1'.repeat(20000)}.png`)).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
    // Put back as the project holds them, however laid out, the settings go out; holding a saved secret in their name,
    // they do not.
    writeFileSync(file, JSON.stringify(JSON.parse(readFileSync(join(dest, 'siteorigin/sources/people/source.json'), 'utf8'))));
    expect(await exportedSourcesProblem(dir, s.state, [SECRET])).toBeNull();
    expect(await exportedSourcesProblem(dir, s.state, ['People API'])).toMatch(/hold one of your secrets/);
    // Nor does a pipe where the settings should be hold the check up.
    if (process.platform !== 'win32') {
      rmSync(file);
      execFileSync('mkfifo', [file]);
      expect(await exportedSourcesProblem(dir, s.state, [])).toMatch(/changed outside SiteOrigin Studio/);
    }
    // A website build carries no source at all.
    await writeExportedSources(dest, s.state, { keep: false });
    expect(existsSync(join(dest, 'siteorigin/sources'))).toBe(false);
  });
});

describe('syncing a Notion data source into a project (#5367)', () => {
  it('keeps every entry as it was when a later page of its pages will not load, then syncs on when it does', async () => {
    const { createServer } = await import('node:http');
    const { ADAPTERS } = await import('../../src/main/sources/adapters');
    const token = 'ntn_0a1b2c3d4e5f6a7b8c9d';
    const id = '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';
    const notionPage = (n: number, title: string, role: string) => ({
      object: 'page',
      id: `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`,
      created_time: '2026-03-01T09:00:00.000Z',
      last_edited_time: '2026-03-02T09:00:00.000Z',
      properties: {
        Name: { type: 'title', title: [{ plain_text: title }] },
        Role: { type: 'select', select: { name: role } }
      }
    });
    const world = {
      pages: [notionPage(1, 'Ana', 'Architect'), notionPage(2, 'Ben', 'Builder'), notionPage(3, 'Cy', 'Curator')],
      failLater: false,
      asked: 0
    };
    const api = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        world.asked++;
        const start = (JSON.parse(body || '{}') as { start_cursor?: string }).start_cursor;
        const ok = req.headers.authorization === `Bearer ${token}`;
        if (!ok || (start && world.failLater)) {
          res.writeHead(ok ? 503 : 401, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ object: 'error', code: ok ? 'service_unavailable' : 'unauthorized', message: '' }));
        }
        const at = start ? 2 : 0;
        const results = world.pages.slice(at, at + 2);
        const more = at + 2 < world.pages.length;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', results, next_cursor: more ? 'cur-2' : null, has_more: more }));
      });
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    open.push({ close: () => new Promise((r) => (api.closeAllConnections(), api.close(r))) });
    const addr = api.address();
    const origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    const dir = temp('so-sync-notion-');
    env.userData = temp('so-userdata-');
    const s = await ProjectSession.create(dir, createStarterState('business', 'Sync', false));
    open.push(s);
    const made = await s.apply(
      {
        operations: [
          {
            type: 'collection.create',
            collectionId: 'team',
            name: 'Team',
            kind: 'structured',
            pages: { detail: true, archive: false },
            route: '/team/',
            fields: { role: { type: 'string', label: 'Role', default: '' } }
          },
          {
            type: 'source.upsert',
            sourceId: 'people',
            name: 'Team in Notion',
            adapter: 'notion',
            collectionId: 'team',
            config: { dataSourceId: id, credentials: { token: { $secret: 'notion-token' } } },
            mapping: { values: { role: 'properties.Role' } }
          }
        ] as EditOperation[]
      },
      { label: 'Add the Notion source' }
    );
    expect(made.error?.message).toBeUndefined();
    const secrets = createSecretStore(() => join(env.userData, 'source-secrets.json')).in(dir);
    await secrets.set(s.state.manifest.projectId, 'notion-token', token);
    const spawn = (): SyncHandle => {
      const e = new EventEmitter();
      return {
        postMessage: (m: SyncRequest) =>
          void runSync(m, {
            adapters: ADAPTERS,
            env: { endpoints: { notion: origin } },
            fetchImage: async () => {
              throw new Error('no picture is fetched here');
            }
          }).then((reply: SyncReply) => e.emit('message', reply)),
        on: (ev: string, l: (x: never) => void) => (e.on(ev, l as (x: unknown) => void), undefined),
        kill: () => true
      } as unknown as SyncHandle;
    };
    const deps = {
      session: s,
      runner: createSyncRunner(spawn),
      secrets,
      approvals: { approved: async () => true },
      current: () => true,
      spoolRoot: join(env.userData, 'source-sync'),
      importImage: async () => {
        throw new Error('no picture is imported here');
      }
    };

    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, created: 3 });
    const titles = () => orderedEntries(s.state.collections.team).map((e) => [e.source?.externalId, e.title, e.draft, e.values?.role]);
    const pid = (n: number) => `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`;
    expect(titles()).toEqual([
      [pid(1), 'Ana', false, 'Architect'],
      [pid(2), 'Ben', false, 'Builder'],
      [pid(3), 'Cy', false, 'Curator']
    ]);
    const before = structuredClone(s.state.collections.team.entries);
    const revision = s.revision;
    const files = readdirSync(join(dir, 'siteorigin/collections/team/entries')).map((f) =>
      readFileSync(join(dir, 'siteorigin/collections/team/entries', f), 'utf8')
    );

    // Ana renamed on the first page, and the page after it will not load: nothing lands, and Cy, on that page, is never
    // taken for gone.
    world.pages[0] = notionPage(1, 'Ana Ruiz', 'Lead architect');
    world.failLater = true;
    world.asked = 0;
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: false, code: 'network' });
    expect(world.asked).toBe(2);
    expect(s.state.collections.team.entries).toEqual(before);
    expect(s.revision).toBe(revision);
    expect(
      readdirSync(join(dir, 'siteorigin/collections/team/entries')).map((f) =>
        readFileSync(join(dir, 'siteorigin/collections/team/entries', f), 'utf8')
      )
    ).toEqual(files);

    // Loaded again, the whole read lands.
    world.failLater = false;
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, updated: 1, unchanged: 2 });
    expect(titles()).toEqual([
      [pid(1), 'Ana Ruiz', false, 'Lead architect'],
      [pid(2), 'Ben', false, 'Builder'],
      [pid(3), 'Cy', false, 'Curator']
    ]);
  });

  it('keeps every entry’s text as it was when a block of a later page’s text will not load, then syncs the new text (#5368)', async () => {
    const { createServer } = await import('node:http');
    const { ADAPTERS } = await import('../../src/main/sources/adapters');
    const token = 'ntn_0a1b2c3d4e5f6a7b8c9d';
    const id = '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';
    const pid = (n: number) => `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`;
    const words = (text: string) => ({ rich_text: [{ type: 'text', text: { content: text, link: null }, plain_text: text }] });
    const block = (blockId: string, type: string, text: string, hasChildren = false) => ({
      object: 'block',
      id: blockId,
      type,
      has_children: hasChildren,
      [type]: words(text)
    });
    const world = {
      pages: [1, 2].map((n) => ({
        object: 'page',
        id: pid(n),
        created_time: `2026-03-0${n}T09:00:00.000Z`,
        last_edited_time: '2026-03-02T09:00:00.000Z',
        properties: { Name: { type: 'title', title: [{ plain_text: n === 1 ? 'Ana' : 'Ben' }] } }
      })),
      children: {
        [pid(1)]: [block('a-1', 'paragraph', 'Ana designs houses.')],
        [pid(2)]: [block('b-1', 'bulleted_list_item', 'Ben builds', true)],
        'b-1': [block('b-2', 'paragraph', 'with timber.')]
      } as Record<string, unknown[]>,
      failNested: false,
      asked: 0
    };
    const api = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        world.asked++;
        const send = (status: number, body: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(body));
        };
        if (req.headers.authorization !== `Bearer ${token}`) return send(401, { object: 'error', code: 'unauthorized' });
        const url = new URL(req.url ?? '/', 'http://x');
        if (req.method === 'POST') return send(200, { object: 'list', results: world.pages, next_cursor: null, has_more: false });
        const of = decodeURIComponent(/^\/v1\/blocks\/([^/]+)\/children$/.exec(url.pathname)?.[1] ?? '');
        if (of === 'b-1' && world.failNested) return send(503, { object: 'error', code: 'service_unavailable' });
        if (!Object.hasOwn(world.children, of)) return send(404, { object: 'error', code: 'object_not_found' });
        send(200, { object: 'list', results: world.children[of], next_cursor: null, has_more: false, type: 'block' });
      });
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    open.push({ close: () => new Promise((r) => (api.closeAllConnections(), api.close(r))) });
    const addr = api.address();
    const origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    const dir = temp('so-sync-notion-text-');
    env.userData = temp('so-userdata-');
    const s = await ProjectSession.create(dir, createStarterState('business', 'Sync', false));
    open.push(s);
    const made = await s.apply(
      {
        operations: [
          {
            type: 'collection.create',
            collectionId: 'team',
            name: 'Team',
            kind: 'structured',
            pages: { detail: true, archive: false },
            route: '/team/'
          },
          {
            type: 'source.upsert',
            sourceId: 'people',
            name: 'Team in Notion',
            adapter: 'notion',
            collectionId: 'team',
            config: { dataSourceId: id, credentials: { token: { $secret: 'notion-token' } } },
            mapping: { body: 'body' }
          }
        ] as EditOperation[]
      },
      { label: 'Add the Notion source' }
    );
    expect(made.error?.message).toBeUndefined();
    const secrets = createSecretStore(() => join(env.userData, 'source-secrets.json')).in(dir);
    await secrets.set(s.state.manifest.projectId, 'notion-token', token);
    const spawn = (): SyncHandle => {
      const e = new EventEmitter();
      return {
        postMessage: (m: SyncRequest) =>
          void runSync(m, {
            adapters: ADAPTERS,
            env: { endpoints: { notion: origin } },
            fetchImage: async () => {
              throw new Error('no picture is fetched here');
            }
          }).then((reply: SyncReply) => e.emit('message', reply)),
        on: (ev: string, l: (x: never) => void) => (e.on(ev, l as (x: unknown) => void), undefined),
        kill: () => true
      } as unknown as SyncHandle;
    };
    const deps = {
      session: s,
      runner: createSyncRunner(spawn),
      secrets,
      approvals: { approved: async () => true },
      current: () => true,
      spoolRoot: join(env.userData, 'source-sync'),
      importImage: async () => {
        throw new Error('no picture is imported here');
      }
    };

    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, created: 2 });
    const bodies = () => orderedEntries(s.state.collections.team).map((e) => [e.title, e.body]);
    expect(bodies()).toEqual([
      ['Ana', [{ type: 'p', spans: [{ text: 'Ana designs houses.' }] }]],
      ['Ben', [{ type: 'ul', items: [[{ text: 'Ben builds\nwith timber.' }]] }]]
    ]);
    const before = structuredClone(s.state.collections.team.entries);
    const revision = s.revision;
    const entryFiles = () =>
      readdirSync(join(dir, 'siteorigin/collections/team/entries')).map((f) =>
        readFileSync(join(dir, 'siteorigin/collections/team/entries', f), 'utf8')
      );
    const files = entryFiles();

    // Ana's text changes, then a block inside Ben's will not load: nothing lands, and Ben's text is never cut short.
    world.children[pid(1)] = [block('a-1', 'paragraph', 'Ana designs timber houses.')];
    world.failNested = true;
    world.asked = 0;
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: false, code: 'network' });
    expect(world.asked).toBe(4);
    expect(s.state.collections.team.entries).toEqual(before);
    expect(s.revision).toBe(revision);
    expect(entryFiles()).toEqual(files);

    // Loaded again, the new text lands, and only it.
    world.failNested = false;
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, updated: 1, unchanged: 1 });
    expect(bodies()).toEqual([
      ['Ana', [{ type: 'p', spans: [{ text: 'Ana designs timber houses.' }] }]],
      ['Ben', [{ type: 'ul', items: [[{ text: 'Ben builds\nwith timber.' }]] }]]
    ]);
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, updated: 0, unchanged: 2 });
  });

  it('brings a page’s pictures into the library by their blocks, never again for a new signature, and leaves out one that has expired or has no web address (#5369, #5636, #5656)', async () => {
    const { createServer } = await import('node:http');
    const { ADAPTERS } = await import('../../src/main/sources/adapters');
    const { fetchSyncImage } = await import('../../src/main/sources/fetch-image');
    const token = 'ntn_0a1b2c3d4e5f6a7b8c9d';
    const id = '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';
    const pid = '00000001-aaaa-4bbb-8ccc-dddddddddddd';
    let origin = '';
    /**
     * A file Notion keeps, at the address it signs for an hour at `read`: its path the file's own. Kept here on the
     * server that answers for Notion, so the sync's own fetcher reads it from this computer.
     */
    const signed = (file: string, read: number) =>
      `${origin}/ws-1111/${file}/garden.png?X-Amz-Algorithm=AWS4-HMAC-SHA256` +
      `&X-Amz-Credential=ASIAEXAMPLE${read}%2F20261210%2Fus-west-2%2Fs3%2Faws4_request&X-Amz-Date=20261210T0${read}0000Z` +
      `&X-Amz-Expires=3600&X-Amz-Security-Token=tok${read}&X-Amz-Signature=deadbeef${read}&X-Amz-SignedHeaders=host&x-id=GetObject`;
    const words = (text: string) => [{ type: 'text', text: { content: text, link: null }, plain_text: text }];
    const world = {
      text: 'The beds in spring.',
      file: 'file-1',
      read: 1,
      /** A picture put on the page above the first, when there is one. */
      added: null as string | null,
      /** A picture Notion's Markdown import found no file for, at the relative address it writes then, when there is one. */
      broken: null as string | null,
      /** The addresses whose signature has expired: S3 refuses them. */
      expired: new Set<string>(),
      files: {} as Record<string, Buffer>,
      fetched: [] as string[]
    };
    world.files['file-1'] = await png(30);
    world.files['file-2'] = await png(220);
    world.files['file-3'] = await png(120);
    const api = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        const send = (status: number, body: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(body));
        };
        // S3, as it answers a signed address: the file at its path while its signature holds.
        const file = /^\/ws-1111\/([^/]+)\/garden\.png\?/.exec(req.url ?? '')?.[1];
        if (file !== undefined) {
          const asked = `${origin}${req.url}`;
          world.fetched.push(asked);
          if (world.expired.has(asked) || !Object.hasOwn(world.files, file)) {
            res.writeHead(403, { 'content-type': 'application/xml' });
            return res.end('<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>');
          }
          res.writeHead(200, { 'content-type': 'image/png' });
          return res.end(world.files[file]);
        }
        if (req.headers.authorization !== `Bearer ${token}`) return send(401, { object: 'error', code: 'unauthorized' });
        if (req.method === 'POST') {
          const page = {
            object: 'page',
            id: pid,
            created_time: '2026-03-01T09:00:00.000Z',
            last_edited_time: '2026-03-02T09:00:00.000Z',
            properties: { Name: { type: 'title', title: [{ plain_text: 'Garden' }] } }
          };
          return send(200, { object: 'list', results: [page], next_cursor: null, has_more: false });
        }
        const image = (blockId: string, file: string, caption: string) => ({
          object: 'block',
          id: blockId,
          type: 'image',
          has_children: false,
          image: {
            type: 'file',
            file: { url: signed(file, world.read), expiry_time: '2026-12-10T11:00:00.000Z' },
            caption: words(caption)
          }
        });
        const blocks = [
          { object: 'block', id: 'blk-text', type: 'paragraph', has_children: false, paragraph: { rich_text: words(world.text) } },
          ...(world.added ? [image('blk-added', world.added, 'New bed')] : []),
          image('blk-picture', world.file, 'Our garden'),
          ...(world.broken
            ? [
                {
                  object: 'block',
                  id: 'blk-broken',
                  type: 'image',
                  has_children: false,
                  image: { type: 'external', external: { url: world.broken }, caption: words('Polytunnel') }
                }
              ]
            : [])
        ];
        send(200, { object: 'list', results: blocks, next_cursor: null, has_more: false, type: 'block' });
      });
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    open.push({ close: () => new Promise((r) => (api.closeAllConnections(), api.close(r))) });
    const addr = api.address();
    origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    const dir = temp('so-sync-notion-pictures-');
    env.userData = temp('so-userdata-');
    const s = await ProjectSession.create(dir, createStarterState('business', 'Sync', false));
    open.push(s);
    const made = await s.apply(
      {
        operations: [
          {
            type: 'collection.create',
            collectionId: 'team',
            name: 'Garden',
            kind: 'structured',
            pages: { detail: true, archive: false },
            route: '/garden/'
          },
          {
            type: 'source.upsert',
            sourceId: 'people',
            name: 'Garden in Notion',
            adapter: 'notion',
            collectionId: 'team',
            config: { dataSourceId: id, credentials: { token: { $secret: 'notion-token' } } },
            mapping: { body: 'body' }
          }
        ] as EditOperation[]
      },
      { label: 'Add the Notion source' }
    );
    expect(made.error?.message).toBeUndefined();
    const secrets = createSecretStore(() => join(env.userData, 'source-secrets.json')).in(dir);
    await secrets.set(s.state.manifest.projectId, 'notion-token', token);
    const spawn = (): SyncHandle => {
      const e = new EventEmitter();
      return {
        postMessage: (m: SyncRequest) =>
          void runSync(m, {
            adapters: ADAPTERS,
            env: { endpoints: { notion: origin } },
            fetchImage: fetchSyncImage
          }).then((reply: SyncReply) => e.emit('message', reply)),
        on: (ev: string, l: (x: never) => void) => (e.on(ev, l as (x: unknown) => void), undefined),
        kill: () => true
      } as unknown as SyncHandle;
    };
    const deps = {
      session: s,
      runner: createSyncRunner(spawn),
      secrets,
      approvals: { approved: async () => true },
      current: () => true,
      spoolRoot: join(env.userData, 'source-sync'),
      importImage: async (
        img: { name: string; mime: string; ext: string; bytes: Uint8Array },
        known: Parameters<typeof importPackageImage>[2],
        createdAt: string
      ) =>
        importPackageImage(
          dir,
          { name: img.name, mime: img.mime, ext: img.ext, bytes: Buffer.from(img.bytes) },
          known,
          undefined,
          createdAt
        )
    };
    const entry = () => orderedEntries(s.state.collections.team)[0];
    const picture = (caption = 'Our garden') =>
      entry().body?.find((b) => b.type === 'image' && b.caption === caption) as { assetId: string; alt: string; caption?: string };
    /** What a sync left in its spool: nothing, not even a folder. */
    const spooled = () => (existsSync(deps.spoolRoot) ? readdirSync(deps.spoolRoot, { recursive: true }) : []);
    /** The bytes of the library image an entry's picture shows, as the library keeps them. */
    const bytesOf = (assetId: string) => readFileSync(join(dir, s.state.assets.assets[assetId].file));
    const entryFiles = () =>
      readdirSync(join(dir, 'siteorigin/collections/team/entries')).map((f) =>
        readFileSync(join(dir, 'siteorigin/collections/team/entries', f), 'utf8')
      );
    /** Every file of a project as it is kept, its pictures aside: where a signed address would be if one were kept. */
    const kept = (root = dir) =>
      files(root)
        .filter((f) => !/\.(png|jpe?g|webp|avif|gif)$/i.test(f))
        .map((f) => readFileSync(f, 'utf8'))
        .join('\n');

    // Fresh: the picture comes into the library, and the entry's text shows it there.
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, created: 1, images: 1 });
    expect(world.fetched).toEqual([signed('file-1', 1)]);
    const first = picture();
    expect(entry().body).toEqual([
      { type: 'p', spans: [{ text: 'The beds in spring.' }] },
      { ...first, alt: '', caption: 'Our garden' }
    ]);
    expect(bytesOf(first.assetId).equals(world.files['file-1'])).toBe(true);
    expect(kept()).not.toMatch(/X-Amz|deadbeef|ws-1111|\$image:/);
    expect(spooled()).toEqual([]);
    // An exported copy shows the library's own file, and no signed address either.
    const exported = temp('so-sync-notion-export-');
    await copyProjectSource(dir, exported);
    const entryCopy = readdirSync(join(exported, 'siteorigin/collections/team/entries')).map((f) =>
      readFileSync(join(exported, 'siteorigin/collections/team/entries', f), 'utf8')
    );
    expect(entryCopy.join('\n')).toContain(first.assetId);
    expect(readFileSync(join(exported, s.state.assets.assets[first.assetId].file)).equals(world.files['file-1'])).toBe(true);
    expect(kept(exported)).not.toMatch(/X-Amz|deadbeef|ws-1111|\$image:/);
    const revision = s.revision;
    const files1 = entryFiles();

    // Read again an hour later at an address signed anew: the same picture, so nothing is fetched or written.
    world.read = 2;
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, created: 0, updated: 0, unchanged: 1, images: 0 });
    expect(world.fetched).toEqual([signed('file-1', 1)]);
    expect(s.revision).toBe(revision);
    expect(entryFiles()).toEqual(files1);

    // Another picture put in the block: fetched, brought into the library, and shown in the entry's text.
    world.file = 'file-2';
    world.read = 3;
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, updated: 1, images: 1 });
    expect(world.fetched.at(-1)).toBe(signed('file-2', 3));
    const second = picture();
    expect(second.assetId).not.toBe(first.assetId);
    expect(bytesOf(second.assetId).equals(world.files['file-2'])).toBe(true);
    expect(kept()).not.toMatch(/X-Amz|deadbeef|ws-1111|\$image:/);

    // The page changed, a new picture above loads, and the old one's address has expired by the time it is fetched
    // (#5636): the text lands with the picture that loaded, the expired one's block is left out and said, and nothing
    // is left in the spool.
    world.text = 'The beds in summer.';
    world.added = 'file-3';
    world.file = 'file-1';
    world.read = 4;
    world.expired.add(signed('file-1', 4));
    const expired = await syncSource(deps, 'people');
    expect(expired).toMatchObject({ ok: true, updated: 1, images: 1, missingPictures: { count: 1, records: 1, titles: ['Garden'] } });
    expect(world.fetched.slice(-2)).toEqual([signed('file-3', 4), signed('file-1', 4)]);
    expect(entry().body?.map((b) => [b.type, (b as { caption?: string }).caption])).toEqual([
      ['p', undefined],
      ['image', 'New bed']
    ]);
    expect(entry().body?.[0]).toEqual({ type: 'p', spans: [{ text: 'The beds in summer.' }] });
    const added = picture('New bed').assetId;
    expect(bytesOf(added).equals(world.files['file-3'])).toBe(true);
    expect(kept()).not.toMatch(/X-Amz|deadbeef|ws-1111|\$image:/);
    expect(spooled()).toEqual([]);

    // Synced again, Notion signs them anew: the page is tried again, and it all lands, both pictures already the
    // library's.
    world.read = 5;
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, updated: 1, images: 0 });
    expect(world.fetched.slice(-2)).toEqual([signed('file-3', 5), signed('file-1', 5)]);
    expect(entry().body?.[0]).toEqual({ type: 'p', spans: [{ text: 'The beds in summer.' }] });
    expect(picture().assetId).toBe(first.assetId);
    expect(picture('New bed').assetId).toBe(added);
    expect(spooled()).toEqual([]);

    // A picture whose file Notion's Markdown import could not find, at the relative address it writes then (#5656):
    // never fetched, its block is left out and its page named, and the rest of the page lands.
    world.broken = 'pictures/polytunnel.jpg';
    world.read = 6;
    const before = world.fetched.length;
    expect(await syncSource(deps, 'people')).toMatchObject({
      ok: true,
      updated: 1,
      missingPictures: { count: 1, records: 1, titles: ['Garden'] }
    });
    expect(world.fetched.slice(before)).toEqual([signed('file-3', 6), signed('file-1', 6)]);
    expect(entry().body?.map((b) => [b.type, (b as { caption?: string }).caption])).toEqual([
      ['p', undefined],
      ['image', 'New bed'],
      ['image', 'Our garden']
    ]);
    expect(kept()).not.toMatch(/polytunnel|\$image:/);
    // Synced again with it still broken: said again, and the entry is left as it is; a Test predicts no change either.
    const settled = s.revision;
    world.read = 7;
    expect(await syncSource(deps, 'people')).toMatchObject({
      ok: true,
      updated: 0,
      unchanged: 1,
      missingPictures: { count: 1, records: 1, titles: ['Garden'] }
    });
    expect(s.revision).toBe(settled);
    expect(await sampleSource(deps, s.state, s.state.sources!.people)).toMatchObject({ ok: true, updated: 0, unchanged: 1 });
  });
});

describe('syncing an Airtable table into a project (#5365)', () => {
  it('brings attachments into the library once, writes nothing for addresses signed anew, and leaves out one that has expired (#5636)', async () => {
    const { createServer } = await import('node:http');
    const { ADAPTERS } = await import('../../src/main/sources/adapters');
    const token = 'patA1b2C3d4E5f6G7h8.0123456789abcdef';
    const base = 'appQ4rT9xLm2KdP7v';
    const rec = (n: number) => `rec${String(n).padStart(14, '0')}`;
    const att = (n: number) => `att${String(n).padStart(14, 'A')}`;
    /** Where Airtable keeps an attachment at `read`: signed in its path, a new address on every read. */
    const signed = (n: number, read: number) =>
      `https://v5.airtableusercontent.com/v3/u/4${read}/4${read}/17330${read}00000/SiGnAtUrE${read}/${att(n)}/hHaSh${read}`;
    const world = {
      read: 1,
      names: { 1: 'Ana', 2: 'Ben' } as Record<number, string>,
      photos: { 1: 1, 2: 2 } as Record<number, number>,
      files: {} as Record<string, Buffer>,
      expired: new Set<string>(),
      fetched: [] as string[],
      pages: 0
    };
    for (const n of [1, 2, 3]) world.files[att(n)] = await png(40 * n);
    const record = (n: number) => ({
      id: rec(n),
      createdTime: `2026-03-0${n}T09:00:00.000Z`,
      fields: {
        Name: world.names[n],
        ...(n === 1 ? { Featured: true } : {}),
        Photo: [
          {
            id: att(world.photos[n]),
            url: signed(world.photos[n], world.read),
            filename: `photo-${world.photos[n]}.png`,
            size: world.files[att(world.photos[n])].length,
            type: 'image/png',
            width: 8,
            height: 8,
            thumbnails: { small: { url: signed(world.photos[n], world.read), width: 8, height: 8 } }
          }
        ]
      }
    });
    const api = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(req.headers.authorization === `Bearer ${token}` ? 200 : 401, { 'content-type': 'application/json' });
        const offset = new URL(req.url ?? '/', 'http://x').searchParams.get('offset');
        world.pages++;
        // One record a page, so its offset is followed.
        res.end(JSON.stringify(offset ? { records: [record(2)] } : { records: [record(1)], offset: 'itrA1/rec1' }));
      });
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    open.push({ close: () => new Promise((r) => (api.closeAllConnections(), api.close(r))) });
    const addr = api.address();
    const origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    const dir = temp('so-sync-airtable-');
    env.userData = temp('so-userdata-');
    const s = await ProjectSession.create(dir, createStarterState('business', 'Sync', false));
    open.push(s);
    const made = await s.apply(
      {
        operations: [
          {
            type: 'collection.create',
            collectionId: 'team',
            name: 'Team',
            kind: 'structured',
            pages: { detail: true, archive: false },
            route: '/team/',
            fields: { featured: { type: 'boolean', label: 'Featured', default: true } }
          },
          {
            type: 'source.upsert',
            sourceId: 'people',
            name: 'Team in Airtable',
            adapter: 'airtable',
            collectionId: 'team',
            config: { baseId: base, table: 'Team', credentials: { token: { $secret: 'airtable-token' } } },
            mapping: { featuredImageUrl: 'fields.Photo', values: { featured: 'fields.Featured' } }
          }
        ] as EditOperation[]
      },
      { label: 'Add the Airtable source' }
    );
    expect(made.error?.message).toBeUndefined();
    const secrets = createSecretStore(() => join(env.userData, 'source-secrets.json')).in(dir);
    await secrets.set(s.state.manifest.projectId, 'airtable-token', token);
    const spawn = (): SyncHandle => {
      const e = new EventEmitter();
      return {
        postMessage: (m: SyncRequest) =>
          void runSync(m, {
            adapters: ADAPTERS,
            env: { endpoints: { airtable: origin } },
            // Airtable's file server, as it answers an attachment's address: the file while its signature holds.
            fetchImage: async (url: string) => {
              world.fetched.push(url);
              const file = /\/(att[A-Za-z0-9]{14})\//.exec(url)?.[1];
              if (world.expired.has(url) || !file || !Object.hasOwn(world.files, file))
                throw new PictureError('image', 'a picture could not be loaded (410)');
              return { bytes: new Uint8Array(world.files[file]), mime: 'image/png' };
            }
          }).then((reply: SyncReply) => e.emit('message', reply)),
        on: (ev: string, l: (x: never) => void) => (e.on(ev, l as (x: unknown) => void), undefined),
        kill: () => true
      } as unknown as SyncHandle;
    };
    const deps = {
      session: s,
      runner: createSyncRunner(spawn),
      secrets,
      approvals: { approved: async () => true },
      current: () => true,
      spoolRoot: join(env.userData, 'source-sync'),
      importImage: async (
        img: { name: string; mime: string; ext: string; bytes: Uint8Array },
        known: Parameters<typeof importPackageImage>[2],
        createdAt: string
      ) =>
        importPackageImage(
          dir,
          { name: img.name, mime: img.mime, ext: img.ext, bytes: Buffer.from(img.bytes) },
          known,
          undefined,
          createdAt
        )
    };
    const entries = () =>
      orderedEntries(s.state.collections.team).map((e) => [e.source?.externalId, e.title, e.values?.featured, e.featuredImage]);
    const bytesOf = (assetId: string) => readFileSync(join(dir, s.state.assets.assets[assetId].file));
    const entryFiles = () =>
      readdirSync(join(dir, 'siteorigin/collections/team/entries')).map((f) =>
        readFileSync(join(dir, 'siteorigin/collections/team/entries', f), 'utf8')
      );
    /** Every file of a project as it is kept, its pictures aside: where a signed address would be if one were kept. */
    const kept = () =>
      files(dir)
        .filter((f) => !/\.(png|jpe?g|webp|avif|gif)$/i.test(f))
        .map((f) => readFileSync(f, 'utf8'))
        .join('\n');

    // Fresh: both pages read, each picture brought into the library, keyed by record ID. Ben's checkbox, left out, is
    // not ticked, whatever the field's default.
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, created: 2, images: 2 });
    expect(world.pages).toBe(2);
    expect(world.fetched).toEqual([signed(1, 1), signed(2, 1)]);
    const first = entries();
    expect(first.map(([id, title, featured]) => [id, title, featured])).toEqual([
      [rec(1), 'Ana', true],
      [rec(2), 'Ben', false]
    ]);
    const [anaPicture, benPicture] = first.map((e) => e[3] as string);
    expect(bytesOf(anaPicture).equals(world.files[att(1)])).toBe(true);
    expect(bytesOf(benPicture).equals(world.files[att(2)])).toBe(true);
    expect(kept()).not.toMatch(/airtableusercontent|SiGnAtUrE/);
    const revision = s.revision;
    const files1 = entryFiles();

    // Read again later, every address signed anew: nothing fetched, nothing written.
    world.read = 2;
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, created: 0, updated: 0, unchanged: 2, images: 0 });
    expect(world.fetched).toHaveLength(2);
    expect(s.revision).toBe(revision);
    expect(entryFiles()).toEqual(files1);

    // Ana renamed, and Ben's photo replaced by one whose address has expired by the time it is fetched (#5636): Ana's
    // new name lands, and Ben is written without a picture, which is said.
    const assets = structuredClone(s.state.assets);
    world.read = 3;
    world.names[1] = 'Ana Ruiz';
    world.photos[2] = 3;
    world.expired.add(signed(3, 3));
    expect(await syncSource(deps, 'people')).toMatchObject({
      ok: true,
      updated: 2,
      images: 0,
      missingPictures: { count: 1, records: 1, titles: ['Ben'] }
    });
    expect(world.fetched.at(-1)).toBe(signed(3, 3));
    expect(entries()).toEqual([
      [rec(1), 'Ana Ruiz', true, anaPicture],
      [rec(2), 'Ben', false, undefined]
    ]);
    expect(s.state.assets).toEqual(assets);
    expect(kept()).not.toMatch(/airtableusercontent|SiGnAtUrE/);

    // Synced again, Airtable signs it anew: Ben alone is tried again and lands whole, Ana's picture kept as it was.
    world.read = 4;
    expect(await syncSource(deps, 'people')).toMatchObject({ ok: true, updated: 1, unchanged: 1, images: 1 });
    expect(world.fetched.at(-1)).toBe(signed(3, 4));
    const last = entries();
    expect(last.map(([id, title]) => [id, title])).toEqual([
      [rec(1), 'Ana Ruiz'],
      [rec(2), 'Ben']
    ]);
    expect(last[0][3]).toBe(anaPicture);
    expect(bytesOf(last[1][3] as string).equals(world.files[att(3)])).toBe(true);
    expect(kept()).not.toMatch(/airtableusercontent|SiGnAtUrE/);
  });
});
