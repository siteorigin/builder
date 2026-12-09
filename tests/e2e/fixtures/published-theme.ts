/**
 * A shipped theme's published release as a theme file (.sopack), for the packaged smoke (tests/e2e/packaged.mjs, #5017):
 * no theme comes with the app, so the smoke installs Foundation from a file the way a person would. The committed
 * release (`resources/packs/<id>/`) is builder-themes' published one, `pack.sig` included, byte for byte (#5064), so
 * its signed manifest and the files that manifest lists make the archive: signed with the production release key, which
 * is the only key the packaged app trusts. The ZIP itself is written here, so its bytes (and SHA-256) are not the
 * published archive's; what the app checks, the signature over the manifest and every file against it, is the same.
 *
 *   tsx --tsconfig tsconfig.node.json tests/e2e/fixtures/published-theme.ts <out.sopack> [id]
 *
 * Prints the release's version, manifest digest and key ID as JSON, from the lock, for the smoke to check it against.
 */
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { PACK_MANIFEST } from '@catalogue/pack';
import { PACK_SIGNATURE } from '../../../src/main/packs/signing';
import { zipEntries } from '../../../src/main/zip';

const [out, id = 'foundation'] = process.argv.slice(2);
if (!out) throw new Error('Name the .sopack file to write.');
const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const lock = JSON.parse(readFileSync(join(ROOT, 'resources', 'packs.lock.json'), 'utf8')) as {
  packs: Record<string, { version: string; digest: string; release?: { keyId: string } }>;
};
const pin = lock.packs[id];
if (!pin?.release) throw new Error(`${id} has no published release committed under resources/packs.`);
const dir = join(ROOT, 'resources', 'packs', id);
const manifest = readFileSync(join(dir, PACK_MANIFEST));
if (createHash('sha256').update(manifest).digest('hex') !== pin.digest)
  throw new Error(`The committed ${id} is not the release resources/packs.lock.json pins.`);
const listed = [
  PACK_MANIFEST,
  PACK_SIGNATURE,
  ...Object.keys((JSON.parse(manifest.toString('utf8')) as { files: Record<string, unknown> }).files)
];
const entries = listed.map((r) => {
  if (!lstatSync(join(dir, r)).isFile()) throw new Error(`${id}/${r} is not a plain file.`);
  return { name: `${id}/${r}`, data: readFileSync(join(dir, r)) };
});
writeFileSync(resolve(out), await zipEntries(entries));
console.log(JSON.stringify({ id, version: pin.version, digest: pin.digest, keyId: pin.release.keyId }));
