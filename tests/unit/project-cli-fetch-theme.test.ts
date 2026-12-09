/**
 * `siteorigin theme fetch` (#5063): a project pinned to the signed release Studio 1.0.0, on a machine with no theme
 * installed, fetches it from a fixture catalogue (signed with a test catalogue key, its index and archives served on
 * loopback through the app's own fetch) into the folder the CLI reads themes from. The exact release is taken over a
 * newer one, archived or not; a withdrawn pin is refused before anything downloads, and `--newest` fetches the newest
 * release the pin takes instead; offline is said plainly, for the index and for the download. The app's own themes
 * folder is only added to, and the CLI's catalogue history refuses an older index served again.
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PACK_FORMAT } from '@catalogue/pack';
import type { CatalogueIndex, CatalogueRelease } from '@catalogue/catalogue-index';
import { SCHEMA_VERSION } from '@shared/types';
import { stateToDocs } from '../../src/main/project/documents';
import { signCatalogueIndex } from '../../src/main/packs/catalogue-index';
import { catalogueCacheFile } from '../../src/main/packs/theme-catalogue-cache';
import { newPackKeyPair, trustPackKeyForTests } from '../../src/main/packs/signing';
import { zipEntries } from '../../src/main/zip';
import { runCli, type CliOptions } from '../../src/main/project-cli/cli';
import { EXIT } from '../../src/main/project-cli/envelope';
import { cliCatalogueSource, fetchPinnedTheme, type FetchThemeDeps } from '../../src/main/project-cli/fetch-theme';
import { loadCliThemes } from '../../src/main/project-cli/themes';
import type { SafeFetch } from '../../src/main/safe-fetch';
import { restorePacks, ROOT } from './fixtures/packs';
import { projectOnRelease, TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './fixtures/installed-release';
import { serve, testNetwork, type TestServer } from './safe-fetch-harness';

vi.setConfig({ testTimeout: 120_000 });

const CATALOGUE_KEY_ID = 'test-catalogue';
const catalogueKeys = newPackKeyPair();
const NOW = new Date('2026-12-08T12:00:00Z');
const INDEX_URL = 'https://themes.example.com/catalogue/index.json';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

interface Archive {
  bytes: Buffer;
  digest: string;
}

const dirs: string[] = [];
const tmp = (name = 'so-fetch-theme-') => {
  const d = mkdtempSync(join(tmpdir(), name));
  dirs.push(d);
  return d;
};

/** The release folder `dir` as a `.sopack`: one folder named for the theme holding every file in it. */
async function archiveOf(dir: string): Promise<Archive> {
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const abs = join(e.parentPath, e.name);
      return { name: `studio/${relative(dir, abs).split(sep).join('/')}`, data: readFileSync(abs) };
    });
  return { bytes: await zipEntries(entries), digest: sha256(readFileSync(join(dir, 'pack.json'))) };
}

let untrust: () => void;
/** Studio 1.0.0 (the release the project pins) and 1.1.0, as SiteOrigin signs them, and the project's documents. */
let v100: Archive;
let v110: Archive;
let docs: Map<string, string>;
/** Studio 0.9.0 as a release folder, for a themes folder that holds an older release. */
let v090Dir: string;

beforeAll(async () => {
  const releases = tmp();
  const one = writeSignedRelease(join(releases, 'a'), 'studio', '1.0.0');
  v100 = await archiveOf(one.dir);
  v110 = await archiveOf(writeSignedRelease(join(releases, 'b'), 'studio', '1.1.0').dir);
  v090Dir = writeSignedRelease(join(releases, 'c'), 'studio', '0.9.0').dir;
  docs = stateToDocs(await projectOnRelease(one.dir));
  untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
}, 180_000);

afterAll(() => {
  untrust();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const servers: TestServer[] = [];
afterEach(async () => {
  await restorePacks();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const archivePath = (version: string) => `/studio/${version}.sopack`;

function record(archive: Archive, version: string, over: Partial<CatalogueRelease> = {}): CatalogueRelease {
  return {
    version,
    archive: { url: `https://themes.example.com${archivePath(version)}`, size: archive.bytes.length, sha256: sha256(archive.bytes) },
    digest: archive.digest,
    publishedAt: '2026-11-01T09:00:00Z',
    status: 'listed',
    compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '1.0.0' } },
    offers: { siteKits: [], styleVariations: [], fonts: ['Lora'], covers: [] },
    ...over
  };
}

function index(releases: CatalogueRelease[], over: Partial<CatalogueIndex> = {}): CatalogueIndex {
  return {
    format: 1,
    sequence: 5,
    issuedAt: '2026-12-01T00:00:00Z',
    expiresAt: '2026-12-15T00:00:00Z',
    revoked: [],
    themes: [{ id: 'studio', name: 'Studio', description: 'A calm theme.', author: 'SiteOrigin', license: 'MIT', tags: [], releases }],
    ...over
  };
}

/** A catalogue on loopback: the signed index and the archives, each by its path; every request is kept. */
async function catalogue(idx: CatalogueIndex): Promise<{ fetch: SafeFetch; server: TestServer }> {
  const file = Buffer.from(signCatalogueIndex(idx, catalogueKeys.privateKey, CATALOGUE_KEY_ID));
  const served: Record<string, Buffer> = {
    '/catalogue/index.json': file,
    [archivePath('1.0.0')]: v100.bytes,
    [archivePath('1.1.0')]: v110.bytes
  };
  const server = await serve((req, res) => {
    const body = served[req.url ?? ''];
    if (!body) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(body.length) }).end(body);
  });
  servers.push(server);
  return { fetch: testNetwork({ port: server.port }).fetch, server };
}

/** A machine that reaches nothing: every connection is refused. */
const offline: SafeFetch = testNetwork().fetch;

/** A project pinned to Studio 1.0.0, and the app's user data, with no theme installed. */
function machine() {
  const project = tmp('so-fetch-project-');
  for (const [p, t] of docs) {
    mkdirSync(dirname(join(project, p)), { recursive: true });
    writeFileSync(join(project, p), t);
  }
  return { project, userData: tmp('so-fetch-user-') };
}

/** Run the CLI as main runs it, its catalogue the fixture reached through `fetch`. */
async function cli(argv: string[], userData: string, fetch: SafeFetch, over: Partial<FetchThemeDeps> = {}) {
  const env = { SITEORIGIN_USER_DATA: userData };
  const load = (themesDir: string | undefined) => loadCliThemes({ resources: ROOT, themesDir, env });
  const opts: CliOptions = {
    loadThemes: load,
    fetchTheme: (args, themesDir) =>
      fetchPinnedTheme(args, {
        version: '1.2.0',
        env,
        reload: () => load(themesDir),
        source: { kind: 'remote', url: INDEX_URL },
        fetch,
        keys: () => ({ [CATALOGUE_KEY_ID]: catalogueKeys.publicKey }),
        now: () => NOW,
        ...over
      })
  };
  let out = '';
  const code = await runCli([...argv, '--json'], { stdout: (t) => (out += t), stderr: () => undefined, stdin: async () => '' }, opts);
  return { code, env: JSON.parse(out) as Record<string, unknown> & { result: Record<string, unknown> | null } };
}

const fetchedFrom = (server: TestServer) => server.requests.map((r) => r.url);

describe('siteorigin theme fetch (#5063)', () => {
  it('fetches the exact release the project pins over a newer one, and the project can then be checked', async () => {
    const { project, userData } = machine();
    const { fetch, server } = await catalogue(index([record(v100, '1.0.0'), record(v110, '1.1.0')]));
    expect((await cli(['doctor', '--project', project], userData, fetch)).code).toBe(EXIT.INVALID_PROJECT);

    const fetched = await cli(['theme', 'fetch', '--project', project], userData, fetch);
    expect(fetched).toMatchObject({
      code: EXIT.OK,
      env: {
        ok: true,
        command: 'theme.fetch',
        result: {
          status: 'fetched',
          theme: 'studio',
          version: '1.0.0',
          digest: v100.digest,
          archived: false,
          folder: join(userData, 'packs', 'studio')
        }
      }
    });
    expect(fetchedFrom(server)).toEqual(['/catalogue/index.json', archivePath('1.0.0')]);
    // Only the release, under its ID, in the app's themes folder: nothing staged is left beside it.
    expect(readdirSync(join(userData, 'packs'))).toEqual(['studio']);
    expect((await cli(['doctor', '--project', project], userData, fetch)).code).toBe(EXIT.OK);

    // Asked again, it is there: nothing is fetched, nothing asked of the network.
    const again = await cli(['theme', 'fetch', '--project', project], userData, offline);
    expect(again).toMatchObject({ code: EXIT.OK, env: { result: { status: 'installed', version: '1.0.0', digest: v100.digest } } });
  });

  it('fetches an archived release the project pins', async () => {
    const { project, userData } = machine();
    const { fetch, server } = await catalogue(index([record(v100, '1.0.0', { status: 'archived' }), record(v110, '1.1.0')]));
    const fetched = await cli(['theme', 'fetch', '--project', project], userData, fetch);
    expect(fetched).toMatchObject({ code: EXIT.OK, env: { result: { status: 'fetched', version: '1.0.0', archived: true } } });
    expect(fetchedFrom(server)).toEqual(['/catalogue/index.json', archivePath('1.0.0')]);
    expect((await cli(['doctor', '--project', project], userData, fetch)).code).toBe(EXIT.OK);
  });

  it('refuses a withdrawn pin before anything downloads, and fetches the newest release the pin takes when asked', async () => {
    const { project, userData } = machine();
    const revoked = [{ theme: 'studio', version: '1.0.0', digest: v100.digest, reason: 'It leaks form entries.' }];
    const { fetch, server } = await catalogue(index([record(v100, '1.0.0'), record(v110, '1.1.0')], { revoked }));
    const refused = await cli(['theme', 'fetch', '--project', project], userData, fetch);
    expect(refused).toMatchObject({
      code: EXIT.REFUSED,
      env: {
        ok: false,
        error: {
          code: 'THEME_WITHDRAWN',
          message:
            'SiteOrigin withdrew Studio 1.0.0: It leaks form entries. Run the command again with --newest to fetch the newest release this project can use instead.'
        }
      }
    });
    expect(fetchedFrom(server)).toEqual(['/catalogue/index.json']);
    expect(readdirSync(userData)).not.toContain('packs');

    const newest = await cli(['theme', 'fetch', '--project', project, '--newest'], userData, fetch);
    expect(newest).toMatchObject({ code: EXIT.OK, env: { result: { status: 'fetched', version: '1.1.0', digest: v110.digest } } });
    expect(fetchedFrom(server)).toEqual(['/catalogue/index.json', '/catalogue/index.json', archivePath('1.1.0')]);
    // A newer release is taken for the older pin.
    expect((await cli(['doctor', '--project', project], userData, fetch)).code).toBe(EXIT.OK);
    // The newest is there now: nothing more to fetch.
    const again = await cli(['theme', 'fetch', '--project', project, '--newest'], userData, fetch);
    expect(again).toMatchObject({ code: EXIT.OK, env: { result: { status: 'installed', version: '1.1.0' } } });
  });

  it('says plainly when the catalogue or the download cannot be reached, and leaves nothing behind', async () => {
    const { project, userData } = machine();
    const index_ = await cli(['theme', 'fetch', '--project', project], userData, offline);
    expect(index_).toMatchObject({
      code: EXIT.OFFLINE,
      env: {
        ok: false,
        error: {
          code: 'OFFLINE',
          message: expect.stringMatching(/^The theme catalog could not be reached: this computer may be offline\./)
        }
      }
    });
    // The index is reached, the archive's server is not.
    const { fetch } = await catalogue(index([record(v100, '1.0.0')]));
    const archiveOffline: SafeFetch = (url, options) => (url.endsWith('.sopack') ? offline(url, options) : fetch(url, options));
    const download = await cli(['theme', 'fetch', '--project', project], userData, archiveOffline);
    expect(download).toMatchObject({
      code: EXIT.OFFLINE,
      env: {
        error: {
          code: 'OFFLINE',
          message: expect.stringMatching(/^The theme’s download could not be reached: this computer may be offline\./)
        }
      }
    });
    expect(readdirSync(join(userData, 'packs'))).toEqual([]);
    expect((await cli(['doctor', '--project', project], userData, fetch)).code).toBe(EXIT.INVALID_PROJECT);
  });

  it("only adds to the app's themes folder, and replaces an older release in a folder named with --themes-dir", async () => {
    const { project, userData } = machine();
    const { fetch, server } = await catalogue(index([record(v100, '1.0.0')]));
    const older = join(userData, 'packs', 'studio');
    mkdirSync(dirname(older), { recursive: true });
    cpSync(v090Dir, older, { recursive: true });
    const refused = await cli(['theme', 'fetch', '--project', project], userData, fetch);
    expect(refused).toMatchObject({
      code: EXIT.REFUSED,
      env: {
        error: {
          code: 'REFUSED',
          message:
            'SiteOrigin Builder has release 0.9.0 of "studio" installed already, which the siteorigin CLI does not replace. Install 1.0.0 in SiteOrigin Builder, or fetch it into a folder of its own with --themes-dir <folder>.'
        }
      }
    });
    expect(fetchedFrom(server)).toEqual(['/catalogue/index.json']);
    expect(readdirSync(join(userData, 'packs'))).toEqual(['studio']);

    // The app's folder named with --themes-dir is still the app's.
    const viaFlag = await cli(['theme', 'fetch', '--project', project, '--themes-dir', join(userData, 'packs')], userData, fetch);
    expect(viaFlag).toMatchObject({ code: EXIT.REFUSED, env: { error: { code: 'REFUSED' } } });
    expect(readFileSync(join(older, 'pack.json'), 'utf8')).toContain('"0.9.0"');

    const named = tmp('so-fetch-themes-');
    cpSync(v090Dir, join(named, 'studio'), { recursive: true });
    const fetched = await cli(['theme', 'fetch', '--project', project, '--themes-dir', named], userData, fetch);
    expect(fetched).toMatchObject({
      code: EXIT.OK,
      env: { result: { status: 'fetched', version: '1.0.0', folder: join(named, 'studio') } }
    });
    expect(readdirSync(named)).toEqual(['studio']);
    expect((await cli(['doctor', '--project', project, '--themes-dir', named], userData, fetch)).code).toBe(EXIT.OK);
  });

  it('refuses to replace a release the app put in its folder while the download ran', async () => {
    const { project, userData } = machine();
    const { fetch } = await catalogue(index([record(v100, '1.0.0')]));
    const older = join(userData, 'packs', 'studio');
    // The app installs 0.9.0 after the first look, while the archive downloads.
    const racing: SafeFetch = (url, options) => {
      if (url.endsWith('.sopack')) cpSync(v090Dir, older, { recursive: true });
      return fetch(url, options);
    };
    const refused = await cli(['theme', 'fetch', '--project', project], userData, racing);
    expect(refused).toMatchObject({
      code: EXIT.REFUSED,
      env: { error: { code: 'REFUSED', message: expect.stringContaining('installed already, which the siteorigin CLI does not replace') } }
    });
    expect(readFileSync(join(older, 'pack.json'), 'utf8')).toContain('"0.9.0"');
    expect(readdirSync(join(userData, 'packs'))).toEqual(['studio']);
  });

  it("never replaces what the app's folder holds under the theme's ID in another case", async () => {
    const { project, userData } = machine();
    const { fetch } = await catalogue(index([record(v100, '1.0.0')]));
    const other = join(userData, 'packs', 'Studio');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'keep.txt'), 'the app’s');
    // Refused on a volume that ignores case; beside it on one that doesn't: either way, it is left as it was.
    await cli(['theme', 'fetch', '--project', project], userData, fetch);
    expect(readFileSync(join(other, 'keep.txt'), 'utf8')).toBe('the app’s');
  });

  it('with --newest, says a newer release already there was withdrawn rather than using it', async () => {
    const { project, userData } = machine();
    const named = tmp('so-fetch-themes-');
    const { fetch } = await catalogue(index([record(v100, '1.0.0'), record(v110, '1.1.0')]));
    expect((await cli(['theme', 'fetch', '--project', project, '--newest', '--themes-dir', named], userData, fetch)).code).toBe(EXIT.OK);
    const revoked = [{ theme: 'studio', version: '1.1.0', digest: v110.digest, reason: 'It drops the footer.' }];
    const later = await catalogue(index([record(v100, '1.0.0'), record(v110, '1.1.0')], { sequence: 6, revoked }));
    const withdrawn = await cli(['theme', 'fetch', '--project', project, '--newest', '--themes-dir', named], userData, later.fetch);
    expect(withdrawn).toMatchObject({
      code: EXIT.REFUSED,
      env: {
        error: {
          code: 'THEME_WITHDRAWN',
          message: `SiteOrigin withdrew Studio 1.1.0: It drops the footer. It is the release in ${join(named, 'studio')}: remove it, then run the command again to fetch one this project can use.`
        }
      }
    });
  });

  it('stops at a signal, leaving nothing behind', async () => {
    const { project, userData } = machine();
    const { fetch, server } = await catalogue(index([record(v100, '1.0.0')]));
    const stop = new AbortController();
    const stopping: SafeFetch = (url, options) => {
      if (url.endsWith('.sopack')) stop.abort();
      return fetch(url, options);
    };
    const stopped = await cli(['theme', 'fetch', '--project', project], userData, stopping, { signal: stop.signal });
    expect(stopped).toMatchObject({ code: EXIT.INTERNAL, env: { error: { message: 'Canceled: the theme was not installed.' } } });
    expect(readdirSync(join(userData, 'packs'))).toEqual([]);
    // Stopped before the index is asked for: nothing is.
    const early = await cli(['theme', 'fetch', '--project', project], userData, fetch, { signal: AbortSignal.abort() });
    expect(early.env.error).toMatchObject({ message: 'Canceled: the theme was not installed.' });
    expect(fetchedFrom(server).filter((u) => u.endsWith('index.json'))).toHaveLength(1);
  });

  it('refuses an index no trusted key signed, and a catalogue copy other than the pinned one, before any download', async () => {
    const { project, userData } = machine();
    const { fetch, server } = await catalogue(index([record(v100, '1.0.0')]));
    const untrusted = await cli(['theme', 'fetch', '--project', project], userData, fetch, { keys: () => ({}) });
    expect(untrusted).toMatchObject({ code: EXIT.INTERNAL, env: { error: { code: 'CATALOG_UNAVAILABLE' } } });
    const other = await catalogue(index([record(v100, '1.0.0', { digest: 'f'.repeat(64) })]));
    const copy = await cli(['theme', 'fetch', '--project', project], userData, other.fetch);
    expect(copy).toMatchObject({
      code: EXIT.INVALID_PROJECT,
      env: { error: { code: 'THEME_UNAVAILABLE', message: expect.stringContaining('is not the copy this project was made with') } }
    });
    expect([...fetchedFrom(server), ...fetchedFrom(other.server)].filter((u) => u.endsWith('.sopack'))).toEqual([]);
  });

  it('with --newest, takes the newest of several, keeps a newer one already there, and says a withdrawal with no replacement', async () => {
    const { project, userData } = machine();
    const named = tmp('so-fetch-themes-');
    // The pinned release is already there: --newest still asks the catalogue, and replaces it with the newest it takes.
    const { fetch, server } = await catalogue(index([record(v100, '1.0.0'), record(v110, '1.1.0')]));
    expect((await cli(['theme', 'fetch', '--project', project, '--themes-dir', named], userData, fetch)).env.result).toMatchObject({
      version: '1.0.0'
    });
    const newest = await cli(['theme', 'fetch', '--project', project, '--newest', '--themes-dir', named], userData, fetch);
    expect(newest).toMatchObject({ code: EXIT.OK, env: { result: { status: 'fetched', version: '1.1.0' } } });
    const asked = fetchedFrom(server).length;
    // A catalogue that offers only the pinned release now: the newer one here is kept, nothing downloaded.
    const older = await catalogue(index([record(v100, '1.0.0')], { sequence: 6 }));
    const kept = await cli(['theme', 'fetch', '--project', project, '--newest', '--themes-dir', named], userData, older.fetch);
    expect(kept).toMatchObject({ code: EXIT.OK, env: { result: { status: 'installed', version: '1.1.0' } } });
    expect(fetchedFrom(older.server)).toEqual(['/catalogue/index.json']);
    expect(fetchedFrom(server)).toHaveLength(asked);
    // The pin withdrawn and nothing newer offered.
    const fresh = machine();
    const revoked = [{ theme: 'studio', version: '1.0.0', digest: v100.digest, reason: 'It leaks form entries.' }];
    const none = await catalogue(index([record(v100, '1.0.0')], { revoked }));
    const withdrawn = await cli(['theme', 'fetch', '--project', fresh.project, '--newest'], fresh.userData, none.fetch);
    expect(withdrawn).toMatchObject({
      code: EXIT.REFUSED,
      env: {
        error: { code: 'THEME_WITHDRAWN', message: expect.stringMatching(/^SiteOrigin withdrew Studio 1\.0\.0: It leaks form entries\./) }
      }
    });
  });

  it('says so when the release it installed still does not load for the project', async () => {
    const { project, userData } = machine();
    const { fetch } = await catalogue(index([record(v100, '1.0.0')]));
    const result = await cli(['theme', 'fetch', '--project', project], userData, fetch, { reload: async () => undefined });
    expect(result).toMatchObject({
      code: EXIT.INTERNAL,
      env: {
        error: {
          code: 'INTERNAL',
          message: expect.stringMatching(/^Studio 1\.0\.0 was installed in .*, but the siteorigin CLI still can't use it/)
        }
      }
    });
  });

  it('is listed in the help, with the offline exit code', async () => {
    let out = '';
    await runCli(['help'], { stdout: (t) => (out += t), stderr: () => undefined, stdin: async () => '' });
    expect(out).toContain('theme fetch --newest');
    expect(out).toContain('8 offline');
    expect(EXIT.OFFLINE).toBe(8);
  });

  it('keeps the catalogue history it accepted, so an older index served again is refused', async () => {
    const { project, userData } = machine();
    const newer = await catalogue(index([record(v100, '1.0.0')], { sequence: 9 }));
    // Each run fetches into a folder of its own, so each has something to fetch and checks the index.
    const fresh = await cli(['theme', 'fetch', '--project', project, '--themes-dir', tmp('so-fetch-themes-')], userData, newer.fetch);
    expect(fresh.code).toBe(EXIT.OK);
    expect(readdirSync(userData).filter((n) => n.startsWith('cli-theme-catalog-'))).toHaveLength(1);
    const stale = await catalogue(index([record(v100, '1.0.0')], { sequence: 7 }));
    const refused = await cli(['theme', 'fetch', '--project', project, '--themes-dir', tmp('so-fetch-themes-')], userData, stale.fetch);
    expect(refused).toMatchObject({
      code: EXIT.INTERNAL,
      env: {
        error: {
          code: 'CATALOG_UNAVAILABLE',
          message: 'The theme catalog index is number 7, older than number 9, which this app already has.'
        }
      }
    });
    expect(fetchedFrom(stale.server)).toEqual(['/catalogue/index.json']);
    // On a machine with no history, the same index is taken.
    const clean = machine();
    expect((await cli(['theme', 'fetch', '--project', clean.project], clean.userData, stale.fetch)).code).toBe(EXIT.OK);
  });

  it("reads the app's saved history for the same catalogue as a floor, and never another catalogue's", async () => {
    const { project, userData } = machine();
    const newer = await catalogue(index([record(v100, '1.0.0')], { sequence: 9 }));
    expect((await cli(['theme', 'fetch', '--project', project, '--themes-dir', tmp('so-fetch-themes-')], userData, newer.fetch)).code).toBe(
      EXIT.OK
    );
    // The record the CLI saved is the app's format: as the app's own, on a machine where only the app has seen index 9.
    const [own] = readdirSync(userData).filter((n) => n.startsWith('cli-theme-catalog-'));
    const appRecord = readFileSync(join(userData, own), 'utf8');
    const app = machine();
    const appFile = catalogueCacheFile(INDEX_URL);
    writeFileSync(join(app.userData, appFile), appRecord);
    const stale = await catalogue(index([record(v100, '1.0.0')], { sequence: 8 }));
    const refused = await cli(['theme', 'fetch', '--project', app.project], app.userData, stale.fetch);
    expect(refused).toMatchObject({
      code: EXIT.INTERNAL,
      env: { error: { code: 'CATALOG_UNAVAILABLE', message: expect.stringContaining('number 8, older than number 9') } }
    });
    expect(fetchedFrom(stale.server)).toEqual(['/catalogue/index.json']);
    // Never written by the CLI.
    expect(readFileSync(join(app.userData, appFile), 'utf8')).toBe(appRecord);
    // The app's record of another catalogue is no floor for this one: kept in that catalogue's own file (#5136), and
    // refused even in this one's when its copy came from elsewhere.
    const elsewhere = 'https://elsewhere.example.com/index.json';
    const otherRecord = appRecord.replace(JSON.stringify(INDEX_URL), JSON.stringify(elsewhere));
    const other = machine();
    writeFileSync(join(other.userData, catalogueCacheFile(elsewhere)), otherRecord);
    expect((await cli(['theme', 'fetch', '--project', other.project], other.userData, stale.fetch)).code).toBe(EXIT.OK);
    const mislabelled = machine();
    writeFileSync(join(mislabelled.userData, appFile), otherRecord);
    expect((await cli(['theme', 'fetch', '--project', mislabelled.project], mislabelled.userData, stale.fetch)).code).toBe(EXIT.OK);
  });

  it('refuses a project whose lock pins no release, and reads no catalogue it has no address for', async () => {
    const { project, userData } = machine();
    const lockFile = join(project, 'siteorigin', 'theme-lock.json');
    const lock = JSON.parse(readFileSync(lockFile, 'utf8')) as { theme: { digest?: string } };
    delete lock.theme.digest;
    writeFileSync(lockFile, JSON.stringify(lock));
    const unpinned = await cli(['theme', 'fetch', '--project', project], userData, offline);
    expect(unpinned).toMatchObject({
      code: EXIT.INVALID_PROJECT,
      env: {
        error: {
          code: 'THEME_UNAVAILABLE',
          message: expect.stringContaining('does not pin a release of the theme "studio"'),
          paths: ['siteorigin/theme-lock.json']
        }
      }
    });
    const other = machine();
    const none = await cli(['theme', 'fetch', '--project', other.project], other.userData, offline, {
      source: { kind: 'off', reason: 'This version of SiteOrigin Builder has no theme catalog to fetch yet.' }
    });
    expect(none).toMatchObject({ code: EXIT.INTERNAL, env: { error: { code: 'CATALOG_UNAVAILABLE' } } });
    // With nothing named, the CLI reads SiteOrigin's catalogue (#4998).
    expect(cliCatalogueSource({})).toEqual({ kind: 'remote', url: 'https://themes.siteorigin.com/index.json' });
    expect(cliCatalogueSource({ SITEORIGIN_CATALOGUE_URL: 'https://themes.example.com/c' })).toEqual({
      kind: 'remote',
      url: 'https://themes.example.com/c/index.json'
    });
  });
});
