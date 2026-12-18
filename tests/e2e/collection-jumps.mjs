// The way from a collection-connected section to its collection and back (#3018): Home's Team grid shows a Team
// collection. A click on the grid, then on Hannah's card, selects her card, and the Inspector names the entry it shows
// with Edit Hannah Wells; that opens her in Content's writer, where her name and role are changed; Back to Home saves
// them, returns to the page and finds her card selected again, updated, and scrolled into view. An edit that takes her
// out of the list returns to the Team section instead. A card's words are never typed over on the canvas: a
// double-click says where they are changed, with the way there.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, clickPreview, createProject, eventually, launch, openInspector, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('collection-jumps');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Coast Realty', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });

const apply = async (operations, label) => {
  const r = await win.evaluate(([o, l]) => window.builder.project.apply({ operations: o }, { label: l }), [operations, label]);
  assert.equal(r.ok, true, `${label}: ${r.message ?? ''}`);
  return r;
};
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
// A new collection can redraw the page while a card is scrolling into view. Take the target in the ready page again.
const reveal = (target) => eventually(() => target.scrollIntoViewIfNeeded({ timeout: 2000 }));

step('Team, shown on Home by the Team grid below the fold');
await apply(
  [
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      singularName: 'Team member',
      hasBody: false,
      pages: { detail: false, archive: false },
      fields: { role: { type: 'string', label: 'Role' } }
    },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_hannah', title: 'Hannah Wells', draft: false, values: { role: 'Designer' } },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_marcus', title: 'Marcus Lee', draft: false, values: { role: 'Builder' } },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_ines', title: 'Ines Park', draft: false, values: { role: 'Surveyor' } }
  ],
  'Team'
);
const home = { kind: 'page', id: (await snapshot()).state.site.homePageId };
const gridId = (await apply([{ type: 'node.insert', owner: home, parentId: null, componentId: 'team.grid' }], 'Team grid')).results[0]
  .nodeId;
// Only people with a role show, sorted by name.
await apply(
  [
    {
      type: 'instance.setListSource',
      owner: home,
      nodeId: gridId,
      prop: 'people',
      source: {
        query: { collectionId: 'team', where: [{ field: 'field.role', op: 'exists' }], sort: [{ field: 'title' }] },
        fields: { name: 'title', role: 'field.role' }
      }
    }
  ],
  'Team grid from Team'
);

const inspector = win.locator('#dock-panel-inspect');
// The name the Inspector shows: an entry's details kept beside the writer (#5309) are hidden while it is away.
const inspected = inspector.locator('.insp-name h3:visible');
const writer = win.locator('.post-writer');
const hannah = frame.locator('.team__member', { hasText: 'Hannah Wells' }).first();
await eventually(async () => assert.equal(await frame.locator('.team__member').count(), 3, 'the grid shows Team'), 30000);
await openInspector(win);

step('a click on her card selects the grid, which offers Team and each person it shows');
await reveal(hannah);
await clickPreview(win, hannah.locator('.team__role'));
await eventually(async () => assert.equal(await inspected.innerText(), 'Team', 'the first click selects the grid'));
await eventually(async () =>
  assert.equal(await inspector.getByRole('button', { name: 'Open Hannah Wells in Team' }).count(), 1, 'her name opens her entry')
);
assert.equal(await inspector.getByRole('button', { name: 'Open Team', exact: true }).count(), 1, 'the grid opens its collection');
assert.equal(await inspector.getByRole('button', { name: 'Add team member' }).count(), 1, 'and its new-entry form');

step('pick the grid in the gap between cards, then her card, and open Hannah Wells in the writer');
const teamGrid = frame.locator('.team__grid');
const gap = await teamGrid.evaluate((grid) => {
  const [first, second] = [...grid.children].map((card) => card.getBoundingClientRect());
  const box = grid.getBoundingClientRect();
  return { x: (first.right + second.left) / 2 - box.left, y: (first.top + first.bottom) / 2 - box.top };
});
await clickPreview(win, teamGrid, { position: gap });
await eventually(async () => assert.equal(await inspected.innerText(), 'Grid', 'the gap selects the grid itself'));
await clickPreview(win, hannah.locator('.team__role'));
await eventually(async () =>
  assert.match(await inspector.innerText(), /From “Hannah Wells” in Team/, 'the Inspector names the entry her card shows')
);
assert.doesNotMatch(await inspector.innerText(), /no longer in the list/, 'a connected card never reads as gone');
const cardLabel = await inspected.innerText();
assert.notEqual(cardLabel, 'Team', 'her card, not the grid, is selected');
await inspector.getByRole('button', { name: 'Edit Hannah Wells' }).click();
await eventually(async () =>
  assert.equal(await writer.locator('.post-title-input').inputValue(), 'Hannah Wells', 'the writer holds Hannah')
);
await writer.locator('.post-title-input').fill('Hannah Wells-Price');
await writer.getByRole('textbox', { name: 'Role', exact: true }).fill('Lead designer');
// The page is scrolled away meanwhile: Back brings her card into view again.
await frame.locator('html').evaluate(() => window.scrollTo(0, 0));

step('Back to Home saves her, and finds her card selected, updated and in view');
await writer.getByRole('button', { name: 'Back to Home' }).click();
await eventually(async () => {
  const hers = (await snapshot()).state.collections.team.entries.en_hannah;
  assert.deepEqual([hers.title, hers.values.role], ['Hannah Wells-Price', 'Lead designer'], 'both changes are saved');
});
await eventually(async () => assert.equal(await writer.isVisible(), false, 'Content is left'));
await eventually(async () => assert.match(await inspector.innerText(), /From “Hannah Wells-Price” in Team/, 'her card is selected again'));
assert.equal(await inspected.innerText(), cardLabel, 'the card itself, as before');
const updated = frame.locator('.team__member', { hasText: 'Hannah Wells-Price' }).first();
await eventually(async () => assert.match(await updated.innerText(), /Lead designer/, 'the card shows her new role'));
await eventually(async () =>
  assert.equal(
    await updated.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < window.innerHeight;
    }),
    true,
    'her card is scrolled into view'
  )
);

step('an edit that takes her out of the list returns to the Team section');
await inspector.getByRole('button', { name: 'Edit Hannah Wells-Price' }).click();
await eventually(async () => assert.equal(await writer.locator('.post-title-input').inputValue(), 'Hannah Wells-Price'));
await writer.getByRole('textbox', { name: 'Role', exact: true }).fill('');
await writer.getByRole('button', { name: 'Back to Home' }).click();
await eventually(async () =>
  assert.equal((await snapshot()).state.collections.team.entries.en_hannah.values.role ?? '', '', 'her role is cleared')
);
await eventually(async () => assert.equal(await inspected.innerText(), 'Team', 'the Team section is selected instead'));
await eventually(async () => assert.equal(await frame.locator('.team__member', { hasText: 'Hannah' }).count(), 0, 'she no longer shows'));

step('a double-click on a card’s name types nothing there, and says where it is changed, with the way to it');
const marcus = frame.locator('.team__member', { hasText: 'Marcus Lee' }).first();
await reveal(marcus);
// Clicking the card itself steps straight to the card from the section.
await clickPreview(win, marcus.locator('.team__role'));
await eventually(async () => assert.match(await inspector.innerText(), /From “Marcus Lee” in Team/));
await clickPreview(win, marcus.locator('.team__name'), { clickCount: 2 });
const note = win.locator('.toast', { hasText: 'This shows “Marcus Lee” from Team, so it is changed in the entry.' });
await eventually(async () => assert.equal(await note.count(), 1, 'a double-click says where his name is changed'));
assert.equal(await frame.locator('[contenteditable="true"]').count(), 0, 'nothing on the canvas is typed into');
await note.getByRole('button', { name: 'Edit Marcus Lee' }).click();
await eventually(async () =>
  assert.equal(await writer.locator('.post-title-input').inputValue(), 'Marcus Lee', 'its Edit opens him in the writer')
);

step('New collection opens the chooser even with a News page, after saving the current entry');
await apply([{ type: 'collection.create', collectionId: 'news', name: 'News', route: '/news/' }], 'Add News');
await writer.locator('.post-title-input').fill('Marcus Li');
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk input').fill('New collection');
await win.locator('.cmdk [role="listbox"][aria-busy="false"]').waitFor();
assert.match(await win.locator('.cmdk [role="option"]').first().innerText(), /New collection/);
await win.keyboard.press('Enter');
const chooser = win.getByRole('group', { name: 'Add a collection', exact: true });
await chooser.waitFor();
assert.equal((await snapshot()).state.collections.team.entries.en_marcus.title, 'Marcus Li');
await chooser.getByRole('button', { name: 'Cancel' }).click();
await chooser.waitFor({ state: 'detached' });
assert.deepEqual(Object.keys((await snapshot()).state.collections).sort(), ['news', 'team'], 'Cancel creates nothing');

step('a post feed whose collection has no entry pages opens that collection, whose setting fills it again (#6499)');
const feedId = (
  await apply([{ type: 'node.insert', owner: home, parentId: null, componentId: 'blog.posts', props: { collection: 'team' } }], 'Posts')
).results[0].nodeId;
// Content last showed News, which is not the collection the feed needs.
await win.locator('.posts-panel [data-collection="news"]').click();
await win.getByTestId('collection-options-news').waitFor();
await win.locator('.rail [data-rail="pages"]').click();
await win.locator('.pages-list').getByText('Home', { exact: true }).first().click();
const feedSection = frame.locator(`html[data-so-editing] [data-so-node="${feedId}"]`).first();
const feedHeading = feedSection.locator('h2').first();
await reveal(feedHeading);
await clickPreview(win, feedHeading);
const unfilled = inspector.locator('.computed-empty');
await eventually(async () => assert.match(await unfilled.innerText(), /The entries in Team have no pages of their own/));
await unfilled.getByRole('button', { name: 'Open Team', exact: true }).click();
const teamOptions = win.getByTestId('collection-options-team');
await teamOptions.waitFor();
await eventually(async () =>
  assert.equal(await teamOptions.evaluate((el) => el === document.activeElement), true, 'focus is on the options that hold its settings')
);
await win.keyboard.press('Enter');
await win.getByRole('menuitem', { name: /^Collection settings/ }).waitFor();
await win.keyboard.press('Escape');
assert.doesNotMatch(await feedSection.textContent(), /Marcus Li/, 'the feed shows no one without pages');
await apply(
  [{ type: 'collection.update', collectionId: 'team', route: '/team/', pages: { detail: true, archive: false } }],
  'Turn on entry pages'
);
await eventually(async () => assert.match(await feedSection.textContent(), /Marcus Li/, 'with pages, the feed fills again'));
await apply([{ type: 'node.remove', owner: home, nodeId: feedId }], 'Remove the posts');
await win.locator('.posts-panel').getByRole('button', { name: 'Browse collections' }).click();

step('a title picked in a post feed leads to each entry the section lists, and Back to the title');
await apply(
  [
    { type: 'collection.create', collectionId: 'projects', name: 'Projects', route: '/projects/' },
    ...[
      ['en_clay', 'Clay house', '2026-01-01'],
      ['en_kiln', 'Hand-Thrown', '2026-02-01'],
      ['en_reed', 'Reed roof', '2026-03-01']
    ].map(([entryId, title, publishedAt]) => ({
      type: 'entry.create',
      collectionId: 'projects',
      entryId,
      title,
      publishedAt,
      draft: false
    })),
    {
      type: 'node.insert',
      owner: home,
      parentId: null,
      componentId: 'blog.posts',
      props: { heading: 'Recent work', collection: 'projects', count: 2 }
    }
  ],
  'Recent work'
);
await win.locator('.rail [data-rail="layers"]').click();
const kiln = frame.locator('.posts__title', { hasText: 'Hand-Thrown' }).first();
await eventually(async () => assert.equal(await frame.locator('.posts__title').count(), 2, 'the feed shows two projects'), 30000);
await reveal(kiln);
await clickPreview(win, kiln, { clickCount: 2 });
const projectRows = inspector.locator('.computed-row:visible');
await eventually(async () => assert.match(await inspector.innerText(), /This section shows entries from Projects/));
const titlePart = await inspected.innerText();
assert.deepEqual(await projectRows.locator('.computed-row-title').allInnerTexts(), ['Reed roof', 'Hand-Thrown'], 'the two it lists');
await clickPreview(win, kiln, { button: 'right' });
await win.getByRole('menuitem', { name: 'Edit an entry in Projects…' }).click();
const kilnItem = win.getByRole('menuitem', { name: /Hand-Thrown/ });
await kilnItem.waitFor();
assert.equal(await win.getByRole('menuitem', { name: /Clay house/ }).count(), 0, 'never one past its limit');
await kilnItem.click();
await eventually(async () => assert.equal(await writer.locator('.post-title-input').inputValue(), 'Hand-Thrown', 'its writer opens'));
await writer.getByRole('button', { name: 'Back to Home' }).click();
await eventually(async () => assert.equal(await inspected.innerText(), titlePart, 'the same part is selected again'));
await eventually(async () => assert.equal(await projectRows.count(), 2));
await projectRows.filter({ hasText: 'Reed roof' }).click();
await eventually(async () => assert.equal(await writer.locator('.post-title-input').inputValue(), 'Reed roof'));

step('turning off an index links go to: the settings name them, and send them to a page in one save and one undo (#6929)');
const index = { type: 'collection', target: 'projects' };
const header = { kind: 'shell', id: 'header' };
const menuOf = async () => {
  const { state } = await snapshot();
  return Object.values(state.site.shell.header.nodes).find((n) => Array.isArray(n.props?.links));
};
const headerMenu = await menuOf();
await apply(
  [
    {
      type: 'instance.setProp',
      owner: header,
      nodeId: headerMenu.id,
      prop: 'links',
      itemId: headerMenu.props.links.at(-1).id,
      field: 'link',
      value: index
    },
    {
      type: 'entry.update',
      collectionId: 'projects',
      entryId: 'en_clay',
      body: ['See [every project](collection:projects).']
    }
  ],
  'Link to the Projects index'
);
const linkedState = (await snapshot()).state;
await win.locator('.posts-panel').getByRole('button', { name: 'Browse collections' }).click();
await win.locator('.posts-panel [data-collection="projects"]').click();
await win.getByTestId('collection-options-projects').click();
await win.getByRole('menuitem', { name: /^Collection settings/ }).click();
const settings = win.locator('.modal');
await settings.getByLabel('One entry is called').fill('Build');
await settings.getByRole('switch', { name: 'A page listing them all' }).click();
const held = settings.locator('[data-index-links]');
assert.deepEqual(
  await held.locator('.cs-links li').evaluateAll((rows) => rows.map((r) => [...r.children].slice(0, 2).map((c) => c.textContent))),
  [
    ['Header', `“${headerMenu.props.links.at(-1).label}”`],
    ['Clay house (Projects)', '“every project”']
  ],
  'both links are named'
);
// Turning entry pages off takes the index too, so the links are still in the way.
await settings.getByRole('switch', { name: 'A page for each entry' }).click();
assert.equal(await held.locator('.cs-links li').count(), 2, 'still named with entry pages off');
await settings.getByRole('switch', { name: 'A page for each entry' }).click();
// Nothing chosen: refused, with nothing typed lost and no link changed.
await settings.getByTestId('schema-save').click();
await settings.getByRole('alert').filter({ hasText: '2 links go to the Projects index' }).waitFor();
assert.deepEqual((await snapshot()).state, linkedState, 'a refused save changes nothing');
assert.equal(await settings.getByLabel('One entry is called').inputValue(), 'Build');
await eventually(async () =>
  assert.equal(
    await held
      .getByRole('switch')
      .first()
      .evaluate((el) => el === document.activeElement),
    true,
    'the choice takes focus'
  )
);
await held.getByRole('switch', { name: 'Point the links at another page' }).click();
assert.equal(await held.getByLabel('Page they open').inputValue(), home.id, 'Home to begin with');
await held.getByRole('switch', { name: 'Take the menu item out' }).click();
assert.deepEqual(await held.locator('.cs-links-then').allInnerTexts(), ['Leaves the menu', 'Will open Home']);
const other = Object.values(linkedState.pages).find((p) => p.id !== home.id && !p.draft);
await held.getByLabel('Page they open').selectOption(other.id);
assert.deepEqual(await held.locator('.cs-links-then').allInnerTexts(), ['Leaves the menu', `Will open ${other.title}`]);
await settings.getByTestId('schema-save').click();
await settings.waitFor({ state: 'detached' });
const turnedOff = (await snapshot()).state;
assert.equal(turnedOff.collections.projects.settings.pages.archive, false);
assert.equal(turnedOff.collections.projects.settings.singularName, 'Build');
assert.match(JSON.stringify(turnedOff.collections.projects.entries.en_clay.body), new RegExp(`"type":"page","target":"${other.id}"`));
assert.equal((await menuOf()).props.links.length, headerMenu.props.links.length - 1);
await win.evaluate(() => window.builder.project.undo());
await eventually(async () => assert.deepEqual((await snapshot()).state, linkedState, 'one undo brings back the index and its links'));

step('Content mode lets the author view the index without offering design actions the project would refuse');
await apply(
  [{ type: 'collection.create', collectionId: 'clients', name: 'Clients', kind: 'structured', pages: { detail: false, archive: false } }],
  'Add an empty collection without fields'
);
const locked = await win.evaluate((key) => window.builder.project.setEditingMode(key, 'content'), (await snapshot()).workspaceKey);
assert.equal(locked.ok, true);
await win.getByRole('button', { name: 'Unlock design editing', exact: true }).first().waitFor();
const content = win.locator('.posts-panel');
// The list is on the project just opened.
await content.getByRole('button', { name: 'Browse collections' }).click();
await content.locator('[data-collection="news"]').waitFor();
assert.equal(await content.getByRole('button', { name: 'Add a collection' }).count(), 0);
await content.locator('[data-collection="clients"]').click();
await win.getByTestId('collection-options-clients').waitFor();
await win.locator('.entry-list-empty').waitFor();
assert.equal(await win.getByTestId('entry-list-add-fields').count(), 0);
assert.doesNotMatch(await win.locator('.entry-list-empty').innerText(), /add (the )?fields/i);
assert.equal(await win.getByTestId('entry-list-connect').count(), 0);
await content.getByRole('button', { name: 'Browse collections' }).click();
await content.locator('[data-collection="news"]').click();
const firstPost = win.locator('.entry-list-empty').getByRole('button', { name: 'Add the first post', exact: true });
await firstPost.waitFor();
assert.equal(await firstPost.isEnabled(), true);
assert.equal(await win.getByRole('button', { name: 'Collection settings', exact: true }).count(), 0);
await win.getByTestId('collection-options-news').click();
await win.getByRole('menuitem', { name: /View collection page/ }).waitFor();
assert.equal(await win.getByRole('menuitem', { name: /Edit (index|entry layout)/ }).count(), 0);
assert.equal(await win.getByRole('menuitem', { name: /Collection settings|Connect external source/ }).count(), 0);
await win.keyboard.press('Escape');
await win.locator('.rail [data-rail="pages"]').click();
await win.locator('.pages-list [data-collection-page="news"]').click();
await win.locator('.preview-pill').waitFor();
await eventually(async () => assert.equal(await frame.locator('html').evaluate(() => location.pathname), '/news/'));

assert.deepEqual(errors, [], 'no errors on the page');
await app.close();
cleanup();
console.log('\ncollection-jumps: ok');
