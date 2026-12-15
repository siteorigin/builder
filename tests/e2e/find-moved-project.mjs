// A moved project found from its missing Recent projects card (#217). Moved while Welcome shows, its first click says
// the folder was not found, and its card follows the folder each time the window comes back (#809). Mill Road is then
// closed, its folder moved to delivered work, and the app started again: its card says the folder is not found, shows the old path, and offers
// Find folder… beside its own Remove. Cancelling the picker, choosing another project called Mill Road in a folder of
// the same name, or cancelling the trust prompt keeps the card. That other Mill Road is said to be a different project
// before it opens (#6371), from Welcome and over an open project alike: look again, open it separately, or cancel. Opened through Open project, the moved folder is
// listed beside the missing card (the report); Find folder… on that card, choosing it, leaves Mill Road listed once.
// Moved again, it is found through the trust prompt. Each time the list is the same after a restart, and Remove still
// takes a missing card off on its own. The app's chooser fixtures answer the pickers, so nothing appears on screen.
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { answerChoosers, choosersShown, createProject, desktopCursor, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('find-moved-project');
const clients = join(WORK, 'clients');
const another = join(WORK, 'another-client');
const delivered = join(WORK, 'delivered');

let { app, win, errors } = await launch(WORK);
const allErrors = [];
const recents = () => win.evaluate(() => window.builder.projects.recents());
const openDir = () => win.evaluate(() => window.builder.project.snapshot().then((s) => s?.dir ?? null));
/** Recent projects under this run's folder, as [folder, missing], newest first. */
const listed = async () => (await recents()).filter((r) => r.dir.startsWith(realpathSync(WORK))).map((r) => [r.dir, !!r.missing]);
const missingCard = () => win.locator('.recent-item.missing');
const trustPrompt = () => win.getByRole('dialog', { name: 'Trust this project?' });

async function closeProject() {
  const closed = await win.evaluate(() => window.builder.projects.close());
  assert.equal(closed.ok, true, 'the project closes');
  await win.waitForSelector('.welcome');
  await win.locator('.recent-card').first().waitFor();
}

async function restart() {
  allErrors.push(...errors);
  await app.close();
  ({ app, win, errors } = await launch(WORK));
  await win.waitForSelector('.welcome');
  await win.locator('.recent-card').first().waitFor();
}

/** Open project…, the picker choosing the project in `dir` (macOS's picker takes the folder, the others its manifest). */
async function openProjectButton(dir) {
  await answerChoosers(app, [{ dialog: 'open', paths: [process.platform === 'darwin' ? dir : join(dir, 'siteorigin.project.json')] }]);
  await win.locator('.welcome-action', { hasText: 'Open project…' }).click();
}

/**
 * Find folder… on the missing card, the picker answering with `answer` ({ paths } or { cancel: true }). The answer is
 * only taken by a folder picker that names the project, so a picker of any other kind is refused and fails the step.
 */
async function findFolder(answer) {
  const since = await desktopCursor(app);
  const [id] = await answerChoosers(app, [{ dialog: 'open', title: 'Find Mill Road', selection: 'folder', ...answer }]);
  await missingCard().locator('.recent-card').click();
  await eventually(async () => {
    const shown = await choosersShown(app, since);
    assert.equal(shown.length, 1, 'one picker is shown');
    assert.equal(shown[0].answer, id, 'it took the answer meant for it');
    assert.equal(shown[0].outcome, answer.cancel ? 'cancelled' : 'chosen');
  });
}

step('Harbour Lane, an unrelated project, opened once and taken off the list');
await createProject(win, { name: 'Harbour Lane', parentDir: clients, starter: 'blank', sampleImages: false });
await closeProject();
const unrelated = realpathSync(join(clients, 'harbour-lane'));
await win.evaluate((dir) => window.builder.projects.removeRecent(dir), unrelated);

step('Mill Road, and another site called Mill Road for another client, which is then taken off the list');
await createProject(win, { name: 'Mill Road', parentDir: clients, starter: 'blank', sampleImages: false });
await closeProject();
await createProject(win, { name: 'Mill Road', parentDir: another, starter: 'blank', sampleImages: false });
await closeProject();
/** What the app tooltip says over a control: the pointer rests on it, the bubble is read, and Escape puts it away. */
const tipOver = async (target) => {
  // A press on the control keeps its tooltip away until the pointer has left it.
  await win.mouse.move(2, 2);
  await target.hover();
  const tip = win.locator('.tip');
  await tip.waitFor();
  const text = await tip.innerText();
  await win.keyboard.press('Escape');
  await tip.waitFor({ state: 'detached' });
  return text;
};
const old = realpathSync(join(clients, 'mill-road'));
const other = realpathSync(join(another, 'mill-road'));
await win.locator('.recent-card').first().waitFor();
assert.equal(await tipOver(win.locator('.recent-card').first()), `Mill Road\n${other}`);
await win.locator('.recent-item').first().locator('.icon-btn.remove').click();
await eventually(async () => assert.deepEqual(await listed(), [[old, false]]));

// #809: moved while Welcome is showing, its card looks as it did until it is clicked or the window comes back.
const away = join(WORK, 'away');
const normalCard = () => win.locator('.recent-item:not(.missing) .recent-card');
const focusWindow = () => win.evaluate(() => window.dispatchEvent(new Event('focus')));

step('moved while Welcome shows, the first click says its folder was not found and the card offers Find folder…');
// The other Mill Road's card has gone from the screen, so the one left is clicked.
await eventually(async () => assert.equal(await win.locator('.recent-card').count(), 1));
assert.equal(await missingCard().count(), 0);
renameSync(old, away);
await normalCard().first().click();
await eventually(async () => {
  const said = (await win.locator('.toast').allInnerTexts()).join('\n');
  assert.ok(said.includes(`The project folder ${old} was not found. It may have been moved, renamed or deleted.`), said);
  assert.doesNotMatch(said, /not a SiteOrigin Studio project|Choose a folder/, 'the author chose no folder');
});
await eventually(async () => assert.match(await missingCard().innerText(), /Find folder…/));
assert.equal(await win.locator('.welcome').count(), 1, 'Welcome is still shown');

step('put back, and moved again, the card follows the folder each time the window comes back, with no click');
renameSync(away, old);
await focusWindow();
await eventually(async () => assert.deepEqual(await listed(), [[old, false]]));
await eventually(async () => assert.equal(await missingCard().count(), 0, 'the card is back to normal'));
assert.equal(await normalCard().count(), 1, 'its card is shown, ready to open');
assert.equal(await normalCard().first().isEnabled(), true);
renameSync(old, away);
await focusWindow();
await eventually(async () => assert.match(await missingCard().innerText(), /Folder not found/));
renameSync(away, old);
await focusWindow();
await eventually(async () => assert.equal(await missingCard().count(), 0));
assert.equal(await tipOver(normalCard().first()), `Mill Road\n${old}`, 'the same card, at its own folder');

step('Mill Road is moved to delivered work while the app is closed');
allErrors.push(...errors);
await app.close();
mkdirSync(delivered);
const moved = join(realpathSync(delivered), 'mill-road');
renameSync(old, moved);
({ app, win, errors } = await launch(WORK));
await win.waitForSelector('.welcome');
await missingCard().waitFor();
assert.deepEqual(await listed(), [[old, true]]);
const card = missingCard();
assert.match(await card.innerText(), /Folder not found/);
assert.match(await card.innerText(), /Find folder…/);
assert.equal(await tipOver(card.locator('.recent-card')), `Mill Road\n${old}`, 'the card names its old folder');
assert.match(await card.locator('.where .sr-only').innerText(), /clients/, 'the old place is said, so two Mill Roads can be told apart');
const remove = card.getByRole('button', { name: /^Remove Mill Road.* from recent projects$/ });
assert.equal(await remove.isEnabled(), true, 'Remove stays available beside Find folder…');

step('cancelling the picker keeps the card');
await findFolder({ cancel: true });
await eventually(async () => assert.equal(await card.locator('.recent-card').isEnabled(), true));
assert.deepEqual(await listed(), [[old, true]]);

step('the other Mill Road, in a folder of the same name, is said to be a different project, and is not opened');
const different = () => win.getByRole('dialog', { name: 'This is a different project' });
await findFolder({ paths: [other] });
await different().waitFor();
const said = (await different().innerText()).replace(/\s+/g, '');
for (const dir of [old, other]) assert.ok(said.includes(dir.replace(/\s+/g, '')), `${dir} is named`);
assert.equal(await win.locator('.welcome').count(), 1, 'Welcome is still shown');
assert.equal(await openDir(), null);
await win.keyboard.press('Escape');
await different().waitFor({ state: 'detached' });
await eventually(async () =>
  assert.ok(await card.locator('.recent-card').evaluate((el) => el === document.activeElement), 'focus is back on the missing card')
);
assert.deepEqual(await listed(), [[old, true]]);

step('Keep looking asks for the folder again, and cancelling that leaves the card as it was');
await findFolder({ paths: [other] });
await different().waitFor();
const asked = await desktopCursor(app);
await answerChoosers(app, [{ dialog: 'open', title: 'Find Mill Road', selection: 'folder', cancel: true }]);
await different().getByRole('button', { name: 'Keep looking…' }).click();
await eventually(async () =>
  assert.deepEqual(
    (await choosersShown(app, asked)).map((s) => s.outcome),
    ['cancelled']
  )
);
await different().waitFor({ state: 'detached' });
await eventually(async () =>
  assert.ok(await card.locator('.recent-card').evaluate((el) => el === document.activeElement), 'focus is back on the missing card')
);
assert.equal(await openDir(), null);

step('opened separately, the other Mill Road does not replace the card');
await findFolder({ paths: [other] });
await different().getByRole('button', { name: 'Open this project' }).click();
await win.waitForSelector('.editor');
assert.equal(await openDir(), other);

step('over an open project, Open Recent on the missing one says the same, and Cancel leaves the open project as it is');
await answerChoosers(app, [{ dialog: 'open', title: 'Find Mill Road', selection: 'folder', paths: [other] }]);
// As the menu sends it: a project moved since the menu was built can still be chosen there.
await win.evaluate((dir) => window.dispatchEvent(new CustomEvent('builder-command', { detail: { cmd: 'open-recent', dir } })), old);
await different().waitFor();
await different().getByRole('button', { name: 'Cancel' }).click();
await different().waitFor({ state: 'detached' });
assert.equal(await openDir(), other);

step('opened separately from there, a project with another name takes the open one’s place, and the missing card stays');
await answerChoosers(app, [{ dialog: 'open', title: 'Find Mill Road', selection: 'folder', paths: [unrelated] }]);
// As the menu sends it: a project moved since the menu was built can still be chosen there.
await win.evaluate((dir) => window.dispatchEvent(new CustomEvent('builder-command', { detail: { cmd: 'open-recent', dir } })), old);
await different().getByText('holds Harbour Lane, not Mill Road').waitFor();
await different().getByRole('button', { name: 'Open this project' }).click();
await eventually(async () => assert.equal(await openDir(), unrelated));
await closeProject();
assert.deepEqual(await listed(), [
  [unrelated, false],
  [other, false],
  [old, true]
]);
await win.evaluate((dir) => window.builder.projects.removeRecent(dir), unrelated);
assert.deepEqual(await listed(), [
  [other, false],
  [old, true]
]);

step('the moved folder asks for trust; Cancel keeps the card');
await findFolder({ paths: [moved] });
await trustPrompt().waitFor();
assert.match(await trustPrompt().innerText(), /Mill Road/);
// Made on this computer and only moved: the reason covers a new folder, not only another computer (#809).
assert.match(
  await trustPrompt().innerText(),
  /hasn’t opened this project from this folder before\. It may have come from another computer, or been moved or copied here\./
);
await trustPrompt().getByRole('button', { name: 'Cancel' }).click();
await trustPrompt().waitFor({ state: 'detached' });
assert.equal(await win.locator('.welcome').count(), 1, 'Welcome is still shown');
assert.deepEqual(await listed(), [
  [other, false],
  [old, true]
]);

step('the report: Open project on the moved folder lists it beside the missing card');
await openProjectButton(moved);
await trustPrompt().getByRole('button', { name: 'Trust and open' }).click();
await win.waitForSelector('.editor');
assert.equal(await openDir(), moved);
await closeProject();
assert.deepEqual(await listed(), [
  [moved, false],
  [other, false],
  [old, true]
]);

step('Find folder… on the missing card, choosing the moved folder, leaves Mill Road listed once');
await findFolder({ paths: [moved] });
await win.waitForSelector('.editor');
assert.equal(await openDir(), moved);
await closeProject();
await eventually(async () =>
  assert.deepEqual(await listed(), [
    [moved, false],
    [other, false]
  ])
);
assert.equal(await missingCard().count(), 0, 'no card says its folder is not found');
await restart();
assert.deepEqual(await listed(), [
  [moved, false],
  [other, false]
]);

step('moved again, Mill Road is found through the trust prompt');
allErrors.push(...errors);
await app.close();
const archive = join(WORK, 'archive');
mkdirSync(archive);
// Under another folder name this time: the project is known by its own ID, not its folder's name.
const archived = join(realpathSync(archive), 'mill-road-final');
renameSync(moved, archived);
({ app, win, errors } = await launch(WORK));
await win.waitForSelector('.welcome');
await missingCard().waitFor();
assert.deepEqual(await listed(), [
  [moved, true],
  [other, false]
]);
await findFolder({ paths: [archived] });
await trustPrompt().getByRole('button', { name: 'Trust and open' }).click();
await win.waitForSelector('.editor');
assert.equal(await openDir(), archived);
await closeProject();
await eventually(async () =>
  assert.deepEqual(await listed(), [
    [archived, false],
    [other, false]
  ])
);

step('after a restart the list is the same; the other Mill Road, gone meanwhile, is taken off it with Remove');
rmSync(other, { recursive: true });
await restart();
assert.deepEqual(await listed(), [
  [archived, false],
  [other, true]
]);
assert.equal(await tipOver(win.locator('.recent-card').first()), `Mill Road\n${archived}`);
assert.equal(await tipOver(missingCard().locator('.recent-card')), `Mill Road\n${other}`);
await missingCard()
  .getByRole('button', { name: /^Remove Mill Road.* from recent projects$/ })
  .click();
await eventually(async () => assert.deepEqual(await listed(), [[archived, false]]));
await eventually(async () => assert.equal(await missingCard().count(), 0, 'the missing card is gone'));
assert.equal(await win.locator('.recent-card').count(), 1);

allErrors.push(...errors);
await app.close();
assert.deepEqual(allErrors, [], 'no page errors');
cleanup();
console.log('\nfind-moved-project: OK');
