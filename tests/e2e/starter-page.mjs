// A new project's home page on the canvas while its website tools are set up and its preview starts (#3832): the
// starter's page, pictured by the app before its preview can run, stands in where the page will be, takes nothing the
// pointer does, and the live page takes its place without the outline or a blank frame between them and without
// anything on the first screen moving. A Blank project keeps the outline.
//
//   npm run build && node tests/e2e/starter-page.mjs
//
// The live page's own requests are held in the editor's window (the hidden window that pictures pages is not), so the
// starter's page holds still until the script lets the page load.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { launch } from './harness.mjs';

const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-e2e-starter-page-')));
const FULL = { width: 1440, height: 900 };
const { app, win, errors } = await launch(WORK);
const pause = (ms) => win.waitForTimeout(ms);
const PREVIEW = /^https?:\/\/(127\.0\.0\.1|localhost|[^/]+\.localhost):\d+\//;
let releasePage = () => undefined;
const holdPages = async () => {
  const gate = new Promise((r) => (releasePage = r));
  await win.route(PREVIEW, async (route) => {
    await gate;
    await route.continue().catch(() => undefined);
  });
};
/** How far apart two pictures are: the mean difference of their pixels, 0 to 1. */
const apart = async (a, b) => {
  const [x, y] = await Promise.all([a, b].map((i) => sharp(i).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  if (x.info.width !== y.info.width || x.info.height !== y.info.height) return 1;
  let sum = 0;
  for (let i = 0; i < x.data.length; i++) sum += Math.abs(x.data[i] - y.data[i]);
  return sum / x.data.length / 255;
};
/** The share of a picture that is plain white. */
const blank = async (i) => {
  const { data, info } = await sharp(i).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let white = 0;
  for (let p = 0; p < data.length; p += info.channels) if (data[p] > 250 && data[p + 1] > 250 && data[p + 2] > 250) white++;
  return white / (data.length / info.channels);
};
const flags = () =>
  win.evaluate(() => ({
    skeleton: !!document.querySelector('[data-testid="canvas-skeleton"]'),
    kept: !!document.querySelector('[data-testid="kept-page"]'),
    ready: !!document.querySelector('main.canvas[data-frame="ready"]')
  }));

try {
  await win.setViewportSize(FULL);
  await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });

  // ---- A Business project: its home page stands in from the editor showing ----
  await holdPages();
  const created = Date.now();
  const res = await win.evaluate((o) => window.builder.projects.create(o), {
    name: 'Harbour Lane Studio',
    parentDir: join(WORK, 'sites'),
    starter: 'business',
    sampleImages: true
  });
  assert.equal(res.ok, true, `creating the project failed: ${res.message}`);
  await win.locator('main.canvas').waitFor({ timeout: 60000 });
  const editorAt = Date.now();
  const kept = win.locator('[data-testid="kept-page"]');
  await kept.waitFor({ timeout: 30000 });
  const shownAt = Date.now();
  const status = await win.locator('.status-bar .preview-status').innerText();
  const runtime = await win.evaluate(() => window.builder.project.snapshot().then((s) => s.runtime.state));
  console.log(
    `editor ${editorAt - created} ms after Create; the starter's page ${shownAt - editorAt} ms after that, the preview ${runtime} ("${status.trim()}")`
  );
  assert.equal(await win.locator('[data-testid="canvas-skeleton"]').count(), 0, 'the outline is drawn beside the starter’s page');
  assert.ok(await win.locator('.frame-wrap[inert]').count(), 'the frame under the starter’s page can be reached');
  assert.equal(
    await win.locator('[data-testid="preview-preparing"], [data-testid="preview-starting"]').count(),
    0,
    'a setup card covers the starter’s page'
  );
  assert.match(status, /Setting up website tools|Starting preview|Opening page/, 'the status bar does not say the preview is on its way');
  const frameBox = await win.locator('.frame-box').first().boundingBox();
  const keptBox = await kept.boundingBox();
  assert.ok(
    ['x', 'y', 'width', 'height'].every((k) => Math.abs(keptBox[k] - frameBox[k]) < 0.5),
    `the starter’s page (${JSON.stringify(keptBox)}) is not where the frame is (${JSON.stringify(frameBox)})`
  );
  // Nothing on it can be picked or hovered.
  await win.mouse.move(frameBox.x + frameBox.width / 2, frameBox.y + 140);
  await pause(200);
  await win.mouse.click(frameBox.x + frameBox.width / 2, frameBox.y + 140);
  await pause(200);
  assert.equal(await win.locator('.ov-hover, .ov-selected').count(), 0, 'the starter’s page took a hover or a selection');
  await win.mouse.move(FULL.width - 4, FULL.height - 4);
  const clip = {
    x: Math.round(frameBox.x),
    y: Math.round(frameBox.y),
    width: Math.floor(frameBox.width),
    height: Math.floor(frameBox.height)
  };
  await pause(300);
  const before = await win.screenshot({ clip });
  // The live page waits for the preview, then for the script.
  await win.locator('.frame-box iframe').first().waitFor({ state: 'attached', timeout: 120000 });
  assert.ok(await kept.count(), 'the starter’s page went before the live page could load');
  // ---- The live page takes its place ----
  releasePage();
  await win.unroute(PREVIEW);
  const handoff = [];
  let live = null;
  for (const t0 = Date.now(); Date.now() - t0 < 30000;) {
    const image = await win.screenshot({ clip });
    handoff.push({ image, ...(await flags()) });
    if (!live && handoff.at(-1).ready && !handoff.at(-1).kept) live = await win.screenshot({ clip });
    if (handoff.at(-1).ready && handoff.filter((f) => f.ready).length > 6) break;
  }
  assert.ok(
    handoff.some((f) => f.ready),
    'the page never came up after the starter’s page'
  );
  assert.ok(!handoff.some((f) => f.skeleton), 'the outline flashed between the starter’s page and the page');
  assert.ok(!handoff.some((f) => f.kept && f.ready), 'the canvas said its frame was ready while the starter’s page still covered it');
  const keptBlank = await blank(before);
  for (const [i, f] of handoff.entries())
    assert.ok((await blank(f.image)) < Math.max(0.97, keptBlank + 0.1), `frame ${i} of the handoff is blank`);
  assert.ok(live, 'the starter’s page never gave way to the page');
  const moved = await apart(before, live);
  console.log(`handoff: ${handoff.length} frames, the page ${(moved * 100).toFixed(2)}% from the starter’s picture`);
  assert.ok(moved < 0.04, `the page that took the starter’s page’s place differs from it by ${(moved * 100).toFixed(1)}%`);
  // The canvas says the page has settled a moment after it shows: the starter's page has done its part then.
  const standing = () => win.evaluate(() => window.builder.project.snapshot().then((s) => s.starterPage ?? null));
  for (const end = Date.now() + 10000; (await standing()) && Date.now() < end;) await pause(250);
  assert.equal(await standing(), null, 'the starter’s page still stands in once the page has settled');

  // ---- Another Business project: pictured ahead, in the frame the canvas showed the last page in ----
  await holdPages();
  const again = Date.now();
  const res2 = await win.evaluate((o) => window.builder.projects.create(o), {
    name: 'Second Studio',
    parentDir: join(WORK, 'sites'),
    starter: 'business',
    sampleImages: false
  });
  assert.equal(res2.ok, true, `creating the second project failed: ${res2.message}`);
  await win.locator('main.canvas').waitFor({ timeout: 60000 });
  const editor2 = Date.now();
  await kept.waitFor({ timeout: 30000 });
  console.log(`second project: editor ${editor2 - again} ms after Create; the starter's page ${Date.now() - editor2} ms after that`);
  releasePage();
  await win.unroute(PREVIEW);
  await win.locator('main.canvas[data-frame="ready"]').waitFor({ timeout: 120000 });

  // ---- A Blank project keeps the outline ----
  await holdPages();
  const blankRes = await win.evaluate((o) => window.builder.projects.create(o), {
    name: 'Empty Studio',
    parentDir: join(WORK, 'sites'),
    starter: 'blank',
    sampleImages: false
  });
  assert.equal(blankRes.ok, true, `creating the blank project failed: ${blankRes.message}`);
  await win.locator('main.canvas').waitFor({ timeout: 60000 });
  assert.equal(
    await win.evaluate(() => window.builder.project.snapshot().then((s) => s.starterPage ?? null)),
    null,
    'a Blank project has a starter’s page standing in'
  );
  await pause(2000);
  assert.equal(await kept.count(), 0, 'a Blank project shows a picture in the outline’s place');
  releasePage();
  await win.unroute(PREVIEW);
  assert.deepEqual(
    errors.filter((e) => !/ResizeObserver/.test(e)),
    [],
    'the editor reported errors'
  );
  console.log('starter page: ok');
} finally {
  await app.close().catch(() => undefined);
  rmSync(WORK, { recursive: true, force: true });
}
