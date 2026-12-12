// Settings › General › Language (#4565): on System default the editor reads in this computer's language, and a language
// chosen in Settings switches the editor, its application menu and its native dialogs together at once, without a
// restart, and is kept for a reloaded page and the next launch. This computer's languages are given to the app
// (SITEORIGIN_SYSTEM_LANGUAGES), so the script never depends on the language of the computer it runs on.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  answerChoosers,
  choosersShown,
  createProject,
  desktopCursor,
  eventually,
  launch,
  scratch,
  step,
  openAppSettings
} from './harness.mjs';

const { WORK, cleanup } = scratch('editor-language');
// French first, which the editor doesn't have, then Hong Kong Chinese, which it reads in Traditional Chinese.
const SYSTEM = { SITEORIGIN_SYSTEM_LANGUAGES: 'fr-FR,zh-HK' };
let { app, win, errors } = await launch(WORK, SYSTEM);

const root = () => win.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir }));
const menuBar = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map((i) => i.label) ?? []);
const saved = () => win.evaluate(() => window.builder.app.getSettings().then((s) => s.language));
const mainLocale = () => win.evaluate(() => window.builder.app.editorLocale());
const readsIn = async (what, { lang, dir, file }) => {
  await eventually(async () => assert.deepEqual(await root(), { lang, dir }, `${what}: the editor reads in ${lang}, ${dir}`));
  await eventually(async () => assert.ok((await menuBar()).includes(file), `${what}: the menu says File as ${file}`));
  assert.equal(await mainLocale(), lang, `${what}: main reads in ${lang}`);
};
const ARABIC = { lang: 'ar', dir: 'rtl', file: 'ملف' };
const ENGLISH = { lang: 'en', dir: 'ltr', file: 'File' };
const TRADITIONAL = { lang: 'zh-TW', dir: 'ltr', file: '檔案' };

step('on System default the editor is first drawn in the first of this computer’s languages it has');
assert.equal(await saved(), 'system');
await readsIn('at launch', TRADITIONAL);
await createProject(win, { name: 'Harbour Lights', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });

step('the Language picker offers System default and each locale in its own name');
await openAppSettings(win);
const picker = (label) => win.getByRole('dialog').getByLabel(label, { exact: true });
const offered = await picker('語言')
  .locator('option')
  .evaluateAll((options) => options.map((o) => [o.value, o.textContent]));
assert.deepEqual(
  offered.map(([value]) => value),
  ['system', 'en', 'ar', 'zh-CN', 'zh-TW'],
  'System default and each shipped locale are offered'
);
assert.deepEqual(
  offered.map(([, name]) => name),
  ['系統預設', 'English', 'العربية', '简体中文', '繁體中文'],
  'System default in the editor’s language, each locale named in itself'
);

step('choosing Arabic switches the screens, the direction, the menu and the native dialogs at once');
await picker('語言').selectOption('ar');
await readsIn('after choosing Arabic', ARABIC);
await eventually(async () => assert.equal(await win.getByRole('dialog', { name: 'إعدادات التطبيق' }).count(), 1, 'Settings is in Arabic'));
assert.equal(await picker('اللغة').inputValue(), 'ar');
assert.equal(await saved(), 'ar', 'the choice is saved');
const since = await desktopCursor(app);
await answerChoosers(app, [{ dialog: 'open', cancel: true }]);
await win.evaluate(() => window.builder.app.installTheme());
const [chooser] = await choosersShown(app, since);
assert.equal(chooser?.title, 'تثبيت قالب', 'Install a theme’s chooser is in Arabic');
assert.equal(chooser?.filters?.[0]?.name, 'قالب SiteOrigin', 'and so is its file type');

step('choosing English in the picker switches back at once');
await picker('اللغة').selectOption('en');
await readsIn('after choosing English', ENGLISH);
await picker('Language').selectOption('ar');
await readsIn('after choosing Arabic again', ARABIC);

step('a reloaded page is in the saved language');
await win.reload();
await win.waitForLoadState('domcontentloaded');
await readsIn('reloaded', ARABIC);

step('the language is kept for the next launch');
assert.deepEqual(errors, [], 'no page errors');
await app.close();
({ app, win, errors } = await launch(WORK, SYSTEM));
await readsIn('relaunched', ARABIC);

step('the Welcome rail mirrors while the keys in its shortcuts keep their order');
const rail = win.locator('.welcome-side');
await rail.waitFor();
assert.ok(await rail.evaluate((el) => el.getBoundingClientRect().left > innerWidth / 2), 'the Arabic rail is on the right');
assert.equal(
  await rail
    .locator('kbd')
    .first()
    .evaluate((el) => getComputedStyle(el).direction),
  'ltr',
  'modifiers precede the key'
);

step('System default goes back to this computer’s language');
await win.evaluate(() => window.builder.app.setSettings({ language: 'system' }));
await readsIn('back on System default', TRADITIONAL);

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('editor-language: ok');
