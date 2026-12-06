// Visual tour: screenshots of key surfaces, mostly in dark mode. Each surface must appear before its shot.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, createProject, launch, openInspector, scratch, step, openAppSettings, clickPreview } from './harness.mjs';

const { WORK, SHOTS: OUT, cleanup } = scratch('tour');
const { app, win, errors } = await launch(WORK);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'dark', developerMode: true }));
await win.emulateMedia({ colorScheme: 'dark' });
const frame = await createProject(win, {
  name: 'Harbour Lane Studio',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: true
});
await win.waitForTimeout(1200);
const shot = (n) => win.screenshot({ path: join(OUT, n) });
await shot('30-dark-editor.png');

step('a part in a repeated item');
await win.locator('.rail [aria-label="Layers"]').click();
const gridRow = win.locator('.list-item', { hasText: 'Services grid' });
await gridRow.locator('.tree-toggle').click();
await win.locator('.list-item', { hasText: 'Card title' }).first().click();
await win.locator('[role="tree"][aria-label="Layers"] .list-item.selected', { hasText: 'Card title' }).waitFor();
await openInspector(win);
await shot('31-dark-part.png');

step('view the packed component and make a project copy');
await gridRow.click();
await openInspector(win);
await openAppSettings(win);
if ((await win.getByRole('switch', { name: 'Developer mode' }).getAttribute('aria-checked')) !== 'true')
  await win.getByRole('switch', { name: 'Developer mode' }).click();
await win.keyboard.press('Escape');
await win.locator('.modal').waitFor({ state: 'detached' });
const compSection = win.locator('.section-head', { hasText: 'Component' });
if ((await compSection.getAttribute('aria-expanded')) === 'false') await compSection.click();
await win.getByRole('button', { name: 'View source' }).click();
await win.locator('.modal .cm-content').waitFor();
await shot('32-edit-definition.png');
await win.keyboard.press('Escape');
await win.locator('.modal').waitFor({ state: 'detached' });
await win.getByRole('button', { name: 'Make unique…' }).click();
await win.getByRole('dialog', { name: 'Make unique' }).getByRole('button', { name: 'Make unique', exact: true }).click();
// A code copy opens its own source as Make unique closes (#3463).
await win.getByRole('dialog', { name: 'Make unique' }).waitFor({ state: 'detached' });
await win.locator('.modal .cm-content').waitFor();
await shot('33-definition-mode.png');
await win.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
await win.locator('.modal').waitFor({ state: 'detached' });
// The placement now shows the project's own copy, whose code the Inspector offers to edit.
await win.getByRole('button', { name: 'Edit code' }).click();
await win.locator('.modal .cm-content').waitFor();
await win.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
await win.locator('.modal').waitFor({ state: 'detached' });

step('settings, command menu and export');
await openAppSettings(win);
await win.getByRole('tab', { name: 'AI assistant' }).click();
await win.locator('.modal [role="tab"][aria-selected="true"]', { hasText: 'AI assistant' }).waitFor();
await shot('34-settings.png');
await win.keyboard.press('Escape');
await win.locator('.modal').waitFor({ state: 'detached' });
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor();
await win.keyboard.type('fa');
await win.waitForTimeout(300);
await shot('35-cmdk.png');
await win.keyboard.press('Escape');
await win.locator('.cmdk').waitFor({ state: 'detached' });
await win.locator('.toolbar').getByRole('button', { name: 'Publish', exact: true }).click();
await win.locator('.modal').waitFor();
await shot('36-export.png');
await win.keyboard.press('Escape');
await win.locator('.modal').waitFor({ state: 'detached' });

step('source view (Developer mode)');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'light' }));
await win.emulateMedia({ colorScheme: 'light' });
await openAppSettings(win);
if ((await win.getByRole('switch', { name: 'Developer mode' }).getAttribute('aria-checked')) !== 'true')
  await win.getByRole('switch', { name: 'Developer mode' }).click();
await win.keyboard.press('Escape');
await win.locator('.modal').waitFor({ state: 'detached' });
await clickPreview(win, frame.locator('h1').first());
await win.locator('.ov-chip').waitFor();
if ((await compSection.getAttribute('aria-expanded')) === 'false') await compSection.click();
await win.getByRole('button', { name: 'View source' }).click();
await win.locator('.modal .cm-content').waitFor();
await shot('37-source.png');

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\ntour: passed');
