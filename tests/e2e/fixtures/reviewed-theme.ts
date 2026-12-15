/**
 * An app root for `make-it-my-own.mjs` (#6330): this checkout as the built app sees it, with one more theme among its
 * committed releases, Broadsheet, whose split hero is the real one with its review declared
 * (tests/unit/fixtures/reviewed-release.ts). An automated launch reads the committed releases as first-party, so the
 * app meets a reviewed section of another first-party theme without trusting any key but SiteOrigin's own.
 *
 *   tsx --tsconfig tsconfig.node.json tests/e2e/fixtures/reviewed-theme.ts <folder>
 *
 * Link the folders except `resources/packs-dev` to this checkout, so the app run is the one built here.
 * Copy individual files so Windows needs no symbolic link privilege.
 */
import { copyFileSync, cpSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PACK_SIGNATURE } from '../../../src/main/packs/signing';
import { loadBundledPacks } from '../../../src/main/packs/installed';

const out = process.argv[2];
if (!out) throw new Error('Name the folder to make the app root in.');
const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const root = resolve(out);

const link = (from: string, to: string) => (lstatSync(from).isDirectory() ? symlinkSync(from, to, 'junction') : copyFileSync(from, to));
mkdirSync(join(root, 'resources'), { recursive: true });
for (const name of ['out', 'node_modules', 'templates', 'tests', 'build', 'docs', 'documentation'])
  link(join(ROOT, name), join(root, name));
copyFileSync(join(ROOT, 'package.json'), join(root, 'package.json'));
for (const name of readdirSync(join(ROOT, 'resources')))
  if (name !== 'packs-dev') link(join(ROOT, 'resources', name), join(root, 'resources', name));
const themes = join(root, 'resources', 'packs-dev');
cpSync(join(ROOT, 'resources', 'packs-dev'), themes, { recursive: true });

await loadBundledPacks(ROOT);
// The fixture builds on Foundation as it loads, so only once that is registered.
const { writeReviewedRelease } = await import('../../unit/fixtures/reviewed-release');
const { dir } = writeReviewedRelease(themes, { declared: 'reviewed' });
// A committed release is trusted for where it is; the tests' key would mean nothing to the app.
rmSync(join(dir, PACK_SIGNATURE));
console.log(dir);
