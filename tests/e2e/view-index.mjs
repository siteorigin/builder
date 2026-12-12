// A collection's index seen in Preview, then Back to editing (#868): View index in Pages opens the blog index, an
// address that is no page of the editor's, and Edit brings the canvas back to the page the editor names. On a blank
// Home, the empty page's card never sits over the blog list, and Preview after it starts on Home again.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('view-index');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Index Studio', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });

const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const apply = (operations, label) =>
  win.evaluate(([o, l]) => window.builder.project.apply({ operations: o }, { label: l }), [operations, label]);
const framePath = () => frame.locator('html').evaluate(() => location.pathname);
const openRail = async (name) => {
  if ((await win.locator(`.rail [aria-label="${name}"]`).getAttribute('aria-pressed')) !== 'true')
    await win.locator(`.rail [aria-label="${name}"]`).click();
};
const pill = win.getByRole('group', { name: 'Preview', exact: true });
const emptyCard = win.locator('#canvas-empty-title');

step('a blog with two published posts');
await openRail('Content');
await win.locator('.post-writer [data-starter="posts"]').click();
await eventually(async () => assert.ok((await snapshot()).state.collections?.posts, 'the blog is in the project'), 20000);
const r = await apply(
  [
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_first01',
      title: 'First light',
      publishedAt: '2026-01-10',
      draft: false,
      excerpt: 'The first post.',
      body: ['One.']
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_second01',
      title: 'Second firing',
      publishedAt: '2026-02-10',
      draft: false,
      excerpt: 'The second post.',
      body: ['Two.']
    }
  ],
  'Publish two posts'
);
assert.equal(r.ok, true, `the posts are published: ${r.error?.message}`);
const s = (await snapshot()).state;
const home = s.pages[s.site.homePageId];
const index = s.collections.posts.settings.route;
assert.ok(index, 'the blog has an index address');
await eventually(async () => assert.equal(await framePath(), home.route, 'the canvas shows Home'), 20000);
await emptyCard.waitFor({ timeout: 20000 });
// A newly created route can be opened before Vite has published its first page. Wait for the page the menu will open.
await eventually(async () => {
  const src = await win.locator('.frame-box iframe').getAttribute('src');
  const response = await win.context().request.get(new URL(index, src).href);
  assert.equal(response.status(), 200, 'the blog index is served');
  assert.match(await response.text(), /Second firing/, 'the served index includes the new posts');
}, 60000);

step('View index opens the blog index in Preview');
await openRail('Pages');
await win
  .locator('.pages-collection')
  .filter({ has: win.getByTestId('edit-layout-posts') })
  .getByRole('button', { name: /Index settings/ })
  .click();
await win.getByTestId('view-index-posts').click();
await pill.waitFor();
await eventually(async () => assert.equal(await framePath(), index, 'the frame is on the blog index'), 30000);
await eventually(
  async () =>
    assert.equal(
      (await frame.getByText('Second firing').count()) > 0,
      true,
      `the index lists the posts: ${(await frame.locator('body').innerText()).slice(0, 300)}`
    ),
  20000
);
await win.screenshot({ path: join(SHOTS, 'view-index-preview.png') });

step('Back to editing shows Home again, not the index under its name');
await pill.getByRole('button', { name: 'Back to editing' }).click();
await eventually(async () => assert.equal(await framePath(), home.route, 'the canvas is back on Home'), 30000);
await eventually(
  async () => assert.equal(await frame.getByText('Second firing').count(), 0, 'the blog list is gone from the canvas'),
  20000
);
assert.match(await win.locator('.toolbar-page .page').innerText(), new RegExp(home.title), 'the toolbar names Home');
await emptyCard.waitFor({ timeout: 20000 });
await win.screenshot({ path: join(SHOTS, 'view-index-edit.png') });

step('Preview after it starts on Home');
await win.locator('button[role="radio"][aria-label="Preview"]').click();
await pill.waitFor();
await eventually(async () => assert.equal(await pill.locator('output').innerText(), home.route, "the pill shows Home's address"), 15000);
assert.equal(await framePath(), home.route, 'the frame stays on Home');
await pill.getByRole('button', { name: 'Back to editing' }).click();
await eventually(async () => assert.equal(await framePath(), home.route, 'the canvas stays on Home'), 15000);

step('a document the page opens on its own after Edit began goes back to Home');
// As a visitor's link that loads in full just as the author goes back to editing.
await eventually(
  async () =>
    assert.equal(await frame.locator('html').evaluate((html) => html.hasAttribute('data-so-editing')), true, 'the page is in Edit'),
  15000
);
await frame.locator('html').evaluate((html, to) => {
  window.soLeftHome = true;
  location.assign(to);
}, index);
// A document other than the one that left: the index loaded, and the canvas went back from it.
await eventually(
  async () =>
    assert.deepEqual(
      await frame.locator('html').evaluate((html) => [location.pathname, !!window.soLeftHome, html.hasAttribute('data-so-editing')]),
      [home.route, false, true],
      'the canvas is back on Home, after the index loaded'
    ),
  30000
);
await eventually(
  async () => assert.equal(await frame.getByText('Second firing').count(), 0, 'the blog list is gone from the canvas'),
  20000
);
await emptyCard.waitFor({ timeout: 20000 });

step('the index is a page even on a one-page site, with Collections folded');
await openRail('Pages');
const collections = win.locator('#pages-collections-head');
await collections.click();
assert.equal(await collections.getAttribute('aria-expanded'), 'false');
const find = win.locator('.pages-find input');
const listing = win.locator('.pages-list [data-collection-page="posts"]');
assert.equal(await find.getAttribute('placeholder'), 'Find among 2 pages');
const revision = (await snapshot()).revision;
await find.fill(index);
assert.equal(await listing.isVisible(), true);
assert.equal(await listing.getAttribute('draggable'), 'false');
await find.press('Enter');
await eventually(async () => assert.equal(await framePath(), index), 30000);
await eventually(async () => assert.equal(await listing.getAttribute('aria-selected'), 'true'));
assert.equal(await find.inputValue(), '');
assert.equal(await win.locator('.pages-list [data-page][aria-selected="true"]').count(), 0);
assert.equal(await listing.isVisible(), true, 'Pages stays beside the preview');
await listing.press('Shift+F10');
const menu = win.getByRole('menu');
assert.equal(await menu.getByText(/Rename|Duplicate|Delete/).count(), 0, 'the listing is not a page document');
await menu.getByRole('menuitem', { name: /Index settings/ }).click();
const toggle = win.getByRole('button', { name: 'Index settings of Posts' });
await eventually(async () => assert.equal(await toggle.evaluate((el) => el === document.activeElement), true));
assert.equal(await collections.getAttribute('aria-expanded'), 'true');
assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
await win.locator(`.pages-list [data-page="${home.id}"]`).click();
await eventually(async () => assert.equal(await framePath(), home.route), 30000);
assert.equal((await snapshot()).revision, revision, 'viewing a ready-made listing never creates a design');

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\nview-index: passed');
