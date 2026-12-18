// Border and corners capture harness (#6836): drives the real (built) app at 1440 × 900 to a heading in the featured
// tile of a Bento grid, gives it a border and rounded corners, and writes the whole window with the Inspector's Border and
// Corner radius in view: a uniform border first, then a heavier bottom edge and two square corners, with the sides and
// corners opened for detailed work, after one corner is reset, and at the dock's narrowest. The editor and the page are
// captured together, since reading one against the other is the point. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/border-corners.mjs
//
// Each capture is verified after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clickPreview, createProject, launch, openInspector, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('border and corners capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'border-corners');
mkdirSync(OUT, { recursive: true });
const { cleanup, WORK } = scratch('design-border-corners');
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const HEADING = 'Watercolour weekend';
const GREEN = '#315f52';

const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1440, height: 900 } });
win.setDefaultTimeout(20000);
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = await createProject(win, { name: 'Cedar Editions', parentDir: join(WORK, 'sites'), starter: 'business' });
const dock = win.locator('#dock-panel-inspect');

// ---- A section near the top of Home holding a Bento grid, its featured tile holding the heading ----
const setup = await win.evaluate(
  async ([heading]) => {
    const s = await window.builder.project.snapshot();
    const page = s.state.pages[s.state.site.homePageId];
    const owner = { kind: 'page', id: page.id };
    const id = (k) => `n_${k}${Math.random().toString(36).slice(2, 10)}`;
    const [section, grid, featured, tall, three, four, title] = ['s', 'g', 'f', 't', 'a', 'b', 'h'].map(id);
    const cell = (newNodeId, name, startStyles) => [
      { type: 'node.insert', owner, parentId: grid, newNodeId, primitive: 'stack', ...(startStyles ? { startStyles } : {}) },
      { type: 'node.rename', owner, nodeId: newNodeId, name }
    ];
    const r = await window.builder.project.apply(
      {
        operations: [
          { type: 'node.insert', owner, parentId: null, index: 1, newNodeId: section, componentId: 'layout.section' },
          {
            type: 'node.insert',
            owner,
            parentId: section,
            slot: 'content',
            newNodeId: grid,
            primitive: 'grid',
            startStyles: { tablet: { columns: 2 }, desktop: { columns: 3 } }
          },
          { type: 'node.rename', owner, nodeId: grid, name: 'Bento grid' },
          ...cell(featured, 'Featured tile', { desktop: { columnSpan: '2' } }),
          ...cell(tall, 'Tall tile', { desktop: { rowSpan: '2' } }),
          ...cell(three, 'Tile 3'),
          ...cell(four, 'Tile 4'),
          { type: 'node.insert', owner, parentId: featured, newNodeId: title, primitive: 'heading', text: heading }
        ]
      },
      { label: 'Make the workshop sign' }
    );
    if (!r.ok) return { error: JSON.stringify(r.error ?? r) };
    return { pageId: page.id, heading: title };
  },
  [HEADING]
);
if (setup.error) throw new Error(`could not make the sign: ${setup.error}`);
const owner = { kind: 'page', id: setup.pageId };
const apply = async (operations) => {
  const r = await win.evaluate((ops) => window.builder.project.apply({ operations: ops }, { label: 'Capture setup' }), operations);
  if (!r.ok) throw new Error(`could not style the sign: ${JSON.stringify(r.error ?? r)}`);
};
const style = (property, value, scope = 'base') => ({ type: 'node.setStyle', owner, nodeId: setup.heading, scope, property, value });
// The uniform sign: a 2px green border all round, every corner 24px.
await apply([style('border', `2px solid ${GREEN}`), style('radius', '24px'), style('paddingInline', '20px')]);
await frame.getByText(HEADING).first().waitFor();

// ---- Select it on the canvas, as a person would, and show its Style ----
await frame.getByText(HEADING).first().scrollIntoViewIfNeeded();
await pause(600);
await openInspector(win);
// The sidebar's Pages list is put away, so the canvas and the Inspector have the window, as in the issue.
const pagesRail = win.locator('.rail [aria-label="Pages"]').first();
if ((await pagesRail.count()) && (await pagesRail.getAttribute('aria-pressed')) === 'true') await pagesRail.click();
await pause(400);
// Each click on the canvas goes one level deeper: the section, the grid, the tile, then the heading.
const title = dock.locator('.insp-head', { hasText: 'Heading' }).first();
for (let i = 0; i < 6 && !(await title.isVisible().catch(() => false)); i++) {
  await clickPreview(win, frame.getByText(HEADING).first());
  await pause(700);
}
if (!(await title.isVisible().catch(() => false))) {
  await win.screenshot({ path: join(OUT, 'failed-select.png') });
  throw new Error('could not select the heading');
}
const styleHead = dock.locator('.section-head', { hasText: 'Style' }).first();
await styleHead.waitFor();
if ((await styleHead.getAttribute('aria-expanded')) === 'false') await styleHead.click();
const borderRow = dock.locator('.style-row[data-prop="border"]').first();
const radiusRow = dock.locator('.style-row[data-prop="radius"]').first();
// The box's sides and corners at a glance, above Border, where the Inspector draws it.
const shapeMap = dock.locator('.shape-map').first();
const borderTop = async () => ((await shapeMap.count()) ? shapeMap : borderRow);
// The Appearance group's own toggle, when its list is long enough to tuck rows away.
const appearanceToggle = dock.locator('.style-group[data-group="appearance"] :is(.style-group-toggle, .style-group-more)').first();
if ((await appearanceToggle.count()) && (await appearanceToggle.getAttribute('aria-expanded')) === 'false') await appearanceToggle.click();
await borderRow.waitFor();

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(300);
}
/** Put `target` at the top of the dock's scroll, under the sticky size and state pickers. */
async function scrollDock(target) {
  await target.waitFor();
  await target.evaluate((el) => {
    el.scrollIntoView({ block: 'start', behavior: 'instant' });
    let box = el.parentElement;
    while (box && box.scrollHeight <= box.clientHeight) box = box.parentElement;
    const sticky = box?.querySelector('.style-scope');
    if (box && sticky) box.scrollTop -= sticky.getBoundingClientRect().bottom - box.getBoundingClientRect().top + 8;
  });
  await pause(300);
}
const visible = (loc) => loc.isVisible().catch(() => false);
const inView = async (loc) => {
  if (!(await visible(loc))) return false;
  const b = await loc.boundingBox();
  return !!b && b.y >= 0 && b.y + 20 <= 900;
};
/** The whole window, in each theme, once `check` holds. */
async function shot(state, check, themes = BOTH) {
  // The pointer rests on the empty foot of the left rail, so no tooltip or hover is caught in the picture.
  await win.mouse.move(24, 700);
  for (const theme of themes) {
    await setTheme(theme);
    await pause(250);
    if (!(await check())) {
      await win.screenshot({ path: join(OUT, `failed-${state}--${theme}.png`) });
      throw new Error(`state "${state}" (${theme}) failed its check; refusing to write`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}
/** The heading's border as the page draws it, so a capture proves the canvas shows the state named. */
const drawn = () =>
  frame
    .getByText(HEADING)
    .first()
    .evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.borderTopWidth, s.borderBottomWidth, s.borderTopRightRadius, s.borderBottomLeftRadius, s.borderTopLeftRadius].join(' ');
    });
/** The disclosures that show the sides and corners following the shared value, where the Inspector has them. */
const pairToggle = (pair) => dock.locator(`.style-pair-toggle[data-pair="${pair}"]`).first();
async function openPairs() {
  for (const pair of ['border', 'radius']) {
    const t = pairToggle(pair);
    if ((await t.count()) && (await t.getAttribute('aria-expanded')) === 'false') await t.click();
  }
  await pause(300);
}
async function closePairs() {
  for (const pair of ['border', 'radius']) {
    const t = pairToggle(pair);
    if ((await t.count()) && (await t.getAttribute('aria-expanded')) === 'true') await t.click();
  }
  await pause(300);
}

// ---- 1. A uniform border: one width, one line, one colour, one radius ----
// The sign sits in the middle of the canvas, so its shape can be read beside the Inspector.
await frame
  .getByText(HEADING)
  .first()
  .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
await pause(600);
await scrollDock(await borderTop());
await shot('uniform', async () => (await drawn()) === '2px 2px 24px 24px 24px' && (await inView(borderRow)));

// ---- 2. The workshop sign: a 6px bottom edge, the top right and bottom left corners squared off ----
await apply([style('borderBlockEnd', `6px solid ${GREEN}`), style('radiusStartEnd', '0px'), style('radiusEndStart', '0px')]);
await pause(800);
await scrollDock(await borderTop());
await shot('example', async () => (await drawn()) === '2px 6px 0px 0px 24px' && (await inView(borderRow)));
// Farther down, the corners (with nothing tucked away, the list runs on past the first screen).
await scrollDock(radiusRow);
await shot('example-corners', async () => (await drawn()) === '2px 6px 0px 0px 24px' && (await inView(radiusRow)), LIGHT);
// The issue's test: change the common radius, and only the corners that follow it move.
await apply([style('radius', '12px')]);
await pause(800);
await scrollDock(await borderTop());
await shot('example-radius', async () => (await drawn()) === '2px 6px 0px 0px 12px' && (await inView(borderRow)), LIGHT);
await apply([style('radius', '24px')]);
await pause(800);
// The map from the keyboard: its one stop, then an arrow to the top edge.
await scrollDock(await borderTop());
await shapeMap.locator('button[tabindex="0"]').first().focus();
await win.keyboard.press('ArrowRight');
await pause(200);
const mapFocused = async () =>
  (await inView(borderRow)) &&
  (await shapeMap
    .locator('button[data-part="borderBlockStart"]')
    .evaluate((el) => el === document.activeElement && el.matches(':focus-visible')));
await shot('map-focus', mapFocused);
await shapeMap.locator('button[data-part="borderBlockStart"]').evaluate((el) => el.blur());

// ---- 3. Detailed work: every side and corner shown ----
// Opened with the pointer, the sides' summary stays under it as the rows above it arrive.
await scrollDock(await borderTop());
const sidesSummary = pairToggle('border');
const summaryBefore = (await sidesSummary.boundingBox())?.y ?? NaN;
await sidesSummary.click();
await pause(500);
const summaryAfter = (await sidesSummary.boundingBox())?.y ?? NaN;
console.log(`sides summary kept at ${summaryBefore} → ${summaryAfter}`);
if (!(Math.abs(summaryAfter - summaryBefore) <= 2)) throw new Error(`the sides summary moved from ${summaryBefore} to ${summaryAfter}`);
await openPairs();
await scrollDock(await borderTop());
await shot(
  'example-open',
  async () => (await inView(borderRow)) && (await dock.locator('[data-prop="borderBlockStart"]').count()) === 1,
  LIGHT
);
await scrollDock(radiusRow);
await shot(
  'example-open-corners',
  async () => (await inView(radiusRow)) && (await dock.locator('[data-prop="radiusEndEnd"]').count()) === 1,
  LIGHT
);
await closePairs();

// ---- 4. The narrowest dock, in both appearances ----
const resizer = win.locator('.seam.right .resizer');
const edge = await resizer.boundingBox();
if (!edge) throw new Error('no dock resizer');
await win.mouse.move(edge.x + edge.width / 2, 600);
await win.mouse.down();
await win.mouse.move(edge.x + 260, 600, { steps: 8 });
await win.mouse.up();
await pause(600);
const dockWidth = async () => (await dock.boundingBox())?.width ?? 0;
await scrollDock(await borderTop());
await shot('narrow', async () => (await dockWidth()) <= 330 && (await inView(borderRow)));
// Every side listed at the narrowest dock: the followers' values and the parts' editors at their tightest.
await openPairs();
await scrollDock(borderRow);
await shot('narrow-open', async () => (await dockWidth()) <= 330 && (await inView(borderRow)), LIGHT);
await closePairs();

// ---- 5. Reset just the top right corner: it takes the common radius again ----
await scrollDock(radiusRow);
const resetTopRight = dock.getByRole('button', { name: /^Reset Top right corner/ }).first();
if (!(await visible(resetTopRight))) {
  // Where the corners that follow are tucked away, the one with its own value still shows its reset.
  await openPairs();
  await scrollDock(radiusRow);
}
// The row stays under the pointer: no scrolling after the press, and its place is checked.
const topRight = dock.locator('.style-row[data-prop="radiusStartEnd"]').first();
const before = (await topRight.boundingBox())?.y ?? NaN;
await resetTopRight.click();
await pause(800);
const after = (await topRight.boundingBox())?.y ?? NaN;
console.log(`reset kept Top right at ${before} → ${after}`);
await shot(
  'reset-corner',
  async () => (await drawn()) === '2px 6px 24px 0px 24px' && Math.abs(after - before) <= 2 && (await inView(topRight)),
  LIGHT
);

// ---- 6. At another size: the example is set for All sizes, and Phone has nothing of its own yet ----
await closePairs();
await scrollDock(await borderTop());
const sizes = dock.getByRole('radiogroup', { name: 'Edit styles for' }).first();
await sizes.getByRole('radio', { name: 'Phone', exact: true }).click();
await pause(900);
await scrollDock(await borderTop());
await shot(
  'phone',
  async () =>
    (await sizes.getByRole('radio', { name: 'Phone', exact: true }).getAttribute('aria-checked')) === 'true' && (await inView(borderRow)),
  LIGHT
);
await sizes.getByRole('radio', { name: 'All sizes' }).click();
await pause(900);

// ---- 7. One side unlike the rest: a dashed right edge in another colour ----
await apply([style('borderInlineEnd', '3px dashed #b4532a')]);
await pause(800);
await scrollDock(await borderTop());
await shot(
  'mixed',
  async () => (await inView(borderRow)) && (await shapeMap.locator('button[data-part="borderInlineEnd"]').innerText()).includes('3px'),
  LIGHT
);
await apply([style('borderInlineEnd', null)]);
await pause(600);

// ---- 8. Corners with no border, then nothing at all ----
await apply([style('border', null), style('borderBlockEnd', null)]);
await pause(800);
await scrollDock(await borderTop());
await shot('radius-only', async () => (await drawn()).startsWith('0px 0px') && (await inView(borderRow)), LIGHT);
await apply([style('radius', null), style('radiusEndStart', null)]);
await pause(800);
await scrollDock(borderRow);
await shot('unset', async () => (await drawn()).startsWith('0px 0px 0px 0px') && (await inView(borderRow)), LIGHT);

await app.close();
cleanup();

const count = readdirSync(OUT).filter((f) => f.endsWith('.png') && !f.startsWith('failed-')).length;
console.log(`border and corners capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
