/**
 * Check which sections of a built theme release Make it my own can rebuild, and print what to declare for a section
 * someone has read (docs/themes.md, "Make it my own").
 *
 *   npm run check:rebuild -- <release folder> [componentId …]
 *
 * The folder is a release as studio-themes builds one (`dist/packs/<id>/`) or as it is committed here: it is read as
 * the app reads a development theme, so it needs no signature. Named sections are each shown with the declaration for
 * the code they have now; without names, every section is listed. Ends with an error while a declaration no longer
 * holds. It changes no file: the declaration is the reviewer's to paste.
 */
import { dirname, resolve } from 'node:path';
import { loadPackDir } from '../src/main/packs/loader';
import { rebuildReport } from './packs/rebuild-reviews';

const [folder, ...named] = process.argv.slice(2).filter((a) => a !== '--');
if (!folder) {
  console.error('Name a built release folder: npm run check:rebuild -- <release folder> [componentId …]');
  process.exit(1);
}
const dir = resolve(folder);
const { pack } = await loadPackDir(dir, { dir: dirname(dir), source: 'dev' });
const { lines, errors } = rebuildReport(pack, named);
if (lines.length) console.log(lines.join('\n'));
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
