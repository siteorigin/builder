// Opening an editable project ZIP (#263): a Business project with its sample images is exported as a ZIP file, and a
// recipient opens that ZIP file from Welcome's Open project. They choose where the working copy goes, trust it, and
// edit it with its pages and media intact. Opening the same ZIP file again makes a second copy beside the first
// without touching it; cancelling while it unpacks leaves nothing behind, and a cancel once the finished copy is moving
// into its folder says it is kept (#6450); a website ZIP is explained instead. An app
// stopped with the copy about to move into place says on its next launch what it left, and clears it (#6451). The
// app's chooser fixtures answer its native choosers, so nothing appears on screen.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { killTree } from '../driver/processes.ts';
import {
  answerChoosers,
  chooseMenu,
  choosersShown,
  createProject,
  eventually,
  launch,
  menuItem,
  scratch,
  step,
  withTimeout,
  zipFixture
} from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('open-zip');
const { app, win, errors } = await launch(WORK);
const name = 'Harbour Lane Studio';
const exportsDir = join(WORK, 'exports');
const recipient = join(WORK, 'recipient');
mkdirSync(exportsDir, { recursive: true });
mkdirSync(recipient, { recursive: true });
const zip = join(exportsDir, 'harbour-lane-studio-source.zip');

/** The next native pickers answer with these paths, in order: the ZIP file, then where its copy goes. A picker nobody
 *  answered is closed and recorded, which the end of the script checks for. */
const answerPickers = (paths, to = app) =>
  answerChoosers(
    to,
    paths.map((p) => ({ dialog: 'open', paths: [p] }))
  );
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
/** Every library file of a project, with its hash. */
const library = (dir, snap) => Object.fromEntries(Object.values(snap.state.assets.assets).map((a) => [a.file, sha(join(dir, a.file))]));
/** Choose File > Open Project… in the native menu, through its own handler, as the menu bar or its shortcut does. */
/** File > Open Project…, once the menu offers it: a dialog that has just closed gives it back a moment later (#4119). */
const openProjectCommand = async () => {
  await eventually(async () => assert.equal((await menuItem(app, 'File', 'Open Project…'))?.enabled, true, 'Open Project… is offered'));
  return chooseMenu(app, ['File', 'Open Project…']);
};

step('the sender exports the editable project as a ZIP file');
await createProject(win, { name, parentDir: join(WORK, 'sender'), starter: 'business', sampleImages: true });
const sent = await snapshot();
const sentPages = sent.state.site.pageOrder.map((id) => sent.state.pages[id].route);
const sentLibrary = library(sent.dir, sent);
assert.ok(Object.keys(sentLibrary).length >= 3, `the Business starter brings its sample images (${Object.keys(sentLibrary).length})`);
// Its sample content is reviewed, all but the first item kept as it is (#6374).
const samples = (snap) =>
  snap.diagnostics
    .filter((d) => d.code.startsWith('SAMPLE_'))
    .map((d) => `${d.code}|${d.owner?.kind ?? ''}:${d.owner?.id ?? ''}|@${d.site ?? ''}`);
const [unreviewed, ...reviewed] = await eventually(async () => {
  const found = samples(await snapshot());
  assert.ok(found.length > 1, 'Project health names the sample content');
  return found;
});
await win.evaluate(({ keys, key }) => window.builder.project.saveLocalState({ keptSampleContent: keys }, key), {
  keys: reviewed,
  key: sent.workspaceKey
});
await eventually(async () => assert.deepEqual(samples(await snapshot()), [unreviewed], 'what was kept is no longer named'));
await answerChoosers(app, [{ dialog: 'save', path: zip }]);
const exported = await withTimeout(
  win.evaluate(() => window.builder.project.exportSource('zip')),
  120000,
  'Source ZIP export'
);
assert.equal(exported.ok, true, `source ZIP export succeeds: ${exported.message}`);
const zipHash = sha(zip);
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');

step('the recipient opens the ZIP file from Welcome, chooses where it goes, and trusts it');
await answerPickers([zip, recipient]);
await win
  .getByRole('button', { name: /Open project/ })
  .first()
  .click();
const trust = win.getByRole('dialog', { name: 'Trust this project?' });
await trust.waitFor({ timeout: 30000 });
assert.match(await trust.innerText(), new RegExp(name), 'the trust prompt names the project');
const first = join(realpathSync(recipient), 'harbour-lane-studio');
assert.ok(existsSync(join(first, 'siteorigin.project.json')), 'the working copy is a project folder of its own, not nested');
await trust.getByRole('button', { name: 'Trust and open' }).click();
await win.waitForSelector('.editor', { timeout: 90000 });
await eventually(async () => assert.equal((await snapshot())?.dir, first, 'the working copy is the project open now'), 30000);
const opened = await snapshot();
assert.deepEqual(
  opened.state.site.pageOrder.map((id) => opened.state.pages[id].route),
  sentPages,
  'every page arrived'
);
assert.deepEqual(library(first, opened), sentLibrary, 'every image arrived, byte for byte');
await eventually(async () => assert.deepEqual(samples(await snapshot()), [unreviewed], 'only the sample content not reviewed is named'));
assert.equal(sha(zip), zipHash, 'the ZIP file is not changed');
// The working copy's own website tools run: its preview shows the home page.
await win.frameLocator('.frame-box iframe').locator('h1').first().waitFor({ timeout: 120000 });

step('the working copy can be edited');
const homeId = opened.state.site.homePageId;
const renamed = await win.evaluate(
  ({ pageId, rev }) =>
    window.builder.project.apply(
      { operations: [{ type: 'page.update', pageId, description: 'Edited by the recipient' }], expectedRevision: rev },
      { label: 'Describe home' }
    ),
  { pageId: homeId, rev: opened.revision }
);
assert.equal(renamed.ok, true, `the edit applies: ${JSON.stringify(renamed)}`);
const homeFile = join(first, 'siteorigin', 'pages', `${homeId}.json`);
await eventually(() => assert.match(readFileSync(homeFile, 'utf8'), /Edited by the recipient/, 'the edit is saved in the working copy'));
const firstHome = readFileSync(homeFile, 'utf8');

step('opening the same ZIP file again makes a second copy and leaves the first as it is');
await answerPickers([zip, recipient]);
await openProjectCommand();
await trust.waitFor({ timeout: 30000 });
const second = join(realpathSync(recipient), 'harbour-lane-studio-2');
assert.ok(existsSync(join(second, 'siteorigin.project.json')), 'the second copy is beside the first');
await trust.getByRole('button', { name: 'Cancel' }).click();
await trust.waitFor({ state: 'detached' });
assert.equal((await snapshot()).dir, first, 'the first copy is still the project open');
assert.equal(readFileSync(homeFile, 'utf8'), firstHome, 'the first copy keeps its edit');
assert.doesNotMatch(
  readFileSync(join(second, 'siteorigin', 'pages', `${homeId}.json`), 'utf8'),
  /Edited by the recipient/,
  'the second copy is the project as sent'
);
assert.deepEqual(
  Object.fromEntries(Object.keys(sentLibrary).map((f) => [f, sha(join(second, f))])),
  sentLibrary,
  'the second copy has every image too'
);
assert.deepEqual(library(first, opened), sentLibrary, 'the first copy keeps its images');

step('cancelling while it unpacks leaves nothing behind');
// Unpacking waits at its first folder until Cancel has been pressed, so the dialog is there to press.
await app.evaluate(() => {
  const fsp = process.getBuiltinModule('node:fs').promises;
  const mkdir = fsp.mkdir;
  let release;
  const gate = new Promise((r) => (release = r));
  globalThis.__unpackGate = { release, restore: () => (fsp.mkdir = mkdir) };
  fsp.mkdir = async function (p, o) {
    if (/\.siteorigin-open-[^/\\]+[/\\]/.test(String(p))) await gate;
    return mkdir.call(this, p, o);
  };
});
await answerPickers([zip, recipient]);
await openProjectCommand();
const unpacking = win.getByRole('dialog', { name: `Unpacking ${name}` });
await unpacking.waitFor({ timeout: 30000 });
await unpacking.getByRole('button', { name: 'Cancel' }).click();
// Calls from the window reach the main process in order: once this one is answered, Cancel has arrived too.
await win.evaluate(() => window.builder.projects.recents());
await app.evaluate(() => globalThis.__unpackGate.release());
await unpacking.waitFor({ state: 'detached', timeout: 30000 });
await app.evaluate(() => globalThis.__unpackGate.restore());
await eventually(() =>
  assert.deepEqual(readdirSync(recipient).sort(), ['harbour-lane-studio', 'harbour-lane-studio-2'], 'no third copy and no partial files')
);
assert.equal(await win.locator('.toast.error').count(), 0, 'a cancelled unpacking is no error');
assert.equal(await trust.count(), 0, 'nothing is offered to trust');
assert.equal((await snapshot()).dir, first, 'the first copy is still the project open');

step('a website ZIP is explained, with how to ask for the editable version');
const site = join(WORK, 'site');
mkdirSync(join(site, '_app'), { recursive: true });
writeFileSync(join(site, 'index.html'), '<h1>Harbour Lane Studio</h1>');
writeFileSync(join(site, '_app', 'start.js'), '');
const siteZip = join(exportsDir, 'harbour-lane-studio-site.zip');
if (zipFixture(site, siteZip)) {
  await answerPickers([siteZip]);
  await openProjectCommand();
  // It says to ask for the editable version, the way the sender's Export dialog names it.
  const explanation = win.locator('.toast.error', { hasText: 'holds the finished website for visitors' });
  await explanation.waitFor({ timeout: 30000 });
  assert.match(
    await explanation.innerText(),
    /open the Publish dialog, choose Export files, set Save as to ZIP file and choose Editable project/
  );
  assert.deepEqual(readdirSync(recipient).sort(), ['harbour-lane-studio', 'harbour-lane-studio-2'], 'nothing is unpacked');
} else console.log('(no zip command here: skipping the website ZIP)');

step('a cancel once the finished copy is moving into its folder says it is kept, and it is (#6450)');
// The move of the finished copy into its folder waits until Cancel has been answered: a slow disk.
await app.evaluate(() => {
  const fsp = process.getBuiltinModule('node:fs').promises;
  const rename = fsp.rename;
  let release;
  const gate = new Promise((r) => (release = r));
  globalThis.__moveGate = { reached: false, release, restore: () => (fsp.rename = rename) };
  fsp.rename = async function (from, to) {
    // The private folder itself, not a file saved inside it.
    if (/\.siteorigin-open-[^/\\]+$/.test(String(from))) {
      globalThis.__moveGate.reached = true;
      await gate;
    }
    return rename.call(this, from, to);
  };
});
await answerPickers([zip, recipient]);
await openProjectCommand();
const moving = win.getByRole('dialog', { name: `Unpacking ${name}` });
await moving.waitFor({ timeout: 30000 });
await eventually(async () => assert.equal(await app.evaluate(() => globalThis.__moveGate.reached), true, 'the move has begun'), 60000);
await moving.getByRole('button', { name: 'Cancel' }).click();
await moving.getByText('It’s too late to cancel').waitFor({ timeout: 30000 });
assert.equal(await moving.getByText(/is being removed|Removing/).count(), 0, 'nothing is promised that will not happen');
await app.evaluate(() => globalThis.__moveGate.release());
await moving.waitFor({ state: 'detached', timeout: 30000 });
await app.evaluate(() => globalThis.__moveGate.restore());
// The copy is where Trust this project says, and stays there when it is not opened.
const third = join(realpathSync(recipient), 'harbour-lane-studio-3');
await trust.waitFor({ timeout: 30000 });
assert.equal(await trust.locator('.trust-path').textContent(), third, 'the trust prompt names the folder the copy is kept in');
await trust.getByRole('button', { name: 'Cancel' }).click();
await trust.waitFor({ state: 'detached', timeout: 30000 });
assert.ok(existsSync(join(third, 'siteorigin.project.json')), 'the copy is kept');
assert.deepEqual(
  readdirSync(recipient).sort(),
  ['harbour-lane-studio', 'harbour-lane-studio-2', 'harbour-lane-studio-3'],
  'no partial files beside it'
);
assert.equal(sha(zip), zipHash, 'the ZIP file is unchanged');
assert.equal((await snapshot()).dir, first, 'the first copy is still the project open');

assert.deepEqual(
  (await choosersShown(app)).filter((c) => c.outcome !== 'chosen').map((c) => `${c.title}: ${c.outcome}`),
  [],
  'every picker shown was one the script answered'
);
assert.deepEqual(errors, [], 'no page errors');

step('an app stopped before the copy is in place says what it left when it next starts, and clears it (#6451)');
const late = join(WORK, 'late');
mkdirSync(late);
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
// Stop with both folders still present. Windows has to remove the empty one before it can rename the other.
const at = realpathSync(late);
await app.evaluate(
  (_, dest) => {
    const fsp = process.getBuiltinModule('node:fs').promises;
    const operation = process.platform === 'win32' ? 'rmdir' : 'rename';
    const move = fsp[operation];
    fsp[operation] = function (...args) {
      if (args[operation === 'rmdir' ? 0 : 1] !== dest) return move.apply(this, args);
      globalThis.__moving = true;
      return new Promise(() => {});
    };
  },
  join(at, 'harbour-lane-studio')
);
await answerPickers([zip, late]);
await openProjectCommand();
await eventually(
  async () => assert.equal(await app.evaluate(() => globalThis.__moving === true), true, 'the copy is about to move'),
  60000
);
const gone = new Promise((r) => app.process().once('exit', r));
// End the test app's children too. Windows can still have the old profile open when the next launch asks for it.
const stopped = await killTree(app.process().pid);
await withTimeout(gone, 30000, 'The stopped app’s exit');
assert.deepEqual(stopped.survivors, [], 'the interrupted app has released its profile');
const hidden = readdirSync(late).find((n) => n.startsWith('.siteorigin-open-'));
assert.deepEqual(readdirSync(late).sort(), [hidden, 'harbour-lane-studio'], 'the stop left the hidden folder and the empty one');
const next = await launch(WORK);
await next.win.waitForSelector('.welcome');
const notice = next.win.getByRole('button', { name: `Unpacking ${name} was interrupted.` });
await notice.click();
const said = next.win.getByRole('dialog', { name: 'Interrupted unpacking' });
const paths = said.locator('.path-text');
/** The window once the dialog has finished coming in. */
const shot = async (file) => {
  await said.evaluate((el) => Promise.all(el.parentElement.getAnimations({ subtree: true }).map((a) => a.finished)));
  await next.win.screenshot({ path: join(SHOTS, `${file}.png`) });
};
assert.deepEqual(await paths.allTextContents(), [join(at, hidden), join(at, 'harbour-lane-studio')], 'both folders are named');
const trash = process.platform === 'win32' ? 'Recycle Bin' : 'Trash';
await said.getByText('Clear moves the unfinished files to the ' + trash + ' and removes the empty folder.', { exact: true }).waitFor();
await shot('open-zip-interrupted');
await said.getByRole('button', { name: 'Close' }).last().click();
// Opened again, the copy takes the name the stopped one had, and the dialog says which folder is the one to use.
await answerPickers([zip, late], next.app);
await next.win
  .getByRole('button', { name: /Open project/ })
  .first()
  .click();
const again = next.win.getByRole('dialog', { name: 'Trust this project?' });
await again.waitFor({ timeout: 30000 });
await again.getByRole('button', { name: 'Cancel' }).click();
await notice.click();
assert.deepEqual(await paths.allTextContents(), [join(at, 'harbour-lane-studio'), join(at, hidden)], 'the working copy, and what is left');
assert.ok(existsSync(join(late, 'harbour-lane-studio', 'siteorigin.project.json')), 'the copy is a project');
await shot('open-zip-retried');
// Nothing is moved to this computer's own Trash by a test: the folder it is asked to take is recorded and removed.
await next.app.evaluate(({ shell }) => {
  shell.trashItem = async (path) => {
    globalThis.__trashed = path;
    await process.getBuiltinModule('node:fs').promises.rm(path, { recursive: true });
  };
});
await said.getByRole('button', { name: `Clear what unpacking ${name} left` }).click();
await said.waitFor({ state: 'detached', timeout: 30000 });
assert.equal(await notice.count(), 0, 'nothing more is said of it');
assert.equal(await next.app.evaluate(() => globalThis.__trashed), join(at, hidden), 'only the hidden folder goes to the Trash');
assert.deepEqual(readdirSync(late), ['harbour-lane-studio'], 'the working copy is left, and nothing else');
assert.equal(sha(zip), zipHash, 'the ZIP file is unchanged');
assert.deepEqual(next.errors, [], 'no page errors after the restart');
await next.app.close();
cleanup();
console.log('\nopen-zip: all checks passed');
