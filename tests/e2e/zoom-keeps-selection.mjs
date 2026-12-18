// Zooming keeps the selection in view (#6978): in Edit, a selection at the right edge of a page fitted to the canvas
// stays in sight when Zoom to 100% makes the page wider than the canvas, the canvas scrolling sideways only as far as
// shows it whole, and one near the foot of the frame stays in sight as the frame shows less of the page down it. One that
// still shows, one wider than the canvas that fills it, and one the author had scrolled out of sight leave the canvas
// where it was; and Preview is left to the author's own scrolling.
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
const outline = win.locator('.ov-box.ov-selected').first();
// The titles of the features' last card, at the page's right edge on a desktop, and of its first, at its left edge: a
// second click on one selects its card.
const rightTitle = frame.locator('.features__title', { hasText: 'Project delivery' });
const leftTitle = frame.locator('.features__title').first();
// The header's button selects the header itself, as wide as the page.
const headerButton = frame.locator('header a.so-header__cta');

/** The scale the page is drawn at. */
const scale = () => iframe.evaluate((el) => el.getBoundingClientRect().width / el.offsetWidth);
/** How far the canvas is scrolled sideways, and whether it can scroll sideways at all. */
const canvasAcross = () => scroller.evaluate((el) => ({ scrollLeft: el.scrollLeft, scrolls: el.scrollWidth > el.clientWidth + 1 }));
/** Where the selection's outline is drawn in the editor window, against the part of the page the canvas shows. */
async function selectionBox() {
  const box = await outline.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  });
  const view = await scroller.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const left = r.left + el.clientLeft;
    const top = r.top + el.clientTop;
    return { left, right: left + el.clientWidth, top, bottom: top + el.clientHeight };
  });
  const frameBox = await iframe.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  });
  // Down the page, what the frame shows of it, inside the canvas.
  const down = { top: Math.max(frameBox.top, view.top), bottom: Math.min(frameBox.bottom, view.bottom) };
  return { ...box, view: { left: view.left, right: view.right, ...down } };
}
const acrossShown = (b) => b.left >= b.view.left - 1 && b.right <= b.view.right + 1;
const downShown = (b) => b.top >= b.view.top - 1 && b.bottom <= b.view.bottom + 1;
/** Zoom by the canvas's own keys, from the editor, and wait for the page to be drawn at `to`. */
async function zoomKey(key, to) {
  await zoomLabel.focus();
  await win.keyboard.press(`${MOD}+Shift+${key}`);
  await eventually(async () => assert.ok(Math.abs((await scale()) - to) < 0.01, `drawn at ${to} (${await scale()})`));
  // Long enough for a reveal to land, and for one that should not happen to show itself.
  await win.waitForTimeout(800);
}
/** Zoom from the toolbar's Zoom menu, and wait for the page to be drawn at `to`. */
async function zoomMenu(name, to) {
  await zoomLabel.click();
  await win.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click();
  await eventually(async () => assert.ok(Math.abs((await scale()) - to) < 0.01, `drawn at ${to} (${await scale()})`));
  await win.waitForTimeout(800);
}
const toFit = async () => {
  await zoomLabel.focus();
  await win.keyboard.press(`${MOD}+Shift+Digit1`);
  await eventually(async () => assert.equal((await canvasAcross()).scrolls, false, 'Fit shows the page whole'));
  await win.waitForTimeout(400);
};
/**
 * Pick `locator` on the page, and wait for its outline. A first click selects the section it is in, a second the part
 * clicked: `part` clicks on until the outline is the part's own, narrower than the page.
 */
async function pick(locator, name, part = false) {
  await clickPreview(win, locator);
  await eventually(async () => assert.ok(await outline.isVisible(), `${name} is selected`));
  if (part)
    await eventually(async () => {
      await win.waitForTimeout(300);
      const b = await outline.boundingBox();
      if (b && b.width < 0.5 * (await iframe.boundingBox()).width) return;
      await clickPreview(win, locator);
      assert.fail(`${name} is selected on its own`);
    });
  await win.waitForTimeout(400);
}
const pageY = () => frame.locator('body').evaluate(() => scrollY);

step('fitted to the canvas, a card at the page’s right edge shows whole');
await toFit();
assert.ok((await scale()) < 0.95, `the page is fitted below 100% (${await scale()})`);
await pick(rightTitle, 'the card', true);
assert.ok(acrossShown(await selectionBox()), 'the card shows at Fit');

step('100% from the Zoom menu scrolls the canvas sideways only as far as shows it whole');
const yBefore = await pageY();
await zoomMenu('100%', 1);
assert.equal((await canvasAcross()).scrolls, true, 'at 100% the page is wider than the canvas');
await eventually(async () => {
  const b = await selectionBox();
  assert.ok(acrossShown(b), `the card is still in view at 100% (${JSON.stringify(b)})`);
  // Only as far as needed: its right edge near the canvas's, not the page scrolled to its end.
  assert.ok(b.view.right - b.right <= 40, `the canvas moved no further than shows it (${JSON.stringify(b)})`);
});
assert.equal(await pageY(), yBefore, 'the page, still showing it down the frame, is not scrolled');

step('one near the foot of the frame stays in sight as the frame shows less of the page');
await toFit();
// The selection near the foot of the frame at Fit, whole: zoomed in, the frame shows less of the page down it.
await eventually(async () => {
  await win.waitForTimeout(300);
  const b = await selectionBox();
  const by = Math.round((b.bottom - (b.view.bottom - 40)) / (await scale()));
  if (Math.abs(by) > 20) {
    // As the author scrolls it: the wheel over the page.
    const f = await iframe.boundingBox();
    await win.mouse.move(f.x + f.width / 3, f.y + f.height / 2);
    await win.mouse.wheel(0, by);
  }
  assert.ok(downShown(b) && Math.abs(by) <= 20, `the card shows whole at the foot of the frame at Fit (${JSON.stringify(b)})`);
});
await zoomKey('Digit0', 1);
await eventually(async () => {
  const b = await selectionBox();
  assert.ok(downShown(b), `the card is in sight down the frame at 100% (${JSON.stringify(b)})`);
  assert.ok(acrossShown(b), `and across it (${JSON.stringify(b)})`);
  // Only as far as needed: its foot near the frame's, not centred.
  assert.ok(b.view.bottom - b.bottom <= 40, `the page moved no further than shows it (${JSON.stringify(b)})`);
});

step('one that still shows at the new scale leaves the canvas where it was');
await toFit();
await pick(leftTitle, 'the first card', true);
assert.ok(acrossShown(await selectionBox()) && downShown(await selectionBox()), 'the first card shows at Fit');
const leftY = await pageY();
await zoomKey('Digit0', 1);
{
  const b = await selectionBox();
  assert.ok(acrossShown(b) && downShown(b), `the first card still shows at 100% (${JSON.stringify(b)})`);
}
assert.equal((await canvasAcross()).scrollLeft, 0, 'the canvas stays at the page’s start');
assert.equal(await pageY(), leftY, 'the page stays where it was');

step('one wider than the canvas that fills it leaves the canvas where it was');
await pick(headerButton, 'the header');
await scroller.evaluate((el) => (el.scrollLeft = Math.round((el.scrollWidth - el.clientWidth) / 2)));
await win.waitForTimeout(400);
const middle = (await canvasAcross()).scrollLeft;
assert.ok(middle > 0, 'the canvas is scrolled into the page');
const spans = (b) => b.left <= b.view.left && b.right >= b.view.right;
assert.ok(spans(await selectionBox()), 'the header spans the canvas');
await zoomKey('Digit9', 1.25);
assert.equal((await canvasAcross()).scrollLeft, middle, 'a selection that fills the canvas does not move it');
assert.ok(spans(await selectionBox()), 'and still spans it');

step('one the author scrolled out of sight stays out of sight');
await zoomKey('Digit0', 1);
await pick(rightTitle, 'the card', true);
await scroller.evaluate((el) => (el.scrollLeft = 0));
await win.waitForTimeout(400);
assert.ok(!acrossShown(await selectionBox()), 'the card is scrolled out of sight');
// Showing too little of itself to work on, its toolbar offers to show it again.
await eventually(async () => assert.ok(await win.getByRole('button', { name: 'Show on the page' }).isVisible(), 'Show is offered'));
await zoomKey('Digit9', 1.25);
assert.equal((await canvasAcross()).scrollLeft, 0, 'the canvas stays where the author scrolled it');

step('Preview is left to the author’s own scrolling');
await toFit();
await pick(rightTitle, 'the card', true);
const preview = win.locator('button[role="radio"][aria-label="Preview"]');
await preview.click();
await eventually(async () => assert.equal(await preview.getAttribute('aria-checked'), 'true'));
await win.waitForTimeout(400);
const previewY = await pageY();
await zoomKey('Digit0', 1);
assert.equal((await canvasAcross()).scrollLeft, 0, 'Preview does not scroll the canvas to the selection');
assert.equal(await pageY(), previewY, 'nor the page');

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\nzoom-keeps-selection: passed');
