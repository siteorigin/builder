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
assert.equal(await listing('people').locator('.page-in-menu').count(), 1);
assert.equal(await listing('services').locator('.page-in-menu').count(), 0);
await win.locator('.pages-find input').fill('Lookbook');
await openToolbar();
await win.locator('[role="menu"] [role^="menuitem"]', { hasText: '/services/' }).click();
await onListing('services');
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
assert.match(await current(), /People\s*\/people\/$/);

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

step('Layers and Inspector follow the preview, with no editing controls for the page underneath');
await rail('Layers');
assert.equal(await win.locator('.layers-subject').innerText(), 'People index');
assert.equal(await win.locator('.layers-tree [role="treeitem"]').count(), 0);
await win.locator('.layers-subject').click();
await win.locator('[role="menu"] [role^="menuitem"]', { hasText: '/services/' }).click();
await onListing('services');
await rail('Inspector');
const inspector = win.locator('.panel-body.insp');
await inspector.getByRole('button', { name: 'Edit index design' }).waitFor();
assert.match(await inspector.innerText(), /Collection page at \/services\//);
assert.equal(await inspector.locator('[data-seo-field="pageTitle"]').count(), 0);
await listing('people').click();
await onListing('people');
assert.equal((await snapshot()).revision, revision, 'navigation never writes to the site');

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

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\npage-switchers: passed');
