// Design capture for a page conflict merged difference by difference in Project health (#6862): the About page changed
// on disk in five places (its title, its search description, two headings and a list item) while a save was
// interrupted, compared and merged with a mixed set of picks, and the Contact page changed in its title alone. At the
// issue's laptop size (1280 × 800) and in a window tall enough to hold the whole row. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/health-conflict-merge.mjs
//
// The conflicts are real: the project documents are written on disk as an interrupted save leaves them, and every pick
// goes through the app. Busy states hold the main process's own handler for a moment. Writes `{state}--{theme}.png`;
// every capture checks its state on screen and throws rather than writing a wrong image.
import { _electron as electron } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('conflict merge capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'health-conflict-merge');
mkdirSync(OUT, { recursive: true });
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-merge-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const W = 1280;
const H = 800;
// Tall enough for the dialog (89vh at most) to hold the whole conflict row, merge and all, unscrolled.
const TALL = 2800;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
win.setDefaultTimeout(60000);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 600)));
await win.setViewportSize({ width: W, height: H });
await win.waitForSelector('.welcome', { timeout: 120000 });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system', developerMode: false }));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const sha = (s) => createHash('sha256').update(s).digest('hex');

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/**
 * Capture a state. `area`: 'window', 'modal' (the dialog and a margin), or a selector inside the dialog, captured on
 * its own. `check` (with `text`, when given) must be visible at the moment of capture.
 */
async function shot(state, check, { themes = BOTH, area = 'modal', text = null, keepPointer = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (!keepPointer) await win.mouse.move(4, 4);
    await pause(200);
    const target = text ? win.locator(check, { hasText: text }).first() : win.locator(check).first();
    await target.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
    if (!(await target.isVisible().catch(() => false))) {
      await win.screenshot({ path: join(OUT, `${state}--${theme}.failed.jpg`), type: 'jpeg' }).catch(() => {});
      throw new Error(`state "${state}" (${theme}) did not render "${check}"${text ? ` with "${text}"` : ''}; refusing to write`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    if (area === 'window') await win.screenshot({ path });
    else if (area === 'modal') {
      const vp = win.viewportSize();
      const b = await win.locator('.modal').first().boundingBox();
      const x = Math.max(0, Math.floor(b.x - 20));
      const y = Math.max(0, Math.floor(b.y - 20));
      await win.screenshot({
        path,
        clip: { x, y, width: Math.min(vp.width - x, Math.ceil(b.width + 40)), height: Math.min(vp.height - y, Math.ceil(b.height + 40)) }
      });
    } else {
      const el = win.locator(area).first();
      await el.scrollIntoViewIfNeeded();
      await pause(100);
      const b = await el.boundingBox();
      const pad = 12;
      await win.screenshot({
        path,
        clip: { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: b.width + 2 * pad, height: b.height + 2 * pad }
      });
    }
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
async function eventually(check, what, timeout = 30000) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await pause(250);
  }
}
const pageNamed = (snap, title) => {
  const p = Object.values(snap.state.pages).find((x) => x.title === title);
  if (!p) throw new Error(`no page called ${title}`);
  return p;
};
const openHealth = async () => {
  await win.locator('.status-bar button.problems').click();
  await win.locator('.modal').first().waitFor();
  await pause(400);
};
const closeHealth = async () => {
  await win.keyboard.press('Escape');
  await win.locator('.modal').first().waitFor({ state: 'detached' });
  await pause(200);
};
const tall = () => win.setViewportSize({ width: W, height: TALL });
const normal = () => win.setViewportSize({ width: W, height: H });
const dialog = () => win.locator('.modal').first();
const row = (text) => dialog().locator('.health-row', { hasText: text }).first();
/** A conflict's row, by the file it is about. */
const ROW = (path) => `.modal .health-row[data-item="conflict:${path}"]`;
/** Hold one of the main process's handlers for `ms` before it answers. */
const holdHandler = (channel, ms) =>
  app.evaluate(
    ({ ipcMain }, [channel, ms]) => {
      const handlers = ipcMain._invokeHandlers;
      const original = handlers?.get(channel);
      if (!original) throw new Error(`no handler for ${channel}`);
      globalThis.__held ??= {};
      globalThis.__held[channel] = original;
      handlers.set(channel, (...args) => new Promise((resolve) => setTimeout(() => resolve(original(...args)), ms)));
    },
    [channel, ms]
  );
const releaseHandler = (channel) =>
  app.evaluate(({ ipcMain }, channel) => {
    ipcMain._invokeHandlers.set(channel, globalThis.__held[channel]);
  }, channel);
/** Scroll a part of the open dialog to its top. */
const scrollTo = async (sel) => {
  await win
    .locator(sel)
    .first()
    .evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await pause(300);
};

// The merge's own controls, found by what they say, so the capture follows the design rather than its markup.
const compare = async (subject) => {
  await row(subject).getByRole('button', { name: 'Compare versions' }).click();
  await dialog().locator('.version-pane').first().waitFor();
  await pause(400);
};
const hide = async (subject) => {
  await row(subject).getByRole('button', { name: 'Hide versions' }).click();
  await pause(300);
};
const openMerge = async (subject) => {
  await row(subject).locator('.conflict-merge summary').first().click();
  await row(subject).locator('.conflict-merge .merge-hunk').first().waitFor();
  await pause(300);
};
/** Pick a version of the difference `k` (from 1): 'studio', 'disk' or 'both'. */
const pick = async (subject, k, which) => {
  const group = row(subject).getByRole('group', { name: new RegExp(`^Difference ${k} of \\d+`) });
  const name = which === 'studio' ? /SiteOrigin Studio/ : which === 'disk' ? /file on disk/ : /^Both/;
  const radio = group.getByRole('radio', { name }).first();
  await radio.check({ force: true, timeout: 10000 }).catch(() => {});
  if (!(await radio.isChecked({ timeout: 5000 }).catch(() => false))) {
    await win.screenshot({ path: join(OUT, `pick-${k}-${which}.failed.jpg`), type: 'jpeg' }).catch(() => {});
    throw new Error(`difference ${k}: ${which} was not picked${errors.length ? `\n${errors.join('\n')}` : ''}`);
  }
  await pause(150);
};

// ---- A business site, then its About and Contact pages changed on disk while a save was interrupted ----
const sites = join(WORK, 'sites');
const created = await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
if (!created?.ok) throw new Error(`project creation failed: ${created?.message}`);
await win.waitForSelector('.editor', { timeout: 120000 });
await win.frameLocator('.frame-box iframe').locator('h1').first().waitFor({ timeout: 240000 });
await pause(1500);
const first = await snapshot();
const dir = first.dir;
const ABOUT_DOC = `siteorigin/pages/${pageNamed(first, 'About').id}.json`;
const CONTACT_DOC = `siteorigin/pages/${pageNamed(first, 'Contact').id}.json`;
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
{
  const local = (...p) => join(dir, '.siteorigin', ...p);
  const blob = (content) => {
    const h = sha(content);
    writeFileSync(local('history', 'blobs', `${h}.json`), content);
    return h;
  };
  const about = readFileSync(join(dir, ABOUT_DOC), 'utf8');
  const contact = readFileSync(join(dir, CONTACT_DOC), 'utf8');
  /** One value replaced where it stands, so the file differs in that line alone. */
  const swap = (text, from, to) => {
    if (!text.includes(from)) throw new Error(`the About page has no ${from}`);
    return text.replace(from, to);
  };
  let edited = about;
  edited = swap(edited, '"title": "About"', '"title": "About the studio"');
  edited = swap(
    edited,
    '"description": "Meet the team behind Harbour Lane Studio."',
    '"description": "London architects for garden rooms and rear extensions."'
  );
  edited = swap(edited, '"heading": "Fifteen years of homes, studios and cafés"', '"heading": "Your first meeting with an architect"');
  edited = swap(
    edited,
    '"text": "A written list of priorities to keep, whoever you hire"',
    '"text": "Plans and progress photos every other Thursday"'
  );
  edited = swap(edited, '"heading": "The people you will work with"', '"heading": "Meet the London team"');
  // The banner's empty second label swapped for a note it doesn't have: two different fields, where keeping both applies.
  if (/"note":/.test(about)) throw new Error('the About page already has a note');
  edited = swap(edited, '"secondaryLabel": ""', '"note": "We reply within two working days, with a date for a first visit."');
  // The team section's only variant swapped for another: keeping both leaves no comma between them, so it can't be read.
  edited = swap(edited, '"tone": "muted"', '"layout": "wide"');
  const retitled = (text, title) => `${JSON.stringify({ ...JSON.parse(text), title }, null, 2)}\n`;
  writeFileSync(join(dir, ABOUT_DOC), edited);
  writeFileSync(join(dir, CONTACT_DOC), retitled(contact, 'Get in touch'));
  writeFileSync(
    local('conflicts.json'),
    JSON.stringify({
      conflicts: [
        { path: ABOUT_DOC, reason: 'Changed outside SiteOrigin Studio while a save was interrupted.', builder: blob(about) },
        { path: CONTACT_DOC, reason: 'Changed outside SiteOrigin Studio while a save was interrupted.', builder: blob(contact) }
      ]
    })
  );
}
{
  const opened = await win.evaluate((d) => window.builder.projects.open(d), dir);
  if (!opened?.ok) throw new Error(`could not reopen: ${opened?.message}`);
  await win.waitForSelector('.editor', { timeout: 120000 });
  await pause(2500);
}
await eventually(async () => (await snapshot()).conflicts.length === 2, 'two conflicts');

// ---- Compared at laptop size: the two whole versions, and the way to merge them ----
await openHealth();
await compare('About page');
await scrollTo(ROW(ABOUT_DOC));
await shot('compare-1280', `${ROW(ABOUT_DOC)} .version-pane`, { themes: LIGHT });

// ---- Merging: opened, nothing picked yet ----
await tall();
await pause(400);
await openMerge('About page');
await shot('merge-start-row', `${ROW(ABOUT_DOC)} .merge-hunk`, { area: ROW(ABOUT_DOC), themes: LIGHT });

// ---- The issue's own decision: the new title and the first changed heading from disk, the rest from Studio ----
await pick('About page', 1, 'disk');
await pick('About page', 3, 'disk');
{
  const tally = (await row('About page').locator('.merge-tally').textContent()).trim();
  const want = '2 of 7 chosen: 2 from the file on disk. The other 5 use SiteOrigin Studio’s version until you choose.';
  if (tally !== want) throw new Error(`the tally says "${tally}"`);
}
await shot('merge-mixed-row', `${ROW(ABOUT_DOC)} .merge-hunk`, { area: ROW(ABOUT_DOC) });
// The same in forced colours (Windows High Contrast), where the shadows are dropped and the edges drawn in system colours.
await win.emulateMedia({ forcedColors: 'active' });
await pause(300);
await shot('merge-mixed-forced', `${ROW(ABOUT_DOC)} .merge-hunk`, { area: `${ROW(ABOUT_DOC)} .conflict-merge`, themes: LIGHT });
await win.emulateMedia({ forcedColors: 'none' });
await pause(300);

// The same at laptop size: where the picks start, and where the result and its button are.
await normal();
await pause(400);
await scrollTo(`${ROW(ABOUT_DOC)} .conflict-merge`);
await shot('merge-mixed-1280-picks', `${ROW(ABOUT_DOC)} .merge-hunk`, { themes: LIGHT });
await scrollTo(`${ROW(ABOUT_DOC)} .merge-hunk >> nth=-1`);
await shot('merge-mixed-1280-result', `${ROW(ABOUT_DOC)} .merge-commit`, { themes: LIGHT });

// ---- The merged file itself, each difference labelled with where its lines came from ----
await tall();
await pause(400);
await row('About page').getByRole('button', { name: 'Merged file text' }).click();
await pause(300);
await shot('merge-file-row', `${ROW(ABOUT_DOC)} .merge-file .code-view`, { area: `${ROW(ABOUT_DOC)} .conflict-merge`, themes: LIGHT });
await row('About page').getByRole('button', { name: 'Merged file text' }).click();
await pause(300);

// ---- Put aside half chosen: hidden and compared again, the picks are still there ----
await normal();
await pause(400);
await hide('About page');
await compare('About page');
await scrollTo(`${ROW(ABOUT_DOC)} .conflict-merge`);
await shot('merge-resumed-1280', `${ROW(ABOUT_DOC)} .conflict-merge summary`, { text: 'chosen', themes: LIGHT });
await tall();
await pause(400);
await openMerge('About page');
for (const k of [1, 3]) {
  const radio = row('About page')
    .getByRole('group', { name: new RegExp(`^Difference ${k} of \\d+`) })
    .getByRole('radio', { name: /file on disk/ });
  if (!(await radio.isChecked())) throw new Error(`difference ${k}'s pick was lost when the versions were hidden`);
}

// ---- Both, for the differences where each side sets something the other doesn't: one that makes a readable file, one
// that doesn't, said where it was chosen and under the held button ----
await pick('About page', 6, 'both');
await pick('About page', 7, 'both');
await shot('merge-both-row', `${ROW(ABOUT_DOC)} .merge-hunk-error`, { area: ROW(ABOUT_DOC), themes: LIGHT });
const useMerged = () => row('About page').getByRole('button', { name: 'Use the merged version' });
{
  const errors = await row('About page').locator('.merge-hunk-error').count();
  const in6 = await row('About page')
    .getByRole('group', { name: /^Difference 6 of 7/ })
    .locator('.merge-hunk-error')
    .count();
  if (errors !== 1 || in6 !== 1) throw new Error(`expected one error, at difference 6; found ${errors} (${in6} at 6)`);
  if ((await useMerged().getAttribute('aria-disabled')) !== 'true') throw new Error('the merge is not held for an unreadable file');
}
// Difference 6 put right: difference 7 kept both ways is a readable file, and the merge can be used.
await pick('About page', 6, 'studio');
await shot('merge-both-valid', `${ROW(ABOUT_DOC)} .merge-commit`, { area: `${ROW(ABOUT_DOC)} .conflict-merge`, themes: LIGHT });
if ((await useMerged().getAttribute('aria-disabled')) === 'true') throw new Error('a readable Both is held');

// ---- Every difference from disk: the merge is the file on disk whole ----
for (const k of [1, 2, 3, 4, 5, 6, 7]) await pick('About page', k, 'disk');
await shot('merge-all-disk-row', `${ROW(ABOUT_DOC)} .merge-hunk`, { area: ROW(ABOUT_DOC), themes: LIGHT });
{
  if ((await useMerged().getAttribute('aria-disabled')) === 'true') throw new Error('every difference from disk is held');
  const says = await row('About page').locator('.merge-commit > span').textContent();
  if (!says.includes('the same file as Keep the file on disk')) throw new Error(`the all-disk merge says "${says}"`);
}

// ---- Keyboard: a pick focused from the keyboard ----
await pick('About page', 2, 'studio');
await pick('About page', 4, 'studio');
await pick('About page', 5, 'studio');
await pick('About page', 6, 'studio');
await pick('About page', 7, 'studio');
await row('About page')
  .getByRole('group', { name: /^Difference 2 of \d+/ })
  .getByRole('radio', { checked: true })
  .focus();
await win.keyboard.press('ArrowRight');
await win.keyboard.press('ArrowLeft');
await pause(200);
await shot('merge-focus', `${ROW(ABOUT_DOC)} input[type="radio"]:focus-visible`, {
  area: `${ROW(ABOUT_DOC)} .conflict-merge`,
  themes: LIGHT,
  keepPointer: true
});

// ---- The merged version being used: the dialog held while it runs ----
await holdHandler('project:resolveConflict', 5000);
await row('About page').getByRole('button', { name: 'Use the merged version' }).click();
await pause(400);
await shot('merge-busy', `${ROW(ABOUT_DOC)} .conflict-merge button.running`, {
  area: `${ROW(ABOUT_DOC)} .conflict-merge`,
  themes: LIGHT,
  keepPointer: true
});
await eventually(async () => (await snapshot()).conflicts.length === 1, 'the About page merged');
await releaseHandler('project:resolveConflict');
await pause(800);
{
  // What was written is the merge picked: the new title and first heading from disk, the rest as Studio had them.
  const merged = readFileSync(join(dir, ABOUT_DOC), 'utf8');
  for (const want of [
    '"title": "About the studio"',
    'Your first meeting with an architect',
    'Meet the team behind',
    'A written list of priorities',
    'The people you will work with',
    '"secondaryLabel": ""'
  ])
    if (!merged.includes(want)) throw new Error(`the merged About page lacks ${want}`);
}

// ---- One changed title: the Contact page ----
await normal();
await pause(400);
await compare('Contact page');
await scrollTo(ROW(CONTACT_DOC));
await shot('title-only-1280', `${ROW(CONTACT_DOC)} .version-pane`, { themes: LIGHT });
await tall();
await pause(400);
if (await row('Contact page').locator('.conflict-merge summary').count()) await openMerge('Contact page');
await shot('title-only-row', `${ROW(CONTACT_DOC)} .version-pane`, { area: ROW(CONTACT_DOC) });
await hide('Contact page');
await closeHealth();

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`conflict merge capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
