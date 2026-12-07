// Search & sharing shows how a shared link to a page looks, and whose sharing image it carries (#221). A page's own
// photo (set here or by the AI) is visible in its panel with the picture, the title and the description a link
// preview would carry; a page without one shows the site's, labelled as the site's; Use the site's image clears the
// override; and the exported pages carry the same og:image addresses, after the project is closed and opened again.
// The Inspector's Search & sharing section has no previews of its own (#708): each page is opened from it in the SEO
// view, where the link card sits beside the same settings. How the previews follow typing is seo-view.mjs's to show.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProject, eventually, launch, sampleAsset, scratch, step, withTimeout, showRightPanel } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('page-sharing');
const { app, win, errors } = await launch(WORK);
await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
const dir = join(WORK, 'sites', 'harbour-lane-studio');

const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const apply = (operations, label) =>
  win.evaluate(([o, l]) => window.builder.project.apply({ operations: o }, { label: l }), [operations, label]);
const pageFile = (id) => JSON.parse(readFileSync(join(dir, 'siteorigin/pages', `${id}.json`), 'utf8'));
const siteFile = () => JSON.parse(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8'));
const pageBy = async (title) => Object.values((await snapshot()).state.pages).find((p) => p.title === title);

const openRail = async (name) => {
  if ((await win.locator(`.rail [aria-label="${name}"]`).getAttribute('aria-pressed')) !== 'true')
    await win.locator(`.rail [aria-label="${name}"]`).click();
};
const view = win.getByRole('region', { name: 'SEO view' });
/** The page shown in the Inspector, its Search & sharing section open there. */
const inspectPage = async (title) => {
  await openRail('Pages');
  await win.locator('.pages-list [data-page]', { hasText: title }).first().click();
  await eventually(async () =>
    assert.match(await win.locator('.toolbar .toolbar-page').innerText(), new RegExp(title), `${title} is open`)
  );
  await showRightPanel(win, 'inspect');
  await inspectorSection().waitFor();
  // Search & sharing starts collapsed (#3764); the toggle keeps it open once opened.
  const head = inspectorSection().locator('button.section-head').first();
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
};
/** The page opened in the SEO view from its Inspector section (#708), on its link preview. */
const openPage = async (title) => {
  // The view's document, read while the view is put away (its region is then out of the accessibility tree).
  const shownTitle = win.locator('.seo-view .seo-title');
  const before = (await shownTitle.count()) ? await shownTitle.textContent() : '';
  await inspectPage(title);
  assert.equal(await inspectorSection().getByRole('tab').count(), 0, 'the Inspector shows no previews of its own');
  await inspectorSection().getByRole('button', { name: 'Open in SEO view' }).click();
  await eventually(async () => assert.equal(await view.locator('.seo-title').innerText(), title, `the SEO view opens on ${title}`));
  // Each page's previews open on its search result (#597); the link card is a tab away.
  const searchTab = view.getByRole('tab', { name: 'Search result', exact: true });
  if (before !== title)
    await eventually(async () =>
      assert.equal(await searchTab.getAttribute('aria-selected'), 'true', `${title} opens on its search result`)
    );
  else await searchTab.waitFor();
  await view.getByRole('tab', { name: 'Link preview', exact: true }).click();
  await card().waitFor();
};
const inspectorSection = () =>
  win.locator('#dock-panel-inspect .section', { has: win.locator('button.section-head', { hasText: 'Search & sharing' }) });
/** The page's settings in the SEO view: its cards for the search result, sharing and search visibility. */
const section = () => view.locator('.seo-doc-settings .seo-settings');
/** What the view says over the previews: the document's status card, with the site's missing public URL among it. */
const status = () => view.locator('.seo-doc-status');
/** One platform's card in the view, which shows every platform's (#708); Facebook's unless another is named. */
const card = (name = 'Facebook') => view.getByRole('group', { name: `${name} link preview`, exact: true }).locator('.share-card');
/** The link card with the note under it, beside the settings in the SEO view. */
const sharePreview = () => view.locator('.share-preview');
const picker = () => section().locator('.insp-image');
const chooser = () => picker().locator('.insp-image-top .btn', { hasText: /Choose image…|Choose for this page…|Change…/ });
const back = () => picker().locator('.insp-image-top .btn:not([aria-expanded])', { hasText: /Use the site’s image|Remove image/ });
const imageName = () => picker().locator('.insp-image-name');
const cardText = async () => ({
  host: await card().locator('.share-card-host').innerText(),
  title: await card().locator('.share-card-title').innerText(),
  description: await card().locator('.share-card-desc').innerText()
});
const focusedLabel = () => win.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
/** A picture that has really loaded, and which asset's file it is. */
const loaded = async (img, file) => {
  await eventually(async () => assert.match((await img.getAttribute('src')) ?? '', file));
  await eventually(async () => assert.ok(await img.evaluate((el) => el.complete && el.naturalWidth > 0), 'the picture has loaded'));
};
const cardImage = () => card().locator('.share-card-image img');
const pickerThumb = () => picker().locator('.insp-image-thumb img');
const field = (label) => section().locator('.field', { has: win.locator('label', { hasText: label }) });
/** The editor has every edit saved, so the next one typed starts from them (an edit begun before the last one lands is held). */
const allSaved = () => eventually(async () => assert.equal(await win.locator('.toolbar .save-state').innerText(), 'Saved'));

/** The site's own sharing image, in Site settings' Site details (#2894). */
const siteSocial = () => win.locator('.site-settings-view .insp-image.plain-social');
async function setSiteImage(name) {
  await siteSocial()
    .getByRole('button', { name: /Choose image…|Change…/ })
    .click();
  await win.locator('.insp-image-pop .insp-pick-tile', { hasText: new RegExp(`^${name}$`) }).click();
}

/** Choose an image from the library browser opened by the chooser. */
async function choose(name) {
  await chooser().click();
  await win.locator('.insp-image-pop .insp-pick-tile', { hasText: new RegExp(`^${name}$`) }).click();
  await eventually(async () =>
    assert.equal(await win.locator('.insp-image-pop').count(), 0, 'the library browser closes once an image is chosen')
  );
}

step('a page whose own photo was set outside the panel: the panel shows it');
const add = await apply([{ type: 'page.create', title: 'Kitchens', route: '/kitchens/', layoutId: 'intro' }], 'Add page');
assert.ok(add.ok, JSON.stringify(add));
const kitchens = (await pageBy('Kitchens')).id;
const home = (await snapshot()).state.site.homePageId;
const about = (await pageBy('About')).id;
// The same edit the AI makes when asked to use the Kitchen photo for this page only.
const set = await apply(
  [{ type: 'page.update', pageId: kitchens, socialImage: sampleAsset('kitchen') }],
  'Use the Kitchen photo for Kitchens'
);
assert.ok(set.ok, JSON.stringify(set));
assert.equal(siteFile().socialImage ?? null, null, 'the site-wide image stays unset');
await inspectPage('Kitchens');
assert.match(
  await inspectorSection().locator('.scope').innerText(),
  /Own sharing image/,
  'the section’s heading says the page has its own image'
);
await openPage('Kitchens');
await eventually(async () => assert.equal(await imageName().innerText(), 'Kitchen', 'the picker names the page’s own photo'));
await loaded(cardImage(), /kitchen/);
await loaded(pickerThumb(), /kitchen/);
// The view shows every platform's card, each shrunk as one piece to the room it has.
const shape = (name) =>
  card(name).evaluate((el) => {
    const box = el.querySelector('.share-card-image').getBoundingClientRect();
    return {
      platform: el.dataset.platform,
      ratio: box.width / box.height,
      fits: el.getBoundingClientRect().width <= el.parentElement.getBoundingClientRect().width + 0.5
    };
  });
for (const [name, platform, ratio] of [
  ['X', 'x', 2],
  ['LinkedIn', 'linkedin', 1.91],
  ['WhatsApp', 'messages', 1.91],
  ['Slack', 'chat', null],
  ['Facebook', 'feed', 1.91]
]) {
  await eventually(async () => assert.equal((await shape(name)).platform, platform));
  assert.equal(await card(name).count(), 1, `${name}’s card shows`);
  await loaded(card(name).locator('.share-card-image img'), /kitchen/);
  const drawn = await shape(name);
  if (ratio) assert.ok(Math.abs(drawn.ratio - ratio) < 0.03, `${name}: cropped to ${ratio}:1 (${drawn.ratio})`);
  assert.ok(drawn.fits, `${name}: fits the view`);
  await card(name).scrollIntoViewIfNeeded();
  await win.screenshot({ path: join(SHOTS, `page-sharing-${platform}.png`) });
}
const siteDescription = (await snapshot()).state.site.description;
assert.ok(siteDescription, 'the starter site has a description');
assert.deepEqual(
  await cardText(),
  { host: 'No public URL', title: 'Kitchens · Harbour Lane Studio', description: siteDescription },
  'the preview shows the page’s title and the site’s description'
);
// The picker shows the page's own image itself: no line under it, and its explanation is behind the info button.
assert.equal(
  await section().locator('.seo-image-status > span').count(),
  0,
  'nothing under the picker says whose image it is: it shows it'
);
assert.match(
  await section().locator('[data-seo-field="socialImage"] [id$="-info"]').first().textContent(),
  /on this page’s card in page lists/,
  'its explanation says where the image shows'
);
assert.equal(await picker().getByLabel('Alt text').count(), 0, 'a sharing image has no description to write');
assert.equal(await picker().getByRole('switch', { name: 'Decorative image' }).count(), 0, 'and is never decorative');
assert.match(
  await status().innerText(),
  /The site has no public URL yet, so search results and shared links can’t give this page’s address/,
  'it says the page and its image need a public URL, once, over the previews'
);
assert.equal(await back().innerText(), 'Remove image', 'with no site image there is nothing to return to, so it offers Remove');
await section().scrollIntoViewIfNeeded();
await win.screenshot({ path: join(SHOTS, 'page-sharing-own.png') });

step('the preview follows the title and description typed for the page, and falls back when they are cleared');
await field('Search title').getByRole('textbox').fill('Our kitchens');
await field('Search title').getByRole('textbox').press('Tab');
await field('Description').getByRole('textbox').fill('Oak, steel and stone.');
await field('Description').getByRole('textbox').press('Tab');
await eventually(async () =>
  assert.deepEqual(await cardText(), { host: 'No public URL', title: 'Our kitchens', description: 'Oak, steel and stone.' })
);
// The card follows typed text before it is saved (#597), so the files say what was saved.
await eventually(() =>
  assert.deepEqual(
    [pageFile(kitchens).seo.title, pageFile(kitchens).seo.description],
    ['Our kitchens', 'Oak, steel and stone.'],
    'the title and description are saved'
  )
);
await allSaved();
await field('Search title').getByRole('textbox').fill('');
await field('Search title').getByRole('textbox').press('Tab');
await field('Description').getByRole('textbox').fill('');
await field('Description').getByRole('textbox').press('Tab');
await eventually(async () =>
  assert.deepEqual(await cardText(), { host: 'No public URL', title: 'Kitchens · Harbour Lane Studio', description: siteDescription })
);
await eventually(() =>
  assert.deepEqual([pageFile(kitchens).seo.title, pageFile(kitchens).seo.description], [undefined, undefined], 'and cleared')
);

step('Set the public URL, over the previews, goes to the Public URL');
await view.locator('.seo-findings').getByRole('button', { name: 'Set the public URL' }).click();
await eventually(async () =>
  assert.equal(await win.evaluate(() => document.activeElement?.id), 'site-public-url', 'the Public URL field has the cursor')
);
// Site details says under the site's own sharing image that a landscape card crops a tall one (#2166).
const importPlain = async (name, width, height) => {
  const path = join(WORK, `${name}.png`);
  writeFileSync(
    path,
    Buffer.from(
      await win.evaluate(
        ([w, h]) => {
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          c.getContext('2d').fillRect(0, 0, w, h);
          return c.toDataURL('image/png').split(',')[1];
        },
        [width, height]
      ),
      'base64'
    )
  );
  const imported = await win.evaluate((p) => window.builder.project.importAssets([p]), path);
  assert.equal(imported.ok, true, `${name} imports: ${imported.message}`);
  return imported.assetIds[0];
};
const tallId = await importPlain('tall-headshot', 600, 800);
const wideId = await importPlain('wide-banner', 1200, 630);
const siteHint = win.locator('#site-social-image-hint');
const CROPPED = 'Landscape link cards may crop the top and bottom of this image.';
await apply([{ type: 'site.update', socialImage: wideId }], 'A wide site image');
await eventually(async () => assert.match(await siteSocial().locator('.insp-image-name').innerText(), /wide.banner/i));
assert.equal(await siteHint.textContent(), 'Wide, about 1200 × 630 pixels', 'nothing is said of a wide one');
await apply([{ type: 'site.update', socialImage: tallId }], 'A tall site image');
await eventually(async () => assert.equal(await siteHint.textContent(), `Wide, about 1200 × 630 pixels. ${CROPPED}`));
// A page that shows the site's picture says it under its own field too.
await openPage('About');
await eventually(async () =>
  assert.equal(
    await section().locator('[data-seo-field="socialImage"]').getByText(CROPPED).count(),
    1,
    'About inherits the tall site image'
  )
);
await apply([{ type: 'site.update', socialImage: null }], 'No site image again');

step('two pages with different photos, chosen from the visual picker');
await openPage('About');
assert.equal(await imageName().innerText(), 'No sharing image', 'About has none, and the site has none');
assert.equal(await card().locator('.share-card-image').count(), 0, 'the card has no picture');
assert.equal(await sharePreview().locator('.share-preview-image').innerText(), 'No sharing image.', 'and the preview says there is none');
// Without a picture X draws its small card: a square placeholder beside the text, with a description.
assert.equal(await card('X').getAttribute('data-platform'), 'x');
const placeholder = await card('X').locator('.share-card-image.empty').boundingBox();
assert.ok(Math.abs(placeholder.width - placeholder.height) < 1, 'a square placeholder');
assert.equal(await card('X').locator('.share-card-desc').count(), 1, 'with a description');
await choose('Bedroom');
await eventually(() => assert.equal(pageFile(about).seo.socialImage, sampleAsset('bedroom'), 'About is saved with the Bedroom photo'));
await eventually(async () => assert.equal(await imageName().innerText(), 'Bedroom'));
await loaded(cardImage(), /bedroom/);
await loaded(pickerThumb(), /bedroom/);
assert.equal(pageFile(kitchens).seo.socialImage, sampleAsset('kitchen'), 'Kitchens keeps its own');

step('an open picker closes when another page opens');
await chooser().click();
await win.locator('.insp-image-pop').waitFor();
await openPage('Kitchens');
assert.equal(await win.locator('.insp-image-pop').count(), 0, 'Kitchens opens with its picker closed');
assert.equal(await imageName().innerText(), 'Kitchen');

step('the site’s image and public URL, set from the page panel, and a page that follows them');
await win.getByRole('button', { name: 'Change site image' }).click();
await siteSocial().waitFor({ state: 'visible' });
await eventually(async () =>
  assert.equal(
    await siteSocial()
      .locator('.insp-image-top .btn')
      .first()
      .evaluate((el) => el === document.activeElement),
    true,
    'Site details opens with the sharing image under the cursor'
  )
);
await setSiteImage('Studio table');
await eventually(() => assert.equal(siteFile().socialImage, sampleAsset('studio')));
const url = win
  .locator('.site-settings-view .field', { has: win.locator('label', { hasText: 'Public URL' }) })
  .getByRole('textbox', { name: 'Public URL', exact: true });
await url.fill('https://studio.example/work/');
await url.press('Tab');
await eventually(() => assert.equal(siteFile().baseUrl, 'https://studio.example/work'));

await openPage('Home');
await eventually(async () => assert.equal(await imageName().innerText(), 'Studio table', 'Home shows the site’s image'));
assert.match(await picker().innerText(), /The site’s sharing image\./, 'it says whose image it is');
assert.equal(await section().locator('.seo-image-status > span').count(), 0, 'the picker says it once, with no second line');
assert.equal(pageFile(home).seo.socialImage, undefined, 'Home stores no image of its own');
assert.equal(await back().count(), 0, 'there is nothing to clear on a page that follows the site');
assert.equal(await chooser().innerText(), 'Choose for this page…');
await loaded(cardImage(), /studio/);
await loaded(pickerThumb(), /studio/);
assert.equal((await cardText()).host, 'studio.example', 'the preview names the public URL’s host');
assert.equal((await cardText()).title, 'Harbour Lane Studio', 'the home page is titled with the site name');
await win.screenshot({ path: join(SHOTS, 'page-sharing-site-default.png') });

await openPage('Kitchens');
assert.equal(await imageName().innerText(), 'Kitchen');
await loaded(cardImage(), /kitchen/);
assert.equal(await back().innerText(), 'Use the site’s image', 'Kitchens can return to the site’s image');
assert.equal(
  await section().locator('.seo-image-status .link-btn').innerText(),
  'Change site image',
  'the site’s image is a link away from a page with its own'
);
assert.equal(
  await status()
    .getByText(/The site has no public URL yet/)
    .count(),
  0,
  'the address note goes once the site has a public URL'
);

step('replacing a page’s own photo with another from the library');
await choose('Dining room');
await eventually(() => assert.equal(pageFile(kitchens).seo.socialImage, sampleAsset('dining'), 'Kitchens is saved with the new photo'));
await eventually(async () => assert.equal(await imageName().innerText(), 'Dining room'));
await loaded(cardImage(), /dining/);
await choose('Kitchen');
await eventually(() => assert.equal(pageFile(kitchens).seo.socialImage, sampleAsset('kitchen'), 'and with its own photo again'));

step('choosing the photo the page already shows from the site keeps it for this page when the site’s image changes');
const contact = (await pageBy('Contact')).id;
await openPage('Home');
await choose('Studio table');
await eventually(() =>
  assert.equal(pageFile(home).seo.socialImage, sampleAsset('studio'), 'Home now holds the choice itself, though the site already had it')
);
assert.equal(await back().innerText(), 'Use the site’s image', 'and can return to following the site');
await win.getByRole('button', { name: 'Change site image' }).click();
await setSiteImage('Dining room');
await eventually(() => assert.equal(siteFile().socialImage, sampleAsset('dining')));
await openPage('Home');
assert.equal(await imageName().innerText(), 'Studio table', 'Home keeps what it chose');
await loaded(cardImage(), /studio/);
await openPage('Contact');
await eventually(async () => assert.equal(await imageName().innerText(), 'Dining room', 'a page that follows the site moves with it'));
await loaded(cardImage(), /dining/);
assert.equal(pageFile(contact).seo.socialImage, undefined);
// Back to following the site, with Studio table as the site's image, and Kitchens on its own photo, for the rest.
await openPage('Home');
await back().click();
await eventually(() => assert.equal(pageFile(home).seo.socialImage, undefined, 'Home follows the site again'));
await eventually(async () => assert.equal(await imageName().innerText(), 'Dining room'));
await win.getByRole('button', { name: 'Change site image' }).click();
await setSiteImage('Studio table');
await eventually(() => assert.equal(siteFile().socialImage, sampleAsset('studio')));
await openPage('Home');
await eventually(async () => assert.equal(await imageName().innerText(), 'Studio table'));

step('Use the site’s image clears the override from the keyboard, and undo and redo follow');
await openPage('Kitchens');
assert.equal(await imageName().innerText(), 'Kitchen');
await back().focus();
await win.keyboard.press('Enter');
await eventually(() => assert.equal(pageFile(kitchens).seo.socialImage, undefined, 'the page’s own image is gone from its file'));
await eventually(async () => assert.equal(await imageName().innerText(), 'Studio table', 'Kitchens now shows the site’s image'));
await loaded(cardImage(), /studio/);
await eventually(async () =>
  assert.equal(await focusedLabel(), 'Choose for this page…', 'focus lands on the chooser when the button goes')
);
assert.equal(pageFile(about).seo.socialImage, sampleAsset('bedroom'), 'About keeps Bedroom');
assert.equal(siteFile().socialImage, sampleAsset('studio'), 'the site keeps its image');
const undone = await win.evaluate(() => window.builder.project.undo());
assert.ok(undone.ok, JSON.stringify(undone));
await eventually(async () => assert.equal(await imageName().innerText(), 'Kitchen', 'undo brings the own image back'));
await loaded(cardImage(), /kitchen/);
assert.equal(pageFile(kitchens).seo.socialImage, sampleAsset('kitchen'));
const redone = await win.evaluate(() => window.builder.project.redo());
assert.ok(redone.ok, JSON.stringify(redone));
await eventually(async () => assert.equal(await imageName().innerText(), 'Studio table', 'redo clears it again'));
await loaded(cardImage(), /studio/);
assert.equal(pageFile(kitchens).seo.socialImage, undefined);
await inspectPage('Kitchens');
assert.equal(await inspectorSection().locator('.scope').count(), 0, 'the section’s heading no longer mentions an own image');
// Left with its own image again, as the closing checks expect.
await openPage('Kitchens');
await choose('Kitchen');
await eventually(() => assert.equal(pageFile(kitchens).seo.socialImage, sampleAsset('kitchen')));

step('the project closed and opened again: every page still says the same');
const closed = await win.evaluate(() => window.builder.projects.close());
assert.ok(closed === undefined || closed?.ok !== false, JSON.stringify(closed));
await win.waitForSelector('.welcome');
const reopened = await win.evaluate((d) => window.builder.projects.open(d), dir);
assert.ok(reopened.ok, JSON.stringify(reopened));
await win.waitForSelector('.editor');
await openPage('Kitchens');
await eventually(async () => assert.equal(await imageName().innerText(), 'Kitchen'));
await loaded(cardImage(), /kitchen/);
assert.equal(await back().innerText(), 'Use the site’s image');
await openPage('About');
await eventually(async () => assert.equal(await imageName().innerText(), 'Bedroom'));
await loaded(cardImage(), /bedroom/);
await openPage('Home');
await eventually(async () => assert.equal(await imageName().innerText(), 'Studio table'));
await loaded(cardImage(), /studio/);
assert.match(await picker().innerText(), /The site’s sharing image\./);
assert.equal((await cardText()).host, 'studio.example');

step('the exported pages carry the same og:image addresses');
const out = join(WORK, 'export');
const r = await withTimeout(
  win.evaluate((dest) => window.builderTest.exportStatic(dest), out),
  300000,
  'Static export'
);
assert.equal(r.ok, true, `static export succeeds: ${r.message} ${r.warnings?.join(' ') ?? ''}`);
const assets = (await snapshot()).state.assets.assets;
const expected = (id) => `https://studio.example/work/${assets[id].file.replace(/^static\//, '')}`;
const ogImages = (route) => {
  const html = readFileSync(join(out, route, 'index.html'), 'utf8');
  return [...html.matchAll(/<meta property="og:image" content="([^"]*)"/g)].map((m) => m[1]);
};
assert.deepEqual(ogImages('kitchens'), [expected(sampleAsset('kitchen'))], 'Kitchens is shared with its own photo');
assert.deepEqual(ogImages('about'), [expected(sampleAsset('bedroom'))], 'About is shared with its own photo');
assert.deepEqual(ogImages(''), [expected(sampleAsset('studio'))], 'Home is shared with the site’s image');
assert.notEqual(expected(sampleAsset('kitchen')), expected(sampleAsset('bedroom')));

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\npage-sharing: passed');
