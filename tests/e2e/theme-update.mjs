// Theme component updates in the real app (#103): a project whose installed hero is older than the theme's opens with
// an update offered in Project health; Update replaces the definition and its lock entry with the theme's, and Undo
// puts the older ones back, leaving the page untouched both ways.
//
// Then a whole release (#5353): a project made with Studio 1.0.0, installed from a file, keeps its look once 1.1.0
// installs; Project health offers 1.1.0, saying what it changes; Update moves the theme lock's release, the site's
// base stylesheet and the theme's components together; one Undo puts all of it back, and the offer returns.
//
// Before it is taken (#6335), Compare your pages shows the site's own page before and after it, a headline wrapping
// differently in the release's font; closing it changes nothing, an edit made meanwhile prepares the pages again, and
// taken from there, the update leaves the page it showed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerChoosers, createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('theme-update');
const { app, win, errors } = await launch(WORK);
await createProject(win, { name: 'Outdated Studio', parentDir: join(WORK, 'sites'), starter: 'business' });
const dir = join(WORK, 'sites', 'outdated-studio');
const HERO = 'foundation.hero.split';
const DEF = join(dir, 'siteorigin/components', HERO, 'component.json');
const LOCK = join(dir, 'siteorigin/theme-lock.json');
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const homeFile = async () => {
  const s = await snapshot();
  return join(dir, 'siteorigin/pages', `${s.state.site.homePageId}.json`);
};

step('make the installed hero an older release of itself, while the project is closed');
const current = { def: json(DEF), entry: json(LOCK).components[HERO] };
assert.match(current.entry.hash, /^sha256:/, 'the hero was installed from the theme');
const older = { ...current.def, description: 'An older description of the split hero.' };
// The lock records the hash of the definition as the theme shipped it: this older one is still unmodified theme data.
const olderHash = `sha256:${createHash('sha256').update(JSON.stringify(older)).digest('hex')}`;
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
writeFileSync(DEF, JSON.stringify(older, null, '\t') + '\n');
const lock = json(LOCK);
const olderEntry = { ...current.entry, version: '0.0.1', hash: olderHash };
lock.components[HERO] = olderEntry;
writeFileSync(LOCK, JSON.stringify(lock, null, '\t') + '\n');

step('reopen: Project health offers the update');
const reopened = await win.evaluate((d) => window.builder.projects.open(d), dir);
assert.ok(reopened.ok, `the project reopens: ${JSON.stringify(reopened)}`);
await win.waitForSelector('.editor');
await eventually(async () =>
  assert.deepEqual(
    (await snapshot()).themeUpdates?.available.map((u) => u.id),
    [HERO],
    'the older hero is offered an update'
  )
);
const pageFile = await homeFile();
const page = readFileSync(pageFile, 'utf8');
await win.locator('.status-bar button.problems').click();
const health = win.getByRole('dialog', { name: 'Project health' });
await health.waitFor();
await eventually(async () => assert.ok(await health.getByText('1 theme component has an update.').isVisible(), 'the update is listed'));
// What the update changes is said before it is taken (#5358): this one adds nothing and leaves the hero's code as it is.
const offer = health.locator(`[data-item="update:${HERO}"]`);
await eventually(async () =>
  assert.ok(
    await offer.getByText('Updates it to its theme’s current release, with nothing new to set.').isVisible(),
    'the update says what it changes'
  )
);
await win.screenshot({ path: join(SHOTS, 'theme-update-offered.png') });

step('Update replaces the definition and its lock entry with the theme’s');
await offer.getByRole('button', { name: `Update ${current.def.name}`, exact: true }).click();
await eventually(() => {
  assert.deepEqual(json(DEF), current.def, 'the hero is the theme’s current version');
  assert.deepEqual(json(LOCK).components[HERO], current.entry, 'the lock records the current version and its hash');
});
await eventually(async () => assert.deepEqual((await snapshot()).themeUpdates?.available ?? [], [], 'nothing is left to update'));
await eventually(async () => assert.equal(await health.getByText('1 theme component has an update.').count(), 0, 'the offer is gone'));
assert.equal(readFileSync(pageFile, 'utf8'), page, 'the page is untouched');
await health.getByRole('button', { name: 'Close', exact: true }).last().click();
await health.waitFor({ state: 'detached' });

step('Undo puts the older definition back');
await win.getByRole('button', { name: `Undo Update ${current.def.name}` }).click();
await eventually(() => {
  assert.deepEqual(json(DEF), older, 'the older hero is back');
  assert.deepEqual(json(LOCK).components[HERO], olderEntry, 'and its lock entry');
});
await eventually(async () =>
  assert.deepEqual(
    (await snapshot()).themeUpdates?.available.map((u) => u.id),
    [HERO],
    'the update is offered again'
  )
);
assert.equal(readFileSync(pageFile, 'utf8'), page, 'the page is still untouched');

step('a project made with Studio 1.0.0, installed from a file');
// Two releases of one theme, the newer with another base stylesheet (its mark), accent default, font and motion.
const MARK = '/* data-theme newer release */';
const sopack = (version, look = '') => {
  const out = join(WORK, `studio-${version}.sopack`);
  const made = spawnSync(
    'npx',
    ['tsx', '--tsconfig', 'tsconfig.node.json', 'tests/e2e/fixtures/data-theme.ts', out, 'studio', 'Studio', version, look],
    { cwd: process.cwd(), encoding: 'utf8', shell: process.platform === 'win32' }
  );
  assert.equal(made.status, 0, `Studio ${version} is made: ${made.stderr}`);
  return out;
};
const install = async (file) => {
  await answerChoosers(app, [{ dialog: 'open', paths: [file] }]);
  const r = await win.evaluate(() => window.builder.app.installTheme());
  assert.equal(r.ok, true, `the theme file installs: ${JSON.stringify(r)}`);
};
await install(sopack('1.0.0', 'lora'));
await createProject(win, { name: 'Studio Site', parentDir: join(WORK, 'sites'), themeId: 'studio', starter: 'blank' });
const site = join(WORK, 'sites', 'studio-site');
const SITE_LOCK = join(site, 'siteorigin/theme-lock.json');
const themeCssFile = join(site, 'src/lib/siteorigin/styles/theme.css');
const adopted = json(SITE_LOCK);
assert.equal(adopted.theme.version, '1.0.0', 'the project adopts Studio 1.0.0');
const sections = Object.entries(adopted.components).filter(([, e]) => e.theme === 'studio');
assert.ok(sections.length > 0, 'the project has components from Studio');
const defFile = (id) => join(site, 'siteorigin/components', id, 'component.json');
const studioDefs = () => Object.fromEntries(sections.map(([id]) => [id, readFileSync(defFile(id), 'utf8')]));
const adoptedDefs = studioDefs();
for (const [id] of sections) assert.equal(JSON.parse(adoptedDefs[id]).provenance?.packVersion, '1.0.0', `${id} is 1.0.0’s`);
await eventually(() => assert.ok(!readFileSync(themeCssFile, 'utf8').includes(MARK), 'its stylesheet is 1.0.0’s'));
const adoptedCss = readFileSync(themeCssFile, 'utf8');
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');

step('Studio 1.1.0 installs, and the project keeps its look');
await install(sopack('1.1.0', 'newer'));
const newer = await win.evaluate(async () => (await window.builder.app.catalogue()).packs.find((p) => p.id === 'studio'));
assert.equal(newer?.version, '1.1.0', 'Studio 1.1.0 is the release installed under its ID');
const back = await win.evaluate((d) => window.builder.projects.open(d), site);
assert.ok(back.ok, `the project reopens: ${JSON.stringify(back)}`);
await win.waitForSelector('.editor');
// Its preview is up, so the site has been generated for this opening.
await win.frameLocator('.frame-box iframe').locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 90000 });
assert.equal((await snapshot()).readOnly ?? null, null, 'it opens to edit');
assert.deepEqual(json(SITE_LOCK), adopted, 'its theme lock is as it was');
assert.deepEqual(studioDefs(), adoptedDefs, 'its components are as they were');
assert.equal(readFileSync(themeCssFile, 'utf8'), adoptedCss, 'its stylesheet is still 1.0.0’s');

step('Project health offers Studio 1.1.0, saying what it changes');
await eventually(async () => assert.equal((await snapshot()).themeUpdates?.release?.version, '1.1.0', 'the release is offered'));
await win.locator('.status-bar button.problems').click();
const offered = win.getByRole('dialog', { name: 'Project health' });
await offered.waitFor();
const row = offered.locator('[data-item="release"]');
await eventually(async () => assert.ok(await row.getByText('Studio 1.1.0 is available.').isVisible(), 'the release is listed'));
assert.match(await row.innerText(), /This site uses 1\.0\.0, and keeps its look until you update it\./, 'it says the site keeps its look');
await row.locator('summary', { hasText: 'What updating to 1.1.0 changes' }).click();
await eventually(async () => {
  const text = await row.innerText();
  assert.match(text, /Changes the theme’s base stylesheet\./, 'the stylesheet is named');
  assert.match(text, /Adds the Inter font\./, 'the font is named');
  assert.match(text, /theme components? updates? with it/, 'the components that move are counted');
});
assert.doesNotMatch(await row.innerText(), /[·•|]/, 'no character stands between facts');
await win.screenshot({ path: join(SHOTS, 'theme-release-offered.png') });

/** A headline as a page shows it: its words, font, lines and size, at the width the page is laid out at. */
const headline = (page) =>
  page
    .locator('main h1, main h2')
    .first()
    .evaluate((el) => {
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      return {
        width: window.innerWidth,
        text: el.textContent.trim(),
        font: style.fontFamily.split(',')[0],
        lines,
        box: [Math.round(box.width), Math.round(box.height)]
      };
    });
const apply = async (operations, label) => {
  const r = await win.evaluate(([operations, label]) => window.builder.project.apply({ operations, label }), [operations, label]);
  assert.equal(r.ok, true, `${label}: ${JSON.stringify(r.error)}`);
};
const compare = win.getByRole('dialog', { name: 'Compare your pages' });
const sides = ['before', 'after'];
const shownIn = (side) => compare.frameLocator(`[data-side="${side}"] iframe`);
const compared = () => compare.locator('.release-compare[data-state="ready"]').waitFor({ timeout: 60000 });
// One line on a phone in Studio 1.0.0's Lora, and two in 1.1.0's Inter.
const HEADLINE = 'Coffee and goods by the sea';

step('Compare your pages shows the headline before and after, changing nothing');
const home = (await snapshot()).state.site.homePageId;
await apply(
  [{ type: 'node.insert', owner: { kind: 'page', id: home }, parentId: null, index: 0, primitive: 'heading', text: HEADLINE }],
  'Add a headline'
);
const untouched = async () => {
  const s = await snapshot();
  return {
    lock: json(SITE_LOCK),
    defs: studioDefs(),
    css: readFileSync(themeCssFile, 'utf8'),
    page: readFileSync(join(site, 'siteorigin/pages', `${home}.json`), 'utf8'),
    revision: s.revision,
    history: s.history
  };
};
await eventually(() => assert.ok(readFileSync(join(site, 'siteorigin/pages', `${home}.json`), 'utf8').includes(HEADLINE), 'it is saved'));
const was = await untouched();
await row.getByRole('button', { name: 'Compare your pages', exact: true }).click();
await compared();
assert.equal(await compare.getByRole('combobox').inputValue(), home, 'it starts on the page in front');
const wide = await Promise.all(sides.map((s) => headline(shownIn(s))));
await win.screenshot({ path: join(SHOTS, 'theme-release-compare-desktop.png') });
await compare.getByRole('radio', { name: 'Phone' }).click();
await eventually(async () => assert.equal((await headline(shownIn('after'))).width, 390, 'both are laid out at a phone’s width'));
const narrow = await Promise.all(sides.map((s) => headline(shownIn(s))));
await win.screenshot({ path: join(SHOTS, 'theme-release-compare-phone.png') });
for (const [before, after] of [wide, narrow]) {
  assert.equal(before.text, HEADLINE, 'the site’s own words, before');
  assert.equal(after.text, HEADLINE, 'and after');
  assert.match(after.font, /Inter/, 'after is set in the release’s font');
  assert.notEqual(before.font, after.font, 'before is in the font the site has');
}
assert.deepEqual(
  narrow.map((h) => h.lines),
  [1, 2],
  'the headline wraps onto a second line in the new font on a phone'
);
await compare.getByRole('button', { name: 'Close', exact: true }).last().click();
await compare.waitFor({ state: 'detached' });
assert.deepEqual(await untouched(), was, 'nothing of the project changed');

step('Update to Studio 1.1.0 moves the release, its styles and its components together');
await row.getByRole('button', { name: 'Update to Studio 1.1.0', exact: true }).click();
await eventually(() => {
  const now = json(SITE_LOCK);
  assert.deepEqual(now.theme, { ...adopted.theme, version: '1.1.0', digest: newer.digest }, 'the lock records 1.1.0, by its digest');
  for (const [id] of sections) {
    const def = JSON.parse(readFileSync(defFile(id), 'utf8'));
    assert.equal(def.provenance?.packVersion, '1.1.0', `${id} is 1.1.0’s definition`);
    assert.equal(now.components[id].version, '1.1.0', `and its lock entry says so`);
    assert.equal(now.components[id].digest, newer.digest, `from that release`);
  }
  assert.ok(readFileSync(themeCssFile, 'utf8').includes(MARK), 'the stylesheet is 1.1.0’s');
});
await eventually(async () => assert.equal((await snapshot()).themeUpdates?.release, undefined, 'nothing newer is offered'));
await offered.getByRole('button', { name: 'Close', exact: true }).last().click();
await offered.waitFor({ state: 'detached' });

step('one Undo puts the site back on Studio 1.0.0');
await win.getByRole('button', { name: 'Undo Update the site to Studio 1.1.0' }).click();
await eventually(() => {
  assert.deepEqual(json(SITE_LOCK), adopted, 'the lock is as it was, its components’ entries included');
  assert.deepEqual(studioDefs(), adoptedDefs, 'every component is 1.0.0’s again, byte for byte');
  assert.equal(readFileSync(themeCssFile, 'utf8'), adoptedCss, 'the stylesheet is 1.0.0’s again');
});
await eventually(async () => assert.equal((await snapshot()).themeUpdates?.release?.version, '1.1.0', 'the release is offered again'));

step('an edit made meanwhile prepares the pages again');
await win.locator('.status-bar button.problems').click();
await row.getByRole('button', { name: 'Compare your pages', exact: true }).click();
await compared();
const EDITED = 'Coffee and goods by the harbour wall';
const heading = Object.values((await snapshot()).state.pages[home].nodes).find((n) => JSON.stringify(n).includes(HEADLINE));
await apply(
  [{ type: 'node.setContent', owner: { kind: 'page', id: home }, nodeId: heading.id, field: 'text', value: EDITED }],
  'Change the headline'
);
for (const side of sides)
  await eventually(async () => assert.equal((await headline(shownIn(side))).text, EDITED, `the page ${side} has the edit`));
await compared();
const promised = await headline(shownIn('after'));

step('Update from the comparison leaves the page it showed');
await compare.getByRole('button', { name: 'Update to Studio 1.1.0', exact: true }).click();
await compare.waitFor({ state: 'detached', timeout: 60000 });
await eventually(() => assert.equal(json(SITE_LOCK).theme.version, '1.1.0', 'the site is on 1.1.0'));
await offered.getByText('The site uses Studio 1.1.0 now.').waitFor();
await offered.getByRole('button', { name: 'Close', exact: true }).last().click();
await offered.waitFor({ state: 'detached' });
await eventually(async () =>
  assert.deepEqual(await headline(win.frameLocator('.frame-box iframe')), promised, 'the headline is the one the comparison showed')
);
await win.getByRole('button', { name: 'Undo Update the site to Studio 1.1.0' }).click();
await eventually(() => assert.deepEqual(json(SITE_LOCK), adopted, 'one Undo puts the site back on 1.0.0'));

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\ntheme-update: passed');
