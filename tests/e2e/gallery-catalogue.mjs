// The large signed theme catalogue the gallery's tests share (#5139, tests/e2e/fixtures/gallery-catalogue.ts) in a real
// launch: named with SITEORIGIN_CATALOGUE_FIXTURE, it is read and verified with the key beside it, the editor is told
// its themes with their discovery details (dates, featured designs and content counts), a theme's other pictures are
// listed only once its previews file is asked for (#5877), and a cover and a render are served from the fixture's folder
// through the editor's own API.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { launch, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('gallery-catalogue');

step('the gallery catalogue, written for this run');
const fixture = join(WORK, 'catalogue');
// tsx's CLI run by this Node with no shell, so a WORK path with spaces reaches it whole on every platform.
const made = spawnSync(
  process.execPath,
  [join('node_modules', 'tsx', 'dist', 'cli.mjs'), '--tsconfig', 'tsconfig.node.json', 'tests/e2e/fixtures/gallery-catalogue.ts', fixture],
  { encoding: 'utf8', timeout: 120000 }
);
assert.equal(made.status, 0, `the catalogue is written: ${made.error?.message ?? made.stderr}`);
const written = JSON.parse(made.stdout.trim().split('\n').pop());
assert.ok(written.kits >= 30, `it lists 30 site kits or more: ${made.stdout}`);

step('a launch that names it offers every theme, with the discovery details the index gives');
const { app, win, errors } = await launch(WORK, { SITEORIGIN_CATALOGUE_FIXTURE: fixture });
const view = await win.evaluate(() => window.builder.app.themeCatalogue());
assert.equal(view.state, 'fresh', `the fixture is read and verified: ${view.reason ?? ''}`);
assert.equal(view.themes.length, written.themes, 'every theme is offered');
const kits = view.themes.flatMap((t) => t.releases[0].offers.siteKits.map((k) => ({ theme: t, release: t.releases[0], kit: k })));
assert.equal(kits.length, written.kits, 'every site kit is offered');
// In the index's order, the designs on offer among them and one no release on offer has, for a picker to pass over.
const onOffer = (f) => kits.some((k) => k.theme.id === f.theme && k.kit.id === f.kit);
assert.ok(view.featured.filter(onOffer).length >= 5, 'the featured designs are told');
assert.deepEqual(
  view.featured.filter((f) => !onOffer(f)),
  [{ theme: 'harbor', kit: 'gallery' }],
  'and the retired one with them'
);
assert.ok(view.themes.some((t) => t.firstPublishedAt) && view.themes.some((t) => !t.firstPublishedAt), 'some themes are dated, some not');
assert.ok(
  view.themes.some((t) => t.kitDebuts?.length),
  'some kits are dated'
);
assert.ok(
  view.themes.some((t) => t.releases[0].offers.counts) && view.themes.some((t) => !t.releases[0].offers.counts),
  'some releases are counted, some not'
);
assert.ok(
  kits.every((k) => !k.release.offers.renders),
  'the index lists no full-length render'
);

step('a theme’s previews file lists its other pictures, which are served only once it has been read');
const detailed = view.themes.find((t) => t.releases[0].offers.previews);
assert.ok(detailed, 'some themes list their pictures in a previews file');
const { covers: opening, previews: file } = detailed.releases[0].offers;
const pictures = await win.evaluate((sha) => window.builder.app.cataloguePreviews(sha), file.sha256);
assert.equal(pictures.state, 'ready', `the previews file is read and verified: ${pictures.reason ?? ''}`);
assert.ok(pictures.covers.length > opening.length, 'it lists more covers than the index opens with');
assert.ok(pictures.renders.length, 'and the full-length renders');
assert.equal((await win.evaluate((sha) => window.builder.app.cataloguePreviews(sha), 'f'.repeat(64))).state, 'failed');

step('a cover and a full-length render are served from the fixture’s folder');
const render = pictures.renders.find((r) => r.viewport === 'desktop');
const cover = pictures.covers.find((c) => c.kit === render.kit && c.page === render.page && c.viewport === 'desktop');
for (const picture of [cover, render]) {
  const got = await win.evaluate(async (sha) => {
    const image = await window.builder.app.catalogueImage(sha);
    if (image.state !== 'ready') return image;
    const view = new DataView(image.bytes.buffer, image.bytes.byteOffset, image.bytes.byteLength);
    return { state: image.state, type: image.type, size: image.bytes.length, width: view.getUint32(16), height: view.getUint32(20) };
  }, picture.sha256);
  assert.deepEqual(
    got,
    { state: 'ready', type: 'image/png', size: picture.size, width: picture.width, height: picture.height },
    `${picture.alt} is served as the index lists it`
  );
}
// Both are drawn at twice the desktop viewport's CSS dimensions (#5210, #5211).
assert.deepEqual([cover.width, cover.height], [2560, 1600]);
assert.equal(render.width, cover.width, 'the render has the same pixel density as the cover');
assert.ok(render.height > cover.height, 'the render shows more of the page than its cover');

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\ngallery-catalogue: passed');
