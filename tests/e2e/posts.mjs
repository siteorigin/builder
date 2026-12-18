// The Posts workspace (#395): a post written in the centred writer with a section heading, a list, a link to a page
// and a library picture with its description and caption; nothing typed is lost when the author switches panels
// straight away; the picture is a use Assets lists and opens; Undo and Redo are the project's; the post is saved as a
// draft, previewed on the canvas in the site's own header and footer, backdated, published and previewed again.
// Its Search & sharing settings keep their fields and length meters, and open the post in the SEO view (#708), where
// its previews follow what is typed (seo-view.mjs).
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MOD, answerChoosers, createProject, eventually, launch, openInspector, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('posts');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business' });
const dir = join(WORK, 'sites', 'harbour-lane-studio');

const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const entryFile = (id) => JSON.parse(readFileSync(join(dir, 'siteorigin/collections/posts/entries', `${id}.json`), 'utf8'));
const words = (body) => JSON.stringify(body);
/** A dialog's choice lands once it has closed and the writer has the caret back: typing waits for that. */
const writerFocused = () =>
  eventually(async () =>
    assert.ok(await win.evaluate(() => !!document.activeElement?.classList.contains('post-body')), 'the writer has the caret')
  );

step('a photo in the library');
const png = await win.evaluate(() => {
  const c = document.createElement('canvas');
  c.width = 900;
  c.height = 600;
  const g = c.getContext('2d');
  g.fillStyle = '#c25b16';
  g.fillRect(0, 0, 900, 600);
  return c.toDataURL('image/png').split(',')[1];
});
const photoPath = join(WORK, 'kiln.png');
writeFileSync(photoPath, Buffer.from(png, 'base64'));
const imported = await win.evaluate((p) => window.builder.project.importAssets([p]), photoPath);
assert.equal(imported.ok, true, `the photo imports: ${imported.message}`);
const photoId = imported.assetIds[0];

step('a section of Home selected in Layers, as the Inspector shows');
const s0 = await snapshot();
const home = s0.state.pages[s0.state.site.homePageId];
const inspector = win.locator('#dock-panel-inspect');
// The name the Inspector shows: an entry's details kept beside the writer (#5309) are hidden while it is away.
const inspected = inspector.locator('.insp-name h3:visible');
/** Whether the right panel shows: it stays beside the writer, which edits an entry's details in it (#5309). */
const dockShown = () => win.locator('#editor-dock').isVisible();
/** The Inspector's one line beside the writer while no entry is open (#5309). */
const writerLine = () => inspector.locator('.post-inspector .insp-workspace-note').textContent();
/** The open entry's details, in the Inspector beside the writer (#5309). */
const entryDetails = inspector.locator('.post-entry-details');
const placeShown = win.locator('.toolbar .toolbar-page .page');
await win.locator('.rail [aria-label="Layers"]').click();
await win.locator(`[role="tree"][aria-label="Layers"] [role="treeitem"][data-owner="page:${home.id}"]`).first().click();
await openInspector(win);
const sectionName = await eventually(async () => {
  const t = await inspected.innerText();
  assert.ok(t && t !== home.title, `the Inspector shows the section: ${t}`);
  return t;
});
assert.equal(await placeShown.innerText(), home.title, 'the toolbar names Home');

step('Close on the Content workspace gives the page back (#4932)');
await win.locator('.rail [aria-label="Content"]').click();
const closeContent = win.locator('.post-writer').getByRole('button', { name: 'Close Content', exact: true });
await closeContent.waitFor();
assert.notEqual(await win.locator('.canvas-holder').getAttribute('inert'), null, 'the canvas is inert under Content');
await closeContent.click();
await eventually(async () => {
  assert.equal(await win.locator('.post-writer-holder').isVisible(), false, 'the writer is gone');
  assert.equal(await win.locator('.canvas-holder').getAttribute('inert'), null, 'the page takes input again');
  assert.equal(await win.evaluate(() => document.activeElement?.getAttribute('data-rail')), 'posts', 'focus is on Content’s rail button');
  assert.equal(await inspected.innerText(), sectionName, 'the page’s selection is as it was');
});

step('the Content tab starts the blog in one click, and a new post opens the writer');
await win.locator('.rail [aria-label="Content"]').click();
await eventually(async () =>
  assert.equal(await win.locator('.post-writer [data-starter="posts"]').isVisible(), true, 'the centre offers the starters')
);
for (const id of ['posts', 'team', 'projects', 'testimonials'])
  assert.equal(await win.locator(`.post-writer [data-starter="${id}"]`).isVisible(), true, `centre offers starter ${id}`);
assert.equal(
  await win
    .locator('.post-writer')
    .getByRole('button', { name: /Custom collection/ })
    .isVisible(),
  true,
  'centre offers Custom collection'
);
assert.equal(await win.locator('.posts-panel [data-starter]').count(), 0, 'the sidebar does not repeat the starters');
assert.equal(await win.locator('[role="group"][aria-label="Add a collection"]').count(), 1, 'one starter chooser across the workspace');
const blogStarter = win.locator('.post-writer [data-starter="posts"]');
const describedBy = await blogStarter.getAttribute('aria-describedby');
const description = await win.evaluate(
  (ids) =>
    ids
      ?.split(' ')
      .map((id) => document.getElementById(id)?.textContent)
      .join(' '),
  describedBy
);
assert.match(description, /blog|post/i, 'the Blog starter explains what it makes');
assert.match(await win.locator('.posts-panel').innerText(), /No collections yet\./, 'the sidebar shows a neutral empty status');
assert.equal(await win.locator('.posts-panel [data-testid="posts-import"]').count(), 1, 'Import remains available in the sidebar');
await eventually(async () => assert.equal(await dockShown(), true, 'the right panel stays beside the writer (#5309)'));
assert.equal(await writerLine(), 'Open an entry to see its details here.', 'the Inspector says in a line what shows there');
assert.doesNotMatch(
  await inspector.textContent(),
  /Add a collection|Keep collections of things/,
  'the Inspector does not repeat the collection setup instruction'
);
await win.locator('.post-writer [data-starter="posts"]').click();
await win.locator('.post-writer').getByRole('button', { name: 'Write the first post', exact: true }).click();
await win.getByLabel('New post title').fill('Opening the kiln');
await win.getByRole('button', { name: 'Create draft' }).click();
const body = win.locator('.post-body');
await body.waitFor();
const s1 = await snapshot();
const entryId = Object.keys(s1.state.collections.posts.entries)[0];
assert.ok(entryId, 'the post is in the project');
assert.equal(s1.state.collections.posts.entries[entryId].draft, true, 'a new post is a draft');
assert.equal(await win.locator('.post-row .post-status').innerText(), 'Draft', 'the list says it is a draft');
// The writer has the canvas's place, and the canvas under it takes no input meanwhile.
assert.equal(await win.locator('.post-writer-holder').isVisible(), true);
assert.notEqual(await win.locator('.canvas-holder').getAttribute('inert'), null, 'the canvas is inert while writing');

step('the toolbar and the Inspector speak of the post, never of Home under the writer (#578)');
/** Nothing of a page's in the Inspector: not Home's section, not page settings, no field to change. */
const noPageSettings = async (where) => {
  const text = await inspector.innerText();
  assert.ok(!text.includes(sectionName), `${where}: Home's section is out of the Inspector`);
  assert.ok(!/Home page at \//.test(text), `${where}: Home's page settings are out of the Inspector`);
  // The open entry's own details, kept beside the writer (#5309), are the entry's, not the page's.
  assert.equal(
    await inspector.locator(':is(input, textarea, select, [contenteditable="true"]):not(.post-inspector *)').count(),
    0,
    `${where}: nothing of the page's in the Inspector to change`
  );
};
/** The toolbar Page menu's checked pages, by their text; null while Content's writer or a post is in front, where the
 *  toolbar names it and has no page list (#2888). */
const checkedPages = async () => {
  if ((await win.locator('.toolbar button.toolbar-page').count()) === 0) return null;
  await win.locator('.toolbar .toolbar-page').click();
  const menu = win.getByRole('menu');
  await menu.waitFor();
  const checked = await menu.getByRole('menuitemradio', { checked: true }).locator('.grow').allInnerTexts();
  await win.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  return checked;
};
await eventually(async () => assert.equal(await placeShown.innerText(), 'Opening the kiln', 'the toolbar names the post'));
assert.equal(await dockShown(), true, 'the right panel stays beside the post as it is written');
await eventually(async () =>
  assert.equal(await entryDetails.locator('.insp-name h3').innerText(), 'Opening the kiln', 'the Inspector holds the post’s details')
);
await noPageSettings('writing');
// The canvas is under the writer: its widths, zoom and Mode switch leave the toolbar until the preview (#2887).
assert.equal(await win.getByRole('radiogroup', { name: 'Preview width', exact: true }).count(), 0, 'no widths while writing');
assert.equal(await win.getByLabel('Preview width in pixels').count(), 0, 'nor the width field');
assert.equal(await win.locator('.toolbar .zoom-btn').count(), 0, 'nor the zoom');
assert.equal(await win.getByRole('radiogroup', { name: 'Mode', exact: true }).count(), 0, 'nor the Mode switch');
assert.equal(await win.getByRole('button', { name: 'Preview in site' }).isVisible(), true, 'the writer has its own way to the preview');
assert.equal(await checkedPages(), null, 'the toolbar names the post, with no page list, while it is written');
// No key acts on the section selected out of sight: Delete, Duplicate and Escape from the window leave it as it was.
const homeNodes = async () => {
  const pg = (await snapshot()).state.pages[home.id];
  return JSON.stringify({ rootIds: pg.rootIds, nodes: pg.nodes });
};
const homeBefore = await homeNodes();
assert.ok(JSON.parse(homeBefore).rootIds.length > 0, 'Home has sections to lose');
await win.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
await win.keyboard.press('Backspace');
await win.keyboard.press(`${MOD}+d`);
await win.waitForTimeout(800);
assert.equal(await homeNodes(), homeBefore, 'Home keeps its sections');
// Escape steps out of Content (#5233): the entry closes to its collection's list, and Home under it stays as it was.
await win.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
await win.keyboard.press('Escape');
await eventually(async () => assert.equal(await body.count(), 0, 'Escape closes the entry to its list'));
// The collection's list is the main list now; the sidebar beside it narrows the posts rather than repeating them (#5910).
const listedRow = win.locator(`.entry-list [data-entry="${entryId}"]`);
await eventually(async () => assert.equal(await listedRow.count(), 1, 'its list shows'));
assert.equal(await win.locator('.posts-panel [data-post]').count(), 0, 'the sidebar does not repeat its posts');
assert.equal(await homeNodes(), homeBefore, 'Home still keeps its sections');
await listedRow.locator('.entry-list-title').click();
await body.waitFor();
// Home chosen in the command menu puts the writer away and opens Home where the author left it: the section, still selected.
// By keyboard alone, the pointer still over Close Content: its tooltip goes as the menu opens, and stays gone (#6037).
const contentTip = win.locator('.tip', { hasText: 'Close Content' });
await win.locator('.post-writer-holder').getByRole('button', { name: 'Close Content' }).hover();
await contentTip.waitFor();
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor();
await contentTip.waitFor({ state: 'detached' });
await win.keyboard.type(home.title);
await win
  .locator('.cmdk [role="option"][aria-selected="true"]', { hasText: `Go to ${home.title}` })
  .first()
  .waitFor();
await win.keyboard.press('Enter');
await eventually(async () => assert.equal(await win.locator('.post-writer-holder').isVisible(), false, 'the writer goes away'));
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor();
assert.equal(await contentTip.count(), 0, 'no tooltip is left of the writer');
await win.keyboard.press('Escape');
await win.locator('.cmdk').waitFor({ state: 'detached' });
await eventually(async () => assert.equal(await inspected.innerText(), sectionName, 'Home opens at the section still selected'));
assert.equal(await dockShown(), true, 'the right panel steps back in with Home (#2899)');
assert.equal(await placeShown.innerText(), home.title, 'and the toolbar names Home');
await win.locator('.rail [aria-label="Content"]').click();
await eventually(async () => assert.equal(await win.locator('.post-writer-holder').isVisible(), true, 'the writer is back'));
await eventually(async () => assert.equal(await dockShown(), true, 'with the right panel beside it again'));

step('writing: paragraphs, a section heading, a list and a link to a page');
/** A text style from the formatting bar's Text style menu: the text keeps the caret once one is chosen. */
const textStyle = async (name) => {
  await win.locator('.post-tools [data-tool="style"]').click();
  await win.getByRole('menuitemradio', { name, exact: true }).click();
  await writerFocused();
};
/** One of the post bar's less frequent actions, behind its More button. */
const barAction = async (name) => {
  await win.locator('.post-bar').getByRole('button', { name: 'More post actions' }).click();
  await win.getByRole('menuitem', { name }).click();
};
// A rule first, then everything replaced: the browser leaves the new words directly under the writer (#6519).
await body.click();
await win.keyboard.type('---');
await win.keyboard.press('Enter');
await win.keyboard.type('Below the rule.');
await body.locator('hr').waitFor({ state: 'attached' });
await win.keyboard.press(`${MOD}+a`);
await win.keyboard.type('On the mudflats');
await textStyle('Heading 2');
await body.getByRole('heading', { level: 2, name: 'On the mudflats' }).waitFor();
assert.equal(await body.locator('hr').count(), 0, 'the words replaced the rule');
// Everything deleted, a heading first, leaves an empty paragraph and the writer's blank prompt (#6921).
await win.keyboard.press(`${MOD}+a`);
await win.keyboard.press('Backspace');
await eventually(async () => assert.equal(await body.evaluate((el) => el.innerHTML), '<p><br></p>', 'an empty paragraph is left'));
assert.equal(await body.getAttribute('data-empty'), '', 'the blank prompt shows');
await body.click();
await win.keyboard.type('The first firing of the year.');
await win.keyboard.press('Enter');
await win.keyboard.type('What we fired');
await textStyle('Heading 2');
await body.getByRole('heading', { level: 2, name: 'What we fired' }).waitFor();
await win.keyboard.press('End');
await win.keyboard.press('Enter');
await textStyle('Paragraph');
await win.keyboard.type('Bowls');
await body.locator('p', { hasText: /^Bowls$/ }).waitFor();
// Where focus goes is decided by how a style is chosen, not by how the menu was opened: Escape and a key return to the
// button, a click gives the text back its caret, whichever way the menu came up.
const styleButton = win.locator('.post-tools [data-tool="style"]');
const styleButtonFocused = () =>
  eventually(async () =>
    assert.equal(await win.evaluate(() => document.activeElement?.getAttribute('data-tool')), 'style', 'the Text style button has focus')
  );
const paragraphItem = win.getByRole('menuitemradio', { name: 'Paragraph', exact: true });
await styleButton.click();
await paragraphItem.waitFor();
await win.keyboard.press('Escape');
await styleButtonFocused();
await styleButton.click();
await paragraphItem.waitFor();
await win.keyboard.press('ArrowDown');
await win.keyboard.press('Enter');
await styleButtonFocused();
await win.keyboard.press('Enter');
await paragraphItem.click();
await writerFocused();
await win.locator('.post-tools [aria-label="Bulleted list"]').click();
await win.keyboard.press('Enter');
await win.keyboard.type('Mugs');
await win.keyboard.press('Enter');
await win.keyboard.press('Enter');
await win.keyboard.type('Come by during our ');
await win.locator('.post-tools [aria-label="Link"]').click();
const linkDialog = win.getByRole('dialog', { name: 'Add link' });
await linkDialog.getByLabel('Link text').fill('studio hours');
const about =
  Object.values(s1.state.pages).find((p) => p.route === '/about/') ??
  Object.values(s1.state.pages).find((p) => p.id !== s1.state.site.homePageId);
await linkDialog.getByLabel('Page', { exact: true }).selectOption(about.id);
await linkDialog.getByRole('button', { name: 'Add link' }).click();
await writerFocused();
await eventually(async () => assert.equal(await body.locator('a', { hasText: 'studio hours' }).count(), 1, 'the link is in the text'));
await win.keyboard.type('.');

step('a library picture with its description and caption');
await win.locator('.post-tools [aria-label="Picture"]').click();
const picture = win.getByRole('dialog', { name: 'Add picture' });
await picture.getByRole('listbox', { name: 'Library pictures' }).getByRole('option', { name: /kiln/i }).click();
await picture.getByLabel('Alt text').fill('The kiln, glowing orange');
await picture.getByLabel('Caption').fill('First firing of the year.');
await picture.getByRole('button', { name: 'Add picture' }).click();
await eventually(async () => assert.equal(await body.locator('figure.post-figure img').count(), 1, 'the picture shows in the text'), 20000);
assert.equal(
  await body.locator('figure.post-figure img').getAttribute('alt'),
  'The kiln, glowing orange',
  'the writer shows the picture with its description'
);
assert.equal(await body.locator('figure.post-figure figcaption').innerText(), 'First firing of the year.', 'and its caption');
await writerFocused();

step('the last words, then straight to Assets: nothing typed is lost');
await win.keyboard.type('Thanks for coming.');
// Well inside the pause before a save.
await win.locator('.rail [aria-label="Assets"]').click();
await eventually(
  () => assert.match(words(entryFile(entryId).body), /Thanks for coming\./, 'the last words reach the post file'),
  20000
).catch(async (e) => {
  await win.locator('.rail [aria-label="Content"]').click();
  console.log(
    'writer:',
    await win
      .locator('.post-save-state')
      .innerText()
      .catch(() => '?'),
    '|',
    await win
      .locator('.post-problem')
      .innerText()
      .catch(() => 'no problem')
  );
  console.log('dom:', await body.innerHTML());
  console.log(
    'toasts:',
    await win
      .locator('.toast')
      .allInnerTexts()
      .catch(() => [])
  );
  await win.screenshot({ path: join(SHOTS, 'posts-fail.png') });
  throw e;
});
const saved = entryFile(entryId).body;
assert.deepEqual(
  saved.map((b) => b.type),
  ['p', 'h2', 'ul', 'p', 'image', 'p'],
  `the post keeps its blocks: ${words(saved)}`
);
assert.deepEqual(saved[0], { type: 'p', spans: [{ text: 'The first firing of the year.' }] });
assert.deepEqual(saved[1], { type: 'h2', spans: [{ text: 'What we fired' }] });
assert.deepEqual(saved[2].items, [[{ text: 'Bowls' }], [{ text: 'Mugs' }]]);
assert.deepEqual(
  saved[3].spans,
  [{ text: 'Come by during our ' }, { text: 'studio hours', link: { type: 'page', target: about.id } }, { text: '.' }],
  'the link stores the page by its ID, in its words'
);
assert.deepEqual(saved[5], { type: 'p', spans: [{ text: 'Thanks for coming.' }] });
assert.deepEqual(saved[4], { type: 'image', assetId: photoId, alt: 'The kiln, glowing orange', caption: 'First firing of the year.' });

step('words typed just before Close are saved (#4932)');
await win.locator('.rail [aria-label="Content"]').click();
await body.locator('p').last().click();
await win.keyboard.press('End');
await win.keyboard.type(' See you soon.');
await closeContent.click();
await eventually(async () => assert.equal(await win.locator('.post-writer-holder').isVisible(), false, 'the writer is gone'));
await eventually(
  () => assert.match(words(entryFile(entryId).body), /Thanks for coming\. See you soon\./, 'the words reach the file'),
  20000
);
// Put back for the steps below.
await win.locator('.rail [aria-label="Content"]').click();
await win.keyboard.press(`${MOD}+z`);
await eventually(() => assert.doesNotMatch(words(entryFile(entryId).body), /See you soon/, 'Undo takes them out'), 20000);
await win.locator('.rail [aria-label="Assets"]').click();

step('Assets lists the picture as a use, and opens the post at it');
await win.locator(`[data-asset="${photoId}"]`).click();
const use = win.locator('button.asset-use', { has: win.locator('.where', { hasText: 'Opening the kiln' }) });
await use.waitFor();
assert.match(await win.locator('#asset-uses-title').innerText(), /Used in 1 place/);
await use.click();
await eventually(async () => assert.equal(await win.locator('.post-writer-holder').isVisible(), true, 'the writer shows again'));
assert.match(await body.innerText(), /Thanks for coming\./, 'the writer still has every word');
// The picture cannot be removed while the post uses it.
const removed = await win.evaluate(
  (id) => window.builder.project.apply({ operations: [{ type: 'asset.remove', assetId: id }] }, { label: 'Remove' }),
  photoId
);
assert.equal(removed.ok, false, 'a picture a post uses stays in the library');

step('Undo and Redo are the project’s, kept with it');
await body.locator('p').last().click();
await win.keyboard.press('End');
await win.keyboard.type(' See you soon.');
await eventually(() => assert.match(words(entryFile(entryId).body), /See you soon\./), 20000);
await win.keyboard.press(`${MOD}+z`);
await eventually(
  async () => assert.doesNotMatch(await body.innerText(), /See you soon\./, 'Undo takes the words back in the writer'),
  20000
);
await eventually(() => assert.doesNotMatch(words(entryFile(entryId).body), /See you soon\./, 'and in the post file'), 20000);
// Only that step: what was written before, the picture included, stays.
assert.match(words(entryFile(entryId).body), /Thanks for coming\./);
assert.equal(entryFile(entryId).body.filter((b) => b.type === 'image').length, 1);
await win.keyboard.press(`${MOD}+Shift+z`);
await eventually(async () => assert.match(await body.innerText(), /See you soon\./, 'Redo brings them back'), 20000);
const history = (await snapshot()).history.entries.filter((e) => e.applied).map((e) => e.label);
assert.ok(history.includes(`Edit post text (${entryFile(entryId).title})`), `the text edits are project history: ${history.join(', ')}`);

step('saved as a draft, previewed in the site');
await barAction(/^Save draft/);
await win.getByRole('button', { name: 'Preview in site' }).click();
const route = (await snapshot()).state.collections.posts.entries[entryId].slug;
const path = `/blog/${route}/`;
await eventually(
  async () => assert.equal(await frame.locator('body').evaluate(() => location.pathname), path, 'the canvas shows the post'),
  60000
);
// Its address changed, changed back and its collection's with it, while it is shown (#6937): the page stays as it was
// until the new address is ready, so the frame never reports, nor loads, a page that is not found.
const reported = () => win.evaluate(() => window.__reported);
await win.evaluate(() => {
  window.__reported = [];
  window.addEventListener('message', (e) => {
    const session = String(e.data?.sessionId);
    const live = session.startsWith('so-measure-live-');
    if (e.data?.type === 'ready' && (live || !session.startsWith('so-measure-')))
      window.__reported.push({ path: e.data.payload.path, status: e.data.payload.status, live });
  });
});
const failedLoads = [];
const watchLoads = (r) => {
  if (r.request().isNavigationRequest() && r.status() >= 400) failedLoads.push(`${r.status()} ${new URL(r.url()).pathname}`);
};
win.on('response', watchLoads);
const settings = (await snapshot()).state.collections.posts.settings;
const change = async (operation, label) => {
  const r = await win.evaluate(([o, l]) => window.builder.project.apply({ operations: [o] }, { label: l }), [operation, label]);
  assert.equal(r.ok, true, `${label}: ${JSON.stringify(r.error)}`);
};
const slugTo = (slug) => change({ type: 'entry.update', collectionId: 'posts', entryId, slug }, 'Change address');
const shownAt = (to, live = false) =>
  eventually(
    async () =>
      assert.equal(
        (await reported()).findLast((r) => r.live === live)?.path,
        to,
        `${live ? 'the writer' : 'the canvas'} shows the post at its new address`
      ),
    60000
  );
const noneMissing = async () => {
  assert.deepEqual(failedLoads, [], 'no address was loaded before it was served, or after it was gone');
  assert.deepEqual(
    (await reported()).filter((r) => r.status >= 400),
    [],
    'no frame ever reported a page that is not found'
  );
};
const stepBack = async (which) => assert.equal((await win.evaluate((w) => window.builder.project[w](), which)).ok, true, which);
await slugTo('the-kiln-opens');
await shownAt('/blog/the-kiln-opens/');
await stepBack('undo');
await shownAt(path);
await stepBack('redo');
await shownAt('/blog/the-kiln-opens/');
await change({ type: 'collection.update', collectionId: 'posts', route: '/journal/' }, 'Change collection address');
await shownAt('/journal/the-kiln-opens/');
await change({ type: 'collection.update', collectionId: 'posts', route: settings.route }, 'Change collection address back');
await shownAt('/blog/the-kiln-opens/');
await slugTo(route);
await shownAt(path);
await noneMissing();
// The previewed post is what the toolbar and the Inspector name (#578), and the canvas's width is the author's again.
await eventually(async () => assert.equal(await placeShown.innerText(), 'Opening the kiln', 'the toolbar names the previewed post'));
// Preview gives the post the window's width, as it does a page (#4051): both side panels are put away, the rails stay.
await eventually(async () => assert.equal(await dockShown(), false, 'the right panel is put away for the preview'));
assert.equal(await win.locator('#editor-sidebar').isVisible(), false, 'and so is the sidebar');
// The right rail shows the Inspector again, beside the preview.
await win.locator('.rail-right').getByRole('button', { name: 'Inspector', exact: true }).click();
await eventually(async () => assert.equal(await dockShown(), true, 'the right panel shows from its rail'));
await eventually(async () =>
  assert.match(
    await inspector.locator('.insp-kind-label:visible').innerText(),
    /Draft post \(preview\)/,
    'the Inspector names the previewed post'
  )
);
assert.equal(await inspected.innerText(), 'Opening the kiln');
await noPageSettings('previewing');
assert.equal(await checkedPages(), null, 'the toolbar names the post, with no page list, while it is shown');
for (const name of ['Desktop', 'Tablet', 'Phone'])
  assert.equal(await win.locator('.toolbar').getByRole('radio', { name, exact: true }).isEnabled(), true, `${name} acts on the preview`);
assert.equal(await win.getByLabel('Preview width in pixels').isEnabled(), true, 'and the width field');
assert.equal(await win.locator('.toolbar .zoom-btn').isEnabled(), true, 'and the zoom');
assert.equal(
  await win
    .getByRole('radiogroup', { name: 'Mode', exact: true })
    .getByRole('radio', { name: 'Preview', exact: true })
    .getAttribute('aria-checked'),
  'true',
  'and the Mode switch, in Preview'
);
assert.equal(
  await win.locator('.preview-pill').getByRole('button', { name: 'Back to writing' }).count(),
  1,
  'the canvas’s own way out goes back to writing'
);
// The post's page is its collection's layout, read for this post.
const article = frame.locator('article', { has: frame.locator('h1') });
await eventually(async () => assert.equal(await article.locator('h1').innerText(), 'Opening the kiln'), 60000);
assert.equal(await frame.locator('header.so-header').count(), 1, 'in the site’s own header');
assert.ok((await frame.locator('footer').count()) >= 1, 'and its footer');
assert.equal(await article.locator('.so-rich h2').innerText(), 'What we fired');
assert.deepEqual(await article.locator('.so-rich ul li').allInnerTexts(), ['Bowls', 'Mugs']);
assert.equal(await article.locator('.so-rich a', { hasText: 'studio hours' }).getAttribute('href'), about.route);
const img = article.locator('figure.so-rich__figure img');
assert.equal(await img.getAttribute('alt'), 'The kiln, glowing orange');
await eventually(async () => assert.ok(await img.evaluate((el) => el.complete && el.naturalWidth > 0), 'the picture loads'), 20000);
assert.equal(await article.locator('figure.so-rich__figure figcaption').innerText(), 'First firing of the year.');
await win.screenshot({ path: join(SHOTS, 'posts-preview-draft.png') });

step('a visitor’s link from the post: the editor names where they went, and Back names the post again (#578)');
// With the sidebar Preview put away, so nothing depends on the Posts panel showing.
assert.equal(await win.locator('#editor-sidebar').isVisible(), false, 'the sidebar is hidden');
/** Follow a link on the page as a visitor does, once the page is ready for one, and wait to be there. */
const visit = async (link, to) => {
  await eventually(async () =>
    assert.equal(
      await frame.locator('html').evaluate((html) => document.readyState === 'complete' && !html.hasAttribute('data-so-editing')),
      true,
      'the page is ready for a visitor'
    )
  );
  await link.evaluate((a) => a.click());
  await eventually(
    async () => assert.equal(await frame.locator('body').evaluate(() => location.pathname), to, `the visitor is at ${to}`),
    60000
  );
};
// The post's own link to About.
await visit(article.locator('.so-rich a', { hasText: 'studio hours' }), about.route);
await eventually(async () => assert.equal(await placeShown.innerText(), about.title, 'the toolbar names About, where the visitor is'));
await eventually(async () => assert.equal(await inspected.innerText(), about.title, 'and so does the Inspector'));
assert.equal(await inspector.locator('.insp-kind-label:visible').innerText(), 'Page (preview)');
await noPageSettings('a visitor on About');
assert.deepEqual(await checkedPages(), [about.title], 'the toolbar menu checks About');
await win.getByRole('group', { name: 'Preview', exact: true }).getByRole('button', { name: 'Back', exact: true }).click();
await eventually(async () => assert.equal(await frame.locator('body').evaluate(() => location.pathname), path, 'Back is the post'), 60000);
await eventually(async () => assert.equal(await placeShown.innerText(), 'Opening the kiln', 'the toolbar names the post again'));
await eventually(async () => assert.equal(await inspected.innerText(), 'Opening the kiln', 'and the Inspector'));
assert.equal(await checkedPages(), null, 'and has no page list');
// The site's own link home, then the Inspector's way back to the writer, which brings the sidebar back with it.
await visit(frame.locator('header.so-header a[href="/"]').first(), '/');
await eventually(async () => assert.match(await inspector.locator('.insp-kind-label:visible').innerText(), /^Home page \(preview\)$/));
await noPageSettings('a visitor on Home');
await inspector.getByRole('button', { name: 'Back to writing' }).click();
await eventually(async () => assert.equal(await win.locator('.post-writer-holder').isVisible(), true, 'the writer shows again'));
assert.equal(await win.locator('.posts-panel').isVisible(), true, 'with the Posts panel');
await eventually(async () => assert.equal(await dockShown(), true, 'and the right panel shown there still beside it'));
await win.getByRole('button', { name: 'Preview in site' }).click();
await eventually(async () => assert.equal(await frame.locator('body').evaluate(() => location.pathname), path, 'the post again'), 60000);

step('back to writing from the canvas’s own Preview bar');
await win.locator('.preview-pill').getByRole('button', { name: 'Back to writing' }).click();
await eventually(async () => assert.equal(await win.locator('.post-writer-holder').isVisible(), true, 'the writer shows again'));
assert.equal(await win.locator('.post-writer-holder .post-title-input').inputValue(), 'Opening the kiln', 'on the post that was previewed');
assert.equal(await win.locator('.posts-panel').isVisible(), true, 'with the Posts panel');
await eventually(async () =>
  assert.equal(
    await win.getByRole('radiogroup', { name: 'Mode', exact: true }).count(),
    0,
    'and the canvas’s controls gone with the canvas'
  )
);

step('the post’s address changed while it is written on its own page (#6937)');
const writingMode = win.getByRole('radiogroup', { name: 'Writing mode', exact: true });
await writingMode.getByRole('radio', { name: 'Live writing', exact: true }).click();
await shownAt(path, true);
await slugTo('the-kiln-opens');
await shownAt('/blog/the-kiln-opens/', true);
await stepBack('undo');
await shownAt(path, true);
await eventually(async () =>
  assert.equal(await win.getByTestId('post-live-frame').getAttribute('aria-busy'), null, 'the page can be written on again')
);
await noneMissing();
win.off('response', watchLoads);
await writingMode.getByRole('radio', { name: 'Write', exact: true }).click();
await eventually(async () => assert.equal(await win.locator('.post-live-page').count(), 0, 'Write shows again'));

await win.locator('.post-details:not(.post-seo, .post-translations) .section-head').click();
const date = win.getByLabel('Publication date');

step('a future date and missing details appear in the same review before the post is queued (#1115, #3032)');
// The draft's action queues it for the next site publish. The toolbar's Publish opens the website dialog (#2497).
const addToPublish = win.locator('.post-bar-actions').getByRole('button', { name: 'Add to next publish', exact: true });
// The draft action and website action each have their own visible and accessible name (#2782).
const sitePublish = win.locator('.toolbar').getByRole('button', { name: 'Publish', exact: true });
assert.equal((await addToPublish.innerText()).trim(), 'Add to next publish');
assert.equal((await sitePublish.innerText()).trim(), 'Publish');
assert.equal(await win.getByRole('button', { name: 'Publish', exact: true }).count(), 1, 'only the toolbar’s button is named just Publish');
assert.equal(
  await win.getByRole('button', { name: 'Add to next publish', exact: true }).count(),
  1,
  'one button queues the post for the next publish'
);
// The draft action saves the typed date before asking about it.
await date.fill('2099-01-01');
// With no excerpt yet, the date and excerpt appear in the same review (#3032).
const futureAsk = win.getByRole('dialog', { name: 'Add this post as it is?' });
await addToPublish.click();
await eventually(async () => assert.equal(await futureAsk.isVisible(), true, 'the draft action asks once'), 20000);
assert.match(await futureAsk.innerText(), /dated .*1.*2099, which has not come yet/, 'naming the date');
assert.match(await futureAsk.innerText(), /Optional: add an excerpt/, 'and what is missing, as optional');
assert.equal(entryFile(entryId).publishedAt, '2099-01-01', 'the date was saved before the question');
await futureAsk.getByRole('button', { name: 'Keep as draft' }).click();
await eventually(async () => assert.equal(await futureAsk.count(), 0));
assert.equal(entryFile(entryId).draft, true, 'Keep as draft leaves it a draft');
await addToPublish.click();
await eventually(async () => assert.equal(await futureAsk.isVisible(), true));
await win.keyboard.press('Escape');
await eventually(async () => assert.equal(await futureAsk.count(), 0));
assert.equal(entryFile(entryId).draft, true, 'dismissing the question leaves it a draft');
await addToPublish.click();
await futureAsk.getByRole('button', { name: 'Add anyway' }).click();
await eventually(() => assert.equal(entryFile(entryId).draft, false, 'Add anyway takes it out of drafts'), 20000);
await barAction(/^Move to drafts/);
await eventually(() => assert.equal(entryFile(entryId).draft, true, 'and it moves back to drafts'), 20000);

step('backdated, it can join the next publish without a date warning');
await date.fill('2025-06-01');
await date.press('Enter');
await eventually(() => assert.equal(entryFile(entryId).publishedAt, '2025-06-01', 'the post is backdated'), 20000);

step('the featured image is chosen, imported and removed in the visual picker, each an undo step (#563)');
const featured = win.locator('.post-details:not(.post-seo, .post-translations)').getByRole('group', { name: 'Featured image' });
const featuredNow = () => entryFile(entryId).featuredImage ?? null;
assert.equal(await featured.locator('select').count(), 0, 'no dropdown of names');
assert.equal(await featured.locator('.insp-image-name').innerText(), 'No image chosen', 'the post starts with none');
await featured.getByRole('button', { name: 'Choose image…' }).click();
const featuredTile = win.locator('.insp-image-pop .insp-pick-tile', { hasText: /^kiln$/ });
await featuredTile.waitFor();
assert.equal(await featuredTile.locator('img').count(), 1, 'the library shows as thumbnails');
await featuredTile.click();
await eventually(() => assert.equal(featuredNow(), photoId, 'the chosen photo is the featured image'), 20000);
assert.equal(await win.locator('.insp-image-pop').count(), 0, 'the picker closed after choosing');
await eventually(async () =>
  assert.equal(
    await featured
      .getByTestId('featured-preview')
      .locator('img')
      .evaluate((el) => el.complete && el.naturalWidth > 0),
    true,
    'its thumbnail shows, loaded'
  )
);
assert.equal(await featured.locator('.insp-alt').count(), 0, 'no description to write');
// A new photo imported from inside the writer replaces it.
const glaze = await win.evaluate(() => {
  const c = document.createElement('canvas');
  c.width = 800;
  c.height = 500;
  const g = c.getContext('2d');
  g.fillStyle = '#2f6f8f';
  g.fillRect(0, 0, 800, 500);
  return c.toDataURL('image/png').split(',')[1];
});
const glazePath = join(WORK, 'glaze.png');
writeFileSync(glazePath, Buffer.from(glaze, 'base64'));
await featured.getByRole('button', { name: 'Change…' }).click();
await answerChoosers(app, [{ dialog: 'open', paths: [glazePath] }]);
await win.locator('.insp-image-pop').getByRole('button', { name: 'Import…' }).click();
const glazeId = await eventually(() => {
  const id = featuredNow();
  assert.ok(id && id !== photoId, 'the imported photo is the featured image');
  return id;
}, 20000);
assert.equal((await snapshot()).state.assets.assets[glazeId].name, 'glaze', 'and it is in the library');
await eventually(async () => assert.equal(await win.locator('.insp-image-pop').count(), 0, 'the picker closed after the import'));
await featured.getByRole('button', { name: 'Remove featured image' }).click();
await eventually(() => assert.equal(featuredNow(), null, 'Remove clears the featured image'), 20000);
// The file is written before the change is recorded in History and the editor hears of it: the picker shows it once
// it has, and only then is History counted.
await eventually(async () =>
  assert.equal(await featured.locator('.insp-image-name').innerText(), 'No image chosen', 'the picker shows none')
);
const featuredLabel = `Change featured image (${entryFile(entryId).title})`;
const featuredSteps = (await snapshot()).history.entries.filter((e) => e.applied && e.label === featuredLabel).length;
assert.equal(featuredSteps, 3, 'choosing, importing and removing are each an undo step');
// The app header's Undo: the writer's toolbar leaves it to the header.
await win.locator('.toolbar [aria-label^="Undo"]').first().click();
await eventually(() => assert.equal(featuredNow(), glazeId, 'Undo brings the featured image back'), 20000);
await eventually(async () => assert.equal(await featured.locator('.insp-image-name').innerText(), 'glaze', 'and the picker shows it'));
// The same photo imported again is the featured image already: nothing changes, and nothing stops Publish next.
const stepsBefore = (await snapshot()).history.entries.filter((e) => e.applied).length;
await featured.getByRole('button', { name: 'Change…' }).click();
await answerChoosers(app, [{ dialog: 'open', paths: [glazePath] }]);
await win.locator('.insp-image-pop').getByRole('button', { name: 'Import…' }).click();
await eventually(
  async () => assert.equal(await win.locator('.insp-image-pop').count(), 0, 'the picker closed after importing the same photo'),
  20000
);
assert.equal(featuredNow(), glazeId, 'the same photo stays the featured image');
assert.equal((await snapshot()).history.entries.filter((e) => e.applied).length, stepsBefore, 'and no undo step is added');
await addToPublish.click();
// The undescribed image makes this a warning; the missing excerpt is still listed as optional (#3032).
const review = win.getByRole('dialog', { name: 'Add this post as it is?', exact: true });
await eventually(async () => assert.equal(await review.isVisible(), true, 'the review reports what is missing'), 20000);
assert.match(await review.innerText(), /the featured image has no alt text/);
assert.match(await review.innerText(), /Optional: add an excerpt/);
await review.getByRole('button', { name: 'Add anyway', exact: true }).click();
await eventually(() => assert.equal(entryFile(entryId).draft, false, 'the post is out of drafts'), 20000);
const postStatus = win.getByTestId('post-live');
await eventually(async () => {
  assert.equal(await postStatus.getAttribute('data-live'), 'queued');
  assert.match(await postStatus.innerText(), /^In next publish\b/);
});
// The post is now out of drafts and the row loses its Draft badge.
await eventually(async () => assert.equal(await win.locator('.post-row .post-status').count(), 0, 'the row no longer shows a Draft badge'));
await win.screenshot({ path: join(SHOTS, 'posts-writer.png') });

step('the queued post in the site preview');
await win.getByRole('button', { name: 'Preview in site' }).click();
await eventually(async () => assert.equal(await frame.locator('body').evaluate(() => location.pathname), path), 60000);
await eventually(
  async () => assert.equal(await frame.locator('article time').getAttribute('datetime'), '2025-06-01', 'the page shows the backdated day'),
  60000
);
await win.locator('.preview-pill').getByRole('button', { name: 'Back to writing' }).click();
// Back on the page the editor shows (Home), editing again.
await eventually(
  async () => assert.equal(await frame.locator('body').evaluate(() => location.pathname), '/', 'the canvas returns to the page'),
  60000
);
assert.equal(await win.locator('.post-writer-holder').isVisible(), true, 'the writer shows again');

step('a long title wraps instead of clipping, and Enter saves it rather than adding a line (#561)');
const titleField = win.getByLabel('Post title');
/** How the title shows: its lines, and whether any of it lies out of sight (sideways or below). */
const titleFit = () =>
  titleField.evaluate((el) => {
    const line = parseFloat(getComputedStyle(el).lineHeight);
    return {
      lines: Math.round(el.clientHeight / line),
      clippedSideways: el.scrollWidth > el.clientWidth + 1,
      clippedBelow: el.scrollHeight > el.clientHeight + 1,
      focused: document.activeElement === el
    };
  });
const savedTitle = () => entryFile(entryId).title;
const longTitle = 'Designing for Winter Light in the Pacific Northwest and Making Space for Every Season';
await titleField.click();
await titleField.fill(longTitle);
let fit = await titleFit();
assert.ok(
  fit.lines >= 2,
  `a title of ${longTitle.length} characters takes more than one line at the editor's width: ${JSON.stringify(fit)}`
);
assert.equal(fit.clippedSideways || fit.clippedBelow, false, `none of the title is out of sight: ${JSON.stringify(fit)}`);
// Enter saves the title and leaves the field; it adds no line.
await titleField.press('Enter');
await eventually(() => assert.equal(savedTitle(), longTitle, 'Enter saves the whole title'), 20000);
assert.equal((await titleFit()).focused, false, 'and leaves the field');
assert.equal(await titleField.inputValue(), longTitle, 'the title has no added line');
// The longest title the project keeps shows whole, too.
const longest = 'Winter light on the water '.repeat(8).trim().slice(0, 200);
assert.equal(longest.length, 200);
await titleField.click();
await titleField.fill(longest);
fit = await titleFit();
assert.ok(fit.lines >= 4, `a title of the most characters wraps over several lines: ${JSON.stringify(fit)}`);
assert.equal(fit.clippedSideways || fit.clippedBelow, false, `all of it shows: ${JSON.stringify(fit)}`);
await win.screenshot({ path: join(SHOTS, 'posts-long-title.png') });
await titleField.press('Enter');
await eventually(() => assert.equal(savedTitle(), longest), 20000);
// A word too long for the line breaks across lines rather than running out of sight.
const unbroken = 'Antidisestablishmentarianism'.repeat(3);
await titleField.click();
await titleField.fill(unbroken);
fit = await titleFit();
assert.ok(fit.lines >= 2, `a very long word wraps: ${JSON.stringify(fit)}`);
assert.equal(fit.clippedSideways || fit.clippedBelow, false, `all of the word shows: ${JSON.stringify(fit)}`);
// Pasted line breaks become spaces, and one at the end of a copied line is not kept as a space.
const pasteInto = (text) =>
  titleField.evaluate((el, t) => {
    const data = new DataTransfer();
    data.setData('text/plain', t);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
await titleField.press(`${MOD}+a`);
await pasteInto('Spring glaze tests\nand what we learned\r\n');
assert.equal(await titleField.inputValue(), 'Spring glaze tests and what we learned', 'pasted line breaks become spaces');
// Shift+Enter saves it too, and adds no line.
await titleField.press('Shift+Enter');
await eventually(() => assert.equal(savedTitle(), 'Spring glaze tests and what we learned', 'the saved title is one line'), 20000);
assert.equal((await titleFit()).focused, false, 'Shift+Enter leaves the field as well');
// A paste in the middle lands there with the caret after it, and so does text put in some other way (an input method, a drop).
await titleField.click();
await titleField.fill('Spring glaze');
await titleField.press('Home');
for (let i = 0; i < 6; i++) await titleField.press('ArrowRight');
await pasteInto('one\ntwo');
await win.keyboard.type('!');
assert.equal(await titleField.inputValue(), 'Springone two! glaze', 'the paste lands at the caret, which stays after it');
await win.keyboard.insertText('a\nb');
await win.keyboard.type('?');
assert.equal(
  await titleField.inputValue(),
  'Springone two!a b? glaze',
  'inserted line breaks become spaces without moving the caret to the end'
);
await titleField.press(`${MOD}+a`);
await win.keyboard.insertText('Raku firing\nnotes\r\nfrom the weekend');
assert.equal(await titleField.inputValue(), 'Raku firing notes from the weekend', 'inserted line breaks become spaces');
await titleField.press('Enter');
await eventually(() => assert.equal(savedTitle(), 'Raku firing notes from the weekend', 'the saved title is one line'), 20000);
// The limit counts what is saved: 201 characters with a line break in them are 200 without it, and fit.
const left = 'Winter light on the water '.repeat(4).trim();
const right = 'Winter light on the water '.repeat(4).trim().slice(0, 96);
assert.equal(`${left}\r\n${right}`.length, 201);
await titleField.click();
await titleField.press(`${MOD}+a`);
await win.keyboard.insertText(`${left}\r\n${right}`);
assert.equal((await titleField.inputValue()).length, 200, 'the line break is one space');
assert.equal(await titleField.getAttribute('aria-invalid'), null, 'and the title is within the limit');
await titleField.press('Enter');
await eventually(() => assert.equal(savedTitle(), `${left} ${right}`, 'the title of exactly the limit is saved'), 20000);
// A title over the limit is kept whole and refused, with the reason beside it; Escape puts the saved one back.
const tooLong = 'Winter light on the water '.repeat(9).trim().slice(0, 201);
assert.equal(tooLong.length, 201);
await titleField.click();
await titleField.fill(tooLong);
await titleField.press('Enter');
await eventually(
  async () => assert.equal(await titleField.getAttribute('aria-invalid'), 'true', 'a title over the limit is marked'),
  20000
);
assert.equal(await titleField.inputValue(), tooLong, 'and kept whole');
assert.equal(savedTitle(), `${left} ${right}`, 'but not saved');
await titleField.click();
await titleField.press('Escape');
await eventually(async () => assert.equal(await titleField.inputValue(), `${left} ${right}`, 'Escape puts the saved title back'), 20000);
// An empty title is still refused: the saved one stays.
await titleField.click();
await titleField.fill('');
await titleField.press('Enter');
await eventually(async () => assert.equal(await titleField.inputValue(), `${left} ${right}`, 'the saved title comes back'), 20000);
assert.equal(savedTitle(), `${left} ${right}`, 'an empty title is not saved');

step('Search & sharing keeps its fields and meters, and opens the post in the SEO view with what is typed saved first (#708)');
const seoBox = win.locator('.post-seo');
await seoBox.locator('.section-head').first().click();
const postMeter = (kind) => seoBox.locator(`.seo-meter[data-meter="${kind}"]`);
const postTitleBox = seoBox.getByLabel('Search title', { exact: true });
const postCanonical = seoBox.getByRole('textbox', { name: 'Canonical URL' });
const openInView = seoBox.getByRole('button', { name: 'Open in SEO view' });
const seoView = win.getByRole('region', { name: 'SEO view' });
const savedSeo = () => entryFile(entryId).seo ?? {};
assert.equal(await seoBox.getByRole('tab').count(), 0, 'the writer shows no previews of its own');
assert.equal(await seoBox.locator('.serp, .share-card').count(), 0);
// Each search field has its own AI action, named by what it shows: here, the defaults (#3109).
assert.equal(await seoBox.getByRole('button', { name: /Optimize with AI/ }).count(), 0, 'no Optimize with AI is left');
for (const field of ['Search title', 'Description']) {
  assert.equal(
    await seoBox.getByRole('button', { name: `Write with AI: ${field}`, exact: true }).count(),
    1,
    `Write with AI is on the ${field} field`
  );
  assert.equal(await seoBox.getByRole('button', { name: `Write with AI: ${field}`, exact: true }).isEnabled(), true);
}
await eventually(async () =>
  assert.match(
    await postMeter('title').innerText(),
    /^Default: too long for results \(\d+ characters\)$/,
    'the title meter measures the default title'
  )
);
assert.match(await postMeter('description').innerText(), /^Default:/, 'the description meter measures the excerpt it falls back to');
await postTitleBox.fill('Raku notes');
await eventually(async () =>
  assert.equal(await postMeter('title').innerText(), 'Short (10 characters, aim for 15–60)', 'the meter follows the title as it is typed')
);
await eventually(async () =>
  assert.equal(
    await seoBox.getByRole('button', { name: 'Improve with AI: Search title', exact: true }).count(),
    1,
    'the title’s action improves what is typed'
  )
);
assert.equal(savedSeo().title, undefined, 'nothing is saved while it is typed');
await postTitleBox.press('Escape');
await eventually(async () => assert.match(await postMeter('title').innerText(), /^Default:/, 'Escape puts the default back'));
// An address that is not one stays in the writer, with its note: the view, which would show the saved address, waits.
await postCanonical.fill('journal.example/raku');
// Pressed without taking focus from the field (as a click that takes none would): the button leaves it itself, and
// sees the refusal at once.
await openInView.dispatchEvent('click');
await eventually(async () => assert.equal(await postCanonical.getAttribute('aria-invalid'), 'true', 'the address is refused, and kept'));
await eventually(async () =>
  assert.match(
    (await win.locator('.toast').allInnerTexts()).join('\n'),
    /What is typed in Canonical URL is not saved yet\./,
    'and the button says why the view does not open'
  )
);
assert.equal(await seoView.count(), 0, 'the SEO view stays closed');
assert.equal(await postCanonical.evaluate((el) => el === document.activeElement), true, 'the refused address has the caret');
assert.equal(await postCanonical.inputValue(), 'journal.example/raku', 'nothing typed is lost');
await postCanonical.press('Escape');
await eventually(async () => assert.equal(await postCanonical.getAttribute('aria-invalid'), null, 'Escape lets it go'));
// A title being typed is saved as the button is pressed, and the view opens on the post with it.
await postTitleBox.fill('Raku firing notes from the weekend');
await openInView.click();
await eventually(() => assert.equal(savedSeo().title, 'Raku firing notes from the weekend', 'what was typed is saved first'), 20000);
await eventually(async () =>
  assert.equal(await seoView.locator('.seo-title').innerText(), `${left} ${right}`, 'the SEO view opens on the post')
);
await eventually(async () =>
  assert.equal(
    await seoView.locator('.serp-desktop .serp-title').innerText(),
    'Raku firing notes from the weekend',
    'its result shows the saved title'
  )
);
assert.equal(
  await seoView.getByLabel('Search title', { exact: true }).inputValue(),
  'Raku firing notes from the weekend',
  'and so does its field'
);
await eventually(async () =>
  assert.equal(
    await seoView.getByRole('button', { name: 'Back to overview' }).evaluate((el) => el === document.activeElement),
    true,
    'focus moves into the view'
  )
);
await win.screenshot({ path: join(SHOTS, 'posts-seo-view.png') });

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\nposts: passed');
