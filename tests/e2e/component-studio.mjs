// Component Studio (#367), against the real app: a project component that no page places opens from Insert > Your
// components in the canvas, shown on its own by the editor's isolated preview. Its variant options, sample content
// and width change what the preview shows without changing the project; a click picks the design's own part, whose
// style is edited there (with Undo and Redo); Done goes back to the page; and the Command menu opens it again. There
// its placement role (#661) is chosen with Undo and Redo, and Insert then puts it inside a section, where the
// Inspector calls the placement a component. With nothing selected in the studio, its overview (#3462) lists where
// it is used, switches the preview's variant, and goes to the placement. A design's default table is edited there
// with the table editor (#3452): the preview shows the new cell, and Undo restores it. A placed Table block's table is
// exposed as a property of its design (#3455), edited from the placement, and taken back by Undo.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, defKey, eventually, launch, MOD, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('component-studio');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Studio Hall', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });

const snapshot = () => win.evaluate(async () => window.builder.project.snapshot());
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r.results;
    },
    [operations, label]
  );
const panel = win.locator('.side-panel-view:not([hidden])');
const band = win.locator('.mode-band');
const iframe = win.locator('.frame-box iframe');
const framePath = async () => new URL((await iframe.getAttribute('src')) ?? 'about:blank').pathname;
const openRail = async (name) => {
  if ((await win.locator(`.rail [aria-label="${name}"]`).getAttribute('aria-pressed')) !== 'true')
    await win.locator(`.rail [aria-label="${name}"]`).click();
};
/**
 * Click an element of the preview where it is on screen. The canvas scales the frame to fit, which Playwright's own
 * coordinates inside a frame do not follow: the point is worked out from the frame's box and the element's own.
 */
const clickInFrame = async (el) => {
  const outer = await iframe.boundingBox();
  const inner = await el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, vw: node.ownerDocument.defaultView.innerWidth };
  });
  const z = outer.width / inner.vw;
  await win.mouse.click(outer.x + (inner.x + Math.min(20, inner.width / 2)) * z, outer.y + (inner.y + inner.height / 2) * z);
};

step('a project component that no page places');
const pageId = (await snapshot()).state.site.homePageId;
const owner = { kind: 'page', id: pageId };
const [{ definitionId: defId }] = await apply(
  [
    {
      type: 'component.upsert',
      name: 'Studio grid',
      properties: { heading: { type: 'string', label: 'Heading', default: 'Featured work' } },
      parts: { heading: { nodeId: 'heading', label: 'Heading', styleControls: ['textAlign'] } },
      variantAxes: {
        layout: {
          label: 'Layout',
          default: 'standard',
          options: {
            standard: { label: 'Standard' },
            spacious: { label: 'Spacious', styles: { root: { base: { gap: '32px' } } } },
            compact: { label: 'Compact', styles: { root: { base: { gap: '4px' } } } }
          }
        }
      },
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['heading'] },
        { kind: 'text', id: 'heading', tag: 'h2', text: { $prop: 'heading' } }
      ]
    }
  ],
  'Make a project component'
);
const baseline = await snapshot();
const def = baseline.state.components[defId];
assert.equal(def.owner, 'project', 'the component is the project’s own');
const placements = Object.values(baseline.state.pages)
  .flatMap((p) => Object.values(p.nodes))
  .filter((n) => n.kind === 'instance' && n.definitionId === defId);
assert.equal(placements.length, 0, 'no page places it');
const root = def.tree.rootIds[0];
const headingNode = def.parts.heading.nodeId;
const [axis, axisDef] = Object.entries(def.variantAxes).find(([id]) => id === 'layout') ?? Object.entries(def.variantAxes)[0];
const option = Object.keys(axisDef.options).find((o) => o !== axisDef.default);
assert.ok(option, 'the component has a second option to try');
const inStudio = (sel) => frame.locator(`[data-so-ctx="preview:${defId}|preview"]${sel}`);

step('it opens in Component Studio from Insert → Your components');
await win.getByRole('button', { name: 'Insert', exact: true }).click();
await panel.locator('.insert-group[data-kind="component"]').waitFor();
await panel.getByRole('button', { name: `Manage ${def.name}`, exact: true }).click();
await win
  .getByRole('menu')
  .getByRole('menuitem', { name: /Open in Component Studio/ })
  .click();
await band.filter({ hasText: `${def.name} in Component Studio` }).waitFor();
await inStudio(`[data-so-node="${root}"]`).first().waitFor({ timeout: 60000 });
assert.match(await framePath(), /^\/__siteorigin\/component\/[a-z0-9]+\/$/, 'the canvas shows the isolated preview');
await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 30000 });
const startingText = await frame.locator('body').innerText();

step('variant options and sample content change only the preview');
await band.locator(`[data-studio-axis="${axis}"]`).selectOption(option);
await frame
  .locator(`.so-${defKey(defId)}--${axis}-${option}`)
  .first()
  .waitFor({ timeout: 30000 });
const sample = band.locator('[data-studio-sample]');
await sample.selectOption('long');
await eventually(async () => assert.match(await frame.locator('body').innerText(), /longer sample line/, 'long copy shows'), 30000);
await sample.selectOption('empty');
await eventually(async () => {
  const text = await frame.locator('body').innerText();
  assert.doesNotMatch(text, /longer sample line/, 'long copy is gone');
  assert.ok(!text.includes(def.properties.heading.default), 'the starting heading is gone');
  assert.equal(await inStudio(`[data-so-node="${root}"]`).count(), 1, 'the component is still shown');
}, 30000);
await sample.selectOption('defaults');
await eventually(async () => assert.equal(await frame.locator('body').innerText(), startingText, 'the starting content is back'), 30000);
const untouched = await snapshot();
assert.equal(untouched.revision, baseline.revision, 'trying looks and content saves nothing');
assert.deepEqual(untouched.state.components[defId], def, 'the design and its starting content are unchanged');
assert.deepEqual(untouched.state.pages, baseline.state.pages, 'no page changes');

step('phone and desktop widths, with the same preview');
await frame
  .locator(`.so-${defKey(defId)}--${axis}-${option}`)
  .first()
  .waitFor({ timeout: 30000 });
const shownAt = await framePath();
const innerWidth = () => frame.locator('html').evaluate((el) => el.ownerDocument.defaultView.innerWidth);
await win.locator('.toolbar').getByRole('radio', { name: 'Phone', exact: true }).click();
await eventually(async () => assert.equal(await innerWidth(), 390, 'phone width'));
await win.locator('.toolbar').getByRole('radio', { name: 'Desktop', exact: true }).click();
await eventually(async () => assert.equal(await innerWidth(), 1280, 'desktop width'));
assert.equal(await framePath(), shownAt, 'a width is not a new preview');

step('the board shows every Layout option side by side, and choosing one edits it (#3465)');
const board = win.getByTestId('studio-board');
const cards = board.locator('[data-studio-board-option]');
const boardFrame = (o) => win.frameLocator(`[data-testid="studio-board"] [data-studio-board-option="${o}"] iframe`);
const options = Object.keys((await snapshot()).state.components[defId].variantAxes[axis].options);
assert.deepEqual(options, ['standard', 'spacious', 'compact'], 'the component has three Layout options');
const beforeBoard = await snapshot();
await band.locator('[data-studio-board-open]').click();
await board.waitFor();
assert.equal(await cards.count(), 3, 'a frame for each option');
assert.deepEqual(
  await cards.evaluateAll((els) => els.map((el) => el.getAttribute('data-studio-board-option'))),
  options,
  'in the axis’s order'
);
assert.equal(await board.getByTestId('studio-board-hidden').count(), 0, 'every option is shown');
assert.equal(
  await cards.filter({ has: win.locator('.studio-board-badge') }).getAttribute('data-studio-board-option'),
  option,
  'the option the canvas shows is marked'
);
for (const o of options) {
  const f = boardFrame(o);
  await f.locator(`[data-so-ctx="preview:${defId}|preview"][data-so-node="${root}"]`).first().waitFor({ timeout: 60000 });
  if (o !== axisDef.default)
    await f
      .locator(`.so-${defKey(defId)}--${axis}-${o}`)
      .first()
      .waitFor({ timeout: 30000 });
  await f.locator('html[data-so-bridge="preview"]').waitFor({ state: 'attached', timeout: 30000 });
  // The same width and the same sample content in every frame.
  assert.equal(
    await f.locator('html').evaluate((el) => el.ownerDocument.defaultView.innerWidth),
    1280,
    `${o} is drawn at the editor’s width`
  );
  assert.match(await f.locator('body').innerText(), new RegExp(def.properties.heading.default), `${o} shows the starting content`);
}
const widths = await cards.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));
assert.equal(new Set(widths).size, 1, `the frames share one width (${widths.join(', ')})`);
await win.screenshot({ path: join(SHOTS, 'component-studio-board.png') });
await board.getByRole('button', { name: /^Show Compact on the canvas/ }).click();
await board.waitFor({ state: 'detached' });
assert.equal(await band.locator(`[data-studio-axis="${axis}"]`).inputValue(), 'compact', 'the canvas edits the option chosen');
await frame
  .locator(`.so-${defKey(defId)}--${axis}-compact`)
  .first()
  .waitFor({ timeout: 30000 });
// Escape closes the board again, back to the option shown; the board's frames go with it, and nothing was saved.
await band.locator('[data-studio-board-open]').click();
await board.waitFor();
await win.keyboard.press('Escape');
await board.waitFor({ state: 'detached' });
assert.equal(await band.count(), 1, 'Escape closes the board, not the studio');
assert.equal(await win.locator('[data-studio-board-option] iframe').count(), 0, 'no frame of the board is left');
assert.equal((await snapshot()).revision, beforeBoard.revision, 'the board saves nothing');
await band.locator(`[data-studio-axis="${axis}"]`).selectOption(option);

await win.screenshot({ path: join(SHOTS, 'component-studio-desktop.png') });

step('a click picks the design’s own part, and its style is edited there');
await openRail('Layers');
const headingRow = win.locator(`[role="treeitem"][data-owner="component:${defId}"][data-node="${headingNode}"]`);
const heading = inStudio(`[data-so-node="${headingNode}"]`).first();
const selectedHeading = headingRow.and(win.locator('[aria-selected="true"]'));
// The preview can still be settling: a click the canvas missed is clicked again.
await eventually(async () => {
  if ((await selectedHeading.count()) !== 1) await clickInFrame(heading);
  await eventually(async () => assert.equal(await selectedHeading.count(), 1, 'Layers selects the picked part'), 3000);
}, 30000);
await eventually(async () => assert.ok((await win.locator('.ov-selected').count()) >= 1, 'the part is outlined in the preview'));
await win.locator('#dock-panel-inspect .insp-scope.definition').first().waitFor();
const alignOf = () =>
  inStudio(`[data-so-node="${headingNode}"]`)
    .first()
    .evaluate((el) => getComputedStyle(el).textAlign);
const before = await alignOf();
assert.notEqual(before, 'center', 'the heading starts uncentred');
const styleHead = win.locator('#dock-panel-inspect .section-head', { hasText: /^Style/ }).first();
if ((await styleHead.getAttribute('aria-expanded')) === 'false') await styleHead.click();
await win.locator('#dock-panel-inspect .style-row[data-prop="textAlign"]').first().locator('select').selectOption('center');
const headingStyles = async () => JSON.stringify((await snapshot()).state.components[defId].tree.nodes[headingNode].styles ?? {});
await eventually(async () => assert.match(await headingStyles(), /"textAlign":"center"/, 'the style is the design’s own'), 15000);
await eventually(async () => assert.equal(await alignOf(), 'center', 'the preview shows the new style'), 30000);
// The part stays selected in the new preview, and nothing but the design changed.
await eventually(async () => assert.ok((await win.locator('.ov-selected').count()) >= 1, 'the part is still outlined'), 15000);
assert.equal(await selectedHeading.count(), 1, 'and still selected');
assert.deepEqual((await snapshot()).state.pages, baseline.state.pages, 'no page changes');

step('Undo and Redo the style from the editor');
await win.locator('.canvas').focus();
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.doesNotMatch(await headingStyles(), /"textAlign":"center"/, 'Undo takes the style back'), 15000);
await eventually(async () => assert.equal(await alignOf(), before, 'and the preview follows'), 30000);
await win.locator('.canvas').focus();
await win.keyboard.press(`${MOD}+Shift+z`);
await eventually(async () => assert.match(await headingStyles(), /"textAlign":"center"/, 'Redo brings it back'), 15000);
await eventually(async () => assert.equal(await alignOf(), 'center', 'and the preview follows'), 30000);
// With the heading selected, the board covers it: Delete from the board removes nothing out of sight (#3465).
const designBeforeBoard = JSON.stringify((await snapshot()).state.components[defId]);
await band.locator('[data-studio-board-open]').click();
await board.waitFor();
await win.keyboard.press('Delete');
await win.keyboard.press('Backspace');
await win.waitForTimeout(500);
assert.equal(
  JSON.stringify((await snapshot()).state.components[defId]),
  designBeforeBoard,
  'Delete on the board leaves the design as it is'
);
await win.keyboard.press('Escape');
await board.waitFor({ state: 'detached' });
assert.equal(await selectedHeading.count(), 1, 'the heading is still selected');

step('Preview tries the component on its own, and Edit comes back to it (#2206)');
const mode = (name) => win.locator('.toolbar').getByRole('radio', { name, exact: true });
const pill = win.getByRole('group', { name: 'Preview', exact: true });
const shownAs = (as) => frame.locator(`html[data-so-bridge="${as}"]`).waitFor({ state: 'attached', timeout: 30000 });
const shownRoot = () => inStudio(`[data-so-node="${root}"]`).first();
const designed = await snapshot();
await mode('Preview').click();
await shownAs('preview');
await pill.waitFor();
assert.match(await pill.innerText(), new RegExp(def.name), 'the bar names the component');
assert.equal(await pill.locator('.pill-step, .pill-address').count(), 0, 'with no address or steps of a site');
assert.equal(await band.filter({ hasText: `${def.name} in Component Studio` }).count(), 1, 'the studio stays open');
assert.match(await framePath(), /^\/__siteorigin\/component\//, 'the component is what is previewed');
await win.screenshot({ path: join(SHOTS, 'component-studio-preview.png') });
// The preview bar works while previewing: another sample is a new preview, previewed too.
await sample.selectOption('long');
await eventually(async () => assert.match(await frame.locator('body').innerText(), /longer sample line/, 'long copy shows'), 30000);
await shownAs('preview');
// A link of the component's goes nowhere from here, and says where visitors would go.
await frame.locator('body').evaluate((body) => {
  const a = body.ownerDocument.createElement('a');
  a.href = '/about/';
  a.id = 'e2e-away';
  a.textContent = 'About us';
  body.prepend(a);
});
await clickInFrame(frame.locator('#e2e-away'));
await win.getByText('Visitors go to /about/ from this link', { exact: false }).first().waitFor();
await shownRoot().waitFor();
// Code that opens another address, or submits a form past every listener, is refused: the component stays as it is.
await frame.locator('body').evaluate((body) => body.ownerDocument.defaultView.location.assign('/'));
await frame.locator('body').evaluate((body) => {
  const form = body.ownerDocument.createElement('form');
  form.method = 'post';
  form.action = '/api/send';
  body.append(form);
  form.submit();
});
// One to the preview's own address is answered with nothing, so the component stays.
await frame.locator('body').evaluate((body) => {
  const form = body.ownerDocument.createElement('form');
  form.method = 'post';
  body.append(form);
  form.submit();
});
await win.waitForTimeout(1500);
assert.equal(await frame.locator('#e2e-away').count(), 1, 'the same preview document is still shown');
assert.equal(await shownRoot().count(), 1, 'with the component in it');
await shownAs('preview');
// Escape is the visitor's here: the studio stays.
await win.locator('.canvas').focus();
await win.keyboard.press('Escape');
assert.equal(await band.count(), 1, 'Escape leaves the studio open');
await frame.locator('body').evaluate((body) => body.setAttribute('data-e2e-tried', ''));
await mode('Edit').click();
await shownAs('edit');
await shownRoot().waitFor();
await eventually(async () => assert.equal(await frame.locator('body[data-e2e-tried]').count(), 0, 'what was tried is gone'), 30000);
assert.equal(await sample.inputValue(), 'long', 'the sample stays as chosen');
await eventually(async () => assert.equal(await selectedHeading.count(), 1, 'and the part selected before is selected again'));
await eventually(async () => assert.ok((await win.locator('.ov-selected').count()) >= 1, 'outlined in the preview'), 15000);
assert.equal((await snapshot()).revision, designed.revision, 'previewing saves nothing');
await sample.selectOption('defaults');

step('Done editing, from Preview too, goes back to the page');
await mode('Preview').click();
await shownAs('preview');
await win.locator('.mode-band-done').click();
await eventually(async () => assert.equal(await mode('Edit').getAttribute('aria-checked'), 'true', 'editing again'));
await band.waitFor({ state: 'detached' });
await eventually(async () => assert.equal(await framePath(), '/', 'the canvas shows the home page again'), 30000);
await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 30000 });
assert.equal(await frame.locator(`[data-so-ctx^="preview:"]`).count(), 0, 'no preview is left on the page');

step('the Command menu opens it again');
await win.locator('.canvas').focus();
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor();
await win.keyboard.type(`${def.name} studio`);
await win.locator('.cmdk [role="option"]', { hasText: 'in Component Studio' }).first().click();
await band.filter({ hasText: `${def.name} in Component Studio` }).waitFor();
await inStudio(`[data-so-node="${root}"]`).first().waitFor({ timeout: 60000 });

step('its placement role is chosen in Component Studio, in one undoable step (#661)');
const role = win.locator('#dock-panel-inspect [data-placement-role]');
await role.waitFor();
const insertAs = async () => (await snapshot()).state.components[defId].insertAs;
const appliedIds = () =>
  win.evaluate(async () => (await window.builder.project.snapshot()).history.entries.filter((e) => e.applied).map((e) => e.id));
/** Chooses a role and waits for the design to record it as one new change. */
const chooseRole = async (value, expected) => {
  const before = await appliedIds();
  await role.selectOption(value);
  await eventually(async () => {
    assert.equal(await insertAs(), expected, `the design records ${value || 'Automatic'}`);
    const after = await appliedIds();
    assert.deepEqual(after.slice(0, before.length), before, 'nothing undone');
    assert.equal(after.length, before.length + 1, 'one change');
  }, 15000);
};
assert.equal(await insertAs(), undefined, 'the copy has no role of its own yet');
assert.equal(await role.inputValue(), '', 'Automatic is chosen');
assert.equal(
  (await role.locator('option:checked').innerText()).trim(),
  'Automatic (page section)',
  'and says what the editor tells from the design'
);
await chooseRole('section', 'section');
await chooseRole('', undefined);
await chooseRole('element', 'element');
await win.locator('.canvas').focus();
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.equal(await insertAs(), undefined, 'Undo takes the role back'), 15000);
await eventually(async () => assert.equal(await role.inputValue(), '', 'and the field follows'));
await win.locator('.canvas').focus();
await win.keyboard.press(`${MOD}+Shift+z`);
await eventually(async () => assert.equal(await insertAs(), 'element', 'Redo brings it back'), 15000);
await eventually(async () => assert.equal(await role.inputValue(), 'element', 'and the field follows'));
await win.locator('.mode-band-done').click();
await band.waitFor({ state: 'detached' });

step('Insert puts it inside a layout now, and the Inspector calls the placement a component');
const [{ nodeId: holder }] = await apply(
  [{ type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }],
  'Insert a section'
);
await win.evaluate(() => document.activeElement?.blur?.());
if (!(await panel.locator('.insert-group[data-kind="component"]').isVisible()))
  await win.getByRole('button', { name: 'Insert', exact: true }).click();
const tile = panel.locator('.insert-tile.project', { has: win.locator('strong', { hasText: new RegExp(`^${def.name}$`) }) });
const rootsBefore = (await snapshot()).state.pages[pageId].rootIds;
await tile.click();
const nested = await eventually(async () => {
  const page = (await snapshot()).state.pages[pageId];
  assert.deepEqual(page.rootIds, rootsBefore, 'nothing new among the page’s sections');
  const id = Object.values(page.nodes[holder].slots ?? {})
    .flat()
    .find((n) => page.nodes[n]?.definitionId === defId);
  assert.ok(id, 'it goes inside the section');
  return id;
}, 15000);
const inspector = win.locator('#dock-panel-inspect');
await eventually(
  async () =>
    assert.equal(
      JSON.parse((await win.locator('.canvas').getAttribute('data-selected-ref')) ?? 'null')?.nodeId,
      nested,
      'the new placement is selected'
    ),
  15000
);
await eventually(async () =>
  assert.equal(
    await inspector.locator('.insp-kind-label').first().innerText(),
    'Component, your component',
    'the header calls it a component'
  )
);
const styleScope = inspector.locator('.section-head', { hasText: /^Style/ }).locator('.scope');
assert.equal(await styleScope.first().innerText(), 'Whole component', 'and so does Style');
await win.screenshot({ path: join(SHOTS, 'component-studio-nested-inspector.png') });
// The section holding it is still one of the page's sections.
await openRail('Layers');
await win.locator(`[role="treeitem"][data-owner="page:${pageId}"][data-node="${holder}"]`).click();
await eventually(async () =>
  assert.match(
    await inspector.locator('.insp-kind-label').first().innerText(),
    /^Section(,| from) /,
    'a section of the page is still a section'
  )
);

step('with nothing selected, the studio’s overview says where it is used and goes there (#3462)');
await win.locator('.canvas').focus();
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor();
await win.keyboard.type(`${def.name} studio`);
await win.locator('.cmdk [role="option"]', { hasText: 'in Component Studio' }).first().click();
await band.filter({ hasText: `${def.name} in Component Studio` }).waitFor();
await inStudio(`[data-so-node="${root}"]`).first().waitFor({ timeout: 60000 });
const overview = inspector.locator('[data-studio-overview]');
const selectedRef = async () => JSON.parse((await win.locator('.canvas').getAttribute('data-selected-ref')) ?? 'null');
await eventually(
  async () =>
    assert.deepEqual(
      await selectedRef(),
      { owner: { kind: 'component', id: defId }, instancePath: [], nodeId: root },
      'the studio opens with the whole design selected'
    ),
  15000
);
assert.equal(await overview.count(), 0, 'the overview waits while the design’s root is selected');
await win.locator('.canvas').focus();
await win.keyboard.press('Escape');
await overview.waitFor();
assert.equal(await selectedRef(), null, 'nothing is selected');
assert.equal(await band.count(), 1, 'the studio stays open');
const homeTitle = (await snapshot()).state.pages[pageId].title;
assert.deepEqual(
  await overview.locator('[data-studio-overview-places] button').allInnerTexts(),
  [homeTitle],
  'its one placement, on the home page'
);
// A variant chosen there is shown in the preview and the band, and saves nothing.
const overviewed = await snapshot();
assert.equal(
  await overview.locator(`[data-overview-axis="${axis}"]`).inputValue(),
  axisDef.default,
  'the studio opens on the default look'
);
await overview.locator(`[data-overview-axis="${axis}"]`).selectOption(option);
await frame
  .locator(`.so-${defKey(defId)}--${axis}-${option}`)
  .first()
  .waitFor({ timeout: 30000 });
assert.equal(await band.locator(`[data-studio-axis="${axis}"]`).inputValue(), option, 'the band shows the same option');
await win.screenshot({ path: join(SHOTS, 'component-studio-overview.png') });
await overview.locator(`[data-overview-axis="${axis}"]`).selectOption(axisDef.default);
await frame
  .locator(`.so-${defKey(defId)}--${axis}-${option}`)
  .first()
  .waitFor({ state: 'detached', timeout: 30000 });
assert.equal((await snapshot()).revision, overviewed.revision, 'choosing a variant there saves nothing');
await overview.getByRole('button', { name: homeTitle, exact: true }).click();
await band.waitFor({ state: 'detached' });
await eventually(async () => assert.equal((await selectedRef())?.nodeId, nested, 'the placement is selected on its page'), 15000);
await eventually(async () => assert.equal(await framePath(), '/', 'the canvas shows the home page'), 30000);
await eventually(async () => assert.ok((await win.locator('.ov-selected').count()) >= 1, 'and outlined on the page'), 30000);
assert.equal((await snapshot()).revision, overviewed.revision, 'going there saves nothing');

step('a design’s default table is edited in Component Studio, and Undo restores it (#3452)');
// A design that hands its own table property whole to Foundation's Data table.
const [{ nodeId: probe }] = await apply(
  [{ type: 'node.insert', owner, parentId: null, componentId: 'data.table' }],
  'Install the data table'
);
const tableDefId = (await snapshot()).state.pages[pageId].nodes[probe].definitionId;
await apply([{ type: 'node.remove', owner, nodeId: probe }], 'Remove the probe');
const [{ definitionId: listId }] = await apply(
  [
    {
      type: 'component.upsert',
      name: 'Price list',
      properties: {
        prices: {
          type: 'table',
          label: 'Prices',
          default: {
            columns: ['Plan', 'Price'],
            rows: [
              ['Basic', '$10'],
              ['Plus', '$20']
            ]
          }
        }
      },
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['grid'] },
        { kind: 'instance', id: 'grid', definitionId: tableDefId, props: { table: { $prop: 'prices' } } }
      ]
    }
  ],
  'Make a price list'
);
const defaultTable = async () => (await snapshot()).state.components[listId].properties.prices.default;
const cellWordsOf = (t, r, c) => (t.rows[r].cells[t.columns[c].id] ?? []).map((x) => x.text).join('');
await win.locator('.canvas').focus();
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor();
await win.keyboard.type('Price list studio');
await win.locator('.cmdk [role="option"]', { hasText: 'in Component Studio' }).first().click();
await band.filter({ hasText: 'Price list in Component Studio' }).waitFor();
const studioTable = frame.locator(`[data-so-ctx="preview:${listId}|preview"] .so-table__table`).first();
await studioTable.waitFor({ timeout: 60000 });
const studioRow = (i) =>
  studioTable
    .locator('tbody tr')
    .nth(i)
    .locator('th, td')
    .allInnerTexts()
    .then((t) => t.map((x) => x.trim()));
assert.deepEqual(await studioRow(0), ['Basic', '$10'], 'the preview shows the default table');
await win.locator('.canvas').focus();
await win.keyboard.press('Escape');
await overview.waitFor();
await inspector.locator('[data-prop="prices"] summary', { hasText: 'Default table' }).click();
const defaultEd = inspector.locator('[data-default-table="prices"] [data-table="prices"]');
await defaultEd.waitFor();
const tableBefore = await defaultTable();
const studioBefore = await snapshot();
await defaultEd.getByRole('button', { name: 'Basic, $10', exact: true }).click();
await defaultEd.getByLabel('Price', { exact: true }).fill('$12');
await win.keyboard.press('Enter');
await eventually(
  async () => assert.equal(cellWordsOf(await defaultTable(), 0, 1), '$12', 'the design’s default holds the new cell'),
  15000
);
await eventually(async () => assert.deepEqual(await studioRow(0), ['Basic', '$12'], 'the preview shows it'), 30000);
assert.deepEqual((await snapshot()).state.pages, studioBefore.state.pages, 'no page changes');
await win.screenshot({ path: join(SHOTS, 'component-studio-default-table.png') });
await win.locator('.canvas').focus();
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await defaultTable(), tableBefore, 'Undo restores the default table'), 15000);
await eventually(async () => assert.deepEqual(await studioRow(0), ['Basic', '$10'], 'and the preview follows'), 30000);
await win.locator('.mode-band-done').click();
await band.waitFor({ state: 'detached' });

step('a placed Table block’s table is exposed as a property of its design, edited from the placement, and undone (#3455)');
// A design that places Foundation's Table block holding a table of its own.
const [{ nodeId: blockProbe }] = await apply(
  [{ type: 'node.insert', owner, parentId: null, componentId: 'block.table' }],
  'Install the table block'
);
const blockDefId = (await snapshot()).state.pages[pageId].nodes[blockProbe].definitionId;
await apply([{ type: 'node.remove', owner, nodeId: blockProbe }], 'Remove the probe');
const [{ definitionId: cardId }] = await apply(
  [
    {
      type: 'component.upsert',
      name: 'Rate card',
      properties: {},
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['rates'] },
        {
          kind: 'instance',
          id: 'rates',
          definitionId: blockDefId,
          props: {
            table: {
              columns: ['Service', 'Fee'],
              rows: [
                ['Consultation', '$350'],
                ['Follow-up', '$120']
              ]
            }
          }
        }
      ]
    }
  ],
  'Make a rate card'
);
const cardDef = () => snapshot().then((s) => s.state.components[cardId]);
const blockNode = Object.values((await cardDef()).tree.nodes).find((n) => n.kind === 'instance' && n.definitionId === blockDefId).id;
const placedTable = (await cardDef()).tree.nodes[blockNode].props.table;
assert.equal(cellWordsOf(placedTable, 0, 1), '$350', 'the placement holds its own table');
await win.locator('.canvas').focus();
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor();
await win.keyboard.type('Rate card studio');
await win.locator('.cmdk [role="option"]', { hasText: 'in Component Studio' }).first().click();
await band.filter({ hasText: 'Rate card in Component Studio' }).waitFor();
const cardTable = frame.locator(`[data-so-ctx="preview:${cardId}|preview"] .so-table__table`).first();
await cardTable.waitFor({ timeout: 60000 });
const cardRow = (i) =>
  cardTable
    .locator('tbody tr')
    .nth(i)
    .locator('th, td')
    .allInnerTexts()
    .then((t) => t.map((x) => x.trim()));
assert.deepEqual(await cardRow(0), ['Consultation', '$350'], 'the preview shows the placement’s table');
// The placed block, picked in the preview: its Content offers to expose its table. A click the canvas missed while the
// preview settles is clicked again.
await eventually(async () => {
  if ((await selectedRef())?.nodeId !== blockNode) await clickInFrame(cardTable);
  await eventually(async () => assert.equal((await selectedRef())?.nodeId, blockNode, 'the placed block is selected'), 3000);
}, 30000);
const expose = inspector.locator('[data-expose-table="table"]');
await expose.getByRole('button', { name: /Expose as property/ }).click();
assert.equal(await expose.getByLabel('Property name').inputValue(), 'Table', 'the form suggests a name');
await expose.getByLabel('Property name').fill('Rates');
const exposedFrom = await snapshot();
await expose.getByRole('button', { name: 'Add property', exact: true }).click();
await eventually(async () => {
  const d = await cardDef();
  assert.deepEqual(d.tree.nodes[blockNode].props.table, { $prop: 'rates' }, 'the placement is bound to the new property');
  assert.deepEqual(d.properties.rates.default, placedTable, 'whose default is the table it held');
  assert.equal(d.properties.rates.published, true, 'shown to visitors in full, as the block’s is');
}, 15000);
assert.deepEqual((await snapshot()).state.pages, exposedFrom.state.pages, 'no page changes');
// The same selection now edits the owning property's default.
const ratesEd = inspector.locator('[data-default-table="rates"] [data-table="rates"]');
await ratesEd.waitFor();
assert.equal(await inspector.locator('[data-expose-table="table"]').count(), 0, 'a bound table is not offered again');
await eventually(
  async () =>
    assert.equal(
      await inspector
        .locator('.section-head', { hasText: /^Content/ })
        .first()
        .innerText()
        .then((t) => t.includes('Same in every placement')),
      false,
      'Content no longer says it is the same everywhere'
    ),
  15000
);
await ratesEd.getByRole('button', { name: 'Consultation, $350', exact: true }).click();
await ratesEd.getByLabel('Fee', { exact: true }).fill('$400');
await win.keyboard.press('Enter');
await eventually(
  async () => assert.equal(cellWordsOf((await cardDef()).properties.rates.default, 0, 1), '$400', 'the edit goes to the design’s property'),
  15000
);
await eventually(async () => assert.deepEqual(await cardRow(0), ['Consultation', '$400'], 'the preview shows it'), 30000);
assert.deepEqual((await cardDef()).tree.nodes[blockNode].props.table, { $prop: 'rates' }, 'the placement stays bound');
await win.screenshot({ path: join(SHOTS, 'component-studio-expose-table.png') });
// Undo takes back the cell, then the exposure, in one step: the placement holds its own table again.
await win.locator('.canvas').focus();
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => {
  const d = await cardDef();
  assert.deepEqual(d.properties.rates.default, placedTable, 'Undo restores the cell');
  assert.deepEqual(d.tree.nodes[blockNode].props.table, { $prop: 'rates' }, 'and the placement stays bound');
}, 15000);
// The editor shows the restored cell before the next Undo, so that shortcut is never taken while the first settles.
await ratesEd.getByRole('button', { name: 'Consultation, $350', exact: true }).waitFor();
await win.locator('.canvas').focus();
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => {
  const d = await cardDef();
  assert.equal(d.properties.rates, undefined, 'one more Undo removes the property');
  assert.deepEqual(d.tree.nodes[blockNode].props.table, placedTable, 'and the placement holds its table again');
}, 15000);
await eventually(async () => assert.deepEqual(await cardRow(0), ['Consultation', '$350'], 'and the preview follows'), 30000);
await inspector
  .locator('[data-expose-table="table"]')
  .getByRole('button', { name: /Expose as property/ })
  .waitFor();
await win.locator('.mode-band-done').click();
await band.waitFor({ state: 'detached' });

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\ncomponent-studio: passed');
