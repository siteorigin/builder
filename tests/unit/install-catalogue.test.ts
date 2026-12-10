/**
 * Installing a theme release from the catalogue (#4987): a fixture catalogue signed with a test catalogue key names a
 * release signed with the test's pack key, whose `.sopack` is served on loopback through the app's own fetch
 * (safe-fetch-harness.ts). A good install, and every way one is refused before anything is replaced: an archive with
 * other bytes, more bytes or fewer than its record says, one SiteOrigin did not sign or signed with another key, a
 * withdrawn release (before the download, and by an index accepted while it ran), a release other than its record, a
 * newer release already installed, a theme in use, and a canceled download, each leaving an installed release as it
 * was. Then the holds that keep project openings and theme changes apart.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@shared/types';
import { PACK_FORMAT } from '@catalogue/pack';
import type { AppCompatibility, CatalogueIndex, CatalogueRelease } from '@catalogue/catalogue-index';
import type { MissingThemeOffer, ThemeInstallProgress } from '@catalogue/theme-catalogue';
import { signCatalogueIndex } from '../../src/main/packs/catalogue-index';
import { installCatalogueRelease, updateTurn, type CatalogueInstallOptions } from '../../src/main/packs/install-catalogue';
import { installPackFile, removeInstalledPack } from '../../src/main/packs/install-file';
import { INSTALL_ORIGIN_FILE, loadPackDir, scanPacks, type PackRoot } from '../../src/main/packs/loader';
import {
  adoptionProblem,
  installMissingTheme,
  missingThemeOffer,
  writeAdoptedThemeLock,
  type ThemeAdoption
} from '../../src/main/packs/missing-theme';
import { findTheme, listThemes, registerPacks, type ThemePack } from '@catalogue/index';
import { restorePacks } from './fixtures/packs';
import { PACK_SIGNATURE, newPackKeyPair, signPackManifest, trustPackKeyForTests } from '../../src/main/packs/signing';
import { createThemeCatalogue, type ThemeCatalogue } from '../../src/main/packs/theme-catalogue';
import { memoryCatalogueStore } from '../../src/main/packs/theme-catalogue-cache';
import { createThemeHolds } from '../../src/main/packs/theme-holds';
import { zipEntries } from '../../src/main/zip';
import { TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './fixtures/installed-release';
import { serve, testNetwork, type TestNetwork, type TestServer } from './safe-fetch-harness';

const CATALOGUE_KEY_ID = 'test-catalogue';
const catalogueKeys = newPackKeyPair();
const APP: AppCompatibility = { version: '1.2.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION };
const NOW = new Date('2026-12-08T12:00:00Z');
const INDEX_URL = 'https://themes.example.com/catalogue/index.json';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** A release as published: its `.sopack` and the digest of its `pack.json`. */
interface Archive {
  bytes: Buffer;
  digest: string;
}

/** The release folder `dir` as a `.sopack`: one folder named `id` holding every file in it. */
async function archiveOf(dir: string, id = 'studio'): Promise<Archive> {
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const abs = join(e.parentPath, e.name);
      return { name: `${id}/${relative(dir, abs).split(sep).join('/')}`, data: readFileSync(abs) };
    });
  return { bytes: await zipEntries(entries), digest: sha256(readFileSync(join(dir, 'pack.json'))) };
}

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-install-catalogue-'));
  dirs.push(d);
  return d;
};

let untrust: () => void;
/** Studio 1.0.0 as SiteOrigin signs it; the same release without its signature; signed with a key this app lacks. */
let signed: Archive;
let unsigned: Archive;
let forged: Archive;
let stranger: Archive;

beforeAll(async () => {
  untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
  const { dir } = writeSignedRelease(tmp(), 'studio', '1.0.0');
  signed = await archiveOf(dir);
  const manifest = readFileSync(join(dir, 'pack.json'));
  // Signed under the trusted key's ID, by another key.
  writeFileSync(join(dir, PACK_SIGNATURE), signPackManifest(manifest, newPackKeyPair().privateKey, TEST_KEY_ID));
  forged = await archiveOf(dir);
  // Signed by a key this app does not trust at all.
  writeFileSync(join(dir, PACK_SIGNATURE), signPackManifest(manifest, newPackKeyPair().privateKey, 'stranger'));
  stranger = await archiveOf(dir);
  rmSync(join(dir, PACK_SIGNATURE));
  unsigned = await archiveOf(dir);
}, 120_000);

afterAll(() => {
  untrust();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const archiveUrl = (version: string, id = 'studio') => `https://themes.example.com/${id}/${version}.sopack`;

/** The record of `archive` as release `version`: where it is, the size and hash it has, and its manifest's digest. */
function record(archive: Archive, version = '1.0.0', over: Partial<CatalogueRelease> = {}): CatalogueRelease {
  return {
    version,
    archive: { url: archiveUrl(version), size: archive.bytes.length, sha256: sha256(archive.bytes) },
    digest: archive.digest,
    publishedAt: '2026-11-01T09:00:00Z',
    status: 'listed',
    compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '1.0.0' } },
    offers: { siteKits: [], styleVariations: [], fonts: ['Lora'], covers: [] },
    ...over
  };
}

function index(releases: CatalogueRelease[], over: Partial<CatalogueIndex> = {}, id = 'studio'): CatalogueIndex {
  return {
    format: 1,
    sequence: 5,
    issuedAt: '2026-12-01T00:00:00Z',
    expiresAt: '2026-12-15T00:00:00Z',
    revoked: [],
    themes: [{ id, name: 'Studio', description: 'A calm theme.', author: 'SiteOrigin', license: 'MIT', tags: [], releases }],
    ...over
  };
}

/** A catalogue that has verified `first`, and takes the next index `publish` hands it. */
async function catalogueOf(first: CatalogueIndex): Promise<{ service: ThemeCatalogue; publish: (next: CatalogueIndex) => Promise<void> }> {
  let file = Buffer.from(signCatalogueIndex(first, catalogueKeys.privateKey, CATALOGUE_KEY_ID));
  const service = createThemeCatalogue({
    source: { kind: 'remote', url: INDEX_URL },
    fetch: async (url) => ({
      ok: true,
      url,
      status: 200,
      contentType: 'application/json',
      sniffed: 'text',
      size: file.length,
      bytes: file,
      redirected: false
    }),
    store: memoryCatalogueStore(),
    app: APP,
    loaded: () => ({ packs: [], committed: new Set() }),
    keys: () => ({ [CATALOGUE_KEY_ID]: catalogueKeys.publicKey }),
    now: () => NOW,
    setTimeout: () => null,
    clearTimeout: () => undefined
  });
  await service.check();
  return {
    service,
    publish: async (next) => {
      file = Buffer.from(signCatalogueIndex(next, catalogueKeys.privateKey, CATALOGUE_KEY_ID));
      await service.check();
    }
  };
}

/** A server for the archives, each by its path; `respond` answers in its place when given. */
async function archives(
  served: Record<string, Buffer>,
  respond?: (req: IncomingMessage, res: ServerResponse) => void
): Promise<{ net: TestNetwork; server: TestServer }> {
  const server = await serve((req, res) => {
    if (respond) return respond(req, res);
    const body = served[req.url ?? ''];
    if (!body) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(body.length) }).end(body);
  });
  servers.push(server);
  return { net: testNetwork({ port: server.port }), server };
}

/** Install `want` into a fresh themes folder, keeping what it said of its progress. */
async function install(
  catalogue: ThemeCatalogue,
  net: TestNetwork,
  want: { theme: string; version: string; digest: string },
  over: Partial<CatalogueInstallOptions> = {}
) {
  const themes = over.userDir ?? tmp();
  const progress: Pick<ThemeInstallProgress, 'phase' | 'received' | 'total'>[] = [];
  const result = await installCatalogueRelease(want, {
    catalogue,
    fetch: net.fetch,
    userDir: themes,
    reviewed: new Set(),
    onProgress: (p) => progress.push(p),
    ...over
  });
  return { result, themes, progress };
}

const want = (archive: Archive, version = '1.0.0', theme = 'studio') => ({ theme, version, digest: archive.digest });

/** How the release of `id` in `dir` was installed, as a scan of that folder reads it. */
const originIn = async (dir: string, id = 'studio', source: PackRoot['source'] = 'user') =>
  (await scanPacks([{ dir, source }])).find((f) => f.dir === join(dir, id))?.loaded?.pack.installOrigin;

describe('installing a release from the catalogue', () => {
  it('downloads the release its record names, checks it, puts it in place and leaves nothing else', async () => {
    const { service } = await catalogueOf(index([record(signed)]));
    const { net, server } = await archives({ '/studio/1.0.0.sopack': signed.bytes });
    const { result, themes, progress } = await install(service, net, want(signed));
    expect(result).toEqual({ ok: true, id: 'studio', name: 'Studio', version: '1.0.0', replaced: null });
    expect(server.requests.map((r) => r.url)).toEqual(['/studio/1.0.0.sopack']);
    // Only the release, under its ID: no download or staging folder left beside it.
    expect(readdirSync(themes)).toEqual(['studio']);
    const { pack } = await loadPackDir(join(themes, 'studio'), { dir: themes, source: 'user' });
    expect(pack).toMatchObject({ id: 'studio', version: '1.0.0', digest: signed.digest, signed: true, firstParty: true });
    // Said to have come from the catalogue (#4989), which App settings › Themes shows, once the themes are scanned.
    expect(await originIn(themes)).toBe('catalog');
    // Every byte counted, then the install.
    const size = signed.bytes.length;
    expect(progress[0]).toEqual({ phase: 'downloading', received: 0, total: size });
    expect(progress.at(-2)).toEqual({ phase: 'downloading', received: size, total: size });
    expect(progress.at(-1)).toEqual({ phase: 'installing', received: size, total: size });
  });

  it('refuses an archive whose bytes are not the ones its record names', async () => {
    const { service } = await catalogueOf(index([record(signed)]));
    const other = Buffer.from(signed.bytes);
    other[other.length - 30] ^= 0xff;
    const { net } = await archives({ '/studio/1.0.0.sopack': other });
    const { result, themes } = await install(service, net, want(signed));
    expect(result).toEqual({
      ok: false,
      reason: 'hash',
      message: 'The theme was not installed: its download is not the file the theme catalog names.'
    });
    expect(readdirSync(themes)).toEqual([]);
  });

  it('refuses an archive larger than its record says, as it arrives, and one cut short', async () => {
    const { service } = await catalogueOf(index([record(signed)]));
    const size = signed.bytes.length;
    // Sent without a length, so the limit is met part way through the body rather than at its headers.
    const { net } = await archives({}, (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.write(signed.bytes);
      res.end(Buffer.alloc(4096, 1));
    });
    const big = await install(service, net, want(signed));
    expect(big.result).toMatchObject({ ok: false, reason: 'too-large' });
    expect(big.progress.every((p) => p.received <= size)).toBe(true);
    expect(readdirSync(big.themes)).toEqual([]);
    // Sent with a length longer than the record's: refused at its headers, before any of it is kept.
    const declared = await archives({ '/studio/1.0.0.sopack': Buffer.concat([signed.bytes, Buffer.alloc(1)]) });
    const long = await install(service, declared.net, want(signed));
    expect(long.result).toMatchObject({ ok: false, reason: 'too-large' });
    expect(long.progress.filter((p) => p.received > 0)).toEqual([]);
    expect(readdirSync(long.themes)).toEqual([]);
    const short = await archives({ '/studio/1.0.0.sopack': signed.bytes.subarray(0, size - 100) });
    const cut = await install(service, short.net, want(signed));
    expect(cut.result).toMatchObject({ ok: false, reason: 'size' });
    expect(readdirSync(cut.themes)).toEqual([]);
  });

  it('refuses a release SiteOrigin did not sign, or that is signed with a key this app does not trust', async () => {
    for (const [archive, reason, message] of [
      [unsigned, 'unsigned', /SiteOrigin did not sign it/],
      [forged, 'signature', /does not match the pack/],
      [stranger, 'signature', /signed with the key "stranger", which this version of SiteOrigin Builder does not trust/]
    ] as const) {
      // Its record names it exactly: the archive is the one published, and only its signature is wrong.
      const { service } = await catalogueOf(index([record(archive)]));
      const { net } = await archives({ '/studio/1.0.0.sopack': archive.bytes });
      const { result, themes } = await install(service, net, want(archive));
      expect(result).toMatchObject({ ok: false, reason, message: expect.stringMatching(message) });
      expect(readdirSync(themes)).toEqual([]);
    }
  });

  it('never downloads a withdrawn release, and stops one an index accepted during the download withdraws', async () => {
    const withdrawn = { theme: 'studio', version: '1.0.0', digest: signed.digest, reason: 'It leaks form submissions.' };
    const revoked = await catalogueOf(index([record(signed)], { revoked: [withdrawn] }));
    const { net, server } = await archives({ '/studio/1.0.0.sopack': signed.bytes });
    expect((await install(revoked.service, net, want(signed))).result).toEqual({
      ok: false,
      reason: 'withdrawn',
      message: 'SiteOrigin withdrew Studio 1.0.0: It leaks form submissions.'
    });
    expect(server.requests).toEqual([]);
    // Withdrawn by a newer index accepted after the release was downloaded and checked, just before it went in place.
    const { service, publish } = await catalogueOf(index([record(signed)]));
    const themes = tmp();
    writeFileSync(join(themes, 'keep.txt'), 'Already here.');
    const { result } = await install(service, net, want(signed), {
      userDir: themes,
      install: {
        whileQuiet: async (swap) => {
          await publish(index([record(signed)], { sequence: 6, revoked: [withdrawn] }));
          return swap();
        }
      }
    });
    expect(result).toMatchObject({ ok: false, reason: 'withdrawn' });
    expect(server.requests).toHaveLength(1);
    expect(readdirSync(themes)).toEqual(['keep.txt']);
    // Over a release already installed: the one moved aside for it goes back, as it was.
    const again = await catalogueOf(index([record(signed)]));
    const installed = await install(again.service, net, want(signed));
    expect(installed.result).toMatchObject({ ok: true });
    const before = readFileSync(join(installed.themes, 'studio', 'pack.json'));
    const over = await install(again.service, net, want(signed), {
      userDir: installed.themes,
      install: {
        whileQuiet: async (swap) => {
          await again.publish(index([record(signed)], { sequence: 6, revoked: [withdrawn] }));
          return swap();
        }
      }
    });
    expect(over.result).toMatchObject({ ok: false, reason: 'withdrawn' });
    expect(readdirSync(installed.themes)).toEqual(['studio']);
    expect(readFileSync(join(installed.themes, 'studio', 'pack.json'))).toEqual(before);
  });

  it('refuses a release that is not the one its record names: another theme, version or manifest', async () => {
    const a = 'a'.repeat(64);
    // The record's archive is this very file, so only what is inside it differs.
    const cases = [
      { label: 'theme', entry: index([record(signed)], {}, 'aurora'), want: want(signed, '1.0.0', 'aurora'), path: '/studio/1.0.0.sopack' },
      { label: 'version', entry: index([record(signed, '1.0.1')]), want: want(signed, '1.0.1'), path: '/studio/1.0.1.sopack' },
      {
        label: 'manifest',
        entry: index([record(signed, '1.0.0', { digest: a })]),
        want: { ...want(signed), digest: a },
        path: '/studio/1.0.0.sopack'
      }
    ];
    for (const c of cases) {
      const { service } = await catalogueOf(c.entry);
      const { net, server } = await archives({ [c.path]: signed.bytes });
      const { result, themes } = await install(service, net, c.want);
      expect(
        server.requests.map((r) => r.url),
        c.label
      ).toEqual([c.path]);
      expect(result, c.label).toMatchObject({ ok: false, reason: 'mismatch' });
      expect(readdirSync(themes), c.label).toEqual([]);
    }
  });

  it('keeps a newer release installed, and a theme a project or an AI run holds', async () => {
    const { service } = await catalogueOf(index([record(signed)]));
    const { net } = await archives({ '/studio/1.0.0.sopack': signed.bytes });
    const older = await install(service, net, want(signed), { install: { installedVersion: () => '2.0.0' } });
    expect(older.result).toMatchObject({ ok: false, reason: 'downgrade', message: expect.stringMatching(/Studio 2\.0\.0 is installed/) });
    expect(readdirSync(older.themes)).toEqual([]);
    const held = await install(service, net, want(signed), {
      install: { inUse: (id) => (id === 'studio' ? 'The open project uses this theme.' : null) }
    });
    expect(held.result).toEqual({ ok: false, reason: 'in-use', message: 'The open project uses this theme.' });
    expect(readdirSync(held.themes)).toEqual([]);
  });

  it('installs only a missing theme when asked to: one loaded by its turn is the one used, with nothing fetched (#4991)', async () => {
    const { service } = await catalogueOf(index([record(signed)]));
    const { net, server } = await archives({ '/studio/1.0.0.sopack': signed.bytes });
    // Installed from a file while this install waited for its turn: that release stays, whatever the catalogue has.
    const loaded = (id: string) => (id === 'studio' ? { id: 'studio', name: 'Studio', version: '2.0.0' } : undefined);
    const there = await install(service, net, want(signed), { loaded, install: { installedVersion: () => '2.0.0' } });
    expect(there.result).toEqual({ ok: true, id: 'studio', name: 'Studio', version: '2.0.0', replaced: null, already: true });
    expect(server.requests).toEqual([]);
    expect(there.progress).toEqual([]);
    expect(readdirSync(there.themes)).toEqual([]);
    // Missing still, it is installed as any other.
    const missing = await install(service, net, want(signed), { loaded: () => undefined });
    expect(missing.result).toEqual({ ok: true, id: 'studio', name: 'Studio', version: '1.0.0', replaced: null });
    expect(server.requests.map((r) => r.url)).toEqual(['/studio/1.0.0.sopack']);
    // Canceled first, it answers so, whether or not the theme is there.
    const abort = new AbortController();
    abort.abort();
    expect((await install(service, net, want(signed), { loaded, signal: abort.signal })).result).toMatchObject({ canceled: true });
  });

  it('updates an installed theme only while an older release of it is installed, keeping one as new installed meanwhile (#4997)', async () => {
    const studio = (version: string, source: 'user' | 'bundled' | 'dev' = 'user', firstParty = true) => ({
      id: 'studio',
      name: 'Studio',
      version,
      source,
      firstParty
    });
    const gone = { refuse: 'The theme was not updated: it is no longer installed.' };
    const asked = { theme: 'studio', version: '1.0.0' };
    // Older: the update goes on. Removed while it waited: there is nothing to update, so none is installed in its place.
    expect(updateTurn([studio('0.9.0')], asked)).toBeNull();
    expect(updateTurn([], asked)).toEqual(gone);
    // A development or the repository's release under the ID is none the installer replaces, nor is another theme's.
    expect(updateTurn([studio('0.9.0', 'dev')], asked)).toEqual(gone);
    expect(updateTurn([studio('2.0.0', 'bundled')], asked)).toEqual(gone);
    expect(updateTurn([{ ...studio('2.0.0'), id: 'aurora' }], asked)).toEqual(gone);
    // Someone's own release under the ID, unsigned, is never replaced by the catalog's; one as new or newer is kept.
    expect(updateTurn([studio('0.9.0', 'user', false)], asked)).toEqual({
      refuse: 'The theme was not updated: the release installed isn’t SiteOrigin’s, so the theme catalog’s release doesn’t replace it.'
    });
    expect(updateTurn([studio('1.0.0', 'user', false)], asked)).toEqual({ keep: studio('1.0.0', 'user', false) });
    // As the loader leaves an unsigned release: no `firstParty` at all.
    const { firstParty: _, ...unsigned } = studio('0.9.0');
    expect(updateTurn([unsigned], asked)).toMatchObject({ refuse: expect.stringContaining('isn’t SiteOrigin’s') });
    // The person's release is the one read, whatever else is loaded beside it.
    expect(updateTurn([{ ...studio('2.0.0'), id: 'aurora' }, studio('2.0.0', 'dev'), studio('0.9.0')], asked)).toBeNull();
    // The version asked for or a newer one, installed from a file meanwhile: kept, the same version under another digest
    // included, since a project may pin that one. Versions are ordered as releases are: 1.10.0 is newer than 1.9.0.
    expect(updateTurn([studio('1.0.0')], asked)).toEqual({ keep: studio('1.0.0') });
    expect(updateTurn([studio('1.10.0')], { theme: 'studio', version: '1.9.0' })).toEqual({ keep: studio('1.10.0') });
    expect(updateTurn([studio('1.9.0')], { theme: 'studio', version: '1.10.0' })).toBeNull();

    // As the main process asks it: a release kept is the answer, with nothing fetched and nothing put in place.
    const { service } = await catalogueOf(index([record(signed)]));
    const { net, server } = await archives({ '/studio/1.0.0.sopack': signed.bytes });
    const loaded = (packs: ReturnType<typeof studio>[]) => () => {
      const turn = updateTurn(packs, asked);
      return turn && 'keep' in turn ? turn.keep : undefined;
    };
    const kept = await install(service, net, want(signed), { loaded: loaded([studio('1.0.0')]) });
    expect(kept.result).toEqual({ ok: true, id: 'studio', name: 'Studio', version: '1.0.0', replaced: null, already: true });
    expect(server.requests).toEqual([]);
    expect(readdirSync(kept.themes)).toEqual([]);
    // An older one installed: downloaded and put in its place.
    const done = await install(service, net, want(signed), {
      loaded: loaded([studio('0.9.0')]),
      install: { installedVersion: () => '0.9.0' }
    });
    expect(done.result).toEqual({ ok: true, id: 'studio', name: 'Studio', version: '1.0.0', replaced: '0.9.0' });
    expect(server.requests.map((r) => r.url)).toEqual(['/studio/1.0.0.sopack']);
  });

  it('records how each release came, whatever its archive carries, and the record goes with the release (#4989)', async () => {
    const { service } = await catalogueOf(index([record(signed)]));
    const { net } = await archives({ '/studio/1.0.0.sopack': signed.bytes });
    const themes = tmp();
    const origin = () => originIn(themes);
    expect((await install(service, net, want(signed), { userDir: themes })).result).toMatchObject({ ok: true });
    expect(await origin()).toBe('catalog');
    // The very same signed archive chosen as a file replaces it, and says it came from a file: its digest is no clue.
    const file = join(tmp(), 'studio.sopack');
    writeFileSync(file, signed.bytes);
    expect(await installPackFile(file, themes, new Set())).toMatchObject({ ok: true, signed: true });
    expect(await origin()).toBe('file');
    // An archive that brings a record of its own, as a file or a folder, is recorded as what it is.
    for (const brings of ['file', 'folder'] as const) {
      const { dir } = writeSignedRelease(tmp(), 'studio', '1.0.0');
      if (brings === 'file') writeFileSync(join(dir, INSTALL_ORIGIN_FILE), 'catalog');
      else mkdirSync(join(dir, INSTALL_ORIGIN_FILE, 'catalog'), { recursive: true });
      if (brings === 'folder') writeFileSync(join(dir, INSTALL_ORIGIN_FILE, 'catalog', 'x'), 'catalog');
      const carried = join(tmp(), `carried-${brings}.sopack`);
      writeFileSync(carried, (await archiveOf(dir)).bytes);
      // The release checked before it goes in place never says what the archive's own record claims.
      const checked: unknown[] = [];
      const recheck = (pack: { installOrigin?: string }) => (checked.push(pack.installOrigin), null);
      expect(await installPackFile(carried, themes, new Set(), { recheck })).toMatchObject({ ok: true });
      expect(checked).toEqual([undefined]);
      expect(readFileSync(join(themes, 'studio', INSTALL_ORIGIN_FILE), 'utf8')).toBe('file');
      expect(await origin()).toBe('file');
    }
    // Only an installed release is said to have been installed: a development folder's or the app's own never is.
    for (const source of ['dev', 'bundled'] as const) expect(await originIn(themes, 'studio', source)).toBeUndefined();
    // Nor is a release only checked, not scanned: the installer's staged copy, say.
    expect((await loadPackDir(join(themes, 'studio'), { dir: themes, source: 'user' })).pack.installOrigin).toBeUndefined();
    // A record that says anything else is none, and the release still loads.
    writeFileSync(join(themes, 'studio', INSTALL_ORIGIN_FILE), 'elsewhere');
    expect(await origin()).toBeUndefined();
    // Removed, the record goes with it.
    expect(await removeInstalledPack('studio', themes)).toEqual({ ok: true });
    expect(readdirSync(themes)).toEqual([]);
  });

  it('says why when the catalogue can’t install it: not in the index, or no index at all', async () => {
    const { service } = await catalogueOf(index([record(signed)]));
    const { net, server } = await archives({});
    expect((await install(service, net, want(signed, '9.0.0'))).result).toMatchObject({ ok: false, reason: 'missing' });
    const none = createThemeCatalogue({
      source: { kind: 'off', reason: 'No catalogue.' },
      fetch: net.fetch,
      store: memoryCatalogueStore(),
      app: APP,
      loaded: () => ({ packs: [], committed: new Set() })
    });
    expect((await install(none, net, want(signed))).result).toEqual({ ok: false, reason: 'no-catalog', message: 'No catalogue.' });
    expect(server.requests).toEqual([]);
  });

  it('cancels a download part way, and a release checked but not yet in place, leaving nothing behind', async () => {
    const { service } = await catalogueOf(index([record(signed)]));
    const half = Math.floor(signed.bytes.length / 2);
    // Half the archive, then nothing more until the connection is closed.
    const { net } = await archives({}, (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(signed.bytes.length) });
      res.write(signed.bytes.subarray(0, half));
    });
    const abort = new AbortController();
    const part = await install(service, net, want(signed), {
      signal: abort.signal,
      onProgress: (p) => {
        if (p.received > 0) abort.abort();
      }
    });
    expect(part.result).toEqual({ ok: false, canceled: true, message: 'Canceled.' });
    expect(readdirSync(part.themes)).toEqual([]);
    // Canceled after it was downloaded and checked, at the last moment before it goes in place.
    const whole = await archives({ '/studio/1.0.0.sopack': signed.bytes });
    const late = new AbortController();
    const last = await install(service, whole.net, want(signed), {
      signal: late.signal,
      install: {
        whileQuiet: (swap) => {
          late.abort();
          return swap();
        }
      }
    });
    expect(last.result).toEqual({ ok: false, canceled: true, message: 'Canceled.' });
    expect(readdirSync(last.themes)).toEqual([]);
    // And over a release already installed, which stays.
    const installed = await install(service, whole.net, want(signed));
    expect(installed.result).toMatchObject({ ok: true });
    const later = new AbortController();
    const over = await install(service, whole.net, want(signed), {
      userDir: installed.themes,
      signal: later.signal,
      install: {
        whileQuiet: (swap) => {
          later.abort();
          return swap();
        }
      }
    });
    expect(over.result).toEqual({ ok: false, canceled: true, message: 'Canceled.' });
    expect(readdirSync(installed.themes)).toEqual(['studio']);
  });
});

describe('keeping project openings and theme changes apart', () => {
  it('holds a change until the openings under way end, and an opening until the change under way ends', async () => {
    const holds = createThemeHolds();
    const order: string[] = [];
    const release = await holds.hold();
    const other = await holds.hold();
    const changing = holds.change(async () => {
      order.push('change');
      await new Promise((r) => setTimeout(r, 20));
      order.push('changed');
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual([]);
    // An opening asked for while the change waits waits for it in turn.
    const opening = holds.hold().then((done) => {
      order.push('opening');
      return done;
    });
    release();
    release();
    expect(holds.held).toBe(1);
    await new Promise((r) => setTimeout(r, 10));
    // One opening still holds them.
    expect(order).toEqual([]);
    other();
    expect(holds.held).toBe(0);
    await changing;
    (await opening)();
    expect(order).toEqual(['change', 'changed', 'opening']);
    expect(holds.held).toBe(0);
  });

  it('runs one change at a time, and lets a failed change free the openings after it', async () => {
    const holds = createThemeHolds();
    const order: string[] = [];
    const first = holds.change(async () => {
      order.push('first');
      await new Promise((r) => setTimeout(r, 10));
      order.push('first failed');
      throw new Error('The disk failed.');
    });
    const second = holds.change(async () => {
      order.push('second');
      await new Promise((r) => setTimeout(r, 10));
      order.push('second done');
    });
    const third = holds.change(async () => void order.push('third'));
    await expect(first).rejects.toThrow('The disk failed.');
    await second;
    await third;
    (await holds.hold())();
    expect(order).toEqual(['first', 'first failed', 'second', 'second done', 'third']);
  });

  it('lets a change canceled while it waits for an opening give up its turn, and the openings after it go on', async () => {
    const holds = createThemeHolds();
    const release = await holds.hold();
    const abort = new AbortController();
    let ran = false;
    const changing = holds.change(async () => void (ran = true), abort.signal);
    const waited = expect(changing).rejects.toMatchObject({ name: 'AbortError' });
    // An opening behind it waits for it, until it is canceled.
    let opened = false;
    const opening = holds.hold().then((done) => ((opened = true), done));
    await new Promise((r) => setTimeout(r, 10));
    expect(opened).toBe(false);
    abort.abort();
    await waited;
    (await opening)();
    expect(opened).toBe(true);
    release();
    expect(ran).toBe(false);
    // Canceled before it began, it never waits at all.
    await expect(holds.change(async () => 1, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(holds.held).toBe(0);
    // Nor does one canceled while another change is under way.
    let finish!: () => void;
    const under = holds.change(() => new Promise<void>((r) => (finish = r)));
    const queued = new AbortController();
    let queuedRan = false;
    const behind = holds.change(async () => void (queuedRan = true), queued.signal);
    queued.abort();
    await expect(behind).rejects.toMatchObject({ name: 'AbortError' });
    finish();
    await under;
    expect(queuedRan).toBe(false);
  });
});

describe('downloading a project’s missing theme (#4993)', () => {
  /** Studio 1.1.0 as SiteOrigin signs it: the newer release a pin to 1.0.0 accepts. */
  let newer: Archive;
  beforeAll(async () => {
    newer = await archiveOf(writeSignedRelease(tmp(), 'studio', '1.1.0').dir);
  }, 120_000);

  const OPENING = 'opening-1';
  /** A project open read-only for want of Studio, pinned to 1.0.0 as `signed`. */
  const project = (digest = signed.digest) => ({
    opening: OPENING,
    state: { site: { themeId: 'studio' }, themeLock: { theme: { id: 'studio', version: '1.0.0', digest } } },
    readOnly: { themeMissing: true as const }
  });

  /** Offer, download and reopen as the main process does, through the real catalogue and installer. */
  async function repair(
    catalogue: ThemeCatalogue,
    net: TestNetwork,
    pick?: (offer: MissingThemeOffer) => { version: string; digest: string }
  ) {
    const themes = tmp();
    const reopened: string[] = [];
    const adopted: Array<ThemeAdoption | undefined> = [];
    const offer = () => missingThemeOffer(project(), catalogue, new Set());
    const shown = offer();
    const chosen = shown?.state === 'download' ? (pick ?? ((o) => o as { version: string; digest: string }))(shown) : null;
    const result = await installMissingTheme(
      { opening: OPENING, requestId: 'r1', version: chosen?.version ?? '1.0.0', digest: chosen?.digest ?? signed.digest },
      {
        current: project,
        offer,
        install: (request) => installCatalogueRelease(request, { catalogue, fetch: net.fetch, userDir: themes, reviewed: new Set() }),
        reopen: async (opening, adopt) => (reopened.push(opening), adopted.push(adopt), { ok: true })
      }
    );
    return { shown, result, reopened, adopted, themes };
  }

  it('fetches the exact release the project pins, archived or not, and reopens the project', async () => {
    const { service } = await catalogueOf(index([record(signed, '1.0.0', { status: 'archived' }), record(newer, '1.1.0')]));
    const { net, server } = await archives({ '/studio/1.0.0.sopack': signed.bytes, '/studio/1.1.0.sopack': newer.bytes });
    const { shown, result, reopened, adopted, themes } = await repair(service, net);
    // The release it records: reopened as it is, its theme lock unchanged.
    expect(adopted).toEqual([undefined]);
    expect(shown).toEqual({
      state: 'download',
      theme: 'studio',
      name: 'Studio',
      pinned: '1.0.0',
      version: '1.0.0',
      digest: signed.digest,
      size: signed.bytes.length,
      exact: true
    });
    expect(server.requests.map((r) => r.url)).toEqual(['/studio/1.0.0.sopack']);
    expect(result).toEqual({ ok: true });
    expect(reopened).toEqual([OPENING]);
    const { pack } = await loadPackDir(join(themes, 'studio'), { dir: themes, source: 'user' });
    expect(pack).toMatchObject({ version: '1.0.0', digest: signed.digest });
  });

  it('falls back to the newest release the pin accepts once the exact one is gone, and says why', async () => {
    const { service } = await catalogueOf(index([record(newer, '1.1.0')]));
    const { net, server } = await archives({ '/studio/1.1.0.sopack': newer.bytes });
    const { shown, result, reopened, adopted } = await repair(service, net);
    // A newer release in its place is an update the author chose (#5350): the project reopens moved to it.
    expect(adopted).toEqual([
      { theme: 'studio', from: { version: '1.0.0', digest: signed.digest }, to: { version: '1.1.0', digest: newer.digest } }
    ]);
    expect(shown).toMatchObject({
      state: 'download',
      version: '1.1.0',
      digest: newer.digest,
      exact: false,
      instead: 'The theme catalog has no release 1.0.0 of "studio".'
    });
    expect(server.requests.map((r) => r.url)).toEqual(['/studio/1.1.0.sopack']);
    expect(result).toEqual({ ok: true });
    expect(reopened).toEqual([OPENING]);
  });

  it('downloads nothing for a revoked pin with nothing newer, and says why and what to do instead', async () => {
    const revoked = [{ theme: 'studio', version: '1.0.0', digest: signed.digest, reason: 'It leaks form submissions.' }];
    const { service } = await catalogueOf(index([record(signed)], { revoked }));
    const { net, server } = await archives({ '/studio/1.0.0.sopack': signed.bytes });
    const { shown, result, reopened } = await repair(service, net);
    const reason =
      'SiteOrigin withdrew Studio 1.0.0: It leaks form submissions. The theme catalog has no newer release of Studio: open the project where Studio is installed and switch it to another theme to edit it here.';
    expect(shown).toEqual({ state: 'unavailable', theme: 'studio', pinned: '1.0.0', reason });
    expect(result).toEqual({ ok: false, message: reason });
    expect(server.requests).toEqual([]);
    expect(reopened).toEqual([]);
  });

  it('offline, leaves the project read-only and says the theme can be downloaded once online', async () => {
    // No index saved, and the catalogue's server can't be reached.
    const offline = createThemeCatalogue({
      source: { kind: 'remote', url: INDEX_URL },
      fetch: async (url) => ({
        ok: false,
        code: 'network',
        message: 'The network is unreachable.',
        host: new URL(url).hostname,
        redirected: false
      }),
      store: memoryCatalogueStore(),
      app: APP,
      loaded: () => ({ packs: [], committed: new Set() }),
      keys: () => ({ [CATALOGUE_KEY_ID]: catalogueKeys.publicKey }),
      now: () => NOW,
      setTimeout: () => null,
      clearTimeout: () => undefined
    });
    await offline.check();
    const { net, server } = await archives({ '/studio/1.0.0.sopack': signed.bytes });
    const { shown, result, reopened } = await repair(offline, net);
    expect(shown).toMatchObject({
      state: 'offline',
      pinned: '1.0.0',
      reason: expect.stringMatching(/The theme can be downloaded from the theme catalog once SiteOrigin Builder is online\.$/)
    });
    expect(result).toMatchObject({ ok: false });
    expect(server.requests).toEqual([]);
    expect(reopened).toEqual([]);
  });

  it('downloads nothing when the offer changed since it was shown, or the project was closed', async () => {
    const { service } = await catalogueOf(index([record(signed)]));
    const { net, server } = await archives({ '/studio/1.0.0.sopack': signed.bytes });
    for (const shown of [
      { version: '1.1.0', digest: signed.digest },
      { version: '1.0.0', digest: newer.digest }
    ]) {
      const changed = await repair(service, net, () => shown);
      expect(changed.result).toMatchObject({ ok: false, changed: true });
    }
    const closed = await installMissingTheme(
      { opening: 'another', requestId: 'r2', version: '1.0.0', digest: signed.digest },
      {
        current: project,
        offer: () => missingThemeOffer(project(), service, new Set()),
        install: () => Promise.reject(new Error('Not downloaded')),
        reopen: () => Promise.reject(new Error('Not reopened'))
      }
    );
    expect(closed).toEqual({ ok: false, message: 'The project was closed, so nothing was downloaded.' });
    expect(server.requests).toEqual([]);
  });

  it('offers nothing for a pin with no digest, a theme the app ships, or a project not open for want of it', async () => {
    const { service } = await catalogueOf(index([record(signed)]));
    const p = project();
    expect(
      missingThemeOffer({ ...p, state: { ...p.state, themeLock: { theme: { id: 'studio', version: '1.0.0' } } } }, service, new Set())
    ).toBeNull();
    expect(missingThemeOffer(p, service, new Set(['studio']))).toBeNull();
    expect(missingThemeOffer({ ...p, readOnly: null }, service, new Set())).toBeNull();
    // A digest that is not a manifest's SHA-256 names no release the catalogue could bring.
    const prefixed = {
      ...p,
      state: { ...p.state, themeLock: { theme: { id: 'studio', version: '1.0.0', digest: `sha256:${signed.digest}` } } }
    };
    expect(missingThemeOffer(prefixed, service, new Set())).toBeNull();
    // Read-only for another reason (another app is editing it): nothing to download.
    expect(missingThemeOffer({ ...p, readOnly: {} }, service, new Set())).toBeNull();
    // A lock whose version is not a release version: restoring the lock comes first.
    const odd = {
      ...p,
      state: { ...p.state, themeLock: { theme: { id: 'studio', version: 1 as unknown as string, digest: signed.digest } } }
    };
    expect(missingThemeOffer(odd, service, new Set())).toBeNull();
  });

  it('says a failed download can be tried again once online, and leaves the project as it is', async () => {
    const { service } = await catalogueOf(index([record(signed)]));
    const { net } = await archives({}, (req) => req.socket.destroy());
    const { result, reopened } = await repair(service, net);
    expect(result).toEqual({
      ok: false,
      message: expect.stringMatching(
        /^The theme could not be downloaded\. .* The theme can be downloaded once SiteOrigin Builder is online\.$/
      )
    });
    expect(reopened).toEqual([]);
  });

  it('says why the project was not reopened once the theme is installed', async () => {
    const { service } = await catalogueOf(index([record(signed)]));
    const { net } = await archives({ '/studio/1.0.0.sopack': signed.bytes });
    const themes = tmp();
    const result = await installMissingTheme(
      { opening: OPENING, requestId: 'r3', version: '1.0.0', digest: signed.digest },
      {
        current: project,
        offer: () => missingThemeOffer(project(), service, new Set()),
        install: (request) =>
          installCatalogueRelease(request, { catalogue: service, fetch: net.fetch, userDir: themes, reviewed: new Set() }),
        reopen: async () => ({ ok: false, message: 'Another app is editing it.' })
      }
    );
    expect(result).toEqual({
      ok: false,
      installed: true,
      message: 'Studio 1.0.0 is installed, but the project was not reopened to edit: Another app is editing it.'
    });
  });
});

describe('a project whose adopted release is missing beside a newer one installed (#5350)', () => {
  let newer: Archive;
  beforeAll(async () => {
    newer = await archiveOf(writeSignedRelease(tmp(), 'studio', '1.1.0').dir);
  }, 120_000);
  afterEach(async () => {
    await restorePacks();
  });

  const OPENING = 'opening-2';
  const project = () => ({
    opening: OPENING,
    state: { site: { themeId: 'studio' }, themeLock: { theme: { id: 'studio', version: '1.0.0', digest: signed.digest } } },
    readOnly: { themeMissing: true as const }
  });
  /** Studio `version` (`digest`) as the release installed in the person's themes folder, loaded under its ID. */
  function installedStudio(version: string, digest: string, kept: ThemePack[] = []): ThemePack {
    const pack: ThemePack = { ...findTheme('foundation')!, id: 'studio', name: 'Studio', version, digest, source: 'user', signed: true };
    registerPacks([...listThemes().filter((t) => t.id !== 'studio'), pack], kept);
    return pack;
  }

  it('downloads the release the project adopted beside the newer one installed, which stays the theme’s', async () => {
    const { service } = await catalogueOf(index([record(signed, '1.0.0', { status: 'archived' }), record(newer, '1.1.0')]));
    const { net, server } = await archives({ '/studio/1.0.0.sopack': signed.bytes });
    const themes = tmp();
    expect(
      await installCatalogueRelease(
        { theme: 'studio', version: '1.1.0', digest: newer.digest },
        {
          catalogue: service,
          fetch: (await archives({ '/studio/1.1.0.sopack': newer.bytes })).net.fetch,
          userDir: themes,
          reviewed: new Set()
        }
      )
    ).toMatchObject({ ok: true });
    installedStudio('1.1.0', newer.digest);
    const offer = missingThemeOffer(project(), service, new Set());
    expect(offer).toMatchObject({ state: 'download', version: '1.0.0', digest: signed.digest, exact: true });
    const asked: unknown[] = [];
    const reopened: string[] = [];
    const result = await installMissingTheme(
      { opening: OPENING, requestId: 'r1', version: '1.0.0', digest: signed.digest },
      {
        current: project,
        offer: () => missingThemeOffer(project(), service, new Set()),
        install: (request, how) => {
          asked.push(how);
          return installCatalogueRelease(request, {
            catalogue: service,
            fetch: net.fetch,
            userDir: themes,
            reviewed: new Set(),
            install: { installedVersion: () => '1.1.0', ...(how ?? {}) }
          });
        },
        reopen: async (opening, adopt) => (reopened.push(opening), expect(adopt).toBeUndefined(), { ok: true })
      }
    );
    expect(result).toEqual({ ok: true });
    expect(asked).toEqual([{ beside: true }]);
    expect(server.requests.map((r) => r.url)).toEqual(['/studio/1.0.0.sopack']);
    expect(reopened).toEqual([OPENING]);
    expect((await loadPackDir(join(themes, 'studio'), { dir: themes, source: 'user' })).pack.version).toBe('1.1.0');
    const kept = join(themes, '.releases', 'studio', signed.digest);
    expect((await loadPackDir(join(kept, 'studio'), { dir: kept, source: 'user' })).pack).toMatchObject({
      version: '1.0.0',
      digest: signed.digest
    });
    // An older release installed is replaced as before (kept for its own projects by the app), never stood beside.
    installedStudio('0.9.0', 'f'.repeat(64));
    asked.length = 0;
    await installMissingTheme(
      { opening: OPENING, requestId: 'r2', version: '1.0.0', digest: signed.digest },
      {
        current: project,
        offer: () => missingThemeOffer(project(), service, new Set()),
        install: async (_request, how) => (asked.push(how), { ok: false, reason: 'failed', message: 'Not this time.' }),
        reopen: async () => ({ ok: true })
      }
    );
    expect(asked).toEqual([undefined]);
  });

  it('offers the newer release installed as an explicit update once the catalogue can’t bring the adopted one, and never a withdrawn one', async () => {
    // The catalogue lists only a newer release still: the one installed is offered before another is downloaded.
    const { service } = await catalogueOf(index([record(newer, '1.1.0')]));
    installedStudio('1.1.0', newer.digest);
    const offer = missingThemeOffer(project(), service, new Set());
    expect(offer).toEqual({
      state: 'update',
      theme: 'studio',
      name: 'Studio',
      pinned: '1.0.0',
      version: '1.1.0',
      digest: newer.digest,
      reason: 'The theme catalog has no release 1.0.0 of "studio".'
    });
    // Withdrawn, the installed release is no update to offer: the catalogue's newest is downloaded as before.
    expect(missingThemeOffer(project(), service, new Set(), (d) => d === newer.digest)).toMatchObject({ state: 'download', exact: false });
    // Offline, the installed release is still offered, saying the adopted one can be downloaded once online.
    const offline = createThemeCatalogue({
      source: { kind: 'remote', url: INDEX_URL },
      fetch: async (url) => ({
        ok: false,
        code: 'network',
        message: 'The network is unreachable.',
        host: new URL(url).hostname,
        redirected: false
      }),
      store: memoryCatalogueStore(),
      app: APP,
      loaded: () => ({ packs: [], committed: new Set() }),
      keys: () => ({ [CATALOGUE_KEY_ID]: catalogueKeys.publicKey }),
      now: () => NOW,
      setTimeout: () => null,
      clearTimeout: () => undefined
    });
    await offline.check();
    expect(missingThemeOffer(project(), offline, new Set())).toMatchObject({
      state: 'update',
      version: '1.1.0',
      reason: expect.stringMatching(
        /The release it was made with can be downloaded from the theme catalog once SiteOrigin Builder is online\.$/
      )
    });
    // An older or equal release installed is no update.
    installedStudio('1.0.0', 'e'.repeat(64));
    expect(missingThemeOffer(project(), offline, new Set())).toMatchObject({ state: 'offline' });
    installedStudio('0.9.0', 'e'.repeat(64));
    expect(missingThemeOffer(project(), offline, new Set())).toMatchObject({ state: 'offline' });
    // Taking it reopens the project with the update to the very release shown, downloading nothing; one shown
    // differently is asked again.
    installedStudio('1.1.0', newer.digest);
    const reopened: Array<[string, ThemeAdoption | undefined]> = [];
    const opts = {
      current: project,
      offer: () => missingThemeOffer(project(), service, new Set()),
      install: () => Promise.reject(new Error('Nothing is downloaded.')),
      reopen: async (opening: string, adopt?: ThemeAdoption) => (reopened.push([opening, adopt]), { ok: true })
    };
    expect(
      await installMissingTheme({ opening: OPENING, requestId: 'u0', version: '1.2.0', digest: newer.digest, update: true }, opts)
    ).toMatchObject({
      ok: false,
      changed: true
    });
    // A download asked for while the offer is the update: asked again too.
    expect(await installMissingTheme({ opening: OPENING, requestId: 'u1', version: '1.1.0', digest: newer.digest }, opts)).toMatchObject({
      ok: false,
      changed: true
    });
    expect(reopened).toEqual([]);
    expect(
      await installMissingTheme({ opening: OPENING, requestId: 'u2', version: '1.1.0', digest: newer.digest, update: true }, opts)
    ).toEqual({
      ok: true
    });
    expect(reopened).toEqual([
      [OPENING, { theme: 'studio', from: { version: '1.0.0', digest: signed.digest }, to: { version: '1.1.0', digest: newer.digest } }]
    ]);
  });

  it('records the update in the project’s theme lock only while it records the release shown, keeping the rest of it', async () => {
    installedStudio('1.1.0', newer.digest);
    const adopt: ThemeAdoption = {
      theme: 'studio',
      from: { version: '1.0.0', digest: signed.digest },
      to: { version: '1.1.0', digest: newer.digest }
    };
    const dir = tmp();
    mkdirSync(join(dir, 'siteorigin'));
    const lockFile = join(dir, 'siteorigin', 'theme-lock.json');
    const siteFile = join(dir, 'siteorigin', 'site.json');
    writeFileSync(siteFile, JSON.stringify({ schemaVersion: SCHEMA_VERSION, themeId: 'studio' }));
    const components = { 'studio-hero': { componentId: 'hero.split', version: '1.0.0', hash: 'h1' } };
    const write = (theme: object) => writeFileSync(lockFile, JSON.stringify({ schemaVersion: SCHEMA_VERSION, theme, components }));
    // Changed since it was shown: left as it is.
    write({ id: 'studio', version: '1.0.0', digest: 'c'.repeat(64) });
    const before = readFileSync(lockFile, 'utf8');
    expect(await writeAdoptedThemeLock(dir, adopt)).toMatch(/theme lock changed since the update was shown/);
    expect(readFileSync(lockFile, 'utf8')).toBe(before);
    write({ id: 'studio', version: '1.0.0', digest: signed.digest });
    // The site switched to another theme outside the app since: left as it is too.
    writeFileSync(siteFile, JSON.stringify({ schemaVersion: SCHEMA_VERSION, themeId: 'other' }));
    expect(await writeAdoptedThemeLock(dir, adopt)).toMatch(/theme changed since the update was shown/);
    writeFileSync(siteFile, JSON.stringify({ schemaVersion: SCHEMA_VERSION, themeId: 'studio' }));
    // A lock linked to another project's is never written through.
    const elsewhere = join(tmp(), 'theme-lock.json');
    renameSync(lockFile, elsewhere);
    symlinkSync(elsewhere, lockFile);
    const outside = readFileSync(elsewhere, 'utf8');
    await expect(writeAdoptedThemeLock(dir, adopt)).rejects.toThrow();
    expect(readFileSync(elsewhere, 'utf8')).toBe(outside);
    rmSync(lockFile);
    write({ id: 'studio', version: '1.0.0', digest: signed.digest });
    // Nor through a project folder linked to another project's.
    const other = tmp();
    renameSync(join(dir, 'siteorigin'), join(other, 'siteorigin'));
    symlinkSync(join(other, 'siteorigin'), join(dir, 'siteorigin'));
    const theirs = readFileSync(join(other, 'siteorigin', 'theme-lock.json'), 'utf8');
    await expect(writeAdoptedThemeLock(dir, adopt)).rejects.toThrow(/escapes the project/);
    expect(readFileSync(join(other, 'siteorigin', 'theme-lock.json'), 'utf8')).toBe(theirs);
    rmSync(join(dir, 'siteorigin'));
    renameSync(join(other, 'siteorigin'), join(dir, 'siteorigin'));
    expect(await writeAdoptedThemeLock(dir, adopt)).toBeNull();
    expect(JSON.parse(readFileSync(lockFile, 'utf8'))).toEqual({
      schemaVersion: SCHEMA_VERSION,
      theme: { id: 'studio', version: '1.1.0', digest: newer.digest },
      components
    });
    // Another release installed by now, or the adopted one back on this computer: no update.
    const state = { site: { themeId: 'studio' }, themeLock: { theme: { id: 'studio', version: '1.0.0', digest: signed.digest } } };
    expect(adoptionProblem(state, adopt)).toBeNull();
    installedStudio('1.2.0', 'b'.repeat(64));
    expect(adoptionProblem(state, adopt)).toMatch(/1\.1\.0 is no longer the release installed/);
    // Another copy of the same version is no update.
    installedStudio('1.0.0', newer.digest);
    expect(adoptionProblem(state, { ...adopt, to: { version: '1.0.0', digest: newer.digest } })).toMatch(/is not newer than the release/);
    const back: ThemePack = {
      ...findTheme('foundation')!,
      id: 'studio',
      name: 'Studio',
      version: '1.0.0',
      digest: signed.digest,
      source: 'user'
    };
    installedStudio('1.1.0', newer.digest, [back]);
    expect(adoptionProblem(state, adopt)).toMatch(/is on this computer now/);
    rmSync(lockFile);
    expect(await writeAdoptedThemeLock(dir, adopt)).toMatch(/could not be read/);
  });
});
