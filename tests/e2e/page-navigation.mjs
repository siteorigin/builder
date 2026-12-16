// Page titles, the labels visitors read, and the menu's order (#28). A page added as Lookbook with "Add to header menu"
// and renamed Portfolio from Pages offers its heading and header link, which still say Lookbook, and updates both in
// one undo step while the address stays /lookbook/. A rename from the inspector offers the same, and a label the
// author changed is left out. A rename committed on the way to Site settings waits there out of sight and is offered
// back in the page editor (#4085). Moving a page in Pages leaves the header menu's order alone and says so, with a way to
// match it that keeps an external link in its place and adds no page that is not in the menu.
// The footer's links take the header menu's top-level links in one step from the inspector, and Undo gives them back.
// The menu then follows the page order (#749): chosen from the order note, after its lists are shown (Cancel keeps its
// own order), the Inspector shows the choice and offers no move of its own, and a move in Pages moves the menu with it
// in one undo step.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, createProject, eventually, launch, scratch, step, showRightPanel } from './harness.mjs';

const { WORK, cleanup } = scratch('page-navigation');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business' });

const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const apply = (operations, label) =>
  win.evaluate(([o, l]) => window.builder.project.apply({ operations: o }, { label: l }), [operations, label]);
const pageRow = (title) => win.locator('.side-panel-view:not([hidden]) .pages-list [data-page]', { hasText: title }).first();
/** The header menu as visitors read it, in the canvas. */
const menu = async () => (await frame.locator('#so-site-nav ul a').allInnerTexts()).map((t) => t.trim());
const heading = async () => (await frame.locator('main h1').first().innerText()).trim();
const offer = win.locator('.toast.rename-offer');
const pageMenu = async (title, item) => {
  await pageRow(title).click({ button: 'right' });
  await win.locator('[role="menu"]').waitFor();
  await win.getByRole('menuitem', { name: item }).click();
};
const pageByTitle = async (title) => Object.values((await snapshot()).state.pages).find((p) => p.title === title);
/** The labels of the header's or footer's links to a page, as saved. */
const shellLabels = async (part, pageId) => {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    if (v.link?.target === pageId && typeof v.label === 'string') out.push(v.label);
    Object.values(v).forEach(walk);
  };
  walk((await snapshot()).state.site.shell[part]);
  return out;
};

step('add Lookbook from Pages with Add to header menu checked');
await win.locator('.pages-head-add').click();
await win.locator('#pages-add-form input[aria-label="New page title"]').fill('Lookbook');
assert.equal(await win.getByRole('checkbox', { name: 'Header menu', exact: true }).isChecked(), true, 'Header menu starts checked');
await win.locator('#pages-add-form').getByRole('button', { name: 'Add page' }).click();
await pageRow('Lookbook').waitFor();
await eventually(async () => {
  const title = await heading();
  assert.equal(title, 'Lookbook', `the new page is open with its heading: ${(await frame.locator('body').innerText()).slice(0, 500)}`);
}, 60000);
await eventually(async () => assert.deepEqual(await menu(), ['Home', 'About', 'Contact', 'Lookbook']), 30000);

step('rename it Portfolio from Pages: the heading and header link are offered');
await pageMenu('Lookbook', 'Rename');
await win.locator('input.pages-rename').fill('Portfolio');
await win.locator('input.pages-rename').press('Enter');
await offer.waitFor();
assert.match(await offer.innerText(), /Update labels to “Portfolio”\?/);
assert.match(await offer.innerText(), /The page was renamed, but these still say “Lookbook”/);
assert.match(await offer.innerText(), /The address stays \/lookbook\//);
const heading1 = offer.getByRole('checkbox', { name: 'Page introduction heading' });
const headerLink = offer.getByRole('checkbox', { name: 'Header menu link' });
// The page joined the footer's links too when it was added (#1882).
const footerLink = offer.getByRole('checkbox', { name: 'Footer link' });
assert.equal(await heading1.isChecked(), true);
assert.equal(await headerLink.isChecked(), true);
assert.equal(await footerLink.isChecked(), true);
assert.equal(await offer.getByRole('checkbox').count(), 3, 'only the labels that still say Lookbook are offered');
// Nothing changes until the author answers.
assert.equal(await heading(), 'Lookbook');
assert.equal((await menu())[3], 'Lookbook');
assert.equal(await win.evaluate(() => document.activeElement?.closest('.toast') ?? null), null, 'the offer takes no focus');

step('F6 reaches the offer as a stop of its own, on its expected answer, and moves on from it (#4150)');
const focusedIn = () =>
  win.evaluate(() => {
    const el = document.activeElement;
    return el?.closest('.toast.rename-offer') ? `offer:${el.textContent}` : el?.closest('.toolbar') ? 'toolbar' : (el?.tagName ?? '');
  });
let presses = 0;
while (!(await focusedIn()).startsWith('offer:') && presses < 8) {
  await win.keyboard.press('F6');
  presses++;
}
assert.equal(await focusedIn(), 'offer:Update 3 labels', `F6 lands on the offer's answer within the cycle (${presses} presses)`);
await win.keyboard.press('F6');
assert.equal(await focusedIn(), 'toolbar', 'F6 moves on from the offer to the toolbar');
await win.keyboard.press('Shift+F6');
assert.equal(await focusedIn(), 'offer:Update 3 labels', 'Shift+F6 comes back to it');

step('update all three from the keyboard: the heading and menu links follow, the address stays, focus goes back');
await win.keyboard.press('Enter');
await offer.waitFor({ state: 'detached' });
await eventually(async () => assert.equal(await focusedIn(), 'toolbar', 'focus goes back where it came into the offer from'), 10000);
await eventually(async () => assert.equal(await heading(), 'Portfolio'), 30000);
await eventually(async () => assert.deepEqual(await menu(), ['Home', 'About', 'Contact', 'Portfolio']), 30000);
const portfolio = await pageByTitle('Portfolio');
assert.equal(portfolio.route, '/lookbook/', 'the address is unchanged');

step('undo takes the labels back first, then the rename');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await menu(), ['Home', 'About', 'Contact', 'Lookbook']), 30000);
await eventually(async () => assert.equal(await heading(), 'Lookbook'), 30000);
assert.equal((await snapshot()).state.pages[portfolio.id].title, 'Portfolio', 'the first undo leaves the new title');
// The labels say Lookbook again under the title Portfolio, but the author has answered: the offer does not come back.
assert.equal(await offer.count(), 0, 'an answered offer does not come back');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () =>
  assert.equal((await snapshot()).state.pages[portfolio.id].title, 'Lookbook', 'the second undo takes the rename back')
);

step('renamed from the inspector on the way to Site settings, the offer waits for the page editor (#4085)');
await pageRow('Lookbook').click();
await showRightPanel(win, 'inspect');
const titleField = win.locator('#dock-panel-inspect').getByRole('textbox', { name: 'Title', exact: true });
await titleField.fill('Showcase');
// Leaving the field for Site settings commits the rename as the workspace opens.
await win.locator('.rail [data-rail="site"]').click();
const siteSettings = win.locator('.site-settings-view');
await siteSettings.waitFor();
const showcase = await eventually(async () => {
  const p = await pageByTitle('Showcase');
  assert.ok(p, 'the rename is saved');
  return p;
}, 30000);
// The editor has the rename too (its Undo names it) before the card is looked for.
await win.locator('[aria-label="Undo Rename page Lookbook to Showcase"]').first().waitFor({ state: 'attached' });
assert.equal(await offer.count(), 0, 'the offer is out of sight in Site settings');
await siteSettings.getByRole('button', { name: 'Close' }).click();
await siteSettings.waitFor({ state: 'hidden' });
await offer.waitFor();
assert.match(await offer.innerText(), /Update labels to “Showcase”\?/);
assert.equal(await offer.getByRole('checkbox').count(), 3, 'back in the page editor, every label that still says Lookbook');
await offer.getByRole('button', { name: 'Update 3 labels' }).click();
await offer.waitFor({ state: 'detached' });
await eventually(async () => assert.equal(await heading(), 'Showcase'), 30000);
await eventually(async () => assert.deepEqual(await menu(), ['Home', 'About', 'Contact', 'Showcase']), 30000);
assert.deepEqual(await shellLabels('footer', showcase.id), ['Showcase'], 'the footer link follows');
// Undo takes the labels back, then the rename, for the steps that follow.
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await menu(), ['Home', 'About', 'Contact', 'Lookbook']), 30000);
assert.deepEqual(await shellLabels('footer', showcase.id), ['Lookbook'], 'the first undo takes the footer link back too');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.ok(await pageByTitle('Lookbook'), 'the second undo takes the rename back'), 30000);

step('rename from the inspector, choosing only the heading');
await pageRow('Lookbook').click();
await showRightPanel(win, 'inspect');
await titleField.fill('Gallery');
// Leaving the field for the next control commits the rename, and focus stays where the author put it.
await titleField.press('Tab');
await offer.waitFor();
assert.equal(
  await win.evaluate(() => document.activeElement?.getAttribute('aria-label')),
  'About Address',
  'focus moved to the address explanation'
);
await offer.getByRole('checkbox', { name: 'Header menu link' }).uncheck();
await offer.getByRole('checkbox', { name: 'Footer link' }).uncheck();
await offer.getByRole('button', { name: 'Update label' }).click();
await offer.waitFor({ state: 'detached' });
await eventually(async () => assert.equal(await heading(), 'Gallery'), 30000);
assert.deepEqual(await menu(), ['Home', 'About', 'Contact', 'Lookbook'], 'the header link the author left out keeps its label');

step('a label the author changed is not offered, and Keep leaves the rest');
await pageRow('Gallery').click();
await pageRow('Gallery').press('F2');
await win.locator('input.pages-rename').fill('Works');
await win.locator('input.pages-rename').press('Enter');
await offer.waitFor();
// The header still says Lookbook, which is no longer the page's generated name: it is the author's.
assert.equal(await offer.getByRole('checkbox').count(), 1);
assert.equal(await offer.getByRole('checkbox', { name: 'Page introduction heading' }).count(), 1);
await offer.getByRole('button', { name: 'Keep as they are' }).click();
await offer.waitFor({ state: 'detached' });
assert.equal(await heading(), 'Gallery');

step('a site with an external link and a page outside the menu');
const s1 = await snapshot();
const header = s1.state.site.shell.header.rootIds[0];
assert.ok(
  (
    await apply(
      [
        {
          type: 'instance.listInsert',
          owner: { kind: 'shell', id: 'header' },
          nodeId: header,
          prop: 'links',
          index: 3,
          item: { label: 'Shop', link: { type: 'url', target: 'https://shop.example.com' } }
        }
      ],
      'Add shop link'
    )
  ).ok
);
assert.ok((await apply([{ type: 'page.create', title: 'Notes', layoutId: 'intro' }], 'Add page Notes')).ok);
await pageRow('Notes').waitFor();
await eventually(async () => assert.deepEqual(await menu(), ['Home', 'About', 'Contact', 'Shop', 'Lookbook']), 30000);

step('moving a page in the menu says the menu kept its order');
await pageMenu('Works', 'Move up');
const note = win.locator('.pages-order-note');
await note.waitFor();
const pagesOrder = async () => (await snapshot()).state.site.pageOrder.map((id) => s1.state.pages[id]?.title ?? 'Notes');
assert.deepEqual(await pagesOrder(), ['Home', 'About', 'Works', 'Contact', 'Notes']);
assert.match(await note.innerText(), /Moved in Pages only/);
assert.match(await note.innerText(), /Home, About, Contact, Shop and Lookbook/);
assert.deepEqual(await menu(), ['Home', 'About', 'Contact', 'Shop', 'Lookbook'], 'the menu is unchanged by the move');

step('match the header menu: page links follow Pages, the external link stays, Notes stays out');
await note.getByRole('button', { name: 'Match header menu' }).click();
await note.waitFor({ state: 'detached' });
await eventually(async () => assert.deepEqual(await menu(), ['Home', 'About', 'Lookbook', 'Shop', 'Contact']), 30000);
assert.deepEqual(await pagesOrder(), ['Home', 'About', 'Works', 'Contact', 'Notes'], 'Pages is unchanged');

step('the Undo beside it takes the menu back, leaving Pages as moved');
await win.locator('.toast', { hasText: 'The header menu now lists' }).getByRole('button', { name: 'Undo' }).click();
await eventually(async () => assert.deepEqual(await menu(), ['Home', 'About', 'Contact', 'Shop', 'Lookbook']), 30000);
assert.deepEqual(await pagesOrder(), ['Home', 'About', 'Works', 'Contact', 'Notes']);

step('moving a menu page back into the menu’s order says the menu already agrees');
await pageMenu('Works', 'Move down');
await win.locator('.toast', { hasText: 'already lists these pages this way' }).waitFor();
assert.deepEqual(await pagesOrder(), ['Home', 'About', 'Contact', 'Works', 'Notes']);
assert.equal(await note.count(), 0, 'nothing to match');

step('moving a page outside the menu says the menu is unchanged');
await pageMenu('Notes', 'Move up');
await win.locator('.toast', { hasText: 'isn’t in the header menu' }).waitFor();
assert.equal(await note.count(), 0, 'no menu order to offer for a page outside the menu');

step('Copy from header menu fills the footer’s links with the header’s top-level links, and Undo brings its own back (#575)');
/** The footer's Explore links as visitors read them, in the canvas. */
const footerLinks = async () =>
  (await frame.locator('footer:not(main footer) nav').first().locator('a').allInnerTexts()).map((t) => t.trim());
/** The shared header's and footer's stored links: label and destination of each top-level one, and every row's ID. */
const stored = async () => {
  const st = (await snapshot()).state;
  const rows = (part) => st.site.shell[part].nodes[st.site.shell[part].rootIds[0]].props.links;
  const shown = (part) =>
    rows(part)
      .filter((l, i) => !(i > 0 && l.sub))
      .map((l) => [l.label, JSON.stringify(l.link)]);
  return { header: shown('header'), footer: shown('footer'), footerIds: rows('footer').map((l) => l.id) };
};
const footerOwn = await footerLinks();
const headerNow = await menu();
const before = await stored();
assert.notDeepEqual(before.footer, before.header, 'the footer starts with links of its own');
// The canvas is scaled to fit beside the panels, so the footer is selected with a click on its site name.
await frame.locator('footer:not(main footer) p').first().dispatchEvent('click');
await showRightPanel(win, 'inspect');
const footerList = win.locator('#dock-panel-inspect [data-list="links"]');
const copy = footerList.getByRole('button', { name: 'Copy from header menu' });
await copy.waitFor({ timeout: 10000 });
// Offered for the footer's links only, not for its contact links.
assert.equal(
  await win.locator('#dock-panel-inspect [data-list="contact"]').getByRole('button', { name: 'Copy from header menu' }).count(),
  0
);
assert.match(
  await footerList.locator('.insp-note', { hasText: 'Replaces' }).innerText(),
  new RegExp(`Replaces the ${footerOwn.length} links here`)
);
await copy.click();
await eventually(async () => {
  const now = await stored();
  assert.deepEqual(now.footer, now.header, 'each footer link has its header link’s label and destination');
});
await win.locator('.toast', { hasText: 'The footer now lists' }).getByRole('button', { name: 'Undo' }).waitFor();
await eventually(async () => {
  assert.equal(await copy.getAttribute('aria-disabled'), 'true', 'nothing more to copy');
  assert.equal(await footerList.locator('.insp-note', { hasText: 'already match the header menu' }).count(), 1);
});
await eventually(async () => assert.deepEqual(await footerLinks(), headerNow), 30000);
// Undo from the keyboard: the focus is on the button, not in a field.
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await stored(), before, 'Undo brings back the footer’s own rows, destinations and IDs'));
await eventually(async () => assert.deepEqual(await footerLinks(), footerOwn), 30000);
assert.deepEqual(await menu(), headerNow, 'the header menu is unchanged');

step('Always follow page order, from the order note: the menu’s lists are shown first, and Cancel keeps its own order (#749)');
const following = async () => (await snapshot()).state.site.headerMenuOrder === 'follow';
const byTitle = async (titles) => {
  const st = (await snapshot()).state;
  return titles.map((t) => st.site.pageOrder.find((id) => st.pages[id].title === t));
};
assert.ok(
  (await apply([{ type: 'page.reorder', pageIds: await byTitle(['Home', 'About', 'Contact', 'Works', 'Notes']) }], 'Reorder pages')).ok
);
await pageMenu('Works', 'Move up');
await note.waitFor();
assert.deepEqual(await menu(), ['Home', 'About', 'Contact', 'Shop', 'Lookbook']);
const followButton = note.getByRole('button', { name: 'Always follow page order' });
await followButton.click();
const ask = win.getByRole('dialog', { name: 'Make the header menu follow the page order?' });
await ask.waitFor();
assert.deepEqual(await ask.getByRole('list', { name: 'Current order' }).getByRole('listitem').allInnerTexts(), [
  'Home',
  'About',
  'Contact',
  'Shop',
  'Lookbook'
]);
assert.deepEqual(await ask.getByRole('list', { name: 'New order' }).getByRole('listitem').allInnerTexts(), [
  'Home',
  'About',
  'Lookbook',
  'Shop',
  'Contact'
]);
await ask.getByRole('button', { name: 'Keep own order' }).click();
await ask.waitFor({ state: 'detached' });
assert.equal(await following(), false, 'Cancel keeps the menu’s own order');
assert.deepEqual(await menu(), ['Home', 'About', 'Contact', 'Shop', 'Lookbook']);
await note.waitFor();

step('confirmed, the menu follows Pages at once, and the note goes');
await followButton.click();
await ask.getByRole('button', { name: 'Follow page order' }).click();
await ask.waitFor({ state: 'detached' });
await eventually(async () => assert.deepEqual(await menu(), ['Home', 'About', 'Lookbook', 'Shop', 'Contact']), 30000);
assert.equal(await following(), true, 'the setting is saved with the site');
await note.waitFor({ state: 'detached' });

step('the header menu’s Inspector shows the choice, and its links offer no move of their own');
await win.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
await win.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill('edit header menu');
await win.getByRole('option', { name: /Edit header menu/ }).click();
const headerList = win.locator('#dock-panel-inspect [data-list="links"]');
const order = headerList.getByRole('combobox', { name: 'Order' });
await order.waitFor({ timeout: 10000 });
await eventually(async () =>
  assert.ok(
    await headerList.evaluate(
      (list) => !!document.activeElement?.matches('.list-editor-head .title') && list.contains(document.activeElement)
    ),
    'focus lands on the first of the menu’s links'
  )
);
assert.equal(await order.inputValue(), 'follow');
assert.equal(
  await headerList.getByRole('button', { name: /^Move .+ (up|down)$/ }).count(),
  0,
  'links have no manual move controls while the menu follows Pages'
);
assert.match(await headerList.innerText(), /stay in their submenus\. Other links stay in place\. To move links yourself, choose Own order/);

step('moving a page in Pages moves the menu with it, with no note, and one Undo takes both back');
await pageMenu('Contact', 'Move up');
await eventually(async () => assert.deepEqual(await pagesOrder(), ['Home', 'About', 'Contact', 'Works', 'Notes']), 30000);
await eventually(async () => assert.deepEqual(await menu(), ['Home', 'About', 'Contact', 'Shop', 'Lookbook']), 30000);
assert.equal(await note.count(), 0, 'no “Moved in Pages only” note while the menu follows Pages');
assert.equal(await win.locator('.toast', { hasText: 'already lists these pages this way' }).count(), 0);
assert.equal((await win.evaluate(() => window.builder.project.undo())).ok, true);
await eventually(async () => assert.deepEqual(await pagesOrder(), ['Home', 'About', 'Works', 'Contact', 'Notes']), 30000);
await eventually(async () => assert.deepEqual(await menu(), ['Home', 'About', 'Lookbook', 'Shop', 'Contact']), 30000);
assert.equal(await following(), true);

step('choosing Own order in the Inspector gives the links their moves back');
await order.selectOption('own');
await eventually(async () => assert.equal(await following(), false));
const moveUp = headerList.getByRole('button', { name: /^Move .+ up$/ }).nth(1);
await eventually(async () => assert.equal(await moveUp.getAttribute('aria-disabled'), null));
assert.deepEqual(await menu(), ['Home', 'About', 'Lookbook', 'Shop', 'Contact'], 'switching back moves nothing');

step('an address changed while the offer is open is no longer said to stay (#4235)');
await pageMenu('Notes', 'Rename');
await win.locator('input.pages-rename').fill('Journal');
await win.locator('input.pages-rename').press('Enter');
await offer.waitFor();
assert.match(await offer.innerText(), /The address stays \/notes\//);
await pageRow('Journal').click();
await showRightPanel(win, 'inspect');
const addressField = win.locator('#dock-panel-inspect').getByRole('textbox', { name: 'Page address', exact: true });
await addressField.fill('/journal/');
await addressField.press('Enter');
await eventually(async () => assert.equal((await pageByTitle('Journal')).route, '/journal/'));
// Never exported, so no redirect was kept: the card says nothing about the address.
await eventually(async () => assert.equal(await offer.locator('.rename-offer-note').count(), 0));
assert.equal(await offer.count(), 1, 'the offer stays open');
assert.doesNotMatch(await offer.innerText(), /The address stays/);
// With a redirect kept from the old address, the card names it.
assert.ok((await apply([{ type: 'redirect.add', from: '/notes/', pageId: (await pageByTitle('Journal')).id }], 'Keep /notes/')).ok);
await eventually(async () => assert.match(await offer.innerText(), /The address is now \/journal\/, with a redirect kept from \/notes\//));

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\npage-navigation: passed');
