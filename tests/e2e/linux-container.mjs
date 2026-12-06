// Linux smoke test: run inside a Linux container with Xvfb. Creates and previews a project with the packaged app. The
// app is checked for its fuses and started as it ships; the project is made in a copy with Node's inspector allowed,
// which Playwright attaches through (packaged-app.mjs, #3871).
import { _electron as electron } from 'playwright';
import { rmSync } from 'node:fs';
import { assertHardened, inspectableCopy, startShipped } from './packaged-app.mjs';
const WORK = '/tmp/so-linux';
rmSync(WORK, { recursive: true, force: true });
// SITEORIGIN_HEADLESS: the shipped app is started by path, where it does not see Playwright's loader (#494).
const env = {
  HOME: '/tmp',
  PATH: '/usr/bin:/bin',
  DISPLAY: process.env.DISPLAY,
  SITEORIGIN_USER_DATA: `${WORK}/u`,
  SITEORIGIN_HEADLESS: '1'
};
await assertHardened(process.env.APP_BIN);
await startShipped(process.env.APP_BIN, { args: ['--no-sandbox'], env: { ...env, SITEORIGIN_USER_DATA: `${WORK}/u-shipped` } });
const app = await electron.launch({
  executablePath: await inspectableCopy(process.env.APP_BIN, `${WORK}/app`),
  args: ['--no-sandbox'],
  env
});
const win = await app.firstWindow();
await win.waitForSelector('.welcome');
const t0 = Date.now();
const r = await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Linux Test', parentDir: dir, starter: 'business', sampleImages: true }),
  `${WORK}/s`
);
console.log('create', JSON.stringify(r), Date.now() - t0, 'ms');
const frame = await (await win.waitForSelector('.frame-box iframe', { timeout: 120000 })).contentFrame();
await frame.waitForSelector('h1', { timeout: 120000 });
console.log('preview h1:', await frame.innerText('h1'));
await win.screenshot({ path: '/out/linux-editor.png' });
await app.close();
