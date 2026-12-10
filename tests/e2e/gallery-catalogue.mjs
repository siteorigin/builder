// The large signed theme catalogue the gallery's tests share (#5139, tests/e2e/fixtures/gallery-catalogue.ts) in a real
// launch: named with SITEORIGIN_CATALOGUE_FIXTURE, it is read and verified with the key beside it, the editor is told
// its themes with their discovery details (dates, featured designs, content counts and full-length renders), and a
// cover and a render are served from the fixture's folder through the editor's own API.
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
const rendered = kits.find((k) => k.release.offers.renders?.some((r) => r.kit === k.kit.id));
assert.ok(rendered, 'some kits have full-length renders');

step('a cover and a full-length render are served from the fixture’s folder');
const render = rendered.release.offers.renders.find((r) => r.kit === rendered.kit.id && r.viewport === 'desktop');
const cover = rendered.release.offers.covers.find((c) => c.kit === rendered.kit.id && c.page === render.page && c.viewport === 'desktop');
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
// A render holds twice its page's CSS pixels each way (#5211): taller than its cover's first screen at that density.
assert.equal(render.width, cover.width * 2, 'the render is drawn at twice the CSS width its cover is');
assert.ok(render.height > cover.height * 2, 'the render shows more of the page than its cover');

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\ngallery-catalogue: passed');
