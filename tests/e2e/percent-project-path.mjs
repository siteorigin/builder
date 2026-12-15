// Projects under percent-bearing paths still get a hydrated preview and pick up new routes.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerChoosers, chooseMenu, createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('percent-project-path');
// SvelteKit also loads its browser runtime from the shared website tools, outside the project. That profile
// can have its own literal percent sign (for example in a Windows user name).
const { app, win, errors } = await launch(WORK, { SITEORIGIN_USER_DATA: join(WORK, 'Zoë 50%', 'userdata') });

try {
  const folders = ['Fieldwork 50% café', 'Fieldwork 50%20'];
  // A long Windows project stays put while the preview runs in a shorter folder. New routes must reach it too.
  if (process.platform === 'win32') folders.push(join('Client work/Active websites/Autumn photography/'.repeat(6), '50% proofs'));
  for (const folder of folders) {
    step(`create and preview a project under ${folder}`);
    const parentDir = join(WORK, folder);
    mkdirSync(parentDir, { recursive: true });
    const frame = await createProject(win, { name: 'Widewater Studio', parentDir, starter: 'business', sampleImages: false });
    const toolbar = win.locator('.toolbar');
    await toolbar.getByRole('radio', { name: 'Preview', exact: true }).click();
    await frame.locator('html[data-so-bridge="preview"]').waitFor();
    await frame.locator('html').evaluate(() => (window.percentPathTest = true));
    // The preview canvas is scaled to fit. Activate the real link in the frame.
    await frame
      .locator('main')
      .getByRole('link', { name: 'About the studio', exact: true })
      .first()
      .evaluate((link) => link.click());
    await eventually(async () => assert.equal(await frame.locator('html').evaluate(() => location.pathname), '/about/'));
    assert.equal(await frame.locator('html').evaluate(() => window.percentPathTest), true);

    step('add a page that takes the client module number of the page already shown');
    const result = await win.evaluate(() =>
      window.builder.project.apply({
        operations: [{ type: 'page.create', title: 'Workshop details', route: '/a-workshop/', layoutId: 'intro' }]
      })
    );
    assert.equal(result.ok, true, result.error?.message);
    await toolbar.getByRole('radio', { name: 'Edit', exact: true }).click();
    const pages = win.locator('.rail').getByRole('button', { name: 'Pages', exact: true });
    if ((await pages.getAttribute('aria-pressed')) !== 'true') await pages.click();
    await win.locator('.side-panel-view:not([hidden]) [data-page]').filter({ hasText: 'Workshop details' }).click();
    // The new route can reload as the client modules change. Check the heading, bridge and address together in
    // the document that takes the edit, even when a reload replaces the first one between the checks.
    const heading = frame.locator('html[data-so-editing]').getByRole('heading', { name: 'Workshop details' });
    await heading.waitFor({ timeout: 20000 });
    await eventually(async () => assert.equal(await heading.evaluate(() => location.pathname), '/a-workshop/'));
    await chooseMenu(app, ['File', 'Close Project']);
    await win.locator('.welcome').waitFor();
  }
  assert.deepEqual(errors, []);
} finally {
  await app.close();
  cleanup();
}

step('preview and export when the profile and system temporary folder both contain #');
const other = scratch('profile-path');
const profile = join(other.WORK, 'Zoë #1');
const temp = join(profile, 'Temp');
mkdirSync(temp, { recursive: true });
const second = await launch(other.WORK, { SITEORIGIN_USER_DATA: join(profile, 'userdata'), TEMP: temp, TMP: temp, TMPDIR: temp });
try {
  const frame = await createProject(second.win, {
    name: 'Fieldwork Studio',
    parentDir: join(other.WORK, 'Sites 50%'),
    starter: 'business',
    sampleImages: false
  });
  const heading = await frame.locator('main h1').first().innerText();
  assert.ok(heading.trim());
  const out = join(other.WORK, 'Export');
  mkdirSync(out);
  await answerChoosers(second.app, [{ dialog: 'open', selection: 'folder', paths: [out] }]);
  const result = await second.win.evaluate(() => window.builder.project.exportStatic());
  assert.equal(result.ok, true, result.message);
  assert.ok(readFileSync(join(result.path, 'index.html'), 'utf8').includes(heading), 'exported the page that was previewed');

  step('check a Node.js export even when Windows cannot start a worker in the temporary folder');
  const deep = join(temp, 'Client projects/Website drafts/'.repeat(10), 'Scratch');
  mkdirSync(deep, { recursive: true });
  await second.app.evaluate((_, dir) => {
    process.env.TEMP = process.env.TMP = process.env.TMPDIR = dir;
  }, deep);
  const changed = await second.win.evaluate(() =>
    window.builder.project.apply({ operations: [{ type: 'site.update', deployTarget: 'node' }] })
  );
  assert.equal(changed.ok, true, changed.error?.message);
  await answerChoosers(second.app, [{ dialog: 'open', selection: 'folder', paths: [out] }]);
  const server = await second.win.evaluate(() => window.builder.project.exportStatic());
  assert.equal(server.ok, true, server.message);
  assert.match(server.message, /Node\.js server/);
  assert.ok(readFileSync(join(server.path, 'prerendered/index.html'), 'utf8').includes(heading));
  assert.deepEqual(second.errors, []);
} finally {
  await second.app.close();
  other.cleanup();
}
console.log('percent-project-path: passed');
