// Same-title pages (#180): two pages titled Portfolio, at /lookbook/ and /portfolio-archive/, are told apart by
// their address in the toolbar's page menu and in the command menu; the command menu finds a page by its address;
// both follow a rename; and choosing either one with the keyboard opens the page shown.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('page-switchers');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Studio Pages', parentDir: join(WORK, 'sites'), starter: 'business' });

const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const apply = (operations, label) =>
  win.evaluate(([o, l]) => window.builder.project.apply({ operations: o }, { label: l }), [operations, label]);

step('two pages with the same title');
const s0 = await snapshot();
const [, first, second] = s0.state.site.pageOrder;
assert.ok((await apply([{ type: 'page.update', pageId: first, title: 'Portfolio', route: '/lookbook/' }], 'Rename')).ok);
assert.ok((await apply([{ type: 'page.update', pageId: second, title: 'Portfolio', route: '/portfolio-archive/' }], 'Rename')).ok);
// A page nested under one of them, so an exact address has a longer one containing it.
assert.ok((await apply([{ type: 'page.create', title: 'Team', route: '/lookbook/team/', layoutId: 'intro' }], 'Add')).ok);

const openToolbar = async () => {
  await win.locator('.toolbar-page').click();
  await win.locator('[role="menu"]').waitFor();
};
const menuNames = async () =>
  (await win.locator('[role="menu"] [role^="menuitem"]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
const openCmdk = async (q) => {
  await win.keyboard.press(`${MOD}+K`);
  await win.locator('.cmdk').waitFor();
  if (q) await win.keyboard.type(q);
  await win.locator('.cmdk [role="listbox"][aria-busy="false"]').waitFor();
};
const closeCmdk = async () => {
  await win
    .locator('.overlay-backdrop.light')
    .filter({ has: win.getByRole('dialog', { name: 'Command menu' }) })
    .click({ position: { x: 4, y: 4 } });
  await win.locator('.cmdk').waitFor({ state: 'detached' });
};
const options = async () =>
  (await win.locator('.cmdk [role="option"]').evaluateAll((els) => els.map((e) => ({ name: e.innerText })))).map((o) => ({
    name: o.name.replace(/\s+/g, ' ').trim()
  }));

step('toolbar page menu shows each address');
await openToolbar();
let names = await menuNames();
assert.ok(
  names.some((n) => /^Portfolio\s*\/lookbook\/$/.test(n)),
  `lookbook is listed with its address: ${names.join(' | ')}`
);
assert.ok(
  names.some((n) => /^Portfolio\s*\/portfolio-archive\/$/.test(n)),
  'the archive is listed with its address'
);
await win.keyboard.press('Escape');
await win.locator('[role="menu"]').waitFor({ state: 'detached' });

step('command menu shows and searches by address');
await openCmdk('portfolio');
let opts = await options();
assert.deepEqual(
  opts
    .filter((o) => o.name.startsWith('Go to Portfolio'))
    .map((o) => o.name)
    .sort(),
  ['Go to Portfolio /lookbook/', 'Go to Portfolio /portfolio-archive/']
);
assert.equal(
  await win
    .getByRole('group', { name: 'Pages' })
    .getByRole('option', { name: /Go to Portfolio/ })
    .count(),
  2,
  'both pages are listed under Pages'
);
await closeCmdk();
await openCmdk('/lookbook/');
opts = await options();
assert.deepEqual(
  opts.map((o) => o.name),
  ['Go to Portfolio /lookbook/'],
  'the address finds exactly that page, not the page nested under it'
);

step('keyboard choice opens the page shown');
await win.keyboard.press('Enter');
await win.locator('.cmdk').waitFor({ state: 'detached' });
await eventually(async () => assert.match(await win.locator('.toolbar-page').innerText(), /Portfolio/));
const current = async () => {
  await openToolbar();
  const checked = await win.locator('[role="menu"] [role="menuitemradio"][aria-checked="true"]').innerText();
  await win.keyboard.press('Escape');
  await win.locator('[role="menu"]').waitFor({ state: 'detached' });
  return checked.replace(/\s+/g, ' ').trim();
};
assert.match(await current(), /\/lookbook\/$/, 'the lookbook page is open');
await openCmdk('/portfolio-archive/');
await win.keyboard.press('Enter');
await win.locator('.cmdk').waitFor({ state: 'detached' });
await eventually(async () => assert.match(await current(), /\/portfolio-archive\/$/, 'the archive page is open'));

step('keyboard choice from the toolbar menu opens the page shown');
await openToolbar();
await win.locator('[role="menu"] [role^="menuitem"]', { hasText: /\/lookbook\/$/ }).focus();
await win.keyboard.press('Enter');
await win.locator('[role="menu"]').waitFor({ state: 'detached' });
await eventually(async () => assert.match(await current(), /\/lookbook\/$/, 'the lookbook page is open'));

step('both menus follow a rename');
assert.ok((await apply([{ type: 'page.update', pageId: first, title: 'Lookbook', route: '/looks/' }], 'Rename')).ok);
await openToolbar();
names = await menuNames();
assert.ok(
  names.some((n) => /^Lookbook\s*\/looks\/$/.test(n)),
  `the toolbar shows the new title and address: ${names.join(' | ')}`
);
await win.keyboard.press('Escape');
await win.locator('[role="menu"]').waitFor({ state: 'detached' });
await openCmdk('/looks/');
assert.deepEqual(
  (await options()).map((o) => o.name),
  ['Go to Lookbook /looks/']
);
await closeCmdk();

step('a partial command name leads with the command, not a search of the content');
await openCmdk('proj health');
assert.match((await options())[0].name, /^Project health/, 'Enter runs the command that matched');
await win.keyboard.press('Escape');

step('command searches for visible actions land on the action, even when import formats match the same words');
const runCommand = async (query, expected) => {
  await openCmdk(query);
  assert.match((await options())[0].name, expected);
  await win.keyboard.press('Enter');
  await win.locator('.cmdk').waitFor({ state: 'detached' });
};
const closeDialog = async (name) => {
  const dialog = win.getByRole('dialog', { name, exact: true });
  await dialog.waitFor();
  await win.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
};
await runCommand('Export files', /Export files/);
await win.getByRole('tab', { name: 'Export files', selected: true }).waitFor();
await closeDialog('Publish your website');
await runCommand('Review before publishing', /^Project health/);
await closeDialog('Project health');
await runCommand('Before you publish', /^Project health/);
await closeDialog('Project health');
await runCommand('Restore version', /^Version history/);
await win.getByRole('tab', { name: 'Saved versions', selected: true }).waitFor();
await closeDialog('History');
await runCommand('backup', /^Backups/);
await win.locator('#project-backup-choose:focus').waitFor();
await win.locator('.site-settings-view').getByRole('button', { name: 'Close' }).click();
await win.locator('.site-settings-view').waitFor({ state: 'hidden' });

step('a component placement and a page choice both uncover the destination while Components stays open');
await win.locator('.rail [aria-label="Components"]').click();
const hero = win.locator('.cmp-card[data-key="def:foundation.hero.split"]');
const componentPreview = win.getByTestId('component-preview');
await hero.click();
await componentPreview.waitFor();
await win.getByRole('group', { name: 'Where Split hero is used' }).getByRole('button', { name: 'Home' }).click();
await eventually(async () => {
  assert.match(await win.locator('.toolbar-page').innerText(), /Home/);
  assert.equal(await componentPreview.count(), 0, 'View on page uncovers the actual placement');
  assert.equal(await win.locator('.canvas-scroll').getAttribute('inert'), null);
  assert.match(await win.locator('.panel-body.insp').innerText(), /Split hero/);
});
await hero.click();
await componentPreview.waitFor();
await openToolbar();
await win.locator('[role="menu"] [role^="menuitem"]', { hasText: 'Lookbook' }).click();
await eventually(async () => {
  assert.match(await win.locator('.toolbar-page').innerText(), /Lookbook/);
  assert.equal(await componentPreview.count(), 0);
  assert.equal(await frame.locator('html').evaluate(() => location.pathname), '/looks/');
});

step('collection pages are destinations in Pages and the switchers, even with a filter left in Pages');
const added = await apply(
  [
    { type: 'collection.create', collectionId: 'people', name: 'People', kind: 'structured', route: '/people/', addToNavigation: true },
    { type: 'entry.create', collectionId: 'people', entryId: 'en_person', title: 'Hannah Wells', draft: false },
    { type: 'collection.create', collectionId: 'services', name: 'Services', route: '/services/', archiveTemplate: 'start' },
    { type: 'collection.create', collectionId: 'cases', name: 'Case studies', route: '/cases/', pages: { detail: true, archive: false } },
    { type: 'collection.create', collectionId: 'clients', name: 'Clients', pages: { detail: false, archive: false } }
  ],
  'Add the team and services'
);
assert.ok(added.ok, added.error?.message);
const revision = (await snapshot()).revision;
const rail = async (name) => {
  const button = win.locator(`.rail [aria-label="${name}"]`);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
};
const listing = (id) => win.locator(`.pages-list [data-collection-page="${id}"]`);
const onListing = (id) =>
  eventually(async () => {
    assert.equal(await frame.locator('html').evaluate(() => location.pathname), `/${id}/`);
    assert.equal(await listing(id).getAttribute('aria-selected'), 'true');
    assert.ok(await listing(id).isVisible());
  }, 30000);
await rail('Pages');
await listing('people').waitFor();
assert.equal(await win.locator('.pages-list [data-collection-page]').count(), 2);
// At narrow widths the marker moves from the title to the line below it.
assert.equal(await listing('people').locator('.page-in-menu:visible').count(), 1);
assert.equal(await listing('services').locator('.page-in-menu').count(), 0);
await win.locator('.pages-find input').fill('Lookbook');
await openToolbar();
await win.locator('[role="menu"] [role^="menuitem"]', { hasText: '/services/' }).click();
await onListing('services');
const assertEditing = async () => {
  assert.equal(await win.locator('.preview-pill').count(), 0, 'choosing a collection page stays in Edit');
  await frame.locator('html[data-so-editing]').waitFor({ state: 'attached' });
  await win.getByTestId('template-strip').waitFor();
};
await assertEditing();
assert.match(await current(), /Services\s*\/services\/$/);
await openCmdk('people');
opts = await options();
assert.ok(
  opts.some((o) => o.name.includes('Manage entries')),
  'searching by name also offers the Content list'
);
await closeCmdk();
await openCmdk('/people/');
opts = await options();
assert.equal(opts.length, 1);
assert.match(opts[0].name, /Go to People.*Collection page/);
await win.keyboard.press('Enter');
await onListing('people');
await assertEditing();
const inspector = win.locator('.panel-body.insp');
const design = inspector.getByRole('button', { name: 'Design index', exact: true });
await design.waitFor();
await inspector.getByTestId('index-layout-people').waitFor();
assert.match(await current(), /People\s*\/people\/$/);

await runCommand('Edit Services index', /Go to Services/);
await onListing('services');
await assertEditing();
await runCommand('Edit People index', /Go to People/);
await onListing('people');

step('clicking the collection name or icon goes straight to the next listing, with no flash of the page underneath');
const card = (id) => win.locator('.pages-collection').filter({ has: win.getByTestId(`edit-layout-${id}`) });
// Inspect each change, including ones too short for an assertion at the final address to catch.
await win.evaluate(() => {
  const selected = () => document.querySelector('.pages-list [aria-selected="true"]')?.dataset.row;
  const seen = [selected()];
  const observer = new MutationObserver(() => {
    if (selected() !== seen.at(-1)) seen.push(selected());
  });
  observer.observe(document.querySelector('.pages-list'), { subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
  window.finishListingTrace = () => {
    observer.disconnect();
    return seen;
  };
});
const servicesTitle = card('services').locator('.pages-collection-name');
await servicesTitle.evaluate((el) => el.scrollIntoView({ block: 'center' }));
const servicesPosition = () => servicesTitle.evaluate((el) => el.getBoundingClientRect().top);
const besideCollections = await servicesPosition();
await servicesTitle.click();
await onListing('services');
assert.equal(await servicesPosition(), besideCollections, 'the sidebar stays beside the collection that was clicked');
assert.equal(await listing('services').getAttribute('aria-current'), 'page', 'the page list marks the listing');
assert.equal(await card('services').locator('[aria-current]').count(), 0, 'Collections does not mark it a second time');
await card('people').locator('.pages-collection-glyph').click();
await onListing('people');
assert.deepEqual(await win.evaluate(() => window.finishListingTrace()), ['index:people', 'index:services', 'index:people']);

step('Preview and Back to editing keep the ready-made index on screen');
await win.getByRole('radio', { name: 'Preview', exact: true }).click();
await win.getByRole('button', { name: 'Back to editing' }).click();
await onListing('people');
await assertEditing();
await design.waitFor();

step('Layers and Inspector follow the listing, with no editing controls for the page underneath');
await rail('Layers');
assert.equal(await win.locator('.layers-subject').innerText(), 'People index');
assert.equal(await win.locator('.layers-tree [role="treeitem"]').count(), 0);
await win.locator('.layers-subject').click();
await win.locator('[role="menu"] [role^="menuitem"]', { hasText: '/services/' }).click();
await onListing('services');
await assertEditing();
assert.match(await inspector.innerText(), /Services index layout/);
assert.equal(await inspector.locator('[data-seo-field="pageTitle"]').count(), 0);
await rail('Layers');
await win.locator('.layers-tree [role="treeitem"]').first().waitFor();
assert.match(await win.locator('#editor-sidebar').innerText(), /Layout of the index/);

step('View page still explicitly previews a listing, with a way to edit its existing design');
await rail('Pages');
await listing('people').click();
await onListing('people');
await listing('services').getByRole('button', { name: 'Services collection page options' }).click();
await win.getByRole('menuitem', { name: /View page/ }).click();
await onListing('services');
await win.locator('.preview-pill').waitFor();
await rail('Inspector');
await inspector.getByRole('button', { name: 'Edit index design' }).waitFor();
assert.match(await inspector.innerText(), /Collection page at \/services\//);
assert.equal(await inspector.locator('[data-seo-field="pageTitle"]').count(), 0);
// A temporary preview of another listing must come back to the index we were editing, not the previous ordinary page.
await win.getByRole('button', { name: 'Back to editing' }).click();
await onListing('people');
await assertEditing();
assert.equal((await snapshot()).revision, revision, 'navigation never writes to the site');

step('Design index explicitly starts an editable layout, and Undo returns to the same ready-made index');
await assertEditing();
await design.click();
await eventually(async () => assert.ok((await snapshot()).state.collections.people.settings.archiveTemplate));
await win.locator('.layers-tree [role="treeitem"]').first().waitFor();
assert.match(await win.locator('#editor-sidebar').innerText(), /Layout of the index/);
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.equal((await snapshot()).state.collections.people.settings.archiveTemplate, undefined));
await design.waitFor();
await assertEditing();
assert.equal(await frame.locator('html').evaluate(() => location.pathname), '/people/');

step('Content links both ways, saving an entry before showing the updated listing');
await inspector.getByRole('button', { name: 'Manage entries' }).click();
await win.locator('.entry-list').getByText('Hannah Wells').click();
await win.locator('.post-writer-holder .post-title-input').fill('Hannah Wells-Price');
await win.getByTestId('collection-options-people').click();
await win.getByRole('menuitem', { name: /View collection page/ }).click();
await onListing('people');
assert.equal((await snapshot()).state.collections.people.entries.en_person.title, 'Hannah Wells-Price');
await frame.getByText('Hannah Wells-Price').first().waitFor({ timeout: 30000 });
await rail('Content');
await win.getByRole('button', { name: 'Browse collections' }).click();
const browse = win.locator('.content-collections');
assert.equal(await browse.locator('.content-collection-view').count(), 2);
await browse.getByRole('button', { name: 'View Services page' }).click();
await onListing('services');
await listing('people').getByRole('button', { name: 'People collection page options' }).click();
await win.getByRole('menuitem', { name: /Manage entries/ }).click();
await win.locator('.entry-list').getByRole('button', { name: 'View page for People' }).click();
await onListing('people');

step('Content can edit the index directly after saving a post, without changing its layout');
await rail('Content');
await win.locator('.entry-list').getByText('Hannah Wells-Price').click();
await win.locator('.post-writer-holder .post-title-input').fill('Hannah Price');
await win.getByTestId('collection-options-people').click();
await win.getByRole('menuitem', { name: /^Edit index/ }).click();
await onListing('people');
await assertEditing();
await design.waitFor();
assert.equal((await snapshot()).state.collections.people.entries.en_person.title, 'Hannah Price');

step('a ready-made index opens in the editor from SEO, with its preset editable in place');
await rail('SEO');
await win.locator('#editor-sidebar .seo-open').filter({ hasText: 'People' }).first().click();
await win.locator('.seo-edit', { hasText: 'Open in editor' }).click();
await onListing('people');
await assertEditing();
await inspector.getByTestId('index-layout-people').selectOption('grid');
await eventually(async () => assert.equal((await snapshot()).state.collections.people.settings.archivePreset?.layout, 'grid'));
assert.equal((await snapshot()).state.collections.people.settings.archiveTemplate, undefined);
await onListing('people');
await assertEditing();

step('editing the shared header menu keeps the selected index beneath it');
await runCommand('Edit header menu', /^Edit header menu/);
await inspector.locator('[data-list="links"]').waitFor();
assert.equal(await frame.locator('html').evaluate(() => location.pathname), '/people/');
assert.equal(await listing('people').getAttribute('aria-selected'), 'true');

step('an empty custom index can be edited from Layers and stays selected after Preview');
await listing('services').click();
await onListing('services');
await assertEditing();
assert.match(await inspector.innerText(), /no published entries/i);
await rail('Layers');
const listLayer = win.locator('.layers-tree [data-owner="archive:services"][data-name="Entries"]');
await listLayer.click();
await win.keyboard.press('F2');
const rename = win.getByRole('textbox', { name: 'Rename Entries' });
await rename.fill('Service cards');
await rename.press('Enter');
await eventually(async () => {
  const design = (await snapshot()).state.collections.services.settings.archiveTemplate;
  assert.equal(design.nodes[design.rootIds[0]].name, 'Service cards');
});
await win.getByRole('radio', { name: 'Preview', exact: true }).click();
await win.getByRole('button', { name: 'Back to editing' }).click();
await assertEditing();
await win.locator('.layers-tree [data-owner="archive:services"][data-name="Service cards"]').waitFor();
await rail('Pages');
await onListing('services');

step('the page row opens settings for its index or the custom design for another index');
const afterEdits = (await snapshot()).revision;
await listing('people').getByRole('button', { name: 'People collection page options' }).click();
await win.getByRole('menuitem', { name: /Index settings/ }).click();
const fields = card('people').getByTestId('index-layout-people');
await fields.waitFor();
assert.equal(await fields.inputValue(), 'grid', 'the settings show the preset chosen in the Inspector');
await listing('people').click();
await onListing('people');
await listing('services').getByRole('button', { name: 'Services collection page options' }).click();
await win.getByRole('menuitem', { name: /Edit index design/ }).click();
await assertEditing();
await win.locator('.layers-tree [data-owner="archive:services"][data-name="Service cards"]').waitFor();
assert.equal(await frame.locator('html').evaluate(() => location.pathname), '/services/');
assert.equal((await snapshot()).revision, afterEdits, 'neither action creates or changes a design');

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\npage-switchers: passed');
