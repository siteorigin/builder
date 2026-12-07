// Checks the apps electron-builder left in dist/ (its unpacked mac*, win*-unpacked and linux*-unpacked folders) carry
// the Electron fuses build/fuses.cjs sets and, on macOS and Windows, an app.asar hash that matches the archive (#3871).
// The release workflows run it after packaging; it fails when it finds no app at all.
//
//   node scripts/release/verify-fuses.mjs [dist]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { packagedProblems } = require('../../build/fuses.cjs');
const { load } = require('js-yaml');

const dist = process.argv[2] ?? 'dist';
const { productName } = load(readFileSync('electron-builder.yml', 'utf8'));
const { name } = JSON.parse(readFileSync('package.json', 'utf8'));
const isDir = (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** Each packaged app in `dist`, with the platform it was built for. */
const apps = [];
for (const folder of readdirSync(dist).sort()) {
  const dir = join(dist, folder);
  if (!isDir(dir)) continue;
  if (/^mac(-|$)/.test(folder)) {
    const found = readdirSync(dir).filter((entry) => entry.endsWith('.app'));
    // An app folder with no app in it fails, rather than the check passing on whatever else dist holds.
    apps.push(
      ...(found.length
        ? found.map((entry) => ({ binary: join(dir, entry), platform: 'darwin' }))
        : [{ binary: join(dir, `${productName}.app`), platform: 'darwin' }])
    );
  }
  if (/^win(-.+)?-unpacked$/.test(folder)) apps.push({ binary: join(dir, `${productName}.exe`), platform: 'win32' });
  if (/^linux(-.+)?-unpacked$/.test(folder)) apps.push({ binary: join(dir, name), platform: 'linux' });
}
if (!apps.length) {
  console.error(`::error::No packaged app in ${dist}`);
  process.exit(1);
}
let failed = false;
for (const { binary, platform } of apps) {
  const problems = await packagedProblems(binary, platform, { integrity: platform !== 'darwin' || process.platform === 'darwin' });
  for (const problem of problems) console.error(`::error::${problem}`);
  if (problems.length) failed = true;
  else console.log(`${binary}: fuses and app.asar integrity as build/fuses.cjs sets`);
}
process.exit(failed ? 1 : 0);
