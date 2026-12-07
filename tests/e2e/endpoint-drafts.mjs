// Unsaved API endpoint source is protected when the author closes the project (#1770).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chooseMenu, createProject, eventually, launch, MOD, scratch, openAppSettings } from './harness.mjs';

const { WORK, cleanup } = scratch('endpoint-drafts');
const { app, win, errors } = await launch(WORK);
win.setDefaultTimeout(15000);
const panel = win.locator('.ep-panel');
const source = panel.locator('.ep-editor .cm-content');
const leave = win.getByRole('dialog', { name: 'Leave without your last change?' });
const close = () => chooseMenu(app, ['File', 'Close Project']);
const developerMode = win.getByRole('switch', { name: 'Developer mode' });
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

async function openGeneralSettings() {
  await openAppSettings(win);
  await win.getByRole('tab', { name: 'General', exact: true }).click();
}

async function closeSettings() {
  await win.keyboard.press('Escape');
  await win.locator('.modal').waitFor({ state: 'hidden' });
}

try {
  await createProject(win, { name: title, parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
  await openGeneralSettings();
  await developerMode.click();
  await closeSettings();
  // API endpoints are in Site settings (#2896), with Deployment.
  await win.locator('.rail [data-rail="site"]').click();
  await win.getByRole('button', { name: /^Deployment and API endpoints/ }).click();
  const endpoints = win.locator('.site-settings-view [data-section="site-endpoints"] .section-head');
  if ((await endpoints.getAttribute('aria-expanded')) === 'false') await endpoints.click();
  // New endpoint's form is open by itself while there are none; otherwise it opens from the list's head.
  const newEndpoint = panel.getByRole('button', { name: 'New endpoint' });
  if (await newEndpoint.count()) await newEndpoint.click();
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

  await openGeneralSettings();
  await developerMode.click();
  const turnOff = win.getByRole('dialog', { name: 'Turn off Developer mode?' });
  await turnOff.getByRole('button', { name: 'Keep editing' }).click();
  await turnOff.waitFor({ state: 'hidden' });
  assert.equal(await developerMode.getAttribute('aria-checked'), 'true');
  await closeSettings();
  assert.equal((await source.innerText()).trim(), draft);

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
