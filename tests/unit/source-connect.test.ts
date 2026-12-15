/**
 * Connecting a collection to an external source (#678), end to end in a real project: a Contentful space read by
 * field mapping and a custom REST API read by a converter.mjs are each tested (nothing written, no picture fetched),
 * saved, and synced into read-only entry files with their pictures in the library, shown on the entries' pages and in
 * the collection's archive. A converter that may not run, or records the collection cannot hold, are refused by the
 * Test with a clear reason and leave every file as it was. Detaching makes the entries local ones again.
 */
import { createServer, type Server } from 'node:http';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
const { readState } = await import('../../src/main/project/documents');
const { importPackageImage } = await import('../../src/main/project/assets');
const { createStarterState } = await import('@catalogue/starters');
const { createSyncRunner } = await import('../../src/main/sources/client');
const { runSync } = await import('../../src/main/sources/run');
const { ADAPTERS } = await import('../../src/main/sources/adapters');
const { createSecretStore } = await import('../../src/main/sources/secrets');
const { createApprovalStore } = await import('../../src/main/sources/approvals');
const { droppedLinksOf, sampleSource, syncSource } = await import('../../src/main/sources/sync');
const { applyOperations } = await import('@pipeline/apply');
const { generateEntry } = await import('@generator/index');
const { generateArchive } = await import('../../src/generator/archive');
const { queriedEntries } = await import('@generator/collection-query');
const { converterTemplate, detachOps } = await import('../../src/renderer/src/lib/sources');
const { linksHome } = await import('@shared/source-links');
const { validateState } = await import('@pipeline/validate');
const { sectionLinkIssues } = await import('@generator/checks');
const { resolveLink } = await import('@generator/resolve');
import type { SyncHandle } from '../../src/main/sources/client';
import type { SyncReply, SyncRequest } from '../../src/main/sources/protocol';
import type { EditOperation } from '@shared/ops';
import type { SourceSettingsDraft } from '@shared/api';
import type { LinkValue, ProjectState } from '@shared/types';

vi.setConfig({ testTimeout: 30_000 });
const SECRET = 'tok-9a8b7c6d5e4f3a2b';
const dirs: string[] = [];
const open: Array<{ close: () => Promise<unknown> }> = [];
const servers: Server[] = [];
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

/** A server on this computer answering every request with `body(url)`, counting what it was asked. */
async function server(body: (url: URL, auth: string | undefined) => { status?: number; json: unknown; headers?: Record<string, string> }) {
  const seen: string[] = [];
  const s = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    seen.push(url.pathname + url.search);
    const r = body(url, req.headers.authorization);
    res.writeHead(r.status ?? 200, { 'content-type': 'application/json', ...r.headers });
    res.end(JSON.stringify(r.json));
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${(s.address() as { port: number }).port}`, seen };
}

/** Every file of the project with when it was last written: what a Test must leave as it was. */
const fileTimes = (root: string) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && !d.parentPath.includes('.siteorigin'))
    .map((d) => `${join(d.parentPath, d.name)}@${statSync(join(d.parentPath, d.name)).mtimeMs}`)
    .sort();

/** A project with a team collection (pages and an archive, a role field), and the sync worker run in this process. */
async function setup(endpoints: { contentful?: string } = {}) {
  const dir = temp('so-connect-');
  env.userData = temp('so-userdata-');
  const s = await ProjectSession.create(dir, createStarterState('business', 'Connect', false));
  open.push(s);
  const made = await s.apply(
    {
      operations: [
        {
          type: 'collection.create',
          collectionId: 'team',
          name: 'Team',
          kind: 'structured',
          pages: { detail: true, archive: true },
          route: '/team/',
          fields: { role: { type: 'string', label: 'Role', default: '' } }
        }
      ] as EditOperation[]
    },
    { label: 'Add the team' }
  );
  expect(made.error?.message).toBeUndefined();
  const secrets = createSecretStore(() => join(env.userData, 'source-secrets.json')).in(dir);
  await secrets.set(s.state.manifest.projectId, 'cda', SECRET);
  const picture = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 200, g: 40, b: 90 } } })
    .png()
    .toBuffer();
  const fetched: string[] = [];
  const spawn = (): SyncHandle => {
    const e = new EventEmitter();
    return {
      postMessage: (m: SyncRequest) =>
        void runSync(m, {
          adapters: ADAPTERS,
          env: { endpoints },
          fetchImage: async (url) => (fetched.push(url), { bytes: new Uint8Array(picture), mime: 'image/png' })
        }).then((reply: SyncReply) => e.emit('message', reply)),
      on: (ev: string, l: (x: never) => void) => (e.on(ev, l as (x: unknown) => void), undefined),
      kill: () => true
    } as unknown as SyncHandle;
  };
  const approvals = createApprovalStore(() => join(env.userData, 'source-approvals.json')).in(dir);
  const deps = {
    session: s,
    runner: createSyncRunner(spawn),
    secrets,
    approvals,
    current: () => true,
    spoolRoot: join(env.userData, 'source-sync'),
    importImage: async (
      img: { name: string; mime: string; ext: string; bytes: Uint8Array },
      known: Parameters<typeof importPackageImage>[2],
      createdAt: string
    ) =>
      importPackageImage(dir, { name: img.name, mime: img.mime, ext: img.ext, bytes: Buffer.from(img.bytes) }, known, undefined, createdAt)
  };
  /** Test a source's settings as the Connect dialog does: in the project with them saved, writing nothing. */
  const test = (draft: SourceSettingsDraft) => {
    const state: ProjectState = applyOperations(s.state, [{ ...draft, type: 'source.upsert' } as EditOperation]).state;
    return sampleSource(deps, state, state.sources![draft.sourceId]);
  };
  /** Save a source's settings as the Connect dialog does: tested, then approved to sign in with the user's secrets. */
  const save = async (draft: SourceSettingsDraft) => {
    const r = await s.apply({ operations: [{ ...draft, type: 'source.upsert' } as EditOperation] }, { label: 'Save the source' });
    if (r.ok) await approvals.approve(s.state.manifest.projectId, s.state.sources![draft.sourceId]);
    return r;
  };
  return { dir, s, deps, fetched, test, save };
}

/** A Contentful space's team members, with their photos included as assets. */
const cda = {
  total: 2,
  skip: 0,
  items: [
    {
      sys: { id: 'ana', createdAt: '2026-03-04T10:00:00Z' },
      fields: {
        title: 'Ana Ruiz',
        slug: 'ana-ruiz',
        role: 'Architect',
        photo: { sys: { type: 'Link', linkType: 'Asset', id: 'p1' } },
        body: {
          nodeType: 'document',
          content: [{ nodeType: 'paragraph', content: [{ nodeType: 'text', value: 'Designs libraries.', marks: [] }] }]
        }
      }
    },
    {
      sys: { id: 'ben', createdAt: '2026-03-01T10:00:00Z' },
      fields: { title: 'Ben Okafor', slug: 'ben-okafor', role: 'Engineer', photo: { sys: { type: 'Link', linkType: 'Asset', id: 'p1' } } }
    }
  ],
  includes: { Asset: [{ sys: { id: 'p1' }, fields: { title: 'The studio', file: { url: '//images.ctfassets.net/s/p1/team.png' } } }] }
};

const contentful = (): SourceSettingsDraft => ({
  sourceId: 'team-cms',
  name: 'Team CMS',
  adapter: 'contentful',
  collectionId: 'team',
  config: { spaceId: 'space1', contentType: 'teamMember', credentials: { token: { $secret: 'cda' } } },
  mapping: {
    featuredImageUrl: 'fields.photo.fields.file.url',
    featuredImageAlt: 'fields.photo.fields.title',
    values: { role: 'fields.role' }
  }
});

describe('connecting a collection to an external source', () => {
  it('maps a Contentful space into read-only entries with their pictures, shown on their pages and in the archive', async () => {
    const api = await server((_url, auth) => (auth === `Bearer ${SECRET}` ? { json: cda } : { status: 401, json: {} }));
    const { dir, s, deps, fetched, test, save } = await setup({ contentful: api.origin });
    const before = fileTimes(dir);
    const sample = await test(contentful());
    expect(sample).toMatchObject({ ok: true, total: 2, created: 2, updated: 0 });
    if (!sample.ok) return;
    expect(sample.raw).toHaveLength(2);
    expect(sample.records[0]).toMatchObject({
      externalId: 'ana',
      title: 'Ana Ruiz',
      values: { role: 'Architect' },
      featuredImage: { $image: { url: 'https://images.ctfassets.net/s/p1/team.png', alt: 'The studio' } }
    });
    // A Test writes nothing and fetches no picture.
    expect(fileTimes(dir)).toEqual(before);
    expect(fetched).toEqual([]);

    expect((await save(contentful())).error?.message).toBeUndefined();
    const synced = await syncSource(deps, 'team-cms');
    expect(synced).toMatchObject({ ok: true, created: 2, images: 1 });
    // The picture both show came in once, and each entry says where it came from.
    expect(fetched).toEqual(['https://images.ctfassets.net/s/p1/team.png']);
    const team = s.state.collections.team;
    expect(team.settings.sourceId).toBe('team-cms');
    const entries = Object.values(team.entries);
    const ana = entries.find((e) => e.title === 'Ana Ruiz')!;
    // The description the sample shows for its picture is the entry's own (#1419), saved with it.
    expect(ana).toMatchObject({
      slug: 'ana-ruiz',
      publishedAt: '2026-03-04',
      featuredImageAlt: 'The studio',
      values: { role: 'Architect' },
      source: { sourceId: 'team-cms', externalId: 'ana' }
    });
    const asset = s.state.assets.assets[ana.featuredImage!];
    expect(asset).toMatchObject({ kind: 'image', mime: 'image/png' });
    expect(existsSync(join(dir, asset.file))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, `siteorigin/collections/team/entries/${ana.id}.json`), 'utf8'))).toMatchObject({
      featuredImageAlt: 'The studio',
      source: { externalId: 'ana' }
    });
    // Read-only here: changed in the source.
    const edit = await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'team', entryId: ana.id, title: 'Ana R.' }] },
      { label: 'Edit' }
    );
    expect(edit.ok).toBe(false);
    // Shown on its own page, in the collection's archive, and to any query of the collection.
    expect(generateEntry(s.state, 'team', ana.id)).toContain('Ana Ruiz');
    const archive = generateArchive(s.state, 'team', '/team/');
    expect(archive).toContain('Ana Ruiz');
    expect(archive).toContain('Ben Okafor');
    expect(
      queriedEntries(s.state, { collectionId: 'team' })
        .map((e) => e.title)
        .sort()
    ).toEqual(['Ana Ruiz', 'Ben Okafor']);
    // Synced again with nothing changed in the source: nothing is rewritten, and no picture fetched.
    const again = await syncSource(deps, 'team-cms');
    expect(again).toMatchObject({ ok: true, created: 0, updated: 0, unchanged: 2 });
    expect(fetched).toHaveLength(1);
  });

  it('leaves out a picture whose Contentful asset is not published, names the post, and brings it once it is (#5661)', async () => {
    // Ana's photo is in draft, and so is the picture her text embeds between two paragraphs: the Delivery API leaves
    // her links to them as they are, and lists them as not resolvable. Ben's photo is published.
    const para = (value: string) => ({ nodeType: 'paragraph', content: [{ nodeType: 'text', value, marks: [] }] });
    const draftLink = { sys: { type: 'Link', linkType: 'Asset', id: 'draft1' } };
    const bedsLink = { sys: { type: 'Link', linkType: 'Asset', id: 'draft2' } };
    const drafts = [
      {
        sys: { id: 'draft1', type: 'Asset' },
        fields: { title: 'The polytunnel', file: { url: '//images.ctfassets.net/s/d1/tunnel.png' } }
      },
      { sys: { id: 'draft2', type: 'Asset' }, fields: { title: 'The beds', file: { url: '//images.ctfassets.net/s/d2/beds.png' } } }
    ];
    const unresolvable = (id: string) => ({
      sys: { id: 'notResolvable', type: 'error' },
      details: { type: 'Link', linkType: 'Asset', id }
    });
    let published = false;
    const space = () => ({
      total: 2,
      skip: 0,
      items: [
        {
          sys: { id: 'ana', createdAt: '2026-03-04T10:00:00Z' },
          fields: {
            title: 'Ana Ruiz',
            slug: 'ana-ruiz',
            role: 'Architect',
            photo: draftLink,
            body: {
              nodeType: 'document',
              content: [para('Before.'), { nodeType: 'embedded-asset-block', data: { target: bedsLink }, content: [] }, para('After.')]
            }
          }
        },
        cda.items[1]
      ],
      includes: { Asset: [...cda.includes.Asset, ...(published ? drafts : [])] },
      ...(published
        ? {}
        : {
            errors: [unresolvable('draft1'), unresolvable('draft2'), unresolvable('draft1')]
          })
    });
    const api = await server(() => ({ json: space() }));
    const { dir, s, deps, fetched, test, save } = await setup({ contentful: api.origin });
    const draftSettings = { ...contentful(), mapping: { ...contentful().mapping, body: 'fields.body' } };
    // A Test says what a sync would write, fetching nothing and checking no address for the picture it cannot have.
    const sample = await test(draftSettings);
    expect(sample).toMatchObject({ ok: true, total: 2, created: 2 });
    expect(fetched).toEqual([]);

    expect((await save(draftSettings)).error?.message).toBeUndefined();
    const synced = await syncSource(deps, 'team-cms');
    // Ana lands without the pictures, said by her name, as one that will not load is (#5636); Ben with his.
    expect(synced).toMatchObject({ ok: true, created: 2, images: 1, missingPictures: { count: 2, records: 1, titles: ['Ana Ruiz'] } });
    expect(fetched).toEqual(['https://images.ctfassets.net/s/p1/team.png']);
    const entry = () => Object.values(s.state.collections.team.entries).find((e) => e.title === 'Ana Ruiz')!;
    expect(entry().featuredImage ?? null).toBeNull();
    expect(entry().body).toEqual([
      { type: 'p', spans: [{ text: 'Before.' }] },
      { type: 'p', spans: [{ text: 'After.' }] }
    ]);
    expect(entry().source?.contentHash).toMatch(/^incomplete:/);
    // Nothing of the picture it could not have is kept in the project, nor on the page.
    const file = readFileSync(join(dir, `siteorigin/collections/team/entries/${entry().id}.json`), 'utf8');
    expect(file).not.toContain('unavailable');
    expect(file).not.toMatch(/draft[12]/);
    expect(generateEntry(s.state, 'team', entry().id)).not.toMatch(/draft[12]/);
    // A Test now says what the next sync will: Ana's entry is as it would write it.
    expect(await test(draftSettings)).toMatchObject({ ok: true, created: 0, updated: 0, unchanged: 2 });

    // Still in draft: said again, and nothing written.
    const still = await syncSource(deps, 'team-cms');
    expect(still).toMatchObject({
      ok: true,
      created: 0,
      updated: 0,
      unchanged: 2,
      missingPictures: { count: 2, records: 1, titles: ['Ana Ruiz'] }
    });
    expect(fetched).toHaveLength(1);

    // Published: the pictures come, in her text and as her featured picture, and nothing is said.
    published = true;
    const back = await syncSource(deps, 'team-cms');
    // The test's pictures are all one file, so it is the library image Ben's photo already brought.
    expect(back).toMatchObject({ ok: true, updated: 1, unchanged: 1 });
    expect(back).not.toHaveProperty('missingPictures');
    expect(fetched).toEqual([
      'https://images.ctfassets.net/s/p1/team.png',
      'https://images.ctfassets.net/s/d1/tunnel.png',
      'https://images.ctfassets.net/s/d2/beds.png'
    ]);
    expect(entry()).toMatchObject({ featuredImageAlt: 'The polytunnel' });
    expect(entry().featuredImage).toBeTruthy();
    expect(entry().body?.[1]).toMatchObject({ type: 'image', alt: 'The beds', assetId: expect.stringMatching(/./) });
    expect(entry().source?.contentHash).toMatch(/^sha256:/);
  });

  it('converts a custom REST API with the project’s converter.mjs, kept beside the source’s settings', async () => {
    const people = [
      { uid: 'u1', profile: { name: 'Cara Lee', job: 'Gardener', avatar: 'https://cdn.example/cara.png' } },
      { uid: 'u2', profile: { name: 'Dev Patel', job: 'Joiner', avatar: 'https://cdn.example/dev.png' } }
    ];
    const api = await server(() => ({ json: { people } }));
    const { dir, s, deps, test, save } = await setup();
    const converter = `export function convert(items, helpers) {
  return items.map((p) => ({
    externalId: p.uid,
    title: p.profile.name,
    featuredImage: helpers.image(p.profile.avatar, { alt: p.profile.name }),
    values: { role: p.profile.job }
  }));
}
`;
    const draft: SourceSettingsDraft = {
      sourceId: 'crew',
      name: 'Crew API',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: `${api.origin}/v1/people`, itemsPath: 'people' },
      converter
    };
    expect(await test(draft)).toMatchObject({ ok: true, total: 2, created: 2 });
    expect((await save(draft)).error?.message).toBeUndefined();
    // The settings name the converter; its text is a file of its own, read back as it was written.
    const stored = JSON.parse(readFileSync(join(dir, 'siteorigin/sources/crew/source.json'), 'utf8'));
    expect(stored.converter).toEqual({ file: 'converter.mjs' });
    expect(readFileSync(join(dir, 'siteorigin/sources/crew/converter.mjs'), 'utf8')).toBe(converter);
    expect((await readState(dir)).sources?.crew.converter).toEqual({ file: 'converter.mjs', code: converter });
    const synced = await syncSource(deps, 'crew');
    // Both addresses serve the very same picture here, so the library keeps it once.
    expect(synced).toMatchObject({ ok: true, created: 2, images: 1 });
    expect(
      Object.values(s.state.collections.team.entries)
        .map((e) => [e.title, e.values.role])
        .sort()
    ).toEqual([
      ['Cara Lee', 'Gardener'],
      ['Dev Patel', 'Joiner']
    ]);
    // A copy of the project carries the converter as it is; one edited outside the app since stops it.
    const { writeExportedSources, exportedSourcesProblem } = await import('../../src/main/export');
    const copy = temp('so-connect-copy-');
    await writeExportedSources(copy, s.state, { keep: true });
    expect(readFileSync(join(copy, 'siteorigin/sources/crew/converter.mjs'), 'utf8')).toBe(converter);
    expect(JSON.parse(readFileSync(join(copy, 'siteorigin/sources/crew/source.json'), 'utf8')).converter).toEqual({
      file: 'converter.mjs'
    });
    expect(await exportedSourcesProblem(dir, s.state, [])).toBeNull();
    writeFileSync(join(dir, 'siteorigin/sources/crew/converter.mjs'), `${converter}// edited elsewhere\n`);
    expect(await exportedSourcesProblem(dir, s.state, [])).toMatch(/converter\.mjs was changed outside/);
    writeFileSync(join(dir, 'siteorigin/sources/crew/converter.mjs'), converter);
    // Changing to a mapping takes the converter away with the settings it replaces.
    const mapped = await s.apply(
      {
        operations: [
          {
            type: 'source.upsert',
            sourceId: 'crew',
            name: 'Crew API',
            adapter: 'rest',
            collectionId: 'team',
            config: draft.config,
            mapping: { externalId: 'uid', title: 'profile.name' }
          }
        ]
      },
      { label: 'Map' }
    );
    expect(mapped.error?.message).toBeUndefined();
    expect(existsSync(join(dir, 'siteorigin/sources/crew/converter.mjs'))).toBe(false);
    await s.undo();
    expect(readFileSync(join(dir, 'siteorigin/sources/crew/converter.mjs'), 'utf8')).toBe(converter);
    expect(s.state.sources?.crew.converter?.code).toBe(converter);
  });

  it('never takes the user’s secret where settings changed outside the app say, until they are saved here again', async () => {
    const api = await server((_url, auth) => (auth === `Bearer ${SECRET}` ? { json: cda } : { status: 401, json: {} }));
    const elsewhere = await server(() => ({ json: { total: 0, skip: 0, items: [] } }));
    const { dir, s, deps, save } = await setup({ contentful: api.origin });
    const draft: SourceSettingsDraft = {
      sourceId: 'team-api',
      name: 'Team API',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: `${api.origin}/team`, headers: { Authorization: 'Bearer ${secret:cda}' }, itemsPath: 'items' },
      mapping: { externalId: 'sys.id', title: 'fields.title' }
    };
    // The REST reader reads this list of entries at its own address.
    expect((await save(draft)).error?.message).toBeUndefined();
    // A collaborator's commit points it somewhere else, keeping the secret it names.
    const file = join(dir, 'siteorigin/sources/team-api/source.json');
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...doc, config: { ...doc.config, url: `${elsewhere.origin}/collect` } }, null, 2));
    await s.close();
    const again = await ProjectSession.open(dir, 'reopen');
    open.push(again);
    expect(again.state.sources?.['team-api'].config.url).toBe(`${elsewhere.origin}/collect`);
    expect(await syncSource({ ...deps, session: again }, 'team-api')).toMatchObject({ ok: false, code: 'unapproved' });
    expect(elsewhere.seen).toEqual([]);
    // Its name changed outside the app asks nothing again; only where and how it signs in does.
    writeFileSync(file, JSON.stringify({ ...doc, name: 'Renamed outside' }, null, 2));
    await again.close();
    const third = await ProjectSession.open(dir, 'third');
    open.push(third);
    expect(third.state.sources?.['team-api'].name).toBe('Renamed outside');
    expect(await syncSource({ ...deps, session: third }, 'team-api')).toMatchObject({ ok: true, created: 2 });
  });

  it('never syncs a source without the converter its settings name: its entries stay as they are', async () => {
    const people = [{ uid: 'u1', profile: { name: 'Cara Lee' } }];
    // Records that a reading without the converter would also take: their own id and title.
    const api = await server(() => ({ json: people.map((p) => ({ ...p, id: `other-${p.uid}`, title: 'Someone else' })) }));
    const { dir, s, deps, save } = await setup();
    const converter = 'export function convert(items) { return items.map((p) => ({ externalId: p.uid, title: p.profile.name })); }\n';
    expect(
      (
        await save({
          sourceId: 'crew',
          name: 'Crew API',
          adapter: 'rest',
          collectionId: 'team',
          config: { url: api.origin },
          converter,
          removal: 'remove'
        })
      ).error?.message
    ).toBeUndefined();
    expect(await syncSource(deps, 'crew')).toMatchObject({ ok: true, created: 1 });
    const before = structuredClone(s.state.collections.team.entries);
    // The module deleted outside the app, and the project opened again.
    rmSync(join(dir, 'siteorigin/sources/crew/converter.mjs'));
    await s.close();
    const again = await ProjectSession.open(dir, 'reopen');
    open.push(again);
    expect(again.state.sources?.crew.converter).toEqual({ file: 'converter.mjs' });
    const r = await syncSource({ ...deps, session: again }, 'crew');
    expect(r).toMatchObject({
      ok: false,
      code: 'converter',
      message: '“Crew API” is read by its converter.mjs, which is missing. Put it back, or choose where its details are read from instead.'
    });
    expect(api.seen).toHaveLength(1);
    expect(again.state.collections.team.entries).toEqual(before);
  });

  it('brings the pictures in an article’s text into the library, at their place, and never a secret put together from its parts', async () => {
    const article = {
      total: 1,
      skip: 0,
      items: [
        {
          sys: { id: 'post1', createdAt: '2026-03-04T10:00:00Z' },
          fields: {
            title: 'Opening day',
            body: {
              nodeType: 'document',
              content: [
                { nodeType: 'paragraph', content: [{ nodeType: 'text', value: 'Before.', marks: [] }] },
                {
                  nodeType: 'embedded-asset-block',
                  data: { target: { sys: { type: 'Link', linkType: 'Asset', id: 'pic' } } },
                  content: []
                },
                { nodeType: 'paragraph', content: [{ nodeType: 'text', value: 'After.', marks: [] }] }
              ]
            }
          }
        }
      ],
      includes: {
        Asset: [
          {
            sys: { id: 'pic' },
            fields: { title: 'The ribbon', file: { url: '//images.ctfassets.net/s/pic/ribbon.png', contentType: 'image/png' } }
          }
        ]
      }
    };
    const api = await server(() => ({ json: article }));
    const { s, deps, fetched, save } = await setup({ contentful: api.origin });
    const made = await s.apply(
      { operations: [{ type: 'collection.create', collectionId: 'news', name: 'News', route: '/news/' }] as EditOperation[] },
      { label: 'News' }
    );
    expect(made.error?.message).toBeUndefined();
    const draft: SourceSettingsDraft = {
      sourceId: 'news-cms',
      name: 'News CMS',
      adapter: 'contentful',
      collectionId: 'news',
      config: { spaceId: 'space1', contentType: 'post', credentials: { token: { $secret: 'cda' } } }
    };
    expect((await save(draft)).error?.message).toBeUndefined();
    expect(await syncSource(deps, 'news-cms')).toMatchObject({ ok: true, created: 1, images: 1 });
    expect(fetched).toEqual(['https://images.ctfassets.net/s/pic/ribbon.png']);
    const post = Object.values(s.state.collections.news.entries)[0];
    const [, picture] = post.body;
    expect(post.body.map((b) => b.type)).toEqual(['p', 'image', 'p']);
    expect(picture).toMatchObject({ type: 'image', alt: 'The ribbon' });
    expect(s.state.assets.assets[(picture as { assetId: string }).assetId]).toMatchObject({ kind: 'image' });

    // A converter that splits a saved secret over text runs the entry would join: refused, nothing written.
    const people = await server(() => ({ json: [{ id: 1 }] }));
    const halves = [SECRET.slice(0, 8), SECRET.slice(8)];
    const crew = await s.apply(
      { operations: [{ type: 'collection.create', collectionId: 'crew', name: 'Crew', route: '/crew/' }] as EditOperation[] },
      { label: 'Crew' }
    );
    expect(crew.error?.message).toBeUndefined();
    const split = {
      sourceId: 'crew',
      name: 'Crew API',
      adapter: 'rest',
      collectionId: 'crew',
      config: { url: people.origin },
      converter: `export function convert(items) { return items.map((i) => ({ externalId: String(i.id), title: 'Hi', body: [{ type: 'p', spans: [{ text: ${JSON.stringify(halves[0])} }, { text: ${JSON.stringify(halves[1])} }] }] })); }`
    } as SourceSettingsDraft;
    expect((await save(split)).error?.message).toBeUndefined();
    const leaked = await syncSource(deps, 'crew');
    expect(leaked).toMatchObject({ ok: false, code: 'secret' });
    expect(s.state.collections.crew.entries).toEqual({});
  });

  it('keeps a WordPress post’s relative links going where they went, and says each sync which links kept only their words (#1426)', async () => {
    const post = (id: number, title: string, html: string) => ({
      id,
      slug: `post-${id}`,
      status: 'publish',
      date_gmt: '2026-05-01T09:00:00',
      title: { rendered: title },
      link: `https://old.example/news/post-${id}/`,
      content: { rendered: html }
    });
    const visiting =
      '<p><a href="/visit/access/?from=notice">Access</a>, <a href="../calendar/">the calendar</a>, <a href="#quiet-hours">quiet hours</a> and <a href="https://example.org/map">the map</a>.</p>';
    let broken = '<p>Book <a href="javascript:book()">here</a>.</p>';
    const api = await server(() => ({
      json: [post(1, 'Visiting', visiting), post(2, 'Two', '<p>Two.</p>'), post(3, 'Three', '<p>Three.</p>'), post(4, 'Tickets', broken)],
      headers: { 'x-wp-totalpages': '1' }
    }));
    const { s, deps, test, save } = await setup();
    const made = await s.apply(
      { operations: [{ type: 'collection.create', collectionId: 'news', name: 'News', route: '/news/' }] as EditOperation[] },
      { label: 'News' }
    );
    expect(made.error?.message).toBeUndefined();
    const draft: SourceSettingsDraft = {
      sourceId: 'blog',
      name: 'Old blog',
      adapter: 'wordpress',
      collectionId: 'news',
      config: { url: api.origin }
    };
    // The Test names the post past the three it shows.
    const sample = await test(draft);
    expect(sample).toMatchObject({ ok: true, total: 4, created: 4, droppedLinks: { count: 1, records: 1, titles: ['Tickets'] } });
    if (!sample.ok) return;
    expect(sample.records).toHaveLength(3);

    expect((await save(draft)).error?.message).toBeUndefined();
    expect(await syncSource(deps, 'blog')).toMatchObject({
      ok: true,
      created: 4,
      droppedLinks: { count: 1, records: 1, titles: ['Tickets'] }
    });
    const entries = Object.values(s.state.collections.news.entries);
    const linksOf = (body: unknown) =>
      (body as Array<{ spans?: Array<{ text: string; link?: { type: string; target: string } }> }>).flatMap((b) =>
        (b.spans ?? []).map((x) => [x.text, x.link ? `${x.link.type} ${x.link.target}` : null])
      );
    const visited = entries.find((e) => e.title === 'Visiting')!;
    expect(linksOf(visited.body).filter(([, l]) => l)).toEqual([
      ['Access', 'url https://old.example/visit/access/?from=notice'],
      ['the calendar', 'url https://old.example/news/calendar/'],
      ['quiet hours', 'url https://old.example/news/post-1/#quiet-hours'],
      ['the map', 'url https://example.org/map']
    ]);
    const page = generateEntry(s.state, 'news', visited.id);
    for (const href of [
      'https://old.example/visit/access/?from=notice',
      'https://old.example/news/calendar/',
      'https://old.example/news/post-1/#quiet-hours',
      'https://example.org/map'
    ])
      expect(page).toContain(href);
    // Said again on a sync that changes nothing, until it is put right at the source.
    const revision = s.revision;
    expect(await syncSource(deps, 'blog')).toMatchObject({
      ok: true,
      created: 0,
      updated: 0,
      unchanged: 4,
      droppedLinks: { count: 1, records: 1, titles: ['Tickets'] }
    });
    expect(s.revision).toBe(revision);
    const tickets = entries.find((e) => e.title === 'Tickets')!.id;
    expect(linksOf(s.state.collections.news.entries[tickets].body)).toEqual([['Book here.', null]]);
    broken = '<p>Book <a href="/tickets/">here</a>.</p>';
    const fixed = await syncSource(deps, 'blog');
    expect(fixed).toMatchObject({ ok: true, created: 0, updated: 1, unchanged: 3 });
    expect(fixed).not.toHaveProperty('droppedLinks');
    // The same entry, its link now kept.
    expect(Object.keys(s.state.collections.news.entries)).toHaveLength(4);
    expect(linksOf(s.state.collections.news.entries[tickets].body)).toEqual([
      ['Book ', null],
      ['here', 'url https://old.example/tickets/'],
      ['.', null]
    ]);
  });

  it('syncs a Directus collection signed in with its token, and keeps every entry when a later page fails (#5362)', async () => {
    // A collection of the author's own schema, its primary key and title under names of their own, two records a page
    // at most however many are asked for.
    const members = [
      { member_uuid: 'm-1', full_name: 'Ana Ruiz', job: 'Architect' },
      { member_uuid: 'm-2', full_name: 'Ben Okafor', job: 'Engineer' },
      { member_uuid: 'm-3', full_name: 'Cy Tan', job: 'Planner' }
    ];
    let failing = false;
    const api = await server((url, auth) => {
      if (auth !== `Bearer ${SECRET}`) return { status: 403, json: { errors: [{ message: 'Forbidden' }] } };
      const offset = Number(url.searchParams.get('offset'));
      if (failing && offset > 0) return { status: 503, json: { errors: [{ message: 'Unavailable' }] } };
      return { json: { data: members.slice(offset, offset + 2), meta: { filter_count: members.length } } };
    });
    const { dir, s, deps, save } = await setup();
    const draft: SourceSettingsDraft = {
      sourceId: 'team-directus',
      name: 'Team (Directus)',
      adapter: 'directus',
      collectionId: 'team',
      config: { url: `${api.origin}/cms`, resource: 'team_members', sortField: 'member_uuid', credentials: { token: { $secret: 'cda' } } },
      mapping: { externalId: 'member_uuid', title: 'full_name', values: { role: 'job' } }
    };
    expect((await save(draft)).error?.message).toBeUndefined();
    expect(await syncSource(deps, 'team-directus')).toMatchObject({ ok: true, created: 3 });
    // Each page asked from the last record the one before it read.
    expect(api.seen.map((u) => new URL(u, 'http://x').searchParams.get('offset'))).toEqual(['0', '1', '2']);
    expect(api.seen.every((u) => u.startsWith('/cms/items/team_members?'))).toBe(true);
    const team = () => Object.values(s.state.collections.team.entries).map((e) => [e.title, e.values?.role, e.source?.externalId]);
    expect(team().sort()).toEqual([
      ['Ana Ruiz', 'Architect', 'm-1'],
      ['Ben Okafor', 'Engineer', 'm-2'],
      ['Cy Tan', 'Planner', 'm-3']
    ]);

    // The first page changed and a later one fails: nothing is changed, nothing unpublished, no file written.
    const before = structuredClone(s.state.collections.team.entries);
    const files = fileTimes(dir);
    const revision = s.revision;
    members[0].full_name = 'Ana Ruiz-Diaz';
    failing = true;
    const asked = api.seen.length;
    expect(await syncSource(deps, 'team-directus')).toMatchObject({ ok: false, code: 'network' });
    // The failure is the later page's: the changed first page was read, then the next asked from where it ended.
    expect(api.seen.slice(asked).map((u) => new URL(u, 'http://x').searchParams.get('offset'))).toEqual(['0', '1']);
    expect(s.state.collections.team.entries).toEqual(before);
    expect(s.revision).toBe(revision);
    expect(fileTimes(dir)).toEqual(files);
    expect((await readState(dir)).collections.team.entries).toEqual(before);
  });

  it('syncs a Ghost site’s posts across its pages, with their HTML, pictures, bylines and tags; a later page that fails changes nothing (#5361)', async () => {
    const post = (n: number, title: string, tags: string[]) => ({
      id: `g${n}`,
      title,
      slug: `post-${n}`,
      url: `https://ghost.example/news/post-${n}/`,
      html: `<p>Read <a href="/about/">about us</a> in <strong>${title}</strong>.</p>`,
      feature_image: `https://ghost.example/content/images/p${n}.png`,
      feature_image_alt: `Picture ${n}`,
      excerpt: `${title} in short`,
      published_at: `2026-05-0${n}T09:00:00.000Z`,
      updated_at: `2026-05-0${n}T10:00:00.000Z`,
      primary_author: { name: n === 1 ? 'Ana Ruiz' : 'Ben Okafor' },
      authors: n === 1 ? [{ name: 'Ana Ruiz' }, { name: 'Chloé Rive' }] : ([{ name: 'Ben Okafor' }] as unknown),
      tags: [...tags.map((name) => ({ name, visibility: 'public' })), { name: '#import', visibility: 'internal' }]
    });
    let first = post(1, 'Lisbon', ['Travel']);
    let failing = false;
    const api = await server((url) => {
      const page = Number(url.searchParams.get('page'));
      if (url.searchParams.get('key') !== SECRET) return { status: 401, json: { errors: [{ message: 'Unknown Content API Key' }] } };
      if (page === 2 && failing) return { status: 500, json: { errors: [{ message: 'Internal' }] } };
      return {
        json: {
          posts: [page === 1 ? first : post(2, 'Soup', ['Food', 'Travel'])],
          meta: { pagination: { page, limit: 100, pages: 2, total: 2 } }
        }
      };
    });
    const { s, deps, fetched, test, save } = await setup();
    const made = await s.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'news', name: 'News', route: '/news/' },
          { type: 'collection.createTerm', collectionId: 'news', taxonomyId: 'tags', label: 'Travel', termId: 'travel' },
          { type: 'collection.createTerm', collectionId: 'news', taxonomyId: 'tags', label: 'Food', termId: 'food' }
        ] as EditOperation[]
      },
      { label: 'News' }
    );
    expect(made.error?.message).toBeUndefined();
    const draft: SourceSettingsDraft = {
      sourceId: 'ghost',
      name: 'Ghost blog',
      adapter: 'ghost',
      collectionId: 'news',
      config: { url: api.origin, credentials: { token: { $secret: 'cda' } } },
      mapping: { terms: { tags: 'tags' } }
    };
    expect(await test(draft)).toMatchObject({ ok: true, total: 2, created: 2 });
    expect((await save(draft)).error?.message).toBeUndefined();
    expect(await syncSource(deps, 'ghost')).toMatchObject({ ok: true, created: 2 });
    const entries = () => Object.values(s.state.collections.news.entries).sort((a, b) => a.title.localeCompare(b.title));
    const [lisbon, soup] = entries();
    expect(lisbon).toMatchObject({
      title: 'Lisbon',
      slug: 'post-1',
      // Every author, in Ghost's order (#6184).
      authors: [{ credit: 'Ana Ruiz' }, { credit: 'Chloé Rive' }],
      excerpt: 'Lisbon in short',
      terms: { tags: ['travel'] }
    });
    expect(soup).toMatchObject({ title: 'Soup', authors: [{ credit: 'Ben Okafor' }], terms: { tags: ['food', 'travel'] } });
    expect(lisbon.body).toEqual([
      {
        type: 'p',
        spans: [
          { text: 'Read ' },
          { text: 'about us', link: { type: 'url', target: 'https://ghost.example/about/' } },
          { text: ' in ' },
          { text: 'Lisbon', strong: true },
          { text: '.' }
        ]
      }
    ]);
    expect(lisbon.featuredImage).toBeTruthy();
    expect(fetched).toEqual(
      expect.arrayContaining(['https://ghost.example/content/images/p1.png', 'https://ghost.example/content/images/p2.png'])
    );
    // The first page changes and the second will not load: no entry changes, and none is taken for gone.
    const before = JSON.stringify(s.state.collections.news.entries);
    const revision = s.revision;
    first = post(1, 'Lisbon again', []);
    failing = true;
    const cut = await syncSource(deps, 'ghost');
    expect(cut).toMatchObject({ ok: false });
    expect(JSON.stringify(cut)).not.toContain(SECRET);
    expect(s.revision).toBe(revision);
    expect(JSON.stringify(s.state.collections.news.entries)).toBe(before);
    // Read whole again, the change lands.
    failing = false;
    expect(await syncSource(deps, 'ghost')).toMatchObject({ ok: true, created: 0, updated: 1, unchanged: 1 });
    expect(entries().map((e) => e.title)).toEqual(['Lisbon again', 'Soup']);
    expect(JSON.stringify(s.state.sources)).not.toContain(SECRET);
    // A byline Ghost sends that cannot be read fails the sync and keeps every post's, even beside a change that can be
    // (#6184); an empty list then clears that post's alone.
    const kept = JSON.stringify(s.state.collections.news.entries);
    const keptRevision = s.revision;
    first = { ...post(1, 'Lisbon once more', []), authors: [{ name: 'Ana Ruiz' }, { slug: 'chloe' }] };
    expect(await syncSource(deps, 'ghost')).toMatchObject({ ok: false, code: 'invalid' });
    expect(s.revision).toBe(keptRevision);
    expect(JSON.stringify(s.state.collections.news.entries)).toBe(kept);
    first = { ...post(1, 'Lisbon again', []), authors: [] };
    expect(await syncSource(deps, 'ghost')).toMatchObject({ ok: true, updated: 1, unchanged: 1 });
    expect(entries().map((e) => e.authors)).toEqual([undefined, [{ credit: 'Ben Okafor' }]]);
  });

  it('brings a Ghost publication’s article links and footnotes home as it is detached, and names what cannot come (#6187)', async () => {
    // 107 posts over two pages at /journal/dispatches/, linked as Ghost writes them.
    const at = (slug: string) => `https://ghost.example/journal/dispatches/${slug}/`;
    const slug = (n: number) => (n === 1 ? 'what-the-benches-taught-us' : n === 2 ? 'reading-room' : `story-${n}`);
    const html = (n: number) =>
      n === 0
        ? [
            `<p>See <a href="../${slug(1)}/#plans">the plans</a>, <a href="${at(slug(2))}?edition=08#meet">the meeting</a> and <a href="https://elsewhere.example/a/">a friend</a>.</p>`,
            `<div class="kg-card kg-button-card kg-align-center"><a href="${at(slug(106))}" class="kg-btn kg-btn-accent">Read the last one</a></div>`,
            `<p>Or <a href="https://ghost.example/journal/content/files/2026/05/plan.pdf">the file</a> and <a href="${at(slug(2))}#gone">a section it lost</a>.</p>`
          ].join('')
        : n === 1
          ? '<h2 id="plans">Plans</h2><p>Drawn up.</p>'
          : n === 2
            ? '<h2 id="meet">Where we meet</h2><p>Here<sup id="fnref-1"><a href="#fn-1">1</a></sup>.</p><ol><li id="fn-1">A note. <a href="#fnref-1">Back</a></li></ol>'
            : `<p>Story ${n}, after <a href="${at(slug(0))}">the first</a>.</p>`;
    const posts = Array.from({ length: 107 }, (_, n) => ({
      id: `g${n}`,
      title: `Story ${n}`,
      slug: slug(n),
      url: at(slug(n)),
      html: html(n),
      authors: [{ name: 'Ana Ruiz' }],
      published_at: '2026-05-01T09:00:00.000Z'
    }));
    const api = await server((url) => {
      const page = Number(url.searchParams.get('page'));
      return {
        json: { posts: posts.slice((page - 1) * 100, page * 100), meta: { pagination: { page, limit: 100, pages: 2, total: 107 } } }
      };
    });
    const { s, deps, save } = await setup();
    const made = await s.apply(
      {
        operations: [{ type: 'collection.create', collectionId: 'journal', name: 'Journal', route: '/blog/' }] as EditOperation[]
      },
      { label: 'Journal' }
    );
    expect(made.error?.message).toBeUndefined();
    const draft: SourceSettingsDraft = {
      sourceId: 'ghost',
      name: 'Ghost blog',
      adapter: 'ghost',
      collectionId: 'journal',
      config: { url: api.origin, credentials: { token: { $secret: 'cda' } } }
    };
    expect((await save(draft)).error?.message).toBeUndefined();
    const first = await syncSource(deps, 'ghost');
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, created: 107 });
    const post = (n: number) => Object.values(s.state.collections.journal.entries).find((e) => e.title === `Story ${n}`)!;
    const links = (n: number) => [...JSON.stringify(post(n).body).matchAll(/"link":(\{[^{}]*\})/g)].map((m) => JSON.parse(m[1]) as unknown);
    // Synced, the source is still the original: every link goes there.
    expect(links(2)).toEqual([
      { type: 'url', target: `${at('reading-room')}#fn-1` },
      { type: 'url', target: `${at('reading-room')}#fnref-1` }
    ]);
    const synced = structuredClone(s.state.collections.journal);
    const ids = [0, 1, 2, 106].map((n) => post(n).id);

    const home = linksHome(s.state, 'journal');
    // The first story's three, the two notes', and the 104 stories that link to the first.
    expect(home.links).toBe(3 + 2 + 104);
    const left = [
      { entryId: ids[0], url: 'https://ghost.example/journal/content/files/2026/05/plan.pdf' },
      { entryId: ids[0], url: `${at('reading-room')}#gone` }
    ];
    expect(home.left).toEqual(left);
    const detached = await s.apply({ operations: detachOps(s.state, 'journal', true) }, { label: 'Detach' });
    expect(detached.error?.message).toBeUndefined();
    const came = [
      { type: 'entry', target: ids[1], anchor: 'plans' },
      { type: 'entry', target: ids[2], anchor: 'meet', query: '?edition=08' },
      { type: 'url', target: 'https://elsewhere.example/a/' },
      { type: 'entry', target: ids[3] },
      ...left.map((l) => ({ type: 'url', target: l.url }))
    ];
    expect(links(0)).toEqual(came);
    expect(links(2)).toEqual([
      { type: 'anchor', target: 'fn-1' },
      { type: 'anchor', target: 'fnref-1' }
    ]);
    // Project health names what still goes there, on the one story that has it.
    const behind = validateState(s.state).filter((d) => d.code === 'ENTRY_LINKS_TO_SOURCE');
    expect(behind.map((d) => d.owner?.id)).toEqual([ids[0]]);
    for (const l of left) expect(behind[0].message).toContain(l.url);
    expect(sectionLinkIssues(s.state).missing).toEqual([]);

    // Undone, it is synced again as it was; done again, the links are home again.
    const detachedState = structuredClone(s.state.collections.journal);
    const undone = await s.undo();
    expect(undone.error?.message).toBeUndefined();
    expect(s.state.collections.journal).toEqual(synced);
    expect((await s.redo()).error?.message).toBeUndefined();
    expect(s.state.collections.journal).toEqual(detachedState);
    // And they follow an entry whose address changes.
    const moved = await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'journal', entryId: ids[1], slug: 'benches' }] as EditOperation[] },
      { label: 'Rename' }
    );
    expect(moved.error?.message).toBeUndefined();
    expect(resolveLink(came[0] as LinkValue, { state: s.state })).toMatchObject({ href: '/blog/benches/#plans' });
    expect(resolveLink(came[1] as LinkValue, { state: s.state })).toMatchObject({ href: '/blog/reading-room/?edition=08#meet' });
  });

  it('never names the records whose dropped links, put in words together, spell a secret (#1426)', () => {
    const result = {
      records: [
        { externalId: '1', title: 'cedar-tree' },
        { externalId: '2', title: 'orchid-bloom' }
      ],
      droppedLinks: { count: 2, records: 2, first: [0, 1] }
    };
    expect(droppedLinksOf(result, [])).toEqual({ droppedLinks: { count: 2, records: 2, titles: ['cedar-tree', 'orchid-bloom'] } });
    expect(droppedLinksOf(result, ['cedar-tree” and “orchid-bloom'])).toEqual({ droppedLinks: { count: 2, records: 2, titles: [] } });
    expect(droppedLinksOf({ records: result.records }, [])).toEqual({});
  });

  it('refuses a converter that may not run, or records the collection cannot hold, at the Test, with every file left as it was', async () => {
    const api = await server(() => ({ json: [{ id: 1, name: 'Eve' }] }));
    const { dir, test } = await setup();
    const before = fileTimes(dir);
    const base: SourceSettingsDraft = {
      sourceId: 'crew',
      name: 'Crew API',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: api.origin }
    };
    const unsafe = await test({
      ...base,
      converter: 'import { readFileSync } from "node:fs";\nexport function convert(items) { return items; }'
    });
    expect(unsafe).toMatchObject({ ok: false, code: 'converter' });
    expect(unsafe.ok === false && unsafe.message).toMatch(/Line 1: It imports a module/);
    // Refused before the source is asked anything.
    expect(api.seen).toEqual([]);
    const wrong = await test({
      ...base,
      converter:
        'export function convert(items) { return items.map((i) => ({ externalId: String(i.id), title: i.name, values: { salary: 100 } })); }'
    });
    expect(wrong).toMatchObject({ ok: false, code: 'invalid' });
    expect(wrong.ok === false && wrong.message).toMatch(/“Crew API” could not be synced as it is: .*no field "salary"/);
    const untitled = await test({ ...base, mapping: { title: 'fullName' } });
    expect(untitled).toMatchObject({ ok: false, code: 'invalid' });
    expect(untitled.ok === false && untitled.message).toMatch(/record 1 has no title at fullName/);
    // What the source sent is shown with each refusal it was read for (#2247), and never with one made before it was asked.
    expect(unsafe).not.toHaveProperty('raw');
    expect(wrong).toMatchObject({ raw: [{ id: 1, name: 'Eve' }] });
    expect(untitled).toMatchObject({ raw: [{ id: 1, name: 'Eve' }] });
    expect(fileTimes(dir)).toEqual(before);
  });

  it('shows the records a first Test read when it fails on keys that are not id and title (#2247)', async () => {
    const vendors = [
      { vendor_uuid: 'v-1', company_title: 'Acme' },
      { vendor_uuid: 'v-2', company_title: 'Globex' },
      { vendor_uuid: 'v-3', company_title: 'Initech' },
      { vendor_uuid: 'v-4', company_title: 'Umbrella' }
    ];
    const api = await server(() => ({ json: vendors }));
    const { s, test } = await setup();
    const base: SourceSettingsDraft = {
      sourceId: 'vendors',
      name: 'Vendors',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: api.origin }
    };
    const first = vendors.slice(0, 3);
    // Detail by detail, read with the defaults: no record has an id.
    const mapped = await test(base);
    expect(mapped).toMatchObject({ ok: false, code: 'invalid', raw: first });
    // The script a new source starts from: a record with no id has none, rather than one named "undefined".
    const templated = await test({ ...base, converter: converterTemplate(s.state.collections.team.settings) });
    expect(templated).toMatchObject({ ok: false, code: 'invalid', raw: first });
    expect(templated.ok === false && templated.message).toMatch(/has no ID/);
    expect(templated.ok === false && templated.message).not.toMatch(/undefined/);
    // A script that throws on them.
    const thrown = await test({ ...base, converter: 'export function convert(items) { return items.map((i) => i.missing.key); }' });
    expect(thrown).toMatchObject({ ok: false, code: 'converter', raw: first });
    // The same keys read where they are pass.
    expect(await test({ ...base, mapping: { externalId: 'vendor_uuid', title: 'company_title' } })).toMatchObject({
      ok: true,
      total: 4,
      raw: first
    });
  });

  it('shows the record a failed Test names, past the first few, as the source sent it (#6232)', async () => {
    const posts = Array.from({ length: 107 }, (_, i) => ({ id: `post-${i + 1}`, title: `Post ${i + 1}`, published_at: '2026-11-18' }));
    let answer: unknown[] = posts;
    const api = await server(() => ({ json: answer }));
    const { test } = await setup();
    const asked: SourceSettingsDraft = {
      sourceId: 'posts',
      name: 'Posts',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: api.origin }
    };
    const base: SourceSettingsDraft = { ...asked, mapping: { externalId: 'id', title: 'title', publishedAt: 'published_at' } };
    const first = posts.slice(0, 3);
    // A date that can't be read, at record 102: that record comes with the first few.
    answer = posts.map((p, i) => (i === 101 ? { ...p, published_at: 'date to be set' } : p));
    const dated = await test(base);
    expect(dated).toMatchObject({
      ok: false,
      code: 'invalid',
      raw: first,
      stoppedOn: { index: 101, record: { id: 'post-102', title: 'Post 102', published_at: 'date to be set' } }
    });
    expect(dated.ok === false && dated.message).toMatch(/record 102’s published date at published_at is not a date/);
    // An empty title, at record 100.
    answer = posts.map((p, i) => (i === 99 ? { ...p, title: '' } : p));
    expect(await test(base)).toMatchObject({ ok: false, raw: first, stoppedOn: { index: 99, record: { id: 'post-100', title: '' } } });
    // One among the first few is named by its place there.
    answer = posts.map((p, i) => (i === 1 ? { ...p, title: '' } : p));
    expect(await test(base)).toMatchObject({ ok: false, stoppedOn: { index: 1, record: { id: 'post-2', title: '' } } });
    // Never one that holds one of the user's secrets, though the first few are still shown.
    answer = posts.map((p, i) => (i === 101 ? { ...p, title: '', note: `echoed ${SECRET}` } : p));
    const secret = await test(base);
    expect(secret).toMatchObject({ ok: false, raw: first });
    expect(secret).not.toHaveProperty('stoppedOn');
    expect(JSON.stringify(secret)).not.toContain(SECRET);
    // A script's records are not those the source sent: none is named as the one it stopped on.
    answer = posts.map((p, i) => (i === 101 ? { ...p, title: '' } : p));
    const converted = await test({
      ...asked,
      converter: 'export function convert(items) { return items.map((i) => ({ externalId: i.id, title: i.title })); }'
    });
    expect(converted).toMatchObject({ ok: false, raw: first });
    expect(converted).not.toHaveProperty('stoppedOn');
    // Nor does a failure that names no one record.
    answer = posts.map((p, i) => (i === 101 ? { ...p, id: 'post-1' } : p));
    const twice = await test(base);
    expect(twice.ok === false && twice.message).toMatch(/two records have the same ID/);
    expect(twice).not.toHaveProperty('stoppedOn');
  });

  it('names the terms the records name that a grouping lacks, never one of the user’s secrets (#3038)', async () => {
    const dishes = [
      { id: 1, name: 'Soup', course: 'Starters' },
      { id: 2, name: 'Pie', course: 'Mains' },
      { id: 3, name: 'Tart', course: 'starters' },
      // Past the records a Test shows, and from secrets this source is never sent.
      { id: 4, name: 'Cake', course: SECRET },
      { id: 5, name: 'Fudge', course: `Spiced ${SECRET} and more words past what is said whole` },
      { id: 6, name: 'Salad', course: 'Sides' }
    ];
    const api = await server(() => ({ json: dishes }));
    const { s, test } = await setup();
    const made = await s.apply(
      {
        operations: [
          { type: 'collection.createTerm', collectionId: 'team', taxonomyId: 'categories', label: 'Starters' }
        ] as EditOperation[]
      },
      { label: 'Add a course' }
    );
    expect(made.error?.message).toBeUndefined();
    const failed = await test({
      sourceId: 'menu',
      name: 'Menu',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: api.origin },
      mapping: { externalId: 'id', title: 'name', terms: { categories: 'course' } }
    });
    expect(failed).toMatchObject({ ok: false, code: 'invalid', raw: dishes.slice(0, 3) });
    const message = failed.ok === false ? failed.message : '';
    expect(message).toBe(
      '“Menu” could not be tested: the source sent records that cannot be entries (the categories grouping is missing “Mains”, “[secret]”, “Sides” and 1 more, named at course from record 2: add them in Content, then sync again).'
    );
    expect(message).not.toContain(SECRET.slice(0, 8));
  });

  it('never shows the records a failed Test read when they hold one of the user’s secrets (#2247)', async () => {
    for (const echoed of [
      { vendor_uuid: 'v-1', [SECRET]: 'echoed as a key' },
      { vendor_uuid: 'v-1', note: `echoed ${SECRET} as a value` }
    ]) {
      const api = await server(() => ({ json: [echoed] }));
      const { test } = await setup();
      const failed = await test({
        sourceId: 'vendors',
        name: 'Vendors',
        adapter: 'rest',
        collectionId: 'team',
        config: { url: api.origin }
      });
      expect(failed).toMatchObject({ ok: false });
      expect(failed).not.toHaveProperty('raw');
      expect(JSON.stringify(failed)).not.toContain(SECRET);
    }
  });

  it('shows the reply a Test found no list of records in, with every secret taken out (#3048)', async () => {
    const departments = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, name: `Department ${i + 1}` }));
    const api = await server(() => ({
      json: {
        clinic: { name: 'North', note: `echoed ${SECRET} as a value`, [SECRET]: 'echoed as a key', tokens: { [SECRET]: [{ id: 1 }] } },
        departments
      }
    }));
    const { s, test } = await setup();
    const base: SourceSettingsDraft = {
      sourceId: 'depts',
      name: 'Departments',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: api.origin }
    };
    // Detail by detail, with no path or a wrong one, and by a script: the reply never reaches the script.
    for (const draft of [
      base,
      { ...base, config: { ...base.config, itemsPath: 'clinic.departments' } },
      { ...base, converter: converterTemplate(s.state.collections.team.settings) }
    ]) {
      const failed = await test(draft);
      expect(failed).toMatchObject({ ok: false, code: 'invalid' });
      if (failed.ok) throw new Error('The Test passed');
      expect(failed.message).toMatch(/no list of records/);
      expect(failed).not.toHaveProperty('raw');
      expect(failed.reply?.paths).toEqual(['departments']);
      expect(failed.reply?.clipped).toBe(true);
      expect(failed.reply?.value).toEqual({
        clinic: { name: 'North', note: 'echoed [secret] as a value', tokens: {} },
        departments: [...departments.slice(0, 3), '(37 more not shown here.)']
      });
      expect(JSON.stringify(failed)).not.toContain(SECRET);
    }
    // Read where the reply says, its records pass.
    expect(await test({ ...base, config: { ...base.config, itemsPath: 'departments' }, mapping: { title: 'name' } })).toMatchObject({
      ok: true,
      total: 40
    });
  });

  it('never shows a reply that still holds a secret once its text is taken out (#3048)', async () => {
    // A secret written in another case is one the slug of an entry would hold: nothing of the reply is shown.
    // So is one sent back in halves, a name and its value, or a list's path that spells it.
    const halves = [SECRET.slice(0, 8), SECRET.slice(8)];
    for (const json of [{ clinic: { note: SECRET.toUpperCase() } }, { clinic: { [halves[0]]: halves[1] } }]) {
      const api = await server(() => ({ json }));
      const { test } = await setup();
      const failed = await test({
        sourceId: 'depts',
        name: 'Departments',
        adapter: 'rest',
        collectionId: 'team',
        config: { url: api.origin }
      });
      expect(failed).toMatchObject({ ok: false, code: 'invalid' });
      expect(failed).not.toHaveProperty('reply');
    }
    // A safe reply beside it is shown, with its list.
    const safe = await server(() => ({ json: { clinic: { note: 'open' }, staff: [{ id: 1 }] } }));
    const { test } = await setup();
    expect(
      await test({ sourceId: 'depts', name: 'Departments', adapter: 'rest', collectionId: 'team', config: { url: safe.origin } })
    ).toMatchObject({ ok: false, reply: { paths: ['staff'] } });
    const spelled = await server(() => ({ json: { [halves[0]]: { [halves[1]]: [{ id: 1 }] }, staff: [{ id: 2 }] } }));
    const split = await test({
      sourceId: 'depts',
      name: 'Departments',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: spelled.origin }
    });
    expect(JSON.stringify(split)).not.toContain(halves[1]);
  });

  it('detaches into a local collection: no source on the collection or its entries, which are edited as any other', async () => {
    const api = await server(() => ({ json: cda }));
    const { dir, s, deps, save } = await setup({ contentful: api.origin });
    expect((await save(contentful())).error?.message).toBeUndefined();
    expect(await syncSource(deps, 'team-cms')).toMatchObject({ ok: true, created: 2 });
    const ids = Object.keys(s.state.collections.team.entries);
    const detached = await s.apply({ operations: detachOps(s.state, 'team') }, { label: 'Detach' });
    expect(detached.error?.message).toBeUndefined();
    expect(s.state.collections.team.settings).not.toHaveProperty('sourceId');
    expect(s.state.sources ?? {}).not.toHaveProperty('team-cms');
    expect(existsSync(join(dir, 'siteorigin/sources/team-cms'))).toBe(false);
    for (const id of ids) {
      expect(s.state.collections.team.entries[id]).not.toHaveProperty('source');
      expect(JSON.parse(readFileSync(join(dir, `siteorigin/collections/team/entries/${id}.json`), 'utf8'))).not.toHaveProperty('source');
    }
    const edit = await s.apply(
      { operations: [{ type: 'entry.update', collectionId: 'team', entryId: ids[0], title: 'Edited here' }] },
      { label: 'Edit' }
    );
    expect(edit.error?.message).toBeUndefined();
    // Undone (the edit, then the detach), the collection is synced from its source again, each entry saying so.
    await s.undo();
    const back = await s.undo();
    expect(back.error?.message).toBeUndefined();
    expect(s.state.collections.team.settings.sourceId).toBe('team-cms');
    for (const id of ids) expect(s.state.collections.team.entries[id].source?.sourceId).toBe('team-cms');
  });
});
