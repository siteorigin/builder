// Before an app release, the committed Foundation must be the release the live catalogue offers this version of the
// app, and this version must install it from there (#5064, docs/releasing.md): `npm run build:packs --
// --check-catalogue`.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SCHEMA_VERSION } from '@shared/types';
import { PACK_FORMAT, PACK_MANIFEST } from '@catalogue/pack';
import type { AppCompatibility, CatalogueIndex, CatalogueRelease } from '@catalogue/catalogue-index';
import { signCatalogueIndex } from '../../src/main/packs/catalogue-index';
import { PACK_SIGNATURE, newPackKeyPair, signPackManifest, trustPackKeyForTests } from '../../src/main/packs/signing';
import type { SafeFetch } from '../../src/main/safe-fetch';
import { zipEntries } from '../../src/main/zip';
import { LOCKED_RELEASES, LOCK_FILE, lockJson, readLock, type PackLock } from '../../scripts/packs/locked-releases';
import { catalogueCheckProblems } from '../../scripts/packs/catalogue-check';

const ROOT = resolve(import.meta.dirname, '..', '..');
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const RELEASE_KEY_ID = 'catalogue-check-test';
const RELEASE_KEYS = newPackKeyPair();
const CATALOGUE_KEY_ID = 'test-catalogue';
const CATALOGUE_KEYS = newPackKeyPair();
const APP: AppCompatibility = { version: '1.2.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION };
const NOW = new Date('2026-12-08T12:00:00Z');
const INDEX_URL = 'https://themes.example.com/catalogue/index.json';
const ARCHIVE_URL = 'https://themes.example.com/foundation/foundation.sopack';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-catalogue-check-'));
  dirs.push(d);
  return d;
};

/**
 * A copy of the committed releases with Foundation as a published release, signed with a key the test trusts and
 * pinned with its archive's SHA-256, and that archive, as builder-themes packs it.
 */
let root: string;
let archive: Buffer;
let digest: string;
let version: string;
let untrust = () => undefined as void;

beforeAll(async () => {
  untrust = trustPackKeyForTests(RELEASE_KEY_ID, RELEASE_KEYS.publicKey);
  root = mkdtempSync(join(tmpdir(), 'so-catalogue-check-root-'));
  for (const r of LOCKED_RELEASES) cpSync(join(ROOT, r.dir, r.id), join(root, r.dir, r.id), { recursive: true });
  const foundation = join(root, 'resources', 'packs', 'foundation');
  const manifest = readFileSync(join(foundation, PACK_MANIFEST));
  writeFileSync(join(foundation, PACK_SIGNATURE), signPackManifest(manifest, RELEASE_KEYS.privateKey, RELEASE_KEY_ID));
  const listed = Object.keys((JSON.parse(manifest.toString('utf8')) as { files: object }).files).sort();
  archive = await zipEntries(
    [PACK_MANIFEST, PACK_SIGNATURE, ...listed].map((f) => ({ name: `foundation/${f}`, data: readFileSync(join(foundation, f)) }))
  );
  digest = sha256(manifest);
  const lock = JSON.parse(readFileSync(join(ROOT, LOCK_FILE), 'utf8')) as PackLock;
  version = lock.packs.foundation.version;
  const release = { builderCommit: 'b'.repeat(40), keyId: RELEASE_KEY_ID, archiveSha256: sha256(archive) };
  writeFileSync(join(root, LOCK_FILE), lockJson({ ...lock, packs: { ...lock.packs, foundation: { version, digest, release } } }));
}, 120_000);

afterAll(() => {
  untrust();
  rmSync(root, { recursive: true, force: true });
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The record of Foundation in the catalogue: the committed release unless changed by `over`. */
function record(over: Partial<CatalogueRelease> = {}): CatalogueRelease {
  return {
    version,
    archive: { url: ARCHIVE_URL, size: archive.length, sha256: sha256(archive) },
    digest,
    publishedAt: '2026-12-01T09:00:00Z',
    status: 'listed',
    compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '1.0.0' } },
    offers: { siteKits: [], styleVariations: [], fonts: [], covers: [] },
    ...over
  };
}

function index(releases: CatalogueRelease[]): CatalogueIndex {
  return {
    format: 1,
    sequence: 1,
    issuedAt: '2026-12-01T00:00:00Z',
    expiresAt: '2026-12-15T00:00:00Z',
    revoked: [],
    themes: [
      { id: 'foundation', name: 'Foundation', description: 'The default theme.', author: 'SiteOrigin', license: 'MIT', tags: [], releases }
    ]
  };
}

/** A network serving the signed index and the archives by address; anything else is not found. */
function network(served: Record<string, Buffer>): SafeFetch {
  return async (url, opts) => {
    const body = served[url];
    if (!body) return { ok: false, code: 'http-status', status: 404, message: 'Not found.' } as never;
    if (opts.sink) await opts.sink(body);
    return {
      ok: true,
      url,
      status: 200,
      contentType: 'application/octet-stream',
      sniffed: 'binary',
      size: body.length,
      bytes: opts.sink ? Buffer.alloc(0) : body,
      redirected: false
    } as never;
  };
}

/** Check the copy against a catalogue publishing `releases`, the archive served as `served` (the committed one unless given). */
function check(releases: CatalogueRelease[], served: Buffer = archive) {
  const signed = Buffer.from(signCatalogueIndex(index(releases), CATALOGUE_KEYS.privateKey, CATALOGUE_KEY_ID));
  return catalogueCheckProblems(root, {
    source: { kind: 'remote', url: INDEX_URL },
    fetch: network({ [INDEX_URL]: signed, [ARCHIVE_URL]: served }),
    app: APP,
    keys: () => ({ [CATALOGUE_KEY_ID]: CATALOGUE_KEYS.publicKey }),
    now: () => NOW
  });
}

describe('checking the committed releases against the live catalogue (#5064)', () => {
  it('passes when the catalogue offers this app exactly the committed Foundation, and it installs from there', async () => {
    expect(await check([record()])).toEqual([]);
  }, 60_000);

  it('fails when the catalogue offers this app another Foundation first, or none', async () => {
    expect(await check([record(), record({ version: '9.0.0', digest: 'e'.repeat(64) })])).toEqual([
      `The theme catalog offers this version of the app foundation 9.0.0 (digest ${'e'.repeat(64)}), but the release committed here is foundation ${version} (digest ${digest}).`
    ]);
    expect(await check([record({ digest: 'e'.repeat(64) })])).toEqual([
      `The theme catalog offers this version of the app foundation ${version} (digest ${'e'.repeat(64)}), but the release committed here is foundation ${version} (digest ${digest}).`
    ]);
    // Built for another app: this one is offered nothing.
    expect(await check([record({ compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '2.0.0' } } })])).toEqual(
      [`The theme catalog offers this version of the app no release of foundation; ${LOCK_FILE} pins foundation ${version}.`]
    );
  }, 60_000);

  it('fails when the catalogue publishes another archive of it, or one this app does not install as committed', async () => {
    const other = Buffer.concat([archive, Buffer.from('x')]);
    expect(await check([record({ archive: { url: ARCHIVE_URL, size: other.length, sha256: sha256(other) } })], other)).toEqual([
      `The theme catalog's foundation ${version} is another archive (SHA-256 ${sha256(other)}) than ${LOCK_FILE} pins.`
    ]);
    // The archive served is not the one the record names: the install refuses it.
    const problems = await check([record()], Buffer.alloc(archive.length));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      new RegExp(`^This version of the app does not install foundation ${version.replaceAll('.', '\\.')} from the theme catalog: `)
    );
  }, 60_000);

  it('fails when what it installs is not the committed release, file for file', async () => {
    // The same release and signature, its pack.sig written in other bytes: it installs, signed, but is not what is committed.
    const foundation = join(root, 'resources', 'packs', 'foundation');
    const signature = `${JSON.stringify(JSON.parse(readFileSync(join(foundation, PACK_SIGNATURE), 'utf8')))}\n`;
    const manifest = readFileSync(join(foundation, PACK_MANIFEST));
    const listed = Object.keys((JSON.parse(manifest.toString('utf8')) as { files: object }).files).sort();
    const other = await zipEntries(
      [PACK_MANIFEST, PACK_SIGNATURE, ...listed].map((f) => ({
        name: `foundation/${f}`,
        data: f === PACK_SIGNATURE ? Buffer.from(signature) : readFileSync(join(foundation, f))
      }))
    );
    const copy = tmp();
    cpSync(root, copy, { recursive: true });
    const lock = readLock(copy);
    const release = { ...lock.packs.foundation.release!, archiveSha256: sha256(other) };
    writeFileSync(
      join(copy, LOCK_FILE),
      lockJson({ ...lock, packs: { ...lock.packs, foundation: { ...lock.packs.foundation, release } } })
    );
    const signed = Buffer.from(
      signCatalogueIndex(
        index([record({ archive: { url: ARCHIVE_URL, size: other.length, sha256: sha256(other) } })]),
        CATALOGUE_KEYS.privateKey,
        CATALOGUE_KEY_ID
      )
    );
    const problems = await catalogueCheckProblems(copy, {
      source: { kind: 'remote', url: INDEX_URL },
      fetch: network({ [INDEX_URL]: signed, [ARCHIVE_URL]: other }),
      app: APP,
      keys: () => ({ [CATALOGUE_KEY_ID]: CATALOGUE_KEYS.publicKey }),
      now: () => NOW
    });
    expect(problems).toEqual([
      `foundation ${version} as installed from the theme catalog is not the release committed in resources/packs/foundation: ${PACK_SIGNATURE} differ.`
    ]);
  }, 60_000);

  it('fails without a catalogue to check, or with committed releases that do not match their lock', async () => {
    const off = await catalogueCheckProblems(root, {
      source: { kind: 'off', reason: 'No theme catalog is published yet.' },
      fetch: network({}),
      app: APP
    });
    expect(off).toEqual(['There is no theme catalog to check against: No theme catalog is published yet.']);
    const unreachable = await catalogueCheckProblems(root, {
      source: { kind: 'remote', url: INDEX_URL },
      fetch: network({}),
      app: APP,
      keys: () => ({ [CATALOGUE_KEY_ID]: CATALOGUE_KEYS.publicKey }),
      now: () => NOW
    });
    expect(unreachable).toHaveLength(1);
    expect(unreachable[0]).toMatch(/^The theme catalog could not be checked now: /);
    // Signed by a catalogue key this app does not trust.
    const signed = Buffer.from(signCatalogueIndex(index([record()]), newPackKeyPair().privateKey, CATALOGUE_KEY_ID));
    const forged = await catalogueCheckProblems(root, {
      source: { kind: 'remote', url: INDEX_URL },
      fetch: network({ [INDEX_URL]: signed, [ARCHIVE_URL]: archive }),
      app: APP,
      keys: () => ({ [CATALOGUE_KEY_ID]: CATALOGUE_KEYS.publicKey }),
      now: () => NOW
    });
    expect(forged[0]).toMatch(/^The theme catalog could not be checked now: /);
    const copy = tmp();
    cpSync(root, copy, { recursive: true });
    const lock = readLock(copy);
    writeFileSync(
      join(copy, LOCK_FILE),
      lockJson({ ...lock, packs: { ...lock.packs, foundation: { ...lock.packs.foundation, digest: '0'.repeat(64) } } })
    );
    const problems = await catalogueCheckProblems(copy, {
      source: { kind: 'remote', url: INDEX_URL },
      fetch: network({}),
      app: APP
    });
    expect(problems).toEqual([`resources/packs/foundation has digest ${digest}; ${LOCK_FILE} pins ${'0'.repeat(64)}.`]);
  }, 60_000);
});
