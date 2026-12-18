// Zooming keeps the selection in view (#6978): in Edit, a selection at the right edge of a page fitted to the canvas
// stays in sight when Zoom to 100% makes the page wider than the canvas, the canvas scrolling sideways only as far as
// shows it whole; one that still shows at the new scale, one wider than the canvas that fills it, and one the author had
// scrolled out of sight leave the canvas where it was; and Preview is left to the author's own scrolling.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, clickPreview, createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('zoom-keeps-selection');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, {
  name: 'Harbour Lane Studio',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: false
});

const scroller = win.locator('.canvas-scroll');
const iframe = win.locator('.frame-box iframe');
const zoomLabel = win.locator('.toolbar .zoom-btn');
const cta = frame.locator('header a.so-header__cta');
const heading = frame.locator('h1').first();
const header = frame.locator('header').first();

/** The scale the page is drawn at. */
const scale = () => iframe.evaluate((el) => el.getBoundingClientRect().width / el.offsetWidth);
/** How far the canvas is scrolled sideways, and whether it can scroll sideways at all. */
const canvasAcross = () => scroller.evaluate((el) => ({ scrollLeft: el.scrollLeft, scrolls: el.scrollWidth > el.clientWidth + 1 }));
/** Where `locator` shows across, in the editor window, against the part of it the canvas shows. */
async function across(locator) {
  const box = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right };
  });
  const f = await iframe.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, scale: r.width / el.offsetWidth };
  });
  const view = await scroller.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left + el.clientLeft, right: r.left + el.clientLeft + el.clientWidth };
  });
  return { left: f.left + box.left * f.scale, right: f.left + box.right * f.scale, view };
}
const inView = (a) => a.left >= a.view.left - 1 && a.right <= a.view.right + 1;
/** Zoom by the canvas's own keys, from the editor, and wait for the page to be drawn at `to`. */
async function zoomKey(key, to) {
  await zoomLabel.focus();
  await win.keyboard.press(`${MOD}+Shift+${key}`);
  await eventually(async () => assert.ok(Math.abs((await scale()) - to) < 0.01, `drawn at ${to} (${await scale()})`));
  // Long enough for a sideways reveal to land, and for one that should not happen to show itself.
  await win.waitForTimeout(600);
}
const toFit = async () => {
  await zoomLabel.focus();
  await win.keyboard.press(`${MOD}+Shift+Digit1`);
  await eventually(async () => assert.equal((await canvasAcross()).scrolls, false, 'Fit shows the page whole'));
  await win.waitForTimeout(300);
};
const selected = (name) =>
  eventually(async () => assert.ok(await win.locator(`.ov-chip[role="toolbar"]`).first().isVisible(), `${name} is selected`));

step('fitted to the canvas, the header’s button at the right edge shows whole');
await toFit();
assert.ok((await scale()) < 0.95, `the page is fitted below 100% (${await scale()})`);
await clickPreview(win, cta);
await selected('the header button');
assert.ok(inView(await across(cta)), 'the button shows at Fit');

step('Zoom to 100% scrolls the canvas sideways only as far as shows the button whole');
await zoomKey('Digit0', 1);
assert.equal((await canvasAcross()).scrolls, true, 'at 100% the page is wider than the canvas');
await eventually(async () => {
  const a = await across(cta);
  assert.ok(inView(a), `the button is still in view at 100% (${JSON.stringify(a)})`);
  // Only as far as needed: its right edge near the canvas's, not the page centred or scrolled to its end.
  assert.ok(a.view.right - a.right <= 40, `the canvas moved no further than shows it (${JSON.stringify(a)})`);
});

step('one that still shows at the new scale leaves the canvas where it was');
await toFit();
await clickPreview(win, heading);
await selected('the heading');
await zoomKey('Digit0', 1);
assert.equal((await canvasAcross()).scrollLeft, 0, 'the canvas stays at the page’s start');
assert.ok(inView(await across(heading)) || (await across(heading)).left >= (await across(heading)).view.left - 1, 'the heading shows');

step('one wider than the canvas that fills it leaves the canvas where it was');
await clickPreview(win, header, { position: { x: 4, y: 4 } });
await selected('the header');
await scroller.evaluate((el) => (el.scrollLeft = Math.round((el.scrollWidth - el.clientWidth) / 2)));
await win.waitForTimeout(300);
const middle = (await canvasAcross()).scrollLeft;
assert.ok(middle > 0, 'the canvas is scrolled into the page');
await zoomKey('Digit9', 1.25);
assert.equal((await canvasAcross()).scrollLeft, middle, 'a selection that fills the canvas does not move it');

step('one the author scrolled out of sight stays out of sight');
await zoomKey('Digit0', 1);
await clickPreview(win, cta);
await selected('the header button');
await scroller.evaluate((el) => (el.scrollLeft = 0));
await win.waitForTimeout(300);
assert.ok(!inView(await across(cta)), 'the button is scrolled out of sight');
await zoomKey('Digit9', 1.25);
assert.equal((await canvasAcross()).scrollLeft, 0, 'the canvas stays where the author scrolled it');

step('Preview is left to the author’s own scrolling');
await toFit();
await clickPreview(win, cta);
await selected('the header button');
await win.locator('button[role="radio"][aria-label="Preview"]').click();
await eventually(async () =>
  assert.equal(await win.locator('button[role="radio"][aria-label="Preview"]').getAttribute('aria-checked'), 'true')
);
await zoomKey('Digit0', 1);
assert.equal((await canvasAcross()).scrollLeft, 0, 'Preview does not scroll to the selection');

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\nzoom-keeps-selection: passed');
