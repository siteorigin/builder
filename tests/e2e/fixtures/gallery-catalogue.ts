/**
 * The large signed theme catalogue (#5139, tests/unit/fixtures/gallery-catalogue.ts) written into a folder, for an
 * end-to-end script's fixture launch: eight themes and 37 site kits, some with the index's discovery details and some
 * without, dated from now. Launch with SITEORIGIN_CATALOGUE_FIXTURE naming the folder.
 *
 *   tsx --tsconfig tsconfig.node.json tests/e2e/fixtures/gallery-catalogue.ts <dir>
 *
 * Prints the folder and what it holds as JSON: its themes, site kits and pictures, counted.
 */
import { resolve } from 'node:path';
import { writeGalleryCatalogue } from '../../unit/fixtures/gallery-catalogue';

const [out] = process.argv.slice(2);
if (!out) throw new Error('Name the folder to write the catalogue into.');
const written = writeGalleryCatalogue(resolve(out));
const newest = written.index.themes.map((t) => t.releases[0]);
console.log(
  JSON.stringify({
    dir: written.dir,
    themes: written.index.themes.length,
    kits: newest.reduce((sum, r) => sum + r.offers.siteKits.length, 0),
    pictures: written.pictures.size
  })
);
