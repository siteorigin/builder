// A WordPress export from a site Polylang translates (#6312): its three primary menus are each put in the header of the
// language their links are in, from the review, as the one import. The exported pages in French and Arabic lead to their
// own language's pages, with the links the old site had there, and one Undo takes each header away again.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { museumExport } from '../unit/fixtures/posts-import/polylang-menus.ts';
import { answerChoosers, createProject, launch, scratch, step, withTimeout } from './harness.mjs';

const { WORK, cleanup } = scratch('posts-import-languages');
const { app, win, errors } = await launch(WORK);
const modal = win.locator('.modal');

step('the review starts each menu at the language its links are in');
const museum = join(WORK, 'museum.xml');
writeFileSync(museum, museumExport());
await createProject(win, { name: 'Museum', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
// A new project opens on Pages, where choosing its rail button again would hide the sidebar.
const pagesTab = win.locator('.rail [aria-label="Pages"]');
if ((await pagesTab.getAttribute('aria-pressed')) !== 'true') await pagesTab.click();
await answerChoosers(app, [{ dialog: 'open', selection: 'file', paths: [museum] }]);
await win.getByRole('button', { name: 'Pages options' }).click();
await win.getByRole('menuitem', { name: /^Import…/ }).click();
await win.getByRole('dialog', { name: 'Import', exact: true }).getByRole('button', { name: 'Choose a file…' }).click();
await modal.getByTestId('post-import-menus').waitFor({ timeout: 30000 });
for (const [name, language] of [
  ['Primary', ''],
  ['Principal', 'fr-FR'],
  ['القائمة', 'ar']
]) {
  const menu = modal.getByTestId('post-import-menu').filter({ hasText: `“${name}”` });
  await menu.getByTestId('post-import-menu-header').check();
  assert.equal(await menu.getByTestId('post-import-menu-language').inputValue(), language, `${name} starts at its links’ language`);
}
await modal.getByTestId('post-import-confirm').click();
await modal.getByTestId('post-import-result-lead').waitFor({ timeout: 60000 });
await modal.getByRole('button', { name: 'Close' }).last().click();
await modal.waitFor({ state: 'detached' });

step('the exported pages of each language show its own menu');
const museumExports = join(WORK, 'museum-exports');
mkdirSync(museumExports);
await answerChoosers(app, [{ dialog: 'open', selection: 'folder', paths: [museumExports] }]);
const exported = await withTimeout(
  win.evaluate(() => window.builder.project.exportStatic()),
  300000,
  'Static export'
);
assert.equal(exported.ok, true, `static export succeeds: ${exported.message}`);
/** Where the header's menu on an exported page goes, from the site's address. */
const menuOn = (path) => {
  const header = /<header[^]*?<\/header>/.exec(readFileSync(join(exported.path, path, 'index.html'), 'utf8'))[0];
  const to = [...header.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => new URL(m[1], `https://museum.example${path}`).pathname);
  return [...new Set(to)].filter((route) => route !== '/' && route !== '/contact/');
};
assert.deepEqual(menuOn('/visit/'), ['/home/', '/visit/', '/collection/', '/tours/', '/museum-shop/']);
assert.deepEqual(menuOn('/fr/'), ['/fr/', '/fr/visiter/', '/fr/collections/', '/fr/visites/', '/fr/boutique/']);
// The old site has no Tours in Arabic, so its header has none.
assert.deepEqual(menuOn('/ar/'), ['/ar/', '/ar/ziyara/', '/ar/majmua/', '/ar/matjar/']);

step('one Undo takes the languages’ headers back with the import');
const headers = () => win.evaluate(async () => (await window.builder.project.snapshot()).state.site.shell.header.rootIds.length);
assert.equal(await headers(), 3);
await win.evaluate(() => window.builder.project.undo());
assert.equal(await headers(), 1);

assert.deepEqual(errors, [], `no errors in the editor: ${errors.join('\n')}`);
await app.close();
cleanup();
console.log('posts-import-languages: ok');
