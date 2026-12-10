// Side padding on a button as wide as what it holds (the Split hero's Primary button: a link sized fit-content in a
// wrapping flex row, packed at its start): the box grows with its padding, its left edge held, so the right padding's
// grip goes with the button's own right edge. Dragged out, the grip follows the pointer and the padding grows; dragged
// in, it follows and the padding shrinks; a release saves the side padding the page showed.
//
// Runs on the committed Foundation; SO_DEV_PACKS (a folder of development themes, such as a builder-themes checkout's
// dist/packs) runs it on a Foundation built there instead.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, SHOTS: OUT, cleanup } = scratch('padding-follow');
const dev = process.env.SO_DEV_PACKS;
const { app, win, errors } = await launch(WORK, dev ? { SITEORIGIN_DEV_PACKS: dev, SITEORIGIN_ALLOW_DEV_PACKS: '1' } : {});

try {
  const frame = await createProject(win, { name: 'Padding Studio', parentDir: join(WORK, 'sites'), starter: 'business' });
  const snap = () => win.evaluate(() => window.builder.project.snapshot());
  const heroId = await win.evaluate(async () => {
    const s = (await window.builder.project.snapshot()).state;
    const p = s.pages[s.site.homePageId];
    return p.rootIds.find((id) => s.components[p.nodes[id].definitionId]?.componentId === 'hero.split');
  });
  assert.ok(heroId, 'the starter has a Split hero');
  const actionOf = (s) => s.state.pages[s.state.site.homePageId].nodes[heroId].overrides?.action;
  const section = frame.locator(`[data-so-node="${heroId}"] section.hero`).first();
  const button = section.locator('.so-part--action').first();
  const grip = win.getByTestId('spacing-padding-right');
  const box = () =>
    button.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return { width: r.width, right: r.right, padding: Number.parseFloat(s.paddingRight), left: r.left };
    });
  const zoom = async () => {
    const b = await win.locator('.frame-box iframe').boundingBox();
    return b.width / (await frame.locator('html').evaluate(() => innerWidth));
  };
  const centre = async () => {
    const b = await grip.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };

  step('the Primary button: a link as wide as its label, in a wrapping row with room beside it');
  await section.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  const layout = await button.evaluate((el) => {
    const p = getComputedStyle(el.parentElement);
    return {
      display: p.display,
      wrap: p.flexWrap,
      room: el.parentElement.getBoundingClientRect().width - el.getBoundingClientRect().width
    };
  });
  assert.equal(layout.display, 'flex');
  assert.equal(layout.wrap, 'wrap');
  assert.ok(layout.room > 100, `room beside it: ${layout.room}`);
  await win.locator('.rail [aria-label="Layers"]').click();
  const tree = win.locator('[role="tree"][aria-label="Layers"]');
  const row = tree.locator('.list-item', { hasText: 'Split hero' }).first();
  await row.click();
  const part = tree
    .locator('.layer-part')
    .filter({ hasText: /^\s*Primary button\s*$/ })
    .first();
  if (!(await part.isVisible())) await row.locator('.tree-toggle').click();
  await part.click();
  await eventually(async () => assert.match(await win.locator('.ov-chip').first().innerText(), /Primary button/));
  await grip.waitFor({ timeout: 15000 });
  const before = await snap();
  const start = await box();

  /** Hold Alt (exact pixels) and drag the right padding's grip `dx` screen pixels, in steps; where it goes each time. */
  const drag = async (dir) => {
    const z = await zoom();
    const at = await centre();
    await win.keyboard.down('Alt');
    await win.mouse.move(at.x, at.y);
    await win.mouse.down();
    const seen = [];
    for (const dx of [6, 12, 20]) {
      await win.mouse.move(at.x + dir * dx, at.y, { steps: 3 });
      await eventually(async () => {
        const now = await centre();
        const b = await box();
        // The grip goes with the pointer, and the button's right edge with it.
        assert.ok(Math.abs(now.x - (at.x + dir * dx)) <= 2, `grip at ${now.x - at.x}, pointer at ${dir * dx}`);
        assert.ok(Math.abs((b.right - start.right) * z - dir * dx) <= 2, `edge at ${(b.right - start.right) * z}, pointer at ${dir * dx}`);
        seen.push(b.padding);
      });
    }
    return seen;
  };

  step('dragged out, the grip and the button’s edge follow the pointer, and its side padding grows');
  const out = await drag(1);
  assert.ok(
    out.every((p, i) => p > (i ? out[i - 1] : start.padding)),
    `padding grows: ${start.padding} → ${out}`
  );
  await win.screenshot({ path: join(OUT, 'padding-follow-out.png') });
  await win.keyboard.press('Escape');
  await win.mouse.up();
  await win.keyboard.up('Alt');
  await eventually(async () => assert.equal((await box()).padding, start.padding, 'Escape puts it back'));

  step('dragged in, they follow it back, and the padding shrinks');
  const back = await drag(-1);
  assert.ok(
    back.every((p, i) => p < (i ? back[i - 1] : start.padding)),
    `padding shrinks: ${start.padding} → ${back}`
  );
  await win.keyboard.press('Escape');
  await win.mouse.up();
  await win.keyboard.up('Alt');
  await eventually(async () => assert.equal((await box()).padding, start.padding));

  step('a release saves the side padding the page showed, as one edit');
  const shown = (await drag(1)).at(-1);
  await win.mouse.up();
  await win.keyboard.up('Alt');
  const saved = await eventually(async () => {
    const s = await snap();
    assert.ok(s.revision > before.revision, 'the save has landed');
    assert.equal(actionOf(s)?.base?.paddingInline, `${Math.round(shown)}px`);
    return s;
  }, 15000);
  assert.equal(
    saved.history.entries.filter((e) => e.applied).length,
    before.history.entries.filter((e) => e.applied).length + 1,
    'one history entry'
  );
  await eventually(async () => assert.equal(Math.round((await box()).padding), Math.round(shown), 'the saved padding shows'), 15000);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\npadding-follow: ok');
} finally {
  await app.close().catch(() => undefined);
  cleanup();
}
