// Design capture for the Publish dialog's Web server destination: your own hosting, reached over SFTP or FTPS. Opt-in
// only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/web-server.mjs
//
// Drives the real (built) app against a local SFTP server made for the run (the unit tests' own,
// tests/unit/sftp-test-server.ts), so browsing its folders, the host key to accept, a refused password, a folder to make
// and the saved target are the panel's real states. Writes `{state}--{theme}.png`, cropped to the dialog. Every capture
// checks its state on screen after it settles and throws rather than writing a wrong image.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startSftpHost } from '../../unit/sftp-test-server.ts';
import { MOD, choosePublishDestination, createProject, eventually, launch, scratch, setDeveloperMode } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('web server capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'web-server');
mkdirSync(OUT, { recursive: true });
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const VIEW = { width: 1440, height: 1300 };
const PASSWORD = 'web-server-design-password';

const { WORK, cleanup } = scratch('design-web-server');
const sftp = await startSftpHost({ username: 'harbour', password: PASSWORD });
const { app, win, errors } = await launch(WORK, {}, { viewport: VIEW });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const dialog = win.getByRole('dialog', { name: 'Publish your website' });
const panel = dialog.getByTestId('web-server-host');

async function modalClip() {
  const box = await win.locator('.modal').boundingBox();
  const size = win.viewportSize();
  const x = Math.max(0, Math.floor(box.x - 16));
  const y = Math.max(0, Math.floor(box.y - 16));
  return {
    x,
    y,
    width: Math.min(size.width - x, Math.ceil(box.width + 32)),
    height: Math.min(size.height - y, Math.ceil(box.height + 32))
  };
}

/** Capture a state; `check` must be visible at the moment of capture, in each theme. */
async function shot(state, check, themes = BOTH, { reveal = false } = {}) {
  if (reveal)
    await win
      .locator(check)
      .first()
      .evaluate((el) => el.scrollIntoView({ block: 'center' }));
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await win.mouse.move(4, 4);
    await pause(300);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: await modalClip() });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}
const toTop = () => win.locator('.modal-body').evaluate((el) => (el.scrollTop = 0));
async function openDialog() {
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  await pause(400);
}
async function closeDialog() {
  await win.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
}
/** Wait for the text of `locator` to match `re`. */
const until = (locator, re, ms = 30000) =>
  eventually(async () => {
    if (!re.test(await locator.innerText())) throw new Error(`waiting for ${re}`);
  }, ms);

try {
  // ---- A cPanel-like account: public_html beside the mail and tmp folders ----
  const { writeFileSync } = await import('node:fs');
  mkdirSync(join(sftp.root, 'public_html'), { recursive: true });
  mkdirSync(join(sftp.root, 'mail'));
  mkdirSync(join(sftp.root, 'tmp'));
  writeFileSync(join(sftp.root, 'public_html', 'index.html'), '<h1>The old site</h1>');

  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });

  // ---- First opening, Web server chosen: the empty form, FTPS as cPanel hosting offers it ----
  await openDialog();
  await choosePublishDestination(dialog, 'Web server');
  await panel.waitFor();
  await pause(400);
  await toTop();
  await shot('rest', '.modal [data-testid="web-server-form"]');

  // ---- SFTP, signing in with a private key ----
  await panel.getByRole('radio', { name: 'SFTP' }).click();
  await panel.getByLabel('Server', { exact: true }).fill('harbourlane.example');
  await panel.getByLabel('User name').fill('harbour');
  await panel.getByRole('radio', { name: 'Private key' }).click();
  await pause(300);
  await shot('sftp-key', '.modal textarea.web-server-key', LIGHT, { reveal: true });
  await panel.getByRole('radio', { name: 'Password' }).click();

  // ---- Browse: the host key to accept, then the account's home with public_html suggested ----
  await panel.getByLabel('Server', { exact: true }).fill('127.0.0.1');
  await panel.getByLabel('Port').fill(String(sftp.port));
  await panel.locator('input[type="password"]').fill(PASSWORD);
  await panel.getByRole('button', { name: 'Browse…' }).click();
  const browser = panel.getByTestId('web-server-browser');
  await browser.getByTestId('web-server-fingerprint').waitFor({ timeout: 30000 });
  await pause(300);
  await shot('browse-trust', '.modal [data-testid="web-server-fingerprint"]', LIGHT, { reveal: true });
  await browser.getByRole('button', { name: 'Trust this server' }).click();
  await until(browser.getByTestId('web-server-folders'), /public_html\s*Suggested/);
  await pause(300);
  await shot('browse-list', '.modal [data-testid="web-server-folders"]', BOTH, { reveal: true });
  await browser
    .getByTestId('web-server-folders')
    .getByRole('button', { name: /public_html/ })
    .click();
  await until(browser.getByTestId('web-server-trail'), /Home \/ public_html/);
  await browser.getByRole('button', { name: 'Use public_html' }).click();
  await pause(300);

  // ---- Filled, then a refused password said under Test and connect ----
  await panel.getByRole('textbox', { name: 'Website address', exact: true }).fill('https://harbourlane.studio');
  await shot('filled', '.modal [data-testid="web-server-form"]', LIGHT, { reveal: true });
  await panel.locator('input[type="password"]').fill('not-the-password');
  await panel.getByRole('button', { name: 'Test and connect' }).click();
  await panel.getByTestId('web-server-refused').waitFor({ timeout: 30000 });
  await pause(300);
  await shot('test-failed', '.modal [data-testid="web-server-refused"]', LIGHT, { reveal: true });

  // ---- Connected: the folder already holds a website, the target saved ----
  await panel.locator('input[type="password"]').fill(PASSWORD);
  await panel.getByRole('button', { name: 'Test and connect' }).click();
  await dialog.getByTestId('publish-target').waitFor({ timeout: 30000 });
  await pause(600);
  await toTop();
  await shot('connected', '.modal [data-testid="publish-target"]', BOTH);

  // ---- Changing it: the saved server, and a folder typed that isn't there, offered to be made ----
  await dialog.getByRole('button', { name: 'Change where it publishes' }).click();
  await panel.getByRole('button', { name: 'Change', exact: true }).waitFor();
  await pause(300);
  await shot('saved-head', '.modal [data-testid="web-server-host"] .host-panel-head', LIGHT, { reveal: true });
  await panel.getByRole('button', { name: 'Change', exact: true }).click();
  await panel.getByLabel('Folder', { exact: true }).fill('public_html/new-site');
  await panel.getByRole('button', { name: 'Save changes' }).click();
  await panel.getByTestId('web-server-make-folder').waitFor({ timeout: 30000 });
  await pause(300);
  await shot('make-folder', '.modal [data-testid="web-server-make-folder"]', LIGHT, { reveal: true });
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  await pause(300);

  // ---- A site with a server: the Node.js app form, with cPanel's Setup Node.js App values ----
  await closeDialog();
  await setDeveloperMode(win, true);
  await openDialog();
  const modeSwitch = dialog.getByTestId('publish-mode');
  const openDest = dialog.getByRole('button', { name: 'Change where it publishes' });
  if (await openDest.count()) await openDest.click();
  await modeSwitch.getByRole('radio', { name: 'Site with server' }).click();
  await eventually(async () => {
    if ((await modeSwitch.getAttribute('data-mode')) !== 'full') throw new Error('not full yet');
  }, 60000);
  await choosePublishDestination(dialog, 'Web server');
  await panel.getByTestId('web-server-form').waitFor({ timeout: 30000 });
  await panel.getByLabel('App folder', { exact: true }).fill('apps/harbour-lane');
  await panel.getByRole('textbox', { name: 'Website address', exact: true }).fill('https://harbourlane.studio');
  await pause(400);
  await shot('full-site', '.modal [data-testid="web-server-app-setup-draft"]', LIGHT, { reveal: true });
  await closeDialog();
} finally {
  await app.close().catch(() => {});
  await sftp.close().catch(() => {});
  cleanup();
}

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`web server capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
