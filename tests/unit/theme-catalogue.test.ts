/**
 * The theme catalogue in the main process (#4985): a fixture catalogue signed with a test key, served on loopback
 * through the app's own fetch (safe-fetch-harness.ts), fetched, verified, saved and offered to the editor, and every way
 * a check can end: a fresh index, an unchanged one (304), an offline launch with a saved copy, a rolled-back sequence,
 * a bad signature, an expired index and an incompatible release. Then where a launch reads it from, and searching it.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_VERSION } from '@shared/types';
import { PACK_FORMAT } from '@catalogue/pack';
import type { AppCompatibility, CatalogueIndex, CatalogueRelease } from '@catalogue/catalogue-index';
import {
  MORE_ONLINE,
  NEEDS_DOWNLOAD,
  NOTHING_TO_DOWNLOAD,
  catalogueChoiceProblem,
  catalogueEntries,
  installedState,
  searchThemeCatalogue,
  themeChoices,
  type LoadedThemes,
  type ThemeCatalogueView
} from '@catalogue/theme-catalogue';
import { signCatalogueIndex } from '../../src/main/packs/catalogue-index';
import { newPackKeyPair } from '../../src/main/packs/signing';
import {
  CATALOGUE_CHECK_INTERVAL_MS,
  CATALOGUE_FIRST_CHECK_MS,
  createThemeCatalogue,
  type ThemeCatalogueOptions
} from '../../src/main/packs/theme-catalogue';
import {
  CATALOGUE_CACHE_FILE,
  fileCatalogueStore,
  memoryCatalogueStore,
  parseCatalogueCache,
  type ThemeCatalogueCacheRecord,
  type ThemeCatalogueStore
} from '../../src/main/packs/theme-catalogue-cache';
import {
  CATALOGUE_INDEX_FILE,
  FIXTURE_KEY_FILE,
  FIXTURE_KEY_ID,
  catalogueIndexUrl,
  themeCatalogueSource
} from '../../src/main/packs/theme-catalogue-source';
import { serve, testNetwork, type TestServer } from './safe-fetch-harness';

const KEY_ID = 'test-catalogue';
const keys = newPackKeyPair();
const trusted = () => ({ [KEY_ID]: keys.publicKey });
const APP: AppCompatibility = { version: '1.2.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION };
const URL_ = 'https://themes.example.com/catalogue/index.json';
const NOW = new Date('2026-12-08T12:00:00Z');
const digestOf = (c: string) => c.repeat(64);
const NOTHING_LOADED: LoadedThemes = { packs: [], committed: new Set() };

function release(version: string, digest: string, over: Partial<CatalogueRelease> = {}): CatalogueRelease {
  return {
    version,
    archive: { url: `https://themes.example.com/aurora/${version}.sopack`, size: 2048, sha256: digestOf('e') },
    digest,
    publishedAt: '2026-11-01T09:00:00Z',
    status: 'listed',
    compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '1.0.0' } },
    offers: {
      siteKits: [
        {
          id: 'business',
          name: 'Business',
          description: 'A small business site.',
          siteTypes: ['business'],
          tags: ['services'],
          pages: [{ key: 'home', title: 'Home' }],
          variation: 'dusk',
          samplePictures: true
        }
      ],
      defaultKit: 'business',
      styleVariations: [{ id: 'dusk', name: 'Dusk', swatches: ['#101820'] }],
      fonts: ['Inter'],
      covers: [
        {
          kit: 'business',
          page: 'home',
          viewport: 'desktop',
          url: `https://themes.example.com/aurora/${version}/home.webp`,
          size: 40960,
          sha256: digestOf('f'),
          width: 1280,
          height: 800,
          alt: 'The Business kit home page'
        }
      ]
    },
    ...over
  };
}

function index(over: Partial<CatalogueIndex> = {}): CatalogueIndex {
  return {
    format: 1,
    sequence: 5,
    issuedAt: '2026-12-01T00:00:00Z',
    expiresAt: '2026-12-15T00:00:00Z',
    revoked: [],
    themes: [
      {
        id: 'aurora',
        name: 'Aurora',
        description: 'A calm theme for studios.',
        author: 'SiteOrigin',
        license: 'GPL-3.0-or-later',
        tags: ['calm', 'portfolio'],
        releases: [release('1.0.0', digestOf('a')), release('1.1.0', digestOf('b'))]
      }
    ],
    ...over
  };
}

const signed = (i: CatalogueIndex) => signCatalogueIndex(i, keys.privateKey, KEY_ID);

/** The catalogue's server: the file it publishes now, under an ETag of its own, or no answer at all. */
interface Publisher {
  file: string;
  etag: string;
  status?: number;
  /** Send the index from another address instead. */
  redirect?: string;
  /** The ETag a 304 is sent with, when not the one asked about. */
  notModifiedTag?: string;
}

const servers: TestServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function publish(first: CatalogueIndex, etag = '"v1"') {
  const published: Publisher = { file: signed(first), etag };
  const server = await serve((req: IncomingMessage, res: ServerResponse) => {
    if (published.status) return void res.writeHead(published.status).end();
    if (published.redirect && req.url !== new URL(published.redirect).pathname)
      return void res.writeHead(302, { location: published.redirect }).end();
    if (req.headers['if-none-match'] === published.etag)
      return void res.writeHead(304, { etag: published.notModifiedTag ?? published.etag }).end();
    res.writeHead(200, { 'content-type': 'application/json', etag: published.etag }).end(published.file);
  });
  servers.push(server);
  return { published, server, net: testNetwork({ port: server.port }) };
}

/** A catalogue with its own clock and timers: `timers` holds what it asked to be woken for, by delay. */
function catalogue(over: Partial<ThemeCatalogueOptions> & Pick<ThemeCatalogueOptions, 'fetch'>) {
  const clock = { now: NOW };
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const views: ThemeCatalogueView[] = [];
  const logs: string[] = [];
  const store = memoryCatalogueStore();
  const service = createThemeCatalogue({
    source: { kind: 'remote', url: URL_ },
    store,
    app: APP,
    loaded: () => NOTHING_LOADED,
    keys: trusted,
    now: () => clock.now,
    setTimeout: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimeout: (t) => void ((t as { cleared: boolean }).cleared = true),
    onChange: (v) => views.push(v),
    log: (m) => logs.push(m),
    ...over
  });
  return { service, clock, timers, views, logs, store: (over.store as ReturnType<typeof memoryCatalogueStore>) ?? store };
}

/** A record as a launch that accepted `i` would have saved it. */
async function savedAfter(i: CatalogueIndex, etag = '"v1"', checkedAt = NOW.toISOString()): Promise<ThemeCatalogueCacheRecord> {
  const { net } = await publish(i, etag);
  const first = catalogue({ fetch: net.fetch });
  await first.service.check();
  first.service.dispose();
  const record = first.store.record!;
  return { ...record, copy: { ...record.copy!, checkedAt, fetchedAt: checkedAt } };
}

describe('checking the catalogue', () => {
  it('fetches a fresh index, verifies it, saves it with its history and offers its themes', async () => {
    const { net, server } = await publish(index());
    const { service, store, views } = catalogue({ fetch: net.fetch });
    await service.check();
    const view = await service.view();
    expect(view).toMatchObject({ state: 'fresh', checkedAt: NOW.toISOString(), index: { sequence: 5 } });
    expect(view.themes).toHaveLength(1);
    const [aurora] = view.themes;
    expect(aurora).toMatchObject({ id: 'aurora', name: 'Aurora', license: 'GPL-3.0-or-later', installed: { state: 'not-installed' } });
    // Newest first, each with what it offers, and never the archive the main process alone downloads.
    expect(aurora.releases.map((r) => r.version)).toEqual(['1.1.0', '1.0.0']);
    expect(aurora.releases[0].offers.siteKits[0].siteTypes).toEqual(['business']);
    expect(aurora.releases[0].offers.covers[0]).toMatchObject({ kit: 'business', page: 'home', width: 1280 });
    expect(aurora.releases[0]).not.toHaveProperty('archive');
    expect(server.requests[0].headers['if-none-match']).toBeUndefined();
    expect(store.record).toMatchObject({ seen: { sequence: 5 }, copy: { url: URL_, etag: '"v1"', fetchedAt: NOW.toISOString() } });
    expect(Buffer.from(store.record!.copy!.file, 'base64').toString()).toBe(signed(index()));
    expect(store.record!.seen.releases).toEqual({ 'aurora@1.0.0': digestOf('a'), 'aurora@1.1.0': digestOf('b') });
    expect(views.at(-1)).toEqual(view);
  });

  it('asks again with the ETag, and takes a 304 as the copy confirmed without fetching it', async () => {
    const { net, server } = await publish(index());
    const { service, store, clock } = catalogue({ fetch: net.fetch });
    await service.check();
    const { fetchedAt, file } = store.record!.copy!;
    clock.now = new Date(NOW.getTime() + CATALOGUE_CHECK_INTERVAL_MS);
    await service.check();
    expect(server.requests).toHaveLength(2);
    expect(server.requests[1].headers['if-none-match']).toBe('"v1"');
    expect(await service.view()).toMatchObject({ state: 'fresh', checkedAt: clock.now.toISOString(), index: { sequence: 5 } });
    expect(store.record!.copy).toEqual({ file, url: URL_, etag: '"v1"', fetchedAt, checkedAt: clock.now.toISOString() });
  });

  it('never takes a 304 that names another version than the one asked about as a confirmation', async () => {
    const { net, published } = await publish(index());
    const { service, store, clock } = catalogue({ fetch: net.fetch });
    await service.check();
    const record = structuredClone(store.record);
    published.notModifiedTag = '"v2"';
    clock.now = new Date(NOW.getTime() + CATALOGUE_CHECK_INTERVAL_MS);
    await service.check();
    expect(await service.view()).toMatchObject({
      state: 'stale',
      checkedAt: NOW.toISOString(),
      reason: expect.stringMatching(/another version/)
    });
    expect(store.record).toEqual(record);
    // A tag too long to keep names no version, and confirms nothing either.
    published.notModifiedTag = `"${'a'.repeat(200)}"`;
    await service.check();
    expect(await service.view()).toMatchObject({
      state: 'stale',
      checkedAt: NOW.toISOString(),
      reason: expect.stringMatching(/without naming the version/)
    });
    // The same version, weakly compared, still confirms it.
    published.notModifiedTag = 'W/"v1"';
    await service.check();
    expect(await service.view()).toMatchObject({ state: 'fresh', checkedAt: clock.now.toISOString() });
  });

  it('fetches the index only at its own address, never through a redirect', async () => {
    const { net, published, server } = await publish(index());
    published.redirect = 'https://themes.example.com/elsewhere/index.json';
    const { service, store } = catalogue({ fetch: net.fetch });
    await service.check();
    expect(server.requests.map((r) => r.url)).toEqual(['/catalogue/index.json']);
    expect(await service.view()).toMatchObject({ state: 'unavailable', reason: expect.stringMatching(/could not be checked/) });
    expect(store.record).toBeNull();
  });

  it('takes a newer index in the place of the one it has', async () => {
    const { net, published } = await publish(index());
    const { service, store } = catalogue({ fetch: net.fetch });
    await service.check();
    const newer = index({
      sequence: 6,
      themes: [{ ...index().themes[0], releases: [...index().themes[0].releases, release('1.2.0', digestOf('c'))] }]
    });
    Object.assign(published, { file: signed(newer), etag: '"v2"' });
    await service.check();
    const view = await service.view();
    expect(view).toMatchObject({ state: 'fresh', index: { sequence: 6 } });
    expect(view.themes[0].releases.map((r) => r.version)).toEqual(['1.2.0', '1.1.0', '1.0.0']);
    expect(store.record).toMatchObject({ seen: { sequence: 6 }, copy: { etag: '"v2"' } });
  });

  it('shows the saved copy at an offline launch, as stale once the check fails', async () => {
    const saved = await savedAfter(index(), '"v1"', new Date(NOW.getTime() - 2 * CATALOGUE_CHECK_INTERVAL_MS).toISOString());
    const offline = testNetwork();
    const { service, store } = catalogue({ fetch: offline.fetch, store: memoryCatalogueStore(saved) });
    // Before the first check: a copy last confirmed longer ago than a check's interval.
    const before = await service.view();
    expect(before).toMatchObject({ state: 'stale', unchecked: true, index: { sequence: 5 } });
    expect(before.themes.map((t) => t.id)).toEqual(['aurora']);
    await service.check();
    const after = await service.view();
    expect(after).toMatchObject({ state: 'stale', checkedAt: saved.copy!.checkedAt });
    // Checked now, and not reached: no longer a copy waiting for its first check.
    expect(after).not.toHaveProperty('unchecked');
    expect(after.state === 'stale' && after.reason).toMatch(/could not be checked.*could not be reached/);
    expect(after.themes.map((t) => t.id)).toEqual(['aurora']);
    expect(store.record).toEqual(saved);
  });

  it('starts fresh from a copy confirmed within the interval, until a check says otherwise', async () => {
    const saved = await savedAfter(index(), '"v1"', new Date(NOW.getTime() - 60_000).toISOString());
    const { service } = catalogue({ fetch: testNetwork().fetch, store: memoryCatalogueStore(saved) });
    expect(await service.view()).toMatchObject({ state: 'fresh', checkedAt: saved.copy!.checkedAt });
    await service.check();
    expect(await service.view()).toMatchObject({ state: 'stale' });
  });

  it('refuses a rolled-back sequence and keeps the copy it has, its history and its ETag', async () => {
    const { net, published, server } = await publish(index({ sequence: 7 }));
    const { service, store } = catalogue({ fetch: net.fetch });
    await service.check();
    const record = structuredClone(store.record);
    Object.assign(published, { file: signed(index({ sequence: 6 })), etag: '"v0"' });
    await service.check();
    const view = await service.view();
    expect(view).toMatchObject({ state: 'stale', index: { sequence: 7 } });
    expect(view.state === 'stale' && view.reason).toMatch(/number 6, older than number 7/);
    expect(store.record).toEqual(record);
    // The ETag asked with is still the copy's.
    await service.check();
    expect(server.requests[2].headers['if-none-match']).toBe('"v1"');
  });

  it('refuses an index whose signature does not match it', async () => {
    const { net, published } = await publish(index());
    const { service, store } = catalogue({ fetch: net.fetch });
    await service.check();
    const record = structuredClone(store.record);
    const file = JSON.parse(signed(index({ sequence: 6 }))) as { signature: string };
    file.signature = JSON.parse(signed(index({ sequence: 7 }))).signature;
    Object.assign(published, { file: JSON.stringify(file), etag: '"v2"' });
    await service.check();
    const view = await service.view();
    expect(view).toMatchObject({ state: 'stale', index: { sequence: 5 } });
    expect(view.state === 'stale' && view.reason).toMatch(/does not match its signature/);
    expect(store.record).toEqual(record);
  });

  it('says a first launch whose index is refused or unreachable has no catalogue, and why', async () => {
    const other = newPackKeyPair();
    const { net, published } = await publish(index());
    published.file = signCatalogueIndex(index(), other.privateKey, 'someone-else');
    const { service, store } = catalogue({ fetch: net.fetch });
    expect(await service.view()).toMatchObject({ state: 'unavailable', reason: 'The theme catalog has not been fetched yet.' });
    await service.check();
    const view = await service.view();
    expect(view).toMatchObject({ state: 'unavailable', index: null, themes: [] });
    expect(view.state === 'unavailable' && view.reason).toMatch(/"someone-else", which this version of SiteOrigin Builder does not trust/);
    expect(store.record).toBeNull();
    published.status = 503;
    await service.check();
    expect(await service.view()).toMatchObject({ state: 'unavailable', reason: expect.stringMatching(/Its server answered 503/) });
    const offline = catalogue({ fetch: testNetwork().fetch });
    await offline.service.check();
    expect(await offline.service.view()).toMatchObject({
      state: 'unavailable',
      index: null,
      reason: expect.stringMatching(/could not be checked.*could not be reached/)
    });
  });

  it('keeps an expired index for its revocations, and offers nothing from it', async () => {
    const expired = index({
      sequence: 6,
      issuedAt: '2026-11-01T00:00:00Z',
      expiresAt: '2026-11-15T00:00:00Z',
      revoked: [{ theme: 'aurora', version: '0.9.0', digest: digestOf('9'), reason: 'It broke forms.' }]
    });
    const { net } = await publish(expired);
    const { service, store } = catalogue({ fetch: net.fetch });
    await service.check();
    const view = await service.view();
    expect(view).toMatchObject({ state: 'expired', index: { sequence: 6 }, themes: [] });
    expect(view.state === 'expired' && view.reason).toMatch(/out of date: it expired at 2026-11-15 00:00 UTC/);
    expect(store.record).toMatchObject({ seen: { sequence: 6, revoked: [digestOf('9')] } });
    // Saved, it is expired at the next launch too, and its history still holds the next index to it.
    const next = catalogue({ fetch: testNetwork().fetch, store: memoryCatalogueStore(store.record) });
    expect(await next.service.view()).toMatchObject({ state: 'expired', index: { sequence: 6 } });
  });

  it('expires the index shown when its time comes between checks', async () => {
    const { net } = await publish(index());
    const { service, clock, timers, views } = catalogue({ fetch: net.fetch });
    await service.check();
    const expiry = timers.find((t) => !t.cleared && t.ms === Date.parse('2026-12-15T00:00:00Z') - NOW.getTime());
    expect(expiry).toBeDefined();
    clock.now = new Date('2026-12-15T00:00:00Z');
    expiry!.fn();
    expect(views.at(-1)).toMatchObject({ state: 'expired', themes: [] });
  });

  it('waits for an expiry further off than a timer can in steps a timer can take', async () => {
    const { net } = await publish(index({ expiresAt: '2027-12-01T00:00:00Z' }));
    const { service, clock, timers, views } = catalogue({ fetch: net.fetch });
    await service.check();
    const step = timers.find((t) => !t.cleared && t.ms === 2 ** 31 - 1);
    expect(step).toBeDefined();
    clock.now = new Date(NOW.getTime() + step!.ms);
    step!.fn();
    expect(views.at(-1)).toMatchObject({ state: 'fresh' });
    const left = Date.parse('2027-12-01T00:00:00Z') - clock.now.getTime();
    expect(timers.filter((t) => t !== step && !t.cleared && t.ms === Math.min(2 ** 31 - 1, left))).toHaveLength(1);
  });

  it('offers only the releases built for this app’s release format, document schema and version', async () => {
    const compat = (over: Partial<CatalogueRelease['compatibility']>) => ({
      compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '1.0.0' }, ...over }
    });
    const i = index({
      themes: [
        {
          ...index().themes[0],
          releases: [
            release('1.0.0', digestOf('a')),
            release('1.5.0', digestOf('5'), compat({ app: { min: '1.2.0', below: '1.3.0' } })),
            release('2.0.0', digestOf('b'), compat({ format: PACK_FORMAT + 1 })),
            release('2.1.0', digestOf('c'), compat({ schemaVersion: SCHEMA_VERSION + 1 })),
            release('2.2.0', digestOf('d'), compat({ app: { min: '1.3.0' } })),
            release('0.9.0', digestOf('9'), compat({ app: { min: '1.0.0', below: '1.2.0' } }))
          ]
        },
        {
          id: 'nimbus',
          name: 'Nimbus',
          description: 'Built for a newer app only.',
          author: 'SiteOrigin',
          license: 'GPL-3.0-or-later',
          tags: [],
          releases: [release('1.0.0', digestOf('1'), compat({ app: { min: '2.0.0' } }))]
        }
      ]
    });
    const { net } = await publish(i);
    const { service } = catalogue({ fetch: net.fetch });
    await service.check();
    const view = await service.view();
    expect(view.themes.map((t) => t.id)).toEqual(['aurora']);
    expect(view.themes[0].releases.map((r) => r.version)).toEqual(['1.5.0', '1.0.0']);
  });

  it('never offers a revoked or archived release', async () => {
    const i = index({
      revoked: [{ theme: 'aurora', version: '1.1.0', digest: digestOf('b'), reason: 'It broke forms.' }],
      themes: [
        { ...index().themes[0], releases: [release('1.0.0', digestOf('a'), { status: 'archived' }), release('1.1.0', digestOf('b'))] }
      ]
    });
    const { net } = await publish(i);
    const { service } = catalogue({ fetch: net.fetch });
    await service.check();
    expect((await service.view()).themes).toEqual([]);
  });

  it('finds a cover the catalogue offers now by its digest, and none once a newer index revokes its release or the index expires (#5062)', async () => {
    const cover = { url: 'https://themes.example.com/aurora/1.1.0/home.webp', size: 40960, sha256: digestOf('f') };
    const { net, published } = await publish(index());
    const { service } = catalogue({ fetch: net.fetch });
    // Nothing before an index is shown.
    expect(await service.offeredCover(digestOf('f'))).toBeNull();
    await service.check();
    expect(await service.offeredCover(digestOf('f'))).toEqual(cover);
    expect(await service.offeredCover(digestOf('c'))).toBeNull();

    // The same running catalogue takes a newer index that revokes the release and archives the other.
    published.file = signed(
      index({
        sequence: 6,
        revoked: [{ theme: 'aurora', version: '1.1.0', digest: digestOf('b'), reason: 'It broke forms.' }],
        themes: [
          {
            ...index().themes[0],
            releases: [release('1.0.0', digestOf('a'), { status: 'archived' }), release('1.1.0', digestOf('b'))]
          }
        ]
      })
    );
    published.etag = '"v2"';
    await service.check();
    expect(await service.view()).toMatchObject({ index: { sequence: 6 } });
    expect(await service.offeredCover(digestOf('f'))).toBeNull();

    // A first index that already revokes it offers it no more than a later one does.
    const revokedFirst = catalogue({
      fetch: (
        await publish(
          index({
            revoked: [{ theme: 'aurora', version: '1.1.0', digest: digestOf('b'), reason: 'It broke forms.' }],
            themes: [
              {
                ...index().themes[0],
                releases: [release('1.0.0', digestOf('a'), { status: 'archived' }), release('1.1.0', digestOf('b'))]
              }
            ]
          })
        )
      ).net.fetch
    });
    await revokedFirst.service.check();
    expect(await revokedFirst.service.offeredCover(digestOf('f'))).toBeNull();

    const fresh = catalogue({ fetch: (await publish(index())).net.fetch });
    await fresh.service.check();
    expect(await fresh.service.offeredCover(digestOf('f'))).toEqual(cover);
    fresh.clock.now = new Date('2026-12-16T00:00:00Z');
    expect(await fresh.service.offeredCover(digestOf('f'))).toBeNull();
  });

  it('finds no cover two offered releases list at one address with different sizes (#5062)', async () => {
    const other = release('1.1.0', digestOf('b'));
    const first = release('1.0.0', digestOf('a'));
    other.offers = { ...other.offers, covers: [{ ...first.offers.covers[0], size: 1 }] };
    const { net } = await publish(index({ themes: [{ ...index().themes[0], releases: [first, other] }] }));
    const { service } = catalogue({ fetch: net.fetch });
    await service.check();
    expect((await service.view()).themes[0].releases.map((r) => r.version)).toEqual(['1.1.0', '1.0.0']);
    expect(await service.offeredCover(digestOf('f'))).toBeNull();

    // At two addresses too.
    const apart = release('1.1.0', digestOf('b'));
    apart.offers = { ...apart.offers, covers: [{ ...apart.offers.covers[0], size: 1 }] };
    const elsewhere = catalogue({
      fetch: (await publish(index({ themes: [{ ...index().themes[0], releases: [release('1.0.0', digestOf('a')), apart] }] }))).net.fetch
    });
    await elsewhere.service.check();
    expect(await elsewhere.service.offeredCover(digestOf('f'))).toBeNull();
  });

  it('refuses a 304 it did not ask for', async () => {
    // A first launch sends no ETag, so a 304 can't answer it.
    const server = await serve((_q, res) => void res.writeHead(304).end());
    servers.push(server);
    const { service } = catalogue({ fetch: testNetwork({ port: server.port }).fetch });
    await service.check();
    expect(server.requests[0].headers['if-none-match']).toBeUndefined();
    expect(await service.view()).toMatchObject({ state: 'unavailable', reason: expect.stringMatching(/not asked/) });
  });

  it('refuses a 304 for a copy that came with no ETag', async () => {
    let calls = 0;
    // The 304 names a version, but none was asked about, so it confirms nothing.
    const server = await serve(
      (_q, res) => void (calls++ ? res.writeHead(304, { etag: '"v1"' }).end() : res.writeHead(200).end(signed(index())))
    );
    servers.push(server);
    const { service, clock } = catalogue({ fetch: testNetwork({ port: server.port }).fetch });
    await service.check();
    clock.now = new Date(NOW.getTime() + 60_000);
    await service.check();
    expect(server.requests[1].headers['if-none-match']).toBeUndefined();
    // Nor is the ETag of a 304 nobody asked for taken up as the copy's own.
    await service.check();
    expect(server.requests[2].headers['if-none-match']).toBeUndefined();
    expect(await service.view()).toMatchObject({
      state: 'stale',
      checkedAt: NOW.toISOString(),
      reason: expect.stringMatching(/not asked/)
    });
  });
});

describe('the saved copy', () => {
  it('round-trips through the file in userData and is checked again before it is shown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'theme-catalogue-'));
    dirs.push(dir);
    const file = join(dir, CATALOGUE_CACHE_FILE);
    const saved = await savedAfter(index());
    await fileCatalogueStore(file).write(saved);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(saved);
    const { service } = catalogue({ fetch: testNetwork().fetch, store: fileCatalogueStore(file) });
    expect(await service.view()).toMatchObject({ state: 'fresh', index: { sequence: 5 } });
  });

  it('sets aside a copy that is not the one its history was saved with, and keeps the history', async () => {
    const saved = await savedAfter(index({ sequence: 7 }));
    // A genuine, older index put in the copy's place: shown, it would take back what 7 said.
    const swapped = { ...saved, copy: { ...saved.copy!, file: Buffer.from(signed(index({ sequence: 6 }))).toString('base64') } };
    const { net, published } = await publish(index({ sequence: 6 }), '"v0"');
    const { service, logs } = catalogue({ fetch: net.fetch, store: memoryCatalogueStore(swapped) });
    expect(await service.view()).toMatchObject({ state: 'unavailable', index: null });
    expect(logs.join('\n')).toMatch(/set aside: .*older than number 7/);
    // The history still holds: the older index fetched is refused too, and no ETag of the copy set aside is sent.
    await service.check();
    expect(await service.view()).toMatchObject({ state: 'unavailable', reason: expect.stringMatching(/older than number 7/) });
    published.file = signed(index({ sequence: 8 }));
    await service.check();
    expect(await service.view()).toMatchObject({ state: 'fresh', index: { sequence: 8 } });
  });

  it('sets aside a newer genuine copy put in the place of the one its history was saved with', async () => {
    const saved = await savedAfter(index({ sequence: 7 }));
    const swapped = { ...saved, copy: { ...saved.copy!, file: Buffer.from(signed(index({ sequence: 8 }))).toString('base64') } };
    const { service, logs } = catalogue({ fetch: testNetwork().fetch, store: memoryCatalogueStore(swapped) });
    expect(await service.view()).toMatchObject({ state: 'unavailable', index: null });
    expect(logs.join('\n')).toMatch(/not the index its history was saved with/);
  });

  it('never writes a record too large for the next launch to read, so the one saved before stays', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'theme-catalogue-'));
    dirs.push(dir);
    const file = join(dir, CATALOGUE_CACHE_FILE);
    const saved = await savedAfter(index());
    const store = fileCatalogueStore(file, { maxBytes: JSON.stringify(saved).length + 100 });
    await store.write(saved);
    const bigger = await savedAfter(index({ themes: [{ ...index().themes[0], description: 'x'.repeat(500) }] }));
    await expect(store.write(bigger)).rejects.toThrow(/too large to save/);
    expect((await store.read()).record).toEqual(saved);
  });

  it('treats a record it can’t read as none, and replaces it with the next index that verifies', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'theme-catalogue-'));
    dirs.push(dir);
    const file = join(dir, CATALOGUE_CACHE_FILE);
    writeFileSync(file, '{"seen": ');
    const { net } = await publish(index());
    const { service, logs } = catalogue({ fetch: net.fetch, store: fileCatalogueStore(file) });
    expect(await service.view()).toMatchObject({ state: 'unavailable' });
    expect(logs[0]).toMatch(/not JSON/);
    await service.check();
    expect(await service.view()).toMatchObject({ state: 'fresh' });
    expect(parseCatalogueCache(readFileSync(file, 'utf8')).record).toMatchObject({ seen: { sequence: 5 } });
  });

  it('refuses a record whose history names something other than a release, and never takes a prototype from one', () => {
    const record = (releases: string) => `{"seen":{"sequence":1,"digest":"${digestOf('a')}","releases":${releases},"revoked":[]}}`;
    expect(parseCatalogueCache(record(`{"aurora@1.0.0":"${digestOf('a')}"}`)).record).not.toBeNull();
    expect(parseCatalogueCache(record(`{"aurora":"${digestOf('a')}"}`)).record).toBeNull();
    const proto = parseCatalogueCache(record(`{"__proto__":"${digestOf('a')}"}`)).record;
    expect(proto && Object.getOwnPropertyNames(proto.seen.releases)).toEqual([]);
    expect(proto && Object.getPrototypeOf(proto.seen.releases)).toBe(Object.prototype);
  });

  it('keeps an index it could not save, and saves it at the next check', async () => {
    const { net, published } = await publish(index());
    const inner = memoryCatalogueStore();
    let failing = false;
    const store: ThemeCatalogueStore = {
      read: inner.read,
      write: async (r) => {
        if (failing) throw new Error('The disk is full.');
        await inner.write(r);
      }
    };
    const { service, logs } = catalogue({ fetch: net.fetch, store });
    await service.check();
    failing = true;
    Object.assign(published, { file: signed(index({ sequence: 6 })), etag: '"v2"' });
    await service.check();
    expect(logs.join('\n')).toMatch(/could not be saved: The disk is full/);
    // Never back to 5, which is all the store holds.
    expect(await service.view()).toMatchObject({ state: 'fresh', index: { sequence: 6 } });
    expect(inner.record).toMatchObject({ seen: { sequence: 5 } });
    failing = false;
    // Saved before the next fetch, whatever that fetch brings.
    published.status = 503;
    await service.check();
    expect(inner.record).toMatchObject({ seen: { sequence: 6 }, copy: { etag: '"v2"' } });
  });

  it('holds a quit while it saves an index it accepted, and fetches nothing once disposed mid-save', async () => {
    const { net, published, server } = await publish(index());
    const inner = memoryCatalogueStore();
    const gate: { release?: () => void } = {};
    let fail = true;
    const store: ThemeCatalogueStore = {
      read: inner.read,
      write: async (r) => {
        if (fail) throw new Error('The disk is full.');
        await new Promise<void>((resolve) => (gate.release = resolve));
        await inner.write(r);
      }
    };
    const { service } = catalogue({ fetch: net.fetch, store });
    await service.check();
    expect(service.busy()).toBe(false);
    fail = false;
    published.etag = '"v2"';
    const checking = service.check();
    while (!gate.release) await new Promise((r) => setTimeout(r, 5));
    // The retried save is under way: a quit waits for it, and nothing is fetched once the app is going.
    expect(service.busy()).toBe(true);
    let settled = false;
    const quit = service.settled().then(() => (settled = true));
    service.dispose();
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    gate.release();
    await Promise.all([checking, quit]);
    expect(service.busy()).toBe(false);
    expect(inner.record).toMatchObject({ seen: { sequence: 5 } });
    expect(server.requests).toHaveLength(1);
  });
});

describe('the schedule', () => {
  it('checks once launch has settled, then again after each check, one at a time', async () => {
    const { net, server } = await publish(index());
    const { service, timers } = catalogue({ fetch: net.fetch });
    service.start();
    await service.view();
    expect(server.requests).toHaveLength(0);
    const first = timers.find((t) => t.ms === CATALOGUE_FIRST_CHECK_MS)!;
    expect(first).toBeDefined();
    // The timer checks on its own.
    first.fn();
    await vi.waitFor(() => expect(server.requests).toHaveLength(1));
    await service.settled();
    // Asked twice at once, it checks once.
    await Promise.all([service.check(), service.check()]);
    expect(server.requests).toHaveLength(2);
    const next = timers.filter((t) => !t.cleared && t.ms === CATALOGUE_CHECK_INTERVAL_MS);
    expect(next).toHaveLength(1);
    // And the interval's timer checks on its own too.
    next[0].fn();
    await vi.waitFor(() => expect(server.requests).toHaveLength(3));
    await service.settled();
  });

  it('stops the fetch under way when the app quits, and says and saves nothing after', async () => {
    let held: ServerResponse | null = null;
    const server = await serve((_q, res) => void (held = res));
    servers.push(server);
    const { service, store, views, timers } = catalogue({ fetch: testNetwork({ port: server.port }).fetch });
    service.start();
    await service.view();
    const seen = views.length;
    const checking = service.check();
    while (!held) await new Promise((r) => setTimeout(r, 5));
    service.dispose();
    await checking;
    expect(views).toHaveLength(seen);
    expect(store.record).toBeNull();
    expect(timers.every((t) => t.cleared)).toBe(true);
  });

  it('starts no check once the app is quitting, lets the one under way save first, and checks again if the quit is called off', async () => {
    let held: (() => void) | null = null;
    const server = await serve((_q, res) => {
      held = () => res.writeHead(200, { etag: '"v1"' }).end(signed(index()));
    });
    servers.push(server);
    const { service, store, timers } = catalogue({ fetch: testNetwork({ port: server.port }).fetch });
    service.start();
    const checking = service.check();
    await vi.waitFor(() => expect(server.requests).toHaveLength(1));
    expect(service.busy()).toBe(true);
    let quiet = false;
    const quitting = service.quiesce().then(() => (quiet = true));
    // The check due at launch is called off at once, not when the one under way ends.
    expect(timers.find((t) => t.ms === CATALOGUE_FIRST_CHECK_MS)!.cleared).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(quiet).toBe(false);
    (held as unknown as () => void)();
    await Promise.all([checking, quitting]);
    expect(store.record).toMatchObject({ seen: { sequence: 5 } });
    expect(service.busy()).toBe(false);
    await service.check();
    expect(server.requests).toHaveLength(1);
    expect(timers.filter((t) => !t.cleared && t.ms === CATALOGUE_CHECK_INTERVAL_MS)).toEqual([]);
    // An update the installer could not take leaves the app running: checks go on, on their schedule.
    service.resume();
    const next = timers.filter((t) => !t.cleared && t.ms === CATALOGUE_CHECK_INTERVAL_MS);
    expect(next).toHaveLength(1);
    next[0].fn();
    await vi.waitFor(() => expect(server.requests).toHaveLength(2));
    // Asked about the copy it saved before the quit.
    expect(server.requests[1].headers['if-none-match']).toBe('"v1"');
    (held as unknown as () => void)();
    await service.settled();
    expect(await service.view()).toMatchObject({ state: 'fresh' });
  });

  it('never fetches in a launch with no catalogue', async () => {
    const net = testNetwork();
    const { service, timers } = catalogue({ fetch: net.fetch, source: { kind: 'off', reason: 'None here.' } });
    service.start();
    await service.check();
    expect(await service.view()).toEqual({ state: 'unavailable', reason: 'None here.', index: null, themes: [] });
    expect(net.asked).toEqual([]);
    expect(timers).toEqual([]);
  });
});

describe('a test’s fixture', () => {
  it('is read from disk with the key beside it, offered as fresh, and never fetched', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'catalogue-fixture-'));
    dirs.push(dir);
    writeFileSync(join(dir, CATALOGUE_INDEX_FILE), signCatalogueIndex(index(), keys.privateKey, FIXTURE_KEY_ID));
    writeFileSync(join(dir, FIXTURE_KEY_FILE), keys.publicKey);
    const net = testNetwork();
    // The app's own keys trust nothing here: only the fixture's key does.
    const { service, timers } = catalogue({ fetch: net.fetch, source: { kind: 'fixture', dir }, keys: () => ({}) });
    service.start();
    expect(await service.view()).toMatchObject({ state: 'fresh', index: { sequence: 5 }, themes: [{ id: 'aurora' }] });
    await service.check();
    expect(net.asked).toEqual([]);
    expect(timers.filter((t) => t.ms === CATALOGUE_FIRST_CHECK_MS)).toEqual([]);
  });

  it('is unavailable, with the reason, when it does not verify', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'catalogue-fixture-'));
    dirs.push(dir);
    writeFileSync(join(dir, CATALOGUE_INDEX_FILE), signCatalogueIndex(index(), keys.privateKey, FIXTURE_KEY_ID));
    writeFileSync(join(dir, FIXTURE_KEY_FILE), newPackKeyPair().publicKey);
    const { service } = catalogue({ fetch: testNetwork().fetch, source: { kind: 'fixture', dir } });
    expect(await service.view()).toMatchObject({ state: 'unavailable', reason: expect.stringMatching(/does not match its signature/) });
  });
});

describe('where a launch reads the catalogue', () => {
  const packaged = { packaged: true, automated: false, production: 'https://themes.example.com/catalogue' };
  it('never reaches the network in an automated launch, which reads only a fixture its test names', () => {
    const env = { SITEORIGIN_CATALOGUE_URL: 'https://themes.example.com/' };
    expect(themeCatalogueSource(env, { ...packaged, automated: true })).toMatchObject({ kind: 'off' });
    expect(
      themeCatalogueSource({ SITEORIGIN_CATALOGUE_FIXTURE: 'fixtures/catalogue' }, { ...packaged, automated: true, cwd: '/work' })
    ).toEqual({
      kind: 'fixture',
      dir: join('/work', 'fixtures/catalogue')
    });
  });

  it('fetches the production catalogue in a packaged app, or the one named', () => {
    expect(themeCatalogueSource({}, packaged)).toEqual({ kind: 'remote', url: 'https://themes.example.com/catalogue/index.json' });
    expect(themeCatalogueSource({ SITEORIGIN_CATALOGUE_URL: 'https://staging.example.com/c/' }, packaged)).toEqual({
      kind: 'remote',
      url: 'https://staging.example.com/c/index.json'
    });
    // A person's environment never names a fixture.
    expect(themeCatalogueSource({ SITEORIGIN_CATALOGUE_FIXTURE: '/x' }, packaged)).toMatchObject({ kind: 'remote' });
    expect(themeCatalogueSource({}, { ...packaged, production: null })).toMatchObject({
      kind: 'off',
      reason: expect.stringMatching(/no theme catalog to fetch/)
    });
  });

  it('fetches from a launch from the source only when asked, production included', () => {
    const source = { ...packaged, packaged: false };
    expect(themeCatalogueSource({}, source)).toMatchObject({ kind: 'off', reason: expect.stringMatching(/SITEORIGIN_CATALOGUE_URL/) });
    expect(themeCatalogueSource({ SITEORIGIN_CATALOGUE_URL: 'production' }, source)).toEqual({
      kind: 'remote',
      url: 'https://themes.example.com/catalogue/index.json'
    });
  });

  it('takes only an https folder with nothing secret in its address', () => {
    for (const bad of ['http://themes.example.com/', 'https://user:pw@themes.example.com/', 'https://themes.example.com/?t=1', 'not a url'])
      expect(catalogueIndexUrl(bad)).toMatchObject({ ok: false });
    expect(catalogueIndexUrl('https://themes.example.com')).toEqual({ ok: true, url: 'https://themes.example.com/index.json' });
    expect(JSON.stringify(catalogueIndexUrl('https://me:s3cret@themes.example.com/?token=t0k'))).not.toMatch(/s3cret|t0k/);
  });
});

describe('the editor’s view of it', () => {
  it('says whether each theme is installed, and whether the catalogue has a newer release', () => {
    const loaded = (source: 'bundled' | 'dev' | 'user', version: string, committed: string[] = []): LoadedThemes => ({
      packs: [{ id: 'aurora', version, source }],
      committed: new Set(committed)
    });
    expect(installedState('aurora', '1.1.0', NOTHING_LOADED)).toEqual({ state: 'not-installed' });
    expect(installedState('aurora', '1.1.0', loaded('user', '1.0.0'))).toEqual({
      state: 'update-available',
      version: '1.0.0',
      source: 'user'
    });
    expect(installedState('aurora', '1.1.0', loaded('user', '1.1.0'))).toEqual({ state: 'installed', version: '1.1.0', source: 'user' });
    expect(installedState('aurora', '1.1.0', loaded('user', '1.2.0'))).toEqual({ state: 'installed', version: '1.2.0', source: 'user' });
    // The app's own release, and a development one standing in for a theme, are used whatever the catalogue has.
    expect(installedState('aurora', '1.1.0', loaded('bundled', '1.0.0', ['aurora']))).toMatchObject({
      state: 'installed',
      source: 'bundled'
    });
    expect(installedState('aurora', '1.1.0', loaded('dev', '1.0.0'))).toMatchObject({ state: 'installed', source: 'dev' });
  });

  it('follows the installed themes as they change', async () => {
    const { net } = await publish(index());
    let packs: LoadedThemes = NOTHING_LOADED;
    const { service, views } = catalogue({ fetch: net.fetch, loaded: () => packs });
    service.start();
    await service.check();
    expect(views.at(-1)?.themes[0].installed).toEqual({ state: 'not-installed' });
    packs = { packs: [{ id: 'aurora', version: '1.0.0', source: 'user' }], committed: new Set() };
    service.installedChanged();
    expect(views.at(-1)?.themes[0].installed).toEqual({ state: 'update-available', version: '1.0.0', source: 'user' });
  });

  it('is searched by name, tags and description, every word, ignoring case and accents', () => {
    const entries = catalogueEntries(
      index({
        themes: [
          { ...index().themes[0] },
          {
            ...index().themes[0],
            id: 'brise',
            name: 'Brisé',
            description: 'Light and airy.',
            tags: ['café', 'menu'],
            releases: [release('1.0.0', digestOf('c'))]
          }
        ]
      }),
      APP,
      NOW,
      NOTHING_LOADED
    );
    const ids = (q: string) => searchThemeCatalogue(entries, q).map((e) => e.id);
    expect(ids('')).toEqual(['aurora', 'brise']);
    expect(ids('  ')).toEqual(['aurora', 'brise']);
    expect(ids('AURORA')).toEqual(['aurora']);
    expect(ids('brise')).toEqual(['brise']);
    expect(ids('cafe')).toEqual(['brise']);
    expect(ids('studios')).toEqual(['aurora']);
    expect(ids('portfolio calm')).toEqual(['aurora']);
    expect(ids('portfolio menu')).toEqual([]);
  });
});

describe('what a picker may offer to start a project from (#4991)', () => {
  const FOUNDATION = { id: 'foundation', name: 'Foundation', devOnly: false };
  const aurora = () => catalogueEntries(index(), APP, NOW, NOTHING_LOADED);
  const view = (state: ThemeCatalogueView['state'], themes = aurora(), reason?: string) => ({
    state,
    themes,
    ...(reason ? { reason } : {})
  });
  const offered = { id: 'aurora', name: 'Aurora', installed: false, install: { version: '1.1.0', digest: digestOf('b') } };

  it('offers the installed themes and, while the catalogue can be reached, its newest release of each other theme', () => {
    const choices = themeChoices(view('fresh'), [FOUNDATION]);
    expect(choices.notice).toBeNull();
    expect(choices.themes).toEqual([
      { id: 'foundation', name: 'Foundation', installed: true, available: true },
      { ...offered, available: true, offers: aurora()[0].releases[0].offers }
    ]);
  });

  it('offline, offers only the installed themes, lists the catalogue’s it has a copy of, and says more are online', () => {
    const reason = 'The theme catalog could not be checked. The server could not be reached.';
    for (const state of ['stale', 'unavailable', 'expired'] as const) {
      const themes = state === 'stale' ? aurora() : [];
      const choices = themeChoices(view(state, themes, reason), [FOUNDATION]);
      expect(choices.notice).toEqual({ kind: 'more-online', message: MORE_ONLINE, reason });
      expect(choices.themes.filter((t) => t.available).map((t) => t.id)).toEqual(['foundation']);
      expect(choices.themes.map((t) => t.id)).toEqual(state === 'stale' ? ['foundation', 'aurora'] : ['foundation']);
    }
    // A fresh copy read from disk while the computer is known to be offline is no way to download one either.
    const known = themeChoices(view('fresh'), [FOUNDATION], { online: false });
    expect(known.notice).toEqual({ kind: 'more-online', message: MORE_ONLINE });
    expect(known.themes.find((t) => t.id === 'aurora')).toMatchObject({ available: false });
    // Nor is more promised when every theme the copy lists is installed already.
    expect(
      themeChoices(view('fresh'), [FOUNDATION, { id: 'aurora', name: 'Aurora', devOnly: false }], { online: false }).notice
    ).toBeNull();
  });

  it('offers the catalogue’s themes from a saved copy this launch has not checked yet, unless known to be offline', () => {
    // The first check comes once launch has settled: until then an older copy is no sign of being offline.
    const reason = 'This is the copy of the theme catalog saved at 09:00. It has not been checked since.';
    const unchecked = { ...view('stale', aurora(), reason), unchecked: true as const };
    const choices = themeChoices(unchecked, [FOUNDATION]);
    expect(choices.notice).toBeNull();
    expect(choices.themes.find((t) => t.id === 'aurora')).toMatchObject({ available: true, install: offered.install });
    expect(themeChoices(unchecked, []).notice).toBeNull();
    const offline = themeChoices(unchecked, [FOUNDATION], { online: false });
    expect(offline.notice).toEqual({ kind: 'more-online', message: MORE_ONLINE, reason });
    expect(offline.themes.find((t) => t.id === 'aurora')).toMatchObject({ available: false });
  });

  it('with no theme installed and the catalogue unreachable, says a theme has to be downloaded first', () => {
    const reason = 'The theme catalog has not been fetched yet.';
    const none = themeChoices(view('unavailable', [], reason), []);
    expect(none).toEqual({ themes: [], notice: { kind: 'needs-download', message: NEEDS_DOWNLOAD, reason } });
    // A saved copy whose check failed lists what could be downloaded, which can't be yet, and says why.
    const failed = 'The theme catalog could not be checked. The server could not be reached.';
    const saved = themeChoices(view('stale', aurora(), failed), []);
    expect(saved.notice).toEqual({ kind: 'needs-download', message: NEEDS_DOWNLOAD, reason: failed });
    expect(saved.themes).toEqual([expect.objectContaining({ id: 'aurora', available: false })]);
    // Reached, but with nothing this app can install.
    expect(themeChoices(view('fresh', []), []).notice).toEqual({ kind: 'needs-download', message: NOTHING_TO_DOWNLOAD });
    // Development fixtures never start a project, so they are no theme to choose.
    expect(themeChoices(view('unavailable', []), [{ id: 'foundation-alt', name: 'Foundation Alt', devOnly: true }]).notice).toMatchObject({
      kind: 'needs-download'
    });
  });

  it('takes a theme installed at any version as the installed one, and never offers to download it again', () => {
    const installed = [{ id: 'aurora', name: 'Aurora', devOnly: false }];
    for (const state of ['fresh', 'stale'] as const)
      expect(themeChoices(view(state), installed).themes).toEqual([{ id: 'aurora', name: 'Aurora', installed: true, available: true }]);
    // A development release standing in for it is not offered, nor downloaded in its place.
    expect(themeChoices(view('fresh'), [{ id: 'aurora', name: 'Aurora', devOnly: true }]).themes).toEqual([]);
  });

  it('offers the catalogue’s themes again once Try again reaches it', async () => {
    const { net } = await publish(index());
    let fetch = testNetwork().fetch;
    const { service } = catalogue({ fetch: (...args) => fetch(...args) });
    service.start();
    await service.check();
    expect(themeChoices(await service.view(), []).notice).toMatchObject({ kind: 'needs-download' });
    fetch = net.fetch;
    // What app.checkThemeCatalogue does: a check, then the catalogue as it is.
    await service.check();
    const again = themeChoices(await service.view(), []);
    expect(again.notice).toBeNull();
    expect(again.themes).toEqual([expect.objectContaining({ id: 'aurora', available: true, install: offered.install })]);
  });
});

describe('a catalogue release chosen to start a project (#4991)', () => {
  it('takes one of its site kits or an empty site, and one of its styles or none', () => {
    const r = release('1.1.0', digestOf('b'));
    for (const starter of ['business', 'blank', 'showcase'])
      for (const variation of ['dusk', '', null, undefined]) expect(catalogueChoiceProblem(r, starter, variation, 'Aurora')).toBeNull();
  });

  it('refuses a kit or a style the release does not offer, and an archived release, before anything is downloaded', () => {
    const r = release('1.1.0', digestOf('b'));
    expect(catalogueChoiceProblem(r, 'shop', null, 'Aurora')).toBe('The Aurora theme has no starting point "shop". Choose another.');
    expect(catalogueChoiceProblem(r, 'business', 'night', 'Aurora')).toBe('The Aurora theme has no style "night". Choose another.');
    // The development showcase takes no style, so none is refused for it.
    expect(catalogueChoiceProblem(r, 'showcase', 'night', 'Aurora')).toBeNull();
    expect(catalogueChoiceProblem({ ...r, status: 'archived' }, 'business', null, 'Aurora')).toBe(
      'This release of Aurora is no longer offered. Choose the theme again.'
    );
  });
});
