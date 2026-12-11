// A split handle on the canvas (shared/part-variables.ts): a code component that declares a variable on one part and a
// split between two others shows a divider between them while it is selected, wherever they sit side by side. Dragged,
// the page shows each share of the row as it goes and the readout says it ("7 : 5"); letting go saves one edit of the
// variable on the part that declares it, which one Undo takes back. From the keyboard, an arrow moves it a share and
// Enter saves. The fixture is Foundation's release as a development theme, its Split hero declaring the copy's columns.
import assert from 'node:assert/strict';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, SHOTS: OUT, cleanup } = scratch('split-handles');

step('a development Foundation whose Split hero declares its copy’s columns and a split between its copy and picture');
const dev = join(WORK, 'dev-packs');
cpSync(join(process.cwd(), 'resources', 'packs', 'foundation'), join(dev, 'foundation'), { recursive: true });
// A development theme needs no signature; this one's manifest is rewritten here.
rmSync(join(dev, 'foundation', 'pack.sig'), { force: true });
const m = JSON.parse(readFileSync(join(dev, 'foundation', 'pack.json'), 'utf8'));
const hero = m.components.find((c) => c.componentId === 'hero.split');
hero.parts.container.variables = {
  copyShare: {
    css: '--hero-split',
    kind: 'number',
    label: 'Copy width',
    min: 3,
    max: 9,
    step: 1,
    default: 5,
    presets: [
      { value: 4, label: 'Wide picture' },
      { value: 6, label: 'Even' }
    ]
  }
};
// The two it splits give up their own column spans, which would fight it.
for (const id of ['content', 'figure']) hero.parts[id].styleControls = hero.parts[id].styleControls.filter((c) => c !== 'columnSpan');
hero.handles = [
  {
    kind: 'split',
    label: 'Copy and picture',
    part: 'container',
    variable: 'copyShare',
    between: ['content', 'figure'],
    of: 12,
    sizing: 'tracks'
  }
];
// From desktop up the container sets its default and reads it, for the copy's span and the picture's.
const desktop = '@media (min-width: 1024px) {';
assert.ok(hero.source.includes(desktop), 'the hero has its desktop rules');
hero.source = hero.source.replace(
  desktop,
  `${desktop}\n\t\t.hero__inner {\n\t\t\t--hero-split: 5;\n\t\t\t--hero-copy-span: var(--hero-split);\n\t\t\t--hero-media-span: calc(12 - var(--hero-split));\n\t\t}`
);
// Its plain-HTML record names the code it shipped, which this is not.
delete m.staticHtml?.['hero.split'];
writeFileSync(join(dev, 'foundation', 'pack.json'), JSON.stringify(m, null, '\t'));

const { app, win, errors } = await launch(WORK, { SITEORIGIN_DEV_PACKS: dev, SITEORIGIN_ALLOW_DEV_PACKS: '1' });
const frame = await createProject(win, { name: 'Split Studio', parentDir: join(WORK, 'sites'), starter: 'business' });

const snap = () => win.evaluate(() => window.builder.project.snapshot());
const heroId = await win.evaluate(async () => {
  const s = (await window.builder.project.snapshot()).state;
  const p = s.pages[s.site.homePageId];
  return p.rootIds.find((id) => s.components[p.nodes[id].definitionId]?.componentId === 'hero.split');
});
assert.ok(heroId, 'the starter has a Split hero');
const split = (s) => s.state.pages[s.state.site.homePageId].nodes[heroId].overrides?.container?.base?.['var:copyShare'];
const applied = (s) => s.history.entries.filter((e) => e.applied).map((e) => e.id);
const landed = (after, check) =>
  eventually(async () => {
    const s = await snap();
    assert.ok(s.revision > after.revision, 'the save has landed');
    check(s);
    return s;
  }, 15000);
// The placement's own wrapper lays out no box of its own: its section is what shows.
const section = frame.locator(`[data-so-node="${heroId}"] section.hero`).first();
const width = (part) =>
  section
    .locator(`.so-part--${part}`)
    .first()
    .evaluate((el) => Math.round(el.getBoundingClientRect().width));
const divider = win.getByTestId('split-variable-0');
const hud = win.getByTestId('spacing-hud');
const previews = () => frame.locator('style[data-so-spacing]').count();
const undo = () => win.locator('[aria-label^="Undo"]').first().click();
const zoom = async () => {
  const box = await win.locator('.frame-box iframe').boundingBox();
  const inner = await frame.locator('html').evaluate(() => innerWidth);
  return box.width / inner;
};

try {
  step('select the hero: a divider between its copy and picture, at the copy’s default five columns of twelve');
  await section.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  // In the section's own padding, above its copy: the placement itself.
  await section.click({ position: { x: 8, y: 8 } });
  await divider.waitFor({ timeout: 15000 });
  assert.equal(await divider.getAttribute('role'), 'separator');
  assert.equal(await divider.getAttribute('aria-valuetext'), 'Copy 5 and Image container 7');
  assert.equal(await divider.getAttribute('aria-label'), 'Copy and picture, between copy and image container');
  const copyAt5 = await width('content');
  const pictureAt5 = await width('figure');
  assert.ok(pictureAt5 > copyAt5, 'the picture takes seven columns, the copy five');
  // The section itself has the handles its root declares, measured on its code's root element.
  await win.getByTestId('spacing-padding-top').waitFor({ timeout: 15000 });
  await win.getByTestId('layout-size-height-bottom').waitFor({ timeout: 15000 });
  const before = await snap();

  step('drag it two columns right from near its top: the page shows the copy wider, the readout says so, Escape puts it back');
  const column =
    (await section
      .locator('.so-part--container')
      .first()
      .evaluate((el) => el.getBoundingClientRect().width)) / 12;
  const z = await zoom();
  const b = await divider.boundingBox();
  // Taken anywhere along the two parts' height: here, near its top end, well away from its grip.
  assert.ok(b.height > 100, 'the divider runs the height of the two parts');
  const at = { x: b.x + b.width / 2, y: b.y + 10 };
  await win.mouse.move(at.x, at.y);
  await win.mouse.down();
  await win.mouse.move(at.x + column * z, at.y, { steps: 5 });
  await win.mouse.move(at.x + 2 * column * z, at.y, { steps: 5 });
  await eventually(async () => assert.match(await hud.innerText(), /Copy and picture\s*Copy 7 and Image container 5/));
  await eventually(async () => assert.ok((await width('content')) > copyAt5 + column, 'the page shows the wider copy'));
  // The divider goes with the shares it shows: two columns on.
  const moved = await divider.boundingBox();
  assert.ok(Math.abs(moved.x + moved.width / 2 - (at.x + 2 * column * z)) < column * z * 0.25, 'the divider is two columns on');
  await win.screenshot({ path: join(OUT, 'split-handle-drag.png') });
  await win.keyboard.press('Escape');
  await win.mouse.up();
  await eventually(async () => assert.equal(await width('content'), copyAt5, 'the copy is back as it was'));
  assert.equal(await previews(), 0, 'no preview is left on the page');
  await win.waitForTimeout(500);
  assert.equal((await snap()).revision, before.revision, 'nothing is saved');

  step('drag it again and let go: one edit of the variable on the container, which one Undo takes back');
  const again = await divider.boundingBox();
  const from = { x: again.x + again.width / 2, y: again.y + again.height / 2 };
  await win.mouse.move(from.x, from.y);
  await win.mouse.down();
  await win.mouse.move(from.x + 2 * column * z, from.y, { steps: 8 });
  await eventually(async () => assert.match(await hud.innerText(), /Copy 7 and Image container 5/));
  await win.mouse.up();
  const saved = await landed(before, (s) => assert.equal(split(s), 7));
  // That one write, and no other.
  const overridesOf = (s) => s.state.pages[s.state.site.homePageId].nodes[heroId].overrides ?? {};
  const was = overridesOf(before);
  assert.deepEqual(overridesOf(saved), {
    ...was,
    container: { ...was.container, base: { ...was.container?.base, 'var:copyShare': 7 } }
  });
  assert.equal(applied(saved).length, applied(before).length + 1, 'one history entry');
  assert.match(saved.history.undoLabel, /^Set copy and picture/);
  await eventually(async () => assert.equal(await previews(), 0, 'the preview is handed over to the saved style'), 15000);
  assert.ok((await width('content')) > copyAt5 + column, 'the page keeps the wider copy');
  await undo();
  await landed(saved, (s) => assert.equal(split(s), undefined));
  await eventually(async () => assert.equal(await width('content'), copyAt5));

  step('from the keyboard: Left moves it a share, onto a preset, and Enter saves it');
  await divider.waitFor();
  const atRest = await snap();
  await divider.focus();
  await win.keyboard.press('ArrowLeft');
  await eventually(async () => assert.match(await hud.innerText(), /Copy 4 and Image container 8, Wide picture/));
  await eventually(async () => assert.ok((await width('content')) < copyAt5 - column / 2, 'the page shows the narrower copy'));
  await win.keyboard.press('Enter');
  await landed(atRest, (s) => assert.equal(split(s), 4));

  step('the Inspector shows the variable in the container’s Layout group, on the preset it is at');
  // By its row in Layers: the section's row, opened, then its part's.
  await win.locator('.rail [aria-label="Layers"]').click();
  const tree = win.locator('[role="tree"][aria-label="Layers"]');
  const row = tree.locator('.list-item', { hasText: 'Split hero' }).first();
  const part = tree
    .locator('.layer-part')
    .filter({ hasText: /^\s*Container\s*$/ })
    .first();
  await row.click();
  if (!(await part.isVisible())) await row.locator('.tree-toggle').click();
  await part.click();
  await eventually(async () => assert.match(await win.locator('.ov-chip').first().innerText(), /Container/));
  const field = win.locator('.style-variable[data-variable="var:copyShare"]');
  await field.waitFor({ timeout: 15000 });
  assert.equal(await field.getByRole('button', { name: 'Wide picture' }).getAttribute('aria-pressed'), 'true');
  // The divider shows on the part that declares it too.
  await divider.waitFor();
  const preset = await snap();
  await field.getByRole('button', { name: 'Even' }).click();
  await landed(preset, (s) => assert.equal(split(s), 6));
  await eventually(async () => assert.equal(await divider.getAttribute('aria-valuetext'), 'Copy 6 and Image container 6, Even'));

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\nsplit-handles: ok');
} finally {
  await app.close().catch(() => undefined);
  cleanup();
}
