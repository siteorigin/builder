// Spacing handles on the canvas (#384): the Split hero's vertical padding dragged on the page snaps to a spacing
// style and shows as it moves, is saved as one edit on release and taken back by one Undo; Escape mid-drag puts
// the page back and saves nothing; and a drag while Phone is edited (and previewed) changes only Phone, in exact
// pixels with Alt held. A code component's part that declares its padding (the Call to action's panel, #4900) has
// padding handles and no others, and a drag saves one edit to the placement's styles for the part.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, openInspector, previewPoint, scratch, step } from './harness.mjs';

const { WORK, SHOTS: OUT, cleanup } = scratch('spacing-handles');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Spacing Studio', parentDir: join(WORK, 'sites'), starter: 'business' });
// The shipped hero is a code component. Canvas spacing handles edit a managed element's own styles.
await win.evaluate(async () => {
  const home = (await window.builder.project.snapshot()).state.site.homePageId;
  const made = await window.builder.project.apply(
    {
      operations: [
        {
          type: 'component.upsert',
          name: 'Editable spacing hero',
          properties: {},
          parts: { root: { nodeId: 'root', label: 'Section', styleControls: ['paddingBlock'] } },
          nodes: [
            { kind: 'element', id: 'root', tag: 'section', styles: { base: { paddingBlock: '96px' } }, children: ['heading'] },
            { kind: 'text', id: 'heading', tag: 'h1', text: 'Editable hero padding' }
          ]
        }
      ]
    },
    { label: 'Make spacing hero' }
  );
  if (!made.ok) throw new Error(made.error?.message);
  const placed = await window.builder.project.apply(
    {
      operations: [
        { type: 'node.insert', owner: { kind: 'page', id: home }, parentId: null, index: 0, definitionId: made.results[0].definitionId }
      ]
    },
    { label: 'Place spacing hero' }
  );
  if (!placed.ok) throw new Error(placed.error?.message);
});

const snap = () => win.evaluate(() => window.builder.project.snapshot());
const heroNode = (s) => {
  const page = s.state.pages[s.state.site.homePageId];
  return page.rootIds.map((id) => page.nodes[id]).find((n) => s.state.components[n.definitionId]?.name === 'Editable spacing hero');
};
const applied = (s) => s.history.entries.filter((e) => e.applied).map((e) => e.id);
/** The snapshot once a save has landed: the project's state shows a change a moment before its history does. */
const landed = (after, check) =>
  eventually(async () => {
    const s = await snap();
    assert.ok(s.revision > after.revision, 'the save has landed');
    check(s);
    return s;
  }, 15000);
const hero = frame.locator('section', { has: frame.locator('h1', { hasText: 'Editable hero padding' }) }).first();
const padding = () =>
  hero.evaluate((el) => [Number.parseFloat(getComputedStyle(el).paddingTop), Number.parseFloat(getComputedStyle(el).paddingBottom)]);
const previews = () => frame.locator('style[data-so-spacing]').count();
const handle = win.getByTestId('spacing-padding-top');
const hud = win.getByTestId('spacing-hud').and(win.getByRole('status'));
/** Screen pixels per page pixel: the frame is drawn scaled to fit the canvas. */
const zoom = async () => {
  const box = await win.locator('.frame-box iframe').boundingBox();
  const inner = await frame.locator('html').evaluate(() => innerWidth);
  return box.width / inner;
};
/** Press the top padding handle and move it so the padding would be `to` page pixels, in a few steps (or one). */
async function dragTopTo(to, steps = 4) {
  const b = await handle.boundingBox();
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  const [from] = await padding();
  const target = y + (to - from) * (await zoom());
  await win.mouse.move(x, y);
  await win.mouse.down();
  if (steps > 1) await win.mouse.move(x, (y + target) / 2, { steps });
  await win.mouse.move(x, target, { steps });
}

step('select the editable hero: its vertical padding gets handles on the page');
await win.locator('.rail [aria-label="Layers"]').click();
await win.locator('.list-item', { hasText: 'Editable spacing hero' }).first().click();
await openInspector(win);
// At laptop Fit sizes the handles would cover the neighbouring text, especially once the padding shrinks (#5922).
await win.locator('.toolbar .zoom-btn').click();
await win.getByRole('menuitemradio', { name: '75%' }).click();
await eventually(async () => assert.ok(Math.abs((await zoom()) - 0.75) < 0.001));
await hero.evaluate((el) => el.scrollIntoView({ block: 'center' }));
await handle.waitFor();
const handles = () =>
  win.locator('[data-testid^="spacing-"]:not([data-testid="spacing-hud"])').evaluateAll((els) => els.map((e) => e.dataset.testid).sort());
// The section offers Vertical padding only: no side padding or margin handles.
assert.deepEqual(await handles(), ['spacing-padding-bottom', 'spacing-padding-top']);
const before = await snap();
const original = heroNode(before).overrides ?? {};
const start = await padding();
assert.ok(start[0] > 40, `the hero starts with room above its content: ${start}`);

step('drag the top padding toward 25px: it snaps to Large (24px) on both sides as it moves, and nothing is saved yet');
await dragTopTo(25);
await eventually(async () => assert.match(await hud.innerText(), /Vertical padding\s*Large \(24px\)/));
await eventually(async () => assert.deepEqual(await padding(), [24, 24], 'the page shows the snapped padding while dragging'));
const held = await snap();
assert.equal(held.revision, before.revision, 'nothing is saved mid-drag');
assert.deepEqual(applied(held), applied(before), 'no history entry mid-drag');
await win.screenshot({ path: join(OUT, 'spacing-drag.png') });

step('release: one edit saves the spacing style for all sizes, and the page keeps showing it');
await win.mouse.up();
const saved = await landed(before, (s) => assert.deepEqual(heroNode(s).overrides?.root?.base?.paddingBlock, { token: 'space.lg' }));
assert.equal(applied(saved).length, applied(before).length + 1, 'one history entry');
assert.equal(saved.history.undoLabel, 'Set vertical padding for Editable spacing hero on Home');
assert.equal(saved.revision, before.revision + 1, 'one revision');
assert.deepEqual(
  heroNode(saved).overrides.root,
  { ...original.root, base: { ...original.root?.base, paddingBlock: { token: 'space.lg' } } },
  'only the padding changed'
);
// The preview rule goes once the site's own stylesheet shows the same padding.
await eventually(async () => assert.equal(await previews(), 0, 'the drag preview is handed over to the saved style'), 15000);
await eventually(async () => assert.deepEqual(await padding(), [24, 24], 'the saved style shows on its own'), 30000);
await eventually(async () => assert.equal(await hud.count(), 0, 'the active drag readout goes away'));

step('a release before the page has measured its spacing styles saves where it let go');
// The page's answers are held back in the editor for a moment, and the hero is picked again so its handles start
// with no measurements: the release always comes first.
await win.evaluate(() => {
  const held = new WeakSet();
  window.addEventListener(
    'message',
    (e) => {
      if (e.data?.type !== 'spaceMeasured' || held.has(e.data)) return;
      e.stopImmediatePropagation();
      held.add(e.data);
      setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data: e.data, origin: e.origin, source: e.source })), 1200);
    },
    true
  );
});
await win.locator('.list-item', { hasText: 'Logo strip' }).first().click();
await eventually(async () => assert.match(await win.locator('.ov-chip').first().innerText(), /Logo strip/));
await win.locator('.list-item', { hasText: 'Editable spacing hero' }).first().click();
await eventually(async () => assert.match(await win.locator('.ov-chip').first().innerText(), /Editable spacing hero/));
await handle.waitFor();
await dragTopTo(47, 1);
await win.mouse.up();
const quick = await landed(saved, (s) => assert.deepEqual(heroNode(s).overrides?.root?.base?.paddingBlock, { token: 'space.2xl' }));
assert.equal(applied(quick).length, applied(saved).length + 1, 'one more history entry');
assert.deepEqual(
  heroNode(quick).overrides.root,
  { ...heroNode(saved).overrides.root, base: { ...heroNode(saved).overrides.root.base, paddingBlock: { token: 'space.2xl' } } },
  'only the padding changed'
);
await eventually(async () => assert.equal(await previews(), 0), 15000);
assert.deepEqual(await padding(), [48, 48]);
await win.locator('[aria-label^="Undo"]').first().click();
const beforeEscape = await landed(quick, (s) => assert.deepEqual(heroNode(s).overrides?.root?.base?.paddingBlock, { token: 'space.lg' }));
await eventually(async () => assert.deepEqual(await padding(), [24, 24]), 15000);

step('Escape mid-drag puts the page back and saves nothing');
await dragTopTo(70);
await eventually(async () => assert.match(await hud.innerText(), /3XL \(72px\)/));
await eventually(async () => assert.deepEqual(await padding(), [72, 72]));
await win.keyboard.press('Escape');
// Still holding the mouse: Escape alone ends the drag.
await eventually(async () => assert.deepEqual(await padding(), [24, 24], 'the padding is back where it was'));
assert.equal(await previews(), 0, 'no preview is left on the page');
await win.mouse.move(0, 0);
await eventually(async () => assert.equal(await hud.count(), 0, 'the active drag readout goes away'));
await win.mouse.up();
await win.waitForTimeout(500);
const escaped = await snap();
assert.equal(escaped.revision, beforeEscape.revision, 'nothing is saved');
assert.deepEqual(applied(escaped), applied(beforeEscape), 'no history entry');
assert.deepEqual(await padding(), [24, 24], 'releasing after Escape saves nothing either');
assert.match(await win.locator('.ov-chip').first().innerText(), /Editable spacing hero/, 'Escape ended the drag, not the selection');

step('one Undo takes the drag back');
await win.locator('[aria-label^="Undo"]').first().click();
const undone = await landed(escaped, (s) => assert.deepEqual(heroNode(s).overrides ?? {}, original, 'the overrides are as they were'));
assert.deepEqual(applied(undone), applied(before), 'the history is where it started');
await eventually(async () => assert.deepEqual(await padding(), start, 'the page shows its original padding'), 15000);

step('a code component’s part that declares its padding (#4900): the Call to action’s panel has padding handles, and no others');
const ctaId = await win.evaluate(async () => {
  const s = (await window.builder.project.snapshot()).state;
  const p = s.pages[s.site.homePageId];
  return p.rootIds.find((id) => s.components[p.nodes[id].definitionId]?.componentId === 'cta.banner');
});
assert.ok(ctaId, 'the starter has a Call to action');
const panelOf = (s) => s.state.pages[s.state.site.homePageId].nodes[ctaId].overrides?.panel;
const panel = frame.locator(`[data-so-node="${ctaId}"] .so-part--panel`).first();
const panelPadding = () =>
  panel.evaluate((el) => [Number.parseFloat(getComputedStyle(el).paddingTop), Number.parseFloat(getComputedStyle(el).paddingBottom)]);
// Fit both side handles of the wide panel in the visible canvas.
await win.locator('.toolbar .zoom-btn').click();
await win.getByRole('menuitemradio', { name: /Fit to window/ }).click();
await win.locator('.toolbar .zoom-fit').waitFor();
await panel.evaluate((el) => el.scrollIntoView({ block: 'center' }));
// Alt-click the panel's own top padding, clear of its heading and rounded corners, at the canvas's actual scale.
const point = await previewPoint(win, panel, { x: await panel.evaluate((el) => el.clientWidth / 2), y: 16 });
await win.keyboard.down('Alt');
await win.mouse.click(point.x, point.y);
await win.keyboard.up('Alt');
await eventually(async () => assert.match(await win.locator('.ov-chip').first().innerText(), /Panel/));
await handle.waitFor({ timeout: 15000 });
// It declares Vertical and Side padding, and no size or margin: those four handles alone.
assert.deepEqual(await handles(), ['spacing-padding-bottom', 'spacing-padding-left', 'spacing-padding-right', 'spacing-padding-top']);
assert.equal(await win.locator('[data-testid^="layout-"]').count(), 0, 'no size, gap or column handles');
const panelBefore = await snap();
const panelStart = await panelPadding();
assert.ok(panelStart[0] > 40, `the panel starts with room above its copy: ${panelStart}`);

step('drag the panel’s top padding to Large: the page shows it as it moves, and a release saves one edit for the part');
{
  const b = await handle.boundingBox();
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  const target = y + (25 - panelStart[0]) * (await zoom());
  await win.mouse.move(x, y);
  await win.mouse.down();
  await win.mouse.move(x, (y + target) / 2, { steps: 4 });
  await win.mouse.move(x, target, { steps: 4 });
}
await eventually(async () => assert.match(await hud.innerText(), /Vertical padding\s*Large \(24px\)/));
await eventually(async () => assert.deepEqual(await panelPadding(), [24, 24], 'the page shows the snapped padding while dragging'));
assert.equal((await snap()).revision, panelBefore.revision, 'nothing is saved mid-drag');
await win.screenshot({ path: join(OUT, 'spacing-code-part.png') });
await win.mouse.up();
const panelSaved = await landed(panelBefore, (s) => assert.deepEqual(panelOf(s)?.base?.paddingBlock, { token: 'space.lg' }));
assert.equal(applied(panelSaved).length, applied(panelBefore).length + 1, 'one history entry');
assert.match(panelSaved.history.undoLabel, /^Set vertical padding for Panel/);
assert.deepEqual(panelOf(panelSaved), { base: { paddingBlock: { token: 'space.lg' } } }, 'only the panel’s padding is set');
await eventually(async () => assert.equal(await previews(), 0, 'the drag preview is handed over to the saved style'), 15000);
await eventually(async () => assert.deepEqual(await panelPadding(), [24, 24], 'the saved style shows on its own'), 30000);
await win.locator('[aria-label^="Undo"]').first().click();
await landed(panelSaved, (s) => assert.equal(panelOf(s), undefined));
await eventually(async () => assert.deepEqual(await panelPadding(), panelStart, 'the panel shows its own padding again'), 15000);
const heroRow = win.locator('.list-item', { hasText: 'Editable spacing hero' }).first();
if (!(await heroRow.isVisible())) await win.locator('.rail [aria-label="Layers"]').click();
await heroRow.click();
await eventually(async () => assert.match(await win.locator('.ov-chip').first().innerText(), /Editable spacing hero/));

step('editing Phone: the canvas shows Phone too, so its handles drag what that size saves');
await win.getByRole('button', { name: 'Style', exact: true }).last().click();
await win.getByRole('radiogroup', { name: 'Edit styles for' }).getByRole('radio', { name: 'Phone', exact: true }).click();

step('previewing Phone: an Alt drag writes exact pixels to the Phone override only');
await eventually(async () => assert.equal(await frame.locator('html').evaluate(() => innerWidth), 390));
// The page is longer at Phone, so the hero is brought back into view, and its handle follows it.
await hero.evaluate((el) => el.scrollIntoView({ block: 'center' }));
await handle.waitFor({ timeout: 15000 });
await eventually(async () => {
  const b = await handle.boundingBox();
  const f = await win.locator('.frame-box iframe').boundingBox();
  assert.ok(b && b.y > f.y && b.y < f.y + f.height, 'the handle is on screen');
});
const phoneStart = await padding();
await win.keyboard.down('Alt');
await dragTopTo(37);
await eventually(async () => assert.match(await hud.innerText(), /Vertical padding\s*37px/));
await eventually(async () => assert.deepEqual(await padding(), [37, 37]));
await win.mouse.up();
await win.keyboard.up('Alt');
await eventually(async () => assert.equal(heroNode(await snap()).overrides?.root?.phone?.paddingBlock, '37px'), 15000);
const phoneSaved = heroNode(await snap()).overrides.root;
assert.equal(phoneSaved.base?.paddingBlock, original.root?.base?.paddingBlock, 'All sizes is left alone');
assert.equal(phoneSaved.desktop?.paddingBlock, original.root?.desktop?.paddingBlock, 'Desktop is left alone');
await eventually(async () => assert.equal(await previews(), 0), 15000);
assert.deepEqual(await padding(), [37, 37], 'the phone padding shows');
assert.notDeepEqual(phoneStart, [37, 37], 'it was another size before');
await win.screenshot({ path: join(OUT, 'spacing-phone.png') });
await win.getByRole('radio', { name: 'Desktop', exact: true }).first().click();
await eventually(async () => assert.deepEqual(await padding(), start, 'desktop keeps its padding'), 15000);

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\nspacing-handles: ok');
