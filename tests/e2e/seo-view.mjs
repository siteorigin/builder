// The SEO view (#700): a rail entry opens a workspace in the canvas's place, listing every page in the site's page order
// and every post by collection, drafts included. Choosing one shows it as the view's document. The canvas stays loaded
// underneath, out of reach: no key acts on what is selected there, the toolbar and the Inspector name the view, and
// leaving it (the rail entry again, another panel, Close SEO view) brings the canvas back as it was; hiding and showing
// the sidebar only hides and shows the view's own list (#2886). The chosen
// document survives switching away and back, falls back cleanly when it is deleted, and no window is ever shown.
// With nothing chosen the view shows the overview (#707): every page and post with where it stands in search results,
// the ones with something to fix first, kept up to date as the site changes, filtered to problems, each row opening
// its document. A page's or post's previews follow what is typed in its fields before it is saved (#597), and the
// Inspector's Search & sharing section, which has no previews of its own, opens its page here with what is being typed
// saved first, or carried over when it can't be (#708).
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MOD, createProject, eventually, launch, openInspector, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('seo-view');
const { app, win, errors } = await launch(WORK);
await createProject(win, { name: 'Riverside Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });

const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const apply = async (operations, label) => {
  const r = await win.evaluate(([o, l]) => window.builder.project.apply({ operations: o }, { label: l }), [operations, label]);
  assert.ok(r.ok, `${label}: ${JSON.stringify(r.error ?? r)}`);
};
const rail = (id) => win.locator(`.rail [data-rail="${id}"]`);
/** The toolbar's Mode switch: Edit and Preview, only while the canvas shows (#2887). */
const modeGroup = win.getByRole('radiogroup', { name: 'Mode', exact: true });
const modeButton = (name) => modeGroup.getByRole('radio', { name, exact: true });
/** The canvas's own controls in the toolbar: the Mode switch, the width presets and field, and zoom (#2887). */
const canvasControls = async () => ({
  mode: await modeGroup.count(),
  presets: await win.getByRole('radiogroup', { name: 'Preview width', exact: true }).count(),
  width: await win.getByLabel('Preview width in pixels').count(),
  zoom: await win.locator('.toolbar .zoom-btn').count()
});
const holder = win.locator('.seo-view-holder');
const view = win.getByRole('region', { name: 'SEO view' });
const panel = win.locator('.seo-panel');
const inspector = win.locator('#dock-panel-inspect');
// The name the Inspector shows: an entry's details kept beside the writer (#5309) are hidden while it is away.
const inspected = inspector.locator('.insp-name h3:visible');
/** Whether the right panel shows: it steps aside for the SEO view (#2899). */
const dockShown = () => win.locator('#editor-dock').isVisible();
const placeShown = win.locator('.toolbar .toolbar-page .page');
const canvasInert = () => win.locator('.canvas-holder').evaluate((el) => el.hasAttribute('inert'));
/** No window of the app is shown or focused: the run is headless throughout. */
const noWindowShown = async (where) => {
  const windows = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => ({ visible: w.isVisible(), focused: w.isFocused() }))
  );
  assert.ok(windows.length > 0 && windows.every((w) => !w.visible), `${where}: no window is shown (${JSON.stringify(windows)})`);
};

step('a blog with a published post and a draft');
await apply(
  [
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring open studio',
      publishedAt: '2027-03-02',
      draft: false
    },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_winter', title: 'Winter hours', publishedAt: '2026-11-14' }
  ],
  'Add posts'
);
const s0 = (await snapshot()).state;
const home = s0.pages[s0.site.homePageId];
const about = Object.values(s0.pages).find((p) => p.title === 'About');
assert.ok(about, 'the starter has an About page');

step('a section of Home selected, with the preview’s frame marked so a new one would show');
await rail('layers').click();
await win.locator(`[role="tree"][aria-label="Layers"] [role="treeitem"][data-owner="page:${home.id}"]`).first().click();
await openInspector(win);
const sectionName = await eventually(async () => {
  const t = await inspected.innerText();
  assert.ok(t && t !== home.title, `the Inspector shows the section: ${t}`);
  return t;
});
assert.equal(await placeShown.innerText(), home.title, 'the toolbar names Home');
const crumbs = win.locator('nav.crumbs');
assert.equal(await crumbs.count(), 1, 'the status bar leads to the section');
// The frame element itself, not its page: the preview's own server may reload the page (new routes for the blog),
// but a canvas taken down and put back would be a new frame.
const frameEl = win.locator('.canvas-holder .frame-box iframe');
await frameEl.evaluate((el) => (el.dataset.seoViewMark = 'kept'));
const frameKept = async () => (await frameEl.count()) === 1 && (await frameEl.evaluate((el) => el.dataset.seoViewMark === 'kept'));

step('the rail entry opens the SEO view over the canvas, which stays loaded out of reach');
assert.equal(await rail('seo').getAttribute('aria-label'), 'SEO');
await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), true, 'the view has the canvas’s place'));
assert.equal(await rail('seo').getAttribute('aria-pressed'), 'true');
assert.equal(await canvasInert(), true, 'the canvas under it takes no input');
assert.equal(await view.locator('.seo-title').innerText(), 'SEO');
const overview = view.locator('.seo-ov');
await eventually(async () => assert.equal(await overview.isVisible(), true, 'nothing is chosen yet: the view shows the overview'));
await eventually(async () => assert.equal(await placeShown.innerText(), 'SEO', 'the toolbar names the view'));
await eventually(async () => assert.equal(await dockShown(), false, 'the right panel steps aside for the view (#2899)'));
assert.equal(
  await inspector.locator('.insp-workspace-note').textContent(),
  'Nothing to inspect in the SEO view.',
  'and the Inspector has nothing of the view’s'
);
assert.equal(
  await inspector.locator('input, textarea, select, [contenteditable="true"]').count(),
  0,
  'nothing in the Inspector changes the page under the view'
);
assert.ok(!(await inspector.innerText()).includes(sectionName), 'Home’s section is out of the Inspector');
assert.deepEqual(
  await canvasControls(),
  { mode: 0, presets: 0, width: 0, zoom: 0 },
  'the canvas’s own controls, the Mode switch with them, leave the toolbar while the view covers it'
);
assert.equal(await crumbs.count(), 0, 'no path in the status bar leads to the section under the view');
await noWindowShown('opening the view');

step('the list: pages in the site’s page order, then posts by collection, drafts included');
await panel.getByRole('list', { name: 'Pages', exact: true }).waitFor();
await panel.getByRole('list', { name: 'Posts', exact: true }).waitFor();
const groups = await panel.locator('.seo-list').evaluateAll((els) =>
  els.map((g) => ({
    head: document.getElementById(g.getAttribute('aria-labelledby'))?.textContent,
    rows: [...g.querySelectorAll('.seo-open')].map((b) => ({
      title: b.querySelector('.seo-row-title')?.textContent,
      address: b.querySelector('.seo-row-address')?.textContent,
      draft: [...b.querySelectorAll('.badge')].some((x) => x.textContent === 'Draft')
    }))
  }))
);
assert.deepEqual(
  groups.map((g) => g.head),
  ['Pages', 'Posts']
);
assert.deepEqual(
  groups[0].rows.map((r) => r.title),
  s0.site.pageOrder.map((id) => s0.pages[id].title),
  'the pages follow the site’s page order'
);
assert.equal(groups[0].rows[s0.site.pageOrder.indexOf(home.id)].address, '/', 'Home is at /');
assert.deepEqual(groups[1].rows, [
  // The collection's index is a page of the website too (#1802), listed before its posts.
  { title: 'Posts', address: '/blog/', draft: false },
  { title: 'Spring open studio', address: '/blog/spring-open-studio/', draft: false },
  { title: 'Winter hours', address: '/blog/winter-hours/', draft: true }
]);

step('the overview: a row per page and post, drafts marked, the ones with something to fix first');
const ovRow = (key) => overview.locator(`[data-seo-row="${key}"]`);
const ovRows = () =>
  overview.locator('tbody .seo-ov-row').evaluateAll((els) =>
    els.map((r) => ({
      key: r.dataset.seoRow,
      level: r.dataset.level,
      draft: [...r.querySelectorAll('th .badge')].some((b) => b.textContent === 'Draft')
    }))
  );
const pageKeys = s0.site.pageOrder.map((id) => `page:${id}`);
const postKeys = ['archive:posts', 'entry:posts:en_spring', 'entry:posts:en_winter'];
let rows = await ovRows();
assert.deepEqual(rows.map((r) => r.key).sort(), [...pageKeys, ...postKeys].sort(), 'every page and post has a row');
assert.deepEqual(
  rows.filter((r) => r.draft).map((r) => r.key),
  ['entry:posts:en_winter'],
  'the draft is marked as one'
);
const RANK = { warning: 0, note: 1, ok: 2, excluded: 3 };
const sortedByLevel = (rs) => rs.every((r, i) => i === 0 || RANK[rs[i - 1].level] <= RANK[r.level]);
assert.ok(sortedByLevel(rows), `the rows with something to fix come first: ${JSON.stringify(rows)}`);
assert.match(await ovRow(`page:${about.id}`).innerText(), /About · Riverside Studio/, 'a row shows its search title, fallbacks included');

step('the overview follows an edit while it shows: About given a sharing image for the site and a description of its own');
const png = await win.evaluate(() => {
  const c = document.createElement('canvas');
  c.width = 1200;
  c.height = 630;
  const g = c.getContext('2d');
  g.fillStyle = '#2f6f8f';
  g.fillRect(0, 0, 1200, 630);
  return c.toDataURL('image/png').split(',')[1];
});
const sharePath = join(WORK, 'share.png');
writeFileSync(sharePath, Buffer.from(png, 'base64'));
const imported = await win.evaluate((p) => window.builder.project.importAssets([p]), sharePath);
assert.equal(imported.ok, true, `the picture imports: ${imported.message}`);
assert.notEqual(await ovRow(`page:${about.id}`).getAttribute('data-level'), 'ok', 'About has something to fix to begin with');
await apply(
  [
    { type: 'site.update', socialImage: imported.assetIds[0] },
    {
      type: 'page.update',
      pageId: about.id,
      description: 'Meet the designers behind Riverside Studio, and how a calm, practical room comes together.'
    }
  ],
  'Share and describe About'
);
await eventually(async () =>
  assert.equal(
    await ovRow(`page:${about.id}`).getAttribute('data-level'),
    'ok',
    'About has nothing left to fix, without reopening the view'
  )
);
const aboutText = await ovRow(`page:${about.id}`).innerText();
for (const shown of ['Meet the designers behind Riverside Studio', 'Site image', 'Can be listed'])
  assert.ok(aboutText.includes(shown), `About’s row shows “${shown}”: ${aboutText}`);
assert.match(
  await ovRow('entry:posts:en_winter').innerText(),
  /After publishing/,
  'the draft says it is kept out of search until it is published'
);
rows = await ovRows();
assert.ok(sortedByLevel(rows), 'and the order follows');
const toFix = rows.filter((r) => r.level !== 'ok' && r.level !== 'excluded').map((r) => r.key);
assert.ok(toFix.length > 0 && toFix.length < rows.length, `some rows still have something to fix: ${JSON.stringify(rows)}`);

step('one search and filter bar in the centre, with live count, Back focus, and retained filter and row on re-entry');
assert.equal(await win.locator('input[aria-label="Search by title or address"]').count(), 1, 'one search box across the SEO view');
assert.equal(await win.locator('select[aria-label="Show"]').count(), 1, 'one Show filter across the SEO view');
assert.equal(await win.getByRole('checkbox', { name: 'Problems only' }).count(), 1, 'one Problems only checkbox across the SEO view');
assert.equal(
  await panel.locator('input[aria-label="Search by title or address"], select[aria-label="Show"], input[type="checkbox"]').count(),
  0,
  'the sidebar has no duplicate filter bar'
);
const searchInput = overview.getByRole('textbox', { name: 'Search by title or address' });
const scopeSelect = overview.getByRole('combobox', { name: 'Show' });
const filter = overview.getByRole('checkbox', { name: 'Problems only' });
const liveCount = overview.locator('[aria-live="polite"]');
assert.equal(await liveCount.count(), 1, 'one polite live region announces filter counts');
assert.equal(await liveCount.getAttribute('aria-hidden'), null, 'the live region is exposed to screen readers');
await filter.check();
await eventually(async () =>
  assert.deepEqual(
    (await ovRows()).map((r) => r.key),
    toFix,
    'only the rows with something to fix'
  )
);
assert.equal(await liveCount.textContent(), `Showing ${toFix.length} of ${rows.length}`, 'the live region announces the filtered count');
assert.equal(await ovRow(`page:${about.id}`).count(), 0, 'About is left out');
// Tab from Problems only reaches table rows sequentially; open a non-first row when several have problems.
const opening = toFix[1] ?? toFix[0];
await filter.focus();
await win.keyboard.press('Tab');
await eventually(async () =>
  assert.equal(
    await ovRow(toFix[0])
      .locator('.seo-ov-open')
      .evaluate((el) => el === document.activeElement),
    true,
    'Tab reaches the first table row'
  )
);
if (toFix.length > 1) {
  await win.keyboard.press('Tab');
  await eventually(async () =>
    assert.equal(
      await ovRow(opening)
        .locator('.seo-ov-open')
        .evaluate((el) => el === document.activeElement),
      true,
      'Tab advances to the next table row'
    )
  );
}
await win.keyboard.press('Enter');
const back = view.getByRole('button', { name: 'Back to overview' });
await eventually(async () => assert.equal(await back.isVisible(), true, 'the row opens its document'));
assert.equal(await view.locator('[data-seo-doc]').getAttribute('data-seo-doc'), opening);
assert.equal(await panel.locator(`.seo-open[data-seo="${opening}"]`).getAttribute('aria-current'), 'true', 'the list marks it chosen');
await eventually(async () => assert.equal(await back.evaluate((el) => el === document.activeElement), true, 'focus moves to Back'));
await win.keyboard.press('Enter');
await eventually(async () => assert.equal(await overview.isVisible(), true, 'Back returns to the overview'));
assert.equal(await filter.isChecked(), true, 'still filtered');
await eventually(async () =>
  assert.equal(
    await ovRow(opening)
      .locator('.seo-ov-open')
      .evaluate((el) => el === document.activeElement),
    true,
    'with focus on the row it opened'
  )
);
// Search and scope narrow both surfaces and survive leaving and re-entering the view with a non-first focused row.
await filter.uncheck();
await eventually(async () =>
  assert.equal(await liveCount.textContent(), `Showing all ${rows.length}`, 'clearing the last filter announces the restored count')
);
await scopeSelect.selectOption('collection:posts');
const postRowKeys = await eventually(async () => {
  const keys = (await ovRows()).map((r) => r.key);
  assert.ok(keys.length >= 2, `collection filter lists multiple posts: ${JSON.stringify(keys)}`);
  return keys;
});
assert.equal(await liveCount.textContent(), `Showing ${postRowKeys.length} of ${rows.length}`);
const focusedPost = postRowKeys[1];
await ovRow(focusedPost).locator('.seo-ov-open').focus();
await rail('layers').click();
await eventually(async () => assert.equal(await holder.isVisible(), false, 'leaving the SEO view'));
await rail('seo').click();
await eventually(async () => assert.equal(await overview.isVisible(), true, 're-entering the SEO view'));
assert.equal(await scopeSelect.inputValue(), 'collection:posts', 'the scope survives re-entry');
await eventually(async () =>
  assert.equal(
    await ovRow(focusedPost)
      .locator('.seo-ov-open')
      .evaluate((el) => el === document.activeElement),
    true,
    'the focused non-first row survives re-entry'
  )
);
await searchInput.fill('spring');
await eventually(async () =>
  assert.deepEqual(
    (await ovRows()).map((r) => r.key),
    ['entry:posts:en_spring']
  )
);
assert.equal(await liveCount.textContent(), `Showing 1 of ${rows.length}`);
await searchInput.fill('');
await scopeSelect.selectOption('all');
await win.screenshot({ path: join(SHOTS, 'seo-overview.png') });
await eventually(async () => assert.equal((await ovRows()).length, rows.length));

step('no key acts on the section selected under the view');
const homeNodes = async () => {
  const pg = (await snapshot()).state.pages[home.id];
  return JSON.stringify({ rootIds: pg.rootIds, nodes: pg.nodes });
};
const homeBefore = await homeNodes();
await win.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
await win.keyboard.press('Backspace');
await win.keyboard.press(`${MOD}+d`);
await win.keyboard.press(`${MOD}+Shift+ArrowDown`);
await win.keyboard.press('Escape');
await win.waitForTimeout(800);
assert.equal(await homeNodes(), homeBefore, 'Home keeps its sections, in their order');
await eventually(async () => assert.equal(await holder.isVisible(), false, 'Escape leaves the view'));
assert.equal(await homeNodes(), homeBefore, 'without touching the page under it');
assert.equal(await rail('layers').getAttribute('aria-pressed'), 'true', 'and the sidebar shows the panel it replaced, not nothing');
await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), true, 'the rail opens the view again'));

step('the view has a labelled way out: Close SEO view from the overview, Back then Escape from a document');
const leave = view.getByRole('button', { name: 'Close SEO view' });
assert.equal(await leave.isVisible(), true, 'the overview offers it');
await leave.click();
await eventually(async () => assert.equal(await holder.isVisible(), false, 'it leaves the view'));
assert.equal(await rail('layers').getAttribute('aria-pressed'), 'true', 'back on Layers, the panel it replaced');
await rail('seo').click();
await panel.locator('.seo-open', { hasText: 'About' }).first().click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'About'));
assert.equal(await leave.isVisible(), true, 'a chosen document offers it too');
await win.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
await win.keyboard.press('Escape');
await eventually(async () => assert.equal(await overview.isVisible(), true, 'Escape steps back to the overview first'));
await eventually(async () =>
  assert.equal(
    await ovRow(`page:${about.id}`)
      .locator('.seo-ov-open')
      .evaluate((el) => el === document.activeElement),
    true,
    'Escape puts focus back on About’s row'
  )
);
await win.keyboard.press('Escape');
await eventually(async () => assert.equal(await holder.isVisible(), false, 'and a second Escape leaves the view'));
await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), true));

step('the command menu offers nothing that acts on the covered canvas, and still goes to the page under the view');
await win.keyboard.press(`${MOD}+K`);
const cmdk = win.locator('.cmdk');
await cmdk.waitFor();
await win.keyboard.type('phone width');
const phoneRow = cmdk.getByRole('option', { name: /^Preview at phone width/ });
await eventually(async () =>
  assert.equal(await phoneRow.getAttribute('aria-disabled'), 'true', 'a width waits while the view covers the canvas')
);
assert.match(await phoneRow.innerText(), /Not in the SEO view/);
await cmdk.getByRole('combobox').fill('');
await eventually(async () =>
  assert.equal(
    await cmdk.getByRole('option', { name: new RegExp(`^Go to ${home.title}`) }).count(),
    1,
    'Home, under the view, is offered to go to'
  )
);
await win.keyboard.press('Escape');
await cmdk.waitFor({ state: 'detached' });

step('choosing a page, then a draft post, shows each as the view’s document');
const row = (title) => panel.locator('.seo-open', { hasText: title }).first();
await row('About').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'About'));
assert.equal(await view.locator('.seo-address').innerText(), about.route);
assert.equal(await row('About').getAttribute('aria-current'), 'true');
assert.equal(await dockShown(), false, 'the right panel stays aside for the chosen page');
assert.equal(await placeShown.innerText(), 'SEO', 'the toolbar still names the view, never the page under it');
await row('Winter hours').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Winter hours'));
assert.equal(await view.locator('.seo-address').innerText(), '/blog/winter-hours/');
assert.match(await view.innerText(), /draft is left out of the website/i);
assert.equal(await row('About').getAttribute('aria-current'), null, 'one document is chosen at a time');
assert.equal(await row('Winter hours').getAttribute('aria-current'), 'true');
assert.equal(await dockShown(), false, 'and for the chosen post');
// The list is one Tab stop, on the chosen row; the arrow keys move between rows across the groups, and Enter chooses.
assert.deepEqual(
  await panel
    .locator('.seo-open[tabindex="0"]')
    .allInnerTexts()
    .then((t) => t.map((x) => x.split('\n')[0])),
  ['Winter hours'],
  'the chosen row is the list’s Tab stop'
);
await row('Winter hours').focus();
await win.keyboard.press('ArrowUp');
await eventually(async () =>
  assert.equal(await row('Spring open studio').evaluate((el) => el === document.activeElement), true, 'Up goes to the row above')
);
await win.keyboard.press('Home');
await eventually(async () =>
  assert.equal(
    await panel.locator('.seo-open[data-seo="overview"]').evaluate((el) => el === document.activeElement),
    true,
    'Home goes to the overview, the list’s first row'
  )
);
await win.keyboard.press('ArrowDown');
await eventually(async () =>
  assert.equal(
    await panel
      .locator('.seo-list .seo-open')
      .first()
      .evaluate((el) => el === document.activeElement),
    true,
    'and Down to the first page'
  )
);
await win.keyboard.press('Enter');
await eventually(async () =>
  assert.equal(await view.locator('.seo-title').innerText(), s0.pages[s0.site.pageOrder[0]].title, 'Enter chooses it')
);
await row('Winter hours').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Winter hours'));
await win.screenshot({ path: join(SHOTS, 'seo-view.png') });

step('a result without a title, a description or a public URL says so (#704)');
const before = (await snapshot()).state;
const noteShown = view.locator('.serp-note');
await apply(
  [
    { type: 'site.update', description: '' },
    { type: 'page.update', pageId: about.id, seoTitle: '   ', description: '' }
  ],
  'No search text'
);
await panel.locator('.seo-open', { hasText: 'About' }).first().click();
const bare = view.locator('.serp');
await eventually(async () => assert.equal(await bare.locator('.serp-title').innerText(), 'No title: results show the address instead.'));
assert.equal(await bare.locator('.serp-desc').innerText(), 'No description: search engines pick words from the page.');
assert.equal(await bare.locator('.serp-url').innerText(), ['No public URL', ...about.route.split('/').filter(Boolean)].join(' › '));
// Said once, over the previews, with the way to fix it: not again under the results page.
assert.doesNotMatch(await noteShown.innerText(), /public URL/);
assert.match(await view.locator('.seo-findings').innerText(), /no public URL yet/);
assert.equal(await view.locator('.seo-findings').getByRole('button', { name: 'Set the public URL' }).count(), 1);
assert.equal(await bare.locator('.serp-icon svg').count(), 1, 'a site without a favicon shows a globe');
await apply([{ type: 'site.update', description: before.site.description ?? '' }], 'The site’s description back');

step('the chosen document’s previews at the view’s width: each surface for a page and a post, from the surface selector (#701)');
await apply(
  [
    { type: 'site.update', baseUrl: 'https://riverside.example' },
    {
      type: 'page.update',
      pageId: about.id,
      seoTitle: 'About the studio · Riverside',
      description: 'A pottery studio by the river, with wheel and hand-building classes for every level.'
    },
    {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_spring',
      seoTitle: 'Spring open studio at Riverside',
      description: 'Throw, glaze and fire with us at the spring open studio, with free taster sessions all weekend.'
    }
  ],
  'Search settings'
);
const iconPath = join(WORK, 'siteicon.png');
writeFileSync(
  iconPath,
  Buffer.from(
    await win.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const g = c.getContext('2d');
      g.fillStyle = '#b4532a';
      g.fillRect(0, 0, 64, 64);
      return c.toDataURL('image/png').split(',')[1];
    }),
    'base64'
  )
);
const icon = await win.evaluate((p) => window.builder.project.importAssets([p]), iconPath);
assert.equal(icon.ok, true, `the icon imports: ${icon.message}`);
await apply([{ type: 'site.update', favicon: icon.assetIds[0] }], 'A favicon');
const surface = (name) => view.getByRole('tab', { name, exact: true });
const surfaceShown = async (name) => (await surface(name).getAttribute('aria-selected')) === 'true';
const result = (device) => view.locator(`.serp-${device}`);
// About has a tall picture of its own; the post has none, and falls back to the site's wide one.
const tall = await win.evaluate(() => {
  const c = document.createElement('canvas');
  c.width = 900;
  c.height = 1200;
  const g = c.getContext('2d');
  g.fillStyle = '#8f5a2f';
  g.fillRect(0, 0, 900, 1200);
  return c.toDataURL('image/png').split(',')[1];
});
const ownPath = join(WORK, 'about-portrait.png');
writeFileSync(ownPath, Buffer.from(tall, 'base64'));
const ownImport = await win.evaluate((p) => window.builder.project.importAssets([p]), ownPath);
assert.equal(ownImport.ok, true, `the picture imports: ${ownImport.message}`);
await apply([{ type: 'page.update', pageId: about.id, socialImage: ownImport.assetIds[0] }], 'About’s own sharing image');
const assets = (await snapshot()).state.assets.assets;
const siteImage = (await snapshot()).state.site.socialImage;
assert.equal(siteImage, imported.assetIds[0], 'the site still has its sharing image');
const sample = (platform) => view.getByRole('group', { name: `${platform} link preview`, exact: true });
/** Bring a platform's card up in the stage, from its tab in the strip of all five (#5951). */
const choosePlatform = async (platform) => {
  await view
    .locator('.share-picks')
    .getByRole('tab', { name: new RegExp(`^${platform}\\b`) })
    .click();
  await sample(platform).waitFor();
};
/** What one platform's card draws: its width, its picture's box and shape, and how its text is clamped. */
const cardDrawn = (platform) =>
  sample(platform).evaluate((el) => {
    const q = (s) => el.querySelector(s);
    const picture = q('.share-card-image');
    const img = q('.share-card-image img');
    const line = (n) =>
      n
        ? {
            height: n.getBoundingClientRect().height,
            line: parseFloat(getComputedStyle(n).lineHeight),
            cut: n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1
          }
        : null;
    const box = picture?.getBoundingClientRect();
    return {
      card: q('.share-card').getBoundingClientRect().width,
      room: q('.share-card-fit').getBoundingClientRect().width,
      natural: Number(q('.share-card').style.getPropertyValue('--w')),
      ratio: box ? box.width / box.height : null,
      width: box?.width ?? null,
      fit: img ? getComputedStyle(img).objectFit : null,
      loaded: !!img && img.complete && img.naturalWidth > 0,
      src: img?.getAttribute('src') ?? '',
      // Where the card's parts sit, and whether the picture fills its slot.
      places: Object.fromEntries(
        Object.entries({ picture, img, title: q('.share-card-title'), desc: q('.share-card-desc'), host: q('.share-card-host') }).map(
          ([k, n]) => [k, n?.getBoundingClientRect().toJSON() ?? null]
        )
      ),
      position: img ? getComputedStyle(img).objectPosition : null,
      colours: [q('.share-card-frame'), q('.share-card-title'), q('.share-card-host')].map(
        (n) => `${getComputedStyle(n).color} on ${getComputedStyle(n).backgroundColor}`
      ),
      title: line(q('.share-card-title')),
      desc: line(q('.share-card-desc'))
    };
  });
const CROPPED = 'Landscape link cards may crop the top and bottom of this image.';
/** Every platform's card carries the document's host, title and description, and its picture, cropped or whole. */
const checkCards = async (d) => {
  const asset = assets[d.image];
  const shape = asset.width / asset.height;
  assert.equal(shape < 1, d.cropped, `${d.title}: its fixture is the shape the check expects`);
  assert.equal(await view.locator('.share-picks [role="tab"]').count(), 5, 'a card for each platform in the strip');
  assert.equal(await view.locator('.share-stage:not([hidden]) .share-card').count(), 1, 'and the chosen one at full size');
  assert.match(await view.locator('.share-preview-image').innerText(), d.whose, `${d.title}: whose picture it is`);
  // How it crops is said once, by the picture's picker in the settings, not again over the cards.
  assert.equal(
    /crop the top and bottom/.test(await view.locator('.share-preview-image').innerText()),
    false,
    `${d.title}: the preview leaves how it crops to the picker`
  );
  assert.equal(
    (await view.getByText(/crop the top and bottom/).count()) > 0,
    d.cropped,
    `${d.title}: a tall picture alone is said to be cropped, by its picker`
  );
  for (const platform of ['Facebook', 'X', 'LinkedIn', 'WhatsApp', 'Slack']) {
    const where = `${d.title} on ${platform}`;
    await choosePlatform(platform);
    assert.equal(await sample(platform).locator('.share-card-host').innerText(), 'riverside.example', `${where}: host`);
    assert.equal(await sample(platform).locator('.share-card-title').innerText(), d.seoTitle, `${where}: title`);
    if (platform === 'X' || platform === 'LinkedIn')
      assert.equal(await sample(platform).locator('.share-card-desc').count(), 0, `${where}: no description on its card`);
    else assert.ok((await sample(platform).locator('.share-card-desc').innerText()).includes(d.description), `${where}: description`);
    await eventually(async () => assert.ok((await cardDrawn(platform)).loaded, `${where}: its picture loads`));
    const v = await cardDrawn(platform);
    assert.ok(
      v.src.includes(
        asset.file
          .split('/')
          .pop()
          .replace(/\.[^.]+$/, '')
      ),
      `${where}: the effective picture (${v.src})`
    );
    const expected = { Facebook: 1.91, X: 2, LinkedIn: 1.91, WhatsApp: 1.91, Slack: shape }[platform];
    assert.ok(Math.abs(v.ratio - expected) < 0.03, `${where}: the picture’s box is ${expected}:1 (${v.ratio})`);
    assert.equal(v.fit, platform === 'Slack' ? 'contain' : 'cover', `${where}: cropped or whole`);
    assert.equal(v.position, '50% 50%', `${where}: cropped about its centre`);
    const at = v.places;
    assert.ok(
      Math.abs(at.img.width - at.picture.width) < 1 && Math.abs(at.img.height - at.picture.height) < 1,
      `${where}: the picture fills its slot`
    );
    if (platform === 'Slack') assert.ok(at.picture.top >= at.desc.bottom, `${where}: the picture is under the text`);
    else if (platform === 'X')
      assert.ok(at.title.top > at.picture.top && at.title.bottom < at.picture.bottom, `${where}: the title is over the picture`);
    else assert.ok(at.title.top >= at.picture.bottom, `${where}: the text is under the picture`);
    if (platform === 'WhatsApp') assert.ok(at.host.top >= at.desc.bottom, `${where}: the host is under the description`);
    if (platform === 'LinkedIn') assert.ok(at.host.top >= at.title.bottom - 1, `${where}: the host is under the title`);
    if (platform === 'Facebook') assert.ok(at.host.bottom <= at.title.top + 1, `${where}: the host is over the title`);
    assert.ok(
      Math.abs(v.card - Math.min(v.natural, v.room)) < 1,
      `${where}: the card is drawn at its width, or the room there is (${v.card} of ${v.natural} in ${v.room})`
    );
    if (platform === 'Slack')
      assert.ok(
        Math.abs(v.width / v.card - Math.min(360, 500 * shape, asset.width) / v.natural) < 0.01,
        `${where}: shrunk within its bounds`
      );
  }
  // Facebook again, the card the rest of the script reads.
  await choosePlatform('Facebook');
  // The Sharing image field beside the previews says the same of the picture it shows (#2166).
  assert.equal(
    await view.locator('[data-seo-field="socialImage"]').getByText(CROPPED).count(),
    d.cropped ? 1 : 0,
    `${d.title}: the field says a tall picture is cropped`
  );
};
const card = (platform) => sample(platform);
const graphShown = view.getByTestId('seo-graph');
const screen = (name) => view.getByRole('radio', { name, exact: true });
const darkResults = view.getByRole('switch', { name: 'Dark results' });
/** Shows one screen's results without taking focus from a field being typed in, which would save it. */
const peekScreen = (name) => screen(name).dispatchEvent('click');
const resultsPage = view.locator('.serp-page');
/** The results page as drawn: its colours, its real and shown widths, and how its title and description are set. */
const drawn = () =>
  view.evaluate((el) => {
    const page = el.querySelector('.serp-page');
    const result = page.querySelector('.serp');
    const preview = el.querySelector('.serp-fit');
    const fit = preview.getBoundingClientRect();
    const slot = el.querySelector('.serp-slot').getBoundingClientRect();
    const box = el.querySelector('.serp-scaled').getBoundingClientRect();
    return {
      compact: preview.dataset.compact === 'true',
      theme: page.dataset.serpTheme,
      background: getComputedStyle(page).backgroundColor,
      width: page.offsetWidth,
      column: result.offsetWidth,
      scale: Number(el.querySelector('.serp-scaled').dataset.scale),
      /* The scale the room there is now asks for. */
      // Compact, the result is drawn at its real size across the whole width, the marker's margin included.
      roomScale: preview.dataset.compact === 'true' ? 1 : Math.min(1, (fit.width - 76) / page.offsetWidth),
      compactLabel: el.querySelector('.serp-compact-label')?.textContent ?? null,
      fits: box.left >= fit.left - 0.5 && box.right <= fit.right + 0.5 && box.top >= fit.top - 0.5 && box.bottom <= fit.bottom + 0.5,
      bezel: getComputedStyle(page).borderTopWidth,
      search: page.querySelector('.serp-search')?.innerText.trim(),
      /* The room the page takes is the room it is drawn in: nothing under it is covered or left far below. */
      slotHolds: Math.abs(slot.height - box.height) <= 1 && Math.abs(slot.width - box.width) <= 1,
      titleSize: getComputedStyle(result.querySelector('.serp-title')).fontSize,
      descSize: getComputedStyle(result.querySelector('.serp-desc')).fontSize,
      lines: [...result.querySelectorAll('.serp-title-line')].map((l) => ({
        text: l.textContent,
        height: l.offsetHeight,
        fits: l.querySelector('.serp-title-text').getBoundingClientRect().right <= l.getBoundingClientRect().right + 0.5
      })),
      order: [...page.querySelectorAll('.serp-result')].map((r) => (r.classList.contains('serp-filler') ? 'filler' : 'document')),
      fillers: [...page.querySelectorAll('.serp-filler .serp-url')].map((u) => u.textContent),
      /* The marker beside the site's own result: in the margin, left of the page, level with the result. */
      marks: el.querySelectorAll('.serp-mark-tag').length,
      markInPage: !!page.querySelector('.serp-mark'),
      markLeftOfPage: (() => {
        const m = el.querySelector('.serp-mark-tag')?.getBoundingClientRect();
        return !!m && m.right <= box.left + 0.5 && box.left - m.right <= 8;
      })(),
      markLevel: (() => {
        const m = el.querySelector('.serp-mark-tag')?.getBoundingClientRect();
        const r = result.getBoundingClientRect();
        return !!m && m.top >= r.top - 0.5 && m.bottom <= r.bottom + 0.5;
      })(),
      ownLabel: result.querySelector('.sr-only')?.textContent,
      fillerMarked: page.querySelectorAll('.serp-filler [data-serp-own], .serp-filler .sr-only').length,
      hiddenExtras: [...page.querySelectorAll('.serp-filler, .serp-search')].every((n) => n.getAttribute('aria-hidden') === 'true')
    };
  });
const LIGHT = 'rgb(255, 255, 255)';
const DARK = 'rgb(30, 31, 34)';
/** Nothing in the view scrolls sideways, and the results page shows whole. */
const noSidewaysScroll = async (where) => {
  const w = await view.evaluate((el) => ({
    scroll: el.querySelector('.seo-scroll').scrollWidth,
    client: el.querySelector('.seo-scroll').clientWidth
  }));
  assert.ok(w.scroll <= w.client, `${where}: nothing scrolls sideways (${JSON.stringify(w)})`);
  const d = await drawn();
  assert.ok(d.fits && d.slotHolds, `${where}: the results page shows whole, in room of its own size (${JSON.stringify(d)})`);
  if (d.compact)
    assert.ok(
      d.marks === 0 && /^Your /.test(d.compactLabel ?? '') && d.fillerMarked === 0 && d.ownLabel,
      `${where}: the one result takes the marker's margin, with a caption over it (${JSON.stringify(d)})`
    );
  else
    assert.ok(
      d.marks === 1 && !d.markInPage && d.markLeftOfPage && d.markLevel && d.fillerMarked === 0 && d.ownLabel,
      `${where}: one marker sits left of the page, level with the site's own result (${JSON.stringify(d)})`
    );
  assert.ok(Math.abs(d.scale - d.roomScale) < 0.002, `${where}: scaled by what the room asks for (${JSON.stringify(d)})`);
};
/** Both screens in both of the results page's themes, in the dark editor. */
const bothScreensBothThemes = async (d) => {
  for (const [name, device, width, column] of [
    ['Computer', 'desktop', 640, 600],
    ['Phone', 'mobile', 376, 320]
  ]) {
    await screen(name).click();
    await eventually(async () =>
      assert.equal(await result(device).locator('.serp-title').innerText(), d.seoTitle, `${d.title}’s result on ${name}`)
    );
    assert.equal(await view.locator('.serp').count(), 1, 'only the chosen screen’s results show');
    for (const dark of [false, true]) {
      if ((await darkResults.getAttribute('aria-checked')) !== String(dark)) await darkResults.click();
      const where = `${d.title} on ${name}, ${dark ? 'dark' : 'light'}`;
      await eventually(async () => assert.equal(await resultsPage.getAttribute('data-serp-theme'), dark ? 'dark' : 'light', where));
      assert.equal(await win.evaluate(() => document.documentElement.dataset.appearance), 'dark', `${where}: the editor stays dark`);
      await eventually(() => noSidewaysScroll(where));
      const shown = await drawn();
      assert.equal(shown.background, dark ? DARK : LIGHT, `${where}: the results page has its own colours`);
      assert.deepEqual({ width: shown.width, column: shown.column }, { width, column }, `${where}: at its designed size`);
      assert.ok(Math.abs(shown.scale - shown.roomScale) < 0.002, `${where}: scaled to fit the available room`);
      assert.equal(shown.bezel, device === 'mobile' ? '8px' : '0px', `${where}: a phone’s results sit in a phone’s frame`);
      assert.equal(shown.search, 'sample search', `${where}: under a sample search`);
      assert.equal(await result(device).locator('.serp-title').innerText(), d.seoTitle, `${where}: the title`);
      assert.equal(shown.fillers.length, 3, where);
      assert.deepEqual([shown.titleSize, shown.descSize], ['20px', '14px'], where);
      assert.deepEqual(shown.order, ['filler', 'document', 'filler', 'filler'], `${where}: the result sits among others`);
      assert.ok(
        shown.fillers.every((u) => /^example\.(com|org|net)( › |$)/.test(u)) && shown.hiddenExtras,
        `${where}: placeholders only (${shown.fillers})`
      );
      assert.ok((await result(device).locator('.serp-desc').innerText()).includes(d.description), `${where}: the description`);
      // A phone's results show the site's host alone; a computer's its path too.
      assert.equal(
        await result(device).locator('.serp-url').innerText(),
        device === 'mobile' ? d.trail.split(' › ')[0] : d.trail,
        `${where}: the address`
      );
      assert.equal(await result(device).locator('.serp-site-name').innerText(), 'Riverside Studio', `${where}: the site’s name`);
      await eventually(async () =>
        assert.match((await result(device).locator('.serp-icon img').getAttribute('src')) ?? '', /siteicon/, `${where}: the site’s favicon`)
      );
      assert.equal(await result(device).locator('.serp-date').count(), d.dated ? 1 : 0, `${where}: the date`);
      if (d.dated)
        assert.match(await result(device).locator('.serp-desc').innerText(), /^Mar 2, 2027 — Throw, /, `${where}: the post’s date`);
      await win.screenshot({ path: join(SHOTS, `seo-view-${d.dated ? 'post' : 'page'}-${device}-${dark ? 'dark' : 'light'}.png`) });
    }
  }
  await darkResults.click();
  await screen('Computer').click();
};
const documents = [
  {
    image: ownImport.assetIds[0],
    cropped: true,
    whose: /this page’s own sharing image\./,
    title: 'About',
    seoTitle: 'About the studio · Riverside',
    description: 'A pottery studio by the river',
    url: `https://riverside.example${about.route}`,
    trail: `riverside.example › ${about.route.split('/').filter(Boolean).join(' › ')}`
  },
  {
    image: siteImage,
    cropped: false,
    whose: /the site’s sharing image\./,
    title: 'Spring open studio',
    dated: true,
    seoTitle: 'Spring open studio at Riverside',
    description: 'Throw, glaze and fire with us',
    url: 'https://riverside.example/blog/spring-open-studio/',
    trail: 'riverside.example › blog › spring-open-studio'
  }
];
// The editor is dark from here on; the results page stays light until its own dark toggle is used.
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'dark' }));
await eventually(async () => assert.equal(await win.evaluate(() => document.documentElement.dataset.appearance), 'dark'));
for (const d of documents) {
  await row(d.title).click();
  await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), d.title));
  // Each document opens on its search result, whatever surface the one before was left on.
  await eventually(async () => assert.equal(await surfaceShown('Search result'), true, `${d.title} opens on its search result`));
  assert.equal(await graphShown.count(), 0, 'the structured data is not worked out while another surface shows');
  await eventually(async () =>
    assert.equal(await screen('Computer').getAttribute('aria-checked'), 'true', 'a computer’s results until a phone’s are chosen')
  );
  assert.equal(await darkResults.getAttribute('aria-checked'), 'false', 'light in the dark editor until the toggle is used');
  assert.equal((await drawn()).background, LIGHT);
  await bothScreensBothThemes(d);
  await surface('Link preview').click();
  await eventually(async () =>
    assert.equal(await card('Facebook').locator('.share-card-host').innerText(), 'riverside.example', `${d.title}’s link preview`)
  );
  await checkCards(d);
  await win.screenshot({ path: join(SHOTS, `seo-view-cards-${d.title.split(' ')[0].toLowerCase()}.png`) });
  await view.locator('.seo-scroll').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await win.screenshot({ path: join(SHOTS, `seo-view-cards-${d.title.split(' ')[0].toLowerCase()}-end.png`) });
  await surface('Structured data').click();
  await eventually(async () => {
    const node = JSON.parse(await graphShown.textContent())['@graph'].find((n) => n['@type'] === 'WebPage' || n['@type'] === 'AboutPage');
    assert.equal(node?.url, d.url, `${d.title}’s structured data names its address`);
  }, 20000);
}
await win.screenshot({ path: join(SHOTS, 'seo-view-structured-data.png') });

// Back to the page: its search result, never the post's preview or surface.
await row('About').click();
await eventually(async () => assert.equal(await surfaceShown('Search result'), true, 'About opens on its search result again'));
assert.equal(await result('desktop').locator('.serp-title').innerText(), documents[0].seoTitle);
assert.equal(await graphShown.count(), 0);
// A surface chosen for one document is that document's alone: the next opens on its search result, and coming back
// opens on it again.
await surface('Link preview').click();
await eventually(async () => assert.equal(await surfaceShown('Link preview'), true));
await row('Spring open studio').click();
await eventually(async () =>
  assert.equal(await result('desktop').locator('.serp-title').innerText(), documents[1].seoTitle, 'the post’s result, not the page’s card')
);
assert.equal(await surfaceShown('Search result'), true);
await row('About').click();
await eventually(async () => assert.equal(await result('desktop').locator('.serp-title').innerText(), documents[0].seoTitle));
assert.equal(await surfaceShown('Search result'), true, 'About opens on its search result, not the surface it was left on');
// A draft is left out of the website: its structured data says so.
await row('Winter hours').click();
await eventually(async () => assert.match(await view.innerText(), /draft is left out of the website/i));
await surface('Structured data').click();
await eventually(async () =>
  assert.ok((await view.locator('.seo-graph-none').innerText()).trim(), 'the draft’s structured data says why it has none')
);
// Write with AI is in the view, on each of the chosen document's search fields (#3109).
assert.equal(await view.getByRole('button', { name: /Optimize with AI/ }).count(), 0, 'no Optimize with AI is left');
for (const field of ['Search title', 'Description'])
  assert.equal(
    await view.getByRole('button', { name: `Write with AI: ${field}`, exact: true }).count(),
    1,
    `Write with AI is on the ${field} field`
  );
// An overlong title and description are cut after each platform's own number of lines, in Chinese and in a word too
// long for a line too.
await row('About').click();
await eventually(async () => assert.equal(await surfaceShown('Search result'), true));
for (const long of [
  'WHEEL THROWING, HAND BUILDING AND GLAZING CLASSES FOR EVERY LEVEL, ALL YEAR ROUND. '.repeat(4),
  '河畔陶艺工作室全年开设拉坯与手工成型课程'.repeat(15),
  'MWPottery'.repeat(35)
]) {
  // A search title has a shorter limit than a description.
  const seoTitle = long.slice(0, 120).trim();
  await apply([{ type: 'page.update', pageId: about.id, seoTitle, description: long.slice(0, 300).trim() }], 'Long text');
  await surface('Link preview').click();
  await choosePlatform('Facebook');
  await eventually(async () => assert.equal(await card('Facebook').locator('.share-card-title').textContent(), seoTitle));
  for (const [platform, titleLines, descLines] of [
    ['Facebook', 2, 1],
    ['X', 1, 0],
    ['LinkedIn', 2, 0],
    ['WhatsApp', 2, 2],
    ['Slack', 2, 3]
  ]) {
    await choosePlatform(platform);
    const v = await cardDrawn(platform);
    const lines = (t) => Math.round(t.height / t.line);
    assert.equal(lines(v.title), titleLines, `${platform}: the title keeps ${titleLines} (${JSON.stringify(v.title)})`);
    assert.ok(v.title.cut, `${platform}: and is cut`);
    if (descLines) {
      assert.equal(lines(v.desc), descLines, `${platform}: the description keeps ${descLines} (${JSON.stringify(v.desc)})`);
      assert.ok(v.desc.cut, `${platform}: and the description is cut`);
    }
  }
  const across = await view.locator('.seo-scroll').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  assert.ok(across.scroll <= across.client, `long text in the link preview: nothing scrolls sideways (${JSON.stringify(across)})`);
}
await win.screenshot({ path: join(SHOTS, 'seo-view-cards-long.png') });
// The cards are samples of other apps: the editor's appearance doesn't colour them.
const grounds = async () => {
  // The stage only mounts the selected platform. Visit each tab in turn, just as for the card sizes.
  const colours = [];
  for (const platform of ['Facebook', 'X', 'LinkedIn', 'WhatsApp', 'Slack']) {
    await choosePlatform(platform);
    colours.push((await cardDrawn(platform)).colours);
  }
  await choosePlatform('Facebook');
  return colours;
};
const editorGround = () => win.evaluate(() => getComputedStyle(document.body).backgroundColor);
const editorBefore = await editorGround();
const groundsBefore = await grounds();
const editorQuiet = () =>
  win.evaluate(() => {
    const sample = document.createElement('span');
    sample.style.color = 'var(--text-3)';
    document.body.append(sample);
    const color = getComputedStyle(sample).color;
    sample.remove();
    return color;
  });
assert.equal(groundsBefore[1][2].split(' on ')[0], await editorQuiet(), 'X’s host uses the editor’s quiet ink outside its card');
const appearance = await win.evaluate(() => document.documentElement.getAttribute('data-appearance'));
await win.evaluate((t) => document.documentElement.setAttribute('data-appearance', t === 'dark' ? 'light' : 'dark'), appearance);
await win.screenshot({ path: join(SHOTS, 'seo-view-cards-other-appearance.png') });
await eventually(async () => assert.notEqual(await editorGround(), editorBefore, 'the editor’s own colours change'));
const groundsAfter = await grounds();
assert.deepEqual(
  groundsAfter.map((colours, index) => (index === 1 ? colours.slice(0, 2) : colours)),
  groundsBefore.map((colours, index) => (index === 1 ? colours.slice(0, 2) : colours)),
  'the cards keep their own colours'
);
assert.equal(groundsAfter[1][2].split(' on ')[0], await editorQuiet(), 'X’s host follows the editor’s quiet ink');
assert.notEqual(groundsAfter[1][2], groundsBefore[1][2], 'X’s host changes with the editor');
await win.evaluate(
  (t) =>
    t === null ? document.documentElement.removeAttribute('data-appearance') : document.documentElement.setAttribute('data-appearance', t),
  appearance
);
// The Inspector shows one platform at a time, shrunk as one piece to the room it has.
await apply(
  [
    {
      type: 'page.update',
      pageId: about.id,
      seoTitle: documents[0].seoTitle,
      description: 'A pottery studio by the river, with wheel and hand-building classes for every level.'
    }
  ],
  'Short text again'
);
await surface('Search result').click();
// In a 1280px window, with both side panels open, the computer's result still fits whole, laid out at the width it is
// measured against.
await row('About').click();
await eventually(async () => assert.equal(await surfaceShown('Search result'), true));
await win.setViewportSize({ width: 1280, height: 800 });
await eventually(async () => assert.equal(await win.evaluate(() => window.innerWidth), 1280));
// The right panel stepped aside for the view (#2899); the author shows it with its shortcut.
if (!(await dockShown())) await win.keyboard.press(`${MOD}+Shift+Backslash`);
await eventually(async () => assert.equal(await dockShown(), true, 'the right panel is open'));
await eventually(() => noSidewaysScroll('a 1280px window'));
await win.screenshot({ path: join(SHOTS, 'seo-view-1280.png') });
// A title too long for either screen is cut where it was measured: one line on a computer, two on a phone, each ending
// where the browser can set it, with the "…" and no wrapping of its own.
const longTitle = 'Hand-thrown pottery classes, kiln hire and open studio weekends beside the river for beginners and regulars alike';
await apply([{ type: 'page.update', pageId: about.id, seoTitle: longTitle }], 'A long title');
for (const [name, count, column] of [
  ['Computer', 1, 600],
  ['Phone', 2, 320]
]) {
  await screen(name).click();
  await eventually(async () => {
    const shown = await drawn();
    assert.equal(shown.column, column);
    assert.equal(shown.lines.length, count, `${name}: ${JSON.stringify(shown.lines)}`);
    assert.match(shown.lines.at(-1).text, /…$/, `${name}: cut with an ellipsis`);
    assert.ok(
      shown.lines.every((l) => l.height === 26 && l.fits),
      `${name}: each line is one line, inside the column (${JSON.stringify(shown.lines)})`
    );
  });
}
await screen('Computer').click();
const scaledComputerResult = () =>
  eventually(async () => {
    const result = await drawn();
    assert.ok(result.scale < 1, 'the page is scaled down');
    assert.equal(result.width, 640, 'and still laid out at its real width');
    await noSidewaysScroll('a narrow window');
  });
await scaledComputerResult();
// When there is too little room to read the complete sample, the view shows the site's result at a readable size.
await win.setViewportSize({ width: 1060, height: 800 });
await eventually(async () => {
  const result = await drawn();
  assert.equal(result.compact, true, 'the result uses the compact layout');
  assert.deepEqual(result.order, ['document'], 'only the site’s result is needed');
  await noSidewaysScroll('a compact window');
});
await win.screenshot({ path: join(SHOTS, 'seo-view-narrow.png') });
await win.setViewportSize({ width: 1280, height: 800 });
if (!(await dockShown())) await win.keyboard.press(`${MOD}+Shift+Backslash`);
await scaledComputerResult();
// A line the browser sets wider than it was measured (here, letters pushed apart) is narrowed to its column: still one
// line each, and let go again once it fits. (Pressing the dark toggle draws the page again.)
const squeezed = () =>
  view
    .locator('.serp .serp-title-text')
    .evaluateAll((els) => els.map((el) => ({ over: el.offsetWidth > el.parentElement.clientWidth, squeeze: el.style.transform })));
const spread = await win.addStyleTag({ content: '.serp .serp-title-text { letter-spacing: 3px; }' });
await darkResults.click();
await eventually(async () => {
  const lines = await squeezed();
  assert.ok(
    lines.some((l) => l.over) && lines.every((l) => !l.over || /^scaleX\(0\./.test(l.squeeze)),
    `the wide line is narrowed: ${JSON.stringify(lines)}`
  );
  assert.ok(
    (await drawn()).lines.every((l) => l.height === 26 && l.fits),
    'inside the column, on its own line'
  );
});
await spread.evaluate((el) => el.remove());
await darkResults.click();
await eventually(async () =>
  assert.ok(
    (await squeezed()).every((l) => !l.over && !l.squeeze),
    'a line that fits is left as set'
  )
);
// A right-to-left title reads right to left, so its "…" falls at its end; the page around it does not turn.
await apply(
  [
    {
      type: 'page.update',
      pageId: about.id,
      seoTitle: 'קורסי קדרות ליד הנהר: סדנאות סוף שבוע, השכרת תנור ושיעורים למתחילים ולוותיקים כאחד לאורך כל השנה'
    }
  ],
  'A Hebrew title'
);
const directions = () =>
  view
    .locator('.serp')
    .evaluate((el) => [el, el.querySelector('.serp-title'), el.querySelector('.serp-url')].map((n) => getComputedStyle(n).direction));
await eventually(async () => assert.deepEqual(await directions(), ['ltr', 'rtl', 'ltr']));
await apply([{ type: 'page.update', pageId: about.id, seoTitle: documents[0].seoTitle }], 'The title back');
// A dated post's title and description are cut exactly where the shared measurements cut them, on each screen.
const longDescription =
  'Throw, glaze and fire with us at the spring open studio, with free taster sessions all weekend, a kiln tour, family clay tables, and tea on the riverside deck.';
await apply(
  [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', seoTitle: longTitle, description: longDescription }],
  'Long post text'
);
await row('Spring open studio').click();
for (const [name, lines, description] of [
  [
    'Computer',
    ['Hand-thrown pottery classes, kiln hire and open studio weekends…'],
    'Throw, glaze and fire with us at the spring open studio, with free taster sessions all weekend, a kiln tour, family clay tables, and tea…'
  ],
  [
    'Phone',
    ['Hand-thrown pottery classes, kiln', 'hire and open studio weekends…'],
    'Throw, glaze and fire with us at the spring open studio, with free taster sessions all…'
  ]
]) {
  await screen(name).click();
  await eventually(async () =>
    assert.deepEqual(
      (await drawn()).lines.map((l) => l.text),
      lines,
      `${name}: the title’s lines`
    )
  );
  assert.equal(await view.locator('.serp .serp-desc').innerText(), `Mar 2, 2027 — ${description}`, `${name}: the description`);
}
await screen('Computer').click();
await apply(
  [
    {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_spring',
      seoTitle: documents[1].seoTitle,
      description: 'Throw, glaze and fire with us at the spring open studio, with free taster sessions all weekend.'
    }
  ],
  'The post’s text back'
);
await row('About').click();
await win.setViewportSize({ width: 1440, height: 900 });

step('a post’s search settings edited in the view, with no post open in the writer (#703)');
const settings = view.locator('.seo-settings');
const viewField = (name) => settings.getByLabel(name, { exact: true });
const viewMeter = (kind) => settings.locator(`.seo-meter[data-meter="${kind}"]`);
const viewSwitch = (name) => settings.getByRole('switch', { name });
const entryNow = async (id) => (await snapshot()).state.collections.posts.entries[id];
/**
 * The newest step is `label`, as History keeps it (once it has recorded it, which can be just after the change itself),
 * and the editor has heard of it too: its Undo button names it.
 */
const lastStep = (label) =>
  eventually(async () => {
    assert.equal((await snapshot()).history.undoLabel, label);
    assert.equal(
      await win
        .locator('.toolbar')
        .getByRole('button', { name: `Undo ${label}`, exact: true })
        .count(),
      1,
      `the editor has heard of “${label}”`
    );
  });
const toasts = async () => (await win.locator('.toast').allInnerTexts()).join('\n');
assert.equal(await win.locator('.post-writer-holder .post-page').count(), 0, 'no post is open in the writer');
await row('Spring open studio').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Spring open studio'));
await eventually(async () => assert.equal(await surfaceShown('Search result'), true));
assert.deepEqual(
  await settings.getByRole('heading', { level: 3 }).allTextContents(),
  ['Search result', 'Sharing', 'Search visibility', 'Structured data'],
  'the post’s settings are grouped under their own headings'
);
const titleBox = viewField('Search title');
assert.equal(await titleBox.inputValue(), 'Spring open studio at Riverside', 'the title field shows the saved title');
// Each keystroke reaches the result and the meter; nothing is saved while it is typed.
await titleBox.fill('');
await titleBox.pressSequentially('Glaze');
await eventually(async () =>
  assert.equal(await result('desktop').locator('.serp-title').innerText(), 'Glaze', 'the result follows the title as it is typed')
);
assert.equal(await viewMeter('title').innerText(), 'Short (5 characters, aim for 15–60)', 'and so does the meter');
await titleBox.pressSequentially(' weekend');
await peekScreen('Phone');
await eventually(async () => assert.equal(await result('mobile').locator('.serp-title').innerText(), 'Glaze weekend'));
await peekScreen('Computer');
assert.equal(await viewMeter('title').innerText(), 'Short (13 characters, aim for 15–60)');
assert.equal((await entryNow('en_spring')).seo.title, 'Spring open studio at Riverside', 'nothing is saved while it is typed');
await titleBox.press('Escape');
await eventually(async () =>
  assert.equal(await titleBox.inputValue(), 'Spring open studio at Riverside', 'Escape puts the saved title back')
);
await eventually(async () =>
  assert.equal(await result('desktop').locator('.serp-title').innerText(), 'Spring open studio at Riverside', 'in the result too')
);
assert.match(await viewMeter('title').innerText(), /\(31 characters/);
// Saved as the writer saves it: trimmed, as a step named as the writer names it.
await titleBox.fill('  Glaze weekend at Riverside  ');
await titleBox.press('Enter');
await eventually(async () =>
  assert.equal((await entryNow('en_spring')).seo.title, 'Glaze weekend at Riverside', 'Enter saves the title, trimmed')
);
await lastStep('Change post browser title');
await eventually(async () => assert.equal(await titleBox.inputValue(), 'Glaze weekend at Riverside'));
const descriptionBox = viewField('Description');
await descriptionBox.fill('Throw, glaze and fire with us this spring.');
await eventually(async () =>
  assert.ok(
    (await result('desktop').locator('.serp-desc').innerText()).includes('Throw, glaze and fire with us this spring.'),
    'the result follows the description as it is typed'
  )
);
assert.equal(await viewMeter('description').innerText(), 'Short (42 characters, aim for 50–160)');
assert.match(
  (await entryNow('en_spring')).seo.description,
  /^Throw, glaze and fire with us at the spring open studio/,
  'nothing is saved while it is typed'
);
await descriptionBox.press('Tab');
await eventually(async () =>
  assert.equal((await entryNow('en_spring')).seo.description, 'Throw, glaze and fire with us this spring.', 'leaving the field saves it')
);
await lastStep('Change post description');
// The canonical URL, followed by the link preview as it is typed.
await surface('Link preview').click();
const canonicalBox = viewField('Canonical URL');
await canonicalBox.fill('https://journal.example/spring/');
await eventually(async () =>
  assert.equal(
    await card('Facebook').locator('.share-card-host').innerText(),
    'journal.example',
    'the card follows the canonical URL as it is typed'
  )
);
assert.equal((await entryNow('en_spring')).seo.canonical, undefined, 'nothing is saved while it is typed');
await canonicalBox.press('Escape');
await eventually(async () =>
  assert.equal(
    await card('Facebook').locator('.share-card-host').innerText(),
    'riverside.example',
    'Escape puts the post’s own address back'
  )
);
assert.equal(await canonicalBox.inputValue(), '');
await canonicalBox.fill('https://journal.example/spring/');
await canonicalBox.press('Enter');
await eventually(async () => assert.equal((await entryNow('en_spring')).seo.canonical, 'https://journal.example/spring/'));
await lastStep('Change post canonical URL');
await canonicalBox.fill('');
await canonicalBox.press('Enter');
await eventually(async () => assert.equal((await entryNow('en_spring')).seo.canonical, undefined));
await lastStep('Clear post canonical URL');
// The sharing image, chosen and put back to the default.
const sharing = settings.locator('[data-seo-field="socialImage"]');
await sharing.getByRole('button', { name: /^(?:Change|Choose image|Choose for this post)…$/ }).click();
await win.locator('.insp-image-pop').getByRole('listbox', { name: 'Your images' }).getByRole('option').first().click();
const picture = await eventually(async () => {
  const id = (await entryNow('en_spring')).seo.socialImage;
  assert.ok(id && (await snapshot()).state.assets.assets[id]?.kind === 'image', 'the library picture is chosen');
  return id;
});
await eventually(async () => assert.equal((await entryNow('en_spring')).seo.socialImage, picture));
await lastStep('Change post sharing image');
await sharing.getByRole('button', { name: /Use the (featured|site’s) image/ }).click();
await eventually(async () => assert.equal((await entryNow('en_spring')).seo.socialImage, undefined));
await lastStep('Use the default sharing image');
// A tall picture of the post's own is said to be cropped under its field, which is described by the note (#2166).
await apply(
  [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', socialImage: ownImport.assetIds[0] }],
  'A tall post image'
);
await eventually(async () => assert.equal(await sharing.getByText(CROPPED).count(), 1, 'the post field says its tall picture is cropped'));
assert.equal(
  await sharing
    .getByRole('group', { name: /^Sharing image:/ })
    .evaluate((el) => document.getElementById(el.getAttribute('aria-describedby'))?.textContent),
  CROPPED,
  'the image group is described by the crop warning'
);
await apply([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', socialImage: null }], 'The default again');
await eventually(async () => assert.equal(await sharing.getByText(CROPPED).count(), 0, 'and nothing once it shows the wide default'));
// Both visibility switches, which the structured data's status follows.
await surface('Structured data').click();
await eventually(async () => assert.equal(await view.locator('[data-status="search"] dd').innerText(), 'May list it'));
for (const [name, field, status, on, label] of [
  [
    'Hide from search engines',
    'noindex',
    'search',
    'Asked not to list it',
    ['Hide post from search engines', 'Show post to search engines']
  ],
  [
    'Hide from site search',
    'searchHidden',
    'siteSearch',
    'Hidden from site search',
    ['Hide post from site search', 'Show post in site search']
  ]
]) {
  await viewSwitch(name).click();
  await eventually(async () => assert.equal((await entryNow('en_spring')).seo[field], true, `${name} is saved`));
  await lastStep(label[0]);
  await eventually(async () =>
    assert.equal(await view.locator(`[data-status="${status}"] dd`).innerText(), on, `the status follows ${name}`)
  );
  await viewSwitch(name).click();
  await eventually(async () => assert.equal((await entryNow('en_spring')).seo[field] ?? false, false, `${name} is turned off again`));
  await lastStep(label[1]);
}
// Another post never shows the text typed for this one, even text kept for being too long to save.
await surface('Search result').click();
await titleBox.fill('A'.repeat(130));
await titleBox.press('Tab');
await eventually(async () => assert.equal(await titleBox.getAttribute('aria-invalid'), 'true', 'text too long to save stays, marked'));
await eventually(async () =>
  assert.equal(
    await result('desktop')
      .locator('.serp-title')
      .innerText()
      .then((t) => t.startsWith('AAAA')),
    true,
    'and the result shows it'
  )
);
await row('Winter hours').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Winter hours'));
await eventually(async () => assert.equal(await titleBox.inputValue(), '', 'Winter’s title field shows its own title, none'));
assert.equal(await titleBox.getAttribute('aria-invalid'), null);
assert.match(await result('desktop').locator('.serp-title').innerText(), /^Winter hours/, 'its result shows its own default title');
assert.match(await viewMeter('title').innerText(), /^Default:/);
assert.equal(await descriptionBox.inputValue(), '', 'and its own description, none');
assert.equal((await entryNow('en_spring')).seo.title, 'Glaze weekend at Riverside', 'the text too long to save was never saved');
await row('Spring open studio').click();
await eventually(async () => assert.equal(await titleBox.inputValue(), 'A'.repeat(130), 'back on the post, its refused draft is kept'));
await eventually(async () =>
  assert.ok((await result('desktop').locator('.serp-title').innerText()).startsWith('AAAA'), 'the refused draft is previewed again')
);
await titleBox.press('Escape');
await eventually(async () => assert.equal(await titleBox.inputValue(), 'Glaze weekend at Riverside', 'Escape restores the saved title'));
await eventually(async () => assert.equal(await result('desktop').locator('.serp-title').innerText(), 'Glaze weekend at Riverside'));
await win.screenshot({ path: join(SHOTS, 'seo-view-post-settings.png') });
await row('Winter hours').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Winter hours'));

step('the rail entry again leaves the view: the canvas is back as it was, the same preview and the same selection');
await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), false, 'the view goes'));
assert.equal(await canvasInert(), false, 'the canvas takes input again');
assert.equal(await frameKept(), true, 'the preview’s frame stayed loaded under the view');
await eventually(async () => assert.equal(await inspected.innerText(), sectionName, 'Home’s section is still selected'));
assert.equal(await dockShown(), true, 'the right panel shows with the canvas');
assert.equal(await placeShown.innerText(), home.title, 'and the toolbar names Home');
assert.equal(await win.getByRole('radio', { name: 'Edit', exact: true }).isDisabled(), false, 'the mode can change again');
assert.equal(await crumbs.count(), 1, 'and the status bar leads to the section again');

step('the Mode switch offers Edit and Preview only, and neither it nor the command menu offers them while the view is open (#2887)');
assert.deepEqual(await canvasControls(), { mode: 1, presets: 1, width: 1, zoom: 1 }, 'the canvas’s controls are back with the canvas');
assert.deepEqual(await modeGroup.getByRole('radio').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))), [
  'Edit',
  'Preview'
]);
await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), true));
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Winter hours', 'on the document it had chosen'));
assert.equal(await modeGroup.count(), 0, 'no Mode switch over the view');
await win.keyboard.press(`${MOD}+K`);
await cmdk.waitFor();
await win.keyboard.type('Switch to');
await eventually(async () => assert.ok((await cmdk.getByRole('option').count()) > 0, 'the menu lists what matches'));
assert.equal(await cmdk.getByRole('option', { name: /^Switch to (editing|preview)/ }).count(), 0, 'nor a command to switch modes');
await win.keyboard.press('Escape');
await cmdk.waitFor({ state: 'detached' });
await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), false));
await win.keyboard.press(`${MOD}+K`);
await cmdk.waitFor();
await win.keyboard.type('Switch to preview');
await eventually(async () =>
  assert.equal(
    await cmdk.getByRole('option', { name: /^Switch to preview/ }).count(),
    1,
    'with the canvas back, the command is offered again'
  )
);
await win.keyboard.press('Escape');
await cmdk.waitFor({ state: 'detached' });
assert.equal(await modeButton('Edit').getAttribute('aria-checked'), 'true', 'the canvas is in Edit');
await eventually(async () => assert.equal(await inspected.innerText(), sectionName, 'with Home’s section selected'));

step('the chosen document survives switching away and back, another panel leaves the view, and hiding the sidebar does not (#2886)');
await rail('seo').click();
await eventually(async () =>
  assert.equal(await view.locator('.seo-title').innerText(), 'Winter hours', 'the view opens on the post it had chosen')
);
await rail('layers').click();
await eventually(async () => assert.equal(await holder.isVisible(), false, 'Layers takes the sidebar and the canvas shows'));
assert.equal(await canvasInert(), false);
await eventually(async () => assert.equal(await inspected.innerText(), sectionName));
await rail('seo').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Winter hours'));
await win.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
const sidebar = win.locator('#editor-sidebar');
/** The SEO view still in front, on the post it had chosen, with its list hidden or shown. */
const seoHeld = async (how, listShown) => {
  await eventually(async () =>
    assert.equal(await sidebar.isVisible(), listShown, `${how}: the sidebar is ${listShown ? 'shown' : 'hidden'}`)
  );
  if (listShown) assert.equal(await rail('seo').getAttribute('aria-pressed'), 'true', `${how}: on the SEO list, not Pages`);
  assert.equal(await holder.isVisible(), true, `${how}: the view stays`);
  assert.equal(await view.locator('.seo-title').innerText(), 'Winter hours', `${how}: on the same post`);
  assert.equal(await modeGroup.count(), 0, `${how}: no Mode switch, the canvas is still covered`);
  assert.equal(await canvasInert(), true, `${how}: the canvas stays out of reach`);
  assert.equal(await frameKept(), true, `${how}: the preview is still the one it was`);
};
await win.keyboard.press(`${MOD}+\\`);
await seoHeld('the sidebar shortcut', false);
await win.keyboard.press(`${MOD}+\\`);
await seoHeld('the sidebar shortcut again', true);
// With the mouse (#2966): the seam's width menu hides the sidebar, and the rail's SEO button brings its list back.
await win.getByRole('button', { name: 'Sidebar width' }).click();
await win.getByRole('menuitem', { name: 'Hide sidebar' }).click();
await seoHeld('the seam’s Hide sidebar', false);
await rail('seo').click();
await seoHeld('the rail’s SEO button', true);
const splitter = win.getByRole('separator', { name: 'Resize sidebar' });
await splitter.focus();
await win.keyboard.press('Enter');
await seoHeld('Enter on the sidebar’s splitter', false);
await splitter.focus();
await win.keyboard.press('Enter');
await seoHeld('Enter on the splitter again', true);

step(
  'the toolbar names the view, with no page list, and a page chosen in the command menu puts it away and opens that page, its list hidden or not'
);
await eventually(async () => assert.equal(await holder.isVisible(), true));
await win.keyboard.press(`${MOD}+\\`);
await seoHeld('hidden before choosing a page', false);
assert.equal(await placeShown.innerText(), 'SEO', 'the toolbar names the SEO view');
assert.equal(await win.locator('.toolbar button.toolbar-page').count(), 0, 'with no page list while it is open (#2888)');
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor();
await win.keyboard.type('About');
await win.locator('.cmdk [role="option"]', { hasText: 'Go to About' }).first().click();
await eventually(async () => assert.equal(await holder.isVisible(), false, 'the view goes'));
await eventually(async () => assert.equal(await placeShown.innerText(), 'About', 'About is open'));
await eventually(async () => assert.equal(await sidebar.isVisible(), true, 'the sidebar shows again'));
assert.equal(await rail('pages').getAttribute('aria-pressed'), 'true', 'with the Pages list beside it');

step('Preview in site chosen in the writer, then the SEO view opened before it saves: the preview never begins');
await rail('posts').click();
await win.locator('.entry-list .entry-list-title', { hasText: 'Spring open studio' }).click();
await eventually(async () => assert.equal(await win.locator('.post-writer-holder').isVisible(), true, 'the writer shows the post'));
assert.equal(await modeGroup.count(), 0, 'no Mode switch over the writer');
await win.keyboard.press(`${MOD}+K`);
await cmdk.waitFor();
await cmdk.getByRole('combobox').fill('Switch to');
await eventually(async () => assert.ok((await cmdk.getByRole('option').count()) > 0, 'the menu lists what matches'));
assert.equal(
  await cmdk.getByRole('option', { name: /^Switch to (editing|preview)/ }).count(),
  0,
  'nor a command to switch modes over the writer'
);
await win.keyboard.press('Escape');
await cmdk.waitFor({ state: 'detached' });
// Left alone, the writer's Preview in site previews the post once the writer has saved it, with the canvas's controls.
await win.getByRole('button', { name: 'Preview in site' }).click();
// Preview puts the sidebar away for the canvas (#4051): the Previewing bar has the way back to writing.
await eventually(async () =>
  assert.equal(
    await win.locator('.preview-pill').getByRole('button', { name: 'Back to writing' }).isVisible(),
    true,
    'the post is previewed'
  )
);
await eventually(async () =>
  assert.deepEqual(await canvasControls(), { mode: 1, presets: 1, width: 1, zoom: 1 }, 'the canvas’s controls are back for the preview')
);
assert.equal(await modeButton('Preview').getAttribute('aria-checked'), 'true');
await win.locator('.preview-pill').getByRole('button', { name: 'Back to writing' }).click();
await eventually(async () => assert.equal(await win.locator('.post-writer-holder').isVisible(), true, 'back in the writer'));
// Now both in one task, so the view opens while the writer's save for the preview is still on its way.
const writingAtClick = await win.evaluate(() => {
  [...document.querySelectorAll('.post-writer-holder button')].find((b) => b.textContent.trim() === 'Preview in site').click();
  const writing = !document.querySelector('.post-writer-holder').hidden;
  document.querySelector('.rail [data-rail="seo"]').click();
  return writing;
});
assert.equal(writingAtClick, true, 'Preview in site was chosen from the writer');
await eventually(async () => assert.equal(await holder.isVisible(), true, 'the view is open'));
await eventually(async () =>
  assert.equal(
    await win.locator('.canvas-holder .canvas.edit-mode').count(),
    1,
    'the post’s preview never began, so the canvas under the view is in Edit'
  )
);
await rail('posts').click();
await eventually(async () => assert.equal(await win.locator('.post-writer-holder').isVisible(), true, 'the writer is back'));
assert.equal(await win.locator('.posts-previewing').count(), 0, 'with no preview begun');
assert.equal(await win.getByRole('button', { name: 'Preview in site' }).isEnabled(), true, 'and Preview in site ready to choose again');

step('a post’s search settings edited in the view with the writer open on it (#703)');
const writerHolder = win.locator('.post-writer-holder');
// With the writer holding another post, a title saved in the view is the view's post's alone.
assert.equal(await writerHolder.locator('.post-title-input').inputValue(), 'Spring open studio', 'the writer holds Spring');
await rail('seo').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Winter hours'));
await viewField('Search title').fill('Winter hours by the river');
await viewField('Search title').press('Enter');
await eventually(async () =>
  assert.equal((await entryNow('en_winter')).seo?.title, 'Winter hours by the river', 'saved to the post chosen in the view')
);
assert.equal((await entryNow('en_spring')).seo.title, 'Glaze weekend at Riverside', 'never to the post the writer holds');
await lastStep('Change post browser title');
await rail('posts').click();
await win.locator('.post-row', { hasText: 'Winter hours' }).click({ position: { x: 48, y: 12 } });
await eventually(async () =>
  assert.equal(await writerHolder.locator('.post-title-input').inputValue(), 'Winter hours', 'the writer holds Winter')
);
// The post's Search & sharing settings are beside the writer, in the Inspector (#5309).
const writerSeo = win.locator('#dock-panel-inspect .post-entry-details .post-seo');
await writerSeo.locator('.section-head').first().click();
const writerField = (name) => writerSeo.getByLabel(name, { exact: true });
assert.equal(await writerField('Search title').inputValue(), 'Winter hours by the river', 'the writer shows the title saved in the view');
// Saved in the writer, it shows in the view.
await writerField('Search title').fill('Winter hours at the studio');
await writerField('Search title').press('Enter');
await eventually(async () => assert.equal((await entryNow('en_winter')).seo?.title, 'Winter hours at the studio'));
await rail('seo').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Winter hours'));
await eventually(async () =>
  assert.equal(await viewField('Search title').inputValue(), 'Winter hours at the studio', 'a title saved in the writer shows in the view')
);
assert.equal(await result('desktop').locator('.serp-title').innerText(), 'Winter hours at the studio');
// Saved in the view, it shows in the writer.
await viewField('Search title').fill('Short winter days');
await viewField('Search title').press('Enter');
await eventually(async () => assert.equal((await entryNow('en_winter')).seo?.title, 'Short winter days'));
await lastStep('Change post browser title');
await eventually(async () =>
  assert.equal(await writerField('Search title').inputValue(), 'Short winter days', 'a title saved in the view shows in the writer')
);
/** Show the writer and press one of its buttons in one go, while a field of the view still has the text typed in it. */
const pressInWriterWhileTyping = (button) =>
  win.evaluate((name) => {
    const typing = !!document.activeElement?.closest('.seo-view .seo-settings');
    document.querySelector('.rail [data-rail="posts"]').click();
    const bar = document.querySelector('.post-writer-holder .post-bar');
    const action =
      name === 'Save draft'
        ? bar.querySelector('.post-bar-more')
        : [...bar.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
    if (!action) throw new Error(`No writer action for ${name}`);
    action.click();
    return typing;
  }, button);
// Save draft, pressed before anything saved the description typed in the view, keeps it.
await viewField('Description').fill('Long nights at the wheel.');
assert.equal(await pressInWriterWhileTyping('Save draft'), true, 'the description was still being typed in the view');
await win.getByRole('menuitem', { name: 'Save draft', exact: true }).click();
await eventually(async () =>
  assert.equal((await entryNow('en_winter')).seo?.description, 'Long nights at the wheel.', 'Save draft keeps what was typed in the view')
);
await eventually(async () => assert.match(await toasts(), /Saved as a draft\./, 'and says it saved'));
assert.notEqual((await entryNow('en_winter')).draft, false, 'the post is still a draft');
await eventually(async () =>
  assert.equal(await writerField('Description').inputValue(), 'Long nights at the wheel.', 'the writer shows the description')
);
// The writer queues the post for the next website publish with the title typed in the SEO view.
await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), true));
await viewField('Search title').fill('Winter hours, shorter days');
assert.equal(await pressInWriterWhileTyping('Add to next publish'), true, 'the title was still being typed in the view');
// The review covers the missing excerpt and featured image, after the title typed in the SEO view is saved (#3032).
const review = win.getByRole('dialog', { name: 'Add this post to the next publish?', exact: true });
await eventually(async () => assert.equal(await review.isVisible(), true, 'the review reports what is missing'), 20000);
assert.equal((await entryNow('en_winter')).seo.title, 'Winter hours, shorter days', 'the title was saved before the question');
await review.getByRole('button', { name: 'Add to next publish', exact: true }).click();
await eventually(async () =>
  assert.equal((await entryNow('en_winter')).draft, false, 'adding to the next publish takes the post out of drafts')
);
assert.equal((await entryNow('en_winter')).seo.title, 'Winter hours, shorter days', 'with the title typed in the view');
// History names the step once it has recorded it, which can be just after the post itself changed.
await eventually(async () => {
  const lastSteps = (await snapshot()).history.entries
    .filter((e) => e.applied)
    .map((e) => e.label)
    .slice(-2);
  assert.deepEqual(
    lastSteps,
    ['Change post browser title', 'Add post to next publish'],
    'the view’s change is saved before the post is queued'
  );
});
await eventually(async () => assert.equal(await writerField('Search title').inputValue(), 'Winter hours, shorter days'));
// An address the view refused is still the post’s: Move to drafts waits, and says where to look.
await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), true));
const viewCanonical = viewField('Canonical URL');
await viewCanonical.fill('journal.example/winter');
await viewCanonical.press('Tab');
await eventually(async () =>
  assert.equal(await viewCanonical.getAttribute('aria-invalid'), 'true', 'the view keeps the address it refused')
);
await rail('posts').click();
await eventually(async () => assert.equal(await writerHolder.isVisible(), true));
await writerHolder.getByRole('button', { name: 'More post actions', exact: true }).click();
await win.getByRole('menuitem', { name: /^Move to drafts/ }).click();
await eventually(async () =>
  assert.match(
    await toasts(),
    /Part of the post is not saved yet, so it stays as it is\. See its search settings in the SEO view\./,
    'Move to drafts says where the unsaved text is'
  )
);
assert.equal((await entryNow('en_winter')).draft, false, 'the post stays published');
await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), true));
await viewCanonical.click();
await viewCanonical.press('Escape');
await eventually(async () => assert.equal(await viewCanonical.getAttribute('aria-invalid'), null, 'Escape lets the refused address go'));
assert.equal(await viewCanonical.inputValue(), '');
await rail('posts').click();
await eventually(async () => assert.equal(await writerHolder.isVisible(), true));
await writerHolder.getByRole('button', { name: 'More post actions', exact: true }).click();
await win.getByRole('menuitem', { name: /^Move to drafts/ }).click();
await eventually(async () => assert.notEqual((await entryNow('en_winter')).draft, false, 'then it moves to drafts'));
assert.equal((await entryNow('en_winter')).seo.canonical, undefined, 'and no address was saved');
// Its notices go before the next step looks at what is painted where the Preview pill sits, which is where they show.
// An error stays until it is dismissed; the rest may also go in their own time.
await eventually(async () => {
  const dismissals = win.locator('.toast').getByRole('button', { name: 'Dismiss notice' });
  if (await dismissals.count()) await dismissals.first().click({ timeout: 2000 });
  assert.equal(await win.locator('.toast').count(), 0, 'the notices have gone');
}, 15000);

step('opened from Preview, the view covers the canvas’s own controls, and leaving it returns to the same Preview');
await rail('pages').click();
await modeButton('Preview').click();
await eventually(async () => assert.equal(await win.locator('.preview-pill').isVisible(), true, 'the page is previewed'));
await win.keyboard.press(`${MOD}+K`);
await cmdk.waitFor();
await win.keyboard.type('SEO panel');
await eventually(async () =>
  assert.equal(await cmdk.getByRole('option', { name: /^Show the SEO panel/ }).getAttribute('aria-selected'), 'true')
);
await win.keyboard.press('Enter');
await eventually(async () => assert.equal(await holder.isVisible(), true, 'the command menu opens the view'));
assert.deepEqual(
  await canvasControls(),
  { mode: 0, presets: 0, width: 0, zoom: 0 },
  'over a Preview too, the canvas’s controls leave the toolbar'
);
// The pill sits where the view is drawn: what is painted there is the view, never the pill (the canvas is inert, so
// it is told apart by its own paint, not by hit-testing).
const pillBox = await win.locator('.preview-pill').boundingBox();
// What the view holds (a results page, white in its own colours) is hidden for the look, so its own paint shows.
await win.locator('.seo-view-holder').evaluate((el) => {
  el.style.background = 'rgb(1, 2, 3)';
  el.firstElementChild.style.visibility = 'hidden';
});
const shot = await win.screenshot({
  clip: { x: pillBox.x + pillBox.width / 2 - 1, y: pillBox.y + pillBox.height / 2 - 1, width: 2, height: 2 }
});
await win.locator('.seo-view-holder').evaluate((el) => {
  el.style.background = '';
  el.firstElementChild.style.visibility = '';
});
const painted = await win.evaluate(async (b64) => {
  const img = new Image();
  img.src = `data:image/png;base64,${b64}`;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  return [...g.getImageData(0, 0, 1, 1).data.slice(0, 3)];
}, shot.toString('base64'));
assert.deepEqual(painted, [1, 2, 3], 'the view paints over the Preview pill');
await win.screenshot({ path: join(SHOTS, 'seo-view-over-preview.png') });
await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), false));
assert.equal(await modeButton('Preview').getAttribute('aria-checked'), 'true', 'the canvas is still in Preview');
await modeButton('Edit').click();

step('a page’s Search & sharing settings sit beside its previews in the view, and typing shows in them before it is saved (#702)');
// About is the page under the view, with nothing selected on it: the Inspector shows its settings once the view goes.
const latest = () =>
  win.evaluate(async () => (await window.builder.project.snapshot()).history.entries.filter((e) => e.applied).at(-1)?.label ?? null);
const aboutPage = async () => (await snapshot()).state.pages[about.id];
const allSaved = () => eventually(async () => assert.equal(await win.locator('.toolbar .save-state').innerText(), 'Saved'));
const inspField = (id) => inspector.locator(`#page-seo-${id}`);
const pageField = (id) => view.locator(`#seo-view-${id}`);
const fieldAlert = (box) =>
  box.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " field ")][1]').locator('[role="alert"]');
const meter = (kind) => view.locator(`.seo-meter[data-meter="${kind}"]`);
const countOf = (box) =>
  box.locator('xpath=ancestor::span[contains(concat(" ", normalize-space(@class), " "), " field-counted ")][1]').locator('.field-count');
await eventually(async () => assert.equal(await inspected.innerText(), 'About', 'the Inspector shows About, the page on the canvas'));
// Search & sharing starts collapsed (#3764); open it once, and the Inspector keeps it open for the rest of the script.
const inspHead = inspector.locator('button.section-head', { hasText: 'Search & sharing' }).first();
if ((await inspHead.getAttribute('aria-expanded')) !== 'true') await inspHead.click();
assert.equal(await inspField('title').inputValue(), documents[0].seoTitle);
await rail('seo').click();
await row('About').click();
await eventually(async () =>
  assert.equal(await pageField('title').inputValue(), documents[0].seoTitle, 'the view’s browser title holds the saved one')
);
assert.equal(
  await inspector.locator('#page-seo-title').count(),
  0,
  'the page’s fields are in one place at a time: the Inspector names the view'
);
for (const id of ['description', 'noindex', 'canonical', 'updated'])
  assert.equal(await pageField(id).count(), 1, `the view has the page’s ${id} setting`);
assert.equal(await view.getByRole('switch', { name: 'Hide from site search' }).count(), 1, 'and whether the site’s own search lists it');
assert.equal(await view.locator('[data-seo-field="socialImage"]').count(), 1, 'and its sharing image');
assert.equal(await view.locator('#page-structured-type').count(), 1, 'and what it is for search engines');
// The surface is chosen before typing, so leaving the field for it can’t save what is being typed.
await surface('Search result').click();
const title = pageField('title');
await title.fill('');
await title.pressSequentially('Pot');
await eventually(async () =>
  assert.equal(await result('desktop').locator('.serp-title').innerText(), 'Pot', 'the result follows each keystroke')
);
assert.match(await meter('title').innerText(), /\(3 characters/, 'and so does the title’s meter');
await title.pressSequentially('tery classes by the river');
await peekScreen('Phone');
await eventually(async () => assert.equal(await result('mobile').locator('.serp-title').innerText(), 'Pottery classes by the river'));
await peekScreen('Computer');
assert.match(await meter('title').innerText(), /\(28 characters/);
assert.equal((await aboutPage()).seo.title, documents[0].seoTitle, 'nothing is saved while it is typed');
await title.press('Escape');
await eventually(async () =>
  assert.equal(await title.inputValue(), documents[0].seoTitle, 'Escape puts the saved title back in the field')
);
await eventually(async () =>
  assert.equal(await result('desktop').locator('.serp-title').innerText(), documents[0].seoTitle, 'and in the result')
);
const description = pageField('description');
await description.fill('Wheel and hand-building classes by the river.');
await eventually(async () =>
  assert.equal(
    await result('desktop').locator('.serp-desc').innerText(),
    'Wheel and hand-building classes by the river.',
    'the description being typed shows in the result'
  )
);
assert.match(await meter('description').innerText(), /\(45 characters/);
await description.press('Escape');
await eventually(async () =>
  assert.ok(
    (await result('desktop').locator('.serp-desc').innerText()).includes(documents[0].description),
    'Escape puts the saved description back'
  )
);
await surface('Link preview').click();
await title.fill('Wheel classes');
await eventually(async () =>
  assert.equal(
    await card('Facebook').locator('.share-card-title').innerText(),
    'Wheel classes',
    'the link preview follows the title being typed'
  )
);
await title.press('Escape');
await eventually(async () => assert.equal(await card('Facebook').locator('.share-card-title').innerText(), documents[0].seoTitle));
const canonical = pageField('canonical');
await canonical.fill('https://journal.example/about/');
await eventually(async () =>
  assert.equal(
    await card('Facebook').locator('.share-card-host').innerText(),
    'journal.example',
    'the link preview follows the canonical URL being typed'
  )
);
assert.equal((await aboutPage()).seo.canonical, undefined, 'nothing is saved while it is typed');
await canonical.press('Escape');
await eventually(async () =>
  assert.equal(
    await card('Facebook').locator('.share-card-host').innerText(),
    'riverside.example',
    'Escape puts the page’s own address back'
  )
);
assert.equal(await canonical.inputValue(), '');
await surface('Search result').click();
await win.screenshot({ path: join(SHOTS, 'seo-view-settings.png') });

step('saved from the view with the Inspector’s operations and labels, and shown in the Inspector (#702)');
await title.fill('Pottery classes by the river');
await title.press('Enter');
await eventually(async () => assert.equal((await aboutPage()).seo.title, 'Pottery classes by the river', 'Enter saves the title'));
assert.equal(await latest(), 'Change browser title (About)', 'under the Inspector’s label');
await view.getByRole('switch', { name: 'Hide from search engines' }).click();
await eventually(async () => assert.equal((await aboutPage()).seo.noindex, true, 'the search engines switch saves'));
assert.equal(await latest(), 'Update page settings (About)');
await view.getByRole('switch', { name: 'Hide from site search' }).click();
await eventually(async () => assert.equal((await aboutPage()).seo.searchHidden, true, 'the site search switch saves'));
assert.equal(await latest(), 'Update page settings (About)');
await pageField('updated').fill('2026-11-20');
await pageField('updated').press('Enter');
await eventually(async () => assert.equal((await aboutPage()).updatedAt, '2026-11-20', 'the revision date saves'));
assert.equal(await latest(), 'Change revision date (About)');
await view.getByRole('button', { name: 'Clear last revised' }).click();
await eventually(async () => assert.equal((await aboutPage()).updatedAt, undefined, 'and clears'));
assert.equal(await latest(), 'Clear revision date (About)');
await view.locator('#page-structured-type').selectOption('Product');
await eventually(async () => assert.equal((await aboutPage()).seo.structuredData?.type, 'Product', 'the page type saves'));
await view.locator('#page-structured-price').fill('129');
await view.locator('#page-structured-price').press('Tab');
await eventually(async () => assert.equal((await aboutPage()).seo.structuredData?.price, '129', 'a structured fact saves'));
assert.equal(await latest(), 'Change price (About)');
// The sidebar’s shortcut, with the description focused, hides and shows the list: the view and what was typed stay.
await description.fill('Wheel and hand-building classes by the river.');
await win.keyboard.press(`${MOD}+\\`);
await eventually(async () => assert.equal(await sidebar.isVisible(), false, 'the shortcut hides the list'));
await win.keyboard.press(`${MOD}+\\`);
await eventually(async () => assert.equal(await sidebar.isVisible(), true, 'and shows it again'));
assert.equal(await holder.isVisible(), true, 'the view stays');
assert.equal(await description.inputValue(), 'Wheel and hand-building classes by the river.', 'with what was typed');
assert.equal(await description.evaluate((el) => el === document.activeElement), true, 'still focused');
assert.notEqual((await aboutPage()).seo.description, 'Wheel and hand-building classes by the river.', 'and not saved by hiding the list');
// Left for the canvas with the description still focused (another rail entry pressed without taking focus), it is saved
// once, as a click away would save it.
await rail('pages').evaluate((el) => el.click());
await eventually(async () => assert.equal(await holder.isVisible(), false, 'another rail entry leaves the view'));
await eventually(async () =>
  assert.equal((await aboutPage()).seo.description, 'Wheel and hand-building classes by the river.', 'what was typed is saved')
);
assert.equal(await latest(), 'Change page description (About)');
await allSaved();
await eventually(async () => assert.equal(await inspected.innerText(), 'About'));
assert.equal(await inspField('title').inputValue(), 'Pottery classes by the river', 'the Inspector shows what the view saved');
assert.equal(await inspField('description').inputValue(), 'Wheel and hand-building classes by the river.');
assert.equal(await inspector.getByRole('switch', { name: 'Hide from search engines' }).isChecked(), true);
assert.equal(await inspector.locator('#page-structured-price').inputValue(), '129');

step('saved from the Inspector, shown in the view; text refused in one place is kept, never dropped, by the other (#702)');
await inspField('title').fill('Pottery at Riverside');
await inspField('title').press('Enter');
await eventually(async () => assert.equal((await aboutPage()).seo.title, 'Pottery at Riverside'));
// A title too long to save, refused in the Inspector, is the view’s to shorten.
const tooLong = `${'Pottery classes '.repeat(8)}`.slice(0, 121);
await inspField('title').fill(tooLong);
await inspField('title').press('Enter');
await eventually(async () => assert.match(await countOf(inspField('title')).innerText(), /^Not saved/, 'the Inspector refuses it'));
await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), true));
await eventually(async () => assert.equal(await title.inputValue(), tooLong, 'the view shows the refused title'));
assert.match(await countOf(title).innerText(), /^Not saved: 121 \/ 120/, 'still refused');
assert.equal((await aboutPage()).seo.title, 'Pottery at Riverside', 'and nothing of it is saved');
await title.press('Escape');
await eventually(async () =>
  assert.equal(await title.inputValue(), 'Pottery at Riverside', 'Escape puts the Inspector’s saved title back in the view')
);
// An address that can’t be a canonical URL, refused in the view while the caret is still in it, goes to the Inspector.
const original = 'https://journal.example/about/';
await canonical.fill(original);
await canonical.press('Enter');
await eventually(async () => assert.equal((await aboutPage()).seo.canonical, original, 'the canonical URL saves'));
assert.equal(await latest(), 'Change canonical URL (About)');
await canonical.fill('journal.example/about');
await rail('pages').evaluate((el) => el.click());
await eventually(async () => assert.equal(await holder.isVisible(), false));
await eventually(async () =>
  assert.equal(await inspField('canonical').inputValue(), 'journal.example/about', 'the Inspector shows the refused address')
);
assert.match(await fieldAlert(inspField('canonical')).innerText(), /Not saved/, 'with why it is not saved');
assert.equal((await aboutPage()).seo.canonical, original, 'nothing of it is saved');
// An undo of the saved address leaves the refused one where it is, and says what is saved now.
assert.ok((await win.evaluate(() => window.builder.project.undo())).ok);
await eventually(async () => assert.equal((await aboutPage()).seo.canonical, undefined, 'the saved address is undone'));
await eventually(async () => assert.match(await fieldAlert(inspField('canonical')).innerText(), /Nothing is saved here yet/));
assert.equal(await inspField('canonical').inputValue(), 'journal.example/about', 'the refused address stays through an undo');
// Back in the view, and on to another page: the refused address is About’s alone.
await rail('seo').click();
await eventually(async () => assert.equal(await canonical.inputValue(), 'journal.example/about', 'the view shows it again'));
assert.match(await fieldAlert(canonical).innerText(), /Not saved/);
await row(home.title).click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), home.title));
assert.equal(await canonical.inputValue(), '', 'Home’s canonical URL is its own');
assert.equal(await fieldAlert(canonical).count(), 0, 'with nothing refused');
await row('About').click();
await eventually(async () => assert.equal(await canonical.inputValue(), 'journal.example/about', 'About keeps its refused address'));
// Corrected to the address the undo took away, it is saved: the edit starts from what is saved now.
await canonical.fill(original);
await canonical.press('Enter');
await eventually(async () => assert.equal((await aboutPage()).seo.canonical, original, 'the corrected address is saved'));
assert.equal(await latest(), 'Change canonical URL (About)');
await eventually(async () => assert.equal(await fieldAlert(canonical).count(), 0, 'with nothing refused'));
await canonical.fill('journal.example/about');
await canonical.press('Enter');
await eventually(async () => assert.match(await fieldAlert(canonical).innerText(), /Not saved/));
await canonical.press('Escape');
await eventually(async () => assert.equal(await canonical.inputValue(), original, 'Escape puts the saved address back'));
assert.equal(await fieldAlert(canonical).count(), 0);
// The view is left on the post it had chosen before, as the steps after expect.
await row('Winter hours').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Winter hours'));
await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), false));
await eventually(async () =>
  assert.equal(await inspField('canonical').inputValue(), original, 'and the Inspector has nothing refused either')
);
assert.equal(await fieldAlert(inspField('canonical')).count(), 0);
await allSaved();

step('the chosen post deleted while the view is open: the view falls back to nothing chosen');
await rail('seo').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Winter hours'));
await apply([{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_winter' }], 'Delete post');
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'SEO', 'the view has nothing chosen'));
await eventually(async () => assert.equal(await overview.isVisible(), true, 'it shows the overview'));
assert.equal(await ovRow('entry:posts:en_winter').count(), 0, 'without the deleted post');
assert.equal(await panel.locator('.seo-open', { hasText: 'Winter hours' }).count(), 0, 'the list no longer has it');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () =>
  assert.equal(await panel.locator('.seo-open', { hasText: 'Winter hours' }).count(), 1, 'Undo brings the post back to the list')
);
assert.equal(await view.locator('.seo-title').innerText(), 'SEO', 'without choosing it again on its own');
await eventually(async () => assert.equal(await ovRow('entry:posts:en_winter').count(), 1, 'and the overview lists it again'));

step('a page opened in the view from its Inspector section, which keeps its fields and meters but no previews (#708)');
await apply([{ type: 'page.create', title: 'Kitchens', route: '/kitchens/', layoutId: 'intro' }], 'Add page');
const kitchensId = Object.values((await snapshot()).state.pages).find((p) => p.title === 'Kitchens').id;
const kitchensSeo = async () => (await snapshot()).state.pages[kitchensId].seo;
const inspSearch = inspector.locator('.section', { has: win.locator('button.section-head', { hasText: 'Search & sharing' }) });
const inspMeter = (kind) => inspSearch.locator(`.seo-meter[data-meter="${kind}"]`);
const openInView = inspSearch.getByRole('button', { name: 'Open in SEO view' });
/** Kitchens on the canvas, its settings in the Inspector, the view put away. */
const inspectKitchens = async () => {
  if ((await rail('pages').getAttribute('aria-pressed')) !== 'true') await rail('pages').click();
  await eventually(async () => assert.equal(await holder.isVisible(), false, 'the view is put away'));
  // Enter opens the page at once: a click waits to see whether it is a double click, and could open it after the view.
  await win.locator('.pages-list [data-page]', { hasText: 'Kitchens' }).first().focus();
  await win.keyboard.press('Enter');
  await openInspector(win);
  await eventually(async () => assert.equal(await inspected.innerText(), 'Kitchens', 'the Inspector shows Kitchens'));
};
await inspectKitchens();
assert.equal(await inspSearch.getByRole('tab').count(), 0, 'the Inspector shows no previews of its own');
assert.equal(await inspSearch.locator('.serp, .share-card, [data-testid="seo-graph"]').count(), 0);
// Each search field has its own AI action, named by what it shows (#3109): the title shows its default.
assert.equal(await inspSearch.getByRole('button', { name: /Optimize with AI/ }).count(), 0, 'no Optimize with AI is left');
assert.equal(
  await inspSearch.getByRole('button', { name: 'Write with AI: Search title', exact: true }).isEnabled(),
  true,
  'Write with AI is on the search title'
);
assert.equal(
  await inspSearch.getByRole('button', { name: 'Write with AI: Description', exact: true }).count(),
  1,
  'Write with AI is on the description'
);
assert.equal(await inspMeter('title').innerText(), 'Default: fits in results (27 characters)', 'the Inspector keeps the title meter');
assert.match(await inspMeter('description').innerText(), /^Default: .+ \(\d+ characters/, 'and the description meter');
await inspField('title').fill('Kitchens in oak');
await eventually(async () =>
  assert.equal(await inspMeter('title').innerText(), 'Fits in results (15 characters)', 'the meter follows the title as it is typed')
);
await eventually(async () =>
  assert.equal(
    await inspSearch.getByRole('button', { name: 'Improve with AI: Search title', exact: true }).count(),
    1,
    'the title’s action improves what is typed'
  )
);
await inspField('title').press('Escape');
await eventually(async () => assert.match(await inspMeter('title').innerText(), /^Default:/));
await openInView.click();
await eventually(async () =>
  assert.equal(await view.locator('.seo-title').innerText(), 'Kitchens', 'Open in SEO view opens the view on the page')
);
assert.equal(await holder.isVisible(), true);
await eventually(async () => assert.equal(await back.evaluate((el) => el === document.activeElement), true, 'focus moves into the view'));

step('the search result and the title meter follow the browser title as it is typed, before it is saved (#597)');
await eventually(async () => assert.equal(await surfaceShown('Search result'), true));
await screen('Computer').click();
await eventually(async () =>
  assert.equal(
    await result('desktop').locator('.serp-title').innerText(),
    'Kitchens · Riverside Studio',
    'a page without a title of its own is listed by its default'
  )
);
assert.equal(await result('desktop').locator('.serp-url').innerText(), 'riverside.example › kitchens', 'under its public address');
assert.equal(await meter('title').innerText(), 'Default: fits in results (27 characters)', 'the meter measures the default title');
assert.match(
  await meter('description').innerText(),
  /^Default: .+ \(\d+ characters/,
  'and the site’s description, which the page falls back to'
);
const kitchensTitle = 'Kitchens in oak, steel and stone, designed and built by hand in our Riverside workshop';
await title.fill(kitchensTitle);
await eventually(async () =>
  assert.match(
    await result('desktop').locator('.serp-title').innerText(),
    /^Kitchens in oak, .*…$/,
    'the title being typed is cut short with an ellipsis'
  )
);
assert.equal(await meter('title').innerText(), `Too long for results (${kitchensTitle.length} characters)`);
assert.equal(await meter('title').getAttribute('data-tone'), 'cut');
assert.equal((await kitchensSeo()).title, undefined, 'nothing is saved while it is typed');
await title.press('Escape');
await eventually(async () => assert.match(await meter('title').innerText(), /^Default:/, 'Escape puts the default back'));
await screen('Phone').click();
const phoneTitle = () => result('mobile').locator('.serp-title').innerText();
await eventually(async () => assert.equal(await phoneTitle(), 'Kitchens · Riverside Studio'));
await title.fill(kitchensTitle);
await eventually(async () => assert.match(await phoneTitle(), /^Kitchens in oak, [\s\S]*…$/, 'cut short on a phone too'));
await title.press('Escape');
await eventually(async () =>
  assert.equal(await phoneTitle(), 'Kitchens · Riverside Studio', 'Escape puts the default back on a phone too')
);
await allSaved();
assert.equal((await kitchensSeo()).title, undefined, 'nothing was saved while it was typed');
await screen('Computer').click();
// The results page holds its room when it comes back from another surface.
await surface('Link preview').click();
await surface('Search result').click();
await eventually(() => noSidewaysScroll('the search result shown again'));
assert.equal(await result('desktop').locator('.serp-title').innerText(), 'Kitchens · Riverside Studio');
await description.fill('Oak, steel and stone kitchens, drawn and built by hand.');
await eventually(async () =>
  assert.equal(
    await result('desktop').locator('.serp-desc').innerText(),
    'Oak, steel and stone kitchens, drawn and built by hand.',
    'the description being typed shows in the result'
  )
);
assert.equal(await meter('description').innerText(), 'Fits in results (55 characters)', 'and is what the meter measures');
assert.equal((await kitchensSeo()).description, undefined, 'nothing is saved while it is typed');
await description.press('Escape');
await eventually(async () => assert.match(await meter('description').innerText(), /^Default:/, 'Escape puts the fallback back'));
await win.screenshot({ path: join(SHOTS, 'seo-view-kitchens-search-result.png') });

step('a long title that still fits says so under its field and in What to fix (#5702)');
const narrowTitle = 'A little list of brilliant ideas for fitting light into small city living spaces';
await title.fill(narrowTitle);
await title.press('Tab');
await eventually(async () => assert.equal((await kitchensSeo()).title, narrowTitle, 'the title is saved'));
assert.equal(await result('desktop').locator('.serp-title').innerText(), narrowTitle, 'shown whole on a computer');
assert.equal(await meter('title').innerText(), 'Fits in results, but long (80 characters, aim for 15–60)');
await eventually(async () =>
  assert.match(
    await view.locator('.seo-findings').innerText(),
    /Its search title is long at 80 characters\. It fits in results, but 15 to 60 reads best\./,
    'What to fix agrees with the meter'
  )
);
await win.screenshot({ path: join(SHOTS, 'seo-view-long-title-fits.png') });
await title.fill('');
await title.press('Tab');
await eventually(async () => assert.equal((await kitchensSeo()).title, undefined, 'the default title is back'));
await allSaved();

step('the structured data follows the title and canonical URL as they are typed (#597)');
await surface('Structured data').click();
const graphOf = async () => JSON.parse(await graphShown.textContent());
const webPage = async () => (await graphOf())['@graph'].find((n) => n['@type'] === 'WebPage');
await eventually(
  async () =>
    assert.deepEqual(await webPage().then((n) => ({ url: n.url, name: n.name })), {
      url: 'https://riverside.example/kitchens/',
      name: 'Kitchens · Riverside Studio'
    }),
  20000
);
assert.equal(await view.getByRole('region', { name: 'This page', exact: true }).isVisible(), true, 'the view says it in words');
const status = (id) => view.locator(`[data-status="${id}"] dd`);
assert.equal(await status('canonical').innerText(), 'https://riverside.example/kitchens/');
assert.equal(await status('search').innerText(), 'May list it');
assert.equal(await status('sitemap').innerText(), 'Listed');
await title.fill('Oak and steel kitchens · Riverside');
await eventually(async () =>
  assert.equal((await webPage()).name, 'Oak and steel kitchens · Riverside', 'the graph names the page by the title being typed')
);
assert.equal((await kitchensSeo()).title, undefined, 'still unsaved');
await title.press('Enter');
await eventually(async () => assert.equal((await kitchensSeo()).title, 'Oak and steel kitchens · Riverside', 'Enter saves it'));
await allSaved();
await canonical.fill('https://journal.example/kitchens/');
await eventually(async () =>
  assert.equal(
    await status('canonical').innerText(),
    'https://journal.example/kitchens/ (another address)',
    'the canonical URL being typed shows in the status'
  )
);
assert.match(await status('sitemap').innerText(), /canonical URL names another address/, 'a copy leaves the sitemap to the original');
assert.equal(await status('structured').innerText(), 'Written into its page', 'and still carries its structured data');
await eventually(async () =>
  assert.equal((await webPage()).url, 'https://journal.example/kitchens/', 'the graph uses the canonical URL being typed')
);
assert.equal((await kitchensSeo()).canonical, undefined, 'nothing is saved while it is typed');
await canonical.press('Escape');
await eventually(async () => {
  assert.equal(await status('canonical').innerText(), 'https://riverside.example/kitchens/', 'Escape puts the page’s own address back');
  assert.equal((await webPage()).url, 'https://riverside.example/kitchens/', 'the graph follows the restored address');
});
// Text that is no address is never previewed as one: the status keeps the saved address.
await canonical.fill('journal.example/kitchens');
await win.waitForTimeout(500);
assert.equal(
  await status('canonical').innerText(),
  'https://riverside.example/kitchens/',
  'an unusable address leaves the status as saved'
);
await canonical.press('Escape');
await win.screenshot({ path: join(SHOTS, 'seo-view-kitchens-structured-data.png') });

step('a title refused for being too long is measured when the page is opened again, until Escape puts the saved one back (#597)');
const refusedTitle = `${'Oak kitchens '.repeat(10)}x`.slice(0, 121);
assert.equal(refusedTitle.length, 121);
await allSaved();
await surface('Search result').click();
await title.fill(refusedTitle);
await title.press('Tab');
await eventually(async () =>
  assert.equal(await title.getAttribute('aria-invalid'), 'true', 'the title over the limit is refused and kept')
);
await row('About').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'About'));
await row('Kitchens').click();
await eventually(async () => assert.equal(await title.inputValue(), refusedTitle, 'the refused title is shown again'));
await eventually(async () =>
  assert.equal(
    await meter('title').innerText(),
    `Too long for results (${refusedTitle.trim().length} characters)`,
    'and the meter measures what the field shows'
  )
);
await title.click();
await title.press('Escape');
await eventually(async () =>
  assert.match(await meter('title').innerText(), /^Fits in results \(\d+ characters\)$/, 'Escape puts the saved title back in the meter')
);
assert.equal(await result('desktop').locator('.serp-title').innerText(), 'Oak and steel kitchens · Riverside');

step('Open in SEO view from the Inspector saves what is being typed first, and carries text it could not save to the view (#708)');
await inspectKitchens();
await inspField('title').fill('Kitchens by the river');
await openInView.click();
await eventually(async () => assert.equal((await kitchensSeo()).title, 'Kitchens by the river', 'what was typed is saved'));
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Kitchens'));
await eventually(async () => assert.equal(await title.inputValue(), 'Kitchens by the river', 'the view’s field shows it'));
await eventually(async () =>
  assert.equal(await result('desktop').locator('.serp-title').innerText(), 'Kitchens by the river', 'and so does its result')
);
await allSaved();
await inspectKitchens();
await inspField('title').fill(refusedTitle);
// Pressed without taking focus from the field (as a click that takes none would): the button leaves it itself.
await openInView.dispatchEvent('click');
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Kitchens'));
await eventually(async () => assert.equal(await title.inputValue(), refusedTitle, 'text too long to save goes with the field to the view'));
assert.match(await countOf(title).innerText(), /^Not saved: 121 \/ 120/, 'still refused');
assert.equal((await kitchensSeo()).title, 'Kitchens by the river', 'and nothing of it is saved');
await title.click();
await title.press('Escape');
await eventually(async () => assert.equal(await title.inputValue(), 'Kitchens by the river', 'Escape puts the saved title back'));

step('a post’s search result, link preview and structured data follow what is typed before it is saved (#597)');
const left = 'Winter light on the water '.repeat(4).trim();
const right = 'Winter light on the water '.repeat(4).trim().slice(0, 96);
const fullTitle = `${left} ${right}`;
await apply(
  [
    { type: 'site.update', baseUrl: '' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_raku',
      title: fullTitle,
      slug: 'raku',
      publishedAt: '2025-06-01',
      draft: false
    }
  ],
  'A long post, no public URL'
);
const rakuSeo = async () => (await entryNow('en_raku')).seo ?? {};
await row(left).click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), fullTitle));
const postTitle = viewField('Search title');
const postDescription = viewField('Description');
const postCanonical = viewField('Canonical URL');
await eventually(async () => assert.equal(await surfaceShown('Search result'), true, 'the previews open on the search result'));
await screen('Computer').click();
await eventually(async () =>
  assert.match(
    await result('desktop').locator('.serp-title').innerText(),
    /^Winter light on the water .*…$/,
    'the long default title is cut short with an ellipsis'
  )
);
assert.match(
  await viewMeter('title').innerText(),
  /^Default: too long for results \(\d+ characters\)$/,
  'the meter measures the default title'
);
assert.match(await result('desktop').locator('.serp-date').innerText(), /2025 — $/, 'a dated post opens its description with its date');
await postTitle.fill('Raku notes');
await eventually(async () =>
  assert.equal(await result('desktop').locator('.serp-title').innerText(), 'Raku notes', 'the result follows the title as it is typed')
);
assert.equal(await viewMeter('title').innerText(), 'Short (10 characters, aim for 15–60)');
assert.equal((await rakuSeo()).title, undefined, 'nothing is saved while it is typed');
await postTitle.press('Escape');
await eventually(async () => assert.match(await viewMeter('title').innerText(), /^Default:/, 'Escape puts the default back'));
await screen('Phone').click();
await eventually(async () => assert.match(await phoneTitle(), /^Winter light on the water [\s\S]*…$/));
await postTitle.fill('Glaze diary');
await eventually(async () => assert.equal(await phoneTitle(), 'Glaze diary', 'and on a phone'));
await postTitle.press('Escape');
await eventually(async () =>
  assert.match(await phoneTitle(), /^Winter light on the water [\s\S]*…$/, 'Escape puts the default back on a phone too')
);
assert.equal((await rakuSeo()).title, undefined, 'nothing was saved while it was typed');
await screen('Computer').click();
await postDescription.fill('Notes from a weekend of raku firing.');
await eventually(async () =>
  assert.match(
    await result('desktop').locator('.serp-desc').innerText(),
    /— Notes from a weekend of raku firing\.$/,
    'the description being typed follows the date in the result'
  )
);
assert.equal(await viewMeter('description').innerText(), 'Short (36 characters, aim for 50–160)');
assert.equal((await rakuSeo()).description, undefined, 'nothing is saved while it is typed');
await postDescription.press('Escape');
await eventually(async () => assert.match(await viewMeter('description').innerText(), /^Default:/, 'Escape puts the fallback back'));
await surface('Link preview').click();
await eventually(async () =>
  assert.equal(
    await card('Facebook').locator('.share-card-title').textContent(),
    fullTitle,
    'a shared link shows the post’s own title, without the site’s name'
  )
);
assert.equal(await card('Facebook').locator('.share-card-host').textContent(), 'No public URL');
await postTitle.fill('Raku firing notes from the weekend');
await eventually(async () =>
  assert.equal(
    await card('Facebook').locator('.share-card-title').textContent(),
    'Raku firing notes from the weekend',
    'the card follows the title as it is typed'
  )
);
await postTitle.press('Enter');
await eventually(async () => assert.equal((await rakuSeo()).title, 'Raku firing notes from the weekend', 'Enter saves it'), 20000);
await surface('Structured data').click();
await eventually(async () =>
  assert.match(
    await view.locator('.seo-graph-none').innerText(),
    /public URL/,
    'without a public URL the post carries no structured data, and says why'
  )
);
assert.equal(await status('search').innerText(), 'May list it');
assert.equal(await status('siteSearch').innerText(), 'May find it', 'Site search finds a published post');
await apply([{ type: 'site.update', baseUrl: 'https://riverside.example' }], 'Set public URL');
await eventually(async () => {
  const node = (await webPage()) ?? {};
  assert.deepEqual(
    { url: node.url, name: node.name },
    { url: 'https://riverside.example/blog/raku/', name: 'Raku firing notes from the weekend' },
    'the post’s structured data names it by its address and its title'
  );
}, 20000);
assert.equal(await view.getByRole('region', { name: 'Blog post', exact: true }).isVisible(), true, 'the view says it in words');
await postTitle.fill('Raku notes from the kiln');
await eventually(async () =>
  assert.equal((await webPage()).name, 'Raku notes from the kiln', 'the graph follows the title as it is typed')
);
assert.equal((await rakuSeo()).title, 'Raku firing notes from the weekend', 'nothing new is saved while it is typed');
await postTitle.press('Escape');
await eventually(async () =>
  assert.equal((await webPage()).name, 'Raku firing notes from the weekend', 'Escape puts the saved title back in the graph')
);
await postCanonical.fill('https://journal.example/raku/');
await eventually(async () =>
  assert.equal(
    await status('canonical').innerText(),
    'https://journal.example/raku/ (another address)',
    'the canonical URL being typed shows in the status'
  )
);
assert.match(await status('sitemap').innerText(), /another address/);
assert.equal((await rakuSeo()).canonical, undefined, 'nothing is saved while it is typed');
await postCanonical.press('Escape');
await eventually(async () =>
  assert.equal(await status('canonical').innerText(), 'https://riverside.example/blog/raku/', 'Escape puts the post’s own address back')
);
await win.screenshot({ path: join(SHOTS, 'seo-view-post-typing.png') });
await surface('Search result').click();
await allSaved();

step('the screen and the dark toggle are remembered across a reload (#704)');
await panel.locator('.seo-open', { hasText: 'About' }).first().click();
await screen('Phone').click();
await darkResults.click();
await eventually(async () => assert.equal(await resultsPage.getAttribute('data-serp-theme'), 'dark'));
await win.reload();
await win.waitForSelector('.editor');
// The view may come back with the editor: pressing its rail entry then would put it away.
if ((await rail('seo').getAttribute('aria-pressed')) !== 'true') await rail('seo').click();
await eventually(async () => assert.equal(await holder.isVisible(), true));
await panel.locator('.seo-open', { hasText: 'About' }).first().click();
await eventually(async () => assert.equal(await screen('Phone').getAttribute('aria-checked'), 'true', 'the phone is still chosen'));
assert.equal(await darkResults.getAttribute('aria-checked'), 'true', 'and the dark results');
assert.equal((await drawn()).background, DARK);
// The other way about, so neither choice is one the editor always comes back with; and in a light editor the dark
// results page leaves the editor light.
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'light' }));
await eventually(async () => assert.equal(await win.evaluate(() => document.documentElement.dataset.appearance), 'light'));
const chrome = () => view.evaluate((el) => getComputedStyle(el.closest('.seo-view-holder')).backgroundColor);
const lightChrome = await chrome();
await darkResults.click();
await eventually(async () => assert.equal((await drawn()).background, LIGHT));
await darkResults.click();
await eventually(async () => assert.equal((await drawn()).background, DARK));
assert.equal(await chrome(), lightChrome, 'the toggle switches the preview alone');
assert.equal(await win.evaluate(() => document.documentElement.dataset.appearance), 'light');
await darkResults.click();
await screen('Computer').click();
await win.reload();
await win.waitForSelector('.editor');
if ((await rail('seo').getAttribute('aria-pressed')) !== 'true') await rail('seo').click();
await panel.locator('.seo-open', { hasText: 'About' }).first().click();
await eventually(async () => assert.equal(await screen('Computer').getAttribute('aria-checked'), 'true', 'the computer is chosen again'));
assert.equal(await darkResults.getAttribute('aria-checked'), 'false', 'and the light results');
assert.equal((await drawn()).background, LIGHT);

step('the structured data in words: a typed page and a post, what is missing with its fix, and the exact JSON-LD a click away (#706)');
await apply(
  [{ type: 'page.update', pageId: about.id, noindex: false, canonical: '', structuredData: { type: 'Product', price: '12' } }],
  'Make About indexable and type the page'
);
const entity = (name) => view.getByRole('region', { name, exact: true });
const problem = view.locator('.seo-data-problem');
const jsonBlock = view.locator('details.seo-json');
const jsonOpen = () => jsonBlock.evaluate((el) => el.open);
await row('About').click();
await surface('Structured data').click();
await eventually(async () => assert.equal(await problem.getAttribute('data-code'), 'SEO_PAGE_STRUCTURED_DATA_INCOMPLETE'), 20000);
assert.match(await problem.innerText(), /marked as a Product.*Add the currency\./s, 'it says what the product still needs');
assert.match(await problem.innerText(), /compare services, products and events/, 'and why it matters');
assert.equal(await entity('Product').count(), 0, 'and the product is not described until then');
assert.match(await entity('This page').innerText(), /This is a web page\./);
assert.match(await entity('Publisher').innerText(), /Riverside Studio, an organization, publishes the site\./);
assert.match(await entity('Breadcrumb trail').innerText(), /About/);
assert.equal(await jsonOpen(), false, 'the JSON-LD starts closed');
assert.equal(await graphShown.isVisible(), false);
// Where the page is published stays at the top, above what is missing and what the data says.
const topOf = async (locator) => (await locator.boundingBox()).y;
assert.ok((await topOf(view.locator('.seo-status'))) < (await topOf(problem)), 'the publishing status is first');
assert.ok((await topOf(problem)) < (await topOf(entity('This page'))), 'then what is missing');
await problem.getByRole('button', { name: 'Go to Structured data' }).click();
await eventually(async () => assert.equal(await holder.isVisible(), false, 'the link leaves the view'));
await eventually(
  async () =>
    assert.equal(await win.evaluate(() => document.activeElement?.id), 'page-structured-type', 'for the page’s Structured data setting'),
  20000
);
assert.equal(await inspected.innerText(), 'About', 'of the page the view was on');
assert.equal(await win.locator('#page-structured-type').inputValue(), 'Product');
await rail('seo').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'About'));
await apply([{ type: 'page.update', pageId: about.id, structuredData: { currency: 'ZAR' } }], 'Complete the facts');
await surface('Structured data').click();
await eventually(async () => assert.match(await entity('Product').innerText(), /The page is about the product “About”\..*12 ZAR/s), 20000);
assert.equal(await problem.count(), 0, 'nothing is missing');
await jsonBlock.locator('summary').click();
assert.equal(await graphShown.isVisible(), true, 'the JSON-LD is one click away');
const shownJson = await graphShown.textContent();
assert.equal(
  shownJson,
  JSON.stringify(JSON.parse(shownJson), null, 2).replace(/</g, '\\u003c'),
  'the JSON-LD is formatted for reading and escapes markup'
);
assert.ok(
  await graphShown.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX === 'auto'),
  'long JSON-LD lines scroll inside their own code block'
);
assert.deepEqual(
  await entity('Breadcrumb trail')
    .getByRole('listitem')
    .allInnerTexts()
    .then((all) => all.map((t) => t.split('\n')[0])),
  ['Home', 'About'],
  'the trail in order'
);
await apply([{ type: 'page.update', pageId: about.id, structuredData: { price: '14' } }], 'Change the price');
await eventually(async () => assert.match(await entity('Product').innerText(), /14 ZAR/), 20000);
assert.equal(await jsonOpen(), true, 'an edit leaves the open JSON-LD open');
assert.equal(JSON.parse(await graphShown.textContent())['@graph'].find((n) => n['@type'] === 'Product')?.offers.price, '14');
const wide = await view.evaluate(
  (el) => [el.querySelector('.seo-scroll')].map((n) => ({ scroll: n.scrollWidth, client: n.clientWidth }))[0]
);
assert.ok(wide.scroll <= wide.client, `the structured data: nothing scrolls sideways (${JSON.stringify(wide)})`);
await win.screenshot({ path: join(SHOTS, 'seo-view-structured-data-words.png') });
// A page title left blank (only an edit made outside its field can) names no product, and the link goes to the title.
await apply([{ type: 'page.update', pageId: about.id, title: '   ' }], 'Blank the title');
await eventually(async () => assert.match(await problem.innerText(), /until the page has a title/), 20000);
assert.equal(await entity('Product').count(), 0);
await problem.getByRole('button', { name: 'Go to page title' }).click();
await eventually(
  async () =>
    assert.equal(
      await win.evaluate(() => !!document.activeElement?.closest('[data-seo-field="pageTitle"]') && document.activeElement.tagName),
      'INPUT',
      'the page’s Title has the cursor'
    ),
  20000
);
await apply([{ type: 'page.update', pageId: about.id, title: 'About' }], 'Name the page again');
await rail('seo').click();
await row('Spring open studio').click();
await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), 'Spring open studio'));
await surface('Structured data').click();
await eventually(async () => assert.match(await entity('Blog post').innerText(), /“Spring open studio”.*Published\s+2 March 2027/s), 20000);
assert.match(await entity('Blog post').innerText(), /Publisher\s+Riverside Studio/);
assert.match(await entity('Breadcrumb trail').innerText(), /Spring open studio/);
assert.equal(await jsonOpen(), false, 'another document’s JSON-LD starts closed');
await apply([{ type: 'page.update', pageId: about.id, structuredData: { type: 'WebPage' } }], 'A web page again');
await noWindowShown('the end of the run');

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\nseo-view: passed');
