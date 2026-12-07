// A crashed editor leaves no dead window (#886, #4570): when the editor's page dies, the app loads it again on its own,
// and it comes back to the same project, still the same opening (the project was never closed and opened again). Past 3
// reloads in a minute, a crash loop, the window shows the recovery screen, whose Reload starts the allowance afresh. An error nothing in the main process caught is reported in the app's own words, and
// the editor keeps working. Needs no preview.
//
// Playwright treats a crashed page as finished even once it reloads, so after the crash the page is read through the
// main process.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { choosersShown, desktopCursor, eventually, launch, scratch, step, withTimeout } from './harness.mjs';

const { WORK, cleanup } = scratch('crash-recovery');
const { app, win, errors } = await launch(WORK);

/** The editor window, as the app knows it (the thumbnails' hidden window is another). */
const windowId = () => app.evaluate(() => globalThis[Symbol.for('siteorigin.desktopFixtures')].editor);
const inPage = (code) =>
  withTimeout(
    app.evaluate(
      ({ BrowserWindow }, c) =>
        BrowserWindow.fromId(globalThis[Symbol.for('siteorigin.desktopFixtures')].editor).webContents.executeJavaScript(c),
      code
    ),
    5000,
    'Reading the page'
  );
/** The open project's folder and opening, as the page sees them. */
const opening = () => inPage('window.builder.project.snapshot().then((s) => s && [s.dir, s.workspaceKey])');

step('create a Business site');
const dir = join(WORK, 'sites', 'harbour-bakery');
const created = await win.evaluate((o) => window.builder.projects.create(o), {
  name: 'Harbour Bakery',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: false
});
assert.ok(created.ok, `project created: ${created.message ?? ''}`);
await win.locator('.toolbar .site', { hasText: 'Harbour Bakery' }).waitFor({ timeout: 60000 });
const before = await opening();
assert.equal(before?.[0], dir, 'the project is open');
assert.ok(before?.[1], 'the project has an opening');

step('a crashed editor is loaded again on its own, and brings back the same project, asking nothing');
const editor = await windowId();
const mark = await desktopCursor(app);
/** Crash the editor's page, and say why it ended. */
const crash = () =>
  app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.fromId(globalThis[Symbol.for('siteorigin.desktopFixtures')].editor).webContents;
    const gone = new Promise((resolve, reject) => {
      const late = setTimeout(() => reject(new Error('The renderer did not crash within 30s')), 30000);
      contents.once('render-process-gone', (_e, details) => {
        clearTimeout(late);
        resolve(details.reason);
      });
    });
    contents.forcefullyCrashRenderer();
    return gone;
  });
/** The editor is back, showing the project, in a page loaded since `mark` was set in the one before. */
const editorBack = (what) =>
  eventually(
    async () =>
      assert.equal(
        await inPage(
          `!window.beforeCrash && !!document.querySelector('.editor') && document.querySelector('.toolbar .site')?.textContent.includes('Harbour Bakery')`
        ),
        true,
        what
      ),
    60000
  );
await inPage('window.beforeCrash = true');
assert.notEqual(await crash(), 'clean-exit', 'the editor crashed');
await editorBack('the reloaded editor shows the project');
assert.equal(await windowId(), editor, 'the same window came back');
assert.deepEqual(await opening(), before, 'the same opening of the project is still open');
assert.deepEqual(
  (await choosersShown(app, mark)).filter((c) => c.dialog === 'message'),
  [],
  'nothing was asked: the editor came back on its own'
);

step('past 3 reloads in a minute the window shows the recovery screen, and its Reload starts the allowance afresh');
const pageUrl = () =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.fromId(globalThis[Symbol.for('siteorigin.desktopFixtures')].editor).webContents.getURL()
  );
// The first crash spent one load of the allowance: two more come back on their own, and the fourth is a crash loop.
for (let i = 2; i <= 3; i++) {
  await inPage('window.beforeCrash = true');
  await crash();
  await editorBack(`crash ${i} was loaded again on its own`);
}
await inPage('window.beforeCrash = true');
await crash();
await eventually(async () => assert.match(await pageUrl(), /^app:\/\/recovery\/index\.html\?t=/, 'the recovery screen shows'), 30000);
const screen = await inPage(
  `[document.querySelector('h1')?.textContent, document.querySelector('#reload')?.textContent, document.querySelector('pre')?.textContent]`
);
assert.deepEqual(screen.slice(0, 2), ['The editor stopped working', 'Reload'], 'the recovery screen offers Reload');
assert.match(
  screen[2],
  /^(\d\. The editor's page .+ \([\w-]+, exit code -?\d+\)\.\n){4}\nBuild: /,
  'its details name the four crashes and the build'
);
// Nothing is loaded on its own any more: the screen stays.
await new Promise((r) => setTimeout(r, 1500));
assert.match(await pageUrl(), /^app:\/\/recovery\//, 'the recovery screen stays');
await inPage(`document.querySelector('#reload').click()`);
await editorBack('Reload brought the editor back with the project');
assert.deepEqual(await opening(), before, 'the same opening of the project is still open');
// The allowance started afresh: a crash now is loaded again on its own.
await inPage('window.beforeCrash = true');
await crash();
await editorBack('a crash after Reload is loaded again on its own');
assert.deepEqual(
  (await choosersShown(app, mark)).filter((c) => c.dialog === 'message'),
  [],
  'nothing was asked natively at any point'
);

step('an error the main process did not catch is reported in the app’s own words, and the editor keeps working');
const errorMark = await desktopCursor(app);
await app.evaluate(() => {
  setTimeout(() => {
    throw new Error('A test error in the main process');
  }, 0);
});
await eventually(async () => {
  const shown = (await choosersShown(app, errorMark)).filter((c) => c.dialog === 'message');
  assert.deepEqual(
    shown.map((c) => [c.message, c.result?.label]),
    [['SiteOrigin Builder ran into a problem', 'Keep Working']],
    'the error was reported, and closing the report kept the app running'
  );
  assert.match(shown[0].detail, /\n\nDetails: A test error in the main process$/);
});
assert.deepEqual(await opening(), before, 'the project is still open');
assert.equal(await inPage(`!!document.querySelector('.editor')`), true, 'the editor is still there');

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\ncrash-recovery: all checks passed');
