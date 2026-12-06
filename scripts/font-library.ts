/**
 * Fetch the font library's families (src/catalogue/font-library.ts) from their pinned Fontsource packages on jsDelivr
 * into `resources/font-library/<id>/`, with each package's licence, and write `resources/font-library/library.json`,
 * which the app checks every file against. Run it after changing the library, and commit what it writes.
 *
 *   npm run fonts:library
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FONT_LIBRARY } from '@catalogue/font-library';
import { downloadFamily, planFamily, subsetOf, type BundledLibrary } from '../src/main/font-library';
import { sha } from '../src/main/project/fsutil';

const dir = join(process.cwd(), 'resources', 'font-library');
mkdirSync(dir, { recursive: true });
const library: BundledLibrary = {};
let total = 0;
for (const f of FONT_LIBRARY) {
  const plan = await planFamily({ id: f.id, package: f.package, css: f.css, subsets: f.subsets });
  if (plan.family !== f.name) throw new Error(`${f.id}: the package names its family ${plan.family}, not ${f.name}.`);
  for (const s of f.subsets) if (!plan.faces.some((x) => subsetOf(f.id, x.file) === s)) throw new Error(`${f.id} has no ${s} files.`);
  const files = await downloadFamily(plan);
  const own = join(dir, f.id);
  rmSync(own, { recursive: true, force: true });
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, 'LICENSE'), files[0].fontSource.notice);
  for (const file of files) writeFileSync(join(own, file.name), file.bytes);
  library[f.id] = {
    family: plan.family,
    package: plan.package,
    license: plan.license,
    faces: plan.faces.map((face, i) => ({ ...face, bytes: files[i].bytes.length, sha256: sha(files[i].bytes) }))
  };
  const bytes = files.reduce((n, x) => n + x.bytes.length, 0);
  total += bytes;
  console.log(`${f.name}: ${files.length} files, ${(bytes / 1024).toFixed(0)} KB (${plan.package})`);
}
// A family taken out of the library leaves nothing behind to ship.
for (const name of readdirSync(dir))
  if (name !== 'library.json' && !library[name]) rmSync(join(dir, name), { recursive: true, force: true });
writeFileSync(join(dir, 'library.json'), JSON.stringify(library, null, '\t') + '\n');
console.log(`Font library: ${FONT_LIBRARY.length} families, ${(total / 1024 / 1024).toFixed(1)} MB.`);
