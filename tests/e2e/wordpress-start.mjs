// Start from a WordPress site (#3698): Welcome's Start from a WordPress site… chooses a WordPress export, New project
// opens for it with the site's own name, and the project it makes opens straight on the export's import review. A
// cancelled review leaves the project as it was made; a second project, from the same export, imports its posts into
// Posts and its page into the site's pages. A file that is no WordPress site is named, and nothing is made. The app's
// chooser fixtures answer its native choosers, so nothing appears on screen.
import assert from 'node:assert/strict';
import { cpSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerChoosers, eventually, launch, scratch, step } from './harness.mjs';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'unit', 'fixtures', 'posts-import');
const { WORK, SHOTS, cleanup } = scratch('wordpress-start');
const { app, win, errors } = await launch(WORK);
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const wp = join(WORK, 'wordpress');
cpSync(join(FIXTURES, 'wordpress'), wp, { recursive: true });
const wxr = join(wp, 'export.xml');
const entry = win.locator('.welcome-action', { hasText: 'WordPress site' });
const form = win.getByRole('dialog', { name: 'New project from WordPress' });
const review = win.locator('.modal').filter({ has: win.getByRole('heading', { name: /^Import 3 posts and 1 page$/ }) });

/** Start from a WordPress site… with `file` chosen, then make the project New project offers for it, named `name`. */
async function startFrom(file, name) {
  await win.waitForSelector('.welcome');
  await answerChoosers(app, [{ dialog: 'open', selection: 'file', paths: [file] }]);
  await entry.click();
  await form.waitFor();
  assert.match(await form.getByTestId('new-project-wordpress').innerText(), /Starts from export\.xml\./);
  // The design first (#4988), then the name, with the folder and sample images under Project options.
  await form.getByRole('button', { name: 'Business', exact: true }).click();
  await form.getByRole('button', { name: 'Use this design' }).click();
  assert.match(await form.getByTestId('new-project-wordpress').innerText(), /Starts from export\.xml\./);
  assert.equal(await form.getByLabel('Site name').inputValue(), 'Riverside Bakery', 'the site’s own name is suggested');
  await form.getByRole('button', { name: 'Project options' }).click();
  await eventually(async () =>
    assert.match((await form.locator('#new-project-path .path-text').textContent()) ?? '', /[/\\]/, 'the form shows its default folder')
  );
  await form.getByLabel('Site name').fill(name);
  const samples = form.getByRole('switch', { name: 'Include sample images' });
  if ((await samples.count()) && (await samples.getAttribute('aria-checked')) === 'true') await samples.click();
  await form.getByRole('button', { name: 'Create project' }).click();
  await win.waitForSelector('.editor', { timeout: 180000 });
}

step('a file that is no WordPress site is named, and nothing is made');
const notes = join(WORK, 'notes.txt');
writeFileSync(notes, 'Opening hours: 8 till 4.');
await answerChoosers(app, [{ dialog: 'open', selection: 'file', paths: [notes] }]);
await entry.click();
await eventually(async () =>
  assert.match(
    await win.locator('.toast.error').last().innerText(),
    /“notes\.txt” looks like a file of plain text\. Choose a WordPress export,/
  )
);
// Readable whole, never scrolled inside the notice (#5222).
const text = win.locator('.toast.error .toast-text').last();
assert.ok(await text.evaluate((el) => el.scrollHeight <= el.clientHeight), 'the refusal fits its notice');
assert.ok(await text.evaluate((el) => el.scrollHeight <= 3 * 20), 'the refusal is three lines at most');
assert.equal(await form.count(), 0, 'New project is not offered');
assert.equal(await win.locator('.welcome').count(), 1);

step('the new project opens on the export’s review, and Cancel leaves it as it was made');
await startFrom(wxr, 'Riverside Draft');
await review.waitFor({ timeout: 60000 });
const made = await snapshot();
assert.match(made.dir, /riverside-draft$/);
const summary = await review.locator('.import-summary').first().innerText();
assert.match(summary, /Posts\s+2 published and 1 draft/, summary);
assert.match(summary, /Pages\s+1 published/, summary);
await review.getByRole('button', { name: 'Cancel' }).click();
await review.waitFor({ state: 'detached' });
const kept = await snapshot();
assert.equal(kept.revision, made.revision, 'a cancelled review changes nothing');
assert.deepEqual(kept.state.site.pageOrder, made.state.site.pageOrder, 'the starter’s pages are as they were made');
assert.deepEqual(Object.keys(kept.state.collections).sort(), Object.keys(made.state.collections).sort(), 'no collection was added');
assert.ok(!Object.values(kept.state.collections.posts?.entries ?? {}).some((e) => e.slug === 'winter-workshop'), 'no post was imported');

step('a second project from the same export imports its posts and pages');
await win.evaluate(() => window.builder.projects.close());
await startFrom(wxr, 'Riverside Breads');
await review.waitFor({ timeout: 60000 });
const dir = (await snapshot()).dir;
assert.match(dir, /riverside-breads$/);
// The tagline and language the export gives are ticked in a project just made from it, over the design's own (#5966).
const settings = review.getByRole('group', { name: 'The old site’s settings' });
assert.ok(await settings.getByRole('checkbox', { name: 'Tagline: “Bread and cakes”' }).isChecked(), 'the old tagline is ticked');
assert.ok(await settings.getByRole('checkbox', { name: 'Language: en-US' }).isChecked(), 'the old language is ticked');
await review.getByTestId('post-import-details').locator('summary').click();
await review.getByTestId('post-import-settings-summary').waitFor();
assert.equal(await review.getByTestId('post-import-settings-summary').innerText(), 'Tagline and language');
await win.screenshot({ path: join(SHOTS, 'wordpress-start-settings.png') });
await review.getByTestId('post-import-confirm').click();
await win.locator('.modal').getByTestId('post-import-result-lead').waitFor({ timeout: 60000 });
await win.locator('.modal').getByRole('button', { name: 'Close' }).last().click();
await win.locator('.modal').waitFor({ state: 'detached' });
await eventually(async () => {
  const s = (await snapshot()).state;
  const slugs = Object.values(s.collections.posts?.entries ?? {})
    .map((e) => e.slug)
    .sort();
  assert.deepEqual(
    slugs.filter((x) => ['spring-menu', 'summer-plans', 'winter-workshop'].includes(x)),
    ['spring-menu', 'summer-plans', 'winter-workshop'],
    `the export’s posts are in Posts: ${slugs}`
  );
  const titles = s.site.pageOrder.map((id) => s.pages[id].title);
  assert.ok(titles.includes('About us'), `the export’s page is a page of the site: ${titles}`);
  assert.deepEqual(
    [s.site.name, s.site.description, s.site.language],
    ['Riverside Breads', 'Bread and cakes', 'en-US'],
    'the site has the name given it, and the export’s tagline and language'
  );
});
assert.ok(existsSync(join(dir, 'siteorigin.project.json')));

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('wordpress-start: ok');
