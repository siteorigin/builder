/**
 * Sign a built theme release and package it as a `.sopack` file, the file people install a theme from (Settings →
 * Themes). The private key is read from a file outside every repository; this app trusts its public key
 * (src/main/packs/signing.ts TRUSTED_PACK_KEYS).
 *
 *   npm run pack:sopack -- <release folder> --key ~/.siteorigin/keys/theme-signing-2026.pem \
 *     [--key-id siteorigin-release-2026] [--out <file.sopack>]
 *   npm run pack:sopack -- --keygen <private key file>   (a new key pair; prints the public key)
 *
 * The release folder is one `npm run build` in studio-themes made (`dist/packs/<id>/`): it is loaded exactly as the
 * app loads an installed theme before it is signed, so a release that would be refused is never published.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { PACK_MANIFEST } from '@catalogue/pack';
import { PACK_SIGNATURE, newPackKeyPair, signPackManifest, checkPackSignature, trustPackKeyForTests } from '../../src/main/packs/signing';
import { loadPackDir } from '../../src/main/packs/loader';
import { zipEntries } from '../../src/main/zip';
import { rebuildReviewStops } from './rebuild-reviews';
import { createPublicKey } from 'node:crypto';
import { lstatSync } from 'node:fs';

const args = process.argv.slice(2).filter((a) => a !== '--');
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

if (args[0] === '--keygen') {
  const file = args[1];
  if (!file || existsSync(file)) throw new Error('Name a new file for the private key (it is never overwritten).');
  const { publicKey, privateKey } = newPackKeyPair();
  writeFileSync(file, privateKey, { mode: 0o600, flag: 'wx' });
  console.log(`Private key written to ${file} (keep it out of every repository). Public key, for TRUSTED_PACK_KEYS:\n${publicKey}`);
  process.exit(0);
}

const dir = resolve(args[0] ?? '');
const keyFile = flag('--key');
const keyId = flag('--key-id') ?? 'siteorigin-release-2026';
if (!args[0] || !existsSync(join(dir, PACK_MANIFEST))) throw new Error(`Name a built release folder (one holding ${PACK_MANIFEST}).`);
if (!keyFile) throw new Error('Name the private key file with --key.');
const privateKey = readFileSync(keyFile, 'utf8');
const manifest = readFileSync(join(dir, PACK_MANIFEST));
const sig = signPackManifest(manifest, privateKey, keyId);
// Checked with the key it was made with, whether or not this build trusts it yet.
const pub = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
const untrust = trustPackKeyForTests(keyId, pub);
try {
  const checked = checkPackSignature(manifest, sig);
  if (!checked.ok) throw new Error(checked.reason);
  writeFileSync(join(dir, PACK_SIGNATURE), sig);
  // Loaded as an installed theme is: a release the app would refuse is not packaged.
  const { pack } = await loadPackDir(dir, { dir: dirname(dir), source: 'user' });
  if (!pack.signed) throw new Error('The release did not load as signed.');
  // Nor one that says a section was reviewed for Make it my own when its code is not the code someone read.
  const stops = rebuildReviewStops(pack);
  if (stops.length) throw new Error(stops.join('\n'));
  const id = basename(dir);
  // Exactly the files the signed manifest lists, each a plain file: nothing else in the folder goes out.
  const listed = [
    PACK_MANIFEST,
    PACK_SIGNATURE,
    ...Object.keys((JSON.parse(manifest.toString('utf8')) as { files: Record<string, unknown> }).files).sort()
  ];
  const entries = listed.map((r) => {
    if (!lstatSync(join(dir, r)).isFile()) throw new Error(`${r} is not a plain file.`);
    return { name: `${id}/${r}`, data: readFileSync(join(dir, r)) };
  });
  const out = resolve(flag('--out') ?? `${id}-${pack.version}.sopack`);
  writeFileSync(out, await zipEntries(entries));
  console.log(`${pack.name} ${pack.version}, signed with ${keyId}: ${out}`);
} finally {
  untrust();
}
