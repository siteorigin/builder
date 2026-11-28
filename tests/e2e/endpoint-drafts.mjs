// Unsaved API endpoint source is protected when the author closes the project (#1770).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chooseMenu, createProject, eventually, launch, MOD, scratch } from './harness.mjs';

const { WORK, cleanup } = scratch('endpoint-drafts');
const { app, win, errors } = await launch(WORK);
win.setDefaultTimeout(15000);
const panel = win.locator('.ep-panel');
const source = panel.locator('.ep-editor .cm-content');
const leave = win.getByRole('dialog', { name: 'Leave without your last change?' });
const close = () => chooseMenu(app, ['File', 'Close Project']);
const title = 'Workshop';
const saved = 'export const GET = () => Response.json({ spots: 4 });';
const draft = 'export const GET = () => Response.json({ spots: 7 });';
const file = join(WORK, 'sites', 'workshop', 'src/routes/api/availability/+server.js');

async function edit(value) {
  await source.click();
  await win.keyboard.press(`${MOD}+a`);
  await win.keyboard.insertText(value);
  await panel.getByRole('button', { name: 'Save', exact: true }).waitFor();
}

async function save() {
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await panel.getByRole('button', { name: 'Saved', exact: true }).waitFor();
}

try {
  await createProject(win, { name: title, parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
  await win.getByRole('button', { name: 'Settings', exact: true }).click();
  await win.getByRole('tab', { name: 'General', exact: true }).click();
  await win.getByRole('switch', { name: 'Developer mode' }).click();
  await win.keyboard.press('Escape');
  await win.locator('.modal').waitFor({ state: 'hidden' });
  await win.getByRole('tab', { name: 'Site styles', exact: true }).click();
  await win.locator('#dock-panel-styles').getByRole('button', { name: 'API endpoints', exact: true }).click();
  await panel.getByRole('textbox', { name: 'New endpoint' }).fill('availability');
  await panel.getByRole('combobox', { name: 'Language' }).selectOption('js');
  await panel.getByRole('button', { name: 'Add endpoint' }).click();
  await edit(saved);
  await save();

  await edit(draft);
  await close();
  await leave.waitFor();
  assert.match(await leave.innerText(), /Your API endpoint changes have not been saved/);
  await leave.getByRole('button', { name: 'Keep editing' }).click();
  await leave.waitFor({ state: 'hidden' });
  assert.equal((await source.innerText()).trim(), draft);
  assert.equal(readFileSync(file, 'utf8').trim(), saved);

  await save();
  await close();
  await eventually(async () => assert.equal(await win.locator('.welcome').isVisible(), true));
  assert.equal(await leave.count(), 0);
  assert.equal(readFileSync(file, 'utf8').trim(), draft);
  assert.deepEqual(errors, []);
} finally {
  await app.close();
}

cleanup();
console.log('endpoint-drafts: all checks passed');
