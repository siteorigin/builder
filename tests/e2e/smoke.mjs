// End-to-end smoke test: drives the real Electron app through key storage, project creation and selection.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step, clickPreview, MOD } from './harness.mjs';

const { WORK, SHOTS: OUT, cleanup } = scratch('smoke');
const { app, win, errors } = await launch(WORK);
await win.screenshot({ path: join(OUT, '01-welcome.png') });

step('an automated launch stores API keys in a user-only local file, never the OS keychain');
const saved = await win.evaluate(async () =>
  (await window.builder.ai.setKey('anthropic', 'sk-ant-test')).find((p) => p.id === 'anthropic')
);
assert.equal(saved.configured, true, 'the saved key is reported as configured');
const keyFile = join(WORK, 'userdata', 'api-keys.json');
assert.equal(JSON.parse(readFileSync(keyFile, 'utf8')).anthropic, 'sk-ant-test', 'the key is stored in api-keys.json');
if (process.platform !== 'win32')
  assert.equal((statSync(keyFile).mode & 0o777).toString(8), '600', 'api-keys.json is readable only by the user');
step('an automated launch never encrypts them, nor can it be made to');
{
  const before = readFileSync(keyFile, 'utf8');
  const asked = await win.evaluate(async () => [
    await window.builder.app.credentialProtection(),
    await window.builder.app.setCredentialProtection(true)
  ]);
  assert.deepEqual(asked[0], { on: false, available: false, problem: null }, 'protection is off, and not this launch’s to change');
  assert.equal(asked[1].on, false, 'protection stays off');
  assert.match(asked[1].failed, /automated launch never uses/, 'turning it on says why it did not');
  assert.equal(readFileSync(keyFile, 'utf8'), before, 'the key file is as it was');
  assert.equal(existsSync(join(WORK, 'userdata', 'credential-protection.json')), false, 'nothing marks it as encrypted');
}
const cleared = await win.evaluate(async () => (await window.builder.ai.setKey('anthropic', null)).find((p) => p.id === 'anthropic'));
assert.equal(cleared.configured, false, 'the key is reported as removed');
assert.equal(JSON.parse(readFileSync(keyFile, 'utf8')).anthropic, undefined, 'the key is removed from api-keys.json');

step('create a project');
await win
  .getByRole('button', { name: /New project/ })
  .first()
  .click();
const newProject = win.getByRole('dialog', { name: 'New project' });
// The design first (#4988), then its name.
await newProject.getByRole('button', { name: 'Business', exact: true }).click();
await newProject.getByRole('button', { name: 'Use this design' }).click();
await win.fill('input[placeholder^="For example"]', 'Harbour Lane Studio');
await win.screenshot({ path: join(OUT, '02-new-project.png') });
// The folder picker is a native dialog; create through the same IPC call the dialog uses.
const t0 = Date.now();
const frame = await createProject(win, {
  name: 'Harbour Lane Studio',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: true
});
console.log('created and previewed in', Date.now() - t0, 'ms');
await win.screenshot({ path: join(OUT, '03-editor.png') });

step('the hidden window keeps drawing: the editor and its preview each get animation frames as a window on screen does');
{
  // Counted over one second. A window on screen draws at the display's rate; a hidden one held to a frame a second (Windows,
  // without its frame rate limit lifted) leaves the preview's scrolls, hit-testing and acknowledgements that far behind.
  const framesInASecond = () =>
    new Promise((resolve) => {
      let n = 0;
      const t0 = performance.now();
      const tick = () => (performance.now() - t0 < 1000 ? (n++, requestAnimationFrame(tick)) : resolve(n));
      requestAnimationFrame(tick);
    });
  const preview = await (await win.locator('.frame-box iframe').elementHandle()).contentFrame();
  const [editorFrames, previewFrames] = await Promise.all([win.evaluate(framesInASecond), preview.evaluate(framesInASecond)]);
  assert.ok(editorFrames >= 20, `the editor drew ${editorFrames} animation frames in a second`);
  assert.ok(previewFrames >= 20, `the preview drew ${previewFrames} animation frames in a second`);
}
const samples = Object.values((await win.evaluate(() => window.builder.project.snapshot())).state.assets.assets);
assert.ok(samples.length, 'the sample images are in the library');
assert.deepEqual(
  samples.filter((a) => 'originalName' in a).map((a) => a.id),
  [],
  'a bundled sample is no file of the author’s, so none has an original name'
);

step(
  'the right panel opens on the Inspector, the first of its views, with the AI closed; the AI has a column of its own, at its setup with no provider connected (#696, #2895, #2964, #2965)'
);
// The right rail holds AI, then the right panel's views, and the right panel has no tabs of its own.
const rightRail = win.getByRole('toolbar', { name: 'Right panels' });
assert.deepEqual(await rightRail.getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label'))), [
  'AI',
  'Inspector',
  'Site styles'
]);
assert.equal(await win.locator('#editor-dock [role="tab"]').count(), 0);
/** The right panel's view the right rail presses: what the window shows. */
const selectedTab = () =>
  win.locator('.rail-right :is([data-rail="inspect"], [data-rail="styles"])[aria-pressed="true"]').getAttribute('data-rail');
// The harness's 1440px window is narrower than the one the app opens at: a new project shows the sidebar alone, the
// right panel waiting for the first pick on the page (#3765). Asked for, it opens on the Inspector.
const aiToggle = win.locator('.rail-right [data-rail="ai"]');
assert.equal(await aiToggle.getAttribute('aria-pressed'), 'false', 'a new project opens with the AI closed');
assert.equal(await win.locator('#editor-dock').isVisible(), false, 'and the right panel waiting for a pick');
await rightRail.getByRole('button', { name: 'Inspector', exact: true }).click();
await win.locator('#editor-dock').waitFor();
assert.equal(await selectedTab(), 'inspect', 'the right panel opens on the Inspector');
// A new project shows the Inspector alone. Opening the AI switches the right side to it.
await aiToggle.click();
await win.locator('#editor-ai').getByText('Set up the AI assistant').first().waitFor();
assert.equal(await win.locator('#editor-dock').isVisible(), false, 'the AI takes the right panel’s place in the default window');
await aiToggle.click();
await win.locator('#editor-ai').waitFor({ state: 'hidden' });
assert.equal(await win.locator('#editor-dock').isVisible(), false, 'closing the active view leaves the right side closed');
await rightRail.getByRole('button', { name: 'Inspector', exact: true }).click();
await win.locator('#editor-dock').waitFor();

step('the AI toggle’s icon keeps the accent colour, in light and dark, and the right rail’s other views stay plain');
const icons = () =>
  win.evaluate(() => {
    const accent = document.createElement('span');
    accent.style.color = 'var(--accent-text)';
    document.body.append(accent);
    const want = getComputedStyle(accent).color;
    accent.remove();
    const icon = (sel) => {
      const style = getComputedStyle(document.querySelector(sel));
      return { colour: style.color, shown: style.display !== 'none' };
    };
    return { want, ai: icon('.rail-right [data-rail="ai"] svg'), styles: icon('.rail-right [data-rail="styles"] svg') };
  });
const appearance = await win.evaluate(() => document.documentElement.dataset.appearance ?? null);
for (const theme of ['light', 'dark']) {
  await win.evaluate((t) => (document.documentElement.dataset.appearance = t), theme);
  const c = await icons();
  assert.equal(c.ai.colour, c.want, `the AI icon is in the accent colour (${theme})`);
  for (const view of ['styles']) assert.notEqual(c[view].colour, c.want, `the ${view} icon stays plain (${theme})`);
}
await win.evaluate(
  (a) => (a === null ? delete document.documentElement.dataset.appearance : (document.documentElement.dataset.appearance = a)),
  appearance
);

step('the arrow keys move through the right rail in that order, and Enter shows the focused view');
await rightRail.getByRole('button', { name: 'Inspector', exact: true }).focus();
const focusedTab = () => win.evaluate(() => document.activeElement?.getAttribute('data-rail'));
/** The key moves the focus along the rail, and leaves the view shown as it was. */
async function key(name, to, message) {
  await win.keyboard.press(name);
  await eventually(async () => {
    assert.equal(await focusedTab(), to, message);
    assert.equal(await selectedTab(), 'inspect', `${message ?? to}: the view stays`);
  });
}
await key('ArrowDown', 'styles');
await key('ArrowDown', 'ai', 'Down from the last button wraps to the AI');
await key('ArrowUp', 'styles', 'Up from the AI wraps to the last button');
await key('Home', 'ai');
await key('End', 'styles');
await win.keyboard.press('Enter');
await eventually(async () => assert.equal(await selectedTab(), 'styles', 'Enter shows Site styles'));
await rightRail.getByRole('button', { name: 'Inspector', exact: true }).click();
await eventually(async () => assert.equal(await selectedTab(), 'inspect'));

step('select the hero, then its heading');
const h1 = frame.locator('h1').first();
const chipLabel = () => win.locator('.ov-chip .label').first().innerText();
await clickPreview(win, h1);
await eventually(async () => assert.equal(await chipLabel(), 'Split hero', 'the first click selects the hero section'));
assert.equal(await aiToggle.getAttribute('aria-pressed'), 'false', 'selecting on the canvas leaves the AI closed');
await win.waitForTimeout(400);
for (let i = 0; i < 3 && !/heading/i.test(await chipLabel()); i++) await clickPreview(win, h1);
await eventually(async () => assert.match(await chipLabel(), /heading/i, 'clicking through the code component selects its heading'));
await win.screenshot({ path: join(OUT, '04-selected-heading.png') });
assert.equal(await aiToggle.getAttribute('aria-pressed'), 'false', 'and so does selecting inside the selection');

/**
 * A project reopened in the harness's 1440px window shows the sidebar alone, the right panel waiting for the first pick
 * (#3765). Its shortcut shows it on the view it holds, which a pick would turn to the Inspector.
 */
const revealRightPanel = async () => {
  assert.equal(await win.locator('#editor-dock').isVisible(), false, 'the right panel waits for a pick');
  await win.keyboard.press(`${MOD}+Shift+Backslash`);
  await win.locator('#editor-dock').waitFor();
};

step('a view chosen in the project is the one it reopens on, and so is the AI column hidden');
const projectDir = (await win.evaluate(() => window.builder.project.snapshot())).dir;
await rightRail.getByRole('button', { name: 'Site styles', exact: true }).click();
await eventually(async () => assert.equal(await selectedTab(), 'styles'));
await eventually(() =>
  assert.deepEqual(
    (({ rightTab, aiOpen }) => ({ rightTab, aiOpen }))(JSON.parse(readFileSync(join(projectDir, '.siteorigin', 'workspace.json'), 'utf8'))),
    { rightTab: 'styles', aiOpen: false },
    'the view and the hidden AI are saved with the project'
  )
);
assert.ok((await win.evaluate(() => window.builder.projects.close())).ok, 'the project closes');
await win.waitForSelector('.welcome');
assert.ok((await win.evaluate((d) => window.builder.projects.open(d), projectDir)).ok, 'the project reopens');
await win.waitForSelector('.editor');
await revealRightPanel();
await eventually(async () => assert.equal(await selectedTab(), 'styles', 'the saved view is kept'));
await win.locator('#dock-panel-styles').waitFor();
assert.equal(await aiToggle.getAttribute('aria-pressed'), 'false', 'and the AI stays hidden');

step(
  'the view is read from the project on opening: a saved view is kept, an unknown one (the old AI and Project tabs too) opens the Inspector'
);
const workspaceFile = join(projectDir, '.siteorigin', 'workspace.json');
for (const [saved, opens] of [
  ['styles', 'styles'],
  ['project', 'inspect'],
  ['outline', 'inspect'],
  ['chat', 'inspect']
]) {
  assert.ok((await win.evaluate(() => window.builder.projects.close())).ok, 'the project closes');
  await win.waitForSelector('.welcome');
  writeFileSync(workspaceFile, JSON.stringify({ ...JSON.parse(readFileSync(workspaceFile, 'utf8')), rightTab: saved }));
  assert.ok((await win.evaluate((d) => window.builder.projects.open(d), projectDir)).ok, 'the project reopens');
  await win.waitForSelector('.editor');
  await revealRightPanel();
  await eventually(async () => assert.equal(await selectedTab(), opens, `a saved "${saved}" opens ${opens}`));
  await win.locator(`#dock-panel-${opens}`).waitFor();
}

step('a project whose workspace file holds null opens in the editor with its preview, and a new project opens after it');
assert.ok((await win.evaluate(() => window.builder.projects.close())).ok, 'the project closes');
await win.waitForSelector('.welcome');
// Read as no saved state, as a missing file is: since #1729 it threw once the open had answered, and the project closed again.
writeFileSync(workspaceFile, 'null');
assert.ok((await win.evaluate((d) => window.builder.projects.open(d), projectDir)).ok, 'the project opens');
await win.waitForSelector('.editor', { timeout: 60000 });
await win.frameLocator('.frame-box iframe').locator('h1').first().waitFor({ timeout: 90000 });
assert.equal((await win.evaluate(() => window.builder.project.snapshot()))?.dir, projectDir, 'and stays open');
assert.ok((await win.evaluate(() => window.builder.projects.close())).ok, 'the project closes');
await win.waitForSelector('.welcome');
await createProject(win, { name: 'Kloof Street Bakery', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });
assert.notEqual((await win.evaluate(() => window.builder.project.snapshot()))?.dir, projectDir, 'the new project is the one open');
step('a build run from the source keeps a trace of this launch in its own file, with each step of opening a project');
{
  const logs = join(WORK, 'userdata', 'logs');
  const traces = readdirSync(logs).filter((f) => /^trace-.*Z\.log$/.test(f));
  assert.equal(traces.length, 1, 'this one launch has one trace file');
  const traceFile = join(logs, traces[0]);
  const traced = readFileSync(traceFile, 'utf8');
  assert.equal(traced.match(/\[trace\] \+0ms trace: started$/gm)?.length, 1, 'the trace is this launch’s alone');
  assert.ok(traced.includes(`open: asked to open ${projectDir}`), 'the open is traced');
  assert.match(traced, /open: attached as .*, starting the preview/, 'so is the editor being given the project');
  assert.match(traced, /preview: server in .*: ready at http:\/\/127\.0\.0\.1:\d+/, 'and its preview server becoming ready');
  assert.match(
    traced,
    /editor canvas: outlined=false .*pending=false runtime=ready .* ready=true/,
    'and the first page being ready to edit'
  );
}
assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\nsmoke: passed');
