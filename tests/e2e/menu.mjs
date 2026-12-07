// The native File menu works from Welcome, from a project and, on macOS, from the running app with no window
// left: New Project and Open Project bring a window back and do what was asked once it is ready, and Export
// and Close Project are offered only while a project is open (#255), and no command the screen would drop while a dialog
// is open over it (#4119). Settings… opens Settings from Welcome and the
// editor, Help links to the website and to reporting a problem and reveals the main process's log, which names the
// build (#887), and Reload and the developer tools are offered only in Developer mode, since an
// automated run gets the menu a packaged build has (#810). Needs no preview.
//
// Menu items are chosen through their own click handlers (harness chooseMenu), as the menu bar and the item's shortcut
// do. Headless runs cannot press native key equivalents, so the shortcuts are checked as the accelerators the items
// carry. The folder picker is answered by the app's chooser fixtures, which record the window it was shown over.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MOD,
  answerChoosers,
  chooseMenu,
  choosersShown,
  desktopCursor,
  desktopEvents,
  desktopIntents,
  eventually,
  launch,
  menuItem,
  scratch,
  step,
  withTimeout
} from './harness.mjs';

const { WORK, cleanup } = scratch('menu');
const dirA = join(WORK, 'sites', 'harbour-bakery');
const dirB = join(WORK, 'sites', 'quay-books');

let { app, win, errors } = await launch(WORK);
// Every later window reports its page errors from its first moment.
app.on('window', (page) => page.on('pageerror', (e) => errors.push(String(e))));
// Count the windows the app creates, to tell one window from two that came up for the same request.
await app.evaluate(({ app: a }) => {
  globalThis.windowsCreated = 0;
  a.on('browser-window-created', () => globalThis.windowsCreated++);
});
const windowsCreated = () => app.evaluate(() => globalThis.windowsCreated);

/** The File menu's items by label: whether each is enabled, and its shortcut. */
const fileMenu = async () =>
  Object.fromEntries((await menuItem(app, 'File')).items.map((i) => [i.label, { enabled: i.enabled, accelerator: i.accelerator }]));

/** Choose File menu items, one after the other in the same turn of the main process. */
const choose = (...labels) => chooseMenu(app, ...labels.map((l) => ['File', l]));

/** The next Open Project picker answers with the project in `dir` (or is cancelled): macOS's picker takes the folder,
 *  the others its manifest. Pickers shown from here on are what expectOnePicker checks. */
let pickerMark = 0;
let pickerOutcome = null;
async function answerPicker(dir) {
  pickerMark = await desktopCursor(app);
  pickerOutcome = dir ? 'chosen' : 'cancelled';
  const pick = process.platform === 'darwin' ? dir : join(dir ?? '', 'siteorigin.project.json');
  await answerChoosers(app, [
    dir ? { dialog: 'open', title: 'Open a SiteOrigin Builder project', paths: [pick] } : { dialog: 'open', cancel: true }
  ]);
}
/** Exactly one picker was shown since it was answered, over the current window, and it took the answer. */
const expectOnePicker = (where) =>
  eventually(async () =>
    assert.deepEqual(
      (await choosersShown(app, pickerMark)).map((c) => [c.window, c.outcome]),
      [[await windowId(), pickerOutcome]],
      `one picker, shown over the window ${where}`
    )
  );

const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const windowId = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.id ?? null);
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const openDir = () => snapshot().then((snap) => snap?.dir ?? null);
const opening = () => snapshot().then((snap) => snap?.workspaceKey ?? null);
/** The editor shows the project named `name`, and the app has it open from `dir`. */
async function expectEditorFor(name, dir) {
  await win.locator('.toolbar .site', { hasText: name }).waitFor({ timeout: 60000 });
  assert.equal(await openDir(), dir, `${name} is the open project`);
}

/** Close the only window, as File > Close Window does. */
async function closeWindow() {
  const closed = win.waitForEvent('close');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await closed;
  await eventually(async () => assert.equal(await windowCount(), 0, 'no window is left'));
}

/** Choose menu items with no window open: one new window comes up for them. */
async function chooseWithNoWindow(...labels) {
  const before = await windowsCreated();
  const opened = app.waitForEvent('window', { timeout: 30000 });
  await choose(...labels);
  win = await opened;
  await win.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await windowsCreated(), before + 1, 'exactly one window was created');
  assert.equal(await windowCount(), 1, 'exactly one window is open');
}

const expectProjectItems = async (enabled, where) => {
  await eventually(async () => {
    const items = await fileMenu();
    assert.equal(items['Export…'].enabled, enabled, `Export is ${enabled ? 'enabled' : 'disabled'} ${where}`);
    assert.equal(items['Close Project'].enabled, enabled, `Close Project is ${enabled ? 'enabled' : 'disabled'} ${where}`);
    for (const label of ['Version History…', 'Save Version…'])
      assert.equal(items[label].enabled, enabled, `${label} is ${enabled ? 'enabled' : 'disabled'} ${where}`);
    assert.equal(items['New Project…'].enabled, true, `New Project is enabled ${where}`);
    assert.equal(items['Open Project…'].enabled, true, `Open Project is enabled ${where}`);
  });
};
const newProjectDialog = () => win.getByRole('dialog', { name: 'New project' });
const exportDialog = () => win.getByRole('dialog', { name: 'Publish your website' });
/** Close a dialog with Escape: once it has gone, the menu offers its commands again (#4119). */
async function dismiss(dialog) {
  await win.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await eventually(async () => {
    const items = await fileMenu();
    assert.equal(items['New Project…'].enabled, true, 'New Project is offered again once the dialog has gone');
    assert.equal((await menuItem(app, ...SETTINGS)).enabled, true, 'Settings… is offered again once the dialog has gone');
  });
}
/** While a dialog is open over the screen, the menu offers none of the commands the screen would drop: File's, Settings…
 *  and, over a project, the View menu's panels (#4119). Closing the window, or quitting, stays. */
async function expectCommandsUnavailable(where, { project }) {
  const labels = ['New Project…', 'Open Project…', 'Join Live Session…'];
  if (project)
    labels.push(
      'Publish…',
      'Publish Changes',
      'Export…',
      'Import…',
      'Duplicate Project…',
      'Version History…',
      'Save Version…',
      'Close Project'
    );
  await eventually(async () => {
    const items = await fileMenu();
    for (const label of labels) assert.equal(items[label].enabled, false, `${label} is unavailable ${where}`);
    assert.equal((await menuItem(app, ...SETTINGS)).enabled, false, `Settings… is unavailable ${where}`);
    if (project) assert.equal((await menuItem(app, 'View', 'Sidebar')).enabled, false, `View > Sidebar is unavailable ${where}`);
  });
  const leave = (await menuItem(app, 'File')).items.filter((i) => ['close', 'quit'].includes(String(i.role ?? '').toLowerCase()));
  assert.equal(leave.length, 1, `File closes the window or quits ${where}`);
  assert.equal(leave[0].enabled, true, `closing the window or quitting stays available ${where}`);
}

step('the File menu keeps its shortcuts');
const items = await fileMenu();
assert.equal(items['New Project…'].accelerator, 'CmdOrCtrl+Shift+N');
assert.equal(items['Open Project…'].accelerator, 'CmdOrCtrl+O');
// The toolbar's Publish and File > Publish… share the shortcut; File > Export… opens the dialog on Export files (#2497).
assert.equal(items['Publish…'].accelerator, 'CmdOrCtrl+E');
assert.equal(items['Export…'].accelerator ?? null, null);
assert.equal(items['Close Project'].accelerator, 'CmdOrCtrl+Shift+W');

/** Settings… is in the app menu on macOS and in the File menu elsewhere. */
const SETTINGS = process.platform === 'darwin' ? ['SiteOrigin Builder', 'Settings…'] : ['File', 'Settings…'];
const settingsDialog = () => win.getByRole('dialog', { name: 'App settings' });
/** The View menu's items that only developers get, by role. */
const DEVELOPER_ROLES = ['reload', 'forcereload', 'toggledevtools'];
const developerItems = async () =>
  (await menuItem(app, 'View')).items.map((i) => String(i.role ?? '').toLowerCase()).filter((r) => DEVELOPER_ROLES.includes(r));

step('Settings… and Help are offered, and Reload and the developer tools only in Developer mode');
assert.equal((await menuItem(app, ...SETTINGS))?.accelerator, 'CmdOrCtrl+,', 'Settings… has the platform’s shortcut');
const help = (await menuItem(app, 'Help')).items.map((i) => i.label);
assert.ok(help.includes('SiteOrigin Website'), `Help links to the website: ${help.join(', ')}`);
// macOS shows the version in the app menu's About panel; elsewhere Help has an About item.
if (process.platform === 'darwin')
  assert.ok(
    (await menuItem(app, 'SiteOrigin Builder')).items.some((i) => String(i.role).toLowerCase() === 'about'),
    'the app menu has About'
  );
else assert.ok(help.includes('About SiteOrigin Builder'), 'Help has About');
assert.deepEqual(await developerItems(), [], 'an author is not offered Reload or the developer tools');
await win.evaluate(() => window.builder.app.setSettings({ developerMode: true }));
await eventually(async () =>
  assert.deepEqual(await developerItems(), DEVELOPER_ROLES, 'Developer mode offers Reload and the developer tools')
);
assert.equal((await menuItem(app, 'File', 'Export…')).enabled, false, 'rebuilding the menu keeps Export unavailable on Welcome');
await win.evaluate(() => window.builder.app.setSettings({ developerMode: false }));
await eventually(async () => assert.deepEqual(await developerItems(), [], 'turning Developer mode off takes them away again'));

step('Help: the website link is handed to the desktop');
const linkMark = await desktopCursor(app);
await chooseMenu(app, ['Help', 'SiteOrigin Website']);
await eventually(async () =>
  assert.deepEqual(
    (await desktopIntents(app, linkMark)).filter((x) => x.kind === 'open-external').map((x) => x.target),
    ['https://siteorigin.com/'],
    'the website opens in the browser'
  )
);

/** The build beside the version: the commit (or none, for a build made without git) and when it was built. */
const BUILD_LABEL = /\((?:[0-9a-f]{7,}|commit unknown), built \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\)/;

step('Help: Report a Problem opens a new issue on the repository');
const reportMark = await desktopCursor(app);
await chooseMenu(app, ['Help', 'Report a Problem…']);
await eventually(async () =>
  assert.deepEqual(
    (await desktopIntents(app, reportMark)).filter((x) => x.kind === 'open-external').map((x) => x.target),
    ['https://github.com/siteorigin/builder/issues/new'],
    'the issue form opens in the browser'
  )
);

step('Help: Show Log File reveals the main process log, which names the build');
const logMark = await desktopCursor(app);
const logFile = join(WORK, 'userdata', 'logs', 'main.log');
await chooseMenu(app, ['Help', 'Show Log File']);
await eventually(async () =>
  assert.deepEqual(
    (await desktopIntents(app, logMark)).filter((x) => x.kind === 'reveal').map((x) => x.target),
    [logFile],
    'the log is revealed'
  )
);
{
  const version = await app.evaluate(({ app: a }) => a.getVersion());
  const launched = readFileSync(logFile, 'utf8')
    .split('\n')
    .filter((l) => l.includes('[start]'));
  assert.ok(launched.length >= 1, 'each launch writes a line to the log');
  assert.ok(launched.at(-1).includes(`[start] SiteOrigin Builder ${version} (`), 'the launch line names the app and its version');
  assert.match(launched.at(-1), BUILD_LABEL, 'the launch line names the commit and build time');
}

if (process.platform !== 'darwin') {
  step('Help: About shows the version (Windows and Linux)');
  const aboutMark = await desktopCursor(app);
  const version = await app.evaluate(({ app: a }) => a.getVersion());
  await answerChoosers(app, [{ dialog: 'message', button: 'OK' }]);
  await chooseMenu(app, ['Help', 'About SiteOrigin Builder']);
  await eventually(async () =>
    assert.deepEqual(
      (await choosersShown(app, aboutMark)).map((c) => [
        c.dialog,
        c.message,
        c.detail.startsWith(`Version ${version} (`) && BUILD_LABEL.test(c.detail),
        c.window,
        c.outcome
      ]),
      [['message', 'SiteOrigin Builder', true, await windowId(), 'chosen']],
      'About names the app, its version and its build, over the editor window'
    )
  );
}

step('Welcome: Settings… opens the Settings dialog, and the menu offers no command over it (#4119)');
await chooseMenu(app, SETTINGS);
await settingsDialog().waitFor();
await expectCommandsUnavailable('with Settings open over Welcome', { project: false });
await dismiss(settingsDialog());

step('Welcome: Export and Close Project are unavailable, New Project opens its dialog');
await expectProjectItems(false, 'on Welcome');
await choose('New Project…');
await newProjectDialog().waitFor();
await dismiss(newProjectDialog());

step('Welcome: Edit > Find and Replace… is unavailable (#4141)');
const FIND = ['Edit', 'Find and Replace…'];
assert.equal((await menuItem(app, ...FIND)).enabled, false, 'no project to search on Welcome');

step('a project: Export and Close Project become available and act');
for (const [name, dir] of [
  ['Quay Books', dirB],
  ['Harbour Bakery', dirA]
]) {
  const created = await win.evaluate((o) => window.builder.projects.create(o), {
    name,
    parentDir: join(WORK, 'sites'),
    starter: 'business',
    sampleImages: false
  });
  assert.ok(created.ok, `${name} created: ${created.message ?? ''}`);
  await expectEditorFor(name, dir);
}
await expectProjectItems(true, 'with a project open');

step('a project: Edit > Find and Replace… shows its shortcut and opens the dialog (#4141)');
const findDialog = () => win.getByRole('dialog', { name: 'Find and replace' });
const findOffered = (enabled, where) =>
  eventually(async () => assert.equal((await menuItem(app, ...FIND)).enabled, enabled, `Find and Replace… ${where}`));
await findOffered(true, 'is offered with a project open');
assert.equal((await menuItem(app, ...FIND)).accelerator, 'Shift+CmdOrCtrl+F');
await chooseMenu(app, FIND);
await findDialog().waitFor();
await findOffered(false, 'is unavailable over its own dialog');
await win.keyboard.press('Escape');
await findDialog().waitFor({ state: 'detached' });
await findOffered(true, 'is offered again once the dialog has gone');
await win.keyboard.press(`${MOD}+Shift+F`);
await findDialog().waitFor();
await win.keyboard.press('Escape');
await findDialog().waitFor({ state: 'detached' });

step('a project: Settings… opens the Settings dialog over the editor, which takes no command, and Export comes back after it');
await chooseMenu(app, SETTINGS);
await settingsDialog().waitFor();
await expectCommandsUnavailable('with Settings open over the editor', { project: true });
// A command that reaches the editor anyway, in the moment before the main process hears of the dialog, is answered and
// never dropped without a word: chosen here through the item's own handler, past its unavailable state.
const slipThrough = (...labels) =>
  app.evaluate(({ BrowserWindow, Menu }, path) => {
    const editor = BrowserWindow.fromId(globalThis[Symbol.for('siteorigin.desktopFixtures')].editor);
    let items = Menu.getApplicationMenu().items;
    let item = null;
    for (const label of path) {
      item = items.find((i) => i.label === label) ?? null;
      items = item?.submenu?.items ?? [];
    }
    if (!item) throw new Error(`No menu item ${path.join(' > ')}`);
    item.click(
      { triggeredByAccelerator: false, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false },
      editor,
      editor.webContents
    );
  }, labels);
const refusal = () => win.locator('.toasts .toast', { hasText: 'Close the open dialog first, then try again.' });
await slipThrough('File', 'Export…');
await refusal().waitFor();
assert.equal(await exportDialog().count(), 0, 'Export did not open over Settings');
assert.equal(await settingsDialog().count(), 1, 'Settings is still open');
await refusal().locator('.toast-dismiss').click();
await refusal().waitFor({ state: 'detached' });
const sidebarShown = (await menuItem(app, 'View', 'Sidebar')).checked;
await slipThrough('View', 'Sidebar');
await refusal().waitFor();
assert.equal((await menuItem(app, 'View', 'Sidebar')).checked, sidebarShown, 'the sidebar stayed as it was');
await refusal().locator('.toast-dismiss').click();
await refusal().waitFor({ state: 'detached' });
await dismiss(settingsDialog());
await expectProjectItems(true, 'once Settings has closed');
assert.equal((await menuItem(app, 'View', 'Sidebar')).enabled, true, 'View > Sidebar is offered again once Settings has closed');
await win.evaluate(() => window.builder.app.setSettings({ developerMode: true }));
await eventually(async () =>
  assert.deepEqual(await developerItems(), DEVELOPER_ROLES, 'Developer mode offers Reload and the developer tools')
);
await expectProjectItems(true, 'after the menu was rebuilt with a project open');
await win.evaluate(() => window.builder.app.setSettings({ developerMode: false }));
await eventually(async () => assert.deepEqual(await developerItems(), [], 'turning Developer mode off takes them away again'));
step('a project: Version History and Save Version open Saved versions');
const historyDialog = () => win.getByRole('dialog', { name: 'History' });
for (const label of ['Version History…', 'Save Version…']) {
  await choose(label);
  await historyDialog().waitFor();
  assert.equal(
    await historyDialog().getByRole('tab', { name: 'Saved versions' }).getAttribute('aria-selected'),
    'true',
    `${label} opens on Saved versions`
  );
  await win.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Version name');
  await dismiss(historyDialog());
}
await choose('Export…');
await exportDialog().waitFor();
assert.equal(
  await exportDialog().getByRole('tab', { name: 'Export files' }).getAttribute('aria-selected'),
  'true',
  'Export… opens on Export files'
);
await dismiss(exportDialog());
// Publish… is the toolbar's Publish: a static site's dialog opens on Publish to web (#2497).
await choose('Publish…');
await exportDialog().waitFor();
assert.equal(
  await exportDialog().getByRole('tab', { name: 'Publish to web' }).getAttribute('aria-selected'),
  'true',
  'Publish… opens on Publish to web'
);
await dismiss(exportDialog());
await choose('Close Project');
await win.waitForSelector('.welcome');
await expectProjectItems(false, 'after Close Project');

step('Welcome: Open Project shows the folder picker over the window and opens the chosen project');
await answerPicker(dirA);
await choose('Open Project…');
await expectEditorFor('Harbour Bakery', dirA);
await expectOnePicker('from Welcome');
await expectProjectItems(true, 'after Open Project');

step('a project: Open Project switches to the chosen project, New Project asks over it and keeps it open (#80)');
await answerPicker(dirB);
await choose('Open Project…');
await expectEditorFor('Quay Books', dirB);
await expectOnePicker('from the editor');

step('a project: File → Open Recent lists both projects, the open one unavailable, and switches to the other (#4146)');
const recentItems = async () => (await menuItem(app, 'File', 'Open Recent')).items.map((i) => [i.label, i.enabled]);
await eventually(async () =>
  assert.deepEqual(
    await recentItems(),
    [
      ['Quay Books', false],
      ['Harbour Bakery', true]
    ],
    'Open Recent lists the newest first, the open project unavailable'
  )
);
const recentMark = await desktopCursor(app);
await chooseMenu(app, ['File', 'Open Recent', 'Harbour Bakery']);
await expectEditorFor('Harbour Bakery', dirA);
assert.deepEqual(await choosersShown(app, recentMark), [], 'Open Recent opens the project without a picker');
await eventually(async () =>
  assert.deepEqual(
    await recentItems(),
    [
      ['Harbour Bakery', false],
      ['Quay Books', true]
    ],
    'the switched-to project leads the list and is the one unavailable now'
  )
);
await chooseMenu(app, ['File', 'Open Recent', 'Quay Books']);
await expectEditorFor('Quay Books', dirB);
// Asked for as Open Recent asks, a listed folder that has gone answers missing, before anything is read or asked.
assert.deepEqual(
  await win.evaluate((d) => window.builder.projects.open(d, { recent: true }), join(WORK, 'sites', 'gone-site')),
  { ok: false, missing: true },
  'a gone folder asked for from Open Recent answers missing'
);
await expectEditorFor('Quay Books', dirB);
const beforeNew = await opening();
await choose('New Project…');
await newProjectDialog().waitFor();
assert.equal(await win.locator('.welcome').count(), 0, 'Welcome never appeared');
assert.equal(await opening(), beforeNew, 'the same opening of the project is still open');
await dismiss(newProjectDialog());
await expectEditorFor('Quay Books', dirB);
await expectProjectItems(true, 'after cancelling a new project');
await choose('Close Project');
await win.waitForSelector('.welcome');
await expectProjectItems(false, 'after closing the project');

if (process.platform === 'darwin') {
  step('no window (macOS): New Project brings up a window with its dialog');
  await closeWindow();
  await expectProjectItems(false, 'with no window and no project');
  await chooseWithNoWindow('New Project…');
  await win.waitForSelector('.welcome', { timeout: 60000 });
  await newProjectDialog().waitFor();
  await dismiss(newProjectDialog());

  step('no window (macOS): New then Open in one go bring up one window, which does the last of them');
  await closeWindow();
  await answerPicker(dirA);
  await chooseWithNoWindow('New Project…', 'Open Project…');
  await expectEditorFor('Harbour Bakery', dirA);
  await expectOnePicker('that came up for it');
  const chosen = (await desktopEvents(app, pickerMark)).entries.filter((e) => e.type === 'menu').map((e) => [e.path.join(' > '), e.window]);
  assert.deepEqual(
    chosen,
    [
      ['File > New Project…', null],
      ['File > Open Project…', null]
    ],
    'both were chosen, in order, with no window open'
  );
  assert.equal(await newProjectDialog().count(), 0, 'New Project was replaced by Open Project');
  await expectProjectItems(true, 'after opening a project with no window');

  step('no window with a project open (macOS): Export brings the editor back with its dialog');
  await closeWindow();
  await expectProjectItems(true, 'with no window and the project still open');
  await chooseWithNoWindow('Export…');
  await expectEditorFor('Harbour Bakery', dirA);
  // The dialog itself, not only its frame while its code loads (panels/Deferred.tsx).
  await exportDialog().getByRole('tab', { name: 'Export files' }).waitFor();
  await dismiss(exportDialog());

  step('no window with a project open (macOS): Open Project brings the editor back and switches projects');
  await closeWindow();
  await answerPicker(dirB);
  await chooseWithNoWindow('Open Project…');
  await expectEditorFor('Quay Books', dirB);
  await expectOnePicker('that came up for it');

  step('no window with a project open (macOS): a cancelled folder picker keeps the project open');
  const kept = await opening();
  await closeWindow();
  await answerPicker(null);
  await chooseWithNoWindow('Open Project…');
  await expectEditorFor('Quay Books', dirB);
  await expectOnePicker('that came up for it');
  assert.equal(await opening(), kept, 'the same opening of the project is still open');

  step('no window with a project open (macOS): New Project brings the editor back with its dialog over the project');
  const keptForNew = await opening();
  await closeWindow();
  await chooseWithNoWindow('New Project…');
  await expectEditorFor('Quay Books', dirB);
  await newProjectDialog().waitFor();
  assert.equal(await opening(), keptForNew, 'the project stayed open');
  await expectCommandsUnavailable('with the New project dialog over the project', { project: true });
  await dismiss(newProjectDialog());
  await expectProjectItems(true, 'once the New project dialog has closed');

  step('no window with a project open (macOS): Close Project brings up the window and closes the project');
  const reopened = await win.evaluate((d) => window.builder.projects.open(d), dirA);
  assert.ok(reopened.ok, `the project opens again: ${JSON.stringify(reopened)}`);
  await expectEditorFor('Harbour Bakery', dirA);
  await closeWindow();
  await chooseWithNoWindow('Close Project');
  await win.waitForSelector('.welcome', { timeout: 60000 });
  await eventually(async () => assert.equal(await openDir(), null, 'the project was closed'));
  await expectProjectItems(false, 'after closing the project with no window');

  step('no window (macOS): a cancelled folder picker leaves Welcome as it was');
  await closeWindow();
  await answerPicker(null);
  await chooseWithNoWindow('Open Project…');
  await win.waitForSelector('.welcome', { timeout: 60000 });
  await expectOnePicker('that came up for it');
  await expectProjectItems(false, 'after a cancelled Open Project');
}

step('Welcome: a navigation the editor refuses leaves the File menu working');
// Electron reports the navigation starting before will-navigate refuses it, and nothing commits. Playwright never
// sees that navigation end, so this comes last and polls instead of waiting on locators.
await win.evaluate(() => {
  location.href = 'https://example.com/';
});
await choose('New Project…');
await eventually(async () => assert.equal(await newProjectDialog().count(), 1, 'the New project dialog opened'));

step('a crashed editor is loaded again for a File command, which it then carries out');
// Playwright treats a crashed page as finished even once it reloads, so the page is read through the main process.
const inPage = (code) =>
  withTimeout(
    app.evaluate(({ BrowserWindow }, c) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(c), code),
    5000,
    'Reading the page'
  );
await inPage('window.beforeCrash = true');
// A crashed editor is loaded again on its own a turn after the crash (#4570). New Project is chosen in the crash's own
// turn, once the app has tidied up after it and before that load is due: the command is what loads the editor again,
// and the crash's own load is never made.
const crashMark = await desktopCursor(app);
const crashed = await app.evaluate(({ BrowserWindow, Menu }) => {
  const editor = BrowserWindow.fromId(globalThis[Symbol.for('siteorigin.desktopFixtures')].editor);
  const contents = editor.webContents;
  const gone = new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error('The renderer did not crash within 30s')), 30000);
    contents.once('render-process-gone', (_e, details) => {
      clearTimeout(late);
      try {
        const file = Menu.getApplicationMenu().items.find((i) => i.label === 'File');
        const item = file.submenu.items.find((i) => i.label === 'New Project…');
        // The New project dialog open in the crashed page went with it, so the menu offers New Project again (#4119).
        if (!item.enabled) throw new Error('New Project… is still unavailable after the page with its dialog crashed');
        item.click({ triggeredByAccelerator: false, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }, editor, contents);
        resolve(details.reason);
      } catch (e) {
        reject(e);
      }
    });
  });
  contents.forcefullyCrashRenderer();
  return gone;
});
assert.notEqual(crashed, 'clean-exit', 'the renderer crashed');
await eventually(
  async () =>
    assert.equal(
      await inPage(
        `!window.beforeCrash && !!document.querySelector('.welcome') && [...document.querySelectorAll('[role="dialog"]')].some((d) => d.textContent.includes('New project'))`
      ),
      true,
      'a reloaded Welcome shows the New project dialog'
    ),
  60000
);
assert.deepEqual(
  (await choosersShown(app, crashMark)).filter((c) => c.message === 'The editor stopped working'),
  [],
  'the File command loaded the editor again, and nothing was asked'
);

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\nmenu: all checks passed');
