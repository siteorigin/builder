// A shipped theme's committed release is the one builder-themes published (#5064): `npm run build:packs` takes it from
// the release build's output, exactly as it was signed, and refuses anything that is not that release.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { PACK_MANIFEST } from '@catalogue/pack';
import { PACK_SIGNATURE, newPackKeyPair, signPackManifest, trustPackKeyForTests } from '../../src/main/packs/signing';
import { zipEntries } from '../../src/main/zip';
import { STAGING } from '../../scripts/packs/locked-releases';
import { RELEASE_RECORD, stagePublishedRelease, type ReleaseRecord } from '../../scripts/packs/published-release';
import { TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './fixtures/installed-release';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const COMMIT = 'a'.repeat(40);
const BUILDER = 'b'.repeat(40);

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-published-release-'));
  dirs.push(d);
  return d;
};

/** Studio 1.0.0 as builder-themes signs it: its release folder's files, by path. */
let release: Map<string, Buffer>;
let untrust = () => undefined as void;

beforeAll(() => {
  untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
  const { dir } = writeSignedRelease(tmp(), 'studio', '1.0.0');
  release = new Map(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const abs = join(e.parentPath, e.name);
        return [relative(dir, abs).split(sep).join('/'), readFileSync(abs)];
      })
  );
}, 120_000);

afterAll(() => untrust());
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The entries builder-themes packs: pack.json, pack.sig, then the files the manifest lists, sorted, under `studio/`. */
function publishedEntries(files: Map<string, Buffer> = release): { name: string; data: Buffer }[] {
  const listed = Object.keys((JSON.parse(files.get(PACK_MANIFEST)!.toString('utf8')) as { files: object }).files).sort();
  return [PACK_MANIFEST, PACK_SIGNATURE, ...listed].filter((f) => files.has(f)).map((f) => ({ name: `studio/${f}`, data: files.get(f)! }));
}

/**
 * The release build's output for studio: its archive of `entries` and the record beside it, with `over` changed in the
 * record. Returns the output folder.
 */
async function output(
  entries = publishedEntries(),
  over: (r: ReleaseRecord) => ReleaseRecord = (r) => r,
  archive?: (bytes: Buffer) => Buffer
): Promise<string> {
  const out = tmp();
  mkdirSync(join(out, 'studio'));
  const bytes = await zipEntries(entries);
  const manifest = entries.find((e) => e.name === `studio/${PACK_MANIFEST}`)?.data ?? Buffer.alloc(0);
  const record: ReleaseRecord = {
    id: 'studio',
    version: '1.0.0',
    archive: { path: 'studio-1.0.0.sopack', bytes: bytes.length, sha256: sha256(bytes) },
    manifestDigest: sha256(manifest),
    keyId: TEST_KEY_ID,
    publishable: true,
    source: { commit: COMMIT, dirty: false, builder: BUILDER }
  };
  writeFileSync(join(out, 'studio', 'studio-1.0.0.sopack'), archive ? archive(bytes) : bytes);
  writeFileSync(join(out, 'studio', RELEASE_RECORD), JSON.stringify(over(record), null, 2));
  return out;
}

/** Stage studio from `out` into a fresh releases folder; returns the folder with the result or the error. */
async function staged(out: string) {
  const dir = tmp();
  const result = await stagePublishedRelease(out, 'studio', dir, COMMIT).catch((e: Error) => e);
  return { dir, result };
}

describe('a published release, taken from the release build (#5064)', () => {
  it('is staged exactly as it was signed, with the provenance its pin records', async () => {
    const { dir, result } = await staged(await output());
    if (result instanceof Error) throw result;
    const at = join(dir, STAGING, 'studio');
    // Every file the archive holds, byte for byte, the signature included, and nothing else.
    const entries = publishedEntries();
    const files = readdirSync(at, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => relative(at, join(e.parentPath, e.name)).split(sep).join('/'))
      .sort();
    expect(files).toEqual(entries.map((e) => e.name.slice('studio/'.length)).sort());
    for (const e of entries) expect(readFileSync(join(at, e.name.slice('studio/'.length))).equals(e.data), e.name).toBe(true);
    const bytes = await zipEntries(entries);
    expect(result.digest).toBe(sha256(release.get(PACK_MANIFEST)!));
    expect(result.release).toEqual({ builderCommit: BUILDER, keyId: TEST_KEY_ID, archiveSha256: sha256(bytes) });
    expect(result.pack).toMatchObject({ id: 'studio', version: '1.0.0', digest: result.digest, source: 'bundled' });
  }, 60_000);

  it('is refused unless it is a publishable, signed release of the theme from the checkout’s commit, built clean', async () => {
    const cases: [string, (r: ReleaseRecord) => ReleaseRecord, RegExp][] = [
      ['test key', (r) => ({ ...r, publishable: false }), /is not publishable: it was signed with test-key, not SiteOrigin's release key/],
      ['dirty', (r) => ({ ...r, source: { ...r.source, dirty: true } }), /built from a builder-themes checkout with uncommitted changes/],
      [
        'another commit',
        (r) => ({ ...r, source: { ...r.source, commit: 'c'.repeat(40) } }),
        /was built from builder-themes cccccccccccc, but the checkout is at aaaaaaaaaaaa/
      ],
      ['another theme', (r) => ({ ...r, id: 'aurora' }), /records a release of "aurora", not studio/],
      [
        'another archive name',
        (r) => ({ ...r, archive: { ...r.archive, path: '../studio.sopack' } }),
        /names the archive "\.\.\/studio\.sopack"/
      ],
      ['no builder commit', (r) => ({ ...r, source: { ...r.source, builder: 'develop' } }), /is not a release record/],
      [
        'a version that names a path',
        (r) => ({ ...r, version: '../../escape', archive: { ...r.archive, path: 'studio-../../escape.sopack' } }),
        /is not a release record/
      ],
      [
        'another size',
        (r) => ({ ...r, archive: { ...r.archive, bytes: r.archive.bytes + 1 } }),
        /could not be read \(it is not the \d+ bytes release\.json records\)/
      ],
      ['another archive', (r) => ({ ...r, archive: { ...r.archive, sha256: '0'.repeat(64) } }), /is not the archive release\.json records/],
      ['another manifest', (r) => ({ ...r, manifestDigest: '0'.repeat(64) }), /pack\.json is not the manifest release\.json records/],
      ['another key', (r) => ({ ...r, keyId: 'siteorigin-2026' }), /is signed with test-key; release\.json says siteorigin-2026/]
    ];
    for (const [name, over, refusal] of cases) {
      const { dir, result } = await staged(await output(undefined, over));
      expect(result, name).toBeInstanceOf(Error);
      expect((result as Error).message, name).toMatch(refusal);
      expect(existsSync(join(dir, STAGING, 'studio')), name).toBe(false);
    }
    const missing = tmp();
    const { result } = await staged(missing);
    expect((result as Error).message).toMatch(/studio\/release\.json in .* could not be read/);
  }, 60_000);

  it('is refused when its archive is not exactly what the signature covers, or the signature is not one this app trusts', async () => {
    const entries = publishedEntries();
    const manifest = release.get(PACK_MANIFEST)!;
    const cases: [string, { name: string; data: Buffer }[], RegExp][] = [
      ['a file the manifest does not list', [...entries, { name: 'studio/extra.txt', data: Buffer.from('x') }], /does not hold exactly/],
      [
        'a file outside its folder',
        [...entries, { name: 'other/pack.json', data: manifest }],
        /holds other\/pack\.json, outside its studio folder/
      ],
      ['no signature', entries.filter((e) => e.name !== `studio/${PACK_SIGNATURE}`), /has no pack\.sig: it is not a signed release/],
      [
        'a key this app does not trust',
        entries.map((e) =>
          e.name === `studio/${PACK_SIGNATURE}`
            ? { ...e, data: Buffer.from(signPackManifest(manifest, newPackKeyPair().privateKey, 'stranger')) }
            : e
        ),
        /which this version of SiteOrigin Builder does not trust/
      ],
      [
        'a forged signature',
        entries.map((e) =>
          e.name === `studio/${PACK_SIGNATURE}`
            ? { ...e, data: Buffer.from(signPackManifest(manifest, newPackKeyPair().privateKey, TEST_KEY_ID)) }
            : e
        ),
        /does not match the pack/
      ]
    ];
    for (const [name, archived, refusal] of cases) {
      const { dir, result } = await staged(await output(archived));
      expect(result, name).toBeInstanceOf(Error);
      expect((result as Error).message, name).toMatch(refusal);
      expect(existsSync(join(dir, STAGING, 'studio')), name).toBe(false);
    }
    // The archive on disk is not the one its record describes.
    const { result } = await staged(await output(undefined, undefined, (bytes) => Buffer.concat([bytes, Buffer.from('x')])));
    expect((result as Error).message).toMatch(/is not the archive release\.json records/);
  }, 60_000);
});
