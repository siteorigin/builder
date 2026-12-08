// Settings › General › Language (#4565): the editor, its application menu and its native dialogs switch together at
// once, without a restart, and the choice is kept for the next launch and a reloaded page.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step, openAppSettings } from './harness.mjs';

const { WORK, cleanup } = scratch('editor-language');
let { app, win, errors } = await launch(WORK);
await createProject(win, { name: 'Harbour Lights', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });

const root = () => win.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir }));
const menuBar = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map((i) => i.label) ?? []);
const saved = () => win.evaluate(() => window.builder.app.getSettings().then((s) => s.language));
const inArabic = async (what) => {
  await eventually(async () =>
    assert.deepEqual(await root(), { lang: 'ar', dir: 'rtl' }, `${what}: the editor reads in Arabic, right to left`)
  );
  await eventually(async () => assert.ok((await menuBar()).includes('ملف'), `${what}: the menu says File in Arabic`));
  assert.equal(await win.evaluate(() => window.builder.app.editorLocale()), 'ar', `${what}: main reads in Arabic`);
};

step('the editor starts in the language this computer resolves to, on System default');
assert.equal(await saved(), 'system');
const first = await root();
assert.equal(first.lang, await win.evaluate(() => window.builder.app.editorLocale()), 'the window reads in the locale main resolved');

step('choosing Arabic in Settings switches the screens, the direction and the menu at once');
await openAppSettings(win);
const dialog = win.getByRole('dialog');
const select = dialog.locator('#settings-language-select');
const offered = await select.locator('option').evaluateAll((options) => options.map((o) => [o.value, o.textContent]));
assert.deepEqual(
  offered.map(([value]) => value),
  ['system', 'en', 'ar', 'zh-CN', 'zh-TW'],
  'System default and each shipped locale are offered'
);
assert.deepEqual(
  offered.slice(1).map(([, name]) => name),
  ['English', 'العربية', '简体中文', '繁體中文'],
  'each locale is named in itself'
);
await select.selectOption('ar');
await inArabic('after choosing it');
await eventually(async () => assert.equal(await win.getByRole('dialog', { name: 'إعدادات التطبيق' }).count(), 1, 'Settings is in Arabic'));
assert.equal(await select.inputValue(), 'ar');
assert.equal(await saved(), 'ar', 'the choice is saved');

step('a reloaded page is in the saved language');
await win.reload();
await win.waitForLoadState('domcontentloaded');
await inArabic('reloaded');

step('the language is kept for the next launch');
assert.deepEqual(errors, [], 'no page errors');
await app.close();
({ app, win, errors } = await launch(WORK));
await inArabic('relaunched');

step('choosing English switches back at once');
await win.evaluate(() => window.builder.app.setSettings({ language: 'en' }));
await eventually(async () => assert.deepEqual(await root(), { lang: 'en', dir: 'ltr' }, 'the editor reads in English again'));
await eventually(async () => assert.ok((await menuBar()).includes('File'), 'the menu says File'));

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('editor-language: ok');
