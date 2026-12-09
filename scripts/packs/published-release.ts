/**
 * A shipped theme's committed release is the one builder-themes published (#5064): not built here against this
 * checkout's code, but taken from builder-themes' release build, the signed `.sopack` people download, so the tests run
 * against the bytes the catalogue offers. That build (`npm run sopack`, its Sopack workflow run with `production`
 * ticked) writes each theme into a folder of its own in its output (the `sopack-release` artifact, or `dist/sopack/`):
 *
 *   <id>/release.json            the archive's size and SHA-256, the manifest digest, the key it was signed with,
 *                                whether it is publishable, and the builder-themes and Builder commits it was built from
 *   <id>/<id>-<version>.sopack   the release
 *
 * stagePublishedRelease checks the archive against its record, unpacks it exactly as it was signed (`pack.json`,
 * `pack.sig` and the files the manifest lists, nothing else), checks the signature with the keys this app trusts and
 * loads it both as an installed theme and as the app loads a committed one, before refreshReleases puts it in place.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { PACK_ID_RE, PACK_MANIFEST } from '@catalogue/pack';
import { extractEntries, readZipEntries } from '../../src/main/unzip';
import { LIMITS, loadPackDir } from '../../src/main/packs/loader';
import { PACK_SIGNATURE, checkPackSignature } from '../../src/main/packs/signing';
import { packKitProblems, packTokenProblems } from '../../src/main/packs/build';
import { packManifestProblems } from '../../src/main/codecheck';
import { STAGING, type PublishedPin, type StagedRelease } from './locked-releases';

/** The record of a release builder-themes' release build writes beside its archive. */
export const RELEASE_RECORD = 'release.json';

/** What a release record holds, as far as a refresh reads it. */
export interface ReleaseRecord {
  id: string;
  version: string;
  archive: { path: string; bytes: number; sha256: string };
  manifestDigest: string;
  keyId: string;
  publishable: boolean;
  source: { commit: string; dirty: boolean; builder: string };
}

const SHA256 = /^[0-9a-f]{64}$/;
/** A release's version: it names the archive's file, so nothing that could name a path. */
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The most a release record may be: a few screenshots' lines beside the release's own. */
const MAX_RECORD_BYTES = 256 * 1024;

/**
 * The record of `id`'s release in the release build output `releaseDir`, checked for shape and held to what a refresh
 * takes: a publishable release of `id`, signed, from the clean builder-themes commit `commit`.
 */
export function readReleaseRecord(releaseDir: string, id: string, commit: string): ReleaseRecord {
  const file = join(releaseDir, id, RELEASE_RECORD);
  const where = `${id}/${RELEASE_RECORD} in ${releaseDir}`;
  let text: string;
  try {
    if (statSync(file).size > MAX_RECORD_BYTES) throw new Error(`it is larger than ${MAX_RECORD_BYTES / 1024} KB`);
    text = readFileSync(file, 'utf8');
  } catch (e) {
    throw new Error(
      `${where} could not be read (${(e as Error).message}). Name the output of builder-themes' release build, the folder holding each theme's folder.`
    );
  }
  let r: ReleaseRecord;
  try {
    r = JSON.parse(text) as ReleaseRecord;
  } catch {
    throw new Error(`${where} is not JSON.`);
  }
  const shaped =
    r &&
    typeof r === 'object' &&
    typeof r.id === 'string' &&
    typeof r.version === 'string' &&
    VERSION.test(r.version) &&
    typeof r.manifestDigest === 'string' &&
    SHA256.test(r.manifestDigest) &&
    typeof r.keyId === 'string' &&
    r.keyId.length > 0 &&
    r.keyId.length <= 200 &&
    typeof r.publishable === 'boolean' &&
    typeof r.archive?.path === 'string' &&
    Number.isSafeInteger(r.archive.bytes) &&
    r.archive.bytes > 0 &&
    typeof r.archive.sha256 === 'string' &&
    SHA256.test(r.archive.sha256) &&
    typeof r.source?.commit === 'string' &&
    COMMIT.test(r.source.commit) &&
    typeof r.source.dirty === 'boolean' &&
    typeof r.source.builder === 'string' &&
    COMMIT.test(r.source.builder);
  if (!shaped) throw new Error(`${where} is not a release record builder-themes' release build writes.`);
  if (r.id !== id || !PACK_ID_RE.test(r.id)) throw new Error(`${where} records a release of ${JSON.stringify(r.id)}, not ${id}.`);
  if (r.archive.path !== `${id}-${r.version}.sopack`)
    throw new Error(`${where} names the archive ${JSON.stringify(r.archive.path)}, not ${id}-${r.version}.sopack.`);
  if (!r.publishable)
    throw new Error(
      `${where} is not publishable: it was signed with ${r.keyId}, not SiteOrigin's release key. Take the output of the Sopack workflow's production run.`
    );
  if (r.source.dirty) throw new Error(`${where} was built from a builder-themes checkout with uncommitted changes.`);
  if (r.source.commit !== commit)
    throw new Error(
      `${where} was built from builder-themes ${r.source.commit.slice(0, 12)}, but the checkout is at ${commit.slice(0, 12)}. Check out the commit the release was built from, so every committed release comes from it.`
    );
  return r;
}

/** Every file under `dir`, as paths relative to it with forward slashes, sorted. */
const filesUnder = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .sort();

/**
 * Stage the published release of `id` from the release build output `releaseDir` in `<dir>/STAGING/<id>`, where `dir`
 * is the releases folder it goes in, exactly as it was signed, and return it loaded as the app loads a committed
 * release, with the provenance its pin records. `commit` is the builder-themes commit the refresh comes from, which the
 * release must have been built from. Throws, saying why, for anything that is not that release.
 */
export async function stagePublishedRelease(releaseDir: string, id: string, dir: string, commit: string): Promise<StagedRelease> {
  const record = readReleaseRecord(releaseDir, id, commit);
  const where = `${id}/${record.archive.path}`;
  // The bytes checked are the bytes unpacked: read once, checked, and unpacked from a copy no one else writes.
  const bytes = (() => {
    try {
      const file = join(releaseDir, id, record.archive.path);
      // Its size first, so a file far larger than its record says is never read whole.
      if (statSync(file).size !== record.archive.bytes)
        throw new Error(`it is not the ${record.archive.bytes} bytes ${RELEASE_RECORD} records`);
      return readFileSync(file);
    } catch (e) {
      throw new Error(`${where} could not be read: ${(e as Error).message}`);
    }
  })();
  if (bytes.length !== record.archive.bytes || sha256(bytes) !== record.archive.sha256)
    throw new Error(`${where} is not the archive ${RELEASE_RECORD} records (its size or SHA-256 differs).`);
  const scratch = mkdtempSync(join(tmpdir(), 'so-published-release-'));
  const staged = join(dir, STAGING, id);
  try {
    const file = join(scratch, record.archive.path);
    writeFileSync(file, bytes);
    const entries = await readZipEntries(file);
    if (entries.some((e) => e.special)) throw new Error(`${where} holds a link or another file that is not a plain file.`);
    // builder-themes' archive holds files alone, none of them executable (the Builder's deterministic ZIP, zip.ts): a
    // folder entry or an executable one is not the published archive's.
    if (entries.some((e) => e.directory || e.executable))
      throw new Error(`${where} holds a folder entry or an executable file, which a published release's archive never does.`);
    const archived = entries
      .filter((e) => !e.directory)
      .map((e) => e.path)
      .sort();
    const outside = archived.filter((p) => !p.startsWith(`${id}/`));
    if (outside.length) throw new Error(`${where} holds ${outside.slice(0, 5).join(', ')}, outside its ${id} folder.`);
    if (entries.reduce((n, e) => n + e.size, 0) > LIMITS.packBytes)
      throw new Error(`${where} is larger than ${LIMITS.packBytes / 1024 ** 2} MB, the most a theme may be.`);
    mkdirSync(staged, { recursive: true });
    await extractEntries(file, entries, `${id}/`, staged);
    const manifest = readFileSync(join(staged, PACK_MANIFEST));
    if (sha256(manifest) !== record.manifestDigest)
      throw new Error(`${where}'s ${PACK_MANIFEST} is not the manifest ${RELEASE_RECORD} records (its digest differs).`);
    const signature = (() => {
      try {
        return readFileSync(join(staged, PACK_SIGNATURE), 'utf8');
      } catch {
        throw new Error(`${where} has no ${PACK_SIGNATURE}: it is not a signed release.`);
      }
    })();
    const checked = checkPackSignature(manifest, signature);
    if (!checked.ok) throw new Error(`${where}: ${checked.reason}`);
    if (checked.keyId !== record.keyId)
      throw new Error(`${where} is signed with ${checked.keyId}; ${RELEASE_RECORD} says ${record.keyId}.`);
    // Exactly what the signature covers, each file once: the manifest, the signature and the files the manifest lists.
    const listed = [PACK_MANIFEST, PACK_SIGNATURE, ...Object.keys((JSON.parse(manifest.toString('utf8')) as { files: object }).files)]
      .map((rel) => `${id}/${rel}`)
      .sort();
    if (archived.join('\n') !== listed.join('\n'))
      throw new Error(`${where} does not hold exactly ${PACK_MANIFEST}, ${PACK_SIGNATURE} and the files its manifest lists.`);
    if (filesUnder(staged).join('\n') !== listed.map((p) => p.slice(id.length + 1)).join('\n'))
      throw new Error(`${where} did not unpack to exactly the files it holds.`);
    // As a person who installs it gets it: an installed theme, which brings its code only because it is signed.
    const installed = await loadPackDir(staged, { dir: join(dir, STAGING), source: 'user' }).catch((e: Error) => {
      throw new Error(`${where} does not load as an installed theme: ${e.message}`);
    });
    if (!installed.pack.signed) throw new Error(`${where} does not load as signed.`);
    // As the app loads it once committed.
    const { pack } = await loadPackDir(staged, { dir: join(dir, STAGING), source: 'bundled' }).catch((e: Error) => {
      throw new Error(`${where} does not load as a committed release: ${e.message}`);
    });
    if (pack.id !== id || pack.version !== record.version || pack.digest !== record.manifestDigest)
      throw new Error(`${where} loads as ${pack.id} ${pack.version}, not the release ${RELEASE_RECORD} records.`);
    // Held to what a release built here is held to before it is written (build-packs.ts stage).
    const unsorted = packKitProblems(pack);
    if (unsorted.length) throw new Error(`${where} has site kits without a site type:\n${unsorted.join('\n')}`);
    const disagree = await packManifestProblems(pack.components);
    if (disagree.length) throw new Error(`${where}'s code does not match its manifest. ${disagree.join(' ')}`);
    const reads = packTokenProblems(pack);
    if (reads.length) throw new Error(`${where}'s code reads CSS variables the theme contract refuses:\n${reads.join('\n')}`);
    const release: PublishedPin = { builderCommit: record.source.builder, keyId: record.keyId, archiveSha256: record.archive.sha256 };
    return {
      pack,
      digest: record.manifestDigest,
      release,
      line: `${id} ${pack.version}: the published release, signed with ${record.keyId}, built against Builder ${record.source.builder.slice(0, 12)}, archive ${record.archive.sha256.slice(0, 12)}, digest ${record.manifestDigest.slice(0, 12)}`
    };
  } catch (e) {
    rmSync(staged, { recursive: true, force: true });
    throw e;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
